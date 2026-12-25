// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import type { Principal } from "@evoloop/contracts";
import { CHILD_LOSS_GATE_WAIT_MS, CHILD_LOSS_RECOVERY_ACTOR } from "@evoloop/contracts/provider-hold";
import type { NativeChildDiagnosticRecord } from "@evoloop/contracts/runtime";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { readRecoveryHold } from "../src/session-recovery.ts";
import { SessionMessagePump } from "../../../apps/coordinator/src/session-messages/pump.ts";
import { ProviderRecoveryPump } from "../../../apps/coordinator/src/provider-recovery/pump.ts";
import { pgSessionAttentionStore, SessionAttentionPump } from "../../../apps/coordinator/src/session-attention/pump.ts";

/**
 * The Codex child is lost while Turns run (on one host a `plugin/list` answer over the 64 MiB line bound ended it, and four Sessions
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
const clock = { now: () => new Date().toISOString() };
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
const queueMessage = async (sessionId: string, text: string) => {
  const messageId = randomUUID();
  await apply({ type: "session.message.post", messageId, target: { kind: "owned", sessionId }, content: text }, human);
  return messageId;
};

/** The two snapshots the adapter writes for one child: the loss when it is seen, then the confirmed exit. */
const childLoss = (firstLossReason: NativeChildDiagnosticRecord["firstLossReason"]) => {
  const lost = { startId: randomUUID(), pid: 4242, startedAtUtc: new Date(Date.now() - 3_600_000).toISOString(), firstLossAtUtc: clock.now(),
    firstLossReason, nativeTurnOutcome: "unknown" as const };
  return {
    seen: () => runtime.recordNativeChildDiagnostic(p, { ...lost, observedAtUtc: lost.firstLossAtUtc, stopReason: firstLossReason, exitObserved: false,
      exitedAtUtc: null, exitCode: null, exitSignal: null }),
    exited: () => runtime.recordNativeChildDiagnostic(p, { ...lost, observedAtUtc: lost.firstLossAtUtc, stopReason: "process_exited", exitObserved: true,
      exitedAtUtc: clock.now(), exitCode: 0, exitSignal: null }),
  };
};

/** A Turn of the Session is running when its child is lost; after the restart native history reads it back as interrupted. */
async function interruptedByLoss(firstLossReason: NativeChildDiagnosticRecord["firstLossReason"], sessionId?: string) {
  const s = sessionId ?? await newSession();
  const original = await queueMessage(s, `original work ${randomUUID()}`);
  await messagePump.tick();
  const { processing } = await messageService.detail(p, original);
  assert.equal(processing?.state, "running");
  const loss = childLoss(firstLossReason);
  await loss.seen();
  const next = await queueMessage(s, `next work ${randomUUID()}`);
  await loss.exited();
  const turn = turns.get(processing!.nativeTurnId!)!;
  turn.status = "interrupted"; turn.completedAtUtc = clock.now();
  await messageService.settle(p, original, { id: turn.id, status: "interrupted", completedAtUtc: turn.completedAtUtc }, null);
  const closed = await gate(s);
  assert.equal(closed.phase, "blocked");
  assert.equal(closed.cause_id, original);
  return { s, original, next, blockedSince: Date.parse(closed.blocked_since.toISOString()) };
}

function recovery(canStart: () => Promise<boolean>) {
  let at = Date.now();
  const notes: string[] = [];
  const pump = new ProviderRecoveryPump({ pool, projects: async () => [p], canStart, now: () => new Date(at), nextId: randomUUID,
    probe: async () => assert.fail("no provider is probed"), execute: (principal, command) => workflow.execute(principal, command),
    onNote: line => notes.push(line), onError: error => { throw error; } });
  return { notes, tickAt: (time: number) => { at = time; return pump.tick(); } };
}
async function onCall(sessionId: string, options?: { childLossHoldMs?: number }) {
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
  const { tickAt } = recovery(async () => back);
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
  assert.match(waiting.posts[0]!, /没能自动接上/);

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
