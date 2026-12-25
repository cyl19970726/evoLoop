/** A Task that asks for an opinion has one question and no checklist. */
import { useRef, useState, type ReactNode } from "react";
import { useDraft, useSpace } from "../../data/hooks";
import { writeDraft } from "../../data/draft";
import { useNote } from "../../data/note";
import { refusalWords } from "../agent/words";
import type { Reply, CommandOutcome } from "../../../shared/bridge";
import { keptThenSent, newSince, takenFor, wordsKey } from "./kept";
import { checking, notReceived, readingBack, useKept, useStanding, useTaken } from "./send";
import type { Current } from "../trust";
import { useWhenCurrent, type Situation } from "./held";
import { useOnScreen } from "./Typed";

export function Opinion({ newer, handed, situation, taskId, deliveryId, question, mine, online, current, waitingFor, onSay }: { /** Why nothing can be handed in of what is being looked at: something newer is there. */ newer: string | null; /** The list of what was handed in, where it is of several. */ handed: ReactNode; situation: Situation; taskId: string; deliveryId: string; question: { context: string; question: string }; online: boolean;
  /** What the person has on record of this delivery. */
  mine: readonly string[]; current: Current;
  /** What has to happen before an opinion is taken, or null. */
  waitingFor: string | null;
  onSay: (words: string, operationId: string) => Promise<Reply<CommandOutcome>> }) {
  const out = `task-out:${taskId}:${deliveryId}:opinion`;
  const [kept, keep] = useKept(out);
  const [taken, take] = useTaken(takenFor(out), said => newSince(mine, said[1]));
  const [typed, setTyped] = useDraft(wordsKey(taskId, deliveryId, "opinion"));
  const { id: spaceId } = useSpace(), at = wordsKey(taskId, deliveryId, "opinion");
  const [busy, setBusy] = useState(false), [said, setSaid] = useState(false), [trouble, setTrouble] = useNote(`${spaceId}:${at}`);
  const words = kept ? kept.said[0]! : typed, locked = busy || kept !== null || taken !== null;
  const box = useRef<HTMLTextAreaElement>(null), [wanted, setWanted] = useState(false);
  useStanding(kept && !busy ? kept.operationId : null, "command", standing => {
    if (standing.state === "pending") return;
    if (standing.state !== "applied") writeDraft(spaceId, at, words);
    else if (kept) take(kept);
    keep(null);
    if (standing.state === "applied") setSaid(true);
    else setTrouble(standing.state === "refused" ? refusalWords(standing.error) : notReceived);
  });
  const say = async (sent: string) => {
    if (locked || !online || current !== "current") return;
    setBusy(true); setTrouble(null);
    await keptThenSent([sent, JSON.stringify(mine)], record => { keep(record); setTyped(""); }, async operationId => {
      const answer = await onSay(sent, operationId);
      // Unknown yet: what is kept stays, and is asked about.
      if (answer.ok && answer.value.status === "unconfirmed") return;
      if (!(answer.ok && answer.value.status === "applied")) writeDraft(spaceId, at, sent);
      else take({ operationId, said: [sent, JSON.stringify(mine)] });
      keep(null);
      if (answer.ok && answer.value.status === "applied") setSaid(true);
      else setTrouble(refusalWords(answer.ok ? (answer.value as { error: { code: string; message: string } }).error : answer.error));
    });
    setBusy(false);
  };
  const hold = useWhenCurrent<string>(current, situation, sent => void say(sent));
  const press = () => {
    if (locked || !online) return;
    if (!typed.trim()) { setWanted(true); box.current?.focus(); return; }
    hold.press(typed.trim());
  };
  useOnScreen(taken || said || waitingFor ? [] : [at]);
  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-heading">请你给意见</h2>
      {handed}
      <p className="select-text">{question.context}</p>
      <p className="select-text font-semibold">{question.question}</p>
      {taken ? <><p role="status" className="text-text-secondary">{readingBack}</p><p className="select-text whitespace-pre-wrap">{taken.said[0]}</p></>
        : said ? <p role="status" className="font-semibold">好了</p>
        : waitingFor ? <p role="status" className="text-warning">等{waitingFor}后才能给意见</p> : <>
        <textarea ref={box} aria-label="你的意见" aria-invalid={wanted && !words.trim()} value={words} rows={4} maxLength={4000} readOnly={locked || hold.holding} onChange={event => { setWanted(false); setTrouble(null); setTyped(event.target.value); }}
          className="select-text rounded-md border border-line-strong aria-invalid:border-warning bg-transparent px-2.5 py-2 outline-none focus-visible:shadow-[var(--focus-ring)]" />
        {!online && <p role="status" className="text-warning">现在离线，接上以后再发</p>}
        {(newer || online && current === "old") && <p role="status" className="text-warning">{newer ?? "没读到最新的任务，先不能发"}</p>}
        {hold.note && <p role="status" className="text-label text-text-secondary">{hold.note}</p>}
        <button type="button" disabled={locked || !online || !!newer || current === "old" || hold.holding} onClick={press} className="h-[34px] self-start rounded-md bg-brand px-3.5 text-label font-semibold text-on-brand disabled:opacity-50">发给它</button>
      </>}
      {!busy && kept && <p role="status" className="text-label text-text-secondary">{checking}</p>}
      {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
    </div>
  );
}
