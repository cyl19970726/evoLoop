/** 这七天另外排的 (canvas board 46): what has a date of its own, in its day. */
import { datedWords, type Dated, type Week as Dates } from "../../../shared/schedules";

const weekday = (day: string): string => new Date(`${day}T12:00:00Z`).toLocaleDateString("zh-CN", { timeZone: "UTC", weekday: "short" });

/** One colour for what is to happen: a run, work, a try, an end. */
const edge: Record<Dated["kind"], string> = { task: "border-running", start: "border-running", due: "border-muted-foreground", stage: "border-muted-foreground", use: "border-done" };

function Day({ day, today, items, across, onOpenTask }: { day: string; today: boolean; items: Dates["days"][number]["items"]; across: boolean; onOpenTask: (id: string) => void }) {
  return (
    <li className={across ? "flex min-h-[120px] min-w-0 flex-col gap-2 border-r border-border p-2 last:border-r-0" : "flex min-w-0 items-start gap-3 border-b border-border p-2.5 last:border-b-0"}>
      <span className={`flex items-center gap-2 text-label text-muted-foreground ${across ? "" : "w-20 flex-none pt-1"}`}>
        <b className={`flex size-6 items-center justify-center rounded-full font-semibold ${today ? "bg-brand text-on-brand" : "text-foreground"}`}>{Number(day.slice(8, 10))}</b>
        {weekday(day)}
      </span>
      <ul className="flex min-w-0 flex-1 flex-col gap-1.5">
        {items.map(item => {
          // A narrow column: the title has three lines, and the words under it break only between the time and what happens.
          const inside = <><span className="line-clamp-3 [overflow-wrap:anywhere]">{item.title}</span><span className="flex flex-wrap gap-x-1 text-label text-muted-foreground">{item.time && <span>{item.time}</span>}<span className="whitespace-nowrap">{datedWords[item.kind]}</span></span></>;
          const skin = `flex w-full flex-col rounded-md border-l-2 bg-raised px-2 py-1.5 text-left ${edge[item.kind]}`;
          return <li key={item.id}>{item.taskId
            ? <button type="button" onClick={() => onOpenTask(item.taskId!)} className={`${skin} hover:bg-selected`}>{inside}</button>
            : <span className={skin}>{inside}</span>}</li>;
        })}
      </ul>
    </li>
  );
}

/** `across`: the seven days side by side; else one under another, and only those that have something. */
export function Week({ week, across, onOpenTask }: { week: Dates; across: boolean; onOpenTask: (id: string) => void }) {
  return (
    <section aria-label="这七天另外排的" className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2 font-semibold">这七天另外排的{week.count > 0 && <span className="text-label font-normal text-muted-foreground">{week.count} 件</span>}</h2>
      {week.count === 0 ? <p className="text-text-secondary">这七天没有另外排的任务和阶段。</p>
        : <ol className={`overflow-hidden rounded-lg border border-border ${across ? "grid grid-cols-7" : "flex flex-col"}`}>
          {week.days.map((each, n) => (across || each.items.length > 0) && <Day key={each.day} day={each.day} today={n === 0} items={each.items} across={across} onOpenTask={onOpenTask} />)}
        </ol>}
    </section>
  );
}
