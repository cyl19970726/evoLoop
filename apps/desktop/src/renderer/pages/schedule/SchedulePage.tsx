/**
 * 日程 (canvas boards 46, 47): what runs by itself. Trouble first, then every routine as a row of today, then what has a date of its own in the
 * seven days ahead. One opens beside the list (One.tsx). Only what the service has registered is here; what runs outside it is not read yet.
 */
import { useCallback, useEffect, useState } from "react";
import { MessageSquare, X } from "lucide-react";
import type { RoutineHealthItem } from "@evoloop/contracts/routine-health";
import { headDate, clockTime } from "../../../shared/day";
import { inDayOrder, repeats, troubles, weekOf } from "../../../shared/schedules";
import { useResource, useSpace, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { Age, NothingYet } from "../ReadState";
import { Tell } from "../team/Tell";
import { useColumn } from "../team/useColumn";
import { useTrack } from "../team/Track";
import { One } from "./One";
import { Table, type Who } from "./Table";
import { Week } from "./Week";

export interface ScheduleAt { one?: string | undefined; /** The box for a new one. */ adding?: boolean | undefined }

/** With less than this for the list, the day is not drawn along the rows; the seven days stand one under another. */
const hoursFrom = 640;
/** With less, the last times are left to the one that is opened. */
const recentFrom = 480;
/** With less, only every sixth hour is named above the day. */
const everyThirdHourFrom = 900;

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  return now;
}

export function SchedulePage({ at, onGo, onOpenAgent, onOpenTask }: { at: ScheduleAt; onGo: (to: ScheduleAt) => void; onOpenAgent: (id: string) => void; onOpenTask: (id: string) => void }) {
  const read = useResource("routines"), definitions = useResource("schedules").data, zone = useZone(), now = useNow(), me = useSpace().actorId;
  const members = useResource("team").data?.members ?? [], tasks = useResource("tasks").data?.items, stages = useResource("goalMap").data?.stages, work = useResource("openWork").data;
  const maySay = useResource("me").data?.mayMessage !== false, lead = maySay ? members.find(member => member.lead && member.chat) : undefined;
  const items = read.data?.items ?? [], rows = inDayOrder(items.filter(repeats), zone, now), opened = items.find(item => item.id === at.one);
  const open = at.adding ? "adding" : opened?.id ?? null;
  const shut = useCallback(() => onGo({}), [onGo]), { body, beside, shut: close } = useColumn(open, shut);
  const [list, width] = useTrack();

  /** Who does it, by the name the team has for them; what the service calls them where the team does not. */
  const who = (item: RoutineHealthItem): Who | null => {
    const owner = definitions?.find(each => each.id === item.id)?.revision.template.owner ?? tasks?.find(task => task.id === item.rootTaskId)?.owner;
    if (!owner) return null;
    // A role with several seats is not put on one of them: it keeps the role's own name.
    const holders = members.filter(each => each.roleId === owner), member = holders.length === 1 ? holders[0] : members.find(each => each.sessionIds.includes(owner));
    return { id: member?.id ?? owner, name: owner === me ? "你" : member?.name ?? owner.replace(/^(?:role|agent)-/, "") };
  };

  const head = <PageHead title="日程" actions={lead && <button type="button" aria-expanded={!!at.adding} onClick={() => onGo(at.adding ? {} : { adding: true })}
    className="flex h-8 items-center gap-1.5 rounded-md border border-line-strong px-3 text-foreground hover:bg-selected"><MessageSquare size={14} aria-hidden="true" />加一件定时的事</button>}>
    {zone && <span>{headDate(now, zone)} {clockTime(now, zone)}</span>}<Age read={read} />
  </PageHead>;
  if (!read.data) return <><PageHead title="日程" /><NothingYet read={read} thing="日程" /></>;

  const found = troubles(items, zone, now), week = weekOf(items, stages ?? [], zone, now, work?.tasks ?? []);
  // That there is nothing is only said once everything it is drawn from has been read, and all of it.
  const whole = !!stages && !!work && !work.more && read.data.complete;
  return (
    <>
      {head}
      <div ref={body} className="flex min-h-0 flex-1">
        {(beside || !open) && <div ref={list} className="min-w-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-4 px-7 py-5">
            {found.map(trouble => (
              <div key={trouble.id} role="alert" className="flex items-center gap-3 rounded-lg border border-warning px-4 py-3">
                <span aria-hidden="true" className="size-2 flex-none rounded-full bg-warning" />
                <p className="min-w-0 flex-1">{trouble.words}</p>
                <button type="button" onClick={() => onGo({ one: trouble.id })} className="flex-none rounded-md border border-line-strong px-3 py-1 text-label hover:bg-selected">看这件</button>
              </div>
            ))}
            {rows.length > 0 ? <Table items={rows} zone={zone} now={now} who={who} chosen={opened?.id ?? null} hoursShown={!width || width >= hoursFrom} recentShown={!width || width >= recentFrom} step={width && width < everyThirdHourFrom ? 6 : 3} onOpen={id => onGo({ one: id })} />
              : read.data.complete && <p role="status" className="rounded-lg border border-border px-4 py-8 text-center text-text-secondary">还没有定时重复的事。</p>}
            {!read.data.complete && <p role="status" className="text-label text-warning">定时的任务太多，这里没列全。</p>}
            {zone && (whole || week.count > 0) && <Week week={week} across={!width || width >= hoursFrom} onOpenTask={onOpenTask} />}
            {work?.more && <p role="status" className="text-label text-warning">任务太多，七天里排的这里没列全。</p>}
          </div>
        </div>}
        {open && <aside aria-label={opened ? opened.title : "加一件定时的事"} className={`flex min-h-0 flex-col border-border ${beside ? "w-[420px] flex-none border-l" : "min-w-0 flex-1"}`}>
          {at.adding ? <>
            <header className="flex flex-none items-center gap-3 px-5 pt-4">
              <h2 className="min-w-0 flex-1 text-[16px] font-semibold">加一件定时的事</h2>
              <button type="button" aria-label="关上" onClick={close} className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-selected hover:text-foreground"><X size={16} aria-hidden="true" /></button>
            </header>
            <div className="min-h-0 flex-1" />
            {lead && <Tell about={{ key: "schedule:new", name: "日程", label: "要定时做什么", asks: "什么时候、做什么，直接说" }} lead={lead} onOpenAgent={onOpenAgent}
              compose={words => `要加一件定时的事：${words}`} />}
          </> : opened && <One key={opened.id} item={opened} definition={definitions?.find(each => each.id === opened.id)} who={who(opened)} lead={lead} zone={zone} now={now}
            onShut={close} onOpenAgent={onOpenAgent} onOpenTask={onOpenTask} />}
        </aside>}
      </div>
    </>
  );
}
