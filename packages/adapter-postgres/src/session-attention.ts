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
  await db.query(`UPDATE session_attention_delivery SET state='blocked',reason=$4,updated_at=now() WHERE project_id=$1 AND attention_id=$2 AND recipient_session_id=$3 AND state<>'posted'`, [projectId, attentionId, recipientSessionId, reason]);
}

export async function recordSessionAttentionSkip(db: Queryable, projectId: string, attentionId: string, reason: string): Promise<void> {
  await db.query(`INSERT INTO session_attention_skip(project_id,attention_id,reason) VALUES($1,$2,$3) ON CONFLICT (project_id,attention_id) DO UPDATE SET reason=EXCLUDED.reason`, [projectId, attentionId, reason]);
}

export async function clearSessionAttentionSkip(db: Queryable, projectId: string, attentionId: string): Promise<void> {
  await db.query(`DELETE FROM session_attention_skip WHERE project_id=$1 AND attention_id=$2`, [projectId, attentionId]);
}
