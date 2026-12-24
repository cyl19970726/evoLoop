import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { sceneRange, sceneRestoreRequest, sceneUndoRequest } from "@evoloop/contracts/scene";
import type { SceneService } from "./service.js";

const session = z.strictObject({ projectId: z.uuid(), sessionId: z.uuid() });
const who = (principal: Principal | null | undefined): Principal => { if (!principal) throw new DomainError("FORBIDDEN", "Authentication required"); return principal; };

export function registerSceneRoutes(app: FastifyInstance, scene: SceneService): void {
  const base = "/api/projects/:projectId/sessions/:sessionId/scene";
  app.get(`${base}/changes`, async request => {
    const { projectId, sessionId } = session.parse(request.params), { range } = z.strictObject({ range: sceneRange.default("turn") }).parse(request.query);
    return scene.changes(who(request.principal), projectId, sessionId, range);
  });
  app.get(`${base}/tree`, async request => {
    const { projectId, sessionId } = session.parse(request.params), { path } = z.strictObject({ path: z.string().max(4096).default("") }).parse(request.query);
    return scene.tree(who(request.principal), projectId, sessionId, path);
  });
  app.get(`${base}/processes`, async request => {
    const { projectId, sessionId } = session.parse(request.params);
    return scene.processes(who(request.principal), projectId, sessionId);
  });
  app.post(`${base}/undo`, async request => {
    const { projectId, sessionId } = session.parse(request.params);
    return scene.undo(who(request.principal), projectId, sessionId, sceneUndoRequest.parse(request.body));
  });
  app.post(`${base}/undo/:undoId/restore`, async request => {
    const { projectId, sessionId, undoId } = session.extend({ undoId: z.uuid() }).parse(request.params);
    return scene.restore(who(request.principal), projectId, sessionId, undoId, sceneRestoreRequest.parse(request.body));
  });
}
