// One notice to several groups (docs/architecture/group-assistant-harness.md §5.8): each group's assistant gets the notice once, as its author
// wrote it, at the group's Session at the time; a Session that is not ready is waited for; one group's trouble never holds back another's.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WaitingGroupNoticeDelivery } from "@evoloop/adapter-postgres/group-notice";
import type { Principal } from "@evoloop/contracts";
import { GroupNoticePump, groupNoticeText, undeliveredText, type GroupNoticeStore } from "../src/group-notices/pump.ts";
import { principalOf } from "../src/identity-principal.ts";
import { ConfigurationRefused, ConfigurationSectionClosed } from "../src/configuration-sections.ts";

const projectId = "10000000-0000-4000-8000-000000000401", noticeId = "60000000-0000-4000-8000-000000000001";
const groupA = "50000000-0000-4000-8000-00000000000a", groupB = "50000000-0000-4000-8000-00000000000b", groupC = "50000000-0000-4000-8000-00000000000c";
const leader: Principal = { actorId: "leader", projectIds: [projectId], permissions: ["task", "session", "management"] };

function store(deliveries: Array<Partial<WaitingGroupNoticeDelivery> & { groupId: string }>) {
  const rows = deliveries.map(d => ({ noticeId, groupLabel: null, messageId: `m-${d.groupId.slice(-1)}`, attempts: 0, authorActorId: "leader", text: "明天 10 点停机维护半小时",
    createdAt: "2026-12-24T03:00:00.000Z", currentSessionId: `s-${d.groupId.slice(-1)}`, ready: true, ...d }));
  const outcome = new Map<string, string>(), failures = new Map<string, number>(), told: string[] = [], posted = new Map<string, string>(), moved = { calls: 0 }, toldTries = new Map<string, number>();
  const s: GroupNoticeStore = {
    postedTo: async messageId => posted.get(messageId) ?? null,
    noteLeftUnhandled: async () => { moved.calls += 1; return 0; },
    untold: async () => rows.filter(r => outcome.has(r.groupId) && !outcome.get(r.groupId)!.startsWith("posted") && !told.includes(r.groupId))
      .map(r => ({ noticeId, groupId: r.groupId, groupLabel: `${r.groupId.slice(-1)} 群`, refusal: outcome.get(r.groupId)!, leftUnhandled: false, authorActorId: r.authorActorId, text: r.text,
        toldCount: 0, toldTries: toldTries.get(r.groupId) ?? 0 })),
    markTold: async (_n, groupId) => { told.push(groupId); },
    countToldTry: async (_n, groupId) => { toldTries.set(groupId, (toldTries.get(groupId) ?? 0) + 1); },
    waiting: async () => rows.filter(r => !outcome.has(r.groupId)).sort((x, y) => Number(y.ready && !!y.currentSessionId) - Number(x.ready && !!x.currentSessionId)),
    markPosted: async (_n, groupId, sessionId) => { outcome.set(groupId, `posted ${sessionId}`); },
    markRefused: async (_n, groupId, refusal) => { outcome.set(groupId, refusal); },
    countNotReady: async (_n, groupId) => { rows.find(r => r.groupId === groupId)!.attempts += 1; },
    countFailure: async (_n, groupId, reason) => { const n = (failures.get(groupId) ?? 0) + 1; failures.set(groupId, n); if (n >= 5) outcome.set(groupId, reason); return n >= 5; },
  };
  return { s, rows, outcome, failures, told, posted, moved, toldTries };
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

test("while the private configuration is wrong a copy is told and waits, however long; corrected, it goes out by itself, once", async () => {
  for (const wrong of [new ConfigurationSectionClosed("sessionMessages"), new ConfigurationRefused(["runtime.dailyBudget"])]) {
    const fixture = store([{ groupId: groupA }]), delivered: string[] = [], errors: unknown[] = [];
    let now: Error | null = wrong;
    const pump = new GroupNoticePump({ canWrite: () => true, projects: async () => [projectId], store: () => fixture.s, principal: async () => leader,
      now: () => "2026-12-24T03:01:00.000Z", onError: error => { errors.push(error); },
      post: async (_sender, _p, sessionId) => { if (now) throw now; delivered.push(sessionId); return { ok: true }; } });
    for (let round = 0; round < 6; round++) await pump.tick();
    assert.deepEqual([fixture.failures.get(groupA) ?? 0, fixture.outcome.get(groupA), errors.length, errors.every(error => error === wrong)], [0, undefined, 6, true], wrong.name);
    now = null; await pump.tick(); await pump.tick();
    assert.deepEqual([delivered, fixture.outcome.get(groupA)], [["s-a"], "posted s-a"], wrong.name);
  }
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
  const retried: unknown[] = [];
  registerGroupNoticeRoutes(app, { getProject: async () => ({}) as never }, () => store, async (_p, _n, groupId, again) => {
    if (groupId !== groupA) throw new GroupNoticeConflict("NOTICE_COPY_IN_PROGRESS", "旧会话还在处理这条通知，等它结束再补发");
    retried.push([groupId, again]);
  });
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
  assert.deepEqual(retried, [[groupA, false]]);
  assert.equal((await retry("lead", groupB)).statusCode, 409, "refused with its reason (the old Session still has it in hand)");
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
  const posts: string[] = [], tells: Array<{ content: string; messageId: string; operationId: string }> = [];
  let leaderTarget = false;
  let leaderSession: "not ready" | "refused not ready" | "ready" = "not ready";
  const pump = new GroupNoticePump({ canWrite: () => true, projects: async () => [projectId], store: () => fixture.s, principal: async (_p, actor) => actor === "leader" ? leader : null,
    now: () => "2026-12-24T03:01:00.000Z", onError: error => { throw error; },
    post: async (_sender, _p, sessionId) => { posts.push(sessionId); return { ok: true }; },
    tellLeader: async (_p, content, messageId, operationId) => {
      if (!leaderTarget) return null;
      if (leaderSession === "not ready") return { ok: false, notReady: true };   // looked at before posting: nothing posted
      tells.push({ content, messageId, operationId });
      // Ready when looked at, not any more when posted: refused by core, tried again under a new operation.
      return leaderSession === "ready" ? { ok: true } : { ok: false, definitelyRejected: true, reason: "MESSAGE_POST_REJECTED:SESSION_NOT_READY" };
    } });
  await pump.tick();
  assert.deepEqual([fixture.outcome.get(groupA), posts], ["posted s-old", ["s-b"]], "A is delivered where it went, not refused as retired");
  assert.equal(fixture.outcome.get(groupC), "AUTHOR_UNAVAILABLE");
  assert.equal(fixture.moved.calls, 1, "copies left unhandled on an old Session are looked for each round (only noted, never posted again)");
  assert.equal(tells.length, 0, "no Leader notice target: nothing told, the copy waits to be told");
  leaderTarget = true;
  await pump.tick(); await pump.tick();
  assert.deepEqual([fixture.told.length, tells.length, fixture.toldTries.size], [0, 0, 0], "the Leader's Session is not ready: nothing posted, nothing counted");
  leaderSession = "refused not ready";
  await pump.tick();
  assert.equal(fixture.told.length, 0, "refused as not ready: not told yet");
  leaderSession = "ready";
  await pump.tick(); await pump.tick();
  assert.equal(fixture.told.length, 1, "told once it is ready, and once only");
  const [notReady, ready] = tells;
  assert.deepEqual([notReady!.messageId === ready!.messageId, notReady!.operationId === ready!.operationId], [true, false], "the same telling, a new operation");
  tells.splice(0, 1);
  assert.match(tells[0]!.content, /通知没送到「c 群」的群助手：写通知的人已经不在身份文件里。/);
  assert.match(tells[0]!.content, /写通知的身份已经不在，补不了，请另写一条。$/, "a retry could not help: no retry command offered");
  assert.match(undeliveredText({ groupId: groupB, groupLabel: null, refusal: "MESSAGE_POST_REJECTED:FORBIDDEN", noticeId, text: "x" }),
    new RegExp(`evoloop group notice-retry ${noticeId} --group ${groupB}`));
  assert.match(undeliveredText({ groupId: groupA, groupLabel: null, refusal: "ERROR:OPERATION_REUSED", noticeId, text: "x" }), /连续出错五次（OPERATION_REUSED），已经放弃/);
});

test("posting one group's copy again: refused, waiting, in hand, relayed, still queued (cancelled first), each by its rule", async () => {
  const { retryNoticeCopy } = await import("../src/group-notices/retry.ts");
  const copy = (more: Record<string, unknown>) => ({ refusal: null, deliveredAt: "2026-12-24T03:00:00.000Z", messageId: "m-1", sessionId: "s-old", messageState: "queued",
    messageVersion: 1, inGroup: false, mayBeInGroup: false, authorActorId: "leader", earlier: 0, ...more });
  const run = async (state: Record<string, unknown> | null, again = false, cancelOk = true) => {
    const calls: string[] = [];
    const deps = { now: () => "2026-12-24T04:00:00.000Z", author: async (_p: string, actor: string) => actor === "leader" ? leader : null,
      store: { copy: async () => state === null ? null : copy(state) as never, retry: async () => { calls.push("retry"); return true; },
        repost: async (_n: string, _g: string, from: string, to: string, earlierState: string | null) => { calls.push(`repost ${from}->${to === "m-1" ? "same" : "new"} ${earlierState}`); return true; } },
      cancel: async (_p: string, author: string, messageId: string, version: number) => { calls.push(`cancel ${messageId}@${version} as ${author}`); return cancelOk ? { ok: true } : { ok: false, code: "MESSAGE_NOT_PENDING" }; } };
    try { await retryNoticeCopy(deps, projectId, noticeId, groupA, again); return calls; }
    catch (error) { return [...calls, `refused ${(error as { code: string }).code}`]; }
  };
  assert.deepEqual(await run({ refusal: "MESSAGE_POST_REJECTED:FORBIDDEN", deliveredAt: null }), ["retry"]);
  assert.deepEqual(await run({ deliveredAt: null }), ["refused NOTICE_COPY_WAITING"]);
  assert.deepEqual(await run({ messageState: "processing" }), ["refused NOTICE_COPY_IN_PROGRESS"], "the old Session still has it in hand");
  assert.deepEqual(await run({ messageState: "replied", inGroup: true }), ["refused NOTICE_COPY_RELAYED"]);
  assert.deepEqual(await run({ messageState: "replied", inGroup: true }, true), ["repost m-1->new replied"], "--again");
  assert.deepEqual(await run({}), ["cancel m-1@1 as leader", "repost m-1->new cancelled"], "still queued there: cancelled first, as its author");
  assert.deepEqual(await run({}, false, false), ["cancel m-1@1 as leader", "refused NOTICE_COPY_IN_PROGRESS"], "it started meanwhile: nothing is posted");
  assert.deepEqual(await run(null), ["refused NOTICE_COPY_NOT_FOUND"]);
  assert.deepEqual(await run({ messageState: "replied", mayBeInGroup: true }), ["refused NOTICE_COPY_RELAYED"], "its send result never came back: it may be in the group");
  assert.deepEqual(await run({ messageState: "replied", mayBeInGroup: true }, true), ["repost m-1->new replied"]);
  assert.deepEqual(await run({ refusal: "AUTHOR_UNAVAILABLE", deliveredAt: null, authorActorId: "someone-gone" }), ["refused NOTICE_AUTHOR_GONE"], "nothing a retry could do");
});

test("a refusal core throws (an identity not allowed that Session) is recorded as refused at once; one that may pass is an error tried again", async () => {
  const { DomainError } = await import("@evoloop/contracts/ports");
  const fixture = store([{ groupId: groupA }, { groupId: groupB }]);
  const errors: string[] = [];
  const pump = new GroupNoticePump({ canWrite: () => true, projects: async () => [projectId], store: () => fixture.s, principal: async () => leader,
    now: () => "2026-12-24T03:01:00.000Z", onError: (_error, context) => { errors.push(context); },
    post: async (_sender, _p, sessionId) => { throw new DomainError(sessionId === "s-a" ? "FORBIDDEN" : "UNAVAILABLE", "x"); } });
  await pump.tick();
  assert.deepEqual([fixture.outcome.get(groupA), fixture.failures.get(groupB)], ["MESSAGE_POST_REJECTED:FORBIDDEN", 1]);
  assert.equal(errors.length, 1, "only the passing one is reported as an error");
});
