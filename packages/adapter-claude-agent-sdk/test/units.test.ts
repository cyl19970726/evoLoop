import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyResult, turnCost, usageOf } from "../src/classify.js";
import { TurnLedger } from "../src/ledger.js";
import { carriesUserMessage } from "../src/process.js";
import { observeInit } from "../src/context.js";
import { mayMove } from "../src/command.js";

const plain = { assistantError: null, interruptRequested: false };

test("results classify into the neutral Turn outcomes", () => {
  assert.deepEqual(classifyResult({ subtype: "success", is_error: false }, plain), { status: "completed" });
  assert.deepEqual(classifyResult({ subtype: "error_during_execution", terminal_reason: "aborted_streaming" },
    { assistantError: null, interruptRequested: true }), { status: "interrupted" });
  const unrequested = classifyResult({ subtype: "error_during_execution", terminal_reason: "aborted_streaming" }, plain);
  assert.equal(unrequested.status, "failed", "an abort nobody requested is a failure");
  const cases: Array<[Parameters<typeof classifyResult>, string, string | null]> = [
    [[{ subtype: "error_max_turns" }, plain], "budget_exceeded", "error_max_turns"],
    [[{ subtype: "success", is_error: true }, { assistantError: "rate_limit", interruptRequested: false }], "rate_limited", "rate_limit"],
    [[{ subtype: "success", is_error: true }, { assistantError: "overloaded", interruptRequested: false }], "provider_unavailable", "overloaded"],
    [[{ subtype: "success", is_error: true }, { assistantError: "model_not_found", interruptRequested: false }], "unsupported_model", "model_not_found"],
    [[{ subtype: "success", is_error: true }, { assistantError: "billing_error", interruptRequested: false }], "quota_exhausted", "billing_error"],
    [[{ subtype: "success", is_error: true }, { assistantError: "oauth_org_not_allowed", interruptRequested: false }], "authentication_failed", "oauth_org_not_allowed"],
    [[{ subtype: "error_during_execution", terminal_reason: "budget_exhausted" }, plain], "budget_exceeded", "budget_exhausted"],
    [[{ subtype: "error_during_execution", terminal_reason: "Some Text!" }, plain], "native_failure", null],
  ];
  for (const [input, category, providerCode] of cases) {
    const classified = classifyResult(...input);
    assert.equal(classified.status, "failed");
    if (classified.status !== "failed") continue;
    assert.equal(classified.error.category, category);
    assert.equal(classified.error.providerCode, providerCode);
  }
});

test("Turn cost is the difference of cumulative totals and null when unproven", () => {
  assert.equal(turnCost(0.03, 0.01), 0.02);
  assert.equal(turnCost(0.5, 0), 0.5);
  assert.equal(turnCost(null, 0), null);
  assert.equal(turnCost(0.2, null), null);
  assert.equal(turnCost(0.01, 0.4), null, "a total that went backwards proves nothing");
});

test("usage keeps unreported counts null", () => {
  assert.equal(usageOf(null), null);
  assert.deepEqual(usageOf({ input_tokens: 3, output_tokens: -1 }), { inputTokens: 3, outputTokens: null, cacheReadInputTokens: null, cacheCreationInputTokens: null });
});

test("only user-message writes count as the prompt reaching the child", () => {
  assert.equal(carriesUserMessage(`${JSON.stringify({ type: "control_request", request: { subtype: "initialize" } })}\n`), false);
  assert.equal(carriesUserMessage(`${JSON.stringify({ type: "user", message: { role: "user", content: "x" } })}\n`), true);
  assert.equal(carriesUserMessage("{not json"), true, "an unreadable write is treated as possibly sent");
});

test("the ledger tolerates a torn final line but not mid-file corruption", async () => {
  const root = await mkdtemp(join(tmpdir(), "evoloop-ledger-"));
  try {
    const ledger = new TurnLedger(root), projectId = randomUUID(), sessionId = randomUUID(), turnId = randomUUID();
    await ledger.append(projectId, sessionId, { kind: "session", at: "t", projectId, sessionId, nativeSessionId: sessionId, cwd: "/w" });
    await ledger.append(projectId, sessionId, { kind: "turn.started", at: "t", turnId, operationId: randomUUID(), input: "x", resume: false });
    await appendFile(join(root, projectId, `${sessionId}.jsonl`), '{"kind":"turn.se');
    assert.equal((await ledger.read(projectId, sessionId)).turns.length, 1);
    await appendFile(join(root, projectId, `${sessionId}.jsonl`), `\n${JSON.stringify({ kind: "turn.sent", at: "t", turnId })}\n`);
    await assert.rejects(ledger.read(projectId, sessionId), /corrupted/);
    await assert.rejects(ledger.append("../escape", sessionId, { kind: "session.archived", at: "t" }), /invalid ledger identity/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("an append after a torn final line drops the partial record instead of corrupting the ledger", async () => {
  const root = await mkdtemp(join(tmpdir(), "evoloop-ledger-"));
  try {
    const ledger = new TurnLedger(root), projectId = randomUUID(), sessionId = randomUUID(), turnId = randomUUID();
    await ledger.append(projectId, sessionId, { kind: "session", at: "t", projectId, sessionId, nativeSessionId: sessionId, cwd: "/w" });
    await ledger.append(projectId, sessionId, { kind: "turn.started", at: "t", turnId, operationId: randomUUID(), input: "x", resume: false });
    await appendFile(join(root, projectId, `${sessionId}.jsonl`), '{"kind":"turn.settled","turnId":"');
    await ledger.append(projectId, sessionId, { kind: "turn.sent", at: "t", turnId });
    await ledger.append(projectId, sessionId, { kind: "turn.process", at: "t", turnId, pid: 42 });
    const view = await ledger.read(projectId, sessionId);
    assert.equal(view.turns.length, 1);
    assert.equal(view.turns[0]!.sent, true);
    assert.equal(view.turns[0]!.pid, 42);
    assert.equal(view.turns[0]!.settled, null, "the torn record was never durable and stays absent");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init observation keeps MCP server names so an unconfigured server is visible", () => {
  const observed = observeInit({ mode: "explicit", plan: null, allowedSkills: null, instructions: null },
    { skills: ["simplify"], plugins: [], mcp_servers: [{ name: "claude.ai Fake Docs", status: "connected" }, { name: "bad\nname" }, null] }, "t");
  assert.deepEqual(observed.mcpServers, ["claude.ai Fake Docs", "unrecognized"]);
  assert.deepEqual(observeInit({ mode: "project", plan: null, allowedSkills: null, instructions: null }, {}, "t").mcpServers, []);
});

test("an API status reported by the SDK is read as a structured fact: 402 and 401 pause-worthy, 429 a rate limit, 403 a rejected request", async () => {
  const { classifyResult } = await import("../src/classify.ts");
  const fail = (status: unknown, assistantError: string | null = null) => {
    const result = classifyResult({ subtype: "error_during_execution", is_error: true, api_error_status: status } as never,
      { assistantError, interruptRequested: false });
    return result.status === "failed" ? result.error : null;
  };
  assert.equal(fail(402)?.category, "quota_exhausted"); assert.equal(fail(402)?.httpStatus, 402);
  assert.equal(fail(401)?.category, "authentication_failed");
  assert.equal(fail(429)?.category, "rate_limited");
  assert.equal(fail(403)?.category, "provider_rejected");
  assert.equal(fail(529)?.category, "provider_unavailable");
  assert.equal(fail("402")?.category, "native_failure", "a status written as text is not a structured status");
  assert.equal(fail(null)?.category, "native_failure");
  // The SDK's own class still leads; the status only fills in when the class says nothing specific.
  assert.equal(fail(402, "unknown_future_class")?.category, "quota_exhausted");
  assert.equal(fail(500, "rate_limit")?.category, "rate_limited");
});

test("where the next command begins is not known after a `cd`, or another working tree", () => {
  for (const line of ["cd web && npm test", "npm test; cd web", "(cd web && ls)", "pushd web\nls", "popd", "eval 'cd web'"]) assert.equal(mayMove("Bash", line), true, line);
  for (const line of ["npm test", "npm run abcd", "ls cdn", "git worktree add ../base"]) assert.equal(mayMove("Bash", line), false, line);
  assert.deepEqual(["EnterWorktree", "ExitWorktree", "Read", null].map(tool => mayMove(tool)), [true, true, false, false]);
});
