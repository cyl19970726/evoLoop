/**
 * 团队 · 协作 · 谁收到什么 (canvas board 83): how much was said today by whom, how far up it went, and the latest of it (shared/heard.ts). A line is a
 * squad where squads are written, else one agent. Why a thing went where it did, whether it was too much, and the way one took from hand to hand are
 * told by nothing yet, and not drawn.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronRight, LoaderCircle, Users } from "lucide-react";
import { clockTime, everyMinute, midnightOf } from "../../../shared/day";
import { hasTeamFile, heardToday, leftOutWords, type Heard, type HeardRow } from "../../../shared/heard";
import type { TeamMember } from "../../../shared/team";
import { useListIf, useResource, useResources, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { Age, NothingYet } from "../ReadState";
import { plainCodeText } from "../agent/Markdown";
import { Face } from "./Face";
import { PartsAlone, WorkParts, type WorkPart } from "./Parts";
import { Person } from "./Person";
import { Tabs, type Side } from "./Tabs";
import { useColumn } from "./useColumn";
import { useOfToday } from "./useOfToday";

/** How many of the latest are shown, each of them read by itself. */
const latest = 8;
type Count = "own" | "others" | "lead" | "you";
const inks = { own: "bg-muted-foreground/60", others: "bg-muted-foreground/60", lead: "bg-(--running)", you: "bg-warning" } as const;

/** As long as its number is, against the most there are of its colour: one of a few must not look like one of many beside it. What came to the person is a mark. */
function Bar({ row, of, rows }: { row: HeardRow; of: Count; rows: readonly HeardRow[] }) {
  const count = row[of], ink = of === "you" && !row.waits ? "bg-muted-foreground/60" : inks[of], most = Math.max(...rows.flatMap(each => of === "lead" ? [each.lead] : [each.own, each.others]));
  return (
    <span className="flex items-center gap-2.5 tabular-nums">
      {count > 0 && <span aria-hidden="true" style={of === "you" ? undefined : { width: `calc((100% - 52px) * ${count / most})` }} className={`hidden h-3.5 min-w-1 flex-none rounded-[2px] @[560px]:block ${of === "you" ? "w-3.5" : ""} ${ink}`} />}
      <span className={!count ? "text-muted-foreground" : of === "you" && row.waits ? "text-warning @[560px]:text-foreground" : ""}>{count}</span>
    </span>
  );
}

function Levels({ rows, squads, leftOut, asked, nameOf }: { rows: HeardRow[]; squads: boolean; leftOut: string | null; /** Whether what came to this person was read. */ asked: boolean; nameOf: (row: HeardRow) => ReactNode }) {
  const columns = ([["own", "组里自己说的"], ["others", squads ? "发给组外的" : "跟别人说的"], ["lead", "报给统筹的"], ["you", "到你的"]] as const)
    .filter(([of]) => of === "own" ? squads : of === "others" ? !squads || rows.some(row => row.others) : of === "you" ? asked : true);
  return (
    <section aria-label="今天的消息停在哪一层" className="@container overflow-hidden rounded-lg border border-line-strong bg-card">
      <table className="w-full table-fixed border-collapse">
        <thead><tr className="h-8 text-label text-text-secondary"><td className="w-[92px] @[560px]:w-[150px]" />{columns.map(([of, name]) => <th key={of} scope="col" className={`px-1.5 text-left font-normal @[560px]:px-3 ${of === "you" ? "@[560px]:w-[104px]" : ""}`}>{name}</th>)}</tr></thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.id} className="h-12 border-t border-border">
              <th scope="row" className="truncate pl-4 pr-2 text-left font-semibold">{nameOf(row)}</th>
              {columns.map(([of]) => <td key={of} className="px-1.5 @[560px]:px-3">{of === "own" && row.squad === null ? null : <Bar row={row} of={of} rows={rows} />}</td>)}
            </tr>
          ))}
          {leftOut && <tr className="h-12 border-t border-line-strong bg-background text-text-secondary"><th scope="row" className="py-1.5 pl-4 pr-2 text-left font-normal">没算进来的</th><td colSpan={columns.length} className="px-1.5 py-1.5 tabular-nums @[560px]:px-3">{leftOut}</td></tr>}
        </tbody>
      </table>
    </section>
  );
}

function Recent({ all, members, titleOf, onPerson, onOpenAgent, onToday }: { all: Heard[]; members: readonly TeamMember[]; /** What a squad is called, by its name in the file. */ titleOf: (squad: string) => string; onPerson: (memberId: string) => void; onOpenAgent: (memberId: string) => void; onToday: () => void }) {
  const zone = useZone(), words = useResources("messageWords", all.flatMap(one => one.asked || one.inserted ? [] : [one.id]));
  const who = (id: string, face: boolean) => {
    const member = members.find(each => each.id === id)!;
    return <button type="button" data-opens={face ? id : undefined} onClick={() => onPerson(id)} className="flex min-w-0 items-center gap-2 rounded-sm hover:underline">{face && <Face name={member.name} size="small" />}<span className="truncate">{member.name}</span></button>;
  };
  // Nobody's face: it is no one of them that can be opened. A long name goes on in a second line, for cut short it would read as the squad itself.
  const oneOf = (squad: string) => <span title="这几个人签同一个身份，分不出是哪一个" className="flex min-w-0 items-center gap-2"><span aria-hidden="true" className="flex size-6 flex-none items-center justify-center rounded-md border border-line-strong bg-selected text-text-secondary"><Users size={16} /></span><span className="min-w-0 break-words">{titleOf(squad)}里的一个</span></span>;
  return (
    <section aria-labelledby="heard-latest" className="flex flex-col">
      <h2 id="heard-latest" className="flex h-8 items-center text-label font-semibold">最近的</h2>
      <ul className="@container rounded-lg border border-line-strong bg-card px-4">
        {all.map(({ id, at, from, squad, to, asked, inserted }) => {
          const read = words.get(id), said = asked ? plainCodeText(asked.words) : read?.data?.words;
          return (
            <li key={id} className="grid min-h-12 grid-cols-[44px_minmax(0,1fr)_14px_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1 border-t border-border py-2 first:border-t-0 @[640px]:grid-cols-[44px_132px_14px_104px_minmax(0,1fr)_auto]">
              <time dateTime={at} className="text-label tabular-nums text-text-secondary">{clockTime(at, zone)}</time>
              {from === null ? oneOf(squad) : who(from, true)}
              <ChevronRight size={16} role="img" aria-label="发给" className="text-muted-foreground" />
              {to === null ? <span className={asked?.state === "open" ? "text-warning" : ""}>你</span> : who(to, false)}
              {inserted && to !== null
                ? <button type="button" onClick={() => onOpenAgent(to)} className="col-span-full flex w-fit min-w-0 items-center gap-1 rounded-sm text-text-secondary hover:underline @[640px]:col-span-1"><span className="truncate">插进它正在做的，原话在对话里</span><ChevronRight size={16} aria-hidden="true" className="flex-none" /></button>
                : <span title={said} className={`col-span-full min-w-0 truncate @[640px]:col-span-1 ${said ? "" : "text-text-secondary"}`}>{said ?? (read ? "说了什么没读到" : "正在读")}</span>}
              {asked && (asked.state === "open"
                ? <button type="button" onClick={onToday} className="col-span-full flex w-fit items-center gap-1 rounded-sm text-label text-warning hover:underline @[640px]:col-span-1">在今天等你<ChevronRight size={16} aria-hidden="true" /></button>
                : <span className="col-span-full text-label text-text-secondary @[640px]:col-span-1">{asked.state === "answered" ? "你答过了" : "过了时间"}</span>)}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function HeardPage({ person, onSide, onPart, onPerson, onOpenAgent, onToday }: { /** Whose column is open. */ person: string | null; onSide: (side: Side) => void; onPart: (part: WorkPart) => void;
  onPerson: (memberId: string | null) => void; onOpenAgent: (memberId: string) => void; onToday: () => void }) {
  const zone = useZone(), teamRead = useResource("team"), fileRead = useResource("teamFile"), meRead = useResource("me"), askedRead = useResource("decisions");
  const owned = useListIf("ownSessions", useResource("ownOptions").data?.allowed === true).data, mine = owned && new Set(owned.map(item => item.sessionId));
  const [now, setNow] = useState(Date.now);
  useEffect(() => everyMinute(setNow), []);
  const { read: dayRead, day: today } = useOfToday("teamDay", now);
  const members = teamRead.data?.members, one = members?.find(member => member.id === person)?.id ?? null, shut = useCallback(() => onPerson(null), [onPerson]), { body, beside, shut: close } = useColumn(one, shut);
  // From before the messages were kept, it is being read again as well as one of another day.
  const day = today?.said as unknown ? today : null;
  const head = (
    <PageHead title="团队"><Tabs at="work" onGo={onSide} /><span className="[&>*+*]:hidden">{([["day", dayRead], ["team", teamRead], ["file", fileRead], ["asked", askedRead]] as const).map(([key, read]) => <Age key={key} read={read} />)}</span>
      {day && !day.whole && <span role="status" aria-label="今天的还没读全" title="今天的还没读全" className="flex flex-none text-muted-foreground"><LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /></span>}</PageHead>
  );
  const missed = [teamRead, dayRead, fileRead, meRead].find(read => !read.data);
  if (missed || !members || !day || !zone) return <>{head}<PartsAlone at="heard" onGo={onPart} /><NothingYet read={missed ?? { ...dayRead, data: null, ...dayRead.freshness === "current" && { freshness: "checking" as const } }} thing="团队" again={[{ name: "team" }, { name: "teamDay" }, { name: "teamFile" }, { name: "me" }]} /></>;

  const file = fileRead.data!, heard = heardToday({ day, members, file, decisions: askedRead.data, me: meRead.data!.actorId ?? "", since: midnightOf(now, zone).toISOString(), mine }), { rows, all } = heard, leftOut = leftOutWords(heard);
  const nameOf = ({ id, squad }: HeardRow) => squad ?? members.find(member => member.id === id)?.name;
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      {head}
      <div ref={body} className="flex min-h-0 flex-1">
        {one && !beside ? <Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent} /> : (
          <div className="min-w-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-3.5 px-7 py-4">
              <div className="flex"><WorkParts at="heard" onGo={onPart} /></div>
              {!hasTeamFile(file) ? <p>这个项目还没有队伍文件，认不出话是谁说的。装了就能看。</p> : <>
              {/* With only the lead speaking there is no line to draw: what it says goes down, and stands among the latest. */}
              {rows.length > 0 && (all.length > 0 || leftOut) ? <div><h2 className="flex h-8 items-center text-label font-semibold">今天的消息停在哪一层</h2><Levels rows={rows} squads={file.squads.length > 0} leftOut={leftOut} asked={!!askedRead.data} nameOf={nameOf} /></div>
                : leftOut ? <p>今天没算进来的：{leftOut}</p> : !all.length && day.whole && <p>今天还没有谁跟谁说过话。</p>}
              {!askedRead.data && askedRead.freshness !== "checking" && <p role="status" className="text-text-secondary">到你的有哪些没读到</p>}
              {all.length > 0 && <Recent all={all.slice(0, latest)} members={members} titleOf={name => file.squads.find(squad => squad.name === name)?.title ?? name} onPerson={onPerson} onOpenAgent={onOpenAgent} onToday={onToday} />}
              </>}
            </div>
          </div>
        )}
        {one && beside && <aside className="flex min-h-0 w-[35%] min-w-[340px] max-w-[420px] flex-none border-l border-border"><Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent} /></aside>}
      </div>
    </div>
  );
}
