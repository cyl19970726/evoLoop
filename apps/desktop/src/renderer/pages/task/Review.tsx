/**
 * 等你看: one place at a time. Each is marked seen or not right and kept on this computer; nothing goes to the service until the person
 * hands it in, once. The hand-in is there when every place was looked at; something not right may go back before that.
 */
import { Check, ChevronRight, FileText, LoaderCircle, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import type { TaskCheck } from "../../data/hooks";
import { useSettles } from "../agent/settle";
import { Reading, Spoken } from "../../shell/Reading";
import { NotDone } from "../../shell/NotDone";
import { Why } from "../../shell/Why";
import { handInOf, type Said } from "./judge";
import type { Place } from "./model";
import { checking, readingBack } from "./send";
import type { Current } from "../trust";
import { useWhenCurrent, type Situation } from "./held";
import { placeKey, useOnScreen } from "./Typed";

const atEnd = (input: HTMLInputElement | null) => input?.setSelectionRange(input.value.length, input.value.length);

export function Review({ newer, handed, situation, marksOf, check, places, others, online, current, waitingFor, busy, out, back, taken, trouble, onTouch, onSubmit, onStory }: {
  /** Why nothing can be handed in of what is being looked at: something newer is there. */ newer: string | null;
  /** The list of what was handed in, where it is of several. */ handed: ReactNode;
  check: TaskCheck;
  /** What the marks are of. */
  marksOf: { taskId: string; deliveryId: string; revisionId: string };
  places: Place[];
  /** What somebody else saw of this delivery, as they wrote it. */
  others: Array<{ id: string; who: string; words: string; good: boolean }>;
  online: boolean;
  situation: Situation;
  /** Whether what would be handed in goes by the service's latest. */
  current: Current;
  /** A hand-in the service took is still to be read back: there is no other until then. */
  back: boolean;
  /** What has to happen before it can be tried: until then nothing is marked. */
  waitingFor: string | null;
  /** A hand-in is being sent; or it went and there is no answer yet. */
  busy: boolean; out: boolean;
  /** Recorded by the service and not yet in what is read. */
  taken: ReadonlyMap<number, string | null> | null;
  trouble: string | null;
  /** The person changed a mark: what was said of the last hand-in is over. */
  onTouch: () => void;
  onSubmit: (said: Said[]) => void;
  onStory: () => void;
}) {
  const { marks, mark } = check;
  // The place whose box was just asked for: it takes the typing. Which boxes are open is in the marks, not here.
  const [asked, setAsked] = useState<number | null>(null);
  const settles = useSettles();
  const { looked, closed, said, unsaid } = handInOf(places, marks, taken);
  const next = closed || waitingFor ? null : looked.find(place => !place.state)?.number ?? null, done = looked.filter(place => place.state).length;
  const anyWrong = said.some(item => item.wrong !== null), all = done === looked.length;
  // Held over a reading: the marks pressed on are what goes, and they stay as they were meanwhile.
  const hold = useWhenCurrent<Said[]>(current, situation, onSubmit);
  const locked = !marks || busy || out || back || closed || !!waitingFor || hold.holding;
  // Not to be handed in for want of what is read: the button stays, dimmed, and says why to who rests on it.
  const why = !online ? "离线，点的先存在这台电脑上，接上以后再交" : current === "old" && !newer ? "没读到最新的任务，先不能交" : null;

  // A place that has been recorded shows what was recorded: words typed for it are not on screen.
  useOnScreen(closed ? [] : looked.filter(place => !place.recorded).map(place => placeKey(marksOf.taskId, marksOf.deliveryId, marksOf.revisionId, place.number)));

  const set = (number: number, value: Parameters<typeof mark>[1]) => { mark(String(number), value); onTouch(); };
  const open = (number: number) => {
    if (locked) return;
    const marked = marks![number];
    if (!marked || marked.seen) set(number, { seen: false, words: "" });
    setAsked(number);
  };
  const of = (number: number) => number || 1;

  const action = "flex h-[34px] items-center gap-2 rounded-md px-3.5 text-label font-semibold disabled:cursor-default disabled:opacity-50";
  return (
    <div className="flex min-h-full flex-col gap-3.5">
      <h2 className="flex items-baseline gap-2.5 text-body font-semibold">{waitingFor ? `等${waitingFor}后看` : "请你看"} {places.length || 1} 处
        {said.length > 0 && <span role="status" className="text-label font-normal text-text-secondary">看完 {done} 处，没交</span>}</h2>
      {handed}
      {/* The whole of it settles: what has just appeared or moved under the pointer takes no press. */}
      <div ref={settles} className="flex flex-col gap-3.5">
        <ol className="flex flex-col gap-2.5">
          {looked.map(place => {
            const now = place.number === next;
            const marked = marks?.[place.number], words = marked && !marked.seen ? marked.words : "";
            // A draft stands in its box until it is said or taken back, however the page was left; where nothing may be changed, it is still read.
            const writing = !!marked && !marked.seen && !marked.said && !place.recorded && !closed;
            return (
              <li key={place.number} aria-current={now ? "step" : undefined} className={`flex gap-3 rounded-lg border p-3.5 ${now ? "border-muted-foreground" : "border-border"} bg-card`}>
                <span className={`flex size-6 flex-none items-center justify-center rounded-full text-label font-semibold ${place.state === "passed" ? "bg-(--role-green) text-background" : place.state === "failed" ? "bg-destructive text-background" : now ? "bg-warning text-background" : "border border-line-strong text-muted-foreground"}`}>
                  {place.state === "passed" ? <Check size={14} aria-label="看到了" /> : place.state === "failed" ? <X size={14} aria-label="不对" /> : of(place.number)}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <b className={`select-text whitespace-pre-wrap font-semibold ${place.state ? "text-text-secondary" : ""}`}>{place.how}</b>
                  {place.expect && <span className="select-text text-text-secondary">{place.expect}</span>}
                  {place.said && <p className="select-text">你说：{place.said}</p>}
                  {writing ? (
                    <form onSubmit={(event: FormEvent) => { event.preventDefault(); if (!locked && words.trim()) { set(place.number, { seen: false, words, said: true }); setAsked(null); } }}
                      className="flex items-center gap-2 pt-1.5">
                      <input autoFocus={asked === place.number} aria-label={`第 ${of(place.number)} 处哪里不对`} value={words} maxLength={400} readOnly={locked}
                        onChange={event => set(place.number, { seen: false, words: event.target.value })}
                        // Typing goes on where the words end.
                        ref={asked === place.number ? atEnd : undefined}
                        // Esc while an input method is choosing closes its list, not the sentence.
                        onKeyDown={event => {
                          if (event.key !== "Escape" || event.nativeEvent.isComposing || locked) return;
                          // With words in it Esc only leaves the box; an empty one takes its place back with it.
                          if (words.trim()) { event.preventDefault(); event.currentTarget.blur(); return; }
                          set(place.number, null); setAsked(null);
                        }} placeholder="哪里不对"
                        className="h-[34px] min-w-0 flex-1 rounded-md border border-line-strong bg-transparent px-2.5 outline-none focus-visible:shadow-[var(--focus-ring)]" />
                      {/* With nothing written there is nothing to lose: it may still turn out to be there. */}
                      {!words.trim() && <button type="button" disabled={locked} onClick={() => { set(place.number, { seen: true }); setAsked(null); }} className={`${action} flex-none border border-line-strong hover:bg-selected`}>看到了</button>}
                      <button type="submit" disabled={locked || !words.trim()} className={`${action} flex-none bg-brand text-on-brand`}>这处不对</button>
                    </form>
                  ) : now ? (
                    <span className="flex gap-2 pt-1.5">
                      <button type="button" disabled={locked} onClick={() => set(place.number, { seen: true })} className={`${action} bg-brand text-on-brand`}><Check size={14} aria-hidden="true" />看到了</button>
                      <button type="button" disabled={locked} onClick={() => open(place.number)} className={`${action} border border-line-strong hover:bg-selected`}>不对</button>
                    </span>
                  ) : null}
                </div>
                {/* What was said comes back into its box; a place only seen goes back to not looked at. */}
                {place.state && !place.recorded && !locked && <button type="button" aria-label={`重看第 ${of(place.number)} 处`}
                  onClick={() => { set(place.number, place.state === "failed" ? { seen: false, words } : null); setAsked(place.state === "failed" ? place.number : null); }}
                  className="h-7 flex-none self-start rounded-md px-2 text-label text-text-secondary hover:bg-selected hover:text-foreground">改</button>}
              </li>
            );
          })}
        </ol>
        {said.length > 0 && !closed && !waitingFor && !back && (all || anyWrong) && (
          <div className="flex flex-wrap items-center gap-3">
            <Why words={why}><button type="button" aria-disabled={!!why || undefined} disabled={!why && (locked || !!newer || unsaid.length > 0)} onClick={() => why || hold.press(said)} className={`${action} bg-brand text-on-brand ${why ? "cursor-default opacity-50" : ""}`}>
              {(busy || hold.holding) && <LoaderCircle size={13} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
              {!all ? "先退回这几处" : anyWrong ? "退回，让它改" : "看完了，没问题"}
            </button></Why>
            {unsaid.length > 0 && <span className="text-label">{`第 ${unsaid.map(of).join("、")} 处写了话，先点“这处不对”`}</span>}
          </div>
        )}
      </div>
      {(busy || hold.holding) && <Spoken what={hold.holding ? "正在核对最新的" : "正在交"} />}
      {!busy && out && <Reading what={checking} />}
      {trouble && <NotDone className="text-label">{trouble}</NotDone>}
      {taken && back && <Reading what={readingBack} />}
      {hold.note && !closed && <p role="status" className="text-label">{hold.note}</p>}
      {closed && !said.length && (looked.some(place => place.recorded && place.state === "failed")
        ? <p role="status" className="flex items-center gap-1.5 font-semibold"><X size={15} aria-hidden="true" className="text-destructive" />退回了</p>
        : <p role="status" className="font-semibold">通过了</p>)}
      {others.length > 0 && (
        <section className="flex flex-col gap-2.5 border-t border-border pt-3.5">
          <h2 className="text-body font-semibold">别人已经试过</h2>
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
