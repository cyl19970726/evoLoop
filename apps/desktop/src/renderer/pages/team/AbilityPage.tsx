/**
 * 团队 · 能力 (canvas board 64): who can do what, by what each was really tried at, which skills it has, and what it needs and has not (shared/abilities.ts).
 * A column nobody has anything in is not drawn, nor are the groups of agents and the versions of a skill, for nothing says them yet. It is there to
 * be looked at: a name opens that agent beside the table.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import type { Snapshot } from "../../../shared/bridge";
import { abilitiesOf, asksStanding, lapsedWords, type Cell, type Column, type Kind, type Mark } from "../../../shared/abilities";
import { everyMinute, shortDay, type Zone } from "../../../shared/day";
import { vendorOf } from "../../../shared/team";
import { useResource, useResources, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { Age, NothingYet } from "../ReadState";
import { notThere } from "../trust";
import { Ability, skillRef } from "./Ability";
import { Face } from "./Face";
import { Parts, type Part } from "./Parts";
import { Person } from "./Person";
import { Tabs, type Side } from "./Tabs";
import { Tell } from "./Tell";
import { useColumn } from "./useColumn";

const kinds: Record<Kind, string> = { general: "通用", skill: "业务" };
const marks: ReadonlyArray<readonly [Mark, string]> = [["can", "试过，会"], ["untried", "还没试"], ["cannot", "试过，不会"], ["missing", "要用，没有"]];
const words = Object.fromEntries(marks) as Record<Mark, string>;

const answered = (read: Snapshot<unknown>) => !!read.data || read.freshness === "failed" || read.freshness === "saved";
const waitMs = 1_000;
/** The service has nothing of the kind to tell: that is not one that was not read. */
const without = (read: Snapshot<unknown>) => notThere(read) || read.error?.code === "CAPABILITY_UNAVAILABLE";

function Sign({ mark }: { mark: Mark }) {
  if (mark === "can") return <Check size={16} aria-hidden="true" className="text-(--role-green)" />;
  if (mark === "untried") return <span aria-hidden="true" className="size-[11px] rounded-full border-[1.5px] border-(--running)" />;
  if (mark === "cannot") return <X size={14} aria-hidden="true" className="text-muted-foreground" />;
  return <span aria-hidden="true" className="flex h-[26px] w-[30px] items-center justify-center rounded-[5px] bg-destructive/20 text-destructive"><X size={14} /></span>;
}

function At({ cell, column, zone, now }: { cell: Cell | null; column: Column; zone: Zone; now: number }) {
  if (!cell) return <span role="img" aria-label={column.kind === "skill" ? "没有" : "没试过"} className="mx-auto block size-1 rounded-full bg-line-strong" />;
  const day = cell.at && zone && shortDay(cell.at, zone, now), how = [day && (cell.mark === "untried" ? lapsedWords(day) : `${day} 试的`), cell.why].filter(Boolean).join("，"), said = how ? `${words[cell.mark]}：${how}` : words[cell.mark];
  return <span role="img" aria-label={said} title={said} className="mx-auto flex w-fit items-center justify-center"><Sign mark={cell.mark} /></span>;
}

export function AbilityPage({ person, ability, onSide, onPart, onPerson, onAbility, onOpenAgent }: { /** Whose column is open. */ person: string | null; /** The key of the one that is opened in the place of the table. */ ability: string | null; onSide: (side: Side) => void; onPart: (part: Part) => void;
  onPerson: (memberId: string | null) => void; onAbility: (key: string | null) => void; onOpenAgent: (memberId: string) => void }) {
  const zone = useZone(), teamRead = useResource("team"), team = teamRead.data, settingsRead = useResource("roleSettings"), settings = settingsRead.data?.items, skillsRead = useResource("roleSkills"), skills = skillsRead.data?.items;
  const [now, setNow] = useState(Date.now);
  useEffect(() => everyMinute(setNow), []);
  const roles = [...new Set(team?.members.map(member => member.roleId))], trials = useResources("roleTrials", roles);
  const asked = roles.filter(id => team!.members.some(member => member.roleId === id && asksStanding(member, trials.get(id)?.data?.items ?? null))), standings = useResources("roleStanding", asked);
  const pending = (id: string) => !trials.has(id) || asked.includes(id) && !standings.has(id);
  const one = team?.members.find(member => member.id === person)?.id ?? null, shut = useCallback(() => onPerson(null), [onPerson]), { body, beside, shut: close } = useColumn(one, shut);
  // The columns are made of what all of them have, so for a moment the last of them is waited for; after that each part comes as it is read.
  const [opened, setOpened] = useState(false), [waited, setWaited] = useState(false), here = waited || [settingsRead, skillsRead].every(answered) && !roles.some(pending);
  useEffect(() => { const timer = setTimeout(() => setWaited(true), waitMs); return () => clearTimeout(timer); }, []);
  if (team && here && !opened) setOpened(true);
  // Whether there are columns under the one that stays at the right.
  const [under, setUnder] = useState(false), watch = useCallback((box: HTMLElement | null) => {
    if (!box) return;
    const look = () => setUnder(box.scrollLeft + box.clientWidth < box.scrollWidth - 1), sizes = new ResizeObserver(look);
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
  if (!team || !opened) return <>{head}<NothingYet read={team ? { ...teamRead, error: null, freshness: "checking" } : teamRead} thing="团队" /></>;

  const { columns, rows } = abilitiesOf(team.members, id => {
    const tried = trials.get(id), set = settings?.find(item => item.roleId === id)?.spec;
    const none = { skills: [], missing: [] };
    return { trials: pending(id) ? null : tried!.data?.items ?? (without(tried!) ? [] : null), skills: skills ? skills.find(item => item.roleId === id) ?? none : without(skillsRead) ? undefined : null,
      needs: settings ? set?.needs ?? [] : null, standing: standings.get(id)?.data ?? null };
  }, now);
  const seen = marks.filter(([mark]) => rows.some(row => row.cells.some(cell => cell?.mark === mark)));
  const groups = (["general", "skill"] as const).map(kind => ({ kind, columns: columns.filter(column => column.kind === kind) })).filter(group => group.columns.length > 0);
  const lacking = rows.some(row => row.lacks?.length), counted = columns.some(column => column.can !== null), unread = rows.some(row => row.unread.length > 0);
  const reading: Record<Kind, boolean> = { general: roles.some(pending), skill: !answered(skillsRead) };
  // With no column of that kind there is no cell to say it in.
  const nowhere = (kind: Kind) => !groups.some(group => group.kind === kind) && rows.some(row => row.unread.includes(kind));

  // What each lacks stays in sight as well, but where it would leave no room for the columns.
  const lacks = `bg-card @[560px]:sticky @[560px]:right-0 @[560px]:z-10 ${under ? "@[560px]:before:absolute @[560px]:before:inset-y-0 @[560px]:before:right-full @[560px]:before:w-px @[560px]:before:bg-line-strong" : ""}`;
  const pinned = "sticky left-0 z-10 w-[200px] min-w-[200px] pl-4 pr-2 text-left";
  const table = (
    <section ref={watch} aria-label="谁会什么" className="@container overflow-x-auto rounded-lg border border-line-strong bg-card">
      <table className="w-full border-collapse">
        <thead>
          <tr className="h-7 align-bottom text-label text-muted-foreground">
            <td className={`${pinned} bg-card`} />
            {groups.map(({ kind, columns }, n) => <th key={kind} scope="colgroup" colSpan={columns.length} className={`px-2 font-normal ${n ? "border-l border-border" : ""}`}>{kinds[kind]}</th>)}
            {lacking && <td className={`${lacks} w-full`} />}
          </tr>
          <tr className="h-9">
            <td className={`${pinned} bg-card`} />
            {columns.map(column => <th key={column.key} scope="col" title={column.about ?? undefined} className={`${column.kind === "skill" ? "min-w-[92px]" : "min-w-[78px]"} px-1.5 py-1 text-center text-label font-normal leading-[1.3] text-foreground [overflow-wrap:anywhere]`}><button type="button" data-ability={column.key} onClick={() => onAbility(column.key)} className="rounded-sm hover:underline">{column.name}</button></th>)}
            {lacking ? <th scope="col" className={`${lacks} whitespace-nowrap px-6 text-left text-label font-normal text-muted-foreground`}>干活缺什么</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, n) => {
            const member = team.members[n]!;
            return (
              <tr key={row.id} aria-label={member.name} className={`h-[45px] border-t border-border ${row.id === one ? "[&>*]:bg-selected" : ""}`}>
                <th scope="row" className={`${pinned} bg-card font-normal`}>
                  <button type="button" data-opens={member.id} aria-expanded={member.id === one} onClick={() => member.id === one ? close() : onPerson(member.id)} className="group flex w-full min-w-0 items-center gap-2.5 text-left">
                    <Face id={member.id} name={member.name} />
                    <span className="min-w-0 leading-[1.3]">
                      <b className="block truncate font-semibold group-hover:underline">{member.name}</b>
                      {member.runtime && <span className="block truncate text-caption text-muted-foreground">{vendorOf(member.runtime)}</span>}
                    </span>
                  </button>
                </th>
                {groups.flatMap(({ kind, columns: own }) => row.unread.includes(kind) ? [<td key={kind} colSpan={own.length} className="text-center text-label text-text-secondary">{(kind === "general" ? pending(member.roleId) : reading.skill) ? "正在读" : "没读到"}</td>]
                  : own.map(column => <td key={column.key} className="text-center"><At cell={row.cells[columns.indexOf(column)]!} column={column} zone={zone} now={now} /></td>))}
                {lacking && <td className={`${lacks} px-6 ${row.lacks?.length ? "text-destructive" : "text-muted-foreground"}`}>{row.lacks && (row.lacks.join("、") || "不缺")}</td>}
              </tr>
            );
          })}
          {counted && (
            <tr className="h-[42px] border-t border-line-strong [&>*]:bg-background">
              <th scope="row" className={`${pinned} font-normal text-text-secondary`}>几个人真会</th>
              {columns.map(({ key, can }) => <td key={key} className={`text-center font-semibold tabular-nums ${can !== null && can < 2 ? "text-destructive" : ""}`}>{can}</td>)}
              {lacking && <td className={lacks} />}
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );

  const at = columns.findIndex(column => column.key === ability), column = columns[at], lead = team.members.find(member => member.lead);
  const all = column ? rows.flatMap((row, n) => row.cells[at] || row.unread.includes(column.kind) ? [{ member: team.members[n]!, cell: row.cells[at] ?? null, reading: column.kind === "general" ? pending(team.members[n]!.roleId) : reading.skill }] : []) : [];

  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      {head}
      <div ref={body} className="flex min-h-0 flex-1">
        {one && !beside ? <Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent} /> : (
          <div className="flex min-w-0 flex-1 flex-col">
            {column ? <>
              <div className="min-h-0 flex-1 overflow-y-auto px-7 py-4">
                <Ability key={column.key} column={column} all={all} skill={column.kind === "skill" ? skillRef(skillsRead.data, column.name) : null} opened={one} zone={zone} now={now} onBack={() => onAbility(null)} onPerson={id => id === one ? close() : onPerson(id)} />
              </div>
              {lead?.chat && me?.mayMessage !== false && <div className="px-2"><Tell key={column.key} about={{ key: `ability:${column.key}`, name: `${column.name}这项能力`, label: `${column.name}要怎么改`, asks: "这项能力要怎么改，直接说" }} lead={lead} onOpenAgent={onOpenAgent} /></div>}
            </> : <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-7 py-4">
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
                <Parts at="abilities" onGo={onPart} />
                <ul aria-label="记号" className="ml-auto flex flex-wrap items-center gap-x-3.5 gap-y-1 text-label text-text-secondary">
                  {seen.map(([mark, name]) => <li key={mark} className="flex items-center gap-1.5"><Sign mark={mark} />{name}</li>)}
                </ul>
              </div>
              {(["general", "skill"] as const).filter(nowhere).map(kind => <p key={kind} role="status">{kind === "general" ? reading.general ? "谁试过什么，正在读" : "谁试过什么没读到" : reading.skill ? "谁带着哪些 Skill，正在读" : "谁带着哪些 Skill 没读到"}</p>)}
              {!settings && !without(settingsRead) && <p role="status">谁要用什么{answered(settingsRead) ? "没读到" : "，正在读"}</p>}
              {columns.length > 0 ? table : !unread && <p>还没有一个人试过{skills && "，也没有给谁配 Skill"}。</p>}
            </div>}
          </div>
        )}
        {one && beside && <aside className="flex min-h-0 w-[35%] min-w-[340px] max-w-[420px] flex-none border-l border-border"><Person key={one} id={one} now={now} onClose={close} onOpenAgent={onOpenAgent} /></aside>}
      </div>
    </div>
  );
}
