// Task states and reconciliation phases mapped onto the status tones of docs/frontend/foundations.md (状态的视觉表达).
// One mapping for every page: the task list, the task facts in the right column and the table view.
import type { TaskState } from "@evoloop/contracts";
import type { LeaderWorkPhase, LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { StatusTone } from "@evoloop/ui";

/** A consumer observation's result in words (the task page, 今天 and the report wording read the same). */
export const observationResultLabel = { used: "已使用", failed: "使用失败", notUsed: "未使用" } as const;

export interface StatusPresentation { tone: StatusTone; label: string }

/**
 * A value the service sends that this build does not know (a newer service, an older tab) reads as "未识别" with the unknown tone, never as `undefined`: the pages read
 * `phaseStatus[phase].tone`, and an unknown phase used to take the whole Session page into the error boundary (Task c3a8e5d1).
 */
export function withUnrecognised<K extends string>(known: Record<K, StatusPresentation>, what: string): Record<K, StatusPresentation> {
  const fallback: StatusPresentation = { tone: "unknown", label: `${what}未识别` };
  return new Proxy(known, { get: (target, key) => typeof key === "string" && Object.hasOwn(target, key) ? target[key as K] : key === "then" || typeof key === "symbol" ? undefined : fallback });
}

/** A personal reply may be waiting for the dispatcher even when execution is blocked. */
export function personalPhaseLabel(task: Pick<LeaderWorkTask, "personalHandoff" | "phase" | "taskState">) {
  if (task.taskState === "done" || task.taskState === "cancelled") return null;
  if (task.personalHandoff?.reviewBy) return task.phase === "blocked" ? "受阻，待核对" : "待派单人核对";
  if (task.personalHandoff?.state === "assigned" && task.phase === "awaiting_assignment") return "等接手";
  if (task.personalHandoff?.state === "accepted" && task.phase === "ready") return "待交证据";
  return null;
}

/** The four task states. */
export const taskStateStatus: Record<TaskState, StatusPresentation> = withUnrecognised({
  todo: { tone: "idle", label: "待办" },
  in_progress: { tone: "progress", label: "进行中" },
  done: { tone: "done", label: "已完成" },
  cancelled: { tone: "history", label: "已取消" },
}, "状态");

/** Reconciliation phases (对账阶段), two to four characters each. */
export const phaseStatus: Record<LeaderWorkPhase, StatusPresentation> = withUnrecognised({
  unknown: { tone: "unknown", label: "结果未知" },
  rework: { tone: "blocked", label: "待返工" },
  blocked: { tone: "blocked", label: "受阻" },
  awaiting_delivery: { tone: "waiting", label: "待交付" },
  awaiting_acceptance: { tone: "waiting", label: "待验收" },
  // Signed used already: nothing is left to accept, only a different wait (defect b1f5d4c7).
  awaiting_prerequisite: { tone: "waiting", label: "等前置" },
  awaiting_release: { tone: "waiting", label: "等发布" },
  awaiting_close: { tone: "waiting", label: "等关闭" },
  awaiting_live_use: { tone: "waiting", label: "交了，等真用" },
  awaiting_assignment: { tone: "waiting", label: "待接手" },
  ready: { tone: "idle", label: "可开始" },
  running: { tone: "progress", label: "运行中" },
  unassigned: { tone: "waiting", label: "未分派" },
  closed: { tone: "done", label: "已关闭" },
  cancelled: { tone: "history", label: "已取消" },
}, "阶段");

/**
 * How urgent a phase is, most urgent first: the order of the phase counts and of the task list's default order
 * (the only place it is written; docs/frontend/pages/tasks.md lists it). 结果未知, 待返工, 受阻, 待验收, 等关闭, 等发布,
 * 等前置, 待交付, 待接手, 可开始, 运行中, 交了等真用, 未分派.
 */
export const phaseOrder: readonly LeaderWorkPhase[] = [
  "unknown", "rework", "blocked", "awaiting_acceptance", "awaiting_close", "awaiting_release", "awaiting_prerequisite", "awaiting_delivery", "awaiting_assignment", "ready", "running", "awaiting_live_use", "unassigned",
];

/**
 * The one status a compact row shows: an open task with a current projection shows its phase (what happens next),
 * everything else its task state. A closed task never shows an old phase.
 */
export function rowStatus(state: TaskState, phase: LeaderWorkPhase | null | undefined): StatusPresentation {
  if (phase && (state === "todo" || state === "in_progress")) return phaseStatus[phase];
  return taskStateStatus[state];
}
