/**
 * Opens a session's preview by itself (opening.ts says when), or marks its tab where the person is at something else and keeps the address for when
 * they look. What has been seen is kept while the window lives, so that coming back to a page does not take a server or a reply for new.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { SceneChanges, SceneTree } from "@evoloop/contracts/scene";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { ChatView, Snapshot } from "../../../shared/bridge";
import { alreadyThere, type PreviewState } from "../../../shared/preview";
import { useOffline, useSceneRead, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import { fromRoot, linkedFile } from "../agent/files";
import { linksIn } from "../agent/Markdown";
import { stepKind } from "../agent/rows";
import { FILES } from "../../../shared/preview";
import { filePath, localAddress } from "../scene/address";
import { firstLook, isWebFile, look, take, webFile, type Address, type Found, type Look, type Watched } from "./opening";

/** `pending`: an address found and not gone to yet. `chosen`: how many times the person has said themselves which page to look at. `over`: Turns
 * that have ended and been looked at for a web file, or had ended before the first look. */
interface Kept { watched: Watched; pending: Address | null; chosen: number; over: Set<string>;
  /** When the latest Turn was first seen, by this computer's clock: the preview's own times are of it too. */
  since: number }
const memory = new Map<string, Kept>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** Said to whichever page of the session is up: the one that asked may be gone by the time the answer comes. */
function keep(kept: Kept, pending: Address | null): void {
  kept.pending = pending;
  for (const listener of listeners) listener();
}
/** A server that has only just begun may not answer yet: asked again after these. */
const again = [2_000, 6_000];

/** The cursor is on the right half, in its terminal or in a box of one of its tabs: turning away would take that from under their fingers. */
export const typingOnTheRight = (): boolean => !!document.activeElement?.closest('.xterm, [role="tabpanel"] :is(input, textarea, [contenteditable])');

export function useOpensPreview({ session, chat, ready, showing, narrow, held, open }: { session: OwnSession; chat: Snapshot<ChatView>;
  /** How the right half was left has been read: nothing is put over it before. */
  ready: boolean;
  /** The preview is on screen. */
  showing: boolean;
  /** The two sides are one row of tabs: one that is not up is not turned to, only marked. */
  narrow: boolean;
  /** An element is being picked in it, or one is picked and not yet sent: its page is not taken from under it. */
  held: boolean;
  open(address: Address): void }) {
  const { id: spaceId } = useSpace(), key = `${spaceId}:${session.id}`, offline = useOffline(chat);
  const processes = useSceneRead(session.sessionId, session.state === "open" ? { name: "processes" } : null).data;
  const pending = useSyncExternalStore(subscribe, () => memory.get(key)?.pending ?? null);
  /** Been to this page before in this window, and not looked at it since coming back. */
  const returning = useRef(memory.has(key));
  const now = useRef({ showing, narrow, held, open, gone: false, services: processes?.services ?? [] });
  Object.assign(now.current, { showing, narrow, held, open, services: processes?.services ?? [] });
  /** The application has said how the page stands: nothing waiting is put over it before that is known. */
  const [known, setKnown] = useState(false);
  /** What the application says of the page the preview shows. */
  const shown = useRef<PreviewState | null>(null);
  useEffect(() => { shown.current = null; return window.evoloop.subscribe({ kind: "preview", spaceId, sessionId: session.sessionId }, (state: PreviewState) => { shown.current = state; setKnown(true); }); }, [spaceId, session.sessionId]);
  /** They have typed in it, or clicked in it since the latest Turn began: turning it elsewhere would lose that. */
  const used = () => !!shown.current?.typedAt || (shown.current?.usedAt ?? 0) >= (memory.get(key)?.since ?? Infinity);
  /** The address is that of the page they are looking at: nothing new to them. On another tab they do not see it, and it is marked. */
  const onIt = (page: Address) => !now.current.gone && now.current.showing && !!shown.current && alreadyThere(shown.current, page.port, page.path);
  useEffect(() => {
    now.current.gone = false;
    return () => { now.current.gone = true; const kept = memory.get(key); if (kept) kept.watched.left = true; };
  }, [key]);
  // On the preview already, or come to it by its mark: only the address changes, and the mark goes with it. Found on it when they come back to
  // the page is not coming to it: what they typed there is still in it.
  const was = useRef(showing), wasNarrow = useRef(narrow);
  useEffect(() => {
    // Coming to it is asking for what was found. One they have stayed on and used is not turned, nor one a window widened shows again.
    const stayed = (was.current || wasNarrow.current !== narrow) && showing; was.current = showing; wasNarrow.current = narrow;
    const kept = memory.get(key);
    if (!ready || !known || !showing || held || !pending || !kept || stayed && used()) return;
    keep(kept, null);
    now.current.open(pending);
  }, [ready, known, showing, narrow, held, pending, key]);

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
    if (!kept) {
      memory.set(key, { watched: firstLook({ ...seen, replies: said(true) }), pending: null, chosen: 0, over: new Set(turns.filter(turn => turn.state === "completed").map(turn => turn.id)), since: Date.now() });
      returning.current = false;
      return;
    }
    if ((latest?.id ?? null) !== kept.watched.turn) kept.since = Date.now();
    const found = look(kept.watched, { ...seen, replies: said(false) });
    // Come back in the middle of a Turn, or to one that ran while they were away: nothing of it turns the page by itself.
    if (returning.current) kept.watched.left = true;
    returning.current = false;
    if (found.length) void act(kept, found, kept.watched.turn);
    // A Turn that is over, its last words whole: a web file it wrote is shown where no server answers.
    if (latest?.state !== "completed" || kept.over.has(latest.id)) return;
    const mine = segments.flatMap(segment => segment.entries).filter(entry => entry.turnId === latest.id);
    if (mine.some(entry => entry.kind === "message" && entry.role === "assistant" && entry.truncated)) return;
    kept.over.add(latest.id);
    void showFile(kept, latest.id, mine, !!latest.diffSummary?.filesChanged);
  }, [ready, offline, chat.freshness, chat.data, processes, key]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Turning to the preview now would take something from under them, or, narrowed, cover what they are looking at. */
  const busy = () => {
    const { showing, narrow, held, gone } = now.current;
    return gone || held || (showing ? used() : narrow || typingOnTheRight());
  };
  const act = async (kept: Kept, found: Found[], turn: string | null) => {
    const chosen = kept.chosen;
    for (const { from, addresses } of found) {
      for (let tried = 0; ; tried += 1) {
        const page = await firstPage(addresses);
        // They have said which page since this was asked: theirs stands.
        if (kept.chosen !== chosen) return;
        // The next Turn has begun meanwhile, as when a sentence was waiting: said, and not turned to; what that Turn has opened stands.
        if (kept.watched.turn !== turn) { if (page && !kept.watched.opened.size && !onIt(page)) keep(kept, page); return; }
        if (page) {
          const what = take(kept.watched, from, page, busy());
          if (what === "open") { keep(kept, null); now.current.open(page); }
          else if (what === "mark") keep(kept, onIt(page) ? null : page);
          break;
        }
        if (tried === again.length) break;
        await new Promise(done => setTimeout(done, again[tried]));
      }
    }
  };
  /** The web files a Turn wrote, in the order written as far as its steps tell; a command's are for the service to say. */
  const writtenBy = async (turnId: string, steps: Array<Extract<WorkspaceEntry, { kind: "tool" }>>): Promise<string[]> => {
    const byStep = steps.flatMap(step => (step.files ?? []).flatMap(file => file.kind === "delete" ? [] : file.movedTo ?? file.path ?? []));
    const reply = await ask("scene.read", { spaceId, sessionId: session.sessionId, read: { name: "changes", range: "turn" } });
    const said = reply.ok ? reply.value as SceneChanges : null;
    if (!said || said.unavailable || said.turnId !== turnId) return byStep;
    const order = new Map(byStep.map((path, index) => [path, index]));
    return said.files.filter(file => file.change !== "delete").map(file => file.path).sort((a, b) => (order.get(a) ?? -1) - (order.get(b) ?? -1));
  };
  const showFile = async (kept: Kept, turnId: string, entries: readonly WorkspaceEntry[], changed: boolean) => {
    const chosen = kept.chosen, had = kept.watched.opened.size, steps = entries.flatMap(entry => entry.kind === "tool" ? [entry] : []);
    if (!changed && !steps.some(step => step.files?.length || ["edit", "command"].includes(stepKind(step)))) return;
    const written = await writtenBy(turnId, steps);
    if (!written.some(isWebFile)) return;
    // A server that answers with a page is what is looked at; the file is not put beside it.
    if (await firstPage(now.current.services.map(service => ({ port: service.port, path: "/" })))) return;
    const links = entries.flatMap(entry => entry.kind === "message" && entry.role === "assistant" ? linksIn(entry.body) : []);
    const tree = links.some(href => href.startsWith("/")) ? await ask("scene.read", { spaceId, sessionId: session.sessionId, read: { name: "tree", path: "" } }) : null;
    const root = tree?.ok ? (tree.value as SceneTree).root ?? null : null, names = new Set(written);
    const path = webFile(written, links.flatMap(href => fromRoot(href, root) ?? linkedFile(href, names) ?? []))!;
    const page = await firstPage([{ port: FILES, path: filePath(path) }]);
    // Meanwhile they may have said which page, and then theirs stands; so does a server's or a reply's address gone to while this was asked.
    if (!page || kept.chosen !== chosen || kept.watched.turn === turnId && kept.watched.opened.size !== had) return;
    // The next Turn has begun: said, and not turned to.
    if (kept.watched.turn !== turnId) { if (!kept.watched.opened.size && !onIt(page)) keep(kept, page); return; }
    const what = take(kept.watched, "file", page, busy());
    if (what === "open") { keep(kept, null); now.current.open(page); }
    else if (what === "mark") keep(kept, onIt(page) ? null : page);
  };
  const firstPage = async (addresses: readonly Address[]): Promise<Address | null> => {
    for (const address of addresses) {
      const reply = await ask("preview.probe", { spaceId, sessionId: session.sessionId, ...address });
      if (reply.ok && reply.value) return address;
    }
    return null;
  };

  /** The person said which page: what was found and not gone to, or is still being asked about, is not put over it. */
  const chose = useCallback(() => { const kept = memory.get(key); if (!kept) return; kept.chosen += 1; keep(kept, null); }, [key]);
  /** The person turned to another tab, or put the right half away. */
  const touched = useCallback(() => { const kept = memory.get(key); if (kept) kept.watched.touched = true; }, [key]);
  /** They pressed the tab they stand on: what was found and kept from them is gone to. */
  const go = useCallback(() => {
    const kept = memory.get(key), next = kept?.pending;
    if (!kept || !next || now.current.held) return;
    keep(kept, null);
    now.current.open(next);
  }, [key]);
  return { mark: pending !== null, touched, chose, go };
}
