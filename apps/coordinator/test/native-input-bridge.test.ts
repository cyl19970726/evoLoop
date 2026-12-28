import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Principal, RuntimeSessionRecord } from "@evoloop/contracts";
import type { NativeInputCapture, NativeInputEvent, NativeInputRecord, NobodyAnswered } from "@evoloop/contracts/native-input";
import type { RuntimePort } from "@evoloop/contracts/runtime";
import type { NativeInputService } from "@evoloop/core/native-input";
import { NativeInputBridge } from "../src/runtime/native-input.js";
import { writerLock } from "./writer-lock.ts";

const now = "2026-10-27T06:00:00.000Z";
function setup(options: { mayAsk?: (session: RuntimeSessionRecord) => boolean; answerWithinMs?: number; clock?: () => string; isOther?: boolean; stopsFor?: (session: RuntimeSessionRecord) => boolean } = {}) {
  const projectId = randomUUID(), sessionId = randomUUID(), connectionId = randomUUID();
  const principal: Principal = { actorId: "human", identityKind: "human", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const session = { projectId, id: sessionId, state: "ready", nativeThreadId: "thread" } as RuntimeSessionRecord;
  const capture: NativeInputCapture = { projectId, sessionId, id: randomUUID(), connectionId, nativeRequestId: "rpc-1",
    threadId: "thread", turnId: "turn", itemId: "item", method: "item/tool/requestUserInput",
    questions: [{ id: "q", header: "选择", question: "使用哪一个？", isOther: options.isOther ?? false,
      options: [{ label: "A", description: "第一项" }, { label: "B", description: "第二项" }] }],
    isBlocking: true, supported: true, unavailableReason: null, observedAt: now };
  let record: NativeInputRecord | null = null, live = true, authority = true, connected = true, captures = 0, sends = 0, failSend = false;
  const instead: Array<Record<string, string[]>> = [];
  let beforeCapture: (() => void) | null = null; const lock = writerLock(), invalidated: string[] = [];
  let listener: ((event: NativeInputEvent) => void | Promise<void>) | null = null;
  const service = {
    async capture(value: NativeInputCapture) {
      captures++; beforeCapture?.(); if (record?.id === value.id) return record;
      record = { ...value, version: 1, state: "pending", source: { kind: "run", runId: randomUUID(), operationId: randomUUID(),
        actorId: "worker", taskId: randomUUID(), taskRevisionId: randomUUID() }, response: null, reason: null, createdAt: now, updatedAt: now };
      return record;
    },
    async answerForNobody(_project: string, id: string, connection: string, by: NobodyAnswered, answers: Record<string, string[]>) {
      if (record?.id !== id || record.connectionId !== connection || record.state !== "pending") return null;
      record = { ...record, state: "response_saved", reason: by, version: record.version + 1, response: { operationId: randomUUID(), actorId: "evoloop",
        answers, savedAt: now, attemptedAt: null, submittedAt: null, outcome: "pending", by } };
      return record;
    },
    async closed(_project: string, id: string, connection: string, reason: string) {
      if (record?.id === id && record.connectionId === connection && !["resolved", "unavailable"].includes(record.state))
        record = { ...record, state: reason === "native_resolved" ? "resolved" : "unavailable", reason, version: record.version + 1 };
      return record;
    },
    async get() { return record; }, async list() { return record ? [record] : []; },
    async pendingQuestions() { return record?.state === "pending" && record.supported ? [record] : []; },
    async refreshSources() {}, async invalidateConnections(_project: string, connection: string) {
      invalidated.push(connection);
      if (record && record.connectionId !== connection) await service.closed(projectId, record.id, record.connectionId, "disconnected");
    },
    async pendingResponses() { return record?.state === "response_saved" && record.response?.outcome === "pending" ? [record] : []; },
    async claimResponse(_project: string, id: string, connection: string) {
      if (record?.id !== id || record.connectionId !== connection || record.response?.outcome !== "pending") return null;
      record = { ...record, response: { ...record.response, attemptedAt: now, outcome: "attempted" } }; return record;
    },
    async finishResponse(_project: string, _id: string, _connection: string, outcome: "submitted" | "unknown") {
      if (record?.response) record = { ...record, response: { ...record.response, outcome, submittedAt: outcome === "submitted" ? now : null } };
    },
  };
  const runtime = {
    nativeInputConnectionId: () => connected ? connectionId : null,
    onNativeInput(value: typeof listener) { listener = value; return () => { listener = null; }; },
    hasPendingInput: (id: string, connection: string) => live && id === capture.id && connection === connectionId,
    async respondToInput(id: string, connection: string, answers: Record<string, string[]>) {
      assert.equal(record?.response?.outcome, "attempted", "intent must be durable before the wire attempt");
      // Released for nobody (the Role may not ask, or the owner took too long): saved like an answer first, so none can be lost.
      if (record.response.by) { instead.push(answers); live = false; if (failSend) throw Error("unknown pipe write"); return; }
      assert.equal(id, capture.id); assert.equal(connection, connectionId); assert.deepEqual(answers, { q: ["B"] });
      sends++; live = false;
      if (failSend) throw Error("unknown pipe write");
    },
  } as unknown as RuntimePort;
  const bridge = new NativeInputBridge({ service: service as unknown as NativeInputService,
    canWrite: lock.canWrite, whenWritable: lock.whenWritable, projects: async () => [projectId], principal: async () => principal,
    session: async () => session, executionAuthorized: async () => authority, now: options.clock ?? (() => now),
    ...(options.mayAsk ? { mayAsk: options.mayAsk } : {}), ...(options.answerWithinMs ? { answerWithinMs: options.answerWithinMs } : {}), ...(options.stopsFor ? { stopsFor: options.stopsFor } : {}) });
  bridge.attach(runtime);
  return { bridge, projectId, principal, session, capture, runtime, service,
    emit: async (event: NativeInputEvent) => { await listener?.(event); },
    get record() { return record; }, get sends() { return sends; }, get instead() { return instead; },
    saveResponse() {
      assert.ok(record); record = { ...record, state: "response_saved", response: { operationId: randomUUID(), actorId: principal.actorId,
        answers: { q: ["B"] }, savedAt: now, attemptedAt: null, submittedAt: null, outcome: "pending" } };
    },
    stopLive() { live = false; }, revoke() { authority = false; }, loseLease() { lock.lose(); }, lock, invalidated, get captures() { return captures; }, goAway() { live = false; connected = false; },
    failSend() { failSend = true; }, beforeCapture(action: () => void) { beforeCapture = action; },
  };
}

test("reply intent is sent once on the same connection and never restarts native work", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture });
  await f.bridge.requireReply(f.principal, f.projectId, f.capture.id);
  const view = (await f.bridge.views(f.principal, f.projectId, f.session.id))[0]!;
  assert.equal(view.canReply, true);
  assert.equal("nativeRequestId" in view, false); assert.equal("connectionId" in view, false);
  f.saveResponse(); await f.bridge.pump(f.projectId, [f.session]); await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.sends, 1); assert.equal(f.record?.response?.outcome, "submitted");
  await f.emit({ type: "closed", projectId: f.projectId, id: f.capture.id, connectionId: f.capture.connectionId,
    reason: "native_resolved", observedAt: now });
  assert.equal(f.record?.state, "resolved"); assert.equal(f.record?.response?.outcome, "submitted");
});

test("a native resolution overtaking persistence cannot leave a dead question answerable", async () => {
  const f = setup(); f.beforeCapture(() => f.stopLive());
  await f.emit({ type: "requested", request: f.capture });
  assert.equal(f.record?.state, "unavailable"); assert.equal(f.record?.reason, "request_unavailable");
  await assert.rejects(() => f.bridge.requireReply(f.principal, f.projectId, f.capture.id));
  assert.equal(f.sends, 0);
});

test("uncertain send is recorded without replay even while the saved response remains visible", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture }); f.saveResponse(); f.failSend();
  await f.bridge.pump(f.projectId, [f.session]); await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.sends, 1); assert.equal(f.record?.response?.outcome, "unknown");
});

test("revoked current execution authority blocks a reply saved under earlier authority", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture }); f.saveResponse(); f.revoke();
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.sends, 0); assert.equal(f.record?.state, "unavailable");
  assert.equal(f.record?.reason, "authorization_revoked");
});

test("a read-only identity or lost coordinator lease cannot reply", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture });
  await assert.rejects(() => f.bridge.requireReply({ ...f.principal, permissions: [] }, f.projectId, f.capture.id));
  f.loseLease(); await assert.rejects(() => f.bridge.requireReply(f.principal, f.projectId, f.capture.id));
  assert.equal(f.sends, 0);
});

test("an answer that is saved is not thrown away because the service cannot write when it is about to go out", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture }); f.saveResponse();
  // Lost after the round began: what was looked at first said it could.
  f.service.refreshSources = async () => { f.loseLease(); };
  await f.bridge.pump(f.projectId, [f.session]);
  assert.deepEqual([f.record?.state, f.record?.response?.outcome, f.sends], ["response_saved", "pending", 0]);
  f.service.refreshSources = async () => {}; f.lock.back();
  await f.bridge.pump(f.projectId, [f.session]);
  assert.deepEqual([f.record?.response?.outcome, f.sends], ["submitted", 1]);
});

test("a listed question names the Task when a Run started its Turn, and none when a message did", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture });
  const listed = async () => (await f.bridge.sessionQuestions(f.principal, f.projectId))[0];
  assert.equal((await listed())?.taskId, (f.record!.source as { taskId: string }).taskId);
  f.record!.source = { kind: "message", messageId: randomUUID(), processingId: randomUUID(), operationId: randomUUID(), actorId: "worker" };
  assert.equal((await listed())?.taskId, null);
});

test("a question a Turn is blocked on is listed for whoever may answer it, and leaves the list once answered or closed", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture });
  const [question] = await f.bridge.sessionQuestions(f.principal, f.projectId);
  assert.ok(question);
  assert.deepEqual([question.id, question.sessionId, question.turnId, question.version], [f.capture.id, f.session.id, "turn", 1]);
  assert.equal(question.title, "选择");
  assert.equal(question.detail, "使用哪一个？");
  assert.deepEqual(question.questions[0]?.options?.map(option => option.label), ["A", "B"]);
  const stranger: Principal = { ...f.principal, actorId: "stranger", decisions: false, permissions: ["task"] };
  assert.deepEqual(await f.bridge.sessionQuestions(stranger, f.projectId), [], "someone who may not reply is not shown it");
  // Agent identities never answer for the owner: not the one that sent the work (the source), not one with decision rights.
  for (const agent of [{ ...f.principal, actorId: "worker", identityKind: "agent" as const, decisions: false },
                       { ...f.principal, actorId: "leader", identityKind: "agent" as const, decisions: true },
                       { ...f.principal, actorId: "leader", identityKind: undefined }]) {
    assert.deepEqual(await f.bridge.sessionQuestions(agent, f.projectId), [], `${agent.actorId} is not shown it`);
    await assert.rejects(() => f.bridge.requireReply(agent, f.projectId, f.capture.id), /只能由使用者本人回答/);
  }
  f.stopLive();
  assert.deepEqual(await f.bridge.sessionQuestions(f.principal, f.projectId), [], "a request the runtime no longer holds cannot be answered, so it is not offered");
});

test("while the service cannot write a question stays listed for whoever may answer it, though no answer is taken until it can again", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture });
  const listed = async (who = f.principal) => (await f.bridge.sessionQuestions(who, f.projectId)).map(item => item.id);
  f.loseLease();
  assert.deepEqual(await listed(), [f.capture.id], "it is still theirs to answer: that it cannot be taken just now is no answer");
  await assert.rejects(() => f.bridge.requireReply(f.principal, f.projectId, f.capture.id), /现在只能看，不能写/);
  const view = await f.bridge.one(f.principal, f.projectId, f.capture.id);
  assert.equal(view.canReply, false); assert.match(view.reason!, /现在只能看，不能写/);
  // Not being able to write puts nobody on the list who is not on it otherwise, and keeps nothing there that is over.
  assert.deepEqual(await listed({ ...f.principal, permissions: ["task"] }), []);
  assert.deepEqual(await listed({ ...f.principal, actorId: "leader", identityKind: "agent" }), []);
  f.lock.back();
  await f.bridge.requireReply(f.principal, f.projectId, f.capture.id);
  assert.equal((await f.bridge.one(f.principal, f.projectId, f.capture.id)).canReply, true);
  f.loseLease(); f.stopLive();
  assert.deepEqual(await listed(), []);
});

test("a question from a Role that may not ask is released at once, saying nobody will, and never reaches the owner's list", async () => {
  for (const isOther of [true, false]) {
    const f = setup({ mayAsk: session => session.roleId === "development", isOther });
    await f.emit({ type: "requested", request: f.capture });
    assert.equal(f.instead.length, 1);
    // Free text: the words. Options only: an empty list, so no option is picked for anyone.
    if (isOther) assert.match(f.instead[0]!.q![0]!, /不能停下来问使用者，没有人会回答。请按你的判断继续/);
    else assert.deepEqual(f.instead[0], { q: [] });
    assert.equal(f.record?.state, "response_saved"); assert.equal(f.record?.response?.by, "role_not_allowed");
    assert.equal(f.record?.response?.outcome, "submitted");
    assert.deepEqual(await f.bridge.sessionQuestions(f.principal, f.projectId), []);
  }
  const allowed = setup({ mayAsk: () => true });
  await allowed.emit({ type: "requested", request: allowed.capture });
  assert.equal(allowed.instead.length, 0); assert.equal(allowed.record?.state, "pending");
  assert.equal((await allowed.bridge.sessionQuestions(allowed.principal, allowed.projectId)).length, 1);
});

test("a question nobody answers in time is released 'not answered, go on', so the Turn, its queue and a restart are not held", async () => {
  for (const isOther of [true, false]) {
    let clock = now;
    const f = setup({ mayAsk: () => true, answerWithinMs: 6 * 3600_000, clock: () => clock, isOther });
    await f.emit({ type: "requested", request: f.capture });
    clock = "2026-10-27T11:59:00.000Z";
    await f.bridge.pump(f.projectId, [f.session]);
    assert.equal(f.instead.length, 0, "still within the time");
    assert.equal(f.record?.state, "pending");
    clock = "2026-10-27T12:00:00.000Z";
    await f.bridge.pump(f.projectId, [f.session]);
    assert.equal(f.instead.length, 1);
    if (isOther) assert.match(f.instead[0]!.q![0]!, /使用者 6 小时内没有回答这个问题。请按你的判断继续，并在交付或回复里写明/);
    else assert.deepEqual(f.instead[0], { q: [] });
    assert.equal(f.record?.response?.by, "answer_timeout"); assert.equal(f.record?.response?.outcome, "submitted");
    await f.bridge.pump(f.projectId, [f.session]);
    assert.equal(f.instead.length, 1, "released once");
  }
});

test("a Session the owner opened is told to stop and wait for them, a team seat goes on as before; where only an option can be given nothing is told, nor said to have been", async () => {
  for (const isOther of [true, false]) for (const own of [true, false]) {
    let clock = now;
    const f = setup({ mayAsk: () => true, answerWithinMs: 6 * 3600_000, clock: () => clock, isOther, stopsFor: session => own && session.id === f.session.id });
    await f.emit({ type: "requested", request: f.capture });
    clock = "2026-10-27T12:00:00.000Z";
    await f.bridge.pump(f.projectId, [f.session]);
    const said = f.instead[0]!.q!;
    if (!isOther) assert.deepEqual(said, []); else if (own) assert.deepEqual(said, ["他还没回，先停在这里，等他回话再做。"]); else assert.match(said[0]!, /请按你的判断继续/);
    assert.equal(f.record?.response?.by, own && isOther ? "answer_timeout_stopped" : "answer_timeout");
    const late = (await f.bridge.views(f.principal, f.projectId, f.session.id))[0]!.reason!;
    if (own && isOther) { assert.match(late, /先停在这里等你/); assert.doesNotMatch(late, /判断/); } else assert.match(late, /按自己的判断接着做了/);
  }
});

test("a release whose send fails stays recorded as unknown, not closed, and is not sent twice", async () => {
  let clock = now;
  const f = setup({ mayAsk: () => true, answerWithinMs: 6 * 3600_000, clock: () => clock });
  await f.emit({ type: "requested", request: f.capture });
  f.failSend();
  clock = "2026-10-27T12:00:00.000Z";
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.instead.length, 1);
  assert.equal(f.record?.state, "response_saved"); assert.equal(f.record?.response?.outcome, "unknown");
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.instead.length, 1);
});

test("an answer saved just before the time runs out goes out as the owner's; one saved after is refused with a sentence", async () => {
  let clock = now;
  const f = setup({ mayAsk: () => true, answerWithinMs: 6 * 3600_000, clock: () => clock });
  await f.emit({ type: "requested", request: f.capture });
  f.saveResponse();
  clock = "2026-10-27T12:00:00.000Z";
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.instead.length, 0, "the time limit does not replace a saved answer");
  assert.equal(f.sends, 1); assert.equal(f.record?.response?.outcome, "submitted");
  const late = setup({ mayAsk: () => true, answerWithinMs: 6 * 3600_000, clock: () => clock });
  await late.emit({ type: "requested", request: late.capture });
  clock = "2026-10-28T00:00:00.000Z";
  await late.bridge.pump(late.projectId, [late.session]);
  assert.equal(late.instead.length, 1);
  await assert.rejects(() => late.bridge.requireReply(late.principal, late.projectId, late.capture.id), /等了太久没人答，席位已经按自己的判断接着做了/);
});

// ---- the writer's lock is lost for a few seconds and got back in place ----
const settle = () => new Promise(done => setTimeout(done, 5));

test("a question asked while nothing can be saved waits and is put to the owner then, instead of being refused on the spot", async () => {
  const f = setup(); f.loseLease(); let over: string | null = null;
  const asked = f.emit({ type: "requested", request: f.capture }).then(() => { over = "taken"; }, () => { over = "refused"; });
  await settle(); assert.deepEqual([over, f.captures], [null, 0]); f.lock.back(); await asked;
  assert.deepEqual([over, f.record?.state], ["taken", "pending"]); assert.equal((await f.bridge.views(f.principal, f.projectId, f.session.id))[0]!.canReply, true);
});

test("it waits for half a minute at most, and is then refused as before", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse(now) }); const turn = async () => { for (let n = 0; n < 20; n++) await Promise.resolve(); };
  const f = setup(); f.loseLease(); let over: string | null = null; void f.emit({ type: "requested", request: f.capture }).then(() => { over = "taken"; }, () => { over = "refused"; });
  await turn(); t.mock.timers.tick(29_900); await turn(); assert.equal(over, null); t.mock.timers.tick(200); await turn(); assert.deepEqual([over, f.captures], ["refused", 0]);
});

test("the connection that asked goes away: the wait is over, so a new one is not held up", async () => {
  const f = setup(); f.loseLease(); let over: string | null = null; void f.emit({ type: "requested", request: f.capture }).then(() => { over = "taken"; }, () => { over = "refused"; });
  await settle(); assert.equal(over, null);
  // Another engine's connection being replaced is no reason to give this one up.
  let drained = false; const draining = f.bridge.drain().then(() => { drained = true; }); await settle(); assert.deepEqual([over, drained], [null, false]);
  // At once, and not when the half minute it may wait is over.
  f.goAway(); void f.bridge.drain(); await settle(); await settle(); assert.deepEqual([over, drained], ["refused", true]); await draining;
});

test("the database goes away while the question is saved: tried once more, and never put twice", async () => {
  for (const known of [false, true]) {
    const f = setup(); let times = 0; f.beforeCapture(() => { if (times++) return; if (known) f.loseLease(); throw new Error("Connection terminated unexpectedly"); });
    const asked = f.emit({ type: "requested", request: f.capture }); await settle(); if (known) { assert.equal(f.captures, 1); f.lock.back(); } await asked;
    assert.deepEqual([f.captures, f.record?.state, f.record?.version], [2, "pending", 1]);
  }
  const f = setup(); f.beforeCapture(() => { throw new Error("Connection terminated unexpectedly"); }); await assert.rejects(f.emit({ type: "requested", request: f.capture })); assert.equal(f.captures, 2);
});

test("a question that ends while nothing can be saved is recorded as ended afterwards", async () => {
  const f = setup(); await f.emit({ type: "requested", request: f.capture }); f.loseLease(); f.stopLive();
  const ended = f.emit({ type: "closed", projectId: f.projectId, id: f.capture.id, connectionId: f.capture.connectionId, reason: "native_resolved", observedAt: now }); await settle(); assert.equal(f.record?.state, "pending");
  f.lock.back(); await ended; assert.equal(f.record?.state, "resolved");
});

test("a connection opened while nothing can be saved: questions of older ones are closed once that is possible, and a stop does not wait", async () => {
  const f = setup(); f.loseLease(); const opening = f.bridge.opened(); await settle(); assert.deepEqual(f.invalidated, []); f.lock.back(); await opening; assert.deepEqual(f.invalidated, [f.capture.connectionId]);
  f.loseLease(); const again = f.bridge.opened(); await settle(); f.lock.leave(); await again; assert.equal(f.invalidated.length, 1);
  // Gone while that was waited for: nothing is closed in its name, the next connection sees to it.
  const g = setup(); g.loseLease(); const late = g.bridge.opened(); await settle(); g.goAway(); g.lock.back(); await late; assert.deepEqual(g.invalidated, []);
});
