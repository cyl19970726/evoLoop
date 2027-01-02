import type { Pool, QueryResultRow } from "pg";
import type { OwnSessionReviewRecord, OwnSessionReviewStepRecord } from "@evoloop/contracts/own-session-store";
import type { OwnSessionReviewPast, OwnSessionReviewRound, OwnSessionReviewStep } from "@evoloop/contracts/own-session-review";
import { ownSessionWrittenFor } from "@evoloop/contracts/own-session-fix";
import { ownSessionPullRequestTexts } from "@evoloop/contracts/own-sessions";

// The reviews of own Sessions (233, docs/architecture/own-sessions.md, 请另一个 AI 审).
type Db = Pick<Pool, "query">;
const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
const record = (r: QueryResultRow): OwnSessionReviewRecord => ({ projectId: r.project_id, id: r.review_id, ownSessionId: r.own_session_id, state: r.state,
  runtime: r.runtime_provider, model: r.model, modelName: r.model_name, tree: r.tree, attempts: r.attempts, files: r.files_read, commands: r.commands_run,
  findings: r.findings, untried: r.untried, problem: r.problem, createdAt: iso(r.created_at), endedAt: r.ended_at && iso(r.ended_at),
  round: r.round, byItself: r.by_itself, rest: r.rest, stepsKept: r.steps_kept, fix: r.fix_state && { messageId: r.fix_message_id, state: r.fix_state, round: r.fix_round, tree: r.fix_tree } });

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
/** Without what they found, only how much each found itself: what needs no change is taken along by the next with the ID it has. */
export async function reviewsDone(db: Db, projectId: string, id: string): Promise<OwnSessionReviewPast[]> {
  const { rows } = await db.query(`SELECT review_id,model,model_name,ended_at,ARRAY(SELECT f->>'id' FROM jsonb_array_elements(findings) f) AS places,round FROM own_session_review
    WHERE project_id=$1 AND own_session_id=$2 AND state='done' ORDER BY created_at DESC,review_id LIMIT 100`, [projectId, id]);
  const known = new Set<string>();
  return rows.reverse().map(r => {
    const own = (r.places as string[]).filter(place => !known.has(place)); for (const place of own) known.add(place);
    return { id: r.review_id, by: { model: r.model, name: r.model_name }, endedAt: iso(r.ended_at), found: own.length, round: r.round };
  });
}
/** All there were, whatever became of them. What one found itself is counted as above. */
export async function reviewRounds(db: Db, projectId: string, id: string): Promise<OwnSessionReviewRound[]> {
  const { rows } = await db.query(`SELECT review_id,state,model,model_name,round,created_at,ended_at,steps_kept,ARRAY(SELECT f->>'id' FROM jsonb_array_elements(findings) f) AS places FROM own_session_review
    WHERE project_id=$1 AND own_session_id=$2 ORDER BY created_at DESC,review_id LIMIT 100`, [projectId, id]);
  const known = new Set<string>();
  return rows.reverse().map(r => {
    const own = (r.places as string[]).filter(place => !known.has(place)); for (const place of own) known.add(place);
    return { id: r.review_id, state: r.state, by: { model: r.model, name: r.model_name }, round: r.round, startedAt: iso(r.created_at), endedAt: r.ended_at && iso(r.ended_at), found: r.state === "done" ? own.length : null, kept: r.steps_kept };
  });
}
export async function reviewSteps(db: Db, projectId: string, reviewId: string, cursor: number): Promise<{ steps: OwnSessionReviewStep[]; cursor: number }> {
  const { rows } = await db.query("SELECT step,written FROM own_session_review_step WHERE project_id=$1 AND review_id=$2 AND written>$3 ORDER BY n", [projectId, reviewId, cursor]);
  return { steps: rows.map(r => r.step), cursor: rows.reduce((last, r) => Math.max(last, r.written), cursor) };
}
export async function reviewStep(db: Db, projectId: string, reviewId: string, n: number): Promise<OwnSessionReviewStepRecord | null> {
  const { rows } = await db.query("SELECT step,detail FROM own_session_review_step WHERE project_id=$1 AND review_id=$2 AND n=$3", [projectId, reviewId, n]);
  return rows[0] ?? null;
}
export async function reviewStepsSoFar(db: Db, projectId: string, reviewId: string): Promise<number> {
  return (await db.query("SELECT coalesce(max(n),0) AS n FROM own_session_review_step WHERE project_id=$1 AND review_id=$2", [projectId, reviewId])).rows[0].n;
}
const NEXT = "(SELECT coalesce(max(written),0)+1 FROM own_session_review_step WHERE project_id=$1 AND review_id=$2)";
export async function writeReviewSteps(db: Db, projectId: string, reviewId: string, steps: readonly OwnSessionReviewStepRecord[]): Promise<void> {
  if (steps.length) await db.query(`INSERT INTO own_session_review_step(project_id,review_id,n,written,step,detail)
    SELECT $1,$2,(v->'step'->>'n')::integer,${NEXT},v->'step',nullif(v->'detail','null'::jsonb) FROM jsonb_array_elements($3::jsonb) v
    ON CONFLICT (project_id,review_id,n) DO UPDATE SET written=EXCLUDED.written,step=EXCLUDED.step,detail=EXCLUDED.detail`, [projectId, reviewId, JSON.stringify(steps)]);
}
export async function endReviewSteps(db: Db, projectId: string, reviewId: string): Promise<void> {
  await db.query(`UPDATE own_session_review_step SET written=${NEXT},step=jsonb_set(step,'{entry,state}','"unknown"') WHERE project_id=$1 AND review_id=$2 AND step->'entry'->>'state' IN ('running','pending')`, [projectId, reviewId]);
}
/** Those that are not over, or after which something still comes, in all projects, first come first. */
export async function reviewsUnderWay(db: Db): Promise<OwnSessionReviewRecord[]> {
  return (await db.query("SELECT * FROM own_session_review WHERE ended_at IS NULL OR fix_state='asked' ORDER BY created_at,review_id")).rows.map(record);
}
export async function addReview(db: Db, v: OwnSessionReviewRecord): Promise<boolean> {
  const { rowCount } = await db.query(`INSERT INTO own_session_review(project_id,review_id,own_session_id,state,runtime_provider,model,model_name,created_at,round,by_itself,steps_kept)
    VALUES($1,$2,$3,'waiting',$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`, [v.projectId, v.id, v.ownSessionId, v.runtime, v.model, v.modelName, v.createdAt, v.round, v.byItself, v.stepsKept]);
  if (rowCount) await tell(db, v);
  return rowCount === 1;
}
export async function updateReview(db: Db, v: OwnSessionReviewRecord, over: boolean): Promise<boolean> {
  const { rowCount } = await db.query(`UPDATE own_session_review SET state=$3,tree=$4,attempts=$5,files_read=$6,commands_run=$7,findings=$8,untried=$9,problem=$10,ended_at=$11,
      fix_message_id=$13,fix_state=$14,fix_round=$15,fix_tree=$16,rest=$17
    WHERE project_id=$1 AND review_id=$2 AND (ended_at IS NOT NULL)=$12`,
  [v.projectId, v.id, v.state, v.tree, v.attempts, v.files, v.commands, JSON.stringify(v.findings), JSON.stringify(v.untried), v.problem, v.endedAt, over,
    v.fix?.messageId ?? null, v.fix?.state ?? null, v.fix?.round ?? null, v.fix?.tree ?? null, v.rest]);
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
    WHERE s.project_id=$1 AND s.own_session_id=$2 AND NOT (m.content = ANY($3::text[])) AND NOT EXISTS (SELECT 1 FROM unnest($4::text[]) lead WHERE starts_with(m.content,lead)) ORDER BY m.created_at,m.position`, [projectId, id, ownSessionPullRequestTexts, ownSessionWrittenFor]);
  const said = rows.map(row => { const text = String(row.content); return text.length > ONE ? `${text.slice(0, ONE)}…` : text; });
  const kept = said.slice(0, 1); let room = WORDS - (kept[0]?.length ?? 0);
  const rest: string[] = [];
  for (const text of said.slice(1).reverse()) { room -= text.length; if (room < 0) break; rest.unshift(text); }
  return [...kept, ...rest];
}
