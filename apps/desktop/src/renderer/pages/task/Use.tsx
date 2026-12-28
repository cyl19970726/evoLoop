/** 做完了: did real use go well. Whoever was agreed to use it says what they saw here. */
import { Check, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useDraft, useSpace } from "../../data/hooks";
import { writeDraft } from "../../data/draft";
import { useNote } from "../../data/note";
import type { LiveUseRecord } from "@evoloop/contracts";
import type { Zone } from "../../../shared/day";
import { useSettles } from "../agent/settle";
import type { CommandOutcome, Reply } from "../../../shared/bridge";
import { refusalWords } from "../agent/words";
import { Reading } from "../../shell/Reading";
import { NotDone } from "../../shell/NotDone";
import { Why } from "../../shell/Why";
import { keptThenSent, newSince, takenFor, wordsKey } from "./kept";
import { checking, notReceived, readingBack, useKept, useStanding, useTaken } from "./send";
import type { Current } from "../trust";
import { useWhenCurrent, type Situation } from "./held";
import { useOnScreen } from "./Typed";
import { ownWords, recordOf, tryWords } from "./model";
import { unservedKey } from "../../../shared/draft-keys";

/** One thing somebody said of how it served, red or green: the same card wherever it is shown. */
export function UseRecord({ record, name, day, earlier }: { record: LiveUseRecord; name: (id: string) => string; day: (at: string) => string;
  /** Said of a delivery there has been another one since. */
  earlier?: boolean }) {
  const good = record.result === "good", said = good ? "好用" : "不好用";
  return (
    <div role="group" aria-label={said} className={`flex flex-col gap-1.5 rounded-lg border bg-card p-3.5 ${good ? "border-(--role-green)" : "border-destructive"}`}>
      <span className="flex items-center gap-2 font-semibold">
        {good ? <Check size={16} aria-hidden="true" className="text-(--role-green)" /> : <X size={16} aria-hidden="true" className="text-destructive" />}
        {said}
        <span className="text-label font-normal text-muted-foreground">{name(record.actorId)}，{day(record.usedAt)}</span>
        {earlier && <span className="ml-auto text-label font-normal">上一版的</span>}
      </span>
      <p className="select-text whitespace-pre-wrap">{record.seen}</p>
      <p className="select-text text-label text-text-secondary">{record.where}</p>
    </div>
  );
}

export function Use({ newer, handed, situation, taskId, deliveryId, latest, records, mine, asked, plan, due, zone, human, online, current, name, day, onUse }: {
  /** Why nothing can be recorded of what is being looked at: something newer is there. */ newer: string | null;
  /** The list of what was handed in, where it is of several. */ handed: ReactNode;
  situation: Situation;
  taskId: string;
  deliveryId: string;
  /** The last delivery there has been: what was said of one before it is marked so. */
  latest: string | undefined;
  records: readonly LiveUseRecord[];
  /** Those of them that the person wrote of this delivery. */
  mine: readonly string[]; current: Current;
  /** The person here is to use it and has not said it went well. */
  asked: boolean; plan: { dueAt?: string; where?: string }; /** The service says the day agreed for it has come. */ due: boolean; zone: Zone; online: boolean;
  /** Signed in as a person: what served may then be recorded with nothing written. */
  human: boolean;
  name: (id: string) => string; day: (at: string) => string;
  onUse: (result: "good" | "bad", seen: string, operationId: string) => Promise<Reply<CommandOutcome>>;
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
  // 不好用 is not recorded at once: what was wrong is asked first. The choice is kept as the words are: left and come back to, they are still
  // what was wrong. What a press still lacks is said under the box.
  const unserved = unservedKey(taskId, deliveryId), [marked, setMarked] = useDraft(unserved), [missing, setMissing] = useState<{ missing: string; inBox?: true } | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const seen = kept ? ownWords(kept.said[1]!) : typed, no = marked !== "" || kept?.said[0] === "bad", locked = busy || kept !== null || taken !== null;
  useStanding(kept && !busy ? kept.operationId : null, "command", standing => {
    if (standing.state === "pending") return;
    if (standing.state !== "applied") writeDraft(spaceId, at, seen);
    else if (kept) take(kept);
    keep(null);
    if (standing.state === "applied") { writeDraft(spaceId, unserved, ""); setSaid(true); }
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
      if (answer.ok && answer.value.status === "applied") { writeDraft(spaceId, unserved, ""); setSaid(true); }
      else setTrouble(refusalWords(answer.ok ? (answer.value as { error: { code: string; message: string } }).error : answer.error));
    });
    setBusy(false);
  };
  const hold = useWhenCurrent<["good" | "bad", string]>(current, situation, args => void tell(...args));
  const press = (result: "good" | "bad") => {
    if (locked || !online) return;
    const record = recordOf(result, typed, human, no);
    setMissing("missing" in record ? record : null);
    if ("missing" in record) {
      // Spaces alone would keep the words that are asked for out of sight.
      if (record.inBox) setTyped("");
      return box.current?.focus();
    }
    if (result === "good") setMarked("");
    hold.press([result, record.words]);
  };
  const askWrong = () => {
    if (locked || !online) return;
    // Pressed again with nothing written, it is taken back. With words written it stays: taken back, 好用 would record them as what served.
    setMarked(no && !typed.trim() ? "" : "1"); setMissing(null); box.current?.focus();
  };
  const form = asked && !said && taken === null;
  useOnScreen(form ? [at] : []);
  const action = "flex h-[34px] items-center gap-2 rounded-md px-3.5 text-label font-semibold disabled:cursor-default disabled:opacity-50";
  // Not to be pressed for want of what is read: the buttons stay, dimmed, and say why to who rests on them.
  const why = !online ? "现在离线，接上以后再点" : current === "old" && !newer ? "没读到最新的任务，先不能点" : null, dimmed = why ? "cursor-default opacity-50" : "";
  return (
    <div className="flex flex-col gap-3.5">
      {records.length > 0 && (
        <ul aria-label="用过的记录" className="flex flex-col gap-2.5">
          {records.map(record => <li key={record.id}><UseRecord record={record} name={name} day={day} earlier={record.deliveryId !== latest} /></li>)}
        </ul>
      )}
      {taken && <Reading what={readingBack} />}
      {handed}
      {form && (
        <form ref={settles} onSubmit={event => event.preventDefault()} className={`flex flex-col gap-2.5 rounded-lg border p-3.5 ${due ? "border-warning" : "border-line-strong"}`}>
          <h2 className="text-body font-semibold [overflow-wrap:anywhere]">{tryWords(plan, { forYou: due }, zone)}</h2>
          {no && <p className="font-semibold">哪里不对？</p>}
          <textarea ref={box} aria-label={no ? "哪里不对" : "用的时候看到了什么"} aria-invalid={!!missing} value={seen} rows={3} maxLength={4000} readOnly={locked || hold.holding}
            onChange={event => { setMissing(null); setTrouble(null); setTyped(event.target.value); }} placeholder={missing?.inBox ? missing.missing : no ? "" : "看到了什么"}
            className="select-text rounded-md border border-line-strong aria-invalid:border-warning bg-transparent px-2.5 py-2 outline-none focus-visible:shadow-[var(--focus-ring)]" />
          {missing && !missing.inBox && <p role="alert" className="text-label">{missing.missing}</p>}
          <span className="flex gap-2">
            <Why words={why}><button type="button" aria-disabled={!!why || undefined} disabled={!why && (locked || !!newer || hold.holding)} onClick={() => why || press("good")} className={`${action} ${dimmed} ${no ? "border border-line-strong hover:bg-selected" : "bg-brand text-on-brand"}`}>好用</button></Why>
            <Why words={why}><button type="button" aria-pressed={no} aria-disabled={!!why || undefined} disabled={!why && (locked || hold.holding)} onClick={() => why || askWrong()} className={`${action} ${dimmed} border ${no ? "border-destructive bg-selected" : "border-line-strong hover:bg-selected"}`}>不好用</button></Why>
            {no && <Why words={why}><button type="button" aria-disabled={!!why || undefined} disabled={!why && (locked || !!newer || hold.holding)} onClick={() => why || press("bad")} className={`${action} ${dimmed} ml-auto bg-brand text-on-brand`}>让它接着改</button></Why>}
            {(busy || hold.holding) && <Reading what={hold.holding ? "正在核对最新的" : "正在交"} className="self-center" />}
          </span>
          {hold.note && <p role="status" className="text-label">{hold.note}</p>}
          {!busy && kept && <Reading what={checking} />}
          {trouble && <NotDone className="text-label">{trouble}</NotDone>}
        </form>
      )}
    </div>
  );
}
