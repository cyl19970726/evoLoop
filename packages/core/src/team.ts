import { hasDecisionAuthority, mayAccessSession, type Command, type Principal } from "@evoloop/contracts";
import { DomainError, type Reader, type Transaction } from "@evoloop/contracts/ports";
import type { Team, TeamCommand, Handoff, Member } from "@evoloop/contracts/team";
import type { WorkflowDependencies } from "./index.js";
import { applySessionLine } from "./session-line/index.js";
import { assertTaskDispatchAvailable } from "./task-dispatch-guard.js";

function fail(code: string, message: string): never { throw new DomainError(code, message); }
const denied = () => fail("TEAM_ROUTE_DENIED", "No directed route for these team members");
const active = (h: Handoff | null | undefined) => h?.state === "assigned" || h?.state === "accepted";

export async function requireNoHumanHandoff(reader: Reader, taskId: string) {
  if (active(await reader.team?.handoff(taskId)))
    fail("TASK_HANDED_OFF", "Release the existing personal handoff before dispatching again");
}

async function route(reader: Reader, team: Team, sender: string, to: Member | undefined, mode: "direct" | "task") {
  const from = team.members.find(m => m.actorId === sender);
  if (!from || !to || from === to) return denied();
  // Either level may restrict the other. A named exception cannot widen a Role boundary.
  const pair = team.routes.find(r => r.from === from.name && r.to === to.name);
  const roles = team.roleRoutes?.find(r => r.fromRoleId === from.roleId && r.toRoleId === to.roleId);
  if ((!pair && !roles) || pair?.via === "deny" || roles?.via === "deny") return denied();
  if (mode === "direct" && (pair?.via === "task" || roles?.via === "task"))
    fail("TEAM_TASK_REQUIRED", "This route only accepts a Task. Use work assign, not a message with Task context.");
  for (const member of [from, to]) {
    const role = await reader.getRole(member.roleId);
    if (!role || !["active", "trial"].includes(role.state)) fail("ROLE_UNAVAILABLE", "Team Role is not active or on trial");
    if (member.sessionId) {
      const session = await reader.getRuntimeSession(member.sessionId);
      if (!session || session.state !== "ready" || session.roleId !== member.roleId)
        fail("TEAM_BINDING_CHANGED", "Team Session no longer matches its ready Role");
    }
  }
  return to;
}

/** An additional restriction. This never grants project, Session, message or runtime access. */
export async function requireTeamRoute(reader: Reader, sender: string, sessionId: string, mode: "direct" | "task",
  receiver?: string | null) {
  const team = (await reader.team?.current())?.spec;
  if (!team) return;
  const target = await route(reader, team, sender, team.members.find(m => m.sessionId === sessionId), mode);
  if (receiver !== undefined && target.actorId !== receiver)
    fail("TEAM_BINDING_CHANGED", "The receiver is not this Session's pinned team member");
}

/** The internal flag comes from the line pump, never the JSON command or a caller-supplied Task reference. */
export async function guardTeamCommand(tx: Transaction, principal: Principal, c: Command, confirmationEntry?: string) {
  const sender = principal.actorId;
  if (c.type === "session.message.post" || c.type === "session.message.confirmSuperseded") {
    const target = c.type === "session.message.post" ? c.target : (await tx.sessionMessages?.getSessionMessage(c.messageId))?.target;
    if (!target) return;
    if (target.kind !== "owned") {
      if ((await tx.team?.current())?.spec) denied();
      return;
    }
    if (confirmationEntry && c.type === "session.message.post") {
      const entry = await tx.sessionLines?.getSessionLineEntry(confirmationEntry);
      if (!entry || entry.state !== "starting" || entry.step !== "assign" || entry.messageId !== c.messageId ||
          entry.sessionId !== target.sessionId || entry.taskId !== c.context?.taskId ||
          (await tx.sessionLines?.getSessionLine(entry.sessionId))?.controllerActorId !== sender) denied();
      await requireTeamRoute(tx, sender, target.sessionId, "task");
    } else await requireTeamRoute(tx, sender, target.sessionId, "direct");
  }
  if (c.type === "line.append" || c.type === "runtime.run.reserve")
    await requireTeamRoute(tx, sender, c.sessionId, "task");
  if (c.type === "line.append" && (await tx.team?.current())?.spec && await tx.team?.hasResidentEntry(c.taskId))
    fail("TASK_ALREADY_QUEUED", "Release the resident queue entry before adding this Task to a Session line");
  if (c.type === "task.assignment.set") {
    if (c.target.kind === "owned") await requireTeamRoute(tx, sender, c.target.sessionId, "task", c.recipientActorId);
    else if ((await tx.team?.current())?.spec) denied();
  }
  if (c.type === "queue.create" && (await tx.team?.current())?.spec) {
    for (const sessionId of new Set(c.entries.map(e => e.sessionId)))
      await requireTeamRoute(tx, sender, sessionId, "task");
    for (const entry of c.entries) await tx.sessionLines?.assertNotQueuedInLine(entry.taskId, c.operationId);
  }
  if (c.type === "queue.adopt" && (await tx.team?.current())?.spec) {
    const entries = (await tx.queue?.getResidentQueue(c.queueId))?.entries ?? [];
    for (const sessionId of new Set(entries.filter(e => e.state !== "released").map(e => e.sessionId)))
      await requireTeamRoute(tx, sender, sessionId, "task");
  }
  if (c.type === "queue.claim" || c.type === "queue.continue" || c.type === "queue.retryFailed" ||
      c.type === "queue.amend" || c.type === "queue.unhold") {
    const entry = (await tx.queue?.getResidentQueue(c.queueId))?.entries.find(e => e.id === c.entryId);
    if (entry) await requireTeamRoute(tx, sender, entry.sessionId, "task");
  }
  if (c.type === "decision.request.create") {
    const team = (await tx.team?.current())?.spec;
    if (team) await route(tx, team, sender, team.members.find(m => m.actorId === c.requestedFrom), "direct");
  }
  if (c.type === "line.append" || c.type === "task.assignment.set" || c.type === "task.start")
    await requireNoHumanHandoff(tx, c.taskId);
}

export async function applyTeam(tx: Transaction, principal: Principal, c: Exclude<TeamCommand, {type: "task.handoff.approve" | "task.handoff.sendBack"}>, at: string, deps: WorkflowDependencies) {
  const store = tx.team ?? fail("CAPABILITY_UNAVAILABLE", "Team storage unavailable");
  const { projectId, operationId } = c, actorId = principal.actorId;
  const done = (entityId: string, version: number) => ({
    result: { status: "applied" as const, operationId, entityId, version },
    effects: [{ kind: c.type, entityId, version }],
  });
  if (c.type === "team.configure") {
    const previous = await store.current();
    if ((previous?.version ?? 0) !== c.expectedVersion) fail("VERSION_CONFLICT", "Team changed. Read team show.");
    for (const m of c.spec?.members ?? []) {
      const role = await tx.getRole(m.roleId);
      if (!role || !["trial", "active"].includes(role.state)) fail("ROLE_UNAVAILABLE", "Approve every Role before binding members");
      if (!await deps.memberRegistered?.(projectId, m.actorId)) fail("TEAM_MEMBER_UNKNOWN", "Unknown project member");
      if (m.sessionId) {
        const session = await tx.getRuntimeSession(m.sessionId);
        if (session?.state !== "ready" || session.roleId !== m.roleId ||
            await deps.sessionLineBusinessActor?.(projectId, m.sessionId) !== m.actorId)
          fail("TEAM_BINDING_CHANGED", "Expected a ready Session and its actual signing identity");
      }
    }
    const version = c.expectedVersion + 1;
    await store.configure({ projectId, version, spec: c.spec, actorId, at, reason: c.reason });
    return done(projectId, version);
  }
  const task = await tx.getTask(c.taskId) ?? fail("NOT_FOUND", "Task not found");
  const previous = await store.handoff(task.id);
  const version = (previous?.version ?? 0) + 1;
  const open = task.state !== "done" && task.state !== "cancelled";
  if (c.type === "team.dispatch") {
    const current = await store.current();
    if (!current?.spec || current.version !== c.expectedTeamVersion) fail("VERSION_CONFLICT", "Read the active team revision first");
    const team = current.spec;
    const to = await route(tx, team, actorId, team.members.find(m => m.name === c.to), "task");
    if (!open) fail("TASK_NOT_OPEN", "A closed Task cannot be assigned");
    if (task.version !== c.expectedTaskVersion) fail("VERSION_CONFLICT", "Task changed");
    if (task.owner !== to.roleId) fail("ROLE_MISMATCH", "Create a scoped Task for the recipient Role; keep the original owner");
    if (active(previous)) fail("TASK_HANDED_OFF", "An active personal handoff already exists");
    const assignments = tx.sessionAssignments ?? fail("CAPABILITY_UNAVAILABLE", "Assignment store unavailable");
    const assignment = await assignments.getTaskSessionAssignment(task.id);
    if (assignment && assignment.state !== "released") fail("TASK_ASSIGNED_ELSEWHERE", "Release the Session assignment first");
    await assignments.assertTaskAssignmentMovable(task.id);
    if (await store.hasResidentEntry(task.id)) fail("TASK_ALREADY_QUEUED", "Release the resident queue entry before dispatching again");
    if (to.sessionId) {
      if (!mayAccessSession(principal, projectId, to.sessionId)) fail("FORBIDDEN", "Session scope required");
      return applySessionLine(tx, principal, { type: "line.append", projectId, operationId, sessionId: to.sessionId,
        taskId: task.id, expectedTaskVersion: task.version, source: "leader", reason: c.reason }, at,
        () => deps.ids.next(), deps.sessionLineBusinessActor, deps.taskTimingAuthority, to.actorId);
    }
    if (!hasDecisionAuthority(principal, projectId, "task")) fail("FORBIDDEN", "Task decision authority required");
    if (!await deps.canReceiveHandoff?.(projectId, to.actorId))
      fail("TEAM_MEMBER_UNKNOWN", "The recipient must have a current project Task identity");
    if (!tx.sessionLines) fail("CAPABILITY_UNAVAILABLE", "Session lines unavailable");
    await tx.sessionLines.assertNotQueuedInLine(task.id, operationId);
    await assertTaskDispatchAvailable(tx, task, operationId);
    await store.append({ projectId, taskId: task.id, taskRevisionId: task.currentRevisionId, version,
      teamVersion: current.version, recipientActorId: to.actorId, assignedBy: actorId, actorId, at, state: "assigned", note: c.reason });
  } else {
    if (!previous || !active(previous)) fail("HANDOFF_INACTIVE", "No personal handoff to act on");
    if (previous.version !== c.expectedVersion) fail("VERSION_CONFLICT", "Handoff changed");
    if (c.type === "task.handoff.release") {
      if (actorId !== previous.assignedBy) fail("DISPATCHER_REQUIRED", "Only the original dispatcher may release the handoff");
      await store.append({ ...previous, version, actorId, at, state: "released", note: c.reason });
    } else {
      if (previous.recipientActorId !== actorId) fail("RECIPIENT_MISMATCH", "Only the named recipient may respond");
      if (c.action !== "return" && (!open || previous.taskRevisionId !== task.currentRevisionId))
        fail("BASELINE_CHANGED", "Return the stale handoff and read the new Task");
      if (c.action === "accept" && previous.state !== "assigned" || c.action === "submit" && previous.state !== "accepted")
        fail("INVALID_STATE", "Accept once before submitting evidence");
      const state = c.action === "accept" ? "accepted" : c.action === "submit" ? "submitted" : "returned";
      await store.append({ ...previous, version, actorId, at, state, note: c.evidence });
    }
  }
  return done(task.id, version);
}
