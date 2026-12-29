import type { Pool, PoolClient } from "pg";
import { PASSING_WAITS } from "@evoloop/contracts/session-messages";
import { blockedSinceSql } from "./ops-alerts.js";
import { teamSessionSql } from "./own-sessions.js";

/** A Session that should be at work, and since when something keeps it from that; null: nothing of the kind. Times are ISO strings. */
export interface WorkingSession {
  projectId: string;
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
/**
 * The engine is not there or does not take the words, or the Session is not ready: session_idle_queue_signal leaves such a message out, for its
 * reason is not empty. PROVIDER_HELD: from a pause that is over, and nothing looked at the message since; while it lasts, `heldAt` says so.
 */
const NOT_TAKEN = ["RUNTIME_NOT_READY", "NATIVE_STARTS_UNAVAILABLE", "SESSION_NOT_READY", "PROVIDER_HELD", "EXECUTION_PROFILE_UNVERIFIED"];
/**
 * How the sentences begin that an engine itself says when it does not take a message (`qualifyConversationThread` of both adapters). They have no code;
 * neither has other free text, which says what is waited for in good order.
 */
export const ENGINE_SAYS = ["Claude ", "Owned ", "Native ", "Full conversation ", "Connector receiver "];
const notTaken = (m: string) => `(${codeIn(m, NOT_TAKEN)} OR ${ENGINE_SAYS.map(words => `starts_with(${m}.blocked_reason,'${words}')`).join(" OR ")})`;

/**
 * The team's Sessions that should be at work: they had a Turn of late, or something waits for them. The owner's own Sessions are left out, and so
 * is what waits on purpose: an entry that is suspended, a message its sender has not confirmed since its Run was stopped, words that somebody has to act on.
 *
 * What may be sent and is not is told by session_idle_queue_signal, which the notice of an idle queue uses too. Beside it: messages the engine does not
 * take, a Session that was let go on and does not, and a message that the model service had no room for, counted from its first try and not the last.
 *
 * `engineGoneSince`: since then the engine is not there, and nothing is started or seen to its end, of whichever model service: a Turn or Run that
 * the tables still call running does not run on. With an engine, a Run that is asked for may wait for its place or for a person: it is not counted,
 * but for `runsNotStarted`, those the service does not start because their engine will not do.
 */
export async function readWorkingSessions(db: Pick<Pool | PoolClient, "query">, at: { now: Date; startedAt: Date; engineGoneSince: Date | null; runsNotStarted: string[] }): Promise<WorkingSession[]> {
  const rows = (await db.query(`WITH turn AS (
      SELECT project_id,session_id,max(started_at) FILTER(WHERE native_turn_id IS NOT NULL) AS begun,max(updated_at) FILTER(WHERE state='completed') AS finished,
        max(updated_at) AS changed,bool_or(state IN ('dispatching','running')) AS running FROM session_message_processing GROUP BY 1,2
    ), run AS (
      SELECT project_id,session_id,max(created_at) FILTER(WHERE native_turn_id IS NOT NULL) AS begun,max(updated_at) FILTER(WHERE state='completed') AS finished,
        max(updated_at) AS changed,bool_or(state IN ('dispatching','running')) AS running,min(created_at) FILTER(WHERE state='requested') AS requested,
        min(created_at) FILTER(WHERE state='requested' AND run_id=ANY($4::uuid[])) AS unfit FROM runtime_run GROUP BY 1,2
    ), message AS (
      SELECT m.project_id,m.session_id,min(m.created_at) FILTER(WHERE ${notTaken("m")}) AS not_taken,
        -- From the first try, or from the last one that was at work for long before it was turned away.
        min((SELECT COALESCE(max(a.failed_at) FILTER(WHERE a.failed_at-a.started_at >= interval '20 minutes'),min(a.failed_at)) FROM session_message_rate_limited_attempt a WHERE a.project_id=m.project_id AND a.message_id=m.message_id)) FILTER(WHERE m.retry_at IS NOT NULL) AS no_room
      FROM session_message m WHERE m.target_kind='owned' AND m.state='queued' AND (m.superseded_at IS NULL OR m.superseded_confirmed_at IS NOT NULL)
        AND (m.blocked_reason IS NULL OR ${codeIn("m", [...PASSING_WAITS, "RATE_LIMITED", "RECOVERY_BLOCKED"])} OR ${notTaken("m")}) GROUP BY 1,2
    ), line AS (SELECT project_id,session_id FROM session_line_entry WHERE state IN ('queued','starting') GROUP BY 1,2),
    idle AS (SELECT project_id,session_id,started_at FROM session_idle_queue_signal),
    instance AS (SELECT COALESCE(bool_or(state='draining' OR version>1 AND changed_at > $1::timestamptz - ${LET_GO}),false) AS resting,
      max(changed_at) FILTER(WHERE version>1) AS changed FROM instance_drain)
    SELECT s.project_id,i.resting OR COALESCE(g.phase='blocked' AND (
        g.cause_kind='message' AND EXISTS(SELECT 1 FROM session_message_processing p WHERE p.project_id=g.project_id AND p.message_id=g.cause_id AND p.interrupt_operation_id IS NOT NULL)
        OR g.cause_kind='run' AND EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=g.project_id AND r.run_id=g.cause_id AND (r.interrupt_requested OR r.stop_requested_at IS NOT NULL))),false) AS on_purpose,
      (SELECT min(h.opened_at) FROM session_provider_hold h WHERE h.project_id=s.project_id AND h.session_id=s.session_id AND h.state='held') AS held_at,
      CASE WHEN g.phase='blocked' AND w.waits AND NOT w.running THEN ${blockedSinceSql("g")} END AS gate_closed_at,
      CASE WHEN q.since IS NOT NULL THEN GREATEST(q.since,$2::timestamptz,i.changed,
        (SELECT max(h.released_at) FROM session_provider_hold h WHERE h.project_id=s.project_id AND h.session_id=s.session_id)) END AS queued_at,
      GREATEST(turn.finished,run.finished) AS finished_at
    FROM runtime_session s CROSS JOIN instance i
    LEFT JOIN session_recovery_gate g USING(project_id,session_id) LEFT JOIN turn USING(project_id,session_id) LEFT JOIN run USING(project_id,session_id)
    LEFT JOIN message USING(project_id,session_id) LEFT JOIN line USING(project_id,session_id) LEFT JOIN idle USING(project_id,session_id)
    CROSS JOIN LATERAL (SELECT message.session_id IS NOT NULL OR line.session_id IS NOT NULL OR run.requested IS NOT NULL AS waits,
      COALESCE(turn.running,false) OR COALESCE(run.running,false) AS running) w
    CROSS JOIN LATERAL (SELECT CASE
      WHEN $3::timestamptz IS NOT NULL AND w.running THEN $3
      WHEN $3 IS NOT NULL AND run.requested IS NOT NULL THEN GREATEST($3,run.requested)
      WHEN run.unfit IS NOT NULL AND NOT w.running THEN run.unfit
      -- What waits for an acceptance waits for a person, as it should; of a closed gate the line above tells.
      WHEN w.running OR COALESCE(g.phase,'open') NOT IN ('open','message_pending') THEN NULL
      -- Its own time only: taking that try back took its Turn out of the tables, and with it the time what waits behind it would count from.
      WHEN message.no_room IS NOT NULL THEN message.no_room
      -- Work that waited behind another Turn, or a closed gate, has its time from then on, as in the view.
      ELSE LEAST(idle.started_at,CASE WHEN message.not_taken IS NOT NULL THEN GREATEST(message.not_taken,s.created_at,g.updated_at,turn.changed,run.changed) END,
        CASE WHEN g.phase='message_pending' AND w.waits THEN g.updated_at END) END AS since) q
    WHERE s.state NOT IN ('closing','closed') AND ${teamSessionSql("s.project_id", "s.session_id")}
      AND (w.waits OR w.running OR GREATEST(turn.begun,run.begun) > $1::timestamptz - ${RECENT})`, [at.now, at.startedAt, at.engineGoneSince, at.runsNotStarted])).rows;
  const iso = (value: Date | null): string | null => value ? value.toISOString() : null;
  return rows.map(row => ({ projectId: row.project_id, onPurpose: row.on_purpose, heldAt: iso(row.held_at), gateClosedAt: iso(row.gate_closed_at), queuedAt: iso(row.queued_at), lastFinishedAt: iso(row.finished_at) }));
}
