/** 做完了: did real use go well. Whoever was agreed to use it says what they saw here. */
import { Check, X } from "lucide-react";
import { useState } from "react";
import { useDraft, useSpace } from "../../data/hooks";
import { writeDraft } from "../../data/draft";
import { useNote } from "../../data/note";
import type { LiveUseRecord } from "@evoloop/contracts";
import type { Zone } from "../../../shared/day";
import { useSettles } from "../agent/settle";
import type { CommandOutcome, Reply } from "../../../shared/bridge";
import { refusalWords } from "../agent/words";
import { keptThenSent, newSince, takenFor, wordsKey } from "./kept";
import { checking, notReceived, readingBack, useKept, useStanding, useTaken } from "./send";
import type { Current } from "../trust";
import { useWhenCurrent, type Situation } from "./held";
import { useOnScreen } from "./Typed";
import { ownWords, saidOf, tryWords } from "./model";

export function Use({ situation, taskId, deliveryId, records, mine, asked, plan, due, zone, online, current, name, day, onUse, onAskWhy }: {
  situation: Situation;
  taskId: string;
  deliveryId: string;
  records: readonly LiveUseRecord[];
  /** Those of them that the person wrote of this delivery. */
  mine: readonly string[]; current: Current;
  /** The person here is to use it and has not said it went well. */
  asked: boolean; plan: { dueAt?: string; where?: string }; /** The service says the day agreed for it has come. */ due: boolean; zone: Zone; online: boolean;
  name: (id: string) => string; day: (at: string) => string;
  onUse: (result: "good" | "bad", seen: string, operationId: string) => Promise<Reply<CommandOutcome>>;
  /** "Not good" was recorded with nothing said of why: it is asked, without holding the record back. */
  onAskWhy: () => void;
}) {
  const out = `task-out:${taskId}:${deliveryId}:use`;
  const [kept, keep] = useKept(out);
  // Taken by the service and not among the records yet: there is no second one meanwhile.
  const [taken, take] = useTaken(takenFor(out), said => newSince(mine, said[2]));
  // Kept by the delivery until it is sent: left and come back, it is still there.
  const [typed, setTyped] = useDraft(wordsKey(taskId, deliveryId, "use"));
  // Said of this delivery wherever the page was when the service answered: the words go back into whichever box is up, with the reason.
  const { id: spaceId } = useSpace(), at = wordsKey(taskId, deliveryId, "use");
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useNote(`${spaceId}:${at}`), [said, setSaid] = useState(false);
  const settles = useSettles();
  const seen = kept ? ownWords(kept.said[1]!) : typed, locked = busy || kept !== null || taken !== null;
  useStanding(kept && !busy ? kept.operationId : null, "command", standing => {
    if (standing.state === "pending") return;
    if (standing.state !== "applied") writeDraft(spaceId, at, seen);
    else if (kept) take(kept);
    keep(null);
    if (standing.state === "applied") {
      setSaid(true);
      if (kept?.said[0] === "bad" && !seen) onAskWhy();
    }
    else setTrouble(standing.state === "refused" ? refusalWords(standing.error) : notReceived);
  });
  const tell = async (result: "good" | "bad", words: string) => {
    if (locked || !online || current !== "current") return;
    setBusy(true); setTrouble(null);
    // Once written down with its operation, the box's own copy goes: it comes back only if this does not get through.
    await keptThenSent([result, words, JSON.stringify(mine)], record => { keep(record); setTyped(""); }, async operationId => {
      const answer = await onUse(result, words, operationId);
      if (answer.ok && answer.value.status === "unconfirmed") return;
      if (!(answer.ok && answer.value.status === "applied")) writeDraft(spaceId, at, ownWords(words));
      else take({ operationId, said: [result, words, JSON.stringify(mine)] });
      keep(null);
      if (answer.ok && answer.value.status === "applied") {
        setSaid(true);
        if (result === "bad" && !ownWords(words)) onAskWhy();
      }
      else setTrouble(refusalWords(answer.ok ? (answer.value as { error: { code: string; message: string } }).error : answer.error));
    });
    setBusy(false);
  };
  const hold = useWhenCurrent<["good" | "bad", string]>(current, situation, args => void tell(...args));
  const press = (result: "good" | "bad") => {
    if (locked || !online) return;
    hold.press([result, saidOf(result, typed)]);
  };
  const form = asked && !said && taken === null;
  useOnScreen(form ? [at] : []);
  const action = "flex h-[34px] items-center gap-2 rounded-md px-3.5 text-label font-semibold disabled:cursor-default disabled:opacity-50";
  return (
    <div className="flex flex-col gap-3.5">
      {records.length > 0 && (
        <ul aria-label="用过的记录" className="flex flex-col gap-2.5">
          {records.map(record => (
            <li key={record.id} className={`flex flex-col gap-1.5 rounded-lg border bg-card p-3.5 ${record.result === "good" ? "border-(--role-green)" : "border-destructive"}`}>
              <span className="flex items-center gap-2 font-semibold">
                {record.result === "good" ? <Check size={16} aria-hidden="true" className="text-(--role-green)" /> : <X size={16} aria-hidden="true" className="text-destructive" />}
                {record.result === "good" ? "好用" : "不好用"}
                <span className="text-label font-normal text-muted-foreground">{name(record.actorId)}，{day(record.usedAt)}</span>
              </span>
              <p className="select-text">{record.seen}</p>
              <p className="select-text text-label text-text-secondary">{record.where}</p>
            </li>
          ))}
        </ul>
      )}
      {taken && <p role="status" className="text-label text-text-secondary">{readingBack}</p>}
      {form && (
        <form ref={settles} onSubmit={event => event.preventDefault()} className={`flex flex-col gap-2.5 rounded-lg border p-3.5 ${due ? "border-warning" : "border-line-strong"}`}>
          <h2 className="text-heading">{tryWords(plan, { forYou: due }, zone)}</h2>
          <textarea aria-label="用的时候看到了什么" value={seen} rows={3} maxLength={4000} readOnly={locked || hold.holding} onChange={event => { setTrouble(null); setTyped(event.target.value); }} placeholder="看到了什么"
            className="select-text rounded-md border border-line-strong bg-transparent px-2.5 py-2 outline-none focus-visible:shadow-[var(--focus-ring)]" />
          <span className="flex gap-2">
            <button type="button" disabled={locked || !online || current === "old" || hold.holding} onClick={() => press("good")} className={`${action} bg-brand text-on-brand`}>好用</button>
            <button type="button" disabled={locked || !online || current === "old" || hold.holding} onClick={() => press("bad")} className={`${action} border border-line-strong hover:bg-selected`}>不好用</button>
          </span>
          {!online && <p role="status" className="text-warning">现在离线，接上以后再点</p>}
          {online && current === "old" && <p role="status" className="text-warning">没读到最新的任务，先不能点</p>}
          {hold.note && <p role="status" className="text-label text-text-secondary">{hold.note}</p>}
          {!busy && kept && <p role="status" className="text-label text-text-secondary">{checking}</p>}
          {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
        </form>
      )}
      {said && <p role="status" className="font-semibold">好了</p>}
    </div>
  );
}
