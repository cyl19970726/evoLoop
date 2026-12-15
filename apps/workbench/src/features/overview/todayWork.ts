import type { StageProjection } from "@evoloop/contracts/stage-projection";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { isOpenWork, reviewInitiation, type DailyWork } from "./dailyReport";
import { todayActor } from "../../shared/readerText";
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

/** A milestone waiting for the reader's look-back, as 要你决定 lists it in its own group 待你回看 (the owner's 12-15 decision). */
export interface ReviewCard { id: string; name: string; status: string; why: string; goal: string | null; /** The current goal's own. */ current: boolean; to: string }

/**
 * Every milestone the reader can look back on now: the goal page's 等你回看 group, still active (an accepted milestone whose Tasks are all
 * closed, or one past its due day), across all goals. The current goal's first, then the most overdue. Each opens the goal page's look-back.
 */
export function reviewCards(milestones: readonly TodayMilestone[], journeyHref: string, currentGoalId: string | undefined,
  goalName: (goalId: string) => string | null): ReviewCard[] {
  return milestones.filter(row => row.group === "review" && row.stage.state === "active")
    .sort((a, b) => Number(b.stage.goalId === currentGoalId) - Number(a.stage.goalId === currentGoalId) || b.late - a.late)
    .map(row => ({
      // The group's own title already says 待你回看; a status that only repeats it is left out.
      id: row.stage.id, name: row.name || "里程碑名称未登记", status: /^等(?:你)?回看$/u.test(row.shortStatus) ? "" : row.shortStatus,
      why: [row.late > 0 ? `过了到期日 ${row.late} 天，还没有回看结论。` : row.allClosed ? "名下的任务都做完了，等你看算不算达成。" : "等你看算不算达成。",
        // The same reading as the milestone list below: who the check method says starts the look-back, or the follow-up still open.
        row.successors.length ? `接手的后续任务还没做完：${row.successors.map(task => task.title || "任务标题没读到").join("、")}。`
          : !row.stage.latestReview && row.stage.tasks.total > 0 && row.stage.tasks.total === row.stage.tasks.closed && todayActor(reviewInitiation(row.stage.checkMethod)?.actor)
            ? `说好由${todayActor(reviewInitiation(row.stage.checkMethod)?.actor)}先发起回看。` : ""].join(""),
      goal: row.stage.goalId && row.stage.goalId !== currentGoalId ? goalName(row.stage.goalId) : null,
      current: !!currentGoalId && row.stage.goalId === currentGoalId,
      to: `${journeyHref}?stage=${row.stage.id}&action=review`,
    }));
}

/**
 * What the opening sentence adds about look-backs outside the current goal, so its count agrees with the 待你回看 list: "；另有 4 个属于目标「X」"
 * (one goal named) or "；另有 4 个属于别的目标" (several, or a name not read). Empty when every look-back is the current goal's.
 */
export function otherGoalReviews(reviews: readonly Pick<ReviewCard, "goal" | "current">[]): string {
  const rest = reviews.filter(review => !review.current), others = rest.length;
  if (others <= 0) return "";
  const names = [...new Set(rest.map(review => review.goal))];
  return names.length === 1 && names[0] ? `；另有 ${others} 个属于目标「${names[0]}」` : `；另有 ${others} 个属于别的目标`;
}

/** Consecutive look-backs under one other goal, shown under one 属于目标「X」 line instead of repeating it on every row. */
export function reviewGroups<T extends Pick<ReviewCard, "goal" | "current">>(reviews: readonly T[]): Array<{ goal: string | null; rows: T[] }> {
  const groups: Array<{ goal: string | null; rows: T[] }> = [];
  for (const review of reviews) {
    const last = groups.at(-1);
    const goal = review.current ? null : review.goal ?? "名称没读到的目标";
    if (last && last.goal === goal) last.rows.push(review); else groups.push({ goal, rows: [review] });
  }
  return groups;
}

/** The same current-goal rows feed the opening figures and milestone list. */
export function milestonesForGoal<T extends { stage: { goalId?: string | null } }>(milestones: readonly T[], goalId: string | undefined) {
  return goalId ? milestones.filter(({ stage }) => stage.goalId === goalId) : [];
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
