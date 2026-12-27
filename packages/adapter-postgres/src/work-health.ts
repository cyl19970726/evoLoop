import type { Pool, PoolClient } from "pg";
import { PASSING_WAITS } from "@evoloop/contracts/session-messages";
import { blockedSinceSql, heldProvidersSql } from "./ops-alerts.js";
import { teamSessionSql } from "./own-sessions.js";

/** A Session that should be at work, and since when something keeps it from that; null: nothing of the kind. Times are ISO strings. */
export interface WorkingSession {
  /** A person stopped it, or the whole instance winds down or has just been let go on. */
  onPurpose: boolean;
  /** Its model service is paused. */
  heldAt: string | null;
  /** Its gate is closed, nothing runs in it, and something waits behind the gate. */
  gateClosedAt: string | null;
  /** Something that could go now waits, and nothing runs in it. Never from before the service started, or before what held it back ended. */
  queuedAt: string | null;
  lastFinishedAt: string | null;
}

/** A Session that had no Turn for longer than this, and for which nothing waits, is one that nobody uses any more. */
const RECENT = "interval '7 days'";
/** After the instance is let go on, its queues take a moment to start. */
const LET_GO = "interval '5 minutes'";
const codeIn = (m: string, codes: readonly string[]) => `split_part(${m}.blocked_reason,':',1) IN (${codes.map(code => `'${code}'`).join(",")})`;
/** The engine is not there, or the Session is not ready: session_idle_queue_signal leaves such a message out, for its reason is not empty. */
const NOT_THERE = ["RUNTIME_NOT_READY", "NATIVE_STARTS_UNAVAILABLE", "SESSION_NOT_READY"];

/**
 * The team's Sessions that should be at work: they had a Turn of late, or something waits for them. The owner's own Sessions are left out, and so
 * is what waits on purpose: an entry that is suspended, a message its sender has not confirmed since its Run was stopped, words that somebody has to act on.
 *
 * What may be sent and is not is told by session_idle_queue_signal, which the notice of an idle queue uses too. Beside it: messages that wait for an
 * engine that is not there, a Run that is not started, and a message that the model service had no room for, counted from its first try and not the last.
 */
export async function readWorkingSessions(db: Pick<Pool | PoolClient, "query">, at: { now: Date; startedAt: Date }): Promise<WorkingSession[]> {
  const rows = (await db.query(`WITH turn AS (
      SELECT project_id,session_id,max(started_at) FILTER(WHERE native_turn_id IS NOT NULL) AS begun,max(updated_at) FILTER(WHERE state='completed') AS finished,
        max(updated_at) AS changed,bool_or(state IN ('dispatching','running')) AS running FROM session_message_processing GROUP BY 1,2
    ), run AS (
      SELECT project_id,session_id,max(created_at) FILTER(WHERE native_turn_id IS NOT NULL) AS begun,max(updated_at) FILTER(WHERE state='completed') AS finished,
        max(updated_at) AS changed,bool_or(state IN ('dispatching','running')) AS running,min(created_at) FILTER(WHERE state='requested') AS requested FROM runtime_run GROUP BY 1,2
    ), message AS (
      SELECT m.project_id,m.session_id,min(m.created_at) FILTER(WHERE ${codeIn("m", NOT_THERE)}) AS not_there,
        min((SELECT min(a.failed_at) FROM session_message_rate_limited_attempt a WHERE a.project_id=m.project_id AND a.message_id=m.message_id)) FILTER(WHERE m.retry_at IS NOT NULL) AS no_room
      FROM session_message m WHERE m.target_kind='owned' AND m.state='queued' AND (m.superseded_at IS NULL OR m.superseded_confirmed_at IS NOT NULL)
        AND (m.blocked_reason IS NULL OR ${codeIn("m", [...PASSING_WAITS, "SESSION_NOT_READY", "RATE_LIMITED", "RECOVERY_BLOCKED"])}) GROUP BY 1,2
    ), line AS (SELECT project_id,session_id FROM session_line_entry WHERE state IN ('queued','starting') GROUP BY 1,2),
    idle AS (SELECT project_id,session_id,started_at FROM session_idle_queue_signal),
    instance AS (SELECT COALESCE(bool_or(state='draining' OR version>1 AND changed_at > $1::timestamptz - ${LET_GO}),false) AS resting,
      max(changed_at) FILTER(WHERE version>1) AS changed FROM instance_drain)
    SELECT i.resting OR COALESCE(g.phase='blocked' AND (
        g.cause_kind='message' AND EXISTS(SELECT 1 FROM session_message_processing p WHERE p.project_id=g.project_id AND p.message_id=g.cause_id AND p.interrupt_operation_id IS NOT NULL)
        OR g.cause_kind='run' AND EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=g.project_id AND r.run_id=g.cause_id AND (r.interrupt_requested OR r.stop_requested_at IS NOT NULL))),false) AS on_purpose,
      (${heldProvidersSql("s.project_id", "opened_at")} AND provider=s.runtime_provider) AS held_at,
      -- What waits for an acceptance waits for a person, as it should.
      CASE WHEN g.phase NOT IN ('open','awaiting_acceptance') AND w.waits AND NOT w.running THEN ${blockedSinceSql("g")} END AS gate_closed_at,
      CASE WHEN COALESCE(g.phase,'open')='open' AND NOT w.running THEN GREATEST(
        -- Work that waited behind another Turn, or a closed gate, has its time from then on, as in the view.
        LEAST(idle.started_at,CASE WHEN message.not_there IS NOT NULL THEN GREATEST(message.not_there,s.created_at,g.updated_at,turn.changed,run.changed) END,message.no_room,run.requested),
        -- Beside a time that is missing the greatest would be one of these: then nothing waits.
        CASE WHEN COALESCE(idle.started_at,message.not_there,message.no_room,run.requested) IS NOT NULL THEN GREATEST($2::timestamptz,i.changed,
          (SELECT max(h.released_at) FROM runtime_provider_hold h WHERE h.project_id=s.project_id AND h.provider=s.runtime_provider)) END) END AS queued_at,
      GREATEST(turn.finished,run.finished) AS finished_at
    FROM runtime_session s CROSS JOIN instance i
    LEFT JOIN session_recovery_gate g USING(project_id,session_id) LEFT JOIN turn USING(project_id,session_id) LEFT JOIN run USING(project_id,session_id)
    LEFT JOIN message USING(project_id,session_id) LEFT JOIN line USING(project_id,session_id) LEFT JOIN idle USING(project_id,session_id)
    CROSS JOIN LATERAL (SELECT message.session_id IS NOT NULL OR line.session_id IS NOT NULL OR run.requested IS NOT NULL AS waits,
      COALESCE(turn.running,false) OR COALESCE(run.running,false) AS running) w
    WHERE s.state NOT IN ('closing','closed') AND ${teamSessionSql("s.project_id", "s.session_id")}
      AND (w.waits OR w.running OR GREATEST(turn.begun,run.begun) > $1::timestamptz - ${RECENT})`, [at.now, at.startedAt])).rows;
  const iso = (value: Date | null): string | null => value ? value.toISOString() : null;
  return rows.map(row => ({ onPurpose: row.on_purpose, heldAt: iso(row.held_at), gateClosedAt: iso(row.gate_closed_at), queuedAt: iso(row.queued_at), lastFinishedAt: iso(row.finished_at) }));
}
