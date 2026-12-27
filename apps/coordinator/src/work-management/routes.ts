import type { StaffingCheckResponse } from "@evoloop/contracts/staffing";
import type { FastifyInstance } from "fastify";
import type { WorkflowService } from "@evoloop/core";
import { DomainError } from "@evoloop/contracts/ports";
import { z } from "zod";
import { initialRoleTemplates } from "@evoloop/contracts/roles";
import { standingOf } from "@evoloop/core/roles";
import type { LeaderWorkIndexReader } from "./work-index.js";
import { registerLeaderWorkRoutes } from "./leader-routes.js";
import type { OutsideSchedules } from "../outside-schedules/service.js";

/** Host configuration and excluded Sessions for a project staffing read. */
export interface StaffingReadOptions { options(projectId: string): Promise<{ gateEnabled: boolean; idleDays?: number; excludeSessionIds?: string[] }> }

export async function registerWorkManagementRoutes(app: FastifyInstance, service: WorkflowService, workIndex?: LeaderWorkIndexReader, staffing?: StaffingReadOptions,
  outside?: Pick<OutsideSchedules, "read">) {
  const params = (value: unknown) => z.object({ projectId: z.uuid(), id: z.uuid().optional() }).parse(value);
  const principal = (request: { principal: import("@evoloop/contracts").Principal | null }) => {
    if (!request.principal) throw new DomainError("FORBIDDEN", "Authentication required");
    return request.principal;
  };
  app.get("/api/projects/:projectId/roles", request => {
    const p = params(request.params);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.uuid().optional() }).parse(request.query);
    return service.listRoles(principal(request), p.projectId, q.limit, q.cursor);
  });
  app.get("/api/projects/:projectId/roles/:id", request => { const p = params(request.params); return service.getRole(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/roles/:id/revisions/:revisionId", request => {
    const p=z.strictObject({projectId:z.uuid(),id:z.uuid(),revisionId:z.uuid()}).parse(request.params);
    return service.getRoleRevision(principal(request),p.projectId,p.id,p.revisionId);
  });
  app.get("/api/projects/:projectId/roles/:id/direct-list", request => {
    const p = params(request.params);
    return service.getRoleDirectDispatchList(principal(request), p.projectId, p.id!);
  });
  app.get("/api/projects/:projectId/role-templates", async request => {
    const p = params(request.params), reader = { getLastStandingRevision: (id: string) => service.getLastStandingRoleRevision(principal(request), p.projectId, id) };
    const roles = await service.listRoles(principal(request), p.projectId, 100);
    const standing = await Promise.all(roles.items.map(async role => ({ id: role.id, proposal: (await standingOf(role, reader))?.proposal })));
    return {
      templates: initialRoleTemplates.map(template => {
        const matches = standing.filter(role => role.proposal?.templateKey === template.key && role.proposal.roleClass === template.roleClass);
        return { ...template, state: matches.length ? "established" as const : roles.nextCursor ? "unknown" as const : "not-established" as const,
          roleIds: matches.map(role => role.id) };
      }),
      roles: roles.items, nextCursor: roles.nextCursor,
    };
  });
  app.get("/api/projects/:projectId/domains", request => service.listBusinessDomains(principal(request), params(request.params).projectId));
  app.get("/api/projects/:projectId/domains/:id", request => { const p = params(request.params); return service.getBusinessDomain(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/domains/:id/revisions", request => { const p = params(request.params); return service.listBusinessDomainRevisions(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/domains/:id/route", request => { const p = params(request.params); return service.getDomainRoute(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/roles/:id/hosts", request => { const p = params(request.params); return service.listHostLinks(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/hosts/:id", request => { const p = params(request.params); return service.getHostLink(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/hosts/:id/revisions", request => { const p = params(request.params); return service.listHostLinkRevisions(principal(request), p.projectId, p.id!); });
  const roleQueries = { revisions: service.listRoleRevisions.bind(service), reviews: service.listRoleReviews.bind(service),
    handoffs: service.listRoleHandoffs.bind(service), bindings: service.listRoleSessionBindings.bind(service) };
  for (const [path, query] of Object.entries(roleQueries)) {
    app.get(`/api/projects/:projectId/roles/:id/${path}`, request => { const p = params(request.params); return query(principal(request), p.projectId, p.id!); });
  }
  app.get("/api/projects/:projectId/schedules", request => service.listSchedules(principal(request), params(request.params).projectId));
  // First the read that asks whether the reader belongs to the project; what runs outside the service is put beside it.
  app.get("/api/projects/:projectId/routine-health", async request => {
    const { projectId } = params(request.params), health = await service.getRoutineHealth(principal(request), projectId);
    return outside ? { ...health, outside: await outside.read(projectId) } : health;
  });
  // 分工检查: read-only. The Sessions a managed loop created for itself are left out when the host can name them.
  app.get("/api/projects/:projectId/staffing-check", async request => {
    const p = params(request.params);
    const { gateEnabled, ...options } = await staffing?.options(p.projectId) ?? { gateEnabled: false };
    const check = await service.getStaffingCheck(principal(request), p.projectId, options);
    return { ...check, gateEnabled } satisfies StaffingCheckResponse;
  });
  app.get("/api/projects/:projectId/task-timings", request => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().min(1).max(512).optional() }).parse(request.query);
    return service.listTaskTimings(principal(request), params(request.params).projectId, q.limit, q.cursor);
  });
  app.get("/api/projects/:projectId/tasks/:id/origin", request => {
    const p = params(request.params);
    return service.getTaskOrigin(principal(request), p.projectId, p.id!);
  });
  app.get("/api/projects/:projectId/tasks/:id/timing", request => {
    const p = params(request.params);
    return service.getTaskTiming(principal(request), p.projectId, p.id!);
  });
  app.get("/api/projects/:projectId/resident-queues", request => service.listResidentQueues(principal(request),params(request.params).projectId));
  app.get("/api/projects/:projectId/resident-queues/:id", request => {const p=params(request.params);return service.getResidentQueue(principal(request),p.projectId,p.id!);});
  app.get("/api/projects/:projectId/resident-queues/:id/attempts", request => {
    const p=params(request.params);
    return service.getResidentQueueAttemptHistory(principal(request),p.projectId,p.id!);
  });
  app.get("/api/projects/:projectId/schedules/:id/revisions", request => { const p = params(request.params); return service.listScheduleRevisions(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/schedules/:id/occurrences", request => { const p = params(request.params); return service.listScheduleOccurrences(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/schedules/:id/dispatch", request => { const p = params(request.params); return service.getScheduleDispatchPolicy(principal(request), p.projectId, p.id!); });
  app.get("/api/projects/:projectId/schedules/:id/dispatches", request => {
    const p = params(request.params);
    const q = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().min(1).max(512).optional() }).parse(request.query);
    return service.listScheduleDispatches(principal(request), p.projectId, p.id!, q.limit, q.cursor);
  });
  app.get("/api/projects/:projectId/documents/:id/tasks", request => {
    const p = params(request.params);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.uuid().optional() }).parse(request.query);
    return service.listDocumentTaskReferences(principal(request), p.projectId, p.id!, q.limit, q.cursor);
  });
  if (workIndex) registerLeaderWorkRoutes(app, service, workIndex);
}
