/**
 * Words marked in the conversation get a small bar beside them: 复制, and where they are within one sentence, 问这句 with only those words. It comes
 * when the marking is done, and goes with a press elsewhere, Esc or typing. While the list moves (scrolled by hand, or new words coming in) it
 * stays beside what is marked, and is off the page while that is out of sight. The marking itself is left as it is.
 * Mounted in the block the conversation scrolls in, and placed within it, so it never lies over the box below.
 */
import { useEffect, useLayoutEffect, useState } from "react";
import { Quote } from "lucide-react";
import { barButton, barFrame, barHeight, CopyButton } from "./Bar";
import { useChatActions } from "./context";
import { asHtml, asText, cleaned, partsOf, partsOfMarked } from "./copy";
import { saidPointed } from "./quoting";

interface Marked {
  /** The marked words: where they are now says where the bar is. */
  words: Range;
  region: Element;
  /** Null: the words are of more than one sentence, or not all of one. */
  ask: { who: string; at: string | null; quote: string } | null;
  html: string | null;
  text: string;
}

const list = '[role=region][aria-label="对话"]';
/** The strip at the right of the chat where its scrollbar lies. */
const scrollbar = 16;

/** A press on the blank of the chat: nothing can be marked there, and nothing is done by it. */
function onBlank(event: PointerEvent): boolean {
  const on = event.target instanceof Element ? event.target : null, region = on?.closest(list);
  return !!region && event.button === 0 && !event.shiftKey && !event.ctrlKey && event.clientX < region.getBoundingClientRect().right - scrollbar
    && getComputedStyle(on!).userSelect === "none" && !on!.closest("button,a,summary,label,input,textarea,[role=button]");
}

/** The part of the marked words that is within an element; null: none of them are. */
function within(marked: Range, element: Element): Range | null {
  if (!marked.intersectsNode(element)) return null;
  const part = document.createRange();
  part.selectNodeContents(element);
  if (marked.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(marked.startContainer, marked.startOffset);
  if (marked.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(marked.endContainer, marked.endOffset);
  return part.toString().trim() ? part : null;
}

function look(): Marked | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const marked = selection.getRangeAt(0), whole = marked.toString().trim();
  const at = marked.commonAncestorContainer, region = (at instanceof Element ? at : at.parentElement)?.closest(list);
  if (!region || !whole) return null;
  const sentences = [...region.querySelectorAll("[data-said]")].flatMap(element => { const part = within(marked, element); return part ? [{ element, part }] : []; });
  if (!sentences.length) return null;
  const one = sentences.length === 1 && sentences[0]!.part.toString().trim() === whole ? sentences[0]! : null;
  const plain = !!one && one.element.hasAttribute("data-plain");
  const text = plain ? one!.part.toString() : asText(cleaned(partsOf(marked.cloneContents())));
  return {
    words: marked.cloneRange(),
    region,
    ask: one ? { who: one.element.getAttribute("data-who")!, at: one.element.getAttribute("data-at") || null, quote: text } : null,
    html: plain ? null : asHtml(cleaned(partsOfMarked(marked, one?.element ?? region))),
    text,
  };
}

interface Place { top: number; left: number }

/** Above the first marked line in sight while there is room for it, else under the last one; never out of the block. Null: none is in sight. */
function placeBy({ words, region }: Marked): Place | null {
  const view = region.getBoundingClientRect(), frame = region.parentElement!.getBoundingClientRect();
  const seen = [...words.getClientRects()].filter(rect => rect.bottom > view.top && rect.top < view.bottom);
  const first = seen[0], last = seen[seen.length - 1];
  if (!first || !last) return null;
  const top = first.top - view.top >= barHeight + 8 ? first.top - frame.top - barHeight - 6 : last.bottom - frame.top + 6;
  return { top: Math.max(0, Math.min(top, frame.height - barHeight)), left: Math.max(8, Math.min(first.left - frame.left, frame.width - 190)) };
}

export function Picked() {
  const { boxed, askAbout } = useChatActions();
  const [marked, setMarked] = useState<Marked | null>(null), [place, setPlace] = useState<Place | null>(null);
  // The words move with a scroll, with what comes into the list, and as the box under it grows or shrinks: the bar goes with them.
  useLayoutEffect(() => {
    if (!marked) { setPlace(null); return; }
    const again = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) { setMarked(null); return; }
      const next = placeBy(marked);
      setPlace(old => old?.top === next?.top && old?.left === next?.left ? old : next);
    };
    again();
    // Looked at before every paint: a row can grow with nothing in the page changing and nothing scrolling (a picture arrives in it).
    let next = requestAnimationFrame(function follow() { again(); next = requestAnimationFrame(follow); });
    return () => cancelAnimationFrame(next);
  }, [marked]);
  useEffect(() => {
    // A press that leaves the marking as it was (on what cannot be marked) does not bring the bar back.
    let changed = false;
    const none = () => setMarked(null);
    const onBar = (target: EventTarget | null) => target instanceof Element && !!target.closest("[data-picked]");
    // Read once the marking is done, not while it is being dragged.
    const done = (event: Event) => { if (!onBar(event.target)) setTimeout(() => { if (changed) setMarked(look()); }); };
    const begun = (event: PointerEvent) => {
      if (onBar(event.target)) return;
      changed = false; none();
      // Such a press leaves what was marked still marked, and a drag that then begins on those words marks nothing anew: they are let go here.
      if (onBlank(event)) window.getSelection()?.removeAllRanges();
    };
    const moved = () => { changed = true; const selection = window.getSelection(); if (!selection || selection.isCollapsed) none(); };
    const keyed = (event: KeyboardEvent) => {
      if (event.key === "Escape") none();
      else if (!event.metaKey && !event.ctrlKey && (event.key.length === 1 || event.keyCode === 229) && !onBar(event.target)) none();
    };
    const released = (event: KeyboardEvent) => { if (event.shiftKey || event.key === "Shift" || event.metaKey || event.key === "Meta") done(event); };
    document.addEventListener("pointerup", done); document.addEventListener("pointerdown", begun);
    document.addEventListener("selectionchange", moved); document.addEventListener("keydown", keyed, true); document.addEventListener("keyup", released);
    return () => {
      document.removeEventListener("pointerup", done); document.removeEventListener("pointerdown", begun);
      document.removeEventListener("selectionchange", moved); document.removeEventListener("keydown", keyed, true); document.removeEventListener("keyup", released);
    };
  }, []);
  if (!marked || !place) return null;
  return (
    <div data-picked="" role="group" aria-label="选中的字" style={{ ...place }} className={`${barFrame} absolute`}>
      {boxed && marked.ask && <button type="button" onMouseDown={event => event.preventDefault()} className={barButton}
        onClick={() => { askAbout(saidPointed(marked.ask!.who, marked.ask!.at, marked.ask!.quote)); setMarked(null); }}>
        <Quote size={16} aria-hidden="true" />问这句
      </button>}
      <CopyButton read={() => ({ html: marked.html, text: marked.text })} />
    </div>
  );
}
