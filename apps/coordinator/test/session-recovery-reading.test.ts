/** What the recovery reading says to each reader about stopping the Session: the answer the interrupt command itself would give. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { WorkflowService } from "@evoloop/core";
import { authConfigSchema } from "../src/auth.js";
import { buildServer } from "../src/server.js";

const projectId = randomUUID(), sessionId = randomUUID();
const person = (actorId: string, token: string, more: object = {}) =>
  ({ token, actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], identityKind: "human", decisions: true, ...more });
const tokens = { owner: "a".repeat(40), other: "b".repeat(40), looker: "c".repeat(40) };
const credentials = authConfigSchema.parse([person("owner", tokens.owner), person("another-person", tokens.other), person("looker", tokens.looker, { decisions: false })]);
// The server takes these from the service when it is built.
const queries = { listRoles: async () => ({ items: [], nextCursor: null }), listRoleRevisions: async () => [], listRoleReviews: async () => [], listRoleHandoffs: async () => [],
  listRoleSessionBindings: async () => [], listSchedules: async () => [], listScheduleRevisions: async () => [], listScheduleOccurrences: async () => [] };
const view = { sessionId, gate: null, decisions: [], queues: [], nextAction: "normal_work", partial: false };

test("who may interrupt is read with the Session: a decision right alone is not enough without this Session's execution grant", async () => {
  const app = await buildServer({ credentials, hasRuntimeGrant: (spec: { actorId: string }) => spec.actorId === "owner",
    service: { ...queries, getSessionRecovery: async () => view,
      getRuntimeSession: async () => ({ id: sessionId, projectId, state: "ready", roleId: randomUUID(), authorizationScope: "project", cwd: "/work", sandbox: "workspace-write", model: "model" }),
    } as unknown as WorkflowService });
  try {
    const read = async (token: string) => {
      const response = await app.inject({ url: `/api/projects/${projectId}/runtime/sessions/${sessionId}/recovery`, headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    assert.equal((await read(tokens.owner)).mayInterrupt, true);
    assert.equal((await read(tokens.other)).mayInterrupt, false);
    assert.equal((await read(tokens.looker)).mayInterrupt, false);
    assert.equal((await read(tokens.owner)).nextAction, "normal_work");
  } finally { await app.close(); }
});
