import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { THUMBNAIL_FALLBACK_HEADER, MEDIA_LIMITS } from "@evoloop/contracts/session-media";
import type { SessionMediaService } from "./media.js";
import type { TurnDiffService } from "./diffs.js";
import type { PullRequestService } from "./pull-requests.js";
import type { PublishedPagesService } from "./pages.js";

const session = z.strictObject({ projectId: z.uuid(), sessionId: z.uuid() });
const who = (p: Principal | null | undefined): Principal => { if (!p) throw new DomainError("FORBIDDEN", "Authentication required"); return p; };
export const uploadLimit = Math.ceil(MEDIA_LIMITS.fileBytes * 4 / 3) + 4096;

/** One picture or file. What is not a picture is never shown in place, and only handed over to be saved. */
export function sendMedia(reply: FastifyReply, out: Awaited<ReturnType<SessionMediaService["bytes"]>>): FastifyReply {
  reply.header("x-content-type-options", "nosniff").header("cache-control", "private, no-store");
  if (out.fallback) reply.header(THUMBNAIL_FALLBACK_HEADER, "original");
  if (out.kind === "image") return reply.type(out.mediaType).send(out.bytes);
  return reply.type("application/octet-stream").header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(out.name)}`).send(out.bytes);
}

export interface ChatMediaRoutes { media?: SessionMediaService; diffs?: TurnDiffService; pullRequests?: PullRequestService; pages?: PublishedPagesService }

export function registerChatMediaRoutes(app: FastifyInstance, s: ChatMediaRoutes): void {
  const base = "/api/projects/:projectId/sessions/:sessionId";
  if (s.media) {
    const media = s.media;
    app.post(`${base}/attachments`, { bodyLimit: uploadLimit }, async (request, reply) => {
      const { projectId, sessionId } = session.parse(request.params);
      return reply.code(201).send(await media.upload(who(request.principal), projectId, sessionId, request.body));
    });
    app.get(`${base}/media`, async request => {
      const { projectId, sessionId } = session.parse(request.params);
      return { items: await media.list(who(request.principal), projectId, sessionId) };
    });
    app.get(`${base}/media/:mediaId`, async (request, reply) => {
      const { projectId, sessionId, mediaId } = session.extend({ mediaId: z.uuid() }).parse(request.params);
      const { variant } = z.strictObject({ variant: z.enum(["thumb", "original"]).default("original") }).parse(request.query);
      return sendMedia(reply, await media.bytes(who(request.principal), projectId, sessionId, mediaId, variant));
    });
    app.get(`${base}/files`, async request => {
      const { projectId, sessionId } = session.parse(request.params);
      const { path } = z.strictObject({ path: z.string().min(1).max(2048) }).parse(request.query);
      return media.readFile(who(request.principal), projectId, sessionId, path);
    });
  }
  if (s.diffs) {
    const diffs = s.diffs;
    app.get(`${base}/turns/:turnId/diff`, async request => {
      const { projectId, sessionId, turnId } = session.extend({ turnId: z.string().min(1).max(256) }).parse(request.params);
      return diffs.read(who(request.principal), projectId, sessionId, turnId);
    });
  }
  if (s.pages) {
    const pages = s.pages;
    app.post(`${base}/pages`, { bodyLimit: 700 * 1024 }, async (request, reply) => {
      const { projectId, sessionId } = session.parse(request.params);
      return reply.code(201).send(await pages.publish(who(request.principal), projectId, sessionId, request.body));
    });
    app.post(`${base}/pages/:pageId/link`, async request => {
      const { projectId, sessionId, pageId } = session.extend({ pageId: z.uuid() }).parse(request.params);
      return pages.readerLink(who(request.principal), projectId, sessionId, pageId);
    });
    app.delete(`${base}/pages/:pageId`, async request => {
      const { projectId, sessionId, pageId } = session.extend({ pageId: z.uuid() }).parse(request.params);
      return pages.withdraw(who(request.principal), projectId, sessionId, pageId);
    });
  }
  if (s.pullRequests) {
    const prs = s.pullRequests;
    app.get("/api/projects/:projectId/tasks/:taskId/pull-requests", async request => {
      const { projectId, taskId } = z.strictObject({ projectId: z.uuid(), taskId: z.uuid() }).parse(request.params);
      return prs.forTask(who(request.principal), projectId, taskId);
    });
    app.get(`${base}/pull-requests`, async request => {
      const { projectId, sessionId } = session.parse(request.params);
      return prs.forSession(who(request.principal), projectId, sessionId);
    });
    app.get("/api/projects/:projectId/pull-requests/:number", async request => {
      const { projectId, number } = z.strictObject({ projectId: z.uuid(), number: z.coerce.number().int().positive().max(999_999_999) }).parse(request.params);
      return prs.one(who(request.principal), projectId, number);
    });
  }
}
