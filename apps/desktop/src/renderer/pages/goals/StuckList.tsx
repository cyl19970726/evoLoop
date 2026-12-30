/** 卡住的 (canvas board Goals, at the right): what wants something done, each with one thing to press. */
import { ChevronRight } from "lucide-react";
import { useSettles } from "../agent/settle";
import type { Pile } from "../../../shared/goal-map";
import type { Stuck } from "./stuck";

export const stuckWide = 252;
const edge = (place: Pile | null): string => place === "handed_over" ? "border-l-(--role-green)" : place === "rework" ? "border-l-destructive" : place === "stale" ? "border-l-foreground" : place ? "border-l-warning" : "border-l-text-secondary";

interface Presses { onLight: (item: Stuck | null) => void; onTask: (taskId: string) => void; onGoal: (goalId: string) => void }
function Item({ item, lit, onLight, onTask, onGoal }: { item: Stuck; lit: boolean } & Presses) {
  const settles = useSettles();
  return (
    <li ref={settles}>
      <button type="button" aria-pressed={item.taskId || item.goalId ? undefined : lit} onClick={() => item.goalId ? onGoal(item.goalId) : item.taskId ? onTask(item.taskId) : onLight(lit ? null : item)}
        className={`flex w-full flex-col gap-1 rounded-md border border-l-[3px] px-3 py-2.5 text-left transition-colors duration-150 hover:bg-selected ${edge(item.place)} ${lit ? "border-y-primary border-r-primary bg-selected" : "border-y-line-strong border-r-line-strong"}`}>
        <span className="line-clamp-3 text-small font-semibold leading-[1.5]">{item.title}</span>
        {item.more && <span className="text-label text-text-secondary">{item.more}</span>}
        <span className="flex items-center gap-1 text-label">{item.goalId ? "看这个目标" : item.taskId ? "看这件" : lit ? "不点亮了" : "在画布上点亮"}<ChevronRight size={14} aria-hidden="true" className="flex-none" /></span>
      </button>
    </li>
  );
}
export function StuckList({ items, lit, ...presses }: { items: readonly Stuck[]; lit: string | null } & Presses) {
  return (
    <aside aria-label="卡住的" className="absolute inset-y-0 right-0 flex flex-col gap-2.5 overflow-y-auto border-l border-border bg-background px-3.5 py-4" style={{ width: stuckWide }}>
      <h2 className="text-[15px] font-semibold">卡住的</h2>
      {items.length ? <ul className="flex flex-col gap-2.5">{items.map(item => <Item key={item.id} item={item} lit={lit === item.id} {...presses} />)}</ul>
        : <p role="status">没有卡住的</p>}
    </aside>
  );
}
