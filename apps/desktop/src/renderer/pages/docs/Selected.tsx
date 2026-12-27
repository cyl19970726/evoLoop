/**
 * Words marked in a document get a small bar above them: 说一句 takes them to the box beside, 变成任务 takes them there with the sentence that asks
 * for it. Nothing is sent by either. The bar is placed within what it lies on, so it goes with a scroll, and goes with Esc or a new marking.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { MessageSquare, SquareCheck } from "lucide-react";
import type { Marked } from "../../../shared/docs";
import { barButton, barFrame, barHeight } from "../agent/Bar";

interface Bar { picked: Marked; top: number; left: number }
const barWidth = 190;

function look(region: Element | null, revisionId: string): Bar | null {
  const selection = window.getSelection(), words = selection && !selection.isCollapsed && selection.rangeCount ? selection.toString().trim() : "";
  if (!region || !words) return null;
  const range = selection!.getRangeAt(0);
  if (!region.contains(range.commonAncestorContainer)) return null;
  const frame = region.getBoundingClientRect(), first = range.getClientRects()[0] ?? range.getBoundingClientRect(), above = first.top - frame.top - barHeight - 6;
  return { picked: { words, revisionId }, top: above >= 0 ? above : range.getBoundingClientRect().bottom - frame.top + 6, left: Math.max(0, Math.min(first.left - frame.left, frame.width - barWidth)) };
}

export function Selected({ region, revisionId, onSay, onTask }: { region: RefObject<Element | null>; /** Of the words on screen. */ revisionId: string; onSay: (picked: Marked) => void; onTask: (picked: Marked) => void }) {
  const [marked, setMarked] = useState<Bar | null>(null), shown = useRef(false), reading = useRef(revisionId);
  shown.current = marked !== null;
  reading.current = revisionId;
  useEffect(() => {
    // Read once the marking is done, not while it is being dragged.
    let held = false;
    const onBar = (target: EventTarget | null) => target instanceof Element && !!target.closest("[data-picked]");
    const read = () => setMarked(look(region.current, reading.current));
    const down = (event: PointerEvent) => { if (!onBar(event.target)) { held = true; setMarked(null); } };
    const up = (event: PointerEvent) => { held = false; if (!onBar(event.target)) setTimeout(read); };
    const changed = () => { if (!held) read(); };
    const keyed = (event: KeyboardEvent) => { if (event.key === "Escape" && shown.current) { event.preventDefault(); window.getSelection()?.removeAllRanges(); setMarked(null); } };
    document.addEventListener("pointerdown", down); document.addEventListener("pointerup", up);
    document.addEventListener("selectionchange", changed); document.addEventListener("keydown", keyed);
    return () => {
      document.removeEventListener("pointerdown", down); document.removeEventListener("pointerup", up);
      document.removeEventListener("selectionchange", changed); document.removeEventListener("keydown", keyed);
    };
  }, [region]);
  if (!marked) return null;
  const press = (then: (picked: Marked) => void) => () => { then(marked.picked); window.getSelection()?.removeAllRanges(); setMarked(null); };
  return (
    <div data-picked="" role="group" aria-label="选中的字" style={{ top: marked.top, left: marked.left }} className={`${barFrame} absolute`}>
      <button type="button" onMouseDown={event => event.preventDefault()} onClick={press(onSay)} className={barButton}><MessageSquare size={13} aria-hidden="true" />说一句</button>
      <button type="button" onMouseDown={event => event.preventDefault()} onClick={press(onTask)} className={barButton}><SquareCheck size={13} aria-hidden="true" />变成任务</button>
    </div>
  );
}
