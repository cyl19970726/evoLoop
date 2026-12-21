import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Principal, RuntimeSessionRecord } from "@evoloop/contracts";
import type { NativeInputCapture, NativeInputEvent, NativeInputRecord } from "@evoloop/contracts/native-input";
import type { RuntimePort } from "@evoloop/contracts/runtime";
import type { NativeInputService } from "@evoloop/core/native-input";
import { NativeInputBridge } from "../src/runtime/native-input.js";

const now = "2026-10-27T06:00:00.000Z";
function setup(options: { mayAsk?: (session: RuntimeSessionRecord) => boolean; answerWithinMs?: number; clock?: () => string } = {}) {
  const projectId = randomUUID(), sessionId = randomUUID(), connectionId = randomUUID();
  const principal: Principal = { actorId: "human", identityKind: "human", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const session = { projectId, id: sessionId, state: "ready", nativeThreadId: "thread" } as RuntimeSessionRecord;
  const capture: NativeInputCapture = { projectId, sessionId, id: randomUUID(), connectionId, nativeRequestId: "rpc-1",
    threadId: "thread", turnId: "turn", itemId: "item", method: "item/tool/requestUserInput",
    questions: [{ id: "q", header: "选择", question: "使用哪一个？", isOther: false,
      options: [{ label: "A", description: "第一项" }, { label: "B", description: "第二项" }] }],
    isBlocking: true, supported: true, unavailableReason: null, observedAt: now };
  let record: NativeInputRecord | null = null, live = true, authority = true, writable = true, sends = 0, failSend = false;
  const instead: Array<Record<string, string[]>> = [];
  let beforeCapture: (() => void) | null = null;
  let listener: ((event: NativeInputEvent) => void | Promise<void>) | null = null;
  const service = {
    async capture(value: NativeInputCapture) {
      beforeCapture?.();
      record = { ...value, version: 1, state: "pending", source: { kind: "run", runId: randomUUID(), operationId: randomUUID(),
        actorId: "worker", taskId: randomUUID(), taskRevisionId: randomUUID() }, response: null, reason: null, createdAt: now, updatedAt: now };
      return record;
    },
    async closed(_project: string, id: string, connection: string, reason: string, _at?: string, onlyPending = false) {
      if (onlyPending && record?.state !== "pending") return null;
      if (record?.id === id && record.connectionId === connection && !["resolved", "unavailable"].includes(record.state))
        record = { ...record, state: reason === "native_resolved" ? "resolved" : "unavailable", reason, version: record.version + 1 };
      return record;
    },
    async get() { return record; }, async list() { return record ? [record] : []; },
    async pendingQuestions() { return record?.state === "pending" && record.supported ? [record] : []; },
    async refreshSources() {}, async invalidateConnections(_project: string, connection: string) {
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
    nativeInputConnectionId: () => connectionId,
    onNativeInput(value: typeof listener) { listener = value; return () => { listener = null; }; },
    hasPendingInput: (id: string, connection: string) => live && id === capture.id && connection === connectionId,
    async respondToInput(id: string, connection: string, answers: Record<string, string[]>) {
      // Answered for nobody (the Role may not ask, or the owner took too long): no saved response, the words say so.
      // Closed before the words go out, so nobody can save an answer that would be lost.
      if (!record?.response) { assert.equal(record?.state, "unavailable"); instead.push(answers); live = false; return; }
      assert.equal(record?.response?.outcome, "attempted", "intent must be durable before the wire attempt");
      assert.equal(id, capture.id); assert.equal(connection, connectionId); assert.deepEqual(answers, { q: ["B"] });
      sends++; live = false;
      if (failSend) throw Error("unknown pipe write");
    },
  } as unknown as RuntimePort;
  const bridge = new NativeInputBridge({ service: service as unknown as NativeInputService,
    canWrite: () => writable, projects: async () => [projectId], principal: async () => principal,
    session: async () => session, executionAuthorized: async () => authority, now: options.clock ?? (() => now),
    ...(options.mayAsk ? { mayAsk: options.mayAsk } : {}), ...(options.answerWithinMs ? { answerWithinMs: options.answerWithinMs } : {}) });
  bridge.attach(runtime);
  return { bridge, projectId, principal, session, capture, runtime, service,
    emit: async (event: NativeInputEvent) => { await listener?.(event); },
    get record() { return record; }, get sends() { return sends; }, get instead() { return instead; },
    saveResponse() {
      assert.ok(record); record = { ...record, state: "response_saved", response: { operationId: randomUUID(), actorId: principal.actorId,
        answers: { q: ["B"] }, savedAt: now, attemptedAt: null, submittedAt: null, outcome: "pending" } };
    },
    stopLive() { live = false; }, revoke() { authority = false; }, loseLease() { writable = false; },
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

test("a question from a Role that may not ask is answered at once, saying nobody will, and never reaches the owner's list", async () => {
  const f = setup({ mayAsk: session => session.roleId === "development" });
  await f.emit({ type: "requested", request: f.capture });
  assert.equal(f.instead.length, 1);
  assert.match(f.instead[0]!.q![0]!, /不能停下来问使用者，没有人会回答。请按你的判断继续/);
  assert.equal(f.record?.state, "unavailable"); assert.equal(f.record?.reason, "role_not_allowed");
  assert.deepEqual(await f.bridge.sessionQuestions(f.principal, f.projectId), []);
  const allowed = setup({ mayAsk: () => true });
  await allowed.emit({ type: "requested", request: allowed.capture });
  assert.equal(allowed.instead.length, 0); assert.equal(allowed.record?.state, "pending");
  assert.equal((await allowed.bridge.sessionQuestions(allowed.principal, allowed.projectId)).length, 1);
});

test("a question nobody answers in time is answered 'not answered, go on', so the Turn, its queue and a restart are not held", async () => {
  let clock = now;
  const f = setup({ mayAsk: () => true, answerWithinMs: 6 * 3600_000, clock: () => clock });
  await f.emit({ type: "requested", request: f.capture });
  clock = "2026-10-27T11:59:00.000Z";
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.instead.length, 0, "still within the time");
  assert.equal(f.record?.state, "pending");
  clock = "2026-10-27T12:00:00.000Z";
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.instead.length, 1);
  assert.match(f.instead[0]!.q![0]!, /使用者 6 小时内没有回答这个问题。请按你的判断继续，并在交付或回复里写明/);
  assert.equal(f.record?.state, "unavailable"); assert.equal(f.record?.reason, "answer_timeout");
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.instead.length, 1, "answered once");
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
