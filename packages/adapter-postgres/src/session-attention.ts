// Writes of the Session attention pump: one delivery row per item and requirements Session (`session_attention_delivery`), and the note that an item
// had nobody to tell (`session_attention_skip`). Each statement runs on its own.
type Queryable = { query(sql: string, params?: unknown[]): Promise<unknown> };

export async function ensureSessionAttentionDelivery(db: Queryable, projectId: string, attentionId: string, recipientSessionId: string): Promise<void> {
  await db.query(`INSERT INTO session_attention_delivery(project_id,attention_id,recipient_session_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [projectId, attentionId, recipientSessionId]);
}

export async function markSessionAttentionPosted(db: Queryable, projectId: string, attentionId: string, recipientSessionId: string, messageId: string): Promise<void> {
  await db.query(`UPDATE session_attention_delivery SET state='posted',message_id=$4,reason=NULL,updated_at=now() WHERE project_id=$1 AND attention_id=$2 AND recipient_session_id=$3`, [projectId, attentionId, recipientSessionId, messageId]);
}

/** Keeps the reason; a delivery already posted is left as it is. */
export async function markSessionAttentionBlocked(db: Queryable, projectId: string, attentionId: string, recipientSessionId: string, reason: string): Promise<void> {
  await db.query(`UPDATE session_attention_delivery SET state='blocked',reason=$4,operation_id=CASE WHEN $4 LIKE 'MESSAGE_POST_REJECTED:%' THEN gen_random_uuid() ELSE operation_id END,updated_at=now() WHERE project_id=$1 AND attention_id=$2 AND recipient_session_id=$3 AND state<>'posted'`, [projectId, attentionId, recipientSessionId, reason]);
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
        CASE WHEN cause_kind='message' THEN cause_id END AS message_id, 1 AS priority
        FROM session_recovery_gate WHERE phase='blocked'
      UNION ALL
      SELECT project_id,session_id,'message_unknown',COALESCE(unknown_since,updated_at),message_id,2 FROM session_message
        WHERE target_kind='owned' AND state='unknown'
      UNION ALL
      SELECT m.project_id,m.session_id,
        CASE WHEN r.state='ready' AND o.thread_id=r.native_thread_id AND
          (o.connection_id IS DISTINCT FROM $2::uuid OR o.stale_reason='connection_unavailable')
          THEN 'connection_unavailable' ELSE 'queue_overdue' END,
        m.created_at,m.message_id,3 FROM session_message m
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
        (SELECT 1 FROM due WHERE project_id=i.project_id AND session_id=i.session_id)
    ), opened AS (
      INSERT INTO session_stall_incident(project_id,session_id,cause,started_at,cause_message_id)
      SELECT project_id,session_id,cause,started_at,message_id FROM due
      ON CONFLICT (project_id,session_id) WHERE resolved_at IS NULL DO NOTHING RETURNING *
    )
    INSERT INTO session_attention(project_id,session_id,attention_id,event_id,cause,created_at)
      SELECT project_id,session_id,attention_id,attention_id,cause,$3 FROM opened`, [minutes,connectionId,now]);
}
