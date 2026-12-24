// A group-origin notice through the real `session.message.post` (docs/architecture/group-assistant-harness.md §5.7): when the group assistant's
// Session refused the post because it was not ready, core keeps that refusal under its operation id; the notice is posted again under a new
// operation once the Session is ready, and the Session receives it exactly once. PostgreSQL, core and the real pump.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgTaskOrigins } from "@evoloop/adapter-postgres/task-origin";
import { groupHarnessConfigurationSchema } from "../../apps/coordinator/src/group-harness/configuration.ts";
import { GroupHarnessPump } from "../../apps/coordinator/src/group-harness/pump.ts";
import { postAttentionMessage } from "../../apps/coordinator/src/session-attention/pump.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_origin_post_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });
const projectId = randomUUID(), sessionId = randomUUID(), groupId = randomUUID(), taskId = randomUUID();
const leader: Principal = { actorId: "leader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };

async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica"); await c.query(sql, values); await c.query("COMMIT"); }
  catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId, operationId: randomUUID(), title: "Harness" });
  await asReplica(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`, [projectId, sessionId, randomUUID(), `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
  const result = await workflow.execute(leader, { type: "message.group.register", projectId, operationId: randomUUID(), groupId, provider: "wechat", connectionId: "wx",
    conversationId: "group-0@chatroom", label: "群 0", audience: "agency", ownerActorId: "leader", sessionId, wake: "doorbell" } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
  // The task, as the business commands leave it: in progress, then done (fixture rows; the notice path is what is under test).
  const revisionId = randomUUID();
  await asReplica(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,content_document_id,content_revision_id) VALUES($1,$2,1,$3,'给代理开新卡','a','dev','in_progress',$4,$5)`,
    [projectId, taskId, revisionId, randomUUID(), randomUUID()]);
  await asReplica(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,actor_id,reason,created_at,content_document_id,content_revision_id,basis_set_id)
    VALUES($1,$2,$3,1,'给代理开新卡','a','dev','in_progress','lead','r',now(),$4,$5,$6)`, [projectId, taskId, revisionId, randomUUID(), randomUUID(), randomUUID()]);
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  // IF EXISTS: when the migration failed the schema may not be there, and the cleanup must not hide that failure.
  try { await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await c.end(); }
});

const setReady = (ready: boolean) => asReplica(`UPDATE runtime_session SET state=$3 WHERE project_id=$1 AND session_id=$2`, [projectId, sessionId, ready ? "ready" : "unknown"]);
const received = async () => (await pool.query(`SELECT content FROM session_message WHERE project_id=$1 AND session_id=$2 AND sender_actor_id='leader'`, [projectId, sessionId])).rows.map(r => r.content as string);

test("a Session that refused a notice as not ready receives it once it is ready, exactly once", async () => {
  const origins = new PgTaskOrigins(pool, projectId);
  const entry = groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "leader", defect: { owner: "dev" }, quietStart: false,
    groups: [{ groupId, owners: [{ senderId: "wxid_owner", label: "负责人" }] }] }])[0]!;
  await origins.recordOrigin({ taskId, sessionId, groupId, source: "caller", actorId: "assistant", at: new Date(Date.now() - 60_000).toISOString() });
  let race = true;
  const pump = new GroupHarnessPump({
    canWrite: () => true, entries: async () => [entry], now: () => new Date().toISOString(), onError: error => { throw error; },
    store: () => ({ unobservedTurns: async () => [], recordObservation: async () => true, cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [], principal: async () => leader, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    origins: project => new PgTaskOrigins(pool, project),
    // The first post races a Session going down: it is ready when the notice is picked, not any more when core takes the post.
    post: async (_entry, target, content, messageId, operationId) => {
      if (race) { race = false; await setReady(false); }
      return postAttentionMessage(workflow, leader, projectId, target, content, messageId, operationId);
    },
  });
  await pump.notifyOrigins(entry);   // the acting moment is set now: the task's change comes after it
  const revisionId = randomUUID();
  await asReplica(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,actor_id,reason,created_at,content_document_id,content_revision_id,basis_set_id)
    VALUES($1,$2,$3,2,'给代理开新卡','a','dev','done','lead','r',now(),$4,$5,$6)`, [projectId, taskId, revisionId, randomUUID(), randomUUID(), randomUUID()]);
  await asReplica(`UPDATE task SET state='done', current_revision_id=$3, version=2 WHERE project_id=$1 AND task_id=$2`, [projectId, taskId, revisionId]);

  await pump.notifyOrigins(entry);
  assert.deepEqual(await received(), [], "refused: the Session was not ready");
  const refused = (await pool.query(`SELECT count(*)::int AS n FROM operation_journal WHERE project_id=$1 AND command_type='session.message.post' AND result->>'code'='SESSION_NOT_READY'`,
    [projectId])).rows[0].n;
  assert.equal(refused, 1, "core kept the refusal under its operation id: the same operation would only replay it");
  await pump.notifyOrigins(entry);
  assert.deepEqual(await received(), [], "still not ready: nothing posted");
  await setReady(true);
  await pump.notifyOrigins(entry);
  const messages = await received();
  assert.equal(messages.length, 1, "received once it is ready");
  assert.match(messages[0]!, /你们群提的任务「给代理开新卡」办完了/);
  await pump.notifyOrigins(entry);
  await pump.notifyOrigins(entry);
  assert.equal((await received()).length, 1, "and only once");
});
