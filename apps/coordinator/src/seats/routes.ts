import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { seatAssignRequest, seatMessageCancelRequest, seatPlanApplyRequest, seatRegisterRequest, seatSendRequest } from "@evoloop/contracts/seats";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { SeatService } from "./service.js";

const project = z.strictObject({ projectId: z.uuid() });
const one = project.extend({ seatId: z.uuid() });
const message = one.extend({ messageId: z.uuid() });
const who = (request: FastifyRequest): Principal => {
  if (!request.principal) throw new DomainError("FORBIDDEN", "Authentication required");
  return request.principal;
};
const count = (value: number) => z.coerce.number().int().min(1).max(value);
// Input errors reach people: say each field's problem in Chinese too.
const chinese = z.locales.zhCN().localeError;
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => schema.parse(value, { error: chinese });

export function registerSeatRoutes(app: FastifyInstance, service: SeatService): void {
  const base = "/api/projects/:projectId";
  app.get(`${base}/seats`, async request => service.list(who(request), parse(project, request.params).projectId));
  app.post(`${base}/seats`, async request => service.register(who(request), parse(project, request.params).projectId,
    parse(seatRegisterRequest, request.body)));
  app.get(`${base}/seats/:seatId`, async request => {
    const { projectId, seatId } = parse(one, request.params);
    return service.detail(who(request), projectId, seatId, parse(z.strictObject({ beforeSeq: z.coerce.number().int().positive().optional(),
      limit: count(20).default(5) }), request.query));
  });
  app.get(`${base}/seats/:seatId/succession`, async request => {
    const { projectId, seatId } = parse(one, request.params);
    return service.preview(who(request), projectId, seatId, parse(z.strictObject({ sessionId: z.uuid() }), request.query).sessionId);
  });
  app.post(`${base}/seats/:seatId/tenures`, async request => {
    const { projectId, seatId } = parse(one, request.params);
    return service.assign(who(request), projectId, seatId, parse(seatAssignRequest, request.body));
  });
  app.post(`${base}/seats/:seatId/messages`, async request => {
    const { projectId, seatId } = parse(one, request.params);
    return service.send(who(request), projectId, seatId, parse(seatSendRequest, request.body));
  });
  app.get(`${base}/seats/:seatId/messages`, async request => {
    const { projectId, seatId } = parse(one, request.params);
    const { state } = parse(z.strictObject({ state: z.enum(["held", "unconfirmed"]) }), request.query);
    return service[state](who(request), projectId, seatId);
  });
  app.get(`${base}/seats/:seatId/messages/:messageId`, async request => {
    const { projectId, seatId, messageId } = parse(message, request.params);
    return service.message(who(request), projectId, seatId, messageId);
  });
  app.post(`${base}/seats/:seatId/messages/:messageId/cancel`, async request => {
    const { projectId, seatId, messageId } = parse(message, request.params);
    return service.cancel(who(request), projectId, seatId, messageId, parse(seatMessageCancelRequest, request.body));
  });
  app.get(`${base}/seats/:seatId/work`, async request => {
    const { projectId, seatId } = parse(one, request.params);
    return service.work(who(request), projectId, seatId, parse(z.strictObject({ seq: z.coerce.number().int().positive().optional(),
      cursor: z.string().max(100).regex(/^[0-9T:.Z+-]+\|[0-9a-f-]{36}$/).optional(), limit: count(100).default(30) }), request.query));
  });
  app.get(`${base}/seat-plan`, async request => service.plan(who(request), parse(project, request.params).projectId));
  app.post(`${base}/seat-plan`, async request => service.apply(who(request), parse(project, request.params).projectId,
    parse(seatPlanApplyRequest, request.body)));
}
