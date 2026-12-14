// Writes of the Session attention pump: one delivery row per item and requirements Session (`session_attention_delivery`), and the note that an item
// had nobody to tell (`session_attention_skip`). Each statement runs on its own.
type Queryable = { query(sql: string, params?: unknown[]): Promise<unknown> };

export const RESOLVED_ATTENTION_POST_REJECTED = "RESOLVED_ATTENTION_POST_REJECTED";

export async function ensureSessionAttentionDelivery(db: Queryable, projectId: string, attentionId: string,
  recipientSessionId: string, recipientActorId: string): Promise<void> {
  await db.query(`INSERT INTO session_attention_delivery AS d(project_id,attention_id,recipient_session_id,recipient_actor_id)
    VALUES($1,$2,$3,$4) ON CONFLICT (project_id,attention_id,recipient_session_id) DO UPDATE
    SET recipient_actor_id=EXCLUDED.recipient_actor_id
    WHERE d.recipient_actor_id IS NULL AND d.state<>'posted' AND d.attempted_at IS NULL AND d.operation_id IS NOT NULL`,
    [projectId, attentionId, recipientSessionId, recipientActorId]);
}

export async function claimSessionAttentionPost(db: { query(sql: string, params: unknown[]): Promise<{ rowCount: number | null }> },
  projectId: string, attentionId: string, recipientSessionId: string, operationId: string): Promise<boolean> {
  const result = await db.query(`UPDATE session_attention_delivery d SET attempted_at=COALESCE(d.attempted_at,now()),updated_at=now()
    WHERE project_id=$1 AND attention_id=$2 AND recipient_session_id=$3 AND operation_id=$4 AND state<>'posted'
      AND NOT EXISTS (SELECT 1 FROM session_stall_incident i
        WHERE i.project_id=d.project_id AND i.attention_id=d.attention_id AND i.resolved_at IS NOT NULL)`,
    [projectId, attentionId, recipientSessionId, operationId]);
  return result.rowCount === 1;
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

/** Retry a definite refusal only while the stall is open. Preserve the original receipt after resolution. */
export async function markSessionAttentionBlocked(db: Queryable, projectId: string, attentionId: string,
  recipientSessionId: string, operationId: string | null, reason: string, definitelyRejected: boolean): Promise<void> {
  await db.query(`WITH stall AS (
      SELECT resolved_at FROM session_stall_incident WHERE project_id=$1 AND attention_id=$2 AND $6::boolean FOR UPDATE
    ), decision AS (
      SELECT EXISTS (SELECT 1 FROM stall WHERE resolved_at IS NOT NULL) AS settled_rejection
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

export async function recordSessionAttentionSkip(db: Queryable, projectId: string, attentionId: string, reason: string): Promise<void> {
  await db.query(`INSERT INTO session_attention_skip(project_id,attention_id,reason) VALUES($1,$2,$3) ON CONFLICT (project_id,attention_id) DO UPDATE SET reason=EXCLUDED.reason`, [projectId, attentionId, reason]);
}

export async function clearSessionAttentionSkip(db: Queryable, projectId: string, attentionId: string): Promise<void> {
  await db.query(`DELETE FROM session_attention_skip WHERE project_id=$1 AND attention_id=$2`, [projectId, attentionId]);
}

/** A queue that has waited the whole threshold qualifies on its own. If its connection is
 * unavailable now, report both facts; the queue timestamp does not date the disconnection. */
export async function refreshSessionStalls(db: Queryable, minutes: number, connectionId: string | null, now: Date): Promise<void> {
  await db.query(`WITH signals AS (
      SELECT project_id,session_id,'recovery_blocked' AS cause, COALESCE(blocked_since,updated_at) AS started_at,
        CASE WHEN cause_kind='message' THEN cause_id END AS message_id, COALESCE(cause_id,session_id) AS source_id, 1 AS priority
        FROM session_recovery_gate WHERE phase='blocked'
      UNION ALL
      SELECT project_id,session_id,'message_unknown',COALESCE(unknown_since,updated_at),message_id,message_id,2 FROM session_message
        WHERE target_kind='owned' AND state='unknown'
      UNION ALL
      SELECT m.project_id,m.session_id,
        CASE WHEN r.state='ready' AND o.thread_id=r.native_thread_id AND
          (o.connection_id IS DISTINCT FROM $2::uuid OR o.stale_reason='connection_unavailable')
          THEN 'connection_unavailable' ELSE 'queue_overdue' END,
        m.created_at,m.message_id,m.message_id,3 FROM session_message m
        JOIN runtime_session r USING(project_id,session_id)
        LEFT JOIN session_native_observation o USING(project_id,session_id)
        WHERE m.target_kind='owned' AND m.state='queued' AND (m.superseded_at IS NULL OR m.superseded_confirmed_at IS NOT NULL)
    ), due AS (
      SELECT DISTINCT ON (s.project_id,s.session_id) s.* FROM signals s
      JOIN runtime_session r USING(project_id,session_id)
      WHERE r.state<>'closed' AND s.started_at < $3::timestamptz - $1::int * interval '1 minute'
      ORDER BY s.project_id,s.session_id,priority,started_at,message_id
    ), resolved AS (
      UPDATE session_stall_incident i SET resolved_at=$3 WHERE i.resolved_at IS NULL AND NOT EXISTS
        (SELECT 1 FROM signals s JOIN runtime_session r USING(project_id,session_id)
          WHERE s.project_id=i.project_id AND s.session_id=i.session_id AND r.state<>'closed'
            AND s.source_id=i.source_id AND s.started_at=i.started_at)
      RETURNING project_id,attention_id
    ), opened AS (
      INSERT INTO session_stall_incident(project_id,session_id,cause,started_at,cause_message_id,source_id)
      SELECT d.project_id,d.session_id,d.cause,d.started_at,d.message_id,d.source_id FROM due d
      WHERE NOT EXISTS (SELECT 1 FROM session_stall_incident i
        WHERE i.project_id=d.project_id AND i.session_id=d.session_id AND i.resolved_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM resolved r WHERE r.project_id=i.project_id AND r.attention_id=i.attention_id))
      ON CONFLICT (project_id,session_id) WHERE resolved_at IS NULL DO NOTHING RETURNING *
    )
    INSERT INTO session_attention(project_id,session_id,attention_id,event_id,cause,created_at)
      SELECT project_id,session_id,attention_id,attention_id,cause,$3 FROM opened`, [minutes,connectionId,now]);
}
