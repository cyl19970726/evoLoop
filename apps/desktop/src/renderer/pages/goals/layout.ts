/** Where everything on the canvas of 目标与任务 stands, in its own pixels (canvas boards Goals and GoalZoom). Only arithmetic: what is drawn there is in the page. */
import { goalTitle, pileOf, pilesInOrder, type GoalMap, type GoalMapGoal, type GoalMapStage, type GoalMapTask, type Pile } from "../../../shared/goal-map";

export interface Box { x: number; y: number; w: number; h: number }
export interface Line { key: string; x1: number; y1: number; x2: number; y2: number; width: number; /** Null: grey, it says nothing about a place. */ place: Pile | null }
/** `onlyOpen`: without those really used, and without the cancelled ones. */
export interface Shown { onlyOpen: boolean }
export const isShown = (task: GoalMapTask, { onlyOpen }: Shown): boolean => !onlyOpen || task.place !== "used" && task.place !== "cancelled";

/** Of all Tasks of a goal, whatever is shown now. */
export interface Numbers { used: number; handedOver: number; /** Without the cancelled ones. */ all: number; at: Record<Pile, number> }
export function numbersOf(tasks: readonly GoalMapTask[]): Numbers {
  const at = Object.fromEntries(pilesInOrder.map(place => [place, 0])) as Record<Pile, number>;
  for (const task of tasks) at[pileOf(task)] += 1;
  return { used: at.used, handedOver: at.handed_over, all: tasks.length - at.cancelled, at };
}

/** The Tasks of each goal in the order of the goals, and last those of none, if there are any. A goal that is not in the map is none. */
export function byGoal(map: GoalMap): Array<{ goal: GoalMapGoal | null; tasks: GoalMapTask[] }> {
  const rows = new Map<string | null, { goal: GoalMapGoal | null; tasks: GoalMapTask[] }>(map.goals.map(goal => [goal.id, { goal, tasks: [] }]));
  const none = { goal: null, tasks: [] as GoalMapTask[] };
  for (const task of map.tasks) (rows.get(task.goalId) ?? none).tasks.push(task);
  return [...rows.values(), ...none.tasks.length ? [none] : []];
}

const standing = (task: GoalMapTask): number => task.since === null ? Infinity : Date.parse(task.since);
/** The longest standing first, those of which it is not known last. Equal ones keep the order of the service. */
export const longestFirst = (tasks: readonly GoalMapTask[]): GoalMapTask[] => [...tasks].sort((a, b) => { const [x, y] = [standing(a), standing(b)]; return x === y ? 0 : x - y; });
/** What needs something done comes before what is over. */
const squareOrder: readonly Pile[] = ["rework", "waiting_you", "stale", "waiting_other", "doing", "not_started", "handed_over", "used", "cancelled"];
const inOrder = (tasks: readonly GoalMapTask[]): GoalMapTask[] => longestFirst(tasks).sort((a, b) => squareOrder.indexOf(pileOf(a)) - squareOrder.indexOf(pileOf(b)));

/** An S from one point to another, for the `d` of a path. */
export const curve = ({ x1, y1, x2, y2 }: Pick<Line, "x1" | "y1" | "x2" | "y2">): string => { const middle = (x1 + x2) / 2; return `M${x1} ${y1}C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`; };
const around = (boxes: readonly Box[], room: number): Box => {
  const x = Math.min(...boxes.map(box => box.x)) - room, y = Math.min(...boxes.map(box => box.y)) - room;
  return { x, y, w: Math.max(...boxes.map(box => box.x + box.w)) + room - x, h: Math.max(...boxes.map(box => box.y + box.h)) + room - y };
};

// ---- The whole --------------------------------------------------------------------------------------------------------------------

export const square = 17, squareGap = 6, listRow = 24;
/**
 * How wide each column stands and how far from the next: as the board has them at their narrowest, and as close as they can be drawn for a window that
 * cannot hold those at `leastWhole`, the smallest the app's window among them. `tasks`: without what a wider window adds.
 */
interface Columns { side: number; goal: number; before: number; tasks: number; after: number; place: number }
const board: Columns = { side: 20, goal: 268, before: 42, tasks: 296, after: 70, place: 270 };
const closest: Columns = { side: 12, goal: 176, before: 22, tasks: 164, after: 30, place: 204 };
const across = ({ side, goal, before, tasks, after, place }: Columns): number => side + goal + before + tasks + after + place + side;
/** A goal's card with its title on one line, and what a second line adds. The window's height is what limits how large the whole is drawn: nothing here is higher than it has to be. */
const top = 56, rowGap = 10, leastRow = 88, secondLine = 21, titleFits = 15.5;
/** Above the squares: the line with the count, and the space under it. */
const aboveSquares = 28, headOfPlace = 42, mostListed = 6, leastListed = 3, widest = 10;
/** In Chinese characters; a Latin letter is about half of one. */
const longTitle = (goal: GoalMapGoal | null, width: number): boolean =>
  !!goal && [...goalTitle(goal)].reduce((sum, letter) => sum + (letter.charCodeAt(0) < 0x2000 ? .55 : 1), 0) > titleFits - (board.goal - width) / 15;

export interface GoalRow { goal: GoalMapGoal | null; card: Box; tasksBox: Box; squares: Array<{ task: GoalMapTask; x: number; y: number }>; /** How many squares there are. */ shown: number; numbers: Numbers }
export interface PlaceCard {
  place: Pile; box: Box; count: number;
  /** Listed by name, the longest standing first. Of those handed over only the ones that wait for the reader. */
  rows: GoalMapTask[];
  /** How many more there are than the names. 0 where names are not listed at all. */
  left: number;
}
export interface Overview {
  rows: GoalRow[]; places: PlaceCard[]; frame: Box; bounds: Box; shown: number;
  /** From a goal to its Tasks. */
  stems: Line[];
  /** From the Tasks of a goal to a place. */
  lines: Line[];
  heads: { goals: Box; tasks: Box; places: Box };
}

/** What of the whole does not depend on its width: who comes where, and how many there are. */
function sorted(map: GoalMap, show: Shown) {
  const shown = map.tasks.filter(task => isShown(task, show));
  return {
    shown: shown.length,
    rows: byGoal(map).map(({ goal, tasks }) => { const seen = inOrder(tasks.filter(task => isShown(task, show))); return { goal, seen, numbers: numbersOf(tasks), counts: numbersOf(seen).at,
      /** A line more where the number the goal is watched by is said. */
      watched: !!(map.measures && goal) }; }),
    // 放着没动 has a card only while something is in it: it is no step on the way, and the window has no room to spare.
    places: pilesInOrder.filter(place => place !== "cancelled" && !(show.onlyOpen && place === "used") && !(place === "stale" && !shown.some(task => task.stale))).map(place => {
      const here = shown.filter(task => pileOf(task) === place);
      return { place, count: here.length, named: place === "not_started" || place === "used" ? [] : longestFirst(place === "handed_over" ? here.filter(task => task.forYou) : here) };
    }),
  };
}
/** `extra`: this much wider than the board, for a window that is wider than it is; the rows of squares get longer. */
export const overview = (map: GoalMap, show: Shown, extra = 0): Overview => drawnFrom(sorted(map, show), extra);
function drawnFrom({ rows: goals, places: standing, shown }: ReturnType<typeof sorted>, extra: number, columns: Columns = board): Overview {
  const cards = { x: columns.side, w: columns.goal }, frameAt = { x: columns.side + columns.goal + columns.before, w: columns.tasks + extra };
  const tasksAt = { x: frameAt.x + 10, w: frameAt.w - 20 }, placesAt = { x: frameAt.x + frameAt.w + columns.after, w: columns.place };
  const inRow = Math.floor((tasksAt.w - 28 + squareGap) / (square + squareGap));
  let y = top;
  const rows = goals.map(({ goal, seen, numbers, watched }): GoalRow => {
    const lines = (longTitle(goal, cards.w) ? 2 : 1) + (watched ? 1 : 0);
    const deep = Math.ceil(seen.length / inRow) * (square + squareGap) - (seen.length ? squareGap : 0);
    const h = Math.max(leastRow + (lines - 1) * secondLine, aboveSquares + deep + 26), first = y + (h - aboveSquares - deep) / 2 + aboveSquares;
    const row = { goal, card: { ...cards, y, h }, tasksBox: { ...tasksAt, y, h }, shown: seen.length, numbers,
      squares: seen.map((task, n) => ({ task, x: tasksAt.x + 14 + n % inRow * (square + squareGap), y: first + Math.floor(n / inRow) * (square + squareGap) })) };
    y += h + rowGap;
    return row;
  });
  const frame = { ...frameAt, y: top - 8, h: Math.max(y - rowGap, top + leastRow) - top + 16 };

  const put = (most: number): PlaceCard[] => { let at = top - 8; return standing.map(({ place, count, named }): PlaceCard => {
    // Of those handed over only the ones that wait for the reader are named. Pressing this lists all of the place, so all the others are counted.
    const listed = named.slice(0, most), left = listed.length ? count - listed.length : 0;
    const h = place === "used" ? 62 : headOfPlace + listRow * (listed.length + (left ? 1 : 0)), box = { ...placesAt, y: at, h };
    at += h + 6;
    return { place, box, count, rows: listed, left };
  }); };
  const endOf = (cards: PlaceCard[]) => cards.length ? cards.at(-1)!.box.y + cards.at(-1)!.box.h : top;
  // As many names as the goals beside them leave room for.
  let places = put(mostListed);
  for (let most = mostListed - 1; most >= leastListed && endOf(places) > frame.y + frame.h; most -= 1) places = put(most);

  const stemOf = 9.6 / Math.max(12, ...rows.map(row => row.shown));
  const stems = rows.filter(row => row.shown).map((row): Line => { const middle = row.card.y + row.card.h / 2;
    return { key: `stem:${row.goal?.id ?? ""}`, x1: cards.x + cards.w, y1: middle, x2: frameAt.x, y2: middle, width: Math.max(2, row.shown * stemOf), place: null }; });
  const counts = goals.map(row => row.counts);
  const most = Math.max(widest, ...counts.flatMap(count => places.map(({ place }) => count[place])));
  const reach = new Map(places.map(({ place }) => [place, counts.filter(count => count[place]).length])), arrived = new Map<Pile, number>();
  const lines = rows.flatMap((row, n) => {
    const used = places.filter(({ place }) => counts[n]![place]), middle = row.card.y + row.card.h / 2;
    return used.map(({ place, box }, m): Line => {
      const before = arrived.get(place) ?? 0, step = Math.min(6, (box.h - 30) / Math.max(1, reach.get(place)! - 1));
      arrived.set(place, before + 1);
      return { key: `${row.goal?.id ?? ""}:${place}`, x1: frameAt.x + frameAt.w, y1: middle + (m - (used.length - 1) / 2) * 12, x2: placesAt.x, y2: box.y + 21 + before * step, width: 1.5 + counts[n]![place] * widest / most, place };
    });
  });
  const head = (x: number, w: number): Box => ({ x, y: 22, w, h: 22 });
  return { rows, places, frame, stems, lines, shown, heads: { goals: head(cards.x, cards.w), tasks: head(tasksAt.x, tasksAt.w), places: head(placesAt.x, placesAt.w) },
    bounds: { x: 0, y: 0, w: placesAt.x + placesAt.w + columns.side, h: Math.max(frame.y + frame.h, endOf(places)) + 20 } };
}

const step = square + squareGap, mostExtra = 48 * step, leastExtra = -4 * step;
/** The columns that fit across `width` of the drawing: the board's at their narrowest, and closer only as far as it takes. */
function columnsFor(width: number): Columns {
  const narrowest = { ...board, tasks: board.tasks + leastExtra };
  const part = Math.min(1, Math.max(0, (across(narrowest) - width) / (across(narrowest) - across(closest))));
  const of = (key: keyof Columns) => Math.floor(narrowest[key] + (closest[key] - narrowest[key]) * part);
  return { side: of("side"), goal: of("goal"), before: of("before"), tasks: of("tasks"), after: of("after"), place: of("place") };
}
/** The whole is not drawn smaller than this to begin with: its words could not be read. What does not fit is a scroll away. */
export const leastWhole = .8;
/**
 * The whole for a window of this shape (width by height): as wide as lets it be drawn largest, and wider than that only while it stays as large, so that
 * little space is left at its sides. `width`: of the window; where even the largest would be too small to read, it is made as wide as fits at
 * `leastWhole`, narrower than the board if need be and in the smallest windows with its columns closer together, and goes on below.
 */
export function overviewFor(map: GoalMap, show: Shown, shape: number, width = Infinity): Overview {
  const from = sorted(map, show), drawn = Array.from({ length: mostExtra / (2 * step) + 1 }, (_, n) => drawnFrom(from, n * 2 * step));
  const large = drawn.map(({ bounds }) => Math.min(shape / bounds.w, 1 / bounds.h)), most = Math.max(...large);
  const best = drawn.findLast((_, n) => large[n]! >= most * .985)!;
  if (!Number.isFinite(width) || Math.min(width / best.bounds.w, width / shape / best.bounds.h) >= leastWhole) return best;
  const narrower = [drawnFrom(from, leastExtra), drawnFrom(from, leastExtra / 2), ...drawn];
  return narrower.findLast(({ bounds }) => bounds.w * leastWhole <= width) ?? drawnFrom(from, 0, columnsFor(width / leastWhole));
}

// ---- One goal ---------------------------------------------------------------------------------------------------------------------

const goalAt = { x: 28, w: 262, h: 330 }, stageAt = { x: 334, w: 166, h: 100 }, cardAt = { x: 540, w: 290, h: 84 }, cardGap = 10, groupGap = 40, ghostH = 84;

export interface StageGroup { /** Null: of the goal, but in no stage. */ stage: GoalMapStage | null; card: Box; tasks: Array<{ task: GoalMapTask; box: Box }>; /** Around the cards; null without any. */ area: Box | null; numbers: Numbers }
export interface Ghost { goal: GoalMapGoal | null; box: Box; numbers: Numbers }
export interface Zoomed { goal: GoalMapGoal | null; card: Box; numbers: Numbers; groups: StageGroup[]; curves: Line[]; before: Ghost | null; after: Ghost | null; bounds: Box }

/** Null: there is no such goal any more, or no Task without one. `wide`: it is made at least this much wider than high, as the window is. */
export function zoomed(map: GoalMap, goalId: string | null, show: Shown, wide = 1.4): Zoomed | null {
  const all = byGoal(map), index = all.findIndex(row => (row.goal?.id ?? null) === goalId), here = all[index];
  if (!here) return null;
  const due = (stage: GoalMapStage) => stage.dueOn ?? "9999";
  const stages = here.goal ? map.stages.filter(stage => stage.goalId === goalId).sort((a, b) => due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : 0) : [];
  const known = new Set(stages.map(stage => stage.id)), loose = here.tasks.filter(task => !task.stageId || !known.has(task.stageId));
  const groups = [...stages.map(stage => ({ stage: stage as GoalMapStage | null, tasks: here.tasks.filter(task => task.stageId === stage.id) })), ...loose.length ? [{ stage: null, tasks: loose }] : []]
    .map(group => ({ ...group, seen: inOrder(group.tasks.filter(task => isShown(task, show))) }));

  const longest = Math.max(1, ...groups.map(group => group.seen.length));
  const heightOf = (count: number, columns: number) => Math.max(stageAt.h, Math.ceil(count / columns) * (cardAt.h + cardGap) - cardGap);
  const highWith = (columns: number) => groups.reduce((sum, group) => sum + heightOf(group.seen.length, columns) + groupGap, -groupGap);
  let columns = 1;
  while (columns < longest && cardAt.x + columns * (cardAt.w + cardGap) < wide * highWith(columns)) columns += 1;

  const high = Math.max(goalAt.h, highWith(columns)), card = { ...goalAt, y: (high - goalAt.h) / 2 };
  let y = Math.max(0, (high - highWith(columns)) / 2);
  const placed = groups.map(({ stage, tasks, seen }): StageGroup => {
    const h = heightOf(seen.length, columns), inside = Math.ceil(seen.length / columns) * (cardAt.h + cardGap) - cardGap, first = y + (h - inside) / 2;
    const boxes = seen.map((task, n) => ({ task, box: { x: cardAt.x + n % columns * (cardAt.w + cardGap), y: first + Math.floor(n / columns) * (cardAt.h + cardGap), w: cardAt.w, h: cardAt.h } }));
    const group = { stage, card: { ...stageAt, y: y + (h - stageAt.h) / 2 }, tasks: boxes, area: boxes.length ? around(boxes.map(item => item.box), 0) : null, numbers: numbersOf(tasks) };
    y += h + groupGap;
    return group;
  });
  const middle = (box: Box) => box.y + box.h / 2;
  const curves = placed.flatMap((group): Line[] => { const key = group.stage?.id ?? "", at = middle(group.card);
    return [{ key: `goal:${key}`, x1: goalAt.x + goalAt.w, y1: middle(card), x2: stageAt.x, y2: at, width: 5, place: null },
      ...group.area ? [{ key: `stage:${key}`, x1: stageAt.x + stageAt.w, y1: at, x2: cardAt.x, y2: at, width: 4, place: null }] : []]; });
  const ghost = (row: (typeof all)[number] | undefined, at: number): Ghost | null => row ? { goal: row.goal, box: { x: goalAt.x, y: at, w: goalAt.w, h: ghostH }, numbers: numbersOf(row.tasks) } : null;
  const before = ghost(all[index - 1], Math.min(0, card.y - groupGap - ghostH)), after = ghost(all[index + 1], Math.max(high - ghostH, card.y + card.h + groupGap));
  return { goal: here.goal, card, numbers: numbersOf(here.tasks), groups: placed, curves, before, after,
    bounds: around([card, ...before ? [before.box] : [], ...after ? [after.box] : [], ...placed.flatMap(group => [group.card, ...group.area ? [group.area] : []])], 28) };
}
