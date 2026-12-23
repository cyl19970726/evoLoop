/**
 * 团队 in the sidebar. THE ONE PLACE TO CHANGE when the seat interface is in (docs/architecture/agent-seats.md): `readTeam` then maps
 * GET /seats to one row per seat with `chat: { seatId }`. The pages do not change: they pass `TeamMember.chat` on and never look inside.
 *
 * Until then a row is a role with an open Session. Which of several Sessions is "the" agent is not recorded anywhere; the one that moved
 * last is taken. That is a stand-in, not a rule.
 */
import type { Page } from "@evoloop/contracts";
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { ObservedSession, SessionDirectory } from "@evoloop/contracts/session-observation";
import type { WorkBoardSession, WorkBoardSnapshot } from "@evoloop/contracts/work-board";
import type { TeamMember, TeamView } from "../shared/team";
import { projectPath, type Api } from "./api";

/** The states of the event stream, from the board: it carries the recovery gate, which the Session directory does not. Same order of questions as the stream. */
export function stateOnBoard(session: Pick<WorkBoardSession, "state" | "current" | "health">): ProjectSessionState {
  if (session.state === "closed") return "closed";
  if (session.state === "reserved" || session.state === "creating") return "starting";
  if (session.state === "unknown") return "unknown";
  if (session.health.recoveryGate === "blocked") return "blocked";
  return session.current ? "working" : "idle";
}

/** Every page: a list cut short would leave agents out without a word. The bound only stops a cursor that goes round. */
const maxPages = 200;
async function pages<T, P extends { items: T[]; nextCursor: string | null }>(read: (cursor: string) => Promise<P>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = "";
  for (let page = 0; cursor !== null; page += 1) {
    if (page === maxPages) throw new Error("团队没有读全");
    const answer: P = await read(cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
    items.push(...answer.items); cursor = answer.nextCursor;
  }
  return items;
}

export async function readTeam(api: Api, projectId: string): Promise<TeamView> {
  const [roles, sessions, board] = await Promise.all([
    pages<RoleRecord, Page<RoleRecord>>(cursor => api.read(projectPath(projectId, `/roles?limit=100${cursor}`))),
    pages<ObservedSession, SessionDirectory>(cursor => api.read(projectPath(projectId, `/session-work?limit=50&membership=current${cursor}`))),
    api.read<WorkBoardSnapshot>(projectPath(projectId, "/work-board")),
  ]);
  return teamOf(roles, sessions, board.sessions);
}

export function teamOf(roles: RoleRecord[], sessions: ObservedSession[], board: WorkBoardSession[]): TeamView {
  const states = new Map(board.map(session => [session.sessionId, stateOnBoard(session)]));
  const members: TeamMember[] = [];
  // The list keeps one order: the lead first, the others as they were registered. The service lists roles by their random IDs.
  const lead = (role: RoleRecord) => role.proposal.templateKey === "lead" ? 0 : 1;
  const ordered = [...roles].sort((a, b) => lead(a) - lead(b) || String(a.createdAtUtc ?? "").localeCompare(String(b.createdAtUtc ?? "")) || a.id.localeCompare(b.id));
  for (const role of ordered) {
    if (role.state !== "active" && role.state !== "trial") continue;
    const open = sessions
      .filter(session => session.target.kind === "owned" && session.runtimeState !== "closed" && session.roles.some(item => item.id === role.id))
      .sort((a, b) => (b.lastProgressAt ?? "").localeCompare(a.lastProgressAt ?? "") || a.key.localeCompare(b.key));
    const main = open[0];
    const id = (session: ObservedSession) => session.key.slice("owned:".length);
    members.push({ id: role.id, name: role.proposal.title, roleId: role.id, chat: main ? { sessionKey: main.key } : null,
      sessionId: main ? id(main) : null, state: main ? states.get(id(main)) ?? null : null, sessionIds: open.map(id) });
  }
  return { members };
}

/** The list after one Session changed state; null when the list itself has to be read again (a new or ended Session). */
export function withSessionState(team: TeamView, sessionId: string, state: ProjectSessionState): TeamView | null {
  if (state === "closed" || !team.members.some(member => member.sessionIds.includes(sessionId))) return null;
  return { members: team.members.map(member => member.sessionId === sessionId ? { ...member, state } : member) };
}
