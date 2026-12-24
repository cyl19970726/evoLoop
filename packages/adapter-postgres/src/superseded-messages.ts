import { teamRoleSql } from "./own-sessions.js";
/**
 * A queued message that a Run stop marked superseded (migration 079) is held back until its sender confirms or cancels it. These functions
 * list the ones still waiting for the sender, find the sender's own Session to remind, and close one that nobody dealt with in time.
 */
export interface SupersededPool { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, any>>; rowCount: number | null }> }

const iso = (v: unknown): string => v instanceof Date ? v.toISOString() : String(v);

export interface SupersededWaiting {
  projectId: string; messageId: string; version: number; sessionId: string; senderActorId: string;
  supersededAt: string; content: string; taskId: string | null;
  /** Another part of the platform follows this message (acceptance relay, Leader notice packet, Session line, connector link): it is never closed from here. */
  trackedBySystem: boolean;
}

/** Queued, superseded and not yet confirmed: the sender still has to cancel or confirm. Oldest first. */
export async function listSupersededWaiting(pool: SupersededPool, limit = 50): Promise<SupersededWaiting[]> {
  const { rows } = await pool.query(`SELECT m.project_id,m.message_id,m.version,m.session_id,m.sender_actor_id,m.superseded_at,m.content,m.context_task_id,
      (EXISTS(SELECT 1 FROM task_acceptance_relay r WHERE r.project_id=m.project_id AND r.message_id=m.message_id)
       OR EXISTS(SELECT 1 FROM leader_notice_packet_attempt a WHERE a.project_id=m.project_id AND a.message_id=m.message_id)
       OR EXISTS(SELECT 1 FROM session_line_entry e WHERE e.project_id=m.project_id AND e.message_id=m.message_id)
       OR EXISTS(SELECT 1 FROM connector_message_link c WHERE c.project_id=m.project_id AND c.message_id=m.message_id)) AS tracked
    FROM session_message m WHERE m.state='queued' AND m.target_kind='owned' AND m.superseded_at IS NOT NULL AND m.superseded_confirmed_at IS NULL
    ORDER BY m.superseded_at,m.message_id LIMIT $1`, [limit]);
  return rows.map(r => ({ projectId: r.project_id, messageId: r.message_id, version: Number(r.version), sessionId: r.session_id,
    senderActorId: r.sender_actor_id, supersededAt: iso(r.superseded_at), content: r.content, taskId: r.context_task_id ?? null,
    trackedBySystem: r.tracked === true }));
}

/** Messages this module closed in the last week: the sender must be told which one (a notice with a fixed id is posted once each). */
export async function listRecentlyExpired(pool: SupersededPool, now: Date, limit = 50): Promise<SupersededWaiting[]> {
  const { rows } = await pool.query(`SELECT project_id,message_id,version,session_id,sender_actor_id,superseded_at,content,context_task_id
    FROM session_message WHERE state='cancelled' AND superseded_at IS NOT NULL AND blocked_reason LIKE 'SUPERSEDED_EXPIRED:%' AND updated_at > $2::timestamptz - interval '7 days'
    ORDER BY updated_at,message_id LIMIT $1`, [limit, now]);
  return rows.map(r => ({ projectId: r.project_id, messageId: r.message_id, version: Number(r.version), sessionId: r.session_id,
    senderActorId: r.sender_actor_id, supersededAt: iso(r.superseded_at), content: r.content, taskId: r.context_task_id ?? null, trackedBySystem: false }));
}

/** When the reminder (a queued system message with a fixed id) was posted: the sender's two hours start there. Null while it does not exist. */
export async function reminderPostedAt(pool: SupersededPool, projectId: string, reminderMessageId: string): Promise<string | null> {
  const { rows } = await pool.query("SELECT created_at FROM session_message WHERE project_id=$1 AND message_id=$2", [projectId, reminderMessageId]);
  return rows[0] ? iso(rows[0].created_at) : null;
}

/** The ready Session that signs as this actor (a Leader or an agent sender), if there is one; a human or a system sender has none. */
export async function readySessionOfActor(pool: SupersededPool, projectId: string, actorId: string): Promise<string | null> {
  const { rows } = await pool.query(`SELECT session_id FROM runtime_session WHERE project_id=$1 AND actor_id=$2 AND state='ready'
      AND ${teamRoleSql("$1", "runtime_session.role_id")}
    ORDER BY created_at,session_id LIMIT 1`, [projectId, actorId]);
  return rows[0]?.session_id ?? null;
}

/**
 * Close a superseded message nobody dealt with: it becomes cancelled (the row, the mark and the reason stay), as if its sender had cancelled it.
 * The version and the still-unconfirmed mark are checked in the statement, so a sender who confirmed or cancelled a moment earlier wins.
 * The same statement writes the operation journal entry and the outbox event a `session.message.cancel` command writes, so pages and projections
 * refresh and the change has an operation to point at (fixed `operationId`, so a replay is the same operation).
 */
export async function expireSupersededMessage(pool: SupersededPool, job: Pick<SupersededWaiting, "projectId" | "messageId" | "version">,
  reason: string, now: Date, ids: { operationId: string; eventId: string }): Promise<boolean> {
  const receipt = JSON.stringify({ status: "applied", operationId: ids.operationId, entityId: job.messageId, version: job.version + 1 });
  const r = await pool.query(`WITH closed AS (
      UPDATE session_message SET state='cancelled',blocked_reason=$4,version=version+1,updated_at=GREATEST(updated_at,$5)
      WHERE project_id=$1 AND message_id=$2 AND version=$3 AND state='queued' AND superseded_at IS NOT NULL AND superseded_confirmed_at IS NULL
      RETURNING project_id,message_id,version),
    journal AS (
      INSERT INTO operation_journal(project_id,operation_id,actor_id,command_hash,command_type,result,created_at)
      SELECT project_id,$6::uuid,'system:superseded-expiry',encode(sha256(convert_to($6::text,'UTF8')),'hex'),'session.message.cancel',$8::jsonb,$5 FROM closed RETURNING 1)
    INSERT INTO outbox_event(project_id,event_id,operation_id,effect_key,kind,entity_id,version,created_at)
      SELECT project_id,$7::uuid,$6::uuid,project_id::text||':session.message:'||message_id::text,'session.message',message_id,version,$5 FROM closed`,
    [job.projectId, job.messageId, job.version, reason.slice(0, 4000), now, ids.operationId, ids.eventId, receipt]);
  return (r.rowCount ?? 0) === 1;
}
