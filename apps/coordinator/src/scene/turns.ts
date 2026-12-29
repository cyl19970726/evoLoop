import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { Doings } from "./doings.js";
import { startedUpAt } from "./processes.js";
import { SNAPSHOT_LIMITS, type Shadow, type Snapshot, type Unsaved } from "./shadow.js";
import type { Closed, Unlisted } from "./walk.js";

/** How long a Turn's start may wait for its copy. The runtimes take an admission of at most 5 seconds. */
export const START_WAIT_MS = 1_500;
/** How long a key press in a terminal may wait. */
export const TERMINAL_WAIT_MS = 200;
export const KEEP = { turns: 20, bytes: 500 * 1024 * 1024 } as const;

type Kind = "start" | "bound" | "terminal" | "end";
/** One moment of a Turn, saved as a commit after the one before it. */
export interface Mark {
  kind: Kind; tree: string; at: string; head: string | null; branch: string | null; unsaved: Unsaved[]; altered: string[];
  operationId: string; turnId: string | null;
  /** The owner's terminal was at work from here on. */
  active: boolean;
  /** The copy came too late to say what was so when the terminal began: what lies before it counts as mixed as well. */
  late?: true;
  /** `start` only: no copy of the start, so nothing can be said about this Turn. */
  missed?: true;
  /** `start` only: what the working directory held, as one object (`Shadow.listed`). Null: it was too much to list, so no file is surely new. */
  list?: string | null;
  /** `start` only: directories that could not be entered, and why there is no list. */
  closed?: Closed[]; unlisted?: Unlisted;
  /** `end` only: what of this Turn cannot be put down to the agent, and what may be done with each file it changed. */
  unsure?: string[]; perms?: Record<string, number>;
  /** `end` only: when the agent's steps were, to know later what one of them started. */
  steps?: Array<[number, number]>;
}
export interface TurnRecord { ref: string; commit: string; operationId: string; turnId: string | null; marks: Mark[] }
const prefix = "refs/turns/", lists = "refs/lists/";

export const startOf = (turn: TurnRecord): Mark | null => { const first = turn.marks[0]; return first && !first.missed ? first : null; };
export const endOf = (turn: TurnRecord): Mark | null => turn.marks.find(mark => mark.kind === "end") ?? null;

/**
 * Paths that are the owner's until they say otherwise: changed while the agent did nothing, or while a terminal was at work, whoever changed them then.
 * Two writers at the same time cannot be told apart from outside.
 */
export async function mixedPaths(shadow: Shadow, marks: Mark[]): Promise<Set<string>> {
  const mixed = new Set<string>(marks.find(mark => mark.kind === "end")?.unsure ?? []);
  for (let i = 1; i < marks.length; i++) {
    const before = marks[i - 1]!, after = marks[i]!;
    if (before.active || after.late) for (const change of await shadow.changes(before.tree, after.tree)) mixed.add(change.path);
  }
  return mixed;
}

/** The copies of one Session's working tree at the start and the end of each Turn and around the owner's own work in a terminal. */
export class TurnMarks {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly terminals = new Set<string>();
  /**
   * Terminals whose "done" is still being saved, each with that "done"'s own token: taken off `terminals` only once it is, unless they began
   * working again meanwhile. An earlier "done" finishing late never takes off for a later one.
   */
  private readonly closing = new Map<string, symbol>();
  /** The Turn under way, as this process saw it start. */
  private current: TurnRecord | null = null;
  readonly doings: Doings;
  /** When this process began: a Turn on record without an end, from before then, ran while nobody was there to see its steps. */
  private readonly since = Date.now() - process.uptime() * 1_000;
  private readonly booted = startedUpAt();
  constructor(readonly shadow: Shadow, private readonly deps: { now: () => string; note: (words: string) => void; keep?: { turns: number; bytes: number } }) { this.doings = new Doings(shadow.worktree); }

  /** A copy of the working tree that is kept, within what this Session may take of the disk. */
  async copy(): Promise<Snapshot> {
    const { bytes } = this.deps.keep ?? KEEP;
    let used = await this.shadow.bytes();
    if (used > bytes - SNAPSHOT_LIMITS.newBytes / 4) { await this.tidy(true); used = await this.shadow.bytes(); }
    return this.shadow.snapshot(Math.max(0, bytes - used));
  }

  /** One after another: marks are a line, and the private index has one writer. */
  serial<T>(work: () => Promise<T>): Promise<T> { const next = this.queue.then(work, work); this.queue = next.catch(() => undefined); return next; }

  /**
   * Before a Turn starts. Never throws and never takes longer than `waitMs`: a Turn without a copy runs all the same and only cannot be undone.
   * Work that is late is finished anyway, so the next start finds everything read, but it is not taken for the start.
   */
  async begin(operationId: string, waitMs = START_WAIT_MS): Promise<boolean> {
    if (this.current?.operationId === operationId) return !!startOf(this.current);
    let late = false;
    const work = this.serial(async () => {
      this.displaced = this.current && !endOf(this.current) ? this.current : null;
      const [taken, listed, away] = await Promise.all([this.copy(), this.shadow.list(), this.shadow.lookedAwayFrom()]);
      // The files git looks away from count as not copied, those of them that are there; all of them when that is not known.
      const { list } = listed, there = away.length && list ? await this.shadow.listed(list) : null, uncopied = there ? away.filter(path => there.has(path)) : away;
      const snapshot = uncopied.length ? { ...taken, altered: [...new Set([...taken.altered, ...uncopied])] } : taken;
      if (!late) await this.write({ ref: null, operationId, turnId: null, marks: [] }, "start", snapshot, listed);
      return !late;
    }).catch(error => { this.deps.note(`the start of a Turn was not copied: ${words(error)}`); return false; });
    let timer: NodeJS.Timeout | undefined;
    const saved = await Promise.race([work, new Promise<false>(done => { timer = setTimeout(() => { late = true; done(false); }, waitMs); })]);
    clearTimeout(timer);
    if (!saved) {
      late = true;
      // Said on the record, or the Turn before it would be taken for the latest one.
      void this.serial(async () => {
        if (this.current?.operationId === operationId && startOf(this.current)) return;
        const tree = (await this.shadow.run(["mktree"], { input: "" })).text.trim();
        await this.write({ ref: null, operationId, turnId: this.boundLate.get(operationId) ?? null, marks: [] }, "start", { tree, head: null, branch: null, unsaved: [], altered: [] }, { missed: true });
        this.boundLate.delete(operationId);
      }).catch(() => undefined);
    }
    return saved;
  }
  /** The Turn that had not ended when the latest one was begun. */
  private displaced: TurnRecord | null = null;
  private readonly boundLate = new Map<string, string>();
  /** The Turn has its number. */
  bound(operationId: string, turnId: string): Promise<void> {
    this.boundLate.set(operationId, turnId);
    return this.serial(async () => {
      const turn = this.current;
      if (turn?.operationId !== operationId || turn.turnId) return;
      this.boundLate.delete(operationId);
      await this.write({ ...turn, turnId }, "bound", turn.marks.at(-1)!);
      if (this.endedBefore === turnId) void this.ended(turnId);
    }).catch(error => this.deps.note(`a Turn's number was not saved: ${words(error)}`));
  }
  private over: string | null = null;
  /** A Turn this process saw start has not ended. */
  lost(): void { this.over = this.current?.operationId ?? null; }
  running(): boolean { return !!this.current && !endOf(this.current) && this.over !== this.current.operationId; }
  private endedBefore: string | null = null;
  /** The runtime says this Turn runs: the number of a start whose answer was lost. */
  seen(turnId: string): void {
    const turn = this.current;
    if (turn && !turn.turnId && !endOf(turn) && turnId !== this.lastTurnId) void this.bound(turn.operationId, turnId);
  }
  private lastTurnId: string | null = null;
  /** Proved not to have started. */
  dropped(operationId: string): Promise<void> {
    return this.serial(async () => {
      if (this.current?.operationId !== operationId) return;
      await this.shadow.setRef(this.current.ref, null);
      // It was refused because the Turn before it still runs: that one goes on, and may have ended meanwhile.
      const back = this.current = this.displaced; this.displaced = null;
      if (back?.turnId && this.endedBefore === back.turnId) void this.ended(back.turnId);
    }).catch(() => undefined);
  }
  ended(turnId: string): Promise<void> {
    return this.serial(async () => {
      const turn = this.current;
      if (turn && !turn.turnId) this.endedBefore = turnId; // Its number is not saved yet.
      if (!turn || turn.turnId !== turnId || endOf(turn)) return;
      this.lastTurnId = turnId;
      // It counts as running until its end is written, so that nobody reads it in between as one whose end was not seen.
      try {
        const start = startOf(turn), over = Date.now(); this.doings.close(over); const now = start ? await this.copy() : turn.marks.at(-1)!;
        const paths = start ? (await this.shadow.changes(start.tree, now.tree)).map(c => c.path) : [], perms: Record<string, number> = {};
        for (const path of paths) { const info = await lstat(join(this.shadow.worktree, path)).catch(() => null); if (info?.isFile()) perms[path] = info.mode & 0o7777; }
        await this.write(turn, "end", now, start ? { perms, steps: this.doings.times(Date.parse(start.at)), unsure: await this.doings.unsure(turnId, paths, Date.parse(start.at), over) } : {});
      } finally { this.over = turn.operationId; }
      await this.tidy();
    }).catch(error => this.deps.note(`the end of a Turn was not copied: ${words(error)}`));
  }
  /** A terminal of this Session begins or stops working. The returned promise is what the first key press waits for. */
  async terminal(terminalId: string, active: boolean, waitMs = TERMINAL_WAIT_MS): Promise<void> {
    if (active) {
      // At work again while its "done" is still being saved: that "done" no longer takes it off, and the stretch it is in goes on.
      if (this.closing.delete(terminalId) && this.terminals.has(terminalId)) return;
      if (this.terminals.has(terminalId)) return;
      this.terminals.add(terminalId);
    } else {
      // Not at work, or its "done" is already under way.
      if (!this.terminals.has(terminalId) || this.closing.has(terminalId)) return;
    }
    const token = Symbol(terminalId);
    if (!active) this.closing.set(terminalId, token);
    // Taken off only if this "done" is still the one under way: no "at work" since, and no later "done" in its place.
    const off = () => { if (this.closing.get(terminalId) === token) { this.closing.delete(terminalId); this.terminals.delete(terminalId); } };
    const turn = this.current;
    if (!turn || endOf(turn) || !startOf(turn)) { if (!active) off(); return; }
    let late = false;
    const work = this.serial(async () => {
      const now = this.current;
      if (!now || now.operationId !== turn.operationId || endOf(now)) { if (!active) off(); return; }
      // A copy that fails leaves the stretch open: more is then taken for the owner's, never less.
      const snapshot = await this.copy().catch(error => { this.deps.note(`a terminal's work was not bounded: ${words(error)}`); return null; });
      const last = now.marks.at(-1)!;
      if (!active && snapshot) off();
      await this.write(now, "terminal", snapshot ?? last, active && (late || !snapshot) ? { late: true } : {});
      if (!active) off();
    }).catch(error => this.deps.note(`a terminal's work was not saved: ${words(error)}`));
    if (!active) return work;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([work, new Promise<void>(done => { timer = setTimeout(() => { late = true; done(); }, waitMs); })]);
    clearTimeout(timer);
  }

  private async write(turn: { ref: string | null; commit?: string; operationId: string; turnId: string | null; marks: Mark[] }, kind: Kind,
    snapshot: Snapshot, extra: Partial<Pick<Mark, "late" | "missed" | "list" | "closed" | "unlisted" | "unsure" | "perms" | "steps">> = {}): Promise<void> {
    const mark: Mark = { kind, tree: snapshot.tree, at: this.deps.now(), head: snapshot.head, branch: snapshot.branch, unsaved: snapshot.unsaved, altered: snapshot.altered,
      operationId: turn.operationId, turnId: turn.turnId, active: this.terminals.size > 0, ...extra };
    const ref = turn.ref ?? `${prefix}${String((await this.lastNumber()) + 1).padStart(10, "0")}`;
    const commit = await this.shadow.commit(mark.tree, mark, turn.commit ? [turn.commit] : []);
    if (extra.list) await this.shadow.setRef(lists + ref.slice(prefix.length), extra.list);
    await this.shadow.setRef(ref, commit);
    this.current = { ref, commit, operationId: turn.operationId, turnId: turn.turnId, marks: [...turn.marks, mark] };
  }
  private async lastNumber(): Promise<number> { return Number((await this.shadow.refs(prefix)).at(-1)?.ref.slice(prefix.length) ?? 0); }

  /** The latest Turn there is a record of, also from before the service was restarted. */
  async latest(): Promise<TurnRecord | null> {
    if (this.current) return this.current;
    const last = (await this.shadow.refs(prefix)).at(-1);
    return last ? this.read(last) : null;
  }
  /** Whether one of the agent's steps ran in this stretch, in any Turn there still is a record of. */
  async stepAt(): Promise<(from: number, to: number) => boolean> {
    await (this.recalled ??= (async () => { for (const times of (await this.times()).values()) this.doings.recall(times); })().catch(error => { this.recalled = null; throw error; }));
    return (from, to) => this.doings.within(from, to);
  }
  private recalled: Promise<void> | null = null;
  /** The same steps before their records go, only for what they left running (`doings.ts`): an undo would be refused more often with them. */
  private async lookBack(): Promise<void> {
    if (await this.recalled?.then(() => true, () => false)) return;
    await (this.backed ??= (async () => { for (const times of (await this.times()).values()) this.doings.recallOlder(times); })().catch(error => { this.backed = null; throw error; }));
  }
  private backed: Promise<void> | null = null;
  /** For each record of a Turn, but the current one's, when its steps were. */
  private async times(): Promise<Map<string, Array<[number, number]>>> {
    const turns: TurnRecord[] = [], out = new Map<string, Array<[number, number]>>();
    for (const ref of await this.shadow.refs(prefix)) turns.push(await this.read(ref));
    for (const [i, turn] of (this.current ? turns.slice(0, -1) : turns).entries()) {
      const end = endOf(turn);
      if (end?.steps) { out.set(turn.ref!, end.steps); continue; }
      // No steps on record (the service was started again while it ran, or its start was not copied): all of it counts, to
      // its end, or else to the next Turn or the start of this service, whichever came first. Nothing of it does when the machine
      // was started since.
      const next = turns[i + 1]?.marks[0]!.at, began = Date.parse(turn.marks[0]!.at), from = began - START_WAIT_MS;
      const to = end ? Date.parse(end.at) : Math.min(next ? Date.parse(next) : Infinity, this.since);
      out.set(turn.ref!, to > from && !(began < this.booted) ? [[from, to]] : []);
    }
    return out;
  }
  private async read({ ref, commit }: { ref: string; commit: string }): Promise<TurnRecord> {
    const marks = (await this.shadow.run(["log", "--reverse", "-z", "--format=%B", commit])).text.split("\0").filter(text => text.trim()).map(text => JSON.parse(text) as Mark);
    return { ref, commit, operationId: marks[0]!.operationId, turnId: marks.at(-1)!.turnId, marks };
  }
  /** Keeps the latest Turns; the space of the others is given back at once. */
  private sincePrune = 0;
  private async tidy(short = false): Promise<void> {
    const keep = this.deps.keep ?? KEEP, refs = await this.shadow.refs(prefix);
    const old = refs.slice(0, -1).filter((_, i) => refs.length - i > keep.turns);
    const over = short || await this.shadow.bytes() > keep.bytes ? refs.slice(0, -1) : [];
    const gone = [...new Set([...old, ...over])];
    // Copies made between the marks (somebody looked while it worked) are named by nothing and go as well.
    if (!short && !gone.length && ++this.sincePrune < 10) return;
    // What one of their steps began may still run, and nobody may have looked since this service began.
    if (gone.length) await this.lookBack().catch(error => this.deps.note(`the steps of earlier Turns could not be read before their records went: ${words(error)}`));
    for (const { ref } of gone) await this.shadow.setRef(ref, null);
    const left = new Set(refs.filter(item => !gone.includes(item)).map(({ ref }) => ref.slice(prefix.length)));
    for (const { ref } of await this.shadow.refs(lists)) if (!left.has(ref.slice(lists.length))) await this.shadow.setRef(ref, null);
    if (await this.shadow.prune()) this.sincePrune = 0;
  }
}
const words = (error: unknown): string => error instanceof Error ? error.message.slice(0, 200) : "unknown";
