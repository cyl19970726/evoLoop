/** The tabs of the right half: where they do not all fit, it says on which side there are more, and takes one there. */
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

export function Tabstrip({ label, chosen, children }: { label: string; /** The tab that is turned to: it is brought into sight. */ chosen: string; children: ReactNode }) {
  const [before, setBefore] = useState(false), [under, setUnder] = useState(false), moved = useRef<HTMLDivElement | null>(null);
  const watch = useCallback((box: HTMLDivElement | null) => {
    moved.current = box; if (!box) return;
    const look = () => { setBefore(box.scrollLeft > 1); setUnder(box.scrollLeft + box.clientWidth < box.scrollWidth - 1); }, sizes = new ResizeObserver(look);
    sizes.observe(box); sizes.observe(box.firstElementChild!); box.addEventListener("scroll", look, { passive: true });
    return () => { sizes.disconnect(); box.removeEventListener("scroll", look); };
  }, []);
  useEffect(() => { moved.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [chosen]);
  const go = (way: 1 | -1) => {
    const box = moved.current!;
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
        className="flex size-6 items-center justify-center rounded-full border border-line-strong bg-raised text-foreground hover:bg-selected"><Icon size={14} aria-hidden="true" /></button>
    </span>
  );
}
