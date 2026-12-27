import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { squadDay, type SquadDayDeps } from "./service.js";

/** Read only, under the project's read permission: every Task and notice in it can be read by the same people one by one. */
export function registerSquadDayRoute(app: FastifyInstance, service: { getProject(principal: Principal, projectId: string): Promise<unknown> }, deps: SquadDayDeps): void {
  app.get("/api/projects/:projectId/squads/day", async request => {
    if (!request.principal) throw new DomainError("FORBIDDEN", "Authentication required");
    const { projectId } = z.object({ projectId: z.uuid() }).parse(request.params);
    const { day } = z.strictObject({ day: z.iso.date({ message: "写成 2026-12-26 这样的日期" }) }).parse(request.query);
    await service.getProject(request.principal, projectId);
    return squadDay(deps, projectId, day);
  });
}
