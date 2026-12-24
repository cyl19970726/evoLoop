// Where a task came from and what its group is told (migration 204, PgTaskOrigins). Fixture rows are written in replica mode (no triggers, no
// foreign keys) so that a task's state, due time and acceptance observations can be set as they would be after the business commands.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/index.ts";
import { sendsBack } from "@evoloop/core";
import { PgTaskOrigins, type JudgedObservation, type TaskOriginChange } from "../src/task-origin.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_origin_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const p = randomUUID(), groupSession = randomUUID(), otherSession = randomUUID(), groupId = randomUUID(), thread = randomUUID();
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 24, 2, 0) + minutes * 60_000).toISOString();
const origins = new PgTaskOrigins(pool, p);

async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica"); await c.query(sql, values); await c.query("COMMIT"); }
  catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
before(async () => {
  await migrate(url!, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Fixture',$2)", [p, at(0)]);
  for (const [session, native] of [[groupSession, thread], [otherSession, randomUUID()]] as const)
    await asReplica(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,'assistant','/tmp','project','danger-full-access','never','ready',1,$3,$3,$4,'agent',$5,$5)`, [p, session, native, randomUUID(), at(0)]);
  await asReplica(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,
    reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at) VALUES($1,$2,'wechat','wx','g-1@chatroom','一号群','group','agency','leader',$3,'doorbell',30,'active','leader','leader',1,$4,$4)`,
    [p, groupId, groupSession, at(0)]);
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

/** A task in `state`, its current revision created at `stateAt`, completion boundary `boundary`. */
async function task(state: string, stateAt: string, boundary: string | null = null): Promise<string> {
  const taskId = randomUUID(), revisionId = randomUUID();
  await asReplica(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,content_document_id,content_revision_id) VALUES($1,$2,1,$3,'给代理开新卡','a','dev',$4,$5,$6)`,
    [p, taskId, revisionId, state, randomUUID(), randomUUID()]);
  await asReplica(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,actor_id,reason,created_at,content_document_id,content_revision_id,basis_set_id)
    VALUES($1,$2,$3,1,'给代理开新卡','a','dev',$4,'lead','r',$5,$6,$7,$8)`, [p, taskId, revisionId, state, stateAt, randomUUID(), randomUUID(), state === "cancelled" ? null : randomUUID()]);
  if (boundary) await asReplica(`INSERT INTO task_proposal(project_id,task_id,task_revision_id,consumer,use_required,evidence,stop_condition,created_at,completion_boundary) VALUES($1,$2,$3,'c',true,'e','s',$4,$5)`,
    [p, taskId, revisionId, stateAt, boundary]);
  return taskId;
}
/** The task moves to `state` with a new current revision at `stateAt`. */
async function move(taskId: string, state: string, stateAt: string, boundary: string | null = null): Promise<void> {
  const revisionId = randomUUID();
  await asReplica(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,actor_id,reason,created_at,content_document_id,content_revision_id,basis_set_id)
    VALUES($1,$2,$3,2,'给代理开新卡','a','dev',$4,'lead','r',$5,$6,$7,$8)`, [p, taskId, revisionId, state, stateAt, randomUUID(), randomUUID(), state === "cancelled" ? null : randomUUID()]);
  if (boundary) await asReplica(`INSERT INTO task_proposal(project_id,task_id,task_revision_id,consumer,use_required,evidence,stop_condition,created_at,completion_boundary) VALUES($1,$2,$3,'c',true,'e','s',$4,$5)`,
    [p, taskId, revisionId, stateAt, boundary]);
  await asReplica(`UPDATE task SET state=$3, current_revision_id=$4, version=version+1 WHERE project_id=$1 AND task_id=$2`, [p, taskId, state, revisionId]);
}
const observe = (taskId: string, result: string, verdict: string | null, createdAt: string, reason = "看过") => asReplica(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at,review_verdict)
  VALUES($1,$2,$3,$4,'reviewer','agent',$5,'e',$6,'reviewer',$7,$8)`, [p, randomUUID(), taskId, randomUUID(), result, reason, createdAt, verdict]);
const plan = (taskId: string, dueAt: string | null, updatedAt: string) => asReplica(`INSERT INTO task_work_plan(project_id,task_id,version,due_at,actor_id,reason,updated_at)
  VALUES($1,$2,1,$3,'lead','r',$4) ON CONFLICT (project_id,task_id) DO UPDATE SET due_at=EXCLUDED.due_at, updated_at=EXCLUDED.updated_at, version=task_work_plan.version+1`, [p, taskId, dueAt, updatedAt]);
const judge = (observation: JudgedObservation, flowName: string | null) => sendsBack(observation as never, flowName);
const handover = async (taskId: string, handedOverAt: string, deliveryId = randomUUID()) => {
  await asReplica(`INSERT INTO task_handover(project_id,task_id,delivery_id,task_revision_id,handed_over_at) VALUES($1,$2,$3,$4,$5)`, [p, taskId, deliveryId, randomUUID(), handedOverAt]);
  return deliveryId;
};
const liveUse = (taskId: string, result: "good" | "bad", createdAt: string, seen = "代理那边还是收不到卡", deliveryId = randomUUID()) => asReplica(`INSERT INTO task_live_use(project_id,live_use_id,task_id,task_revision_id,delivery_id,actor_id,used_at,used_where,seen,result,created_at)
  VALUES($1,$2,$3,$4,$5,'owner',$6,'一号群',$7,$8,$6)`, [p, randomUUID(), taskId, randomUUID(), deliveryId, createdAt, seen, result]);
const text = (change: TaskOriginChange) => `${change.kind}:${change.title}${change.reason ? `:${change.reason}` : ""}${change.dueAt !== undefined ? `:${change.dueAt}` : ""}`;

test("lookups: a Session by its native thread, the group of a Session, the Session a message was sent from", async () => {
  assert.equal(await origins.sessionByThread(thread), groupSession);
  assert.equal(await origins.sessionByThread(randomUUID()), null);
  assert.deepEqual(await origins.groupOfSession(groupSession), { groupId, label: "一号群" });
  assert.equal(await origins.groupOfSession(otherSession), null, "not a group assistant's Session");
  const message = randomUUID();
  await origins.recordSender(message, groupSession, at(1));
  await origins.recordSender(message, otherSession, at(2));
  assert.equal(await origins.senderOf(message), groupSession, "the first record stands");
});

test("an origin is recorded once on create and replaced only by a later record, the earlier ones kept", async () => {
  const taskId = await task("todo", at(0));
  const first = await origins.recordOrigin({ taskId, sessionId: groupSession, groupId, source: "caller", actorId: "assistant", at: at(1) }, { firstOnly: true });
  assert.deepEqual([first.revision, first.source, first.groupLabel], [1, "caller", "一号群"]);
  const replay = await origins.recordOrigin({ taskId, sessionId: groupSession, groupId, source: "message", messageId: randomUUID(), actorId: "lead", at: at(2) }, { firstOnly: true });
  assert.equal(replay.revision, 1, "a replayed create keeps the first record");
  const set = await origins.recordOrigin({ taskId, sessionId: groupSession, groupId, source: "set", actorId: "lead", reason: "统筹核对后补记", at: at(3) });
  assert.deepEqual([set.revision, set.reason], [2, "统筹核对后补记"]);
  assert.deepEqual((await origins.history(taskId)).map(o => [o.revision, o.source]), [[2, "set"], [1, "caller"]]);
  await assert.rejects(pool.query("DELETE FROM task_origin WHERE project_id=$1", [p]), /immutable/);
});

test("changes become notices only after the acting moment, each once; sent back by core's own rule; a task to be really used: handed over, then a bad use, then done", async () => {
  const acting = at(10);
  // Recorded before acting: its change while recording is only taken in.
  const early = await task("in_progress", at(0));
  await origins.recordOrigin({ taskId: early, sessionId: groupSession, groupId, source: "caller", actorId: "assistant", at: at(1) });
  await move(early, "cancelled", at(5));
  assert.deepEqual(await origins.collect(null, text, at(6), judge), [], "while recording nothing is told");
  assert.deepEqual(await origins.collect(acting, text, at(11), judge), [], "and the change is not told later either");

  const used = await task("in_progress", at(11), "used");
  await origins.recordOrigin({ taskId: used, sessionId: groupSession, groupId, source: "caller", actorId: "assistant", at: at(12) });
  await observe(used, "failed", null, at(13), "截图里没有出卡记录");
  await observe(used, "notUsed", "owner", at(13), "等使用者定");   // waiting for the user's decision: not sent back
  await plan(used, at(60 * 24), at(14));
  let notices = await origins.collect(acting, text, at(15), judge);
  assert.deepEqual(notices.map(n => [n.kind, n.text]).sort(), [["rescheduled", `rescheduled:给代理开新卡:${at(60 * 24)}`], ["returned", "returned:给代理开新卡:截图里没有出卡记录"]].sort());
  assert.deepEqual(await origins.collect(acting, text, at(16), judge), [], "each change once");
  // Two reviewers accept: nothing yet. The service finds it handed over: once, whoever accepted.
  await observe(used, "used", "pass", at(17)); await observe(used, "used", "pass", at(17));
  assert.deepEqual(await origins.collect(acting, text, at(18), judge), [], "an accepting observation alone says nothing");
  await handover(used, at(19));
  notices = await origins.collect(acting, text, at(20), judge);
  assert.deepEqual(notices.map(n => n.kind), ["awaiting_use"], "handed over, waiting to be really used");
  await liveUse(used, "bad", at(21));
  notices = await origins.collect(acting, text, at(22), judge);
  assert.deepEqual(notices.map(n => [n.kind, n.text]), [["used_bad", "used_bad:给代理开新卡:代理那边还是收不到卡"]]);
  await liveUse(used, "good", at(23));
  await move(used, "done", at(24), "used");
  notices = await origins.collect(acting, text, at(25), judge);
  assert.deepEqual(notices.map(n => n.kind), ["done"], "a good use says nothing by itself; done does");

  // Waiting notices carry the group's Session now and whether it is ready; a retired group has none.
  let waiting = await origins.noticesAwaitingPost();
  assert.ok(waiting.length >= 5 && waiting.every(n => n.currentSessionId === groupSession && n.ready));
  await origins.countNotReady(waiting[0]!.taskId, waiting[0]!.noticeKey);
  assert.equal((await origins.noticesAwaitingPost()).find(n => n.noticeKey === waiting[0]!.noticeKey)!.attempts, 1, "the next post is a new operation");
  await asReplica(`UPDATE runtime_session SET state='creating' WHERE project_id=$1 AND session_id=$2`, [p, groupSession]);
  assert.ok((await origins.noticesAwaitingPost()).every(n => !n.ready), "a Session that is not ready");
  await asReplica(`UPDATE runtime_session SET state='ready' WHERE project_id=$1 AND session_id=$2`, [p, groupSession]);
  // Posted, or refused for good: no longer waiting; a post is never undone by a later refusal.
  const [one, two] = waiting;
  await origins.markNoticePost(one!.taskId, one!.noticeKey, { messageId: randomUUID(), at: at(26) });
  await origins.markNoticePost(two!.taskId, two!.noticeKey, { refusal: "MESSAGE_POST_REJECTED:FORBIDDEN", at: at(26) });
  await origins.markNoticePost(one!.taskId, one!.noticeKey, { refusal: "late", at: at(27) });
  waiting = await origins.noticesAwaitingPost();
  assert.ok(!waiting.some(n => n.noticeKey === one!.noticeKey || n.noticeKey === two!.noticeKey));
  // Back to recording: what still waits is dropped.
  assert.equal(await origins.dropWaiting("RECORD_ONLY"), waiting.length);
  assert.deepEqual(await origins.noticesAwaitingPost(), []);
});

test("a message sent through an agent seat is found by its session message id; the group of a message", async () => {
  const seatMessage = randomUUID(), sessionMessage = randomUUID();
  await origins.recordSender(seatMessage, groupSession, at(30));
  // A message a seat holds keeps its own id until it is sent; then it names the session message (only these columns matter to the lookup).
  await asReplica(`INSERT INTO agent_seat_message(project_id,seat_id,message_id,operation_id,sender_actor_id,content,when_busy,state,ordered_at,version,created_at,updated_at,session_message_id)
    VALUES($1,$2,$3,$4,'group-assistant','x','queue','held',$5,1,$5,$5,$6)`, [p, randomUUID(), seatMessage, randomUUID(), at(30), sessionMessage]);
  assert.equal(await origins.senderOf(sessionMessage), groupSession);
  assert.deepEqual(await origins.groupOfMessage(sessionMessage), { groupId, label: "一号群", sessionId: groupSession });
  assert.equal(await origins.groupOfMessage(randomUUID()), null);
});

test("the acting moment: set once, kept until the project records only again or loses its enabled entry", async () => {
  const other = new PgTaskOrigins(pool, p);
  assert.equal(await other.actingSince(), null);
  assert.equal(await other.setActing(at(30)), at(30));
  assert.equal(await other.setActing(at(40)), at(30), "kept across rounds and restarts");
  assert.equal(await other.setActing(null), null);
  assert.equal(await other.setActing(at(50)), at(50), "acting again is a new moment");
  assert.equal(await PgTaskOrigins.clearActingExcept(pool, [p]), 0, "an enabled project keeps it");
  assert.ok(await PgTaskOrigins.clearActingExcept(pool, []) >= 1);
  assert.equal(await other.actingSince(), null, "disabled, removed or invalid: cleared");
});

test("a delivery handed over and used before the notifier looked is told by what came later only; a notice that keeps failing is given up after five", async () => {
  const acting = at(100);
  const quick = await task("in_progress", at(100), "used");
  await origins.recordOrigin({ taskId: quick, sessionId: groupSession, groupId, source: "caller", actorId: "assistant", at: at(101) });
  const delivery = await handover(quick, at(102));
  await liveUse(quick, "bad", at(103), "还是不行", delivery);
  let notices = await origins.collect(acting, text, at(104), judge);
  assert.deepEqual(notices.map(n => n.kind), ["used_bad"], "never 'not used yet' for a delivery already used");
  const again = await handover(quick, at(105));
  await liveUse(quick, "good", at(106), "好了", again);
  await move(quick, "done", at(107), "used");
  notices = await origins.collect(acting, text, at(108), judge);
  assert.deepEqual(notices.map(n => n.kind), ["done"]);

  const [failing] = notices;
  for (let n = 1; n <= 4; n++) assert.equal(await origins.countFailure(failing!.taskId, failing!.noticeKey, "ERROR:OPERATION_REUSED"), false);
  assert.equal(await origins.countFailure(failing!.taskId, failing!.noticeKey, "ERROR:OPERATION_REUSED"), true, "the fifth gives it up");
  const kept = (await origins.notices(quick)).find(n => n.noticeKey === failing!.noticeKey)!;
  assert.equal(kept.refusal, "ERROR:OPERATION_REUSED");
  assert.ok(!(await origins.noticesAwaitingPost()).some(n => n.noticeKey === failing!.noticeKey));
});
