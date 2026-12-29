/** 卡住的: what wants something done, at the right of the canvas. Each says only what the map says, and which Tasks it is about. */
import { goalTitle, pileNames, pileOf, placeNames, type GoalMap, type GoalMapTask, type Pile } from "../../../shared/goal-map";
import { since } from "../today/order";
import { byGoal, longestFirst } from "./layout";
import { counted, placeOf } from "./look";
import { stationOf } from "./stations";

export interface Stuck {
  id: string; title: string; more: string | null;
  /** Whose colour it takes; null: it is about the goals, not about a place. */
  place: Pile | null;
  /** What it lights up on the canvas. */
  taskIds: string[];
  /** It is about this one Task. */
  taskId: string | null;
  /** It is about stages of this goal: pressing it goes there. */
  goalId?: string;
}
const dayMs = 86_400_000, named = 3;

export function stuck(map: GoalMap, now: number): Stuck[] {
  const of = (tasks: readonly GoalMapTask[]) => tasks.map(task => task.id), at = (place: Pile) => longestFirst(map.tasks.filter(task => pileOf(task) === place));
  const count = (tasks: readonly GoalMapTask[]) => counted(tasks.length, map.truncated);
  const yours = at("waiting_you"), handed = at("handed_over"), stale = at("stale"), forYou = handed.filter(task => task.forYou).length, unseen = handed.filter(task => task.closed).length;
  // Sent back, or begun with nobody making it: the ones longest at it by name, the rest as a number. What it is, each says as everywhere.
  const lasting = (id: string, tasks: GoalMapTask[], between: string, what: string): Stuck[] => {
    const over = tasks.filter(task => task.since !== null && now - Date.parse(task.since) > dayMs), rest = over.slice(named);
    return [...over.slice(0, named).map((task): Stuck => ({ id: `${id}:${task.id}`, place: "rework", title: task.title, more: `${placeOf(task)}${between}${since(task.since!, now)}${task.owner ? "" : "，还没有人负责"}`, taskIds: [task.id], taskId: task.id })),
      ...group(id, "rework", rest, `还有${count(rest).startsWith("至") ? "" : " "}${count(rest)}${what}超过一天`, null)];
  };
  const loose = (byGoal(map).find(row => !row.goal)?.tasks ?? []).filter(task => task.place !== "cancelled");
  // One for each goal. Looking back on a stage is not the person's to do: it is said as it stands, in no colour of theirs.
  const reviews = map.goals.flatMap((goal): Stuck[] => {
    const due = map.stages.filter(stage => stage.goalId === goal.id && stationOf(map, stage).state === "counting");
    return due.length ? [{ id: `review:${goal.id}`, place: null, title: `${due.length === 1 ? `阶段「${due[0]!.name}」` : `${due.length} 个阶段`}统筹在数`, more: goalTitle(goal), taskIds: [], taskId: null, goalId: goal.id }] : [];
  });
  const group = (id: string, place: Pile | null, tasks: GoalMapTask[], title: string, more: string | null): Stuck[] => tasks.length ? [{ id, place, title, more, taskIds: of(tasks), taskId: null }] : [];
  return [
    ...group("waiting_you", "waiting_you", yours, `${count(yours)}${placeNames.waiting_you}`, yours[0]?.since ? `最久的等了 ${since(yours[0].since, now)}` : null),
    ...group("handed_over", "handed_over", handed, `${count(handed)}${placeNames.handed_over}`, [forYou && `${counted(forYou, map.truncated)}等你去用`, unseen && `${counted(unseen, map.truncated)}关了，没有真用记录`].filter(Boolean).join("；") || null),
    ...group("stale", "stale", stale, `${count(stale)}${pileNames.stale}`, stale[0]?.since ? `最久 ${since(stale[0].since, now)}` : null),
    ...lasting("rework", at("rework"), " ", placeNames.rework),
    ...lasting("again", at("doing").filter(task => task.again), "，", "没人在做"),
    ...reviews,
    ...group("no_goal", null, loose, `${count(loose)}没归目标`, null),
  ];
}
