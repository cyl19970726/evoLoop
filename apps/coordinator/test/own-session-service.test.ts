// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The whole built service on a real database, with a stand-in for the Codex program: what the owner of an own Session reads of it,
// what everybody else is told at the same addresses, and undo, checks and services on its working tree. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { at, connect, mine, ok, projectId, rows, theirs, until, wait } from "./own-session-harness.js";

test("the owner reads the own Session, undoes and restores its changes, and ends it; everybody else is told there is none", async () => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "改三个文件", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const idle = () => until("idle", () => ok(`/own-sessions/${id}`), view => view.state === "open" && view.activity === "idle");
  const opened = await idle(), sessionId = opened.sessionId as string, seatId = opened.seatId as string, key = `owned:${sessionId}`;
  const work = `/session-work/${encodeURIComponent(key)}`, session = `/sessions/${sessionId}`;

  // The words and the steps, one step in full, and the earlier part a page back.
  const page = await until("the first Turn", () => ok(`${work}/timeline?limit=50`), value => value.entries.some((entry: any) => entry.kind === "tool"));
  assert.ok(page.entries.some((entry: any) => entry.kind === "message" && JSON.stringify(entry).includes("改三个文件")), JSON.stringify(page.entries).slice(0, 600));
  const step = page.entries.find((entry: any) => entry.kind === "tool");
  const item = `${work}/timeline/items/${encodeURIComponent(step.nativeItemId)}?turnId=${encodeURIComponent(step.turnId)}`;
  await ok(item);
  const short = await ok(`${work}/timeline?limit=1&source=native`);
  assert.ok(short.nextCursor, "there is something earlier");
  await ok(`${work}/timeline?limit=1&source=native&cursor=${encodeURIComponent(short.nextCursor)}`);

  // The connection drops, words are said meanwhile, and reading from where it stopped brings them.
  const from = (await ok(`${work}/timeline/updates?waitMs=0`)).cursor as string;
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "读几个文件" });
  await until("said", () => ok(`${work}/timeline?limit=50`), value => JSON.stringify(value.entries).includes("读几个文件"));
  const missed = await ok(`${work}/timeline/updates?after=${encodeURIComponent(from)}&waitMs=0`);
  assert.ok(missed.resetRequired || JSON.stringify(missed.entries).includes("读几个文件"), JSON.stringify(missed).slice(0, 600));
  await idle();

  const reads = [`${work}`, `${work}/timeline`, item, `${work}/timeline/updates?waitMs=0`, `${work}/messages`, `${work}/activities`, `${work}/profile`,
    `${session}/media`, `${session}/scene/changes?range=uncommitted`, `${session}/scene/tree`, `${session}/scene/processes`, `${session}/turns/${encodeURIComponent(step.turnId)}/diff`,
    `/runtime/sessions/${sessionId}`, `/runtime/sessions/${sessionId}/recovery`, `/runtime/sessions/${sessionId}/inputs`, `${session}/direct-input-capability`,
    `/seats/${seatId}`, `/seats/${seatId}/messages?state=held`, `/seats/${seatId}/work`];
  // Everybody else is answered as for IDs that nothing has.
  const none = { [sessionId]: randomUUID(), [seatId]: randomUUID() };
  for (const path of reads) {
    await ok(path);
    const made = path.replaceAll(sessionId, none[sessionId]!).replaceAll(seatId, none[seatId]!);
    const got = await theirs(path), nothing = await theirs(made);
    const steady = (value: unknown) => JSON.stringify(value).replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "T");
    assert.deepEqual([got.status, steady(got.body)], [nothing.status, steady(nothing.body).replaceAll(none[sessionId]!, sessionId).replaceAll(none[seatId]!, seatId)], `another identity at ${path}`);
    if (got.status !== 404) console.log(`not a 404 for anybody's ID: ${got.status} ${path.replace(sessionId, ":session").replace(seatId, ":seat")} ${steady(got.body).slice(0, 200)}`);
  }
  // Changes of one Session are paged with the cursor its snapshot gave, which nobody else can get.
  await ok(`/session-work/changes?cursor=${encodeURIComponent((await ok(work)).observationCursor)}&limit=20&key=${encodeURIComponent(key)}`);
  for (const membership of ["current", "all"]) {
    const listed = await ok(`/session-work?membership=${membership}&limit=50`);
    assert.ok(!listed.items.some((value: any) => value.key === key), "not among the team's");
  }
  assert.ok(!(await ok("/seats")).some?.((seat: any) => seat.seatId === seatId));

  // What the Turn changed goes back and comes again.
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "改三个文件" });
  const changes = () => ok(`${session}/scene/changes?range=turn`);
  const changed = await until("the Turn's changes", changes, value => value.undo?.available === true);
  // The only working tree there is.
  let tree = at("own-worktrees");
  while (!existsSync(join(tree, ".git"))) tree = join(tree, readdirSync(tree)[0]!);
  const money = () => readFileSync(join(tree, "src/money.js"), "utf8"), written = money();
  assert.ok(changed.files.some((file: any) => file.path === "src/money.js"), JSON.stringify(changed.files).slice(0, 400));
  const undo = { operationId: randomUUID(), turnId: changed.undo.turnId, expectedTree: changed.tree };
  assert.notEqual((await theirs(`${session}/scene/undo`, undo)).status, 200);
  assert.equal(money(), written);
  const undone = await ok(`${session}/scene/undo`, undo);
  assert.ok(undone.undone.includes("src/money.js"), JSON.stringify(undone));
  assert.notEqual(money(), written);
  const restored = await ok(`${session}/scene/undo/${undone.undoId}/restore`, { operationId: randomUUID(), expectedTree: undone.tree });
  assert.ok(restored.restored.includes("src/money.js"), JSON.stringify(restored));
  assert.equal(money(), written);

  // Ending reads the checks and services from the scene.
  const ending = await ok(`/own-sessions/${id}/ending`);
  assert.deepEqual(ending.unread, []);
  assert.equal(ending.checks?.passed, true, JSON.stringify(ending.checks));
  await ok(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: (await ok(`/own-sessions/${id}`)).version, expectedTree: ending.tree, how: "discard" });
  await until("ended", () => ok(`/own-sessions/${id}`), view => view.state === "ended");
  // Its history is still the owner's to read, and still nobody else's.
  await ok(`${work}/timeline`);
  assert.equal((await theirs(`${work}/timeline`)).status, 404);
  assert.equal(existsSync(tree), false);
});

test("a Session that was just made is starting until its first words begin a Turn; it is idle only after that", async t => {
  // While this is held the first words, and only they, get as far as the Session's queue and stay there: the pump passes them over and waits for nothing.
  const client = await connect(); t.after(() => client.end().catch(() => {}));
  const id = randomUUID(), messageId = randomUUID(), seen: string[] = [];
  // The key of its dispatch: `messageDispatchKey` in packages/adapter-postgres/src/session-messages.ts.
  await client.query("SELECT pg_advisory_lock(hashtextextended('session-message-dispatch:' || $1::text || ':' || $2::text, 0))", [projectId, messageId]);
  const read = async () => { const view = await ok(`/own-sessions/${id}`); if (seen.at(-1) !== view.activity) seen.push(view.activity); return view; };
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId, text: "改三个文件", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const { sessionId } = await until("open", read, view => view.state === "open");
  await until("the words are with the Session", async () => { await read(); return rows("SELECT 1 FROM session_message WHERE message_id=$1 AND state='queued'", [messageId]); }, found => found.length === 1);
  for (let more = 0; more < 10; more++) { await read(); await wait(100); }
  assert.deepEqual(seen, ["starting"]);
  await client.end();
  await until("idle", read, view => view.activity === "idle");
  assert.deepEqual(seen.filter(state => state !== "working"), ["starting", "idle"]);
  assert.deepEqual((await rows("SELECT state FROM session_message_processing WHERE session_id=$1", [sessionId])).map(row => row.state), ["completed"]);
});
