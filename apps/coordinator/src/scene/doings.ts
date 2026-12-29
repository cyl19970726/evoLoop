import { realpathSync } from "node:fs";
import { entryAt } from "./shadow.js";
import { dirname, isAbsolute, join, relative } from "node:path";

/** Reports arrive a little after the thing itself, and file times are coarse. */
const EARLY_MS = 250, LATE_MS = 50;
/** Steps the model asked for in one breath begin this close together. */
const TOGETHER_MS = 1_000;
/** A command that was only just begun when its Turn was stopped may come up a little later, and is still that step's. */
const SHOWS_MS = 2_000;
interface Span { id: string; from: number; to: number | null }
/** Steps kept in memory; and at most of the older ones, when for long it could not be told what they left running. */
const KEPT_STEPS = 500, MOST_STEPS = 10_000;
/** What was told of one Turn: its steps, and the files the engine changed itself, with when. */
interface Told { spans: Span[]; known: Set<string>; patched: Map<string, number>; lastBegin: number }
/** One thing the agent does, as either engine reports it. `helpers`: it has to do with its helpers, as waiting for them, and begins no command itself. */
export interface Step { id: string; turnId: string; kind: "tool" | "words"; running: boolean; durationMs: number | null; at: number; helpers?: boolean }

/**
 * When the agent was at work in a Turn, and which files the engine says it changed. Only what happened in between is the agent's: a file changed while no
 * tool of it ran was changed by somebody else, or by something it left running.
 */
export class Doings {
  /** The latest Turn. */
  private turnId: string | null = null;
  /** Each Turn by itself: what an earlier one left running may still end while this one is at work, and is told under its own Turn then. Of those before the last two only that they were. */
  private readonly turns = new Map<string, Told>();
  /** Every step so far with when it really ended, also of the Turns before: what a step started may outlive its Turn. */
  private steps: Span[] = [];
  /** Those before them, until it was looked at what they left running (`looked`). */
  private older: Span[] = [];
  /** Those that may have begun a command themselves, all that were told here; of what began up to `unheard` that is not known. No record says it. */
  private own: Span[] = [];
  private unheard = Date.now();
  constructor(private readonly worktree: string) {}

  private in(turnId: string): Told {
    const known = this.turns.get(turnId); if (known) return known;
    this.close(Date.now());
    for (const [id, old] of this.turns) if (id !== this.turnId) { old.spans = []; old.known = new Set(); old.patched = new Map(); }
    const told: Told = { spans: [], known: new Set(), patched: new Map(), lastBegin: 0 }; this.turns.set(turnId, told); this.turnId = turnId;
    return told;
  }
  /** The Turn is over, and with it every step whose end was not told: it was stopped, but what it runs may not be. */
  close(at: number): void { for (const step of this.steps) if (step.to === null) { step.to = at + SHOWS_MS; this.cutAt = at; } this.over = this.turnId; this.older = [...this.older, ...this.steps.slice(0, -KEPT_STEPS)].slice(-MOST_STEPS); this.steps = this.steps.slice(-KEPT_STEPS); }
  /** What the steps left running up to then was looked at, and is kept by itself (`living.ts`): the older ones are not needed for it any more. */
  looked(at: number): void { this.older = this.older.filter(step => step.to === null || step.to >= at); }
  /** The engine says this Turn is over. */
  endOf(turnId: string, at: number): void { if (turnId === this.turnId) this.close(at); }
  private cutAt = 0;
  private over: string | null = null;
  /** A step was cut off so shortly ago that what it began may not show yet. */
  settling(now: number): boolean { return now - this.cutAt < SHOWS_MS; }
  /** When the steps of a Turn were, for its record. */
  times(since: number): Array<[number, number]> { return this.steps.filter(step => step.from >= since - EARLY_MS).map(step => [step.from, step.to ?? Date.now()]); }
  /** Steps from the records of before a restart. */
  recall(times: Array<[number, number]>): void { this.steps.unshift(...times.map(([from, to]) => ({ id: "", from, to }))); }
  /** The same from records that go now: only for what they left running. */
  recallOlder(times: Array<[number, number]>): void { this.older.unshift(...times.map(([from, to]) => ({ id: "", from, to }))); }
  /** Whether something that began in this stretch was begun by a step. */
  within(from: number, to: number, steps = this.steps): boolean { return steps.some(step => to >= step.from && from <= (step.to ?? Date.now())); }
  /** Also by one of those older ones. */
  ever(from: number, to: number): boolean { return this.within(from, to) || this.within(from, to, this.older); }
  /** Whether it may have been the Session itself that began it, as far as was told by now. */
  itself(from: number, to: number): boolean { return from <= this.unheard || this.within(from, to, this.own); }
  private add(step: Span, helpers: boolean | undefined): void {
    this.steps.push(step); if (helpers) return;
    this.own.push(step); if (this.own.length > MOST_STEPS) this.unheard = Math.max(this.unheard, this.own.shift()!.to ?? Date.now());
  }
  step({ id, turnId, kind, running, durationMs, at, helpers }: Step): void {
    const told = this.in(turnId), first = !told.known.has(id); told.known.add(id);
    // The model goes on: what still runs was left in the background, and what it does from here on is not a step any more.
    if (first && (kind === "words" || running && at - told.lastBegin > TOGETHER_MS)) for (const span of told.spans) if (span.to === null) span.to = at;
    if (kind === "words") return;
    // Told after its Turn was over.
    const over = turnId !== this.turnId || this.over === turnId;
    if (first && running) { told.lastBegin = at; told.spans.push({ id, from: at, to: null }); this.add({ id, from: at, to: over ? at + SHOWS_MS : null }, helpers); if (over) this.cutAt = at; }
    if (!running) {
      const span = told.spans.find(item => item.id === id), from = durationMs === null ? at : at - durationMs;
      const step = this.steps.findLast(item => item.id === id); if (step) { step.from = Math.min(step.from, from); step.to ??= at; } else this.add({ id, from, to: at }, helpers);
      if (!span) told.spans.push({ id, from, to: at });
      // Told late that it began. One that went to the background keeps the end it was given.
      else if (span.to === null) { span.from = Math.min(span.from, from); span.to = at; }
    }
  }
  /** Files the engine reports as changed by itself, as it names them. */
  files(turnId: string, paths: string[], at: number): void {
    const { patched } = this.in(turnId);
    let real = this.worktree; try { real = realpathSync(this.worktree); } catch { /* it is gone, and so is what was in it */ }
    for (const path of paths) {
      const inside = isAbsolute(path) ? [this.worktree, real].map(root => relative(root, path)).find(name => !name.startsWith("..")) : path;
      if (inside !== undefined) patched.set(inside.normalize("NFC"), at);
    }
  }
  /** Among what changed in this Turn, what cannot be put down to the agent. */
  async unsure(turnId: string, paths: string[], startedAt: number, now: number): Promise<string[]> {
    const told = this.turns.get(turnId), spans = (told?.spans ?? []).map(span => ({ from: span.from - EARLY_MS, to: (span.to ?? now) + LATE_MS })), out: string[] = [];
    for (const path of paths) {
      const at = await this.changedAt(path, startedAt), reported = told?.patched.get(path);
      if (!(spans.some(span => at >= span.from && at <= span.to) || reported !== undefined && at <= reported + LATE_MS)) out.push(path);
    }
    return out;
  }
  /**
   * When the system last noted a change of this path (`ctime`: a copy or a rename does not carry an old one over). A file that is gone, or came with its
   * directory, left its time on the nearest directory.
   */
  private async changedAt(path: string, startedAt: number): Promise<number> {
    const own = await entryAt(this.worktree, path);
    if (own && own.ctimeMs >= startedAt) return own.ctimeMs;
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      const info = await entryAt(this.worktree, dir);
      if (info && (!own || info.ctimeMs >= startedAt)) return info.ctimeMs;
      if (dir === ".") return own?.ctimeMs ?? 0;
    }
  }
}
