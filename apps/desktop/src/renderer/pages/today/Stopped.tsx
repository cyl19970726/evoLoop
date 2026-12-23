/** A stopped agent on 今天: the person can set it going right here, or is told why it stands. */
import { useEffect, useRef } from "react";
import { AlertTriangle } from "lucide-react";
import type { ChatTarget } from "../../../shared/bridge";
import { useChat } from "../../data/hooks";
import { ReleaseInCard, useHold, type Released } from "../agent/Release";
import { useSettles } from "../agent/settle";
import type { Slots } from "./slots";
import { rowBuilder, stoppedWords } from "../agent/rows";
import { outdated } from "../agent/stop";
import { lastStop, stoppedWork, waitingWords } from "../agent/stoppedWork";
import { inPlainWords } from "../agent/words";
import type { Stop } from "./useStops";

const name = "rounded-sm font-semibold hover:underline";

/** The same button as in its chat, with the same go on after it: the chat is read to know what there is to take up again. */
export function StopCard({ stop, chat: target, slots, onOpenAgent }: { stop: Stop; chat: ChatTarget; slots: Slots; onOpenAgent: (memberId: string) => void }) {
  const chat = useChat(target), view = chat.data;
  const build = useRef(rowBuilder());
  const rows = view ? build.current(view.segments, { open: new Set(), details: new Map() }, [], false, view.older !== "end") : [];
  const failed = lastStop(rows);
  const hold = useHold(target, stop.sessionId, true, stoppedWork(rows, failed, view?.older !== "end"), waitingWords(rows, view?.outgoing ?? []));
  // What the card of the stopped Turn is headed with in its chat.
  const cause = failed ? stoppedWords(failed.turn).title : stop.cause ?? (view || chat.freshness === "failed" ? "没读到原因" : null);
  // Pressed before the chat is read, nothing would be said to go on with.
  const unread = !view && chat.freshness !== "failed";
  const settles = useSettles(), released = hold?.state === "released";
  const press = (ended: Promise<Released>) => {
    slots.press(stop.id, `${stop.member.name}接着做了`, { question: stop.member.name, answer: "接着做了" });
    void ended.then(how => { if (how === "applied") slots.done(stop.id); else if (how !== "unconfirmed") slots.failed(stop.id, false); });
  };
  // Seen to be released by another road: an answer that came late, or somebody else.
  useEffect(() => { if (released) slots.done(stop.id); }, [released, slots, stop.id]);
  return (
    <section ref={settles} aria-label={`${stop.member.name}停住了`} className="appear flex flex-col gap-3 rounded-lg border border-line-strong p-3.5">
      <h3 className="flex items-center gap-2.5 font-semibold">
        <AlertTriangle size={14} aria-hidden="true" className="flex-none text-warning" />
        <span><button type="button" className={name} onClick={() => onOpenAgent(stop.member.id)}>{stop.member.name}</button> 停住了{cause && `：${cause}`}</span>
      </h3>
      {hold && <>
        {hold.state !== "released" && hold.why && <p className="select-text">{hold.why}</p>}
        <ReleaseInCard hold={unread ? { ...hold, releasing: true } : hold} onPress={press} />
      </>}
    </section>
  );
}

/** Why it stands, for one the person here cannot set going. */
const standing = ({ state, why, cause }: Stop): string => state === null ? "没读到原因"
  : state === "outdated" ? outdated
  : state === "unpermitted" ? `${cause ? `${cause}。` : ""}要统筹来点“让它接着做”。`
  : why ? inPlainWords(why) : cause ?? "没读到原因";

export function StoppedList({ stops, onOpenAgent }: { stops: Stop[]; onOpenAgent: (memberId: string) => void }) {
  return (
    <ul aria-label="停住的" className="overflow-hidden rounded-lg border border-border bg-card">
      {stops.map(stop => (
        <li key={stop.member.id} className="flex min-h-[45px] items-center gap-3 border-t border-border px-3.5 py-2 first:border-t-0">
          <span aria-hidden="true" className="size-[7px] flex-none rounded-full bg-destructive" />
          <button type="button" className={`${name} flex-none`} onClick={() => onOpenAgent(stop.member.id)}>{stop.member.name}</button>
          <span className="min-w-0 flex-1 select-text text-label text-text-secondary">{standing(stop)}</span>
        </li>
      ))}
    </ul>
  );
}
