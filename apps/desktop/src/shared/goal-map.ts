/** The goals, their stages and every Task of a project, and where each Task stands: what 目标与任务 is drawn from (`GET …/goal-map`). */
import type { StageStatus } from "@evoloop/contracts/stage-projection";

// The types of the answer. They go to @evoloop/contracts/goal-map with the service's side of it; this file then only passes them on.
/** Where a Task stands. It stands in one place only, and the service says which: a page does not work it out again. */
export type TaskPlace = "waiting_you" | "waiting_other" | "rework" | "doing" | "not_started" | "handed_over" | "used" | "cancelled";
export interface GoalMapTask {
  id: string; title: string;
  /** Through its stage; null: it belongs to no goal. */
  goalId: string | null;
  stageId: string | null;
  place: TaskPlace;
  /** Since when it stands there; null: not known, and then no time is written. */
  since: string | null;
  /** The name of who it waits for. */
  waitingOn: string | null;
  /** The Task it waits for. */
  waitingTaskId: string | null;
  /** The id of a role. */
  owner: string | null;
  /** It waits for the person signed in here. */
  forYou: boolean;
}
export interface GoalMapStage { id: string; goalId: string; name: string; dueOn: string | null; status: StageStatus; statusLabel: string }
export interface GoalMapGoal { id: string; outcome: string; /** The number of the business the goal looks at. There is no place to register one yet. */ measure: null }
export interface GoalMap { asOf: string; goals: GoalMapGoal[]; stages: GoalMapStage[]; tasks: GoalMapTask[]; /** There are more Tasks than these: no number counted here is a total. */ truncated: boolean }

/** The places a Task is still on its way in, in the order they are listed; then those where the work is over. */
export const openPlaces = ["waiting_you", "waiting_other", "rework", "doing", "not_started"] as const satisfies readonly TaskPlace[];
export const placesInOrder = [...openPlaces, "handed_over", "used", "cancelled"] as const satisfies readonly TaskPlace[];
export const placeNames: Record<TaskPlace, string> = {
  waiting_you: "等你验收", waiting_other: "等别人", rework: "返工", doing: "在做", not_started: "没开始", handed_over: "交了，还没真用", used: "真用过", cancelled: "取消",
};
const open: ReadonlySet<TaskPlace> = new Set(openPlaces);
/** How many Tasks are not finished. Null: not all of them were read, so there is no number. */
export const openCount = (map: GoalMap): number | null => map.truncated ? null : map.tasks.filter(task => open.has(task.place)).length;
