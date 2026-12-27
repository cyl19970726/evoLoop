/**
 * Picking lines: press on a line number and drag, shift-press to reach further, or select words with the mouse as in any text. A line carries
 * `data-group` (its file) and `data-line` (its place in that file); what is picked stays within one group.
 */
import { useRef, useState, type PointerEvent } from "react";

export interface Range { group: string; from: number; to: number }
const lineOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-line]") ?? null;
const read = (element: HTMLElement) => ({ group: element.dataset.group ?? "", line: Number(element.dataset.line) });
const span = (group: string, a: number, b: number): Range => ({ group, from: Math.min(a, b), to: Math.max(a, b) });

/** `byNumber`: picked by the line numbers, which is for saying something; otherwise words were marked, which may be for copying. */
export function useLines(picked: (range: Range, byNumber: boolean) => void) {
  const [dragging, setDragging] = useState<Range | null>(null);
  const anchor = useRef<{ group: string; line: number } | null>(null), drag = useRef<Range | null>(null);
  const latest = useRef(picked);
  latest.current = picked;
  const move = (range: Range) => { drag.current = range; setDragging(range); };
  const handlers = {
    onPointerDown(event: PointerEvent) {
      if (event.button !== 0) return;
      const gutter = (event.target as Element).closest("[data-gutter]"), line = gutter && lineOf(gutter);
      if (!line) return;
      // The number is a handle, not text: nothing gets selected by dragging from it.
      event.preventDefault();
      const at = read(line);
      if (!event.shiftKey || anchor.current?.group !== at.group) anchor.current = at;
      move(span(at.group, anchor.current!.line, at.line));
      // Let go anywhere, also outside the list.
      window.addEventListener("pointerup", () => { const range = drag.current; drag.current = null; setDragging(null); if (range) latest.current(range, true); }, { once: true });
    },
    onPointerOver(event: PointerEvent) {
      if (!drag.current) return;
      const line = lineOf(event.target as Node);
      if (!line || !anchor.current) return;
      const at = read(line);
      if (at.group === anchor.current.group) move(span(at.group, anchor.current.line, at.line));
    },
    onPointerUp(event: PointerEvent) {
      // Let go in the small box, words still marked under it are not picked again.
      if (drag.current || (event.target as Element).closest("[data-say-box]")) return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.toString().trim()) return;
      const start = lineOf(selection.anchorNode), end = lineOf(selection.focusNode);
      if (!start || !end) return;
      const a = read(start), b = read(end);
      if (a.group !== b.group) return;
      anchor.current = a;
      latest.current(span(a.group, a.line, b.line), false);
    },
  };
  return { dragging, handlers };
}
export const within = (range: Range | null, group: string, line: number): boolean => !!range && range.group === group && line >= range.from && line <= range.to;
