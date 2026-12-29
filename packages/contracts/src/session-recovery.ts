import { z } from 'zod';
import type { ProviderHold, ProviderHoldImpact } from './provider-hold.js';

const id=z.uuid(), text=z.string().trim().min(1).max(4000), version=z.number().int().positive();
const base={projectId:id,operationId:id};
export const sessionRecoveryCommands=[
  z.strictObject({...base,type:z.literal('runtime.session.executionProfile.revise'),sessionId:id,
    expectedVersion:version,expectedExecutionProfileRevisionId:id,model:text,
    /** Null: none, the engine goes by its own default. Only for a Claude Session; left out, a Session that has one is refused. */
    reasoningEffort:text.nullable().optional(),
    sandbox:z.literal('danger-full-access').default('danger-full-access'),
    approvalPolicy:z.literal('never').default('never'),evidenceRef:text,reason:text}),
  z.strictObject({...base,type:z.literal('runtime.session.recovery.resume'),sessionId:id,
    expectedVersion:version,expectedCauseId:id,resumeMessageId:id.nullable(),evidenceRef:text,reason:text}),
];
export type SessionRecoveryCommand=z.infer<typeof sessionRecoveryCommands[number]>;
export type RecoveryPhase='open'|'blocked'|'retrying'|'reworking'|'message_pending'|'awaiting_acceptance';
export type ExecutionProfileActivation='active'|'pending'|'attempting'|'unknown'|'rejected';

/** Configured launch policy. This is not provider-reported per-Turn model telemetry. */
export interface ExecutionProfileSnapshot {
  revisionId:string;version:number;model:string|null;reasoningEffort?:string|null;sandbox:'read-only'|'workspace-write'|'danger-full-access';
  approvalPolicy:'on-request'|'untrusted'|'never';cwd:string;authorizationScope:string;
  provenance:'reserved'|'legacy_session_identity'|'revised';
}
export interface ExecutionProfileRevision extends ExecutionProfileSnapshot {
  projectId:string;sessionId:string;previousRevisionId:string|null;operationId:string;
  actorId:string;reason:string;evidenceRef:string|null;createdAt:string;
}
export interface SessionExecutionProfile {
  revision:ExecutionProfileRevision;activationState:ExecutionProfileActivation;
  /** Last positively confirmed native configuration, retained while a new target is pending/unknown. */
  activeRevisionId:string|null;
  activeModel?:string|null;activeReasoningEffort?:string|null;
  /** Beside an active head: the other models this Session was configured with since its last Turn began, that Turn's own among them. Until the next Turn
   * begins the native Thread may still name one of them. Absent when there is none. */
  earlierModels?:string[];
  activationOperationId:string|null;attemptedAt:string|null;activationEvidence:string|null;
}
export interface SessionRecoveryGate {
  projectId:string;sessionId:string;version:number;phase:RecoveryPhase;
  causeKind:'run'|'message'|'execution_profile'|null;causeId:string|null;
  /** The outcome that closed it. Read outside a decision: `completed` once a message that closed it as `unknown` is read back as done. */
  causeState:string|null;
  reason:string;queueId:string|null;claimId:string|null;retryRunId:string|null;
  /** Chosen under the failure's Session lock; a later message cannot replace this one. */
  resumeMessageId:string|null;decisionOperationId:string|null;updatedAt:string;
  /** The recorded entry to the current blocked phase, when available. */
  blockedSince?:string;
  /**
   * failureCategory of the failed message or Run that closed the gate: a native error category (RuntimeTurnFailure.category),
   * or "never_started" (NEVER_STARTED_FAILURE_CATEGORY in session-messages) when native history proved the message's Turn
   * never started, or "refused_at_start" when the engine turned it away before it began; neither is a native error. Null when unclassified.
   */
  failureCategory?:string|null;
}
export interface SessionRecoveryDecision {
  projectId:string;id:string;sessionId:string;kind:'retry_failed'|'resume';
  expectedGateVersion:number;causeId:string;sourceRunId:string|null;sourceInputHash:string|null;
  retryRunId:string|null;resumeMessageId:string|null;actorId:string;reason:string;
  evidenceRef:string;createdAt:string;
}
/** Bounded read model for human observation; no command permission is inferred from this view. */
export interface SessionRecoveryView {
  sessionId:string;executionProfile:SessionExecutionProfile|null;gate:SessionRecoveryGate|null;
  decisions:SessionRecoveryDecision[];
  queues:Array<{queueId:string;version:number;adoptedVersion:number|null;maxRuns:number;attemptsUsed:number;attemptsRemaining:number}>;
  nextAction:'reconcile_original_operation'|'review_recovery_decision'|'await_authorized_retry'|'await_authorized_rework'|
    'await_original_message'|'record_delivery_use_and_accepted_release'|'dispatch_authorized_business_attempt'|'normal_work';
  /** The one asking stopped it themselves: what they say to it next releases it (core/session-recovery.ts). */
  resumesOnYourWords?:boolean;
  partial:boolean;observedAtUtc:string;
  /** Whether the reader may interrupt what this Session is doing. Added by the server; an older one does not say. */
  mayInterrupt?:boolean;
}
export interface SessionRecoveryReader {
  /** Persisted native origin, checked on the transaction's existing connection. */
  isDynamicSession(sessionId:string):Promise<boolean>;
  getRecoveryGate(sessionId:string):Promise<SessionRecoveryGate|null>;
  getExecutionProfileRevision(sessionId:string,revisionId:string):Promise<ExecutionProfileRevision|null>;
  listRecoveryDecisions(sessionId:string,limit?:number):Promise<SessionRecoveryDecision[]>;
  /** The pause that stops the next Turn of this Session, or null. */
  getHoldOfSession(sessionId:string):Promise<ProviderHold|null>;
  /** All pauses that are open for this engine: of the whole of it, and of single accounts. */
  listActiveProviderHolds(provider:'codex'|'claude'):Promise<ProviderHold[]>;
  listProviderHolds(limit:number):Promise<ProviderHold[]>;
  /** The Sessions this pause stops. */
  providerHoldImpact(holdId:string,options?:{teamOnly?:boolean}):Promise<ProviderHoldImpact[]>;
}
export interface SessionRecoveryTransaction extends SessionRecoveryReader {
  lockRecoveryGate(sessionId:string):Promise<SessionRecoveryGate>;
  /** All callers are inside the existing project transaction; persistence rechecks CAS and native vacancy. */
  /** `appliesNextTurn`: a revision of the model or the effort that the runtime takes with a Turn and in no other way: it is active at once and rides on
   * each later turn/start. */
  adoptExecutionProfile(revision:ExecutionProfileRevision,expectedSessionVersion:number,options?:{appliesNextTurn?:boolean}):Promise<void>;
  beginExecutionProfileActivation(sessionId:string,revisionId:string,operationId:string):Promise<boolean>;
  settleExecutionProfileActivation(sessionId:string,revisionId:string,state:'active'|'unknown'|'rejected',evidence:string):Promise<void>;
  saveRecoveryDecision(decision:SessionRecoveryDecision,next:SessionRecoveryGate,expectedVersion:number):Promise<void>;
  /** The queue.continue transaction grants one exact same-claim rework Run. */
  authorizeRework(sessionId:string,queueId:string,entryId:string,taskId:string,claimId:string,sourceRunId:string,
    sourceRunVersion:number,expectedGateVersion:number,newRunId:string,operationId:string,
    actorId:string,reason:string,evidenceRef:string,nowUtc:string):Promise<void>;
  assertStartupAllowed(sessionId:string,kind:'run'|'message',id:string):Promise<void>;
  /** The model the Turn that began then was asked with; `summing`: the one before, which was to sum up what was said (QUOTA_SPENT_SUMMING_UP). Null: the engine's own default. */
  modelOfTurn(sessionId:string,startedAt:string,summing:boolean):Promise<string|null>;
  /** Idempotent per provider and account, which comes of the category and the model: an active hold is kept, never replaced. Returns true when this call opened it. */
  openProviderHold(hold:Pick<ProviderHold,'id'|'provider'|'category'|'model'|'causeSessionId'|'causeMessageId'|'reason'|'quotaResetAt'|'quotaResetText'>,nowUtc:string):Promise<boolean>;
  releaseProviderHold(holdId:string,expectedVersion:number,actorId:string,reason:string,summary:NonNullable<ProviderHold['releaseSummary']>,nowUtc:string):Promise<void>;
}
