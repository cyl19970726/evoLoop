// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The owner changes the model of a Session of their own, and how deep it thinks: the whole service, with a stand-in engine that treats a thread's model as Codex
// 0.170 does. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { as, at, crash, mine, ok, origin, over, projectId, restart, rows, tell, theirs, tokens, until, working } from "./own-session-harness.js";

const [SOL, KIMI] = ["gpt-6-sol", "kimi-code/kimi-for-coding"], sol = { model: SOL, name: "GPT", runtime: "codex" }, kimi = { model: KIMI, name: "Kimi", runtime: "codex" };
let id: string, seatId: string;
const view = () => ok(`/own-sessions/${id}`);
/** What the engine was asked to run each Turn of a Session with, one after the other. */
const asked = async (one = id) => { const lines = readFileSync(at("codex/threads.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)), [{ cwd } = { cwd: "" }] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [one]);
  const ids = lines.filter(line => line.kind === "thread" && line.cwd === cwd).map(line => line.id); return lines.filter(line => line.kind === "asked" && ids.includes(line.threadId)).map(line => [line.model, line.effort]); };
const request = async (model: string, effort: string | null, more = {}) => ({ operationId: randomUUID(), expectedVersion: (await view()).version, model, effort, ...more });
/** Looked at again when the background wrote on the Session between the reading and the press. */
const change = async (model: string, effort: string | null) => { for (;;) { const { status, body } = await mine(`/own-sessions/${id}/model`, await request(model, effort)); if (body.code === "VERSION_CONFLICT") continue; assert.equal(status, 200, JSON.stringify(body)); return body; } };
const words = (content: string) => ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content });
const say = async (content: string) => { await words(content); await over(id); };
const settled = () => until("nothing waits to be answered with", async () => (await rows("SELECT model_change FROM own_session WHERE own_session_id=$1", [id]))[0]!.model_change, value => value === null);
const revisions = async () => (await rows<{ n: number }>("SELECT count(*)::int AS n FROM session_execution_profile_revision r JOIN own_session o ON o.session_id=r.session_id WHERE o.own_session_id=$1", [id]))[0]!.n;

/** Said by the first test: a `before` here would not wait for the one that starts the service. */
const open = async () => {
  const file = at("integrations.json"), written = JSON.parse(readFileSync(file, "utf8"));
  written.ownSessions.projects[0].models = [{ ...sol, default: true }, kimi]; writeFileSync(file, JSON.stringify(written));
  ({ id } = await working()); ({ seatId } = await view());
};

test("changed while a Turn runs: that one goes on as it was, and the next is asked with the new model and effort", async () => {
  await open();
  assert.deepEqual((await ok("/own-sessions/options")).models, [{ ...sol, default: true, efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium", takesImages: false }, { ...kimi, default: false, efforts: ["low", "high"], defaultEffort: "high", takesImages: false }]);
  tell("完"); await over(id); await words("听开关的"); await until("asked", asked, turns => turns.length === 2);
  const { session, effortInstead } = await change(KIMI, "low");
  assert.deepEqual([session.model, session.effort, session.next, session.activity, effortInstead], [sol, null, { model: kimi, effort: "low" }, "working", null]);
  tell("完"); await over(id); await say("接着做");
  assert.deepEqual(await asked(), [[SOL, null], [SOL, null], [KIMI, "low"]]);
  await settled(); const after = await view(); assert.deepEqual([after.model, after.effort, after.next, after.modelProblem, after.modelRefused], [kimi, "low", null, null, null]);
});

/** Another one than the tests here go on with, begun with GPT. */
const begin = async (text: string) => { const body = { operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text, mode: "branch_new", repositoryId: "app", model: SOL }; await ok("/own-sessions", body); return body.id; };
const changeOf = async (one: string, model: string, effort: string | null) => { for (;;) { const { version } = await ok(`/own-sessions/${one}`), { status, body } = await mine(`/own-sessions/${one}/model`, { operationId: randomUUID(), expectedVersion: version, model, effort });
  if (body.code === "VERSION_CONFLICT") continue; assert.equal(status, 200, JSON.stringify(body)); return body.session; } };

test("changed while the first Turn runs, and words wait behind it: they get the new one", async () => {
  const { id: one } = await working(), now = () => ok(`/own-sessions/${one}`), first = await now();
  const session = await changeOf(one, KIMI, "low"); assert.deepEqual([session.model, session.next, session.activity], [sol, { model: kimi, effort: "low" }, "working"]);
  await ok(`/seats/${first.seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "接着做", whenBusy: "queue" }); tell("完");
  await until("both are over", () => asked(one), turns => turns.length === 2); await over(one); assert.deepEqual(await asked(one), [[SOL, null], [KIMI, "low"]]);
  await until("it is in use", now, view => view.model.model === KIMI && view.next === null);
});

test("changed while the working directory is still being made: it is made once, and the first Turn is asked with the new one", async () => {
  const file = at("integrations.json"), before = readFileSync(file, "utf8"), written = JSON.parse(before), made = at("made"), go = at("go");
  written.ownSessions.projects[0].repositories[0].prepare = ["/bin/sh", "-c", `echo x >> '${made}'; until [ -f '${go}' ]; do sleep 0.1; done`]; writeFileSync(file, JSON.stringify(written));
  try {
    const one = await begin("看看"), now = () => ok(`/own-sessions/${one}`); await until("it is being made", async () => existsSync(made), yes => yes);
    const session = await changeOf(one, KIMI, "high"); assert.deepEqual([session.state, session.model, session.next], ["preparing", sol, { model: kimi, effort: "high" }]);
    // Chosen again before anything began: the last one counts.
    await changeOf(one, SOL, "low"); await changeOf(one, KIMI, "low"); writeFileSync(go, "");
    await over(one); assert.deepEqual(await asked(one), [[KIMI, "low"]]); assert.equal(readFileSync(made, "utf8"), "x\n");
    const after = await until("it is in use", now, view => view.model.model === KIMI && view.next === null); assert.deepEqual([after.effort, after.modelProblem], ["low", null]);
  } finally { writeFileSync(file, before); }
});

test("refused, and nothing changes: a model that is not offered, somebody else's Session, a Session seen before it changed", async () => {
  const before = await revisions(), unknown = await mine(`/own-sessions/${id}/model`, await request("somebody/else", null)); assert.deepEqual([unknown.status, unknown.body.code], [409, "MODEL_NOT_AUTHORIZED"]);
  for (const other of [theirs, as(tokens.leader)]) { const reply = await other(`/own-sessions/${id}/model`, await request(SOL, null)); assert.ok([403, 404].includes(reply.status), JSON.stringify(reply)); }
  assert.equal((await mine(`/own-sessions/${id}/model`, await request(SOL, null, { expectedVersion: 1 }))).body.code, "VERSION_CONFLICT");
  assert.equal(await revisions(), before); assert.deepEqual((await view()).model, kimi);
});

test("changed again while the new one runs: that one is in use, and what the Session goes back to once it has answered", async () => {
  await change(SOL, "low"); const before = (await asked()).length; await words("听开关的"); await until("asked", asked, turns => turns.length === before + 1);
  const { session } = await change(KIMI, "high"); assert.deepEqual([session.model, session.effort, session.next], [sol, "low", { model: kimi, effort: "high" }]);
  const back = async () => (await rows("SELECT model_change->'from'->>'model' AS model FROM own_session WHERE own_session_id=$1", [id]))[0]!.model;
  assert.equal(await back(), KIMI); tell("完"); await over(id); await until("it has answered", back, model => model === SOL);
  await words("不收这个型号"); const refused = await until("back", view, value => value.modelProblem !== null && value.activity === "idle");
  assert.deepEqual([refused.model, refused.effort, refused.next], [sol, "low", null]); assert.match(refused.modelProblem, /^没换成，还在用 GPT：Kimi /);
  await change(KIMI, "low"); await say("接着做"); await settled();
});

test("the new one worked and then failed: it is in use, also when another is chosen, and it is what the Session goes back to", async () => {
  await change(SOL, "low"); await say("接着做"); await settled(); const before = (await asked()).length;
  await change(KIMI, "high"); await words("听开关的"); await until("asked", asked, turns => turns.length === before + 1); tell("满"); await until("it has failed", view, value => value.activity === "blocked"); await settled();
  assert.deepEqual([(await view()).model, (await view()).next], [kimi, null]);
  const { session } = await change(SOL, "high"); assert.deepEqual([session.model, session.effort, session.next], [kimi, "high", { model: sol, effort: "high" }]);
  await words("不收这个型号"); const refused = await until("back", view, value => value.modelProblem !== null && value.activity === "idle");
  assert.deepEqual([refused.model, refused.effort, refused.next], [kimi, "high", null]); assert.match(refused.modelProblem, /^没换成，还在用 Kimi：GPT /);
  await change(KIMI, "low"); await say("接着做"); await settled();
});

test("changed while a Turn runs that only then fails for its model's sake: the words after it go to the new one, with nobody pressing anything", async () => {
  const failed = async () => (await rows("SELECT 1 FROM session_message_processing p JOIN own_session o ON o.session_id=p.session_id WHERE o.own_session_id=$1 AND p.failure_category='context_window_exceeded'", [id])).length, before = await failed();
  await words("听开关的"); await until("at work", view, value => value.activity === "working"); await change(SOL, "low"); tell("满"); await until("it has failed", failed, n => n === before + 1);
  await say("接着做"); assert.deepEqual((await asked()).at(-1), [SOL, "low"]); await settled(); await change(KIMI, "low"); await say("接着做"); await settled();
});

test("a level the model does not take gives way to its own default, and the reply says so; asked twice under one number it is done once", async () => {
  const press = await request(KIMI, "medium"), first = await ok(`/own-sessions/${id}/model`, press), count = await revisions();
  assert.deepEqual([first.session.next, first.effortInstead], [{ model: kimi, effort: "high" }, { asked: "medium", used: "high" }]);
  assert.deepEqual((await ok(`/own-sessions/${id}/model`, press)).effortInstead, first.effortInstead); assert.equal(await revisions(), count);
  assert.equal((await mine(`/own-sessions/${id}/model`, { ...press, effort: "low" })).body.code, "OPERATION_REUSED");
});

test("the service starts again, or is killed, between the change and the next Turn: it is still the new one", async () => {
  await change(SOL, "xhigh"); await restart(); assert.deepEqual((await view()).next, { model: sol, effort: "xhigh" }); await say("接着做"); assert.deepEqual((await asked()).at(-1), [SOL, "xhigh"]);
  await settled(); await change(KIMI, null); await crash(); await say("接着做"); assert.deepEqual((await asked()).at(-1), [KIMI, "high"]); await settled();
});

test("the engine does not take the new model: the Session stays with the one before, says so, and goes on taking words", async () => {
  await change(SOL, "low"); await words("不收这个型号");
  // Once it says so its gate is open as well: others would open it too, some time later.
  const refused = await until("back", view, value => value.modelProblem !== null); assert.equal(refused.activity, "idle");
  assert.deepEqual([refused.model, refused.effort, refused.next, refused.modelRefused], [kimi, "high", null, { model: sol, effort: "low", code: null }]); assert.match(refused.modelProblem, /^没换成，还在用 Kimi：GPT /);
  await say("接着做"); assert.deepEqual((await asked()).slice(-2), [[SOL, "low"], [KIMI, "high"]]);
  assert.equal((await rows("SELECT p.state FROM session_message_processing p JOIN own_session o ON o.session_id=p.session_id WHERE o.own_session_id=$1 ORDER BY p.started_at DESC LIMIT 1", [id]))[0]!.state, "completed");
  assert.equal((await view()).modelRefused.model.model, SOL, "kept until the next change that is asked for");
  await change(SOL, "low"); assert.equal((await view()).modelProblem, null); await say("接着做"); await settled();
});

test("an effort chosen for a new Session is what its first Turn is asked with; one the model has not is refused", async () => {
  const create = (effort: string) => ({ operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text: "看看", mode: "look", repositoryId: "app", model: KIMI, effort });
  const no = await mine("/own-sessions", create("medium")); assert.deepEqual([no.status, no.body.code], [409, "REASONING_EFFORT_UNSUPPORTED"]);
  const yes = create("low"); assert.equal((await ok("/own-sessions", yes)).effort, "low"); await over(yes.id); assert.deepEqual(await asked(yes.id), [[KIMI, "low"]]);
});

test("the one before has to sum up first and has no quota left: that has its own name", async () => {
  await change(KIMI, "low"); await words("先整理");
  const refused = await until("back", view, value => value.modelProblem !== null); assert.equal(refused.modelRefused.code, "OWN_SESSION_OLD_MODEL_SPENT"); assert.match(refused.modelProblem, /^没换成：引擎要先让旧型号整理前面的话，旧型号没额度了/); assert.deepEqual(refused.model, sol);
  // Chosen again it is tried again, and it is still the quota of the one before: nothing else is paused.
  await change(KIMI, "high"); await words("先整理"); const again = await until("back again", view, value => value.modelRefused?.effort === "high"); assert.equal(again.modelRefused.code, "OWN_SESSION_OLD_MODEL_SPENT"); assert.deepEqual(again.model, sol);
  assert.deepEqual((await rows("SELECT account FROM runtime_provider_hold WHERE state='held'")).map(row => row.account), [""]);
  await release(); await change(KIMI, "high"); await say("接着做"); assert.deepEqual((await asked()).at(-1), [KIMI, "high"]); await settled();
});

test("no quota left: another account answers at once, with the words that waited; the other Sessions of the spent one stay paused, and go on when it is back", async () => {
  const other = await working(), there = (await ok(`/own-sessions/${other.id}`)).seatId; tell("完"); await over(other.id); const before = await asked(other.id);
  await change(SOL, "low"); await say("接着做"); await settled(); await words("没额度"); await until("it is stopped", view, value => value.activity === "blocked");
  await words("还在吗"); await ok(`/seats/${there}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "你呢" });
  // Behind its closed gate the first keeps them at the seat; the other was handed them, and says why they wait.
  await until("both wait", () => rows(`SELECT w.content, w.state, m.state AS there, m.blocked_reason FROM agent_seat_message w LEFT JOIN session_message m ON m.project_id=w.project_id AND m.message_id=w.session_message_id
    WHERE w.content IN ('还在吗','你呢')`), both => both.length === 2 && both.every(one => one.content === "还在吗" ? one.state === "held" : one.there === "queued" && /^PROVIDER_HELD/.test(one.blocked_reason ?? "")));
  // With the press itself: others would open it as well, some time later.
  await change(KIMI, "low"); assert.notEqual((await rows("SELECT g.phase FROM session_recovery_gate g JOIN own_session o ON o.project_id=g.project_id AND o.session_id=g.session_id WHERE o.own_session_id=$1", [id]))[0]!.phase, "blocked");
  await over(id); assert.deepEqual((await asked()).at(-1), [KIMI, "low"]); assert.deepEqual(await asked(other.id), before);
  await release(); await over(other.id); assert.deepEqual((await asked(other.id)).slice(before.length), [[SOL, null]]); await settled();
});
/** Somebody saw that the quota is back. */
async function release() {
  const [hold] = await until("one account is paused", () => rows("SELECT hold_id, version, account FROM runtime_provider_hold WHERE project_id=$1 AND state='held'", [projectId]), held => held.length === 1); assert.equal(hold!.account, "");
  const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` }, body: JSON.stringify({ type: "runtime.providerHold.release", operationId: randomUUID(), projectId, provider: "codex",
    holdId: hold!.hold_id, expectedVersion: hold!.version, evidenceRef: "fixture://quota", reason: "有额度了" }) }), result = await reply.json(); assert.equal(result.status, "applied", JSON.stringify(result));
}
