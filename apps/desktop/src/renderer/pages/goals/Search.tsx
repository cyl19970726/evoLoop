/** Finds a Task by its name. On the canvas what is found is lit up and listed here; the list shows only what is found. */
import { useEffect, useRef, useState } from "react";
import { Search as Glass, X } from "lucide-react";
import type { GoalMapTask } from "../../../shared/goal-map";
import { colourOf, mark, placeOf } from "./look";

const mostShown = 8;
export function Search({ value, onValue, found, onTask }: { value: string | null; /** Null: not looking for anything. */ onValue: (value: string | null) => void; /** Null: they are shown elsewhere. */ found: readonly GoalMapTask[] | null; onTask: (task: GoalMapTask) => void }) {
  const box = useRef<HTMLInputElement>(null), [at, setAt] = useState(0);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key === "f") { event.preventDefault(); onValue(value ?? ""); box.current?.select(); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [value, onValue]);
  const press = "flex size-8 flex-none items-center justify-center rounded-md text-text-secondary transition-colors duration-150 hover:bg-selected hover:text-foreground";
  if (value === null) return <button type="button" aria-label="搜索任务" title="搜索任务  ⌘F" onClick={() => onValue("")} className={press}><Glass size={16} aria-hidden="true" /></button>;
  const listed = found?.slice(0, mostShown) ?? [], here = Math.min(at, listed.length - 1);
  return (
    <div className="relative flex h-8 w-[180px] min-[1100px]:w-[240px] items-center gap-2 rounded-md border border-line-strong bg-field pl-2.5 focus-within:border-text-secondary">
      <Glass size={14} aria-hidden="true" className="flex-none text-muted-foreground" />
      <input ref={box} autoFocus aria-label="搜索任务" value={value} onChange={event => { setAt(0); onValue(event.target.value); }} className="min-w-0 flex-1 bg-transparent text-label outline-none"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onValue(null); }
          else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setAt(Math.max(0, Math.min(listed.length - 1, here + (event.key === "ArrowDown" ? 1 : -1)))); }
          else if (event.key === "Enter" && listed[here]) { event.preventDefault(); onTask(listed[here]); }
        }} />
      <button type="button" aria-label="不找了" onClick={() => onValue(null)} className="flex size-7 flex-none items-center justify-center text-text-secondary hover:text-foreground"><X size={14} aria-hidden="true" /></button>
      {found && value.trim() && (
        <div className="absolute right-0 top-[calc(100%+6px)] z-10 w-[380px] overflow-hidden rounded-lg border border-line-strong bg-card py-1 shadow-lg">
          {!found.length && <p role="status" className="px-3 py-2 text-label text-text-secondary">没有这样的任务</p>}
          {listed.map((task, n) => (
            <button key={task.id} type="button" onClick={() => onTask(task)} onPointerMove={() => setAt(n)} className={`flex h-9 w-full items-center gap-2.5 px-3 text-left text-label ${n === here ? "bg-selected" : ""}`}>
              <span aria-hidden="true" className={`size-[9px] flex-none rounded-[2px] border-[1.5px] ${mark[colourOf(task)]}`} /><span className="min-w-0 flex-1 truncate">{task.title}</span><span className="flex-none text-text-secondary">{placeOf(task)}</span>
            </button>
          ))}
          {found.length > listed.length && <p className="px-3 py-2 text-label text-text-secondary">还有 {found.length - listed.length} 件</p>}
        </div>
      )}
    </div>
  );
}
