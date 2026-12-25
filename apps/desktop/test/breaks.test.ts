/** What goes wrong in between: a connection that breaks in the middle of a sentence, a reading that fails, a disk that is full, somebody else on the port. */
import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { ChatTarget } from "../src/shared/bridge";
import type { TeamView } from "../src/shared/team";
import { ChatLog } from "../src/main/chat-log";
import { Link } from "../src/main/link";
import { requestHandler } from "../src/main/requests";
import { Store, type StoredOutgoing } from "../src/main/store";
import { answer, minute, turn, uuid, type FakeService } from "./fixture/service";
import { bodies, client, see, seeApp, seeChat, seeLink, service, signedIn, tempDir, token } from "./fixture/setup";

const sessionId = uuid(200), sessionKey = `owned:${sessionId}` as const, target: ChatTarget = { sessionKey }, frame = { at: "", sessionId, sessionKey, seatId: null };
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
const upTo = (count: number) => Array.from({ length: count }, (_, n) => `第 ${n} 句`);
const talk = (from: FakeService, count: number) => {
  from.chats.set(sessionKey, { native: upTo(count).map((body, n) => answer(`a${n}`, "t0", body)), pending: [], turns: [turn("t0", "running", minute(0))] });
};
async function open(t: TestContext, count: number) {
  const dir = tempDir(t), from = await service(t), app = client(t, dir);
  talk(from, count);
  const spaceId = await signedIn(app, from), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  return { dir, from, app, spaceId, chat, link: seeLink(app, spaceId), request: requestHandler(app, async () => undefined) };
}
const readings = (from: FakeService) => from.requests.filter(path => path.includes("/timeline")).length;
/** Until the service was asked for the conversation once more. */
const asked = async (from: FakeService, before: number) => { for (const limit = Date.now() + 3000; readings(from) === before;) { assert.ok(Date.now() < limit, "the conversation is asked for"); await pause(2); } };
const latch = () => { let release = () => undefined as void; const done = new Promise<void>(resolve => { release = resolve; }); return { done, release }; };

// ---- 1, 2: joining what was read and what is sent ------------------------------------------------------------------------------------

test("more is written during a break than one reading brings, and one more while it is read: nothing is missing in the middle", async t => {
  const { from, chat, link } = await open(t, 30), record = from.chats.get(sessionKey)!, gate = latch();
  const before = readings(from);
  from.drop();
  for (let n = 30; n < 110; n += 1) record.native.push(answer(`a${n}`, "t0", `第 ${n} 句`));
  from.hold.set(`/session-work/${encodeURIComponent(sessionKey)}/timeline`, gate.done);
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  await asked(from, before);
  const next = answer("a110", "t0", "第 110 句");
  record.native.push(next);
  from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: next as never });
  await pause(30);
  from.hold.clear(); gate.release();
  await chat.until(item => item.freshness === "current" && bodies(item).at(-1) === "第 110 句");
  assert.deepEqual(bodies(chat.last), upTo(111));
  for (const seen of chat.all) if (bodies(seen).includes("第 110 句")) assert.equal(bodies(seen).length, 111, "it was never on screen right after a hole");
});

test("a break while an older reading is still under way: that reading does not count as having joined it", async t => {
  const { from, chat, link } = await open(t, 30), record = from.chats.get(sessionKey)!, gate = latch(), before = readings(from);
  from.late.set("/timeline", gate.done);
  from.emit({ kind: "object.changed", objectType: "run", objectId: uuid(7), revision: 1, sessionId, seatId: null });
  await asked(from, before);
  from.drop();
  for (let n = 30; n < 110; n += 1) record.native.push(answer(`a${n}`, "t0", `第 ${n} 句`));
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  const next = answer("a110", "t0", "第 110 句");
  record.native.push(next);
  from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: next as never });
  await pause(20);
  from.late.clear(); gate.release();
  await chat.until(item => item.freshness === "current" && bodies(item).at(-1) === "第 110 句");
  assert.deepEqual(bodies(chat.last), upTo(111));
  for (const seen of chat.all) if (bodies(seen).includes("第 110 句")) assert.equal(bodies(seen).length, 111);
});

test("opened in the middle of a sentence: it goes on growing piece by piece, without being read again", async t => {
  const from = await service(t), app = client(t, tempDir(t), undefined, { tuning: { gatherMs: 5, spacingMs: 1000, frameMs: 1, saveMs: 5, link: { firstWaitMs: 20, silenceMs: 2000 } } });
  talk(from, 5);
  from.chats.get(sessionKey)!.native.push(answer("now", "t0", "说到", { state: "running" }));
  const spaceId = await signedIn(app, from), gate = latch();
  await seeLink(app, spaceId).until(item => item.state === "online");
  from.late.set("/timeline", gate.done);
  const chat = seeChat(app, spaceId, target);
  await asked(from, 0);
  from.grow(sessionKey, "now", "一");
  from.grow(sessionKey, "now", "半");
  await pause(20);
  from.late.clear(); gate.release();
  await chat.until(item => bodies(item).at(-1) === "说到一半", "what came while it was read");
  const began = Date.now();
  for (const piece of ["，", "接", "着", "说"]) { const text = `${bodies(chat.last).at(-1)}${piece}`; from.grow(sessionKey, "now", piece); await chat.until(item => bodies(item).at(-1) === text, text); }
  assert.ok(Date.now() - began < 700, "each piece at once, not one reading a second");
  assert.equal(readings(from), 1);
});

test("left and opened again with nothing new in between: what is written from then on comes at once", async t => {
  const { from, app, spaceId, chat } = await open(t, 5), record = from.chats.get(sessionKey)!;
  await pause(40);
  chat.leave();
  assert.equal(app.opened(spaceId)!.store.chat(sessionKey)?.stale, false, "kept as up to date");
  const again = seeChat(app, spaceId, target);
  await pause(40);
  const next = answer("now", "t0", "", { state: "running" });
  record.native.push(next); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: next as never });
  const streams = () => from.requests.filter(path => path.includes("/events/stream")).length, before = streams();
  from.grow(sessionKey, "now", "命令跑完了");
  await again.until(item => item.freshness === "current" && bodies(item).at(-1) === "命令跑完了", "the new text");
  assert.equal(bodies(again.last).length, 6);
  assert.equal(streams(), before, "not because it connected again");
});

test("a break in the middle of a sentence: the rest is joined to it and nothing is said twice", async t => {
  const { from, chat, link } = await open(t, 5), record = from.chats.get(sessionKey)!;
  const entry = answer("now", "t0", "", { state: "running" });
  record.native.push(entry);
  from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: entry as never });
  from.grow(sessionKey, "now", "断开之前");
  await chat.until(item => bodies(item).at(-1) === "断开之前");
  from.drop();
  from.grow(sessionKey, "now", "，断开的时候");
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  from.grow(sessionKey, "now", "，连上之后");
  await chat.until(item => item.freshness === "current" && bodies(item).at(-1) === "断开之前，断开的时候，连上之后");
  assert.equal(bodies(chat.last).length, 6);
});

test("of a piece that is partly here only the rest is added", () => {
  const log = new ChatLog(), entry = answer("a", "t", "一二三", { state: "running" }), body = () => (log.native[0] as { body: string }).body;
  log.take(entry);
  const piece = (offset: number, text: string) => log.append({ kind: "chat.delta", ...frame, turnId: "t", entryId: entry.id, channel: "text", offset, text });
  assert.ok(piece(1, "二三四五")); assert.equal(body(), "一二三四五");
  assert.ok(piece(0, "一二")); assert.equal(body(), "一二三四五");
  assert.equal(piece(6, "七"), false);
});

test("the record cannot be read right after a break: nothing is put behind a hole, and it is whole when it can be read", async t => {
  const { from, chat, link } = await open(t, 30), record = from.chats.get(sessionKey)!, epoch = from.epoch;
  from.epoch = Number.NaN; // No place is known: the runtime that keeps the record is not there.
  from.drop();
  for (let n = 30; n < 110; n += 1) record.native.push(answer(`a${n}`, "t0", `第 ${n} 句`));
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  const next = answer("a110", "t0", "第 110 句");
  record.native.push(next); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: next as never });
  await chat.until(item => item.freshness === "failed" && item.error?.code === "HISTORY_UNAVAILABLE");
  assert.deepEqual(bodies(chat.last), upTo(30));
  from.epoch = epoch;
  from.emit({ kind: "object.changed", objectType: "run", objectId: uuid(7), revision: 1, sessionId, seatId: null });
  from.drop();
  await chat.until(item => item.freshness === "current" && bodies(item).at(-1) === "第 110 句");
  assert.deepEqual(bodies(chat.last), upTo(111));
});

// ---- 3: a reading that fails -----------------------------------------------------------------------------------------------------------

test("a reading that failed is tried again by itself, less and less often, until it works", async t => {
  const from = await service(t), app = client(t, tempDir(t));
  talk(from, 5);
  const spaceId = await signedIn(app, from), chatPath = `/session-work/${encodeURIComponent(sessionKey)}/timeline`;
  await seeLink(app, spaceId).until(item => item.state === "online");
  from.broken.set(chatPath, { status: 503, code: "RESULT_UNCONFIRMED" }); from.broken.set("/goals", { status: 503, code: "RESULT_UNCONFIRMED" });
  const chat = seeChat(app, spaceId, target), goals = see(app, spaceId, { name: "goals" });
  const times: number[] = [];
  for (const limit = Date.now() + 3000; times.length < 5 && Date.now() < limit;) { if (readings(from) > times.length) times.push(Date.now()); await pause(1); }
  assert.equal(times.length, 5, "nothing else happened, and it was asked for five times");
  assert.ok(times[4]! - times[3]! > (times[2]! - times[1]!) * 2, "each time a longer wait");
  await chat.until(item => item.freshness === "failed");
  from.broken.clear();
  await chat.until(item => item.freshness === "current");
  assert.equal(bodies(chat.last).length, 5);
  assert.ok(from.requests.filter(path => path.includes("/goals")).length > 3); goals.leave();
});

test("what the service refuses for good is not asked for over and over", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from);
  await seeLink(app, spaceId).until(item => item.state === "online");
  from.broken.set("/goals", { status: 403, code: "FORBIDDEN" });
  await see(app, spaceId, { name: "goals" }).until(item => item.freshness === "failed");
  await pause(200);
  assert.equal(from.requests.filter(path => path.includes("/goals")).length, 1);
});

// ---- 4: a copy that cannot be opened -----------------------------------------------------------------------------------------------------

const waitingWords: StoredOutgoing = { operationId: uuid(1), kind: "chat", target: JSON.stringify(target), messageId: uuid(2), request: { content: "不知道到没到", way: "queue", interject: false, expectedTurnId: null }, state: "unconfirmed", error: null, createdAt: minute(1) };
const aside = (path: string) => readdirSync(dirname(path)).filter(name => name.includes(".broken-") && !/-(wal|shm)$/.test(name));
function written(t: TestContext): string {
  const path = join(tempDir(t), "a.sqlite"), store = new Store(path);
  store.setDraft("chat:x", "写了一半"); store.putOutgoing(waitingWords); store.putResource("document", "d", { body: "长".repeat(200_000), version: 1, stale: false });
  store.close();
  return path;
}

test("a copy made by a newer version: it is made anew, the old file stays, and what the person wrote comes along", t => {
  const path = written(t), newer = new DatabaseSync(path);
  newer.exec("PRAGMA user_version = 99"); newer.close();
  const store = new Store(path); t.after(() => store.close());
  assert.ok(store.rebuilt);
  assert.equal(store.draft("chat:x"), "写了一半");
  assert.deepEqual(store.outgoing(), [waitingWords]);
  assert.equal(store.resource("document", "d"), null);
  assert.equal(aside(path).length, 1);
});

test("a copy that is damaged in the middle: the words that can still be read come along", t => {
  const path = written(t), raw = readFileSync(path);
  // The page that says where everything is stays, so do the words; the long text is overwritten with nonsense, and the first page of one index.
  const db = new DatabaseSync(path, { readOnly: true }), size = Number(db.prepare("PRAGMA page_size").get()!.page_size);
  const root = Number(db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'sync'").get()!.rootpage); db.close();
  raw.fill(0x5a, (root - 1) * size, root * size); writeFileSync(path, raw);
  const store = new Store(path); t.after(() => store.close());
  assert.ok(store.rebuilt);
  assert.equal(store.draft("chat:x"), "写了一半");
  assert.deepEqual(store.outgoing(), [waitingWords]);
  assert.equal(aside(path).length, 1);
});

test("a copy that cannot be opened for another reason is not touched: the client says so, works, and finds the words the next time", async t => {
  const { dir, app, spaceId, chat } = await open(t, 5), key = `chat:${sessionKey}`, path = join(dir, "spaces", `${spaceId}.sqlite`);
  app.opened(spaceId)!.store.setDraft(key, "写了一半");
  app.stop(); chat.leave();
  chmodSync(path, 0o000);
  const again = client(t, dir), view = seeApp(again), second = seeChat(again, spaceId, target);
  await again.start();
  await second.until(item => item.freshness === "current");
  assert.equal(bodies(second.last).length, 5);
  again.stop();
  assert.deepEqual(aside(path), []);
  chmodSync(path, 0o600);
  const third = client(t, dir); await third.start();
  assert.equal(third.opened(spaceId)!.store.draft(key), "写了一半");
  assert.equal(third.view().storage, null);
  assert.match(view.all.findLast(item => item.storage)?.storage?.message ?? "", /文件没有动/, "it was said");
});

test("signing out takes what was set aside with it", async t => {
  const { dir, app, spaceId } = await open(t, 5), path = join(dir, "spaces", `${spaceId}.sqlite`);
  app.stop();
  const newer = new DatabaseSync(path); newer.exec("PRAGMA user_version = 99"); newer.close();
  const again = client(t, dir); await again.start();
  assert.equal(aside(path).length, 1);
  assert.ok((await again.logout(spaceId, true)).ok);
  assert.deepEqual(readdirSync(join(dir, "spaces")), []);
});

// ---- 5: closed in the middle of sending ----------------------------------------------------------------------------------------------------

test("closed before the words went out: they do not go out afterwards, and are shown as not sent", async t => {
  const { dir, from, app, spaceId, request } = await open(t, 5), gate = latch(), path = `/sessions/${sessionId}/direct-input-capability`;
  from.hold.set(path, gate.done);
  const reply = await request("chat.send", { spaceId, target, content: "只该到一次", whenBusy: "interject" });
  assert.ok(reply.ok);
  while (!from.requests.some(item => item.endsWith(path))) await pause(2);
  app.stop();
  from.hold.clear(); gate.release();
  await pause(60);
  assert.deepEqual(from.written, [], "nothing goes out of a project that is closed");
  const again = client(t, dir), chat = seeChat(again, spaceId, target);
  await again.start();
  assert.equal(chat.last!.data!.outgoing[0]!.state, "refused");
  assert.equal(chat.last!.data!.outgoing[0]!.error!.code, "NOT_SENT");
});

test("closed between two ways of sending: the second is not tried, and the result is called unknown", async t => {
  const { dir, from, app, spaceId, request } = await open(t, 5);
  from.direct = { mode: "start", expectedTurnId: null };
  from.refuse = { status: 409, code: "SESSION_INPUT_BUSY" };
  assert.ok((await request("chat.send", { spaceId, target, content: "只该到一次", whenBusy: "interject" })).ok);
  while (from.refuse) await pause(2);
  await pause(20);
  app.stop();
  await pause(500);
  assert.deepEqual(from.written, [], "the second try, a moment later, does not happen");
  const again = client(t, dir), chat = seeChat(again, spaceId, target);
  await again.start();
  assert.notEqual(chat.all[0]!.data!.outgoing[0]!.state, "refused", "it may be there: nobody says it was not sent");
});

test("which way the words go cannot be written down: they do not go, instead of looking unsent after they went", async t => {
  const { from, app, spaceId, request, chat } = await open(t, 5), gate = latch(), path = `/sessions/${sessionId}/direct-input-capability`, { db } = app.opened(spaceId)!.store as unknown as { db: DatabaseSync };
  from.hold.set(path, gate.done);
  assert.ok((await request("chat.send", { spaceId, target, content: "记不下的话", whenBusy: "interject" })).ok);
  while (!from.requests.some(item => item.endsWith(path))) await pause(2);
  db.exec("PRAGMA query_only = ON");
  from.hold.clear(); gate.release();
  await chat.until(item => item.data!.outgoing[0]?.state === "refused");
  assert.deepEqual(from.written, []);
  db.exec("PRAGMA query_only = OFF");
});

// ---- 6: what this identity may see ----------------------------------------------------------------------------------------------------------

test("allowed less while there was no connection: noticed when it is back, also when the first question about it fails", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), spaceId = await signedIn(app, from), team = see<TeamView>(app, spaceId, { name: "team" });
  await team.until(item => item.freshness === "current");
  await seeLink(app, spaceId).until(item => item.state === "online");
  app.opened(spaceId)!.store.putResource("document", "secret", { body: "以前能看的", version: 1, stale: false });
  from.broken.set("/api/session", { status: 503, code: "RESULT_UNCONFIRMED" });
  from.tokens.get(token)!.permissions = ["task"];
  from.drop();
  for (const limit = Date.now() + 3000; from.requests.filter(path => path === "/api/session").length < 4;) { assert.ok(Date.now() < limit, "asked again after it failed"); await pause(5); }
  from.broken.clear();
  for (const limit = Date.now() + 3000; app.opened(spaceId)!.store.resource("document", "secret") !== null;) { assert.ok(Date.now() < limit, "what may not be seen any more is gone"); await pause(5); }
});

test("a project that was added to the token while there was no connection appears", async t => {
  const from = await service(t), app = client(t, tempDir(t)), view = seeApp(app), spaceId = await signedIn(app, from), link = seeLink(app, spaceId);
  await link.until(item => item.state === "online");
  await pause(60);
  from.tokens.get(token)!.projectIds.push("11111111-1111-4111-8111-222222222222");
  from.drop();
  await view.until(item => item.spaces.length === 2);
});

// ---- 7: the disk is full -------------------------------------------------------------------------------------------------------------------------

const disk = (store: Store, full: boolean) => {
  const { db } = store as unknown as { db: DatabaseSync };
  db.exec(`PRAGMA max_page_count = ${full ? Number(db.prepare("PRAGMA page_count").get()!.page_count) : 1_000_000}`);
};

test("no more room on the disk: it is said, the connection stays, the chat goes on, and what the person writes is kept once there is room", async t => {
  const { dir, from, app, spaceId, chat, link, request } = await open(t, 5), { store } = app.opened(spaceId)!, view = seeApp(app), record = from.chats.get(sessionKey)!, key = `chat:${sessionKey}`;
  const wrong: unknown[] = [], note = (error: unknown) => { wrong.push(error); };
  process.on("uncaughtException", note); t.after(() => process.off("uncaughtException", note));
  await pause(50);
  disk(store, true);
  const streams = from.requests.filter(path => path.includes("/events/stream")).length;
  for (let n = 5; n < 25; n += 1) {
    const entry = answer(`a${n}`, "t0", `第 ${n} 句${"长".repeat(3000)}`);
    record.native.push(entry); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: entry as never });
    from.emit({ kind: "object.changed", objectType: "task", objectId: uuid(900 + n), revision: 1, sessionId: null, seatId: null });
    await pause(8);
  }
  await chat.until(item => bodies(item).length === 25);
  // Told at some point, not necessarily last: a write that still fits takes the line away at once here (`calmMs: 0`; for the person it stays
  // half a minute), and waiting for it to come back lasts until the silent stream is given up and opened again.
  await view.until(() => view.all.some(item => item.storage?.code === "STORAGE_FULL"));
  await request("draft.write", { spaceId, key, text: "字".repeat(9000) });
  assert.deepEqual(await request("draft.read", { spaceId, key }), { ok: true, value: { text: "字".repeat(9000) } }, "in memory it is there");
  assert.equal(link.last!.state, "online");
  assert.equal(from.requests.filter(path => path.includes("/events/stream")).length, streams, "it did not reconnect");
  assert.deepEqual(wrong, []);

  disk(store, false);
  await request("draft.write", { spaceId, key: "chat:other", text: "又有地方了" });
  await view.until(item => item.storage === null);
  app.stop(); chat.leave();
  const again = client(t, dir), second = seeChat(again, spaceId, target);
  await again.start();
  assert.equal(again.opened(spaceId)!.store.draft(key).length, 9000);
  await second.until(item => item.freshness === "current" && bodies(item).length === 25);
});

test("content that has to go goes, also when the disk takes nothing: the file goes, the words stay", t => {
  const path = join(tempDir(t), "a.sqlite"), store = new Store(path); t.after(() => store.close());
  store.setPermissions({ permissions: ["task"], decisions: false, sessionIds: null });
  store.setDraft("chat:x", "写了一半"); store.putResource("document", "d", { body: "不该再看到的", version: 1, stale: false });
  (store as unknown as { db: DatabaseSync }).db.exec("PRAGMA query_only = ON");
  store.deleteContent();
  assert.equal(store.resource("document", "d"), null);
  assert.equal(store.draft("chat:x"), "写了一半");
  assert.deepEqual(store.permissions()?.permissions, ["task"]);
  for (const name of readdirSync(dirname(path))) assert.ok(!readFileSync(join(dirname(path), name)).includes("不该再看到的"), name);
});

// ---- 8: somebody else answers -----------------------------------------------------------------------------------------------------------------------

for (const { status, body } of [{ status: 401, body: "<html>sign in to the network</html>" }, { status: 401, body: '{"code":"UNAUTHORIZED","message":"no"}' }, { status: 403, body: '{"error":"forbidden"}' }, { status: 403, body: '{"code":403,"message":"no"}' }])
  test(`a ${status} that is not the service's own (${body.slice(0, 20)}) is no answer: nobody is signed out and nothing is deleted`, async t => {
    const { from, app, spaceId, chat, link, request } = await open(t, 5);
    app.opened(spaceId)!.store.putResource("document", "d", { body: "正文", version: 1, stale: false });
    from.stranger = { status, body };
    await request("resource.refresh", { spaceId, ref: { name: "team" } });
    from.drop();
    await link.until(item => item.state === "offline");
    await pause(80);
    assert.equal(link.last!.state, "offline");
    assert.equal(app.view().currentId, spaceId);
    assert.equal(app.view().notice, null);
    assert.ok(app.opened(spaceId)!.store.resource("document", "d"));
    assert.equal(bodies(chat.last).length, 5);
    from.stranger = null;
    await link.until(item => item.state === "online");
  });

// ---- A connection that is only silent ----------------------------------------------------------------------------------------------------------------

test("nothing at all for 45 seconds is a dead connection; a beat keeps it alive", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let say: (text: string) => void = () => undefined, opened = 0;
  const views: string[] = [];
  const link = new Link({ position: () => null, heardAt: () => null, onFrame: () => undefined, onView: view => views.push(view.state), onRefused: () => undefined, random: () => 0.5,
    open: async (_after, signal) => { opened += 1; return new Response(new ReadableStream<Uint8Array>({ start(controller) { say = text => controller.enqueue(new TextEncoder().encode(text)); signal.addEventListener("abort", () => controller.error(new Error("aborted"))); } }), { headers: { "content-type": "text/event-stream" } }); } });
  const settle = async () => { for (let n = 0; n < 5; n += 1) await new Promise(done => setImmediate(done)); };
  link.start(); await settle();
  say(`event: ready\ndata: ${JSON.stringify({ kind: "ready", protocol: 1, head: 1, instanceId: "a", chat: true, at: "" })}\n\n`); await settle();
  t.mock.timers.tick(44_000); await settle();
  say(`event: beat\ndata: ${JSON.stringify({ kind: "beat", head: 1, at: "" })}\n\n`); await settle();
  t.mock.timers.tick(44_000); await settle();
  assert.deepEqual(views, ["online"]);
  t.mock.timers.tick(1000); await settle();
  assert.deepEqual(views, ["online", "offline"]);
  t.mock.timers.tick(1000); await settle();
  assert.equal(opened, 2, "and it is tried again");
  link.stop();
});

test("the computer slept: the connection from before is given up at once, and what happened meanwhile is there", async t => {
  const { from, app, chat, link } = await open(t, 5), record = from.chats.get(sessionKey)!;
  from.mute = true; // The other end is gone, and nobody told this one.
  record.native.push(answer("a5", "t0", "第 5 句"));
  await pause(50);
  assert.equal(link.last!.state, "online"); assert.equal(bodies(chat.last).length, 5);
  from.mute = false;
  const before = from.requests.filter(path => path.includes("/events/stream")).length;
  app.woke();
  await chat.until(item => item.freshness === "current" && bodies(item).length === 6);
  assert.equal(from.requests.filter(path => path.includes("/events/stream")).length, before + 1);
  assert.equal(link.last!.state, "online");
});

