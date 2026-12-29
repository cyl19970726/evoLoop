import assert from "node:assert/strict";
import test from "node:test";
import { recoveryHold } from "@evoloop/contracts/session-messages";
import { requestHandler } from "../src/main/requests";
import { sources } from "../src/main/resources";
import { stopCard, stopState, type Facts, sayHint } from "../src/renderer/pages/agent/stop";
import { cardOf } from "../src/renderer/pages/agent/StopCard";
import { letGoSince, otherAccount } from "../src/renderer/pages/agent/account";
import { serviceWords } from "../src/renderer/pages/agent/words";
import { ownSessionOldModelSpent, type OwnSession } from "@evoloop/contracts/own-sessions";
import type { SessionRecoveryGate } from "@evoloop/contracts/session-recovery";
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

test("which stops a release ends, and which it does not", () => {
  assert.equal(stopState("PROVIDER_HELD", null, true), "provider");
  // Offered only on the service's word that it would do something: not for one it says no to, nor when that word could not be read.
  assert.equal(stopState("RECOVERY_IN_PROGRESS", null, true, false), "unreleasable");
  assert.equal(stopState(null, null, true), "unreleasable");
  assert.equal(stopState("RECOVERY_BLOCKED", null, true, true), "ready");
  assert.equal(stopState("RECOVERY_BLOCKED", null, false, true), "unpermitted");
  assert.equal(stopState(null, "unknown", true), "stuck");
});

// What the card of a stop shows, one case for each row of the table it was decided in.
const facts = (given: Partial<Facts>): Facts => ({ state: "ready", reading: "read", cause: "连不上模型", service: null, own: false, retry: true, next: "这一轮到此结束。", returns: true, elsewhere: null, letGo: false, tries: null, again: null, ...given });

test("a stop of one's own: that it was stopped and no command, and the button says go on", () => {
  assert.deepEqual(stopCard(facts({ state: "words", own: true, cause: "你让它停下了" })), { mark: "amber", title: "你让它停下了", button: "say", line: null });
  assert.deepEqual(stopCard(facts({ state: "words", own: true, cause: null })), { mark: "amber", title: "你让它停下了", button: "say", line: null });
  // Stopped by the person and nothing holds it: the same card.
  assert.deepEqual(stopCard(facts({ state: null, own: true })), { mark: "amber", title: "你让它停下了", button: "say", line: null });
});

test("a stop that needs releasing: why, and the button releases", () => {
  assert.deepEqual(stopCard(facts({})), { mark: "red", title: "连不上模型", button: "release", line: null });
  assert.deepEqual(stopCard(facts({ cause: null })), { mark: "red", title: "停住了", button: "release", line: null });
});

test("quota or login paused: named when the service says which, and never a button; out of quota, when one comes back", () => {
  for (const [pausedFor, title, line] of [["quota", "额度用完了", "充值，或者等额度恢复。恢复了，这里会出现“接着做”"], ["login", "登录失效", null], [undefined, "模型暂停了", null]] as const)
    assert.deepEqual(stopCard(facts({ state: "provider", ...pausedFor && { pausedFor } })), { mark: "red", title, button: null, line });
});

test("out of quota where another account's model can be picked: that one is named first", () => {
  const line = (given: Partial<Facts>) => stopCard(facts({ state: "provider", pausedFor: "quota", elsewhere: "小模型", ...given })).line;
  assert.equal(line({}), "换成“小模型”就能接着做，或等额度恢复。恢复了，这里会出现“接着做”");
  assert.equal(line({ returns: false }), "换成“小模型”就能接着做，或等额度恢复");
  assert.equal(line({ pausedFor: "login" }), null, "a rejected login stops the whole engine, whatever the model");
});

test("whose quota a model uses is said by its name, and only a model of another account helps", () => {
  const model = (model: string, runtime = "codex") => ({ model, name: model, runtime }) as OwnSession["model"];
  const own = (more: Partial<OwnSession> = {}) => ({ state: "open", effort: null, next: null, model: model("one/a"), ...more }) as OwnSession;
  const helps = (session: OwnSession | undefined, ...models: OwnSession["model"][]) => otherAccount(session, models);
  assert.equal(helps(own(), model("one/a"), model("one/b"), model("two/b")), "two/b", "not the one that shares the account, which the menu does not tell");
  assert.equal(helps(own(), model("one/a"), model("one/b")), null, "the same account");
  assert.equal(helps(own(), model("plain")), "plain"); assert.equal(helps(own({ model: model("plain") }), model("other")), null, "without a slash they are all the engine's own");
  assert.equal(helps(own({ model: model("plain") }), model("/odd")), null, "nor is there one before a slash that comes first");
  assert.equal(helps(own(), model("two/b", "claude")), null, "another company takes a new session");
  // Changed and held all the same: that account is spent as well, and going back to the one before is no way out.
  const waits = own({ next: { model: model("two/b"), effort: null } });
  assert.equal(helps(waits, model("one/a"), model("two/b")), null); assert.equal(helps(waits, model("one/a"), model("two/b"), model("three/c")), "three/c");
  // Not where the service would not change it, or has just said that it did not work.
  assert.equal(helps(undefined, model("two/b")), null); assert.equal(otherAccount(own(), undefined), null);
  assert.equal(helps(own({ state: "kept" }), model("two/b")), null);
  const { effort: _, ...older } = own(); assert.equal(helps(older as OwnSession, model("two/b")), null);
  const refused = (code: string | null) => own({ modelRefused: { model: model("two/b"), effort: null, code } });
  assert.equal(helps(refused(ownSessionOldModelSpent), model("two/b"), model("three/c")), null, "the model before has to sum up first, and has no quota for it");
  assert.equal(helps(refused(null), model("two/b")), null); assert.equal(helps(refused(null), model("two/b"), model("three/c")), "three/c");
});

test("once the Session was let go after that stop it can go on, whatever stopped it; before, what would help is said", () => {
  const spent = { state: null, retry: false, cause: "模型额度用完了", next: "要给模型账号充值，或等额度恢复；在那之前再发也会停在这里。" } as const;
  assert.deepEqual(stopCard(facts({ ...spent, letGo: true })), { mark: "red", title: "模型额度用完了", button: "say", line: "可以接着做了。" });
  assert.deepEqual([stopCard(facts(spent)).button, stopCard(facts(spent)).line], [null, spent.next]);
  assert.deepEqual([stopCard(facts({ ...spent, letGo: null })).button, stopCard(facts({ ...spent, letGo: null })).line], [null, null], "neither is said while it is asked");
  assert.equal(stopCard(facts({ state: null, letGo: true })).line, null, "one that could be said again anyhow reads as it did");
  assert.equal(stopCard(facts({ state: "provider", pausedFor: "quota", retry: false, letGo: true })).button, null, "held again, there is nothing to press");
  const open = (updatedAt: string, phase = "open") => ({ phase, updatedAt }) as SessionRecoveryGate;
  assert.equal(letGoSince(open(minute(5)), minute(4)), true); assert.equal(letGoSince(open(minute(3)), minute(4)), false, "open since before: it is not closed yet");
  assert.equal(letGoSince(open(minute(5), "blocked"), minute(4)), false); assert.equal(letGoSince(null, minute(4)), false); assert.equal(letGoSince(undefined, minute(4)), false); assert.equal(letGoSince(open(minute(5)), null), false);
  // From the chat's side.
  const failure = { turn: { id: "t", state: "failed", failure: { category: "quota_exhausted", summary: "", message: null, httpStatus: null, providerCode: null } } } as unknown as Parameters<typeof cardOf>[1];
  const card = (more?: Parameters<typeof cardOf>[5]) => cardOf(null, failure, false, false, "", more);
  assert.deepEqual([card()?.button, card({ letGo: true })?.button, card({ letGo: true })?.line], [null, "say", "可以接着做了。"]);
  const held = { state: "provider", reading: "read", cause: null, service: null, pausedFor: "quota", returns: true } as unknown as Parameters<typeof cardOf>[0];
  assert.match(cardOf(held, failure, false, false, "", { elsewhere: "小模型" })?.line ?? "", /^换成“小模型”就能接着做/); assert.match(cardOf(held, failure, false)?.line ?? "", /^充值/);
});

test("whether words would begin a Turn is the service's to say: a paused account is a no though nothing holds the Session, and one not told of is no yes", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  const able = (reasonCode: string, more: object = {}) => ({ status: 200, body: { available: false, mode: null, expectedTurnId: null, reasonCode, observedAt: new Date().toISOString(), ...more } });
  const ready = able("READY_TO_START", { available: true, mode: "start" });
  let answer = ready, asked = 0, first: string[] = [];
  from.routes = (_method, path) => { if (path !== `/sessions/${sessionId}/direct-input-capability`) return null; asked += 1; const code = first.shift(); return code ? able(code) : answer; };
  const ref = { name: "startable", id: sessionId } as const, spaceId = await signedIn(app, from), read = see<ResourceTypes["startable"]>(app, spaceId, ref);
  await read.until(item => item.data?.can === true);
  const moved = () => from.emit({ kind: "session.state", sessionId, seatId: null, state: "idle" } as never);
  for (const [next, can] of [[able("PROVIDER_HELD"), false], [ready, true], [able("DIRECT_GRANT_MISSING"), false], [ready, true], [able("READY_TO_STEER", { available: true, mode: "steer" }), false], [ready, true]] as const) {
    answer = next; first = ["SESSION_INPUT_BUSY"]; asked = 0; moved();
    await read.until(item => item.freshness === "current" && item.data?.can === can);
    assert.equal(asked, 2, "busy for a moment is asked again, a no is not");
  }
  // Held, then given another model: the first answer is that the engine's Thread is not what it was, and only the next that it can.
  answer = able("PROVIDER_HELD"); first = []; moved();
  await read.until(item => item.freshness === "current" && item.data?.can === false);
  const held = read.all.length;
  answer = ready; first = ["NATIVE_ADMISSION_MISSING"]; moved();
  await read.until(item => item.freshness === "current" && item.data?.can === true);
  assert.deepEqual(read.all.slice(held).filter(item => item.freshness === "current" && item.data?.can !== true), [], "no is never said in between");
  answer = able("DIRECT_GRANT_MISSING"); first = ["SESSION_BUSY", "NATIVE_ADMISSION_UNKNOWN"]; asked = 0; moved();
  await read.until(item => item.freshness === "current" && item.data?.can === false);
  assert.equal(asked, 3);
  assert.deepEqual([null, false, true].map(can => sources.startable.partial!({ can } as never)), [true, false, false], "read with no answer, it is read again");
  // Another Session spends the account and nothing is said of this one: the connection back after a break, or looked at anew, it is asked again whatever is held here.
  answer = ready; moved();
  await read.until(item => item.freshness === "current" && item.data?.can === true);
  answer = able("PROVIDER_HELD"); from.drop();
  await read.until(item => item.freshness === "current" && item.data?.can === false, "asked again once it is back");
  answer = ready; moved();
  await read.until(item => item.freshness === "current" && item.data?.can === true);
  read.leave();
  answer = able("PROVIDER_HELD"); asked = 0;
  const again = see<ResourceTypes["startable"]>(app, spaceId, ref);
  await again.until(item => item.freshness === "current" && asked > 0);
  assert.equal(again.last!.data!.can, false);
});

test("an outcome nobody knows: no button, and what has to be done first", () => {
  // No button is promised where there will be none, or none this person may press.
  assert.equal(stopCard(facts({ state: "provider", pausedFor: "quota", returns: false })).line, "充值，或者等额度恢复");
  assert.deepEqual(stopCard(facts({ state: "stuck" })), { mark: "red", title: "连不上模型", button: null, line: "上一步可能做了一半，要先核对" });
});

test("an old service, or somebody else's to release: the button stands there and says why it cannot be pressed", () => {
  assert.deepEqual(stopCard(facts({ state: "outdated" })).button, { off: "服务版本旧，要先升级" });
  assert.deepEqual(stopCard(facts({ state: "unpermitted" })), { mark: "red", title: "连不上模型", button: { off: "要统筹来点" }, line: null });
});

test("it comes back by itself: only that it is on its way, never that it stopped", () => {
  assert.deepEqual(stopCard(facts({ state: "resuming", service: "模型服务一时没有容量，它暂停着，会自动恢复。" })), { mark: "spin", title: "正在接上", button: null, line: null });
});

test("why it stands not read yet: nothing but the spinner, and after a while what is known", () => {
  assert.deepEqual(stopCard(facts({ state: "unreleasable", reading: "reading" })), { mark: "spin", title: "", button: null, line: null });
  assert.deepEqual(stopCard(facts({ state: "unreleasable", reading: "late" })), { mark: "red", title: "连不上模型", button: null, line: null });
  assert.deepEqual(stopCard(facts({ state: "unreleasable", reading: "late", cause: null })), { mark: "red", title: "停住了", button: null, line: null });
});

test("cannot be released: the service's sentence as it is, also for one an older service does not mark as coming back", () => {
  const service = "模型服务一时没有容量，它暂停着，会自动恢复。";
  assert.deepEqual(stopCard(facts({ state: "unreleasable", service })), { mark: "red", title: "连不上模型", button: null, line: service });
  assert.deepEqual(stopCard(facts({ state: "unreleasable" })), { mark: "red", title: "连不上模型", button: null, line: null });
});

test("nothing holds it and the Turn did not get done: go on beside the reason, or what would help", () => {
  assert.deepEqual(stopCard(facts({ state: null })), { mark: "red", title: "连不上模型", button: "say", line: null });
  assert.deepEqual(stopCard(facts({ state: null, retry: false, cause: "模型额度用完了", next: "要给模型账号充值，或等额度恢复。" })), { mark: "red", title: "模型额度用完了", button: null, line: "要给模型账号充值，或等额度恢复。" });
  // Sent again by itself: which try it was and when the next is, and nothing to press, which would say the same words twice.
  const full = { state: null, cause: "被模型服务限流了" } as const;
  assert.deepEqual(stopCard(facts({ ...full, tries: 2, again: "09:31 再试" })), { mark: "red", title: "被模型服务限流了", button: null, line: "第 2 次没成，09:31 再试" });
  assert.equal(stopCard(facts({ ...full, tries: 2, again: "" })).line, "第 2 次没成", "that time has just passed");
  assert.equal(stopCard(facts({ ...full, tries: null, again: "09:31 再试" })).line, "09:31 再试", "not all of the tries are read");
  assert.deepEqual(stopCard(facts({ ...full, tries: null, again: "" })), { mark: "red", title: "被模型服务限流了", button: null, line: null });
  // No more tries: how many there were, and the button.
  for (const state of [null, "ready"] as const) assert.deepEqual([stopCard(facts({ ...full, state, tries: 13 })).line, stopCard(facts({ ...full, state, tries: 13 })).button], ["试了 13 次都没成", state ? "release" : "say"]);
  assert.equal(stopCard(facts({ ...full, tries: 1 })).line, null, "once is what the title says");
  assert.equal(stopCard(facts({ ...full, state: "unreleasable", reading: "late", tries: 13 })).line, "试了 13 次都没成", "nor is it lost where what holds it was not read");
  assert.deepEqual(stopCard(facts({ state: "released" })), { mark: "red", title: "连不上模型", button: null, line: "可以接着做了，正在按顺序送出。" });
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

test("that somebody stopped it is told of a Run and of a message alike, by what was asked and not by how it ended", async t => {
  const sessionId = uuid(200), run = (more: object) => ["run", "interrupted", { taskId: uuid(7), interruptRequested: false, stopRequestedAt: null, ...more }] as const, message = (interruptOperationId: string | null) => ["message", "failed", { message: { context: null }, processing: { state: "failed", failureCategory: null, interruptOperationId } }] as const;
  // The engine's process went, and the Turn is written down as interrupted all the same: nobody stopped that one.
  for (const [[causeKind, causeState, record], halted] of [[run({}), false], [run({ interruptRequested: true }), true], [run({ stopRequestedAt: "2026-01-01T10:00:00.000Z" }), true], [message(null), false], [message(uuid(9)), true], [["message", "failed", { message: { context: null }, processing: null }], false]] as const) {
    const from = await service(t), app = client(t, tempDir(t));
    from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeKind, causeId: uuid(1), causeState, failureCategory: null, version: 1 } } }
      : path === (causeKind === "run" ? `/runtime/runs/${uuid(1)}` : `/session-messages/${uuid(1)}`) ? { status: 200, body: record } : null;
    const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
    await read.until(item => item.data?.causeTaskId !== undefined); assert.equal(read.last!.data!.halted, halted, JSON.stringify(record));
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

test("whether it comes back by itself, and which pause of the model it is, are carried when the service says, and only then", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let extra: Record<string, unknown> = {};
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path === `/sessions/${sessionId}/direct-input-capability` ? { status: 200, body: { available: false, mode: null, expectedTurnId: null, reasonCode: "PROVIDER_HELD", detail: "模型服务停着。", observedAt: minute(1), canRelease: false, ...extra } } : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  const told = () => from.emit({ kind: "session.state", sessionId, seatId: null, state: "blocked" } as never);
  await read.until(item => !!item.data?.hold);
  assert.deepEqual(read.last!.data!.hold, { code: "PROVIDER_HELD", reason: "模型服务停着。", canRelease: false });
  extra = { recovers: true, pausedFor: "quota" }; told();
  await read.until(item => item.data?.hold?.recovers === true, "both carried");
  assert.equal((read.last!.data!.hold as { pausedFor?: string }).pausedFor, "quota");
  // A word the client does not know is not passed on as one it does.
  extra = { recovers: "soon", pausedFor: "weather" }; told();
  await read.until(item => !!item.data?.hold && !("recovers" in item.data.hold), "neither carried");
  assert.equal("pausedFor" in read.last!.data!.hold!, false);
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
  // What the button does there is say something, never release.
  assert.equal(stopCard(facts({ state: "words", own: true })).button, "say");
  // Stopped from here, before why it is held is read: the card does not turn into a mark that spins and back.
  assert.deepEqual(stopCard(facts({ state: "unread", own: true, reading: "reading" })), stopCard(facts({ state: "words", own: true })));
  assert.equal(stopCard(facts({ state: "unread", own: false, reading: "reading" })).mark, "spin");
  // Where it takes more than words, as at a Task's run, it is no mishap either: the same button, and nothing red.
  for (const state of ["ready", "unpermitted", "outdated", "unreleasable"] as const) {
    assert.equal(stopCard(facts({ state, own: true })).mark, "amber", state);
    assert.deepEqual(stopCard(facts({ state, own: true })).button, stopCard(facts({ state })).button, state);
  }
  assert.equal(stopCard(facts({ state: "released", own: true })).mark, "amber", "nor does it turn red by going on");
  // What has to be checked, and a pause of the model, are said as that whoever stopped it.
  for (const state of ["stuck", "provider"] as const) assert.equal(stopCard(facts({ state, own: true })).mark, "red", state);
});

test("the card names nobody: the service's sentence stands as written, with nothing put before it or after it", () => {
  assert.equal(stopCard(facts({ state: "unreleasable", service: "它正在恢复。" })).line, "它正在恢复。");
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

test("pointing at go on says that what waits goes first, and how many only when all of it is read", () => {
  const goOn = "接着刚才停下的地方做完。";
  assert.equal(sayHint(goOn, []), goOn);
  assert.equal(sayHint(goOn, [1, 2]), "先送排着的 2 句，再说“接着刚才停下的地方做完。”");
  assert.equal(sayHint(goOn, [null, null]), "先送排着的话，再说“接着刚才停下的地方做完。”");
});
