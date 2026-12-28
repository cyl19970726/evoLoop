// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// Another model for a Session that is there: the whole service, with a stand-in engine that treats a thread's model as Codex 0.170 does. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { at, ok, origin, over, owner, projectId, restart, rows, service, tell, tokens, until, working } from "./own-session-harness.js";

const [SOL, KIMI] = ["gpt-6-sol", "kimi-code/kimi-for-coding"];
let one: { id: string; sessionId: string }, seatId: string, cwd: string;
/** What the engine was asked to run each Turn of the Session with, one after the other. */
const asked = () => { const lines = readFileSync(at("codex/threads.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)), ids = lines.filter(line => line.kind === "thread" && line.cwd === cwd).map(line => line.id);
  return lines.filter(line => line.kind === "asked" && ids.includes(line.threadId)).map(line => [line.model, line.effort]); };
const change = async (model: string, reasoningEffort: string, more = {}) => {
  const [now] = await rows("SELECT s.version, h.revision_id FROM runtime_session s JOIN session_execution_profile h USING (project_id, session_id) WHERE s.session_id=$1", [one.sessionId]);
  const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` }, body: JSON.stringify({ type: "runtime.session.executionProfile.revise",
    operationId: randomUUID(), projectId, sessionId: one.sessionId, expectedVersion: now!.version, expectedExecutionProfileRevisionId: now!.revision_id, model, reasoningEffort, sandbox: "danger-full-access", approvalPolicy: "never",
    evidenceRef: "fixture://grant", reason: "换型号", ...more }) });
  return await reply.json() as { status?: string; code?: string };
};
const changed = async (model: string, effort: string) => { const reply = await change(model, effort); assert.equal(reply.status, "applied", JSON.stringify(reply)); };
const say = async (content: string) => { await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content }); await over(one.id); };

/** Said by the first test: a `before` here would not wait for the one that starts the service. */
const open = async () => {
  one = await working(); seatId = (await ok(`/own-sessions/${one.id}`)).seatId;
  const [row] = await rows("SELECT cwd, role_id, authorization_scope FROM runtime_session WHERE session_id=$1", [one.sessionId]); cwd = row!.cwd;
  const file = at("integrations.json"), written = JSON.parse(readFileSync(file, "utf8"));
  written.runtime.grants = [{ projectId, actorId: owner, roleId: row!.role_id, authorizationScope: row!.authorization_scope, cwd, sandbox: "danger-full-access", networkAccess: true, approvalPolicy: "never", models: [SOL, KIMI] }];
  writeFileSync(file, JSON.stringify(written));
};

test("changed while a Turn runs: that one goes on as it was, the next is asked with the new model and effort", async () => {
  await open();
  assert.equal((await change(KIMI, "low")).code, "EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED", "its first Turn is not over yet");
  tell("完"); await over(one.id);
  assert.equal((await change("somebody/else", "low")).code, "FORBIDDEN");
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "听开关的" });
  await until("at work", () => ok(`/own-sessions/${one.id}`), view => view.activity === "working"); await until("asked", async () => asked().length, n => n === 2);
  await changed(KIMI, "low");
  assert.equal((await ok(`/own-sessions/${one.id}`)).activity, "working");
  tell("完"); await over(one.id);
  await say("接着做");
  assert.deepEqual(asked(), [[SOL, null], [SOL, null], [KIMI, "low"]]);
});

test("the service starts again between the change and the next Turn", async () => {
  await changed(SOL, "high"); await restart(); await say("接着做");
  assert.deepEqual(asked().at(-1), [SOL, "high"]);
});

test("the engine ends between the change and the next Turn, and another takes its place", async () => {
  await changed(KIMI, "medium");
  // Every engine is written down as it starts: the last one is the service's own.
  const { pid } = service(), engine = (): number => JSON.parse(readFileSync(at("pids"), "utf8").trim().split("\n").at(-1)!).pid, old = engine();
  process.kill(old, "SIGKILL");
  await until("another engine", async () => engine(), now => now !== old);
  await until("it is there", () => ok("/runtime"), view => view.available === true);
  await say("接着做"); await say("再接着做");
  assert.deepEqual(asked().slice(-2), [[KIMI, "medium"], [KIMI, "medium"]]); assert.equal(service().pid, pid);
});

test("a Turn failed: the Session can be given another model, and goes on with it", async () => {
  await say("出错"); await changed(SOL, "low"); await say("接着做");
  assert.deepEqual(asked().at(-1), [SOL, "low"]);
  assert.equal((await rows("SELECT state FROM session_message_processing WHERE session_id=$1 ORDER BY started_at DESC LIMIT 1", [one.sessionId]))[0]!.state, "completed");
});
