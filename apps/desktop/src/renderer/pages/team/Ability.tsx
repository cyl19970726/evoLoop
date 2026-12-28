/**
 * 能力 · one of them opened (canvas board 65): how it is done or how it is tried, who has it, and a box for what should be different about it. Which tools
 * it uses, how far it may go, its versions and what work uses it are told by nothing yet, and not drawn.
 */
import { useState, type ReactNode } from "react";
import { BookOpen, Check, ChevronRight, FileX2, type LucideIcon } from "lucide-react";
import { capabilityTried } from "@evoloop/contracts/capability-names";
import type { TeamSkillsView } from "@evoloop/contracts/role-skills";
import { generalOf, lapsedWords, lostWords, type Cell, type Column, type Mark } from "../../../shared/abilities";
import type { Failure } from "../../../shared/bridge";
import { shortDay, type Zone } from "../../../shared/day";
import type { TeamMember } from "../../../shared/team";
import { ask, useSpace } from "../../data/hooks";
import { Markdown } from "../agent/Markdown";
import { Face } from "./Face";
import { dotted, markWords } from "./Sign";

/** One that is there to be read: which version of it, and by whom it may be asked for. */
export interface SkillRef { roleId: string; name: string; commit: string; hash: string }
/** The evoLoop skill of that name; null where none of the team has it from there, or its version cannot be told. */
export function skillRef(view: TeamSkillsView | null, name: string): SkillRef | null {
  if (!view?.commit) return null;
  for (const { roleId, skills } of view.items) for (const skill of skills) if (skill.name === name && skill.source === "evoloop" && skill.contentHash) return { roleId, name, commit: view.commit, hash: skill.contentHash };
  return null;
}

/** Of somebody in the column: `cell` null is one whose reading did not come, or has yet to. */
export interface Has { member: TeamMember; cell: Cell | null; reading: boolean }
const order: Mark[] = ["can", "missing", "cannot", "untried", "unsure", "off"];
const results: Record<Mark, { word: string; ink: string }> = { can: { word: "会", ink: "text-(--role-green)" }, missing: { word: "要用，没有", ink: "text-destructive" }, cannot: { word: "试过，不会", ink: "text-text-secondary" }, untried: { word: "还没试", ink: "text-(--running)" }, unsure: { word: markWords.unsure, ink: "text-text-secondary" }, off: { word: markWords.off, ink: "text-text-secondary" } };

function Card({ icon: Icon, name, ink = "text-(--running)", children }: { icon: LucideIcon; name: string; ink?: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex min-w-0 flex-col gap-2 rounded-lg border border-line-strong bg-card px-4 py-3.5">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold"><Icon size={15} aria-hidden="true" className={`flex-none ${ink}`} />{name}</h3>
      {children}
    </section>
  );
}

/** Read only when asked for: it may be long, and most come to see who has it. */
function Whole({ skill }: { skill: SkillRef }) {
  const { id: spaceId } = useSpace(), [open, setOpen] = useState(false), [words, setWords] = useState<string | null>(null), [trouble, setTrouble] = useState<Failure | null>(null);
  const read = async () => {
    setTrouble(null); setOpen(true);
    if (words !== null) return;
    const reply = await ask("skill.words", { spaceId, ...skill });
    if (reply.ok) setWords(reply.value.words); else setTrouble(reply.error);
  };
  return (
    <>
      {open && (words !== null ? <div className="max-h-[52vh] select-text overflow-y-auto border-t border-border pt-3 [overflow-wrap:anywhere]"><Markdown source={words} /></div>
        : trouble ? <p role="alert">{trouble.code === "OFFLINE" ? "离线，全文读不了" : trouble.code === "FORBIDDEN" ? "没有权限看全文" : "全文没读到"}</p> : <p role="status" className="text-text-secondary">正在读</p>)}
      <button type="button" aria-expanded={open && words !== null} onClick={() => open && !trouble ? setOpen(false) : void read()} className="-mx-1.5 w-fit rounded-sm px-1.5 text-label text-text-secondary hover:text-foreground">
        {trouble && open ? "再读一次" : open ? "收起" : "看全文"}</button>
    </>
  );
}

export function Ability({ column, all, skill, tells, opened, zone, now, onBack, onPerson }: { column: Column; all: Has[]; skill: SkillRef | null; /** Who gets what is written in the box under it; null where there is none. */ tells: string | null; /** TeamMember.id of the one beside it. */ opened: string | null; zone: Zone; now: number; onBack: () => void; onPerson: (memberId: string) => void }) {
  const general = generalOf(column.key);
  const rows = [...all].sort((a, b) => (a.cell ? order.indexOf(a.cell.mark) : order.length) - (b.cell ? order.indexOf(b.cell.mark) : order.length));
  const many = (mark: Mark) => all.filter(({ cell }) => cell?.mark === mark).length, coming = all.filter(({ cell, reading }) => !cell && reading).length, unread = all.filter(({ cell, reading }) => !cell && !reading).length;
  const counts = [many("can") && `${many("can")} 个会`, many("missing") && `${many("missing")} 个要用，没有`, many("cannot") && `${many("cannot")} 个试过，不会`, many("untried") && `${many("untried")} 个还没试`, ...dotted.map(([mark, words]) => many(mark) && `${many(mark)} 个${words}`),
    // Without them the others would be taken for all there are.
    coming && `${coming} 个正在读`, unread && `${unread} 个没读到`].filter(Boolean).join("；");
  const how = general ? <Card icon={Check} name="怎么试"><ol className="flex flex-col gap-1.5">{capabilityTried[general].map(step => <li key={step}>{step}</li>)}</ol></Card>
    : (column.about || skill) && <Card icon={BookOpen} name="怎么做">{column.about && <p className="text-pretty">{column.about}</p>}{skill && <Whole key={skill.hash} skill={skill} />}</Card>;
  // What it would be for is written in the file that is not there: nothing is said of that.
  const lost = general ? [] : all.filter(({ cell }) => cell?.mark === "missing").map(({ member }) => member.name);
  const gone = lost.length > 0 && <Card icon={FileX2} name={lostWords} ink="text-destructive"><p className="text-pretty">{lost.join("、")}配了这个 Skill，可{lost.length > 1 ? "它们" : "它"}读得到的地方没有这份文件。</p>{tells && <p>要补上，在下面的框里跟{tells}说。</p>}</Card>;
  return (
    <section aria-label={`${column.name}这项能力`} className="flex flex-col gap-4">
      <h2 className="flex min-w-0 items-center gap-2 text-[17px] font-semibold">
        <button data-back type="button" onClick={onBack} className="flex-none rounded-sm text-body font-normal text-text-secondary hover:text-foreground">能力</button>
        <ChevronRight size={14} aria-hidden="true" className="flex-none text-muted-foreground" /><span className="truncate">{column.name}</span>
      </h2>
      <div className={`grid items-start gap-3.5 ${how || gone ? "grid-cols-[repeat(auto-fit,minmax(min(100%,360px),1fr))]" : ""}`}>
        {(how || gone) && <div className="flex min-w-0 flex-col gap-3.5">{gone}{how}</div>}
        <section aria-label={general ? "谁会" : "谁带着"} className="min-w-0 rounded-lg border border-line-strong bg-card px-4 pb-2 pt-3.5">
          <h3 className="flex flex-wrap items-baseline gap-x-2.5 text-[15px] font-semibold">{general ? "谁会" : "谁带着"}<span className="text-label font-normal text-text-secondary">{counts}</span></h3>
          <ul className="mt-2">
            {rows.map(({ member, cell, reading }) => {
              const day = cell?.at && zone ? shortDay(cell.at, zone, now) : null, lapsed = day !== null && cell?.mark === "untried", why = lapsed ? lapsedWords(day) : cell?.why;
              return <li key={member.id} className="border-t border-border">
                <button type="button" data-opens={member.id} aria-expanded={member.id === opened} onClick={() => onPerson(member.id)} className={`-mx-2 flex min-h-[46px] w-[calc(100%+16px)] items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-selected ${member.id === opened ? "bg-selected" : ""}`}>
                  <Face id={member.id} name={member.name} />
                  <span className="min-w-0 flex-1"><span className="block truncate font-medium">{member.name}</span>{why && <span className="block text-label text-text-secondary [overflow-wrap:anywhere]">{why}</span>}</span>
                  {day && !lapsed && <span className="flex-none text-label tabular-nums text-text-secondary">{day} 试的</span>}
                  <span className={`w-[88px] flex-none text-right ${cell ? results[cell.mark].ink : "text-text-secondary"}`}>{cell ? results[cell.mark].word : reading ? "正在读" : "没读到"}</span>
                </button>
              </li>;
            })}
          </ul>
        </section>
      </div>
    </section>
  );
}
