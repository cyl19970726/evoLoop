import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { z } from "zod";
import type { SessionObservationService } from "@evoloop/core/session-observation";
import { registerSessionWorkRoutes } from "../src/session-work/routes.ts";
import type { ObservedSession, SessionTrouble } from "@evoloop/contracts/session-observation";
import type { WorkflowService } from "@evoloop/core";
import { buildServer } from "../src/server.ts";

const projectId = "00000000-0000-4000-8000-000000000001";
const taskId = "00000000-0000-4000-8000-000000000002";
const linkId = "00000000-0000-4000-8000-000000000003";
const base = `/api/projects/${projectId}`;
const sessionKey = `external:${linkId}`;

test("Session work routes parse bounded query parameters and pass the authenticated principal", async () => {
  const app = Fastify();
  const seen: unknown[][] = [];
  const principal = { actorId: "reader", projectIds: [projectId], permissions: [] };
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = principal; });
  app.setErrorHandler((error, _request, reply) => reply.code(error instanceof z.ZodError ? 400 : 500).send({ code: "INVALID_INPUT" }));
  const capture = async (...args: unknown[]) => { seen.push(args); return { items: [] }; };
  registerSessionWorkRoutes(app, { directory: capture, changes: capture, snapshot: capture, history: capture,
    profile: capture, profileHistory: capture, assignment: capture, assignmentHistory: capture } as unknown as SessionObservationService);
  try {
    const directory = await app.inject({ url: `${base}/session-work?limit=20&membership=current&search=design` });
    assert.equal(directory.statusCode, 200);
    assert.equal(seen[0]?.[0], principal);
    assert.equal(seen[0]?.[1], projectId);
    assert.deepEqual(seen[0]?.[2], { limit: 20, membership: "current", search: "design" });
    assert.equal((await app.inject({ url: `${base}/session-work?limit=51` })).statusCode, 400);
    assert.equal((await app.inject({ url: `${base}/session-work/changes` })).statusCode, 400);
    assert.equal((await app.inject({ url: `${base}/session-work/${sessionKey}/activities?taskId=${taskId}&importance=important` })).statusCode, 200);
    const since = "2026-11-10T08:00:00.000Z";
    seen.length = 0;
    assert.equal((await app.inject({ url: `${base}/session-work/${sessionKey}/activities?business=1&since=${since}&limit=50` })).statusCode, 200);
    assert.deepEqual(seen[0]?.slice(3), [{ limit: 50, business: true, since }], "business nodes are asked for with a time bound");
    assert.equal((await app.inject({ url: `${base}/session-work/${sessionKey}/activities?business=1&since=yesterday` })).statusCode, 400);
    assert.equal((await app.inject({ url: `${base}/session-work/${sessionKey}/activities?business=2` })).statusCode, 400);
    assert.equal((await app.inject({ url: `${base}/session-work/${sessionKey}/profile/history?cursor=2` })).statusCode, 200);
    assert.equal((await app.inject({ url: `${base}/tasks/${taskId}/assignment/history?cursor=2` })).statusCode, 200);
  } finally { await app.close(); }
});


test("execution projection is awaited for the selected snapshot and never probed per directory row", async () => {
  const app = Fastify();
  const principal = { actorId: "writer", projectIds: [projectId], permissions: ["task", "document", "session"] as Array<"task" | "document" | "session"> };
  const session = { key: sessionKey, capabilities: {} } as ObservedSession;
  let executionReads = 0;
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = principal; });
  registerSessionWorkRoutes(app, {
    directory: async () => ({ items: [session], nextCursor: null }),
    snapshot: async () => ({ session }),
  } as unknown as SessionObservationService, (_principal, _project, value) => value, async (reader, project, value) => {
    assert.equal(reader, principal); assert.equal(project, projectId); assert.equal(value, session);
    executionReads++;
    return { ...value, capabilities: { ...value.capabilities, ordinaryExecution: {
      state: "disabled", reasonCode: "SESSION_MESSAGES_DISABLED", reason: "Disabled", observedAt: "2026-10-27T00:00:00.000Z",
    } } };
  });
  try {
    assert.equal((await app.inject({ url: `${base}/session-work` })).statusCode, 200);
    assert.equal(executionReads, 0, "directory pagination must not load current execution configuration once per row");
    const response = await app.inject({ url: `${base}/session-work/${sessionKey}` });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().session.capabilities.ordinaryExecution.state, "disabled");
    assert.equal(executionReads, 1);
  } finally { await app.close(); }
});

test("a Session in the directory and in its snapshot carries what is wrong with the engine, and /health only how many", async () => {
  const bad = "00000000-0000-4000-8000-0000000000b1", good = "00000000-0000-4000-8000-0000000000b2";
  const owned = (sessionId: string) => ({ key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, capabilities: {} }) as unknown as ObservedSession;
  const external = { key: sessionKey, target: { kind: "external", linkId: bad }, capabilities: {} } as unknown as ObservedSession;
  const troubles: SessionTrouble[] = [{ kind: "model_unknown", since: "2026-12-25T00:00:00.000Z", words: "a sentence", model: "a-model" }];
  const token = "session-work-token-1234567890-session-work";
  let writable = true;
  const none = async () => [];
  const app = await buildServer({
    service: { getProject: async () => ({ id: projectId }), listRoles: async () => ({ items: [], nextCursor: null }), listRoleRevisions: none, listRoleReviews: none,
      listRoleHandoffs: none, listRoleSessionBindings: none, listSchedules: none, listScheduleRevisions: none, listScheduleOccurrences: none } as unknown as WorkflowService,
    credentials: [{ token, actorId: "reader", projectIds: [projectId], permissions: [] }], canWrite: () => writable,
    sessionWork: { directory: async () => ({ items: [bad, good].map(owned).concat(external), nextCursor: null }),
      snapshot: async (_principal: unknown, _project: string, key: string) => ({ session: owned(key.slice("owned:".length)), resources: {} }) } as unknown as SessionObservationService,
    engineTroubles: { of: (project, sessionId) => project === projectId && sessionId === bad ? troubles : [], counts: () => ({ model_unknown: 1, compacting_in_circles: 0 }) },
  });
  const read = async (path: string) => (await app.inject({ url: `${base}${path}`, headers: { authorization: `Bearer ${token}` } })).json();
  try {
    const items = (await read("/session-work")).items as ObservedSession[];
    assert.deepEqual(items.map(item => item.troubles), [troubles, undefined, undefined], "a Session outside evoLoop is never the engine's");
    assert.equal("troubles" in items[1]!, false);
    assert.deepEqual([(await read(`/session-work/owned:${bad}`)).session.troubles, "troubles" in (await read(`/session-work/owned:${good}`)).session], [troubles, false]);
    for (writable of [true, false]) {
      const health = await app.inject({ url: "/health" });
      assert.deepEqual([health.statusCode, health.json().status, health.json().sessionTroubles], [writable ? 200 : 503, writable ? "ok" : "unavailable", { model_unknown: 1, compacting_in_circles: 0 }]);
      assert.ok(!health.body.includes(bad) && !health.body.includes("a-model"));
    }
  } finally { await app.close(); }
});
