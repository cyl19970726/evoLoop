import type { LeaderRecipientAlert } from "@evoloop/contracts/leader-notices";
import type { Pool, PoolClient } from "pg";
import { teamSessionSql } from "./own-sessions.js";

// Operations alerts (`ops_alert`): a provider pause, a quota-blocked Session, a stall or a scheduling stall opened and resolved, and each delivery attempt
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

/** A Session that a spent model quota stopped, as the alert reports it. Times are ISO strings; `failure` is the classified summary, never the provider's raw answer. */
export interface QuotaBlockedSession {
  sessionId: string; causeKind: "message" | "run"; causeId: string; blockedSince: string; provider: string; model: string | null; role: string | null;
  failureCategory: string; failure: string | null; queuedMessages: number;
  /** The last pause of the same provider released after this block began, and what its release did to this Session (the refusal code when it was not resumed). */
  release: { holdId: string; releasedAt: string; skippedCode: string | null } | null;
}

/**
 * Team Sessions whose recovery gate is closed by a Turn (an ordinary message or a Run) that failed because the model quota or balance ran out
 * (`failure_category=quota_exhausted`), and that no open pause of their provider explains: while the provider is paused, the pause's own alert
 * says so. So a block that outlives the pause (its release could not resume this Session) is reported here. Closed and own Sessions are left out.
 */
export async function listQuotaBlockedSessions(db: Queryable, projectId: string): Promise<QuotaBlockedSession[]> {
  const rows = (await db.query(`SELECT g.session_id,g.cause_kind,g.cause_id,COALESCE(g.blocked_since,g.updated_at) AS blocked_since,
      s.runtime_provider,s.model,
      (SELECT rr.proposal->>'title' FROM role_definition d JOIN role_revision rr ON rr.project_id=d.project_id AND rr.role_id=d.role_id AND rr.revision_id=d.current_revision_id
        WHERE d.project_id=s.project_id AND d.role_id::text=s.role_id::text) AS role,
      COALESCE(p.failure_category,r.failure_category) AS failure_category,
      CASE WHEN g.cause_kind='message' THEN p.failure END AS failure,
      (SELECT count(*)::int FROM session_message m WHERE m.project_id=g.project_id AND m.session_id=g.session_id AND m.state='queued') AS queued,
      h.hold_id AS release_hold_id,h.released_at,
      (SELECT x->>'code' FROM jsonb_array_elements(COALESCE(h.release_summary->'skipped','[]'::jsonb)) x WHERE x->>'sessionId'=g.session_id::text LIMIT 1) AS skipped_code
    FROM session_recovery_gate g
    JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id AND s.state<>'closed'
    LEFT JOIN session_message_processing p ON g.cause_kind='message' AND p.project_id=g.project_id AND p.message_id=g.cause_id AND p.state='failed'
    LEFT JOIN runtime_run r ON g.cause_kind='run' AND r.project_id=g.project_id AND r.run_id=g.cause_id AND r.state='failed'
    LEFT JOIN LATERAL (SELECT h.hold_id,h.released_at,h.release_summary FROM runtime_provider_hold h WHERE h.project_id=g.project_id AND h.provider=s.runtime_provider
        AND h.state='released' AND h.released_at>=COALESCE(g.blocked_since,g.updated_at) ORDER BY h.released_at DESC LIMIT 1) h ON true
    WHERE g.project_id=$1 AND g.phase='blocked' AND g.cause_kind IN ('message','run')
      AND COALESCE(p.failure_category,r.failure_category)='quota_exhausted'
      AND ${teamSessionSql("g.project_id", "g.session_id")}
      AND NOT EXISTS(SELECT 1 FROM runtime_provider_hold o WHERE o.project_id=g.project_id AND o.provider=s.runtime_provider AND o.state='held')
    ORDER BY 4,g.session_id LIMIT 50`, [projectId])).rows;
  const iso = (value: unknown) => new Date(value as string | Date).toISOString();
  return rows.map(row => ({ sessionId: String(row.session_id), causeKind: row.cause_kind, causeId: String(row.cause_id), blockedSince: iso(row.blocked_since),
    provider: String(row.runtime_provider), model: row.model ?? null, role: row.role ?? null, failureCategory: String(row.failure_category),
    failure: row.failure ?? null, queuedMessages: Number(row.queued),
    release: row.release_hold_id ? { holdId: String(row.release_hold_id), releasedAt: iso(row.released_at), skippedCode: row.skipped_code ?? null } : null }));
}

/** The alert key of one quota-blocked span: the Session and the failed Turn that closed its gate. */
export const sessionQuotaAlertKey = (sessionId: string, causeId: string) => `quota-block:${sessionId}:${causeId}`;

/**
 * Opens the alert of a quota-blocked Session (kind `session_quota_block`, subject the Session). An existing alert with the key, or another open
 * one for the same Session, is left as it is: one alert per blocked span, however often the pump looks.
 */
export async function openSessionQuotaAlert(db: Queryable, value: { projectId: string; sessionId: string; causeId: string; openedAt: string; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,'session_quota_block',$3,'open',$4,$5::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, sessionQuotaAlertKey(value.sessionId, value.causeId), value.sessionId, value.openedAt, JSON.stringify(value.details)]);
}

/** Resolves an open quota-block alert and replaces its details with how the span ended. */
export async function resolveSessionQuotaAlert(db: Queryable, value: { projectId: string; alertKey: string; resolvedAt: string; details: unknown }): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,details=$4::jsonb,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND kind='session_quota_block' AND state='open'",
    [value.projectId, value.alertKey, value.resolvedAt, JSON.stringify(value.details)]);
}

/**
 * Open quota-block alerts whose span is over: the gate is no longer closed by the same failed Turn (it was resumed, or another cause closed it),
 * or the Session was closed. Each comes with the recovery decision on that cause, when one is recorded.
 */
export async function endedSessionQuotaAlerts(db: Queryable, projectId: string): Promise<Array<{ alertKey: string; details: Record<string, unknown>; endedAt: string;
  actorId: string | null; reason: string | null; gatePhase: string | null }>> {
  const rows = (await db.query(`SELECT a.alert_key,a.details,g.phase,g.updated_at AS gate_at,s.state AS session_state,d.actor_id,d.reason,d.created_at AS decided_at
    FROM ops_alert a
    LEFT JOIN session_recovery_gate g ON g.project_id=a.project_id AND g.session_id::text=a.subject
    LEFT JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id::text=a.subject
    LEFT JOIN LATERAL (SELECT d.actor_id,d.reason,d.created_at FROM session_recovery_decision d WHERE d.project_id=a.project_id AND d.session_id::text=a.subject
        AND d.cause_id::text=a.details->>'causeId' ORDER BY d.created_at DESC LIMIT 1) d ON true
    WHERE a.project_id=$1 AND a.kind='session_quota_block' AND a.state='open'
      AND (g.session_id IS NULL OR s.state='closed' OR g.phase<>'blocked' OR g.cause_id::text IS DISTINCT FROM a.details->>'causeId')`, [projectId])).rows;
  return rows.map(row => ({ alertKey: String(row.alert_key), details: row.details ?? {},
    endedAt: new Date((row.decided_at ?? row.gate_at ?? new Date()) as string | Date).toISOString(),
    actorId: row.actor_id ?? null, reason: row.reason ?? null, gatePhase: row.session_state === "closed" ? "closed" : row.phase ?? null }));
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
