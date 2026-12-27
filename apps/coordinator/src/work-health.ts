// Whether the instance can get work done now: `work` of /health. Read once a minute and kept here, so that asking /health asks no database. It is open to
// everyone: which kind of stop and since when, and never which Session, which model or how many.
import type { WorkingSession } from "@evoloop/adapter-postgres/work-health";

export type WorkStop = "provider_held" | "gate_closed" | "queue_stuck" | "settings_unreadable";
/** `yes`, also when nobody has anything to do; `partly`: some Sessions are stopped, or do not work as they are set up; `no`: all that should be at work are; `unknown`: it could not be read, or not of late. */
export interface WorkHealth {
  state: "yes" | "partly" | "no" | "unknown";
  /** What stops them, the earliest of it at `since`; settings that cannot be read stop nobody, and have `since` only where nothing else is here. */
  why: WorkStop[]; since: string | null;
  /** When a Turn was last done. After a restart, one later than that shows that it works. */
  lastFinishedAt: string | null;
  checkedAt: string | null;
}

const MINUTE = 60_000, EVERY_MS = MINUTE, STALE_MS = 5 * MINUTE;
/** A gate that the service opens by itself is open again by about then; a message is taken, or sent again after its first tries. */
const GATE_MS = 5 * MINUTE, QUEUE_MS = 20 * MINUTE;
const STOPS: WorkStop[] = ["provider_held", "gate_closed", "queue_stuck", "settings_unreadable"];

/**
 * One that is stopped on purpose is neither stopped nor at work: it is left out. A paused model service explains what else is so of its Session.
 * `unreadable`: the projects whose team or Role settings this version cannot read, and since when. Their Sessions work, and not as they are set up:
 * that makes a yes a part, and never by itself a no. Where something is stopped, `since` is of that alone. A project nobody works in does not count.
 */
export function judgeWork(sessions: WorkingSession[], now: Date, unreadable: ReadonlyMap<string, string> = new Map()): Pick<WorkHealth, "state" | "why" | "since" | "lastFinishedAt"> {
  const due = (at: string | null, ms: number): at is string => at !== null && now.getTime() - Date.parse(at) >= ms;
  const last = (times: (string | null)[]) => times.filter(at => at !== null).sort();
  const counted = sessions.filter(session => !session.onPurpose);
  const stopped = counted.flatMap((session): { why: WorkStop; at: string }[] => session.heldAt ? [{ why: "provider_held", at: session.heldAt }]
    : due(session.gateClosedAt, GATE_MS) ? [{ why: "gate_closed", at: session.gateClosedAt }]
      : due(session.queuedAt, QUEUE_MS) ? [{ why: "queue_stuck", at: session.queuedAt }] : []);
  const unread = [...unreadable].filter(([projectId]) => counted.some(session => session.projectId === projectId)).map(([, at]): { why: WorkStop; at: string } => ({ why: "settings_unreadable", at }));
  const wrong = [...stopped, ...unread];
  return { state: !wrong.length ? "yes" : stopped.length && stopped.length === counted.length ? "no" : "partly", why: STOPS.filter(why => wrong.some(stop => stop.why === why)),
    since: last((stopped.length ? stopped : unread).map(stop => stop.at))[0] ?? null, lastFinishedAt: last(sessions.map(session => session.lastFinishedAt)).at(-1) ?? null };
}

export class WorkWatch {
  private last: { at: number; result: ReturnType<typeof judgeWork> | null } | null = null;
  private looking = false;
  private gone: Date | null = null;
  /** The projects with settings that cannot be read, and when this service first saw it. */
  private unread = new Map<string, string>();
  /** `able`: this service is one that drives an engine, and may write; what another sees of the queues says nothing of itself. `engine`: that engine is there now.
   * `unreadable`: the projects whose settings could not be read when the service last read them, as it does all the time anyway. */
  constructor(private readonly deps: { read(now: Date, engineGoneSince: Date | null): Promise<WorkingSession[]>; able(): boolean; engine(): boolean; unreadable(): Iterable<string>; now?: () => Date; onError?(error: unknown): void }) {}
  private now(): Date { return this.deps.now?.() ?? new Date(); }

  /** Asked by a loop as often as it likes: it reads once a minute, and not while it still waits for the answer before. */
  async look(): Promise<void> {
    const now = this.now();
    this.gone = this.deps.engine() ? null : this.gone ?? now;
    this.unread = new Map([...this.deps.unreadable()].map(projectId => [projectId, this.unread.get(projectId) ?? now.toISOString()]));
    if (this.looking || !this.deps.able() || this.last && now.getTime() - this.last.at < EVERY_MS) return;
    this.looking = true;
    try { this.last = { at: now.getTime(), result: judgeWork(await this.deps.read(now, this.gone), now, this.unread) }; }
    catch (error) { this.last = { at: now.getTime(), result: null }; this.deps.onError?.(error); }
    finally { this.looking = false; }
  }

  health(): WorkHealth {
    const { at, result } = this.last ?? { at: 0, result: null };
    const known = result && this.deps.able() && this.now().getTime() - at <= STALE_MS;
    return { ...(known ? result : { state: "unknown", why: [], since: null, lastFinishedAt: result?.lastFinishedAt ?? null }), checkedAt: this.last ? new Date(at).toISOString() : null };
  }
}
