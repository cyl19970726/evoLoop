// Read routes of the 群助手 harness (docs/architecture/group-assistant-harness.md): the patrol, the review and the Leader's daily report read here.
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { isProjectMember, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { PgGroupHarness } from "@evoloop/adapter-postgres/group-harness";

const uuid = z.uuid();
export async function groupHarnessReader(service: Pick<WorkflowService, "getProject">, principal: Principal | null, projectId: string): Promise<Principal> {
  if (!principal || !isProjectMember(principal, projectId)) throw new DomainError("FORBIDDEN", "The group harness requires project membership");
  await service.getProject(principal, projectId);
  return principal;
}
export function registerGroupHarnessRoutes(app: FastifyInstance, service: WorkflowService, pool: Pool): void {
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
}
