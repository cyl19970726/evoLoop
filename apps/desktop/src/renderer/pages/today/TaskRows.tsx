/**
 * One Task that waits for the person, as a small row under 等你: its name, what is asked for, and since when. It is not answered here: a
 * press opens its page. One that no longer waits keeps its place and shows where it stands now: each place with its own mark and word.
 */
import { Check, Minus, RotateCcw, X } from "lucide-react";
import type { TaskPlace } from "../../../shared/goal-map";
import { useSettles } from "../agent/settle";
import { ink, mark } from "../goals/look";
import "../goals/goals.css";

export interface TaskRow {
  title: string;
  /** Null: not read, or the record does not show it. */
  asked: string | null;
  waited: string;
  /** It no longer waits here: what is said in place of the two above. `place`: where it stands now; null: that is not what took it off. */
  gone: { place: TaskPlace | null; words: string } | null;
}

/** Only what was really used gets the tick (goals/look.ts). Sent back and cancelled have a sign of their own, the others the canvas's mark. */
function Sign({ place }: { place: TaskPlace | null }) {
  if (place === null) return <Minus size={14} aria-hidden="true" className="flex-none text-muted-foreground" />;
  if (place === "used") return <Check size={14} aria-hidden="true" className="flex-none text-(--role-green)" />;
  if (place === "rework") return <RotateCcw size={13} aria-hidden="true" className="flex-none text-destructive" />;
  if (place === "cancelled") return <X size={14} aria-hidden="true" className="flex-none text-muted-foreground" />;
  return <span aria-hidden="true" className={`size-[9px] flex-none rounded-full border ${mark[place]}`} />;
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
        {row.gone ? <Sign place={row.gone.place} /> : <span aria-hidden="true" className="size-[7px] flex-none rounded-full bg-warning" />}
        {/* The name has its room first, so that which Task it is can be told; what is said on the right gives way. */}
        {/* One that no longer waits is greyed: it is not in the number above. */}
        <span className={`min-w-[8em] flex-1 basis-0 truncate text-label font-semibold ${row.gone ? "text-muted-foreground" : ""} ${row.gone?.place === "cancelled" ? "line-through" : ""}`}>{row.title}</span>
        <span className={`min-w-0 truncate text-caption ${row.gone?.place ? ink[row.gone.place] : "text-muted-foreground"}`}>{row.gone ? row.gone.words : [row.asked, row.waited].filter(Boolean).join(" · ")}</span>
      </button>
    </li>
  );
}
