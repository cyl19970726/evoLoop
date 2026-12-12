// The tag in front of a Task row and the order of a milestone's Tasks, as 今天、目标与里程碑 and 文档 all draw them. Pure, and here in shared so a
// page in one feature can draw the same row as a page in another without the features importing each other.
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { Tone } from "@evoloop/ui";
import { personalPhaseLabel, phaseOrder, phaseStatus } from "./taskStatus";

const isOpen = (task: Pick<LeaderWorkTask, "taskState">) => task.taskState === "todo" || task.taskState === "in_progress";

/**
 * Whose hands a Task is in, in the same words 今天 groups its Tasks by (被打回, 在做, 等验收, 等接手, 没人接), and the colours of those groups; a closed
 * Task says 已关闭 or 已取消. Other open phases keep the task list's own word.
 */
export function stageTaskTag(task: Pick<LeaderWorkTask, "phase" | "taskState" | "sessionLine" | "personalHandoff">): { label: string; tone: Tone } {
  if (task.taskState === "done") return { label: "已关闭", tone: "idle" };
  if (task.taskState === "cancelled") return { label: "已取消", tone: "idle" };
  const personal = personalPhaseLabel(task);
  if (personal) return { label: personal, tone: task.phase === "blocked" ? "blocked" : "waiting" };
  switch (task.phase) {
    case "rework": return { label: "被打回", tone: "waiting" };
    case "running": case "awaiting_delivery": return { label: "在做", tone: "running" };
    case "awaiting_acceptance": return { label: "等验收", tone: "sky" };
    case "awaiting_assignment": return { label: "等接手", tone: "violet" };
    case "unassigned": return task.sessionLine ? { label: "等接手", tone: "violet" } : { label: "没人接", tone: "idle" };
    case "blocked": return { label: "受阻", tone: "blocked" };
    default: return { label: phaseStatus[task.phase].label, tone: "idle" };
  }
}

/** Open work first, in the order that needs a decision first; then closed, then cancelled. */
export function orderStageTasks<T extends Pick<LeaderWorkTask, "phase" | "taskState" | "dates">>(tasks: readonly T[]): T[] {
  const rank = (task: T) => isOpen(task) ? Math.max(0, phaseOrder.indexOf(task.phase)) : task.taskState === "done" ? 100 : 101;
  return [...tasks].sort((a, b) => rank(a) - rank(b) || Date.parse(b.dates.businessChangedAt) - Date.parse(a.dates.businessChangedAt));
}

/** A milestone's Tasks: open ones first in the order that needs a decision first, the closed and cancelled ones apart (folded). */
export function splitStageTasks<T extends Pick<LeaderWorkTask, "phase" | "taskState" | "dates">>(tasks: readonly T[]): { open: T[]; closed: T[] } {
  const ordered = orderStageTasks(tasks);
  return { open: ordered.filter(isOpen), closed: ordered.filter(task => !isOpen(task)) };
}
