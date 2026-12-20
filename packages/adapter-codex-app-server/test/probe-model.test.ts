import assert from "node:assert/strict";
import test from "node:test";
import { CodexAppServerAdapter } from "../src/index.js";

/** An adapter whose App Server is this function: it sees each request and may answer with a notification of its own. */
function connected(answer: (turn: (value: Record<string, unknown>) => void) => void) {
  const adapter = new CodexAppServerAdapter({ expectedVersion: "codex-cli 0.166.0-alpha.6" });
  const internals = adapter as unknown as Record<string, unknown> & { receive(line: string): void };
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  internals.ready = true;
  internals.request = async (method: string, params: Record<string, unknown>) => {
    requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: "probe-thread" } };
    if (method === "turn/start") setImmediate(() => answer(turn => internals.receive(JSON.stringify({ method: "turn/completed", params: { threadId: "probe-thread", turn } }))));
    return method === "turn/start" ? { turn: { id: "t" } } : {};
  };
  return { adapter, requests };
}

test("a probe is one Turn on an ephemeral read-only thread that becomes no Session's binding", async () => {
  const { adapter, requests } = connected(done => done({ id: "t", status: "completed" }));
  assert.deepEqual(await adapter.probeModel({ model: "gpt-6-sol", cwd: "/tmp/probe" }), { outcome: "passed" });
  assert.deepEqual(requests.map(r => r.method), ["thread/start", "turn/start", "thread/unsubscribe"]);
  const { ephemeral, sandbox, approvalPolicy, model, cwd } = requests[0]!.params;
  assert.deepEqual({ ephemeral, sandbox, approvalPolicy, model, cwd },
    { ephemeral: true, sandbox: "read-only", approvalPolicy: "never", model: "gpt-6-sol", cwd: "/tmp/probe" });
  assert.equal((adapter as unknown as { bindings: Map<string, unknown> }).bindings.size, 0);
  assert.equal((adapter as unknown as { probes: Map<string, unknown> }).probes.size, 0);
});

test("a refused probe carries the provider's own category and new reset time", async () => {
  const { adapter } = connected(done => done({ id: "t", status: "failed", error: { codexErrorInfo: "usageLimitExceeded",
    message: "You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 21st, 2026 11:51 AM." } }));
  const result = await adapter.probeModel({ model: null, cwd: "/tmp/probe" });
  assert.equal(result.outcome, "refused");
  assert.equal(result.outcome === "refused" && result.failure.category, "quota_exhausted");
  assert.equal(result.outcome === "refused" && result.failure.quotaResetAt, new Date(2026, 11, 21, 11, 51).toISOString());
});

test("a probe nobody answers ends as an error and lets go of its thread", async () => {
  const { adapter, requests } = connected(() => undefined);
  const result = await adapter.probeModel({ model: null, cwd: "/tmp/probe" }, 20);
  assert.equal(result.outcome, "error");
  assert.deepEqual(requests.slice(-2).map(r => r.method), ["turn/interrupt", "thread/unsubscribe"]);
});
