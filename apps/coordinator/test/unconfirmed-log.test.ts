import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { DomainError } from "@evoloop/contracts/ports";
import { WorkflowService } from "@evoloop/core";
import { buildServer } from "../src/server.js";

const token = "unconfirmed-log-test-token-0123456789", projectId = randomUUID();
async function ask(failure: unknown) {
  const lines: string[] = [];
  const service = Object.assign(new WorkflowService({} as never), { getProject: async () => { throw failure; } });
  const app = await buildServer({ service, faultLine: line => lines.push(line),
    credentials: [{ token, actorId: "reader", projectIds: [projectId], permissions: [] }] });
  try {
    const reply = await app.inject({ method: "GET", url: `/api/projects/${projectId}?note=private-words`, headers: { authorization: `Bearer ${token}` } });
    return { status: reply.statusCode, body: reply.json(), lines };
  } finally { await app.close(); }
}

test("a 503 RESULT_UNCONFIRMED leaves one log line that its requestId finds, with the original code and no request data", async () => {
  const { status, body, lines } = await ask(Object.assign(new Error("deadlock detected: insert private-words"), { code: "40P01" }));
  assert.equal(status, 503); assert.equal(body.code, "RESULT_UNCONFIRMED");
  assert.equal(lines.length, 1);
  assert.ok(lines[0]!.includes(`requestId=${body.requestId} `), lines[0]);
  assert.match(lines[0]!, /code=40P01/);
  assert.match(lines[0]!, /route=GET \/api\/projects\/:projectId/);
  for (const secret of ["private-words", token, projectId]) assert.ok(!lines[0]!.includes(secret), `the log must not carry ${secret}`);
});

test("an ordinary refusal is an answer, not a fault: nothing is logged", async () => {
  const { status, lines } = await ask(new DomainError("NOT_FOUND", "Project does not exist"));
  assert.equal(status, 404); assert.deepEqual(lines, []);
});
