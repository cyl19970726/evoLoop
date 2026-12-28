/** 走到哪 (canvas board GoalDone): what is said of each station and of each goal, and where everything stands. Only arithmetic: what is drawn is in Road. */
import type { GoalMap, GoalMapGoal, GoalMapStage } from "../../../shared/goal-map";
import { leastWhole, type Box } from "./layout";

export type StationState = "achieved" | "partial" | "counting" | "missed" | "other";
export interface Station { stage: GoalMapStage; state: StationState; words: string }
export interface Road {
  goal: GoalMapGoal; stations: Station[];
  /** Only 达成 counts. */
  achieved: number;
  /** Days over the day it was to be there; null: not over. */
  late: number | null;
  /** The number read last is what was wanted. */
  reached: boolean;
}

/** Over, by its day or by its Tasks, and not looked back on yet: the lead counts it. It is not the person's to do, whoever reads the page. */
function counting(map: Pick<GoalMap, "tasks" | "truncated">, stage: GoalMapStage): boolean {
  if (stage.status === "overdue_awaiting_review") return true;
  // What follows goes by the Tasks, and where not all were read one still open may be among the others.
  if (map.truncated) return false;
  if (stage.reviewForYou) return true;
  if (stage.status !== "in_progress") return false;
  const its = map.tasks.filter(task => task.stageId === stage.id && task.place !== "cancelled");
  return its.length > 0 && its.every(task => task.closed);
}
/** One station has one saying, everywhere it is drawn. */
export function stationOf(map: Pick<GoalMap, "tasks" | "truncated">, stage: GoalMapStage): Station {
  if (stage.status === "achieved") return { stage, state: "achieved", words: "达成" };
  if (stage.status === "partially_achieved") return { stage, state: "partial", words: "部分达成" };
  if (counting(map, stage)) return { stage, state: "counting", words: "统筹在数" };
  if (map.truncated && stage.status === "accepted_no_tasks") return { stage, state: "other", words: "任务没读全" };
  return { stage, state: stage.status === "not_achieved" ? "missed" : "other", words: stage.statusLabel };
}

const dayMs = 86_400_000, due = (stage: GoalMapStage) => stage.dueOn ?? "9999";
export function roadsOf(map: GoalMap): Road[] {
  return map.goals.map(goal => {
    const stations = map.stages.filter(stage => stage.goalId === goal.id).sort((a, b) => due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : 0).map(stage => stationOf(map, stage));
    const held = goal.measure, last = held?.readings.at(-1);
    const reached = !!held && !!last && (held.better === "higher" ? last.value >= held.target : last.value <= held.target);
    // The day the goal names; else the latest one of the stations not finished.
    const by = held?.dueOn ?? stations.filter(item => item.state !== "achieved").map(item => item.stage.dueOn).filter((day): day is string => !!day).sort().at(-1);
    const days = !reached && by ? Math.round((Date.parse(map.today) - Date.parse(by)) / dayMs) : 0;
    return { goal, stations, achieved: stations.filter(item => item.state === "achieved").length, late: days > 0 ? days : null, reached };
  });
}
export function roadSummary({ stations, achieved, late }: Road): { words: string; late: boolean } {
  const all = stations.length;
  const words = !all ? "还没有站" : achieved === all ? `${all} 站都走完了` : !achieved ? `${all} 站，一站都没走完`
    : late ? `走完 ${achieved} 站，还有 ${all - achieved} 站` : `${all} 站，走完 ${achieved} 站`;
  return { words: late ? `${words}；过期 ${late} 天` : words, late: !!late };
}
/** How many of the stations that are drawn are in each of the states the head of the page names. */
export function stateCounts(roads: readonly Road[]): { achieved: number; partial: number; counting: number } {
  const counts = { achieved: 0, partial: 0, counting: 0 };
  for (const { stations, reached } of roads) if (!reached) for (const { state } of stations) if (state === "achieved" || state === "partial" || state === "counting") counts[state] += 1;
  return counts;
}

// ---- Where everything stands ------------------------------------------------------------------------------------------------------

const margin = 20, goalCard = { w: 236, h: 332 }, rowGap = 28;
/** Under the top of a row: the line, the cards of its stations, and how those are sized. */
export const lineAt = 78, stationAt = { y: 112, h: 204 };
/** A card is not narrower: seven stations stand on the board's line. */
const least = 114, most = 220, between = 10;
/** The line begins this much before the first card and ends this much after the last one there is room for. */
const before = 5, after = 35, leastLine = 902, boardLine = 34;
/** Under the lines, those at their end: the room of the title before them, and of the longest name. */
const endedTitle = 150, endedName = 220;

export interface RoadRow {
  road: Road;
  /** The goal's own card. */
  card: Box;
  line: Box;
  /** How much of the line is walked, from its left. */
  done: number;
  /** Where 现在在这 stands; null: the service names no station. */
  marker: number | null;
  stations: Array<{ station: Station; /** The middle of its dot on the line. */ node: number; card: Box }>;
}
export interface RoadDrawing {
  rows: RoadRow[];
  /** Those at their end: listed, not drawn as roads. */
  reached: Road[];
  strip: Box; bounds: Box;
  /** Each goal's card stands before its line. */
  stacked: boolean;
}

/** `width`: of the window the canvas has. Where the drawing could not be read in it, each goal's card stands before its line, not after it. */
export function roadLayout(map: GoalMap, width: number): RoadDrawing {
  const roads = roadsOf(map), going = roads.filter(road => !road.reached);
  const longest = Math.max(1, ...going.map(road => road.stations.length)), needed = longest * (least + between) - between + before + after;
  const stacked = width < (boardLine + leastLine + goalCard.w + margin) * leastWhole;
  const lineX = stacked ? margin + goalCard.w + 14 : boardLine;
  const long = Math.max(needed, stacked ? Math.min(leastLine, width / leastWhole - lineX - margin) : leastLine);
  const cardX = stacked ? margin : lineX + long, right = stacked ? lineX + long + margin : cardX + goalCard.w + margin;
  const rows = going.map((road, n): RoadRow => {
    const y = margin + n * (goalCard.h + rowGap), count = road.stations.length;
    const wide = count ? Math.min(most, (long - before - after - between * (count - 1)) / count) : 0;
    const stations = road.stations.map((station, at) => {
      const x = lineX + before + at * (wide + between);
      return { station, node: x + wide / 2, card: { x, y: y + stationAt.y, w: wide, h: stationAt.h } };
    });
    const here = road.stations.findIndex(item => item.stage.current), unfinished = road.stations.findIndex(item => item.state !== "achieved");
    const marker = here < 0 ? null : stations[here]!.card.x - between / 2;
    // With no station named: walked as far as they are finished one after another.
    const last = unfinished < 0 ? count : unfinished;
    const done = marker !== null ? marker - lineX : !count || !last ? 0 : last === count ? long : stations[last - 1]!.card.x + wide - lineX;
    return { road, card: { x: cardX, y, w: goalCard.w, h: goalCard.h }, line: { x: lineX, y: y + lineAt, w: long, h: 8 }, done, marker, stations };
  });
  const ended = roads.filter(road => road.reached), wideStrip = right - 2 * margin;
  const lines = Math.max(1, Math.ceil(ended.length / Math.max(1, Math.floor((wideStrip - endedTitle) / (endedName + 14)))));
  const strip = { x: margin, y: margin + going.length * (goalCard.h + rowGap), w: wideStrip, h: 46 + (lines - 1) * 26 };
  return { rows, stacked, reached: ended, strip, bounds: { x: 0, y: 0, w: right, h: strip.y + strip.h + margin } };
}
