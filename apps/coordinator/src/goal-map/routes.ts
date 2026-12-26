import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { hasDecisionAuthority, hasPermission, type Principal } from "@evoloop/contracts";
import type { WorkflowService } from "@evoloop/core";
import { DomainError } from "@evoloop/contracts/ports";
import { goalMapQuerySchema, type GoalMap } from "@evoloop/contracts/goal-map";
import { readGoalMapFacts } from "@evoloop/adapter-postgres/goal-map";
import type { PersonsOf } from "../auth.js";
import type { ProjectTimeZone } from "../project-time-zone.js";
import { buildGoalMap } from "./build.js";

/** How many Tasks one reading gives; past it the answer says `truncated`. */
export const goalMapTaskLimit = 2000;

export async function readGoalMap(pool: Pool, projectId: string, principal: Principal, timeZone = "UTC", limit = goalMapTaskLimit,
  personsOf?: PersonsOf): Promise<GoalMap> {
  const canReview = hasDecisionAuthority(principal, projectId, "task");
  const facts = await readGoalMapFacts(pool, projectId,
    { actorId: principal.actorId, subject: canReview ? principal.decisionSubject ?? null : null }, limit);
  const reader = { actorId: principal.actorId, canReview, canAccept: hasPermission(principal, projectId, "task"), human: principal.identityKind === "human" };
  return buildGoalMap(facts, reader, new Date().toISOString(), timeZone, await personsOf?.(projectId) ?? (() => false));
}

/** `GET /api/projects/:projectId/goal-map?timeZone=`: read only, under the project's read permission. Without one the project's own zone counts, then UTC. */
export function registerGoalMapRoutes(app: FastifyInstance, service: WorkflowService, pool: Pool, personsOf?: PersonsOf, projectTimeZone?: ProjectTimeZone): void {
  app.get("/api/projects/:projectId/goal-map", async request => {
    const { projectId } = z.strictObject({ projectId: z.uuid() }).parse(request.params);
    const { timeZone } = goalMapQuerySchema.parse(request.query);
    if (!request.principal) throw new DomainError("FORBIDDEN", "Reading the goal map requires a sign-in");
    await service.getProject(request.principal, projectId);
    return readGoalMap(pool, projectId, request.principal, timeZone ?? await projectTimeZone?.(projectId) ?? undefined, goalMapTaskLimit, personsOf);
  });
}
