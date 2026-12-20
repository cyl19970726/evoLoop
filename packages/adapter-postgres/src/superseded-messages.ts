/**
 * A queued message that a Run stop marked superseded (migration 079) is held back until its sender confirms or cancels it. These functions
 * list the ones still waiting for the sender, find the sender's own Session to remind, and close one that nobody dealt with in time.
 */
export interface SupersededPool { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, any>>; rowCount: number | null }> }

const iso = (v: unknown): string => v instanceof Date ? v.toISOString() : String(v);

export interface SupersededWaiting {
  projectId: string; messageId: string; version: number; sessionId: string; senderActorId: string;
  supersededAt: string; content: string; taskId: string | null;
}

/** Queued, superseded and not yet confirmed: the sender still has to cancel or confirm. Oldest first. */
export async function listSupersededWaiting(pool: SupersededPool, limit = 50): Promise<SupersededWaiting[]> {
  const { rows } = await pool.query(`SELECT project_id,message_id,version,session_id,sender_actor_id,superseded_at,content,context_task_id
    FROM session_message WHERE state='queued' AND target_kind='owned' AND superseded_at IS NOT NULL AND superseded_confirmed_at IS NULL
    ORDER BY superseded_at,message_id LIMIT $1`, [limit]);
  return rows.map(r => ({ projectId: r.project_id, messageId: r.message_id, version: Number(r.version), sessionId: r.session_id,
    senderActorId: r.sender_actor_id, supersededAt: iso(r.superseded_at), content: r.content, taskId: r.context_task_id ?? null }));
}

/** The ready Session that signs as this actor (a Leader or an agent sender), if there is one; a human or a system sender has none. */
export async function readySessionOfActor(pool: SupersededPool, projectId: string, actorId: string): Promise<string | null> {
  const { rows } = await pool.query(`SELECT session_id FROM runtime_session WHERE project_id=$1 AND actor_id=$2 AND state='ready'
    ORDER BY created_at,session_id LIMIT 1`, [projectId, actorId]);
  return rows[0]?.session_id ?? null;
}

/**
 * Close a superseded message nobody dealt with: it becomes cancelled (the row, the mark and the reason stay), as if its sender had cancelled it.
 * The version and the still-unconfirmed mark are checked in the statement, so a sender who confirmed or cancelled a moment earlier wins.
 */
export async function expireSupersededMessage(pool: SupersededPool, job: Pick<SupersededWaiting, "projectId" | "messageId" | "version">, reason: string, now: Date): Promise<boolean> {
  const r = await pool.query(`UPDATE session_message SET state='cancelled',blocked_reason=$4,version=version+1,updated_at=GREATEST(updated_at,$5)
    WHERE project_id=$1 AND message_id=$2 AND version=$3 AND state='queued' AND superseded_at IS NOT NULL AND superseded_confirmed_at IS NULL`,
    [job.projectId, job.messageId, job.version, reason.slice(0, 4000), now]);
  return (r.rowCount ?? 0) === 1;
}
