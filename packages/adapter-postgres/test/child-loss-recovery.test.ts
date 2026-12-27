// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { QUIET_FAILURE_GRACE_MS, SessionMessageService } from "@evoloop/core/session-messages";
import { turnFailure } from "@evoloop/adapter-codex-app-server";
import type { Principal } from "@evoloop/contracts";
import { CHILD_LOSS_GATE_WAIT_MS, CHILD_LOSS_RECOVERY_ACTOR, CHILD_LOSS_UNDATED_SETTLE_MS, RECOVERABLE_CHILD_LOSSES } from "@evoloop/contracts/provider-hold";
import type { NativeChildDiagnosticRecord } from "@evoloop/contracts/runtime";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { readRecoveryHold } from "../src/session-recovery.ts";
import { ensureSessionAttentionDelivery, explainSessionStall, refreshSessionStalls } from "../src/session-attention.ts";
import { SessionMessagePump } from "../../../apps/coordinator/src/session-messages/pump.ts";
import { ProviderRecoveryPump } from "../../../apps/coordinator/src/provider-recovery/pump.ts";
import { pgSessionAttentionStore, postAttentionMessage, SessionAttentionPump } from "../../../apps/coordinator/src/session-attention/pump.ts";
import { OpsAlertPump } from "../../../apps/coordinator/src/ops-alerts/pump.ts";
import type { AlertMessage } from "../../../apps/coordinator/src/ops-alerts/outlet.ts";

/**
 * The Codex child is lost while Turns run (an answer over the line bound can end it, and the Sessions it cut off
 * stayed blocked until a person resumed them). Once the child is back, a gate that the cut-off Turn closed opens by itself; the
 * interrupted message is not sent again (only a model service without room is a case for that) and the reason is on the record.
 * A real protocol violation, or a recovery that does not happen in time, is told to the on-call recipient once.
 * Only the native runtime is scripted; the services, the pumps, the triggers and PostgreSQL are real.
 */
const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_childloss_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const p = randomUUID(), role = randomUUID(), roleRev = randomUUID();
const lead: Principal = { actorId: "lead", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const human: Principal = { actorId: "human-actor", projectIds: [p], permissions: ["task", "document", "session"] };
/** So many minutes ago is what the services take for now while it is set. */
let minutesBehind = 0;
const clock = { now: () => new Date(Date.now() - minutesBehind * 60_000).toISOString() };
const deps = { uow, clock, ids: { next: randomUUID }, hasher: { hash } };
const workflow = new WorkflowService(deps);
const runtime = new RuntimeWorkflowService(deps);

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(lead, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Child loss recovery" });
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

async function apply(command: Record<string, unknown>, who: Principal = lead) {
  const result = await workflow.execute(who, { projectId: p, operationId: randomUUID(), ...command } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result;
}
async function newSession(): Promise<string> {
  const sessionId = randomUUID(), cwd = "/tmp/child-loss";
  await apply({ type: "runtime.session.reserve", sessionId, roleId: role, cwd, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
  await runtime.beginSessionCreate(p, sessionId);
  const saved = (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
  const revisionId = saved.executionProfile!.revision.revisionId;
  const spec = { projectId: p, sessionId, roleId: role, cwd, authorizationScope: "project", actorId: saved.actorId,
    model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: revisionId };
  await runtime.bindSession(p, sessionId, { owner: "evoloop-codex-app-server", ...spec, nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: revisionId } } as never);
  return sessionId;
}
const gate = async (sessionId: string) => (await pool.query("SELECT phase,version,cause_id,resume_message_id,blocked_since FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2", [p, sessionId])).rows[0];
const messageState = async (id: string) => (await pool.query("SELECT state FROM session_message WHERE message_id=$1", [id])).rows[0].state as string;

const messageService = new SessionMessageService({ uow, clock, ids: { next: randomUUID },
  grantFor: async (message, session) => ({ enabled: true, projectId: p, sessionId: session.id, senderActorId: message.senderActorId, receiverActorId: "receiver",
    receiverRoleId: session.roleId, cwd: session.cwd, maxTurns: 1000 }) as never });
const turns = new Map<string, { id: string; status: string; completedAtUtc: string | null }>();
const started: string[] = [];
const fakeRuntime = {
  isReady: () => true, registerBinding: async () => undefined, markReadOnlyThread: () => undefined,
  qualifyConversationThread: async () => ({ available: true, reason: "ok", fingerprint: "a".repeat(64) }),
  startConversationTurn: async (_binding: unknown, input: string) => { const id = `turn-${turns.size + 1}`; turns.set(id, { id, status: "inProgress", completedAtUtc: null }); started.push(input); return turns.get(id)!; },
  listTurns: async () => ({ data: [...turns.values()].reverse(), nextCursor: null }),
  listItems: async () => ({ data: [], nextCursor: null }),
};
const pumpErrors: unknown[] = [];
const messagePump = new SessionMessagePump({ service: messageService, runtime: () => fakeRuntime as never, projects: async () => [p], canStart: async () => true, canWrite: () => true, pollIntervalMs: 1000, onError: error => pumpErrors.push(error) });
const queueMessage = async (sessionId: string, text: string, from: Principal = human) => {
  const messageId = randomUUID();
  await apply({ type: "session.message.post", messageId, target: { kind: "owned", sessionId }, content: text }, from);
  return messageId;
};
/** Ends every Turn still running from earlier tests, so a new loss cuts off only the Turns a test starts. */
const settleOthers = async () => {
  for (const turn of turns.values()) if (!turn.completedAtUtc) { turn.status = "completed"; turn.completedAtUtc = clock.now(); }
  for (let i = 0; i < 3; i++) await messagePump.tick();
};

/** The two snapshots the adapter writes for one child: the loss when it is seen, then the confirmed exit. */
const childLoss = (firstLossReason: NativeChildDiagnosticRecord["firstLossReason"]) => {
  const lost = { startId: randomUUID(), pid: 4242, startedAtUtc: new Date(Date.now() - 3_600_000).toISOString(), firstLossAtUtc: clock.now(),
    firstLossReason, nativeTurnOutcome: "unknown" as const };
  return { startId: lost.startId,
    seen: () => runtime.recordNativeChildDiagnostic(p, { ...lost, observedAtUtc: lost.firstLossAtUtc, stopReason: firstLossReason, exitObserved: false,
      exitedAtUtc: null, exitCode: null, exitSignal: null }),
    exited: () => runtime.recordNativeChildDiagnostic(p, { ...lost, observedAtUtc: lost.firstLossAtUtc, stopReason: "process_exited", exitObserved: true,
      exitedAtUtc: clock.now(), exitCode: 0, exitSignal: null }),
  };
};

/** A Turn of the Session is running when its child is lost; after the restart native history reads it back as interrupted. */
async function interruptedByLoss(firstLossReason: NativeChildDiagnosticRecord["firstLossReason"], sessionId?: string,
  options: { from?: Principal; fromSession?: string; stoppedFirst?: boolean; readBack?: "interrupted" | "unknown" | "none";
    /** How long ago the message behind it was said. */
    nextWaited?: number } = {}) {
  await settleOthers();
  const s = sessionId ?? await newSession();
  const original = await queueMessage(s, `original work ${randomUUID()}`, options.from);
  // What a Session's CLI records when it sends a message from itself (migration 204).
  if (options.fromSession) await pool.query("INSERT INTO session_message_sender(project_id,message_id,sender_session_id,recorded_at) VALUES($1,$2,$3,now())",
    [p, original, options.fromSession]);
  await messagePump.tick();
  const { message, processing } = await messageService.detail(p, original);
  assert.equal(processing?.state, "running");
  if (options.stoppedFirst) await apply({ type: "session.message.interrupt", messageId: original, sessionId: s, processingId: processing!.id,
    nativeTurnId: processing!.nativeTurnId, expectedMessageVersion: message.version, expectedProcessingVersion: processing!.version, reason: "stopped by a person" });
  const loss = childLoss(firstLossReason);
  await loss.seen();
  minutesBehind = options.nextWaited ?? 0;
  const next = await queueMessage(s, `next work ${randomUUID()}`).finally(() => { minutesBehind = 0; });
  await loss.exited();
  const turn = turns.get(processing!.nativeTurnId!)!;
  if (options.readBack === "none") return { s, original, next, startId: loss.startId, blockedSince: NaN };
  if (options.readBack === "unknown") await messageService.markUnknown(p, original, "native history could not be read back after the restart");
  else {
    turn.status = "interrupted"; turn.completedAtUtc = clock.now();
    await messageService.settle(p, original, { id: turn.id, status: "interrupted", completedAtUtc: turn.completedAtUtc }, null);
  }
  const closed = await gate(s);
  assert.equal(closed.phase, "blocked");
  assert.equal(closed.cause_id, original);
  return { s, original, next, startId: loss.startId, blockedSince: Date.parse(closed.blocked_since.toISOString()) };
}

function recovery(canStart: () => Promise<boolean>,
  answer?: () => { ok: true } | { ok: false; reason: string; definitelyRejected?: boolean }) {
  let at = Date.now();
  const notes: string[] = [], told: Array<{ sessionId: string; content: string }> = [];
  const pump = new ProviderRecoveryPump({ pool, projects: async () => [p], canStart, now: () => new Date(at), nextId: randomUUID,
    probe: async () => assert.fail("no provider is probed"), execute: (principal, command) => workflow.execute(principal, command),
    tellSender: async (projectId, sessionId, content, messageId, operationId) => {
      told.push({ sessionId, content });
      return answer ? answer() : postAttentionMessage(workflow, lead, projectId, sessionId, content, messageId, operationId);
    },
    onNote: line => notes.push(line), onError: error => { throw error; } });
  return { notes, told, tickAt: (time: number) => { at = time; return pump.tick(); } };
}
const systemDecisions = async (sessionId: string) =>
  (await uow.read(p, r => r.recovery!.listRecoveryDecisions(sessionId, 10))).filter(d => d.actorId === CHILD_LOSS_RECOVERY_ACTOR);
/** The operations alert pump with a scripted outlet; `deliver` says whether the outlet takes the next message. */
function alerts(options: { deliver?: () => boolean; childLossHoldMs?: number; childLossMinAgeMs?: number; wait?: Promise<void> } = {}) {
  const sent: AlertMessage[] = [];
  const pump = new OpsAlertPump({ pool, projects: async () => [p], canWrite: () => true, ...(options.childLossHoldMs === undefined ? {} : { childLossHoldMs: options.childLossHoldMs }),
    ...(options.childLossMinAgeMs === undefined ? {} : { childLossMinAgeMs: options.childLossMinAgeMs }),
    settings: async () => ({ enabled: true, pollIntervalMs: 15_000, stallMinutes: 100_000, outlet: { kind: "webhook", url: "http://127.0.0.1:1/unused", headers: {}, timeoutMs: 500 } }),
    send: async (_outlet, message) => {
      await options.wait;
      if (options.deliver && !options.deliver()) return { ok: false, error: "HTTP 503" };
      sent.push(message); return { ok: true };
    },
    onError: error => { throw error; } });
  // The pump delivers at most 20 alerts a round, and earlier tests leave many: go round until nothing more goes out.
  const tick = async () => { for (let i = 0; i < 10; i++) { const before = sent.length; await pump.tick(); if (sent.length === before) break; } };
  return { sent, tick };
}
async function onCall(sessionId: string, options?: { childLossHoldMs?: number; childLossMinAgeMs?: number; onCallFirstMs?: () => Promise<number> }) {
  const store = pgSessionAttentionStore(pool, options);
  const posts: string[] = [];
  const recipient = await newSession();
  const pump = new SessionAttentionPump({ store: { ...store, open: async days => (await store.open(days)).filter(item => item.sessionId === sessionId) },
    canWrite: () => true, requirementsSessions: async () => [{ sessionId: recipient, actorId: "on-call" }],
    post: async (_project, _to, content) => { posts.push(content); return { ok: true }; }, onError: error => { throw error; } });
  return { posts, tick: () => pump.tick() };
}

test("a child lost mid-turn: once it is back the gate opens by itself, the interrupted message is not sent again, and nobody is paged", async () => {
  const { s, original, next, blockedSince } = await interruptedByLoss("line_limit");
  const page = await onCall(s);
  await page.tick();
  assert.deepEqual(page.posts, [], "the system's own recovery is given its time first");
  const held = await readRecoveryHold(pool, p, s);
  assert.equal(held?.code, "RECOVERY_BLOCKED");
  assert.equal(held?.canRelease, false);
  assert.match(held!.reason, /自动恢复/);
  assert.match(held!.reason, /不会重做/, "the person waiting is told the interrupted message is not sent again");

  let back = false;
  const { tickAt, told } = recovery(async () => back);
  await tickAt(blockedSince + CHILD_LOSS_GATE_WAIT_MS + 60_000);
  assert.equal((await gate(s)).phase, "blocked", "nothing opens while the runtime is not back");
  back = true;
  await tickAt(blockedSince + CHILD_LOSS_GATE_WAIT_MS - 1_000);
  assert.equal((await gate(s)).phase, "blocked", "not at once");
  await tickAt(blockedSince + CHILD_LOSS_GATE_WAIT_MS + 1_000);
  const opened = await gate(s);
  assert.equal(opened.phase, "message_pending", "the message queued behind the cut-off Turn goes first");
  assert.equal(opened.resume_message_id, next);
  const [decision] = await uow.read(p, r => r.recovery!.listRecoveryDecisions(s, 5));
  assert.equal(decision!.actorId, CHILD_LOSS_RECOVERY_ACTOR);
  assert.equal(decision!.kind, "resume");
  assert.match(decision!.reason, /不重发/);
  assert.match(decision!.evidenceRef, /child-loss line_limit/);

  const before = started.length;
  await messagePump.tick();
  assert.deepEqual(pumpErrors, []);
  assert.equal(started.length, before + 1);
  assert.match(started.at(-1)!, /next work/);
  assert.deepEqual(told, [], "a person who sent the message is not answered this way");
  assert.equal(await messageState(original), "failed", "the existing rule: an interrupted message is not resent");
  assert.ok(!started.slice(before).some(input => input.includes("original work")));
  await page.tick();
  assert.deepEqual(page.posts, [], "a loss the system took over pages nobody");
});

test("a real protocol error is not taken over: the gate stays closed and the on-call recipient is told once", async () => {
  const { s, blockedSince } = await interruptedByLoss("protocol_error");
  const { tickAt } = recovery(async () => true);
  await tickAt(blockedSince + 24 * 3_600_000);
  assert.equal((await gate(s)).phase, "blocked");
  assert.equal((await uow.read(p, r => r.recovery!.listRecoveryDecisions(s, 5))).length, 0);
  assert.equal((await readRecoveryHold(pool, p, s))?.canRelease, true, "a person releases it");
  const page = await onCall(s);
  await page.tick(); await page.tick();
  assert.equal(page.posts.length, 1);
  assert.match(page.posts[0]!, /协议错误/);
});

test("a recovery that does not happen in time is told once, and a Session that loses the child again soon is left to a person", async () => {
  const first = await interruptedByLoss("stdout_closed");
  const waiting = await onCall(first.s, { childLossHoldMs: 0 });
  await waiting.tick(); await waiting.tick();
  assert.equal(waiting.posts.length, 1, "past the hold, a gate still closed is told");
  assert.match(waiting.posts[0]!, /没自动接上/);

  const { tickAt } = recovery(async () => true);
  await tickAt(first.blockedSince + CHILD_LOSS_GATE_WAIT_MS + 1_000);
  assert.notEqual((await gate(first.s)).phase, "blocked");
  await messagePump.tick();
  for (const turn of turns.values()) if (!turn.completedAtUtc) { turn.status = "completed"; turn.completedAtUtc = clock.now(); }
  for (let i = 0; i < 4 && (await gate(first.s)).phase !== "open"; i++) await messagePump.tick();
  assert.equal((await gate(first.s)).phase, "open");

  const again = await interruptedByLoss("stdout_closed", first.s);
  await tickAt(again.blockedSince + CHILD_LOSS_GATE_WAIT_MS + 1_000);
  assert.equal((await gate(first.s)).phase, "blocked", "at most one automatic resume after a child loss in 30 minutes");
  const page = await onCall(first.s);
  await page.tick();
  assert.equal(page.posts.filter(text => text.includes(again.original)).length, 1);
});

test("a Turn someone stopped is not taken over, even when the child is lost under it", async () => {
  const { s, blockedSince } = await interruptedByLoss("stdout_closed", undefined, { stoppedFirst: true });
  const { tickAt } = recovery(async () => true);
  await tickAt(blockedSince + CHILD_LOSS_GATE_WAIT_MS + 60_000);
  assert.equal((await gate(s)).phase, "blocked");
  assert.deepEqual(await systemDecisions(s), []);
  const page = await onCall(s);
  await page.tick();
  assert.equal(page.posts.length, 1, "told at once: the system will not open it");
  assert.match(page.posts[0]!, /叫停/);
});

test("an outcome read back as unknown is not taken over and is told at once", async () => {
  const { s, blockedSince } = await interruptedByLoss("process_exited", undefined, { readBack: "unknown" });
  const { tickAt } = recovery(async () => true);
  await tickAt(blockedSince + CHILD_LOSS_GATE_WAIT_MS + 60_000);
  assert.equal((await gate(s)).phase, "blocked");
  assert.deepEqual(await systemDecisions(s), []);
  const page = await onCall(s);
  await page.tick();
  assert.equal(page.posts.length, 1);
  assert.match(page.posts[0]!, /结果不明/);
});

test("a queue claim, a paused provider or unconfirmed model settings keep the gate for a person", async () => {
  const claimed = await interruptedByLoss("stdout_closed");
  await pool.query("UPDATE session_recovery_gate SET queue_id=$3,claim_id=$4 WHERE project_id=$1 AND session_id=$2", [p, claimed.s, randomUUID(), randomUUID()]);
  const settings = await interruptedByLoss("stdout_closed");
  await pool.query("UPDATE session_execution_profile SET activation_state='pending' WHERE project_id=$1 AND session_id=$2", [p, settings.s]);
  const { tickAt } = recovery(async () => true);
  await tickAt(Math.max(claimed.blockedSince, settings.blockedSince) + CHILD_LOSS_GATE_WAIT_MS + 60_000);
  for (const one of [claimed, settings]) {
    assert.equal((await gate(one.s)).phase, "blocked");
    assert.deepEqual(await systemDecisions(one.s), []);
  }
  const page = await onCall(claimed.s);
  await page.tick();
  assert.match(page.posts[0] ?? "", /队伍认领/);

  const held = await interruptedByLoss("stdout_closed");
  const holdId = randomUUID();
  await pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted','quota spent',1,now())`, [p, holdId]);
  try {
    await tickAt(held.blockedSince + CHILD_LOSS_GATE_WAIT_MS + 60_000);
    assert.equal((await gate(held.s)).phase, "blocked");
    assert.deepEqual(await systemDecisions(held.s), []);
  } finally {
    // Over for an hour: nobody is told of a stuck Session in the minutes after a pause ends, and the tests below ask who is told.
    await pool.query("UPDATE runtime_provider_hold SET state='released',released_at=now()-interval '1 hour',released_by='test' WHERE project_id=$1 AND hold_id=$2", [p, holdId]);
  }
});

/** A Run of a Session whose child is lost while the Run's Turn runs; native history then reads it back as interrupted. */
async function runInterruptedByLoss(change: { interruptRequested?: boolean; stopRequested?: boolean } = {}) {
  await settleOthers();
  const s = await newSession();
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "Run cut off", content: "# Run cut off", acceptance: "ok", owner: role });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  const runId = randomUUID();
  const task = (await uow.read(p, r => r.getTask(taskId)))!;
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId: s, expectedVersion: task.version, input: "fixed input" });
  const operationId = (await uow.read(p, r => r.getRuntimeRun(runId)))!.operationId;
  await runtime.beginDispatch(p, runId);
  await runtime.bindTurn(p, runId, { id: `turn-${runId}`, status: "running" }, { kind: "startReply", operationId });
  const loss = childLoss("stdout_closed");
  await loss.seen();
  await loss.exited();
  await uow.transaction(p, async tx => { const current = (await tx.getRuntimeRun(runId))!;
    await tx.updateRuntimeRun({ ...current, state: "interrupted", interruptRequested: !!change.interruptRequested,
      ...(change.stopRequested ? { stopRequestedAt: clock.now(), stopReason: "stopped by a person", stopRequestedBy: "lead" } : {}),
      version: current.version + 1, updatedAt: clock.now() }, current.version); });
  return { s, runId };
}

test("a Run the lost child cut off: its gate opens by itself, the Run is not run again, and the reason says so", async () => {
  const { s, runId } = await runInterruptedByLoss();
  const closed = await gate(s);
  assert.equal(closed.phase, "blocked");
  assert.equal(closed.cause_id, runId);
  const { tickAt } = recovery(async () => true);
  await tickAt(Date.parse(closed.blocked_since.toISOString()) + CHILD_LOSS_GATE_WAIT_MS + 1_000);
  assert.equal((await gate(s)).phase, "open");
  const [decision] = await systemDecisions(s);
  assert.match(decision!.reason, /Run 不自动重跑/);
  assert.equal((await uow.read(p, r => r.getRuntimeRun(runId)))!.state, "interrupted");
});

test("a Run that was asked to stop or interrupt is not taken over", async () => {
  for (const change of [{ interruptRequested: true }, { stopRequested: true }]) {
    const { s } = await runInterruptedByLoss(change);
    const { tickAt } = recovery(async () => true);
    await tickAt(Date.now() + CHILD_LOSS_GATE_WAIT_MS + 60_000);
    assert.deepEqual(await systemDecisions(s), [], JSON.stringify(change));
  }
});

const opsAlert = async (key: string) => (await pool.query("SELECT state,open_delivered_at FROM ops_alert WHERE project_id=$1 AND alert_key=$2", [p, key])).rows[0];
const spanOf = (blockedSince: Date) => String(blockedSince.getTime());

test("with an outlet the on-call has the loss, the requirements Session and the Leader are not told, and the recovery follows", async () => {
  const { s, original } = await interruptedByLoss("protocol_error");
  const key = `child-loss:${s}:${original}:${spanOf((await gate(s)).blocked_since)}`;
  const ops = alerts();
  await ops.tick();
  const opened = ops.sent.filter(m => m.kind === "child_loss_block" && m.event === "opened" && m.key === key);
  assert.equal(opened.length, 1);
  assert.match(opened[0]!.text, /协议错误/);
  assert.match(opened[0]!.text, /不开决定请求/);
  // A 1 ms head start: only the delivered alert keeps the old channel quiet here.
  const page = await onCall(s, { onCallFirstMs: async () => 1 });
  await page.tick();
  assert.deepEqual(page.posts, [], "the on-call has it; nobody else is told");
  await ops.tick();
  assert.equal(ops.sent.filter(m => m.key === key && m.event === "opened").length, 1, "one alert per span");

  const g = await gate(s);
  await apply({ type: "runtime.session.recovery.resume", sessionId: s, expectedVersion: g.version, expectedCauseId: g.cause_id, resumeMessageId: g.resume_message_id,
    evidenceRef: "test:on-call-checked", reason: "checked by the on-call" });
  await ops.tick();
  const resolved = ops.sent.filter(m => m.key === key && m.event === "resolved");
  assert.equal(resolved.length, 1);
  assert.match(resolved[0]!.text, /不再被/);

  // The same original closes the gate again later (2b): a new span, a new alert, and still nobody else is told.
  await pool.query(`UPDATE session_recovery_gate SET phase='blocked',cause_kind='message',cause_id=$3,cause_state='failed',resume_message_id=NULL,
    version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2`, [p, s, original]);
  const again = `child-loss:${s}:${original}:${spanOf((await gate(s)).blocked_since)}`;
  assert.notEqual(again, key);
  await ops.tick();
  assert.equal(ops.sent.filter(m => m.key === again && m.event === "opened").length, 1, "the new span has its own alert");
  await page.tick();
  assert.deepEqual(page.posts, []);
});

/** The on-call has had the open alert of this Session for so many minutes; it was opened no later than it got through. */
const onCallFor = async (sessionId: string, minutes: number) => assert.equal((await pool.query(`UPDATE ops_alert SET open_delivered_at=now()-$3::int*interval '1 minute',
    opened_at=LEAST(opened_at,now()-$3::int*interval '1 minute')
  WHERE project_id=$1 AND subject=$2 AND kind='child_loss_block' AND state='open' AND open_delivered_at IS NOT NULL`, [p, sessionId, minutes])).rowCount, 1);

test("a loss whose Turn is never read back, and nothing else tells of, is told half an hour after the on-call had it: not at 29 minutes, once at 31", async () => {
  const { s } = await interruptedByLoss("protocol_error", undefined, { readBack: "none" });
  await alerts({ childLossMinAgeMs: 0 }).tick();
  const page = await onCall(s, { childLossMinAgeMs: 0, onCallFirstMs: async () => 60_000 });
  await onCallFor(s, 29); await page.tick();
  assert.deepEqual(page.posts, [], "the on-call still has it to itself");
  await onCallFor(s, 31); await page.tick();
  assert.equal(page.posts.length, 1);
  assert.match(page.posts[0]!, /执行连接中断/);
  await page.tick(); await onCallFor(s, 300); await page.tick();
  assert.equal(page.posts.length, 1, "one loss is told once");
});

test("a loss that is over within the half hour is told to nobody else", async () => {
  const { s } = await interruptedByLoss("protocol_error");
  await alerts().tick();
  await onCallFor(s, 31);
  const g = await gate(s);
  await apply({ type: "runtime.session.recovery.resume", sessionId: s, expectedVersion: g.version, expectedCauseId: g.cause_id, resumeMessageId: g.resume_message_id,
    evidenceRef: "test:on-call-checked", reason: "checked by the on-call" });
  const page = await onCall(s, { onCallFirstMs: async () => 60_000 });
  await page.tick();
  assert.deepEqual(page.posts, []);
});

test("an alert opened while the Turn was still in flight is followed by one for the closed gate, so a stale delivered alert silences nobody", async () => {
  const { s, original } = await interruptedByLoss("protocol_error", undefined, { readBack: "none" });
  // A loss the system does not recover from is told 10 s after it; here at once.
  const ops = alerts({ childLossMinAgeMs: 0 });
  await ops.tick();
  const inFlight = `child-loss:${s}:${original}:in-flight`;
  assert.ok((await opsAlert(inFlight))?.open_delivered_at, "the in-flight span was told");
  const { processing } = await messageService.detail(p, original);
  const turn = turns.get(processing!.nativeTurnId!)!;
  turn.status = "interrupted"; turn.completedAtUtc = clock.now();
  await messageService.settle(p, original, { id: turn.id, status: "interrupted", completedAtUtc: turn.completedAtUtc }, null);
  const closed = `child-loss:${s}:${original}:${spanOf((await gate(s)).blocked_since)}`;
  await ops.tick();
  assert.equal((await opsAlert(inFlight))?.state, "resolved");
  assert.match(ops.sent.find(m => m.key === inFlight && m.event === "resolved")?.text ?? "", /门.*关上/);
  assert.ok((await opsAlert(closed))?.open_delivered_at, "the closed gate is its own span, told again");
  const page = await onCall(s, { childLossMinAgeMs: 0, onCallFirstMs: async () => 1 });
  await page.tick();
  assert.deepEqual(page.posts, []);
});

test("a recoverable loss that never reconnects gives the on-call its head start from the alert, not from the loss", async () => {
  const { s } = await interruptedByLoss("stdout_closed", undefined, { readBack: "none" });
  await new Promise(resolve => setTimeout(resolve, 5_200));
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const ops = alerts({ childLossHoldMs: 50, wait });
  const ticking = ops.tick(); // opens the alert, then waits at the outlet
  for (let i = 0; i < 100 && !(await pool.query("SELECT 1 FROM ops_alert WHERE project_id=$1 AND kind='child_loss_block' AND subject=$2", [p, s])).rows.length; i++)
    await new Promise(resolve => setTimeout(resolve, 20));
  const page = await onCall(s, { childLossHoldMs: 50, onCallFirstMs: async () => 5_000 });
  await page.tick();
  assert.deepEqual(page.posts, [], "the alert has just opened: the on-call still has its five seconds");
  release();
  await ticking;
  await page.tick();
  assert.deepEqual(page.posts, [], "delivered: nobody else is told");
});

test("an outlet that fails sends the loss back to the old channel", async () => {
  const { s } = await interruptedByLoss("protocol_error");
  const ops = alerts({ deliver: () => false });
  await ops.tick();
  const page = await onCall(s, { onCallFirstMs: async () => 60_000 });
  await page.tick();
  assert.equal(page.posts.length, 1);
});

test("each lost child is on record once, with every Turn it cut off, and the agent that sent an interrupted message hears it was not resent", async () => {
  const agent: Principal = { actorId: `agent-${randomUUID().slice(0, 8)}`, projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
  const senderSession = randomUUID();
  await workflow.execute(agent, { type: "runtime.session.reserve", projectId: p, operationId: randomUUID(), sessionId: senderSession, roleId: role, cwd: "/tmp/child-loss",
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" } as never);
  await runtime.beginSessionCreate(p, senderSession);
  const saved = (await uow.read(p, r => r.getRuntimeSession(senderSession)))!;
  assert.equal(saved.actorId, agent.actorId);
  const revisionId = saved.executionProfile!.revision.revisionId;
  await runtime.bindSession(p, senderSession, { owner: "evoloop-codex-app-server", projectId: p, sessionId: senderSession, roleId: role, cwd: "/tmp/child-loss",
    authorizationScope: "project", actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: revisionId,
    nativeThreadId: `thread-${senderSession}`, nativeSessionId: `native-${senderSession}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: revisionId } } as never);

  const { s, original, startId, blockedSince } = await interruptedByLoss("line_limit", undefined, { from: agent, fromSession: senderSession });
  const { tickAt, told } = recovery(async () => true);
  await tickAt(blockedSince + CHILD_LOSS_GATE_WAIT_MS + 1_000);
  assert.notEqual((await gate(s)).phase, "blocked");
  assert.equal(told.length, 1);
  assert.equal(told[0]!.sessionId, senderSession);
  assert.match(told[0]!.content, new RegExp(original));
  assert.match(told[0]!.content, /不重发/);
  await tickAt(blockedSince + CHILD_LOSS_GATE_WAIT_MS + 60_000);
  assert.equal(told.length, 1, "told once");
  const notices = (await pool.query("SELECT 1 FROM session_message WHERE project_id=$1 AND session_id=$2 AND strpos(content,$3)>0", [p, senderSession, original])).rows;
  assert.equal(notices.length, 1);

  const ops = alerts({ childLossHoldMs: 0 });
  await ops.tick(); await ops.tick();
  const records = ops.sent.filter(m => m.kind === "child_loss" && m.key === `child-loss-child:${startId}`);
  assert.equal(records.length, 1, "one record per lost child, opening only");
  assert.equal(records[0]!.event, "opened");
  assert.match(records[0]!.text, new RegExp(original.slice(0, 8)));
  assert.match(records[0]!.text, /已自动接回/);
  assert.equal(ops.sent.filter(m => m.kind === "child_loss_block" && m.key.startsWith(`child-loss:${s}:${original}:`)).length, 0, "a loss the system took over is no alert");
  assert.equal((await pool.query("SELECT 1 FROM ops_alert WHERE project_id=$1 AND kind='child_loss_block' AND subject=$2", [p, s])).rows.length, 0);
});

test("a person who sent the message is never answered this way, not even through a Session they reserved", async () => {
  const operator: Principal = { actorId: `operator-${randomUUID().slice(0, 8)}`, projectIds: [p], permissions: ["task", "document", "session", "management"],
    decisions: true, identityKind: "human" };
  // A Session the operator reserved: its actor is the operator, but it did not send the message.
  const reserved = randomUUID();
  await workflow.execute(operator, { type: "runtime.session.reserve", projectId: p, operationId: randomUUID(), sessionId: reserved, roleId: role, cwd: "/tmp/child-loss",
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" } as never);
  await runtime.beginSessionCreate(p, reserved);
  const saved = (await uow.read(p, r => r.getRuntimeSession(reserved)))!;
  assert.equal(saved.actorId, operator.actorId);
  const revisionId = saved.executionProfile!.revision.revisionId;
  await runtime.bindSession(p, reserved, { owner: "evoloop-codex-app-server", projectId: p, sessionId: reserved, roleId: role, cwd: "/tmp/child-loss",
    authorizationScope: "project", actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: revisionId,
    nativeThreadId: `thread-${reserved}`, nativeSessionId: `native-${reserved}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: revisionId } } as never);
  for (const from of [operator, human]) {
    const { s, original, blockedSince } = await interruptedByLoss("stdout_closed", undefined, { from });
    const { tickAt, told } = recovery(async () => true);
    await tickAt(blockedSince + CHILD_LOSS_GATE_WAIT_MS + 1_000);
    assert.notEqual((await gate(s)).phase, "blocked");
    assert.deepEqual(told, [], from.actorId);
    assert.equal((await pool.query("SELECT 1 FROM session_message WHERE project_id=$1 AND session_id=$2 AND strpos(content,$3)>0", [p, reserved, original])).rows.length, 0);
  }
});

test("the stop sign waits only while the system may still open the gate; then a person can release it", async () => {
  const { s } = await interruptedByLoss("stdout_closed");
  const soon = await readRecoveryHold(pool, p, s); assert.deepEqual([soon?.canRelease, soon?.recovers], [false, true]);
  const later = await readRecoveryHold(pool, p, s, 0); // as it reads once the wait is over
  assert.equal(later?.canRelease, true); assert.equal("recovers" in later!, false);
  assert.doesNotMatch(later!.reason, /自动恢复/);
  // Where the service can only be read the wait is not over before another version is installed, and that one opens it.
  const reading = await readRecoveryHold(pool, p, s, 0, true); assert.equal(reading?.canRelease, false); assert.equal("recovers" in reading!, false); assert.match(reading!.reason, /要等装上新版才会恢复.*不会重做/);
});

test("a message sent again after a service without room is a new attempt: a later interruption of it is not taken for the old loss", async () => {
  await settleOthers();
  const s = await newSession();
  const original = await queueMessage(s, `original work ${randomUUID()}`);
  await messagePump.tick();
  const first = (await messageService.detail(p, original)).processing!;
  const loss = childLoss("stdout_closed");
  await loss.seen();
  await loss.exited();
  // The provider had no room for that Turn: the message goes back to the queue under its own id and keeps the loss record.
  await messageService.settle(p, original, { id: first.nativeTurnId!, status: "failed", completedAtUtc: clock.now(),
    error: turnFailure({ message: "You’ve hit your usage limit. Codex is at capacity, please try again later." , codexErrorInfo: "usageLimitExceeded" }, new Date()) }, null);
  const firstTurn = turns.get(first.nativeTurnId!)!;
  firstTurn.status = "failed"; firstTurn.completedAtUtc = clock.now();
  const waiting = await messageService.get(p, original);
  assert.equal(waiting.state, "queued");
  const later = new SessionMessagePump({ service: messageService, runtime: () => fakeRuntime as never, projects: async () => [p], canStart: async () => true, canWrite: () => true,
    pollIntervalMs: 1000, now: () => Date.parse(waiting.retryAt!) + 1, onError: error => pumpErrors.push(error) });
  await later.tick();
  const second = (await messageService.detail(p, original)).processing!;
  assert.notEqual(second.id, first.id);
  // The new attempt runs: it is no loss of its own, however long it runs.
  const ops = alerts({ childLossHoldMs: 0, childLossMinAgeMs: 0 });
  const page = await onCall(s, { childLossHoldMs: 0, childLossMinAgeMs: 0 });
  await ops.tick(); await page.tick();
  const blocks = async () => (await pool.query("SELECT 1 FROM ops_alert WHERE project_id=$1 AND kind='child_loss_block' AND subject=$2", [p, s])).rows.length;
  assert.equal(await blocks(), 0, "no alert while the new attempt runs");
  assert.deepEqual(page.posts, [], "no notice while the new attempt runs");
  const turn = turns.get(second.nativeTurnId!)!;
  turn.status = "interrupted"; turn.completedAtUtc = clock.now();
  await messageService.settle(p, original, { id: turn.id, status: "interrupted", completedAtUtc: turn.completedAtUtc }, null);
  const closed = await gate(s);
  assert.equal(closed.phase, "blocked");
  const { tickAt } = recovery(async () => true);
  await tickAt(Date.parse(closed.blocked_since.toISOString()) + CHILD_LOSS_GATE_WAIT_MS + 60_000);
  assert.equal((await gate(s)).phase, "blocked", "this interruption is not the lost child's");
  assert.deepEqual(await systemDecisions(s), []);
  await ops.tick(); await page.tick();
  assert.equal(await blocks(), 0, "an ordinary interrupt of the new attempt is not blamed on the lost child");
  assert.deepEqual(page.posts, []);
});

test("an alert of a loss whose message is later sent again ends as closed for another reason, promising no alert the view will not open", async () => {
  await settleOthers();
  const s = await newSession();
  const original = await queueMessage(s, `original work ${randomUUID()}`);
  await messagePump.tick();
  const first = (await messageService.detail(p, original)).processing!;
  const loss = childLoss("protocol_error");
  await loss.seen(); await loss.exited();
  const ops = alerts({ childLossMinAgeMs: 0 });
  await ops.tick();
  const inFlight = `child-loss:${s}:${original}:in-flight`;
  assert.ok((await opsAlert(inFlight))?.open_delivered_at, "told while the first attempt was in flight");
  await messageService.settle(p, original, { id: first.nativeTurnId!, status: "failed", completedAtUtc: clock.now(),
    error: turnFailure({ message: "You’ve hit your usage limit. Codex is at capacity, please try again later.", codexErrorInfo: "usageLimitExceeded" }, new Date()) }, null);
  const firstTurn = turns.get(first.nativeTurnId!)!;
  firstTurn.status = "failed"; firstTurn.completedAtUtc = clock.now();
  const waiting = await messageService.get(p, original);
  const later = new SessionMessagePump({ service: messageService, runtime: () => fakeRuntime as never, projects: async () => [p], canStart: async () => true, canWrite: () => true,
    pollIntervalMs: 1000, now: () => Date.parse(waiting.retryAt!) + 1, onError: error => pumpErrors.push(error) });
  await later.tick();
  const second = (await messageService.detail(p, original)).processing!;
  const turn = turns.get(second.nativeTurnId!)!;
  turn.status = "interrupted"; turn.completedAtUtc = clock.now();
  await messageService.settle(p, original, { id: turn.id, status: "interrupted", completedAtUtc: turn.completedAtUtc }, null);
  assert.equal((await gate(s)).phase, "blocked");
  await ops.tick();
  assert.equal((await opsAlert(inFlight))?.state, "resolved");
  const ended = ops.sent.find(m => m.key === inFlight && m.event === "resolved")?.text ?? "";
  assert.match(ended, /别的原因/);
  assert.doesNotMatch(ended, /另发一条告警/);
  assert.equal((await pool.query("SELECT 1 FROM ops_alert WHERE project_id=$1 AND kind='child_loss_block' AND subject=$2", [p, s])).rows.length, 1,
    "no alert for the later attempt");
});

test("with an outlet, a gate the system would have opened but now cannot waits for the on-call alert instead of going to the old channel at once", async () => {
  const { s } = await interruptedByLoss("stdout_closed");
  // While the system's own resume is due the gate is in the view; then the model settings become unconfirmed and it drops out.
  await pool.query("UPDATE session_execution_profile SET activation_state='pending' WHERE project_id=$1 AND session_id=$2", [p, s]);
  await new Promise(resolve => setTimeout(resolve, 1_500));
  const waiting = await onCall(s, { onCallFirstMs: async () => 1_000 });
  await waiting.tick();
  assert.deepEqual(waiting.posts, [], "no alert has opened yet: the on-call path is given its time");
  const fallback = await onCall(s, { childLossHoldMs: 50, onCallFirstMs: async () => 1_000 });
  await fallback.tick();
  assert.equal(fallback.posts.length, 1, "with no alert by due + hold + head start, the old channel is used");
});

test("a sender that cannot be told is noted once and left; a failed post is tried again after ten minutes; neither keeps others out", async () => {
  const senderSession = await newSession();
  const refused = await interruptedByLoss("stdout_closed", undefined, { fromSession: senderSession });
  let reply: { ok: true } | { ok: false; reason: string; definitelyRejected?: boolean } = { ok: false, reason: "MESSAGE_POST_REJECTED:FORBIDDEN", definitelyRejected: true };
  const pump = recovery(async () => true, () => reply);
  await pump.tickAt(refused.blockedSince + CHILD_LOSS_GATE_WAIT_MS + 1_000);
  assert.equal(pump.told.length, 1);
  await pump.tickAt(refused.blockedSince + CHILD_LOSS_GATE_WAIT_MS + 3_600_000);
  assert.equal(pump.told.length, 1, "refused for good: not tried again");
  assert.equal(pump.notes.filter(line => line.includes(refused.original) && /cannot be told/.test(line)).length, 1, "noted once");

  const failing = await interruptedByLoss("stdout_closed", undefined, { fromSession: senderSession });
  reply = { ok: false, reason: "POST_FAILED:timeout" };
  const base = failing.blockedSince + CHILD_LOSS_GATE_WAIT_MS + 1_000;
  await pump.tickAt(base);
  const tries = () => pump.told.filter(t => t.content.includes(failing.original)).length;
  assert.equal(tries(), 1, "the refused one does not keep the next out");
  await pump.tickAt(base + 5 * 60_000);
  assert.equal(tries(), 1, "not before ten minutes");
  reply = { ok: true };
  await pump.tickAt(base + 10 * 60_000 + 1_000);
  assert.equal(tries(), 2, "tried again after ten minutes");
  assert.equal(pump.told.filter(t => t.content.includes(refused.original)).length, 1, "the refused one is still left");
});

/** The attention pump of one Session at a time, with its stalls: who is told is the Leader, or the requirements Session when there is one. */
async function told(options: { requirements?: boolean; onCallFirstMs?: number; refused?: RegExp } = {}) {
  const to = { sessionId: await newSession(), actorId: "lead" };
  const store = pgSessionAttentionStore(pool, { childLossMinAgeMs: 0, onCallFirstMs: async () => options.onCallFirstMs ?? 60_000 });
  const notices: string[] = [];
  let about = "";
  const pump = new SessionAttentionPump({ store: { ...store, open: async days => (await store.open(days)).filter(item => item.sessionId === about) },
    canWrite: () => true, requirementsSessions: async () => options.requirements ? [to] : [],
    standIn: async item => await explainSessionStall(pool, p, item.attentionId, new Date(), 10) ?? [to],
    post: async (_project, _to, content) => {
      if (options.refused?.test(content)) return { ok: false, reason: "no room", definitelyRejected: true };
      notices.push(content); return { ok: true };
    }, onError: error => { throw error; } });
  return { notices, to: to.sessionId, round: async (sessionId: string) => { about = sessionId; await pump.tick(); } };
}
/** What is looked at when the gate has been closed for so many minutes. */
const stallsAt = (minutes: number) => refreshSessionStalls(pool, 10, null, new Date(Date.now() + minutes * 60_000));
const openStall = async (sessionId: string) => (await pool.query("SELECT attention_id,source_id FROM session_stall_incident WHERE session_id=$1 AND resolved_at IS NULL", [sessionId])).rows[0];

for (const [whom, requirements] of [["the Leader", false], ["the requirements Session", true]] as const)
  test(`with its gate closed the stuck Session is told to ${whom} after ten minutes, whoever has the alert, and the loss is no second notice after half an hour`, async () => {
    for (const waited of [0, 3]) {
      const { s, original, next } = await interruptedByLoss("protocol_error", undefined, { nextWaited: waited });
      await alerts().tick();
      const heard = await told({ requirements });
      // The message behind it comes up first, a minute or two before the gate has been closed for the ten a stall takes.
      await stallsAt(waited ? 6 : 9); await onCallFor(s, 9); await heard.round(s);
      assert.deepEqual(heard.notices, []);
      await stallsAt(waited ? 9 : 11); await onCallFor(s, 11); await heard.round(s);
      assert.equal((await openStall(s)).source_id, waited ? next : original);
      assert.equal(heard.notices.length, 1); assert.match(heard.notices[0]!, /会话卡住/);
      await onCallFor(s, 31); await heard.round(s); await onCallFor(s, 300); await heard.round(s);
      assert.equal(heard.notices.length, 1, `one lost child, one notice: ${heard.notices.join("\n")}`);
    }
  });

test("a stuck Session told before the loss was another matter: the loss is still told after the half hour", async () => {
  const { s, blockedSince } = await interruptedByLoss("protocol_error", undefined, { nextWaited: 15 });
  await alerts().tick();
  const heard = await told({ requirements: true });
  await stallsAt(0);
  const { attention_id: stall } = await openStall(s);
  // The requirements Session heard of the waiting message a minute before the child was lost.
  await ensureSessionAttentionDelivery(pool, p, stall, heard.to, "lead");
  await pool.query("UPDATE session_attention_delivery SET state='posted',attempted_at=$2,updated_at=$2 WHERE attention_id=$1", [stall, new Date(blockedSince - 60_000)]);
  await onCallFor(s, 29); await heard.round(s);
  assert.deepEqual(heard.notices, []);
  await onCallFor(s, 31); await heard.round(s); await heard.round(s);
  assert.equal(heard.notices.length, 1); assert.match(heard.notices[0]!, /执行连接中断/);
});

test("the queue behind a Turn that is never read back, told since the loss, stands for the loss: no second notice", async () => {
  const { s } = await interruptedByLoss("protocol_error", undefined, { readBack: "none", nextWaited: 15 });
  await alerts({ childLossMinAgeMs: 0 }).tick();
  const heard = await told({ requirements: true });
  await stallsAt(0); await heard.round(s);
  assert.equal(heard.notices.length, 1); assert.match(heard.notices[0]!, /会话卡住/);
  await onCallFor(s, 31); await heard.round(s); await heard.round(s);
  assert.equal(heard.notices.length, 1);
});

test("the queue behind it was told to the leader of its squad only: a loss is not for them, so the Turn that is still not read back is told after the half hour", async () => {
  const { s } = await interruptedByLoss("protocol_error", undefined, { readBack: "none", nextWaited: 15 });
  await alerts({ childLossMinAgeMs: 0 }).tick();
  const heard = await told({ requirements: true });
  const team = async (spec: object) => pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) SELECT $1,COALESCE(max(version),0)+1,$2,'lead','seed',now() FROM team_revision WHERE project_id=$1", [p, spec]);
  const members = [["boss", s, "boss"], ["arch", heard.to, "arch"]].map(([name, sessionId, actorId]) => ({ name, roleId: randomUUID(), actorId, sessionId }));
  await team({ members, routes: [], channels: [], notices: { to: "boss", sender: "notifier", level: "all" }, squads: [{ name: "dev", lead: "arch", members: ["arch"] }] });
  try { await stallsAt(0); await heard.round(s); } finally { await team({ members, routes: [], channels: [] }); }
  assert.equal(heard.notices.length, 1); assert.match(heard.notices[0]!, /会话卡住/);
  await onCallFor(s, 31); await heard.round(s); await heard.round(s);
  assert.equal(heard.notices.length, 2); assert.match(heard.notices[1]!, /执行连接中断/);
});

test("the queue behind it was to be told and never got through: the Turn that is still not read back is told after the half hour", async () => {
  const { s } = await interruptedByLoss("protocol_error", undefined, { readBack: "none", nextWaited: 15 });
  await alerts({ childLossMinAgeMs: 0 }).tick();
  const heard = await told({ requirements: true, refused: /会话卡住/ });
  await stallsAt(0); await heard.round(s);
  const { attention_id: stall } = await openStall(s);
  assert.equal((await pool.query("SELECT state FROM session_attention_delivery WHERE attention_id=$1", [stall])).rows[0].state, "blocked");
  await onCallFor(s, 29); await heard.round(s);
  assert.deepEqual(heard.notices, []);
  await onCallFor(s, 31); await heard.round(s); await heard.round(s);
  assert.equal(heard.notices.length, 1); assert.match(heard.notices[0]!, /执行连接中断/);
});

test("the queue behind it was told and is over: the Turn that is still not read back is told after the half hour", async () => {
  const { s, next } = await interruptedByLoss("protocol_error", undefined, { readBack: "none", nextWaited: 15 });
  await alerts({ childLossMinAgeMs: 0 }).tick();
  const heard = await told({ requirements: true });
  await stallsAt(0); await heard.round(s);
  assert.equal(heard.notices.length, 1); assert.match(heard.notices[0]!, /会话卡住/);
  // Whoever heard of it took the waiting message back: that was all they were told of.
  await apply({ type: "session.message.cancel", messageId: next, expectedVersion: (await messageService.get(p, next)).version, reason: "not wanted any more" }, human);
  await stallsAt(1);
  assert.equal(await openStall(s), undefined);
  await onCallFor(s, 29); await heard.round(s);
  assert.equal(heard.notices.length, 1);
  await onCallFor(s, 31); await heard.round(s); await heard.round(s);
  assert.equal(heard.notices.length, 2); assert.match(heard.notices[1]!, /执行连接中断/);
});

test("the lists and waits written twice agree: recoverable losses in the code and in migration 214, and the settle wait of an undated Turn", async () => {
  assert.equal(CHILD_LOSS_UNDATED_SETTLE_MS, QUIET_FAILURE_GRACE_MS);
  const view = (await pool.query("SELECT pg_get_viewdef('child_loss_recoverable_gate'::regclass) AS sql")).rows[0].sql as string;
  const listed = /loss_reason = ANY \(ARRAY\[([^\]]+)\]/.exec(view)?.[1]?.match(/'([a-z_]+)'/g)?.map(x => x.slice(1, -1)) ?? [];
  assert.deepEqual([...listed].sort(), [...RECOVERABLE_CHILD_LOSSES].sort());
});
