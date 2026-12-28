/**
 * One agent of the team (canvas board 43): what it is there for, what it was seen to be able to do, and a box for what should be changed about it.
 * It needs nothing but whose it is, so that any page that names an agent can show it. What has no facts behind it is not drawn. Changing it is not
 * done here: what the person says goes to the one who gives the others their work.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { abilitiesOf, asksStanding, lapsedWords, type Cell } from "../../../shared/abilities";
import { dayOf, shortDay, type Zone } from "../../../shared/day";
import { checkedLast, joinedAt, joinedWords } from "../../../shared/person";
import type { TeamMember } from "../../../shared/team";
import { useResource, useResourceIf, useResources, useZone } from "../../data/hooks";
import { Age } from "../ReadState";
import { useTrust } from "../trust";
import { Face } from "./Face";
import { useGiven } from "./given";
import { answered, roleFacts, useAnswered, without, type RoleReads } from "./role-facts";
import { markWords, Sign } from "./Sign";
import { Tell } from "./Tell";
import { useVendor } from "./useVendor";
import { Words } from "./Words";

const Part = ({ name, children }: { name: string; children: ReactNode }) => (
  <section aria-label={name} className="flex flex-col gap-2"><h3 className="text-label font-semibold text-text-secondary">{name}</h3>{children}</section>
);
const Missed = ({ words }: { words: string }) => <p role="status">{words}</p>;

/** The same as its line in the table of all of them (能力), by the same marks, but for what it is not to use. What is still being read is said only once it takes long. */
function Can({ member, reads, zone, now }: { member: TeamMember; reads: RoleReads | undefined; zone: Zone; now: number }) {
  const role = [member.roleId], ownTrials = useResources("roleTrials", role).get(member.roleId), ownSettings = useAnswered(useResource("roleSettings")), ownSkills = useAnswered(useResource("roleSkills"));
  const { trials = ownTrials, settings = ownSettings, skills = ownSkills } = reads ?? {}, asks = asksStanding(member, trials?.data?.items ?? null), ownStanding = useResources("roleStanding", asks ? role : []).get(member.roleId), standing = reads?.standing ?? ownStanding, pending = !trials || asks && !standing;
  const [waited, setWaited] = useState(false); useEffect(() => { const timer = setTimeout(() => setWaited(true), 1_000); return () => clearTimeout(timer); }, []);
  const { columns, rows } = abilitiesOf([member], id => roleFacts(id, { trials: pending ? null : trials!, standing: standing?.data ?? null, settings, skills }), now), { cells, unread } = rows[0]!;
  const all = columns.flatMap((column, n) => cells[n] ? [{ ...column, cell: cells[n] }] : []);
  const missed = [unread.includes("general") && !pending && "试过什么没读到", unread.includes("skill") && answered(skills) && "带着哪些 Skill 没读到", !settings.data && answered(settings) && !without(settings) && "要用什么没读到"].filter(each => each !== false);
  const late = waited && (pending || !answered(settings) || !answered(skills));
  if (!all.length && !missed.length && !late) return null;
  const day = (at: string) => !zone ? "" : dayOf(at, zone) === dayOf(now, zone) ? "今天" : shortDay(at, zone, now).replace(/\d$/, "$& ");
  const said = ({ mark, at }: Cell) => at && (mark === "can" || mark === "cannot") ? `${day(at)}${markWords[mark]}` : markWords[mark];
  const under = ({ mark, at, why }: Cell) => at && zone && mark === "untried" ? lapsedWords(shortDay(at, zone, now)) : [at && mark === "missing" && `${day(at)}试过`, why].filter(Boolean).join("，");
  return (
    <Part name="会什么">
      {all.length > 0 && <ul className="rounded-lg border border-line-strong bg-card px-3.5">
        {all.map(({ key, name, cell }) => (
          <li key={key} className="flex min-h-[37px] items-center gap-3 border-t border-border py-1.5 first:border-t-0">
            <span className="-ml-1.5 flex w-[30px] flex-none justify-center"><Sign mark={cell.mark} /></span>
            <span className="min-w-0 flex-1 leading-[1.35] [overflow-wrap:anywhere]">{name}{under(cell) && <span className="block text-label text-text-secondary">{under(cell)}</span>}</span>
            <span className={`flex-none whitespace-nowrap text-label ${cell.mark === "missing" ? "text-destructive" : "text-text-secondary"}`}>{said(cell)}</span>
          </li>
        ))}
      </ul>}
      {missed.map(words => <Missed key={words} words={words} />)}
      {late && <p role="status" className="text-text-secondary">还有的正在读</p>}
    </Part>
  );
}

/** Nobody is to pass their own work: who looked at it last is said where it can be seen. One without a name is not written by a number. */
function Checked({ id, me }: { id: string; me: string | undefined }) {
  const members = useResource("team").data?.members, { map, sessions, read } = useGiven(id), last = map && sessions ? checkedLast(map, sessions) : null;
  const name = last && (last.id === me ? "你" : last.name);
  if (!name) return null;
  return (
    <p className="flex h-10 items-center gap-2.5 rounded-lg border border-line-strong bg-card px-3.5">
      <span className="flex-none text-text-secondary">最近谁验它</span>
      {last.id !== me && <Face id={members?.find(each => each.name === name)?.id ?? last.id} name={name} size="small" />}
      <b className="min-w-0 flex-1 truncate font-semibold">{name}</b>
      <Age read={read} />
    </p>
  );
}

/** `reads`: what the page it is opened on has read of its role. `children`: what else is said of it where there is only this one column. */
export function Person({ id, reads, now, onClose, onOpenAgent, children }: { /** TeamMember.id */ id: string; reads?: RoleReads; now: number; onClose: () => void; onOpenAgent: (id: string) => void; children?: ReactNode }) {
  const zone = useZone(), vendorFor = useVendor(now), members = useResource("team").data?.members, member = members?.find(each => each.id === id), me = useResource("me").data;
  const roleRead = useResourceIf("role", member?.roleId ?? null), role = roleRead.data, missed = useTrust(roleRead) === "old";
  const seat = useResourceIf("seat", !member || member.id === member.roleId ? null : member.id).data;
  const close = useRef<HTMLButtonElement>(null);
  // Opened over what was pressed: the keyboard would be nowhere.
  useEffect(() => { if (document.activeElement === document.body) close.current?.focus({ preventScroll: true }); }, []);
  if (!member) return null;
  const since = joinedAt(member, role, seat), lead = members!.find(each => each.lead);
  const beside = [vendorFor(member), since && zone && joinedWords(since, now, zone)].filter(Boolean).join("，");
  // Two of the same words say no more than one.
  const duty = role && [...new Set([role.proposal.goal, role.proposal.ownerScope].map(text => text?.trim()).filter(Boolean))].join("\n\n");
  return (
    <section aria-label={`${member.name}这个人`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
        <header className="flex items-center gap-3">
          <Face id={member.id} name={member.name} size="head" />
          <div className="min-w-0 flex-1 leading-[1.4]">
            <h2 className="truncate text-[15px] font-semibold">{member.name}</h2>
            {beside && <p className="truncate text-label text-text-secondary">{beside}</p>}
          </div>
          <button type="button" onClick={() => onOpenAgent(member.id)} className="h-[30px] flex-none rounded-md bg-brand px-3 text-label font-semibold text-on-brand transition-colors duration-150 hover:bg-brand-hover">跟它聊</button>
          <button ref={close} type="button" aria-label="关上" onClick={onClose} className="-mr-1.5 flex size-[30px] flex-none items-center justify-center rounded-md text-text-secondary transition-colors duration-150 hover:bg-selected"><X size={15} aria-hidden="true" /></button>
        </header>
        <Checked id={member.id} me={me?.actorId} />
        {role ? duty && <Part name="管什么"><Words key={duty}>{duty}</Words></Part> : missed && <Part name="管什么"><Missed words="没读到" /></Part>}
        <Can member={member} reads={reads} zone={zone} now={now} />
        {children}
      </div>
      {lead?.chat && me?.mayMessage !== false && <Tell about={{ key: member.id, name: member.name, label: `想让${member.name}改什么`, asks: "想让它改什么，直接说" }} lead={lead} onOpenAgent={onOpenAgent} />}
    </section>
  );
}
