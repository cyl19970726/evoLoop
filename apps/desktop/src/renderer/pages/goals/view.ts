/** What part of the canvas is on the screen. A point of the drawing stands on the screen at `point * scale + (x, y)`. */
import type { Box } from "./layout";

export interface View { x: number; y: number; scale: number }
export interface Point { x: number; y: number }
export interface Size { w: number; h: number }
/** Free space on the screen around what is fitted in, for what lies over the canvas there. */
export interface Room { top: number; right: number; bottom: number; left: number }

export const minScale = 0.05, maxScale = 3;
/** One press on + or −. */
export const zoomStep = 1.25;
const between = (value: number, least: number, most: number): number => Math.min(most, Math.max(least, value));
const allRound = (room: number): Room => ({ top: room, right: room, bottom: room, left: room });

export const toScreen = (view: View, point: Point): Point => ({ x: point.x * view.scale + view.x, y: point.y * view.scale + view.y });
export const toWorld = (view: View, point: Point): Point => ({ x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale });
export const boxOnScreen = (view: View, box: Box): Box => ({ ...toScreen(view, box), w: box.w * view.scale, h: box.h * view.scale });
/** The part of the drawing that is on the screen. */
export const inSight = (view: View, size: Size): Box => ({ ...toWorld(view, { x: 0, y: 0 }), w: size.w / view.scale, h: size.h / view.scale });

/** What is under `point` on the screen stays under it. */
export function zoomAt(view: View, point: Point, factor: number): View {
  const scale = between(view.scale * factor, minScale, maxScale), by = scale / view.scale;
  return by === 1 ? view : { x: point.x - (point.x - view.x) * by, y: point.y - (point.y - view.y) * by, scale };
}

const into = (box: Box, size: Size, room: Room, least: number, most: number): View => {
  const w = Math.max(1, size.w - room.left - room.right), h = Math.max(1, size.h - room.top - room.bottom);
  const scale = between(Math.min(w / Math.max(1, box.w), h / Math.max(1, box.h)), least, most);
  return { scale, x: room.left + (w - box.w * scale) / 2 - box.x * scale, y: room.top + (h - box.h * scale) / 2 - box.y * scale };
};
/** All of it, in the middle, never larger than it was drawn. */
export const fit = (bounds: Box, size: Size, room: Room = allRound(0)): View => into(bounds, size, room, minScale, 1);
/** One box of it, large enough to read. */
export const focusOn = (box: Box, size: Size, room: Room = allRound(32), most = 1.4): View => into(box, size, room, minScale, most);

/** The drawing can be moved to the edge but not off the screen: this much of it stays, or all of what is smaller. The same view when nothing is to be done. */
const stays = 80;
export function keepInSight(view: View, bounds: Box, size: Size): View {
  const axis = (at: number, from: number, long: number, screen: number): number => {
    const least = Math.min(stays, long * view.scale, screen), start = from * view.scale;
    return between(at, least - start - long * view.scale, screen - least - start);
  };
  const x = axis(view.x, bounds.x, bounds.w, size.w), y = axis(view.y, bounds.y, bounds.h, size.h);
  return x === view.x && y === view.y ? view : { ...view, x, y };
}

// ---- The small map ----------------------------------------------------------------------------------------------------------------

/** The view of the whole drawing on the small map: `boxOnScreen` with it says where a box stands there. */
export const miniView = (bounds: Box, mini: Size): View => into(bounds, mini, allRound(8), 0.001, 1);
/** The frame on the small map around what is on the screen, cut at its edges. Without a size when nothing of it is there. */
export function miniFrame(small: View, view: View, size: Size, mini: Size): Box {
  const box = boxOnScreen(small, inSight(view, size)), x = between(box.x, 0, mini.w), y = between(box.y, 0, mini.h);
  return { x, y, w: between(box.x + box.w, 0, mini.w) - x, h: between(box.y + box.h, 0, mini.h) - y };
}
/** Pressed or dragged there: what is under the pointer comes to the middle of the screen, as large as it was. */
export function fromMini(small: View, point: Point, view: View, size: Size): View {
  const { x, y } = toWorld(small, point);
  return { ...view, x: size.w / 2 - x * view.scale, y: size.h / 2 - y * view.scale };
}

// ---- Wheel and trackpad -----------------------------------------------------------------------------------------------------------

export interface Wheel { deltaX: number; deltaY: number; /** 0 pixels, 1 lines, 2 pages. */ deltaMode: number; ctrlKey: boolean; metaKey?: boolean }
/** Two fingers move the canvas. Two fingers apart arrive as a wheel with Ctrl held, and make it larger where the pointer is; so does the wheel with Ctrl or Command. */
export function onWheel(view: View, wheel: Wheel, point: Point): View {
  const unit = wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? 400 : 1, dx = wheel.deltaX * unit, dy = wheel.deltaY * unit;
  // One notch of a mouse wheel is a hundred pixels or more: it must not double the size.
  if (wheel.ctrlKey || wheel.metaKey) return zoomAt(view, point, Math.exp(-between(dy, -25, 25) * 0.01));
  return dx || dy ? { ...view, x: view.x - dx, y: view.y - dy } : view;
}
