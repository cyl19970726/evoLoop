import type { Pool, PoolClient } from "pg";
import { onCallAloneSql } from "./ops-alerts.js";
import { teamSessionSql } from "./own-sessions.js";

// What happens after a lost Codex child, read from the execution-loss record (`session_attention`, cause `connection_unavailable`, migrations
// 152 and 214): when the loss is worth telling, why the system did not take it over, the on-call alerts about it (`ops_alert` kinds
// `child_loss_block` and `child_loss`), and the senders whose interrupted message was not sent again. Every write is one statement on its own.

type Queryable = Pick<Pool | PoolClient, "query">;
/** A loss whose original is still in flight is worth telling only once it is this old (unless its gate already closed); tests shorten it. */
export const CHILD_LOSS_MIN_AGE_MS = 10_000;
const alias = (name: string) => { if (!/^[a-z_]+$/.test(name)) throw new Error("alias must be a plain identifier"); return name; };

/**
 * The on-call alert key of one Session a loss left blocked, for one span: the Session, the original message or Run the lost child cut off,
 * and the span: the moment (ms) the original closed the gate, or `in-flight` while the original is still being read back. A gate the same
 * original closes again later is a new span with its own key and its own alert, as `session_quota_block` keys its spans (migration 211).
 */
export const childLossBlockKey = (sessionId: string, originalId: string, span: string) => `child-loss:${sessionId}:${originalId}:${span}`;

/** SQL text: the current span of the loss record `a` (see childLossBlockKey). */
export function childLossSpanSql(a: string): string {
  alias(a);
  return `COALESCE((SELECT (extract(epoch from date_trunc('milliseconds',sg.blocked_since))*1000)::bigint::text FROM session_recovery_gate sg
    WHERE sg.project_id=${a}.project_id AND sg.session_id=${a}.session_id AND sg.phase='blocked' AND sg.cause_id=${a}.event_id),'in-flight')`;
}
/** SQL text: the alert key of the current span of the loss record `a`. */
export function childLossKeySql(a: string): string {
  alias(a);
  return `('child-loss:'||${a}.session_id::text||':'||${a}.event_id::text||':'||${childLossSpanSql(a)})`;
}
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
export function executionLossNoticeSql(a: string, p: { recoverable: string; hold: string; undatedHold: string; minAge: string }): string {
  alias(a);
  return `(EXISTS (SELECT 1 FROM active_execution_loss_attention x WHERE x.project_id=${a}.project_id AND x.attention_id=${a}.attention_id)
    AND (${a}.created_at <= now() - ${p.minAge}::int * interval '1 millisecond' OR EXISTS (SELECT 1 FROM session_recovery_gate g
      WHERE g.project_id=${a}.project_id AND g.session_id=${a}.session_id AND g.phase='blocked' AND g.cause_id=${a}.event_id))
    AND NOT (COALESCE(${a}.loss_reason = ANY(${p.recoverable}),false) AND (
      EXISTS (SELECT 1 FROM session_message_processing p JOIN session_message m ON m.project_id=p.project_id AND m.message_id=p.message_id
        WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id AND p.state IN ('dispatching','running') AND p.started_at <= ${a}.created_at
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
      WHEN EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id AND p.state='unknown' AND p.started_at <= ${a}.created_at)
        OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id AND r.state='unknown') THEN 'unknown'
      WHEN EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id AND p.interrupt_operation_id IS NOT NULL AND p.started_at <= ${a}.created_at)
        OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id
          AND (r.interrupt_requested OR r.stop_requested_at IS NOT NULL)) THEN 'stopped'
      WHEN g.queue_id IS NOT NULL OR g.claim_id IS NOT NULL THEN 'claim'
      WHEN EXISTS (SELECT 1 FROM runtime_provider_hold h JOIN runtime_session s ON s.project_id=h.project_id AND s.runtime_provider=h.provider
        WHERE h.project_id=${a}.project_id AND s.session_id=${a}.session_id AND h.state='held') THEN 'provider_hold'
      WHEN EXISTS (SELECT 1 FROM session_execution_profile e WHERE e.project_id=${a}.project_id AND e.session_id=${a}.session_id
        AND e.activation_state<>'active') THEN 'model_settings'
      WHEN g.phase='blocked' AND g.cause_id=${a}.event_id AND EXISTS (SELECT 1 FROM session_recovery_decision d WHERE d.project_id=g.project_id
        AND d.session_id=g.session_id AND d.actor_id='system:runtime-recovery' AND d.created_at > g.blocked_since - interval '30 minutes') THEN 'repeat'
      WHEN EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id AND p.state IN ('dispatching','running') AND p.started_at <= ${a}.created_at)
        OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id AND r.state IN ('dispatching','running')) THEN 'in_flight'
      ELSE 'waited' END
    FROM (SELECT 1) one LEFT JOIN session_recovery_gate g ON g.project_id=${a}.project_id AND g.session_id=${a}.session_id)`;
}

/** SQL: the current span of this loss of `a` is the on-call's alone (onCallAloneSql): its `child_loss_block` alert is open. */
export function childLossOnCallSql(a: string): string {
  alias(a);
  return `EXISTS (SELECT 1 FROM ops_alert ca WHERE ca.project_id=${a}.project_id AND ca.kind='child_loss_block' AND ca.state='open'
    AND ca.alert_key=${childLossKeySql(a)} AND ${onCallAloneSql("ca", "now()")})`;
}
/** SQL: the on-call alert of the current span was tried and has not got through (a failing outlet): the old channel is used meanwhile. */
export function childLossAlertFailingSql(a: string): string {
  alias(a);
  return `EXISTS (SELECT 1 FROM ops_alert ca WHERE ca.project_id=${a}.project_id AND ca.kind='child_loss_block'
    AND ca.alert_key=${childLossKeySql(a)} AND ca.open_delivered_at IS NULL AND ca.open_attempts>0)`;
}

/**
 * SQL: when the notice of the loss record `a` became due by executionLossNoticeSql: when its original closed the gate (plus `$hold` when it
 * is a gate the system opens itself), or, still in flight, the loss plus its wait (10 seconds for a loss the system does not recover from).
 */
export function childLossDueAtSql(a: string, p: { recoverable: string; hold: string; undatedHold: string; minAge: string }): string {
  alias(a);
  return `(SELECT CASE WHEN dg.blocked_since IS NOT NULL THEN dg.blocked_since + CASE WHEN EXISTS (SELECT 1 FROM child_loss_recoverable_gate dc
        WHERE dc.project_id=${a}.project_id AND dc.attention_id=${a}.attention_id) THEN ${p.hold}::int ELSE 0 END * interval '1 millisecond'
      WHEN COALESCE(${a}.loss_reason = ANY(${p.recoverable}),false) THEN ${a}.created_at + CASE WHEN EXISTS (SELECT 1 FROM session_message dm
        WHERE dm.project_id=${a}.project_id AND dm.message_id=${a}.event_id AND dm.blocked_reason LIKE '等待原生终态核对：%') THEN ${p.undatedHold}::int ELSE ${p.hold}::int END
        * interval '1 millisecond'
      ELSE ${a}.created_at + ${p.minAge}::int * interval '1 millisecond' END
    FROM (SELECT 1) one LEFT JOIN session_recovery_gate dg ON dg.project_id=${a}.project_id AND dg.session_id=${a}.session_id AND dg.phase='blocked'
      AND dg.cause_id=${a}.event_id)`;
}

/**
 * SQL: the requirements Session or the Leader may be told of the loss record `a`, given that the notice is due: not while the
 * current span is the on-call's alone; otherwise when no outlet is configured (`$first` = 0), when the on-call alert is failing, or once the on-call
 * has had `$first` ms from the current span's alert. With an outlet and no alert yet the old channel waits for the alert; only if none has
 * opened by `$hold` + `$first` ms after the notice became due (the alert pump is not running, or does not watch this project) is it used.
 */
export function childLossMayTellSql(a: string, p: { recoverable: string; hold: string; undatedHold: string; first: string; minAge: string }): string {
  alias(a);
  return `(NOT ${childLossOnCallSql(a)} AND (${p.first}::int = 0 OR ${childLossAlertFailingSql(a)}
    OR COALESCE((SELECT ca.opened_at FROM ops_alert ca WHERE ca.project_id=${a}.project_id AND ca.kind='child_loss_block' AND ca.alert_key=${childLossKeySql(a)})
        + ${p.first}::int * interval '1 millisecond',
      ${childLossDueAtSql(a, p)} + (${p.hold}::int + ${p.first}::int) * interval '1 millisecond') <= now()))`;
}

/**
 * SQL: of the loss record `a`, whose current span the on-call had for its half hour, the notice of the stuck Session tells, and the loss notice
 * does not tell it a second time. With the gate closed by the original that is the current stall incident, whatever message it was opened for:
 * each span has one of its own, while a loss is told only once. With the original still in flight a stall behind it counts as work under way,
 * so only one that was told since the loss stands for it. One told before the gate closed was about something else.
 */
export function childLossStallTellsSql(a: string): string {
  alias(a);
  return `EXISTS (SELECT 1 FROM ops_alert ca JOIN session_stall_incident i ON i.project_id=ca.project_id AND i.session_id=${a}.session_id
      LEFT JOIN session_recovery_gate ig ON ig.project_id=i.project_id AND ig.session_id=i.session_id AND ig.phase='blocked' AND ig.cause_id=${a}.event_id
      LEFT JOIN LATERAL (SELECT min(d.updated_at) AS at FROM session_attention_delivery d
        WHERE d.project_id=i.project_id AND d.attention_id=i.attention_id AND d.state='posted') told ON true
    WHERE ca.project_id=${a}.project_id AND ca.kind='child_loss_block' AND ca.alert_key=${childLossKeySql(a)} AND ca.open_delivered_at IS NOT NULL
      AND i.resolved_at IS NULL AND session_stall_is_current(i)
      AND CASE WHEN told.at IS NULL THEN ig.session_id IS NOT NULL ELSE told.at >= COALESCE(ig.blocked_since,${a}.created_at) END)`;
}

/**
 * SQL, for the stall incident `$attention` and the recipient about to be told of it: that recipient was already told of the loss that holds this
 * Session now, and nobody has released the Session since. Together with the same original (session_attention_has_paired_delivery)
 * this keeps one lost child to one notice.
 */
export const childLossToldSql = (p: { project: string; attention: string; session: string; actor: string }) =>
  `EXISTS (SELECT 1 FROM session_stall_incident i JOIN active_execution_loss_attention x ON x.project_id=i.project_id AND x.session_id=i.session_id
      JOIN session_attention_delivery told ON told.project_id=x.project_id AND told.attention_id=x.attention_id AND told.state='posted'
        AND (told.recipient_actor_id=${p.actor} OR told.recipient_actor_id IS NULL AND told.recipient_session_id=${p.session})
    WHERE i.project_id=${p.project} AND i.attention_id=${p.attention} AND NOT EXISTS (SELECT 1 FROM session_recovery_decision r
      WHERE r.project_id=x.project_id AND r.session_id=x.session_id AND r.created_at>told.updated_at))`;

export interface ChildLossBlock {
  key: string; span: string; attentionId: string; sessionId: string; role: string | null; originalId: string; originalKind: "message" | "run" | null;
  lossReason: string | null; lostAt: string; why: string;
}
const roleSql = (s: string) => `(SELECT rr.proposal->>'title' FROM role_definition d JOIN role_revision rr ON rr.project_id=d.project_id AND rr.role_id=d.role_id
  AND rr.revision_id=d.current_revision_id WHERE d.project_id=${s}.project_id AND d.role_id::text=${s}.role_id::text)`;
const kindSql = (a: string) => `CASE WHEN EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=${a}.project_id AND p.message_id=${a}.event_id) THEN 'message'
  WHEN EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=${a}.project_id AND r.run_id=${a}.event_id) THEN 'run' END`;
const iso = (value: unknown) => new Date(value as string | Date).toISOString();

/** Team Sessions a loss left blocked and that are worth telling now (`executionLossNoticeSql`), from the last 7 days. */
export async function listChildLossBlocks(db: Queryable, projectId: string, recoverable: readonly string[], holdMs: number, undatedHoldMs: number,
  minAgeMs = CHILD_LOSS_MIN_AGE_MS): Promise<ChildLossBlock[]> {
  const rows = (await db.query(`SELECT a.attention_id,a.session_id,a.event_id,a.loss_reason,a.created_at,${roleSql("s")} AS role,${kindSql("a")} AS original_kind,
      ${childLossWhySql("a")} AS why,${childLossSpanSql("a")} AS span
    FROM session_attention a JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id=a.session_id
    WHERE a.project_id=$1 AND a.cause='connection_unavailable' AND a.task_id IS NULL AND a.created_at > now() - interval '7 days'
      AND NOT EXISTS (SELECT 1 FROM session_stall_incident i WHERE i.project_id=a.project_id AND i.attention_id=a.attention_id)
      AND ${teamSessionSql("a.project_id", "a.session_id")}
      AND ${executionLossNoticeSql("a", { recoverable: "$2::text[]", hold: "$3", undatedHold: "$4", minAge: "$5" })}
    ORDER BY a.created_at,a.session_id LIMIT 100`, [projectId, recoverable, holdMs, undatedHoldMs, minAgeMs])).rows;
  return rows.map(row => ({ key: childLossBlockKey(String(row.session_id), String(row.event_id), String(row.span)), span: String(row.span),
    attentionId: String(row.attention_id), sessionId: String(row.session_id), role: row.role ?? null, originalId: String(row.event_id),
    originalKind: row.original_kind ?? null, lossReason: row.loss_reason ?? null, lostAt: iso(row.created_at), why: String(row.why) }));
}

/** Opens the on-call alert of one span of a Session a loss left blocked; an alert with the key already there is left as it is. */
export async function openChildLossBlockAlert(db: Queryable, value: { projectId: string; block: ChildLossBlock; openedAt: string }): Promise<void> {
  const { block } = value;
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,'child_loss_block',$3,'open',$4,$5::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, block.key, block.sessionId, value.openedAt, JSON.stringify(block)]);
}

/** Resolves an open `child_loss_block` alert and replaces its details with how the block ended. */
export async function resolveChildLossBlockAlert(db: Queryable, value: { projectId: string; alertKey: string; resolvedAt: string; details: unknown }): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,details=$4::jsonb,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND kind='child_loss_block' AND state='open'",
    [value.projectId, value.alertKey, value.resolvedAt, JSON.stringify(value.details)]);
}

/**
 * Open `child_loss_block` alerts whose span is over, with how it ended (`endedBy`): `closed` (the Session was closed), `reclosed` (the same
 * original closes the gate now in a new span, which has its own alert), `other_cause` (the gate is now closed by something else), `released`
 * (the gate no longer waits on that original); with the recovery decision on the original, when one is recorded.
 */
export async function endedChildLossBlockAlerts(db: Queryable, projectId: string): Promise<Array<{ alertKey: string; details: Record<string, unknown>;
  actorId: string | null; reason: string | null; endedBy: "closed" | "reclosed" | "other_cause" | "released"; gateClosedAt: string | null }>> {
  const rows = (await db.query(`SELECT o.alert_key,o.details,s.state AS session_state,d.actor_id,d.reason,CASE WHEN g.phase='blocked' THEN g.blocked_since END AS gate_closed_at,
      (g.phase='blocked' AND g.cause_id::text=o.details->>'originalId' AND NOT EXISTS (SELECT 1 FROM session_message_processing n
        WHERE n.project_id=o.project_id AND n.message_id::text=o.details->>'originalId' AND n.started_at > a.created_at)) AS reclosed,
      -- Closed by something else, or by a later attempt of the same message (sent again after a service without room), which is not this loss.
      (g.phase='blocked' AND (g.cause_id::text IS DISTINCT FROM o.details->>'originalId' OR EXISTS (SELECT 1 FROM session_message_processing n
        WHERE n.project_id=o.project_id AND n.message_id::text=o.details->>'originalId' AND n.started_at > a.created_at))) AS other_cause
    FROM ops_alert o
    LEFT JOIN runtime_session s ON s.project_id=o.project_id AND s.session_id::text=o.subject
    LEFT JOIN session_recovery_gate g ON g.project_id=o.project_id AND g.session_id::text=o.subject
    LEFT JOIN session_attention a ON a.project_id=o.project_id AND a.attention_id::text=o.details->>'attentionId'
    LEFT JOIN LATERAL (SELECT d.actor_id,d.reason FROM session_recovery_decision d WHERE d.project_id=o.project_id AND d.session_id::text=o.subject
        AND d.cause_id::text=o.details->>'originalId' ORDER BY d.created_at DESC LIMIT 1) d ON true
    WHERE o.project_id=$1 AND o.kind='child_loss_block' AND o.state='open'
      AND (s.session_id IS NULL OR s.state='closed' OR a.attention_id IS NULL
        OR NOT EXISTS (SELECT 1 FROM active_execution_loss_attention x WHERE x.project_id=a.project_id AND x.attention_id=a.attention_id)
        OR o.alert_key IS DISTINCT FROM ${childLossKeySql("a")})`, [projectId])).rows;
  return rows.map(row => {
    const closed = row.session_state === "closed" || row.session_state == null;
    const endedBy = closed ? "closed" as const : row.reclosed ? "reclosed" as const : row.other_cause ? "other_cause" as const : "released" as const;
    return { alertKey: String(row.alert_key), details: row.details ?? {}, actorId: endedBy === "released" ? row.actor_id ?? null : null,
      reason: endedBy === "released" ? row.reason ?? null : null, endedBy, gateClosedAt: row.gate_closed_at ? iso(row.gate_closed_at) : null };
  });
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
    LEFT JOIN session_message_processing p ON p.project_id=a.project_id AND p.message_id=a.event_id AND p.started_at <= a.created_at
    LEFT JOIN session_message m ON m.project_id=a.project_id AND m.message_id=a.event_id
    LEFT JOIN runtime_run r ON r.project_id=a.project_id AND r.run_id=a.event_id
    WHERE a.project_id=$1 AND a.cause='connection_unavailable' AND a.task_id IS NULL AND a.loss_start_id IS NOT NULL
      AND a.created_at > now() - interval '7 days' AND ${teamSessionSql("a.project_id", "a.session_id")}
      AND NOT EXISTS (SELECT 1 FROM ops_alert o WHERE o.project_id=a.project_id AND o.alert_key='child-loss-child:'||a.loss_start_id::text)
      AND a.loss_start_id IN (SELECT q.loss_start_id FROM (SELECT b.loss_start_id,b.created_at,
            NOT EXISTS (SELECT 1 FROM session_message_processing bp WHERE bp.project_id=b.project_id AND bp.message_id=b.event_id AND bp.state IN ('dispatching','running') AND bp.started_at <= b.created_at)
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

/** SQL: a fixed UUID (version 8, RFC variant, as command schemas require) derived from `kind` and the text `expr`. */
export const derivedUuidSql = (kind: string, expr: string) => {
  if (!/^[a-z-]+$/.test(kind)) throw new Error("kind must be plain");
  const h = `md5('${kind}:'||${expr})`;
  return `(substr(${h},1,8)||'-'||substr(${h},9,4)||'-8'||substr(${h},14,3)||'-8'||substr(${h},18,3)||'-'||substr(${h},21,12))::uuid`;
};

/**
 * SQL, joined to a message `m`: `sender`, the ready agent Session of the team it was sent from. That is the one the message was recorded as
 * sent from (`session_message_sender`, migration 204; through an agent seat, its seat message), never a Session that merely belongs to the
 * same actor: whoever reserved a Session is its actor, and that may be a person who sent the message as themselves. A message with no such
 * record (a person, a script) has no row, so it is never answered.
 */
export const MESSAGE_SENDER_SESSION_SQL = `JOIN LATERAL (SELECT x.project_id,x.session_id FROM session_message_sender ms
        JOIN runtime_session x ON x.project_id=ms.project_id AND x.session_id=ms.sender_session_id AND x.state='ready'
        WHERE ms.project_id=m.project_id AND x.session_id<>m.session_id AND (ms.message_id=m.message_id
          OR ms.message_id IN (SELECT sm.message_id FROM agent_seat_message sm WHERE sm.project_id=m.project_id AND sm.session_message_id=m.message_id))
        LIMIT 1) sender ON ${teamSessionSql("sender.project_id", "sender.session_id")}`;

/**
 * Interrupted messages whose Session the system got going again after a loss, whose sending Session has not been told yet. The notice's ids
 * are derived from the interrupted message, so it is posted once however often this is read. `skip`: messages given up on or waiting a retry.
 */
export async function listChildLossSenderNotices(db: Queryable, projectId: string, skip: readonly string[] = []): Promise<ChildLossSenderNotice[]> {
  const rows = (await db.query(`SELECT m.message_id,m.session_id,sender.session_id AS sender_session_id,a.created_at,
      ${derivedUuidSql("child-loss-sender-message", "m.message_id::text")} AS notice_message_id,${derivedUuidSql("child-loss-sender-operation", "m.message_id::text")} AS notice_operation_id
    FROM session_recovery_decision d
    JOIN session_message m ON m.project_id=d.project_id AND m.message_id=d.cause_id AND m.state='failed'
    JOIN session_attention a ON a.project_id=d.project_id AND a.event_id=d.cause_id AND a.cause='connection_unavailable'
    ${MESSAGE_SENDER_SESSION_SQL}
    WHERE d.project_id=$1 AND d.actor_id='system:runtime-recovery' AND d.created_at > now() - interval '7 days'
      AND NOT (m.message_id = ANY($2::uuid[]))
      AND NOT EXISTS (SELECT 1 FROM session_message n WHERE n.project_id=d.project_id AND n.message_id=${derivedUuidSql("child-loss-sender-message", "m.message_id::text")})
    ORDER BY d.created_at LIMIT 20`, [projectId, skip])).rows;
  return rows.map(row => ({ messageId: String(row.message_id), sessionId: String(row.session_id), senderSessionId: String(row.sender_session_id),
    noticeMessageId: String(row.notice_message_id), noticeOperationId: String(row.notice_operation_id), lostAt: iso(row.created_at) }));
}
