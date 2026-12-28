/**
 * Which pile a Task stands in (canvas board 124). 今天, the canvas and the list of 目标与任务 take it from here, and nowhere else is it worked out.
 */
import type { GoalMap, GoalMapTask, TaskPlace } from "./goal-map";
import type { StandsAt } from "./steps";

/** So long at its step with nobody at it, and it is 放着没动. */
export const staleAfter = 3 * 24 * 60 * 60_000;
const movable: ReadonlySet<TaskPlace> = new Set(["waiting_other", "rework", "doing"]);
/** What waits for the person goes by when it was asked, and what is over by when it was: neither is dated anew. */
const keepsItsDate: ReadonlySet<TaskPlace> = new Set(["waiting_you", "used", "cancelled"]);

/**
 * The map with each open Task dated by its row in the list of open work (`at.since`), and those left alone marked. `later`: the Tasks for which it was
 * written when they are looked at again. A Task of which it is not told since when, or whether somebody is at it, stays where it is.
 */
export function withPiles(map: GoalMap, rows: ReadonlyArray<{ id: string; at?: Pick<StandsAt, "since" | "dueAt"> }>, later: ReadonlyMap<string, string>, now: number): GoalMap {
  const told = new Map(rows.flatMap(({ id, at }) => at ? [[id, at] as const] : []));
  const ahead = (at: string | undefined): boolean => !!at && Date.parse(at) > now;
  let changed = false;
  const tasks = map.tasks.map((task): GoalMapTask => {
    const at = told.get(task.id);
    if (!at || keepsItsDate.has(task.place)) return task;
    const stale = movable.has(task.place) && task.working === false && !!at.since && now - Date.parse(at.since) >= staleAfter && !ahead(at.dueAt) && !ahead(later.get(task.id));
    if (!stale && at.since === task.since) return task;
    changed = true;
    return { ...task, since: at.since, ...stale && { stale: true as const } };
  });
  return changed ? { ...map, tasks } : map;
}
