// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type { Principal } from "@evoloop/contracts";
import { WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { PgDirectInputs } from "../src/direct-input.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(url).pathname.slice(1)))
  throw new Error("Owner stop PG tests require a dedicated evoloop_*_test database");
const schema = `el_owner_stop_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const projectId = randomUUID(), roleId = randomUUID();
const now = () => new Date().toISOString();
const person = (actorId: string): Principal => ({ actorId, projectIds: [projectId],
  permissions: ["task", "document", "session", "management"], identityKind: "human" });
const owner = person("owner"), second = person("second-person");
const agent: Principal = { ...person("another-agent"), identityKind: "agent", decisions: true };
const REASON = "所有者停下后又说了一句";

/** One service over its own connections, as one run of the process has. */
function boot() {
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  const uow = new PostgresUnitOfWork(pool);
  const deps = { uow, clock: { now }, ids: { next: randomUUID },
    hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
    communicationCheck: async () => {}, memberRegistered: async () => true };
  return { pool, uow, workflow: new WorkflowService(deps as ConstructorParameters<typeof WorkflowService>[0]),
    messages: new SessionMessageService({ ...deps, principalOf: async (_project: string, actorId: string) => [owner, second, agent].find(one => one.actorId === actorId) ?? null } as unknown as ConstructorParameters<typeof SessionMessageService>[0]) };
}
let service = boot();
const query = (sql: string, values: unknown[] = []) => service.pool.query(sql, values);
const execute = (principal: Principal, command: Record<string, unknown>, written = true) =>
  service.workflow.execute(principal, { projectId, operationId: randomUUID(), ...command } as Parameters<WorkflowService["execute"]>[1],
    [], undefined, undefined, written);
async function applied(principal: Principal, command: Record<string, unknown>, written = true) {
  const result = await execute(principal, command, written);
  assert.equal(result.status, "applied", JSON.stringify(result));
}

async function session() {
  const id = randomUUID();
  await query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/owner-stop-test','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,
    [projectId, id, roleId, `thread-${id}`, `native-${id}`, randomUUID()]);
  return id;
}
/** A message whose Turn is under way. */
async function running(sessionId: string) {
  const messageId = randomUUID(), turnId = `turn-${messageId}`;
  await query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner','the work','processing',1,now() - interval '1 minute',now() - interval '1 second')`, [projectId, messageId, randomUUID(), sessionId]);
  await query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now() - interval '1 second',now() - interval '1 second')`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), turnId, "a".repeat(64)]);
  return { messageId, turnId };
}
async function pressStop(by: Principal, sessionId: string, turn: { messageId: string; turnId: string }) {
  const { message, processing } = await service.messages.detail(projectId, turn.messageId);
  await applied(by, { type: "session.message.interrupt", messageId: turn.messageId, sessionId, processingId: processing!.id,
    nativeTurnId: turn.turnId, expectedMessageVersion: message.version, expectedProcessingVersion: processing!.version, reason: "stop" });
}
const ends = (turn: { messageId: string; turnId: string }, end: { status?: string; error?: { category: string; summary: string } } = {}) =>
  service.messages.settle(projectId, turn.messageId,
    { id: turn.turnId, status: end.status ?? "interrupted", completedAtUtc: now(), ...(end.error ? { error: end.error } : {}) } as
      Parameters<SessionMessageService["settle"]>[2], null);
/** A Session whose running Turn this person stopped, and which the engine then ended as interrupted. */
async function stopped(by: Principal = owner) {
  const id = await session(), turn = await running(id);
  await pressStop(by, id, turn);
  await ends(turn);
  return id;
}
async function say(principal: Principal, sessionId: string, content: string, written = true) {
  const messageId = randomUUID();
  await applied(principal, { type: "session.message.post", messageId, target: { kind: "owned", sessionId }, content }, written);
  return messageId;
}
const gate = async (sessionId: string) => (await query("SELECT phase,resume_message_id FROM session_recovery_gate WHERE session_id=$1", [sessionId])).rows[0];
const decisions = async (sessionId: string) => (await query(
  "SELECT actor_id,reason,kind FROM session_recovery_decision WHERE session_id=$1 ORDER BY created_at", [sessionId])).rows;
const words = async (sessionId: string) => (await query(
  "SELECT content,state FROM session_message WHERE session_id=$1 ORDER BY created_at,message_id", [sessionId])).rows.map(row => `${row.content}:${row.state}`);
const view = (principal: Principal, sessionId: string) => service.workflow.getSessionRecovery(principal, projectId, sessionId);

before(async () => {
  await migrate(url!, schema);
  const createOperation = randomUUID(), later = new Date(Date.now() + 14 * 86400000).toISOString();
  await applied(owner, { type: "project.create", operationId: createOperation, title: "Owner stop test" });
  await applied(owner, { type: "role.bootstrap", roleId, projectCreateOperationId: createOperation, reason: "test",
    proposal: { title: "Lead", roleClass: "system", templateKey: "lead", goal: "g", independentResponsibility: "r", ownerScope: "project",
      inputs: ["goals"], writableAssets: [], deliverables: ["plan"], triggers: ["message"], workflow: "w", handoffBoundary: "h",
      evidence: [{ kind: "backlog", observation: "o", sourceRef: `project:${projectId}`, observedAtUtc: now() },
        { kind: "effect", observation: "o", sourceRef: "s", observedAtUtc: now() },
        { kind: "cost", observation: "o", sourceRef: "s", observedAtUtc: now() }],
      alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind, assessment: "a", estimatedCost: "low" })),
      baseline: "b", expectedEffect: "e", costLimit: "c", trialDays: 14, reviewAtUtc: later, exitCriteria: "x" } });
});
after(async () => {
  await query(`DROP SCHEMA ${schema} CASCADE`);
  await service.pool.end();
});

test("the next words of the one who pressed stop release it, once, on the record", async () => {
  const id = await stopped();
  assert.equal((await gate(id)).phase, "blocked");
  assert.equal((await view(owner, id)).resumesOnYourWords, true);
  assert.equal((await view(second, id)).resumesOnYourWords, false);
  assert.equal((await view(agent, id)).resumesOnYourWords, false);
  await say(owner, id, "go on");
  assert.equal((await gate(id)).phase, "open");
  await say(owner, id, "and then this");
  assert.deepEqual(await decisions(id), [{ actor_id: "owner", reason: REASON, kind: "resume" }]);
  assert.deepEqual(await words(id), ["the work:failed", "go on:queued", "and then this:queued"]);
});

test("words said before the stop stay where they are and still go first", async () => {
  const id = await session(), turn = await running(id);
  const queued = await say(owner, id, "said while it worked");
  await pressStop(owner, id, turn);
  await ends(turn);
  assert.deepEqual(await gate(id), { phase: "blocked", resume_message_id: queued });
  await say(owner, id, "said after the stop");
  assert.deepEqual(await gate(id), { phase: "message_pending", resume_message_id: queued });
  assert.deepEqual(await words(id), ["the work:failed", "said while it worked:queued", "said after the stop:queued"]);
  await applied(owner, { type: "session.message.cancel", messageId: queued, expectedVersion: 1, reason: "not this" });
  assert.equal((await gate(id)).phase, "open");
});

test("another agent, another person, and words the owner did not say here themselves release nothing", async () => {
  const id = await stopped();
  await say(agent, id, "an agent's words");
  await say(second, id, "another person's words");
  await say(owner, id, "posted for the owner by the service, as a timer or a notice is", false);
  assert.equal((await gate(id)).phase, "blocked");
  assert.deepEqual(await decisions(id), []);
  await say(owner, id, "the owner's own");
  assert.notEqual((await gate(id)).phase, "blocked");
  assert.equal((await decisions(id)).length, 1);
});

test("any other stop keeps asking for a release", async () => {
  const held = async (id: string, why: string) => {
    assert.equal((await view(owner, id)).resumesOnYourWords, false, why);
    await say(owner, id, "go on");
    assert.equal((await gate(id)).phase, "blocked", why);
    assert.deepEqual(await decisions(id), [], why);
  };
  await held(await stopped(agent), "somebody else pressed stop");
  const unasked = await session(), own = await running(unasked);
  await ends(own);
  await held(unasked, "interrupted, and nobody here asked for it");
  for (const [why, end] of [["ended as failed", { status: "failed" }],
    ["interrupted with a fault of its own", { error: { category: "native_failure", summary: "the process was lost" } }]] as const) {
    const id = await session(), turn = await running(id);
    await pressStop(owner, id, turn);
    await ends(turn, end);
    await held(id, why);
  }
  const unknown = await session(), lost = await running(unknown);
  await pressStop(owner, unknown, lost);
  await query("UPDATE session_message_processing SET state='unknown',version=version+1,updated_at=now() WHERE message_id=$1", [lost.messageId]);
  await query("UPDATE session_message SET state='unknown',version=version+1 WHERE message_id=$1", [lost.messageId]);
  await held(unknown, "the outcome is unknown");
});

test("the release and the words are one transaction: neither happens without the other", async () => {
  const id = await stopped();
  await query(`CREATE FUNCTION break_the_journal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'cut off'; END $$`);
  await query("CREATE TRIGGER cut_off BEFORE INSERT ON operation_journal FOR EACH ROW EXECUTE FUNCTION break_the_journal()");
  const command = { type: "session.message.post", operationId: randomUUID(), messageId: randomUUID(), target: { kind: "owned", sessionId: id }, content: "go on" };
  try {
    await assert.rejects(execute(owner, command), /cut off/);
  } finally {
    await query("DROP TRIGGER cut_off ON operation_journal");
    await query("DROP FUNCTION break_the_journal");
  }
  assert.equal((await gate(id)).phase, "blocked");
  assert.deepEqual(await decisions(id), []);
  assert.deepEqual(await words(id), ["the work:failed"]);
  await applied(owner, command);
  await applied(owner, command);
  assert.equal((await gate(id)).phase, "open");
  assert.equal((await decisions(id)).length, 1);
  assert.deepEqual(await words(id), ["the work:failed", "go on:queued"]);
});

test("a restart in between changes nothing", async () => {
  const id = await stopped();
  await service.pool.end();
  service = boot();
  assert.equal((await view(owner, id)).resumesOnYourWords, true);
  await say(owner, id, "go on");
  assert.equal((await gate(id)).phase, "open");
});

// Last: a held provider holds every Session of this project.
test("words said after the press, before the Turn has ended, release the stop as soon as it has", async () => {
  const id = await session(), turn = await running(id);
  const before = await say(owner, id, "said while it worked");
  const inputs = new PgDirectInputs(service.pool);
  assert.equal((await inputs.inspect(projectId, id, "owner")).stopping, false);
  await pressStop(owner, id, turn);
  assert.equal((await inputs.inspect(projectId, id, "owner")).stopping, true);
  await say(owner, id, "change it to this");
  await ends(turn);
  assert.deepEqual(await gate(id), { phase: "message_pending", resume_message_id: before });
  assert.deepEqual(await decisions(id), [{ actor_id: "owner", reason: REASON, kind: "resume" }]);
  assert.deepEqual(await words(id), ["the work:failed", "said while it worked:queued", "change it to this:queued"]);
});

test("work assigned while it stops is told, and still releases nothing: assigning is not saying go on", async () => {
  const id = await session(), turn = await running(id);
  const taskId = randomUUID();
  await applied(owner, { type: "task.create", taskId, title: "整理接口说明", content: "# 整理接口说明", acceptance: "说明能照着用", owner: roleId });
  await applied(owner, { type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  await pressStop(owner, id, turn);
  await applied(owner, { type: "task.assignment.set", taskId, expectedTaskVersion: 2, expectedVersion: 0, target: { kind: "owned", sessionId: id },
    recipientActorId: "agent", reason: "你管接口文档" });
  await ends(turn);
  assert.equal((await gate(id)).phase, "blocked");
  assert.deepEqual(await decisions(id), []);
  assert.equal((await words(id)).filter(word => word.startsWith("任务「整理接口说明」") && word.endsWith(":queued")).length, 1, "the notice waits, told");
});

test("a question put to it from an own Session while it stops releases nothing; a word on its own page still does", async () => {
  const id = await session(), seatId = randomUUID(), ownSeat = randomUUID(), own = randomUUID();
  for (const [seat, kind] of [[seatId, "team"], [ownSeat, "own"]]) await query(`INSERT INTO agent_seat(project_id,seat_id,role_id,name,kind,current_seq,current_session_id,operation_id,create_reason,created_by,created_at)
    VALUES($1,$2,$3,$4,$4,0,NULL,$5,'test','owner',now())`, [projectId, seat, roleId, kind, randomUUID()]);
  await query(`INSERT INTO own_session(project_id,own_session_id,seat_id,session_id,role_id,title,mode,cwd,model,model_name,runtime_provider,state,first_message_id,owner_actor_id,created_at,last_at)
    VALUES($1,$2,$3,$4,$5,'t','talk','/tmp/own','m','m','codex','open',$6,'owner',now(),now())`, [projectId, own, ownSeat, randomUUID(), roleId, randomUUID()]);
  /** The words of a question at the seat, kept there under one ID and queued in the Session under that same or, after a move, another. */
  const asks = async (messageId: string) => {
    const kept = randomUUID();
    await query(`INSERT INTO agent_seat_message(project_id,seat_id,message_id,operation_id,sender_actor_id,content,when_busy,state,delivery,session_id,session_message_id,ordered_at,version,created_at,updated_at)
      VALUES($1,$2,$3,$4,'owner','one question','queue','sent','posted',$5,$6,now(),1,now(),now())`, [projectId, seatId, kept, randomUUID(), id, messageId]);
    await query(`INSERT INTO own_session_question(project_id,question_id,own_session_id,seat_id,team_message_id,to_group,content,asked_at) VALUES($1,$2,$3,$4,$5,false,'one question',now())`,
      [projectId, randomUUID(), own, seatId, kept]);
  };
  const first = await running(id);
  await pressStop(owner, id, first);
  await asks(await say(owner, id, "one question"));
  await ends(first);
  assert.equal((await gate(id)).phase, "blocked");
  assert.deepEqual(await decisions(id), []);

  const other = await session(), second = await running(other);
  await pressStop(owner, other, second);
  await say(owner, other, "change it to this");
  await ends(second);
  assert.equal((await gate(other)).phase, "message_pending", "the same words said on its own page");
});

test("what others say while it stops releases nothing, nor does a Turn that did not end as interrupted", async () => {
  const id = await session(), turn = await running(id);
  await pressStop(owner, id, turn);
  await say(agent, id, "an agent's words");
  await say(second, id, "another person's words");
  await ends(turn);
  assert.equal((await gate(id)).phase, "blocked");
  const broke = await session(), other = await running(broke);
  await pressStop(owner, broke, other);
  await say(owner, broke, "said after the press");
  await ends(other, { status: "failed", error: { category: "native_failure", summary: "broke" } });
  assert.equal((await gate(broke)).phase, "blocked");
  assert.deepEqual([await decisions(id), await decisions(broke)], [[], []]);
});

test("a paused model account is not this to release", async () => {
  const id = await stopped();
  await service.uow.transaction(projectId, tx => tx.recovery!.openProviderHold({ id: randomUUID(), provider: "codex", category: "quota_exhausted",
    causeSessionId: id, causeMessageId: randomUUID(), reason: "spent", quotaResetAt: null, quotaResetText: null }, now()));
  assert.equal((await view(owner, id)).resumesOnYourWords, false);
  await say(owner, id, "go on");
  assert.equal((await gate(id)).phase, "blocked");
  assert.deepEqual(await decisions(id), []);
});
