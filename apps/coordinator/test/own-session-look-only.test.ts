// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// A look-only own Session: what the owner typed is stored and shown exactly as typed, and the rule goes to the engine as the
// Session's own instructions, for the first Turn and for later ones, also after a restart. One without a repository has its own too. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { ownSessionPullRequestText } from "@evoloop/contracts/own-sessions";
import { LOOK_ONLY_INSTRUCTIONS, SERVICE_INSTRUCTIONS, TALK_INSTRUCTIONS } from "../src/own-sessions/snapshot.js";
import { at, ok, over, restart, rows, until } from "./own-session-harness.js";

const RULE = LOOK_ONLY_INSTRUCTIONS;
const lines = (file: string) => existsSync(at(file)) ? readFileSync(at(file), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
/** What the stand-in Codex was told on each thread/start and thread/resume, for one working directory. */
const told = (cwd: string) => lines("codex/told.jsonl").filter(value => value.cwd === cwd) as Array<{ method: string; developerInstructions: string | null; listsSteps: boolean }>;
/**
 * Every user message the stand-in Codex received in a thread of this working directory, once each, with the service's fixed
 * envelope (the operation marker and the line naming the sender) taken off: what is left is what was said.
 */
const received = (cwd: string) => {
  const threads = new Set(lines("codex/threads.jsonl").filter(value => value.kind === "thread" && value.cwd === cwd).map(value => value.id));
  const said = new Map<string, string>();
  for (const value of lines("codex/threads.jsonl"))
    if (value.kind === "item" && threads.has(value.threadId) && value.row.item.type === "userMessage")
      said.set(value.row.item.id, (value.row.item.content as Array<{ text?: string }>).map(part => part.text ?? "").join("\n"));
  return [...said.values()].map(text => {
    const envelope = /^\[evoloop-message-operation:[^\]]+\]\nOrdinary Session conversation [^\n]*\n/.exec(text);
    assert.ok(envelope, text);
    return text.slice(envelope[0].length);
  });
};
const stored = async (messageId: string) => (await rows(`SELECT a.content AS seat, m.content AS session FROM agent_seat_message a
  LEFT JOIN session_message m ON m.project_id=a.project_id AND m.message_id=a.session_message_id WHERE a.message_id=$1`, [messageId]))[0];

async function opened(mode: "look" | "branch_new" | "talk", text: string) {
  const id = randomUUID(), messageId = randomUUID();
  const made = await ok("/own-sessions", { operationId: randomUUID(), id, messageId, text, mode, ...(mode === "talk" ? {} : { repositoryId: "app" }), model: "gpt-6-sol" });
  // While the Session is not ready its first words are shown as said: exactly as typed.
  if (made.firstMessage) assert.equal(made.firstMessage.text, text);
  // One that asks has its Turn open until it is answered.
  const view = mode === "talk" ? await until("ready", () => ok(`/own-sessions/${id}`), value => value.state === "open" && !!value.sessionId) : await over(id);
  const cwd = (await rows("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]))[0]!.cwd as string;
  return { id, messageId, view, cwd };
}
const timeline = async (sessionId: string) => JSON.stringify((await ok(`/session-work/${encodeURIComponent(`owned:${sessionId}`)}/timeline?limit=50`)).entries);

test("a look-only Session: the words stay the owner's, and the rule is the Session's own instruction on every Turn", async () => {
  const typed = "看一眼 money.js 是怎么写的";
  const look = await opened("look", typed);
  await until("received", async () => received(look.cwd), value => value.length === 1);
  assert.deepEqual(received(look.cwd), [typed], "the engine gets the words as they were typed");
  assert.deepEqual(await stored(look.messageId), { seat: typed, session: typed });
  const shown = await timeline(look.view.sessionId);
  assert.ok(shown.includes(typed), shown.slice(0, 600));
  assert.ok(!shown.includes("只看代码"), "nothing is added to what the owner is shown as having said");
  assert.deepEqual(told(look.cwd).map(value => [value.method, value.developerInstructions]), [["thread/start", RULE]]);

  // A later Turn in the same thread, then one after the service starts again: the thread is resumed under the same rule.
  const later = randomUUID();
  await ok(`/seats/${look.view.seatId}/messages`, { operationId: randomUUID(), messageId: later, content: "再看 checkout.css" });
  await until("received later", async () => received(look.cwd), value => value.length === 2);
  await until("idle", () => ok(`/own-sessions/${look.id}`), value => value.activity === "idle");
  await restart();
  const after = randomUUID();
  await ok(`/seats/${look.view.seatId}/messages`, { operationId: randomUUID(), messageId: after, content: "最后看 test 目录" });
  await until("received after the restart", async () => received(look.cwd), value => value.length === 3);
  assert.deepEqual(received(look.cwd), [typed, "再看 checkout.css", "最后看 test 目录"]);
  for (const messageId of [later, after]) assert.ok(!JSON.stringify(await stored(messageId)).includes("只看代码"));
  const resumed = told(look.cwd).filter(value => value.method === "thread/resume");
  assert.ok(resumed.length >= 1, JSON.stringify(told(look.cwd)));
  for (const value of told(look.cwd)) assert.deepEqual([value.developerInstructions, value.listsSteps], [RULE, true], JSON.stringify(value));

  // A Session that may change things is told how to run and stop a service, by the same road, and nothing of looking only.
  const free = await opened("branch_new", "改 money.js");
  await until("received", async () => received(free.cwd), value => value.length === 1);
  assert.deepEqual(received(free.cwd), ["改 money.js"]);
  assert.ok(told(free.cwd).length >= 1);
  for (const value of told(free.cwd)) assert.equal(value.developerInstructions, SERVICE_INSTRUCTIONS, JSON.stringify(value));

  // The words that ask for a pull request are a message, as before, word for word: the client shows them as one line.
  assert.equal(ownSessionPullRequestText,
    "请把这个工作目录里的改动提交，推送到远端的同名分支，并为这条分支开一个 PR（已经有开着的就更新它）。做完把 PR 链接发给我。推不上去、远端有本地没有的提交时，先把它们合进来再推，不要强推。");
});

test("a Session without a repository is told to ask with the tool that asks, and what it asks makes it one that waits for its opener", async () => {
  const typed = "让我选", talk = await opened("talk", typed), work = async () => (await ok(`/session-work/${encodeURIComponent(`owned:${talk.view.sessionId}`)}`)) as { session?: { awaitingReader?: boolean }; awaitingReader?: boolean };
  await until("asked", () => rows("SELECT state FROM session_native_input_request WHERE session_id=$1", [talk.view.sessionId]), value => value.length === 1 && value[0]!.state === "pending");
  assert.deepEqual(received(talk.cwd), [typed]);
  assert.ok(told(talk.cwd).length >= 1);
  for (const value of told(talk.cwd)) assert.equal(value.developerInstructions, TALK_INSTRUCTIONS, JSON.stringify(value));
  assert.equal((await ok(`/own-sessions/${talk.id}`)).waitingYou, true, "what the client says 等你 of");
  const seen = await work(); assert.equal((seen.session ?? seen).awaitingReader, true, JSON.stringify(seen).slice(0, 600));
});

test("the steps it lists are on its page while it works and once it is done, and nothing of them is made up", async () => {
  const listed = await opened("branch_new", "列计划"), none = await opened("branch_new", "改 money.js");
  const plans = async (sessionId: string) => { const page = await ok(`/session-work/${encodeURIComponent(`owned:${sessionId}`)}/timeline?limit=50`);
    return [...page.entries, ...page.live.entries].filter((entry: { kind: string }) => entry.kind === "plan") as Array<{ state: string; body: string }>; };
  assert.deepEqual((await plans(listed.view.sessionId)).map(({ state, body }) => [state, body]), [["completed", "1. [completed] 看现在的样子\n2. [completed] 改结算页\n3. [completed] 补测试并跑通"]]);
  assert.deepEqual(await plans(none.view.sessionId), []);
});
