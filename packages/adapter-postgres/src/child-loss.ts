import type { Pool, PoolClient } from "pg";
import { teamSessionSql } from "./own-sessions.js";

// What happens after a lost Codex child, read from the execution-loss record (`session_attention`, cause `connection_unavailable`, migrations
// 152 and 214): when the loss is worth telling, why the system did not take it over, the on-call alerts about it (`ops_alert` kinds
// `child_loss_block` and `child_loss`), and the senders whose interrupted message was not sent again. Every write is one statement on its own.

type Queryable = Pick<Pool | PoolClient, "query">;
const alias = (name: string) => { if (!/^[a-z_]+$/.test(name)) throw new Error("alias must be a plain identifier"); return name; };

/** The on-call alert key of one Session a loss left blocked: the Session and the original message or Run the lost child cut off. */
export const childLossBlockKey = (sessionId: string, originalId: string) => `child-loss:${sessionId}:${originalId}`;
/** The on-call record of one lost child. */
export const childLossKey = (startId: string) => `child-loss-child:${startId}`;

/**
 * SQL, for an execution-loss row `a`: this loss is worth telling now, because the system will not (or did not in time) take it over.
 * The original is in flight or its gate is closed by it (view `active_execution_loss_attention`), at least 10 seconds old or with its
 * gate closed. A loss the system recovers from (`loss_reason` in `$recoverable`) is held back: while its original is still in flight, for
 * `$hold` ms after the loss (`$undatedHold` while the Turn is waiting to be settled without a completion time, which takes longer); and
 * while its gate is one the system opens itself (`child_loss_recoverable_gate`) and closed less than `$hold` ms ago. The `$` names are SQL
 * expressions of the caller: a text[] and two integers (milliseconds).
 */
export function executionLossNoticeSql(a: string, p: { recoverable: string; hold: string; undatedHold: string }): string {
  alias(a);
  return `(EXISTS (SELECT 1 FROM active_execution_loss_attention x WHERE x.project_id=${a}.project_id AND x.attention_id=${a}.attention_id)
    AND (${a}.created_at <= now() - interval '10 seconds' OR EXISTS (SELECT 1 FROM session_recovery_gate g
      WHERE g.project_id=${a}.project_id AND g.session_id=${a}.session_id AND g.phase='blocked' AND g.cause_id=${a}.event_id))
    AND NOT (COALESCE(${a}.loss_reason = ANY(${p.recoverable}),false) AND (
      EXISTS (SELECT 1 FROM session_message_processing p JOIN session_message m ON m.project_id=p.project_id AND m.message_id=p.message_id
        WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id AND p.state IN ('dispatching','running')
          AND ${a}.created_at > now() - (CASE WHEN m.blocked_reason LIKE '等待原生终态核对：%' THEN ${p.undatedHold}::int ELSE ${p.hold}::int END) * interval '1 millisecond')
      OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id AND r.state IN ('dispatching','running')
          AND ${a}.created_at > now() - ${p.hold}::int * interval '1 millisecond')))
    AND NOT EXISTS (SELECT 1 FROM child_loss_recoverable_gate c WHERE c.project_id=${a}.project_id AND c.attention_id=${a}.attention_id
      AND c.blocked_since > now() - ${p.hold}::int * interval '1 millisecond'))`;
}

/**
 * SQL text: why the system did not get this Session going again by itself, as a short code: `legacy` (recorded before it could),
 * `protocol_error`, `unknown` (the outcome is not known), `stopped` (someone stopped or interrupted that Turn), `claim` (a queue claim; its
 * controller decides a retry), `provider_hold`, `model_settings`, `repeat` (it already did so after a loss in the 30 minutes before),
 * `in_flight` (the original Turn is still not read back), `waited` (anything else: the runtime is not back, or the resume was refused).
 */
export function childLossWhySql(a: string): string {
  alias(a);
  return `(SELECT CASE
      WHEN ${a}.loss_reason IS NULL THEN 'legacy'
      WHEN ${a}.loss_reason='protocol_error' THEN 'protocol_error'
      WHEN EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id AND p.state='unknown')
        OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id AND r.state='unknown') THEN 'unknown'
      WHEN EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id AND p.interrupt_operation_id IS NOT NULL)
        OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id
          AND (r.interrupt_requested OR r.stop_requested_at IS NOT NULL)) THEN 'stopped'
      WHEN g.queue_id IS NOT NULL OR g.claim_id IS NOT NULL THEN 'claim'
      WHEN EXISTS (SELECT 1 FROM runtime_provider_hold h JOIN runtime_session s ON s.project_id=h.project_id AND s.runtime_provider=h.provider
        WHERE h.project_id=${a}.project_id AND s.session_id=${a}.session_id AND h.state='held') THEN 'provider_hold'
      WHEN EXISTS (SELECT 1 FROM session_execution_profile e WHERE e.project_id=${a}.project_id AND e.session_id=${a}.session_id
        AND e.activation_state<>'active') THEN 'model_settings'
      WHEN g.phase='blocked' AND g.cause_id=${a}.event_id AND EXISTS (SELECT 1 FROM session_recovery_decision d WHERE d.project_id=g.project_id
        AND d.session_id=g.session_id AND d.actor_id='system:runtime-recovery' AND d.created_at > g.blocked_since - interval '30 minutes') THEN 'repeat'
      WHEN EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id AND p.state IN ('dispatching','running'))
        OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id AND r.state IN ('dispatching','running')) THEN 'in_flight'
      ELSE 'waited' END
    FROM (SELECT 1) one LEFT JOIN session_recovery_gate g ON g.project_id=${a}.project_id AND g.session_id=${a}.session_id)`;
}

/**
 * SQL: the on-call has this loss of `a`: its `child_loss_block` alert is open, its opening message got through the outlet, and it belongs to
 * the current span: made from this very record, and not older than the gate this original closes now (a gate closed again later by the same
 * original is a new span that an old alert does not cover).
 */
export function childLossAlertDeliveredSql(a: string): string {
  alias(a);
  return `EXISTS (SELECT 1 FROM ops_alert ca WHERE ca.project_id=${a}.project_id AND ca.kind='child_loss_block' AND ca.state='open'
    AND ca.alert_key='child-loss:'||${a}.session_id::text||':'||${a}.event_id::text AND ca.open_delivered_at IS NOT NULL
    AND ca.details->>'attentionId'=${a}.attention_id::text
    AND NOT EXISTS (SELECT 1 FROM session_recovery_gate cg WHERE cg.project_id=${a}.project_id AND cg.session_id=${a}.session_id AND cg.phase='blocked'
      AND cg.cause_id=${a}.event_id AND cg.blocked_since > ca.opened_at))`;
}
/** SQL: the on-call alert of this loss of `a` was tried and has not got through (a failing outlet): the old channel is used meanwhile. */
export function childLossAlertFailingSql(a: string): string {
  alias(a);
  return `EXISTS (SELECT 1 FROM ops_alert ca WHERE ca.project_id=${a}.project_id AND ca.kind='child_loss_block'
    AND ca.alert_key='child-loss:'||${a}.session_id::text||':'||${a}.event_id::text AND ca.open_delivered_at IS NULL AND ca.open_attempts>0)`;
}

export interface ChildLossBlock {
  attentionId: string; sessionId: string; role: string | null; originalId: string; originalKind: "message" | "run" | null;
  lossReason: string | null; lostAt: string; why: string;
}
const roleSql = (s: string) => `(SELECT rr.proposal->>'title' FROM role_definition d JOIN role_revision rr ON rr.project_id=d.project_id AND rr.role_id=d.role_id
  AND rr.revision_id=d.current_revision_id WHERE d.project_id=${s}.project_id AND d.role_id::text=${s}.role_id::text)`;
const kindSql = (a: string) => `CASE WHEN EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id) THEN 'message'
  WHEN EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id) THEN 'run' END`;
const iso = (value: unknown) => new Date(value as string | Date).toISOString();

/** Team Sessions a loss left blocked and that are worth telling now (`executionLossNoticeSql`), from the last 7 days. */
export async function listChildLossBlocks(db: Queryable, projectId: string, recoverable: readonly string[], holdMs: number, undatedHoldMs: number): Promise<ChildLossBlock[]> {
  const rows = (await db.query(`SELECT a.attention_id,a.session_id,a.event_id,a.loss_reason,a.created_at,${roleSql("s")} AS role,${kindSql("a")} AS original_kind,
      ${childLossWhySql("a")} AS why
    FROM session_attention a JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id=a.session_id
    WHERE a.project_id=$1 AND a.cause='connection_unavailable' AND a.task_id IS NULL AND a.created_at > now() - interval '7 days'
      AND NOT EXISTS (SELECT 1 FROM session_stall_incident i WHERE i.project_id=a.project_id AND i.attention_id=a.attention_id)
      AND ${teamSessionSql("a.project_id", "a.session_id")}
      AND ${executionLossNoticeSql("a", { recoverable: "$2::text[]", hold: "$3", undatedHold: "$4" })}
    ORDER BY a.created_at,a.session_id LIMIT 100`, [projectId, recoverable, holdMs, undatedHoldMs])).rows;
  return rows.map(row => ({ attentionId: String(row.attention_id), sessionId: String(row.session_id), role: row.role ?? null, originalId: String(row.event_id),
    originalKind: row.original_kind ?? null, lossReason: row.loss_reason ?? null, lostAt: iso(row.created_at), why: String(row.why) }));
}

/** Opens the on-call alert of one Session a loss left blocked; an alert with the key already there is left as it is. */
export async function openChildLossBlockAlert(db: Queryable, value: { projectId: string; block: ChildLossBlock; openedAt: string }): Promise<void> {
  const { block } = value;
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,'child_loss_block',$3,'open',$4,$5::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, childLossBlockKey(block.sessionId, block.originalId), block.sessionId, value.openedAt, JSON.stringify(block)]);
}

/** Resolves an open `child_loss_block` alert and replaces its details with how the block ended. */
export async function resolveChildLossBlockAlert(db: Queryable, value: { projectId: string; alertKey: string; resolvedAt: string; details: unknown }): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,details=$4::jsonb,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND kind='child_loss_block' AND state='open'",
    [value.projectId, value.alertKey, value.resolvedAt, JSON.stringify(value.details)]);
}

/**
 * Open `child_loss_block` alerts whose Session no longer waits on that original (its gate was resumed or the original settled and the gate is
 * not closed by it), or whose Session is closed; with the recovery decision on the original, when one is recorded.
 */
export async function endedChildLossBlockAlerts(db: Queryable, projectId: string): Promise<Array<{ alertKey: string; details: Record<string, unknown>;
  actorId: string | null; reason: string | null; closed: boolean }>> {
  const rows = (await db.query(`SELECT a.alert_key,a.details,s.state AS session_state,d.actor_id,d.reason
    FROM ops_alert a
    LEFT JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id::text=a.subject
    LEFT JOIN LATERAL (SELECT d.actor_id,d.reason FROM session_recovery_decision d WHERE d.project_id=a.project_id AND d.session_id::text=a.subject
        AND d.cause_id::text=a.details->>'originalId' ORDER BY d.created_at DESC LIMIT 1) d ON true
    WHERE a.project_id=$1 AND a.kind='child_loss_block' AND a.state='open'
      AND (s.session_id IS NULL OR s.state='closed' OR NOT EXISTS (SELECT 1 FROM active_execution_loss_attention x
        WHERE x.project_id=a.project_id AND x.attention_id::text=a.details->>'attentionId'))`, [projectId])).rows;
  return rows.map(row => ({ alertKey: String(row.alert_key), details: row.details ?? {}, actorId: row.actor_id ?? null, reason: row.reason ?? null,
    closed: row.session_state === "closed" || row.session_state == null }));
}

export interface ChildLossRecord {
  startId: string; lossReason: string | null; lostAt: string;
  turns: Array<{ sessionId: string; role: string | null; kind: "message" | "run" | null; originalId: string; sender: string | null; state: string | null;
    gateBlocked: boolean; resumedBySystem: boolean }>;
  turnTotal: number;
}

/**
 * Lost children not on record yet whose Turns are settled, or whose loss is `holdMs` old: each with every team Turn it cut off, what became of
 * it, and whether the system got its Session going again. Only losses recorded since migration 214 carry the child they came from.
 */
export async function listUnrecordedChildLosses(db: Queryable, projectId: string, holdMs: number): Promise<ChildLossRecord[]> {
  const rows = (await db.query(`SELECT a.loss_start_id,a.loss_reason,a.created_at,a.session_id,a.event_id,${roleSql("s")} AS role,${kindSql("a")} AS original_kind,
      m.sender_actor_id,COALESCE(p.state,r.state) AS original_state,
      EXISTS (SELECT 1 FROM session_recovery_gate g WHERE g.project_id=a.project_id AND g.session_id=a.session_id AND g.phase='blocked' AND g.cause_id=a.event_id) AS gate_blocked,
      EXISTS (SELECT 1 FROM session_recovery_decision d WHERE d.project_id=a.project_id AND d.session_id=a.session_id AND d.cause_id=a.event_id
        AND d.actor_id='system:runtime-recovery') AS resumed
    FROM session_attention a JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id=a.session_id
    LEFT JOIN session_message_processing p ON p.project_id=a.project_id AND p.message_id=a.event_id
    LEFT JOIN session_message m ON m.project_id=a.project_id AND m.message_id=a.event_id
    LEFT JOIN runtime_run r ON r.project_id=a.project_id AND r.run_id=a.event_id
    WHERE a.project_id=$1 AND a.cause='connection_unavailable' AND a.task_id IS NULL AND a.loss_start_id IS NOT NULL
      AND a.created_at > now() - interval '7 days' AND ${teamSessionSql("a.project_id", "a.session_id")}
      AND NOT EXISTS (SELECT 1 FROM ops_alert o WHERE o.project_id=a.project_id AND o.alert_key='child-loss-child:'||a.loss_start_id::text)
      AND a.loss_start_id IN (SELECT q.loss_start_id FROM (SELECT b.loss_start_id,b.created_at,
            NOT EXISTS (SELECT 1 FROM session_message_processing bp WHERE bp.project_id=b.project_id AND bp.message_id=b.event_id AND bp.state IN ('dispatching','running'))
            AND NOT EXISTS (SELECT 1 FROM runtime_run br WHERE br.project_id=b.project_id AND br.run_id=b.event_id AND br.state IN ('dispatching','running')) AS settled
          FROM session_attention b WHERE b.project_id=$1 AND b.loss_start_id IS NOT NULL) q
        GROUP BY q.loss_start_id HAVING min(q.created_at) <= now() - $2::int * interval '1 millisecond' OR bool_and(q.settled))
    ORDER BY a.created_at,a.loss_start_id,a.session_id LIMIT 200`, [projectId, holdMs])).rows;
  const byChild = new Map<string, ChildLossRecord>();
  for (const row of rows) {
    const startId = String(row.loss_start_id);
    const record: ChildLossRecord = byChild.get(startId) ?? { startId, lossReason: row.loss_reason ?? null, lostAt: iso(row.created_at), turns: [], turnTotal: 0 };
    record.turnTotal++;
    if (record.turns.length < 20) record.turns.push({ sessionId: String(row.session_id), role: row.role ?? null, kind: row.original_kind ?? null,
      originalId: String(row.event_id), sender: row.sender_actor_id ?? null, state: row.original_state ?? null, gateBlocked: row.gate_blocked === true,
      resumedBySystem: row.resumed === true });
    byChild.set(startId, record);
  }
  return [...byChild.values()];
}

/** Writes the record of one lost child: an alert that is over as soon as it exists, so only its opening message is ever sent. */
export async function recordChildLoss(db: Queryable, value: { projectId: string; record: ChildLossRecord; at: string }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,resolved_at,details) VALUES($1,$2,'child_loss',$3,'resolved',$4,$4,$5::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, childLossKey(value.record.startId), value.record.startId, value.at, JSON.stringify(value.record)]);
}

export interface ChildLossSenderNotice { messageId: string; sessionId: string; senderSessionId: string; noticeMessageId: string; noticeOperationId: string; lostAt: string }

/**
 * Interrupted messages whose Session the system got going again after a loss, whose sender is an agent Session of the team, and whose sender
 * has not been told yet. The notice's message and operation ids are derived from the interrupted message, so a notice is posted once however
 * often this is read. A sender that is no Session (a person, a script) is never told this way.
 */
/** SQL: a fixed UUID (version 8, RFC variant, as command schemas require) derived from `kind` and the text `expr`. */
const derivedUuidSql = (kind: string, expr: string) => {
  if (!/^[a-z-]+$/.test(kind)) throw new Error("kind must be plain");
  const h = `md5('${kind}:'||${expr})`;
  return `(substr(${h},1,8)||'-'||substr(${h},9,4)||'-8'||substr(${h},14,3)||'-8'||substr(${h},18,3)||'-'||substr(${h},21,12))::uuid`;
};

export async function listChildLossSenderNotices(db: Queryable, projectId: string): Promise<ChildLossSenderNotice[]> {
  const rows = (await db.query(`SELECT m.message_id,m.session_id,sender.session_id AS sender_session_id,a.created_at,
      ${derivedUuidSql("child-loss-sender-message", "m.message_id::text")} AS notice_message_id,${derivedUuidSql("child-loss-sender-operation", "m.message_id::text")} AS notice_operation_id
    FROM session_recovery_decision d
    JOIN session_message m ON m.project_id=d.project_id AND m.message_id=d.cause_id AND m.state='failed'
    JOIN session_attention a ON a.project_id=d.project_id AND a.event_id=d.cause_id AND a.cause='connection_unavailable'
    JOIN LATERAL (SELECT x.project_id,x.session_id FROM runtime_session x WHERE x.project_id=m.project_id AND x.actor_id=m.sender_actor_id AND x.state='ready'
        AND x.session_id<>m.session_id) sender ON true
    WHERE d.project_id=$1 AND d.actor_id='system:runtime-recovery' AND d.created_at > now() - interval '7 days'
      AND ${teamSessionSql("sender.project_id", "sender.session_id")}
      AND (SELECT count(*) FROM runtime_session y WHERE y.project_id=m.project_id AND y.actor_id=m.sender_actor_id AND y.state='ready') = 1
      AND NOT EXISTS (SELECT 1 FROM session_message n WHERE n.project_id=d.project_id AND n.message_id=${derivedUuidSql("child-loss-sender-message", "m.message_id::text")})
    ORDER BY d.created_at LIMIT 20`, [projectId])).rows;
  return rows.map(row => ({ messageId: String(row.message_id), sessionId: String(row.session_id), senderSessionId: String(row.sender_session_id),
    noticeMessageId: String(row.notice_message_id), noticeOperationId: String(row.notice_operation_id), lostAt: iso(row.created_at) }));
}
