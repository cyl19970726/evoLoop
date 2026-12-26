import type { Pool } from "pg";
import { ownOpeners } from "./own-sessions.js";
import type { ProjectObjectType, ProjectSessionState, StoredProjectEvent } from "@evoloop/contracts/project-events";

type Db = Pick<Pool, "query">;

/** A stored event with who may see it. `audience`: the identities a decision request names; the event itself never carries them. */
export interface ProjectEventRow {
  event: StoredProjectEvent; audience: string[] | null;
  /** Set when the event is about an own Session: who opened it, and the only identity it is for. Empty: nobody's. */
  openedBy?: string | null;
}
export interface ProjectEventPage {
  rows: ProjectEventRow[];
  /** Everything up to here has been read: the last row's seq, or the position asked for when there is nothing new. */
  cursor: number;
  head: number;
  /** Set when the position cannot be continued; then `rows` is empty. */
  reset: "expired" | "ahead" | null;
  more: boolean;
}

const HEAD = `GREATEST(COALESCE((SELECT seq FROM project_event WHERE project_id=$1 ORDER BY seq DESC LIMIT 1),0),
  COALESCE((SELECT floor_seq FROM project_event_floor WHERE project_id=$1),0))`;

/** The newest seq. After retention removed every event it is the purge floor, so a client at the head is not told to reset. */
export async function projectEventHead(db: Db, projectId: string): Promise<number> {
  return Number((await db.query(`SELECT ${HEAD} AS head`, [projectId])).rows[0].head);
}

/** Which seat each current main Session belongs to. */
export async function seatSessions(db: Db, projectId: string): Promise<Map<string, string>> {
  const { rows } = await db.query("SELECT current_session_id,seat_id FROM agent_seat WHERE project_id=$1 AND current_session_id IS NOT NULL", [projectId]);
  return new Map(rows.map(r => [r.current_session_id as string, r.seat_id as string]));
}

export async function readProjectEvents(db: Db, projectId: string, after: number, limit: number): Promise<ProjectEventPage> {
  // The rows first: if retention deletes some of them meanwhile, the floor read afterwards says so.
  // The seat is whoever has that Session as its main one now; a Session is the main one of at most one seat.
  const found = (await db.query(`SELECT e.seq,e.at,e.kind,e.object_type,e.object_id,e.revision,e.state,e.session_id,e.audience,s.seat_id
    FROM project_event e LEFT JOIN agent_seat s ON s.project_id=e.project_id AND s.current_session_id=e.session_id
    WHERE e.project_id=$1 AND e.seq>$2 ORDER BY e.seq LIMIT $3`, [projectId, after, limit + 1])).rows;
  const bounds = (await db.query(`SELECT ${HEAD} AS head,(SELECT floor_seq FROM project_event_floor WHERE project_id=$1) AS floor`, [projectId])).rows[0];
  const head = Number(bounds.head);
  const reset = bounds.floor !== null && after < Number(bounds.floor) ? "expired" : after > head ? "ahead" : null;
  if (reset) return { rows: [], cursor: head, head, reset, more: false };
  const rows = found.slice(0, limit).map((r): ProjectEventRow => {
    const base = { seq: Number(r.seq), at: (r.at as Date).toISOString(), seatId: r.seat_id as string | null };
    const event: StoredProjectEvent = r.kind === "session.state"
      ? { ...base, kind: "session.state", sessionId: r.object_id, sessionKey: `owned:${r.object_id}`, state: r.state as ProjectSessionState }
      : r.kind === "decision.changed"
        ? { ...base, kind: "decision.changed", decisionType: r.object_type, objectId: r.object_id, revision: r.revision, state: r.state, sessionId: r.session_id }
        : { ...base, kind: "object.changed", objectType: r.object_type as ProjectObjectType, objectId: r.object_id, revision: r.revision, sessionId: r.session_id };
    return { event, audience: r.audience };
  });
  // What an event is about: its Session, its seat or its object.
  const ids = (row: (typeof found)[number]) => [row.session_id, row.object_id, row.seat_id].filter((id): id is string => !!id);
  const openers = await ownOpeners(db, projectId, [...new Set(found.slice(0, limit).flatMap(ids))]);
  // The Role own Sessions are opened under is not the team's either: what happens to it is sent to nobody.
  const ownRoles = new Set((await db.query("SELECT role_id FROM own_session_role WHERE project_id=$1", [projectId])).rows.map(r => r.role_id as string));
  for (const [index, row] of rows.entries()) row.openedBy = ids(found[index]!).map(id => openers.get(id)).find(Boolean) ?? (ownRoles.has(found[index]!.object_id) ? "" : null);
  return { rows, cursor: rows.at(-1)?.event.seq ?? after, head, reset: null, more: found.length > limit };
}

/**
 * Reports a Session's state once more, as it is at the commit: something its readers show has changed that no table holds. Clients of any age
 * read the Session again on it. Nothing is written for a Session that does not exist.
 */
export async function repeatSessionState(db: Db, projectId: string, sessionId: string): Promise<void> {
  await db.query(`SELECT project_event_emit(project_id,'session.state','session',session_id,NULL,'unknown',session_id,NULL)
    FROM runtime_session WHERE project_id=$1 AND session_id=$2`, [projectId, sessionId]);
}

/** Deletes events older than `days`, batch by batch. Returns how many went. */
export async function purgeProjectEvents(db: Db, days: number, batch = 5000): Promise<number> {
  for (let total = 0;;) {
    const n = Number((await db.query("SELECT purge_project_event($1,$2) AS n", [days, batch])).rows[0].n);
    total += n;
    if (n < batch) return total;
  }
}
