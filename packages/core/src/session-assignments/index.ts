import { isOwnSessionScope } from "@evoloop/contracts/own-session-store";
import { hasDecisionAuthority, hasPermission, type AppliedResult, type Principal, type Task } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { SessionAssignmentCommand, SessionAssignmentTransaction, SessionProfileRecord, TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import type { SessionTarget } from "@evoloop/contracts/session-work";
import type { SessionIdentity } from "@evoloop/contracts/session-identity";
import { fallbackSessionIdentity } from "@evoloop/contracts/session-identity";
import { canonicalTaskInputJson, taskInputSignature } from "../task-input.js";
import { assertTaskDispatchAvailable } from "../task-dispatch-guard.js";
import { assertImprovementAgreed } from "../improvement-gate.js";
import { takesNewWork } from "../roles/index.js";
import { wrongRole } from "../wrong-role.js";

type AssignmentTx = Transaction & { sessionAssignments?: SessionAssignmentTransaction };
export interface SessionAssignmentContext {
  tx: AssignmentTx; command: SessionAssignmentCommand; principal: Principal; now: string;
  /** The team file lets this identity decide it, as the leader of the Task's squad; requireSquadLead looked in this transaction. */
  squadLead?: boolean;
}
const fail = (code: string, message: string, version?: number): never => { throw new DomainError(code, message, version); };
const requireRecord = <T>(value: T | null, name: string): T => value ?? fail("NOT_FOUND", `${name} not found`);
const ensureVersion = (actual: number, expected: number, name: string): void => {
  if (actual !== expected) fail("VERSION_CONFLICT", `${name} version changed`, actual);
};
async function targetRole(tx: Transaction, projectId: string, target: SessionTarget, allowInactive = false): Promise<string> {
  if (target.kind === "owned") {
    const session = requireRecord(await tx.getRuntimeSession(target.sessionId), "Session");
    if (session.projectId !== projectId) fail("PROJECT_SCOPE", "Session belongs to another project");
    if (isOwnSessionScope(session.authorizationScope)) fail("OWN_SESSION", "使用者自己开的会话不接任务。");
    if (!allowInactive && session.state !== "ready") fail("SESSION_UNAVAILABLE", "Owned Session must be ready");
    return session.roleId;
  }
  const link = requireRecord(await tx.getHostLink(target.linkId), "Host link");
  if (link.projectId !== projectId) fail("PROJECT_SCOPE", "Host link belongs to another project");
  if (link.host.kind !== "external") fail("TARGET_MISMATCH", "External target requires an external HostLink");
  if (!allowInactive && link.state === "revoked") fail("HOST_REVOKED", "Host link is revoked");
  return link.roleId;
}
function result(command: SessionAssignmentCommand, entityId: string, version: number): AppliedResult {
  return { status: "applied", operationId: command.operationId, entityId, version };
}
/** A dispatch freezes a new revision without changing the assigned business input. */
async function acknowledgedRevision(tx: Transaction, task: Task,
  assignment: TaskSessionAssignment, direct: boolean): Promise<string> {
  if (task.currentRevisionId === assignment.taskRevisionId) return assignment.taskRevisionId;
  const changed = () => fail("BASELINE_CHANGED", "Task revision changed; make a new assignment", task.version);
  if (!direct || assignment.target.kind !== "owned") return changed();
  const sessionId = assignment.target.sessionId;
  const original = await tx.getTaskRevision(task.id, assignment.taskRevisionId);
  const current = await tx.getTaskRevision(task.id, task.currentRevisionId);
  if (!original || !current || original.projectId !== task.projectId || current.projectId !== task.projectId ||
    original.taskId !== task.id || current.taskId !== task.id ||
    current.version !== original.version + 1 || current.version !== task.version ||
    current.reason !== "Runtime dispatch reserved") return changed();
  const runs = await tx.listRuntimeRuns(task.id);
  if (!runs.some(run => run.projectId === task.projectId && run.taskId === task.id &&
    run.taskRevisionId === current.id && run.sessionId === sessionId &&
    run.basisSetId === current.basisSetId)) return changed();
  const before = canonicalTaskInputJson(await taskInputSignature(tx, task, original.id));
  const after = canonicalTaskInputJson(await taskInputSignature(tx, task, current.id));
  if (before !== after) return changed();
  return current.id;
}
/** The WorkflowService owns operation-journal idempotence and transaction boundaries. */
export async function applySessionAssignment({ tx, command, principal, now, squadLead = false }: SessionAssignmentContext): Promise<AppliedResult> {
  if (!hasPermission(principal, command.projectId, "task"))
    fail("FORBIDDEN", "Actual project principal with Task access required");
  const store = tx.sessionAssignments ?? fail("CAPABILITY_UNAVAILABLE", "Session assignment storage is unavailable");
  if (command.type === "session.identity.set") {
    await targetRole(tx, command.projectId, command.target, true);
    const previous = requireRecord(await store.getSessionIdentity(command.target), "Session identity");
    ensureVersion(previous.version, command.expectedVersion, "Session identity");
    const identity: SessionIdentity = { ...previous, version: previous.version + 1,
      color: command.color, mark: command.mark, actorId: principal.actorId,
      reason: command.reason, updatedAt: now };
    await store.saveSessionIdentity(identity, previous.version);
    return result(command, command.target.kind === "owned" ? command.target.sessionId : command.target.linkId, identity.version);
  }
  if (command.type === "session.profile.set") {
    if (!hasDecisionAuthority(principal, command.projectId, "session")) fail("FORBIDDEN", "Session profile requires Session decision authority");
    await targetRole(tx, command.projectId, command.target, true);
    const previous = await store.getSessionProfile(command.target);
    ensureVersion(previous?.version ?? 0, command.expectedVersion, "Session profile");
    const visual = previous?.identityColor && previous.identityMark
      ? { color: previous.identityColor, mark: previous.identityMark }
      : fallbackSessionIdentity(command.target);
    const profile: SessionProfileRecord = { projectId: command.projectId, target: command.target,
      version: command.expectedVersion + 1, displayName: command.displayName, purpose: command.purpose,
      membership: command.membership, tenure: command.tenure, actorId: principal.actorId,
      identityColor: visual.color, identityMark: visual.mark, reason: command.reason, updatedAt: now };
    await store.saveSessionProfile(profile, command.expectedVersion);
    return result(command, command.target.kind === "owned" ? command.target.sessionId : command.target.linkId, profile.version);
  }
  const task = requireRecord(await tx.getTask(command.taskId), "Task");
  if (task.projectId !== command.projectId) fail("PROJECT_SCOPE", "Task belongs to another project");
  const previous = await store.getTaskSessionAssignment(task.id);
  ensureVersion(previous?.version ?? 0, command.expectedVersion, "Task assignment");
  if (command.type !== "task.assignment.release") ensureVersion(task.version, command.expectedTaskVersion, "Task");
  if (command.type === "task.assignment.release")
    await tx.sessionLines?.assertNotQueuedInLine(task.id, command.operationId);
  if (command.type === "task.assignment.set") {
    if (!squadLead && !hasDecisionAuthority(principal, command.projectId, "task")) fail("FORBIDDEN", "Assignment requires Task decision authority");
    // Ending releases an unconfirmed assignment; assigning the ended Task again would leave it unconfirmed, and told, once more.
    if (task.state === "done" || task.state === "cancelled") fail("TASK_NOT_OPEN", "已结束的任务不能再派；要再做，先 task.reopen。");
    const roleId = await targetRole(tx, command.projectId, command.target);
    if (task.owner !== roleId) throw await wrongRole(tx, task, roleId);
    const role = requireRecord(await tx.getRole(roleId), "Role");
    // A first proposal still waiting could always be assigned to; whether it should be is not decided here.
    if (role.state !== "candidate" && !await takesNewWork(role, tx))
      fail("ROLE_UNAVAILABLE", "Target Role cannot receive an assignment");
    await assertTaskDispatchAvailable(tx, task, command.operationId);
    await assertImprovementAgreed(tx, task, command.operationId);
    await tx.sessionLines?.assertNotQueuedInLine(task.id, command.operationId);
    await store.assertTaskAssignmentMovable(task.id);
    const record: TaskSessionAssignment = { projectId: command.projectId, taskId: task.id,
      version: command.expectedVersion + 1, taskRevisionId: task.currentRevisionId, target: command.target,
      recipientActorId: command.recipientActorId, state: "assigned", ack: null,
      actorId: principal.actorId, reason: command.reason, updatedAt: now };
    await store.saveTaskSessionAssignment(record, command.expectedVersion);
    return result(command, task.id, record.version);
  }
  if (!previous || previous.state === "released") throw new DomainError("ASSIGNMENT_INACTIVE", "Task has no active assignment");
  if (command.type === "task.assignment.release") {
    if (!squadLead && !hasDecisionAuthority(principal, command.projectId, "task")) fail("FORBIDDEN", "Release requires Task decision authority");
    await store.assertTaskAssignmentMovable(task.id);
    const record: TaskSessionAssignment = { ...previous, version: previous.version + 1, state: "released",
      actorId: principal.actorId, reason: command.reason, updatedAt: now };
    await store.saveTaskSessionAssignment(record, previous.version);
    return result(command, task.id, record.version);
  }
  if (previous.state === "accepted") fail("ALREADY_ACCEPTED", "Assignment acceptance already recorded");
  if (command.type === "task.assignment.acknowledge") {
    if (!previous.recipientActorId || previous.recipientActorId !== principal.actorId)
      fail("RECIPIENT_MISMATCH", "Only the designated recipient can acknowledge directly");
  } else if (!hasDecisionAuthority(principal, command.projectId, "task")) {
    fail("FORBIDDEN", "Observed acceptance requires Task decision authority");
  }
  if (command.type === "task.assignment.acknowledge" && command.verdict === undefined) {
    // While a Session line waits for this Task's execution confirmation, a plain acknowledgement says nothing it can act on.
    const waiting = await tx.sessionLines?.getLiveSessionLineEntryForTask(task.id);
    if (waiting?.state === "starting" && waiting.step === "confirm")
      fail("CONFIRMATION_VERDICT_REQUIRED", "This Task waits for your execution confirmation: acknowledge with verdict confirm (plan) or return (missing)");
  }
  const confirming = command.type === "task.assignment.acknowledge" && command.verdict !== undefined;
  if (confirming) {
    const verdict = command.verdict;
    if (!command.expectedRevisionId) fail("EXPECTED_REVISION_REQUIRED", "A confirmation names the Task revision it read");
    if (command.expectedRevisionId !== task.currentRevisionId || previous.taskRevisionId !== task.currentRevisionId)
      throw new DomainError("BASELINE_CHANGED", "Task revision changed; read it again before confirming", task.version);
    if (verdict === "confirm" && !command.plan) fail("PLAN_REQUIRED", "Confirming execution needs a short plan");
    if (verdict === "return" && !(command.missing?.length)) fail("MISSING_REQUIRED", "Returning a Task needs what is missing");
    if (verdict === "return") {
      const released: TaskSessionAssignment = { ...previous, version: previous.version + 1, state: "released",
        actorId: principal.actorId, reason: `Returned by the Session: ${command.missing!.join("; ")}`.slice(0, 4000), updatedAt: now };
      await store.saveTaskSessionAssignment(released, previous.version);
      await store.saveAssignmentConfirmation({ projectId: command.projectId, taskId: task.id, assignmentVersion: released.version,
        verdict: "return", plan: command.plan ?? null, missing: command.missing!, expectedRevisionId: command.expectedRevisionId,
        actorId: principal.actorId, at: now });
      return result(command, task.id, released.version);
    }
  }
  const taskRevisionId = await acknowledgedRevision(tx, task, previous, command.type === "task.assignment.acknowledge");
  const record: TaskSessionAssignment = { ...previous, version: previous.version + 1, taskRevisionId, state: "accepted",
    ack: { method: command.type === "task.assignment.acknowledge" ? "direct" : "lead-observed",
      actorId: command.type === "task.assignment.acknowledge" ? principal.actorId : null,
      observerActorId: principal.actorId, evidence: command.evidence, sourceRef: command.sourceRef ?? null, at: now },
    actorId: principal.actorId, reason: command.evidence, updatedAt: now };
  await store.saveTaskSessionAssignment(record, previous.version);
  if (confirming && command.type === "task.assignment.acknowledge")
    await store.saveAssignmentConfirmation({ projectId: command.projectId, taskId: task.id, assignmentVersion: record.version,
      verdict: "confirm", plan: command.plan!, missing: [], expectedRevisionId: command.expectedRevisionId!,
      actorId: principal.actorId, at: now });
  return result(command, task.id, record.version);
}
