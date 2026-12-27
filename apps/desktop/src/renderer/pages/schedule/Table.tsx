/** The routines as rows (canvas board 46): who does each and how often, its times of today along the day, and the next one. */
import type { RoutineHealthItem } from "@evoloop/contracts/routine-health";
import { midnightOf, clockTime, type Zone } from "../../../shared/day";
import { dayTicks, nextAt, nextWords, recentRuns, runsSaid, whenWords, type Look, type Ran } from "../../../shared/schedules";
import { Face } from "../team/Face";

export interface Who { id: string; name: string }

const day = 86_400_000;
const dots: Record<Look, string> = {
  done: "bg-done", doing: "bg-running", past: "bg-idle", ahead: "border border-figure-rest",
  skipped: "border-2 border-destructive", missed: "border-2 border-destructive",
};
const saidOf: Record<Look, string> = { done: "办完了", doing: "开了任务，还没办完", past: "过了", ahead: "还没到", skipped: "跳过了", missed: "该跑，没有记录" };

/** Done is neutral grey, never green (the palette's rule, and the dots along the day). Cancelled and waiting are hollow, so that they are not taken for done. */
const squares: Record<Ran, string> = {
  done: "bg-done", late: "bg-warning", open: "bg-running", cancelled: "border border-line-strong", skipped: "bg-destructive", queued: "border border-dashed border-figure-rest", unknown: "bg-idle",
};
/** The columns of the table: with the day drawn along the rows, the last times, both or neither. */
const columnsOf = (hours: boolean, recent: boolean): string => hours
  ? recent ? "grid-cols-[minmax(170px,230px)_minmax(0,1fr)_108px_minmax(84px,110px)]" : "grid-cols-[minmax(170px,230px)_minmax(0,1fr)_minmax(84px,110px)]"
  : recent ? "grid-cols-[minmax(0,1fr)_108px_112px]" : "grid-cols-[minmax(0,1fr)_auto]";

/** Where a moment falls along the day, in percent. */
const along = (at: number, from: number): string => `${Math.max(0, Math.min(100, (at - from) / day * 100))}%`;

function Times({ item, zone, now }: { item: RoutineHealthItem; zone: Zone; now: number }) {
  if (!zone) return null;
  const from = midnightOf(now, zone).getTime(), { band, ticks } = dayTicks(item, zone, now);
  // One time of a day is named where it stands; several are read off the hours above.
  const named = ticks.length === 1;
  return (
    <span className="relative block h-full min-h-10 w-full" aria-hidden="true">
      {band && <>
        <span className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full bg-idle" style={{ left: 0, width: along(now, from) }} />
        <span className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full border border-line-strong" style={{ left: along(now, from), right: 0 }} />
      </>}
      {ticks.map(tick => {
        const wrong = tick.look === "skipped" || tick.look === "missed", words = `${clockTime(tick.at, zone)} ${saidOf[tick.look]}`;
        // Late in the day the words stand before the dot, so that they do not run into the next column.
        const late = tick.at - from > day * 0.75;
        return (
          <span key={tick.at} title={words} className={`absolute top-1/2 flex -translate-y-1/2 items-center gap-1.5 whitespace-nowrap ${late ? "translate-x-1 flex-row-reverse" : "-translate-x-1"}`}
            style={late ? { right: `calc(100% - ${along(tick.at, from)})` } : { left: along(tick.at, from) }}>
            <span className={`size-2 flex-none rounded-full ${dots[tick.look]}`} />
            {(wrong || named) && <span className={`text-caption ${wrong ? "text-destructive" : "text-text-secondary"}`}>{wrong ? saidOf[tick.look] : clockTime(tick.at, zone)}</span>}
          </span>
        );
      })}
      <span className="absolute inset-y-0 w-px bg-line-strong" style={{ left: along(now, from) }} />
    </span>
  );
}

/** What stands at the right of a row: when it is next, or why it will not be. */
const nextOf = (item: RoutineHealthItem, zone: Zone, now: number): string =>
  item.state === "stopped" ? "停了" : item.state === "paused" ? "停着" : nextWords(nextAt(item, now), zone, now);

export function Table({ items, zone, now, who, chosen, hoursShown, recentShown, step, onOpen }: { items: readonly RoutineHealthItem[]; zone: Zone; now: number;
  who: (item: RoutineHealthItem) => Who | null; chosen: string | null; /** There is room for the day to be drawn along the rows. */ hoursShown: boolean;
  /** There is room for the last times. */ recentShown: boolean;
  /** How many hours apart the named ones above the day are. */ step: number; onOpen: (id: string) => void }) {
  // No column where the service lists no times for any row.
  const recent = recentShown && items.some(item => recentRuns(item, zone).length > 0), columns = columnsOf(hoursShown, recent);
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div aria-hidden="true" className={`grid items-center gap-3 border-b border-border px-4 py-2 text-label text-muted-foreground ${columns}`}>
        <span>今天</span>
        {hoursShown && <span className="relative block h-4">{Array.from({ length: 24 / step }, (_, n) => n * step).map(hour => <span key={hour} className="absolute top-0" style={{ left: `${hour / 24 * 100}%` }}>{hour}:00</span>)}</span>}
        {recent && <span>最近 7 次</span>}
        <span className="text-right">下一次</span>
      </div>
      <ul className="divide-y divide-border">
        {items.map(item => {
          const by = who(item), how = whenWords(item, zone, now), runs = recent ? recentRuns(item, zone) : [];
          return (
            <li key={item.id}>
              <button type="button" data-opens={item.id} aria-current={chosen === item.id ? "true" : undefined} onClick={() => onOpen(item.id)}
                className={`grid min-h-[52px] w-full items-stretch gap-3 px-4 text-left transition-colors duration-150 ${columns} ${chosen === item.id ? "bg-selected" : "hover:bg-selected"}`}>
                <span className={`flex min-w-0 items-center gap-3 py-2 ${item.state === "active" ? "" : "text-muted-foreground"}`}>
                  {by && <Face id={by.id} name={by.name} />}
                  <span className="flex min-w-0 flex-col">
                    <b className="truncate font-semibold">{item.title}</b>
                    <span className="truncate text-label text-text-secondary">{[by?.name, how].filter(Boolean).join("，")}</span>
                  </span>
                </span>
                {hoursShown && <Times item={item} zone={zone} now={now} />}
                {recent && <span className="flex items-center gap-1 self-center">
                  {runs.map((run, index) => <span key={index} aria-hidden="true" title={run.words} className={`h-4 w-3 flex-none rounded-sm ${squares[run.ran]}`} />)}
                  {runs.length > 0 && <span className="sr-only">{runsSaid(runs)}</span>}
                </span>}
                <span className="self-center text-right">{nextOf(item, zone, now)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
