// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// How many own Sessions may be open at once (`maxOpen`, two here): one that was put aside takes no slot, and everything that takes it up again needs one.
// The whole service, with a stand-in engine. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { holdsSlot } from "@evoloop/contracts/own-sessions";
import { at, colleague, mine, ok, over, rows, until } from "./own-session-harness.js";

type Reply = Awaited<ReturnType<typeof mine>>;
const making = (text: string) => ({ operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text, mode: "talk", model: "gpt-6-sol" });
const make = async (text: string) => { const request = making(text); await ok("/own-sessions", request); await over(request.id); return request.id; };
const end = async (id: string, how: "keep" | "discard" | "plain") => {
  const { version } = await ok(`/own-sessions/${id}`), { tree } = await ok(`/own-sessions/${id}/ending`);
  await ok(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: version, expectedTree: how === "keep" ? null : tree, how });
  await until(how, () => ok(`/own-sessions/${id}`), view => view.state === (how === "keep" ? "kept" : "ended"));
};
const full = (reply: Reply, words: RegExp) => { assert.deepEqual([reply.status, reply.body.code], [409, "TOO_MANY_SESSIONS"], JSON.stringify(reply.body)); assert.match(reply.body.message, words); };
const state = async (id: string) => (await ok(`/own-sessions/${id}`)).state as string;

test("one put aside takes no slot; taking it up needs one, whichever way it is done", async () => {
  const them = await colleague(), config = JSON.parse(readFileSync(at("integrations.json"), "utf8"));
  config.ownSessions.projects[0].maxOpen = 2; writeFileSync(at("integrations.json"), JSON.stringify(config), { mode: 0o600 });
  assert.equal((await ok("/own-sessions/options")).maxOpen, 2);

  const first = await make("第一个"), second = await make("第二个"), refused = making("第三个");
  full(await mine("/own-sessions", refused), /^最多同时开 2 个，先结束或者留着一个。$/);
  assert.equal((await mine(`/own-sessions/${refused.id}`)).status, 404);

  await end(first, "keep");
  // The same request goes through now: a refused one left nothing behind.
  await ok("/own-sessions", refused); await over(refused.id);
  const listed = await ok("/own-sessions") as Array<{ state: Parameters<typeof holdsSlot>[0] }>; assert.equal(listed.filter(one => holdsSlot(one.state)).length, 2, "what the page counts is what the service does");

  const { seatId } = await ok(`/own-sessions/${first}`), word = { operationId: randomUUID(), messageId: randomUUID(), content: "接着说件事" };
  const resume = { operationId: randomUUID() }, question = { operationId: randomUUID(), id: randomUUID(), seatId: them.seat, text: "改到哪了？" };
  const ways: Array<[string, unknown]> = [[`/own-sessions/${first}/resume`, resume], [`/seats/${seatId}/messages`, word], [`/own-sessions/${first}/questions`, question]];
  for (const [path, body] of ways) { full(await mine(path, body), /^最多同时开 2 个，接着做它要先结束或者留着一个。$/); assert.equal(await state(first), "kept", path); }
  // Nothing of what was refused is kept to go off later.
  assert.equal((await rows("SELECT 1 FROM agent_seat_message WHERE message_id=$1 OR content=$2", [word.messageId, question.text])).length, 0);
  assert.deepEqual((await ok(`/own-sessions/${first}/questions`)).questions, []);

  // With room for one each of them does it, asked with the very request that was refused; and asked for once more it is only answered, though there is no room left.
  await end(second, "plain");
  for (const [n, [path, body]] of ways.entries()) {
    await ok(path, body); assert.equal(await state(first), "open", path); if (n === 1) await over(first);
    full(await mine("/own-sessions", making("没位置")), /最多同时开 2 个/);
    await ok(path, body);
    await end(first, "keep");
  }
  // One that is put aside can always be ended.
  const fourth = await make("第四个"); await end(first, "plain"); await end(fourth, "plain");
});
