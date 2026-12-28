/** The window onto one drawing: what the hand does with it, and what lies over it at the bottom. */
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpRight, Minus, Plus } from "lucide-react";
import { anchored, moved as differs, remember, restored, reveal, type Anchor } from "./anchor";
import type { Box } from "./layout";
import { legend, mark } from "./look";
import { Mover, type MoverDeps } from "./mover";
import { fromMini, miniFrame, miniView, toWorld, zoomStep, type Room, type View } from "./view";
import type { TaskPlace } from "../../../shared/goal-map";

/** Under the drawing there is a line of controls. */
export const room: Room = { top: 8, right: 8, bottom: 68, left: 8 };
/** For one thing that has to be seen, with `right` for what lies over the canvas there. */
export const roomFor = (right: number): Room => ({ ...room, top: 24, left: 24, right });
const miniSize = { w: 196, h: 110 };
export interface MiniBox { box: Box; place: TaskPlace | null }

function Mini({ mover, bounds, boxes }: { mover: Mover; bounds: Box; boxes: readonly MiniBox[] }) {
  const small = miniView(bounds, miniSize), view = useSyncExternalStore(mover.subscribe, mover.now), frame = miniFrame(small, view, mover.size, miniSize);
  const go = (event: React.PointerEvent<HTMLElement>) => {
    const at = event.currentTarget.getBoundingClientRect();
    mover.move(fromMini(small, { x: event.clientX - at.left, y: event.clientY - at.top }, mover.view, mover.size));
  };
  if (mover.whole) return null;
  return (
    <div role="img" aria-label="小地图" className="goal-in absolute bottom-[68px] right-4 cursor-pointer overflow-hidden rounded-lg border border-line-strong bg-card" style={{ width: miniSize.w, height: miniSize.h, touchAction: "none" }}
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); go(event); }} onPointerMove={event => { if (event.buttons & 1) go(event); }}>
      <MiniBoxes boxes={boxes} bounds={bounds} />
      <span className="absolute rounded-[3px] border-[1.5px] border-foreground" style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }} />
    </div>
  );
}
const MiniBoxes = memo(function MiniBoxes({ boxes, bounds }: { boxes: readonly MiniBox[]; bounds: Box }) {
  const small = miniView(bounds, miniSize);
  return <>{boxes.map(({ box, place }, n) => <span key={n} className={`absolute border ${place ? mark[place] : "border-line-strong bg-line-strong"}`}
    style={{ left: box.x * small.scale + small.x, top: box.y * small.scale + small.y, width: Math.max(2, box.w * small.scale - .5), height: Math.max(2, box.h * small.scale - .5) }} />)}</>;
});

function Zoom({ mover, onWhole }: { mover: Mover; onWhole: () => void }) {
  const percent = useSyncExternalStore(mover.subscribe, () => Math.round(mover.view.scale * 100));
  const press = "flex size-[30px] items-center justify-center rounded-md text-text-secondary transition-colors duration-150 hover:bg-selected hover:text-foreground";
  return (
    <div role="toolbar" aria-label="缩放" className="absolute bottom-4 right-4 flex h-10 items-center gap-0.5 rounded-lg border border-line-strong bg-card px-1">
      <button type="button" aria-label="缩小" title="缩小  −" onClick={() => mover.zoom(mover.middle, 1 / zoomStep, true)} className={press}><Minus size={15} aria-hidden="true" /></button>
      <span className="w-12 text-center text-label tabular-nums text-text-secondary">{percent}%</span>
      <button type="button" aria-label="放大" title="放大  +" onClick={() => mover.zoom(mover.middle, zoomStep, true)} className={press}><Plus size={15} aria-hidden="true" /></button>
      <button type="button" onClick={onWhole} className="flex h-[30px] items-center gap-2 rounded-md px-2.5 text-label text-text-secondary transition-colors duration-150 hover:bg-selected hover:text-foreground"><ArrowUpRight size={14} aria-hidden="true" />看全图<kbd className="font-sans text-caption text-muted-foreground">0</kbd></button>
    </div>
  );
}
/** What a mark means: its key, how it looks, its name. */
export type Marks = ReadonlyArray<readonly [string, string, string]>;
const places: Marks = legend.map(([place, name]) => [place, mark[place], name]);
const Legend = memo(function Legend({ marks }: { marks: Marks }) {
  return (
    <ul aria-label="颜色" className="pointer-events-none absolute bottom-4 left-4 flex h-10 items-center gap-4 rounded-lg border border-line-strong bg-card px-3.5 text-label text-text-secondary">
      {marks.map(([key, look, name]) => <li key={key} className="flex items-center gap-2 whitespace-nowrap"><span aria-hidden="true" className={`size-3 flex-none rounded-[2px] border-[1.5px] ${look}`} />{name}</li>)}
    </ul>
  );
});

export interface CanvasProps extends MoverDeps {
  children: ReactNode; anchors: readonly Anchor[]; /** What can be pressed. */ spots: readonly Anchor[]; mini: readonly MiniBox[];
  /** 看全图. */
  onWhole(): void;
  /** Something of it that has to be seen, beside what lies over the canvas at the right. */
  show: { anchor: string; box: Box; right: number } | null;
  /** For what is drawn over it and moves it. */
  handle?: (mover: Mover | null) => void;
  lit: boolean;
  /** No room for the small map: it would lie over much of what there is. */
  small?: boolean;
  /** What the colours mean, where it is not the places of the Tasks. */
  legend?: Marks;
}

export function Canvas({ children, anchors, spots, mini, onWhole, show, handle, lit, small, legend: marks = places, ...deps }: CanvasProps) {
  const [mover] = useState(() => new Mover(deps)), viewport = useRef<HTMLDivElement>(null), layer = useRef<HTMLDivElement>(null), ground = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null), before = useRef(anchors), pressable = useRef(spots);
  const { size, bounds } = deps;
  useLayoutEffect(() => { mover.update(deps); });
  useLayoutEffect(() => { handle?.(mover); return () => handle?.(null); }, [mover, handle]);
  useLayoutEffect(() => mover.attach(layer.current!, ground.current!), [mover]);
  // Aimed at before it moved: that press is not for what is there now.
  useLayoutEffect(() => { if (differs(pressable.current, spots)) mover.quiet(); pressable.current = spots; }, [mover, spots]);
  const shown = show?.anchor, right = useRef(0);
  useLayoutEffect(() => { right.current = show?.right ?? room.right; });
  // Before it is painted: what the pointer is on, or else the chosen one or what is in the middle, keeps its place on the screen.
  useLayoutEffect(() => {
    const was = before.current; before.current = anchors;
    if (was === anchors && size.w === mover.size.w && size.h === mover.size.h) return;
    mover.redrawn(bounds, size, view => {
      const chosen = pointer.current ? undefined : was.find(item => item.key === shown)?.box, seen = mover.seen;
      const at = chosen && { x: chosen.x + chosen.w / 2, y: chosen.y + chosen.h / 2 }, inside = at && at.x >= seen.x && at.x <= seen.x + seen.w && at.y >= seen.y && at.y <= seen.y + seen.h;
      return anchored(view, was, anchors, inside ? at : toWorld(view, pointer.current ?? mover.middle));
    }, atHome => {
      // The chosen one stays in the window, whichever way that got smaller.
      const place = remember(mover.stands, mover.size, was, shown ?? null);
      const chosenHeld = !!shown && place.on[0]?.key === shown;
      if (atHome && !chosenHeld) return null;
      const next = restored(place, size, anchors, shown ?? null, roomFor(right.current));
      // A left edge that was in the window stays in it: the goals there are the names of the rows, and half of one says nothing.
      const left = (view: View) => view.x + bounds.x * view.scale, was0 = left(mover.stands);
      const short = chosenHeld || was0 < 0 ? 0 : Math.min(was0, room.left) - left(next);
      return short > 0 ? { ...next, x: next.x + short } : next;
    });
  }, [mover, anchors, bounds, size, shown]);
  const back = useRef(!!deps.start);
  useLayoutEffect(() => {
    // Back from its page: it stands where it stood.
    const stay = back.current; back.current = false;
    if (!show || stay) return;
    const next = reveal(mover.view, show.box, mover.size, roomFor(show.right));
    if (next !== mover.view) mover.glide(next); else mover.rest();
    // Only when another thing is to be seen: afterwards the reader may move it away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mover, shown]);
  useEffect(() => {
    const element = viewport.current!;
    const at = (event: MouseEvent) => { const box = element.getBoundingClientRect(); return { x: event.clientX - box.left, y: event.clientY - box.top }; };
    const wheel = (event: WheelEvent) => { event.preventDefault(); mover.wheel(event, at(event)); };
    const click = (event: MouseEvent) => { if (event.detail && !mover.takes()) { event.preventDefault(); event.stopPropagation(); } };
    const down = (event: PointerEvent) => mover.drag(event, element), moved = (event: PointerEvent) => { pointer.current = at(event); }, left = () => { pointer.current = null; };
    // The browser brings what the keyboard goes to into view by scrolling this box, which never scrolls: it is brought there by moving the drawing.
    const scrolled = () => { element.scrollTop = 0; element.scrollLeft = 0; };
    const focused = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      if (!target.matches("button:focus-visible")) return;
      const box = target.getBoundingClientRect(), around = element.getBoundingClientRect(), corner = toWorld(mover.view, { x: box.left - around.left, y: box.top - around.top });
      const next = reveal(mover.view, { ...corner, w: box.width / mover.view.scale, h: box.height / mover.view.scale }, mover.size, { ...room, top: 16, left: 16 });
      if (next !== mover.view) mover.glide(next);
    };
    element.addEventListener("wheel", wheel, { passive: false }); element.addEventListener("click", click, true); element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", moved); element.addEventListener("pointerleave", left); element.addEventListener("scroll", scrolled); element.addEventListener("focusin", focused);
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || (event.target as HTMLElement).closest("input, textarea, [contenteditable], [role=menu], [role=dialog]")) return;
      const by = event.shiftKey ? 240 : 80, { x, y, scale } = mover.view;
      if (event.key === "+" || event.key === "=") mover.zoom(mover.middle, zoomStep, true);
      else if (event.key === "-" || event.key === "_") mover.zoom(mover.middle, 1 / zoomStep, true);
      else if (event.key === "0") onWholeNow.current();
      else if (event.key === "ArrowLeft") mover.move({ x: x + by, y, scale });
      else if (event.key === "ArrowRight") mover.move({ x: x - by, y, scale });
      else if (event.key === "ArrowUp") mover.move({ x, y: y + by, scale });
      else if (event.key === "ArrowDown") mover.move({ x, y: y - by, scale });
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key); element.removeEventListener("wheel", wheel); element.removeEventListener("click", click, true); element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", moved); element.removeEventListener("pointerleave", left); element.removeEventListener("scroll", scrolled); element.removeEventListener("focusin", focused);
    };
  }, [mover]);
  const onWholeNow = useRef(onWhole);
  useLayoutEffect(() => { onWholeNow.current = onWhole; });
  return (
    <div className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: size.w }}>
      <div ref={viewport} role="application" aria-label="目标与任务画布：拖动或滚轮平移，双指张合或按住 Command 滚轮缩放，0 看全图" className="goal-canvas goal-in absolute inset-0 overflow-hidden" data-lit={lit ? "" : undefined}>
        <div ref={ground} aria-hidden="true" className="goal-ground absolute -inset-[22px]" />
        <div ref={layer} className="absolute left-0 top-0 size-0 origin-top-left">{children}</div>
      </div>
      {size.w >= (marks === places ? 760 : 480) && <Legend marks={marks} />}
      {!small && <Mini mover={mover} bounds={bounds} boxes={mini} />}
      <Zoom mover={mover} onWhole={onWhole} />
    </div>
  );
}
