import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@evoloop/contracts/ports";
import { capabilityTrialRequestSchema, capabilityTrialsQuerySchema, capabilityViewQuerySchema } from "@evoloop/contracts/capability-requests";
import type { CapabilityTrialService } from "./service.js";

/**
 * `GET …/capability-check?roleId=|sessionId=&taskId=` what a Role or Session can do, what the work needs and what is missing;
 * `GET …/capability-trials` the history, newest first; `GET …/capability-trials/:id` one trial;
 * `POST …/capability-trials` try now (project management), answered at once with the trial, which then runs by itself.
 */
export function registerCapabilityRoutes(app: FastifyInstance, trials: CapabilityTrialService | null): void {
  const project = (params: unknown) => z.object({ projectId: z.uuid() }).parse(params).projectId;
  const ready = () => trials ?? (() => { throw new DomainError("CAPABILITY_UNAVAILABLE", "这个服务没有启用运行时，没有能力可试"); })();
  const reader = <T>(principal: T | null | undefined): T => { if (!principal) throw new DomainError("FORBIDDEN", "Authentication required"); return principal; };
  app.get("/api/projects/:projectId/capability-check", request =>
    ready().view(reader(request.principal), project(request.params), capabilityViewQuerySchema.parse(request.query)));
  app.get("/api/projects/:projectId/capability-trials", async request => {
    const { roleId, limit } = capabilityTrialsQuerySchema.parse(request.query);
    return { items: await ready().list(reader(request.principal), project(request.params), roleId ?? null, limit) };
  });
  app.get("/api/projects/:projectId/capability-trials/:trialId", request =>
    ready().get(reader(request.principal), project(request.params), z.object({ trialId: z.uuid() }).parse(request.params).trialId));
  app.post("/api/projects/:projectId/capability-trials", async (request, reply) =>
    reply.code(202).send(await ready().request(reader(request.principal), project(request.params), capabilityTrialRequestSchema.parse(request.body))));
}
