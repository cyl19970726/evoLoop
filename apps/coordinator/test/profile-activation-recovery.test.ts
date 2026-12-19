import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { CodexAppServerAdapter } from "@evoloop/adapter-codex-app-server";
import type { RuntimeSessionRecord } from "@evoloop/contracts";
import { RuntimeServerError, type RuntimeBinding } from "@evoloop/contracts/runtime";
import type { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { RuntimeRunner } from "../src/runtime/runner.js";

// The whole path from a saved model change to the native Thread: the real runner and the real Codex adapter, over a fixture that
// answers as codex-cli 0.170.0 does. Session 905c97fb stopped at `unknown` here on 2026-12-19 and no command could free it.
const fixture = fileURLToPath(new URL("../../../packages/adapter-codex-app-server/test/profile-settings-fixture.mjs", import.meta.url));
const projectId = randomUUID(), actorId = "actor", createdAt = "2026-12-19T12:31:57.000Z";

interface Saved { state: "active" | "pending" | "attempting" | "unknown" | "rejected"; effort?: string }
function scene(t: TestContext, native: Record<string, unknown>, saved: Saved, change: { model?: string; effort?: string } = { model: "new-model" }) {
  const sessionId = randomUUID(), oldRevision = randomUUID(), revisionId = randomUUID(), operationId = randomUUID();
  const common = { projectId, sessionId, sandbox: "danger-full-access" as const, approvalPolicy: "never" as const, cwd: "/tmp/evoloop-fixture",
    authorizationScope: "project", actorId, reason: "change", evidenceRef: null, createdAt };
  const previous = { ...common, revisionId: oldRevision, version: 1, model: "old-model", ...(saved.effort ? { reasoningEffort: saved.effort } : {}),
    provenance: "reserved" as const, previousRevisionId: null, operationId: randomUUID() };
  const revision = { ...previous, revisionId, version: 2, model: change.model ?? "old-model", ...(change.effort ? { reasoningEffort: change.effort } : {}),
    provenance: "revised" as const, previousRevisionId: oldRevision, operationId };
  const session = { id: sessionId, projectId, roleId: "role", actorId, state: "ready", version: 3, model: revision.model, sandbox: common.sandbox,
    approvalPolicy: common.approvalPolicy, cwd: common.cwd, authorizationScope: "project", nativeThreadId: "thread-owned", nativeSessionId: "thread-owned",
    executionProfile: { revision, activeRevisionId: oldRevision, activeModel: "old-model", activeReasoningEffort: saved.effort ?? null, activationState: saved.state,
      activationOperationId: saved.state === "pending" ? null : operationId, attemptedAt: null, activationEvidence: null },
  } as unknown as RuntimeSessionRecord;
  const profile = session.executionProfile!, settled: string[] = [], log: string[] = [];
  let permits = 0;
  const workflow = { getProject: async () => ({ id: projectId }), listRuntimeSessions: async () => [session], listRuntimeRuns: async () => [] } as unknown as WorkflowService;
  const trusted = { recoverDispatching: async () => ({ sessions: [], runs: [] }), getExecutionProfileRevision: async () => previous,
    beginExecutionProfileActivation: async () => { permits++; if (profile.activationState !== "pending") return false; profile.activationState = "attempting"; return true; },
    settleExecutionProfileActivation: async (_p: string, _s: string, id: string, state: Saved["state"]) => {
      assert.equal(id, revisionId); settled.push(state); profile.activationState = state; if (state === "active") profile.activeRevisionId = id; },
  } as unknown as RuntimeWorkflowService;
  const adapter = new CodexAppServerAdapter({ executable: process.execPath, spawnArgs: [fixture, JSON.stringify(native)], expectedVersion: "codex-cli 0.170.0",
    requestTimeoutMs: 400, verifyBinding: async () => true, authorizeExecutionProfileActivation: async () => ["attempting", "unknown"].includes(profile.activationState) });
  const runner = new RuntimeRunner({ runtimeFactory: () => adapter, workflow, trusted, logProfileActivation: (_key: string, line: string) => { log.push(line); },
    principals: [{ actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }],
    canWrite: () => true, allowedCwd: async () => true, hasGrant: () => true } as unknown as ConstructorParameters<typeof RuntimeRunner>[0]);
  t.after(() => runner.stop());
  const owned: RuntimeBinding = { sessionId, roleId: "role", projectId, cwd: common.cwd, authorizationScope: "project", nativeThreadId: "thread-owned",
    nativeSessionId: "thread-owned", owner: "evoloop-codex-app-server" };
  const read = async () => (adapter as unknown as { request(method: string, params: unknown): Promise<{ thread: { model: string; reasoningEffort: string | null };
    counts: { resumes: number; updates: number; starts: number } }> }).request("thread/read", { threadId: owned.nativeThreadId, includeTurns: false });
  return { runner, adapter, profile, settled, log, read, permits: () => permits };
}

for (const [name, native] of [
  ["an idle loaded Thread", { status: "idle" }],
  ["a Thread whose last Turn failed with 402", { status: "systemError" }],
  ["a Thread unloaded by a restart", { status: "notLoaded" }],
] as const) test(`a saved model change becomes active on ${name}`, async t => {
  const s = scene(t, native, { state: "pending" });
  await s.runner.start();
  assert.deepEqual(s.settled, ["active"]); assert.equal(s.permits(), 1);
  const after = await s.read();
  assert.equal(after.thread.model, "new-model"); assert.equal(after.counts.starts, 0); assert.deepEqual(s.log, []);
});

test("a saved effort change becomes active on a Thread whose last Turn failed", async t => {
  const s = scene(t, { status: "systemError", effort: "high" }, { state: "pending", effort: "high" }, { effort: "max" });
  await s.runner.start();
  assert.deepEqual(s.settled, ["active"], s.log.join("\n")); assert.equal((await s.read()).thread.reasoningEffort, "max");
});

for (const [name, native, state] of [
  ["the upgrade restarted the App Server", { status: "notLoaded" }, "unknown"],
  ["the new model was stored just before a restart", { status: "notLoaded", model: "new-model" }, "unknown"],
  ["the failed Thread is still loaded", { status: "systemError" }, "unknown"],
  ["the coordinator stopped in the middle of the attempt", { status: "notLoaded" }, "attempting"],
] as const) test(`a Session already stuck at ${state} frees itself when ${name}`, async t => {
  const s = scene(t, native, { state });
  await s.runner.start();
  assert.deepEqual(s.settled, ["active"], "no command and no database edit");
  assert.equal(s.permits(), 0, "the original activation is not claimed a second time");
  const after = await s.read();
  assert.equal(after.thread.model, "new-model"); assert.equal(after.counts.starts, 0, "the repeat starts no Turn");
  assert.match(s.log.join("\n"), /activation recovered/);
});

test("a stuck change is left alone for as long as a Turn runs", async t => {
  const s = scene(t, { status: "active" }, { state: "unknown" });
  await s.runner.start(); await s.runner.pump(); await s.runner.pump();
  assert.deepEqual(s.settled, []); assert.equal(s.profile.activationState, "unknown");
  assert.deepEqual((await s.read()).counts, { resumes: 0, updates: 0, starts: 0 });
});

test("a change refused before sending is rejected, so a new target can be saved", async t => {
  const s = scene(t, { status: "active" }, { state: "pending" });
  await s.runner.start(); await s.runner.pump();
  assert.deepEqual(s.settled, ["rejected"]);
  assert.deepEqual((await s.read()).counts, { resumes: 0, updates: 0, starts: 0 });
  assert.match(s.log.join("\n"), /stage=activate outcome=rejected .*running or unsettled Turn/);
});

test("a lost reply stays unknown, is read back, and is applied once more", async t => {
  const s = scene(t, { status: "idle", update: "lost" }, { state: "pending" });
  await s.runner.start();
  assert.deepEqual(s.settled, ["unknown"]); assert.match(s.log.join("\n"), /outcome=unknown .*thread\/settings\/update/);
  await s.runner.pump();
  assert.deepEqual(s.settled, ["unknown", "active"]); assert.equal((await s.read()).counts.updates, 2);
  await s.runner.pump();
  assert.equal((await s.read()).counts.updates, 2, "nothing is sent after it is active");
});

test("a stuck change that is explicitly refused ends as rejected; one that keeps failing waits longer each time", async t => {
  const refused = scene(t, { status: "idle", update: "invalid" }, { state: "unknown" });
  await refused.runner.start();
  assert.deepEqual(refused.settled, ["rejected"]);
  const failing = scene(t, { status: "idle", model: "someone-elses-model" }, { state: "unknown" });
  await failing.runner.start(); await failing.runner.pump(); await failing.runner.pump();
  assert.deepEqual(failing.settled, []); assert.equal(failing.log.length, 1, "the next try waits");
  assert.match(failing.log[0]!, /stage=reapply outcome=unknown .*neither the old nor the new settings/);
});

test("the log carries the native words without secrets or private paths", async t => {
  const s = scene(t, { status: "idle" }, { state: "pending" });
  s.adapter.activateExecutionProfile = async () => { throw new RuntimeServerError("thread/settings/update", 7, -32000,
    "upstream said no: api_key=sk-abcdef1234567890 Bearer abc.def.ghi at /Users/someone/.codex/auth.json"); };
  await s.runner.start();
  const line = s.log[0]!;
  assert.match(line, /outcome=unknown/); assert.match(line, /upstream said no/); assert.match(line, /RuntimeServerError\(-32000\)/);
  assert.doesNotMatch(line, /sk-abcdef|abc\.def|\/Users\/someone/);
});
