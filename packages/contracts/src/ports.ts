import type { ReferenceReader, ReferenceTransaction } from "./references.js";
import type { BasisDecision, BasisSet, Document, DocumentDecision, DocumentRevision, DocumentListKind, DocumentRevisionMetadata, DocumentStatusFilter, DocumentTaskReference, Impact, Operation, OutboxEvent, Page, Project, Task, TaskDocumentLink, TaskRevision } from "./index.js";
import type { ConsumerObservation, Delivery, Goal, GoalRevision, Stage, StageRevision, StageReview, TaskClosure, TaskJudgement, TaskProposal } from "./workflow.js";
import type { RuntimeRecordEvent, RuntimeRunRecord, RuntimeSessionRecord } from "./runtime.js";
import type { RoleReader, RoleTransaction } from "./roles.js";
import type { SchedulingReader, SchedulingTransaction } from "./scheduling.js";
import type { TaskTimingQueries } from "./task-timing.js";
import type { DocumentPayloadReader, DocumentPayloadTransaction } from "./process-documents.js";
import type { DiscussionRecord, DiscussionEvent } from "./discussions.js";
import type { AllocationRelationsReader } from "./allocation-relations.js";
import type { EvaluationReader, EvaluationTransaction } from "./evaluation.js";
import type { ResidentReader, ResidentTransaction } from "./resident-hosts.js";
import type { QueueReader, QueueTransaction } from "./queues.js";
import type { SessionMessageReader, SessionMessageTransaction } from "./session-messages.js";
import type { SessionAssignmentReader, SessionAssignmentTransaction } from "./session-assignments.js";
import type { LeaderNoticePacketReader, LeaderNoticePacketTransaction } from "./leader-notice-packets.js";
import type { SessionLineReader, SessionLineTransaction } from "./session-line.js";
import type { DecisionRequestTransaction } from "./decision-requests.js";
import type { SessionObservationReader } from "./session-observation.js";
import type { NativeInputReader, NativeInputTransaction } from "./native-input.js";
import type { NativeObservationReader, NativeObservationTransaction } from "./native-observation.js";
import type { DeliveryIntent } from "./orchestration.js";
import type { DeliveryPart } from "./task-parts.js";
import type { UsageReader, UsageTransaction } from "./usage.js";
export type { UsageReader, UsageTransaction } from "./usage.js";

// Persistence ports are a separate export; browser clients never import driver or transaction types.
export interface Reader extends ReferenceReader, RoleReader, SchedulingReader, DocumentPayloadReader, EvaluationReader, ResidentReader {
  readonly decisionRequests?: Pick<DecisionRequestTransaction, "getDecisionRequest">;
  taskTiming?: Pick<TaskTimingQueries, "get" | "list">;
  /** The schedule occurrence that created this Task, if any; absent in adapters that do not store schedules. */
  getTaskScheduleOrigin?(taskId: string): Promise<import("./scheduling.js").TaskScheduleOrigin | null>;
  /** Read-only scheduled direct-dispatch facts; absent in adapters that do not store them. */
  scheduleDispatch?: import("./schedule-dispatch.js").ScheduleDispatchReader;
  /** The facts behind the schedule page's health table; absent in adapters that do not store schedules. */
  scheduleHealth?: import("./routine-health.js").ScheduleHealthReader;
  /** The facts behind the staffing check (分工检查); absent in adapters that do not store Sessions and Runs. */
  staffing?: import("./staffing.js").StaffingFactsReader;
  recovery?: import('./session-recovery.js').SessionRecoveryReader;
  /** Queue capability is optional for legacy in-memory adapters; commands reject its absence. */
  queue?: QueueReader;
  sessionMessages?: SessionMessageReader;
  seats?: import("./seats.js").SeatReader;
  ownSessions?: import("./own-session-store.js").OwnSessionReader;
  nativeInputs?: NativeInputReader;
  nativeObservation?: NativeObservationReader;
  usage?: UsageReader;
  team?: import("./team.js").TeamReader;
  flows?: import("./flow.js").FlowReader;
  roleSettings?: import("./role-settings.js").RoleSettingsReader;
  sessionAssignments?: SessionAssignmentReader;
  leaderNoticePackets?: LeaderNoticePacketReader;
  sessionLines?: SessionLineReader;
  /** `viewer`: whose own Sessions can also be read by their key. */
  sessionObservation?(scope: string, viewer?: string): SessionObservationReader;
  allocationRelations?(scope: string): AllocationRelationsReader;
  /** Project-scoped, verified cognition decision and terminal outcome for explicit Task acceptance. */
  getCognitiveClosureFact?(decisionId: string): Promise<CognitiveClosureFact | null>;
  getWaitingHandoffFact?(inboxId: string): Promise<WaitingHandoffFact | null>;
  getChildHandoffFact?(dispatchId: string): Promise<ChildHandoffFact | null>;
  getDiscussion(id: string): Promise<DiscussionRecord | null>;
  listDiscussions(limit: number, cursor?: string, kind?: DiscussionRecord['kind']): Promise<Page<DiscussionRecord>>;
  listDiscussionEvents(id: string): Promise<DiscussionEvent[]>;
  getRuntimeSession(id: string): Promise<RuntimeSessionRecord | null>;
  countLiveSessionsForRole?(roleId: string): Promise<number>;
  listRuntimeSessions(): Promise<RuntimeSessionRecord[]>;
  getRuntimeRun(id: string): Promise<RuntimeRunRecord | null>;
  listRuntimeRuns(taskId?: string): Promise<RuntimeRunRecord[]>;
  listRuntimeEvents(runId: string): Promise<RuntimeRecordEvent[]>;
  listRuntimeSessionEvents(sessionId: string): Promise<RuntimeRecordEvent[]>;
  /** Immutable result of a reviewed pre-turn decision, scoped by project and operation ID. */
  getPreTurnReviewDecision(operationId: string): Promise<PreTurnReviewDecision | null>;
  /** Recent project-scoped host diagnostics; no raw native output or Session content. */
  listRuntimeHostEvents?(limit: number): Promise<RuntimeRecordEvent[]>;
  getGoal(id: string): Promise<Goal | null>;
  listGoals(limit: number, cursor?: string): Promise<Page<Goal>>;
  listGoalRevisions(goalId: string): Promise<GoalRevision[]>;
  getStage(id: string): Promise<Stage | null>;
  listStages(goalId?: string): Promise<Stage[]>;
  /** Stages linked to a roadmap phase with their latest review. */
  listStageRevisions(stageId: string): Promise<StageRevision[]>;
  /** Milestone fields of a stage (migration 118); null when the stage has no row. */
  getStageMilestone?(stageId: string): Promise<import("./workflow.js").StageMilestone | null>;
  listStageMilestoneHistory?(stageId: string): Promise<import("./workflow.js").StageMilestone[]>;
  /** A Task's stage ownership (migration 118); null when it has no row (unassigned). */
  getTaskStage?(taskId: string): Promise<import("./workflow.js").TaskStageLink | null>;
  /** Every stage's milestone row in this project (migration 118); stages without one are absent. */
  listStageMilestones?(): Promise<import("./workflow.js").StageMilestone[]>;
  /** Every Task of the project with its work-index phase and its `task_stage` row (null: none), for the stage projection. */
  listTaskStageFacts?(): Promise<import("./stage-projection.js").StageProjectionTask[]>;
  listStageReviews(stageId: string): Promise<StageReview[]>;
  /** Latest policy at or before the selected revision; omit revision for the current Task. */
  getTaskProposal(taskId: string, taskRevisionId?: string): Promise<TaskProposal | null>;
  /** Verify a signed Run submission in authoritative storage before attributing Delivery. */
  getSignedRunSubmitter?(runId: string, taskId: string, taskRevisionId: string,
    actorId: string, deliveryOperationId: string, expectedTaskVersion: number,
    intent: DeliveryIntent & { parts?: DeliveryPart[] }): Promise<string | null>;
  /**
   * What decides who may record the Delivery of a terminal Run: its fixed recipient (owned assignment or queue channel; null
   * when none was fixed), the state of its signed ordinary submission or managed worker submission (null: none was saved),
   * whether a managed Loop dispatched it, and a Delivery already recorded from it.
   */
  getRunDeliveryFacts?(runId: string): Promise<RunDeliveryFacts>;
  /** Fixed consumer and latest Run of an active Queue claim for this Task. */
  getClaimedQueueAcceptanceForTask?(taskId: string): Promise<{ consumerId: string; runId: string } | null>;
  /** Current Task dependencies that still lack closure or accepted Queue release on the prerequisite revision. */
  listTaskDependencyBlockers?(taskId: string): Promise<TaskDependencyBlocker[]>;
  listTaskJudgements(taskId: string): Promise<TaskJudgement[]>;
  getDelivery(id: string): Promise<Delivery | null>;
  listDeliveries(taskId: string): Promise<Delivery[]>;
  /** The explicit mark that a delivery's acceptance precondition is met; null while nobody has stated it, or after it was withdrawn. */
  getPreconditionMark(deliveryId: string): Promise<{ markId: string; actorId: string; evidence: string; createdAt: string; satisfiedAt: string | null } | null>;
  /** The newest mark of the delivery, withdrawn or not, so a new one can follow a withdrawn one (generation counts them). */
  latestPreconditionMark(deliveryId: string): Promise<{ markId: string; generation: number; voided: boolean } | null>;
  listObservations(taskId: string): Promise<ConsumerObservation[]>;
  listTaskClosures(taskId: string): Promise<TaskClosure[]>;
  /** Handovers, live-use plans and records (migration 200). */
  liveUse?: import("./live-use.js").LiveUseStore;
  messageGroups?: Pick<import("./message-groups.js").MessageGroupTransaction, "findMessageGroupBySession">;
  listMemberNames?(): Promise<{ memberId: string; displayName: string | null; version: number }[]>;
  /** Current participants of an open Task, from project-scoped assignment, line, handoff and acceptance records. */
  /** `flowRole`: a checker a Flow queued on the current Delivery, or that Delivery's author; the two may talk outside team channels. */
  openTaskCommunicationParticipants?(taskId: string): Promise<Array<{ actorId: string | null; sessionId: string | null; flowRole?: "checker" | "author" }>>;
  getProject(): Promise<Project | null>;
  getDocument(id: string): Promise<Document | null>;
  getDocumentRevision(documentId: string, revisionId: string): Promise<DocumentRevision | null>;
  /** The newest saved revision of a report Document of this project whose content hash is `contentHash` (lower case); null when there is none (Task 3797cbdd). */
  findReportRevisionByContentHash?(contentHash: string): Promise<{ documentId: string; revisionId: string; body: string | null } | null>;
  /** Whether this fixed revision was ever published by an immutable adoption decision. */
  hasDocumentAdoption(documentId: string, revisionId: string): Promise<boolean>;
  /** The last time somebody agreed to a version of it. `except`: somebody who is none of these; `body`: to one that says the same, however it is spaced. */
  lastAgreement(documentId: string, of: { except?: readonly string[]; body?: string }): Promise<DocumentDecision | null>;
  /** Who last took it out of use; null: that is not known. */
  archivedBy(documentId: string): Promise<string | null>;
  /** Who last agreed to this version, and when; null: nobody did. */
  documentDecision(documentId: string, revisionId: string): Promise<DocumentDecision | null>;
  /** Newest current revision first; the cursor is opaque. `search` matches titles (case-insensitive substring) over every document. */
  listDocuments(limit: number, cursor?: string, kind?: DocumentListKind,
    status?: DocumentStatusFilter, search?: string): Promise<Page<Document>>;
  getTask(id: string): Promise<Task | null>;
  getTaskRevision(taskId: string, revisionId: string): Promise<TaskRevision | null>;
  listTaskRevisions(taskId: string): Promise<TaskRevision[]>;
  getBasisSet(taskId: string, taskRevisionId: string, basisSetId: string): Promise<BasisSet | null>;
  listTasks(limit: number, cursor?: string): Promise<Page<Task>>;
  listDocumentTaskReferences?(documentId: string, limit: number, cursor?: string): Promise<Page<DocumentTaskReference>>;
  /** Newest-first revision metadata of one document; the opaque cursor is bound to this project and document. */
  listDocumentRevisions?(documentId: string, limit: number, cursor?: string): Promise<Page<DocumentRevisionMetadata> & { revisionCount: number }>;
  listLinks(taskId: string): Promise<TaskDocumentLink[]>;
  getImpact(id: string): Promise<Impact | null>;
  listImpacts(taskId?: string): Promise<Impact[]>;
  listBasisDecisions(taskId: string): Promise<BasisDecision[]>;
  getOperation(id: string): Promise<Operation | null>;
  findTasksUsingDocument(documentId: string): Promise<Task[]>;
}
export interface TaskDependencyBlocker {
  taskId: string;
  title: string;
  state: Task["state"];
  currentRevisionId: string;
  reason: string;
}
export interface PreTurnReviewDecision {
  operationId: string;
  actorId: string;
  kind: "run" | "message";
  subjectId: string;
  /** Canonical full request, including expected versions and evidence. */
  intentJson: string;
  /** Original approved snapshot; a duplicate read never makes a new claim. */
  result: RuntimeRunRecord | import("./session-messages.js").SessionMessageProcessing;
}
export interface CognitiveClosureFact {
  projectId: string; decisionId: string; actorId: string; kind: "no_action" | "waiting" | "stop" | "failed";
  taskId: string; taskRevisionId: string; runId: string; runState: "completed" | "failed" | "interrupted";
  dispatchId: string; loopId: string; sourceInboxId: string; sourceEventId: string; sourceTaskId: string | null;
  /** Historical source Task was itself dispatched for cognition; it is not a business handoff. */
  sourceTaskIsCognition: boolean;
  outcome: "no_action" | "waiting" | "failed"; purpose: string; recipientRoleId: string; cognitiveRoleId: string;
  loopState: "active" | "paused" | "stopped";
  decidedAtUtc: string;
}
export interface WaitingHandoffFact {
  projectId: string; inboxId: string; loopId: string; sourceEventId: string;
  recipientRoleId: string; disposition: "waiting"; actorId: string;
}
export interface ChildHandoffFact {
  projectId: string; dispatchId: string; taskId: string; loopId: string; sourceEventId: string;
  parentDispatchId: string; recipientRoleId: string; cognitiveRoleId: string;
  requestedBy: string; requestedAtUtc: string; sourceInboxId: string;
  /** Present only for a verified, historically completed Division transfer and receiving worker receipt. */
  division?: { bindingId: string; waitingDecisionId: string; acknowledgedRunId: string };
}
export interface Transaction extends Reader, Omit<RoleTransaction, "getTask" | "getRuntimeSession">, ResidentTransaction, SchedulingTransaction, DocumentPayloadTransaction, ReferenceTransaction, EvaluationTransaction {
  readonly attention?: { getFollowUp(taskId: string): Promise<import("./task-attention.js").TaskAttentionFollowUp | null> };
  taskTiming?: TaskTimingQueries;
  /** What the check of needed abilities said about this command, read before the transaction; null: nothing is needed, or nobody could be asked. */
  capability?: import("./capabilities.js").CapabilityVerdict | null;
  /** 改进任务: who wrote this command (null: the service made it by itself), and what the project settled about them, read only for a Task of that method; null: off. */
  improvement?: { by: string | null; now: string; settings(): Promise<import("./live-use.js").ImprovementSettings | null>; hash(text: string): string };
  /**
   * Which documents are rules (./work-rules.ts), read only when something would make a document count or not count any more. `by`: who wrote this command (null: the
   * service made it by itself); `decides`: they may decide about documents, which a single extra command is not. `problem`: what keeps a text from being that page.
   */
  workRules?: { by: string | null; decides: boolean; facts(): Promise<import("./work-rules.js").WorkRuleFacts>; problem(name: string, body: string): string | null };
  /** Line entries that wait to be tried again, so the entry behind them may begin. */
  waitsForTrial?: ReadonlySet<string>;
  /** Lock the current coordinator generation until commit for an externally reviewed stop. */
  assertCoordinatorLeaseEpoch?(nonce: string): Promise<void>;
  /** Row lock before Session gate admission; never requires an empty Run queue. */
  lockRuntimeSession?(id: string): Promise<RuntimeSessionRecord | null>;
  recovery?: import('./session-recovery.js').SessionRecoveryTransaction;
  queue?: QueueTransaction;
  sessionMessages?: SessionMessageTransaction;
  seats?: import("./seats.js").SeatTransaction;
  ownSessions?: import("./own-session-store.js").OwnSessionStore;
  nativeInputs?: NativeInputTransaction;
  nativeObservation?: NativeObservationTransaction;
  usage?: UsageTransaction;
  team?: import("./team.js").TeamTransaction;
  flows?: import("./flow.js").FlowTransaction;
  roleSettings?: import("./role-settings.js").RoleSettingsTransaction;
  goalMeasures?: import("./goal-measure.js").GoalMeasureTransaction;
  sessionAssignments?: SessionAssignmentTransaction;
  /**
   * How many queued assignment notices this transaction has withdrawn so far (a new assignment version or a new Task revision
   * withdraws them). A rolled-back savepoint takes its own back. The command entry reads it once, before journalling the result.
   */
  withdrawnAssignmentNotices?(): number;
  leaderNoticePackets?: LeaderNoticePacketTransaction;
  sessionLines?: SessionLineTransaction;
  scheduleDispatch?: import("./schedule-dispatch.js").ScheduleDispatchTransaction;
  decisionRequests?: DecisionRequestTransaction;
  messageGroups?: import("./message-groups.js").MessageGroupTransaction;
  setMemberName?(memberId: string, name: string | null, expectedVersion: number, actorId: string, reason: string, at: string): Promise<void>;
  insertDiscussion(value: DiscussionRecord, event: DiscussionEvent): Promise<void>;
  updateDiscussion(value: DiscussionRecord, expectedVersion: number, event: DiscussionEvent): Promise<void>;
  insertRuntimeSession(session: RuntimeSessionRecord, reasoningEffort?: string): Promise<void>;
  updateRuntimeSession(session: RuntimeSessionRecord, expectedVersion: number): Promise<void>;
  /** Write the milestone row (insert at version 1 when expectedVersion is 0, otherwise replace at expectedVersion + 1) and append the same state to its history. */
  putStageMilestone?(value: import("./workflow.js").StageMilestone, expectedVersion: number): Promise<void>;
  /** Same for a Task's stage ownership. */
  putTaskStage?(value: import("./workflow.js").TaskStageLink, expectedVersion: number): Promise<void>;
  /** Remove the ownership row (back to unassigned) at expectedVersion and append that event to the history. */
  clearTaskStage?(taskId: string, expectedVersion: number, actorId: string, reason: string, at: string): Promise<void>;
  /** Link a stage to a roadmap phase (or clear the link with null). One link per stage; no version bump of the stage. */
  setStagePhaseKey?(link: { stageId: string; phaseKey: string | null; actorId: string; reason: string; at: string }): Promise<void>;
  /** Telemetry: the exact model a Turn of this Session reported. Updates in place without a version bump; never configuration. */
  recordSessionActualModel?(sessionId: string, model: string, at: string): Promise<void>;
  insertRuntimeRun(run: RuntimeRunRecord): Promise<void>;
  updateRuntimeRun(run: RuntimeRunRecord, expectedVersion: number): Promise<void>;
  appendRuntimeEvent(event: RuntimeRecordEvent): Promise<void>;
  insertPreTurnReviewDecision(decision: PreTurnReviewDecision): Promise<void>;
  insertGoal(goal: Goal, reason: string): Promise<void>;
  updateGoal(goal: Goal, expectedVersion: number, reason: string): Promise<void>;
  insertStage(stage: Stage, revision: StageRevision): Promise<void>;
  updateStage(stage: Stage, revision: StageRevision, expectedVersion: number): Promise<void>;
  insertStageReview(review: StageReview): Promise<void>;
  insertTaskProposal(proposal: TaskProposal): Promise<void>;
  insertTaskJudgement(judgement: TaskJudgement): Promise<void>;
  insertDelivery(delivery: Delivery): Promise<void>;
  insertPreconditionMark(mark: { projectId: string; markId: string; taskId: string; deliveryId: string; actorId: string; evidence: string; satisfiedAt: string; generation: number; createdAt: string }): Promise<void>;
  insertPreconditionVoid(entry: { projectId: string; markId: string; taskId: string; deliveryId: string; actorId: string; reason: string; createdAt: string }): Promise<void>;
  insertObservation(observation: ConsumerObservation): Promise<void>;
  insertTaskClosure(closure: TaskClosure): Promise<void>;
  savepoint<T>(action: () => Promise<T>): Promise<T>;
  insertProject(project: Project): Promise<void>;
  insertDocument(document: Document): Promise<void>;
  insertDocumentRevision(revision: DocumentRevision): Promise<void>;
  insertDocumentDecision(decision: DocumentDecision): Promise<void>;
  updateDocument(document: Document, expectedVersion: number): Promise<void>;
  insertTask(task: Task): Promise<void>;
  insertTaskRevision(revision: TaskRevision): Promise<void>;
  insertSealedBasisSet(basis: BasisSet): Promise<void>;
  updateTask(task: Task, expectedVersion: number): Promise<void>;
  insertLink(link: TaskDocumentLink): Promise<void>;
  insertImpact(impact: Impact): Promise<void>;
  resolveImpact(id: string, decisionId: string): Promise<void>;
  supersedeImpacts(taskId: string, documentId: string): Promise<void>;
  insertBasisDecision(decision: BasisDecision): Promise<void>;
  insertOperation(operation: Operation): Promise<void>;
  appendOutbox(event: OutboxEvent): Promise<void>;
}
export interface UnitOfWork {
  /** Hold the cross-owner dispatch fence until the native result has been recorded. */
  tryLockMessageDispatch?(projectId: string, messageId: string): Promise<(() => Promise<void>) | null>;
  // One transaction/client, serializes commands per project; reads use a consistent snapshot.
  transaction<T>(projectId: string, action: (tx: Transaction) => Promise<T>): Promise<T>;
  read<T>(projectId: string, action: (reader: Reader) => Promise<T>): Promise<T>;
}
export interface Clock { now(): string }
export interface IdFactory { next(): string }
export interface ContentHasher { hash(value: string): string }
export interface RunDeliveryFacts {
  fixedRecipient: string | null;
  submissionState: string | null;
  managed: boolean;
  /** A Delivery that already names this Run (any Task revision); null: none. */
  deliveryId: string | null;
  /** Server time of the Run's last terminal `run.status` event (its Turn settled); null: no such event recorded. */
  endedAt: string | null;
}
export class DomainError extends Error {
  constructor(public readonly code: string, message: string, public readonly currentVersion?: number) {
    super(message); this.name = "DomainError";
  }
}
/**
 * A database statement rejected the write and the enclosing savepoint was rolled back.
 * Unlike a lost connection, this outcome is known not to have committed.
 */
export class PersistenceRejectedError extends Error {
  constructor(public readonly sqlState: string, public readonly constraint: string | null,
    public readonly sourceMessage: string) {
    super(`数据库拒绝了这次写入，事务未提交（SQLSTATE ${sqlState}${constraint ? `，约束 ${constraint}` : ""}）：${sourceMessage}`);
    this.name = "PersistenceRejectedError";
  }
}
