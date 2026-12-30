// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// An own Session is named by its own model after its first Turn, and by a word of its owner, in a whole service (docs/architecture/own-sessions.md §4).
// Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { press, type Session } from "./own-session-commands.js";
import { at, ok, over, restart, rows, until, wait, working } from "./own-session-harness.js";

const answers = (name: string) => writeFileSync(at("switch/name"), name);
const asked = () => existsSync(at("codex/questions.jsonl")) ? readFileSync(at("codex/questions.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
const open = async (text: string, more: Record<string, unknown> = {}) => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol", ...more });
  return id;
};
const titled = (id: string, title: string) => until(`named ${title}`, () => ok(`/own-sessions/${id}`), view => view.title === title);
const say = (seatId: string, text: string) => ok(`/seats/${seatId}/messages`, { messageId: randomUUID(), operationId: randomUUID(), content: text, whenBusy: "queue" });

test("after its first Turn it has a short name; the owner's stands, said or given; the question leaves nothing in the Session", async () => {
  answers("金额显示");
  const first = "把金额的显示改一下，千位要有逗号，负数用红字，还有小数点后面只留两位，别忘了测试", id = await open(first);
  const before = await ok(`/own-sessions/${id}`); assert.ok(first.startsWith(before.title.slice(0, -1)), before.title);
  const view = await titled(id, "金额显示"), [question] = asked();
  assert.deepEqual([question.model, question.sandbox, question.config.project_doc_max_bytes], ["gpt-6-sol", "read-only", 0]);
  assert.ok(question.text.includes(first) && question.text.includes("收到。"), "what it answered is there as well");
  assert.equal(view.firstWords, first, "all it was told first, whatever its name is now");
  const list = await ok("/own-sessions"); assert.equal((list.items ?? list).find((one: { id: string }) => one.id === id).firstWords, first);
  // Nothing was said in the Session by that, and the list keeps its order.
  const [row] = await rows("SELECT last_at,seat_id FROM own_session WHERE own_session_id=$1", [id]); assert.equal((row!.last_at as Date).toISOString() < view.repliedAt, true);
  const timeline = JSON.stringify((await ok(`/session-work/${encodeURIComponent(view.sessionKey)}/timeline?limit=50`)).entries);
  assert.ok(!timeline.includes("起个名字") && !timeline.includes("金额显示"));

  const given = await ok(`/own-sessions/${id}/rename`, { operationId: randomUUID(), expectedVersion: view.version, title: "我起的名字" });
  answers("不该用的"); await restart(); await over(id); await wait(3000);
  assert.equal((await ok(`/own-sessions/${id}`)).title, given.title, "also after a restart");
  answers("逗号和红字"); await say(row!.seat_id, "名字改成逗号和红字"); await titled(id, "逗号和红字");
  // One that goes on from it has its name, and keeps it.
  await over(id); answers("不该用的"); const next = await open("接着做", { continues: id }); await over(next); await wait(3000);
  assert.equal((await ok(`/own-sessions/${next}`)).title, "逗号和红字");
});

test("a model that gives none leaves the first words", async () => {
  rmSync(at("switch/name")); const count = asked().length, id = await open("看看这个"); await over(id);
  await until("it was asked", async () => asked().length, n => n > count); await wait(500);
  assert.equal((await ok(`/own-sessions/${id}`)).title, "看看这个");
});

test("a Turn that was stopped is not one to be named after; the next one that is done is", async () => {
  answers("看开关"); const count = asked().length, { id, sessionId } = await working();
  await press({ sessionId } as Session); await wait(3000);
  const view = await ok(`/own-sessions/${id}`); assert.deepEqual([asked().length, view.title], [count, "听开关的"]);
  await say(view.seatId, "接着做"); await titled(id, "看开关");
});

test("a name asked for while the model still thinks of the first one is the one it gets", async () => {
  answers("自动起的"); writeFileSync(at("switch/name-later"), ""); const count = asked().length, id = await open("把导出再改快一点");
  await until("it is asked", async () => asked().length, n => n > count); await over(id);
  await say((await ok(`/own-sessions/${id}`)).seatId, "改名叫乙"); await wait(500);
  answers("乙"); rmSync(at("switch/name-later")); await titled(id, "乙");
});
