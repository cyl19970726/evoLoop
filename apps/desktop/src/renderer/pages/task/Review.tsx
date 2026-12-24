/**
 * 等你看: one place at a time. Each is marked seen or not right and kept on this computer; when the last is marked, what was made of them goes
 * out as one record. Something not right may be sent before the rest is looked at.
 */
import { Check, ChevronRight, FileText, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTaskCheck } from "../../data/hooks";
import { useSettles } from "../agent/settle";
import type { Said } from "./judge";
import type { Place } from "./model";

/** What became of a record: taken, not known yet, or turned down with the reason. */
export type Judged = { status: "applied" } | { status: "unconfirmed" } | { status: "refused"; why: string };

export function Review({ taskId, deliveryId, taskRevisionId, places, others, online, sent, onSend, onStory }: {
  taskId: string; deliveryId: string; taskRevisionId: string;
  places: Place[];
  /** What somebody else saw of this delivery, as they wrote it. */
  others: Array<{ id: string; who: string; words: string; good: boolean }>;
  online: boolean;
  /** Where a place said to be wrong has gone, in words; null while none has. */
  sent: string | null;
  onSend: (said: Said[]) => Promise<Judged>;
  onStory: () => void;
}) {
  const { marks, mark, clear } = useTaskCheck({ taskId, deliveryId, taskRevisionId });
  // Taken by the service and not yet in what is read.
  const [taken, setTaken] = useState<ReadonlyMap<number, string | null>>(new Map());
  const [editing, setEditing] = useState<number | null>(null), [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  const settles = useSettles();

  const shown = places.map(place => {
    const recorded = !!place.mine || taken.has(place.number), marked = marks?.[place.number];
    const state: "passed" | "failed" | null = place.mine ?? (taken.has(place.number) ? taken.get(place.number) === null ? "passed" : "failed"
      : marked?.seen ? "passed" : marked && marked.words.trim() && editing !== place.number ? "failed" : null);
    const words = place.said ?? taken.get(place.number) ?? (marked && !marked.seen ? marked.words : null);
    return { ...place, recorded, state, words: state === "failed" ? words : null };
  });
  const next = shown.find(place => !place.state)?.number ?? null, done = shown.filter(place => place.state).length;
  const waiting: Said[] = shown.filter(place => place.state && !place.recorded).map(place => ({ number: place.number, wrong: place.state === "failed" ? place.words : null }));
  const anyWrong = waiting.some(item => item.wrong !== null);

  const send = async (said: Said[]) => {
    if (busy || !online || !said.length) return;
    setBusy(true); setTrouble(null);
    const how = await onSend(said);
    setBusy(false);
    if (how.status === "applied") { setTaken(before => new Map([...before, ...said.map(item => [item.number, item.wrong] as const)])); clear(); }
    else setTrouble(how.status === "unconfirmed" ? "还没确认收到，正在核对。" : how.why);
  };
  /** The mark of one place; with the last one made, they go out. */
  const judge = (number: number, wrong: string | null) => {
    if (!marks || busy) return;
    mark(String(number), wrong === null ? { seen: true } : { seen: false, words: wrong });
    setEditing(null); setTrouble(null);
    if (shown.every(place => place.number === number || place.state)) void send([...waiting.filter(item => item.number !== number), { number, wrong }]);
  };
  const open = (number: number) => {
    if (!marks || busy) return;
    const marked = marks[number];
    if (!marked || marked.seen) mark(String(number), { seen: false, words: "" });
    setEditing(number); setTrouble(null);
  };
  const action = "flex h-[34px] items-center gap-2 rounded-md px-3.5 text-label font-semibold disabled:cursor-default disabled:opacity-50";
  return (
    <div className="flex min-h-full flex-col gap-3.5">
      <h2 className="flex items-baseline gap-2.5 text-heading">请你看 {places.length} 处{done > 0 && <span className="text-label font-normal text-muted-foreground">看完 {done} 处</span>}</h2>
      <ol ref={settles} className="flex flex-col gap-2.5">
        {shown.map(place => {
          const now = place.number === next, writing = editing === place.number;
          const marked = marks?.[place.number], words = marked && !marked.seen ? marked.words : "";
          const last = shown.every(other => other.number === place.number || other.state);
          return (
            <li key={place.number} aria-current={now ? "step" : undefined} className={`flex gap-3 rounded-lg border p-3.5 ${now ? "border-warning" : "border-border"} bg-card`}>
              <span className={`flex size-6 flex-none items-center justify-center rounded-full text-label font-semibold ${place.state === "passed" ? "bg-(--role-green) text-background" : place.state === "failed" ? "bg-destructive text-background" : now ? "bg-warning text-background" : "border border-line-strong text-muted-foreground"}`}>
                {place.state === "passed" ? <Check size={14} aria-label="看到了" /> : place.state === "failed" ? <X size={14} aria-label="不对" /> : place.number || 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <b className={`select-text whitespace-pre-wrap font-semibold ${place.state ? "text-text-secondary" : ""}`}>{place.how}</b>
                {place.expect && <span className="select-text text-text-secondary">{place.expect}</span>}
                {place.words && <p className="select-text text-destructive">你说：{place.words}</p>}
                {writing ? (
                  <form onSubmit={(event: FormEvent) => { event.preventDefault(); if (words.trim()) judge(place.number, words.trim()); }} className="flex items-center gap-2 pt-1.5">
                    <input autoFocus aria-label={`第 ${place.number || 1} 处哪里不对`} value={words} maxLength={400} onChange={event => mark(String(place.number), { seen: false, words: event.target.value })}
                      onKeyDown={event => { if (event.key === "Escape") { mark(String(place.number), null); setEditing(null); } }} placeholder="哪里不对"
                      className="h-[34px] min-w-0 flex-1 rounded-md border border-line-strong bg-transparent px-2.5 outline-none focus-visible:shadow-[var(--focus-ring)]" />
                    <button type="submit" disabled={!words.trim() || busy} className={`${action} flex-none bg-brand text-on-brand`}>{last ? "退回给它" : "记下"}</button>
                  </form>
                ) : now ? (
                  <span className="flex gap-2 pt-1.5">
                    <button type="button" disabled={!marks || busy} onClick={() => judge(place.number, null)} className={`${action} bg-brand text-on-brand`}><Check size={14} aria-hidden="true" />看到了</button>
                    <button type="button" disabled={!marks || busy} onClick={() => open(place.number)} className={`${action} border border-line-strong hover:bg-selected`}>不对</button>
                  </span>
                ) : null}
              </div>
              {place.state && !place.recorded && !busy && <button type="button" aria-label={`重看第 ${place.number || 1} 处`} onClick={() => { mark(String(place.number), null); setTrouble(null); }}
                className="h-7 flex-none self-start rounded-md px-2 text-label text-text-secondary hover:bg-selected hover:text-foreground">改</button>}
            </li>
          );
        })}
      </ol>
      {/* Not gone by itself: something wrong need not wait for the rest, and what could not be sent is sent from here. */}
      {waiting.length > 0 && !busy && (next === null || anyWrong) && (
        <button type="button" disabled={!online} onClick={() => void send(waiting)} className={`${action} self-start bg-brand text-on-brand`}>
          {!anyWrong ? "记下看过了" : next === null ? "退回给它" : "先退回给它"}
        </button>
      )}
      {busy && <p role="status" className="text-label text-text-secondary">正在记</p>}
      {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
      {!online && <p role="status" className="text-label text-text-secondary">离线，记在这台电脑上，接上以后再发</p>}
      {next === null && !waiting.length && <p role="status" className="font-semibold">{places.length} 处都看过了</p>}
      {sent && <p role="status" className="text-text-secondary">{sent}</p>}
      {others.length > 0 && (
        <section className="flex flex-col gap-2.5 border-t border-border pt-3.5">
          <h2 className="text-heading">别人已经试过</h2>
          <ul className="flex flex-col gap-2">
            {others.map(other => (
              <li key={other.id} className="flex items-start gap-2 text-text-secondary">
                {other.good ? <Check size={15} aria-hidden="true" className="mt-[3px] flex-none text-(--role-green)" /> : <X size={15} aria-label="没通过" className="mt-[3px] flex-none text-destructive" />}
                <span className="min-w-0 select-text"><b className="mr-2 font-semibold text-foreground">{other.who}</b>{other.words}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <button type="button" onClick={onStory} className="mt-auto flex w-full items-center gap-3 rounded-lg border border-border px-3.5 py-3 text-left hover:bg-selected">
        <FileText size={16} aria-hidden="true" className="flex-none text-text-secondary" /><span className="flex-1">为什么做、怎么做</span><ChevronRight size={14} aria-hidden="true" className="text-muted-foreground" />
      </button>
    </div>
  );
}
