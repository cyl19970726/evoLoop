/**
 * 今天上线的 (canvas board 79): what was really used today, each with what was seen of it, then what was only closed. A tick stands only for what
 * has a record of real use and nothing left unlooked at since it was out.
 */
import { useEffect } from "react";
import { Check } from "lucide-react";
import type { TaskDetail } from "@evoloop/contracts";
import type { GoalMapTask } from "../../../shared/goal-map";
import { shortDay } from "../../../shared/day";
import { useZone } from "../../data/hooks";
import { placeOf } from "../goals/look";
import { newest } from "../task/model";
import { uncheckedOut } from "./unchecked";

/** `used`: it stands as used by the goal map; the others were closed today and no more is known. `standing` null: the map has not said. */
export interface ShippedItem { id: string; title: string; standing: GoalMapTask | null; used: boolean }

export function Shipped({ items, details, now, onSeen }: { items: ShippedItem[]; details: ReadonlyMap<string, TaskDetail>; now: number; onSeen: (id: string) => void }) {
  return (
    <ul className="overflow-hidden rounded-lg border border-border bg-card">
      {items.map(item => <Row key={item.id} item={item} detail={item.used ? details.get(item.id) : undefined} now={now} onSeen={onSeen} />)}
    </ul>
  );
}

/** `unread`: its record has not come, so nothing is said of whether it was used. */
function Mark({ mark }: { mark: "used" | "unchecked" | "none" | "unread" }) {
  const ring = "flex size-[18px] flex-none items-center justify-center rounded-full border-[1.5px]";
  if (mark === "used") return <span role="img" aria-label="用过了" className={`${ring} border-(--role-green) text-(--role-green)`}><Check size={11} aria-hidden="true" /></span>;
  if (mark === "unchecked") return <span role="img" aria-label="有一条没看成" className={`${ring} border-warning`}><i className="size-[7px] rounded-full bg-warning" /></span>;
  return <span role="img" aria-label={mark === "unread" ? "还没读到" : "没有真用记录"} className={`${ring} ${mark === "unread" ? "border-muted-foreground" : "border-(--role-green)"}`} />;
}

function Row({ item, detail, now, onSeen }: { item: ShippedItem; detail: TaskDetail | undefined; now: number; onSeen: (id: string) => void }) {
  const zone = useZone();
  const last = newest(detail?.completion?.liveUse?.records), unchecked = detail ? uncheckedOut(detail) : null;
  const at = last?.usedAt ?? (item.used ? item.standing?.since : null);
  // A time alone is of today; one used before and only closed today says which day.
  const when = at ? shortDay(at, zone, now) : "";
  // Of a used one, what was seen is in its own record.
  useEffect(() => { if (item.used && !detail) onSeen(item.id); }, [item.used, item.id, detail, onSeen]);
  // Not read yet, nothing is ticked.
  // Of a used one its record is what has to come; of one only closed, the map's word of where it stands.
  const unread = item.used ? !detail : !item.standing;
  const mark = unchecked !== null ? "unchecked" : last ? "used" : unread ? "unread" : "none";
  const words = unchecked ?? last?.seen ?? (unread || !item.standing ? "还没读到" : placeOf(item.standing));
  return (
    <li className="flex min-h-[45px] items-center gap-3 border-t border-border px-3.5 py-2 first:border-t-0">
      <Mark mark={mark} />
      <span className="w-[28%] max-w-[224px] flex-none truncate font-semibold">{item.title}</span>
      <span className={`line-clamp-2 min-w-0 flex-1 text-label [overflow-wrap:anywhere] ${unchecked !== null ? "text-warning" : "text-text-secondary"}`}>{words}</span>
      <span className="w-[44px] flex-none text-right text-caption tabular-nums text-muted-foreground">{when}</span>
    </li>
  );
}
