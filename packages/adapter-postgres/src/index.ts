import { PgRoutineHealth } from "./routine-health.js";
import { PgStaffing } from "./staffing.js";
import { PgReferenceStore } from "./references.js";
import { readTaskStageFacts } from "./work-index.js";
import type { FormalSourceDecision, TaskExternalReferenceRecord, TaskExternalReferenceHead } from "@evoloop/contracts/references";
import { readdir } from "node:fs/promises";
import { parse } from "node:path";
import { fileURLToPath } from "node:url";
import { runner } from "node-pg-migrate";
import pg, { type PoolClient, type QueryResultRow } from "pg";
import { PgRuntimeStore } from "./runtime.js";
import { PgOrdinaryRunSubmissionStore } from "./ordinary-run-submission.js";
import { PgSessionRecovery } from "./session-recovery.js";
import { messageDispatchKey, PgSessionMessages } from "./session-messages.js";
import { PgSeats } from "./seats.js";
import { PgOwnSessions } from "./own-sessions.js";
import { PgNativeInputs } from "./native-input.js";
import { PgNativeObservation } from "./native-observation.js";
import { PgUsage } from "./usage.js";
import { PgTeam } from "./team.js";
import { PgFlows } from "./flow.js";
import { PgRoleSettings } from "./role-settings.js";
import { PgGoalMeasures } from "./goal-measure.js";
import { cancelAssignmentNotices, NOTICE_WITHDRAWN_TASK } from "./assignment-notices.js";
import { PgSessionAssignments } from "./session-assignments.js";
import { PgLeaderNoticePackets } from "./leader-notice-packets.js";
import { PgScheduleDispatch } from "./schedule-dispatch.js";
import { PgLiveUse } from "./live-use.js";
import { PgSessionLine } from "./session-line.js";
import { PgDecisionRequests } from "./decision-requests.js";
import { PgMessageGroups } from "./message-groups.js";
import { PgSessionObservation } from "./session-observation.js";
import { PgAllocationRelations } from "./allocation-relations.js";
import { PgRoleQueries } from "./roles.js";
import { PgSchedulingQueries } from "./scheduling-queries.js";
import { PgTaskTimingQueries } from "./task-timing.js";
import { scheduledSourceFacts } from "./schedule-source.js";
import { verifiedOrchestrationSource } from "./orchestration.js";
import { PgDocumentPayloadStore } from "./documents.js";
import { PgDiscussionQueries } from "./discussions.js";
import { PgEvaluationStore } from "./evaluation.js";
import { PgTaskAttention } from "./task-attention.js";
export { PgConnectorRoutes, PgConnectorMessageLinks } from "./message-connectors.js";
export { PgConnectorDeliveryDecisions } from "./connector-delivery-decisions.js";
export { PgTaskAttention, taskAttentionNoticeCurrent, disposeStaleTaskAttentionNotice,
  scanTaskAttentionCandidates, listDueRechecks, recordRecheckReminder, teamMemberSession,
  type DueRecheck, type RecheckReminder } from "./task-attention.js";
import type { RoleDecision, RoleHandoff, RoleHandoffEvent, RoleRecord, RoleRevision, RoleSessionBinding, RoleTrialReview } from "@evoloop/contracts/roles";
import type { RoleRuntimeRevision } from "@evoloop/contracts/role-skills";
import type { BusinessDomain, BusinessDomainRevision, HostLink, HostLinkRevision } from "@evoloop/contracts/resident-hosts";
import { PgResidentHosts } from "./resident-hosts.js";
import { claimedQueueAcceptanceSql, PgResidentQueue, type QueueGrantCheck, type QueueLeadCheck, type QueueBindingCheck } from "./queues.js";
import type { ScheduleDefinition } from "@evoloop/contracts/scheduling";
import type { DocumentPayloadRevision, RegisteredDocumentBlob } from "@evoloop/contracts/process-documents";
import type { GitSourceRef } from "@evoloop/contracts/sources";
import type {
  BasisDecision, BasisRetention, BasisSet, Document, DocumentDecision, DocumentListKind, DocumentRevision, DocumentRevisionMetadata, DocumentStatusFilter, DocumentTaskReference, Impact,
  Operation, OutboxEvent, Page, Project, Task, TaskDocumentLink, TaskRevision,
} from "@evoloop/contracts";
import type { ConsumerObservation, Delivery, Goal, GoalRevision, Stage, StageMilestone, TaskStageLink, StageReview, TaskJudgement, TaskProposal, StageRevision, TaskClosure } from "@evoloop/contracts";
import type { DeliveryIntent } from "@evoloop/contracts/orchestration";
import type { DeliveryPart } from "@evoloop/contracts/task-parts";
import { DomainError, PersistenceRejectedError, type CognitiveClosureFact, type RunDeliveryFacts, type WaitingHandoffFact, type ChildHandoffFact, type Reader, type Transaction, type UnitOfWork } from "@evoloop/contracts/ports";
import type { PreTurnReviewDecision } from "@evoloop/contracts/ports";

const { Pool } = pg;
export interface QueueAuthority {
  grant?: QueueGrantCheck;
  lead?: QueueLeadCheck;
  binding?: QueueBindingCheck;
  input?: (reader: Reader, taskId: string) => Promise<string>;
}
const maxDetailRows = 10_000;
type Row = QueryResultRow;
const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
const rowProject = (r: Row): Project => ({ id: r.project_id, title: r.title, createdAt: iso(r.created_at) });
const rowDocument = (r: Row): Document => ({ projectId: r.project_id, id: r.document_id, title: r.title, version: r.version, currentRevisionId: r.current_revision_id, adoptedRevisionId: r.adopted_revision_id, kind: r.kind, status: r.status, primaryTaskId: r.primary_task_id ?? null,
  ...(r.organization_review ? { organizationReview: r.organization_review } : {}), ...(r.report_day_text ? { reportDay: r.report_day_text } : {}),
  ...(r.kind === "organization_review" && r.document_created_at ? { createdAt: iso(r.document_created_at), updatedAt: iso(r.document_updated_at) } : {}),
  origin: r.origin_task_id ? { taskId: r.origin_task_id, taskRevisionId: r.origin_task_revision_id, runId: r.origin_run_id ?? null } : null });
const rowDocumentRevisionFields = (r: Row): Omit<DocumentRevision, "body"> => ({ projectId: r.project_id, documentId: r.document_id, id: r.revision_id,
  format: r.format, mediaType: r.media_type, originalName: r.original_name ?? `${r.document_id}.md`,
  payloadRef: r.payload_ref, entrypoint: r.entrypoint, assetsManifest: r.assets_manifest ?? [],
  contentHash: r.content_hash, author: r.author, createdAt: iso(r.created_at), previousRevisionId: r.previous_revision_id, reason: r.reason, ...(r.organization_review ? { organizationReview: r.organization_review } : {}),
  ...(r.revision_number == null ? {} : { revisionNumber: Number(r.revision_number) }) });
const rowDocumentDecision = (r: Row): DocumentDecision => ({ projectId: r.project_id, id: r.decision_id, documentId: r.document_id, revisionId: r.revision_id, actorId: r.actor_id, reason: r.reason, createdAt: iso(r.created_at) });
const rowDocumentRevision = (r: Row): DocumentRevision => ({ ...rowDocumentRevisionFields(r), body: r.body });
/** Every revision column except the body, so a history page never loads (or detoasts) document text. */
const documentRevisionMetadataColumns = `r.project_id,r.document_id,r.revision_id,r.revision_number,r.format,r.media_type,
  r.original_name,r.payload_ref,r.entrypoint,r.assets_manifest,r.content_hash,r.author,r.created_at,r.previous_revision_id,
  r.reason,r.organization_review`;
/** revision_number is a PostgreSQL integer; a larger cursor value would fail in the query instead of here. */
const maxRevisionNumber = 2_147_483_647;
/** `before` is the stored number of the last revision already returned (migration 069), never a timestamp. */
interface DocumentRevisionCursor { v: 1; projectId: string; documentId: string; before: number }
function encodeDocumentRevisionCursor(value: DocumentRevisionCursor): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}
/** A cursor is only valid for the project and document it was issued for. */
function decodeDocumentRevisionCursor(value: string, projectId: string, documentId: string): DocumentRevisionCursor {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    if (parsed.v !== 1 || parsed.projectId !== projectId || parsed.documentId !== documentId ||
      typeof parsed.before !== "number" || !Number.isSafeInteger(parsed.before) || parsed.before < 1 ||
      parsed.before > maxRevisionNumber) throw new Error("scope");
    return parsed as unknown as DocumentRevisionCursor;
  } catch {
    throw new DomainError("INVALID_CURSOR", "文档修订游标无效或不属于这份文档；请从第一页重新读取");
  }
}
/** `d`: the day of a daily report, in the list of those alone. */
interface DocumentListCursor { v: 1; t: string; id: string; d?: string }
const encodeDocumentListCursor = (value: DocumentListCursor): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
function decodeDocumentListCursor(value: string, daily: boolean): DocumentListCursor {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    if (parsed.v !== 1 || typeof parsed.t !== "string" || typeof parsed.id !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(parsed.t) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.id) ||
      (daily ? typeof parsed.d !== "string" || !/^\d{4}-\d\d-\d\d$/.test(parsed.d) : parsed.d !== undefined)) throw new Error("shape");
    return parsed as unknown as DocumentListCursor;
  } catch {
    throw new DomainError("INVALID_CURSOR", "文档列表游标无效；请从第一页重新读取");
  }
}
// Through to_jsonb, so it is null in a database of before migration 218: the tests of what migrates one read and write Documents in it.
const documentProjection = `SELECT d.*, to_jsonb(d)->>'report_day' AS report_day_text, t.task_id AS primary_task_id, current_revision.organization_review,
  current_revision.created_at AS document_updated_at,
  CASE WHEN d.kind='organization_review' THEN (SELECT min(history.created_at) FROM document_revision history
    WHERE history.project_id=d.project_id AND history.document_id=d.document_id) END AS document_created_at
  FROM process_document d
  LEFT JOIN document_revision current_revision ON current_revision.project_id=d.project_id
    AND current_revision.document_id=d.document_id AND current_revision.revision_id=d.current_revision_id
  LEFT JOIN task t ON t.project_id=d.project_id AND t.content_document_id=d.document_id`;
const legacyTaskStates = new Set(["proposed", "ready", "active", "review", "blocked", "deferred"]);
const rowTask = (r: Row): Task => ({ projectId: r.project_id, id: r.task_id, version: r.version,
  currentRevisionId: r.current_revision_id, title: r.title, content: r.content,
  contentDocumentId: r.content_document_id, contentRevisionId: r.content_revision_id, kind: r.kind, domainId: r.domain_id ?? null,
  acceptance: r.acceptance, owner: r.owner, state: r.state,
  legacyDecision: legacyTaskStates.has(r.legacy_state)
    ? { state: r.legacy_state, decision: r.legacy_judgement_decision ?? null,
      reason: r.legacy_judgement_reason ?? r.legacy_revision_reason }
    : null });
const rowTaskRevision = (r: Row): TaskRevision => ({ ...(r.visual_evidence ? { visualEvidence: r.visual_evidence } : {}), projectId: r.project_id, taskId: r.task_id, id: r.revision_id, version: r.version, title: r.title, content: r.content, contentDocumentId: r.content_document_id, contentRevisionId: r.content_revision_id, kind: r.kind, domainId: r.domain_id ?? null, ...(r.method ? { method: r.method } : {}), acceptance: r.acceptance, owner: r.owner, state: r.state, basisSetId: r.basis_set_id, actorId: r.actor_id, reason: r.reason, createdAt: iso(r.created_at) });
const rowLink = (r: Row): TaskDocumentLink => ({ projectId: r.project_id, id: r.link_id, taskId: r.task_id, documentId: r.document_id, actorId: r.actor_id, createdAt: iso(r.created_at) });
const rowImpact = (r: Row): Impact => ({ projectId: r.project_id, id: r.impact_id, taskId: r.task_id, taskRevisionId: r.task_revision_id, documentId: r.document_id, fromRevisionId: r.from_revision_id, toRevisionId: r.to_revision_id, state: r.state, decisionId: r.decision_id, createdAt: iso(r.created_at) });
const rowBasisDecision = (r: Row): BasisDecision => ({ projectId: r.project_id, id: r.decision_id, impactId: r.impact_id, taskId: r.task_id, previousTaskRevisionId: r.previous_task_revision_id, nextTaskRevisionId: r.next_task_revision_id, decision: r.decision, reason: r.reason, actorId: r.actor_id, createdAt: iso(r.created_at) });
const rowOperation = (r: Row): Operation => ({ projectId: r.project_id, id: r.operation_id, actorId: r.actor_id, commandHash: r.command_hash, commandType: r.command_type, result: r.result, createdAt: iso(r.created_at) });
const rowGoal = (r: Row): Goal => ({ projectId:r.project_id,id:r.goal_id,version:r.version,outcome:r.outcome,constraints:r.constraints,consumer:r.consumer,authority:r.authority,scope:r.scope,owner:r.owner,actorId:r.actor_id,createdAt:iso(r.created_at) });
const rowGoalRevision = (r: Row): GoalRevision => ({...rowGoal(r),reason:r.reason});
const rowStage = (r: Row): Stage => ({ projectId:r.project_id,id:r.stage_id,goalId:r.goal_id,version:r.version,deliverable:r.deliverable,learningQuestion:r.learning_question,state:r.state,actorId:r.actor_id,createdAt:iso(r.created_at) });
const rowStageRevision = (r: Row): StageRevision => ({projectId:r.project_id,stageId:r.stage_id,id:r.revision_id,version:r.version,state:r.state,deliverable:r.deliverable,learningQuestion:r.learning_question,actorId:r.actor_id,reason:r.reason,createdAt:iso(r.created_at)});
const rowMilestone = (r: Row): StageMilestone => ({ projectId:r.project_id,stageId:r.stage_id,version:r.version,shortName:r.short_name,dueOn:r.due_on_text??null,checkMethod:r.check_method,ladderKeys:r.ladder_keys,actorId:r.actor_id,reason:r.reason,updatedAt:iso(r.updated_at??r.created_at) });
const rowTaskStage = (r: Row): TaskStageLink => ({ projectId:r.project_id,taskId:r.task_id,version:r.version,stageId:r.stage_id,noStageReason:r.no_stage_reason,actorId:r.actor_id,reason:r.reason,updatedAt:iso(r.updated_at) });
const rowStageReview = (r: Row): StageReview => ({ projectId:r.project_id,id:r.review_id,stageId:r.stage_id,stageVersion:r.stage_version,supersedesReviewId:r.supersedes_review_id,adopted:r.adopted,rejected:r.rejected,gap:r.gap,nextChoice:r.next_choice,evidence:r.evidence,reason:r.reason,actorId:r.actor_id,createdAt:iso(r.created_at) });
const rowProposal = (r: Row): TaskProposal => ({ projectId:r.project_id,taskId:r.task_id,taskRevisionId:r.task_revision_id,stageId:r.stage_id,consumer:r.consumer,useRequired:r.use_required,acceptanceMode:r.acceptance_mode??null,acceptanceTarget:r.acceptance_target??null,acceptancePurpose:r.acceptance_purpose??null,acceptancePrecondition:r.acceptance_precondition??null,completionBoundary:r.completion_boundary??null,evidence:r.evidence,stopCondition:r.stop_condition,createdAt:iso(r.created_at),...(r.flow_name ? {flowName:r.flow_name,flowVersion:r.flow_version} : {}),...(r.flow_adopted_from ? {flowAdoptedFrom:{consumer:r.flow_adopted_from.consumer,acceptanceTarget:r.flow_adopted_from.acceptanceTarget??null}} : {}),
  ...(r.flow_review_conditions ? {flowReviewConditions:r.flow_review_conditions} : {}),
  ...(r.flow_released_from ? {flowReleasedFrom:{flowName:r.flow_released_from.flowName,flowVersion:Number(r.flow_released_from.flowVersion)}} : {}),
  ...(r.acceptance_items ? {acceptanceItems:r.acceptance_items} : {}), ...(r.not_pass ? {notPass:r.not_pass} : {}),
  ...(r.task_size ? {taskSize:r.task_size} : {}), ...(r.needs ? {needs:r.needs} : {}), ...(r.parts ? {parts:r.parts} : {}) });
const rowJudgement = (r: Row): TaskJudgement => ({ projectId:r.project_id,id:r.judgement_id,taskId:r.task_id,taskRevisionId:r.task_revision_id,decision:r.decision,reason:r.reason,evidence:r.evidence,relookCondition:r.relook_condition,actorId:r.actor_id,createdAt:iso(r.created_at) });
const rowDelivery = (r: Row): Delivery => ({ projectId:r.project_id,id:r.delivery_id,taskId:r.task_id,taskRevisionId:r.task_revision_id,runId:r.run_id??null,sourceRunVersion:r.source_run_version??null,submittedByActorId:r.submitted_by_actor_id??null,...(r.recorded_after_run?{recordedAfterRun:true}:{}),artifactRef:r.artifact_ref,artifactRevision:r.artifact_revision,contentHash:r.content_hash,...(r.parts?{parts:r.parts}:{}),technicalResult:r.technical_result,technicalEvidence:r.technical_evidence,reason:r.reason,actorId:r.actor_id,createdAt:iso(r.created_at) });
const rowObservation = (r: Row): ConsumerObservation => ({ projectId:r.project_id,id:r.observation_id,taskId:r.task_id,deliveryId:r.delivery_id,
  observer:r.observer,observerKind:r.observer_kind,result:r.result,evidence:r.evidence,reason:r.reason,actorId:r.actor_id,createdAt:iso(r.created_at),
  ...(r.condition_review ? { conditionReview: r.condition_review } : {}), ...(r.review_verdict ? { reviewVerdict: r.review_verdict, verdict: r.review_verdict } : {}) });
const rowClosure = (r: Row): TaskClosure => ({ projectId:r.project_id,id:r.closure_id,taskId:r.task_id,taskRevisionId:r.task_revision_id,deliveryId:r.delivery_id??null,decisionId:r.decision_id??null,sourceInboxId:r.source_inbox_id??null,sourceEventId:r.source_event_id??null,sourceTaskId:r.source_task_id??null,waitingInboxId:r.waiting_inbox_id??null,handoffDispatchId:r.handoff_dispatch_id??null,handoffTaskId:r.handoff_task_id??null,acceptanceResult:r.acceptance_result,acceptanceEvidence:r.acceptance_evidence,reason:r.reason,actorId:r.actor_id,createdAt:iso(r.created_at) });
const taskReadProjection = `FROM task t
  JOIN task_revision tr ON tr.project_id=t.project_id AND tr.task_id=t.task_id AND tr.revision_id=t.current_revision_id
  JOIN document_revision dr ON dr.project_id=t.project_id AND dr.document_id=t.content_document_id
    AND dr.revision_id=t.content_revision_id
  LEFT JOIN LATERAL (
    SELECT j.decision,j.reason FROM task_judgement j
    WHERE j.project_id=t.project_id AND j.task_id=t.task_id AND j.task_revision_id=tr.revision_id
      AND tr.state IN ('proposed','ready','active','review','blocked','deferred')
    ORDER BY j.created_at DESC,j.judgement_id DESC LIMIT 1
  ) legacy_judgement ON true`;
function pageLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError("page limit must be 1..100");
  return limit;
}
function bounded<T>(items: T[], label: string): T[] {
  if (items.length > maxDetailRows) throw new DomainError("RESULT_TOO_LARGE", `${label} exceeds ${maxDetailRows}; use a bounded query`);
  return items;
}
function page<T>(rows: Row[], limit: number, map: (row: Row) => T, id: (row: Row) => string): Page<T> {
  const hasMore = rows.length > limit;
  const chosen = rows.slice(0, limit);
  return { items: chosen.map(map), nextCursor: hasMore ? id(chosen[chosen.length - 1]!) : null };
}

/** Exported for work-index, which compares revisions inside its own snapshot. */
export class PgReader implements Reader {
  getPreTurnReviewDecision(id:string){return this.runtime.getPreTurnReviewDecision(id);}
  readonly taskTiming: PgTaskTimingQueries;
  readonly attention: PgTaskAttention;
  sessionObservation(scope: string, viewer?: string) { return new PgSessionObservation(this.client, this.projectId, scope, viewer); }
  allocationRelations(scope: string) { return new PgAllocationRelations(this.client, this.projectId, scope); }
  readonly queue: PgResidentQueue;
  readonly sessionMessages: PgSessionMessages;
  readonly seats: PgSeats;
  readonly ownSessions: PgOwnSessions;
  readonly nativeInputs: PgNativeInputs;
  readonly nativeObservation: PgNativeObservation;
  readonly usage: PgUsage;
  readonly recovery: PgSessionRecovery;
  readonly team: PgTeam;
  readonly flows: PgFlows;
  readonly roleSettings: PgRoleSettings;
  readonly goalMeasures: PgGoalMeasures;
  readonly sessionAssignments: PgSessionAssignments;
  readonly leaderNoticePackets: PgLeaderNoticePackets;
  readonly sessionLines: PgSessionLine;
  readonly liveUse: PgLiveUse;
  readonly scheduleDispatch: PgScheduleDispatch;
  readonly scheduleHealth: PgRoutineHealth;
  readonly staffing: PgStaffing;
  readonly decisionRequests: PgDecisionRequests;
  readonly messageGroups: PgMessageGroups;
  protected readonly runtime: PgRuntimeStore;
  protected readonly roles: PgRoleQueries;
  protected readonly residents: PgResidentHosts;
  protected readonly scheduling: PgSchedulingQueries;
  protected readonly references: PgReferenceStore;
  protected readonly payloads: PgDocumentPayloadStore;
  protected readonly discussions: PgDiscussionQueries;
  protected readonly evaluations: PgEvaluationStore;
  constructor(protected readonly client: PoolClient, protected readonly projectId: string,
    queueAuthority: QueueAuthority = {}) {
    this.attention = new PgTaskAttention(client, projectId);
    this.references = new PgReferenceStore(client, projectId);
    this.runtime = new PgRuntimeStore(client, projectId);
    this.recovery = new PgSessionRecovery(client, projectId);
    this.sessionMessages = new PgSessionMessages(client, projectId);
    this.seats = new PgSeats(client, projectId);
    this.ownSessions = new PgOwnSessions(client, projectId);
    this.nativeInputs = new PgNativeInputs(client, projectId);
    this.nativeObservation = new PgNativeObservation(client, projectId);
    this.usage = new PgUsage(client, projectId);
    this.team = new PgTeam(client, projectId);
    this.flows = new PgFlows(client, projectId);
    this.roleSettings = new PgRoleSettings(client, projectId);
    this.goalMeasures = new PgGoalMeasures(client, projectId);
    this.sessionAssignments = new PgSessionAssignments(client, projectId);
    this.leaderNoticePackets = new PgLeaderNoticePackets(client, projectId);
    this.sessionLines = new PgSessionLine(client, projectId);
    this.liveUse = new PgLiveUse(client, projectId);
    this.scheduleDispatch = new PgScheduleDispatch(client, projectId);
    this.scheduleHealth = new PgRoutineHealth(client, projectId);
    this.staffing = new PgStaffing(client, projectId);
    this.decisionRequests = new PgDecisionRequests(client, projectId);
    this.messageGroups = new PgMessageGroups(client, projectId);
    this.roles = new PgRoleQueries(client, projectId);
    this.residents = new PgResidentHosts(client, projectId);
    this.scheduling = new PgSchedulingQueries(client, projectId);
    this.taskTiming = new PgTaskTimingQueries(client, projectId);
    this.payloads = new PgDocumentPayloadStore(client, projectId);
    this.discussions = new PgDiscussionQueries(client, projectId);
    this.evaluations = new PgEvaluationStore(client, projectId);
    this.queue = new PgResidentQueue(client, projectId,
      queueAuthority.grant ?? (async () => false),
      async (_client, _projectId, taskId) => queueAuthority.input ? queueAuthority.input(this, taskId) : "",
      queueAuthority.lead ?? (async () => false), queueAuthority.binding ?? (async () => false));
  }
  getEvaluation(id: string, revisionId?: string) { return this.evaluations.getEvaluation(id, revisionId); }
  listEvaluations(limit: number, cursor?: string, taskId?: string, knowledgePageId?: string) { return this.evaluations.listEvaluations(limit, cursor, taskId, knowledgePageId); }
  listEvaluationRevisions(id: string) { return this.evaluations.listEvaluationRevisions(id); }
  listEvaluationAttempts(id: string, revisionId: string) { return this.evaluations.listEvaluationAttempts(id, revisionId); }
  listEvaluationAssessments(id: string, revisionId: string) { return this.evaluations.listEvaluationAssessments(id, revisionId); }
  listEvaluationConclusions(id: string, revisionId: string) { return this.evaluations.listEvaluationConclusions(id, revisionId); }
  getDiscussion(id: string) { return this.discussions.getDiscussion(id); }
  listDiscussions(limit: number, cursor?: string, kind?: import("@evoloop/contracts").DiscussionRecord['kind']) { return this.discussions.listDiscussions(limit, cursor, kind); }
  listDiscussionEvents(id: string) { return this.discussions.listDiscussionEvents(id); }
  getTaskExternalHead(taskId:string,slotId:string){return this.references.getTaskExternalHead(taskId,slotId);}
  getTaskExternalSnapshot(taskId:string,revisionId:string,slotId:string){return this.references.getTaskExternalSnapshot(taskId,revisionId,slotId);}
  listTaskExternalSnapshot(taskId:string,revisionId:string){return this.references.listTaskExternalSnapshot(taskId,revisionId);}
  listTaskExternalReferences(taskId:string){return this.references.listTaskExternalReferences(taskId);}
  listFormalSourceDecisions(id:string){return this.references.listFormalSourceDecisions(id);}
  getRole(id: string) { return this.roles.getRole(id); }
  getLastStandingRevision(id: string) { return this.roles.getLastStandingRevision(id); }
  listRoles(limit?: number, cursor?: string) { return this.roles.listRoles(limit, cursor); }
  listRevisions(id: string) { return this.roles.listRevisions(id); }
  listReviews(id: string) { return this.roles.listReviews(id); }
  listHandoffs(id: string) { return this.roles.listHandoffs(id); }
  listSessionBindings(id: string) { return this.roles.listSessionBindings(id); }
  getRoleRuntime(id: string) { return this.roles.getRoleRuntime(id); }
  listRoleRuntimeRevisions(id: string) { return this.roles.listRoleRuntimeRevisions(id); }
  getBusinessDomain(id: string) { return this.residents.getBusinessDomain(id); }
  listBusinessDomains() { return this.residents.listBusinessDomains(); }
  listBusinessDomainRevisions(id: string) { return this.residents.listBusinessDomainRevisions(id); }
  getHostLink(id: string) { return this.residents.getHostLink(id); }
  listHostLinks(roleId: string) { return this.residents.listHostLinks(roleId); }
  listHostLinkRevisions(id: string) { return this.residents.listHostLinkRevisions(id); }
  getSchedule(id: string) { return this.scheduling.getSchedule(id); }
  getManagedScheduleLoop(id: string) { return this.scheduling.getManagedScheduleLoop(id); }
  listSchedules() { return this.scheduling.listSchedules(); }
  getTaskScheduleOrigin(taskId: string) { return this.scheduling.getTaskScheduleOrigin(taskId); }
  listScheduleRevisions(id: string) { return this.scheduling.listScheduleRevisions(id); }
  listOccurrences(id: string) { return this.scheduling.listOccurrences(id); }
  getDocumentPayloadRevision(documentId: string, revisionId: string) { return this.payloads.getDocumentPayloadRevision(documentId, revisionId); }
  listDocumentAssets(documentId: string, revisionId: string) { return this.payloads.listDocumentAssets(documentId, revisionId); }
  getRegisteredBlob(id: string) { return this.payloads.getRegisteredBlob(id); }
  getGitSourceRef(id: string) { return this.payloads.getGitSourceRef(id); }
  getRuntimeSession(id: string) { return this.runtime.getRuntimeSession(id); }
  listRuntimeSessions() { return this.runtime.listRuntimeSessions(); }
  getRuntimeRun(id: string) { return this.runtime.getRuntimeRun(id); }
  async getClaimedQueueAcceptanceForTask(taskId: string): Promise<{consumerId:string;runId:string}|null> {
    const result = await this.client.query(`${claimedQueueAcceptanceSql("$1", "$2")} LIMIT 2`, [this.projectId, taskId]);
    if(result.rows.length>1)throw new DomainError("QUEUE_AMBIGUOUS","multiple active Queue claims require reconciliation");
    return result.rows[0]?{consumerId:result.rows[0].consumer_id,runId:result.rows[0].run_id}:null;
  }
  async listTaskDependencyBlockers(taskId: string): Promise<import("@evoloop/contracts/ports").TaskDependencyBlocker[]> {
    const relation=await this.client.query("SELECT to_regclass('task_dependency') AS relation");
    if(!relation.rows[0]?.relation)return [];
    const result=await this.client.query(`SELECT d.depends_on_task_id,dt.title,dt.state,dt.current_revision_id,d.reason
      FROM task_dependency d
      JOIN task dt ON dt.project_id=d.project_id AND dt.task_id=d.depends_on_task_id
      WHERE d.project_id=$1 AND d.task_id=$2 AND NOT (
        EXISTS(SELECT 1 FROM task_closure c WHERE c.project_id=d.project_id
          AND c.task_id=d.depends_on_task_id AND c.task_revision_id=dt.current_revision_id)
        OR EXISTS(SELECT 1 FROM resident_queue_claim q
          JOIN resident_queue_attempt a ON a.project_id=q.project_id AND a.claim_id=q.claim_id
          WHERE q.project_id=d.project_id AND q.task_id=d.depends_on_task_id
            AND q.release_kind='accepted' AND a.task_revision_id=dt.current_revision_id)
        OR task_prerequisite_handed_over(d.project_id,d.task_id,d.depends_on_task_id))
      ORDER BY dt.title,d.depends_on_task_id LIMIT 101`,[this.projectId,taskId]);
    if(result.rows.length>100)throw new DomainError("RESULT_TOO_LARGE","Task dependency gate exceeds 100 prerequisites");
    return result.rows.map(row=>({taskId:row.depends_on_task_id,title:row.title,state:row.state,
      currentRevisionId:row.current_revision_id,reason:row.reason}));
  }
  listRuntimeRuns(taskId?: string) { return this.runtime.listRuntimeRuns(taskId); }
  listRuntimeEvents(runId: string) { return this.runtime.listRuntimeEvents(runId); }
  listRuntimeSessionEvents(sessionId: string) { return this.runtime.listRuntimeSessionEvents(sessionId); }
  listRuntimeHostEvents(limit: number) { return this.runtime.listRuntimeHostEvents(limit); }
  async getGoal(id: string): Promise<Goal | null> {
    const r=await this.client.query("SELECT * FROM project_goal WHERE project_id=$1 AND goal_id=$2",[this.projectId,id]); return r.rows[0]?rowGoal(r.rows[0]):null;
  }
  async listGoals(limit:number,cursor?:string):Promise<Page<Goal>> {
    pageLimit(limit); const r=await this.client.query("SELECT * FROM project_goal WHERE project_id=$1 AND ($2::uuid IS NULL OR goal_id>$2::uuid) ORDER BY goal_id LIMIT $3",[this.projectId,cursor??null,limit+1]); return page(r.rows,limit,rowGoal,x=>x.goal_id);
  }
  async listGoalRevisions(goalId:string):Promise<GoalRevision[]> {const r=await this.client.query("SELECT * FROM goal_revision WHERE project_id=$1 AND goal_id=$2 ORDER BY version LIMIT $3",[this.projectId,goalId,maxDetailRows+1]);return bounded(r.rows.map(rowGoalRevision),"goal revisions");}
  async getStageMilestone(stageId:string):Promise<StageMilestone|null> {const r=await this.client.query("SELECT *,to_char(due_on,'YYYY-MM-DD') AS due_on_text FROM stage_milestone WHERE project_id=$1 AND stage_id=$2",[this.projectId,stageId]);return r.rows[0]?rowMilestone(r.rows[0]):null;}
  async listStageMilestoneHistory(stageId:string):Promise<StageMilestone[]> {const r=await this.client.query("SELECT *,to_char(due_on,'YYYY-MM-DD') AS due_on_text FROM stage_milestone_history WHERE project_id=$1 AND stage_id=$2 ORDER BY version LIMIT $3",[this.projectId,stageId,maxDetailRows+1]);return bounded(r.rows.map(rowMilestone),"stage milestone history");}
  async listStageMilestones():Promise<StageMilestone[]> {const r=await this.client.query("SELECT *,to_char(due_on,'YYYY-MM-DD') AS due_on_text FROM stage_milestone WHERE project_id=$1 ORDER BY stage_id LIMIT $2",[this.projectId,maxDetailRows+1]);return bounded(r.rows.map(rowMilestone),"stage milestones");}
  listTaskStageFacts() {return readTaskStageFacts(this.client,this.projectId);}
  async getTaskStage(taskId:string):Promise<TaskStageLink|null> {const r=await this.client.query("SELECT * FROM task_stage WHERE project_id=$1 AND task_id=$2",[this.projectId,taskId]);return r.rows[0]?rowTaskStage(r.rows[0]):null;}
  async getStage(id:string):Promise<Stage|null> { const r=await this.client.query("SELECT * FROM project_stage WHERE project_id=$1 AND stage_id=$2",[this.projectId,id]);return r.rows[0]?rowStage(r.rows[0]):null; }
  async listStages(goalId?:string):Promise<Stage[]> { const r=await this.client.query("SELECT * FROM project_stage WHERE project_id=$1 AND ($2::uuid IS NULL OR goal_id=$2::uuid) ORDER BY created_at,stage_id LIMIT $3",[this.projectId,goalId??null,maxDetailRows+1]);return bounded(r.rows.map(rowStage),"stages"); }
  async listStageRevisions(stageId:string):Promise<StageRevision[]> {const r=await this.client.query("SELECT * FROM stage_revision WHERE project_id=$1 AND stage_id=$2 ORDER BY version LIMIT $3",[this.projectId,stageId,maxDetailRows+1]);return bounded(r.rows.map(rowStageRevision),"stage revisions");}
  async listStageReviews(stageId:string):Promise<StageReview[]> { const r=await this.client.query("SELECT * FROM stage_review WHERE project_id=$1 AND stage_id=$2 ORDER BY stage_version,review_id LIMIT $3",[this.projectId,stageId,maxDetailRows+1]);return bounded(r.rows.map(rowStageReview),"stage reviews"); }
  async countLiveSessionsForRole(roleId: string): Promise<number> {
    const { rows } = await this.client.query("SELECT count(*)::int AS count FROM runtime_session WHERE project_id=$1 AND role_id=$2 AND state<>'closed'", [this.projectId, roleId]);
    return rows[0].count;
  }
  async openTaskCommunicationParticipants(taskId: string) {
    const { rows } = await this.client.query<{ actor_id: string | null; session_id: string | null; flow_role: "checker" | "author" | null }>(`
      WITH open_task AS (
        SELECT current_revision_id FROM task WHERE project_id=$1 AND task_id=$2 AND state NOT IN ('done','cancelled')
      ), assignment AS (
        SELECT * FROM task_session_assignment WHERE project_id=$1 AND task_id=$2 AND state IN ('assigned','accepted')
      ), live_line AS (
        SELECT * FROM session_line_entry WHERE project_id=$1 AND task_id=$2
          AND (state IN ('queued','suspended','starting') OR (state='started' AND run_ended_at IS NULL))
      ), handoff AS (
        SELECT * FROM task_handoff_revision WHERE project_id=$1 AND task_id=$2 ORDER BY version DESC LIMIT 1
      ), proposal AS (
        SELECT p.consumer FROM task_proposal p JOIN task_revision r
          ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
        WHERE p.project_id=$1 AND p.task_id=$2 ORDER BY r.version DESC LIMIT 1
      ), claimed_channel AS (
        SELECT d.collaboration_recipient_actor_id recipient, d.collaboration_issuer_actor_id issuer, c.session_id
        FROM resident_queue_claim c
        JOIN LATERAL (SELECT a.run_id FROM resident_queue_attempt a
          WHERE a.project_id=c.project_id AND a.claim_id=c.claim_id ORDER BY a.sequence DESC LIMIT 1) latest ON true
        JOIN discussion d ON d.project_id=c.project_id AND d.collaboration_run_id=latest.run_id
          AND d.task_id=c.task_id AND d.collaboration_session_id=c.session_id AND d.kind='task_collaboration'
        WHERE c.project_id=$1 AND c.task_id=$2 AND c.released_at IS NULL
      ), participants(actor_id,session_id) AS (
        SELECT recipient,session_id FROM claimed_channel
        UNION SELECT issuer,NULL FROM claimed_channel
        UNION SELECT NULL,u.session_id FROM runtime_run u WHERE u.project_id=$1 AND u.task_id=$2
          AND u.state IN ('requested','dispatching','running','unknown')
          AND NOT EXISTS (SELECT 1 FROM resident_queue_attempt a WHERE a.project_id=u.project_id AND a.run_id=u.run_id)
        UNION
        SELECT recipient_actor_id, target_id FROM assignment WHERE target_kind='owned' AND recipient_actor_id IS NOT NULL
        UNION SELECT r.actor_id, NULL FROM assignment a JOIN task_session_assignment_revision r
          ON r.project_id=a.project_id AND r.task_id=a.task_id AND r.state='assigned'
          AND r.version=CASE WHEN a.state='assigned' THEN a.version ELSE a.version-1 END
        UNION SELECT source_actor_id, NULL FROM live_line
        UNION SELECT pinned_actor_id, session_id FROM live_line WHERE pinned_actor_id IS NOT NULL
        UNION SELECT consumer, NULL FROM proposal
        UNION SELECT recipient_actor_id, session_id FROM task_acceptance_relay JOIN open_task ON task_revision_id=current_revision_id
          WHERE project_id=$1 AND task_id=$2 AND state IN ('pending','blocked','linked')
        UNION SELECT recipient_actor_id, NULL FROM handoff JOIN open_task ON task_revision_id=current_revision_id WHERE state IN ('assigned','accepted')
        UNION SELECT assigned_by, NULL FROM handoff JOIN open_task ON task_revision_id=current_revision_id WHERE state IN ('assigned','accepted')
      ), latest_delivery AS (
        SELECT d.* FROM delivery d JOIN open_task ON d.task_revision_id=open_task.current_revision_id
        WHERE d.project_id=$1 AND d.task_id=$2 ORDER BY d.created_at DESC, d.delivery_id DESC LIMIT 1
      ), flow_check AS (
        SELECT to_jsonb(q) j FROM delivery_acceptance_queue q JOIN latest_delivery d ON d.delivery_id=q.delivery_id
        WHERE q.project_id=$1 AND COALESCE(to_jsonb(q)->>'check_id','')<>''
          -- Only while the check is open: queued or sent and its checker has not recorded an observation on it yet.
          AND q.state IN ('waiting','reserved','sent') AND NOT EXISTS (SELECT 1 FROM consumer_observation o
            WHERE o.project_id=q.project_id AND o.delivery_id=q.delivery_id AND o.observer=q.recipient)
      ), flow_people(actor_id,session_id,flow_role) AS (
        -- The checkers a Flow queued on the current Delivery and that Delivery's author talk about it directly.
        SELECT j->>'recipient', COALESCE(j->>'session_id',j->>'seat_session_id')::uuid, 'checker' FROM flow_check
        UNION SELECT COALESCE(d.submitted_by_actor_id,d.actor_id), u.session_id, 'author' FROM latest_delivery d
          LEFT JOIN runtime_run u ON u.project_id=d.project_id AND u.run_id=d.run_id
          WHERE EXISTS (SELECT 1 FROM flow_check)
      )
      SELECT actor_id,session_id,NULL AS flow_role FROM participants WHERE (actor_id<>'' OR session_id IS NOT NULL) AND EXISTS (SELECT 1 FROM open_task)
      UNION ALL SELECT actor_id,session_id,flow_role FROM flow_people WHERE actor_id<>''
    `, [this.projectId, taskId]);
    return rows.map(row => ({actorId:row.actor_id, sessionId:row.session_id, ...(row.flow_role ? {flowRole:row.flow_role} : {})}));
  }
  async getTaskProposal(taskId:string,taskRevisionId?:string):Promise<TaskProposal|null> { const r=await this.client.query(`SELECT p.* FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
    JOIN task_revision target ON target.project_id=p.project_id AND target.task_id=p.task_id
      AND target.revision_id=COALESCE($3::uuid,(SELECT current_revision_id FROM task WHERE project_id=$1 AND task_id=$2))
    WHERE p.project_id=$1 AND p.task_id=$2 AND r.version<=target.version ORDER BY r.version DESC LIMIT 1`,[this.projectId,taskId,taskRevisionId??null]);return r.rows[0]?rowProposal(r.rows[0]):null; }
  async getSignedRunSubmitter(runId:string,taskId:string,taskRevisionId:string,actorId:string,
    deliveryOperationId:string,expectedTaskVersion:number,intent:DeliveryIntent&{parts?:DeliveryPart[]}):Promise<string|null> {
    const args=[this.projectId,runId,taskId,taskRevisionId,actorId,deliveryOperationId,JSON.stringify(intent),expectedTaskVersion];
    const worker=await this.client.query(`SELECT s.data->>'submittedBy' AS actor_id FROM orchestration_submission s
      JOIN runtime_run r ON r.project_id=s.project_id AND r.run_id=$2::uuid
      WHERE s.project_id=$1 AND r.task_id=$3::uuid AND r.task_revision_id=$4::uuid
        AND s.data->>'runInputHash'=r.input_hash AND s.data->>'runId'=$2::text AND s.data->>'taskId'=$3::text
        AND s.data->>'taskRevisionId'=$4::text AND s.data->>'submittedBy'=$5::text
        AND s.data->>'deliveryOperationId'=$6::text AND s.data->'deliveryIntent'=$7::jsonb
        AND (s.data->>'expectedTaskVersion')::int=$8 AND s.state IN ('sealing','unknown','sealed') LIMIT 1`,args);
    if(worker.rows[0]?.actor_id)return worker.rows[0].actor_id as string;
    const ordinaryExists=await this.client.query("SELECT to_regclass('ordinary_run_submission') AS relation");
    if(!ordinaryExists.rows[0]?.relation)return null;
    const ordinary=await this.client.query(`SELECT s.submitted_by AS actor_id FROM ordinary_run_submission s
      JOIN runtime_run r ON r.project_id=s.project_id AND r.run_id=s.run_id
      WHERE s.project_id=$1 AND s.run_id=$2 AND s.task_id=$3 AND s.task_revision_id=$4
        AND r.task_id=s.task_id AND r.task_revision_id=s.task_revision_id
        AND r.session_id=s.session_id AND r.input_hash=s.run_input_hash
        AND submitted_by=$5 AND delivery_operation_id=$6 AND delivery_intent=$7::jsonb
        AND expected_task_version=$8 AND s.terminal_run_version=r.version
        AND s.state IN ('sealing','unknown','sealed') LIMIT 1`,args);
    return ordinary.rows[0]?.actor_id??null;
  }
  async getRunDeliveryFacts(runId:string):Promise<RunDeliveryFacts> {
    const store=new PgOrdinaryRunSubmissionStore(this.client,this.projectId);
    let fixedRecipient:string|null=null;
    // An unreadable queue handoff has no recipient fact; the caller then names nobody instead of failing differently.
    try { fixedRecipient=await store.getFixedRecipient(runId); }
    catch(error){ if(!(error instanceof DomainError))throw error; }
    const ordinary=await store.get(runId);
    const worker=ordinary?null:await this.client.query(`SELECT state FROM orchestration_submission
      WHERE project_id=$1 AND data->>'runId'=$2::text LIMIT 1`,[this.projectId,runId]);
    const delivered=await this.client.query(`SELECT delivery_id FROM delivery WHERE project_id=$1 AND run_id=$2
      ORDER BY created_at,delivery_id LIMIT 1`,[this.projectId,runId]);
    const ended=await this.client.query(`SELECT created_at FROM runtime_record_event WHERE project_id=$1 AND run_id=$2
      AND kind='run.status' AND detail ~ '^(completed|failed|interrupted)(;|:|$)' ORDER BY sequence DESC LIMIT 1`,[this.projectId,runId]);
    return {fixedRecipient,submissionState:ordinary?.state??worker?.rows[0]?.state??null,
      managed:await store.hasManagedDispatch(runId),deliveryId:delivered.rows[0]?.delivery_id??null,
      endedAt:ended.rows[0]?iso(ended.rows[0].created_at):null};
  }
  async listTaskJudgements(taskId:string):Promise<TaskJudgement[]> {const r=await this.client.query("SELECT j.* FROM task_judgement j JOIN task_revision r ON r.project_id=j.project_id AND r.task_id=j.task_id AND r.revision_id=j.task_revision_id WHERE j.project_id=$1 AND j.task_id=$2 ORDER BY r.version,j.created_at,j.judgement_id LIMIT $3",[this.projectId,taskId,maxDetailRows+1]);return bounded(r.rows.map(rowJudgement),"task judgements");}
  async getDelivery(id:string):Promise<Delivery|null> {const r=await this.client.query("SELECT * FROM delivery WHERE project_id=$1 AND delivery_id=$2",[this.projectId,id]);return r.rows[0]?rowDelivery(r.rows[0]):null;}
  async getPreconditionMark(deliveryId:string):Promise<{markId:string;actorId:string;evidence:string;createdAt:string;satisfiedAt:string|null}|null> {const r=await this.client.query("SELECT m.* FROM task_acceptance_precondition_mark m WHERE m.project_id=$1 AND m.delivery_id=$2 AND NOT EXISTS(SELECT 1 FROM task_acceptance_precondition_mark_void v WHERE v.project_id=m.project_id AND v.mark_id=m.mark_id) ORDER BY m.generation DESC LIMIT 1",[this.projectId,deliveryId]);const row=r.rows[0];return row?{markId:row.mark_id,actorId:row.actor_id,evidence:row.evidence,createdAt:iso(row.created_at),satisfiedAt:row.satisfied_at?iso(row.satisfied_at):null}:null;}
  async latestPreconditionMark(deliveryId:string):Promise<{markId:string;generation:number;voided:boolean}|null> {const r=await this.client.query("SELECT m.mark_id,m.generation,EXISTS(SELECT 1 FROM task_acceptance_precondition_mark_void v WHERE v.project_id=m.project_id AND v.mark_id=m.mark_id) AS voided FROM task_acceptance_precondition_mark m WHERE m.project_id=$1 AND m.delivery_id=$2 ORDER BY m.generation DESC LIMIT 1",[this.projectId,deliveryId]);const row=r.rows[0];return row?{markId:row.mark_id,generation:row.generation,voided:row.voided===true}:null;}
  async listDeliveries(taskId:string):Promise<Delivery[]> {const r=await this.client.query("SELECT d.* FROM delivery d JOIN task_revision r ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id WHERE d.project_id=$1 AND d.task_id=$2 ORDER BY r.version LIMIT $3",[this.projectId,taskId,maxDetailRows+1]);return bounded(r.rows.map(rowDelivery),"deliveries");}
  async listObservations(taskId:string):Promise<ConsumerObservation[]> {const r=await this.client.query("SELECT * FROM consumer_observation WHERE project_id=$1 AND task_id=$2 ORDER BY sequence LIMIT $3",[this.projectId,taskId,maxDetailRows+1]);return bounded(r.rows.map(rowObservation),"observations");}
  async listTaskClosures(taskId:string):Promise<TaskClosure[]> {const r=await this.client.query("SELECT * FROM task_closure WHERE project_id=$1 AND task_id=$2 ORDER BY created_at,closure_id LIMIT $3",[this.projectId,taskId,maxDetailRows+1]);return bounded(r.rows.map(rowClosure),"task closures");}
  async getCognitiveClosureFact(decisionId:string):Promise<CognitiveClosureFact|null> {
    const r=await this.client.query(`SELECT d.decision_id,d.data->>'actorId' AS actor_id,d.data->>'kind' AS kind,
      d.data->>'createdAtUtc' AS decided_at_utc,
      dispatch.dispatch_id,dispatch.task_id,dispatch.loop_id,dispatch.inbox_id AS source_inbox_id,
      dispatch.data->>'purpose' AS purpose,dispatch.data->>'recipientRoleId' AS recipient_role_id,
      dispatch.data->>'outcome' AS outcome,loop.data->>'cognitiveRoleId' AS cognitive_role_id,loop.state AS loop_state,
      source_inbox.source_event_id,source_out.kind AS source_out_kind,
      source_event.kind AS source_event_kind,run.run_id,run.task_revision_id,run.state AS run_state,
      CASE WHEN source_out.kind='observation.record' AND source_delivery.delivery_id IS NOT NULL
             AND source_delivery.actor_id<>source_observation.actor_id THEN source_observation.task_id
           WHEN source_out.kind='document' AND source_doc.kind='issue' THEN source_doc.origin_task_id
           WHEN source_event.kind IN ('worker.outcome','dispatch.gap') THEN source_dispatch.task_id
           ELSE NULL END AS source_task_id
    FROM orchestration_decision d
    JOIN orchestration_dispatch dispatch ON dispatch.project_id=d.project_id AND dispatch.dispatch_id=d.dispatch_id
      AND dispatch.state='completed' AND dispatch.data->>'purpose'='cognition'
    JOIN orchestration_loop loop ON loop.project_id=dispatch.project_id AND loop.loop_id=dispatch.loop_id
      AND dispatch.data->>'recipientRoleId'=loop.data->>'cognitiveRoleId'
    JOIN orchestration_inbox source_inbox ON source_inbox.project_id=dispatch.project_id
      AND source_inbox.inbox_id=dispatch.inbox_id AND source_inbox.loop_id=dispatch.loop_id
      AND source_inbox.source_event_id=(dispatch.data->>'sourceEventId')::uuid
      AND source_inbox.purpose='cognitive_review' AND source_inbox.state='disposed'
      AND source_inbox.data->>'disposition'='dispatch'
    JOIN runtime_run run ON run.project_id=dispatch.project_id
      AND run.run_id=(dispatch.data->>'runtimeRunId')::uuid AND run.task_id=dispatch.task_id
      AND run.state IN ('completed','failed','interrupted')
      AND d.data->>'runId'=run.run_id::text AND d.data->>'taskId'=run.task_id::text
    JOIN orchestration_event signed ON signed.project_id=d.project_id AND signed.entity_id=d.decision_id
      AND signed.loop_id=dispatch.loop_id AND signed.kind='worker.decision'
      AND signed.actor_id=d.data->>'actorId' AND signed.detail->>'runId'=run.run_id::text
    JOIN orchestration_operation signed_op ON signed_op.project_id=signed.project_id
      AND signed_op.operation_id=signed.operation_id AND signed_op.actor_id=signed.actor_id
      AND signed_op.result->>'entityId'=d.decision_id::text
    JOIN orchestration_event settled ON settled.project_id=dispatch.project_id
      AND settled.loop_id=dispatch.loop_id AND settled.entity_id=dispatch.dispatch_id
      AND settled.kind='worker.outcome' AND settled.detail->>'decisionId'=d.decision_id::text
      AND settled.detail->>'outcome'=dispatch.data->>'outcome'
    JOIN orchestration_operation settled_op ON settled_op.project_id=settled.project_id
      AND settled_op.operation_id=settled.operation_id AND settled_op.actor_id=settled.actor_id
      AND settled_op.result->>'entityId'=dispatch.dispatch_id::text
    LEFT JOIN outbox_event source_out ON source_out.project_id=source_inbox.project_id AND source_out.event_id=source_inbox.source_event_id
    LEFT JOIN operation_journal source_op ON source_op.project_id=source_out.project_id
      AND source_op.operation_id=source_out.operation_id AND source_op.result->>'status'='applied'
    LEFT JOIN consumer_observation source_observation ON source_observation.project_id=source_out.project_id
      AND source_observation.observation_id::text=source_op.result->>'revisionId'
      AND source_observation.task_id=source_out.entity_id AND source_observation.actor_id=source_op.actor_id
      AND source_op.command_type='observation.record'
      AND source_out.kind='observation.record'
    LEFT JOIN delivery source_delivery ON source_delivery.project_id=source_observation.project_id
      AND source_delivery.delivery_id=source_observation.delivery_id
      AND source_delivery.task_id=source_observation.task_id
    LEFT JOIN process_document source_doc ON source_doc.project_id=source_out.project_id AND source_doc.document_id=source_out.entity_id
    LEFT JOIN document_revision source_revision ON source_revision.project_id=source_doc.project_id
      AND source_revision.document_id=source_doc.document_id
      AND source_revision.revision_id::text=source_op.result->>'revisionId'
      AND source_revision.previous_revision_id IS NULL AND source_revision.author=source_op.actor_id
    LEFT JOIN orchestration_event source_event ON source_event.project_id=source_inbox.project_id AND source_event.event_id=source_inbox.source_event_id
    LEFT JOIN orchestration_dispatch source_dispatch ON source_dispatch.project_id=source_event.project_id AND source_dispatch.dispatch_id=source_event.entity_id
    WHERE d.project_id=$1 AND d.decision_id=$2 AND (
      (source_event.kind='loop.enrolled' AND source_event.loop_id=dispatch.loop_id
        AND source_event.event_id=(loop.data->>'bootstrapEventId')::uuid)
      OR (source_out.kind='observation.record' AND source_op.command_type='observation.record'
        AND source_delivery.delivery_id IS NOT NULL AND source_delivery.actor_id<>source_observation.actor_id)
      OR (source_out.kind='document' AND source_out.version=1 AND source_op.command_type='document.create'
        AND source_doc.kind='issue' AND source_doc.origin_task_id IS NOT NULL AND source_revision.revision_id IS NOT NULL)
      OR (source_event.kind IN ('worker.outcome','dispatch.gap') AND source_event.loop_id=dispatch.loop_id
        AND source_dispatch.dispatch_id IS NOT NULL)
      OR source_out.kind='schedule.task.todo'
      OR (source_event.kind='waiting.resumed' AND source_event.loop_id=dispatch.loop_id)
    ) LIMIT 1`,[this.projectId,decisionId]);
    const x=r.rows[0];
    if (!x) return null;
    if (x.source_event_kind === "waiting.resumed") {
      const source=await verifiedOrchestrationSource(this.client,this.projectId,x.source_event_id);
      if (!source || source.kind!=="waiting.resumed" || source.sourceLoopId!==x.loop_id ||
        source.id!==x.source_event_id || source.originDispatchId==null || !source.waitingDecisionId ||
        (source.continuation && source.subjectId!==x.task_id)) return null;
    }
    let sourceTaskId: string | null = x.source_task_id ?? null;
    if (x.source_out_kind === "schedule.task.todo") {
      // The label only selects a candidate; the original schedule transaction must prove its provenance.
      // The signed, settled Decision above proves prior acceptance; retirement cannot erase that handoff.
      const [source] = await scheduledSourceFacts(this.client, this.projectId, {
        eventId: x.source_event_id, loopId: x.loop_id, historicalClosure: true,
      });
      if (!source || source.kind !== "schedule.task.todo" || source.subjectVersion !== 1 ||
          source.sourceLoopId !== x.loop_id || source.scheduleTargetLoopId !== x.loop_id ||
          !source.scheduleTaskRevisionId) return null;
      sourceTaskId = source.subjectId;
    }
    const cognitionSource=sourceTaskId ? await this.client.query(`SELECT EXISTS(SELECT 1 FROM orchestration_dispatch
      WHERE project_id=$1 AND task_id=$2 AND data->>'purpose'='cognition') AS yes`,[this.projectId,sourceTaskId]) : null;
    return {projectId:this.projectId,decisionId:x.decision_id,actorId:x.actor_id,kind:x.kind,
      taskId:x.task_id,taskRevisionId:x.task_revision_id,runId:x.run_id,runState:x.run_state,dispatchId:x.dispatch_id,
      loopId:x.loop_id,sourceInboxId:x.source_inbox_id,sourceEventId:x.source_event_id,sourceTaskId,
      sourceTaskIsCognition:cognitionSource?.rows[0]?.yes === true,
      outcome:x.outcome,purpose:x.purpose,recipientRoleId:x.recipient_role_id,cognitiveRoleId:x.cognitive_role_id,loopState:x.loop_state,
      decidedAtUtc:x.decided_at_utc} as CognitiveClosureFact;
  }
  async getChildHandoffFact(dispatchId:string):Promise<ChildHandoffFact|null> {
    const r=await this.client.query(`SELECT child.dispatch_id,child.task_id,child.loop_id,child.data->>'sourceEventId' AS source_event_id,
      child.data->>'parentDispatchId' AS parent_dispatch_id,child.data->>'recipientRoleId' AS recipient_role_id,
      loop.data->>'cognitiveRoleId' AS cognitive_role_id,child.data->>'requestedBy' AS requested_by,
      requested.created_at_utc AS requested_at_utc,inbox.inbox_id AS source_inbox_id
      FROM orchestration_dispatch child
      JOIN orchestration_loop loop ON loop.project_id=child.project_id AND loop.loop_id=child.loop_id
        AND division_historical_role_allowed(child.project_id,child.dispatch_id,child.data->>'recipientRoleId')
        AND child.data->>'recipientRoleId'<>loop.data->>'cognitiveRoleId'
      JOIN orchestration_inbox inbox ON inbox.project_id=child.project_id AND inbox.inbox_id=child.inbox_id
        AND inbox.loop_id=child.loop_id AND inbox.source_event_id=(child.data->>'sourceEventId')::uuid
        AND inbox.purpose='next_action' AND inbox.state='disposed'
        AND inbox.data->>'disposition'='dispatch' AND inbox.data->>'dispatchId'=child.dispatch_id::text
      JOIN task business_task ON business_task.project_id=child.project_id AND business_task.task_id=child.task_id
        AND business_task.state<>'cancelled'
      JOIN orchestration_dispatch parent ON parent.project_id=child.project_id
        AND parent.dispatch_id=(child.data->>'parentDispatchId')::uuid
        AND parent.loop_id=child.loop_id AND parent.data->>'sourceEventId'=child.data->>'sourceEventId'
        AND parent.data->>'recipientRoleId'=loop.data->>'cognitiveRoleId'
      JOIN orchestration_event requested ON requested.project_id=child.project_id
        AND requested.loop_id=child.loop_id AND requested.entity_id=child.dispatch_id
        AND requested.kind='dispatch.requested' AND requested.actor_id=child.data->>'requestedBy'
        AND requested.detail->>'sourceEventId'=child.data->>'sourceEventId'
        AND requested.detail->>'taskId'=child.task_id::text
      JOIN orchestration_operation operation ON operation.project_id=requested.project_id
        AND operation.operation_id=requested.operation_id AND operation.actor_id=requested.actor_id
        AND operation.result->>'entityId'=child.dispatch_id::text
      WHERE child.project_id=$1 AND child.dispatch_id=$2 AND child.state<>'rejected'
        AND child.data->>'purpose'<>'division' LIMIT 1`,[this.projectId,dispatchId]);
    const x=r.rows[0];
    if(x)return {projectId:this.projectId,dispatchId:x.dispatch_id,taskId:x.task_id,loopId:x.loop_id,
      sourceEventId:x.source_event_id,parentDispatchId:x.parent_dispatch_id,recipientRoleId:x.recipient_role_id,
      cognitiveRoleId:x.cognitive_role_id,requestedBy:x.requested_by,requestedAtUtc:iso(x.requested_at_utc),
      sourceInboxId:x.source_inbox_id} as ChildHandoffFact;
    const delegated=await this.client.query(`SELECT child.dispatch_id,child.task_id,child.loop_id,child.inbox_id,
      child.data->>'sourceEventId' AS source_event_id,child.data->>'parentDispatchId' AS parent_dispatch_id,
      child.data->>'recipientRoleId' AS recipient_role_id,child.data->>'requestedBy' AS requested_by,
      consumed.created_at_utc AS requested_at_utc,loop.data->>'cognitiveRoleId' AS cognitive_role_id,
      binding.binding_id,waiting.decision_id AS waiting_decision_id,
      (child.data->>'runtimeRunId')::uuid AS receiving_run_id
      FROM orchestration_dispatch child
      JOIN orchestration_loop loop ON loop.project_id=child.project_id AND loop.loop_id=child.loop_id
      JOIN runtime_role_binding binding ON binding.project_id=child.project_id AND binding.binding_id=child.binding_id
      JOIN orchestration_decision waiting ON waiting.project_id=child.project_id
        AND waiting.dispatch_id=binding.parent_dispatch_id AND waiting.data->>'kind'='waiting'
        AND waiting.data->>'divisionDecisionId'=binding.binding_id::text
      JOIN orchestration_event consumed ON consumed.project_id=child.project_id
        AND consumed.entity_id=child.dispatch_id AND consumed.kind='division.consumed'
      WHERE child.project_id=$1 AND child.dispatch_id=$2 AND child.data->>'purpose'='division'
        AND verified_division_closure_handoff(child.project_id,child.dispatch_id,waiting.decision_id)
      LIMIT 2`,[this.projectId,dispatchId]).catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "42883")
        throw new DomainError("MIGRATION_REQUIRED", "Division closure requires database migration 023");
      throw error;
    });
    if(delegated.rows.length!==1)return null;
    const d=delegated.rows[0];
    return {projectId:this.projectId,dispatchId:d.dispatch_id,taskId:d.task_id,loopId:d.loop_id,
      sourceEventId:d.source_event_id,parentDispatchId:d.parent_dispatch_id,recipientRoleId:d.recipient_role_id,
      cognitiveRoleId:d.cognitive_role_id,requestedBy:d.requested_by,requestedAtUtc:iso(d.requested_at_utc),
      sourceInboxId:d.inbox_id,division:{bindingId:d.binding_id,waitingDecisionId:d.waiting_decision_id,
        acknowledgedRunId:d.receiving_run_id}} as ChildHandoffFact;
  }
  async getWaitingHandoffFact(inboxId:string):Promise<WaitingHandoffFact|null> {
    const r=await this.client.query(`SELECT i.inbox_id,i.loop_id,i.source_event_id,i.recipient_role_id,e.actor_id
      FROM orchestration_inbox i JOIN orchestration_event e ON e.project_id=i.project_id AND e.loop_id=i.loop_id
        AND e.entity_id=i.inbox_id AND e.kind='inbox.disposed' AND e.detail->>'disposition'='waiting'
      JOIN orchestration_operation op ON op.project_id=e.project_id AND op.operation_id=e.operation_id
        AND op.actor_id=e.actor_id AND op.result->>'entityId'=i.inbox_id::text
      WHERE i.project_id=$1 AND i.inbox_id=$2 AND i.purpose='next_action' AND i.state='disposed'
        AND i.data->>'disposition'='waiting' LIMIT 1`,[this.projectId,inboxId]);
    const x=r.rows[0];return x?{projectId:this.projectId,inboxId:x.inbox_id,loopId:x.loop_id,
      sourceEventId:x.source_event_id,recipientRoleId:x.recipient_role_id,disposition:"waiting",actorId:x.actor_id}:null;
  }
  async listMemberNames() {
    const rows = await this.client.query(`SELECT DISTINCT ON (member_id) member_id, display_name, version
      FROM project_member_name_revision WHERE project_id=$1 ORDER BY member_id, version DESC`, [this.projectId]);
    return rows.rows.map(row => ({memberId: row.member_id as string, displayName: row.display_name as string | null, version: row.version as number}));
  }
  async getProject(): Promise<Project | null> {
    const r = await this.client.query("SELECT project_id, title, created_at FROM project WHERE project_id=$1", [this.projectId]);
    return r.rows[0] ? rowProject(r.rows[0]) : null;
  }
  async getDocument(id: string): Promise<Document | null> {
    const r = await this.client.query(`${documentProjection} WHERE d.project_id=$1 AND d.document_id=$2`, [this.projectId, id]);
    return r.rows[0] ? rowDocument(r.rows[0]) : null;
  }
  async getDocumentRevision(documentId: string, revisionId: string): Promise<DocumentRevision | null> {
    const r = await this.client.query("SELECT * FROM document_revision WHERE project_id=$1 AND document_id=$2 AND revision_id=$3", [this.projectId, documentId, revisionId]);
    return r.rows[0] ? rowDocumentRevision(r.rows[0]) : null;
  }
  async findReportRevisionByContentHash(contentHash: string): Promise<{ documentId: string; revisionId: string; body: string | null } | null> {
    const r = await this.client.query(`SELECT r.document_id, r.revision_id, r.body FROM document_revision r
      JOIN process_document d ON d.project_id=r.project_id AND d.document_id=r.document_id
      WHERE r.project_id=$1 AND r.content_hash=$2 AND d.kind='report' ORDER BY r.created_at DESC, r.revision_id DESC LIMIT 1`, [this.projectId, contentHash]);
    return r.rows[0] ? { documentId: r.rows[0].document_id, revisionId: r.rows[0].revision_id, body: r.rows[0].body } : null;
  }
  async hasDocumentAdoption(documentId: string, revisionId: string): Promise<boolean> {
    const r = await this.client.query("SELECT EXISTS(SELECT 1 FROM document_decision WHERE project_id=$1 AND document_id=$2 AND revision_id=$3) AS adopted",
      [this.projectId, documentId, revisionId]);
    return r.rows[0]?.adopted === true;
  }
  async lastAgreement(documentId: string, { except = [], body }: { except?: readonly string[]; body?: string }): Promise<DocumentDecision | null> {
    const r = await this.client.query(`SELECT d.* FROM document_decision d JOIN document_revision v ON v.project_id=d.project_id AND v.document_id=d.document_id AND v.revision_id=d.revision_id
      WHERE d.project_id=$1 AND d.document_id=$2 AND d.actor_id<>ALL($3::text[]) AND ($4::text IS NULL OR regexp_replace(v.body,'\\s+','','g')=regexp_replace($4,'\\s+','','g'))
      ORDER BY d.created_at DESC,d.decision_id DESC LIMIT 1`, [this.projectId, documentId, except, body ?? null]);
    return r.rows[0] ? rowDocumentDecision(r.rows[0]) : null;
  }
  async documentDecision(documentId: string, revisionId: string): Promise<DocumentDecision | null> {
    const r = await this.client.query(`SELECT * FROM document_decision WHERE project_id=$1 AND document_id=$2 AND revision_id=$3
      ORDER BY created_at DESC,decision_id DESC LIMIT 1`, [this.projectId, documentId, revisionId]);
    return r.rows[0] ? rowDocumentDecision(r.rows[0]) : null;
  }
  async archivedBy(documentId: string): Promise<string | null> {
    const r = await this.client.query(`SELECT actor_id FROM operation_journal WHERE project_id=$1 AND command_type='document.archive' AND result->>'status'='applied' AND result->>'entityId'=$2
      ORDER BY created_at DESC,operation_id DESC LIMIT 1`, [this.projectId, documentId]);
    return r.rows[0]?.actor_id ?? null;
  }
  /**
   * Newest current revision first, ties by document id, paged by a (time, id) cursor: a page boundary never repeats or skips a
   * document. A document that gains a revision moves to the front on the next read. 交付报告 is a relation (a Delivery names the
   * document as its artifact, the same two spellings listDocumentTaskReferences reads), not a stored kind. 日报 are the reports that say
   * which day they are of: by that day first, delivered or not, and in neither 交付报告 nor 其他报告. 没写种类 are those saved without a
   * kind, less what was handed in.
   */
  async listDocuments(limit: number, cursor?: string, kind?: DocumentListKind,
    status?: DocumentStatusFilter, search?: string): Promise<Page<Document>> {
    pageLimit(limit);
    const daily = kind === "daily_report", after = cursor === undefined ? null : decodeDocumentListCursor(cursor, daily);
    const derived = daily || kind === "delivery_report" || kind === "other_report" || kind === "unkinded", stored = derived ? null : kind ?? null;
    const needle = search?.trim() ? search.trim() : null;
    const r = await this.client.query(`SELECT x.*, to_char(x.document_updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_key
      FROM (${documentProjection}
      WHERE d.project_id=$1
        AND ($2::timestamptz IS NULL OR ${daily ? "(d.report_day, current_revision.created_at, d.document_id) < ($9::date, $2::timestamptz, $6::uuid)"
          : "(current_revision.created_at, d.document_id) < ($2::timestamptz, $6::uuid)"})
        AND ($4::text IS NULL OR d.kind=$4::text)
        AND ($5::text IS NULL OR ($5::text='active' AND d.status<>'archived') OR d.status=$5::text)
        AND ($7::text IS NULL OR position(lower($7::text) in lower(d.title)) > 0)
        AND ($8::text IS NULL OR ($8::text='daily_report') = (d.report_day IS NOT NULL))
        AND ($8::text IS NULL OR $8::text='daily_report' OR ($8::text='delivery_report') = EXISTS (SELECT 1 FROM delivery dl
          WHERE dl.project_id=d.project_id AND (starts_with(dl.artifact_ref, 'document:' || d.document_id::text || '@')
            OR starts_with(dl.artifact_ref, '#/p/' || d.project_id::text || '/documents/' || d.document_id::text || '?revision='))))
        AND ($8::text IS DISTINCT FROM 'other_report' OR d.kind='report')
        AND ($8::text IS DISTINCT FROM 'unkinded' OR d.kind IS NULL)
      ORDER BY ${daily ? "d.report_day DESC, " : ""}current_revision.created_at DESC, d.document_id DESC LIMIT $3) x
      ORDER BY ${daily ? "x.report_day DESC, " : ""}x.document_updated_at DESC, x.document_id DESC`,
    [this.projectId, after?.t ?? null, limit + 1, stored, status ?? null, after?.id ?? null, needle,
      derived ? kind : null, ...(daily ? [after?.d ?? null] : [])]);
    return page(r.rows, limit, row => ({ ...rowDocument(row), updatedAt: iso(row.document_updated_at) }),
      x => encodeDocumentListCursor({ v: 1, t: x.sort_key, id: x.document_id, ...(daily ? { d: x.report_day_text } : {}) }));
  }
  async getTask(id: string): Promise<Task | null> {
    const r = await this.client.query(`SELECT t.*,dr.body AS content,tr.state AS legacy_state,
      tr.reason AS legacy_revision_reason,legacy_judgement.decision AS legacy_judgement_decision,
      legacy_judgement.reason AS legacy_judgement_reason ${taskReadProjection}
      WHERE t.project_id=$1 AND t.task_id=$2`, [this.projectId, id]);
    return r.rows[0] ? rowTask(r.rows[0]) : null;
  }
  async getTaskRevision(taskId: string, revisionId: string): Promise<TaskRevision | null> {
    const r = await this.client.query(`SELECT tr.*,dr.body AS content FROM task_revision tr JOIN document_revision dr
      ON dr.project_id=tr.project_id AND dr.document_id=tr.content_document_id AND dr.revision_id=tr.content_revision_id
      WHERE tr.project_id=$1 AND tr.task_id=$2 AND tr.revision_id=$3`, [this.projectId, taskId, revisionId]);
    return r.rows[0] ? rowTaskRevision(r.rows[0]) : null;
  }
  async listTaskRevisions(taskId: string): Promise<TaskRevision[]> {
    const r = await this.client.query(`SELECT tr.*,dr.body AS content FROM task_revision tr JOIN document_revision dr
      ON dr.project_id=tr.project_id AND dr.document_id=tr.content_document_id AND dr.revision_id=tr.content_revision_id
      WHERE tr.project_id=$1 AND tr.task_id=$2 ORDER BY tr.version LIMIT $3`, [this.projectId, taskId, maxDetailRows + 1]);
    return bounded(r.rows.map(rowTaskRevision), "task revisions");
  }
  async getBasisSet(taskId: string, taskRevisionId: string, basisSetId: string): Promise<BasisSet | null> {
    const found = await this.client.query("SELECT * FROM basis_set WHERE project_id=$1 AND task_id=$2 AND task_revision_id=$3 AND basis_set_id=$4 AND sealed", [this.projectId, taskId, taskRevisionId, basisSetId]);
    if (!found.rows[0]) return null;
    const retentions: unknown = found.rows[0].retentions;
    if (!Array.isArray(retentions) || retentions.some(item => !item || typeof item !== "object" ||
      ["documentId", "revisionId", "observedAdoptedRevisionId", "reason", "actorId", "createdAt"]
        .some(key => typeof item[key] !== "string" || !item[key])))
      throw new DomainError("INVALID_BASIS", "Sealed basis has malformed retention evidence");
    const members = await this.client.query("SELECT document_id, document_revision_id FROM basis_member WHERE project_id=$1 AND task_id=$2 AND task_revision_id=$3 AND basis_set_id=$4 ORDER BY document_id", [this.projectId, taskId, taskRevisionId, basisSetId]);
    return { projectId: this.projectId, taskId, taskRevisionId, id: basisSetId, sealed: true,
      members: members.rows.map((m) => ({ documentId: m.document_id, revisionId: m.document_revision_id })),
      ...(retentions.length ? { retentions: retentions as BasisRetention[] } : {}) };
  }
  async listTasks(limit: number, cursor?: string): Promise<Page<Task>> {
    pageLimit(limit);
    const r = await this.client.query(`SELECT t.*,dr.body AS content,tr.state AS legacy_state,
      tr.reason AS legacy_revision_reason,legacy_judgement.decision AS legacy_judgement_decision,
      legacy_judgement.reason AS legacy_judgement_reason ${taskReadProjection}
      WHERE t.project_id=$1 AND ($2::uuid IS NULL OR t.task_id>$2::uuid) ORDER BY t.task_id LIMIT $3`, [this.projectId, cursor ?? null, limit + 1]);
    return page(r.rows, limit, rowTask, (x) => x.task_id);
  }
  async listDocumentTaskReferences(documentId: string, limit: number, cursor?: string): Promise<Page<DocumentTaskReference>> {
    pageLimit(limit);
    const r = await this.client.query(`WITH matching AS (
      SELECT t.task_id, 'content'::text AS relation
      FROM task t WHERE t.project_id=$1 AND t.content_document_id=$2
      UNION
      SELECT t.task_id, 'link'::text AS relation
      FROM task_document_link l JOIN task t ON t.project_id=l.project_id AND t.task_id=l.task_id
      WHERE t.project_id=$1 AND l.document_id=$2
      UNION
      SELECT t.task_id, 'basis'::text AS relation
      FROM task t
      JOIN task_revision tr ON tr.project_id=t.project_id AND tr.task_id=t.task_id
        AND tr.revision_id=t.current_revision_id
      JOIN basis_set bs ON bs.project_id=tr.project_id AND bs.task_id=tr.task_id
        AND bs.task_revision_id=tr.revision_id AND bs.basis_set_id=tr.basis_set_id AND bs.sealed
      JOIN basis_member bm ON bm.project_id=bs.project_id AND bm.task_id=bs.task_id
        AND bm.task_revision_id=bs.task_revision_id AND bm.basis_set_id=bs.basis_set_id
      WHERE t.project_id=$1 AND bm.document_id=$2
      UNION
      -- A Delivery names its artifact as stored by the service: the workbench path "#/p/<project>/documents/<id>?revision=<rev>"
      -- (what "document:<id>@<revision>" is saved as), or the short form itself. The Task that delivered this Document references it.
      SELECT t.task_id, 'delivery'::text AS relation
      FROM delivery d JOIN task t ON t.project_id=d.project_id AND t.task_id=d.task_id
      WHERE d.project_id=$1 AND (starts_with(d.artifact_ref, 'document:' || $2::text || '@')
        OR starts_with(d.artifact_ref, '#/p/' || $1::text || '/documents/' || $2::text || '?revision='))
      UNION
      -- A report or issue created under a Task's Run records that Task as its origin.
      SELECT t.task_id, 'origin'::text AS relation
      FROM process_document pd JOIN task t ON t.project_id=pd.project_id AND t.task_id=pd.origin_task_id
      WHERE pd.project_id=$1 AND pd.document_id=$2
    ), grouped AS (
      SELECT task_id, array_agg(DISTINCT relation ORDER BY relation) AS relations
      FROM matching GROUP BY task_id
    )
    SELECT t.project_id,t.task_id,t.title,t.state,t.owner,t.kind,t.version,t.current_revision_id,g.relations
    FROM task t JOIN grouped g ON g.task_id=t.task_id
    WHERE t.project_id=$1 AND ($3::uuid IS NULL OR t.task_id>$3::uuid)
    ORDER BY t.task_id LIMIT $4`, [this.projectId, documentId, cursor ?? null, limit + 1]);
    return page(r.rows, limit, (x) => ({
      projectId: x.project_id, id: x.task_id, title: x.title, state: x.state,
      owner: x.owner, kind: x.kind, version: x.version,
      currentRevisionId: x.current_revision_id, relations: x.relations,
    }), (x) => x.task_id);
  }
  async listDocumentRevisions(documentId: string, limit: number, cursor?: string): Promise<Page<DocumentRevisionMetadata> & { revisionCount: number }> {
    pageLimit(limit);
    const after = cursor === undefined ? null : decodeDocumentRevisionCursor(cursor, this.projectId, documentId);
    // Newest first by the stored per-document number, read backward on document_revision_number_unique.
    // Numbers only grow and are never reused, so a revision added between pages lands above the cursor.
    const rows = await this.client.query(`SELECT ${documentRevisionMetadataColumns} FROM document_revision r
      WHERE r.project_id=$1 AND r.document_id=$2 AND ($3::integer IS NULL OR r.revision_number < $3::integer)
      ORDER BY r.revision_number DESC LIMIT $4`, [this.projectId, documentId, after?.before ?? null, limit + 1]);
    // Numbers run 1..N without gaps, so the count is the maximum (one index probe, not a scan).
    const count = await this.client.query(`SELECT coalesce(max(revision_number), 0)::int AS total FROM document_revision
      WHERE project_id=$1 AND document_id=$2`, [this.projectId, documentId]);
    const chosen = rows.rows.slice(0, limit).map(row => ({ ...rowDocumentRevisionFields(row), revisionNumber: Number(row.revision_number) }));
    const last = chosen.at(-1);
    return {
      items: chosen,
      nextCursor: rows.rows.length > limit && last
        ? encodeDocumentRevisionCursor({ v: 1, projectId: this.projectId, documentId, before: last.revisionNumber }) : null,
      revisionCount: Number(count.rows[0]?.total ?? 0),
    };
  }
  async listLinks(taskId: string): Promise<TaskDocumentLink[]> {
    const r = await this.client.query("SELECT * FROM task_document_link WHERE project_id=$1 AND task_id=$2 ORDER BY link_id LIMIT $3", [this.projectId, taskId, maxDetailRows + 1]);
    return bounded(r.rows.map(rowLink), "task links");
  }
  async getImpact(id: string): Promise<Impact | null> {
    const r = await this.client.query("SELECT * FROM impact_review WHERE project_id=$1 AND impact_id=$2", [this.projectId, id]);
    return r.rows[0] ? rowImpact(r.rows[0]) : null;
  }
  async listImpacts(taskId?: string): Promise<Impact[]> {
    const r = await this.client.query("SELECT * FROM impact_review WHERE project_id=$1 AND ($2::uuid IS NULL OR task_id=$2::uuid) ORDER BY CASE WHEN state='pending' THEN 0 ELSE 1 END, created_at, impact_id LIMIT $3", [this.projectId, taskId ?? null, maxDetailRows + 1]);
    return bounded(r.rows.map(rowImpact), "impacts");
  }
  async listBasisDecisions(taskId: string): Promise<BasisDecision[]> {
    const r = await this.client.query("SELECT * FROM basis_decision WHERE project_id=$1 AND task_id=$2 ORDER BY created_at, decision_id LIMIT $3", [this.projectId, taskId, maxDetailRows + 1]);
    return bounded(r.rows.map(rowBasisDecision), "basis decisions");
  }
  async getOperation(id: string): Promise<Operation | null> {
    const r = await this.client.query("SELECT * FROM operation_journal WHERE project_id=$1 AND operation_id=$2", [this.projectId, id]);
    return r.rows[0] ? rowOperation(r.rows[0]) : null;
  }
  async findTasksUsingDocument(documentId: string): Promise<Task[]> {
    const r = await this.client.query(`SELECT DISTINCT t.*,dr.body AS content FROM task t
      JOIN task_revision tr ON tr.project_id=t.project_id AND tr.task_id=t.task_id AND tr.revision_id=t.current_revision_id
      JOIN document_revision dr ON dr.project_id=t.project_id AND dr.document_id=t.content_document_id AND dr.revision_id=t.content_revision_id
      JOIN basis_set b ON b.project_id=t.project_id AND b.task_id=t.task_id AND b.task_revision_id=tr.revision_id AND b.basis_set_id=tr.basis_set_id AND b.sealed
      JOIN basis_member bm ON bm.project_id=b.project_id AND bm.task_id=b.task_id AND bm.task_revision_id=b.task_revision_id AND bm.basis_set_id=b.basis_set_id
      WHERE t.project_id=$1 AND bm.document_id=$2 ORDER BY t.task_id LIMIT $3`, [this.projectId, documentId, maxDetailRows + 1]);
    return bounded(r.rows.map(rowTask), "tasks using document");
  }
}

class PgTransaction extends PgReader implements Transaction {
  async setMemberName(memberId: string, name: string | null, expected: number, actor: string, reason: string, at: string) {
    const result = await this.client.query(`INSERT INTO project_member_name_revision(project_id,member_id,version,display_name,changed_by,reason,created_at)
      SELECT $1,$2,$3::integer+1,$4,$5,$6,$7 WHERE $3=COALESCE((SELECT max(version) FROM project_member_name_revision
      WHERE project_id=$1 AND member_id=$2),0) ON CONFLICT DO NOTHING`, [this.projectId,memberId,expected,name,actor,reason,at]);
    if (!result.rowCount) throw new DomainError("VERSION_CONFLICT", "Member name was changed; reread the project members");
  }

  insertPreTurnReviewDecision(value:PreTurnReviewDecision){return this.runtime.insertPreTurnReviewDecision(value);}
  async assertCoordinatorLeaseEpoch(nonce:string):Promise<void>{
    const row=await this.client.query<{nonce:string}>(
      'SELECT nonce FROM coordinator_lease_epoch WHERE singleton=true FOR SHARE');
    if(row.rows[0]?.nonce!==nonce)
      throw new DomainError('LEASE_LOST','Coordinator lease generation changed before manual stop');
  }
  async lockRuntimeSession(id: string) {
    await this.client.query('SELECT session_id FROM runtime_session WHERE project_id=$1 AND session_id=$2 FOR UPDATE',[this.projectId,id]);
    return this.getRuntimeSession(id);
  }
  createBusinessDomain(value: BusinessDomain, revision: BusinessDomainRevision) { return this.residents.createBusinessDomain(value, revision); }
  advanceBusinessDomain(value: BusinessDomain, expectedVersion: number, revision: BusinessDomainRevision) { return this.residents.advanceBusinessDomain(value, expectedVersion, revision); }
  createHostLink(value: HostLink, revision: HostLinkRevision) { return this.residents.createHostLink(value, revision); }
  advanceHostLink(value: HostLink, expectedVersion: number, revision: HostLinkRevision) { return this.residents.advanceHostLink(value, expectedVersion, revision); }
  insertEvaluationRevision(value: import("@evoloop/contracts/evaluation").EvaluationRevision) { return this.evaluations.insertEvaluationRevision(value); }
  insertEvaluationAttempt(value: import("@evoloop/contracts/evaluation").EvaluationAttempt) { return this.evaluations.insertEvaluationAttempt(value); }
  insertEvaluationAssessment(value: import("@evoloop/contracts/evaluation").EvaluationAssessment) { return this.evaluations.insertEvaluationAssessment(value); }
  insertEvaluationConclusion(value: import("@evoloop/contracts/evaluation").EvaluationConclusion) { return this.evaluations.insertEvaluationConclusion(value); }
  insertDiscussion(value: import("@evoloop/contracts").DiscussionRecord, event: import("@evoloop/contracts").DiscussionEvent) { return this.discussions.insertDiscussion(value, event); }
  updateDiscussion(value: import("@evoloop/contracts").DiscussionRecord, expectedVersion: number, event: import("@evoloop/contracts").DiscussionEvent) { return this.discussions.updateDiscussion(value, expectedVersion, event); }
  insertFormalSourceDecision(value:FormalSourceDecision){return this.references.insertFormalSourceDecision(value);}
  insertTaskExternalDecision(value:TaskExternalReferenceRecord){return this.references.insertTaskExternalDecision(value);}
  resolveStudyReferenceAuthority(provenance:import("@evoloop/contracts/references").StudyReferenceProvenance,
    targetTaskId:string,actorId:string){return this.references.resolveStudyReferenceAuthority(provenance,targetTaskId,actorId);}
  advanceTaskExternalHead(value:TaskExternalReferenceHead,expectedVersion:number){return this.references.advanceTaskExternalHead(value,expectedVersion);}

  createRole(record: RoleRecord, revision: RoleRevision) { return this.roles.createRole(record, revision); }
  advanceRole(record: RoleRecord, expectedVersion: number, revision: RoleRevision) { return this.roles.advanceRole(record, expectedVersion, revision); }
  addDecision(value: RoleDecision) { return this.roles.addDecision(value); }
  addReview(value: RoleTrialReview) { return this.roles.addReview(value); }
  getHandoff(id: string) { return this.roles.getHandoff(id); }
  addHandoff(value: RoleHandoff, event: RoleHandoffEvent) { return this.roles.addHandoff(value, event); }
  acknowledgeHandoff(value: RoleHandoff, event: RoleHandoffEvent) { return this.roles.acknowledgeHandoff(value, event); }
  listUnacknowledgedHandoffs(id: string) { return this.roles.listUnacknowledgedHandoffs(id); }
  listUnfinishedOwnedTasks(id: string) { return this.roles.listUnfinishedOwnedTasks(id); }
  listOpenRuntimeSessions(id: string) { return this.roles.listOpenRuntimeSessions(id); }
  addSessionBinding(value: RoleSessionBinding) { return this.roles.addSessionBinding(value); }
  addRoleRuntimeRevision(value: RoleRuntimeRevision) { return this.roles.addRoleRuntimeRevision(value); }
  insertSchedule(value: ScheduleDefinition) { return this.scheduling.insertSchedule(value); }
  updateSchedule(value: ScheduleDefinition, expectedVersion: number) { return this.scheduling.updateSchedule(value, expectedVersion); }
  insertDocumentPayloadRevision(value: DocumentPayloadRevision) { return this.payloads.insertDocumentPayloadRevision(value); }
  registerDocumentBlob(value: RegisteredDocumentBlob) { return this.payloads.registerDocumentBlob(value); }
  insertGitSourceRef(id: string, ref: GitSourceRef, state: "reachable" | "unavailable" | "withdrawn", observedAt: string) { return this.payloads.insertGitSourceRef(id, ref, state, observedAt); }
  insertRuntimeSession(item: import("@evoloop/contracts").RuntimeSessionRecord, reasoningEffort?: string) { return this.runtime.insertRuntimeSession(item,reasoningEffort); }
  updateRuntimeSession(item: import("@evoloop/contracts").RuntimeSessionRecord, expectedVersion: number) { return this.runtime.updateRuntimeSession(item, expectedVersion); }
  recordSessionActualModel(sessionId: string, model: string, at: string) { return this.runtime.recordSessionActualModel(sessionId, model, at); }
  insertRuntimeRun(item: import("@evoloop/contracts").RuntimeRunRecord) { return this.runtime.insertRuntimeRun(item); }
  updateRuntimeRun(item: import("@evoloop/contracts").RuntimeRunRecord, expectedVersion: number) { return this.runtime.updateRuntimeRun(item, expectedVersion); }
  appendRuntimeEvent(item: import("@evoloop/contracts").RuntimeRecordEvent) { return this.runtime.appendRuntimeEvent(item); }
  private savepointNumber = 0;
  private assertScope(projectId: string): void {
    if (projectId !== this.projectId) throw new DomainError("PROJECT_SCOPE", "object belongs to another project");
  }
  async insertGoal(g:Goal,reason:string):Promise<void> {this.assertScope(g.projectId);await this.client.query("INSERT INTO project_goal(project_id,goal_id,version,outcome,constraints,consumer,authority,scope,owner,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",[g.projectId,g.id,g.version,g.outcome,g.constraints,g.consumer,g.authority,g.scope,g.owner,g.actorId,g.createdAt]);await this.insertGoalRevision(g,reason);}
  private async insertGoalRevision(g:Goal,reason:string):Promise<void> {await this.client.query("INSERT INTO goal_revision(project_id,goal_id,version,outcome,constraints,consumer,authority,scope,owner,actor_id,reason,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",[g.projectId,g.id,g.version,g.outcome,g.constraints,g.consumer,g.authority,g.scope,g.owner,g.actorId,reason,g.createdAt]);}
  async updateGoal(g:Goal,expectedVersion:number,reason:string):Promise<void> {this.assertScope(g.projectId);const r=await this.client.query("UPDATE project_goal SET version=$3,outcome=$4,constraints=$5,consumer=$6,authority=$7,scope=$8,owner=$9,actor_id=$10,created_at=$11 WHERE project_id=$1 AND goal_id=$2 AND version=$12",[g.projectId,g.id,g.version,g.outcome,g.constraints,g.consumer,g.authority,g.scope,g.owner,g.actorId,g.createdAt,expectedVersion]);if(!r.rowCount)throw new DomainError("VERSION_CONFLICT","goal version changed",(await this.getGoal(g.id))?.version);await this.insertGoalRevision(g,reason);}
  async putStageMilestone(m:StageMilestone,expectedVersion:number):Promise<void> {
    this.assertScope(m.projectId);
    if(expectedVersion===0) await this.client.query("INSERT INTO stage_milestone(project_id,stage_id,version,short_name,due_on,check_method,ladder_keys,actor_id,reason,updated_at) VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9)",[m.projectId,m.stageId,m.shortName,m.dueOn,m.checkMethod,m.ladderKeys,m.actorId,m.reason,m.updatedAt]);
    else {const r=await this.client.query("UPDATE stage_milestone SET version=version+1,short_name=$3,due_on=$4,check_method=$5,ladder_keys=$6,actor_id=$7,reason=$8,updated_at=$9 WHERE project_id=$1 AND stage_id=$2 AND version=$10",[m.projectId,m.stageId,m.shortName,m.dueOn,m.checkMethod,m.ladderKeys,m.actorId,m.reason,m.updatedAt,expectedVersion]);if(r.rowCount!==1) throw new DomainError("VERSION_CONFLICT","The observed milestone version is no longer current");}
    await this.client.query("INSERT INTO stage_milestone_history(project_id,stage_id,version,short_name,due_on,check_method,ladder_keys,actor_id,reason,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",[m.projectId,m.stageId,expectedVersion+1,m.shortName,m.dueOn,m.checkMethod,m.ladderKeys,m.actorId,m.reason,m.updatedAt]);
  }
  /** The history's version is the next after everything ever recorded for the Task, so a removed and re-added row never reuses a number. */
  private async nextTaskStageVersion(taskId:string):Promise<number> {const r=await this.client.query("SELECT coalesce(max(version),0)+1 AS next FROM task_stage_history WHERE project_id=$1 AND task_id=$2",[this.projectId,taskId]);return Number(r.rows[0].next);}
  async putTaskStage(v:TaskStageLink,expectedVersion:number):Promise<void> {
    this.assertScope(v.projectId);const next=await this.nextTaskStageVersion(v.taskId);
    if(expectedVersion===0) await this.client.query("INSERT INTO task_stage(project_id,task_id,version,stage_id,no_stage_reason,actor_id,reason,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[v.projectId,v.taskId,next,v.stageId,v.noStageReason,v.actorId,v.reason,v.updatedAt]);
    else {const r=await this.client.query("UPDATE task_stage SET version=$3,stage_id=$4,no_stage_reason=$5,actor_id=$6,reason=$7,updated_at=$8 WHERE project_id=$1 AND task_id=$2 AND version=$9",[v.projectId,v.taskId,next,v.stageId,v.noStageReason,v.actorId,v.reason,v.updatedAt,expectedVersion]);if(r.rowCount!==1) throw new DomainError("VERSION_CONFLICT","The observed stage ownership version is no longer current");}
    await this.client.query("INSERT INTO task_stage_history(project_id,task_id,version,stage_id,no_stage_reason,actor_id,reason,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[v.projectId,v.taskId,next,v.stageId,v.noStageReason,v.actorId,v.reason,v.updatedAt]);
  }
  async clearTaskStage(taskId:string,expectedVersion:number,actorId:string,reason:string,at:string):Promise<void> {
    const next=await this.nextTaskStageVersion(taskId);
    const r=await this.client.query("DELETE FROM task_stage WHERE project_id=$1 AND task_id=$2 AND version=$3",[this.projectId,taskId,expectedVersion]);if(r.rowCount!==1) throw new DomainError("VERSION_CONFLICT","The observed stage ownership version is no longer current");
    await this.client.query("INSERT INTO task_stage_history(project_id,task_id,version,stage_id,no_stage_reason,actor_id,reason,created_at) VALUES($1,$2,$3,NULL,NULL,$4,$5,$6)",[this.projectId,taskId,next,actorId,reason,at]);
  }
  async setStagePhaseKey(link:{stageId:string;phaseKey:string|null;actorId:string;reason:string;at:string}):Promise<void> {
    if(link.phaseKey===null){await this.client.query("DELETE FROM stage_phase_key WHERE project_id=$1 AND stage_id=$2",[this.projectId,link.stageId]);return;}
    await this.client.query(`INSERT INTO stage_phase_key(project_id,stage_id,phase_key,actor_id,reason,updated_at) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT (project_id,stage_id) DO UPDATE SET phase_key=EXCLUDED.phase_key,actor_id=EXCLUDED.actor_id,reason=EXCLUDED.reason,updated_at=EXCLUDED.updated_at`,
      [this.projectId,link.stageId,link.phaseKey,link.actorId,link.reason,link.at]);
  }
  async insertStage(s:Stage,r:StageRevision):Promise<void> {this.assertScope(s.projectId);await this.client.query("INSERT INTO project_stage(project_id,stage_id,goal_id,version,deliverable,learning_question,state,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",[s.projectId,s.id,s.goalId,s.version,s.deliverable,s.learningQuestion,s.state,s.actorId,s.createdAt]);await this.insertStageRevision(r);}
  private async insertStageRevision(r:StageRevision):Promise<void> {await this.client.query("INSERT INTO stage_revision(project_id,stage_id,revision_id,version,state,deliverable,learning_question,actor_id,reason,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",[r.projectId,r.stageId,r.id,r.version,r.state,r.deliverable,r.learningQuestion,r.actorId,r.reason,r.createdAt]);}
  async updateStage(s:Stage,r:StageRevision,expectedVersion:number):Promise<void> {this.assertScope(s.projectId);const q=await this.client.query("UPDATE project_stage SET version=$3,state=$4,actor_id=$5,created_at=$6 WHERE project_id=$1 AND stage_id=$2 AND version=$7",[s.projectId,s.id,s.version,s.state,s.actorId,s.createdAt,expectedVersion]);if(!q.rowCount)throw new DomainError("VERSION_CONFLICT","stage version changed",(await this.getStage(s.id))?.version);await this.insertStageRevision(r);}
  async insertStageReview(r:StageReview):Promise<void> {this.assertScope(r.projectId);await this.client.query("INSERT INTO stage_review(project_id,review_id,stage_id,stage_version,supersedes_review_id,adopted,rejected,gap,next_choice,evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",[r.projectId,r.id,r.stageId,r.stageVersion,r.supersedesReviewId,r.adopted,r.rejected,r.gap,r.nextChoice,r.evidence,r.reason,r.actorId,r.createdAt]);}
  async insertTaskProposal(p: TaskProposal): Promise<void> {
    this.assertScope(p.projectId);
    // Older schemas accept the original statement when the author declares neither of these optional fields.
    const columns = ["project_id", "task_id", "task_revision_id", "stage_id", "consumer", "use_required",
      "acceptance_mode", "acceptance_target", "evidence", "stop_condition", "created_at", "acceptance_precondition"];
    const values: unknown[] = [p.projectId, p.taskId, p.taskRevisionId, p.stageId, p.consumer, p.useRequired,
      p.acceptanceMode ?? null, p.acceptanceTarget ?? null, p.evidence, p.stopCondition, p.createdAt, p.acceptancePrecondition ?? null];
    if (p.completionBoundary) {
      columns.push("completion_boundary");
      values.push(p.completionBoundary);
    }
    if (p.acceptancePurpose) {
      columns.push("acceptance_purpose");
      values.push(p.acceptancePurpose);
    }
    for (const [column, value] of [["acceptance_items", p.acceptanceItems && JSON.stringify(p.acceptanceItems)], ["not_pass", p.notPass],
      ["task_size", p.taskSize], ["needs", p.needs && JSON.stringify(p.needs)], ["parts", p.parts && JSON.stringify(p.parts)]] as const) {
      if (!value) continue;
      columns.push(column);
      values.push(value);
    }
    if (p.flowName) {
      columns.push("flow_name", "flow_version");
      values.push(p.flowName, p.flowVersion ?? null);
      if (p.flowAdoptedFrom) {
        columns.push("flow_adopted_from");
        values.push(JSON.stringify(p.flowAdoptedFrom));
      }
      if (p.flowReviewConditions?.length) {
        columns.push("flow_review_conditions");
        values.push(p.flowReviewConditions);
      }
    }
    if (p.flowReleasedFrom) {
      columns.push("flow_released_from");
      values.push(JSON.stringify(p.flowReleasedFrom));
    }
    await this.client.query(`INSERT INTO task_proposal(${columns.join(",")}) VALUES(${values.map((_, index) => "$" + (index + 1)).join(",")})`, values);
  }
  async insertPreconditionMark(m:{projectId:string;markId:string;taskId:string;deliveryId:string;actorId:string;evidence:string;satisfiedAt:string;generation:number;createdAt:string}):Promise<void> {this.assertScope(m.projectId);await this.client.query("INSERT INTO task_acceptance_precondition_mark(project_id,mark_id,task_id,delivery_id,actor_id,evidence,satisfied_at,generation,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",[m.projectId,m.markId,m.taskId,m.deliveryId,m.actorId,m.evidence,m.satisfiedAt,m.generation,m.createdAt]);}
  async insertPreconditionVoid(v:{projectId:string;markId:string;taskId:string;deliveryId:string;actorId:string;reason:string;createdAt:string}):Promise<void> {this.assertScope(v.projectId);await this.client.query("INSERT INTO task_acceptance_precondition_mark_void(project_id,mark_id,task_id,delivery_id,actor_id,reason,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)",[v.projectId,v.markId,v.taskId,v.deliveryId,v.actorId,v.reason,v.createdAt]);}
  async insertTaskJudgement(j:TaskJudgement):Promise<void> {this.assertScope(j.projectId);await this.client.query("INSERT INTO task_judgement(project_id,judgement_id,task_id,task_revision_id,decision,reason,evidence,relook_condition,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",[j.projectId,j.id,j.taskId,j.taskRevisionId,j.decision,j.reason,j.evidence,j.relookCondition,j.actorId,j.createdAt]);}
  async insertDelivery(d:Delivery):Promise<void> {this.assertScope(d.projectId);await this.client.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,run_id,source_run_version,submitted_by_actor_id,artifact_ref,artifact_revision,content_hash,technical_result,technical_evidence,reason,actor_id,created_at${d.recordedAfterRun?",recorded_after_run":""}${d.parts?",parts":""}) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15${d.recordedAfterRun?",true":""}${d.parts?",$16":""})`,[d.projectId,d.id,d.taskId,d.taskRevisionId,d.runId??null,d.sourceRunVersion??null,d.submittedByActorId??null,d.artifactRef,d.artifactRevision,d.contentHash,d.technicalResult,d.technicalEvidence,d.reason,d.actorId,d.createdAt,...(d.parts?[JSON.stringify(d.parts)]:[])]);}
  async insertObservation(o:ConsumerObservation):Promise<void> {
    this.assertScope(o.projectId);
    await this.client.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at,condition_review${o.reviewVerdict ? ",review_verdict" : ""})
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb${o.reviewVerdict ? ",$13" : ""})`,
    [o.projectId,o.id,o.taskId,o.deliveryId,o.observer,o.observerKind,o.result,o.evidence,o.reason,o.actorId,o.createdAt,
      o.conditionReview ? JSON.stringify(o.conditionReview) : null, ...(o.reviewVerdict ? [o.reviewVerdict] : [])]);
  }
  async insertTaskClosure(c:TaskClosure):Promise<void> {this.assertScope(c.projectId);await this.client.query("INSERT INTO task_closure(project_id,closure_id,task_id,task_revision_id,delivery_id,decision_id,source_inbox_id,source_event_id,source_task_id,waiting_inbox_id,handoff_dispatch_id,handoff_task_id,acceptance_result,acceptance_evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)",[c.projectId,c.id,c.taskId,c.taskRevisionId,c.deliveryId,c.decisionId,c.sourceInboxId,c.sourceEventId,c.sourceTaskId,c.waitingInboxId,c.handoffDispatchId,c.handoffTaskId,c.acceptanceResult,c.acceptanceEvidence,c.reason,c.actorId,c.createdAt]);}
  /** Notices withdrawn by a Task revision; those withdrawn by an assignment version are counted by the assignment store. */
  private revisionWithdrawnNotices = 0;
  private messageTable: boolean | undefined;
  withdrawnAssignmentNotices(): number { return this.revisionWithdrawnNotices + (this.sessionAssignments?.withdrawnNotices ?? 0); }
  async savepoint<T>(action: () => Promise<T>): Promise<T> {
    const name = `effect_${++this.savepointNumber}`;
    const withdrawn = [this.revisionWithdrawnNotices, this.sessionAssignments?.withdrawnNotices ?? 0] as const;
    await this.client.query(`SAVEPOINT ${name}`);
    try {
      const result = await action();
      await this.client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      await this.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await this.client.query(`RELEASE SAVEPOINT ${name}`);
      // What the rolled-back writes withdrew is back in the queue.
      this.revisionWithdrawnNotices = withdrawn[0];
      if (this.sessionAssignments) this.sessionAssignments.withdrawnNotices = withdrawn[1];
      // SQLSTATE classes 22 and 23 are statement/data or integrity rejections. Their savepoint
      // rollback succeeded, so the write is known not to have committed and the cause is safe to
      // expose in the command journal. Connection and transaction-state failures stay unknown.
      if (typeof error === "object" && error !== null && "code" in error &&
        typeof error.code === "string" && /^(22|23)[0-9A-Z]{3}$/.test(error.code)) {
        const sql = error as { code: string; constraint?: unknown; message?: unknown };
        throw new PersistenceRejectedError(sql.code, typeof sql.constraint === "string" ? sql.constraint : null,
          typeof sql.message === "string" ? sql.message : "数据库约束拒绝写入");
      }
      throw error;
    }
  }
  async insertProject(p: Project): Promise<void> {
    this.assertScope(p.id);
    await this.client.query("INSERT INTO project(project_id,title,created_at) VALUES($1,$2,$3)", [this.projectId, p.title, p.createdAt]);
  }
  async insertDocument(d: Document): Promise<void> {
    this.assertScope(d.projectId);
    // The day is named only where there is one, here and for reports alone in updateDocument: see documentProjection.
    await this.client.query(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,adopted_revision_id,kind,status,origin_task_id,origin_task_revision_id,origin_run_id${d.reportDay ? ",report_day" : ""}) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11${d.reportDay ? ",$12" : ""})`, [this.projectId, d.id, d.title, d.version, d.currentRevisionId, d.adoptedRevisionId, d.kind, d.status, d.origin?.taskId ?? null, d.origin?.taskRevisionId ?? null, d.origin?.runId ?? null, ...(d.reportDay ? [d.reportDay] : [])]);
  }
  async insertDocumentRevision(r: DocumentRevision): Promise<void> {
    this.assertScope(r.projectId);
    await this.client.query("INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,previous_revision_id,reason,organization_review) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)", [this.projectId, r.documentId, r.id, r.body, r.format, r.contentHash, r.author, r.createdAt, r.previousRevisionId, r.reason, r.organizationReview ? JSON.stringify(r.organizationReview) : null]);
  }
  async insertDocumentDecision(d: DocumentDecision): Promise<void> {
    this.assertScope(d.projectId);
    await this.client.query("INSERT INTO document_decision(project_id,decision_id,document_id,revision_id,actor_id,reason,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)", [this.projectId, d.id, d.documentId, d.revisionId, d.actorId, d.reason, d.createdAt]);
  }
  async updateDocument(d: Document, expectedVersion: number): Promise<void> {
    this.assertScope(d.projectId);
    const r = await this.client.query(`UPDATE process_document SET title=$3, version=$4, current_revision_id=$5, adopted_revision_id=$6,kind=$8,status=$9${d.kind === "report" ? ",report_day=$10" : ""} WHERE project_id=$1 AND document_id=$2 AND version=$7 RETURNING version`, [this.projectId, d.id, d.title, d.version, d.currentRevisionId, d.adoptedRevisionId, expectedVersion, d.kind, d.status, ...(d.kind === "report" ? [d.reportDay ?? null] : [])]);
    if (!r.rowCount) throw await this.versionConflict("process_document", "document_id", d.id);
  }
  async insertTask(t: Task): Promise<void> {
    this.assertScope(t.projectId);
    await this.client.query("INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,kind,content_document_id,content_revision_id,domain_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [this.projectId, t.id, t.version, t.currentRevisionId, t.title, t.acceptance, t.owner, t.state, t.kind, t.contentDocumentId, t.contentRevisionId, t.domainId ?? null]);
  }
  async insertTaskRevision(r: TaskRevision): Promise<void> {
    this.assertScope(r.projectId);
    const values = [this.projectId, r.taskId, r.id, r.version, r.title, r.acceptance, r.owner, r.state,
      r.kind, r.contentDocumentId, r.contentRevisionId, r.basisSetId, r.actorId, r.reason, r.createdAt, r.domainId ?? null];
    // A revision with no declaration can also be written while upgrading a pre-122 database.
    const withEvidence = r.visualEvidence !== undefined;
    if (withEvidence) values.push(JSON.stringify(r.visualEvidence));
    // Likewise the method column (125) is named only when the revision carries one.
    if (r.method) values.push(r.method);
    const methodAt = r.method ? `,$${values.length}` : "";
    await this.client.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,
      owner,state,kind,content_document_id,content_revision_id,basis_set_id,actor_id,reason,created_at,
      domain_id${withEvidence ? ",visual_evidence" : ""}${r.method ? ",method" : ""})
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16${withEvidence ? ",$17::jsonb" : ""}${methodAt})`, values);
    // Every reachable Task change and ending writes its revision here. A queued assignment notice asks to confirm the old
    // content, which is refused, so it goes, retry_at or not: a retry only says a Turn was begun, not that it was read, and a
    // Run opened meanwhile wakes the Session by itself.
    // A historical schema being upgraded (before 031) has no messages to withdraw.
    this.messageTable ??= !!(await this.client.query("SELECT to_regclass('session_message') AS t")).rows[0]?.t;
    if (this.messageTable) this.revisionWithdrawnNotices += await cancelAssignmentNotices(this.client, this.projectId, r.taskId,
      NOTICE_WITHDRAWN_TASK, r.createdAt);
  }
  async insertSealedBasisSet(b: BasisSet): Promise<void> {
    this.assertScope(b.projectId);
    await this.client.query("INSERT INTO basis_set(project_id,task_id,task_revision_id,basis_set_id,sealed,retentions) VALUES($1,$2,$3,$4,false,$5::jsonb)",
      [this.projectId, b.taskId, b.taskRevisionId, b.id, JSON.stringify(b.retentions ?? [])]);
    for (const member of b.members) {
      await this.client.query("INSERT INTO basis_member(project_id,task_id,task_revision_id,basis_set_id,document_id,document_revision_id) VALUES($1,$2,$3,$4,$5,$6)", [this.projectId, b.taskId, b.taskRevisionId, b.id, member.documentId, member.revisionId]);
    }
    await this.client.query("UPDATE basis_set SET sealed=true WHERE project_id=$1 AND task_id=$2 AND task_revision_id=$3 AND basis_set_id=$4", [this.projectId, b.taskId, b.taskRevisionId, b.id]);
  }
  async updateTask(t: Task, expectedVersion: number): Promise<void> {
    this.assertScope(t.projectId);
    const r = await this.client.query("UPDATE task SET version=$3,current_revision_id=$4,title=$5,acceptance=$6,owner=$7,state=$8,kind=$9,content_document_id=$10,content_revision_id=$11,domain_id=$13 WHERE project_id=$1 AND task_id=$2 AND version=$12 RETURNING version", [this.projectId, t.id, t.version, t.currentRevisionId, t.title, t.acceptance, t.owner, t.state, t.kind, t.contentDocumentId, t.contentRevisionId, expectedVersion, t.domainId ?? null]);
    if (!r.rowCount) throw await this.versionConflict("task", "task_id", t.id);
  }
  async insertLink(l: TaskDocumentLink): Promise<void> {
    this.assertScope(l.projectId);
    await this.client.query("INSERT INTO task_document_link(project_id,link_id,task_id,document_id,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6)", [this.projectId, l.id, l.taskId, l.documentId, l.actorId, l.createdAt]);
  }
  async insertImpact(i: Impact): Promise<void> {
    this.assertScope(i.projectId);
    await this.client.query("INSERT INTO impact_review(project_id,impact_id,task_id,task_revision_id,document_id,from_revision_id,to_revision_id,state,decision_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [this.projectId, i.id, i.taskId, i.taskRevisionId, i.documentId, i.fromRevisionId, i.toRevisionId, i.state, i.decisionId, i.createdAt]);
  }
  async resolveImpact(id: string, decisionId: string): Promise<void> {
    const r = await this.client.query("UPDATE impact_review SET state='resolved',decision_id=$3 WHERE project_id=$1 AND impact_id=$2 AND state='pending'", [this.projectId, id, decisionId]);
    if (!r.rowCount) throw new DomainError("IMPACT_NOT_PENDING", "impact is not pending");
  }
  async supersedeImpacts(taskId: string, documentId: string): Promise<void> {
    await this.client.query("UPDATE impact_review SET state='superseded' WHERE project_id=$1 AND task_id=$2 AND document_id=$3 AND state='pending'", [this.projectId, taskId, documentId]);
  }
  async insertBasisDecision(d: BasisDecision): Promise<void> {
    this.assertScope(d.projectId);
    await this.client.query("INSERT INTO basis_decision(project_id,decision_id,impact_id,task_id,previous_task_revision_id,next_task_revision_id,decision,reason,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [this.projectId, d.id, d.impactId, d.taskId, d.previousTaskRevisionId, d.nextTaskRevisionId, d.decision, d.reason, d.actorId, d.createdAt]);
  }
  async insertOperation(o: Operation): Promise<void> {
    this.assertScope(o.projectId);
    await this.client.query("INSERT INTO operation_journal(project_id,operation_id,actor_id,command_hash,command_type,result,created_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)", [this.projectId, o.id, o.actorId, o.commandHash, o.commandType, JSON.stringify(o.result), o.createdAt]);
  }
  async appendOutbox(e: OutboxEvent): Promise<void> {
    this.assertScope(e.projectId);
    await this.client.query("INSERT INTO outbox_event(project_id,event_id,operation_id,effect_key,kind,entity_id,version,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [this.projectId, e.id, e.operationId, e.effectKey, e.kind, e.entityId, e.version, e.createdAt]);
  }
  private async versionConflict(table: "task" | "process_document", column: "task_id" | "document_id", id: string): Promise<DomainError> {
    const r = await this.client.query(`SELECT version FROM ${table} WHERE project_id=$1 AND ${column}=$2`, [this.projectId, id]);
    return new DomainError("VERSION_CONFLICT", "object version has changed", r.rows[0]?.version);
  }
}

export class PostgresUnitOfWork implements UnitOfWork {
  constructor(private readonly pool: pg.Pool, private readonly queueAuthority: QueueAuthority = {}) {}
  async tryLockMessageDispatch(projectId:string,messageId:string):Promise<(() => Promise<void>) | null>{
    // This connection owns only the transient fence. A slow native call must not
    // occupy a project transaction or exhaust the pool needed to persist its result.
    const client=new pg.Client(this.pool.options);
    // On connection loss PostgreSQL releases the fence. The ordinary claim,
    // receipt and version checks still apply to any late result.
    let connectionError:Error|undefined;
    client.on('error',(error:Error)=>{connectionError=error;});
    await client.connect();
    try{
      const result=await client.query(`SELECT pg_try_advisory_lock(${messageDispatchKey}) AS acquired`,[projectId,messageId]);
      if(result.rows[0].acquired)return async()=>{
        await client.end();
        if(connectionError)throw connectionError;
      };
    }catch(error){await client.end();throw error;}
    await client.end();
    return null;
  }
  async transaction<T>(projectId: string, action: (tx: Transaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let open = false;
    let destroy = false;
    try {
      try { await client.query("BEGIN"); } catch (error) { destroy = true; throw error; }
      open = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [projectId]);
      const result = await action(new PgTransaction(client, projectId, this.queueAuthority));
      try {
        await client.query("COMMIT");
        open = false;
      } catch (error) {
        // A lost COMMIT response is an unknown outcome, never a domain rejection.
        destroy = true;
        throw error;
      }
      return result;
    } catch (error) {
      if (open && !destroy) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
      }
      throw error;
    } finally {
      client.release(destroy);
    }
  }
  async read<T>(projectId: string, action: (reader: Reader) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let open = false;
    let destroy = false;
    try {
      try { await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); } catch (error) { destroy = true; throw error; }
      open = true;
      const result = await action(new PgReader(client, projectId, this.queueAuthority));
      try { await client.query("COMMIT"); } catch (error) { destroy = true; throw error; }
      open = false;
      return result;
    } catch (error) {
      if (open) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
      }
      throw error;
    } finally {
      client.release(destroy);
    }
  }
}

export { heldSeatProjects, seatMainSession } from "./seats.js";
export function createPool(connectionString: string): pg.Pool { return new Pool({ connectionString }); }
const migrationsDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
/** A migration that ends its name so says of itself that code from before it still runs on the database: the name is all that such code can read of it. */
const OLDER_CODE_RUNS = /_older_code_runs$/;
/** The migrations this database has and this code does not know, without those that say older code runs with them. A database that was never migrated has none. */
export async function unknownMigrations(connectionString: string, directory = migrationsDirectory): Promise<string[]> {
  const known = new Set((await readdir(directory)).map(name => parse(name).name));
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000, query_timeout: 15_000 });
  client.on("error", () => { /* The query says so. */ });
  try {
    await client.connect();
    if (!(await client.query("SELECT to_regclass('pgmigrations') AS there")).rows[0].there) return [];
    const { rows } = await client.query<{ name: string }>("SELECT name FROM pgmigrations ORDER BY id");
    return rows.map(row => row.name).filter(name => !known.has(name) && !OLDER_CODE_RUNS.test(name));
  } finally { await client.end().catch(() => undefined); }
}
export async function migrate(connectionString: string, schema = "public"): Promise<void> {
  await runner({
    databaseUrl: connectionString,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    schema,
    createSchema: schema !== "public",
    createMigrationsSchema: schema !== "public",
    direction: "up",
    singleTransaction: true,
    log: () => {},
  });
}
