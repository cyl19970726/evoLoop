/**
 * 团队 · 能力 (canvas board 64): who can do what, by what each was really tried at, which skills it has, and what it needs and has not (shared/abilities.ts).
 * A column nobody has or was given anything in is not drawn, nor are the groups of agents and the versions of a skill, for nothing says them yet. It is there to
 * be looked at: a name opens that agent beside the table.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Snapshot } from "../../../shared/bridge";
import { abilitiesOf, asksStanding, inChinese, lapsedWords, type Cell, type Kind } from "../../../shared/abilities";
import { everyMinute, shortDay, type Zone } from "../../../shared/day";
import { useResource, useResources, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { Age, NothingYet } from "../ReadState";
import { Ability, skillRef } from "./Ability";
import { Face } from "./Face";
import { Parts, type Part } from "./Parts";
import { Person } from "./Person";
import { answered, roleFacts, useAnswered, without } from "./role-facts";
import { dotted, marks, markWords, Sign, unsaid } from "./Sign";
import { Tabs, type Side } from "./Tabs";
import { Tell } from "./Tell";
import { useColumn } from "./useColumn";
import { useVendor } from "./useVendor";

const kinds: Record<Kind, string> = { general: "通用", skill: "业务" };
const waitMs = 1_000;

/** `dot`: what is said where there is no cell. */
function At({ cell, dot, zone, now }: { cell: Cell | null; dot: string; zone: Zone; now: number }) {
  const day = cell?.at && zone && shortDay(cell.at, zone, now), how = cell && [day && (cell.mark === "untried" ? lapsedWords(day) : `${day} 试的`), cell.why].filter(Boolean).join("，");
  const said = !cell ? dot : how ? `${markWords[cell.mark]}：${how}` : markWords[cell.mark];
  // More than the mark itself is under the pointer: a dot is not to be hit.
  return <span role="img" aria-label={said} title={said} className="mx-auto flex h-[26px] w-[30px] items-center justify-center"><Sign mark={cell?.mark ?? null} /></span>;
}

/** Where columns lie under what stays in sight at that side of the table: a press goes on to them. By the keyboard one goes from column to column. */
function More({ side, onGo }: { side: "left" | "right"; onGo: () => void }) {
  const Icon = side === "left" ? ChevronLeft : ChevronRight, words = side === "left" ? "左边还有" : "右边还有";
  return <button type="button" tabIndex={-1} aria-label={words} title={words} onClick={onGo} className={`absolute top-1.5 flex size-6 items-center justify-center rounded-full border border-line-strong bg-raised text-foreground hover:bg-selected ${side === "left" ? "left-full ml-1.5" : "right-full mr-1.5"}`}><Icon size={14} aria-hidden="true" /></button>;
}

export function AbilityPage({ person, ability, onSide, onPart, onPerson, onAbility, onOpenAgent }: { /** Whose column is open. */ person: string | null; /** The key of the one that is opened in the place of the table. */ ability: string | null; onSide: (side: Side) => void; onPart: (part: Part) => void;
  onPerson: (memberId: string | null) => void; onAbility: (key: string | null) => void; onOpenAgent: (memberId: string) => void }) {
  const zone = useZone(), teamRead = useResource("team"), team = teamRead.data, settingsRead = useAnswered(useResource("roleSettings")), settings = settingsRead.data?.items, skillsRead = useAnswered(useResource("roleSkills")), skills = skillsRead.data?.items;
  const [now, setNow] = useState(Date.now), vendorFor = useVendor(now);
  useEffect(() => everyMinute(setNow), []);
  const roles = [...new Set(team?.members.map(member => member.roleId))], trials = useResources("roleTrials", roles);
  const asked = roles.filter(id => team!.members.some(member => member.roleId === id && asksStanding(member, trials.get(id)?.data?.items ?? null))), standings = useResources("roleStanding", asked);
  const pending = (id: string) => !trials.has(id) || asked.includes(id) && !standings.has(id);
  const one = team?.members.find(member => member.id === person)?.id ?? null, shut = useCallback(() => onPerson(null), [onPerson]), { body, beside, shut: close } = useColumn(one, shut);
  // The columns are made of what all of them have, so for a moment the last of them is waited for; after that each part comes as it is read.
  const [opened, setOpened] = useState(false), [waited, setWaited] = useState(false), here = waited || [settingsRead, skillsRead].every(answered) && !roles.some(pending);
  useEffect(() => { const timer = setTimeout(() => setWaited(true), waitMs); return () => clearTimeout(timer); }, []);
  if (team && here && !opened) setOpened(true);
  // Whether there are columns under what stays at the left, and at the right.
  const [before, setBefore] = useState(false), [under, setUnder] = useState(false), moved = useRef<HTMLElement | null>(null), watch = useCallback((box: HTMLElement | null) => {
    moved.current = box; if (!box) return;
    const look = () => { setBefore(box.scrollLeft > 1); setUnder(box.scrollLeft + box.clientWidth < box.scrollWidth - 1); }, sizes = new ResizeObserver(look);
    sizes.observe(box); sizes.observe(box.firstElementChild!); box.addEventListener("scroll", look, { passive: true });
    return () => { sizes.disconnect(); box.removeEventListener("scroll", look); };
  }, []);

  const me = useResource("me").data, left = useRef<string | null>(null);
  // Back from one of them, the keyboard is at its column again, which may be far to the side of a table drawn anew.
  useEffect(() => {
    const column = !ability && left.current && document.activeElement === document.body ? document.querySelector<HTMLElement>(`[data-ability="${CSS.escape(left.current)}"]`) : null;
    column?.focus({ preventScroll: true }); column?.scrollIntoView({ block: "nearest", inline: "center" });
    left.current = ability;
  }, [ability]);
  // In one of them it begins at the way back. Not where that is drawn anew, after somebody who stood in its place: then it is at their line (useColumn).
  useEffect(() => { if (ability && opened && document.activeElement === document.body) document.querySelector<HTMLElement>("[data-back]")?.focus({ preventScroll: true }); }, [ability, opened]);
  // Any of them may be the one that was read before and not again: it is said once, of the one from longest ago.
  const each = (kind: string, reads: ReadonlyMap<string, Snapshot<unknown>>, ids: readonly string[]) => ids.flatMap(id => reads.has(id) ? [[`${kind}:${id}`, reads.get(id)!] as const] : []);
  const reads = [["team", teamRead] as const, ["settings", settingsRead] as const, ["skills", skillsRead] as const, ...each("trials", trials, roles), ...each("standing", standings, asked)]
    .sort(([, a], [, b]) => (a.readAt ? Date.parse(a.readAt) : Infinity) - (b.readAt ? Date.parse(b.readAt) : Infinity) || 0);
  const head = <PageHead title="团队"><Tabs at="members" onGo={onSide} /><span className="[&>*+*]:hidden">{reads.map(([key, read]) => <Age key={key} read={read} />)}</span></PageHead>;
  if (!team || !opened) return <>{head}<NothingYet read={team ? { ...teamRead, error: null, freshness: "checking" } : teamRead} thing="团队" again={[{ name: "team" }]} /></>;

  const { columns, rows } = abilitiesOf(team.members, id => roleFacts(id, { trials: pending(id) ? null : trials.get(id)!, standing: standings.get(id)?.data ?? null, settings: settingsRead, skills: skillsRead }), now);
  const drawn = ([mark]: (typeof marks)[number]) => rows.some(row => row.cells.some(cell => cell?.mark === mark)), seen = marks.filter(drawn);
  // That nobody said so is known by the settings, and of a skill by the skills: only those that are to be there are told.
  const dotOf: Record<Kind, string> = { skill: unsaid, general: settings || without(settingsRead) ? unsaid : answered(settingsRead) ? "要不要用没读到" : "要不要用，正在读" };
  /** All that a dot says somewhere in the table. */
  const dots = [...new Set([...rows.flatMap(row => row.cells.flatMap((cell, n) => cell || row.unread.includes(columns[n]!.kind) ? [] : [dotOf[columns[n]!.kind]])), ...dotted.filter(drawn).map(([, words]) => words)])];
  const groups = (["general", "skill"] as const).map(kind => ({ kind, columns: columns.filter(column => column.kind === kind) })).filter(group => group.columns.length > 0);
  const lacking = rows.some(row => row.lacks?.length), counted = columns.some(column => column.can !== null), unread = rows.some(row => row.unread.length > 0);
  const reading: Record<Kind, boolean> = { general: roles.some(pending), skill: !answered(skillsRead) };
  // With no column of that kind there is no cell to say it in.
  const nowhere = (kind: Kind) => !groups.some(group => group.kind === kind) && rows.some(row => row.unread.includes(kind));

  // Whose line it is and what they lack stay in sight, and what lies under either fades there. With nobody lacking anything the edge at the right is one of its own.
  const edge = `sticky right-0 z-10 ${under ? "before:pointer-events-none before:absolute before:inset-y-0 before:right-full before:w-7 before:border-r before:border-line-strong before:bg-linear-to-l before:from-background before:to-transparent" : ""}`, lacks = `bg-card ${edge}`;
  const pinned = `sticky left-0 z-10 w-[140px] min-w-[140px] max-w-[140px] pl-3 pr-2 text-left @[560px]:w-[200px] @[560px]:min-w-[200px] @[560px]:max-w-[200px] @[560px]:pl-4 ${before ? "after:pointer-events-none after:absolute after:inset-y-0 after:left-full after:w-7 after:border-l after:border-line-strong after:bg-linear-to-r after:from-background after:to-transparent" : ""}`;
  /** The names over the columns keep off what is pressed to go on. */
  const clear = `${before ? "left-[176px] @[560px]:left-[236px]" : ""} ${!under ? "" : lacking ? "right-[144px] @[560px]:right-[168px]" : "right-9"}`;
  /** As far as there are columns in sight, but for one that goes along. */
  const go = (way: 1 | -1) => {
    const box = moved.current!, first = box.querySelector("tr")!, room = box.clientWidth - (first.firstElementChild as HTMLElement).offsetWidth - (first.lastElementChild as HTMLElement).offsetWidth;
    box.scrollBy({ left: way * Math.max(92, room - 92), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };
  /** Where nobody lacks anything there is only the edge. */
  const last = <td aria-hidden="true" className={`${edge} p-0`} />;
  const table = (
    <section ref={watch} aria-label="谁会什么" className="@container scroll-pl-[204px] scroll-pr-[120px] overflow-x-auto rounded-lg border border-line-strong bg-card">
      <table className="w-full border-collapse">
        <thead>
          <tr className="h-7 align-bottom text-label text-muted-foreground">
            <td className={`${pinned} bg-card`}>{before && <More side="left" onGo={() => go(-1)} />}</td>
            {groups.map(({ kind, columns }, n) => <th key={kind} scope="colgroup" colSpan={columns.length} className={`px-2 font-normal ${n ? "border-l border-border" : ""}`}><span className={`inline-block ${before || under ? "sticky" : ""} ${clear}`}>{kinds[kind]}</span></th>)}
            <td className={lacking ? `${lacks} w-full` : `${edge} p-0`}>{under && <More side="right" onGo={() => go(1)} />}</td>
          </tr>
          <tr className="h-9">
            <td className={`${pinned} bg-card`} />
            {columns.map(column => <th key={column.key} scope="col" title={inChinese(column.about) ?? column.name} className={`${column.kind === "skill" ? "min-w-[92px]" : "min-w-[78px]"} px-1.5 py-1 text-center text-label font-normal leading-[1.3] text-foreground [overflow-wrap:anywhere]`}><button type="button" data-ability={column.key} onClick={() => onAbility(column.key)} className="rounded-sm hover:underline">{column.name}</button></th>)}
            {lacking ? <th scope="col" className={`${lacks} whitespace-nowrap px-3 text-left @[560px]:px-6 text-label font-normal text-muted-foreground`}>干活缺什么</th> : last}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, n) => {
            const member = team.members[n]!;
            return (
              <tr key={row.id} aria-label={member.name} className={`h-[45px] border-t border-border ${row.id === one ? "[&>*]:bg-selected" : ""}`}>
                <th scope="row" className={`${pinned} bg-card font-normal`}>
                  <button type="button" data-opens={member.id} aria-expanded={member.id === one} onClick={() => member.id === one ? close() : onPerson(member.id)} className="group flex w-full min-w-0 items-center gap-2.5 text-left">
                    <Face name={member.name} />
                    <span className="min-w-0 leading-[1.3]">
                      <b title={member.name} className="block truncate font-semibold group-hover:underline">{member.name}</b>
                      {vendorFor(member) && <span className="block truncate text-caption text-muted-foreground">{vendorFor(member)}</span>}
                    </span>
                  </button>
                </th>
                {groups.flatMap(({ kind, columns: own }) => row.unread.includes(kind) ? [<td key={kind} colSpan={own.length} className="text-center text-label text-text-secondary">{(kind === "general" ? pending(member.roleId) : reading.skill) ? "正在读" : "没读到"}</td>]
                  : own.map(column => <td key={column.key} className="text-center"><At cell={row.cells[columns.indexOf(column)]!} dot={dotOf[column.kind]} zone={zone} now={now} /></td>))}
                {!lacking ? last : <td className={`${lacks} break-keep px-3 @[560px]:px-6 ${row.lacks?.length ? "text-destructive" : "text-muted-foreground"}`}>{row.lacks && <div className="min-w-[84px] [overflow-wrap:anywhere]">{row.lacks.join("、") || "不缺"}</div>}</td>}
              </tr>
            );
          })}
          {counted && (
            <tr className="h-[42px] border-t border-line-strong [&>*]:bg-background">
              <th scope="row" className={`${pinned} font-normal text-text-secondary`}>几个人真会</th>
              {columns.map(({ key, can }) => <td key={key} className={`text-center font-semibold tabular-nums ${can !== null && can < 2 ? "text-destructive" : ""}`}>{can}</td>)}
              {lacking ? <td className={lacks} /> : last}
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );

  const at = columns.findIndex(column => column.key === ability), column = columns[at], lead = team.members.find(member => member.lead);
  const all = column ? rows.flatMap((row, n) => row.cells[at] || row.unread.includes(column.kind) ? [{ member: team.members[n]!, cell: row.cells[at] ?? null, reading: column.kind === "general" ? pending(team.members[n]!.roleId) : reading.skill }] : []) : [];

  // What is read here is known here: beside the table nothing of it is waited for once more.
  const role = team.members.find(member => member.id === one)?.roleId;
  const somebody = one && role && <Person key={one} id={one} reads={{ trials: trials.get(role), standing: standings.get(role), settings: settingsRead, skills: skillsRead }} now={now} onClose={close} onOpenAgent={onOpenAgent} />;

  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      {head}
      <div ref={body} className="flex min-h-0 flex-1">
        {one && !beside ? somebody : (
          <div className="flex min-w-0 flex-1 flex-col">
            {column ? <>
              <div className="min-h-0 flex-1 overflow-y-auto px-7 py-4">
                <Ability key={column.key} column={column} all={all} skill={column.kind === "skill" ? skillRef(skillsRead.data, column.name) : null} opened={one} tells={lead?.chat && me?.mayMessage !== false ? lead.name : null} zone={zone} now={now} onBack={() => onAbility(null)} onPerson={id => id === one ? close() : onPerson(id)} />
              </div>
              {lead?.chat && me?.mayMessage !== false && <div className="px-2"><Tell key={column.key} about={{ key: `ability:${column.key}`, name: `${column.name}这项能力`, label: `${column.name}要怎么改`, asks: "这项能力要怎么改，直接说" }} lead={lead} onOpenAgent={onOpenAgent} /></div>}
            </> : <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-7 py-4">
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
                <Parts at="abilities" onGo={onPart} />
                <ul aria-label="记号" className="ml-auto flex flex-wrap items-center gap-x-3.5 gap-y-1 text-label text-text-secondary">
                  {seen.map(([mark, name]) => <li key={mark} className="flex items-center gap-1.5"><Sign mark={mark} />{name}</li>)}
                  {dots.length > 0 && <li className="flex items-center gap-1.5"><Sign mark={null} />{dots.join("；")}</li>}
                </ul>
              </div>
              {(["general", "skill"] as const).filter(nowhere).map(kind => <p key={kind} role="status" className="text-text-secondary">{kind === "general" ? reading.general ? "谁试过什么，正在读" : "谁试过什么没读到" : reading.skill ? "谁带着哪些 Skill，正在读" : "谁带着哪些 Skill 没读到"}</p>)}
              {!settings && !without(settingsRead) && <p role="status" className="text-text-secondary">谁要用什么{answered(settingsRead) ? "没读到" : "，正在读"}</p>}
              {columns.length > 0 ? table : !unread && <p>还没有一个人试过{skills && "，也没有给谁配 Skill"}。</p>}
            </div>}
          </div>
        )}
        {one && beside && <aside className="flex min-h-0 w-[35%] min-w-[340px] max-w-[420px] flex-none border-l border-border">{somebody}</aside>}
      </div>
    </div>
  );
}
