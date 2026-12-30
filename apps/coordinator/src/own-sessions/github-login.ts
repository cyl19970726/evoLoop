import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { gitHubLogin } from "./git.js";

/** Not logged in is what somebody is putting right just now; logged in seldom changes, and what is asked on a press finds out anyway. */
const BLOCKED_MS = 30_000, FINE_MS = 10 * 60_000, UNKNOWN_MS = 60_000;

/**
 * Whether pull requests can be opened from here, by repository: why not, or null. Kept in memory so that a button can say it before it is
 * pressed; a press asks again. What could not be told (no network) leaves what was known, and blocks nothing by itself.
 */
export class GitHubLogins {
  private readonly known = new Map<string, { why: string | null; next: number }>();
  private readonly asking = new Map<string, Promise<string | null>>();
  constructor(private readonly deps: { signal: AbortSignal; changed(repository: string): void;
    /** `gh` unless a test gives one. */ ask?(repository: string, signal: AbortSignal): Promise<string | null>; clock?(): number }) {}
  private now() { return (this.deps.clock ?? Date.now)(); }

  why(record: Pick<OwnSessionRecord, "repository" | "branch" | "state">): string | null {
    return record.repository && record.branch && record.state !== "ended" ? this.known.get(record.repository.path)?.why ?? null : null;
  }
  /** Asked now. Null also where it cannot be told: then it is tried, as before. */
  ask(repository: string): Promise<string | null> {
    const busy = this.asking.get(repository);
    if (busy) return busy;
    const work = (this.deps.ask ?? gitHubLogin)(repository, this.deps.signal).then(why => {
      const before = this.known.get(repository)?.why ?? null;
      this.known.set(repository, { why, next: this.now() + (why ? BLOCKED_MS : FINE_MS) });
      if (before !== why) this.deps.changed(repository);
      return why;
    }, () => {
      this.known.set(repository, { why: this.known.get(repository)?.why ?? null, next: this.now() + UNKNOWN_MS });
      return null;
    }).finally(() => this.asking.delete(repository));
    this.asking.set(repository, work);
    return work;
  }
  /** Asks for the repositories of these Sessions whose turn it is. Nobody waits for it. */
  look(records: readonly OwnSessionRecord[]): void {
    for (const path of new Set(records.flatMap(value => value.repository && value.branch && value.state !== "ended" ? [value.repository.path] : [])))
      if ((this.known.get(path)?.next ?? 0) <= this.now()) void this.ask(path);
  }
  async drain(): Promise<void> { await Promise.allSettled(this.asking.values()); }
}
