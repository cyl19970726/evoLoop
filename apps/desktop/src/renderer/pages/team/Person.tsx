/**
 * One agent of the team (canvas board 43): what it is there for, what it was seen to be able to do, and a box for what should be changed about it.
 * It takes nothing but whose it is, so that any page that names an agent can show it. What has no facts behind it is not drawn. Changing it is not
 * done here: what the person says goes to the one who gives the others their work.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import { asksStanding, judgedOf } from "../../../shared/abilities";
import { dayOf, shortDay, type Zone } from "../../../shared/day";
import { checkedLast, joinedAt, joinedWords } from "../../../shared/person";
import { vendorOf, type TeamMember } from "../../../shared/team";
import { useResource, useResourceIf, useZone } from "../../data/hooks";
import { Age } from "../ReadState";
import { notThere, useTrust } from "../trust";
import { Face } from "./Face";
import { useGiven } from "./given";
import { Tell } from "./Tell";
import { Words } from "./Words";

const Part = ({ name, children }: { name: string; children: ReactNode }) => (
  <section aria-label={name} className="flex flex-col gap-2"><h3 className="text-label font-semibold text-text-secondary">{name}</h3>{children}</section>
);
const Missed = ({ words }: { words: string }) => <p role="status">{words}</p>;

function Can({ member, zone, now }: { member: TeamMember; zone: Zone; now: number }) {
  const read = useResourceIf("roleTrials", member.roleId), missed = useTrust(read) === "old";
  const standing = useResourceIf("roleStanding", asksStanding(member, read.data?.items ?? null) ? member.roleId : null).data;
  // A service that runs no engine, or is from before the trials, has none to tell of.
  const none = notThere(read) || read.error?.code === "CAPABILITY_UNAVAILABLE";
  if (!read.data) return missed && !none ? <Part name="会什么"><Missed words="没读到" /></Part> : null;
  const tried = judgedOf(member, read.data.items, standing, now);
  if (!tried?.length) return null;
  const day = (at: string) => !zone ? "" : dayOf(at, zone) === dayOf(now, zone) ? "今天" : shortDay(at, zone, now).replace(/\d$/, "$& ");
  return (
    <Part name="会什么">
      <ul className="rounded-lg border border-line-strong bg-card px-3.5">
        {tried.map(({ capability, name, can, at, reason, still }) => (
          <li key={capability} className="flex h-[37px] items-center gap-3 border-t border-border first:border-t-0">
            {can ? <Check size={14} aria-hidden="true" className="flex-none text-(--role-green)" /> : still === false ? <span aria-hidden="true" className="mx-px size-3 flex-none rounded-full border-[1.5px] border-(--running)" /> : <X size={14} aria-hidden="true" className="flex-none text-destructive" />}
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <span title={can || still === false ? undefined : reason} className={`flex-none whitespace-nowrap text-label ${can || still === false ? "text-text-secondary" : "text-destructive"}`}>{can ? `${day(at)}试过` : still === false ? "还没试，以前的不算数了" : `${day(at)}试过，不行`}</span>
          </li>
        ))}
      </ul>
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

/** `children`: what else is said of it where there is only this one column. */
export function Person({ id, now, onClose, onOpenAgent, children }: { /** TeamMember.id */ id: string; now: number; onClose: () => void; onOpenAgent: (id: string) => void; children?: ReactNode }) {
  const zone = useZone(), members = useResource("team").data?.members, member = members?.find(each => each.id === id), me = useResource("me").data;
  const roleRead = useResourceIf("role", member?.roleId ?? null), role = roleRead.data, missed = useTrust(roleRead) === "old";
  const seat = useResourceIf("seat", !member || member.id === member.roleId ? null : member.id).data;
  const close = useRef<HTMLButtonElement>(null);
  // Opened over what was pressed: the keyboard would be nowhere.
  useEffect(() => { if (document.activeElement === document.body) close.current?.focus({ preventScroll: true }); }, []);
  if (!member) return null;
  const since = joinedAt(member, role, seat), lead = members!.find(each => each.lead);
  const beside = [member.runtime && vendorOf(member.runtime), since && zone && joinedWords(since, now, zone)].filter(Boolean).join("，");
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
        <Can member={member} zone={zone} now={now} />
        {children}
      </div>
      {lead?.chat && me?.mayMessage !== false && <Tell about={{ key: member.id, name: member.name, label: `想让${member.name}改什么`, asks: "想让它改什么，直接说" }} lead={lead} onOpenAgent={onOpenAgent} />}
    </section>
  );
}
