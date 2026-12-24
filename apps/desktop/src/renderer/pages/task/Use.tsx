/** 做完了: did real use go well. Whoever was agreed to use it says what they saw here. */
import { Check, X } from "lucide-react";
import { useState } from "react";
import type { LiveUseRecord } from "@evoloop/contracts";
import { useSettles } from "../agent/settle";
import type { Judged } from "./Review";
import { checking, notReceived, useKeptOperation, useWaiting } from "./useWaiting";

export function Use({ taskId, me, records, asked, where, online, name, day, onUse }: {
  taskId: string; me: string;
  records: readonly LiveUseRecord[];
  /** The person here is to use it and has not said it went well. */
  asked: boolean; where: string; online: boolean;
  name: (id: string) => string; day: (at: string) => string;
  onUse: (result: "good" | "bad", seen: string) => Promise<Judged>;
}) {
  const [out, keep] = useKeptOperation(`use:${taskId}`);
  const [seen, setSeen] = useState(out?.said[1] ?? ""), [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null), [said, setSaid] = useState(false);
  const settles = useSettles();
  const locked = busy || !!out;
  useWaiting(out?.operationId ?? null, !!out && records.some(record => record.actorId === me && record.result === out.said[0] && record.seen === out.said[1]), {
    done: () => { keep(null); setSaid(true); },
    refused: why => { keep(null); setTrouble(why); },
    lost: () => { keep(null); setTrouble(notReceived); },
  }, taskId);
  const tell = async (result: "good" | "bad") => {
    if (locked || !seen.trim() || !online) return;
    setBusy(true); setTrouble(null);
    const how = await onUse(result, seen.trim());
    setBusy(false);
    if (how.status === "applied") setSaid(true);
    else if (how.status === "unconfirmed") keep({ operationId: how.operationId, said: [result, seen.trim()] });
    else setTrouble(how.why);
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
          <textarea aria-label="用的时候看到了什么" value={seen} rows={3} maxLength={4000} readOnly={locked} onChange={event => setSeen(event.target.value)} placeholder="看到了什么"
            className="select-text rounded-md border border-line-strong bg-transparent px-2.5 py-2 outline-none focus-visible:shadow-[var(--focus-ring)]" />
          <span className="flex gap-2">
            <button type="button" disabled={!seen.trim() || locked || !online} onClick={() => void tell("good")} className={`${action} bg-brand text-on-brand`}>好用</button>
            <button type="button" disabled={!seen.trim() || locked || !online} onClick={() => void tell("bad")} className={`${action} border border-line-strong hover:bg-selected`}>不好用</button>
          </span>
          {out && <p role="status" className="text-label text-text-secondary">{checking}</p>}
          {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
        </form>
      )}
      {said && <p role="status" className="font-semibold">好了</p>}
    </div>
  );
}
