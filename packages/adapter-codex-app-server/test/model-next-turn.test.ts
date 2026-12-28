// Another model from the next Turn on, where the App Server has no `thread/settings/update` (Codex 0.170.0). The App Server here answers as the real
// one was seen to: a Thread it has loaded keeps its model when it is resumed with another, one it has not loaded takes it, and `turn/start` changes it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RuntimeBinding } from "@evoloop/contracts/runtime";
import { CodexAppServerAdapter } from "../src/index.js";

const [A, B, C] = ["model-a", "model-b", "model-c"];
const bindingWith = (model: string, revision: number, earlierModels?: string[], effort = "high"): RuntimeBinding => ({
  sessionId: "session", roleId: "role", projectId: "project", nativeThreadId: "thread", nativeSessionId: "thread", cwd: "/tmp/model", authorizationScope: "project",
  owner: "evoloop-codex-app-server", resumeProfile: { actorId: "owner", model, reasoningEffort: effort, sandbox: "danger-full-access", approvalPolicy: "never",
    executionProfileRevisionId: `revision-${revision}`, ...(earlierModels ? { earlierModels } : {}) } });

function engine(model: string, status = "idle", expectedVersion = "codex-cli 0.170.0") {
  const adapter = new CodexAppServerAdapter({ expectedVersion, verifyBinding: async () => true }), thread = { model, status, turns: 0 };
  const sent: Array<{ method: string; model: string | undefined; effort: string | undefined }> = [];
  Object.assign(adapter as unknown as Record<string, unknown>, { ready: true, request: async (method: string, params: Record<string, string>) => {
    sent.push({ method, model: params.model, effort: params.effort });
    const said = { id: "thread", sessionId: "thread", cwd: "/tmp/model" };
    if (method === "thread/read") return { thread: { ...said, model: thread.model, status: { type: thread.status } } };
    if (method === "thread/resume") {
      if (thread.status === "notLoaded") Object.assign(thread, { status: "idle", model: params.model });
      return { thread: { ...said, model: thread.model, status: { type: thread.status } }, model: thread.model, modelProvider: "gateway", cwd: said.cwd, approvalPolicy: "never", sandbox: { type: "dangerFullAccess" } };
    }
    if (method === "turn/start") {
      Object.assign(thread, { model: params.model, status: "active", turns: thread.turns + 1 });
      return { turn: { id: `turn-${thread.turns}`, status: "inProgress", completedAt: null, items: [] } };
    }
    if (method === "turn/steer") return { turnId: params.expectedTurnId };
    if (method === "thread/turns/list") return { data: [{ id: `turn-${thread.turns}`, status: thread.status === "active" ? "inProgress" : "failed", completedAt: thread.status === "active" ? null : 1_700_000_001 }], nextCursor: null };
    assert.fail(method);
  } });
  const say = async (binding: RuntimeBinding, operation: string) => {
    await adapter.registerBinding(binding);
    const admitted = await adapter.qualifyConversationThread(binding);
    return admitted.available ? { reason: null, turn: await adapter.startConversationTurn(binding, "go on", operation) } : { reason: admitted.reason, turn: null };
  };
  return { adapter, thread, sent, say };
}

test("the next Turn is sent with the new model and effort while the Thread still names the one before; from then on only the new one stands", async () => {
  const { adapter, thread, sent, say } = engine(A);
  await adapter.registerBinding(bindingWith(A, 1));
  const { turn } = await say(bindingWith(B, 2, [A], "low"), "operation-1");
  assert.deepEqual(sent.find(call => call.method === "turn/start"), { method: "turn/start", model: B, effort: "low" });
  assert.equal(turn!.observedModel, B, "what the Thread names once it has begun");
  thread.status = "idle";
  assert.equal((await say(bindingWith(B, 2), "operation-2")).reason, null);
  Object.assign(thread, { status: "idle", model: A });
  assert.match((await say(bindingWith(B, 2), "operation-3")).reason!, /model differs/, "a Turn has begun with the new one: the one before is another model now");
});

test("the engine or the service was started again in between: the Thread is not loaded, names the model before, and takes the new one", async () => {
  const { sent, say } = engine(A, "notLoaded"), started = await say(bindingWith(B, 2, [A]), "operation-1");
  assert.equal(started.reason, null);
  assert.deepEqual(sent.filter(call => call.model).map(call => [call.method, call.model]), [["thread/resume", B], ["turn/start", B]]);
});

test("changed twice before any Turn: each of those before stands, any other model does not", async () => {
  for (const [named, stands] of [[A, true], [B, true], ["somebody-else", false]] as const) {
    const { sent, say } = engine(named), { reason } = await say(bindingWith(C, 3, [A, B]), "operation-1");
    assert.equal(reason === null, stands, named);
    assert.equal(sent.some(call => call.method === "turn/start"), stands);
  }
});

test("the last Turn failed and left the Thread in error: the next one still goes to the new model", async () => {
  const { sent, say } = engine(A, "systemError");
  assert.equal((await say(bindingWith(B, 2, [A]), "operation-1")).reason, null);
  assert.equal(sent.find(call => call.method === "turn/start")!.model, B);
});

test("changed while a Turn runs: words put into that Turn still reach it", async () => {
  const { adapter } = engine(A, "active"), binding = bindingWith(B, 2, [A]);
  await adapter.registerBinding(bindingWith(A, 1)); await adapter.registerBinding(binding);
  assert.equal((await adapter.steerTurn(binding, "turn-0", "one more thing", "input-1")).turnId, "turn-0");
});

test("only the model, the effort and their revision may differ from what is registered, and only where the next Turn carries them", async () => {
  const { adapter } = engine(A); await adapter.registerBinding(bindingWith(A, 1));
  const other = bindingWith(B, 2, [A]);
  for (const changed of [{ ...other, cwd: "/tmp/elsewhere" }, { ...other, authorizationScope: "other" }, { ...other, resumeProfile: { ...other.resumeProfile!, actorId: "somebody" } },
    { ...other, resumeProfile: { ...other.resumeProfile!, sandbox: "read-only" as const } }]) await assert.rejects(adapter.registerBinding(changed), /conflicting runtime binding/);
  await adapter.registerBinding(other);
  const switches = engine(A, "idle", "codex-cli 0.166.0-alpha.6"); await switches.adapter.registerBinding(bindingWith(A, 1));
  await assert.rejects(switches.adapter.registerBinding(other), /conflicting runtime binding/, "this one is told by thread/settings/update");
  const fresh = engine(A, "idle", "codex-cli 0.166.0-alpha.6");
  assert.match((await fresh.say(other, "operation-1")).reason!, /model differs/, "and its Thread names the new one before any Turn");
});

test("a change that is asked of the Thread itself is confirmed by the new model only: the one before is no answer to it", async () => {
  for (const expectedVersion of ["codex-cli 0.166.0-alpha.6", "codex-cli 0.170.0"]) for (const answers of [A, B]) {
    const adapter = new CodexAppServerAdapter({ expectedVersion, verifyBinding: async () => true, authorizeExecutionProfileActivation: async () => true });
    const said = { id: "thread", sessionId: "thread", cwd: "/tmp/model" };
    Object.assign(adapter as unknown as Record<string, unknown>, { ready: true, request: async (method: string) => {
      if (method === "thread/read") return { thread: { ...said, model: A, status: { type: "notLoaded" } } };
      if (method === "thread/resume") return { thread: { ...said, model: answers, status: { type: "idle" } }, model: answers, modelProvider: "gateway", cwd: said.cwd, approvalPolicy: "never", sandbox: { type: "dangerFullAccess" } };
      if (method === "thread/turns/list") return { data: [], nextCursor: null };
      assert.fail(method);
    } });
    const { reasoningEffort: _none, ...profile } = bindingWith(A, 1).resumeProfile!, now: RuntimeBinding = { ...bindingWith(A, 1), resumeProfile: profile };
    const activated = adapter.activateExecutionProfile(now, { actorId: "owner", sessionId: "session", roleId: "role", projectId: "project", cwd: said.cwd, authorizationScope: "project", model: B,
      sandbox: "danger-full-access", approvalPolicy: "never", executionProfileRevisionId: "revision-2" }, "revision-2", "operation-1");
    if (answers === B) assert.equal((await activated).resumeProfile!.model, B, expectedVersion); else await assert.rejects(activated, /did not confirm/, expectedVersion);
  }
});
