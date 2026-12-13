import { readerNextText } from "../../shared/workPresentation";
// The task list in the inner rail and the table view: which tasks match the filters and in what order.
// Pure, so the rail, the table and the tests agree. The task list API only pages; every sort here works on the
// pages already loaded, and the list says so.
import type { Task } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { phaseOrder, phaseStatus, taskStateStatus } from "../../shared/taskStatus";
import { milestoneName } from "../stages";
import { cognitionSummary, type WorkTaskStatus } from "../../shared/workStatusPresentation";
import { isClosedTask, isMyCurrentWork, matchingProjection, type TaskListView, type TaskSort } from "./taskExperience";

/** A listed Task built from the work index row, for open work the paged Task list has not reached; it carries what rows show. */
export function taskOfProjection(projectId: string, item: LeaderWorkTask): Task {
  return { projectId, id: item.taskId, version: item.version, currentRevisionId: item.currentRevisionId, title: item.title, content: "",
    contentDocumentId: "", contentRevisionId: "", kind: item.taskKind, acceptance: "", owner: item.owner ?? "", state: item.taskState };
}

/** Whether a task is in the chosen phase (or carries the chosen Leader review mark); "" is every phase. */
export function matchesPhase(phase: string, item: LeaderWorkTask | undefined): boolean {
  if (!phase) return true;
  if (!item) return false;
  if (phase === "review_acknowledged" || phase === "review_deferred") return item.review?.decision === phase.slice("review_".length);
  return item.phase === phase;
}

/**
 * Whether a task belongs to the chosen milestone (a stage id), or to none ("none": explicitly outside, or no ownership recorded yet); "" is every task.
 * Read from the work index's ownership row (`task_stage`), the same row the stage projection counts, so the list matches the count on 今天.
 */
export function matchesMilestone(milestone: string, item: LeaderWorkTask | undefined): boolean {
  if (!milestone) return true;
  if (!item) return false;
  return milestone === "none" ? !item.stage : item.stage?.stageId === milestone;
}
import { taskTimestamp, taskTypeLabel } from "./taskWorkspacePresentation";

export const sortLabels: Record<TaskSort, string> = {
  default: "默认顺序", priority: "优先级", due: "截止时间", progress: "最近进展", created: "创建时间", phase: "对账阶段",
};
export const stateFilterLabels: Record<string, string> = {
  open: "未关闭", all: "全部状态", todo: "待办", in_progress: "进行中", closed: "已关闭", done: "已完成", cancelled: "已取消",
};
export const kindFilterLabels: Record<string, string> = { all: "全部类型", ...taskTypeLabel };

/** Search text of a task: its title, owner and id, plus the readable title of a judgement record. */
function searchText(task: Task, status: WorkTaskStatus | undefined): string {
  return `${task.title} ${task.owner} ${task.id} ${status?.cognition ? cognitionSummary(status).title : ""}`.toLowerCase();
}

/**
 * The header's phase counts of the open work in one milestone (a stage id, or "none"), counted from the index rows the way the service counts the
 * project's: one per phase, and the Leader's review marks. Only for a read that is whole: a count over part of the rows would be a smaller number
 * standing in for the real one, so the caller shows the project-wide counts, said not to be the table's, until the read is whole.
 */
export function phaseCountsOf(items: readonly LeaderWorkTask[], milestone: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    if (!matchesMilestone(milestone, item)) continue;
    counts[item.phase] = (counts[item.phase] ?? 0) + 1;
    if (item.review) counts[`review_${item.review.decision}`] = (counts[`review_${item.review.decision}`] ?? 0) + 1;
  }
  return counts;
}

/** Filters except the 我的承接 scope, which needs the assignment projections. */
export function matchesFilters(task: Task, view: Pick<TaskListView, "query" | "filter" | "kind">, status?: WorkTaskStatus): boolean {
  const state = view.filter === "all" || (view.filter === "open" ? task.state === "todo" || task.state === "in_progress"
    : view.filter === "closed" ? task.state === "done" || task.state === "cancelled" : task.state === view.filter);
  return state && (view.kind === "all" || task.kind === view.kind) && searchText(task, status).includes(view.query.toLowerCase());
}

/** 我的承接 is only the exact recipient of a current assignment; a Role or a released assignment is not. */
export function isMine(task: Task, projection: LeaderWorkTask | undefined, actorId: string): boolean {
  const current = matchingProjection(task, projection);
  return !!current && isMyCurrentWork(current, actorId);
}

/** Only the server can say that a reply still needs review. A later dispatch or delivery can supersede it. */
export function isMyHandoffReview(task: Task, projection: LeaderWorkTask | undefined, actorId: string): boolean {
  const current = matchingProjection(task, projection);
  const reply = current?.personalHandoff;
  return !!current && !isClosedTask(current.taskState) && !!reply && reply.reviewBy === actorId &&
    reply.taskRevisionId === current.currentRevisionId && (reply.state === "submitted" || reply.state === "returned");
}

const stateOrder: Record<Task["state"], number> = { in_progress: 0, todo: 1, done: 2, cancelled: 3 };
const time = (value: string | null | undefined) => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? null : parsed;
};

/** The value a sort orders by; null when the projection does not give it (those tasks go last, in list order). */
export function sortValue(task: Task, sort: TaskSort, projection: LeaderWorkTask | undefined): number | null {
  const item = matchingProjection(task, projection);
  switch (sort) {
    // Open work with a projection goes by how urgent its phase is (phaseOrder); the rest keeps the state order, after it.
    case "default": return item && (task.state === "todo" || task.state === "in_progress") ? Math.max(0, phaseOrder.indexOf(item.phase))
      : (item ? phaseOrder.length : phaseOrder.length + 1) + stateOrder[task.state];
    case "priority": return item?.plan?.priority ?? null;
    case "due": return time(item?.plan?.dueAt);
    case "progress": { const value = time(item?.latestProgress?.changedAt); return value === null ? null : -value; }
    case "created": { const value = time(item?.timing?.createdAt ?? item?.dates.createdAt); return value === null ? null : -value; }
    case "phase": {
      if (task.state === "done" || task.state === "cancelled") return phaseOrder.length + stateOrder[task.state];
      const index = item ? phaseOrder.indexOf(item.phase) : -1;
      return index < 0 ? null : index;
    }
  }
}

/** Stable sort: equal values and missing values keep the order the server listed them in. */
export function sortTasks(tasks: readonly Task[], sort: TaskSort, projections: Record<string, LeaderWorkTask>): Task[] {
  // In the default order, within one phase the task that has waited longest (its business state changed earliest) comes first.
  const waited = (task: Task) => sort === "default" ? time(matchingProjection(task, projections[task.id])?.dates.businessChangedAt) ?? Infinity : 0;
  return tasks.map((task, index) => ({ task, index, value: sortValue(task, sort, projections[task.id]), waited: waited(task) }))
    .sort((a, b) => a.value === null ? b.value === null ? a.index - b.index : 1 : b.value === null ? -1
      : a.value - b.value || (a.waited === b.waited ? 0 : a.waited < b.waited ? -1 : 1) || a.index - b.index)
    .map(entry => entry.task);
}

/** What the chosen sort orders a row by, as a few words; "" for the default order (the row's own glyph and chip already say the rest). */
export function sortKeyText(task: Task, sort: TaskSort, projection: LeaderWorkTask | undefined): string {
  const item = matchingProjection(task, projection);
  const open = task.state === "todo" || task.state === "in_progress";
  switch (sort) {
    case "default": return "";
    case "priority": return !item ? "优先级未读回" : item.plan?.priority ? `P${item.plan.priority}` : "优先级未设";
    case "due": return !item ? "截止未读回" : item.plan?.dueAt ? `截止 ${taskTimestamp(item.plan.dueAt)}` : "截止未设";
    case "progress": return item?.latestProgress ? `进展 ${taskTimestamp(item.latestProgress.changedAt)}` : item ? "进展未记录" : "进展未读回";
    case "created": { const created = item?.timing?.createdAt ?? item?.dates.createdAt; return created ? `创建 ${taskTimestamp(created)}` : "创建时间未读回"; }
    case "phase": return !open ? "" : item ? `阶段 ${phaseStatus[item.phase].label}` : "阶段未读回";
  }
}

/** The state word, then what the chosen sort orders by, as one plain line (the rail's rows draw the state as a glyph and a chip instead). */
export function rowMeta(task: Task, sort: TaskSort, projection: LeaderWorkTask | undefined): string {
  return [taskStateStatus[task.state].label, sortKeyText(task, sort, projection)].filter(Boolean).join(" · ");
}

/** The reason the service writes for a schedule's task, which has no milestone by design (the same sentence TaskNow turns into 日程例行). */
const serviceRoutine = "不属于阶段（日程例行）";

/** Where an open task stands against the milestones, for the label on its row (rail) and in its cell (table). */
export type MilestoneLabel =
  | { kind: "stage"; name: string; due: { text: string; title: string } | null }
  | { kind: "reader" | "outside"; text: string };

/**
 * The milestone an open task belongs to with its due date as `MM-DD` (the full date is the title; null when the milestone has none), or, for a task
 * declared outside every milestone, that it is (例行，不属于里程碑 for a schedule's task). Null for a closed task, for a task whose ownership is not
 * recorded, for a task without a current projection and for a service that does not send ownership: nothing is guessed.
 * `dueOf` is the milestone projection's due date for a stage id (undefined where that projection does not list it: the row's own date is used).
 */
export function milestoneLabel(task: Pick<Task, "state">, item: LeaderWorkTask | undefined, dueOf: (stageId: string) => string | null | undefined): MilestoneLabel | null {
  if (!item || (task.state !== "todo" && task.state !== "in_progress")) return null;
  const ownership = item.stageOwnership;
  if (ownership?.state === "stage" && item.stage) {
    const read = dueOf(item.stage.stageId);
    const due = read === undefined ? item.stage.dueOn : read;
    return { kind: "stage", name: milestoneName(item.stage, item.stage.deliverable), due: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? { text: due.slice(5), title: due } : null };
  }
  if (ownership?.state === "none") return { kind: "outside", text: ownership.reason?.trim() === serviceRoutine ? "例行，不属于里程碑" : "不属于里程碑" };
  return null;
}

/** The one mark on a row's second line in the rail: a state that waits for the reader, else the milestone's due date, else (in words) that it is outside every milestone. */
export type RowMark =
  | { kind: "attention"; text: string }
  | { kind: "due"; text: string; title: string; name: string }
  | { kind: "reader" | "outside"; text: string };

/**
 * What a rail row says first. Only open work with a current projection says anything: a state that waits for the reader (the next responsible party is
 * this actor: 等你验收, 等你关闭, else 等你处理), else the due date of its milestone when that has one, else that it is outside every milestone. A milestone
 * without a due date says nothing here (its name is in the task's page and the table).
 */
export function rowMark(task: Pick<Task, "state">, item: LeaderWorkTask | undefined, actorId: string, dueOf: (stageId: string) => string | null | undefined, canRespond = false): RowMark | null {
  if (!item || (task.state !== "todo" && task.state !== "in_progress")) return null;
  const next = readerNextText(item.reader, actorId, canRespond);
  if (next) return { kind: canRespond && (item.reader?.kind === "opinion" || item.reader?.kind === "acceptance") && item.reader.consumer === actorId ? "attention" : "reader", text: next };
  const { responsible } = item;
  if ((responsible.kind === "user" || responsible.kind === "consumer") && !!responsible.id && responsible.id === actorId)
    return { kind: "attention", text: item.phase === "awaiting_acceptance" ? "等你验收" : item.phase === "awaiting_close" ? "等你关闭" : "等你处理" };
  const label = milestoneLabel(task, item, dueOf);
  if (label?.kind === "outside") return label;
  return label?.kind === "stage" && label.due ? { kind: "due", text: label.due.text, title: label.due.title, name: label.name } : null;
}

/** Whether a sort orders by projection facts (all of them except the default). */
export function sortUsesProjection(sort: TaskSort): boolean {
  return sort !== "default";
}
