import { acceptanceConditions, type Command, type Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { WorkflowDependencies } from "./index.js";
import { applyWorkflow, type WorkflowOutcome } from "./workflow.js";
import { assertReportNextTimeLine } from "./required-lines.js";
import { checkNamedDispatch, requirePersonalRecipient } from "./team.js";

type Review = Extract<Command, {type: "task.handoff.approve" | "task.handoff.sendBack"}>;
type ReviewStep = Extract<Command, {type: "task.start" | "document.create"}>;

export async function reviewPersonalHandoff(tx: Transaction, principal: Principal, c: Review, at: string,
  deps: WorkflowDependencies, applyStep: (command: ReviewStep) => Promise<WorkflowOutcome>): Promise<WorkflowOutcome> {
  const store = tx.team;
  if (!store) throw new DomainError("CAPABILITY_UNAVAILABLE", "Team storage unavailable");
  const {taskId, projectId, operationId} = c;
  const actorId = principal.actorId;
  const prior = await store.handoff(taskId);
  if (!prior) throw new DomainError("HANDOFF_INACTIVE", "No handoff to review");
  if (prior.assignedBy !== actorId) throw new DomainError("DISPATCHER_REQUIRED", "Only the original dispatcher may review the handoff");
  if (prior.version !== c.expectedVersion) throw new DomainError("VERSION_CONFLICT", "Handoff changed", prior.version);
  const task = await tx.getTask(taskId);
  if (!task || !await store.isPendingReview(taskId, prior.version))
    throw new DomainError("HANDOFF_NOT_PENDING", "This response is no longer pending review on the current Task");
  const version = prior.version + 1;
  const effects: WorkflowOutcome["effects"] = [{kind: c.type, entityId: taskId, version}];
  if (c.type === "task.handoff.sendBack") {
    const condition = acceptanceConditions(task.acceptance)[c.conditionNumber - 1];
    if (!condition) throw new DomainError("INVALID_CONDITION", "Select a condition from the original Task revision");
    const current = await store.current();
    const recipient = current?.spec?.members.find(member => member.actorId === prior.recipientActorId && !member.sessionId);
    if (!current || !recipient)
      throw new DomainError("TEAM_MEMBER_UNKNOWN", "The original recipient is no longer available for personal handoff in team show");
    if (!deps.communicationCheck)
      throw new DomainError("CAPABILITY_UNAVAILABLE", "Current dispatch authorization is unavailable");
    await checkNamedDispatch(tx, principal, projectId, taskId, recipient, deps);
    if (recipient.roleId !== task.owner)
      throw new DomainError("ROLE_MISMATCH", "The original recipient must still hold the Task's owner Role");
    await requirePersonalRecipient(deps, projectId, recipient.actorId);
    await store.append({...prior, version, teamVersion: current.version, at, actorId, state: "assigned",
      note: `原判据 ${c.conditionNumber}：${condition}\n退回原因：${c.reason}`});
  } else {
    // Reuse the ordinary start and delivery guards in this command's savepoint.
    // The immutable original is the recipient's signed response, including a returned explanation.
    const contentHash = deps.hasher.hash(prior.note);
    const original = await applyStep({type: "document.create", projectId, operationId, documentId: deps.ids.next(),
      title: `个人交接复核依据 · ${taskId} v${prior.version}`, kind: "brief", origin: {taskId}, body: prior.note});
    effects.push(...original.effects);
    await assertReportNextTimeLine(tx, contentHash);
    let taskVersion = task.version;
    if (task.state === "todo") {
      const started = await applyStep({type: "task.start", projectId, operationId, taskId, expectedVersion: taskVersion, reason: c.reason});
      taskVersion = started.result.version!;
      effects.push(...started.effects);
    }
    const recorded = await applyWorkflow({tx, principal, now: at, nextId: () => deps.ids.next(), personalSubmitter: prior.recipientActorId,
      command: {type: "delivery.record", projectId, operationId, taskId, expectedVersion: taskVersion,
        artifactRef: `document:${original.result.entityId}@${original.result.revisionId}`,
        artifactRevision: original.result.revisionId!, contentHash, technicalEvidence: prior.note,
        technicalResult: prior.state === "submitted" ? "passed" : "failed", reason: c.reason}});
    const deliveryId = recorded.result.revisionId!;
    effects.push(...recorded.effects.map(effect => ({...effect, kind: "delivery.record"})));
    await store.append({...prior, version, at, actorId, state: "reviewed", deliveryId, note: c.reason});
  }
  return {result: {status: "applied", operationId, entityId: taskId, version}, effects};
}
