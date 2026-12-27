/**
 * One routine, opened beside the list (canvas board 47): when it runs, what is done each time, what came of the last times, what happens to a
 * missed one, and the box to say what should change. Nothing is changed from here: it is said to the one who gives the others their work.
 */
import type { ReactNode } from "react";
import { RotateCcw, X } from "lucide-react";
import type { RoutineHealthItem } from "@evoloop/contracts/routine-health";
import type { Occurrence, ScheduleDefinition } from "@evoloop/contracts/scheduling";
import { readTime, type Zone } from "../../../shared/day";
import { nextWords, outcomeWords, whenWords, misfireWords } from "../../../shared/schedules";
import type { TeamMember } from "../../../shared/team";
import { useResource } from "../../data/hooks";
import { Markdown } from "../agent/Markdown";
import { Face } from "../team/Face";
import { Tell } from "../team/Tell";
import type { Who } from "./Table";

const shownRecords = 6;
const Part = ({ name, children }: { name: string; children: ReactNode }) => <section aria-label={name} className="flex flex-col gap-2"><h3 className="font-semibold text-text-secondary">{name}</h3>{children}</section>;

/** The last records of a registered schedule, the latest first. */
function Records({ id, zone, now, onOpenTask }: { id: string; zone: Zone; now: number; onOpenTask: (id: string) => void }) {
  const read = useResource("occurrences", id), tasks = useResource("tasks").data?.items;
  const states = new Map((tasks ?? []).map(task => [task.id, task.state]));
  if (!read.data) return read.error ? <Part name="最近做成了什么"><p className="text-text-secondary">{read.error.code === "RESULT_TOO_LARGE" ? "记录太多，这里读不出来。" : "没读到，过一会儿会自己再试。"}</p></Part> : null;
  const last: Occurrence[] = read.data.slice(-shownRecords).reverse();
  if (!last.length) return null;
  return (
    <Part name="最近做成了什么">
      <ul className="divide-y divide-border rounded-lg border border-border">
        {last.map(record => {
          const words = outcomeWords(record.state, record.taskId ? states.get(record.taskId) : undefined);
          const inside = <><span className="w-28 flex-none text-label text-muted-foreground">{readTime(record.plannedAtUtc, zone, now)}</span><span className={`min-w-0 flex-1 ${record.state === "skipped" ? "text-warning" : ""}`}>{words}</span></>;
          return <li key={record.plannedAtUtc} className="flex">{record.taskId
            ? <button type="button" onClick={() => onOpenTask(record.taskId!)} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-selected">{inside}<span aria-hidden="true" className="text-muted-foreground">›</span></button>
            : <span className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2">{inside}</span>}</li>;
        })}
      </ul>
    </Part>
  );
}

export function One({ item, definition, who, lead, zone, now, onShut, onOpenAgent, onOpenTask }: { item: RoutineHealthItem; definition: ScheduleDefinition | undefined; who: Who | null;
  /** Absent: there is nobody to say it to. */ lead: TeamMember | undefined; zone: Zone; now: number; onShut: () => void; onOpenAgent: (id: string) => void; onOpenTask: (id: string) => void }) {
  const next = item.state === "active" ? nextWords(item.nextAtUtc, zone, now) : "";
  // 每天 02:00 is shown with the time large and 每天 beside it (board 47).
  const [often, clock] = whenWords(item, zone, now).split(" ");
  const missed = definition && misfireWords(definition.revision.misfire), task = item.kind === "timed_series" ? item.lastTrigger?.task : null;
  return (
    <>
      <header className="flex flex-none items-center gap-3 px-5 pb-1 pt-4">
        {who && <Face id={who.id} name={who.name} size="head" />}
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="select-text text-[16px] font-semibold [overflow-wrap:anywhere]">{item.title}</h2>
          {who && <span className="text-label text-text-secondary">{who.name}在做</span>}
        </div>
        <button type="button" aria-label="关上" onClick={onShut} className="flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-selected hover:text-foreground"><X size={16} aria-hidden="true" /></button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-3">
        <Part name="什么时候">
          <div className="flex items-center gap-4 rounded-lg border border-border bg-card px-4 py-3">
            <b className="text-[26px] font-semibold leading-8">{clock ?? often}</b>
            <p className="flex min-w-0 flex-col">
              {clock && <span className="font-semibold">{often}</span>}
              <span className="text-text-secondary">{item.state === "stopped" ? "停了" : item.state === "paused" ? "停着" : next && `下一次 ${next}`}</span>
            </p>
          </div>
        </Part>
        {definition && <Part name="每次做什么"><div className="rounded-lg border border-border px-4 py-3"><Markdown source={definition.revision.template.content} /></div></Part>}
        {item.kind === "schedule" && <Records id={item.id} zone={zone} now={now} onOpenTask={onOpenTask} />}
        {task && <Part name="最近一次">
          <button type="button" onClick={() => onOpenTask(task.taskId)} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2 text-left hover:bg-selected">
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{task.title}</span><span className="flex-none text-label text-muted-foreground">{outcomeWords("created", task.state)}</span><span aria-hidden="true" className="text-muted-foreground">›</span>
          </button>
        </Part>}
        {missed && <Part name="错过了怎么办"><p className="flex items-center gap-2.5 rounded-lg border border-border px-4 py-3"><RotateCcw size={14} aria-hidden="true" className="flex-none text-muted-foreground" />{missed}</p></Part>}
      </div>
      {lead && <Tell key={item.id} about={{ key: `schedule:${item.id}`, name: item.title, label: "想改时间或做法", asks: "想改时间或做法，直接说" }} lead={lead} onOpenAgent={onOpenAgent}
        compose={words => `关于定时的事“${item.title}”：${words}`} />}
    </>
  );
}
