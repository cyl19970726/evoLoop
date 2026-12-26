// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// A whole service and an engine that says it does not know the model, and one that compacts in circles: where a person reads it, when it goes,
// and that whoever looks is told to read again. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { crash, mine, ok, origin, projectId, restart, rows, theirs, until } from "./own-session-harness.js";

const health = async () => (await fetch(`${origin}/health`)).json() as Promise<{ status: string; sessionTroubles: Record<string, number> }>;
const states = async (sessionId: string) => (await rows<{ state: string }>("SELECT state FROM project_event WHERE project_id=$1 AND kind='session.state' AND object_id=$2 ORDER BY seq", [projectId, sessionId])).map(row => row.state);

test("what is wrong with the engine is read at the Session, its seat and in a number, and is gone with its cause", async () => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "认不出型号", mode: "talk", model: "gpt-6-sol" });
  const own = () => ok(`/own-sessions/${id}`), idle = (value: any) => value.state === "open" && value.activity === "idle";
  const { seatId, sessionId, sessionKey } = await until("open and idle", own, idle);
  const say = async (content: string) => { const messageId = randomUUID(); await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId, content }); };
  const everywhere = async () => {
    const [one, list, seat, work] = await Promise.all([own(), ok("/own-sessions"), ok(`/seats/${seatId}`), ok(`/session-work/${sessionKey}`)]);
    const read = [one, (list.items ?? list).find((value: any) => value.id === id), seat.seat, work.session].map(value => value.troubles ?? null);
    for (const value of read) assert.deepEqual(value, read[0]);
    return read[0] as Array<Record<string, unknown>> | null;
  };

  const [unknown, ...more] = (await everywhere())!;
  assert.deepEqual([more, { ...unknown, since: "" }], [[], { kind: "model_unknown", since: "", model: "gpt-6-sol", words: "引擎认不出现在用的型号，按默认设置在跑，可能变慢或出错。" }]);
  assert.deepEqual([(await health()).status, (await health()).sessionTroubles], ["ok", { model_unknown: 1, compacting_in_circles: 0 }]);
  assert.ok(!JSON.stringify(await health()).includes(sessionId) && !JSON.stringify(await health()).includes("gpt-6-sol"), "open to everyone: a number and nothing else");
  assert.equal((await theirs(`/session-work/${sessionKey}`)).status, 404, "somebody's own Session stays their own");

  // The Turn begins, it ends, and once more because the trouble went: that is what makes a client read again.
  const before = (await states(sessionId)).length;
  await say("再说一句"); await until("without it", everywhere, value => value === null); await until("idle", own, idle);
  assert.deepEqual((await health()).sessionTroubles, { model_unknown: 0, compacting_in_circles: 0 });
  await until("told again", async () => (await states(sessionId)).length - before, more => more >= 3);

  await say("原地打转，认不出型号");
  const both = await until("in circles", everywhere, value => (value?.[0]?.times as number) >= 3);
  assert.deepEqual([both!.map(value => value.kind), both![0]!.percent, both![0]!.words], [["compacting_in_circles", "model_unknown"], 91, `在原地打转：记忆压缩了 ${both![0]!.times} 次，每次压完还占 91%，读几样就又满了。`]);
  assert.deepEqual((await health()).sessionTroubles, { model_unknown: 1, compacting_in_circles: 1 });
  assert.equal((await own()).activity, "working", "the state means what it always meant");
});

test("nothing old is shown after a restart, and whoever looked is told, also when the Session does nothing", async () => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "认不出型号", mode: "talk", model: "gpt-6-sol" });
  const own = async () => (await mine(`/own-sessions/${id}`)).body;
  const { sessionId } = await until("open and idle", own, value => value.state === "open" && value.activity === "idle" && !!value.troubles);
  const before = await until("settled", () => states(sessionId), value => value.at(-1) === "idle");
  await restart();
  assert.deepEqual([(await own()).troubles, (await health()).sessionTroubles], [undefined, { model_unknown: 0, compacting_in_circles: 0 }]);
  assert.deepEqual((await states(sessionId)).slice(before.length), ["idle"]);
  await crash();
  assert.deepEqual([(await own()).troubles, (await health()).sessionTroubles], [undefined, { model_unknown: 0, compacting_in_circles: 0 }]);
});
