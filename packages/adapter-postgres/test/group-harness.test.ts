// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { PgGroupHarness, problemCardTaskId, type PlatformRejection, type UnobservedGroupTurn } from "../src/group-harness.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_harness_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });
const p = randomUUID();
const leader: Principal = { actorId: "leader", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const sessions = [randomUUID(), randomUUID(), randomUUID()];
const groups = [randomUUID(), randomUUID(), randomUUID()];
const store = new PgGroupHarness(pool, p);

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Harness" });
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
    for (const sessionId of sessions) await c.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`, [p, sessionId, randomUUID(), `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  for (const [i, groupId] of groups.entries()) {
    const result = await workflow.execute(leader, { type: "message.group.register", projectId: p, operationId: randomUUID(), groupId, provider: "wechat", connectionId: "wx",
      conversationId: `group-${i}@chatroom`, label: `群 ${i}`, audience: "agency", ownerActorId: "leader", sessionId: sessions[i]!, wake: "doorbell" } as never);
    assert.equal(result.status, "applied", JSON.stringify(result));
  }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

/** A fixture write that skips foreign keys and triggers (a Task row without its revision). */
async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, values);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
/** A settled ordinary message Turn of one group assistant. */
async function settledTurn(sessionIndex: number, state: "completed" | "failed" | "running" = "completed", minutesAgo = 5): Promise<string> {
  const messageId = randomUUID(), turnId = `turn-${randomUUID()}`, at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  await asReplica(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'wechat-doorbell','新消息',$5,1,$6,$6)`, [p, messageId, randomUUID(), sessions[sessionIndex], state === "running" ? "processing" : "replied", at]);
  await asReplica(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,
    read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'assistant',$6,$7,$8,1,$9,$9)`,
    [p, randomUUID(), messageId, sessions[sessionIndex], randomUUID(), state, turnId, "a".repeat(64), at]);
  return turnId;
}
const turnOf = async (turnId: string): Promise<UnobservedGroupTurn> => {
  const turn = (await store.unobservedTurns(72, 100)).find(t => t.turnId === turnId);
  assert.ok(turn, `turn ${turnId} is waiting for observation`);
  return turn;
};
const reject = (code: string, orderRef: string | null = null): PlatformRejection => ({ code, orderRef, accountRef: null, operation: "order.markFailed", httpStatus: 403, source: "envelope" });
const observe = (turn: UnobservedGroupTurn, rejections: PlatformRejection[], threshold = 2) =>
  store.recordObservation({ turn, readState: "read", itemCount: 7, platformResults: rejections.length, rejections, observedAt: new Date().toISOString() }, threshold);

test("only settled Turns of rostered groups are waiting, and each is observed once", async () => {
  const done = await settledTurn(0), running = await settledTurn(0, "running");
  const waiting = await store.unobservedTurns(72, 100);
  assert.ok(waiting.some(t => t.turnId === done && t.groupId === groups[0]));
  assert.ok(!waiting.some(t => t.turnId === running), "a Turn still running is not observed");
  const turn = await turnOf(done);
  assert.equal(await observe(turn, []), true);
  assert.equal(await observe(turn, [reject("SOME_CODE")]), false, "a second observation of the same Turn writes nothing");
  assert.ok(!(await store.unobservedTurns(72, 100)).some(t => t.turnId === done));
  assert.equal(await store.card("SOME_CODE"), null, "the ignored second observation counted nothing");
  const old = await settledTurn(0, "completed", 60 * 80);
  assert.ok(!(await store.unobservedTurns(72, 100)).some(t => t.turnId === old), "outside the look-back window");
});

test("a retry loop in one Turn is one occurrence; the second Turn makes the card ask for its Task, across groups", async () => {
  const first = await turnOf(await settledTurn(0));
  await observe(first, [reject("FORBIDDEN_MARK_FAILED", "A-1"), reject("FORBIDDEN_MARK_FAILED", "A-1"), reject("FORBIDDEN_MARK_FAILED", "A-1")]);
  let card = await store.card("FORBIDDEN_MARK_FAILED");
  assert.deepEqual({ state: card?.state, occurrences: card?.occurrences, taskId: card?.taskId }, { state: "counting", occurrences: 1, taskId: null });
  const second = await turnOf(await settledTurn(1));
  await observe(second, [reject("FORBIDDEN_MARK_FAILED", "B-7")]);
  card = await store.card("FORBIDDEN_MARK_FAILED");
  assert.deepEqual({ state: card?.state, occurrences: card?.occurrences, groups: card?.groupCount, taskId: card?.taskId },
    { state: "task_pending", occurrences: 2, groups: 2, taskId: problemCardTaskId(p, "FORBIDDEN_MARK_FAILED", 1) });
  assert.deepEqual((await store.cardsAwaitingTask()).map(c => c.errorCode), ["FORBIDDEN_MARK_FAILED"]);
  const occurrences = await store.occurrences("FORBIDDEN_MARK_FAILED", 1);
  assert.deepEqual(occurrences.map(o => [o.orderRef, o.groupLabel]), [["A-1", "群 0"], ["B-7", "群 1"]]);
  await assert.rejects(pool.query("UPDATE group_problem_occurrence SET order_ref='x' WHERE project_id=$1", [p]), /immutable/);

  const third = await turnOf(await settledTurn(2));
  await observe(third, [reject("FORBIDDEN_MARK_FAILED", "C-2")]);
  card = await store.card("FORBIDDEN_MARK_FAILED");
  assert.deepEqual({ state: card?.state, occurrences: card?.occurrences, groups: card?.groupCount, generation: card?.generation },
    { state: "task_pending", occurrences: 3, groups: 3, generation: 1 }, "later occurrences count on the same card and ask for no second Task");
});

test("the Task is recorded once and its hand-over once; a closed Task makes the next occurrence open a new generation", async () => {
  const code = "REPORT_PREPARED_REFUSED";
  for (const index of [0, 0]) await observe(await turnOf(await settledTurn(index)), [reject(code, "R-1")]);
  const pending = await store.card(code);
  assert.equal(pending?.state, "task_pending", "two Turns of the same group also reach the threshold");
  const at = new Date().toISOString();
  await store.markTaskCreated(code, 1, at);
  await store.markTaskCreated(code, 1, new Date(Date.now() + 60_000).toISOString());
  await store.markDispatch(code, 1, { to: "tte-duty", at });
  await store.markDispatch(code, 1, { to: "someone-else", at });
  const created = await store.card(code);
  assert.deepEqual({ state: created?.state, taskCreatedAt: created?.taskCreatedAt, to: created?.dispatchedTo }, { state: "task_created", taskCreatedAt: at, to: "tte-duty" });
  assert.ok(!(await store.cardsAwaitingTask()).some(c => c.errorCode === code), "created and handed over: nothing left to do");

  // The Task is still open: a further occurrence counts on the same card.
  const taskId = created!.taskId!;
  // Only the Task's state matters to the card; the row stands in for one the defect step created.
  await asReplica(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,content_document_id,content_revision_id)
    VALUES($1,$2,1,$3,'缺陷','a','dev','in_progress',$4,$5)`, [p, taskId, randomUUID(), randomUUID(), randomUUID()]);
  await observe(await turnOf(await settledTurn(1)), [reject(code, "R-2")]);
  assert.deepEqual([(await store.card(code))?.generation, (await store.card(code))?.occurrences], [1, 3]);

  // Closed: the code coming back is a recurrence, counted from one on a new card that links the old Task.
  await asReplica("UPDATE task SET state='done' WHERE project_id=$1 AND task_id=$2", [p, taskId]);
  await observe(await turnOf(await settledTurn(2)), [reject(code, "R-3")]);
  const next = await store.card(code);
  assert.deepEqual({ generation: next?.generation, state: next?.state, occurrences: next?.occurrences, previous: next?.previousTaskId },
    { generation: 2, state: "counting", occurrences: 1, previous: taskId });
  assert.equal((await store.card(code, 1))?.state, "superseded");
  assert.equal((await store.cards()).filter(card => card.errorCode === code).length, 1, "the list shows the current generation");
  assert.equal((await store.cards({ includeSuperseded: true })).filter(card => card.errorCode === code).length, 2);
});

test("an unreadable Turn is recorded without facts, and a refused hand-over is kept", async () => {
  const turn = await turnOf(await settledTurn(1));
  assert.equal(await store.recordObservation({ turn, readState: "unreadable", itemCount: 0, platformResults: 0, rejections: [], observedAt: new Date().toISOString() }, 2), true);
  await assert.rejects(store.recordObservation({ turn: { ...turn, turnId: `${turn.turnId}-x` }, readState: "unreadable", itemCount: 3, platformResults: 0, rejections: [],
    observedAt: new Date().toISOString() }, 2), /check/i, "an unreadable observation carries no counts");
  const code = "HTTP_502";
  for (const index of [0, 1]) await observe(await turnOf(await settledTurn(index)), [reject(code)]);
  await store.markTaskCreated(code, 1, new Date().toISOString());
  await store.markDispatch(code, 1, { refusal: "FORBIDDEN: not a member", at: new Date().toISOString() });
  const card = await store.card(code);
  assert.deepEqual([card?.dispatchRefusal, card?.dispatchedAt], ["FORBIDDEN: not a member", null]);
  assert.ok(!(await store.cardsAwaitingTask()).some(c => c.errorCode === code), "a refused hand-over is not retried each round");
});
