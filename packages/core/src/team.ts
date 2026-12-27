import { hasDecisionAuthority, mayAccessSession, type Command, type Principal } from "@evoloop/contracts";
import { DomainError, type Reader, type Transaction } from "@evoloop/contracts/ports";
import type { TeamCommand, Handoff, Member } from "@evoloop/contracts/team";
import { leadersGetNothing, ledSquads } from "@evoloop/contracts/team-spec";
import type { WorkflowDependencies } from "./index.js";
import { applySessionLine } from "./session-line/index.js";
import { assertTaskDispatchAvailable } from "./task-dispatch-guard.js";
import { assertImprovementAgreed } from "./improvement-gate.js";
import { takesNewWork } from "./roles/index.js";

function fail(code: string, message: string): never { throw new DomainError(code, message); }

const active = (h: Handoff | null | undefined) => h?.state === "assigned" || h?.state === "accepted";

export async function checkNamedDispatch(tx: Transaction, principal: Principal, projectId: string,
  taskId: string, to: Member, deps: WorkflowDependencies) {
  const role = await tx.getRole(to.roleId);
  if (!await takesNewWork(role, tx)) fail("ROLE_UNAVAILABLE", "The recipient Role is unavailable");
  if (to.sessionId) {
    const session = await tx.getRuntimeSession(to.sessionId);
    if (session?.state !== "ready" || session.roleId !== to.roleId ||
        await deps.sessionLineBusinessActor?.(projectId, to.sessionId) !== to.actorId)
      fail("TEAM_BINDING_CHANGED", "The named recipient no longer signs for this Session");
  }
  await deps.communicationCheck?.(tx, { projectId, sender: principal.actorId, origin: principal.origin, sessionId: to.sessionId,
    receiver: to.actorId, taskId, action: "dispatch" });
}

export async function requirePersonalRecipient(deps: WorkflowDependencies, projectId: string, actorId: string) {
  if (!await deps.canReceiveHandoff?.(projectId, actorId))
    fail("TEAM_MEMBER_UNKNOWN", "The recipient must have a current project Task identity");
}

export async function requireNoHumanHandoff(reader: Reader, taskId: string) {
  if (active(await reader.team?.handoff(taskId)))
    fail("TASK_HANDED_OFF", "Release the existing personal handoff before dispatching again");
}

/** Seats follow their member's new Session in the same transaction. What cannot follow is reported; the team is still applied. */
async function followSeats(tx: Transaction, input: Parameters<NonNullable<Transaction["seats"]>["followTeam"]>[0]): Promise<string[]> {
  const seats = tx.seats;
  if (!seats) return [];
  try { return await tx.savepoint(() => seats.followTeam(input)); }
  catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    console.warn(`Seats did not follow the team: ${why}`);
    return [`席位没有跟着换会话，团队设置已照常生效。请核对各席位的主会话。原因：${why}`];
  }
}

/** Route identity comes from the authenticated sender and the target's business binding. */
export async function guardTeamCommand(tx: Transaction, principal: Principal, c: Command,
  deps: WorkflowDependencies, confirmationEntry?: string, squadLead = false) {
  const check = (sessionId: string | undefined, action: "message" | "dispatch" | "manual", taskId?: string | null, receiver?: string | null) =>
    deps.communicationCheck?.(tx, { projectId: c.projectId, sender: principal.actorId, origin: principal.origin,
      sessionId, action, taskId, receiver, ...(squadLead && { squadLead }) });
  if (c.type === "session.message.post" || c.type === "session.message.confirmSuperseded") {
    const message = c.type === "session.message.post" ? c : await tx.sessionMessages?.getSessionMessage(c.messageId);
    if (message?.target.kind === "external") await check(undefined, "manual", message.context?.taskId);
    if (message?.target.kind === "owned") {
      const sessionId = message.target.sessionId;
      if (confirmationEntry && c.type === "session.message.post") {
        const entry = await tx.sessionLines?.getSessionLineEntry(confirmationEntry);
        if (!entry || entry.state !== "starting" || entry.step !== "assign" || entry.messageId !== c.messageId ||
            entry.sessionId !== sessionId || entry.taskId !== c.context?.taskId ||
            (await tx.sessionLines?.getSessionLine(sessionId))?.controllerActorId !== principal.actorId)
          fail("LINE_CONFIRMATION_INVALID", "The message does not match the active assignment confirmation");
      }
      await check(sessionId, "message", message.context?.taskId);
    }
  }
  if (c.type === "line.append" || c.type === "runtime.run.reserve") await check(c.sessionId, "dispatch", c.taskId);
  if (c.type === "line.append" && await tx.team?.hasResidentEntry(c.taskId))
    fail("TASK_ALREADY_QUEUED", "Release the resident queue entry before adding this Task to a Session line");
  if (c.type === "task.assignment.set") {
    if (c.target.kind === "owned") await check(c.target.sessionId, "dispatch", c.taskId, c.recipientActorId);
    else await check(undefined, "manual", c.taskId);
  }
  if (c.type === "queue.create") {
    for (const sessionId of new Set(c.entries.map(entry => entry.sessionId))) await check(sessionId, "dispatch");
    for (const entry of c.entries) await tx.sessionLines?.assertNotQueuedInLine(entry.taskId, c.operationId);
  }
  if (c.type === "queue.adopt") {
    const entries = (await tx.queue?.getResidentQueue(c.queueId))?.entries ?? [];
    for (const sessionId of new Set(entries.filter(e => e.state !== "released").map(e => e.sessionId)))
      await check(sessionId, "dispatch");
  }
  if (c.type === "queue.claim" || c.type === "queue.continue" || c.type === "queue.retryFailed" ||
      c.type === "queue.amend" || c.type === "queue.unhold") {
    const entry = (await tx.queue?.getResidentQueue(c.queueId))?.entries.find(e => e.id === c.entryId);
    if (entry) await check(entry.sessionId, "dispatch", entry.taskId);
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
    // By number only: a revision a newer version wrote can be replaced from here without being readable here.
    if ((await store.version() ?? 0) !== c.expectedVersion) fail("VERSION_CONFLICT", "Team changed. Read team show.");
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
    const notices = c.spec ? await followSeats(tx, { spec: c.spec, version, actorId, at, operationId, reason: c.reason }) : [];
    if (ledSquads(c.spec).length && !await tx.leaderNoticePackets?.packetsOn()) notices.push(leadersGetNothing(c.spec!.notices!.to));
    const applied = done(projectId, version);
    return notices.length ? { ...applied, result: { ...applied.result, notices } } : applied;
  }
  const task = await tx.getTask(c.taskId) ?? fail("NOT_FOUND", "Task not found");
  const previous = await store.handoff(task.id);
  const version = (previous?.version ?? 0) + 1;
  const open = task.state !== "done" && task.state !== "cancelled";
  if (c.type === "team.dispatch") {
    const current = await store.current();
    if (!current?.spec || current.version !== c.expectedTeamVersion) fail("VERSION_CONFLICT", "Read the active team revision first");
    const team = current.spec;
    const to = team.members.find(m => m.name === c.to) ?? fail("TEAM_MEMBER_UNKNOWN", "Read team show and choose a named recipient");
    await checkNamedDispatch(tx, principal, projectId, task.id, to, deps);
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
    const { parts } = await tx.getTaskProposal(task.id) ?? {};
    if (parts) fail("TASK_PARTS_UNSUPPORTED", `这件任务写了要交几样（parts），不能交给个人：组长批的时候系统只交一份文档，别的没地方放。派给一个席位；真要交给个人，用 task.update ${parts.some(part => part.fromMethod)
      ? "同时把 method 换成不带零件的方法（或 null）、把 parts 写成 []，只改 parts 不行，方法页要的拿不掉" : "先把 parts 写成 []"}。`);
    await requirePersonalRecipient(deps, projectId, to.actorId);
    if (!tx.sessionLines) fail("CAPABILITY_UNAVAILABLE", "Session lines unavailable");
    await tx.sessionLines.assertNotQueuedInLine(task.id, operationId);
    await assertTaskDispatchAvailable(tx, task, operationId);
    // One that a Flow took over has no parts from its method page, so the refusal above does not see it.
    await assertImprovementAgreed(tx, task, operationId);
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
