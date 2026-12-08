// 往日日报 in the sidebar while the reader is on 今天 (canvas board 外壳 · 今天): the last few reports by day, and on the heading's row the way to every earlier one. The
// day's own page is the sidebar's 今天 entry, so it is not listed again here. The live report and dated archives share the brief shelf.
import { allBriefsHref, briefHref, useBriefParam, useBriefShelf } from "./briefReads";
import { railBriefLimit, shortDate, weekdayOf, type BriefEntry } from "./todayPresentation";
import { reportText } from "./dailyReport";

const groupTitle = "m-0 flex h-6 items-center px-2.5 text-caption font-medium tracking-[0.04em] text-muted-foreground";
const row = "selected-mark flex flex-col gap-px rounded-md px-2.5 py-1.5 leading-(--leading-tight) text-text-secondary outline-none hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)]";

export interface TodayRailProps { projectId: string; onNavigate(): void }

function briefTitle({ title, dayKey }: BriefEntry): string {
  const heading = dayKey ? title.replace(`（${dayKey}）`, "").replace(`(${dayKey})`, "").replace(dayKey, "") : title;
  return reportText(heading) || "日报标题未登记";
}
/** 12-04 周五: the day as a list writes it, with its weekday. */
const dayText = (dayKey: string | null) => dayKey ? `${shortDate(dayKey)} ${weekdayOf(dayKey)}`.trim() : "日期未登记";

/** The last few reports by day and 更早的日报. A list that could not be read says so; it never reads as "no reports". */
export function TodayRail({ projectId, onNavigate }: TodayRailProps) {
  const { shelf, more, read } = useBriefShelf(projectId);
  const shown = useBriefParam();
  const earlier = shelf?.earlier ?? [];
  const listed = earlier.slice(0, railBriefLimit);
  // Nothing earlier and nothing to say about the read: the group takes no room.
  if (shelf && !listed.length && !more) return null;
  return <nav data-ui="" aria-label="往日日报" data-today-rail="" className="flex flex-col gap-0.5">
    <div className="flex items-center justify-between">
      <p className={groupTitle}>往日日报</p>
      {(earlier.length > listed.length || more) && <a href={allBriefsHref(projectId)} onClick={onNavigate} data-rail-earlier=""
        className="rounded-sm px-2.5 text-caption text-muted-foreground outline-none hover:text-foreground focus-visible:shadow-[var(--focus-ring)]">更早的日报</a>}
    </div>
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {listed.map(entry => <li key={entry.id} data-rail-brief={entry.id}>
        <a href={briefHref(projectId, entry.id)} onClick={onNavigate} aria-current={shown === entry.id ? "page" : undefined} className={row}>
          <span className="font-numeric text-caption tabular-nums text-muted-foreground">{dayText(entry.dayKey)}</span>
          <span className="truncate text-label">{briefTitle(entry)}</span>
        </a></li>)}
    </ul>
    {!shelf && <p className="m-0 px-2.5 py-1 text-caption text-muted-foreground" role="status">{read.isError ? "日报列表这次没有读到。" : "正在读取日报…"}</p>}
  </nav>;
}
