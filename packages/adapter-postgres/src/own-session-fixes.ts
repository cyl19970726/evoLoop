import type { Pool, QueryResultRow } from "pg";
import type { OwnSessionPullRequestFixRecord } from "@evoloop/contracts/own-session-store";

// What own Sessions were told to put right about their pull requests (235, docs/architecture/own-sessions.md, 让它去修).
type Db = Pick<Pool, "query">;
const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
const record = (r: QueryResultRow): OwnSessionPullRequestFixRecord => ({ projectId: r.project_id, id: r.fix_id, ownSessionId: r.own_session_id, number: r.pull_request_number,
  what: r.what, round: r.round, state: r.state, fromHead: r.from_head, head: r.head, rest: r.rest, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) });

export async function lastFix(db: Db, projectId: string, id: string): Promise<OwnSessionPullRequestFixRecord | null> {
  const { rows } = await db.query("SELECT * FROM own_session_pull_request_fix WHERE project_id=$1 AND own_session_id=$2 ORDER BY created_at DESC,fix_id LIMIT 1", [projectId, id]);
  return rows[0] ? record(rows[0]) : null;
}
/** Those after which something still comes, in all projects. */
export async function fixesUnderWay(db: Db): Promise<OwnSessionPullRequestFixRecord[]> {
  return (await db.query("SELECT * FROM own_session_pull_request_fix WHERE state<>'over' ORDER BY created_at,fix_id")).rows.map(record);
}
export async function addFix(db: Db, v: OwnSessionPullRequestFixRecord): Promise<boolean> {
  const { rowCount } = await db.query(`INSERT INTO own_session_pull_request_fix(project_id,fix_id,own_session_id,pull_request_number,what,round,state,from_head,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,'changing',$7,$8,$8) ON CONFLICT DO NOTHING`, [v.projectId, v.id, v.ownSessionId, v.number, v.what, v.round, v.fromHead, v.createdAt]);
  if (rowCount) await tell(db, v);
  return rowCount === 1;
}
/** Only one that is not over; says whether it was not. */
export async function updateFix(db: Db, v: OwnSessionPullRequestFixRecord): Promise<boolean> {
  const { rowCount } = await db.query("UPDATE own_session_pull_request_fix SET state=$3,head=$4,rest=$5,updated_at=$6 WHERE project_id=$1 AND fix_id=$2 AND state<>'over'",
    [v.projectId, v.id, v.state, v.head, v.rest, v.updatedAt]);
  if (rowCount) await tell(db, v);
  return rowCount === 1;
}
/** The own Session's row tells the clients (209). */
const tell = (db: Db, v: OwnSessionPullRequestFixRecord) => db.query("UPDATE own_session SET version=version WHERE project_id=$1 AND own_session_id=$2", [v.projectId, v.ownSessionId]);
