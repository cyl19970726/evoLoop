// Read routes of the 群助手 harness (docs/architecture/group-assistant-harness.md): the patrol, the review and the Leader's daily report read here.
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { hasPermission, isProjectMember, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { GroupHarnessConflict, PgGroupHarness, PgGroupTakeovers } from "@evoloop/adapter-postgres/group-harness";
import { answerProblem } from "./takeovers.js";

const uuid = z.uuid();
export async function groupHarnessReader(service: Pick<WorkflowService, "getProject">, principal: Principal | null, projectId: string): Promise<Principal> {
  if (!principal || !isProjectMember(principal, projectId)) throw new DomainError("FORBIDDEN", "The group harness requires project membership");
  await service.getProject(principal, projectId);
  return principal;
}
/**
 * Who may write for one group: the group assistant Session's own business actor (it answers its takeovers and writes its practices), or a
 * project member with management permission (the owner, the Leader). Both need Task write permission.
 */
export function mayWriteForGroup(principal: Principal, projectId: string, sessionActorId: string | null): boolean {
  if (!hasPermission(principal, projectId, "task")) return false;
  return principal.actorId === sessionActorId || hasPermission(principal, projectId, "management");
}
const conflict = async <T>(work: () => Promise<T>): Promise<T> => {
  try { return await work(); }
  catch (error) { if (error instanceof GroupHarnessConflict) throw new DomainError(error.code, error.message); throw error; }
};
const keywords = z.array(z.string().trim().min(1).max(30)).max(5).default([]);
export function registerGroupHarnessRoutes(app: FastifyInstance, service: WorkflowService, pool: Pool, clock: { now(): string } = { now: () => new Date().toISOString() }): void {
  const project = (raw: unknown) => z.strictObject({ projectId: uuid }).parse(raw);
  app.get("/api/projects/:projectId/group-harness/problem-cards", async request => {
    const p = project(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ includeSuperseded: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    return { items: await new PgGroupHarness(pool, p.projectId).cards({ includeSuperseded: q.includeSuperseded === "true", limit: q.limit }) };
  });
  app.get("/api/projects/:projectId/group-harness/problem-cards/:errorCode", async request => {
    const p = z.strictObject({ projectId: uuid, errorCode: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}$/) }).parse(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ generation: z.coerce.number().int().min(1).optional() }).parse(request.query);
    const store = new PgGroupHarness(pool, p.projectId);
    const card = await store.card(p.errorCode, q.generation);
    if (!card) throw new DomainError("NOT_FOUND", "Problem card is unavailable");
    return { card, occurrences: await store.occurrences(card.errorCode, card.generation) };
  });

  app.get("/api/projects/:projectId/group-harness/takeovers", async request => {
    const p = project(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ groupId: uuid.optional(), sessionId: uuid.optional(), state: z.enum(["open", "answered"]).optional(), since: z.iso.datetime({ offset: true }).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    return { items: await new PgGroupTakeovers(pool, p.projectId).takeovers(q) };
  });
  app.post("/api/projects/:projectId/group-harness/takeovers/:takeoverId/answer", async request => {
    const p = z.strictObject({ projectId: uuid, takeoverId: uuid }).parse(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const body = z.strictObject({ cause: z.string().trim().min(1).max(1000),
      practice: z.strictObject({ text: z.string().trim().min(1).max(500), keywords, scope: z.enum(["group", "project"]).default("group") }).optional(),
      noPracticeReason: z.string().trim().min(1).max(500).optional() }).parse(request.body);
    const store = new PgGroupTakeovers(pool, p.projectId);
    const takeover = await store.takeover(p.takeoverId);
    if (!takeover) throw new DomainError("NOT_FOUND", "Takeover is unavailable");
    const group = await store.groupSession(takeover.groupId);
    if (!mayWriteForGroup(who, p.projectId, group?.sessionActorId ?? null))
      throw new DomainError("FORBIDDEN", "Only this group's assistant or a project manager answers its takeover");
    if (body.practice?.scope === "project" && !hasPermission(who, p.projectId, "management"))
      throw new DomainError("FORBIDDEN", "A practice for every group needs management permission");
    const problem = answerProblem(body);
    if (problem) throw new DomainError(problem.code, problem.message);
    return conflict(() => store.answer({ takeoverId: p.takeoverId, cause: body.cause, actorId: who.actorId, at: clock.now(), practice: body.practice, noPracticeReason: body.noPracticeReason }));
  });
  app.get("/api/projects/:projectId/group-harness/practices", async request => {
    const p = project(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ forGroup: uuid.optional(), groupId: uuid.optional(), includeRetired: z.enum(["true", "false"]).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(request.query);
    return { items: await new PgGroupTakeovers(pool, p.projectId).practices({ ...q, includeRetired: q.includeRetired === "true" }) };
  });
  app.post("/api/projects/:projectId/group-harness/practices", async request => {
    const p = project(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const body = z.strictObject({ practiceId: uuid, groupId: uuid.nullable(), text: z.string().trim().min(1).max(500), keywords,
      sourceKind: z.enum(["group_message", "leader"]), sourceRef: z.string().trim().min(1).max(200).nullable().default(null) }).parse(request.body);
    const store = new PgGroupTakeovers(pool, p.projectId);
    const group = body.groupId ? await store.groupSession(body.groupId) : null;
    if (body.groupId && !group) throw new DomainError("NOT_FOUND", "Group is unavailable");
    if (body.groupId ? !mayWriteForGroup(who, p.projectId, group!.sessionActorId) : !(hasPermission(who, p.projectId, "task") && hasPermission(who, p.projectId, "management")))
      throw new DomainError("FORBIDDEN", "Only the group's assistant or a project manager writes its practice book; every group needs management permission");
    const saved = await store.addPractice({ ...body, writtenBy: who.actorId, at: clock.now() });
    if (saved.text !== body.text || saved.groupId !== body.groupId || saved.writtenBy !== who.actorId)
      throw new DomainError("PRACTICE_ID_CONFLICT", "This practice id already holds a different practice");
    return saved;
  });
  app.post("/api/projects/:projectId/group-harness/practices/:practiceId/retire", async request => {
    const p = z.strictObject({ projectId: uuid, practiceId: uuid }).parse(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    if (!hasPermission(who, p.projectId, "management")) throw new DomainError("FORBIDDEN", "Retiring a practice needs management permission");
    const body = z.strictObject({ reason: z.string().trim().min(1).max(500) }).parse(request.body);
    const practice = await new PgGroupTakeovers(pool, p.projectId).retirePractice(p.practiceId, who.actorId, body.reason, clock.now());
    if (!practice) throw new DomainError("NOT_FOUND", "Practice is unavailable");
    return practice;
  });
}
