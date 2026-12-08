// 团队现在: the small card at the foot of 今天's inner rail (design drawing TodayE). It answers "is the team moving, and does anyone wait for me" in one
// glance and leads to 统筹安排. It reads the agent directory under the same key as 统筹安排, so the two share one answer; a directory that was not read is
// said as such, never as an empty team.
import { AgentAvatar, Chip, cardSurface, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { useDuties } from "../../shared/duties";
import { useProjectQuery } from "../../shared/query";
import { sessionClient } from "../../shared/sessionClient";
import { href } from "../../shared/ui/shared";
import { agentLook, presenceGroupOf } from "./agentLook";
import { isLeaderSession } from "./arrangementModel";
import { staleLabel } from "./arrangementPresentation";
import { presenceCounts, teamNowChip, teamNowLine } from "./teamNowPresentation";
import { useAgentStatusOf } from "./useAgentStatusOf";
import { readSessionDirectoryPages } from "./useSessionDirectoryGroup";

const shown = 6;
const order = { running: 0, waiting: 1, idle: 2, other: 3 } as const;

/** `heldSessionIds`: the agents a provider hold stops now (the bar above every page counts the same). When they are the whole team the chip says so. */
export function TeamNowCard({ projectId, token, onNavigate, heldSessionIds }: { projectId: string; token: string; onNavigate(): void; heldSessionIds?: readonly string[] | undefined }) {
  // The same key and reader as 统筹安排 (ArrangementPage): one cache entry for both.
  const read = useProjectQuery(projectId, ["arrangement", "agents"], signal => readSessionDirectoryPages(sessionClient(token, projectId), "current", "", 10, signal));
  const status = useAgentStatusOf(projectId);
  const duties = useDuties(projectId);
  const agents = read.data?.items ?? null;
  const counts = agents ? presenceCounts(agents.map(session => status.statusOf(session).kind)) : null;
  // Leader first, then who runs, who waits for the reader, who is free.
  const sorted = agents ? [...agents].sort((a, b) => Number(isLeaderSession(b)) - Number(isLeaderSession(a))
    || order[presenceGroupOf(status.statusOf(a).kind)] - order[presenceGroupOf(status.statusOf(b).kind)]) : [];
  const waiting = agents?.filter(session => status.statusOf(session).waitingOnMe) ?? [];
  const more = !!read.data?.page.nextCursor;
  // Stopped by a provider hold: every agent read is one the hold stops (the canvas's 全队停着), or only some are.
  const heldHere = agents && heldSessionIds?.length ? agents.filter(session => heldSessionIds.some(id => session.key === `owned:${id}`)).length : 0;
  const stopped = heldHere > 0 && !counts?.running ? (agents && !more && heldHere === agents.length ? "全队停着" : `${heldHere} 个停着`) : null;
  // A reread that failed keeps the earlier answer on screen: the card says it is the earlier one, as 统筹安排 does.
  const stale = read.isError && !!read.data;
  const said = teamNowLine(!agents ? (read.isError ? { state: "failed", error: errorText(read.error) } : { state: "loading" })
    : { state: "ready", counts: counts!, waiting: waiting.map(agentDisplayName), more, stale }, staleLabel);
  return <a href={href(projectId, "arrangement")} onClick={onNavigate} data-team-now="" aria-label={`团队现在：${said} 去统筹安排`} data-stale={stale ? "" : undefined}
    className={cn(cardSurface, "flex flex-col gap-2 p-3 outline-none hover:border-line-strong focus-visible:shadow-[var(--focus-ring)]")}>
    <span className="flex items-center justify-between gap-2">
      <span className="text-label font-semibold text-foreground">团队现在</span>
      {counts && counts.total > 0 && (stopped ? <Chip tone="blocked" data-team-stopped="">{stopped}</Chip> : <Chip tone={counts.running ? "running" : "idle"}>{teamNowChip(counts, more)}</Chip>)}
    </span>
    {sorted.length > 0 && <span className="flex items-center" aria-hidden="true">
      {sorted.slice(0, shown).map((session, index) => { const look = agentLook(session, duties.toneOf);
        // As the drawing overlaps them: 8px under the one before, each ringed in the card's colour so the edges stay apart.
        return <AgentAvatar key={session.key} glyph={look.glyph} tone={look.tone} shape={look.shape} ground="card" size={28} className={cn("ground-ring", index > 0 && "-ml-2")} />; })}
      {sorted.length > shown && <span className="ml-2 font-numeric text-label font-semibold tabular-nums text-text-secondary">+{sorted.length - shown}</span>}
    </span>}
    <span className="text-caption text-muted-foreground [overflow-wrap:anywhere]" role={agents ? undefined : "status"}>{said}</span>
  </a>;
}
