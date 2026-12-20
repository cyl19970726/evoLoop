import type { LeaderRecipientAlert } from "@evoloop/contracts/leader-notices";
import type { Pool, PoolClient } from "pg";

// Operations alerts (`ops_alert`): a provider pause, a stall or a scheduling stall opened and resolved, and each delivery attempt
// of its opening and recovery messages. Every write here is one statement on its own; none needs the caller's transaction.

type Queryable = Pick<Pool | PoolClient, "query">;

/** Opens the alert of a provider pause (kind `provider_hold`, subject the provider); an existing alert with the key is left as it is. */
export async function openProviderHoldAlert(db: Queryable, value: { projectId: string; alertKey: string; provider: string; openedAt: string | null; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,'provider_hold',$3,'open',$4,$5::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, value.alertKey, value.provider, value.openedAt, JSON.stringify(value.details)]);
}

/** Resolves an open provider-pause alert and replaces its details. */
export async function resolveProviderHoldAlert(db: Queryable, value: { projectId: string; alertKey: string; resolvedAt: string; details: unknown }): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,details=$4::jsonb,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND state='open'",
    [value.projectId, value.alertKey, value.resolvedAt, JSON.stringify(value.details)]);
}

/** Opens a stall alert; an existing alert with the key is left as it is. */
export async function openStallAlert(db: Queryable, value: { projectId: string; alertKey: string; openedAt: string; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,state,opened_at,details) VALUES($1,$2,'stall','open',$3,$4::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, value.alertKey, value.openedAt, JSON.stringify(value.details)]);
}

/** Opens a scheduling-stall alert; an existing alert with the key is left as it is. */
export async function openSchedulingStallAlert(db: Queryable, value: { projectId: string; alertKey: string; openedAt: string; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,state,opened_at,details) VALUES($1,$2,'scheduling_stall','open',$3,$4::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, value.alertKey, value.openedAt, JSON.stringify(value.details)]);
}

/** Resolves an open alert (stall or scheduling stall), keeping its details. */
export async function resolveOpsAlert(db: Queryable, projectId: string, alertKey: string, resolvedAt: string): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND state='open'", [projectId, alertKey, resolvedAt]);
}

/** Counts one delivery attempt of the opening (`open`) or recovery (`resolved`) message, marking it delivered when it got through. */
export async function recordOpsAlertDeliveryAttempt(db: Queryable, value: { projectId: string; alertKey: string; column: "open" | "resolved"; ok: boolean; error: string | null; at: string }): Promise<void> {
  const { column } = value;
  await db.query(`UPDATE ops_alert SET ${column}_attempts=${column}_attempts+1, ${column}_delivered_at=CASE WHEN $3 THEN $5::timestamptz ELSE ${column}_delivered_at END,
    last_attempt_at=$5::timestamptz, last_error=$4, updated_at=$5::timestamptz WHERE project_id=$1 AND alert_key=$2`, [value.projectId, value.alertKey, value.ok, value.error, value.at]);
}

/** Read immutable binding/close facts; later model and profile changes also write runtime_session.updated_at. */
export async function leaderReadyPeriods(db: Queryable, projectId: string, roleId: string, from: number) {
  const result = await db.query(`SELECT s.session_id,
    COALESCE(bound.created_at,s.updated_at) AS start_at, closing.created_at AS end_at,
    bound.sequence AS start_sequence, closing.sequence AS end_sequence
    FROM runtime_session s
    LEFT JOIN LATERAL (SELECT created_at, sequence FROM runtime_record_event WHERE project_id=s.project_id
      AND session_id=s.session_id AND run_id IS NULL AND kind='session.bound' ORDER BY sequence DESC LIMIT 1) bound ON true
    LEFT JOIN LATERAL (SELECT created_at, sequence FROM runtime_record_event WHERE project_id=s.project_id
      AND session_id=s.session_id AND run_id IS NULL AND kind='session.closeRequested' ORDER BY sequence DESC LIMIT 1) closing ON true
    WHERE s.project_id=$1 AND s.role_id=$2 AND s.native_thread_id IS NOT NULL AND s.native_session_id IS NOT NULL
      AND (s.state='ready' OR (bound.created_at IS NOT NULL AND closing.created_at >= $3))`,
    [projectId,roleId,new Date(from)]);
  return result.rows.map(row => ({sessionId: String(row.session_id), start: row.start_at.getTime() as number,
    end: row.end_at ? row.end_at.getTime() as number : null,
    startSequence: BigInt(row.start_sequence ?? 0), endSequence: BigInt(row.end_sequence ?? 0)}));
}

export async function hasAmbiguousLegacyNotice(db: Queryable, projectId: string, immediateOnly: boolean): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM leader_result_notice WHERE project_id=$1 AND state='pending'
    AND NOT via_packet AND blocked_reason='LEADER_SESSION_AMBIGUOUS' AND (NOT $2 OR level='immediate') LIMIT 1`, [projectId, immediateOnly]);
  return result.rows.length > 0;
}

export async function currentLeaderRecipientAlert(db: Queryable, projectId: string) {
  const result = await db.query(`SELECT alert_key, details FROM ops_alert WHERE project_id=$1 AND kind='leader_session_ambiguous' AND state='open'`, [projectId]);
  const row = result.rows[0];
  return row ? { key: String(row.alert_key), alert: row.details as LeaderRecipientAlert } : null;
}

/** A repeated evaluation, including after takeover, keeps the open episode and all its delivery receipts. */
export async function syncLeaderRecipientAlert(db: Queryable, projectId: string, alert: LeaderRecipientAlert | null) {
  if (!alert) {
    await db.query(`UPDATE ops_alert SET state='resolved',resolved_at=now(),updated_at=now()
      WHERE project_id=$1 AND kind='leader_session_ambiguous' AND state='open'`, [projectId]);
    return;
  }
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,state,opened_at,details)
    VALUES($1,'leader-recipients:'||gen_random_uuid(),'leader_session_ambiguous','open',now(),$2::jsonb)
    ON CONFLICT(project_id) WHERE kind='leader_session_ambiguous' AND state='open'
    DO UPDATE SET details=jsonb_set(ops_alert.details,'{sessionIds}',excluded.details->'sessionIds'),updated_at=now()
    WHERE ops_alert.details->'sessionIds' IS DISTINCT FROM excluded.details->'sessionIds'`, [projectId,JSON.stringify(alert)]);
}

export async function unaddressedLeaderAlerts(db: Queryable, projectId: string) {
  const result = await db.query(`SELECT a.alert_key,a.details,a.opened_at,a.resolved_at FROM ops_alert a
    WHERE a.project_id=$1 AND a.kind='leader_session_ambiguous' AND NOT EXISTS
    (SELECT 1 FROM leader_recipient_alert_delivery d WHERE d.project_id=a.project_id AND d.alert_key=a.alert_key)
    ORDER BY a.opened_at LIMIT 20`, [projectId]);
  return result.rows.map(r => ({key: String(r.alert_key), alert: r.details as LeaderRecipientAlert,
    openedAt: r.opened_at.toISOString() as string, resolvedAt: r.resolved_at?.toISOString() as string | undefined}));
}

export async function queueLeaderAlertDeliveries(db: Queryable, projectId: string, key: string,
  recipients: {sessionId: string; actorId: string}[], content: string) {
  await db.query(`INSERT INTO leader_recipient_alert_delivery(project_id,alert_key,session_id,actor_id,content)
    SELECT $1,$2,r."sessionId",r."actorId",$4 FROM jsonb_to_recordset($3::jsonb) AS r("sessionId" uuid,"actorId" text)
    ON CONFLICT DO NOTHING`, [projectId,key,JSON.stringify(recipients),content]);
}

export async function pendingLeaderAlertDeliveries(db: Queryable, projectId: string) {
  const result = await db.query(`SELECT * FROM leader_recipient_alert_delivery WHERE project_id=$1 AND posted_at IS NULL AND rejection IS NULL
    ORDER BY alert_key,session_id`, [projectId]);
  return result.rows.map(r => ({ recipient: {sessionId: String(r.session_id),actorId: String(r.actor_id)},
    messageId: String(r.message_id),operationId: String(r.operation_id),content: String(r.content) }));
}

export async function finishLeaderAlertDelivery(db: Queryable, projectId: string, operationId: string, rejection: string | null) {
  await db.query(`UPDATE leader_recipient_alert_delivery SET posted_at=CASE WHEN $3::text IS NULL THEN now() END,rejection=$3
    WHERE project_id=$1 AND operation_id=$2 AND posted_at IS NULL AND rejection IS NULL`, [projectId,operationId,rejection]);
}
