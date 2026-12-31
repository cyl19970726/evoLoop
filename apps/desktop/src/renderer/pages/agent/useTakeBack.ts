/**
 * "停下" from the moment the first words of a session are sent until a Turn takes them (设计语言.md 第七节, 准备时反悔): they are taken back, out of the
 * conversation and into the box with what they carried, and the session is made all the same. Already delivered by then, it is the usual stop.
 */
import { useEffect, useRef, useState } from "react";
import type { OwnSessionFirstMedia } from "@evoloop/contracts/own-sessions";
import type { Hanging } from "../../../shared/attach";
import { draftText, writeDraft } from "../../data/draft";
import { ask, chatDraftKey, useSpace } from "../../data/hooks";
import { HangingBox, type Tile } from "../../data/tray";

export interface FirstWords { seatId: string; sessionId: string; messageId: string; text: string; files: readonly OwnSessionFirstMedia[] }
/** The words that were taken back, by their ID: no page shows them again, whatever a list read before then says. */
export const takenBack = new Set<string>();
/** Pressed on the new-session page, before there was a session to take them back from. */
export const wantedBack = new Set<string>();
/** What went with first words, its bytes still here, by the words' ID. */
export const carriedFirst = new Map<string, Tile[]>();
/** A Turn took the words: nothing is taken back any more, and the bytes go. */
export function letGoFirst(messageId: string): void {
  for (const tile of carriedFirst.get(messageId) ?? []) if (tile.url) URL.revokeObjectURL(tile.url);
  carriedFirst.delete(messageId);
}

export interface TakeBack {
  /** There are words that can still be taken back. */
  offered: boolean;
  /** `back`: asked, and not answered yet. `stop`: they had been delivered, and what runs on them is to be stopped. */
  going: "back" | "stop" | null;
  failed: boolean;
  /** Of the words the conversation may still hold. */
  gone: boolean;
  press(): void;
  /** The usual stop has taken over. */
  stopped(): void;
}

export function useTakeBack(first: FirstWords | null): TakeBack {
  const { id: spaceId } = useSpace();
  const [going, setGoing] = useState<TakeBack["going"]>(null), [failed, setFailed] = useState(false), [gone, setGone] = useState<string | null>(null);
  const asking = useRef(false);
  const offered = !!first && !takenBack.has(first.messageId) && going !== "stop";

  const take = async (words: FirstWords) => {
    if (asking.current) return;
    asking.current = true;
    setGoing("back"); setFailed(false);
    // Read before asking: the list may say the words are gone, and the page let go of these, before the answer is here.
    const lifted = carriedFirst.get(words.messageId);
    const reply = await ask("chat.withdraw", { spaceId, seatId: words.seatId, messageId: words.messageId });
    asking.current = false;
    if (!reply.ok) {
      if (reply.error.code === "SEAT_MESSAGE_NOT_HELD") return setGoing("stop");
      setGoing(null);
      return setFailed(true);
    }
    takenBack.add(words.messageId);
    setGone(words.messageId);
    // Ahead of what was typed meanwhile, on lines of their own.
    const key = chatDraftKey({ seatId: words.seatId }), there = await draftText(spaceId, key);
    writeDraft(spaceId, key, there.trim() ? `${words.text}\n${there}` : words.text);
    const box = HangingBox.of(spaceId, key, words.seatId);
    carriedFirst.delete(words.messageId);
    // Without their bytes, as after a restart: the service has them under the same IDs.
    if (lifted) await box.put(lifted, words.sessionId);
    else if (words.files.length) await box.back(words.files.map((item): Hanging => ({ mediaId: item.mediaId, sessionId: words.sessionId, kind: item.kind, name: item.name,
      byteSize: item.byteSize, width: item.width, height: item.height, uploadedAt: new Date().toISOString() })), null);
    setGoing(null);
    void ask("resource.refresh", { spaceId, ref: { name: "ownSessions" } });
  };

  const waiting = first?.messageId;
  useEffect(() => { if (first && wantedBack.delete(first.messageId)) void take(first); }, [waiting]);
  return { offered, going, failed: failed && offered, gone: !!gone || !!waiting && takenBack.has(waiting), press: () => { if (first) void take(first); }, stopped: () => setGoing(null) };
}
