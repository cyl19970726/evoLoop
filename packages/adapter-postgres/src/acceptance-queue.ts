import type { Pool, PoolClient } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import type { AcceptanceArrangeInput, AcceptanceQueueChange, DeliveryAcceptanceTiming } from "@evoloop/contracts/acceptance-relay";

export interface AcceptanceRoute { projectId: string; recipient: string; sessionId: string; sender: string }
export interface AcceptanceJob extends AcceptanceRoute {
  taskId: string; taskRevisionId: string; taskVersion: number; deliveryId: string; target: string | null;
  operationId: string; relayId: string; messageId: string; messageOperationId: string;
  acceptance: string; artifactRef: string; publicationRef: string | null;
}

async function transaction<T>(pool: Pool, work: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await work(c);
    await c.query("COMMIT");
    return result;
  } catch (error) { await c.query("ROLLBACK"); throw error; }
  finally { c.release(); }
}

// Manual scopes keep their explicit keys. The automatic job describes the declared
// scope, so compare its content even when the manual arrangement used another key.
export async function hasCurrentAcceptanceScope(c: PoolClient, input: Pick<AcceptanceArrangeInput,
  "projectId"|"deliveryId"|"stage"|"scopeKey"|"scopeDescription"|"recipientActorId"|"sessionId"|"relayId">) {
  const found = await c.query(`SELECT 1 FROM task_acceptance_relay
        WHERE project_id=$1 AND delivery_id=$2 AND stage=$3 AND (scope_key=$4 OR
          (scope_description=$5 AND recipient_actor_id=$6 AND session_id IS NOT DISTINCT FROM $7
           AND EXISTS (SELECT 1 FROM delivery_acceptance_queue q WHERE q.project_id=$1 AND q.delivery_id=$2
             AND q.relay_id IN ($8,task_acceptance_relay.relay_id))))
          AND state NOT IN ('superseded','released') LIMIT 1`,[input.projectId,input.deliveryId,input.stage,input.scopeKey,
    input.scopeDescription,input.recipientActorId,input.sessionId,input.relayId]);
  return !!found.rowCount;
}

// All callers hold the project write lock. The stable IDs also fence a writer that
// acquired an old reservation but has not reached the database yet.
async function reservationOutcome(c: PoolClient, projectId: string, deliveryId: string) {
  const {rows} = await c.query(`SELECT CASE
    WHEN EXISTS (SELECT 1 FROM automatic_acceptance_message_source s WHERE s.project_id=q.project_id
      AND s.delivery_id=q.delivery_id AND s.confirmed) THEN 'committed'
    WHEN EXISTS (SELECT 1 FROM task_acceptance_relay a WHERE a.project_id=q.project_id AND a.relay_id=q.relay_id
      AND a.operation_id=q.operation_id AND a.delivery_id=q.delivery_id AND a.message_operation_id=q.message_operation_id
      AND a.session_id=q.session_id AND a.sender_actor_id=q.sender AND a.recipient_actor_id=q.recipient)
      AND NOT EXISTS (SELECT 1 FROM operation_journal j WHERE j.project_id=q.project_id AND j.operation_id=q.message_operation_id)
      AND NOT EXISTS (SELECT 1 FROM session_message m WHERE m.project_id=q.project_id
        AND (m.message_id=q.message_id OR m.operation_id=q.message_operation_id)) THEN 'committed'
    WHEN EXISTS (SELECT 1 FROM operation_journal j WHERE j.project_id=q.project_id AND j.operation_id=q.message_operation_id
      AND (j.actor_id<>q.sender OR j.command_type<>'session.message.post' OR j.result->>'status' IS DISTINCT FROM 'rejected'))
      OR EXISTS (SELECT 1 FROM session_message m WHERE m.project_id=q.project_id AND
        (m.message_id=q.message_id OR m.operation_id=q.message_operation_id))
      OR EXISTS (SELECT 1 FROM task_acceptance_relay a WHERE a.project_id=q.project_id AND
        (a.relay_id=q.relay_id OR a.operation_id=q.operation_id)) THEN 'unknown'
    ELSE 'unwritten' END AS outcome FROM delivery_acceptance_queue q WHERE project_id=$1 AND delivery_id=$2`,
    [projectId,deliveryId]);
  return rows[0].outcome as 'committed'|'unknown'|'unwritten';
}

// Reserve one recipient's next item. The durable IDs belong to the delivery and survive coordinator restarts.
export async function nextAcceptance(pool: Pool, route: AcceptanceRoute): Promise<AcceptanceJob | null> {
  return transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [route.projectId]);
    const { rows } = await c.query(`SELECT q.*,t.version AS current_version,d.task_revision_id,r.acceptance,d.artifact_ref,
      CASE WHEN (f.publication->>'publishedAt')::timestamptz >= d.created_at THEN f.publication->>'publicationRef' END AS publication_ref,
      source.obsolete,source.ready,
      (COALESCE(d.submitted_by_actor_id,d.actor_id)=q.recipient OR author.session_id=$3) AS same_author
      FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,task_id,delivery_id)
      JOIN task t USING(project_id,task_id) JOIN task_revision r ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id
      LEFT JOIN runtime_run author ON author.project_id=d.project_id AND author.run_id=d.run_id
      LEFT JOIN task_attention_follow_up f ON f.project_id=d.project_id AND f.task_id=d.task_id AND f.task_revision_id=d.task_revision_id
      JOIN automatic_acceptance_source source ON source.project_id=q.project_id AND source.delivery_id=q.delivery_id
      WHERE q.project_id=$1 AND q.recipient=$2 AND q.state IN ('waiting','reserved')
        AND (source.obsolete OR q.state='reserved' OR ((q.retry_after IS NULL OR q.retry_after<=now()) AND source.ready))
      ORDER BY (q.state='reserved') DESC,q.position,q.delivery_id LIMIT 1 FOR UPDATE OF q`,
      [route.projectId, route.recipient, route.sessionId]);
    const item = rows[0];
    if (!item) return null;
    if (item.state === "reserved") {
      const outcome = await reservationOutcome(c,route.projectId,item.delivery_id);
      if (outcome === "committed") {
        await c.query("UPDATE delivery_acceptance_queue SET state='sent',version=version+1,last_reason=NULL WHERE project_id=$1 AND delivery_id=$2",
          [route.projectId,item.delivery_id]);
        return null;
      }
      if (outcome === "unknown") {
        await c.query("UPDATE delivery_acceptance_queue SET last_reason='原操作结果待核对' WHERE project_id=$1 AND delivery_id=$2",
          [route.projectId,item.delivery_id]);
        return null;
      }
      if (item.session_id !== route.sessionId || item.sender !== route.sender || !item.ready) {
        await c.query(`UPDATE delivery_acceptance_queue SET state='waiting',version=version+1,session_id=NULL,sender=NULL,
          task_version=NULL,operation_id=gen_random_uuid(),message_operation_id=gen_random_uuid(),
          last_reason='原操作未提交，按当前配置重新排队' WHERE project_id=$1 AND delivery_id=$2 AND version=$3`,
          [route.projectId,item.delivery_id,item.version]);
        return null;
      }
    }
    if (item.obsolete || item.same_author) {
      await c.query("UPDATE delivery_acceptance_queue SET state='superseded',version=version+1,last_reason=$3 WHERE project_id=$1 AND delivery_id=$2",
        [route.projectId, item.delivery_id, item.same_author ? "验收者与交付者相同" : "已处理或交付已变更"]);
      return null;
    }

    if (item.target !== "named_agent" && await hasCurrentAcceptanceScope(c,{
      projectId:route.projectId,deliveryId:item.delivery_id,stage:item.publication_ref ? "formal" : "candidate",
      scopeKey:"declared-acceptance",scopeDescription:item.acceptance,recipientActorId:route.recipient,
      sessionId:route.sessionId,relayId:item.relay_id
    })) {
      await c.query("UPDATE delivery_acceptance_queue SET state='superseded',version=version+1,last_reason='ACCEPTANCE_ALREADY_ASSIGNED' WHERE project_id=$1 AND delivery_id=$2",
        [route.projectId,item.delivery_id]);
      return null;
    }
    if (item.state === "waiting") {
      // Keep work in the editable FIFO while the recipient has a Run, a queued message, or a handoff being posted.
      const busy = await c.query(`SELECT EXISTS(SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2
        AND state IN ('requested','dispatching','running','unknown')) OR EXISTS(SELECT 1 FROM session_message WHERE project_id=$1
        AND session_id=$2 AND state IN ('queued','processing','unknown')) OR EXISTS(SELECT 1 FROM task_acceptance_relay
        WHERE project_id=$1 AND session_id=$2 AND state='pending' AND mode<>'human') AS occupied`,
        [route.projectId, route.sessionId]);
      if (busy.rows[0].occupied) return null;
      await c.query(`UPDATE delivery_acceptance_queue SET state='reserved',last_reason=NULL,session_id=$3,sender=$4,task_version=$5,
        version=version+1 WHERE project_id=$1 AND delivery_id=$2`,
        [route.projectId, item.delivery_id, route.sessionId, route.sender, item.current_version]);
    }
    return { ...route, taskId: item.task_id, taskRevisionId: item.task_revision_id,
      taskVersion: item.task_version ?? item.current_version, deliveryId: item.delivery_id, target: item.target,
      operationId: item.operation_id, relayId: item.relay_id, messageId: item.message_id, messageOperationId: item.message_operation_id,
      acceptance: item.acceptance, artifactRef: item.artifact_ref, publicationRef: item.publication_ref };
  });
}

export async function acceptanceSent(pool: Pool, job: AcceptanceJob) {
  await pool.query("UPDATE delivery_acceptance_queue SET state='sent',last_reason=NULL,version=version+1 WHERE project_id=$1 AND delivery_id=$2 AND state='reserved' AND operation_id=$3",
    [job.projectId, job.deliveryId, job.operationId]);
}

// Only a definite refusal releases a reservation. Unknown outcomes retry with the original IDs.
export async function deferAcceptance(pool: Pool, job: AcceptanceJob, code: string) {
  await transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[job.projectId]);
    if (await reservationOutcome(c,job.projectId,job.deliveryId) !== "unwritten") return;
    await c.query(`UPDATE delivery_acceptance_queue SET state=CASE WHEN $4='ACCEPTANCE_ALREADY_ASSIGNED' THEN 'superseded' ELSE 'waiting' END,
      version=version+1,last_reason=$4,session_id=NULL,sender=NULL,task_version=NULL,retry_after=now()+interval '1 minute',
      operation_id=gen_random_uuid(),message_operation_id=gen_random_uuid()
      WHERE project_id=$1 AND delivery_id=$2 AND operation_id=$3 AND state='reserved'`,
      [job.projectId,job.deliveryId,job.operationId,code]);
  });
}

// Both direct and relayed automatic messages retain the reservation’s fixed delivery and recipient.
export async function automaticAcceptanceSource(pool: Pool, projectId: string, messageId: string) {
  const {rows} = await pool.query(`SELECT recipient,sender,session_id AS "sessionId",
      task_id AS "taskId",task_revision_id AS "taskRevisionId",obsolete,ready,confirmed
    FROM automatic_acceptance_message_source WHERE project_id=$1 AND message_id=$2
    ORDER BY confirmed LIMIT 1`,[projectId,messageId]);
  return rows[0] as {recipient:string;sender:string;sessionId:string;taskId:string;taskRevisionId:string;obsolete:boolean;ready:boolean;confirmed:boolean} | undefined;
}

export async function cancelStaleAcceptance(pool: Pool, projectId: string, messageId: string) {
  const reason = "验收依据已变更或交付已处理";
  await transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[projectId]);
    const source = await c.query(`SELECT delivery_id FROM automatic_acceptance_message_source
      WHERE project_id=$1 AND message_id=$2 AND confirmed AND obsolete`,[projectId,messageId]);
    if (source.rowCount !== 1) return;
    const cancelled = await c.query(`UPDATE session_message SET state='cancelled',version=version+1,blocked_reason=$3,
      updated_at=greatest(now(),updated_at) WHERE project_id=$1 AND message_id=$2 AND state='queued'`,[projectId,messageId,reason]);
    if (cancelled.rowCount) await c.query(`UPDATE delivery_acceptance_queue SET state='superseded',version=version+1,last_reason=$3
      WHERE project_id=$1 AND delivery_id=$2 AND state IN ('reserved','sent')`,[projectId,source.rows[0].delivery_id,reason]);
  });
}

export async function changeAcceptance(pool: Pool, input: AcceptanceQueueChange, actor: string) {
  return transaction(pool, async c => {
    const {projectId, deliveryId, operationId, expectedVersion, action, reason} = input;
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [projectId]);
    const prior = (await c.query("SELECT * FROM delivery_acceptance_change WHERE project_id=$1 AND operation_id=$2", [projectId,operationId])).rows[0];
    if (prior) {
      if (prior.actor_id!==actor || prior.delivery_id!==deliveryId || prior.expected_version!==expectedVersion || prior.action!==action || prior.reason!==reason)
        throw new DomainError("OPERATION_REUSED","Queue operation changed");
      return;
    }
    const entry = (await c.query("SELECT * FROM delivery_acceptance_queue WHERE project_id=$1 AND delivery_id=$2 FOR UPDATE", [projectId,deliveryId])).rows[0];
    if (!entry) throw new DomainError("NOT_FOUND","Acceptance queue entry not found");
    const canWithdraw = entry.state === "reserved" && action === "withdraw" && entry.version === expectedVersion &&
      await reservationOutcome(c,projectId,deliveryId) === "unwritten";
    if (entry.version !== expectedVersion || (entry.state !== "waiting" && !canWithdraw)) throw new DomainError("VERSION_CONFLICT","Only a current waiting or provably unwritten reservation can be changed",entry.version);
    await c.query(`UPDATE delivery_acceptance_queue SET version=version+1,last_reason=$3,retry_after=NULL,
      state=CASE WHEN $4='withdraw' THEN 'withdrawn' ELSE state END,
      position=CASE WHEN $4='first' THEN (SELECT min(position)-1 FROM delivery_acceptance_queue WHERE project_id=$1 AND recipient=$5 AND state='waiting')
        ELSE position END WHERE project_id=$1 AND delivery_id=$2`,[projectId,deliveryId,reason,action,entry.recipient]);
    await c.query(`INSERT INTO delivery_acceptance_change(project_id,operation_id,delivery_id,actor_id,action,expected_version,reason)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[projectId,operationId,deliveryId,actor,action,expectedVersion,reason]);
  });
}

export async function hasPendingAcceptance(pool: Pool, route: AcceptanceRoute): Promise<boolean> {
  // Most ticks are idle: avoid taking the project write lock unless this route has work.
  const queued = await pool.query(`SELECT 1 FROM delivery_acceptance_queue WHERE project_id=$1 AND recipient=$2
    AND state IN ('waiting','reserved') LIMIT 1`,[route.projectId,route.recipient]);
  if (!queued.rowCount) return false;
  return transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[route.projectId]);
    await c.query(`UPDATE delivery_acceptance_queue q SET state='superseded',version=version+1,
      last_reason='已处理或交付已变更' FROM automatic_acceptance_source s WHERE q.project_id=$1 AND q.recipient=$2
      AND q.state='waiting' AND s.project_id=q.project_id AND s.delivery_id=q.delivery_id AND s.obsolete`,
      [route.projectId,route.recipient]);
    const pending = await c.query(`SELECT 1 FROM delivery_acceptance_queue q JOIN automatic_acceptance_source s USING(project_id,delivery_id)
      WHERE q.project_id=$1 AND q.recipient=$2 AND (q.state='reserved' OR
        (q.state='waiting' AND s.ready AND (q.retry_after IS NULL OR q.retry_after<=now()))) LIMIT 1`,
      [route.projectId,route.recipient]);
    return !!pending.rowCount;
  });
}

export async function noteAcceptanceRouteProblem(pool: Pool, route: AcceptanceRoute, problem: string) {
  await pool.query(`UPDATE delivery_acceptance_queue SET last_reason=$3 WHERE project_id=$1 AND recipient=$2
    AND state IN ('waiting','reserved') AND last_reason IS DISTINCT FROM $3`,[route.projectId,route.recipient,problem]);
}

export async function listAcceptanceQueue(pool: Pool, route: AcceptanceRoute) {
  return (await pool.query(`SELECT delivery_id AS "deliveryId",task_id AS "taskId",state,version,last_reason AS "reason",enqueued_at AS "enqueuedAt"
    FROM delivery_acceptance_queue WHERE project_id=$1 AND recipient=$2 AND state IN ('waiting','reserved')
    ORDER BY (state='reserved') DESC,position,delivery_id`,[route.projectId,route.recipient])).rows;
}

export async function deliveryAcceptanceTiming(pool: Pool, projectId: string, taskId: string): Promise<DeliveryAcceptanceTiming[]> {
  const {rows} = await pool.query(`SELECT d.delivery_id AS "deliveryId",d.created_at AS "registeredAt",q.state AS "queueState",
    LEAST((SELECT min(s.native_start_observed_at) FROM session_message_processing s WHERE s.project_id=d.project_id AND s.native_turn_id IS NOT NULL AND s.receiver_actor_id=COALESCE(q.recipient,policy.consumer) AND
      (s.message_id=q.message_id OR s.message_id IN (SELECT a.message_id FROM task_acceptance_relay a WHERE a.project_id=d.project_id AND a.delivery_id=d.delivery_id))),
    (SELECT min(rr.recorded_at) FROM session_message_read_receipt rr WHERE rr.project_id=d.project_id
      AND rr.actor_id=policy.consumer AND (rr.message_id=q.message_id OR rr.message_id IN
      (SELECT a.message_id FROM task_acceptance_relay a WHERE a.project_id=d.project_id AND a.delivery_id=d.delivery_id AND a.recipient_actor_id=rr.actor_id))),
    (SELECT min(h.read_at) FROM task_acceptance_human_read h JOIN task_acceptance_relay a USING(project_id,relay_id)
      WHERE a.project_id=d.project_id AND a.delivery_id=d.delivery_id AND h.actor_id=policy.consumer AND a.recipient_actor_id=h.actor_id)) AS started,
    (SELECT min(o.created_at) FROM consumer_observation o WHERE o.project_id=d.project_id AND o.delivery_id=d.delivery_id
      AND o.result='used' AND o.observer=policy.consumer AND o.actor_id=o.observer
      AND ((policy.acceptance_mode='independent_agent' AND o.observer_kind='agent' AND o.actor_id<>d.submitted_by_actor_id)
        OR (policy.acceptance_mode='human_required' AND o.observer_kind='human')
        OR (policy.acceptance_mode IS NULL AND o.observer_kind IN ('agent','human')))) AS signed
    FROM delivery d LEFT JOIN delivery_acceptance_queue q USING(project_id,delivery_id)
    LEFT JOIN LATERAL (SELECT p.consumer,p.acceptance_mode FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id
      AND r.revision_id=p.task_revision_id JOIN task_revision dr ON dr.project_id=d.project_id AND dr.task_id=d.task_id
      AND dr.revision_id=d.task_revision_id WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version
      ORDER BY r.version DESC LIMIT 1) policy ON true
    WHERE d.project_id=$1 AND d.task_id=$2`,[projectId,taskId]);
  return rows.map(r=>({deliveryId:r.deliveryId,registeredAt:r.registeredAt.toISOString(),
    startedAt:r.started?.toISOString() ?? null,signedAt:r.signed?.toISOString() ?? null,queueState:r.queueState}));
}
