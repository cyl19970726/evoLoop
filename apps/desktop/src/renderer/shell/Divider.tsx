/**
 * A line between two columns that is dragged (canvas board 136): 13 to take hold of, the 1 that is seen being a column's own border; white and 3
 * wide under the pointer, while dragged and with the keyboard on it. Where a column's scrollbar lies just left of
 * the line (`clear`), the 13 lie mostly to its right. While it moves it says how wide both sides are. A double-click puts it back,
 * the arrow keys move it 16. It stands in the row between the two columns and takes no room there.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { coverPreview } from "../pages/scene/cover";

export function Divider({ label, clear = false, measure, range, words, onMove, onDone, onReset }: {
  label: string;
  clear?: boolean;
  /** How wide the column on its left is now. */
  measure: () => number;
  range: () => readonly [least: number, most: number];
  words: (at: number) => string;
  onMove: (at: number) => void;
  /** It has been let go somewhere else than it was. */
  onDone: () => void;
  onReset: () => void;
}) {
  const [tag, setTag] = useState<string | null>(null);
  const drag = useRef<{ x: number; from: number; moved: boolean } | null>(null), line = useRef<HTMLDivElement>(null);
  // A native view lies over the page and would hide the numbers: a still picture stands in for it while the line is dragged.
  const cover = useRef<Promise<() => void> | null>(null);
  const uncover = () => { void cover.current?.then(release => release()); cover.current = null; };
  // By the keys there is no letting go: the numbers and the still picture stay a moment after the last key, then both go.
  const settling = useRef<number | undefined>(undefined);
  const settle = () => { window.clearTimeout(settling.current); settling.current = window.setTimeout(() => { setTag(null); uncover(); }, 600); };
  useEffect(() => () => { window.clearTimeout(settling.current); uncover(); }, []);
  useLayoutEffect(() => {
    const [least, most] = range(), element = line.current!;
    element.setAttribute("aria-valuemin", String(least));
    element.setAttribute("aria-valuemax", String(most));
    element.setAttribute("aria-valuenow", String(measure()));
  });
  /** Takes it `to`, within its range. False while that is still `from`, where it stood, as when it is pushed into a stop it is already at: nothing
   * is pinned then, so a column that had only given way to the window keeps the width it was left at. */
  const move = (to: number, from: number | null) => {
    const [least, most] = range(), at = Math.round(Math.max(least, Math.min(most, to)));
    setTag(words(at));
    if (at === from) return false;
    onMove(at);
    return true;
  };
  const end = () => {
    const was = drag.current;
    if (!was) return;
    drag.current = null;
    setTag(null);
    uncover();
    if (was.moved) onDone();
  };
  return (
    <div className="relative z-30 w-0 flex-none">
      <div ref={line} role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault();
          window.clearTimeout(settling.current);
          event.currentTarget.setPointerCapture(event.pointerId);
          // Words marked are let go, as a press anywhere else would: the press is kept from doing it, so that dragging marks nothing.
          const marked = window.getSelection();
          if (marked && !marked.isCollapsed) marked.removeAllRanges();
          drag.current = { x: event.clientX, from: measure(), moved: false };
          cover.current ??= coverPreview();
          setTag(words(measure()));
        }}
        // Pressed and not moved, nothing is pinned: a line never dragged stays where the window puts it.
        onPointerMove={event => { const now = drag.current; if (!now || !now.moved && event.clientX === now.x) return; if (move(now.from + event.clientX - now.x, now.moved ? null : now.from)) now.moved = true; }}
        onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
        onDoubleClick={() => { setTag(null); onReset(); }}
        onKeyDown={event => {
          const by = event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0;
          if (!by) return;
          event.preventDefault();
          window.clearTimeout(settling.current);
          cover.current ??= coverPreview();
          const at = measure();
          if (move(at + by, at)) onDone();
        }}
        onKeyUp={event => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") settle(); }}
        onBlur={() => { window.clearTimeout(settling.current); setTag(null); uncover(); }}
        className={`group/line window-still absolute inset-y-0 w-[13px] cursor-col-resize touch-none outline-none ${clear ? "-left-[2px]" : "-left-[7px]"}`}>
        <span aria-hidden="true" className={`absolute inset-y-0 w-[3px] ${clear ? "left-0" : "left-[5px]"} group-hover/line:bg-foreground group-focus-visible/line:bg-foreground ${tag === null ? "" : "bg-foreground"}`} />
        {tag !== null && <span role="status" className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-md bg-foreground px-3 py-1 font-mono text-small font-semibold text-background ${clear ? "left-[2px]" : "left-1/2"}`}>{tag}</span>}
      </div>
    </div>
  );
}
