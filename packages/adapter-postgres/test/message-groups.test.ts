// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { readMessageGroupRoster } from "../src/message-groups.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_groups_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });
const p = randomUUID();
const owner: Principal = { actorId: "the-owner", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true, identityKind: "human" };
const leader: Principal = { actorId: "leader", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const doorbell: Principal = { actorId: "wechat-doorbell", projectIds: [p], permissions: ["task"] };
const assistant: Principal = { actorId: "group-assistant", projectIds: [p], permissions: ["task", "document", "session"] };
const sessions = [randomUUID(), randomUUID(), randomUUID()];

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Groups" });
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
    for (const sessionId of sessions) await c.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`, [p, sessionId, randomUUID(), `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

const send = (who: Principal, command: Record<string, unknown>) => workflow.execute(who, { projectId: p, operationId: randomUUID(), ...command } as never);
const code = (result: unknown) => (result as { code?: string }).code;
const register = (groupId: string, conversationId: string, sessionId: string, more: Record<string, unknown> = {}) => send(leader, {
  type: "message.group.register", groupId, provider: "wechat", connectionId: "wx-cli-macmini", conversationId, label: "1 号群", audience: "agency",
  ownerActorId: owner.actorId, sessionId, wake: "doorbell", reporterActorId: doorbell.actorId, replyLimitMinutes: 10, connectionLabel: "wx-cli · Mac mini", ...more });
const health = { day: "2026-12-13", customerMessages: 6, replied: 5, unanswered: 1, unansweredSince: "2026-12-13T06:02:00.000Z", slowestReplyMinutes: 7,
  lastCustomerAt: "2026-12-13T06:02:00.000Z", lastReplyAt: "2026-12-13T05:48:00.000Z", problem: null };

test("a group is registered once per conversation and per session, and only a decision-capable identity registers it", async () => {
  const groupId = randomUUID();
  const created = await register(groupId, "group-1@chatroom", sessions[0]!);
  assert.equal(created.status, "applied", JSON.stringify(created));
  assert.equal(code(await register(randomUUID(), "group-1@chatroom", sessions[1]!)), "GROUP_ALREADY_REGISTERED", "the same conversation twice");
  assert.equal(code(await register(randomUUID(), "other@chatroom", sessions[0]!)), "SESSION_SERVES_ANOTHER_GROUP", "two conversations never share one session");
  assert.equal(code(await register(randomUUID(), "x@chatroom", randomUUID())), "NOT_FOUND", "the session must exist");
  await assert.rejects(workflow.execute(assistant, { type: "message.group.register", projectId: p, operationId: randomUUID(), groupId: randomUUID(), provider: "wechat",
    connectionId: "wx", conversationId: "y@chatroom", label: "Y", audience: "customer", ownerActorId: owner.actorId, sessionId: sessions[2]!, wake: "doorbell" } as never),
    (error: { code?: string }) => error.code === "FORBIDDEN", "an agent without decision authority does not connect a group");
  const roster = await readMessageGroupRoster(pool, p);
  assert.equal(roster.items.length, 1);
  const [row] = roster.items;
  assert.deepEqual({ label: row!.label, audience: row!.audience, state: row!.state, wake: row!.wake, owner: row!.ownerActorId, version: row!.version, health: row!.health },
    { label: "1 号群", audience: "agency", state: "trial", wake: "doorbell", owner: "the-owner", version: 1, health: null });
});

test("health comes only from the group's reporter (or a person), and a report never moves the version a person's change waits on", async () => {
  const groupId = randomUUID();
  assert.equal((await register(groupId, "customer-04@chatroom", sessions[1]!, { audience: "customer", label: "客户群 04", state: "active" })).status, "applied");
  assert.equal(code(await send(assistant, { type: "message.group.health.report", groupId, health })), "NOT_THE_REPORTER");
  const reported = await send(doorbell, { type: "message.group.health.report", groupId, health });
  assert.equal(reported.status, "applied", JSON.stringify(reported));
  const row = (await readMessageGroupRoster(pool, p)).items.find(item => item.id === groupId)!;
  assert.deepEqual(row.health, health); assert.equal(row.healthReportedBy, "wechat-doorbell"); assert.ok(row.healthReportedAt); assert.equal(row.version, 1);
  // The owner takes the group over at the version they saw; the health report in between did not make it stale.
  const taken = await send(owner, { type: "message.group.update", groupId, expectedVersion: 1, state: "human", note: "我来回：接管这个群" });
  assert.equal(taken.status, "applied", JSON.stringify(taken));
  const after = (await readMessageGroupRoster(pool, p)).items.find(item => item.id === groupId)!;
  assert.deepEqual({ state: after.state, note: after.stateNote, by: after.changedBy, version: after.version }, { state: "human", note: "我来回：接管这个群", by: "the-owner", version: 2 });
  assert.equal(code(await send(owner, { type: "message.group.update", groupId, expectedVersion: 1, state: "active", note: "交还" })), "VERSION_CONFLICT");
  assert.equal(code(await send(owner, { type: "message.group.update", groupId, expectedVersion: 2, state: "human", note: "again" })), "NO_CHANGE");
  await assert.rejects(send(assistant, { type: "message.group.update", groupId, expectedVersion: 2, state: "active", note: "交还" }),
    (error: { code?: string }) => error.code === "FORBIDDEN", "only a decision-capable identity hands a group back");
  // Retired groups leave the roster, and their conversation can be registered again.
  assert.equal((await send(owner, { type: "message.group.update", groupId, expectedVersion: 2, state: "retired", note: "不再服务这个群" })).status, "applied");
  assert.equal((await readMessageGroupRoster(pool, p)).items.some(item => item.id === groupId), false);
  assert.equal(code(await send(doorbell, { type: "message.group.health.report", groupId, health })), "GROUP_RETIRED");
  assert.equal((await register(randomUUID(), "customer-04@chatroom", sessions[1]!, { audience: "customer", label: "客户群 04" })).status, "applied");
});

test("the roster gives where a held group was taken from, and nothing once it is handed back", async () => {
  const groupId = randomUUID();
  assert.equal((await register(groupId, "held@chatroom", sessions[2]!, { label: "被接管的群" })).status, "applied");
  const heldFrom = async () => (await readMessageGroupRoster(pool, p)).items.find(item => item.id === groupId)!.heldFrom;
  const set = async (version: number, state: string) => assert.equal((await send(owner, { type: "message.group.update", groupId, expectedVersion: version, state, note: state })).status, "applied");
  assert.equal(await heldFrom(), null);
  await set(1, "human");
  assert.equal(await heldFrom(), "trial");
  await set(2, "paused");
  assert.equal(await heldFrom(), "trial");
  await set(3, "trial");
  assert.equal(await heldFrom(), null);
});
