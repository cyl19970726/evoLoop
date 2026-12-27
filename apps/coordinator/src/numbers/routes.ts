import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isProjectMember, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { MEASURES, numbers, type NumbersDeps } from "./service.js";

export interface NumbersRouteDeps extends Pick<NumbersDeps, "store" | "now" | "whoStopped" | "ownPeople"> { mayAsk(principal: Principal, projectId: string): Promise<boolean> }
const when = z.iso.datetime({ offset: true, message: "写成带时区的时间，例如 2026-12-26T20:00:00+08:00" });
const query = z.strictObject({ installed: when, checked: when, code: z.string().trim().min(1).max(100).optional() });

/** `ownSessionsOfOthers`: of these Sessions, the ones somebody opened for themself. */
export function registerNumbersRoute(app: FastifyInstance, service: Pick<WorkflowService, "getProject" | "getTaskOrigin">, deps: NumbersRouteDeps,
  ownSessionsOfOthers: (projectId: string, sessionIds: string[], actorId: string) => Promise<string[]>): void {
  // `*`: a named part that is too long is refused before anybody is asked who may ask.
  app.get<{ Params: { projectId: string; "*": string } }>("/api/projects/:projectId/numbers/*", async (request, reply) => {
    const { principal, params: { projectId } } = request;
    // Asked before anything is said about the question itself: who may not ask gets what an address gets that nothing is at.
    if (!principal || !isProjectMember(principal, projectId) || !await deps.mayAsk(principal, projectId)) { reply.callNotFound(); return reply; }
    await service.getProject(principal, projectId);
    const measure = z.enum(MEASURES, { message: `能数的是：${MEASURES.join("、")}` }).parse(request.params["*"]);
    return numbers({ store: deps.store, now: deps.now, whoStopped: deps.whoStopped, ownPeople: deps.ownPeople,
      // The door of every read of a Task: a lighter one than `getTask`, which also looks at the repository.
      mayOpenTask: (who, project, taskId) => service.getTaskOrigin(who, project, taskId).then(() => true, error => { if (error instanceof DomainError) return false; throw error; }),
      mayOpenSession: async (who, project, sessionId) => mayAccessSession(who, project, sessionId) && !(await ownSessionsOfOthers(project, [sessionId], who.actorId)).length,
    }, principal, projectId, { measure, ...query.parse(request.query) });
  });
}
