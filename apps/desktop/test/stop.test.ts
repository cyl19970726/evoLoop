/** Stopping what a Session is doing: one press, whatever stage the words being answered are at. */
import assert from "node:assert/strict";
import test from "node:test";
import { requestHandler } from "../src/main/requests";
import { stoppedWords } from "../src/renderer/pages/agent/rows";
import { uuid } from "./fixture/service";
import { client, service, signedIn, tempDir } from "./fixture/setup";

const session = uuid(800), message = uuid(801), processing = uuid(802), run = uuid(803);
const until = async (done: () => boolean) => { for (let turn = 0; !done(); turn++) { assert.ok(turn < 200, "waited in vain"); await new Promise(next => setTimeout(next, 25)); } };

/**
 * The messages of the Session, newest first, as each look finds them, in turn; the last one stays. A look begins with the first page or with one
 * message read by its own id, which is there also when no list has it. `took` says what was read. `runs`: the Task's run as each reading finds it.
 */
async function faraway(t: test.TestContext, readings: object[][], current: object | null = null, runs: Array<[state: string, turn: string | null]> = []) {
  const from = await service(t), took: string[] = [];
  let read = 0, ran = 0, now: ReturnType<typeof item>[] = [], version = 7;
  const look = () => { now = readings[Math.min(read++, readings.length - 1)] as typeof now; };
  from.routes = (method, path, _body, query) => {
    if (method === "GET" && path === `/session-work/${encodeURIComponent(`owned:${session}`)}/messages`) {
      const limit = Number(query!.get("limit")), cursor = query!.get("cursor");
      if (!cursor) look();
      const start = cursor ? Number(cursor) : 0;
      took.push(`page ${start}`);
      return { status: 200, body: { items: now.slice(start, start + limit), nextCursor: start + limit < now.length ? String(start + limit) : null } };
    }
    if (method === "GET" && path === "/work-board") return { status: 200, body: { sessions: [{ sessionId: session, state: "ready", current, queue: [], queuedMessages: 1, health: { recoveryGate: "open" } }] } };
    if (method === "GET" && path === `/runtime/runs/${run}`) {
      const [state, nativeTurnId] = runs[Math.min(ran++, runs.length - 1)]!;
      return { status: 200, body: { id: run, state, nativeTurnId } };
    }
    const id = /^\/session-messages\/(.+)$/.exec(path)?.[1];
    if (method !== "GET" || !id) return null;
    if (!now.some(one => one.processing?.state === "running")) look();
    took.push(id);
    const found = now.find(one => one.id === id) ?? (readings.flat() as typeof now).findLast(one => one.id === id && one.processing) ?? running;
    // Its record has moved on each time it is read.
    return { status: 200, body: { message: { ...found, version: version - 3 }, processing: found.processing && { ...found.processing, version: version++ } } };
  };
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  await until(() => app.opened(spaceId)!.engine.link.view.state === "online");
  const stop = (more: object = {}) => ask("turn.stop", { spaceId, sessionId: session, ...more }) as Promise<{ ok: boolean; value?: { turnId: string | null; runId?: string }; error?: { code: string } }>;
  const commands = () => from.written.filter(item => item.path === "/api/commands").map(item => item.body);
  return { from, stop, commands, took };
}
const item = (state: string, more: object | null, messageState = "processing") => ({ id: message, state: messageState, version: 4, processing: more && { id: processing, state, version: 7, ...more } });
const running = item("running", { nativeTurnId: "turn-1" });

test("the running turn is interrupted with what the service needs to know it is that one", async t => {
  const far = await faraway(t, [[running]]);
  assert.deepEqual((await far.stop()).value, { turnId: "turn-1" });
  const [sent, ...rest] = far.commands();
  assert.equal(rest.length, 0);
  assert.deepEqual({ ...sent, operationId: null, projectId: null, reason: null }, { type: "session.message.interrupt", operationId: null, projectId: null, reason: null,
    messageId: message, sessionId: session, processingId: processing, nativeTurnId: "turn-1", expectedMessageVersion: 4, expectedProcessingVersion: 7 });
});

test("pressed before the turn has begun, it waits for the turn and stops that", async t => {
  const far = await faraway(t, [[item("", null, "queued")], [item("dispatching", { nativeTurnId: null })], [running]]);
  assert.deepEqual((await far.stop()).value, { turnId: "turn-1" });
  assert.equal(far.commands().length, 1);
});

test("asked once already, it is not asked again", async t => {
  const far = await faraway(t, [[item("running", { nativeTurnId: "turn-1", interruptOperationId: uuid(9) })]]);
  assert.deepEqual((await far.stop()).value, { turnId: "turn-1" });
  assert.equal(far.commands().length, 0);
});

test("a version that moved on is read again, once it is stopped it is said so", async t => {
  const far = await faraway(t, [[running]]);
  far.from.refuse = { status: 409, code: "VERSION_CONFLICT" };
  assert.deepEqual((await far.stop()).value, { turnId: "turn-1" });
  // The stand-in writes down what it took: the refused one is gone from it, the one sent again is there, with what the record had become.
  assert.equal(far.from.refuse, null);
  assert.deepEqual(far.commands().map(body => [body.expectedMessageVersion, body.expectedProcessingVersion]), [[5, 8]]);
});

test("with nothing being answered there is nothing to send", async t => {
  const far = await faraway(t, [[item("completed", { nativeTurnId: "turn-1" }, "replied")]]);
  assert.deepEqual((await far.stop()).value, { turnId: null });
  assert.equal(far.commands().length, 0);
});

test("the Turn the person saw has ended: the one begun since is left alone", async t => {
  const next = { ...item("running", { nativeTurnId: "turn-2" }), id: uuid(804) };
  for (const items of [[next], [item("completed", { nativeTurnId: "turn-1" }, "replied"), next], [item("", null, "queued"), item("completed", { nativeTurnId: "turn-1" }, "replied")]]) {
    const far = await faraway(t, [items, [next]]);
    assert.equal((await far.stop({ turnId: "turn-1" })).error?.code, "TURN_ENDED");
    assert.equal(far.commands().length, 0);
  }
  const far = await faraway(t, [[running]]);
  assert.deepEqual((await far.stop({ turnId: "turn-1" })).value, { turnId: "turn-1" });
});

const waiting = (n: number, state = "queued") => ({ ...item("", null, state), id: uuid(900 + n) });
const many = (count: number, state?: string) => Array.from({ length: count }, (_, n) => waiting(n, state));

test("however many words wait behind the one being answered, that one is found and stopped", async t => {
  // What was withdrawn, or was put into this very Turn, stands before it as well.
  for (const [say, before] of [["21 waiting", many(21)], ["two pages", many(120)], ["withdrawn", many(60, "cancelled")], ["put in", many(60, "completed_without_reply")]] as const) for (const more of [{}, { turnId: "turn-1" }]) {
    const far = await faraway(t, [[...before, running]]);
    assert.deepEqual((await far.stop(more)).value, { turnId: "turn-1" }, say);
    assert.deepEqual(far.commands().map(body => [body.messageId, body.nativeTurnId]), [[message, "turn-1"]], say);
  }
});

test("pressed between two Turns with many waiting: the oldest of them is next, and that is the one stopped", async t => {
  const behind = many(60), quiet = [...behind, item("", null, "queued")];
  const far = await faraway(t, [quiet, quiet, [...behind, item("dispatching", { nativeTurnId: null })], [...behind, running]]);
  assert.deepEqual((await far.stop()).value, { turnId: "turn-1" });
  assert.deepEqual(far.commands().map(body => body.messageId), [message]);
  // The whole list is gone through once: after that only the one that is next is asked about.
  assert.deepEqual(far.took.filter(one => one.startsWith("page")), ["page 0", "page 50"]);
});

test("the one that was next is withdrawn: another one is, and that is stopped", async t => {
  const other = { ...running, id: uuid(950), processing: { ...running.processing, nativeTurnId: "turn-9" } };
  const far = await faraway(t, [[waiting(1), item("", null, "queued")], [waiting(1), item("", null, "cancelled")], [other, item("", null, "cancelled")]]);
  assert.deepEqual((await far.stop()).value, { turnId: "turn-9" });
  assert.deepEqual(far.commands().map(body => body.messageId), [uuid(950)]);
});

test("the oldest waiting does not go and holds nobody up: the one that went past it is stopped", async t => {
  const held = item("", null, "queued"), past = { ...running, id: uuid(951), processing: { ...running.processing, nativeTurnId: "turn-5" } };
  const far = await faraway(t, [[held], [past, held]]);
  assert.deepEqual((await far.stop()).value, { turnId: "turn-5" });
});

test("the one that was next has come and gone: what follows it is left alone", async t => {
  const far = await faraway(t, [[waiting(1), item("", null, "queued")], [waiting(1), item("completed", { nativeTurnId: "turn-1" }, "replied")]]);
  assert.equal((await far.stop()).error?.code, "TURN_ENDED");
  assert.equal(far.commands().length, 0);
  // What became of it nobody knows: that is not said to be an end.
  const lost = await faraway(t, [[item("", null, "queued")], [item("unknown", { nativeTurnId: null }, "unknown")]]);
  assert.deepEqual((await lost.stop()).value, { turnId: null });
});

test("a Task's run is stopped as a run", async t => {
  const far = await faraway(t, [[]]);
  assert.equal((await far.stop({ runId: run })).ok, true);
  assert.deepEqual(far.commands().map(body => [body.type, body.runId]), [["runtime.run.interrupt", run]]);
});

test("a Task's run that began while the conversation was open does not say that it is one: it is stopped all the same", async t => {
  const now = { kind: "run", id: run, startedAt: "2026-01-01T00:00:00.000Z" }, waits = Array.from({ length: 60 }, (_, n) => ({ ...item("", null, "queued"), id: uuid(900 + n) }));
  // Also with words waiting behind it: they are not what is being done, and their turn is not waited for.
  for (const behind of [[], waits]) {
    const far = await faraway(t, [behind], now, [["running", "turn-9"]]);
    assert.deepEqual((await far.stop({ turnId: "turn-9" })).value, { turnId: null, runId: run });
    assert.deepEqual(far.commands().map(body => [body.type, body.runId]), [["runtime.run.interrupt", run]]);
  }
  // The page is told of a Turn before the run's record names it: not known yet is not another one.
  const early = await faraway(t, [[]], now, [["dispatching", null], ["dispatching", null], ["running", "turn-9"]]);
  assert.deepEqual((await early.stop({ turnId: "turn-9" })).value, { turnId: null, runId: run });
  assert.equal(early.commands().length, 1);
});

test("the Turn the person saw has ended and a Task's run has begun since: that one is left alone", async t => {
  for (const runs of [[["running", "turn-10"]], [["dispatching", null], ["running", "turn-10"]]] as Array<Array<[string, string | null]>>) {
    const far = await faraway(t, [[]], { kind: "run", id: run, startedAt: "2026-01-01T00:00:00.000Z" }, runs);
    assert.equal((await far.stop({ turnId: "turn-9" })).error?.code, "TURN_ENDED");
    assert.equal(far.commands().length, 0);
  }
});

test("pressed while a Task's run is only starting: it waits for that one's Turn, and the words behind it are left to come", async t => {
  const now = { kind: "run", id: run, startedAt: "2026-01-01T00:00:00.000Z" }, behind = item("", null, "queued");
  // The words would begin as soon as they were looked at: they are not what was to be stopped.
  const far = await faraway(t, [[behind], [running]], now, [["requested", null], ["dispatching", null], ["running", "turn-9"]]);
  assert.deepEqual((await far.stop()).value, { turnId: null, runId: run });
  assert.deepEqual(far.commands().map(body => [body.type, body.runId]), [["runtime.run.interrupt", run]]);
  // Over before it could be stopped: that is said, and nothing is stopped in its place.
  const gone = await faraway(t, [[behind], [running]], now, [["dispatching", null], ["failed", null]]);
  assert.equal((await gone.stop()).error?.code, "TURN_ENDED");
  assert.equal(gone.commands().length, 0);
});

test("the board cannot be read: the words being answered are found and stopped without it", async t => {
  const far = await faraway(t, [[{ ...item("", null, "queued"), id: uuid(804) }, running]]);
  far.from.broken.set("/work-board", { status: 500, code: "INTERNAL" });
  assert.deepEqual((await far.stop({ turnId: "turn-1" })).value, { turnId: "turn-1" });
  assert.equal(far.commands().length, 1);
});

/** When it was seen to go in circles. */
const since = "2026-01-01T00:10:00.000Z";
test("asked for whatever it is at now: a Task's run is stopped, and the words waiting behind it are left to come", async t => {
  const far = await faraway(t, [[item("", null, "queued")], [running]], { kind: "run", id: run, startedAt: "2026-01-01T00:00:00.000Z" });
  assert.deepEqual((await far.stop({ current: { since } })).value, { turnId: null, runId: run });
  assert.deepEqual(far.commands().map(body => [body.type, body.runId]), [["runtime.run.interrupt", run]]);
});

test("asked for whatever it is at now: the words it answers are stopped, and not the next ones once those are done", async t => {
  const now = await faraway(t, [[running]], { kind: "message", id: message, startedAt: "2026-01-01T00:00:00.000Z" });
  assert.deepEqual((await now.stop({ current: { since } })).value, { turnId: "turn-1" });
  assert.equal(now.commands().length, 1);
  const next = { ...item("running", { nativeTurnId: "turn-2" }), id: uuid(804) };
  const late = await faraway(t, [[item("completed", { nativeTurnId: "turn-1" }, "replied"), next]], { kind: "input", id: message, startedAt: null });
  assert.equal((await late.stop({ current: { since } })).error?.code, "TURN_ENDED");
  assert.equal(late.commands().length, 0);
});

test("asked for whatever it is at now, and it is at nothing: nothing is stopped, and what is to come is not waited for", async t => {
  const far = await faraway(t, [[item("", null, "queued")], [running]]);
  assert.deepEqual((await far.stop({ current: { since } })).value, { turnId: null });
  assert.equal(far.commands().length, 0);
});

test("asked for whatever it is at now, with more words behind it than one page of them has: it is stopped at once all the same", async t => {
  const behind = Array.from({ length: 20 }, (_, n) => ({ ...item("", null, "queued"), id: uuid(900 + n) })), now = { kind: "message", id: message, startedAt: "2026-01-01T00:00:00.000Z" };
  const far = await faraway(t, [behind], now);
  assert.deepEqual((await far.stop({ current: { since } })).value, { turnId: "turn-1" });
  assert.deepEqual(far.commands().map(body => [body.messageId, body.nativeTurnId]), [[message, "turn-1"]]);
  // Its record moved on in between: read again, and asked with what it is then.
  const moved = await faraway(t, [behind], now);
  moved.from.refuse = { status: 409, code: "VERSION_CONFLICT" };
  assert.deepEqual((await moved.stop({ current: { since } })).value, { turnId: "turn-1" });
  assert.equal(moved.commands().length, 1);
  // Not begun: there is no Turn to name.
  const early = await faraway(t, [[item("dispatching", { nativeTurnId: null })]], now);
  assert.equal((await early.stop({ current: { since } })).error?.code, "TURN_NOT_STARTED");
  assert.equal(early.commands().length, 0);
});

test("pressed again before it has stopped: asked already is as good as asked", async t => {
  const asRun = await faraway(t, [[]], { kind: "run", id: run, startedAt: null });
  asRun.from.refuse = { status: 409, code: "INTERRUPT_ALREADY_REQUESTED" };
  assert.deepEqual((await asRun.stop({ current: { since } })).value, { turnId: null, runId: run });
  const asWords = await faraway(t, [[item("running", { nativeTurnId: "turn-1", interruptOperationId: uuid(9) })]], { kind: "message", id: message, startedAt: null });
  assert.deepEqual((await asWords.stop({ current: { since } })).value, { turnId: "turn-1" });
  assert.equal(asWords.commands().length, 0);
});

test("what it is at now began after what the person saw: that one is over, and nothing is stopped in its place", async t => {
  for (const current of [{ kind: "message", id: message }, { kind: "run", id: run }]) {
    const far = await faraway(t, [[running]], { ...current, startedAt: "2026-01-01T00:20:00.000Z" });
    assert.equal((await far.stop({ current: { since } })).error?.code, "TURN_ENDED", current.kind);
    assert.equal(far.commands().length, 0, current.kind);
  }
});

test("a stop of one's own is said as one's own, not as a failure", () => {
  const stopped = { state: "interrupted" as const, failure: null };
  assert.equal(stoppedWords(stopped).title, "这一轮没做完就中断了");
  assert.deepEqual(stoppedWords(stopped, true), { title: "你让它停下了", next: "说一句，它就接着做。", retry: true });
  // Only a turn that was in fact stopped: one that broke down meanwhile keeps its own reason.
  const broke = { state: "failed" as const, failure: { category: "native_failure" as const, message: "", summary: "x", httpStatus: null, providerCode: null } };
  assert.equal(stoppedWords(broke, true).title, "运行它的程序出错了");
});
