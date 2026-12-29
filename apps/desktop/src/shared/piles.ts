/**
 * Which pile a Task stands in (canvas board 124). 今天, the canvas and the list of 目标与任务 take it from here, and nowhere else is it worked out.
 */
import type { GoalMap, GoalMapTask, TaskPlace } from "./goal-map";
import type { OpenWork } from "./resources";
import type { StandsAt } from "./steps";

/** So long at its step with nobody at it, and it is 放着没动. */
export const staleAfter = 3 * 24 * 60 * 60_000;
const movable: ReadonlySet<TaskPlace> = new Set(["waiting_other", "rework", "doing"]);
/** What waits for the person goes by when it was asked, and what is over by when it was: neither is dated anew. */
const keepsItsDate: ReadonlySet<TaskPlace> = new Set(["waiting_you", "used", "cancelled"]);

type Row = { id: string; at?: Pick<StandsAt, "since" | "dueAt" | "waits" | "person">; planned?: OpenWork["tasks"][number]["planned"] };
/** What neither the map nor the list tells: the Tasks a card asks the person about, and those somebody has a Turn on, making or trying them (`atNow`). */
export interface AtThem { asked: ReadonlyMap<string, unknown>; atIt: ReadonlySet<string> }

const ahead = (at: string | undefined, now: number): boolean => !!at && Date.parse(at) > now;

/**
 * The Tasks left alone, unless it is written when they are looked at again: three days at their step, waiting for others, sent back or under way, and
 * nobody is at them. `working` of the map speaks of who makes it and was read when the Task last changed, so a Turn that goes on counts as well; what a
 * person has is theirs to go on with, unless their row says they are still to take it. Where it is not told since when, or who is at it, it stays.
 */
export function quiet(map: GoalMap, rows: readonly Row[], them: AtThem | null, now: number): string[] {
  if (!them) return [];
  const told = new Map(rows.map(row => [row.id, row]));
  return map.tasks.flatMap(task => {
    const row = told.get(task.id), at = row?.at;
    if (!at?.since || !movable.has(task.place) || task.working !== false || now - Date.parse(at.since) < staleAfter) return [];
    const taken = at.person && at.waits !== "take";
    return taken || them.asked.has(task.id) || them.atIt.has(task.id) || ahead(row!.planned?.startAt, now) || ahead(at.dueAt, now) ? [] : [task.id];
  });
}

/**
 * The map with each open Task dated by its row in the list of open work (`at.since`), and those left alone marked. `again`: of those of `quiet` whose
 * record was read, when it is looked at again, null where nothing is written. One that is not in it was not read, and stays where it is.
 */
export function withPiles(map: GoalMap, rows: readonly Row[], them: AtThem | null, again: ReadonlyMap<string, string | null>, now: number): GoalMap {
  const told = new Map(rows.flatMap(({ id, at }) => at ? [[id, at] as const] : []));
  const left = new Set(quiet(map, rows, them, now).filter(id => again.has(id) && !ahead(again.get(id) ?? undefined, now)));
  let changed = false;
  const tasks = map.tasks.map((task): GoalMapTask => {
    const at = told.get(task.id);
    if (!at || keepsItsDate.has(task.place)) return task;
    const stale = left.has(task.id);
    if (!stale && at.since === task.since) return task;
    changed = true;
    return { ...task, since: at.since, ...stale && { stale: true as const } };
  });
  return changed ? { ...map, tasks } : map;
}
