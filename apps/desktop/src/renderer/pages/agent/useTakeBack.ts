/**
 * "停下" from the moment the first words of a session are sent until a Turn takes them (设计语言.md 第七节, 准备时反悔): they are taken back, out of the
 * conversation and into the box with what they carried, and the session is made all the same. Delivered already, it is the usual stop. What became of
 * a press is kept here and not by a page, which may be left before the service answers.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { OwnSession, OwnSessionFirstMedia } from "@evoloop/contracts/own-sessions";
import type { Hanging } from "../../../shared/attach";
import { stoppedKey } from "../../../shared/draft-keys";
import { draftText, writeDraft } from "../../data/draft";
import { ask, chatDraftKey, useSpace } from "../../data/hooks";
import { topicValue, watchTopic } from "../../data/store";
import { HangingBox, type Tile } from "../../data/tray";

export interface FirstWords { seatId: string; sessionId: string; messageId: string; text: string; files: readonly OwnSessionFirstMedia[] }

/** What went with first words, its bytes still here, by the words' ID. */
export const carriedFirst = new Map<string, Tile[]>();
const drop = (tiles: readonly Tile[] | undefined) => { for (const tile of tiles ?? []) if (tile.url) URL.revokeObjectURL(tile.url); };
/** A Turn took the words: nothing is taken back any more, and the bytes go. */
export function letGoFirst(messageId: string): void {
  drop(carriedFirst.get(messageId));
  carriedFirst.delete(messageId);
}
/** `why`: what did not go through, in words. */
interface At { is: "back" | "stop" | "failed" | "gone" | "stopped"; why?: string }
/** By Session: each has one set of first words. */
const ats = new Map<string, At>(), listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const set = (sessionId: string, at: At) => { ats.set(sessionId, at); for (const listener of listeners) listener(); };

/** Delivered already: the usual stop, which waits for the Turn the words begin. Its ending is said as the person's own. */
async function stopDelivered(spaceId: string, sessionId: string): Promise<void> {
  set(sessionId, { is: "stop" });
  const reply = await ask("turn.stop", { spaceId, sessionId });
  if (!reply.ok) return set(sessionId, { is: "stopped", ...reply.error.code === "TURN_ENDED" ? {} : { why: reply.error.message } });
  const turnId = reply.value.turnId;
  if (turnId) {
    const key = stoppedKey(sessionId), kept = await draftText(spaceId, key);
    writeDraft(spaceId, key, [...kept.split(",").filter(one => one && one !== turnId), turnId].slice(-20).join(","));
  }
  set(sessionId, { is: "stopped" });
}

async function takeBack(spaceId: string, words: FirstWords): Promise<void> {
  const before = ats.get(words.sessionId)?.is;
  if (before && before !== "failed") return;
  set(words.sessionId, { is: "back" });
  // Held here over the asking: the list may say the words are gone, and the page let go of these, before the answer is here.
  const lifted = carriedFirst.get(words.messageId);
  carriedFirst.delete(words.messageId);
  const reply = await ask("chat.withdraw", { spaceId, seatId: words.seatId, messageId: words.messageId });
  if (!reply.ok) {
    if (reply.error.code === "SEAT_MESSAGE_NOT_HELD") { drop(lifted); return stopDelivered(spaceId, words.sessionId); }
    if (lifted) carriedFirst.set(words.messageId, lifted);
    return set(words.sessionId, { is: "failed", why: "没撤回来" });
  }
  set(words.sessionId, { is: "gone" });
  // Ahead of what was typed meanwhile, on lines of their own.
  const key = chatDraftKey({ seatId: words.seatId }), there = await draftText(spaceId, key);
  writeDraft(spaceId, key, there.trim() ? `${words.text}\n${there}` : words.text);
  const box = HangingBox.of(spaceId, key, words.seatId);
  // Without their bytes, as after a restart: the service has them under the same IDs.
  if (lifted?.length) await box.put(lifted, words.sessionId);
  else if (words.files.length) await box.back(words.files.map((item): Hanging => ({ mediaId: item.mediaId, sessionId: words.sessionId, kind: item.kind, name: item.name,
    byteSize: item.byteSize, width: item.width, height: item.height, uploadedAt: new Date().toISOString() })), null);
  void ask("resource.refresh", { spaceId, ref: { name: "ownSessions" } });
}

/** 停下 was pressed where the words had not reached a page of their own: taken back if they are still held, else what runs on them is stopped. */
export function unsend(spaceId: string, session: Pick<OwnSession, "seatId" | "sessionId" | "firstMessage">): void {
  const first = session.firstMessage;
  if (first) void takeBack(spaceId, { seatId: session.seatId, sessionId: session.sessionId, messageId: first.messageId, text: first.text, files: first.attachments ?? [] });
  else void stopDelivered(spaceId, session.sessionId);
}

/** How long a press whose making got no answer waits for the session to turn up: later, what runs there is no longer the first words'. */
const wantedFor = 120_000;
const wanted = new Map<string, () => void>();
/** Pressed, and the making got no answer: asked of the session once it turns out to be there, whatever page is up. `found`: it was. */
export function stopWhenMade(spaceId: string, id: string, found: () => void): void {
  const topic = { kind: "resource" as const, spaceId, ref: { name: "ownSessions" as const } };
  let over = false, leave = () => {};
  const done = () => { over = true; clearTimeout(timer); leave(); wanted.delete(id); };
  const look = () => {
    const item = (topicValue(topic) as { data?: OwnSession[] } | undefined)?.data?.find(one => one.id === id);
    if (over || !item) return;
    done();
    unsend(spaceId, item);
    found();
  };
  wanted.get(id)?.();
  const timer = setTimeout(done, wantedFor);
  wanted.set(id, done);
  leave = watchTopic(topic, look, (_, message) => message);
  if (over) leave(); else look();
  void ask("resource.refresh", { spaceId, ref: { name: "ownSessions" } });
}
/** Send was pressed again: it is to go after all. */
export const keepGoing = (id: string): void => wanted.get(id)?.();

/** The words were taken back: no page shows them again, whatever a list read before then says. */
export const useGone = (sessionId: string): boolean => useSyncExternalStore(subscribe, () => ats.get(sessionId)?.is === "gone");

export interface TakeBack {
  /** There are words that can still be taken back. */
  offered: boolean;
  /** `back`: asked, and not answered yet. `stop`: they had been delivered, and what runs on them is being stopped. */
  going: "back" | "stop" | null;
  trouble: string | null;
  gone: boolean;
  press(): void;
}

/** `busy`: whether a Turn runs; null while the conversation is not read. */
export function useTakeBack(sessionId: string | null, first: FirstWords | null, busy: boolean | null): TakeBack {
  const { id: spaceId } = useSpace();
  const at = useSyncExternalStore(subscribe, () => sessionId ? ats.get(sessionId) ?? null : null);
  // What did not go through is said until the Turn it was about is over, or found over.
  const was = useRef<boolean | null>(null);
  useEffect(() => {
    if (busy === null) return;
    const before = was.current;
    was.current = busy;
    // The words are dropped and not what became of the press: one that failed can be pressed again.
    if (sessionId && at?.why && !first && !busy && before !== false) set(sessionId, { is: at.is });
  }, [busy, first, sessionId]);
  return { offered: !!first && (!at || at.is === "failed"), going: at?.is === "back" || at?.is === "stop" ? at.is : null, trouble: at?.why ?? null,
    gone: at?.is === "gone", press: () => { if (first) void takeBack(spaceId, first); } };
}
