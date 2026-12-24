/**
 * The application ended while something was on its way: at the next start the project opens, what was on its way is said to be what it is, and
 * the pages get their readings. A project whose copy cannot be opened is said so, instead of being read for ever, and one row in it that cannot be
 * read does not make it one.
 */
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { PendingOperation } from "../src/shared/bridge";
import { requestHandler } from "../src/main/requests";
import { Store, type StoredOutgoing } from "../src/main/store";
import { client, see, seeApp, seeLink, Seen, service, signedIn, tempDir, testCipher } from "./fixture/setup";

const at = "2026-01-02T03:04:05.000Z";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const target = JSON.stringify({ sessionKey: "owned:00000000-0000-4000-8000-00000000aaaa" });
const command = (n: number): StoredOutgoing => ({ operationId: id(n), kind: "command", target: null, messageId: null, request: { type: "decision.request.answer", operationId: id(n) }, state: "sending", error: null, createdAt: at });
const chat = (n: number, way: "direct" | null): StoredOutgoing => ({ operationId: id(n), kind: "chat", target, messageId: id(100 + n), request: { content: "话", way, interject: false, expectedTurnId: null }, state: "sending", error: null, createdAt: at });

/** Signed in once, closed, and the rows left in the copy as an application that was killed leaves them. */
async function killed(t: TestContext, rows: StoredOutgoing[]) {
  const from = await service(t), dir = tempDir(t), first = client(t, dir);
  const spaceId = await signedIn(first, from);
  first.stop();
  const store = new Store(join(dir, "spaces", `${spaceId}.sqlite`));
  for (const row of rows) store.putOutgoing(row);
  store.close();
  return { from, dir, spaceId };
}

for (const [name, rows] of Object.entries({
  nothing: [],
  "one command": [command(1)],
  "one message": [chat(1, "direct")],
  "three commands": [command(1), command(2), command(3)],
  "commands and messages together": [command(1), chat(2, null), chat(3, "direct")],
})) test(`started again with ${name} on its way`, async t => {
  const { dir, spaceId } = await killed(t, rows);
  const again = client(t, dir);
  await again.start();
  assert.deepEqual(again.view().unopened, undefined);
  // Looked at before the service is reached: after that each one is asked for, and what became of it is another matter (chat.test.ts).
  const space = again.opened(spaceId)!;
  assert.deepEqual(space.store.outgoing().filter(row => row.state === "sending"), []);
  for (const row of space.store.outgoing()) {
    const never = row.kind === "chat" && (row.request as { way: unknown }).way === null;
    assert.equal(row.state, never ? "refused" : "unconfirmed");
  }
  const operations = new Seen<PendingOperation[]>(send => again.watch({ kind: "operations", spaceId }, send));
  assert.deepEqual(operations.all.length, 1, "told once, when somebody looks");
  assert.deepEqual(operations.last!.map(item => [item.operationId, item.state]), rows.filter(row => row.kind === "command").map(row => [row.operationId, "unconfirmed"]));
  // And the pages get their readings.
  await see(again, spaceId, { name: "decisions" }).until(item => item.freshness === "current");
});

test("a command left by a killed application that the service never heard of is let go after a few seconds, not half a minute", async t => {
  const age = (n: number, ms: number): StoredOutgoing => ({ ...command(n), createdAt: new Date(Date.now() - ms).toISOString() });
  // Ten seconds old, and just made: what was on the wire is given a few seconds before nobody is taken to have it.
  const { dir, spaceId } = await killed(t, [age(1, 10_000), age(2, 0)]);
  const again = client(t, dir);
  await again.start();
  const operations = new Seen<PendingOperation[]>(send => again.watch({ kind: "operations", spaceId }, send));
  await operations.until(items => items.length === 1);
  assert.deepEqual(operations.last!.map(item => item.operationId), [id(2)]);
});

test("a project whose copy cannot be opened is said so, its words are counted at sign-out, and trying again opens it", async t => {
  const { dir, spaceId } = await killed(t, [chat(1, "direct")]);
  const outgoing = Store.prototype.outgoing;
  let broken = true;
  t.mock.method(Store.prototype, "outgoing", function (this: Store, ...args: []) { if (broken) throw new Error("made to fail"); return outgoing.apply(this, args); });
  t.mock.method(console, "error", () => undefined);
  const again = client(t, dir), app = seeApp(again), ask = requestHandler(again, async () => undefined);
  await again.start();
  assert.deepEqual(app.last!.unopened, [spaceId]);
  assert.equal(again.opened(spaceId), null);
  const out = await again.logout(spaceId, false);
  assert.ok(out.ok && !out.value.signedOut && out.value.unsent === 1, JSON.stringify(out));
  assert.deepEqual(await ask("link.retry", { spaceId }), { ok: true, value: null });
  assert.deepEqual(app.last!.unopened, [spaceId], "still cannot");
  broken = false;
  await ask("link.retry", { spaceId });
  assert.equal(app.last!.unopened, undefined);
  await see(again, spaceId, { name: "decisions" }).until(item => item.freshness === "current");
  assert.equal(((await ask("link.retry", { spaceId: "f".repeat(32) })) as { error?: { code: string } }).error?.code, "SPACE_GONE");
});

const copyOf = (dir: string, spaceId: string) => join(dir, "spaces", `${spaceId}.sqlite`);
/** Done to the file as nothing of ours would do it: the file stays sound, one row of it does not. */
function spoil(path: string, ...statements: string[]) { const db = new DatabaseSync(path); for (const sql of statements) db.exec(sql); db.close(); }
const rowsIn = (path: string) => { const db = new DatabaseSync(path, { readOnly: true }), found = db.prepare("SELECT operation_id FROM outgoing ORDER BY operation_id").all().map(row => row.operation_id); db.close(); return found; };

for (const [what, sql] of Object.entries({
  "its request": "request = 'x{'", "a request that is none": "request = 'null'", "its chat": "target = 'x{'", "its refusal": "error = 'x{'",
})) test(`one message on its way with ${what} unreadable is passed over and said, and the rest opens`, async t => {
  const { from, dir, spaceId } = await killed(t, [chat(1, "direct"), chat(2, "direct"), command(3)]);
  // The service does not answer about the command. It never heard of it, and one written this long ago is then let go (outbox.ts): whether that
  // happened before a client was stopped would be a race, and how many rows the next start finds would go either way.
  from.hold.set(`/operations/${id(3)}`, new Promise(() => undefined));
  spoil(copyOf(dir, spaceId), `UPDATE outgoing SET ${sql} WHERE operation_id = '${id(2)}'`);
  const again = client(t, dir), app = seeApp(again);
  await again.start();
  assert.equal(again.view().unopened, undefined);
  assert.deepEqual(again.opened(spaceId)!.store.outgoing().map(row => row.operationId), [id(1), id(3)]);
  assert.match(app.last!.unreadable!.message, /读不出来/);
  assert.equal(app.last!.storage, null, "said apart from what is wrong with the disk");
  await see(again, spaceId, { name: "decisions" }).until(item => item.freshness === "current");
  // Words that cannot be read may be among them.
  const out = await again.logout(spaceId, false);
  assert.ok(out.ok && !out.value.signedOut && out.value.unsent === 1 && out.value.unreadable, JSON.stringify(out));
  again.acknowledgeUnreadable();
  assert.equal(again.view().unreadable, undefined);
  again.stop();
  assert.ok(rowsIn(copyOf(dir, spaceId)).includes(id(2)), "it stays where it is");
  const later = client(t, dir);
  await later.start();
  assert.deepEqual(later.opened(spaceId)!.store.outgoing().map(row => row.operationId), [id(1), id(3)]);
  assert.equal(later.view().unreadable, undefined, "once known, not said at every start");
  const still = await later.logout(spaceId, false);
  assert.ok(still.ok && still.value.unreadable, "and still said before it would be deleted");
});

for (const [name, rows] of Object.entries({ "beside others": [chat(1, "direct"), chat(2, "direct")], "alone": [chat(2, "direct")] }))
  test(`sign-in lost with a row that cannot be read ${name}: the start goes through and the copy is kept`, async t => {
    const { dir, spaceId } = await killed(t, rows);
    spoil(copyOf(dir, spaceId), `UPDATE outgoing SET request = 'x{' WHERE operation_id = '${id(2)}'`);
    rmSync(join(dir, "keys"), { recursive: true });
    const again = client(t, dir);
    await again.start();
    assert.deepEqual(again.view().spaces, []);
    assert.equal(again.view().notice!.code, "KEYCHAIN_UNAVAILABLE");
    assert.ok(rowsIn(copyOf(dir, spaceId)).includes(id(2)));
    again.stop();
    const later = client(t, dir);
    await later.start();
    assert.ok(existsSync(copyOf(dir, spaceId)) && rowsIn(copyOf(dir, spaceId)).includes(id(2)), "nor does the next start take it away");
  });

test("what came from the service and cannot be read is let go, and read again", async t => {
  const { from, dir, spaceId } = await killed(t, []);
  const first = client(t, dir);
  await first.start();
  await see(first, spaceId, { name: "decisions" }).until(item => item.freshness === "current");
  first.stop();
  spoil(copyOf(dir, spaceId), "UPDATE resource SET body = 'x{'", "UPDATE sync SET permissions = 'x{'");
  const again = client(t, dir);
  await again.start();
  assert.equal(again.view().unopened, undefined);
  await see(again, spaceId, { name: "decisions" }).until(item => item.freshness === "current" && item.data !== null);
  assert.ok(from);

  const path = join(tempDir(t), "copy.sqlite"), store = new Store(path);
  store.putChat("k", { title: "开发甲", olderCursor: null, messagesCursor: null, readAt: at, stale: false });
  store.putEntries("k", [{ key: "e", place: 1, at: null, entry: { id: "e" } as never }], [{ id: "t" } as never], []);
  spoil(path, "UPDATE chat_entry SET body = 'x{'");
  assert.deepEqual(store.entriesBefore("k", null, 10), []);
  assert.equal(store.chat("k"), null);
  store.close();
});

test("the keychain said no while a project could not be opened: opened on the second try, it says why it stands still", async t => {
  const { dir, spaceId } = await killed(t, []);
  const outgoing = Store.prototype.outgoing;
  let broken = true, locked = true;
  t.mock.method(Store.prototype, "outgoing", function (this: Store, ...args: []) { if (broken) throw new Error("made to fail"); return outgoing.apply(this, args); });
  t.mock.method(console, "error", () => undefined);
  const again = client(t, dir, { ...testCipher, decrypt: async data => { if (locked) throw new Error("locked"); return testCipher.decrypt(data); } });
  const ask = requestHandler(again, async () => undefined);
  await again.start();
  assert.deepEqual(again.view().unopened, [spaceId]);
  // The keychain answers in a moment of its own.
  await new Promise(done => setTimeout(done, 20));
  broken = false;
  await ask("link.retry", { spaceId });
  const link = seeLink(again, spaceId);
  await link.until(view => view.state === "stopped" && view.error.code === "KEYCHAIN_UNAVAILABLE");
  locked = false;
  await ask("link.retry", { spaceId });
  await link.until(view => view.state === "online");
});

test("a copy that has to be made anew takes the rows nothing can read along as they are", t => {
  const path = join(tempDir(t), "copy.sqlite"), told: unknown[] = [];
  const row = (operationId: string) => ({ operationId, kind: "chat" as const, target: JSON.stringify({ sessionKey: `owned:${id(1)}` }), messageId: null, request: {}, state: "sending" as const, error: null, createdAt: at });
  const first = new Store(path);
  first.putOutgoing(row(id(1))); first.putOutgoing(row(id(2))); first.close();
  spoil(path, `UPDATE outgoing SET request = 'x{' WHERE operation_id = '${id(2)}'`,
    "CREATE TRIGGER full BEFORE DELETE ON resource BEGIN SELECT RAISE(ABORT, 'made to fail'); END");
  const store = new Store(path, { onTrouble: trouble => told.push(trouble) });
  t.mock.method(console, "error", () => undefined);
  store.putResource("team", "", { body: {}, version: null, stale: false });
  store.deleteContent();
  assert.equal(store.carrying, false);
  store.close();
  assert.deepEqual(rowsIn(path), [id(1), id(2)]);
});

test("what could not be written into the new copy is still said at sign-out, and is written when it can be", t => {
  const path = join(tempDir(t), "copy.sqlite"), row = { operationId: id(1), kind: "chat" as const, target: JSON.stringify({ sessionKey: `owned:${id(1)}` }), messageId: null, request: {}, state: "sending" as const, error: null, createdAt: at };
  const first = new Store(path);
  first.putOutgoing(row); first.close();
  spoil(path, `UPDATE outgoing SET request = 'x{'`, "CREATE TRIGGER full BEFORE DELETE ON resource BEGIN SELECT RAISE(ABORT, 'made to fail'); END");
  const store = new Store(path);
  t.mock.method(console, "error", () => undefined);
  store.putResource("team", "", { body: {}, version: null, stale: false });
  const prepare = DatabaseSync.prototype.prepare;
  const full = t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.startsWith("INSERT OR IGNORE INTO outgoing")) throw Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 });
    return prepare.call(this, sql);
  });
  store.deleteContent();
  assert.equal(store.carrying, true);
  assert.equal(store.unsent().unreadable, true);
  full.mock.restore();
  store.close();
  assert.deepEqual(rowsIn(path), [id(1)]);
});
