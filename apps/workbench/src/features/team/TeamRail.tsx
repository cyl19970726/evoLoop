// The sidebar's list on 团队 (canvas board ShellTeam): the people by duty, business duties first, each with its state dot and, when something is wrong,
// a few words in the waiting colour (闲了 2 天, 停住了). Past eight people it lists the duties only (人多了: 侧栏不列全部的人), each with how many people
// it has. It reads the same agent directory, duties and usage keys as the page, so the two never disagree.
import { AgentAvatar, IdentityAvatar, cn, type AgentPresence } from "@evoloop/ui";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { useDuties } from "../../shared/duties";
import { useProjectQuery } from "../../shared/query";
import { sessionClient } from "../../shared/sessionClient";
import { href } from "../../shared/routes";
import { identityLook, isLeaderSession, readSessionDirectoryPages, sessionHref, useAgentStatusOf, useUsageRead } from "../sessions";
import { groupPeople, idleFlagMs, openAllUpTo, personState, spanText, usedUntil, type PersonState } from "./teamModel";

const presence: Record<PersonState, AgentPresence | undefined> = { doing: "running", idle: "idle", stopped: "stopped", waiting: "waiting", unknown: undefined };
const groupTitle = "m-0 flex h-6 items-center px-2.5 text-caption font-medium tracking-[0.04em] text-muted-foreground";
const row = "flex h-8 min-w-0 items-center gap-2.5 rounded-md px-2.5 text-small text-text-secondary no-underline outline-none hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)]";

/** Days only past a day, so the rail's note stays short: 闲了 2 天. */
const idleNote = (ms: number) => `闲了 ${spanText(ms).split(" ").slice(0, 2).join(" ")}`;

export function TeamRail({ projectId, token, onNavigate }: { projectId: string; token: string; onNavigate(): void }) {
  const read = useProjectQuery(projectId, ["arrangement", "agents"], signal => readSessionDirectoryPages(sessionClient(token, projectId), "current", "", 10, signal));
  const duties = useDuties(projectId);
  const status = useAgentStatusOf(projectId);
  const usage = useUsageRead(projectId, token);
  if (!read.data) return <p className={cn(groupTitle, "h-auto")} role="status">{read.isError ? "智能体名单这次没有读到" : "正在读取团队…"}</p>;
  const now = Date.now();
  const groups = groupPeople({ sessions: read.data.items, kindOf: session => status.statusOf(session).kind, tasksOf: () => [], unassigned: [], roles: duties.roles,
    usedToday: new Map(), usedUntil: usage.data ? usedUntil(usage.data) : undefined, isLeader: isLeaderSession, nameOf: session => agentDisplayName(session), now })
    .filter(group => group.people.length);
  const people = groups.flatMap(group => group.people);
  const dutiesOnly = people.length > openAllUpTo;
  return <nav aria-label="团队里的人" data-team-rail="" className="flex min-w-0 flex-col gap-0.5">
    {(["business", "system"] as const).map(layer => { const inLayer = groups.filter(group => group.layer === layer); if (!inLayer.length) return null;
      return <div key={layer} className="flex flex-col gap-0.5">
        <p className={groupTitle}>{layer === "business" ? "业务职责" : "系统职责"}</p>
        {dutiesOnly ? inLayer.map(group => { const look = duties.lookOf(group.id); const wrong = group.people.filter(person => person.flagged).length; const own = group.people[0] ? identityLook(group.people[0].session) : null;
          return <a key={group.id ?? group.name} href={group.id ? `${href(projectId, "roles")}?role=${encodeURIComponent(group.id)}` : href(projectId, "team")} onClick={onNavigate} className={row}>
            {own ? <IdentityAvatar color={own.color} mark={own.mark} ground="shell" size={22} /> : <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} size={22} />}
            <span className="min-w-0 flex-1 truncate">{group.name}</span>
            <span className={cn("shrink-0 text-caption", wrong ? "text-warning" : "text-muted-foreground")}>{wrong ? `${wrong} 个出状况` : `${group.people.length} 人`}</span>
          </a>; })
          : inLayer.flatMap(group => group.people).map(person => { const look = identityLook(person.session); const state = personState(status.statusOf(person.session).kind);
            const note = state === "stopped" ? "停住了" : person.idleMs !== null && person.idleMs > idleFlagMs ? idleNote(person.idleMs) : null;
            return <a key={person.key} href={sessionHref(projectId, person.key)} onClick={onNavigate} className={row} data-team-rail-person={person.name}>
              <IdentityAvatar color={look.color} mark={look.mark} presence={presence[state]} ground="shell" size={22} />
              <span className="min-w-0 flex-1 truncate">{person.name}</span>
              {note && <span className={cn("shrink-0 text-caption", state === "stopped" ? "text-destructive" : "text-warning")}>{note}</span>}
            </a>; })}
      </div>; })}
    {read.data.page.nextCursor && <p className={cn(groupTitle, "h-auto")}>只列了已读到的 {people.length} 个</p>}
    {!people.length && <p className={cn(groupTitle, "h-auto")}>项目里还没有智能体</p>}
  </nav>;
}

/** What the 团队 entry says after its name: 停着 when a provider hold stops someone (the shell passes it), else 都闲着 / 3 个正在做. */
export function useTeamEntryWord(projectId: string, token: string): string | null {
  const read = useProjectQuery(projectId, ["arrangement", "agents"], signal => readSessionDirectoryPages(sessionClient(token, projectId), "current", "", 10, signal));
  const status = useAgentStatusOf(projectId);
  if (!read.data?.items.length) return null;
  const states = read.data.items.map(session => personState(status.statusOf(session).kind));
  const doing = states.filter(state => state === "doing").length;
  if (doing) return `${doing} 个正在做`;
  return states.every(state => state === "idle") ? "都闲着" : null;
}
