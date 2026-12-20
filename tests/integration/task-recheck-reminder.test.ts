// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { WorkflowService, recheckGraceMs } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { postAttentionMessage } from "../../apps/coordinator/src/session-attention/pump.js";
import { TaskAttentionPump } from "../../apps/coordinator/src/task-attention/pump.js";
import { remindDueRechecks } from "../../apps/coordinator/src/task-attention/recheck.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const minute = 60_000, hour = 60 * minute;

/** The coordinator's own round: Tasks and follow-ups through WorkflowService, the real projection, the real message command. Only the clock is ours. */
async function fixture(t: TestContext) {
  const database = process.env.TEST_DATABASE_URL!, schema = `recheck_${randomUUID().replaceAll("-", "")}`;
  await migrate(database, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); const admin = new pg.Client({ connectionString: database }); await admin.connect(); try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } });
  const start = Date.now();
  let clock = start;
  const projectId = randomUUID();
  const principal = (actorId: string): Principal => ({ actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true });
  const lead = principal("leader"), notifier = principal("result-notifier");
  const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date(clock).toISOString() }, ids: { next: randomUUID },
    hasher: { hash: value => createHash("sha256").update(value).digest("hex") } });
  const applied = async (command: Record<string, unknown>) => { const r = await workflow.execute(lead, { ...command, projectId, operationId: randomUUID() } as never); assert.equal(r.status, "applied", JSON.stringify(r)); };
  await applied({ type: "project.create", title: "Rechecks" });
  const role = fixtureRoleId("recheck"); await seedFixtureRole(pool, projectId, role);
  const session = async () => {
    const id = randomUUID();
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp','project','danger-full-access','never','ready',1,$4,$5,$6,'leader',now(),now())`, [projectId, id, role, `thread-${id}`, `native-${id}`, randomUUID()]);
    return id;
  };
  const [leaderSession, checker] = [await session(), await session()];
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'owner','seat',now())",
    [projectId, { members: [{ name: "leader", actorId: "leader", sessionId: leaderSession }, { name: "check", actorId: "dev-check", sessionId: checker }], routes: [] }]);
  const errors: unknown[] = [];
  let senderThere = true;
  const managed = new Map<string, string>(); // requirements identities with a managed Session the team does not list
  const pump = new TaskAttentionPump({ pool, projects: async () => [projectId], canWrite: () => true, now: () => new Date(clock).toISOString(), onError: error => errors.push(error), pollIntervalMs: 24 * hour,
    remind: id => remindDueRechecks({ pool, canWrite: () => true, now: () => new Date(clock).toISOString(), leaderSession: async () => leaderSession, requirementsRecipient: async (_p, sessionId) => managed.has(sessionId) ? { sessionId, actorId: managed.get(sessionId)! } : null,
      post: (p, sessionId, content, messageId, operationId) => postAttentionMessage(workflow, senderThere ? notifier : null, p, sessionId, content, messageId, operationId) }, id) });
  const head = async (taskId: string) => (await pool.query("SELECT version,current_revision_id FROM task WHERE project_id=$1 AND task_id=$2", [projectId, taskId])).rows[0];
  const followUp = async (taskId: string, waitingOn: { kind: string; id: string | null }, inMs: number, expectedVersion = 0) => {
    const { version, current_revision_id } = await head(taskId);
    await applied({ type: "task.attention.followUp.set", taskId, expectedTaskVersion: version, expectedTaskRevisionId: current_revision_id, expectedVersion, waitingOn, decision: "waiting",
      actionTaken: "已请对方给出验收结论", evidenceRef: null, nextCheckAt: new Date(clock + inMs).toISOString(), releaseHandoff: null, reason: "约好再看" });
  };
  const task = async (title: string) => { const taskId = randomUUID(); await applied({ type: "task.create", taskId, title, content: `# ${title}`, acceptance: "Result", owner: role }); return taskId; };
  return { managed, session, task, followUp, checker, leaderSession, pool, applied, head,
    sender: (there: boolean) => { senderThere = there; },
    at: async (ms: number) => { clock = start + ms; await pump.tick(); assert.deepEqual(errors, []); },
    item: async (taskId: string) => (await pool.query("SELECT item_id,severity,version,reason,evidence->'reminder' AS reminder FROM task_attention_item WHERE project_id=$1 AND task_id=$2 AND state='open'", [projectId, taskId])).rows[0],
    leaderNotices: async (taskId: string) => (await pool.query("SELECT 1 FROM leader_result_notice WHERE project_id=$1 AND task_id=$2 AND kind='task_attention'", [projectId, taskId])).rowCount,
    messages: async () => (await pool.query("SELECT session_id,state,content,sender_actor_id FROM session_message WHERE project_id=$1 ORDER BY created_at", [projectId])).rows };
}

test("past the agreed time the waited-on party is told once, the Leader once more after the grace, and a new agreement starts over", async t => {
  const f = await fixture(t);
  const taskId = await f.task("核对验收结论");
  await f.followUp(taskId, { kind: "consumer", id: "dev-check" }, hour);
  await f.at(59 * minute);
  assert.deepEqual([await f.messages(), await f.leaderNotices(taskId)], [[], 0], "nothing before the agreed time");

  await f.at(hour + minute);
  const [told, ...others] = await f.messages();
  assert.equal(others.length, 0);
  assert.deepEqual([told.session_id, told.sender_actor_id, told.state], [f.checker, "result-notifier", "queued"]);
  for (const part of ["复查时间已过", "核对验收结论", taskId, "已请对方给出验收结论"]) assert.ok(told.content.includes(part), part);
  assert.equal((await f.item(taskId)).reminder.state, "posted");
  assert.equal(await f.leaderNotices(taskId), 1);

  for (const ms of [hour + 2 * minute, 2 * hour, hour + recheckGraceMs - minute]) await f.at(ms);
  assert.deepEqual([(await f.messages()).length, await f.leaderNotices(taskId)], [1, 1], "quiet inside the grace");

  await f.at(hour + recheckGraceMs + minute);
  const raised = await f.item(taskId);
  assert.deepEqual([raised.severity, raised.reason, raised.reminder.state], ["urgent", "NEXT_CHECKPOINT_MISSED", "posted"]);
  assert.equal(await f.leaderNotices(taskId), 2);
  await f.at(48 * hour);
  assert.deepEqual([(await f.messages()).length, await f.leaderNotices(taskId)], [1, 2], "two days later: still one and two");

  // The Leader agrees on a new time: the item closes, the reminder nobody started is withdrawn, and the next passing time reminds again.
  await f.followUp(taskId, { kind: "consumer", id: "dev-check" }, hour, 1);
  await f.at(48 * hour + minute);
  assert.equal(await f.item(taskId), undefined);
  assert.equal((await f.messages())[0].state, "cancelled");
  await f.at(50 * hour);
  assert.deepEqual((await f.messages()).map(m => m.state), ["cancelled", "queued"]);
});

test("who cannot or need not be told by message is named with the reason, and the Leader still hears after the grace", async t => {
  const f = await fixture(t);
  const other = await f.task("另一个任务");
  const cases = [["consumer", "requirements", "NO_MANAGED_SESSION"], ["leader", "leader", "LEADER_NOTICE"], ["session", f.leaderSession, "LEADER_NOTICE"],
    ["user", "owner", "USER_OUTSIDE"], ["task", other, "TASK_WAIT"], ["session", randomUUID(), "SESSION_NOT_READY"]] as const;
  const tasks = [];
  for (const [kind, id, reason] of cases) { const taskId = await f.task(`等 ${kind}`); await f.followUp(taskId, { kind, id }, hour); tasks.push({ taskId, reason }); }
  await f.at(hour + minute); await f.at(hour + 2 * minute);
  assert.deepEqual(await f.messages(), []);
  for (const { taskId, reason } of tasks) { const { reminder } = await f.item(taskId); assert.deepEqual([reminder.state, reminder.reason.split(":")[0]], ["skipped", reason]); }
  await f.at(hour + recheckGraceMs + minute);
  for (const { taskId } of tasks) assert.equal(await f.leaderNotices(taskId), 2);
});

test("a round without a sender is tried again, and a lost record does not send a second message", async t => {
  const f = await fixture(t);
  const taskId = await f.task("发件身份暂缺");
  await f.followUp(taskId, { kind: "session", id: f.checker }, hour);
  f.sender(false); await f.at(hour + minute);
  assert.deepEqual([await f.messages(), (await f.item(taskId)).reminder], [[], null]);
  f.sender(true); await f.at(hour + 2 * minute);
  assert.equal((await f.messages()).length, 1);
  await f.pool.query("UPDATE task_attention_item SET evidence=evidence-'reminder' WHERE task_id=$1", [taskId]);
  await f.at(hour + 3 * minute);
  assert.equal((await f.messages()).length, 1);
  assert.equal((await f.item(taskId)).reminder.state, "posted");
});

test("a requirements identity with a managed Session outside the team is told there", async t => {
  const f = await fixture(t), theirs = await f.session();
  f.managed.set(theirs, "requirements");
  await f.followUp(await f.task("等需求席"), { kind: "consumer", id: "requirements" }, hour);
  await f.at(hour + minute);
  assert.deepEqual((await f.messages()).map(m => m.session_id), [theirs]);
});
