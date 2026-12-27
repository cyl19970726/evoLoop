import type { SquadRaiseReason } from "./leader-notice-packets.js";
import type { LeaderNoticeKind } from "./leader-notices.js";

/** What one day was in each squad (组的一天): `GET /api/projects/:projectId/squads/day?day=`, for whoever writes the daily report. Counted by the service, asked of nobody. */
export interface SquadDay {
  day: string; timeZone: string; /** `from` is in the day, `to` is not. */ from: string; to: string; asOf: string;
  squads: SquadDayEntry[];
}
export interface SquadDayTask { taskId: string; title: string }
/** By the team file and by whoever has each Task as they are now, not as they were that day; only what was raised, and a notice a leader was sent, stays with that leader's squad while there is one. */
export interface SquadDayEntry {
  name: string; title: string | null; lead: string | null; members: string[];
  /** Closed that day, or not closed that day and somebody used it then with nothing wrong later that day; a review that passed is not a use. */
  done: Array<SquadDayTask & { how: "closed" | "used" }>;
  /** Sent back that day, by whoever tried or reviewed it or by real use, that many times. Not yet checkable, or waiting for the owner, is no such answer. */
  failed: Array<SquadDayTask & { times: number }>;
  /** Standing still at `asOf`, one line for a Task, the longest first: `since` when, on what (`kind`, the last one), who has it, and whether the coordinator was told. */
  stuck: Array<SquadDayTask & { kind: LeaderNoticeKind; noticeId: string; since: string; minutes: number; with: string[]; coordinatorTold: boolean }>;
  /** What went up that day and got through to the coordinator, and what the leader wrote about it last. */
  raised: Array<SquadDayTask & { noticeId: string; kind: LeaderNoticeKind; why: SquadRaiseReason; at: string; words: string | null }>;
  /** That day's notices about the squad's Tasks: stayed with the leader, reached the coordinator (raised, or never the leader's), not delivered to anybody yet. */
  notices: { kept: number; coordinator: number; waiting: number };
  /** Questions about the squad's Tasks that were put to the owner that day; null: the service was not told who the owner is. */
  askedOwner: number | null;
}
