// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate } from "../../packages/adapter-postgres/src/index.ts";
import { readWorkBoardWaitingMessages } from "../../packages/adapter-postgres/src/work-board.ts";
import { reminderId, SupersededMessagesPump } from "../../apps/coordinator/src/superseded-messages/pump.js";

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
  const noSession = await message("result-notifier", { supersededAgo: 3 * hour });
  const plain = await message("leader");
  const confirmed = await message("leader", { supersededAgo: 3 * hour, confirmed: true });
  const state = async (id: string) => (await pool.query("SELECT state,blocked_reason,superseded_at,version FROM session_message WHERE message_id=$1", [id])).rows[0];
  const posts: Array<{ sessionId: string; content: string; messageId: string; operationId: string }> = [];
  let clock = new Date(start);
  const make = () => new SupersededMessagesPump({ pool, canWrite: () => true, now: () => clock,
    post: async (_project, sessionId, content, messageId, operationId) => { posts.push({ sessionId, content, messageId, operationId }); return { ok: true }; } });
  const pump = make();
  await pump.tick();
  assert.equal(posts.length, 1, "only the sender with a Session of its own is told");
  assert.equal(posts[0]!.sessionId, leaderSession);
  assert.ok(posts[0]!.content.includes(reminded) && posts[0]!.content.includes("session.message.confirmSuperseded") && posts[0]!.content.includes("session.message.cancel"));
  assert.equal(posts[0]!.messageId, reminderId("message", projectId, reminded));
  assert.equal((await state(reminded)).state, "queued", "ten minutes in: still waiting for its sender");
  const closed = await state(noSession);
  assert.equal(closed.state, "cancelled"); assert.match(closed.blocked_reason, /^SUPERSEDED_EXPIRED:/);
  assert.ok(closed.superseded_at, "the superseded mark and the row stay as the record");
  assert.equal((await state(plain)).state, "queued"); assert.equal((await state(plain)).blocked_reason, null);
  assert.equal((await state(confirmed)).state, "queued", "a confirmed message is the sender's decision and is not touched");
  await pump.tick();
  assert.equal(posts.length, 1, "told once in this process");
  await make().tick();
  assert.equal(posts.length, 2, "a restart tries again, with the same fixed ids, so the Session is still told once");
  assert.deepEqual([posts[1]!.messageId, posts[1]!.operationId], [posts[0]!.messageId, posts[0]!.operationId]);
  const waiting = async (at: string) => (await readWorkBoardWaitingMessages(pool, projectId, at)).awaitingSenderDispositionAtEnd;
  assert.equal(await waiting(new Date(start + 60_000).toISOString()), 1, "the wait count no longer includes the closed one");
  clock = new Date(start + 2 * hour);
  await pump.tick();
  assert.equal((await state(reminded)).state, "cancelled", "two hours after the stop, unanswered");
  assert.match((await state(reminded)).blocked_reason, /^SUPERSEDED_EXPIRED:/);
  assert.equal(posts.length, 2, "no further notice");
  assert.equal(await waiting(new Date(start + 2 * hour + 60_000).toISOString()), 0);
  // The sender who confirms a moment earlier wins: the guarded update touches nothing.
  const raced = await message("leader", { supersededAgo: 3 * hour });
  await pool.query("UPDATE session_message SET superseded_confirmed_at=now(),superseded_confirmed_by='leader',blocked_reason=NULL,version=version+1,updated_at=GREATEST(updated_at,now()) WHERE message_id=$1", [raced]);
  await make().tick();
  assert.equal((await state(raced)).state, "queued");
});
