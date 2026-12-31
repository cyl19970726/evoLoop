import { useState, type ReactNode } from "react";
import { LineIcon } from "./icons";

/** The 48px line at the top of the middle: what this is, how it is, and on the right what can be done. It also moves the window. */
export function PageHead({ title, back, arrow = false, children, actions, long = false, wraps = false }: { title: string; /** For a page opened from another one: its name, and the way back. */ back?: { name: string; go: () => void };
  /** The way back is the arrow alone, and the title has the rest (canvas board 141). */ arrow?: boolean; children?: ReactNode; actions?: ReactNode;
  /** The title is somebody's own words, of any length: cut to one line, and all of it when pressed. What stands beside it keeps its room. */
  long?: boolean;
  /** What stands in it may not fit a narrow window: what can be done goes on a second line rather than over the rest. */
  wraps?: boolean }) {
  const [whole, setWhole] = useState(false);
  return (
    <header className={`window-drag flex flex-none items-center gap-3 border-b border-border px-5 ${wraps ? "min-h-12 flex-wrap gap-y-2 py-[5px]" : whole ? "min-h-12 py-2" : "h-12"}`}>
      {back && <div className="flex min-w-0 flex-none items-center gap-2 text-text-secondary">
        <button type="button" aria-label={`回到${back.name}`} title={arrow ? `回到${back.name}` : undefined} onClick={back.go} className={`window-still -ml-2 flex h-8 items-center rounded-md transition-colors duration-150 hover:bg-selected hover:text-foreground ${arrow ? "w-8 justify-center" : "max-w-[240px] gap-1.5 px-2"}`}>
          <LineIcon name="back" />{!arrow && <span className="truncate">{back.name}</span>}
        </button>
        {!arrow && <span aria-hidden="true" className="text-muted-foreground">/</span>}
      </div>}
      <h1 className={`${wraps ? "flex-none" : "min-w-0"} font-semibold`}>{long
        ? <button type="button" title={title} aria-expanded={whole} onClick={() => setWhole(!whole)} className={`window-still block max-w-full rounded-md text-left hover:bg-selected ${whole ? "whitespace-normal [overflow-wrap:anywhere]" : "truncate"}`}>{title}</button>
        : <span className="block truncate">{title}</span>}</h1>
      <div className={`flex ${wraps ? "min-w-fit" : "min-w-0"} flex-1 items-center gap-2 text-label text-text-secondary ${long ? "[&:has(>*)]:min-w-[min(220px,30%)]" : ""}`}>{children}</div>
      {actions && <div className={`window-still flex flex-none items-center gap-1 ${wraps ? "ml-auto" : ""}`}>{actions}</div>}
    </header>
  );
}
