/**
 * Something the agent waits for the person to choose. One press answers it. A number key while the focus is in the card only marks a choice:
 * Enter takes it, and more typing shows it was words, which go to the box with the number.
 * An answer of one's own can be typed where the asker takes one. A request with options takes only those (the service refuses anything
 * else): what else there is to say goes to the Session that asked, and the request stays open until it asks again or withdraws it.
 * A question from a running Turn may have several parts: it is sent when each has an answer.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, useSyncExternalStore } from "react";
import type { DecisionItem, SessionQuestion } from "@evoloop/contracts/decision-requests";
import { ChevronRight, LoaderCircle } from "lucide-react";
import type { ChatTarget } from "../../../shared/bridge";
import { ask, useDraft, useOperations, useResource, useSpace } from "../../data/hooks";
import { writeDraft } from "../../data/draft";
import { useNote } from "../../data/note";
import { askSaidNote, askSayKey, askSentKey, askWordsKey, fateOfWords, going, keptThenSent } from "../task/kept";
import { tellLost, useKept, useStanding } from "../task/send";
import { unsureWords } from "../task/kept";
import { lookElsewhere } from "./elsewhere";
import { digitKey } from "./keys";
import { useSettles } from "./settle";
import { refusalWords } from "./words";
import { useTrust } from "../trust";
import { InlineCode, plainCodeText } from "./Markdown";

export type Pending =
  | { kind: "decision"; item: Extract<DecisionItem, { kind: "decision_request" }> }
  | { kind: "turn"; question: SessionQuestion };

export const pendingId = (pending: Pending): string => pending.kind === "decision" ? pending.item.id : pending.question.id;

/** What is being asked, in a line, for the head of the page. */
export const askedAbout = (pending: Pending): string => pending.kind === "decision" ? pending.item.title : pending.question.questions[0]?.question ?? "";

interface Part { id: string; title: string; detail: string; /** What the asker says it rests on. */ facts?: string[]; options: Array<{ label: string; shown: string; note: string; advised: boolean }>; other: boolean }
const unsent = "离线，还没送出";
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

/**
 * What is on its way from a card, kept outside it: a card put into the row and brought back is a new one, and still says it is being checked.
 * `unsure`: the operation nobody can confirm yet.
 */
interface Flight { said: string; chosen: Record<string, string>; unsure: string | null }
const flights = new Map<string, Flight>(), flying = new Set<() => void>();
function setFlight(key: string, flight: Flight | null): void {
  if (flight) flights.set(key, flight); else flights.delete(key);
  for (const tell of flying) tell();
}
const watchFlights = (tell: () => void) => { flying.add(tell); return () => { flying.delete(tell); }; };
const checking = "还没确认收到，正在核对。";
const lost = "还没确认收到，可以再选一次。";

/** `onAnswered` gets what was said, for the line that stays behind. */
/** `talkTo`: the chat that reaches the Session that asked, when the page has one; else that Session's own. */
export function Question({ pending, online, onAnswered, onPress, onFailed, talkTo, head, foot, className = "my-2.5" }: {
  pending: Pending; online: boolean; onAnswered: (question: string, answer: string) => void;
  /** `onPress`: it is being sent. `onFailed`: nothing was taken; `refused` when the service turned it down. */
  onPress?: (question: string, answer: string) => void; onFailed?: (refused: boolean) => void;
  talkTo?: ChatTarget | undefined; head?: ReactNode; foot?: ReactNode; className?: string;
}) {
  const { id: spaceId } = useSpace();
  const parts = partsOf(pending);
  const key = `${spaceId}:${pendingId(pending)}`, flight = useSyncExternalStore(watchFlights, () => flights.get(key));
  const [picked, setChosen] = useState<Record<string, string>>({});
  const [own, setTrouble] = useState<string | null>(null);
  // Why something said to the agent from this card did not get to it.
  const [unsaid, setUnsaid] = useNote(`said:${key}`);
  const chosen = flight?.chosen ?? picked, sending = flight?.said ?? null, unsure = flight?.unsure ?? null;
  const trouble = own ?? (unsure ? checking : null);
  // A choice marked by its number and not yet taken, and the numbers typed to get there.
  const [marked, setMarked] = useState<{ part: string; label: string } | null>(null), typed = useRef("");
  const unmark = () => { typed.current = ""; setMarked(null); };
  const settles = useSettles();
  // The card is drawn from this reading: where it is not the latest, the question may have been answered or changed.
  const old = useTrust(useResource("decisions")) === "old";
  // Turned down, it may be that somebody else answered first.
  const tooLate = () => lookElsewhere(spaceId, pendingId(pending), parts.map(part => part.title).join(" / "), pending.kind === "turn" ? pending.question.sessionId : null);
  // An answer whose fate nobody knows yet: the client goes on asking about it, and it is in the list of operations while it does.
  const asked = useOperations().find(operation => operation.operationId === unsure);
  const asking = asked?.state === "sending" || asked?.state === "unconfirmed", refused = asked?.state === "refused" ? asked.error : null;
  useEffect(() => {
    if (!unsure || asking) return;
    const open = (words: string) => { setFlight(key, null); setChosen({}); setTrouble(words); };
    // Looked up later and turned down: the card says so, so it is not said a second time below the page.
    if (refused) { tooLate(); open(refusalWords(refused)); onFailed?.(true); void ask("operation.dismiss", { spaceId, operationId: unsure }); return; }
    // An answer that got there takes the card away: what was asked is read again, and given a while. A card still here may be answered again,
    // for the service takes only one; that it did not arrive is not known, only that nothing says it did.
    void ask("resource.refresh", { spaceId, ref: { name: "decisions" } });
    const timer = setTimeout(() => { open(lost); onFailed?.(false); }, 6000);
    return () => clearTimeout(timer);
  }, [unsure, asking, refused, spaceId, key]);

  useEffect(() => { if (online) setTrouble(said => said === unsent ? null : said); }, [online]);
  const submit = async (answers: Record<string, string>) => {
    if (flights.has(key) || !online || old) return;
    setTrouble(null);
    const said = parts.map(part => answers[part.id]!.replace(advice, "")).join("、");
    setFlight(key, { said, chosen: answers, unsure: null });
    const command = pending.kind === "decision"
      ? { type: "decision.request.answer" as const, requestId: pending.item.id, expectedVersion: pending.item.version, answer: answers[parts[0]!.id]! }
      : { type: "session.input.reply" as const, inputRequestId: pending.question.id, expectedVersion: pending.question.version,
        answers: Object.fromEntries(parts.map(part => [part.id, [answers[part.id]!]])) };
    onPress?.(parts.map(part => part.title).join(" / "), said);
    // Words of one's own are written down with their operation: a question gone later is then not told as words that never left.
    const own = parts.filter(part => part.other).flatMap(part => [askWordsKey(pendingId(pending), part.id), answers[part.id]!]);
    const operationId = crypto.randomUUID(), record = askSentKey(pendingId(pending), operationId);
    if (own.length) writeDraft(spaceId, record, JSON.stringify({ operationId, said: own }));
    const reply = await ask("command.run", { spaceId, command: own.length ? { ...command, operationId } : command });
    if (own.length && !(reply.ok && reply.value.status === "unconfirmed")) writeDraft(spaceId, record, "");
    if (reply.ok && reply.value.status === "applied") {
      for (const part of parts.filter(part => part.other)) writeDraft(spaceId, askWordsKey(pendingId(pending), part.id), "");
      onAnswered(parts.map(part => part.title).join(" / "), said);
      return;
    }
    if (reply.ok && reply.value.status === "unconfirmed") { setFlight(key, { said, chosen: answers, unsure: reply.value.operationId }); return; }
    setFlight(key, null);
    if (reply.ok && reply.value.status === "rejected") tooLate();
    onFailed?.(reply.ok && reply.value.status === "rejected");
    // Nothing was taken: each part is open to be chosen again, by the number keys as well.
    setChosen({});
    setTrouble(!reply.ok ? refusalWords(reply.error) : reply.value.status === "rejected" ? refusalWords(reply.value.error) : null);
  };
  const choose = (part: Part, label: string) => {
    unmark();
    const next = { ...chosen, [part.id]: label };
    setChosen(next);
    if (parts.every(item => next[item.id] !== undefined)) void submit(next);
  };

  // Keys while the focus is in this card, outside its boxes. A number marks for the first part without an answer.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const native = event.nativeEvent, at = event.target as HTMLElement;
    if (at.matches("input,textarea,select") || native.isComposing || event.repeat) return;
    const digit = digitKey(native), part = parts.find(item => chosen[item.id] === undefined);
    const option = digit === null ? undefined : part?.options[digit - 1];
    if (part && option && !sending) {
      event.preventDefault();
      typed.current += event.key;
      setMarked({ part: part.id, label: option.label });
      event.currentTarget.focus();
      return;
    }
    if (marked && (event.key === "Escape" || event.key === "Backspace")) { event.preventDefault(); event.stopPropagation(); unmark(); return; }
    // On another button of the card, Enter and Space are that button's.
    if (at !== event.currentTarget && (event.key === "Enter" || event.key === " ")) return unmark();
    if (marked && event.key === "Enter") {
      event.preventDefault();
      if (!online) { unmark(); setTrouble(unsent); return; }
      if (old) return unmark();
      return choose(parts.find(item => item.id === marked.part)!, marked.label);
    }
    const character = event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey;
    if (!(character && (marked || digit !== null)) && !(marked && native.keyCode === 229)) return;
    const before = typed.current, box = document.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
    unmark();
    // With no box on the page the mark is only taken back.
    if (!box || box.disabled || box.readOnly) return;
    box.focus();
    // The key itself then lands after them.
    if (before) document.execCommand("insertText", false, before);
  };

  // In a chat, pressed, the card folds at once into the line that stays behind (board 145): what was asked and what was said, and a mark that turns
  // until the service has it. It opens again where nothing was taken, or nobody knows yet.
  const folded = !head && !foot && sending !== null && !trouble && !unsaid && online;
  const card = useRef<HTMLElement | null>(null), tall = useRef(0);
  const hold = useCallback((element: HTMLElement | null) => { card.current = element; const settled = settles(element); return () => { card.current = null; settled?.(); }; }, [settles]);
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const height = element.getBoundingClientRect().height, was = tall.current;
    tall.current = height;
    if (was && Math.abs(was - height) > 1 && !matchMedia("(prefers-reduced-motion: reduce)").matches) element.animate([{ height: `${was}px` }, { height: `${height}px` }], { duration: 200, easing: "cubic-bezier(.2,0,0,1)" });
  }, [folded]);
  useLayoutEffect(() => { if (card.current) tall.current = card.current.getBoundingClientRect().height; });
  const line = foot ? "text-label" : "border-t border-border px-3 py-2 text-label";
  const notices = <>
    {sending !== null && !trouble && <p role="status" className={`${line} text-text-secondary`}>正在送出：<span className="text-foreground"><InlineCode source={sending} /></span></p>}
    {trouble && <p role="alert" className={`${line} ${trouble === checking || trouble === lost ? "text-text-secondary" : "text-destructive"}`}>{trouble}</p>}
    {unsaid && <p role="alert" className={`${line} text-destructive`}>{unsaid}</p>}
    {!online && trouble !== unsent && <p role="status" className={`${line} text-text-secondary`}>离线，接上以后才能选</p>}
    {online && old && <p role="status" className={`${line} text-text-secondary`}>没读到最新的，先不能回答</p>}
  </>;
  return (
    // A press anywhere on the card puts the focus in it, and its number keys with it.
    // Its edge stays yellow where a press or a strip brought the focus: a ring is for the keys (board 145).
    <section ref={hold} aria-label="需要你选择" aria-busy={sending !== null} tabIndex={-1} data-takes-keys="" onKeyDown={onKeyDown}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) unmark(); }}
      className={`overflow-clip rounded-lg border outline-none focus-visible:outline-2 focus-visible:outline-(--accent) focus-visible:outline-solid focus-visible:-outline-offset-2 ${folded ? "my-2 border-border" : `appear border-warning bg-(--waiting-card) ${className}`}`}>
      {folded ? <p role="status" className="flex items-center gap-2.5 px-3 py-2">
        <LoaderCircle size={16} aria-hidden="true" className="flex-none animate-spin text-muted-foreground motion-reduce:animate-none" />
        <span className="sr-only">正在送出：</span>
        <span className="min-w-0 flex-1 truncate text-text-secondary"><InlineCode source={parts.map(part => part.title).join(" / ")} /></span>
        <span className="min-w-0 max-w-[60%] truncate font-semibold" title={plainCodeText(sending)}><InlineCode source={sending} /></span>
      </p> : <>
      {head}
      {/* Their own box, so the first part draws no line under the head. */}
      <div>{parts.map(part => <PartView key={part.id} ask={pendingId(pending)} part={part} chosen={chosen[part.id]} marked={online && !old && marked?.part === part.id ? marked.label : undefined} disabled={sending !== null || !online || old} onChoose={label => choose(part, label)} />)}</div>
      {!foot && notices}
      {pending.kind === "decision" && pending.item.options.length > 0 && pending.item.sessionId &&
        <Instead ask={pendingId(pending)} title={parts[0]!.title} to={talkTo ?? { sessionKey: `owned:${pending.item.sessionId}` }} online={online} onTrouble={setUnsaid} />}
      {/* Beside the button and no higher than its row: what is said of a press makes the card no taller. */}
      {foot && <div className="flex min-h-12 items-center gap-3 border-t border-border px-3 py-0.5">{foot}<div className="min-w-0 flex-1">{notices}</div></div>}
      </>}
    </section>
  );
}

/** None of the options: words to the Session that asked. It does not answer the request, which stays until the asker changes it. */
function Instead({ ask: asked, title, to, online, onTrouble }: { ask: string; title: string; to: ChatTarget; online: boolean; onTrouble: (words: string | null) => void }) {
  const { id: spaceId } = useSpace();
  // Open when pressed, or when there are words left from before; only a press takes the keyboard there.
  const at = askWordsKey(asked, "instead");
  const [open, setOpen] = useState<boolean | null>(null), [words, setWords] = useDraft(at);
  // Written down with the operation they go with, then taken out of the box: left or closed while on the way, they are not said twice.
  const [kept, keep] = useKept(askSayKey(asked));
  const [outcome, setOutcome] = useNote(askSaidNote(spaceId, asked));
  // It went, and nothing has confirmed it: not said to be still being sent.
  const [doubt, setDoubt] = useState(false);
  const busy = useRef(false);
  const back = (text: string, why: string) => { writeDraft(spaceId, at, text); onTrouble(why); };
  // This card does not show the chat: it says the words were said once the service has them.
  useStanding(kept && !going.has(kept.operationId) ? kept.operationId : null, "chat", standing => {
    if (!kept) return;
    const fate = fateOfWords(standing, kept.said[1] === "handed"), text = kept.said[0]!;
    if (standing.state === "pending") setDoubt(!!standing.unconfirmed);
    if (fate === "pending") return;
    if (fate === "refused" && standing.state === "refused") { back(text, `没发出去：${refusalWords(standing.error)}`); keep(null); return; }
    setOpen(false);
    if (fate === "said") { setOutcome("说给它了"); keep(null); return; }
    // Not to be put back where one press would say it again: it is told, with the words.
    void tellLost(spaceId, askSayKey(asked), { line: `一个问题上跟它说的话，${unsureWords}，到对话里看一眼`, words: text }).then(told => { if (told) keep(null); });
  });
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!words.trim() || busy.current || kept !== null || !online) return;
    busy.current = true; onTrouble(null); setOutcome(null); setDoubt(false);
    const text = words.trim();
    await keptThenSent([text, "going"], record => { going.add(record.operationId); keep(record); setWords(""); }, async operationId => {
      const reply = await ask("chat.send", { spaceId, target: to, content: `关于“${title}”：${text}`, whenBusy: "interject", operationId });
      going.delete(operationId);
      if (reply.ok) keep({ operationId, said: [text, "handed"] }); else { back(text, refusalWords(reply.error)); keep(null); }
    });
    busy.current = false;
  };
  return (
    <div className="border-t border-border px-3 py-[3px]">
      {kept ? <p role="status" className="flex min-h-8 min-w-0 items-center gap-1 text-label text-text-secondary">
        <span className="flex-none">{online && !doubt ? "正在发：" : "还没确认它收到："}</span><span className="truncate text-foreground"><InlineCode source={kept.said[0] ?? ""} /></span>
      </p> : open ?? words !== "" ? <form onSubmit={event => void send(event)} className="flex items-center gap-3">
        <input autoFocus={open === true} aria-label={`${plainCodeText(title)}：跟它说一句`} value={words} onChange={event => setWords(event.target.value)} placeholder="跟它说一句" disabled={!online}
          onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}
          className="h-8 min-w-0 flex-1 rounded-sm bg-transparent outline-none focus-visible:shadow-[var(--focus-ring)]" />
        {words.trim() && <button type="submit" disabled={!online} className="flex-none rounded-md bg-brand px-3 py-1 text-label font-semibold text-on-brand">发给它</button>}
      </form> : <div className="flex min-h-8 items-center gap-3">
        <button type="button" onClick={() => { setOpen(true); setOutcome(null); }} className="rounded-sm text-label text-text-secondary hover:text-foreground">都不合适，跟它说一句</button>
        {outcome && <p role="status" className="text-label text-text-secondary">{outcome}</p>}
      </div>}
    </div>
  );
}

function PartView({ ask, part, chosen, marked, disabled, onChoose }: { ask: string; part: Part; chosen: string | undefined; marked: string | undefined; disabled: boolean; onChoose: (label: string) => void }) {
  const [own, setOwn] = useDraft(askWordsKey(ask, part.id));
  const title = plainCodeText(part.title);
  // Two short choices stand side by side; more, or longer ones, one below the other.
  const beside = part.options.length === 2 && part.options.every(option => option.shown.length <= 16 && !option.note);
  const send = (event: FormEvent) => { event.preventDefault(); if (own.trim()) onChoose(own.trim()); };
  return (
    <div className="border-t border-border first:border-t-0">
      <h3 className="flex items-start gap-2.5 px-3 py-2.5 font-semibold">
        <span aria-hidden="true" className="mt-[7px] size-[7px] flex-none rounded-full bg-warning" />
        <span className="min-w-0 flex-1 select-text"><InlineCode source={part.title} /></span>
      </h3>
      {part.facts?.length ? <ul className="list-disc select-text px-3 pb-2.5 pl-[45px] text-text-secondary">{part.facts.map(fact => <li key={fact}><InlineCode source={fact} /></li>)}</ul> : null}
      {part.detail && (part.facts ? <details className="group/full px-3 pb-2.5 pl-[29px]">
        <summary className="flex w-fit cursor-default list-none items-center gap-1.5 rounded-sm text-label text-text-secondary hover:text-foreground [&::-webkit-details-marker]:hidden">看详情<ChevronRight size={16} aria-hidden="true" className="transition-transform duration-150 group-open/full:rotate-90" /></summary>
        <p className="mt-1.5 select-text whitespace-pre-wrap text-text-secondary"><InlineCode source={part.detail} /></p>
      </details> : <p className="max-h-[200px] select-text overflow-y-auto whitespace-pre-wrap px-3 pb-2.5 pl-[29px] text-text-secondary"><InlineCode source={part.detail} /></p>)}
      <div role="group" aria-label={title} className={beside ? "grid grid-cols-2" : "flex flex-col"}>
        {part.options.map((option, index) => {
          const picked = chosen === option.label, chosenByKey = marked === option.label;
          return (
            <button key={option.label} type="button" disabled={disabled} aria-pressed={picked || chosenByKey} onClick={() => onChoose(option.label)}
              className={`flex min-h-8 items-center gap-3 border-t border-border px-3 py-1.5 text-left transition-colors duration-150 hover:bg-selected disabled:cursor-default disabled:aria-[pressed=false]:opacity-50 ${beside && index ? "border-l" : ""} ${picked || chosenByKey || option.advised && !chosen && !marked ? "bg-selected" : ""} ${chosenByKey ? "shadow-[var(--focus-ring)]" : ""}`}>
              <span aria-hidden="true" className="w-3 flex-none text-label text-muted-foreground">{index + 1}</span>
              <span className="min-w-0 flex-1"><InlineCode source={option.shown} />{option.note && <span className="block text-label text-text-secondary"><InlineCode source={option.note} /></span>}</span>
              {option.advised && <span className="flex-none text-label text-text-secondary">建议</span>}
              {chosenByKey && <kbd aria-hidden="true" className="flex-none rounded-sm border border-line-strong px-1.5 text-label">⏎</kbd>}
            </button>
          );
        })}
      </div>
      {part.other && (
        <form onSubmit={send} className="flex items-center gap-3 border-t border-border px-3 py-1">
          <span aria-hidden="true" className="w-3 flex-none text-label text-muted-foreground">{part.options.length ? "✎" : ""}</span>
          <input aria-label={`${title}：自己写回答`} value={own} onChange={event => setOwn(event.target.value)} placeholder="自己写" disabled={disabled}
            className="h-8 min-w-0 flex-1 rounded-sm bg-transparent outline-none focus-visible:shadow-[var(--focus-ring)]" />
          {own.trim() && <button type="submit" disabled={disabled} className="flex-none rounded-md bg-brand px-3 py-1 text-label font-semibold text-on-brand">回答</button>}
        </form>
      )}
    </div>
  );
}
