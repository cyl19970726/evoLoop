/**
 * One Task that waits for the person, as a small row under 等你: its name, what is asked for, and since when. It is not answered here: a
 * press opens its page. One that no longer waits keeps its place and says where it stands now.
 */
import { Check, Minus } from "lucide-react";
import { useSettles } from "../agent/settle";

export interface TaskRow {
  title: string;
  /** Null: not read, or the record does not show it. */
  asked: string | null;
  waited: string;
  /** It no longer waits here: what is said in place of the two above. `moved`: somebody did something with it. */
  gone: { words: string; moved: boolean } | null;
}

/** It asks for its Task's record once it comes near the view. */
const whenSeen = (onSeen: () => void) => (element: Element | null) => {
  if (!element) return undefined;
  const observer = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) { observer.disconnect(); onSeen(); } }, { rootMargin: "200px" });
  observer.observe(element);
  return () => observer.disconnect();
};

export function TaskItem({ id, row, onOpen, onSeen }: { id: string; row: TaskRow; onOpen: (keyboard: boolean) => void; onSeen: () => void }) {
  const settles = useSettles(), seen = row.asked || row.gone ? undefined : whenSeen(onSeen);
  return (
    <li ref={settles} className="min-w-0 max-w-[380px] flex-[1_1_260px]">
      <button ref={seen} type="button" data-task={id} onClick={event => onOpen(event.detail === 0)} className="flex h-[42px] w-full items-center gap-2.5 rounded-lg border border-border px-3 text-left transition-colors duration-150 hover:bg-selected">
        {!row.gone ? <span aria-hidden="true" className="size-[7px] flex-none rounded-full bg-warning" />
          : row.gone.moved ? <Check size={14} aria-hidden="true" className="flex-none text-(--role-green)" /> : <Minus size={14} aria-hidden="true" className="flex-none text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate text-label font-semibold">{row.title}</span>
        <span className="flex-none text-caption text-muted-foreground">{row.gone ? row.gone.words : [row.asked, row.waited].filter(Boolean).join(" · ")}</span>
      </button>
    </li>
  );
}
