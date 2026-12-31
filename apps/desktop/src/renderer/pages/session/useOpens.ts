/**
 * Opens a session's preview by itself (opening.ts says when), or marks its tab where the person is at something else and keeps the address for when
 * they look. What has been seen is kept while the window lives, so that coming back to a page does not take a server or a reply for new.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { SceneChanges, SceneProcesses, SceneTree } from "@evoloop/contracts/scene";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { ChatView, Snapshot } from "../../../shared/bridge";
import { alreadyThere, FILES, type PreviewState } from "../../../shared/preview-state";
import { useOffline, useSceneRead, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import { fromRoot, linkedFile } from "../agent/files";
import { addressesWritten, linksIn } from "../agent/Markdown";
import { stepKind } from "../agent/rows";
import { filePath, localAddress } from "../scene/address";
import { dropped, firstLook, isWebFile, look, relativeFile, take, webFile, type Address, type Found, type Look, type Watched } from "./opening";

/** `pending`: an address found and not gone to yet. `chosen`: how many times the person has said themselves which page to look at. `over`: Turns
 * that have ended and been looked at for a web file, or had ended before the first look. */
interface Kept { watched: Watched; pending: Address | null; chosen: number; over: Set<string>;
  /** The Turn in which the person last said which page themselves; and the paths already asked for in place of a port's root. */
  chosenIn?: string | null; asked: Set<string>;
  /** Ports of servers that had no page to show when they began: asked again when a Turn that wrote a web file is over. */
  unbuilt: Set<number> }
const memory = new Map<string, Kept>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** Said to whichever page of the session is up: the one that asked may be gone by the time the answer comes. */
function keep(kept: Kept, pending: Address | null): void {
  kept.pending = pending;
  for (const listener of listeners) listener();
}
/** The latest Turn. Not the last of the list: older ones read in above are added at its end. */
const latestTurn = (view: ChatView) => view.segments.flatMap(segment => segment.turns)
  .reduce<ChatView["segments"][number]["turns"][number] | null>((best, turn) => !best || (turn.startedAt ?? "") > (best.startedAt ?? "") ? turn : best, null);
const repliesIn = (view: ChatView) => view.segments.flatMap(segment => segment.entries)
  .flatMap(entry => entry.kind === "message" && entry.role === "assistant" && entry.state === "completed" ? [entry] : []);
const addressesIn = (body: string): Address[] => addressesWritten(body).flatMap(href => localAddress(href) ?? []);
/** The paths the latest Turn's reply gives for this port, the last said first, a line each. */
function pathsGiven(view: ChatView, port: number): string {
  const turn = latestTurn(view)?.id;
  const said = repliesIn(view).filter(entry => entry.turnId === turn && !entry.truncated)
    .map(entry => addressesIn(entry.body).filter(address => address.port === port)).filter(list => list.length).at(-1);
  return [...said ?? []].reverse().map(address => address.path).join("\n");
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
  const listed: SceneProcesses["services"] = processes?.services ?? [];
  const now = useRef({ showing, narrow, held, open, gone: false, listed });
  Object.assign(now.current, { showing, narrow, held, open, listed });
  /** The application has said how the page stands: nothing waiting is put over it before that is known. */
  const [known, setKnown] = useState(false);
  /** What the application says of the page the preview shows. */
  const shown = useRef<PreviewState | null>(null);
  /** The port whose first page the preview stands on, nothing done in it: where a reply gives a path of that port, that is the page to show. */
  const [root, setRoot] = useState<number | null>(null);
  /** Words typed stand in the page. */
  const [typed, setTyped] = useState(false);
  useEffect(() => {
    shown.current = null; setRoot(null); setTyped(false);
    return window.evoloop.subscribe({ kind: "preview", spaceId, sessionId: session.sessionId }, (state: PreviewState) => {
      shown.current = state; setKnown(true); setTyped(!!state.typedAt);
      setRoot(state.path === "/" && state.state !== "failed" && !state.typedAt && !state.wandered ? state.port : null);
    });
  }, [spaceId, session.sessionId]);
  /** They have typed in the page, or clicked their way elsewhere in it: turning it would lose that. */
  const theirs = () => !!shown.current?.typedAt || !!shown.current?.wandered;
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
    if (!ready || !known || !showing || held || !pending || !kept) return;
    // Found while they were away from the page they stand on: nothing new to them.
    if (onIt(pending)) return keep(kept, null);
    const go = () => { keep(kept, null); now.current.open(pending); };
    // Coming to it, words typed in the page that stands are enough to leave it; staying on it, whatever they did there.
    if (!(stayed ? theirs() : !!shown.current?.typedAt)) return go();
    // Put over what they did only where that can no longer be reached.
    void staysPut().then(stays => { if (!stays && !now.current.gone && now.current.showing && !now.current.held && kept.pending === pending) go(); });
  }, [ready, known, showing, narrow, held, pending, key]); // eslint-disable-line react-hooks/exhaustive-deps

  // What was found and not gone to is put away with its server: its mark would lead to a page that says it has stopped.
  useEffect(() => {
    const kept = memory.get(key);
    if (!kept || !pending || pending.port === FILES || !processes || processes.unavailable) return;
    if (processes.services.some(service => service.port === pending.port)) return;
    dropped(kept.watched, pending);
    keep(kept, null);
  }, [pending, processes, key]);

  useEffect(() => {
    if (!ready || offline || chat.freshness !== "current" || !chat.data || !processes || processes.unavailable) return;
    const segments = chat.data.segments, latest = latestTurn(chat.data), replies = repliesIn(chat.data);
    const kept = memory.get(key);
    const said = (all: boolean): Look["replies"] => replies
      // A long reply comes cut at first, its end not there to be read: it is looked at once it is whole. What was there at the first look is seen.
      .filter(entry => all || !entry.truncated)
      .map(entry => ({ id: entry.id, turnId: entry.turnId, addresses: !all && entry.turnId === latest?.id && !kept!.watched.replies.has(entry.id)
        ? addressesIn(entry.body) : [] }));
    const seen = { turn: latest && { id: latest.id, startedAt: latest.startedAt, over: !["pending", "running", "unknown"].includes(latest.state) }, services: processes.services };
    if (!kept) {
      memory.set(key, { watched: firstLook({ ...seen, replies: said(true) }), pending: null, chosen: 0, asked: new Set(), unbuilt: new Set(),
        over: new Set(chat.data.segments.flatMap(segment => segment.turns).filter(turn => turn.state === "completed").map(turn => turn.id)) });
      returning.current = false;
      return;
    }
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

  /** Turning to the preview now would take something from under them, or, narrowed, cover what they are looking at. `stays`: what they did in its
   * page would be lost. */
  const busy = (stays: boolean) => {
    const { showing, narrow, held, gone } = now.current;
    return gone || held || stays || !showing && (narrow || typingOnTheRight());
  };
  const paths = useMemo(() => root === null || !chat.data ? "" : pathsGiven(chat.data, root), [chat.data, root]);
  // The preview was left to pick the port itself, or opened on it before its reply said which page.
  useEffect(() => {
    const kept = memory.get(key);
    if (!ready || !showing || held || root === null || !paths || !kept) return;
    const turn = kept.watched.turn, name = `${turn}:${root}:${paths}`;
    if (kept.chosenIn === turn || kept.asked.has(name)) return;
    kept.asked.add(name);
    void firstPage(paths.split("\n").map(path => ({ port: root, path }))).then(page => {
      // Still on that first page, with nothing done in it, and nothing said about where to look meanwhile.
      const here = now.current, at = shown.current;
      if (!page || page.path === "/" || kept.watched.turn !== turn || kept.chosenIn === turn) return;
      // Not now: asked again when it can be. One that has left that first page meanwhile is not turned from where it went, and not asked again.
      if (here.gone || !here.showing || here.held) { kept.asked.delete(name); return; }
      if (at?.port !== root || at.path !== "/" || theirs()) return;
      here.open(page);
    });
  }, [ready, showing, held, root, paths, processes, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (kept: Kept, found: Found[], turn: string | null) => {
    const chosen = kept.chosen;
    for (const { from, addresses, quiet } of found) {
      for (let tried = 0; ; tried += 1) {
        const page = await firstPage(addresses), stays = !!page && await staysPut();
        // Nothing to show yet: asked again when a Turn that wrote a web file is over. Noted at the first asking, since the next Turn or their own
        // choice ends this one; not a port something has been opened of.
        if (!page && !tried && from === "service") for (const { port } of addresses)
          if (![...kept.watched.opened].some(name => name.startsWith(`${port}/`))) kept.unbuilt.add(port);
        // They have said which page since this was asked: theirs stands.
        if (kept.chosen !== chosen) return;
        if (page) kept.unbuilt.delete(page.port);
        // The next Turn has begun meanwhile, as when a sentence was waiting: said, and not turned to; what that Turn has opened stands.
        if (kept.watched.turn !== turn) { if (page && !kept.watched.opened.size && !onIt(page)) keep(kept, page); return; }
        if (page) {
          if (quiet) { if (!kept.watched.opened.size && !onIt(page)) keep(kept, page); break; }
          const what = take(kept.watched, from, page, busy(stays));
          if (what === "open") { keep(kept, null); now.current.open(page); }
          else if (what === "mark") keep(kept, onIt(page) ? null : page);
          break;
        }
        if (tried === again.length) break;
        await new Promise(done => setTimeout(done, again[tried]));
      }
    }
  };
  /** The web files a Turn wrote, in the order written as far as its steps tell; a command's and another tool's are for the service to say.
   * `untold`: it cannot say (no repository, as where a session only talks, or how the Turn ended is not known). */
  const writtenBy = async (turnId: string, steps: Array<Extract<WorkspaceEntry, { kind: "tool" }>>): Promise<{ paths: string[]; untold: boolean }> => {
    const byStep = steps.flatMap(step => (step.files ?? []).flatMap(file => file.kind === "delete" ? [] : file.movedTo ?? file.path ?? []));
    const reply = await ask("scene.read", { spaceId, sessionId: session.sessionId, read: { name: "changes", range: "turn" } });
    const said = reply.ok ? reply.value as SceneChanges : null;
    if (!said || said.unavailable || said.turnId !== turnId) return { paths: byStep, untold: true };
    const order = new Map(byStep.map((path, index) => [path, index]));
    return { paths: said.files.filter(file => file.change !== "delete").map(file => file.path).sort((a, b) => (order.get(a) ?? -1) - (order.get(b) ?? -1)), untold: false };
  };
  const showFile = async (kept: Kept, turnId: string, entries: readonly WorkspaceEntry[], changed: boolean) => {
    const chosen = kept.chosen, had = kept.watched.opened.size, steps = entries.flatMap(entry => entry.kind === "tool" ? [entry] : []);
    if (!changed && !steps.some(step => step.files?.length || ["edit", "command", "tool"].includes(stepKind(step)))) return;
    const { paths: written, untold } = await writtenBy(turnId, steps);
    const links = entries.flatMap(entry => entry.kind === "message" && entry.role === "assistant" ? linksIn(entry.body) : []);
    // Where nobody can tell what was written, a web page the reply links to is taken for it: whether it is there is asked below.
    if (!written.some(isWebFile) && !(untold && links.some(href => isWebFile(href.replace(/#.*$/, ""))))) return;
    // A server that answers with a page is what is looked at; the file is not put beside it. Where it answers is not always its first page: asked
    // where the replies said, where the preview stands, and there.
    const serving = new Set(now.current.listed.map(service => service.port)), at = shown.current;
    // Those that had nothing to show when they began are asked first. One the preview stands on is not turned: it is read again there.
    const late = await firstPage([...kept.unbuilt].filter(port => serving.has(port) && port !== at?.port).map(port => ({ port, path: "/" })));
    if (late) kept.unbuilt.delete(late.port);
    else if (await firstPage([
      ...entries.flatMap(entry => entry.kind === "message" && entry.role === "assistant" ? addressesIn(entry.body) : []),
      ...at && at.port !== null && at.state !== "failed" ? [{ port: at.port, path: at.path }] : [],
      ...now.current.listed.map(service => ({ port: service.port, path: "/" })),
    ].filter(address => serving.has(address.port)))) return;
    const page = late ?? await writtenPage(written, untold, links);
    const stays = !!page && await staysPut();
    // Meanwhile they may have said which page, and then theirs stands; so does a server's or a reply's address gone to while this was asked.
    if (!page || kept.chosen !== chosen || kept.watched.turn === turnId && kept.watched.opened.size !== had) return;
    // The next Turn has begun: said, and not turned to.
    if (kept.watched.turn !== turnId) { if (!kept.watched.opened.size && !onIt(page)) keep(kept, page); return; }
    const what = take(kept.watched, late ? "service" : "file", page, busy(stays));
    if (what === "open") { keep(kept, null); now.current.open(page); }
    else if (what === "mark") keep(kept, onIt(page) ? null : page);
  };
  /** The web file a Turn wrote that is shown as it lies, where it answers. */
  const writtenPage = async (written: readonly string[], untold: boolean, links: readonly string[]): Promise<Address | null> => {
    const tree = links.some(href => href.startsWith("/")) ? await ask("scene.read", { spaceId, sessionId: session.sessionId, read: { name: "tree", path: "" } }) : null;
    const root = tree?.ok ? (tree.value as SceneTree).root ?? null : null, names = new Set(written);
    const linked = links.flatMap(href => fromRoot(href, root) ?? linkedFile(href, names) ?? (untold ? relativeFile(href) : null) ?? []);
    const path = webFile(untold ? [...written, ...linked] : written, linked);
    return path ? firstPage([{ port: FILES, path: filePath(path) }]) : null;
  };
  /** What they did in the page the preview shows would be lost by turning it elsewhere, and it can still be reached. */
  const staysPut = async (): Promise<boolean> => {
    const page = shown.current;
    if (!page || page.port === null || !theirs()) return false;
    return now.current.listed.some(service => service.port === page.port) || !!await firstPage([{ port: page.port, path: page.path }]);
  };
  const firstPage = async (addresses: readonly Address[]): Promise<Address | null> => {
    for (const address of addresses) {
      const reply = await ask("preview.probe", { spaceId, sessionId: session.sessionId, ...address });
      if (reply.ok && reply.value) return address;
    }
    return null;
  };

  /** The person said which page: what was found and not gone to, or is still being asked about, is not put over it. */
  const chose = useCallback((stay?: boolean) => { const kept = memory.get(key); if (!kept) return; kept.chosen += 1; kept.chosenIn = kept.watched.turn; if (!stay) keep(kept, null); }, [key]);
  /** The person turned to another tab, or put the right half away. */
  const touched = useCallback(() => { const kept = memory.get(key); if (kept) kept.watched.touched = true; }, [key]);
  /** What was found and kept from them is gone to. */
  const turnThere = useCallback(() => {
    const kept = memory.get(key), next = kept?.pending;
    if (!kept || !next || now.current.held) return;
    keep(kept, null);
    now.current.open(next);
  }, [key]);
  /** They pressed the tab they stand on. With words typed in the page that stands it is left: 重新读取 is what turns it. */
  const go = useCallback(() => { if (!shown.current?.typedAt) turnThere(); }, [turnThere]);
  // On screen with words typed in it, the page waits for 重新读取, which says so; the tab, which would turn nothing, does not.
  // While something is picked the button cannot turn there: the tab says it then.
  const waits = pending !== null && typed && showing && !held;
  return { mark: pending !== null && !waits, take: waits ? turnThere : null, touched, chose, go };
}
