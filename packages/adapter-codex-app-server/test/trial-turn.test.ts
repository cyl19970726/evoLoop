import assert from "node:assert/strict";
import test from "node:test";
import { CodexAppServerAdapter, RuntimeServerError, RuntimeUnknownError } from "../src/index.js";

type Message = Record<string, unknown>;
/** An adapter whose App Server is this script: after turn/start it plays the messages, and keeps what the adapter answers to them. */
function connected(script: Message[], acknowledge: () => Promise<Message> = async () => ({ turn: { id: "t" } })) {
  const adapter = new CodexAppServerAdapter({ expectedVersion: "codex-cli 0.166.0-alpha.6" });
  const internals = adapter as unknown as Record<string, unknown> & { receive(line: string): void };
  const requests: { method: string; params: Message }[] = [], replies: Message[] = [];
  internals.ready = true;
  internals.send = (message: Message) => { replies.push(message); };
  internals.request = async (method: string, params: Message) => {
    requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: "trial-thread" } };
    if (method === "turn/start") setImmediate(() => { for (const message of script) internals.receive(JSON.stringify(message)); });
    return method === "turn/start" ? acknowledge() : {};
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

test("a plain question is told one thing only, and may change nothing", async () => {
  const { adapter, requests } = connected([said("番茄钟网页"), ended()]);
  const result = await adapter.trialTurn({ ...spec, questionReply: null, plain: { instructions: "只回名字。" } });
  assert.equal(result.outcome === "answered" && result.text, "\n番茄钟网页");
  const { serviceName: _serviceName, ...started } = requests[0]!.params;
  assert.deepEqual(started, { cwd: "/tmp/trial", model: "gpt-6-sol", sandbox: "read-only", approvalPolicy: "never", ephemeral: true, baseInstructions: "只回名字。", config: { project_doc_max_bytes: 0 } });
});

test("nothing the copy names is started for one that looks at it; it is told so beside all the engine tells, and what it read and ran is counted", async () => {
  const command = (...commandActions: Message[]) => notice("item/completed", { turnId: "t", item: { type: "commandExecution", id: "c", command: "x", commandActions } });
  const script = [said("先看看"), command({ type: "read", path: "/tmp/trial/a.ts" }, { type: "read", path: "/tmp/trial/b.ts" }), command({ type: "read", path: "/tmp/trial/a.ts" }), command({ type: "unknown" }), said("{}"), ended()];
  const { adapter, requests } = connected(script), result = await adapter.trialTurn({ ...spec, questionReply: null, review: { instructions: "你来审。" } });
  assert.deepEqual(result, { outcome: "answered", text: "{}", asked: false, usage: null, looked: { files: 2, commands: 3 } }, "what it said last, whole");
  const { serviceName: _serviceName, ...started } = requests[0]!.params;
  assert.deepEqual(started, { cwd: "/tmp/trial", model: "gpt-6-sol", sandbox: "danger-full-access", approvalPolicy: "never", ephemeral: true, developerInstructions: "你来审。", config: { projects: { "/tmp/trial": { trust_level: "untrusted" } } } });
});

test("whoever asked for a look is told each step as it goes: a command when it begins and when it is over, what it read, wrote and changed", async () => {
  const item = { type: "commandExecution", id: "c", command: "/bin/zsh -lc 'npm test'", cwd: "/tmp/trial", commandActions: [{ type: "unknown", command: "npm test" }] };
  const { adapter } = connected([notice("item/started", { turnId: "t", item: { type: "userMessage", id: "u", content: [{ type: "text", text: "题目" }] } }), said("先看看"), notice("item/started", { turnId: "t", startedAtMs: 1_000, item: { ...item, status: "inProgress" } }),
    notice("item/completed", { turnId: "t", completedAtMs: 3_000, item: { ...item, status: "failed", exitCode: 1, durationMs: 2_000, aggregatedOutput: "1 failing\n" } }),
    notice("item/completed", { turnId: "t", item: { type: "fileChange", id: "f", status: "completed", changes: [{ path: "/tmp/trial/a.ts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-一\n+二\n" }] } }), said("{}"), ended()]);
  const steps: Message[] = [], where: unknown[] = [], result = await adapter.trialTurn({ ...spec, questionReply: null, review: { instructions: "你来审。", step: (entry, more) => { steps.push(entry as unknown as Message); where.push(more?.cwd); throw new Error("nobody's concern"); } } });
  assert.equal(result.outcome, "answered");
  assert.deepEqual(steps.map(step => [step.kind, step.state, step.body ?? step.preview]), [["message", "completed", "先看看"], ["tool", "running", "npm test"], ["tool", "failed", "npm test"], ["tool", "completed", "1 个文件 · a.ts · +1 −1"], ["message", "completed", "{}"]]);
  assert.deepEqual(where, [undefined, "/tmp/trial", "/tmp/trial", undefined, undefined]);
  assert.equal(steps[1]!.id, steps[2]!.id); assert.deepEqual([steps[2]!.exitCode, steps[2]!.durationMs, (steps[2]!.detail as Message).output], [1, 2_000, "1 failing\n"]); assert.match(((steps[3]!.files as Message[])[0]!.diff as string), /\+二/);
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

test("no answer to turn/start: the Turn may be working, so it is stopped as soon as its thread names it", async () => {
  const late = connected([], () => Promise.reject(new RuntimeUnknownError("turn/start", 3, "response timeout")));
  assert.equal((await late.adapter.trialTurn(spec)).outcome, "error");
  assert.deepEqual(late.requests.map(r => r.method), ["thread/start", "turn/start"], "nothing to stop it by yet; the thread is kept");
  const inside = late.adapter as unknown as { receive(line: string): void; trials: Map<string, unknown> };
  inside.receive(JSON.stringify(notice("turn/started", { turn: { id: "late", status: "inProgress" } })));
  assert.deepEqual(late.requests.slice(2), [{ method: "turn/interrupt", params: { threadId: "trial-thread", turnId: "late" } }, { method: "thread/unsubscribe", params: { threadId: "trial-thread" } }]);
  assert.equal(inside.trials.size, 0);
  // The thread had already named it before the answer was given up.
  const named = connected([notice("turn/started", { turn: { id: "early", status: "inProgress" } })],
    () => new Promise((_done, fail) => setTimeout(() => fail(new RuntimeUnknownError("turn/start", 3, "response timeout")), 30)));
  await named.adapter.trialTurn(spec);
  assert.deepEqual(named.requests[2], { method: "turn/interrupt", params: { threadId: "trial-thread", turnId: "early" } });
  // Refused by the App Server: there is no Turn to stop.
  const refused = connected([], () => Promise.reject(new RuntimeServerError("turn/start", -32600, "no")));
  await refused.adapter.trialTurn(spec);
  assert.deepEqual(refused.requests.map(r => r.method), ["thread/start", "turn/start", "thread/unsubscribe"]);
});

test("told to stop, a trial ends at once and its Turn with it", async () => {
  const { adapter, requests } = connected([]), halt = new AbortController();
  const waiting = adapter.trialTurn({ ...spec, signal: halt.signal });
  setTimeout(() => halt.abort(), 20);
  const result = await waiting;
  assert.match(result.outcome === "error" ? result.detail : "", /stopped/);
  assert.deepEqual(requests.slice(-2).map(r => r.method), ["turn/interrupt", "thread/unsubscribe"]);
  assert.equal((await adapter.trialTurn({ ...spec, signal: halt.signal })).outcome, "error");
  assert.equal(requests.length, 4, "one that is stopped before it begins asks nothing");
});
