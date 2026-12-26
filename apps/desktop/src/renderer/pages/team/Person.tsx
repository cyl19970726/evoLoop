/**
 * One agent of the team (canvas board 43): what it is there for, what it was seen to be able to do, and a box for what should be changed about it.
 * It takes nothing but whose it is, so that any page that names an agent can show it. What has no facts behind it is not drawn. Changing it is not
 * done here: what the person says goes to the one who gives the others their work.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUp, Check, ChevronRight, X } from "lucide-react";
import { dayOf, shortDay, type Zone } from "../../../shared/day";
import { aboutSentKey } from "../../../shared/draft-keys";
import { checkedLast, joinedAt, joinedWords, triedOf } from "../../../shared/person";
import { vendorOf, type TeamMember } from "../../../shared/team";
import { draftText, writeDraft } from "../../data/draft";
import { ask, useDraft, useLink, useResource, useResourceIf, useSpace, useZone } from "../../data/hooks";
import { refusalWords } from "../agent/words";
import { Age } from "../ReadState";
import { fateOfWords, going, keptThenSent, unsureWords } from "../task/kept";
import { tellLost, useKept, useStanding } from "../task/send";
import { notThere, useTrust } from "../trust";
import { Face } from "./Face";
import { useGiven } from "./given";

const Part = ({ name, children }: { name: string; children: ReactNode }) => (
  <section aria-label={name} className="flex flex-col gap-2"><h3 className="text-label font-semibold text-text-secondary">{name}</h3>{children}</section>
);
const Missed = ({ words }: { words: string }) => <p role="status" className="text-label text-warning">{words}</p>;

/** Somebody's own words, of any length: the beginning, and all of it when asked for. */
function Words({ text }: { text: string }) {
  const [whole, setWhole] = useState(false), [cut, setCut] = useState(false), box = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const element = box.current;
    if (!element || whole) return;
    const watching = new ResizeObserver(() => setCut(element.scrollHeight > element.clientHeight + 1));
    watching.observe(element);
    return () => watching.disconnect();
  }, [text, whole]);
  return (
    <div className="flex flex-col items-start gap-1">
      <p ref={box} className={`w-full select-text whitespace-pre-wrap text-pretty [overflow-wrap:anywhere] ${whole ? "" : "line-clamp-6"}`}>{text}</p>
      {(cut || whole) && <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className="-mx-1.5 rounded-sm px-1.5 text-label text-text-secondary hover:text-foreground">{whole ? "收起" : "看全部"}</button>}
    </div>
  );
}

function Can({ member, zone, now }: { member: TeamMember; zone: Zone; now: number }) {
  const read = useResourceIf("roleTrials", member.roleId), missed = useTrust(read) === "old";
  // A service that runs no engine, or is from before the trials, has none to tell of.
  const none = notThere(read) || read.error?.code === "CAPABILITY_UNAVAILABLE";
  if (!read.data) return missed && !none ? <Part name="会什么"><Missed words="没读到" /></Part> : null;
  const tried = triedOf(read.data.items, member.runtime);
  if (!tried.length) return null;
  const day = (at: string) => !zone ? "" : dayOf(at, zone) === dayOf(now, zone) ? "今天" : shortDay(at, zone, now).replace(/\d$/, "$& ");
  return (
    <Part name="会什么">
      <ul className="rounded-lg border border-line-strong bg-card px-3.5">
        {tried.map(({ capability, name, can, at, reason }) => (
          <li key={capability} className="flex h-[37px] items-center gap-3 border-t border-border first:border-t-0">
            {can ? <Check size={14} aria-hidden="true" className="flex-none text-(--role-green)" /> : <X size={14} aria-hidden="true" className="flex-none text-destructive" />}
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <span title={can ? undefined : reason} className={`flex-none whitespace-nowrap text-label ${can ? "text-text-secondary" : "text-destructive"}`}>{can ? `${day(at)}试过` : `${day(at)}试过，不行`}</span>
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

/** The most one message takes (shared/bridge.ts). */
const most = 16_000;
/**
 * Said to the one who gives the others their work, with whom it is about. It is that chat it is in from then on, which is not shown here: the words are
 * written down with the operation they go with, and said to be there once the service has them. Left while on the way, they are not said twice.
 */
function Tell({ member, lead, onOpenAgent }: { member: TeamMember; lead: TeamMember; onOpenAgent: (id: string) => void }) {
  const { id: spaceId } = useSpace(), link = useLink().state, offline = link === "offline" || link === "stopped", box = `about:${member.id}`;
  const [words, setWords] = useDraft(box), [kept, keep] = useKept(aboutSentKey(member.id));
  const [trouble, setTrouble] = useState<string | null>(null), [went, setWent] = useState(false);
  // It went, and nothing has confirmed it: not said to be still being sent.
  const [doubt, setDoubt] = useState(false);
  const pressed = useRef(false), settling = useRef("");
  /** Back before what was written meanwhile, and only then no longer kept: closed in between, the words are in one of the two. */
  const back = async (said: string, why: string) => { const since = (await draftText(spaceId, box)).trim(); writeDraft(spaceId, box, since ? `${said}\n${since}` : said); keep(null); setTrouble(why); };
  useStanding(kept && !going.has(kept.operationId) ? kept.operationId : null, "chat", standing => {
    if (!kept) return;
    const fate = fateOfWords(standing, kept.said[1] === "handed"), said = kept.said[0]!;
    if (standing.state === "pending") setDoubt(!!standing.unconfirmed);
    if (fate === "pending" || settling.current === kept.operationId) return;
    settling.current = kept.operationId;
    if (fate === "refused" && standing.state === "refused") { void back(said, `没发出去：${refusalWords(standing.error)}`); return; }
    if (fate === "said") { keep(null); setWent(true); return; }
    // Not to be put back where one press would say it again: it is told, with the words.
    void tellLost(spaceId, box, { line: `跟${lead.name}说的一句话，${unsureWords}，到对话里看一眼`, words: said }).then(told => { if (told) keep(null); else settling.current = ""; });
  });
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const said = words.trim(), content = `关于“${member.name}”：${said}`;
    if (!said || pressed.current || kept !== null || !lead.chat) return;
    if (offline) { setTrouble("离线，这句还没发，留在框里。"); return; }
    if (content.length > most) { setTrouble("太长了，删短一点。"); return; }
    pressed.current = true; setTrouble(null); setWent(false); setDoubt(false);
    const target = lead.chat, whenBusy = lead.state === "blocked" ? "queue" as const : "interject" as const;
    await keptThenSent([said, "going"], record => { going.add(record.operationId); keep(record); setWords(""); }, async operationId => {
      const reply = await ask("chat.send", { spaceId, target, content, whenBusy, operationId });
      if (!reply.ok) await back(said, refusalWords(reply.error));
      going.delete(operationId);
      if (reply.ok) keep({ operationId, said: [said, "handed"] });
    });
    pressed.current = false;
  };
  const there = <button type="button" onClick={() => onOpenAgent(lead.id)} className="ml-2 inline-flex flex-none items-center gap-0.5 rounded-sm text-foreground hover:underline">去看<ChevronRight size={13} aria-hidden="true" /></button>;
  return (
    <form onSubmit={event => void send(event)} className="flex-none px-5 pb-4 pt-2">
      {trouble && <p role="alert" className="pb-1.5 text-label text-warning">{trouble}</p>}
      {kept && <p role="status" className="flex min-w-0 gap-1 pb-1.5 text-label text-text-secondary"><span className="flex-none">{offline || doubt ? "还没确认收到：" : "正在发："}</span><span className="truncate text-foreground">{kept.said[0]}</span>{doubt && there}</p>}
      {went && !words && <p role="status" className="pb-1.5 text-label text-text-secondary">放进跟{lead.name}的对话里了{there}</p>}
      <div className="flex flex-col gap-2 rounded-[10px] border border-line-strong bg-raised p-2.5 transition-colors duration-150 focus-within:border-figure-rest">
        <textarea aria-label={`想让${member.name}改什么`} rows={2} value={words} placeholder="想让它改什么，直接说" onChange={event => { setWords(event.target.value); setTrouble(null); }}
          onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) void send(event); }}
          className="max-h-[168px] w-full resize-none bg-transparent px-1 py-0.5 leading-6 outline-none [field-sizing:content]" />
        <div className="flex items-center justify-end gap-2.5">
          <span className="min-w-0 truncate text-label text-text-secondary">发给{lead.name}</span>
          <button type="submit" aria-label="发送" title={offline ? "离线，草稿会留着" : "发送"} disabled={!words.trim() || offline || kept !== null}
            className="flex size-[30px] flex-none items-center justify-center rounded-md bg-brand text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover disabled:cursor-default disabled:opacity-40"><ArrowUp size={16} aria-hidden="true" /></button>
        </div>
      </div>
    </form>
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
        {role ? duty && <Part name="管什么"><Words key={duty} text={duty} /></Part> : missed && <Part name="管什么"><Missed words="没读到" /></Part>}
        <Can member={member} zone={zone} now={now} />
        {children}
      </div>
      {lead?.chat && me?.mayMessage !== false && <Tell member={member} lead={lead} onOpenAgent={onOpenAgent} />}
    </section>
  );
}
