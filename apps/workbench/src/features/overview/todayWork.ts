import type { StageProjectionStage } from "@evoloop/contracts/stage-projection";
import type { LeaderWorkPhase, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { isOpenWork, milestoneStatus, reportText, type DailyWork } from "./dailyReport";
import { dayKeyOf } from "./todayPresentation";

const hour = 3_600_000;
const activePhases = new Set<LeaderWorkPhase>(["running", "rework", "awaiting_delivery", "awaiting_acceptance", "unassigned", "awaiting_assignment"]);

const actorNames: Readonly<Record<string, string>> = {
  leader: "项目负责人", requirements: "需求会话", "dev-impl": "功能开发会话", "dev-impl-hard": "疑难开发会话",
  "dev-check": "独立验收会话", staffing: "分工会话", evocation: "复盘会话", user: "使用者",
};

export function todayText(value: string | null | undefined): string {
  return reportText(value)
    .replace(/(?<![\w-])(?:dev-impl-hard|dev-impl|dev-check|requirements|leader|staffing|evocation|user)(?![\w-])/giu, name => actorNames[name.toLowerCase()] ?? name)
    .replace(/(?<![\w-])(?:gpt|claude)-[a-z0-9.-]+/giu, "")
    .replace(/\s+·\s*(?=$|[，。])/gu, "").trim();
}

export function todayActor(account: string | null | undefined): string | null {
  const name = todayText(account);
  return /\p{Script=Han}/u.test(name) ? name : null;
}

export function firstReportSentence(text: string | null | undefined): string {
  return todayText(text).split(/(?<=[。！？])\s*|(?<=[.!?])\s+/u, 1)[0] ?? "";
}

/** A rolling window, independent of the reader's calendar day and time zone. */
export function inLastDay(at: string | null | undefined, now: number): boolean {
  const time = Date.parse(at ?? "");
  return time > now - 24 * hour && time <= now;
}

const isFutureDay = (at: string, today: string, now: number) => Date.parse(at) > now && dayKeyOf(new Date(at)) > today;

export function todayWorkGroups(work: readonly DailyWork[], today: string, now: number, scheduled?: ReadonlyMap<string, { origin?: { plannedAtUtc: string } | null }>) {
  const advance: DailyWork[] = [], later: DailyWork[] = [];
  const byId = new Map(work.map(row => [row.item.taskId, row]));
  for (const row of work) {
    const { item, timing, wait } = row;
    if (!isOpenWork(item)) continue;
    // A current return takes precedence over a previously recorded reminder for the old delivery.
    if (item.phase === "rework") { advance.push(row); continue; }
    const successor = wait?.kind === "task" ? byId.get(wait.id) : undefined;
    const successorTime = successor?.timing?.seriesState === "active" ? successor.timing.executeAtUtc : null;
    const at = wait?.kind === "time" ? wait.at : wait?.nextCheckAt ?? successorTime;
    if (at && isFutureDay(at, today, now)) {
      later.push(wait?.kind === "task" ? { ...row, wait: { ...wait, nextCheckAt: at } } : row);
      continue;
    }
    if (wait?.kind === "task" || item.reader?.kind === "followed") continue;
    const execute = timing?.seriesState === "active" ? timing.executeAtUtc : scheduled?.get(item.taskId)?.origin?.plannedAtUtc;
    if (item.taskState === "todo" && execute) {
      if (isFutureDay(execute, today, now)) later.push(row);
      else if (Number.isFinite(Date.parse(execute))) advance.push(row);
      continue;
    }
    if (activePhases.has(item.phase) && (row.verified || item.phase === "running")) advance.push(row);
  }
  return { advance, later };
}

export function dailyParty(item: LeaderWorkTask): Pick<LeaderWorkTask["responsible"], "kind" | "id"> {
  if (item.phase === "unassigned") return item.sessionLine
    ? { kind: "session", id: item.sessionLine.sessionId }
    : { kind: "leader", id: null };
  const waiting = item.timing?.current.waitingFor;
  if (item.phase === "awaiting_acceptance" && item.responsible.kind === "user") return item.responsible;
  if (item.phase === "rework" && item.assignment?.state === "accepted" && item.assignment.taskRevisionId === item.currentRevisionId)
    return { kind: "session", id: item.assignment.targetId };
  if (waiting?.id && waiting.kind !== "unknown" && item.responsible.kind !== "task") return waiting;
  return item.responsible;
}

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

export function completedInLastDay(item: LeaderWorkTask, now: number) {
  const publication = item.timing?.publication;
  const publishedAt = publication?.source === "explicit" ? publication.at : null;
  const closedAt = item.taskState === "done" ? item.dates?.completedAt : null;
  if (publishedAt && inLastDay(publishedAt, now)) return { at: publishedAt, label: "发布" };
  return closedAt && inLastDay(closedAt, now) ? { at: closedAt, label: "关闭" } : null;
}

/** Live Run activity counts only for the Run it actually describes. */
export function stalledSince(item: LeaderWorkTask, now: number): number | null {
  const timing = item.timing;
  const activity = item.latestRun?.runId === timing?.executionActivity?.runId ? timing?.executionActivity?.at : undefined;
  const dates = [timing?.current.startedAt, timing?.latestEffectiveProgress?.at, activity, item.dates?.createdAt];
  const last = Math.max(...dates.map(at => Date.parse(at ?? "")).filter(at => Number.isFinite(at) && at <= now));
  return Number.isFinite(last) && now - last > 12 * hour ? last : null;
}

export function waitLength(since: string | number | null | undefined, now: number): string {
  const elapsed = now - (typeof since === "number" ? since : Date.parse(since ?? ""));
  if (!Number.isFinite(elapsed) || elapsed < 0) return "等待时长未登记";
  const hours = Math.floor(elapsed / hour);
  if (hours >= 24) return `已等 ${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
  if (hours > 0) return `已等 ${hours} 小时 ${Math.floor(elapsed % hour / 60_000)} 分钟`;
  return elapsed < 60_000 ? "刚开始等" : `已等 ${Math.floor(elapsed / 60_000)} 分钟`;
}

export function todayMilestone(stage: StageProjectionStage, rows: readonly DailyWork[], complete: boolean) {
  const { total, closed, inProgress, blocked, notStarted } = stage.tasks;
  const open = inProgress + blocked + notStarted;
  const status = stage.status === "overdue_awaiting_review" && open > 0 ? "等回看"
    : stage.state === "active" ? milestoneStatus(stage, rows, complete) : stage.status === "achieved" ? "已达成" : stage.statusLabel;
  const states = [inProgress && `${inProgress} 项在做`, blocked && `${blocked} 项受阻`, notStarted && `${notStarted} 项未开始`].filter(Boolean);
  const gap = stage.status === "achieved" ? "—" : open > 0 && open + closed === total ? `${open} 项任务未关闭（${states.join("、")}）`
    : status === "做完，等回看" && total > 0 && total === closed ? "任务都做完了，等回看结论" : "还差什么没有登记";
  const awaitingReview = status === "等回看" || status === "做完，等回看";
  const successors = awaitingReview ? [...new Map(rows.flatMap(row => row.item.reader?.kind === "followed" && row.wait?.kind === "task"
    ? [[row.wait.id, row.wait] as const] : [])).values()] : [];
  return { stage, status, gap, awaitingReview, successors };
}
