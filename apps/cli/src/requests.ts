import { idSchema } from "@evoloop/contracts";
import { documentImportSchema } from "@evoloop/contracts/process-documents";
import { z, knowledgeCandidateInputSchema, knowledgeOperationInputSchema, knowledgeReviewInputSchema } from "@evoloop/contracts/knowledge";
import { runtimeReconcileSchema, runtimeCompactionIntentSchema } from "@evoloop/contracts/runtime";
import { ordinaryRunSubmissionSchema } from "@evoloop/contracts/ordinary-run-submission";
import { leaderNoticeRecoverySchema, leaderNoticeRecoveryRequestSchema } from "@evoloop/contracts/leader-notices";
import { leaderNoticePacketRecoverySchema } from "@evoloop/contracts/leader-notice-packets";
import { acceptanceQueueChangeSchema, acceptanceArrangeSchema, acceptanceReleaseSchema, acceptanceObserveSchema, acceptanceReadSchema,
  retirementApprovalSchema } from "@evoloop/contracts/acceptance-relay";
import { ArtifactReferenceError, parseArtifactReference } from "@evoloop/contracts/artifact-reference";
import { formalSourceDecisionSchema, registerGitReferenceSchema, taskExternalReferenceSchema } from "@evoloop/contracts/references";
import type { Intent, Recovery } from "./receipts.js";

export type RequestName =
  | "document.import"
  | "knowledge.propose" | "knowledge.review" | "knowledge.publish" | "knowledge.reconcile" | "knowledge.retract-source"
  | "reference.git-register" | "reference.formal-decide" | "reference.task-decide"
  | "work.plan.set" | "work.dependencies.set" | "work.review.set"
  | "leader.notice.recover"
  | "acceptance.queue.change" | "acceptance.assign" | "acceptance.read" | "acceptance.observe" | "acceptance.release" | "session.retirement.approve"
  | "runtime.reconcile" | "runtime.recover" | "runtime.compact.start" | "runtime.compact.reconcile" | "ordinary.submit";

export class RequestInputError extends Error {
  readonly code = "INVALID_INPUT" as const;
  constructor(message: string) { super(message); this.name = "RequestInputError"; }
}

interface RequestHelp {
  name: RequestName;
  requiredBodyKeys: readonly string[];
  targetId: string | null;
  operationId: "body" | "localReceipt";
  recovery: Recovery["kind"];
}
const help: readonly RequestHelp[] = [
  { name: "document.import", requiredBodyKeys: ["command", "uploads", "command.projectId", "command.operationId", "command.documentId", "command.revisionId", "command.mode", "command.source"], targetId: null, operationId: "body", recovery: "core" },
  { name: "knowledge.propose", requiredBodyKeys: ["operationId", "knowledgeId", "candidateId", "candidateRevision", "expectedRevision", "title", "body", "pageType", "epistemicStatus", "sources"], targetId: null, operationId: "body", recovery: "candidate" },
  { name: "knowledge.review", requiredBodyKeys: ["candidateRevision", "contentHash", "expectedRevision", "decision", "reason"], targetId: "candidateId", operationId: "localReceipt", recovery: "candidate" },
  { name: "knowledge.publish", requiredBodyKeys: ["operationId"], targetId: "candidateId", operationId: "body", recovery: "publish" },
  { name: "knowledge.reconcile", requiredBodyKeys: [], targetId: "original publish operationId", operationId: "localReceipt", recovery: "publish" },
  { name: "knowledge.retract-source", requiredBodyKeys: ["operationId"], targetId: "process documentId", operationId: "body", recovery: "manual" },
  { name: "reference.git-register", requiredBodyKeys: ["operationId", "referenceId", "repositoryId", "path", "commit", "contentHash"], targetId: null, operationId: "body", recovery: "core" },
  { name: "reference.formal-decide", requiredBodyKeys: ["operationId", "decisionId", "gitReferenceId", "documentId", "documentRevisionId", "decision", "reason"], targetId: null, operationId: "body", recovery: "core" },
  { name: "reference.task-decide", requiredBodyKeys: ["operationId", "decisionId", "taskRevisionId", "expectedTaskVersion", "slotId", "expectedHeadVersion", "decision", "kind", "referenceId", "revision", "contentHash", "reason", "actionImpact"], targetId: "taskId", operationId: "body", recovery: "core" },
  { name: "work.plan.set", requiredBodyKeys: ["operationId", "expectedTaskVersion", "expectedPlanVersion", "plannedStartAt", "dueAt", "priority", "reason"], targetId: "taskId", operationId: "body", recovery: "core" },
  { name: "work.dependencies.set", requiredBodyKeys: ["operationId", "expectedTaskVersion", "expectedDependencyVersion", "dependsOnTaskIds", "reason"], targetId: "taskId", operationId: "body", recovery: "core" },
  { name: "work.review.set", requiredBodyKeys: ["operationId", "expectedTaskVersion", "expectedTaskRevisionId", "expectedWorkChangeSequence", "decision", "reason"], targetId: "taskId", operationId: "body", recovery: "core" },
  { name: "leader.notice.recover", requiredBodyKeys: ["reason"], targetId: "blocked packet id (a notice from before packets: its original noticeId, with expectedOperationId, newNoticeId, newMessageId, newOperationId)", operationId: "localReceipt", recovery: "manual" },
  { name: "acceptance.assign", requiredBodyKeys: ["projectId","taskId","operationId","relayId","expectedTaskVersion","deliveryId","stage","scopeKey","mode","recipientActorId"], targetId: "taskId", operationId: "body", recovery: "manual" },
  { name: "acceptance.read", requiredBodyKeys: ["projectId","taskId","relayId","operationId","expectedVersion","evidence"], targetId: "relayId", operationId: "body", recovery: "manual" },
  { name: "acceptance.observe", requiredBodyKeys: ["projectId","taskId","relayId","operationId","expectedVersion","observationId"], targetId: "relayId", operationId: "body", recovery: "manual" },
  { name: "acceptance.queue.change", requiredBodyKeys: ["projectId","deliveryId","operationId","expectedVersion","action","reason"], targetId: "deliveryId", operationId: "body", recovery: "manual" },
  { name: "acceptance.release", requiredBodyKeys: ["projectId","taskId","relayId","operationId","expectedVersion","reason"], targetId: "relayId", operationId: "body", recovery: "manual" },
  { name: "session.retirement.approve", requiredBodyKeys: ["operationId","decisionId","closeOperationId","expectedSessionVersion","reason","handoffEvidence"], targetId: "sessionId", operationId: "body", recovery: "manual" },
  { name: "runtime.reconcile", requiredBodyKeys: ["expectedVersion", "reason"], targetId: "runId", operationId: "localReceipt", recovery: "manual" },
  { name: "runtime.recover", requiredBodyKeys: [], targetId: null, operationId: "localReceipt", recovery: "manual" },
  { name: "runtime.compact.start", requiredBodyKeys: ["operationId","threadId","expectedSessionVersion","expectedGateVersion","evidenceRef","reason"], targetId: "sessionId", operationId: "body", recovery: "manual" },
  { name: "runtime.compact.reconcile", requiredBodyKeys: [], targetId: "original compaction operationId", operationId: "localReceipt", recovery: "manual" },
  { name: "ordinary.submit", requiredBodyKeys: ["projectId", "operationId", "submissionId", "runId", "taskId", "sessionId", "taskRevisionId", "runInputHash", "deliveryOperationId", "deliveryIntent"], targetId: null, operationId: "body", recovery: "ordinary" },
];
export function requestTypes(): unknown[] { return help.map(item => ({ ...item, requiredBodyKeys: [...item.requiredBodyKeys] })); }

const emptySchema = z.strictObject({});
const referenceGitBody = registerGitReferenceSchema.omit({ projectId: true, actorId: true });
const referenceFormalBody = formalSourceDecisionSchema.omit({ projectId: true, actorId: true });
// The source schema has a cross-field refinement, so Zod disallows .omit().
// Derive its route-body shape from the same fields; full validation below retains the refinement.
const { projectId: _projectField, actorId: _actorField, taskId: _taskField, ...referenceTaskShape } = taskExternalReferenceSchema.shape;
const referenceTaskBody = z.strictObject(referenceTaskShape);
const workPlanBody = z.strictObject({
  operationId: idSchema, expectedTaskVersion: z.number().int().positive(),
  expectedPlanVersion: z.number().int().nonnegative(), plannedStartAt: z.iso.datetime({ offset: true }).nullable(),
  dueAt: z.iso.datetime({ offset: true }).nullable(), priority: z.number().int().min(1).max(4).nullable(),
  reason: z.string().trim().min(1).max(4000),
}).refine(value => !value.plannedStartAt || !value.dueAt ||
  Date.parse(value.plannedStartAt) <= Date.parse(value.dueAt), {
  path: ["dueAt"], message: "dueAt must not precede plannedStartAt",
});
const workDependenciesBody = z.strictObject({
  operationId: idSchema, expectedTaskVersion: z.number().int().positive(),
  expectedDependencyVersion: z.number().int().nonnegative(),
  dependsOnTaskIds: z.array(idSchema).max(100).refine(ids => new Set(ids).size === ids.length, "duplicate Task IDs"),
  reason: z.string().trim().min(1).max(4000),
});
const workReviewBody = z.strictObject({
  operationId: idSchema, expectedTaskVersion: z.number().int().positive(), expectedTaskRevisionId: idSchema,
  expectedWorkChangeSequence: z.number().int().nonnegative(),
  decision: z.enum(["acknowledged", "deferred"]), reason: z.string().trim().min(1).max(4000),
});
function bodySchema(name: string) {
  switch (name as RequestName) {
    case "document.import": return documentImportSchema;
    case "knowledge.propose": return knowledgeCandidateInputSchema;
    case "knowledge.review": return knowledgeReviewInputSchema;
    case "knowledge.publish":
    case "knowledge.retract-source": return knowledgeOperationInputSchema;
    case "knowledge.reconcile":
    case "runtime.recover":
    case "runtime.compact.reconcile": return emptySchema;
    case "reference.git-register": return referenceGitBody;
    case "reference.formal-decide": return referenceFormalBody;
    case "reference.task-decide": return referenceTaskBody;
    case "work.plan.set": return workPlanBody;
    case "work.dependencies.set": return workDependenciesBody;
    case "work.review.set": return workReviewBody;
    case "leader.notice.recover": return leaderNoticeRecoveryRequestSchema;
    case "acceptance.assign": return acceptanceArrangeSchema;
    case "acceptance.read": return acceptanceReadSchema;
    case "acceptance.observe": return acceptanceObserveSchema;
    case "acceptance.queue.change": return acceptanceQueueChangeSchema;
    case "acceptance.release": return acceptanceReleaseSchema;
    case "session.retirement.approve": return retirementApprovalSchema;
    case "runtime.reconcile": return runtimeReconcileSchema;
    case "runtime.compact.start": return runtimeCompactionIntentSchema;
    case "ordinary.submit": return ordinaryRunSubmissionSchema;
    default: throw new RequestInputError(`Unsupported request ${name}; inspect request types`);
  }
}
export function requestSchema(name: string): unknown { return z.toJSONSchema(bodySchema(name)); }

function validateBody(name: string, value: unknown): void {
  // The two recovery forms report their own problems (a notice's fresh IDs must be distinct; a packet only needs a reason).
  const schema = name === "leader.notice.recover" && value && typeof value === "object" && "expectedOperationId" in value
    ? leaderNoticeRecoverySchema : name === "leader.notice.recover" ? leaderNoticePacketRecoverySchema : bodySchema(name);
  const checked = schema.safeParse(value);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    const field = issue?.path.length ? issue.path.join(".") : "body";
    throw new RequestInputError(`${name}: invalid ${field} (${issue?.message ?? "schema mismatch"})`);
  }
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new RequestInputError(`${label} must be a JSON object`);
  return value as Record<string, unknown>;
}
function requireKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  for (const key of keys) {
    if (key.startsWith("command.")) continue;
    if (!(key in value)) throw new RequestInputError(`${label} requires ${key}`);
  }
}
function scoped(value: Record<string, unknown>, projectId: string): void {
  if (value.projectId !== undefined && value.projectId !== projectId) throw new RequestInputError("Request projectId differs from route projectId");
  const command = value.command;
  if (command !== undefined && object(command, "command").projectId !== projectId)
    throw new RequestInputError("Nested command projectId differs from route projectId");
}
function optionalId(value: unknown, label: string): string {
  try { return idSchema.parse(value); } catch { throw new RequestInputError(`${label} must be a UUID`); }
}
function operation(value: Record<string, unknown>): string { return optionalId(value.operationId, "operationId"); }
function target(value: string | undefined, meaning: string | null): string | null {
  if (meaning === null) {
    if (value !== undefined) throw new RequestInputError("This request does not use --id");
    return null;
  }
  if (value === undefined) throw new RequestInputError(`This request requires --id (${meaning})`);
  return optionalId(value, meaning);
}
function localId(value: string | undefined): string {
  if (value === undefined) throw new RequestInputError("This request has no server operationId; provide --receipt UUID");
  return optionalId(value, "local receipt ID");
}
function noServerOperation(value: Record<string, unknown>): void {
  if ("operationId" in value) throw new RequestInputError("This endpoint has no server operationId; use --receipt UUID for local recovery");
}
function emptyBody(value: Record<string, unknown>): void {
  if (Object.keys(value).length) throw new RequestInputError("This endpoint accepts an empty JSON object only");
}
function requireString(value: Record<string, unknown>, key: string): void {
  if (typeof value[key] !== "string" || !value[key]) throw new RequestInputError(`${key} must be a nonempty string`);
}
function requireNumber(value: Record<string, unknown>, key: string): void {
  if (!Number.isInteger(value[key]) || (value[key] as number) < 1) throw new RequestInputError(`${key} must be a positive integer`);
}

/** Route registry only: full business validation remains with the coordinator and core. */
export function prepareRequest(name: string, projectIdInput: string, bodyInput: unknown, targetId?: string, localReceiptId?: string): Intent {
  const projectId = optionalId(projectIdInput, "projectId");
  const spec = help.find(item => item.name === name);
  if (!spec) throw new RequestInputError(`Unsupported request ${name}; inspect request types`);
  const body = object(bodyInput, "Request body");
  scoped(body, projectId);
  const id = target(targetId, spec.targetId);
  if (name === "reference.task-decide" && body.taskId !== undefined && body.taskId !== id)
    throw new RequestInputError("Body taskId differs from route taskId");
  if (name === "acceptance.assign" && body.taskId !== id)
    throw new RequestInputError("Body taskId differs from route taskId");
  const packetRecovery = name === "leader.notice.recover" && !("expectedOperationId" in body);
  requireKeys(body, spec.requiredBodyKeys, name);
  if (spec.operationId === "body" && localReceiptId !== undefined) throw new RequestInputError("This request uses body.operationId, not --receipt");
  if (spec.operationId === "localReceipt") noServerOperation(body);
  validateBody(name, body);
  const serverOperationId = spec.operationId === "body" ? operation(name === "document.import" ? object(body.command, "command") : body) : null;
  const receiptId = serverOperationId ?? localId(localReceiptId);
  const base = `/api/projects/${projectId}`;
  let path: string;
  let recovery: Recovery;
  let confirmation: Intent["confirmation"];
  switch (name as RequestName) {
    case "document.import": {
      if (object(body.command, "command").projectId !== projectId) throw new RequestInputError("Import requires matching command project");
      path = `${base}/documents/import`; recovery = { kind: "core", path: `${base}/operations/${receiptId}` }; confirmation = "command";
      break;
    }
    case "knowledge.propose": {
      for (const key of ["knowledgeId", "candidateId", "candidateRevision"]) optionalId(body[key], key);
      requireString(body, "title"); requireString(body, "body");
      if (!Array.isArray(body.sources)) throw new RequestInputError("sources must be an array");
      path = `${base}/knowledge/candidates`; recovery = { kind: "candidate", path: `${base}/knowledge/candidates/${body.candidateId}` }; confirmation = "candidate";
      break;
    }
    case "knowledge.review": {
      noServerOperation(body);
      optionalId(body.candidateRevision, "candidateRevision"); requireString(body, "contentHash"); requireString(body, "reason");
      path = `${base}/knowledge/candidates/${id}/review`; recovery = { kind: "manual", path: `${base}/knowledge/candidates/${id}` }; confirmation = "review";
      break;
    }
    case "knowledge.publish": {
      path = `${base}/knowledge/candidates/${id}/publish`;
      recovery = { kind: "publish", path: `${base}/knowledge/operations/${receiptId}/reconcile` }; confirmation = "publish";
      break;
    }
    case "knowledge.reconcile": {
      noServerOperation(body); emptyBody(body);
      path = `${base}/knowledge/operations/${id}/reconcile`;
      recovery = { kind: "publish", path }; confirmation = "publish-reconcile";
      break;
    }
    case "knowledge.retract-source": {
      path = `${base}/knowledge/sources/${id}/retract`;
      recovery = { kind: "manual", path: `${base}/knowledge/sources/documents` }; confirmation = "ack";
      break;
    }
    case "reference.git-register": {
      const command = registerGitReferenceSchema.safeParse({ ...body, projectId, actorId: body.actorId ?? "authenticated actor" });
      if (!command.success) throw new RequestInputError(`Invalid fixed Git reference: ${command.error.issues[0]?.message ?? "schema mismatch"}`);
      path = `${base}/references/git`; recovery = { kind: "core", path: `${base}/operations/${receiptId}` }; confirmation = "command";
      break;
    }
    case "reference.formal-decide": {
      const command = formalSourceDecisionSchema.safeParse({ ...body, projectId, actorId: body.actorId ?? "authenticated actor" });
      if (!command.success) throw new RequestInputError(`Invalid formal source decision: ${command.error.issues[0]?.message ?? "schema mismatch"}`);
      path = `${base}/references/formal-decisions`; recovery = { kind: "core", path: `${base}/operations/${receiptId}` }; confirmation = "command";
      break;
    }
    case "reference.task-decide": {
      const command = taskExternalReferenceSchema.safeParse({ ...body, projectId, taskId: id, actorId: body.actorId ?? "authenticated actor" });
      if (!command.success) throw new RequestInputError(`Invalid task reference decision: ${command.error.issues[0]?.message ?? "schema mismatch"}`);
      path = `${base}/references/tasks/${id}/decisions`; recovery = { kind: "core", path: `${base}/operations/${receiptId}` }; confirmation = "command";
      break;
    }
    case "work.plan.set": {
      path = `${base}/work-management/tasks/${id}/plan`;
      recovery = { kind: "core", path: `${base}/operations/${receiptId}` };
      confirmation = "command";
      break;
    }
    case "work.dependencies.set": {
      path = `${base}/work-management/tasks/${id}/dependencies`;
      recovery = { kind: "core", path: `${base}/operations/${receiptId}` };
      confirmation = "command";
      break;
    }
    case "work.review.set": {
      path = `${base}/work-management/tasks/${id}/review`;
      recovery = { kind: "core", path: `${base}/operations/${receiptId}` };
      confirmation = "command";
      break;
    }
    case "leader.notice.recover": {
      // By packet: the id is the blocked packet's; the body only gives the reason. A notice from before packets keeps its own form.
      path = packetRecovery ? `${base}/leader-notice-packets/${id}/recover` : `${base}/work-management/notices/${id}/recover`;
      recovery = { kind: "manual", path: packetRecovery ? `${base}/leader-notice-packets/${id}` : `${base}/work-management/notices/${id}` };
      confirmation = packetRecovery ? "leader-packet-recovery" : "leader-notice-recovery";
      break;
    }
    case "acceptance.assign": {
      path = `${base}/tasks/${id}/acceptance-relay`;
      recovery = {kind:"manual",path:`${base}/tasks/${id}/acceptance-relay`};
      confirmation = "ack";
      break;
    }
    case "acceptance.read": {
      if("relayId" in body&&body.relayId!==id)
        throw new RequestInputError("acceptance.read body relayId differs from route target");
      path = `${base}/tasks/${String(body.taskId)}/acceptance-relay/${id}/read`;
      recovery = {kind:"manual",path:`${base}/tasks/${String(body.taskId)}/acceptance-relay`};
      confirmation = "ack";
      break;
    }
    case "acceptance.observe": {
      if("relayId" in body&&body.relayId!==id)
        throw new RequestInputError("acceptance.observe body relayId differs from route target");
      path = `${base}/tasks/${String(body.taskId)}/acceptance-relay/${id}/observation`;
      recovery = {kind:"manual",path:`${base}/tasks/${String(body.taskId)}/acceptance-relay`};
      confirmation = "acceptance-observe";
      break;
    }
    case "acceptance.queue.change": {
      if (body.deliveryId !== id) throw new RequestInputError("Queue delivery differs from route target");
      path = `${base}/acceptance-queue/${id}/change`;
      recovery = {kind:"manual",path:`${base}/acceptance-queue/${id}`};
      confirmation = "ack";
      break;
    }
    case "acceptance.release": {
      if("relayId" in body&&body.relayId!==id)
        throw new RequestInputError("acceptance.release body relayId differs from route target");
      path = `${base}/tasks/${String(body.taskId)}/acceptance-relay/${id}/release`;
      recovery = {kind:"manual",path:`${base}/tasks/${String(body.taskId)}/acceptance-relay`};
      confirmation = "ack";
      break;
    }
    case "session.retirement.approve": {
      path = `${base}/runtime/sessions/${id}/retirement`;
      recovery = {kind:"manual",path};
      confirmation = "ack";
      break;
    }
    case "runtime.reconcile": {
      noServerOperation(body); requireNumber(body, "expectedVersion"); requireString(body, "reason");
      path = `${base}/runtime/runs/${id}/reconcile`;
      recovery = { kind: "manual", path: `${base}/runtime/runs/${id}/events` }; confirmation = "runtime-reconcile";
      break;
    }
    case "runtime.recover": {
      noServerOperation(body); emptyBody(body);
      path = `${base}/runtime/recover`; recovery = { kind: "manual", path: `${base}/runtime` }; confirmation = "runtime-recover";
      break;
    }
    case "runtime.compact.start": {
      path = `${base}/runtime/sessions/${id}/compactions`;
      recovery = {kind:"manual",path:`${base}/runtime/compactions/${body.operationId}`};
      confirmation = "compaction-start";
      break;
    }
    case "runtime.compact.reconcile": {
      noServerOperation(body); emptyBody(body);
      path = `${base}/runtime/compactions/${id}/reconcile`;
      recovery = {kind:"manual",path:`${base}/runtime/compactions/${id}`};
      confirmation = "compaction-reconcile";
      break;
    }
    case "ordinary.submit": {
      path = `${base}/ordinary-runs/submissions`;
      recovery = { kind: "ordinary", path: `${base}/ordinary-runs/operations/${receiptId}` };
      confirmation = "ack";
      break;
    }
  }
  // The receipt and write must carry the same normalized bytes for safe same-ID recovery.
  let savedBody: unknown = bodyInput;
  if (name === "leader.notice.recover") savedBody = leaderNoticeRecoveryRequestSchema.parse(body);
  if (name === "ordinary.submit") {
    const parsed = ordinaryRunSubmissionSchema.parse(body);
    try {
      const artifact = parseArtifactReference(parsed.deliveryIntent.artifactRef,
        parsed.deliveryIntent.artifactRevision, projectId);
      const parts = parsed.deliveryIntent.parts?.map(part => ({ ...part, artifactRef: parseArtifactReference(part.artifactRef, part.artifactRevision, projectId).artifactRef }));
      savedBody = { ...parsed, deliveryIntent: { ...parsed.deliveryIntent, artifactRef: artifact.artifactRef, ...(parts && { parts }) } };
    } catch (error) {
      if (error instanceof ArtifactReferenceError) throw new RequestInputError(`${error.code}: ${error.message}`);
      throw error;
    }
  }
  return { projectId, id: receiptId,
    operationId: name === "knowledge.reconcile" ? id : serverOperationId,
    ...(["work.plan.set", "work.dependencies.set", "work.review.set"].includes(name) ? { method: "PUT" as const } : {}),
    ...(id ? { targetId: id } : {}), kind: name, path: path!, body: savedBody,
    recovery: recovery!, confirmation: confirmation! };
}
