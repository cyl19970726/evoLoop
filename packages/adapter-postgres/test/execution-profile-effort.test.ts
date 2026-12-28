// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { PgDirectInputs } from "../src/direct-input.ts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_effort_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const base = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash } };
let nextTurnRuntime = true;
// One authority whose runtime capability can be switched: Codex 0.167 has no thread/settings/update, 0.166-alpha.6 has.
let allowedEfforts: readonly string[] | null = null;
const workflow = new WorkflowService({ ...base, recoveryAuthority: { canRevise: async () => true, effortAppliesNextTurn: () => nextTurnRuntime, allowedEfforts: () => allowedEfforts } });
const runtime = new RuntimeWorkflowService(base);
const p = randomUUID(), role = randomUUID(), roleRev = randomUUID();
const lead: Principal = { actorId: "lead", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(lead, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Effort" });
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [p, role, roleRev]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [p, role, roleRev]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

async function apply(command: Record<string, unknown>) {
  const result = await workflow.execute(lead, { projectId: p, operationId: randomUUID(), ...command } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as { revisionId?: string };
}
async function newSession() {
  const sessionId = randomUUID();
  await apply({ type: "runtime.session.reserve", sessionId, roleId: role, cwd: "/tmp/effort", authorizationScope: "project", model: "deepseek/deepseek-flash", sandbox: "danger-full-access", approvalPolicy: "never" });
  await runtime.beginSessionCreate(p, sessionId);
  const saved = (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
  const thread = randomUUID();
  await runtime.bindSession(p, sessionId, { owner: "evoloop-codex-app-server", projectId: p, sessionId, roleId: role, cwd: "/tmp/effort", authorizationScope: "project",
    nativeThreadId: thread, nativeSessionId: `native-${sessionId}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  return sessionId;
}
/** One of before migration 036, that works under less than full access: none like it can be made any more. */
async function oldSession() {
  const made = await newSession(), sessionId = randomUUID();
  await pool.query("ALTER TABLE runtime_session DISABLE TRIGGER runtime_session_full_policy");
  try {
    await pool.query(`INSERT INTO runtime_session SELECT (jsonb_populate_record(s, jsonb_build_object('session_id',$2::text,'operation_id',$3::text,'native_thread_id',$4::text,'native_session_id',$4::text,
      'sandbox','workspace-write','approval_policy','on-request'))).* FROM runtime_session s WHERE session_id=$1`, [made, sessionId, randomUUID(), randomUUID()]);
  } finally { await pool.query("ALTER TABLE runtime_session ENABLE TRIGGER runtime_session_full_policy"); }
  return sessionId;
}
const profileOf = async (sessionId: string) => (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
const revise = async (sessionId: string, model: string, effort?: string) => {
  const s = await profileOf(sessionId);
  return apply({ type: "runtime.session.executionProfile.revise", sessionId, expectedVersion: s.version, expectedExecutionProfileRevisionId: s.executionProfile!.revision.revisionId,
    model, ...(effort ? { reasoningEffort: effort } : {}), sandbox: "danger-full-access", approvalPolicy: "never", evidenceRef: "fixture://grant", reason: "set the thinking effort" });
};
const gate = async (sessionId: string) => (await pool.query("SELECT phase FROM session_recovery_gate WHERE session_id=$1", [sessionId])).rows[0].phase;

test("an effort-only change on a runtime without thread/settings/update is active at once and needs no native activation", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession();
  const revised = await revise(sessionId, "deepseek/deepseek-flash", "max");
  const s = await profileOf(sessionId);
  assert.equal(s.executionProfile!.activationState, "active", "nothing to activate natively");
  assert.equal(s.executionProfile!.revision.reasoningEffort, "max");
  assert.equal(s.executionProfile!.activeRevisionId, revised.revisionId);
  assert.equal(await gate(sessionId), "open", "the Session can take its next Run at once");
  // The next Run carries it: the Run's frozen profile is what turn/start sends.
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "Effort run", content: "# t", acceptance: "ok", owner: role });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: (await workflow.getTask(lead, p, taskId)).task.version, input: "go" });
  const run = (await uow.read(p, r => r.getRuntimeRun(runId)))!;
  assert.equal(run.executionProfile?.reasoningEffort, "max");
  // Reading it back: the event records the requested effort beside what the Thread reported.
  await runtime.beginDispatch(p, runId);
  const stored = (await uow.read(p, r => r.getRuntimeRun(runId)))!;
  await runtime.bindTurn(p, runId, { id: `turn-${runId}`, status: "inProgress", observedReasoningEffort: "max" }, { kind: "startReply", operationId: stored.operationId });
  const events = await workflow.listRuntimeEvents(lead, p, runId);
  assert.ok(events.some(e => e.kind === "run.bound" && /effort requested=max observed=max/.test(e.detail) && !/MISMATCH/.test(e.detail)));
  // A second change keeps working the same way.
  await runtime.recordTurn(p, runId, `turn-${runId}`, "completed", "done", { completedAtUtc: new Date().toISOString() });
  await revise(sessionId, "deepseek/deepseek-flash", "low");
  assert.equal((await profileOf(sessionId)).executionProfile!.revision.reasoningEffort, "low");
  assert.equal((await profileOf(sessionId)).executionProfile!.activationState, "active");
});

test("a mismatch between requested and reported effort is flagged in the Run's event", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession();
  await revise(sessionId, "deepseek/deepseek-flash", "max");
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "Mismatch run", content: "# t", acceptance: "ok", owner: role });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: (await workflow.getTask(lead, p, taskId)).task.version, input: "go" });
  await runtime.beginDispatch(p, runId);
  const stored = (await uow.read(p, r => r.getRuntimeRun(runId)))!;
  await runtime.bindTurn(p, runId, { id: `turn-${runId}`, status: "inProgress", observedReasoningEffort: "high" }, { kind: "startReply", operationId: stored.operationId });
  assert.ok((await workflow.listRuntimeEvents(lead, p, runId)).some(e => e.kind === "run.bound" && /requested=max observed=high MISMATCH/.test(e.detail)));
});

const seen = async (sessionId: string) => {
  const s = await profileOf(sessionId), head = s.executionProfile!;
  return { model: s.model, head: head.revision.model, effort: head.revision.reasoningEffort ?? null, state: head.activationState, active: head.activeRevisionId === head.revision.revisionId, earlier: head.earlierModels ?? [] };
};
/** One Turn of a Run: begun, and over unless `leave`. */
const turnOf = async (sessionId: string, leave = false) => {
  const taskId = randomUUID(), runId = randomUUID();
  await apply({ type: "task.create", taskId, title: "Turn", content: "# t", acceptance: "ok", owner: role });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: (await workflow.getTask(lead, p, taskId)).task.version, input: "go" });
  await runtime.beginDispatch(p, runId);
  const saved = (await uow.read(p, r => r.getRuntimeRun(runId)))!;
  const end = () => runtime.recordTurn(p, runId, `turn-${runId}`, "completed", "done", { completedAtUtc: new Date().toISOString() });
  await runtime.bindTurn(p, runId, { id: `turn-${runId}`, status: "inProgress" }, { kind: "startReply", operationId: saved.operationId });
  if (!leave) await end();
  return { sent: saved.executionProfile!, end };
};
const [flash, pro, kimi] = ["deepseek/deepseek-flash", "deepseek/deepseek-v4-pro", "kimi-code/kimi-for-coding"];

test("another model with its effort is active at once where the runtime takes both with a Turn; the ones before it are kept until a Turn has begun with it", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession();
  await revise(sessionId, flash, "high"); await turnOf(sessionId);
  assert.deepEqual(await seen(sessionId), { model: flash, head: flash, effort: "high", state: "active", active: true, earlier: [] });
  await revise(sessionId, pro, "max");
  assert.deepEqual(await seen(sessionId), { model: pro, head: pro, effort: "max", state: "active", active: true, earlier: [flash] });
  assert.equal(await gate(sessionId), "open", "the Session goes on taking words");
  // Another effort is no other model; and changed twice before any Turn: both that were set before it stand.
  await revise(sessionId, pro, "low"); assert.deepEqual((await seen(sessionId)).earlier, [flash]);
  await revise(sessionId, kimi, "high"); assert.deepEqual((await seen(sessionId)).earlier, [flash, pro]);
  // Read from the database, so another process says the same; and what is registered with the runtime is checked against it.
  const other = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  try {
    const s = (await new PostgresUnitOfWork(other).read(p, r => r.getRuntimeSession(sessionId)))!, head = s.executionProfile!;
    assert.deepEqual(head.earlierModels, [flash, pro]);
    const binding = { owner: "evoloop-codex-app-server" as const, projectId: p, sessionId, roleId: role, cwd: s.cwd, authorizationScope: s.authorizationScope, nativeThreadId: s.nativeThreadId!, nativeSessionId: s.nativeSessionId!,
      resumeProfile: { actorId: s.actorId, model: kimi, reasoningEffort: "high", sandbox: s.sandbox, approvalPolicy: s.approvalPolicy, executionProfileRevisionId: head.revision.revisionId } };
    await runtime.verifyBinding(p, binding);
    await assert.rejects(runtime.verifyBinding(p, { ...binding, resumeProfile: { ...binding.resumeProfile, model: pro } }), /differs/, "one before it is no profile to run with");
  } finally { await other.end(); }
  const { sent } = await turnOf(sessionId);
  assert.deepEqual([sent.model, sent.reasoningEffort], [kimi, "high"]);
  assert.deepEqual((await seen(sessionId)).earlier, [], "a Turn has begun with it: only this one stands");
  await revise(sessionId, flash, "high"); await revise(sessionId, kimi, "high");
  assert.deepEqual((await seen(sessionId)).earlier, [flash], "changed and changed back, no Turn between");
});

test("another model for a Session with no effort of its own goes the same way: a runtime that names no default has none to give", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession(); await turnOf(sessionId); await revise(sessionId, pro);
  assert.deepEqual(await seen(sessionId), { model: pro, head: pro, effort: null, state: "active", active: true, earlier: [flash] });
  const { sent } = await turnOf(sessionId); assert.deepEqual([sent.model, sent.reasoningEffort ?? null], [pro, null]);
});

test("changed while a Turn runs: that Turn keeps what it was sent with, the next one gets the new", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession(); await revise(sessionId, flash, "high");
  const running = await turnOf(sessionId, true);
  await revise(sessionId, pro, "low");
  assert.deepEqual([running.sent.model, running.sent.reasoningEffort], [flash, "high"]);
  assert.deepEqual((await seen(sessionId)).earlier, [flash]);
  await running.end();
  assert.deepEqual((await seen(sessionId)).earlier, [flash], "its end is not a Turn begun with the new one");
  const { sent } = await turnOf(sessionId); assert.deepEqual([sent.model, sent.reasoningEffort], [pro, "low"]);
  assert.deepEqual((await seen(sessionId)).earlier, []);
});

test("changed while words are on their way to the engine: they are not taken up under the profile that was read before, and wait for the new one", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession(); await turnOf(sessionId);
  const read = (await profileOf(sessionId)).executionProfile!.revision.revisionId, fingerprint = "a".repeat(64);
  const messages = new SessionMessageService({ ...base, grantFor: async (item, session) => ({ projectId: p, sessionId: session.id, senderActorId: item.senderActorId, receiverActorId: "worker", receiverRoleId: role, cwd: session.cwd, maxTurns: 9, enabled: true }) });
  const messageId = randomUUID(), at = new Date().toISOString();
  await uow.transaction(p, tx => tx.sessionMessages!.insertSessionMessage({ projectId: p, id: messageId, operationId: randomUUID(), target: { kind: "owned", sessionId }, senderActorId: "person", content: "go on", context: null, replyToMessageId: null,
    state: "queued", version: 1, blockedReason: null, readReceipt: null, createdAt: at, updatedAt: at }));
  await revise(sessionId, pro, "low");
  await assert.rejects(messages.beginDispatch(p, messageId, randomUUID(), randomUUID(), fingerprint, null, read), { code: "EXECUTION_PROFILE_CHANGED" });
  assert.deepEqual((await pool.query("SELECT state FROM session_message WHERE message_id=$1", [messageId])).rows, [{ state: "queued" }]);
  // Said straight to the Session: kept as words that wait, like those.
  const inputs = new PgDirectInputs(pool), command = () => ({ inputId: randomUUID(), operationId: randomUUID(), content: "at once", expectedTurnId: null });
  const grant = { projectId: p, sessionId, senderActorId: "person", receiverRoleId: role, receiverActorId: "worker", cwd: "/tmp/effort", maxTurns: 9, enabled: true, canSteer: true, canStart: true };
  const kept = await inputs.reserve(p, sessionId, "person", command(), grant, fingerprint, undefined, undefined, read);
  assert.deepEqual([kept.record.state, kept.record.queuedMessageId], ["rejected", kept.record.inputId]); assert.match(kept.record.reason!, /^PROFILE_CHANGED/);
  assert.equal((await pool.query("SELECT count(*)::int n FROM session_message_processing WHERE session_id=$1", [sessionId])).rows[0].n, 0, "no Turn counts as begun");
  assert.deepEqual((await seen(sessionId)).earlier, [flash]);
  const now = (await profileOf(sessionId)).executionProfile!.revision.revisionId;
  assert.equal((await messages.beginDispatch(p, messageId, randomUUID(), randomUUID(), fingerprint, null, now)).state, "dispatching");
});

test("saved after a Turn began, by a clock that is behind the one that Turn went by: that Turn still ran with the one before", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession(); await turnOf(sessionId);
  const behind = new WorkflowService({ ...base, clock: { now: () => new Date(Date.now() - 60_000).toISOString() }, recoveryAuthority: { canRevise: async () => true, effortAppliesNextTurn: () => true } });
  const s = await profileOf(sessionId);
  const result = await behind.execute(lead, { type: "runtime.session.executionProfile.revise", projectId: p, operationId: randomUUID(), sessionId, expectedVersion: s.version,
    expectedExecutionProfileRevisionId: s.executionProfile!.revision.revisionId, model: pro, sandbox: "danger-full-access", approvalPolicy: "never", evidenceRef: "fixture://grant", reason: "late" } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
  assert.deepEqual((await seen(sessionId)).earlier, [flash]);
});

test("an old Session is given full access, and that still waits to be told to the Thread or was refused: another model waits as well", async () => {
  nextTurnRuntime = true;
  for (const refused of [false, true]) {
    const sessionId = await oldSession(); await revise(sessionId, flash);
    assert.deepEqual([(await profileOf(sessionId)).sandbox, (await seen(sessionId)).state], ["danger-full-access", "pending"], "the Session's own policy is the one asked for");
    if (refused) await pool.query("UPDATE session_execution_profile SET activation_state='rejected' WHERE session_id=$1", [sessionId]);
    const before = await profileOf(sessionId);
    for (const model of [flash, pro]) { const reply = await workflow.execute(lead, { type: "runtime.session.executionProfile.revise", projectId: p, operationId: randomUUID(), sessionId, expectedVersion: before.version,
      expectedExecutionProfileRevisionId: before.executionProfile!.revision.revisionId, model, reasoningEffort: "max", sandbox: "danger-full-access", approvalPolicy: "never", evidenceRef: "fixture://grant", reason: "deeper" } as never);
      assert.deepEqual([reply.status, (reply as { code?: string }).code], ["rejected", "EXECUTION_PROFILE_INVALID"], "it could never be confirmed"); }
    assert.deepEqual(await profileOf(sessionId), before, "nothing was saved");
    await revise(sessionId, pro);
    assert.deepEqual(await seen(sessionId), { model: flash, head: pro, effort: null, state: "pending", active: false, earlier: [] });
  }
});

test("only the model and the effort go this way; a runtime that is told by thread/settings/update keeps its native activation, model and all", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession(), s = await profileOf(sessionId);
  const wrong = await workflow.execute(lead, { type: "runtime.session.executionProfile.revise", projectId: p, operationId: randomUUID(), sessionId, expectedVersion: s.version,
    expectedExecutionProfileRevisionId: s.executionProfile!.revision.revisionId, model: pro, reasoningEffort: "max", sandbox: "read-only", approvalPolicy: "never", evidenceRef: "fixture://grant", reason: "narrower" } as never)
    .catch(error => ({ status: "rejected", code: (error as { code: string }).code }));
  assert.equal(wrong.status, "rejected"); assert.deepEqual(await profileOf(sessionId), s, "nothing was saved");
  nextTurnRuntime = false;
  const native = await newSession(); await revise(native, pro, "max");
  assert.deepEqual(await seen(native), { model: flash, head: pro, effort: "max", state: "pending", active: false, earlier: [] });
  const effortOnly = await newSession(); await revise(effortOnly, flash, "max");
  assert.equal((await seen(effortOnly)).state, "pending", "and an effort change too");
  nextTurnRuntime = true;
});

test("effort is checked against the Session's own runtime: a Claude Session never stores none or minimal, a Codex Session may", async () => {
  nextTurnRuntime = true;
  const claude = await newSession();
  allowedEfforts = ["low", "medium", "high", "xhigh", "max"];
  for (const bad of ["minimal"]) {
    const s = await profileOf(claude);
    const refused = await workflow.execute(lead, { type: "runtime.session.executionProfile.revise", projectId: p, operationId: randomUUID(), sessionId: claude,
      expectedVersion: s.version, expectedExecutionProfileRevisionId: s.executionProfile!.revision.revisionId, model: s.executionProfile!.revision.model ?? "deepseek/deepseek-flash",
      reasoningEffort: bad, sandbox: "danger-full-access", approvalPolicy: "never", evidenceRef: "fixture://grant", reason: "not a Claude level" } as never)
      .catch(error => ({ status: "rejected", code: (error as { code: string }).code }));
    assert.equal(refused.status, "rejected"); assert.equal((refused as { code: string }).code, "REASONING_EFFORT_UNSUPPORTED", bad);
    assert.equal((await profileOf(claude)).executionProfile!.revision.revisionId, s.executionProfile!.revision.revisionId, "nothing was saved");
  }
  const s = await profileOf(claude);
  await revise(claude, s.executionProfile!.revision.model ?? "deepseek/deepseek-flash", "xhigh");
  assert.equal((await profileOf(claude)).executionProfile!.revision.reasoningEffort, "xhigh");
  // `none` is not storable at all (the profile table has no such level), so it is an unknown level everywhere, not a storage error.
  const n = await profileOf(claude);
  const none = await workflow.execute(lead, { type: "runtime.session.executionProfile.revise", projectId: p, operationId: randomUUID(), sessionId: claude,
    expectedVersion: n.version, expectedExecutionProfileRevisionId: n.executionProfile!.revision.revisionId, model: n.executionProfile!.revision.model ?? "deepseek/deepseek-flash",
    reasoningEffort: "none", sandbox: "danger-full-access", approvalPolicy: "never", evidenceRef: "fixture://grant", reason: "none" } as never).catch(error => ({ status: "rejected", code: (error as { code: string }).code }));
  assert.equal((none as { code: string }).code, "REASONING_EFFORT_UNKNOWN");
  allowedEfforts = ["minimal", "low", "medium", "high", "xhigh", "max"];
  const codex = await newSession();
  const c = await profileOf(codex);
  await revise(codex, c.executionProfile!.revision.model ?? "deepseek/deepseek-flash", "minimal");
  assert.equal((await profileOf(codex)).executionProfile!.revision.reasoningEffort, "minimal");
  allowedEfforts = null;
});

test("the shortcut compares with the profile in force: a pending model change blocks it; an unknown effort is refused", async () => {
  nextTurnRuntime = true;
  const sessionId = await newSession();
  nextTurnRuntime = false;
  await revise(sessionId, "deepseek/deepseek-v4-pro", "high");           // model change: pending, not yet confirmed natively
  nextTurnRuntime = true;
  assert.equal((await profileOf(sessionId)).executionProfile!.activationState, "pending");
  const s = await profileOf(sessionId);
  const effortOnlyOnPending = await workflow.execute(lead, { type: "runtime.session.executionProfile.revise", projectId: p, operationId: randomUUID(), sessionId,
    expectedVersion: s.version, expectedExecutionProfileRevisionId: s.executionProfile!.revision.revisionId, model: "deepseek/deepseek-v4-pro", reasoningEffort: "max",
    sandbox: "danger-full-access", approvalPolicy: "never", evidenceRef: "fixture://grant", reason: "effort on an unconfirmed model" } as never);
  assert.equal(effortOnlyOnPending.status, "rejected", JSON.stringify(effortOnlyOnPending));
  assert.equal((effortOnlyOnPending as { code: string }).code, "PROFILE_NOT_ACTIVE");
  assert.equal((await profileOf(sessionId)).executionProfile!.activationState, "pending", "the unconfirmed profile was not made active");
  // Effort strings: only the known levels, exactly spelled.
  const fresh = await newSession();
  for (const bad of ["MAX", "Hihg", "maximum", ""]) {
    const f = await profileOf(fresh);
    const refused = await workflow.execute(lead, { type: "runtime.session.executionProfile.revise", projectId: p, operationId: randomUUID(), sessionId: fresh,
      expectedVersion: f.version, expectedExecutionProfileRevisionId: f.executionProfile!.revision.revisionId, model: "deepseek/deepseek-flash", reasoningEffort: bad,
      sandbox: "danger-full-access", approvalPolicy: "never", evidenceRef: "fixture://grant", reason: "typo" } as never).catch(error => ({ status: "rejected", code: (error as { code: string }).code }));
    assert.equal(refused.status, "rejected", `${bad} is refused`);
    assert.equal((refused as { code: string }).code, bad === "" ? "INVALID_COMMAND" : "REASONING_EFFORT_UNKNOWN", `${JSON.stringify(bad)} is refused as an unknown level, not for some other reason`);
  }
  await revise(fresh, "deepseek/deepseek-flash", "low");                  // a spelled level is accepted
  assert.equal((await profileOf(fresh)).executionProfile!.revision.reasoningEffort, "low");
});

test("initial reasoning effort belongs to the first immutable reservation revision",async()=>{
  const sessionId=randomUUID();
  await apply({type:"runtime.session.reserve",sessionId,roleId:role,cwd:"/tmp/effort",authorizationScope:"project",
    model:"configured",reasoningEffort:"medium",sandbox:"danger-full-access",approvalPolicy:"never"});
  const profile=(await profileOf(sessionId)).executionProfile!;
  assert.equal(profile.revision.version,1);
  assert.equal(profile.revision.reasoningEffort,"medium");
  assert.equal(profile.revision.provenance,"reserved");
});
