import type { Task, TaskDetail } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";

export function assignmentSessionKey(item: Pick<LeaderWorkTask, "assignment">): string | null {
  const assignment = item.assignment;
  return assignment && assignment.state !== "released"
    ? `${assignment.targetKind}:${assignment.targetId}` : null;
}

/** An active handoff reserves this Task until the recipient responds or the dispatcher releases it.
 * Stale work is still visible to the recipient for return, never for acceptance or submission. */
export function personalWork(item: Pick<LeaderWorkTask, "personalHandoff" | "taskState" | "currentRevisionId"> | null | undefined) {
  const handoff = item?.personalHandoff;
  if (!item || isClosedTask(item.taskState) || !handoff || !["assigned", "accepted"].includes(handoff.state)) return null;
  return { ...handoff, stale: handoff.taskRevisionId !== item.currentRevisionId };
}

export function personalStatus(state: NonNullable<LeaderWorkTask["personalHandoff"]>["state"]) {
  return { assigned: "待确认接手", accepted: "已接手，待提交证据", submitted: "已提交证据，仍需核对结果",
    returned: "已退回，需重新安排", released: "已撤销交接", reviewed: "派单人已复核" }[state];
}

/** Responsibility is not assignment: a Role or an old/released assignment is never "mine". */
export function isMyCurrentWork(item: LeaderWorkTask, actorId: string): boolean {
  const person = personalWork(item);
  if (person) return person.recipientActorId === actorId;
  return !isClosedTask(item.taskState) && !!assignmentSessionKey(item) &&
    item.assignment!.recipientActorId === actorId;
}
export function isClosedTask(state: Task["state"]): boolean {
  return state === "done" || state === "cancelled";
}

/** What the concrete assignment says beside the current Run; a closed Task keeps its assignment as history. */
export function assignmentStatusLabel(item: Pick<LeaderWorkTask, "taskState" | "assignment" | "latestRun">): string {
  const state = item.assignment?.state;
  if (isClosedTask(item.taskState)) {
    return state === "accepted" ? "历史承接 · 当时已接受" : state === "assigned"
      ? "历史分派 · 当时待接受" : state === "released" ? "历史分派已释放" : "暂无历史分派记录";
  }
  if (state === "assigned" && item.latestRun) {
    if (item.latestRun.state === "requested") return "已派发，等待启动；接手回执未到";
    if (item.latestRun.state === "dispatching" || item.latestRun.state === "running") return "已开始执行，接手回执未到";
    if (item.latestRun.state === "unknown") return "已派发执行，结果未知；接手回执未到";
    return "已执行结束，接手回执未到";
  }
  return state === "accepted" ? "已接受" : state === "assigned"
    ? "已分派，仍待接受（分派回执）" : "暂无有效分派";
}

/** Gate data during render, before the effect for a newly selected Task can run. */
export function matchingTaskDetail(detail: TaskDetail | null, projectId: string, taskId: string): TaskDetail | null {
  return detail?.task.projectId === projectId && detail.task.id === taskId ? detail : null;
}

export const runStateName: Record<string, string> = {
  requested: "等待启动", dispatching: "派发中", running: "运行中", unknown: "结果未知",
  completed: "已结束", failed: "失败", interrupted: "已中断",
};
export function executionSummary(item: LeaderWorkTask): string {
  if (isClosedTask(item.taskState)) {
    const closed = item.taskState === "done" ? "已完成" : "已取消";
    return item.latestRun ? `任务${closed} · 历史 Run：${runStateName[item.latestRun.state] ?? "状态未知"}`
      : `任务${closed} · 尚无可见历史 Run`;
  }
  if (item.latestRun) return `Run · ${runStateName[item.latestRun.state] ?? "状态未知"}`;
  if (item.assignment?.targetKind === "external" && item.assignment.state !== "released") return "外部运行状态未知";
  if (item.assignment?.state === "accepted") return "已接手，尚无当前 Run";
  if (item.assignment?.state === "assigned") return "待接受，尚无当前 Run";
  return "尚无当前 Run";
}
export function currentDelivery(detail: TaskDetail) {
  const closure = detail.task.state === "done" ? (detail.closures ?? [])
    .filter(item => item.taskRevisionId === detail.task.currentRevisionId).at(-1) : undefined;
  if (closure?.deliveryId) return detail.deliveries?.find(item => item.id === closure.deliveryId);
  return (detail.deliveries ?? []).filter(item => item.taskRevisionId === detail.task.currentRevisionId).at(-1);
}

/** The task list's view: filters, sort and the row a link came back with (`selected`). Kept in the address bar. */
export type TaskSort = "default" | "priority" | "due" | "progress" | "created" | "phase";
export const taskSorts: readonly TaskSort[] = ["default", "priority", "due", "progress", "created", "phase"];
/**
 * `phase`: one phase of open work (or a Leader review mark) the list is narrowed to; "" is every phase.
 * `milestone`: the open work of one milestone (its stage id), or "none" for the open work outside every milestone; "" is all. The 里程碑 table on
 * 今天 links its counts here, so the rows listed are the number that was clicked.
 */
export interface TaskListView { query: string; filter: string; kind: string; scope: string; selected: string; sort: TaskSort; phase: string; milestone: string }
export const defaultTaskListView: TaskListView = { query: "", filter: "open", kind: "all", scope: "all", selected: "", sort: "default", phase: "", milestone: "" };
export function taskListView(hash: string): TaskListView {
  const query = new URLSearchParams(hash.split("?")[1] ?? "");
  const sort = query.get("sort"), scope = query.get("scope"), filter = query.get("state") ?? "open";
  return { query: query.get("q") ?? "", filter,
    kind: query.get("kind") ?? "all", scope: scope === "mine" || (scope === "review" && filter === "open") ? scope : "all",
    selected: query.get("selected") ?? "", sort: taskSorts.includes(sort as TaskSort) ? sort as TaskSort : "default", phase: query.get("phase") ?? "", milestone: query.get("milestone") ?? "" };
}
/** Only values that differ from the defaults are written, so a plain list keeps a plain address. */
export function taskListParams(value: TaskListView): URLSearchParams {
  const query = new URLSearchParams();
  if (value.query) query.set("q", value.query);
  if (value.filter !== "open") query.set("state", value.filter);
  if (value.kind !== "all") query.set("kind", value.kind);
  if (value.scope !== "all") query.set("scope", value.scope);
  if (value.sort !== "default") query.set("sort", value.sort);
  if (value.phase) query.set("phase", value.phase);
  if (value.milestone) query.set("milestone", value.milestone);
  if (value.selected) query.set("selected", value.selected);
  return query;
}
/** The task table narrowed to 待办: where open to-do Tasks are listed (they are not part of 等你处理的 on 今天). */
export const todoTasksHref = (projectId: string): string => taskListRoute(projectId, { ...defaultTaskListView, filter: "todo" });

/** The task list (`/work`) with this view. */
export function taskListRoute(projectId: string, value: TaskListView): string {
  const query = taskListParams(value);
  return `/p/${projectId}/work${query.size ? `?${query}` : ""}`;
}
/** A task opened from the list carries the list's filters and sort (never the marked row). */
export function taskRoute(projectId: string, taskId: string, value: TaskListView): string {
  const query = taskListParams({ ...value, selected: "" });
  return `/p/${projectId}/tasks/${taskId}${query.size ? `?${query}` : ""}`;
}
export function matchingProjection(task: Pick<Task, "id" | "version" | "currentRevisionId">, item?: LeaderWorkTask) {
  return item?.taskId === task.id && item.version === task.version && item.currentRevisionId === task.currentRevisionId ? item : undefined;
}
