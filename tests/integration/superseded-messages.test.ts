// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate } from "../../packages/adapter-postgres/src/index.ts";
import { readWorkBoardWaitingMessages } from "../../packages/adapter-postgres/src/work-board.ts";
import { MAX_REMINDERS_PER_ROUND, reminderId, SupersededMessagesPump } from "../../apps/coordinator/src/superseded-messages/pump.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/\/evoloop_[a-z0-9_]*test(?:\?|$)/.test(url)) throw new Error("Superseded message test needs a dedicated evoloop_*test database");

test("a superseded message tells its sender once, and is closed as superseded when nobody deals with it in time; others are left alone", async t => {
  await migrate(url);
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  t.after(() => pool.end());
  const projectId = randomUUID(), role = randomUUID();
  const hour = 3_600_000, start = Date.now();
  const ago = (ms: number) => new Date(start - ms).toISOString();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Superseded fixture',now())", [projectId]);
  const session = async (actorId: string) => {
    const id = randomUUID();
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/superseded','project','danger-full-access','never','ready',1,$4,$4,$5,$6,now(),now())`,
      [projectId, id, role, randomUUID(), randomUUID(), actorId]);
    return id;
  };
  const leaderSession = await session("leader"), workerSession = await session("worker");
  const message = async (sender: string, over: { supersededAgo?: number; confirmed?: boolean } = {}) => {
    const id = randomUUID();
    const marked = over.supersededAgo !== undefined;
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at,
      superseded_at,superseded_by_run,superseded_confirmed_at,superseded_confirmed_by,blocked_reason)
      VALUES($1,$2,$3,'owned',$4,$5,'请继续做第 4 项复核','queued',1,$6,$6,$7,$8,$9,$10,$11)`,
      [projectId, id, randomUUID(), workerSession, sender, ago(over.supersededAgo !== undefined ? over.supersededAgo + 1000 : 5000),
        marked ? ago(over.supersededAgo!) : null, marked ? randomUUID() : null, over.confirmed ? ago(1000) : null, over.confirmed ? sender : null,
        marked && !over.confirmed ? "SUPERSEDED: its Task Run was stopped on request (fixture); the sender cancels or confirms it" : null]);
    return id;
  };
  const reminded = await message("leader", { supersededAgo: 10 * 60_000 });
  const old = await message("leader", { supersededAgo: 3 * hour }); // already superseded long before the pump first looks
  const noSession = await message("result-notifier", { supersededAgo: 3 * hour });
  const plain = await message("leader");
  const confirmed = await message("leader", { supersededAgo: 3 * hour, confirmed: true });
  const state = async (id: string) => (await pool.query("SELECT state,blocked_reason,superseded_at,version FROM session_message WHERE message_id=$1", [id])).rows[0];
  const posts: Array<{ sessionId: string; content: string; messageId: string; operationId: string }> = [];
  let clock = new Date(start);
  // The reminder is a real queued message, as postAttentionMessage makes it: its row (and its time) is the record the two hours start from.
  const post = async (_project: string, sessionId: string, content: string, messageId: string, operationId: string) => {
    posts.push({ sessionId, content, messageId, operationId });
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'result-notifier',$5,'queued',1,$6,$6) ON CONFLICT DO NOTHING`, [projectId, messageId, operationId, sessionId, content, clock.toISOString()]);
    return { ok: true as const };
  };
  const make = () => new SupersededMessagesPump({ pool, canWrite: () => true, now: () => clock, post });
  const pump = make();
  await pump.tick();
  assert.equal(posts.length, 2, "only senders with a Session of their own are told: the two messages of the leader");
  assert.ok(posts.every(p => p.sessionId === leaderSession));
  const first = posts.find(p => p.messageId === reminderId("message", projectId, reminded))!;
  assert.ok(first.content.includes(reminded) && first.content.includes("session.message.confirmSuperseded") && first.content.includes("session.message.cancel"));
  assert.equal((await state(old)).state, "queued", "superseded three hours ago, but nobody was told yet: it is not closed before its reminder");
  assert.equal((await state(noSession)).state, "queued", "a sender with no Session of its own is never closed for");
  assert.equal((await state(plain)).state, "queued"); assert.equal((await state(plain)).blocked_reason, null);
  assert.equal((await state(confirmed)).state, "queued", "a confirmed message is the sender's decision and is not touched");
  await pump.tick();
  assert.equal(posts.length, 2, "told once");
  await make().tick();
  assert.equal(posts.length, 2, "a restart does not tell again: the reminder row is the record");
  clock = new Date(start + 2 * hour - 60_000);
  await make().tick();
  assert.equal((await state(old)).state, "queued", "one minute short of two hours after the reminder");
  const waiting = async (at: string) => (await readWorkBoardWaitingMessages(pool, projectId, at)).awaitingSenderDispositionAtEnd;
  clock = new Date(start + 2 * hour);
  await pump.tick();
  for (const id of [reminded, old]) {
    assert.equal((await state(id)).state, "cancelled", "two hours after the reminder, unanswered");
    assert.match((await state(id)).blocked_reason, /^SUPERSEDED_EXPIRED:/);
    assert.ok((await state(id)).superseded_at, "the superseded mark and the row stay as the record");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM operation_journal WHERE project_id=$1 AND operation_id=$2 AND command_type='session.message.cancel'",
      [projectId, reminderId("expire-operation", projectId, id)])).rows[0].n, 1, "an operation journal entry");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM outbox_event WHERE project_id=$1 AND kind='session.message' AND entity_id=$2 AND version=$3",
      [projectId, id, (await state(id)).version])).rows[0].n, 1, "an outbox event, so pages refresh");
  }
  assert.equal((await state(noSession)).state, "queued");
  assert.equal(posts.length, 4, "each closed message is told to its sender once");
  assert.ok(posts.slice(2).every(p => p.sessionId === leaderSession && p.content.includes("已按“被取代”收掉")));
  assert.ok(posts.slice(2).some(p => p.content.includes(old)));
  await make().tick();
  assert.equal(posts.length, 4, "no second notice");
  assert.equal(await waiting(new Date(start + 2 * hour + 60_000).toISOString()), 1, "the wait count no longer includes the closed ones (the sender-less one still waits)");
  // The sender who confirms a moment earlier wins: the guarded update touches nothing.
  const raced = await message("leader", { supersededAgo: 3 * hour });
  await make().tick(); // reminder
  clock = new Date(start + 5 * hour);
  await pool.query("UPDATE session_message SET superseded_confirmed_at=now(),superseded_confirmed_by='leader',blocked_reason=NULL,version=version+1,updated_at=GREATEST(updated_at,now()) WHERE message_id=$1", [raced]);
  await make().tick();
  assert.equal((await state(raced)).state, "queued");
});

test("a message another part of the platform follows is never closed here, and a mass of due messages is left for a person", async t => {
  await migrate(url);
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  t.after(() => pool.end());
  const projectId = randomUUID(), role = randomUUID();
  const start = Date.now(), hour = 3_600_000;
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Superseded caps fixture',now())", [projectId]);
  const sessions = async (actorId: string) => {
    const id = randomUUID();
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/superseded','project','danger-full-access','never','ready',1,$4,$4,$5,$6,now(),now())`, [projectId, id, role, randomUUID(), randomUUID(), actorId]);
    return id;
  };
  const leaderSession = await sessions("leader"), target = await sessions("worker");
  const insert = async (n: number) => {
    const id = randomUUID();
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at,
      superseded_at,superseded_by_run,blocked_reason)
      VALUES($1,$2,$3,'owned',$4,'leader',$5,'queued',1,$6,$6,$6,$7,'SUPERSEDED: fixture')`, [projectId, id, randomUUID(), target, `第 ${n} 条`, new Date(start - 3 * hour).toISOString(), randomUUID()]);
    return id;
  };
  const ids: string[] = [];
  for (let n = 0; n < 12; n++) ids.push(await insert(n));
  let clock = new Date(start);
  const errors: unknown[] = [];
  const post = async (_p: string, sessionId: string, content: string, messageId: string, operationId: string) => {
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'result-notifier',$5,'queued',1,$6,$6) ON CONFLICT DO NOTHING`, [projectId, messageId, operationId, sessionId, content, clock.toISOString()]);
    return { ok: true as const };
  };
  const pump = new SupersededMessagesPump({ pool, canWrite: () => true, now: () => clock, post, onError: error => errors.push(error) });
  await pump.tick();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM session_message WHERE project_id=$1 AND sender_actor_id='result-notifier'", [projectId])).rows[0].n, MAX_REMINDERS_PER_ROUND, "reminders are limited per round");
  await pump.tick();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM session_message WHERE project_id=$1 AND sender_actor_id='result-notifier'", [projectId])).rows[0].n, 12);
  clock = new Date(start + 3 * hour);
  await pump.tick();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM session_message WHERE project_id=$1 AND state='cancelled' AND sender_actor_id='leader'", [projectId])).rows[0].n, 0,
    "more than MASS_EXPIRY due at once: none is closed automatically");
  assert.equal(errors.length, 1);
  void leaderSession; void ids;
});

test("a superseded message that another part of the platform follows is never reminded about or closed by this pump", async () => {
  const queries: string[] = [];
  const row = { project_id: randomUUID(), message_id: randomUUID(), version: 1, session_id: randomUUID(), sender_actor_id: "leader", superseded_at: new Date(0),
    content: "分配", context_task_id: null, tracked: true };
  const pool = { query: async (sql: string) => { queries.push(sql); return { rows: sql.includes("FROM session_message m WHERE m.state='queued'") ? [row] : [], rowCount: 0 }; } };
  const posts: string[] = [];
  const pump = new SupersededMessagesPump({ pool, canWrite: () => true, now: () => new Date(10 * 3_600_000), post: async (_p, _s, content) => { posts.push(content); return { ok: true }; } });
  await pump.tick();
  assert.deepEqual(posts, []);
  assert.equal(queries.some(sql => /UPDATE session_message|INSERT INTO operation_journal/.test(sql)), false);
  assert.equal(queries.some(sql => sql.includes("FROM runtime_session")), false, "it did not even look for the sender's Session");
});
