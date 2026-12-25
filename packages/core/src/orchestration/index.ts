import { hasDecisionAuthority, hasPermission, isProjectMember, type Operation, type OutboxEvent, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { applyRole, RoleRuleError } from "../roles/index.js";
import type { DelegationTemplate, LoopPolicyRevision, RuntimeRoleBinding } from "@evoloop/contracts/division";
import { orchestrationCommandSchema } from "@evoloop/contracts/orchestration";
import { ArtifactReferenceError, parseArtifactReference } from "@evoloop/contracts/artifact-reference";
import type { OrchestrationCommand, OrchestrationDispatch, OrchestrationEvent, OrchestrationInbox, OrchestrationLoop, OrchestrationResult, OrchestrationRunFact, OrchestrationSourceFact, OrchestrationStore, OrchestrationSubmission, OrchestrationTaskFact, OrchestrationTransaction, OrchestrationWorkerDecision, StudyMaterialDeclaration, StudyMaterialItem } from "@evoloop/contracts/orchestration";

export class OrchestrationError extends Error {
  constructor(public readonly code: string, message: string, public readonly currentVersion?: number) { super(message); this.name = "OrchestrationError"; }
}
export interface OrchestrationDependencies { store: OrchestrationStore; now(): string; nextId(): string; hash(value: string): string;
  /** Task 3797cbdd: throws a DomainError when a report original lacks “下次同类工作先要知道的事”; sealing writes the delivery without the command entry, so worker.submit asks here. */
  checkDeliveryReport?(projectId: string, contentHash: string): Promise<void>;
  /** Throws when the Task asks for more pieces than this entry can bring: a managed worker names one, so it is told now and not when its Run is over. */
  checkDeliveryParts?(projectId: string, taskId: string, delivery: { artifactRef: string; artifactRevision: string; technicalResult: string }): Promise<void>;
  getDelegationTemplate?(projectId: string, templateId: string): Promise<{template: DelegationTemplate; hash: string} | null>;
  getWorkerScope?(actorId: string): Promise<{projectId: string; loopId: string; taskId: string; runId: string; roleId: string; kind: string} | null>;
  getTrialController?(projectId: string, actorId: string): Promise<Principal | null>;
  verifyProposalMaterial?(principal: Principal, projectId: string, documentId: string, revisionId: string, hash: string): Promise<boolean>;
  canReadDivisionMaterial?(actorId: string, documentId: string, revisionId: string): Promise<boolean>;
  canReadStudySourceRun?(principal: Principal, projectId: string, runId: string): Promise<boolean>;
  hasCurrentStudyReviewer?(projectId: string, actorId: string): Promise<boolean>;
}
const fail = (code: string, message: string, currentVersion?: number): never => { throw new OrchestrationError(code, message, currentVersion); };
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const cursorAfter = (a: { createdAtUtc: string; eventId: string }, b: { createdAtUtc: string; eventId: string | null }): boolean => Date.parse(a.createdAtUtc) > Date.parse(b.createdAtUtc) || (Date.parse(a.createdAtUtc) === Date.parse(b.createdAtUtc) && a.eventId > (b.eventId ?? ""));
const activeCapacity = new Set(["claimed", "dispatching", "accepted", "unknown"]);
const scheduleIdFor = (hash: (value: string) => string, value: string): string => {
  const hex = hash(value);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const studyIntentId = (hash: (value: string) => string, ...parts: string[]): string => {
  const hex = hash(JSON.stringify(parts));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const sameStudyItem=(a:StudyMaterialItem,b:StudyMaterialItem)=>a.sourceDecisionId===b.sourceDecisionId &&
  a.sourceSlotId===b.sourceSlotId && a.runId===b.runId &&
  a.targetTaskRevisionId===b.targetTaskRevisionId && a.inputHash===b.inputHash;
/** Worker-side lifecycle stays with the Session class; Loop, division and recovery controls belong to management. */
const sessionCommands = new Set<OrchestrationCommand["type"]>([
  "inbox.accept", "inbox.ack", "inbox.dispose",
  "dispatch.claim", "dispatch.reclaim", "dispatch.request", "dispatch.resolve", "dispatch.start",
  "division.ackHandoff", "division.consume", "division.confirmTransfer", "division.decide",
  "worker.beginSeal", "worker.decision", "worker.finishSeal", "worker.outcome", "worker.reconcileSeal", "worker.submit",
]);
const commandPermission = (command: OrchestrationCommand): "management" | "session" =>
  sessionCommands.has(command.type) ? "session" : "management";

/** Only persists orchestration decisions. WorkflowService remains the sole Task/Run/Delivery writer. */
export class OrchestrationService {
  constructor(private readonly deps: OrchestrationDependencies) {}

  async execute(principal: Principal, input: OrchestrationCommand): Promise<OrchestrationResult> {
    const parsed = orchestrationCommandSchema.safeParse(input);
    if (!parsed.success) return fail("INVALID_COMMAND", parsed.error.message);
    const command = parsed.data;
    const permission = commandPermission(command);
    if (!hasPermission(principal, command.projectId, permission)) return fail("FORBIDDEN", `project ${permission} permission required`);
    if ((command.type === "loop.enroll" || command.type === "loop.state" || command.type === "loop.extendBudget" || command.type === "loop.resumeWaiting" || command.type === "loop.studyMaterial.declare" || command.type === "loop.studyMaterial.revoke" || command.type === "division.revoke" || command.type === "division.consume" || command.type === "division.confirmTransfer" || command.type === "dispatch.reconcile" || command.type === "dispatch.gap" || command.type === "worker.beginSeal" || command.type === "worker.finishSeal" || command.type === "worker.reconcileSeal") &&
      !hasDecisionAuthority(principal, command.projectId, permission)) return fail("FORBIDDEN", "loop policy requires decision authority");
    if ((command.type === "loop.extendBudget" || command.type === "loop.resumeWaiting" || command.type === "loop.studyMaterial.declare" || command.type === "loop.studyMaterial.revoke" || command.type === "division.consume" || command.type === "division.confirmTransfer") && principal.actorId.startsWith("worker-")) return fail("FORBIDDEN", "runtime worker cannot change a Loop's study authority");
    const now = this.deps.now();
    if (!Number.isFinite(Date.parse(now)) || !now.endsWith("Z")) return fail("INVALID_TIME", "clock must return UTC time");
    return this.deps.store.transaction(command.projectId, async tx => {
      // Authorize before journal replay: a revoked actor cannot replay a former operation.
      await this.authorize(tx, principal, command);
      const hash = this.deps.hash(canonical(command));
      const prior = await tx.getOperation(command.operationId);
      if (prior) {
        if (prior.projectId !== command.projectId || prior.actorId !== principal.actorId || prior.commandHash !== hash) return fail("OPERATION_CONFLICT", "operation ID belongs to a different intent");
        return { ...prior.result, replayed: true };
      }
      const result = await this.apply(tx, principal, command, now);
      await tx.insertOperation({ projectId: command.projectId, id: command.operationId, actorId: principal.actorId, commandHash: hash, result, createdAtUtc: now });
      return result;
    });
  }

  async getOperation(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, async reader => { const operation = await reader.getOperation(id); if (operation && operation.actorId !== principal.actorId) return fail("FORBIDDEN", "operation belongs to another actor"); return operation; }); }
  async getInbox(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getInbox(id)); }
  async getDispatch(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getDispatch(id)); }
  async getLoop(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getLoop(id)); }
  async getStudyDeclaration(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getStudyDeclaration(id)); }
  async getPolicy(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getPolicy(id)); }
  async getBinding(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getBinding(id)); }
  async getDivisionDecisionFact(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getDivisionDecisionFact(id)); }
  async listLoops(principal: Principal, projectId: string, limit = 50, cursor?: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.listLoops(this.limit(limit), cursor)); }
  async listInbox(principal: Principal, projectId: string, loopId: string, limit = 50, cursor?: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.listInbox(loopId, this.limit(limit), cursor)); }
  async listDispatches(principal: Principal, projectId: string, loopId: string, limit = 50, cursor?: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.listDispatches(loopId, this.limit(limit), cursor)); }
  async getSubmission(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getSubmission(id)); }
  async getDecision(principal: Principal, projectId: string, id: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.getDecision(id)); }
  async getSubmissionForDispatch(principal: Principal, projectId: string, dispatchId: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.findSubmissionByDispatch(dispatchId)); }
  async getDecisionForDispatch(principal: Principal, projectId: string, dispatchId: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.findDecisionByDispatch(dispatchId)); }
  async listSubmissions(principal: Principal, projectId: string, loopId: string, limit = 50, cursor?: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.listSubmissions(loopId, this.limit(limit), cursor)); }
  async listEvents(principal: Principal, projectId: string, loopId: string, limit = 50, cursor?: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.listEvents(loopId, this.limit(limit), cursor)); }
  async listSourceFacts(principal: Principal, projectId: string, loopId: string, limit = 50, cursor?: string) { this.readable(principal, projectId); return this.deps.store.read(projectId, reader => reader.listSourceFacts(loopId, this.limit(limit), cursor)); }
  private readable(principal: Principal, projectId: string) { if (!isProjectMember(principal, projectId)) return fail("FORBIDDEN", "project membership required"); }
  private limit(n: number) { if (!Number.isInteger(n) || n < 1 || n > 100) return fail("INVALID_PAGE", "page limit must be 1–100"); return n; }

  private async authorize(tx: OrchestrationTransaction, principal: Principal, command: OrchestrationCommand): Promise<void> {
    if (command.type === "division.decide") {
      const workerScope = await this.divisionWorkerScope(principal);
      const loop = await tx.getLoop(command.loopId);
      if (workerScope && (!loop || workerScope.projectId !== command.projectId || workerScope.loopId !== loop.id ||
        workerScope.roleId !== loop.cognitiveRoleId || workerScope.kind !== "cognition"))
        return fail("FORBIDDEN", "worker must be the current Loop cognition Role");
      if (command.choice === "method") {
        if (!loop || (!workerScope && !hasDecisionAuthority(principal, command.projectId, "management") &&
          !(await tx.canActAsRole(principal.actorId, loop.cognitiveRoleId))))
          return fail("FORBIDDEN", "method decision requires cognition Role or reviewer");
      } else {
        if (!command.templateId || !command.templateRevision || !command.templateHash) return fail("TEMPLATE_REQUIRED", "explicit delegation template required");
        const found = await this.deps.getDelegationTemplate?.(command.projectId, command.templateId);
        if (!found || found.hash !== command.templateHash || found.template.revision !== command.templateRevision ||
          !(workerScope ? !!loop && found.template.cognitionRoleIds.includes(loop.cognitiveRoleId) :
            found.template.decisionActorIds.includes(principal.actorId)) ||
          Date.parse(found.template.expiresAtUtc) <= Date.parse(this.deps.now()))
          return fail("DELEGATION_DENIED", "current delegation template does not authorize the actor");
      }
      return;
    }
    if (command.type === "loop.extendBudget") {
      const loop=await tx.getLoop(command.loopId);
      if (!loop || loop.projectId!==command.projectId || loop.enrolledBy!==principal.actorId)
        return fail("FORBIDDEN","only the enrolling Loop controller may extend its budget");
      return;
    }
    if (command.type === "loop.enroll" || command.type === "loop.state" || command.type === "loop.resumeWaiting" || command.type === "loop.studyMaterial.declare" || command.type === "loop.studyMaterial.revoke" || command.type === "division.revoke" || command.type === "division.consume" || command.type === "division.confirmTransfer" || command.type === "dispatch.reconcile" || command.type === "dispatch.gap" || command.type === "worker.beginSeal" || command.type === "worker.finishSeal" || command.type === "worker.reconcileSeal" ||
      (command.type === "worker.outcome" && hasDecisionAuthority(principal, command.projectId, "session")) ||
      (command.type === "dispatch.resolve" && command.result === "unknown" && hasDecisionAuthority(principal, command.projectId, "management"))) return;
    let loop: OrchestrationLoop | null = null;
    let dispatch: OrchestrationDispatch | null = null;
    if (command.type === "inbox.accept") loop = await tx.getLoop(command.loopId);
    else if (command.type === "inbox.ack" || command.type === "inbox.dispose" || command.type === "dispatch.request") {
      const inbox = await tx.getInbox(command.inboxId);
      if (!inbox) return fail("NOT_FOUND", "inbox item not found");
      loop = await tx.getLoop(inbox.loopId);
    } else {
      dispatch = await tx.getDispatch(command.dispatchId);
      if (!dispatch) return fail("NOT_FOUND", "dispatch not found");
      loop = await tx.getLoop(dispatch.loopId);
    }
    if (!loop || loop.projectId !== command.projectId) return fail("NOT_FOUND", "loop not found in project");
    const roleId = dispatch ? dispatch.recipientRoleId : loop.cognitiveRoleId;
    if (command.type === "division.ackHandoff") {
      const scope = await this.deps.getWorkerScope?.(principal.actorId);
      if (!principal.actorId.startsWith("worker-") || !dispatch?.bindingId || !scope ||
        scope.kind !== "business" || scope.projectId !== command.projectId ||
        scope.loopId !== loop.id || scope.roleId !== dispatch.recipientRoleId ||
        scope.taskId !== dispatch.taskId || scope.runId !== command.runId)
        return fail("FORBIDDEN", "handoff receipt requires the receiving brokered worker and exact Run");
      return;
    }
    if (dispatch?.bindingId && ["dispatch.claim", "dispatch.reclaim", "dispatch.start", "dispatch.resolve"].includes(command.type)) {
      const binding = await tx.getBinding(dispatch.bindingId);
      if (!binding || binding.actorId !== principal.actorId || binding.roleId !== dispatch.recipientRoleId ||
        binding.authorizationScopeId !== dispatch.authorizationScopeId ||
        binding.loopId !== loop.id || binding.projectId !== command.projectId)
        return fail("FORBIDDEN", "dynamic child requires its exact controller binding");
      return;
    }
    if (dispatch?.bindingId && (command.type === "worker.submit" || command.type === "worker.decision")) {
      const scope = await this.deps.getWorkerScope?.(principal.actorId);
      if (!principal.actorId.startsWith("worker-") || !scope || scope.kind !== "business" ||
        scope.projectId !== command.projectId || scope.loopId !== loop.id ||
        scope.roleId !== dispatch.recipientRoleId || scope.taskId !== dispatch.taskId ||
        scope.runId !== command.runId) return fail("FORBIDDEN", "dynamic outcome requires its exact receiving worker");
      return;
    }
    if (command.type === "worker.decision" && principal.actorId.startsWith("worker-")) {
      const scope = await this.deps.getWorkerScope?.(principal.actorId);
      if (!scope || scope.projectId !== command.projectId || scope.loopId !== loop.id ||
        scope.roleId !== roleId || scope.taskId !== dispatch?.taskId || scope.runId !== command.runId ||
        (command.divisionDecisionId && scope.kind !== "cognition"))
        return fail("FORBIDDEN", "worker decision must use its brokered Dispatch and Run");
    }
    if (!(await tx.canActAsRole(principal.actorId, roleId))) return fail("FORBIDDEN", "actor is not bound to the required role");
  }

  private async divisionWorkerScope(principal: Principal) {
    if (!principal.actorId.startsWith("worker-")) return null;
    const identity = await this.deps.getWorkerScope?.(principal.actorId);
    if (!identity || identity.kind !== "cognition") return fail("FORBIDDEN", "current cognition worker credential required");
    return identity;
  }

  private async apply(tx: OrchestrationTransaction, principal: Principal, command: OrchestrationCommand, now: string): Promise<OrchestrationResult> {
    const event = async (loopId: string, entityType: OrchestrationEvent["entityType"], entityId: string, kind: string, detail: Record<string, unknown> = {}, eventId = this.deps.nextId()) => tx.appendEvent({ projectId: command.projectId, id: eventId, loopId, entityType, entityId, operationId: command.operationId, kind, actorId: principal.actorId, detail, createdAtUtc: now });
    const result = (entityType: OrchestrationResult["entityType"], entityId: string, version: number): OrchestrationResult => ({ entityType, entityId, version, replayed: false });
    if (command.type === "loop.enroll") {
      if (command.maxConcurrent > command.maxRuns) return fail("INVALID_POLICY", "maxConcurrent cannot exceed maxRuns");
      if (new Set(command.allowedBusinessRoleIds).size !== command.allowedBusinessRoleIds.length) return fail("INVALID_POLICY", "business roles must be unique");
      if (command.allowedBusinessRoleIds.includes(command.cognitiveRoleId)) return fail("INVALID_POLICY", "cognitive role must differ from worker roles");
      const goal = await tx.getGoalFact(command.goalId);
      if (!goal || goal.projectId !== command.projectId) return fail("GOAL_NOT_FOUND", "goal not found in project");
      if (command.stageId) {
        const stage = await tx.getStageFact(command.stageId);
        if (!stage || stage.projectId !== command.projectId || stage.goalId !== goal.id || stage.state !== "active") return fail("STAGE_NOT_ACTIVE", "stage must be active under this goal");
      }
      if (Date.parse(command.sourceAfter.createdAtUtc) > Date.parse(now)) return fail("INVALID_CURSOR", "source cursor cannot be in the future");
      if (command.sourceAfter.eventId) {
        const source = await tx.getSourceFact(command.sourceAfter.eventId);
        if (!source || source.projectId !== command.projectId || Date.parse(source.createdAtUtc) !== Date.parse(command.sourceAfter.createdAtUtc)) return fail("INVALID_CURSOR", "source cursor must match a verified project event");
      }
      if (await tx.getLoop(command.loopId)) return fail("ALREADY_EXISTS", "loop ID already enrolled");
      const bootstrapEventId = this.deps.nextId();
      const policyId = this.deps.nextId();
      const loop: OrchestrationLoop = { projectId: command.projectId, id: command.loopId, version: 1, goalId: goal.id, stageId: command.stageId, bootstrapEventId, cognitiveRoleId: command.cognitiveRoleId, allowedBusinessRoleIds: command.allowedBusinessRoleIds, sourceAfter: command.sourceAfter, maxRuns: command.maxRuns, maxConcurrent: command.maxConcurrent, dispatchCount: 0, state: command.initialState ?? "active", enrolledBy: principal.actorId, createdAtUtc: now, updatedAtUtc: now, currentPolicyRevisionId: policyId, currentStudyDeclarationId: null };
      await tx.insertLoop(loop);
      await tx.insertPolicy({ projectId: command.projectId, id: policyId, loopId: loop.id, version: 1, previousId: null, allowedBusinessRoleIds: [...command.allowedBusinessRoleIds], bindingByRole: {}, changedBindingId: null, decisionOperationId: null, actorId: principal.actorId, createdAtUtc: now });
      await event(loop.id, "loop", loop.id, "loop.enrolled", { goalId: loop.goalId, stageId: loop.stageId, sourceAfter: loop.sourceAfter, policyRevisionId: policyId,
        ...(command.initialState ? { initialState: command.initialState } : {}) }, bootstrapEventId);
      return result("loop", loop.id, 1);
    }
    if (command.type === "loop.studyMaterial.declare") {
      const loop = await this.loop(tx, command.loopId, command.projectId);
      if (loop.state === "stopped") return fail("LOOP_STOPPED", "stopped loop cannot accept study material");
      this.version(loop.version, command.expectedLoopVersion);
      if (!isProjectMember(principal, loop.projectId) ||
        !await this.deps.hasCurrentStudyReviewer?.(loop.projectId, principal.actorId) || !loop.stageId ||
        new Set(command.sourceDecisionIds).size !== command.sourceDecisionIds.length ||
        loop.currentStudyDeclarationId || await tx.getStudyDeclaration(command.declarationId))
        return fail("STUDY_DECLARATION_DENIED", "one new bounded declaration and project read authority are required");
      const stage = await tx.getStageFact(loop.stageId);
      const controller = await this.deps.getTrialController?.(loop.projectId, command.controllerActorId);
      if (!stage || stage.goalId !== loop.goalId || stage.state !== "active" ||
        !controller || controller.actorId !== command.controllerActorId ||
        !hasPermission(controller, loop.projectId, "management"))
        return fail("STUDY_DECLARATION_DENIED", "active Goal Stage and configured controller are required");
      const items = await tx.resolveStudySource(command.sourceTaskId, command.sourceTaskRevisionId,
        command.sourceDecisionIds);
      if (!items || items.length !== command.sourceDecisionIds.length ||
        !(await Promise.all(items.map(item => this.deps.canReadStudySourceRun?.(principal, loop.projectId, item.runId)))).every(Boolean))
        return fail("STUDY_SOURCE_UNAVAILABLE", "each declared current Run reference must remain readable under its own grant");
      const declaration: StudyMaterialDeclaration = { projectId: loop.projectId, id: command.declarationId,
        loopId: loop.id, goalId: loop.goalId, stageId: loop.stageId,
        sourceTaskId: command.sourceTaskId, sourceTaskRevisionId: command.sourceTaskRevisionId,
        items, actorId: principal.actorId, controllerActorId: command.controllerActorId,
        reason: command.reason, operationId: command.operationId, createdAtUtc: now };
      await tx.updateLoop({ ...loop, version: loop.version + 1,
        currentStudyDeclarationId: declaration.id, updatedAtUtc: now }, loop.version);
      await event(loop.id, "decision", declaration.id, "loop.studyMaterial.declared", { declaration, command });
      return result("decision", declaration.id, 1);
    }
    if (command.type === "loop.studyMaterial.revoke") {
      const loop = await this.loop(tx, command.loopId, command.projectId);
      this.version(loop.version, command.expectedLoopVersion);
      if (loop.currentStudyDeclarationId !== command.declarationId ||
        !await tx.getStudyDeclaration(command.declarationId))
        return fail("STUDY_DECLARATION_CHANGED", "current study declaration is unavailable");
      const next = { ...loop, version: loop.version + 1, currentStudyDeclarationId: null,
        updatedAtUtc: now };
      await tx.updateLoop(next, loop.version);
      await event(loop.id, "decision", command.declarationId, "loop.studyMaterial.revoked", {
        declarationId: command.declarationId, reason: command.reason });
      return result("loop", loop.id, next.version);
    }
    if (command.type === "division.decide") {
      const loop = await this.loop(tx, command.loopId, command.projectId);
      const workerScope = await this.divisionWorkerScope(principal);
      this.active(loop); this.version(loop.version, command.expectedLoopVersion);
      if (command.choice === "method" && !workerScope && !hasDecisionAuthority(principal, command.projectId, "management") &&
        !(await tx.canActAsRole(principal.actorId, loop.cognitiveRoleId)))
        return fail("FORBIDDEN", "method decision requires cognition Role or reviewer");
      if (!loop.currentPolicyRevisionId) return fail("POLICY_MISSING", "Loop policy revision required");
      const current = await tx.getPolicy(loop.currentPolicyRevisionId);
      if (!current || current.loopId !== loop.id) return fail("POLICY_MISSING", "current Loop policy unavailable");
      const parent = await tx.getDispatch(command.parentDispatchId);
      if (!parent || parent.loopId !== loop.id || parent.sourceEventId !== command.sourceEventId ||
        parent.recipientRoleId !== loop.cognitiveRoleId || !parent.runtimeRunId || parent.state !== "accepted")
        return fail("INVALID_CAUSALITY", "same-source cognition parent required");
      const parentRun = await tx.getRunFact(parent.runtimeRunId);
      if (!parentRun || parentRun.taskId !== parent.taskId || !["requested", "dispatching", "running"].includes(parentRun.state))
        return fail("PARENT_NOT_READY", "cognition parent Run must still be active");
      if (workerScope && (workerScope.projectId !== loop.projectId || workerScope.loopId !== loop.id ||
        workerScope.roleId !== loop.cognitiveRoleId || workerScope.taskId !== parent.taskId ||
        workerScope.runId !== parentRun.id)) return fail("FORBIDDEN", "brokered cognition worker does not own this parent Run");
      if (await tx.findDecisionByDispatch(parent.id)) return fail("PARENT_DECIDED", "cognition parent already signed a terminal choice");
      if (await tx.findDivisionDecisionForParent(parent.id) || await tx.hasChildDispatch(parent.id))
        return fail("ALREADY_EXISTS", "cognition parent already has a division intent or child request");
      const source = await tx.getSourceFact(command.sourceEventId);
      if (!source || source.projectId !== loop.projectId) return fail("SOURCE_UNAVAILABLE", "fixed source unavailable");
      const material = await tx.getDocumentRevisionFact(command.documentId, command.documentRevisionId);
      if (!material || material.contentHash !== command.documentContentHash) return fail("MATERIAL_CHANGED", "fixed Document revision/hash required");
      // A new division binding cannot authorize the material used to justify its own creation.
      if (workerScope && !await this.deps.canReadDivisionMaterial?.(principal.actorId, command.documentId, command.documentRevisionId))
        return fail("MATERIAL_FORBIDDEN", "cognition worker must already be able to read the fixed material");
      const task = await tx.getTaskFact(command.firstTaskId);
      if (!task || task.projectId !== loop.projectId || task.version !== command.expectedFirstTaskVersion ||
        !["todo", "in_progress"].includes(task.state) || task.goalId !== loop.goalId ||
        (loop.stageId !== null && task.stageId !== loop.stageId)) return fail("TASK_CHANGED", "first Task and Loop scope must match");
      if (await tx.hasDivisionDecision(loop.id, command.sourceEventId, task.id)) return fail("ALREADY_EXISTS", "source and first Task already have a division decision");
      if (command.choice === "method") {
        if (command.templateId || command.templateRevision || command.templateHash || command.roleId !== task.ownerRoleId || command.proposedRole || command.expectedFirstTaskOwner)
          return fail("INVALID_POLICY", "method choice cannot allocate authority or alter Task owner");
        await event(loop.id, "decision", command.decisionId, "division.decided", { choice: command.choice, sourceEventId: source.id, parentDispatchId: parent.id, documentId: command.documentId, documentRevisionId: command.documentRevisionId, documentContentHash: command.documentContentHash, firstTaskId: task.id, firstTaskVersion: task.version, roleId: command.roleId, reason: command.reason });
        return result("decision", command.decisionId, 1);
      }
      if (!command.templateId || !command.templateRevision || !command.templateHash) return fail("TEMPLATE_REQUIRED", "explicit delegation template required");
      const found = await this.deps.getDelegationTemplate?.(loop.projectId, command.templateId);
      const template = found?.template;
      if (!template || found.hash !== command.templateHash || template.revision !== command.templateRevision ||
        template.projectId !== loop.projectId || template.goalId !== loop.goalId || template.loopId !== loop.id ||
        template.firstTaskId !== task.id || !(workerScope ? template.cognitionRoleIds.includes(loop.cognitiveRoleId) :
          template.decisionActorIds.includes(principal.actorId)) ||
        !template.allowedChoices.includes(command.choice) || Date.parse(template.expiresAtUtc) <= Date.parse(now))
        return fail("DELEGATION_DENIED", "current exact delegation template does not authorize this decision");
      if(template.sandbox!=="danger-full-access"||template.approvalPolicy!=="never"||!template.networkAccess)
        return fail("FULL_EXECUTION_REQUIRED","Publish a full execution template revision before creating a runtime binding");
      if (command.choice === "new-role") {
        if (!template.newRoleAllocation || template.existingRoleIds.includes(command.roleId) ||
          current.allowedBusinessRoleIds.includes(command.roleId) ||
          await tx.countNewRoleAllocations(template.id, template.revision) >= template.newRoleAllocation.maxTotal)
          return fail("DELEGATION_DENIED", "new Role allocation limit or boundary exceeded");
      } else if (!template.existingRoleIds.includes(command.roleId))
        return fail("DELEGATION_DENIED", "existing Role is outside delegated set");
      if (command.proposedRole) {
        const creation = template.newRoleAllocation?.creation;
        if (command.choice !== "new-role" || !creation?.allowProposeAndAcceptTrial ||
          !command.expectedFirstTaskOwner || task.ownerRoleId !== command.expectedFirstTaskOwner ||
          command.proposedRole.firstTaskId !== task.id || task.state !== "todo" ||
          command.proposedRole.trialDays > creation.maxTrialDays ||
          Date.parse(command.proposedRole.reviewAtUtc) > Date.parse(template.expiresAtUtc) ||
          await tx.hasInFlightRunForTask(task.id))
          return fail("CREATION_DENIED", "new Role creation requires exact permitted trial, owner, idle todo Task and expiry");
        const stage = task.stageId ? await tx.getStageFact(task.stageId) : null;
        if (!stage || stage.projectId !== loop.projectId || stage.goalId !== loop.goalId || stage.state !== "active")
          return fail("STAGE_NOT_ACTIVE", "first Task must remain under the active Goal Stage before trial Role creation");
        const controller = await this.deps.getTrialController?.(loop.projectId, template.actorId);
        if (!controller || controller.actorId !== template.actorId || !controller.projectIds.includes(loop.projectId) ||
          !hasDecisionAuthority(controller, loop.projectId, "management"))
          return fail("CREATION_DENIED", "configured controller must hold project review authority");
        if (!await this.deps.verifyProposalMaterial?.(principal, loop.projectId, command.documentId,
          command.documentRevisionId, command.documentContentHash))
          return fail("MATERIAL_UNREADABLE", "researcher must be able to read the fixed original Document");
        if (await tx.roleTransaction().getRole(command.roleId))
          return fail("ROLE_ALREADY_EXISTS", "Role ID belongs to an earlier proposal; read its original operation");
        try {
          const proposeCommand = {type:"role.propose" as const,projectId:loop.projectId,
            operationId:scheduleIdFor(this.deps.hash,`${command.operationId}:role.propose`),
            roleId:command.roleId,proposal:command.proposedRole};
          const proposed = await applyRole(tx.roleTransaction(), principal, proposeCommand,
            {nowUtc:now,nextId:this.deps.nextId}, controller);
          await this.roleOperation(tx, principal, proposeCommand, proposed, now);
          const acceptCommand = {type:"role.decide" as const,projectId:loop.projectId,
            operationId:scheduleIdFor(this.deps.hash,`${command.operationId}:role.decide`),
            roleId:command.roleId,expectedVersion:1,
            decision:"accept-trial" as const,reason:`Trial accepted under delegation template ${template.id} revision ${template.revision}; researcher ${principal.actorId}; division operation ${command.operationId}`};
          const accepted = await applyRole(tx.roleTransaction(), controller, acceptCommand,
            {nowUtc:now,nextId:this.deps.nextId});
          await this.roleOperation(tx, controller, acceptCommand, accepted, now);
        } catch (error) {
          if (error instanceof RoleRuleError) return fail(error.code, error.message, error.currentVersion);
          throw error;
        }
      } else if (command.expectedFirstTaskOwner) return fail("INVALID_COMMAND", "owner baseline only applies to a proposed Role");
      const roleState = await tx.getRoleState(command.roleId);
      if (!roleState || !["trial", "active"].includes(roleState.state) || !roleState.accepted ||
        (command.choice === "new-role" && (roleState.state !== "trial" || roleState.firstTaskId !== task.id)))
        return fail("ROLE_NOT_ACCEPTED", "Role must have a formal accepted trial or active state");
      if (current.bindingByRole[command.roleId]) return fail("ALREADY_EXISTS", "Role already has a current dynamic binding");
      const binding: RuntimeRoleBinding = { projectId: loop.projectId, id: command.decisionId, loopId: loop.id, goalId: loop.goalId,
        choice: command.choice,
        roleId: command.roleId, actorId: template.actorId, authorizationScopeId: template.authorizationScopeId,
        decisionOperationId: command.operationId, sourceEventId: source.id, parentDispatchId: parent.id,
        firstTaskId: task.id, firstTaskVersion: task.version, documentId: command.documentId,
        documentRevisionId: command.documentRevisionId, documentContentHash: command.documentContentHash,
        template: { id: template.id, revision: template.revision, hash: found.hash }, grant: template,
        runtime: { cwd: template.cwd, model: template.model, sandbox: template.sandbox,
          networkAccess: template.networkAccess, approvalPolicy: template.approvalPolicy, expiresAtUtc: template.expiresAtUtc },
        decidedBy: principal.actorId, createdAtUtc: now };
      await tx.insertBinding(binding);
      const policy: LoopPolicyRevision = { projectId: loop.projectId, id: this.deps.nextId(), loopId: loop.id,
        version: current.version + 1, previousId: current.id,
        allowedBusinessRoleIds: [...new Set([...current.allowedBusinessRoleIds, command.roleId])],
        bindingByRole: { ...current.bindingByRole, [command.roleId]: binding.id },
        changedBindingId: binding.id, decisionOperationId: command.operationId, actorId: principal.actorId, createdAtUtc: now };
      await tx.insertPolicy(policy);
      await tx.updateLoop({ ...loop, version: loop.version + 1, allowedBusinessRoleIds: policy.allowedBusinessRoleIds,
        currentPolicyRevisionId: policy.id, updatedAtUtc: now }, loop.version);
      await event(loop.id, "binding", binding.id, "division.decided", { choice: command.choice, sourceEventId: source.id,
        parentDispatchId: parent.id, firstTaskId: task.id, firstTaskVersion: task.version, documentId: command.documentId,
        documentRevisionId: command.documentRevisionId, documentContentHash: command.documentContentHash,
        roleId: binding.roleId, template: binding.template, policyRevisionId: policy.id, reason: command.reason });
      return result("binding", binding.id, 1);
    }
    if (command.type === "division.revoke") {
      const loop = await this.loop(tx, command.loopId, command.projectId);
      this.version(loop.version, command.expectedLoopVersion);
      if (!loop.currentPolicyRevisionId) return fail("POLICY_MISSING", "current Loop policy unavailable");
      const current = await tx.getPolicy(loop.currentPolicyRevisionId), binding = await tx.getBinding(command.bindingId);
      if (!current || !binding || binding.loopId !== loop.id || current.bindingByRole[binding.roleId] !== binding.id)
        return fail("BINDING_NOT_CURRENT", "binding is not current for this Loop");
      const bindingByRole = { ...current.bindingByRole }; delete bindingByRole[binding.roleId];
      const staticRole = await this.initialPolicyContains(tx, current, binding.roleId);
      const allowedBusinessRoleIds = current.allowedBusinessRoleIds.filter(role => role !== binding.roleId || staticRole);
      const policy: LoopPolicyRevision = { projectId: loop.projectId, id: this.deps.nextId(), loopId: loop.id,
        version: current.version + 1, previousId: current.id, allowedBusinessRoleIds, bindingByRole,
        changedBindingId: binding.id, decisionOperationId: command.operationId, actorId: principal.actorId, createdAtUtc: now };
      await tx.insertPolicy(policy);
      await tx.updateLoop({ ...loop, version: loop.version + 1, allowedBusinessRoleIds,
        currentPolicyRevisionId: policy.id, updatedAtUtc: now }, loop.version);
      await event(loop.id, "binding", binding.id, "division.revoked", { policyRevisionId: policy.id, reason: command.reason });
      return result("binding", binding.id, 2);
    }
    if (command.type === "division.consume") {
      const loop = await this.loop(tx, command.loopId, command.projectId);
      this.active(loop); this.version(loop.version, command.expectedLoopVersion);
      if (!loop.currentPolicyRevisionId || loop.dispatchCount >= loop.maxRuns ||
        await tx.countCapacityUsed(loop.id) >= loop.maxConcurrent)
        return fail("CAPACITY_UNAVAILABLE", "current Loop policy, budget and capacity must allow the child Run");
      const policy = await tx.getPolicy(loop.currentPolicyRevisionId);
      const binding = await tx.getBinding(command.bindingId);
      const parent = await tx.getDispatch(command.parentDispatchId);
      const decision = await tx.getDecision(command.waitingDecisionId);
      if (!policy || policy.loopId !== loop.id || !binding || binding.projectId !== command.projectId ||
        binding.loopId !== loop.id || binding.goalId !== loop.goalId ||
        policy.bindingByRole[binding.roleId] !== binding.id ||
        !policy.allowedBusinessRoleIds.includes(binding.roleId) ||
        !parent || parent.projectId !== command.projectId || parent.loopId !== loop.id ||
        parent.id !== binding.parentDispatchId || parent.sourceEventId !== binding.sourceEventId ||
        parent.recipientRoleId !== loop.cognitiveRoleId || parent.purpose !== "cognition" ||
        parent.state !== "completed" || parent.outcome !== "waiting" || !parent.runtimeRunId ||
        !decision || decision.projectId !== command.projectId || decision.dispatchId !== parent.id ||
        decision.runId !== parent.runtimeRunId || decision.kind !== "waiting" ||
        decision.divisionDecisionId !== binding.id)
        return fail("INVALID_CAUSALITY", "current binding and final waiting choice must identify the same cognition parent");
      const run = await tx.getRunFact(parent.runtimeRunId);
      if (!run || run.projectId !== command.projectId || run.taskId !== parent.taskId || run.state !== "completed" ||
        await tx.findSubmissionByDispatch(parent.id) || await tx.hasChildDispatch(parent.id) ||
        await tx.hasWaitingResume(decision.id) ||
        await tx.hasUnsettledDispatchForSource(loop.id, parent.sourceEventId, parent.id))
        return fail("INVALID_CAUSALITY", "completed parent must have one unconsumed waiting path");
      const template = await this.deps.getDelegationTemplate?.(loop.projectId, binding.template.id);
      const role = await tx.getRoleState(binding.roleId);
      if (!template || template.hash !== binding.template.hash ||
        template.template.revision !== binding.template.revision ||
        Date.parse(template.template.expiresAtUtc) <= Date.parse(now) ||
        template.template.projectId !== loop.projectId || template.template.goalId !== loop.goalId ||
        template.template.loopId !== loop.id || template.template.firstTaskId !== binding.firstTaskId ||
        template.template.actorId !== principal.actorId ||
        template.template.authorizationScopeId !== binding.authorizationScopeId ||
        !role?.accepted || !["trial", "active"].includes(role.state))
        return fail("DELEGATION_DENIED", "current exact template and accepted Role are required for a new child");
      const task = await tx.getTaskFact(binding.firstTaskId);
      if (!task || task.projectId !== command.projectId || task.version !== binding.firstTaskVersion ||
        task.ownerRoleId === binding.roleId || task.goalId !== loop.goalId ||
        (loop.stageId !== null && task.stageId !== loop.stageId))
        return fail("TASK_CHANGED", "original first Task must retain its observed owner, version and Loop scope");
      if (task.state !== "todo") return fail("TASK_HANDOFF_REQUIRES_REOPEN", "in-progress first Task requires an explicit normal return to todo before transfer");
      if (await tx.hasInFlightRunForTask(task.id)) return fail("TASK_BUSY", "first Task has an active or unknown Run");
      const stage = task.stageId ? await tx.getStageFact(task.stageId) : null;
      if (!stage || stage.projectId !== loop.projectId || stage.goalId !== loop.goalId || stage.state !== "active")
        return fail("STAGE_NOT_ACTIVE", "first Task must remain under the active Goal Stage");
      if (await tx.getDispatch(command.dispatchId)) return fail("ALREADY_EXISTS", "child Dispatch ID already used");
      const inboxId = scheduleIdFor(this.deps.hash, `division-inbox:${binding.id}`);
      if (await tx.getInbox(inboxId) || await tx.findInbox(loop.id, parent.sourceEventId, loop.cognitiveRoleId, "next_action"))
        return fail("ALREADY_EXISTS", "division continuation cannot replace an existing next-action inbox");
      const inbox: OrchestrationInbox = { projectId: loop.projectId, id: inboxId, version: 1, loopId: loop.id,
        sourceEventId: parent.sourceEventId, recipientRoleId: loop.cognitiveRoleId, purpose: "next_action",
        state: "disposed", acknowledgedBy: decision.actorId, disposition: "dispatch", reason: command.reason,
        evidenceRef: `division:${binding.id}`, dispatchId: command.dispatchId, createdAtUtc: now, updatedAtUtc: now };
      const dispatch: OrchestrationDispatch = { projectId: loop.projectId, id: command.dispatchId,
        version: 1, loopId: loop.id, inboxId, sourceEventId: parent.sourceEventId, taskId: task.id,
        taskVersion: binding.firstTaskVersion, parentDispatchId: parent.id, recipientRoleId: binding.roleId,
        purpose: "division", authorizationScopeId: binding.authorizationScopeId, state: "pending",
        claimToken: null, leaseUntilUtc: null, runtimeRunId: null, outcome: null, deliveryId: null,
        evidenceRef: null, reason: command.reason, requestedBy: principal.actorId,
        createdAtUtc: now, updatedAtUtc: now, policyRevisionId: policy.id, bindingId: binding.id };
      await tx.insertInbox(inbox); await tx.insertDispatch(dispatch);
      await tx.updateLoop({ ...loop, version: loop.version + 1, dispatchCount: loop.dispatchCount + 1,
        updatedAtUtc: now }, loop.version);
      await event(loop.id, "dispatch", dispatch.id, "division.consumed", { bindingId: binding.id,
        waitingDecisionId: decision.id, parentDispatchId: parent.id, sourceEventId: parent.sourceEventId,
        firstTaskId: task.id, observedTaskVersion: binding.firstTaskVersion,
        policyRevisionId: policy.id });
      return result("dispatch", dispatch.id, 1);
    }
    if (command.type === "division.confirmTransfer") {
      const dispatch = await this.dispatch(tx, command.dispatchId, command.projectId);
      const loop = await this.loop(tx, dispatch.loopId, command.projectId);
      if (!dispatch.bindingId || dispatch.state !== "pending" ||
        await tx.hasDivisionTransferConfirmed(dispatch.id))
        return fail("HANDOFF_NOT_PENDING", "one unconfirmed dynamic child reservation is required");
      const binding = await tx.getBinding(dispatch.bindingId);
      if (!binding || binding.projectId !== command.projectId || binding.loopId !== loop.id ||
        binding.firstTaskId !== dispatch.taskId || binding.firstTaskVersion !== dispatch.taskVersion ||
        dispatch.parentDispatchId !== binding.parentDispatchId || dispatch.recipientRoleId !== binding.roleId ||
        dispatch.requestedBy !== principal.actorId || binding.actorId !== principal.actorId)
        return fail("INVALID_CAUSALITY", "child reservation and exact controller binding differ");
      const before = await tx.getTaskRevisionFact(binding.firstTaskId, binding.firstTaskVersion);
      const after = await tx.getTaskRevisionFact(binding.firstTaskId, command.transferredTaskVersion);
      const task = await tx.getTaskFact(binding.firstTaskId);
      const transfer = await tx.getWorkflowOperationFact(command.transferOperationId);
      if (!before || !after || !task || task.projectId !== command.projectId ||
        task.version !== command.transferredTaskVersion || task.state !== "todo" ||
        command.transferredTaskVersion !== binding.firstTaskVersion + 1 ||
        before.ownerRoleId === binding.roleId || after.ownerRoleId !== binding.roleId ||
        after.actorId !== principal.actorId || after.reason !== `division-transfer:${binding.id}` ||
        task.ownerRoleId !== binding.roleId || task.goalId !== loop.goalId ||
        (loop.stageId !== null && task.stageId !== loop.stageId) ||
        !transfer || transfer.projectId !== command.projectId || transfer.actorId !== principal.actorId ||
        transfer.commandType !== "task.update" || transfer.status !== "applied" ||
        transfer.resultRefId !== after.revisionId || transfer.resultVersion !== after.version)
        return fail("TASK_TRANSFER_UNCONFIRMED", "one journalled Task owner transfer must bridge the fixed child baseline");
      const next = { ...dispatch, version: dispatch.version + 1, taskVersion: command.transferredTaskVersion,
        updatedAtUtc: now };
      await tx.updateDispatch(next, dispatch.version);
      await event(loop.id, "dispatch", dispatch.id, "division.transferConfirmed", { bindingId: binding.id,
        transferOperationId: command.transferOperationId, observedTaskVersion: binding.firstTaskVersion,
        transferredTaskVersion: command.transferredTaskVersion, revisionId: after.revisionId });
      return result("dispatch", dispatch.id, next.version);
    }
    if (command.type === "loop.state") {
      const loop = await this.loop(tx, command.loopId, command.projectId);
      this.version(loop.version, command.expectedVersion);
      if (loop.state === "stopped") return fail("LOOP_STOPPED", "stopped loop cannot resume");
      if (loop.state === command.state) return fail("NO_CHANGE", "loop is already in that state");
      const next = { ...loop, state: command.state, version: loop.version + 1, updatedAtUtc: now };
      await tx.updateLoop(next, loop.version); await event(loop.id, "loop", loop.id, "loop.state", { state: next.state, reason: command.reason });
      return result("loop", loop.id, next.version);
    }
    if (command.type === "loop.extendBudget") {
      const loop=await this.loop(tx,command.loopId,command.projectId);
      this.version(loop.version,command.expectedLoopVersion);
      if (loop.state!=="paused") return fail("LOOP_NOT_PAUSED","budget extension requires a paused Loop");
      if (loop.maxRuns!==command.expectedMaxRuns || command.maxRuns!==loop.maxRuns+1)
        return fail("BUDGET_MISMATCH","budget extension must match the current maximum and add exactly one Run");
      if (await tx.hasOpenDispatch(loop.id))
        return fail("LOOP_BUSY","all dispatches and Runs must be settled before extending the budget");
      const next={...loop,maxRuns:command.maxRuns,version:loop.version+1,updatedAtUtc:now};
      await tx.updateLoop(next,loop.version);
      await event(loop.id,"loop",loop.id,"loop.budgetExtended",{
        expectedMaxRuns:command.expectedMaxRuns,maxRuns:next.maxRuns,
        evidenceRef:command.evidenceRef,reason:command.reason});
      return result("loop",loop.id,next.version);
    }
    if (command.type === "loop.resumeWaiting") {
      if (command.continuation && command.businessRecovery)
        return fail("INVALID_COMMAND", "waiting resume has one recovery mode");
      const loop = await this.loop(tx, command.loopId, command.projectId);
      this.version(loop.version, command.expectedLoopVersion);
      if (loop.state === "stopped") return fail("LOOP_STOPPED", "stopped loop cannot resume");
      if (!command.continuation && !command.businessRecovery) this.active(loop);
      if (!loop.stageId) return fail("STAGE_NOT_ACTIVE", "waiting resume requires an active enrolled Stage");
      const stage = await tx.getStageFact(loop.stageId);
      if (!stage || stage.projectId !== command.projectId || stage.goalId !== loop.goalId || stage.state !== "active")
        return fail("STAGE_NOT_ACTIVE", "waiting resume requires the same active enrolled Stage");
      if (loop.dispatchCount >= loop.maxRuns) return fail("BUDGET_EXHAUSTED", "loop has no remaining Run budget");
      const decision = await tx.getDecision(command.decisionId);
      const dispatch = await tx.getDispatch(command.dispatchId);
      if (!decision || !dispatch || decision.projectId !== command.projectId || dispatch.projectId !== command.projectId ||
        decision.dispatchId !== dispatch.id || dispatch.loopId !== loop.id || dispatch.parentDispatchId !== null ||
        dispatch.recipientRoleId !== loop.cognitiveRoleId || decision.kind !== "waiting" ||
        decision.divisionDecisionId != null ||
        dispatch.state !== "completed" || dispatch.outcome !== "waiting" ||
        dispatch.runtimeRunId !== decision.runId || dispatch.taskId !== decision.taskId ||
        await tx.findSubmissionByDispatch(dispatch.id))
        return fail("WAITING_UNAVAILABLE", "decision must belong to completed waiting cognition in this loop");
      const run = await tx.getRunFact(decision.runId);
      if (!run || run.projectId !== command.projectId || run.taskId !== dispatch.taskId ||
        !["completed", "failed", "interrupted"].includes(run.state))
        return fail("RUN_NOT_TERMINAL", "waiting cognition Run must have a known terminal state");
      if (await tx.hasChildDispatch(dispatch.id) || await tx.hasUnsettledDispatchForSource(loop.id, dispatch.sourceEventId, dispatch.id))
        return fail("WAITING_UNAVAILABLE", "waiting cognition already has a child or unsettled dispatch");
      if (await tx.hasWaitingResume(decision.id)) return fail("ALREADY_RESUMED", "waiting decision has already been resumed");
      const previous = await tx.getSourceFact(dispatch.sourceEventId);
      if (command.businessRecovery) {
        const fixed=command.businessRecovery;
        const business=previous?.kind==="worker.outcome" ? await tx.getVerifiedBusinessOutcome(previous.id) : null;
        const origin=business ? await tx.getDispatch(business.dispatchId) : null;
        const parent=origin?.parentDispatchId ? await tx.getDispatch(origin.parentDispatchId) : null;
        const task=origin ? await tx.getTaskFact(origin.taskId) : null;
        const basis=task && task.version===fixed.expectedTaskVersion
          ? await tx.getSealedTaskBasis(task.id,task.version) : null;
        if(!previous || previous.projectId!==loop.projectId || previous.sourceLoopId!==loop.id ||
          !business || !origin || origin.projectId!==loop.projectId || origin.loopId!==loop.id ||
          origin.id!==previous.originDispatchId || origin.taskId!==previous.subjectId ||
          origin.version!==previous.subjectVersion || origin.recipientRoleId===loop.cognitiveRoleId ||
          origin.state!=="completed" || !parent || parent.loopId!==loop.id ||
          parent.recipientRoleId!==loop.cognitiveRoleId || parent.sourceEventId!==origin.sourceEventId ||
          business.taskId!==origin.taskId || business.taskVersion!==origin.taskVersion ||
          await tx.hasLaterDispatchForTask(origin.taskId,origin.id) ||
          await tx.hasInFlightRunForTask(origin.taskId))
          return fail("SOURCE_UNAVAILABLE","waiting must follow one settled business outcome in this Loop");
        if(!task || task.projectId!==loop.projectId || task.version!==fixed.expectedTaskVersion ||
          task.version<=origin.taskVersion ||
          task.state!=="todo" || task.ownerRoleId!==origin.recipientRoleId ||
          task.goalId!==loop.goalId || task.stageId!==loop.stageId ||
          !basis || basis.basisSetId!==fixed.basisSetId)
          return fail("TASK_CHANGED","business Task must have the observed current version and sealed basis");
        await this.businessRecoveryAuthority(tx,loop,origin,now);
        const next={...loop,version:loop.version+1,updatedAtUtc:now};
        await tx.updateLoop(next,loop.version);
        await event(loop.id,"decision",decision.id,"waiting.resumed",{
          previousSourceEventId:previous.id,originalSourceEventId:previous.id,
          decisionId:decision.id,dispatchId:dispatch.id,runId:run.id,
          businessRecovery:{sourceEventId:previous.id,sourceDispatchId:origin.id,
            taskId:task.id,taskVersion:task.version,basisSetId:basis.basisSetId},
          resumedAtLoopVersion:next.version,evidenceRef:command.evidenceRef,reason:command.reason,
        });
        return result("loop",loop.id,next.version);
      }
      if (command.continuation) {
        const continuation = command.continuation;
        const rootId = previous?.kind === "loop.enrolled" ? previous.id :
          previous?.kind === "waiting.resumed" ? previous.continuation?.rootSourceEventId : null;
        const root = rootId ? await tx.getSourceFact(rootId) : null;
        if (!previous || !root || rootId !== loop.bootstrapEventId ||
          root.kind !== "loop.enrolled" || root.subjectId !== loop.id ||
          previous.projectId !== loop.projectId ||
          (previous.kind === "waiting.resumed" &&
            (previous.sourceLoopId !== loop.id || previous.continuation?.originalTaskId !== dispatch.taskId)) ||
          !["loop.enrolled", "waiting.resumed"].includes(previous.kind))
          return fail("SOURCE_UNAVAILABLE", "study waiting must trace to this Loop bootstrap or its verified continuation");
        const task = await tx.getTaskFact(dispatch.taskId);
        if (!task || task.projectId !== loop.projectId || task.version !== continuation.expectedTaskVersion ||
          task.state !== "in_progress" || task.ownerRoleId !== loop.cognitiveRoleId ||
          task.goalId !== loop.goalId || task.stageId !== loop.stageId)
          return fail("TASK_CHANGED", "original cognition Task must remain in progress at the explicit baseline");
        if (await tx.hasLaterDispatchForTask(task.id,dispatch.id) ||
          await tx.hasInFlightRunForTask(task.id) ||
          await tx.findDivisionDecisionForParent(dispatch.id))
          return fail("WAITING_UNAVAILABLE", "another Task dispatch, active Run or division intent prevents continuation");
        await this.studyContinuationReady(tx,loop,task,dispatch,run,continuation.declarationId);
        const next = { ...loop, version: loop.version + 1, updatedAtUtc: now };
        await tx.updateLoop(next,loop.version);
        await event(loop.id,"decision",decision.id,"waiting.resumed",{
          previousSourceEventId:previous.id,originalSourceEventId:root.id,
          decisionId:decision.id,dispatchId:dispatch.id,runId:run.id,
          continuation:{kind:"same-task-study",declarationId:continuation.declarationId,
            originalTaskId:task.id,expectedTaskVersion:task.version,originalInboxId:dispatch.inboxId,
            originalDispatchId:dispatch.id,originalRunId:run.id,rootSourceEventId:root.id,
            rootInboxId:previous.continuation?.rootInboxId ?? dispatch.inboxId},
          resumedAtLoopVersion:next.version,evidenceRef:command.evidenceRef,reason:command.reason,
        });
        return result("loop",loop.id,next.version);
      }
      const rootId = previous?.kind === "document" ? previous.id : previous?.kind === "waiting.resumed" ? previous.originalSourceEventId : null;
      const root = rootId ? await tx.getSourceFact(rootId) : null;
      if (!previous || !root || !rootId || root.kind !== "document" || root.projectId !== command.projectId ||
        previous.projectId !== command.projectId ||
        (previous.kind === "waiting.resumed" && (previous.sourceLoopId !== loop.id || previous.subjectId !== root.subjectId ||
          previous.issueRevisionId !== root.issueRevisionId || previous.issueContentHash !== root.issueContentHash)))
        return fail("SOURCE_UNAVAILABLE", "waiting source must trace to a fixed Issue in this project");
      await this.fixedIssue(tx, loop, root, command.projectId);
      const next = { ...loop, version: loop.version + 1, updatedAtUtc: now };
      await tx.updateLoop(next, loop.version);
      await event(loop.id, "decision", decision.id, "waiting.resumed", {
        previousSourceEventId: previous.id, originalSourceEventId: root.id,
        issueDocumentId: root.subjectId, issueRevisionId: root.issueRevisionId, issueContentHash: root.issueContentHash,
        decisionId: decision.id, dispatchId: dispatch.id, runId: run.id,
        resumedAtLoopVersion: next.version, evidenceRef: command.evidenceRef, reason: command.reason,
      });
      return result("loop", loop.id, next.version);
    }
    if (command.type === "inbox.accept") {
      const loop = await this.loop(tx, command.loopId, command.projectId);
      this.active(loop);
      if (command.recipientRoleId !== loop.cognitiveRoleId) return fail("RECIPIENT_MISMATCH", "source event must enter the enrolled cognitive role");
      const source = await tx.getSourceFact(command.sourceEventId);
      const bootstrap = source?.id === loop.bootstrapEventId && source.kind === "loop.enrolled" && source.sourceLoopId === loop.id && source.subjectId === loop.id && source.subjectVersion === 1;
      const feedback = source?.kind === "worker.outcome" && source.sourceLoopId === loop.id && !!source.originDispatchId;
      const recoveryGap = source?.kind === "dispatch.gap" && source.sourceLoopId === loop.id && !!source.originDispatchId;
      const externalObservation = source?.kind === "observation.record" && source.sourceLoopId === null && source.originDispatchId === null;
      const scopedIssue = source?.kind === "document" && source.sourceLoopId === null && source.originDispatchId === null && !!source.issueRevisionId;
      const resumedWaiting = source?.kind === "waiting.resumed" && source.sourceLoopId === loop.id && !!source.originalSourceEventId;
      const scheduled = source?.kind === "schedule.task.todo" && source.sourceLoopId === loop.id && source.scheduleTargetLoopId === loop.id && source.originDispatchId === null;
      if (!source || source.projectId !== command.projectId || (!bootstrap && !feedback && !recoveryGap && !externalObservation && !scopedIssue && !resumedWaiting && !scheduled) || (!bootstrap && !cursorAfter({ createdAtUtc: source.createdAtUtc, eventId: source.id }, loop.sourceAfter))) return fail("SOURCE_UNAVAILABLE", "source event must be an enrolled or verified source in this loop");
      if (resumedWaiting) {
        if (!loop.stageId) return fail("STAGE_NOT_ACTIVE", "resumed waiting source requires an active enrolled Stage");
        const stage = await tx.getStageFact(loop.stageId);
        if (!stage || stage.projectId !== command.projectId || stage.goalId !== loop.goalId || stage.state !== "active")
          return fail("STAGE_NOT_ACTIVE", "resumed waiting source requires the same active enrolled Stage");
        const root = await tx.getSourceFact(source.originalSourceEventId!);
        if (source.businessRecovery) {
          await this.businessRecoveryReady(tx,loop,source);
        } else if (source.continuation) {
          const task=await tx.getTaskFact(source.subjectId);
          if (!root || root.kind!=="loop.enrolled" || root.id!==loop.bootstrapEventId ||
            !source.waitingDecisionId || !source.originDispatchId || !source.waitingRunId ||
            !source.previousSourceEventId || !task)
            return fail("SOURCE_UNAVAILABLE","study continuation has no fixed bootstrap and waiting chain");
          if (command.purpose === "cognitive_review")
            await this.continuationDispatchReady(tx,loop,task,source,principal.actorId);
        } else {
          if (!root || root.kind !== "document" || root.projectId !== command.projectId || root.subjectId !== source.subjectId ||
            root.issueRevisionId !== source.issueRevisionId || root.issueContentHash !== source.issueContentHash ||
            !source.waitingDecisionId || !source.originDispatchId || !source.waitingRunId || !source.previousSourceEventId)
            return fail("SOURCE_UNAVAILABLE", "resumed waiting source has no fixed Issue chain");
          await this.fixedIssue(tx, loop, root, command.projectId);
        }
      }
      if (scheduled) {
        if (!source.scheduleId || !source.scheduleRevisionId || !source.plannedAtUtc ||
          !source.scheduleTargetStageId || !source.scheduleTaskRevisionId || !source.operationId || !source.sourceActorId || source.subjectVersion !== 1 ||
          source.scheduleTargetStageId !== loop.stageId ||
          source.operationId !== scheduleIdFor(this.deps.hash, `schedule-operation:${command.projectId}:${source.scheduleId}:${source.plannedAtUtc}`) ||
          source.subjectId !== scheduleIdFor(this.deps.hash, `schedule-task:${command.projectId}:${source.scheduleId}:${source.plannedAtUtc}`) ||
          source.id !== scheduleIdFor(this.deps.hash, `schedule-outbox:${command.projectId}:${source.scheduleId}:${source.plannedAtUtc}`) ||
          source.scheduleTaskRevisionId !== scheduleIdFor(this.deps.hash, `schedule-task-revision:${command.projectId}:${source.scheduleId}:${source.plannedAtUtc}`))
          return fail("SOURCE_UNAVAILABLE", "Schedule source must match its stable UTC occurrence and creation Task");
        const operation = await tx.getWorkflowOperationFact(source.operationId);
        const fixed = await tx.getTaskScopeAtVersion(source.subjectId, 1);
        const stage = await tx.getStageFact(source.scheduleTargetStageId);
        if (!operation || operation.projectId !== command.projectId || operation.commandType !== "schedule.occurrence" ||
          operation.status !== "applied" || operation.actorId !== source.sourceActorId ||
          operation.commandHash !== this.deps.hash(`${command.projectId}:${source.scheduleId}:${source.plannedAtUtc}`) ||
          operation.resultRefId !== source.subjectId || operation.resultVersion !== 1 ||
          !fixed || fixed.projectId !== command.projectId || fixed.taskVersion !== 1 ||
          fixed.stageId !== source.scheduleTargetStageId || fixed.goalId !== loop.goalId ||
          !stage || stage.projectId !== command.projectId || stage.goalId !== loop.goalId || stage.state !== "active")
          return fail("SOURCE_UNAVAILABLE", "Schedule source has no matching applied operation or fixed active Stage");
      }
      if (scopedIssue) {
        await this.fixedIssue(tx, loop, source, command.projectId);
      }
      if (recoveryGap) {
        const origin = await tx.getDispatch(source.originDispatchId!);
        if (!origin || origin.projectId !== command.projectId || origin.loopId !== loop.id ||
          origin.state !== "accepted" || origin.outcome !== null || !origin.runtimeRunId ||
          origin.runtimeRunId !== source.gapRunId || origin.taskId !== source.subjectId ||
          origin.taskVersion !== source.gapTaskVersion ||
          origin.version < source.subjectVersion)
          return fail("SOURCE_UNAVAILABLE", "recovery requires the original accepted dispatch and fixed gap Run");
        const run = await tx.getRunFact(origin.runtimeRunId);
        if (!run || run.projectId !== command.projectId || run.taskId !== origin.taskId ||
          !["completed", "failed", "interrupted"].includes(run.state) ||
          await tx.findSubmissionByDispatch(origin.id) || await tx.findDecisionByDispatch(origin.id))
          return fail("SOURCE_UNAVAILABLE", "recovery requires a confirmed terminal Run with no signed worker intent");
        const fixed = await tx.getTaskScopeAtVersion(origin.taskId, origin.taskVersion);
        if (!fixed || fixed.projectId !== command.projectId || fixed.taskVersion !== origin.taskVersion ||
          !fixed.stageId || fixed.goalId !== loop.goalId || (loop.stageId !== null && fixed.stageId !== loop.stageId))
          return fail("SOURCE_UNAVAILABLE", "the original Task revision is outside this loop's fixed Goal and Stage");
      }
      if (feedback) {
        const origin = await tx.getDispatch(source.originDispatchId!);
        if (!origin || origin.projectId !== command.projectId || origin.loopId !== loop.id || origin.recipientRoleId === loop.cognitiveRoleId || origin.state !== "completed" || !["delivered", "failed", "waiting", "no_action"].includes(origin.outcome ?? "") || origin.taskId !== source.subjectId || origin.version !== source.subjectVersion) return fail("SOURCE_UNAVAILABLE", "feedback must be a completed business outcome in this loop");
      }
      if (externalObservation) {
        if (!source.operationId || !source.sourceActorId || !source.observationId || !source.deliveryId || !source.observationResult)
          return fail("SOURCE_UNAVAILABLE", "consumer observation source lacks fixed operation and observation identity");
        // These reads share one transaction client; keep them serial for pg's single-query connection contract.
        const operation = await tx.getWorkflowOperationFact(source.operationId);
        const observation = await tx.getObservationFact(source.observationId);
        const delivery = await tx.getDeliveryFact(source.deliveryId);
        if (!operation || operation.projectId !== command.projectId || operation.id !== source.operationId ||
          operation.commandType !== "observation.record" || operation.status !== "applied" ||
          operation.actorId !== source.sourceActorId || operation.resultRefId !== source.observationId ||
          operation.resultVersion !== source.subjectVersion ||
          !observation || observation.projectId !== command.projectId || observation.id !== source.observationId ||
          observation.taskId !== source.subjectId || observation.deliveryId !== source.deliveryId ||
          observation.actorId !== source.sourceActorId || observation.result !== source.observationResult ||
          !delivery || delivery.projectId !== command.projectId || delivery.id !== observation.deliveryId ||
          delivery.taskId !== observation.taskId || delivery.taskRevisionId !== observation.taskRevisionId ||
          delivery.actorId === observation.actorId || !observation.stageId)
          return fail("SOURCE_UNAVAILABLE", "consumer observation must match its applied operation, fixed Delivery, and independent actor");
        const stage = await tx.getStageFact(observation.stageId);
        if (!stage || stage.projectId !== command.projectId || stage.goalId !== loop.goalId ||
          (loop.stageId !== null && stage.id !== loop.stageId) ||
          await tx.wasActorRole(observation.actorId, loop.id, loop.cognitiveRoleId))
          return fail("SOURCE_UNAVAILABLE", "consumer observation is outside this loop's fixed scope or authored by its cognition worker");
      }
      const existing = await tx.findInbox(loop.id, source.id, command.recipientRoleId, command.purpose);
      if (existing) return result("inbox", existing.id, existing.version);
      const inbox: OrchestrationInbox = { projectId: command.projectId, id: this.deps.nextId(), version: 1, loopId: loop.id, sourceEventId: source.id, recipientRoleId: command.recipientRoleId, purpose: command.purpose, state: "pending", acknowledgedBy: null, disposition: null, reason: null, evidenceRef: null, dispatchId: null, createdAtUtc: now, updatedAtUtc: now };
      await tx.insertInbox(inbox); await event(loop.id, "inbox", inbox.id, "inbox.accepted", { sourceEventId: source.id, kind: source.kind, purpose: inbox.purpose });
      return result("inbox", inbox.id, 1);
    }
    if (command.type === "inbox.ack" || command.type === "inbox.dispose") {
      const inbox = await this.inbox(tx, command.inboxId, command.projectId);
      const loop = await this.loop(tx, inbox.loopId, command.projectId);
      this.version(inbox.version, command.expectedVersion);
      if (inbox.state === "disposed") return fail("INBOX_DISPOSED", "inbox item already disposed");
      if (command.type === "inbox.ack") {
        if (inbox.state !== "pending") return fail("INVALID_STATE", "inbox item already acknowledged");
        const next: OrchestrationInbox = { ...inbox, version: inbox.version + 1, state: "acknowledged", acknowledgedBy: principal.actorId, reason: command.reason, updatedAtUtc: now };
        await tx.updateInbox(next, inbox.version); await event(loop.id, "inbox", inbox.id, "inbox.acknowledged", { reason: command.reason });
        return result("inbox", inbox.id, next.version);
      }
      // Stop is a legitimate disposition while paused; it closes the loop in the same transaction.
      // Existing inbox items may be accounted for while a loop is paused or stopped.
      if (inbox.state !== "acknowledged") return fail("ACK_REQUIRED", "inbox item must be acknowledged before disposition");
      const next: OrchestrationInbox = { ...inbox, version: inbox.version + 1, state: "disposed", disposition: command.disposition, reason: command.reason, evidenceRef: command.evidenceRef, updatedAtUtc: now };
      await tx.updateInbox(next, inbox.version);
      if (command.disposition === "stop") {
        if (loop.state === "stopped") return fail("LOOP_STOPPED", "loop already stopped");
        await tx.updateLoop({ ...loop, state: "stopped", version: loop.version + 1, updatedAtUtc: now }, loop.version);
        await event(loop.id, "loop", loop.id, "loop.stopped", { reason: command.reason });
      }
      await event(loop.id, "inbox", inbox.id, "inbox.disposed", { disposition: command.disposition, reason: command.reason, evidenceRef: command.evidenceRef });
      return result("inbox", inbox.id, next.version);
    }
    if (command.type === "dispatch.request") {
      const inbox = await this.inbox(tx, command.inboxId, command.projectId);
      const loop = await this.loop(tx, inbox.loopId, command.projectId);
      this.active(loop); this.version(inbox.version, command.expectedInboxVersion);
      const policy = loop.currentPolicyRevisionId ? await tx.getPolicy(loop.currentPolicyRevisionId) : null;
      if (!policy || policy.loopId !== loop.id) return fail("POLICY_MISSING", "current policy required");
      if (inbox.state !== "acknowledged") return fail("ACK_REQUIRED", "acknowledged inbox item required");
      if (loop.dispatchCount >= loop.maxRuns) return fail("RUN_LIMIT", "loop run budget exhausted");
      const cognitionRequest = command.recipientRoleId === loop.cognitiveRoleId;
      let methodIntent = false;
      if (cognitionRequest) {
        if (command.purpose !== "cognition" || inbox.purpose !== "cognitive_review" || command.parentDispatchId !== null) return fail("INVALID_CAUSALITY", "cognition requires cognitive_review inbox without a parent dispatch");
      } else {
        if (!policy.allowedBusinessRoleIds.includes(command.recipientRoleId) || inbox.purpose !== "next_action" || !command.parentDispatchId) return fail("INVALID_CAUSALITY", "business dispatch requires next_action inbox and cognition parent");
        if (policy.bindingByRole[command.recipientRoleId] &&
          !(await this.initialPolicyContains(tx, policy, command.recipientRoleId)))
          return fail("DYNAMIC_EXECUTION_PENDING", "dynamic binding awaits the controlled Task and Session continuation");
        const parent = await tx.getDispatch(command.parentDispatchId);
        if (!parent || parent.projectId !== command.projectId || parent.loopId !== loop.id || parent.sourceEventId !== inbox.sourceEventId || parent.recipientRoleId !== loop.cognitiveRoleId || !parent.runtimeRunId || !["accepted", "completed"].includes(parent.state)) return fail("PARENT_NOT_READY", "accepted cognition dispatch for the same source is required");
        // A signed decision fixes the parent's choice. The project transaction lock orders
        // child requests and worker decisions even when their UTC timestamps are identical.
        if (await tx.findDecisionByDispatch(parent.id)) return fail("PARENT_DECIDED", "cognition decision is already signed; no later child dispatch can be attributed to it");
        const intent = await tx.findDivisionDecisionForParent(parent.id);
        if (intent && intent.choice !== "method")
          return fail("DIVISION_INTENT_PENDING", "cognition parent already fixed a binding intent; ordinary child dispatch cannot replace it");
        methodIntent = !!intent;
        if (intent && (intent.loopId !== loop.id || intent.parentDispatchId !== parent.id ||
          intent.sourceEventId !== inbox.sourceEventId || intent.firstTaskId !== command.taskId ||
          intent.firstTaskVersion !== command.expectedTaskVersion))
          return fail("METHOD_TASK_MISMATCH", "method permits only its fixed first Task and source");
      }
      const auth = await tx.getAuthorizationFact(command.authorizationScopeId);
      if (!auth || auth.projectId !== command.projectId || !auth.active || auth.roleId !== command.recipientRoleId) return fail("SCOPE_NOT_AUTHORIZED", "active scoped worker authorization required");
      const task = await tx.getTaskFact(command.taskId);
      if (!task || task.projectId !== command.projectId || task.version !== command.expectedTaskVersion || (task.state !== "todo" && task.state !== "in_progress") || task.ownerRoleId !== command.recipientRoleId || task.goalId !== loop.goalId || !task.stageId || (loop.stageId !== null && task.stageId !== loop.stageId)) return fail("TASK_CHANGED", "Task current version, state, owner, and loop scope must match");
      if (methodIntent && task.state !== "todo")
        return fail("METHOD_TASK_MISMATCH", "method cannot reopen an in-progress first Task as an ordinary child");
      const stage = await tx.getStageFact(task.stageId);
      if (!stage || stage.projectId !== command.projectId || stage.goalId !== loop.goalId || stage.state !== "active") return fail("STAGE_NOT_ACTIVE", "Task stage must be active under the loop goal");
      const cognitiveSource = cognitionRequest ? await tx.getSourceFact(inbox.sourceEventId) : null;
      if(cognitiveSource?.businessRecovery) await this.businessRecoveryReady(tx,loop,cognitiveSource);
      const studyContinuation = cognitiveSource?.continuation;
      if (studyContinuation && cognitiveSource)
        await this.continuationDispatchReady(tx,loop,task,cognitiveSource,principal.actorId,command.dispatchId);
      if (cognitionRequest && !studyContinuation && !loop.currentStudyDeclarationId) {
        const fixed = await tx.getTaskRevisionFact(task.id,task.version);
        if (fixed && (await tx.getStudyTaskSnapshot(task.id,fixed.revisionId)).some(item=>item.provenance))
          return fail("STUDY_DECLARATION_CHANGED", "Previously copied study material cannot dispatch after revocation");
      }
      if (cognitionRequest && !studyContinuation && loop.currentStudyDeclarationId) {
        const declaration = await tx.getStudyDeclaration(loop.currentStudyDeclarationId);
        if (!declaration || !await this.deps.hasCurrentStudyReviewer?.(loop.projectId,declaration.actorId) ||
          declaration.loopId !== loop.id || declaration.stageId !== task.stageId ||
          declaration.controllerActorId !== principal.actorId ||
          !await tx.isAutoCognitionTask(loop.id, inbox.id, task.id, principal.actorId, task.stageId))
          return fail("STUDY_AUTHORITY_DENIED", "Cognition Task must be the verified software-created study receiver");
        const currentItems = await tx.resolveStudySource(declaration.sourceTaskId,
          declaration.sourceTaskRevisionId,declaration.items.map(item=>item.sourceDecisionId));
        if (!currentItems || currentItems.length !== declaration.items.length ||
          currentItems.some((item,index)=>!sameStudyItem(item,declaration.items[index]!)) ||
          !(await Promise.all(declaration.items.map(item=>this.deps.canReadStudySourceRun?.(principal,loop.projectId,item.runId)))).every(Boolean))
          return fail("STUDY_SOURCE_UNAVAILABLE", "Declared source head, Run or grant changed before dispatch");
        const fixed = await tx.getTaskRevisionFact(task.id,task.version);
        const snapshot = fixed ? await tx.getStudyTaskSnapshot(task.id,fixed.revisionId) : [];
        if (!fixed || task.version !== declaration.items.length + 1 ||
          snapshot.length !== declaration.items.length || declaration.items.some(item=>{
            const provenance={declarationId:declaration.id,loopId:loop.id,inboxId:inbox.id,
              sourceDecisionId:item.sourceDecisionId};
            const found=snapshot.find(value=>value.provenance?.sourceDecisionId===item.sourceDecisionId);
            return !found || found.kind!=="run" || found.runId!==item.runId ||
              found.targetTaskRevisionId!==item.targetTaskRevisionId || found.inputHash!==item.inputHash ||
              found.slotId!==studyIntentId(this.deps.hash,declaration.id,inbox.id,item.sourceDecisionId,"slot") ||
              found.decisionId!==studyIntentId(this.deps.hash,declaration.id,inbox.id,item.sourceDecisionId,"decision") ||
              found.provenance?.declarationId!==provenance.declarationId ||
              found.provenance.loopId!==provenance.loopId ||
              found.provenance.inboxId!==provenance.inboxId;
          })) return fail("STUDY_SNAPSHOT_INCOMPLETE", "Complete exact declared snapshot is required before cognition dispatch");
      }
      if (await tx.getDispatch(command.dispatchId)) return fail("ALREADY_EXISTS", "dispatch ID already used");
      const dispatch: OrchestrationDispatch = { projectId: command.projectId, id: command.dispatchId, version: 1, loopId: loop.id, inboxId: inbox.id, sourceEventId: inbox.sourceEventId, taskId: task.id, taskVersion: task.version, parentDispatchId: command.parentDispatchId, recipientRoleId: command.recipientRoleId, purpose: command.purpose, authorizationScopeId: auth.scopeId, state: "pending", claimToken: null, leaseUntilUtc: null, runtimeRunId: null, outcome: null, deliveryId: null, evidenceRef: null, reason: command.reason, requestedBy: principal.actorId, createdAtUtc: now, updatedAtUtc: now, policyRevisionId: policy.id, bindingId: null };
      await tx.insertDispatch(dispatch);
      await tx.updateInbox({ ...inbox, version: inbox.version + 1, state: "disposed", disposition: "dispatch", dispatchId: dispatch.id, reason: command.reason, updatedAtUtc: now }, inbox.version);
      await tx.updateLoop({ ...loop, version: loop.version + 1, dispatchCount: loop.dispatchCount + 1, updatedAtUtc: now }, loop.version);
      await event(loop.id, "dispatch", dispatch.id, "dispatch.requested", { taskId: task.id, taskVersion: task.version, sourceEventId: inbox.sourceEventId, recipientRoleId: dispatch.recipientRoleId, policyRevisionId: policy.id });
      return result("dispatch", dispatch.id, 1);
    }
    if (command.type === "worker.beginSeal" || command.type === "worker.finishSeal" || command.type === "worker.reconcileSeal") return this.applySeal(tx, principal, command, now, event, result);
    const dispatch = await this.dispatch(tx, command.dispatchId, command.projectId);
    const loop = await this.loop(tx, dispatch.loopId, command.projectId);
    if (command.type === "division.ackHandoff") {
      if (!dispatch.bindingId || dispatch.state !== "accepted" || dispatch.runtimeRunId !== command.runId ||
        !await tx.hasDivisionTransferConfirmed(dispatch.id) || await tx.hasDivisionHandoffAck(dispatch.id))
        return fail("HANDOFF_NOT_READY", "one accepted transferred dynamic Run may be acknowledged once");
      const binding = await tx.getBinding(dispatch.bindingId), run = await tx.getRunFact(command.runId);
      if (!binding || binding.projectId !== command.projectId || binding.loopId !== loop.id ||
        binding.firstTaskId !== dispatch.taskId || binding.roleId !== dispatch.recipientRoleId ||
        binding.documentRevisionId !== command.documentRevisionId ||
        binding.documentContentHash !== command.documentContentHash || !run ||
        run.projectId !== command.projectId || run.taskId !== dispatch.taskId ||
        run.taskRevisionId !== command.taskRevisionId || run.state !== "running" || !run.nativeTurnId)
        return fail("HANDOFF_MISMATCH", "receipt requires the fixed material and a bound, running receiving Turn");
      await event(loop.id,"dispatch",dispatch.id,"division.handoffAcknowledged",{
        runId:command.runId,documentRevisionId:command.documentRevisionId,
        documentContentHash:command.documentContentHash,taskRevisionId:command.taskRevisionId,
        nativeTurnId:run.nativeTurnId,declaration:command.reason});
      return result("dispatch",dispatch.id,dispatch.version);
    }
    if (command.type === "worker.decision") {
      if (dispatch.state !== "accepted" || dispatch.runtimeRunId !== command.runId) return fail("RUN_MISMATCH", "decision requires this accepted dispatch and bound Run");
      if (dispatch.bindingId && !await tx.hasDivisionHandoffAck(dispatch.id)) return fail("HANDOFF_UNACKNOWLEDGED", "receiving worker must acknowledge the fixed handoff before deciding");
      const run = await tx.getRunFact(command.runId);
      if (!run || run.projectId !== command.projectId || run.taskId !== dispatch.taskId) return fail("RUN_MISMATCH", "decision Run must belong to this fixed project Task");
      if (!["requested", "dispatching", "running"].includes(run.state)) return fail("RUN_NOT_ACTIVE", "first worker decision must be recorded before the Run becomes terminal or unknown");
      if (await tx.findDecisionByDispatch(dispatch.id) || await tx.getDecision(command.decisionId) || await tx.findSubmissionByDispatch(dispatch.id)) return fail("ALREADY_EXISTS", "dispatch already has a worker intent or decision ID is used");
      const intent = await tx.findDivisionDecisionForParent(dispatch.id);
      if (command.divisionDecisionId && command.kind !== "waiting") return fail("INVALID_CAUSALITY", "only waiting may cite a division intent");
      if (command.kind === "waiting" && intent?.choice === "method") {
        if (command.divisionDecisionId || !await tx.hasChildDispatch(dispatch.id))
          return fail("INVALID_CAUSALITY", "method has no binding; waiting needs an ordinary child and no divisionDecisionId");
      } else if (command.kind === "waiting" && (intent || command.divisionDecisionId)) {
        if (command.kind !== "waiting" || !intent || command.divisionDecisionId !== intent.id ||
          dispatch.recipientRoleId !== loop.cognitiveRoleId || intent.loopId !== loop.id ||
          intent.parentDispatchId !== dispatch.id || intent.sourceEventId !== dispatch.sourceEventId ||
          await tx.hasChildDispatch(dispatch.id)) return fail("INVALID_CAUSALITY", "waiting must cite its unique earlier division intent without a child");
        const firstTask = await tx.getTaskScopeAtVersion(intent.firstTaskId, intent.firstTaskVersion);
        if (!firstTask || firstTask.goalId !== loop.goalId || (loop.stageId !== null && firstTask.stageId !== loop.stageId))
          return fail("TASK_CHANGED", "division intent's first Task must retain its fixed Loop scope");
      }
      const decision: OrchestrationWorkerDecision = { projectId: command.projectId, id: command.decisionId, dispatchId: dispatch.id, runId: command.runId, taskId: dispatch.taskId, kind: command.kind, divisionDecisionId: command.divisionDecisionId ?? null, reason: command.reason, evidenceRefs: command.evidenceRefs, actorId: principal.actorId, createdAtUtc: now };
      await tx.insertDecision(decision); await event(loop.id, "decision", decision.id, "worker.decision", { dispatchId: dispatch.id, runId: command.runId, kind: decision.kind, divisionDecisionId: decision.divisionDecisionId, evidenceRefs: decision.evidenceRefs });
      return result("decision", decision.id, 1);
    }
    if (command.type === "worker.submit") {
      if (dispatch.state !== "accepted" || dispatch.runtimeRunId !== command.runId) return fail("RUN_MISMATCH", "submission requires this accepted dispatch and bound Run");
      if (dispatch.bindingId && !await tx.hasDivisionHandoffAck(dispatch.id)) return fail("HANDOFF_UNACKNOWLEDGED", "receiving worker must acknowledge the fixed handoff before submitting");
      if (await tx.findSubmissionByDispatch(dispatch.id) || await tx.findDecisionByDispatch(dispatch.id) || await tx.getSubmission(command.submissionId)) return fail("ALREADY_EXISTS", "dispatch already has a submission or ID is used");
      const run = await tx.getRunFact(command.runId);
      if (!run || run.projectId !== command.projectId || run.taskId !== dispatch.taskId || run.taskRevisionId !== command.taskRevisionId || run.inputHash !== command.runInputHash) return fail("RUN_MISMATCH", "submission fixed input must match bound Run");
      if (!["requested", "dispatching", "running"].includes(run.state)) return fail("RUN_NOT_ACTIVE", "first worker submission must be recorded before the Run becomes terminal or unknown");
      try {
        await this.deps.checkDeliveryReport?.(command.projectId, command.deliveryIntent.contentHash);
        await this.deps.checkDeliveryParts?.(command.projectId, dispatch.taskId, command.deliveryIntent);
      }
      catch (error) {
        if (!(error instanceof DomainError)) throw error;
        // What the refusal tells an ordinary Run to do, a managed worker cannot: its submission has no `parts`.
        return fail(error.code, error.code !== "DELIVERY_PARTS_MISSING" ? error.message :
          `${error.message.split("。", 1)[0]}。worker.submit 只交得了一个主件，带不了 parts：缺的正好是主件，就换成它；要几样的，请 Leader 改用普通 Run。这一次没做成，照实写 technicalResult: failed。`);
      }
      let artifact: ReturnType<typeof parseArtifactReference>;
      try { artifact = parseArtifactReference(command.deliveryIntent.artifactRef,
        command.deliveryIntent.artifactRevision,command.projectId,false); }
      catch (error) {
        if (error instanceof ArtifactReferenceError) return fail(error.code,error.message);
        throw error;
      }
      if (artifact.kind === 'document') {
        const original = await tx.getDocumentRevisionFact(artifact.documentId,artifact.revisionId);
        if (!original) return fail('ARTIFACT_DOCUMENT_NOT_FOUND','Read the exact Document revision in this project before submitting');
        if (original.contentHash.toLowerCase() !== command.deliveryIntent.contentHash.toLowerCase())
          return fail('ARTIFACT_HASH_MISMATCH','contentHash must equal the saved Document revision SHA-256');
      }
      const submission: OrchestrationSubmission = { projectId: command.projectId, id: command.submissionId, version: 1, dispatchId: dispatch.id, runId: run.id, taskId: dispatch.taskId, taskRevisionId: run.taskRevisionId, runInputHash: run.inputHash, deliveryOperationId: command.deliveryOperationId, deliveryIntent: {...command.deliveryIntent,artifactRef:artifact.artifactRef}, agentObservation: command.agentObservation, evidenceRefs: command.evidenceRefs, state: "submitted", submittedBy: principal.actorId, sealedBy: null, expectedTaskVersion: null, sealToken: null, deliveryId: null, reason: null, createdAtUtc: now, updatedAtUtc: now };
      await tx.insertSubmission(submission); await event(loop.id, "submission", submission.id, "worker.submitted", { runId: run.id, taskRevisionId: run.taskRevisionId, deliveryOperationId: submission.deliveryOperationId, evidenceRefs: submission.evidenceRefs });
      return result("submission", submission.id, 1);
    }
    if (command.type === "dispatch.claim") {
      this.active(loop);
      if (dispatch.state !== "pending") return fail("DISPATCH_NOT_PENDING", "only pending dispatch can be claimed");
      if (Date.parse(command.leaseUntilUtc) <= Date.parse(now) || Date.parse(command.leaseUntilUtc) > Date.parse(now) + 300_000) return fail("INVALID_LEASE", "lease must expire within five minutes");
      await this.parentRequestReady(tx, dispatch, loop);
      if (await tx.countCapacityUsed(loop.id) >= loop.maxConcurrent) return fail("CAPACITY_FULL", "loop concurrency limit reached, including unknown dispatches");
      await this.freshTaskAndScope(tx, dispatch, loop, principal.actorId);
      const next: OrchestrationDispatch = { ...dispatch, version: dispatch.version + 1, state: "claimed", claimToken: command.claimToken, leaseUntilUtc: command.leaseUntilUtc, updatedAtUtc: now };
      await tx.updateDispatch(next, dispatch.version); await event(loop.id, "dispatch", dispatch.id, "dispatch.claimed", { leaseUntilUtc: next.leaseUntilUtc });
      return result("dispatch", dispatch.id, next.version);
    }
    if (command.type === "dispatch.reclaim") {
      this.active(loop); this.version(dispatch.version, command.expectedVersion);
      if (dispatch.state !== "claimed" || dispatch.claimToken !== command.claimToken || !dispatch.leaseUntilUtc || Date.parse(dispatch.leaseUntilUtc) > Date.parse(now)) return fail("RECLAIM_UNAVAILABLE", "only the same expired pre-start claim can renew its lease");
      if (Date.parse(command.leaseUntilUtc) <= Date.parse(now) || Date.parse(command.leaseUntilUtc) > Date.parse(now) + 300_000) return fail("INVALID_LEASE", "lease must expire within five minutes");
      await this.freshTaskAndScope(tx, dispatch, loop, principal.actorId); await this.parentRequestReady(tx, dispatch, loop);
      const next = { ...dispatch, version: dispatch.version + 1, leaseUntilUtc: command.leaseUntilUtc, updatedAtUtc: now };
      await tx.updateDispatch(next, dispatch.version); await event(loop.id, "dispatch", dispatch.id, "dispatch.reclaimed", { leaseUntilUtc: next.leaseUntilUtc });
      return result("dispatch", dispatch.id, next.version);
    }
    if (command.type === "dispatch.start") {
      this.active(loop); this.claim(dispatch, command.claimToken, now);
      if (dispatch.state !== "claimed") return fail("INVALID_STATE", "dispatch must be claimed before external start");
      await this.freshTaskAndScope(tx, dispatch, loop, principal.actorId);
      await this.parentRequestReady(tx, dispatch, loop);
      const next: OrchestrationDispatch = { ...dispatch, version: dispatch.version + 1, state: "dispatching", updatedAtUtc: now };
      await tx.updateDispatch(next, dispatch.version); await event(loop.id, "dispatch", dispatch.id, "dispatch.started", { taskId: dispatch.taskId, taskVersion: dispatch.taskVersion });
      return result("dispatch", dispatch.id, next.version);
    }
    if (command.type === "dispatch.resolve") {
      this.claim(dispatch, command.claimToken, now, false);
      if (dispatch.state !== "dispatching" && !(dispatch.state === "claimed" && command.result === "unknown")) return fail("INVALID_STATE", "only a claimed or externally started dispatch can resolve");
      if (command.result === "accepted") {
        if (!command.runtimeRunId) return fail("RUN_REQUIRED", "accepted dispatch requires a bound runtime Run");
        const run = await tx.getRunFact(command.runtimeRunId);
        if (!run || run.projectId !== command.projectId || run.taskId !== dispatch.taskId) return fail("RUN_MISMATCH", "runtime Run must belong to the fixed project Task");
        if (dispatch.recipientRoleId === loop.cognitiveRoleId &&
          (await tx.getSourceFact(dispatch.sourceEventId))?.continuation) {
          const task = await tx.getTaskFact(dispatch.taskId);
          const frozen = await tx.getTaskRevisionFact(dispatch.taskId, dispatch.taskVersion + 1);
          const reserve = await tx.getWorkflowOperationFact(studyIntentId(this.deps.hash, dispatch.id, "run.reserve"));
          if (command.runtimeRunId !== studyIntentId(this.deps.hash, dispatch.id, "run") ||
            !task || task.version !== dispatch.taskVersion + 1 || !frozen ||
            frozen.revisionId !== run.taskRevisionId ||
            !reserve || reserve.commandType !== "runtime.run.reserve" || reserve.status !== "applied" ||
            reserve.actorId !== principal.actorId || reserve.resultRefId !== run.taskRevisionId ||
            reserve.resultVersion !== 1)
            return fail("STUDY_CONTINUATION_CHANGED", "only the exact newly reserved Task revision and Run can resolve this continuation");
        }
      } else if (command.runtimeRunId) return fail("RUN_MISMATCH", "only accepted dispatch may bind a runtime Run");
      const state = command.result === "accepted" ? "accepted" : command.result === "unknown" ? "unknown" : "rejected";
      const next: OrchestrationDispatch = { ...dispatch, version: dispatch.version + 1, state, runtimeRunId: command.runtimeRunId, reason: command.reason, updatedAtUtc: now };
      await tx.updateDispatch(next, dispatch.version); await event(loop.id, "dispatch", dispatch.id, `dispatch.${state}`, { runtimeRunId: next.runtimeRunId, reason: command.reason });
      return result("dispatch", dispatch.id, next.version);
    }
    if (command.type === "dispatch.reconcile") {
      this.version(dispatch.version, command.expectedVersion);
      if (dispatch.state !== "unknown") return fail("INVALID_STATE", "only an unknown dispatch can be reconciled");
      if (command.resolution === "accepted") {
        if (!command.runtimeRunId) return fail("RUN_REQUIRED", "accepted reconciliation requires a bound runtime Run");
        const run = await tx.getRunFact(command.runtimeRunId);
        if (!run || run.projectId !== command.projectId || run.taskId !== dispatch.taskId) return fail("RUN_MISMATCH", "runtime Run must belong to the fixed project Task");
      } else if (command.runtimeRunId) return fail("RUN_MISMATCH", "rejected reconciliation cannot bind a runtime Run");
      const next: OrchestrationDispatch = { ...dispatch, version: dispatch.version + 1, state: command.resolution, runtimeRunId: command.runtimeRunId, evidenceRef: command.evidenceRef, reason: command.reason, updatedAtUtc: now };
      await tx.updateDispatch(next, dispatch.version); await event(loop.id, "dispatch", dispatch.id, "dispatch.reconciled", { resolution: next.state, runtimeRunId: next.runtimeRunId, evidenceRef: next.evidenceRef, reason: command.reason });
      return result("dispatch", dispatch.id, next.version);
    }
    if (command.type === "dispatch.gap") {
      this.version(dispatch.version, command.expectedVersion);
      if (dispatch.state !== "accepted" || !dispatch.runtimeRunId) return fail("INVALID_STATE", "only a terminal accepted Run can carry a worker intent gap");
      const run = await tx.getRunFact(dispatch.runtimeRunId);
      if (!run || run.projectId !== command.projectId || run.taskId !== dispatch.taskId || !["completed", "failed", "interrupted"].includes(run.state)) return fail("RUN_NOT_TERMINAL", "worker intent gap requires terminal bound Run");
      if (dispatch.reason.startsWith("Worker intent gap:")) return fail("GAP_RECORDED", "worker intent gap is already recorded for this dispatch");
      const next = { ...dispatch, version: dispatch.version + 1, reason: command.reason, evidenceRef: command.evidenceRef, updatedAtUtc: now };
      await tx.updateDispatch(next, dispatch.version); await event(loop.id, "dispatch", dispatch.id, "dispatch.gap", { reason: command.reason, evidenceRef: command.evidenceRef, runId: run.id, taskId: dispatch.taskId, taskVersion: dispatch.taskVersion, dispatchVersion: next.version });
      return result("dispatch", dispatch.id, next.version);
    }
    if (dispatch.state !== "accepted") return fail("INVALID_STATE", "worker outcome requires an accepted dispatch");
    const terminalRun = dispatch.runtimeRunId ? await tx.getRunFact(dispatch.runtimeRunId) : null;
    if (!terminalRun || terminalRun.projectId !== command.projectId || terminalRun.taskId !== dispatch.taskId || !["completed", "failed", "interrupted"].includes(terminalRun.state)) return fail("RUN_NOT_TERMINAL", "worker outcome requires the bound terminal Run");
    if (command.outcome === "delivered") {
      if (!command.deliveryId) return fail("DELIVERY_REQUIRED", "delivered outcome requires a recorded Delivery");
      const delivery = await tx.getDeliveryFact(command.deliveryId);
      const submission = await tx.findSubmissionByDispatch(dispatch.id);
      if (!submission || submission.state !== "sealed" || submission.deliveryId !== command.deliveryId) return fail("SUBMISSION_UNSEALED", "delivered outcome requires the fixed sealed worker submission");
      if (!delivery || delivery.projectId !== command.projectId || delivery.taskId !== dispatch.taskId || delivery.runId !== dispatch.runtimeRunId) return fail("DELIVERY_MISMATCH", "Delivery must be recorded for this Task and Run");
    } else {
      if (command.deliveryId || !command.decisionId) return fail("DECISION_REQUIRED", "non-delivered outcome requires a fixed worker decision and no Delivery");
      const decision = await tx.getDecision(command.decisionId);
      if (!decision || decision.projectId !== command.projectId || decision.dispatchId !== dispatch.id || decision.runId !== dispatch.runtimeRunId || decision.taskId !== dispatch.taskId || !(await tx.canActAsRole(decision.actorId, dispatch.recipientRoleId)) || (decision.kind === "stop" ? command.outcome !== "no_action" : decision.kind !== command.outcome) || decision.reason !== command.reason || (command.evidenceRef !== null && !decision.evidenceRefs.includes(command.evidenceRef))) return fail("DECISION_MISMATCH", "terminal outcome must match the worker's durable preterminal decision");
    }
    if (command.outcome === "delivered" && command.decisionId) return fail("DECISION_MISMATCH", "delivered outcome must be supported by sealed submission, not decision intent");
    const next: OrchestrationDispatch = { ...dispatch, version: dispatch.version + 1, state: "completed", outcome: command.outcome, deliveryId: command.deliveryId, evidenceRef: command.evidenceRef, reason: command.reason, updatedAtUtc: now };
    await tx.updateDispatch(next, dispatch.version);
    if (command.decisionId) { const decision = await tx.getDecision(command.decisionId); if (decision?.kind === "stop" && loop.state !== "stopped") { await tx.updateLoop({ ...loop, state: "stopped", version: loop.version + 1, updatedAtUtc: now }, loop.version); await event(loop.id, "loop", loop.id, "loop.stopped", { decisionId: decision.id, reason: decision.reason }); } }
    await event(loop.id, "dispatch", dispatch.id, "worker.outcome", { outcome: next.outcome, deliveryId: next.deliveryId, decisionId: command.decisionId, evidenceRef: next.evidenceRef, reason: command.reason });
    return result("dispatch", dispatch.id, next.version);
  }

  private async roleOperation(tx: OrchestrationTransaction, principal: Principal,
    command: Extract<import("@evoloop/contracts/roles").RoleCommand,{type:"role.propose"|"role.decide"}>,
    applied: import("../roles/index.js").RoleApplied, now: string): Promise<void> {
    const operation: Operation = {projectId:command.projectId,id:command.operationId,actorId:principal.actorId,
      commandHash:this.deps.hash(canonical({actorId:principal.actorId,command})),commandType:command.type,
      result:{status:"applied",operationId:command.operationId,entityId:applied.entityId,
        version:applied.version,revisionId:applied.revisionId},createdAt:now};
    const effect: OutboxEvent = {projectId:command.projectId,id:this.deps.nextId(),operationId:command.operationId,
      effectKey:`${command.projectId}:role:${applied.entityId}`,kind:"role",entityId:applied.entityId,
      version:applied.version,createdAt:now};
    await tx.insertWorkflowRoleOperation(operation,effect);
  }

  private async applySeal(
    tx: OrchestrationTransaction, principal: Principal,
    command: Extract<OrchestrationCommand, { type: "worker.beginSeal" | "worker.finishSeal" | "worker.reconcileSeal" }>, now: string,
    event: (loopId: string, entityType: OrchestrationEvent["entityType"], entityId: string, kind: string, detail?: Record<string, unknown>, eventId?: string) => Promise<void>,
    result: (entityType: OrchestrationResult["entityType"], entityId: string, version: number) => OrchestrationResult,
  ): Promise<OrchestrationResult> {
    const submission = await tx.getSubmission(command.submissionId);
    if (!submission || submission.projectId !== command.projectId) return fail("NOT_FOUND", "worker submission not found");
    const dispatch = await this.dispatch(tx, submission.dispatchId, command.projectId);
    const loop = await this.loop(tx, dispatch.loopId, command.projectId);
    if (command.type === "worker.beginSeal") {
      this.version(submission.version, command.expectedVersion);
      if (submission.state !== "submitted" || dispatch.state !== "accepted") return fail("INVALID_STATE", "only submitted intent from an accepted dispatch can begin seal");
      const run = await tx.getRunFact(submission.runId);
      const task = await tx.getTaskFact(submission.taskId);
      if (!run || run.projectId !== command.projectId || run.taskId !== submission.taskId || !["completed", "failed", "interrupted"].includes(run.state)) return fail("RUN_NOT_TERMINAL", "source Run must be confirmed terminal before delivery seal");
      if (!task || task.projectId !== command.projectId || task.version !== command.expectedTaskVersion || task.state !== "in_progress") return fail("TASK_CHANGED", "Task current version and state must be observed for delivery seal");
      const next: OrchestrationSubmission = { ...submission, version: submission.version + 1, state: "sealing", sealedBy: principal.actorId, expectedTaskVersion: task.version, sealToken: command.sealToken, updatedAtUtc: now };
      await tx.updateSubmission(next, submission.version); await event(loop.id, "submission", submission.id, "worker.sealing", { deliveryOperationId: submission.deliveryOperationId, expectedTaskVersion: task.version, sealerActorId: principal.actorId });
      return result("submission", submission.id, next.version);
    }
    this.version(submission.version, command.type === "worker.finishSeal" ? submission.version : command.expectedVersion);
    if (command.type === "worker.finishSeal") {
      if (submission.state !== "sealing" || submission.sealToken !== command.sealToken || submission.sealedBy !== principal.actorId) return fail("INVALID_SEAL", "only the current sealer can finish this intent");
      if (command.result === "unknown") {
        if (command.deliveryId) return fail("DELIVERY_MISMATCH", "unknown seal cannot claim a Delivery");
        const next: OrchestrationSubmission = { ...submission, version: submission.version + 1, state: "unknown", reason: command.reason, updatedAtUtc: now };
        await tx.updateSubmission(next, submission.version); await event(loop.id, "submission", submission.id, "worker.sealUnknown", { deliveryOperationId: submission.deliveryOperationId, reason: command.reason });
        return result("submission", submission.id, next.version);
      }
      return this.confirmSeal(tx, submission, loop.id, command.result, command.deliveryId, command.reason, now, event, result);
    }
    if (submission.state !== "unknown") return fail("INVALID_STATE", "only unknown seal can be reconciled");
    return this.confirmSeal(tx, submission, loop.id, command.resolution, command.deliveryId, command.reason, now, event, result, command.evidenceRef);
  }

  private async confirmSeal(
    tx: OrchestrationTransaction, submission: OrchestrationSubmission, loopId: string,
    state: "sealed" | "rejected", deliveryId: string | null, reason: string, now: string,
    event: (loopId: string, entityType: OrchestrationEvent["entityType"], entityId: string, kind: string, detail?: Record<string, unknown>, eventId?: string) => Promise<void>,
    result: (entityType: OrchestrationResult["entityType"], entityId: string, version: number) => OrchestrationResult,
    evidenceRef?: string,
  ): Promise<OrchestrationResult> {
    if (!submission.expectedTaskVersion) return fail("INVALID_SEAL", "seal intent lacks a fixed Task version");
    const workflowCommand = { type: "delivery.record", projectId: submission.projectId, operationId: submission.deliveryOperationId, taskId: submission.taskId, runId: submission.runId, expectedVersion: submission.expectedTaskVersion, ...submission.deliveryIntent };
    const expectedHash = this.deps.hash(canonical({ actorId: submission.submittedBy, command: workflowCommand }));
    const op = await tx.getWorkflowOperationFact(submission.deliveryOperationId);
    if (!op || op.projectId !== submission.projectId || op.actorId !== submission.submittedBy || op.commandType !== "delivery.record" || op.commandHash !== expectedHash) return fail("WORKFLOW_OPERATION_MISMATCH", "matching authoritative delivery operation is required");
    if (state === "sealed") {
      if (op.status !== "applied" || !deliveryId || op.resultRefId !== deliveryId) return fail("DELIVERY_MISMATCH", "applied operation must identify the sealed Delivery");
      const delivery = await tx.getDeliveryFact(deliveryId);
      const intent = submission.deliveryIntent;
      if (!delivery || delivery.projectId !== submission.projectId || delivery.taskId !== submission.taskId || delivery.runId !== submission.runId || delivery.actorId !== submission.submittedBy || delivery.artifactRef !== intent.artifactRef || delivery.artifactRevision !== intent.artifactRevision || delivery.contentHash !== intent.contentHash || delivery.technicalResult !== intent.technicalResult || delivery.technicalEvidence !== intent.technicalEvidence) return fail("DELIVERY_MISMATCH", "actual Delivery does not match submitted intent");
    } else if (op.status !== "rejected" || deliveryId) return fail("WORKFLOW_OPERATION_MISMATCH", "rejected seal requires a rejected operation and no Delivery");
    const next: OrchestrationSubmission = { ...submission, version: submission.version + 1, state, deliveryId, reason, updatedAtUtc: now };
    await tx.updateSubmission(next, submission.version);
    await event(loopId, "submission", submission.id, "worker.sealResult", { state, deliveryOperationId: submission.deliveryOperationId, deliveryId, submittedBy: submission.submittedBy, sealedBy: submission.sealedBy, evidenceRef: evidenceRef ?? null, reason });
    return result("submission", submission.id, next.version);
  }

  private async parentRequestReady(tx: OrchestrationTransaction, dispatch: OrchestrationDispatch, loop: OrchestrationLoop) {
    if (dispatch.recipientRoleId === loop.cognitiveRoleId) return;
    const historicalPolicy = dispatch.policyRevisionId ? await tx.getPolicy(dispatch.policyRevisionId) : null;
    const parent = dispatch.parentDispatchId ? await tx.getDispatch(dispatch.parentDispatchId) : null;
    const inbox = await tx.getInbox(dispatch.inboxId);
    if (!parent || parent.projectId !== dispatch.projectId || parent.loopId !== loop.id ||
      parent.sourceEventId !== dispatch.sourceEventId || parent.recipientRoleId !== loop.cognitiveRoleId ||
      parent.purpose !== "cognition" || !parent.runtimeRunId || !["accepted", "completed"].includes(parent.state) ||
      !historicalPolicy || historicalPolicy.loopId !== loop.id || !historicalPolicy.allowedBusinessRoleIds.includes(dispatch.recipientRoleId) ||
      !inbox || inbox.projectId !== dispatch.projectId || inbox.loopId !== loop.id ||
      inbox.sourceEventId !== dispatch.sourceEventId || inbox.recipientRoleId !== loop.cognitiveRoleId ||
      inbox.purpose !== "next_action" || inbox.state !== "disposed" || inbox.disposition !== "dispatch" ||
      inbox.dispatchId !== dispatch.id) return fail("PARENT_NOT_READY", "formal same-source cognition request required");
    const run = await tx.getRunFact(parent.runtimeRunId);
    if (!run || run.projectId !== dispatch.projectId || run.taskId !== parent.taskId ||
      !["completed", "failed", "interrupted"].includes(run.state))
      return fail("PARENT_NOT_READY", "bound cognition Run must have a known terminal state");
    const submission = await tx.findSubmissionByDispatch(parent.id);
    if (submission && ["submitted", "sealing", "unknown"].includes(submission.state))
      return fail("PARENT_NOT_READY", "cognition seal must have a known result before business dispatch");
  }

  private async initialPolicyContains(tx: OrchestrationTransaction, current: LoopPolicyRevision, roleId: string): Promise<boolean> {
    let initial = current;
    while (initial.previousId) {
      const previous = await tx.getPolicy(initial.previousId);
      if (!previous || previous.loopId !== current.loopId) return fail("POLICY_MISSING", "policy ancestry unavailable");
      initial = previous;
    }
    return initial.allowedBusinessRoleIds.includes(roleId);
  }

  private async studyContinuationReady(tx: OrchestrationTransaction, loop: OrchestrationLoop,
    task: OrchestrationTaskFact, original: OrchestrationDispatch, run: OrchestrationRunFact,
    declarationId: string, controllerActorId?: string) {
    const declaration = await tx.getStudyDeclaration(declarationId);
    const originalSource=await tx.getSourceFact(original.sourceEventId);
    const rootInboxId=originalSource?.continuation?.rootInboxId ?? original.inboxId;
    const controller = declaration ? await this.deps.getTrialController?.(loop.projectId,declaration.controllerActorId) : null;
    if (!declaration || loop.currentStudyDeclarationId !== declaration.id ||
      declaration.projectId !== loop.projectId || declaration.loopId !== loop.id ||
      declaration.goalId !== loop.goalId || declaration.stageId !== loop.stageId ||
      declaration.controllerActorId !== original.requestedBy ||
      (controllerActorId && declaration.controllerActorId !== controllerActorId) ||
      !controller || controller.actorId !== declaration.controllerActorId ||
      !hasPermission(controller, loop.projectId, "management") ||
      !await this.deps.hasCurrentStudyReviewer?.(loop.projectId,declaration.actorId) ||
      !originalSource || (originalSource.kind!=="loop.enrolled" &&
        (originalSource.kind!=="waiting.resumed" || !originalSource.continuation ||
          originalSource.continuation.originalTaskId!==task.id ||
          originalSource.continuation.rootSourceEventId!==loop.bootstrapEventId)) ||
      !await tx.isAutoCognitionTask(loop.id,rootInboxId,task.id,declaration.controllerActorId,loop.stageId!))
      return fail("STUDY_AUTHORITY_DENIED","current declaration, reviewer and original managed cognition Task are required");
    const currentItems = await tx.resolveStudySource(declaration.sourceTaskId,
      declaration.sourceTaskRevisionId,declaration.items.map(item=>item.sourceDecisionId));
    if (!currentItems || currentItems.length !== declaration.items.length ||
      currentItems.some((item,index)=>!sameStudyItem(item,declaration.items[index]!)) ||
      !(await Promise.all(declaration.items.flatMap(item=>[
        this.deps.canReadStudySourceRun?.({actorId:declaration.actorId,projectIds:[loop.projectId],permissions:["task","document","session","management"],decisions:true},loop.projectId,item.runId),
        this.deps.canReadStudySourceRun?.(controller,loop.projectId,item.runId),
      ]))).every(Boolean))
      return fail("STUDY_SOURCE_UNAVAILABLE","declared source heads, Run grants and Sessions must remain current");
    const currentRevision = await tx.getTaskRevisionFact(task.id,task.version);
    const snapshots = await Promise.all([
      tx.getStudyTaskSnapshot(task.id,run.taskRevisionId),
      currentRevision ? tx.getStudyTaskSnapshot(task.id,currentRevision.revisionId) : Promise.resolve([]),
    ]);
    for (const snapshot of snapshots) {
      if (snapshot.length !== declaration.items.length || declaration.items.some(item=>{
        const found=snapshot.find(value=>value.provenance?.sourceDecisionId===item.sourceDecisionId);
        return !found || found.kind!=="run" || found.runId!==item.runId ||
          found.targetTaskRevisionId!==item.targetTaskRevisionId || found.inputHash!==item.inputHash ||
          found.slotId!==studyIntentId(this.deps.hash,declaration.id,rootInboxId,item.sourceDecisionId,"slot") ||
          found.decisionId!==studyIntentId(this.deps.hash,declaration.id,rootInboxId,item.sourceDecisionId,"decision") ||
          found.provenance?.declarationId!==declaration.id || found.provenance.loopId!==loop.id ||
          found.provenance.inboxId!==rootInboxId;
      })) return fail("STUDY_SNAPSHOT_INCOMPLETE","original Run and current Task must retain the exact full study snapshot");
    }
    return declaration;
  }

  private async continuationDispatchReady(tx: OrchestrationTransaction,loop: OrchestrationLoop,
    task: OrchestrationTaskFact,source: OrchestrationSourceFact,actorId:string,allowedDispatchId?:string) {
    const fixed=source.continuation;
    if (source.kind!=="waiting.resumed" || !fixed || fixed.kind!=="same-task-study" ||
      source.projectId!==loop.projectId || source.sourceLoopId!==loop.id ||
      fixed.rootSourceEventId!==loop.bootstrapEventId || fixed.originalTaskId!==task.id ||
      fixed.expectedTaskVersion!==task.version || task.state!=="in_progress" ||
      task.ownerRoleId!==loop.cognitiveRoleId || task.goalId!==loop.goalId || task.stageId!==loop.stageId)
      return fail("STUDY_CONTINUATION_CHANGED","fixed same-Task study source or baseline changed");
    const original=await tx.getDispatch(fixed.originalDispatchId);
    const decision=source.waitingDecisionId ? await tx.getDecision(source.waitingDecisionId) : null;
    const run=await tx.getRunFact(fixed.originalRunId);
    if (!original || !decision || !run || original.projectId!==loop.projectId ||
      original.loopId!==loop.id || original.taskId!==task.id || original.inboxId!==fixed.originalInboxId ||
      original.runtimeRunId!==run.id || original.state!=="completed" || original.outcome!=="waiting" ||
      decision.id!==source.waitingDecisionId || decision.dispatchId!==original.id ||
      decision.runId!==run.id || decision.kind!=="waiting" || run.taskId!==task.id ||
      !["completed","failed","interrupted"].includes(run.state) ||
      await tx.hasLaterDispatchForTask(task.id,original.id,allowedDispatchId) ||
      await tx.hasInFlightRunForTask(task.id,allowedDispatchId))
      return fail("STUDY_CONTINUATION_CHANGED","original settled waiting must remain the latest Task dispatch");
    await this.studyContinuationReady(tx,loop,task,original,run,fixed.declarationId,actorId);
  }

  private async freshTaskAndScope(tx: OrchestrationTransaction, dispatch: OrchestrationDispatch, loop: OrchestrationLoop, actorId: string) {
    if (dispatch.bindingId && !await tx.hasDivisionTransferConfirmed(dispatch.id))
      return fail("HANDOFF_NOT_CONFIRMED", "dynamic child cannot start before its journalled Task transfer");
    const task = await tx.getTaskFact(dispatch.taskId);
    const auth = dispatch.bindingId ? null : await tx.getAuthorizationFact(dispatch.authorizationScopeId);
    if (!task || task.projectId !== dispatch.projectId || task.version !== dispatch.taskVersion || (task.state !== "todo" && task.state !== "in_progress") || task.ownerRoleId !== dispatch.recipientRoleId || task.goalId !== loop.goalId || !task.stageId || (loop.stageId !== null && task.stageId !== loop.stageId)) return fail("TASK_CHANGED", "Task changed before dispatch; explicit new request required");
    if (dispatch.bindingId) {
      const policy = loop.currentPolicyRevisionId ? await tx.getPolicy(loop.currentPolicyRevisionId) : null;
      const binding = await tx.getBinding(dispatch.bindingId);
      const template = binding ? await this.deps.getDelegationTemplate?.(loop.projectId, binding.template.id) : null;
      const role = binding ? await tx.getRoleState(binding.roleId) : null;
      if (!policy || !binding || policy.bindingByRole[binding.roleId] !== binding.id ||
        !template || template.hash !== binding.template.hash || template.template.revision !== binding.template.revision ||
        template.template.actorId !== actorId || template.template.authorizationScopeId !== dispatch.authorizationScopeId ||
        Date.parse(template.template.expiresAtUtc) <= Date.parse(this.deps.now()) ||
        !role?.accepted || !["trial", "active"].includes(role.state))
        return fail("SCOPE_NOT_AUTHORIZED", "current exact dynamic binding is required before a new start");
    } else if (!auth || auth.projectId !== dispatch.projectId || !auth.active || auth.roleId !== dispatch.recipientRoleId || auth.actorId !== actorId)
      return fail("SCOPE_NOT_AUTHORIZED", "worker scope changed before dispatch");
    const stage = await tx.getStageFact(task.stageId);
    if (!stage || stage.projectId !== dispatch.projectId || stage.goalId !== loop.goalId || stage.state !== "active") return fail("STAGE_NOT_ACTIVE", "Task stage changed before dispatch");
    if (dispatch.recipientRoleId===loop.cognitiveRoleId) {
      const source=await tx.getSourceFact(dispatch.sourceEventId);
      if (source?.businessRecovery) await this.businessRecoveryReady(tx,loop,source);
      if (source?.continuation) {
        if (!source?.continuation) return fail("STUDY_CONTINUATION_CHANGED","signed continuation source is unavailable");
        await this.continuationDispatchReady(tx,loop,task,source,actorId,dispatch.id);
      }
    }
  }
  private async businessRecoveryReady(tx:OrchestrationTransaction,loop:OrchestrationLoop,source:OrchestrationSourceFact){
    const fixed=source.businessRecovery;
    const business=fixed?await tx.getVerifiedBusinessOutcome(fixed.sourceEventId):null;
    const origin=business?await tx.getDispatch(business.dispatchId):null;
    const parent=origin?.parentDispatchId?await tx.getDispatch(origin.parentDispatchId):null;
    const task=origin?await tx.getTaskFact(origin.taskId):null;
    const basis=task?await tx.getSealedTaskBasis(task.id,task.version):null;
    if(source.kind!=="waiting.resumed" || source.sourceLoopId!==loop.id || !fixed ||
      source.previousSourceEventId!==fixed.sourceEventId || source.originalSourceEventId!==fixed.sourceEventId ||
      !business || !origin || origin.loopId!==loop.id || origin.id!==fixed.sourceDispatchId ||
      origin.recipientRoleId===loop.cognitiveRoleId || origin.state!=="completed" || !parent ||
      parent.loopId!==loop.id || parent.recipientRoleId!==loop.cognitiveRoleId ||
      parent.sourceEventId!==origin.sourceEventId ||
      business.taskId!==fixed.taskId || !task || task.version!==fixed.taskVersion ||
      task.version<=origin.taskVersion ||
      task.state!=="todo" || task.ownerRoleId!==origin.recipientRoleId ||
      task.goalId!==loop.goalId || task.stageId!==loop.stageId ||
      !basis || basis.basisSetId!==fixed.basisSetId ||
      await tx.hasLaterDispatchForTask(task.id,origin.id) || await tx.hasInFlightRunForTask(task.id))
      return fail("BUSINESS_RECOVERY_CHANGED","business outcome, Task or sealed basis changed");
    await this.businessRecoveryAuthority(tx,loop,origin,this.deps.now());
  }
  private async businessRecoveryAuthority(tx:OrchestrationTransaction,loop:OrchestrationLoop,
    origin:OrchestrationDispatch,now:string){
    if(origin.bindingId){
      const policy=loop.currentPolicyRevisionId?await tx.getPolicy(loop.currentPolicyRevisionId):null;
      const binding=await tx.getBinding(origin.bindingId);
      const template=binding?await this.deps.getDelegationTemplate?.(loop.projectId,binding.template.id):null;
      const role=binding?await tx.getRoleState(binding.roleId):null;
      const runtime=template?.template?{
        cwd:template.template.cwd,model:template.template.model,sandbox:template.template.sandbox,
        networkAccess:template.template.networkAccess,approvalPolicy:template.template.approvalPolicy,
        expiresAtUtc:template.template.expiresAtUtc}:null;
      if(!policy || policy.loopId!==loop.id || !binding || binding.projectId!==loop.projectId ||
        binding.loopId!==loop.id || binding.goalId!==loop.goalId || binding.roleId!==origin.recipientRoleId ||
        binding.authorizationScopeId!==origin.authorizationScopeId ||
        policy.bindingByRole[binding.roleId]!==binding.id ||
        !policy.allowedBusinessRoleIds.includes(binding.roleId) ||
        !template || template.hash!==binding.template.hash || template.template.revision!==binding.template.revision ||
        canonical(template.template)!==canonical(binding.grant) || canonical(runtime)!==canonical(binding.runtime) ||
        template.template.projectId!==loop.projectId || template.template.goalId!==loop.goalId ||
        template.template.loopId!==loop.id || template.template.firstTaskId!==binding.firstTaskId ||
        template.template.actorId!==binding.actorId ||
        template.template.authorizationScopeId!==origin.authorizationScopeId ||
        Date.parse(template.template.expiresAtUtc)<=Date.parse(now) ||
        !role?.accepted || !["trial","active"].includes(role.state))
        return fail("SCOPE_NOT_AUTHORIZED","current exact business binding and template are required");
    }else{
      const auth=await tx.getAuthorizationFact(origin.authorizationScopeId);
      if(!auth || !auth.active || auth.projectId!==loop.projectId ||
        auth.roleId!==origin.recipientRoleId || !auth.actorId ||
        !await tx.canActAsRole(auth.actorId,origin.recipientRoleId))
        return fail("SCOPE_NOT_AUTHORIZED","current business worker authorization is required");
    }
  }
  private claim(dispatch: OrchestrationDispatch, token: string, now: string, requireFreshLease = true) {
    if (dispatch.claimToken !== token) return fail("CLAIM_MISMATCH", "dispatch claim token changed");
    if (requireFreshLease && (!dispatch.leaseUntilUtc || Date.parse(dispatch.leaseUntilUtc) <= Date.parse(now))) return fail("CLAIM_EXPIRED", "dispatch claim expired before start");
  }
  private async fixedIssue(tx: OrchestrationTransaction, loop: OrchestrationLoop, source: OrchestrationSourceFact, projectId: string) {
    if (!source.operationId || !source.sourceActorId || !source.issueRevisionId || !source.issueContentHash ||
      source.subjectVersion !== 1 || source.sourceLoopId !== null || source.originDispatchId !== null)
      return fail("SOURCE_UNAVAILABLE", "Issue source lacks original creation operation or fixed revision");
    const operation = await tx.getWorkflowOperationFact(source.operationId);
    const issue = await tx.getIssueFact(source.subjectId, source.issueRevisionId);
    if (!operation || operation.projectId !== projectId || operation.commandType !== "document.create" ||
      operation.status !== "applied" || operation.actorId !== source.sourceActorId ||
      operation.resultRefId !== source.issueRevisionId || operation.resultVersion !== 1 ||
      !issue || issue.projectId !== projectId || issue.documentId !== source.subjectId ||
      issue.revisionId !== source.issueRevisionId || issue.contentHash !== source.issueContentHash ||
      issue.author !== source.sourceActorId || !issue.originTaskId || !issue.originTaskRevisionId ||
      await tx.wasActorRole(issue.author, loop.id, loop.cognitiveRoleId))
      return fail("SOURCE_UNAVAILABLE", "Issue must be an applied, fixed, independently authored creation in this project");
    if (issue.originRunId) {
      const run = await tx.getRunFact(issue.originRunId);
      if (!run || run.projectId !== projectId || run.taskId !== issue.originTaskId ||
        run.taskRevisionId !== issue.originTaskRevisionId || run.state === "unknown")
        return fail("SOURCE_UNAVAILABLE", "Issue Run must match its fixed Task input and have a known state");
    }
    const fixed = await tx.getTaskScopeAtVersion(issue.originTaskId, issue.originTaskVersion);
    if (!fixed || fixed.projectId !== projectId || fixed.taskVersion !== issue.originTaskVersion ||
      !fixed.stageId || fixed.goalId !== loop.goalId || (loop.stageId !== null && fixed.stageId !== loop.stageId))
      return fail("SOURCE_UNAVAILABLE", "Issue origin Task revision is outside this loop's fixed Goal and Stage");
  }
  private active(loop: OrchestrationLoop) { if (loop.state !== "active") return fail(loop.state === "stopped" ? "LOOP_STOPPED" : "LOOP_PAUSED", "loop is not active"); }
  private version(actual: number, expected: number) { if (actual !== expected) return fail("VERSION_CONFLICT", "version changed", actual); }
  private async loop(tx: OrchestrationTransaction, id: string, projectId: string) { const value = await tx.getLoop(id); if (!value || value.projectId !== projectId) return fail("NOT_FOUND", "loop not found"); return value; }
  private async inbox(tx: OrchestrationTransaction, id: string, projectId: string) { const value = await tx.getInbox(id); if (!value || value.projectId !== projectId) return fail("NOT_FOUND", "inbox item not found"); return value; }
  private async dispatch(tx: OrchestrationTransaction, id: string, projectId: string) { const value = await tx.getDispatch(id); if (!value || value.projectId !== projectId) return fail("NOT_FOUND", "dispatch not found"); return value; }
}
