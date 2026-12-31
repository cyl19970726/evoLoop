import type { Pool, QueryResultRow } from "pg";
import type { OwnSessionReviewRecord } from "@evoloop/contracts/own-session-store";
import { ownSessionPullRequestTexts } from "@evoloop/contracts/own-sessions";

// The reviews of own Sessions (233, docs/architecture/own-sessions.md, 请另一个 AI 审).
type Db = Pick<Pool, "query">;
const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
const record = (r: QueryResultRow): OwnSessionReviewRecord => ({ projectId: r.project_id, id: r.review_id, ownSessionId: r.own_session_id, state: r.state,
  runtime: r.runtime_provider, model: r.model, modelName: r.model_name, tree: r.tree, attempts: r.attempts, files: r.files_read, commands: r.commands_run,
  findings: r.findings, untried: r.untried, problem: r.problem, createdAt: iso(r.created_at), endedAt: r.ended_at && iso(r.ended_at) });

export async function lastReview(db: Db, projectId: string, id: string): Promise<OwnSessionReviewRecord | null> {
  const { rows } = await db.query("SELECT * FROM own_session_review WHERE project_id=$1 AND own_session_id=$2 ORDER BY created_at DESC,review_id LIMIT 1", [projectId, id]);
  return rows[0] ? record(rows[0]) : null;
}
export async function reviewById(db: Db, projectId: string, reviewId: string): Promise<OwnSessionReviewRecord | null> {
  const { rows } = await db.query("SELECT * FROM own_session_review WHERE project_id=$1 AND review_id=$2", [projectId, reviewId]);
  return rows[0] ? record(rows[0]) : null;
}
export async function reviewBefore(db: Db, projectId: string, id: string, reviewId: string): Promise<OwnSessionReviewRecord | null> {
  const { rows } = await db.query(`SELECT * FROM own_session_review WHERE project_id=$1 AND own_session_id=$2 AND review_id<>$3 AND state='done'
    ORDER BY created_at DESC,review_id LIMIT 1`, [projectId, id, reviewId]);
  return rows[0] ? record(rows[0]) : null;
}
/** Those that are not over, in all projects, first come first. */
export async function reviewsUnderWay(db: Db): Promise<OwnSessionReviewRecord[]> {
  return (await db.query("SELECT * FROM own_session_review WHERE ended_at IS NULL ORDER BY created_at,review_id")).rows.map(record);
}
export async function addReview(db: Db, v: OwnSessionReviewRecord): Promise<boolean> {
  const { rowCount } = await db.query(`INSERT INTO own_session_review(project_id,review_id,own_session_id,state,runtime_provider,model,model_name,created_at)
    VALUES($1,$2,$3,'waiting',$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [v.projectId, v.id, v.ownSessionId, v.runtime, v.model, v.modelName, v.createdAt]);
  if (rowCount) await tell(db, v);
  return rowCount === 1;
}
export async function updateReview(db: Db, v: OwnSessionReviewRecord, over: boolean): Promise<boolean> {
  const { rowCount } = await db.query(`UPDATE own_session_review SET state=$3,tree=$4,attempts=$5,files_read=$6,commands_run=$7,findings=$8,untried=$9,problem=$10,ended_at=$11
    WHERE project_id=$1 AND review_id=$2 AND (ended_at IS NOT NULL)=$12`,
  [v.projectId, v.id, v.state, v.tree, v.attempts, v.files, v.commands, JSON.stringify(v.findings), JSON.stringify(v.untried), v.problem, v.endedAt, over]);
  if (rowCount) await tell(db, v);
  return rowCount === 1;
}
/** The own Session's row tells the clients (209). */
const tell = (db: Db, v: OwnSessionReviewRecord) => db.query("UPDATE own_session SET version=version WHERE project_id=$1 AND own_session_id=$2", [v.projectId, v.ownSessionId]);

/** Enough to know what was wanted; the first words always, and of the rest the newest. */
const WORDS = 12_000, ONE = 4_000;
export async function saidByOwner(db: Db, projectId: string, id: string): Promise<string[]> {
  const { rows } = await db.query(`SELECT m.content FROM own_session s JOIN agent_seat_message m ON m.project_id=s.project_id AND m.seat_id=s.seat_id
      AND m.sender_actor_id=s.owner_actor_id AND m.state<>'cancelled'
    WHERE s.project_id=$1 AND s.own_session_id=$2 AND NOT (m.content = ANY($3::text[])) ORDER BY m.created_at,m.position`, [projectId, id, ownSessionPullRequestTexts]);
  const said = rows.map(row => { const text = String(row.content); return text.length > ONE ? `${text.slice(0, ONE)}…` : text; });
  const kept = said.slice(0, 1); let room = WORDS - (kept[0]?.length ?? 0);
  const rest: string[] = [];
  for (const text of said.slice(1).reverse()) { room -= text.length; if (room < 0) break; rest.unshift(text); }
  return [...kept, ...rest];
}
