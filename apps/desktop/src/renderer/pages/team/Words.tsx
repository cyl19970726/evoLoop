/** Somebody's own words, of any length: the beginning, and all of it when asked for. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Markdown } from "../agent/Markdown";

/** `marked`: written with marks, as what is handed in is; then it is folded by its height, after four lines. */
export function Words({ children, marked = false }: { children: string; marked?: boolean }) {
  const [whole, setWhole] = useState(false), [cut, setCut] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = box.current;
    if (!element || whole) return;
    const look = () => setCut(element.scrollHeight > element.clientHeight + 1), watching = new ResizeObserver(look);
    watching.observe(element); look();
    return () => watching.disconnect();
  }, [children, whole]);
  const words: ReactNode = marked ? <Markdown source={children} /> : children;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {/* The keyboard may come to a link further down: it is not left behind the fold. */}
      <div ref={box} onFocus={cut ? () => setWhole(true) : undefined}
        className={`w-full select-text text-pretty [overflow-wrap:anywhere] ${marked ? whole ? "" : `max-h-[4lh] overflow-hidden ${cut ? "[mask-image:linear-gradient(#000_65%,transparent)]" : ""}` : `whitespace-pre-wrap ${whole ? "" : "line-clamp-6"}`}`}>{words}</div>
      {(cut || whole) && <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className="-mx-1.5 rounded-sm px-1.5 text-label text-text-secondary hover:text-foreground">{whole ? "收起" : "看全部"}</button>}
    </div>
  );
}
