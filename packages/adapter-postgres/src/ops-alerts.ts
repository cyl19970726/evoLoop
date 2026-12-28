import type { LeaderRecipientAlert } from "@evoloop/contracts/leader-notices";
import { CHILD_LOSS_ALERT_HOLD_MS } from "@evoloop/contracts/provider-hold";
import type { Pool, PoolClient } from "pg";
import { teamSessionSql } from "./own-sessions.js";
import { sessionHeldSql } from "./held-sessions.js";

// Operations alerts (`ops_alert`): a provider pause, a quota-blocked Session, a stall or a scheduling stall opened and resolved, and each delivery attempt
// of its opening and recovery messages. Every write here is one statement on its own; none needs the caller's transaction.

type Queryable = Pick<Pool | PoolClient, "query">;

/**
 * How long the on-call has a delivered alert to itself. What is still not over by then is told to the requirements Session or the Leader as if
 * there were no outlet, once: a message that got through is not yet somebody who looked at it.
 */
const ON_CALL_ALONE = "interval '30 minutes'";
/** SQL: the opening message of the alert `alert` got through, and less than half an hour before `now`. */
export const onCallAloneSql = (alert: string, now: string) => `${alert}.open_delivered_at > ${now} - ${ON_CALL_ALONE}`;

export { sessionHeldSql };

/** Opens the alert of a provider pause (kind `provider_hold`, subject the provider); an existing alert with the key is left as it is. */
export async function openProviderHoldAlert(db: Queryable, value: { projectId: string; alertKey: string; provider: string; openedAt: string | null; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,'provider_hold',$3,'open',$4,$5::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, value.alertKey, value.provider, value.openedAt, JSON.stringify(value.details)]);
}

/** What the alerts of these pauses say they are for, by key, and whether their opening message got through or, after `tries`, was given up on; one that has none is not in it. */
export async function providerHoldAlertsSaid(db: Queryable, projectId: string, keys: string[], tries: number): Promise<Map<string, { category: string | null; settled: boolean }>> {
  const rows = (await db.query(`SELECT alert_key,details->>'category' AS category,open_delivered_at IS NOT NULL OR open_attempts>=$3 AS settled
    FROM ops_alert WHERE project_id=$1 AND alert_key=ANY($2)`, [projectId, keys, tries])).rows;
  return new Map(rows.map(row => [row.alert_key, { category: row.category, settled: row.settled }]));
}

/**
 * Takes back the messages of `recordProviderHoldLogin` that did not get through and are no longer so: the pause is over, or a later try found the login in
 * order. Sent late, such a message would tell somebody to log in for nothing. It is removed, not marked: it was never told, and may have to be again.
 */
export async function dropProviderHoldLogins(db: Queryable, projectId: string): Promise<void> {
  await db.query(`DELETE FROM ops_alert a WHERE a.project_id=$1 AND a.kind='provider_hold' AND a.alert_key LIKE 'hold:%:login' AND a.open_delivered_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM runtime_provider_hold h WHERE h.project_id=a.project_id AND a.alert_key='hold:'||h.hold_id||':login' AND h.state='held' AND h.category='authentication_failed')`, [projectId]);
}

/**
 * One more message about a pause whose alert is out: it needs a login after all. It is over when it is written, so only its opening message is sent, and the
 * alert of the pause alone says when that is released. The key is the pause's, so it is said once.
 */
export async function recordProviderHoldLogin(db: Queryable, value: { projectId: string; alertKey: string; provider: string; at: string; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,resolved_at,resolved_delivered_at,details)
    VALUES($1,$2,'provider_hold',$3,'resolved',$4,$4,$4,$5::jsonb) ON CONFLICT DO NOTHING`, [value.projectId, value.alertKey, value.provider, value.at, JSON.stringify(value.details)]);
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

/**
 * SQL: the gate `g` (a `session_recovery_gate` row) is closed by the failure of a Turn that ran out of model quota or balance. Only the two
 * failure closes count (`034_session_recovery.sql`: a failed Run, a failed ordinary message), with that Turn in `failed` and classified
 * `quota_exhausted`. A gate closed again later for another reason with the same cause kept (a bounded claim release that needs a review,
 * an execution-profile review, an upgrade) is not a quota block. Shared with the stall explanation (`session-attention.ts`).
 */
export const quotaClosedGateSql = (g: string) => {
  if (!/^[a-z_]+$/.test(g)) throw new Error("gate alias must be a plain identifier");
  return `(${g}.phase='blocked' AND ${g}.cause_state='failed' AND (
    ${g}.cause_kind='message' AND ${g}.reason='Ordinary message failed or native outcome unresolved' AND EXISTS(SELECT 1 FROM session_message_processing qp
      WHERE qp.project_id=${g}.project_id AND qp.message_id=${g}.cause_id AND qp.state='failed' AND qp.failure_category='quota_exhausted')
    OR ${g}.cause_kind='run' AND ${g}.reason='Run terminal failure or unresolved native outcome' AND EXISTS(SELECT 1 FROM runtime_run qr
      WHERE qr.project_id=${g}.project_id AND qr.run_id=${g}.cause_id AND qr.state='failed' AND qr.failure_category='quota_exhausted')))`;
};

/** A Session that a spent model quota stopped, as the alert reports it. Times are ISO strings; `failure` is the classified summary, never the provider's raw answer. */
export interface QuotaBlockedSession {
  sessionId: string; causeKind: "message" | "run"; causeId: string; blockedSince: string; provider: string; model: string | null; role: string | null;
  failureCategory: string; failure: string | null; queuedMessages: number;
  /** The last pause of the same provider released after this block began, and what its release did to this Session (the refusal code when it was not resumed). */
  release: { holdId: string; releasedAt: string; skippedCode: string | null } | null;
}

/** The gate's blocked-since, to the millisecond (what an ISO string keeps), so a block and the alert that names it compare equal. */
export const blockedSinceSql = (g: string) => `date_trunc('milliseconds',COALESCE(${g}.blocked_since,${g}.updated_at))`;

/**
 * Team Sessions whose recovery gate a quota failure closed (`quotaClosedGateSql`) and that no open pause explains: while
 * one stops the Session, the pause's own alert says so. So a block that outlives the pause (its release could not resume this Session), or
 * one with no pause at all, is reported here. Closed and own Sessions are left out. Those that already have their alert come last, so a
 * long list never hides a new one.
 */
export async function listQuotaBlockedSessions(db: Queryable, projectId: string): Promise<QuotaBlockedSession[]> {
  const rows = (await db.query(`SELECT g.session_id,g.cause_kind,g.cause_id,${blockedSinceSql("g")} AS blocked_since,
      s.runtime_provider,s.model,
      (SELECT rr.proposal->>'title' FROM role_definition d JOIN role_revision rr ON rr.project_id=d.project_id AND rr.role_id=d.role_id AND rr.revision_id=d.current_revision_id
        WHERE d.project_id=s.project_id AND d.role_id::text=s.role_id::text) AS role,
      COALESCE(p.failure_category,r.failure_category) AS failure_category,
      CASE WHEN g.cause_kind='message' THEN p.failure END AS failure,
      (SELECT count(*)::int FROM session_message m WHERE m.project_id=g.project_id AND m.session_id=g.session_id AND m.state='queued') AS queued,
      h.hold_id AS release_hold_id,h.released_at,
      (SELECT x->>'code' FROM jsonb_array_elements(COALESCE(h.release_summary->'skipped','[]'::jsonb)) x WHERE x->>'sessionId'=g.session_id::text LIMIT 1) AS skipped_code,
      EXISTS(SELECT 1 FROM ops_alert a WHERE a.project_id=g.project_id AND a.kind='session_quota_block' AND a.state='open' AND a.subject=g.session_id::text) AS alerted
    FROM session_recovery_gate g
    JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id AND s.state<>'closed'
    LEFT JOIN session_message_processing p ON g.cause_kind='message' AND p.project_id=g.project_id AND p.message_id=g.cause_id
    LEFT JOIN runtime_run r ON g.cause_kind='run' AND r.project_id=g.project_id AND r.run_id=g.cause_id
    LEFT JOIN LATERAL (SELECT h.hold_id,h.released_at,h.release_summary FROM session_provider_hold h WHERE h.project_id=g.project_id AND h.session_id=g.session_id
        AND h.state='released' AND h.released_at>=COALESCE(g.blocked_since,g.updated_at) ORDER BY h.released_at DESC LIMIT 1) h ON true
    WHERE g.project_id=$1 AND ${quotaClosedGateSql("g")}
      AND ${teamSessionSql("g.project_id", "g.session_id")}
      AND NOT ${sessionHeldSql("g")}
      -- Given the model of another account, and closed, just now: the service opens the gate by itself (selfOpeningGateSql).
      AND NOT EXISTS(SELECT 1 FROM spent_quota_gate q WHERE q.project_id=g.project_id AND q.session_id=g.session_id AND model_account(q.model)<>q.account
        AND q.changed_at IS NOT NULL AND GREATEST(q.changed_at,g.blocked_since) > now() - interval '${CHILD_LOSS_ALERT_HOLD_MS} milliseconds')
    ORDER BY alerted,4,g.session_id LIMIT 200`, [projectId])).rows;
  const iso = (value: unknown) => new Date(value as string | Date).toISOString();
  return rows.map(row => ({ sessionId: String(row.session_id), causeKind: row.cause_kind, causeId: String(row.cause_id), blockedSince: iso(row.blocked_since),
    provider: String(row.runtime_provider), model: row.model ?? null, role: row.role ?? null, failureCategory: String(row.failure_category),
    failure: row.failure ?? null, queuedMessages: Number(row.queued),
    release: row.release_hold_id ? { holdId: String(row.release_hold_id), releasedAt: iso(row.released_at), skippedCode: row.skipped_code ?? null } : null }));
}

/**
 * The alert key of one quota-blocked span: the Session, the failed Turn that closed its gate, and when the gate closed. The same cause closing
 * the gate again later is a new span with its own key.
 */
export const sessionQuotaAlertKey = (sessionId: string, causeId: string, blockedSince: string) =>
  `quota-block:${sessionId}:${causeId}:${new Date(blockedSince).getTime()}`;

/**
 * Opens the alert of a quota-blocked Session (kind `session_quota_block`, subject the Session). An existing alert with the key, or another open
 * one for the same Session, is left as it is: one alert per blocked span, however often the pump looks.
 */
export async function openSessionQuotaAlert(db: Queryable, value: { projectId: string; sessionId: string; causeId: string; blockedSince: string; openedAt: string; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,'session_quota_block',$3,'open',$4,$5::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, sessionQuotaAlertKey(value.sessionId, value.causeId, value.blockedSince), value.sessionId, value.openedAt, JSON.stringify(value.details)]);
}

/** Resolves an open quota-block alert and replaces its details with how the span ended. */
export async function resolveSessionQuotaAlert(db: Queryable, value: { projectId: string; alertKey: string; resolvedAt: string; details: unknown }): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,details=$4::jsonb,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND kind='session_quota_block' AND state='open'",
    [value.projectId, value.alertKey, value.resolvedAt, JSON.stringify(value.details)]);
}

/**
 * Open quota-block alerts whose span is over: the gate is no longer closed by the same quota failure since the same moment (it was resumed,
 * another cause closed it, or it closed again later), or the Session was closed. Each comes with when that happened (never before the alert
 * opened; `now` when nothing dates it) and the recovery decision on that cause, when one is recorded.
 */
export async function endedSessionQuotaAlerts(db: Queryable, projectId: string, now: string): Promise<Array<{ alertKey: string; details: Record<string, unknown>; endedAt: string;
  actorId: string | null; reason: string | null; gatePhase: string | null }>> {
  const rows = (await db.query(`SELECT a.alert_key,a.details,a.opened_at,g.phase,g.updated_at AS gate_at,s.state AS session_state,
      COALESCE(s.close_verified_at,s.close_attempted_at,s.updated_at) AS closed_at,d.actor_id,d.reason,d.created_at AS decided_at
    FROM ops_alert a
    LEFT JOIN session_recovery_gate g ON g.project_id=a.project_id AND g.session_id::text=a.subject
    LEFT JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id::text=a.subject
    LEFT JOIN LATERAL (SELECT d.actor_id,d.reason,d.created_at FROM session_recovery_decision d WHERE d.project_id=a.project_id AND d.session_id::text=a.subject
        AND d.cause_id::text=a.details->>'causeId' AND d.created_at>=(a.details->>'blockedSince')::timestamptz ORDER BY d.created_at DESC LIMIT 1) d ON true
    WHERE a.project_id=$1 AND a.kind='session_quota_block' AND a.state='open'
      AND (g.session_id IS NULL OR s.state='closed' OR NOT ${quotaClosedGateSql("g")} OR g.cause_id::text IS DISTINCT FROM a.details->>'causeId'
        OR ${blockedSinceSql("g")} IS DISTINCT FROM (a.details->>'blockedSince')::timestamptz)`, [projectId])).rows;
  const time = (value: unknown) => value ? new Date(value as string | Date).getTime() : null;
  return rows.map(row => {
    const closed = row.session_state === "closed";
    const at = (closed ? time(row.closed_at) : null) ?? time(row.decided_at) ?? (closed ? null : time(row.gate_at)) ?? new Date(now).getTime();
    return { alertKey: String(row.alert_key), details: row.details ?? {}, endedAt: new Date(Math.max(at, time(row.opened_at) ?? at)).toISOString(),
      actorId: closed ? null : row.actor_id ?? null, reason: closed ? null : row.reason ?? null, gatePhase: closed ? "closed" : row.phase ?? null };
  });
}

/**
 * SQL: at `now` the quota block that closes the gate `g` is the on-call's alone (onCallAloneSql): an open `session_quota_block` alert of that
 * Session for this very span (the same failed Turn and the same moment the gate closed). An older alert left open (the pump stopped
 * watching before it could end it) does not count for a later span.
 */
export const quotaOnCallSql = (g: string, now: string) => {
  if (!/^[a-z_]+$/.test(g)) throw new Error("gate alias must be a plain identifier");
  return `EXISTS(SELECT 1 FROM ops_alert qa WHERE qa.project_id=${g}.project_id AND qa.kind='session_quota_block' AND qa.state='open'
    AND qa.subject=${g}.session_id::text AND qa.details->>'causeId'=${g}.cause_id::text
    AND (qa.details->>'blockedSince')::timestamptz=${blockedSinceSql(g)} AND ${onCallAloneSql("qa", now)})`;
};

export type EngineTroubleKind = "model_unknown" | "compacting_in_circles";

/** Of these Sessions, the team's that are not closed or closing, with the title of their Role. The owner's own Sessions are the owner's to see. */
export async function alertableSessions(db: Queryable, projectId: string, sessionIds: string[]): Promise<Map<string, { role: string | null }>> {
  if (!sessionIds.length) return new Map();
  const rows = (await db.query(`SELECT s.session_id,
      (SELECT rr.proposal->>'title' FROM role_definition d JOIN role_revision rr ON rr.project_id=d.project_id AND rr.role_id=d.role_id AND rr.revision_id=d.current_revision_id
        WHERE d.project_id=s.project_id AND d.role_id::text=s.role_id::text) AS role
    FROM runtime_session s WHERE s.project_id=$1 AND s.session_id=ANY($2::uuid[]) AND s.state NOT IN ('closing','closed') AND ${teamSessionSql("s.project_id", "s.session_id")}`, [projectId, sessionIds])).rows;
  return new Map(rows.map(row => [String(row.session_id), { role: row.role ?? null }]));
}

/** Opens the alert of what the engine said in a Session (subject the Session). One with the key, or another open one of the kind for the Session, is left as it is. */
export async function openEngineTroubleAlert(db: Queryable, value: { projectId: string; alertKey: string; kind: EngineTroubleKind; sessionId: string; openedAt: string; details: unknown }): Promise<void> {
  await db.query("INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,$3,$4,'open',$5,$6::jsonb) ON CONFLICT DO NOTHING",
    [value.projectId, value.alertKey, value.kind, value.sessionId, value.openedAt, JSON.stringify(value.details)]);
}

export async function openEngineTroubleAlerts(db: Queryable, projectId: string): Promise<Array<{ alertKey: string; kind: EngineTroubleKind; sessionId: string; details: Record<string, unknown> }>> {
  const rows = (await db.query("SELECT alert_key,kind,subject,details FROM ops_alert WHERE project_id=$1 AND kind IN ('model_unknown','compacting_in_circles') AND state='open'", [projectId])).rows;
  return rows.map(row => ({ alertKey: String(row.alert_key), kind: row.kind, sessionId: String(row.subject), details: row.details ?? {} }));
}

/** Resolves an open alert of what the engine said and replaces its details with how it ended. */
export async function resolveEngineTroubleAlert(db: Queryable, value: { projectId: string; alertKey: string; resolvedAt: string; details: unknown }): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,details=$4::jsonb,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND state='open'",
    [value.projectId, value.alertKey, value.resolvedAt, JSON.stringify(value.details)]);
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
