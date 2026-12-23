import { useState, type ReactNode } from "react";
import { ConfirmDialog, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@evoloop/ui";
import { sessionsWaitingForYou, waitingCount, type TeamMember } from "../../shared/team";
import type { AppView } from "../../shared/bridge";
import { ask, useLink, useResource, useSpace } from "../data/hooks";
import { LineIcon } from "./icons";
import { LinkLine } from "./LinkLine";
import { places, samePlace, type Place } from "./places";
import { sessionStates, waitingForYou } from "./state";

function Row({ here, onOpen, mark, name, side, sideClass = "text-text-secondary" }:
  { here: boolean; onOpen: () => void; mark: ReactNode; name: string; side?: ReactNode; sideClass?: string }) {
  return (
    <button type="button" aria-current={here ? "page" : undefined} onClick={onOpen}
      className="selected-mark flex h-8 w-full flex-none items-center gap-2.5 rounded-md px-2.5 text-left text-[13.5px] text-text-secondary hover:bg-selected-on-shell">
      {mark}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {side !== undefined && <span className={`flex-none text-caption font-normal ${sideClass}`}>{side}</span>}
    </button>
  );
}

function MemberRow({ member, waiting, here, onOpen }: { member: TeamMember; waiting: Set<string>; here: boolean; onOpen: () => void }) {
  const asks = member.sessionIds.some(id => waiting.has(id));
  // Two things at once: the dot says whether it is working, the words say whether it waits for you.
  const state = member.state ? sessionStates[member.state] : null;
  // Working and stopped keep their own colour; a resting one that waits for you takes the waiting yellow.
  const dot = asks && member.state !== "working" && member.state !== "blocked" ? waitingForYou.dot : state?.dot ?? "bg-idle";
  const side = asks ? <>{state && <span className="sr-only">{state.word}，</span>}{waitingForYou.word}</> : member.sessionIds.length > 1 && !(member.chat && "seatId" in member.chat) ? `${member.sessionIds.length} 个` : state?.word;
  return <Row here={here} onOpen={onOpen} name={member.name} side={side} sideClass={asks ? "text-warning" : undefined}
    mark={<span aria-hidden="true" className={`mx-[1px] size-1.5 flex-none rounded-full ${dot}`} />} />;
}

export function Sidebar({ app, place, onPlace, onAdd }: { app: AppView; place: Place; onPlace: (place: Place) => void; onAdd: () => void }) {
  const space = useSpace(), link = useLink();
  const decisions = useResource("decisions"), team = useResource("team");
  const waiting = sessionsWaitingForYou(decisions.data);
  const [unsent, setUnsent] = useState(0);
  const logout = async (discardUnsent: boolean) => {
    const reply = await ask("account.logout", { spaceId: space.id, discardUnsent });
    if (reply.ok && !reply.value.signedOut) setUnsent(reply.value.unsent);
  };
  return (
    <aside aria-label="项目导航" className="shell-ground flex h-full w-[248px] flex-none flex-col border-r border-border bg-sunken px-2.5 pb-2.5">
      <div className="window-drag -mx-2.5 h-11 flex-none" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex h-9 flex-none items-center gap-2 rounded-md px-2.5 text-left font-semibold hover:bg-selected-on-shell">
            <span className="min-w-0 flex-1 truncate">{space.projectTitle}</span>
            <span className="text-muted-foreground"><LineIcon name="down" size={14} /></span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[228px]">
          {app.spaces.map(item => (
            <DropdownMenuItem key={item.id} onSelect={() => void ask("space.select", { spaceId: item.id })}>
              <span className="min-w-0 flex-1 truncate">{item.projectTitle}</span>
              <span className="max-w-[128px] truncate text-caption text-muted-foreground">{new URL(item.origin).host}</span>
              {!!app.waiting[item.id] && <span aria-label={`${app.waiting[item.id]} 件等你`} className="flex-none text-caption text-warning">{app.waiting[item.id]}</span>}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onAdd}>连接另一个服务</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <nav aria-label="入口" className="flex flex-none flex-col gap-px pt-1.5">
        {places.map(item => (
          <Row key={item.kind} here={place.kind === item.kind} onOpen={() => onPlace({ kind: item.kind })} name={item.name} mark={<LineIcon name={item.icon} />}
            side={item.kind === "today" && decisions.data ? waitingCount(decisions.data) || undefined : undefined} />
        ))}
      </nav>

      <div className="mt-2 flex min-h-0 flex-1 flex-col">
        <h2 className="flex h-8 flex-none items-center px-2.5 text-label font-medium text-muted-foreground">团队</h2>
        <nav aria-label="团队" className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto">
          {team.data?.members.map(member => (
            <MemberRow key={member.id} member={member} waiting={waiting} here={samePlace(place, { kind: "agent", id: member.id })} onOpen={() => onPlace({ kind: "agent", id: member.id })} />
          ))}
          {!team.data && team.error && <p className="px-2.5 text-label text-text-secondary">{team.error.message}</p>}
        </nav>
      </div>

      <LinkLine link={link} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex h-9 flex-none items-center gap-2 rounded-md px-2.5 text-left text-label text-text-secondary hover:bg-selected-on-shell">
            <span className="min-w-0 flex-1 truncate">{space.actorId}</span>
            <LineIcon name="more" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="top" className="w-[228px]">
          <DropdownMenuLabel>{new URL(space.origin).host}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => void logout(false)}>退出登录</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog open={unsent > 0} title="退出登录？" description={`还有 ${unsent} 段没发出去的话，退出后会删掉。`} confirmLabel="退出并删掉" danger
        onConfirm={() => { setUnsent(0); void logout(true); }} onCancel={() => setUnsent(0)} />
    </aside>
  );
}
