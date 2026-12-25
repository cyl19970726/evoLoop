import { hasAnyObjectPermission, type Principal, type RuntimeRunRecord } from "@evoloop/contracts";
import { ordinaryRunSubmissionSchema, type OrdinaryRunSubmissionCommand,
  type OrdinaryRunSubmissionRecord } from "@evoloop/contracts/ordinary-run-submission";
import { DomainError } from "@evoloop/contracts/ports";
import { ArtifactReferenceError, parseArtifactReference } from "@evoloop/contracts/artifact-reference";
import type { ContentHasher } from "@evoloop/contracts/ports";
import { canonicalJson } from "./index.js";
import { assertPartDocuments, fixedParts } from "./task-parts.js";
import { RUN_COMPLETED_UNDELIVERED, undeliveredRunGuidance } from "./undelivered-run.js";

/** The caller supplies one project transaction for every read and the first insert. */
export interface OrdinaryRunSubmissionStore {
  get(runId: string): Promise<OrdinaryRunSubmissionRecord | null>;
  getByOperationId(operationId: string): Promise<OrdinaryRunSubmissionRecord | null>;
  hasWorkflowOperation(operationId: string): Promise<boolean>;
  getRun(runId: string): Promise<RuntimeRunRecord | null>;
  getFixedRecipient(runId: string): Promise<string | null>;
  getDocumentRevisionHash(documentId: string, revisionId: string): Promise<string | null>;
  hasManagedDispatch(runId: string): Promise<boolean>;
  /** The Run's Task is in progress, and neither its current revision nor any Delivery from this Run is recorded. */
  awaitsDelivery(run: RuntimeRunRecord): Promise<boolean>;
  insert(record: OrdinaryRunSubmissionRecord): Promise<void>;
}

const authorized = (principal: Principal, projectId: string): boolean =>
  hasAnyObjectPermission(principal, projectId);

/** No terminal text, Run creator, or caller-supplied actor can sign this intent. */
export async function submitOrdinaryRun(
  store: OrdinaryRunSubmissionStore, principal: Principal, input: OrdinaryRunSubmissionCommand,
  nowUtc: string, hasher: ContentHasher,
  /** Runs after a replay has been answered and the fixed Run checked, before anything is written: it may refuse by throwing. */
  beforeInsert?: (command: OrdinaryRunSubmissionCommand) => Promise<void>,
): Promise<OrdinaryRunSubmissionRecord> {
  const parsed = ordinaryRunSubmissionSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("INVALID_COMMAND", parsed.error.message);
  const command = parsed.data;
  if (!authorized(principal, command.projectId)) throw new DomainError("FORBIDDEN", "Project task, document or Session permission is required");
  if (command.operationId === command.deliveryOperationId)
    throw new DomainError("OPERATION_REUSED", "Submission and Delivery need separate fixed operation IDs");
  const commandHash = hasher.hash(canonicalJson({ actorId: principal.actorId, command }));
  const byOperation = await store.getByOperationId(command.operationId);
  if (byOperation && (byOperation.runId !== command.runId || byOperation.commandHash !== commandHash ||
    byOperation.submittedBy !== principal.actorId))
    throw new DomainError("OPERATION_REUSED", "Operation ID was used for another submission");
  const prior = await store.get(command.runId);
  if (prior) {
    // A submission voided by a stop request answers every later attempt on the Run, replay or new, with that same refusal.
    if (prior.state === "rejected" && prior.reason === "RUN_STOPPED")
      throw new DomainError("RUN_STOPPED", "The Run was stopped on request; its signed result intent was voided and no Delivery will be made from it");
    if (prior.operationId !== command.operationId || prior.commandHash !== commandHash ||
      prior.submittedBy !== principal.actorId)
      throw new DomainError("SUBMISSION_EXISTS", "Run already has a different signed result intent");
    return prior; // The original write may have succeeded before its response was lost.
  }
  if (await store.hasWorkflowOperation(command.deliveryOperationId))
    throw new DomainError("OPERATION_REUSED", "Delivery operation ID already belongs to a workflow command");
  const run = await store.getRun(command.runId);
  if (!run || run.projectId !== command.projectId || run.taskId !== command.taskId ||
    run.sessionId !== command.sessionId || run.taskRevisionId !== command.taskRevisionId ||
    run.inputHash !== command.runInputHash)
    throw new DomainError("RUN_MISMATCH", "Submission does not match the fixed Run input");
  if (run.stopRequestedAt)
    throw new DomainError("RUN_STOPPED", `The Run was stopped on request (${run.stopReason ?? "no reason recorded"}); it cannot take a submission`);
  // Too late to sign, but not lost: the recipient records the Delivery directly (see delivery.record in workflow.ts).
  if (run.state === "completed" && await store.awaitsDelivery(run)) {
    const managed = await store.hasManagedDispatch(run.id);
    const fixedRecipient = managed ? null : await store.getFixedRecipient(run.id).catch(error => {
      if (error instanceof DomainError) return null;
      throw error;
    });
    // The recipient is named only to that recipient; anyone else is told the way without the name.
    const named = managed || fixedRecipient === null || fixedRecipient === principal.actorId;
    throw new DomainError(RUN_COMPLETED_UNDELIVERED, `ordinary.submit 只在 Run 进行中保存。${
      undeliveredRunGuidance(run, named ? { fixedRecipient, submissionState: null, managed, deliveryId: null, endedAt: null } : null)}`);
  }
  if (!(["requested", "dispatching", "running"] as string[]).includes(run.state))
    throw new DomainError("RUN_NOT_ACTIVE", "First submission must be saved before terminal or unknown Run state");
  if (await store.hasManagedDispatch(run.id))
    throw new DomainError("MANAGED_RUN", "Managed Loop Runs use their brokered worker submission");
  const recipient = await store.getFixedRecipient(run.id);
  if (!recipient || recipient !== principal.actorId)
    throw new DomainError("FORBIDDEN", "Only the fixed recipient of this Run may submit its result");
  let artifact: ReturnType<typeof parseArtifactReference>;
  try { artifact = parseArtifactReference(command.deliveryIntent.artifactRef,
    command.deliveryIntent.artifactRevision, command.projectId); }
  catch (error) {
    if (error instanceof ArtifactReferenceError) throw new DomainError(error.code, error.message);
    throw error;
  }
  if (artifact.kind === 'document') {
    const actualHash = await store.getDocumentRevisionHash(artifact.documentId, artifact.revisionId);
    if (!actualHash) throw new DomainError('ARTIFACT_DOCUMENT_NOT_FOUND',
      'Read the exact Document revision in this project before submitting its fixed route');
    if (actualHash.toLowerCase() !== command.deliveryIntent.contentHash.toLowerCase())
      throw new DomainError('ARTIFACT_HASH_MISMATCH',
        'contentHash must equal the saved Document revision SHA-256; read that revision and retry');
  }
  const { parts } = command.deliveryIntent;
  if (parts) await assertPartDocuments(parts, command.projectId, async (documentId, revisionId) => {
    const contentHash = await store.getDocumentRevisionHash(documentId, revisionId);
    return contentHash ? { contentHash } : null;
  });
  await beforeInsert?.(command);
  const record: OrdinaryRunSubmissionRecord = {
    projectId: command.projectId, id: command.submissionId, runId: run.id,
    taskId: run.taskId, sessionId: run.sessionId, taskRevisionId: run.taskRevisionId,
    runInputHash: run.inputHash, operationId: command.operationId, commandHash,
    deliveryOperationId: command.deliveryOperationId, deliveryCommandHash: null,
    deliveryIntent: { ...command.deliveryIntent, artifactRef: artifact.artifactRef, ...(parts && { parts: fixedParts(parts, command.projectId) }) },
    submittedBy: principal.actorId, state: "submitted", version: 1,
    expectedTaskVersion: null, terminalRunVersion: null, sealedBy: null,
    deliveryId: null, reason: null, createdAtUtc: nowUtc, updatedAtUtc: nowUtc,
  };
  await store.insert(record);
  return record;
}
