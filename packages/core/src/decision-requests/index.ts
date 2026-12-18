import { hasDecisionAuthority, mayAccessSession, type AppliedResult, type Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { DecisionReaderBrief, DecisionRecipientProof, DecisionRequestCommand } from "@evoloop/contracts/decision-requests";

const technicalReference = /https?:\/\/|(?:^|[\s（(：:])(?:\.{0,2}\/|~\/|[A-Za-z]:\\)[^\s）)。]+|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{40,64}\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\bHTTP[ \t]*[1-5][0-9]{2}\b/iu;
function validateReaderBrief(brief: DecisionReaderBrief): void {
  if ([brief.question, ...brief.facts].some(line => technicalReference.test(line)))
    throw new DomainError("INVALID_COMMAND", "Reader brief text must not contain internal references");
}

export function recipientSubjects(projectId: string, actorId: string, recipients: readonly Principal[], proof?: DecisionRecipientProof | null): string[] {
  const local = recipients.filter(actor => actor.actorId === actorId);
  if (local.length) return [...new Set(local.flatMap(actor =>
    actor.decisionSubject && hasDecisionAuthority(actor, projectId, "task") ? [actor.decisionSubject] : []))];
  return proof?.projectId === projectId && proof.actorId === actorId && proof.isCurrent() ? [proof.subject] : [];
}

export async function applyDecisionRequest(tx: Transaction, principal: Principal, command: DecisionRequestCommand, now: string,
  subjectsFor: (actorId: string) => string[]):
  Promise<{ result: AppliedResult; effects: Array<{ kind: string; entityId: string; version: number }> }> {
  const store = tx.decisionRequests ?? (() => { throw new DomainError("CAPABILITY_UNAVAILABLE", "Decision request storage is unavailable"); })();
  const ok = (id: string, version: number) => ({ result: { status: "applied" as const, operationId: command.operationId, entityId: id, version },
    effects: [{ kind: command.type, entityId: id, version }] });
  if (command.type === "decision.request.create") {
    if (command.taskId && !await tx.getTask(command.taskId)) throw new DomainError("NOT_FOUND", "Task was not found");
    if (command.requestedFrom === principal.actorId) throw new DomainError("DECISION_SELF", "A request is for someone else to decide");
    const subjects = subjectsFor(command.requestedFrom);
    if (!subjects.length)
      throw new DomainError("INVALID_DECIDER", "The recipient must be registered in this project and able to answer Task decisions");
    if (command.readerBrief) validateReaderBrief(command.readerBrief);
    if ((command.expiresAt === undefined) !== (command.defaultAnswer === undefined))
      throw new DomainError("INVALID_COMMAND", "expiresAt and defaultAnswer go together: give both or neither");
    const expiresMs = command.expiresAt === undefined ? null : Date.parse(command.expiresAt);
    if (expiresMs !== null && (Number.isNaN(expiresMs) || !/^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(command.expiresAt!))) throw new DomainError("INVALID_COMMAND", "expiresAt must be an ISO date-time with an offset");
    const expiresAt = expiresMs === null ? null : new Date(expiresMs).toISOString();
    if (expiresAt && Date.parse(expiresAt) <= Date.parse(now)) throw new DomainError("INVALID_COMMAND", "expiresAt must be in the future");
    if (command.defaultAnswer !== undefined && command.options.length && !command.options.includes(command.defaultAnswer))
      throw new DomainError("INVALID_COMMAND", "defaultAnswer must be one of the offered options");
    if (command.sessionId && !mayAccessSession(principal, command.projectId, command.sessionId))
      throw new DomainError("FORBIDDEN", "This identity is not granted access to that Session");
    const origin = await store.resolveRequestOrigin?.(principal.actorId, command.sessionId ?? null, command.turnId ?? null, principal.sessionIds) ?? null;
    if (command.sessionId && !origin) throw new DomainError("NOT_FOUND", "Session was not found in this project");
    await store.insertDecisionRequest({ projectId: command.projectId, id: command.requestId, recipientSubjects: subjects,
      requesterSubject: principal.decisionSubject ?? null, requestedBy: principal.actorId, requestedFrom: command.requestedFrom,
      taskId: command.taskId ?? null, subject: command.subject, question: command.question, options: command.options, readerBrief: command.readerBrief ?? null, state: "open", answer: null, answerReason: null,
      answeredBy: null, answeredAt: null, withdrawnReason: null, version: 1, createdAt: now, updatedAt: now,
      sessionId: origin?.sessionId ?? null, turnId: origin?.turnId ?? null, expiresAt, defaultAnswer: command.defaultAnswer ?? null,
      category: command.category ?? null, expiredAt: null, expiryNote: null });
    return ok(command.requestId, 1);
  }
  const request = await store.getDecisionRequest(command.requestId);
  if (!request) throw new DomainError("NOT_FOUND", "Decision request was not found");
  if (request.version !== command.expectedVersion) throw new DomainError("VERSION_CONFLICT", "The request changed", request.version);
  if (command.type === "decision.request.recipient.resolve") {
    if (request.state !== "pending_recipient") throw new DomainError("DECISION_NOT_PENDING_RECIPIENT", "This request is not waiting for recipient verification");
    const subjects = subjectsFor(request.requestedFrom);
    const originalSubjects = request.recipientSubjects;
    if (!subjects.length || (originalSubjects
      ? !subjects.some(subject => originalSubjects.includes(subject))
      : subjects.length !== 1))
      throw new DomainError("INVALID_DECIDER", "Verify the original recipient's current Task decision authority");
    if (!originalSubjects && request.requestedFrom === principal.actorId)
      throw new DomainError("RECIPIENT_REVIEW_REQUIRED", "Another project Task decision holder must verify the original recipient");
    await store.resolveDecisionRecipient(request.id, request.version, originalSubjects ?? subjects,
      { actorId: principal.actorId, reason: command.reason, at: now });
    return ok(request.id, request.version + 1);
  }
  if (request.state !== "open" && !(request.state === "pending_recipient" && command.type === "decision.request.withdraw"))
    throw new DomainError("DECISION_CLOSED", "This request is not open for this action");
  if (command.type === "decision.request.answer") {
    if (principal.actorId !== request.requestedFrom || !principal.decisionSubject || !request.recipientSubjects?.includes(principal.decisionSubject)) throw new DomainError("NOT_THE_DECIDER", "Only the identity the request names can answer it");
    if (request.options.length && !request.options.includes(command.answer)) throw new DomainError("ANSWER_NOT_AN_OPTION", "Choose one of the offered options");
    // The default is applied at expiry. An answer after that time would race the settlement; the owner who changed their mind tells the Session in a message.
    if (request.expiresAt && Date.parse(request.expiresAt) <= Date.parse(now))
      throw new DomainError("DECISION_EXPIRED", "This request ran out of time; its default applies. Tell the Session in a message to change course.");
    await store.updateDecisionRequest({ ...request, state: "answered", answer: command.answer, answerReason: command.reason ?? null, answeredBy: principal.actorId, answeredAt: now,
      version: request.version + 1, updatedAt: now }, request.version);
    return ok(request.id, request.version + 1);
  }
  const originalRequester = principal.actorId === request.requestedBy && !!principal.decisionSubject &&
    principal.decisionSubject === request.requesterSubject;
  if (!originalRequester && !hasDecisionAuthority(principal, command.projectId, "task"))
    throw new DomainError("NOT_THE_ASKER", "Only the requester or a Task decision authority can edit or withdraw this request");
  if (command.type === "decision.request.brief.set") {
    validateReaderBrief(command.readerBrief);
    await store.setDecisionReaderBrief(request.id, command.readerBrief, request.version, now);
    return ok(request.id, request.version + 1);
  }
  await store.updateDecisionRequest({ ...request, state: "withdrawn", withdrawnReason: command.reason, version: request.version + 1, updatedAt: now }, request.version);
  return ok(request.id, request.version + 1);
}
