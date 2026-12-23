import type { Pool } from "pg";
import type { ProjectObjectType, ProjectSessionState, StoredProjectEvent } from "@evoloop/contracts/project-events";

type Db = Pick<Pool, "query">;

/** A stored event with who may see it. `audience`: the identities a decision request names; the event itself never carries them. */
export interface ProjectEventRow { event: StoredProjectEvent; audience: string[] | null }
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

export async function readProjectEvents(db: Db, projectId: string, after: number, limit: number): Promise<ProjectEventPage> {
  // The rows first: if retention deletes some of them meanwhile, the floor read afterwards says so.
  const found = (await db.query(`SELECT seq,at,kind,object_type,object_id,revision,state,session_id,audience FROM project_event
    WHERE project_id=$1 AND seq>$2 ORDER BY seq LIMIT $3`, [projectId, after, limit + 1])).rows;
  const bounds = (await db.query(`SELECT ${HEAD} AS head,(SELECT floor_seq FROM project_event_floor WHERE project_id=$1) AS floor`, [projectId])).rows[0];
  const head = Number(bounds.head);
  const reset = bounds.floor !== null && after < Number(bounds.floor) ? "expired" : after > head ? "ahead" : null;
  if (reset) return { rows: [], cursor: head, head, reset, more: false };
  const rows = found.slice(0, limit).map((r): ProjectEventRow => {
    // seatId is filled once the seat registry (package D) is in.
    const base = { seq: Number(r.seq), at: (r.at as Date).toISOString(), seatId: null };
    const event: StoredProjectEvent = r.kind === "session.state"
      ? { ...base, kind: "session.state", sessionId: r.object_id, sessionKey: `owned:${r.object_id}`, state: r.state as ProjectSessionState }
      : r.kind === "decision.changed"
        ? { ...base, kind: "decision.changed", decisionType: r.object_type, objectId: r.object_id, revision: r.revision, state: r.state, sessionId: r.session_id }
        : { ...base, kind: "object.changed", objectType: r.object_type as ProjectObjectType, objectId: r.object_id, revision: r.revision, sessionId: r.session_id };
    return { event, audience: r.audience };
  });
  return { rows, cursor: rows.at(-1)?.event.seq ?? after, head, reset: null, more: found.length > limit };
}

/** Deletes events older than `days`, batch by batch. Returns how many went. */
export async function purgeProjectEvents(db: Db, days: number, batch = 5000): Promise<number> {
  for (let total = 0;;) {
    const n = Number((await db.query("SELECT purge_project_event($1,$2) AS n", [days, batch])).rows[0].n);
    total += n;
    if (n < batch) return total;
  }
}
