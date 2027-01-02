import type { Principal } from "@evoloop/contracts";
import { ownSessionAskRequest } from "@evoloop/contracts/own-session-questions";
import { ownSessionReviewFixRequest, ownSessionReviewRequest, ownSessionReviewSkipRequest } from "@evoloop/contracts/own-session-review";
import { ownSessionPullRequestFixRequest } from "@evoloop/contracts/own-session-fix";
import { ownSessionActionRequest, ownSessionCreateRequest, ownSessionEndRequest, ownSessionModelRequest, ownSessionRenameRequest } from "@evoloop/contracts/own-sessions";
import { DomainError } from "@evoloop/contracts/ports";
import { sendMedia, uploadLimit } from "../chat-media/routes.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { OwnSessionQuestionService } from "./questions.js";
import type { OwnSessionReviewService } from "./reviews.js";
import type { PullRequestFixes } from "./pull-request-fixes.js";
import type { OwnSessionService } from "./service.js";

const project = z.object({ projectId: z.uuid() });
const one = project.extend({ id: z.uuid() });
const state = z.enum(["preparing", "open", "kept", "ending", "ended", "failed"]);
const checkLogQuery = z.strictObject({ url: z.url().max(500) });
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new DomainError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "请求不完整。");
  return parsed.data;
};

const who = (request: FastifyRequest): Principal => {
  if (!request.principal) throw new DomainError("FORBIDDEN", "Authentication required");
  return request.principal;
};

export function registerOwnSessionRoutes(app: FastifyInstance, service: OwnSessionService, questions?: OwnSessionQuestionService, reviews?: OwnSessionReviewService, fixes?: PullRequestFixes) {
  const base = "/api/projects/:projectId/own-sessions";
  const scope = (request: FastifyRequest) => ({ principal: who(request), ...parse(project, request.params) });
  const target = (request: FastifyRequest) => ({ principal: who(request), ...parse(one, request.params) });

  app.get(`${base}/options`, async request => { const s = scope(request); return service.options(s.principal, s.projectId); });
  app.get(`${base}/branches`, async request => {
    const s = scope(request);
    const query = parse(z.strictObject({ repository: z.string().min(1).max(100), q: z.string().max(250).default("") }), request.query);
    return service.branches(s.principal, s.projectId, query.repository, query.q);
  });
  app.get(base, async request => {
    const s = scope(request);
    return service.list(s.principal, s.projectId, parse(z.strictObject({ state: state.optional() }), request.query).state);
  });
  app.post(base, async request => {
    const s = scope(request);
    return service.create(s.principal, s.projectId, parse(ownSessionCreateRequest, request.body));
  });
  app.post(`${base}/attachments`, { bodyLimit: uploadLimit }, async (request, reply) => {
    const s = scope(request);
    return reply.code(201).send(await service.upload(s.principal, s.projectId, request.body));
  });
  app.get(`${base}/attachments/:mediaId`, async (request, reply) => {
    const s = scope(request), { mediaId } = parse(z.object({ mediaId: z.uuid() }), request.params);
    const { variant } = parse(z.strictObject({ variant: z.enum(["thumb", "original"]).default("original") }), request.query);
    return sendMedia(reply, await service.uploaded(s.principal, s.projectId, mediaId, variant));
  });
  app.get(`${base}/:id`, async request => { const t = target(request); return service.get(t.principal, t.projectId, t.id); });
  app.get(`${base}/:id/ending`, async request => { const t = target(request); return service.ending(t.principal, t.projectId, t.id); });
  for (const [path, method] of [["retry", "retry"], ["resume", "resume"], ["pull-request", "pullRequest"]] as const)
    app.post(`${base}/:id/${path}`, async request => {
      const t = target(request);
      return service[method](t.principal, t.projectId, t.id, parse(ownSessionActionRequest, request.body).operationId);
    });
  // Nothing is written down of it: asked for twice it is done twice, and does no harm.
  app.post(`${base}/:id/stop-helpers`, async request => {
    const t = target(request); parse(ownSessionActionRequest, request.body);
    return service.stopHelpers(t.principal, t.projectId, t.id);
  });
  app.post(`${base}/:id/checks`, async request => {
    const t = target(request); parse(ownSessionActionRequest, request.body);
    return service.askChecks(t.principal, t.projectId, t.id);
  });
  app.get(`${base}/:id/checks/log`, async request => {
    const t = target(request);
    return service.checkLog(t.principal, t.projectId, t.id, parse(checkLogQuery, request.query).url);
  });
  if (fixes) {
    app.post(`${base}/:id/checks/fix`, async request => { const t = target(request); await fixes.fix(t.principal, t.projectId, t.id, parse(ownSessionPullRequestFixRequest, request.body)); return service.get(t.principal, t.projectId, t.id); });
    app.post(`${base}/:id/checks/fix/stop`, async request => { const t = target(request); parse(ownSessionActionRequest, request.body); await fixes.stopFix(t.principal, t.projectId, t.id); return service.get(t.principal, t.projectId, t.id); });
  }
  if (reviews) {
    app.get(`${base}/:id/review`, async request => { const t = target(request); return reviews.list(t.principal, t.projectId, t.id); });
    const which = (request: FastifyRequest) => parse(z.object({ reviewId: z.uuid() }), request.params).reviewId, whole = z.coerce.number().int().min(0).max(999_999_999);
    app.get(`${base}/:id/review/:reviewId`, async request => { const t = target(request); return reviews.one(t.principal, t.projectId, t.id, which(request)); });
    app.get(`${base}/:id/review/:reviewId/steps`, async request => { const t = target(request); return reviews.steps(t.principal, t.projectId, t.id, which(request), parse(z.strictObject({ after: whole.default(0) }), request.query).after); });
    app.get(`${base}/:id/review/:reviewId/steps/:n`, async request => { const t = target(request); return reviews.step(t.principal, t.projectId, t.id, which(request), parse(z.object({ n: whole }), request.params).n); });
    app.post(`${base}/:id/review`, async request => { const t = target(request); return reviews.start(t.principal, t.projectId, t.id, parse(ownSessionReviewRequest, request.body)); });
    app.post(`${base}/:id/review/fix`, async request => { const t = target(request); return reviews.fix(t.principal, t.projectId, t.id, parse(ownSessionReviewFixRequest, request.body)); });
    app.post(`${base}/:id/review/skip`, async request => { const t = target(request); return reviews.skip(t.principal, t.projectId, t.id, parse(ownSessionReviewSkipRequest, request.body)); });
    app.post(`${base}/:id/review/stop`, async request => { const t = target(request); parse(ownSessionActionRequest, request.body); return reviews.stopReview(t.principal, t.projectId, t.id); });
  }
  if (questions) {
    app.get(`${base}/:id/questions`, async request => { const t = target(request); return questions.list(t.principal, t.projectId, t.id); });
    app.post(`${base}/:id/questions`, async request => {
      const t = target(request);
      return questions.ask(t.principal, t.projectId, t.id, parse(ownSessionAskRequest, request.body));
    });
  }
  app.post(`${base}/:id/rename`, async request => {
    const t = target(request);
    return service.rename(t.principal, t.projectId, t.id, parse(ownSessionRenameRequest, request.body));
  });
  app.post(`${base}/:id/model`, async request => {
    const t = target(request);
    return service.model(t.principal, t.projectId, t.id, parse(ownSessionModelRequest, request.body));
  });
  app.post(`${base}/:id/end`, async request => {
    const t = target(request);
    return service.end(t.principal, t.projectId, t.id, parse(ownSessionEndRequest, request.body));
  });
}
