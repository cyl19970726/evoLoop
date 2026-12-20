// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { WorkflowService, RuntimeWorkflowService } from "../../packages/core/src/index.ts";
import { migrate, PostgresUnitOfWork } from "../../packages/adapter-postgres/src/index.ts";
import { PgTaskTimingStore } from "../../packages/adapter-postgres/src/task-timing.ts";
import { taskTimingScopeId } from "@evoloop/contracts/task-timing";
import { seedFixtureRole } from "./role-fixture.test.ts";

import { PgSchedulingStore } from "@evoloop/adapter-postgres/scheduling";
import { SchedulingPump } from "../../apps/coordinator/src/scheduling/pump.js";
import { dispatchDueDailyTasks, MAX_MERGED_PER_DISPATCH, mergeStaleDailyTasks } from "../../apps/coordinator/src/scheduling/daily-tasks.js";
import { SessionLinePump } from "../../apps/coordinator/src/session-line/pump.js";
import { readLeaderWorkTask } from "../../packages/adapter-postgres/src/work-index.ts";
import type { Principal } from "@evoloop/contracts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/\/evoloop_[a-z0-9_]*test(?:\?|$)/.test(url))
  throw new Error("Task timing workflow needs a dedicated evoloop_*test database");

test("ordinary Task create and start respect the slot independently of yesterday’s closure", async t => {
  await migrate(url);
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  t.after(() => pool.end());
  const projectId = randomUUID(), owner = randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Timing workflow fixture',now())", [projectId]);
  await seedFixtureRole(pool, projectId, owner);
  const principal = { actorId: "timing-reviewer", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  let now = "2026-11-06T00:00:00.000Z";
  const once = randomUUID(), daily = randomUUID();
  const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => now },
    ids: { next: randomUUID }, hasher: { hash: value => createHash("sha256").update(value).digest("hex") },
    taskTimingAuthority: async (_project, _actor, _role, scope) => scope === taskTimingScopeId(daily) });
  const act = (command: Parameters<typeof workflow.execute>[1]) => workflow.execute({ ...principal, permissions: [...principal.permissions] }, command);
  const noGrant = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => now },
    ids: { next: randomUUID }, hasher: { hash: value => createHash("sha256").update(value).digest("hex") } });
  const denied = await noGrant.execute({ ...principal, permissions: [...principal.permissions] }, {
    type: "task.create", projectId, operationId: randomUUID(), taskId: randomUUID(), title: "Unauthorized daily",
    content: "Do work", acceptance: "Record result", owner,
    timing: { executeAtUtc: "2026-11-07T00:00:00.000Z", timezone: "Asia/Taipei", repeat: "daily" },
  });
  assert.equal(denied.status, "rejected"); assert.equal(denied.code, "TIMING_AUTHORITY_REQUIRED");
  const create = (taskId: string, repeat: "none" | "daily") => act({ type: "task.create", projectId,
    operationId: randomUUID(), taskId, title: "Review architecture", content: "Review current architecture",
    acceptance: "Record findings", owner, consumer: "independent-reviewer",
    timing: { executeAtUtc: "2026-11-07T00:00:00.000Z", timezone: "Asia/Taipei", repeat } });
  assert.equal((await create(once, "none")).status, "applied");
  assert.equal((await create(daily, "daily")).status, "applied");
  const wrongScope = await act({ type: "task.timing.set", projectId, operationId: randomUUID(), taskId: once,
    expectedTaskVersion: 1, expectedTimingVersion: 1, executeAtUtc: "2026-11-07T00:00:00.000Z",
    timezone: "Asia/Taipei", repeat: "daily", scope: "this_and_future", reason: "Try another grant" });
  assert.equal(wrongScope.status, "rejected"); assert.equal(wrongScope.code, "TIMING_AUTHORITY_REQUIRED");
  const staleFuture = await act({ type: "task.update", projectId, operationId: randomUUID(), taskId: daily,
    expectedVersion: 1, title: "Changed", content: "Changed prompt", acceptance: "Record findings",
    owner, repeatScope: "this_and_future", expectedTimingVersion: 99, reason: "Stale future edit" });
  assert.equal(staleFuture.status, "rejected"); assert.equal(staleFuture.code, "VERSION_CONFLICT");
  assert.equal((await workflow.getTask({ ...principal, permissions: [...principal.permissions] }, projectId, daily)).task.version, 1);
  const start = (taskId: string, expectedVersion: number) => act({ type: "task.start", projectId, operationId: randomUUID(), taskId, expectedVersion, reason: "Time reached" });
  const early = await start(once, 1);
  assert.equal(early.status, "rejected"); assert.equal(early.code, "TASK_NOT_DUE");
  now = "2026-11-07T00:00:00.000Z";
  assert.equal((await start(once, 1)).status, "applied");
  assert.equal((await start(daily, 1)).status, "applied");
  const tick = new PgTaskTimingStore(pool);
  await tick.tick(projectId, now, principal.actorId, owner, taskTimingScopeId(daily));
  now = "2026-11-08T00:00:00.000Z";
  const copies = await tick.tick(projectId, now, principal.actorId, owner, taskTimingScopeId(daily));
  assert.equal(copies.filter(item => item.created).length, 1);
  const b = copies.find(item => item.created)!.taskId;
  assert.equal((await start(b, 1)).status, "applied");
  assert.equal((await tick.tick(projectId, now, principal.actorId, owner, taskTimingScopeId(daily))).length, 0);
  const all = await pool.query("SELECT count(*)::int AS n FROM task_timing_occurrence WHERE project_id=$1", [projectId]);
  assert.equal(all.rows[0].n, 3, "one existing Task per first slot plus one daily successor");
});

test("daily copies piled up unstarted merge into the newest one; a started copy and the newest stay; the copy says how to report starting late", async t => {
  await migrate(url!);
  const pool = new pg.Pool({ connectionString: url });
  t.after(() => pool.end());
  const projectId = randomUUID(), owner = randomUUID(), root = randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Daily merge fixture',now())", [projectId]);
  await seedFixtureRole(pool, projectId, owner);
  const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["management","session","task","document"], decisions: true };
  const first = "2026-11-07T00:00:00.000Z", second = "2026-11-08T00:00:00.000Z", third = "2026-11-09T00:00:00.000Z", fourth = "2026-11-10T00:00:00.000Z";
  let now = "2026-11-06T00:00:00.000Z";
  const wf = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") }, taskTimingAuthority: async () => true });
  const apply = async (cmd: Parameters<typeof wf.execute>[1]) => { const r = await wf.execute(lead, cmd); assert.equal(r.status, "applied", JSON.stringify(r)); };
  await apply({ type: "task.create", projectId, operationId: randomUUID(), taskId: root, title: "Daily check", content: "每天 09:30 的检查",
    acceptance: "当天出报告", consumer: "reader", owner, timing: { executeAtUtc: first, timezone: "Asia/Shanghai", repeat: "daily" } });
  const store = new PgTaskTimingStore(pool, { lateStartRuleFor: () => true }), scope = taskTimingScopeId(root);
  const state = async (taskId: string) => (await pool.query("SELECT state FROM task WHERE project_id=$1 AND task_id=$2", [projectId, taskId])).rows[0].state as string;
  now = first;
  await store.tick(projectId, first, lead.actorId, owner, scope);
  await apply({ type: "task.start", projectId, operationId: randomUUID(), taskId: root, expectedVersion: 1, reason: "Time reached" });
  const copies: string[] = [];
  for (const at of [second, third, fourth]) {
    now = at;
    const made = (await store.tick(projectId, at, lead.actorId, owner, scope)).find(item => item.created)!;
    copies.push(made.taskId);
  }
  const [b, c, d] = copies as [string, string, string];
  const copyText = (await pool.query(`SELECT t.acceptance, dr.body FROM task t JOIN document_revision dr ON dr.project_id=t.project_id
    AND dr.document_id=t.content_document_id AND dr.revision_id=t.content_revision_id WHERE t.task_id=$1`, [b])).rows[0];
  assert.match(copyText.body, /^每天 09:30 的检查\n\n迟启规则（系统附加）：这一份的计划时点是 2026\/11\/08 08:00（Asia\/Shanghai）/);
  assert.match(copyText.body, /不要因为晚点把交付记成 failed/);
  assert.match(copyText.acceptance, /^当天出报告\n（迟启规则：/);
  assert.equal((await pool.query("SELECT acceptance FROM task WHERE task_id=$1", [root])).rows[0].acceptance, "当天出报告", "the root Task is not rewritten");
  const failures = await mergeStaleDailyTasks(store, wf, projectId, lead, owner, scope, now);
  assert.deepEqual(failures, []);
  assert.deepEqual([await state(root), await state(b), await state(c), await state(d)], ["in_progress", "cancelled", "cancelled", "todo"],
    "the started copy and the newest stay; the unstarted older ones are closed");
  assert.equal((await pool.query("SELECT skipped_count FROM task_timing_series WHERE root_task_id=$1", [root])).rows[0].skipped_count, "2");
  const reason = (await pool.query("SELECT reason FROM task_revision WHERE task_id=$1 AND state='cancelled'", [b])).rows[0].reason as string;
  assert.match(reason, /11\/8.*11\/10/, "the reason names both days");
  assert.deepEqual(await mergeStaleDailyTasks(store, wf, projectId, lead, owner, scope, now), [], "a second pass has nothing left to merge");
  assert.equal((await pool.query("SELECT skipped_count FROM task_timing_series WHERE root_task_id=$1", [root])).rows[0].skipped_count, "2");
});

test("merging never closes the root Task the user wrote, and too many stale copies are reported instead of closed", async t => {
  await migrate(url!);
  const pool = new pg.Pool({ connectionString: url });
  t.after(() => pool.end());
  const projectId = randomUUID(), owner = randomUUID(), root = randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Daily merge cap fixture',now())", [projectId]);
  await seedFixtureRole(pool, projectId, owner);
  const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["management","session","task","document"], decisions: true };
  const first = Date.parse("2026-11-07T00:00:00.000Z");
  let now = "2026-11-06T00:00:00.000Z";
  const wf = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") }, taskTimingAuthority: async () => true });
  const r = await wf.execute(lead, { type: "task.create", projectId, operationId: randomUUID(), taskId: root, title: "Daily check", content: "检查",
    acceptance: "出报告", consumer: "reader", owner, timing: { executeAtUtc: new Date(first).toISOString(), timezone: "Asia/Shanghai", repeat: "daily" } });
  assert.equal(r.status, "applied");
  const store = new PgTaskTimingStore(pool), scope = taskTimingScopeId(root);
  const state = async (taskId: string) => (await pool.query("SELECT state FROM task WHERE project_id=$1 AND task_id=$2", [projectId, taskId])).rows[0].state as string;
  const copies: string[] = [];
  const day = (n: number) => new Date(first + n * 86_400_000).toISOString();
  now = day(0); await store.tick(projectId, now, lead.actorId, owner, scope);
  for (const n of [1, 2]) { now = day(n); copies.push((await store.tick(projectId, now, lead.actorId, owner, scope)).find(i => i.created)!.taskId); }
  // The root was never started (state todo) and is older than the newest copy: it still stays.
  const notices: string[] = [];
  assert.deepEqual(await mergeStaleDailyTasks(store, wf, projectId, lead, owner, scope, now, async (_p, text) => { notices.push(text); }), []);
  assert.deepEqual([await state(root), await state(copies[0]!), await state(copies[1]!)], ["todo", "cancelled", "todo"], "the root Task is not closed");
  // Many more days pile up: above the cap nothing is closed and the Leader is told once.
  for (let n = 3; n <= MAX_MERGED_PER_DISPATCH + 5; n++) { now = day(n); copies.push((await store.tick(projectId, now, lead.actorId, owner, scope)).find(i => i.created)!.taskId); }
  const failures = await mergeStaleDailyTasks(store, wf, projectId, lead, owner, scope, now, async (_p, text, key) => { notices.push(`${key}|${text}`); });
  assert.deepEqual(failures, []);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /超过一次最多合并 20 份的上限/);
  assert.equal((await pool.query("SELECT count(*) FROM task WHERE project_id=$1 AND state='cancelled'", [projectId])).rows[0].count, "1", "nothing more was closed");
});

test("the daily clock queues work and the recipient starts both days without a Leader dispatch or a prior closure", async t => {
  await migrate(url!);
  const pool = new pg.Pool({ connectionString: url });
  t.after(() => pool.end());
  const projectId = randomUUID(), owner = randomUUID(), sessionId = randomUUID(), root = randomUUID();
  const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["management","session","task","document"], decisions: true };
  const worker: Principal = { ...lead, actorId: "worker", permissions: ["session","task","document"], decisions: false };
  const first = "2026-11-07T00:00:00.000Z", second = "2026-11-08T00:00:00.000Z";
  let now = "2026-11-06T00:00:00.000Z";
  let grantActive = true;
  const deps = { uow: new PostgresUnitOfWork(pool), clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
    taskTimingAuthority: async () => grantActive, sessionLineBusinessActor: async () => worker.actorId };
  const wf = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
  const apply = async (who: Principal, cmd: Parameters<typeof wf.execute>[1]) => {
    const r = await wf.execute(who, cmd); assert.equal(r.status, "applied", JSON.stringify(r));
  };
  const common = () => ({ projectId, operationId: randomUUID() });
  await apply(lead, { ...common(), type: "project.create", title: "Daily duty" });
  await seedFixtureRole(pool, projectId, owner);
  await apply(lead, { ...common(), type: "task.create", taskId: root, title: "Daily review", content: "Review the day",
    acceptance: "Report", consumer: "reader", owner, timing: { executeAtUtc: first, timezone: "Asia/Shanghai", repeat: "daily" } });
  const store = new PgTaskTimingStore(pool);
  const leadRole = randomUUID(), leadTask = randomUUID();
  await seedFixtureRole(pool, projectId, leadRole, { templateKey: "lead" });
  await apply(lead, { ...common(), type: "task.create", taskId: leadTask, title: "Leader routine", content: "Check progress",
    acceptance: "Report", consumer: "reader", owner: leadRole, timing: { executeAtUtc: first, timezone: "Asia/Shanghai", repeat: "daily" } });
  await store.tick(projectId, first, lead.actorId, leadRole, taskTimingScopeId(leadTask));
  assert.equal((await pool.query("SELECT 1 FROM task_timing_dispatch WHERE project_id=$1 AND task_id=$2", [projectId, leadTask])).rowCount, 0);
  const clock = () => new SchedulingPump({ store: new PgSchedulingStore(pool), taskTiming: store,
    canWrite: () => true, enabled: () => true, grants: () => [], now: () => now,
    taskTimingGrants: () => [{ projectId, actorId: lead.actorId, roleId: owner }],
    credentials: () => [{ ...lead, token: "fixture".repeat(5) }],
    dispatchDailyTasks: (...args) => dispatchDueDailyTasks(store, wf, ...args) });
  const line = new SessionLinePump({ workflow: wf, enabled: async () => true, canWrite: () => true,
    credentials: async () => [lead], recipientActorId: async () => worker.actorId,
    now: () => Date.parse(now), pollIntervalMs: 1000, onError: error => { throw error; } });
  const entries = () => wf.listSessionLineEntries(lead, projectId, sessionId, true);
  const advance = async () => { for (let step = 0; step < 4; step++) await line.tick(); };
  // The only simulated participant is the receiving Session, signing its normal confirmation.
  const confirm = async (taskId: string) => {
    await advance();
    const entry = (await entries()).find(item => item.taskId === taskId)!;
    assert.equal(entry.step, "confirm", JSON.stringify(entry));
    const request = await wf.getSessionMessageRecord(worker, projectId, entry.messageId!);
    assert.equal(request?.context?.taskId, taskId);
    const assignment = (await wf.getTaskAssignment(worker, projectId, taskId))!;
    const task = (await wf.getTask(worker, projectId, taskId)).task;
    await apply(worker, { ...common(), type: "task.assignment.acknowledge", taskId, expectedVersion: assignment.version,
      expectedTaskVersion: task.version, expectedRevisionId: task.currentRevisionId, verdict: "confirm", plan: "Review", evidence: "Read the task" });
    await advance();
    const issued = (await entries()).find(item => item.taskId === taskId)!;
    assert.equal(issued.state, "started", JSON.stringify(issued));
    const run = (await wf.listRuntimeRuns(lead, projectId, taskId))[0]!;
    assert.equal(issued.runId, run.id);
    await runtime.beginDispatch(projectId, run.id);
    await runtime.bindTurn(projectId, run.id, { id: run.id }, { kind: "startReply", operationId: run.operationId });
    return run.id;
  };
  now = first;
  await clock().tickOnce(); // The due slot is durable even before its Session is ready.
  assert.equal((await entries()).length, 0);
  const cwd = "/tmp/daily-task-test";
  await apply(lead, { ...common(), type: "runtime.session.reserve", sessionId, roleId: owner,
    cwd, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
  await runtime.beginSessionCreate(projectId, sessionId);
  const reserved = (await deps.uow.read(projectId, r => r.getRuntimeSession(sessionId)))!;
  await runtime.bindSession(projectId, sessionId, { owner: "evoloop-codex-app-server", projectId, sessionId, roleId: owner, cwd,
    authorizationScope: "project", nativeThreadId: sessionId, nativeSessionId: sessionId,
    resumeProfile: { actorId: reserved.actorId, model: reserved.model, sandbox: reserved.sandbox, approvalPolicy: reserved.approvalPolicy,
      executionProfileRevisionId: reserved.executionProfile!.revision.revisionId } });
  grantActive = false;
  await assert.rejects(clock().tickOnce(), /TIMING_AUTHORITY_REQUIRED/);
  assert.equal((await entries()).length, 0);
  grantActive = true;
  await Promise.all([clock().tickOnce(), clock().tickOnce()]);
  assert.deepEqual((await entries()).map(e => [e.taskId,e.source]), [[root,"task_timing"]]);
  const firstRun = await confirm(root);
  now = second;
  await clock().tickOnce();
  await advance();
  const copy = (await entries())[1]!;
  assert.equal(copy.state, "queued");
  assert.deepEqual((await readLeaderWorkTask(pool,projectId,copy.taskId))?.sessionLine, { sessionId, state: "queued", position: 1 });
  assert.equal((await wf.listRuntimeRuns(lead,projectId,copy.taskId)).length, 0);
  await runtime.recordTurn(projectId, firstRun, firstRun, "completed", "Review written", { completedAtUtc: now });
  await confirm(copy.taskId);
  assert.equal((await wf.getTask(lead,projectId,root)).task.state, "in_progress");
  await clock().tickOnce();
  assert.equal((await entries()).length, 2);
});
