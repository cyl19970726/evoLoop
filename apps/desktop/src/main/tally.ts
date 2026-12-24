/**
 * The goal map of a project whose pages nobody is looking at, read for the number of what waits and for nothing else: what the number needs
 * is held, in memory; none of it goes into the copy on this computer. While a page looks at the map, that reading is used and this one rests.
 */
import type { Failure, LinkView, Snapshot } from "../shared/bridge";
import type { GoalMap } from "../shared/goal-map";
import type { Counted } from "../shared/waiting";
import { Again } from "./again";
import { failureOf, ServiceError } from "./api";
import { freshnessOf } from "./chats";

export type Tallied = { tasks: Counted[]; truncated: boolean };
export const tallied = (map: GoalMap): Tallied => ({ tasks: map.tasks.flatMap(({ id, place, since }) => place === "waiting_you" ? [{ id, place, since }] : []), truncated: map.truncated });

export interface TallyDeps {
  read(): Promise<GoalMap>;
  link(): LinkView;
  mayRead(): boolean;
  changed(): void;
  onUnauthenticated(code: string): void;
  /** Read for something that changed no sooner than this after the last reading. */
  everyMs(): number;
  gatherMs: number;
  againMs?: number | undefined;
}

export class Tally {
  private data: Tallied | null = null;
  private error: Failure | null = null;
  /** Something changed since what is held was asked for. */
  private behind = true;
  private reading = false;
  private resting = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private due = 0;
  private lastReadAt = 0;
  private readonly retry: Again;

  constructor(private readonly deps: TallyDeps) { this.retry = new Again(deps.againMs); }

  snapshot(): Snapshot<Tallied> {
    const freshness = freshnessOf(this.deps.link(), { has: this.data !== null, stale: this.behind, reading: this.reading, waiting: this.timer !== null, error: this.error });
    return { data: this.data, readAt: null, freshness, error: freshness === "failed" ? this.error : null };
  }
  /** It changed. `soon`: by the person's own doing, or the connection just came: not held back. */
  stale(soon = false): void {
    this.behind = true;
    this.schedule(soon ? 0 : Math.max(this.deps.gatherMs, this.lastReadAt + this.deps.everyMs() - Date.now()));
  }
  /** The connection is gone: what is held may no longer be so. */
  lost(): void { this.behind = true; this.retry.reset(); }
  /** A page looks at the map now. What was held is let go. */
  rest(): void {
    this.resting = true; this.data = null; this.error = null; this.behind = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  /** No page looks any more. `seen`: what the page had, when it was the service's latest. */
  wake(seen: Tallied | null): void {
    this.resting = false;
    if (!seen) { this.stale(true); return; }
    this.data = seen; this.behind = false; this.lastReadAt = Date.now();
  }
  close(): void { this.closed = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  private schedule(wait: number): void {
    if (this.closed || this.resting || this.reading || !this.deps.mayRead()) return;
    const due = Date.now() + wait;
    if (this.timer) { if (this.due <= due) return; clearTimeout(this.timer); }
    this.due = due;
    this.timer = setTimeout(() => { this.timer = null; void this.read(); }, wait);
  }
  private async read(): Promise<void> {
    if (this.closed || this.resting || !this.deps.mayRead()) return;
    this.reading = true; this.behind = false; this.lastReadAt = Date.now();
    let again: number | null = null;
    try {
      const map = await this.deps.read();
      if (this.closed || this.resting) return;
      this.data = tallied(map); this.error = null; this.retry.reset();
    } catch (error) {
      if (this.closed || this.resting) return;
      this.error = failureOf(error);
      // A service without a goal map, or one that does not let this identity see it, is counted without it.
      if (error instanceof ServiceError && [401, 403, 404].includes(error.status)) {
        this.data = null;
        if (error.status === 401) this.deps.onUnauthenticated(error.code);
      } else { this.behind = true; again = this.retry.next(); }
    } finally { this.reading = false; }
    // What changed while it was on its way is read after it: nothing is left behind for good.
    if (again !== null) this.schedule(again); else if (this.behind) this.stale();
    this.deps.changed();
  }
}
