// Where a task came from (docs/architecture/group-assistant-harness.md §5.7). A group assistant's CLI says which Session it runs in: the Codex
// thread (CODEX_THREAD_ID) or the evoLoop Session the Claude adapter gives its commands (EVOLOOP_SESSION_ID). Several group assistants may share one
// identity, so the token alone cannot tell them apart; the Session it names must be one the identity may act for. With it, the server records
// the Session a message was sent from and the Session (and so the group) that raised a task; the Leader creating a task for a group's message
// names that message instead. An origin can also be set afterwards, with who set it and why; the earlier records stay.
import type { FastifyInstance } from "fastify";
import type { IncomingHttpHeaders } from "node:http";
import { z } from "zod";
import { hasPermission, isProjectMember, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import type { PgTaskOrigins } from "@evoloop/adapter-postgres/task-origin";

export const CALLER_THREAD_HEADER = "x-evoloop-caller-thread";
export const CALLER_SESSION_HEADER = "x-evoloop-caller-session";
export const ORIGIN_MESSAGE_HEADER = "x-evoloop-origin-message";
export type TaskOriginStore = Pick<PgTaskOrigins, "sessionByThread" | "hasSession" | "groupOfSession" | "groupOfMessage" | "recordSender" | "senderOf" | "recordOrigin" | "origin" | "history" | "notices">;
const uuid = z.uuid();
const header = (headers: IncomingHttpHeaders, name: string): string | null => {
  const value = headers[name];
  const one = Array.isArray(value) ? value[0] : value;
  return one && uuid.safeParse(one.trim()).success ? one.trim().toLowerCase() : null;
};

/**
 * The Session the caller runs in, when it says so and its identity names that Session among its own (`sessionIds`); otherwise null. An identity
 * without a Session list may act for any Session of the project, so its word cannot tell which one it runs in: it is not taken.
 */
export async function callerSession(principal: Principal, projectId: string, headers: IncomingHttpHeaders, origins: TaskOriginStore): Promise<string | null> {
  const thread = header(headers, CALLER_THREAD_HEADER), named = header(headers, CALLER_SESSION_HEADER);
  if (!thread && !named) return null;
  if (!principal.sessionIds?.length) return null;
  const sessionId = thread ? await origins.sessionByThread(thread) : named && await origins.hasSession(named) ? named : null;
  return sessionId && principal.sessionIds.includes(sessionId) && mayAccessSession(principal, projectId, sessionId) ? sessionId : null;
}
/** After an agent seat accepted a message from a group assistant: the seat message keeps the Session it was sent from. */
export async function recordSeatSender(principal: Principal, projectId: string, messageId: string, headers: IncomingHttpHeaders, origins: TaskOriginStore, now: string): Promise<void> {
  const sender = await callerSession(principal, projectId, headers, origins);
  if (sender) await origins.recordSender(messageId, sender, now);
}

/**
 * After a command was applied: a message sent from a group assistant's Session records that Session; a task created by a group assistant, or by
 * anyone for the message it names (the message's sender Session), records that Session and its group as the task's origin. Nothing is recorded
 * without a group behind the Session, and a replayed create keeps the first record.
 */
export async function recordCommandOrigin(principal: Principal, command: { type: string; projectId: string } & Record<string, unknown>, headers: IncomingHttpHeaders,
  origins: (projectId: string) => TaskOriginStore, now: string): Promise<void> {
  const store = origins(command.projectId);
  if (command.type === "session.message.post" && typeof command.messageId === "string") {
    const sender = await callerSession(principal, command.projectId, headers, store);
    if (sender) await store.recordSender(command.messageId, sender, now);
    return;
  }
  if (command.type !== "task.create" || typeof command.taskId !== "string") return;
  const messageId = header(headers, ORIGIN_MESSAGE_HEADER);
  const sessionId = messageId ? await store.senderOf(messageId) : await callerSession(principal, command.projectId, headers, store);
  if (!sessionId) return;
  const group = await store.groupOfSession(sessionId);
  if (!group) return;
  await store.recordOrigin({ taskId: command.taskId, sessionId, groupId: group.groupId, source: messageId ? "message" : "caller", messageId, actorId: principal.actorId, at: now },
    { firstOnly: true });
}

/** GET …/tasks/:taskId/group-origin (not …/origin, the task page's own reading of where a task came from): the current origin, the earlier records and the notices. PUT sets it afterwards, from a message or a Session. */
export function registerTaskOriginRoutes(app: FastifyInstance, service: Pick<WorkflowService, "getProject" | "getTask">, origins: (projectId: string) => TaskOriginStore,
  clock: { now(): string } = { now: () => new Date().toISOString() }): void {
  const params = (raw: unknown) => z.strictObject({ projectId: uuid, taskId: uuid }).parse(raw);
  const member = async (principal: Principal | null, projectId: string): Promise<Principal> => {
    if (!principal || !isProjectMember(principal, projectId)) throw new DomainError("FORBIDDEN", "Reading a task's origin requires project membership");
    await service.getProject(principal, projectId);
    return principal;
  };
  app.get("/api/projects/:projectId/tasks/:taskId/group-origin", async request => {
    const p = params(request.params);
    const who = await member(request.principal, p.projectId);
    await service.getTask(who, p.projectId, p.taskId);
    const store = origins(p.projectId);
    const [history, notices] = await Promise.all([store.history(p.taskId), store.notices(p.taskId)]);
    return { origin: history[0] ?? null, history, notices };
  });
  // Which group a message came from: the Leader's CLI asks before creating a task "for" that message, and says so at once when none is known.
  app.get("/api/projects/:projectId/messages/:messageId/origin-group", async request => {
    const p = z.strictObject({ projectId: uuid, messageId: uuid }).parse(request.params);
    await member(request.principal, p.projectId);
    const group = await origins(p.projectId).groupOfMessage(p.messageId);
    if (!group) throw new DomainError("NOT_FOUND", "No group is known for this message: its sender's Session was not recorded, or it is no group assistant's");
    return group;
  });
  app.put("/api/projects/:projectId/tasks/:taskId/group-origin", async request => {
    const p = params(request.params);
    const body = z.strictObject({ messageId: uuid.optional(), sessionId: uuid.optional(), reason: z.string().trim().min(1).max(500) })
      .refine(b => (b.messageId === undefined) !== (b.sessionId === undefined), "Give exactly one of messageId or sessionId").parse(request.body);
    const who = await member(request.principal, p.projectId);
    if (!hasPermission(who, p.projectId, "task")) throw new DomainError("FORBIDDEN", "Setting a task's origin requires the task permission");
    await service.getTask(who, p.projectId, p.taskId);
    const store = origins(p.projectId);
    const sessionId = body.messageId ? await store.senderOf(body.messageId) : await store.hasSession(body.sessionId!) ? body.sessionId! : null;
    if (!sessionId) throw new DomainError("NOT_FOUND", body.messageId ? "No sending Session is recorded for this message" : "No such Session in this project");
    const group = await store.groupOfSession(sessionId);
    if (!group) throw new DomainError("NOT_FOUND", "This Session is not a group assistant's");
    return store.recordOrigin({ taskId: p.taskId, sessionId, groupId: group.groupId, source: body.messageId ? "message" : "set", messageId: body.messageId ?? null,
      actorId: who.actorId, reason: body.reason, at: clock.now() });
  });
}
