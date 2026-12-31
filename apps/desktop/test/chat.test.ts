import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { ChatTarget, ChatTurn } from "../src/shared/bridge";
import { applyChat, entryPatches } from "../src/shared/chat";
import { ChatLog, entryKey, newer } from "../src/main/chat-log";
import { requestHandler } from "../src/main/requests";
import { rowBuilder } from "../src/renderer/pages/agent/rows";
import { Store } from "../src/main/store";
import { answer, minute, said, step, turn, uuid, type FakeService } from "./fixture/service";
import { bodies, client, seeChat, seeLink, service, signedIn, tempDir } from "./fixture/setup";

const sessionId = uuid(200), sessionKey = `owned:${sessionId}` as const, target: ChatTarget = { sessionKey }, frame = { at: "", sessionId, sessionKey, seatId: null };
const talk = (from: FakeService, count: number) => {
  const native = Array.from({ length: count }, (_, n) => answer(`a${n}`, `t${Math.floor(n / 10)}`, `第 ${n} 句`));
  from.chats.set(sessionKey, { native, pending: [], turns: Array.from({ length: Math.ceil(count / 10) }, (_, n) => turn(`t${n}`, "completed", minute(n))) });
};
async function open(t: TestContext, count: number) {
  const dir = tempDir(t), from = await service(t), app = client(t, dir);
  talk(from, count);
  const spaceId = await signedIn(app, from), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  const request = requestHandler(app, async () => undefined);
  return { dir, from, app, spaceId, chat, request, send: (content: string, whenBusy = "interject", fromBox = false) => request("chat.send", { spaceId, target, content, whenBusy, ...(fromBox ? { fromBox } : {}) }) };
}
const outgoing = (chat: Awaited<ReturnType<typeof open>>["chat"]) => chat.last?.data?.outgoing ?? [];

test("a conversation: the newest first, text grows by itself, and a missing piece is read instead of guessed", async t => {
  const { from, chat } = await open(t, 30);
  assert.equal(bodies(chat.last).length, 30);
  assert.equal(chat.last!.data!.older, "end");
  chat.pushes.length = 0;
  const running = answer("new", "t9", "", { state: "running" });
  from.send({ kind: "chat.turn", ...frame, turn: turn("t9", "running", minute(9)) });
  from.send({ kind: "chat.item", ...frame, turnId: "t9", entry: running as never });
  from.send({ kind: "chat.delta", ...frame, turnId: "t9", entryId: running.id, channel: "text", offset: 0, text: "你好" });
  from.send({ kind: "chat.delta", ...frame, turnId: "t9", entryId: running.id, channel: "text", offset: 2, text: "，世界" });
  from.send({ kind: "chat.delta", ...frame, turnId: "t9", entryId: running.id, channel: "text", offset: 2, text: "，世界" });
  await chat.until(item => bodies(item).at(-1) === "你好，世界", "the text, once");
  assert.ok(chat.pushes.every(push => push.kind === "patches"), "only what changed was sent");
  const reads = () => from.requests.filter(path => path.includes("/timeline")).length, before = reads();
  // The record has what the stream did not bring.
  from.chats.get(sessionKey)!.native.push(answer("new", "t9", "你好，世界。都好了吗？", { state: "running" }));
  from.send({ kind: "chat.delta", ...frame, turnId: "t9", entryId: running.id, channel: "text", offset: 9, text: "吗？" });
  await chat.until(item => bodies(item).at(-1) === "你好，世界。都好了吗？", "the whole text");
  assert.equal(reads(), before + 1);
});

test("a finished answer that comes back shorter does not shrink, and a finished step does not run again", () => {
  const full = answer("a", "t", "一".repeat(5000)), short = answer("a", "t", "一".repeat(4096), { truncated: true });
  assert.equal(newer(full, short), full);
  assert.equal((newer(short, full) as { body: string }).body.length, 5000);
  assert.equal(newer(step("s", "t"), step("s", "t", { state: "running", durationMs: null })).kind === "tool" && (newer(step("s", "t"), step("s", "t", { state: "running" })) as { state: string }).state, "completed");
  // Once the service was started again it no longer knows how a step ended: what was seen of it stays. What was not seen to end is not known.
  assert.equal((newer(step("s", "t"), step("s", "t", { state: "unknown" })) as { state: string }).state, "completed");
  assert.equal((newer(step("s", "t", { state: "running" }), step("s", "t", { state: "unknown" })) as { state: string }).state, "unknown");
  const log = new ChatLog();
  log.merge([step("s", "t", { state: "running" })], "end");
  log.mergeTurns([turn("t", "interrupted", minute(1))]);
  assert.equal((log.native[0] as { state: string }).state, "unknown", "a step of a Turn that was cut off is not running");
});

test("a list of steps is written whole each time: it may run again with a step more, or lose one", () => {
  const plan = (second: number, body: string, state: string) => ({ ...step("p", "t"), kind: "plan", body, state, observedAt: minute(second) }) as unknown as WorkspaceEntry;
  const done = plan(1, "1. [completed] 读", "completed"), more = plan(2, "1. [completed] 读\n2. [inProgress] 改", "running"), fewer = plan(3, "1. [completed] 读", "completed");
  assert.equal((newer(done, more) as { body: string }).body, (more as { body: string }).body);
  assert.equal((newer(more, fewer) as { body: string }).body, (fewer as { body: string }).body);
  // An earlier writing read after a later one changes nothing.
  assert.equal(newer(more, done), more);
});

test("opened again: the conversation is there before any answer, also without a network", async t => {
  const { dir, from, app, spaceId, chat } = await open(t, 30);
  app.stop(); chat.leave();
  await from.close();
  const again = client(t, dir), saved = seeChat(again, spaceId, target);
  await again.start();
  assert.equal(bodies(saved.all[0]).length, 30);
  assert.equal(bodies(saved.all[0])[29], "第 29 句");
  await saved.until(item => item.freshness === "saved");
  assert.ok(saved.last!.readAt);
  const reply = await requestHandler(again, async () => undefined)("chat.send", { spaceId, target, content: "离线时说的" });
  assert.equal(!reply.ok && reply.error.code, "OFFLINE");
  assert.deepEqual(outgoing(saved as never), []);
});

test("the older part is refused while the newer part is here: a line says so, and nothing more is asked", async t => {
  const { from, spaceId, chat, request } = await open(t, 700);
  from.broken.set(`/session-work/${encodeURIComponent(sessionKey)}/timeline`, { status: 403, code: "FORBIDDEN" });
  await request("chat.older", { spaceId, target });
  await chat.until(item => item.data!.older !== "loading" && item.data!.older !== "more");
  assert.equal(chat.last!.data!.older, "end");
  assert.equal(chat.last!.data!.segments[0]!.unreadable, true);
  assert.equal(bodies(chat.last).length, 50, "what was read stays");
});

const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
/** What the service answers for a Session whose work directory was removed: the record cannot be read, and will not be again. */
const recordRemoved = (page: unknown) => ({ ...page as object, recordGone: true, entries: [], nextCursor: null, limitations: ["换了一种说法。"],
  capabilities: { history: false, live: false, originalToolDetail: true, reason: "Native history unavailable or unsupported" } });

const until = async (fits: () => boolean, what: string) => { for (const limit = Date.now() + 4000; !fits();) { assert.ok(Date.now() < limit, what); await pause(3); } };
const nothingRead = { sessionKey, sessionTitle: "对话", pending: [], turns: [], messagesCursor: null, observedAt: minute(1), partial: true, unsupportedKinds: [],
  live: { cursor: "", resetRequired: true, entries: [], turns: [], freshness: "live", limitations: [], activeTurnId: null } };
test("the work directory of a Session was removed: what is here stays, a line says the rest cannot be read, and it is not asked for again", async t => {
  const { from, chat } = await open(t, 700);
  const path = `/session-work/${encodeURIComponent(sessionKey)}/timeline`, asked = () => from.requests.filter(item => item.includes("/timeline")).length;
  from.routes = (_method, at) => at === path ? { status: 200, body: recordRemoved(nothingRead) } : null;
  from.drop();
  await chat.until(item => item.data!.segments[0]!.unreadable === true, "said");
  assert.equal(chat.last!.data!.older, "end");
  assert.equal(chat.last!.freshness, "current", "not a failure that is tried again");
  assert.equal(bodies(chat.last).length, 50);
  const before = asked();
  await pause(150);
  assert.equal(asked(), before);
});

test("the directory is removed while the conversation is open: reading further up finds it out and stops there", async t => {
  const { from, spaceId, chat, request } = await open(t, 700);
  from.routes = (_method, at) => at === `/session-work/${encodeURIComponent(sessionKey)}/timeline` ? { status: 200, body: recordRemoved(nothingRead) } : null;
  await request("chat.older", { spaceId, target });
  await chat.until(item => item.data!.segments[0]!.unreadable === true, "said");
  assert.equal(chat.last!.data!.older, "end");
  assert.equal(bodies(chat.last).length, 50);
});

test("a service without the field: the record is taken to be away for now, and asked for again", async t => {
  const { from, chat } = await open(t, 700);
  from.routes = (_method, at) => at === `/session-work/${encodeURIComponent(sessionKey)}/timeline` ? { status: 200, body: { ...recordRemoved(nothingRead), recordGone: undefined,
    limitations: ["工作目录已经不在，原生记录读不到。已保存的消息和回复仍可读。"] } } : null;
  const asked = () => from.requests.filter(item => item.includes("/timeline")).length;
  from.drop();
  await chat.until(item => item.error?.code === "HISTORY_UNAVAILABLE", "a failure, not an end");
  assert.notEqual(chat.last!.data!.segments[0]!.unreadable, true);
  assert.equal(chat.last!.data!.older, "more");
  const before = asked();
  await until(() => asked() > before, "asked again");
});

test("scrolling up reads on, from the copy first, and still works after the service was restarted", async t => {
  const { dir, from, app, spaceId, chat, request } = await open(t, 700);
  assert.equal(bodies(chat.last).length, 50);
  assert.equal(chat.last!.data!.older, "more");
  await request("chat.older", { spaceId, target });
  await chat.until(item => bodies(item).length === 250 && item.data!.older === "more");
  assert.equal(bodies(chat.last)[0], "第 450 句");
  app.stop(); chat.leave();

  const again = client(t, dir);
  await again.start();
  from.epoch += 1;
  const second = seeChat(again, spaceId, target), ask = requestHandler(again, async () => undefined);
  assert.equal(bodies(second.last).length, 200, "a window of the copy");
  await second.until(item => item.freshness === "current");
  const asked = () => from.requests.filter(path => path.includes("/timeline")).length, before = asked();
  await ask("chat.older", { spaceId, target });
  await second.until(item => bodies(item).length === 250);
  assert.equal(asked(), before, "what is on this computer is not asked for");
  await ask("chat.older", { spaceId, target });
  await second.until(item => bodies(item).length >= 400 && item.data!.older === "more", "the place was found again");
  for (let round = 0; round < 5 && second.last!.data!.older !== "end"; round += 1) {
    const had = bodies(second.last).length;
    await ask("chat.older", { spaceId, target });
    await second.until(item => bodies(item).length > had && item.data!.older !== "loading");
  }
  assert.deepEqual(bodies(second.last), Array.from({ length: 700 }, (_, n) => `第 ${n} 句`), "all of it, once, in order");
});

test("much was said while the client was away: no hole is shown as if it were whole", async t => {
  const { from, chat, request, spaceId } = await open(t, 30);
  const record = from.chats.get(sessionKey)!;
  for (let n = 30; n < 130; n += 1) record.native.push(answer(`a${n}`, "t9", `第 ${n} 句`));
  from.drop();
  await chat.until(item => bodies(item).length === 130, "a gap that can be joined is joined");
  for (let n = 130; n < 1000; n += 1) record.native.push(answer(`a${n}`, "t9", `第 ${n} 句`));
  from.drop();
  await chat.until(item => bodies(item).at(-1) === "第 999 句" && item.freshness === "current");
  const shown = bodies(chat.last), first = Number(/\d+/.exec(shown[0]!)![0]);
  assert.deepEqual(shown, Array.from({ length: 1000 - first }, (_, n) => `第 ${first + n} 句`));
  assert.equal(chat.last!.data!.older, "more");
  await request("chat.older", { spaceId, target });
  // They come a page at a time.
  await chat.until(item => bodies(item).length > shown.length && item.data!.older !== "loading");
  assert.equal(bodies(chat.last)[0], `第 ${first - 200} 句`);
});

test("sending to a busy agent: my words wait in sight, then stand where they were read", async t => {
  const { from, chat, send, spaceId, app } = await open(t, 5);
  app.opened(spaceId)!.store.setDraft(`chat:${sessionKey}`, "先看这个");
  const reply = await send("先看这个", "queue", true) as { ok: true; value: { messageId: string; operationId: string } };
  assert.ok(reply.ok);
  assert.equal(app.opened(spaceId)!.store.draft(`chat:${sessionKey}`), "", "the draft went with it");
  await chat.until(() => outgoing(chat)[0]?.state === "waiting");
  assert.equal(from.written[0]!.body.type, "session.message.post");
  assert.ok(!bodies(chat.last).includes("先看这个"), "not in the conversation while nobody has read it");
  const record = from.chats.get(sessionKey)!, { messageId } = reply.value;
  record.pending = [];
  record.turns.push(turn("tx", "running", minute(50)));
  record.native.push({ ...said(messageId, "先看这个", minute(49), { state: "running", turnId: "tx" }), nativeItemId: "in", nativeKind: "userMessage" }, answer("reply", "tx", "好"));
  from.emit({ kind: "object.changed", objectType: "message", objectId: messageId, revision: 2, sessionId, seatId: null });
  await chat.until(() => !outgoing(chat).length && bodies(chat.last).at(-1) === "好");
  assert.deepEqual(bodies(chat.last).slice(-2), ["先看这个", "好"]);
});

test("a finished step does not go back to being written because the service still sends it as live", () => {
  const saved = { ...step("s", "t"), sentAt: minute(1) } as never, live = { ...(step("s", "t") as object), freshness: "live", outputTail: "最后几行" } as never;
  const kept = newer(saved, live) as { freshness: string; sentAt?: string; outputTail?: string };
  assert.deepEqual([kept.freshness, kept.sentAt, kept.outputTail], ["persisted", minute(1), "最后几行"]);
});

test("a change that was only written and then given up leaves nothing; one that is made goes on as the same step", () => {
  const log = new ChatLog(), writing = (id: string, state = "running") => step(id, "t", { nativeKind: "fileChange", name: "File change", state, onlyWritten: true }), made = (state: string) => step("a", "t", { nativeKind: "fileChange", name: "File change", state });
  const states = () => log.native.map(entry => `${entry.nativeItemId} ${entry.state}`);
  log.mergeTurns([turn("t", "running", minute(1))]);
  log.take(writing("a")); assert.deepEqual(states(), ["a running"]);
  log.take(writing("a", "interrupted")); assert.deepEqual(states(), []);
  log.take(made("running")); log.take(writing("a", "interrupted")); assert.deepEqual(states(), ["a running"]); log.take(made("completed")); assert.deepEqual(states(), ["a completed"], "begun with after all");
  log.take(writing("b", "interrupted")); assert.deepEqual(states(), ["a completed"], "never seen being written");
  log.take(writing("c")); log.mergeTurns([turn("t", "interrupted", minute(1))]); log.take(writing("d")); assert.deepEqual(states(), ["a completed"], "the word of its end was missed");
  log.mergeLive({ entries: [made("completed"), writing("e")], turns: [], activeTurnId: "t" } as never); assert.deepEqual(states(), ["a completed"], "the service had not heard of it yet");
  // Given up while this client was away: neither the record nor the service knows of it when it is back.
  const live = { freshness: "live", entries: [], turns: [], activeTurnId: "t2" } as never;
  log.mergeTurns([turn("t2", "running", minute(2))]); log.take({ ...writing("f"), turnId: "t2" } as WorkspaceEntry);
  const asked = log.halves(); log.take({ ...writing("g"), turnId: "t2" } as WorkspaceEntry); log.dropGivenUp(asked, [made("completed")], live, true); assert.deepEqual(states(), ["a completed", "g running"]);
  // A client that did not know the mark has kept one on this computer.
  const again = new ChatLog(); again.restore([made("completed"), writing("h", "interrupted"), writing("i")], [], [turn("t", "interrupted", minute(1))]);
  assert.deepEqual(again.native.map(entry => entry.nativeItemId), ["a"]);
});

test("a change it was still writing when the person stopped it is kept with the Turn, as where it stopped", () => {
  const writing = (state = "running") => step("w", "t", { nativeKind: "fileChange", name: "File change", state, onlyWritten: true });
  const began = () => { const log = new ChatLog(); log.mergeTurns([turn("t", "running", minute(1))]); log.take(step("a", "t")); log.take(writing()); return log; };
  const stopped = (log: ChatLog, how = "interrupted") => { log.mergeTurns([turn("t", how as never, minute(1))]); return [(log.turns.get("t") as ChatTurn).cutAt?.nativeItemId ?? null, log.native.map(entry => entry.nativeItemId).join()]; };
  // Said to be cut off after the Turn is, or before it.
  assert.deepEqual(stopped(began()), ["w", "a"]);
  const before = began(); before.take(writing("interrupted"));
  assert.deepEqual(stopped(before), ["w", "a"]);
  // Given up and gone on from is not where it stopped; nor of a Turn that got done.
  const on = began(); on.take(writing("interrupted")); on.take(step("b", "t"));
  assert.deepEqual(stopped(on), [null, "a,b"]);
  assert.deepEqual(stopped(began(), "completed"), [null, "a"]);
  // The word of its giving up was missed, and what came after was read before the word of the Turn: not stopped on the change.
  const missed = () => { const log = began(); log.merge([step("a", "t"), step("r", "t")], "end"); return log; };
  const dropped = (log: ChatLog) => log.dropGivenUp(log.halves(), [step("a", "t"), step("r", "t")], { freshness: "live", entries: [], turns: [], activeTurnId: "t" } as never, true);
  const back = missed(); dropped(back);
  assert.deepEqual(stopped(back), [null, "a,r"]);
  assert.deepEqual(stopped(missed()), [null, "a,r"]);
  // The record read again after the stop says that the Turn was interrupted: that is not going on.
  const told = began();
  stopped(told); told.merge([step("a", "t"), { ...(step("m", "t") as object), kind: "notice", nativeKind: "turnCompleted", label: "Turn interrupted", nativeItemId: undefined } as never], "end");
  assert.equal((told.turns.get("t") as ChatTurn).cutAt?.nativeItemId, "w");
  // Read after the stop, more of the Turn takes back where it was said to stop.
  const late = began();
  stopped(late); late.merge([step("a", "t"), step("r", "t")], "end");
  assert.equal((late.turns.get("t") as ChatTurn).cutAt, undefined);
});

test("a sending that waits for the service says when the service would not take it", async t => {
  const { from, request, spaceId } = await open(t, 5);
  from.refuse = { status: 409, code: "SESSION_CLOSED" };
  const reply = await request("chat.send", { spaceId, target, content: "收不下的话", whenBusy: "queue", wait: true });
  assert.deepEqual(reply.ok && [(reply.value as { state?: string }).state, !!(reply.value as { error?: unknown }).error], ["refused", true]);
});

test("words sent by a button leave what is written in the box alone", async t => {
  const { send, spaceId, app } = await open(t, 5);
  app.opened(spaceId)!.store.setDraft(`chat:${sessionKey}`, "打了一半还没发");
  assert.ok((await send("接着刚才停下的地方做完。", "queue")).ok);
  assert.equal(app.opened(spaceId)!.store.draft(`chat:${sessionKey}`), "打了一半还没发");
});

test("an entry read back from the record is no longer one being written now", () => {
  const live = { ...answer("a", "t", "好了"), freshness: "live" } as never, saved = { ...(live as object), freshness: "persisted" } as never;
  assert.equal(newer(live, saved), saved);
  assert.equal(newer(saved, live), saved);
});

test("said into a running Turn: it stands in the conversation at once, and only once when the record knows it", async t => {
  const { from, chat, send } = await open(t, 5);
  const record = from.chats.get(sessionKey)!;
  record.turns.push(turn("run", "running", minute(1))); record.native.push(step("s1", "run"));
  from.direct = { mode: "steer", expectedTurnId: "run" };
  await send("换个做法");
  await chat.until(() => !outgoing(chat).length && bodies(chat.last).includes("换个做法"));
  assert.equal(from.written.length, 1); assert.equal(from.written[0]!.body.expectedTurnId, "run");
  await chat.until(() => !chat.last!.data!.segments[0]!.entries.some(entry => entry.kind === "notice"), "the nameless input is not shown beside it");
  // The Turn ends and the record can say whose words these were.
  const id = from.written[0]!.body.inputId as string, at = record.native.findIndex(entry => entry.nativeItemId === `steer-${id}`);
  record.native[at] = { ...said(id, "换个做法", minute(2), { state: "completed", turnId: "run", clientId: id }), id: record.native[at]!.id, nativeItemId: `steer-${id}`, nativeKind: "userMessage" };
  record.turns.at(-1)!.state = "completed";
  from.send({ kind: "chat.turn", ...frame, turn: turn("run", "completed", minute(1)) });
  await chat.until(item => item.data!.segments[0]!.entries.some(entry => entry.nativeItemId === `steer-${id}` && entry.kind === "message"));
  assert.equal(bodies(chat.last).filter(body => body === "换个做法").length, 1);
});

test("words said into a Turn that the record does not name yet are not lost when the conversation has to be read anew", async t => {
  const { from, chat, send } = await open(t, 5);
  const record = from.chats.get(sessionKey)!;
  record.turns.push(turn("run", "running", minute(1))); record.native.push(step("s1", "run"));
  from.direct = { mode: "steer", expectedTurnId: "run" };
  await send("换个做法");
  await chat.until(() => !outgoing(chat).length && bodies(chat.last).includes("换个做法"));
  record.native = record.native.filter(entry => !entry.nativeItemId?.startsWith("steer-"));
  for (let n = 100; n < 1100; n += 1) record.native.push(answer(`a${n}`, "t9", `第 ${n} 句`));
  from.drop();
  await chat.until(item => bodies(item).includes("第 1099 句") && item.freshness === "current");
  assert.ok(!bodies(chat.last).includes("第 100 句"), "read anew from the end");
  assert.equal(bodies(chat.last).filter(body => body === "换个做法").length, 1);
});

test("a choice the service never heard of is let go after a while, so that it can be made again", async t => {
  const { from, request, spaceId, app } = await open(t, 2);
  const commands = () => app.opened(spaceId)!.store.outgoing("command");
  from.loseRequest = true;
  const reply = await request("command.run", { spaceId, command: { type: "session.message.cancel", messageId: uuid(700), expectedVersion: 1, reason: "使用者撤回" } });
  assert.equal(reply.ok && (reply.value as { status: string }).status, "unconfirmed");
  await new Promise(done => setTimeout(done, 1500));
  assert.equal(commands().length, 1, "it may still be on its way");
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + 60_000);
  const until = now() + 20_000;
  while (commands().length && now() < until) await new Promise(done => setTimeout(done, 100));
  assert.deepEqual(commands(), []);
});

test("a use said again after the service had not heard of it is the very command that went first: should that one still arrive, it is one record", async t => {
  const { from, request, spaceId, app, dir } = await open(t, 2);
  const said = (seen: string) => ({ type: "task.liveUse.record", operationId: randomUUID(), taskId: uuid(710), deliveryId: uuid(711), usedAt: new Date().toISOString(), where: "下一次对账", seen, result: "good" });
  const first = said("三处都对得上");
  from.loseRequest = true;
  const lost = await request("command.run", { spaceId, command: first });
  assert.equal(lost.ok && (lost.value as { status: string }).status, "unconfirmed");
  app.stop();
  // Eight seconds on, started again: what the ended application was sending is let go at the first asking.
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + 8_000);
  const again = client(t, dir);
  await again.start();
  const call = requestHandler(again, async () => undefined), commands = () => again.opened(spaceId)!.store.outgoing("command");
  const until = now() + 10_000;
  while (commands().length && now() < until) await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(commands(), []);
  // Something else said may not go yet, and says how long.
  const other = await call("command.run", { spaceId, command: said("第三列还是英文") });
  assert.ok(other.ok);
  const refused = other.value as { status: string; error: { code: string; message: string } };
  assert.deepEqual([refused.status, refused.error.code], ["rejected", "EARLIER_MAY_ARRIVE"]);
  assert.match(refused.error.message, /还要等 2\d 秒/);
  assert.equal(from.written.length, 0);
  // The same said again, at another moment: it goes as the first one did.
  const retried = said("三处都对得上");
  await new Promise(done => setTimeout(done, 5));
  const taken = await call("command.run", { spaceId, command: { ...retried, usedAt: new Date(now() + 9_000).toISOString() } });
  assert.equal(taken.ok && (taken.value as { status: string }).status, "applied");
  assert.deepEqual(from.written.map(item => [item.body.operationId, item.body.usedAt]), [[first.operationId, first.usedAt]]);
  // The first arrives after all: the very same command, so the service answers as before and writes down nothing more.
  const late = from.arrive();
  assert.deepEqual([late.status, (late.body as { operationId: string }).operationId], [200, first.operationId]);
  // And the page, asking by the ID it pressed with, is told it got there.
  assert.deepEqual(await call("operation.look", { spaceId, operationId: retried.operationId, kind: "command" }), { ok: true, value: { state: "applied" } });
});

test("words refused because the Turn before them is still being checked wait in the queue instead", async t => {
  const { from, chat, send } = await open(t, 5);
  from.direct = { mode: "steer", expectedTurnId: "run" };
  from.refuse = { status: 409, code: "TURN_UNSETTLED" };
  await send("核对完再看这个");
  await chat.until(() => outgoing(chat)[0]?.state === "refused" || from.written.length > 0);
  assert.notEqual(outgoing(chat)[0]?.state, "refused");
  assert.deepEqual(from.written.map(item => item.body.type), ["session.message.post"]);
});

test("the answer to a message is lost: it is looked up by its ID and never sent twice", async t => {
  const { from, chat, send } = await open(t, 2);
  from.loseAnswer = true;
  await send("只有一次", "queue");
  await chat.until(() => outgoing(chat)[0]?.state === "unconfirmed");
  await chat.until(() => outgoing(chat)[0]?.state === "waiting", "found by its operation ID");
  assert.equal(from.written.length, 1);
  assert.equal(from.chats.get(sessionKey)!.pending.length, 1);
});

test("the message itself was lost: it says so and goes again only when asked, as the same operation", async t => {
  const { from, chat, send, request, spaceId, app, dir } = await open(t, 2);
  from.loseRequest = true;
  const reply = await send("路上丢了", "queue") as { ok: true; value: { operationId: string } };
  await chat.until(() => outgoing(chat)[0]?.state === "unconfirmed");
  const standing = await request("operation.look", { spaceId, operationId: reply.value.operationId, kind: "chat" });
  assert.deepEqual(standing, { ok: true, value: { state: "pending", unconfirmed: true, again: true } }, "what asks after it is told that nothing has confirmed it, and that the same one can go again");
  await new Promise(done => setTimeout(done, 120));
  assert.equal(from.written.length, 0, "looking it up does not send it");
  assert.equal(outgoing(chat)[0]!.state, "unconfirmed", "not found is not a no");
  chat.leave(); app.stop();
  // A restart in between changes nothing.
  const again = client(t, dir); await again.start();
  const later = seeChat(again, spaceId, target);
  await seeLink(again, spaceId).until(item => item.state === "online");
  assert.equal(later.last!.data!.outgoing[0]!.content, "路上丢了");
  await requestHandler(again, async () => undefined)("chat.retry", { spaceId, operationId: reply.value.operationId });
  await later.until(item => item.data!.outgoing[0]?.state === "waiting");
  assert.equal(from.written[0]!.body.operationId, reply.value.operationId);
  void request;
});

test("a refused message keeps its words: they go back into the box, before what is there now", async t => {
  const { from, chat, send, request, spaceId, app } = await open(t, 2);
  from.refuse = { status: 409, code: "SESSION_CLOSED" };
  await send("这句被拒绝", "queue");
  await chat.until(() => outgoing(chat)[0]?.state === "refused");
  assert.equal(outgoing(chat)[0]!.error!.code, "SESSION_CLOSED");
  app.opened(spaceId)!.store.setDraft(`chat:${sessionKey}`, "后来写的");
  const reply = await request("chat.edit", { spaceId, operationId: outgoing(chat)[0]!.operationId });
  assert.deepEqual(reply, { ok: true, value: { text: "这句被拒绝\n\n后来写的" } });
  await chat.until(() => !outgoing(chat).length);
});

test("turned away at the door: the words did not go out, and it says what the service said", async t => {
  const { from, chat, send } = await open(t, 2);
  for (const [code, words] of [["UNAVAILABLE", "第一句"], ["CONFIGURATION_SECTION_CLOSED", "第二句"]] as const) {
    from.refuse = { status: 503, code };
    await send(words, "queue");
    await chat.until(() => outgoing(chat).some(row => row.content === words && row.state !== "sending"));
    const row = outgoing(chat).find(item => item.content === words)!;
    assert.deepEqual([row.state, row.error], ["refused", { code, message: "测试里拒绝它。" }], code);
  }
});

test("said before and not confirmed, then turned away at the door: that says nothing about the time before", async t => {
  const { from, chat, send, request, spaceId } = await open(t, 2);
  from.loseRequest = true;
  await send("送过一次的话", "queue");
  await chat.until(() => outgoing(chat)[0]?.state === "unconfirmed");
  for (const code of ["UNAVAILABLE", "CONFIGURATION_SECTION_CLOSED"]) {
    from.refuse = { status: 503, code };
    await request("chat.retry", { spaceId, operationId: outgoing(chat)[0]!.operationId });
    await chat.until(() => outgoing(chat)[0]?.error?.code === code);
    assert.equal(outgoing(chat)[0]!.state, "unconfirmed", code);
  }
});

test("a command turned away at the door was not done; one stopped by a closed section of the configuration is not known", async t => {
  const { from, spaceId, request } = await open(t, 1);
  const answerIt = async () => (await request("command.run", { spaceId, command: { type: "decision.request.answer", requestId: uuid(301), expectedVersion: 1, answer: "包含" } }) as
    { ok: true; value: { status: string; error?: { code: string; message: string } } }).value;
  from.refuse = { status: 503, code: "UNAVAILABLE" };
  const shut = await answerIt();
  assert.deepEqual([shut.status, shut.error], ["rejected", { code: "UNAVAILABLE", message: "测试里拒绝它。" }]);
  from.refuse = { status: 503, code: "CONFIGURATION_SECTION_CLOSED" };
  assert.equal((await answerIt()).status, "unconfirmed");
});

test("a use that may still arrive, said again and turned away at the door: still not known", async t => {
  const { from, spaceId, request, app } = await open(t, 1);
  const commands = () => app.opened(spaceId)!.store.outgoing("command");
  const said = () => ({ type: "task.liveUse.record", operationId: randomUUID(), taskId: uuid(710), deliveryId: uuid(711), usedAt: new Date().toISOString(), where: "下一次对账", seen: "三处都对得上", result: "good" });
  const run = async (command: object) => (await request("command.run", { spaceId, command }) as { ok: true; value: { status: string } }).value.status;
  from.loseRequest = true;
  assert.equal(await run(said()), "unconfirmed");
  await new Promise(done => setTimeout(done, 1500));
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + 60_000);
  const until = now() + 20_000;
  while (commands().length && now() < until) await new Promise(done => setTimeout(done, 100));
  assert.deepEqual(commands(), [], "let go: it can be said again");
  from.refuse = { status: 503, code: "UNAVAILABLE" };
  assert.equal(await run(said()), "unconfirmed", "the first one may still arrive");
});

test("a command: applied, refused with the version there is now, or not known and then looked up", async t => {
  const { from, app, spaceId, request } = await open(t, 1), pending: unknown[][] = [];
  app.watch({ kind: "operations", spaceId }, message => pending.push(message as unknown[]));
  const answerIt = () => request("command.run", { spaceId, command: { type: "decision.request.answer", requestId: uuid(301), expectedVersion: 1, answer: "包含" } }) as Promise<{ ok: true; value: { status: string; currentVersion?: number } }>;
  assert.equal((await answerIt()).value.status, "applied");
  assert.equal(from.written[0]!.body.projectId, app.view().spaces[0]!.projectId);
  from.refuse = { status: 409, code: "VERSION_CONFLICT", currentVersion: 3 };
  const refused = await answerIt();
  assert.deepEqual([refused.value.status, refused.value.currentVersion], ["rejected", 3]);
  from.loseAnswer = true;
  assert.equal((await answerIt()).value.status, "unconfirmed");
  assert.equal(pending.at(-1)!.length, 1);
  for (let round = 0; round < 100 && pending.at(-1)!.length; round += 1) await new Promise(done => setTimeout(done, 10));
  assert.equal(pending.at(-1)!.length, 0);
  const broken = await request("command.run", { spaceId, command: { type: "decision.request.answer", requestId: "x" } });
  assert.equal(!broken.ok && broken.error.code, "INVALID_REQUEST");
});

test("saved messages stand by their Turn or their time; the unread ones are last; those from further up wait for their place", () => {
  const log = new ChatLog();
  log.merge([answer("a", "t1", "一"), answer("b", "t2", "二"), answer("c", "t3", "三")], "end");
  log.mergeTurns([turn("t1", "completed", minute(10)), turn("t2", "completed", minute(20)), turn("t3", "completed", minute(30))]);
  const done = { state: "completed" };
  log.mergeSaved([said(uuid(1), "问二", minute(5), { ...done, turnId: "t2" }), said(uuid(2), "中间", minute(25), done), said(uuid(3), "还没读", minute(12)), said(uuid(4), "很早", minute(1), done), said(uuid(5), "我的", minute(13))]);
  const words = (more: boolean, own: string[] = []) => log.arranged(more, new Set(own)).map(entry => (entry as { body: string }).body);
  assert.deepEqual(words(true, [uuid(5)]), ["一", "问二", "二", "中间", "三", "还没读"]);
  assert.deepEqual(words(false), ["很早", "一", "问二", "二", "中间", "三", "还没读", "我的"]);
});

test("a command that outlived a stop stays with its Turn: the words said since stand under the stop", () => {
  const input = (id: string, turnId: string, body: string, at: number): WorkspaceEntry => ({ ...step(id, turnId, { occurredAt: minute(at) }), kind: "message", role: "input", phase: "unknown", body, clientId: null }) as unknown as WorkspaceEntry;
  const cut = [turn("t1", "interrupted", minute(1)), turn("t2", "completed", minute(3))];
  // The engine writes a command down when it ends: one that ran on after the stop comes after everything said since.
  const record = [input("first", "t1", "跑一下", 1), input("next", "t2", "接着做", 3), answer("done", "t2", "好了"), step("command", "t1", { occurredAt: minute(2) })];
  const shown = (log: ChatLog) => rowBuilder()([{ sessionKey: "owned:s", entries: log.arranged(false, new Set()), turns: [...log.turns.values()] } as never], { open: new Set(), details: new Map() }, [], false)
    .map(row => row.kind === "input" || row.kind === "answer" ? (row.entry as { body: string }).body : row.kind);
  const expected = ["跑一下", "group", "failure", "接着做", "好了"];
  // Read while it ran, then read again with what was said since.
  const watched = new ChatLog();
  watched.merge([record[0]!, step("command", "t1", { occurredAt: minute(2), state: "running" })], "end");
  watched.merge(record, "end");
  watched.mergeTurns(cut);
  assert.deepEqual(shown(watched), expected);
  // And opened anew.
  const fresh = new ChatLog();
  fresh.merge(record, "end");
  fresh.mergeTurns(cut);
  assert.deepEqual(shown(fresh), expected);
});

test("a command timed when it ended does not lift what was said since above the stop", () => {
  const input = (id: string, turnId: string, body: string, at: number): WorkspaceEntry => ({ ...step(id, turnId, { occurredAt: minute(at) }), kind: "message", role: "input", phase: "unknown", body, clientId: null }) as unknown as WorkspaceEntry;
  const log = new ChatLog();
  // Stopped in the second minute; the command ran on, and what is read of it carries the time it ended.
  log.merge([input("first", "t1", "跑一下", 1), input("next", "t2", "接着做", 3), answer("done", "t2", "好了", { occurredAt: minute(5) }), step("command", "t1", { occurredAt: minute(10) })], "end");
  log.mergeTurns([{ ...turn("t1", "interrupted", minute(1)), completedAt: minute(2) }, { ...turn("t2", "completed", minute(3)), completedAt: minute(5) }]);
  // Put into the second Turn and not yet written down by the engine; and, later, words that were taken back.
  log.mergeSaved([said(uuid(1), "再加一句", minute(4), { state: "completed", turnId: "t2", clientId: uuid(1) }), said(uuid(2), "撤回的那句", minute(6), { state: "completed", outcome: "cancelled" })]);
  assert.deepEqual(log.arranged(false, new Set()).map(entry => entry.kind === "message" ? entry.body : entry.kind), ["跑一下", "tool", "接着做", "再加一句", "好了", "撤回的那句"]);
});

test("whatever changes between two lists, the page ends up with the same one", () => {
  let seed = 7;
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let list: WorkspaceEntry[] = Array.from({ length: 5 }, (_, n) => answer(`s${n}`, "t", `${n}`)), next = 5;
  for (let round = 0; round < 400; round += 1) {
    const after = [...list];
    for (let change = random(3); change >= 0; change -= 1) {
      const at = random(after.length), entry = after[at]!;
      if (random(3) === 0) after.splice(random(4) === 0 ? 0 : random(after.length + 1), 0, ...Array.from({ length: 1 + random(4) }, () => answer(`s${next += 1}`, "t", "新")));
      else after[at] = { ...entry, body: random(2) ? `${(entry as { body: string }).body}长` : "换" } as WorkspaceEntry;
    }
    const patches = entryPatches(sessionKey, list, after);
    if (patches) {
      const view = (entries: WorkspaceEntry[]) => ({ data: { title: "", older: "end" as const, outgoing: [], session: null, segments: [{ sessionKey, handover: null, turns: [], entries }] }, readAt: null, freshness: "current" as const, error: null });
      assert.deepEqual(applyChat(view(list), { kind: "patches", patches })!.data!.segments[0]!.entries, after);
    }
    list = after;
  }
});

test("the copy keeps no full input or output of a step, and lets go of what is far up", t => {
  const store = new Store(join(tempDir(t), "a.sqlite")); t.after(() => store.close());
  store.putChat(sessionKey, { title: "对话", olderCursor: null, messagesCursor: null, readAt: "t", stale: false });
  store.putEntries(sessionKey, [{ key: "k", place: 0, at: null, entry: step("s", "t", { detail: { input: "secret input", output: "o", error: null, resources: [] }, outputTail: "命令的末尾" }) }], [], []);
  const kept = JSON.stringify(store.entriesBefore(sessionKey, null, 10));
  assert.ok(!kept.includes("secret input") && !kept.includes("命令的末尾") && kept.includes("npm test"));
  store.putEntries(sessionKey, Array.from({ length: 20 }, (_, n) => ({ key: `n${n}`, place: n + 1, at: null, entry: answer(`n${n}`, `t${n}`, "") })), Array.from({ length: 20 }, (_, n) => turn(`t${n}`, "completed", minute(n))), []);
  store.trimChat(sessionKey, 5);
  assert.deepEqual(store.entriesBefore(sessionKey, null, 100).map(item => item.key), ["n15", "n16", "n17", "n18", "n19"]);
  assert.equal(store.turns(sessionKey, ["t0", "t19"]).length, 1);
  assert.equal(store.chat(sessionKey)!.olderCursor, "?");
});

test("words that begin a Turn stand above what it does, at once; a Turn that was cut off leaves no step running", async t => {
  const { from, chat, send } = await open(t, 5);
  from.direct = { mode: "start", expectedTurnId: null };
  await send("开始吧");
  await chat.until(() => !outgoing(chat).length && bodies(chat.last).includes("开始吧"));
  from.send({ kind: "chat.turn", ...frame, turn: turn("turn-new", "running", minute(99)) });
  from.send({ kind: "chat.item", ...frame, turnId: "turn-new", entry: step("s9", "turn-new", { state: "running" }) as never });
  await chat.until(item => bodies(item).at(-1) === "[tool]");
  assert.deepEqual(bodies(chat.last).slice(-2), ["开始吧", "[tool]"]);
  assert.equal(bodies(chat.last).filter(body => body === "开始吧").length, 1);
  // The service's own record keeps saying "running" for a step nobody finished.
  const record = from.chats.get(sessionKey)!;
  record.native.push(step("s9", "turn-new", { state: "running" })); record.turns.at(-1)!.state = "interrupted";
  const state = () => (chat.last!.data!.segments[0]!.entries.find(entry => entry.nativeItemId === "s9") as { state: string } | undefined)?.state;
  for (let round = 1; round <= 2; round += 1) {
    const reads = from.requests.filter(path => path.includes("/timeline")).length;
    from.emit({ kind: "object.changed", objectType: "message", objectId: uuid(round), revision: 1, sessionId, seatId: null });
    await chat.until(item => from.requests.filter(path => path.includes("/timeline")).length > reads && item.freshness === "current");
    assert.equal(state(), "unknown", `after reading ${round} times`);
  }
});

test("the whole of an entry: a cut answer takes its place in the chat and stays, a step's output is only handed over", async t => {
  const { from, chat, request, spaceId } = await open(t, 3), record = from.chats.get(sessionKey)!;
  const long = "长".repeat(16_000);
  record.native.push(answer("long", "t0", long.slice(0, 4096), { truncated: true }), step("s", "t0"));
  from.whole.set("long", answer("long", "t0", long)).set("s", step("s", "t0", { detail: { input: "npm test", output: "全部输出", error: null, resources: [] } }));
  from.drop();
  await chat.until(item => bodies(item).length === 5);
  const get = (nativeItemId: string) => request("chat.entry", { spaceId, sessionKey, turnId: "t0", nativeItemId });
  assert.ok((await get("long")).ok);
  await chat.until(item => bodies(item)[3] === long);
  const reply = await get("s") as { ok: true; value: { detail: { output: string } } };
  assert.equal(reply.value.detail.output, "全部输出");
  from.emit({ kind: "object.changed", objectType: "message", objectId: uuid(1), revision: 1, sessionId, seatId: null });
  await chat.until(item => item.freshness === "checking"); await chat.until(item => item.freshness === "current");
  assert.equal(bodies(chat.last)[3], long, "reading the list again does not cut it");
  assert.ok(!JSON.stringify(chat.last).includes("全部输出"));
});

test("said into a Turn, and nobody can tell whether it arrived: it says so, is not repeated by itself, and goes again as a new message or back to the draft", async t => {
  const { from, chat, send, request, spaceId, app } = await open(t, 3), record = from.chats.get(sessionKey)!;
  record.turns.push(turn("run", "running", minute(1))); record.native.push(step("s1", "run"));
  from.direct = { mode: "steer", expectedTurnId: "run" }; from.doubt = true;
  await send("先停一下");
  await chat.until(() => outgoing(chat)[0]?.error?.code === "DELIVERY_UNCONFIRMED");
  assert.equal(outgoing(chat)[0]!.state, "unconfirmed"); assert.equal(outgoing(chat)[0]!.error!.message, "运行时没有回答");
  await new Promise(done => setTimeout(done, 120));
  assert.equal(from.written.length, 1, "looked up, not sent again");
  const first = outgoing(chat)[0]!;
  assert.ok((await request("chat.retry", { spaceId, operationId: first.operationId })).ok);
  await chat.until(() => outgoing(chat).length === 1 && outgoing(chat)[0]!.messageId !== first.messageId && outgoing(chat)[0]!.error?.code === "DELIVERY_UNCONFIRMED");
  assert.equal(from.written.length, 2);
  // The service finds out after all.
  from.inputs.get(outgoing(chat)[0]!.messageId).state = "accepted";
  await chat.until(() => !outgoing(chat).length && bodies(chat.last).includes("先停一下"));
  await send("算了");
  await chat.until(() => outgoing(chat)[0]?.error?.code === "DELIVERY_UNCONFIRMED");
  assert.deepEqual(await request("chat.edit", { spaceId, operationId: outgoing(chat)[0]!.operationId }), { ok: true, value: { text: "算了" } });
  await chat.until(() => !outgoing(chat).length);
  assert.equal(app.opened(spaceId)!.store.draft(`chat:${sessionKey}`), "算了");
});

test("pictures: the bytes of one, and a plain no for what is not a picture, is too large, is elsewhere, is gone, or cannot be asked for now", async t => {
  const { from, request, spaceId, app } = await open(t, 1), bytes = Uint8Array.from({ length: 200_000 }, (_, n) => n % 251);
  const get = (mediaId: string, key: string = sessionKey) => request("chat.media", { spaceId, sessionKey: key, mediaId, variant: "thumb" }) as Promise<{ ok: boolean; value?: { mediaType: string; bytes: Uint8Array }; error?: { code: string } }>;
  from.media.set(uuid(1), { type: "image/png", bytes }).set(uuid(2), { type: "application/octet-stream", bytes }).set(uuid(3), { type: "image/svg+xml", bytes }).set(uuid(4), { type: "image/jpeg", bytes: null }).set(uuid(6), { type: "forbidden", bytes });
  assert.deepEqual(await get(uuid(1)), { ok: true, value: { mediaType: "image/png", bytes } });
  assert.ok(from.requests.some(path => path.endsWith(`/sessions/${sessionId}/media/${uuid(1)}?variant=thumb`)));
  assert.equal((await get(uuid(2))).error!.code, "NOT_AN_IMAGE");
  assert.equal((await get(uuid(3))).error!.code, "NOT_AN_IMAGE");
  assert.equal((await get(uuid(4))).error!.code, "IMAGE_TOO_LARGE");
  await new Promise(done => setTimeout(done, 50));
  const sent = from.media.get(uuid(4))!.sent!;
  await new Promise(done => setTimeout(done, 100));
  assert.equal(from.media.get(uuid(4))!.sent, sent, "it stopped reading");
  assert.equal((await get(uuid(5))).error!.code, "NOT_FOUND");
  assert.equal((await get(uuid(6))).error!.code, "FORBIDDEN");
  assert.equal((await get(uuid(1), "external:codex:x")).error!.code, "MEDIA_UNAVAILABLE");
  assert.equal((await request("chat.media", { spaceId, sessionKey, mediaId: "../../x", variant: "thumb" }) as { error: { code: string } }).error.code, "INVALID_REQUEST");
  await from.close();
  await seeLink(app, spaceId).until(item => item.state === "offline");
  assert.equal((await get(uuid(1))).error!.code, "OFFLINE");
});

test("away while more than a page was said, a figure among it: every line is there on coming back, in its order", async t => {
  const { from, chat } = await open(t, 31);
  const record = from.chats.get(sessionKey)!, line = (n: number) => answer(`a${n}`, `t${Math.floor(n / 10)}`, `第 ${n} 句`);
  const figure = { id: "page:p1", turnId: "t3", nativeItemId: null, nativeKind: "publishedPage", kind: "notice", label: "Page", body: "图", state: "completed", origin: null,
    author: { kind: "session", id: null, label: "Agent" }, occurredAt: minute(3), observedAt: minute(3), freshness: "persisted", truncated: false } as WorkspaceEntry;
  // As the service gives it where the words have no time of their own: the figure goes at the end of the newest page, however long ago it was drawn.
  record.native.push(figure);
  from.drop();
  await chat.until(item => bodies(item).at(-1) === "图", "drawn while this was at the end");
  for (let n = 31; n <= 60; n += 1) { record.native.splice(-1, 0, line(n)); from.send({ kind: "chat.item", ...frame, turnId: `t${Math.floor(n / 10)}`, entry: line(n) as never }); }
  await chat.until(item => bodies(item).at(-1) === "第 60 句", "what was said since comes after it");
  const said = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, n) => `第 ${first + n} 句`);
  for (let n = 61; n <= 150; n += 1) record.native.splice(-1, 0, line(n));
  from.drop();
  await chat.until(item => bodies(item).includes("第 150 句") && item.freshness === "current", "back again");
  assert.deepEqual(bodies(chat.last), [...said(0, 30), "图", ...said(31, 150)]);
});

test("a reading that brings only a figure neither lets go of what is here nor reads again and again", async t => {
  const figure = { id: "page:p1", turnId: null, nativeItemId: null, nativeKind: "publishedPage", kind: "notice", label: "Page", body: "图", state: "completed", origin: null,
    author: { kind: "session", id: null, label: "Agent" }, occurredAt: minute(3), observedAt: minute(3), freshness: "persisted", truncated: false } as WorkspaceEntry;
  const { from, chat } = await open(t, 5);
  const record = from.chats.get(sessionKey)!, reads = () => from.requests.filter(path => path.includes("/timeline")).length;
  record.native.push(figure);
  from.drop();
  await chat.until(item => bodies(item).includes("图") && item.freshness === "current", "the figure is here");
  const whole = bodies(chat.last);
  // The record can be read and holds no words; the figure still comes with it.
  record.native.splice(0, record.native.length, figure);
  from.drop();
  await chat.until(item => item.freshness !== "current", "gone");
  await chat.until(item => item.freshness === "current", "back");
  assert.deepEqual(bodies(chat.last), whole, "what is here stays");
  const before = reads();
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(reads(), before, "and is not read over and over");
});
test("a figure says nothing of where a page goes: it can come long before the words around it", () => {
  const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => answer(`a${from + n}`, "t", `第 ${from + n} 句`));
  const figure = { id: "page:p1", turnId: "t", nativeItemId: null, nativeKind: "publishedPage", kind: "notice", label: "Page", body: "", state: "completed", origin: null,
    author: { kind: "session", id: null, label: "Agent" }, occurredAt: minute(1), observedAt: minute(1), freshness: "persisted", truncated: false } as WorkspaceEntry;
  const shown = (log: ChatLog) => log.native.map(entry => entry === figure || entry.id === figure.id ? "图" : (entry as { body: string }).body);
  const said = (from: number, to: number) => lines(from, to).map(entry => (entry as { body: string }).body);
  // Read up to 60 with the figure after 30; the newest page is far on and carries the figure too.
  const log = new ChatLog();
  log.merge([...lines(0, 30), figure, ...lines(31, 60)], "end");
  const newest = [...lines(101, 150), figure];
  assert.equal(log.touches(newest), false, "only the figure is known there: what lies between is still to be read");
  log.merge(lines(51, 100), "end");
  log.merge(newest, "end");
  assert.deepEqual(shown(log), [...said(0, 30), "图", ...said(31, 150)]);
  // Further up, of a copy that has the figure after its words: what is above goes above.
  const late = new ChatLog();
  late.merge([...lines(101, 150), figure], "end");
  late.merge([...lines(51, 100), figure], "above");
  assert.deepEqual(shown(late), [...said(51, 150), "图"]);
  // A figure right where the reading has got to: what the page says after it comes after it here too.
  const next = new ChatLog();
  next.merge([...lines(0, 3), figure], "end");
  next.merge([...lines(2, 4), figure, ...lines(5, 6)], "end");
  assert.deepEqual(shown(next), [...said(0, 4), "图", ...said(5, 6)]);
  const other = { ...figure, id: "page:p2", body: "图二" } as WorkspaceEntry;
  const after = new ChatLog();
  after.merge([...lines(0, 0), figure, other], "end");
  after.merge([...lines(0, 0), { ...other }, ...lines(1, 1)], "end");
  assert.deepEqual(shown(after), [...said(0, 0), "图", "图二", ...said(1, 1)]);
  const between = new ChatLog();
  between.merge([...lines(0, 0), figure, ...lines(2, 2)], "end");
  between.merge([...lines(0, 0), figure, ...lines(1, 2)], "end");
  assert.deepEqual(shown(between), [...said(0, 0), "图", ...said(1, 2)]);
  // Words cut off above what was read are not in the reading because they were not read, not because they were given up.
  const half = answer("half", "t", "写到一半", { state: "interrupted" }), third = new ChatLog();
  third.merge([figure, half, ...lines(1, 3)], "end");
  third.dropGivenUp(new Set([entryKey(half)]), [figure, ...lines(2, 3)], { entries: [], freshness: "live", cursor: "", resetRequired: false, turns: [], activeTurnId: null } as never, false);
  assert.ok(third.entry(entryKey(half)));
});

test("two tries of one message carry one id: what a patch by id cannot say is sent whole", () => {
  const tried = (turnId: string) => answer("m", turnId, "看一下导出", { id: "message:m1" });
  const first = tried("t1"), second = tried("t2"), reply = answer("a", "t2", "好");
  // By id the second would be written over the first, and a change to the first over the second.
  assert.equal(entryPatches(sessionKey, [first], [first, second]), null);
  assert.equal(entryPatches(sessionKey, [first, second], [{ ...first }, second]), null);
  // What is put in front of the first one would be put in front of the second.
  assert.equal(entryPatches(sessionKey, [reply, first, second], [reply, answer("b", "t1", "嗯"), first, second]), null);
  // What is written after them still travels alone.
  assert.equal(entryPatches(sessionKey, [first, second, reply], [first, second, { ...reply, body: "好的" } as WorkspaceEntry])?.[0]?.op, "text");
});
