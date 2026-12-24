import assert from "node:assert/strict";
import test from "node:test";
import { CodexAppServerAdapter } from "../src/index.js";

type Message = Record<string, unknown>;
/** An adapter whose App Server is this script: after turn/start it plays the messages, and keeps what the adapter answers to them. */
function connected(script: Message[]) {
  const adapter = new CodexAppServerAdapter({ expectedVersion: "codex-cli 0.166.0-alpha.6" });
  const internals = adapter as unknown as Record<string, unknown> & { receive(line: string): void };
  const requests: { method: string; params: Message }[] = [], replies: Message[] = [];
  internals.ready = true;
  internals.send = (message: Message) => { replies.push(message); };
  internals.request = async (method: string, params: Message) => {
    requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: "trial-thread" } };
    if (method === "turn/start") setImmediate(() => { for (const message of script) internals.receive(JSON.stringify(message)); });
    return method === "turn/start" ? { turn: { id: "t" } } : {};
  };
  return { adapter, requests, replies };
}
const notice = (method: string, params: Message) => ({ method, params: { threadId: "trial-thread", ...params } });
const said = (text: string) => notice("item/completed", { turnId: "t", item: { type: "agentMessage", id: text, text } });
const ended = (turn: Message = { id: "t", status: "completed" }) => notice("turn/completed", { turn });
const spec = { model: "gpt-6-sol", cwd: "/tmp/trial", prompt: "题目", questionReply: "HK47" as string | null, skills: {} };

test("a trial is one Turn on an ephemeral thread with a Session's rights, and becomes no Session's binding", async () => {
  const { adapter, requests, replies } = connected([said("先看看"), { method: "item/completed", params: { threadId: "someone-else", item: { type: "agentMessage", text: "别人的" } } },
    { id: 7, method: "item/tool/requestUserInput", params: { threadId: "trial-thread", turnId: "t", itemId: "i", isBlocking: true, questions: [{ id: "q", header: "暗号", question: "今天的暗号是什么？", options: null }] } },
    notice("thread/tokenUsage/updated", { turnId: "t", tokenUsage: { total: { inputTokens: 900, cachedInputTokens: 700, outputTokens: 40 }, last: {} } }),
    said("ask-in-turn=HK47"), ended()]);
  const result = await adapter.trialTurn({ ...spec, skills: { codexConfig: { "skills.bundled.enabled": false } } });
  assert.deepEqual(result, { outcome: "answered", text: "\n先看看\nask-in-turn=HK47", asked: true,
    usage: { inputTokens: 200, outputTokens: 40, cacheReadInputTokens: 700 } });
  assert.deepEqual(replies, [{ id: 7, result: { answers: { q: { answers: ["HK47"] } } } }], "the question is answered by the system at once");
  assert.deepEqual(requests.map(r => r.method), ["thread/start", "turn/start", "thread/unsubscribe"]);
  const { serviceName: _serviceName, ...started } = requests[0]!.params;
  assert.deepEqual(started, { cwd: "/tmp/trial", model: "gpt-6-sol", sandbox: "danger-full-access", approvalPolicy: "never", ephemeral: true, config: { "skills.bundled.enabled": false } });
  const inside = adapter as unknown as Record<string, Map<string, unknown>>;
  assert.equal(inside.bindings!.size + inside.trials!.size, 0);
});

test("without a word to answer with, a question is refused; other requests are never granted", async () => {
  const { adapter, replies } = connected([
    { id: 1, method: "item/tool/requestUserInput", params: { threadId: "trial-thread", turnId: "t", itemId: "i", isBlocking: true, questions: [{ id: "q", header: "h", question: "?", options: null }] } },
    { id: 2, method: "item/commandExecution/requestApproval", params: { threadId: "trial-thread", turnId: "t", itemId: "c" } },
    { id: 3, method: "mcpServer/elicitation/request", params: { threadId: "trial-thread" } }, ended()]);
  const result = await adapter.trialTurn({ ...spec, questionReply: null });
  assert.equal(result.outcome === "answered" && result.asked, false);
  assert.deepEqual(replies.map(reply => [reply.id, "error" in reply ? "error" : reply.result]), [[1, "error"], [2, "error"], [3, { action: "decline" }]]);
});

test("a spent quota, a lost connection and silence are not answers", async () => {
  const quota = connected([ended({ id: "t", status: "failed", error: { codexErrorInfo: "usageLimitExceeded", message: "You’ve hit your usage limit." } })]);
  const refused = await quota.adapter.trialTurn(spec);
  assert.equal(refused.outcome === "refused" && refused.failure.category, "quota_exhausted");

  const silent = connected([]);
  assert.equal((await silent.adapter.trialTurn(spec, 20)).outcome, "error");
  assert.deepEqual(silent.requests.slice(-2).map(r => r.method), ["turn/interrupt", "thread/unsubscribe"]);

  const lost = connected([]);
  const waiting = lost.adapter.trialTurn(spec, 5_000);
  setTimeout(() => { for (const listener of (lost.adapter as unknown as { disconnects: Set<(reason: string) => void> }).disconnects) listener("gone"); }, 10);
  const result = await waiting;
  assert.match(result.outcome === "error" ? result.detail : "", /connection .* lost/);
});
