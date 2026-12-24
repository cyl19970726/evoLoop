/** A Task that asks for an opinion has one question and no checklist. */
import { useState } from "react";
import { useDraft, useSpace } from "../../data/hooks";
import { writeDraft } from "../../data/draft";
import { useNote } from "../../data/note";
import { refusalWords } from "../agent/words";
import type { Reply, CommandOutcome } from "../../../shared/bridge";
import { keptThenSent, wordsKey } from "./kept";
import { checking, notReceived, useKept, useStanding } from "./send";

export function Opinion({ taskId, deliveryId, question, online, waitingFor, onSay }: { taskId: string; deliveryId: string; question: { context: string; question: string }; online: boolean;
  /** What has to happen before an opinion is taken, or null. */
  waitingFor: string | null;
  onSay: (words: string, operationId: string) => Promise<Reply<CommandOutcome>> }) {
  const [kept, keep] = useKept(`task-out:${taskId}:${deliveryId}:opinion`);
  const [typed, setTyped] = useDraft(wordsKey(taskId, deliveryId, "opinion"));
  const { id: spaceId } = useSpace(), at = wordsKey(taskId, deliveryId, "opinion");
  const [busy, setBusy] = useState(false), [said, setSaid] = useState(false), [trouble, setTrouble] = useNote(`${spaceId}:${at}`);
  const words = kept ? kept.said[0]! : typed, locked = busy || kept !== null;
  useStanding(kept && !busy ? kept.operationId : null, "command", standing => {
    if (standing.state === "pending") return;
    if (standing.state !== "applied") writeDraft(spaceId, at, words);
    keep(null);
    if (standing.state === "applied") setSaid(true);
    else setTrouble(standing.state === "refused" ? refusalWords(standing.error) : notReceived);
  });
  const say = async () => {
    if (locked || !typed.trim()) return;
    setBusy(true); setTrouble(null);
    const sent = typed.trim();
    await keptThenSent([sent], record => { keep(record); setTyped(""); }, async operationId => {
      const answer = await onSay(sent, operationId);
      // Unknown yet: what is kept stays, and is asked about.
      if (answer.ok && answer.value.status === "unconfirmed") return;
      if (!(answer.ok && answer.value.status === "applied")) writeDraft(spaceId, at, sent);
      keep(null);
      if (answer.ok && answer.value.status === "applied") setSaid(true);
      else setTrouble(refusalWords(answer.ok ? (answer.value as { error: { code: string; message: string } }).error : answer.error));
    });
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-heading">请你给意见</h2>
      <p className="select-text">{question.context}</p>
      <p className="select-text font-semibold">{question.question}</p>
      {said ? <p role="status" className="font-semibold">好了</p>
        : waitingFor ? <p role="status" className="text-warning">等{waitingFor}后才能给意见</p> : <>
        <textarea aria-label="你的意见" value={words} rows={4} maxLength={4000} readOnly={locked} onChange={event => { setTrouble(null); setTyped(event.target.value); }}
          className="select-text rounded-md border border-line-strong bg-transparent px-2.5 py-2 outline-none focus-visible:shadow-[var(--focus-ring)]" />
        <button type="button" disabled={!words.trim() || locked || !online} onClick={() => void say()} className="h-[34px] self-start rounded-md bg-brand px-3.5 text-label font-semibold text-on-brand disabled:opacity-50">发给它</button>
      </>}
      {!busy && kept && <p role="status" className="text-label text-text-secondary">{checking}</p>}
      {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
    </div>
  );
}
