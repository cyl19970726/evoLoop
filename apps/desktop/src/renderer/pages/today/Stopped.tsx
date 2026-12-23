/** A stopped agent on 今天: the person can set it going right here, or is told why it stands. */
import { useRef } from "react";
import { AlertTriangle } from "lucide-react";
import type { ChatTarget } from "../../../shared/bridge";
import { useChat } from "../../data/hooks";
import { ReleaseInCard, useHold } from "../agent/Release";
import { rowBuilder } from "../agent/rows";
import { outdated } from "../agent/stop";
import { lastStop, stoppedWork, waitingWords } from "../agent/stoppedWork";
import { inPlainWords } from "../agent/words";
import type { Stop } from "./useStops";

const name = "rounded-sm font-semibold hover:underline";

/** The same button as in its chat, with the same go on after it: the chat is read to know what there is to take up again. */
export function StopCard({ stop, chat: target, onOpenAgent }: { stop: Stop; chat: ChatTarget; onOpenAgent: (memberId: string) => void }) {
  const chat = useChat(target), view = chat.data;
  const build = useRef(rowBuilder());
  const rows = view ? build.current(view.segments, { open: new Set(), details: new Map() }, [], false, view.older !== "end") : [];
  const hold = useHold(target, stop.sessionId, true, stoppedWork(rows, lastStop(rows), view?.older !== "end"), waitingWords(rows, view?.outgoing ?? []));
  // Pressed before the chat is read, nothing would be said to go on with.
  const unread = !view && chat.freshness !== "failed";
  return (
    <section aria-label={`${stop.member.name}停住了`} className="appear flex flex-col gap-3 rounded-lg border border-line-strong p-3.5">
      <h3 className="flex items-center gap-2.5 font-semibold">
        <AlertTriangle size={14} aria-hidden="true" className="flex-none text-warning" />
        <span><button type="button" className={name} onClick={() => onOpenAgent(stop.member.id)}>{stop.member.name}</button> 停住了</span>
      </h3>
      {hold && <>
        {hold.state !== "released" && <p className="select-text">{hold.why ?? "它停住了。"}</p>}
        <ReleaseInCard hold={unread ? { ...hold, releasing: true } : hold} />
      </>}
    </section>
  );
}

/** Why it stands, for one the person here cannot set going. */
const standing = ({ state, why }: Stop): string => state === null ? "停住的原因没读到"
  : state === "outdated" ? outdated
  : state === "unpermitted" ? "要统筹来点“让它接着做”。"
  : why ? inPlainWords(why) : "它停住了。";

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
