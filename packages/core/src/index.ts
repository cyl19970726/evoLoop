import { reselectVisualRevisions, taskVisualEvidence } from "./task-visual-evidence.js";
import { reviewMetadata, validatePreviousReview } from "./documents/organization-review.js";
import { deriveStageProjection } from "@evoloop/contracts/stage-projection";
import { NEW_TASK_METHOD, commandSchema, hasDecisionAuthority, hasPermission, isProjectMember, mayAccessSession } from "@evoloop/contracts";
import { commandPermissionPolicy, commandPolicy } from "./command-policy.js";
import { assertNotTakenIntoSquad, mayBeSquadLead, requireSquadLead } from "./squads.js";
export { commandPermissionPolicy, commandPolicy } from "./command-policy.js";
import { applyTaskAttention } from "./task-attention-command.js";
import { requireTaskTimingReady } from "./task-timing-guard.js";
import { taskTimingScopeId } from "@evoloop/contracts/task-timing";
export { assessTaskAttention, recheckGraceMs, trialAttentionThreshold, trialAttentionThresholdMs } from "./task-attention.js";
import type {
  AppliedResult, BasisDecision, BasisSet, Command, CommandInput, CommandResult, Document, DocumentDecision,
  DocumentDetail, DocumentListKind, DocumentRevision, DocumentRevisionPage, DocumentStatusFilter, DocumentTaskReference, Impact, Operation, OutboxEvent, Page, Principal, Project,
  Task, TaskDetail, TaskDocumentLink, TaskRevision, RuntimeRunRecord,
} from "@evoloop/contracts";
import { parseQueueHandoff, type QueueHandoff } from "@evoloop/contracts/runtime-handoff";
import { DomainError, PersistenceRejectedError } from "@evoloop/contracts/ports";
import { applyWorkflow, completionView, usedMergeDeliveries, type MethodResultReview } from "./workflow.js";
import { applyLiveUse, assessHandover, isLiveUseCommand, usedCompletionView } from "./live-use-commands.js";
import { orderedCapabilities, type CapabilityDispatch, type CapabilityVerdict } from "@evoloop/contracts/capabilities";
import { assertCapable, unsettledSubmission } from "./task-dispatch-guard.js";
import { agreedParts, assertDeliveryParts, sameParts, taskPartsProblem, wantedParts } from "./task-parts.js";
import { partWords, type PartKind, type TaskPart } from "@evoloop/contracts/task-parts";
import { improvementLooks, watchImprovements } from "./improvement-watch.js";
import { assertImprovementAgreed } from "./improvement-gate.js";
import { assertRuleChange } from "./rule-gate.js";
import { assertAcceptanceComplete, assertAgreedUse, contentWithAcceptance, liveUseStore, renderAcceptance, stripAcceptanceBlock } from "./live-use.js";
export { beijing, sendsBack } from "./live-use.js";
export { AGREE, IMPROVEMENT_METHOD, MOVED_ON, NOT_NOW } from "./improvement-gate.js";
export { nextChase } from "./improvement-chase.js";
export { improvementInShort, plainHeadings } from "./improvement-tasks.js";
export type { ImprovementChase, ImprovementWatch, LastTry } from "./improvement-watch.js";
export * from "./usage.js";
export * from "./context-budget.js";
import { reserveRuntime } from "./runtime/reserve.js";
import { currentRetentions, validateDispatchBasis, validateReselectedOriginals, validateSelectedExternalBasis } from "./runtime/basis.js";
import { applyRole, applyRoleBootstrap, RoleRuleError, standingOf, takesNewWork } from "./roles/index.js";
import { applyRoleRuntime } from "./roles/runtime.js";
import { applyResident } from "./resident-hosts.js";
import { applySessionMessage } from "./session-messages/index.js";
import { applyNativeInputReply } from "./native-input/index.js";
export { NativeInputService } from "./native-input/index.js";
export { acceptanceAskingOnly, acceptanceLinesToCopy } from "./acceptance-signable.js";
import type { SessionMessageCommand } from "@evoloop/contracts/session-messages";
import { reviewPersonalHandoff } from "./handoff-review.js";
import { applyTeam, guardTeamCommand } from "./team.js";
import { acceptanceNobodyCouldGive } from "./acceptance-signable.js";
import { applyFlow, flowPin, flowReviewConditions } from "./flow.js";
import { applyRoleSettings } from "./role-settings.js";
import { applyGoalMeasure } from "./goal-measure.js";
import { isManifestCommand, manifestCommandSchema } from "@evoloop/contracts/manifests";
export * from "./communication.js";
import { applySessionAssignment } from "./session-assignments/index.js";
import { assignmentAsRead, NOTICE_WITHDRAWAL_TOLD, noticeWithdrawnLine, notifyAssignment, readTaskAssignment } from "./session-assignments/notice.js";
import { applyLeaderNoticePacket } from "./leader-notice-packets/index.js";
import { applySessionLine } from "./session-line/index.js";
import type { DecisionRecipientProof } from "@evoloop/contracts/decision-requests";
import { applyDecisionRequest, recipientSubjects } from "./decision-requests/index.js";
export { briefAbout, recipientSubjects } from "./decision-requests/index.js";
import { applyMessageGroup } from "./message-groups/index.js";
import type { SessionAssignmentCommand } from "@evoloop/contracts/session-assignments";
import type { DomainRoute, HostLink } from "@evoloop/contracts/resident-hosts";
import { applySchedule } from "./scheduling/commands.js";
import { buildRoutineHealth } from "./scheduling/health.js";
import type { StaffingBypassCode } from "@evoloop/contracts/staffing";
import { buildStaffingCheck, latestBusinessAddition } from "./staffing/index.js";
import { applyScheduleDispatch } from "./scheduling/dispatch.js";
import { applyDiscussion } from "./discussions.js";
import { applyTaskCollaboration, taskAnswerInputBlock } from "./task-collaboration.js";
export { taskAnswerInputBlock } from "./task-collaboration.js";
import { applyQueue } from "./queues/index.js";
import { canonicalTaskInputJson, taskInputChanged, taskInputSignature } from "./task-input.js";
import type { TaskCollaborationPayload } from "@evoloop/contracts/discussions";
import { applyEvaluation, taskSignature } from "./evaluation/index.js";
import type { ScheduleCommand } from "@evoloop/contracts/scheduling";
export { RuntimeWorkflowService, describeTurnEffort, mergeRunActual } from "./runtime/service.js";
export { applyProviderHoldRelease } from "./provider-hold.js";
import type { Clock, ContentHasher, IdFactory, Reader, Transaction, UnitOfWork } from "@evoloop/contracts/ports";
import { assertRequiredLines } from "./required-lines.js";
const NOT_JOURNALLED = new Set(["PROVIDER_HELD", "QUEUE_RELEASE_NOT_YET", "QUEUE_DEPENDENCY_NOT_YET", "QUEUE_CLAIM_NOT_YET", "CAPABILITY_UNTRIED", "CAPABILITY_LACKING"]);
import { applyProviderHoldRelease } from "./provider-hold.js";
import type { ProviderHoldListing, ProviderHoldView } from "@evoloop/contracts/provider-hold";
import { applySessionRecovery, releasedByWords, releaseOwnStop, type RecoveryAuthority } from './session-recovery.js';
export { KNOWN_REASONING_EFFORTS, onlyModelOrEffort, releasedByWords, releaseOwnStop } from './session-recovery.js';
import type { SessionRecoveryView } from '@evoloop/contracts/session-recovery';

export { DomainError } from "@evoloop/contracts/ports";

export interface WorkflowDependencies { uow: UnitOfWork; clock: Clock; ids: IdFactory; hasher: ContentHasher;
  /** The coordinator supplies the same project communication policy to public and internal command paths. */
  communicationCheck?: import("./communication.js").CommunicationCheck;
  /** Whether whoever is about to get work was seen to have what it needs; null: nothing is needed, or it is nobody this service can try. Absent: not looked at. */
  capabilityGate?(projectId: string, what: CapabilityDispatch, actorId: string): Promise<CapabilityVerdict | null>;
  reviewNominatorClass?(projectId: string, actorId: string): Promise<"requirements" | "leader" | null>;
  decisionRequestRecipients?: readonly Principal[];
  /** The identity that decides for the project (private `projectOwners`): a 要使用者定 verdict asks them. Absent or null: nobody is asked. */
  projectOwner?(projectId: string): Promise<string | null>;
  /** What the project settled about 改进任务 (./improvement-gate.ts); null, or no such dependency: off. */
  improvementTasks?(projectId: string): Promise<import("@evoloop/contracts").ImprovementSettings | null>;
  /** Which documents are rules of how the project works (./rule-gate.ts), and what keeps a text from being such a page. No such dependency: none is. */
  workRules?: { facts(projectId: string): Promise<import("@evoloop/contracts/work-rules").WorkRuleFacts>; problem(name: string, body: string): string | null };
  hubDecisionRecipient?(projectId: string, actorId: string): Promise<DecisionRecipientProof | null>;
  memberRegistered?(projectId: string, actorId: string): Promise<boolean>;
  canReceiveHandoff?(projectId: string, actorId: string): Promise<boolean>;
  /** Runtime that Roles not yet bound are bound to when their first Session is reserved; absent means codex. */
  runtimeProvider?: import("@evoloop/contracts/runtime").RuntimeProvider;
  /** Runtimes this service drives; absent means only `runtimeProvider`. */
  runtimeProviders?: readonly import("@evoloop/contracts/runtime").RuntimeProvider[];
  taskTimingAuthority?: (projectId: string, actorId: string, roleId: string, scopeId: string) => Promise<boolean>;
  /** The repository read behind the `merged` completion boundary (Task b5993311). Absent: a Task that declares `merged` cannot close. */
  mergeFacts?: import("@evoloop/contracts").MergeFactReader;
  /** True once the release that carries the completion boundary is running: a new delivery-type Task must then declare one. Off (the default) only in tests and old hosts. */
  requireCompletionBoundary?: boolean;
  requireInterfaceDeclaration?: boolean;
  /** On in the coordinator: a Task that changes what users see is created and revised only with the method `method-prototype-ui`, or with a drawing among its pieces. */
  requireInterfaceMethod?: boolean;
  /** On in the coordinator: a Task written by a person or an agent is refused when nobody could ever accept it. Absent (unit fixtures): not looked at. */
  isHumanActor?: import("./acceptance-signable.js").ActorIsHuman;
  /** Reads the project's method skills. Absent (unit fixtures): a Task's method is stored unchecked and closing asks nobody to look. */
  taskMethods?: {
    /** `reader`: of the transaction the asker is in, for a page the project keeps as a document. */
    describe(name: string, projectId: string, reader?: Reader): Promise<import("@evoloop/contracts").TaskMethodInfo | null>;
    /** Why a page the project keeps as a document cannot be read there; null: it can, or it is kept nowhere but in the code. */
    unreadable?(name: string, projectId: string, reader?: Reader): Promise<string | null>;
    /** The identity asked to look at the result of a closed Task whose method is new or on trial; null: nobody is asked. */
    resultReviewer?(projectId: string): string | null;
  };
  /** True in the running service: `task.create` must choose a stage (`stageId`) or "not part of any stage" (`noStageReason`, with `stageId` omitted or null). Off only in unit fixtures that predate the rule; there is no transition period in a deployment. */
  requireTaskStage?: boolean;
  recoveryAuthority?: RecoveryAuthority;
  /** The one identity that runs the notice packet's own steps (build, sent, observe) for a project: the configured notice sender. Absent: none may. */
  leaderNoticeServiceActor?: (projectId: string) => Promise<string | null>;
  /** The identity that actually signs for a Session. Never the creator stored on runtime_session. */
  sessionLineBusinessActor?: (projectId: string, sessionId: string) => Promise<string | null>;
  collaborationAuthority?: {
    actorForRole(projectId:string,roleId:string):Promise<string|null>;
    isAuthorizedRoleActor(projectId:string,actorId:string,roleId:string):Promise<boolean>;
    isProjectActor(projectId:string,actorId:string):Promise<boolean>;
    hasEngineeringActionGrant(principal:Principal,action:Extract<TaskCollaborationPayload,{type:"action_request"}>,
      actualProjectId:string):Promise<boolean>;
  };
}
function fixedUuid(hash:string):string {
  const h=hash.slice(0,32);
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
type Effect = { kind: string; entityId: string; version: number };
const roleIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Outcome = { result: AppliedResult; effects: Effect[] };

// The command hash is independent of object insertion order, including nested payloads.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new DomainError("INVALID_COMMAND", "Command contains an unsupported value");
  return encoded;
}

function requirePermission(principal: Principal, projectId: string, permission: import("@evoloop/contracts").Permission): void {
  if (!hasPermission(principal, projectId, permission)) {
    throw new DomainError("FORBIDDEN", `Permission ${permission} is required for this project`);
  }
}

function requireDecision(principal: Principal, projectId: string, permission: import("@evoloop/contracts").Permission): void {
  if (!hasDecisionAuthority(principal, projectId, permission)) {
    throw new DomainError("FORBIDDEN", `Decision authority for ${permission} is required for this project`);
  }
}

function commandSessionId(command: Command): string | undefined {
  if ("sessionId" in command && typeof command.sessionId === "string") return command.sessionId;
  if ("target" in command && command.target && typeof command.target === "object" && "kind" in command.target &&
      command.target.kind === "owned") return command.target.sessionId;
  return undefined;
}

/**
 * Apply the single command-class table plus decision and Session-scope gates before any domain state is read. `squadLead`: the command table's decision
 * is left to requireSquadLead, which decides inside the transaction; everything else is asked as of anyone.
 */
export function authorizeCommand(principal: Principal, command: Command, squadLead = false): void {
  const policy = commandPolicy(command.type);
  // An identity's extra command (archive/restore) replaces the decision requirement for that command only; the owning
  // document permission is still required.
  const extra = policy.decision && (command.type === "document.archive" || command.type === "document.restore") &&
    principal.extraCommands?.includes(command.type) === true;
  requirePermission(principal, command.projectId, policy.permission);
  if (policy.decision && !extra && !squadLead) requireDecision(principal, command.projectId, policy.permission);
  if (policy.permission === "session") {
    const sessionId = commandSessionId(command);
    if (sessionId && !mayAccessSession(principal, command.projectId, sessionId))
      throw new DomainError("FORBIDDEN", "This identity is not granted access to that Session");
  }
  if (command.type === "task.create" && command.timing?.repeat === "daily" ||
    command.type === "task.timing.set" && (command.repeat === "daily" || command.scope !== "this") ||
    command.type === "task.timing.stop" ||
    command.type === "task.update" && command.repeatScope === "this_and_future")
    requireDecision(principal, command.projectId, "task");
  // An explicit stage decision needs decision authority even when replaying an earlier operation.
  if (command.type === "task.update" && command.stageId !== undefined)
    requireDecision(principal, command.projectId, "task");
  if (command.type === "task.update" && command.basis !== undefined)
    requireDecision(principal, command.projectId, "task");
}

function required<T>(value: T | null, kind: string): T {
  if (value === null) throw new DomainError("NOT_FOUND", `${kind} was not found`);
  return value;
}
const reportDayOnReports = () => new DomainError("REPORT_DAY_NOT_A_REPORT", "只有报告能写是哪一天的日报，这份不是报告。");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function requireAssignableOwner(tx: Transaction, owner: string): Promise<void> {
  if (!uuid.test(owner)) return; // A temporary responsibility need not be a persistent Role.
  const role = await tx.getRole(owner);
  if (role?.state === "retired") throw new DomainError("ROLE_RETIRED", "retired role cannot receive new work");
}
async function requireRealTaskOwner(tx: Transaction, owner: string): Promise<void> {
  const role = uuid.test(owner) ? await tx.getRole(owner) : null;
  if (!await takesNewWork(role, tx))
    throw new DomainError("TASK_OWNER_ROLE_REQUIRED", "new Task responsibility must name an active or trial Role");
}

/** Several refusals at once: the first one's code (so callers keep their handling) and every message, numbered. */
function throwAllProblems(problems: readonly DomainError[]): void {
  const [first] = problems;
  if (!first) return;
  if (problems.length === 1) throw first;
  throw new DomainError(first.code, `这次提交有 ${problems.length} 处要补，请一次改完再提交：` +
    problems.map((problem, index) => `${index + 1}）[${problem.code}] ${problem.message}`).join("；"),
    problems.find(problem => problem.currentVersion !== undefined)?.currentVersion);
}

function requireVersion(actual: number, expected: number): void {
  if (actual !== expected) throw new DomainError("VERSION_CONFLICT", "The observed version is no longer current", actual);
}

function requireBody(body: string): void {
  if (new TextEncoder().encode(body).byteLength > 65536) {
    throw new DomainError("BODY_TOO_LARGE", "Markdown body exceeds 65536 UTF-8 bytes");
  }
}

async function requireNoInflightRun(tx: Transaction, taskId: string): Promise<void> {
  if ((await tx.listRuntimeRuns(taskId)).some(run => ["requested", "dispatching", "running", "unknown"].includes(run.state))) {
    throw new DomainError("TASK_BUSY", "Resolve the current or uncertain run before changing this task");
  }
}

function pageLimit(limit = 50): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new DomainError("INVALID_PAGE", "Limit must be between 1 and 100");
  return limit;
}

const STAGE_CHOICE_MESSAGE = "Choose one: (a) stageId, the id of an active stage (a stage Task also needs consumer, evidence and stopCondition); or (b) noStageReason, why this Task is not part of any stage (leave stageId out or write null).";
const STAGE_SET_MESSAGE = "Choose one: stageId (an active stage), or stageId: null plus noStageReason.";
type SessionMessagePostGuard = (tx: Transaction, command: Extract<Command, { type: "session.message.post" }>) => Promise<void>;

function checkAcceptanceSequence(boundary: string | null | undefined, precondition: string | null | undefined) {
  if (boundary === "used" && precondition === "release")
    throw new DomainError("ACCEPTANCE_PRECONDITION_CONFLICT",
      "used 要先交了才能真用，验收前置 release 却要求先发布才能验收。按候选验收，发布后的使用记成真用。");
  if (boundary === "merged" && precondition === "release")
    throw new DomainError("ACCEPTANCE_PRECONDITION_CONFLICT",
      "合并前需要验收，验收前置 release 却要求先发布。开发任务请按候选验收，发布后的核验另登记为 delivered 任务。");
}

/** The method every Task that changes what users see follows, as its own or beside another (a Task with the drawing among its pieces): compare with the prototype each round, and accept as a user reads the page. */
export const INTERFACE_TASK_METHOD = "method-prototype-ui";
/** `creating`: a refused task.create made no Task, so the way out is the same create with the method, not a task.update of it. */
function interfaceMethodProblem(affectsInterface: boolean | undefined, method: string | null, creating: boolean, parts: TaskPart[] | undefined, flowName?: string | null): DomainError | null {
  // Under another method the drawing is one of the Task's pieces: the same pictures are still required, and both sides read this method's page too.
  if (affectsInterface !== true || method === INTERFACE_TASK_METHOD || wantedParts(parts).some(part => part.kind === "prototype")) return null;
  return new DomainError("TASK_INTERFACE_METHOD_REQUIRED", `改使用者可见界面的任务必须写 method: ${INTERFACE_TASK_METHOD}（照原型改界面的方法），` +
    `并关联已发布的当前截图（current/）和目标图或静态原型（target）${method ? `；现在写的是 ${method}` : "；现在没有写方法"}。` +
    (creating ? `任务没有建出来。补法：在原 task.create 里补上 method: ${INTERFACE_TASK_METHOD}，换一个新的 operationId 重新提交。`
      : `补法：task.update 写上 method: ${INTERFACE_TASK_METHOD}（已开工的任务先 task.reopen 退回待办）。`) +
    (flowName ? `这件任务由流转 ${flowName} 接走，带不了几样东西，所以画稿不会自动带上，只能写这个方法；想用别的方法，写明 consumer，由一个不在这条流转里的人来试。` : "") +
    "只有截图的界面缺陷也算；任务确实改界面就不要为了绕开这条改成 affectsInterface: false。");
}

export class WorkflowService {
  constructor(private readonly deps: WorkflowDependencies) {}

  /** Task 3797cbdd: refuse a written Task / schedule template without “关闭后下一步” and a report delivery without “下次同类工作先要知道的事”. Called by the command entry, not by `execute`, so system-made Tasks and fire-time occurrences are untouched. */
  async checkRequiredLines(command: { type: string; projectId?: string; [key: string]: unknown }): Promise<void> {
    if (!["task.create", "schedule.create", "schedule.revise", "delivery.record"].includes(command.type) || typeof command.projectId !== "string") return;
    await this.deps.uow.read(command.projectId, reader => assertRequiredLines(() => reader, command));
  }

  /** The pieces a Delivery has to bring, for an entry that saves the result before it is recorded (worker.submit). */
  async checkDeliveryParts(projectId: string, taskId: string, delivery: { artifactRef: string; artifactRevision: string; technicalResult: string }): Promise<void> {
    await this.deps.uow.read(projectId, async reader => assertDeliveryParts(reader, required(await reader.getTask(taskId), "Task"), delivery));
  }

  private async prepareMethodResultReview(command: Extract<Command, { type: "task.close" }>,
    principal: Principal): Promise<MethodResultReview | undefined> {
    const methods = this.deps.taskMethods;
    const reviewer = methods?.resultReviewer?.(command.projectId);
    if (!methods || !reviewer || reviewer === principal.actorId) return;
    const revision = await this.deps.uow.read(command.projectId, async reader => {
      const task = await reader.getTask(command.taskId);
      if (task?.state !== "in_progress" || task.version !== command.expectedVersion) return null;
      return reader.getTaskRevision(task.id, task.currentRevisionId);
    });
    const method = revision?.method;
    if (!revision || !method) return;
    const info = method === NEW_TASK_METHOD ? null : await methods.describe(method, command.projectId).catch(() => null);
    if (info?.maturity === "approved") return;
    const knownSubjects = [...new Set((this.deps.decisionRequestRecipients ?? []).flatMap(actor =>
      actor.actorId === reviewer && isProjectMember(actor, command.projectId) && actor.decisionSubject ? [actor.decisionSubject] : []))];
    return { taskRevisionId: revision.id, reviewer, knownSubjects,
      methodDescription: method === NEW_TASK_METHOD ? "这类事以前没做过，没有现成方法" : `按试行中的方法「${info?.title ?? method}」做的` };
  }

  /**
   * `written`: the command came in through the command entry, so a message in it is what its sender wrote and may nominate a
   * Task for architecture review. Messages the coordinator composes (line confirmations, acceptance dispatches, notice packets)
   * quote other people's words under the Leader's identity: a quoted line neither nominates nor gets the message refused.
   * `saidNow`: they are being said at this moment, not handed on later from where they were kept: only such words release
   * their sender's own stop.
   */
  async execute(principal: Principal, input: CommandInput, bypassedStaffingChecks: readonly StaffingBypassCode[] = [],
    confirmationEntry?: string, guardMessagePost?: SessionMessagePostGuard, written = false, saidNow = written): Promise<CommandResult> {
    const parsed = isManifestCommand(input) ? manifestCommandSchema.safeParse(input) : commandSchema.safeParse(input);
    if (!parsed.success) throw new DomainError("INVALID_COMMAND", parsed.error.message);
    const command = parsed.data;
    const squadLead = await mayBeSquadLead(work => this.deps.uow.read(command.projectId, work), principal, command);
    authorizeCommand(principal, command, squadLead);
    const commandHash = this.deps.hasher.hash(canonicalJson({ actorId: principal.actorId, command }));
    // To pass a notice on is for a squad's leader alone, whatever else that identity may decide.
    const asLead = squadLead || command.type === "leader.notice.raise";
    // Before anything is prepared for it; what this very operation did already is only told again.
    if (asLead) await this.deps.uow.read(command.projectId, async reader => {
      if ((await reader.getOperation(command.operationId))?.commandHash !== commandHash) await requireSquadLead(reader, principal, command);
    });
    const asksOwner = command.type === "observation.record" && command.verdict === "owner";
    // Who the user is decides who may record a use: unreadable refuses, it does not fall back to "anyone who decides".
    const projectOwner = command.type === "task.liveUse.record"
      ? await this.deps.projectOwner?.(command.projectId).catch(() => {
          throw new DomainError("PROJECT_OWNER_UNREADABLE", "读不到项目的使用者本人（projectOwners），这次真用记录没有记。修好配置后用同一个 operationId 重试。");
        }) ?? null
      : asksOwner ? await this.deps.projectOwner?.(command.projectId).catch(() => null) ?? null : null;
    const resolveRecipient = !!(asksOwner && projectOwner) || command.type === "decision.request.create" || command.type === "decision.request.recipient.resolve" ||
      command.type === "task.close" && !!this.deps.taskMethods?.resultReviewer;
    const previous = resolveRecipient ? await this.deps.uow.read(command.projectId, reader => reader.getOperation(command.operationId)) : null;
    let methodResultReview: MethodResultReview | undefined;
    let proof: DecisionRecipientProof | null = null;
    if (resolveRecipient && !previous) {
      let recipient: string | undefined;
      if (command.type === "decision.request.create") recipient = command.requestedFrom;
      if (asksOwner && projectOwner) recipient = projectOwner;
      if (command.type === "decision.request.recipient.resolve") {
        recipient = await this.deps.uow.read(command.projectId, async reader => {
          const request = await reader.decisionRequests?.getDecisionRequest(command.requestId);
          return request?.state === "pending_recipient" && request.version === command.expectedVersion ? request.requestedFrom : undefined;
        });
      }
      if (command.type === "task.close") {
        methodResultReview = await this.prepareMethodResultReview(command, principal);
        recipient = methodResultReview?.reviewer;
      }
      if (recipient && this.deps.hubDecisionRecipient && !this.deps.decisionRequestRecipients?.some(actor => actor.actorId === recipient)) {
        proof = await this.deps.hubDecisionRecipient(command.projectId, recipient).catch(() => null);
      }
    }
    // Read before the transaction: it asks the engine and the Role's files, and must not hold the project meanwhile.
    const capability = await this.capabilityOf(command, principal);
    // The transaction consumes the signed snapshot locally, after waiting for the project lock.
    const subjectsFor = (actorId: string) => recipientSubjects(command.projectId, actorId, this.deps.decisionRequestRecipients ?? [], proof);
    return this.deps.uow.transaction(command.projectId, async (tx) => {
      tx.capability = capability.verdict;
      tx.waitsForTrial = capability.waiting;
      if (this.deps.workRules) tx.workRules = { by: written ? principal.actorId : null, decides: hasDecisionAuthority(principal, command.projectId, "document"),
        facts: () => this.deps.workRules!.facts(command.projectId), problem: (name, body) => this.deps.workRules!.problem(name, body) };
      if (this.deps.improvementTasks) tx.improvement = { by: written ? principal.actorId : null, now: this.deps.clock.now(), settings: () => this.deps.improvementTasks!(command.projectId), hash: text => this.deps.hasher.hash(text) };
      const project = await tx.getProject();
      if (command.type !== "project.create") required(project, "Project");

      const prior = await tx.getOperation(command.operationId);
      if (prior) {
        if (prior.commandHash !== commandHash || prior.actorId !== principal.actorId) {
          throw new DomainError("OPERATION_REUSED", "Operation ID was used for a different command");
        }
        return prior.result;
      }
      // Thrown, not journalled, like every refusal for want of authority: once the file or the Task says otherwise the same operation goes through.
      if (asLead) await requireSquadLead(tx, principal, command);
      if (command.type === "task.update") await assertNotTakenIntoSquad(tx, principal, command);

      const createdAt = this.deps.clock.now();
      let result: CommandResult;
      let effects: Effect[] = [];
      try {
        const outcome = await tx.savepoint(() => this.apply(tx, principal, command,
          createdAt, subjectsFor, methodResultReview, bypassedStaffingChecks, confirmationEntry, guardMessagePost, projectOwner, written, saidNow, squadLead));
        result = outcome.result;
        effects = outcome.effects;
        // Read after the savepoint held and before the journal: the journalled receipt is what a replay returns.
        const changedTask = NOTICE_WITHDRAWAL_TOLD.has(command.type) && "taskId" in command ? command.taskId : undefined;
        if (changedTask && result.status === "applied" && (tx.withdrawnAssignmentNotices?.() ?? 0) > 0) {
          const assignment = await tx.sessionAssignments?.getTaskSessionAssignment(changedTask);
          result = { ...result, notices: [...result.notices ?? [], noticeWithdrawnLine(assignment?.version ?? 0)] };
        }
      } catch (error) {
        // An ability not seen or seen to be missing (trying again may change it), a provider hold, or a queue release or claim that cannot happen yet, is a temporary state, not a decision about this
        // command: nothing is journalled, so the same operation ID is evaluated afresh later instead of replaying the refusal forever.
        if (error instanceof DomainError && NOT_JOURNALLED.has(error.code)) throw error;
        if (error instanceof DomainError) {
          result = {
            status: "rejected", operationId: command.operationId, code: error.code,
            message: error.message, ...(error.currentVersion === undefined ? {} : { currentVersion: error.currentVersion }),
          };
        } else if (error instanceof PersistenceRejectedError) {
          // The savepoint rolled back, so this is a known rejection rather than an unknown commit.
          result = { status: "rejected", operationId: command.operationId, code: "STORAGE_REJECTED", message: error.message };
        } else {
          throw error;
        }
      }
      const operation: Operation = {
        projectId: command.projectId, id: command.operationId, actorId: principal.actorId,
        commandHash, commandType: command.type, result, createdAt,
      };
      await tx.insertOperation(operation);
      for (const effect of effects) {
        const event: OutboxEvent = {
          projectId: command.projectId, id: this.deps.ids.next(), operationId: command.operationId,
          effectKey: `${command.projectId}:${effect.kind}:${effect.entityId}`,
          kind: effect.kind, entityId: effect.entityId, version: effect.version, createdAt,
        };
        await tx.appendOutbox(event);
      }
      return result;
    });
  }

  /** Whether whoever gets the work of this command was seen to have what it needs. Commands that give nothing out are not looked at. */
  private async capabilityOf(command: Command, principal: Principal): Promise<{ verdict: CapabilityVerdict | null; waiting: ReadonlySet<string> }> {
    const gate = this.deps.capabilityGate, waiting = new Set<string>();
    const ask = (what: CapabilityDispatch) => gate!(command.projectId, what, principal.actorId);
    const verdict = !gate ? null
      : command.type === "line.append" ? await ask({ sessionId: command.sessionId, taskId: command.taskId })
      : command.type === "runtime.run.reserve" ? command.evaluation ? null : await ask({ sessionId: command.sessionId, taskId: command.taskId })
      : command.type === "task.assignment.set" ? command.target.kind === "owned" ? await ask({ sessionId: command.target.sessionId, taskId: command.taskId }) : null
      : command.type === "team.dispatch" ? await ask({ member: command.to, taskId: command.taskId })
      : command.type === "task.start" ? await ask({ taskId: command.taskId })
      : command.type === "queue.claim" || command.type === "queue.continue" || command.type === "queue.retryFailed" ? await ask({ queueEntryId: command.entryId }) : null;
    if (gate && command.type === "line.begin") {
      // The entries before it: one that could not be tried just now does not hold it up.
      const before = await this.deps.uow.read(command.projectId, async reader => {
        const lines = reader.sessionLines, entry = await lines?.getSessionLineEntry(command.entryId);
        const queued = entry ? (await lines!.listUnfinishedSessionLineEntries(entry.sessionId)).filter(item => item.state === "queued") : [];
        return queued.slice(0, Math.max(queued.findIndex(item => item.id === command.entryId), 0));
      });
      for (const entry of before) {
        const own = await ask({ sessionId: entry.sessionId, taskId: entry.taskId });
        if (own?.state === "open" && own.later) waiting.add(entry.id);
      }
    }
    return { verdict, waiting };
  }

  /** The Task and Delivery a precondition mark or its withdrawal is about: the Delivery belongs to the Task and is its current one (the same notion of current as the acceptance relay). */
  private async preconditionTarget(tx: Transaction, taskId: string, deliveryId: string) {
    const task = required(await tx.getTask(taskId), "Task");
    const delivery = required(await tx.getDelivery(deliveryId), "Delivery");
    if (delivery.taskId !== task.id) throw new DomainError("TARGET_MISMATCH", "The delivery belongs to another Task");
    const latest = [...await tx.listDeliveries(task.id)].sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.id.localeCompare(y.id)).at(-1);
    if (!latest || latest.id !== delivery.id) throw new DomainError("DELIVERY_NOT_CURRENT", "Only the Task's current delivery can be marked");
    return { task, delivery };
  }
  /** This version counts from now on: who agreed to it is written down, and whoever works from an older one is asked to look. */
  private async adoptDocument(tx: Transaction, command: { projectId: string; operationId: string; reason: string }, document: Document, revisionId: string, actorId: string, now: string): Promise<Outcome> {
    const base = { status: "applied" as const, operationId: command.operationId };
    const decisionId = this.deps.ids.next();
    const decision: DocumentDecision = {
      projectId: command.projectId, id: decisionId, documentId: document.id,
      revisionId: revisionId, actorId, reason: command.reason, createdAt: now,
    };
    await tx.insertDocumentDecision(decision);
    await tx.updateDocument({ ...document, status: "published", version: document.version + 1, adoptedRevisionId: revisionId }, document.version);
    const impactIds: string[] = [];
    const effects: Effect[] = [{ kind: "document", entityId: document.id, version: document.version + 1 }];
    for (const task of await tx.findTasksUsingDocument(document.id)) {
      if (task.state !== "in_progress") continue;
      const taskRevision = required(await tx.getTaskRevision(task.id, task.currentRevisionId), "Task revision");
      if (!taskRevision.basisSetId) continue;
      const basis = required(await tx.getBasisSet(task.id, taskRevision.id, taskRevision.basisSetId), "Basis set");
      const member = basis.members.find((item) => item.documentId === document.id);
      if (!member || member.revisionId === revisionId) continue;
      const superseded = (await tx.listImpacts(task.id)).filter((item) => item.documentId === document.id && item.state === "pending");
      await tx.supersedeImpacts(task.id, document.id);
      for (const old of superseded) effects.push({ kind: "impact.superseded", entityId: old.id, version: 2 });
      const impact: Impact = {
        projectId: command.projectId, id: this.deps.ids.next(), taskId: task.id,
        taskRevisionId: taskRevision.id, documentId: document.id,
        fromRevisionId: member.revisionId, toRevisionId: revisionId,
        state: "pending", decisionId: null, createdAt: now,
      };
      await tx.insertImpact(impact);
      impactIds.push(impact.id);
      effects.push({ kind: "impact", entityId: impact.id, version: 1 });
    }
    return { result: { ...base, entityId: document.id, version: document.version + 1, revisionId: revisionId, decisionId, impactIds }, effects };
  }
  private async apply(tx: Transaction, principal: Principal, command: Command, now: string, subjectsFor: (actorId: string) => string[],
    methodResultReview: MethodResultReview | undefined, bypassedStaffingChecks: readonly StaffingBypassCode[],
    confirmationEntry?: string, guardMessagePost?: SessionMessagePostGuard, projectOwner: string | null = null, written = false, saidNow = written, squadLead = false): Promise<Outcome> {
    if (command.type === "task.handoff.approve" || command.type === "task.handoff.sendBack")
      return reviewPersonalHandoff(tx, principal, command, now, this.deps,
        nested => this.apply(tx, principal, nested, now, subjectsFor, methodResultReview, bypassedStaffingChecks));
    if (command.type === "flow.configure") return applyFlow(tx, principal, command, now);
    if (command.type === "role.settings.configure") return applyRoleSettings(tx, principal, command, now);
    if (command.type === "goal.measure.set" || command.type === "goal.reading.record") return applyGoalMeasure(tx, principal, command, now);
    if (command.type === "team.configure" || command.type === "team.dispatch" ||
        command.type === "task.handoff.respond" || command.type === "task.handoff.release")
      return applyTeam(tx, principal, command, now, this.deps);
    await guardTeamCommand(tx, principal, command, this.deps, confirmationEntry, squadLead);
    if (isLiveUseCommand(command))
      return applyLiveUse({ tx, principal, command, now, projectOwner, nextId: () => this.deps.ids.next(),
        ...(this.deps.collaborationAuthority && { isProjectActor: this.deps.collaborationAuthority.isProjectActor }),
        ...(this.deps.mergeFacts ? { mergeFacts: this.deps.mergeFacts } : {}) });
    if (command.type.startsWith("task.attention."))
      return applyTaskAttention(tx, command as import("@evoloop/contracts").TaskAttentionCommand,
        principal.actorId, now);
    if(command.type==='runtime.providerHold.release')
      return applyProviderHoldRelease(tx,principal,command,now,()=>this.deps.ids.next());
    if(command.type==='runtime.session.executionProfile.revise'||command.type==='runtime.session.recovery.resume')
      return applySessionRecovery(tx,principal,command,now,()=>this.deps.ids.next(),this.deps.recoveryAuthority);
    if (command.type.startsWith("leader.notice")) {
      if (command.type === "leader.noticePacket.build" || command.type === "leader.noticePacket.sent" || command.type === "leader.noticePacket.observe") {
        const service = await this.deps.leaderNoticeServiceActor?.(command.projectId);
        if (!service || service !== principal.actorId) throw new DomainError("FORBIDDEN", "Only the Leader notice service identity may run notice packet steps");
      }
      return applyLeaderNoticePacket(tx, principal, command as import("@evoloop/contracts/leader-notice-packets").LeaderNoticePacketCommand, now);
    }
    if (command.type.startsWith("schedule.dispatch.") || command.type.startsWith("schedule.directList.") || command.type.startsWith("schedule.directEntry."))
      return applyScheduleDispatch(tx, principal, command as import("@evoloop/contracts/schedule-dispatch").ScheduleDispatchCommand, now, () => this.deps.ids.next());
    if (command.type.startsWith("line."))
      return applySessionLine(tx, principal, command as import("@evoloop/contracts/session-line").SessionLineCommand, now,
        () => this.deps.ids.next(), this.deps.sessionLineBusinessActor, this.deps.taskTimingAuthority);
    if (command.type.startsWith("decision.request."))
      return applyDecisionRequest(tx, principal, command as import("@evoloop/contracts/decision-requests").DecisionRequestCommand, now, subjectsFor);
    if (command.type.startsWith("message.group."))
      return applyMessageGroup(tx, principal, command as import("@evoloop/contracts/message-groups").MessageGroupCommand, now);
    if (command.type.startsWith("session.message.")) {
      if (command.type === "session.message.post") await guardMessagePost?.(tx, command);
      const outcome = await applySessionMessage(tx, principal, command as SessionMessageCommand, now, this.deps.reviewNominatorClass, written);
      // Only words that came in through the command entry are what their sender said just now: a notice or a timer releases nothing.
      if (saidNow && command.type === "session.message.post" && command.target.kind === "owned") outcome.effects.push(
        ...await releaseOwnStop(tx, principal, command.projectId, command.target.sessionId, now, () => this.deps.ids.next()));
      return outcome;
    }
    if (command.type === "session.input.reply")
      return applyNativeInputReply(tx, principal, command, now);
    if (command.type === "session.profile.set" || command.type === "session.identity.set" || command.type.startsWith("task.assignment.")) {
      const result = await applySessionAssignment({ tx, principal, command: command as SessionAssignmentCommand, now, squadLead });
      const effects = [{ kind: command.type, entityId: result.entityId, version: result.version! }];
      if (command.type !== "task.assignment.set") return { result, effects };
      // Today's assignment is told to its Session in the same transaction; what cannot be told is said in the receipt.
      const told = await notifyAssignment(tx, principal, command, now,
        { nextId: () => this.deps.ids.next(), communicationCheck: this.deps.communicationCheck });
      return { result: { ...result, ...(told.notices.length && { notices: [...result.notices ?? [], ...told.notices] }) },
        effects: [...effects, ...told.effects] };
    }
    const base = { status: "applied" as const, operationId: command.operationId };
    const actorId = principal.actorId;
    if (command.type === "task.timing.set") {
      const task = required(await tx.getTask(command.taskId), "Task");
      requireVersion(task.version, command.expectedTaskVersion);
      if (!tx.taskTiming) throw new DomainError("TIMING_UNAVAILABLE", "Task timing store unavailable");
      const existingTiming = await tx.taskTiming.get(task.id);
      if ((command.repeat === "daily" || command.scope !== "this") &&
        !await this.deps.taskTimingAuthority?.(command.projectId, actorId, task.owner,
          taskTimingScopeId(existingTiming?.rootTaskId ?? task.id)))
        throw new DomainError("TIMING_AUTHORITY_REQUIRED", "No current scheduling grant covers this Task Role and actor");
      if (command.scope !== "future" && (command.title !== undefined || command.content !== undefined || command.acceptance !== undefined))
        throw new DomainError("TASK_CONTENT_OWNED", "Edit current Task content through task.update and choose its repeat scope");
      if (command.scope !== "future" && task.state !== "todo") throw new DomainError("REOPEN_REQUIRED", "任务已经开工，先退回待办。");
      if (command.scope !== "future") await requireNoInflightRun(tx, task.id);
      // Future copies take the items from the Task, so their wording is not edited here and their body keeps the generated table.
      const held = command.scope !== "this" && (command.content !== undefined || command.acceptance !== undefined)
        ? await tx.getTaskProposal(existingTiming?.rootTaskId ?? task.id) : null;
      if (held?.acceptanceItems && command.acceptance !== undefined)
        throw new DomainError("ACCEPTANCE_ITEMS_OWNED", "这个系列的验收是按条目排出来的，改验收用 task.update 的 acceptanceItems。");
      const view = await tx.taskTiming.set(held?.acceptanceItems && command.content !== undefined
        ? { ...command, content: contentWithAcceptance(command.content, held.acceptanceItems, held.notPass) } : command, actorId, now);
      return { result: { ...base, entityId: task.id, version: view.version }, effects: [{ kind: "task.timing", entityId: task.id, version: view.version }] };
    }
    if (command.type === "task.timing.stop") {
      if (!tx.taskTiming) throw new DomainError("TIMING_UNAVAILABLE", "Task timing store unavailable");
      const view = await tx.taskTiming.stop(command, actorId, now);
      return { result: { ...base, entityId: command.taskId, version: view.version }, effects: [{ kind: "task.timing", entityId: command.taskId, version: view.version }] };
    }
    if (command.type === "task.create") await requireRealTaskOwner(tx, command.owner);
    if (command.type === "task.update") {
      const priorTask = await tx.getTask(command.taskId);
      if (priorTask && priorTask.owner !== command.owner) await requireRealTaskOwner(tx, command.owner);
      else await requireAssignableOwner(tx, command.owner);
    }
    if (command.type === "task.start") {
      await tx.sessionLines?.assertNotQueuedInLine(command.taskId, command.operationId);
      await requireAssignableOwner(tx, required(await tx.getTask(command.taskId), "Task").owner);
    }
    if (command.type === "runtime.session.reserve") await requireAssignableOwner(tx, command.roleId);
    if (command.type === "schedule.create") await requireRealTaskOwner(tx, command.template.owner);
    if (command.type === "schedule.revise") {
      const schedule = await tx.getSchedule(command.scheduleId);
      if (schedule?.revision.template.owner === command.template.owner) await requireAssignableOwner(tx, command.template.owner);
      else await requireRealTaskOwner(tx, command.template.owner);
    }
    switch (command.type) {
      case "project.member.name.set": {
        if (!tx.setMemberName || !this.deps.memberRegistered) throw new DomainError("UNAVAILABLE", "Member registration is unavailable");
        if (!await this.deps.memberRegistered(command.projectId, command.memberId)) throw new DomainError("NOT_FOUND", "Project member was not found");
        await tx.setMemberName(command.memberId, command.displayName, command.expectedVersion, principal.actorId, command.reason, now);
        return { result: { ...base, entityId: command.projectId, version: command.expectedVersion + 1 }, effects: [] };
      }
      case "project.create": {
        if (await tx.getProject()) throw new DomainError("ALREADY_EXISTS", "Project already exists");
        const project: Project = { id: command.projectId, title: command.title, createdAt: now };
        await tx.insertProject(project);
        return { result: { ...base, entityId: project.id, version: 1 }, effects: [{ kind: "project", entityId: project.id, version: 1 }] };
      }
      case "document.create": {
        if (await tx.getDocument(command.documentId)) throw new DomainError("ALREADY_EXISTS", "Document already exists");
        if (command.kind === "task") throw new DomainError("TASK_CONTENT_OWNED", "Task documents are created through task.create");
        if (command.origin && command.kind !== "issue" && command.kind !== "report" && command.kind !== "organization_review" && command.kind !== "brief")
          throw new DomainError("INVALID_ORIGIN", "Only issue and report documents may cite a Task or Run origin");
        if (command.reportDay && command.kind !== "report") throw reportDayOnReports();
        requireBody(command.body);
        let origin: Document["origin"] = null;
        if (command.origin) {
          const task = await tx.getTask(command.origin.taskId);
          if (!task || task.projectId !== command.projectId) throw new DomainError("ORIGIN_MISMATCH", "Origin Task is unavailable in this project");
          let taskRevisionId = task.currentRevisionId;
          if (command.origin.runId) {
            const run = await tx.getRuntimeRun(command.origin.runId);
            if (!run || run.projectId !== command.projectId || run.taskId !== task.id || run.state === "unknown")
              throw new DomainError("ORIGIN_MISMATCH", "Origin Run must belong to the Task and have a known state");
            taskRevisionId = run.taskRevisionId;
          }
          if (!await tx.getTaskRevision(task.id, taskRevisionId))
            throw new DomainError("ORIGIN_MISMATCH", "Fixed origin Task revision is unavailable");
          origin = { taskId: task.id, runId: command.origin.runId ?? null, taskRevisionId };
        }
        const organizationReview = reviewMetadata(command.kind ?? null, command.organizationReview);
        await validatePreviousReview(organizationReview, command.projectId, command.documentId,
          id => tx.getDocument(id), (id, revision) => tx.getDocumentRevision(id, revision));
        const revisionId = this.deps.ids.next();
        const document: Document = {
          projectId: command.projectId, id: command.documentId, title: command.title,
          version: 1, currentRevisionId: revisionId, adoptedRevisionId: null,
          kind: command.kind ?? null, status: "draft", origin, ...(command.reportDay ? { reportDay: command.reportDay } : {}),
        };
        const revision: DocumentRevision = {
          projectId: command.projectId, documentId: document.id, id: revisionId, body: command.body,
          format: "markdown", mediaType: "text/markdown", originalName: `${document.id}.md`, payloadRef: null,
          entrypoint: null, assetsManifest: [], contentHash: this.deps.hasher.hash(command.body), author: actorId,
          createdAt: now, previousRevisionId: null, reason: "Initial draft",
          ...(organizationReview ? { organizationReview } : {}),
        };
        await tx.insertDocument(document);
        await tx.insertDocumentRevision(revision);
        return { result: { ...base, entityId: document.id, version: 1, revisionId }, effects: [{ kind: "document", entityId: document.id, version: 1 }] };
      }
      case "document.revise": {
        const document = required(await tx.getDocument(command.documentId), "Document");
        requireVersion(document.version, command.expectedVersion);
        if (document.kind === "task") throw new DomainError("TASK_CONTENT_OWNED", "Task content must be changed through task.update");
        if (document.status === "archived") throw new DomainError("DOCUMENT_ARCHIVED", "Restore the document before revision");
        const previous = required(await tx.getDocumentRevision(document.id, document.currentRevisionId), "Document revision");
        if (previous.format !== "markdown") throw new DomainError("FORMAT_CHANGE_REQUIRES_PAYLOAD", "HTML revisions require the payload workflow");
        requireBody(command.body);
        const organizationReview = reviewMetadata(document.kind, command.organizationReview, previous.organizationReview);
        await validatePreviousReview(organizationReview, command.projectId, document.id,
          id => tx.getDocument(id), (id, revision) => tx.getDocumentRevision(id, revision), previous.organizationReview);
        const revisionId = this.deps.ids.next();
        const revision: DocumentRevision = {
          projectId: command.projectId, documentId: document.id, id: revisionId, body: command.body,
          format: "markdown", mediaType: "text/markdown", originalName: `${document.id}.md`, payloadRef: null,
          entrypoint: null, assetsManifest: [], contentHash: this.deps.hasher.hash(command.body), author: actorId,
          createdAt: now, previousRevisionId: document.currentRevisionId, reason: command.reason,
          ...(organizationReview ? { organizationReview } : {}),
        };
        await tx.insertDocumentRevision(revision);
        await tx.updateDocument({ ...document, version: document.version + 1, currentRevisionId: revisionId }, document.version);
        return { result: { ...base, entityId: document.id, version: document.version + 1, revisionId }, effects: [{ kind: "document", entityId: document.id, version: document.version + 1 }] };
      }
      case "document.adopt":
      case "document.publish": {
        const document = required(await tx.getDocument(command.documentId), "Document");
        requireVersion(document.version, command.expectedVersion);
        if (document.kind === "task") throw new DomainError("TASK_CONTENT_OWNED", "Task content is published through task.start");
        if (document.status === "archived") throw new DomainError("DOCUMENT_ARCHIVED", "Restore the document before publishing");
        if (document.currentRevisionId !== command.revisionId || document.adoptedRevisionId === command.revisionId) {
          throw new DomainError("NOT_CANDIDATE", "Only the current unadopted candidate can be adopted");
        }
        const revision = required(await tx.getDocumentRevision(document.id, command.revisionId), "Document revision");
        await assertRuleChange(tx, document, { as: "agree", revision });
        return this.adoptDocument(tx, command, document, revision.id, actorId, now);
      }
      case "document.returnTo": {
        const document = required(await tx.getDocument(command.documentId), "Document");
        requireVersion(document.version, command.expectedVersion);
        if (document.status === "archived") throw new DomainError("DOCUMENT_ARCHIVED", "这份撤下了。先恢复它，再退回。");
        const before = required(await tx.getDocumentRevision(document.id, command.revisionId), "Document revision");
        const present = document.adoptedRevisionId ? await tx.getDocumentRevision(document.id, document.adoptedRevisionId) : null;
        if (!present || !await tx.hasDocumentAdoption(document.id, before.id)) throw new DomainError("NOT_AGREED_BEFORE", "只能退回到以前点过头的一版。");
        if (before.contentHash === present.contentHash) throw new DomainError("INVALID_STATE", "现在生效的就是这一版的原文，没有要退的。");
        if (!await assertRuleChange(tx, document, { as: "return", revision: before }))
          throw new DomainError("NOT_A_RULE", "这份文档不是规矩，不能这样退回。改正文存一版，再点头。");
        const revision: DocumentRevision = { projectId: document.projectId, documentId: document.id, id: this.deps.ids.next(), body: before.body, format: "markdown", mediaType: "text/markdown",
          originalName: `${document.id}.md`, payloadRef: null, entrypoint: null, assetsManifest: [], contentHash: before.contentHash, author: actorId, createdAt: now,
          previousRevisionId: document.currentRevisionId, reason: command.reason, ...(before.organizationReview ? { organizationReview: before.organizationReview } : {}) };
        await tx.insertDocumentRevision(revision);
        const outcome = await this.adoptDocument(tx, command, { ...document, currentRevisionId: revision.id }, revision.id, actorId, now);
        return document.currentRevisionId === document.adoptedRevisionId ? outcome :
          { ...outcome, result: { ...outcome.result, notices: ["另有一版没点头的，没有带上。它还在历史里。"] } };
      }
      case "document.archive":
      case "document.restore": {
        const document = required(await tx.getDocument(command.documentId), "Document");
        requireVersion(document.version, command.expectedVersion);
        if (document.kind === "task") throw new DomainError("TASK_CONTENT_OWNED", "Task document lifecycle follows its Task");
        const next = command.type === "document.archive" ? "archived" : document.adoptedRevisionId ? "published" : "draft";
        if (document.status === next || command.type === "document.restore" && document.status !== "archived")
          throw new DomainError("INVALID_STATE", "Document is not in the required state");
        const rule = await assertRuleChange(tx, document, { as: command.type === "document.archive" ? "archive" : "restore" });
        // A rule counts again at once: whoever brings it back agreed to it anew.
        if (rule && next === "published") await tx.insertDocumentDecision({ projectId: document.projectId, id: this.deps.ids.next(), documentId: document.id,
          revisionId: document.adoptedRevisionId!, actorId, reason: command.reason, createdAt: now });
        await tx.updateDocument({ ...document, status: next, version: document.version + 1 }, document.version);
        return { result: { ...base, entityId: document.id, version: document.version + 1, // Who took it down and when is with the operation; why is kept there as well.
          ...(rule && next === "archived" && document.adoptedRevisionId ? { notices: [`规矩「${rule.name}」撤下了：${command.reason}`] } : {}) },
          effects: [{ kind: "document", entityId: document.id, version: document.version + 1 }] };
      }
      case "document.reportDay.set": {
        const { reportDay: before, ...document } = required(await tx.getDocument(command.documentId), "Document");
        requireVersion(document.version, command.expectedVersion);
        if (document.kind !== "report") throw reportDayOnReports();
        if ((before ?? null) === command.reportDay)
          throw new DomainError("INVALID_STATE", before ? `这份已经是 ${before} 的日报。` : "这份本来就没有写是哪一天的日报。");
        await tx.updateDocument({ ...document, version: document.version + 1, ...(command.reportDay ? { reportDay: command.reportDay } : {}) }, document.version);
        return { result: { ...base, entityId: document.id, version: document.version + 1 },
          effects: [{ kind: "document", entityId: document.id, version: document.version + 1 }] };
      }
      case "task.create": {
        if (await tx.getTask(command.taskId)) throw new DomainError("ALREADY_EXISTS", "Task already exists");
        checkAcceptanceSequence(command.completionBoundary, command.acceptancePrecondition);
        if (command.timing?.repeat === "daily" &&
          !await this.deps.taskTimingAuthority?.(command.projectId, actorId, command.owner,taskTimingScopeId(command.taskId)))
          throw new DomainError("TIMING_AUTHORITY_REQUIRED", "No current scheduling grant covers this Task Role and actor");
        requireBody(command.content);
        if (command.domainId) {
          const domain = required(await tx.getBusinessDomain(command.domainId), "Business domain");
          if (domain.state !== "active") throw new DomainError("DOMAIN_RETIRED", "Task requires an active domain");
        }
        const documentIds = command.documentIds ?? [];
        if (new Set(documentIds).size !== documentIds.length) throw new DomainError("DUPLICATE_DOCUMENT", "Linked documents must be unique");
        // The reason is the choice: a Task with no stage says why, and nothing else marks it.
        const noStageChosen = !command.stageId && command.noStageReason !== undefined;
        if (command.stageId && command.noStageReason !== undefined) throw new DomainError("STAGE_CHOICE_INVALID", "Give stageId or noStageReason, not both. " + STAGE_CHOICE_MESSAGE);
        if (command.stageId === null && !noStageChosen) throw new DomainError("STAGE_CHOICE_INVALID", "stageId: null (not part of any stage) needs noStageReason. " + STAGE_CHOICE_MESSAGE);
        // Missing or malformed fields are collected and refused together, so one try shows everything to fix.
        const problems: DomainError[] = [];
        const items = command.acceptanceItems;
        if (!items === !command.acceptance)
          problems.push(new DomainError("ACCEPTANCE_ITEMS_CONFLICT", "验收写一种：acceptanceItems（每条写怎么试、应该看到）或一段 acceptance 文字。"));
        if (command.notPass && !items)
          problems.push(new DomainError("ACCEPTANCE_ITEMS_CONFLICT", "notPass（什么不算过）和 acceptanceItems 一起写。"));
        if (command.liveUsePlan && command.completionBoundary !== "used")
          problems.push(new DomainError("LIVE_USE_NOT_EXPECTED", "liveUsePlan 只用在 completionBoundary: \"used\" 的任务上。"));
        if (command.liveUsePlan) {
          try { await assertAgreedUse(command.projectId, command.liveUsePlan, now, this.deps.collaborationAuthority?.isProjectActor); }
          catch (error) { if (error instanceof DomainError) problems.push(error); else throw error; }
        }
        const collect = async (check: () => void | Promise<unknown>): Promise<void> => {
          try { await check(); } catch (error) { if (error instanceof DomainError) problems.push(error); else throw error; }
        };
        if (!noStageChosen && !command.stageId && this.deps.requireTaskStage) problems.push(new DomainError("STAGE_CHOICE_REQUIRED", STAGE_CHOICE_MESSAGE));
        if (command.stageId) {
          const stage = required(await tx.getStage(command.stageId), "Stage");
          if (stage.state !== "active") throw new DomainError("INVALID_STAGE", "Stage task requires an active stage");
          if (!command.consumer || !command.evidence || !command.stopCondition) problems.push(new DomainError("INCOMPLETE_PROPOSAL", "Stage task needs consumer, evidence and stop condition"));
        }
        for (const id of documentIds) required(await tx.getDocument(id), "Linked document");
        if (this.deps.requireInterfaceDeclaration && command.affectsInterface === undefined)
          problems.push(new DomainError("TASK_INTERFACE_DECLARATION_REQUIRED", "请声明这项任务是否改变使用者可见的页面、组件或交互"));
        let visualEvidence = undefined as Awaited<ReturnType<typeof taskVisualEvidence>> | undefined;
        await collect(async () => { visualEvidence = await taskVisualEvidence(tx, command.affectsInterface, documentIds); });
        let method = undefined as Awaited<ReturnType<WorkflowService["checkedMethod"]>> | undefined;
        await collect(async () => { method = await this.checkedMethod(tx, command.projectId, command.method ?? null); });
        // Who accepts is one field. `decision` is the only way to a Task with no acceptance, and only a cognition research Task in a
        // stage, consumed by its own owner and created with Task decision authority, may be one.
        const decisionOnly = command.acceptanceTarget === "decision";
        const ownerRole = decisionOnly ? await standingOf(await tx.getRole(command.owner), tx) : null;
        if (decisionOnly && !(command.kind === "research" && !!command.stageId && command.consumer === command.owner &&
          ownerRole?.proposal?.templateKey === "cognition" && hasDecisionAuthority(principal, command.projectId, "task")))
          problems.push(new DomainError("ACCEPTANCE_POLICY", "acceptanceTarget decision is only for a cognition Role's research Task in a stage, with consumer equal to owner and Task decision authority; every other Task requires current delivery use"));
        // The stored mode follows the target: human means the named human must use the result, anything else (or nothing) an Agent other
        // than the author. A decision-only Task stores no mode and no target.
        if (decisionOnly && command.completionBoundary === "used")
          problems.push(new DomainError("LIVE_USE_NOT_EXPECTED", "decision 任务没有交付，不能要求真用。"));
        const createdMode = decisionOnly ? undefined : command.acceptanceTarget === "human" ? "human_required" as const : "independent_agent" as const;
        const createdTarget = command.acceptanceTarget === "decision" ? null : command.acceptanceTarget ?? null;
        // A Flow may take over a Task that names a member of its first check, unless it asks for a human, the Leader or a decision (the pin below).
        const adoptable = !!command.consumer && (command.acceptanceTarget === undefined || command.acceptanceTarget === null ||
          command.acceptanceTarget === "named_agent" || command.acceptanceTarget === "business_session");
        if (createdMode === "human_required" && !command.consumer)
          problems.push(new DomainError("ACCEPTANCE_POLICY", "human-required Tasks need the exact human consumer actor"));
        if (command.acceptancePurpose && createdMode !== "human_required")
          problems.push(new DomainError("ACCEPTANCE_POLICY", "An acceptance purpose applies only to a named human reader"));
        // Only what someone wrote: a Task the service makes itself (a defect card, a trial review) would be lost with nobody told.
        if (written && this.deps.isHumanActor) {
          const problem = await acceptanceNobodyCouldGive(command.projectId, { consumer: command.consumer, mode: createdMode, purpose: command.acceptancePurpose }, this.deps.isHumanActor);
          if (problem && !(command.kind && command.consumer && adoptable && await flowPin(tx, command.taskId, command.kind, command.consumer))) problems.push(problem);
        }
        if (command.acceptanceTarget === "named_agent" && !command.consumer)
          problems.push(new DomainError("ACCEPTANCE_POLICY", "named_agent acceptance needs the declared consumer: the business identity that accepts directly"));
        // A Task that declares no acceptance of its own takes it from the Flow that claims its kind: the first required check's member
        // becomes the consumer, accepting directly, and the proposal pins that Flow revision for every later Delivery. A Task that names
        // a consumer who is a member of that check (as named_agent, business_session or no target) is taken over the same way, and the
        // proposal keeps what was written (flowAdoptedFrom). A human, Leader or decision target never is.
        const claimingFlow = async () => decisionOnly || !command.kind ? null
          : command.consumer === undefined && command.acceptanceTarget === undefined ? await flowPin(tx, command.taskId, command.kind)
          : adoptable ? await flowPin(tx, command.taskId, command.kind, command.consumer!) : null;
        let parts: TaskPart[] | undefined, flowName: string | undefined;
        const before = problems.length;
        await collect(async () => {
          const page = decisionOnly ? null : await this.methodParts(tx, command.projectId, command.method ?? null);
          flowName = command.parts || page ? (await claimingFlow())?.flowName : undefined;
          parts = agreedParts({ written: command.parts, prior: undefined, methodChanged: true, interface: command.affectsInterface === true, interfaceChanged: true, page: flowName ? null : page });
          const problem = taskPartsProblem(parts, { boundary: command.completionBoundary, affectsInterface: command.affectsInterface, decisionOnly, flowName });
          if (problem) throw problem;
        });
        // With the pieces refused there is no telling whether a drawing is among them, and "take another method" would contradict what was just said of them.
        // A method that is not known (undefined) is put right first, for the same reason.
        if (this.deps.requireInterfaceMethod && method !== undefined && problems.length === before) { const problem = interfaceMethodProblem(command.affectsInterface, command.method ?? null, true, parts, flowName); if (problem) problems.push(problem); }
        // A delivery-type Task (everything but a decision-only cognition Task) says when it may close. Tasks made before this existed declare nothing and close as `delivered`.
        if (this.deps.requireCompletionBoundary && !decisionOnly && command.completionBoundary === undefined)
          problems.push(new DomainError("COMPLETION_BOUNDARY_REQUIRED", "a delivery Task must declare completionBoundary: \"delivered\" (closes once the Delivery is used), \"merged\" (also needs its PR merged into the main line, as the repository shows) or \"used\" (also needs a good record of real use)"));
        throwAllProblems(problems);
        const liveUse = command.completionBoundary === "used" ? liveUseStore(tx) : null;
        const acceptance = items ? renderAcceptance(items, command.notPass) : command.acceptance!;
        const content = contentWithAcceptance(command.content, items, command.notPass);
        const revisionId = this.deps.ids.next();
        const documentId = this.deps.ids.next();
        const contentRevisionId = this.deps.ids.next();
        const document: Document = { projectId: command.projectId, id: documentId, title: command.title,
          kind: "task", status: "draft", version: 1, currentRevisionId: contentRevisionId, adoptedRevisionId: null };
        const contentRevision: DocumentRevision = { projectId: command.projectId, documentId, id: contentRevisionId,
          body: content, format: "markdown", mediaType: "text/markdown", originalName: `${documentId}.md`,
          payloadRef: null, entrypoint: null, assetsManifest: [], contentHash: this.deps.hasher.hash(content),
          author: actorId, createdAt: now, previousRevisionId: null, reason: "Initial task content" };
        const task: Task = { projectId: command.projectId, id: command.taskId, version: 1,
          currentRevisionId: revisionId, title: command.title, content,
          contentDocumentId: documentId, contentRevisionId, kind: command.kind ?? null, domainId: command.domainId ?? null,
          acceptance, owner: command.owner, state: "todo" };
        const revision: TaskRevision = { projectId: command.projectId, taskId: task.id, id: revisionId,
          version: 1, title: task.title, content: task.content, contentDocumentId: documentId, ...(visualEvidence && { visualEvidence }), ...(method && { method }),
          contentRevisionId, kind: task.kind, domainId: task.domainId ?? null, acceptance: task.acceptance, owner: task.owner,
          state: "todo", basisSetId: null, actorId, reason: "Initial task", createdAt: now };
        await tx.insertDocument(document);
        await tx.insertDocumentRevision(contentRevision);
        await tx.insertTask(task);
        await tx.insertTaskRevision(revision);
        const pin = await claimingFlow();
        const adoptedFrom = pin && command.consumer ? { consumer: command.consumer,
          acceptanceTarget: (command.acceptanceTarget ?? null) as "named_agent" | "business_session" | null } : undefined;
        const review = pin ? await flowReviewConditions(tx, pin, acceptance) : null;
        await tx.insertTaskProposal({ projectId: command.projectId, taskId: task.id, taskRevisionId: revisionId,
          stageId: command.stageId ?? null, consumer: pin?.consumer ?? command.consumer ?? "", useRequired: !decisionOnly,
          acceptanceMode: createdMode ?? null,
          acceptanceTarget: pin ? "named_agent" : createdTarget,
          ...(pin && { flowName: pin.flowName, flowVersion: pin.flowVersion }),
          ...(adoptedFrom && { flowAdoptedFrom: adoptedFrom }),
          ...(review?.numbers.length && { flowReviewConditions: review.numbers }),
          acceptancePurpose: command.acceptancePurpose ?? null,
          acceptancePrecondition: command.acceptancePrecondition ?? null,
          completionBoundary: decisionOnly ? null : command.completionBoundary ?? null,
          ...(items && { acceptanceItems: items }), ...(command.notPass && { notPass: command.notPass }),
          ...(command.taskSize && { taskSize: command.taskSize }), ...(command.needs && { needs: orderedCapabilities(command.needs) }),
          ...(parts && { parts }),
          evidence: command.evidence ?? "", stopCondition: command.stopCondition ?? "", createdAt: now });
        if (liveUse && command.liveUsePlan) await liveUse.appendLiveUsePlan({ projectId: command.projectId, taskId: task.id, version: 1,
          ...command.liveUsePlan, actorId, reason: "task.create", createdAt: now });
        // The ownership side table (migration 118) is written with the proposal, never separately, so the two cannot disagree.
        if (command.stageId) await tx.putTaskStage?.({ projectId: command.projectId, taskId: task.id, version: 1, stageId: command.stageId, noStageReason: null,
          actorId, reason: "task.create", updatedAt: now }, 0);
        else if (noStageChosen) await tx.putTaskStage?.({ projectId: command.projectId, taskId: task.id, version: 1, stageId: null, noStageReason: command.noStageReason!,
          actorId, reason: "task.create", updatedAt: now }, 0);
        for (const linkedId of documentIds) await tx.insertLink({ projectId: command.projectId, id: this.deps.ids.next(),
          taskId: task.id, documentId: linkedId, actorId, createdAt: now });
        if (command.timing) {
          if (!tx.taskTiming) throw new DomainError("TIMING_UNAVAILABLE", "Task timing store unavailable");
          await tx.taskTiming.create(task.id, command.timing, actorId, now);
        }
        return { result: { ...base, entityId: task.id, version: 1, revisionId, ...(review?.notices.length && { notices: review.notices }) }, effects: [
          { kind: "task", entityId: task.id, version: 1 }, { kind: "document", entityId: documentId, version: 1 }] };
      }
      case "task.update": {
        const task = required(await tx.getTask(command.taskId), "Task");
        requireVersion(task.version, command.expectedVersion);
        if (command.retentions !== undefined && command.basis === undefined)
          throw new DomainError("INVALID_RETENTION", "Retentions require an explicit basis selection");
        if (command.basis !== undefined && task.state !== "todo")
          throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要换固定输入，先退回待办。");
        if (task.state === "done" || task.state === "cancelled") throw new DomainError("INVALID_STATE", "Reopen the Task before changing it");
        // Any update makes a new revision, and a handover belongs to the revision it was made for: it would be voided without a word.
        if (task.state === "in_progress" && await tx.liveUse?.handoverInForce(task.id))
          throw new DomainError("REOPEN_REQUIRED", "这件任务已经交了，改动会让“交了”作废。要改请先重开，或等真用记完。");
        await requireNoInflightRun(tx, task.id);
        requireBody(command.content);
        const documentIds = command.documentIds ?? (await tx.listLinks(task.id)).map(link => link.documentId);
        if (new Set(documentIds).size !== documentIds.length || documentIds.includes(task.contentDocumentId))
          throw new DomainError("DUPLICATE_DOCUMENT", "Linked documents must be unique and exclude the primary document");
        const linked = (await tx.listLinks(task.id)).map(link => link.documentId);
        if (linked.some(id => !documentIds.includes(id))) throw new DomainError("LINK_REMOVAL_UNSUPPORTED", "Existing document links cannot be removed by task.update");
        for (const id of documentIds) required(await tx.getDocument(id), "Linked document");
        const prior = required(await tx.getTaskRevision(task.id, task.currentRevisionId), "Task revision");
        const affectsInterface = command.affectsInterface ?? prior.visualEvidence?.affectsInterface;
        const replaceVisuals = affectsInterface !== prior.visualEvidence?.affectsInterface ||
          affectsInterface && (command.documentIds !== undefined || command.basis !== undefined);
        const visualEvidence = replaceVisuals ? await taskVisualEvidence(tx, affectsInterface, documentIds, command.basis) : prior.visualEvidence;
        if (task.state !== "todo" && JSON.stringify(visualEvidence) !== JSON.stringify(prior.visualEvidence))
          throw new DomainError("REOPEN_REQUIRED", "重新打开任务后再更换固定对照图");
        const domainId = command.domainId === undefined ? prior.domainId ?? null : command.domainId;
        if (domainId !== (prior.domainId ?? null) && task.state !== "todo")
          throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要换业务领域，先退回待办。");
        if (domainId && domainId !== (prior.domainId ?? null)) {
          const domain = required(await tx.getBusinessDomain(domainId), "Business domain");
          if (domain.state !== "active") throw new DomainError("DOMAIN_RETIRED", "Task requires an active domain");
        }
        const priorProposal = await tx.getTaskProposal(task.id);
        // What the command asks of the acceptance. Writing again the consumer or target a Flow adopted the Task from
        // (flowAdoptedFrom) asks for nothing new, so the pin stays; only a different value releases it.
        const adopted = priorProposal?.flowName ? priorProposal.flowAdoptedFrom : undefined;
        const asked = {
          consumer: adopted && command.consumer === adopted.consumer ? undefined : command.consumer,
          acceptanceTarget: adopted && command.acceptanceTarget !== undefined && command.acceptanceTarget !== "decision" &&
            (command.acceptanceTarget ?? null) === adopted.acceptanceTarget ? undefined : command.acceptanceTarget,
        };
        // A decision-only Task stays one only by not naming a target; an accepted Task cannot become decision-only.
        if (asked.acceptanceTarget === "decision" && priorProposal?.acceptanceMode)
          throw new DomainError("ACCEPTANCE_POLICY", "a Task under acceptance cannot become decision-only; create a cognition research Task for a decision");
        // The stored mode follows the target whenever the command names one, exactly as on create: human means the named human,
        // any other target or null (no named target) an Agent other than the author. Left out, it stays what it was.
        const acceptanceMode = asked.acceptanceTarget === undefined || asked.acceptanceTarget === "decision" ? priorProposal?.acceptanceMode ?? null
          : asked.acceptanceTarget === "human" ? "human_required" as const : "independent_agent" as const;
        // undefined keeps the declared target; null clears it. `decision` is never stored as a target.
        const acceptanceTarget = asked.acceptanceTarget === "decision" ? null
          : asked.acceptanceTarget !== undefined ? asked.acceptanceTarget : priorProposal?.acceptanceTarget ?? null;
        const acceptancePrecondition = command.acceptancePrecondition !== undefined ? command.acceptancePrecondition : priorProposal?.acceptancePrecondition ?? null;
        const priorBoundary = priorProposal?.completionBoundary ?? null;
        const boundary = command.completionBoundary ?? priorBoundary;
        const boundaryChanged = boundary !== priorBoundary;
        if (boundaryChanged) {
          if (!hasDecisionAuthority(principal, command.projectId, "task")) throw new DomainError("FORBIDDEN", "completion boundary changes require Task decision authority");
          if (task.state !== "todo") throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要改完成边界，先重开。");
          if (boundary === "used") liveUseStore(tx);
          if (boundary === "used" && priorProposal && !priorProposal.acceptanceMode && !priorProposal.useRequired)
            throw new DomainError("LIVE_USE_NOT_EXPECTED", "这件任务没有交付验收，不能要求真用。");
        }
        if (boundaryChanged || command.acceptancePrecondition !== undefined) checkAcceptanceSequence(boundary, acceptancePrecondition);
        // Items, once written, are the source: `acceptance` is their rendering, so an old caller that writes it back unchanged passes.
        const priorItems = priorProposal?.acceptanceItems;
        const items = command.acceptanceItems === undefined ? priorItems : command.acceptanceItems ?? undefined;
        const notPass = items ? (command.notPass === undefined ? priorProposal?.notPass : command.notPass ?? undefined) : undefined;
        if (command.notPass && !items)
          throw new DomainError("ACCEPTANCE_ITEMS_CONFLICT", "notPass（什么不算过）和 acceptanceItems 一起写。");
        // Items untouched: keep the stored wording and body, which may carry lines the service added (a daily copy's late-start rule).
        const itemsKept = !!priorItems && command.acceptanceItems === undefined && command.notPass === undefined;
        const rendered = items ? renderAcceptance(items, notPass) : undefined;
        const acceptance = itemsKept ? task.acceptance : rendered ?? command.acceptance ?? task.acceptance;
        if (items && command.acceptance !== undefined && command.acceptance !== task.acceptance && command.acceptance !== rendered)
          throw command.acceptanceItems === undefined
            ? new DomainError("ACCEPTANCE_ITEMS_OWNED", "这件任务的验收是按条目排出来的。改条目用 acceptanceItems；要退回一段文字，同时写 acceptanceItems: null。")
            : new DomainError("ACCEPTANCE_ITEMS_CONFLICT", "acceptanceItems 和 acceptance 只写一种。");
        if (!items && priorItems && command.acceptance === undefined)
          throw new DomainError("ACCEPTANCE_ITEMS_CONFLICT", "acceptanceItems: null 要同时给一段 acceptance。");
        const content = itemsKept && command.content === task.content ? task.content
          : items ? contentWithAcceptance(command.content, items, notPass)
          : priorItems ? stripAcceptanceBlock(command.content) : command.content;
        const taskSize = command.taskSize ?? priorProposal?.taskSize;
        const needs = command.needs === undefined ? priorProposal?.needs : command.needs ? orderedCapabilities(command.needs) : undefined;
        if (command.acceptancePurpose && acceptanceMode !== "human_required")
          throw new DomainError("ACCEPTANCE_POLICY", "An acceptance purpose applies only to a named human reader");
        const acceptancePurpose = command.acceptancePurpose !== undefined ? command.acceptancePurpose :
          acceptanceMode === "human_required" ? priorProposal?.acceptancePurpose ?? null : null;
        const purposeChanged = acceptancePurpose !== (priorProposal?.acceptancePurpose ?? null);
        if (purposeChanged && !hasDecisionAuthority(principal, command.projectId, "task"))
          throw new DomainError("FORBIDDEN", "Changing the acceptance purpose requires Task decision authority");
        const effectiveConsumer = asked.consumer !== undefined ? asked.consumer : priorProposal?.consumer ?? null;
        if (acceptanceTarget === "named_agent" && !effectiveConsumer)
          throw new DomainError("ACCEPTANCE_POLICY", "named_agent acceptance needs the declared consumer: the business identity that accepts directly");
        // The acceptance convention changes under the same rule as the other acceptance fields: review permission, Task still todo.
        const targetChanged = asked.acceptanceTarget !== undefined && acceptanceTarget !== (priorProposal?.acceptanceTarget ?? null);
        const conventionChanged = targetChanged ||
          command.acceptancePrecondition !== undefined && command.acceptancePrecondition !== (priorProposal?.acceptancePrecondition ?? null);
        if (conventionChanged) {
          if (!hasDecisionAuthority(principal, command.projectId, "task")) throw new DomainError("FORBIDDEN", "acceptance target and acceptance precondition changes require Task decision authority");
          if (task.state !== "todo") throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要改验收对象或验收前提，先重开。");
        }
        if (priorProposal?.acceptanceMode === "human_required" &&
          (acceptanceMode !== "human_required" || asked.consumer !== undefined && asked.consumer !== priorProposal.consumer) &&
          (principal.identityKind !== "human" || principal.actorId !== priorProposal.consumer))
          throw new DomainError("TRUSTED_HUMAN_REQUIRED", "changing human acceptance requires the current human consumer");
        if (acceptanceMode !== (priorProposal?.acceptanceMode ?? null)) {
          if (!hasDecisionAuthority(principal, command.projectId, "task")) throw new DomainError("FORBIDDEN", "acceptance mode changes require Task decision authority");
          if (task.state !== "todo") throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要改验收方式，先重开。");
        }
        if (priorProposal?.acceptanceMode && asked.consumer !== undefined && asked.consumer !== priorProposal.consumer) {
          if (!hasDecisionAuthority(principal, command.projectId, "task")) throw new DomainError("FORBIDDEN", "changing the acceptance consumer requires Task decision authority");
          if (task.state !== "todo") throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要换验收人，先重开。");
        }
        if (acceptanceMode === "human_required" && !(asked.consumer === null ? "" : asked.consumer ?? priorProposal?.consumer))
          throw new DomainError("ACCEPTANCE_POLICY", "human-required Tasks need the exact human consumer actor");
        // Looked at only when who accepts changes, so a Task written before the rule can still be edited, and one a Flow took over is left alone.
        if (written && this.deps.isHumanActor && (purposeChanged || acceptanceMode !== (priorProposal?.acceptanceMode ?? null) || targetChanged ||
            asked.consumer !== undefined && (asked.consumer ?? "") !== (priorProposal?.consumer ?? ""))) {
          const problem = await acceptanceNobodyCouldGive(command.projectId, { consumer: effectiveConsumer, mode: acceptanceMode, purpose: acceptancePurpose }, this.deps.isHumanActor);
          if (problem) throw problem;
        }
        const priorStageId = priorProposal?.stageId ?? null;
        const stageId = command.stageId === undefined ? priorStageId : command.stageId;
        const stageChanged = stageId !== priorStageId;
        if (stageChanged && task.state !== "todo")
          throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要换所属阶段，先退回待办。");
        if (command.stageId !== undefined && stageId !== null) {
          const stage = required(await tx.getStage(stageId), "Stage");
          if (stage.state !== "active") throw new DomainError("INVALID_STAGE", "Only an active stage can receive a Task");
        }
        const consumer = asked.consumer === null ? "" : asked.consumer ?? priorProposal?.consumer ?? "";
        const evidence = command.evidence ?? priorProposal?.evidence ?? "";
        const stopCondition = command.stopCondition ?? priorProposal?.stopCondition ?? "";
        if (command.stageId !== undefined && stageId !== null &&
          (!consumer.trim() || !evidence.trim() || !stopCondition.trim()))
          throw new DomainError("INCOMPLETE_PROPOSAL", "Stage task needs consumer, evidence and stop condition");
        const keepsPin = !!priorProposal?.flowName && consumer === priorProposal.consumer && acceptanceTarget === priorProposal.acceptanceTarget &&
          acceptanceMode === priorProposal.acceptanceMode;
        const method = command.method === undefined ? prior.method ?? null : await this.checkedMethod(tx, command.projectId, command.method);
        const methodChanged = method !== (prior.method ?? null), interfaceChanged = (affectsInterface === true) !== (prior.visualEvidence?.affectsInterface === true);
        const decisionOnly = !!priorProposal && !acceptanceMode && !priorProposal.useRequired;
        // The page is read only when the pieces are worked out again: renaming a Task never depends on it.
        const parts = agreedParts({ written: command.parts, prior: priorProposal?.parts, methodChanged, interface: affectsInterface === true, interfaceChanged,
          page: keepsPin || decisionOnly || !methodChanged && !interfaceChanged && !command.parts ? null : await this.methodParts(tx, command.projectId, method) });
        const partsChanged = !sameParts(parts, priorProposal?.parts);
        if (partsChanged) {
          // Going on with fewer pieces changes what was agreed; one more is only one more to bring.
          if (task.state !== "todo" && wantedParts(priorProposal?.parts).some(part => !wantedParts(parts).some(next => next.kind === part.kind && next.name === part.name)))
            throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要从 parts 里拿掉一样，先退回待办。");
          if (await unsettledSubmission(tx, task))
            throw new DomainError("TASK_BUSY", "这一轮的结果已经签了字，还没记成交付。等这次交付记完再改 parts；一直记不成，先退回待办再改。");
          const handoff = parts && await tx.team?.handoff(task.id);
          if (handoff && (["assigned", "accepted"].includes(handoff.state) || await tx.team!.isPendingReview(task.id, handoff.version)))
            throw new DomainError("TASK_PARTS_UNSUPPORTED", "这件任务交给了个人，组长批的时候系统只交一份文档，带不了 parts。先收回来（交了的先看完），再加。");
        }
        if (partsChanged || boundaryChanged || interfaceChanged) {
          const problem = taskPartsProblem(parts, { boundary, affectsInterface, flowName: keepsPin ? priorProposal!.flowName : null, decisionOnly });
          if (problem) throw problem;
        }
        const contentChanged = task.content !== content;
        const kind = command.kind === undefined ? task.kind : command.kind;
        // Checked when a revision makes the Task an interface Task or changes its method or its pieces: an interface Task made before the rule keeps
        // working (titles, acceptance, owner handoffs, the workbench forms that never send a method) until someone sets either.
        if (this.deps.requireInterfaceMethod && (methodChanged || partsChanged || affectsInterface === true && prior.visualEvidence?.affectsInterface !== true)) {
          const problem = interfaceMethodProblem(affectsInterface, method, false, parts, keepsPin ? priorProposal!.flowName : null); if (problem) throw problem;
        }
        // The method is part of the Task's input signature, so like any method change adding it needs the Task back in todo: a Run
        // already made under the old input could no longer be delivered.
        if (methodChanged && task.state !== "todo")
          throw new DomainError("REOPEN_REQUIRED", method === INTERFACE_TASK_METHOD && affectsInterface === true
            ? `任务已开工，补方法要先退回待办：先 task.reopen，再用 task.update 写 method: ${INTERFACE_TASK_METHOD}。方法属于任务输入，开工后换了它，这一轮的 Run 就交不上。`
            : "任务已经开工：要换方法，先退回待办。");
        if (task.state === "in_progress" && (contentChanged || task.acceptance !== acceptance ||
          task.owner !== command.owner || task.kind !== kind || linked.length !== documentIds.length ||
          asked.consumer !== undefined && asked.consumer !== priorProposal?.consumer ||
          acceptanceMode !== (priorProposal?.acceptanceMode ?? null) ||
          conventionChanged || purposeChanged ||
          command.evidence !== undefined && command.evidence !== priorProposal?.evidence ||
          command.stopCondition !== undefined && command.stopCondition !== priorProposal?.stopCondition))
          throw new DomainError("REOPEN_REQUIRED", "任务已经开工：要改要做的事（正文、验收、负责人、关联文档这些），先重开或退回待办。");
        const revisionId = this.deps.ids.next();
        let contentRevisionId = task.contentRevisionId;
        let contentDocumentVersion: number | null = null;
        if (contentChanged) {
          const doc = required(await tx.getDocument(task.contentDocumentId), "Primary task document");
          if (doc.kind !== "task" || doc.currentRevisionId !== task.contentRevisionId)
            throw new DomainError("CONTENT_BASELINE_CHANGED", "Primary document changed outside the Task revision");
          contentRevisionId = this.deps.ids.next();
          const nextContent: DocumentRevision = { projectId: task.projectId, documentId: doc.id, id: contentRevisionId,
            body: content, format: "markdown", mediaType: "text/markdown", originalName: `${doc.id}.md`,
            payloadRef: null, entrypoint: null, assetsManifest: [], contentHash: this.deps.hasher.hash(content),
            author: actorId, createdAt: now, previousRevisionId: doc.currentRevisionId, reason: command.reason };
          await tx.insertDocumentRevision(nextContent);
          contentDocumentVersion = doc.version + 1;
          await tx.updateDocument({ ...doc, version: contentDocumentVersion, currentRevisionId: contentRevisionId,
            status: doc.adoptedRevisionId ? "published" : "draft", title: command.title }, doc.version);
        }
        const selectedExtras = command.basis;
        const selectedRetentions = command.retentions?.map(item => ({ ...item, actorId, createdAt: now })) ?? [];
        if (selectedExtras !== undefined) {
          const main = required(await tx.getDocument(task.contentDocumentId), "Primary task document");
          if (main.kind !== "task" || main.currentRevisionId !== contentRevisionId || main.status === "archived")
            throw new DomainError("CONTENT_BASELINE_CHANGED", "Primary content does not match Task revision");
          required(await tx.getDocumentRevision(main.id, contentRevisionId), "Primary content revision");
          await validateSelectedExternalBasis(tx, task.projectId, task.id, prior.id, main.id,
            new Set(documentIds), selectedExtras, selectedRetentions);
          await validateReselectedOriginals(tx, task.projectId, selectedExtras, value => this.deps.hasher.hash(value));
          if ((await tx.listImpacts(task.id)).some(item => item.state === "pending"))
            throw new DomainError("PENDING_BASIS_REVIEW", "Resolve source changes before selecting fixed inputs");
        }
        const basisSetId = (prior.basisSetId || selectedExtras !== undefined) ? this.deps.ids.next() : null;
        const revision: TaskRevision = { ...prior, id: revisionId, version: task.version + 1, state: task.state, title: command.title,
          content, contentRevisionId, kind, domainId, method, ...(visualEvidence && { visualEvidence }), acceptance, owner: command.owner,
          basisSetId, actorId, reason: command.reason, createdAt: now };
        await tx.insertTaskRevision(revision);
        if (basisSetId) {
          const basis = prior.basisSetId ? required(await tx.getBasisSet(task.id, prior.id, prior.basisSetId), "Basis set") : null;
          const retentions = selectedExtras === undefined && basis ? await currentRetentions(tx, basis) ?? [] : selectedRetentions;
          const extras = selectedExtras ?? basis?.members.filter(member => member.documentId !== task.contentDocumentId) ?? [];
          await tx.insertSealedBasisSet({ projectId: task.projectId, taskId: task.id, sealed: true,
            id: basisSetId, taskRevisionId: revisionId,
            members: [{ documentId: task.contentDocumentId, revisionId: contentRevisionId }, ...extras],
            ...(retentions.length ? { retentions } : {}) });
        }
        await tx.updateTask({ ...task, version: revision.version, currentRevisionId: revisionId,
          title: revision.title, content: revision.content, contentRevisionId, kind, domainId, acceptance: revision.acceptance,
          owner: revision.owner }, task.version);
        const review = keepsPin ? await flowReviewConditions(tx, { flowName: priorProposal!.flowName!, flowVersion: priorProposal!.flowVersion! }, acceptance) : null;
        if (priorProposal || stageChanged || asked.consumer || command.evidence || command.stopCondition || asked.acceptanceTarget !== undefined || command.acceptancePrecondition !== undefined ||
            items || boundaryChanged || taskSize || needs || parts) {
          await tx.insertTaskProposal({ projectId: task.projectId, taskId: task.id, taskRevisionId: revisionId,
            stageId, consumer,
            useRequired: acceptanceMode ? true : priorProposal?.useRequired ?? false,
            acceptanceMode,
            acceptanceTarget, acceptancePurpose, acceptancePrecondition, completionBoundary: boundary,
            ...(items && { acceptanceItems: items }), ...(notPass && { notPass }), ...(taskSize && { taskSize }), ...(needs && { needs }), ...(parts && { parts }),
            // The pin stays while the Task keeps the acceptance the Flow gave it; naming another consumer or target drops it.
            ...(keepsPin && priorProposal?.flowName ? { flowName: priorProposal.flowName, flowVersion: priorProposal.flowVersion!,
                ...(priorProposal.flowAdoptedFrom && { flowAdoptedFrom: priorProposal.flowAdoptedFrom }),
                ...(review?.numbers.length && { flowReviewConditions: review.numbers }) }
              // Dropping the pin is visible on the revision that did it.
              : priorProposal?.flowName ? { flowReleasedFrom: { flowName: priorProposal.flowName, flowVersion: priorProposal.flowVersion! } } : {}),
            evidence, stopCondition, createdAt: now });
        }
        if (stageChanged && tx.getTaskStage) {
          const owned = await tx.getTaskStage(task.id);
          if (stageId !== null) await tx.putTaskStage?.({ projectId: task.projectId, taskId: task.id, version: (owned?.version ?? 0) + 1, stageId, noStageReason: null,
            actorId, reason: command.reason, updatedAt: now }, owned?.version ?? 0);
          else if (owned && owned.stageId !== null) await tx.clearTaskStage?.(task.id, owned.version, actorId, command.reason, now);
        }
        for (const id of documentIds.filter(id => !linked.includes(id))) await tx.insertLink({ projectId: task.projectId,
          id: this.deps.ids.next(), taskId: task.id, documentId: id, actorId, createdAt: now });
        if (command.repeatScope === "this_and_future") {
          if (task.state !== "todo") throw new DomainError("REOPEN_REQUIRED", "任务已经开工，先退回待办。");
          if (command.expectedTimingVersion === undefined)
            throw new DomainError("TIMING_VERSION_REQUIRED", "Read the current timing version before editing future Tasks");
          if (!tx.taskTiming?.updateFuture) throw new DomainError("TIMING_UNAVAILABLE", "Future Task template unavailable");
          const timing = await tx.taskTiming.get(task.id);
          if (!timing || !await this.deps.taskTimingAuthority?.(command.projectId, actorId, command.owner,
            taskTimingScopeId(timing.rootTaskId)))
            throw new DomainError("TIMING_AUTHORITY_REQUIRED", "No current scheduling grant covers this Task Role and actor");
          await tx.taskTiming.updateFuture(task.id, { title: command.title, content, acceptance }, command.expectedTimingVersion, actorId, now);
        }
        // Said once, when the conditions change: an update that leaves them alone repeats nothing.
        const told = review?.numbers.join() !== (priorProposal?.flowReviewConditions ?? []).join() ? review?.notices ?? [] : [];
        return { result: { ...base, entityId: task.id, version: revision.version, revisionId, ...(told.length && { notices: told }) },
          effects: [{ kind: "task", entityId: task.id, version: revision.version },
            ...(contentDocumentVersion === null ? [] : [{ kind: "document", entityId: task.contentDocumentId, version: contentDocumentVersion }])] };
      }
      case "task.start": {
        const task = required(await tx.getTask(command.taskId), "Task");
        requireVersion(task.version, command.expectedVersion);
        if (task.state !== "todo") throw new DomainError("INVALID_STATE", "Only a todo Task may start");
        await requireTaskTimingReady(tx, task.id, now);
        await requireNoInflightRun(tx, task.id);
        await assertAcceptanceComplete(tx, task.id);
        assertCapable(tx);
        await assertImprovementAgreed(tx, task, command.operationId);
        const proposal = await tx.getTaskProposal(task.id);
        if (proposal?.stageId && (await tx.getStage(proposal.stageId))?.state !== "active")
          throw new DomainError("INVALID_STAGE", "Task stage is no longer active");
        const main = required(await tx.getDocument(task.contentDocumentId), "Primary task document");
        if (main.kind !== "task" || main.currentRevisionId !== task.contentRevisionId || main.status === "archived")
          throw new DomainError("CONTENT_BASELINE_CHANGED", "Primary content does not match Task revision");
        required(await tx.getDocumentRevision(main.id, task.contentRevisionId), "Primary content revision");
        const linked = new Set((await tx.listLinks(task.id)).map(link => link.documentId));
        const prior = required(await tx.getTaskRevision(task.id, task.currentRevisionId), "Task revision");
        const inherited = prior.basisSetId ? required(await tx.getBasisSet(task.id, prior.id, prior.basisSetId), "Basis set") : null;
        const extras = command.basis ?? inherited?.members.filter(item => item.documentId !== main.id) ?? [];
        const retentions = command.retentions
          ? command.retentions.map(item => ({ ...item, actorId, createdAt: now }))
          : command.basis === undefined ? inherited?.retentions?.map(item => ({ ...item })) ?? [] : [];
        await validateSelectedExternalBasis(tx, task.projectId, task.id, prior.id, main.id, linked, extras, retentions);
        if ((await tx.listImpacts(task.id)).some(item => item.state === "pending"))
          throw new DomainError("PENDING_BASIS_REVIEW", "Resolve source changes before starting work");
        let documentVersion = main.version;
        if (main.adoptedRevisionId !== task.contentRevisionId || main.status !== "published") {
          const decisionId = this.deps.ids.next();
          await tx.insertDocumentDecision({ projectId: task.projectId, id: decisionId, documentId: main.id,
            revisionId: task.contentRevisionId, actorId, reason: command.reason, createdAt: now });
          documentVersion++;
          await tx.updateDocument({ ...main, status: "published", adoptedRevisionId: task.contentRevisionId,
            version: documentVersion }, main.version);
        }
        const revisionId = this.deps.ids.next();
        const basisSetId = this.deps.ids.next();
        const revision: TaskRevision = { ...prior, ...(command.basis && await reselectVisualRevisions(tx, prior, extras)), id: revisionId, version: task.version + 1, state: "in_progress",
          basisSetId, actorId, reason: command.reason, createdAt: now };
        const basis: BasisSet = { projectId: task.projectId, taskId: task.id, taskRevisionId: revisionId,
          id: basisSetId, sealed: true,
          members: [{ documentId: main.id, revisionId: task.contentRevisionId }, ...extras],
          ...(retentions.length ? { retentions } : {}) };
        await tx.insertTaskRevision(revision);
        await tx.insertSealedBasisSet(basis);
        await tx.updateTask({ ...task, version: revision.version, currentRevisionId: revisionId,
          state: "in_progress" }, task.version);
        return { result: { ...base, entityId: task.id, version: revision.version, revisionId }, effects: [
          { kind: "task", entityId: task.id, version: revision.version },
          { kind: "document", entityId: main.id, version: documentVersion }] };
      }
      case "task.acceptancePrecondition.mark": {
        const { task, delivery } = await this.preconditionTarget(tx, command.taskId, command.deliveryId);
        const proposal = await tx.getTaskProposal(task.id);
        if (!proposal?.acceptancePrecondition || proposal.acceptancePrecondition === "none")
          throw new DomainError("NO_PRECONDITION", "The Task declares no acceptance precondition to mark");
        const latest = await tx.latestPreconditionMark(delivery.id);
        if (latest && !latest.voided)
          throw new DomainError("ALREADY_MARKED", "This delivery's precondition is already marked. If that mark is wrong, withdraw it with task.acceptancePrecondition.void (its evidence stays readable) and mark again.");
        // The least the service can check from what it has: a release before the Delivery was recorded cannot contain it, and one that has not happened yet is not a release.
        const satisfied = Date.parse(command.satisfiedAt), recorded = Date.parse(delivery.createdAt);
        if (satisfied < recorded)
          throw new DomainError("PRECONDITION_BEFORE_DELIVERY", `The ${command.satisfiedAt} release is earlier than this Delivery was recorded (${delivery.createdAt}), so it cannot contain it. Mark it with a release, refresh, migration or restart that happened at or after ${delivery.createdAt}; if none has yet, wait for one.`);
        if (satisfied > Date.parse(now) + 60_000)
          throw new DomainError("PRECONDITION_IN_FUTURE", `The ${command.satisfiedAt} time is in the future (now ${now}); mark the precondition once it has happened.`);
        await tx.insertPreconditionMark({ projectId: command.projectId, markId: this.deps.ids.next(), taskId: task.id,
          deliveryId: delivery.id, actorId, evidence: command.evidence, satisfiedAt: new Date(satisfied).toISOString(), generation: (latest?.generation ?? 0) + 1, createdAt: now });
        return { result: { ...base, entityId: task.id, version: task.version }, effects: [{ kind: "task", entityId: task.id, version: task.version }] };
      }
      case "task.acceptancePrecondition.void": {
        const { task, delivery } = await this.preconditionTarget(tx, command.taskId, command.deliveryId);
        const latest = await tx.latestPreconditionMark(delivery.id);
        if (!latest) throw new DomainError("NOT_MARKED", "This delivery has no precondition mark to withdraw");
        if (latest.voided) throw new DomainError("ALREADY_VOIDED", "The current mark of this delivery is already withdrawn; mark it again with task.acceptancePrecondition.mark");
        await tx.insertPreconditionVoid({ projectId: command.projectId, markId: latest.markId, taskId: task.id, deliveryId: delivery.id, actorId, reason: command.reason, createdAt: now });
        return { result: { ...base, entityId: task.id, version: task.version }, effects: [{ kind: "task", entityId: task.id, version: task.version }] };
      }
      case "task.stage.set": {
        // Ownership lives in the side table: no Task revision, no Task version check, so delivery, acceptance, closing and dispatch read the same before and after.
        const task = required(await tx.getTask(command.taskId), "Task");
        if (task.state === "done" || task.state === "cancelled") throw new DomainError("INVALID_STATE", "A closed Task keeps the ownership it had; closed Tasks are not re-assigned");
        const stageId = command.stageId ?? null;
        if (stageId !== null && command.noStageReason !== undefined) throw new DomainError("STAGE_CHOICE_INVALID", "Give a stage, or stageId: null with noStageReason. " + STAGE_SET_MESSAGE);
        if (stageId === null && !command.noStageReason) throw new DomainError("STAGE_CHOICE_INVALID", "stageId: null (not part of any stage) needs noStageReason. " + STAGE_SET_MESSAGE);
        if (stageId !== null) {
          const stage = required(await tx.getStage(stageId), "Stage");
          if (stage.state !== "active") throw new DomainError("INVALID_STAGE", "A Task can only be assigned to an active stage");
        }
        if (!tx.getTaskStage || !tx.putTaskStage) throw new DomainError("TASK_STAGE_UNAVAILABLE", "Task stage store unavailable");
        const owned = await tx.getTaskStage(task.id);
        await tx.putTaskStage({ projectId: command.projectId, taskId: task.id, version: (owned?.version ?? 0) + 1, stageId, noStageReason: stageId === null ? command.noStageReason! : null,
          actorId, reason: command.reason, updatedAt: now }, owned?.version ?? 0);
        return { result: { ...base, entityId: task.id, version: task.version }, effects: [{ kind: "task", entityId: task.id, version: task.version }] };
      }
      case "task.reviewBasis": {
        const task = required(await tx.getTask(command.taskId), "Task");
        requireVersion(task.version, command.expectedVersion);
        if (task.state !== "in_progress") throw new DomainError("INVALID_STATE", "Only in-progress tasks can review changed basis");
        await requireNoInflightRun(tx, task.id);
        const impact = required(await tx.getImpact(command.impactId), "Impact");
        if (impact.taskId !== task.id || impact.state !== "pending" || impact.taskRevisionId !== task.currentRevisionId) {
          throw new DomainError("STALE_IMPACT", "Impact does not belong to the current task revision");
        }
        const document = required(await tx.getDocument(impact.documentId), "Impact document");
        if (document.adoptedRevisionId !== impact.toRevisionId) throw new DomainError("STALE_IMPACT", "Target document revision is no longer adopted");
        if (command.acceptance !== undefined && command.acceptance !== task.acceptance &&
            (await tx.getTaskProposal(task.id))?.acceptanceItems)
          throw new DomainError("ACCEPTANCE_ITEMS_OWNED", "这件任务的验收是按条目排出来的，改验收用 task.update 的 acceptanceItems。");
        const previousRevision = required(await tx.getTaskRevision(task.id, task.currentRevisionId), "Task revision");
        const previousBasis = required(await tx.getBasisSet(task.id, previousRevision.id, required(previousRevision.basisSetId, "Basis set ID")), "Basis set");
        const member = previousBasis.members.find((item) => item.documentId === impact.documentId);
        if (!member || member.revisionId !== impact.fromRevisionId) throw new DomainError("STALE_IMPACT", "Current task basis has changed");
        const nextMembers = previousBasis.members.map((item) => item.documentId === impact.documentId && command.decision === "adopt"
          ? { documentId: item.documentId, revisionId: impact.toRevisionId } : { ...item });
        const revisionId = this.deps.ids.next();
        const basisId = this.deps.ids.next();
        const decisionId = this.deps.ids.next();
        const revision: TaskRevision = {
          ...previousRevision, ...(command.decision === "adopt" && await reselectVisualRevisions(tx, previousRevision, nextMembers)),
          id: revisionId, version: task.version + 1, state: task.state, basisSetId: basisId,
          acceptance: command.acceptance ?? task.acceptance, actorId, reason: command.reason, createdAt: now,
        };
        const retentions = await currentRetentions(tx, previousBasis, nextMembers);
        const basis: BasisSet = { projectId: command.projectId, taskId: task.id, taskRevisionId: revisionId, id: basisId,
          members: nextMembers, sealed: true, ...(retentions ? { retentions } : {}) };
        const decision: BasisDecision = {
          projectId: command.projectId, id: decisionId, impactId: impact.id, taskId: task.id,
          previousTaskRevisionId: previousRevision.id, nextTaskRevisionId: revisionId,
          decision: command.decision, reason: command.reason, actorId, createdAt: now,
        };
        const pending = (await tx.listImpacts(task.id)).filter((item) => item.state === "pending" && item.id !== impact.id);
        await tx.insertTaskRevision(revision);
        await tx.insertSealedBasisSet(basis);
        await tx.updateTask({ ...task, version: revision.version, currentRevisionId: revisionId, acceptance: revision.acceptance }, task.version);
        await tx.insertBasisDecision(decision);
        await tx.resolveImpact(impact.id, decisionId);
        const impactIds: string[] = [];
        const effects: Effect[] = [{ kind: "task", entityId: task.id, version: revision.version }, { kind: "impact", entityId: impact.id, version: 2 }];
        for (const other of pending) {
          await tx.supersedeImpacts(task.id, other.documentId);
          effects.push({ kind: "impact.superseded", entityId: other.id, version: 2 });
          const nextMember = nextMembers.find((item) => item.documentId === other.documentId);
          const currentDocument = required(await tx.getDocument(other.documentId), "Impact document");
          if (!nextMember || nextMember.revisionId === currentDocument.adoptedRevisionId || currentDocument.adoptedRevisionId !== other.toRevisionId) continue;
          const rebuilt: Impact = {
            ...other, id: this.deps.ids.next(), taskRevisionId: revisionId,
            fromRevisionId: nextMember.revisionId, state: "pending", decisionId: null, createdAt: now,
          };
          await tx.insertImpact(rebuilt);
          impactIds.push(rebuilt.id);
          effects.push({ kind: "impact", entityId: rebuilt.id, version: 1 });
        }
        return { result: { ...base, entityId: task.id, version: revision.version, revisionId, decisionId, impactIds }, effects };
      }
      case "role.propose":
      case "role.revise":
      case "role.decide":
      case "role.review":
      case "role.handoff":
      case "role.ackHandoff":
      case "role.bindSession":
      case "role.classify":
      case "role.retire": {
          try {
            const result = await applyRole(tx, principal, command, { nowUtc: now, nextId: () => this.deps.ids.next() });
            return { result: { ...base, ...result }, effects: [{ kind: "role", entityId: result.entityId, version: result.version }] };
          } catch (error) {
            if (error instanceof RoleRuleError) throw new DomainError(error.code, error.message, error.currentVersion);
            throw error;
          }
      }
      case "role.bootstrap": {
          if ((await tx.listRoles(1)).items.length)
            throw new DomainError("ROLE_BOOTSTRAP_NOT_EMPTY", "first Role bootstrap is available only while the project has no Role");
          const origin = await tx.getOperation(command.projectCreateOperationId);
          if (!origin || origin.commandType !== "project.create" || origin.result.status !== "applied" ||
            origin.result.entityId !== command.projectId)
            throw new DomainError("ROLE_BOOTSTRAP_ORIGIN_INVALID", "role bootstrap requires the applied project.create operation for this project");
          try {
            const result = await applyRoleBootstrap(tx, principal, command, { nowUtc: now, nextId: () => this.deps.ids.next() });
            return { result: { ...base, ...result }, effects: [{ kind: "role", entityId: result.entityId, version: result.version }] };
          } catch (error) {
            if (error instanceof RoleRuleError) throw new DomainError(error.code, error.message, error.currentVersion);
            throw error;
          }
      }
      case "role.runtime.set": {
          try {
            const result = await applyRoleRuntime(tx, principal, command, { nowUtc: now, availableProviders: this.runtimeProviders() });
            return { result: { ...base, ...result }, effects: [{ kind: "role.runtime", entityId: result.entityId, version: result.version }] };
          } catch (error) {
            if (error instanceof RoleRuleError) throw new DomainError(error.code, error.message, error.currentVersion);
            throw error;
          }
      }
      case "domain.create":
      case "domain.update":
      case "host.register":
      case "host.verify":
      case "host.revoke": {
          const applied = await applyResident(tx, principal, command,
            now, () => this.deps.ids.next());
          return { result: { ...base, entityId: applied.entityId, version: applied.version,
            ...(applied.revisionId ? { revisionId: applied.revisionId } : {}) },
            effects: [{ kind: applied.kind, entityId: applied.entityId, version: applied.version }] };
      }
      default:
        if (command.type.startsWith("queue.")) {
          if (!tx.queue) throw new DomainError("QUEUE_UNAVAILABLE", "queue persistence is not configured");
          const queueCommand = command as import("@evoloop/contracts/queues").QueueCommand;
          try {
            const applied = await applyQueue(tx.queue,tx,principal,queueCommand,{nowUtc:now,nextId:()=>this.deps.ids.next(),...(tx.recovery?{recovery:tx.recovery}:{})});
            const effects:Effect[]=[{kind:"queue",entityId:applied.queueId,version:applied.version}];
            if(applied.runId && applied.claimId && (command.type==="queue.claim"||command.type==="queue.continue"||command.type==="queue.retryFailed")) {
              if(command.runOperationId!==command.operationId) throw new DomainError("RUN_OPERATION_MISMATCH", "queue and Run reservation must use the same operation ID");
              const entry=(await tx.queue.getResidentQueue(command.queueId))!.entries.find(x=>x.id===command.entryId)!;
              const task=required(await tx.getTask(entry.taskId),"Task");
              await requireTaskTimingReady(tx, task.id, now);
              await assertAcceptanceComplete(tx, task.id);
              assertCapable(tx);
              const taskRevision=required(await tx.getTaskRevision(task.id,task.currentRevisionId),"Task revision");
              if(!taskRevision.basisSetId)throw new DomainError("BASIS_UNAVAILABLE","Queue handoff requires a fixed Task basis");
              const session=required(await tx.getRuntimeSession(entry.sessionId),"Session");
              const recipient=await this.deps.collaborationAuthority?.actorForRole(command.projectId,entry.roleId);
              if(!recipient)throw new DomainError("RECIPIENT_HELD","No current business actor is bound to this Role");
              const discussionId=fixedUuid(this.deps.hasher.hash(`queue-channel:${command.projectId}:${command.runId}`));
              const documentId=fixedUuid(this.deps.hasher.hash(`queue-channel-document:${command.projectId}:${command.runId}`));
              const answers: QueueHandoff["answers"] = [];
              let previousRun: {id:string; taskRevisionId:string; inputHash:string} | null = null;
              let legacySource: QueueHandoff["legacySource"] = null;
              const inheritSource = async (source: RuntimeRunRecord) => {
                if(source.projectId!==command.projectId||source.taskId!==task.id||source.sessionId!==entry.sessionId||
                  this.deps.hasher.hash(source.input)!==source.inputHash)
                  throw new DomainError("CONTINUATION_SOURCE_MISMATCH","previous Run does not match the fixed Task or input hash");
                previousRun={id:source.id,taskRevisionId:source.taskRevisionId,inputHash:source.inputHash};
                const prior=parseQueueHandoff(source.input);
                if(prior){
                  if(prior.taskId!==source.taskId||prior.taskRevisionId!==source.taskRevisionId||prior.basisSetId!==source.basisSetId)
                    throw new DomainError("CONTINUATION_SOURCE_MISMATCH","previous handoff does not match its Run");
                  const sourceInput=canonicalTaskInputJson(await taskInputSignature(tx,task,source.taskRevisionId));
                  const currentInput=canonicalTaskInputJson(await taskInputSignature(tx,task));
                  // A changed Task may supersede an answer without changing its historical Document.
                  if(sourceInput===currentInput) answers.push(...prior.answers);
                  legacySource=prior.legacySource??null;
                }else legacySource=previousRun;
              };
              if(command.type==="queue.continue"){
                const attempts=await tx.queue.listResidentQueueAttempts(command.claimId);
                const prior=attempts.at(-2);
                if(!prior)throw new DomainError("CONTINUATION_SOURCE_MISSING","previous Run intent is required");
                const sourceChannelId=fixedUuid(this.deps.hasher.hash(`queue-channel:${command.projectId}:${prior.runId}`));
                const channel=required(await tx.getDiscussion(sourceChannelId),"Previous Task channel");
                if(channel.projectId!==command.projectId||channel.collaboration?.runId!==prior.runId||
                  channel.collaboration.sessionId!==entry.sessionId||channel.task?.id!==task.id)
                  throw new DomainError("CONTINUATION_SOURCE_MISMATCH","question and answer must belong to the previous Task Run");
                const messages=command.answeredQuestions.length?await tx.listDiscussionEvents(sourceChannelId):[];
                await inheritSource(required(await tx.getRuntimeRun(prior.runId),"Previous Run"));
                for(const pair of command.answeredQuestions){
                  const question=messages.find(x=>x.id===pair.questionEventId);
                  const answer=messages.find(x=>x.id===pair.answerEventId);
                  if(question?.collaborationPayload?.type!=="message"||question.collaborationPayload.kind!=="question"||
                    answer?.collaborationPayload?.type!=="message"||answer.collaborationPayload.kind!=="answer"||
                    answer.collaborationPayload.replyToEventId!==question.id)
                    throw new DomainError("CONTINUATION_ANSWER_MISMATCH","continuation must cite an actual answered question");
                  const answerRef=answer.collaborationPayload.body;
                  const answerDocument=required(await tx.getDocument(answerRef.documentId),"Answer Document");
                  const answerRevision=required(await tx.getDocumentRevision(answerRef.documentId,answerRef.revisionId),"Answer revision");
                  if(answerDocument.projectId!==command.projectId||answerRevision.projectId!==command.projectId||
                    answerRevision.documentId!==answerDocument.id||answerRevision.body===null||
                    answerRevision.format!=="markdown"||this.deps.hasher.hash(answerRevision.body)!==answerRevision.contentHash)
                    throw new DomainError("CONTINUATION_ANSWER_INVALID","fixed answer Document revision is invalid");
                  answers.push({discussionId:sourceChannelId,questionEventId:question.id,messageEventId:answer.id,documentId:answerRevision.documentId,
                    revisionId:answerRevision.id,contentHash:answerRevision.contentHash});
                }
              }
              let input="";
              if(command.type==='queue.retryFailed'){
                const source=required(await tx.getRuntimeRun(command.sourceRunId),'Retry source Run');
                await inheritSource(source);
              }
              if(answers.length>100)throw new DomainError("CONTINUATION_ANSWER_LIMIT","too many fixed answers in this Run chain");
              input=JSON.stringify({protocol:"evoloop-run-v2",taskId:entry.taskId,taskRevisionId:taskRevision.id,
                basisSetId:taskRevision.basisSetId,kind:command.type,reason:command.type==="queue.claim"?null:command.reason,
                previousRun,legacySource,answers,channel:{discussionId,recipientActorId:recipient,issuerActorId:principal.actorId}});
              const reserved=await reserveRuntime({tx,principal:{...principal,actorId:session.actorId},now,nextId:()=>this.deps.ids.next(),hash:value=>this.deps.hasher.hash(value),
                command:{type:"runtime.run.reserve",projectId:command.projectId,operationId:command.operationId,
                  runId:command.runId,taskId:entry.taskId,sessionId:entry.sessionId,expectedVersion:task.version,input},
                queueClaim:{claimId:applied.claimId,runId:command.runId,operationId:command.operationId,taskId:entry.taskId,sessionId:entry.sessionId,
                  actorId:principal.actorId}});
              effects.push(...reserved.effects);
              const opened=await applyTaskCollaboration({tx,principal,now,nextId:()=>this.deps.ids.next(),hasher:this.deps.hasher,
                queueClaimChannel:true,
                command:{type:"discussion.openTask",projectId:command.projectId,operationId:command.operationId,
                  discussionId,documentId,title:`Task ${task.title}`,task:{id:task.id,revisionId:reserved.result.revisionId!},
                  runId:command.runId,sessionId:entry.sessionId,recipientActorId:recipient},
                isAuthorizedRoleActor:this.deps.collaborationAuthority?.isAuthorizedRoleActor??(async()=>false),
                isProjectActor:this.deps.collaborationAuthority?.isProjectActor??(async()=>false),
                hasEngineeringActionGrant:this.deps.collaborationAuthority?.hasEngineeringActionGrant??(async()=>false)});
              effects.push(...opened.effects);
            }
            return {result:{...base,entityId:applied.queueId,version:applied.version,
              queue:{claimId:applied.claimId,runId:applied.runId,held:applied.held}},effects};
          } catch(error) {
            if(error instanceof DomainError) throw error;
            if(error instanceof Error && "code" in error && typeof error.code==="string" && /^[A-Z_]+$/.test(error.code))
              throw new DomainError(error.code,error.message);
            if(error instanceof Error && /^[A-Z_]+$/.test(error.message)) throw new DomainError(error.message,error.message);
            throw error;
          }
        }
        if (command.type === "discussion.openTask" || command.type === "discussion.message.post" ||
          command.type === "discussion.receipt.record" || command.type === "discussion.action.request" ||
          command.type === "discussion.action.decide" || command.type === "discussion.action.execute") {
          const authority=this.deps.collaborationAuthority;
          return applyTaskCollaboration({tx,command:command as import("@evoloop/contracts/discussions").TaskCollaborationCommand,principal,now,nextId:()=>this.deps.ids.next(),hasher:this.deps.hasher,
            isAuthorizedRoleActor:authority?.isAuthorizedRoleActor??(async()=>false),
            isProjectActor:authority?.isProjectActor??(async()=>false),
            hasEngineeringActionGrant:async (actor,action,actualProjectId)=>actualProjectId===command.projectId&&
              !!await authority?.hasEngineeringActionGrant(actor,action,command.projectId)});
        }
        if (command.type === "evaluation.create" || command.type === "evaluation.revise" ||
          command.type === "evaluation.assessment.record" || command.type === "evaluation.conclusion.record")
          return applyEvaluation({ tx, command, principal, now });
        if (command.type === "discussion.prepare" || command.type === "discussion.handoff.record" || command.type === "discussion.decision.record" || command.type === "discussion.action.link") {
          return applyDiscussion({ tx, command, principal, now, nextId: () => this.deps.ids.next(), hasher: this.deps.hasher });
        }
        if (command.type === "schedule.create" || command.type === "schedule.revise") {
          return applySchedule(tx, principal, command as ScheduleCommand, now, this.deps.isHumanActor);
        }
        if (command.type === "runtime.session.reserve" || command.type === "runtime.session.close" || command.type === "runtime.run.reserve" || command.type === "runtime.handoff.record" || (command.type === "runtime.run.interrupt" || command.type === "runtime.run.stop" || command.type === "runtime.run.abandonReadOnly")) {
          if (command.type === "runtime.run.reserve") await requireTaskTimingReady(tx, command.taskId, now);
          return reserveRuntime({ tx, command, principal, now, bypassedStaffingChecks, nextId: () => this.deps.ids.next(), hash: value => this.deps.hasher.hash(value),
            ...(this.deps.runtimeProvider ? { runtimeProvider: this.deps.runtimeProvider } : {}), runtimeProviders: this.runtimeProviders() });
        }
        return applyWorkflow({ tx, subjectsFor, projectOwner, methodResultReview, command:command as Parameters<typeof applyWorkflow>[0]["command"], principal, now, nextId: () => this.deps.ids.next(), ...(this.deps.mergeFacts ? { mergeFacts: this.deps.mergeFacts } : {}) }).then(outcome => ({ ...outcome, effects: outcome.effects.map(effect => ({ ...effect, kind: effect.kind === "workflow" ? command.type : effect.kind })) }));
    }
  }

  /** A named method must be a method skill the service can read; `new` and null need no skill. */
  private async checkedMethod(reader: Reader, projectId: string, method: string | null): Promise<string | null> {
    if (method && method !== NEW_TASK_METHOD && this.deps.taskMethods && !await this.deps.taskMethods.describe(method, projectId, reader)) {
      const why = await this.deps.taskMethods.unreadable?.(method, projectId, reader);
      if (why) throw new DomainError("TASK_METHOD_UNKNOWN", `方法 ${method} 在这个项目里存成了文档，现在读不到：${why}。请统筹或者使用者看一下那份文档和私有配置的 workRules。`);
      throw new DomainError("TASK_METHOD_UNKNOWN", `没有名为 ${method} 的方法 skill（.agents/skills/${method}/SKILL.md，metadata.kind 须为 task-method）；没做过的一类事写 new`);
    }
    return method;
  }
  /** What the method's page asks a Task of its kind to hand in; null when it names nothing. */
  private async methodParts(reader: Reader, projectId: string, method: string | null): Promise<{ title: string; parts: PartKind[] } | null> {
    const page = method && method !== NEW_TASK_METHOD ? await this.deps.taskMethods?.describe(method, projectId, reader) : null;
    if (page?.unknownParts?.length)
      throw new DomainError("TASK_METHOD_PARTS_UNKNOWN", `方法「${page.title}」那一页的 parts 写了不认得的零件：${page.unknownParts.join("、")}。只认 ${Object.values(partWords).map(word => word.title).join("、")}。先改好那一页，或者换一个方法。`);
    return page?.parts?.length ? { title: page.title, parts: page.parts } : null;
  }

  private async read<T>(principal: Principal, projectId: string, action: (reader: Reader) => Promise<T>): Promise<T> {
    if (!isProjectMember(principal, projectId)) throw new DomainError("FORBIDDEN", "Project membership is required");
    return this.deps.uow.read(projectId, async (reader) => {
      required(await reader.getProject(), "Project");
      return action(reader);
    });
  }

  getDiscussion(principal: Principal, projectId: string, id: string): Promise<import("@evoloop/contracts").DiscussionRecord> {
    return this.read(principal, projectId, async reader => required(await reader.getDiscussion(id), "Discussion"));
  }
  listResidentQueues(principal: Principal, projectId: string) {
    return this.read(principal,projectId,reader=>reader.queue?.listResidentQueues()??Promise.resolve([]));
  }
  getResidentQueue(principal: Principal, projectId: string, id: string) {
    return this.read(principal,projectId,async reader=>required(await reader.queue?.getResidentQueue(id)??null,"Queue"));
  }
  listResidentQueueAttempts(principal: Principal, projectId: string, claimId: string) {
    return this.read(principal,projectId,reader=>reader.queue?.listResidentQueueAttempts(claimId)??Promise.resolve([]));
  }
  getResidentQueueClaim(principal: Principal, projectId: string, claimId: string) {
    return this.read(principal,projectId,reader=>reader.queue?.getResidentQueueClaim(claimId)??Promise.resolve(null));
  }
  getResidentQueueStopDecision(principal: Principal, projectId: string, claimId: string) {
    return this.read(principal,projectId,reader=>reader.queue?.getResidentQueueStopDecision(claimId)??Promise.resolve(null));
  }
  getResidentQueueAttemptHistory(principal: Principal, projectId: string, id: string) {
    return this.read(principal,projectId,async reader=>{
      const queue=required(await reader.queue?.getResidentQueue(id)??null,'Queue');
      return Promise.all(queue.entries.map(async entry=>({entryId:entry.id,claimId:entry.claimId,
        claim:entry.claimId?await reader.queue!.getResidentQueueClaim(entry.claimId):null,
        stopDecision:entry.claimId?await reader.queue!.getResidentQueueStopDecision(entry.claimId):null,
        attempts:entry.claimId?await reader.queue!.listResidentQueueAttempts(entry.claimId):[]})));
    });
  }
  listDiscussions(principal: Principal, projectId: string, limit = 50, cursor?: string,
    kind?: import("@evoloop/contracts").DiscussionRecord['kind']): Promise<Page<import("@evoloop/contracts").DiscussionRecord>> {
    return this.read(principal, projectId, reader => reader.listDiscussions(pageLimit(limit), cursor, kind));
  }
  listDiscussionEvents(principal: Principal, projectId: string, id: string): Promise<import("@evoloop/contracts").DiscussionEvent[]> {
    return this.read(principal, projectId, async reader => {
      required(await reader.getDiscussion(id), "Discussion");
      return reader.listDiscussionEvents(id);
    });
  }

  getProject(principal: Principal, projectId: string): Promise<Project> {
    return this.read(principal, projectId, async (reader) => required(await reader.getProject(), "Project"));
  }
  getEvaluation(principal: Principal, projectId: string, id: string, revisionId?: string) {
    return this.read(principal, projectId, async reader => required(await reader.getEvaluation(id, revisionId), "Evaluation"));
  }
  getEvaluationSourceTask(principal: Principal, projectId: string, taskId: string) {
    return this.read(principal, projectId, async reader => {
      const task = required(await reader.getTask(taskId), "Task");
      if (task.state !== "in_progress") throw new DomainError("TASK_NOT_READY", "Evaluation source Task must be in progress");
      const revision = required(await reader.getTaskRevision(taskId, task.currentRevisionId), "Task revision");
      if (!revision.basisSetId) throw new DomainError("BASIS_UNAVAILABLE", "Evaluation source Task needs a sealed basis");
      return { sourceTaskRevisionId: revision.id, sourceSignature: await taskSignature(reader, task) };
    });
  }
  listEvaluations(principal: Principal, projectId: string, limit = 50, cursor?: string, taskId?: string, knowledgePageId?: string) {
    return this.read(principal, projectId, reader => reader.listEvaluations(pageLimit(limit), cursor, taskId, knowledgePageId));
  }
  listEvaluationRevisions(principal: Principal, projectId: string, id: string) {
    return this.read(principal, projectId, async reader => { required(await reader.getEvaluation(id), "Evaluation"); return reader.listEvaluationRevisions(id); });
  }
  listEvaluationAttempts(principal: Principal, projectId: string, id: string, revisionId: string) {
    return this.read(principal, projectId, async reader => { required(await reader.getEvaluation(id, revisionId), "Evaluation revision"); return reader.listEvaluationAttempts(id, revisionId); });
  }
  listEvaluationAssessments(principal: Principal, projectId: string, id: string, revisionId: string) {
    return this.read(principal, projectId, async reader => { required(await reader.getEvaluation(id, revisionId), "Evaluation revision"); return reader.listEvaluationAssessments(id, revisionId); });
  }
  listEvaluationConclusions(principal: Principal, projectId: string, id: string, revisionId: string) {
    return this.read(principal, projectId, async reader => { required(await reader.getEvaluation(id, revisionId), "Evaluation revision"); return reader.listEvaluationConclusions(id, revisionId); });
  }
  getDocument(principal: Principal, projectId: string, documentId: string): Promise<DocumentDetail> {
    return this.read(principal, projectId, async (reader) => {
      const document = required(await reader.getDocument(documentId), "Document");
      const current = required(await reader.getDocumentRevision(documentId, document.currentRevisionId), "Current revision");
      const adopted = document.adoptedRevisionId
        ? required(await reader.getDocumentRevision(documentId, document.adoptedRevisionId), "Adopted revision") : null;
      return { document, current, adopted };
    });
  }
  getDocumentRevision(principal: Principal, projectId: string, documentId: string, revisionId: string): Promise<DocumentRevision> {
    return this.read(principal, projectId, async (reader) => required(await reader.getDocumentRevision(documentId, revisionId), "Document revision"));
  }
  /** The Task with, when it declares a completion boundary, whether that boundary is met now (read from the repository, never from the closer). */
  async getTask(principal: Principal, projectId: string, taskId: string): Promise<TaskDetail> {
    const detail = await this.readTask(principal, projectId, taskId);
    if (!detail.proposal?.completionBoundary) return detail;
    const boundary = detail.proposal.completionBoundary;
    if (boundary === "used") {
      const { liveUse, toMerge, changed } = await this.deps.uow.read(projectId, async reader => {
        const latest = detail.deliveries?.at(-1);
        return { toMerge: await usedMergeDeliveries(reader, taskId, detail.deliveries ?? []),
          changed: detail.task.state !== "done" && !!latest && await taskInputChanged(reader, detail.task, latest.taskRevisionId), liveUse: {
          handedOver: detail.task.state === "done" && latest ? await reader.liveUse?.getHandover(latest.id) ?? null
            : await reader.liveUse?.handoverInForce(taskId) ?? null,
          plan: await reader.liveUse?.getLiveUsePlan(taskId) ?? null,
          records: await reader.liveUse?.listLiveUses(taskId) ?? [],
        } };
      });
      const readyToHandOver = (mergeFacts: import("@evoloop/contracts").MergeFactReader | undefined) => this.deps.uow.read(projectId, reader => assessHandover(reader,
        { projectId, taskId, now: this.deps.clock.now(), nextId: () => this.deps.ids.next(), ...(mergeFacts && { mergeFacts }) })
        .then(() => true, error => { if (error instanceof DomainError) return false; throw error; }));
      return { ...detail, completion: await usedCompletionView(projectId, detail.deliveries ?? [], toMerge, liveUse, this.deps.mergeFacts, changed, readyToHandOver) };
    }
    const completion = await completionView(projectId, boundary, detail.deliveries ?? [], this.deps.mergeFacts);
    const latest = detail.deliveries?.at(-1);
    // Closing creates a new revision. Its closure explicitly identifies the accepted delivery.
    const revisionId = detail.task.currentRevisionId;
    const closedWithLatest = detail.task.state === "done" && detail.closures?.some(
      closure => closure.taskRevisionId === revisionId && closure.deliveryId === latest?.id);
    if (boundary === "merged" && latest && latest.taskRevisionId !== revisionId && !closedWithLatest) {
      return { ...detail, completion: {
        boundary, met: false, pullRequest: null, head: null, fact: null, reason: "当前任务修订等待新交付",
        previousDelivery: { id: latest.id, taskRevisionId: latest.taskRevisionId, head: completion.head,
          fact: completion.fact, reason: completion.reason },
      } };
    }
    return { ...detail, completion };
  }
  /**
   * Why `task.close` on this Delivery would be refused now, or null when only the closer's own judgement is left. It runs the close rule itself, in a read-only
   * transaction: nothing can be written and the project's write lock is not taken. The merge is read first, so the repository is not read while it is open.
   */
  async closeRefusal(projectId: string, taskId: string, deliveryId: string): Promise<{ code: string; message: string } | null> {
    const { boundary, deliveries, toMerge } = await this.deps.uow.read(projectId, async reader => {
      const boundary = (await reader.getTaskProposal(taskId))?.completionBoundary, deliveries = await reader.listDeliveries(taskId);
      return { boundary, deliveries, toMerge: boundary === "used" ? await usedMergeDeliveries(reader, taskId, deliveries) : [] };
    });
    const completion = boundary === "merged" ? await completionView(projectId, boundary, deliveries, this.deps.mergeFacts)
      : toMerge.length ? await completionView(projectId, "merged", toMerge, this.deps.mergeFacts) : null;
    if (completion && !completion.met) return { code: "MERGE_NOT_VERIFIED", message: completion.reason };
    try {
      await this.deps.uow.read(projectId, async reader => {
        const task = required(await reader.getTask(taskId), "Task");
        // With `checkOnly` the close rule only reads, so a reader is all it uses; a write would be refused by the database.
        await applyWorkflow({ tx: reader as Transaction, checkOnly: true, now: this.deps.clock.now(), nextId: () => this.deps.ids.next(),
          principal: { actorId: "close-check", projectIds: [projectId], permissions: [] },
          command: { type: "task.close", projectId, operationId: this.deps.ids.next(), taskId, deliveryId, expectedVersion: task.version,
            acceptanceResult: "met", acceptanceEvidence: "check only", reason: "check only" },
          ...(completion?.fact ? { mergeFacts: async () => completion.fact! } : {}) });
      });
      return null;
    } catch (error) {
      if (error instanceof DomainError) return { code: error.code, message: error.message };
      throw error;
    }
  }
  /**
   * The periodic check behind "handed over" (DEC-073): for each open `used` Task whose latest Delivery meets everything but real
   * use, write the handover. The repository is read outside the write transaction. `next` continues the round; null ends it.
   */
  async recordHandovers(projectId: string, after: string | null = null, limit = 20): Promise<{ recorded: string[]; next: string | null; failed: unknown[] }> {
    const candidates = await this.deps.uow.read(projectId, async reader => await reader.liveUse?.handoverCandidates(limit, after) ?? []);
    const recorded: string[] = [], failed: unknown[] = [];
    for (const taskId of candidates) {
      try {
        // Acceptance first, with the merge taken as given: only a Task that is otherwise handed over is worth reading the repository for.
        await this.deps.uow.read(projectId, reader => assessHandover(reader, { projectId, taskId, now: this.deps.clock.now(),
          nextId: () => this.deps.ids.next(), mergeFacts: async () => ({ state: "merged", mainCommit: "0".repeat(40), via: "ancestor", detail: "assumed" }) }));
        const toMerge = await this.deps.uow.read(projectId, async reader =>
          usedMergeDeliveries(reader, taskId, await reader.listDeliveries(taskId)));
        const merge = toMerge.length ? await completionView(projectId, "merged", toMerge, this.deps.mergeFacts) : null;
        if (merge && !merge.met) continue;
        // Only the commit just read counts: a newer Delivery waits for the next round.
        const mergeFacts = async (input: { head: string; pullRequest: number }) =>
          merge?.fact && input.head === merge.head && input.pullRequest === merge.pullRequest ? merge.fact
            : { state: "unreadable" as const, detail: "the Delivery changed during the check" };
        const input = () => ({ projectId, taskId, now: this.deps.clock.now(), nextId: () => this.deps.ids.next(), mergeFacts });
        await this.deps.uow.read(projectId, reader => assessHandover(reader, input()));
        await this.deps.uow.transaction(projectId, async tx => {
          const value = await assessHandover(tx, input());
          if (await tx.liveUse!.getHandover(value.deliveryId)) return;
          await tx.liveUse!.insertHandover(value);
          recorded.push(taskId);
        });
      } catch (error) {
        // Not handed over yet: the close rule said why. Anything else is a real failure, reported after the other Tasks had their turn.
        if (!(error instanceof DomainError)) failed.push(error);
      }
    }
    return { recorded, next: candidates.length === limit ? candidates.at(-1)! : null, failed };
  }
  /** Everything handed over and waiting for real use (DEC-073), with whether its agreed date has come. */
  async liveUseWaiting(principal: Principal, projectId: string): Promise<import("@evoloop/contracts").LiveUseWaitingView> {
    return this.read(principal, projectId, async reader => this.waitingView(reader, principal.actorId));
  }
  /** The same list for the service's own reminders: no caller, so nothing is "for you". Whoever looks at an 改进任务 is told by `improvementWatch`'s caller. */
  async liveUseReminders(projectId: string, unread: (error: unknown) => void = () => {}): Promise<import("@evoloop/contracts").LiveUseWaitingView> {
    // What cannot be read keeps nobody else from being told; the two send under one message id, so none is told twice.
    const settings = await Promise.resolve(this.deps.improvementTasks?.(projectId)).catch(() => null);
    return this.deps.uow.read(projectId, async reader => {
      const view = await this.waitingView(reader, null), taken = settings?.sender ? await improvementLooks(reader, settings).catch(error => { unread(error); return null; }) : null;
      return taken ? { ...view, items: view.items.filter(item => !taken.has(item.taskId)) } : view;
    });
  }
  /** The project has turned 改进任务 on: only there does its method name change what the service does. */
  async improvementOn(projectId: string): Promise<boolean> { return !!await this.deps.improvementTasks?.(projectId); }
  /** What the service has to do by itself for the project's 改进任务; null: the project has not turned that on, or names nobody to write as. */
  async improvementWatch(projectId: string): Promise<import("./improvement-watch.js").ImprovementWatch | null> {
    const settings = await this.deps.improvementTasks?.(projectId) ?? null;
    return settings?.sender ? this.deps.uow.read(projectId, reader => watchImprovements(reader, settings, text => this.deps.hasher.hash(text), this.deps.clock.now())) : null;
  }
  private async waitingView(reader: Reader, actorId: string | null): Promise<import("@evoloop/contracts").LiveUseWaitingView> {
    const observedAt = this.deps.clock.now(), limit = 500;
    const found = await reader.liveUse?.waiting(limit + 1) ?? [];
    const items = found.slice(0, limit).map(item => ({ ...item,
      due: !!item.plan && Date.parse(item.plan.dueAt) <= Date.parse(observedAt), forYou: !!actorId && item.plan?.by === actorId }));
    return { observedAt, items, truncated: found.length > limit };
  }
  private readTask(principal: Principal, projectId: string, taskId: string): Promise<TaskDetail> {
    return this.read(principal, projectId, async (reader) => {
      const task = required(await reader.getTask(taskId), "Task");
      const revision = required(await reader.getTaskRevision(taskId, task.currentRevisionId), "Task revision");
      const basis = revision.basisSetId ? required(await reader.getBasisSet(taskId, revision.id, revision.basisSetId), "Basis set") : null;
      return { task, revision, basis, personalHandoff: await reader.team?.handoff(taskId) ?? null, assignment: await readTaskAssignment(reader, task), links: await reader.listLinks(taskId), impacts: await reader.listImpacts(taskId), decisions: await reader.listBasisDecisions(taskId), proposal: await reader.getTaskProposal(taskId), judgements: await reader.listTaskJudgements(taskId), deliveries: await reader.listDeliveries(taskId), observations: await reader.listObservations(taskId), closures: await reader.listTaskClosures(taskId) };
    });
  }
  /** Which schedule occurrence created the Task (null when none); read from the occurrence row, not from revision text. */
  getTaskOrigin(principal: Principal, projectId: string, taskId: string): Promise<import("@evoloop/contracts/scheduling").TaskScheduleOrigin | null> {
    return this.read(principal, projectId, async reader => {
      required(await reader.getTask(taskId), "Task");
      return await reader.getTaskScheduleOrigin?.(taskId) ?? null;
    });
  }
  getTaskTiming(principal: Principal, projectId: string, taskId: string): Promise<import("@evoloop/contracts/task-timing").TaskTimingView | null> {
    return this.read(principal, projectId, async reader => {
      required(await reader.getTask(taskId), "Task");
      return await reader.taskTiming?.get(taskId) ?? null;
    });
  }
  /** The project's timed Tasks (one-time and daily series, stopped ones included); read-only. */
  listTaskTimings(principal: Principal, projectId: string, limit: number, cursor?: string): Promise<import("@evoloop/contracts/task-timing").TaskTimingSeriesPage> {
    return this.read(principal, projectId, async reader => {
      if (!reader.taskTiming) throw new DomainError("TIMING_UNAVAILABLE", "Task timing store unavailable");
      return reader.taskTiming.list(limit, cursor);
    });
  }
  getTaskRevision(principal: Principal, projectId: string, taskId: string, revisionId: string): Promise<{ revision: TaskRevision; basis: BasisSet | null; acceptancePurpose?: import("@evoloop/contracts").AcceptancePurpose | null }> {
    return this.read(principal, projectId, async (reader) => {
      const revision = required(await reader.getTaskRevision(taskId, revisionId), "Task revision");
      const basis = revision.basisSetId
        ? required(await reader.getBasisSet(taskId, revision.id, revision.basisSetId), "Basis set") : null;
      const proposal = await reader.getTaskProposal(taskId, revisionId);
      return { revision, basis, ...(proposal?.acceptanceMode === "human_required" ? { acceptancePurpose: proposal.acceptancePurpose ?? null } : {}) };
    });
  }
  /** Recheck an owned, fixed Task revision with the same source rules used at dispatch. */
  validateTaskRevisionBasis(principal: Principal, projectId: string, taskId: string,
    revisionId: string, basisSetId: string): Promise<void> {
    return this.read(principal, projectId, async reader => {
      required(await reader.getTask(taskId), "Task");
      const revision = required(await reader.getTaskRevision(taskId, revisionId), "Task revision");
      if (revision.projectId !== projectId || revision.taskId !== taskId || revision.basisSetId !== basisSetId)
        throw new DomainError("BASIS_UNAVAILABLE", "Fixed basis does not belong to the requested Task revision");
      const basis = required(await reader.getBasisSet(taskId, revisionId, basisSetId), "Basis set");
      if (basis.projectId !== projectId || basis.taskId !== taskId || basis.taskRevisionId !== revisionId || basis.id !== basisSetId)
        throw new DomainError("BASIS_UNAVAILABLE", "Fixed basis does not belong to the requested Task revision");
      await validateDispatchBasis(reader, taskId, basis);
    });
  }
  listTaskRevisions(principal: Principal, projectId: string, taskId: string): Promise<Array<{ revision: TaskRevision; basis: BasisSet | null }>> {
    return this.read(principal, projectId, async reader => {
      required(await reader.getTask(taskId), "Task");
      const revisions = await reader.listTaskRevisions(taskId);
      const result: Array<{ revision: TaskRevision; basis: BasisSet | null }> = [];
      for (const revision of revisions) result.push({ revision,
        basis: revision.basisSetId
          ? required(await reader.getBasisSet(taskId, revision.id, revision.basisSetId), "Basis set") : null,
      });
      return result;
    });
  }
  listTasks(principal: Principal, projectId: string, limit?: number, cursor?: string): Promise<Page<Task>> {
    return this.read(principal, projectId, (reader) => reader.listTasks(pageLimit(limit), cursor));
  }
  listDocuments(principal: Principal, projectId: string, limit?: number, cursor?: string, kind?: DocumentListKind,
    status?: DocumentStatusFilter, search?: string): Promise<Page<Document>> {
    return this.read(principal, projectId, (reader) => reader.listDocuments(pageLimit(limit), cursor, kind, status, search));
  }
  listDocumentTaskReferences(principal: Principal, projectId: string, documentId: string, limit?: number, cursor?: string): Promise<Page<DocumentTaskReference>> {
    return this.read(principal, projectId, async reader => {
      required(await reader.getDocument(documentId), "Document");
      const boundedLimit = pageLimit(limit);
      if (!reader.listDocumentTaskReferences)
        throw new DomainError("UNSUPPORTED_QUERY", "Document Task references are not supported by this reader");
      return reader.listDocumentTaskReferences(documentId, boundedLimit, cursor);
    });
  }
  /** Newest-first revision metadata; state flags come from the document head in the same read snapshot. */
  listDocumentRevisions(principal: Principal, projectId: string, documentId: string, limit?: number, cursor?: string): Promise<DocumentRevisionPage> {
    return this.read(principal, projectId, async reader => {
      const document = required(await reader.getDocument(documentId), "Document");
      const boundedLimit = pageLimit(limit);
      if (!reader.listDocumentRevisions)
        throw new DomainError("UNSUPPORTED_QUERY", "Document revision history is not supported by this reader");
      const page = await reader.listDocumentRevisions(documentId, boundedLimit, cursor);
      return {
        document: { id: document.id, title: document.title, kind: document.kind, version: document.version,
          currentRevisionId: document.currentRevisionId, adoptedRevisionId: document.adoptedRevisionId, status: document.status },
        revisionCount: page.revisionCount,
        items: page.items.map(item => {
          const current = item.id === document.currentRevisionId, published = item.id === document.adoptedRevisionId;
          return { ...item, current, published, state: current ? "current" as const : published ? "published" as const : "historical" as const };
        }),
        nextCursor: page.nextCursor,
      };
    });
  }
  listImpacts(principal: Principal, projectId: string, taskId?: string): Promise<Impact[]> {
    return this.read(principal, projectId, (reader) => reader.listImpacts(taskId));
  }
  getOperation(principal: Principal, projectId: string, operationId: string): Promise<Operation | null> {
    return this.read(principal, projectId, async (reader) => {
      const operation = await reader.getOperation(operationId);
      if (operation && operation.actorId !== principal.actorId) throw new DomainError("FORBIDDEN", "Operation belongs to another actor");
      return operation;
    });
  }
  getGoal(principal: Principal, projectId: string, goalId: string) { return this.read(principal, projectId, reader => Promise.resolve(reader.getGoal(goalId)).then(goal => required(goal,"Goal"))); }
  listGoals(principal: Principal, projectId: string, limit?: number, cursor?: string) { return this.read(principal, projectId, reader => reader.listGoals(pageLimit(limit), cursor)); }
  listGoalRevisions(principal: Principal, projectId: string, goalId: string) { return this.read(principal, projectId, async reader => { required(await reader.getGoal(goalId),"Goal"); return reader.listGoalRevisions(goalId); }); }
  getStage(principal: Principal, projectId: string, stageId: string) { return this.read(principal, projectId, reader => Promise.resolve(reader.getStage(stageId)).then(stage => required(stage,"Stage"))); }
  /** The stages linked to a roadmap phase, each with its latest review (the overview's milestones read these). */
  /** The stage's milestone fields (null: not registered) with every change made to them, newest last. */
  getStageMilestone(principal: Principal, projectId: string, stageId: string) {
    return this.read(principal, projectId, async reader => { required(await reader.getStage(stageId), "Stage");
      return { milestone: await reader.getStageMilestone?.(stageId) ?? null, history: await reader.listStageMilestoneHistory?.(stageId) ?? [] }; });
  }
  /** The stages that supply evidence for each verification-ladder level, by `stage_milestone.ladder_keys`; earliest due date first, undated last, then oldest. */
  getLadderEvidence(principal: Principal, projectId: string) {
    return this.read(principal, projectId, async reader => {
      const rows: Array<{ id: string; shortName: string; dueOn: string | null; createdAt: string; ladderKeys: string[] }> = [];
      for (const stage of await reader.listStages()) {
        const milestone = await reader.getStageMilestone?.(stage.id) ?? null;
        if (!milestone?.ladderKeys.length) continue;
        rows.push({ id: stage.id, shortName: milestone.shortName ?? (stage.deliverable.split("\n")[0] ?? "").trim(), dueOn: milestone.dueOn, createdAt: stage.createdAt, ladderKeys: milestone.ladderKeys });
      }
      const key = (row: { dueOn: string | null }) => row.dueOn ?? "9999-12-31";
      rows.sort((x, y) => key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : x.id < y.id ? -1 : 1);
      return rows;
    });
  }
  /** A Task's stage ownership row (null: unassigned) as the side table records it. */
  getTaskStage(principal: Principal, projectId: string, taskId: string) {
    return this.read(principal, projectId, async reader => { required(await reader.getTask(taskId), "Task"); return { taskStage: await reader.getTaskStage?.(taskId) ?? null }; });
  }
  /**
   * The project's stages as milestones: milestone fields, state words, latest review, Task counts by the Task page's own phases, and the current stage.
   * Read-only; `timeZone` (IANA, default UTC) only decides what day it is. Design: docs/frontend/milestones-design.md §2 and §5.
   */
  getStageProjection(principal: Principal, projectId: string, timeZone = "UTC") {
    return this.read(principal, projectId, async reader => {
      const stages = await reader.listStages();
      const reviews = new Map<string, import("@evoloop/contracts").StageReview[]>();
      for (const stage of stages) reviews.set(stage.id, await reader.listStageReviews(stage.id));
      return deriveStageProjection({ asOf: this.deps.clock.now(), timeZone, stages,
        milestones: new Map((await reader.listStageMilestones?.() ?? []).map(milestone => [milestone.stageId, milestone])),
        reviews, tasks: await reader.listTaskStageFacts?.() ?? [] });
    });
  }
  listStages(principal: Principal, projectId: string, goalId?: string) { return this.read(principal, projectId, reader => reader.listStages(goalId)); }
  listStageRevisions(principal: Principal, projectId: string, stageId: string) { return this.read(principal, projectId, async reader => { required(await reader.getStage(stageId),"Stage"); return reader.listStageRevisions(stageId); }); }
  listStageReviews(principal: Principal, projectId: string, stageId: string) { return this.read(principal, projectId, async reader => { required(await reader.getStage(stageId),"Stage"); return reader.listStageReviews(stageId); }); }
  getRuntimeSession(principal: Principal, projectId: string, sessionId: string) { return this.read(principal, projectId, async reader => required(await reader.getRuntimeSession(sessionId), "Runtime session")); }
  /** Provider holds with what each still affects; read-only, any project reader. */
  listProviderHolds(principal:Principal,projectId:string):Promise<ProviderHoldListing>{
    return this.read(principal,projectId,async reader=>{
      if(!reader.recovery)throw new DomainError('RECOVERY_UNAVAILABLE','Session recovery reads are not configured');
      const holds=await reader.recovery.listProviderHolds(20);
      const items:ProviderHoldView[]=[];
      for(const hold of holds){
        const impact=hold.state==='held'?await reader.recovery.providerHoldImpact(hold.provider,{teamOnly:true}):[];
        items.push({...hold,impact,queuedMessages:impact.reduce((n,i)=>n+i.queuedMessages,0)});
      }
      return {items,observedAtUtc:this.deps.clock.now()};
    });
  }
  getSessionRecovery(principal:Principal,projectId:string,sessionId:string):Promise<SessionRecoveryView>{
    return this.read(principal,projectId,async reader=>{
      const session=required(await reader.getRuntimeSession(sessionId),'Runtime session');
      if(!reader.recovery)throw new DomainError('RECOVERY_UNAVAILABLE','Session recovery reads are not configured');
      const gate=await reader.recovery.getRecoveryGate(sessionId);
      const observedDecisions=await reader.recovery.listRecoveryDecisions(sessionId,21);
      const decisions=observedDecisions.slice(0,20);
      let causeUnresolved=false,causeUnavailable=false;
      if(gate?.phase==='blocked'&&gate.causeId){
        if(gate.causeKind==='run'){
          const source=await reader.getRuntimeRun(gate.causeId);causeUnavailable=!source;
          causeUnresolved=!source||['requested','dispatching','running','unknown'].includes(source.state);
        }else if(gate.causeKind==='message'){
          const source=await reader.sessionMessages?.getSessionMessage(gate.causeId);causeUnavailable=!source;
          causeUnresolved=!source||['queued','processing','unknown'].includes(source.state);
        }
      }
      const allQueues=(await reader.queue?.listResidentQueues()??[]).filter(q=>q.entries.some(e=>e.sessionId===sessionId));
      const queues=await Promise.all(allQueues.slice(0,20).map(async q=>{
        const attemptsUsed=await reader.queue!.countResidentQueueAttempts(q.id);
        return {queueId:q.id,version:q.version,adoptedVersion:q.adoptedVersion,maxRuns:q.maxRuns,attemptsUsed,attemptsRemaining:Math.max(0,q.maxRuns-attemptsUsed)};
      }));
      const nextAction:SessionRecoveryView['nextAction']=gate?.phase==='blocked'?(causeUnresolved||['attempting','unknown'].includes(session.executionProfile?.activationState??'')?'reconcile_original_operation':'review_recovery_decision'):
        gate?.phase==='retrying'?'await_authorized_retry':gate?.phase==='reworking'?'await_authorized_rework':
        gate?.phase==='message_pending'?'await_original_message':
        gate?.phase==='awaiting_acceptance'?'record_delivery_use_and_accepted_release':
        session.executionProfile?.activationState==='pending'?'dispatch_authorized_business_attempt':'normal_work';
      return {sessionId,executionProfile:session.executionProfile??null,gate,decisions,queues,nextAction,
        resumesOnYourWords:await releasedByWords(reader,principal,session,gate),
        partial:allQueues.length>20||observedDecisions.length>20||causeUnavailable,observedAtUtc:this.deps.clock.now()};
    });
  }
  listRuntimeSessions(principal: Principal, projectId: string) { return this.read(principal, projectId, reader => reader.listRuntimeSessions()); }
  getRuntimeRun(principal: Principal, projectId: string, runId: string) { return this.read(principal, projectId, async reader => required(await reader.getRuntimeRun(runId), "Runtime run")); }
  listSessionLines(principal: Principal, projectId: string) { return this.read(principal, projectId, reader => reader.sessionLines?.listSessionLines() ?? Promise.resolve([])); }
  listUnfinishedSessionLineEntries(principal: Principal, projectId: string, sessionId: string) {
    return this.read(principal, projectId, reader => reader.sessionLines?.listUnfinishedSessionLineEntries(sessionId) ?? Promise.resolve([]));
  }
  listSessionLineEntries(principal: Principal, projectId: string, sessionId: string, includeEnded = false) {
    return this.read(principal, projectId, reader => reader.sessionLines?.listSessionLineEntries(sessionId, includeEnded) ?? Promise.resolve([]));
  }
  listSessionLineEvents(principal: Principal, projectId: string, afterSeq: number, limit: number, sessionId?: string) {
    return this.read(principal, projectId, reader => reader.sessionLines?.listSessionLineEvents(afterSeq, limit, sessionId) ?? Promise.resolve([]));
  }
  sessionHasLiveRun(principal: Principal, projectId: string, sessionId: string) {
    return this.read(principal, projectId, reader => reader.sessionLines?.sessionHasLiveRun(sessionId) ?? Promise.resolve(false));
  }
  hasOlderQueuedMessage(principal: Principal, projectId: string, sessionId: string, before: string) {
    return this.read(principal, projectId, reader => reader.sessionLines?.hasOlderQueuedMessage(sessionId, before) ?? Promise.resolve(false));
  }
  sessionPausedMs(principal: Principal, projectId: string, sessionId: string, from: string, until: string) {
    return this.read(principal, projectId, reader => reader.sessionLines?.sessionPausedMs(sessionId, from, until) ?? Promise.resolve(0));
  }
  getSessionMessageRecord(principal: Principal, projectId: string, messageId: string) {
    return this.read(principal, projectId, reader => reader.sessionMessages?.getSessionMessage(messageId) ?? Promise.resolve(null));
  }
  getTeam(principal: Principal, projectId: string) {
    return this.read(principal, projectId, reader => reader.team?.current() ?? Promise.resolve(null));
  }
  /** The latest revision of every Flow name in the project, retired ones included (spec null). */
  getFlows(principal: Principal, projectId: string) {
    return this.read(principal, projectId, async reader => ({ items: await reader.flows?.current() ?? [] }));
  }
  /** The latest settings revision of every Role that has one, cleared ones included (spec null). */
  getRoleSettings(principal: Principal, projectId: string) {
    return this.read(principal, projectId, async reader => ({ items: await reader.roleSettings?.current() ?? [] }));
  }
  listPersonalHandoffs(principal: Principal, projectId: string, after: string | null, limit: number) {
    return this.read(principal, projectId, async reader => {
      const rows = await reader.team?.inbox(principal.actorId, after, limit + 1) ?? [];
      return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1]!.taskId : null };
    });
  }
  getHandoffHistory(principal: Principal, projectId: string, taskId: string, before: number | null, limit: number) {
    return this.read(principal, projectId, async reader => {
      required(await reader.getTask(taskId), "Task");
      const rows = await reader.team?.history(taskId, before, limit + 1) ?? [];
      return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1]!.version : null };
    });
  }
  getTaskAssignment(principal: Principal, projectId: string, taskId: string) {
    return this.read(principal, projectId, async reader =>
      assignmentAsRead(await reader.sessionAssignments?.getTaskSessionAssignment(taskId) ?? null, await reader.getTask(taskId)));
  }
  getAssignmentConfirmation(principal: Principal, projectId: string, taskId: string, assignmentVersion: number) {
    return this.read(principal, projectId, reader => reader.sessionAssignments?.getAssignmentConfirmation(taskId, assignmentVersion) ?? Promise.resolve(null));
  }
  listRuntimeRuns(principal: Principal, projectId: string, taskId?: string) { return this.read(principal, projectId, reader => reader.listRuntimeRuns(taskId)); }
  listRuntimeEvents(principal: Principal, projectId: string, runId: string) { return this.read(principal, projectId, async reader => { required(await reader.getRuntimeRun(runId), "Runtime run"); return reader.listRuntimeEvents(runId); }); }
  listRuntimeSessionEvents(principal: Principal, projectId: string, sessionId: string) { return this.read(principal, projectId, async reader => { required(await reader.getRuntimeSession(sessionId), "Runtime session"); return reader.listRuntimeSessionEvents(sessionId); }); }
  getRuntimeSessionProfile(principal: Principal, projectId: string, sessionId: string) { return this.read(principal, projectId, async reader => {
    required(await reader.getRuntimeSession(sessionId), "Runtime session");
    return reader.sessionAssignments?.getSessionProfile({kind:"owned",sessionId}) ?? null;
  }); }
  getRole(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, async reader => required(await reader.getRole(roleId), "Role")); }
  listRoles(principal: Principal, projectId: string, limit = 50, cursor?: string) { return this.read(principal, projectId, reader => reader.listRoles(pageLimit(limit), cursor)); }
  /** The Role's latest trial or active revision; null for one never accepted. */
  getLastStandingRoleRevision(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, reader => reader.getLastStandingRevision(roleId)); }
  listRoleRevisions(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, async reader => { required(await reader.getRole(roleId), "Role"); return reader.listRevisions(roleId); }); }
  getRoleRevision(principal: Principal, projectId: string, roleId: string, revisionId: string) { return this.read(principal, projectId, async reader => {
    required(await reader.getRole(roleId), "Role");
    return required((await reader.listRevisions(roleId)).find(value => value.id === revisionId), "Role revision");
  }); }
  listRoleReviews(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, async reader => { required(await reader.getRole(roleId), "Role"); return reader.listReviews(roleId); }); }
  listRoleHandoffs(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, async reader => { required(await reader.getRole(roleId), "Role"); return reader.listHandoffs(roleId); }); }
  /** Runtime binding and skill selection history of a Role, oldest first; empty while the Role is unbound. */
  listRoleRuntimeRevisions(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, async reader => { required(await reader.getRole(roleId), "Role"); return reader.listRoleRuntimeRevisions(roleId); }); }
  /** Runtime a new Session of `roleId` will use: the Role's binding, else the default for unbound Roles. */
  roleRuntimeProvider(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, async reader => {
    const fallback = this.deps.runtimeProvider ?? "codex";
    if (!roleIdPattern.test(roleId)) return fallback;
    return (await reader.getRoleRuntime(roleId))?.provider ?? fallback;
  }); }
  /** Default runtime for unbound Roles and the runtimes this service drives. */
  runtimeProviderSettings(): { defaultProvider: import("@evoloop/contracts/runtime").RuntimeProvider; availableProviders: import("@evoloop/contracts/runtime").RuntimeProvider[] } {
    return { defaultProvider: this.deps.runtimeProvider ?? "codex", availableProviders: this.runtimeProviders() };
  }
  private runtimeProviders(): import("@evoloop/contracts/runtime").RuntimeProvider[] {
    return [...new Set(this.deps.runtimeProviders?.length ? this.deps.runtimeProviders : [this.deps.runtimeProvider ?? "codex"])];
  }
  listRoleSessionBindings(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, async reader => { required(await reader.getRole(roleId), "Role"); return reader.listSessionBindings(roleId); }); }
  listBusinessDomains(principal: Principal, projectId: string) { return this.read(principal, projectId, reader => reader.listBusinessDomains()); }
  getBusinessDomain(principal: Principal, projectId: string, domainId: string) { return this.read(principal, projectId, async reader => required(await reader.getBusinessDomain(domainId), "Business domain")); }
  listBusinessDomainRevisions(principal: Principal, projectId: string, domainId: string) { return this.read(principal, projectId, async reader => {
    required(await reader.getBusinessDomain(domainId), "Business domain"); return reader.listBusinessDomainRevisions(domainId);
  }); }
  listHostLinks(principal: Principal, projectId: string, roleId: string) { return this.read(principal, projectId, async reader => {
    required(await reader.getRole(roleId), "Role"); return reader.listHostLinks(roleId);
  }); }
  getHostLink(principal: Principal, projectId: string, linkId: string) { return this.read(principal, projectId, async reader => required(await reader.getHostLink(linkId), "Host link")); }
  listHostLinkRevisions(principal: Principal, projectId: string, linkId: string) { return this.read(principal, projectId, async reader => {
    required(await reader.getHostLink(linkId), "Host link"); return reader.listHostLinkRevisions(linkId);
  }); }
  getDomainRoute(principal: Principal, projectId: string, domainId: string): Promise<DomainRoute> {
    return this.read(principal, projectId, async reader => {
      const domain = required(await reader.getBusinessDomain(domainId), "Business domain");
      const role = domain.roleId ? await reader.getRole(domain.roleId) : null;
      const base = { domain, role, link: null, session: null, automaticStart: false as const };
      if (domain.state !== "active" || !domain.roleId) return { ...base, status: "unassigned" as const };
      if (!role || !await takesNewWork(role, reader)) return { ...base, status: "role-unavailable" as const };
      const allLinks = await reader.listHostLinks(role.id);
      const links = allLinks.filter(link => link.state !== "revoked");
      const revokedOwnedSessions = new Set(allLinks.filter(link => link.state === "revoked" && link.host.kind === "owned")
        .map(link => (link.host as {kind:"owned";sessionId:string}).sessionId));
      const bindings = await reader.listSessionBindings(role.id);
      for (const link of links.filter(item => item.host.kind === "owned" && item.state === "verified")) {
        const sessionId = (link.host as {kind:"owned";sessionId:string}).sessionId;
        const session = await reader.getRuntimeSession(sessionId);
        if (session?.projectId === projectId && session.roleId === role.id && session.state === "ready" &&
          session.nativeThreadId && bindings.some(binding => binding.sessionId === session.id))
          return { domain, role, link, session, status: "owned-ready", automaticStart: false };
      }
      // Existing formal Role bindings predate host links and remain authoritative owned hosts.
      for (const binding of [...bindings].reverse()) {
        if (revokedOwnedSessions.has(binding.sessionId)) continue;
        const session = await reader.getRuntimeSession(binding.sessionId);
        if (session?.projectId === projectId && session.roleId === role.id && session.state === "ready" && session.nativeThreadId)
          return { domain, role, link: null, session, status: "owned-ready", automaticStart: false };
      }
      const external = links.find((item: HostLink) => item.host.kind === "external" && item.state === "verified" &&
        item.verifiedCapabilities.includes("manual-claim"));
      if (external) return { ...base, link: external, status: "external-manual" };
      return { ...base, link: links[0] ?? null, status: links.length ? "host-unverified" : "unlinked" };
    });
  }
  getSchedule(principal: Principal, projectId: string, scheduleId: string) { return this.read(principal, projectId, async reader => required(await reader.getSchedule(scheduleId), "Schedule")); }
  listSchedules(principal: Principal, projectId: string) { return this.read(principal, projectId, reader => reader.listSchedules()); }
  listScheduleRevisions(principal: Principal, projectId: string, scheduleId: string) { return this.read(principal, projectId, async reader => { required(await reader.getSchedule(scheduleId), "Schedule"); return reader.listScheduleRevisions(scheduleId); }); }
  listScheduleOccurrences(principal: Principal, projectId: string, scheduleId: string) { return this.read(principal, projectId, async reader => { required(await reader.getSchedule(scheduleId), "Schedule"); return reader.listOccurrences(scheduleId); }); }
  /** 例行健康: every schedule and timed series of the project in one read (no per-routine reads); read-only and derived. */
  getRoutineHealth(principal: Principal, projectId: string): Promise<import("@evoloop/contracts/routine-health").RoutineHealth> {
    return this.read(principal, projectId, async reader => {
      if (!reader.scheduleHealth) throw new DomainError("CAPABILITY_UNAVAILABLE", "Routine health reads are not configured");
      const [schedules, facts] = await Promise.all([reader.listSchedules(), reader.scheduleHealth.scheduleHealthFacts()]);
      const series: import("@evoloop/contracts/task-timing").TaskTimingSeriesSummary[] = [];
      let cursor: string | undefined, complete = true;
      // At most 500 timed series in one answer; past that the answer says it is not whole.
      for (let page = 0; reader.taskTiming; page++) {
        const read = await reader.taskTiming.list(100, cursor);
        series.push(...read.items);
        if (!read.nextCursor) break;
        if (page >= 4) { complete = false; break; }
        cursor = read.nextCursor;
      }
      return buildRoutineHealth({ projectId, schedules, facts, series, now: new Date().toISOString(), complete });
    });
  }
  /**
   * 分工检查: the team's records against the growth rules (DEC-038, DEC-055) in one read; read-only and derived. `excludeSessionIds` names the
   * Sessions a managed loop created for itself, which the rules do not cover.
   */
  getStaffingCheck(principal: Principal, projectId: string, options: { idleDays?: number; excludeSessionIds?: Iterable<string> } = {}): Promise<import("@evoloop/contracts/staffing").StaffingCheck> {
    return this.read(principal, projectId, async reader => {
      if (!reader.staffing) throw new DomainError("CAPABILITY_UNAVAILABLE", "Staffing reads are not configured");
      const facts = await reader.staffing.staffingFacts();
      const excludeSessionIds = new Set(options.excludeSessionIds);
      const latest = latestBusinessAddition(facts, excludeSessionIds);
      const reviews = latest ? await reader.staffing.reviewEvidence(latest.sessionId) : [];
      return buildStaffingCheck({ projectId, facts, now: new Date().toISOString(), ...options, excludeSessionIds }, latest, reviews);
    });
  }
  getScheduleDispatchPolicy(principal: Principal, projectId: string, scheduleId: string) {
    return this.read(principal, projectId, async reader => {
      required(await reader.getSchedule(scheduleId), "Schedule");
      if (!reader.scheduleDispatch) throw new DomainError("CAPABILITY_UNAVAILABLE", "Scheduled direct-dispatch reads are not configured");
      return reader.scheduleDispatch.getDispatchPolicy(scheduleId);
    });
  }
  listScheduleDispatches(principal: Principal, projectId: string, scheduleId: string, limit = 50, cursor?: string) {
    return this.read(principal, projectId, async reader => {
      required(await reader.getSchedule(scheduleId), "Schedule");
      if (!reader.scheduleDispatch) throw new DomainError("CAPABILITY_UNAVAILABLE", "Scheduled direct-dispatch reads are not configured");
      return reader.scheduleDispatch.listDispatches(scheduleId, pageLimit(limit), cursor);
    });
  }
  getRoleDirectDispatchList(principal: Principal, projectId: string, roleId: string) {
    return this.read(principal, projectId, async reader => {
      required(await reader.getRole(roleId), "Role");
      if (!reader.scheduleDispatch) throw new DomainError("CAPABILITY_UNAVAILABLE", "Scheduled direct-dispatch reads are not configured");
      return reader.scheduleDispatch.getDirectList(roleId);
    });
  }
  getDocumentPayloadRevision(principal: Principal, projectId: string, documentId: string, revisionId: string) { return this.read(principal, projectId, async reader => required(await reader.getDocumentPayloadRevision(documentId, revisionId), "Document payload revision")); }
  listDocumentAssets(principal: Principal, projectId: string, documentId: string, revisionId: string) { return this.read(principal, projectId, async reader => { required(await reader.getDocumentPayloadRevision(documentId, revisionId), "Document payload revision"); return reader.listDocumentAssets(documentId, revisionId); }); }
  getRegisteredBlob(principal: Principal, projectId: string, blobId: string) { return this.read(principal, projectId, async reader => required(await reader.getRegisteredBlob(blobId), "Registered blob")); }
  getGitSourceRef(principal: Principal, projectId: string, refId: string) { return this.read(principal, projectId, async reader => required(await reader.getGitSourceRef(refId), "Git source reference")); }
}
