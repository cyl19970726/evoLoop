/**
 * Opens a session's preview by itself (opening.ts says when), or marks its tab where the person is at something else. What has been seen is
 * kept while the window lives, so that coming back to a page does not take a server or a reply for new.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { Snapshot } from "../../../shared/bridge";
import { useOffline, useSceneRead, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import type { ChatView } from "../../../shared/bridge";
import { linksIn } from "../agent/Markdown";
import { localAddress } from "../scene/address";
import { firstLook, look, take, type Address, type Found, type Look, type Watched } from "./opening";

const memory = new Map<string, { watched: Watched; mark: boolean }>();
/** A server that has only just begun may not answer yet: asked again after these. */
const again = [2_000, 6_000];

/** The cursor is on the right half, in its terminal or in a box of one of its tabs: turning away would take that from under their fingers. */
export const typingOnTheRight = (): boolean => !!document.activeElement?.closest('.xterm, [role="tabpanel"] :is(input, textarea, [contenteditable])');

export function useOpensPreview({ session, chat, ready, showing, busy, open }: { session: OwnSession; chat: Snapshot<ChatView>;
  /** How the right half was left has been read: nothing is put over it before. */
  ready: boolean;
  /** The preview is on screen. */
  showing: boolean;
  busy(): boolean;
  open(address: Address): void }) {
  const { id: spaceId } = useSpace(), key = `${spaceId}:${session.id}`, offline = useOffline(chat);
  const processes = useSceneRead(session.sessionId, session.state === "open" ? { name: "processes" } : null).data;
  const [mark, setMark] = useState(() => memory.get(key)?.mark ?? false);
  /** Been to this page before in this window, and not looked at it since coming back. */
  const returning = useRef(memory.has(key));
  const now = useRef({ busy, open, gone: false });
  Object.assign(now.current, { busy, open });
  useEffect(() => {
    now.current.gone = false;
    return () => { now.current.gone = true; const kept = memory.get(key); if (kept) kept.watched.left = true; };
  }, [key]);
  useEffect(() => { if (showing && mark) { setMark(false); const kept = memory.get(key); if (kept) kept.mark = false; } }, [showing, mark, key]);

  useEffect(() => {
    if (!ready || offline || chat.freshness !== "current" || !chat.data || !processes || processes.unavailable) return;
    const segments = chat.data.segments, turns = segments.flatMap(segment => segment.turns);
    // Not the last of the list: older ones read in above are added at its end.
    const latest = turns.reduce<typeof turns[number] | null>((best, turn) => !best || (turn.startedAt ?? "") > (best.startedAt ?? "") ? turn : best, null);
    const replies = segments.flatMap(segment => segment.entries).flatMap(entry => entry.kind === "message" && entry.role === "assistant" && entry.state === "completed" ? [entry] : []);
    const kept = memory.get(key);
    const said = (all: boolean): Look["replies"] => replies
      // A long reply comes cut at first, its end not there to be read: it is looked at once it is whole. What was there at the first look is seen.
      .filter(entry => all || !entry.truncated)
      .map(entry => ({ id: entry.id, turnId: entry.turnId, addresses: !all && entry.turnId === latest?.id && !kept!.watched.replies.has(entry.id)
        ? linksIn(entry.body).flatMap(href => localAddress(href) ?? []) : [] }));
    const seen = { turn: latest && { id: latest.id, startedAt: latest.startedAt }, services: processes.services };
    if (!kept) { memory.set(key, { watched: firstLook({ ...seen, replies: said(true) }), mark: false }); returning.current = false; return; }
    const missed = returning.current;
    returning.current = false;
    const found = look(kept.watched, { ...seen, replies: said(false) });
    if (found.length) void act(kept, found, kept.watched.turn, missed);
  }, [ready, offline, chat.freshness, chat.data, processes, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (kept: { watched: Watched; mark: boolean }, found: Found[], turn: string | null, missed: boolean) => {
    for (const { from, addresses } of found) {
      for (let tried = 0; ; tried += 1) {
        const page = await firstPage(addresses);
        // Another Turn has begun meanwhile.
        if (kept.watched.turn !== turn) return;
        if (page) {
          const what = take(kept.watched, from, page, missed || now.current.gone || now.current.busy());
          if (what === "open") now.current.open(page);
          else if (what === "mark") { kept.mark = true; setMark(true); }
          break;
        }
        if (tried === again.length) break;
        await new Promise(done => setTimeout(done, again[tried]));
      }
    }
  };
  const firstPage = async (addresses: readonly Address[]): Promise<Address | null> => {
    for (const address of addresses) {
      const reply = await ask("preview.probe", { spaceId, sessionId: session.sessionId, ...address });
      if (reply.ok && reply.value) return address;
    }
    return null;
  };

  /** The person turned to another tab, or put the right half away. */
  const touched = useCallback(() => { const kept = memory.get(key); if (kept) kept.watched.touched = true; }, [key]);
  return { mark, touched };
}
