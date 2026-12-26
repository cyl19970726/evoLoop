/**
 * 今天上线的 (canvas board 79): what was really used today, each with what was seen of it, then what was only closed. A tick stands only for what
 * has a record of real use and no condition left unlooked at, before it went out or since; one of either kind with such a condition has the dot and
 * says which. A row opens its Task.
 *
 * The rows share their columns: the names are given what the longest of them needs, up to half, and both texts run to two lines before being cut.
 * In a list narrower than 1060 the name stands over what was seen: side by side, a name that takes its half would leave too little for a long
 * sentence to be whole in two lines.
 */
import { useEffect } from "react";
import { Check } from "lucide-react";
import type { TaskDetail } from "@evoloop/contracts";
import type { GoalMapTask } from "../../../shared/goal-map";
import { shortDay } from "../../../shared/day";
import { useZone } from "../../data/hooks";
import { placeOf } from "../goals/look";
import { newest } from "../task/model";
import { unseenOf } from "./unchecked";

/** `used`: it stands as used by the goal map; the others were closed today and no more is known. `standing` null: the map has not said. */
export interface ShippedItem { id: string; title: string; standing: GoalMapTask | null; used: boolean }

interface Shared { now: number; onSeen: (id: string) => void; onOpen: (id: string, keyboard: boolean) => void }

export function Shipped({ items, details, ...shared }: { items: ShippedItem[]; details: ReadonlyMap<string, TaskDetail> } & Shared) {
  return (
    <ul className="@container grid grid-cols-[auto_fit-content(50%)_minmax(0,1fr)_auto] gap-x-3 overflow-hidden rounded-lg border border-border bg-card">
      {items.map(item => <Row key={item.id} item={item} detail={details.get(item.id)} {...shared} />)}
    </ul>
  );
}

/**
 * Told apart by shape as much as by colour: a tick, a dot in a yellow ring, an empty grey ring, and for one whose record has not come, of which
 * nothing is said, a small grey dot and no ring.
 */
function Mark({ mark, several }: { mark: "used" | "unchecked" | "none" | "unread"; /** More than one condition was not looked at. */ several: boolean }) {
  const ring = "flex size-[18px] flex-none items-center justify-center rounded-full border-[1.5px]";
  if (mark === "used") return <span role="img" aria-label="用过了" className={`${ring} border-(--role-green) text-(--role-green)`}><Check size={11} aria-hidden="true" /></span>;
  if (mark === "unchecked") return <span role="img" aria-label={several ? "有几条没看成" : "有一条没看成"} className={`${ring} border-warning`}><i className="size-[7px] rounded-full bg-warning" /></span>;
  if (mark === "unread") return <span role="img" aria-label="还没读到" className="flex size-[18px] flex-none items-center justify-center"><i className="size-[6px] rounded-full bg-muted-foreground" /></span>;
  return <span role="img" aria-label="没有真用记录" className={`${ring} border-muted-foreground`} />;
}

/** Which condition, where there is more than one; of several, how many and which of them the words are of. With no words it ends at 没看成. */
function saidUnseen({ count, number, of, words }: NonNullable<ReturnType<typeof unseenOf>>): string {
  if (count > 1) return words ? `${count} 条没看成。第 ${number} 条：${words}` : `${count} 条没看成`;
  const which = of > 1 ? `第 ${number} 条没看成` : "没看成";
  return words ? `${which}：${words}` : which;
}

function Row({ item, detail, now, onSeen, onOpen }: { item: ShippedItem; detail: TaskDetail | undefined } & Shared) {
  const zone = useZone();
  // A record of use counts only of one that stands as used: of one only closed, the last may say it did not serve.
  const last = item.used ? newest(detail?.completion?.liveUse?.records) : undefined, unseen = detail ? unseenOf(detail) : null;
  const at = last?.usedAt ?? (item.used ? item.standing?.since : null);
  // A time alone is of today; one used before and only closed today says which day.
  const when = at ? shortDay(at, zone, now) : "";
  // What was seen, and what could not be, is in each one's own record.
  useEffect(() => { if (!detail) onSeen(item.id); }, [item.id, detail, onSeen]);
  // Not read yet, nothing is ticked, and one only closed keeps the empty ring.
  // Of a used one its record is what has to come; of one only closed, the map's word of where it stands.
  const unread = item.used ? !detail : !item.standing;
  const mark = unseen ? "unchecked" : last ? "used" : unread ? "unread" : "none";
  const words = unseen ? saidUnseen(unseen) : last?.seen ?? (unread || !item.standing ? "还没读到" : placeOf(item.standing));
  return (
    <li className="col-span-4 grid grid-cols-subgrid border-t border-border first:border-t-0">
      <button type="button" data-shipped={item.id} onClick={event => onOpen(item.id, event.detail === 0)}
        className="col-span-4 grid min-h-[45px] grid-cols-subgrid items-center px-3.5 py-2 text-left transition-colors duration-150 hover:bg-selected">
        <span className="flex @max-[1060px]:row-span-2"><Mark mark={mark} several={!!unseen && unseen.count > 1} /></span>
        <span className="line-clamp-2 min-w-0 text-pretty pr-2 font-semibold [overflow-wrap:anywhere] @max-[1060px]:col-span-2">{item.title}</span>
        <span className={`line-clamp-2 min-w-0 text-label [overflow-wrap:anywhere] @max-[1060px]:col-span-2 @max-[1060px]:col-start-2 ${unseen ? "text-warning" : "text-text-secondary"}`}>{words}</span>
        <span className="w-[44px] text-right text-caption tabular-nums text-muted-foreground @max-[1060px]:col-start-4 @max-[1060px]:row-start-1">{when}</span>
      </button>
    </li>
  );
}
