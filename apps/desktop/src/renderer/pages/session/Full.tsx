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
import { ownState } from "../../shell/state";
import { useFloating } from "../scene/cover";
import { askToEnd, EndDialog, movedSince } from "./EndDialog";

/** Ending it would take away nothing that is not kept elsewhere, and interrupt nothing. What could not be read is not taken for there being none. */
function nothingToLose(session: OwnSession, stands: Ending): boolean {
  if (session.helpersAtWork || session.activity === "working" || session.activity === "starting" || session.activity === "unknown") return false;
  const code = !!session.repository && session.state !== "failed";
  if (code && (!stands.changes || stands.unbranched === undefined || !stands.ignored)) return false;
  // A terminal that is open is closed by it, and what runs there with it.
  if (stands.terminals.length || stands.unread?.includes("terminals")) return false;
  return !stands.changes?.files && !stands.unpushed && !stands.unbranched && stands.unsent?.length === 0
    && !stands.ignored?.names.length && !stands.ignored?.more && !stands.ignored?.partial?.length && !stands.repositories?.length && !stands.submoduleCommits?.length;
}

/** How much a session has changed, or how it works where it changes nothing. */
export function What({ session, className }: { session: OwnSession; className: string }) {
  return (
    <span className={`flex w-[150px] items-center gap-2 text-label text-text-secondary ${className}`}>
      {session.changes?.files ? <><span>{session.changes.files} 个文件</span><span className="text-[var(--role-green)]">+{session.changes.added}</span><span className="text-destructive">−{session.changes.removed}</span></>
        : session.mode === "look" ? "只看代码" : session.mode === "talk" ? "只聊" : ""}
    </span>
  );
}

export function Full({ said, onOpen, onRoom }: { said: string; onOpen: (id: string) => void; onRoom: () => void }) {
  const { id: spaceId } = useSpace(), link = useLink(), list = useResource("ownSessions"), decisions = useResource("decisions"), zone = useZone();
  const offline = link.state === "offline" || link.state === "stopped", waiting = sessionsWaitingForYou(decisions.data);
  // Asked to end from here and not gone yet, each by the version it was left at: one that comes back open with a later one was not ended.
  const [leaving, setLeaving] = useState<ReadonlyMap<string, number>>(new Map());
  const [looking, setLooking] = useState<string | null>(null), [asked, setAsked] = useState<string | null>(null), [boxed, setBoxed] = useFloating();
  const [trouble, setTrouble] = useState<string | null>(null);
  // Said once for what was pressed: the box, its answer and the list may each tell of the same place.
  const here = useRef(true), told = useRef(false);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const room = () => { if (!here.current || told.current) return; told.current = true; setLeaving(new Map()); onRoom(); };

  useEffect(() => {
    if (!leaving.size || !list.data) return;
    const left = new Map(leaving);
    for (const [id, version] of leaving) {
      const now = list.data.find(item => item.id === id);
      if (!now || !holdsSlot(now.state)) return room();
      if (now.state === "open" && now.version > version) { left.delete(id); setTrouble(now.problem ?? "没结束掉，再点一次。"); }
    }
    if (left.size !== leaving.size) setLeaving(left);
  });

  const items = (list.data ?? []).filter(item => holdsSlot(item.state)).sort((a, b) => a.lastAt.localeCompare(b.lastAt));
  const askAbout = (id: string) => { told.current = false; setAsked(id); setBoxed(true); };
  const left = (after: OwnSession) => { if (holdsSlot(after.state)) setLeaving(was => new Map(was).set(after.id, after.version)); else room(); };
  const end = async (session: OwnSession) => {
    told.current = false; setLooking(session.id); setTrouble(null);
    const read = await ask("own.ending", { spaceId, id: session.id });
    if (!here.current) return;
    // Where it cannot be told what stands, the box says why and reads it again.
    if (!read.ok || !nothingToLose(session, read.value)) { setLooking(null); return askAbout(session.id); }
    const reply = await askToEnd(spaceId, session, "plain", { stands: read.value, version: session.version });
    if (!here.current) return;
    setLooking(null);
    if (reply.ok) return left(reply.value);
    if (movedSince(reply.error.code)) return askAbout(session.id);
    setTrouble(reply.error.code === "UNREACHABLE" ? noAnswer : reply.error.message);
  };
  const one = boxed ? list.data?.find(item => item.id === asked) : undefined;
  // Closed, also where no answer came: what has let go of its place by then has made room.
  const close = () => {
    setBoxed(false);
    const now = list.data?.find(item => item.id === asked);
    if (now && !holdsSlot(now.state)) room();
  };

  return (
    <section aria-label="开满了" className="rounded-[10px] border border-border">
      <p role="alert" className={`px-3.5 py-3 text-label ${items.length ? "border-b border-border" : ""}`}>{said}</p>
      {trouble && <NotDone unknown={trouble === noAnswer} className="border-b border-border px-3.5 py-2 text-label">{trouble}</NotDone>}
      {/* Five and a half of them are seen at once: that there are more shows. */}
      <ul className="max-h-[286px] overflow-y-auto">
        {items.map(item => {
          const state = ownState(item, item.waitingYou || waiting.has(item.sessionId), offline, shortDay(item.lastAt, zone));
          const going = item.state === "ending" || leaving.has(item.id);
          return (
            <li key={item.id} className="flex h-[52px] items-center gap-3 border-b border-border pr-3.5 last:border-b-0">
              <button type="button" onClick={() => onOpen(item.id)} className="flex h-full min-w-0 flex-1 items-center gap-3 pl-3.5 text-left hover:bg-selected">
                <span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${state.dot}`} />
                <span className="min-w-[6em] flex-1 truncate">{item.title}</span>
                <What session={item} className="min-w-0 overflow-hidden whitespace-nowrap" />
                <span className={`w-[64px] flex-none text-right text-label ${state.sideClass ?? "text-text-secondary"}`}>{going ? "正在结束" : state.side}</span>
              </button>
              {/* One that is still being made cannot be ended; one that is ending and says why it is stuck can be asked about again. */}
              <Button type="button" variant="secondary" size="compact" aria-label={`结束：${item.title}`} disabled={offline || item.state === "preparing" || !!looking || going && !item.problem}
                onClick={() => void (item.state === "ending" ? askAbout(item.id) : end(item))}>结束</Button>
            </li>
          );
        })}
      </ul>
      {one && <EndDialog session={one} working={one.activity === "working" || !!one.helpersAtWork} onClose={close} onDone={left} />}
    </section>
  );
}
