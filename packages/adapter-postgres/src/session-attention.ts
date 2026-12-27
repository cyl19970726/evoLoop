// Writes of the Session attention pump: one delivery row per item and requirements Session (`session_attention_delivery`), and the note that an item
// had nobody to tell (`session_attention_skip`). Each statement runs on its own.
import { quotaClosedGateSql, quotaOnCallSql } from "./ops-alerts.js";
import { teamSessionSql } from "./own-sessions.js";
type Queryable = { query(sql: string, params?: unknown[]): Promise<unknown> };

export const RESOLVED_ATTENTION_POST_REJECTED = "RESOLVED_ATTENTION_POST_REJECTED";

export async function ensureSessionAttentionDelivery(db: Queryable, projectId: string, attentionId: string,
  recipientSessionId: string, recipientActorId: string): Promise<void> {
  await db.query(`INSERT INTO session_attention_delivery AS d(project_id,attention_id,recipient_session_id,recipient_actor_id)
    SELECT $1,$2,$3,$4 WHERE NOT session_attention_has_paired_delivery($1,$2,$3,$4)
    ON CONFLICT (project_id,attention_id,recipient_session_id) DO UPDATE
    SET recipient_actor_id=EXCLUDED.recipient_actor_id
    WHERE d.recipient_actor_id IS NULL AND d.state<>'posted' AND d.attempted_at IS NULL AND d.operation_id IS NOT NULL`,
    [projectId, attentionId, recipientSessionId, recipientActorId]);
}

export async function claimSessionAttentionPost(db: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string, attentionId: string, recipientSessionId: string, operationId: string): Promise<boolean> {
  const { rows: [result] } = await db.query("SELECT claim_session_attention_post($1,$2,$3,$4) AS claimed",
    [projectId, attentionId, recipientSessionId, operationId]);
  return result?.claimed === true;
}

export async function readSessionAttentionPost(db: { query(sql: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string, recipientSessionId: string, messageId: string, operationId: string): Promise<"posted" | "rejected" | "missing" | "unresolved"> {
  const {rows: [row]} = await db.query(`SELECT CASE
      WHEN j.command_type='session.message.post' AND j.result->>'status'='applied'
        AND j.result->>'entityId'=m.message_id::text AND m.operation_id=j.operation_id AND m.sender_actor_id=j.actor_id
        AND m.target_kind='owned' AND m.session_id=$2 THEN 'posted'
      WHEN j.command_type='session.message.post' AND j.result->>'status'='rejected' AND m.message_id IS NULL THEN 'rejected'
      WHEN j.operation_id IS NULL AND m.message_id IS NULL THEN 'missing'
      ELSE 'unresolved' END AS receipt
    FROM (SELECT 1) lookup
    LEFT JOIN operation_journal j ON j.project_id=$1 AND j.operation_id=$4
    LEFT JOIN session_message m ON m.project_id=$1 AND m.message_id=$3`, [projectId, recipientSessionId, messageId, operationId]);
  return row!.receipt as "posted" | "rejected" | "missing" | "unresolved";
}

export async function markSessionAttentionPosted(db: Queryable, projectId: string, attentionId: string,
  recipientSessionId: string, messageId: string, operationId: string): Promise<void> {
  await db.query(`UPDATE session_attention_delivery SET state='posted',message_id=$4,reason=NULL,updated_at=now()
    WHERE project_id=$1 AND attention_id=$2 AND recipient_session_id=$3 AND operation_id=$5`,
    [projectId, attentionId, recipientSessionId, messageId, operationId]);
}

/** When this Session got the message about the item, and whether it was read; false: it did not get through; null: none was made, or nobody knows yet. */
export async function sessionAttentionGiven(db: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string, attentionId: string, sessionId: string): Promise<{ at: string; read: boolean } | false | null> {
  const { rows: [row] } = await db.query(`SELECT d.state,m.created_at,m.state IN ('processing','replied','completed_without_reply') AS read FROM session_attention_delivery d
    LEFT JOIN session_message m ON m.project_id=d.project_id AND m.message_id=d.message_id
    WHERE d.project_id=$1 AND d.attention_id=$2 AND d.recipient_session_id=$3`, [projectId, attentionId, sessionId]);
  // The message itself says that it is there, also where its receipt was lost on the way.
  return row?.created_at ? { at: new Date(row.created_at as string | Date).toISOString(), read: row.read === true } : row?.state === "blocked" ? false : null;
}
/**
 * Whether nothing can start in this Session now until the coordinator or a person clears it: a closed gate, an unknown outcome, or Codex is not connected.
 * The connection is the service's own: what a Session was last seen on stays as it was after a reconnect, until something happens in it again.
 */
export async function sessionIsShut(db: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string, sessionId: string, codexConnected: boolean): Promise<boolean> {
  const { rows: [row] } = await db.query(`SELECT EXISTS(SELECT 1 FROM session_stall_signal s WHERE s.project_id=$1 AND s.session_id=$2 AND s.cause<>'queue_overdue')
    OR NOT $3::boolean AND EXISTS(SELECT 1 FROM runtime_session r WHERE r.project_id=$1 AND r.session_id=$2 AND r.runtime_provider='codex') AS shut`, [projectId, sessionId, codexConnected]);
  return row?.shut === true;
}

/** Retry a definite refusal only while the stall is open. Preserve the original receipt after resolution. */
export async function markSessionAttentionBlocked(db: Queryable, projectId: string, attentionId: string,
  recipientSessionId: string, operationId: string | null, reason: string, definitelyRejected: boolean): Promise<void> {
  await db.query(`WITH decision AS MATERIALIZED (
      SELECT CASE WHEN $6::boolean THEN NOT lock_session_attention_source($1,$2)
        ELSE false END AS settled_rejection
    )
    UPDATE session_attention_delivery d SET state='blocked',
      reason=CASE WHEN settled_rejection THEN $7 ELSE $5 END,
      operation_id=CASE WHEN $6 AND NOT settled_rejection THEN gen_random_uuid() ELSE d.operation_id END,
      attempted_at=CASE WHEN $6 AND NOT settled_rejection THEN NULL ELSE d.attempted_at END,
      updated_at=now()
    FROM decision
    WHERE d.project_id=$1 AND d.attention_id=$2 AND d.recipient_session_id=$3
      AND d.operation_id IS NOT DISTINCT FROM $4::uuid AND d.state<>'posted' AND d.reason IS DISTINCT FROM $7`,
    [projectId, attentionId, recipientSessionId, operationId, reason, definitelyRejected, RESOLVED_ATTENTION_POST_REJECTED]);
}

export type StallExplanation = "PROVIDER_HELD" | "PROVIDER_JUST_RELEASED" | "QUOTA_ON_CALL" | "RATE_LIMITED" | "SESSION_ASKING" | "SESSION_WORKING";

/**
 * What already explains a stall, so that telling the Leader would cost a Turn and ask for nothing: its provider is paused (the pause has its
 * own alert); the provider had no room and the Session's message is sent again by itself at its retry time, until its tries end; or the
 * waiting message is behind work the Session is doing now. Past two hours such work no longer explains it, unless the work is waiting on a
 * question the Session asked the owner: that waits as long as the owner takes, the question is on the owner's list of things to decide,
 * and a Leader told of a "stuck" Session might stop the Turn and lose the question.
 *
 * A gate closed by a Turn that failed on a spent quota is the operations on-call's (`QUOTA_ON_CALL`), but only for half an hour from when the
 * on-call really has it: an open `session_quota_block` alert of this Session for the current span (same failed Turn, same closing moment)
 * whose opening message got through the outlet. Until then (no outlet, an outlet that fails, a project the alert pump does not watch)
 * and when it is still blocked after that, the Leader is told as before.
 *
 * Nothing could move during a pause, so both clocks start again at its release: `stallMinutes` for the Sessions to take up their queues, and
 * the two hours behind running work.
 */
export async function explainSessionStall(db: { query(sql: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string, attentionId: string, now: Date, stallMinutes: number): Promise<StallExplanation | null> {
  const { rows: [row] } = await db.query(`SELECT
      EXISTS(SELECT 1 FROM runtime_provider_hold h WHERE h.project_id=s.project_id AND h.provider=s.runtime_provider AND h.state='held') AS held,
      released.at > $3::timestamptz - $4::int * interval '1 minute' AS just_released,
      -- A try is due at retry_at and starts within a round or two; while it runs, the message is processing and keeps its retry_at.
      EXISTS(SELECT 1 FROM session_message m WHERE m.project_id=s.project_id AND m.session_id=s.session_id AND m.retry_at IS NOT NULL
        AND (m.state='queued' AND m.retry_at > $3::timestamptz - interval '5 minutes'
          OR m.state='processing' AND m.updated_at > $3::timestamptz - interval '2 hours')) AS rate_limited,
      i.cause='queue_overdue' AND GREATEST(i.started_at,released.at) > $3::timestamptz - interval '2 hours' AND (
        EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=s.project_id AND r.session_id=s.session_id AND r.state IN ('dispatching','running'))
        OR EXISTS(SELECT 1 FROM session_message_processing p WHERE p.project_id=s.project_id AND p.session_id=s.session_id AND p.state IN ('dispatching','running'))) AS working,
      -- Whatever the incident's cause (a queue that waits behind the closed gate too): the gate a quota failure closed, while the on-call has its alert to itself.
      EXISTS(SELECT 1 FROM session_recovery_gate g WHERE g.project_id=s.project_id AND g.session_id=s.session_id AND ${quotaClosedGateSql("g")}
        AND ${quotaOnCallSql("g", "$3::timestamptz")}) AS quota_on_call,
      EXISTS(SELECT 1 FROM session_native_input_request q WHERE q.project_id=s.project_id AND q.session_id=s.session_id AND q.state='pending'
        AND q.supported AND q.method='item/tool/requestUserInput') AS asking
    FROM session_stall_incident i JOIN runtime_session s USING(project_id,session_id)
    LEFT JOIN LATERAL (SELECT max(h.released_at) AS at FROM runtime_provider_hold h
      WHERE h.project_id=s.project_id AND h.provider=s.runtime_provider AND h.state='released' AND h.released_at<=$3) released ON true
    WHERE i.project_id=$1 AND i.attention_id=$2`,
    [projectId, attentionId, now, stallMinutes]);
  return row?.held ? "PROVIDER_HELD" : row?.just_released ? "PROVIDER_JUST_RELEASED" : row?.quota_on_call ? "QUOTA_ON_CALL" : row?.rate_limited ? "RATE_LIMITED" : row?.asking ? "SESSION_ASKING" : row?.working ? "SESSION_WORKING" : null;
}

export async function recordSessionAttentionSkip(db: Queryable, projectId: string, attentionId: string, reason: string): Promise<void> {
  await db.query(`INSERT INTO session_attention_skip(project_id,attention_id,reason) VALUES($1,$2,$3) ON CONFLICT (project_id,attention_id) DO UPDATE SET reason=EXCLUDED.reason`, [projectId, attentionId, reason]);
}

export async function clearSessionAttentionSkip(db: Queryable, projectId: string, attentionId: string): Promise<void> {
  await db.query(`DELETE FROM session_attention_skip WHERE project_id=$1 AND attention_id=$2`, [projectId, attentionId]);
}

/** A queue that has waited the whole threshold qualifies on its own. If its connection is
 * unavailable now, report both facts; the queue timestamp does not date the disconnection.
 * While the instance winds down an idle Session with work in its queue is meant to be so, and it has the same 5 minutes afterwards. */
export async function refreshSessionStalls(db: Queryable, minutes: number, connectionId: string | null, now: Date): Promise<void> {
  await db.query(`WITH idle_due AS MATERIALIZED (
      SELECT * FROM session_idle_queue_signal WHERE started_at < $3::timestamptz - interval '5 minutes'
    ), signals AS (
      SELECT s.*,q.entry_id FROM session_stall_signal s
      LEFT JOIN idle_due q ON q.project_id=s.project_id AND q.session_id=s.session_id AND s.cause='queue_overdue'
      WHERE s.started_at < $3::timestamptz - $1::int * interval '1 minute'
      UNION ALL
      SELECT project_id,session_id,cause,started_at,message_id,source_id,priority,session_state,native_thread_id,entry_id
        FROM idle_due WHERE NOT EXISTS (SELECT 1 FROM instance_drain
          WHERE state='draining' OR version>1 AND changed_at > $3::timestamptz - interval '5 minutes')
    ), due AS (
      SELECT DISTINCT ON (s.project_id,s.session_id) s.project_id,s.session_id,
        CASE WHEN s.cause='queue_overdue' AND s.session_state='ready' AND o.thread_id=s.native_thread_id AND
          (o.connection_id IS DISTINCT FROM $2::uuid OR o.stale_reason='connection_unavailable')
          THEN 'connection_unavailable' ELSE s.cause END AS cause,
        s.started_at,s.message_id,s.source_id,s.entry_id
        FROM signals s
        LEFT JOIN session_native_observation o ON o.project_id=s.project_id AND o.session_id=s.session_id
          AND s.cause='queue_overdue'
      WHERE ${teamSessionSql("s.project_id", "s.session_id")}
      ORDER BY s.project_id,s.session_id,s.priority,s.started_at,s.message_id
    ), incidents AS MATERIALIZED (
      SELECT i.project_id,i.attention_id,i.session_id,i.cause,i.cause_queue_entry_id,session_stall_is_current(i) AS active
      FROM session_stall_incident i WHERE i.resolved_at IS NULL
    ), resolved AS (
      UPDATE session_stall_incident i SET resolved_at=$3 FROM incidents s
      WHERE i.project_id=s.project_id AND i.attention_id=s.attention_id AND i.resolved_at IS NULL AND NOT s.active
      RETURNING i.project_id,i.attention_id
    ), refreshed AS (
      -- The queue head is workbench context for a continuing message stall. Keep the original source and notice receipt.
      UPDATE session_stall_incident i SET cause_queue_entry_id=q.entry_id
      FROM incidents s LEFT JOIN idle_due q USING(project_id,session_id)
      WHERE i.project_id=s.project_id AND i.attention_id=s.attention_id AND i.resolved_at IS NULL
        AND s.active AND s.cause IN ('queue_overdue','connection_unavailable')
        AND i.cause_queue_entry_id IS DISTINCT FROM q.entry_id
    ), opened AS (
      INSERT INTO session_stall_incident(project_id,session_id,cause,started_at,cause_message_id,source_id,cause_queue_entry_id)
      SELECT d.project_id,d.session_id,d.cause,d.started_at,d.message_id,d.source_id,d.entry_id FROM due d
      WHERE NOT EXISTS (SELECT 1 FROM session_stall_incident i
        WHERE i.project_id=d.project_id AND i.session_id=d.session_id AND i.resolved_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM resolved r WHERE r.project_id=i.project_id AND r.attention_id=i.attention_id))
      ON CONFLICT (project_id,session_id) WHERE resolved_at IS NULL DO NOTHING RETURNING *
    )
    INSERT INTO session_attention(project_id,session_id,attention_id,event_id,cause,created_at)
      SELECT project_id,session_id,attention_id,attention_id,cause,$3 FROM opened`, [minutes,connectionId,now]);
}
