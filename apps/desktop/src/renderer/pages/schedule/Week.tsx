/** 这七天另外排的 (canvas board 46): what has a date of its own, in its day. */
import type { Week as Dates } from "../../../shared/schedules";

const weekday = (day: string): string => new Date(`${day}T12:00:00Z`).toLocaleDateString("zh-CN", { timeZone: "UTC", weekday: "short" });

export function Week({ week, onOpenTask }: { week: Dates; onOpenTask: (id: string) => void }) {
  return (
    <section aria-label="这七天另外排的" className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2 font-semibold">这七天另外排的{week.count > 0 && <span className="text-label font-normal text-muted-foreground">{week.count} 件</span>}</h2>
      {week.count === 0 ? <p className="text-text-secondary">这七天没有另外排的。</p>
        : <ol className="grid grid-cols-[repeat(auto-fit,minmax(112px,1fr))] overflow-hidden rounded-lg border border-border">
          {week.days.map((each, n) => (
            <li key={each.day} className="flex min-h-[120px] min-w-0 flex-col gap-2 border-r border-border p-2.5 last:border-r-0">
              <span className="flex items-center gap-2 text-label text-muted-foreground">
                <b className={`flex size-6 items-center justify-center rounded-full font-semibold ${n === 0 ? "bg-brand text-on-brand" : "text-foreground"}`}>{Number(each.day.slice(8, 10))}</b>
                {weekday(each.day)}
              </span>
              <ul className="flex flex-col gap-1.5">
                {each.items.map(item => {
                  const inside = <><span className="line-clamp-2 [overflow-wrap:anywhere]">{item.title}</span><span className="text-label text-muted-foreground">{item.time ?? "这一段到期"}</span></>;
                  const skin = `flex w-full flex-col rounded-md border-l-2 bg-raised px-2 py-1.5 text-left ${item.kind === "stage" ? "border-warning" : "border-running"}`;
                  return <li key={item.id}>{item.taskId
                    ? <button type="button" onClick={() => onOpenTask(item.taskId!)} className={`${skin} hover:bg-selected`}>{inside}</button>
                    : <span className={skin}>{inside}</span>}</li>;
                })}
              </ul>
            </li>
          ))}
        </ol>}
    </section>
  );
}
