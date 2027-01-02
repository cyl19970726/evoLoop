/**
 * No more may be open: the ones that hold a place, each ended where that is said. One whose ending would lose nothing goes on one press; any other
 * is asked about in the box that asks before ending. Once a place asked for here is free, `onRoom`.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@evoloop/ui";
import { holdsSlot, type OwnSession } from "@evoloop/contracts/own-sessions";
import type { Ending } from "../../../shared/bridge";
import { shortDay } from "../../../shared/day";
import { sessionsWaitingForYou } from "../../../shared/team";
import { ask, useLink, useResource, useSpace, useZone } from "../../data/hooks";
import { noAnswer, NotDone } from "../../shell/NotDone";
import { useOwnState } from "../../shell/useOwnState";
import { useFloating } from "../scene/cover";
import { askToEnd, EndDialog, movedSince } from "./EndDialog";

/** Ending it would take away nothing that is not kept elsewhere, and interrupt nothing. What could not be read is not taken for there being none. */
function nothingToLose(session: OwnSession, stands: Ending): boolean {
  if (session.helpersAtWork || session.activity === "working" || session.activity === "starting" || session.activity === "unknown") return false;
  const code = !!session.repository && session.state !== "failed";
  if (code && (!stands.changes || stands.unbranched === undefined || !stands.ignored)) return false;
  // A terminal or a service that is open is stopped by it, and what runs there with it.
  if (stands.terminals.length || stands.services.length || stands.unread?.some(what => what !== "checks")) return false;
  return !stands.changes?.files && !stands.unpushed && !stands.unbranched && stands.unsent?.length === 0
    && !stands.ignored?.names.length && !stands.ignored?.more && !stands.ignored?.partial?.length && !stands.repositories?.length && !stands.submoduleCommits?.length;
}

/** How much a session has changed, or how it works where it changes nothing. */
export function What({ session, className }: { session: OwnSession; className: string }) {
  return (
    <span className={`flex w-[150px] items-center gap-2 text-label text-text-secondary ${className}`}>
      {session.changes?.files ? <><span>{session.changes.files} 个文件</span>{session.changes.added > 0 && <span className="text-[var(--role-green)]">+{session.changes.added}</span>}{session.changes.removed > 0 && <span className="text-destructive">−{session.changes.removed}</span>}</>
        : session.mode === "look" ? "只看代码" : session.mode === "talk" ? "只聊" : ""}
    </span>
  );
}

/** `most`: how many may be open, where the service says. The sentence is then this page's: the service's also offers to put one aside, and there is no button for that here. */
export function Full({ said, most, onOpen, onRoom }: { said: string; most?: number | undefined; onOpen: (id: string) => void; onRoom: () => void }) {
  const { id: spaceId } = useSpace(), link = useLink(), list = useResource("ownSessions"), decisions = useResource("decisions"), zone = useZone();
  const offline = link.state === "offline" || link.state === "stopped", waiting = sessionsWaitingForYou(decisions.data);
  // The service has taken on ending these and they are not over yet, each by the version it said: one that comes back open with a later one was not ended.
  const [leaving, setLeaving] = useState<ReadonlyMap<string, number>>(new Map());
  const [looking, setLooking] = useState<string | null>(null), [asked, setAsked] = useState<string | null>(null), [boxed, setBoxed] = useFloating();
  const [trouble, setTrouble] = useState<string | null>(null);
  // Everything asked to end from here, answered or not, until it lets go of its place: told of once each.
  const watched = useRef(new Set<string>()), here = useRef(true);
  // The list as it is now, for what is judged after waiting.
  const latest = useRef(list.data);
  latest.current = list.data;
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const release = (id: string) => { if (here.current && watched.current.delete(id)) onRoom(); };

  useEffect(() => {
    if (!list.data) return;
    for (const id of watched.current) {
      const now = list.data.find(item => item.id === id);
      if (!now || !holdsSlot(now.state)) release(id);
    }
    const left = new Map(leaving);
    for (const [id, version] of leaving) {
      const now = list.data.find(item => item.id === id);
      if (now?.state === "open" && now.version > version) setTrouble(now.problem ?? "没结束掉，再点一次。");
      if (!now || !holdsSlot(now.state) || now.state === "open" && now.version > version) left.delete(id);
    }
    if (left.size !== leaving.size) setLeaving(left);
  });

  const items = (list.data ?? []).filter(item => holdsSlot(item.state)).sort((a, b) => a.lastAt.localeCompare(b.lastAt));
  const stateOf = useOwnState(items);
  const askAbout = (id: string) => { setAsked(id); setBoxed(true); };
  const left = (after: OwnSession) => { if (holdsSlot(after.state)) setLeaving(was => new Map(was).set(after.id, after.version)); else release(after.id); };
  const end = async (session: OwnSession) => {
    setLooking(session.id); setTrouble(null);
    const read = await ask("own.ending", { spaceId, id: session.id });
    if (!here.current) return;
    // Where it cannot be told what stands, the box says why and reads it again. So does one that changed or set to work while it was read.
    const now = latest.current?.find(item => item.id === session.id);
    if (!read.ok || now?.version !== session.version || !nothingToLose(now, read.value)) { setLooking(null); return askAbout(session.id); }
    watched.current.add(session.id);
    const reply = await askToEnd(spaceId, session, "plain", { stands: read.value, version: session.version });
    if (!here.current) return;
    setLooking(null);
    if (reply.ok) return left(reply.value);
    // What moved is said also here: it may tell of work that was stopped.
    setTrouble(reply.error.code === "UNREACHABLE" ? noAnswer : reply.error.message);
    if (movedSince(reply.error.code)) askAbout(session.id);
  };
  const one = boxed ? list.data?.find(item => item.id === asked) : undefined;
  return (
    <section aria-label="开满了" className="rounded-lg border border-border">
      <p role="alert" className={`px-3.5 py-3 text-label ${items.length ? "border-b border-border" : ""}`}>{most ? `最多同时开 ${most} 个。` : said}</p>
      {trouble && <NotDone unknown={trouble === noAnswer} className="border-b border-border px-3.5 py-2 text-label">{trouble}</NotDone>}
      {/* Five and a half of them are seen at once: that there are more shows. */}
      <ul className="max-h-[286px] overflow-y-auto">
        {items.map(item => {
          const state = stateOf(item, item.waitingYou || waiting.has(item.sessionId), offline, shortDay(item.lastAt, zone));
          const going = item.state === "ending" || leaving.has(item.id);
          return (
            <li key={item.id} className="flex h-12 items-center gap-3 border-b border-border pr-3.5 last:border-b-0">
              <button type="button" onClick={() => onOpen(item.id)} className="flex h-full min-w-0 flex-1 items-center gap-3 pl-3.5 text-left hover:bg-selected">
                <span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${state.dot}`} />
                <span className="min-w-[6em] flex-1 truncate">{item.title}</span>
                <What session={item} className="min-w-0 overflow-hidden whitespace-nowrap empty:hidden" />
                <span className={`w-[64px] flex-none text-right text-label ${state.sideClass ?? "text-text-secondary"}`}>{going ? "正在结束" : state.side}</span>
              </button>
              {/* One that is still being made cannot be ended; one that is ending and says why it is stuck can be asked about again. */}
              <Button type="button" variant="secondary" size="compact" aria-label={`结束：${item.title}`} disabled={offline || item.state === "preparing" || !!looking || going && !item.problem}
                onClick={() => void (item.state === "ending" ? askAbout(item.id) : end(item))}>结束</Button>
            </li>
          );
        })}
      </ul>
      {one && <EndDialog session={one} working={one.activity === "working" || !!one.helpersAtWork} onClose={() => setBoxed(false)} onSent={() => watched.current.add(one.id)} onDone={left} />}
    </section>
  );
}
