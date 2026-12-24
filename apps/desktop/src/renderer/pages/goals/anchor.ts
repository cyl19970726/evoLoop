/** When things move on the canvas, by new data or because the reader shows less of it, what the reader looks at stays where it is on the screen. */
import { listRow, square, type Box, type Overview, type Zoomed } from "./layout";
import { boxOnScreen, toWorld, type Point, type Room, type Size, type View } from "./view";
import { viewOf, type Place } from "./where";

export interface Anchor { key: string; box: Box }
/** What stays recognisable from one drawing to the next: whole rows and cards, not single squares, which change their place when their Task does. */
export const anchorsOf = (drawn: Overview | Zoomed): Anchor[] => "rows" in drawn
  ? [...drawn.rows.map(row => ({ key: `goal:${row.goal?.id ?? ""}`, box: { ...row.card, w: row.tasksBox.x + row.tasksBox.w - row.card.x } })), ...drawn.places.map(item => ({ key: `place:${item.place}`, box: item.box }))]
  : [{ key: "goal", box: drawn.card }, ...drawn.groups.map(group => ({ key: `stage:${group.stage?.id ?? ""}`, box: group.card })), ...drawn.groups.flatMap(group => group.tasks.map(item => ({ key: anchorOf(item.task.id), box: item.box })))];

export const anchorOf = (taskId: string): string => `task:${taskId}`;
/** Everything that can be pressed, and where: besides the anchors the squares and the names under a place. */
export const spotsOf = (drawn: Overview | Zoomed): Anchor[] => "rows" in drawn
  ? [...anchorsOf(drawn), ...drawn.rows.flatMap(row => row.squares.map(({ task, x, y }) => ({ key: `square:${task.id}`, box: { x, y, w: square, h: square } }))),
    ...drawn.places.flatMap(item => item.rows.map((task, n) => ({ key: `name:${task.id}`, box: { ...item.box, y: item.box.y + listRow * n, h: listRow } })))]
  : anchorsOf(drawn);
/** Something that can be pressed is not where it was, or something else is there. */
export const moved = (before: readonly Anchor[], after: readonly Anchor[]): boolean => before !== after && (before.length !== after.length
  || after.some(({ key, box }, n) => { const was = before[n]!; return was.key !== key || was.box.x !== box.x || was.box.y !== box.y; }));

const away = (box: Box, { x, y }: Point): number => Math.hypot(Math.max(box.x - x, 0, x - box.x - box.w), Math.max(box.y - y, 0, y - box.y - box.h));
/** `at`: the point of the old drawing to hold on to. The nearest thing there that is still in the new one keeps its place; the same view when it did not move. */
export function anchored(view: View, before: readonly Anchor[], after: readonly Anchor[], at: Point): View {
  const now = new Map(after.map(item => [item.key, item.box]));
  let best: Anchor | null = null, least = Infinity;
  for (const item of before) { const far = away(item.box, at); if (far < least && now.has(item.key)) { best = item; least = far; } }
  if (!best) return view;
  const to = now.get(best.key)!, dx = to.x - best.box.x, dy = to.y - best.box.y;
  return dx || dy ? { ...view, x: view.x - dx * view.scale, y: view.y - dy * view.scale } : view;
}

/** Moves no more than it takes to have this box inside the free part of the screen; what is larger than that shows its beginning. */
export function reveal(view: View, box: Box, size: Size, room: Room): View {
  const axis = (at: number, from: number, long: number, least: number, most: number): number => {
    const start = at + from * view.scale, end = start + long * view.scale;
    return start < least || end - start > most - least ? at + least - start : end > most ? at + most - end : at;
  };
  const x = axis(view.x, box.x, box.w, room.left, size.w - room.right), y = axis(view.y, box.y, box.h, room.top, size.h - room.bottom);
  return x === view.x && y === view.y ? view : { ...view, x, y };
}

const middleIn = (view: View, box: Box, size: Size): boolean => { const { x, y, w, h } = boxOnScreen(view, box), across = x + w / 2, down = y + h / 2; return across >= 0 && across <= size.w && down >= 0 && down <= size.h; };
const heldMost = 5;
/** What to come back to: the chosen thing if it is in the window, and then what is nearest to the middle of it. */
export function remember(view: View, size: Size, anchors: readonly Anchor[], chosen: string | null): Place {
  const at = toWorld(view, { x: size.w / 2, y: size.h / 2 }), first = anchors.find(item => item.key === chosen && middleIn(view, item.box, size));
  const near = anchors.filter(item => item !== first).map(item => ({ item, far: away(item.box, at) })).sort((a, b) => a.far - b.far).map(({ item }) => item);
  return { ...at, scale: view.scale, w: size.w, h: size.h, on: [...first ? [first] : [], ...near].slice(0, heldMost).map(({ key, box }) => ({ key, x: (box.x - at.x) * view.scale, y: (box.y - at.y) * view.scale })) };
}
/** The same thing at the same place of the screen, wherever it is on the canvas now. Of the chosen one all is shown when the window has another size or it would not be in it. */
export function restored(place: Place, size: Size, anchors: readonly Anchor[], chosen: string | null, room: Room): View {
  const now = new Map(anchors.map(item => [item.key, item.box])), held = place.on.find(item => now.has(item.key)), { scale } = place;
  if (!held) return viewOf(place, size);
  const box = now.get(held.key)!, view = { scale, x: size.w / 2 + held.x - box.x * scale, y: size.h / 2 + held.y - box.y * scale };
  return held.key === chosen && (size.w !== place.w || size.h !== place.h || !middleIn(view, box, size)) ? reveal(view, box, size, room) : view;
}
