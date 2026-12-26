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
// Input errors reach people: each is one plain sentence, with no field names or validator terms.
const FIELDS: Record<string, string> = { projectId: "项目编号", seatId: "席位编号", messageId: "消息编号", operationId: "操作编号",
  sessionId: "会话编号", roleId: "职责编号", taskId: "任务编号", taskRevisionId: "任务版本", context: "任务信息", name: "名称",
  reason: "原因", content: "内容", whenBusy: "忙时怎么办", expectedSeq: "读到的换人次数", expectedVersion: "读到的版本号",
  hash: "计划指纹", state: "要看的状态", limit: "条数", beforeSeq: "翻页位置", seq: "第几任", cursor: "翻页位置", attachmentIds: "图和文件" };
const sentence: z.core.$ZodErrorMap = issue => {
  const field = issue.path?.length ? FIELDS[String(issue.path.at(-1))] ?? "有一项内容" : "请求内容";
  if (issue.code === "too_small") return issue.origin === "string" ? `${field}不能为空` : `${field}不能小于 ${issue.minimum}`;
  if (issue.code === "too_big" && issue.origin === "array") return `${field}一次最多带 ${issue.maximum} 个`;
  if (issue.code === "too_big") return issue.origin === "string" ? `${field}太长了，最多 ${issue.maximum} 个字`
    : `${field}不能大于 ${issue.maximum}`;
  if (issue.code === "unrecognized_keys") return "请求里带了这个接口不认识的内容";
  return issue.input === undefined ? `缺少${field}` : `${field}的格式不对`;
};
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value, { error: sentence });
  if (result.success) return result.data;
  // The shared error answer then sends the sentences alone (server.ts).
  throw Object.assign(result.error, { plain: true });
};

/** `sent`: after a message was accepted for a seat, with the caller's headers (the group harness records the Session it came from). */
export function registerSeatRoutes(app: FastifyInstance, service: SeatService,
  sent?: (principal: ReturnType<typeof who>, projectId: string, messageId: string, headers: FastifyRequest["headers"]) => Promise<void>): void {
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
    const body = parse(seatSendRequest, request.body);
    const result = await service.send(who(request), projectId, seatId, body);
    if (sent) {
      try { await sent(who(request), projectId, body.messageId, request.headers); }
      catch (error) { request.log.warn({ code: "SEAT_SENDER_NOT_RECORDED", err: error instanceof Error ? error.message.slice(0, 200) : String(error) }, "sender not recorded"); }
    }
    return result;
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
