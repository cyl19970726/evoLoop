/** How large a picture is shown and where it stands. Offsets are of its middle from the middle of the frame; 1 is one picture pixel to one CSS pixel. */
export interface Size { w: number; h: number }
export interface Point { x: number; y: number }

export const steps = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
const most = steps.at(-1)!;

/** As large as the frame takes it, and no larger than it is. */
export const fitScale = (image: Size, box: Size): number =>
  image.w > 0 && image.h > 0 && box.w > 0 && box.h > 0 ? Math.min(1, box.w / image.w, box.h / image.h) : 1;

const least = (fit: number) => Math.min(fit, steps[0]!);
export const clampScale = (scale: number, fit: number): number => Math.min(most, Math.max(least(fit), scale));

/** The next round size above or below. */
export function stepFrom(scale: number, by: 1 | -1, fit: number): number {
  const next = by > 0 ? steps.find(step => step > scale * 1.001) : [...steps].reverse().find(step => step < scale * 0.999);
  return clampScale(next ?? (by > 0 ? most : least(fit)), fit);
}

export const pannable = (image: Size, scale: number, box: Size): boolean => image.w * scale > box.w + 0.5 || image.h * scale > box.h + 0.5;

export function clampOffset(offset: Point, image: Size, scale: number, box: Size): Point {
  const held = (value: number, over: number) => { const limit = Math.max(0, over / 2); return Math.min(limit, Math.max(-limit, value)) || 0; };
  return { x: held(offset.x, image.w * scale - box.w), y: held(offset.y, image.h * scale - box.h) };
}

/** The offset after a change of size that leaves what is at `at` (from the middle of the frame) there. */
export const zoomAbout = (offset: Point, from: number, to: number, at: Point): Point =>
  ({ x: at.x - (at.x - offset.x) * to / from, y: at.y - (at.y - offset.y) * to / from });
