import { sessionDispatchHead } from "./session-dispatch-order.js";
import type { PoolClient, QueryResultRow } from "pg";
import type { SessionTarget } from "@evoloop/contracts/session-work";
import type { RateLimitedAttempt, ResumeRefusalReceipt, SessionMessageDispatchGrant, SessionMessageManualStopEvidence, SessionMessageManualStopPreflight, SessionMessageProcessing, SessionMessageRecord, SessionMessageTransaction } from "@evoloop/contracts/session-messages";
import { DomainError } from "@evoloop/contracts/ports";
import { sessionSendBlock } from "@evoloop/contracts/session-messages";
import { preTurnProofSchema } from "@evoloop/contracts/runtime";
import { taskAttentionNoticeCurrent } from "./task-attention.js";
import { isAssignmentNoticeSql } from "./assignment-notices.js";

const iso = (v: Date | string): string => v instanceof Date ? v.toISOString() : v;
const nativeEpoch = (value: unknown): number | null => {
  if (value == null) return null;
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new DomainError('NATIVE_EPOCH_INVALID','Native environment epoch is invalid');
  return result;
};
const message = (r: QueryResultRow): SessionMessageRecord => ({
  projectId:r.project_id,id:r.message_id,operationId:r.operation_id,
  target:r.target_kind==='owned'?{kind:'owned',sessionId:r.session_id}:{kind:'external',linkId:r.link_id},
  ...(r.review_nominator_class && {reviewNominatorClass:r.review_nominator_class}),
  senderActorId:r.sender_actor_id,...(r.sender_origin==='hub'?{senderOrigin:'hub' as const}:{}),content:r.content,
  context:r.context_task_id?{taskId:r.context_task_id,taskRevisionId:r.context_task_revision_id}:null,
  replyToMessageId:r.reply_to_message_id,state:r.state,version:r.version,
  blockedReason:r.blocked_reason??null,
  ...(r.retry_at?{retryAt:iso(r.retry_at)}:{}),
  ...(r.superseded_at?{supersededAt:iso(r.superseded_at),supersededConfirmedAt:r.superseded_confirmed_at?iso(r.superseded_confirmed_at):null}:{}),
  readReceipt:r.receipt_actor_id?{actorId:r.receipt_actor_id,evidence:r.receipt_evidence,at:iso(r.receipt_recorded_at)}:null,
  createdAt:iso(r.created_at),updatedAt:iso(r.updated_at),
});
const processing = (r: QueryResultRow): SessionMessageProcessing => ({
  projectId:r.project_id,id:r.processing_id,messageId:r.message_id,sessionId:r.session_id,
  operationId:r.operation_id,state:r.state,nativeTurnId:r.native_turn_id,response:r.response,
  responseKind:r.response_kind,
  failure:r.failure,failureCategory:r.failure_category??null,readOnlyPolicyFingerprint:r.read_only_policy_fingerprint,receiverActorId:r.receiver_actor_id,
  roleContext:r.role_context??null,nativeStartObservedAt:r.native_start_observed_at?iso(r.native_start_observed_at):null,
  nativeEnvironmentEpoch:nativeEpoch(r.native_environment_epoch),
  preTurnProof:r.pre_turn_proof==null?null:preTurnProofSchema.parse(r.pre_turn_proof),
  interruptOperationId:r.interrupt_operation_id??null,interruptActorId:r.interrupt_actor_id??null,
  interruptReason:r.interrupt_reason??null,
  interruptRequestedAt:r.interrupt_requested_at?iso(r.interrupt_requested_at):null,
  interruptAttemptedAt:r.interrupt_attempted_at?iso(r.interrupt_attempted_at):null,
  version:r.version,startedAt:iso(r.started_at),updatedAt:iso(r.updated_at),
});
const manualStopEvidence = (r: QueryResultRow): SessionMessageManualStopEvidence => ({
  projectId:r.project_id,messageId:r.message_id,processingId:r.processing_id,sessionId:r.session_id,
  nativeTurnId:r.native_turn_id,preflightId:r.preflight_id,operationId:r.operation_id,actorId:r.actor_id,reason:r.reason,
  priorFailure:r.prior_failure,oldCoordinatorPid:r.old_coordinator_pid,oldNativePid:r.old_native_pid,
  oldCoordinatorStartIdentity:r.old_coordinator_start_identity,oldNativeStartIdentity:r.old_native_start_identity,
  exitEvidenceRef:r.exit_evidence_ref,exitEvidenceHash:r.exit_evidence_hash,
  observedNativeStatus:r.observed_native_status,observedThreadStatus:r.observed_thread_status,
  observedItemCount:r.observed_item_count,observedItemIdsHash:r.observed_item_ids_hash,
  recordedAt:iso(r.recorded_at),
});
const manualStopPreflight = (r: QueryResultRow): SessionMessageManualStopPreflight => ({
  projectId:r.project_id,messageId:r.message_id,preflightId:r.preflight_id,
  processingId:r.processing_id,sessionId:r.session_id,nativeTurnId:r.native_turn_id,
  nativeThreadId:r.native_thread_id,messageVersion:r.message_version,processingVersion:r.processing_version,
  host:r.host,capturedByActorId:r.captured_by_actor_id,listenPort:r.listen_port,
  oldCoordinatorPid:r.old_coordinator_pid,oldCoordinatorStartIdentity:r.old_coordinator_start_identity,
  oldNativePid:r.old_native_pid,oldNativeStartIdentity:r.old_native_start_identity,
  preStopEvidenceJson:r.pre_stop_evidence_json,preStopEvidenceHash:r.pre_stop_evidence_hash,
  captureFileRef:r.capture_file_ref,captureFileHash:r.capture_file_hash,capturedAt:iso(r.captured_at),
});
// Use the same line priority for a candidate and for the earlier messages that could hold it back.
function hasSessionLinePriority(message: "m" | "older"): string {
  const head = sessionDispatchHead(`${message}.project_id`, `${message}.session_id`);
  return `(NOT EXISTS (SELECT 1 FROM (${head}) head
      WHERE head.state='starting' OR head.appended_at<=${message}.created_at)
    OR EXISTS (SELECT 1 FROM session_line_entry own
      WHERE own.project_id=${message}.project_id AND own.session_id=${message}.session_id AND own.message_id=${message}.message_id))`;
}

const SELECT_MESSAGE = `SELECT m.*, rr.actor_id AS receipt_actor_id,rr.evidence AS receipt_evidence,
  rr.recorded_at AS receipt_recorded_at FROM session_message m LEFT JOIN LATERAL (
    SELECT actor_id,evidence,recorded_at FROM session_message_read_receipt
    WHERE project_id=m.project_id AND message_id=m.message_id ORDER BY recorded_at LIMIT 1
  ) rr ON true`;

// Disjoint from the project transaction lock. Both participants use the same message key.
export const messageDispatchKey = "hashtextextended('session-message-dispatch:' || $1::text || ':' || $2::text, 0)";

export class PgSessionMessages implements SessionMessageTransaction {
  constructor(private readonly client:PoolClient,private readonly projectId:string){}
  async tryLockMessageHistory(messageId:string):Promise<boolean>{
    const result=await this.client.query(`SELECT pg_try_advisory_xact_lock(${messageDispatchKey}) AS acquired`,[this.projectId,messageId]);
    return result.rows[0].acquired;
  }
  private scope(projectId:string){if(projectId!==this.projectId)throw new DomainError('PROJECT_SCOPE','message belongs to another project');}
  async assertCurrentConnectorSource(messageId:string,
    grant:NonNullable<SessionMessageDispatchGrant['connector']>):Promise<void>{
    // Preflight uses a read-only transaction; native-start admission calls this
    // again in a write transaction and holds row locks through the state change.
    const mode=await this.client.query('SHOW transaction_read_only');
    const lock=mode.rows[0]?.transaction_read_only==='on'?'':' FOR SHARE OF l,r,m,s';
    const result=await this.client.query(`SELECT l.*,r.mode AS route_mode,r.state AS route_state,r.version AS current_route_version,
      r.owner AS current_owner,r.epoch AS current_epoch,r.session_ref AS current_session_ref,
      r.policy_hash AS current_policy_hash,r.target_session_id,r.target_thread_id,
      r.target_actor_id,r.sender_actor_id,
      r.provider AS current_provider,r.connection_id AS current_connection_id,
      r.conversation_id AS current_conversation_id,
      m.operation_id AS current_message_operation_id,m.session_id AS current_message_session_id,
      m.sender_actor_id AS current_message_sender_id,
      s.state AS session_state,s.actor_id AS session_actor_id,s.native_thread_id,s.native_session_id,
      s.sandbox,s.approval_policy,s.authorization_scope,
      p.activation_state,p.revision_id,p.active_revision_id,
      pr.sandbox AS profile_sandbox,pr.approval_policy AS profile_approval,
      pr.authorization_scope AS profile_scope
      FROM connector_message_link l
      JOIN connector_route r ON r.project_id=l.project_id AND r.binding_id=l.binding_id
      JOIN session_message m ON m.project_id=l.project_id AND m.message_id=l.message_id
      JOIN runtime_session s ON s.project_id=r.project_id AND s.session_id=r.target_session_id
      LEFT JOIN session_execution_profile p ON p.project_id=s.project_id AND p.session_id=s.session_id
      LEFT JOIN session_execution_profile_revision pr ON pr.project_id=p.project_id
        AND pr.session_id=p.session_id AND pr.revision_id=p.revision_id
      WHERE l.project_id=$1 AND l.message_id=$2${lock}`,
      [this.projectId,messageId]);
    const row=result.rows[0];
    if(!row || row.binding_id!==grant.bindingId || row.route_version!==grant.routeVersion ||
      row.route_epoch!==grant.epoch || row.route_policy_hash!==grant.policyHash ||
      row.route_mode!=='standard' || grant.mode!=='standard' ||
      !['active','paused','disabled'].includes(row.route_state) ||
      row.current_owner!==row.route_owner || row.current_epoch!==row.route_epoch ||
      row.current_session_ref!==row.route_session_ref ||
      row.current_policy_hash!==row.route_policy_hash ||
      row.current_provider!==row.provider || row.current_connection_id!==row.connection_id ||
      row.current_conversation_id!==row.conversation_id ||
      row.current_message_operation_id!==row.message_operation_id ||
      row.current_message_session_id!==row.target_session_id ||
      row.current_message_sender_id!==row.sender_actor_id ||
      row.session_state!=='ready' || !row.native_thread_id || !row.native_session_id ||
      row.native_thread_id!==row.target_thread_id ||
      row.sandbox!=='danger-full-access' || row.approval_policy!=='never' ||
      !row.authorization_scope ||
      row.activation_state!=='active' || row.revision_id!==row.active_revision_id ||
      row.profile_sandbox!==row.sandbox || row.profile_approval!==row.approval_policy ||
      row.profile_scope!==row.authorization_scope)
      throw new DomainError('CONNECTOR_SOURCE_STALE','Exact standard connector source or receiver changed');
    if(lock){
      const profile=await this.client.query(`SELECT p.revision_id,p.active_revision_id,p.activation_state,
        pr.sandbox,pr.approval_policy,pr.authorization_scope
        FROM session_execution_profile p JOIN session_execution_profile_revision pr
          ON pr.project_id=p.project_id AND pr.session_id=p.session_id AND pr.revision_id=p.revision_id
        WHERE p.project_id=$1 AND p.session_id=$2 FOR SHARE OF p,pr`,
        [this.projectId,row.target_session_id]);
      const current=profile.rows[0];
      if(!current || current.revision_id!==row.revision_id ||
        current.active_revision_id!==row.active_revision_id ||
        current.activation_state!=='active' || current.sandbox!==row.sandbox ||
        current.approval_policy!==row.approval_policy ||
        current.authorization_scope!==row.authorization_scope)
        throw new DomainError('CONNECTOR_SOURCE_STALE','Standard receiver profile changed');
    }
  }
  private async readMessages(rows: QueryResultRow[]): Promise<SessionMessageRecord[]> {
    const records = rows.map(message);
    const candidates = records.filter(m => m.context && m.target.kind === 'owned' &&
      !m.senderOrigin && m.content.includes('要求架构审核'));
    if (!candidates.length) return records;

    // Historical upgrade fixtures can read messages before migration 181.
    const schema = await this.client.query(
      "SELECT to_regclass(format('%I.session_message_review_nomination', current_schema())) AS nominations");
    if (!schema.rows[0].nominations) return records;
    const facts = await this.client.query<{message_id: string; nominator_class: 'leader' | 'requirements'}>(
      'SELECT message_id,nominator_class FROM session_message_review_nomination WHERE project_id=$1 AND message_id=ANY($2::uuid[])',
      [this.projectId, candidates.map(m => m.id)]);
    const classes = new Map(facts.rows.map(f => [f.message_id, f.nominator_class]));
    for (const candidate of candidates) {
      const nomination = classes.get(candidate.id);
      if (nomination) candidate.reviewNominatorClass = nomination;
    }
    return records;
  }
  async getSessionMessage(id:string):Promise<SessionMessageRecord|null>{
    const r=await this.client.query(`${SELECT_MESSAGE} WHERE m.project_id=$1 AND m.message_id=$2`,[this.projectId,id]);
    return (await this.readMessages(r.rows))[0] ?? null;
  }
  async getSessionMessages(ids:string[]):Promise<SessionMessageRecord[]>{
    const unique=[...new Set(ids)];
    if(unique.length>100)throw new RangeError('message source page exceeds 100');
    if(!unique.length)return[];
    const r=await this.client.query(`${SELECT_MESSAGE} WHERE m.project_id=$1 AND m.message_id=ANY($2::uuid[])`,[this.projectId,unique]);
    return this.readMessages(r.rows);
  }
  async listSessionMessages(target:SessionTarget,limit:number,cursor?:string):Promise<{items:SessionMessageRecord[];nextCursor:string|null}>{
    if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError('message limit must be 1..100');
    const key=target.kind==='owned'?'session_id':'link_id'; const value=target.kind==='owned'?target.sessionId:target.linkId;
    const r=await this.client.query(`${SELECT_MESSAGE} WHERE m.project_id=$1 AND m.target_kind=$2 AND m.${key}=$3
      AND ($4::uuid IS NULL OR (m.created_at,m.message_id)<(SELECT created_at,message_id FROM session_message WHERE project_id=$1 AND message_id=$4))
      ORDER BY m.created_at DESC,m.message_id DESC LIMIT $5`,[this.projectId,target.kind,value,cursor??null,limit+1]);
    const rows=r.rows.slice(0,limit);return{items:await this.readMessages(rows),nextCursor:r.rows.length>limit?rows.at(-1)!.message_id:null};
  }
  async listPendingSessionMessages(limit:number,offset=0):Promise<SessionMessageRecord[]>{
    if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError('message limit must be 1..100');
    if(!Number.isSafeInteger(offset)||offset<0)throw new RangeError('message offset must be a nonnegative safe integer');
    const r=await this.client.query(`${SELECT_MESSAGE} WHERE m.project_id=$1 AND m.target_kind='owned'
      AND m.state IN ('queued','processing','unknown')
      -- A message a Run stop superseded waits for its sender (cancel or confirm); it is not delivered and does not hold the line.
      AND (m.superseded_at IS NULL OR m.superseded_confirmed_at IS NOT NULL OR m.state<>'queued')
      -- Fair with the Session line: compare only to its actual head, with the entry winning ties.
      -- Its own confirmation request is exempt.
      AND (m.state<>'queued' OR ${hasSessionLinePriority("m")})
      -- A message whose interjection is being sent or not yet known must not also be delivered as a new Turn; a refused interjection lets it go on.
      AND (m.state<>'queued' OR NOT EXISTS(SELECT 1 FROM session_direct_input di WHERE di.project_id=m.project_id
        AND di.from_message_id=m.message_id AND di.state IN ('attempted','unknown')))
      AND (m.state<>'queued' OR (NOT EXISTS(SELECT 1 FROM session_message_processing busy
          WHERE busy.project_id=m.project_id AND busy.session_id=m.session_id AND busy.state IN ('dispatching','running','unknown'))
        AND NOT EXISTS(SELECT 1 FROM session_message older WHERE older.project_id=m.project_id
          AND older.session_id=m.session_id AND older.state='queued'
          -- A message that cannot be delivered yet however long it waits does not hold the line behind it: it stays queued (and visible, with its
          -- reason) and is looked at again each pass. Three reasons: its sender's grant is missing; its acceptance arrangement waits for the publication
          -- it names (PUBLICATION_PENDING:); its acceptance arrangement is blocked (ACCEPTANCE_RELAY_BLOCKED:, defect 0fd4a99b).
          -- Likewise words whose picture or file is gone, or whose picture the engine does not take: they wait for their sender to withdraw them.
          AND (older.blocked_reason IS NULL OR (older.blocked_reason NOT LIKE 'MESSAGE_GRANT_MISSING:%'
            AND older.blocked_reason NOT LIKE 'PUBLICATION_PENDING:%' AND older.blocked_reason NOT LIKE 'ACCEPTANCE_RELAY_BLOCKED:%'
            AND older.blocked_reason NOT LIKE 'MEDIA_NOT_STORED:%' AND older.blocked_reason NOT LIKE 'IMAGE_INPUT_UNSUPPORTED:%'
            -- An assignment notice is sent by the system for the assigner: when the assigner's execution grant or message budget
            -- stops it, it must not hold back what the customer says after it.
            AND NOT ((older.blocked_reason LIKE 'EXECUTION_PROFILE_NOT_ALLOWED:%' OR older.blocked_reason LIKE 'MESSAGE_BUDGET_EXHAUSTED:%')
              AND ${isAssignmentNoticeSql("older")})))
          AND (older.superseded_at IS NULL OR older.superseded_confirmed_at IS NOT NULL)
          AND ${hasSessionLinePriority("older")}
          AND (older.created_at,older.message_id)<(m.created_at,m.message_id))))
      ORDER BY CASE WHEN m.state IN ('processing','unknown') THEN 0 ELSE 1 END,
        CASE WHEN m.blocked_reason IS NULL THEN 0 ELSE 1 END,m.created_at,m.message_id LIMIT $2 OFFSET $3`,[this.projectId,limit,offset]);
    return this.readMessages(r.rows);
  }
  async getSessionMessageProcessing(messageId:string):Promise<SessionMessageProcessing|null>{
    const r=await this.client.query('SELECT * FROM session_message_processing WHERE project_id=$1 AND message_id=$2',[this.projectId,messageId]);
    return r.rows[0]?processing(r.rows[0]):null;
  }
  async getSessionMessageManualStopEvidence(messageId:string):Promise<SessionMessageManualStopEvidence|null>{
    const r=await this.client.query('SELECT * FROM session_message_manual_stop_evidence WHERE project_id=$1 AND message_id=$2',
      [this.projectId,messageId]);
    return r.rows[0]?manualStopEvidence(r.rows[0]):null;
  }
  async getSessionMessageManualStopPreflight(messageId:string):Promise<SessionMessageManualStopPreflight|null>{
    const r=await this.client.query('SELECT * FROM session_message_manual_stop_preflight WHERE project_id=$1 AND message_id=$2',
      [this.projectId,messageId]);
    return r.rows[0]?manualStopPreflight(r.rows[0]):null;
  }
  async listSessionMessageProcessing(messageIds:string[]):Promise<SessionMessageProcessing[]>{
    const ids=[...new Set(messageIds)];
    if(!ids.length)return[];
    const r=await this.client.query('SELECT * FROM session_message_processing WHERE project_id=$1 AND message_id=ANY($2::uuid[]) ORDER BY started_at,processing_id',
      [this.projectId,ids]);
    return r.rows.map(processing);
  }
  async countSessionMessageTurns(sessionId:string,senderActorId:string):Promise<number>{
    const r=await this.client.query(`SELECT count(*)::integer AS count FROM session_message_processing p
      JOIN session_message m ON m.project_id=p.project_id AND m.message_id=p.message_id
      WHERE p.project_id=$1 AND p.session_id=$2 AND m.sender_actor_id=$3
        AND NOT (p.state='failed' AND p.native_turn_id IS NULL)`,[this.projectId,sessionId,senderActorId]);
    return r.rows[0]?.count??0;
  }
  async mustYieldBusiness(sessionId:string):Promise<boolean>{
    const r=await this.client.query('SELECT must_yield_business FROM session_message_schedule WHERE project_id=$1 AND session_id=$2',[this.projectId,sessionId]);
    return r.rows[0]?.must_yield_business===true;
  }
  async hasActiveSessionMessage(sessionId:string):Promise<boolean>{
    const r=await this.client.query(`SELECT 1 FROM session_message_processing WHERE project_id=$1 AND session_id=$2
      AND state IN ('dispatching','running','unknown') LIMIT 1`,[this.projectId,sessionId]);
    return !!r.rows[0];
  }
  async insertSessionMessage(v:SessionMessageRecord):Promise<void>{
    this.scope(v.projectId);
    if(v.target.kind==='owned'){
      // Serialize posting with close after the command's earlier ready read.
      const session=await this.client.query('SELECT state FROM runtime_session WHERE project_id=$1 AND session_id=$2 FOR UPDATE',
        [this.projectId,v.target.sessionId]);
      if(session.rows[0]?.state!=='ready')throw new DomainError('SESSION_NOT_READY',sessionSendBlock(session.rows[0]?.state)?.reason??'owned recipient must be a ready Session');
    }
    // The ordinary entry never reuses the ID of a direct input that was not refused: that input is already inserted, started or
    // of unknown outcome, and a message under the same ID would send the same text a second time.
    // One operation ID is one intent too (the direct-input reserve compares it the same way): a message under another ID but the operation of a
    // live direct input is the same text entering the Leader a second time.
    const direct=await this.client.query(`SELECT input_id,state,context_task_id,context_task_revision_id,sender_origin FROM session_direct_input WHERE project_id=$1 AND (input_id=$2 OR operation_id=$3)`,[v.projectId,v.id,v.operationId]);
    const live=direct.rows.find(row=>row.state!=='rejected');
    if(live)
      throw new DomainError('INPUT_ID_IS_DIRECT_INPUT',live.input_id===v.id
        ?`this ID is already a direct input (state ${live.state}); read it by its input ID instead of queueing the text again`
        :`this operation ID already belongs to a direct input (${live.input_id}, state ${live.state}); read that input instead of queueing the same text again under another message ID`);
    if (direct.rows.some(row => row.context_task_id !== (v.context?.taskId ?? null) ||
        row.context_task_revision_id !== (v.context?.taskRevisionId ?? null) || row.sender_origin !== (v.senderOrigin ?? null)))
      throw new DomainError("INPUT_ID_CONFLICT","Queued input must retain the original Task context and sender origin");
    if (v.reviewNominatorClass) {
      if (v.target.kind !== 'owned' || v.senderOrigin || !v.context)
        throw new DomainError('INVALID_REVIEW_NOMINATION', 'A nomination requires a local sender, owned recipient and fixed Task context');
      // This insert also creates the original message, under its existing locks and constraints.
      await this.client.query(`INSERT INTO session_message_review_nomination
        (project_id,message_id,operation_id,nominator_class,sender_actor_id,session_id,
         context_task_id,context_task_revision_id,content,reply_to_message_id,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [v.projectId,v.id,v.operationId,v.reviewNominatorClass,v.senderActorId,v.target.sessionId,
         v.context.taskId,v.context.taskRevisionId,v.content,v.replyToMessageId,v.createdAt]);
      return;
    }
    const values = [v.projectId,v.id,v.operationId,v.target.kind,v.target.kind==='owned'?v.target.sessionId:null,
      v.target.kind==='external'?v.target.linkId:null,v.senderActorId,v.senderOrigin==='hub'?'hub':null,v.content,
      v.context?.taskId??null,v.context?.taskRevisionId??null,v.replyToMessageId,v.state,v.version,v.createdAt,v.updatedAt];
    await this.client.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,link_id,
      sender_actor_id,sender_origin,content,context_task_id,context_task_revision_id,reply_to_message_id,state,version,
      created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`, values);
  }
  async updateSessionMessage(v:SessionMessageRecord,expectedVersion:number):Promise<void>{
    this.scope(v.projectId);const r=await this.client.query(`UPDATE session_message SET state=$3,version=$4,updated_at=GREATEST(updated_at,$5),blocked_reason=$7
      WHERE project_id=$1 AND message_id=$2 AND version=$6`,[v.projectId,v.id,v.state,v.version,v.updatedAt,expectedVersion,v.blockedReason]);
    if(!r.rowCount)throw new DomainError('VERSION_CONFLICT','message changed',(await this.getSessionMessage(v.id))?.version);
  }
  async countRateLimitedAttempts(messageId:string):Promise<number>{
    const r=await this.client.query('SELECT count(*)::int AS n FROM session_message_rate_limited_attempt WHERE project_id=$1 AND message_id=$2',[this.projectId,messageId]);
    return r.rows[0].n;
  }
  async requeueRateLimitedMessage(m:SessionMessageRecord,p:SessionMessageProcessing,attempt:RateLimitedAttempt):Promise<boolean>{
    this.scope(m.projectId);
    const archived=await this.client.query(`INSERT INTO session_message_rate_limited_attempt(project_id,message_id,attempt,message_version,
        processing_id,operation_id,session_id,native_turn_id,failure_category,failure,started_at,failed_at,retry_at,processing)
      SELECT p.project_id,p.message_id,(SELECT count(*)+1 FROM session_message_rate_limited_attempt a WHERE a.project_id=$1 AND a.message_id=$2),
        $4,p.processing_id,p.operation_id,p.session_id,p.native_turn_id,$6,$7,p.started_at,$8,$9,to_jsonb(p)
      FROM session_message_processing p WHERE p.project_id=$1 AND p.message_id=$2 AND p.processing_id=$3 AND p.version=$5
        AND p.state='running' AND p.native_turn_id IS NOT NULL
        -- These keep pointing at the processing as evidence, so it stays and the message fails as before.
        AND NOT EXISTS(SELECT 1 FROM session_direct_input d WHERE d.project_id=$1 AND d.mode='start' AND d.source_id=$2)
        AND NOT EXISTS(SELECT 1 FROM session_message_resume_attempt r WHERE r.project_id=$1 AND r.processing_id=$3)
        AND NOT EXISTS(SELECT 1 FROM session_message_manual_stop_preflight s WHERE s.project_id=$1 AND s.processing_id=$3)`,
      [this.projectId,m.id,p.id,m.version,p.version,attempt.category,attempt.failure,attempt.failedAt,attempt.retryAt]);
    if(!archived.rowCount)return false;
    await this.client.query('DELETE FROM session_message_processing WHERE project_id=$1 AND processing_id=$2',[this.projectId,p.id]);
    const queued=await this.client.query(`UPDATE session_message SET state='queued',blocked_reason=$4,retry_at=$5,version=version+1,
      updated_at=GREATEST(updated_at,$6) WHERE project_id=$1 AND message_id=$2 AND version=$3`,
      [this.projectId,m.id,m.version,attempt.blockedReason,attempt.retryAt,attempt.failedAt]);
    if(!queued.rowCount)throw new DomainError('VERSION_CONFLICT','message changed');
    return true;
  }
  async recordResumeRefusal(processing:SessionMessageProcessing,receipt:ResumeRefusalReceipt):Promise<boolean>{
    this.scope(processing.projectId);
    const result=await this.client.query(`INSERT INTO session_message_resume_attempt
      (project_id,processing_id,operation_id,attempt,connection_id,request_id,input_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [this.projectId,processing.id,processing.operationId,receipt.attempt,receipt.connectionId,receipt.requestId,receipt.inputHash]);
    return result.rowCount===1;
  }
  async insertSessionMessageProcessing(v:SessionMessageProcessing):Promise<void>{
    this.scope(v.projectId);
    if(!v.readOnlyPolicyFingerprint||!/^[a-f0-9]{64}$/.test(v.readOnlyPolicyFingerprint))
      throw new DomainError('POLICY_PROOF_MISSING','native Session execution admission policy proof is required');
    if(!v.receiverActorId?.trim())throw new DomainError('MESSAGE_RECIPIENT','actual receiving actor is required');
    try {
      await this.client.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,response,response_kind,failure,read_only_policy_fingerprint,version,started_at,updated_at,role_context)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,[v.projectId,v.id,v.messageId,v.sessionId,v.operationId,v.receiverActorId,v.state,v.nativeTurnId,v.response,v.responseKind,v.failure,v.readOnlyPolicyFingerprint,v.version,v.startedAt,v.updatedAt,v.roleContext??null]);
    } catch (error) {
      if ((error as {constraint?:string}).constraint === 'acceptance_source_current')
        throw new DomainError('ACCEPTANCE_SOURCE_SUPERSEDED','Acceptance Delivery or arrangement changed before message start');
      throw error;
    }
  }
  async updateSessionMessageProcessing(v:SessionMessageProcessing,expectedVersion:number):Promise<void>{
    this.scope(v.projectId);const r=await this.client.query(`UPDATE session_message_processing SET state=$3,native_turn_id=$4,response=$5,response_kind=$16,failure=$6,version=$7,updated_at=$8,
      interrupt_operation_id=$10,interrupt_actor_id=$11,interrupt_reason=$12,interrupt_requested_at=$13,pre_turn_proof=$14::jsonb,failure_category=$15,native_start_observed_at=$17
      WHERE project_id=$1 AND processing_id=$2 AND version=$9`,[v.projectId,v.id,v.state,v.nativeTurnId,v.response,v.failure,v.version,v.updatedAt,expectedVersion,
      v.interruptOperationId??null,v.interruptActorId??null,v.interruptReason??null,v.interruptRequestedAt??null,
      v.preTurnProof?JSON.stringify(preTurnProofSchema.parse(v.preTurnProof)):null,v.failureCategory??null,v.responseKind,v.nativeStartObservedAt??null]);
    if(!r.rowCount)throw new DomainError('VERSION_CONFLICT','message processing changed');
  }
  async insertSessionMessageManualStopEvidence(v:SessionMessageManualStopEvidence):Promise<void>{
    this.scope(v.projectId);
    await this.client.query(`INSERT INTO session_message_manual_stop_evidence(project_id,message_id,processing_id,session_id,
      native_turn_id,operation_id,actor_id,reason,prior_failure,old_coordinator_pid,old_native_pid,
      old_coordinator_start_identity,old_native_start_identity,
      exit_evidence_ref,exit_evidence_hash,observed_native_status,observed_thread_status,observed_item_count,
      observed_item_ids_hash,recorded_at,preflight_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [v.projectId,v.messageId,v.processingId,v.sessionId,v.nativeTurnId,v.operationId,v.actorId,v.reason,
        v.priorFailure,v.oldCoordinatorPid,v.oldNativePid,v.oldCoordinatorStartIdentity,v.oldNativeStartIdentity,
        v.exitEvidenceRef,v.exitEvidenceHash,
        v.observedNativeStatus,v.observedThreadStatus,v.observedItemCount,v.observedItemIdsHash,v.recordedAt,
        v.preflightId]);
  }
  async markSessionMessageInterruptAttempted(messageId:string,operationId:string,expectedVersion:number,at:string):Promise<boolean>{
    const r=await this.client.query(`UPDATE session_message_processing SET interrupt_attempted_at=$5,version=version+1,updated_at=$5
      WHERE project_id=$1 AND message_id=$2 AND interrupt_operation_id=$3 AND version=$4
      AND interrupt_attempted_at IS NULL AND state IN ('running','unknown')`,
      [this.projectId,messageId,operationId,expectedVersion,at]);
    return !!r.rowCount;
  }
  async insertSessionMessageReadReceipt(messageId:string,actorId:string,evidence:string,at:string):Promise<void>{
    await this.client.query(`INSERT INTO session_message_read_receipt(project_id,message_id,actor_id,evidence,recorded_at)
      VALUES($1,$2,$3,$4,$5)`,[this.projectId,messageId,actorId,evidence,at]);
  }
  async setSessionMessageBlockedReason(messageId:string,reason:string|null):Promise<void>{
    await this.client.query("UPDATE session_message SET blocked_reason=$3,version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2 AND state='queued' AND blocked_reason IS DISTINCT FROM $3 AND (superseded_at IS NULL OR superseded_confirmed_at IS NOT NULL)",[this.projectId,messageId,reason?.slice(0,4000)??null]);
  }
  async confirmSessionMessageSuperseded(messageId:string,actorId:string,at:string):Promise<void>{
    const r=await this.client.query("UPDATE session_message SET superseded_confirmed_at=$3,superseded_confirmed_by=$4,blocked_reason=NULL,version=version+1,updated_at=GREATEST(updated_at,$3) WHERE project_id=$1 AND message_id=$2 AND state='queued' AND superseded_at IS NOT NULL AND superseded_confirmed_at IS NULL",[this.projectId,messageId,at,actorId]);
    if(!r.rowCount)throw new DomainError('NOT_SUPERSEDED','the message is not a queued, unconfirmed superseded message');
  }
  async markSessionMessageSettled(sessionId:string,messageId:string,at:string):Promise<void>{
    await this.client.query(`INSERT INTO session_message_schedule(project_id,session_id,must_yield_business,last_message_id,updated_at)
      VALUES($1,$2,true,$3,$4) ON CONFLICT(project_id,session_id) DO UPDATE
      SET must_yield_business=true,last_message_id=$3,updated_at=$4`,[this.projectId,sessionId,messageId,at]);
  }
  async assertSessionVacant(sessionId:string,includeQueued=false):Promise<void>{
    await this.client.query('SELECT session_id FROM runtime_session WHERE project_id=$1 AND session_id=$2 FOR UPDATE',[this.projectId,sessionId]);
    const r=await this.client.query(`SELECT EXISTS(SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2
      AND state IN ('requested','dispatching','running','unknown')) OR EXISTS(SELECT 1 FROM session_message_processing
      WHERE project_id=$1 AND session_id=$2 AND state IN ('dispatching','running','unknown'))
      OR ($3::boolean AND EXISTS(SELECT 1 FROM session_message WHERE project_id=$1 AND session_id=$2
        AND target_kind='owned' AND state='queued')) AS occupied`,[this.projectId,sessionId,includeQueued]);
    if(r.rows[0]?.occupied)throw new DomainError('SESSION_BUSY','Session has an active or unresolved turn');
  }
  async assertCurrentLeaderSource(messageId:string):Promise<void>{
    const source=await this.client.query(`SELECT task_id,task_revision_id,state,kind,notice_id FROM leader_result_notice
      WHERE project_id=$1 AND message_id=$2 AND kind IN ('task_todo','task_attention')`,[this.projectId,messageId]);
    if(!source.rows[0])return;
    const notice=source.rows[0];
    if(notice.kind==='task_attention'){
      const state=await taskAttentionNoticeCurrent(this.client,this.projectId,notice.notice_id);
      if(notice.state!=='linked'||state!=='current')
        throw new DomainError(state==='unknown'?'ATTENTION_SOURCE_UNKNOWN':'ATTENTION_SOURCE_EXPIRED',
          state==='unknown'?'Attention source observation is temporarily unknown':'Fixed attention source is no longer current');
      return;
    }
    const task=await this.client.query(`SELECT state,current_revision_id FROM task
      WHERE project_id=$1 AND task_id=$2 FOR UPDATE`,[this.projectId,notice.task_id]);
    const current=task.rows[0];
    if(notice.state!=='linked'||!current||current.state!=='todo'||
      current.current_revision_id!==notice.task_revision_id)
      throw new DomainError('TODO_SOURCE_SUPERSEDED','Fixed Leader todo is no longer current');
    const assignment=await this.client.query(`SELECT 1 FROM task_session_assignment
      WHERE project_id=$1 AND task_id=$2 AND task_revision_id=$3 AND state<>'released' LIMIT 1`,
      [this.projectId,notice.task_id,notice.task_revision_id]);
    if(assignment.rows[0])throw new DomainError('TODO_SOURCE_SUPERSEDED','Fixed Leader todo is already assigned');
  }
}
