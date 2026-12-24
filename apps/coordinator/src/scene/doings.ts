import { realpathSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

/** Reports arrive a little after the thing itself, and file times are coarse. */
const EARLY_MS = 250, LATE_MS = 50;
/** Steps the model asked for in one breath begin this close together. */
const TOGETHER_MS = 1_000;
interface Span { id: string; from: number; to: number | null }
/** One thing the agent does, as either engine reports it. */
export interface Step { id: string; turnId: string; kind: "tool" | "words"; running: boolean; durationMs: number | null; at: number }

/**
 * When the agent was at work in a Turn, and which files the engine says it changed. Only what happened in between is the agent's: a file changed while no
 * tool of it ran was changed by somebody else, or by something it left running.
 */
export class Doings {
  private turnId: string | null = null;
  private spans: Span[] = [];
  private known = new Set<string>();
  private readonly patched = new Map<string, number>();
  private lastBegin = 0;
  constructor(private readonly worktree: string) {}

  private in(turnId: string): void {
    if (turnId === this.turnId) return;
    this.turnId = turnId; this.spans = []; this.known = new Set(); this.patched.clear(); this.lastBegin = 0;
  }
  step({ id, turnId, kind, running, durationMs, at }: Step): void {
    this.in(turnId);
    const first = !this.known.has(id); this.known.add(id);
    // The model goes on: what still runs was left in the background, and what it does from here on is not a step any more.
    if (first && (kind === "words" || running && at - this.lastBegin > TOGETHER_MS)) for (const span of this.spans) if (span.to === null) span.to = at;
    if (kind === "words") return;
    if (first && running) { this.lastBegin = at; this.spans.push({ id, from: at, to: null }); }
    if (!running) {
      const span = this.spans.find(item => item.id === id), from = durationMs === null ? at : at - durationMs;
      if (!span) this.spans.push({ id, from, to: at });
      // Told late that it began. One that went to the background keeps the end it was given.
      else if (span.to === null) { span.from = Math.min(span.from, from); span.to = at; }
    }
  }
  /** Files the engine reports as changed by itself, as it names them. */
  files(turnId: string, paths: string[], at: number): void {
    this.in(turnId);
    let real = this.worktree; try { real = realpathSync(this.worktree); } catch { /* it is gone, and so is what was in it */ }
    for (const path of paths) {
      const inside = isAbsolute(path) ? [this.worktree, real].map(root => relative(root, path)).find(name => !name.startsWith("..")) : path;
      if (inside !== undefined) this.patched.set(inside.normalize("NFC"), at);
    }
  }
  /** Among what changed in this Turn, what cannot be put down to the agent. */
  async unsure(turnId: string, paths: string[], startedAt: number, now: number): Promise<string[]> {
    const spans = this.turnId === turnId ? this.spans.map(span => ({ from: span.from - EARLY_MS, to: (span.to ?? now) + LATE_MS })) : [], out: string[] = [];
    for (const path of paths) {
      const at = await this.changedAt(path, startedAt), reported = this.turnId === turnId ? this.patched.get(path) : undefined;
      if (!(spans.some(span => at >= span.from && at <= span.to) || reported !== undefined && at <= reported + LATE_MS)) out.push(path);
    }
    return out;
  }
  /**
   * When the system last noted a change of this path (`ctime`: a copy or a rename does not carry an old one over). A file that is gone, or came with its
   * directory, left its time on the nearest directory.
   */
  private async changedAt(path: string, startedAt: number): Promise<number> {
    const own = await lstat(join(this.worktree, path)).catch(() => null);
    if (own && own.ctimeMs >= startedAt) return own.ctimeMs;
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      const info = await lstat(join(this.worktree, dir)).catch(() => null);
      if (info && (!own || info.ctimeMs >= startedAt)) return info.ctimeMs;
      if (dir === ".") return own?.ctimeMs ?? 0;
    }
  }
}
