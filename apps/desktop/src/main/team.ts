/**
 * 团队 in the sidebar. A role with seats (docs/architecture/agent-seats.md) has one row for each seat: the chat is the seat's and stays
 * the same conversation when its main Session changes. A role without one has one row for one of its open Sessions. Which one is not
 * recorded anywhere: the one that moved last is taken the first time, and kept until it is closed.
 */
import type { Page } from "@evoloop/contracts";
import type { ProjectSessionState, StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { SeatSummary } from "@evoloop/contracts/seats";
import type { ObservedSession, SessionDirectory, SessionTrouble } from "@evoloop/contracts/session-observation";
import type { WorkBoardSession, WorkBoardSnapshot } from "@evoloop/contracts/work-board";
import type { TeamMember, TeamView } from "../shared/team";
import { troublesNow } from "../shared/troubles";
import { projectPath, ServiceError, type Api } from "./api";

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

/** A service from before seats has none. */
export async function readSeats(api: Api, projectId: string): Promise<SeatSummary[]> {
  try { return await api.read<SeatSummary[]>(projectPath(projectId, "/seats")); }
  catch (error) { if (error instanceof ServiceError && error.status === 404) return []; throw error; }
}

/** Kept beside a saved list. Raise it when who is listed changes, or what is told of each: a list saved by another rule is read again, though the service told of nothing. */
export const teamRule = 5;

/** `before`: the list as this computer has it, for the Sessions already chosen. */
export async function readTeam(api: Api, projectId: string, before: TeamView | null = null): Promise<TeamView> {
  const [roles, sessions, board, seats] = await Promise.all([
    pages<RoleRecord, Page<RoleRecord>>(cursor => api.read(projectPath(projectId, `/roles?limit=100${cursor}`))),
    pages<ObservedSession, SessionDirectory>(cursor => api.read(projectPath(projectId, `/session-work?limit=50&membership=current${cursor}`))),
    api.read<WorkBoardSnapshot>(projectPath(projectId, "/work-board")),
    readSeats(api, projectId),
  ]);
  return teamOf(roles, sessions, board.sessions, seats, before);
}

export function teamOf(roles: RoleRecord[], sessions: ObservedSession[], board: WorkBoardSession[], seats: SeatSummary[] = [], before: TeamView | null = null): TeamView {
  const states = new Map(board.map(session => [session.sessionId, stateOnBoard(session)]));
  const members: TeamMember[] = [];
  // The list keeps one order: the lead first, the others as they were registered. The service lists roles by their random IDs.
  const lead = (role: RoleRecord) => role.proposal.templateKey === "lead" ? 0 : 1;
  const ordered = [...roles].sort((a, b) => lead(a) - lead(b) || String(a.createdAtUtc ?? "").localeCompare(String(b.createdAtUtc ?? "")) || a.id.localeCompare(b.id));
  const id = (key: string) => key.slice("owned:".length);
  const runs = (role: RoleRecord, session: ObservedSession | undefined) => ({ ...session?.runtime ? { runtime: session.runtime } : {}, ...lead(role) === 0 ? { lead: true as const } : {} });
  const wrong = (from: { troubles?: SessionTrouble[] } | undefined) => from?.troubles?.length ? { troubles: from.troubles } : {};
  for (const role of ordered) {
    // A revision not yet decided, or put aside, has an agreed Role read as candidate or deferred: its agents still work and are still spoken to.
    const agreed = !!role.trialStartedAtUtc && (role.state === "candidate" || role.state === "deferred");
    if (role.state !== "active" && role.state !== "trial" && !agreed) continue;
    const own = seats.filter(seat => seat.roleId === role.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.seatId.localeCompare(b.seatId));
    const open = sessions
      .filter(session => session.target.kind === "owned" && session.runtimeState !== "closed" && session.roles.some(item => item.id === role.id))
      .sort((a, b) => (b.lastProgressAt ?? "").localeCompare(a.lastProgressAt ?? "") || a.key.localeCompare(b.key));
    for (const seat of own) {
      const current = seat.current?.sessionId ?? null;
      // With one seat, what the Sessions before still ask is this agent's: it stays on its page after a change of main Session.
      const before = own.length === 1 ? open.map(session => id(session.key)).filter(session => session !== current) : [];
      members.push({ id: seat.seatId, name: seat.name, roleName: role.proposal.title, roleId: role.id, chat: { seatId: seat.seatId }, sessionId: current, state: current ? states.get(current) ?? null : null,
        sessionIds: [...current ? [current] : [], ...before], ...wrong(seat), ...seat.retryAt && { retryAt: seat.retryAt }, ...runs(role, sessions.find(session => id(session.key) === current)) });
    }
    if (own.length) continue;
    // A chat that moved to another Session would take the box and the draft with it: what was chosen stays while it is open.
    const chosen = before?.members.find(member => member.id === role.id)?.sessionId;
    const main = open.find(session => id(session.key) === chosen) ?? open[0];
    members.push({ id: role.id, name: role.proposal.title, roleId: role.id, chat: main ? { sessionKey: main.key } : null,
      sessionId: main ? id(main.key) : null, state: main ? states.get(id(main.key)) ?? null : null, sessionIds: open.map(session => id(session.key)), ...wrong(main), ...runs(role, main) });
  }
  return { members };
}

/**
 * The list after one Session changed state; null when the list itself has to be read again: a new or ended Session, or one that is told of
 * again in the state it had, which is how the service says that something else about it changed (docs/architecture/project-events.md, section 4).
 */
export function withSessionState(team: TeamView, sessionId: string, state: ProjectSessionState): TeamView | null {
  if (state === "closed" || !team.members.some(member => member.sessionIds.includes(sessionId))) return null;
  if (team.members.some(member => member.sessionId === sessionId && member.state === state)) return null;
  return { members: team.members.map(member => {
    if (member.sessionId !== sessionId) return member;
    // When it is tried again was said of how it was: what holds now is read again (`rereads`).
    const { troubles, retryAt: _, ...rest } = member, still = troublesNow({ state, troubles }, false);
    return { ...rest, state, ...still.length ? { troubles: still } : {} };
  }) };
}

/**
 * Whether the list has to be read again for what only a reading tells: when the service tries a Session again. It may say so once the Session rests,
 * and of one that waits, anything told of what it was asked may have ended that wait. `reading`: a reading is under way, and may bring a wait that has
 * ended already, of one that is not held to wait.
 */
export function rereads(team: TeamView | undefined, event: StoredProjectEvent, reading = false): boolean {
  if (event.kind === "session.state") return event.state === "idle" && !!team?.members.some(member => member.sessionId === event.sessionId);
  return event.kind === "object.changed" && event.objectType === "message" && (reading || !!team?.members.some(member => !!member.retryAt && member.sessionId === event.sessionId));
}
