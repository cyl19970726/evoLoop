// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import pg from "pg";
import type { CommandResult, Principal } from "@evoloop/contracts";
import { CHILD_LOSS_ALERT_HOLD_MS, PROVIDER_RECOVERY_ACTOR } from "@evoloop/contracts/provider-hold";
import { RuntimeProtocolError, RuntimeServerError } from "@evoloop/adapter-codex-app-server";
import { WorkflowService } from "@evoloop/core";
import { RuntimeWorkflowService } from "@evoloop/core/runtime";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { ProviderRecoveryPump } from "../../../apps/coordinator/src/provider-recovery/pump.ts";
import { SessionMessagePump } from "../../../apps/coordinator/src/session-messages/pump.ts";
import { postAttentionMessage } from "../../../apps/coordinator/src/session-attention/pump.ts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { readRecoveryHold } from "../src/session-recovery.ts";

/**
 * A message closed its Session's gate, and then its outcome is clear: it was read back as done after all, or it never began. The gate opens
 * by itself, a few minutes later when it never began; the message is not sent again. Everything short of clear stays for a person.
 * Only the native runtime is scripted; the services, the pumps, the triggers and PostgreSQL are real.
 */
const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_settled_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const p = randomUUID(), role = randomUUID(), roleRev = randomUUID();
const lead: Principal = { actorId: "lead", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
let time = Date.now();
const clock = { now: () => new Date(time).toISOString() };
const deps = { uow, clock, ids: { next: randomUUID }, hasher: { hash: (text: string) => createHash("sha256").update(text).digest("hex") } };
const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(lead, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Settled gates" });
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
beforeEach(() => { time = Date.now(); });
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

type Start = "run" | "refuse" | "refuse_resume" | "lose_the_answer" | "in_use_elsewhere";
interface Turn { id: string; status: string; completedAtUtc: string | null }
/** What the engine of each Session does with the next message, and the history it answers with. */
const engine = new Map<string, { start: Start; turns: Turn[] }>();
const sent: { sessionId: string; input: string }[] = [];
const connection = randomUUID();
let turnCount = 0;
const native = {
  isReady: () => true, nativeInputConnectionId: () => connection, registerBinding: async () => undefined,
  qualifyConversationThread: async () => ({ available: true, reason: "ok", fingerprint: "a".repeat(64) }),
  inspect: async (binding: { nativeThreadId: string }) => ({ thread: { id: binding.nativeThreadId, status: { type: "idle" } } }),
  startConversationTurn: async ({ sessionId, nativeThreadId }: { sessionId: string; nativeThreadId: string }, input: string) => {
    const here = engine.get(sessionId)!;
    if (here.start === "refuse") throw new RuntimeProtocolError("the engine does not offer this model");
    if (here.start === "refuse_resume") throw new RuntimeServerError("thread/resume", 7, -32600, "no rollout found for this thread");
    if (here.start === "in_use_elsewhere") throw new RuntimeServerError("thread/resume", 8, -32600, `thread ${nativeThreadId} already has an active writer`, nativeThreadId);
    sent.push({ sessionId, input });
    if (here.start === "lose_the_answer") throw new Error("the connection went away");
    const turn: Turn = { id: `turn-${++turnCount}`, status: "inProgress", completedAtUtc: null };
    here.turns.unshift(turn);
    return turn;
  },
  listTurns: async ({ sessionId }: { sessionId: string }) => ({ data: [...engine.get(sessionId)!.turns], nextCursor: null }),
  listItems: async () => ({ data: [{ id: "answer", type: "agentMessage", phase: "final_answer", text: "Done" }], nextCursor: null }),
};
const messages = new SessionMessageService({ uow, clock, ids: { next: randomUUID },
  grantFor: async (message, session) => ({ enabled: true, projectId: p, sessionId: session.id, senderActorId: message.senderActorId, receiverActorId: "receiver",
    receiverRoleId: session.roleId, cwd: session.cwd, maxTurns: 1000 }) as never });
/** One round of the message pump, which starts only what waits in this Session. */
const look = (sessionId: string) => new SessionMessagePump({ service: messages, runtime: () => native as never, projects: async () => [p], canWrite: () => true, pollIntervalMs: 1000,
  canStart: async message => message.target.kind === "owned" && message.target.sessionId === sessionId, now: () => time, resumeRefusal: { delaysMs: [] },
  onError: error => { throw error; } }).tick();

async function open(start: Start = "run"): Promise<string> {
  const sessionId = randomUUID(), cwd = "/tmp/settled-gate";
  await apply({ type: "runtime.session.reserve", sessionId, roleId: role, cwd, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
  await runtime.beginSessionCreate(p, sessionId);
  const saved = (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
  const executionProfileRevisionId = saved.executionProfile!.revision.revisionId;
  const profile = { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId };
  await runtime.bindSession(p, sessionId, { owner: "evoloop-codex-app-server", projectId: p, sessionId, roleId: role, cwd, authorizationScope: "project", ...profile,
    nativeThreadId: sessionId, nativeSessionId: `native-${sessionId}`, resumeProfile: profile } as never);
  engine.set(sessionId, { start, turns: [{ id: `old-${sessionId}`, status: "completed", completedAtUtc: new Date(time - HOUR).toISOString() }] });
  return sessionId;
}
async function post(sessionId: string, fromSession?: string): Promise<string> {
  const messageId = randomUUID();
  await apply({ type: "session.message.post", messageId, target: { kind: "owned", sessionId }, content: `work ${messageId}` });
  // What a Session's CLI records when it sends a message from itself (migration 204).
  if (fromSession) await pool.query("INSERT INTO session_message_sender(project_id,message_id,sender_session_id,recorded_at) VALUES($1,$2,$3,now())", [p, messageId, fromSession]);
  return messageId;
}
const gate = async (sessionId: string) => (await uow.read(p, r => r.recovery!.getRecoveryGate(sessionId)))!;
/** The database stamps a gate with its own clock, to the microsecond: the first whole millisecond that is not before it. */
const closedAt = async (sessionId: string) => Number((await pool.query("SELECT ceil(extract(epoch FROM blocked_since)*1000) AS at FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2",
  [p, sessionId])).rows[0].at);
const state = async (id: string) => (await messages.get(p, id)).state;
const timesSent = (id: string) => sent.filter(one => one.input.includes(id)).length;
const opened = async (sessionId: string) => (await uow.read(p, r => r.recovery!.listRecoveryDecisions(sessionId, 20))).filter(d => d.actorId === PROVIDER_RECOVERY_ACTOR);

function recovery(execute: (principal: Principal, command: Parameters<WorkflowService["execute"]>[1]) => Promise<CommandResult> = (principal, command) => workflow.execute(principal, command)) {
  let at = 0;
  const notes: string[] = [], told: { sessionId: string; content: string }[] = [];
  const pump = new ProviderRecoveryPump({ pool, projects: async () => [p], canStart: async () => true, now: () => new Date(at), nextId: randomUUID,
    probe: async () => assert.fail("no provider is probed"), execute,
    tellSender: async (projectId, sessionId, content, messageId, operationId) => {
      told.push({ sessionId, content });
      return postAttentionMessage(workflow, lead, projectId, sessionId, content, messageId, operationId);
    },
    onNote: line => notes.push(line), onError: error => { throw error; } });
  return { notes, told, roundAt: (when: number) => { at = when; return pump.tick(); } };
}
/** Sends a message whose Turn then cannot be found in history: its outcome is unknown and the gate is closed. */
async function lostSight(sessionId: string, fromSession?: string): Promise<{ id: string; turn: Turn }> {
  engine.get(sessionId)!.start = "run";
  const id = await post(sessionId, fromSession); await look(sessionId);
  const turn = engine.get(sessionId)!.turns.shift()!;
  time += 3 * MINUTE; await look(sessionId);
  assert.equal(await state(id), "unknown"); assert.equal((await gate(sessionId)).phase, "blocked");
  return { id, turn };
}
/** History has the Turn again, and it is done. */
async function foundDone(sessionId: string, turn: Turn): Promise<void> {
  engine.get(sessionId)!.turns.unshift({ ...turn, status: "completed", completedAtUtc: clock.now() });
  await look(sessionId);
}
/** The engine turns the next message away before anything began. */
async function turnedAway(sessionId: string, fromSession?: string): Promise<string> {
  engine.get(sessionId)!.start = "refuse";
  const id = await post(sessionId, fromSession); await look(sessionId);
  assert.equal(await state(id), "failed"); assert.equal((await gate(sessionId)).phase, "blocked");
  return id;
}

test("the outcome was unknown and is then read back as done: the gate opens in the next round, what waits goes, and the message is not sent again", async () => {
  const s = await open(), { roundAt } = recovery();
  const { id, turn } = await lostSight(s), next = await post(s);
  const since = await closedAt(s);
  for (const later of [6 * MINUTE, 3 * HOUR, 23 * HOUR]) { await roundAt(since + later); assert.equal((await gate(s)).phase, "blocked", "as long as it is unknown, a person decides"); }
  assert.match((await readRecoveryHold(pool, p, s))!.reason, /结果不明/);
  await foundDone(s, turn);
  assert.equal(await state(id), "replied"); assert.equal((await gate(s)).phase, "blocked");
  const held = (await readRecoveryHold(pool, p, s))!;
  assert.equal(held.canRelease, false); assert.match(held.reason, /做完了.*自动恢复/); assert.doesNotMatch(held.reason, /不明|放行/);
  await roundAt(time);
  assert.notEqual((await gate(s)).phase, "blocked");
  assert.deepEqual((await opened(s)).map(d => [d.kind, d.causeId]), [["resume", id]]);
  await look(s);
  assert.equal(await state(next), "processing"); assert.deepEqual([timesSent(id), timesSent(next)], [1, 1]);
});

test("a message the engine turned away before it began: the gate opens five minutes after it closed, not before, and the message is not sent again", async () => {
  const s = await open(), { roundAt } = recovery();
  const id = await turnedAway(s), since = await closedAt(s);
  assert.equal((await messages.processing(p, id))!.failureCategory, "refused_at_start");
  const held = (await readRecoveryHold(pool, p, s))!;
  assert.equal(held.canRelease, false); assert.match(held.reason, /没有跑起来.*自动恢复.*不会重发/s); assert.doesNotMatch(held.reason, /放行/);
  await roundAt(since + 5 * MINUTE - 1); assert.equal((await gate(s)).phase, "blocked");
  await roundAt(since + 5 * MINUTE); assert.equal((await gate(s)).phase, "open");
  engine.get(s)!.start = "run"; await look(s);
  assert.equal(await state(id), "failed"); assert.equal(timesSent(id), 0);
});

test("it says that it gets going by itself only while nobody has to act on the message that goes first", async () => {
  const s = await open("refuse"), { roundAt } = recovery();
  const id = await post(s); time += 1; const next = await post(s); await look(s);
  assert.equal(await state(id), "failed"); assert.equal((await gate(s)).resumeMessageId, next);
  const held = async () => (await readRecoveryHold(pool, p, s))!, reason = async () => (await messages.get(p, next)).blockedReason;
  // The next round of the pump saves on it that the gate is closed: that says nothing of the message.
  await look(s); assert.match((await reason())!, /^RECOVERY_BLOCKED: /);
  const before = await held(); assert.equal(before.recovers, true);
  const { recovers: _recovers, ...words } = before;
  const wait = (value: string | null) => uow.transaction(p, tx => tx.sessionMessages!.setSessionMessageBlockedReason(next, value));
  for (const somebody of ["MESSAGE_BUDGET_EXHAUSTED: x", "MEDIA_NOT_STORED: x"]) { await wait(somebody); assert.deepEqual(await held(), words, "the words stay as they are"); }
  for (const passes of [null, "PROVIDER_HELD: x", "RATE_LIMITED: x"]) { await wait(passes); assert.deepEqual(await held(), before); }
  await roundAt(await closedAt(s) + 5 * MINUTE); assert.equal((await gate(s)).phase, "message_pending");
  assert.deepEqual([(await held()).code, (await held()).recovers], ["RECOVERY_IN_PROGRESS", true]);
  await wait("MESSAGE_BUDGET_EXHAUSTED: x"); assert.equal("recovers" in await held(), false, "opened, and still nothing goes on behind it");
});

test("proved ten minutes later that it never began: counted from when the gate closed, so it opens in the next round", async () => {
  const s = await open("lose_the_answer"), { roundAt } = recovery();
  const id = await post(s); await look(s);
  assert.equal(await state(id), "unknown");
  const since = await closedAt(s);
  await roundAt(since + 9 * MINUTE); assert.equal((await gate(s)).phase, "blocked");
  time += 11 * MINUTE; await look(s);
  assert.equal((await messages.processing(p, id))!.failureCategory, "never_started");
  assert.equal((await readRecoveryHold(pool, p, s))!.canRelease, false);
  await roundAt(time); assert.equal((await gate(s)).phase, "open"); assert.equal(timesSent(id), 1);
});

test("twice in an hour for what never began, the third stays for a person and says so; what was done after all does not count, nor what is over an hour ago", async () => {
  const s = await open(), { roundAt } = recovery();
  const away = async () => { await turnedAway(s); await roundAt(await closedAt(s) + 5 * MINUTE); return (await gate(s)).phase; };
  // Two hours before the gates close: the decisions are stamped with this clock.
  time -= 2 * HOUR; engine.get(s)!.turns[0]!.completedAtUtc = new Date(time - HOUR).toISOString();
  assert.deepEqual([await away(), await away()], ["open", "open"]);
  time += 2 * HOUR;
  const { turn } = await lostSight(s); await foundDone(s, turn); await roundAt(time);
  assert.equal((await gate(s)).phase, "open");
  assert.deepEqual([await away(), await away(), await away()], ["open", "open", "blocked"]);
  const since = await closedAt(s), before = (await opened(s)).length;
  for (const later of [30 * MINUTE, 2 * HOUR, 20 * HOUR]) await roundAt(since + later);
  assert.equal((await gate(s)).phase, "blocked", "it does not open once the hour is over either"); assert.equal((await opened(s)).length, before);
  const held = (await readRecoveryHold(pool, p, s))!;
  assert.equal(held.canRelease, true); assert.match(held.reason, /放行/);
});

test("what is not clear, or is somebody's to decide, stays for a person", async () => {
  const { roundAt } = recovery();
  const stays: [string, string, number][] = [];
  const refused = await open("refuse_resume"), tried = await post(refused); await look(refused);
  assert.equal(await state(tried), "failed"); assert.equal((await messages.processing(p, tried))!.failureCategory ?? null, null, "tried as often as it may be: that is for a person");
  stays.push(["the thread could not be resumed, tries used up", refused, 6 * MINUTE]);

  const stopped = await open(), stoppedId = await post(stopped); await look(stopped);
  const { message, processing } = await messages.detail(p, stoppedId);
  await apply({ type: "session.message.interrupt", messageId: stoppedId, sessionId: stopped, processingId: processing!.id, nativeTurnId: processing!.nativeTurnId,
    expectedMessageVersion: message.version, expectedProcessingVersion: processing!.version, reason: "stopped by a person" });
  const stoppedTurn = engine.get(stopped)!.turns.shift()!; time += 3 * MINUTE; await look(stopped); await foundDone(stopped, stoppedTurn);
  assert.equal(await state(stoppedId), "replied"); stays.push(["a person stopped it", stopped, 6 * MINUTE]);

  const claimed = await open(); await turnedAway(claimed);
  await pool.query("UPDATE session_recovery_gate SET queue_id=$3,claim_id=$4 WHERE project_id=$1 AND session_id=$2", [p, claimed, randomUUID(), randomUUID()]);
  stays.push(["a queue holds it", claimed, 6 * MINUTE]);
  const settings = await open(); await turnedAway(settings);
  await pool.query("UPDATE session_execution_profile SET activation_state='pending' WHERE project_id=$1 AND session_id=$2", [p, settings]);
  stays.push(["its model settings are not confirmed", settings, 6 * MINUTE]);
  const staysClosed = async () => { for (const [why, s, later] of stays.splice(0)) {
    await roundAt(await closedAt(s) + later);
    assert.equal((await gate(s)).phase, "blocked", why); assert.deepEqual(await opened(s), [], why);
    if (later < HOUR) assert.doesNotMatch((await readRecoveryHold(pool, p, s))!.reason, /自动恢复/, why);
  } };
  await staysClosed();
  // After the others: a look at those a few minutes on would open these two, which nothing but their age keeps closed.
  const old = await open(); await turnedAway(old); stays.push(["closed over a day ago", old, 24 * HOUR + 1000]);
  const oldDone = await open(), sight = await lostSight(oldDone); await foundDone(oldDone, sight.turn); stays.push(["done, but closed over a day ago", oldDone, 24 * HOUR + 1000]);
  await staysClosed();
  // Done since, and left to a person: it is no longer called unknown, or nobody could release it.
  const left = (await readRecoveryHold(pool, p, stopped))!;
  assert.equal(left.canRelease, true); assert.match(left.reason, /放行/); assert.equal((await gate(stopped)).causeState, "completed");

  const paused = await open(); await turnedAway(paused);
  const holdId = randomUUID();
  await pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,version,opened_at) VALUES($1,$2,'codex','held','quota_exhausted','quota spent',1,now())`, [p, holdId]);
  try { await roundAt(await closedAt(paused) + 6 * MINUTE); assert.equal((await gate(paused)).phase, "blocked"); }
  finally { await pool.query("UPDATE runtime_provider_hold SET state='released',released_at=now(),released_by='test' WHERE project_id=$1 AND hold_id=$2", [p, holdId]); }
  await roundAt(await closedAt(paused) + 6 * MINUTE); assert.equal((await gate(paused)).phase, "open", "once the provider is back");
});

test("the thread is in use by another program: the saved proof that nothing was sent opens nothing, however long it waits", async () => {
  const s = await open("in_use_elsewhere"), { roundAt } = recovery();
  const id = await post(s); time += 1; const next = await post(s); await look(s);
  const since = await closedAt(s);
  // Well past the ten minutes after which a start whose answer was lost is proved never to have begun.
  for (const later of [0, 6 * MINUTE, 11 * MINUTE, 3 * HOUR, 23 * HOUR]) {
    time = since + later; await look(s); await roundAt(time);
    const processing = (await messages.processing(p, id))!;
    assert.deepEqual([await state(id), processing.state, processing.preTurnProof?.status, processing.failureCategory ?? null, (await gate(s)).phase],
      ["unknown", "unknown", "observed", null, "blocked"], `${later / MINUTE} minutes`);
    assert.doesNotMatch((await readRecoveryHold(pool, p, s))!.reason, /自动恢复/);
  }
  assert.deepEqual(await opened(s), []); assert.deepEqual([timesSent(id), timesSent(next)], [0, 0]);
});

test("a person releases it at the same moment: one release, no error; and a refusal is noted once and does not use up a try", async () => {
  const s = await open(); await turnedAway(s);
  const byPerson = recovery(async (principal, command) => {
    if (command.type === "runtime.session.recovery.resume" && command.sessionId === s) await apply({ ...command, operationId: randomUUID(), reason: "released by a person", evidenceRef: "seen" });
    return workflow.execute(principal, command);
  });
  await byPerson.roundAt(await closedAt(s) + 5 * MINUTE);
  assert.equal((await gate(s)).phase, "open"); assert.deepEqual(await opened(s), []);
  assert.equal((await uow.read(p, r => r.recovery!.listRecoveryDecisions(s, 20))).length, 1);

  let busy = true;
  const refusing = recovery(async (principal, command) => busy ? { status: "rejected", operationId: command.operationId, code: "SESSION_BUSY", message: "busy" } as CommandResult : workflow.execute(principal, command));
  await turnedAway(s); const since = await closedAt(s);
  for (const later of [5, 6, 7]) await refusing.roundAt(since + later * MINUTE);
  assert.equal(refusing.notes.filter(line => line.includes(s)).length, 1); assert.match(refusing.notes.join("\n"), /SESSION_BUSY/);
  busy = false; await refusing.roundAt(since + 8 * MINUTE); assert.equal((await gate(s)).phase, "open");
  await turnedAway(s); await refusing.roundAt(await closedAt(s) + 5 * MINUTE); assert.equal((await gate(s)).phase, "open", "the refused rounds were not tries");
});

test("a gate that should have opened and has not says that somebody has to release it", async () => {
  const s = await open(); await turnedAway(s);
  assert.equal((await readRecoveryHold(pool, p, s))!.canRelease, false);
  // The wait after which it is overdue, moved back past the five minutes.
  const overdue = (await readRecoveryHold(pool, p, s, -(5 * MINUTE + 1000)))!;
  assert.equal(overdue.canRelease, true); assert.match(overdue.reason, /放行/); assert.doesNotMatch(overdue.reason, /容量/); assert.ok(CHILD_LOSS_ALERT_HOLD_MS > 0);
  // Not where the service can only be read: nothing opens it there however long that takes, and the version installed next does it.
  const waits = async (session: string) => { const held = (await readRecoveryHold(pool, p, session, -(5 * MINUTE + 1000), true))!; assert.equal(held.canRelease, false); assert.match(held.reason, /要等装上新版才会恢复/); }; await waits(s);
  const done = await open(), { turn } = await lostSight(done);
  assert.equal((await gate(done)).causeState, "unknown"); assert.equal((await readRecoveryHold(pool, p, done, -(5 * MINUTE + 1000)))!.canRelease, false);
  await foundDone(done, turn);
  assert.equal((await gate(done)).causeState, "completed"); assert.equal((await readRecoveryHold(pool, p, done))!.canRelease, false, "it opens by itself in a moment");
  const doneOverdue = (await readRecoveryHold(pool, p, done, -(5 * MINUTE + 1000)))!;
  assert.equal(doneOverdue.canRelease, true); assert.match(doneOverdue.reason, /放行/); assert.doesNotMatch(doneOverdue.reason, /不明/); await waits(done);
});

test("the Session that sent a message which never ran is told once that it was not sent again, also when the gate stays closed; nobody else is", async () => {
  const sender = await open(), s = await open(), { roundAt, told } = recovery();
  const forS = () => told.filter(one => one.content.includes(s));
  // It waited ten minutes for its turn: the sender is told when it sent it.
  engine.get(s)!.start = "refuse"; time -= 10 * MINUTE;
  const sentAt = clock.now(), first = await post(s, sender); time += 10 * MINUTE; await look(s);
  assert.equal(await state(first), "failed"); await roundAt(await closedAt(s) + 1000);
  assert.deepEqual(forS().map(one => one.sessionId), [sender], "at once, not when the gate opens");
  assert.ok(forS()[0]!.content.includes(first)); assert.equal(forS()[0]!.content.split(sentAt).length, 3, "in both languages"); assert.match(forS()[0]!.content, /没有跑.*没有重发/s); assert.match(forS()[0]!.content, /not sent again/);
  assert.doesNotMatch(forS()[0]!.content, /refused_at_start|never_started/);
  const since = await closedAt(s); await roundAt(since + 5 * MINUTE); await roundAt(since + 6 * MINUTE);
  assert.equal(forS().length, 1, "once");
  await turnedAway(s); await roundAt(await closedAt(s) + 5 * MINUTE);
  assert.equal(forS().length, 1, "a message without a sending Session has nobody to tell");
  const third = await turnedAway(s, sender);
  await roundAt(await closedAt(s) + 5 * MINUTE); assert.equal((await gate(s)).phase, "blocked"); assert.equal(forS().length, 2);
  assert.ok(forS()[1]!.content.includes(third));
  const late = await open(); await turnedAway(late, sender); await roundAt(await closedAt(late) + 25 * HOUR);
  assert.equal(told.filter(one => one.content.includes(late)).length, 0, "news a day old is not told");
  const done = await open(); await foundDone(done, (await lostSight(done, sender)).turn);
  await roundAt(time); assert.equal((await gate(done)).phase, "open"); assert.equal(told.filter(one => one.content.includes(done)).length, 0, "what was done is not told");
});
