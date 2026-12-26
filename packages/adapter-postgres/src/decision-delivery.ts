import type { DecisionAnswerRelay, DecisionDelivery } from "@evoloop/contracts/decision-requests";

/** The few pool methods these functions use; a `pg.Pool` satisfies it. */
export interface DeliveryPool { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, any>>; rowCount: number | null }> }

const iso = (v: unknown): string | null => v == null ? null : v instanceof Date ? v.toISOString() : String(v);

/** A request that closed and still has to tell its Session. */
export interface DecisionDeliveryJob {
  projectId: string; requestId: string; kind: "answered" | "expired"; state: "pending" | "blocked";
  messageId: string; operationId: string; attempts: number; targetSessionId: string | null; reachedOrigin: boolean | null;
  originSessionId: string; subject: string; question: string; options: string[]; answer: string | null; answerReason: string | null;
  answeredBy: string | null; answeredAt: string | null; expiresAt: string | null; defaultAnswer: string | null; expiredAt: string | null; requestedBy: string;
  /** What the request came to when its time ran out: 按默认：… for a routine matter, `NOT_TO_DO` for anything else. Null when it was answered. */
  expiryNote: string | null;
  /** The Delivery whose 要使用者定 verdict raised this request: the answer asks for that verdict again. Null for any other request. */
  verdictOn?: { taskId: string; deliveryId: string } | null;
  /** 群里作答: the answer was given in a group and recorded by someone else. Null or absent: given by the answerer itself. */
  answerRelay?: DecisionAnswerRelay | null;
}

/** The outcome of a request that ran out of time and is not a routine matter: nobody answering is not a yes. */
export const NOT_TO_DO = "没人答，不要做；还要办就重新问";

/**
 * Close the open requests whose time ran out, with the evidence on the row. The default is the outcome of a routine matter only. Anything
 * else can no longer be asked with a default; one asked before that comes to "not to be done", and its row keeps the default it was asked with.
 * The row lock makes this race the owner's answer safely: whichever gets the row first wins, and an answer after `expires_at` is refused by the command.
 */
export async function expireDueDecisionRequests(pool: DeliveryPool, now: Date): Promise<number> {
  const r = await pool.query(`UPDATE decision_request SET state='expired', expired_at=$1,
      expiry_note=CASE category WHEN 'routine' THEN '按默认：'||default_answer ELSE $2 END,
      version=version+1, updated_at=GREATEST(updated_at,$1)
    WHERE state='open' AND expires_at IS NOT NULL AND expires_at<=$1`, [now, NOT_TO_DO]);
  return r.rowCount ?? 0;
}

/**
 * One delivery row for every answered or expired request that has none. Requests answered before this existed were skipped by the migration.
 * One that an earlier version closed by its default, not routine and not told to any Session yet, comes to "not to be done" before it is told.
 * A post already on record under its operation keeps its words: the Session may have read them, and the same operation cannot carry others.
 */
export async function ensureDecisionDeliveries(pool: DeliveryPool): Promise<void> {
  await pool.query(`INSERT INTO decision_request_delivery(project_id,request_id,kind,state,reason)
    SELECT r.project_id,r.request_id,CASE r.state WHEN 'expired' THEN 'expired' ELSE 'answered' END,
      CASE WHEN r.session_id IS NULL THEN 'skipped' ELSE 'pending' END, CASE WHEN r.session_id IS NULL THEN 'NO_ORIGIN_SESSION' END
    FROM decision_request r WHERE r.state IN ('answered','expired')
      AND NOT EXISTS (SELECT 1 FROM decision_request_delivery d WHERE d.project_id=r.project_id AND d.request_id=r.request_id)
    ON CONFLICT DO NOTHING`);
  await pool.query(`UPDATE decision_request r SET expiry_note=$1, version=r.version+1, updated_at=now() FROM decision_request_delivery d
    WHERE d.project_id=r.project_id AND d.request_id=r.request_id AND d.state IN ('pending','blocked') AND d.kind='expired'
      AND r.state='expired' AND r.category IS DISTINCT FROM 'routine' AND r.expiry_note IS DISTINCT FROM $1
      AND NOT EXISTS (SELECT 1 FROM operation_journal o WHERE o.project_id=d.project_id AND o.operation_id=d.operation_id)`, [NOT_TO_DO]);
}

const PENDING_RETRY_SECONDS = 5, BLOCKED_RETRY_SECONDS = 60;
export async function dueDecisionDeliveries(pool: DeliveryPool, limit: number): Promise<DecisionDeliveryJob[]> {
  const r = await pool.query(`SELECT d.project_id,d.request_id,d.kind,d.state,d.message_id,d.operation_id,d.attempts,d.target_session_id,d.origin_reached,
      q.session_id,q.subject,q.question,q.options,q.answer,q.answer_reason,q.answered_by,q.answered_at,q.expires_at,q.default_answer,q.expired_at,q.expiry_note,q.requested_by,q.answer_relay,
      (SELECT jsonb_build_object('taskId',o.task_id,'deliveryId',o.delivery_id) FROM consumer_observation o
        WHERE o.project_id=d.project_id AND o.observation_id=d.request_id AND o.review_verdict='owner') AS verdict_on
    FROM decision_request_delivery d JOIN decision_request q ON q.project_id=d.project_id AND q.request_id=d.request_id
    WHERE d.state IN ('pending','blocked') AND q.session_id IS NOT NULL
      AND (d.attempted_at IS NULL OR d.attempted_at < now() - (CASE d.state WHEN 'pending' THEN $2::int ELSE $3::int END) * interval '1 second')
    ORDER BY d.created_at,d.request_id LIMIT $1`, [limit, PENDING_RETRY_SECONDS, BLOCKED_RETRY_SECONDS]);
  return r.rows.map(row => ({ projectId: row.project_id, requestId: row.request_id, kind: row.kind, state: row.state, messageId: row.message_id,
    operationId: row.operation_id, attempts: row.attempts, targetSessionId: row.target_session_id, reachedOrigin: row.origin_reached,
    originSessionId: row.session_id, subject: row.subject, question: row.question, options: row.options, answer: row.answer, answerReason: row.answer_reason,
    answeredBy: row.answered_by, answeredAt: iso(row.answered_at), expiresAt: iso(row.expires_at), defaultAnswer: row.default_answer, expiredAt: iso(row.expired_at),
    expiryNote: row.expiry_note ?? null, requestedBy: row.requested_by, verdictOn: row.verdict_on ?? null, ...(row.answer_relay ? { answerRelay: row.answer_relay } : {}) }));
}

export type DeliveryTarget = { sessionId: string; reachedOrigin: boolean } | { sessionId: null; wait: string };

/**
 * Where the answer goes. The raising Session while it can receive; a Session that is only on its way (creating or unknown) is waited for.
 * A closed one is replaced by the newest ready Session of the same Role; the caller falls back to the Leader when there is none.
 */
export async function resolveDecisionTarget(pool: DeliveryPool, projectId: string, originSessionId: string): Promise<DeliveryTarget | { sessionId: null; closed: true }> {
  const origin = (await pool.query("SELECT state,role_id,native_thread_id FROM runtime_session WHERE project_id=$1 AND session_id=$2", [projectId, originSessionId])).rows[0];
  if (!origin) return { sessionId: null, wait: "ORIGIN_SESSION_MISSING" };
  if (origin.state === "ready" && origin.native_thread_id) return { sessionId: originSessionId, reachedOrigin: true };
  if (origin.state !== "closed") return { sessionId: null, wait: `ORIGIN_SESSION_${String(origin.state).toUpperCase()}` };
  const successor = (await pool.query(`SELECT session_id FROM runtime_session WHERE project_id=$1 AND role_id=$2 AND state='ready' AND native_thread_id IS NOT NULL
    AND session_id<>$3 ORDER BY created_at DESC LIMIT 1`, [projectId, origin.role_id, originSessionId])).rows[0];
  return successor ? { sessionId: successor.session_id, reachedOrigin: false } : { sessionId: null, closed: true };
}

/** Fix the target before the post, so a retry after an unknown outcome goes to the same Session with the same operation. */
export async function claimDecisionDelivery(pool: DeliveryPool, job: DecisionDeliveryJob, target: { sessionId: string; reachedOrigin: boolean }): Promise<void> {
  await pool.query(`UPDATE decision_request_delivery SET target_session_id=$3,origin_reached=$4,attempts=attempts+1,attempted_at=now(),updated_at=now()
    WHERE project_id=$1 AND request_id=$2 AND state IN ('pending','blocked')`, [job.projectId, job.requestId, target.sessionId, target.reachedOrigin]);
}
export async function markDecisionDelivered(pool: DeliveryPool, job: DecisionDeliveryJob): Promise<void> {
  await pool.query(`UPDATE decision_request_delivery SET state='posted',delivered_at=now(),reason=NULL,updated_at=now()
    WHERE project_id=$1 AND request_id=$2 AND state IN ('pending','blocked')`, [job.projectId, job.requestId]);
}
/** A definite refusal wrote nothing, so the next try starts over with a new message and operation. */
export async function markDecisionRejected(pool: DeliveryPool, job: DecisionDeliveryJob, reason: string): Promise<void> {
  await pool.query(`UPDATE decision_request_delivery SET state='blocked',reason=$3,target_session_id=NULL,origin_reached=NULL,
      message_id=gen_random_uuid(),operation_id=gen_random_uuid(),attempted_at=now(),updated_at=now()
    WHERE project_id=$1 AND request_id=$2 AND state IN ('pending','blocked')`, [job.projectId, job.requestId, reason.slice(0, 500)]);
}
/** The outcome is unknown or nothing could be tried yet; the same operation is tried again after a short wait. */
export async function noteDecisionDeliveryWaiting(pool: DeliveryPool, job: DecisionDeliveryJob, reason: string): Promise<void> {
  await pool.query(`UPDATE decision_request_delivery SET reason=$3,attempted_at=now(),updated_at=now()
    WHERE project_id=$1 AND request_id=$2 AND state IN ('pending','blocked')`, [job.projectId, job.requestId, reason.slice(0, 500)]);
}

export const DELIVERY_SELECT = `d.state AS delivery_state,d.kind AS delivery_kind,d.target_session_id,d.origin_reached,d.message_id AS delivery_message_id,d.delivered_at,d.reason AS delivery_reason,
  (SELECT min(p.started_at) FROM session_message_processing p WHERE p.project_id=d.project_id AND p.message_id=d.message_id) AS read_at`;

export function deliveryOf(row: Record<string, any>): DecisionDelivery | null {
  if (!row.delivery_state) return null;
  return { state: row.delivery_state, kind: row.delivery_kind, targetSessionId: row.target_session_id ?? null, reachedOrigin: row.origin_reached ?? null,
    messageId: row.delivery_state === "posted" ? row.delivery_message_id : null, deliveredAt: iso(row.delivered_at), readAt: iso(row.read_at), reason: row.delivery_reason ?? null };
}

/** One request and what became of its answer. */
export async function readDecisionDelivery(pool: DeliveryPool, projectId: string, requestId: string): Promise<DecisionDelivery | null> {
  const r = await pool.query(`SELECT ${DELIVERY_SELECT} FROM decision_request_delivery d WHERE d.project_id=$1 AND d.request_id=$2`, [projectId, requestId]);
  return r.rows[0] ? deliveryOf(r.rows[0]) : null;
}
