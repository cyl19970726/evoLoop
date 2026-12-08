// Whose hands an open Task is in, as the reader groups them: one rule for 今天's 今天要推进的任务 and the task list (工作 › 任务), so the same
// Task sits under the same heading, in the same colour, on both pages.
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { Tone } from "@evoloop/ui";

export type AdvanceGroup = "rework" | "running" | "acceptance" | "assignment" | "unassigned" | "other";
export const advanceGroupLabels: Readonly<Record<AdvanceGroup, string>> = {
  rework: "被打回，等重交", running: "正在做", acceptance: "交了，等验收", assignment: "派了，等接手", unassigned: "还没人接", other: "今天该动的其他任务",
};
const advanceOrder: readonly AdvanceGroup[] = ["rework", "running", "acceptance", "assignment", "unassigned", "other"];

/** The colour of each group's heading, its stretch of a bar and its waiting meters. 还没人接 and the rest stay grey. */
export const advanceGroupTones: Readonly<Record<AdvanceGroup, Tone>> = {
  rework: "waiting", running: "running", acceptance: "sky", assignment: "violet", unassigned: "idle", other: "idle",
};

/** Whose hands today's Task is in, as the reader would group them. */
export function advanceGroup(item: LeaderWorkTask): AdvanceGroup {
  if (item.phase === "rework") return "rework";
  if (item.phase === "running" || item.phase === "awaiting_delivery") return "running";
  if (item.phase === "awaiting_acceptance") return "acceptance";
  if (item.phase === "awaiting_assignment" || item.phase === "unassigned" && item.sessionLine) return "assignment";
  return item.phase === "unassigned" ? "unassigned" : "other";
}

export function groupAdvance<T extends { item: LeaderWorkTask }>(rows: readonly T[]) {
  const groups = new Map<AdvanceGroup, T[]>();
  for (const row of rows) { const key = advanceGroup(row.item); groups.set(key, [...groups.get(key) ?? [], row]); }
  return advanceOrder.flatMap(group => groups.has(group) ? [{ group, rows: groups.get(group)! }] : []);
}

/**
 * The task list has every open Task, so it adds the one group 今天 leaves out of its list (there: 不用今天管的): work agreed to be looked at
 * later — handed to a follow-up Task, or set to start at a time still ahead.
 */
export type ListGroup = AdvanceGroup | "later";
export const listGroupLabels: Readonly<Record<ListGroup, string>> = { ...advanceGroupLabels, other: "其他没关的", later: "约好以后再看" };
export const listGroupTones: Readonly<Record<ListGroup, Tone>> = { ...advanceGroupTones, later: "idle" };
export const listGroupOrder: readonly ListGroup[] = [...advanceOrder, "later"];

/**
 * When a Task waits for something agreed to come later: the follow-up Task it was handed to (with its next check, when one is set), a next
 * check the follow-up record of its current revision set ahead, or a start time still ahead for a Task nobody has begun. A return comes
 * first: returned work is never "later".
 */
export function laterWait(item: LeaderWorkTask, times: { nextCheckAt?: string | null | undefined; executeAt?: string | null | undefined }, now: number):
  { at: string | null; reason: "follow-up" | "check" | "start" } | null {
  if (item.phase === "rework") return null;
  if (item.reader?.kind === "followed") return { at: item.reader.nextCheckAt ?? null, reason: "follow-up" };
  const ahead = (at: string | null | undefined) => !!at && Date.parse(at) > now;
  if (ahead(times.nextCheckAt)) return { at: times.nextCheckAt!, reason: "check" };
  if (item.taskState === "todo" && ahead(times.executeAt)) return { at: times.executeAt!, reason: "start" };
  return null;
}

export function listGroup(item: LeaderWorkTask, later: boolean): ListGroup {
  return later ? "later" : advanceGroup(item);
}

/** `later`: the row's laterWait (or any truthy mark) when it waits for something agreed to come later. */
export function groupList<T extends { item: LeaderWorkTask; later: unknown }>(rows: readonly T[]) {
  const groups = new Map<ListGroup, T[]>();
  for (const row of rows) { const key = listGroup(row.item, !!row.later); groups.set(key, [...groups.get(key) ?? [], row]); }
  return listGroupOrder.flatMap(group => groups.has(group) ? [{ group, rows: groups.get(group)! }] : []);
}

/** The returns a Task has had: each acceptance observation that sent it back to rework, latest first. */
export function returnedObservations(task: LeaderWorkTask) {
  const timing = task.timing;
  const intervals = timing?.rounds.flatMap(round => round.intervals) ?? [];
  if (timing?.current) intervals.push(timing.current);
  const observations = new Map<string, string>();
  for (const interval of intervals) {
    if (interval.stage === "rework" && interval.source?.kind === "observation" && interval.startedAt)
      observations.set(interval.source.id, interval.startedAt);
  }
  return [...observations].map(([id, at]) => ({ id, at })).sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
}
