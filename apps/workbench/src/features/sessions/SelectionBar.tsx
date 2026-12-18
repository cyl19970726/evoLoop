// Selected words bring a bar above them (canvas ChatReader; ChatFlow "引用一段追问"): 引用着问它 puts them above the composer with where they came
// from, 复制 copies them. Used in the reading column and in the conversation itself. The bar leaves when the selection does, or when the text scrolls.
import { useEffect, useRef, useState, type RefObject } from "react";
import { Check, Copy, MessageSquareQuote } from "lucide-react";
import { Button } from "@evoloop/ui";
import type { ReaderQuote } from "./readerModel";

/**
 * The quoted words stay marked in the text until the quote is sent or taken off. Each bar keeps its own mark (styled in packages/ui base.css), so
 * closing the reading column does not clear a mark the conversation set.
 */
export type QuoteMark = "reader-quote" | "said-quote";

/** The heading a selection in a Markdown body sits under, for 引用自 下单规则 · 撤单和退款. */
export function headingBefore(box: HTMLElement | null, range: Range): string {
  if (!box) return "";
  const headings = [...box.querySelectorAll<HTMLElement>(".markdown-body [data-source-level]")];
  return headings.filter(heading => heading.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)?.textContent?.trim() ?? "";
}

export function SelectionBar({ root, mark: quoteMark, sourceOf, quoting, accept, onQuote }: {
  /** The text the bar serves. The bar is drawn in its nearest positioned ancestor, which starts where `root` starts. */
  root: RefObject<HTMLElement | null>;
  mark: QuoteMark;
  /** Where the words came from, from the selection: the document and heading, or who said it and when. */
  sourceOf(range: Range): string;
  /** A quote is waiting above the box: when it goes, so does the mark. */
  quoting: boolean;
  /** Only selections inside what this accepts get the bar (the conversation offers it on what was said, not on the controls around it). */
  accept?: ((node: Node) => boolean) | undefined;
  onQuote(quote: ReaderQuote): void;
}) {
  const [shown, setShown] = useState<{ text: string; top: number; left: number; source: string; range: Range } | null>(null);
  const [copied, setCopied] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!quoting) CSS.highlights?.delete(quoteMark); }, [quoting, quoteMark]);
  useEffect(() => () => { CSS.highlights?.delete(quoteMark); }, [quoteMark]);
  // From the keyboard: with words selected, Tab goes to the bar (it is drawn away from the text, so the normal order would skip it), Esc closes it.
  const open = !!shown;
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (bar.current?.contains(document.activeElement)) { if (event.key === "Escape") { window.getSelection()?.removeAllRanges(); setShown(null); } return; }
      if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      const first = bar.current?.querySelector<HTMLElement>("button");
      if (!first) return;
      event.preventDefault(); first.focus();
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [open]);
  useEffect(() => {
    const read = () => {
      // Moving into the bar from the keyboard keeps the selection's words: the bar stays.
      if (bar.current?.contains(document.activeElement)) return;
      const box = root.current;
      const selection = window.getSelection();
      if (!box || !selection || selection.isCollapsed || selection.rangeCount === 0) { setShown(null); return; }
      const range = selection.getRangeAt(0);
      if (!box.contains(range.commonAncestorContainer) || (accept && !accept(range.commonAncestorContainer))) { setShown(null); return; }
      const text = selection.toString().trim();
      if (!text) { setShown(null); return; }
      const rect = range.getBoundingClientRect();
      const frame = box.getBoundingClientRect();
      // Above the selection, or under it when it starts at the top edge; never outside the frame.
      const above = rect.top - frame.top - 44;
      setShown({ range: range.cloneRange(), text: text.slice(0, 2000), top: above >= 4 ? above : Math.min(rect.bottom - frame.top + 6, frame.height - 44),
        left: Math.min(Math.max(8, rect.right - frame.left - 200), frame.width - 220), source: sourceOf(range) });
      setCopied(false);
    };
    const settle = () => window.setTimeout(read, 0);
    document.addEventListener("selectionchange", settle);
    // The words move when the text scrolls: the bar follows them (or goes, when they leave the frame).
    const box = root.current;
    box?.addEventListener("scroll", settle, { passive: true });
    return () => { document.removeEventListener("selectionchange", settle); box?.removeEventListener("scroll", settle); };
  }, [root, sourceOf, accept]);
  if (!shown) return null;
  const quote = () => {
    onQuote({ source: shown.source, text: shown.text });
    if (typeof Highlight !== "undefined" && CSS.highlights) CSS.highlights.set(quoteMark, new Highlight(shown.range));
    window.getSelection()?.removeAllRanges(); setShown(null);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(shown.text); setCopied(true); } catch { /* still selected */ } };
  return <div ref={bar} role="toolbar" aria-label="选中的文字" data-reader-selection="" style={{ top: shown.top, left: shown.left }}
    className="absolute z-30 flex items-center gap-1 rounded-lg border border-line-strong bg-raised p-1 shadow-(--shadow-popover) animate-in fade-in-0 zoom-in-95 duration-(--duration-fast) motion-reduce:animate-none"
    onPointerDown={event => event.preventDefault()}>
    <Button variant="primary" size="compact" onClick={quote} data-reader-quote=""><MessageSquareQuote aria-hidden="true" />引用着问它</Button>
    <Button variant="ghost" size="compact" onClick={() => void copy()}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "已复制" : "复制"}</Button>
  </div>;
}
