/**
 * 团队 · 成员 · 组织 (canvas board 42): who belongs together and who leads them, how much each squad is at, and what goes on between them today
 * (shared/squads.ts). An arrow is there only where something was said. What a thing was about, how it came out and whether it was too much are
 * counted by nothing yet, and not drawn. The name of a squad opens it in the place of them all (Squad.tsx, board 57).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUp, ChevronRight, LoaderCircle } from "lucide-react";
import { everyMinute, midnightOf } from "../../../shared/day";
import { hasTeamFile, heardToday, leftOutWords, seatsOf, squadOf } from "../../../shared/heard";
import { betweenSquads, halfway, loadOf, organised, squadsAt, type Between, type Load, type Named, type SquadShown } from "../../../shared/squads";
import type { Item } from "../../../shared/steps";
import { sessionsWaitingForYou, type TeamMember } from "../../../shared/team";
import { stopWords } from "../../../shared/waiting";
import { useLink, useListIf, useResource, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { comingOn, memberNow, triesAt } from "../../shell/state";
import { counted } from "../goals/look";
import { Age, NothingYet } from "../ReadState";
import { useForYou } from "../today/useForYou";
import { useStops } from "../today/useStops";
import { useTrust } from "../trust";
import { Face } from "./Face";
import { waitedFor } from "./handed";
import { Parts, type Part } from "./Parts";
import { Person } from "./Person";
import { Squad } from "./Squad";
import { Tabs, type Side } from "./Tabs";
import { Tell } from "./Tell";
import { useTrack } from "./Track";
import { useColumn } from "./useColumn";
import { useFlow } from "./useFlow";
import { useOfToday } from "./useOfToday";

/** Between two squads side by side: with room for what they said, or without. */
const wide = 92, narrow = 14;
/** As even as they go, the fuller rows first. */
function inRows<T>(all: readonly T[], width: number): T[][] {
  const most = width < 560 ? 1 : width < 860 ? 2 : 3, rows = Math.ceil(all.length / most), each = Math.floor(all.length / rows), over = all.length % rows;
  return Array.from({ length: rows }, (_, row) => all.slice(row * each + Math.min(row, over), (row + 1) * each + Math.min(row + 1, over)));
}

/** From the squads under it up to the one they report to. `gaps`: between each and the next. */
function Up({ width, gaps }: { width: number; gaps: readonly number[] }) {
  const sum = (some: readonly number[]) => some.reduce((all, one) => all + one, 0), each = (width - sum(gaps)) / (gaps.length + 1), at = [0, ...gaps].map((_, n) => each / 2 + n * each + sum(gaps.slice(0, n))), middle = width / 2;
  return (
    <svg aria-hidden="true" width={width} height={30} className="block text-muted-foreground">
      <path d={`${at.map(x => `M${x} 30V15`).join("")}M${at[0]} 15H${at.at(-1)}M${middle} 15V3M${middle - 3.5} 6.5 ${middle} 3l3.5 3.5`} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const Count = ({ words, count }: { words: string; count: number }) => <span className="whitespace-nowrap tabular-nums"><span className="sr-only">{words}</span>{count} 条</span>;
/** What two that stand side by side said to one another, each way by itself. */
function Sides({ there, back, title }: { there: Between | undefined; back: Between | undefined; title: (name: string) => string }) {
  const line = (d: string) => <svg viewBox="0 0 76 8" aria-hidden="true" className="h-2 w-[76px] text-text-secondary"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  const words = ({ from, to }: Between) => `${title(from)}发给${title(to)} `;
  return (
    <div style={{ width: wide }} className="flex flex-none flex-col items-center justify-center gap-2.5 text-label text-text-secondary">
      {there && <p className="flex flex-col items-center gap-0.5"><Count words={words(there)} count={there.count} />{line("M1 4H75M71.5 1 75 4l-3.5 3")}</p>}
      {back && <p className="flex flex-col-reverse items-center gap-0.5"><Count words={words(back)} count={back.count} />{line("M75 4H1M4.5 1 1 4l3.5 3")}</p>}
    </div>
  );
}

export function SquadsPage({ person, squad, onSide, onPart, onPerson, onSquad, onOpenAgent, onWork, onToday }: { /** Whose column is open. */ person: string | null; /** The one opened, by its name in the file. */ squad: string | null; onSide: (side: Side) => void; onPart: (part: Part) => void;
  onPerson: (memberId: string | null) => void; onSquad: (name: string | null) => void; onOpenAgent: (memberId: string) => void; /** To one Task on 协作. */ onWork: (taskId: string) => void; onToday: () => void }) {
  const zone = useZone(), link = useLink().state, offline = link === "offline" || link === "stopped", [clock, setClock] = useState(Date.now);
  useEffect(() => everyMinute(setClock), []);
  const owned = useListIf("ownSessions", useResource("ownOptions").data?.allowed === true).data, mine = owned && new Set(owned.map(item => item.sessionId));
  const fileRead = useResource("teamFile"), { read: dayRead, day: today } = useOfToday("teamDay", clock), meRead = useResource("me"), me = meRead.data, askedRead = useResource("decisions"), decisions = askedRead.data, own = useResource("team"), forYou = useForYou();
  const { workRead, work, team, stops, settled, missing, flow, now, byOf, members: ever } = useFlow(clock), workOld = useTrust(workRead) === "old", { own: held } = useStops();
  const members = team?.members, one = members?.find(member => member.id === person)?.id ?? null, shut = useCallback(() => onPerson(null), [onPerson]), { body, beside, shut: close } = useColumn(one, shut);
  const [box, width] = useTrack();
  // From before the messages were kept, it is being read again as well as one of another day.
  const day = today?.said as unknown ? today : null, unheard = !day && !!dayRead.error || !me && !!meRead.error;
  const head = (
    <PageHead title="团队"><Tabs at="members" onGo={onSide} /><span className="[&>*+*]:hidden">{([["team", own], ["file", fileRead], ["day", dayRead], ["work", workRead]] as const).map(([key, read]) => <Age key={key} read={read} />)}</span>
      {day && !day.whole && <span role="status" aria-label="今天的还没读全" title="今天的还没读全" className="flex flex-none text-muted-foreground"><LoaderCircle size={14} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /></span>}</PageHead>
  );
  const file = fileRead.data, here = file?.squads.find(each => each.name === squad), left = useRef<string | null>(null), gone = !!squad && !!file && fileRead.freshness === "current" && !here;
  // Written out of the file while it was open: there is nothing of it to show.
  useEffect(() => { if (gone) onSquad(null); }, [gone, onSquad]);
  // Back from one of them, the keyboard is at its name again.
  const opened = here?.name ?? null, drawn = !!members && !!file;
  useEffect(() => { if (!drawn) return; if (!opened && left.current && document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-squad="${CSS.escape(left.current)}"]`)?.focus({ preventScroll: true }); left.current = opened; }, [opened, drawn]);
  if (!members || !file) return <>{head}<div className="flex flex-none px-7 pt-4"><Parts at="squads" onGo={onPart} /></div><NothingYet read={members ? fileRead : own} thing="团队" again={[{ name: "team" }, { name: "teamFile" }]} /></>;

  const { top, squads } = organised(members, file), lead = members.find(member => member.lead) ?? null, of = squadOf(members, file), /* Also by a Session one had before, which a Task goes on naming. */ at = squadsAt(ever, file), waiting = sessionsWaitingForYou(decisions);
  // Counted only when the day was read to its end: a part of it would look like all. Of one squad what came to the person counts as well, and what of that is in no count is said; of all of them it is told on 今天.
  const heard = squads.length && day?.whole && zone && me ? heardToday({ day, members, file, decisions: here ? decisions : null, me: me.actorId ?? "", since: midnightOf(clock, zone).toISOString(), mine }) : null;
  const leftOut = heard && leftOutWords(heard), { pairs, up } = betweenSquads(heard?.all ?? [], of, lead?.id ?? null), known = !!work && settled && !missing, seated = (items: readonly Item[]) => items.map(item => ({ ...item, by: byOf(item.taskId, item) }));
  const loads = known ? loadOf(seated([...flow.long, ...flow.fine]), at) : null, stuck = known ? halfway(seated(flow.long), at) : [], titles = new Map(squads.map(({ name, title }) => [name, title])), title = (name: string) => titles.get(name) ?? name;
  const memberOf = (id: string | null) => members.find(member => member.id === id), nowOf = (member: TeamMember) => memberNow(member, waiting, held, offline);

  const mate = ({ id, name }: Named, named: boolean) => {
    const member = memberOf(id), words = <>{<span className="relative flex-none"><Face name={name} />{member && <span aria-hidden="true" className={`absolute -bottom-0.5 -right-0.5 size-2 rounded-full ring-2 ring-card ${nowOf(member).dot}`} />}</span>}{named && <span className="truncate font-semibold">{name}</span>}</>;
    if (!member) return <span key={name} title={name} className="flex min-w-0 items-center gap-2 text-text-secondary">{words}{!named && <span className="sr-only">{name}</span>}</span>;
    const { asks, coming, word } = nowOf(member), stop = stops.find(each => each.member.id === member.id);
    const told = [name, stop ? stopWords(stop.cause) : asks ? "在等你" : word, coming && !stop && !asks && triesAt(member.retryAt, zone, new Date(clock))].filter(Boolean).join("，");
    return <button key={member.id} type="button" data-opens={member.id} aria-label={told} title={told} aria-expanded={member.id === one} onClick={() => member.id === one ? close() : onPerson(member.id)} className={`flex min-w-0 items-center gap-2 rounded-md transition-opacity duration-150 hover:opacity-75 ${member.id === one ? "outline outline-2 outline-offset-2 outline-line-strong" : ""}`}>{words}</button>;
  };
  /** What there is to say of some of them now: how much they are at, who stands still, who waits for the person. */
  const stands = (ids: readonly string[], load: Load | null) => {
    const still = stops.filter(stop => ids.includes(stop.member.id)), names = (some: readonly TeamMember[]) => [...new Set(some.map(each => each.name))].join("、");
    const all = members.filter(member => ids.includes(member.id)), asking = all.filter(member => nowOf(member).asks && !still.some(stop => stop.member.id === member.id)), works = all.filter(member => nowOf(member).now === "working" && !nowOf(member).asks && !nowOf(member).stuck && !offline), stuck = all.filter(member => nowOf(member).stuck), parts: Array<[key: string, words: ReactNode]> = [];
    if (load?.going) parts.push(["going", `${counted(load.going, work!.more)}在办`]);
    // At something that is no Task, as answering somebody is. Of a list of everybody the dots say it.
    else if (load && works.length) parts.push(["works", `${names(works)}在忙`]);
    if (load?.waiting) parts.push(["waiting", `${counted(load.waiting, work!.more)}等着接`]);
    if (load?.held) parts.push(["held", `${load.going || load.waiting ? "另有 " : ""}${counted(load.held, work!.more)}在手上`]);
    for (const why of new Set(still.map(stop => stopWords(stop.cause)))) parts.push([why, <span className="text-destructive">{names(still.filter(stop => stopWords(stop.cause) === why).map(stop => stop.member))}{why}</span>]);
    if (stuck.length) parts.push(["stuck", <span className="text-text-secondary">{names(stuck)}可能卡住</span>]);
    if (asking.length) parts.push(["asks", <span className="text-warning">{names(asking)}在等你</span>]);
    const coming = all.filter(member => nowOf(member).coming && !asking.includes(member) && !still.some(stop => stop.member.id === member.id));
    if (coming.length) parts.push(["coming", `${names(coming)}${comingOn.word}`]);
    if (!parts.length && load && !work!.more && all.length && all.every(member => nowOf(member).now === "idle" && !nowOf(member).coming)) parts.push(["idle", all.length > 1 ? "都空着" : "空着"]);
    return parts.map(([key, words], n) => <span key={key}>{n > 0 && "，"}{words}</span>);
  };
  const card = ({ name, title: called, lead: head, people }: SquadShown, besides: readonly string[]) => {
    const told = up.get(name), far = pairs.filter(pair => pair.from === name && !besides.includes(pair.to));
    return (
      <section key={name} aria-label={called} className="flex min-w-0 flex-1 flex-col gap-2.5 rounded-lg border border-line-strong bg-card px-4 py-3.5">
        <div className="flex items-baseline gap-3"><h2 title={called} className="min-w-0 truncate text-[15px] font-semibold"><button type="button" data-squad={name} onClick={() => onSquad(name)} className="max-w-full truncate rounded-sm hover:underline">{called}</button></h2>{!!told && <span className="ml-auto flex flex-none items-center gap-1 text-label text-text-secondary"><ArrowUp size={13} aria-hidden="true" />今天报{lead ? lead.name : "统筹"} <span className="tabular-nums">{told} 条</span></span>}</div>
        <div className="flex min-h-[30px] flex-wrap items-center gap-x-3 gap-y-2">
          {head && <><span className="flex min-w-0 items-center gap-2">{mate(head, true)}<span className="flex-none text-label text-text-secondary">组长</span></span>{people.length > 0 && <span aria-hidden="true" className="h-[26px] w-px flex-none bg-line-strong" />}</>}
          {people.map(each => mate(each, !head && people.length < 3))}
          {!head && <span className="ml-auto flex-none text-label text-text-secondary">{lead ? lead.name : "统筹"}直接管</span>}
        </div>
        <p className="min-h-[1.5em]">{stands([head, ...people].flatMap(each => each?.id ? [each.id] : []), loads && (loads.get(name) ?? { going: 0, waiting: 0, held: 0 }))}</p>
        {far.length > 0 && <ul className="flex flex-wrap gap-x-4 gap-y-1 text-label text-text-secondary">{far.map(({ to, count }) => <li key={to} className="flex items-center gap-1"><ArrowRight size={13} role="img" aria-label="发给" />{title(to)} <span className="tabular-nums">{count} 条</span></li>)}</ul>}
      </section>
    );
  };

  const seats = seatsOf(members, file), faceOf = (name: string, seat = seats.get(name)) => {
    const stop = seat && stops.find(each => each.member.id === seat.id), { asks, word } = seat ? nowOf(seat) : { asks: false, word: null };
    return { body: mate({ id: seat?.id ?? null, name: seat?.name ?? name }, true), under: stop ? <span title={stopWords(stop.cause)} className="text-destructive">{stopWords(stop.cause)}</span> : asks ? <span className="text-warning">在等你</span> : word };
  };
  const spoke = here && heard?.rows.find(each => each.id === `squad:${here.name}`) || null;
  const rows = squads.length && width ? inRows(squads, width) : [], longest = stuck[0], since = longest?.item.since ? Math.max(0, now - Date.parse(longest.item.since)) : null;
  const way = (from: SquadShown, to: SquadShown) => pairs.find(pair => pair.from === from.name && pair.to === to.name), gapsOf = (row: readonly SquadShown[]) => row.slice(1).map((next, n) => way(row[n]!, next) || way(next, row[n]!) ? wide : narrow);
  const above = squads.length ? top : top.filter(id => id === lead?.id), rest = squads.length ? [] : top.filter(id => id !== lead?.id), written = hasTeamFile(file), called = (id: string): Named => ({ id, name: memberOf(id)!.name });
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      {head}
      <div ref={body} className="flex min-h-0 flex-1">
        {one && !beside ? <Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent} /> : (
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-7 py-4">
              {here ? <>
                <Squad key={here.name} squad={here} file={file} members={members} lead={lead} said={spoke} asked={!!decisions} faceOf={name => faceOf(name)} leadFace={lead && faceOf(lead.name, lead)} seatOf={name => seats.get(name)} onBack={() => onSquad(null)} />
                {unheard && <p role="status" className="text-text-secondary">今天谁跟谁说过话没读到</p>}
                {spoke && !decisions && askedRead.freshness !== "checking" && <p role="status" className="text-text-secondary">到你的有哪些没读到</p>}
                {leftOut && <p className="text-text-secondary">今天说的话里没算进来的：{leftOut}</p>}
              </> : <>
              <div className="flex"><Parts at="squads" onGo={onPart} /></div>
              <div ref={box}>
                {(above.length > 0 || !!forYou) && <section aria-label={lead?.name ?? "没进组的"} className={`mx-auto flex min-h-[58px] w-full flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-line-strong bg-card px-4 py-3 ${squads.length ? "max-w-[520px]" : ""}`}>
                  {above.map(id => mate(called(id), true))}
                  {!!forYou && <button type="button" onClick={onToday} className="ml-auto flex flex-none items-center gap-1 rounded-sm text-warning hover:underline">等你 {forYou} 件<ChevronRight size={14} aria-hidden="true" /></button>}
                </section>}
                {rows.map((row, line) => {
                  const gaps = gapsOf(row);
                  return (
                    <div key={line}>
                      {line === 0 && above.length > 0 && width >= 560 ? <Up width={width} gaps={gaps} /> : <div className="h-3.5" />}
                      <div className="flex items-stretch">
                        {row.map((each, n) => {
                          const next = row[n + 1];
                          return [card(each, [row[n - 1], next].flatMap(beside => beside ? [beside.name] : [])),
                            next && (gaps[n] === wide ? <Sides key={`${each.name}>`} there={way(each, next)} back={way(next, each)} title={title} /> : <span key={`${each.name}>`} style={{ width: gaps[n] }} className="flex-none" />)];
                        })}
                      </div>
                    </div>
                  );
                })}
                {(rest.length > 0 || !written) && <section aria-label={written ? "还没分组" : "还没有队伍文件"} className="mt-3.5 flex flex-col gap-3 rounded-lg border border-line-strong bg-card px-4 py-3.5">
                  <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1"><h2 className="text-[15px] font-semibold">{written ? "还没分组" : "还没有队伍文件"}</h2>{!written && <p>看不出谁跟谁一组，装了就能看。</p>}</div>
                  {rest.length > 0 && <><div className="flex flex-wrap items-center gap-x-6 gap-y-3">{rest.map(id => mate(called(id), true))}</div>
                  <p>{stands(rest, null)}</p></>}
                </section>}
              </div>
              {longest && <section aria-label="卡在两个组中间" className="flex min-h-[50px] flex-none flex-wrap items-center gap-x-3.5 gap-y-1 rounded-lg border border-line-strong bg-card px-4 py-2">
                <b className="flex-none font-semibold">{counted(stuck.length, work!.more)}卡在两个组中间</b>
                <span className="min-w-0 flex-1 basis-60 truncate" title={longest.item.title ?? undefined}><span className="text-text-secondary">{title(longest.from)}{longest.item.back ? "退回" : "交"}的，{title(longest.to)}{since === null ? "还没接" : ` ${waitedFor(since)}没接`}：</span>{longest.item.title}</span>
                <button type="button" onClick={() => onWork(longest.item.taskId!)} className="flex flex-none items-center gap-1 rounded-sm text-text-secondary hover:text-foreground hover:underline">看这一件<ChevronRight size={14} aria-hidden="true" /></button>
              </section>}
              {squads.length > 0 && <>
                {unheard && <p role="status" className="text-text-secondary">今天谁跟谁说过话没读到</p>}
                {(missing || !work && workOld) && <p role="status" className="text-text-secondary">哪个组手上有几件没读全</p>}
                {leftOut && <p className="text-text-secondary">今天说的话里没算进来的：{leftOut}</p>}
              </>}
              </>}
            </div>
            {lead?.chat && me?.mayMessage !== false && !one && <div className="px-2"><Tell key={here?.name ?? ""} about={here ? { key: `squad:${here.name}`, name: here.title, label: `想让${here.title}怎么改`, asks: "比如：两次没过就告诉我" } : { key: "squads", name: "怎么分组", label: "想怎么分组、谁报给谁", asks: "想怎么分组、谁报给谁，直接说" }} lead={lead} onOpenAgent={onOpenAgent} /></div>}
          </div>
        )}
        {one && beside && <aside className="flex min-h-0 w-[35%] min-w-[340px] max-w-[420px] flex-none border-l border-border"><Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent} /></aside>}
      </div>
    </div>
  );
}
