// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// Another model for a Session that is there: the whole service, with a stand-in engine that treats a thread's model as Codex 0.170 does. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { at, ok, origin, over, owner, projectId, restart, rows, service, serviceLog, tell, tokens, until, working } from "./own-session-harness.js";

const [SOL, KIMI] = ["gpt-6-sol", "kimi-code/kimi-for-coding"];
let one: { id: string; sessionId: string }, seatId: string, cwd: string;
const turns = (): { model: string; effort: string | null; pid: number }[] => { const lines = readFileSync(at("codex/threads.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)), ids = lines.filter(line => line.kind === "thread" && line.cwd === cwd).map(line => line.id);
  return lines.filter(line => line.kind === "asked" && ids.includes(line.threadId)); };
/** What the engine was asked to run each Turn of the Session with, one after the other. */
const asked = () => turns().map(turn => [turn.model, turn.effort]);
const command = async (more: object) => {
  const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
    body: JSON.stringify({ operationId: randomUUID(), projectId, sessionId: one.sessionId, evidenceRef: "fixture://grant", ...more }) });
  return await reply.json() as { status?: string; code?: string };
};
const change = async (model: string, reasoningEffort: string) => {
  const [now] = await rows("SELECT s.version, h.revision_id FROM runtime_session s JOIN session_execution_profile h USING (project_id, session_id) WHERE s.session_id=$1", [one.sessionId]);
  return command({ type: "runtime.session.executionProfile.revise", expectedVersion: now!.version, expectedExecutionProfileRevisionId: now!.revision_id, model, reasoningEffort,
    sandbox: "danger-full-access", approvalPolicy: "never", reason: "换型号" });
};
const changed = async (model: string, effort: string) => { const reply = await change(model, effort); assert.equal(reply.status, "applied", JSON.stringify(reply)); };
const words = (content: string) => ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content });
const say = async (content: string) => { await words(content); await over(one.id); };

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
  await words("听开关的");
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
  // Not the last one that was started: the service also starts one now and then only to ask what it can do.
  const { pid } = service(), old = turns().at(-1)!.pid; process.kill(old, "SIGKILL");
  await until("the service knows", async () => serviceLog(), log => log.includes(` pid=${old} `));
  await until("another is there", () => ok("/runtime"), view => view.available === true);
  await say("接着做"); await say("再接着做");
  assert.deepEqual(asked().slice(-2), [[KIMI, "medium"], [KIMI, "medium"]]); assert.notEqual(turns().at(-1)!.pid, old); assert.equal(service().pid, pid);
});

test("a Turn failed: the Session can be given another model, and goes on with it once it is released", async () => {
  const blocked = async () => (await rows("SELECT phase, version, cause_id, resume_message_id FROM session_recovery_gate WHERE session_id=$1", [one.sessionId]))[0]!;
  await words("出错"); await until("its gate is closed", blocked, gate => gate.phase === "blocked");
  await changed(SOL, "low"); const gate = await blocked(); assert.equal(gate.phase, "blocked", "another model alone releases nothing");
  const released = await command({ type: "runtime.session.recovery.resume", expectedVersion: gate.version, expectedCauseId: gate.cause_id, resumeMessageId: gate.resume_message_id, reason: "接着做" });
  assert.equal(released.status, "applied", JSON.stringify(released)); await say("接着做");
  assert.deepEqual(asked().at(-1), [SOL, "low"]);
  assert.equal((await rows("SELECT state FROM session_message_processing WHERE session_id=$1 ORDER BY started_at DESC LIMIT 1", [one.sessionId]))[0]!.state, "completed");
});
