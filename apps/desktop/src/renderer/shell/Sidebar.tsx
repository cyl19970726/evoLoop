import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { ConfirmDialog, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@evoloop/ui";
import { useTrust } from "../pages/trust";
import { sessionsWaitingForYou, type TeamMember } from "../../shared/team";
import { openCount } from "../../shared/goal-map";
import type { AppView, SignOut } from "../../shared/bridge";
import { ask, useLink, useResource, useResources, useSpace, useZone } from "../data/hooks";
import { sinceStop } from "../../shared/waiting";
import { shortDay } from "../../shared/day";
import { unreadReply } from "../../shared/replied";
import { LineIcon } from "./icons";
import { LinkLine } from "./LinkLine";
import { cameFrom, places, samePlace, type Place } from "./places";
import { useStops } from "../pages/today/useStops";
import { useForYou } from "../pages/today/useForYou";
import { memberNow, triesAt, waitingForYou } from "./state";
import { returns, useOwnState } from "./useOwnState";
import { useUntil } from "./useUntil";
import { useCounting, useSide } from "./side";
import { Divider } from "./Divider";
import { sideLeast, sideRoom, sideShown, useOfWindow, useWidths } from "./widths";
import { onTheWay, shortened, toldApart } from "./apart";
import { choose, looks, useLook } from "./look";

function Row({ here, onOpen, mark, name, told, side, sideClass = "text-text-secondary", title, fresh }:
  { here: boolean; onOpen: () => void; mark: ReactNode; name: string; /** What tells it from another row of the same name. */ told?: string | undefined; side?: ReactNode; sideClass?: string; title?: string | undefined; /** Something new in it. */ fresh?: boolean | undefined }) {
  return (
    <button type="button" aria-current={here ? "page" : undefined} onClick={onOpen} title={title}
      className="selected-mark flex h-8 w-full flex-none items-center gap-2.5 rounded-md px-2.5 text-left text-label text-text-secondary hover:bg-selected-on-shell">
      {mark}
      {!told ? <span className={`min-w-0 flex-1 truncate${fresh ? " font-semibold text-foreground" : ""}`}>{name}</span> :
        <span className={`flex min-w-0 flex-1 items-center${fresh ? " font-semibold text-foreground" : ""}`}>
          {/* The name gives way first: what tells two rows apart is cut only where hardly any of the name is left. */}
          <span className="min-w-[2em] shrink-[10000] truncate">{name}</span><span className="min-w-0 truncate whitespace-pre"> · {told}</span>
        </span>}
      {side !== undefined && <span className={`flex-none text-caption font-normal ${sideClass}`}>{side}</span>}
    </button>
  );
}

function MemberRow({ member, waiting, own, returning, offline, here, onOpen }: { member: TeamMember; waiting: Set<string>; /** Sessions the one here stopped. */ own: ReadonlySet<string>; returning: ReadonlySet<string>; offline: boolean; here: boolean; onOpen: () => void }) {
  const { asks, stuck, coming, word, dot } = memberNow(member, waiting, own, offline, returning), zone = useZone();
  useUntil(member.retryAt);
  const side = asks ? <>{word && <span className="sr-only">{word}，</span>}{waitingForYou.word}</> : !stuck && member.sessionIds.length > 1 && !(member.chat && "seatId" in member.chat) ? `${member.sessionIds.length} 个` : word;
  return <Row here={here} onOpen={onOpen} name={member.name} side={side} sideClass={asks ? "text-warning" : undefined} title={coming ? triesAt(member.retryAt, zone) : undefined}
    mark={<span aria-hidden="true" className={`mx-[1px] size-1.5 flex-none rounded-full ${dot}`} />} />;
}

/** Of those the team says are stopped, the Sessions that are coming back. */
function useReturning(members: readonly TeamMember[]): ReadonlySet<string> {
  const held = members.flatMap(member => member.state === "blocked" && member.sessionId ? [member.sessionId] : []), reads = useResources("recovery", held);
  return new Set(held.filter(id => returns(sinceStop(reads.get(id)))));
}

/** The new session, from anywhere: the button and ⌘N. */
function NewSession({ here, onOpen }: { here: boolean; onOpen: () => void }) {
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "n" || document.querySelector("[role=dialog],[role=alertdialog]")) return;
      event.preventDefault();
      onOpen();
    };
    window.addEventListener("keydown", pressed);
    return () => window.removeEventListener("keydown", pressed);
  }, [onOpen]);
  return (
    <button type="button" aria-current={here ? "page" : undefined} aria-keyshortcuts="Meta+N" onClick={onOpen}
      className="flex h-8 min-w-0 flex-1 items-center justify-center gap-2 rounded-md border border-line-strong text-label hover:bg-selected-on-shell">
      <LineIcon name="plus" size={16} />新会话<span aria-hidden="true" className="text-caption text-muted-foreground">⌘N</span>
    </button>
  );
}

/** A row of the side and the line between two of them. */
const rowPitch = 33;
/** The height there is for the list of one's own sessions: what the team below leaves of the two together. */
function useRoom(): [(element: HTMLElement | null) => void, (element: HTMLElement | null) => void, number | null] {
  const [whole, holdWhole] = useState<HTMLElement | null>(null), [team, holdTeam] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!whole || !team) return;
    // Less the heading over the list.
    const measure = () => setRoom(Math.max(0, whole.clientHeight - team.offsetHeight - 32));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(whole); observer.observe(team);
    return () => observer.disconnect();
  }, [whole, team]);
  return [holdWhole, holdTeam, room];
}

/**
 * One's own sessions that are still going, and under them, shut until pressed, those put aside. Only whole rows are shown in the room there is, the
 * rest behind one row; what waits for the person, and the one that is open, is never among those.
 */
function OwnSessions({ room, at, waiting, offline, onNew, onOpen }: { room: number | null; at: Place; waiting: Set<string>; offline: boolean; onNew: () => void; onOpen: (id: string) => void }) {
  const list = useResource("ownSessions"), zone = useZone();
  const { keptOpen, seen } = useCounting(list.data, list.freshness === "current"), { change } = useSide();
  const showKept = (open: boolean) => change(now => ({ ...now, keptOpen: open }));
  const putAside = list.data?.filter(item => item.state === "kept") ?? [];
  const going = list.data?.filter(item => item.state !== "kept" && item.state !== "ended") ?? [];
  // Only rows that are there can be taken for each other.
  const shownRows = keptOpen ? [...going, ...putAside] : going, told = toldApart(shownRows), short = shortened(shownRows);
  // Those behind the row, as they were when it was opened: nothing changes places while they are on show.
  const [opened, setOpened] = useState<ReadonlySet<string> | null>(null);
  const stateOf = useOwnState(going);
  const rows = going.map(item => {
    const state = stateOf(item, item.waitingYou || waiting.has(item.sessionId), offline, shortDay(item.lastAt, zone), !!seen && unreadReply(item.repliedAt, seen[item.id]));
    const here = samePlace(at, { kind: "session", id: item.id, from: at });
    return { item, state, here, stays: here || state.side === waitingForYou.word };
  });
  const fit = room === null ? rows.length : Math.floor((room + 1) / rowPitch) - (putAside.length ? 1 : 0);
  let spare = rows.length > fit ? fit - 1 - rows.filter(row => row.stays).length : rows.length;
  const first: typeof rows = [], more: typeof rows = [];
  for (const row of rows) ((opened ? !opened.has(row.item.id) : row.stays || spare-- > 0) ? first : more).push(row);
  if (opened && !more.length) setOpened(null);
  const draw = ({ item, state, here }: (typeof rows)[number]) => (
    <Row key={item.id} here={here} onOpen={() => onOpen(item.id)} name={short.get(item.id) ?? item.title} told={told.get(item.id)} title={onTheWay(item)} side={state.side} sideClass={state.sideClass} fresh={"fresh" in state && state.fresh}
      mark={<span aria-hidden="true" className={`mx-[1px] size-1.5 flex-none rounded-full ${state.dot}`} />} />
  );
  return (
    <div className="flex min-h-0 flex-none flex-col">
      <div className="flex h-8 flex-none items-center justify-between px-2.5">
        <h2 className="text-label font-semibold text-muted-foreground">我的会话</h2>
        <button type="button" aria-label="开一个会话" onClick={onNew} className="-mr-1.5 flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-selected-on-shell"><LineIcon name="plus" size={16} /></button>
      </div>
      <nav aria-label="我的会话" className="flex min-h-0 flex-col gap-px overflow-y-auto" style={{ maxHeight: room ?? undefined }}>
        {/* One list, so that a row keeps its place in the page, and the keyboard with it, wherever it stands. */}
        {[...first.map(draw), ...more.length ? [(
          <button key="more" type="button" aria-expanded={!!opened} onClick={() => setOpened(opened ? null : new Set(more.map(row => row.item.id)))}
            className="flex h-8 w-full flex-none items-center gap-2.5 rounded-md px-2.5 text-left text-label text-text-secondary hover:bg-selected-on-shell">
            {opened ? <ChevronDown aria-hidden="true" size={16} className="-mx-1 flex-none" /> : <ChevronRight aria-hidden="true" size={16} className="-mx-1 flex-none" />}
            <span className="min-w-0 flex-1 truncate">还有 {more.length} 个</span>
          </button>
        )] : [], ...opened ? more.map(draw) : []]}
        {putAside.length > 0 && (
          <button type="button" aria-expanded={keptOpen} onClick={() => showKept(!keptOpen)}
            className="flex h-8 w-full flex-none items-center gap-2.5 rounded-md px-2.5 text-left text-label text-text-secondary hover:bg-selected-on-shell">
            {keptOpen ? <ChevronDown aria-hidden="true" size={16} className="-mx-1 flex-none" /> : <ChevronRight aria-hidden="true" size={16} className="-mx-1 flex-none" />}
            <span className="min-w-0 flex-1 truncate">先留着</span>
            <span className="flex-none text-caption">{putAside.length} 个</span>
          </button>
        )}
        {keptOpen && putAside.map(item => (
          <div key={item.id} className="flex flex-none flex-col pl-3.5">
            <Row here={samePlace(at, { kind: "session", id: item.id, from: at })} onOpen={() => onOpen(item.id)} name={short.get(item.id) ?? item.title} told={told.get(item.id)} title={onTheWay(item)} side={shortDay(item.lastAt, zone)}
              mark={<span aria-hidden="true" className="mx-[1px] size-1.5 flex-none rounded-full border border-muted-foreground" />} />
          </div>
        ))}
        {!list.data && list.error && <p role="status" className="px-2.5 text-label text-text-secondary">会话没读到</p>}
      </nav>
    </div>
  );
}

/** What goes with signing out, said before it is done. */
export const goes = ({ unsent, unreadable, with: names, others }: SignOut): string => [
  unsent && (names ? `跟${names.join("、")}说的话没发出去，或不知道发到没有，一共 ${unsent} 段。` : `还有 ${unsent} 段话没发出去，或不知道发到没有。`),
  unreadable && "有一份以前存的内容现在读不出来，里面可能也有没发的话。", (unsent || unreadable) && "退出后都会删掉。",
  others && `${others.map(title => `「${title}」`).join("、")}用的是同一个登录，也会一起退出。`].filter(Boolean).join("");

export function Sidebar({ app, place, onPlace, onOpenSession, onSearch, onAdd }: {
  app: AppView; place: Place; onPlace: (place: Place) => void; onOpenSession: (id: string) => void; onSearch: (trigger: HTMLButtonElement) => void; onAdd: () => void;
}) {
  const space = useSpace(), link = useLink(), look = useLook();
  const [holdBoth, holdTeam, room] = useRoom();
  const [widths, setWidths, saveWidths] = useWidths(), column = useRef<HTMLElement>(null);
  const shown = useOfWindow(width => sideShown(widths.side, width));
  // Nothing of one's own sessions is drawn unless the service says this identity may have them.
  const own = useResource("ownOptions").data?.allowed === true;
  const offline = link.state === "offline" || link.state === "stopped";
  const newSession = useCallback(() => onPlace({ kind: "new-session" }), [onPlace]);
  const decisions = useResource("decisions"), team = useResource("team");
  const waiting = sessionsWaitingForYou(decisions.data), { own: ownStops } = useStops(), returning = useReturning(team.data?.members ?? []);
  // Not finished yet. No number when it could not be read, or was read long ago, or not whole.
  const map = useResource("goalMap"), mapOld = useTrust(map) === "old", mapped = !mapOld && map.data ? openCount(map.data) : null;
  const forYou = useForYou();
  // On a Task's page, the place it was opened from stays marked.
  const at = cameFrom(place);
  const numbers = { today: forYou ?? 0, goals: mapped ?? 0, docs: 0, team: 0, schedule: 0 };
  const [asked, setAsked] = useState<SignOut | null>(null);
  const logout = async (discardUnsent: boolean) => {
    const reply = await ask("account.logout", { spaceId: space.id, discardUnsent });
    if (reply.ok && !reply.value.signedOut) setAsked(reply.value);
  };
  return (
    <>
    <aside ref={column} aria-label="项目导航" style={{ width: shown }} className="shell-ground flex h-full flex-none flex-col border-r border-border bg-sunken px-2.5 pb-2.5">
      <div className="window-drag -mx-2.5 h-12 flex-none" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex h-8 flex-none items-center gap-2 rounded-md px-2.5 text-left font-semibold hover:bg-selected-on-shell">
            <span className="min-w-0 flex-1 truncate">{space.projectTitle}</span>
            <span className="text-muted-foreground"><LineIcon name="down" size={16} /></span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[228px]">
          {/* The open project's number is the one beside 今天 itself. */}
          {app.spaces.map(item => ({ ...item, waits: item.id === space.id ? forYou : app.waiting[item.id] })).map(item => (
            <DropdownMenuItem key={item.id} onSelect={() => void ask("space.select", { spaceId: item.id })}>
              <span className="min-w-0 flex-1 truncate">{item.projectTitle}</span>
              <span className="max-w-[128px] truncate text-caption text-muted-foreground">{new URL(item.origin).host}</span>
              {!!item.waits && <span aria-label={`${item.waits} 件等你`} className="flex-none text-caption text-warning">{item.waits}</span>}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onAdd}>连接另一个服务</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="mt-1.5 flex justify-end gap-2">
        {own && <NewSession here={at.kind === "new-session"} onOpen={newSession} />}
        <button type="button" aria-label="搜索项目" aria-keyshortcuts="Meta+K" aria-haspopup="dialog" title="搜索项目 ⌘K" onClick={event => onSearch(event.currentTarget)}
          className="flex size-8 flex-none items-center justify-center rounded-md border border-line-strong text-muted-foreground hover:bg-selected-on-shell hover:text-foreground">
          <LineIcon name="search" />
        </button>
      </div>

      <nav aria-label="入口" className="flex flex-none flex-col gap-px pt-1.5">
        {places.map(item => (
          <Row key={item.kind} here={at.kind === item.kind} onOpen={() => onPlace({ kind: item.kind })} name={item.name} mark={<LineIcon name={item.icon} />}
            side={numbers[item.kind] || undefined} />
        ))}
      </nav>

      {/* The team takes what it needs, at most half; the rest is for one's own sessions. */}
      <div ref={holdBoth} className="mt-2 flex min-h-0 flex-1 flex-col">
        {own && <OwnSessions room={room} at={at} waiting={waiting} offline={offline} onNew={newSession} onOpen={onOpenSession} />}
        <div ref={holdTeam} className={`flex min-h-0 flex-col pt-2 ${own ? "max-h-[50%] flex-none" : "flex-1"}`}>
          <h2 className="flex h-8 flex-none items-center px-2.5 text-label font-semibold text-muted-foreground">团队</h2>
          <nav aria-label="团队" className="flex min-h-0 flex-col gap-px overflow-y-auto">
            {team.data?.members.map(member => (
              <MemberRow key={member.id} member={member} waiting={waiting} own={ownStops} returning={returning} offline={offline} here={samePlace(at, { kind: "agent", id: member.id })} onOpen={() => onPlace({ kind: "agent", id: member.id })} />
            ))}
            {!team.data && team.error && <p role="status" className="px-2.5 text-label text-text-secondary">团队没读到</p>}
          </nav>
        </div>
      </div>

      <LinkLine link={link} headed={at.kind === "agent"} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex h-8 flex-none items-center gap-2 rounded-md px-2.5 text-left text-label text-text-secondary hover:bg-selected-on-shell">
            <span className="min-w-0 flex-1 truncate">{space.actorId}</span>
            <LineIcon name="more" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="top" className="w-[228px]">
          <DropdownMenuLabel>{new URL(space.origin).host}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>外观</DropdownMenuLabel>
          {looks.map(([value, words]) => (
            <DropdownMenuItem key={value} role="menuitemradio" aria-checked={look === value} onSelect={() => choose(value)}>
              <span className="flex w-4 flex-none justify-center">{look === value && <Check size={16} aria-hidden="true" />}</span>
              <span className="flex-1">{words}</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void logout(false)}>退出登录</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog open={asked !== null} title="退出登录？" description={asked ? goes(asked) : ""} confirmLabel={asked && (asked.unsent || asked.unreadable) ? "退出并删掉" : "一起退出"} danger
        onConfirm={() => { setAsked(null); void logout(true); }} onCancel={() => setAsked(null)} />
    </aside>
    <Divider label="拖左边栏的宽窄" measure={() => column.current!.offsetWidth} range={() => [sideLeast, sideRoom(window.innerWidth, shown)]} words={at => `左边栏 ${at}`}
      onMove={at => setWidths({ side: at })} onDone={saveWidths} onReset={() => { setWidths({ side: null }); saveWidths(); }} />
    </>
  );
}
