import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { kindsOfWork, type KindsOfWorkDeps } from "./service.js";

/** Read only, under the project's read permission: every Task and page in it can be read by the same people one by one. */
export function registerKindsOfWorkRoute(app: FastifyInstance, service: { getProject(principal: Principal, projectId: string): Promise<unknown> },
  deps: Omit<KindsOfWorkDeps, "ownSessionsOfOthers">, ownSessionsOfOthers: (projectId: string, sessionIds: string[], actorId: string) => Promise<string[]>): void {
  app.get("/api/projects/:projectId/kinds-of-work", async request => {
    const { principal } = request;
    if (!principal) throw new DomainError("FORBIDDEN", "Authentication required");
    const { projectId } = z.object({ projectId: z.uuid() }).parse(request.params);
    z.strictObject({}).parse(request.query);
    await service.getProject(principal, projectId);
    return kindsOfWork({ ...deps, ownSessionsOfOthers: (project, sessions) => ownSessionsOfOthers(project, sessions, principal.actorId) }, projectId);
  });
}
