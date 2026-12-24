/** 做完了: did real use go well. Whoever was agreed to use it says what they saw here. */
import { Check, X } from "lucide-react";
import { useRef, useState } from "react";
import { useDraft, useSpace } from "../../data/hooks";
import { writeDraft } from "../../data/draft";
import { useNote } from "../../data/note";
import type { LiveUseRecord } from "@evoloop/contracts";
import { useSettles } from "../agent/settle";
import type { CommandOutcome, Reply } from "../../../shared/bridge";
import { refusalWords } from "../agent/words";
import { keptThenSent, wordsKey } from "./kept";
import { checking, notReceived, useKept, useStanding } from "./send";

export function Use({ taskId, deliveryId, records, asked, where, online, name, day, onUse }: {
  taskId: string;
  deliveryId: string;
  records: readonly LiveUseRecord[];
  /** The person here is to use it and has not said it went well. */
  asked: boolean; where: string; online: boolean;
  name: (id: string) => string; day: (at: string) => string;
  onUse: (result: "good" | "bad", seen: string, operationId: string) => Promise<Reply<CommandOutcome>>;
}) {
  const [kept, keep] = useKept(`task-out:${taskId}:${deliveryId}:use`);
  // Kept by the delivery until it is sent: left and come back, it is still there.
  const [typed, setTyped] = useDraft(wordsKey(taskId, deliveryId, "use"));
  // Said of this delivery wherever the page was when the service answered: the words go back into whichever box is up, with the reason.
  const { id: spaceId } = useSpace(), at = wordsKey(taskId, deliveryId, "use");
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useNote(`${spaceId}:${at}`), [said, setSaid] = useState(false);
  const settles = useSettles();
  // Pressed with nothing written: the box is shown to be what is wanted.
  const box = useRef<HTMLTextAreaElement>(null), [wanted, setWanted] = useState(false);
  const seen = kept ? kept.said[1]! : typed, locked = busy || kept !== null;
  useStanding(kept && !busy ? kept.operationId : null, "command", standing => {
    if (standing.state === "pending") return;
    if (standing.state !== "applied") writeDraft(spaceId, at, seen);
    keep(null);
    if (standing.state === "applied") setSaid(true);
    else setTrouble(standing.state === "refused" ? refusalWords(standing.error) : notReceived);
  });
  const tell = async (result: "good" | "bad") => {
    if (locked || !online) return;
    if (!typed.trim()) { setWanted(true); box.current?.focus(); return; }
    setBusy(true); setTrouble(null);
    const words = typed.trim();
    // Once written down with its operation, the box's own copy goes: it comes back only if this does not get through.
    await keptThenSent([result, words], record => { keep(record); setTyped(""); }, async operationId => {
      const answer = await onUse(result, words, operationId);
      if (answer.ok && answer.value.status === "unconfirmed") return;
      if (!(answer.ok && answer.value.status === "applied")) writeDraft(spaceId, at, words);
      keep(null);
      if (answer.ok && answer.value.status === "applied") setSaid(true);
      else setTrouble(refusalWords(answer.ok ? (answer.value as { error: { code: string; message: string } }).error : answer.error));
    });
    setBusy(false);
  };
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
      {asked && !said && (
        <form ref={settles} onSubmit={event => event.preventDefault()} className="flex flex-col gap-2.5 rounded-lg border border-warning p-3.5">
          <h2 className="text-heading">到{where}用一次</h2>
          <textarea ref={box} aria-label="用的时候看到了什么" aria-invalid={wanted && !seen.trim()} value={seen} rows={3} maxLength={4000} readOnly={locked} onChange={event => { setWanted(false); setTrouble(null); setTyped(event.target.value); }} placeholder="看到了什么"
            className="select-text rounded-md border border-line-strong aria-invalid:border-warning bg-transparent px-2.5 py-2 outline-none focus-visible:shadow-[var(--focus-ring)]" />
          <span className="flex gap-2">
            <button type="button" disabled={locked || !online} onClick={() => void tell("good")} className={`${action} bg-brand text-on-brand`}>好用</button>
            <button type="button" disabled={locked || !online} onClick={() => void tell("bad")} className={`${action} border border-line-strong hover:bg-selected`}>不好用</button>
          </span>
          {!online && <p role="status" className="text-warning">现在离线，接上以后再点</p>}
          {!busy && kept && <p role="status" className="text-label text-text-secondary">{checking}</p>}
          {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
        </form>
      )}
      {said && <p role="status" className="font-semibold">好了</p>}
    </div>
  );
}
