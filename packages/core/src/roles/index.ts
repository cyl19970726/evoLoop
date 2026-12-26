import { hasDecisionAuthority, hasPermission, type Principal } from "@evoloop/contracts";
import { roleCommandSchema } from "@evoloop/contracts/roles";
import { defaultRoleSkillSelection } from "@evoloop/contracts/role-skills";
import type { RuntimeProvider } from "@evoloop/contracts/runtime";
import type { RoleCommand, RoleDecision, RoleReader, StoredRoleProposal, RoleHandoff, RoleHandoffEvent, RoleProposal, RoleRecord, RoleRevision, RoleSessionBinding, RoleTransaction, RoleTrialReview } from "@evoloop/contracts/roles";

export class RoleRuleError extends Error {
  constructor(public readonly code: string, message: string, public readonly currentVersion?: number) { super(message); this.name = "RoleRuleError"; }
}
export interface RoleApplyContext { nowUtc: string; nextId(): string }
export interface RoleApplied { entityId: string; version: number; revisionId: string }

/**
 * The state and text a Role stands by. A revision that is not accepted yet (candidate or deferred) changes nothing: it is what was
 * accepted last. Null for a Role that was never accepted, is on its way out, or is closed. `standingRevisionSql` is the same in SQL.
 */
export async function standingOf<T extends Pick<RoleRecord, "id" | "state">>(role: T | null, reader: Pick<RoleReader, "getLastStandingRevision">): Promise<T | RoleRevision | null> {
  if (role?.state === "candidate" || role?.state === "deferred") return reader.getLastStandingRevision(role.id);
  return role?.state === "trial" || role?.state === "active" ? role : null;
}
/** Whether a Role may be given new work, and those named for it act for it: it stands. */
export const takesNewWork = async (role: Pick<RoleRecord, "id" | "state"> | null, reader: Pick<RoleReader, "getLastStandingRevision">): Promise<boolean> =>
  await standingOf(role, reader) !== null;
const fail = (code: string, message: string, version?: number): never => { throw new RoleRuleError(code, message, version); };
const date = (value: string) => Date.parse(value);

/**
 * Execute inside the caller's journalled UnitOfWork transaction. No runtime call or Task owner mutation occurs here.
 * `authority` is the principal whose management grant authorizes a delegated internal proposal (for example a
 * division decision); the recorded author stays `principal`.
 */
export async function applyRole(tx: RoleTransaction, principal: Principal, input: RoleCommand,
  context: RoleApplyContext, authority: Principal = principal): Promise<RoleApplied> {
  const parsed = roleCommandSchema.safeParse(input);
  if (!parsed.success) return fail("INVALID_COMMAND", parsed.error.message);
  const command = parsed.data;
  if (!hasPermission(authority, command.projectId, "management")) return fail("FORBIDDEN", "project management permission required");
  if (command.type !== "role.propose" && !hasDecisionAuthority(authority, command.projectId, "management"))
    return fail("FORBIDDEN", "role decision requires project management decision authority");
  if (!Number.isFinite(date(context.nowUtc))) return fail("INVALID_TIME", "nowUtc must be a valid instant");
  if (command.type === "role.runtime.set") return fail("INVALID_COMMAND", "role runtime commands are applied by applyRoleRuntime");
  if (command.type === "role.bootstrap") return fail("INVALID_COMMAND", "role.bootstrap is applied by applyRoleBootstrap");

  if (command.type === "role.propose") {
    await checkProposal(tx, command.proposal, context.nowUtc);
    const revisionId = context.nextId();
    const record: RoleRecord = { projectId: command.projectId, id: command.roleId, version: 1, currentRevisionId: revisionId, state: "candidate", proposal: command.proposal, proposedBy: principal.actorId, createdAtUtc: context.nowUtc, trialStartedAtUtc: null, reviewAtUtc: command.proposal.reviewAtUtc, mergeTargetRoleId: null };
    await tx.createRole(record, makeRevision(record, principal.actorId, "evidence-backed proposal", context.nowUtc));
    return { entityId: record.id, version: record.version, revisionId };
  }

  if (command.type === "role.revise") {
    // Appends one immutable revision to an existing Role: same roleId, version+1, back to candidate until role.decide.
    // Earlier revisions, decisions, reviews, Task owners and Sessions are not touched.
    const existing = await tx.getRole(command.roleId);
    if (!existing) return fail("NOT_FOUND", "role not found");
    if (existing.version !== command.expectedVersion) return fail("VERSION_CONFLICT", "role revision changed", existing.version);
    if (existing.state !== "candidate" && existing.state !== "trial" && existing.state !== "active")
      return fail("INVALID_STATE", `only a candidate, trial or active role can be revised (state: ${existing.state})`);
    // Only the bootstrapped first Role (its standing text has no first Task) may be revised without one, and such a
    // revision stays the system Lead: no first Task is the bootstrap's mark, so it cannot turn the Leader into a business Role.
    const firstTask = (proposal: object) => (proposal as { firstTaskId?: string }).firstTaskId;
    if (!firstTask(command.proposal)) {
      if (firstTask(existing.proposal))
        return fail("FIRST_TASK_REQUIRED", "a revision names the Role's first Task; only the project's bootstrapped first Role has none");
      if (command.proposal.templateKey !== "lead" || command.proposal.roleClass !== "system")
        return fail("INVALID_BOOTSTRAP_ROLE", "a revision without a first Task keeps the bootstrapped Role a system Lead (templateKey lead, roleClass system)");
    }
    await checkProposal(tx, command.proposal, context.nowUtc);
    const revised: RoleRecord = { ...existing, version: existing.version + 1, currentRevisionId: context.nextId(), state: "candidate",
      proposal: command.proposal, reviewAtUtc: command.proposal.reviewAtUtc };
    await tx.advanceRole(revised, existing.version, makeRevision(revised, principal.actorId, command.reason ?? "revised proposal", context.nowUtc));
    return { entityId: revised.id, version: revised.version, revisionId: revised.currentRevisionId };
  }

  const previous = await tx.getRole(command.roleId);
  if (!previous) return fail("NOT_FOUND", "role not found");
  if (previous.version !== command.expectedVersion) return fail("VERSION_CONFLICT", "role revision changed", previous.version);
  let state = previous.state, reviewAtUtc = previous.reviewAtUtc, mergeTargetRoleId = previous.mergeTargetRoleId, reason = "";
  let restored: RoleRevision | undefined;
  if (command.type === "role.decide") {
    if (state !== "candidate" && state !== "deferred") return fail("INVALID_STATE", "only candidate or deferred proposals can be decided");
    if (command.decision === "accept-trial" && date(previous.reviewAtUtc) <= date(context.nowUtc)) return fail("INVALID_TRIAL", "trial review date must still be in the future at acceptance");
    state = command.decision === "accept-trial" ? "trial" : command.decision === "reject" ? "rejected" : "deferred";
    reason = command.reason;
    // A Role accepted before (trial start recorded) is pending only a revision. Rejecting that revision returns the Role
    // to its last trial/active state and text, which its Sessions still work by, instead of closing the Role.
    if (command.decision === "reject" && previous.trialStartedAtUtc) {
      restored = await tx.getLastStandingRevision(previous.id) ?? undefined;
      if (restored) ({ state, reviewAtUtc, mergeTargetRoleId } = restored);
    }
  } else if (command.type === "role.review") {
    if (state !== "trial" && state !== "active") return fail("INVALID_STATE", "trial or active role required for review");
    if (command.decision === "continue-trial") {
      if (!command.nextReviewAtUtc || date(command.nextReviewAtUtc) <= date(context.nowUtc)) return fail("INVALID_REVIEW", "continuation requires a future review date");
      reviewAtUtc = command.nextReviewAtUtc;
    } else if (command.nextReviewAtUtc) return fail("INVALID_REVIEW", "next review date only applies to continuation");
    if (command.decision === "merge") {
      if (!command.mergeTargetRoleId || command.mergeTargetRoleId === command.roleId) return fail("INVALID_MERGE", "merge requires a distinct target role");
      const target = await tx.getRole(command.mergeTargetRoleId);
      if (!target || target.state !== "active") return fail("INVALID_MERGE", "merge target must be active in this project");
      mergeTargetRoleId = command.mergeTargetRoleId;
    } else if (command.mergeTargetRoleId) return fail("INVALID_MERGE", "merge target only applies to merge review");
    state = command.decision === "activate" ? "active" : command.decision === "continue-trial" ? "trial" : "retirement-pending";
    reason = command.reason;
  } else if (command.type === "role.handoff") {
    if (state !== "trial" && state !== "active" && state !== "retirement-pending") return fail("INVALID_STATE", "role is not in a handoff-capable state");
    if (command.targetRoleId === command.roleId) return fail("INVALID_HANDOFF", "handoff target must differ from source");
    const target = await tx.getRole(command.targetRoleId);
    if (!target || target.state !== "active") return fail("INVALID_HANDOFF", "target role must be active in this project");
    if (command.kind === "task") {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(command.sourceRef)) return fail("INVALID_HANDOFF", "task handoff source must be a Task ID");
      const task = await tx.getTask(command.sourceRef);
      if (!task || task.owner !== command.roleId || !command.observedTaskVersion || task.version !== command.observedTaskVersion || task.state === "done" || task.state === "cancelled") return fail("TASK_BASELINE_CONFLICT", "task owner and observed version must match unfinished work");
    }
    reason = `prepared ${command.kind} handoff`;
  } else if (command.type === "role.ackHandoff") {
    const handoff = await tx.getHandoff(command.handoffId);
    if (!handoff || handoff.roleId !== command.roleId || handoff.state !== "prepared") return fail("INVALID_HANDOFF", "prepared handoff not found");
    if (handoff.kind === "task") {
      const task = await tx.getTask(handoff.sourceRef);
      if (!task || task.owner !== handoff.targetRoleId || task.version <= (handoff.observedTaskVersion ?? 0)) return fail("TASK_TRANSFER_UNCONFIRMED", "Task workflow must explicitly transfer owner at a newer revision before acknowledgement");
    }
    reason = "handoff acknowledged";
  } else if (command.type === "role.bindSession") {
    if (state !== "trial" && state !== "active") return fail("INVALID_STATE", "role must be trial or active to bind a session");
    const session = await tx.getRuntimeSession(command.sessionId);
    if (!session || session.roleId !== command.roleId || session.state !== "ready" || !session.nativeThreadId) return fail("SESSION_UNOWNED", "only a ready project-owned runtime session already reserved for this role may be bound");
    reason = "runtime session binding";
  } else if (command.type === "role.classify") {
    if (state === "retired" || state === "rejected") return fail("INVALID_STATE", "closed role cannot be classified");
    const effectiveTemplateKey = command.templateKey === undefined ? previous.proposal.templateKey : command.templateKey;
    if (effectiveTemplateKey && (["lead","cognition","division"].includes(effectiveTemplateKey) ? "system" : "business") !== command.roleClass)
      return fail("INVALID_CLASS", "template class and Role class differ; clear or replace the template key explicitly");
    if (previous.proposal.roleClass === command.roleClass &&
        (command.templateKey === undefined || (previous.proposal.templateKey ?? null) === command.templateKey))
      return fail("UNCHANGED", "role classification is already current");
    reason = command.reason;
  } else {
    if (state !== "retirement-pending") return fail("INVALID_STATE", "review must request retirement or merge first");
    const handoffs = await tx.listUnacknowledgedHandoffs(command.roleId);
    const tasks = await tx.listUnfinishedOwnedTasks(command.roleId);
    const sessions = await tx.listOpenRuntimeSessions(command.roleId);
    if (handoffs.length || tasks.length || sessions.length) return fail("RETIREMENT_BLOCKED", `retirement requires acknowledged handoffs and no unfinished owned tasks or open/unknown sessions (${handoffs.length}/${tasks.length}/${sessions.length})`);
    state = "retired";
    reason = `${command.reason}; knowledge: ${command.knowledgeDisposition}; runtime: ${command.runtimeDisposition}`;
  }
  const nextProposal = { ...(restored?.proposal ?? previous.proposal) };
  if (command.type === "role.classify") {
    nextProposal.roleClass = command.roleClass;
    if (command.templateKey === null) delete nextProposal.templateKey;
    else if (command.templateKey !== undefined) nextProposal.templateKey = command.templateKey;
  }
  const next: RoleRecord = { ...previous, version: previous.version + 1, currentRevisionId: context.nextId(), state, reviewAtUtc, mergeTargetRoleId,
    proposal: nextProposal,
    trialStartedAtUtc: command.type === "role.decide" && command.decision === "accept-trial" ? context.nowUtc : previous.trialStartedAtUtc };
  const revision = makeRevision(next, principal.actorId, reason, context.nowUtc);
  await tx.advanceRole(next, previous.version, revision);
  if (command.type === "role.decide") {
    const value: RoleDecision = { projectId: next.projectId, id: context.nextId(), roleId: next.id, revisionId: revision.id, decision: command.decision, actorId: principal.actorId, reason: command.reason, createdAtUtc: context.nowUtc };
    await tx.addDecision(value);
  } else if (command.type === "role.review") {
    const value: RoleTrialReview = { projectId: next.projectId, id: context.nextId(), roleId: next.id, revisionId: revision.id, decision: command.decision, effectEvidence: command.effectEvidence, effectEvidenceRefs: command.effectEvidenceRefs, costEvidence: command.costEvidence, costEvidenceRefs: command.costEvidenceRefs, baselineComparison: command.baselineComparison, actorId: principal.actorId, reason: command.reason, createdAtUtc: context.nowUtc };
    await tx.addReview(value);
  } else if (command.type === "role.handoff") {
    const handoff: RoleHandoff = { projectId: next.projectId, id: command.handoffId, roleId: next.id, kind: command.kind, sourceRef: command.sourceRef, targetRoleId: command.targetRoleId, observedTaskVersion: command.observedTaskVersion ?? null, state: "prepared", preparedAtUtc: context.nowUtc, acknowledgedAtUtc: null };
    const event: RoleHandoffEvent = { projectId: next.projectId, id: context.nextId(), handoffId: handoff.id, roleId: next.id, state: "prepared", actorId: principal.actorId, note: command.note, createdAtUtc: context.nowUtc };
    await tx.addHandoff(handoff, event);
  } else if (command.type === "role.ackHandoff") {
    const handoff = (await tx.getHandoff(command.handoffId))!;
    const acknowledged: RoleHandoff = { ...handoff, state: "acknowledged", acknowledgedAtUtc: context.nowUtc };
    const event: RoleHandoffEvent = { projectId: next.projectId, id: context.nextId(), handoffId: handoff.id, roleId: next.id, state: "acknowledged", actorId: principal.actorId, note: command.note, createdAtUtc: context.nowUtc };
    await tx.acknowledgeHandoff(acknowledged, event);
  } else if (command.type === "role.bindSession") {
    const value: RoleSessionBinding = { projectId: next.projectId, id: context.nextId(), roleId: next.id, sessionId: command.sessionId, roleRevisionId: revision.id, actorId: principal.actorId, note: command.note, createdAtUtc: context.nowUtc };
    await tx.addSessionBinding(value);
  }
  return { entityId: next.id, version: next.version, revisionId: revision.id };
}

/**
 * Creates the one-time first Role of an empty project as an accepted trial Lead. The caller must have verified the
 * project.create operation and that no Role exists; this function only owns the atomic Role/decision rules.
 */
export async function applyRoleBootstrap(tx: RoleTransaction, principal: Principal, input: RoleCommand, context: RoleApplyContext): Promise<RoleApplied> {
  const parsed = roleCommandSchema.safeParse(input);
  if (!parsed.success || parsed.data.type !== "role.bootstrap") return fail("INVALID_COMMAND", parsed.success ? "role.bootstrap required" : parsed.error.message);
  const command = parsed.data;
  if (!hasDecisionAuthority(principal, command.projectId, "management"))
    return fail("FORBIDDEN", "role bootstrap requires project management decision authority");
  if (!Number.isFinite(date(context.nowUtc))) return fail("INVALID_TIME", "nowUtc must be a valid instant");
  checkProposalShape(command.proposal, context.nowUtc);
  if (command.proposal.templateKey !== "lead" || command.proposal.roleClass !== "system")
    return fail("INVALID_BOOTSTRAP_ROLE", "the first Role must be a system Lead");
  if (!command.proposal.evidence.some(item => item.sourceRef === `project:${command.projectId}`))
    return fail("INVALID_BOOTSTRAP_EVIDENCE", `bootstrap evidence must cite project:${command.projectId}`);
  const revisionId = context.nextId();
  const record: RoleRecord = {
    projectId: command.projectId, id: command.roleId, version: 1, currentRevisionId: revisionId,
    state: "trial", proposal: command.proposal, proposedBy: principal.actorId,
    createdAtUtc: context.nowUtc, trialStartedAtUtc: context.nowUtc,
    reviewAtUtc: command.proposal.reviewAtUtc, mergeTargetRoleId: null,
  };
  await tx.createRole(record, makeRevision(record, principal.actorId,
    `first Role bootstrap from project.create ${command.projectCreateOperationId}: ${command.reason}`, context.nowUtc));
  const decision: RoleDecision = {
    projectId: record.projectId, id: context.nextId(), roleId: record.id, revisionId,
    decision: "accept-trial", actorId: principal.actorId, reason: command.reason, createdAtUtc: context.nowUtc,
  };
  await tx.addDecision(decision);
  return { entityId: record.id, version: record.version, revisionId };
}

/**
 * The fixed Role the owner's own Sessions run under, one per runtime, created the first time one is opened: an accepted
 * trial Role bound to that runtime. It is not part of the team; the caller records it in own_session_role.
 */
export async function applyOwnSessionRole(tx: RoleTransaction, principal: Principal, input: { projectId: string; roleId: string;
  provider: RuntimeProvider; operationId: string }, context: RoleApplyContext): Promise<void> {
  if (!hasDecisionAuthority(principal, input.projectId, "management"))
    return fail("FORBIDDEN", "an own-session Role requires project management decision authority");
  const trialDays = 90;
  const reviewAtUtc = new Date(date(context.nowUtc) + trialDays * 86_400_000).toISOString();
  const revisionId = context.nextId();
  const source = { sourceRef: `project:${input.projectId}`, observedAtUtc: context.nowUtc };
  const record: RoleRecord = {
    projectId: input.projectId, id: input.roleId, version: 1, currentRevisionId: revisionId, state: "trial",
    proposedBy: principal.actorId, createdAtUtc: context.nowUtc, trialStartedAtUtc: context.nowUtc, reviewAtUtc, mergeTargetRoleId: null,
    proposal: {
      title: `你的会话（${input.provider === "claude" ? "Claude" : "Codex"}）`, roleClass: "business",
      goal: "使用者自己开会话，直接和智能体一起改。", independentResponsibility: "只做使用者在这个会话里说的事。",
      ownerScope: "使用者自己开的会话", inputs: ["使用者说的话"], writableAssets: ["这个会话自己的工作目录"],
      deliverables: ["使用者要的改动或回答"], triggers: ["使用者开会话或发话"], workflow: "听使用者的，不接任务，不进团队队伍。",
      handoffBoundary: "不向团队交接。",
      evidence: [{ kind: "omission", observation: "使用者要自己和智能体对着改。", ...source },
        { kind: "effect", observation: "改动看得见、能撤。", ...source }, { kind: "cost", observation: "每个会话占一份订阅用量。", ...source }],
      alternatives: (["method", "knowledge", "another-instance", "temporary-assignment"] as const)
        .map(kind => ({ kind, assessment: "这不是团队职责，不适用。", estimatedCost: "无" })),
      baseline: "只能派给团队。", expectedEffect: "使用者能自己开。", costLimit: "按打开中的会话数限制。",
      trialDays, reviewAtUtc, exitCriteria: "项目不再让使用者自己开会话。",
    },
  };
  const reason = "使用者第一次自己开会话时由服务建立";
  await tx.createRole(record, makeRevision(record, principal.actorId, reason, context.nowUtc));
  await tx.addDecision({ projectId: record.projectId, id: context.nextId(), roleId: record.id, revisionId,
    decision: "accept-trial", actorId: principal.actorId, reason, createdAtUtc: context.nowUtc });
  // Personal skills too: these are the owner's own Sessions, and no evoLoop business skill is added.
  await tx.addRoleRuntimeRevision({ projectId: record.projectId, roleId: record.id, revision: 1, provider: input.provider,
    skills: { ...defaultRoleSkillSelection(), personal: true }, actorId: principal.actorId, reason, operationId: input.operationId,
    createdAtUtc: context.nowUtc });
}

/** The rules a proposal must meet to enter or re-enter the decision: class/template, a bounded trial, an open first Task. */
async function checkProposal(tx: RoleTransaction, proposal: StoredRoleProposal, nowUtc: string): Promise<void> {
  checkProposalShape(proposal, nowUtc);
  if (!proposal.firstTaskId) return; // a bootstrapped first Role's revision (role.revise checked it is one)
  const first = await tx.getTask(proposal.firstTaskId);
  if (!first || first.state === "done" || first.state === "cancelled") return fail("INVALID_FIRST_TASK", "first trial task must exist and remain open");
}

function checkProposalShape(proposal: Pick<RoleProposal, "templateKey" | "roleClass" | "reviewAtUtc" | "trialDays">, nowUtc: string): void {
  if (proposal.templateKey && !proposal.roleClass)
    return fail("INVALID_CLASS", "template association requires an explicit Role class");
  if (proposal.templateKey && proposal.roleClass &&
    (["lead","cognition","division"].includes(proposal.templateKey) ? "system" : "business") !== proposal.roleClass)
    return fail("INVALID_CLASS", "template class and Role class differ");
  if (date(proposal.reviewAtUtc) <= date(nowUtc) || date(proposal.reviewAtUtc) > date(nowUtc) + proposal.trialDays * 86_400_000) return fail("INVALID_TRIAL", "review date must fall inside the bounded trial");
}

function makeRevision(record: RoleRecord, actorId: string, reason: string, createdAtUtc: string): RoleRevision {
  return { projectId: record.projectId, roleId: record.id, id: record.currentRevisionId, version: record.version, state: record.state, proposal: record.proposal, actorId, reason, createdAtUtc, reviewAtUtc: record.reviewAtUtc, mergeTargetRoleId: record.mergeTargetRoleId };
}
