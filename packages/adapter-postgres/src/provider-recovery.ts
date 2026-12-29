import type { Pool, PoolClient } from "pg";
import { HOLD_OVER_AFTER_MS, HOLD_TOLD_AFTER_MS, NEVER_BEGAN_GATE_WAIT_MS, NEVER_BEGAN_OPENINGS_AN_HOUR, PROVIDER_RECOVERY_ACTOR, RATE_LIMITED_GATE_WAIT_MS, SETTLED_GATE_MAX_AGE_MS, holdsProvider, nextProbeAt, type ProviderHold } from "@evoloop/contracts/provider-hold";
import { NEVER_STARTED_FAILURE_CATEGORY, REFUSED_AT_START_FAILURE_CATEGORY } from "@evoloop/contracts/session-messages";
import type { ProviderProbeResult } from "@evoloop/contracts/runtime";
import { MESSAGE_SENDER_SESSION_SQL, derivedUuidSql } from "./child-loss.js";
import { teamSessionSql } from "./own-sessions.js";
import { sessionHeldSql } from "./held-sessions.js";

export { holdStops } from "./held-sessions.js";

// What the automatic recovery reads and records (migration 190): the tries of a spent quota, and the gates that open by themselves.
// Releasing a hold and opening a gate are not done here; they go through the same commands a person uses.

type Queryable = Pick<Pool | PoolClient, "query">;

export interface DueProbe { holdId: string; provider: "codex" | "claude"; version: number; attempt: number; model: string | null }

/** Claims the next due try of each pause, with the model whose Turn failed. The try is counted before it is made, so a crash in the middle cannot repeat it without limit. */
export async function claimDueProbes(db: Queryable, projectId: string, now: string): Promise<DueProbe[]> {
  const due = (await db.query(`SELECT h.hold_id,h.provider,h.version,h.probe_attempts,
      -- A pause from before migration 232 does not say the model: then the one its Session has. Of one account and with none, it is the engine's own.
      CASE WHEN h.account IS NOT NULL THEN h.model ELSE COALESCE(h.model,(SELECT rev.model FROM session_execution_profile p JOIN session_execution_profile_revision rev
        ON rev.project_id=p.project_id AND rev.session_id=p.session_id AND rev.revision_id=p.active_revision_id
        WHERE p.project_id=s.project_id AND p.session_id=s.session_id), s.model) END AS model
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

/**
 * Records how a try ended. One that did not pass moves the next try; a reset time the provider gave this time replaces the older one. The pause
 * is for what the last answer said: a login that ends while the quota is spent needs a person, and waiting for the quota would not help. It is
 * still tried, so it goes on by itself once somebody has logged in. The version stays: who reads the pause meanwhile can still release it.
 */
export async function settleProbe(db: Queryable, projectId: string, probe: DueProbe, result: ProviderProbeResult, now: string): Promise<void> {
  const failure = result.outcome === "refused" ? result.failure : null;
  const resetAt = failure?.quotaResetAt ?? null;
  await db.query(`UPDATE runtime_provider_hold_probe SET finished_at=$4,outcome=$5,failure_category=$6,detail=$7,quota_reset_at=$8
    WHERE project_id=$1 AND hold_id=$2 AND attempt=$3 AND finished_at IS NULL`,
    [projectId, probe.holdId, probe.attempt, now, result.outcome, failure?.category ?? null,
      (failure?.summary ?? (result.outcome === "error" ? result.detail : null))?.slice(0, 1000) ?? null, resetAt]);
  const cause = holdsProvider(failure?.category) ? failure : null;
  if (result.outcome !== "passed")
    await db.query(`UPDATE runtime_provider_hold SET next_probe_at=$4,category=COALESCE($5,category),
        reason=CASE WHEN category=$5 THEN reason ELSE COALESCE($6,reason) END
      WHERE project_id=$1 AND hold_id=$2 AND state='held' AND probe_attempts=$3`,
      [projectId, probe.holdId, probe.attempt, nextProbeAt(probe.attempt, now, resetAt), cause?.category ?? null, cause ? cause.summary.trim().slice(0, 1000) || cause.category : null]);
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

/** Why a gate opens by itself: the provider had no room; the message that closed it was done after all; it never began; the quota was spent, and the Session has the model of another account since. */
export type SelfOpeningKind = "no_room" | "completed" | "never_began" | "other_account";
/**
 * SQL text: the closed gates the service opens by itself, `kind` why, and `opens_at` when. The pump that opens them (listSelfOpeningGates)
 * and what a Session says while its gate is closed (readRecoveryHold) both read this one text, so they cannot differ. `now`: a SQL expression.
 *
 * Nobody else decides these: not a gate inside a queue claim (the queue's own retry decision), nor one of a paused provider or with
 * unconfirmed model settings, and for a message's outcome not one a person stopped. `no_room`, of a message or a Run, begins with migration
 * 190; a gate closed before it stays with the person it was left to. The other two are about messages only, and only for a day. A completed
 * message leaves `cause_state` as it was, so its processing is asked. What never began waits from when the gate first closed, and only
 * NEVER_BEGAN_OPENINGS_AN_HOUR times in the hour before that, counted from the decisions on record. `other_account` once for each change, for a day.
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
    UNION ALL
    -- Changed while the Turn ran, it is known only once that one has failed.
    SELECT 'other_account',GREATEST(q.changed_at,g.blocked_since) FROM spent_quota_gate q WHERE q.project_id=g.project_id AND q.session_id=g.session_id
      AND q.changed_at IS NOT NULL AND GREATEST(q.changed_at,g.blocked_since) > ${now} - interval '${SETTLED_GATE_MAX_AGE_MS} milliseconds' AND model_account(q.model)<>q.account
  ) k
  WHERE g.phase='blocked' AND g.queue_id IS NULL AND g.claim_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM session_execution_profile e WHERE e.project_id=g.project_id AND e.session_id=g.session_id AND e.activation_state<>'active')
    AND NOT ${sessionHeldSql("g")}`;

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

interface HoldNotice extends Pick<ProviderHold, "provider" | "account" | "model"> { holdId: string; messageId: string; operationId: string }
export interface LongStop extends HoldNotice { category: string; openedAt: string; nextProbeAt: string | null;
  /** What waits for the end of this pause and goes on by itself with it: Tasks in a Session's queue, and messages. What stands there for a person does not count. */
  tasks: number; messages: number }
export interface LoginFoundLate extends HoldNotice { openedAt: string; nextProbeAt: string | null }
export interface LongStopOver extends HoldNotice {
  /** The Leader was told that it stopped. */
  told: boolean;
  /** When the first stop not yet told as over began, how long it stood still since (without the time in between), and when it was released. */
  since: string; stoppedMs: number; releasedAt: string;
  /** Sessions this release could not free, and which are still blocked. */
  leftBehind: number }

const stoppedNoticeSql = (h: string) => derivedUuidSql("provider-stopped-message", `${h}.hold_id::text`);
const loginNoticeSql = (h: string) => derivedUuidSql("provider-login-message", `${h}.hold_id::text`);
const overNoticeSql = (h: string) => derivedUuidSql("provider-over-message", `${h}.hold_id::text`);
/** SQL: a notice with this id was posted. The message is the only record of it, so a restart tells nothing twice. */
const postedSql = (h: string, id: string) => `EXISTS(SELECT 1 FROM session_message n WHERE n.project_id=${h}.project_id AND n.message_id=${id})`;
const holdNotice = (row: Record<string, any>): HoldNotice =>
  ({ holdId: row.hold_id, provider: row.provider, account: row.account, model: row.model, messageId: row.notice_message_id, operationId: row.notice_operation_id });

/** What the notice of a long stop says where the login has ended: that is how it is known whether it was told. */
export const LOGIN_ENDED = "登录失效了";

/** The pauses open for an hour that the Leader was not told of, whoever has the alert: that it got through is not yet somebody who looked at it. */
export async function listLongStops(db: Queryable, projectId: string, now: string): Promise<LongStop[]> {
  const waitsHere = `EXISTS(SELECT 1 FROM session_provider_hold o WHERE o.project_id=h.project_id AND o.hold_id=h.hold_id AND o.session_id=s.session_id)
    AND s.state<>'closed' AND ${teamSessionSql("s.project_id", "s.session_id")}`;
  const rows = (await db.query(`SELECT h.hold_id,h.provider,h.account,h.model,h.category,h.opened_at,h.next_probe_at,${stoppedNoticeSql("h")} AS notice_message_id,
      ${derivedUuidSql("provider-stopped-operation", "h.hold_id::text")} AS notice_operation_id,
      (SELECT count(DISTINCT e.task_id)::int FROM (
          SELECT l.project_id,l.session_id,l.task_id FROM session_line_entry l WHERE l.project_id=$1 AND l.state IN ('queued','starting')
          UNION ALL SELECT q.project_id,q.session_id,q.task_id FROM resident_queue_entry q WHERE q.project_id=$1 AND q.state='queued') e
        JOIN runtime_session s ON s.project_id=e.project_id AND s.session_id=e.session_id WHERE ${waitsHere}) AS tasks,
      -- The question a queued Task asks its Session is that Task, not one more message.
      (SELECT count(*)::int FROM session_message m JOIN runtime_session s ON s.project_id=m.project_id AND s.session_id=m.session_id
        WHERE m.project_id=$1 AND m.target_kind='owned' AND m.state='queued' AND ${waitsHere}
          AND NOT EXISTS(SELECT 1 FROM session_line_entry l WHERE l.project_id=m.project_id AND l.message_id=m.message_id)) AS messages
    FROM runtime_provider_hold h
    WHERE h.project_id=$1 AND h.state='held' AND h.opened_at<=$2::timestamptz-interval '${HOLD_TOLD_AFTER_MS} milliseconds'
      AND NOT ${postedSql("h", stoppedNoticeSql("h"))}
    ORDER BY h.opened_at,h.hold_id`, [projectId, now])).rows;
  return rows.map(row => ({ ...holdNotice(row), category: row.category, openedAt: row.opened_at.toISOString(),
    nextProbeAt: row.next_probe_at?.toISOString() ?? null, tasks: row.tasks, messages: row.messages }));
}

/** The stops the Leader was told of as a spent quota, where a later try found that the login has ended too: told once for each, whatever it says after that. */
export async function listLoginsFoundLate(db: Queryable, projectId: string): Promise<LoginFoundLate[]> {
  const rows = (await db.query(`SELECT h.hold_id,h.provider,h.account,h.model,h.opened_at,h.next_probe_at,${loginNoticeSql("h")} AS notice_message_id,
      ${derivedUuidSql("provider-login-operation", "h.hold_id::text")} AS notice_operation_id
    FROM runtime_provider_hold h JOIN session_message told ON told.project_id=h.project_id AND told.message_id=${stoppedNoticeSql("h")}
    WHERE h.project_id=$1 AND h.state='held' AND h.category='authentication_failed' AND position($2 in told.content)=0 AND NOT ${postedSql("h", loginNoticeSql("h"))}
    ORDER BY h.opened_at,h.hold_id`, [projectId, LOGIN_ENDED])).rows;
  return rows.map(row => ({ ...holdNotice(row), openedAt: row.opened_at.toISOString(), nextProbeAt: row.next_probe_at?.toISOString() ?? null }));
}

/** That a stop is over is news for so long to a Leader that was not told of the stop; after it, and at the first start of a version that tells, it is not. */
const OVER_IS_NEWS_MS = 60 * 60_000;
/**
 * The providers, or accounts of one, that go on again after a stop of an hour, one row each, for the last day: released a while ago, not stopped since, and the
 * Leader not told so yet. It counts from the first stop the Leader was told of, with every pause since.
 */
export async function listLongStopsOver(db: Queryable, projectId: string, now: string): Promise<LongStopOver[]> {
  const day = `$2::timestamptz-interval '${SETTLED_GATE_MAX_AGE_MS} milliseconds'`;
  const rows = (await db.query(`SELECT r.hold_id,r.provider,r.account,r.model,r.released_at,long.since,long.told,${overNoticeSql("r")} AS notice_message_id,
      ${derivedUuidSql("provider-over-operation", "r.hold_id::text")} AS notice_operation_id,
      (SELECT sum(extract(epoch FROM k.released_at-k.opened_at)*1000)::float8 FROM runtime_provider_hold k
        WHERE k.project_id=r.project_id AND k.provider=r.provider AND k.account IS NOT DISTINCT FROM r.account AND k.opened_at>=long.since) AS stopped_ms,
      (SELECT count(*)::int FROM jsonb_array_elements(COALESCE(r.release_summary->'skipped','[]'::jsonb)) x
        JOIN session_recovery_gate g ON g.project_id=r.project_id AND g.session_id::text=x->>'sessionId' AND g.phase='blocked'
        WHERE ${teamSessionSql("g.project_id", "g.session_id")}) AS left_behind
    FROM runtime_provider_hold r
    JOIN LATERAL (SELECT COALESCE(min(h.opened_at) FILTER (WHERE ${postedSql("h", stoppedNoticeSql("h"))}),min(h.opened_at)) AS since,
        bool_or(${postedSql("h", stoppedNoticeSql("h"))}) AS told FROM runtime_provider_hold h
      WHERE h.project_id=r.project_id AND h.provider=r.provider AND h.account IS NOT DISTINCT FROM r.account AND h.state='released' AND h.released_at>${day}
        AND h.released_at-h.opened_at>=interval '${HOLD_TOLD_AFTER_MS} milliseconds'
        AND NOT EXISTS(SELECT 1 FROM runtime_provider_hold o WHERE o.project_id=h.project_id AND o.provider=h.provider AND o.account IS NOT DISTINCT FROM h.account AND o.opened_at>=h.opened_at
          AND ${postedSql("o", overNoticeSql("o"))})) long ON long.since IS NOT NULL
    WHERE r.project_id=$1 AND r.state='released' AND r.released_at>${day} AND r.released_at<=$2::timestamptz-interval '${HOLD_OVER_AFTER_MS} milliseconds'
      AND (long.told OR r.released_at>$2::timestamptz-interval '${OVER_IS_NEWS_MS} milliseconds')
      AND NOT EXISTS(SELECT 1 FROM runtime_provider_hold later WHERE later.project_id=r.project_id AND later.provider=r.provider AND later.account IS NOT DISTINCT FROM r.account AND later.opened_at>r.opened_at)
    ORDER BY r.released_at,r.hold_id`, [projectId, now])).rows;
  return rows.map(row => ({ ...holdNotice(row), told: row.told, since: row.since.toISOString(), stoppedMs: row.stopped_ms,
    releasedAt: row.released_at.toISOString(), leftBehind: row.left_behind }));
}
