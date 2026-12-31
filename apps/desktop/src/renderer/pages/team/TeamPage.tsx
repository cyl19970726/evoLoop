/**
 * 团队 (canvas board 84): who was at what today and when, what each is at now, and first of all who stands still. There are no groups of agents yet,
 * so they are one list, in the order of the sidebar. What has no facts behind it is not drawn. It is there to be looked at: what the person has to
 * decide is decided on 今天, and here is only the way to it.
 */
import { useCallback, useEffect, useState } from "react";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { stillWaiting, sessionsWaitingForYou, type TeamMember } from "../../../shared/team";
import { stopWords } from "../../../shared/waiting";
import { axisOf, stretchesOf, tasksOf, turnsOfEach, withPast, type DayTurn } from "../../../shared/team-day";
import { everyMinute, midnightOf } from "../../../shared/day";
import { useLink, useResource, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { memberNow, triesAt, waitingForYou } from "../../shell/state";
import { useUntil } from "../../shell/useUntil";
import { Age, NothingYet } from "../ReadState";
import { plainCodeText } from "../agent/Markdown";
import { waitingInOrder, waitingSession, waitingSince, waitingTitle, type Waiting } from "../today/order";
import { useForYou } from "../today/useForYou";
import { useStops, type Stop } from "../today/useStops";
import { Face } from "./Face";
import { Parts, type Part } from "./Parts";
import { Person } from "./Person";
import { Handing } from "./Handing";
import { usePlans } from "./Plans";
import { RunsOn } from "./RunsOn";
import { StopWords } from "./StopWords";
import { Tabs, type Side } from "./Tabs";
import { TodayWork } from "./TodayWork";
import { useColumn } from "./useColumn";
import { useLeadKnows } from "./useLeadKnows";
import { useOfToday } from "./useOfToday";
import { useVendor } from "./useVendor";
import { WeekWork } from "./WeekWork";
import { Bars, Hours, useTrack } from "./Track";

const columns = "grid grid-cols-[minmax(96px,158px)_minmax(150px,1.9fr)_minmax(110px,1fr)_36px] gap-x-[18px] px-4";

interface Row { member: TeamMember; turns: DayTurn[]; stop: Stop | null; asked: Waiting | null; at: DayTurn | null }

/** What it is at now, in the colour of how that goes. Pressed, it opens what is meant. */
function Now({ row: { member, stop, asked, at }, waiting, own, offline, onOpenAgent, onOpenTask, onToday }: { row: Row; waiting: ReadonlySet<string>; own: ReadonlySet<string>; offline: boolean; onOpenAgent: (id: string) => void; onOpenTask: (id: string) => void; onToday: () => void }) {
  const { asks, stuck, coming, now, word, dot } = memberNow(member, waiting, own, offline), works = now === "working" && !offline, zone = useZone();
  useUntil(member.retryAt);
  const words = stop ? stopWords(stop.cause) : asks ? asked ? `等你定：${plainCodeText(waitingTitle(asked))}` : "等你" : stuck || !works ? word : at ? at.title ?? (at.taskId ? "在做一个任务" : "在回一句话") : word;
  const task = !stop && !asks && !stuck && works ? at?.taskId : null;
  if (!words) return <span />;
  return (
    <button type="button" title={[words, coming && !stop && !asks && triesAt(member.retryAt, zone)].filter(Boolean).join("，")} onClick={() => task ? onOpenTask(task) : asks && !stop ? onToday() : onOpenAgent(member.id)}
      className={`flex min-w-0 items-center gap-[9px] self-center rounded-sm text-left hover:underline ${stop ? "text-destructive" : asks ? "text-warning" : works && !stuck ? "" : "text-text-secondary"}`}>
      <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${dot}`} /><span className="min-w-0 truncate">{words}</span>
    </button>
  );
}

/** One line for each that stands still, before everything else. */
function Standing({ stop, members, zone, now, onLead }: { stop: Stop; members: readonly TeamMember[]; zone: string | null; now: number; /** Null: there is nothing about it with the lead. */ onLead: (() => void) | null }) {
  return (
    <li className="flex items-center gap-3.5 rounded-lg border border-destructive py-2.5 pl-4 pr-3">
      <span aria-hidden="true" className="size-2 flex-none rounded-full bg-destructive" />
      <p className="min-w-0 flex-1 select-text text-pretty"><StopWords stop={stop} members={members} zone={zone} now={now} /></p>
      {onLead && <button type="button" onClick={onLead} className="flex h-8 flex-none items-center rounded-md border border-line-strong px-3 text-label transition-colors duration-150 hover:bg-selected">看它怎么处理</button>}
    </li>
  );
}

export function TeamPage({ person, onSide, onPart, onPerson, onOpenAgent, onOpenTask, onToday }: { /** Whose column is open. */ person: string | null; onSide: (side: Side) => void; onPart: (part: Part) => void; onPerson: (memberId: string | null) => void; onOpenAgent: (memberId: string) => void; onOpenTask: (taskId: string) => void; onToday: () => void }) {
  const zone = useZone(), link = useLink().state, offline = link === "offline" || link === "stopped";
  const teamRead = useResource("team"), decisions = useResource("decisions").data, { stops, own } = useStops();
  const forYou = useForYou();
  const [clock, setClock] = useState(Date.now);
  useEffect(() => everyMinute(setClock), []);
  const { read: dayRead, day, past } = useOfToday("teamDay", clock);
  // It could not be read, and is not here yet: also while it is tried again.
  const [missed, setMissed] = useState(false), here = !!day, failed = dayRead.freshness === "failed" || dayRead.freshness === "saved";
  useEffect(() => { if (here) setMissed(false); else if (failed) setMissed(true); }, [here, failed]);
  const [track, room, fits] = useTrack();
  const used = usePlans(clock), vendorFor = useVendor(clock), withTheirs = withPast(teamRead.data?.members ?? [], day?.owners), lead = withTheirs.find(member => member.lead), leadKnows = useLeadKnows(stops, lead);
  const team = teamRead.data, one = team?.members.find(member => member.id === person)?.id ?? null;
  const shut = useCallback(() => onPerson(null), [onPerson]), { body, beside, shut: close } = useColumn(one, shut);
  if (!team) return <><PageHead title="团队"><Tabs at="members" onGo={onSide} /></PageHead><NothingYet read={teamRead} thing="团队" again={[{ name: "team" }]} /></>;

  const readAt = day && dayRead.readAt ? Date.parse(dayRead.readAt) : 0, now = Math.max(clock, readAt), start = zone ? midnightOf(now, zone).getTime() : now;
  // With no connection it is known up to the last reading what goes on.
  const known = day && offline ? readAt : now;
  const waiting = sessionsWaitingForYou(decisions), asked = decisions ? waitingInOrder(stillWaiting(decisions, new Date(now))) : [];
  const turns = day ? turnsOfEach(day, team.members) : new Map<string, DayTurn[]>();
  const rows = team.members.map((member): Row & { bars: ReturnType<typeof stretchesOf> } => {
    const theirs = turns.get(member.id) ?? [], stop = stops.find(item => item.member.id === member.id) ?? null;
    const question = asked.find(item => { const session = waitingSession(item); return !!session && member.sessionIds.includes(session); }) ?? null;
    // The state is the one of the Session it is talked to in; another of its Sessions is at work while its Turn has no end.
    const works = (session: string) => session !== member.sessionId || member.state === "working";
    const at = !day?.whole ? null : theirs.filter(turn => turn.to === null && !turn.waits && works(turn.sessionId)).sort((a, b) => a.from.localeCompare(b.from)).at(-1) ?? null;
    return { member, turns: theirs, stop, asked: question, at, bars: !day ? [] : stretchesOf(theirs, { start, at: known, whole: day.whole, works,
      asks: question && (question.kind === "turn" || member.state !== "working") ? { since: Date.parse(waitingSince(question)), holds: question.kind === "turn" } : null, stopped: stop?.since ? { since: Date.parse(stop.since) } : null }) };
  });
  const axis = axisOf(rows.map(row => row.bars), start, now);

  const standing = (some: Stop[]) => some.length > 0 && (
    <ul aria-label="停住的" className="flex flex-col gap-2">{some.map(stop => <Standing key={stop.id} stop={stop} members={team.members} zone={zone} now={now} onLead={leadKnows(stop) ? () => onOpenAgent(lead!.id) : null} />)}</ul>
  );
  const all = (
    <section aria-label="谁在做什么" className="overflow-hidden rounded-lg border border-line-strong bg-card">
      <div className={`${columns} h-8 items-center text-caption text-muted-foreground`}>
        <span>今天</span><div ref={track} className="relative h-[18px]">{day && zone ? <Hours axis={axis} width={room} fits={fits} zone={zone} /> : <span role="status" className={`absolute left-0 top-0 whitespace-nowrap ${missed ? "text-text-secondary" : ""}`}>{missed ? "今天各段没读到" : "正在读今天各段"}</span>}</div><span>现在</span><span className="text-right">件数</span>
      </div>
      <ul>
        {rows.map(row => {
          const { member, bars } = row, count = tasksOf(row.turns), vendor = vendorFor(member);
          return (
            <li key={member.id} aria-label={member.name} className={`${columns} min-h-12 border-t border-border ${member.id === one ? "bg-selected" : ""}`}>
              <button type="button" data-opens={member.id} aria-expanded={member.id === one} onClick={() => member.id === one ? close() : onPerson(member.id)} className="group flex min-w-0 items-center gap-2.5 py-1 text-left">
                <Face name={member.name} />
                <span className="min-w-0">
                  <b className="block truncate font-semibold group-hover:underline">{member.name}</b>
                  {vendor && <span className="block truncate text-caption text-muted-foreground">{vendor}</span>}
                </span>
              </button>
              <div className={`relative ${day ? "border-r border-text-secondary/55" : ""}`}>{zone && <Bars bars={bars} axis={axis} width={room} fits={fits} zone={zone} offline={offline} now={now} onOpenTask={onOpenTask} />}</div>
              <Now row={row} waiting={waiting} own={own} offline={offline} onOpenAgent={onOpenAgent} onOpenTask={onOpenTask} onToday={onToday} />
              <span className="self-center text-right tabular-nums">{count > 0 && count}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );

  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="团队" actions={!!forYou && (
        <button type="button" onClick={onToday} className="flex h-8 items-center gap-2 rounded-md px-2.5 text-label transition-colors duration-150 hover:bg-selected">
          <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${waitingForYou.dot}`} />{forYou} 件在今天等你<ChevronRight size={16} aria-hidden="true" className="text-muted-foreground" />
        </button>
      )}><Tabs at="members" onGo={onSide} /><Age read={dayRead.data && !past ? dayRead : teamRead} />{day && !day.whole && <span role="status" aria-label="今天的还没读全" title="今天的还没读全" className="flex flex-none text-muted-foreground"><LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /></span>}</PageHead>
      <div ref={body} className="flex min-h-0 flex-1">
        {one && !beside ? <Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent}>{standing(stops.filter(stop => stop.member.id === one))}<TodayWork id={one} now={now} onOpenTask={onOpenTask} /><WeekWork id={one} now={now} /></Person> : (
          <div className="min-w-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-3.5 px-7 py-4">
              <div className="flex"><Parts at="today" onGo={onPart} /></div>
              {standing(stops)}
              {all}
              {one ? <><TodayWork key={one} id={one} now={now} onOpenTask={onOpenTask} /><WeekWork key={`week:${one}`} id={one} now={now} /></> : <><Handing clock={clock} onWork={() => onSide("work")} /><RunsOn now={now} zone={zone} members={withTheirs} used={used} /></>}
            </div>
          </div>
        )}
        {one && beside && <aside className="flex min-h-0 w-[35%] min-w-[340px] max-w-[420px] flex-none border-l border-border"><Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent} /></aside>}
      </div>
    </div>
  );
}
