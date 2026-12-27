/** The day of the team: read from the start once, and from then on only what is new (`shared/team-day.ts`). */
import type { RuntimeRunRecord } from "@evoloop/contracts/runtime";
import type { SeatDetail } from "@evoloop/contracts/seats";
import type { SessionMessageRecord } from "@evoloop/contracts/session-messages";
import type { SessionSnapshot } from "@evoloop/contracts/session-observation";
import type { SchedEvent, SchedEventsPage, WorkBoardSnapshot } from "@evoloop/contracts/work-board";
import { computerZone, dayOf, midnightOf } from "../shared/day";
import { withSaid } from "../shared/heard";
import { withEvents, type DayTurn, type TeamDay } from "../shared/team-day";
import { projectPath, ServiceError, type Api } from "./api";
import { readSeats } from "./team";

/** 500 to a page. What is behind them is read by the next reading, which follows at once. */
export const maxDayPages = 40;
const refused = (error: unknown): boolean => error instanceof ServiceError && [401, 403, 404].includes(error.status);
type Kind = keyof TeamDay["after"];
interface Part { events: SchedEvent[]; after: number | null; whole: boolean; error?: unknown }

/** What came before it broke off is kept: the next reading goes on behind it. */
async function readOn(api: Api, projectId: string, kind: Kind, from: string, after: number | null): Promise<Part> {
  const part: Part = { events: [], after, whole: false };
  try {
    for (let page = 0; page < maxDayPages && !part.whole; page += 1) {
      const answer = await api.read<SchedEventsPage>(projectPath(projectId, `/work-board/events?category=${kind}&limit=500&from=${encodeURIComponent(from)}${part.after === null ? "" : `&after=${part.after}`}`));
      part.events.push(...answer.items); part.after = answer.cursor; part.whole = !answer.more;
    }
  } catch (error) {
    if (refused(error)) throw error;
    part.error = error;
  }
  return part;
}

/** Whose these Sessions are: a seat keeps who had it, a role without one is a row itself. What could not be read now is left out, and asked for again. */
async function ownersOf(api: Api, projectId: string, sessions: string[], roles: ReadonlyMap<string, string>): Promise<TeamDay["owners"]> {
  if (!sessions.length) return {};
  const roleOf = async (id: string): Promise<string | null> => {
    try { return (await api.read<SessionSnapshot>(projectPath(projectId, `/session-work/${encodeURIComponent(`owned:${id}`)}`))).session.roles[0]?.id ?? null; }
    catch (error) { if (error instanceof ServiceError && [403, 404].includes(error.status)) return null; throw error; }
  };
  const owners: TeamDay["owners"] = {};
  try {
    const seats = await readSeats(api, projectId);
    for (const id of sessions) {
      const now = seats.find(seat => seat.current?.sessionId === id), role = now ? null : roles.get(id) ?? await roleOf(id);
      const own = seats.filter(seat => seat.roleId === role);
      let owner = now?.seatId ?? (own.length > 1 ? null : own[0]?.seatId ?? role);
      if (!now && own.length > 1) for (const seat of own) {
        const { segments } = await api.read<SeatDetail>(projectPath(projectId, `/seats/${seat.seatId}?limit=20`));
        if (segments.some(segment => segment.sessionKey === `owned:${id}`)) { owner = seat.seatId; break; }
      }
      owners[id] = owner;
    }
  } catch (error) { if (error instanceof ServiceError && error.status === 401) throw error; }
  return owners;
}

/**
 * What began before midnight and still goes on has no beginning among the day's events. The board says who is at what, but counts what has not begun,
 * or what nobody knows of any more, as well, and gives when a Run was asked for: so the record of each says whether it goes on.
 */
async function fromBefore(api: Api, projectId: string, board: WorkBoardSnapshot, start: string): Promise<DayTurn[]> {
  const turns = await Promise.all(board.sessions.map(async ({ sessionId, current }): Promise<DayTurn[]> => {
    if (!current?.startedAt || Date.parse(current.startedAt) >= Date.parse(start)) return [];
    const run = current.kind === "run";
    try {
      const state = run ? (await api.read<Pick<RuntimeRunRecord, "state">>(projectPath(projectId, `/runtime/runs/${current.id}`))).state
        : (await api.read<{ message: Pick<SessionMessageRecord, "state"> }>(projectPath(projectId, `/session-messages/${current.id}`))).message.state;
      const waits = state === "requested" || state === "dispatching";
      return waits || state === "running" || state === "processing"
        ? [{ id: current.id, sessionId, from: current.startedAt, to: null, last: board.observedAt, taskId: current.taskId, title: current.taskTitle, ...waits && { waits } }] : [];
    } catch (error) { if (error instanceof ServiceError && error.status === 404) return []; throw error; }
  }));
  return turns.flat();
}

/** `before`: the copy on this computer. */
export async function readTeamDay(api: Api, projectId: string, written: string | null, before: TeamDay | null, now = new Date()): Promise<TeamDay> {
  const zone = written ?? computerZone(), day = dayOf(now, zone), start = midnightOf(now, zone).toISOString();
  // A copy from before the messages were kept is read from the start again.
  const kept = before?.day === day && before.zone === zone && Array.isArray(before.said) ? before : null;
  const board = kept ? null : await api.read<WorkBoardSnapshot>(projectPath(projectId, "/work-board"));
  const carried = board ? await fromBefore(api, projectId, board, start) : [];
  const after = kept?.after ?? { task: null, message: null };
  const [task, message] = await Promise.all([readOn(api, projectId, "task", start, after.task), readOn(api, projectId, "message", start, after.message)]);
  const failed = [task, message].find(part => part.error !== undefined);
  // Nothing new came of it: what is here stays as it was, and is said to be from before.
  if (failed && !task.events.length && !message.events.length) throw failed.error;
  const turns = withEvents(kept?.turns ?? carried, [...task.events, ...message.events], start), said = withSaid(kept?.said ?? [], message.events), owners = kept?.owners ?? {};
  const sessions = [...new Set([...turns, ...said].map(one => one.sessionId))], unknown = sessions.filter(id => !(id in owners));
  const found = { ...owners, ...await ownersOf(api, projectId, unknown, new Map(board?.sessions.map(session => [session.sessionId, session.roleId]))) };
  return { day, zone, turns, said, owners: found, after: { task: task.after, message: message.after }, whole: task.whole && message.whole && sessions.every(id => id in found) };
}
