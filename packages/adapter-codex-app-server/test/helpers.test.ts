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

test("which command a helper runs now is told in one line without credentials, and none once it is over", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const { helpers, begins, ends, opens } = engine(), now = () => helpers.of("main")[0]!.runs;
  const runs = (id: string, command: string, status?: string, threadId = "one") => helpers.notice(status ? "item/completed" : "item/started", { threadId, turnId: "t", item: { type: "commandExecution", id, command, status, durationMs: null } });
  begins("main", "m1"); opens("main", "one"); begins("one", "h1"); assert.equal(now(), null);
  runs("a", `/bin/zsh -lc 'API_KEY=${"a1".repeat(12)} npm test\n'`); assert.deepEqual(now(), { command: "[redacted] npm test", startedAt: 100_000 });
  // Beside another it is the one begun last; then the other again.
  t.mock.timers.setTime(101_000); runs("b", "ls"); assert.deepEqual(now(), { command: "ls", startedAt: 101_000 });
  runs("b", "ls", "completed"); assert.equal(now()!.startedAt, 100_000);
  opens("one", "nested"); begins("nested", "n1"); runs("c", "pwd", undefined, "nested"); assert.equal(now()!.startedAt, 100_000, "that of its own helper is not its");
  runs("a", "x", "completed"); assert.equal(now(), null);
  runs("d", "sleep 9"); ends("one", "h1"); assert.equal(now(), null);
});

test("a Session is told of whenever a helper of its own begins or is over, and when the last of all is", () => {
  const { helpers, told, begins, ends, opens, spawns } = engine();
  begins("main", "m1"); assert.deepEqual([told, helpers.busy()], [[], []], "its own Turn is none");
  opens("main", "one"); assert.deepEqual(told, [], "opened, and not at work yet"); begins("one", "h1"); assert.deepEqual(told.splice(0), ["main true"]);
  // Of one that a helper opened only when it is the last at work.
  opens("main", "two"); begins("two", "h2"); opens("one", "nested"); begins("nested", "n1"); ends("one", "h1"); ends("main", "m1"); ends("two", "h2");
  assert.deepEqual([told.splice(0), helpers.busy()], [["main true", "main true", "main true"], ["main"]]); ends("nested", "n1"); assert.deepEqual([told.splice(0), helpers.busy()], [["main false"], []]);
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

test("each helper: what it was given to do, how it went, and whether its Session's model has had that before it", () => {
  const { helpers, begins, ends, opens, says } = engine(), given = (helper: string, ...words: string[]) => says(helper, { type: "userMessage", content: words.map(text => ({ type: "text", text })) });
  const seen = (threadId = "main") => helpers.of(threadId).map(one => [one.id, one.asked, one.state, one.unread]);
  /** The model used a tool, and what it says next it says with the result of that, and with all that ended before it. */
  const goesOn = (threadId = "main") => { says(threadId, { type: "commandExecution", id: "c" }); says(threadId, { type: "agentMessage", id: "a" }); };
  begins("main", "m1"); opens("main", "one"); begins("one", "h1"); given("one", "看小屏", "只看不改"); given("one", "还有一句");
  opens("main", "two"); begins("two", "h2"); opens("one", "nested"); begins("nested", "n1"); begins("other", "o1");
  assert.deepEqual([seen(), seen("other")], [[["one", "看小屏\n只看不改", "working", false], ["two", null, "working", false]], []], "its own, not theirs");
  says("main", { type: "agentMessage", id: "a" }); ends("one", "h1"); says("main", { type: "agentMessage", id: "b" });
  assert.deepEqual(seen()[0]!.slice(2), ["done", true], "the model spoke on without asking anything");
  goesOn(); assert.deepEqual(seen()[0]!.slice(2), ["done", false]); assert.equal(seen()[1]![3], false);
  ends("main", "m1"); helpers.notice("turn/completed", { threadId: "two", turn: { id: "h2", status: "failed", error: { message: "没有额度" } } });
  assert.deepEqual(helpers.of("main").map(one => [one.state, one.unread, one.problem, one.endedAt! >= one.startedAt]), [["done", false, null, true], ["failed", true, "没有额度", true]]);
  // Its next Turn has them all before it. With one at work they stay named, else they are gone.
  begins("two", "h3"); given("two", "再来一次"); begins("main", "m2"); assert.deepEqual(seen(), [["one", "看小屏\n只看不改", "done", false], ["two", "再来一次", "working", false]]);
  ends("two", "h3"); ends("main", "m2"); assert.equal(seen()[1]![3], true); ends("nested", "n1"); begins("main", "m3"); assert.deepEqual(seen(), []);
});

test("one told to stop is known by that, also when it would not; one the Session ended itself is not, and with the engine they fail", async () => {
  const { helpers, refuses, begins, ends, opens } = engine({ refuses: ["two"] }), seen = () => helpers.of("main").map(one => [one.id, one.state, one.rested]);
  begins("main", "m1"); for (const [index, id] of ["one", "two", "three"].entries()) { opens("main", id); begins(id, `h${index}`); }
  helpers.notice("turn/completed", { threadId: "three", turn: { id: "h2", status: "interrupted" } });
  helpers.stopNow("main"); await new Promise(done => setImmediate(done)); ends("two", "h1");
  assert.deepEqual(seen(), [["one", "stopped", true], ["two", "done", true], ["three", "stopped", false]]);
  refuses.clear(); ends("main", "m1"); begins("main", "m2"); opens("main", "four"); begins("four", "h9"); helpers.clear(); assert.deepEqual(seen(), [["four", "failed", false]]);
  assert.equal(helpers.of("main")[0]!.problem, "引擎断了");
});

test("a stop also holds for one that is over, when only its own helper is at work; beside a Turn it does not", async () => {
  const { helpers, asked, begins, ends, opens } = engine(), seen = () => helpers.of("main").map(one => [one.id, one.unread, one.rested]);
  begins("main", "m1"); opens("main", "one"); begins("one", "h1"); opens("one", "nested"); begins("nested", "n1"); ends("one", "h1");
  helpers.stopNow("main"); await Promise.resolve(); assert.deepEqual([asked, seen()], [["nested/n1"], [["one", true, false]]]);
  ends("main", "m1"); begins("nested", "n2"); helpers.stopNow("main"); await Promise.resolve();
  assert.deepEqual([asked, seen()], [["nested/n1", "nested/n2"], [["one", true, true]]]);
});

test("one its Session waited for is no news to it, also when its end is told after that of the wait; its next piece of work is", () => {
  const { helpers, begins, ends, opens, says } = engine(), unread = () => helpers.of("main").map(one => [one.id, one.unread]);
  const waited = (states: Record<string, string>) => says("main", { type: "collabAgentToolCall", tool: "wait", senderThreadId: "main", receiverThreadIds: Object.keys(states), agentsStates: Object.fromEntries(Object.entries(states).map(([id, status]) => [id, { status, message: null }])) });
  begins("main", "m1"); for (const id of ["one", "two"]) { opens("main", id); begins(id, `${id}-1`); }
  waited({ one: "completed", two: "running" }); ends("one", "one-1"); says("main", { type: "agentMessage", id: "a" }); ends("two", "two-1");
  assert.deepEqual(unread(), [["one", false], ["two", true]]);
  begins("one", "one-2"); ends("one", "one-2"); says("main", { type: "agentMessage", id: "b" }); assert.deepEqual(unread(), [["one", true], ["two", true]]);
});

test("what its Session's model says once it was asked anew it says with the helpers that ended before that in front of it, whether or not it used a tool", () => {
  const { helpers, begins, ends, opens, says } = engine(), unread = () => helpers.of("main").map(one => one.unread);
  /** As the engine tells it: the end of a request, and what the model is heard to do in one. */
  let used = 0; const told = (threadId = "main") => helpers.notice("thread/tokenUsage/updated", { threadId, turnId: "t", tokenUsage: { total: { totalTokens: used } } }), asked = (threadId?: string) => { used += 1; told(threadId); };
  const part = (state: "started" | "completed", type: string, phase?: string) => helpers.notice(`item/${state}`, { threadId: "main", turnId: "m1", item: { type, id: type, phase } });
  told(); begins("main", "m1"); opens("main", "one"); begins("one", "h1"); opens("main", "two"); begins("two", "h2"); asked();
  // It thinks while the first ends; what it goes on to say then was asked for before.
  part("started", "reasoning"); ends("one", "h1"); says("main", { type: "subAgentActivity", kind: "completed", agentThreadId: "one", id: "x" }); part("completed", "reasoning");
  part("started", "agentMessage"); assert.deepEqual(unread(), [true, false]);
  asked("one"); asked("elsewhere"); part("started", "reasoning"); assert.deepEqual(unread(), [true, false], "that of another Thread says nothing");
  asked(); ends("two", "h2"); part("started", "reasoning"); assert.deepEqual(unread(), [false, true], "the second ended after it was asked");
  // Its last words were under way: the Turn ends, and nobody was asked anew.
  part("started", "agentMessage"); part("completed", "agentMessage"); asked(); ends("main", "m1"); assert.deepEqual(unread(), [false, true]);
  // Nothing more was used. The engine cut it short after a thought, or a remark on the way, for what a helper had answered: it is in front of it then.
  for (const [type, phase] of [["reasoning"], ["agentMessage", "commentary"]] as const) {
    begins("main", "m1"); begins("one", "h3"); asked(); part("started", type, phase); ends("one", "h3"); part("completed", type, phase); told(); assert.equal(unread()[0], true);
    part("started", "agentMessage", "final_answer"); assert.equal(unread()[0], false, type); ends("main", "m1");
  }
  // The connection broke: the same is asked again, and what the helper answered is not in it. Nor does a remark of before that say so.
  begins("main", "m1"); begins("one", "h4"); asked(); part("started", "agentMessage", "commentary"); part("completed", "agentMessage", "commentary"); ends("one", "h4"); told();
  part("started", "agentMessage", "final_answer"); assert.equal(unread()[0], true); part("completed", "agentMessage", "final_answer"); told(); ends("main", "m1"); assert.equal(unread()[0], true);
});

test("neither what it was given nor why it failed is told with a credential in it", () => {
  const { helpers, begins, opens, says } = engine(), key = `sk-${"a1".repeat(12)}`;
  begins("main", "m1"); opens("main", "one"); begins("one", "h1"); says("one", { type: "userMessage", content: [{ type: "text", text: `用 API_KEY=${key} 试一次` }] });
  helpers.notice("turn/completed", { threadId: "one", turn: { id: "h1", status: "failed", error: { message: `${"长".repeat(390)} Bearer ${key}` } } });
  const [one] = helpers.of("main"); assert.match(one!.asked!, /试一次/); assert.ok(one!.problem!.length <= 400); assert.doesNotMatch(JSON.stringify(one), /sk-|a1a1|Bearer/);
});
