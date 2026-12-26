import type { Pool, PoolClient } from "pg";
import { NEVER_BEGAN_GATE_WAIT_MS, NEVER_BEGAN_OPENINGS_AN_HOUR, PROVIDER_RECOVERY_ACTOR, RATE_LIMITED_GATE_WAIT_MS, SETTLED_GATE_MAX_AGE_MS, nextProbeAt } from "@evoloop/contracts/provider-hold";
import { NEVER_STARTED_FAILURE_CATEGORY, REFUSED_AT_START_FAILURE_CATEGORY } from "@evoloop/contracts/session-messages";
import type { ProviderProbeResult } from "@evoloop/contracts/runtime";
import { MESSAGE_SENDER_SESSION_SQL, derivedUuidSql } from "./child-loss.js";

// What the automatic recovery reads and records (migration 190): the tries of a spent quota, and the gates that open by themselves.
// Releasing a hold and opening a gate are not done here; they go through the same commands a person uses.

type Queryable = Pick<Pool | PoolClient, "query">;

export interface DueProbe { holdId: string; provider: "codex" | "claude"; version: number; attempt: number; model: string | null }

/** Claims the next due try of each held provider. The try is counted before it is made, so a crash in the middle cannot repeat it without limit. */
export async function claimDueProbes(db: Queryable, projectId: string, now: string): Promise<DueProbe[]> {
  const due = (await db.query(`SELECT h.hold_id,h.provider,h.version,h.probe_attempts,
      COALESCE((SELECT rev.model FROM session_execution_profile p JOIN session_execution_profile_revision rev
        ON rev.project_id=p.project_id AND rev.session_id=p.session_id AND rev.revision_id=p.active_revision_id
        WHERE p.project_id=s.project_id AND p.session_id=s.session_id), s.model) AS model
    FROM runtime_provider_hold h LEFT JOIN runtime_session s ON s.project_id=h.project_id AND s.session_id=h.cause_session_id
    WHERE h.project_id=$1 AND h.state='held' AND h.next_probe_at<=$2`, [projectId, now])).rows;
  const claimed: DueProbe[] = [];
  for (const row of due) {
    const attempt = row.probe_attempts + 1;
    const taken = await db.query(`WITH taken AS (UPDATE runtime_provider_hold SET probe_attempts=$3,next_probe_at=$4
        WHERE project_id=$1 AND hold_id=$2 AND state='held' AND probe_attempts=$3-1 AND next_probe_at<=$5 RETURNING hold_id)
      INSERT INTO runtime_provider_hold_probe(project_id,hold_id,attempt,model,started_at) SELECT $1,hold_id,$3,$6,$5 FROM taken`,
      [projectId, row.hold_id, attempt, nextProbeAt(attempt, now, null), now, row.model]);
    if (taken.rowCount) claimed.push({ holdId: row.hold_id, provider: row.provider, version: row.version, attempt, model: row.model ?? null });
  }
  return claimed;
}

/** Records how a try ended. One that did not pass moves the next try; a reset time the provider gave this time replaces the older one. */
export async function settleProbe(db: Queryable, projectId: string, probe: DueProbe, result: ProviderProbeResult, now: string): Promise<void> {
  const failure = result.outcome === "refused" ? result.failure : null;
  const resetAt = failure?.quotaResetAt ?? null;
  await db.query(`UPDATE runtime_provider_hold_probe SET finished_at=$4,outcome=$5,failure_category=$6,detail=$7,quota_reset_at=$8
    WHERE project_id=$1 AND hold_id=$2 AND attempt=$3 AND finished_at IS NULL`,
    [projectId, probe.holdId, probe.attempt, now, result.outcome, failure?.category ?? null,
      (failure?.summary ?? (result.outcome === "error" ? result.detail : null))?.slice(0, 1000) ?? null, resetAt]);
  if (result.outcome !== "passed")
    await db.query("UPDATE runtime_provider_hold SET next_probe_at=$4 WHERE project_id=$1 AND hold_id=$2 AND state='held' AND probe_attempts=$3",
      [projectId, probe.holdId, probe.attempt, nextProbeAt(probe.attempt, now, resetAt)]);
}

export interface ChildLossGate { sessionId: string; version: number; causeId: string; resumeMessageId: string | null; causeKind: "run" | "message"; lossReason: string; lostAt: string }

/**
 * Sessions whose gate was closed, long enough ago, by a Turn that a lost Codex child cut off (view child_loss_recoverable_gate,
 * migration 214, says exactly which). The caller opens them only while the runtime is back.
 */
export async function listChildLossGates(db: Queryable, projectId: string, blockedBefore: string): Promise<ChildLossGate[]> {
  const rows = (await db.query(`SELECT session_id,version,cause_kind,cause_id,resume_message_id,loss_reason,lost_at FROM child_loss_recoverable_gate
    WHERE project_id=$1 AND blocked_since<=$2 ORDER BY blocked_since,session_id LIMIT 50`, [projectId, blockedBefore])).rows;
  return rows.map(row => ({ sessionId: row.session_id, version: row.version, causeKind: row.cause_kind, causeId: row.cause_id,
    resumeMessageId: row.resume_message_id, lossReason: row.loss_reason, lostAt: new Date(row.lost_at).toISOString() }));
}

/** Categories of a failed message that say its Turn never began. */
const NEVER_BEGAN_SQL = `('${NEVER_STARTED_FAILURE_CATEGORY}','${REFUSED_AT_START_FAILURE_CATEGORY}')`;

/** Why a gate opens by itself: the provider had no room; the message that closed it was done after all; it never began. */
export type SelfOpeningKind = "no_room" | "completed" | "never_began";
/**
 * SQL text: the closed gates the service opens by itself, `kind` why, and `opens_at` when. The pump that opens them (listSelfOpeningGates)
 * and what a Session says while its gate is closed (readRecoveryHold) both read this one text, so they cannot differ. `now`: a SQL expression.
 *
 * Nobody else decides these: not a gate inside a queue claim (the queue's own retry decision), nor one of a paused provider or with
 * unconfirmed model settings, and for a message's outcome not one a person stopped. `no_room`, of a message or a Run, begins with migration
 * 190; a gate closed before it stays with the person it was left to. The other two are about messages only, and only for a day. A completed
 * message leaves `cause_state` as it was, so its processing is asked. What never began waits from when the gate first closed, and only
 * NEVER_BEGAN_OPENINGS_AN_HOUR times in the hour before that, counted from the decisions on record.
 */
export const selfOpeningGateSql = (now: string): string => `SELECT g.project_id,g.session_id,g.version,g.cause_id,g.resume_message_id,k.kind,k.opens_at
  FROM session_recovery_gate g
  JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id AND s.state='ready'
  CROSS JOIN LATERAL (
    SELECT 'no_room' AS kind, g.blocked_since + interval '${RATE_LIMITED_GATE_WAIT_MS} milliseconds' AS opens_at
      WHERE g.cause_state='failed' AND g.blocked_since>=(SELECT started_at FROM provider_recovery_start)
        AND (g.cause_kind='message' AND EXISTS(SELECT 1 FROM session_message_processing p WHERE p.project_id=g.project_id AND p.message_id=g.cause_id
            AND p.state='failed' AND p.failure_category IN ('rate_limited','provider_unavailable'))
          OR g.cause_kind='run' AND EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=g.project_id AND r.run_id=g.cause_id
            AND r.state='failed' AND r.failure_category IN ('rate_limited','provider_unavailable')))
    UNION ALL
    SELECT CASE p.state WHEN 'completed' THEN 'completed' ELSE 'never_began' END,
        -- Known only now: it is not late until this is known.
        GREATEST(p.updated_at, g.blocked_since + CASE p.state WHEN 'completed' THEN interval '0' ELSE interval '${NEVER_BEGAN_GATE_WAIT_MS} milliseconds' END)
      FROM session_message_processing p
      WHERE g.cause_kind='message' AND p.project_id=g.project_id AND p.message_id=g.cause_id AND p.session_id=g.session_id
        AND p.interrupt_operation_id IS NULL AND g.blocked_since > ${now} - interval '${SETTLED_GATE_MAX_AGE_MS} milliseconds'
        AND (p.state='completed' OR p.state='failed' AND p.failure_category IN ${NEVER_BEGAN_SQL}
          AND ${NEVER_BEGAN_OPENINGS_AN_HOUR} > (SELECT count(*) FROM session_recovery_decision d
            JOIN session_message_processing dp ON dp.project_id=d.project_id AND dp.message_id=d.cause_id AND dp.state='failed' AND dp.failure_category IN ${NEVER_BEGAN_SQL}
            WHERE d.project_id=g.project_id AND d.session_id=g.session_id AND d.actor_id='${PROVIDER_RECOVERY_ACTOR}' AND d.created_at > g.blocked_since - interval '1 hour'))
  ) k
  WHERE g.phase='blocked' AND g.queue_id IS NULL AND g.claim_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM session_execution_profile e WHERE e.project_id=g.project_id AND e.session_id=g.session_id AND e.activation_state<>'active')
    AND NOT EXISTS(SELECT 1 FROM runtime_provider_hold h WHERE h.project_id=g.project_id AND h.provider=s.runtime_provider AND h.state='held')`;

export interface SelfOpeningGate { sessionId: string; version: number; causeId: string; resumeMessageId: string | null; kind: SelfOpeningKind }
/** The gates of selfOpeningGateSql whose time has come. */
export async function listSelfOpeningGates(db: Queryable, projectId: string, now: string): Promise<SelfOpeningGate[]> {
  const rows = (await db.query(`SELECT * FROM (${selfOpeningGateSql("$2::timestamptz")}) o WHERE o.project_id=$1 AND o.opens_at<=$2::timestamptz
    ORDER BY o.opens_at,o.session_id LIMIT 50`, [projectId, now])).rows;
  return rows.map(row => ({ sessionId: row.session_id, version: row.version, causeId: row.cause_id, resumeMessageId: row.resume_message_id, kind: row.kind }));
}

export interface NeverBeganSenderNotice { messageId: string; sessionId: string; senderSessionId: string; noticeMessageId: string; noticeOperationId: string; /** When it was sent, not when it was its turn. */ at: string }
/**
 * Messages of the last day that never began and whose sending Session has not been told so yet, whether or not a gate opened since. Told
 * once: the notice's ids are derived from the message. `skip`: messages given up on or waiting a retry.
 */
export async function listNeverBeganSenderNotices(db: Queryable, projectId: string, now: string, skip: readonly string[] = []): Promise<NeverBeganSenderNotice[]> {
  const noticeId = derivedUuidSql("never-began-sender-message", "m.message_id::text");
  const rows = (await db.query(`SELECT m.message_id,m.session_id,sender.session_id AS sender_session_id,m.created_at,${noticeId} AS notice_message_id,
      ${derivedUuidSql("never-began-sender-operation", "m.message_id::text")} AS notice_operation_id
    FROM session_message_processing p
    JOIN session_message m ON m.project_id=p.project_id AND m.message_id=p.message_id AND m.state='failed'
    ${MESSAGE_SENDER_SESSION_SQL}
    WHERE p.project_id=$1 AND p.state='failed' AND p.failure_category IN ${NEVER_BEGAN_SQL}
      AND p.updated_at > $2::timestamptz - interval '${SETTLED_GATE_MAX_AGE_MS} milliseconds' AND NOT (m.message_id = ANY($3::uuid[]))
      AND NOT EXISTS (SELECT 1 FROM session_message n WHERE n.project_id=m.project_id AND n.message_id=${noticeId})
    ORDER BY p.updated_at LIMIT 20`, [projectId, now, skip])).rows;
  return rows.map(row => ({ messageId: String(row.message_id), sessionId: String(row.session_id), senderSessionId: String(row.sender_session_id),
    noticeMessageId: String(row.notice_message_id), noticeOperationId: String(row.notice_operation_id), at: new Date(row.created_at).toISOString() }));
}
