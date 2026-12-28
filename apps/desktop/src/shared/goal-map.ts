/** What 目标与任务 is drawn from (`GET …/goal-map`, docs/architecture/goal-map.md): the types are the service's; the names and the counting are the client's. */
import type { GoalMap as Served, GoalMapGoal, GoalMapTask as ServedTask, TaskPlace } from "@evoloop/contracts/goal-map";
import type { StandsAt, Waits } from "./steps";

export type { GoalMapGoal, GoalMapStage, GoalMeasure, TaskPlace } from "@evoloop/contracts/goal-map";
/**
 * `stopped`: of what nobody is making (`again`), what is said of the one who stands still in it. Put there by `withStands` (steps.ts), which names the lead in `waitingOn` too.
 * `back`: it was sent back and not handed over again, as its row in the list of open work has it. Put there by `withBack`.
 * `stale`: three days at its step with nobody at it. Put there by `withPiles` (piles.ts).
 */
export type GoalMapTask = ServedTask & { stopped?: string; back?: true; stale?: true };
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
/** The piles the pages sort the Tasks into: the places, and among them those left alone, taken out of 等别人, 返工 and 在做. */
export type Pile = TaskPlace | "stale";
export const pilesInOrder = ["waiting_you", "waiting_other", "rework", "doing", "stale", "not_started", "handed_over", "used", "cancelled"] as const satisfies readonly Pile[];
export const pileNames: Record<Pile, string> = { ...placeNames, stale: "放着没动" };
export const pileOf = (task: Pick<GoalMapTask, "place" | "stale">): Pile => task.stale ? "stale" : task.place;
const open: ReadonlySet<TaskPlace> = new Set(openPlaces);
/** How many Tasks are not finished. Null: not all of them were read, so there is no number. */
export const openCount = (map: GoalMap): number | null => map.truncated ? null : map.tasks.filter(task => open.has(task.place)).length;
/** The first line there is, without the marks of a heading. */
export const goalTitle = (goal: Pick<GoalMapGoal, "outcome">): string => goal.outcome.split("\n").map(line => line.replace(/^\s*#+\s*/, "").trim()).find(Boolean) ?? "";

// ---- The number a goal is watched by ----------------------------------------------------------------------------------------------

/** As a number is read, without the noise of how it is stored. */
export const figure = (value: number): string => new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 }).format(value);
const counted = (value: number, unit: string | null): string => unit ? `${figure(value)} ${unit}` : figure(value);
/** `YYYY-MM-DD` as 12 月 22 日, with the year where it is not this one. */
export function monthDay(day: string, today: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return `${year === Number(today.slice(0, 4)) ? "" : `${year} 年 `}${month} 月 ${date} 日`;
}
/** `set: false`: none is registered yet. */
export type Watched = { set: false } | {
  set: true;
  /** What is wanted, in full, and `short`: without what is watched, for a small card. */
  target: string; short: string;
  /** The number read last; null: none has been read yet. */
  now: { amount: string; unit: string | null; on: string; source: string } | null;
};
/** Null: the service is from before a number could be registered, so nothing is said of one, not even that none is. */
export function watched(map: Pick<GoalMap, "measures" | "today">, goal: Pick<GoalMapGoal, "measure">): Watched | null {
  if (!map.measures) return null;
  const held = goal.measure;
  if (!held) return { set: false };
  const wanted = counted(held.target, held.unit), lower = held.better === "lower", last = held.readings.at(-1);
  return {
    set: true,
    target: `${held.what}${lower ? "不超过" : ""} ${wanted}${held.dueOn ? `，${monthDay(held.dueOn, map.today)}前` : ""}`,
    short: `要到${lower ? "不超过" : ""} ${wanted}`,
    now: last ? { amount: figure(last.value), unit: held.unit, on: monthDay(last.readOn, map.today), source: last.source } : null,
  };
}
/** The one line a small card of the canvas has for it. */
export const watchedLine = (of: Watched): string => !of.set ? "还没定看哪个数"
  : `${of.now ? `现在 ${of.now.unit ? `${of.now.amount} ${of.now.unit}` : of.now.amount}` : "还没读过"}，${of.short}`;
