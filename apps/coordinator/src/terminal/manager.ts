// The owner's terminals on a Session they opened: one pseudo-terminal each, in that Session's working directory, from a clean environment.
// A terminal keeps running with nobody connected (a laptop closed for the night does not stop the owner's dev server); it is ended when the
// owner closes it, the Session ends or is kept, the service stops, access is gone (terminals turned off, no longer the owner, the Session not
// open), or nobody has connected for 24 hours. Its last 256 KB of output stay in memory for whoever connects next; nothing is written down
// but who opened and closed it, when and why, and how to find its processes again.
import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import type { TerminalCloseReason, TerminalRecord } from "@evoloop/adapter-postgres/terminal";
import type { Terminal, TerminalServerFrame } from "@evoloop/contracts/terminal";
import { cleanEnvironment, exitMarker, shellEndMarker, shellLaunch, type PtyProcess, type SpawnPty } from "./pty.js";
import { executableNames, leftByExitedShell, shellState, terminalProcesses, type ProcessFact, type ShellState } from "./processes.js";

/**
 * Input that is only escape sequences: what a terminal reports by itself (focus ESC[I / ESC[O, the cursor's place ESC[r;cR, a mouse
 * report, an OSC reply) or a key that only moves (arrows, Home, End). None of them answers a question or runs anything.
 * `ESC[M` is only ever the start of a mouse report: read in two ways, a long run of them would hold the service for minutes.
 */
export function onlyReports(text: string): boolean {
  return /^(?:\u001b\[(?!M)[\d;?<>]*[ -\/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001bO[@-~]|\u001b\[M[\s\S]{3})+$/.test(text);
}

/** Processes from two lists, each once (by pid and start time). */
function union(found: Array<{ pid: number; startedAt: string }>, seen: Array<{ pid: number; startedAt: string }>): Array<{ pid: number; startedAt: string }> {
  const out = new Map<string, { pid: number; startedAt: string }>();
  for (const p of [...found, ...seen]) out.set(`${p.pid}:${p.startedAt}`, { pid: p.pid, startedAt: p.startedAt });
  return [...out.values()];
}

export const REPLAY_BYTES = 256 * 1024;
export const UNATTENDED_MS = 24 * 60 * 60 * 1000;
export const SWEEP_MS = 30_000;
/** How often an open terminal's processes are looked at (in memory): what its shell leaves behind when it exits is still known then. */
export const WATCH_MS = 5_000;
/** The most a line waits before it goes to the shell (for the scene to hear the owner is at work, and for a look at the processes). */
export const BEFORE_LINE_MS = 200;
/** The shell idle this long (at two looks in a row): the owner is no longer at work in this terminal. */
export const CALM_MS = 500;
export const MAX_PER_SESSION = 8;
/** An exited terminal keeps this much of its output (for its exit to be read), and is let go this long after it exited with nobody on it. */
export const EXITED_KEEP_BYTES = 16 * 1024;
export const EXITED_KEEP_MS = 60 * 60 * 1000;
const DROPPED_NOTE = Buffer.from("\r\n[前面的输出太长，没留]\r\n", "utf8");

/** A connection to a terminal, as the WebSocket gives it (or a test). */
export interface Attachment { sendBinary(data: Buffer): void; sendText(frame: TerminalServerFrame): void; close(code: number, reason: string): void }
export interface TerminalStore {
  claim(row: { projectId: string; terminalId: string; sessionId: string; operationId: string; actorId: string; withCommand: boolean; host: string; at: string }):
    Promise<{ record: TerminalRecord; created: boolean } | null>;
  started(projectId: string, terminalId: string, process: { pid: number; startedAt: string; tty: string | null }): Promise<void>;
  snapshot(projectId: string, terminalId: string, processes: Array<{ pid: number; startedAt: string }>): Promise<void>;
  close(projectId: string, terminalId: string, reason: TerminalCloseReason, at: string, exitCode: number | null): Promise<void>;
  forSession(projectId: string, sessionId: string, limit?: number): Promise<TerminalRecord[]>;
  leftOpen(host: string): Promise<TerminalRecord[]>;
}
export interface ManagerDeps {
  pty(): { spawn: SpawnPty } | { problem: string };
  store: TerminalStore;
  host: string;
  env: NodeJS.ProcessEnv;
  now(): string;
  ids(): string;
  listProcesses(): Promise<ProcessFact[]>;
  endProcesses(targets: Array<{ pid: number; startedAt: string }>): Promise<number>;
  /** Whether the owner may still have terminals on this Session (terminals on, still the owner, the Session open): null, or why not. */
  stillAllowed(projectId: string, sessionId: string, actorId: string): Promise<string | null>;
  /**
   * The session scene (S2): told the owner is at work in a terminal (true, before a line goes to the shell) and done (false, once the shell is
   * idle again at its prompt, or the terminal ends). Absent when there is no scene to tell.
   */
  activity?(projectId: string, sessionId: string, terminalId: string, active: boolean): Promise<void>;
  /** A shell's state on its terminal (see `shellState`); null: cannot tell. Default: `ps`. */
  shellState?(shellPid: number): Promise<ShellState | null>;
  /** How often the owner's shell is looked at while the owner is at work (default 1 second; tests shorten it). */
  calmTickMs?: number;
  /** Programs' names (the executable's file name only). Default: /proc or lsof. */
  names?(pids: number[]): Promise<Map<number, string>>;
  onError(error: unknown, context: string): void;
}

/** Thrown for what the owner did wrong or cannot do; the route turns it into a status and the sentence. */
export class TerminalRefused extends Error {
  constructor(readonly code: "TERMINAL_UNAVAILABLE" | "TERMINAL_LIMIT" | "NOT_FOUND" | "OPERATION_CONFLICT" | "SESSION_UNAVAILABLE", message: string) { super(message); }
}

interface Live {
  projectId: string; sessionId: string; id: string; actorId: string; title: string; command: string | null; nonce: string;
  pty: PtyProcess | null; shell: { pid: number; startedAt: string } | null; tty: string | null; openedAt: string;
  state: "open" | "exited" | "closed"; exitCode: number | null; commandExit: number | null; closedAt: string | null;
  cols: number; rows: number; exitedAt: number | null;
  /** The output kept for the next connection, oldest first, at most REPLAY_BYTES; `dropped`: older output was let go. */
  kept: Buffer[]; keptBytes: number; dropped: boolean; tail: string;
  attachment: Attachment | null; lastAttachedAt: number;
  /** Its processes at the last look (every WATCH_MS, and before every line): pid and start time. */
  seen: Array<{ pid: number; startedAt: string }>;
  /** Lines go to the shell one after another through this, each after its wait. */
  chain: Promise<void>;
  /** The scene was told the owner is at work here, and not yet that they are done; the shell has been idle since `calmSince`; the last line came at `lineAt`. */
  active: boolean; calmSince: number | null; calmTimer: NodeJS.Timeout | null; checking: boolean;
  /** The shell's first prompt has been seen (idle, output quiet); and when output last came. Before that nothing counts as done. */
  prompted: boolean; lastOutputAt: number; lineAt: number;
  /** Before the first prompt: the other members of the shell's group at the last look, and how many looks in a row they were the same. After
   * it: those, its settings' own (a program they left in the shell's group), which never count as the owner's work. */
  members: string | null; same: number; settings: Set<string>;
  /** The owner has typed a line (then, at a first prompt, only what started before the line can be the settings' own). */
  typed: boolean;
  /** Its processes being ended (by exited() or end()): a later close waits for it before it tells "done". */
  settling: Promise<void> | null;
  /** The owner's shell inside the holder (its child), once known. */
  inner: number | null;
}

export class TerminalManager {
  private readonly live = new Map<string, Live>();
  private readonly opening = new Map<string, Promise<Terminal>>();
  /** Opens under way per Session, counted at once, so several sent together never pass the limit between them. */
  private readonly pending = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private watcher: NodeJS.Timeout | null = null;
  constructor(private readonly deps: ManagerDeps) {}

  /** Why a terminal cannot be opened on this machine at all (its component did not install), or null. */
  unavailable(): string | null { const pty = this.deps.pty(); return "problem" in pty ? pty.problem : null; }

  /**
   * Open a terminal, once per operation: the same operation (repeated, or sent twice at once) gives the same terminal and never a second
   * one. `cwd` is the Session's working directory as the service keeps it, never a path from the client.
   */
  open(projectId: string, sessionId: string, actorId: string, cwd: string, request: { operationId: string; cols: number; rows: number; command?: string | undefined }): Promise<Terminal> {
    const key = `${projectId}:${request.operationId}`;
    const same = this.opening.get(key);
    if (same) return same;
    const sessionKey = `${projectId}:${sessionId}`;
    // Counted before it starts (its synchronous start reads the count), and let go when it is done either way.
    this.pending.set(sessionKey, (this.pending.get(sessionKey) ?? 0) + 1);
    const work = this.openOnce(projectId, sessionId, actorId, cwd, request, sessionKey).finally(() => {
      this.opening.delete(key);
      this.pending.set(sessionKey, (this.pending.get(sessionKey) ?? 1) - 1);
    });
    this.opening.set(key, work);
    return work;
  }

  private async openOnce(projectId: string, sessionId: string, actorId: string, cwd: string, request: { operationId: string; cols: number; rows: number; command?: string | undefined },
    sessionKey: string): Promise<Terminal> {
    // Counted before anything waits: the open ones, and the others being opened now (this one among them).
    const openNow = [...this.live.values()].filter(t => t.projectId === projectId && t.sessionId === sessionId && t.state === "open").length;
    const tooMany = openNow + (this.pending.get(sessionKey) ?? 0) > MAX_PER_SESSION;
    const pty = this.deps.pty();
    if ("problem" in pty) throw new TerminalRefused("TERMINAL_UNAVAILABLE", pty.problem);
    const claimed = await this.deps.store.claim({ projectId, terminalId: this.deps.ids(), sessionId, operationId: request.operationId, actorId,
      withCommand: !!request.command, host: this.deps.host, at: this.deps.now() });
    if (!claimed) throw new TerminalRefused("OPERATION_CONFLICT", "这个操作号已经用来开过别的终端");
    const known = this.live.get(claimed.record.terminalId);
    if (!claimed.created) {
      if (known) return this.view(known);
      return this.recordView(claimed.record);
    }
    const id = claimed.record.terminalId;
    if (tooMany) {
      await this.deps.store.close(projectId, id, "spawn_failed", this.deps.now(), null);
      throw new TerminalRefused("TERMINAL_LIMIT", `这个会话已经开着 ${MAX_PER_SESSION} 个终端，先关掉一个`);
    }
    let real: string;
    try { real = await realpath(cwd); if (!(await stat(real)).isDirectory()) throw new Error("not a directory"); }
    catch {
      await this.deps.store.close(projectId, id, "spawn_failed", this.deps.now(), null);
      throw new TerminalRefused("SESSION_UNAVAILABLE", "这个会话的工作目录不在了，开不了终端");
    }
    const nonce = randomBytes(12).toString("hex");
    const command = request.command ?? null;
    const launch = shellLaunch(this.deps.env.SHELL, command, nonce);
    const sessionCount = [...this.live.values()].filter(t => t.projectId === projectId && t.sessionId === sessionId).length;
    const live: Live = { projectId, sessionId, id, actorId, title: command ?? `终端 ${sessionCount + 1}`, command, nonce, pty: null, shell: null, tty: null,
      openedAt: claimed.record.openedAt, state: "open", exitCode: null, commandExit: null, closedAt: null, cols: request.cols, rows: request.rows, exitedAt: null,
      kept: [], keptBytes: 0, dropped: false, tail: "", attachment: null, lastAttachedAt: Date.now(), seen: [],
      chain: Promise.resolve(), active: false, calmSince: null, calmTimer: null,
      checking: false, inner: null, prompted: false, lastOutputAt: Date.now(), lineAt: Date.now(), members: null, same: 0, settings: new Set(), typed: false, settling: null };
    try {
      live.pty = pty.spawn(launch.file, launch.args, { cols: request.cols, rows: request.rows, cwd: real, env: { ...cleanEnvironment(this.deps.env), ...launch.extraEnv },
        name: "xterm-256color", encoding: "utf8" });
    } catch (error) {
      await this.deps.store.close(projectId, id, "spawn_failed", this.deps.now(), null);
      throw new TerminalRefused("TERMINAL_UNAVAILABLE", `终端起不来：${(error as Error).message.slice(0, 160)}`);
    }
    this.live.set(id, live);
    live.pty.onData(data => this.output(live, data));
    live.pty.onExit(event => { void this.exited(live, event.exitCode); });
    const ptyName = (live.pty as unknown as { _pty?: string })._pty;
    live.tty = ptyName ? ptyName.replace(/^\/dev\//, "") : null;
    const fact = (await this.deps.listProcesses().catch(() => [])).find(p => p.pid === live.pty!.pid);
    live.shell = { pid: live.pty.pid, startedAt: fact?.startedAt ?? this.deps.now() };
    await this.deps.store.started(projectId, id, { pid: live.shell.pid, startedAt: live.shell.startedAt, tty: live.tty });
    // Watched from the start, so that its first prompt (and what its settings leave in its group) is known before the first line is typed:
    // otherwise what that line starts would be taken for the settings' own. A re-run is at work from the start.
    if (this.deps.activity) this.startWatch(live);
    if (command !== null) void this.atWork(live).catch(() => {});
    return this.view(live);
  }

  private output(live: Live, data: string): void {
    live.lastOutputAt = Date.now();
    const bytes = Buffer.from(data, "utf8");
    live.kept.push(bytes); live.keptBytes += bytes.length;
    while (live.keptBytes > REPLAY_BYTES && live.kept.length > 1) { live.keptBytes -= live.kept.shift()!.length; live.dropped = true; }
    if (live.keptBytes > REPLAY_BYTES) { const only = live.kept[0]!; live.kept[0] = only.subarray(only.length - REPLAY_BYTES); live.keptBytes = REPLAY_BYTES; live.dropped = true; }
    const seen = live.tail + data;
    if (live.command !== null && live.commandExit === null) {
      const code = exitMarker(seen, live.nonce);
      // The re-run is over; the interactive shell that follows loads its settings first: its first prompt is waited for again.
      if (code !== null) { live.commandExit = code; live.prompted = false; live.members = null; live.same = 0; live.calmSince = null; live.attachment?.sendText({ type: "commandExit", code }); }
    }
    if (live.state === "open") {
      const code = shellEndMarker(seen, live.nonce);
      if (code !== null) void this.exited(live, code, "held");
    }
    live.tail = seen.slice(-256);
    live.attachment?.sendBinary(bytes);
  }

  /**
   * The shell exited. Normally the holding `sh` says so ("held") and is still there, holding the device: everything on the device or under
   * it, started since the terminal opened, is this terminal's, a job let go with nohup included; those are ended, then the holder. When the
   * holder itself went ("gone": killed from outside), the device may already be someone else's: only what was seen as this terminal's, by
   * pid and start time.
   */
  private async exited(live: Live, exitCode: number, how: "held" | "gone" = "gone"): Promise<void> {
    if (live.state !== "open") return;
    live.state = "exited"; live.exitCode = exitCode; live.exitedAt = Date.now();
    live.attachment?.sendText({ type: "exit", code: exitCode, signal: null });
    const holder = live.shell, handle = live.pty, exitedAt = Date.now();
    live.settling = (async () => {
      const all = await this.deps.listProcesses().catch(() => null);
      // Held: the device is still this terminal's, so all on it or under the holder. Gone: only what can be tied to the holder (seen as its,
      // or descending from it or from those, started before it went); a device the system gave to a new window meanwhile is not enough.
      const found = !all || !holder ? [] : how === "held" ? terminalProcesses(all, holder, live.tty, live.openedAt) : leftByExitedShell(all, holder, live.seen, live.openedAt, exitedAt);
      await this.deps.endProcesses(union(found, live.seen).filter(p => p.pid !== holder?.pid)).catch(error => this.deps.onError(error, `terminal ${live.id} exit`));
      // Then the holder, through our own handle (it is waiting; the device goes back to the system with it).
      if (how === "held" && handle) try { handle.kill("SIGKILL"); } catch { /* already gone */ }
    })();
    await live.settling;
    this.calm(live);
    // After this the device and the holder's pid are no longer this terminal's: the next terminal often gets the same device, and the pid
    // goes to someone else; closing this one later reaches neither.
    live.tty = null; live.shell = null; live.pty = null; live.seen = [];
    if (live.keptBytes > EXITED_KEEP_BYTES) { const all = Buffer.concat(live.kept); live.kept = [all.subarray(all.length - EXITED_KEEP_BYTES)]; live.keptBytes = EXITED_KEEP_BYTES; live.dropped = true; }
    live.closedAt = this.deps.now();
    await this.deps.store.close(live.projectId, live.id, "closed", live.closedAt, exitCode).catch(error => this.deps.onError(error, `terminal ${live.id} record`));
  }


  /** End a terminal now: its connection is told why, its processes (all of them, background jobs too) are ended, the record says why. */
  async close(projectId: string, terminalId: string, reason: TerminalCloseReason): Promise<void> {
    const live = this.live.get(terminalId);
    if (!live || live.projectId !== projectId) throw new TerminalRefused("NOT_FOUND", "没有这个终端");
    await this.end(live, reason);
    this.live.delete(terminalId);
  }

  private async end(live: Live, reason: TerminalCloseReason): Promise<void> {
    const wasOpen = live.state === "open";
    live.state = "closed";
    live.attachment?.sendText({ type: "closed", reason: CLOSE_WORDS[reason] });
    live.attachment?.close(reason === "access_lost" ? 4403 : 1000, reason);
    live.attachment = null;
    // Already being ended (closed twice, or its shell exited and its processes are still being ended): "done" waits for that.
    if (!wasOpen) { await live.settling; this.calm(live); live.closedAt ??= this.deps.now(); return; }
    live.settling = (async () => {
      // Listed first, while the shell and its children are still linked (once the shell is gone, a background job is nobody's child and may
      // be off the device); then the shell; then all of them, those that ignore SIGHUP (nohup) killed after the grace.
      const all = await this.deps.listProcesses().catch(() => null);
      const targets = union(all && live.shell ? terminalProcesses(all, live.shell, live.tty, live.openedAt) : [], live.seen);
      // The shell through our own handle: it has not exited (its exit would have been seen), so its pid is still its own, even when ps failed.
      if (live.pty) try { live.pty.kill("SIGHUP"); } catch { /* already gone */ }
      if (targets.length) await this.deps.endProcesses(targets).catch(error => this.deps.onError(error, `terminal ${live.id} end`));
    })();
    await live.settling;
    this.calm(live);
    live.closedAt ??= this.deps.now();
    await this.deps.store.close(live.projectId, live.id, reason, live.closedAt, live.exitCode).catch(error => this.deps.onError(error, `terminal ${live.id} record`));
  }

  /** The Session ends or is kept (S1 calls this before it touches the working directory): its terminals are ended first. */
  async closeSession(projectId: string, sessionId: string, reason: "session_ended" | "kept"): Promise<void> {
    for (const live of [...this.live.values()].filter(t => t.projectId === projectId && t.sessionId === sessionId)) {
      await this.end(live, reason);
      this.live.delete(live.id);
    }
  }
  /** The shells of a Session's open terminals (the scene marks the ports they started as the owner's). */
  terminalPids(sessionId: string): number[] {
    return [...this.live.values()].filter(t => t.sessionId === sessionId && t.state === "open" && t.shell).map(t => t.shell!.pid);
  }
  /**
   * What still runs in a terminal besides its shell (a dev server put in the background, say), by name: what closing it will end too. The
   * page says so before the owner closes it.
   */
  async running(projectId: string, terminalId: string): Promise<Array<{ pid: number; name: string }>> {
    const live = this.live.get(terminalId);
    if (!live || live.projectId !== projectId) throw new TerminalRefused("NOT_FOUND", "没有这个终端");
    if (live.state !== "open" || !live.shell) return [];
    const all = await this.deps.listProcesses();
    const holder = live.shell.pid;
    // Not the holder, nor the owner's shell inside it (its child).
    const found = terminalProcesses(all, live.shell, live.tty, live.openedAt).filter(p => p.pid !== holder && p.ppid !== holder);
    const names = await (this.deps.names ?? executableNames)(found.map(p => p.pid)).catch(() => new Map<number, string>());
    return found.map(p => ({ pid: p.pid, name: names.get(p.pid) ?? "（不知道名字）" }));
  }

  /** The terminals still open on a Session, for the end-of-session dialog. */
  openTerminals(projectId: string, sessionId: string): Array<{ id: string; title: string }> {
    return [...this.live.values()].filter(t => t.projectId === projectId && t.sessionId === sessionId && t.state === "open").map(t => ({ id: t.id, title: t.title }));
  }

  /** A Session's terminals: those this service runs, then the ones recorded closed (newest first). */
  async list(projectId: string, sessionId: string): Promise<Terminal[]> {
    const running = [...this.live.values()].filter(t => t.projectId === projectId && t.sessionId === sessionId);
    const ids = new Set(running.map(t => t.id));
    const past = (await this.deps.store.forSession(projectId, sessionId, 20)).filter(r => !ids.has(r.terminalId));
    return [...running.map(t => this.view(t)), ...past.map(r => this.recordView(r))];
  }
  terminalOf(projectId: string, terminalId: string): { sessionId: string; actorId: string } | null {
    const live = this.live.get(terminalId);
    return live && live.projectId === projectId ? { sessionId: live.sessionId, actorId: live.actorId } : null;
  }

  /**
   * Connect to a terminal: a connection already there is replaced (4409), the kept output is sent again first (with a line saying when the
   * oldest was let go), then what comes. Returns what the connection's input and resizes go to.
   */
  attach(projectId: string, terminalId: string, attachment: Attachment): { input(data: Buffer): void; resize(cols: number, rows: number): void; detach(): void } {
    const live = this.live.get(terminalId);
    if (!live || live.projectId !== projectId) throw new TerminalRefused("NOT_FOUND", "没有这个终端");
    if (live.attachment) live.attachment.close(4409, "另一个连接接走了这个终端");
    live.attachment = attachment;
    live.lastAttachedAt = Date.now();
    const replay = [...(live.dropped ? [DROPPED_NOTE] : []), ...live.kept];
    attachment.sendText({ type: "ready", replayed: replay.reduce((n, b) => n + b.length, 0) });
    for (const chunk of replay) attachment.sendBinary(chunk);
    if (live.commandExit !== null) attachment.sendText({ type: "commandExit", code: live.commandExit });
    if (live.state === "exited") attachment.sendText({ type: "exit", code: live.exitCode, signal: null });
    const decoder = new TextDecoder("utf-8");
    return {
      // In the order typed. A line (Enter) waits only for the scene to hear the owner is at work, when it has not yet, at most BEFORE_LINE_MS:
      // slow or failing, the line goes on all the same. A paste of many lines waits once; held-down Enter never piles up. Processes are not
      // looked at for a line: ending them does not rely on it (the holding sh keeps the device until they are ended).
      input: data => {
        if (live.state !== "open" || live.attachment !== attachment) return;
        const text = decoder.decode(data, { stream: true });
        const line = /[\r\n]/.test(text);
        // A line the owner typed (not the re-run's own start): kept across the re-run's end, so the shell that follows knows a line came.
        if (line) live.typed = true;
        // Not at work: any key the owner presses says so first, Enter or not (zsh's [yn] before rm *, setopt correct, read -q answer with
        // one key). What a terminal sends by itself (focus in and out, where the cursor is) and keys that only move (arrows) do not.
        const key = line || (text.length > 0 && !live.active && !onlyReports(text));
        live.chain = live.chain.then(async () => {
          if (key) {
            if (this.deps.activity && !live.active) {
              let timer: NodeJS.Timeout | undefined;
              await Promise.race([this.atWork(live).catch(() => {}), new Promise(r => { timer = setTimeout(r, BEFORE_LINE_MS); })]);
              clearTimeout(timer);
            } else await this.atWork(live).catch(() => {});
          }
          if (live.state === "open") live.pty?.write(text);
        }).catch(error => this.deps.onError(error, `terminal ${live.id} input`));
      },
      resize: (cols, rows) => {
        if (live.state !== "open" || live.attachment !== attachment) return;
        live.cols = cols; live.rows = rows;
        try { live.pty?.resize(cols, rows); } catch { /* the shell just ended */ }
      },
      detach: () => { if (live.attachment === attachment) { live.attachment = null; live.lastAttachedAt = Date.now(); } },
    };
  }

  /**
   * Every 30 seconds, connected or not: access looked at again (terminals on, still the owner, the Session open), a terminal nobody has
   * connected to for 24 hours ended, and each terminal's processes noted (pid and start time) for finding them after a kill.
   */
  async sweep(): Promise<void> {
    const all = await this.deps.listProcesses().catch(() => null);
    for (const live of [...this.live.values()]) {
      try {
        if (live.state === "exited" && !live.attachment && live.exitedAt !== null && Date.now() - live.exitedAt >= EXITED_KEEP_MS) { this.live.delete(live.id); continue; }
        if (live.state !== "open") continue;
        const refused = await this.deps.stillAllowed(live.projectId, live.sessionId, live.actorId);
        if (refused) { await this.end(live, "access_lost"); this.live.delete(live.id); continue; }
        if (!live.attachment && Date.now() - live.lastAttachedAt >= UNATTENDED_MS) { await this.end(live, "unattended"); this.live.delete(live.id); continue; }
        if (all && live.shell) {
          live.seen = terminalProcesses(all, live.shell, live.tty, live.openedAt).map(p => ({ pid: p.pid, startedAt: p.startedAt }));
          await this.deps.store.snapshot(live.projectId, live.id, live.seen);
        }
      } catch (error) { this.deps.onError(error, `terminal ${live.id} sweep`); }
    }
  }
  /** Tell the scene the owner is at work here (once, until they are done), and start watching for the shell to be idle again. */
  private async atWork(live: Live): Promise<void> {
    if (!this.deps.activity || live.state !== "open") return;
    live.calmSince = null;            // another line: the owner is at work again, whatever was seen before
    // Already at work: the line that started it is still running (an Enter typed while it runs moves nothing). Its start stays where it was,
    // or what that line started would no longer count as its work.
    if (live.active) return;
    live.lineAt = Date.now();
    live.active = true;
    this.startWatch(live);
    await this.deps.activity(live.projectId, live.sessionId, live.id, true);
  }
  private startWatch(live: Live): void {
    if (live.calmTimer) return;
    live.calmTimer = setInterval(() => this.watchCalm(live), this.deps.calmTickMs ?? 1000);
    live.calmTimer.unref();
  }
  /**
   * The owner's shell idle again, as at its prompt, at two looks in a row (a second apart): the owner is done here. Never before the shell's
   * first prompt (while its settings load, its own group is in front and a line typed ahead has not run yet). A re-run is at work until its
   * exit marker. What cannot be told is taken as still at work: later, never early.
   */
  private watchCalm(live: Live): void {
    // Ended or exited: the watch stops; "done" is told by end() and exited() once its processes are ended, never before.
    if (live.state !== "open" || !live.pty) { if (live.calmTimer) { clearInterval(live.calmTimer); live.calmTimer = null; } return; }
    // Its first prompt known and nobody at work: nothing to watch until the next line.
    if (!live.active && live.prompted) { this.calm(live); return; }
    if (live.command !== null && live.commandExit === null) { live.calmSince = null; return; }
    if (live.checking) return;
    live.checking = true;
    void (async () => {
      if (live.inner === null) await this.look(live).catch(() => {});
      const state = live.inner === null ? null : await (this.deps.shellState ?? shellState)(live.inner).catch(() => null);
      if (live.state !== "open" || (!live.active && live.prompted)) return;
      // Cannot tell, a command in front, the shell running a loop of its own, or not waiting in its line editor (its settings still loading,
      // `x=$(sleep 2)`, `sleep 2 & wait`; a shell without one): at work.
      if (!state || !state.front || !state.asleep || state.editing !== true) { live.calmSince = null; live.members = null; live.same = 0; return; }
      const key = (p: { id: string }) => p.id;
      if (!live.prompted) {
        // The first prompt: the shell in front and asleep, its output quiet, and what else is in its group the same at two looks in a row.
        // What is there then is its settings' own (bash keeps `foo &`, `(foo &)`, `nohup foo & disown`, `exec 2> >(tee …)` of .bashrc in the
        // shell's group; zsh a `x=$(foo &)` whose foo stays): never the owner's work, or "done" would never come. But if a line was typed
        // before it, only what started before that line: the rest may be that line's (it cannot be told apart, so it is later, not early).
        const members = state.others.map(key).sort().join(" ");
        if (Date.now() - live.lastOutputAt < 300) { live.members = null; live.same = 0; return; }
        live.same = live.members === members ? live.same + 1 : 1; live.members = members;
        if (live.same >= 2) {
          live.prompted = true;
          live.settings = new Set((live.typed ? state.others.filter(p => Date.parse(p.startedAt) < live.lineAt - p.slack) : state.others).map(key));
          if (!live.active) this.calm(live);
        }
        return;
      }
      // What else is in its group is the owner's work (`x=$(sleep 3)`) unless its settings left it there, or it was there before this line
      // (within how far its start time may be off: whole seconds on macOS, a tenth from the kernel on Linux).
      const work = state.others.filter(p => !live.settings.has(key(p)) && Date.parse(p.startedAt) >= live.lineAt - p.slack);
      if (work.length) { live.calmSince = null; return; }
      live.calmSince ??= Date.now();
      if (Date.now() - live.calmSince >= CALM_MS) this.calm(live);
    })().finally(() => { live.checking = false; });
  }
  /** Done: the scene is told once, the watch stops. Also when the terminal ends. */
  private calm(live: Live): void {
    if (live.calmTimer) { clearInterval(live.calmTimer); live.calmTimer = null; }
    if (!live.active) return;
    live.active = false; live.calmSince = null;
    void this.deps.activity?.(live.projectId, live.sessionId, live.id, false).catch(() => {});
  }
  /** One terminal's processes looked at now (and the owner's shell inside the holder found). */
  private async look(live: Live): Promise<void> {
    if (live.state !== "open" || !live.shell) return;
    const all = await this.deps.listProcesses();
    if (live.state !== "open" || !live.shell) return;
    const mine = terminalProcesses(all, live.shell, live.tty, live.openedAt);
    live.seen = mine.map(p => ({ pid: p.pid, startedAt: p.startedAt }));
    const holder = live.shell.pid;
    live.inner ??= mine.find(p => p.ppid === holder)?.pid ?? null;
  }

  /** Each open terminal's processes, looked at (one ps for all), kept in memory. */
  async watch(): Promise<void> {
    const open = [...this.live.values()].filter(t => t.state === "open" && t.shell);
    if (!open.length) return;
    const all = await this.deps.listProcesses().catch(() => null);
    if (!all) return;
    for (const live of open) if (live.state === "open" && live.shell)
      live.seen = terminalProcesses(all, live.shell, live.tty, live.openedAt).map(p => ({ pid: p.pid, startedAt: p.startedAt }));
  }
  start(): void {
    if (!this.timer) { this.timer = setInterval(() => { void this.sweep(); }, SWEEP_MS); this.timer.unref(); }
    if (!this.watcher) { this.watcher = setInterval(() => { void this.watch(); }, WATCH_MS); this.watcher.unref(); }
  }

  /** The service stops: every terminal ended, its processes with it, before the service is gone. */
  async stopAll(): Promise<void> {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.watcher) { clearInterval(this.watcher); this.watcher = null; }
    for (const live of [...this.live.values()]) { await this.end(live, "service_stopped"); this.live.delete(live.id); }
  }

  /**
   * After the service was killed: terminals this machine left open have their processes ended, those that still match by pid and start time
   * (the shell, and the processes noted at the last look, background jobs outliving it included), and are recorded as ended by the restart.
   */
  async recoverAfterRestart(): Promise<number> {
    const left = await this.deps.store.leftOpen(this.deps.host);
    for (const record of left) {
      const targets = [...(record.pid && record.processStartedAt ? [{ pid: record.pid, startedAt: record.processStartedAt }] : []), ...record.processes];
      if (targets.length) await this.deps.endProcesses(targets).catch(error => this.deps.onError(error, `terminal ${record.terminalId} restart`));
      await this.deps.store.close(record.projectId, record.terminalId, "service_restarted", this.deps.now(), null);
    }
    return left.length;
  }

  private view(t: Live): Terminal {
    return { id: t.id, sessionId: t.sessionId, title: t.title, state: t.state, exitCode: t.exitCode, command: t.command, commandExit: t.commandExit,
      cols: t.cols, rows: t.rows, attached: !!t.attachment, createdAt: t.openedAt, closedAt: t.closedAt };
  }
  private recordView(r: TerminalRecord): Terminal {
    return { id: r.terminalId, sessionId: r.sessionId, title: r.withCommand ? "重跑" : "终端", state: r.closedAt ? "closed" : "open", exitCode: r.exitCode,
      command: null, commandExit: null, cols: 80, rows: 24, attached: false, createdAt: r.openedAt, closedAt: r.closedAt };
  }
}

const CLOSE_WORDS: Record<TerminalCloseReason, string> = {
  closed: "终端关了", session_ended: "会话收尾了，终端随之关掉", kept: "会话先留着，终端随之关掉", unattended: "24 小时没人连着，终端关掉了",
  access_lost: "不能再用这个终端了（终端被关掉、不再是项目所有者，或会话不在了）", service_stopped: "服务停了，终端随之关掉",
  service_restarted: "服务重启时收掉了", spawn_failed: "终端没起来",
};
