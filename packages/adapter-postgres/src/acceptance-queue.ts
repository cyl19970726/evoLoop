import type { Pool, PoolClient } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import type { AcceptanceQueueChange, DeliveryAcceptanceTiming } from "@evoloop/contracts/acceptance-relay";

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

const currentProposal = `SELECT p.* FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id
  AND r.revision_id=p.task_revision_id AND r.task_id=p.task_id WHERE p.project_id=d.project_id
  AND p.task_id=d.task_id AND r.version <= (SELECT version FROM task_revision WHERE project_id=d.project_id AND task_id=d.task_id AND revision_id=d.task_revision_id) ORDER BY r.version DESC LIMIT 1`;

const obsolete = `(t.state IN ('done','cancelled') OR t.current_revision_id<>d.task_revision_id OR
        EXISTS(SELECT 1 FROM delivery later WHERE later.project_id=d.project_id AND later.task_id=d.task_id
          AND (later.created_at,later.delivery_id)>(d.created_at,d.delivery_id)) OR
        EXISTS(SELECT 1 FROM consumer_observation o WHERE o.project_id=q.project_id AND o.delivery_id=q.delivery_id
          AND o.observer=q.recipient) OR EXISTS(SELECT 1 FROM task_acceptance_relay a WHERE a.project_id=q.project_id
          AND a.delivery_id=q.delivery_id AND a.state NOT IN ('superseded','released') AND a.relay_id<>q.relay_id))`;
const preconditionMet = `(COALESCE(policy.acceptance_precondition,'none')='none' OR EXISTS(SELECT 1 FROM task_acceptance_precondition_mark pm
          WHERE pm.project_id=d.project_id AND pm.delivery_id=d.delivery_id AND NOT EXISTS (SELECT 1 FROM task_acceptance_precondition_mark_void v WHERE v.project_id=pm.project_id AND v.mark_id=pm.mark_id)))`;

// Reserve one recipient's next item. The durable IDs belong to the delivery and survive coordinator restarts.
export async function nextAcceptance(pool: Pool, route: AcceptanceRoute): Promise<AcceptanceJob | null> {
  return transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [route.projectId]);
    // Recover a committed handoff even if the writer stopped before marking the reservation sent.
    await c.query(`UPDATE delivery_acceptance_queue q SET state='sent',version=version+1
      WHERE project_id=$1 AND recipient=$2 AND state='reserved' AND (
        EXISTS(SELECT 1 FROM session_message m WHERE m.project_id=q.project_id AND m.operation_id=q.message_operation_id
          AND m.message_id=q.message_id AND m.session_id=q.session_id AND m.sender_actor_id=q.sender)
        OR EXISTS(SELECT 1 FROM task_acceptance_relay a WHERE a.project_id=q.project_id
          AND a.operation_id=q.operation_id AND a.relay_id=q.relay_id AND a.delivery_id=q.delivery_id))`,
      [route.projectId,route.recipient]);
    const { rows } = await c.query(`SELECT q.*,t.version AS current_version,d.task_revision_id,r.acceptance,d.artifact_ref,
      CASE WHEN (f.publication->>'publishedAt')::timestamptz >= d.created_at THEN f.publication->>'publicationRef' END AS publication_ref,
      ${obsolete} AS obsolete,
      (COALESCE(d.submitted_by_actor_id,d.actor_id)=q.recipient OR author.session_id=$3) AS same_author
      FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,task_id,delivery_id)
      JOIN task t USING(project_id,task_id) JOIN task_revision r ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id
      LEFT JOIN runtime_run author ON author.project_id=d.project_id AND author.run_id=d.run_id
      LEFT JOIN task_attention_follow_up f ON f.project_id=d.project_id AND f.task_id=d.task_id AND f.task_revision_id=d.task_revision_id
      JOIN LATERAL (${currentProposal}) policy ON true
      WHERE q.project_id=$1 AND q.recipient=$2 AND q.state IN ('waiting','reserved')
        AND (q.retry_after IS NULL OR q.retry_after<=now()) AND ${preconditionMet}
      ORDER BY (q.state='reserved') DESC,q.position,q.delivery_id LIMIT 1 FOR UPDATE OF q`,
      [route.projectId, route.recipient, route.sessionId]);
    const item = rows[0];
    if (!item) return null;
    if (item.obsolete || item.same_author) {
      await c.query("UPDATE delivery_acceptance_queue SET state='superseded',version=version+1,last_reason=$3 WHERE project_id=$1 AND delivery_id=$2",
        [route.projectId, item.delivery_id, item.same_author ? "验收者与交付者相同" : "已处理或交付已变更"]);
      return null;
    }
    if (item.state === "reserved" && (item.session_id !== route.sessionId || item.sender !== route.sender)) return null;
    if (item.state === "waiting") {
      // Keep work in the editable FIFO while the recipient has a Run, a queued message, or a handoff being posted.
      const busy = await c.query(`SELECT EXISTS(SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2
        AND state IN ('requested','dispatching','running','unknown')) OR EXISTS(SELECT 1 FROM session_message WHERE project_id=$1
        AND session_id=$2 AND state IN ('queued','processing','unknown')) OR EXISTS(SELECT 1 FROM task_acceptance_relay
        WHERE project_id=$1 AND session_id=$2 AND state='pending' AND mode<>'human') AS occupied`,
        [route.projectId, route.sessionId]);
      if (busy.rows[0].occupied) return null;
      await c.query(`UPDATE delivery_acceptance_queue SET state='reserved',session_id=$3,sender=$4,task_version=$5,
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
  await pool.query("UPDATE delivery_acceptance_queue SET state='sent',version=version+1 WHERE project_id=$1 AND delivery_id=$2 AND state='reserved' AND operation_id=$3",
    [job.projectId, job.deliveryId, job.operationId]);
}

// Only a definite refusal releases a reservation. Unknown outcomes retry with the original IDs.
export async function deferAcceptance(pool: Pool, job: AcceptanceJob, code: string) {
  await pool.query(`UPDATE delivery_acceptance_queue SET state='waiting', version=version+1,last_reason=$4,
    session_id=NULL,sender=NULL,task_version=NULL,retry_after=now()+interval '1 minute',
    operation_id=gen_random_uuid(),message_operation_id=gen_random_uuid()
    WHERE project_id=$1 AND delivery_id=$2 AND operation_id=$3 AND state='reserved'
      AND NOT EXISTS(SELECT 1 FROM session_message WHERE project_id=$1 AND message_id=$5)
      AND NOT EXISTS(SELECT 1 FROM task_acceptance_relay WHERE project_id=$1 AND relay_id=$6)`,
    [job.projectId,job.deliveryId,job.operationId,code,job.messageId,job.relayId]);
}

// Ordinary direct acceptance messages have no relay. Recheck their fixed source and recipient before starting.
export async function directAcceptanceSource(pool: Pool, projectId: string, messageId: string) {
  const {rows} = await pool.query(`SELECT q.recipient,q.sender,q.session_id AS "sessionId",
      ${obsolete} AS obsolete, ${preconditionMet} AS ready
    FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,task_id,delivery_id)
    JOIN task t USING(project_id,task_id) JOIN LATERAL (${currentProposal}) policy ON true
    WHERE q.project_id=$1 AND q.message_id=$2 AND q.target='named_agent'`,[projectId,messageId]);
  return rows[0] as {recipient:string;sender:string;sessionId:string;obsolete:boolean;ready:boolean} | undefined;
}

export async function cancelStaleAcceptance(pool: Pool, projectId: string, messageId: string) {
  const reason = "验收依据已变更或交付已处理";
  await transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[projectId]);
    const cancelled = await c.query(`UPDATE session_message SET state='cancelled',version=version+1,blocked_reason=$3,
      updated_at=greatest(now(),updated_at) WHERE project_id=$1 AND message_id=$2 AND state='queued'`,[projectId,messageId,reason]);
    if (cancelled.rowCount) await c.query(`UPDATE delivery_acceptance_queue SET state='superseded',version=version+1,last_reason=$3
      WHERE project_id=$1 AND message_id=$2 AND state IN ('reserved','sent')`,[projectId,messageId,reason]);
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
    if (entry.version !== expectedVersion || entry.state !== "waiting") throw new DomainError("VERSION_CONFLICT","Only an unchanged waiting item can move or be withdrawn",entry.version);
    await c.query(`UPDATE delivery_acceptance_queue SET version=version+1,last_reason=$3,retry_after=NULL,
      state=CASE WHEN $4='withdraw' THEN 'withdrawn' ELSE state END,
      position=CASE WHEN $4='first' THEN (SELECT min(position)-1 FROM delivery_acceptance_queue WHERE project_id=$1 AND recipient=$5 AND state='waiting')
        ELSE position END WHERE project_id=$1 AND delivery_id=$2`,[projectId,deliveryId,reason,action,entry.recipient]);
    await c.query(`INSERT INTO delivery_acceptance_change(project_id,operation_id,delivery_id,actor_id,action,expected_version,reason)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[projectId,operationId,deliveryId,actor,action,expectedVersion,reason]);
  });
}

export async function hasPendingAcceptance(pool: Pool, route: AcceptanceRoute): Promise<boolean> {
  const result = await pool.query(`SELECT 1 FROM delivery_acceptance_queue WHERE project_id=$1 AND recipient=$2
    AND state IN ('waiting','reserved') AND (retry_after IS NULL OR retry_after<=now()) LIMIT 1`,[route.projectId,route.recipient]);
  return !!result.rowCount;
}

export async function listAcceptanceQueue(pool: Pool, route: AcceptanceRoute) {
  return (await pool.query(`SELECT delivery_id AS "deliveryId",task_id AS "taskId",state,version,last_reason AS "reason",enqueued_at AS "enqueuedAt"
    FROM delivery_acceptance_queue WHERE project_id=$1 AND recipient=$2 AND state IN ('waiting','reserved')
    ORDER BY (state='reserved') DESC,position,delivery_id`,[route.projectId,route.recipient])).rows;
}

export async function deliveryAcceptanceTiming(pool: Pool, projectId: string, taskId: string): Promise<DeliveryAcceptanceTiming[]> {
  const {rows} = await pool.query(`SELECT d.delivery_id AS "deliveryId",d.created_at AS "registeredAt",q.state AS "queueState",
    LEAST((SELECT min(s.started_at) FROM session_message_processing s WHERE s.project_id=d.project_id AND s.native_turn_id IS NOT NULL AND s.receiver_actor_id=COALESCE(q.recipient,policy.consumer) AND
      (s.message_id=q.message_id OR s.message_id IN (SELECT a.message_id FROM task_acceptance_relay a WHERE a.project_id=d.project_id AND a.delivery_id=d.delivery_id))),
    (SELECT min(h.read_at) FROM task_acceptance_human_read h JOIN task_acceptance_relay a USING(project_id,relay_id)
      WHERE a.project_id=d.project_id AND a.delivery_id=d.delivery_id)) AS started,
    (SELECT min(o.created_at) FROM consumer_observation o WHERE o.project_id=d.project_id AND o.delivery_id=d.delivery_id
      AND o.result='used' AND o.observer=COALESCE(q.recipient,policy.consumer)) AS signed
    FROM delivery d LEFT JOIN delivery_acceptance_queue q USING(project_id,delivery_id)
    LEFT JOIN LATERAL (SELECT p.consumer FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id
      AND r.revision_id=p.task_revision_id JOIN task_revision dr ON dr.project_id=d.project_id AND dr.task_id=d.task_id
      AND dr.revision_id=d.task_revision_id WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version
      ORDER BY r.version DESC LIMIT 1) policy ON true
    WHERE d.project_id=$1 AND d.task_id=$2`,[projectId,taskId]);
  return rows.map(r=>({deliveryId:r.deliveryId,registeredAt:r.registeredAt.toISOString(),
    startedAt:r.started?.toISOString() ?? null,signedAt:r.signed?.toISOString() ?? null,queueState:r.queueState}));
}
