/** The column at the left of an opened document (canvas board 45): the others under the same tab. */
import { useEffect, useRef } from "react";
import { ago, dayWords, firstWords, withoutTitle, type DocRow, type sameKind } from "../../../shared/docs";
import { useZone } from "../../data/hooks";
import { Mark } from "./Card";
import { useBody, useNear } from "./read";

/** One of them: a daily report by its day and how it begins, anything else by its title and when it last changed. */
function Row({ row, current, onOpen }: { row: DocRow; current: boolean; onOpen: () => void }) {
  const place = useRef<HTMLButtonElement>(null), near = useNear(place), zone = useZone();
  const { body } = useBody(row.id, near && !!row.reportDay);
  useEffect(() => { if (current) place.current?.scrollIntoView({ block: "nearest" }); }, [current]);
  const under = row.unread !== undefined ? "没读到" : row.reportDay ? body === null ? "" : firstWords(withoutTitle(body, row.title)) : row.updatedAt ? ago(row.updatedAt, zone) : "";
  return (
    <button ref={place} type="button" aria-current={current ? "page" : undefined} onClick={onOpen} title={row.title}
      className={`flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 ${current ? "bg-selected" : "hover:bg-selected"}`}>
      <b className="line-clamp-2 font-semibold [overflow-wrap:anywhere]">{row.reportDay ? dayWords(row.reportDay) : row.title}</b>
      <span className="flex min-h-5 min-w-0 items-center gap-2 text-label text-text-secondary"><span className="min-w-0 flex-1 truncate">{under}</span><Mark of={row} /></span>
    </button>
  );
}

export function Beside({ beside, current, onOpen }: { beside: NonNullable<ReturnType<typeof sameKind>>; current: string; onOpen: (id: string) => void }) {
  return (
    <nav aria-label={`同一类：${beside.name}`} className="flex w-[236px] flex-none flex-col overflow-y-auto border-r border-border px-2.5 py-3">
      <h2 className="flex items-baseline gap-2 px-3 pb-2 font-semibold">{beside.name}<span className="text-label font-normal text-muted-foreground">{beside.rows.length}{beside.more ? "+" : ""}</span></h2>
      <ul className="flex flex-col gap-0.5">
        {beside.rows.map(row => <li key={row.id}><Row row={row} current={row.id === current} onOpen={() => onOpen(row.id)} /></li>)}
      </ul>
    </nav>
  );
}
