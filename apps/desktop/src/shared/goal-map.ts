/** What 目标与任务 is drawn from (`GET …/goal-map`, docs/architecture/goal-map.md): the types are the service's; the names and the counting are the client's. */
import type { GoalMap as Served, GoalMapGoal, GoalMapTask as ServedTask, TaskPlace } from "@evoloop/contracts/goal-map";
import type { StandsAt, Waits } from "./steps";

export type { GoalMapGoal, GoalMapStage, TaskPlace } from "@evoloop/contracts/goal-map";
/**
 * `stopped`: of what nobody is making (`again`), what is said of the one who stands still in it. Put there by `withStands` (steps.ts), which names the lead in `waitingOn` too.
 * `back`: it was sent back and not handed over again, as its row in the list of open work has it. Put there by `withBack`.
 */
export type GoalMapTask = ServedTask & { stopped?: string; back?: true };
export type GoalMap = Omit<Served, "tasks"> & { tasks: GoalMapTask[] };
/** What is said of a Task in place of 返工: nobody knows how its last Run ended, so it may be at it yet; or it first waits for something. */
const first: ReadonlySet<Waits> = new Set(["unsure", "held", "check", "task"]);
/** Of the open work, those sent back that are still to be made again. Given to a person by hand, it is said whom it waits for. */
export const toRedo = (rows: ReadonlyArray<{ id: string; at?: Pick<StandsAt, "back" | "waits" | "person"> }>): string[] =>
  rows.flatMap(({ id, at }) => at?.back && !first.has(at.waits) && !(at.person && (at.waits === "take" || at.waits === "turn")) ? [id] : []);
/** The map has a Task that was sent back under way while somebody makes it again: which these are (`ids`), the list of open work says (`toRedo`). */
export function withBack(map: GoalMap, ids: readonly string[]): GoalMap {
  const sent = new Set(ids);
  return map.tasks.some(task => sent.has(task.id)) ? { ...map, tasks: map.tasks.map(task => sent.has(task.id) ? { ...task, back: true } : task) } : map;
}

/** The places a Task is still on its way in, in the order they are listed; then those where the work is over. */
export const openPlaces = ["waiting_you", "waiting_other", "rework", "doing", "not_started"] as const satisfies readonly TaskPlace[];
export const placesInOrder = [...openPlaces, "handed_over", "used", "cancelled"] as const satisfies readonly TaskPlace[];
export const placeNames: Record<TaskPlace, string> = {
  waiting_you: "等你", waiting_other: "等别人", rework: "返工", doing: "在做", not_started: "没开始", handed_over: "交了，还没真用", used: "真用过", cancelled: "取消",
};
const open: ReadonlySet<TaskPlace> = new Set(openPlaces);
/** How many Tasks are not finished. Null: not all of them were read, so there is no number. */
export const openCount = (map: GoalMap): number | null => map.truncated ? null : map.tasks.filter(task => open.has(task.place)).length;
/** The first line there is, without the marks of a heading. */
export const goalTitle = (goal: Pick<GoalMapGoal, "outcome">): string => goal.outcome.split("\n").map(line => line.replace(/^\s*#+\s*/, "").trim()).find(Boolean) ?? "";
