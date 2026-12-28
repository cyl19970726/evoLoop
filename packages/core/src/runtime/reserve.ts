import { isOwnSessionScope } from "@evoloop/contracts/own-session-store";
import { mayAccessSession, type AppliedResult, type BasisSet, type Command, type Principal, type RuntimeRecordEvent, type RuntimeRunRecord, type RuntimeSessionRecord, type TaskRevision } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { staffingReadLimitCode, type StaffingBypassCode } from "@evoloop/contracts/staffing";
import type { RuntimeProvider } from "@evoloop/contracts/runtime";
import type { Transaction } from "@evoloop/contracts/ports";
import { validateDispatchBasis } from "./basis.js";
import { requireAssignedSession } from "../session-assignments/dispatch.js";
import { canonicalEvaluationJson, nextAttemptOrdinal, taskSignature } from "../evaluation/index.js";
import { parseQueueHandoff } from "@evoloop/contracts/runtime-handoff";
import { canonicalTaskInputJson, taskInputSignature } from "../task-input.js";
import { sessionRuntimeProvider } from "../roles/runtime.js";
import { RoleRuleError } from "../roles/index.js";
import { assertRunReserveAvailable, taskDispatchConflict } from "../task-dispatch-guard.js";
import { wrongRole } from "../wrong-role.js";

import { KNOWN_REASONING_EFFORTS } from "../session-recovery.js";

type ReserveCommand = Extract<Command, { type: "runtime.session.reserve" | "runtime.session.close" | "runtime.run.reserve" | "runtime.run.interrupt" | "runtime.run.stop" | "runtime.run.abandonReadOnly" | "runtime.handoff.record" }>;
type Effect = { kind: string; entityId: string; version: number };
export interface ReserveContext {
  /** Server-observed exceptions, separate from the journalled command for replay. */
  bypassedStaffingChecks?: readonly StaffingBypassCode[];
  tx: Transaction;
  command: ReserveCommand;
  principal: Principal;
  now: string;
  nextId(): string;
  hash(value: string): string;
  /** Runtime for Sessions of Roles that are not bound yet; absent means codex. Never from a command. */
  runtimeProvider?: RuntimeProvider;
  /** Runtimes this service drives; absent means only the default. A bound Role's runtime must be one of them. */
  runtimeProviders?: readonly RuntimeProvider[];
  /** Internal claim from the same journalled transaction. Never accepted from a public command. */
  queueClaim?: {claimId:string;runId:string;operationId:string;taskId:string;sessionId:string;actorId:string};
}
const required = <T>(value: T | null, name: string): T => {
  if (value === null) throw new DomainError("NOT_FOUND", `${name} not found`);
  return value;
};
const applied = (operationId: string, entityId: string, version: number, revisionId?: string): AppliedResult => ({
  status: "applied", operationId, entityId, version, ...(revisionId ? { revisionId } : {}),
});
const requireSessionScope = (principal: Principal, projectId: string, sessionId: string): void => {
  if (!mayAccessSession(principal, projectId, sessionId))
    throw new DomainError("FORBIDDEN", "This identity is not granted access to that Session");
};

export async function reserveRuntime({ tx, command, principal, now, nextId, hash, queueClaim, runtimeProvider, runtimeProviders, bypassedStaffingChecks = [] }: ReserveContext): Promise<{ result: AppliedResult; effects: Effect[] }> {
  if (command.type === "runtime.handoff.record") {
    const run = required(await tx.getRuntimeRun(command.runId), "runtime run");
    requireSessionScope(principal, command.projectId, run.sessionId);
    if (run.state !== "completed") throw new DomainError("RUN_NOT_COMPLETED", "handoff follows a completed native run");
    const events = await tx.listRuntimeEvents(run.id);
    const stages = ["received","read","adopted","effect"] as const;
    const n = stages.indexOf(command.stage);
    if (events.some(e=>e.kind===`handoff.${command.stage}` && e.actorId===principal.actorId)) throw new DomainError("HANDOFF_ALREADY_RECORDED", "this actor already recorded this handoff stage");
    if (n>0 && !events.some(e=>e.kind===`handoff.${stages[n-1]}` && e.actorId===principal.actorId)) throw new DomainError("HANDOFF_ORDER", "this actor must record the previous handoff stage first");
    await tx.appendRuntimeEvent(event(command.projectId,nextId(),run.id,run.sessionId,`handoff.${command.stage}`,`Attributed ${command.stage} receipt: ${command.evidence}`,run.nativeTurnId,principal.actorId,now));
    return {result:applied(command.operationId,run.id,run.version),effects:[{kind:`runtime.handoff.${command.stage}`,entityId:run.id,version:run.version}]};
  }
  if (command.type === "runtime.run.abandonReadOnly") {
    const run = required(await tx.getRuntimeRun(command.runId), "runtime run");
    const session = required(await tx.getRuntimeSession(run.sessionId), "runtime session");
    requireSessionScope(principal, command.projectId, run.sessionId);
    if (run.version !== command.expectedVersion) throw new DomainError("VERSION_CONFLICT", "run changed", run.version);
    if (run.state !== "unknown" || run.nativeTurnId || session.sandbox !== "read-only") throw new DomainError("RUN_NOT_ABANDONABLE", "only an unbound unknown read-only run can be abandoned after review");
    const detail = `Reviewer abandoned uncertain read-only dispatch. This is not proof of external completion or non-execution. Old native session closed to further dispatch. Reason: ${command.reason} Evidence: ${command.evidence}`;
    await tx.updateRuntimeRun({ ...run, state: "failed", version: run.version + 1, resultSummary: detail, updatedAt: now }, run.version);
    await tx.updateRuntimeSession({ ...session, state: "closed", version: session.version + 1, updatedAt: now }, session.version);
    await tx.appendRuntimeEvent(event(command.projectId, nextId(), run.id, session.id, "run.reviewed", detail, null, principal.actorId, now));
    return { result: applied(command.operationId, run.id, run.version + 1), effects: [{ kind: "runtime.run.reviewed", entityId: run.id, version: run.version + 1 }] };
  }
  if (command.type === "runtime.run.interrupt") {
    const run = required(await tx.getRuntimeRun(command.runId), "runtime run");
    requireSessionScope(principal, command.projectId, run.sessionId);
    if (!run.nativeTurnId || !["running", "unknown"].includes(run.state)) {
      throw new DomainError("TURN_NOT_INTERRUPTIBLE", "only a known active turn can be interrupted");
    }
    if (run.interruptRequested) throw new DomainError("INTERRUPT_ALREADY_REQUESTED", "interrupt is already pending");
    await tx.updateRuntimeRun({ ...run, version: run.version + 1, interruptRequested: true, updatedAt: now }, run.version);
    await tx.appendRuntimeEvent(event(command.projectId, nextId(), run.id, run.sessionId, "run.interruptRequested", command.reason, run.nativeTurnId, principal.actorId, now));
    return { result: applied(command.operationId, run.id, run.version + 1), effects: [{ kind: "runtime.run.interruptRequested", entityId: run.id, version: run.version + 1 }] };
  }
  if (command.type === "runtime.run.stop") {
    const run = required(await tx.getRuntimeRun(command.runId), "runtime run");
    requireSessionScope(principal, command.projectId, run.sessionId);
    if (run.version !== command.expectedVersion) throw new DomainError("VERSION_CONFLICT", "run changed", run.version);
    if (run.stopRequestedAt) throw new DomainError("STOP_ALREADY_REQUESTED", "this Run already has a stop request");
    if (!(["requested", "dispatching", "running", "unknown"] as string[]).includes(run.state))
      throw new DomainError("RUN_TERMINAL", "only a Run that has not ended can be stopped");
    // One marker on the existing Run; the submission, delivery, gate and notice rules key off it (migration 078).
    const marked = { ...run, version: run.version + 1, stopRequestedAt: now, stopReason: command.reason, stopRequestedBy: principal.actorId, updatedAt: now };
    let next: typeof run;
    let detail: string;
    if (run.state === "requested") {
      // Never dispatched: it cannot start any more.
      next = { ...marked, state: "failed", resultSummary: `Stopped before dispatch on request: ${command.reason}`.slice(0, 4000) };
      detail = `Stopped before dispatch: ${command.reason}`;
    } else if (run.nativeTurnId) {
      // A known Turn: the existing interrupt path (runner -> adapter) ends it; the terminal state is what the runtime observes.
      next = { ...marked, interruptRequested: true };
      detail = run.state === "unknown"
        ? `Stop requested on an unknown Run with a known Turn; the Turn is interrupted and the end read back, then its gate opens: ${command.reason}`
        : `Stop requested; interrupting the running Turn: ${command.reason}`;
    } else {
      // Dispatching with no Turn yet: a native start may be in flight, so do not call it failed; the Turn is interrupted when it binds.
      next = marked;
      detail = run.state === "unknown"
        ? `Stop requested on an unknown Run with no known Turn; it stays unknown until its end is read back, and its gate opens then: ${command.reason}`
        : `Stop requested while dispatching; the Turn is interrupted as soon as it binds: ${command.reason}`;
    }
    await tx.updateRuntimeRun(next, run.version);
    await tx.appendRuntimeEvent(event(command.projectId, nextId(), run.id, run.sessionId, "run.stopRequested", detail, run.nativeTurnId, principal.actorId, now));
    return { result: applied(command.operationId, run.id, next.version), effects: [{ kind: "runtime.run.stopRequested", entityId: run.id, version: next.version }] };
  }
  if (command.type === "runtime.session.reserve") {
    if (command.sandbox !== "danger-full-access" || command.approvalPolicy !== "never")
      throw new DomainError("FULL_EXECUTION_REQUIRED", "New Sessions require the full execution profile");
    if (await tx.getRuntimeSession(command.sessionId)) throw new DomainError("ALREADY_EXISTS", "runtime session exists");
    if (command.cwd.split("/").some((segment, index) => index > 0 && (segment === "" || segment === "." || segment === ".."))) {
      throw new DomainError("INVALID_CWD", "runtime cwd must be a normalized absolute path");
    }
    // role.yml `runtime.provider` binds the Role at its first Session and refuses a Session of another runtime.
    const declaredProvider = (await tx.roleSettings?.get(command.roleId))?.spec?.runtime?.provider;
    const defaultProvider = declaredProvider ?? runtimeProvider ?? "codex";
    let resolved: Awaited<ReturnType<typeof sessionRuntimeProvider>>;
    try {
      resolved = await sessionRuntimeProvider(tx, { projectId: command.projectId, roleId: command.roleId, operationId: command.operationId,
        actorId: principal.actorId, nowUtc: now, defaultProvider, availableProviders: runtimeProviders ?? [defaultProvider] });
    } catch (error) {
      if (error instanceof RoleRuleError) throw new DomainError(error.code, error.message, error.currentVersion);
      throw error;
    }
    const provider = resolved.provider;
    if (declaredProvider && provider !== declaredProvider)
      throw new DomainError("ROLE_RUNTIME_MISMATCH", `The Role's role.yml names ${declaredProvider}, but the Role is bound to ${provider}`);
    if(command.reasoningEffort&&(command.sandbox!=="danger-full-access"||command.approvalPolicy!=="never"||!command.model))
      throw new DomainError("EXECUTION_PROFILE_UNSUPPORTED","Initial effort requires an explicit model and full Session profile");
    if(command.reasoningEffort&&!KNOWN_REASONING_EFFORTS.has(command.reasoningEffort))
      throw new DomainError("REASONING_EFFORT_UNKNOWN","Select a supported reasoning effort for the new Session");
    if(provider!=="codex"&&command.reasoningEffort==="minimal")
      throw new DomainError("REASONING_EFFORT_UNSUPPORTED","Claude does not support minimal reasoning effort");
    const session: RuntimeSessionRecord = {
      projectId: command.projectId, id: command.sessionId, roleId: command.roleId,
      cwd: command.cwd, authorizationScope: command.authorizationScope,
      model: command.model ?? null, sandbox: command.sandbox,
      approvalPolicy: command.approvalPolicy, state: "reserved", version: 1,
      nativeThreadId: null, nativeSessionId: null, operationId: command.operationId,
      actorId: principal.actorId, createdAt: now, updatedAt: now,
      ...(provider !== "codex" ? { runtimeProvider: provider } : {}),
    };
    let detail = "Session reserved before external creation";
    if (command.staffingException && bypassedStaffingChecks.length) {
      const bypass = bypassedStaffingChecks.includes(staffingReadLimitCode) ? "staffing check incomplete; allowed by exception" : "staffing exception";
      detail += `; ${bypass} (${bypassedStaffingChecks.join(", ")}): ${command.staffingException}`;
    }
    await tx.insertRuntimeSession(session,command.reasoningEffort);
    await tx.appendRuntimeEvent(event(command.projectId, nextId(), null, session.id, "session.reserved",
      detail,
      null, principal.actorId, now));
    const effects: Effect[] = [{ kind: "runtime.session.reserved", entityId: session.id, version: 1 }];
    if (resolved.bound) effects.push({ kind: "role.runtime", entityId: resolved.bound.roleId, version: resolved.bound.revision });
    return { result: applied(command.operationId, session.id, 1), effects };
  }

  if (command.type === "runtime.session.close") {
    const session = required(await tx.getRuntimeSession(command.sessionId), "runtime session");
    if (session.version !== command.expectedVersion) throw new DomainError("VERSION_CONFLICT", "session changed", session.version);
    if (session.state !== "ready" || !session.nativeThreadId || !session.nativeSessionId)
      throw new DomainError("SESSION_NOT_READY", "only a bound ready session can close normally");
    if ((await tx.listRuntimeRuns()).some(run => run.sessionId === session.id && ["requested", "dispatching", "running", "unknown"].includes(run.state)))
      throw new DomainError("SESSION_BUSY", "session has active or unresolved work");
    await tx.sessionMessages?.assertSessionVacant(session.id,true);
    try { await tx.queue?.assertQueueSessionVacant(session.id); }
    catch { throw new DomainError("QUEUE_OCCUPIED", "session has an unreleased queue claim"); }
    const next = { ...session, state: "closing" as const, closeOperationId: command.operationId,
      closeAttemptedAt: null, closeVerifiedAt: null, version: session.version + 1, updatedAt: now };
    await tx.updateRuntimeSession(next, session.version);
    await tx.appendRuntimeEvent(event(command.projectId, nextId(), null, session.id, "session.closeRequested", command.reason, null, principal.actorId, now));
    return { result: applied(command.operationId, session.id, next.version), effects: [{ kind: "runtime.session.closeRequested", entityId: session.id, version: next.version }] };
  }

  const session = required(await tx.getRuntimeSession(command.sessionId), "runtime session");
  if (isOwnSessionScope(session.authorizationScope)) throw new DomainError("OWN_SESSION", "使用者自己开的会话不接任务。");
  if (session.state !== "ready" || !session.nativeThreadId) throw new DomainError("SESSION_NOT_READY", "only a bound project-owned session can run");
  if (session.sandbox !== "danger-full-access" || session.approvalPolicy !== "never")
    throw new DomainError("FULL_EXECUTION_REQUIRED", "Upgrade the Session execution profile before starting new work");
  await tx.recovery?.assertStartupAllowed(session.id,'run',command.runId);
  const task = required(await tx.getTask(command.taskId), "task");
  await requireAssignedSession(tx, task, command.sessionId, !!queueClaim,
    !queueClaim && !command.evaluation
      ? async () => {
        await assertRunReserveAvailable(tx, task, command.operationId, {
          principal, sessionId: session.id, input: command.input,
        });
        throw new DomainError("ASSIGNMENT_STALE",
          "分派仍指向旧的 Task 修订（task.start 会使既有分派过期）；未创建 Run。" +
          "要按 Run 做，用 line.append 把任务排进会话队伍：系统会请对方确认，再开 Run。手动预留仍按 task.start → task.assignment.set（接收者写 Session 实际使用的业务 CLI 身份）→ 对方确认 → runtime.run.reserve；只直接 task.assignment.set 时，对方收到通知后在那一轮里自己做，不开 Run。");
      }
      : undefined);
  try { await tx.queue?.assertQueueVacant(task.id,session.id,queueClaim?.claimId,queueClaim?.runId,queueClaim?.operationId); }
  catch { throw new DomainError("QUEUE_OCCUPIED", "Task or Session has an unreleased queue claim"); }
  if(queueClaim && (queueClaim.runId!==command.runId||queueClaim.operationId!==command.operationId||queueClaim.taskId!==task.id||queueClaim.sessionId!==session.id))
    throw new DomainError("QUEUE_CLAIM_MISMATCH", "queue reservation does not match its active claim");
  if (task.version !== command.expectedVersion) throw new DomainError("VERSION_CONFLICT", `Task version mismatch: expectedVersion must be the Task's current version (now ${task.version}), not a Session version; or the Task changed since dispatch was requested`, task.version);
  const guardConflict = !queueClaim && !command.evaluation ? await taskDispatchConflict(tx, task) : null;
  if (guardConflict && !guardConflict.delivery && !guardConflict.run)
    await tx.sessionLines?.assertNotQueuedInLine(task.id, command.operationId);
  if (task.state !== "in_progress") {
    throw new DomainError("TASK_NOT_READY", "only explicitly started in-progress tasks may dispatch");
  }
  if ((await tx.listRuntimeRuns()).some(run => run.sessionId === session.id && ["requested", "dispatching", "running", "unknown"].includes(run.state))) {
    throw new DomainError("SESSION_BUSY", "an earlier run in this session is still active or unresolved");
  }
  await tx.sessionMessages?.assertSessionVacant(session.id);
  if ((await tx.listRuntimeRuns(task.id)).some(run => ["requested", "dispatching", "running", "unknown"].includes(run.state))) {
    throw new DomainError("TASK_BUSY", "an earlier run for this task is still active or unresolved");
  }
  if (task.owner !== session.roleId) throw await wrongRole(tx, task, session.roleId);
  if ((await tx.listImpacts(task.id)).some(item => item.state === "pending")) {
    throw new DomainError("PENDING_BASIS_REVIEW", "review pending basis impacts before dispatch");
  }
  const dependencyBlockers = await tx.listTaskDependencyBlockers?.(task.id) ?? [];
  if (dependencyBlockers.length)
    throw new DomainError("TASK_DEPENDENCY_BLOCKED",
      `前置任务还没到位，现在不能派发。一般的前置要验收通过并关闭；要真用过才算完成的前置，要先“交了”。还差：${dependencyBlockers.slice(0, 3)
        .map(item => `${item.title} (${item.currentRevisionId})`).join("、")}`);
  // Keep queue/dependency failures in their existing order, then apply the shared delivery guard before any write.
  // Evaluation reserves are a controlled internal route: each attempt derives a fresh Task revision and a fresh Session.
  // An adopted resident-queue claim has its own reviewed gate. All other ordinary reserves must pass the guard, except
  // an exact still-current Task-answer continuation, which is validated against its fixed collaboration event.
  if (!queueClaim && !command.evaluation)
    await assertRunReserveAvailable(tx, task, command.operationId, {
      principal, sessionId: session.id, input: command.input,
    });
  await tx.sessionLines?.assertNotQueuedInLine(task.id, command.operationId);
  const previous = required(await tx.getTaskRevision(task.id, task.currentRevisionId), "task revision");
  const originalBasis = required(previous.basisSetId ? await tx.getBasisSet(task.id, previous.id, previous.basisSetId) : null, "sealed basis");
  const previousExternal = command.evaluation ? await tx.listTaskExternalSnapshot(task.id, previous.id) : [];
  await validateDispatchBasis(tx, task.id, originalBasis);
  if (await tx.getRuntimeRun(command.runId)) throw new DomainError("ALREADY_EXISTS", "runtime run exists");
  let evaluation: Awaited<ReturnType<Transaction["getEvaluation"]>> = null;
  if (command.evaluation) {
    evaluation = required(await tx.getEvaluation(command.evaluation.evaluationId, command.evaluation.revisionId), "frozen evaluation");
    const chosen = evaluation.definition.conditions.find(item => item.id === command.evaluation?.conditionId);
    if (evaluation.definition.case.id !== command.evaluation.caseId || !chosen ||
      evaluation.definition.case.taskId !== task.id || command.input !== evaluation.definition.case.commonInput)
      throw new DomainError("EVALUATION_INPUT_MISMATCH", "Run must use the frozen case, condition and common instruction");
    if (!session.model || session.model !== chosen.model || session.cwd !== chosen.environment.cwd ||
      session.authorizationScope !== chosen.environment.authorizationScope ||
      session.sandbox !== chosen.environment.sandbox || session.approvalPolicy !== chosen.environment.approvalPolicy)
      throw new DomainError("EVALUATION_ENV_MISMATCH", "Session model or declared environment differs from the frozen condition");
    if ((await tx.listRuntimeRuns()).some(run => run.sessionId === session.id))
      throw new DomainError("EVALUATION_SESSION_REUSED", "Each evaluation attempt requires a fresh unused owned session");
    const source = evaluation.definition.case;
    const actual = await taskSignature(tx, task);
    if (canonicalEvaluationJson(actual) !== canonicalEvaluationJson(source.sourceSignature))
      throw new DomainError("EVALUATION_SOURCE_CHANGED", "Task business signature changed since the case was frozen");
    if (actual.external.some(item => item.kind === "wiki"))
      throw new DomainError("WIKI_REQUIRED_BY_TASK", "Direct condition cannot remove a required Task Wiki source");
  }
  // This is the dispatch freeze: the new active revision and sealed basis become the run's immutable keys.
  const revisionId = nextId();
  const basisSetId = nextId();
  const revision: TaskRevision = {
    ...previous, id: revisionId, version: task.version + 1, state: "in_progress",
    basisSetId, actorId: principal.actorId, reason: "Runtime dispatch reserved", createdAt: now,
  };
  const basis: BasisSet = {
    ...originalBasis, id: basisSetId, taskRevisionId: revisionId,
    members: originalBasis.members.map(item => ({ ...item })),
  };
  await tx.insertTaskRevision(revision);
  await tx.insertSealedBasisSet(basis);
  if (command.evaluation) {
    // PG's existing task_revision trigger snapshots current heads. Reject drift instead of inserting duplicates.
    const actualExternal = await tx.listTaskExternalSnapshot(task.id, revisionId);
    const keys = (items: typeof actualExternal) => items.map(item =>
      `${item.slotId}:${item.version}:${item.id}:${item.kind}:${item.referenceId}:${item.revision}:${item.contentHash}`).sort().join("|");
    if (keys(actualExternal) !== keys(previousExternal))
      throw new DomainError("EVALUATION_EXTERNAL_CHANGED", "Current external heads differ from the frozen Task sources");
  }
  await tx.updateTask({ ...task, version: revision.version, currentRevisionId: revisionId, state: "in_progress" }, task.version);
  const attemptId = command.evaluation ? nextId() : null;
  const queueHandoff=queueClaim ? parseQueueHandoff(command.input) : null;
  if(queueHandoff && (queueHandoff.taskId!==task.id || queueHandoff.taskRevisionId!==previous.id ||
    queueHandoff.basisSetId!==originalBasis.id)) {
    throw new DomainError("RUN_INPUT_MISMATCH","Queue handoff does not cite the fixed source Task and basis");
  }
  const input=queueHandoff ? JSON.stringify({...queueHandoff,taskRevisionId:revisionId,basisSetId}) : command.input;
  const run: RuntimeRunRecord = {
    projectId: command.projectId, id: command.runId, taskId: task.id,
    taskRevisionId: revisionId, basisSetId, sessionId: session.id,
    operationId: command.operationId, input, inputHash: hash(input),
    state: "requested", version: 1, nativeTurnId: null, interruptRequested: false,
    resultSummary: null, actorId: principal.actorId, createdAt: now, updatedAt: now,
    ...(session.executionProfile ? {executionProfile:{
      revisionId:session.executionProfile.revision.revisionId,version:session.executionProfile.revision.version,
      model:session.executionProfile.revision.model,
      ...(session.executionProfile.revision.reasoningEffort?{reasoningEffort:session.executionProfile.revision.reasoningEffort}:{}),
      sandbox:session.sandbox,approvalPolicy:session.approvalPolicy,
      cwd:session.cwd,authorizationScope:session.authorizationScope,provenance:session.executionProfile.revision.provenance,
    }} : {}),
    ...(command.evaluation ? { evaluationBinding: { ...command.evaluation,
      sourceTaskRevisionId: evaluation!.definition.case.sourceTaskRevisionId,
      actualTaskRevisionId: revisionId, attemptId: attemptId! }, evaluationPacket: null } : {}),
  };
  await tx.insertRuntimeRun(run);
  // Keep an unacknowledged owned assignment actionable in the existing Session workspace.
  // Only the same Session and identical fixed business input may follow this dispatch freeze;
  // the previous assignment revision remains in history and no receipt is inferred.
  const assignment = await tx.sessionAssignments?.getTaskSessionAssignment(task.id);
  let assignmentEffect: Effect | null = null;
  if (assignment?.state === "assigned" && assignment.taskRevisionId === previous.id &&
    assignment.target.kind === "owned" && assignment.target.sessionId === session.id) {
    const before = canonicalTaskInputJson(await taskInputSignature(tx, task, previous.id));
    const after = canonicalTaskInputJson(await taskInputSignature(tx, task, revision.id));
    if (before === after) {
      const nextAssignment = { ...assignment, taskRevisionId: revision.id,
        version: assignment.version + 1, actorId: queueClaim?.actorId ?? principal.actorId,
        reason: "Runtime dispatch reserved with unchanged Task input", updatedAt: now };
      await tx.sessionAssignments!.saveTaskSessionAssignment(nextAssignment, assignment.version);
      assignmentEffect = { kind: "task.assignment.set", entityId: task.id, version: nextAssignment.version };
    }
  }
  if (command.evaluation) {
    const attempts = await tx.listEvaluationAttempts(command.evaluation.evaluationId, command.evaluation.revisionId);
    await tx.insertEvaluationAttempt({ projectId: command.projectId, id: attemptId!,
      evaluationId: command.evaluation.evaluationId, revisionId: command.evaluation.revisionId,
      caseId: command.evaluation.caseId, conditionId: command.evaluation.conditionId,
      ordinal: nextAttemptOrdinal(attempts, command.evaluation.caseId, command.evaluation.conditionId),
      runId: run.id, sourceTaskRevisionId: evaluation!.definition.case.sourceTaskRevisionId,
      actualTaskRevisionId: revisionId, sessionId: session.id, actorId: principal.actorId, createdAt: now });
  }
  await tx.appendRuntimeEvent(event(command.projectId, nextId(), run.id, session.id, "run.requested", "Run reserved; no external turn started", null, principal.actorId, now));
  return { result: applied(command.operationId, run.id, 1, revision.id), effects: [
    { kind: "task", entityId: task.id, version: task.version + 1 },
    ...(assignmentEffect ? [assignmentEffect] : []),
    { kind: "runtime.run.requested", entityId: run.id, version: 1 },
  ] };
}

export function event(projectId: string, id: string, runId: string | null, sessionId: string | null,
  kind: RuntimeRecordEvent["kind"], detail: string, nativeTurnId: string | null,
  actorId: string, createdAt: string, cursor: string | null = null, itemsDigest: string | null = null): RuntimeRecordEvent {
  return { projectId, id, runId, sessionId, kind, detail, nativeTurnId, cursor, itemsDigest, actorId, createdAt };
}
