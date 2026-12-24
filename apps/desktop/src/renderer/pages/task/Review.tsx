/**
 * 等你看: one place at a time. Each is marked seen or not right and kept on this computer; nothing goes to the service until the person
 * hands it in, once. The hand-in is there when every place was looked at; something not right may go back before that.
 */
import { Check, ChevronRight, FileText, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { sentPlace } from "../../../shared/task-check";
import type { TaskCheck } from "../../data/hooks";
import { useSettles } from "../agent/settle";
import type { Said } from "./judge";
import type { Place } from "./model";
import { checking, notReceived, useWaiting } from "./useWaiting";

/** What became of a record: taken, not known yet (the client is asking by its ID), or turned down with the reason. */
export type Judged = { status: "applied" } | { status: "unconfirmed"; operationId: string } | { status: "refused"; why: string };
/** What a hand-in says, to be known again when it shows up in the Task. */
export interface Handed { result: string; reason: string }

/** What went out and has no answer yet, as kept with the marks: still there after a restart. */
function readSent(words: string): { operationId: string; handed: Handed } | null {
  try {
    const [operationId, result, reason] = JSON.parse(words) as string[];
    return operationId && result && reason !== undefined ? { operationId, handed: { result, reason } } : null;
  } catch { return null; }
}

export function Review({ taskId, check, places, others, online, sent, arrived, onSubmit, onAccepted, onStory }: {
  taskId: string;
  check: TaskCheck;
  places: Place[];
  /** What somebody else saw of this delivery, as they wrote it. */
  others: Array<{ id: string; who: string; words: string; good: boolean }>;
  online: boolean;
  /** Where what was said to be wrong has gone, in words; null while it has not. */
  sent: string | null;
  /** Whether the Task already shows this record. */
  arrived: (handed: Handed) => boolean;
  onSubmit: (said: Said[]) => Promise<{ how: Judged; handed: Handed }>;
  onAccepted: (handed: Handed) => void;
  onStory: () => void;
}) {
  const { marks, mark, clear } = check;
  // Taken by the service and not yet in what is read.
  const [taken, setTaken] = useState<ReadonlyMap<number, string | null> | null>(null);
  const [editing, setEditing] = useState<number | null>(null), [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  const settles = useSettles();
  const held = marks?.[sentPlace], out = held && !held.seen ? readSent(held.words) : null;

  const shown = places.map(place => {
    const recorded = !!place.mine || !!taken?.has(place.number), marked = marks?.[place.number];
    const state: "passed" | "failed" | null = place.mine ?? (taken?.has(place.number) ? taken.get(place.number) === null ? "passed" : "failed"
      : marked?.seen ? "passed" : marked && marked.words.trim() && editing !== place.number ? "failed" : null);
    const words = place.said ?? taken?.get(place.number) ?? (marked && !marked.seen ? marked.words : null);
    return { ...place, recorded, state, words: state === "failed" ? words : null };
  });
  // Sent back once, the delivery is the author's again: there is nothing more to say of it.
  const closed = shown.some(place => place.recorded && place.state === "failed") || shown.every(place => place.recorded);
  const next = closed ? null : shown.find(place => !place.state)?.number ?? null, done = shown.filter(place => place.state).length;
  const waiting: Said[] = shown.filter(place => place.state && !place.recorded).map(place => ({ number: place.number, wrong: place.state === "failed" ? place.words : null }));
  const anyWrong = waiting.some(item => item.wrong !== null), all = done === shown.length;
  const locked = !marks || busy || !!out || closed;

  const accept = (said: readonly Said[], handed: Handed) => {
    setTaken(new Map(said.map(item => [item.number, item.wrong] as const)));
    setTrouble(null);
    clear();
    onAccepted(handed);
  };
  useWaiting(out?.operationId ?? null, !!out && arrived(out.handed), {
    done: () => accept(waiting, out!.handed),
    refused: why => { mark(sentPlace, null); setTrouble(why); },
    lost: () => { mark(sentPlace, null); setTrouble(notReceived); },
  }, taskId);

  const submit = async () => {
    if (locked || !online || !waiting.length) return;
    setBusy(true); setTrouble(null);
    const said = waiting, { how, handed } = await onSubmit(said);
    setBusy(false);
    if (how.status === "applied") accept(said, handed);
    else if (how.status === "unconfirmed") mark(sentPlace, { seen: false, words: JSON.stringify([how.operationId, handed.result, handed.reason]) });
    else setTrouble(how.why);
  };
  const open = (number: number) => {
    if (locked) return;
    const marked = marks[number];
    if (!marked || marked.seen) mark(String(number), { seen: false, words: "" });
    setEditing(number); setTrouble(null);
  };
  const of = (number: number) => number || 1;
  const action = "flex h-[34px] items-center gap-2 rounded-md px-3.5 text-label font-semibold disabled:cursor-default disabled:opacity-50";
  return (
    <div className="flex min-h-full flex-col gap-3.5">
      <h2 className="flex items-baseline gap-2.5 text-heading">请你看 {places.length || 1} 处
        {waiting.length > 0 && <span role="status" className="text-label font-normal text-text-secondary">看过 {done} / {shown.length}，还没交</span>}</h2>
      {/* The whole of it settles: what has just appeared or moved under the pointer takes no press. */}
      <div ref={settles} className="flex flex-col gap-3.5">
        <ol className="flex flex-col gap-2.5">
          {shown.map(place => {
            const now = place.number === next, writing = editing === place.number && !locked;
            const marked = marks?.[place.number], words = marked && !marked.seen ? marked.words : "";
            return (
              <li key={place.number} aria-current={now ? "step" : undefined} className={`flex gap-3 rounded-lg border p-3.5 ${now ? "border-warning" : "border-border"} bg-card`}>
                <span className={`flex size-6 flex-none items-center justify-center rounded-full text-label font-semibold ${place.state === "passed" ? "bg-(--role-green) text-background" : place.state === "failed" ? "bg-destructive text-background" : now ? "bg-warning text-background" : "border border-line-strong text-muted-foreground"}`}>
                  {place.state === "passed" ? <Check size={14} aria-label="看到了" /> : place.state === "failed" ? <X size={14} aria-label="不对" /> : of(place.number)}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <b className={`select-text whitespace-pre-wrap font-semibold ${place.state ? "text-text-secondary" : ""}`}>{place.how}</b>
                  {place.expect && <span className="select-text text-text-secondary">{place.expect}</span>}
                  {place.words && <p className="select-text text-destructive">你说：{place.words}</p>}
                  {writing ? (
                    <form onSubmit={(event: FormEvent) => { event.preventDefault(); if (words.trim()) setEditing(null); }} className="flex items-center gap-2 pt-1.5">
                      <input autoFocus aria-label={`第 ${of(place.number)} 处哪里不对`} value={words} maxLength={400} onChange={event => mark(String(place.number), { seen: false, words: event.target.value })}
                        onKeyDown={event => { if (event.key === "Escape") { mark(String(place.number), null); setEditing(null); } }} placeholder="哪里不对"
                        className="h-[34px] min-w-0 flex-1 rounded-md border border-line-strong bg-transparent px-2.5 outline-none focus-visible:shadow-[var(--focus-ring)]" />
                      <button type="submit" disabled={!words.trim()} className={`${action} flex-none bg-brand text-on-brand`}>这处不对</button>
                    </form>
                  ) : now ? (
                    <span className="flex gap-2 pt-1.5">
                      <button type="button" disabled={locked} onClick={() => { mark(String(place.number), { seen: true }); setEditing(null); setTrouble(null); }} className={`${action} bg-brand text-on-brand`}><Check size={14} aria-hidden="true" />看到了</button>
                      <button type="button" disabled={locked} onClick={() => open(place.number)} className={`${action} border border-line-strong hover:bg-selected`}>不对</button>
                    </span>
                  ) : null}
                </div>
                {place.state && !place.recorded && !locked && <button type="button" aria-label={`重看第 ${of(place.number)} 处`} onClick={() => { mark(String(place.number), null); setTrouble(null); }}
                  className="h-7 flex-none self-start rounded-md px-2 text-label text-text-secondary hover:bg-selected hover:text-foreground">改</button>}
              </li>
            );
          })}
        </ol>
        {waiting.length > 0 && !closed && (all || anyWrong) && (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={locked || !online} onClick={() => void submit()} className={`${action} bg-brand text-on-brand`}>
              {!all ? "先退回这几处" : anyWrong ? "退回，让它改" : "看完了，没问题"}
            </button>
            <span className="text-label">{shown.map(place => `第 ${of(place.number)} 处${place.state === "passed" ? "看到了" : place.state === "failed" ? "不对" : "没看"}`).join("，")}</span>
          </div>
        )}
      </div>
      {busy && <p role="status" className="text-label text-text-secondary">正在交</p>}
      {out && <p role="status" className="text-label text-text-secondary">{checking}</p>}
      {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
      {!online && !closed && <p role="status" className="text-label text-text-secondary">离线，点的先存在这台电脑上，接上以后再交</p>}
      {(taken || closed) && !waiting.length && <p role="status" className="font-semibold">好了</p>}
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
