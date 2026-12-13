// Both pages group open Tasks by the current responsibility. 今天 also calls out accepted Tasks awaiting release or closure.
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { Tone } from "@evoloop/ui";
import { dayKeyOf, onLaterDay } from "./dayTime";

export type AdvanceGroup = "rework" | "running" | "acceptance" | "assignment" | "reassignment" | "unassigned" | "other";
const advanceGroupLabels: Readonly<Record<AdvanceGroup, string>> = {
  rework: "被打回，等重交", running: "正在做", acceptance: "交了，等验收", assignment: "派了，等接手", reassignment: "改过了，这一版还没派", unassigned: "还没人接", other: "今天该动的其他任务",
};
const advanceOrder: readonly AdvanceGroup[] = ["rework", "running", "acceptance", "assignment", "reassignment", "unassigned", "other"];

/** The colour of each group's heading, its stretch of a bar and its waiting meters. 还没人接 and the rest stay grey. */
const advanceGroupTones: Readonly<Record<AdvanceGroup, Tone>> = {
  rework: "waiting", running: "running", acceptance: "sky", assignment: "violet", reassignment: "waiting", unassigned: "idle", other: "idle",
};

/** The current work projection is waiting for an assignment and records one for an earlier version. */
export function waitingForReassignment({ phase, assignment, currentRevisionId }: LeaderWorkTask): boolean {
  return phase === "unassigned" && !!assignment?.taskRevisionId &&
    assignment.state !== "released" && assignment.taskRevisionId !== currentRevisionId;
}

/** Whose hands today's Task is in, as the reader would group them. */
export function advanceGroup(item: LeaderWorkTask): AdvanceGroup {
  if (item.personalHandoff?.reviewBy) return "other";
  if (item.personalHandoff?.state === "accepted" && item.phase === "ready") return "running";
  if (item.phase === "rework") return "rework";
  if (item.phase === "running" || item.phase === "awaiting_delivery") return "running";
  if (item.phase === "awaiting_acceptance") return "acceptance";
  if (waitingForReassignment(item)) return "reassignment";
  if (item.phase === "awaiting_assignment" || item.phase === "unassigned" && item.sessionLine) return "assignment";
  return item.phase === "unassigned" ? "unassigned" : "other";
}

type TodayAdvanceGroup = AdvanceGroup | "closing";
export const todayGroupLabels = { ...advanceGroupLabels, other: "其他没关的", closing: "验收过了，等发布或关闭" };
export const todayGroupTones = { ...advanceGroupTones, closing: "idle" as const };
const todayGroupOrder: readonly TodayAdvanceGroup[] = [...advanceOrder, "closing"];

export function groupAdvance<T extends { item: LeaderWorkTask }>(rows: readonly T[]) {
  const groups = new Map<TodayAdvanceGroup, T[]>();
  for (const row of rows) {
    const { phase } = row.item;
    const group = phase === "awaiting_release" || phase === "awaiting_close" ? "closing" : advanceGroup(row.item);
    const members = groups.get(group);
    if (members) members.push(row);
    else groups.set(group, [row]);
  }
  return todayGroupOrder.flatMap(group => groups.has(group) ? [{ group, rows: groups.get(group)! }] : []);
}

/**
 * The task list has every open Task, so it adds the one group 今天 leaves out of its list (there: 不用今天管的): work agreed to be looked at
 * later — handed to a follow-up Task, or with a next check or a start time on a later day than today. Both pages read it from laterWait.
 */
export type ListGroup = AdvanceGroup | "later";
export const listGroupLabels: Readonly<Record<ListGroup, string>> = { ...advanceGroupLabels, other: "其他没关的", later: "约好以后再看" };
export const listGroupTones: Readonly<Record<ListGroup, Tone>> = { ...advanceGroupTones, later: "idle" };
export const listGroupOrder: readonly ListGroup[] = [...advanceOrder, "later"];

/** When a scheduled Task is set to start: its active series' next time, else the plan of the schedule that produced it. */
export function plannedStart(timing: { seriesState?: string | null; executeAtUtc?: string | null } | null | undefined,
  scheduled: { origin?: { plannedAtUtc: string } | null | undefined } | undefined): string | null {
  return (timing?.seriesState === "active" ? timing.executeAtUtc : null) ?? scheduled?.origin?.plannedAtUtc ?? null;
}

export interface LaterWait { at: string | null; reason: "follow-up" | "check" | "start" }

/**
 * When a Task waits for something agreed to come later — the one rule of 今天 (不用今天管的) and the task list (约好以后再看). Later means a later
 * calendar day than the reader's today: a check or start due later today is still today's work. In order:
 * - a return comes first: returned work is never later;
 * - handed to a follow-up Task: later, with its next check when one is set (with or without a time, it is not today's to move);
 * - a next check (the follow-up record of its current revision, or the follow-up Task's own start) on a later day;
 * - a start time on a later day for a Task nobody has begun.
 */
export function laterWait(item: LeaderWorkTask, times: { nextCheckAt?: string | null | undefined; executeAt?: string | null | undefined },
  now: number, todayKey: string = dayKeyOf(new Date(now))): LaterWait | null {
  if (item.phase === "rework") return null;
  const check = (item.reader?.kind === "followed" ? item.reader.nextCheckAt : null) ?? times.nextCheckAt ?? null;
  if (item.reader?.kind === "followed") return { at: check, reason: "follow-up" };
  if (onLaterDay(check, todayKey, now)) return { at: check, reason: "check" };
  if (item.taskState === "todo" && onLaterDay(times.executeAt, todayKey, now)) return { at: times.executeAt!, reason: "start" };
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

const hour = 3_600_000;

/** A rolling window, independent of the reader's calendar day and time zone. */
export function inLastDay(at: string | null | undefined, now: number): boolean {
  const time = Date.parse(at ?? "");
  return time > now - 24 * hour && time <= now;
}

/**
 * Whether a Task counts as 完成 in the rolling day, and when: published (an explicit publication) or closed as done in the last 24 hours. A
 * cancelled Task is not 完成. The one rule of 今天 (过去 24 小时 · 完成) and the task list (过去 24 小时完成 N 项).
 */
export function completedInLastDay(item: Pick<LeaderWorkTask, "taskState" | "dates" | "timing">, now: number): { at: string; label: "发布" | "关闭" } | null {
  const publication = item.timing?.publication;
  const publishedAt = publication?.source === "explicit" ? publication.at : null;
  const closedAt = item.taskState === "done" ? item.dates?.completedAt : null;
  if (publishedAt && inLastDay(publishedAt, now)) return { at: publishedAt, label: "发布" };
  return closedAt && inLastDay(closedAt, now) ? { at: closedAt, label: "关闭" } : null;
}
