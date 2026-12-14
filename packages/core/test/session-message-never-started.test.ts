// Task a533cb64: a message whose bound native Turn never started (host down between turn/start and the native record) used to stay
// unknown forever and keep its Session busy, so the recovery gate could not be resumed (the Leader stalled on 11-18).
import assert from "node:assert/strict";
import test from "node:test";
import type { PreTurnProof, RuntimeProvider } from "@evoloop/contracts/runtime";
import { NEVER_STARTED_GRACE_MS, SessionMessageService, neverStartedProof } from "../src/session-messages/index.ts";

const started = "2026-11-17T21:18:49.000Z";
const startedMs = Date.parse(started);
const later = startedMs + NEVER_STARTED_GRACE_MS + 1;
const processing = { state: "unknown" as const, nativeTurnId: "turn-bound", startedAt: started, updatedAt: started };
const ended = (id: string, at: string, status = "completed") => ({ id, status, completedAtUtc: at });
const history = [ended("turn-newest", "2026-11-17T21:01:55.000Z"), ended("turn-older", "2026-11-17T20:02:08.000Z", "failed")];

test("never started: newest native Turn ended before the dispatch began, bound Turn absent, grace passed", () => {
  assert.deepEqual(neverStartedProof(processing, history, later), {
    nativeTurnId: "turn-bound", newestTurnId: "turn-newest", newestCompletedAtUtc: "2026-11-17T21:01:55.000Z", processingStartedAt: started });
  assert.ok(neverStartedProof({ ...processing, state: "running" }, history, later), "a running record is judged the same way");
});

test("never started: each missing proof leaves the message unknown", () => {
  const cases: [string, unknown][] = [
    ["inside the grace", neverStartedProof(processing, history, startedMs + NEVER_STARTED_GRACE_MS - 1)],
    ["newest Turn still running", neverStartedProof(processing, [{ id: "turn-live", status: "inProgress", completedAtUtc: null }, ...history], later)],
    ["newest Turn ended at the dispatch start", neverStartedProof(processing, [ended("turn-same", started), ...history], later)],
    ["newest Turn ended after the dispatch start", neverStartedProof(processing, [ended("turn-after", "2026-11-17T21:19:00.000Z"), ...history], later)],
    ["an older listed Turn ended after the dispatch start", neverStartedProof(processing, [history[0]!, ended("turn-odd", "2026-11-17T21:20:00.000Z")], later)],
    ["terminal Turn without a completion time", neverStartedProof(processing, [{ id: "turn-x", status: "completed", completedAtUtc: null }], later)],
    ["empty history", neverStartedProof(processing, [], later)],
    ["bound Turn is listed", neverStartedProof(processing, [ended("turn-bound", "2026-11-17T21:01:55.000Z")], later)],
    ["no bound Turn while running", neverStartedProof({ ...processing, state: "running", nativeTurnId: null }, history, later)],
    ["no bound Turn while dispatching", neverStartedProof({ ...processing, state: "dispatching", nativeTurnId: null }, history, later)],
    ["no bound Turn, newest Turn ended after the dispatch start", neverStartedProof({ ...processing, nativeTurnId: null }, [ended("turn-after", "2026-11-17T21:19:00.000Z"), ...history], later)],
    ["no bound Turn, empty history", neverStartedProof({ ...processing, nativeTurnId: null }, [], later)],
    ["already settled", neverStartedProof({ ...processing, state: "failed" }, history, later)],
    ["unreadable start time", neverStartedProof({ ...processing, startedAt: "not a time" }, history, later)],
  ];
  for (const [name, proof] of cases) assert.equal(proof, null, name);
});

const serviceWith = (stored: Record<string, unknown>, message: Record<string, unknown>, now: string, provider: RuntimeProvider = "codex") => {
  const settled: string[] = [];
  const tx = { getRuntimeSession: async () => ({ runtimeProvider: provider }), sessionMessages: {
    getSessionMessageProcessing: async () => stored,
    updateSessionMessageProcessing: async (next: object) => Object.assign(stored, next),
    getSessionMessage: async () => message,
    updateSessionMessage: async (next: object) => Object.assign(message, next),
    markSessionMessageSettled: async (_session: string, id: string) => { settled.push(id); },
  } };
  const service = new SessionMessageService({
    uow: { transaction: async (_projectId: string, action: (value: unknown) => Promise<unknown>) => action(tx) },
    clock: { now: () => now }, ids: { next: () => "id" }, grantFor: async () => null,
  } as never);
  return { service, settled };
};

test("the proof uses the provider's completion precision in both the pump and transaction", async () => {
  const dispatch = "2026-12-13T03:52:02.229Z";
  const after = Date.parse(dispatch) + NEVER_STARTED_GRACE_MS;
  const waiting = { ...processing, nativeTurnId: null, startedAt: dispatch, updatedAt: dispatch };
  const sameSecond = "2026-12-13T03:52:02.000Z";
  assert.equal(neverStartedProof(waiting, [ended("turn-original", sameSecond)], after), null);
  assert.ok(neverStartedProof(waiting, [ended("turn-previous", "2026-12-13T03:52:01.000Z")], after));
  const boundary = { ...waiting, startedAt: sameSecond };
  assert.ok(neverStartedProof(boundary, [ended("turn-previous", "2026-12-13T03:52:01.000Z")], after));

  const precise = neverStartedProof(waiting, [ended("turn-earlier", sameSecond)], after, "claude");
  assert.ok(precise);
  const stored = { ...waiting, sessionId: "session-1", version: 3 };
  const msg = { state: "unknown", version: 3 };
  const codex = serviceWith(stored, msg, new Date(after).toISOString());
  await assert.rejects(codex.service.failNeverStarted("project", "message-1", precise), /does not match/);
  assert.equal(msg.state, "unknown");
  assert.deepEqual(codex.settled, []);

  const claude = serviceWith(stored, msg, new Date(after).toISOString(), "claude");
  await claude.service.failNeverStarted("project", "message-1", precise);
  assert.equal(msg.state, "failed");
});

test("a live writer proof and a recently consumed attempt preserve unknown during recheck", async () => {
  const waiting = { ...processing, nativeTurnId: null };
  const stale = neverStartedProof(waiting, history, later)!;
  const states: PreTurnProof["status"][] = ["observed", "approved", "attempting", "consumed"];
  for (const status of states) {
    const writer: PreTurnProof = {
      status, threadId: "ea743eeb-509a-4bee-84b9-3ebbb5c90759", operationId: "d5365a75-3641-4463-b56b-3f4ce3c3d37d",
      requestId: 1, code: -32600, observedAtUtc: started, inputHash: null,
      decisionOperationId: null, reviewerActorId: null, evidenceRef: null,
    };
    const stored = { ...waiting, sessionId: "session-1", version: 4, updatedAt: new Date(later).toISOString(), preTurnProof: writer };
    const msg = { state: "unknown", version: 3 };
    const { service, settled } = serviceWith(stored, msg, new Date(later).toISOString());
    assert.equal(neverStartedProof(stored, history, later), null, status);
    await assert.rejects(service.failNeverStarted("project", "message-1", stale), /does not match/, status);
    assert.deepEqual([stored.state, stored.version, stored.preTurnProof, msg.state, settled], ["unknown", 4, writer, "unknown", []], status);
    if (status === "consumed")
      assert.ok(neverStartedProof(stored, history, later + NEVER_STARTED_GRACE_MS), "an exhausted continuation can settle after a full grace");
  }
});

test("never started: the service fails the message once, with the proof in the reason, and does not resend", async () => {
  const stored = { sessionId: "session-1", nativeTurnId: "turn-bound", state: "unknown", startedAt: started, version: 3, failure: "Bound native Turn is not currently readable" };
  const message = { state: "unknown", version: 3 };
  const { service, settled } = serviceWith(stored, message, new Date(later).toISOString());
  const proof = neverStartedProof(processing, history, later)!;
  await service.failNeverStarted("project", "message-1", proof);
  assert.equal(stored.state, "failed"); assert.equal(stored.version, 4);
  assert.match(String(stored.failure), /never appeared in native history.*turn-newest.*Treated as never started; not resent/);
  assert.equal((stored as Record<string, unknown>).failureCategory, "never_started", "readers that count work can tell it did none");
  assert.equal(stored.nativeTurnId, "turn-bound", "the bound Turn id stays for the record");
  assert.equal(message.state, "failed"); assert.equal(message.version, 4);
  assert.deepEqual(settled, ["message-1"]);
  await service.failNeverStarted("project", "message-1", proof);
  assert.equal(stored.version, 4, "an already failed processing is left alone");
});

test("never started: the service rejects a proof that does not match the stored processing", async () => {
  const good = neverStartedProof(processing, history, later)!;
  const bad: [string, Record<string, unknown>, typeof good, string][] = [
    ["another bound Turn", { nativeTurnId: "turn-other" }, good, new Date(later).toISOString()],
    ["another start time", { startedAt: "2026-11-17T21:30:00.000Z" }, good, new Date(later + 3_600_000).toISOString()],
    ["proof newest ended after start", {}, { ...good, newestCompletedAtUtc: "2026-11-17T21:19:00.000Z" }, new Date(later).toISOString()],
    ["inside the grace by the service clock", {}, good, new Date(startedMs + 60_000).toISOString()],
    ["still dispatching", { state: "dispatching" }, good, new Date(later).toISOString()],
  ];
  for (const [name, change, proof, now] of bad) {
    const stored = { sessionId: "session-1", nativeTurnId: "turn-bound", state: "unknown", startedAt: started, version: 3, ...change };
    const message = { state: "unknown", version: 3 };
    const { service } = serviceWith(stored, message, now);
    await assert.rejects(service.failNeverStarted("project", "message-1", proof), /PROCESSING_STATE|does not match/, name);
    assert.equal(message.state, "unknown", name);
  }
});

// 12-13: the start acknowledgement was lost before any Turn was bound; the Leader's recovery gate stayed shut behind it.
test("never started without a bound Turn: an unknown start after which no native Turn began fails once, and only that way", async () => {
  const unbound = { ...processing, nativeTurnId: null };
  const proof = neverStartedProof(unbound, history, later)!;
  assert.deepEqual(proof, { nativeTurnId: null, newestTurnId: "turn-newest", newestCompletedAtUtc: "2026-11-17T21:01:55.000Z", processingStartedAt: started });
  const stored = { sessionId: "session-1", nativeTurnId: null, state: "unknown", startedAt: started, version: 2,
    failure: "Native start acknowledgement unavailable; reconcile original marker before any retry" };
  const message = { state: "unknown", version: 3 };
  const { service, settled } = serviceWith(stored, message, new Date(later).toISOString());
  await service.failNeverStarted("project", "message-1", proof);
  assert.equal(stored.state, "failed"); assert.equal(stored.version, 3);
  assert.match(String(stored.failure), /start acknowledgement was lost and no Turn was bound.*turn-newest.*Treated as never started; not resent/);
  assert.equal(message.state, "failed"); assert.deepEqual(settled, ["message-1"]);

  const bad: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["an unbound proof against a bound processing", { nativeTurnId: "turn-bound" }, proof],
    ["a bound proof against an unbound processing", {}, { ...proof, nativeTurnId: "turn-bound" }],
    ["an unbound proof against a running processing", { state: "running" }, proof],
    ["an unbound proof against a dispatching processing", { state: "dispatching" }, proof],
  ];
  for (const [name, change, wrong] of bad) {
    const row = { sessionId: "session-1", nativeTurnId: null, state: "unknown", startedAt: started, version: 2, ...change };
    const msg = { state: "unknown", version: 3 };
    const { service: other } = serviceWith(row, msg, new Date(later).toISOString());
    await assert.rejects(other.failNeverStarted("project", "message-1", wrong as never), /PROCESSING_STATE|does not match/, name);
    assert.equal(msg.state, "unknown", name);
  }
});
