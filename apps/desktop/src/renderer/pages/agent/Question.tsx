/**
 * Something the agent waits for the person to choose. One press answers it; a number key does the same while the focus is in the card.
 * An answer of one's own can be typed where the asker takes one. A request with options takes only those (the service refuses anything
 * else): what else there is to say goes to the Session that asked, and the request stays open until it asks again or withdraws it.
 * A question from a running Turn may have several parts: it is sent when each has an answer.
 */
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { DecisionItem, SessionQuestion } from "@evoloop/contracts/decision-requests";
import { ChevronRight } from "lucide-react";
import type { ChatTarget } from "../../../shared/bridge";
import { ask, useOperations, useSpace } from "../../data/hooks";
import { lookElsewhere } from "./elsewhere";
import { digitKey } from "./keys";
import { refusalWords } from "./words";

export type Pending =
  | { kind: "decision"; item: Extract<DecisionItem, { kind: "decision_request" }> }
  | { kind: "turn"; question: SessionQuestion };

export const pendingId = (pending: Pending): string => pending.kind === "decision" ? pending.item.id : pending.question.id;

/** What is being asked, in a line, for the head of the page. */
export const askedAbout = (pending: Pending): string => pending.kind === "decision" ? pending.item.title : pending.question.questions[0]?.question ?? "";

interface Part { id: string; title: string; detail: string; /** What the asker says it rests on. */ facts?: string[]; options: Array<{ label: string; shown: string; note: string; advised: boolean }>; other: boolean }
const advice = /\s*[（(](?:Recommended|推荐|建议)[）)]\s*$/i;
/** An option as it is shown: what the asker recommends is marked otherwise. */
export const withoutAdvice = (label: string): string => label.replace(advice, "");
function partsOf(pending: Pending): Part[] {
  if (pending.kind === "decision") {
    const { item } = pending;
    // A request may carry a short wording for its reader: the question in a line and what to look at. The full text stays behind 看详情.
    return [{ id: item.id, title: item.readerBrief?.question ?? item.title, detail: item.detail === item.title ? "" : item.detail, ...(item.readerBrief ? { facts: item.readerBrief.facts } : {}), other: !item.options.length,
      options: item.options.map(label => ({ label, shown: label.replace(advice, ""), note: "", advised: advice.test(label) || label === item.defaultAnswer })) }];
  }
  return pending.question.questions.map(part => ({ id: part.id, title: part.question, detail: "", other: part.isOther || !part.options?.length,
    options: (part.options ?? []).map(option => ({ label: option.label, shown: option.label.replace(advice, ""), note: option.description, advised: advice.test(option.label) })) }));
}

/** `onAnswered` gets what was said, for the line that stays behind. */
/** `talkTo`: the chat that reaches the Session that asked, when the page has one; else that Session's own. */
export function Question({ pending, online, onAnswered, talkTo, head, foot, className = "my-2.5" }: {
  pending: Pending; online: boolean; onAnswered: (question: string, answer: string) => void;
  talkTo?: ChatTarget | undefined; head?: ReactNode; foot?: ReactNode; className?: string;
}) {
  const { id: spaceId } = useSpace();
  const parts = partsOf(pending);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const busy = useRef(false);
  // Turned down, it may be that somebody else answered first.
  const tooLate = () => lookElsewhere(spaceId, pendingId(pending), parts.map(part => part.title).join(" / "), pending.kind === "turn" ? pending.question.sessionId : null);
  // An answer whose fate nobody knows yet: the client goes on asking about it, and it is in the list of operations while it does.
  const [unsure, setUnsure] = useState<string | null>(null);
  const asked = useOperations().find(operation => operation.operationId === unsure);
  const asking = asked?.state === "sending" || asked?.state === "unconfirmed", refused = asked?.state === "refused" ? asked.error : null;
  useEffect(() => {
    if (!unsure || asking) return;
    const open = (words: string) => { setUnsure(null); setSending(null); setChosen({}); setTrouble(words); };
    // Looked up later and turned down: the card says so, so it is not said a second time below the page.
    if (refused) { tooLate(); open(refusalWords(refused)); void ask("operation.dismiss", { spaceId, operationId: unsure }); return; }
    // An answer that got there takes the card away: what was asked is read again, and given a while. A card still here may be answered again,
    // for the service takes only one; that it did not arrive is not known, only that nothing says it did.
    void ask("resource.refresh", { spaceId, ref: { name: "decisions" } });
    const timer = setTimeout(() => open("还没确认收到，可以再选一次。"), 6000);
    return () => clearTimeout(timer);
  }, [unsure, asking, refused, spaceId]);

  const submit = async (answers: Record<string, string>) => {
    if (busy.current || !online) return;
    busy.current = true; setTrouble(null);
    const said = parts.map(part => answers[part.id]!.replace(advice, "")).join("、");
    setSending(said);
    const command = pending.kind === "decision"
      ? { type: "decision.request.answer" as const, requestId: pending.item.id, expectedVersion: pending.item.version, answer: answers[parts[0]!.id]! }
      : { type: "session.input.reply" as const, inputRequestId: pending.question.id, expectedVersion: pending.question.version,
        answers: Object.fromEntries(parts.map(part => [part.id, [answers[part.id]!]])) };
    const reply = await ask("command.run", { spaceId, command });
    busy.current = false;
    if (reply.ok && reply.value.status === "applied") { onAnswered(parts.map(part => part.title).join(" / "), said); return; }
    if (reply.ok && reply.value.status === "unconfirmed") { setUnsure(reply.value.operationId); setTrouble("还没确认收到，正在核对。"); return; }
    setSending(null);
    if (reply.ok && reply.value.status === "rejected") tooLate();
    // Nothing was taken: each part is open to be chosen again, by the number keys as well.
    setChosen({});
    setTrouble(!reply.ok ? refusalWords(reply.error) : reply.value.status === "rejected" ? refusalWords(reply.value.error) : null);
  };
  const choose = (part: Part, label: string) => {
    const next = { ...chosen, [part.id]: label };
    setChosen(next);
    if (parts.every(item => next[item.id] !== undefined)) void submit(next);
  };

  // Number keys while the focus is in this card, outside its boxes. The first part without an answer takes them.
  const onKeyDown = (event: KeyboardEvent) => {
    const digit = digitKey(event.nativeEvent);
    if (digit === null) return;
    event.preventDefault();
    const part = parts.find(item => chosen[item.id] === undefined);
    const option = part?.options[digit - 1];
    if (part && option && !sending) choose(part, option.label);
  };

  return (
    // A press anywhere on the card puts the focus in it, and its number keys with it.
    <section aria-label="需要你选择" aria-busy={sending !== null} tabIndex={-1} data-takes-keys="" onKeyDown={onKeyDown}
      className={`appear overflow-hidden rounded-lg border border-line-strong ${className}`}>
      {head}
      {/* Their own box, so the first part draws no line under the head. */}
      <div>{parts.map(part => <PartView key={part.id} part={part} chosen={chosen[part.id]} disabled={sending !== null || !online} onChoose={label => choose(part, label)} />)}</div>
      {sending !== null && !trouble && <p role="status" className="border-t border-border px-3 py-2 text-label text-text-secondary">正在送出：<span className="text-foreground">{sending}</span></p>}
      {trouble && <p role="alert" className="border-t border-border px-3 py-2 text-label text-warning">{trouble}</p>}
      {!online && <p role="status" className="border-t border-border px-3 py-2 text-label text-text-secondary">离线，接上以后才能选</p>}
      {pending.kind === "decision" && pending.item.options.length > 0 && pending.item.sessionId &&
        <Instead title={parts[0]!.title} to={talkTo ?? { sessionKey: `owned:${pending.item.sessionId}` }} online={online} />}
      {foot}
    </section>
  );
}

/** None of the options: words to the Session that asked. It does not answer the request, which stays until the asker changes it. */
function Instead({ title, to, online }: { title: string; to: ChatTarget; online: boolean }) {
  const { id: spaceId } = useSpace();
  const [open, setOpen] = useState(false), [words, setWords] = useState("");
  const [sending, setSending] = useState(false), [outcome, setOutcome] = useState<string | null>(null), [trouble, setTrouble] = useState<string | null>(null);
  const busy = useRef(false);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!words.trim() || busy.current || !online) return;
    busy.current = true; setSending(true); setTrouble(null); setOutcome(null);
    // This card does not show the chat: it waits for the service before it says the words were said.
    const reply = await ask("chat.send", { spaceId, target: to, content: `关于“${title}”：${words.trim()}`, whenBusy: "interject", wait: true });
    busy.current = false; setSending(false);
    if (!reply.ok) setTrouble(refusalWords(reply.error));
    else if (reply.value.state === "refused") setTrouble(`没发出去：${reply.value.error ? refusalWords(reply.value.error) : "服务没有收"}`);
    else { setOutcome(reply.value.state === "unconfirmed" ? "还没确认它收到" : "说给它了"); setOpen(false); setWords(""); }
  };
  return (
    <div className="border-t border-border px-3 py-1.5">
      {open ? <form onSubmit={event => void send(event)} className="flex items-center gap-3">
        <input autoFocus readOnly={sending} aria-label={`${title}：跟它说一句`} value={words} onChange={event => setWords(event.target.value)} placeholder="跟它说一句" disabled={!online}
          onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}
          className="h-[30px] min-w-0 flex-1 rounded-sm bg-transparent outline-none focus-visible:shadow-[var(--focus-ring)]" />
        {sending ? <p role="status" className="flex-none text-label text-text-secondary">正在发</p>
          : words.trim() && <button type="submit" disabled={!online} className="flex-none rounded-md bg-brand px-3 py-1 text-label font-semibold text-on-brand">发给它</button>}
      </form> : <div className="flex items-center gap-3">
        <button type="button" onClick={() => { setOpen(true); setOutcome(null); }} className="rounded-sm text-label text-text-secondary hover:text-foreground">都不合适，跟它说一句</button>
        {outcome && <p role="status" className="text-label text-text-secondary">{outcome}</p>}
      </div>}
      {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
    </div>
  );
}

function PartView({ part, chosen, disabled, onChoose }: { part: Part; chosen: string | undefined; disabled: boolean; onChoose: (label: string) => void }) {
  const [own, setOwn] = useState("");
  // Two short choices stand side by side; more, or longer ones, one below the other.
  const beside = part.options.length === 2 && part.options.every(option => option.shown.length <= 16 && !option.note);
  const send = (event: FormEvent) => { event.preventDefault(); if (own.trim()) onChoose(own.trim()); };
  return (
    <div className="border-t border-border first:border-t-0">
      <h3 className="flex items-start gap-2.5 px-3 py-2.5 font-semibold">
        <span aria-hidden="true" className="mt-[7px] size-[7px] flex-none rounded-full bg-warning" />
        <span className="min-w-0 flex-1 select-text">{part.title}</span>
      </h3>
      {part.facts?.length ? <ul className="list-disc select-text px-3 pb-2.5 pl-[45px] text-text-secondary">{part.facts.map(fact => <li key={fact}>{fact}</li>)}</ul> : null}
      {part.detail && (part.facts ? <details className="group/full px-3 pb-2.5 pl-[29px]">
        <summary className="flex w-fit cursor-default list-none items-center gap-1.5 rounded-sm text-label text-text-secondary hover:text-foreground [&::-webkit-details-marker]:hidden">看详情<ChevronRight size={12} aria-hidden="true" className="transition-transform duration-150 group-open/full:rotate-90" /></summary>
        <p className="mt-1.5 select-text whitespace-pre-wrap text-text-secondary">{part.detail}</p>
      </details> : <p className="max-h-[200px] select-text overflow-y-auto whitespace-pre-wrap px-3 pb-2.5 pl-[29px] text-text-secondary">{part.detail}</p>)}
      <div role="group" aria-label={part.title} className={beside ? "grid grid-cols-2" : "flex flex-col"}>
        {part.options.map((option, index) => {
          const picked = chosen === option.label;
          return (
            <button key={option.label} type="button" disabled={disabled} aria-pressed={picked} onClick={() => onChoose(option.label)}
              className={`flex min-h-[38px] items-center gap-3 border-t border-border px-3 py-1.5 text-left transition-colors duration-150 hover:bg-selected disabled:cursor-default ${beside && index ? "border-l" : ""} ${picked || option.advised && !chosen ? "bg-selected" : ""}`}>
              <span aria-hidden="true" className="w-3 flex-none text-label text-muted-foreground">{index + 1}</span>
              <span className="min-w-0 flex-1">{option.shown}{option.note && <span className="block text-label text-text-secondary">{option.note}</span>}</span>
              {option.advised && <span className="flex-none text-label text-text-secondary">建议</span>}
            </button>
          );
        })}
      </div>
      {part.other && (
        <form onSubmit={send} className="flex items-center gap-3 border-t border-border px-3 py-1">
          <span aria-hidden="true" className="w-3 flex-none text-label text-muted-foreground">{part.options.length ? "✎" : ""}</span>
          <input aria-label={`${part.title}：自己写回答`} value={own} onChange={event => setOwn(event.target.value)} placeholder="自己写" disabled={disabled}
            className="h-[30px] min-w-0 flex-1 rounded-sm bg-transparent outline-none focus-visible:shadow-[var(--focus-ring)]" />
          {own.trim() && <button type="submit" disabled={disabled} className="flex-none rounded-md bg-brand px-3 py-1 text-label font-semibold text-on-brand">回答</button>}
        </form>
      )}
    </div>
  );
}
