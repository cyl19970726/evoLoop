import type { Task, TaskKind } from "@evoloop/contracts";
import type { LeaderWorkChange, LeaderWorkTask, LeaderWorkTimingStage } from "@evoloop/contracts/work-index";
import { leaderPhaseLabel } from "../../shared/leaderWorkLoad";

const timestampFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
});

export function taskTimestamp(value: string | null | undefined): string {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : timestampFormat.format(parsed);
}

export const taskTypeLabel: Record<TaskKind, string> = {
  implementation: "实施",
  research: "调研",
  validation: "验证",
  defect: "缺陷",
  documentation: "文档",
  operation: "运维与配置",
};

export function taskType(kind: TaskKind | null | undefined): string {
  return kind ? taskTypeLabel[kind] : "未分类";
}

/** The Task's method as the caption shows it: the method skill's name, "没做过" for a kind not done before, nothing when none is declared. */
export function taskMethodCaption(method: string | null | undefined): string {
  return !method ? "" : method === "new" ? " · 方法：没做过，按三问验收" : ` · 方法：${method}`;
}

/**
 * The goal line of a Task: the stage goal when the work index has one (an explicit field), otherwise nothing. The body is shown
 * in full right below, so quoting its first paragraph as a "goal" only said the same thing twice (and lost its code styling).
 */
export function taskGoal(item: LeaderWorkTask | null | undefined): string | null {
  return item?.goal?.outcome?.trim() || null;
}

export function currentProgressLabel(item: LeaderWorkTask | null | undefined, fallback: Task["state"]): string {
  if (item) return leaderPhaseLabel[item.phase];
  return ({ todo: "待办", in_progress: "进行中", done: "已完成", cancelled: "已取消" } as const)[fallback];
}

/** What kind of record the latest progress came from, in words (the service's own wording per kind). */
const progressKindLabel: Record<LeaderWorkChange["entityKind"], string> = {
  task: "任务内容或状态更新", document: "关联文档事件更新", assignment: "分派或接手更新", delivery: "交付已登记",
  observation: "使用观察已登记", closure: "任务已关闭", run: "运行状态已更新", submission: "作者已提交封存意图",
  impact: "依据影响已更新", queue: "队列状态已更新", plan: "工作计划已更新", dependency: "任务依赖已更新", review: "负责人核对已记录",
};

/**
 * The latest progress event as a reader says it. The service names it in Chinese; a name that is not (an internal
 * event name such as task.revised) is replaced by the wording for its record kind and never shown raw.
 */
export function progressEventName(progress: Pick<NonNullable<LeaderWorkTask["latestProgress"]>, "eventName" | "entityKind">): string {
  const name = progress.eventName?.trim();
  if (name && /[㐀-鿿]/.test(name)) return name;
  return progressKindLabel[progress.entityKind] ?? "业务事件已更新";
}

export type LatestProgressPresentation = {
  name: string;
  time: string;
  fullTime: string;
  source: string;
  unavailable: boolean;
  missing: boolean;
};

export function latestProgressPresentation(item: LeaderWorkTask | null | undefined): LatestProgressPresentation {
  if (!item) return {
    name: "最近进展尚未读回", time: "", fullTime: "", source: "",
    unavailable: true, missing: false,
  };
  if (!item.latestProgress) return {
    name: "未记录", time: "", fullTime: "", source: "没有可归属的真实业务事件",
    unavailable: false, missing: true,
  };
  return {
    name: progressEventName(item.latestProgress),
    time: taskTimestamp(item.latestProgress.changedAt),
    fullTime: item.latestProgress.changedAt,
    source: progressKindLabel[item.latestProgress.entityKind] ?? "业务事件",
    unavailable: false,
    missing: false,
  };
}

const changeTime = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

function shortTime(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  const parts = changeTime.formatToParts(parsed);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

/** The step that put a task where it is now, by the stage it is in (the stage's start is when that happened). */
const stageChangeWord: Partial<Record<LeaderWorkTimingStage, string>> = {
  unassigned: "登记", awaiting_ack: "分派", awaiting_run: "接手", run_reserved: "接手", running: "接手",
  awaiting_submission: "接手", awaiting_delivery: "接手", awaiting_acceptance: "交付", awaiting_publication: "验收通过",
  rework: "验收退回", blocked: "受阻", closed: "关闭", cancelled: "关闭",
};

/** A recorded event said in one word, when the stage cannot say it. */
function eventWord(item: LeaderWorkTask, progress: NonNullable<LeaderWorkTask["latestProgress"]>): string {
  const observed = item.delivery?.observationResult;
  return ({
    task: item.version > 1 ? "改了任务" : "登记",
    document: "文档",
    assignment: progress.eventName === "承接已接受" ? "接手" : progress.eventName === "承接已释放" ? "放回" : "分派",
    delivery: "交付",
    submission: "交付",
    observation: observed === "used" ? "验收通过" : observed === "failed" || observed === "notUsed" ? "验收退回" : "验收",
    closure: item.taskState === "cancelled" ? "取消" : "关闭",
    run: "执行",
    impact: "依据变了",
    queue: "排队",
    plan: "排期",
    dependency: "前置任务",
    review: "核对",
  } satisfies Record<LeaderWorkChange["entityKind"], string>)[progress.entityKind] ?? "更新";
}

/**
 * 最近一次变化 on the task list: when, and in one word what moved the task to where it is now (登记、分派、接手、交付、
 * 验收通过、验收退回、关闭). Read from the current stage and its start; a stage that does not say it falls back to the
 * latest recorded event.
 */
export function latestChangePresentation(item: LeaderWorkTask | null | undefined): { time: string; fullTime: string; word: string } {
  if (!item) return { time: "", fullTime: "", word: "尚未读回" };
  const current = item.timing?.current;
  const word = current && stageChangeWord[current.stage];
  // Waiting to run is not yet taken: until the agent confirms, the step was the assignment.
  // Back to rework after a run ended without a delivery is not a new rejection: the step was the run ending.
  const said = word === "接手" && item.assignment?.state !== "accepted" ? "分派"
    : current?.stage === "rework" && current.source && !["observation", "delivery"].includes(current.source.kind) ? "执行结束" : word;
  if (current?.startedAt && said) return { time: shortTime(current.startedAt), fullTime: current.startedAt, word: said };
  const progress = item.latestProgress;
  if (!progress) return { time: "", fullTime: "", word: "未记录" };
  return { time: shortTime(progress.changedAt), fullTime: progress.changedAt, word: eventWord(item, progress) };
}

/** The previous step's result the list adds under the current line, when there is one (as the task page's own second line). */
export function previousResultText(item: LeaderWorkTask | null | undefined): string | null {
  const delivery = item?.delivery;
  if (!item || item.taskState === "done" || item.taskState === "cancelled") return null;
  if (!delivery) return item.phase === "rework" ? "上次交付被退回" : null;
  const answer = delivery.observationResult ?? item.consumerAnswer ?? null;
  if (answer === "failed") return "上次验收没通过";
  if (answer === "notUsed") return "上次验收未采用";
  if (delivery.observationResult === "used") return "上次验收已采用";
  if (delivery.technicalResult === "failed") return "上次交付的技术检查没通过";
  return item.phase === "rework" ? "上次交付被退回" : null;
}
