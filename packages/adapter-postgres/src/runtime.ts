import type { PoolClient, QueryResultRow } from "pg";
import type { RuntimeRecordEvent, RuntimeRunRecord, RuntimeSessionRecord } from "@evoloop/contracts";
import { preTurnProofSchema } from "@evoloop/contracts/runtime";
import { DomainError, type PreTurnReviewDecision } from "@evoloop/contracts/ports";

const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
const nativeEpoch = (value: unknown): number | null => {
  if (value == null) return null;
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new DomainError("NATIVE_EPOCH_INVALID", "Native environment epoch is invalid");
  return result;
};
const limit = 10_000;
const bounded = <T>(items: T[], label: string): T[] => {
  if (items.length > limit) throw new DomainError("RESULT_TOO_LARGE", `${label} exceeds ${limit}`);
  return items;
};
const session = (r: QueryResultRow): RuntimeSessionRecord => ({
  projectId: r.project_id, id: r.session_id, roleId: r.role_id, cwd: r.cwd,
  authorizationScope: r.authorization_scope, model: r.model, sandbox: r.sandbox,
  observedModel:r.observed_model??null,observedProvider:r.observed_provider??null,
  ...(r.actual_model?{actualModel:r.actual_model,actualModelAt:iso(r.actual_model_at)}:{}),
  // Codex is the implicit provider (sessionProvider); only another provider is carried explicitly.
  ...(r.runtime_provider && r.runtime_provider !== "codex" ? { runtimeProvider: r.runtime_provider } : {}),
  approvalPolicy: r.approval_policy, state: r.state, version: r.version,
  nativeThreadId: r.native_thread_id, nativeSessionId: r.native_session_id,
  operationId: r.operation_id, actorId: r.actor_id,
  nativeEnvironmentEpoch: nativeEpoch(r.native_environment_epoch),
  closeOperationId: r.close_operation_id ?? null,
  closeAttemptedAt: r.close_attempted_at ? iso(r.close_attempted_at) : null,
  closeVerifiedAt: r.close_verified_at ? iso(r.close_verified_at) : null,
  createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  executionProfile: r.profile_revision ? {
    revision: { projectId:r.project_id,sessionId:r.session_id,revisionId:r.profile_revision.revision_id,
      version:r.profile_revision.version,previousRevisionId:r.profile_revision.previous_revision_id,
      model:r.profile_revision.model,...(r.profile_revision.reasoning_effort?{reasoningEffort:r.profile_revision.reasoning_effort}:{}),
      sandbox:r.profile_revision.sandbox,approvalPolicy:r.profile_revision.approval_policy,
      cwd:r.profile_revision.cwd,authorizationScope:r.profile_revision.authorization_scope,
      provenance:r.profile_revision.provenance,operationId:r.profile_revision.operation_id,actorId:r.profile_revision.actor_id,
      reason:r.profile_revision.reason,evidenceRef:r.profile_revision.evidence_ref,
      createdAt:iso(r.profile_revision.created_at) },
    activationState:r.profile_activation_state,activeRevisionId:r.profile_active_revision_id,
    activeModel:r.profile_active_model,activeReasoningEffort:r.profile_active_reasoning_effort,
    ...(r.profile_earlier_models?.length?{earlierModels:r.profile_earlier_models}:{}),
    activationOperationId:r.profile_activation_operation_id,
    attemptedAt:r.profile_attempted_at?iso(r.profile_attempted_at):null,
    activationEvidence:r.profile_activation_evidence,
  } : null,
});
const run = (r: QueryResultRow): RuntimeRunRecord => ({
  projectId: r.project_id, id: r.run_id, taskId: r.task_id,
  taskRevisionId: r.task_revision_id, basisSetId: r.basis_set_id,
  sessionId: r.session_id, operationId: r.operation_id,
  input: r.input, inputHash: r.input_hash, state: r.state, version: r.version,
  nativeTurnId: r.native_turn_id, interruptRequested: r.interrupt_requested,
  ...(r.stop_requested_at ? { stopRequestedAt: iso(r.stop_requested_at), stopReason: r.stop_reason, stopRequestedBy: r.stop_requested_by } : {}),
  nativeEnvironmentEpoch: nativeEpoch(r.native_environment_epoch),
  ...(r.failure_category ? { failureCategory: r.failure_category } : {}),
  resultSummary: r.result_summary, actorId: r.actor_id,
  createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  ...(r.usage ? { usage: r.usage } : {}),
  ...(r.cost_usd != null ? { costUsd: Number(r.cost_usd) } : {}),
  ...(r.actual ? { actual: r.actual } : {}),
  evaluationBinding: r.evaluation_id ? {
    evaluationId: r.evaluation_id, revisionId: r.evaluation_revision_id, caseId: r.evaluation_case_id,
    conditionId: r.evaluation_condition_id, sourceTaskRevisionId: r.evaluation_source_task_revision_id,
    actualTaskRevisionId: r.evaluation_actual_task_revision_id, attemptId: r.evaluation_attempt_id,
  } : null,
  evaluationPacket: r.evaluation_packet ?? null,
  executionProfile: r.execution_profile_snapshot ?? null,
  preTurnProof: r.pre_turn_proof == null ? null : preTurnProofSchema.parse(r.pre_turn_proof),
});
const event = (r: QueryResultRow): RuntimeRecordEvent => ({
  projectId: r.project_id, id: r.event_id, runId: r.run_id, sessionId: r.session_id,
  kind: r.kind, detail: r.detail, nativeTurnId: r.native_turn_id,
  cursor: r.cursor, itemsDigest: r.items_digest,
  actorId: r.actor_id, createdAt: iso(r.created_at),
});

export class PgRuntimeStore {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}

  private scope(projectId: string): void {
    if (projectId !== this.projectId) throw new DomainError("PROJECT_SCOPE", "runtime record belongs to another project");
  }
  async getRuntimeSession(id: string): Promise<RuntimeSessionRecord | null> {
    const result = await this.client.query(`${this.sessionProjection()} WHERE s.project_id=$1 AND s.session_id=$2`, [this.projectId, id]);
    return result.rows[0] ? session(result.rows[0]) : null;
  }
  async listRuntimeSessions(): Promise<RuntimeSessionRecord[]> {
    const result = await this.client.query(`${this.sessionProjection()} WHERE s.project_id=$1 ORDER BY s.created_at,s.session_id LIMIT $2`, [this.projectId, limit + 1]);
    return bounded(result.rows.map(session), "runtime sessions");
  }
  private sessionProjection():string {return `SELECT s.*,am.model AS actual_model,am.observed_at AS actual_model_at,to_jsonb(p) AS profile_revision,
    h.activation_state AS profile_activation_state,h.active_revision_id AS profile_active_revision_id,
    active.model AS profile_active_model,active.reasoning_effort AS profile_active_reasoning_effort,
    h.activation_operation_id AS profile_activation_operation_id,h.attempted_at AS profile_attempted_at,
    h.activation_evidence AS profile_activation_evidence,
    CASE WHEN p.version>1 AND h.activation_state='active' THEN ARRAY(SELECT r.model FROM session_execution_profile_revision r
      WHERE r.project_id=s.project_id AND r.session_id=s.session_id AND r.version<p.version AND r.model<>p.model
        AND r.version>=COALESCE((SELECT max(b.version) FROM session_execution_profile_revision b WHERE b.project_id=s.project_id AND b.session_id=s.session_id
          AND b.created_at<=GREATEST(
            (SELECT max(t.started_at) FROM session_message_processing t WHERE t.project_id=s.project_id AND t.session_id=s.session_id AND t.native_turn_id IS NOT NULL),
            (SELECT max(t.created_at) FROM runtime_run t WHERE t.project_id=s.project_id AND t.session_id=s.session_id AND t.native_turn_id IS NOT NULL))),1)
      GROUP BY r.model ORDER BY min(r.version)) END AS profile_earlier_models
    FROM runtime_session s LEFT JOIN runtime_session_actual_model am ON am.project_id=s.project_id AND am.session_id=s.session_id
    LEFT JOIN session_execution_profile h ON h.project_id=s.project_id AND h.session_id=s.session_id
    LEFT JOIN session_execution_profile_revision p ON p.project_id=h.project_id AND p.session_id=h.session_id AND p.revision_id=h.revision_id
    LEFT JOIN session_execution_profile_revision active ON active.project_id=h.project_id AND active.session_id=h.session_id
      AND active.revision_id=h.active_revision_id`;}
  async getRuntimeRun(id: string): Promise<RuntimeRunRecord | null> {
    const result = await this.client.query("SELECT * FROM runtime_run WHERE project_id=$1 AND run_id=$2", [this.projectId, id]);
    return result.rows[0] ? run(result.rows[0]) : null;
  }
  async listRuntimeRuns(taskId?: string): Promise<RuntimeRunRecord[]> {
    const result = await this.client.query("SELECT * FROM runtime_run WHERE project_id=$1 AND ($2::uuid IS NULL OR task_id=$2::uuid) ORDER BY created_at,run_id LIMIT $3", [this.projectId, taskId ?? null, limit + 1]);
    return bounded(result.rows.map(run), "runtime runs");
  }
  async listRuntimeEvents(runId: string): Promise<RuntimeRecordEvent[]> {
    const result = await this.client.query("SELECT * FROM runtime_record_event WHERE project_id=$1 AND run_id=$2 ORDER BY sequence LIMIT $3", [this.projectId, runId, limit + 1]);
    return bounded(result.rows.map(event), "runtime events");
  }
  async listRuntimeSessionEvents(sessionId: string): Promise<RuntimeRecordEvent[]> {
    const result = await this.client.query("SELECT * FROM runtime_record_event WHERE project_id=$1 AND session_id=$2 ORDER BY sequence LIMIT $3", [this.projectId, sessionId, limit + 1]);
    return bounded(result.rows.map(event), "runtime session events");
  }
  async getPreTurnReviewDecision(operationId:string):Promise<PreTurnReviewDecision|null>{
    const found=await this.client.query(`SELECT operation_id,actor_id,kind,subject_id,intent_json,result
      FROM pre_turn_review_decision WHERE project_id=$1 AND operation_id=$2`,[this.projectId,operationId]);
    const row=found.rows[0];
    return row?{operationId:row.operation_id,actorId:row.actor_id,kind:row.kind,
      subjectId:row.subject_id,intentJson:row.intent_json,result:row.result}:null;
  }
  async insertPreTurnReviewDecision(decision:PreTurnReviewDecision):Promise<void>{
    await this.client.query(`INSERT INTO pre_turn_review_decision
      (project_id,operation_id,actor_id,kind,subject_id,intent_json,result)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,[this.projectId,decision.operationId,decision.actorId,
      decision.kind,decision.subjectId,decision.intentJson,JSON.stringify(decision.result)]);
  }
  async listRuntimeHostEvents(count: number): Promise<RuntimeRecordEvent[]> {
    if(!Number.isSafeInteger(count)||count<1||count>32)throw new RangeError('runtime host event limit must be 1..32');
    const result=await this.client.query(`SELECT * FROM runtime_record_event WHERE project_id=$1 AND run_id IS NULL AND kind='native.childDiagnostic'
      ORDER BY sequence DESC LIMIT $2`,[this.projectId,count]);
    return result.rows.map(event);
  }
  async insertRuntimeSession(item: RuntimeSessionRecord, reasoningEffort?: string): Promise<void> {
    this.scope(item.projectId);
    await this.client.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,model,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider${reasoningEffort?",initial_reasoning_effort":""})
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17${reasoningEffort?",$18":""})`,
      [item.projectId,item.id,item.roleId,item.cwd,item.authorizationScope,item.model,item.sandbox,item.approvalPolicy,item.state,item.version,item.nativeThreadId,item.nativeSessionId,item.operationId,item.actorId,item.createdAt,item.updatedAt,
        item.runtimeProvider ?? "codex",...(reasoningEffort?[reasoningEffort]:[])]);
  }
  async updateRuntimeSession(item: RuntimeSessionRecord, expectedVersion: number): Promise<void> {
    this.scope(item.projectId);
    const result = await this.client.query(`UPDATE runtime_session SET state=$3,version=$4,native_thread_id=$5,native_session_id=$6,updated_at=$7,
      close_operation_id=$9,close_attempted_at=$10,close_verified_at=$11,observed_model=$12,observed_provider=$13
      WHERE project_id=$1 AND session_id=$2 AND version=$8`,
      [item.projectId,item.id,item.state,item.version,item.nativeThreadId,item.nativeSessionId,item.updatedAt,expectedVersion,
        item.closeOperationId ?? null,item.closeAttemptedAt ?? null,item.closeVerifiedAt ?? null,item.observedModel??null,item.observedProvider??null]);
    if (!result.rowCount) throw new DomainError("VERSION_CONFLICT", "runtime session version changed", (await this.getRuntimeSession(item.id))?.version);
  }
  async insertRuntimeRun(item: RuntimeRunRecord): Promise<void> {
    this.scope(item.projectId);
    const binding = item.evaluationBinding;
    await this.client.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,state,version,native_turn_id,interrupt_requested,result_summary,actor_id,created_at,updated_at,
      evaluation_id,evaluation_revision_id,evaluation_case_id,evaluation_condition_id,evaluation_source_task_revision_id,evaluation_actual_task_revision_id,evaluation_attempt_id,evaluation_packet,execution_profile_snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26::jsonb)`,
      [item.projectId,item.id,item.taskId,item.taskRevisionId,item.basisSetId,item.sessionId,item.operationId,item.input,item.inputHash,item.state,item.version,item.nativeTurnId,item.interruptRequested,item.resultSummary,item.actorId,item.createdAt,item.updatedAt,
        binding?.evaluationId ?? null,binding?.revisionId ?? null,binding?.caseId ?? null,binding?.conditionId ?? null,
        binding?.sourceTaskRevisionId ?? null,binding?.actualTaskRevisionId ?? null,binding?.attemptId ?? null,
        item.evaluationPacket ? JSON.stringify(item.evaluationPacket) : null,
        item.executionProfile ? JSON.stringify(item.executionProfile) : null]);
  }
  async recordSessionActualModel(sessionId: string, model: string, at: string): Promise<void> {
    this.scope(this.projectId);
    await this.client.query(`INSERT INTO runtime_session_actual_model(project_id,session_id,model,observed_at) VALUES($1,$2,$3,$4)
      ON CONFLICT (project_id,session_id) DO UPDATE SET model=EXCLUDED.model,observed_at=EXCLUDED.observed_at
      WHERE runtime_session_actual_model.observed_at<=EXCLUDED.observed_at`, [this.projectId, sessionId, model, at]);
  }
  async updateRuntimeRun(item: RuntimeRunRecord, expectedVersion: number): Promise<void> {
    this.scope(item.projectId);
    const result = await this.client.query(`UPDATE runtime_run SET state=$3,version=$4,native_turn_id=$5,interrupt_requested=$6,result_summary=$7,updated_at=$8,evaluation_packet=$9::jsonb,pre_turn_proof=$11::jsonb,
      usage=$12::jsonb,cost_usd=$13,stop_requested_at=$14,stop_reason=$15,stop_requested_by=$16,failure_category=$17,actual=$18::jsonb
      WHERE project_id=$1 AND run_id=$2 AND version=$10`,
      [item.projectId,item.id,item.state,item.version,item.nativeTurnId,item.interruptRequested,item.resultSummary,item.updatedAt,
        item.evaluationPacket ? JSON.stringify(item.evaluationPacket) : null,expectedVersion,
        item.preTurnProof ? JSON.stringify(preTurnProofSchema.parse(item.preTurnProof)) : null,
        item.usage ? JSON.stringify(item.usage) : null, item.costUsd ?? null,
        item.stopRequestedAt ?? null, item.stopReason ?? null, item.stopRequestedBy ?? null, item.failureCategory ?? null,
        item.actual ? JSON.stringify(item.actual) : null]);
    if (!result.rowCount) throw new DomainError("VERSION_CONFLICT", "runtime run version changed", (await this.getRuntimeRun(item.id))?.version);
  }
  async appendRuntimeEvent(item: RuntimeRecordEvent): Promise<void> {
    this.scope(item.projectId);
    await this.client.query(`INSERT INTO runtime_record_event(project_id,event_id,run_id,session_id,kind,detail,native_turn_id,cursor,items_digest,actor_id,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [item.projectId,item.id,item.runId,item.sessionId,item.kind,item.detail,item.nativeTurnId,item.cursor,item.itemsDigest,item.actorId,item.createdAt]);
  }
}
