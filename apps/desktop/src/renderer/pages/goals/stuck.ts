/** 卡住的: what wants something done, at the right of the canvas. Each says only what the map says, and which Tasks it is about. */
import { placeNames, type GoalMap, type GoalMapTask, type TaskPlace } from "../../../shared/goal-map";
import { since } from "../today/order";
import { byGoal, longestFirst } from "./layout";
import { counted } from "./look";

export interface Stuck {
  id: string; title: string; more: string | null;
  /** Whose colour it takes; null: it is about the goals, not about a place. */
  place: TaskPlace | null;
  /** What it lights up on the canvas. */
  taskIds: string[];
  /** It is about this one Task. */
  taskId: string | null;
  /** It is about a stage: pressing it goes to the goal the stage is of. */
  goalId?: string;
}
const dayMs = 86_400_000, reworkNamed = 3;

export function stuck(map: GoalMap, now: number): Stuck[] {
  const of = (tasks: readonly GoalMapTask[]) => tasks.map(task => task.id), at = (place: TaskPlace) => longestFirst(map.tasks.filter(task => task.place === place));
  const count = (tasks: readonly GoalMapTask[]) => counted(tasks.length, map.truncated);
  const yours = at("waiting_you"), handed = at("handed_over"), forYou = handed.filter(task => task.forYou).length, unseen = handed.filter(task => task.closed).length;
  const rework = at("rework").filter(task => task.since !== null && now - Date.parse(task.since) > dayMs), rest = rework.slice(reworkNamed);
  const loose = (byGoal(map).find(row => !row.goal)?.tasks ?? []).filter(task => task.place !== "cancelled");
  const group = (id: string, place: TaskPlace | null, tasks: GoalMapTask[], title: string, more: string | null): Stuck[] => tasks.length ? [{ id, place, title, more, taskIds: of(tasks), taskId: null }] : [];
  return [
    ...group("waiting_you", "waiting_you", yours, `${count(yours)}${placeNames.waiting_you}`, yours[0]?.since ? `最久的等了 ${since(yours[0].since, now)}` : null),
    // Done in the web workbench: here it can only be found.
    ...map.stages.filter(stage => stage.reviewForYou && map.goals.some(goal => goal.id === stage.goalId)).map((stage): Stuck => ({ id: `review:${stage.id}`, place: "waiting_you", title: `阶段「${stage.name}」等你回看`, more: "回看要在网页工作台里记", taskIds: [], taskId: null, goalId: stage.goalId })),
    ...group("handed_over", "handed_over", handed, `${count(handed)}${placeNames.handed_over}`, [forYou && `${counted(forYou, map.truncated)}等你去用`, unseen && `${counted(unseen, map.truncated)}关了，没有真用记录`].filter(Boolean).join("；") || null),
    ...rework.slice(0, reworkNamed).map((task): Stuck => ({ id: `rework:${task.id}`, place: "rework", title: task.title, more: `${placeNames.rework} ${since(task.since!, now)}${task.owner ? "" : "，还没有人负责"}`, taskIds: [task.id], taskId: task.id })),
    ...group("rework", "rework", rest, `还有${count(rest).startsWith("至") ? "" : " "}${count(rest)}返工超过一天`, null),
    ...group("no_goal", null, loose, `${count(loose)}没归目标`, null),
  ];
}
