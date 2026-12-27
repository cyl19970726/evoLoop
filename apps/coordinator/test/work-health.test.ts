// Whether the instance can get work done, as /health says it (src/work-health.ts). What is read from the database: tests/integration/work-health.test.ts.
import assert from "node:assert/strict";
import test from "node:test";
import type { WorkingSession } from "@evoloop/adapter-postgres/work-health";
import { judgeWork, WorkWatch } from "../src/work-health.ts";

const start = Date.UTC(2026, 0, 1), MINUTE = 60_000;
const at = (minute: number) => new Date(start + minute * MINUTE).toISOString();
const session = (more: Partial<WorkingSession> = {}): WorkingSession => ({ onPurpose: false, heldAt: null, gateClosedAt: null, queuedAt: null, lastFinishedAt: null, ...more });

test("one that is stopped is a part, all of them are everything, and one that is stopped on purpose is neither", () => {
  const says = (...sessions: WorkingSession[]) => { const { state, why, since } = judgeWork(sessions, new Date(at(60))); return [state, why.join(), since]; };
  const held = session({ heldAt: at(10) }), well = session();
  assert.deepEqual(says(well, held), ["partly", "provider_held", at(10)]);
  assert.deepEqual(says(held, session({ heldAt: at(12) })), ["no", "provider_held", at(10)]);
  assert.deepEqual(says(well), ["yes", "", null]);
  assert.deepEqual(says(), ["yes", "", null], "nobody has anything to do");
  assert.deepEqual(says(session({ onPurpose: true, gateClosedAt: at(1), queuedAt: at(1) }), well), ["yes", "", null]);
  assert.deepEqual(says(session({ onPurpose: true }), held), ["no", "provider_held", at(10)], "the only one that should work does not");
});

test("a closed gate counts from five minutes, a queue nobody takes from twenty, and a pause at once; several are all named, with the earliest time", () => {
  const says = (value: Partial<WorkingSession>, minute: number) => judgeWork([session(value)], new Date(start + minute * MINUTE)).why.join();
  assert.deepEqual([says({ heldAt: at(0) }, 0), says({ gateClosedAt: at(0) }, 4.9), says({ gateClosedAt: at(0) }, 5)], ["provider_held", "", "gate_closed"]);
  assert.deepEqual([says({ queuedAt: at(0) }, 19), says({ queuedAt: at(0) }, 21)], ["", "queue_stuck"]);
  assert.equal(says({ heldAt: at(0), gateClosedAt: at(0), queuedAt: at(0) }, 60), "provider_held", "the pause explains the rest");
  const all = judgeWork([session({ queuedAt: at(3) }), session({ gateClosedAt: at(1) }), session({ heldAt: at(2) }), session()], new Date(at(60)));
  assert.deepEqual([all.state, all.why, all.since], ["partly", ["provider_held", "gate_closed", "queue_stuck"], at(1)]);
});

test("the last Turn that was done is that of all of them, also of one that is stopped on purpose", () => {
  assert.equal(judgeWork([session({ lastFinishedAt: at(3) }), session({ onPurpose: true, lastFinishedAt: at(5) }), session()], new Date(at(60))).lastFinishedAt, at(5));
});

const watch = (read: () => Promise<WorkingSession[]>) => {
  const time = { at: start }, able = { now: true }, errors: unknown[] = [];
  return { time, able, errors, work: new WorkWatch({ read, able: () => able.now, now: () => new Date(time.at), onError: error => { errors.push(error); } }) };
};

test("not looked yet, looked too long ago, and a service that may not write or has no engine: not known, and never said to be well", async () => {
  let reads = 0;
  const { time, able, work } = watch(async () => { reads++; return [session({ lastFinishedAt: at(-1) })]; });
  assert.deepEqual(work.health(), { state: "unknown", why: [], since: null, lastFinishedAt: null, checkedAt: null });
  await work.look();
  assert.deepEqual(work.health(), { state: "yes", why: [], since: null, lastFinishedAt: at(-1), checkedAt: at(0) });
  time.at += 30_000; await work.look(); assert.equal(reads, 1, "once a minute is enough");
  able.now = false; assert.equal(work.health().state, "unknown"); time.at += MINUTE; await work.look(); assert.equal(reads, 1);
  able.now = true; assert.equal(work.health().state, "yes");
  time.at = start + 5 * MINUTE; assert.equal(work.health().state, "yes");
  time.at = start + 6 * MINUTE; assert.deepEqual([work.health().state, work.health().checkedAt], ["unknown", at(0)]);
  await work.look(); assert.deepEqual([work.health().state, work.health().checkedAt, reads], ["yes", at(6), 2]);
});

test("a database that is away or does not answer: at once, not known, and the next look says it again", async () => {
  let fail = true, reads = 0, answer: (() => void) | null = null;
  const { time, errors, work } = watch(() => ++reads && fail ? Promise.reject(new Error("no database")) : new Promise(done => { answer = () => done([session({ heldAt: at(0) })]); }));
  await work.look();
  assert.deepEqual([work.health().state, errors.length], ["unknown", 1]);
  fail = false; time.at += MINUTE; const looking = work.look();
  // It hangs: whoever asks is answered from what is known, and nobody asks the database a second time.
  assert.equal(work.health().state, "unknown"); time.at += MINUTE; void work.look(); assert.equal(reads, 2);
  answer!(); await looking; assert.equal(work.health().state, "no");
  fail = true; time.at += MINUTE; await work.look(); assert.deepEqual([work.health().state, work.health().why], ["unknown", []], "what was so a minute ago is not said to be so now");
});
