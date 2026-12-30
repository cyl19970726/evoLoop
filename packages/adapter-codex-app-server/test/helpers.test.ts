import assert from "node:assert/strict";
import test from "node:test";
import { Helpers } from "../src/helpers.js";

/** An engine that says what 0.170.0 says of helpers, and what was asked of it. */
function engine(options: { refuses?: string[]; sessions?: string[] } = {}) {
  const sessions = options.sessions ?? ["main", "other"], asked: string[] = [], told: string[] = [], refuses = new Set(options.refuses);
  const helpers = new Helpers(async (threadId, turnId) => {
    asked.push(`${threadId}/${turnId}`);
    if (refuses.has(threadId)) throw new Error("not now");
    helpers.notice("turn/completed", { threadId, turn: { id: turnId, status: "interrupted" } });
  }, threadId => sessions.includes(threadId), threadId => told.push(`${threadId} ${helpers.busy().includes(threadId)}`));
  const begins = (threadId: string, id: string) => helpers.notice("turn/started", { threadId, turn: { id, status: "inProgress" } });
  const ends = (threadId: string, id: string) => helpers.notice("turn/completed", { threadId, turn: { id, status: "completed" } });
  const says = (threadId: string, item: Record<string, unknown>) => { for (const method of ["item/started", "item/completed"]) helpers.notice(method, { threadId, turnId: "t", item }); };
  /** As the engine's own entries of its catalogue open one, and as the older ones do: there the name comes only once it is open. */
  const opens = (threadId: string, helper: string) => says(threadId, { type: "subAgentActivity", kind: "started", agentThreadId: helper, agentPath: `/root/${helper}` });
  const spawns = (threadId: string, helper: string, tool = "spawnAgent") => helpers.notice("item/completed", { threadId, turnId: "t", item: { type: "collabAgentToolCall", tool, senderThreadId: threadId, receiverThreadIds: [helper] } });
  return { helpers, asked, told, refuses, begins, ends, says, opens, spawns };
}

test("a stop goes to every helper at work, and to the helpers of helpers; not to those of another Session", async () => {
  const { helpers, asked, begins, ends, says, opens, spawns } = engine();
  begins("main", "m1"); begins("other", "o1");
  opens("main", "one"); begins("one", "h1");
  opens("one", "nested"); begins("nested", "n1");
  begins("late-name", "l1"); spawns("main", "late-name");
  opens("main", "done"); begins("done", "d1"); ends("done", "d1");
  opens("other", "theirs"); begins("theirs", "t1"); begins("nobody-knows", "x1");
  // A word from a helper to the one that opened it names that one as the receiver, and does not make it a helper.
  says("one", { type: "collabAgentToolCall", tool: "sendInput", senderThreadId: "one", receiverThreadIds: ["main", "other"] });
  says("one", { type: "subAgentActivity", kind: "interacted", agentThreadId: "other" });
  assert.deepEqual([helpers.working("main"), helpers.working("other"), helpers.working("one")], [true, true, true]);
  helpers.stop("main"); await Promise.resolve();
  assert.deepEqual([...asked].sort(), ["late-name/l1", "nested/n1", "one/h1"]);
  assert.deepEqual([helpers.working("main"), helpers.working("other")], [false, true], "and the Turn of the Session itself is not counted");
});

test("one that gets going after the stop is stopped as well, until the Session begins another Turn", async () => {
  const { helpers, asked, begins, ends, opens, spawns } = engine();
  begins("main", "m1"); opens("main", "one"); begins("one", "h1");
  helpers.stop("main"); ends("main", "m1"); await Promise.resolve(); asked.length = 0;
  begins("one", "h2"); await Promise.resolve();
  opens("one", "of-one"); begins("of-one", "n1"); await Promise.resolve();
  begins("late-name", "l1"); assert.equal(asked.length, 2, "nobody knows whose it is"); spawns("main", "late-name"); await Promise.resolve();
  assert.deepEqual(asked, ["one/h2", "of-one/n1", "late-name/l1"]); assert.equal(helpers.working("main"), false);
  asked.length = 0; begins("main", "m2"); begins("one", "h3"); opens("main", "two"); begins("two", "h1"); await Promise.resolve();
  assert.deepEqual(asked, [], "these are wanted"); assert.equal(helpers.working("main"), true);
});

test("one that will not stop counts as at work, and is asked again with the next stop", async () => {
  const { helpers, asked, refuses, begins, opens } = engine({ refuses: ["one"] });
  begins("main", "m1"); opens("main", "one"); begins("one", "h1");
  helpers.stop("main"); await new Promise(done => setImmediate(done)); assert.equal(helpers.working("main"), true);
  refuses.clear(); helpers.stop("main"); await Promise.resolve();
  assert.equal(helpers.working("main"), false); assert.deepEqual(asked, ["one/h1", "one/h1"]);
  // With the engine's process its helpers are gone, and what they were asked.
  begins("main", "m2"); begins("one", "h2"); helpers.clear(); assert.equal(helpers.working("main"), false);
});

test("the engine was started again: a helper of before is known by the Session speaking to it, and one of that helper's by it", async () => {
  const { helpers, asked, begins, says, spawns } = engine();
  begins("main", "m1");
  says("main", { type: "subAgentActivity", kind: "interacted", agentThreadId: "one" }); begins("one", "h1");
  begins("two", "h2"); spawns("main", "two", "sendInput");
  says("one", { type: "subAgentActivity", kind: "interacted", agentThreadId: "nested" }); begins("nested", "n1");
  // It answers the one that woke it: that does not turn them round.
  says("nested", { type: "subAgentActivity", kind: "interacted", agentThreadId: "one" });
  assert.equal(helpers.working("other"), false);
  helpers.stop("main"); await Promise.resolve();
  assert.deepEqual([...asked].sort(), ["nested/n1", "one/h1", "two/h2"]); assert.equal(helpers.working("main"), false);
});

test("a Session that another one named before it was opened again here is nobody's helper", async () => {
  const sessions = ["main"], { helpers, asked, begins, opens, spawns } = engine({ sessions });
  begins("main", "m1"); spawns("main", "other", "sendInput"); sessions.push("other"); begins("other", "o1"); opens("other", "theirs"); begins("theirs", "t1");
  helpers.stop("main"); await Promise.resolve();
  assert.deepEqual(asked, []); assert.deepEqual([helpers.working("main"), helpers.working("other")], [false, true]);
});

test("a stop that comes late leaves the helpers of the Session's next Turn", async () => {
  const { helpers, asked, begins, ends, opens } = engine();
  begins("main", "m1"); opens("main", "one"); helpers.stop("main"); ends("main", "m1"); begins("main", "m2"); begins("one", "h1");
  helpers.stopAfter("main"); opens("main", "two"); begins("two", "h2"); await Promise.resolve();
  assert.deepEqual(asked, []); assert.equal(helpers.working("main"), true, "and it is said that some are at work");
  ends("main", "m2"); helpers.stopAfter("main"); await Promise.resolve(); assert.deepEqual([...asked].sort(), ["one/h1", "two/h2"]);
});

test("when the commands of helpers ran is known, also once they are stopped or the engine is gone; those of others are not told", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const { helpers, begins, opens } = engine(), at = (now: number) => t.mock.timers.setTime(now);
  const runs = (threadId: string, id: string, more: Record<string, unknown> = {}) =>
    helpers.notice(more.status ? "item/completed" : "item/started", { threadId, turnId: "t", item: { type: "commandExecution", id, durationMs: null, ...more } });
  begins("main", "m1"); opens("main", "one"); begins("one", "h1"); opens("one", "nested"); begins("nested", "n1"); opens("other", "theirs"); begins("theirs", "t1");
  runs("one", "a"); runs("main", "its-own"); runs("theirs", "b");
  at(101_000); runs("nested", "c"); at(103_000); runs("one", "a", { status: "completed", durationMs: 3_500 });
  assert.deepEqual(helpers.ran("main"), [[99_500, 103_000], [101_000, null]]); assert.deepEqual(helpers.ran("other"), [[100_000, null]]);
  // One that only just began when its helper was stopped may show a little later. Its end is told late, and does not make it longer.
  at(104_000); helpers.stop("main"); await Promise.resolve(); assert.deepEqual(helpers.ran("main")[1], [101_000, 106_000]);
  at(120_000); runs("nested", "c", { status: "failed", durationMs: 19_000 }); assert.deepEqual(helpers.ran("main")[1], [101_000, 106_000]);
  // Told only after the stop.
  runs("nested", "late"); assert.deepEqual(helpers.ran("main")[2], [120_000, 122_000]);
  helpers.clear(); assert.deepEqual(helpers.ran("other"), [[100_000, 122_000]]); assert.equal(helpers.ran("main").length, 3);
  // However much the Sessions run themselves, it pushes none of these out.
  for (let n = 0; n <= 10_000; n += 1) runs("main", `${n}`); assert.equal(helpers.ran("main").length, 3);
});

test("a Session is told of once when its first helper is at work, and once when none is any more", () => {
  const { helpers, told, begins, ends, opens, spawns } = engine();
  begins("main", "m1"); assert.deepEqual([told, helpers.busy()], [[], []], "its own Turn is none");
  opens("main", "one"); assert.deepEqual(told, [], "opened, and not at work yet"); begins("one", "h1"); assert.deepEqual(told.splice(0), ["main true"]);
  // More of them, one that a helper opened, one of the first that is over: nothing new.
  opens("main", "two"); begins("two", "h2"); opens("one", "nested"); begins("nested", "n1"); ends("one", "h1"); ends("main", "m1"); ends("two", "h2");
  assert.deepEqual([told, helpers.busy()], [[], ["main"]]); ends("nested", "n1"); assert.deepEqual([told.splice(0), helpers.busy()], [["main false"], []]);
  // Whose it is may be told only once it is at work; one that nobody named is nobody's.
  begins("late", "l1"); begins("nobody-knows", "x1"); assert.deepEqual(told, []); spawns("other", "late"); assert.deepEqual(told.splice(0), ["other true"]);
  begins("one", "h3"); assert.deepEqual(told.splice(0), ["main true"]);
  // The engine is gone: with it all that was at work.
  helpers.clear(); assert.deepEqual([told.sort(), helpers.busy()], [["main false", "other false"], []]);
});

test("stopped by themselves: with no Turn beside them each that gets going later too; beside a Turn only those at work now, and it goes on", async () => {
  const { helpers, asked, refuses, begins, ends, opens } = engine({ refuses: ["two"] });
  begins("main", "m1"); opens("main", "one"); opens("main", "two"); opens("main", "three"); begins("one", "h1"); begins("two", "h2"); begins("other", "o1"); opens("other", "theirs"); begins("theirs", "t1");
  const over = helpers.stopNow("main"); await new Promise(done => setImmediate(done));
  assert.deepEqual([[...asked].sort(), over()], [["one/h1", "two/h2"], false], "one of them is at work still");
  // What the Turn begins from now on is wanted, also by the same helper, and is not waited for.
  begins("one", "h3"); begins("three", "h4"); await Promise.resolve(); assert.equal(asked.length, 2); ends("two", "h2"); assert.deepEqual([over(), helpers.busy()], [true, ["other", "main"]]);
  ends("main", "m1"); refuses.clear(); asked.length = 0; const all = helpers.stopNow("main"); begins("two", "h5"); await Promise.resolve();
  assert.deepEqual([[...asked].sort(), all(), helpers.busy()], [["one/h3", "three/h4", "two/h5"], true, ["other"]]);
  assert.equal(helpers.stopNow("main")(), true, "none is at work");
});
