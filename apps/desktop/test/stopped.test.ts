import assert from "node:assert/strict";
import test from "node:test";
import { recoveryHold } from "@evoloop/contracts/session-messages";
import { requestHandler } from "../src/main/requests";
import { stopLine, stopState } from "../src/renderer/pages/agent/stop";
import { serviceWords } from "../src/renderer/pages/agent/words";
import type { ResourceTypes } from "../src/shared/resources";
import { stateOfStop } from "../src/shared/waiting";
import { turn, minute, uuid } from "./fixture/service";
import { client, see, seeChat, service, signedIn, tempDir } from "./fixture/setup";

for (const code of ["RECOVERY_BLOCKED", "RECOVERY_IN_PROGRESS"]) test(`said straight in just as the Session stopped (${code}): the words wait in the queue instead`, async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200), target = { sessionKey: `owned:${sessionId}` as const };
  from.chats.set(target.sessionKey, { native: [], pending: [], turns: [turn("t", "completed", minute(1))] });
  const spaceId = await signedIn(app, from), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  from.direct = { mode: "start", expectedTurnId: null };
  from.refuse = { status: 409, code };
  await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "停住时说的", whenBusy: "interject" });
  await chat.until(() => from.written.some(item => item.path === "/api/commands" && item.body.content === "停住时说的"), "queued");
  assert.equal(from.written.length, 1);
});

test("quota or login paused: there is nothing to release, and the words about a stop are the service's", () => {
  assert.equal(stopState("PROVIDER_HELD", null, true), "provider");
  // Offered only on the service's word that it would do something: not for one it says no to, nor when that word could not be read.
  assert.equal(stopState("RECOVERY_IN_PROGRESS", null, true, false), "unreleasable");
  assert.equal(stopState(null, null, true), "unreleasable");
  assert.equal(stopState("RECOVERY_BLOCKED", null, true, true), "ready");
  assert.equal(stopState("RECOVERY_BLOCKED", null, false, true), "unpermitted");
  assert.equal(stopState(null, "unknown", true), "stuck");
  assert.equal(stopLine("开发", "ready", "模型服务一时没有容量，会话暂停着，会自动恢复。", false, "放行后就能接着发话。"), "开发：模型服务一时没有容量，会话暂停着，会自动恢复。放行后就能接着发话。");
  assert.equal(stopLine("开发", "provider", "模型额度用完了，会话停着，要先等额度恢复。", false, ""), "开发：模型额度用完了，会话停着，要先等额度恢复。现在发的话先排着。");
  assert.equal(stopLine("开发", "ready", null, false, "放行后就能接着发话。"), "开发停住了。放行后就能接着发话。");
});

test("the Task a Session stopped in is the one of the Run that closed the gate, or the one the words were about; not read, the stop is there all the same", async t => {
  const sessionId = uuid(200);
  for (const [causeKind, record, task] of [["run", { taskId: uuid(7) }, uuid(7)], ["message", { message: { context: { taskId: uuid(8), taskRevisionId: uuid(9) } } }, uuid(8)], ["message", { message: { context: null } }, null], ["execution_profile", null, null], ["run", null, undefined]] as const) {
    const from = await service(t), app = client(t, tempDir(t));
    from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeKind, causeId: uuid(1), causeState: "failed", version: 1 } } }
      : record && path === (causeKind === "run" ? `/runtime/runs/${uuid(1)}` : `/session-messages/${uuid(1)}`) ? { status: 200, body: record } : null;
    const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
    await read.until(item => !!item.data?.gate);
    assert.equal(read.last!.data!.causeTaskId, task, causeKind);
  }
});

test("the Task it stopped in could not be read: not read is not none, and it is asked for again by itself, also by a client opened later on what one before it kept", async t => {
  const from = await service(t), dir = tempDir(t), sessionId = uuid(200), ref = { name: "recovery", id: sessionId } as const, down = { status: 503, body: { code: "UNAVAILABLE", message: "正在重启。" } };
  const asked: number[] = []; let up = false;
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeKind: "run", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path === `/runtime/runs/${uuid(1)}` ? (asked.push(Date.now()), up ? { status: 200, body: { taskId: uuid(7) } } : down) : null;
  const first = client(t, dir), spaceId = await signedIn(first, from), read = see<ResourceTypes["recovery"]>(first, spaceId, ref);
  await read.until(item => !!item.data?.gate);
  assert.equal("causeTaskId" in read.last!.data!, false, "not read is left out, and is not null");
  await read.until(() => asked.length >= 3, "asked again without anything happening");
  first.stop(); asked.length = 0;
  // Opened again, with nothing having happened meanwhile: what is kept has no Task in it, as what a client from before this wrote has none.
  const second = client(t, dir); await second.start();
  const again = see<ResourceTypes["recovery"]>(second, spaceId, ref);
  assert.equal(again.last!.data!.gate!.phase, "blocked", "what was kept is shown meanwhile");
  // Longer and longer in between while it does not come (20 ms first, twice that each time), and not once more when it did.
  await again.until(() => asked.length >= 5, "asked for by the one opened later");
  assert.ok(asked[4]! - asked[3]! >= 150, JSON.stringify(asked));
  up = true; await again.until(item => item.data?.causeTaskId === uuid(7), "read by the one opened later");
  const enough = asked.length; await new Promise(done => setTimeout(done, 500));
  assert.equal(asked.length, enough);
});

test("released while what is known of the stop was being read: read again at once, and not when the Task that is missing is asked for next", async t => {
  const from = await service(t), sessionId = uuid(200), run = `/runtime/runs/${uuid(1)}`, app = client(t, tempDir(t), undefined, { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, againMs: 4000, link: { firstWaitMs: 20 } } });
  let phase = "blocked", asked = 0, release = () => undefined as void;
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase, causeKind: "run", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path === run ? (asked += 1, { status: 503, body: { code: "UNAVAILABLE", message: "正在重启。" } }) : null;
  const changed = (state: string) => from.emit({ kind: "session.state", sessionId, seatId: null, state } as never);
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => !!item.data?.gate && item.freshness === "current");
  from.hold.set(run, new Promise(done => { release = done; }));
  changed("blocked"); await read.until(() => from.requests.filter(path => path.endsWith(run)).length === 2, "being read once more");
  const heard = read.all.length; phase = "open"; changed("idle"); await read.until(() => read.all.length > heard, "told of it");
  from.hold.clear(); release();
  await read.until(item => item.data?.gate?.phase === "open", "what came while it was read");
  assert.equal(asked, 2);
});

test("the connection went before the Task that is missing was asked for again: it is asked for when it is back", async t => {
  const from = await service(t), sessionId = uuid(200), app = client(t, tempDir(t), undefined, { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, againMs: 100, link: { firstWaitMs: 20 } } });
  let up = false;
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeKind: "run", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path === `/runtime/runs/${uuid(1)}` ? up ? { status: 200, body: { taskId: uuid(7) } } : { status: 503, body: { code: "UNAVAILABLE", message: "正在重启。" } } : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => !!item.data?.gate && item.freshness === "current");
  from.broken.set("/events/stream", { status: 503, code: "UNAVAILABLE" }); from.drop();
  await read.until(item => item.freshness === "saved", "no connection");
  await new Promise(done => setTimeout(done, 500)); // The time of the next try goes by.
  up = true; from.broken.clear();
  await read.until(item => item.data?.causeTaskId === uuid(7), "asked for with the connection back");
});

test("why a Session is held comes from the service, beside what the record of the stop says", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let code = "PROVIDER_HELD", busy = 2, canRelease: boolean | undefined;
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path === `/sessions/${sessionId}/direct-input-capability` ? { status: 200, body: { available: false, mode: null, expectedTurnId: null, reasonCode: busy-- > 0 ? "SESSION_INPUT_BUSY" : code, detail: "模型额度用完了。", observedAt: minute(1), ...canRelease === undefined ? {} : { canRelease } } } : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => !!item.data?.gate);
  assert.deepEqual(read.last!.data!.hold, { code: "PROVIDER_HELD", reason: "模型额度用完了。", canRelease: null });
  // The service's word travels with whatever code it gives.
  code = "A_NEW_CODE"; canRelease = true;
  from.emit({ kind: "session.state", sessionId, seatId: null, state: "blocked" } as never);
  await read.until(item => item.data?.hold?.canRelease === true, "offered");
  canRelease = undefined;
  // Anything else the service says to such words is not a reason the Session is held.
  code = "DIRECT_GRANT_MISSING";
  from.emit({ kind: "session.state", sessionId, seatId: null, state: "blocked" } as never);
  await read.until(item => item.data?.hold === null, "no hold");
});

test("a reason that could not be read is asked for again by itself", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let asked = 0;
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path !== `/sessions/${sessionId}/direct-input-capability` ? null
    : ++asked < 3 ? { status: 503, body: { code: "UNAVAILABLE", message: "正在重启。" } }
    : { status: 200, body: { available: false, mode: null, expectedTurnId: null, reasonCode: "RECOVERY_BLOCKED", detail: "会话停住了。", observedAt: minute(1), canRelease: true } };
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => item.data?.hold?.canRelease === true, "read again without anything happening");
});

test("while the runtime is not ready the reason is not known yet, and is asked for again", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let asked = 0;
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path !== `/sessions/${sessionId}/direct-input-capability` ? null
    : { status: 200, body: { available: false, mode: null, expectedTurnId: null, observedAt: minute(1),
      ...++asked < 3 ? { reasonCode: "NATIVE_UNAVAILABLE" } : { reasonCode: "RECOVERY_BLOCKED", detail: "会话停住了。", canRelease: true } } };
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => item.data?.hold?.canRelease === true, "read again without anything happening");
});

test("a service that does not say whether it can be released is told apart from one that says it cannot", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path === `/sessions/${sessionId}/direct-input-capability` ? { status: 200, body: { available: false, mode: null, expectedTurnId: null, observedAt: minute(1), reasonCode: "RECOVERY_BLOCKED", detail: "会话停住了。" } } : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => !!item.data?.hold, "read");
  assert.equal(read.last!.data!.hold!.canRelease, null);
});

test("a stop of one's own waits for words and not for a release", () => {
  const known = { gate: { phase: "blocked", causeState: "failed" }, hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了，要放行。", canRelease: true }, onWords: true } as
    unknown as ResourceTypes["recovery"];
  assert.equal(stateOfStop(known, true), "words");
  assert.equal(stateOfStop({ ...known, gate: { phase: "message_pending" } as never }, true), "ready");
  assert.equal(stopLine("它", "words", null, false, ""), "你让它停下了，说一句就接着做。");
  assert.equal(stopLine("开发", "words", null, false, "先前排着的 2 句会先送过去。"), "你让开发停下了，说一句就接着做。先前排着的 2 句会先送过去。");
});

test("an agent's own name is not said twice", () => {
  assert.equal(stopLine("它", "ready", "它停住了，要你点“让它接着做”。", false, ""), "它停住了，要你点“让它接着做”。");
  assert.equal(stopLine("开发", "unreleasable", "它正在恢复。", false, ""), "开发正在恢复。现在发的话先排着。");
  assert.equal(stopLine("它", "provider", "模型额度用完了。", false, ""), "模型额度用完了。现在发的话先排着。");
});

test("whether words set it going is the service's to say", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let yours = false;
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery`
    ? { status: 200, body: { gate: { phase: "blocked", causeId: uuid(1), causeState: "failed", version: 1 }, resumesOnYourWords: yours } }
    : path === `/sessions/${sessionId}/direct-input-capability` ? { status: 200, body: { available: false, mode: null, expectedTurnId: null, reasonCode: "RECOVERY_BLOCKED", canRelease: true, observedAt: new Date().toISOString() } }
    : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => !!item.data?.gate);
  assert.equal(read.last!.data!.onWords, undefined);
  yours = true;
  from.emit({ kind: "session.state", sessionId, seatId: null, state: "blocked" } as never);
  await read.until(item => item.data?.onWords === true, "words");
});

test("that the service would refuse this reader's stop is passed on, and nothing is said where it would not", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let mayInterrupt: boolean | undefined = false;
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: null, mayInterrupt } } : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => item.data?.mayInterrupt === false, "refused");
  mayInterrupt = true;
  from.emit({ kind: "session.state", sessionId, seatId: null, state: "working" } as never);
  await read.until(item => !!item.data && item.data.mayInterrupt === undefined, "allowed");
});

test("whatever the service says of a stop that a button ends is said in the person's words, and says why it stopped", () => {
  for (const [why, gate] of [["额度", { failureCategory: "quota_exhausted" }], ["登录", { failureCategory: "authentication_failed" }], ["没有容量", { failureCategory: "rate_limited", roomOverdue: true }]] as const) {
    const hold = recoveryHold({ phase: "blocked", ...gate })!, said = serviceWords(hold.code, hold.reason);
    assert.ok(hold.canRelease); assert.match(said, new RegExp(`它上次因.*${why}.*要你点“.+”。`)); assert.doesNotMatch(said, /会话|放行/);
  }
});
