import { hasDecisionAuthority, type AppliedResult, type Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { DecisionReaderBrief, DecisionRequestCommand } from "@evoloop/contracts/decision-requests";

const technicalReference = /https?:\/\/|(?:^|[\s（(：:])(?:\.{0,2}\/|~\/|[A-Za-z]:\\)[^\s）)。]+|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{40,64}\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\bHTTP[ \t]*[1-5][0-9]{2}\b/iu;
function validateReaderBrief(brief: DecisionReaderBrief): void {
  if ([brief.question, ...brief.facts].some(line => technicalReference.test(line)))
    throw new DomainError("INVALID_COMMAND", "Reader brief text must not contain internal references");
}

export async function applyDecisionRequest(tx: Transaction, principal: Principal, command: DecisionRequestCommand, now: string,
  recipients: readonly Principal[], hubDecisionRecipient?: (projectId: string, actorId: string) => Promise<boolean>):
  Promise<{ result: AppliedResult; effects: Array<{ kind: string; entityId: string; version: number }> }> {
  const store = tx.decisionRequests ?? (() => { throw new DomainError("CAPABILITY_UNAVAILABLE", "Decision request storage is unavailable"); })();
  const ok = (id: string, version: number) => ({ result: { status: "applied" as const, operationId: command.operationId, entityId: id, version },
    effects: [{ kind: command.type, entityId: id, version }] });
  if (command.type === "decision.request.create") {
    if (command.taskId && !await tx.getTask(command.taskId)) throw new DomainError("NOT_FOUND", "Task was not found");
    if (command.requestedFrom === principal.actorId) throw new DomainError("DECISION_SELF", "A request is for someone else to decide");
    // Hub forwarding refuses any actor ID owned by a local credential, even in another project.
    const local = recipients.filter(actor => actor.actorId === command.requestedFrom);
    const eligible = local.length ? local.some(actor => hasDecisionAuthority(actor, command.projectId, "task"))
      : await hubDecisionRecipient?.(command.projectId, command.requestedFrom);
    if (!eligible)
      throw new DomainError("INVALID_DECIDER", "The recipient must be registered in this project and able to answer Task decisions");
    if (command.readerBrief) validateReaderBrief(command.readerBrief);
    await store.insertDecisionRequest({ projectId: command.projectId, id: command.requestId, requestedBy: principal.actorId, requestedFrom: command.requestedFrom,
      taskId: command.taskId ?? null, subject: command.subject, question: command.question, options: command.options, readerBrief: command.readerBrief ?? null, state: "open", answer: null, answerReason: null,
      answeredBy: null, answeredAt: null, withdrawnReason: null, version: 1, createdAt: now, updatedAt: now });
    return ok(command.requestId, 1);
  }
  const request = await store.getDecisionRequest(command.requestId);
  if (!request) throw new DomainError("NOT_FOUND", "Decision request was not found");
  if (request.version !== command.expectedVersion) throw new DomainError("VERSION_CONFLICT", "The request changed", request.version);
  if (request.state !== "open") throw new DomainError("DECISION_CLOSED", "This request is no longer open");
  if (command.type === "decision.request.answer") {
    if (principal.actorId !== request.requestedFrom) throw new DomainError("NOT_THE_DECIDER", "Only the identity the request names can answer it");
    if (request.options.length && !request.options.includes(command.answer)) throw new DomainError("ANSWER_NOT_AN_OPTION", "Choose one of the offered options");
    await store.updateDecisionRequest({ ...request, state: "answered", answer: command.answer, answerReason: command.reason, answeredBy: principal.actorId, answeredAt: now,
      version: request.version + 1, updatedAt: now }, request.version);
    return ok(request.id, request.version + 1);
  }
  if (principal.actorId !== request.requestedBy && !hasDecisionAuthority(principal, command.projectId, "task"))
    throw new DomainError("NOT_THE_ASKER", "Only the requester or a Task decision authority can edit or withdraw this request");
  if (command.type === "decision.request.brief.set") {
    validateReaderBrief(command.readerBrief);
    await store.setDecisionReaderBrief(request.id, command.readerBrief, request.version, now);
    return ok(request.id, request.version + 1);
  }
  await store.updateDecisionRequest({ ...request, state: "withdrawn", withdrawnReason: command.reason, version: request.version + 1, updatedAt: now }, request.version);
  return ok(request.id, request.version + 1);
}
