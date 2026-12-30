/**
 * Many rows of known heights: only those near the screen are drawn. When the rows change under the person, the one at the top stays where it was.
 * Unlike renderer/list/LongList it starts at the top and never follows the end.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from "react";
import { findPlace, type Placed } from "./diff";

export interface RowsProps<T> {
  items: readonly T[];
  keyOf(item: T): string;
  heightOf(item: T): number;
  placeOf(item: T): Placed;
  render(item: T): ReactNode;
  label: string;
  /** In columns of the fixed-width font, so the scroll bar does not jump as rows come into sight. */
  width?: number;
  /** A row to bring to the top, once for each new object. `glide`: moved there in sight of the person. */
  to?: { key: string; glide?: boolean } | null;
  /** The row at the top; at the very end of a list that has been moved, the last one. */
  onTop?(item: T): void;
  /** Lies under the named row and scrolls with it. */
  under?: { key: string; node: ReactNode } | null;
  className?: string;
}
const beside = 400, glideMs = 300;
/** Moves there over a fixed time, slowing at the end. Returns what stops it where it is. */
function glide(element: HTMLElement, to: number): () => void {
  const from = element.scrollTop, begun = performance.now();
  let frame = requestAnimationFrame(function step(now) {
    const part = Math.min(1, Math.max(0, now - begun) / glideMs);
    element.scrollTop = from + (to - from) * (1 - (1 - part) ** 3);
    if (part < 1) frame = requestAnimationFrame(step);
  });
  return () => cancelAnimationFrame(frame);
}

export function Rows<T>({ items, keyOf, heightOf, placeOf, render, label, width, to, onTop, under, className = "" }: RowsProps<T>) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const tops = useMemo(() => { const all = [0]; for (const item of items) all.push(all.at(-1)! + heightOf(item)); return all; }, [items, heightOf]);
  /** The last row that starts at or above `top`. */
  const rowAt = (all: number[], top: number) => { let low = 0, high = all.length - 2; while (low < high) { const mid = (low + high + 1) >> 1; if (all[mid]! <= top) low = mid; else high = mid - 1; } return Math.max(0, low); };

  const last = useRef({ items, tops });
  useLayoutEffect(() => {
    const element = scroller.current, before = last.current;
    last.current = { items, tops };
    if (!element || before.items === items || !before.items.length || element.scrollTop === 0) return;
    const at = rowAt(before.tops, element.scrollTop), within = element.scrollTop - before.tops[at]!, item = before.items[at]!;
    const same = items.findIndex(next => keyOf(next) === keyOf(item) && placeOf(next).text === placeOf(item).text);
    const found = same >= 0 ? same : findPlace(placeOf(item), items.map(placeOf), at);
    element.scrollTop = (tops[found] ?? 0) + within;
    setView(now => ({ ...now, top: element.scrollTop }));
  }, [items, tops]);

  const sought = useRef<{ key: string } | null>(null);
  useLayoutEffect(() => {
    if (!to || sought.current === to || !scroller.current) return;
    const at = items.findIndex(item => keyOf(item) === to.key);
    if (at < 0) return;
    sought.current = to;
    const element = scroller.current;
    stop.current();
    if (to.glide && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) stop.current = glide(element, tops[at]!);
    else element.scrollTop = tops[at]!;
    setView(now => ({ ...now, top: element.scrollTop }));
  }, [to, items, tops]);
  const stop = useRef(() => {});
  useLayoutEffect(() => () => stop.current(), []);

  useLayoutEffect(() => {
    const element = scroller.current!;
    const measure = () => setView(now => now.height === element.clientHeight ? now : { ...now, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const from = rowAt(tops, view.top - beside), upTo = items.length ? rowAt(tops, view.top + view.height + beside) + 1 : 0;
  const end = view.top > 0 && view.top + view.height >= tops.at(-1)! - 1, topItem = items[end ? items.length - 1 : rowAt(tops, view.top + 1)];
  const topKey = topItem === undefined ? null : keyOf(topItem);
  useEffect(() => { if (topItem !== undefined) onTop?.(topItem); }, [topKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const lying = under ? items.findIndex(item => keyOf(item) === under.key) : -1;
  return (
    <div ref={scroller} role="region" aria-label={label} onWheel={() => stop.current()} onPointerDown={() => stop.current()} onScroll={(event: UIEvent<HTMLDivElement>) => { const top = event.currentTarget.scrollTop; setView(now => ({ ...now, top })); }}
      className={`relative min-h-0 flex-1 overflow-auto [overflow-anchor:none] ${className}`}>
      <div style={{ height: tops.at(-1), minWidth: width ? `calc(${width}ch + 96px)` : undefined, position: "relative", fontFamily: width ? "var(--font-mono)" : undefined, fontSize: width ? "var(--font-caption)" : undefined }}>
        <div style={{ position: "absolute", top: tops[from], left: 0, right: 0 }}>
          {items.slice(from, upTo).map(item => <div key={keyOf(item)} style={{ height: heightOf(item) }}>{render(item)}</div>)}
        </div>
        {lying >= 0 && <div style={{ position: "absolute", top: tops[lying + 1], left: 0, right: 0, zIndex: 10 }}>{under!.node}</div>}
      </div>
    </div>
  );
}
