// 例行健康: one read for the schedule page's first screen. Every routine of the project in one list — a schedule definition or a timed Task series —
// with what a person checks first: how the last trigger went, how many skips in a row, when it runs next, and whether it should have run and left no record.
// Read-only; derived from the schedule, occurrence and Task records, never stored.
import type { MisfirePolicy, ScheduleRule } from "./scheduling.js";

export type RoutineState = "active" | "paused" | "stopped";
export type RoutineTaskState = "todo" | "in_progress" | "done" | "cancelled" | string;

/** A routine whose watermark lags by more than one period plus this many minutes, with no trigger record since, is overdue. */
export const routineOverdueGraceMinutes = 30;

export interface RoutineLastTrigger {
  /** The planned instant of the last trigger record (a timed series: the planned instant of its latest Task). */
  plannedAtUtc: string;
  observedAtUtc: string | null;
  /** created or queued: a Task was made (or is waiting its turn); skipped: nothing was made, `reason` says why. */
  outcome: "created" | "queued" | "skipped";
  /** The recorded reason code or sentence, as stored; the page says it in words and keeps this in the detail. */
  reason: string;
  task: { taskId: string; title: string; state: RoutineTaskState } | null;
}

/** So many of the last triggers are given for each schedule. */
export const routineRecentCount = 7;
/** One time a schedule triggered. `task`: the Task it made, in the state it is in now. */
export interface RoutineRecentTrigger { plannedAtUtc: string; observedAtUtc: string; state: "created" | "queued" | "skipped"; task: { taskId: string; state: RoutineTaskState } | null }

export interface RoutineHealthItem {
  kind: "schedule" | "timed_series";
  /** scheduleId, or seriesId for a timed series. */
  id: string;
  title: string;
  state: RoutineState;
  /** What the schedule fires on; null for a timed series (its own repeat and zone are below). */
  rule: ScheduleRule | null;
  timezone: string;
  /** A timed series only: "none" is a one-time Task, "daily" repeats. Null for a schedule. */
  repeat: "none" | "daily" | null;
  /** A timed series only: the Task it opens from (`rootTaskId`) and the one it produced last. */
  rootTaskId: string | null;
  misfire: MisfirePolicy["kind"] | null;
  lastTrigger: RoutineLastTrigger | null;
  /**
   * A schedule only: its last trigger records, `routineRecentCount` at most, oldest first; empty when it never triggered. Not there: a timed series, whose
   * times are not in this answer (`tasks/:id/timing` has the Tasks it made), or an older service. Neither says that it never ran.
   */
  recent?: RoutineRecentTrigger[];
  /** Skipped records at the tail of the trigger records, whatever the dispatch mode. Always 0 for a timed series (see `skippedTotal`). */
  consecutiveSkips: number;
  /** A timed series: slots the series missed in all (the series' own count). Null for a schedule. */
  skippedTotal: number | null;
  /** The next planned instant, computed here from the rule and the clock; null when there is none (stopped, paused, once done, authorization expired). */
  nextAtUtc: string | null;
  /** Set when an active routine should have triggered at `expectedAtUtc` and left no record. */
  overdue: { expectedAtUtc: string } | null;
  /** The last trigger made a Task and it is not closed. */
  lastTaskOpen: boolean;
  /** The schedule's watermark (checked through); null for a timed series. */
  watermarkUtc: string | null;
}

export interface RoutineHealth {
  projectId: string;
  /** Overdue first, then two or more skips in a row, then the last Task still open, then the rest by next time. */
  items: RoutineHealthItem[];
  observedAt: string;
  /** False when the timed series were cut at the read limit. */
  complete: boolean;
  /** What runs on a timer of the computer, outside the service (docs/architecture/outside-schedules.md). Not there: an older service, which cannot say. */
  outside?: OutsideRoutines;
}

/**
 * How it went, as far as it can be seen. `ran`: it wrote itself that it went well, or was called. `seen`: something moved in time, and nothing says whether
 * it went well; never shown as `ran`. `unknown`: it cannot be read, `why` says more. `waiting`: due, and not late yet (only in `slots`).
 */
export type OutsideState = "ran" | "failed" | "missed" | "running" | "seen" | "unknown";
export interface OutsideSlot { expectedAtUtc: string; state: OutsideState | "waiting"; /** When it was seen; null when nothing says when. */ atUtc: string | null }
export interface OutsideRoutine {
  id: string;
  title: string;
  /** Who looks after it, as the list says. */
  keeper: string;
  when: { kind: "daily"; localTime: string; timezone: string } | { kind: "interval"; everyMinutes: number } | { kind: "always" };
  /** So long after it was due it counts as missed; for `always`, so long after its program was gone. */
  lateMinutes: number;
  state: OutsideState;
  /**
   * Only with `unknown`. `unreadable`: what it is read from is not there, makes no sense or did not answer in time; `nothing_yet`: nothing is written of it
   * yet; `muted`: its bell is told to keep quiet and sent nothing; `not_said`: its bell is done with it and does not say that it was sent; `list_changed`:
   * the list changed after it was due; `list_behind`: another time was called that the list does not have, so the time was probably moved; `gone`: its
   * program is not there, and nobody has watched long enough to say for how long.
   */
  why: "unreadable" | "nothing_yet" | "muted" | "not_said" | "list_changed" | "list_behind" | "gone" | null;
  /** The last time it was seen to run; null when nothing says so. */
  atUtc: string | null;
  /** The last time it went well, where it writes that itself. */
  lastGoodAtUtc: string | null;
  /**
   * Since when nothing came of it: the first time that was due after it was last seen; of `daily` seven days back at most. With `failed` only where its program ended
   * badly after it wrote that it went well: it broke down before it wrote anything, or did not run at all, and the timers do not say which.
   */
  missedSinceUtc: string | null;
  /** What the system's timers say of its program; null when nobody asked them or they did not answer. */
  program: { running: boolean; lastExit: "good" | "bad" | null } | null;
  nextAtUtc: string | null;
  /**
   * How it went before, oldest first, as far as it can be told: what can still be read, and what the service wrote down since it began to look. Of `daily` the
   * times of the last seven days; of the others the last seven that were written down, `expectedAtUtc` being when it ran or should have. One that comes round
   * more often than hourly, or is always there, is written down only when it changed.
   */
  slots: OutsideSlot[];
}
export interface OutsideRoutines {
  /** `none`: no list was put there; `unreadable`: there is one, and it makes no sense. */
  list: "none" | "read" | "unreadable";
  /** Entries of the list with a mistake: they are not in `items`. */
  wrong: number;
  /** Times that were called in the last day and are not on the list. */
  notListed: string[];
  items: OutsideRoutine[];
}

/**
 * What matters most of the outside (`critical` in the list) and is still not in order an hour after the service found it: shown to the person the project
 * belongs to, whoever else was told.
 */
export interface OutsideTrouble {
  id: string; title: string; keeper: string;
  /** `unseen`: nobody can see whether it runs; never to be said as a miss. */
  what: "missed" | "failed" | "unseen";
  /** The time it was due, of what is wrong now; of one that is always there, since when it is gone. Null with `unseen`, and while that cannot be said yet. */
  dueAtUtc: string | null;
  /** When it was first found not to be in order, and not seen to go well since: what was wrong then may be another thing than now, so this may be before `dueAtUtc`. */
  foundAtUtc: string;
  /** When the alert of it got through to the on-call. Null: it did not, or no alert is configured, so nobody was told. */
  toldAtUtc: string | null;
}

/** What the store reads for one schedule: its last trigger record with the Task it made, and the skips at the tail. */
export interface ScheduleHealthFacts {
  scheduleId: string;
  last: { plannedAtUtc: string; observedAtUtc: string; state: "created" | "queued" | "skipped"; reason: string;
    task: { taskId: string; title: string; state: RoutineTaskState } | null } | null;
  /** The Task of the latest trigger record that made one, which may be older than `last` (a skip made none). */
  lastTask: { taskId: string; title: string; state: RoutineTaskState } | null;
  consecutiveSkips: number;
  /** Oldest first, `routineRecentCount` at most. */
  recent: RoutineRecentTrigger[];
}
export interface ScheduleHealthReader { scheduleHealthFacts(): Promise<ScheduleHealthFacts[]> }
