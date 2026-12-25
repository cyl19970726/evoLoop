/**
 * Moves one drawing under the hand. What is on the screen follows the pointer in the frame it moves in, without React: only the transform of the layer is written.
 * Who shows something of the view (the per cent, the small map) listens.
 */
import type { Box } from "./layout";
import { still } from "./motion";
import { middleOf, viewOf } from "./where";
import { inSight, keepInSight, onWheel, zoomAt, type Point, type Size, type View } from "./view";

/** Fingers off the trackpad for this long: a new gesture. */
const gestureMs = 200, glideMs = 220, restMs = 250;
/** Moved less than this with the button down is a press, not a drag. */
const pressed = 4;
export const dots = 22;

export interface MoverDeps {
  size: Size; bounds: Box;
  /** The view it starts from and goes back to while the reader has not moved it. */
  home(size: Size, bounds: Box): View;
  start: View | null;
  /** The reader has stopped moving it. `home`: it stands where it does at first. */
  onRest(view: View, size: Size, home: boolean): void;
  /** Made larger or smaller by the reader. True: that led to another drawing. */
  onZoom(view: View, point: Point, larger: boolean): boolean;
}

export class Mover {
  view: View;
  size: Size;
  private bounds: Box;
  /** The reader has not moved it: a window of another size shows the same whole. */
  private atHome: boolean;
  /** Where it is on its way to. */
  private aim: View | null = null;
  private layer: HTMLElement | null = null;
  private ground: HTMLElement | null = null;
  private readonly listeners = new Set<() => void>();
  private frame = 0;
  private resting: ReturnType<typeof setTimeout> | null = null;
  private crisp: ReturnType<typeof setTimeout> | undefined;
  private quietUntil = 0;
  /** A gesture that led here from another drawing goes on for a moment: it does not lead away again. */
  private pinchedAt: number;
  private deaf = true;
  down = false;
  dragged = false;

  constructor(private deps: MoverDeps) {
    this.size = deps.size; this.bounds = deps.bounds; this.atHome = !deps.start; this.pinchedAt = performance.now();
    this.view = deps.start ?? deps.home(deps.size, deps.bounds);
    this.view = keepInSight(this.view, this.bounds, this.size);
  }
  update(deps: MoverDeps): void { this.deps = deps; }

  /** The elements that show it. */
  attach(layer: HTMLElement, ground: HTMLElement): () => void {
    this.layer = layer; this.ground = ground; this.quiet(); this.write();
    return () => { this.layer = this.ground = null; this.settle(); this.stop(); clearTimeout(this.crisp); };
  }
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  readonly now = (): View => this.view;
  /** For a moment nothing under the pointer is pressed: it has just come there. */
  quiet(): void { this.quietUntil = performance.now() + 500; }
  /** Whether a press of the pointer counts now. */
  takes(): boolean { return !this.dragged && performance.now() >= this.quietUntil; }

  private write(): void {
    const { x, y, scale } = this.view;
    if (this.layer) this.layer.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    if (this.ground) this.ground.style.transform = `translate(${((x % dots) + dots) % dots}px, ${((y % dots) + dots) % dots}px)`;
  }
  private put(view: View): void {
    const kept = keepInSight(view, this.bounds, this.size);
    if (kept === this.view) return;
    this.view = kept;
    // While it moves the browser moves a picture of it; standing still it is drawn anew, sharp at its size.
    if (this.layer) this.layer.style.willChange = "transform";
    clearTimeout(this.crisp); this.crisp = setTimeout(() => { if (this.layer) this.layer.style.willChange = ""; }, 160);
    this.write();
    for (const listener of this.listeners) listener();
  }
  /** Another drawing takes over: how this one stood last is no place to come back to. */
  private leave(): void { if (this.resting) clearTimeout(this.resting); this.resting = null; }
  private stop(): void { cancelAnimationFrame(this.frame); this.frame = 0; this.aim = null; }
  /** Says at once how it stands, if that is still to be said: before something else is drawn, whose place this is not. */
  settle(): void { if (!this.resting) return; clearTimeout(this.resting); this.resting = null; this.deps.onRest(this.stands, this.size, this.atHome); }
  /** How it stands is to be kept, once it stands. */
  rest(): void { if (this.resting) clearTimeout(this.resting); this.resting = setTimeout(() => this.settle(), restMs); }

  /** By the reader, at once. */
  move(view: View): void { this.stop(); this.atHome = false; this.put(view); this.rest(); }
  /** By the reader, with a short way there. */
  glide(view: View, home = false): void {
    this.stop(); this.atHome = home; this.rest();
    const from = this.view, to = keepInSight(view, this.bounds, this.size);
    if (still() || document.hidden) { this.put(to); return; }
    this.quiet(); this.aim = to;
    const began = performance.now(), step = (at: number) => {
      const part = Math.min(1, Math.max(0, (at - began) / glideMs)), eased = 1 - (1 - part) ** 3, by = (a: number, b: number) => a + (b - a) * eased;
      const scale = from.scale * (to.scale / from.scale) ** eased;
      // The middle of the window goes straight from one place to the other while the size changes.
      const a = middleOf(from, this.size), b = middleOf(to, this.size), at1 = from.scale === to.scale ? eased : (1 / from.scale - 1 / scale) / (1 / from.scale - 1 / to.scale);
      this.put(part === 1 ? to : from.scale === to.scale ? { x: by(from.x, to.x), y: by(from.y, to.y), scale } : viewOf({ x: a.x + (b.x - a.x) * at1, y: a.y + (b.y - a.y) * at1, scale }, this.size));
      if (part < 1) this.frame = requestAnimationFrame(step); else { this.frame = 0; this.aim = null; this.rest(); }
    };
    this.frame = requestAnimationFrame(step);
  }
  home(): void { this.glide(this.deps.home(this.size, this.bounds), true); }
  /** How it stands, or will when it is where it is going. */
  get stands(): View { return this.aim ?? this.view; }
  /** Not by the reader: the drawing changed under it, or the window did. `resized`: how it is to stand in a window of another size; null: as at first. */
  redrawn(bounds: Box, size: Size, hold: (view: View) => View, resized: (atHome: boolean) => View | null): void {
    const same = size.w === this.size.w && size.h === this.size.h;
    this.bounds = bounds;
    if (!same) {
      const next = resized(this.atHome) ?? this.deps.home(size, bounds);
      this.size = size; this.stop(); this.put(next);
      return;
    }
    const next = hold(this.view);
    if (next !== this.view) { this.stop(); this.put(next); }
  }

  zoom(point: Point, factor: number, gently = false): void {
    const next = zoomAt(this.view, point, factor);
    if (next === this.view) return;
    if (this.deps.onZoom(next, point, factor > 1)) { this.leave(); return; }
    if (gently) this.glide(next); else this.move(next);
  }
  wheel(event: WheelEvent, point: Point): void {
    const pinch = event.ctrlKey || event.metaKey, at = performance.now();
    if (pinch) {
      if (at - this.pinchedAt > gestureMs) this.deaf = false;
      this.pinchedAt = at;
      if (this.deaf) return;
    }
    const next = onWheel(this.view, event, point);
    if (next === this.view) return;
    if (pinch && this.deps.onZoom(next, point, next.scale > this.view.scale)) { this.leave(); return; }
    this.move(next);
  }
  /** From the button going down on it to its going up, wherever that is. */
  drag(event: PointerEvent, on: HTMLElement): void {
    if (event.button !== 0 || !event.isPrimary) return;
    this.dragged = false; this.down = true;
    let from = this.view;
    const { clientX, clientY, pointerId } = event;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      const dx = next.clientX - clientX, dy = next.clientY - clientY;
      if (!this.dragged) { if (Math.hypot(dx, dy) < pressed) return;
        // Only now: a press, or the second one of two, lets it go on to where it is going.
        this.stop(); from = this.view; this.dragged = true; on.setPointerCapture(pointerId); on.dataset.dragging = ""; }
      this.move({ ...from, x: from.x + dx, y: from.y + dy });
    };
    const up = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      this.down = false; delete on.dataset.dragging;
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
      // The press that ends a drag comes right after this.
      setTimeout(() => { this.dragged = false; }, 0);
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
  }
  get seen(): Box { return inSight(this.view, this.size); }
  /** Whether the whole drawing is in the window. */
  get whole(): boolean { const seen = this.seen, { x, y, w, h } = this.bounds, near = 24 / this.view.scale; return x >= seen.x - near && y >= seen.y - near && x + w <= seen.x + seen.w + near && y + h <= seen.y + seen.h + near; }
  /** The reader has not moved it since it was put where it stands at first. */
  get untouched(): boolean { return this.atHome; }
  get middle(): Point { return { x: this.size.w / 2, y: this.size.h / 2 }; }
}
