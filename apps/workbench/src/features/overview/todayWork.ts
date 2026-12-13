import type { StageProjection } from "@evoloop/contracts/stage-projection";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { isOpenWork, type DailyWork } from "./dailyReport";
import { completedInLastDay, inLastDay, laterWait, plannedStart, returnedObservations, type LaterWait } from "../../shared/taskGroups";
import { journeyMilestones, type JourneyMilestone } from "../stages";

export { completedInLastDay, inLastDay, returnedObservations };
export { firstReportSentence, todayActor, todayText } from "../../shared/readerText";
export { originKind, originLabels, type OriginKind } from "../../shared/taskSource";

const hour = 3_600_000;

export type LaterWork = DailyWork & { later: LaterWait };

/**
 * 今天要推进 and 不用今天管的. What waits for later is shared/taskGroups.laterWait, the rule the task list's 约好以后再看 uses: a Task handed to a
 * follow-up Task, or with a check or start on a later day. Every other open Task stays in the list, even when its timing details are unread.
 */
export function todayWorkGroups(work: readonly DailyWork[], today: string, now: number, scheduled?: ReadonlyMap<string, { origin?: { plannedAtUtc: string } | null | undefined }>) {
  const advance: DailyWork[] = [], later: LaterWork[] = [];
  const byId = new Map(work.map(row => [row.item.taskId, row]));
  for (const row of work) {
    const { item, timing, wait } = row;
    if (!isOpenWork(item)) continue;
    const successor = wait?.kind === "task" ? byId.get(wait.id) : undefined;
    const successorTime = successor?.timing?.seriesState === "active" ? successor.timing.executeAtUtc : null;
    const nextCheckAt = wait?.kind === "time" ? wait.at : wait?.nextCheckAt ?? successorTime;
    const execute = plannedStart(timing, scheduled?.get(item.taskId));
    const waits = laterWait(item, { nextCheckAt, executeAt: execute }, now, today);
    if (waits) {
      later.push({ ...(wait?.kind === "task" && waits.at ? { ...row, wait: { ...wait, nextCheckAt: waits.at } } : row), later: waits });
    } else {
      advance.push(row);
    }
  }
  return { advance, later };
}

/** Live Run activity counts only for the Run it actually describes. */
export function stalledSince(item: LeaderWorkTask, now: number): number | null {
  const timing = item.timing;
  const activity = item.latestRun?.runId === timing?.executionActivity?.runId ? timing?.executionActivity?.at : undefined;
  const dates = [timing?.current.startedAt, timing?.latestEffectiveProgress?.at, activity, item.dates?.createdAt];
  const last = Math.max(...dates.map(at => Date.parse(at ?? "")).filter(at => Number.isFinite(at) && at <= now));
  return Number.isFinite(last) && now - last > 12 * hour ? last : null;
}

export type TodayMilestone = JourneyMilestone & {
  /** Waiting for the reader's review: the goal page's 等你回看 group. */
  awaitingReview: boolean;
  /** The follow-up Tasks a milestone waiting for review is handed to. */
  successors: { id: string; title?: string }[];
};

/**
 * The milestones as 今天 says them: the goal page's reading (stages' journeyMilestones: its group, its short status, its 还差什么), kept in the
 * projection's order, with the follow-up Tasks a milestone waiting for review is handed to.
 */
export function todayMilestones(projection: StageProjection, rows: readonly DailyWork[]): TodayMilestone[] {
  const read = new Map(journeyMilestones(projection, new Map()).map(row => [row.stage.id, row]));
  return projection.stages.flatMap(stage => {
    const row = read.get(stage.id);
    if (!row) return [];
    const awaitingReview = row.group === "review";
    const successors = awaitingReview ? [...new Map(rows.flatMap(({ item, wait }) => item.stage?.stageId === stage.id && item.reader?.kind === "followed" && wait?.kind === "task"
      ? [[wait.id, wait] as const] : [])).values()] : [];
    return [{ ...row, awaitingReview, successors }];
  });
}

/** The current goal's milestones, which the opening tile, the sentence and 里程碑走到哪 all count, and how many belong to other goals. */
export function goalMilestoneSplit<T extends { stage: { goalId?: string | null } }>(milestones: readonly T[], goalId: string | null | undefined) {
  const current = goalId ? milestones.filter(({ stage }) => stage.goalId === goalId) : [...milestones];
  return { current, others: milestones.length - current.length };
}

/**
 * The read of the facts 今天 shows (each Task's source, a return's reason, a start time): keyed by the Tasks it reads only, and keeping the last
 * answer on screen while a changed set or a reread after a write is read (shared/query.ts), so the figures and sources never blank meanwhile.
 */
export const todayFactsKey = (taskIds: readonly string[]) => ["today", "work-facts", [...taskIds]] as const;
export const todayFactsOptions = { retry: false, keepPrevious: true } as const;

/** What happened in the rolling day, read once for the opening figures and for the section itself. */
export function lastDayFacts(items: readonly LeaderWorkTask[], open: readonly DailyWork[], later: readonly DailyWork[],
  milestones: readonly TodayMilestone[], now: number) {
  const completed = items.flatMap(item => { const event = completedInLastDay(item, now); return event ? [{ item, ...event }] : []; })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const returned = items.flatMap(item => {
    const events = returnedObservations(item).filter(event => inLastDay(event.at, now));
    return events.length ? [{ item, events }] : [];
  }).sort((a, b) => Date.parse(b.events[0]!.at) - Date.parse(a.events[0]!.at));
  const overdue = milestones.filter(row => row.stage.status === "overdue_awaiting_review" && !row.stage.latestReview);
  const deferred = new Set(later.map(({ item }) => item.taskId));
  const stalled = open.flatMap(work => {
    const { item, verified } = work;
    const followed = item.reader?.kind === "followed" && item.reader.nextTask.state !== "open";
    const since = verified && !followed && !deferred.has(item.taskId) ? stalledSince(item, now) : null;
    return since === null ? [] : [{ work, since }];
  }).sort((a, b) => a.since - b.since);
  const proposed = items.filter(item => inLastDay(item.timing?.createdAt ?? item.dates?.createdAt, now));
  return { completed, returned, overdue, stalled, proposed };
}
export type LastDayFacts = ReturnType<typeof lastDayFacts>;

/** A decision's facts with the proposer's own advice taken out ("…；建议：算达成"), so the page can set the advice apart from the facts. */
export function splitAdvice(facts: readonly string[], detail = ""): { facts: string[]; advice: string | null } {
  const kept: string[] = [];
  let advice: string | null = null;
  for (const fact of facts) {
    const match: RegExpExecArray | null = advice === null ? /(?:^|[；;。，,]\s*)建议[:：]\s*(\S.*)$/u.exec(fact) : null;
    if (!match) { kept.push(fact); continue; }
    advice = (match[1] ?? "").replace(/[。；;\s]+$/u, "");
    const before = fact.slice(0, match.index).trim();
    if (before) kept.push(before);
  }
  if (advice === null) {
    advice = /(?:^|[\r\n；;。]\s*)建议[:：]\s*([^\r\n；;。]+)/u.exec(detail)?.[1]?.trim() || null;
  }
  return { facts: kept, advice };
}

export function suggestedAnswer(advice: string | null, options: readonly string[]): string | null {
  if (!advice || !options.length) return advice;
  const choices = [...new Set(options)];
  const normalize = (value: string) => value.replace(/[‐‑–—−]/gu, "-").replace(/[。；;\s]+$/u, "").trim();
  const text = normalize(advice);
  const exact = choices.filter(option => normalize(option) === text);
  if (exact.length) return exact.length === 1 ? exact[0]! : null;
  // An option may be followed by context, but a partial or ambiguous option must never be submitted.
  const annotated = choices.filter(option => {
    const prefix = normalize(option);
    return text.startsWith(prefix) && /^[，,。；;（(]/u.test(text.slice(prefix.length).trimStart());
  });
  return annotated.length === 1 ? annotated[0]! : null;
}
