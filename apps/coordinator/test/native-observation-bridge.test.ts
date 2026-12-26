import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { RuntimeEvent, RuntimePort, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { NativeObservationRecord, NativeObservationProjection } from "@evoloop/contracts/native-observation";
import { NativeObservationService } from "@evoloop/core/native-observation";
import { NativeObservationBridge } from "../src/runtime/native-observation.js";
import { writerLock } from "./writer-lock.ts";

function setup() {
  const projectId = randomUUID(), sessionId = randomUUID(), connectionId = randomUUID();
  let connected = true, eventListener: ((event: RuntimeEvent) => void) | undefined, disconnectListener: (() => void) | undefined;
  let record: NativeObservationRecord | null = null, writes = 0, resolveSource = false;
  const service = {
    async get() { return record; },
    async apply(value: NativeObservationProjection) { writes++; record = structuredClone({ ...value, version: (record?.version ?? 0) + 1 }); return record; },
    async invalidateConnections() {},
    async staleConnection() { if (record) record = { ...record, freshness: "stale", staleReason: "disconnected" }; },
    async refreshSource() {
      if (record?.currentTurn && resolveSource) record.currentTurn.source = { kind: "message", messageId: "message", processingId: "processing", operationId: "op", actorId: "sender" };
      return record;
    },
  };
  const runtime = { onEvent(listener: typeof eventListener) { eventListener = listener; return () => { eventListener = undefined; }; },
    onDisconnect(listener: () => void) { disconnectListener = listener; return () => { disconnectListener = undefined; }; },
    nativeInputConnectionId: () => connected ? connectionId : null,
  } as unknown as RuntimePort & { onDisconnect(listener: () => void): () => void };
  const bridge = new NativeObservationBridge({ service: service as unknown as NativeObservationService,
    session: async () => ({ id: sessionId, projectId, state: "ready", nativeThreadId: "owned" } as RuntimeSessionRecord),
    projects: async () => [projectId], canWrite: () => true, whenWritable: async () => true, now: () => "2026-10-27T06:00:00.000Z" });
  bridge.attach(runtime);
  return { bridge, projectId, sessionId, connectionId,
    session: { id: sessionId, projectId, state: "ready" } as RuntimeSessionRecord,
    emit(method: string, params: Record<string, unknown>) { eventListener?.({ method, projectId, sessionId, threadId: "owned", params: { threadId: "owned", ...params } }); },
    disconnect() { connected = false; disconnectListener?.(); },
    bindSource() { resolveSource = true; }, get record() { return record; }, get writes() { return writes; },
  };
}

function ledgerSetup() {
  const projectId = randomUUID(), sessionId = randomUUID();
  let connectionId = randomUUID(), tick = 0;
  const lock = writerLock(); let fails = 0, seen = 0; const invalidated: string[] = [];
  let eventListener: ((event: RuntimeEvent) => void) | undefined, disconnectListener: (() => void) | undefined;
  let record: NativeObservationRecord | null = null;
  const added: { day: string; delta: { inputTokens: number; outputTokens: number; cachedInputTokens: number } }[] = [];
  const ignoredEvents: { kind: string; detail: string }[] = [];
  const tx = {
    nativeObservation: {
      get: async () => record,
      upsert: async (value: NativeObservationRecord) => { record = structuredClone(value); },
      invalidateConnections: async (_projectId: string, currentConnectionId: string) => {
        invalidated.push(currentConnectionId);
        if (record && record.connectionId !== currentConnectionId) record = { ...record, freshness: "stale" };
        return record ? 1 : 0;
      },
      staleConnection: async (_projectId: string, staleConnectionId: string, reason: string) => {
        if (record?.connectionId !== staleConnectionId) return 0;
        record = { ...record, freshness: "stale", staleReason: reason };
        return 1;
      },
    },
    getRuntimeSession: async () => ({ id: sessionId, projectId, state: "ready", nativeThreadId: "owned" }),
    nativeInputs: { findSource: async () => null },
    appendRuntimeEvent: async (event: { kind: string; detail: string }) => { ignoredEvents.push(event); },
    usage: { addUsage: async (_projectId: string, _sessionId: string, day: string,
      delta: { inputTokens: number; outputTokens: number; cachedInputTokens: number }) => {
      added.push({ day, delta });
    } },
  };
  const service = new NativeObservationService({ uow: {
    transaction: async (_projectId: string, action: (value: unknown) => Promise<unknown>) => {
      if (fails > 0) { fails--; throw new Error("Connection terminated unexpectedly"); }
      if (!lock.canWrite()) { seen++; throw new Error("nothing may be written now"); }
      return action(tx);
    },
    read: async (_projectId: string, action: (value: unknown) => Promise<unknown>) => action(tx),
  } as never, clock: { now: () => "2026-11-10T00:00:00.000Z" } });
  const runtime = {
    onEvent(listener: typeof eventListener) { eventListener = listener; return () => { eventListener = undefined; }; },
    onDisconnect(listener: () => void) { disconnectListener = listener; return () => { disconnectListener = undefined; }; },
    nativeInputConnectionId: () => connectionId,
  } as unknown as RuntimePort & { onDisconnect(listener: () => void): () => void };
  const session = { id: sessionId, projectId, state: "ready", nativeThreadId: "owned" } as RuntimeSessionRecord;
  const bridge = new NativeObservationBridge({ service,
    session: async () => session, projects: async () => [projectId], canWrite: lock.canWrite, whenWritable: lock.whenWritable,
    now: () => new Date(Date.UTC(2026, 10, 10, 0, 0, tick++)).toISOString() });
  bridge.attach(runtime);
  const usage = (total: number, last: number) => ({
    total: { inputTokens: total, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: total },
    last: { inputTokens: last, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: last },
    modelContextWindow: null,
  });
  return {
    bridge, projectId, sessionId, session,
    async connect() { connectionId = randomUUID(); bridge.attach(runtime); await bridge.opened(); },
    disconnect() { disconnectListener?.(); },
    emit(method: string, params: Record<string, unknown>) {
      eventListener?.({
        method, projectId, sessionId, threadId: "owned", params: { threadId: "owned", ...params },
      });
    },
    token(turnId: string, total: number, last: number) {
      this.emit("thread/tokenUsage/updated", { turnId, tokenUsage: usage(total, last) });
    },
    async pump() { await bridge.pump(projectId, [session]); },
    get inputTokens() { return added.reduce((total, entry) => total + entry.delta.inputTokens, 0); },
    added, ignoredEvents, lock, invalidated, failNext(times: number) { fails = times; }, get triedWithoutLock() { return seen; },
    get connectionId() { return connectionId; }, get record() { return record; },
    /** The engine's connection is replaced, the way the runner does it: what is waiting to be saved first, then the new one. */
    async reopen() { await bridge.drain(); await this.connect(); },
  };
}

test("native events coalesce to one bounded current snapshot and usage is never summed", async () => {
  const f = setup(); await f.bridge.opened();
  f.emit("turn/started", { turn: { id: "A", status: "inProgress", startedAt: 100 } });
  assert.equal(f.bridge.current(f.projectId, f.sessionId)?.currentTurn?.id, "A");
  const tokenUsage = { total: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, reasoningOutputTokens: 5, totalTokens: 120 }, last: { inputTokens: 10, outputTokens: 2, totalTokens: 12 }, modelContextWindow: null };
  f.emit("thread/tokenUsage/updated", { turnId: "A", tokenUsage });
  f.emit("thread/tokenUsage/updated", { turnId: "A", tokenUsage });
  f.emit("item/reasoning/textDelta", { turnId: "A", text: "private reasoning must not enter projection" });
  assert.equal(f.writes, 0);
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.writes, 1); assert.equal(f.record?.usage?.total.totalTokens, 120);
  assert.equal(f.record?.usage?.total.inputTokens, 100); assert.equal(f.record?.usage?.total.cachedInputTokens, 80);
  assert.equal(JSON.stringify(f.record).includes("private reasoning"), false);
  const view = await f.bridge.get(f.projectId, f.sessionId);
  assert.ok(view); assert.equal("connectionId" in view, false); assert.equal(view.currentTurn?.source, null);
  f.bindSource(); await f.bridge.pump(f.projectId, [f.session]);
  assert.equal((await f.bridge.get(f.projectId, f.sessionId))?.currentTurn?.source?.kind, "message");
});

test("disconnect flushes the last bounded facts then exposes them as stale", async () => {
  const f = setup(); await f.bridge.opened();
  f.emit("turn/started", { turn: { id: "A", status: "inProgress", startedAt: 100 } });
  f.emit("turn/diff/updated", { turnId: "A", diff: "observed diff" });
  f.disconnect(); await f.bridge.drain();
  assert.equal(f.bridge.current(f.projectId, f.sessionId), null);
  assert.equal(f.record?.diff?.text, "observed diff"); assert.equal(f.record?.freshness, "stale");
  const view = await f.bridge.get(f.projectId, f.sessionId);
  assert.equal(view?.freshness, "stale"); assert.equal(view?.staleReason, "connection_unavailable");
  const count = f.writes;
  f.emit("turn/started", { turn: { id: "late", status: "inProgress" } });
  await f.bridge.pump(f.projectId, [f.session]); assert.equal(f.writes, count);
});

test("the live observation retains the last non-idle thread status across an idle notification", async () => {
  const f = ledgerSetup();
  await f.connect();
  f.emit("thread/status/changed", { status: { type: "notLoaded" } });
  const unavailableAt = f.bridge.current(f.projectId, f.sessionId)?.lastEventAt;
  assert.ok(unavailableAt);
  f.emit("thread/status/changed", { status: { type: "idle" } });
  const recovered = f.bridge.current(f.projectId, f.sessionId);
  assert.equal(recovered?.status, "idle");
  assert.equal(recovered?.lastNonIdleStatusAt, unavailableAt);
  assert.notEqual(recovered?.lastEventAt, unavailableAt);
  await f.pump();
  const persisted = await f.bridge.get(f.projectId, f.sessionId);
  assert.ok(persisted);
  assert.equal("lastNonIdleStatusAt" in persisted, false);
  await f.connect();
  f.emit("thread/status/changed", { status: { type: "idle" } });
  assert.equal(f.bridge.current(f.projectId, f.sessionId)?.lastNonIdleStatusAt, null);
});

test("an old Turn cannot replace current work items or terminal status", async () => {
  const f = setup(); await f.bridge.opened();
  f.emit("turn/started", { turn: { id: "A", status: "inProgress", startedAt: 100 } });
  f.emit("turn/completed", { turn: { id: "A", status: "completed", startedAt: 100 } });
  f.emit("turn/started", { turn: { id: "B", status: "inProgress", startedAt: 200 } });
  f.emit("item/completed", { turnId: "B", item: { id: "tool-B", type: "mcpToolCall", tool: "lookup", status: "completed" } });
  f.emit("item/started", { turnId: "B", item: { id: "tool-B", type: "mcpToolCall", tool: "lookup", status: "inProgress" } });
  f.emit("turn/started", { turn: { id: "A", status: "inProgress", startedAt: 100 } });
  f.emit("turn/diff/updated", { turnId: "A", diff: "old diff" });
  await f.bridge.pump(f.projectId, [f.session]);
  assert.equal(f.record?.currentTurn?.id, "B"); assert.equal(f.record?.items[0]?.status, "completed");
  assert.equal(f.record?.diff, null);
});

test("a reconnect keeps the persisted usage baseline before the next usage notification", async () => {
  const f = ledgerSetup();
  await f.connect();
  f.token("one", 100, 100);
  await f.pump();
  assert.equal(f.inputTokens, 100);

  f.disconnect();
  await f.bridge.drain();
  await f.connect();
  f.emit("turn/started", { turn: { id: "two", status: "inProgress", startedAt: 200 } });
  await f.pump();
  f.token("two", 150, 50);
  f.token("two", 200, 50);
  await f.pump();
  assert.equal(f.inputTokens, 200);
});

test("usage notifications coalesced into one pump keep every request across a reset", async () => {
  const f = ledgerSetup();
  await f.connect();
  f.token("one", 100, 100);
  await f.pump();

  f.emit("turn/started", { turn: { id: "two", status: "inProgress", startedAt: 200 } });
  f.token("two", 50, 50);
  f.token("two", 100, 50);
  await f.pump();
  assert.equal(f.inputTokens, 200);
});

test("a repeated cumulative notification with a new receive time is not charged twice", async () => {
  const f = ledgerSetup();
  await f.connect();
  f.token("one", 100, 100);
  f.token("one", 100, 100);
  await f.pump();
  assert.equal(f.inputTokens, 100);
});

// ---- defect cbce1ba5: a smaller cumulative reading is a reset only when the reading shows the counter started over; otherwise it is an old reading ----
test("S4: three replayed old readings after the ledger saw newer ones add nothing and do not move the baseline back", async () => {
  const f = ledgerSetup();
  await f.connect();
  let start = 100;
  const begin = (id: string) => f.emit("turn/started", { turn: { id, status: "inProgress", startedAt: start++ } });
  begin("one"); f.token("one", 1000, 1000); await f.pump();
  begin("two"); f.token("two", 2000, 1000); await f.pump();
  assert.equal(f.inputTokens, 2000);
  // Replay of persisted snapshots older than what the ledger saw (each total below the baseline, none of them a fresh counter: last != total).
  for (const old of [600, 700, 800]) { f.token("two", old, 100); await f.pump(); }
  assert.equal(f.inputTokens, 2000, "old readings added 0 (before the fix: +300k-style over-count)");
  assert.equal(f.ignoredEvents.length, 3, "each ignored reading left a readable record");
  assert.match(f.ignoredEvents[0]!.detail, /reason=total_below_baseline_without_reset_evidence.*reading total=600.*baseline total=2000.*nothing was added/);
  // The baseline stayed at 2000: the next real reading counts only its own growth.
  begin("three"); f.token("three", 2600, 600); await f.pump();
  assert.equal(f.inputTokens, 2600, "later readings are measured against the unmoved baseline, not against the replayed one");
});

test("S4b: the same three old readings merged into ONE pump behave the same", async () => {
  const f = ledgerSetup();
  await f.connect();
  let start = 100;
  const begin = (id: string) => f.emit("turn/started", { turn: { id, status: "inProgress", startedAt: start++ } });
  begin("one"); f.token("one", 1000, 1000); await f.pump();
  begin("two"); f.token("two", 2000, 1000); await f.pump();
  f.token("two", 600, 100); f.token("two", 700, 100); f.token("two", 800, 100);
  await f.pump();
  assert.equal(f.inputTokens, 2000);
  assert.equal(f.ignoredEvents.length, 3);
  begin("three"); f.token("three", 2400, 400); await f.pump();
  assert.equal(f.inputTokens, 2400);
});

test("a Codex reconnect that replays the latest persisted snapshot, older than a reading the ledger already saw, adds nothing", async () => {
  const f = ledgerSetup();
  await f.connect();
  let start = 100;
  const begin = (id: string) => f.emit("turn/started", { turn: { id, status: "inProgress", startedAt: start++ } });
  begin("one"); f.token("one", 500, 500); await f.pump();
  // The ledger sees a newer in-memory reading, then the connection drops before it was persisted by the native side.
  begin("two"); f.token("two", 900, 400); await f.pump();
  assert.equal(f.inputTokens, 900);
  f.disconnect(); await f.bridge.drain();
  await f.connect();
  // On attach the runtime replays its latest persisted snapshot: turn two's, but with the older total.
  f.token("two", 500, 100); await f.pump();
  assert.equal(f.inputTokens, 900, "the replay is not counted");
  begin("three"); f.token("three", 1100, 200); await f.pump();
  assert.equal(f.inputTokens, 1100);
});

test("a real reset still counts: after compaction the counter starts over and the first reading has last equal to total", async () => {
  const f = ledgerSetup();
  await f.connect();
  let start = 100;
  const begin = (id: string) => f.emit("turn/started", { turn: { id, status: "inProgress", startedAt: start++ } });
  begin("one"); f.token("one", 100, 100); await f.pump();
  begin("two"); f.token("two", 1000, 900); await f.pump();
  begin("three"); f.token("three", 300, 300); await f.pump();       // compaction: the counter began again; this request is the whole counter
  assert.equal(f.inputTokens, 1000 + 300);
  assert.equal(f.ignoredEvents.length, 0, "a real reset is not ignored");
  f.token("three", 450, 150); await f.pump();       // the new counter keeps growing from 300
  assert.equal(f.inputTokens, 1000 + 450);
});

test("S5: a total-less event delivered twice is counted once; a different one still counts", async () => {
  const f = ledgerSetup();
  await f.connect();
  let start = 100;
  const begin = (id: string) => f.emit("turn/started", { turn: { id, status: "inProgress", startedAt: start++ } });
  const lastOnly = (turnId: string, last: number) => f.emit("thread/tokenUsage/updated", { turnId, tokenUsage: { last: { inputTokens: last, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: last }, modelContextWindow: null } });
  begin("one"); lastOnly("one", 100); await f.pump();
  assert.equal(f.inputTokens, 100);
  lastOnly("one", 100); await f.pump();
  assert.equal(f.inputTokens, 100, "the same event again: not doubled");
  assert.match(f.ignoredEvents.at(-1)?.detail ?? "", /total_less_repeat_of_baseline_last/);
  begin("two"); lastOnly("two", 100); await f.pump();
  assert.equal(f.inputTokens, 200, "another Turn's request with the same size is a new request");
});

// ---- the writer's lock is lost for a few seconds and got back in place ----
const settle = () => new Promise(done => setTimeout(done, 5));

test("while nothing can be saved the events are kept: the Turn that ended is seen as ended, and its usage is counted", async () => {
  const f = ledgerSetup(); await f.connect();
  f.emit("turn/started", { turn: { id: "one", status: "inProgress", startedAt: 100 } }); f.token("one", 100, 100); await f.pump(); assert.equal(f.inputTokens, 100);
  f.lock.lose(); f.token("one", 250, 150); f.emit("turn/completed", { turn: { id: "one", status: "completed", startedAt: 100 } });
  assert.equal(f.bridge.current(f.projectId, f.sessionId)?.currentTurn?.status, "completed");
  await f.pump(); assert.deepEqual([f.inputTokens, f.triedWithoutLock], [100, 0]);
  f.lock.back(); await f.pump(); assert.equal(f.inputTokens, 250); assert.equal(f.record?.currentTurn?.status, "completed");
});

test("the engine goes away in the same seconds: its last facts are saved once that is possible, before the new connection clears them", async () => {
  const f = ledgerSetup(); await f.connect(); const old = f.connectionId;
  f.emit("turn/started", { turn: { id: "one", status: "inProgress", startedAt: 100 } }); f.token("one", 100, 100); await f.pump();
  f.lock.lose(); f.token("one", 250, 150); f.disconnect();
  let reopened = false; const reopening = f.reopen().then(() => { reopened = true; }); await settle(); assert.deepEqual([reopened, f.inputTokens, f.triedWithoutLock], [false, 100, 0]);
  f.lock.back(); await reopening; assert.equal(f.inputTokens, 250); assert.deepEqual([f.record?.connectionId, f.record?.freshness], [old, "stale"]);
  f.token("one", 300, 50); await f.pump(); assert.equal(f.inputTokens, 300, "and the new connection is listened to");
});

test("the database goes away just as the last facts are saved, before the lock is known to be lost: they are saved after all", async () => {
  const f = ledgerSetup(); await f.connect(); f.emit("turn/started", { turn: { id: "one", status: "inProgress", startedAt: 100 } }); f.token("one", 100, 100);
  f.failNext(1); f.disconnect(); await f.bridge.drain(); assert.equal(f.inputTokens, 100);
  // One that never works is given up, and does not hold up the new connection.
  await f.connect(); f.token("one", 200, 100); f.failNext(99); f.disconnect(); await f.bridge.drain(); f.failNext(0); assert.equal(f.inputTokens, 100);
});

test("a connection opened while nothing can be saved is listened to from its first event; older ones are marked once that is possible", async () => {
  const f = ledgerSetup(); await f.connect(); f.emit("turn/started", { turn: { id: "one", status: "inProgress", startedAt: 100 } }); f.token("one", 100, 100); await f.pump();
  f.disconnect(); await f.bridge.drain(); f.lock.lose(); let opened = false; const opening = f.connect().then(() => { opened = true; }); await settle();
  f.emit("turn/started", { turn: { id: "two", status: "inProgress", startedAt: 200 } }); f.token("two", 180, 80); await settle();
  assert.deepEqual([opened, f.invalidated.includes(f.connectionId)], [false, false]); assert.equal(f.bridge.current(f.projectId, f.sessionId)?.currentTurn?.id, "two");
  f.lock.back(); await opening; assert.ok(f.invalidated.includes(f.connectionId)); await f.pump(); assert.deepEqual([f.inputTokens, f.record?.currentTurn?.id], [180, "two"]);
});

test("a connection gone while its opening waits to save marks nothing: the next one is not called stale in its name", async () => {
  const f = ledgerSetup(); await f.connect(); f.lock.lose(); const first = f.connect(); await settle(); const gone = f.connectionId;
  f.disconnect(); const next = f.reopen(); f.lock.back(); await Promise.all([first, next]);
  assert.notEqual(f.connectionId, gone); assert.equal(f.invalidated.includes(gone), false); assert.ok(f.invalidated.includes(f.connectionId));
});

test("the service stops while nothing can be saved: nobody is kept waiting", async () => {
  const f = ledgerSetup(); await f.connect(); f.emit("turn/started", { turn: { id: "one", status: "inProgress", startedAt: 100 } }); f.token("one", 100, 100);
  f.lock.lose(); f.disconnect(); const drained = f.bridge.drain().then(() => "drained"); await settle(); assert.equal(f.lock.waiting, 1);
  f.lock.leave(); assert.equal(await drained, "drained"); assert.deepEqual([f.inputTokens, f.triedWithoutLock], [0, 0]);
  const opening = f.connect().then(() => "opened"); assert.equal(await opening, "opened");
});

test("a round that failed because the database was away does not leave a quiet Session unreadable for good", async () => {
  const f = ledgerSetup(); await f.connect(); f.emit("turn/started", { turn: { id: "one", status: "inProgress", startedAt: 100 } }); await f.pump();
  assert.equal((await f.bridge.get(f.projectId, f.sessionId))?.freshness, "live");
  f.failNext(1); await f.pump(); assert.equal((await f.bridge.get(f.projectId, f.sessionId))?.staleReason, "projection_unavailable"); assert.equal(f.bridge.current(f.projectId, f.sessionId), null);
  await f.pump(); assert.equal((await f.bridge.get(f.projectId, f.sessionId))?.freshness, "live"); assert.ok(f.bridge.current(f.projectId, f.sessionId));
});
