/** A box for what the person wants done about an agent or a piece of work, sent to the one who gives the others their work. */
import { useRef, useState, type FormEvent } from "react";
import { ArrowUp, ChevronRight } from "lucide-react";
import { aboutSentKey } from "../../../shared/draft-keys";
import type { TeamMember } from "../../../shared/team";
import { draftText, writeDraft } from "../../data/draft";
import { ask, useDraft, useLink, useSpace } from "../../data/hooks";
import { refusalWords } from "../agent/words";
import { fateOfWords, going, keptThenSent, unsureWords } from "../task/kept";
import { tellLost, useKept, useStanding } from "../task/send";

/** `key`: under which the words are kept. `name`: how what they are about is called in them. */
export interface About { key: string; name: string; label: string; asks: string }

/** The most one message takes (shared/bridge.ts). */
const most = 16_000;
/**
 * Said to the one who gives the others their work, with whom it is about. It is that chat it is in from then on, which is not shown here: the words are
 * written down with the operation they go with, and said to be there once the service has them. Left while on the way, they are not said twice.
 */
export function Tell({ about, lead, onOpenAgent, compose, onSent }: { about: About; lead: TeamMember; onOpenAgent: (id: string) => void;
  /** The message the words go as; absent: they go after the name of what they are about. */
  compose?: (words: string) => string;
  /** The service has them. */
  onSent?: () => void }) {
  const { id: spaceId } = useSpace(), link = useLink().state, offline = link === "offline" || link === "stopped", box = `about:${about.key}`;
  const [words, setWords] = useDraft(box), [kept, keep] = useKept(aboutSentKey(about.key));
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
    if (fate === "said") { keep(null); setWent(true); onSent?.(); return; }
    // Not to be put back where one press would say it again: it is told, with the words.
    void tellLost(spaceId, box, { line: `跟${lead.name}说的一句话，${unsureWords}，到对话里看一眼`, words: said }).then(told => { if (told) keep(null); else settling.current = ""; });
  });
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const said = words.trim();
    // With no connection the words stay in the box: the head of the page says it, and the button is dimmed.
    if (!said || pressed.current || kept !== null || !lead.chat || offline) return;
    const content = compose ? compose(said) : `关于“${about.name}”：${said}`;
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
  const there = <button type="button" onClick={() => onOpenAgent(lead.id)} className="ml-2 inline-flex flex-none items-center gap-0.5 rounded-sm text-foreground hover:underline">去看<ChevronRight size={16} aria-hidden="true" /></button>;
  return (
    <form onSubmit={event => void send(event)} className="flex-none px-5 pb-4 pt-2">
      {trouble && <p role="alert" className="pb-1.5">{trouble}</p>}
      {kept && <p role="status" className="flex min-w-0 gap-1 pb-1.5 text-label text-text-secondary"><span className="flex-none">{offline || doubt ? "还没确认收到：" : "正在发："}</span><span className="truncate text-foreground">{kept.said[0]}</span>{doubt && there}</p>}
      {went && !words && <p role="status" className="pb-1.5 text-label">放进跟{lead.name}的对话里了{there}</p>}
      <div className="flex flex-col gap-2 rounded-lg border border-line-strong bg-raised p-2.5 transition-colors duration-150 focus-within:border-figure-rest">
        <textarea aria-label={about.label} rows={2} value={words} placeholder={about.asks} onChange={event => { setWords(event.target.value); setTrouble(null); }}
          onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) void send(event); }}
          className="max-h-[168px] w-full resize-none bg-transparent px-1 py-0.5 leading-6 outline-none [field-sizing:content]" />
        <div className="flex items-center justify-end gap-2.5">
          <span className="min-w-0 truncate text-label text-text-secondary">发给{lead.name}</span>
          <button type="submit" data-send="" aria-label="发送" title={offline ? "离线，草稿会留着" : "发送"} disabled={!words.trim() || offline || kept !== null}
            className="flex size-8 flex-none items-center justify-center rounded-md bg-brand text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover disabled:cursor-default disabled:opacity-40"><ArrowUp size={16} aria-hidden="true" /></button>
        </div>
      </div>
    </form>
  );
}
