import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { gitHubLogin, LOGIN_ENDED } from "./git.js";

/** Not logged in is what somebody is putting right just now; logged in seldom changes, and what is asked on a press finds out anyway. */
const BLOCKED_MS = 30_000, FINE_MS = 10 * 60_000, UNKNOWN_MS = 60_000;

/**
 * Whether pull requests can be opened from here, by repository: why not, or null. Kept in memory so that a button can say it before it is
 * pressed; a press asks again. What could not be told (no network) leaves what was known, as far as it still can be true, and blocks nothing by itself.
 */
export class GitHubLogins {
  private readonly known = new Map<string, { why: string | null; next: number }>();
  private readonly asking = new Map<string, Promise<string | null>>();
  constructor(private readonly deps: { signal: AbortSignal;
    /** `gh` unless a test gives one. */ ask?(repository: string, signal: AbortSignal): Promise<string | null>; clock?(): number }) {}
  private changed = new Set<string>();
  private now() { return (this.deps.clock ?? Date.now)(); }

  why(record: Pick<OwnSessionRecord, "repository" | "branch" | "state">): string | null {
    return record.repository && record.branch && record.state !== "ended" ? this.known.get(record.repository.path)?.why ?? null : null;
  }
  /** Asked now. Null also where it cannot be told: then it is tried, as before. */
  ask(repository: string): Promise<string | null> {
    const busy = this.asking.get(repository);
    if (busy) return busy;
    const work = (this.deps.ask ?? gitHubLogin)(repository, this.deps.signal).then(why => {
      this.write(repository, why, why ? BLOCKED_MS : FINE_MS);
      return why;
    }, (error: unknown) => {
      // `gh` ran, and got further than asking whether it is logged in at all: only a login that ended may still be one.
      const ran = typeof (error as { code?: unknown } | null)?.code === "number", before = this.known.get(repository)?.why ?? null;
      this.write(repository, ran && before !== LOGIN_ENDED ? null : before, UNKNOWN_MS);
      return null;
    }).finally(() => this.asking.delete(repository));
    this.asking.set(repository, work);
    return work;
  }
  private write(repository: string, why: string | null, again: number): void {
    if ((this.known.get(repository)?.why ?? null) !== why) this.changed.add(repository);
    this.known.set(repository, { why, next: this.now() + again });
  }
  /** The repositories of which another thing is said since this was asked last. */
  takeChanged(): ReadonlySet<string> { const changed = this.changed; this.changed = new Set(); return changed; }
  /** Asks for the repositories of these Sessions whose turn it is. Nobody waits for it. */
  look(records: readonly OwnSessionRecord[]): void {
    for (const path of new Set(records.flatMap(value => value.repository && value.branch && value.state !== "ended" ? [value.repository.path] : [])))
      if ((this.known.get(path)?.next ?? 0) <= this.now()) void this.ask(path);
  }
  async drain(): Promise<void> { await Promise.allSettled(this.asking.values()); }
}
