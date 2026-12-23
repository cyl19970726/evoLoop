import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { z } from "zod";
import { registerSeatRoutes } from "../src/seats/routes.js";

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
