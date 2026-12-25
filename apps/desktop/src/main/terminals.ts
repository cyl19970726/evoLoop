/**
 * The connections to the terminals that are looked at. One for each watching; leaving it lets go of the terminal and ends nothing. What is typed
 * while there is no connection is not kept: it must not run later, unseen. A network that drops without a word leaves the connection looking open,
 * so it is asked after every few seconds, and one that does not answer is reset with whatever had not left this computer.
 *
 * What is typed goes in one line, in order. An Enter is written only once the connection has just answered, and everything behind it waits with it:
 * when the answer comes it all goes, as typed; when the connection is given up it is all thrown away. So what the shell gets is always the beginning
 * of what was typed, never that with a piece missing. Nothing typed or printed is written down on this computer.
 */
import type { TerminalList, TerminalServerFrame } from "@evoloop/contracts/terminal";
import type { WebSocket } from "ws";
import type { TerminalPush } from "../shared/terminal";
import { cut } from "./api";

/** A frame the service takes is at most 1 MB; this leaves room and is what is asked of the client. */
const piece = 64 * 1024;
/** Output is handed on a few times a screen's frame at most, not once for every line. */
const gatherMs = 16, gatherBytes = 256 * 1024;
const waits = [500, 1000, 2000, 4000, 8000, 15_000];
/**
 * A connection is asked every `beatMs`, and is taken for gone when two in a row got nothing back, or an Enter has waited three. `slowMs`: from then
 * on the wait is said. `quietMs`: after something typed was thrown away, what follows it at once is thrown away too.
 */
const beatMs = 2000, slowMs = 1000, quietMs = 1000;
type State = Extract<TerminalPush, { kind: "state" }>["state"];

export interface TerminalDeps {
  /** Throws when one cannot be made now. */
  socket(sessionId: string, id: string): WebSocket;
  /** Null: the service could not be asked. */
  list(sessionId: string): Promise<TerminalList | null>;
  beatMs?: number; slowMs?: number; quietMs?: number;
}
interface Size { cols: number; rows: number }

class Attached {
  private socket: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private held: Buffer[] = [];
  private heldBytes = 0;
  private heldReplayed = false;
  /** How much of what comes next was kept by the service and is being sent again. */
  private replaying = 0;
  private flushing: ReturnType<typeof setTimeout> | null = null;
  private tries = 0;
  private ready = false;
  /** There is nothing to come back to: the shell ended, or the terminal is not this window's any more. */
  private over = false;
  private left = false;
  private beating: ReturnType<typeof setInterval> | null = null;
  /** Asked this many times since anything last came. */
  private unanswered = 0;
  /** Each question has a number, and remembers how much typed had been written before it: its answer says all that got there. */
  private asked = 0;
  private readonly questions = new Map<number, { covers: number; heard(yes: boolean): void }>();
  private typed = 0;
  private arrived = 0;
  /** Typed and not written: an Enter, and what was typed behind it. */
  private readonly queue: Array<{ data: string; done(sent: boolean): void }> = [];
  private since = 0;
  private slow: ReturnType<typeof setTimeout> | null = null;
  private saidSlow = false;
  private lastTyped = 0;
  /** Something typed was thrown away: what goes on being typed would join what is before the gap, so it goes too, until there is a pause. */
  private gap = false;
  /** Written, with no Enter after it. */
  private openLine = false;
  private half = false;
  private leaving: { give(): void } | null = null;
  constructor(private readonly deps: TerminalDeps, private readonly sessionId: string, private readonly id: string, private readonly size: () => Size | undefined,
    private readonly listener: (push: TerminalPush) => void) { this.connect(); }

  private state(state: State, code?: number | null, reason?: string): void {
    this.flush();
    this.listener({ kind: "state", state, ...typeof code === "number" ? { code } : {}, ...reason ? { reason } : {} });
  }
  private flush(): void {
    if (this.flushing) clearTimeout(this.flushing);
    this.flushing = null;
    if (!this.held.length) return;
    // A copy of its own: a slice of Node's shared buffers would carry more than the output across.
    const bytes = new Uint8Array(this.heldBytes);
    let at = 0;
    for (const part of this.held) { bytes.set(part, at); at += part.length; }
    this.held = []; this.heldBytes = 0;
    this.listener({ kind: "data", bytes, replayed: this.heldReplayed });
  }
  private hold(bytes: Buffer, replayed: boolean): void {
    if (!bytes.length) return;
    // What is sent again and what is new do not travel together.
    if (replayed !== this.heldReplayed) this.flush();
    this.heldReplayed = replayed;
    this.held.push(bytes); this.heldBytes += bytes.length;
    if (this.heldBytes >= gatherBytes) this.flush(); else this.flushing ??= setTimeout(() => this.flush(), gatherMs);
  }
  private connect(): void {
    this.timer = null;
    if (this.left) return;
    this.state("connecting");
    let socket: WebSocket;
    try { socket = this.deps.socket(this.sessionId, this.id); } catch { return this.lost(); }
    this.socket = socket;
    socket.on("message", (data: Buffer, binary) => { if (this.socket === socket && !this.left) { this.unanswered = 0; this.message(data, binary); } });
    socket.on("pong", data => { if (this.socket === socket) this.answered(Number(data.toString())); });
    socket.on("open", () => { if (this.socket === socket) this.beat(); });
    socket.on("close", code => { if (this.socket === socket) this.closed(code); });
    socket.on("error", () => { /* a close follows */ });
  }
  private beat(): void {
    this.unanswered = 0;
    const every = this.deps.beatMs ?? beatMs;
    this.beating = setInterval(() => {
      // What comes in says nothing about what goes out: an Enter is not held for ever by a connection that only brings.
      if (this.unanswered >= 2 || this.queue.length && Date.now() - this.since > 3 * every) return this.drop();
      this.unanswered += 1;
      void this.ask();
    }, every);
  }
  /** Resolves true when the answer comes, false when the connection is given up first. */
  private ask(): Promise<boolean> {
    const socket = this.socket;
    if (!socket || socket.readyState !== socket.OPEN) return Promise.resolve(false);
    const number = ++this.asked;
    return new Promise(done => {
      this.questions.set(number, { covers: this.typed, heard: done });
      socket.ping(String(number));
    });
  }
  private answered(number: number): void {
    this.unanswered = 0;
    for (const [asked, question] of this.questions) {
      if (asked > number) break;
      this.questions.delete(asked);
      this.arrived = Math.max(this.arrived, question.covers);
      question.heard(true);
    }
  }
  /** The connection is done with: what is asked will not be answered, what waits is thrown away, and what was typed and not known to be there is said. */
  private forget(): void {
    if (this.beating) clearInterval(this.beating);
    this.beating = null;
    for (const question of this.questions.values()) question.heard(false);
    this.questions.clear();
    const waiting = this.queue.splice(0), maybe = this.typed > this.arrived, lost = maybe || waiting.length > 0;
    for (const item of waiting) item.done(false);
    this.unslow();
    this.typed = this.arrived = 0;
    if (this.over || this.left) return;
    if (lost) { this.gap = true; this.listener({ kind: "unsent", maybe }); }
    if (maybe || this.openLine) this.half = true;
  }
  /** Reset now, with what had not left, and made again after a while. For a network known or thought to be gone. */
  drop(): void {
    if (this.leaving) return this.leaving.give();
    const socket = this.socket;
    if (!socket || this.over || this.left) return;
    this.socket = null; this.ready = false;
    cut(socket);
    this.forget();
    this.lost();
  }
  private message(data: Buffer, binary: boolean): void {
    if (binary) {
      const again = Math.min(this.replaying, data.length);
      this.replaying -= again;
      this.hold(data.subarray(0, again), true);
      this.hold(data.subarray(again), false);
      return;
    }
    let frame: TerminalServerFrame;
    try { frame = JSON.parse(data.toString()) as TerminalServerFrame; } catch { return; }
    if (frame?.type === "ready") {
      // What follows is what the service kept, from its beginning: it replaces what is on screen.
      this.flush();
      this.listener({ kind: "reset" });
      this.ready = true; this.tries = 0; this.replaying = frame.replayed;
      this.state("open");
      if (this.half) { this.half = false; this.listener({ kind: "halfLine" }); }
      const size = this.size();
      if (size) this.resize(size);
    } else if (frame?.type === "exit") { this.over = true; this.state("exited", frame.code); }
    else if (frame?.type === "closed") { this.over = true; this.state("exited", null, frame.reason); }
    else if (frame?.type === "commandExit") { this.flush(); this.listener({ kind: "command", code: frame.code }); }
  }
  private closed(code: number): void {
    if (this.leaving) return this.leaving.give();
    this.socket = null; this.ready = false;
    if (this.left) return;
    this.flush();
    this.forget();
    if (this.over) return;
    if (code === 4409) { this.over = true; return this.state("elsewhere"); }
    if (code === 4403 || code === 4404) { this.over = true; return this.state("exited"); }
    // Fell behind the output: at once, and what was kept comes first.
    if (code === 4408) return this.connect();
    this.lost();
  }
  private lost(): void {
    this.state("lost");
    this.timer = setTimeout(() => void this.again(), waits[Math.min(this.tries++, waits.length - 1)]);
  }
  /** A refused connection says nothing about why: whether there is still such a terminal is asked first. */
  private async again(): Promise<void> {
    this.timer = null;
    const list = await this.deps.list(this.sessionId).catch(() => null);
    if (this.left || this.over) return;
    if (list && !list.items.some(item => item.id === this.id && item.state !== "closed")) { this.over = true; return this.state("exited"); }
    this.connect();
  }

  private here(): boolean { return this.socket !== null && this.ready && !this.over && this.socket.readyState === this.socket.OPEN; }
  /** False: it did not go, and is not kept to go later. */
  input(data: string): Promise<boolean> {
    const now = Date.now(), paused = now - this.lastTyped >= (this.deps.quietMs ?? quietMs);
    this.lastTyped = now;
    if (this.gap && paused && this.here()) this.gap = false;
    if (this.gap || !this.here()) {
      // Also with no connection and nothing of before on its way: what is typed on once there is one would begin in the middle.
      this.gap = true;
      if (!this.over && !this.left) this.listener({ kind: "unsent", maybe: false });
      return Promise.resolve(false);
    }
    // With nothing waiting ahead of it, a plain key goes at once.
    if (!this.queue.length && !/[\r\n]/.test(data)) return Promise.resolve(this.write(data));
    return new Promise(done => {
      this.queue.push({ data, done });
      if (this.queue.length === 1) void this.release();
    });
  }
  private write(data: string): true {
    const socket = this.socket!, bytes = new TextEncoder().encode(data);
    for (let at = 0; at < bytes.length; at += piece) socket.send(bytes.subarray(at, at + piece));
    this.typed += 1;
    // Enter and Ctrl-C leave the shell on a line of its own again.
    this.openLine = !/[\r\n\x03]$/.test(data);
    void this.ask();
    return true;
  }
  /** Asks whether the connection is there, and on the answer writes all that waits: however much was typed meanwhile, one round trip. */
  private async release(): Promise<void> {
    this.since = Date.now();
    this.slow = setTimeout(() => { this.saidSlow = true; this.listener({ kind: "slow", waiting: true }); }, this.deps.slowMs ?? slowMs);
    // False: given up, and `forget` has thrown the line away. Left: `finish` sees it through.
    if (!await this.ask() || this.left) return;
    this.unslow();
    this.send();
  }
  private send(): void {
    const here = this.here();
    // The answer came together with the close: what waited for it does not go, which is a gap like any other.
    if (!here && this.queue.length) { this.gap = true; if (!this.over && !this.left) this.listener({ kind: "unsent", maybe: false }); }
    for (const item of this.queue.splice(0)) item.done(here && this.write(item.data));
  }
  private unslow(): void {
    if (this.slow) clearTimeout(this.slow);
    this.slow = null;
    if (!this.saidSlow) return;
    this.saidSlow = false;
    if (!this.left) this.listener({ kind: "slow", waiting: false });
  }
  resize({ cols, rows }: Size): void {
    if (this.ready && !this.over && this.socket && this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify({ type: "resize", cols, rows }));
  }
  /**
   * Looked away from. With nothing on its way the connection is closed. Otherwise it is kept until what was typed is known to be there, and reset
   * if that does not come soon: it must not arrive long after nobody is looking.
   */
  leave(): Promise<void> {
    this.left = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.flushing) clearTimeout(this.flushing);
    this.held = [];
    const socket = this.socket, close = () => { this.forget(); socket?.close(1000); this.socket = null; };
    if (!socket || !this.here() || !this.queue.length && this.typed <= this.arrived) { close(); return Promise.resolve(); }
    return new Promise(done => {
      const give = () => {
        clearTimeout(late); this.leaving = null;
        cut(socket); this.socket = null; this.forget(); done();
      };
      const late = setTimeout(give, 2 * (this.deps.beatMs ?? beatMs));
      this.leaving = { give };
      void (async () => {
        while (this.queue.length || this.typed > this.arrived) {
          if (!await this.ask() || !this.leaving) return;
          this.send();
        }
        clearTimeout(late); this.leaving = null;
        close(); done();
      })();
    });
  }
}

export class Terminals {
  private readonly looked = new Map<string, Set<Attached>>();
  /** Looked away from, with something typed still on its way. */
  private readonly going = new Set<Attached>();
  /** Kept apart from the connection: the page says its size before there is one. */
  private readonly sizes = new Map<string, Size>();
  constructor(private readonly deps: TerminalDeps) {}

  watch(sessionId: string, id: string, listener: (push: TerminalPush) => void): () => void {
    const key = `${sessionId}:${id}`, set = this.looked.get(key) ?? new Set<Attached>();
    this.looked.set(key, set);
    const attached = new Attached(this.deps, sessionId, id, () => this.sizes.get(key), listener);
    set.add(attached);
    return () => { this.let(attached); set.delete(attached); if (!set.size && this.looked.get(key) === set) this.looked.delete(key); };
  }
  private let(attached: Attached): void {
    this.going.add(attached);
    void attached.leave().then(() => this.going.delete(attached));
  }
  /** To the connection made last: the service keeps only that one. */
  private last(key: string): Attached | undefined { return [...this.looked.get(key) ?? []].at(-1); }
  input(sessionId: string, id: string, data: string): Promise<boolean> { return this.last(`${sessionId}:${id}`)?.input(data) ?? Promise.resolve(false); }
  /** The network is gone, or the computer slept: no connection from before is trusted with another key. */
  drop(): void { for (const attached of [...[...this.looked.values()].flatMap(set => [...set]), ...this.going]) attached.drop(); }
  resize(sessionId: string, id: string, size: Size): void {
    this.sizes.set(`${sessionId}:${id}`, size);
    this.last(`${sessionId}:${id}`)?.resize(size);
  }
  stop(): void {
    for (const set of this.looked.values()) for (const attached of set) this.let(attached);
    for (const attached of this.going) attached.drop();
    this.looked.clear(); this.sizes.clear();
  }
}
