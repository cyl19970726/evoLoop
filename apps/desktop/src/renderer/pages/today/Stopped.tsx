/** A stopped agent on 今天: the person can set it going right here, or is told why it stands; one that goes in circles can be stopped here. */
import { useEffect, useRef } from "react";
import type { ChatTarget, ChatView, Snapshot } from "../../../shared/bridge";
import type { TeamMember } from "../../../shared/team";
import { useChat, useResource, useResourceIf } from "../../data/hooks";
import { maybeStuck } from "../../shell/state";
import { ReleaseInCard, useHold, type Released } from "../agent/Release";
import { useSettles } from "../agent/settle";
import type { Slots } from "./slots";
import { brokeOn, rowBuilder, stoppedWords } from "../agent/rows";
import { outdated } from "../agent/stop";
import { lastStop, stoppedWork, waitingWords } from "../agent/stoppedWork";
import { Memory } from "../agent/Troubles";
import { useStop } from "../agent/useStop";
import type { Stop } from "./useStops";

const name = "rounded-sm font-semibold hover:underline";
const unread = "没读到原因";

/** The same button as in its chat, with the same go on after it: the chat is read to know what there is to take up again. */
export function useSetGoing(stop: Pick<Stop, "sessionId" | "cause">, target: ChatTarget) {
  const chat = useChat(target), view = chat.data;
  const build = useRef(rowBuilder());
  const rows = view ? build.current(view.segments, { open: new Set(), details: new Map() }, [], false, view.older !== "end") : [];
  const failed = lastStop(rows);
  const hold = useHold(target, stop.sessionId, true, stoppedWork(rows, failed, view?.older !== "end"), waitingWords(rows, view?.outgoing ?? []));
  // What the card of the stopped Turn is headed with in its chat.
  const asked = !!useResourceIf("recovery", stop.sessionId).data?.halted;
  const cause = failed ? stoppedWords(failed.turn, false, asked).title : stop.cause ?? (view || chat.freshness === "failed" ? "没读到原因" : null);
  // Pressed before the chat is read, nothing would be said to go on with.
  const unread = !view && chat.freshness !== "failed";
  return { cause, hold: hold && unread ? { ...hold, releasing: true } : hold };
}

export function StopCard({ stop, chat, slots, onOpenAgent }: { stop: Stop; chat: ChatTarget; slots: Slots; onOpenAgent: (memberId: string) => void }) {
  const { cause, hold } = useSetGoing(stop, chat);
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
        <span aria-hidden="true" className="size-[7px] flex-none rounded-full bg-destructive" />
        <span><button type="button" className={name} onClick={() => onOpenAgent(stop.member.id)}>{stop.member.name}</button> 停住了{cause && `：${cause}`}</span>
      </h3>
      {hold && <>
        {hold.state !== "released" && hold.why && <p className="select-text">{hold.why}</p>}
        <ReleaseInCard hold={hold} onPress={press} />
      </>}
    </section>
  );
}

/** Why it stands, for one the person here cannot set going. */
export const standing = ({ state, why, cause }: Pick<Stop, "state" | "why" | "cause">): string => state === null ? cause ?? unread
  : state === "outdated" ? outdated
  : state === "unpermitted" ? `${cause ? `${cause}。` : ""}要统筹来点“接着做”。`
  : why ?? cause ?? unread;

/**
 * What the head of its chat says, as read there. `before`: what a current reading said while this stop has been on screen, kept while the chat is
 * read again or the link is down; a copy saved before that is not taken, it may be of an earlier stop. No words: it is still first being read.
 */
export function chatReason({ data, freshness }: Pick<Snapshot<ChatView>, "data" | "freshness">, before: string | undefined): { kept: string | undefined; words: string | null } {
  const kept = data && freshness === "current" ? brokeOn(data.segments) ?? unread : before;
  return { kept, words: freshness === "failed" ? unread : kept ?? (freshness === "checking" ? null : unread) };
}

/** The service's record says nothing of why. */
function ChatWhy({ chat }: { chat: ChatTarget }) {
  const kept = useRef<string | undefined>(undefined);
  const told = chatReason(useChat(chat), kept.current);
  kept.current = told.kept;
  return <>{told.words}</>;
}

/** Works and gets nowhere: `since`, `words` and `percent` are the service's (canvas board 92). */
export interface Stuck { member: TeamMember; since: string; words: string; percent: number | undefined }

const small = "flex h-[30px] flex-none items-center rounded-md border border-line-strong px-3 text-label transition-colors duration-150 hover:bg-selected disabled:cursor-default disabled:opacity-60";

/** Stops what it is at now, a Task's run or a Turn: its chat is not read here. Stopping needs the same two rights as there. */
function StuckRow({ stuck: { member, since, words, percent }, onOpenAgent }: { stuck: Stuck; onOpenAgent: (memberId: string) => void }) {
  const { stop } = useStop(member.sessionId, true, { since });
  const mayDecide = useResource("me").data?.mayRelease === true, refused = useResourceIf("recovery", member.sessionId).data?.mayInterrupt === false;
  const note = stop.trouble ?? (stop.phase === "slow" ? "还没停下来" : null);
  return (
    <li className="flex min-h-[49px] flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-3.5 py-2 first:border-t-0">
      <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${maybeStuck.dot}`} />
      <button type="button" className={`${name} flex-none`} onClick={() => onOpenAgent(member.id)}>{member.name}</button>
      <div className="min-w-0 flex-[1_1_240px] text-label text-text-secondary">
        <p className="select-text text-pretty">{words}</p>
        {note && <p role="alert" className="flex items-center gap-1.5 text-foreground"><span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${stop.trouble ? "bg-destructive" : "bg-muted-foreground"}`} />{note}</p>}
      </div>
      {percent !== undefined && <Memory percent={percent} />}
      <button type="button" className={small} onClick={() => onOpenAgent(member.id)}>去看</button>
      {mayDecide && !refused && <button type="button" className={small} disabled={stop.phase === "stopping"} onClick={stop.press}>{stop.phase === "stopping" ? "正在停" : "停下这一轮"}</button>}
    </li>
  );
}

export function StoppedList({ stuck, stops, onOpenAgent }: { stuck: Stuck[]; stops: Stop[]; onOpenAgent: (memberId: string) => void }) {
  return (
    <ul aria-label="停住的" className="overflow-hidden rounded-lg border border-border bg-card">
      {stuck.map(one => <StuckRow key={`${one.member.id}:${one.member.sessionId}`} stuck={one} onOpenAgent={onOpenAgent} />)}
      {stops.map(stop => (
        <li key={stop.member.id} className="flex min-h-[45px] items-center gap-3 border-t border-border px-3.5 py-2 first:border-t-0">
          <span aria-hidden="true" className="size-[7px] flex-none rounded-full bg-destructive" />
          <button type="button" className={`${name} flex-none`} onClick={() => onOpenAgent(stop.member.id)}>{stop.member.name}</button>
          <span className="min-w-0 flex-1 select-text text-label text-text-secondary">
            {standing(stop) === unread && stop.member.chat ? <ChatWhy key={stop.id} chat={stop.member.chat} /> : standing(stop)}
          </span>
        </li>
      ))}
    </ul>
  );
}
