import type { AppliedResult, Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { MessageGroup, MessageGroupCommand } from "@evoloop/contracts/message-groups";

type Applied = { result: AppliedResult; effects: Array<{ kind: string; entityId: string; version: number }> };

/**
 * 群名册. A group is one external conversation served by its own session: registering a second group on a source or a session that already
 * serves one is refused, so two conversations never share one session's context. Register and update are decisions (command policy); the
 * health snapshot is accepted only from the identity the group names as its reporter, or from a person.
 */
export async function applyMessageGroup(tx: Transaction, principal: Principal, command: MessageGroupCommand, now: string): Promise<Applied> {
  const store = tx.messageGroups ?? (() => { throw new DomainError("CAPABILITY_UNAVAILABLE", "Message group storage is unavailable"); })();
  const ok = (id: string, version: number): Applied => ({ result: { status: "applied", operationId: command.operationId, entityId: id, version },
    effects: [{ kind: command.type, entityId: id, version }] });
  const sessionFree = async (sessionId: string, groupId: string) => {
    if (!await tx.getRuntimeSession(sessionId)) throw new DomainError("NOT_FOUND", "The group's session was not found");
    const other = await store.findMessageGroupBySession(sessionId);
    if (other && other.id !== groupId && other.state !== "retired") throw new DomainError("SESSION_SERVES_ANOTHER_GROUP", "This session already serves another group");
  };

  if (command.type === "message.group.register") {
    if (await store.getMessageGroup(command.groupId)) throw new DomainError("GROUP_EXISTS", "A group with this id is already registered");
    const same = await store.findMessageGroupBySource(command.provider, command.connectionId, command.conversationId);
    if (same && same.state !== "retired") throw new DomainError("GROUP_ALREADY_REGISTERED", "This conversation is already on the roster");
    await sessionFree(command.sessionId, command.groupId);
    const group: MessageGroup = { projectId: command.projectId, id: command.groupId, provider: command.provider, connectionId: command.connectionId,
      conversationId: command.conversationId, label: command.label, conversationKind: command.conversationKind, audience: command.audience,
      ownerActorId: command.ownerActorId, sessionId: command.sessionId, wake: command.wake, reporterActorId: command.reporterActorId,
      replyLimitMinutes: command.replyLimitMinutes, connectionLabel: command.connectionLabel, state: command.state, trialUntil: command.trialUntil, heldFrom: null,
      stateNote: null, changedBy: principal.actorId, health: null, healthReportedAt: null, healthReportedBy: null,
      registeredBy: principal.actorId, version: 1, createdAt: now, updatedAt: now };
    await store.insertMessageGroup(group);
    return ok(group.id, 1);
  }

  const group = await store.getMessageGroup(command.groupId);
  if (!group) throw new DomainError("NOT_FOUND", "Message group was not found");
  if (group.state === "retired") throw new DomainError("GROUP_RETIRED", "This group is no longer on the roster");

  if (command.type === "message.group.health.report") {
    if (principal.identityKind !== "human" && principal.actorId !== group.reporterActorId)
      throw new DomainError("NOT_THE_REPORTER", "Only the identity this group names as its reporter can report its health");
    await store.setMessageGroupHealth(group.id, command.health, principal.actorId, now);
    return ok(group.id, group.version);
  }

  if (group.version !== command.expectedVersion) throw new DomainError("VERSION_CONFLICT", "The group changed", group.version);
  const next: MessageGroup = {
    ...group,
    label: command.label ?? group.label,
    audience: command.audience ?? group.audience,
    ownerActorId: command.ownerActorId ?? group.ownerActorId,
    sessionId: command.sessionId ?? group.sessionId,
    reporterActorId: command.reporterActorId === undefined ? group.reporterActorId : command.reporterActorId,
    replyLimitMinutes: command.replyLimitMinutes ?? group.replyLimitMinutes,
    connectionLabel: command.connectionLabel === undefined ? group.connectionLabel : command.connectionLabel,
    state: command.state ?? group.state,
    trialUntil: command.trialUntil === undefined ? group.trialUntil : command.trialUntil,
  };
  const fields = ["label", "audience", "ownerActorId", "sessionId", "reporterActorId", "replyLimitMinutes", "connectionLabel", "state", "trialUntil"] as const;
  if (fields.every(field => next[field] === group[field])) throw new DomainError("NO_CHANGE", "Nothing in the group would change");
  // Held is taken over or paused: the state left is kept from the first step into it until the group is out again.
  const from = group.state === "trial" || group.state === "active" ? group.state : group.heldFrom;
  next.heldFrom = next.state === "human" || next.state === "paused" ? from : null;
  if (next.sessionId !== group.sessionId) await sessionFree(next.sessionId, group.id);
  const version = group.version + 1;
  await store.updateMessageGroup({ ...next, stateNote: command.note, changedBy: principal.actorId, version, updatedAt: now }, group.version);
  return ok(group.id, version);
}
