import type { Pool, PoolClient } from "pg";
import { nextProbeAt } from "@evoloop/contracts/provider-hold";
import type { ProviderProbeResult } from "@evoloop/contracts/runtime";

// What the automatic recovery reads and records (migration 190): the tries of a spent quota, and the gates a rate limit closed.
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

export interface RateLimitedGate { sessionId: string; version: number; causeId: string; resumeMessageId: string | null }
export interface ChildLossGate extends RateLimitedGate { causeKind: "run" | "message"; lossReason: string; lostAt: string }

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

/**
 * Sessions whose gate was closed, long enough ago, by a Turn that the provider had no room for. Its outcome is known and nothing about
 * the Session is in doubt. A gate inside a queue claim stays with the queue's own retry decision, and one closed before this existed
 * (migration 190) stays with the person it was left to.
 */
export async function listRateLimitedGates(db: Queryable, projectId: string, blockedBefore: string): Promise<RateLimitedGate[]> {
  const rows = (await db.query(`SELECT g.session_id,g.version,g.cause_id,g.resume_message_id FROM session_recovery_gate g
    JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id AND s.state='ready'
    WHERE g.project_id=$1 AND g.phase='blocked' AND g.cause_state='failed' AND g.queue_id IS NULL AND g.claim_id IS NULL AND g.blocked_since<=$2
      AND g.blocked_since>=(SELECT started_at FROM provider_recovery_start)
      AND (g.cause_kind='message' AND EXISTS(SELECT 1 FROM session_message_processing p WHERE p.project_id=g.project_id AND p.message_id=g.cause_id
          AND p.state='failed' AND p.failure_category IN ('rate_limited','provider_unavailable'))
        OR g.cause_kind='run' AND EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=g.project_id AND r.run_id=g.cause_id
          AND r.state='failed' AND r.failure_category IN ('rate_limited','provider_unavailable')))
      AND NOT EXISTS(SELECT 1 FROM runtime_provider_hold h WHERE h.project_id=g.project_id AND h.provider=s.runtime_provider AND h.state='held')
    ORDER BY g.blocked_since,g.session_id LIMIT 50`, [projectId, blockedBefore])).rows;
  return rows.map(row => ({ sessionId: row.session_id, version: row.version, causeId: row.cause_id, resumeMessageId: row.resume_message_id }));
}
