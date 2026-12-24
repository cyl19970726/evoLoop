// One notice to several groups (docs/architecture/group-assistant-harness.md §5.8) through the real `session.message.post`: each group's
// assistant Session receives the notice exactly once, as its author; a Session that is not ready gets it once it is, and holds back nobody.
// PostgreSQL, core and the real pump.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgGroupNotices } from "@evoloop/adapter-postgres/group-notice";
import { GroupNoticePump } from "../../apps/coordinator/src/group-notices/pump.ts";
import { postAttentionMessage } from "../../apps/coordinator/src/session-attention/pump.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_notice_post_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });
const projectId = randomUUID(), sessions = [randomUUID(), randomUUID()], groups = [randomUUID(), randomUUID()];
const leader: Principal = { actorId: "leader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };

async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica"); await c.query(sql, values); await c.query("COMMIT"); }
  catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId, operationId: randomUUID(), title: "Notices" });
  for (const [i, sessionId] of sessions.entries()) {
    await asReplica(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`, [projectId, sessionId, randomUUID(), `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
    const result = await workflow.execute(leader, { type: "message.group.register", projectId, operationId: randomUUID(), groupId: groups[i], provider: "wechat", connectionId: "wx",
      conversationId: `group-${i}@chatroom`, label: `${i + 1} 号群`, audience: "agency", ownerActorId: "leader", sessionId, wake: "doorbell" } as never);
    assert.equal(result.status, "applied", JSON.stringify(result));
  }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  // IF EXISTS: when the migration failed the schema may not be there, and the cleanup must not hide that failure.
  try { await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await c.end(); }
});

const received = async (sessionId: string) => (await pool.query(`SELECT content FROM session_message WHERE project_id=$1 AND session_id=$2 AND sender_actor_id='leader'`, [projectId, sessionId]))
  .rows.map(r => r.content as string);
const setReady = (sessionId: string, ready: boolean) => asReplica(`UPDATE runtime_session SET state=$3 WHERE project_id=$1 AND session_id=$2`, [projectId, sessionId, ready ? "ready" : "unknown"]);

test("each group's assistant receives the notice exactly once, as its author; a Session not ready gets it once it is", async () => {
  const notices = new PgGroupNotices(pool, projectId);
  const operationId = randomUUID(), noticeId = randomUUID();
  await notices.create({ noticeId, operationId, authorActorId: "leader", text: "明天 10 点停机维护半小时，期间不能出卡", groupIds: groups, at: new Date().toISOString() });
  await notices.create({ noticeId, operationId, authorActorId: "leader", text: "明天 10 点停机维护半小时，期间不能出卡", groupIds: groups, at: new Date().toISOString() });
  await setReady(sessions[1]!, false);
  const pump = new GroupNoticePump({ canWrite: () => true, projects: () => PgGroupNotices.projectsWaiting(pool), store: project => new PgGroupNotices(pool, project),
    principal: async (_p, actor) => actor === "leader" ? leader : null, now: () => new Date().toISOString(), onError: error => { throw error; },
    post: (sender, project, sessionId, content, messageId, operation) => postAttentionMessage(workflow, sender, project, sessionId, content, messageId, operation) });
  await pump.tick();
  assert.equal((await received(sessions[0]!)).length, 1, "the ready group's assistant has it");
  assert.equal((await received(sessions[1]!)).length, 0, "the other is not ready: nothing posted, nothing refused on record");
  assert.match((await received(sessions[0]!))[0]!, /^leader 发给几个群的通知：\n\n明天 10 点停机维护半小时，期间不能出卡\n\n/);
  await setReady(sessions[1]!, true);
  await pump.tick(); await pump.tick();
  assert.deepEqual([(await received(sessions[0]!)).length, (await received(sessions[1]!)).length], [1, 1], "each exactly once");
  const notice = (await notices.notice(noticeId))!;
  assert.deepEqual(notice.deliveries.map(d => [d.sessionId, !!d.deliveredAt, d.refusal]).sort(), sessions.map(s => [s, true, null]).sort());
});

test("the assistant relays it through the send gate naming the notice: the gate's record is kept with that group's copy; a notice the group did not get is refused", async () => {
  const Fastify = (await import("fastify")).default;
  const { ZodError } = await import("zod");
  const { DomainError } = await import("@evoloop/contracts/ports");
  const { registerGroupHarnessRoutes } = await import("../../apps/coordinator/src/group-harness/routes.ts");
  const notices = new PgGroupNotices(pool, projectId);
  const noticeId = randomUUID();
  await notices.create({ noticeId, operationId: randomUUID(), authorActorId: "leader", text: "周五下午系统升级", groupIds: [groups[0]!], at: new Date().toISOString() });
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = leader; });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409).send({ code: error.code });
    if (error instanceof ZodError) return reply.code(400).send({ code: "INVALID_INPUT" });
    return reply.code(500).send({ code: "INTERNAL", message: String(error) });
  });
  registerGroupHarnessRoutes(app, workflow, pool);
  const outbound = (groupId: string, notice: string) => app.inject({ method: "POST", url: `/api/projects/${projectId}/group-harness/outbound`,
    payload: { outboundId: randomUUID(), groupId, text: "各位：周五下午 2 点到 3 点系统升级，期间暂停出卡。", noticeId: notice } });
  const relayed = await outbound(groups[0]!, noticeId);
  assert.equal(relayed.statusCode, 200, relayed.body);
  assert.equal((await notices.notice(noticeId))!.deliveries[0]!.relayed.length, 1, "the gate's record is kept with the group's copy");
  assert.equal((await outbound(groups[1]!, noticeId)).statusCode, 404, "this notice was not written to that group");
  await app.close();
});

test("an author whose identity lists only some Sessions cannot reach a group assistant's Session outside that list", async () => {
  const notices = new PgGroupNotices(pool, projectId);
  const noticeId = randomUUID();
  await notices.create({ noticeId, operationId: randomUUID(), authorActorId: "limited-lead", text: "只给一号群的话", groupIds: groups, at: new Date().toISOString() });
  // The identity file as main.ts reads it: the author may act for group 1's Session only.
  const { principalOf } = await import("../../apps/coordinator/src/identity-principal.ts");
  const identities = [{ token: "x".repeat(32), actorId: "limited-lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true, sessionIds: [sessions[0]] }];
  const pump = new GroupNoticePump({ canWrite: () => true, projects: () => PgGroupNotices.projectsWaiting(pool), store: project => new PgGroupNotices(pool, project),
    principal: async (project, actor) => principalOf(identities as never, project, actor), now: () => new Date().toISOString(), onError: error => { throw error; },
    post: (sender, project, sessionId, content, messageId, operation) => postAttentionMessage(workflow, sender, project, sessionId, content, messageId, operation) });
  await pump.tick();
  const deliveries = (await notices.notice(noticeId))!.deliveries;
  const first = deliveries.find(d => d.groupId === groups[0])!, second = deliveries.find(d => d.groupId === groups[1])!;
  assert.equal(!!first.deliveredAt, true, "its own Session gets it");
  assert.deepEqual([second.deliveredAt, /FORBIDDEN|NOT_/.test(second.refusal ?? "")], [null, true], `refused outside the list: ${second.refusal}`);
  const leaked = (await pool.query(`SELECT count(*)::int AS n FROM session_message WHERE project_id=$1 AND session_id=$2 AND content LIKE '%只给一号群的话%'`, [projectId, sessions[1]])).rows[0].n;
  assert.equal(leaked, 0, "nothing reached the Session outside the list");
});
