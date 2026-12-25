import { hasPermission, type AppliedResult, type Principal } from "@evoloop/contracts";
import type { ScheduleCommand, ScheduleDefinition, ScheduleRevision, SchedulingTransaction } from "@evoloop/contracts/scheduling";
import { DomainError } from "@evoloop/contracts/ports";
import { validateScheduleRevision } from "./due.js";
import { personWhoCannotAccept, type ActorIsHuman } from "../acceptance-signable.js";

function sameRule(a: ScheduleRevision["rule"], b: ScheduleRevision["rule"]): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "once") return b.kind === "once" && a.atUtc === b.atUtc;
  if (a.kind === "interval") return b.kind === "interval" && a.anchorUtc === b.anchorUtc && a.everyMinutes === b.everyMinutes;
  return b.kind === "daily" && a.localTime === b.localTime;
}
function sameMisfire(a: ScheduleRevision["misfire"], b: ScheduleRevision["misfire"]): boolean {
  return a.kind === b.kind && (a.kind !== "bounded" || (b.kind === "bounded" && a.maxCatchUp === b.maxCatchUp));
}
const sameTemplate = (a: ScheduleRevision["template"], b: ScheduleRevision["template"]): boolean =>
  a.title === b.title && a.content === b.content && a.acceptance === b.acceptance && a.owner === b.owner &&
  a.consumer === b.consumer && a.acceptanceMode === b.acceptanceMode &&
  a.managedTarget?.loopId === b.managedTarget?.loopId && a.managedTarget?.stageId === b.managedTarget?.stageId;

/** Called by the shared command journal inside the project transaction. */
export async function applySchedule(tx: SchedulingTransaction, principal: Principal, command: ScheduleCommand, now: string,
  isHumanActor?: ActorIsHuman) {
  if (!hasPermission(principal, command.projectId, "management")) throw new DomainError("FORBIDDEN", "Schedule authorization requires project management permission");
  if (command.authorization.authorizedBy !== principal.actorId) throw new DomainError("FORBIDDEN", "Schedule authorization must identify the authenticated reviewer");
  if (!command.template.managedTarget && command.template.acceptanceMode === "human_required" && !command.template.consumer)
    throw new DomainError("ACCEPTANCE_POLICY", "human-required scheduled Tasks need the exact human consumer actor");
  if (command.template.managedTarget && (command.template.acceptanceMode || command.template.consumer))
    throw new DomainError("ACCEPTANCE_POLICY", "managed cognition schedules use their signed Decision contract");
  if (command.state === "active" && command.template.managedTarget) {
    const target = command.template.managedTarget;
    const stage = await tx.getStage(target.stageId);
    const loop = await tx.getManagedScheduleLoop(target.loopId);
    if (!stage || !loop || stage.projectId !== command.projectId || loop.projectId !== command.projectId ||
      stage.state !== "active" || loop.state === "stopped" || loop.stageId !== stage.id || loop.goalId !== stage.goalId ||
      command.template.owner !== command.authorization.roleId || !loop.allowedBusinessRoleIds.includes(command.template.owner))
      throw new DomainError("INVALID_SCHEDULE_TARGET", "Schedule target must be an active Stage in the selected Loop with its authorized business role");
  }
  const current = await tx.getSchedule(command.scheduleId);
  if (command.type === "schedule.create" && current) throw new DomainError("ALREADY_EXISTS", "Schedule already exists");
  if (command.type === "schedule.revise" && (!current || current.version !== command.expectedVersion)) throw new DomainError("VERSION_CONFLICT", "Schedule version changed", current?.version);
  if (command.type === "schedule.revise" && current &&
    current.revision.template.acceptanceMode === "human_required" &&
    (command.template.acceptanceMode !== current.revision.template.acceptanceMode ||
      command.template.consumer !== current.revision.template.consumer) &&
    (principal.identityKind !== "human" || principal.actorId !== current.revision.template.consumer))
    throw new DomainError("TRUSTED_HUMAN_REQUIRED", "changing human acceptance requires the current human consumer");
  if (current?.state === "stopped" && command.state !== "stopped") throw new DomainError("SCHEDULE_STOPPED", "A stopped schedule cannot silently resume; create a separately authorized definition");
  if (current && command.state !== "active") {
    const previous = current.revision;
    if (command.timezone !== previous.timezone || !sameRule(command.rule, previous.rule) ||
      !sameMisfire(command.misfire, previous.misfire) || command.overlap !== previous.overlap ||
      !sameTemplate(command.template, previous.template) ||
      command.authorization.scopeId !== previous.authorization.scopeId ||
      command.authorization.roleId !== previous.authorization.roleId ||
      command.authorization.expiresAtUtc !== previous.authorization.expiresAtUtc) {
      throw new DomainError("SCHEDULE_DEFINITION_IMMUTABLE", "Pausing or stopping cannot change a schedule definition");
    }
  }
  if (command.type === "schedule.create" && (Date.parse(command.watermarkUtc) > Date.parse(now) || Date.parse(command.watermarkUtc) < Date.parse(now) - 370 * 86400000)) throw new DomainError("INVALID_WATERMARK", "Initial watermark must be within the bounded past window");
  // A schedule written before the rule can still be paused, stopped and given another hour: looked at again only when who accepts changes.
  const accepts = ({ consumer, acceptanceMode }: ScheduleRevision["template"]) => `${acceptanceMode ?? "independent_agent"} ${consumer ?? ""}`;
  if (isHumanActor && !command.template.managedTarget && (!current || accepts(command.template) !== accepts(current.revision.template))) {
    const { consumer, acceptanceMode } = command.template;
    if (await personWhoCannotAccept(command.projectId, consumer, acceptanceMode ?? "independent_agent", isHumanActor))
      throw new DomainError("ACCEPTANCE_UNSIGNABLE", `日程模板的 consumer 写的 ${consumer} 是真人，验收方式却是由智能体验：到时候 ${consumer} 签不了，别人也签不了。` +
        `要 ${consumer} 本人验，在 template 里照抄这一行：\n"acceptanceMode": "human_required"\n要智能体验，consumer 换成那个智能体的业务身份，或者不写 consumer。`);
  }
  const version = current ? current.version + 1 : 1;
  const revision: ScheduleRevision = { projectId: command.projectId, scheduleId: command.scheduleId, id: command.revisionId,
    version, timezone: command.timezone, rule: command.rule, misfire: command.misfire, overlap: command.overlap,
    template: command.template, authorization: command.authorization, actorId: principal.actorId, reason: command.reason, createdAtUtc: now };
  try { validateScheduleRevision(revision); }
  catch (error) { throw new DomainError("INVALID_SCHEDULE", error instanceof Error ? error.message : "Invalid schedule"); }
  if (command.state === "active" && revision.authorization.expiresAtUtc && Date.parse(revision.authorization.expiresAtUtc) <= Date.parse(now)) throw new DomainError("AUTHORIZATION_EXPIRED", "Schedule authority has already expired");
  const definition: ScheduleDefinition = { projectId: command.projectId, id: command.scheduleId, version,
    currentRevisionId: revision.id, state: command.state, watermarkUtc: current?.watermarkUtc ?? (command.type === "schedule.create" ? command.watermarkUtc : now), revision };
  if (current) await tx.updateSchedule(definition, current.version); else await tx.insertSchedule(definition);
  const result: AppliedResult = { status: "applied", operationId: command.operationId, entityId: definition.id, version, revisionId: revision.id };
  return { result, effects: [{ kind: "schedule", entityId: definition.id, version }] };
}
