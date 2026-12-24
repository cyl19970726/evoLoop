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
  /** The Task is closed: in `handed_over` it tells those somebody is still to use from those closed without a record of use. */
  closed: boolean;
  /** Handed over, open, and somebody is to use it: by when. */
  useDueAt: string | null;
  /** The Session that does it now. */
  sessionId: string | null;
  /** The address of the pull request the current Delivery names. Whether it was merged is not said here. */
  pullRequest: string | null;
}
export interface GoalMapStage { id: string; goalId: string; name: string; dueOn: string | null; status: StageStatus; statusLabel: string;
  /** Where the goal stands now: at most one stage of it. */
  current: boolean;
  /** It is due, and the one signed in here may look back at it. */
  reviewForYou: boolean }
export interface GoalMapGoal { id: string; /** The whole text; its first line is the title. */ outcome: string; /** The number of the business the goal looks at. There is no place to register one yet. */ measure: null }
export interface GoalMap { asOf: string; /** The day it is in `timeZone`, YYYY-MM-DD. */ today: string; timeZone: string; goals: GoalMapGoal[]; stages: GoalMapStage[]; tasks: GoalMapTask[]; /** There are more Tasks than these: no number counted here is a total. */ truncated: boolean }

/** The places a Task is still on its way in, in the order they are listed; then those where the work is over. */
export const openPlaces = ["waiting_you", "waiting_other", "rework", "doing", "not_started"] as const satisfies readonly TaskPlace[];
export const placesInOrder = [...openPlaces, "handed_over", "used", "cancelled"] as const satisfies readonly TaskPlace[];
export const placeNames: Record<TaskPlace, string> = {
  waiting_you: "等你验收", waiting_other: "等别人", rework: "返工", doing: "在做", not_started: "没开始", handed_over: "交了，还没真用", used: "真用过", cancelled: "取消",
};
const open: ReadonlySet<TaskPlace> = new Set(openPlaces);
/** How many Tasks are not finished. Null: not all of them were read, so there is no number. */
export const openCount = (map: GoalMap): number | null => map.truncated ? null : map.tasks.filter(task => open.has(task.place)).length;
/** The first line there is, without the marks of a heading. */
export const goalTitle = (goal: Pick<GoalMapGoal, "outcome">): string => goal.outcome.split("\n").map(line => line.replace(/^\s*#+\s*/, "").trim()).find(Boolean) ?? "";
