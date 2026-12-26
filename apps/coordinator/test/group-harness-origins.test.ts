// The group that raised a task (docs/architecture/group-assistant-harness.md §5.7): who raised it is recorded from the caller's own Session or
// from the message the task answers; what becomes of the task is told to that Session once per change, only for changes after the moment the
// harness acts from; and that moment bounds the Turns it acts on, across restarts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskOriginChange, TaskOriginNotice } from "@evoloop/adapter-postgres/task-origin";
import type { UnobservedGroupTurn } from "@evoloop/adapter-postgres/group-harness";
import type { Principal } from "@evoloop/contracts";
import { groupHarnessConfigurationSchema, type GroupHarnessEntry } from "../src/group-harness/configuration.ts";
import { GroupHarnessPump, type OriginStore } from "../src/group-harness/pump.ts";
import { ConfigurationRefused, ConfigurationSectionClosed } from "../src/configuration-sections.ts";
import { originNoticeText } from "../src/group-harness/origins.ts";
import { CALLER_SESSION_HEADER, CALLER_THREAD_HEADER, ORIGIN_MESSAGE_HEADER, recordCommandOrigin, recordSeatSender, type TaskOriginStore } from "../src/group-harness/origin-routes.ts";

const projectId = "10000000-0000-4000-8000-000000000401", groupId = "50000000-0000-4000-8000-000000000001";
const sessionA = "20000000-0000-4000-8000-00000000000a", sessionB = "20000000-0000-4000-8000-00000000000b", leaderSession = "20000000-0000-4000-8000-0000000000ff";
const threadA = "01a2a6f0-dda4-7743-98bc-0afbf10cdb05", taskId = "30000000-0000-4000-8000-000000000001", messageId = "40000000-0000-4000-8000-000000000001";
const entry = (more: Record<string, unknown> = {}): GroupHarnessEntry => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "ops-harness",
  defect: { owner: "dev" }, timeZone: "Asia/Shanghai", quietStart: false, groups: [{ groupId, owners: [{ senderId: "wxid_owner", label: "负责人" }] }], ...more }])[0]!;

test("the notice says the task's name, what became of it and where to look; a task to be really used is not called usable before it is", () => {
  const change = (more: Partial<TaskOriginChange>): TaskOriginChange => ({ taskId, title: "给代理开新卡", sessionId: sessionA, groupId, groupLabel: "一号群", kind: "done", key: "k", at: "2026-12-24T03:00:00.000Z", ...more });
  const text = (more: Partial<TaskOriginChange>) => originNoticeText(change(more), entry());
  assert.match(text({}), /^你们群提的任务「给代理开新卡」办完了。\n/);
  assert.match(text({ kind: "awaiting_use" }), /做好了，已经交付并通过验收；但还没有在真实场景用过，现在还不能说已经能用。真用过以后，好不好用都会再告诉你/);
  assert.match(text({ kind: "used_bad", reason: "代理那边还是收不到卡" }), /在真实场景用过了，但不好用：代理那边还是收不到卡/);
  assert.match(text({ kind: "returned", reason: "截图里没有出卡记录" }), /验收没通过，退回重做：截图里没有出卡记录/);
  assert.match(text({ kind: "cancelled" }), /停下了，不再做/);
  assert.match(text({ kind: "rescheduled", dueAt: "2026-12-26T10:30:00.000Z" }), /截止时间改到 12\/26 18:30/, "in the project's time zone");
  assert.match(text({ kind: "rescheduled", dueAt: null }), /不再有截止时间/);
  const lines = text({}).split("\n");
  assert.ok(!lines[0]!.includes(taskId), "no internal id in the message itself");
  assert.equal(lines.at(-1), `查看：evoloop task ${taskId} --project ${projectId}`);
  assert.match(lines[1]!, /evoloop group send，经发送闸门/, "the assistant decides what the group hears, through the gate");
});

function originStore() {
  const calls: string[] = [];
  let acting: string | null = null;
  const waiting: TaskOriginNotice[] = [];
  const marked: Array<[string, string]> = [];
  const group = { sessionId: sessionA as string | null, ready: true };
  const store: OriginStore = {
    actingSince: async () => acting,
    setActing: async since => { calls.push(`setActing ${since === null ? "null" : "now"}`); if (since === null) acting = null; else acting ??= since; return acting; },
    collect: async (since, text, at, sendsBack) => {
      calls.push(`collect ${since === null ? "null" : since}`);
      assert.equal(sendsBack({ result: "failed", reviewVerdict: null, conditionReview: undefined }, null), true, "core's own sent-back rule is handed in");
      assert.equal(sendsBack({ result: "notUsed", reviewVerdict: "owner", conditionReview: undefined }, null), false, "waiting for the user's decision is not sent back");
      if (since === null) return [];
      const notice: TaskOriginNotice = { taskId, noticeKey: "done:r2", kind: "done", sessionId: sessionA, groupId, createdAt: at, attempts: 0, messageId: null, postedAt: null, refusal: null,
        text: text({ taskId, title: "给代理开新卡", sessionId: sessionA, groupId, groupLabel: "一号群", kind: "done", key: "done:r2", at }) };
      if (!waiting.some(n => n.noticeKey === notice.noticeKey) && !marked.some(([key]) => key === notice.noticeKey)) waiting.push(notice);
      return [notice];
    },
    noticesAwaitingPost: async () => waiting.filter(n => !marked.some(([key]) => key === n.noticeKey))
      .map(n => ({ ...n, currentSessionId: group.sessionId, ready: group.ready })),
    markNoticePost: async (_task, key, result) => { marked.push([key, "messageId" in result ? "posted" : result.refusal]); },
    countNotReady: async (_task, key) => { const n = waiting.find(x => x.noticeKey === key)!; n.attempts += 1; },
    countFailure: async () => false,
    dropWaiting: async refusal => { let n = 0; for (const x of waiting) if (!marked.some(([key]) => key === x.noticeKey)) { marked.push([x.noticeKey, refusal]); n++; } return n; },
  };
  return { store, calls, marked, group, acting: () => acting };
}
const quietStore = () => ({ unobservedTurns: async () => [], recordObservation: async () => true, cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] });

test("recording only takes changes in and drops what still waits; acting keeps its moment, posts each change once to the group's Session now, and retries a Session that was not ready under a new operation", async () => {
  const origins = originStore();
  const config = { entry: entry() };
  let now = "2026-12-24T02:00:00.000Z";
  const posts: Array<{ sessionId: string; messageId: string; operationId: string }> = [];
  let answer: { ok: boolean; definitelyRejected?: boolean; reason?: string } = { ok: false, definitelyRejected: true, reason: "MESSAGE_POST_REJECTED:SESSION_NOT_READY" };
  const pump = new GroupHarnessPump({
    canWrite: () => true, entries: async () => [config.entry], now: () => now, onError: error => { throw error; }, store: quietStore,
    items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    origins: () => origins.store,
    post: async (_entry, sessionId, _content, messageId, operationId) => { posts.push({ sessionId, messageId, operationId }); return answer; },
  });
  await pump.notifyOrigins(config.entry);
  assert.deepEqual([origins.calls, posts.length], [["setActing null", "collect null"], 0], "recording: changes are taken in, nothing is told");

  config.entry = entry({ mode: "act" });
  await pump.notifyOrigins(config.entry);
  assert.equal(origins.acting(), "2026-12-24T02:00:00.000Z");
  assert.equal(posts.length, 1);
  assert.deepEqual(origins.marked, [], "refused as not ready: the notice waits");
  // Not ready any more at the next round: no post at all, so no new refusal on record.
  origins.group.ready = false;
  await pump.notifyOrigins(config.entry);
  assert.equal(posts.length, 1);
  // Ready again: posted under a new operation (the refused one stays on record), the same message id; told once.
  origins.group.ready = true; answer = { ok: true }; now = "2026-12-24T02:00:30.000Z";
  await pump.notifyOrigins(config.entry);
  assert.equal(origins.acting(), "2026-12-24T02:00:00.000Z", "the moment stays the first one");
  assert.deepEqual([posts[1]!.messageId === posts[0]!.messageId, posts[1]!.operationId === posts[0]!.operationId], [true, false]);
  assert.deepEqual(origins.marked, [["done:r2", "posted"]]);
  await pump.notifyOrigins(config.entry);
  assert.equal(posts.length, 2, "told once");
});

test("a notice goes to the group's Session at the time; a retired group, a refusal for good, and a move back to record are kept as reasons", async () => {
  const run = async (setup: (o: ReturnType<typeof originStore>) => void, answer: { ok: boolean; definitelyRejected?: boolean; reason?: string } = { ok: true }) => {
    const origins = originStore(); setup(origins);
    const posted: string[] = [];
    const pump = new GroupHarnessPump({
      canWrite: () => true, entries: async () => [entry({ mode: "act" })], now: () => "2026-12-24T03:00:00.000Z", onError: error => { throw error; }, store: quietStore,
      items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
      origins: () => origins.store, post: async (_e, sessionId) => { posted.push(sessionId); return answer; },
    });
    await pump.notifyOrigins(entry({ mode: "act" }));
    return { posted, marked: origins.marked, origins, pump };
  };
  const moved = await run(o => { o.group.sessionId = sessionB; });
  assert.deepEqual(moved.posted, [sessionB], "the group has a new Session: posted there, not to the one that raised the task");
  assert.deepEqual((await run(o => { o.group.sessionId = null; })).marked, [["done:r2", "GROUP_RETIRED"]]);
  assert.deepEqual((await run(() => {}, { ok: false, definitelyRejected: true, reason: "MESSAGE_POST_REJECTED:FORBIDDEN" })).marked, [["done:r2", "MESSAGE_POST_REJECTED:FORBIDDEN"]]);
  // Waiting, then the entry records only again: dropped, never posted later.
  const back = await run(o => { o.group.ready = false; });
  await back.pump.notifyOrigins(entry());
  assert.deepEqual(back.marked, [["done:r2", "RECORD_ONLY"]]);
});

test("while the private configuration is wrong a notice is told and waits, however long; corrected, it goes out by itself, once; another error is still its own", async () => {
  const run = async (wrong: Error) => {
    const origins = originStore(), counted: string[] = [], posted: string[] = [], errors: unknown[] = [];
    origins.store.countFailure = async (_task, key, reason) => { counted.push(reason); if (counted.length >= 5) origins.marked.push([key, reason]); return counted.length >= 5; };
    let now: Error | null = wrong;
    const pump = new GroupHarnessPump({
      canWrite: () => true, entries: async () => [entry({ mode: "act" })], now: () => "2026-12-24T03:00:00.000Z", onError: error => { errors.push(error); }, store: quietStore,
      items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
      origins: () => origins.store, post: async (_e, sessionId) => { if (now) throw now; posted.push(sessionId); return { ok: true }; },
    });
    for (let round = 0; round < 6; round++) await pump.notifyOrigins(entry({ mode: "act" }));
    const told = errors.length;
    now = null; await pump.notifyOrigins(entry({ mode: "act" })); await pump.notifyOrigins(entry({ mode: "act" }));
    return { counted, told, posted, marked: origins.marked };
  };
  for (const wrong of [new ConfigurationSectionClosed("residentQueue"), new ConfigurationRefused(["runtime.dailyBudget"])])
    assert.deepEqual(await run(wrong), { counted: [], told: 6, posted: [sessionA], marked: [["done:r2", "posted"]] }, wrong.name);
  const lost = await run(Object.assign(new Error("reused"), { code: "OPERATION_REUSED" }));
  assert.deepEqual([lost.counted.length, lost.posted, lost.marked], [5, [], [["done:r2", "ERROR:OPERATION_REUSED"]]]);
});

test("an entry disabled, removed or made invalid loses its acting moment, so acting again acts only on what comes after", async () => {
  const cleared: string[][] = [];
  let broken = false;
  const pump = new GroupHarnessPump({
    canWrite: () => true, now: () => "2026-12-24T03:00:00.000Z", onError: () => {}, store: quietStore,
    entries: async () => { if (broken) throw new Error("invalid"); return [entry({ mode: "act" }), { ...entry({ projectId: "10000000-0000-4000-8000-000000000402" }), enabled: false }]; },
    items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    clearActingExcept: async keep => { cleared.push([...keep]); return 0; },
  });
  await pump.tick();
  broken = true;
  await pump.tick();
  assert.deepEqual(cleared, [[projectId], []], "only the enabled project keeps its moment; an invalid configuration keeps none");
});

test("Turns settled before the moment the harness acts from are only recorded, also when the entry went straight from off to act", async () => {
  const origins = originStore();
  const observed: Array<[string, boolean]> = [];
  const turns: UnobservedGroupTurn[] = [
    { groupId, sessionId: sessionA, turnId: "t-backlog", messageId: "m", startedAt: "2026-12-23T20:00:00.000Z", settledAt: "2026-12-23T20:00:00.000Z" },
    { groupId, sessionId: sessionA, turnId: "t-new", messageId: "m", startedAt: "2026-12-24T02:00:05.000Z", settledAt: "2026-12-24T02:00:05.000Z" },
  ];
  await origins.store.setActing("2026-12-24T02:00:00.000Z");
  const pump = new GroupHarnessPump({
    canWrite: () => true, entries: async () => [entry({ mode: "act" })], now: () => "2026-12-24T02:01:00.000Z", onError: error => { throw error; },
    store: () => ({ unobservedTurns: async () => turns.filter(t => !observed.some(([id]) => id === t.turnId)),
      recordObservation: async (observation, _threshold, options = {}) => { observed.push([observation.turn.turnId, options.quiet === true]); return true; },
      cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    origins: () => origins.store,
  });
  await pump.observe(entry({ mode: "act" }));
  assert.deepEqual(observed, [["t-backlog", true], ["t-new", false]], "the backlog is recorded, the Turn after the moment is acted on");
});

function originRecords(more: Partial<TaskOriginStore> = {}) {
  const recorded: unknown[] = [], senders: unknown[] = [];
  const store: TaskOriginStore = {
    sessionByThread: async thread => thread === threadA ? sessionA : null,
    hasSession: async id => [sessionA, sessionB, leaderSession].includes(id),
    groupOfSession: async id => id === sessionA ? { groupId, label: "一号群" } : null,
    groupOfMessage: async id => id === messageId ? { groupId, label: "一号群", sessionId: sessionA } : null,
    recordSender: async (message, session) => { senders.push([message, session]); },
    senderOf: async message => message === messageId ? sessionA : null,
    recordOrigin: async (origin, options) => { recorded.push([origin, options]); return { ...origin, revision: 1, groupLabel: "一号群", messageId: origin.messageId ?? null, reason: origin.reason ?? null, recordedAt: origin.at }; },
    origin: async () => null, history: async () => [], notices: async () => [],
    ...more,
  };
  return { store, recorded, senders };
}
const assistant: Principal = { actorId: "group-assistant", projectIds: [projectId], permissions: ["task", "session"], sessionIds: [sessionA, sessionB] };
const leader: Principal = { actorId: "leader", projectIds: [projectId], permissions: ["task", "session", "management"] };
const create = { type: "task.create", projectId, taskId, operationId: "o", title: "给代理开新卡" };

test("a group assistant's task records its own Session and group; several assistants share the identity, the Session it names must be one it may act for", async () => {
  const at = "2026-12-24T02:00:00.000Z";
  const r = originRecords();
  await recordCommandOrigin(assistant, create, { [CALLER_THREAD_HEADER]: threadA }, () => r.store, at);
  assert.deepEqual(r.recorded, [[{ taskId, sessionId: sessionA, groupId, source: "caller", messageId: null, actorId: "group-assistant", at }, { firstOnly: true }]]);
  // A Claude Session names its evoLoop Session instead of a thread.
  const claude = originRecords();
  await recordCommandOrigin(assistant, create, { [CALLER_SESSION_HEADER]: sessionA }, () => claude.store, at);
  assert.equal(claude.recorded.length, 1);
  // Not a Session this identity may act for, a Session that is no group's, or no word at all: nothing is recorded.
  for (const [principal, headers] of [
    [{ ...assistant, sessionIds: [sessionB] }, { [CALLER_THREAD_HEADER]: threadA }],
    [assistant, { [CALLER_SESSION_HEADER]: sessionB }],
    [assistant, {}],
    [assistant, { [CALLER_SESSION_HEADER]: "not-a-uuid" }],
    [{ ...assistant, sessionIds: undefined }, { [CALLER_THREAD_HEADER]: threadA }],
  ] as const) {
    const none = originRecords();
    await recordCommandOrigin(principal as Principal, create, headers, () => none.store, at);
    assert.deepEqual(none.recorded, [], JSON.stringify(headers));
  }
  // A message the assistant sends records its Session; the Leader's task for that message finds the group through it.
  const message = originRecords();
  await recordCommandOrigin(assistant, { type: "session.message.post", projectId, messageId, operationId: "o2" }, { [CALLER_THREAD_HEADER]: threadA }, () => message.store, at);
  assert.deepEqual(message.senders, [[messageId, sessionA]]);
  const forMessage = originRecords();
  await recordCommandOrigin(leader, create, { [ORIGIN_MESSAGE_HEADER]: messageId, [CALLER_SESSION_HEADER]: leaderSession }, () => forMessage.store, at);
  assert.deepEqual(forMessage.recorded, [[{ taskId, sessionId: sessionA, groupId, source: "message", messageId, actorId: "leader", at }, { firstOnly: true }]],
    "the message's sender, not the Leader's own Session");
  const unknown = originRecords();
  await recordCommandOrigin(leader, create, { [ORIGIN_MESSAGE_HEADER]: "40000000-0000-4000-8000-000000000999" }, () => unknown.store, at);
  assert.deepEqual(unknown.recorded, [], "a message whose sender is not known records nothing");
});

test("GET and PUT …/tasks/<id>/group-origin: members read it; setting it needs the task permission, a known sender or a group's Session, and a reason", async () => {
  const Fastify = (await import("fastify")).default;
  const { ZodError } = await import("zod");
  const { DomainError } = await import("@evoloop/contracts/ports");
  const { registerTaskOriginRoutes } = await import("../src/group-harness/origin-routes.ts");
  const r = originRecords();
  const principals: Record<string, Principal> = { lead: leader, reader: { actorId: "reader", projectIds: [projectId], permissions: [] }, outsider: { ...leader, projectIds: [] } };
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = principals[String(request.headers["x-who"])] ?? null; });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409).send({ code: error.code });
    if (error instanceof ZodError) return reply.code(400).send({ code: "INVALID_INPUT" });
    return reply.code(500).send({ code: "INTERNAL" });
  });
  registerTaskOriginRoutes(app, { getProject: async () => ({}) as never, getTask: async () => ({}) as never }, () => r.store, { now: () => "2026-12-24T03:00:00.000Z" });
  const url = `/api/projects/${projectId}/tasks/${taskId}/group-origin`;
  const put = (who: string, payload: unknown) => app.inject({ method: "PUT", url, headers: { "x-who": who }, payload: payload as never });
  assert.deepEqual((await app.inject({ method: "GET", url, headers: { "x-who": "reader" } })).json(), { origin: null, history: [], notices: [] });
  assert.equal((await app.inject({ method: "GET", url, headers: { "x-who": "outsider" } })).statusCode, 403);
  assert.equal((await put("lead", { messageId, reason: "统筹代登记" })).statusCode, 200);
  assert.deepEqual(r.recorded.at(-1), [{ taskId, sessionId: sessionA, groupId, source: "message", messageId, actorId: "leader", reason: "统筹代登记", at: "2026-12-24T03:00:00.000Z" }, undefined]);
  assert.equal((await put("lead", { sessionId: sessionA, reason: "核对过" })).statusCode, 200);
  assert.equal((r.recorded.at(-1) as [{ source: string }])[0].source, "set");
  assert.equal((await put("reader", { sessionId: sessionA, reason: "x" })).statusCode, 403, "no task permission");
  assert.equal((await put("lead", { sessionId: sessionB, reason: "x" })).statusCode, 404, "a Session that is no group's");
  assert.equal((await put("lead", { messageId: "40000000-0000-4000-8000-000000000999", reason: "x" })).statusCode, 404, "a message whose sender is not known");
  assert.equal((await put("lead", { sessionId: sessionA })).statusCode, 400, "a reason is required");
  assert.equal((await put("lead", { sessionId: sessionA, messageId, reason: "x" })).statusCode, 400, "one of the two");
  assert.equal(r.recorded.length, 2, "nothing recorded by a refused call");
  await app.close();
});

test("a message a group assistant sends through an agent seat records the Session it came from, as a direct message does", async () => {
  const r = originRecords();
  await recordSeatSender(assistant, projectId, messageId, { [CALLER_THREAD_HEADER]: threadA }, r.store, "2026-12-24T03:00:00.000Z");
  assert.deepEqual(r.senders, [[messageId, sessionA]]);
  const none = originRecords();
  await recordSeatSender(leader, projectId, messageId, { [CALLER_SESSION_HEADER]: leaderSession }, none.store, "2026-12-24T03:00:00.000Z");
  assert.deepEqual(none.senders, [], "an identity without a Session list cannot say which Session it runs in");
});

test("an unexpected error on one notice is that notice's alone: the next one is still posted, and the failing one is given up after five", async () => {
  const notice = (key: string): TaskOriginNotice & { currentSessionId: string; ready: boolean } => ({ taskId, noticeKey: key, kind: "done", sessionId: sessionA, groupId, text: key,
    createdAt: "2026-12-24T03:00:00.000Z", attempts: 0, messageId: null, postedAt: null, refusal: null, currentSessionId: sessionA, ready: true });
  const waiting = [notice("first"), notice("second")];
  const failures = new Map<string, number>(), done = new Map<string, string>(), errors: string[] = [];
  const store: OriginStore = {
    actingSince: async () => "2026-12-24T02:00:00.000Z", setActing: async () => "2026-12-24T02:00:00.000Z", collect: async () => [],
    noticesAwaitingPost: async () => waiting.filter(n => !done.has(n.noticeKey)),
    markNoticePost: async (_t, key, result) => { done.set(key, "messageId" in result ? "posted" : result.refusal); },
    countNotReady: async () => {}, dropWaiting: async () => 0,
    countFailure: async (_t, key, reason) => { const n = (failures.get(key) ?? 0) + 1; failures.set(key, n); if (n >= 5) done.set(key, reason); return n >= 5; },
  };
  const pump = new GroupHarnessPump({
    canWrite: () => true, entries: async () => [entry({ mode: "act" })], now: () => "2026-12-24T03:00:00.000Z", onError: (_e, context) => { errors.push(context); }, store: quietStore,
    items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    origins: () => store,
    post: async (_e, _s, content) => { if (content === "first") throw Object.assign(new Error("operation reused"), { code: "OPERATION_REUSED" }); return { ok: true }; },
  });
  await pump.notifyOrigins(entry({ mode: "act" }));
  assert.equal(done.get("second"), "posted", "the next notice is posted although the first failed");
  for (let round = 0; round < 4; round++) await pump.notifyOrigins(entry({ mode: "act" }));
  assert.deepEqual([failures.get("first"), done.get("first")], [5, "ERROR:OPERATION_REUSED"], "given up with its error after five");
  assert.equal(errors.length, 5, "each error is reported");
});
