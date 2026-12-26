/**
 * 团队 (canvas board 84): who was at what today and when, what each is at now, and first of all who stands still. There are no groups of agents yet,
 * so they are one list, in the order of the sidebar. What has no facts behind it is not drawn. It is there to be looked at: what the person has to
 * decide is decided on 今天, and here is only the way to it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { stillWaiting, sessionsWaitingForYou, vendorOf, type TeamMember } from "../../../shared/team";
import { axisOf, seenTo, stretchesOf, tasksOf, turnsOfEach, type DayTurn } from "../../../shared/team-day";
import { everyMinute, midnightOf, readTime, turned } from "../../../shared/day";
import { ask, useLink, useResource, useResourceIf, useSpace, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { memberNow, waitingForYou } from "../../shell/state";
import { Age, NothingYet } from "../ReadState";
import { since, waitingInOrder, waitingSession, waitingSince, waitingTitle, type Waiting } from "../today/order";
import { knownName } from "../task/side";
import { useTrust } from "../trust";
import { useForYou } from "../today/useForYou";
import { useStops, type Stop } from "../today/useStops";
import { Face } from "./Face";
import { Person } from "./Person";
import { RunsOn } from "./RunsOn";
import { TodayWork } from "./TodayWork";
import { WeekWork } from "./WeekWork";
import { Bars, Hours, useTrack } from "./Track";

const columns = "grid grid-cols-[minmax(96px,158px)_minmax(150px,1.9fr)_minmax(110px,1fr)_36px] gap-x-[18px] px-4";

interface Row { member: TeamMember; turns: DayTurn[]; stop: Stop | null; asked: Waiting | null; at: DayTurn | null }

/** What it is at now, in the colour of how that goes. Pressed, it opens what is meant. */
function Now({ row: { member, stop, asked, at }, waiting, own, offline, onOpenAgent, onOpenTask, onToday }: { row: Row; waiting: ReadonlySet<string>; own: ReadonlySet<string>; offline: boolean; onOpenAgent: (id: string) => void; onOpenTask: (id: string) => void; onToday: () => void }) {
  const { asks, stuck, now, word, dot } = memberNow(member, waiting, own, offline), works = now === "working" && !offline;
  const words = stop ? `停住了${stop.cause ? `：${stop.cause}` : ""}` : asks ? asked ? `等你定：${waitingTitle(asked)}` : "等你" : stuck || !works ? word : at ? at.title ?? (at.taskId ? "在做一个任务" : "在回一句话") : word;
  const task = !stop && !asks && !stuck && works ? at?.taskId : null;
  if (!words) return <span />;
  return (
    <button type="button" title={words} onClick={() => task ? onOpenTask(task) : asks && !stop ? onToday() : onOpenAgent(member.id)}
      className={`flex min-w-0 items-center gap-[9px] self-center rounded-sm text-left hover:underline ${stop ? "text-destructive" : asks || stuck ? "text-warning" : works ? "" : "text-text-secondary"}`}>
      <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${dot}`} /><span className="min-w-0 truncate">{words}</span>
    </button>
  );
}

/** One line for each that stands still, before everything else. */
function Standing({ stop, members, zone, now, onOpenAgent }: { stop: Stop; members: readonly TeamMember[]; zone: string | null; now: number; onOpenAgent: (id: string) => void }) {
  const { actorId } = useSpace(), { member } = stop, why = (stop.why ?? stop.cause)?.replace(/[。.]$/u, ""), lead = members.find(each => each.lead);
  // Who sees to it, how, and when it is looked at again: only what was written down since it stopped. Not read, or only as it was before, is not the same as nobody.
  const written = useResourceIf("taskFollowUp", stop.taskId ?? null), fresh = useTrust(written) === "fresh", unread = stop.taskId === undefined || stop.taskId !== null && !(written.data && fresh);
  const seen = seenTo(written.data?.followUp, stop.since), by = seen && knownName(seen.by, actorId, members);
  const again = seen?.again && zone ? `，${Date.parse(seen.again) > now ? "" : "说好 "}${readTime(seen.again, zone, now)} 再看${Date.parse(seen.again) > now || !fresh ? "" : "，还没有新的"}` : "";
  return (
    <li className="flex items-center gap-3.5 rounded-lg border border-destructive py-2.5 pl-4 pr-3">
      <span aria-hidden="true" className="size-2 flex-none rounded-full bg-destructive" />
      <p className="min-w-0 flex-1 select-text text-pretty"><b className="font-semibold">{member.name} {stop.since ? `停了 ${since(stop.since, now)}` : "停住了"}</b><span className="text-text-secondary">{why && `，${why}`}。{seen ? `${by ? `${by}：` : ""}${seen.what}${again}。` : unread && "谁在管还没读到。"}</span></p>
      <button type="button" onClick={() => onOpenAgent((lead ?? member).id)} className="flex h-[30px] flex-none items-center rounded-md border border-line-strong px-3 text-label transition-colors duration-150 hover:bg-selected">
        看它怎么处理
      </button>
    </li>
  );
}

/** With less than this beside the sidebar, one agent takes the place of the list instead of standing beside it. */
const besideFrom = 940;

export function TeamPage({ person, onPerson, onOpenAgent, onOpenTask, onToday }: { /** Whose column is open. */ person: string | null; onPerson: (memberId: string | null) => void; onOpenAgent: (memberId: string) => void; onOpenTask: (taskId: string) => void; onToday: () => void }) {
  const { id: spaceId } = useSpace(), zone = useZone(), link = useLink().state, offline = link === "offline" || link === "stopped";
  const teamRead = useResource("team"), dayRead = useResource("teamDay"), decisions = useResource("decisions").data, { stops, own } = useStops();
  const forYou = useForYou();
  const [clock, setClock] = useState(Date.now);
  useEffect(() => everyMinute(setClock), []);
  // The day turned, or is counted by another zone now: nothing of it is today's. Asked again when the link comes back, as no event says so. What was
  // read by another zone says that the zone itself may have changed since it was read.
  const past = turned(dayRead.data, clock, zone), day = past || !zone ? null : dayRead.data, rezoned = past && dayRead.data?.zone !== zone;
  useEffect(() => { if (past) for (const name of rezoned ? ["zone", "teamDay"] as const : ["teamDay"] as const) void ask("resource.refresh", { spaceId, ref: { name } }); }, [past, rezoned, zone, link, spaceId]);
  // It could not be read, and is not here yet: also while it is tried again.
  const [missed, setMissed] = useState(false), here = !!day, failed = dayRead.freshness === "failed" || dayRead.freshness === "saved";
  useEffect(() => { if (here) setMissed(false); else if (failed) setMissed(true); }, [here, failed]);
  const [track, room, fits] = useTrack(), [body, width] = useTrack(), beside = !width || width >= besideFrom;
  const team = teamRead.data, one = team?.members.find(member => member.id === person)?.id ?? null;
  const list = useRef<HTMLUListElement>(null), left = useRef<string | null>(null);
  const close = useCallback(() => { left.current = one; onPerson(null); }, [one, onPerson]);
  useEffect(() => {
    if (!one) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || (event.target as HTMLElement).closest("input, textarea, [role=menu], [role=dialog], [role=alertdialog]")) return;
      event.preventDefault(); close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [one, close]);
  // Closed with the keyboard in it: back to where it was opened.
  useEffect(() => {
    if (one || !left.current) return;
    if (document.activeElement === document.body) list.current?.querySelector<HTMLElement>(`[data-member="${CSS.escape(left.current)}"]`)?.focus({ preventScroll: true });
    left.current = null;
  }, [one]);
  if (!team) return <><PageHead title="团队" /><NothingYet read={teamRead} thing="团队" /></>;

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
    <ul aria-label="停住的" className="flex flex-col gap-2">{some.map(stop => <Standing key={stop.id} stop={stop} members={team.members} zone={zone} now={now} onOpenAgent={onOpenAgent} />)}</ul>
  );
  const all = (
    <section aria-label="谁在做什么" className="overflow-hidden rounded-lg border border-line-strong bg-card">
      <div className={`${columns} h-8 items-center text-caption text-muted-foreground`}>
        <span>今天</span><div ref={track} className="relative h-[18px]">{day && zone ? <Hours axis={axis} width={room} fits={fits} zone={zone} /> : <span role="status" className={`absolute left-0 top-0 whitespace-nowrap ${missed ? "text-foreground" : ""}`}>{missed ? "今天各段没读到" : "正在读今天各段"}</span>}</div><span>现在</span><span className="text-right">件数</span>
      </div>
      <ul ref={list}>
        {rows.map(row => {
          const { member, bars } = row, count = tasksOf(row.turns);
          return (
            <li key={member.id} aria-label={member.name} className={`${columns} min-h-12 border-t border-border ${member.id === one ? "bg-selected" : ""}`}>
              <button type="button" data-member={member.id} aria-expanded={member.id === one} onClick={() => member.id === one ? close() : onPerson(member.id)} className="group flex min-w-0 items-center gap-2.5 py-1 text-left">
                <Face id={member.id} name={member.name} />
                <span className="min-w-0 leading-[1.3]">
                  <b className="block truncate font-semibold group-hover:underline">{member.name}</b>
                  {member.runtime && <span className="block truncate text-caption text-muted-foreground">{vendorOf(member.runtime)}</span>}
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
        <button type="button" onClick={onToday} className="flex h-[30px] items-center gap-2 rounded-md px-2.5 text-label transition-colors duration-150 hover:bg-selected">
          <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${waitingForYou.dot}`} />{forYou} 件在今天等你<ChevronRight size={14} aria-hidden="true" className="text-muted-foreground" />
        </button>
      )}><Age read={dayRead.data && !past ? dayRead : teamRead} />{day && !day.whole && <span role="status" aria-label="今天的还没读全" title="今天的还没读全" className="flex flex-none text-muted-foreground"><LoaderCircle size={14} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /></span>}</PageHead>
      <div ref={body} className="flex min-h-0 flex-1">
        {one && !beside ? <Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent}>{standing(stops.filter(stop => stop.member.id === one))}<TodayWork id={one} now={now} onOpenTask={onOpenTask} /><WeekWork id={one} now={now} /></Person> : (
          <div className="min-w-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-3.5 px-7 py-4">
              {standing(stops)}
              {all}
              {one ? <><TodayWork key={one} id={one} now={now} onOpenTask={onOpenTask} /><WeekWork key={`week:${one}`} id={one} now={now} /></> : <RunsOn now={now} zone={zone} />}
            </div>
          </div>
        )}
        {one && beside && <aside className="flex min-h-0 w-[35%] min-w-[340px] max-w-[420px] flex-none border-l border-border"><Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent} /></aside>}
      </div>
    </div>
  );
}
