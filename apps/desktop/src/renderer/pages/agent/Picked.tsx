/**
 * Words marked in the conversation get a small bar beside them: 复制, and where they are within one sentence, 问这句 with only those words. It comes
 * when the marking is done, and goes with a press elsewhere, a scroll, Esc or typing. The marking itself is left as it is.
 * Mounted in the block the conversation scrolls in, and placed within it, so it never lies over the box below.
 */
import { useEffect, useState, type CSSProperties } from "react";
import { Quote } from "lucide-react";
import { barButton, barFrame, CopyButton } from "./Bar";
import { useChatActions } from "./context";
import { asHtml, asText, cleaned, partsOf, partsOfMarked } from "./copy";
import { saidPointed } from "./quoting";

interface Marked {
  place: CSSProperties;
  /** Null: the words are of more than one sentence, or not all of one. */
  ask: { who: string; at: string | null; quote: string } | null;
  html: string | null;
  text: string;
}

const list = '[role=region][aria-label="对话"]';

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
  const rects = marked.getClientRects(), first = rects[0] ?? marked.getBoundingClientRect(), last = rects[rects.length - 1] ?? first;
  // Above the first marked line while that leaves it in sight, else under the last; never out of the block.
  const frame = region.parentElement!.getBoundingClientRect(), above = first.top - region.getBoundingClientRect().top >= 40;
  const top = above ? first.top - frame.top - 38 : last.bottom - frame.top + 6;
  return {
    place: { top: Math.max(0, Math.min(top, frame.height - 32)), left: Math.max(8, Math.min(first.left - frame.left, frame.width - 190)) },
    ask: one ? { who: one.element.getAttribute("data-who")!, at: one.element.getAttribute("data-at") || null, quote: text } : null,
    html: plain ? null : asHtml(cleaned(partsOfMarked(marked, one?.element ?? region))),
    text,
  };
}

export function Picked() {
  const { boxed, askAbout } = useChatActions();
  const [marked, setMarked] = useState<Marked | null>(null);
  useEffect(() => {
    // A press that leaves the marking as it was (on what cannot be marked) does not bring the bar back.
    let changed = false;
    const none = () => setMarked(null);
    const onBar = (target: EventTarget | null) => target instanceof Element && !!target.closest("[data-picked]");
    // Read once the marking is done, not while it is being dragged.
    const done = (event: Event) => { if (!onBar(event.target)) setTimeout(() => { if (changed) setMarked(look()); }); };
    const begun = (event: Event) => { if (!onBar(event.target)) { changed = false; none(); } };
    const moved = () => { changed = true; const selection = window.getSelection(); if (!selection || selection.isCollapsed) none(); };
    const keyed = (event: KeyboardEvent) => {
      if (event.key === "Escape") none();
      else if (!event.metaKey && !event.ctrlKey && (event.key.length === 1 || event.keyCode === 229) && !onBar(event.target)) none();
    };
    const released = (event: KeyboardEvent) => { if (event.shiftKey || event.key === "Shift" || event.metaKey || event.key === "Meta") done(event); };
    document.addEventListener("pointerup", done); document.addEventListener("pointerdown", begun);
    document.addEventListener("selectionchange", moved); document.addEventListener("keydown", keyed, true); document.addEventListener("keyup", released);
    document.addEventListener("scroll", none, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerup", done); document.removeEventListener("pointerdown", begun);
      document.removeEventListener("selectionchange", moved); document.removeEventListener("keydown", keyed, true); document.removeEventListener("keyup", released);
      document.removeEventListener("scroll", none, { capture: true });
    };
  }, []);
  if (!marked) return null;
  return (
    <div data-picked="" role="group" aria-label="选中的字" style={marked.place} className={`${barFrame} absolute`}>
      {boxed && marked.ask && <button type="button" onMouseDown={event => event.preventDefault()} className={barButton}
        onClick={() => { askAbout(saidPointed(marked.ask!.who, marked.ask!.at, marked.ask!.quote)); setMarked(null); }}>
        <Quote size={13} aria-hidden="true" />问这句
      </button>}
      <CopyButton read={() => ({ html: marked.html, text: marked.text })} />
    </div>
  );
}
