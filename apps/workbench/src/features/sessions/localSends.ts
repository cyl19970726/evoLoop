// What the reader just sent, shown at once (canvas ChatFlow 3 and ChatSend 1/3/4/7, list items 5, 6, 36, 39, 44, 45): the bubble appears when Enter is
// pressed, under it the way it goes — 发送中, 送到了, 它已读到, 它开始做了 — and one that was refused stays in the conversation, red, with its reason and
// a way to send it again. When the service's own record of the message shows up in the timeline, this local copy gives way to it. Pure functions
// and one small hook; the composer writes into it, the timeline draws it.
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { SendFailure, SendWay } from "./sendFailure";
import type { Upload } from "./useUploads";

export type SendState =
  /** A message sent while an operation of unknown outcome blocks the project: it goes out as soon as that is settled. */
  | "waiting"
  | "sending"
  | "delivered"
  /** No answer came: the page is checking the record itself. */
  | "unknown"
  | "failed";

export interface LocalSend {
  /** This copy's own key. */
  id: string;
  /** What the bubble shows (the person's words, without the skill line the runtime reads). */
  text: string;
  /** What was in the box (without long pastes), to tell the saved draft apart when the message is delivered. */
  typed?: string;
  /** What is sent: the text with the chosen skill named on its first line. */
  content: string;
  way: SendWay;
  state: SendState;
  /** When Enter was pressed (ms since the epoch). */
  at: number;
  /** The saved message's id once the service has it. */
  messageId?: string;
  failure?: SendFailure;
  /** A 插话 the runtime refused (the round had changed) that the service saved as one queued message: why, in words. */
  converted?: string;
  /** The operation whose result is unknown, for the page's own check. */
  operationId?: string;
  /** The check found no record of that operation (it did not arrive, as far as the service can tell). */
  notFound?: boolean;
  /** The skill, @ names and Task link the message was written with, so 改一改 puts all of them back. */
  skill?: { id: string; name: string; slug: string } | null;
  picked?: Array<{ id: string; name: string }>;
  taskAttached?: boolean;
  /** Pictures and files sent with it (attachment ids), and what the bubble shows of them; 改一改 puts them back above the box. */
  attachmentIds?: string[];
  uploads?: Upload[];
}

/** A delivered local copy older than this that never matched a record in the timeline stops being drawn (the timeline has the message, or never will). */
export const settledAfterMs = 90_000;

const sameText = (a: string, b: string) => a.trim() === b.trim();

/**
 * The local sends still to draw: those the timeline does not show yet. A send is shown by the timeline once an input of the reader's own carries its
 * message id, or — for an input that went straight into the runtime and has no saved message — the same words from the reader after it was sent.
 */
export function visibleSends(sends: readonly LocalSend[], entries: readonly WorkspaceEntry[], pending: readonly WorkspaceEntry[], me: string, now = Date.now()): LocalSend[] {
  const inputs = [...entries, ...pending].filter((entry): entry is Extract<WorkspaceEntry, { kind: "message" }> =>
    entry.kind === "message" && entry.role === "input" && entry.author.kind === "actor" && entry.author.id === me);
  return sends.filter(send => {
    if (send.state === "failed" || send.state === "unknown" || send.state === "waiting" || send.state === "sending") return true;
    if (send.messageId && inputs.some(entry => entry.origin?.kind === "message" && entry.origin.id === send.messageId)) return false;
    const after = inputs.some(entry => sameText(entry.body, send.content) && (!entry.occurredAt || Date.parse(entry.occurredAt) >= send.at - 5000));
    if (after) return false;
    return now - send.at < settledAfterMs;
  });
}

/** What stands under the bubble while it is still a local copy: where it is on its way, in two or three words. */
export function sendStateText(send: Pick<LocalSend, "state" | "way" | "failure" | "notFound" | "converted">): string {
  switch (send.state) {
    case "waiting": return "等上一条确认后发出";
    case "sending": return "发送中…";
    case "delivered": return send.converted ? `没有插进这一轮，已转成排队：${send.converted}` : send.way === "steer" ? "已插进这一轮" : send.way === "start" ? "已送到，开始新的一轮" : "已送达 · 排在这一轮之后";
    case "unknown": return send.notFound ? "没查到这条的记录" : "正在确认有没有收到…";
    case "failed": return `没发出去：${send.failure?.reason ?? "这次没有发出去"}`;
  }
}

/** The receipt line under a message of the reader's own that the timeline shows, from the record's state: what it has reached. */
export type Reached = "delivered" | "read" | "working" | "replied" | "no-reply" | "failed" | "cancelled" | "interjected";
/**
 * How far a saved message got. The service's `outcome` (once the message ended) is the answer when present: it alone tells a reply from a round
 * that said nothing, and a queued message said into the running round (interjected) from one that was withdrawn (cancelled).
 */
export function reachedOf(entry: Pick<Extract<WorkspaceEntry, { kind: "message" }>, "state"> & { outcome?: Extract<WorkspaceEntry, { kind: "message" }>["outcome"] },
  facts: { readReceipt: boolean; replied: boolean | null; turnRunning: boolean; /** Whether the round it was said into answered after it (interjected only). */ answeredAfter?: boolean } | null): Reached {
  switch (entry.outcome) {
    case "replied": return "replied";
    case "completed_without_reply": return "no-reply";
    case "failed": return "failed";
    case "cancelled": return "cancelled";
    // Said into a running round: once that round is over, whether it answered after the message tells 已回复 from 做完了，没有回话.
    case "interjected": return facts?.turnRunning ? "interjected" : facts?.answeredAfter === false ? "no-reply" : "replied";
    default: break;
  }
  if (entry.state === "failed" || entry.state === "interrupted") return "failed";
  if (entry.state === "running") return "working";
  if (entry.state === "completed") return facts?.replied === false ? "no-reply" : "replied";
  return facts?.readReceipt ? "read" : "delivered";
}
export const reachedText: Record<Reached, string> = {
  delivered: "已送达", read: "它已读到", working: "它开始做了", replied: "已回复", "no-reply": "做完了，没有回话", failed: "这一轮没做成",
  cancelled: "撤回了，没有交给它", interjected: "插进了正在做的这一轮",
};

/** How many messages arrived after the entry the reader last saw at the live end (item 11); none when that entry is no longer in the list. */
export function newSince(items: ReadonlyArray<Pick<WorkspaceEntry, "id" | "kind">>, seen: string | null): number {
  const at = seen === null ? -1 : items.findIndex(entry => entry.id === seen);
  return at < 0 ? 0 : items.slice(at + 1).filter(entry => entry.kind === "message").length;
}

let counter = 0;
export const sendKey = () => `send:${Date.now().toString(36)}:${++counter}`;

/** The reader's unsent copies for one agent; they live as long as the page is on that agent. */
export function useLocalSends(scope: string) {
  const [sends, setSends] = useState<LocalSend[]>([]);
  const owner = useRef(scope);
  useEffect(() => { if (owner.current !== scope) { owner.current = scope; setSends([]); } }, [scope]);
  const add = useCallback((send: LocalSend) => setSends(old => [...old.filter(item => item.id !== send.id), send]), []);
  const patch = useCallback((id: string, change: Partial<LocalSend> | ((send: LocalSend) => Partial<LocalSend>)) =>
    setSends(old => old.map(item => item.id === id ? { ...item, ...(typeof change === "function" ? change(item) : change) } : item)), []);
  const remove = useCallback((id: string) => setSends(old => old.filter(item => item.id !== id)), []);
  return { sends, add, patch, remove };
}
export type LocalSends = ReturnType<typeof useLocalSends>;
