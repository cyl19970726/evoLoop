import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { CodexAppServerAdapter } from "../src/index.ts";
import { RuntimeServerError, RuntimeUnknownError, type RuntimeBinding, type RuntimeSessionSpec } from "@evoloop/contracts/runtime";

const fixture = fileURLToPath(new URL("./profile-settings-fixture.mjs", import.meta.url));
const base = { sessionId: "owned", roleId: "role", projectId: "project", cwd: "/tmp/evoloop-fixture", authorizationScope: "project" };
const binding = (profile: Partial<NonNullable<RuntimeBinding["resumeProfile"]>> = {}): RuntimeBinding => ({ ...base, nativeThreadId: "thread-owned",
  nativeSessionId: "thread-owned", owner: "evoloop-codex-app-server", resumeProfile: { actorId: "actor", model: "old-model", sandbox: "danger-full-access",
    approvalPolicy: "never", executionProfileRevisionId: "rev-1", ...profile } });
const target = (extra: Partial<RuntimeSessionSpec> = {}): RuntimeSessionSpec => ({ ...base, actorId: "actor", model: "new-model", sandbox: "danger-full-access",
  approvalPolicy: "never", executionProfileRevisionId: "rev-2", ...extra });
const refused = (error: unknown): boolean => error instanceof Error && error.name === "RuntimeProfileRefusedError";
type Seen = { thread: { model: string; reasoningEffort: string | null; status: { type: string } }; counts: { resumes: number; updates: number; starts: number } };
const seen = async (adapter: CodexAppServerAdapter, owned: RuntimeBinding) => await adapter.inspect(owned) as unknown as Seen;

async function open(t: TestContext, options: Record<string, unknown>, prior = binding()) {
  const adapter = new CodexAppServerAdapter({ executable: process.execPath, spawnArgs: [fixture, JSON.stringify(options)], expectedVersion: "codex-cli 0.170.0",
    requestTimeoutMs: 400, verifyBinding: async () => true, authorizeExecutionProfileActivation: async () => true });
  t.after(() => adapter.close());
  await adapter.open(); await adapter.registerBinding(prior);
  return adapter;
}

for (const [name, options, resumes, updates] of [
  ["a loaded idle Thread", { status: "idle" }, 0, 1],
  ["a loaded Thread whose last Turn failed (402)", { status: "systemError" }, 0, 1],
  ["a Thread not loaded since the App Server restarted", { status: "notLoaded" }, 1, 0],
] as const) test(`a model-only change takes effect on ${name} and is read back`, async t => {
  const adapter = await open(t, options);
  const revised = await adapter.activateExecutionProfile(binding(), target(), "rev-2", "op");
  assert.equal(revised.resumeProfile?.model, "new-model");
  assert.equal(revised.resumeProfile?.executionProfileRevisionId, "rev-2");
  const after = await seen(adapter, revised);
  assert.equal(after.thread.model, "new-model", "the native Thread itself runs the new model");
  assert.deepEqual(after.counts, { resumes, updates, starts: 0 });
  // The next ordinary Turn goes out on the new model, also from a Thread still flagged systemError.
  assert.equal((await adapter.qualifyConversationThread(revised)).available, true);
  assert.equal((await adapter.startConversationTurn(revised, "hello", "message-op")).id, "turn-2");
});

for (const status of ["idle", "systemError"] as const) test(`an effort change goes the same way on a loaded ${status} Thread`, async t => {
  const prior = binding({ reasoningEffort: "high" });
  const adapter = await open(t, { status, effort: "high" }, prior);
  const revised = await adapter.activateExecutionProfile(prior, target({ model: "old-model", reasoningEffort: "max" }), "rev-2", "op");
  assert.equal(revised.resumeProfile?.reasoningEffort, "max");
  const after = await seen(adapter, revised);
  assert.equal(after.thread.reasoningEffort, "max"); assert.equal(after.thread.model, "old-model"); assert.equal(after.counts.updates, 1);
});

test("a loaded Thread with the old restricted policy is confirmed only after its full policy is read back", async t => {
  const prior = binding({ sandbox: "read-only", approvalPolicy: "on-request" });
  const adapter = await open(t, { status: "idle", sandbox: "readOnly" }, prior);
  const revised = await adapter.activateExecutionProfile(prior, target(), "rev-2", "op");
  assert.equal(revised.resumeProfile?.sandbox, "danger-full-access");
  const after = await adapter.inspect(revised) as unknown as { update: { sandbox: string; approval: string } };
  assert.equal(after.update.sandbox, "dangerFullAccess"); assert.equal(after.update.approval, "never");
});

for (const [name, options] of [
  ["a Turn is running", { status: "active" }],
  ["a systemError Thread has no settled failed Turn", { status: "systemError", turn: { id: "turn-1", status: "inProgress", completedAt: null } }],
] as const) test(`${name}: the change is refused before anything is sent, and says so`, async t => {
  const adapter = await open(t, options);
  await assert.rejects(() => adapter.activateExecutionProfile(binding(), target(), "rev-2", "op"), refused);
  const after = await seen(adapter, binding());
  assert.deepEqual(after.counts, { resumes: 0, updates: 0, starts: 0 }); assert.equal(after.thread.model, "old-model");
});

test("a connection that cannot change a loaded Thread refuses the change; an explicit native rejection stays a rejection", async t => {
  const unsupported = await open(t, { update: "unsupported" });
  await assert.rejects(() => unsupported.activateExecutionProfile(binding(), target(), "rev-2", "op"), refused);
  const invalid = await open(t, { update: "invalid" });
  await assert.rejects(() => invalid.activateExecutionProfile(binding(), target(), "rev-2", "op"),
    error => error instanceof RuntimeServerError && error.category === "invalid_params");
});

test("a lost reply is read back first; only unchanged settings on a vacant Thread are applied again", async t => {
  const applied = await open(t, { update: "lost-applied" });
  await assert.rejects(() => applied.activateExecutionProfile(binding(), target(), "rev-2", "op"), RuntimeUnknownError);
  assert.equal((await applied.inspectExecutionProfileActivation(binding(), target(), "rev-2", "op"))?.resumeProfile?.model, "new-model");
  assert.equal((await seen(applied, (await applied.inspectExecutionProfileActivation(binding(), target(), "rev-2", "op"))!)).counts.updates, 1);

  const lost = await open(t, { update: "lost" });
  await assert.rejects(() => lost.activateExecutionProfile(binding(), target(), "rev-2", "op"), RuntimeUnknownError);
  assert.equal(await lost.inspectExecutionProfileActivation(binding(), target(), "rev-2", "op"), null, "the old model is still there");
  const again = await lost.reapplyExecutionProfile(binding(), target(), "rev-2", "op");
  assert.equal(again?.resumeProfile?.model, "new-model"); assert.equal((await seen(lost, again!)).thread.model, "new-model");
});

for (const [name, options, resumes, updates] of [
  ["still loaded after a failed Turn", { status: "systemError" }, 0, 1],
  ["unloaded by a restart", { status: "notLoaded" }, 1, 0],
  ["unloaded by a restart after the new model was already stored", { status: "notLoaded", model: "new-model" }, 1, 0],
] as const) test(`an unresolved change is applied again on a Thread ${name}`, async t => {
  const adapter = await open(t, options);
  assert.equal(await adapter.inspectExecutionProfileActivation(binding(), target(), "rev-2", "op"), null);
  const revised = await adapter.reapplyExecutionProfile(binding(), target(), "rev-2", "op");
  assert.equal(revised?.resumeProfile?.executionProfileRevisionId, "rev-2");
  const after = await seen(adapter, revised!);
  assert.equal(after.thread.model, "new-model"); assert.deepEqual(after.counts, { resumes, updates, starts: 0 });
});

test("an unresolved change is never applied again while a Turn runs, nor over settings that are neither old nor new", async t => {
  const running = await open(t, { status: "active" });
  assert.equal(await running.reapplyExecutionProfile(binding(), target(), "rev-2", "op"), null);
  assert.deepEqual((await seen(running, binding())).counts, { resumes: 0, updates: 0, starts: 0 });
  const foreign = await open(t, { model: "someone-elses-model" });
  await assert.rejects(() => foreign.reapplyExecutionProfile(binding(), target(), "rev-2", "op"), /neither the old nor the new settings/);
  assert.deepEqual((await seen(foreign, binding())).counts, { resumes: 0, updates: 0, starts: 0 });
});

test("readback accepts the new model on a Thread whose failed Turn is settled", async t => {
  const adapter = await open(t, { status: "systemError", model: "new-model" });
  assert.equal((await adapter.inspectExecutionProfileActivation(binding(), target(), "rev-2", "op"))?.resumeProfile?.model, "new-model");
});
