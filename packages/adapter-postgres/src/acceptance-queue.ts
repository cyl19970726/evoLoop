import type { Pool, PoolClient } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import type { AcceptanceArrangeInput, AcceptanceQueueChange, DeliveryAcceptanceTiming } from "@evoloop/contracts/acceptance-relay";

/**
 * `scope`: which items of the recipient this route dispatches. `checks`: only Flow check items (a route made from a team
 * member's Session); `declared`: only declared-consumer items (an old automaticAcceptance route beside a team route for
 * the same recipient or Session); absent: both, as every route did before Flows.
 */
export interface AcceptanceRoute { projectId: string; recipient: string; sessionId: string; sender: string; scope?: "checks" | "declared" | undefined }
export interface AcceptanceJob extends AcceptanceRoute {
  taskId: string; taskRevisionId: string; taskVersion: number; deliveryId: string; target: string | null;
  /** '' for a Task's declared consumer; the Flow check step otherwise. */
  checkId: string;
  /** A check item's dispatch message, built by the database: the receipt check compares against the very same text (187). */
  content?: string;
  operationId: string; relayId: string; messageId: string; messageOperationId: string;
  acceptance: string; artifactRef: string; publicationRef: string | null;
  /** The Delivery was recorded by its Run's recipient after the Run (213); false on a database before that. */
  recordedAfterRun?: boolean;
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
// acquired an old reservation but has not reached the database yet. A Delivery has one
// declared-consumer item ('') or, for a pinned Task, one item per Flow check step (161).
// Items are otherwise addressed by their stable message ID, which every schema since 145 has.
async function reservationOutcome(c: PoolClient, projectId: string, deliveryId: string, checkId = "") {
  const {rows} = await c.query(`SELECT outcome FROM automatic_acceptance_reservation_outcome
    WHERE project_id=$1 AND delivery_id=$2${checkId ? " AND check_id=$3" : ""}`,
    checkId ? [projectId,deliveryId,checkId] : [projectId,deliveryId]);
  return rows[0].outcome as 'committed'|'unknown'|'unwritten'|'conflict';
}

async function holdReceiptConflict(c: PoolClient, projectId: string, deliveryId: string, operationId: string) {
  await c.query(`UPDATE delivery_acceptance_queue q SET state='reconciliation_required',version=version+1,
    reservation_before_reconciliation=to_jsonb(q) - 'reservation_before_reconciliation',
    last_reason='原投递回执与命令不符，保留原操作待核'
    WHERE project_id=$1 AND delivery_id=$2 AND operation_id=$3 AND state='reserved'`, [projectId,deliveryId,operationId]);
}

/**
 * A route serves its recipient's items that are not kept for another seat: a check item picked for one seat of an identity
 * that signs for several (183) is dispatched only by that seat's Session. `$3` is the route's Session in every query.
 */
// Read through to_jsonb, like check_id, so a database not yet migrated to 183 still dispatches. A seat the current team no longer
// has for this identity (its Session was swapped, or the member removed) counts as no seat: any route of the identity takes the item.
// Session ids are compared as uuids: team.yml may spell one in capitals.
const seat = (q: string) => `(to_jsonb(${q})->>'seat_session_id' IS NULL OR (to_jsonb(${q})->>'seat_session_id')::uuid=$3::uuid
  OR NOT EXISTS (SELECT 1 FROM team_revision t CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') m
    WHERE t.project_id=$1 AND t.version=(SELECT max(x.version) FROM team_revision x WHERE x.project_id=$1)
      AND m->>'actorId'=${q}.recipient AND (m->>'sessionId')::uuid=(to_jsonb(${q})->>'seat_session_id')::uuid))`;
/** The items a route serves: its seat's (above) and of its scope. */
const served = (route: AcceptanceRoute, q: string) => seat(q) +
  (route.scope === "checks" ? ` AND COALESCE(to_jsonb(${q})->>'check_id','')<>''` : route.scope === "declared" ? ` AND COALESCE(to_jsonb(${q})->>'check_id','')=''` : "");

// Reserve one recipient's next item. The durable IDs belong to the delivery and survive coordinator restarts.
export async function nextAcceptance(pool: Pool, route: AcceptanceRoute): Promise<AcceptanceJob | null> {
  return transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [route.projectId]);
    const { rows } = await c.query(`SELECT q.*,t.version AS current_version,d.task_revision_id,r.acceptance,d.artifact_ref,
      COALESCE((to_jsonb(d)->>'recorded_after_run')::boolean,false) AS recorded_after_run,
      CASE WHEN (f.publication->>'publishedAt')::timestamptz >= d.created_at THEN f.publication->>'publicationRef' END AS publication_ref,
      source.obsolete,source.ready,
      (COALESCE(d.submitted_by_actor_id,d.actor_id)=q.recipient OR author.session_id=$3) AS same_author
      FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,task_id,delivery_id)
      JOIN task t USING(project_id,task_id) JOIN task_revision r ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id
      LEFT JOIN runtime_run author ON author.project_id=d.project_id AND author.run_id=d.run_id
      LEFT JOIN task_attention_follow_up f ON f.project_id=d.project_id AND f.task_id=d.task_id AND f.task_revision_id=d.task_revision_id
      JOIN automatic_acceptance_source source ON source.project_id=q.project_id AND source.message_id=q.message_id
      WHERE q.project_id=$1 AND q.recipient=$2 AND q.state IN ('waiting','reserved') AND ${served(route, "q")}
        AND (source.obsolete OR q.state='reserved' OR ((q.retry_after IS NULL OR q.retry_after<=now()) AND source.ready))
      ORDER BY (q.state='reserved') DESC,q.position,q.delivery_id LIMIT 1 FOR UPDATE OF q`,
      [route.projectId, route.recipient, route.sessionId]);
    const item = rows[0];
    if (!item) return null;
    const checkId: string = item.check_id ?? "", at = [route.projectId,item.message_id];
    if (item.state === "reserved") {
      const outcome = await reservationOutcome(c,route.projectId,item.delivery_id,checkId);
      if (outcome === "conflict") {
        await holdReceiptConflict(c,route.projectId,item.delivery_id,item.operation_id);
        return null;
      }
      if (outcome === "committed") {
        await c.query("UPDATE delivery_acceptance_queue SET state='sent',version=version+1,last_reason=NULL WHERE project_id=$1 AND message_id=$2",
          at);
        await adoptSeat(c,route.projectId,item.message_id);
        return null;
      }
      if (outcome === "unknown") {
        await c.query("UPDATE delivery_acceptance_queue SET last_reason='原操作结果待核对' WHERE project_id=$1 AND message_id=$2",
          at);
        return null;
      }
      if (item.session_id !== route.sessionId || item.sender !== route.sender || !item.ready) {
        await c.query(`UPDATE delivery_acceptance_queue SET state='waiting',version=version+1,session_id=NULL,sender=NULL,
          task_version=NULL,operation_id=gen_random_uuid(),message_operation_id=gen_random_uuid(),
          last_reason='原操作未提交，按当前配置重新排队' WHERE project_id=$1 AND message_id=$2 AND version=$3`,
          [...at,item.version]);
        return null;
      }
    }
    if (item.obsolete || item.same_author) {
      await c.query("UPDATE delivery_acceptance_queue SET state='superseded',version=version+1,last_reason=$3 WHERE project_id=$1 AND message_id=$2",
        [...at, item.same_author ? "验收者与交付者相同" : "已处理或交付已变更"]);
      return null;
    }

    if (item.target !== "named_agent" && await hasCurrentAcceptanceScope(c,{
      projectId:route.projectId,deliveryId:item.delivery_id,stage:item.publication_ref ? "formal" : "candidate",
      scopeKey:"declared-acceptance",scopeDescription:item.acceptance,recipientActorId:route.recipient,
      sessionId:route.sessionId,relayId:item.relay_id
    })) {
      await c.query("UPDATE delivery_acceptance_queue SET state='superseded',version=version+1,last_reason='ACCEPTANCE_ALREADY_ASSIGNED' WHERE project_id=$1 AND message_id=$2",
        at);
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
        version=version+1 WHERE project_id=$1 AND message_id=$2`,
        [...at, route.sessionId, route.sender, item.current_version]);
    }
    // A declared item never asks the database, so an older schema still dispatches.
    const content: string | undefined = checkId ? (await c.query("SELECT flow_dispatch_content($1,$2,$3,$4) AS v", [route.projectId,item.delivery_id,checkId,route.recipient])).rows[0].v : undefined;
    return { ...route, taskId: item.task_id, taskRevisionId: item.task_revision_id,
      taskVersion: item.task_version ?? item.current_version, deliveryId: item.delivery_id, target: item.target, checkId, ...(content && { content }),
      operationId: item.operation_id, relayId: item.relay_id, messageId: item.message_id, messageOperationId: item.message_operation_id,
      acceptance: item.acceptance, artifactRef: item.artifact_ref, publicationRef: item.publication_ref,
      recordedAfterRun: item.recorded_after_run === true };
  });
}

export async function acceptanceSent(pool: Pool, job: AcceptanceJob) {
  await pool.query("UPDATE delivery_acceptance_queue SET state='sent',last_reason=NULL,version=version+1 WHERE project_id=$1 AND delivery_id=$2 AND state='reserved' AND operation_id=$3",
    [job.projectId, job.deliveryId, job.operationId]);
  await adoptSeat(pool,job.projectId,job.messageId);
}

/**
 * Once an item is sent, the Session it went to is its seat: an item whose seat had left the team (taken by another seat of
 * the identity) now belongs to the Session that took it, so a rework returns there and its load counts there. Only at send:
 * a reservation that goes back to waiting keeps the old seat, which still counts as no seat, so any seat can take it.
 * Only where the column exists (183), like the reads above.
 */
async function adoptSeat(c: Pick<Pool, "query">, projectId: string, messageId: string) {
  const { rows: [r] } = await c.query(`SELECT to_jsonb(q) ? 'seat_session_id' AS has FROM delivery_acceptance_queue q
    WHERE project_id=$1 AND message_id=$2`, [projectId, messageId]);
  if (r?.has) await c.query(`UPDATE delivery_acceptance_queue SET seat_session_id=session_id WHERE project_id=$1 AND message_id=$2
    AND state='sent' AND seat_session_id IS NOT NULL AND session_id IS NOT NULL AND seat_session_id<>session_id`, [projectId, messageId]);
}

// Only a definite refusal releases a reservation. Unknown outcomes retry with the original IDs.
export async function deferAcceptance(pool: Pool, job: AcceptanceJob, code: string) {
  await transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[job.projectId]);
    const outcome = await reservationOutcome(c,job.projectId,job.deliveryId,job.checkId);
    if (code === "OPERATION_REUSED" || outcome === "conflict") {
      await holdReceiptConflict(c,job.projectId,job.deliveryId,job.operationId);
      return;
    }
    if (outcome !== "unwritten") return;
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
    // The item whose message this is (the same match the message source view uses), not every item of the Delivery.
    if (cancelled.rowCount) await c.query(`UPDATE delivery_acceptance_queue q SET state='superseded',version=q.version+1,last_reason=$3
      FROM session_message m WHERE q.project_id=$1 AND q.delivery_id=$2 AND q.state IN ('reserved','sent')
        AND m.project_id=q.project_id AND m.message_id=$4 AND (m.operation_id=q.message_operation_id OR m.message_id=q.message_id)`,
      [projectId,source.rows[0].delivery_id,reason,messageId]);
  });
}

export async function changeAcceptance(pool: Pool, input: AcceptanceQueueChange, actor: string) {
  return transaction(pool, async c => {
    const {projectId, deliveryId, operationId, expectedVersion, action, reason} = input, checkId = input.checkId ?? "";
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [projectId]);
    const prior = (await c.query("SELECT * FROM delivery_acceptance_change WHERE project_id=$1 AND operation_id=$2", [projectId,operationId])).rows[0];
    if (prior) {
      if (prior.actor_id!==actor || prior.delivery_id!==deliveryId || (prior.check_id ?? "")!==checkId || prior.expected_version!==expectedVersion || prior.action!==action || prior.reason!==reason)
        throw new DomainError("OPERATION_REUSED","Queue operation changed");
      return;
    }
    const entry = (await c.query("SELECT * FROM delivery_acceptance_queue WHERE project_id=$1 AND delivery_id=$2 FOR UPDATE", [projectId,deliveryId]))
      .rows.find(row => (row.check_id ?? "") === checkId);
    if (!entry) throw new DomainError("NOT_FOUND","Acceptance queue entry not found");
    const canWithdraw = entry.state === "reserved" && action === "withdraw" && entry.version === expectedVersion &&
      await reservationOutcome(c,projectId,deliveryId,checkId) === "unwritten";
    if (entry.version !== expectedVersion || (entry.state !== "waiting" && !canWithdraw)) throw new DomainError("VERSION_CONFLICT","Only a current waiting or provably unwritten reservation can be changed",entry.version);
    await c.query(`UPDATE delivery_acceptance_queue SET version=version+1,last_reason=$3,retry_after=NULL,
      state=CASE WHEN $4='withdraw' THEN 'withdrawn' ELSE state END,
      position=CASE WHEN $4='first' THEN (SELECT min(position)-1 FROM delivery_acceptance_queue WHERE project_id=$1 AND recipient=$5 AND state='waiting')
        ELSE position END WHERE project_id=$1 AND message_id=$2`,[projectId,entry.message_id,reason,action,entry.recipient]);
    await c.query(`INSERT INTO delivery_acceptance_change(project_id,operation_id,delivery_id,actor_id,action,expected_version,reason${checkId ? ",check_id" : ""})
      VALUES($1,$2,$3,$4,$5,$6,$7${checkId ? ",$8" : ""})`,[projectId,operationId,deliveryId,actor,action,expectedVersion,reason,...(checkId ? [checkId] : [])]);
  });
}

export async function hasPendingAcceptance(pool: Pool, route: AcceptanceRoute): Promise<boolean> {
  // Most ticks are idle: avoid taking the project write lock unless this route has work.
  const queued = await pool.query(`SELECT 1 FROM delivery_acceptance_queue q WHERE project_id=$1 AND recipient=$2
    AND state IN ('waiting','reserved') AND ${served(route, "q")} LIMIT 1`,[route.projectId,route.recipient,route.sessionId]);
  if (!queued.rowCount) return false;
  return transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[route.projectId]);
    await c.query(`UPDATE delivery_acceptance_queue q SET state='superseded',version=version+1,
      last_reason='已处理或交付已变更' FROM automatic_acceptance_source s WHERE q.project_id=$1 AND q.recipient=$2
      AND q.state='waiting' AND ${served(route, "q")} AND s.project_id=q.project_id AND s.message_id=q.message_id AND s.obsolete`,
      [route.projectId,route.recipient,route.sessionId]);
    const pending = await c.query(`SELECT 1 FROM delivery_acceptance_queue q JOIN automatic_acceptance_source s USING(project_id,message_id)
      WHERE q.project_id=$1 AND q.recipient=$2 AND ${served(route, "q")} AND (q.state='reserved' OR
        (q.state='waiting' AND s.ready AND (q.retry_after IS NULL OR q.retry_after<=now()))) LIMIT 1`,
      [route.projectId,route.recipient,route.sessionId]);
    return !!pending.rowCount;
  });
}

export async function noteAcceptanceRouteProblem(pool: Pool, route: AcceptanceRoute, problem: string) {
  await pool.query(`UPDATE delivery_acceptance_queue q SET last_reason=$4 WHERE project_id=$1 AND recipient=$2
    AND state IN ('waiting','reserved') AND ${served(route, "q")} AND last_reason IS DISTINCT FROM $4`,[route.projectId,route.recipient,route.sessionId,problem]);
}

export async function listAcceptanceQueue(pool: Pool, route: AcceptanceRoute) {
  // checkId names the Flow check step of an item ('' for a declared consumer); check_id and seat_session_id are read through to_jsonb so
  // older schemas still list.
  return (await pool.query(`SELECT delivery_id AS "deliveryId",task_id AS "taskId",COALESCE(to_jsonb(q)->>'check_id','') AS "checkId",
    state,version,last_reason AS "reason",enqueued_at AS "enqueuedAt"
    FROM delivery_acceptance_queue q WHERE project_id=$1 AND recipient=$2 AND state IN ('waiting','reserved','reconciliation_required')
      AND ${served(route, "q")}
      ORDER BY (state='reserved') DESC,position,delivery_id`,[route.projectId,route.recipient,route.sessionId])).rows;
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
    FROM delivery d LEFT JOIN LATERAL (SELECT p.consumer,p.acceptance_mode FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id
      AND r.revision_id=p.task_revision_id JOIN task_revision dr ON dr.project_id=d.project_id AND dr.task_id=d.task_id
      AND dr.revision_id=d.task_revision_id WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version
      ORDER BY r.version DESC LIMIT 1) policy ON true
    -- One row per Delivery: the declared consumer's item (for a pinned Task the first required check's member).
    LEFT JOIN LATERAL (SELECT * FROM delivery_acceptance_queue x WHERE x.project_id=d.project_id AND x.delivery_id=d.delivery_id
      ORDER BY (x.recipient=policy.consumer) DESC,x.position LIMIT 1) q ON true
    WHERE d.project_id=$1 AND d.task_id=$2`,[projectId,taskId]);
  return rows.map(r=>({deliveryId:r.deliveryId,registeredAt:r.registeredAt.toISOString(),
    startedAt:r.started?.toISOString() ?? null,signedAt:r.signed?.toISOString() ?? null,queueState:r.queueState}));
}

export interface FlowRecipient { projectId: string; recipient: string; sessionId: string }
/**
 * Recipient to Session routes that come from the team: every current team member bound to a Session who is named by a
 * current Flow's check step or holds a waiting check item (a Task pinned to an older revision). The coordinator picks
 * the sender.
 */
export async function listFlowRecipients(pool: Pool): Promise<FlowRecipient[]> {
  const {rows} = await pool.query(`WITH team AS (
      SELECT DISTINCT ON (project_id) project_id,spec FROM team_revision ORDER BY project_id,version DESC
    ), members AS (
      SELECT t.project_id,m->>'name' AS name,m->>'actorId' AS actor,(m->>'sessionId')::uuid AS session_id
      FROM team t CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') m
      WHERE t.spec IS NOT NULL AND m->>'sessionId' IS NOT NULL
    )
    SELECT DISTINCT m.project_id AS "projectId",m.actor AS recipient,m.session_id AS "sessionId" FROM members m
    WHERE EXISTS (SELECT 1 FROM flow_current f CROSS JOIN LATERAL jsonb_array_elements(f.spec->'checks') c
        WHERE f.project_id=m.project_id AND f.spec IS NOT NULL AND c->'to' ? m.name)
      OR EXISTS (SELECT 1 FROM delivery_acceptance_queue q WHERE q.project_id=m.project_id AND q.recipient=m.actor
        AND q.check_id<>'' AND q.state IN ('waiting','reserved'))
    ORDER BY 1,2`);
  return rows;
}

/**
 * The declared consumers a team member's Session can serve: one Session per identity (its `primary` seat, otherwise the first listed), for
 * members that a declared item still concerns. A sent item counts: its message is admitted only while its route exists.
 */
export async function listDeclaredRecipients(pool: Pool): Promise<FlowRecipient[]> {
  const {rows} = await pool.query(`WITH team AS (
      SELECT DISTINCT ON (project_id) project_id,spec FROM team_revision ORDER BY project_id,version DESC
    )
    SELECT DISTINCT ON (t.project_id,m.value->>'actorId') t.project_id AS "projectId",m.value->>'actorId' AS recipient,(m.value->>'sessionId')::uuid AS "sessionId"
    FROM team t CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') WITH ORDINALITY m
    WHERE t.spec IS NOT NULL AND m.value->>'sessionId' IS NOT NULL
      AND EXISTS (SELECT 1 FROM delivery_acceptance_queue q WHERE q.project_id=t.project_id AND q.recipient=m.value->>'actorId'
        AND q.check_id='' AND q.state IN ('waiting','reserved','sent'))
    ORDER BY t.project_id,m.value->>'actorId',COALESCE((m.value->>'primary')::boolean,false) DESC,m.ordinality`);
  return rows;
}

/**
 * The items no route looks at. One that is settled or replaced leaves the queue whoever its recipient is; one that nobody can be sent
 * stays, with the reason on it, for the recipient's own work list and for the Leader.
 */
export async function settleUnroutedAcceptance(pool: Pool, routes: AcceptanceRoute[], undecided: readonly string[] = []): Promise<void> {
  const projects = (await pool.query("SELECT DISTINCT project_id FROM delivery_acceptance_queue WHERE state='waiting'")).rows.map(r => String(r.project_id)).filter(id => !undecided.includes(id));
  for (const projectId of projects) await transaction(pool, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[projectId]);
    await c.query(`UPDATE delivery_acceptance_queue q SET state='superseded',version=version+1,last_reason='已处理或交付已变更'
      FROM automatic_acceptance_source s WHERE q.project_id=$1 AND q.state='waiting' AND s.project_id=q.project_id AND s.message_id=q.message_id AND s.obsolete`,
      [projectId]);
    await c.query(`UPDATE delivery_acceptance_queue q SET last_reason=x.reason FROM (SELECT message_id,CASE WHEN COALESCE(recipient,'')=''
        THEN 'NO_CONSUMER: 任务没有写明验收者，需统筹指定' ELSE 'NO_ROUTE: 验收者没有登记受管会话，系统送不到；由本人从任务的交付记录领取' END AS reason
        FROM delivery_acceptance_queue WHERE project_id=$1 AND state='waiting' AND check_id='' AND NOT (COALESCE(recipient,'')=ANY($2::text[]))) x
      WHERE q.project_id=$1 AND q.message_id=x.message_id AND q.state='waiting' AND q.last_reason IS DISTINCT FROM x.reason`,
      [projectId,routes.filter(r => r.projectId === projectId && r.scope !== "checks").map(r => r.recipient)]);
  });
}

/** Turn check items that have not started within their Flow's escalate.notStarted into immediate Leader notices. */
export async function escalateFlowChecks(pool: Pool, now: Date = new Date()): Promise<number> {
  const {rows} = await pool.query("SELECT escalate_flow_checks($1) AS created",[now]);
  return rows[0].created;
}
