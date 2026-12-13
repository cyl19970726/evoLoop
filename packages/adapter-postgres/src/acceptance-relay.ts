import type { Pool, PoolClient } from "pg";

// Writes of the acceptance relay (task_acceptance_relay and its read, release and observation-link records), the session messages it
// cancels or annotates, and Session retirement decisions. Callers own the transaction, the project lock and the row-lock order.

type Queryable = Pick<Pool | PoolClient, "query">;

/** Reassignment: the earlier arrangement's still-queued message is cancelled. */
export async function cancelReassignedAcceptanceMessage(db: Queryable, projectId: string, messageId: string): Promise<void> {
  await db.query("UPDATE session_message SET state='cancelled',version=version+1,blocked_reason='Acceptance reassigned',updated_at=now() WHERE project_id=$1 AND message_id=$2",
    [projectId, messageId]);
}

/** Reassignment: the earlier arrangement is superseded. */
export async function supersedeReassignedAcceptanceRelay(db: Queryable, projectId: string, relayId: string): Promise<void> {
  await db.query("UPDATE task_acceptance_relay SET state='superseded',version=version+1,blocked_reason='Reassigned',updated_at=now() WHERE project_id=$1 AND relay_id=$2",
    [projectId, relayId]);
}

export interface AcceptanceRelayInsert {
  projectId: string; relayId: string; operationId: string; requestHash: string; taskId: string; taskRevisionId: string;
  deliveryId: string; stage: string; scopeKey: string; scopeDescription: string; entrypoint: string | null | undefined;
  publicationRef: string | null | undefined; reason: string; mode: string; recipientActorId: string; sessionId: string | null | undefined;
  nativeThreadId: string | null; roleId: string | null; senderActorId: string | null | undefined; messageId: string | null | undefined;
  messageOperationId: string | null | undefined; arrangedBy: string; supersedesRelayId: string | null;
}

/** A new pending arrangement; returns the stored row. */
export async function insertAcceptanceRelay(db: Queryable, value: AcceptanceRelayInsert): Promise<Record<string, unknown>> {
  const inserted = await db.query(`INSERT INTO task_acceptance_relay(project_id,relay_id,operation_id,request_hash,task_id,task_revision_id,
    delivery_id,stage,scope_key,scope_description,entrypoint,publication_ref,reason,
    mode,recipient_actor_id,session_id,native_thread_id,role_id,sender_actor_id,message_id,message_operation_id,
    state,blocked_reason,arranged_by,supersedes_relay_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'pending',NULL,$22,$23,now(),now()) RETURNING *`,
    [value.projectId, value.relayId, value.operationId, value.requestHash, value.taskId, value.taskRevisionId,
      value.deliveryId, value.stage, value.scopeKey, value.scopeDescription, value.entrypoint, value.publicationRef, value.reason,
      value.mode, value.recipientActorId, value.sessionId, value.nativeThreadId, value.roleId, value.senderActorId,
      value.messageId, value.messageOperationId, value.arrangedBy, value.supersedesRelayId]);
  return inserted.rows[0];
}

export async function insertAcceptanceHumanRead(db: Queryable, value: { projectId: string; relayId: string; operationId: string; actorId: string; evidence: string }): Promise<void> {
  await db.query("INSERT INTO task_acceptance_human_read(project_id,relay_id,operation_id,actor_id,evidence,read_at) VALUES($1,$2,$3,$4,$5,now())",
    [value.projectId, value.relayId, value.operationId, value.actorId, value.evidence]);
}

/** Version bump after a human read or an observation link is recorded against the arrangement. */
export async function bumpAcceptanceRelayVersion(db: Queryable, projectId: string, relayId: string): Promise<void> {
  await db.query("UPDATE task_acceptance_relay SET version=version+1,updated_at=now() WHERE project_id=$1 AND relay_id=$2",
    [projectId, relayId]);
}

/** Release: the arrangement's queued or blocked message is cancelled. */
export async function cancelReleasedAcceptanceMessage(db: Queryable, projectId: string, messageId: string): Promise<void> {
  await db.query("UPDATE session_message SET state='cancelled',version=version+1,blocked_reason='Acceptance arrangement released',updated_at=now() WHERE project_id=$1 AND message_id=$2 AND state IN ('queued','blocked')", [projectId, messageId]);
}

/** Release: the arrangement leaves effect with the given blocked reason. */
export async function releaseAcceptanceRelay(db: Queryable, projectId: string, relayId: string, blockedReason: string): Promise<void> {
  await db.query("UPDATE task_acceptance_relay SET state='released',version=version+1,blocked_reason=$3,updated_at=now() WHERE project_id=$1 AND relay_id=$2",
    [projectId, relayId, blockedReason]);
}

export async function insertAcceptanceRelayRelease(db: Queryable, value: { projectId: string; relayId: string; operationId: string; actorId: string;
  reason: string; fromState: string; fromVersion: number }): Promise<void> {
  await db.query(`INSERT INTO task_acceptance_relay_release(project_id,relay_id,operation_id,actor_id,reason,from_state,from_version,released_at) VALUES($1,$2,$3,$4,$5,$6,$7,now())`,
    [value.projectId, value.relayId, value.operationId, value.actorId, value.reason, value.fromState, value.fromVersion]);
}

export async function insertAcceptanceObservationLink(db: Queryable, value: { projectId: string; relayId: string; observationId: string;
  operationId: string; actorId: string; evidenceLevel: string }): Promise<void> {
  await db.query(`INSERT INTO task_acceptance_observation_link(project_id,relay_id,observation_id,
    operation_id,actor_id,evidence_level,linked_at) VALUES($1,$2,$3,$4,$5,$6,now())`,
    [value.projectId, value.relayId, value.observationId, value.operationId, value.actorId, value.evidenceLevel]);
}

export async function insertSessionRetirementDecision(db: Queryable, value: { projectId: string; decisionId: string; sessionId: string;
  closeOperationId: string; requestHash: string; expectedSessionVersion: number; actorId: string; reason: string; handoffEvidence: string;
  roleId: unknown; nativeThreadId: unknown }): Promise<void> {
  await db.query(`INSERT INTO session_retirement_decision(project_id,decision_id,session_id,
    close_operation_id,request_hash,expected_session_version,actor_id,reason,handoff_evidence,
    role_id,native_thread_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())`,
    [value.projectId, value.decisionId, value.sessionId, value.closeOperationId, value.requestHash,
      value.expectedSessionVersion, value.actorId, value.reason, value.handoffEvidence, value.roleId, value.nativeThreadId]);
}

/** Binds a pending or blocked arrangement to the message its reserved operation actually created. */
export async function bindAcceptanceRelayMessage(db: Queryable, projectId: string, relayId: string, messageId: string): Promise<void> {
  await db.query("UPDATE task_acceptance_relay SET message_id=$3,version=version+1,updated_at=now() WHERE project_id=$1 AND relay_id=$2 AND state IN ('pending','blocked')",
    [projectId, relayId, messageId]);
}

/** Records why a pending arrangement is waiting; written only when the reason changes. */
export async function noteAcceptanceRelay(db: Queryable, projectId: string, relayId: string, reason: string): Promise<void> {
  await db.query("UPDATE task_acceptance_relay SET blocked_reason=$4,version=version+1,updated_at=now() WHERE project_id=$1 AND relay_id=$2 AND state=$3 AND blocked_reason IS DISTINCT FROM $4",
    [projectId, relayId, "pending", reason]);
}

/** Moves an arrangement from the state it was read in; returns 1, or 0 when its state moved on since. */
export async function updateAcceptanceRelayState(db: Queryable, value: { projectId: string; relayId: string; fromState: string;
  state: string; reason: string | null }): Promise<number> {
  const changed = await db.query("UPDATE task_acceptance_relay SET state=$3,blocked_reason=$4,version=version+1,updated_at=now() WHERE project_id=$1 AND relay_id=$2 AND state=$5",
    [value.projectId, value.relayId, value.state, value.reason, value.fromState]);
  return changed.rowCount ?? 0;
}

/** Says why a queued acceptance message is not starting; only while queued and only when the reason changes. */
export async function noteQueuedAcceptanceMessage(db: Queryable, projectId: string, messageId: string, reason: string): Promise<void> {
  await db.query(`UPDATE session_message SET blocked_reason=$3,version=version+1,updated_at=now()
    WHERE project_id=$1 AND message_id=$2 AND state='queued' AND blocked_reason IS DISTINCT FROM $3`, [projectId, messageId, reason]);
}

/** Cancels a still-queued acceptance message with the given reason. */
export async function cancelQueuedAcceptanceMessage(db: Queryable, projectId: string, messageId: string, reason: string): Promise<void> {
  await db.query(`UPDATE session_message SET state='cancelled',version=version+1,blocked_reason=$3,updated_at=now()
    WHERE project_id=$1 AND message_id=$2 AND state='queued'`, [projectId, messageId, reason]);
}

/** Cancels the still-queued message of an arrangement that was just superseded. */
export async function cancelSupersededAcceptanceMessage(db: Queryable, projectId: string, messageId: string): Promise<void> {
  await db.query(`UPDATE session_message SET state='cancelled',version=version+1,
    blocked_reason='Acceptance source superseded',updated_at=now() WHERE project_id=$1 AND message_id=$2 AND state='queued'`,
    [projectId, messageId]);
}
