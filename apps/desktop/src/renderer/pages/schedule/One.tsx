/**
 * One routine, opened beside the list (canvas board 47): when it runs, what is done each time, what came of the last times, what happens to a
 * missed one, and the box to say what should change. Nothing is changed from here: it is said to the one who gives the others their work.
 */
import { useEffect, type ReactNode } from "react";
import { RotateCcw, X } from "lucide-react";
import type { RoutineHealthItem } from "@evoloop/contracts/routine-health";
import type { Occurrence, ScheduleDefinition } from "@evoloop/contracts/scheduling";
import { readTime, type Zone } from "../../../shared/day";
import { misfireWords, nextAt, nextWords, outcomeWords, overdueLine, skipWords, whenParts } from "../../../shared/schedules";
import type { TeamMember } from "../../../shared/team";
import { ask, useLink, useResource, useSpace } from "../../data/hooks";
import { Markdown } from "../agent/Markdown";
import { Age } from "../ReadState";
import { Face } from "../team/Face";
import { Tell } from "../team/Tell";
import type { Who } from "./Table";

const shownRecords = 6;
export const Part = ({ name, note, children }: { name: string; note?: ReactNode; children: ReactNode }) => <section aria-label={name} className="flex flex-col gap-2"><h3 className="flex items-baseline justify-between gap-2 font-semibold text-text-secondary">{name}{note}</h3>{children}</section>;

/** The time that should have run and has no record: it heads the last times. */
const Unrecorded = ({ line }: { line: string }) => <li className="px-3 py-2 text-destructive">{line}</li>;
const list = "divide-y divide-border rounded-lg border border-border";

/** The last records of a registered schedule, the latest first. `trigger`: the latest one the list knows of; nothing else says there is a new record. */
function Records({ item, zone, now, onOpenTask }: { item: RoutineHealthItem; zone: Zone; now: number; onOpenTask: (id: string) => void }) {
  const id = item.id, trigger = item.lastTrigger?.observedAtUtc ?? "";
  const read = useResource("occurrences", id), tasks = useResource("tasks").data?.items, { id: spaceId } = useSpace(), link = useLink().state;
  useEffect(() => { if (link === "online") void ask("resource.refresh", { spaceId, ref: { name: "occurrences", id } }); }, [spaceId, id, trigger, link]);
  const states = new Map((tasks ?? []).map(task => [task.id, task.state]));
  // Past a thousand the service refuses: what was read before that is no longer the last of them.
  const refused = read.error?.code === "RESULT_TOO_LARGE";
  const last: Occurrence[] = refused ? [] : read.data?.slice(-shownRecords).reverse() ?? [];
  const unread = refused ? "记录太多，这里读不出来。" : !read.data && read.error ? "没读到，过一会儿会自己再试。" : null;
  const overdue = overdueLine(item, zone, now, read.data ?? []);
  if (!overdue && !unread && !last.length) return null;
  return (
    <Part name="最近几次" note={read.data && !refused ? <Age read={read} /> : undefined}>
      {(overdue || last.length > 0) && <ul className={list}>
        {overdue && <Unrecorded line={overdue} />}
        {last.map(record => {
          const words = outcomeWords(record.state, record.taskId ? states.get(record.taskId) : undefined), why = record.state === "skipped" ? skipWords(record.reason) : null;
          const inside = <><span className="w-28 flex-none text-label text-muted-foreground">{readTime(record.plannedAtUtc, zone, now)}</span><span className={`flex min-w-0 flex-1 flex-col ${record.state === "skipped" ? "text-warning" : ""}`}>{words}{why && <span className="text-label text-text-secondary">{why}</span>}</span></>;
          return <li key={record.plannedAtUtc} className="flex">{record.taskId
            ? <button type="button" onClick={() => onOpenTask(record.taskId!)} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-selected">{inside}<span aria-hidden="true" className="text-muted-foreground">›</span></button>
            : <span className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2">{inside}</span>}</li>;
        })}
      </ul>}
      {unread && <p className="text-text-secondary">{unread}</p>}
    </Part>
  );
}

export function One({ item, definition, who, lead, zone, now, onShut, onOpenAgent, onOpenTask }: { item: RoutineHealthItem; definition: ScheduleDefinition | undefined; who: Who | null;
  /** Absent: there is nobody to say it to. */ lead: TeamMember | undefined; zone: Zone; now: number; onShut: () => void; onOpenAgent: (id: string) => void; onOpenTask: (id: string) => void }) {
  const next = item.state === "active" ? nextWords(nextAt(item, now), zone, now) : "";
  // 每天 02:00 is shown with the time large and 每天 beside it (board 47).
  const { often, main } = whenParts(item, zone, now);
  const missed = definition && misfireWords(definition.revision.misfire), task = item.kind === "timed_series" ? item.lastTrigger?.task : null, overdue = item.kind === "timed_series" ? overdueLine(item, zone, now) : null;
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
            <b className="text-[26px] font-semibold leading-8">{main}</b>
            <p className="flex min-w-0 flex-col">
              {often && <span className="font-semibold">{often}</span>}
              <span className="text-text-secondary">{item.state === "stopped" ? "停了" : item.state === "paused" ? "停着" : next && `下一次 ${next}`}</span>
            </p>
          </div>
        </Part>
        {definition && <Part name="每次做什么"><div className="rounded-lg border border-border px-4 py-3"><Markdown source={definition.revision.template.content} /></div></Part>}
        {item.kind === "schedule" && <Records item={item} zone={zone} now={now} onOpenTask={onOpenTask} />}
        {overdue && <Part name="最近几次"><ul className={list}><Unrecorded line={overdue} /></ul></Part>}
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
