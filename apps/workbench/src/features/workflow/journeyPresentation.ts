// 目标与里程碑 (docs/frontend/pages/journey.md) in the page's own words: stage states, what a stage needs next, review
// choices, and which tasks belong to which stage. Pure, so the page and its tests agree. Task rows come from the work
// index, which names each task's stage from its latest proposal (the same fact the old page read task by task).
import type { Goal, Stage, StageReview } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { Tone, Waypoint } from "@evoloop/ui";
import { phaseOrder, phaseStatus, type StatusPresentation } from "../../shared/taskStatus";
import { dueCell, type JourneyMilestone, type ProgressGroup } from "../stages";

export const stageStatus: Record<Stage["state"], StatusPresentation> = {
  proposed: { tone: "waiting", label: "待接受" },
  active: { tone: "progress", label: "推进中" },
  reviewed: { tone: "done", label: "已回看" },
};

export { nextChoiceLabel } from "../stages";

/** Goal has no deadline field. A valid date stated at the start of its outcome gives the deadline. */
export function goalDeadlineDate(outcome: string): string | undefined {
  const date = /^(?:到|截至)\s*(\d{4}-\d{2}-\d{2})(?=[\s，、。])/u.exec(outcome)?.[1];
  if (!date) return undefined;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? date : undefined;
}

type StageTask = Pick<LeaderWorkTask, "phase" | "taskState">;
const isOpen = (task: Pick<LeaderWorkTask, "taskState">) => task.taskState === "todo" || task.taskState === "in_progress";

/**
 * What the stage needs next. `tasks` is null while the stage's tasks are unread; `complete` is false when the work index
 * was only partly read, so "no tasks yet" is never concluded from a partial read.
 */
export function stageNextStep(stage: Pick<Stage, "state">, tasks: readonly StageTask[] | null, complete = true): string {
  if (stage.state === "proposed") return "先判断是否接受这个里程碑，接受后再建立所属任务。";
  if (stage.state === "reviewed") return "里程碑已回看：阅读最新回看和后续选择；有新证据时追加纠正。";
  if (tasks === null || !tasks.length && !complete) return "所属任务尚未读全，暂不能判断下一步。";
  if (!tasks.length) return "明确交付与学习问题后，建立首项所属任务。";
  const open = tasks.filter(isOpen);
  const has = (...phases: LeaderWorkTask["phase"][]) => open.some(task => phases.includes(task.phase));
  if (has("unknown")) return "有任务上次执行的结果未知：先核对，不要重复派发。";
  if (has("awaiting_acceptance")) return "核对交付与实际使用，按验收条件决定能否关闭。";
  if (has("awaiting_prerequisite", "awaiting_release", "awaiting_close")) return "验收者已有结论：只差关闭、发布或前置任务，核对各任务所列的等待对象。";
  if (has("rework", "blocked")) return "先处理待返工或受阻的任务，再推进其他工作。";
  if (has("running", "awaiting_delivery")) return "继续执行，并登记可核对的交付。";
  if (open.length) return "核对任务正文与来源，安排承接后开始。";
  if (!complete) return "已读的所属任务都已结束，但任务没有读全，暂不能判断里程碑能否回看。";
  return "所属任务都已结束：核对交付与使用结果，再记录里程碑回看。";
}

/** Open work first, in the order that needs a decision first; then closed, then cancelled. */
export function orderStageTasks<T extends Pick<LeaderWorkTask, "phase" | "taskState" | "dates">>(tasks: readonly T[]): T[] {
  const rank = (task: T) => isOpen(task) ? Math.max(0, phaseOrder.indexOf(task.phase)) : task.taskState === "done" ? 100 : 101;
  return [...tasks].sort((a, b) => rank(a) - rank(b) || Date.parse(b.dates.businessChangedAt) - Date.parse(a.dates.businessChangedAt));
}

export interface StageGroups<T> {
  byStage: Map<string, T[]>;
  /** Tasks with no stage, or a stage that is not among the stages read. */
  outside: T[];
}

/** Each read task under its stage. A task naming a stage that was not read counts as outside, never as that stage's. */
export function groupByStage<T extends Pick<LeaderWorkTask, "stage">>(tasks: readonly T[], stages: readonly Pick<Stage, "id">[]): StageGroups<T> {
  const known = new Set(stages.map(stage => stage.id));
  const byStage = new Map<string, T[]>();
  const outside: T[] = [];
  for (const task of tasks) {
    const id = task.stage?.stageId;
    if (id && known.has(id)) byStage.set(id, [...byStage.get(id) ?? [], task]);
    else outside.push(task);
  }
  return { byStage, outside };
}

/** "运行中 1 · 待验收 2 · 已关闭 3": the phases of a stage's tasks, in the order of the status table. */
export function phaseCounts(tasks: readonly StageTask[], label: (phase: LeaderWorkTask["phase"]) => string): string {
  const counts = new Map<LeaderWorkTask["phase"], number>();
  for (const task of tasks) counts.set(task.phase, (counts.get(task.phase) ?? 0) + 1);
  const order: LeaderWorkTask["phase"][] = [...phaseOrder, "closed", "cancelled"];
  return order.filter(phase => counts.has(phase)).map(phase => `${label(phase)} ${counts.get(phase)}`).join(" · ");
}

/** Reviews oldest first, as the service records them; the last one is the current judgement. */
export function orderReviews(reviews: readonly StageReview[]): StageReview[] {
  return [...reviews].sort((a, b) => a.stageVersion - b.stageVersion || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** How one review stands: the latest is current only on a fresh read; earlier ones were replaced by later reviews. */
export function reviewStanding(review: Pick<StageReview, "id">, latestId: string | undefined, fresh: boolean): string {
  if (review.id !== latestId) return "已被后续回看替代";
  return fresh ? "当前判断" : "上次读回的判断";
}

/** The default selection: the first stage being worked on, else the first stage, else the first goal. */
export function defaultSelection(goals: readonly Pick<Goal, "id">[], stages: readonly Pick<Stage, "id" | "goalId" | "state">[]):
  { stageId: string } | { goalId: string } | null {
  const stage = stages.find(item => item.state === "active") ?? stages[0];
  if (stage) return { stageId: stage.id };
  return goals[0] ? { goalId: goals[0].id } : null;
}

/** Goals and their stages for the rail; stages whose goal was not read are listed apart. */
export function goalTree<G extends Pick<Goal, "id">, S extends Pick<Stage, "goalId">>(goals: readonly G[], stages: readonly S[]):
  { items: { goal: G; stages: S[] }[]; orphans: S[] } {
  const ids = new Set(goals.map(goal => goal.id));
  return {
    items: goals.map(goal => ({ goal, stages: stages.filter(stage => stage.goalId === goal.id) })),
    orphans: stages.filter(stage => !ids.has(stage.goalId)),
  };
}

/**
 * The tag in front of a Task under the chosen milestone: whose hands it is in, in the same words 今天 groups its Tasks by (被打回, 在做, 等验收,
 * 等接手, 没人接), and the colours of those groups; a closed Task says 已关闭 or 已取消. Other open phases keep the task list's own word.
 */
export function stageTaskTag(task: Pick<LeaderWorkTask, "phase" | "taskState" | "sessionLine">): { label: string; tone: Tone } {
  if (task.taskState === "done") return { label: "已关闭", tone: "idle" };
  if (task.taskState === "cancelled") return { label: "已取消", tone: "idle" };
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

/** The Tasks under the chosen milestone: open ones first in the order that needs a decision first, the closed and cancelled ones apart (folded). */
export function splitStageTasks<T extends Pick<LeaderWorkTask, "phase" | "taskState" | "dates">>(tasks: readonly T[]): { open: T[]; closed: T[] } {
  const ordered = orderStageTasks(tasks);
  return { open: ordered.filter(isOpen), closed: ordered.filter(task => !isOpen(task)) };
}

type PathMilestone = Pick<JourneyMilestone, "name" | "group" | "shortStatus" | "allClosed"> & { stage: Pick<JourneyMilestone["stage"], "id" | "dueOn"> };
/** A milestone's colour wherever this page draws its state (the path's node, its tag, its bar): grey reached, amber waiting for a review, blue in work. */
export const milestoneTone: Record<ProgressGroup, Tone> = { achieved: "idle", review: "waiting", working: "running", other: "idle" };
const pathTone = milestoneTone;

/** The milestones of one goal as the path under it: by due date (none last), each node its state's colour, filled when every Task under it is closed. */
export function milestonePath(milestones: readonly PathMilestone[]): { points: Waypoint[]; label: string } {
  const ordered = [...milestones].sort((a, b) => a.stage.dueOn && b.stage.dueOn ? a.stage.dueOn.localeCompare(b.stage.dueOn) : a.stage.dueOn ? -1 : b.stage.dueOn ? 1 : 0);
  const points = ordered.map((row): Waypoint => ({
    label: row.name, note: `${dueCell(row.stage.dueOn).text} · ${row.shortStatus}`, tone: pathTone[row.group], filled: row.allClosed === true,
    description: row.allClosed === null ? "任务数未登记" : row.allClosed ? "名下任务全部关闭" : "名下还有任务没关",
  }));
  const count = (group: ProgressGroup) => milestones.filter(row => row.group === group).length;
  const other = count("other");
  const label = `${milestones.length} 个里程碑按到期日排开，${count("achieved")} 个已达成、${count("review")} 个等你回看、${count("working")} 个在做${other ? `、${other} 个其他状态` : ""}；实心表示名下任务全部关闭`;
  return { points, label };
}

/** 离到期还差什么, as the goal card's groups: the reviews waiting for the reader, and the milestones still being worked on (with any other unfinished one). */
export function goalGaps<T extends Pick<JourneyMilestone, "group">>(milestones: readonly T[]): { review: T[]; working: T[] } {
  return { review: milestones.filter(row => row.group === "review"), working: milestones.filter(row => row.group === "working" || row.group === "other") };
}

/** What a milestone still lacks, as its row says it: past its date first (过期 4 天；…), then the gap. */
export function milestoneGapLine(row: Pick<JourneyMilestone, "group" | "late" | "gap">): string {
  return row.group === "review" && row.late > 0 ? `过期 ${row.late} 天；${row.gap}` : row.gap;
}

/** The check method's first sentence, for the line under the chosen milestone (the whole text opens below it); null when nothing is registered. */
export function checkSummary(text: string | null | undefined, limit = 90): { short: string; cut: boolean } | null {
  const whole = text?.trim();
  if (!whole) return null;
  // A method that says outright what counts (算到了：…) is summed up by that clause; otherwise by its first sentence.
  const counts = /算(?:到了|做成|达成|做到)\s*[:：]\s*([^。；;\n]+)/u.exec(whole)?.[1]?.trim();
  const first = counts || (/^[\s\S]*?[。！!？?\n]/u.exec(whole)?.[0].trim() ?? whole);
  const short = first.length > limit ? `${first.slice(0, limit)}…` : first;
  return { short, cut: short !== whole };
}
