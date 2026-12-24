// One notice to several groups (docs/architecture/group-assistant-harness.md §5.8): the Leader writes it once for the groups it picks; members
// read what became of each group's copy; the Leader delivers again to one group whose copy was refused.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hasPermission, isProjectMember, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { GroupNoticeConflict, noticeUuid, type PgGroupNotices } from "@evoloop/adapter-postgres/group-notice";

export type GroupNoticeRouteStore = Pick<PgGroupNotices, "create" | "notice" | "notices">;
/** Post one group's copy again (retry.ts): refused when it would make two copies that both could reach the group. */
export type GroupNoticeRetry = (projectId: string, noticeId: string, groupId: string, again: boolean) => Promise<void>;
const uuid = z.uuid();

export function registerGroupNoticeRoutes(app: FastifyInstance, service: Pick<WorkflowService, "getProject">, notices: (projectId: string) => GroupNoticeRouteStore,
  retry: GroupNoticeRetry, clock: { now(): string } = { now: () => new Date().toISOString() }): void {
  const member = async (principal: Principal | null, projectId: string): Promise<Principal> => {
    if (!principal || !isProjectMember(principal, projectId)) throw new DomainError("FORBIDDEN", "Group notices require project membership");
    await service.getProject(principal, projectId);
    return principal;
  };
  const manager = async (principal: Principal | null, projectId: string): Promise<Principal> => {
    const who = await member(principal, projectId);
    if (!hasPermission(who, projectId, "management")) throw new DomainError("FORBIDDEN", "Writing to several groups requires the management permission");
    return who;
  };
  const conflict = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); }
    catch (error) {
      if (error instanceof GroupNoticeConflict)
        throw new DomainError(error.code === "GROUP_NOT_FOUND" || error.code === "NOTICE_COPY_NOT_FOUND" ? "NOT_FOUND" : error.code === "NOTICE_OPERATION_CONFLICT" ? "CONFLICT" : error.code, error.message);
      throw error;
    }
  };
  app.post("/api/projects/:projectId/group-notices", async request => {
    const p = z.strictObject({ projectId: uuid }).parse(request.params);
    const body = z.strictObject({ operationId: uuid, text: z.string().trim().min(1).max(4000), groupIds: z.array(uuid).min(1).max(50) }).parse(request.body);
    const who = await manager(request.principal, p.projectId);
    // The copies are posted as their author, read again from this coordinator's identity file: an identity the Hub signed for one request is
    // not there, so its notice could never be delivered. Said now, before anything is written.
    if (who.origin === "hub")
      throw new DomainError("FORBIDDEN", "A notice written through the Hub cannot be delivered: its copies are posted as their author, and the author must be an identity of this coordinator. Write it with this coordinator's own identity.");
    return conflict(() => notices(p.projectId).create({ noticeId: noticeUuid(p.projectId, body.operationId, "notice"), operationId: body.operationId,
      authorActorId: who.actorId, text: body.text, groupIds: body.groupIds, at: clock.now() }));
  });
  app.get("/api/projects/:projectId/group-notices", async request => {
    const p = z.strictObject({ projectId: uuid }).parse(request.params);
    const q = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20) }).parse(request.query);
    await member(request.principal, p.projectId);
    return { items: await notices(p.projectId).notices(q.limit) };
  });
  app.get("/api/projects/:projectId/group-notices/:noticeId", async request => {
    const p = z.strictObject({ projectId: uuid, noticeId: uuid }).parse(request.params);
    await member(request.principal, p.projectId);
    const notice = await notices(p.projectId).notice(p.noticeId);
    if (!notice) throw new DomainError("NOT_FOUND", "No such group notice");
    return notice;
  });
  app.post("/api/projects/:projectId/group-notices/:noticeId/retry", async request => {
    const p = z.strictObject({ projectId: uuid, noticeId: uuid }).parse(request.params);
    const body = z.strictObject({ groupId: uuid, again: z.boolean().default(false) }).parse(request.body);
    await manager(request.principal, p.projectId);
    await conflict(() => retry(p.projectId, p.noticeId, body.groupId, body.again));
    return (await notices(p.projectId).notice(p.noticeId))!;
  });
}
