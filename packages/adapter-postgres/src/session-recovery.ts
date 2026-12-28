import { createHash } from 'node:crypto';
import type { PoolClient, QueryResultRow } from 'pg';
import { DomainError } from '@evoloop/contracts/ports';
import { ownOpeners, teamSessionSql } from './own-sessions.js';
import { selfOpeningGateSql } from './provider-recovery.js';
import { pausedForOf, recoveryHold, unsettledTurn, type RecoveryHold, type SessionStop } from '@evoloop/contracts/session-messages';
import { CHILD_LOSS_ALERT_HOLD_MS, PROBE_MAX_QUICK_REOPENS, firstProbeAt, quickReopens, providerHeldMessage, type ProviderHold, type ProviderHoldImpact } from '@evoloop/contracts/provider-hold';
import type { ExecutionProfileRevision, SessionExecutionProfile, SessionRecoveryDecision,
  SessionRecoveryGate, SessionRecoveryTransaction } from '@evoloop/contracts/session-recovery';

const iso=(value:Date|string):string=>new Date(value).toISOString();
/**
 * SQL: what is known by now of the outcome that closed gate `g`. The gate keeps what it was closed with; a message whose outcome was unknown
 * then and that was read back as done since has a completed processing, and a release is no longer refused for it.
 */
const CAUSE_STATE_NOW_SQL=`CASE WHEN g.cause_state='unknown' AND g.cause_kind='message' AND EXISTS(SELECT 1 FROM session_message_processing p
  WHERE p.project_id=g.project_id AND p.message_id=g.cause_id AND p.state='completed') THEN 'completed' ELSE g.cause_state END`;
const gateOf=(r:QueryResultRow):SessionRecoveryGate=>({projectId:r.project_id,sessionId:r.session_id,
  version:r.version,phase:r.phase,causeKind:r.cause_kind,causeId:r.cause_id,causeState:r.cause_state_now??r.cause_state,
  reason:r.reason,queueId:r.queue_id,claimId:r.claim_id,retryRunId:r.retry_run_id,
  resumeMessageId:r.resume_message_id,decisionOperationId:r.decision_operation_id,updatedAt:iso(r.updated_at),
  ...(r.blocked_since ? {blockedSince:iso(r.blocked_since)} : {}),
  failureCategory:r.failure_category??null});
/** A Turn of this Session that ended without a completion time and is still being checked, or null. */
export async function readUnsettledTurn(db:Pick<PoolClient,'query'>,projectId:string,sessionId:string):Promise<RecoveryHold|null>{
  const row=(await db.query(`SELECT m.blocked_reason FROM session_message_processing p JOIN session_message m
      ON m.project_id=p.project_id AND m.message_id=p.message_id
    WHERE p.project_id=$1 AND p.session_id=$2 AND p.state IN ('running','unknown') ORDER BY p.started_at LIMIT 1`,
    [projectId,sessionId])).rows[0];
  return unsettledTurn(row?.blocked_reason);
}

/**
 * What keeps a Session from starting a Turn now, from its gate, what closed it and its provider's hold. `unreleasable` repeats
 * the refusals of applySessionRecovery (core/session-recovery.ts) that a plain release meets. `readOnly`: nothing opens until another version is
 * installed (its database is newer), and that one opens what is due by itself, also when it is well past it. (Not what never began or was done after all
 * once a day is over: selfOpeningGateSql leaves that to a person.)
 */
export async function readRecoveryHold(db:Pick<PoolClient,'query'>,projectId:string,sessionId:string,childLossHoldMs=CHILD_LOSS_ALERT_HOLD_MS,readOnly=false):Promise<RecoveryHold|null>{
  return (await readSessionStop(db,projectId,sessionId,childLossHoldMs,readOnly)).held;
}
/** The same, and what the model service of the Session is paused for, also while its own gate is open: only what it is then asked to start waits. */
export async function readSessionStop(db:Pick<PoolClient,'query'>,projectId:string,sessionId:string,childLossHoldMs=CHILD_LOSS_ALERT_HOLD_MS,readOnly=false):Promise<SessionStop>{
  // `self_opening` is what the pump opens by itself, from the same text; `child_loss_releasing` is listChildLossGates'.
  const row=(await db.query(`SELECT g.phase,${CAUSE_STATE_NOW_SQL} AS cause_state,f.category,
      -- Each is due at a set time: well past it (the resume was refused, or the runtime is not back) a person releases.
      CASE WHEN $4 OR NOT so.overdue THEN so.kind END AS self_opening,
      COALESCE(so.overdue AND so.kind='no_room',false) AS room_overdue,
      g.claim_id IS NOT NULL AS claimed,
      (SELECT m.blocked_reason FROM session_message m WHERE m.project_id=g.project_id AND m.message_id=g.resume_message_id) AS pinned_wait,
      -- Only while the system's own resume is due: once the alert wait is over (it was refused, or the runtime is not back), a person releases.
      EXISTS(SELECT 1 FROM child_loss_recoverable_gate c WHERE c.project_id=g.project_id AND c.session_id=g.session_id
        AND c.cause_id=g.cause_id AND c.version=g.version AND ($4 OR c.blocked_since > now() - $3::int * interval '1 millisecond')) AS child_loss_releasing,
      CASE WHEN g.cause_kind='run' AND EXISTS(SELECT 1 FROM resident_queue_claim c WHERE c.project_id=g.project_id
            AND c.claim_id=g.claim_id AND c.released_at IS NULL)
          AND EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=g.project_id AND r.run_id=g.cause_id AND r.state<>'completed')
          THEN 'retry_decision'
        WHEN EXISTS(SELECT 1 FROM session_execution_profile e WHERE e.project_id=g.project_id AND e.session_id=g.session_id
            AND e.activation_state<>'active') THEN 'model_settings' END AS unreleasable,
      (SELECT h.category FROM session_provider_hold h WHERE h.project_id=g.project_id AND h.session_id=g.session_id AND h.state='held'
        ORDER BY ${HOLD_FIRST} LIMIT 1) AS provider_hold
    FROM session_recovery_gate g CROSS JOIN LATERAL (SELECT COALESCE((SELECT p.failure_category FROM session_message_processing p
        WHERE g.cause_kind='message' AND p.project_id=g.project_id AND p.message_id=g.cause_id ORDER BY p.updated_at DESC LIMIT 1),
      (SELECT r.failure_category FROM runtime_run r WHERE g.cause_kind='run' AND r.project_id=g.project_id AND r.run_id=g.cause_id)) AS category) f
    LEFT JOIN LATERAL (SELECT o.kind,o.opens_at <= now() - $3::int * interval '1 millisecond' AS overdue FROM (${selfOpeningGateSql("now()")}) o
      WHERE o.project_id=g.project_id AND o.session_id=g.session_id ORDER BY overdue LIMIT 1) so ON true
    WHERE g.project_id=$1 AND g.session_id=$2`,[projectId,sessionId,childLossHoldMs,readOnly])).rows[0];
  return {held:row?recoveryHold({phase:row.phase,causeState:row.cause_state,failureCategory:row.category,selfReleasing:row.self_opening==='no_room',roomOverdue:row.room_overdue,settled:row.self_opening&&row.self_opening!=='no_room'?row.self_opening:null,
    childLossReleasing:row.child_loss_releasing,readOnly,claimed:row.claimed,pinnedWait:row.pinned_wait,
    unreleasable:row.unreleasable,providerHold:row.provider_hold}):null,...pausedForOf(row?.provider_hold)};
}
const revisionOf=(r:QueryResultRow):ExecutionProfileRevision=>({projectId:r.project_id,sessionId:r.session_id,
  revisionId:r.revision_id,version:r.version,previousRevisionId:r.previous_revision_id,
  model:r.model,...(r.reasoning_effort?{reasoningEffort:r.reasoning_effort}:{}),sandbox:r.sandbox,approvalPolicy:r.approval_policy,cwd:r.cwd,
  authorizationScope:r.authorization_scope,provenance:r.provenance,operationId:r.operation_id,
  actorId:r.actor_id,reason:r.reason,evidenceRef:r.evidence_ref,createdAt:iso(r.created_at)});
const decisionOf=(r:QueryResultRow):SessionRecoveryDecision=>({projectId:r.project_id,id:r.decision_id,
  sessionId:r.session_id,kind:r.kind,expectedGateVersion:r.expected_gate_version,causeId:r.cause_id,
  sourceRunId:r.source_run_id,sourceInputHash:r.source_input_hash,retryRunId:r.retry_run_id,
  resumeMessageId:r.resume_message_id,actorId:r.actor_id,reason:r.reason,evidenceRef:r.evidence_ref,
  createdAt:iso(r.created_at)});
/** Of two pauses that stop a Session, the login first: waiting does not end that one. */
const HOLD_FIRST="h.category='authentication_failed' DESC,h.opened_at,h.hold_id";
const SELECT_HOLD=`SELECT h.*,(SELECT jsonb_build_object('at',b.started_at,'outcome',b.outcome,'detail',b.detail) FROM runtime_provider_hold_probe b
  WHERE b.project_id=h.project_id AND b.hold_id=h.hold_id ORDER BY b.attempt DESC LIMIT 1) AS last_probe FROM runtime_provider_hold h`;
const holdOf=(r:QueryResultRow):ProviderHold=>({projectId:r.project_id,id:r.hold_id,provider:r.provider,state:r.state,
  category:r.category,account:r.account,model:r.model,causeSessionId:r.cause_session_id,causeMessageId:r.cause_message_id,reason:r.reason,version:r.version,
  quotaResetText:r.quota_reset_text??null,quotaResetAt:r.quota_reset_at?iso(r.quota_reset_at):null,openedAt:iso(r.opened_at),
  nextProbeAt:r.next_probe_at?iso(r.next_probe_at):null,probeAttempts:r.probe_attempts??0,
  lastProbe:r.last_probe?{at:iso(r.last_probe.at),outcome:r.last_probe.outcome,detail:r.last_probe.detail}:null,releasedAt:r.released_at?iso(r.released_at):null,releasedBy:r.released_by,releaseReason:r.release_reason,
  releaseSummary:r.release_summary??null});
const conflict=(message:string,current?:number)=>new DomainError('VERSION_CONFLICT',message,current);
const dynamicSessionId=(dispatchId:string):string=>{
  const bytes=Buffer.from(createHash('sha256').update(JSON.stringify([dispatchId,'session'])).digest().subarray(0,16));
  bytes[6]=(bytes[6]!&0x0f)|0x50;
  bytes[8]=(bytes[8]!&0x3f)|0x80;
  const hex=bytes.toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
};

/** The caller owns the project transaction; all mutations take the existing Session slot lock. */
export class PgSessionRecovery implements SessionRecoveryTransaction {
  constructor(private readonly client:PoolClient,private readonly projectId:string){}
  private scope(projectId:string){if(projectId!==this.projectId)throw new DomainError('PROJECT_SCOPE','Recovery belongs to another project');}
  private async slot(sessionId:string){await this.client.query('SELECT session_recovery_slot_lock($1,$2)',[this.projectId,sessionId]);}
  async isDynamicSession(sessionId:string):Promise<boolean>{
    const result=await this.client.query(`SELECT dispatch_id FROM orchestration_dispatch
      WHERE project_id=$1 AND binding_id IS NOT NULL ORDER BY dispatch_id LIMIT 10001`,[this.projectId]);
    // An incomplete bounded scan cannot prove a Session is static.
    if(result.rows.length>10000)return true;
    return result.rows.some(row=>dynamicSessionId(row.dispatch_id as string)===sessionId);
  }
  async getRecoveryGate(sessionId:string):Promise<SessionRecoveryGate|null>{
    const r=await this.client.query(`SELECT g.*,${CAUSE_STATE_NOW_SQL} AS cause_state_now,COALESCE((SELECT p.failure_category FROM session_message_processing p
      WHERE g.cause_kind='message' AND p.project_id=g.project_id AND p.message_id=g.cause_id
      ORDER BY p.updated_at DESC LIMIT 1),(SELECT r.failure_category FROM runtime_run r
      WHERE g.cause_kind='run' AND r.project_id=g.project_id AND r.run_id=g.cause_id)) AS failure_category
      FROM session_recovery_gate g WHERE g.project_id=$1 AND g.session_id=$2`,[this.projectId,sessionId]);
    return r.rows[0]?gateOf(r.rows[0]):null;
  }
  async lockRecoveryGate(sessionId:string):Promise<SessionRecoveryGate>{
    await this.slot(sessionId);
    const r=await this.client.query('SELECT * FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2 FOR UPDATE',[this.projectId,sessionId]);
    if(!r.rows[0])throw new DomainError('NOT_FOUND','Session recovery gate not found');
    return gateOf(r.rows[0]);
  }
  async getExecutionProfileRevision(sessionId:string,revisionId:string):Promise<ExecutionProfileRevision|null>{
    const r=await this.client.query('SELECT * FROM session_execution_profile_revision WHERE project_id=$1 AND session_id=$2 AND revision_id=$3',[this.projectId,sessionId,revisionId]);
    return r.rows[0]?revisionOf(r.rows[0]):null;
  }
  async getCurrentExecutionProfile(sessionId:string):Promise<SessionExecutionProfile|null>{
    const r=await this.client.query(`SELECT p.*,h.activation_state,h.active_revision_id,h.activation_operation_id,h.attempted_at,h.activation_evidence,
      active.model AS active_model,active.reasoning_effort AS active_reasoning_effort
      FROM session_execution_profile h JOIN session_execution_profile_revision p
      ON p.project_id=h.project_id AND p.session_id=h.session_id AND p.revision_id=h.revision_id
      LEFT JOIN session_execution_profile_revision active ON active.project_id=h.project_id
        AND active.session_id=h.session_id AND active.revision_id=h.active_revision_id
      WHERE h.project_id=$1 AND h.session_id=$2`,[this.projectId,sessionId]);
    const row=r.rows[0];return row?{revision:revisionOf(row),activationState:row.activation_state,
      activeRevisionId:row.active_revision_id,activeModel:row.active_model,activeReasoningEffort:row.active_reasoning_effort,
      activationOperationId:row.activation_operation_id,
      attemptedAt:row.attempted_at?iso(row.attempted_at):null,activationEvidence:row.activation_evidence}:null;
  }
  async listRecoveryDecisions(sessionId:string,limit=50):Promise<SessionRecoveryDecision[]>{
    if(!Number.isInteger(limit)||limit<1||limit>100)throw new DomainError('LIMIT_INVALID','Recovery decision limit must be 1..100');
    const r=await this.client.query('SELECT * FROM session_recovery_decision WHERE project_id=$1 AND session_id=$2 ORDER BY created_at DESC,decision_id DESC LIMIT $3',[this.projectId,sessionId,limit]);
    return r.rows.map(decisionOf);
  }
  async adoptExecutionProfile(revision:ExecutionProfileRevision,expectedSessionVersion:number,options?:{appliesNextTurn?:boolean}):Promise<void>{
    this.scope(revision.projectId);
    const gate=await this.lockRecoveryGate(revision.sessionId);
    if(!['open','blocked'].includes(gate.phase))throw new DomainError('RECOVERY_BLOCKED','Session recovery is already in progress');
    const current=await this.getCurrentExecutionProfile(revision.sessionId);
    if(!current||!['active','rejected','pending'].includes(current.activationState)||
      (current.activationState==='pending'&&current.activationOperationId!==null)||
      revision.previousRevisionId!==current.revision.revisionId||
      revision.version!==current.revision.version+1||revision.provenance!=='revised'||
      revision.operationId==='00000000-0000-0000-0000-000000000000')
      throw new DomainError('EXECUTION_PROFILE_CONFLICT','Execution profile basis changed');
    const before=current.revision;
    if(revision.sandbox!=='danger-full-access'||revision.approvalPolicy!=='never'||
      (revision.model===before.model&&(revision.reasoningEffort??null)===(before.reasoningEffort??null)&&
        revision.sandbox===before.sandbox&&revision.approvalPolicy===before.approvalPolicy)||
      revision.cwd!==before.cwd||revision.authorizationScope!==before.authorizationScope)
      throw new DomainError('EXECUTION_PROFILE_CONFLICT','Only an explicit full-access execution profile may be adopted');
    const busy=await this.client.query(`SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2
      AND (state IN ('requested','dispatching','unknown') OR state='running' AND (native_turn_id IS NULL OR $3::boolean))
      UNION ALL SELECT 1 FROM session_message_processing WHERE project_id=$1 AND session_id=$2
      AND (state IN ('dispatching','unknown') OR state='running' AND (native_turn_id IS NULL OR $3::boolean))
      LIMIT 1`,[this.projectId,revision.sessionId,
      before.sandbox!==revision.sandbox||before.approvalPolicy!==revision.approvalPolicy]);
    if(busy.rows[0])throw new DomainError('SESSION_BUSY','Session is occupied');
    const session=await this.client.query('SELECT version,state,model,sandbox,approval_policy FROM runtime_session WHERE project_id=$1 AND session_id=$2 FOR UPDATE',[this.projectId,revision.sessionId]);
    if(session.rows[0]?.version!==expectedSessionVersion)throw conflict('Session version changed',session.rows[0]?.version);
    const active=current.activeRevisionId?await this.getExecutionProfileRevision(revision.sessionId,current.activeRevisionId):null;
    if(!active||session.rows[0].state!=='ready'||
      session.rows[0].model!==(current.activationState==='rejected'?before.model:active.model)||
      session.rows[0].sandbox!==before.sandbox||session.rows[0].approval_policy!==before.approvalPolicy)
      throw new DomainError('SESSION_NOT_READY','Session execution profile changed');
    // Which revision a Turn ran under is told by the two times (runtime.ts `earlierModels`), and they are not all of one clock: words said straight to a Session
    // go by the database's, the others by the service's, and either may be set back. Every Turn there is began before this one was saved, so it is the later.
    await this.client.query(`INSERT INTO session_execution_profile_revision(project_id,session_id,revision_id,version,previous_revision_id,model,reasoning_effort,sandbox,approval_policy,cwd,
      authorization_scope,provenance,operation_id,actor_id,reason,evidence_ref,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,GREATEST($17::timestamptz,
        (SELECT max(started_at)+interval '1 millisecond' FROM session_message_processing WHERE project_id=$1 AND session_id=$2),
        (SELECT max(created_at)+interval '1 millisecond' FROM runtime_run WHERE project_id=$1 AND session_id=$2)))`,
      [this.projectId,revision.sessionId,revision.revisionId,revision.version,revision.previousRevisionId,revision.model,
        revision.reasoningEffort??null,revision.sandbox,revision.approvalPolicy,revision.cwd,revision.authorizationScope,revision.provenance,
        revision.operationId,revision.actorId,revision.reason,revision.evidenceRef,revision.createdAt]);
    const head=await this.client.query(`UPDATE session_execution_profile SET revision_id=$3,activation_state='pending',activation_operation_id=NULL,
      attempted_at=NULL,activation_evidence=NULL WHERE project_id=$1 AND session_id=$2 AND revision_id=$4`,
      [this.projectId,revision.sessionId,revision.revisionId,before.revisionId]);
    if(!head.rowCount)throw conflict('Execution profile changed');
    const appliesNextTurn=options?.appliesNextTurn===true;
    const policyChanged=appliesNextTurn||before.sandbox!==revision.sandbox||before.approvalPolicy!==revision.approvalPolicy;
    const updated=await this.client.query(`UPDATE runtime_session SET
      model=CASE WHEN $3::boolean THEN $4 ELSE model END,
      sandbox=CASE WHEN $3::boolean THEN $5 ELSE sandbox END,
      approval_policy=CASE WHEN $3::boolean THEN $6 ELSE approval_policy END,
      version=version+1,updated_at=$7 WHERE project_id=$1 AND session_id=$2 AND version=$8`,
      [this.projectId,revision.sessionId,policyChanged,revision.model,revision.sandbox,
        revision.approvalPolicy,revision.createdAt,expectedSessionVersion]);
    if(!updated.rowCount)throw conflict('Session version changed');
    // One the runtime cannot activate natively is active at once; every later turn/start carries it. Only after the Session has its model: the database
    // takes that from a pending revision and from no other.
    if(appliesNextTurn)await this.client.query(`UPDATE session_execution_profile SET activation_state='active',active_revision_id=revision_id,
      activation_evidence='Applied with the next turn/start; the runtime has no thread/settings/update' WHERE project_id=$1 AND session_id=$2`,
      [this.projectId,revision.sessionId]);
    // The pending profile itself bars native startup. Preserve a failed claim's cause,
    // original message, and retry permit until the requested Run is persisted.
  }
  async beginExecutionProfileActivation(sessionId:string,revisionId:string,operationId:string):Promise<boolean>{
    const gate=await this.lockRecoveryGate(sessionId);
    const profile=await this.getCurrentExecutionProfile(sessionId);
    if(!profile||profile.revision.revisionId!==revisionId||profile.revision.operationId!==operationId)
      throw new DomainError('EXECUTION_PROFILE_CONFLICT','Exact revision and operation required');
    if(profile.activationState!=='pending')return false;
    if(!['open','retrying','blocked'].includes(gate.phase))
      throw new DomainError('RECOVERY_BLOCKED','Revision activation has no native startup permit');
    const requested=await this.client.query(`SELECT run_id FROM runtime_run WHERE project_id=$1 AND session_id=$2
      AND state='requested' AND execution_profile_snapshot->>'revisionId'=$3
      AND ($4='open' OR run_id=$5::uuid) ORDER BY created_at DESC,run_id DESC LIMIT 1`,
      [this.projectId,sessionId,revisionId,gate.phase,gate.retryRunId]);
    if(!requested.rows[0]&&gate.phase==='retrying')
      throw new DomainError('RUN_NOT_REQUESTED','Exact requested retry Run is required');
    if(requested.rows[0]&&gate.phase==='blocked')
      throw new DomainError('RECOVERY_BLOCKED','A blocked Session cannot start a new Run for profile activation');
    const busy=await this.client.query(`SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2
      AND state IN ('requested','dispatching','running','unknown') AND ($3::uuid IS NULL OR run_id<>$3::uuid)
      UNION ALL SELECT 1 FROM session_message_processing WHERE project_id=$1 AND session_id=$2
      AND state IN ('dispatching','running','unknown') LIMIT 1`,
      [this.projectId,sessionId,requested.rows[0]?.run_id??null]);
    if(busy.rows[0])throw new DomainError('SESSION_BUSY','Profile activation requires the exact Run or a vacant Session');
    const current=await this.client.query(`SELECT version,model FROM runtime_session WHERE project_id=$1 AND session_id=$2 FOR UPDATE`,
      [this.projectId,sessionId]);
    const changed=await this.client.query(`UPDATE runtime_session SET model=$3,version=version+1,updated_at=now()
      WHERE project_id=$1 AND session_id=$2 AND version=$4`,
      [this.projectId,sessionId,profile.revision.model,current.rows[0]?.version]);
    if(!changed.rowCount)throw conflict('Session changed during activation');
    const r=await this.client.query(`UPDATE session_execution_profile SET activation_state='attempting',activation_operation_id=$3,
      attempted_at=now() WHERE project_id=$1 AND session_id=$2 AND revision_id=$4 AND activation_state='pending'`,
      [this.projectId,sessionId,operationId,revisionId]);
    return !!r.rowCount;
  }
  async settleExecutionProfileActivation(sessionId:string,revisionId:string,state:'active'|'unknown'|'rejected',evidence:string):Promise<void>{
    const gate=await this.lockRecoveryGate(sessionId);
    const profile=await this.getCurrentExecutionProfile(sessionId);
    if(!profile||profile.revision.revisionId!==revisionId||
      !(profile.activationState==='attempting'||(profile.activationState==='unknown'&&state!=='unknown'))||
      profile.activationOperationId!==profile.revision.operationId)
      throw new DomainError('EXECUTION_PROFILE_CONFLICT','Only the original activation attempt can settle');
    await this.client.query(`UPDATE session_execution_profile SET activation_state=$3,
      active_revision_id=CASE WHEN $3='active' THEN revision_id ELSE active_revision_id END,activation_evidence=$4
      WHERE project_id=$1 AND session_id=$2`,[this.projectId,sessionId,state,evidence]);
    if(state!=='active'&&gate.phase!=='blocked'){
      const requested=await this.client.query(`SELECT run_id FROM runtime_run WHERE project_id=$1 AND session_id=$2
        AND state='requested' AND native_turn_id IS NULL AND execution_profile_snapshot->>'revisionId'=$3
        AND ($4::uuid IS NULL OR run_id=$4::uuid) ORDER BY created_at DESC,run_id DESC LIMIT 1`,
        [this.projectId,sessionId,revisionId,gate.retryRunId]);
      if(!requested.rows[0]&&gate.phase!=='open')
        throw new DomainError('RUN_NOT_REQUESTED','Activation outcome lost its exact requested retry Run');
      await this.client.query(`UPDATE session_recovery_gate SET phase='blocked',cause_kind='execution_profile',cause_id=$3,
        cause_state=$4,retry_run_id=$5,reason='Execution profile activation outcome requires explicit review',
        version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2`,
        [this.projectId,sessionId,revisionId,state,requested.rows[0]?.run_id??null]);
    }
  }
  async saveRecoveryDecision(decision:SessionRecoveryDecision,next:SessionRecoveryGate,expectedVersion:number):Promise<void>{
    this.scope(decision.projectId);this.scope(next.projectId);
    if(decision.sessionId!==next.sessionId||decision.expectedGateVersion!==expectedVersion||!decision.reason.trim()||!decision.evidenceRef.trim())
      throw new DomainError('RECOVERY_DECISION_INVALID','Recovery decision does not match gate');
    const gate=await this.lockRecoveryGate(decision.sessionId);
    if(gate.version!==expectedVersion)throw conflict('Recovery gate changed',gate.version);
    if(gate.phase!=='blocked'||gate.causeId!==decision.causeId||
      next.resumeMessageId!==decision.resumeMessageId||next.version!==gate.version+1||
      next.causeId!==gate.causeId||next.causeKind!==gate.causeKind||next.queueId!==gate.queueId||
      next.decisionOperationId!==decision.id)
      throw new DomainError('RECOVERY_SOURCE_CHANGED','Recovery decision cannot change the original cause or message');
    if(gate.resumeMessageId){
      const pinned=await this.client.query(`SELECT state,session_id FROM session_message
        WHERE project_id=$1 AND message_id=$2 FOR UPDATE`,[this.projectId,gate.resumeMessageId]);
      if(pinned.rows[0]?.session_id!==gate.sessionId)
        throw new DomainError('RECOVERY_MESSAGE_CHANGED','Original pinned message changed');
      const processing=await this.client.query(`SELECT state FROM session_message_processing
        WHERE project_id=$1 AND message_id=$2 FOR UPDATE`,[this.projectId,gate.resumeMessageId]);
      if(['dispatching','running','unknown'].includes(processing.rows[0]?.state??'')||
        ['processing','unknown'].includes(pinned.rows[0].state))
        throw new DomainError('RECOVERY_MESSAGE_CHANGED','Original pinned message remains unresolved');
      if(pinned.rows[0].state==='queued'){
        if(next.resumeMessageId!==gate.resumeMessageId)
          throw new DomainError('RECOVERY_MESSAGE_CHANGED','Queued original message must remain pinned');
      }else if(['replied','completed_without_reply','failed','cancelled'].includes(pinned.rows[0].state)){
        if(decision.kind!=='resume'||next.resumeMessageId!==null)
          throw new DomainError('RECOVERY_MESSAGE_CHANGED','Settled original message cannot be dispatched again');
      }else throw new DomainError('RECOVERY_MESSAGE_CHANGED','Original pinned message state is invalid');
    }else if(next.resumeMessageId!==null)
      throw new DomainError('RECOVERY_MESSAGE_CHANGED','Recovery cannot pin a different message');
    if(decision.kind==='retry_failed'){
      if(gate.causeKind!=='run'||!['failed','interrupted'].includes(gate.causeState??'')||
        decision.sourceRunId!==gate.causeId||!decision.sourceInputHash||!decision.retryRunId||
        next.phase!=='retrying'||next.retryRunId!==decision.retryRunId||!gate.claimId||next.claimId!==gate.claimId)
        throw new DomainError('RECOVERY_DECISION_INVALID','Retry must name the exact failed claim and successor Run');
      const source=await this.client.query(`SELECT r.state,r.input_hash,a.claim_id,c.released_at,
          a.sequence=(SELECT max(other.sequence) FROM resident_queue_attempt other
            WHERE other.project_id=a.project_id AND other.claim_id=a.claim_id) AS latest FROM runtime_run r
        JOIN resident_queue_attempt a ON a.project_id=r.project_id AND a.run_id=r.run_id
        JOIN resident_queue_claim c ON c.project_id=a.project_id AND c.claim_id=a.claim_id
        WHERE r.project_id=$1 AND r.run_id=$2`,[this.projectId,gate.causeId]);
      if(source.rows[0]?.claim_id!==gate.claimId||source.rows[0]?.released_at||!source.rows[0]?.latest||
        source.rows[0]?.state!==gate.causeState||source.rows[0]?.input_hash!==decision.sourceInputHash)
        throw new DomainError('RECOVERY_SOURCE_CHANGED','Failed original claim/input changed');
    }else if(decision.kind==='resume'){
      const profileRetry=gate.causeKind==='execution_profile'&&gate.retryRunId!==null;
      const claim=gate.claimId?await this.client.query(`SELECT released_at FROM resident_queue_claim
        WHERE project_id=$1 AND claim_id=$2 AND session_id=$3 FOR UPDATE`,
        [this.projectId,gate.claimId,gate.sessionId]):null;
      if(gate.claimId&&!claim?.rows[0])throw new DomainError('CLAIM_MISMATCH','Recorded claim is unavailable');
      const retainedClaimId=claim?.rows[0]?.released_at?null:gate.claimId;
      if(decision.retryRunId!==gate.retryRunId||next.retryRunId!==gate.retryRunId||
        next.claimId!==retainedClaimId||
        next.phase!==(profileRetry?'retrying':next.resumeMessageId?'message_pending':retainedClaimId?'awaiting_acceptance':'open'))
        throw new DomainError('RECOVERY_DECISION_INVALID','Resume must preserve the pinned message and claim');
      if(gate.causeKind==='message'){
        const message=await this.client.query('SELECT state,session_id FROM session_message WHERE project_id=$1 AND message_id=$2',
          [this.projectId,gate.causeId]);
        if(message.rows[0]?.session_id!==gate.sessionId||
          !['replied','completed_without_reply','failed'].includes(message.rows[0]?.state))
          throw new DomainError('MESSAGE_UNSETTLED','Original message outcome is not resolved');
      }
      if(gate.causeKind==='run'){
        const source=await this.client.query('SELECT state,session_id FROM runtime_run WHERE project_id=$1 AND run_id=$2',
          [this.projectId,gate.causeId]);
        if(source.rows[0]?.session_id!==gate.sessionId||
          !['completed','failed','interrupted'].includes(source.rows[0]?.state)||
          (retainedClaimId&&source.rows[0]?.state!=='completed'))
          throw new DomainError('RUN_UNSETTLED','Original Run requires reconciliation or failed-claim retry');
      }
      if(profileRetry){
        const p=await this.getCurrentExecutionProfile(decision.sessionId);
        const requested=await this.client.query(`SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2
          AND run_id=$3 AND state='requested' AND native_turn_id IS NULL
          AND execution_profile_snapshot->>'revisionId'=$4`,
          [this.projectId,decision.sessionId,gate.retryRunId,gate.causeId]);
        if(p?.activationState!=='active'||p.revision.revisionId!==gate.causeId||!requested.rows[0])
          throw new DomainError('PROFILE_ACTIVATION_UNRESOLVED','Exact requested Run and positive activation readback required');
      }
    }else throw new DomainError('RECOVERY_DECISION_INVALID','Unsupported recovery decision');
    await this.client.query(`INSERT INTO session_recovery_decision(project_id,decision_id,session_id,kind,expected_gate_version,cause_id,
      source_run_id,source_input_hash,retry_run_id,resume_message_id,actor_id,reason,evidence_ref,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [this.projectId,decision.id,decision.sessionId,decision.kind,decision.expectedGateVersion,decision.causeId,
        decision.sourceRunId,decision.sourceInputHash,decision.retryRunId,decision.resumeMessageId,
        decision.actorId,decision.reason,decision.evidenceRef,decision.createdAt]);
    const r=await this.client.query(`UPDATE session_recovery_gate SET version=$3,phase=$4,cause_kind=$5,cause_id=$6,cause_state=$7,
      reason=$8,queue_id=$9,claim_id=$10,retry_run_id=$11,resume_message_id=$12,decision_operation_id=$13,updated_at=$14
      WHERE project_id=$1 AND session_id=$2 AND version=$15`,
      [this.projectId,decision.sessionId,next.version,next.phase,next.causeKind,next.causeId,next.causeState,next.reason,
        next.queueId,next.claimId,next.retryRunId,next.resumeMessageId,next.decisionOperationId,next.updatedAt,expectedVersion]);
    if(!r.rowCount)throw conflict('Recovery gate changed');
  }
  async authorizeRework(sessionId:string,queueId:string,entryId:string,taskId:string,claimId:string,sourceRunId:string,
    sourceRunVersion:number,expectedGateVersion:number,newRunId:string,operationId:string,
    actorId:string,reason:string,evidenceRef:string,nowUtc:string):Promise<void>{
    if(!reason.trim()||!evidenceRef.trim())throw new DomainError('REWORK_EVIDENCE_REQUIRED','Reviewed rework requires a reason and evidence');
    // Match the queue adapter's queue -> claim -> Session slot lock order.
    const queue=await this.client.query('SELECT actor_id,version,adopted_version FROM resident_queue WHERE project_id=$1 AND queue_id=$2 FOR UPDATE',
      [this.projectId,queueId]);
    const claim=await this.client.query('SELECT * FROM resident_queue_claim WHERE project_id=$1 AND claim_id=$2 FOR UPDATE',
      [this.projectId,claimId]);
    if(queue.rows[0]?.actor_id!==actorId||queue.rows[0].version!==queue.rows[0].adopted_version||
      claim.rows[0]?.queue_id!==queueId||claim.rows[0].entry_id!==entryId||
      claim.rows[0].task_id!==taskId||claim.rows[0].session_id!==sessionId||claim.rows[0].released_at)
      throw new DomainError('CLAIM_MISMATCH','Only the adopted original controller and active claim may rework');
    const latest=await this.client.query(`SELECT a.run_id,r.state,r.version FROM resident_queue_attempt a
      JOIN runtime_run r ON r.project_id=a.project_id AND r.run_id=a.run_id
      WHERE a.project_id=$1 AND a.claim_id=$2 ORDER BY a.sequence DESC LIMIT 1`,[this.projectId,claimId]);
    if(latest.rows[0]?.run_id!==sourceRunId||latest.rows[0].state!=='completed'||
      latest.rows[0].version!==sourceRunVersion)
      throw new DomainError('REWORK_SOURCE_MISMATCH','The latest original-claim Run is not the reviewed completion');
    await this.slot(sessionId);
    const gate=await this.client.query('SELECT * FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2 FOR UPDATE',
      [this.projectId,sessionId]);
    if(gate.rows[0]?.version!==expectedGateVersion||gate.rows[0].phase!=='awaiting_acceptance'||
      gate.rows[0].queue_id!==queueId||gate.rows[0].claim_id!==claimId||gate.rows[0].retry_run_id||
      gate.rows[0].cause_kind!=='run'||!['failed','interrupted'].includes(gate.rows[0].cause_state))
      throw new DomainError('VERSION_CONFLICT','Recovery gate is no longer awaiting this claim');
    const changed=await this.client.query(`UPDATE session_recovery_gate SET phase='reworking',retry_run_id=$3,
      decision_operation_id=$4,reason=$5,version=version+1,updated_at=$6
      WHERE project_id=$1 AND session_id=$2 AND version=$7`,
      [this.projectId,sessionId,newRunId,operationId,reason,nowUtc,expectedGateVersion]);
    if(changed.rowCount!==1)throw new DomainError('VERSION_CONFLICT','Rework permit changed');
  }
  async getHoldOfSession(sessionId:string):Promise<ProviderHold|null>{
    const r=await this.client.query(`SELECT h.* FROM session_provider_hold o JOIN runtime_provider_hold h USING(project_id,hold_id)
      WHERE o.project_id=$1 AND o.session_id=$2 AND o.state='held' ORDER BY ${HOLD_FIRST} LIMIT 1`,[this.projectId,sessionId]);
    return r.rows[0]?holdOf(r.rows[0]):null;
  }
  async listActiveProviderHolds(provider:'codex'|'claude'):Promise<ProviderHold[]>{
    const r=await this.client.query(`SELECT h.* FROM runtime_provider_hold h WHERE project_id=$1 AND provider=$2 AND state='held' ORDER BY ${HOLD_FIRST}`,[this.projectId,provider]);
    return r.rows.map(holdOf);
  }
  async listProviderHolds(limit:number):Promise<ProviderHold[]>{
    const r=await this.client.query(`${SELECT_HOLD} WHERE h.project_id=$1
      ORDER BY (h.state='held') DESC,h.opened_at DESC LIMIT $2`,[this.projectId,Math.max(1,Math.min(limit,50))]);
    const holds=r.rows.map(holdOf);
    // The list is the team's: it names none of the owner's own Sessions, in the cause or in what a release resumed.
    const own=await ownOpeners(this.client,this.projectId,holds.flatMap(h=>[h.causeSessionId,h.causeMessageId,
      ...h.releaseSummary?.resumed??[],...(h.releaseSummary?.skipped??[]).map(x=>x.sessionId)]).filter((x):x is string=>!!x));
    const mine=(id:string|null)=>!!id&&own.has(id);
    return holds.map(h=>({...h,causeSessionId:mine(h.causeSessionId)?null:h.causeSessionId,causeMessageId:mine(h.causeMessageId)?null:h.causeMessageId,
      releaseSummary:h.releaseSummary&&{resumed:h.releaseSummary.resumed.filter(id=>!mine(id)),skipped:h.releaseSummary.skipped.filter(x=>!mine(x.sessionId))}}));
  }
  /** The Sessions the hold stops with their gate and queued messages: what a release would free, and what is waiting.
   * A release frees them all; `teamOnly` is for showing them, which leaves the owner's own out. */
  async providerHoldImpact(holdId:string,{teamOnly=false}:{teamOnly?:boolean}={}):Promise<ProviderHoldImpact[]>{
    const r=await this.client.query(`SELECT s.session_id,g.phase,
        (g.phase='blocked' AND g.cause_kind='message' AND EXISTS (SELECT 1 FROM session_message_processing p
          WHERE p.project_id=g.project_id AND p.message_id=g.cause_id
            AND p.failure_category IN ('quota_exhausted','authentication_failed'))
          OR g.phase='blocked' AND g.cause_kind='run' AND EXISTS (SELECT 1 FROM runtime_run r
          WHERE r.project_id=g.project_id AND r.run_id=g.cause_id
            AND r.failure_category IN ('quota_exhausted','authentication_failed'))) AS blocked_by_quota,
        (SELECT count(*)::int FROM session_message m WHERE m.project_id=s.project_id AND m.target_kind='owned'
          AND m.session_id=s.session_id AND m.state='queued') AS queued
      FROM session_provider_hold o JOIN runtime_session s ON s.project_id=o.project_id AND s.session_id=o.session_id
      LEFT JOIN session_recovery_gate g ON g.project_id=s.project_id AND g.session_id=s.session_id
      WHERE o.project_id=$1 AND o.hold_id=$2 AND s.state<>'closed'${teamOnly?` AND ${teamSessionSql('s.project_id','s.session_id')}`:''}
      ORDER BY s.session_id LIMIT 200`,[this.projectId,holdId]);
    return r.rows.map(row=>({sessionId:row.session_id,gatePhase:row.phase??null,blockedByQuotaFailure:!!row.blocked_by_quota,
      queuedMessages:row.queued}));
  }
  async modelOfTurn(sessionId:string,startedAt:string,before:boolean):Promise<string|null>{
    // A Turn is asked with the revision that stood when it was taken up: a change while it runs is a later one. A message or a Run no Turn was begun for asked nothing.
    const r=await this.client.query(`SELECT COALESCE((SELECT p.model FROM session_execution_profile_revision p WHERE p.project_id=s.project_id AND p.session_id=s.session_id
          AND p.created_at<=t.at ORDER BY p.version DESC LIMIT 1),s.model) AS model
      FROM runtime_session s CROSS JOIN LATERAL (SELECT COALESCE(CASE WHEN $4::boolean THEN GREATEST(
          (SELECT max(m.started_at) FROM session_message_processing m WHERE m.project_id=$1 AND m.session_id=$2 AND m.native_turn_id IS NOT NULL AND m.started_at<$3::timestamptz),
          (SELECT max(r.created_at) FROM runtime_run r WHERE r.project_id=$1 AND r.session_id=$2 AND r.native_turn_id IS NOT NULL AND r.created_at<$3::timestamptz)) END,$3::timestamptz) AS at) t
      WHERE s.project_id=$1 AND s.session_id=$2`,[this.projectId,sessionId,startedAt,before]);
    return r.rows[0]?.model??null;
  }
  async openProviderHold(hold:Pick<ProviderHold,'id'|'provider'|'category'|'model'|'causeSessionId'|'causeMessageId'|'reason'|'quotaResetAt'|'quotaResetText'>,nowUtc:string):Promise<boolean>{
    // A rejected login is the whole engine's; a spent quota is of the account the model belongs to.
    const account="CASE WHEN $4='quota_exhausted' THEN model_account($3) END";
    const earlier=await this.client.query(`SELECT opened_at,released_at,released_by FROM runtime_provider_hold WHERE project_id=$1 AND provider=$2
      AND account IS NOT DISTINCT FROM ${account} AND state='released' ORDER BY released_at DESC LIMIT $5`,[this.projectId,hold.provider,hold.model,hold.category,PROBE_MAX_QUICK_REOPENS]);
    const reopens=quickReopens(earlier.rows.map(row=>({openedAt:row.opened_at.toISOString(),releasedAt:row.released_at.toISOString(),releasedBy:row.released_by})),nowUtc);
    const probeAt=firstProbeAt({category:hold.category,quotaResetAt:hold.quotaResetAt,openedAt:nowUtc,quickReopens:reopens});
    const r=await this.client.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,
      cause_message_id,reason,version,opened_at,quota_reset_at,quota_reset_text,next_probe_at,model,account)
      VALUES($1,$2,$5,'held',$4,$6,$7,$8,1,$9,$10,$11,$12,$3,${account})
      ON CONFLICT (project_id,provider,account) WHERE state='held' DO NOTHING`,
      [this.projectId,hold.id,hold.model,hold.category,hold.provider,hold.causeSessionId,hold.causeMessageId,hold.reason,nowUtc,hold.quotaResetAt,hold.quotaResetText,probeAt]);
    return (r.rowCount??0)>0;
  }
  async releaseProviderHold(holdId:string,expectedVersion:number,actorId:string,reason:string,
    summary:NonNullable<ProviderHold['releaseSummary']>,nowUtc:string):Promise<void>{
    const r=await this.client.query(`UPDATE runtime_provider_hold SET state='released',version=version+1,released_at=$4,released_by=$5,
      release_reason=$6,release_summary=$7::jsonb,next_probe_at=NULL WHERE project_id=$1 AND hold_id=$2 AND version=$3 AND state='held'`,
      [this.projectId,holdId,expectedVersion,nowUtc,actorId,reason,JSON.stringify(summary)]);
    if(!r.rowCount)throw conflict('Provider hold changed or already released');
  }
  async assertStartupAllowed(sessionId:string,kind:'run'|'message',id:string):Promise<void>{
    // A pause starts nothing new for any Session it stops; the message stays queued rather than failing.
    const hold=await this.getHoldOfSession(sessionId);
    if(hold)throw new DomainError('PROVIDER_HELD',providerHeldMessage(hold));
    const gate=await this.lockRecoveryGate(sessionId);
    const profile=await this.getCurrentExecutionProfile(sessionId);
    const permitted=gate.phase==='open'||(kind==='run'&&['retrying','reworking'].includes(gate.phase)&&gate.retryRunId===id)||
      (kind==='message'&&gate.phase==='message_pending'&&gate.resumeMessageId===id);
    // A message saves why it waits, for people to read: the words travel beside the error.
    if(!permitted)throw Object.assign(new DomainError('RECOVERY_BLOCKED','Session recovery gate blocks startup'),
      {held:kind==='message'?await readRecoveryHold(this.client,this.projectId,sessionId):null});
    if(profile?.activationState==='active')return;
    if(kind==='run'&&profile?.activationState==='pending'){
      const existing=await this.client.query('SELECT 1 FROM runtime_run WHERE project_id=$1 AND run_id=$2',
        [this.projectId,id]);
      if(!existing.rows[0])return; // reserve precheck only; dispatch of that persisted Run still waits
    }
    throw new DomainError('PROFILE_NOT_ACTIVE','Execution profile is not confirmed');
  }
}
