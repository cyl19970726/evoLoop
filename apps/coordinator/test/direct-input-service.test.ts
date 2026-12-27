import { recoveryHold } from "@evoloop/contracts/session-messages";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { DirectInputCommand, DirectInputRecord } from "@evoloop/contracts/direct-input";
import type { RuntimeBinding, RuntimeCapabilities } from "@evoloop/contracts/runtime";
import { DomainError } from "@evoloop/contracts/ports";
import { RuntimeLocalBusyError, RuntimeServerError, RuntimeUnknownError } from "@evoloop/adapter-codex-app-server";
import { DirectInputService } from "../src/direct-input/service.js";
import { SessionSteerLock } from "../src/runtime/session-steer-lock.js";

const projectId = randomUUID(), sessionId = randomUUID(), turnId = randomUUID();
const principal = { actorId: "sender", projectIds: [projectId], permissions: ["task", "document", "session"] as ('task'|'document'|'session'|'management')[] };
const binding: RuntimeBinding = { projectId, sessionId, roleId: "role", nativeThreadId: "thread",
  nativeSessionId: "thread", cwd: "/tmp/direct-input-service", authorizationScope: "test",
  owner: "evoloop-codex-app-server" };
const grant = { projectId, sessionId, senderActorId: principal.actorId, receiverRoleId: "role",
  receiverActorId: "receiver", cwd: binding.cwd, enabled: true, canStart: true, canSteer: true };
const capabilities = (midTurnInput: boolean, idleTurnStart: boolean): RuntimeCapabilities => ({
  provider: "codex", process: "shared",
  delivery: { midTurnInput, idleTurnStart, callerAssignedTurnKey: false, callerAssignedSessionId: false },
  errors: { notSent: true, rejected: true }, compaction: { autoCompacts: true, mode: "unavailable" },
  history: { workTrace: true, workspace: false }, naming: true, archive: "native", nativeInput: false,
  executionProfileActivation: true, modelList: true, usage: "unavailable", cost: false,
});
const command = (): DirectInputCommand => ({
  inputId: randomUUID(), operationId: randomUUID(), content: "continue this Turn", expectedTurnId: null,
});
const record = (value: DirectInputCommand, mode: "start" | "steer"): DirectInputRecord => ({
  projectId, sessionId, inputId: value.inputId, operationId: value.operationId, actorId: principal.actorId,
  content: value.content, mode, source: { kind: "message", id: value.inputId, processingId: randomUUID() },
  expectedTurnId: mode === "steer" ? turnId : null, actualTurnId: null, nativeItemId: null,
  state: "attempted", reason: null, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

test("capability answers from the exact Session runtime for steer and idle start", async () => {
  let turns = 0;
  const runtime = {
    isReady: () => true, capabilitiesFor: () => capabilities(false, false),
    registerBinding: async () => {}, listTurns: async () => { turns++; return { data: [], nextCursor: null }; },
  } as never;
  const store = {
    inspect: async () => ({ state: "running", turnId, used: 0 }),
  } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  const result = await service.capability(principal, projectId, sessionId);
  assert.deepEqual({ available: result.available, mode: result.mode, reasonCode: result.reasonCode },
    { available: false, mode: null, reasonCode: "NATIVE_STEER_UNAVAILABLE" });
  assert.equal(turns, 0, "an unavailable runtime is refused before native history is read");
});

test("one Session steer lock makes a competing submit retryable and preserves its draft for retry", async () => {
  const lock = new SessionSteerLock(), first = command(), second = command();
  const accepted: string[] = [];
  let reserve = 0;
  const store = {
    get: async () => null, hasPrimary: async () => false,
    reserve: async (_project: string, _session: string, _actor: string, value: DirectInputCommand) => {
      reserve++;
      return { record: record(value, "start"), created: true };
    },
    accept: async (_project: string, id: string) => {
      accepted.push(id); return { ...record(first, "start"), inputId: id, state: "accepted" as const };
    },
  } as never;
  let releaseNative!: () => void;
  const nativeGate = new Promise<void>(resolve => { releaseNative = resolve; });
  let enteredNative!: () => void;
  const nativeStarted = new Promise<void>(resolve => { enteredNative = resolve; });
  const runtime = {
    isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {},
    qualifyConversationThread: async () => ({ available: true, reason: "ready", fingerprint: "a".repeat(64) }),
    startConversationTurn: async (_binding: RuntimeBinding, _input: string, id: string) => {
      enteredNative(); await nativeGate; return { id: `turn-${id}`, status: "inProgress", completedAtUtc: null };
    },
    listTurns: async () => ({ data: [], nextCursor: null }),
  } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true, lock,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  const owner = service.submit(principal, projectId, sessionId, first);
  await nativeStarted;
  await assert.rejects(() => service.submit(principal, projectId, sessionId, second),
    error => error instanceof DomainError && error.code === "SESSION_INPUT_BUSY");
  assert.equal(reserve, 1, "a busy lock does not reserve the competing input");
  releaseNative();
  assert.equal((await owner).state, "accepted");
  const retried = await service.submit(principal, projectId, sessionId, second);
  assert.equal(retried.state, "accepted");
  assert.deepEqual(accepted, [first.inputId, second.inputId]);
});

test("a non-steerable Turn rejects direct input and atomically queues its content", async () => {
  const value = { ...command(), expectedTurnId: turnId };
  const queued: string[] = [];
  const store = {
    get: async () => null, hasPrimary: async () => true,
    reserve: async () => ({ record: record(value, "steer"), created: true }),
    rejectSteerAndQueue: async (_project: string, id: string) => {
      queued.push(id); return { ...record(value, "steer"), state: "rejected" as const,
        reason: "Native Turn kind cannot accept input; saved as a queued ordinary message" };
    },
  } as never;
  const runtime = {
    isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {},
    listTurns: async () => ({ data: [{ id: turnId, status: "inProgress", completedAtUtc: null }], nextCursor: null }),
    steerTurn: async () => { throw new RuntimeServerError("turn/steer", 7, -32602,
      "cannot steer a review turn", undefined,
      { codexErrorInfo: { activeTurnNotSteerable: { turnKind: "review" } } }); },
  } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  const receipt = await service.submit(principal, projectId, sessionId, value);
  assert.equal(receipt.state, "rejected");
  assert.deepEqual(queued, [value.inputId]);
});

test("a review ancestor Turn stays steerable enough to receive the native refusal and queue its content", async () => {
  const value = { ...command(), expectedTurnId: turnId };
  const queued: string[] = [];
  const store = {
    get: async () => null, hasPrimary: async () => true,
    reserve: async () => ({ record: record(value, "steer"), created: true }),
    rejectSteerAndQueue: async (_project: string, id: string) => {
      queued.push(id); return { ...record(value, "steer"), state: "rejected" as const };
    },
  } as never;
  const runtime = {
    isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {},
    listTurns: async () => ({ data: [
      { id: "review-child", status: "inProgress", completedAtUtc: null },
      { id: turnId, status: "completed", completedAtUtc: new Date().toISOString() },
    ], nextCursor: null }),
    steerTurn: async () => { throw new RuntimeServerError("turn/steer", 7, -32600,
      "cannot steer a review turn", undefined,
      { codexErrorInfo: { activeTurnNotSteerable: { turnKind: "review" } } }); },
  } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  const receipt = await service.submit(principal, projectId, sessionId, value);
  assert.equal(receipt.state, "rejected");
  assert.deepEqual(queued, [value.inputId]);
});

test("a locally refused in-flight steer is retryable with the same input and has no native replay", async () => {
  const value = { ...command(), expectedTurnId: turnId };
  let saved = record(value, "steer");
  let reserved = false;
  const writes: string[] = [];
  const store = {
    get: async () => reserved ? saved : null,
    hasPrimary: async () => true,
    reserve: async () => { const created = !reserved; reserved = true; return { record: saved, created }; },
    accept: async (_project: string, id: string, turn: string) => {
      saved = { ...saved, inputId: id, state: "accepted" as const, actualTurnId: turn };
      return saved;
    },
    rejectSteerAndQueue: async () => { throw new Error("must not queue a local busy"); },
    reject: async () => { throw new Error("must not reject a local busy"); },
    unknown: async () => { throw new Error("must not mark a local busy unknown"); },
  } as never;
  const runtime = {
    isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {},
    listTurns: async () => ({ data: [{ id: turnId, status: "inProgress", completedAtUtc: null }], nextCursor: null }),
    steerTurn: async (_binding: RuntimeBinding, _turn: string, _content: string, id: string) => {
      writes.push(id);
      if (writes.length === 1) throw new RuntimeLocalBusyError("turn/steer", "another send owns this Thread");
      return { turnId, itemId: "item-1" };
    },
  } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  await assert.rejects(() => service.submit(principal, projectId, sessionId, value),
    error => error instanceof DomainError && error.code === "SESSION_INPUT_BUSY");
  assert.equal(saved.state, "attempted", "the durable intent survives the local refusal");
  const retried = await service.submit(principal, projectId, sessionId, value);
  assert.equal(retried.state, "accepted");
  assert.deepEqual(writes, [value.inputId, value.inputId], "both attempts carry the original input ID");
});

test("an accepted steer whose Turn later fails stays unread without a native Item", async () => {
  const value = { ...command(), expectedTurnId: turnId };
  const accepted: DirectInputRecord = { ...record(value, "steer"), state: "accepted",
    actualTurnId: turnId, nativeItemId: null, version: 2 };
  let acceptedWrites = 0;
  const store = {
    get: async () => accepted,
    accept: async () => { acceptedWrites++; return accepted; },
  } as never;
  const runtime = {
    isReady: () => true, registerBinding: async () => {},
    listTurns: async () => ({ data: [{ id: turnId, status: "failed", completedAtUtc: new Date().toISOString() }],
      nextCursor: null }),
    listItems: async () => ({ data: [], nextCursor: null }),
  } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  const receipt = await service.reconcile({ ...principal, permissions: ["task", "document", "session"] },
    projectId, value.inputId);
  assert.equal(receipt.state, "accepted", "the native acknowledgement is still a delivery fact");
  assert.equal(receipt.nativeItemId, null, "no matching Item means the input is unread, not consumed");
  assert.equal(acceptedWrites, 0);
});

test("capability: a held provider offers no idle start, with the reason named", async () => {
  const runtime = { isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {}, qualifyConversationThread: async () => ({ available: true, reason: "ok", fingerprint: "a".repeat(64) }) } as never;
  const store = { inspect: async () => ({ state: "idle", turnId: null, used: 0 }), providerHeld: async () => true } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true, admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  const result = await service.capability(principal, projectId, sessionId);
  assert.equal(result.available, false); assert.equal(result.reasonCode, "PROVIDER_HELD"); assert.match(result.detail!, /paused/);
  // The Session's own gate is open; the model service is paused all the same, and it says for what.
  assert.equal("pausedFor" in result, false); assert.equal("canRelease" in result, false);
  for (const pausedFor of ["quota", "login"] as const) {
    const named = await new DirectInputService({ store: { inspect: async () => ({ state: "idle", turnId: null, used: 0, stop: null, pausedFor }), providerHeld: async () => true } as never,
      runtime: () => runtime, canWrite: () => true, admission: async () => ({ grant, binding }), bindingFor: async () => binding }).capability(principal, projectId, sessionId);
    assert.deepEqual([named.reasonCode, named.pausedFor], ["PROVIDER_HELD", pausedFor]);
  }
  const running = new DirectInputService({ store: { inspect: async () => ({ state: "running", turnId, used: 0 }), providerHeld: async () => true } as never,
    runtime: () => ({ ...(runtime as object), listTurns: async () => ({ data: [{ id: turnId, status: "inProgress" }], nextCursor: null }) }) as never,
    canWrite: () => true, admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  assert.equal((await running.capability(principal, projectId, sessionId)).mode, "steer", "a running Turn can still be added to");
});

// ---- Task e31f9511: "this kind of Session cannot take an addition" is not "no authorization" ----------------------------------
const reasonFor = async (options: { midTurnInput: boolean; admission: "granted" | "missing"; canSteer?: boolean; state?: "running" | "idle" }) => {
  const runtime = { isReady: () => true, capabilitiesFor: () => capabilities(options.midTurnInput, true), registerBinding: async () => {},
    qualifyConversationThread: async () => ({ available: true, reason: "ok", fingerprint: "f".repeat(64) }),
    listTurns: async () => ({ data: [{ id: turnId, status: "inProgress" }], nextCursor: null }) } as never;
  const store = { inspect: async () => ({ state: options.state ?? "running", turnId: options.state === "idle" ? null : turnId, used: 0 }), providerHeld: async () => false } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true, bindingFor: async () => binding,
    admission: async () => { if (options.admission === "missing") throw new DomainError("DIRECT_GRANT_MISSING", "no grant"); return { grant: { ...grant, canSteer: options.canSteer ?? true }, binding }; } });
  const result = await service.capability(principal, projectId, sessionId);
  return result.reasonCode;
};

test("capability: a running Session whose runtime has no mid-turn input says so, with or without a grant; authorization is named only when it is what is missing", async () => {
  // Claude-like runtime (no mid-turn input): the runtime's limit wins over every grant state.
  assert.equal(await reasonFor({ midTurnInput: false, admission: "missing" }), "NATIVE_STEER_UNAVAILABLE", "no grant, but adding one would not help");
  assert.equal(await reasonFor({ midTurnInput: false, admission: "granted", canSteer: false }), "NATIVE_STEER_UNAVAILABLE", "a grant without steer does not change the runtime's limit");
  assert.equal(await reasonFor({ midTurnInput: false, admission: "granted", canSteer: true }), "NATIVE_STEER_UNAVAILABLE");
  // A runtime that can take an addition: now the authorization is what is said.
  assert.equal(await reasonFor({ midTurnInput: true, admission: "missing" }), "DIRECT_GRANT_MISSING");
  assert.equal(await reasonFor({ midTurnInput: true, admission: "granted", canSteer: false }), "DIRECT_STEER_DISABLED");
  assert.equal(await reasonFor({ midTurnInput: true, admission: "granted", canSteer: true }), "READY_TO_STEER");
  // Idle: nothing to add to, so a missing grant is still a missing grant.
  assert.equal(await reasonFor({ midTurnInput: false, admission: "missing", state: "idle" }), "DIRECT_GRANT_MISSING");
});

test("capability: nothing is steered into a Turn that is being stopped", async () => {
  const turnId = randomUUID();
  const service = new DirectInputService({ store: { inspect: async () => ({ state: "running", turnId, used: 0, stopping: true }), providerHeld: async () => false } as never,
    runtime: () => ({ isReady: () => true, capabilities: () => ({ delivery: { midTurnInput: true, idleTurnStart: true } }) }) as never,
    canWrite: () => true, admission: async () => ({ grant: { canSteer: true, canStart: true }, binding: {} }) as never, bindingFor: async () => null } as never);
  const principal = { actorId: "owner", projectIds: ["p"], permissions: ["session"] } as never;
  const answer = await service.capability(principal, "p", randomUUID());
  assert.deepEqual([answer.available, answer.reasonCode], [false, "TURN_STOPPING"]);
});

test("a steer whose Turn changed is queued by the store and nothing is sent to the runtime", async () => {
  const value = { ...command(), expectedTurnId: "turn-seen" };
  let steers = 0, starts = 0;
  const runtime = {
    isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {},
    steerTurn: async () => { steers++; return { turnId: "x", itemId: null }; },
    startConversationTurn: async () => { starts++; throw new Error("never"); },
  } as never;
  const queued = { ...record(value, "steer"), expectedTurnId: "turn-seen", state: "rejected" as const,
    reason: "TURN_CHANGED: the Turn changed before the input was added; saved as a queued ordinary message", queuedMessageId: value.inputId };
  const store = { get: async () => null, hasPrimary: async () => true, reserve: async () => ({ record: queued, created: true }) } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  const receipt = await service.submit(principal, projectId, sessionId, value);
  assert.equal(receipt.state, "rejected"); assert.equal(receipt.queuedMessageId, value.inputId);
  assert.match(receipt.reason!, /^TURN_CHANGED/);
  assert.deepEqual({ steers, starts }, { steers: 0, starts: 0 }, "the changed Turn is not steered and no other Turn is started");
  assert.equal("content" in receipt, false);
});

test("a missing grant is refused with the missing item named, in the capability and the submission", async () => {
  const refuse = async () => { throw new DomainError("DIRECT_GRANT_MISSING", "Direct input refused; missing: direct input grant (steer or start) for this sender and Session"); };
  const runtime = { isReady: () => true } as never;
  const service = new DirectInputService({ store: { get: async () => null } as never, runtime: () => runtime, canWrite: () => true,
    admission: refuse, bindingFor: async () => binding });
  const capability = await service.capability(principal, projectId, sessionId);
  assert.equal(capability.available, false); assert.equal(capability.reasonCode, "DIRECT_GRANT_MISSING");
  assert.match(capability.detail!, /missing: direct input grant/);
  await assert.rejects(service.submit(principal, projectId, sessionId, command()), { code: "DIRECT_GRANT_MISSING", message: /missing: direct input grant/ });
});

// ---- Task e0bcde26 (follow-up to #350) ---------------------------------------------------------------------------------------
const steerFixture = (thrown: unknown) => {
  const value = { ...command(), expectedTurnId: turnId };
  const calls: string[] = [];
  const stored = { ...record(value, "steer") };
  const store = {
    get: async () => null, hasPrimary: async () => true,
    reserve: async () => ({ record: stored, created: true }),
    reject: async () => { calls.push("reject"); return { ...stored, state: "rejected" as const, reason: "Native request was explicitly rejected" }; },
    rejectSteerAndQueue: async () => { calls.push("queue"); return { ...stored, state: "rejected" as const, queuedMessageId: value.inputId }; },
    unknown: async () => { calls.push("unknown"); return { ...stored, state: "unknown" as const }; },
  } as never;
  const runtime = { isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {},
    steerTurn: async () => { throw thrown; } } as never;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true, admission: async () => ({ grant, binding }), bindingFor: async () => binding });
  return { service, value, calls };
};

test("item 1: the native runtime refusing a steer because the Turn just ended (-32600, no steer classification) saves it as one queued message, not a red error", async () => {
  // The window: the Turn has ended natively while the database still says running; the runtime answers -32600 and no steerRejection.
  const ended = new RuntimeServerError("turn/steer", 9, -32600, "no active turn to steer");
  assert.equal(ended.steerRejection, null);
  const { service, value, calls } = steerFixture(ended);
  const receipt = await service.submit(principal, projectId, sessionId, value);
  assert.deepEqual(calls, ["queue"], "queued once, not rejected");
  assert.equal(receipt.state, "rejected"); assert.equal(receipt.queuedMessageId, value.inputId);
  // A different expected Turn answered the same way is the same window.
  const mismatch = steerFixture(new RuntimeServerError("turn/steer", 10, -32600, "expected turn id does not match the active turn"));
  await mismatch.service.submit(principal, projectId, sessionId, mismatch.value);
  assert.deepEqual(mismatch.calls, ["queue"]);
});

test("item 1: only a provable refusal of the steer is queued; an unclear outcome stays unknown (never a second message)", async () => {
  const lost = steerFixture(new RuntimeUnknownError("turn/steer", 11, "no reply"));
  await lost.service.submit(principal, projectId, sessionId, lost.value);
  assert.deepEqual(lost.calls, ["unknown"], "a lost reply may have reached the Turn: not queued");
});

// ---- Task c0dba0fa (rework of #383): only an error that proves the steer was not applied is queued ------------------------------
test("a steer error is queued only when it proves nothing was applied: -32600 is; -32603 and server-defined errors are unknown and need a reconcile", async () => {
  const outcome = async (code: number, message = "native error") => {
    const fixture = steerFixture(new RuntimeServerError("turn/steer", 21, code, message));
    await fixture.service.submit(principal, projectId, sessionId, fixture.value);
    return fixture.calls;
  };
  assert.deepEqual(await outcome(-32600, "no active turn to steer"), ["queue"], "invalid request: no active Turn, nothing was applied");
  assert.deepEqual(await outcome(-32603, "internal error"), ["unknown"], "an internal error may have applied the steer: not queued, reconcile first");
  assert.deepEqual(await outcome(-32000, "server error"), ["unknown"], "a server-defined error proves nothing");
  assert.deepEqual(await outcome(-32099, "server error"), ["unknown"]);
  // Method not found and invalid params are refused before anything runs: a plain refusal as before (not queued, not unknown).
  assert.deepEqual(await outcome(-32601, "method not found"), ["reject"]);
  assert.deepEqual(await outcome(-32602, "invalid params"), ["reject"]);
  // The structured "this Turn kind cannot take input" refusal is evidence too and still queues.
  const structured = steerFixture(new RuntimeServerError("turn/steer", 22, -32602, "cannot steer a review turn", undefined, { codexErrorInfo: { activeTurnNotSteerable: { turnKind: "review" } } }));
  await structured.service.submit(principal, projectId, sessionId, structured.value);
  assert.deepEqual(structured.calls, ["queue"]);
});

test("attachments: images reach the runtime as image input, a runtime without it refuses before anything is reserved", async () => {
  const first = { ...command(), attachmentIds: [randomUUID()] };
  const seen: Array<{ input: string; extra: unknown }> = [];
  const consumed: string[][] = [];
  let reserved = 0;
  const store = {
    get: async () => null, hasPrimary: async () => false,
    // What it carries is saved with it, in the store's own transaction.
    reserve: async (_p: string, _s: string, _a: string, value: DirectInputCommand) => { reserved++; calls.push("reserve");
      recorded.set(value.inputId, [...value.attachmentIds ?? []].sort()); return { record: record(value, "start"), created: true }; },
    accept: async (_p: string, id: string) => ({ ...record(first, "start"), inputId: id, state: "accepted" as const }),
  } as never;
  const withImages = (imageInput: boolean) => {
    const caps = capabilities(true, true);
    return { ...caps, delivery: { ...caps.delivery, imageInput } };
  };
  const runtimeFor = (imageInput: boolean) => ({
    isReady: () => true, capabilitiesFor: () => withImages(imageInput), registerBinding: async () => {},
    qualifyConversationThread: async () => ({ available: true, reason: "ready", fingerprint: "a".repeat(64) }),
    startConversationTurn: async (_b: RuntimeBinding, input: string, _id: string, extra: unknown) => {
      seen.push({ input, extra }); return { id: "turn-1", status: "inProgress", completedAtUtc: null };
    },
    listTurns: async () => ({ data: [], nextCursor: null }),
  }) as never;
  const calls: string[] = [];
  const recorded = new Map<string, string[]>();
  const attachments = {
    check: async (_p: string, _s: string, ids: string[] | undefined, supportsImages: boolean, label: string) => {
      calls.push("check");
      if (!supportsImages) throw new DomainError("IMAGE_INPUT_UNSUPPORTED", `runtime ${label} has no image input`);
      return { ids: ids ?? [] };
    },
    place: async (_p: string, _s: string, ids: string[]) => { calls.push("place"); return { imagePaths: ["/media/a.png"], note: "\n\n[附件 n.txt 已放在 /work/n.txt]", ids }; },
    idsOf: async (_p: string, inputId: string) => recorded.get(inputId) ?? [],
    consumed: async (_p: string, ids: string[]) => { consumed.push(ids); },
  };
  const make = (imageInput: boolean, withAttachments = true) => new DirectInputService({ store, runtime: () => runtimeFor(imageInput), canWrite: () => true,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding, ...(withAttachments ? { attachments } : {}) });
  await assert.rejects(make(false).submit(principal, projectId, sessionId, first), (e: unknown) => e instanceof DomainError && e.code === "IMAGE_INPUT_UNSUPPORTED");
  assert.equal(reserved, 0, "nothing was reserved for a refused input");
  await assert.rejects(make(true, false).submit(principal, projectId, sessionId, first), (e: unknown) => e instanceof DomainError && e.code === "ATTACHMENTS_UNAVAILABLE");
  await make(true).submit(principal, projectId, sessionId, first);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.extra, { images: ["/media/a.png"] });
  assert.ok(seen[0]!.input.endsWith("[附件 n.txt 已放在 /work/n.txt]"));
  assert.deepEqual(consumed, [first.attachmentIds]);
  // Nothing is copied before the input is reserved and authorized: check first, then reserve, then place.
  assert.deepEqual(calls.slice(-3), ["check", "reserve", "place"]);
  // Naming other attachments under the same input id is a conflict, not a silent difference.
  const stored = record(first, "start");
  const again = new DirectInputService({ store: { get: async () => ({ ...stored, state: "accepted" as const }) } as never, runtime: () => runtimeFor(true), canWrite: () => true,
    admission: async () => ({ grant, binding }), bindingFor: async () => binding, attachments });
  recorded.set(first.inputId, [...first.attachmentIds].sort());
  await again.submit(principal, projectId, sessionId, first);
  await assert.rejects(again.submit(principal, projectId, sessionId, { ...first, attachmentIds: [randomUUID()] }),
    (e: unknown) => e instanceof DomainError && e.code === "INPUT_ID_CONFLICT");
  await assert.rejects(again.submit(principal, projectId, sessionId, { ...first, attachmentIds: undefined }),
    (e: unknown) => e instanceof DomainError && e.code === "INPUT_ID_CONFLICT");
});

test("a steer that the runtime refuses is queued under its own ID when it carries attachments too: the queue sends both together", async () => {
  const value = { ...command(), expectedTurnId: turnId, attachmentIds: [randomUUID()] };
  const calls: string[] = [];
  const stored = { ...record(value, "steer") };
  const store = {
    get: async () => null, hasPrimary: async () => true,
    reserve: async () => ({ record: stored, created: true }),
    reject: async (_p: string, _i: string, why: string) => { calls.push("reject"); return { ...stored, state: "rejected" as const, reason: why }; },
    rejectSteerAndQueue: async () => { calls.push("queue"); return { ...stored, state: "rejected" as const, queuedMessageId: value.inputId }; },
    unknown: async () => { calls.push("unknown"); return { ...stored, state: "unknown" as const }; },
  } as never;
  const attachments = { check: async (_p: string, _s: string, ids: string[] | undefined) => ({ ids: ids ?? [] }),
    place: async (_p: string, _s: string, ids: string[]) => ({ imagePaths: [], note: "", ids }), idsOf: async () => [], consumed: async () => {} };
  for (const thrown of [new RuntimeServerError("turn/steer", 9, -32600, "no active turn to steer"),
    new RuntimeServerError("turn/steer", 22, -32602, "cannot steer a review turn", undefined, { codexErrorInfo: { activeTurnNotSteerable: { turnKind: "review" } } })]) {
    calls.length = 0;
    const runtime = { isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {}, steerTurn: async () => { throw thrown; } } as never;
    const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true, admission: async () => ({ grant, binding }), bindingFor: async () => binding, attachments });
    const receipt = await service.submit(principal, projectId, sessionId, value);
    assert.deepEqual(calls, ["queue"]);
    assert.deepEqual([receipt.state, receipt.queuedMessageId], ["rejected", value.inputId]);
  }
});

test("when authorization changed or the input was a repeat, no attachment is copied", async () => {
  const value = { ...command(), attachmentIds: [randomUUID()] };
  const placed: string[] = [];
  const stored = { ...record(value, "start") };
  const store = { get: async () => null, hasPrimary: async () => false,
    reserve: async () => ({ record: stored, created: true }), reject: async () => ({ ...stored, state: "rejected" as const }) } as never;
  const attachments = { check: async (_p: string, _s: string, ids: string[] | undefined) => ({ ids: ids ?? [] }),
    place: async () => { placed.push("place"); return { imagePaths: [], note: "", ids: [] }; }, idsOf: async () => [], consumed: async () => {} };
  const runtime = { isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {},
    qualifyConversationThread: async () => ({ available: true, reason: "ready", fingerprint: "a".repeat(64) }) } as never;
  let calls = 0;
  const service = new DirectInputService({ store, runtime: () => runtime, canWrite: () => true,
    admission: async () => { calls++; return { grant: calls === 1 ? grant : { ...grant, canStart: false, canSteer: false }, binding }; }, bindingFor: async () => binding, attachments });
  const receipt = await service.submit(principal, projectId, sessionId, value);
  assert.equal(receipt.state, "rejected");
  assert.deepEqual(placed, [], "authorization withdrawn before the send: nothing was copied");
});

test("capability: a stopped Session offers no idle start and says it waits for release", async () => {
  const runtime = { isReady: () => true, capabilitiesFor: () => capabilities(true, true), registerBinding: async () => {}, qualifyConversationThread: async () => ({ available: true, reason: "ok", fingerprint: "a".repeat(64) }) } as never;
  const stopped = (phase: string, providerHold: string | null = null) => new DirectInputService({ store: { inspect: async () => ({ state: "idle", turnId: null, used: 0, stop: recoveryHold({ phase, providerHold }) }), providerHeld: async () => false } as never,
    runtime: () => runtime, canWrite: () => true, admission: async () => ({ grant, binding }), bindingFor: async () => binding }).capability(principal, projectId, sessionId);
  const blocked = await stopped("blocked");
  assert.deepEqual([blocked.available, blocked.mode, blocked.reasonCode], [false, null, "RECOVERY_BLOCKED"]);
  assert.match(blocked.detail!, /要放行/);
  assert.deepEqual([blocked.canRelease, "recovers" in blocked], [true, false]);
  const going = await stopped("message_pending");
  assert.deepEqual([going.reasonCode, going.canRelease, going.recovers], ["RECOVERY_IN_PROGRESS", false, true]);
  assert.equal("recovers" in await stopped("awaiting_acceptance"), false, "that one waits for a person");
  assert.equal("pausedFor" in blocked, false);
  const paused = await stopped("blocked", "authentication_failed");
  assert.deepEqual([paused.reasonCode, paused.canRelease, paused.pausedFor], ["PROVIDER_HELD", false, "login"]);
  const open = await stopped("open");
  assert.equal(open.reasonCode, "READY_TO_START"); assert.equal("recovers" in open, false);
});

test("capability: a stopped Session says why even while a retried message holds the short lock", async () => {
  const lock = new SessionSteerLock();
  lock.acquire(projectId, sessionId);
  const runtime = { isReady: () => true, capabilitiesFor: () => capabilities(true, true) } as never;
  const answer = (phase: string) => new DirectInputService({ store: { inspect: async () => ({ state: "idle", turnId: null, used: 0, stop: recoveryHold({ phase }) }) } as never,
    lock, runtime: () => runtime, canWrite: () => true, admission: async () => ({ grant, binding }), bindingFor: async () => binding }).capability(principal, projectId, sessionId);
  assert.equal((await answer("blocked")).reasonCode, "RECOVERY_BLOCKED");
  assert.equal((await answer("open")).reasonCode, "SESSION_INPUT_BUSY");
});
