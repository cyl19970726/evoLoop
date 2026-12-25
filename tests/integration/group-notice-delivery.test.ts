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
const projectId = randomUUID(), sessions = [randomUUID(), randomUUID()], groups = [randomUUID(), randomUUID()], spare = randomUUID();
const leader: Principal = { actorId: "leader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };

async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica"); await c.query(sql, values); await c.query("COMMIT"); }
  catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId, operationId: randomUUID(), title: "Notices" });
  for (const sessionId of [...sessions, spare])
    await asReplica(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`, [projectId, sessionId, randomUUID(), `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
  for (const [i, sessionId] of sessions.entries()) {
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

test("a group moves to another Session before its copy was handled: noted and told, never posted again on its own; the Leader's retry cancels the waiting copy and the new Session gets exactly one; a copy in hand is not posted again", async () => {
  const { cancelAsAuthor, retryNoticeCopy } = await import("../../apps/coordinator/src/group-notices/retry.ts");
  const notices = new PgGroupNotices(pool, projectId);
  const noticeId = randomUUID(), told: string[] = [];
  await notices.create({ noticeId, operationId: randomUUID(), authorActorId: "leader", text: "换会话之后的通知", groupIds: groups, at: new Date().toISOString() });
  const pump = new GroupNoticePump({ canWrite: () => true, projects: () => PgGroupNotices.projectsWaiting(pool), store: project => new PgGroupNotices(pool, project),
    principal: async (_p, actor) => actor === "leader" ? leader : null, now: () => new Date().toISOString(), onError: error => { throw error; },
    post: (sender, project, sessionId, content, messageId, operation) => postAttentionMessage(workflow, sender, project, sessionId, content, messageId, operation),
    // Earlier tests leave copies of their own notices behind: only this notice's tellings are counted.
    tellLeader: async (_p, content) => { if (content.includes("换会话之后的通知")) told.push(content); return { ok: true }; } });
  await pump.tick();
  const copies = async (sessionId: string) => (await pool.query(`SELECT message_id, state FROM session_message WHERE project_id=$1 AND session_id=$2 AND content LIKE '%换会话之后的通知%'`,
    [projectId, sessionId])).rows as Array<{ message_id: string; state: string }>;
  const [first] = await copies(sessions[0]!);
  assert.equal(first?.state, "queued");
  // Both groups move to other Sessions; group 2's copy is in hand on its old Session.
  const moveGroup = (groupId: string, sessionId: string) => asReplica(`UPDATE message_group SET session_id=$3 WHERE project_id=$1 AND group_id=$2`, [projectId, groupId, sessionId]);
  await moveGroup(groups[0]!, spare);
  await moveGroup(groups[1]!, sessions[0]!);
  await asReplica(`UPDATE session_message SET state='processing' WHERE project_id=$1 AND session_id=$2 AND content LIKE '%换会话之后的通知%'`, [projectId, sessions[1]]);
  try {
    await pump.tick(); await pump.tick();
    assert.equal((await copies(spare)).length, 0, "nothing posted again on its own");
    assert.equal(told.length, 2, "the Leader is told about each, once");
    assert.match(told[0]!, /送到的是旧会话，旧会话还没处理。系统不会自己重发/);
    const author = async (_p: string, actor: string) => actor === "leader" ? leader : null;
    const retry = (groupId: string, again = false) => retryNoticeCopy({ store: notices, now: () => new Date().toISOString(), author,
      cancel: cancelAsAuthor(workflow, author) }, projectId, noticeId, groupId, again);
    await assert.rejects(retry(groups[1]!), (error: { code?: string }) => error.code === "NOTICE_COPY_IN_PROGRESS", "the old Session still has it in hand");
    await retry(groups[0]!);
    assert.deepEqual((await copies(sessions[0]!)).filter(c => c.message_id === first!.message_id).map(c => c.state), ["cancelled"], "the waiting copy is withdrawn");
    await pump.tick(); await pump.tick();
    const fresh = await copies(spare);
    assert.equal(fresh.length, 1, "the new Session gets exactly one");
    assert.notEqual(fresh[0]!.message_id, first!.message_id, "under a new message id");
    const delivery = (await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[0])!;
    assert.deepEqual([delivery.sessionId, delivery.earlier.map(e => [e.sessionId, e.state])], [spare, [[sessions[0], "cancelled"]]]);
    assert.equal(told.length, 2, "nothing more to tell");
  } finally {
    await moveGroup(groups[1]!, sessions[1]!); await moveGroup(groups[0]!, sessions[0]!);
  }
});

test("a send recorded late relays its notice through the real route and store: kept against the group the notice was written to, not against another; one with no result is possibly in the group", async () => {
  const Fastify = (await import("fastify")).default;
  const { ZodError } = await import("zod");
  const { DomainError } = await import("@evoloop/contracts/ports");
  const { registerGroupHarnessRoutes } = await import("../../apps/coordinator/src/group-harness/routes.ts");
  const notices = new PgGroupNotices(pool, projectId);
  const noticeId = randomUUID();
  await notices.create({ noticeId, operationId: randomUUID(), authorActorId: "leader", text: "周六停机维护", groupIds: [groups[0]!], at: new Date().toISOString() });
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = leader; });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409).send({ code: error.code });
    if (error instanceof ZodError) return reply.code(400).send({ code: "INVALID_INPUT" });
    return reply.code(500).send({ code: "INTERNAL", message: String(error) });
  });
  registerGroupHarnessRoutes(app, workflow, pool);
  const late = (groupId: string, sent: boolean | null) => app.inject({ method: "POST", url: `/api/projects/${projectId}/group-harness/outbound/${randomUUID()}/late`,
    payload: { groupId, text: "各位：周六上午停机维护两小时。", sent, detail: sent === null ? "120 秒没有结束" : "ok", sentAt: new Date().toISOString(), noticeId } });
  // To another group the notice was not written to: the send is recorded, the notice gets nothing.
  const elsewhere = await late(groups[1]!, true);
  assert.equal(elsewhere.statusCode, 200, elsewhere.body);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM group_notice_relay WHERE project_id=$1 AND notice_id=$2`, [projectId, noticeId])).rows[0].n, 0);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM group_outbound WHERE project_id=$1 AND group_id=$2 AND text LIKE '%周六上午停机%'`, [projectId, groups[1]])).rows[0].n, 1,
    "the send itself is still recorded");
  // Its end never seen: let through with no result, so the notice may be in the group, and a retry wants --again.
  const unseen = await late(groups[0]!, null);
  assert.equal(unseen.statusCode, 200, unseen.body);
  let copy = (await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[0])!;
  assert.deepEqual([copy.relayed.map(r => r.sendState), copy.inGroup, copy.mayBeInGroup], [["pending"], false, true]);
  assert.equal((await late(groups[0]!, true)).statusCode, 200);
  copy = (await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[0])!;
  assert.deepEqual([copy.relayed.length, copy.inGroup], [2, true]);
  await app.close();
});
