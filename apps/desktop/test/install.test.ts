/** What has to hold before somebody lives with it for weeks: power that goes off, words that must not go out twice, room that runs out. */
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { ChatTarget, PendingOperation } from "../src/shared/bridge";
import { requestHandler } from "../src/main/requests";
import { Store, type StoredOutgoing } from "../src/main/store";
import type { TeamView } from "../src/shared/team";
import { answer, minute, otherProjectId, projectId, turn, uuid, type FakeService } from "./fixture/service";
import { bodies, client, see, Seen, seeApp, seeChat, seeLink, service, signedIn, tempDir, token } from "./fixture/setup";

const sessionId = uuid(200), sessionKey = `owned:${sessionId}` as const, target: ChatTarget = { sessionKey }, frame = { at: "", sessionId, sessionKey, seatId: null }, draftKey = `chat:${sessionKey}`;
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
const upTo = (count: number) => Array.from({ length: count }, (_, n) => `第 ${n} 句`);
const until = async (fits: () => boolean, what: string) => { for (const limit = Date.now() + 4000; !fits();) { assert.ok(Date.now() < limit, what); await pause(3); } };
const talk = (from: FakeService, count: number, key: string = sessionKey) => { from.chats.set(key, { native: upTo(count).map((body, n) => answer(`a${n}`, "t0", body)), pending: [], turns: [turn("t0", "running", minute(0))] }); };
async function open(t: TestContext, count: number, tuning: object = {}, prepare?: (from: FakeService) => void) {
  const dir = tempDir(t), from = await service(t), app = client(t, dir, undefined, { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, link: { firstWaitMs: 20, silenceMs: 2000 }, ...tuning } });
  talk(from, count); prepare?.(from);
  const spaceId = await signedIn(app, from), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  return { dir, from, app, spaceId, chat, link: seeLink(app, spaceId), request: requestHandler(app, async () => undefined), path: join(dir, "spaces", `${spaceId}.sqlite`) };
}
const inside = (store: Store) => (store as unknown as { db: DatabaseSync }).db;
const files = (path: string, as: string) => readdirSync(dirname(path)).filter(name => name.includes(`.${as}-`) && !/-(wal|shm|journal)$/.test(name));
const latch = () => { let release = () => undefined as void; const done = new Promise<void>(resolve => { release = resolve; }); return { done, release }; };
const readings = (from: FakeService) => from.requests.filter(path => path.includes("/timeline")).length;
const words = (n: number, more: Partial<StoredOutgoing> = {}): StoredOutgoing =>
  ({ operationId: uuid(n), kind: "chat", target: JSON.stringify(target), messageId: uuid(n + 50), request: { content: `第 ${n} 段`, way: "queue", interject: false, expectedTurnId: null }, state: "unconfirmed", error: null, createdAt: minute(n), ...more });

// ---- Words that move to a new file ---------------------------------------------------------------------------------------------------------

test("the application ends after a copy was set aside and before the words are over: the next start brings them, and what is there already stays", t => {
  const path = join(tempDir(t), "a.sqlite"), old = new Store(path);
  old.setDraft("chat:x", "旧的一半"); old.setDraft("chat:y", "只有旧的有"); old.putOutgoing(words(1)); old.close();
  renameSync(path, `${path}.moving-1000`);
  const fresh = new Store(join(dirname(path), "b.sqlite")); fresh.setDraft("chat:x", "新的一半"); fresh.close();
  renameSync(join(dirname(path), "b.sqlite"), path);
  const store = new Store(path); t.after(() => store.close());
  assert.ok(store.rebuilt);
  assert.equal(store.draft("chat:x"), "新的一半"); assert.equal(store.draft("chat:y"), "只有旧的有");
  assert.deepEqual(store.outgoing(), [words(1)]);
  assert.deepEqual(files(path, "moving"), []); assert.deepEqual(files(path, "broken"), ["a.sqlite.broken-1000"]);
});

test("the application ends when the words are over and the old file is not renamed yet: what was sent or deleted since does not come back", t => {
  const path = join(tempDir(t), "a.sqlite"), old = new Store(path);
  old.setDraft("chat:x", "写了一半"); old.putOutgoing(words(1)); old.close();
  renameSync(path, `${path}.moving-1000`);
  const second = new Store(path); second.setDraft("chat:x", ""); second.deleteOutgoing(uuid(1)); second.close();
  renameSync(`${path}.broken-1000`, `${path}.moving-1000`);
  const third = new Store(path); t.after(() => third.close());
  assert.equal(third.draft("chat:x"), ""); assert.deepEqual(third.outgoing(), []);
  assert.deepEqual(files(path, "broken"), ["a.sqlite.broken-1000"]);
});

test("the application ends in the middle of setting a copy aside: it is finished first, so nothing that was only in the log is lost", t => {
  const path = join(tempDir(t), "a.sqlite"), old = new Store(path);
  old.setDraft("chat:x", "只在日志里");
  // As they are on disk while it is in use, without the tidying up of a normal end.
  const now = ["", "-wal"].map(part => readFileSync(path + part)); old.close();
  assert.ok(now[1]!.length > 0);
  writeFileSync(path, now[0]!); writeFileSync(`${path}.moving-1000-wal`, now[1]!); writeFileSync(`${path}.damaged`, "");
  const store = new Store(path);
  assert.equal(store.draft("chat:x"), "只在日志里"); assert.ok(!existsSync(`${path}.damaged`));
  store.close();
  const again = new Store(path); t.after(() => again.close());
  assert.equal(again.rebuilt, false, "once is enough"); assert.equal(files(path, "broken").length, 1);
});

test("no room while the words move: they are shown, the old file keeps its name, and it is done when there is room", t => {
  const path = join(tempDir(t), "a.sqlite"), old = new Store(path);
  old.setDraft("chat:x", "写了一半"); old.close();
  renameSync(path, `${path}.moving-1000`);
  const real = DatabaseSync.prototype.exec;
  let full = true;
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) { if (full && sql === "BEGIN IMMEDIATE") throw Object.assign(new Error("full"), { errcode: 13 }); real.call(this, sql); });
  const first = new Store(path);
  assert.equal(first.draft("chat:x"), "写了一半"); assert.equal(first.trouble?.code, "STORAGE_FULL");
  assert.deepEqual(files(path, "moving"), ["a.sqlite.moving-1000"]);
  first.close(); full = false;
  const second = new Store(path); t.after(() => second.close());
  assert.equal(second.draft("chat:x"), "写了一半"); assert.deepEqual(files(path, "moving"), []);
});

test("no room while the words move, and then no new file can be made either: the old file is not taken for done", t => {
  const path = join(tempDir(t), "a.sqlite"), old = new Store(path);
  old.setDraft("chat:x", "写了一半"); old.close();
  renameSync(path, `${path}.moving-1000`);
  const real = DatabaseSync.prototype.exec;
  let full = true, opens = true;
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (this.location() !== null && (full && sql === "BEGIN IMMEDIATE" || !opens && sql.includes("auto_vacuum"))) throw Object.assign(new Error("full"), { errcode: 13 });
    real.call(this, sql);
  });
  const store = new Store(path);
  opens = false;
  assert.equal(store.keepOnlyOwnWords(), true);
  // It works from memory now: what is written there is not on disk.
  store.setDraft("chat:y", "又写了"); store.close();
  assert.deepEqual(files(path, "moving"), ["a.sqlite.moving-1000"]); full = false; opens = true;
  const again = new Store(path); t.after(() => again.close());
  assert.equal(again.draft("chat:x"), "写了一半");
});

test("what was set aside cannot be read just now: it is not taken for done, and is found when it can", t => {
  const path = join(tempDir(t), "a.sqlite"), name = `a.sqlite.moving-${Date.now() - 86_400_000}`, aside = join(dirname(path), name), old = new Store(path);
  old.setDraft("chat:x", "写了一半"); old.close();
  renameSync(path, aside); chmodSync(aside, 0o000);
  const first = new Store(path);
  assert.equal(first.trouble?.code, "STORAGE_UNREAD"); assert.deepEqual(files(path, "moving"), [name]);
  first.setDraft("chat:y", "这次写的");
  assert.deepEqual(first.unsent(), { unsent: 1, unreadable: true });
  assert.equal(first.keepOnlyOwnWords(), true, "the words in it are a reason to keep the copy");
  first.close(); chmodSync(aside, 0o600);
  const second = new Store(path); t.after(() => second.close());
  assert.equal(second.draft("chat:x"), "写了一半"); assert.equal(second.draft("chat:y"), "这次写的"); assert.equal(second.trouble, null);
  assert.deepEqual(files(path, "moving"), []);
});

test("what was set aside never can be read: after 60 days it goes from a copy nobody uses, and stays with one in use", t => {
  const path = join(tempDir(t), "a.sqlite"), old = `a.sqlite.moving-${Date.now() - 61 * 86_400_000}`, young = `a.sqlite.moving-${Date.now() - 59 * 86_400_000}`;
  for (const name of [old, young]) { writeFileSync(join(dirname(path), name), "x"); chmodSync(join(dirname(path), name), 0o000); }
  const used = new Store(path); used.deleteUnused();
  assert.deepEqual(files(path, "moving").sort(), [old, young].sort()); assert.equal(used.trouble?.code, "STORAGE_UNREAD"); used.close();
  // The project or the token was taken away: from now on this is how it is opened.
  const kept = new Store(path); t.after(() => kept.close());
  assert.equal(kept.keepOnlyOwnWords(), true); assert.deepEqual(files(path, "moving"), [young]);
});

test("the copy in use cannot be read, or is known to be damaged: signing out does not take that for nothing written", t => {
  const path = join(tempDir(t), "a.sqlite"), store = new Store(path); t.after(() => store.close());
  assert.deepEqual(store.unsent(), { unsent: 0, unreadable: false });
  writeFileSync(`${path}.damaged`, ""); assert.deepEqual(store.unsent(), { unsent: 0, unreadable: true }); rmSync(`${path}.damaged`);
  inside(store).exec("ALTER TABLE outgoing RENAME TO elsewhere");
  assert.deepEqual(store.unsent(), { unsent: 0, unreadable: true });
});

test("closed when there is room again: what could not be written before goes to disk", t => {
  const path = join(tempDir(t), "a.sqlite"), store = new Store(path);
  inside(store).exec("PRAGMA query_only = ON");
  store.setDraft("chat:x", "写不进去的"); store.putOutgoing(words(1));
  assert.ok(!store.hasWritten(uuid(1)));
  inside(store).exec("PRAGMA query_only = OFF"); store.close();
  const again = new Store(path); t.after(() => again.close());
  assert.equal(again.draft("chat:x"), "写不进去的"); assert.deepEqual(again.outgoing(), [words(1)]);
});

test("of the files that were set aside the newest three stay, and none longer than sixty days", t => {
  const path = join(tempDir(t), "a.sqlite"), store = new Store(path), day = 86_400_000, now = Date.now(); t.after(() => store.close());
  const names = [1, 2, 3, 4].map(n => now - n * day), old = now - 61 * day;
  for (const time of [...names, old]) for (const part of ["", "-wal"]) writeFileSync(`${path}.broken-${time}${part}`, "x");
  store.deleteUnused();
  assert.deepEqual(readdirSync(dirname(path)).filter(name => name.includes(".broken-")).sort(), names.slice(0, 3).flatMap(time => [`a.sqlite.broken-${time}`, `a.sqlite.broken-${time}-wal`]).sort());
  for (const time of names.slice(0, 3)) for (const part of ["", "-wal"]) renameSync(`${path}.broken-${time}${part}`, `${path}.broken-${time - 60 * day}${part}`);
  store.deleteUnused();
  assert.deepEqual(files(path, "broken"), []);
});

test("the token is taken away and the copy cannot be opened just then: what the service said goes at the next start, the person's words stay", async t => {
  const { dir, from, app, path } = await open(t, 5), view = seeApp(app), before = from.tokens.get(token)!;
  const store = app.opened(app.view().currentId!)!.store;
  store.setDraft(draftKey, "还没发的话");
  await until(() => store.entriesBefore(sessionKey, null, 10).length === 5, "the chat is on disk");
  chmodSync(path, 0o000);
  from.tokens.delete(token); from.drop();
  await view.until(item => item.spaces.length === 0);
  app.stop(); chmodSync(path, 0o600);
  assert.ok(existsSync(path));
  const again = client(t, dir); await again.start();
  const copy = new DatabaseSync(path, { readOnly: true });
  assert.equal(copy.prepare("SELECT count(*) AS n FROM chat_entry").get()!.n, 0); assert.equal(copy.prepare("SELECT count(*) AS n FROM resource").get()!.n, 0);
  copy.close();
  assert.ok(!readFileSync(path).includes("第 3 句"), "not even as bytes that nobody points to");
  from.tokens.set(token, before);
  assert.equal(again.opened(await signedIn(again, from))!.store.draft(draftKey), "还没发的话");
});

/** The project is taken from this identity, which keeps another one, or given back. */
const given = async (from: FakeService, app: ReturnType<typeof client>, spaceId: string, yes: boolean) => {
  from.tokens.get(token)!.projectIds = yes ? [projectId, otherProjectId] : [otherProjectId];
  from.drop();
  await until(() => (app.opened(spaceId) !== null) === yes, yes ? "it is back" : "it is gone");
};

test("a project is taken away with a draft in it and given back: the copy is in use again, and the next start leaves it alone", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), index = () => JSON.parse(readFileSync(join(dir, "identities.json"), "utf8")) as { kept?: unknown[] };
  from.tokens.get(token)!.projectIds = [projectId, otherProjectId]; talk(from, 5);
  const spaceId = await signedIn(app, from);
  app.opened(spaceId)!.store.setDraft(draftKey, "还没发的话");
  await seeLink(app, spaceId).until(item => item.state === "online"); await pause(60);
  await given(from, app, spaceId, false);
  assert.equal(index().kept!.length, 1);
  const kept = index().kept;
  await given(from, app, spaceId, true);
  assert.deepEqual(index().kept, []);
  assert.equal(app.opened(spaceId)!.store.draft(draftKey), "还没发的话");
  await seeLink(app, spaceId).until(item => item.state === "online");
  assert.ok((await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "还没发的话", whenBusy: "queue" })).ok);
  await until(() => from.written.length === 1 && app.opened(spaceId)!.store.outgoing()[0]?.state === "waiting", "it was sent");
  app.opened(spaceId)!.store.deleteOutgoing(app.opened(spaceId)!.store.outgoing()[0]!.operationId);
  app.stop();
  // As the version before this one left it.
  writeFileSync(join(dir, "identities.json"), JSON.stringify({ ...index(), kept }));
  const second = client(t, dir); await second.start();
  second.opened(spaceId)!.store.setDraft(draftKey, "新写的"); second.stop();
  assert.deepEqual(index().kept, []);
  const third = client(t, dir); await third.start();
  assert.equal(third.opened(spaceId)!.store.draft(draftKey), "新写的");
});

test("signing out counts the words of a project that was taken away, and says when a copy cannot be read", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), other = async (of: typeof app) => of.logout(of.view().currentId!, false);
  from.tokens.get(token)!.projectIds = [projectId, otherProjectId]; talk(from, 5);
  const spaceId = await signedIn(app, from), path = join(dir, "spaces", `${spaceId}.sqlite`);
  app.opened(spaceId)!.store.setDraft(draftKey, "还没发的话");
  await seeLink(app, spaceId).until(item => item.state === "online"); await pause(60);
  await given(from, app, spaceId, false);
  assert.deepEqual(await other(app), { ok: true, value: { signedOut: false, unsent: 1, unreadable: false } });
  await given(from, app, spaceId, true);
  // Given back, the project's copy takes the names of the seats again. They are in it before the stop, so that every run reads the same copy.
  await until(() => !!app.opened(spaceId)!.store.resource("team", ""), "the names of the seats are read");
  app.stop(); chmodSync(path, 0o000);
  const again = client(t, dir); await again.start();
  assert.deepEqual(await other(again), { ok: true, value: { signedOut: false, unsent: 0, unreadable: true, others: ["示例项目"] } });
  chmodSync(path, 0o600);
  assert.deepEqual(await other(again), { ok: true, value: { signedOut: false, unsent: 1, unreadable: false, with: ["统筹"], others: ["示例项目"] } }, "by now it can be read");
  assert.ok((await again.logout(spaceId, true)).ok); assert.deepEqual(readdirSync(join(dir, "spaces")), []);
});

// ---- Nothing goes out twice ------------------------------------------------------------------------------------------------------------------

test("what was sent waits for the disk itself; what can be read again does not", t => {
  const store = new Store(join(tempDir(t), "a.sqlite")), real = DatabaseSync.prototype.exec, said: string[] = []; t.after(() => store.close());
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (sql === "COMMIT") said.push(`${this.prepare("PRAGMA synchronous").get()!.synchronous}${this.prepare("PRAGMA fullfsync").get()!.fullfsync}`);
    real.call(this, sql);
  });
  store.putOutgoing(words(1)); store.setPosition(5, minute(1)); store.setDraft("chat:x", "字");
  assert.deepEqual(said, ["21", "10", "10"]);
  // What was sent is copied from the log into the file at any later time, and only there after that.
  assert.equal(inside(store).prepare("PRAGMA checkpoint_fullfsync").get()!.checkpoint_fullfsync, 1);
});

test("the disk was full before anything was sent and an old draft is on it: the words do not go, because the draft would be back at the next start", async t => {
  const { dir, from, app, spaceId, chat, request } = await open(t, 5), { store } = app.opened(spaceId)!;
  store.setDraft(draftKey, "要发的话");
  await pause(40);
  inside(store).exec("PRAGMA query_only = ON");
  assert.ok((await request("chat.send", { spaceId, target, content: "要发的话", whenBusy: "queue", fromBox: true })).ok);
  await chat.until(item => item.data!.outgoing[0]?.state === "refused");
  assert.deepEqual(from.written, []);
  app.stop();
  const again = client(t, dir); await again.start();
  assert.equal(again.opened(spaceId)!.store.draft(draftKey), "要发的话", "there, and never sent: the same story on both sides");
});

test("the disk was full before anything was sent and nothing older is on it: the words go", async t => {
  const { from, app, spaceId, request } = await open(t, 5), db = inside(app.opened(spaceId)!.store);
  await pause(40);
  db.exec("PRAGMA query_only = ON");
  assert.ok((await request("chat.send", { spaceId, target, content: "盘满也能说", whenBusy: "queue" })).ok);
  await until(() => from.written.length === 1, "it goes out");
  db.exec("PRAGMA query_only = OFF");
});

test("said again while the disk is full: not sent, because the one that was refused would be back", async t => {
  const { from, app, spaceId, chat, request } = await open(t, 5), db = inside(app.opened(spaceId)!.store);
  from.refuse = { status: 409, code: "NOT_NOW" };
  assert.ok((await request("chat.send", { spaceId, target, content: "再说一次", whenBusy: "queue" })).ok);
  const refused = await chat.until(item => item.data!.outgoing[0]?.state === "refused");
  await pause(40);
  db.exec("PRAGMA query_only = ON");
  assert.ok((await request("chat.retry", { spaceId, operationId: refused.data!.outgoing[0]!.operationId })).ok);
  await chat.until(item => item.data!.outgoing[0]?.error?.code === "NOT_SENT");
  assert.deepEqual(from.written, []);
  db.exec("PRAGMA query_only = OFF");
});

test("not sent for want of room: it says to make room and send again", async t => {
  const { from, spaceId, chat, request } = await open(t, 5);
  from.refuse = { status: 409, code: "NOT_NOW" };
  assert.ok((await request("chat.send", { spaceId, target, content: "再说一次", whenBusy: "queue" })).ok);
  const refused = await chat.until(item => item.data!.outgoing[0]?.state === "refused");
  await pause(40);
  const real = DatabaseSync.prototype.exec;
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) { if (sql === "BEGIN IMMEDIATE") throw Object.assign(new Error("full"), { errcode: 13 }); real.call(this, sql); });
  assert.ok((await request("chat.retry", { spaceId, operationId: refused.data!.outgoing[0]!.operationId })).ok);
  const after = await chat.until(item => item.data!.outgoing[0]?.error?.code === "NOT_SENT");
  assert.equal(after.data!.outgoing[0]!.error!.message, "本机记不下这条，没有发出去。先腾出一点磁盘空间，再发一次。");
});

for (const by of ["said again", "changed and sent"]) test(`nobody knows whether it was received, the disk is full, and it is ${by}: not sent, because the old one would be back beside it`, async t => {
  const { dir, from, app, spaceId, chat, request } = await open(t, 5), { store } = app.opened(spaceId)!;
  from.direct = { mode: "steer", expectedTurnId: "run" }; from.doubt = true;
  assert.ok((await request("chat.send", { spaceId, target, content: "停一下", whenBusy: "interject" })).ok);
  const { operationId } = (await chat.until(item => item.data!.outgoing[0]?.error?.code === "DELIVERY_UNCONFIRMED")).data!.outgoing[0]!, went = from.written.length;
  await pause(40);
  inside(store).exec("PRAGMA query_only = ON");
  if (by === "said again") assert.ok((await request("chat.retry", { spaceId, operationId })).ok);
  else {
    assert.ok((await request("chat.edit", { spaceId, operationId })).ok);
    assert.ok((await request("chat.send", { spaceId, target, content: "停一下，先别发", whenBusy: "interject", fromBox: true })).ok);
  }
  await chat.until(item => item.data!.outgoing.length === 1 && item.data!.outgoing[0]!.error?.code === "NOT_SENT");
  assert.equal(from.written.length, went);
  app.stop();
  const again = client(t, dir); await again.start();
  assert.deepEqual(again.opened(spaceId)!.store.outgoing().map(row => row.operationId), [operationId], "only the first one, and only that one went out");
});

test("it was refused but that could not be written down either, and it is said again: not sent", async t => {
  const { from, app, spaceId, chat, request } = await open(t, 5), { store } = app.opened(spaceId)!;
  const write = store.putOutgoing.bind(store);
  // The disk is full from the moment the answer comes.
  store.putOutgoing = row => { if (row.state === "refused") inside(store).exec("PRAGMA query_only = ON"); write(row); };
  from.refuse = { status: 409, code: "NOT_NOW" };
  assert.ok((await request("chat.send", { spaceId, target, content: "再说一次", whenBusy: "queue" })).ok);
  const { operationId } = (await chat.until(item => item.data!.outgoing[0]?.state === "refused")).data!.outgoing[0]!;
  from.refuse = null;
  assert.ok((await request("chat.retry", { spaceId, operationId })).ok);
  await chat.until(item => item.data!.outgoing[0]?.error?.code === "NOT_SENT");
  assert.deepEqual(from.written, []);
  inside(store).exec("PRAGMA query_only = OFF");
  // There is room again.
  assert.ok((await request("chat.retry", { spaceId, operationId: store.outgoing()[0]!.operationId })).ok);
  await until(() => from.written.length === 1, "it goes out once");
});

test("the disk is full and a message that arrived cannot be crossed off: the next one goes, because the old one would come back as sent", async t => {
  const { from, app, spaceId, request } = await open(t, 5), { store } = app.opened(spaceId)!;
  assert.ok((await request("chat.send", { spaceId, target, content: "第一句", whenBusy: "queue" })).ok);
  await until(() => store.outgoing()[0]?.state === "waiting", "the first one arrived"); await pause(40);
  inside(store).exec("PRAGMA query_only = ON");
  // The agent has read it, and it is in the conversation: it leaves the list.
  store.deleteOutgoing(store.outgoing()[0]!.operationId);
  assert.ok((await request("chat.send", { spaceId, target, content: "第二句", whenBusy: "queue" })).ok);
  await until(() => from.written.length === 2, "the second one goes out");
  inside(store).exec("PRAGMA query_only = OFF");
});

test("a command whose answer was lost turns out to be refused: it is said, also after a restart, until the person has seen it", async t => {
  const { dir, from, app, spaceId, request } = await open(t, 5), operations = (of: typeof app) => new Seen<PendingOperation[]>(send => of.watch({ kind: "operations", spaceId }, send));
  const seen = operations(app);
  from.loseAnswer = true;
  const command = { type: "session.message.cancel", messageId: uuid(7), expectedVersion: 1, reason: "不用了" };
  const reply = await request("command.run", { spaceId, command });
  assert.ok(reply.ok, JSON.stringify(reply)); assert.equal((reply.value as { status: string }).status, "unconfirmed");
  // The service had written down that it said no.
  from.settle({ status: "rejected", code: "MESSAGE_ALREADY_READ", message: "它已经读过了。" });
  const [item] = await seen.until(list => list[0]?.state === "refused");
  assert.equal(item!.error!.message, "它已经读过了。");
  app.stop();
  const again = client(t, dir); await again.start();
  const later = operations(again);
  assert.equal(later.last![0]!.state, "refused");
  assert.ok((await requestHandler(again, async () => undefined)("operation.dismiss", { spaceId, operationId: item!.operationId })).ok);
  assert.deepEqual(later.last, []);
});

test("an old message that nobody can settle does not make a new question wait its minute", async t => {
  const { from, chat, request, spaceId } = await open(t, 5, { lookupMs: 100, link: { firstWaitMs: 20, silenceMs: 20_000 } }), asked = (id: string) => from.requests.filter(path => path.includes(id)).length;
  from.loseRequest = true;
  assert.ok((await request("chat.send", { spaceId, target, content: "没人知道到没到", whenBusy: "queue" })).ok);
  const first = (await chat.until(item => item.data!.outgoing[0]?.state === "unconfirmed")).data!.outgoing[0]!.operationId;
  // 100, 200, 400, 800, and then more than a second and a half.
  await until(() => asked(first) === 4, "it was looked up four times");
  from.loseAnswer = true;
  const began = Date.now(), reply = await request("command.run", { spaceId, command: { type: "session.message.cancel", messageId: uuid(7), expectedVersion: 1, reason: "不用了" } });
  assert.ok(reply.ok);
  const { operationId } = reply.value as { operationId: string };
  await until(() => asked(operationId) === 1, "the new one is looked up");
  assert.ok(Date.now() - began < 700, `it took ${Date.now() - began} ms`);
});

test("quit right after the last keystroke: it is there at the next start", async t => {
  const { dir, app, spaceId, request } = await open(t, 5, { typedMs: 60_000 });
  void request("draft.write", { spaceId, key: draftKey, text: "写到最后一个" }); void request("draft.write", { spaceId, key: draftKey, text: "写到最后一个字" });
  app.stop();
  const again = client(t, dir); await again.start();
  assert.equal(again.opened(spaceId)!.store.draft(draftKey), "写到最后一个字");
});

test("a long paste in a box is kept like anything typed, not dropped without a word", async t => {
  const { dir, app, spaceId, request } = await open(t, 5);
  // Longer than any message may be: it is being cut down to size, or read over, and has to be there on coming back.
  const pasted = "一行日志 0123456789\n".repeat(100_000);
  assert.ok(pasted.length > 1_500_000);
  assert.ok((await request("draft.write", { spaceId, key: draftKey, text: pasted })).ok);
  app.stop();
  const again = client(t, dir); await again.start();
  assert.equal(again.opened(spaceId)!.store.draft(draftKey), pasted);
});

test("who is in the team is decided here: a list the version before saved is read again once connected, though nothing changed", async t => {
  const { dir, app, spaceId, path } = await open(t, 5);
  await until(() => !!app.opened(spaceId)!.store.resource("team", ""), "the team is on this computer");
  app.stop();
  // As the version before left it: an agent its own filter did not list.
  const file = new DatabaseSync(path);
  assert.equal(file.prepare("UPDATE resource SET body = ?, version = NULL, stale = 0 WHERE name = 'team'").run(JSON.stringify({ members: [] })).changes, 1);
  file.close();
  const again = client(t, dir);
  await again.start();
  await see<TeamView>(again, spaceId, { name: "team" }).until(item => !!item.data?.members.length, "the list is read again");
});

test("so is a list that was saved before it was told who gives the others their work", async t => {
  const { dir, from, app, spaceId, path } = await open(t, 5);
  await until(() => !!app.opened(spaceId)!.store.resource("team", ""), "the team is on this computer");
  app.stop();
  // By the rule there was then: it lists the same ones, and says less of them.
  const file = new DatabaseSync(path);
  assert.equal(file.prepare("UPDATE resource SET version = 2, stale = 0 WHERE name = 'team'").run().changes, 1);
  file.close();
  from.routes = (method, path) => method === "GET" && path.startsWith("/roles") ? { status: 200, body: { nextCursor: null, items: [{ projectId, id: uuid(100), version: 1, state: "active", proposal: { title: "统筹", templateKey: "lead" } }] } } : null;
  const again = client(t, dir);
  await again.start();
  await see<TeamView>(again, spaceId, { name: "team" }).until(item => !!item.data?.members.some(member => member.lead), "the list is read again");
});

test("signing out counts what may not have arrived", async t => {
  const { from, app, spaceId, chat, request } = await open(t, 5);
  from.loseRequest = true;
  assert.ok((await request("chat.send", { spaceId, target, content: "不知道到没到", whenBusy: "queue" })).ok);
  await chat.until(item => item.data!.outgoing[0]?.state === "unconfirmed");
  await until(() => !!app.opened(spaceId)!.store.resource("team", ""), "the names of the seats are read");
  assert.deepEqual(await app.logout(spaceId, false), { ok: true, value: { signedOut: false, unsent: 1, unreadable: false, with: ["统筹"] } });
});

test("signing out before the team was read: the words are counted, and no name is made up", async t => {
  const held = latch(); t.after(held.release);
  const { app, spaceId, request } = await open(t, 5, {}, from => from.hold.set("/seats", held.done));
  assert.ok((await request("draft.write", { spaceId, key: draftKey, text: "写了一半" })).ok);
  assert.equal(app.opened(spaceId)!.store.resource("team", ""), null);
  assert.deepEqual(await app.logout(spaceId, false), { ok: true, value: { signedOut: false, unsent: 1, unreadable: false } });
});

// ---- Room ----------------------------------------------------------------------------------------------------------------------------------------

test("the copies grow too large: the conversation nobody opened for the longest time goes, the one on screen stays", async t => {
  const { from, app, spaceId, path } = await open(t, 5, { mostBytes: 600_000 }), { store } = app.opened(spaceId)!;
  await until(() => store.chat(sessionKey) !== null, "the chat on screen is on disk");
  for (const n of [1, 2]) {
    const key = `owned:${uuid(200 + n)}`;
    store.putChat(key, { title: "旧", olderCursor: null, messagesCursor: null, readAt: minute(0), stale: false });
    store.putEntries(key, upTo(100).map((body, at) => ({ key: `k${at}`, place: at, at: null, entry: answer(`k${at}`, "t", body.repeat(200)) })), [], []);
    inside(store).prepare("UPDATE chat SET used_at = ? WHERE session_key = ?").run(minute(n), key);
  }
  inside(store).prepare("UPDATE chat SET used_at = ? WHERE session_key = ?").run(minute(0), sessionKey);
  const before = store.bytes(); assert.ok(before > 600_000, `${before}`);
  await app.tidy();
  assert.ok(store.bytes() <= 600_000); assert.equal(store.chat(`owned:${uuid(201)}`), null); assert.ok(store.chat(`owned:${uuid(202)}`)); assert.ok(store.chat(sessionKey));
  assert.equal(Number(inside(store).prepare("PRAGMA freelist_count").get()!.freelist_count), 0, "the place is given back to the disk");
  assert.ok(existsSync(path)); assert.ok(from.origin);
});

test("a conversation that stays open for days: the older part leaves the memory, and scrolling up brings it back without a hole", async t => {
  const { from, app, spaceId, chat } = await open(t, 5, { inMemory: { most: 60, keep: 20, quietMs: 60_000 } }), record = from.chats.get(sessionKey)!;
  for (let n = 5; n < 100; n += 1) {
    const entry = answer(`a${n}`, "t0", `第 ${n} 句`);
    record.native.push(entry); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: entry as never });
    if (n % 10 === 0) await pause(10);
  }
  await chat.until(item => bodies(item).at(-1) === "第 99 句" && bodies(item).length <= 60);
  assert.deepEqual(bodies(chat.last), upTo(100).slice(-bodies(chat.last).length)); assert.equal(chat.last!.data!.older, "more");
  const before = readings(from);
  app.opened(spaceId)!.engine.older(target);
  await chat.until(item => bodies(item).length === 100);
  assert.deepEqual(bodies(chat.last), upTo(100)); assert.equal(readings(from), before, "from the copy on this computer");
});

test("somebody is reading further up: nothing is taken away from there", async t => {
  const { from, app, spaceId, chat } = await open(t, 80, { inMemory: { most: 60, keep: 20, quietMs: 60_000 } });
  app.opened(spaceId)!.engine.older(target);
  await chat.until(item => bodies(item).length === 80);
  const entry = answer("a80", "t0", "第 80 句"); from.chats.get(sessionKey)!.native.push(entry); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: entry as never });
  await chat.until(item => bodies(item).at(-1) === "第 80 句"); await pause(40);
  assert.deepEqual(bodies(chat.last), upTo(81));
});

test("the person is not at the end of the conversation: nothing leaves the memory until they are back", async t => {
  const { from, spaceId, chat, request } = await open(t, 5, { inMemory: { most: 60, keep: 20, quietMs: 0 } }), record = from.chats.get(sessionKey)!;
  const say = (n: number) => { const entry = answer(`a${n}`, "t0", `第 ${n} 句`); record.native.push(entry); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: entry as never }); };
  assert.ok((await request("chat.away", { spaceId, target, away: true })).ok);
  for (let n = 5; n < 100; n += 1) { say(n); if (n % 10 === 0) await pause(10); }
  await chat.until(item => bodies(item).at(-1) === "第 99 句");
  await pause(60);
  assert.equal(bodies(chat.last).length, 100);
  assert.ok((await request("chat.away", { spaceId, target, away: false })).ok);
  say(100);
  await chat.until(item => bodies(item).at(-1) === "第 100 句" && bodies(item).length <= 60);
});

test("away from the end for good: there is still a most that is held", async t => {
  const { from, spaceId, chat, request } = await open(t, 5, { inMemory: { most: 60, keep: 20, awayMost: 90, quietMs: 0 } }), record = from.chats.get(sessionKey)!;
  assert.ok((await request("chat.away", { spaceId, target, away: true })).ok);
  for (let n = 5; n < 120; n += 1) {
    const entry = answer(`a${n}`, "t0", `第 ${n} 句`);
    record.native.push(entry); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: entry as never });
    if (n % 10 === 0) await pause(10);
  }
  await chat.until(item => bodies(item).at(-1) === "第 119 句" && bodies(item).length <= 90);
  assert.equal(chat.last!.data!.older, "more", "what left can be read again");
});

test("more comes while a conversation is being read than is held: it is read once more and is whole", async t => {
  const { from, chat, link } = await open(t, 5), record = from.chats.get(sessionKey)!, gate = latch(), before = readings(from);
  from.hold.set(`/session-work/${encodeURIComponent(sessionKey)}/timeline`, gate.done);
  from.drop();
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  await until(() => readings(from) > before, "it is being read");
  record.native.push(answer("now", "t0", "", { state: "running" }));
  from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: record.native.at(-1) as never });
  for (let n = 0; n < 5200; n += 1) { from.grow(sessionKey, "now", "字"); if (n % 500 === 0) await pause(1); }
  await pause(200);
  from.hold.clear(); gate.release();
  await chat.until(item => item.freshness === "current" && bodies(item).at(-1)?.length === 5200);
  from.grow(sessionKey, "now", "完");
  await chat.until(item => bodies(item).at(-1)?.length === 5201);
  assert.deepEqual(bodies(chat.last).slice(0, 5), upTo(5));
});

// ---- Waiting for the next try -----------------------------------------------------------------------------------------------------------------------

test("a reading failed: it is tried again after the first wait, then after twice that, and so on", async t => {
  const { from, app, spaceId } = await open(t, 5, { againMs: 150 }), path = `/session-work/${encodeURIComponent(sessionKey)}/timeline`, goals = "/goals", count = (what: string) => from.requests.filter(item => item.includes(what)).length;
  const times: Record<string, number[]> = { "/timeline": [], [goals]: [] }, start = { "/timeline": count("/timeline"), [goals]: count(goals) } as Record<string, number>;
  const watch = setInterval(() => { for (const what of Object.keys(times)) while (times[what]!.length < count(what) - start[what]!) times[what]!.push(Date.now()); }, 2); t.after(() => clearInterval(watch));
  for (const item of [path, goals]) from.broken.set(item, { status: 503, code: "RESULT_UNCONFIRMED" });
  from.emit({ kind: "object.changed", objectType: "run", objectId: uuid(7), revision: 1, sessionId, seatId: null });
  see(app, spaceId, { name: "goals" });
  await until(() => Object.values(times).every(list => list.length >= 3), "both were tried three times");
  for (const [what, [first, second, third]] of Object.entries(times)) {
    assert.ok(second! - first! < 260, `${what}: the second try after ${second! - first!} ms`); assert.ok(third! - second! >= 280, `${what}: the third after ${third! - second!} ms`);
  }
});

test("readings failed for a while and the next try is far away: something new brings it nearer, but not at once", async t => {
  const { from, chat } = await open(t, 5, { againMs: 60 }), path = `/session-work/${encodeURIComponent(sessionKey)}/timeline`, before = readings(from);
  from.broken.set(path, { status: 503, code: "RESULT_UNCONFIRMED" });
  from.emit({ kind: "object.changed", objectType: "run", objectId: uuid(7), revision: 1, sessionId, seatId: null });
  // 60, 120, 240, 480, 960, and then almost two seconds.
  await until(() => readings(from) === before + 6, "it failed six times");
  from.broken.clear();
  await pause(30);
  const next = answer("a5", "t0", "第 5 句"), from_ = Date.now(); from.chats.get(sessionKey)!.native.push(next);
  from.emit({ kind: "object.changed", objectType: "run", objectId: uuid(7), revision: 2, sessionId, seatId: null });
  await chat.until(item => item.freshness === "current" && bodies(item).at(-1) === "第 5 句");
  assert.ok(Date.now() - from_ < 900, `it took ${Date.now() - from_} ms`);
});

// ---- Text the model gave up ----------------------------------------------------------------------------------------------------------------------------

test("the model's connection broke in the middle of an answer and it wrote it anew: the first half goes, also from this computer", async t => {
  const { from, app, spaceId, chat } = await open(t, 5), record = from.chats.get(sessionKey)!, half = answer("half", "t0", "先写了一"), send = (entry: object) => from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: entry as never });
  send({ ...half, state: "running" }); send({ ...half, state: "interrupted" });
  await chat.until(item => bodies(item).at(-1) === "先写了一");
  const whole = answer("whole", "t0", "先写了一半，又写完了"); record.native.push(whole); send(whole);
  await chat.until(item => bodies(item).length === 7);
  record.turns = [turn("t0", "completed", minute(0))]; from.send({ kind: "chat.turn", ...frame, turn: record.turns[0]! } as never);
  await chat.until(item => bodies(item).length === 6);
  assert.deepEqual(bodies(chat.last), [...upTo(5), "先写了一半，又写完了"]);
  await until(() => app.opened(spaceId)!.store.entriesBefore(sessionKey, null, 50).length === 6, "it is gone from the copy");
});

test("the same during a break: nobody said that the half was given up, and it goes all the same", async t => {
  const { from, chat, link } = await open(t, 5), record = from.chats.get(sessionKey)!, half = answer("half", "t0", "先写了一", { state: "running" });
  record.native.push(half); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: half as never });
  await chat.until(item => bodies(item).at(-1) === "先写了一");
  from.drop(); record.native.pop(); record.native.push(answer("whole", "t0", "写完了"));
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  await chat.until(item => item.freshness === "current" && bodies(item).at(-1) === "写完了");
  assert.deepEqual(bodies(chat.last), [...upTo(5), "写完了"]);
});

test("the person stopped the agent: what it had written stays", async t => {
  const { from, chat } = await open(t, 5), record = from.chats.get(sessionKey)!, half = answer("half", "t0", "写到这里", { state: "interrupted" });
  record.native.push(half); from.send({ kind: "chat.item", ...frame, turnId: "t0", entry: half as never });
  record.turns = [turn("t0", "interrupted", minute(0))]; const before = readings(from);
  from.send({ kind: "chat.turn", ...frame, turn: record.turns[0]! } as never);
  await until(() => readings(from) > before, "it is read"); await chat.until(item => item.freshness === "current");
  assert.deepEqual(bodies(chat.last), [...upTo(5), "写到这里"]);
});

// ---- Asking what this identity may see --------------------------------------------------------------------------------------------------------------------

test("the application ends while it is asked what this identity may see: the answer changes nothing", async t => {
  const { dir, from, app, spaceId } = await open(t, 5), gate = latch(), index = join(dir, "identities.json");
  await pause(60);
  from.hold.set("/api/session", gate.done);
  const asked = from.requests.length; from.drop();
  await until(() => from.requests.slice(asked).includes("/api/session"), "it is asked");
  app.stop();
  const before = readFileSync(index, "utf8");
  from.tokens.get(token)!.permissions = ["task"]; from.hold.clear(); gate.release();
  await pause(60);
  assert.equal(readFileSync(index, "utf8"), before); assert.equal(app.opened(spaceId), null, "nothing is opened again");
});

test("signed in anew while the old question is still open: the old answer changes nothing", async t => {
  const { from, app, spaceId } = await open(t, 5), gate = latch(), narrow = { ...from.tokens.get(token)!, permissions: ["task"] };
  await pause(60);
  from.tokens.set("wider-token", { ...from.tokens.get(token)! }); from.tokens.set(token, narrow);
  from.hold.set("/api/session", gate.done);
  const asked = from.requests.length; from.drop();
  await until(() => from.requests.slice(asked).includes("/api/session"), "it is asked");
  from.hold.clear();
  const reply = await app.login(from.origin, "wider-token"); assert.ok(reply.ok);
  await seeChat(app, spaceId, target).until(item => item.freshness === "current");
  const { store } = app.opened(spaceId)!; gate.release();
  await pause(60);
  assert.equal(app.opened(spaceId)!.store, store, "it was not opened again"); assert.ok(store.permissions()!.permissions.includes("session")); assert.ok(store.chat(sessionKey));
});
