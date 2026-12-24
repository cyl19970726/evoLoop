/**
 * The application ended while something was on its way: at the next start the project opens, what was on its way is said to be what it is, and
 * the pages get their readings. And a project whose copy cannot be opened is said so, instead of being read for ever.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PendingOperation } from "../src/shared/bridge";
import { requestHandler } from "../src/main/requests";
import { Store, type StoredOutgoing } from "../src/main/store";
import { client, see, seeApp, Seen, service, signedIn, tempDir } from "./fixture/setup";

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
