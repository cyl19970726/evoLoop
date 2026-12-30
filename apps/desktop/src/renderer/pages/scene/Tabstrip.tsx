/** The tabs of the right half: where they do not all fit, it says on which side there are more, and takes one there. */
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

const bring = (box: HTMLDivElement) => box.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });

export function Tabstrip({ label, chosen, children }: { label: string; /** The tab that is turned to: it is brought into sight. */ chosen: string; children: ReactNode }) {
  const [before, setBefore] = useState(false), [under, setUnder] = useState(false), moved = useRef<HTMLDivElement | null>(null);
  // Moved along by the person's own hand since this tab was turned to: what grows or shrinks afterwards does not take the row back.
  const theirs = useRef(false);
  const watch = useCallback((box: HTMLDivElement | null) => {
    moved.current = box; if (!box) return;
    const look = () => { setBefore(box.scrollLeft > 1); setUnder(box.scrollLeft + box.clientWidth < box.scrollWidth - 1); };
    // A tab can grow after one was turned to, when a number on it arrives, and push that one out of sight.
    const sizes = new ResizeObserver(() => { if (!theirs.current) bring(box); look(); });
    // Only a row that does not all fit is one the person can move.
    const rolls = () => box.scrollWidth > box.clientWidth + 1;
    // Sideways only: the wheel turned up and down does not move the row.
    const wheel = (event: WheelEvent) => { if (rolls() && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) theirs.current = true; };
    // The keyboard gone to another tab has brought that one into sight.
    const focus = (event: FocusEvent) => { if (rolls() && (event.target as Element).getAttribute("aria-selected") !== "true") theirs.current = true; };
    sizes.observe(box); sizes.observe(box.firstElementChild!); box.addEventListener("scroll", look, { passive: true });
    box.addEventListener("wheel", wheel, { passive: true }); box.addEventListener("focusin", focus);
    return () => { sizes.disconnect(); box.removeEventListener("scroll", look); box.removeEventListener("wheel", wheel); box.removeEventListener("focusin", focus); };
  }, []);
  useEffect(() => { theirs.current = false; if (moved.current) bring(moved.current); }, [chosen]);
  const go = (way: 1 | -1) => {
    const box = moved.current!;
    theirs.current = true;
    box.scrollBy({ left: way * Math.max(64, box.clientWidth - 64), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };
  return (
    <div className="window-still relative flex min-w-0">
      <div ref={watch} className="flex min-w-0 scroll-px-8 overflow-x-auto [scrollbar-width:none]">
        <div role="tablist" aria-label={label} className="flex flex-none">{children}</div>
      </div>
      {before && <More side="left" onGo={() => go(-1)} />}
      {under && <More side="right" onGo={() => go(1)} />}
    </div>
  );
}

/** Not a stop for the keyboard: it comes to every tab, and each brings itself into sight. */
function More({ side, onGo }: { side: "left" | "right"; onGo: () => void }) {
  const Icon = side === "left" ? ChevronLeft : ChevronRight, words = side === "left" ? "左边还有" : "右边还有";
  return (
    <span className={`absolute inset-y-0 flex items-center ${side === "left" ? "left-0 bg-linear-to-r pr-3" : "right-0 bg-linear-to-l pl-3"} from-background from-60% to-transparent`}>
      <button type="button" tabIndex={-1} aria-label={words} title={words} onClick={onGo}
        className="flex size-6 items-center justify-center rounded-full border border-line-strong bg-raised text-foreground hover:bg-selected"><Icon size={16} aria-hidden="true" /></button>
    </span>
  );
}
