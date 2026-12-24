/**
 * The connections to the terminals that are looked at. One for each watching; leaving it lets go of the terminal and ends nothing. What is typed
 * while there is no connection is not kept: it must not run later, unseen. A network that drops without a word leaves the connection looking open,
 * so it is asked after every few seconds, and one that does not answer is reset with whatever had not left this computer. A line with Enter in it
 * is only written once the connection has just answered. Nothing typed or printed is written down on this computer.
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
/** A connection is asked every `beatMs`, and is taken for gone when two in a row got nothing back. `answerMs`: how long Enter waits for that. */
const beatMs = 2000, answerMs = 1000;
type State = Extract<TerminalPush, { kind: "state" }>["state"];

export interface TerminalDeps {
  /** Throws when one cannot be made now. */
  socket(sessionId: string, id: string): WebSocket;
  /** Null: the service could not be asked. */
  list(sessionId: string): Promise<TerminalList | null>;
  beatMs?: number; answerMs?: number;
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
  /** What is typed goes in its turn: nothing overtakes a line that waits to know the connection is there. */
  private turn: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private dropped = 0;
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
    this.beating = setInterval(() => {
      if (this.unanswered >= 2) return this.drop();
      this.unanswered += 1;
      this.ask();
    }, this.deps.beatMs ?? beatMs);
  }
  /** Resolves with whether an answer came in time. */
  private ask(): Promise<boolean> {
    const socket = this.socket;
    if (!socket || socket.readyState !== socket.OPEN) return Promise.resolve(false);
    const number = ++this.asked;
    return new Promise(done => {
      const late = setTimeout(() => done(false), this.deps.answerMs ?? answerMs);
      this.questions.set(number, { covers: this.typed, heard: yes => { clearTimeout(late); done(yes); } });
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
  /** The connection is done with: what is asked will not be answered, and what was typed and not known to be there is said to be lost. */
  private forget(): void {
    if (this.beating) clearInterval(this.beating);
    this.beating = null;
    for (const question of this.questions.values()) question.heard(false);
    this.questions.clear();
    const lost = this.typed > this.arrived;
    this.typed = this.arrived = 0;
    if (lost && !this.over && !this.left) this.listener({ kind: "unsent" });
  }
  /** Reset now, with what had not left, and made again after a while. For a network known or thought to be gone. */
  drop(): void {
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
      const size = this.size();
      if (size) this.resize(size);
    } else if (frame?.type === "exit") { this.over = true; this.state("exited", frame.code); }
    else if (frame?.type === "closed") { this.over = true; this.state("exited", null, frame.reason); }
    else if (frame?.type === "commandExit") { this.flush(); this.listener({ kind: "command", code: frame.code }); }
  }
  private closed(code: number): void {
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

  /** False: it did not go, and is not kept to go later. */
  input(data: string): Promise<boolean> {
    const socket = this.socket, here = () => socket !== null && this.socket === socket && this.ready && !this.over && socket.readyState === socket.OPEN;
    const refused = () => { if (!this.over && !this.left) this.listener({ kind: "unsent" }); return false; };
    if (!here()) return Promise.resolve(refused());
    const enter = /[\r\n]/.test(data), dropped = this.dropped;
    this.waiting += 1;
    const write = async () => {
      // What was typed behind a line that did not go was typed as if it had: it does not go either.
      if (dropped !== this.dropped || !here()) return refused();
      if (enter && !(await this.ask() && here())) { this.dropped += 1; return refused(); }
      const bytes = new TextEncoder().encode(data);
      for (let at = 0; at < bytes.length; at += piece) socket!.send(bytes.subarray(at, at + piece));
      this.typed += 1;
      void this.ask();
      return true;
    };
    // With nothing waiting ahead of it, a plain key goes at once.
    const gone = this.waiting === 1 && !enter ? write() : this.turn.then(write);
    this.turn = gone.finally(() => { this.waiting -= 1; });
    return gone;
  }
  resize({ cols, rows }: Size): void {
    if (this.ready && !this.over && this.socket && this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify({ type: "resize", cols, rows }));
  }
  leave(): void {
    this.left = true;
    this.forget();
    if (this.timer) clearTimeout(this.timer);
    if (this.flushing) clearTimeout(this.flushing);
    this.held = [];
    this.socket?.close(1000);
    this.socket = null;
  }
}

export class Terminals {
  private readonly looked = new Map<string, Set<Attached>>();
  /** Kept apart from the connection: the page says its size before there is one. */
  private readonly sizes = new Map<string, Size>();
  constructor(private readonly deps: TerminalDeps) {}

  watch(sessionId: string, id: string, listener: (push: TerminalPush) => void): () => void {
    const key = `${sessionId}:${id}`, set = this.looked.get(key) ?? new Set<Attached>();
    this.looked.set(key, set);
    const attached = new Attached(this.deps, sessionId, id, () => this.sizes.get(key), listener);
    set.add(attached);
    return () => { attached.leave(); set.delete(attached); if (!set.size && this.looked.get(key) === set) this.looked.delete(key); };
  }
  /** To the connection made last: the service keeps only that one. */
  private last(key: string): Attached | undefined { return [...this.looked.get(key) ?? []].at(-1); }
  input(sessionId: string, id: string, data: string): Promise<boolean> { return this.last(`${sessionId}:${id}`)?.input(data) ?? Promise.resolve(false); }
  /** The network is gone, or the computer slept: no connection from before is trusted with another key. */
  drop(): void { for (const set of this.looked.values()) for (const attached of set) attached.drop(); }
  resize(sessionId: string, id: string, size: Size): void {
    this.sizes.set(`${sessionId}:${id}`, size);
    this.last(`${sessionId}:${id}`)?.resize(size);
  }
  stop(): void {
    for (const set of this.looked.values()) for (const attached of set) attached.leave();
    this.looked.clear(); this.sizes.clear();
  }
}
