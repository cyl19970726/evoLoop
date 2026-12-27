import { organizationReviewSchema, type OrganizationReview } from "./organization-review.js";
export { organizationReviewSchema, type OrganizationReview } from "./organization-review.js";
import { z } from "zod";
import { workflowCommands } from "./workflow.js";
import { runtimeCommands } from "./runtime.js";
import { teamCommands } from "./team.js";
import { roleCommands } from "./roles.js";
import { scheduleCommands } from "./scheduling.js";
import { discussionCommands } from "./discussions.js";
import { taskCollaborationCommands } from "./discussions.js";
import { queueCommandSchema } from "./queues.js";
import { evaluationCommands } from "./evaluation.js";
import { residentCommands } from "./resident-hosts.js";
import { sessionMessageCommands } from "./session-messages.js";
import { sessionAssignmentCommands } from "./session-assignments.js";
import { leaderNoticePacketCommands } from "./leader-notice-packets.js";
import { sessionLineCommands } from "./session-line.js";
import { scheduleDispatchCommands } from "./schedule-dispatch.js";
import { decisionRequestCommands } from "./decision-requests.js";
import { messageGroupCommands } from "./message-groups.js";
import { sessionRecoveryCommands } from "./session-recovery.js";
import { acceptanceConventionCommands, acceptancePreconditionSchema } from "./acceptance-convention.js";
import { providerHoldCommands } from "./provider-hold.js";
import { nativeInputReplyCommand } from "./native-input.js";
import { taskAttentionCommands } from "./task-attention.js";
export * from "./identity.js";
export { acceptanceConditions, acceptanceLayout, onlyUnchecked, sendsNothingBack } from "./acceptance-conditions.js";
export * from "./machine.js";
export { taskAttentionThresholdsSetSchema, taskAttentionFollowUpSetSchema,
  taskAttentionPublicationRecordSchema, taskAttentionResolveSchema,
  taskAttentionStageSchema, taskAttentionSource } from "./task-attention.js";
export type { TaskAttentionCommand, TaskAttentionThreshold, TaskAttentionFollowUp, TaskAttentionSignal,
  TaskAttentionItem, TaskAttentionAssessment, TaskAttentionTimedTask } from "./task-attention.js";
export type { NativeInputCapture, NativeInputEvent, NativeInputQuestion, NativeInputRecord, NativeInputResponse, NativeInputSource } from "./native-input.js";
export type { ExecutionProfileSnapshot, ExecutionProfileRevision, SessionExecutionProfile, SessionRecoveryGate, SessionRecoveryDecision, SessionRecoveryView } from "./session-recovery.js";
export type { EvaluationRevision, EvaluationAttempt, EvaluationAssessment, EvaluationConclusion, EvaluationDefinition, EvaluationFixedRef, EvaluationNextActionRef, EvaluationSourceSignature, EvaluationCondition, EvaluationCase, EvaluationCost } from "./evaluation.js";
export type { RuntimeSessionRecord, RuntimeRunRecord, RuntimeRecordEvent, RuntimeRunState, RuntimeSessionState } from "./runtime.js";
export type { UsageTotals, UsageDay, SessionUsage, UsageBudget, UsageOverview, UsageBudgetConfig, UsageBucketRow, UsageContextRow, UsageDelta } from "./usage.js";
export type { ContextPressureState, ContextBudgetConfig, ContextObservation, ContextPressure, ContextHandoffSummaryInput } from "./context-budget.js";
export * from "./stage-projection.js";
import { acceptancePurposes } from "./task-opinion.js";
import { capabilityNeedsSchema } from "./capabilities.js";
import { taskPartsSchema } from "./task-parts.js";
import { acceptanceItemsSchema, liveUseCommands, liveUsePlanSchema, notPassSchema, taskSizeSchema } from "./live-use.js";
export { type AcceptancePurpose, taskOpinionPrompt, taskOpinionReason, taskOpinionHandoff, type TaskReaderState } from "./task-opinion.js";
export type { Goal, GoalRevision, Stage, StageMilestone, TaskStageLink, StageRevision, StageReview, TaskProposal, TaskJudgement, Delivery, ConsumerObservation, ConditionResult, ConditionReview, TaskClosure, AcceptanceMode, CompletionBoundary, MergeFact, MergeFactReader, TaskCompletionView } from "./workflow.js";
export type { DiscussionRecord, DiscussionEvent, DiscussionTarget, DiscussionStatus } from "./discussions.js";
export type { ResidentQueue, ResidentQueueEntry, QueueClaim, QueueAttempt } from "./queues.js";

export const idSchema = z.uuid();
const text = z.string().trim().min(1).max(4000);
const declaredConsumer = text.optional().describe("Exact-match declared consumer identifier. For an Agent, use the actual principal.actorId that will personally sign the observation; do not use a roleId, display name, or explanation. Put explanation in evidence or reason.");
export const completionBoundarySchema = z.enum(["delivered", "merged", "used"]);
const completionBoundary = completionBoundarySchema.optional();
const acceptanceTargetValues = ["human", "leader", "business_session", "named_agent"] as const;
/**
 * Who accepts, written in one field. `human`: the named human consumer must use the result (stored as mode human_required). `leader`,
 * `business_session`, `named_agent`, or nothing: an Agent other than the author uses it (stored as independent_agent). `decision`: a
 * cognition research Task closed by its owner's decision, with no acceptance; it is stored as no mode and no target.
 */
const acceptanceTargetInput = ["human", "leader", "business_session", "named_agent", "decision"] as const;
const acceptanceTargetText = "谁验收：human 指定真人本人使用（须写 consumer）；leader、business_session、named_agent 或不写是不同于作者的智能体使用；decision 只用于认知职责的研究任务，由负责者记录决定后关闭，不经验收";
const acceptanceTarget = z.enum(acceptanceTargetInput).optional().describe(acceptanceTargetText);
/** On update, null clears the declared target: like a create that names none, an Agent other than the author accepts. */
const acceptanceTargetUpdate = z.enum(acceptanceTargetInput).nullable().optional().describe(acceptanceTargetText + "；null 清除，等同不写；省略则不变");
const acceptancePrecondition = acceptancePreconditionSchema.nullable().optional();
const title = z.string().trim().min(1).max(240);
const version = z.number().int().positive();
const common = { projectId: idSchema, operationId: idSchema };
import { taskTimingCommands, taskTimingSchema } from "./task-timing.js";
export type { TaskTimingInput, TaskTimingView, TaskTimingCommand, TaskTimingSeriesSummary, TaskTimingSeriesPage } from "./task-timing.js";
export const documentBasisSchema = z.strictObject({ documentId: idSchema, revisionId: idSchema });
export type DocumentBasis = z.infer<typeof documentBasisSchema>;
const basisSchema = z.array(documentBasisSchema).min(1).max(20);
export const taskKindSchema = z.enum(["implementation", "research", "validation", "defect", "documentation", "operation"]);
/** A Task's method: the project skill (`.agents/skills/<name>/SKILL.md`) that says how this kind of work is done and accepted. `new` marks a kind not done before. */
export const taskMethodSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const NEW_TASK_METHOD = "new";
/** What the service knows about one method skill at the source commit it reads. */
export interface TaskMethodInfo { name: string; title: string; maturity: "trial" | "approved";
  /** What a Task of this kind hands in unless it says otherwise. Absent: the page names nothing. */
  parts?: import("./task-parts.js").PartKind[];
  /** Words in the page's `parts` line that name no kind of piece; no Task can be registered with the page until they are put right. */
  unknownParts?: string[] }
export const documentKindSchema = z.enum(["task", "issue", "spec", "discussion", "report", "organization_review", "brief"]);
export const documentStatusSchema = z.enum(["draft", "published", "archived"]);
export const documentOriginSchema = z.strictObject({ taskId: idSchema, runId: idSchema.optional() });
/** What `task.create` and `task.update` take in the same form. */
const taskFields = { title, content: z.string().min(1).max(65536), acceptance: text.optional(), taskSize: taskSizeSchema.optional(), completionBoundary, owner: text,
  kind: taskKindSchema.nullable().optional(), affectsInterface: z.boolean().optional().describe("是否改变使用者可见的页面、组件或交互"),
  method: taskMethodSchema.nullable().optional().describe("这一类事的方法 skill 名；没做过写 new"), domainId: idSchema.nullable().optional(),
  documentIds: z.array(idSchema).max(20).optional(), parts: taskPartsSchema.optional(), acceptancePrecondition, evidence: text.optional(), stopCondition: text.optional() };
// Only the implemented command surface is exported; a missing integration is not a no-op command.
export const commandSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...common, type: z.literal("project.create"), title }),
  z.strictObject({ ...common, type: z.literal("project.member.name.set"), memberId: z.string().min(1).max(100),
    displayName: z.string().trim().min(1).max(120).nullable(), expectedVersion: z.number().int().nonnegative(), reason: z.string().trim().min(1).max(1000) }),
  z.strictObject({ ...common, type: z.literal("document.create"), documentId: idSchema, title, body: z.string().min(1).max(65536), kind: documentKindSchema.nullable().optional(), reportDay: z.iso.date().optional(), organizationReview: organizationReviewSchema.optional(), origin: documentOriginSchema.optional() }),
  z.strictObject({ ...common, type: z.literal("document.revise"), documentId: idSchema, expectedVersion: version, body: z.string().min(1).max(65536), reason: text, organizationReview: organizationReviewSchema.optional() }),
  z.strictObject({ ...common, type: z.literal("document.adopt"), documentId: idSchema, expectedVersion: version, revisionId: idSchema, reason: text }),
  z.strictObject({ ...common, type: z.literal("document.publish"), documentId: idSchema, expectedVersion: version, revisionId: idSchema, reason: text }),
  z.strictObject({ ...common, type: z.literal("document.archive"), documentId: idSchema, expectedVersion: version, reason: text }),
  z.strictObject({ ...common, type: z.literal("document.restore"), documentId: idSchema, expectedVersion: version, reason: text }),
  z.strictObject({ ...common, type: z.literal("task.create"), taskId: idSchema, ...taskFields, acceptanceItems: acceptanceItemsSchema.optional(), notPass: notPassSchema.optional(), needs: capabilityNeedsSchema.optional(), liveUsePlan: liveUsePlanSchema.optional(), stageId: idSchema.nullable().optional().describe("归属的阶段；省略或 null 表示不属于阶段，须写 noStageReason"), noStageReason: text.optional().describe("不属于任何阶段的原因；与 stageId 二选一"), consumer: declaredConsumer, acceptanceTarget, acceptancePurpose: z.enum(acceptancePurposes).optional(), timing: taskTimingSchema.optional() }),
  z.strictObject({ ...common, type: z.literal("task.update"), taskId: idSchema, ...taskFields, expectedVersion: version, acceptanceItems: acceptanceItemsSchema.nullable().optional(), notPass: notPassSchema.nullable().optional(), needs: capabilityNeedsSchema.nullable().optional(), stageId: idSchema.nullable().optional(), consumer: declaredConsumer.nullable(), acceptanceTarget: acceptanceTargetUpdate, acceptancePurpose: z.enum(acceptancePurposes).nullable().optional(), reason: text, repeatScope: z.enum(["this", "this_and_future"]).optional(), expectedTimingVersion: z.number().int().positive().optional(),
    basis: z.array(z.strictObject({ documentId: idSchema, revisionId: idSchema })).max(19).optional(),
    retentions: z.array(z.strictObject({ documentId: idSchema, revisionId: idSchema,
      observedAdoptedRevisionId: idSchema, reason: text })).max(19).optional() }),
  z.strictObject({ ...common, type: z.literal("task.stage.set"), taskId: idSchema, stageId: idSchema.nullable().optional().describe("归属的阶段；null 表示不属于阶段，须写 noStageReason"), noStageReason: text.optional().describe("stageId 为 null 时的原因"), reason: text }),
  z.strictObject({ ...common, type: z.literal("task.reviewBasis"), taskId: idSchema, expectedVersion: version, impactId: idSchema, decision: z.enum(["adopt", "retain"]), reason: text, acceptance: text.optional() }),
  ...workflowCommands,
  ...liveUseCommands,
  ...runtimeCommands,
  ...roleCommands,
  ...teamCommands,
  ...residentCommands,
  ...sessionMessageCommands,
  ...sessionAssignmentCommands,
  ...leaderNoticePacketCommands,
  ...sessionLineCommands,
  ...scheduleDispatchCommands,
  ...decisionRequestCommands,
  ...messageGroupCommands,
  ...sessionRecoveryCommands,
  ...acceptanceConventionCommands,
  ...providerHoldCommands,
  nativeInputReplyCommand,
  ...scheduleCommands,
  ...taskTimingCommands,
  ...discussionCommands,
  ...taskCollaborationCommands,
  ...queueCommandSchema.options,
  ...evaluationCommands,
  ...taskAttentionCommands,
]);
/** Every command, including those written from YAML manifests (`team.configure`, `flow.configure`; see ./manifests.ts). */
export type Command = z.infer<typeof commandSchema> | import("./manifests.js").ManifestCommand;
export type CommandInput = z.input<typeof commandSchema> | import("./manifests.js").ManifestCommandInput;
export type LeaderWorkRequestType = "work.plan.set" | "work.dependencies.set" | "work.review.set";
export interface Project { id: string; title: string; createdAt: string }
/** `GET /api/projects/:projectId`. `timeZone`: the IANA name the project lives by, from the service's private configuration; null when none is written. */
export interface ProjectReading extends Project { timeZone: string | null }
export interface Document {
  projectId: string; id: string; title: string; version: number;
  currentRevisionId: string; adoptedRevisionId: string | null; kind: DocumentKind | null; status: DocumentStatus;
  primaryTaskId?: string | null;
  organizationReview?: OrganizationReview;
  /** Which day this report is the daily report of (YYYY-MM-DD); absent on everything else. */
  reportDay?: string;
  createdAt?: string;
  updatedAt?: string;
  origin?: { taskId: string; runId: string | null; taskRevisionId: string } | null;
}
export type DocumentKind = "task" | "issue" | "spec" | "discussion" | "report" | "organization_review" | "brief";
/**
 * What a document list can be filtered by: a stored kind, or one of four that are not kinds: 日报 (a report that says which day it is
 * of, delivered or not; the latest day first), 交付报告 (a document some Task's Delivery names as its artifact), 其他报告 (a report that
 * is neither) and 没写种类 (`unkinded`: a document saved without a kind that no Delivery names). Newest change first; `updatedAt` is the
 * time of the current revision.
 */
export const documentListKindSchema = /* @__PURE__ */ z.union([documentKindSchema, /* @__PURE__ */ z.enum(["daily_report", "delivery_report", "other_report", "unkinded"])]);
export type DocumentListKind = DocumentKind | "daily_report" | "delivery_report" | "other_report" | "unkinded";
export type DocumentStatus = z.infer<typeof documentStatusSchema>;
/** A list's lifecycle filter: one stored status, or every status that is not archived. */
export type DocumentStatusFilter = DocumentStatus | "active";
export interface DocumentRevision {
  projectId: string; documentId: string; id: string; body: string | null; format: "markdown" | "html";
  mediaType: "text/markdown" | "text/html"; originalName: string; payloadRef: string | null;
  entrypoint: string | null; assetsManifest: import("./process-documents.js").DocumentAsset[];
  contentHash: string; author: string; createdAt: string; previousRevisionId: string | null; reason: string;
  organizationReview?: OrganizationReview;
  /**
   * Stored per-document sequence (1..N, no gaps) assigned when the revision is saved, in save order; never
   * derived from created_at. Present on every stored revision read; absent only on a revision not yet saved.
   * It is not Document.version, which also advances on publish and archive.
   */
  revisionNumber?: number;
}
/** Metadata of one fixed revision in a revision listing; the body stays behind the single-revision reads. */
export interface DocumentRevisionMetadata extends Omit<DocumentRevision, "body"> { revisionNumber: number }
/**
 * "current" wins when the current revision is also the published one; `published` then stays true.
 * `published` follows Document.adoptedRevisionId only; an archived document keeps that pointer, so check
 * `document.status` before calling it the published version.
 */
export type DocumentRevisionState = "current" | "published" | "historical";
export interface DocumentRevisionSummary extends DocumentRevisionMetadata {
  state: DocumentRevisionState; current: boolean; published: boolean;
}
/** Newest first. `document` is the head the state flags were derived from in the same read snapshot. */
export interface DocumentRevisionPage extends Page<DocumentRevisionSummary> {
  document: Pick<Document, "id" | "title" | "kind" | "version" | "currentRevisionId" | "adoptedRevisionId" | "status">;
  revisionCount: number;
}
export interface DocumentDecision {
  projectId: string; id: string; documentId: string; revisionId: string;
  actorId: string; reason: string; createdAt: string;
}
export type TaskState = "todo" | "in_progress" | "done" | "cancelled";
export type TaskRevisionState = TaskState | "proposed" | "ready" | "active" | "review" | "blocked" | "deferred";
export type TaskKind = "implementation" | "research" | "validation" | "defect" | "documentation" | "operation";
export interface LegacyTaskDecision {
  state: Exclude<TaskRevisionState, TaskState>;
  decision: "approve" | "needsEvidence" | "defer" | "reject" | null;
  reason: string;
}
export interface Task {
  projectId: string; id: string; version: number; currentRevisionId: string;
  title: string; content: string; contentDocumentId: string; contentRevisionId: string; kind: TaskKind | null; domainId?: string | null;
  acceptance: string; owner: string; state: TaskState;
  legacyDecision?: LegacyTaskDecision | null;
}
export function taskVisualSide(asset: { path: string; mediaType: string; size: number }): "current" | "target" | null {
  if (asset.size <= 0 || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(asset.mediaType)) return null;
  if (asset.path.startsWith("current/")) return "current";
  if (asset.path.startsWith("target/")) return "target";
  return null;
}

export function taskVisualPrototype(revision: Pick<DocumentRevision, "format" | "entrypoint" | "originalName">): boolean {
  const path = revision.entrypoint ?? revision.originalName;
  return revision.format === "html" && (path === "target.html" || path.startsWith("target/"));
}

export interface TaskRevision {
  visualEvidence?: { affectsInterface: boolean; documents: DocumentBasis[] };
  projectId: string; taskId: string; id: string; version: number;
  title: string; content: string; contentDocumentId: string; contentRevisionId: string; kind: TaskKind | null; domainId?: string | null; method?: string | null;
  acceptance: string; owner: string; state: TaskRevisionState;
  basisSetId: string | null; actorId: string; reason: string; createdAt: string;
}
export interface BasisSet {
  projectId: string; taskId: string; taskRevisionId: string; id: string;
  members: DocumentBasis[]; sealed: true;
  retentions?: BasisRetention[];
}
export interface BasisRetention {
  documentId: string; revisionId: string; observedAdoptedRevisionId: string;
  reason: string; actorId: string; createdAt: string;
}
export interface TaskDocumentLink {
  projectId: string; id: string; taskId: string; documentId: string; actorId: string; createdAt: string;
}
export interface Impact {
  projectId: string; id: string; taskId: string; taskRevisionId: string;
  documentId: string; fromRevisionId: string; toRevisionId: string;
  state: "pending" | "resolved" | "superseded"; decisionId: string | null; createdAt: string;
}
export interface BasisDecision {
  projectId: string; id: string; impactId: string; taskId: string;
  previousTaskRevisionId: string; nextTaskRevisionId: string;
  decision: "adopt" | "retain"; reason: string; actorId: string; createdAt: string;
}
export interface AppliedResult {
  status: "applied"; operationId: string; entityId: string; version?: number;
  revisionId?: string; decisionId?: string; impactIds?: string[];
  /** What the sender should know about a command that was applied: something they may have meant did not happen. */
  notices?: string[];
  queue?: { claimId: string | null; runId: string | null; held: import("./queues.js").QueueHoldCode | null };
}
export interface RejectedResult {
  status: "rejected"; operationId: string; code: string; message: string; currentVersion?: number;
}
export type CommandResult = AppliedResult | RejectedResult;
export interface Operation {
  projectId: string; id: string; actorId: string; commandHash: string;
  commandType: Command["type"] | LeaderWorkRequestType |
    "document.payload" | "reference.git" | "reference.formal" | "reference.task";
  result: CommandResult; createdAt: string;
}
export interface OutboxEvent {
  projectId: string; id: string; operationId: string; effectKey: string;
  kind: string; entityId: string; version: number; createdAt: string;
}
export interface Page<T> { items: T[]; nextCursor: string | null }
export interface DocumentTaskReference extends Pick<Task, "projectId" | "id" | "title" | "state" | "owner" | "kind" | "version" | "currentRevisionId"> {
  /** content/link/basis: the Task's own text, a link, a fixed basis. delivery: a Delivery of the Task names this Document as its artifact. origin: the Document was created by this Task's Run. */
  relations: Array<"content" | "link" | "basis" | "delivery" | "origin">;
}
export interface TaskDetail { personalHandoff?: import("./team.js").Handoff | null; assignment?: import("./session-assignments.js").TaskSessionAssignment | null; task: Task; revision: TaskRevision; basis: BasisSet | null; links: TaskDocumentLink[]; impacts: Impact[]; decisions: BasisDecision[]; proposal?: import("./workflow.js").TaskProposal | null; judgements?: import("./workflow.js").TaskJudgement[]; deliveries?: import("./workflow.js").Delivery[]; observations?: import("./workflow.js").ConsumerObservation[]; closures?: import("./workflow.js").TaskClosure[]; completion?: import("./workflow.js").TaskCompletionView }
export interface DocumentDetail { document: Document; current: DocumentRevision; adopted: DocumentRevision | null }
export const capabilities = { processMarkdown: true, basisReview: true, git: false, html: false, feishu: false, wiki: false, runtime: false } as const;

export * from "./host-disk-space.js";
export type { TaskSize, AcceptanceItem, LiveUsePlan, LiveUseResult, LiveUseCommand, LiveUseStore, TaskHandover, LiveUseRecord, TaskLiveUseView, LiveUseRejectionCode, LiveUseWaiting, LiveUseWaitingView, ImprovementSettings, OpenImprovement } from "./live-use.js";

export { pullRequestBinding, pullRequestUrl } from "./pull-request.js";
