/** When new data moves things on the canvas, what the reader looks at stays where it is on the screen. */
import type { Box, Overview, Zoomed } from "./layout";
import type { Point, Room, Size, View } from "./view";

export interface Anchor { key: string; box: Box }
/** What stays recognisable from one drawing to the next: whole rows and cards, not single squares, which change their place when their Task does. */
export const anchorsOf = (drawn: Overview | Zoomed): Anchor[] => "rows" in drawn
  ? [...drawn.rows.map(row => ({ key: `goal:${row.goal?.id ?? ""}`, box: { ...row.card, w: row.tasksBox.x + row.tasksBox.w - row.card.x } })), ...drawn.places.map(item => ({ key: `place:${item.place}`, box: item.box }))]
  : [{ key: "goal", box: drawn.card }, ...drawn.groups.map(group => ({ key: `stage:${group.stage?.id ?? ""}`, box: group.card })), ...drawn.groups.flatMap(group => group.tasks.map(item => ({ key: `task:${item.task.id}`, box: item.box })))];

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
