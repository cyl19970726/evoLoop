// What the engine says about itself, made into what a person is told: it does not know the model, or it compacts in circles.
// The order of the notifications here is the one Codex 0.170.0 sends (docs/architecture/codex-integration.md).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { RuntimeEvent, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import { EngineTroubles } from "../src/runtime/engine-troubles.js";

const unknown = (model: string) => `Model metadata for \`${model}\` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.`;
const WINDOW = 100_000;

function setup() {
  const projectId = randomUUID(), sessionId = randomUUID(), threadId = randomUUID();
  let connection: string | null = randomUUID(), seconds = 0, turns = 0, writable = true, refuse = 0;
  const events = new Set<(event: RuntimeEvent) => void>(), gone = new Set<(reason: string) => void>(), told: string[] = [], logged: string[] = [];
  const runtime = { onEvent(listener: (event: RuntimeEvent) => void) { events.add(listener); return () => events.delete(listener); },
    onDisconnect(listener: (reason: string) => void) { gone.add(listener); return () => gone.delete(listener); }, nativeInputConnectionId: () => connection };
  const troubles = new EngineTroubles({ canWrite: () => writable, now: () => new Date(Date.UTC(2026, 11, 26, 1, 0, seconds++)).toISOString(), log: line => { logged.push(line); },
    announce: async (project, session) => { if (refuse) { refuse -= 1; throw new Error("the database is away"); } assert.equal(project, projectId); told.push(session); } });
  troubles.attach(runtime as never);
  const send = (method: string, params: Record<string, unknown>, session = sessionId) => { for (const listener of events) listener({ method, projectId, sessionId: session, threadId, params: { threadId, ...params },
    ...(typeof params.turnId === "string" ? { turnId: params.turnId } : params.turn ? { turnId: (params.turn as { id: string }).id } : {}) } as RuntimeEvent); };
  const used = (turnId: string, share: number, window: number | null = WINDOW) => send("thread/tokenUsage/updated", { turnId, tokenUsage: { total: {}, last: { inputTokens: Math.round(share * WINDOW) }, modelContextWindow: window } });
  const compaction = (turnId: string) => { const item = { type: "contextCompaction", id: randomUUID() }; return { start: () => send("item/started", { turnId, item }), done: () => send("item/completed", { turnId, item }) }; };
  return { projectId, sessionId, runtime, troubles, told, logged, send, used, compaction,
    of: () => troubles.of(projectId, sessionId), kinds: () => troubles.of(projectId, sessionId).map(value => value.kind),
    warn: (model = "no-such-model") => send("warning", { message: unknown(model) }),
    /** The start of a Turn somebody said something in. */
    begin() { const id = `turn-${turns += 1}`; send("turn/started", { turn: { id, status: "inProgress" } }); send("item/started", { turnId: id, item: { type: "userMessage", id: randomUUID() } }); return id; },
    end: (id: string, status = "completed") => send("turn/completed", { turn: { id, status } }),
    /** One whole compaction as the engine reports it, and the first request after it. */
    compact(turnId: string, after: number) {
      const one = compaction(turnId); one.start(); used(turnId, .97); used(turnId, .96); used(turnId, 0); one.done(); used(turnId, after);
    },
    connect: (id: string | null) => { connection = id; }, disconnect() { connection = null; for (const listener of gone) listener("gone"); },
    write: (value: boolean) => { writable = value; }, refuse: (times: number) => { refuse = times; } };
}

test("the engine does not know the model: said on the Session and counted, and gone after a Turn without the sentence", () => {
  const t = setup();
  assert.deepEqual([t.of(), t.troubles.counts()], [[], { model_unknown: 0, compacting_in_circles: 0 }]);
  // The engine says it before the Turn has begun, also before it answers turn/start.
  t.warn(); const first = t.begin();
  assert.deepEqual(t.of(), [{ kind: "model_unknown", since: "2026-12-26T01:00:00.000Z", words: "引擎认不出现在用的型号，按默认设置在跑，可能变慢或出错。", model: "no-such-model" }]);
  assert.deepEqual(t.troubles.counts(), { model_unknown: 1, compacting_in_circles: 0 });
  t.end(first); assert.deepEqual(t.kinds(), ["model_unknown"], "nothing says it is over yet");
  t.warn(); const second = t.begin(); t.end(second);
  assert.equal(t.of()[0]?.since, "2026-12-26T01:00:00.000Z", "since it began, not since it was said again");
  const third = t.begin(); assert.deepEqual(t.kinds(), ["model_unknown"], "a Turn is judged at its end");
  t.end(third);
  assert.deepEqual([t.of(), t.troubles.counts()], [[], { model_unknown: 0, compacting_in_circles: 0 }]);
});

test("a Turn that cannot tell takes nothing back: one that was stopped, and one that only compacts", () => {
  const t = setup();
  t.warn(); t.end(t.begin());
  t.end(t.begin(), "interrupted"); assert.deepEqual(t.kinds(), ["model_unknown"], "a stopped Turn was not seen to its end");
  t.send("turn/started", { turn: { id: "compact-only", status: "inProgress" } }); t.compaction("compact-only").start(); t.end("compact-only");
  assert.deepEqual(t.kinds(), ["model_unknown"], "asked to compact by hand, the engine never says it, whatever the model");
  t.end(t.begin(), "failed"); assert.deepEqual(t.kinds(), []);
  // A stopped Turn that was warned does not make the next one look warned.
  t.warn(); t.end(t.begin(), "interrupted"); t.end(t.begin()); assert.deepEqual(t.kinds(), []);
});

test("another model that is not known either begins anew; the name may be missing", () => {
  const t = setup();
  t.warn("one"); t.end(t.begin()); t.warn("codex/two"); t.end(t.begin());
  assert.deepEqual([t.of()[0]?.model, t.of()[0]?.since === "2026-12-26T01:00:00.000Z"], ["codex/two", false]);
  t.send("warning", { message: "Model metadata for not found." });
  assert.deepEqual([t.of().length, "model" in t.of()[0]!], [1, false]);
});

test("in circles: twice in a row with the window still full after compacting, not once, and gone when it has room again", () => {
  const t = setup(), turn = t.begin();
  t.compact(turn, .91); assert.deepEqual(t.of(), [], "once is not a circle");
  t.compact(turn, .93);
  const [found] = t.of();
  assert.deepEqual([found?.kind, found?.times, found?.percent, found?.words], ["compacting_in_circles", 2, 93, "在原地打转：记忆压缩了 2 次，每次压完还占 93%，读几样就又满了。"]);
  assert.deepEqual(t.troubles.counts(), { model_unknown: 0, compacting_in_circles: 1 });
  t.compact(turn, .91); assert.deepEqual([t.of()[0]?.times, t.of()[0]?.percent, t.of()[0]?.since], [3, 91, found?.since], "since the first of them");
  t.compact(turn, .4); assert.deepEqual([t.of(), t.troubles.counts().compacting_in_circles], [[], 0]);
  t.compact(turn, .91); assert.deepEqual(t.of(), [], "counted from the start again");
  t.compact(turn, .91); assert.equal(t.of()[0]?.times, 2, "only those in a row");
  t.end(turn); assert.deepEqual(t.of(), [], "over with its Turn");
  t.compact(t.begin(), .91); assert.deepEqual(t.of(), [], "nothing is carried into the next Turn");
});

test("a long piece of work is no circle: eleven compactions, each with room after it", () => {
  const t = setup(), turn = t.begin();
  for (let n = 0; n < 11; n += 1) { t.compact(turn, .44); assert.deepEqual(t.of(), []); }
  assert.deepEqual(t.told, []);
});

test("only the first request after a finished compaction counts", () => {
  const t = setup(), turn = t.begin();
  // Between start and end: the old number again, and what the compaction itself used. Right after it: a zero.
  for (let n = 0; n < 3; n += 1) { const one = t.compaction(turn); one.start(); t.used(turn, .97); t.used(turn, .96); one.done(); t.used(turn, 0); t.used(turn, .4); t.used(turn, .95); }
  assert.deepEqual(t.of(), []);
  // A zero is no request, so it is not the first one either.
  const zero = t.begin(); for (let n = 0; n < 2; n += 1) { const one = t.compaction(zero); one.start(); one.done(); t.used(zero, 0); t.used(zero, .91); }
  assert.equal(t.of()[0]?.times, 2);
  // The end of a Turn may be missed: another one is another one.
  t.compact(t.begin(), .91); t.compact(t.begin(), .91); assert.deepEqual(t.of(), []);
  // Never finished: not counted, however full.
  const failing = t.begin(); for (let n = 0; n < 3; n += 1) { t.compaction(failing).start(); t.used(failing, .97); }
  assert.deepEqual(t.of(), []);
  // Compacted again before anything was asked: what comes while it compacts is not the first request after the one before.
  const next = t.begin(); t.compact(next, .91);
  const one = t.compaction(next), two = t.compaction(next); one.start(); one.done(); two.start(); t.used(next, .97); assert.deepEqual(t.of(), []);
  two.done(); t.used(next, .3); assert.deepEqual(t.of(), []);
});

test("75% is the line, and a window nobody knows says nothing", () => {
  const t = setup(), turn = t.begin();
  t.compact(turn, .7499); t.compact(turn, .7499); assert.deepEqual(t.of(), []);
  t.compact(turn, .75); t.compact(turn, .75); assert.equal(t.of()[0]?.percent, 75);
  const other = t.begin();
  for (const window of [null, 0]) for (let n = 0; n < 2; n += 1) { const one = t.compaction(other); one.start(); one.done(); t.used(other, .91, window); }
  assert.deepEqual(t.of(), []);
  const full = t.begin(); t.compact(full, 1.04); t.compact(full, 1.04); assert.equal(t.of()[0]?.percent, 100);
});

test("both at once: the circle comes first, each keeps its own end", () => {
  const t = setup(); t.warn(); const turn = t.begin();
  t.compact(turn, .91); t.compact(turn, .91);
  assert.deepEqual([t.kinds(), t.troubles.counts()], [["compacting_in_circles", "model_unknown"], { model_unknown: 1, compacting_in_circles: 1 }]);
  t.end(turn); assert.deepEqual(t.kinds(), ["model_unknown"]);
});

test("nothing old is left standing: the engine is gone, another one is there, the Session is closed", async () => {
  const t = setup(); t.warn(); const turn = t.begin(); t.compact(turn, .91); t.compact(turn, .91); await t.troubles.drain();
  const before = t.told.length;
  t.disconnect(); assert.deepEqual([t.of(), t.troubles.counts()], [[], { model_unknown: 0, compacting_in_circles: 0 }]);
  await t.troubles.drain(); assert.equal(t.told.length, before + 1, "whoever looks at it is told to read again");
  t.connect(randomUUID()); t.troubles.attach(t.runtime as never);
  assert.deepEqual(t.of(), []);
  t.compact(turn, .91); assert.deepEqual(t.of(), [], "what the engine before it did is not counted on");
  // The other engine (Claude) was replaced: this one's Turn goes on, and what is known about it stays.
  t.compact(turn, .91); assert.equal(t.of().length, 1); t.troubles.attach(t.runtime as never); assert.equal(t.of().length, 1);
  const lines = t.logged.length; t.warn(); assert.equal(t.logged.length, lines + 1, "heard once, not twice"); t.compact(turn, .91); assert.equal(t.of()[0]?.times, 3);
  await t.troubles.pump(t.projectId, [{ id: t.sessionId, state: "ready" } as RuntimeSessionRecord]); assert.equal(t.of().length, 2);
  // It is being closed, which was told while the trouble still stood: that it is gone is told too, and once.
  const told = t.told.length;
  for (const state of ["closing", "closing", "closed"]) { await t.troubles.pump(t.projectId, [{ id: t.sessionId, state } as RuntimeSessionRecord]); assert.deepEqual(t.of(), [], state); }
  assert.deepEqual([t.of(), t.troubles.counts().compacting_in_circles, t.told.length], [[], 0, told + 1]);
  // Another engine is there before anything has said that the last one is gone.
  t.warn(); assert.equal(t.of().length, 1); t.connect(randomUUID()); assert.deepEqual([t.of(), t.troubles.counts().model_unknown], [[], 0]);
  await t.troubles.drain(); const known = t.told.length; await t.troubles.pump(t.projectId, []); assert.equal(t.told.length, known + 1, "told at the latest in the next round");
});

test("each change is told once, and nothing else is; what could not be told is told later", async () => {
  const t = setup(), tell = async () => { await t.troubles.drain(); return t.told.splice(0).length; };
  t.end(t.begin()); const turn = t.begin(); t.compact(turn, .91); assert.equal(await tell(), 0);
  t.compact(turn, .91); assert.equal(await tell(), 1); t.used(turn, .95); assert.equal(await tell(), 0);
  t.compact(turn, .91); assert.equal(await tell(), 1, "the sentence has another number in it");
  t.end(turn); assert.equal(await tell(), 1);
  t.warn(); assert.equal(await tell(), 1); t.end(t.begin()); t.warn(); t.end(t.begin()); assert.equal(await tell(), 0, "said again, nothing new");
  t.write(false); t.end(t.begin()); assert.equal(await tell(), 0);
  t.write(true); await t.troubles.pump(t.projectId, []); assert.equal(await tell(), 1);
  t.refuse(1); t.warn(); assert.equal(await tell(), 0); await t.troubles.pump(t.projectId, []); assert.equal(await tell(), 1);
  // The service stops in good order: what it knew ends with it, and the next one's readers are told.
  await t.troubles.stop(); assert.deepEqual([t.of(), await tell()], [[], 1]);
  t.warn(); assert.deepEqual(t.of(), [], "no longer listened to");
});

test("every warning goes to the log in the engine's own words, also one that belongs to no Session", () => {
  const t = setup();
  t.warn(); t.send("warning", { message: "Falling back to HTTPS transport." }); t.end(t.begin());
  assert.deepEqual(t.kinds(), ["model_unknown"], "another warning is not made into a trouble");
  t.runtime.onEvent(() => {}); t.send("warning", { message: "" }); t.send("warning", { message: 7 });
  assert.deepEqual(t.logged, [`Engine warning: ${unknown("no-such-model")}`, "Engine warning: Falling back to HTTPS transport."]);
  const other = setup(); other.send("warning", { message: "x".repeat(5000) }, "" as never); assert.deepEqual([other.logged.length, other.logged[0]!.length < 1100, other.of()], [1, true, []]);
  other.send("warning", { message: "refused: Bearer not-a-real-one" }, "" as never); assert.equal(other.logged[1], "Engine warning: refused: [redacted]");
});

test("an engine that says none of this changes nothing", async () => {
  const t = setup(); for (let n = 0; n < 5; n += 1) { const turn = t.begin(); t.used(turn, .95); t.end(turn); }
  await t.troubles.drain(); assert.deepEqual([t.of(), t.told, t.logged], [[], [], []]);
});
