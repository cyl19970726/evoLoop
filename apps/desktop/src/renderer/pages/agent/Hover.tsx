/**
 * A sentence of the conversation, the person's or the agent's. Stayed on with the pointer, or reached with the keyboard, it gets a small bar at its
 * top: 问这句, 复制, and when it was said. The bar is not on the page until then, lies over what is around it and takes no room, so no row changes
 * height. It goes with the pointer, with any scrolling, with Esc, with typing, and while words are marked. The one the keyboard stands on stays
 * through a scroll: reaching it may be what scrolled.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Quote } from "lucide-react";
import { useZone } from "../../data/hooks";
import { readTime } from "../../../shared/day";
import { barButton, barFrame, CopyButton } from "./Bar";
import { useChatActions } from "./context";
import { asHtml, asText, cleaned, partsOf } from "./copy";
import { saidPointed } from "./quoting";

const dwell = 450;

/** `formatted`: it is drawn from Markdown, and copied as it is drawn; otherwise `source` is all there is to it. */
export function Sentence({ who, at, source, formatted, children }: { who: string; at: string | null; source: string; formatted: boolean; children: ReactNode }) {
  const { boxed, askAbout } = useChatActions(), zone = useZone();
  const root = useRef<HTMLDivElement>(null), timer = useRef<number | undefined>(undefined);
  // Put away by what was done with it: it does not come back until the pointer has left and returned.
  const shut = useRef(false);
  const [scrolled, setScrolled] = useState(0);
  const [rested, setRested] = useState(false), [keyed, setKeyed] = useState(false), shown = rested || keyed;
  const [place, setPlace] = useState<CSSProperties>({});
  const when = at ? readTime(at, zone) : "";

  const still = () => { clearTimeout(timer.current); timer.current = undefined; };
  const drop = () => { still(); setRested(false); };
  const gone = () => { drop(); setKeyed(false); };
  const putAway = () => { shut.current = true; gone(); };
  const wait = () => {
    if (rested || shut.current || timer.current !== undefined) return;
    timer.current = window.setTimeout(() => { timer.current = undefined; if (!window.getSelection()?.toString()) setRested(true); }, dwell);
  };

  // Whatever scrolls, what the pointer is on moves away from under it; words being marked are what is being done.
  useEffect(() => {
    const marked = () => { if (window.getSelection()?.toString()) gone(); };
    document.addEventListener("scroll", drop, { capture: true, passive: true });
    document.addEventListener("selectionchange", marked);
    return () => { still(); document.removeEventListener("scroll", drop, { capture: true }); document.removeEventListener("selectionchange", marked); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!shown) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); putAway(); }
      // Typing begins: from anywhere but the bar, which takes Enter and Space as its own.
      else if (!event.metaKey && !event.ctrlKey && (event.key.length === 1 || event.keyCode === 229) && !root.current?.contains(event.target as Node)) gone();
    };
    // Only the one whose bar is up counts scrolls, to take its place again.
    const moved = () => setScrolled(value => value + 1);
    document.addEventListener("keydown", key, true);
    document.addEventListener("scroll", moved, { capture: true, passive: true });
    return () => { document.removeEventListener("keydown", key, true); document.removeEventListener("scroll", moved, { capture: true }); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  // Above the block, never over its first line; with no room there, below it; and where its top has been scrolled past, at what is in sight.
  useLayoutEffect(() => {
    const element = root.current;
    if (!shown || !element) return;
    const top = element.getBoundingClientRect().top, edge = element.closest('[role=region][aria-label="对话"]')?.getBoundingClientRect().top ?? 0;
    setPlace(top - edge >= 26 ? { bottom: "calc(100% - 8px)" } : top < edge ? { top: edge - top + 4 } : { top: "calc(100% - 8px)" });
  }, [shown, scrolled]);

  /** What it says, as words and, where it is drawn, as formatted. */
  const read = (): { html: string | null; text: string } => {
    const drawn = formatted ? root.current?.querySelector("[data-words], section .select-text") : null;
    if (!drawn) return { html: null, text: source };
    const parts = cleaned(partsOf(drawn));
    return { html: asHtml(parts), text: asText(parts) };
  };

  // The wait is counted from a move onto it: what comes under a pointer that lies still (after a scroll, or when a bar is put away) does not count.
  return (
    <div ref={root} data-said="" data-who={who} data-at={when} {...formatted ? {} : { "data-plain": "" }} tabIndex={0}
      onPointerMove={event => { if (event.buttons) drop(); else wait(); }} onPointerLeave={() => { shut.current = false; drop(); }}
      onPointerDown={event => { if (!(event.target as HTMLElement).closest("[data-bar]")) drop(); }}
      onFocus={event => { if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) setKeyed(true); }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setKeyed(false); }}
      className={`relative -mx-3 flow-root rounded-lg px-3 ${shown ? "bg-field" : ""}`}>
      {/* First in the page, so Tab goes to it before it goes into the words. */}
      {shown && (
        <div data-bar="" role="group" aria-label="这句话" style={place} className={`${barFrame} absolute right-0`}>
          {boxed && <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { askAbout(saidPointed(who, when || null, read().text)); putAway(); }} className={barButton}>
            <Quote size={13} aria-hidden="true" />问这句
          </button>}
          <CopyButton read={read} />
          {when && <time className="flex-none px-1.5 text-caption text-muted-foreground" dateTime={at!}>{when}</time>}
        </div>
      )}
      {children}
    </div>
  );
}
