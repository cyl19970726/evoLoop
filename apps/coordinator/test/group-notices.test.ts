// One notice to several groups (docs/architecture/group-assistant-harness.md §5.8): each group's assistant gets the notice once, as its author
// wrote it, at the group's Session at the time; a Session that is not ready is waited for; one group's trouble never holds back another's.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WaitingGroupNoticeDelivery } from "@evoloop/adapter-postgres/group-notice";
import type { Principal } from "@evoloop/contracts";
import { GroupNoticePump, groupNoticeText, undeliveredText, type GroupNoticeStore } from "../src/group-notices/pump.ts";
import { principalOf } from "../src/identity-principal.ts";

const projectId = "10000000-0000-4000-8000-000000000401", noticeId = "60000000-0000-4000-8000-000000000001";
const groupA = "50000000-0000-4000-8000-00000000000a", groupB = "50000000-0000-4000-8000-00000000000b", groupC = "50000000-0000-4000-8000-00000000000c";
const leader: Principal = { actorId: "leader", projectIds: [projectId], permissions: ["task", "session", "management"] };

function store(deliveries: Array<Partial<WaitingGroupNoticeDelivery> & { groupId: string }>) {
  const rows = deliveries.map(d => ({ noticeId, groupLabel: null, messageId: `m-${d.groupId.slice(-1)}`, attempts: 0, authorActorId: "leader", text: "明天 10 点停机维护半小时",
    createdAt: "2026-12-24T03:00:00.000Z", currentSessionId: `s-${d.groupId.slice(-1)}`, ready: true, ...d }));
  const outcome = new Map<string, string>(), failures = new Map<string, number>(), told: string[] = [], posted = new Map<string, string>(), moved = { calls: 0 };
  const s: GroupNoticeStore = {
    postedTo: async messageId => posted.get(messageId) ?? null,
    redeliverMoved: async () => { moved.calls += 1; return 0; },
    untold: async () => rows.filter(r => outcome.has(r.groupId) && !outcome.get(r.groupId)!.startsWith("posted") && !told.includes(r.groupId))
      .map(r => ({ noticeId, groupId: r.groupId, groupLabel: `${r.groupId.slice(-1)} 群`, refusal: outcome.get(r.groupId)!, authorActorId: r.authorActorId, text: r.text })),
    markTold: async (_n, groupId) => { told.push(groupId); },
    waiting: async () => rows.filter(r => !outcome.has(r.groupId)).sort((x, y) => Number(y.ready && !!y.currentSessionId) - Number(x.ready && !!x.currentSessionId)),
    markPosted: async (_n, groupId, sessionId) => { outcome.set(groupId, `posted ${sessionId}`); },
    markRefused: async (_n, groupId, refusal) => { outcome.set(groupId, refusal); },
    countNotReady: async (_n, groupId) => { rows.find(r => r.groupId === groupId)!.attempts += 1; },
    countFailure: async (_n, groupId, reason) => { const n = (failures.get(groupId) ?? 0) + 1; failures.set(groupId, n); if (n >= 5) outcome.set(groupId, reason); return n >= 5; },
  };
  return { s, rows, outcome, failures, told, posted, moved };
}

test("the notice reaches each group's assistant once, as written, with how to relay it through the gate", () => {
  const text = groupNoticeText({ noticeId, groupId: groupA, authorActorId: "leader", text: "明天 10 点停机维护半小时" });
  assert.match(text, /^leader 发给几个群的通知：\n\n明天 10 点停机维护半小时\n\n/);
  assert.match(text, new RegExp(`evoloop group send --group ${groupA} --for-notice ${noticeId}`));
  assert.match(text, /经发送闸门/);
});

test("each group's copy is posted to its Session now; one not ready waits (and a not-ready refusal is retried under a new operation); one group's trouble never holds back another", async () => {
  const fixture = store([{ groupId: groupA }, { groupId: groupB, ready: false }, { groupId: groupC, currentSessionId: null }]);
  const posts: Array<{ sessionId: string; messageId: string; operationId: string; sender: string }> = [];
  let answers: Record<string, { ok: boolean; definitelyRejected?: boolean; reason?: string }> = {};
  const pump = new GroupNoticePump({ canWrite: () => true, projects: async () => [projectId], store: () => fixture.s, principal: async (_p, actor) => actor === "leader" ? leader : null,
    now: () => "2026-12-24T03:01:00.000Z", onError: () => {},
    post: async (sender, _p, sessionId, _content, messageId, operationId) => { posts.push({ sessionId, messageId, operationId, sender: sender.actorId }); return answers[sessionId] ?? { ok: true }; } });
  await pump.tick();
  assert.deepEqual(posts.map(p => [p.sessionId, p.sender]), [["s-a", "leader"]], "posted as the notice's author; B is not ready, C's group is retired");
  assert.deepEqual([fixture.outcome.get(groupA), fixture.outcome.get(groupC)], ["posted s-a", "GROUP_RETIRED"]);
  // B becomes ready but refuses as not ready (it went down at that moment): retried later under a new operation, the same message id.
  fixture.rows.find(r => r.groupId === groupB)!.ready = true;
  answers = { "s-b": { ok: false, definitelyRejected: true, reason: "MESSAGE_POST_REJECTED:SESSION_NOT_READY" } };
  await pump.tick();
  answers = {};
  await pump.tick();
  const toB = posts.filter(p => p.sessionId === "s-b");
  assert.equal(toB.length, 2);
  assert.deepEqual([toB[0]!.messageId === toB[1]!.messageId, toB[0]!.operationId === toB[1]!.operationId], [true, false]);
  assert.equal(fixture.outcome.get(groupB), "posted s-b");
  await pump.tick();
  assert.equal(posts.length, 3, "each group once");
});

test("an unexpected error or a gone author is that group's own: the other groups are still delivered", async () => {
  const fixture = store([{ groupId: groupA }, { groupId: groupB }, { groupId: groupC, authorActorId: "someone-gone" }]);
  const delivered: string[] = [], errors: string[] = [];
  const pump = new GroupNoticePump({ canWrite: () => true, projects: async () => [projectId], store: () => fixture.s, principal: async (_p, actor) => actor === "leader" ? leader : null,
    now: () => "2026-12-24T03:01:00.000Z", onError: (_e, context) => { errors.push(context); },
    post: async (_sender, _p, sessionId) => { if (sessionId === "s-a") throw Object.assign(new Error("reused"), { code: "OPERATION_REUSED" }); delivered.push(sessionId); return { ok: true }; } });
  await pump.tick();
  assert.deepEqual([delivered, fixture.outcome.get(groupC)], [["s-b"], "AUTHOR_UNAVAILABLE"]);
  for (let round = 0; round < 4; round++) await pump.tick();
  assert.deepEqual([fixture.failures.get(groupA), fixture.outcome.get(groupA)], [5, "ERROR:OPERATION_REUSED"], "given up after five, with its error");
  assert.equal(errors.length, 5);
});

test("routes: the Leader writes a notice (management), members read it, the Leader delivers again to one refused group", async () => {
  const Fastify = (await import("fastify")).default;
  const { ZodError } = await import("zod");
  const { DomainError } = await import("@evoloop/contracts/ports");
  const { GroupNoticeConflict } = await import("@evoloop/adapter-postgres/group-notice");
  const { registerGroupNoticeRoutes } = await import("../src/group-notices/routes.ts");
  const created: unknown[] = [];
  const store = {
    create: async (notice: { noticeId: string; operationId: string; authorActorId: string; text: string; groupIds: readonly string[] }) => {
      if (notice.groupIds.includes(groupC)) throw new GroupNoticeConflict("GROUP_NOT_FOUND", "retired");
      created.push(notice); return { ...notice, createdAt: "t", deliveries: [] } as never;
    },
    notice: async (id: string) => id === noticeId ? { noticeId, deliveries: [] } as never : null,
    notices: async () => [],
    retry: async (_n: string, groupId: string) => groupId === groupA,
  };
  const principals: Record<string, Principal> = { lead: leader, member: { actorId: "assistant", projectIds: [projectId], permissions: ["task"] }, hub: { ...leader, origin: "hub" } };
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = principals[String(request.headers["x-who"])] ?? null; });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409).send({ code: error.code });
    if (error instanceof ZodError) return reply.code(400).send({ code: "INVALID_INPUT" });
    return reply.code(500).send({ code: "INTERNAL" });
  });
  registerGroupNoticeRoutes(app, { getProject: async () => ({}) as never }, () => store);
  const base = `/api/projects/${projectId}/group-notices`;
  const write = (who: string, payload: unknown) => app.inject({ method: "POST", url: base, headers: { "x-who": who }, payload: payload as never });
  const operationId = "70000000-0000-4000-8000-000000000001";
  assert.equal((await write("lead", { operationId, text: "明天停机", groupIds: [groupA, groupB] })).statusCode, 200);
  assert.deepEqual((created[0] as { authorActorId: string; groupIds: string[] }).authorActorId, "leader");
  assert.equal((await write("member", { operationId, text: "明天停机", groupIds: [groupA] })).statusCode, 403, "writing to several groups needs management");
  assert.equal((await write("hub", { operationId, text: "明天停机", groupIds: [groupA] })).statusCode, 403, "an author the Hub signed for could never be delivered: refused at once");
  assert.equal(created.length, 1);
  assert.equal((await write("lead", { operationId, text: "x", groupIds: [groupC] })).statusCode, 404, "a group not on the roster");
  assert.equal((await write("lead", { operationId, text: "", groupIds: [groupA] })).statusCode, 400);
  assert.equal((await write("lead", { operationId, text: "x", groupIds: [] })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: `${base}/${noticeId}`, headers: { "x-who": "member" } })).statusCode, 200, "members read it");
  assert.equal((await app.inject({ method: "GET", url: `${base}/70000000-0000-4000-8000-000000000999`, headers: { "x-who": "member" } })).statusCode, 404);
  const retry = (who: string, groupId: string) => app.inject({ method: "POST", url: `${base}/${noticeId}/retry`, headers: { "x-who": who }, payload: { groupId } });
  assert.equal((await retry("lead", groupA)).statusCode, 200);
  assert.equal((await retry("lead", groupB)).statusCode, 404, "nothing refused there");
  assert.equal((await retry("member", groupA)).statusCode, 403);
  await app.close();
});

test("the author's identity is read again with its Session list: an identity limited to some Sessions never reaches others through the notices", () => {
  const identities = [{ token: "t".repeat(32), actorId: "leader", projectIds: [projectId], permissions: ["task", "session", "management"] as Array<"task" | "session" | "management">,
    sessionIds: ["20000000-0000-4000-8000-00000000000a"] }];
  assert.deepEqual(principalOf(identities as never, projectId, "leader")?.sessionIds, ["20000000-0000-4000-8000-00000000000a"]);
  assert.equal(principalOf(identities as never, "10000000-0000-4000-8000-000000000999", "leader"), null, "another project");
  assert.equal(principalOf(identities as never, projectId, "someone"), null);
});

test("a copy whose post went through but was not recorded is recorded as delivered; a copy that will not arrive is told to the Leader once", async () => {
  const fixture = store([{ groupId: groupA, currentSessionId: null }, { groupId: groupB }, { groupId: groupC, authorActorId: "someone-gone" }]);
  fixture.posted.set("m-a", "s-old");   // A's group is retired now, but its copy reached its old Session before
  const posts: string[] = [], tells: Array<{ content: string; messageId: string }> = [];
  let leaderTarget = false;
  const pump = new GroupNoticePump({ canWrite: () => true, projects: async () => [projectId], store: () => fixture.s, principal: async (_p, actor) => actor === "leader" ? leader : null,
    now: () => "2026-12-24T03:01:00.000Z", onError: error => { throw error; },
    post: async (_sender, _p, sessionId) => { posts.push(sessionId); return { ok: true }; },
    tellLeader: async (_p, content, messageId) => { if (!leaderTarget) return null; tells.push({ content, messageId }); return { ok: true }; } });
  await pump.tick();
  assert.deepEqual([fixture.outcome.get(groupA), posts], ["posted s-old", ["s-b"]], "A is delivered where it went, not refused as retired");
  assert.equal(fixture.outcome.get(groupC), "AUTHOR_UNAVAILABLE");
  assert.equal(fixture.moved.calls, 1, "copies left on an old Session are looked for each round");
  assert.deepEqual(tells, [], "no Leader notice target: nothing told, the copy waits to be told");
  leaderTarget = true;
  await pump.tick(); await pump.tick();
  assert.equal(tells.length, 1, "told once");
  assert.match(tells[0]!.content, /通知没送到「c 群」的群助手：写通知的人已经不在身份文件里。/);
  assert.match(tells[0]!.content, new RegExp(`evoloop group notice-retry ${noticeId} --group ${groupC}`));
  assert.match(undeliveredText({ groupId: groupA, groupLabel: null, refusal: "ERROR:OPERATION_REUSED", noticeId, text: "x" }), /连续出错五次（OPERATION_REUSED），已经放弃/);
});
