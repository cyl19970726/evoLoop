import { z } from "zod";
import { roleSkillSelectionSchema, type RoleRuntimeRevision } from "./role-skills.js";
import { runtimeProviderSchema, type RuntimeProvider } from "./runtime.js";

const id = z.uuid();
const text = z.string().trim().min(1).max(4000);
const short = z.string().trim().min(1).max(240);
export const roleTemplateKeySchema = z.enum(["lead", "cognition", "division", "product", "architecture", "development-workflow", "functional-development"]);
const common = { projectId: id, operationId: id, roleId: id };
const evidence = z.strictObject({ kind: z.enum(["backlog", "omission", "rework", "effect", "cost"]), observation: text, sourceRef: text, observedAtUtc: z.iso.datetime() });
const alternative = z.strictObject({ kind: z.enum(["method", "knowledge", "another-instance", "temporary-assignment"]), assessment: text, estimatedCost: text });
const roleProposalFields = {
  title: short, roleClass: z.enum(["system", "business"]).optional(), templateKey: roleTemplateKeySchema.optional(), goal: text, independentResponsibility: text, ownerScope: text,
  inputs: z.array(text).min(1).max(20), writableAssets: z.array(text).max(20), deliverables: z.array(text).min(1).max(20),
  triggers: z.array(text).min(1).max(20), workflow: text, handoffBoundary: text,
  evidence: z.array(evidence).min(1).max(40), alternatives: z.array(alternative).min(4).max(4),
  baseline: text, expectedEffect: text, costLimit: text,
  trialDays: z.number().int().min(1).max(90), reviewAtUtc: z.iso.datetime(), exitCriteria: text,
};
const validateProposal = (value: { evidence: Array<{ kind: string }>; alternatives: Array<{ kind: string }> }, context: z.RefinementCtx) => {
  const kinds = new Set(value.alternatives.map(item => item.kind));
  if (kinds.size !== 4) context.addIssue({ code: "custom", message: "all four alternative categories must be assessed", path: ["alternatives"] });
  const observations = new Set(value.evidence.map(item => item.kind));
  if (!["backlog", "omission", "rework"].some(kind => observations.has(kind as "backlog" | "omission" | "rework")) || !observations.has("effect") || !observations.has("cost"))
    context.addIssue({ code: "custom", message: "proposal needs a responsibility gap, observed effect, and cost evidence", path: ["evidence"] });
};
export const roleProposalSchema = z.strictObject({
  ...roleProposalFields, firstTaskId: id,
}).superRefine(validateProposal);
export type RoleProposal = z.infer<typeof roleProposalSchema>;
/** Only the first Role of a completely empty project may omit its first Task; see role.bootstrap. */
export const roleBootstrapProposalSchema = z.strictObject(roleProposalFields).superRefine(validateProposal);
export type RoleBootstrapProposal = z.infer<typeof roleBootstrapProposalSchema> & { firstTaskId?: undefined };
export type StoredRoleProposal = RoleProposal | RoleBootstrapProposal;

export const roleCommands = [
  z.strictObject({ ...common, type: z.literal("role.propose"), proposal: roleProposalSchema }),
  /**
   * One-time first Role of an empty project. The project.create operation is the immutable origin; the command creates
   * a trial system Lead and its accept-trial decision atomically.
   */
  z.strictObject({ ...common, type: z.literal("role.bootstrap"), proposal: roleBootstrapProposalSchema, projectCreateOperationId: id, reason: text }),
  /**
   * Appends a new candidate revision to an existing Role (same roleId, version+1); it is decided with role.decide. The
   * project's bootstrapped first Role never had a first Task, so its revisions may omit firstTaskId too; every other Role's
   * revision names one (core refuses FIRST_TASK_REQUIRED).
   */
  z.strictObject({ ...common, type: z.literal("role.revise"), expectedVersion: z.number().int().positive(),
    proposal: z.union([roleProposalSchema, roleBootstrapProposalSchema]), reason: text.optional() }),
  z.strictObject({ ...common, type: z.literal("role.decide"), expectedVersion: z.number().int().positive(), decision: z.enum(["accept-trial", "reject", "defer"]), reason: text }),
  z.strictObject({ ...common, type: z.literal("role.review"), expectedVersion: z.number().int().positive(), decision: z.enum(["continue-trial", "activate", "merge", "retire"]), effectEvidence: text, effectEvidenceRefs: z.array(text).min(1).max(20), costEvidence: text, costEvidenceRefs: z.array(text).min(1).max(20), baselineComparison: text, reason: text, nextReviewAtUtc: z.iso.datetime().optional(), mergeTargetRoleId: id.optional() }),
  z.strictObject({ ...common, type: z.literal("role.handoff"), expectedVersion: z.number().int().positive(), handoffId: id, kind: z.enum(["task", "knowledge", "session"]), sourceRef: text, targetRoleId: id, observedTaskVersion: z.number().int().positive().optional(), note: text }),
  z.strictObject({ ...common, type: z.literal("role.ackHandoff"), expectedVersion: z.number().int().positive(), handoffId: id, note: text }),
  z.strictObject({ ...common, type: z.literal("role.bindSession"), expectedVersion: z.number().int().positive(), sessionId: id, note: text }),
  z.strictObject({ ...common, type: z.literal("role.classify"), expectedVersion: z.number().int().positive(), roleClass: z.enum(["system", "business"]), templateKey: roleTemplateKeySchema.nullable().optional(), reason: text }),
  /** Binds the Role to a runtime on first use and changes its skill selection afterwards; the runtime never changes. */
  z.strictObject({ ...common, type: z.literal("role.runtime.set"), expectedRevision: z.number().int().min(0), provider: runtimeProviderSchema,
    skills: roleSkillSelectionSchema, reason: text }),
  z.strictObject({ ...common, type: z.literal("role.retire"), expectedVersion: z.number().int().positive(), reason: text, knowledgeDisposition: text, runtimeDisposition: text }),
] as const;
export const roleCommandSchema = z.discriminatedUnion("type", roleCommands);
export type RoleCommand = z.infer<typeof roleCommandSchema>;
export type RoleState = "candidate" | "trial" | "active" | "retirement-pending" | "retired" | "rejected" | "deferred";
export const initialRoleTemplates = [
  { key: "lead", title: "Lead", roleClass: "system" },
  { key: "cognition", title: "认知", roleClass: "system" },
  { key: "division", title: "分工", roleClass: "system" },
  { key: "product", title: "产品", roleClass: "business" },
  { key: "architecture", title: "架构", roleClass: "business" },
  { key: "development-workflow", title: "开发流程与规范", roleClass: "business" },
  { key: "functional-development", title: "功能开发", roleClass: "business" },
] as const;
export interface RoleRecord { projectId: string; id: string; version: number; currentRevisionId: string; state: RoleState; proposal: StoredRoleProposal; proposedBy: string; createdAtUtc: string; trialStartedAtUtc: string | null; reviewAtUtc: string; mergeTargetRoleId: string | null }
export interface RoleRevision { projectId: string; roleId: string; id: string; version: number; state: RoleState; proposal: StoredRoleProposal; actorId: string; reason: string; createdAtUtc: string; reviewAtUtc: string; mergeTargetRoleId: string | null }
export interface RoleDecision { projectId: string; id: string; roleId: string; revisionId: string; decision: "accept-trial" | "reject" | "defer"; actorId: string; reason: string; createdAtUtc: string }
export interface RoleTrialReview { projectId: string; id: string; roleId: string; revisionId: string; decision: "continue-trial" | "activate" | "merge" | "retire"; effectEvidence: string; effectEvidenceRefs: string[]; costEvidence: string; costEvidenceRefs: string[]; baselineComparison: string; actorId: string; reason: string; createdAtUtc: string }
export interface RoleHandoff { projectId: string; id: string; roleId: string; kind: "task" | "knowledge" | "session"; sourceRef: string; targetRoleId: string; observedTaskVersion: number | null; state: "prepared" | "acknowledged"; preparedAtUtc: string; acknowledgedAtUtc: string | null }
export interface RoleHandoffEvent { projectId: string; id: string; handoffId: string; roleId: string; state: "prepared" | "acknowledged"; actorId: string; note: string; createdAtUtc: string }
export interface RoleSessionBinding { projectId: string; id: string; roleId: string; sessionId: string; roleRevisionId: string; actorId: string; note: string; createdAtUtc: string }
export interface RoleTaskSnapshot { id: string; owner: string; version: number; state: string }
export interface RoleRuntimeSessionSnapshot { id: string; roleId: string; state: string; nativeThreadId: string | null; runtimeProvider?: RuntimeProvider }
export interface RoleTransaction {
  getRole(roleId: string): Promise<RoleRecord | null>;
  /**
   * The Role's latest trial or active revision, or null. Read when a rejected revision returns a once-accepted Role to its
   * last accepted state, and for `takesNewWork`: one row, so it works however long the history is (the history list stops at 1000).
   */
  getLastStandingRevision(roleId: string): Promise<RoleRevision | null>;
  createRole(record: RoleRecord, revision: RoleRevision): Promise<void>;
  advanceRole(record: RoleRecord, expectedVersion: number, revision: RoleRevision): Promise<void>;
  addDecision(value: RoleDecision): Promise<void>;
  addReview(value: RoleTrialReview): Promise<void>;
  getHandoff(handoffId: string): Promise<RoleHandoff | null>;
  addHandoff(value: RoleHandoff, event: RoleHandoffEvent): Promise<void>;
  acknowledgeHandoff(value: RoleHandoff, event: RoleHandoffEvent): Promise<void>;
  listUnacknowledgedHandoffs(roleId: string): Promise<RoleHandoff[]>;
  getTask(taskId: string): Promise<RoleTaskSnapshot | null>;
  listUnfinishedOwnedTasks(roleId: string): Promise<RoleTaskSnapshot[]>;
  getRuntimeSession(sessionId: string): Promise<RoleRuntimeSessionSnapshot | null>;
  listOpenRuntimeSessions(roleId: string): Promise<RoleRuntimeSessionSnapshot[]>;
  addSessionBinding(value: RoleSessionBinding): Promise<void>;
  /** Latest runtime revision of the Role; null while it is unbound. */
  getRoleRuntime(roleId: string): Promise<RoleRuntimeRevision | null>;
  /** Append-only; the store rejects a gap in revisions or a provider other than revision 1's. */
  addRoleRuntimeRevision(value: RoleRuntimeRevision): Promise<void>;
}
export interface RoleReader {
  getRole(roleId: string): Promise<RoleRecord | null>;
  /** As in `RoleTransaction`. */
  getLastStandingRevision(roleId: string): Promise<RoleRevision | null>;
  listRoles(limit?: number, afterRoleId?: string): Promise<{ items: RoleRecord[]; nextCursor: string | null }>;
  listRevisions(roleId: string): Promise<RoleRevision[]>;
  listReviews(roleId: string): Promise<RoleTrialReview[]>;
  listHandoffs(roleId: string): Promise<RoleHandoff[]>;
  listSessionBindings(roleId: string): Promise<RoleSessionBinding[]>;
  getRoleRuntime(roleId: string): Promise<RoleRuntimeRevision | null>;
  listRoleRuntimeRevisions(roleId: string): Promise<RoleRuntimeRevision[]>;
}
