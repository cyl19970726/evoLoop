import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { z } from "zod";
import { WorkflowService } from "@evoloop/core";
import { registerSeatRoutes } from "../src/seats/routes.js";
import { buildServer } from "../src/server.js";

test("a seat request with a wrong field says so in Chinese", async () => {
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => reply.code(400).send({ messages: (error as z.ZodError).issues.map(issue => issue.message) }));
  app.addHook("preHandler", async request => { (request as { principal?: unknown }).principal = { actorId: "owner", projectIds: [], permissions: [] }; });
  registerSeatRoutes(app, {} as never);
  const id = "00000000-0000-4000-8000-000000000001";
  const response = await app.inject({ method: "POST", url: `/api/projects/${id}/seats/${id}/messages`,
    payload: { operationId: "x", messageId: id, content: "", extra: 1 } });
  const { messages } = response.json() as { messages: string[] };
  assert.equal(messages.length, 3);
  for (const message of messages) assert.match(message, /[\u4e00-\u9fff]/);
  await app.close();
});

test("the service answers a wrong seat request in plain sentences, with no field names or validator terms", async () => {
  const id = "00000000-0000-4000-8000-000000000001", token = "s".repeat(40);
  const app = await buildServer({ service: new WorkflowService({} as never),
    credentials: [{ token, actorId: "owner", projectIds: [id], permissions: ["session"] }], seats: {} as never });
  const say = async (payload: Record<string, unknown>) => {
    const response = await app.inject({ method: "POST", url: `/api/projects/${id}/seats/${id}/messages`,
      headers: { authorization: `Bearer ${token}` }, payload });
    assert.equal(response.statusCode, 400, response.body);
    return (response.json() as { message: string }).message;
  };
  try {
    const whole = { operationId: id, messageId: id };
    assert.equal(await say({ ...whole, content: "   " }), "内容不能为空。");
    assert.equal(await say(whole), "缺少内容。");
    assert.equal(await say({ ...whole, content: "x".repeat(16001) }), "内容太长了，最多 16000 个字。");
    assert.equal(await say({ ...whole, messageId: "nope", content: "hi" }), "消息编号的格式不对。");
    assert.equal(await say({ ...whole, content: "hi", extra: 1 }), "请求里带了这个接口不认识的内容。");
    assert.equal(await say({ ...whole, content: "hi", whenBusy: "later" }), "忙时怎么办的格式不对。");
    assert.equal(await say({ ...whole, content: "hi", attachmentIds: Array.from({ length: 9 }, () => id) }), "图和文件一次最多带 8 个。");
  } finally { await app.close(); }
});
