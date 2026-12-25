// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { AcceptanceRelayService } from "../../../apps/coordinator/src/acceptance-relay/service.ts";
import type { BasisSet, Document, DocumentRevision, Project, Task, TaskRevision } from "@evoloop/contracts";
import { PostgresUnitOfWork, migrate } from "../src/index.ts";
import { readWorkBoard } from "../src/work-board.ts";
import { PgLeaderWorkWriter, leaderWorkTaskFromRow, readLeaderWorkChanges, readLeaderWorkDocuments,
  readLeaderWorkTask, readLeaderWorkTasks } from "../src/work-index.ts";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("TEST_DATABASE_URL is required for leader work index tests");
const schema = `el_leader_work_${randomUUID().replaceAll("-", "").slice(0, 14)}`;
const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const actor = "work-index-test", now = "2026-10-28T00:00:00.000Z";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const principal = { actorId: actor, projectIds: [] as string[], permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };

before(async () => { await migrate(connectionString, schema); });
after(async () => {
  await pool.end();
  const client = new pg.Client({ connectionString });
  await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
});

function document(projectId: string, title: string, kind: Document["kind"] = "spec") {
  const id = randomUUID(), revisionId = randomUUID(), body = `# ${title}`;
  const head: Document = { projectId, id, title, version: 1, currentRevisionId: revisionId,
    adoptedRevisionId: null, kind, status: "draft" };
  const revision: DocumentRevision = { projectId, documentId: id, id: revisionId, body, format: "markdown",
    mediaType: "text/markdown", originalName: `${id}.md`, payloadRef: null, entrypoint: null, assetsManifest: [],
    contentHash: hash(body), author: actor, createdAt: now, previousRevisionId: null, reason: "fixture" };
  return { head, revision };
}

function task(projectId: string, title: string, state: Task["state"], dependency?: ReturnType<typeof document>) {
  const id = randomUUID(), revisionId = randomUUID(), basisId = randomUUID();
  const primary = document(projectId, `${title} primary`, "task");
  const head: Task = { projectId, id, version: 1, currentRevisionId: revisionId, title, content: primary.revision.body!,
    contentDocumentId: primary.head.id, contentRevisionId: primary.revision.id, kind: "implementation",
    acceptance: "Visible acceptance", owner: actor, state };
  const revision: TaskRevision = { projectId, taskId: id, id: revisionId, version: 1, title, content: head.content,
    contentDocumentId: head.contentDocumentId, contentRevisionId: head.contentRevisionId, kind: head.kind,
    acceptance: head.acceptance, owner: actor, state, basisSetId: basisId, actorId: actor, reason: "fixture", createdAt: now };
  const basis: BasisSet = { projectId, taskId: id, taskRevisionId: revisionId, id: basisId, sealed: true,
    members: [{ documentId: primary.head.id, revisionId: primary.revision.id },
      ...(dependency ? [{ documentId: dependency.head.id, revisionId: dependency.revision.id }] : [])] };
  return { head, revision, basis, primary };
}

async function seedProject() {
  const project: Project = { id: randomUUID(), title: "Leader work index", createdAt: now };
  const source = document(project.id, "Shared source");
  const prerequisite = task(project.id, "Prerequisite", "in_progress", source);
  const dependent = task(project.id, "Dependent", "todo", source);
  await uow.transaction(project.id, async tx => {
    await tx.insertProject(project);
    await tx.insertDocument(source.head);
    await tx.insertDocumentRevision(source.revision);
    for (const item of [prerequisite, dependent]) {
      await tx.insertDocument(item.primary.head);
      await tx.insertDocumentRevision(item.primary.revision);
      await tx.insertTask(item.head);
      await tx.insertTaskRevision(item.revision);
      await tx.insertSealedBasisSet(item.basis);
    }
  });
  await pool.query(`INSERT INTO task_work_plan(project_id,task_id,version,planned_start_at,due_at,priority,actor_id,reason,updated_at)
    VALUES($1,$2,1,'2026-10-28T01:00:00Z','2026-10-30T10:00:00Z',2,$3,'Leader ordered work',$4)`,
    [project.id, dependent.head.id, actor, now]);
  await pool.query(`INSERT INTO task_dependency(project_id,task_id,depends_on_task_id,actor_id,reason,created_at)
    VALUES($1,$2,$3,$4,'Must wait for prerequisite acceptance',$5)`,
    [project.id, dependent.head.id, prerequisite.head.id, actor, now]);
  return { project, source, prerequisite, dependent };
}

test("leader work index exposes plan, dependency, current version and a stable bounded cursor", async () => {
  const fixture = await seedProject();
  const first = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 1 });
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0]!.taskId, fixture.dependent.head.id);
  assert.equal(first.items[0]!.phase, "blocked");
  assert.equal(first.items[0]!.dependencies[0]!.acceptanceSatisfied, false);
  assert.equal(first.items[0]!.plan?.priority, 2);
  assert.equal(first.items[0]!.dates.businessChangedAt, now);
  assert.equal(first.items[0]!.dates.createdAt, now);
  assert.equal(first.items[0]!.owner, actor, "the row names the Task owner so the list can show it without a second read");
  assert.equal(first.items[0]!.latestProgress?.entityKind, "dependency");
  assert.equal(first.items[0]!.latestProgress?.eventName, "任务依赖已更新");
  assert.ok(first.items[0]!.latestProgress?.changedAt);
  assert.ok(first.nextCursor);

  const second = await readLeaderWorkTasks(pool, fixture.project.id,
    { view: "tasks", limit: 1, cursor: first.nextCursor! });
  assert.equal(second.items[0]!.taskId, fixture.prerequisite.head.id);
  assert.equal(first.changeSequence, second.changeSequence);
  assert.equal(new Set([...first.items, ...second.items].map(item => item.taskId)).size, 2);
  const exact = await readLeaderWorkTask(pool, fixture.project.id, fixture.prerequisite.head.id);
  assert.equal(exact?.taskId, fixture.prerequisite.head.id);
  assert.equal(exact?.phase, "ready");
  assert.equal(exact?.dependencyVersion, 0);
  assert.equal(exact?.latestProgress?.entityKind, "task");
  assert.equal(exact?.latestProgress?.eventName, "任务内容或状态更新");
  const beyond=Buffer.from(JSON.stringify({version:1,view:"tasks",projectId:fixture.project.id,
    includeClosed:false,sequence:first.changeSequence,offset:999}),
    "utf8").toString("base64url");
  await assert.rejects(readLeaderWorkTasks(pool, fixture.project.id,
    { view: "tasks", limit: 1, cursor: beyond }), (error: { code?: string }) => error.code === "INVALID_CURSOR");

  await pool.query("UPDATE task_work_plan SET priority=3 WHERE project_id=$1 AND task_id=$2",
    [fixture.project.id, fixture.dependent.head.id]);
  await assert.rejects(readLeaderWorkTasks(pool, fixture.project.id,
    { view: "tasks", limit: 1, cursor: first.nextCursor! }), (error: { code?: string }) =>
    error.code === "WORK_INDEX_CHANGED");
});

test("the current Session line names the next pickup before a formal assignment", async () => {
  const { project } = await seedProject();
  const item = task(project.id, "Queued for a Session", "todo");
  const sessionId = randomUUID(), entryId = randomUUID(), withdrawnEntry = randomUUID();
  await uow.transaction(project.id, async tx => {
    await tx.insertDocument(item.primary.head);
    await tx.insertDocumentRevision(item.primary.revision);
    await tx.insertTask(item.head);
    await tx.insertTaskRevision(item.revision);
    await tx.insertSealedBasisSet(item.basis);
  });
  const read = () => readLeaderWorkTask(pool, project.id, item.head.id);
  assert.equal((await read())?.sessionLine, null);
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,model,
      sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/leader-work','project',NULL,'danger-full-access','never','ready',1,$4,$5,$6,$3,$7,$7)`,
    [project.id, sessionId, actor, `thread-${sessionId}`, `native-${sessionId}`, randomUUID(), now]);
  await pool.query(`INSERT INTO session_line(project_id,session_id,controller_actor_id,version,created_at,updated_at)
    VALUES($1,$2,$3,1,$4,$4)`, [project.id, sessionId, actor, now]);
  const enqueue = (id: string) => pool.query(`INSERT INTO session_line_entry(project_id,session_id,task_id,entry_id,position,state,source,source_actor_id,version,appended_at,updated_at)
    VALUES($1,$2,$3,$4,1,'queued','leader',$5,1,$6,$6)`, [project.id, sessionId, item.head.id, id, actor, now]);
  await enqueue(withdrawnEntry);
  await pool.query(`UPDATE session_line_entry SET state='suspended',suspend_reason='Session unavailable'
    WHERE project_id=$1 AND entry_id=$2`, [project.id, withdrawnEntry]);
  assert.deepEqual((await read())?.sessionLine, { sessionId, state: "suspended" });
  await pool.query(`UPDATE session_line_entry SET state='withdrawn',withdrawn_reason='Leader withdrew the order'
    WHERE project_id=$1 AND entry_id=$2`, [project.id, withdrawnEntry]);
  assert.equal((await read())?.sessionLine, null);
  await enqueue(entryId);
  const page = await readLeaderWorkTasks(pool, project.id, { view: "tasks", limit: 10 });
  const queued = page.items.find(row => row.taskId === item.head.id);
  assert.deepEqual(queued?.sessionLine, { sessionId, state: "queued" });
  assert.equal(queued?.phase, "unassigned");
  assert.equal(queued?.assignment, null);
  assert.equal(queued?.latestRun, null);
  assert.equal(queued?.timing.current.startedAt, now);
  assert.deepEqual((await read())?.sessionLine, { sessionId, state: "queued" });

  await pool.query(`UPDATE session_line_entry SET state='starting',step='assign' WHERE project_id=$1 AND entry_id=$2`, [project.id, entryId]);
  assert.deepEqual((await read())?.sessionLine, { sessionId, state: "starting" });
  await pool.query(`INSERT INTO task_session_assignment(project_id,task_id,version,task_revision_id,
      target_kind,target_id,recipient_actor_id,state,actor_id,reason,updated_at)
    VALUES($1,$2,1,$3,'owned',$4,NULL,'assigned',$5,'The Session takes its turn',$6)`,
    [project.id, item.head.id, item.revision.id, sessionId, actor, now]);
  const assigned = await read();
  assert.deepEqual(assigned?.sessionLine, { sessionId, state: "starting" });
  assert.equal(assigned?.phase, "awaiting_assignment");
  assert.equal(assigned?.assignment?.targetId, sessionId);
});

test("document projection distinguishes current, adopted and related Task facts", async () => {
  const fixture = await seedProject();
  const decisionId = randomUUID();
  await pool.query(`INSERT INTO document_decision(project_id,decision_id,document_id,revision_id,actor_id,reason,created_at)
    VALUES($1,$2,$3,$4,$5,'Reviewed source',$6)`,
    [fixture.project.id, decisionId, fixture.source.head.id, fixture.source.revision.id, actor, now]);
  await pool.query(`UPDATE process_document SET version=2,adopted_revision_id=$3,status='published'
    WHERE project_id=$1 AND document_id=$2`, [fixture.project.id, fixture.source.head.id, fixture.source.revision.id]);

  const page = await readLeaderWorkDocuments(pool, fixture.project.id, { view: "documents", limit: 50 });
  const source = page.items.find(item => item.documentId === fixture.source.head.id)!;
  assert.equal(source.status, "published");
  assert.equal(source.currentRevisionId, fixture.source.revision.id);
  assert.equal(source.adoptedRevisionId, fixture.source.revision.id);
  assert.deepEqual(source.references.map(item => item.taskId).sort(),
    [fixture.prerequisite.head.id, fixture.dependent.head.id].sort());
  assert.ok(source.references.every(item => item.relations.includes("basis")));
});

test("change feed uses the persisted monotonic sequence rather than object UUIDs", async () => {
  const fixture = await seedProject();
  const all = await readLeaderWorkChanges(pool, fixture.project.id, 100);
  assert.ok(all.items.length > 0);
  assert.ok(all.items.every((item, index) => index === 0 || item.sequence > all.items[index - 1]!.sequence));
  assert.ok(all.items.some(item => item.entityKind === "plan"));
  assert.ok(all.items.some(item => item.entityKind === "dependency"));
  const last = all.items.at(-1)!.sequence;
  const none = await readLeaderWorkChanges(pool, fixture.project.id, 100,
    Buffer.from(JSON.stringify({ version: 1, view: "changes", projectId: fixture.project.id, sequence: last }),
      "utf8").toString("base64url"));
  assert.equal(none.items.length, 0);
  assert.equal(none.changeSequence, all.changeSequence);
  assert.ok(none.nextCursor);
  const later = await pool.query(`INSERT INTO task_work_plan(project_id,task_id,version,priority,actor_id,reason,updated_at)
    VALUES($1,$2,2,1,$3,'New change after checkpoint',$4)
    ON CONFLICT(project_id,task_id) DO UPDATE SET version=EXCLUDED.version,priority=EXCLUDED.priority,
      actor_id=EXCLUDED.actor_id,reason=EXCLUDED.reason,updated_at=EXCLUDED.updated_at`,
    [fixture.project.id, fixture.dependent.head.id, actor, now]);
  assert.equal(later.rowCount, 1);
  const afterCheckpoint = await readLeaderWorkChanges(pool, fixture.project.id, 100, none.nextCursor);
  assert.equal(afterCheckpoint.items.length, 1);
  assert.equal(afterCheckpoint.items[0]!.entityKind, "plan");
});

test("planning writes are authorized, CAS guarded, cyclic-safe and idempotent", async () => {
  const fixture = await seedProject();
  const writer = new PgLeaderWorkWriter(pool);
  const who = { ...principal, projectIds: [fixture.project.id] };
  const planOperationId = randomUUID();
  const plan = {
    projectId: fixture.project.id, operationId: planOperationId, taskId: fixture.dependent.head.id,
    expectedTaskVersion: 1, expectedPlanVersion: 1, plannedStartAt: "2026-10-29T01:00:00.000Z",
    dueAt: "2026-10-31T10:00:00.000Z", priority: 3, reason: "Leader reprioritized reviewed work",
  };
  const applied = await writer.setTaskPlan(who, fixture.project.id, plan);
  assert.equal(applied.status, "applied");
  assert.deepEqual(await writer.setTaskPlan(who, fixture.project.id, plan), applied);
  await assert.rejects(writer.setTaskPlan(who, fixture.project.id, { ...plan, priority: 4 }),
    (error: { code?: string }) => error.code === "OPERATION_CONFLICT");
  await assert.rejects(writer.setTaskPlan(who, fixture.project.id, {
    ...plan, operationId: randomUUID(), expectedPlanVersion: 1,
  }), (error: { code?: string }) => error.code === "VERSION_CONFLICT");

  const dependencyOperationId = randomUUID();
  const dependencies = {
    projectId: fixture.project.id, operationId: dependencyOperationId, taskId: fixture.dependent.head.id,
    expectedTaskVersion: 1, expectedDependencyVersion: 0,
    dependsOnTaskIds: [fixture.prerequisite.head.id], reason: "Wait for reviewed prerequisite",
  };
  const dependencyResult = await writer.setTaskDependencies(who, fixture.project.id, dependencies);
  assert.equal(dependencyResult.status, "applied");
  assert.deepEqual(await writer.setTaskDependencies(who, fixture.project.id, dependencies), dependencyResult);
  await assert.rejects(writer.setTaskDependencies(who, fixture.project.id, {
    ...dependencies, operationId: randomUUID(), taskId: fixture.prerequisite.head.id,
    expectedTaskVersion: 1, expectedDependencyVersion: 0, dependsOnTaskIds: [fixture.dependent.head.id],
  }), (error: { code?: string }) => error.code === "DEPENDENCY_CYCLE");

  const beforeReview = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const reviewPosition = beforeReview.items.find(item => item.taskId === fixture.dependent.head.id)!.workChangeSequence;
  const review = { projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.dependent.head.id,
    expectedTaskVersion: 1, expectedTaskRevisionId: fixture.dependent.revision.id,
    expectedWorkChangeSequence: reviewPosition,
    decision: "deferred" as const, reason: "Wait for the prerequisite to be accepted" };
  const reviewResult = await writer.setTaskReview(who, fixture.project.id, review);
  assert.equal(reviewResult.status, "applied");
  assert.deepEqual(await writer.setTaskReview(who, fixture.project.id, review), reviewResult);
  const reviewed = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  assert.equal(reviewed.items.find(item => item.taskId === fixture.dependent.head.id)?.review?.decision, "deferred");
  assert.ok(reviewed.items.find(item => item.taskId === fixture.dependent.head.id)!.review!.reviewedChangeSequence > 0);
  assert.equal(reviewed.counts.review_deferred, 1);
  await assert.rejects(pool.query("UPDATE leader_work_review SET reason='changed' WHERE project_id=$1 AND task_id=$2",
    [fixture.project.id, fixture.dependent.head.id]), /immutable/);
  const replanned = await writer.setTaskPlan(who, fixture.project.id, {
    ...plan, operationId: randomUUID(), expectedPlanVersion: 2, priority: 4,
    reason: "A later plan fact requires a fresh review",
  });
  assert.equal(replanned.status, "applied");
  const staleReview = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  assert.equal(staleReview.items.find(item => item.taskId === fixture.dependent.head.id)?.review, null,
    "a later plan change cannot be swallowed by an earlier review");
  assert.equal(staleReview.counts.review_deferred, 0);
  assert.equal(staleReview.counts.review_acknowledged, 0);
  const refreshedReview = await writer.setTaskReview(who, fixture.project.id, {
    ...review, operationId: randomUUID(), expectedWorkChangeSequence:
      staleReview.items.find(item => item.taskId === fixture.dependent.head.id)!.workChangeSequence,
    decision: "acknowledged",
    reason: "Reviewed the current plan and dependency facts",
  });
  assert.equal(refreshedReview.status, "applied");
  const currentReview = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  assert.equal(currentReview.items.find(item => item.taskId === fixture.dependent.head.id)?.review?.decision, "acknowledged");
  assert.equal(currentReview.counts.review_acknowledged, 1);
  const reviewChanges = await readLeaderWorkChanges(pool, fixture.project.id, 100);
  assert.ok(reviewChanges.items.some(item => item.entityKind === "review" && item.taskId === fixture.dependent.head.id));
});

test("Task.start and Leader plan/review use one project-before-row lock order", async () => {
  const fixture = await seedProject();
  const lockOrderPool = new pg.Pool({ connectionString,
    options: `-c search_path=${schema} -c lock_timeout=3000 -c statement_timeout=10000` });
  const lockOrderUow = new PostgresUnitOfWork(lockOrderPool);
  const workflow = new WorkflowService({ uow: lockOrderUow, clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash } });
  const writer = new PgLeaderWorkWriter(lockOrderPool);
  const who = { actorId: actor, projectIds: [fixture.project.id],
    permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  try {
    const plan = {
      projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.dependent.head.id,
      expectedTaskVersion: 1, expectedPlanVersion: 1, plannedStartAt: null, dueAt: null,
      priority: 1, reason: "Race a real Task start through the same project lock",
    };
    const start = { type: "task.start" as const, projectId: fixture.project.id, operationId: randomUUID(),
      taskId: fixture.dependent.head.id, expectedVersion: 1, basis: [], reason: "Start concurrently with planning" };
    const settled = await Promise.allSettled([
      writer.setTaskPlan(who, fixture.project.id, plan),
      workflow.execute(who, start),
    ]);
    assert.equal(settled.every(item => item.status === "fulfilled" ||
      !(item.reason && typeof item.reason === "object" && "code" in item.reason) ||
      !["40P01", "55P03"].includes(item.reason.code)), true, "no project/Task deadlock or lock timeout");
    assert.ok(settled.some(item => item.status === "fulfilled" &&
      item.value.status === "applied"), JSON.stringify(settled));

    const observed = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
    const review = { projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.prerequisite.head.id,
      expectedTaskVersion: 1, expectedTaskRevisionId: fixture.prerequisite.revision.id,
      expectedWorkChangeSequence: observed.items.find(item => item.taskId === fixture.prerequisite.head.id)!.workChangeSequence,
      decision: "deferred" as const, reason: "Review concurrently with planning" };
    const parallelPlan = {
      projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.prerequisite.head.id,
      expectedTaskVersion: 1, expectedPlanVersion: 0, plannedStartAt: null, dueAt: null,
      priority: 4, reason: "Race a real review through the same project lock",
    };
    const parallel = await Promise.allSettled([
      writer.setTaskReview(who, fixture.project.id, review),
      writer.setTaskPlan(who, fixture.project.id, parallelPlan),
    ]);
    assert.equal(parallel.every(item => item.status === "fulfilled" ||
      !(item.reason && typeof item.reason === "object" && "code" in item.reason) ||
      !["40P01", "55P03"].includes(item.reason.code)), true, JSON.stringify(parallel));
    assert.equal(parallel[1]!.status, "fulfilled", JSON.stringify(parallel));
    assert.equal(parallel[1]!.status === "fulfilled" && parallel[1]!.value.status, "applied");
    assert.ok(parallel[0]!.status === "fulfilled" && parallel[0]!.value.status === "applied" ||
      parallel[0]!.status === "rejected" && parallel[0]!.reason?.code === "WORK_INDEX_CHANGED", JSON.stringify(parallel));

    const beforeRevision = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
    const workflowReview = {
      projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.prerequisite.head.id,
      expectedTaskVersion: 1, expectedTaskRevisionId: fixture.prerequisite.revision.id,
      expectedWorkChangeSequence: beforeRevision.items.find(item =>
        item.taskId === fixture.prerequisite.head.id)!.workChangeSequence,
      decision: "acknowledged" as const, reason: "Review concurrently with a real Task revision",
    };
    const revisionRace = await Promise.allSettled([
      writer.setTaskReview(who, fixture.project.id, workflowReview),
      workflow.execute(who, { type: "task.reopen", projectId: fixture.project.id, operationId: randomUUID(),
        taskId: fixture.prerequisite.head.id, expectedVersion: 1, reason: "Create a new Task revision concurrently" }),
    ]);
    assert.equal(revisionRace.every(item => item.status === "fulfilled" ||
      !(item.reason && typeof item.reason === "object" && "code" in item.reason) ||
      !["40P01", "55P03"].includes(item.reason.code)), true, JSON.stringify(revisionRace));
    assert.equal(revisionRace[1]!.status, "fulfilled", JSON.stringify(revisionRace));
    assert.equal(revisionRace[1]!.status === "fulfilled" && revisionRace[1]!.value.status, "applied");
    assert.ok(revisionRace[0]!.status === "fulfilled" && revisionRace[0]!.value.status === "applied" ||
      revisionRace[0]!.status === "rejected" &&
        ["VERSION_CONFLICT", "WORK_INDEX_CHANGED"].includes(revisionRace[0]!.reason?.code), JSON.stringify(revisionRace));
  } finally {
    await lockOrderPool.end();
  }
});

test("Leader review compares the exact per-Task change position read before the decision", async () => {
  const fixture = await seedProject();
  const writer = new PgLeaderWorkWriter(pool);
  const who = { actorId: actor, projectIds: [fixture.project.id],
    permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  const initial = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const dependentPosition = initial.items.find(item => item.taskId === fixture.dependent.head.id)!.workChangeSequence;

  await writer.setTaskPlan(who, fixture.project.id, {
    projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.prerequisite.head.id,
    expectedTaskVersion: 1, expectedPlanVersion: 0, plannedStartAt: null, dueAt: null,
    priority: 2, reason: "Another Task changed after the Leader read",
  });
  const isolated = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  assert.equal(isolated.items.find(item => item.taskId === fixture.dependent.head.id)!.workChangeSequence,
    dependentPosition, "an unrelated Task change does not invalidate this Task review");
  const firstReview = await writer.setTaskReview(who, fixture.project.id, {
    projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.dependent.head.id,
    expectedTaskVersion: 1, expectedTaskRevisionId: fixture.dependent.revision.id,
    expectedWorkChangeSequence: dependentPosition, decision: "deferred",
    reason: "Reviewed this Task position",
  });
  assert.equal(firstReview.status, "applied");

  const observed = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const reviewedPosition = observed.items.find(item => item.taskId === fixture.dependent.head.id)!.workChangeSequence;
  await writer.setTaskPlan(who, fixture.project.id, {
    projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.dependent.head.id,
    expectedTaskVersion: 1, expectedPlanVersion: 1, plannedStartAt: null, dueAt: null,
    priority: 4, reason: "Plan changed after the Leader read",
  });
  const stalePlanReview = {
    projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.dependent.head.id,
    expectedTaskVersion: 1, expectedTaskRevisionId: fixture.dependent.revision.id,
    expectedWorkChangeSequence: reviewedPosition, decision: "acknowledged" as const,
    reason: "This position predates the plan change",
  };
  await assert.rejects(writer.setTaskReview(who, fixture.project.id, stalePlanReview),
    (error: { code?: string }) => error.code === "WORK_INDEX_CHANGED");
  const refreshed = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const refreshedPlanPosition = refreshed.items.find(item => item.taskId === fixture.dependent.head.id)!.workChangeSequence;
  assert.ok(refreshedPlanPosition > reviewedPosition);
  assert.equal((await writer.setTaskReview(who, fixture.project.id, {
    ...stalePlanReview, operationId: randomUUID(), expectedWorkChangeSequence: refreshedPlanPosition,
  })).status, "applied");

  const preAssignment = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const assignmentPosition = preAssignment.items.find(item =>
    item.taskId === fixture.prerequisite.head.id)!.workChangeSequence;
  const sessionId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,model,
      sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/leader-work','project',NULL,'danger-full-access','never','ready',1,$4,$5,$6,$3,$7,$7)`,
      [fixture.project.id, sessionId, actor, `thread-${sessionId}`, `native-${sessionId}`, randomUUID(), now]);
    await client.query(`INSERT INTO task_session_assignment(project_id,task_id,version,task_revision_id,
      target_kind,target_id,recipient_actor_id,state,actor_id,reason,updated_at)
      VALUES($1,$2,1,$3,'owned',$4,NULL,'assigned',$5,'Assignment changed after the Leader read',$6)`,
      [fixture.project.id, fixture.prerequisite.head.id, fixture.prerequisite.revision.id, sessionId, actor, now]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  const staleAssignmentReview = {
    projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.prerequisite.head.id,
    expectedTaskVersion: 1, expectedTaskRevisionId: fixture.prerequisite.revision.id,
    expectedWorkChangeSequence: assignmentPosition, decision: "deferred" as const,
    reason: "This position predates the assignment change",
  };
  await assert.rejects(writer.setTaskReview(who, fixture.project.id, staleAssignmentReview),
    (error: { code?: string }) => error.code === "WORK_INDEX_CHANGED");
  const afterAssignment = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const assignmentRefreshedPosition = afterAssignment.items.find(item =>
    item.taskId === fixture.prerequisite.head.id)!.workChangeSequence;
  assert.ok(assignmentRefreshedPosition > assignmentPosition);
  assert.equal((await writer.setTaskReview(who, fixture.project.id, {
    ...staleAssignmentReview, operationId: randomUUID(), expectedWorkChangeSequence: assignmentRefreshedPosition,
    decision: "acknowledged",
  })).status, "applied");
});

test("direct prerequisite close and reopen invalidate only the dependent review position", async () => {
  const fixture = await seedProject();
  const writer = new PgLeaderWorkWriter(pool);
  const who = { actorId: actor, projectIds: [fixture.project.id],
    permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  const workflow = new WorkflowService({ uow, clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash } });
  const dependentId = fixture.dependent.head.id;
  const before = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const beforePosition = before.items.find(item => item.taskId === dependentId)!.workChangeSequence;
  const initialReview = {
    projectId: fixture.project.id, operationId: randomUUID(), taskId: dependentId,
    expectedTaskVersion: 1, expectedTaskRevisionId: fixture.dependent.revision.id,
    expectedWorkChangeSequence: beforePosition, decision: "deferred" as const,
    reason: "The direct prerequisite is still in progress",
  };
  assert.equal((await writer.setTaskReview(who, fixture.project.id, initialReview)).status, "applied");
  const afterInitialReview = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const reviewPositionAfterWrite = afterInitialReview.items.find(item => item.taskId === dependentId)!.workChangeSequence;
  assert.ok(reviewPositionAfterWrite > beforePosition);

  await writer.setTaskPlan(who, fixture.project.id, {
    projectId: fixture.project.id, operationId: randomUUID(), taskId: fixture.prerequisite.head.id,
    expectedTaskVersion: 1, expectedPlanVersion: 0, plannedStartAt: null, dueAt: null,
    priority: 3, reason: "This prerequisite plan does not change its acceptance position",
  });
  const afterPrerequisitePlan = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const reviewed = afterPrerequisitePlan.items.find(item => item.taskId === dependentId)!;
  assert.equal(reviewed.workChangeSequence, reviewPositionAfterWrite);
  assert.equal(reviewed.review?.decision, "deferred",
    "an unrelated prerequisite plan position does not replace the dependent review");

  const delivered = await workflow.execute(who, { type: "delivery.record", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: 1,
    artifactRef: "fixture://direct-prerequisite", artifactRevision: "accepted-v1",
    contentHash: hash("direct prerequisite accepted"), technicalResult: "passed",
    technicalEvidence: "The current prerequisite revision passed checks",
    reason: "Deliver the current prerequisite revision" });
  assert.equal(delivered.status, "applied", JSON.stringify(delivered));
  const closed = await workflow.execute(who, { type: "task.close", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: delivered.version!,
    deliveryId: delivered.revisionId!, acceptanceResult: "met",
    acceptanceEvidence: "The current prerequisite revision was accepted",
    reason: "Satisfy the dependent's direct prerequisite" });
  assert.equal(closed.status, "applied", JSON.stringify(closed));

  const afterClose = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const closePosition = reviewPositionAfterWrite;
  const closedDependent = afterClose.items.find(item => item.taskId === dependentId)!;
  assert.equal(closedDependent.dependencies[0]!.acceptanceSatisfied, true);
  assert.ok(closedDependent.workChangeSequence > closePosition,
    "the direct prerequisite closure belongs to the dependent's current review position");
  assert.equal(closedDependent.review, null, "the pre-close decision is retained only as history");
  assert.equal(afterClose.counts.review_deferred, 0);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM leader_work_review
    WHERE project_id=$1 AND task_id=$2`, [fixture.project.id, dependentId])).rows[0].count, 1);
  await assert.rejects(writer.setTaskReview(who, fixture.project.id, {
    ...initialReview, operationId: randomUUID(), decision: "acknowledged",
    reason: "This review still uses the pre-close position",
  }), (error: { code?: string }) => error.code === "WORK_INDEX_CHANGED");
  const afterCloseReview = await writer.setTaskReview(who, fixture.project.id, {
    ...initialReview, operationId: randomUUID(), expectedWorkChangeSequence: closedDependent.workChangeSequence,
    decision: "acknowledged", reason: "Reviewed the accepted direct prerequisite",
  });
  assert.equal(afterCloseReview.status, "applied");
  const currentAfterClose = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const currentReview = currentAfterClose.items.find(item => item.taskId === dependentId)!;
  assert.equal(currentReview.review?.decision, "acknowledged");

  const reopened = await workflow.execute(who, { type: "task.reopen", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: closed.version!,
    reason: "Reopen the direct prerequisite for another cycle" });
  assert.equal(reopened.status, "applied", JSON.stringify(reopened));
  const afterReopen = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const reopenedDependent = afterReopen.items.find(item => item.taskId === dependentId)!;
  assert.equal(reopenedDependent.dependencies[0]!.acceptanceSatisfied, false);
  assert.ok(reopenedDependent.workChangeSequence > currentReview.workChangeSequence);
  assert.equal(reopenedDependent.review, null, "reopening the prerequisite retires the prior current decision");
  assert.equal(afterReopen.counts.review_acknowledged, 0);
  await assert.rejects(writer.setTaskReview(who, fixture.project.id, {
    ...initialReview, operationId: randomUUID(), expectedWorkChangeSequence: currentReview.workChangeSequence,
    decision: "deferred", reason: "This review predates the prerequisite reopen",
  }), (error: { code?: string }) => error.code === "WORK_INDEX_CHANGED");
  assert.equal((await writer.setTaskReview(who, fixture.project.id, {
    ...initialReview, operationId: randomUUID(), expectedWorkChangeSequence: reopenedDependent.workChangeSequence,
    decision: "deferred", reason: "Reviewed the reopened direct prerequisite",
  })).status, "applied");
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM leader_work_review
    WHERE project_id=$1 AND task_id=$2`, [fixture.project.id, dependentId])).rows[0].count, 3,
  "superseded decisions remain immutable history");
});

test("runtime reservation enforces current Task acceptance and invalidates after prerequisite reopen", async () => {
  const fixture = await seedProject();
  const workflow = new WorkflowService({ uow, clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash } });
  const who = { actorId: actor, projectIds: [fixture.project.id],
    permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  const sessionId = randomUUID();
  await uow.transaction(fixture.project.id, async tx => {
    await tx.insertRuntimeSession({ projectId: fixture.project.id, id: sessionId, roleId: actor,
      cwd: "/tmp/leader-work", authorizationScope: "project", model: null, sandbox: "danger-full-access",
      approvalPolicy: "never", state: "ready", version: 1, nativeThreadId: `thread-${sessionId}`,
      nativeSessionId: `native-${sessionId}`, operationId: randomUUID(), actorId: actor, createdAt: now, updatedAt: now });
    await tx.insertRuntimeRun({ projectId: fixture.project.id, id: randomUUID(), taskId: fixture.prerequisite.head.id,
      taskRevisionId: fixture.prerequisite.revision.id, basisSetId: fixture.prerequisite.basis.id, sessionId,
      operationId: randomUUID(), input: "terminal prerequisite work", inputHash: hash("terminal prerequisite work"),
      state: "completed", version: 1, nativeTurnId: `turn-${randomUUID()}`, interruptRequested: false,
      resultSummary: "Terminal is not acceptance", actorId: actor, createdAt: now, updatedAt: now });
  });
  const blockers = await uow.read(fixture.project.id, reader =>
    reader.listTaskDependencyBlockers!(fixture.dependent.head.id));
  assert.deepEqual(blockers.map(item => item.taskId), [fixture.prerequisite.head.id],
    "a terminal prerequisite Run remains unsatisfied");
  const started = await workflow.execute(who, { type: "task.start", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.dependent.head.id, expectedVersion: 1, basis: [],
    reason: "Start dependent work" });
  assert.equal(started.status, "applied", JSON.stringify(started));
  const blocked = await workflow.execute(who, { type: "runtime.run.reserve", projectId: fixture.project.id,
    operationId: randomUUID(), runId: randomUUID(), taskId: fixture.dependent.head.id, sessionId,
    expectedVersion: started.version!, input: "Execute dependent work" });
  assert.equal(blocked.status, "rejected");
  if (blocked.status === "rejected") assert.equal(blocked.code, "TASK_DEPENDENCY_BLOCKED");

  const delivered = await workflow.execute(who, { type: "delivery.record", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: 1,
    artifactRef: "https://example.test/prerequisite", artifactRevision: "accepted",
    contentHash: hash("prerequisite"), technicalResult: "passed", technicalEvidence: "Current checks and use passed",
    reason: "Accept prerequisite current revision" });
  assert.equal(delivered.status, "applied", JSON.stringify(delivered));
  const closed = await workflow.execute(who, { type: "task.close", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: delivered.version!,
    deliveryId: delivered.revisionId!, acceptanceResult: "met", acceptanceEvidence: "Current revision accepted",
    reason: "Close prerequisite current revision" });
  assert.equal(closed.status, "applied", JSON.stringify(closed));

  const dependentRun = await workflow.execute(who, { type: "runtime.run.reserve", projectId: fixture.project.id,
    operationId: randomUUID(), runId: randomUUID(), taskId: fixture.dependent.head.id, sessionId,
    expectedVersion: started.version!, input: "Execute dependent work" });
  assert.equal(dependentRun.status, "applied", JSON.stringify(dependentRun));
  const dependentCurrentVersion = (await uow.read(fixture.project.id,
    reader => reader.getTask(fixture.dependent.head.id)))!.version;
  await pool.query(`UPDATE runtime_run SET state='completed',native_turn_id=$4,version=version+1,updated_at=$3
    WHERE project_id=$1 AND run_id=$2`, [fixture.project.id, dependentRun.entityId, now, `turn-${dependentRun.entityId}`]);

  const reopened = await workflow.execute(who, { type: "task.reopen", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: closed.version!,
    reason: "Create a new prerequisite revision" });
  assert.equal(reopened.status, "applied", JSON.stringify(reopened));
  const afterReopen = await workflow.execute(who, { type: "runtime.run.reserve", projectId: fixture.project.id,
    operationId: randomUUID(), runId: randomUUID(), taskId: fixture.dependent.head.id, sessionId,
    expectedVersion: dependentCurrentVersion, input: "A new attempt must wait for the new prerequisite revision" });
  assert.equal(afterReopen.status, "rejected");
  if (afterReopen.status === "rejected") assert.equal(afterReopen.code, "TASK_DEPENDENCY_BLOCKED");
});

test("a newer completed Run waits for its own Delivery instead of reviving an older failed one", () => {
  const row = {
    task_id: "task", version: 4, current_revision_id: "revision", title: "Retried work",
    kind: "implementation", owner: "owner", state: "in_progress",
    created_at: "2026-10-28T00:00:00.000Z", business_changed_at: "2026-10-28T00:01:00.000Z",
    latest_run_id: "new-run", latest_run_state: "completed",
    run_updated_at: "2026-10-28T02:00:00.000Z",
    delivery_id: "old-delivery", delivery_task_revision_id: "revision", delivery_result: "failed",
    delivery_created_at: "2026-10-28T01:00:00.000Z", pending_impact_count: 0,
    dependency_facts: [], plan_version: null, has_closure: false,
  };
  const waiting = leaderWorkTaskFromRow(row as never, now);
  assert.equal(waiting.phase, "awaiting_delivery");
  const currentAttempt = leaderWorkTaskFromRow({ ...row,
    delivery_id: "new-delivery", delivery_created_at: "2026-10-28T02:05:00.000Z" } as never, now);
  assert.equal(currentAttempt.phase, "rework");
  const observedFailure = leaderWorkTaskFromRow({ ...row,
    delivery_id: "new-delivery", delivery_result: "passed", delivery_created_at: "2026-10-28T02:05:00.000Z",
    observation_result: "failed" } as never, now);
  assert.equal(observedFailure.phase, "rework");
});

test("timing keeps assignment, Run, submission and acceptance in separate sourced intervals", () => {
  const row = {
    task_id: "task", version: 5, current_revision_id: "revision", title: "Timeline",
    kind: "implementation", owner: "owner", state: "in_progress",
    created_at: "2026-10-28T00:00:00Z", business_changed_at: "2026-10-28T00:01:00Z",
    assignment_state: "accepted", assignment_target_kind: "owned", assignment_target_id: "session",
    latest_run_id: "run", latest_run_state: "completed", run_updated_at: "2026-10-28T02:00:00Z",
    delivery_id: "delivery", delivery_task_revision_id: "revision", delivery_result: "passed",
    delivery_created_at: "2026-10-28T02:30:00Z", pending_impact_count: 0,
    dependency_facts: [], plan_version: null, has_closure: false,
    timing_events: [
      { kind: "task", id: "revision", at: "2026-10-28T00:00:00Z", state: "todo" },
      { kind: "assignment", id: "session", at: "2026-10-28T00:10:00Z", state: "assigned" },
      { kind: "ack", id: "session", at: "2026-10-28T00:25:00Z", state: "accepted" },
      { kind: "run_reserved", id: "run", at: "2026-10-28T01:00:00Z" },
      { kind: "run_bound", id: "run", at: "2026-10-28T01:05:00Z" },
      { kind: "run_terminal", id: "run", at: "2026-10-28T02:00:00Z", state: "completed" },
      { kind: "submission", id: "submission", at: "2026-10-28T02:10:00Z", state: "submitted" },
      { kind: "delivery", id: "delivery", at: "2026-10-28T02:30:00Z", state: "passed" },
      { kind: "review", id: "review", at: "2026-10-28T02:40:00Z", state: "deferred" },
    ],
  };
  const value = leaderWorkTaskFromRow(row as never, "2026-10-28T03:00:00Z");
  assert.equal(value.timing.publication.source, "unknown");
  assert.equal(value.timing.current.stage, "awaiting_acceptance");
  assert.equal(value.timing.current.startedAt, "2026-10-28T02:30:00.000Z");
  assert.equal(value.timing.current.waitingFor.kind, "role");
  assert.deepEqual(value.timing.rounds[0]?.intervals.map(i => i.stage),
    ["unassigned", "awaiting_ack", "awaiting_run", "run_reserved", "running",
      "awaiting_submission", "awaiting_delivery", "awaiting_acceptance"]);
  assert.equal(value.timing.latestEffectiveProgress?.kind, "delivery");
  assert.equal(value.timing.executionActivity, null);
});

test("a current native observation belongs only to its exact Task and Run", () => {
  const row = {
    task_id: "task", version: 1, current_revision_id: "revision", title: "Activity", kind: null,
    owner: "owner", state: "in_progress", created_at: now, business_changed_at: now,
    latest_run_id: "run", latest_run_state: "running", latest_run_native_turn_id: "turn", pending_impact_count: 0,
    dependency_facts: [], plan_version: null, has_closure: false,
    native_observation: { observedAt: "2026-10-28T02:30:00Z", lastEventAt: "2026-10-28T02:29:00Z",
      freshness: "live", currentTurn: { id: "turn", source: { kind: "run", runId: "run", taskId: "other" } } },
  };
  assert.equal(leaderWorkTaskFromRow(row as never, "2026-10-28T02:31:00Z").timing.executionActivity, null);
  const matched = leaderWorkTaskFromRow({ ...row, native_observation: { ...row.native_observation,
    currentTurn: { id: "turn", source: { kind: "run", runId: "run", taskId: "task" } } } } as never,
  "2026-10-28T02:31:00Z");
  assert.equal(matched.timing.executionActivity?.runId, "run");
  assert.equal(matched.timing.executionActivity?.freshness, "live");
});

test("conflicting event order keeps the new attempt but leaves its elapsed time unknown", () => {
  const row = {
    task_id: "task", version: 2, current_revision_id: "revision", title: "Late old Delivery",
    kind: null, owner: "owner", state: "in_progress", created_at: "2026-10-28T00:00:00Z",
    business_changed_at: "2026-10-28T00:00:00Z", latest_run_id: "new-run",
    latest_run_state: "completed", run_updated_at: "2026-10-28T02:00:00Z",
    delivery_id: "old-delivery", delivery_run_id: "old-run", delivery_task_revision_id: "revision",
    delivery_result: "passed", delivery_created_at: "2026-10-28T03:00:00Z",
    pending_impact_count: 0, dependency_facts: [], plan_version: null, has_closure: false,
    timing_events: [
      { kind: "task", id: "revision", at: "2026-10-28T00:00:00Z", state: "in_progress" },
      { kind: "run_reserved", id: "new-run", at: "2026-10-28T01:00:00Z" },
      { kind: "run_terminal", id: "new-run", at: "2026-10-28T02:00:00Z", state: "completed" },
      { kind: "delivery", id: "old-delivery", at: "2026-10-28T03:00:00Z", state: "passed" },
    ],
  };
  const value = leaderWorkTaskFromRow(row as never, "2026-10-28T04:00:00Z");
  assert.equal(value.phase, "awaiting_delivery");
  assert.equal(value.timing.current.stage, "awaiting_submission");
  assert.equal(value.timing.current.startedAt, null);
  assert.equal(value.timing.current.elapsedMs, null);
  assert.ok(value.timing.rounds[0]?.intervals.every(interval =>
    !interval.startedAt || !interval.endedAt || Date.parse(interval.endedAt) >= Date.parse(interval.startedAt)));
});

test("an explicit release handoff after closure waits for publication without extending closure duration", () => {
  const row = {
    task_id: "task", version: 3, current_revision_id: "revision", title: "Released after close",
    kind: null, owner: "owner", state: "done", has_closure: true,
    created_at: "2026-10-28T00:00:00Z", business_changed_at: "2026-10-28T01:00:00Z",
    completed_at: "2026-10-28T01:00:00Z", pending_impact_count: 0,
    dependency_facts: [], plan_version: null,
    follow_up_task_revision_id: "revision", current_release_handoff: {
      recipient: "maintainer", artifactRef: "artifact", readyForPublicationAt: "2026-10-28T02:00:00Z" },
    follow_up_updated_at: "2026-10-28T02:00:00Z", follow_up_version: 1,
    timing_events: [
      { kind: "task", id: "first", at: "2026-10-28T00:00:00Z", state: "todo" },
      { kind: "closure", id: "closure", at: "2026-10-28T01:00:00Z" },
      { kind: "publication_ready", id: "artifact", at: "2026-10-28T02:00:00Z", targetId: "maintainer" },
    ],
  };
  const value = leaderWorkTaskFromRow(row as never, "2026-10-28T03:00:00Z");
  assert.equal(value.timing.rounds[0]?.endedAt, "2026-10-28T01:00:00.000Z");
  assert.equal(value.timing.rounds[0]?.elapsedMs, 3_600_000);
  assert.equal(value.timing.current.stage, "awaiting_publication");
  assert.equal(value.timing.current.startedAt, "2026-10-28T02:00:00.000Z");
  assert.deepEqual(value.timing.current.waitingFor, { kind: "publisher", id: "maintainer" });
  const withdrawn = leaderWorkTaskFromRow({ ...row, current_release_handoff: null,
    follow_up_updated_at: "2026-10-28T02:30:00Z", follow_up_version: 2 } as never,
  "2026-10-28T03:00:00Z");
  assert.equal(withdrawn.timing.current.stage, "unknown");
  assert.equal(withdrawn.timing.current.source?.kind, "release_handoff_withdrawn");
  assert.equal(withdrawn.timing.rounds[0]?.endedAt, "2026-10-28T01:00:00.000Z");
});

test("repeated same-result Observation and deferred review do not refresh effective progress", () => {
  const row = {
    task_id: "task", version: 3, current_revision_id: "revision", title: "Repeated checks",
    kind: null, owner: "owner", state: "in_progress", created_at: "2026-10-28T00:00:00Z",
    business_changed_at: "2026-10-28T00:00:00Z", pending_impact_count: 0,
    dependency_facts: [], plan_version: null, has_closure: false,
    delivery_id: "delivery", delivery_result: "passed", observation_result: "used",
    timing_events: [
      { kind: "task", id: "revision", at: "2026-10-28T00:00:00Z", state: "in_progress" },
      { kind: "delivery", id: "delivery", at: "2026-10-28T01:00:00Z", state: "passed" },
      { kind: "observation", id: "first", deliveryId: "delivery", at: "2026-10-28T02:00:00Z", state: "used" },
      { kind: "observation", id: "repeat", deliveryId: "delivery", at: "2026-10-28T03:00:00Z", state: "used" },
      { kind: "review", id: "deferred", at: "2026-10-28T04:00:00Z", state: "deferred" },
    ],
  };
  const value = leaderWorkTaskFromRow(row as never, "2026-10-28T05:00:00Z");
  assert.deepEqual(value.timing.latestEffectiveProgress,
    { kind: "observation", sourceId: "first", at: "2026-10-28T02:00:00.000Z" });
  assert.equal(value.timing.current.waitingFor.kind, "role");
});

test("latest progress is a direct business event rather than a renamed Task revision time", () => {
  const row = {
    task_id: "task", version: 4, current_revision_id: "revision", title: "Delivered work",
    kind: "implementation", owner: "owner", state: "in_progress",
    created_at: "2026-10-28T00:00:00.000Z", business_changed_at: "2026-10-28T00:01:00.000Z",
    latest_change_sequence: "41", latest_change_kind: "delivery", latest_change_entity_id: "delivery",
    latest_change_at: "2026-10-28T02:05:00.000Z", pending_impact_count: 0,
    dependency_facts: [], plan_version: null, has_closure: false,
  };
  const value = leaderWorkTaskFromRow(row as never, now);
  assert.equal(value.latestProgress?.sequence, 41);
  assert.equal(value.latestProgress?.eventName, "交付已登记");
  assert.equal(value.latestProgress?.changedAt, "2026-10-28T02:05:00.000Z");
  assert.notEqual(value.latestProgress?.changedAt, value.dates.businessChangedAt);
});

test("a failed Run from an earlier Task revision does not mark the new revision as current work", async () => {
  const fixture = await seedProject();
  const sessionId = randomUUID(), runId = randomUUID();
  await uow.transaction(fixture.project.id, async tx => {
    await tx.insertRuntimeSession({ projectId: fixture.project.id, id: sessionId, roleId: actor,
      cwd: "/tmp/leader-work", authorizationScope: "project", model: null, sandbox: "danger-full-access",
      approvalPolicy: "never", state: "ready", version: 1, nativeThreadId: `thread-${sessionId}`,
      nativeSessionId: `native-${sessionId}`, operationId: randomUUID(), actorId: actor, createdAt: now, updatedAt: now });
    await tx.insertRuntimeRun({ projectId: fixture.project.id, id: runId, taskId: fixture.prerequisite.head.id,
      taskRevisionId: fixture.prerequisite.revision.id, basisSetId: fixture.prerequisite.basis.id, sessionId,
      operationId: randomUUID(), input: "older fixed work", inputHash: hash("older fixed work"), state: "failed",
      version: 1, nativeTurnId: null, interruptRequested: false, resultSummary: "Old revision failed",
      actorId: actor, createdAt: now, updatedAt: now });
  });
  const workflow = new WorkflowService({ uow, clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash } });
  const who = { actorId: actor, projectIds: [fixture.project.id],
    permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  const reopened = await workflow.execute(who, { type: "task.reopen", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: 1,
    reason: "Open a corrected revision" });
  assert.equal(reopened.status, "applied", JSON.stringify(reopened));
  const page = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const task = page.items.find(item => item.taskId === fixture.prerequisite.head.id)!;
  assert.notEqual(task.currentRevisionId, fixture.prerequisite.revision.id);
  assert.equal(task.latestRun, null);
  assert.equal(task.phase, "unassigned");
});

test("closure may advance the Task revision without hiding the Delivery it accepted", async () => {
  const fixture = await seedProject();
  const workflow = new WorkflowService({ uow, clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash } });
  const who = { actorId: actor, projectIds: [fixture.project.id],
    permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  const sessionId = randomUUID(), runId = randomUUID();
  await uow.transaction(fixture.project.id, async tx => {
    await tx.insertRuntimeSession({ projectId: fixture.project.id, id: sessionId, roleId: actor,
      cwd: "/tmp/leader-work", authorizationScope: "project", model: null, sandbox: "danger-full-access",
      approvalPolicy: "never", state: "ready", version: 1, nativeThreadId: `thread-${sessionId}`,
      nativeSessionId: `native-${sessionId}`, operationId: randomUUID(), actorId: actor, createdAt: now, updatedAt: now });
    await tx.insertRuntimeRun({ projectId: fixture.project.id, id: runId, taskId: fixture.prerequisite.head.id,
      taskRevisionId: fixture.prerequisite.revision.id, basisSetId: fixture.prerequisite.basis.id, sessionId,
      operationId: randomUUID(), input: "accepted work", inputHash: hash("accepted work"), state: "completed",
      version: 1, nativeTurnId: `turn-${runId}`, interruptRequested: false,
      resultSummary: "The fixed work completed", actorId: actor, createdAt: now, updatedAt: now });
  });
  const delivered = await workflow.execute(who, { type: "delivery.record", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: 1,
    runId,
    artifactRef: "https://example.test/accepted", artifactRevision: "accepted-v1",
    contentHash: hash("accepted"), technicalResult: "passed", technicalEvidence: "All checks passed",
    reason: "Reviewed delivery" });
  assert.equal(delivered.status, "applied", JSON.stringify(delivered));
  const deliveryId = delivered.status === "applied" ? delivered.revisionId ?? "" : "";
  const deliveryVersion = delivered.status === "applied" ? delivered.version ?? 2 : 2;
  const deliveredTaskRevisionId = (await uow.read(fixture.project.id,
    reader => reader.getTask(fixture.prerequisite.head.id)))!.currentRevisionId;
  const storedDelivery = (await uow.read(fixture.project.id,
    reader => reader.listDeliveries(fixture.prerequisite.head.id))).at(-1)!;
  assert.equal(storedDelivery.taskRevisionId, deliveredTaskRevisionId);
  assert.equal(storedDelivery.runId, runId);
  const awaiting = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const deliveredTask = awaiting.items.find(item => item.taskId === fixture.prerequisite.head.id)!;
  assert.equal(deliveredTask.phase, "awaiting_acceptance");
  assert.equal(deliveredTask.latestRun?.runId, runId,
    "Delivery advancement keeps its accepted source Run associated");
  const closedResult = await workflow.execute(who, { type: "task.close", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: deliveryVersion,
    deliveryId, acceptanceResult: "met", acceptanceEvidence: "Independent acceptance passed",
    reason: "Close with the accepted delivery" });
  assert.equal(closedResult.status, "applied", JSON.stringify(closedResult));
  const page = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10, includeClosed: true });
  const closed = page.items.find(item => item.taskId === fixture.prerequisite.head.id)!;
  assert.equal(closed.phase, "closed");
  assert.equal(closed.delivery?.deliveryId, deliveryId);
  assert.equal(closed.delivery?.taskRevisionId, deliveredTaskRevisionId);
  assert.equal(closed.latestRun?.runId, runId);
  assert.notEqual(closed.currentRevisionId, deliveredTaskRevisionId);

  const reopened = await workflow.execute(who, { type: "task.reopen", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: closedResult.version!,
    reason: "Start a distinct reporting cycle" });
  assert.equal(reopened.status, "applied", JSON.stringify(reopened));
  const afterReopen = await readLeaderWorkTasks(pool, fixture.project.id,
    { view: "tasks", limit: 10, includeClosed: true });
  const nextCycle = afterReopen.items.find(item => item.taskId === fixture.prerequisite.head.id)!;
  assert.equal(nextCycle.phase, "unassigned");
  assert.equal(nextCycle.delivery, null, "the previous closure cannot attach its Delivery to the new cycle");
  assert.equal(nextCycle.latestRun, null, "the accepted Run belongs to the completed cycle");
  assert.equal(nextCycle.dates.completedAt, null);
  assert.equal(nextCycle.timing.rounds.length, 2,
    "same timestamp closure and reopen still form separate sourced rounds");

  const updated = await workflow.execute(who, { type: "task.update", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: reopened.version!,
    title: fixture.prerequisite.head.title, content: "# Corrected cycle\n\nUse the new accepted checks.",
    acceptance: fixture.prerequisite.head.acceptance, owner: fixture.prerequisite.head.owner,
    reason: "Clarify the next cycle" });
  assert.equal(updated.status, "applied", JSON.stringify(updated));
  const started = await workflow.execute(who, { type: "task.start", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: updated.version!,
    basis: [], reason: "Begin the next cycle" });
  assert.equal(started.status, "applied", JSON.stringify(started));
  const afterStart = await readLeaderWorkTasks(pool, fixture.project.id,
    { view: "tasks", limit: 10, includeClosed: true });
  const activeCycle = afterStart.items.find(item => item.taskId === fixture.prerequisite.head.id)!;
  assert.equal(activeCycle.phase, "ready");
  assert.equal(activeCycle.delivery, null);
  assert.equal(activeCycle.latestRun, null);
  assert.notEqual(activeCycle.currentRevisionId, nextCycle.currentRevisionId);
});

test("a new Run after an attributed Delivery remains the current attempt", async () => {
  const fixture = await seedProject();
  const sessionId = randomUUID(), oldRunId = randomUUID(), newRunId = randomUUID();
  await uow.transaction(fixture.project.id, async tx => {
    await tx.insertRuntimeSession({ projectId: fixture.project.id, id: sessionId, roleId: actor,
      cwd: "/tmp/leader-work", authorizationScope: "project", model: null, sandbox: "danger-full-access",
      approvalPolicy: "never", state: "ready", version: 1, nativeThreadId: `thread-${sessionId}`,
      nativeSessionId: `native-${sessionId}`, operationId: randomUUID(), actorId: actor, createdAt: now, updatedAt: now });
    await tx.insertRuntimeRun({ projectId: fixture.project.id, id: oldRunId,
      taskId: fixture.prerequisite.head.id, taskRevisionId: fixture.prerequisite.revision.id,
      basisSetId: fixture.prerequisite.basis.id, sessionId, operationId: randomUUID(), input: "first attempt",
      inputHash: hash("first attempt"), state: "completed", version: 1,
      nativeTurnId: `turn-${oldRunId}`, interruptRequested: false, resultSummary: "First completed",
      actorId: actor, createdAt: now, updatedAt: now });
  });
  const workflow = new WorkflowService({ uow, clock: { now: () => now }, ids: { next: randomUUID },
    hasher: { hash } });
  const who = { actorId: actor, projectIds: [fixture.project.id],
    permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  const delivered = await workflow.execute(who, { type: "delivery.record", projectId: fixture.project.id,
    operationId: randomUUID(), taskId: fixture.prerequisite.head.id, expectedVersion: 1,
    runId: oldRunId, artifactRef: "fixture://first", artifactRevision: "v1", contentHash: hash("first"),
    technicalResult: "passed", technicalEvidence: "First result", reason: "Record first attempt" });
  assert.equal(delivered.status, "applied", JSON.stringify(delivered));
  const current = (await pool.query(`SELECT t.current_revision_id,r.basis_set_id FROM task t
    JOIN task_revision r ON r.project_id=t.project_id AND r.revision_id=t.current_revision_id
    WHERE t.project_id=$1 AND t.task_id=$2`, [fixture.project.id, fixture.prerequisite.head.id])).rows[0];
  await pool.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,
    session_id,operation_id,input,input_hash,state,version,native_turn_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'second attempt',$8,'completed',1,$9,$10,
      '2026-10-28T01:00:00Z','2026-10-28T01:30:00Z')`,
    [fixture.project.id,newRunId,fixture.prerequisite.head.id,current.current_revision_id,
      current.basis_set_id,sessionId,randomUUID(),hash("second attempt"),`turn-${newRunId}`,actor]);
  const projected = await readLeaderWorkTask(pool, fixture.project.id, fixture.prerequisite.head.id);
  assert.equal(projected?.latestRun?.runId, newRunId);
  assert.equal(projected?.phase, "awaiting_delivery");
  assert.equal(projected?.timing.current.stage, "awaiting_submission");
  assert.equal(projected?.timing.current.source?.id, newRunId);
  assert.equal(projected?.timing.executionActivity, null);
  const nativeAt = "2026-10-28T01:20:00Z", observedAt = "2026-10-28T01:21:00Z";
  const source = (runId: string) => ({ currentTurn: { id: `turn-${runId}`,
    source: { kind: "run", taskId: fixture.prerequisite.head.id, runId } } });
  await pool.query(`INSERT INTO session_native_observation(project_id,session_id,thread_id,connection_id,
    version,observed_at,last_event_at,freshness,projection)
    VALUES($1,$2,$3,$4,1,$5,$6,'live',$7::jsonb)`, [fixture.project.id, sessionId,
      `thread-${sessionId}`, randomUUID(), observedAt, nativeAt, JSON.stringify(source(oldRunId))]);
  assert.equal((await readLeaderWorkTask(pool, fixture.project.id,
    fixture.prerequisite.head.id))?.timing.executionActivity, null,
  "the same Session's older Run must not refresh the new attempt");
  await pool.query(`UPDATE session_native_observation SET version=2,projection=$3::jsonb
    WHERE project_id=$1 AND session_id=$2`, [fixture.project.id, sessionId, JSON.stringify(source(newRunId))]);
  const active = await readLeaderWorkTask(pool, fixture.project.id, fixture.prerequisite.head.id);
  assert.equal(active?.timing.executionActivity?.runId, newRunId);
  assert.equal(active?.timing.executionActivity?.at, "2026-10-28T01:20:00.000Z");
  assert.equal(active?.timing.executionActivity?.observedAt, "2026-10-28T01:21:00.000Z");
  assert.equal(active?.timing.executionActivity?.freshness, "live");
});

test("publication stage requires a structured handoff and publication evidence", async () => {
  const fixture = await seedProject();
  const handoff = { recipient: "release-maintainer", artifactRef: "fixture://release",
    note: "Ready for release", readyForPublicationAt: "2026-10-28T04:00:00Z" };
  const insert = `INSERT INTO task_attention_follow_up_revision(project_id,task_id,task_revision_id,
    version,decision,action_taken,release_handoff,publication,actor_id,reason,created_at)
    VALUES($1,$2,$3,$4,'waiting','Publish after use',$5::jsonb,$6::jsonb,$7,'Explicit handoff',$8)`;
  await pool.query(`INSERT INTO task_attention_follow_up(project_id,task_id,task_revision_id,version,
    decision,action_taken,release_handoff,actor_id,reason,updated_at)
    VALUES($1,$2,$3,1,'waiting','Publish after use',$4::jsonb,$5,'Explicit handoff',$6)`,
    [fixture.project.id, fixture.prerequisite.head.id, fixture.prerequisite.revision.id,
      JSON.stringify(handoff), actor, handoff.readyForPublicationAt]);
  await pool.query(insert, [fixture.project.id, fixture.prerequisite.head.id,
    fixture.prerequisite.revision.id, 1, JSON.stringify(handoff), null, actor, handoff.readyForPublicationAt]);
  const ready = await readLeaderWorkTask(pool, fixture.project.id, fixture.prerequisite.head.id);
  assert.equal(ready?.timing.current.stage, "awaiting_publication");
  assert.equal(ready?.timing.current.startedAt, "2026-10-28T04:00:00.000Z");
  assert.deepEqual(ready?.timing.current.waitingFor, { kind: "publisher", id: "release-maintainer" });
  assert.deepEqual(ready?.timing.publication, { at: null, source: "unknown" });
  const publication = { publishedAt: "2026-10-28T05:00:00Z", publicationRef: "fixture://published" };
  await pool.query(`UPDATE task_attention_follow_up SET version=2,publication=$3::jsonb
    WHERE project_id=$1 AND task_id=$2`, [fixture.project.id, fixture.prerequisite.head.id, JSON.stringify(publication)]);
  await pool.query(insert, [fixture.project.id, fixture.prerequisite.head.id,
    fixture.prerequisite.revision.id, 2, JSON.stringify(handoff), JSON.stringify(publication), actor,
    publication.publishedAt]);
  const published = await readLeaderWorkTask(pool, fixture.project.id, fixture.prerequisite.head.id);
  assert.deepEqual(published?.timing.publication,
    { at: "2026-10-28T05:00:00.000Z", source: "explicit" });
  assert.equal(published?.timing.latestEffectiveProgress?.kind, "publication_published");
  assert.equal(published?.timing.current.stage, "unknown",
    "publication alone does not establish Delivery acceptance or Task closure");
});

test("current publication responsibility follows the latest handoff even when its ready time is older", async () => {
  const fixture = await seedProject();
  const taskId = fixture.prerequisite.head.id;
  const revisionId = fixture.prerequisite.revision.id;
  const first = { recipient: "publisher-a", artifactRef: "fixture://artifact-a",
    note: "First", readyForPublicationAt: "2026-10-28T10:00:00Z" };
  const next = { recipient: "publisher-b", artifactRef: "fixture://artifact-b",
    note: "Correction", readyForPublicationAt: "2026-10-28T09:00:00Z" };
  await pool.query(`INSERT INTO task_attention_follow_up(project_id,task_id,task_revision_id,version,
    decision,action_taken,release_handoff,actor_id,reason,updated_at)
    VALUES($1,$2,$3,1,'waiting','Assign publisher',$4::jsonb,$5,'First handoff',$6)`,
    [fixture.project.id, taskId, revisionId, JSON.stringify(first), actor, "2026-10-28T10:00:00Z"]);
  for (const [version, handoff, at] of [[1, first, "2026-10-28T10:00:00Z"],
    [2, next, "2026-10-28T11:00:00Z"]] as const)
    await pool.query(`INSERT INTO task_attention_follow_up_revision(project_id,task_id,task_revision_id,
      version,decision,action_taken,release_handoff,actor_id,reason,created_at)
      VALUES($1,$2,$3,$4,'waiting','Assign publisher',$5::jsonb,$6,'Handoff',$7)`,
      [fixture.project.id, taskId, revisionId, version, JSON.stringify(handoff), actor, at]);
  await pool.query(`UPDATE task_attention_follow_up SET version=2,release_handoff=$3::jsonb,
    updated_at='2026-10-28T11:00:00Z' WHERE project_id=$1 AND task_id=$2`,
    [fixture.project.id, taskId, JSON.stringify(next)]);
  const current = await readLeaderWorkTask(pool, fixture.project.id, taskId);
  assert.equal(current?.timing.current.stage, "awaiting_publication");
  assert.deepEqual(current?.timing.current.source, {kind:"release_handoff",id:next.artifactRef});
  assert.deepEqual(current?.timing.current.waitingFor, {kind:"publisher",id:next.recipient});
  assert.equal(current?.timing.current.startedAt, "2026-10-28T11:00:00.000Z");
});

test("ordinary submission changes advance the persisted Leader cursor", async () => {
  const fixture = await seedProject();
  const sessionId = randomUUID(), runId = randomUUID(), submissionId = randomUUID();
  await uow.transaction(fixture.project.id, async tx => {
    await tx.insertRuntimeSession({ projectId: fixture.project.id, id: sessionId, roleId: actor,
      cwd: "/tmp/leader-work", authorizationScope: "project", model: null, sandbox: "danger-full-access",
      approvalPolicy: "never", state: "ready", version: 1, nativeThreadId: `thread-${sessionId}`,
      nativeSessionId: `native-${sessionId}`, operationId: randomUUID(), actorId: actor, createdAt: now, updatedAt: now });
    await tx.insertRuntimeRun({ projectId: fixture.project.id, id: runId,
      taskId: fixture.prerequisite.head.id, taskRevisionId: fixture.prerequisite.revision.id,
      basisSetId: fixture.prerequisite.basis.id, sessionId, operationId: randomUUID(), input: "submitted work",
      inputHash: hash("submitted work"), state: "completed", version: 1, nativeTurnId: `turn-${runId}`,
      interruptRequested: false, resultSummary: "Done", actorId: actor, createdAt: now, updatedAt: now });
  });
  const before = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const intent = { artifactRef: "fixture://submitted", artifactRevision: "v1", contentHash: hash("artifact"),
    technicalResult: "passed", technicalEvidence: "Checks", reason: "Submitted" };
  await pool.query(`INSERT INTO ordinary_run_submission(project_id,submission_id,run_id,task_id,
    session_id,task_revision_id,run_input_hash,operation_id,command_hash,delivery_operation_id,
    delivery_intent,submitted_by,state,version,created_at_utc,updated_at_utc)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,'submitted',1,$13,$13)`,
    [fixture.project.id, submissionId, runId, fixture.prerequisite.head.id, sessionId,
      fixture.prerequisite.revision.id, hash("submitted work"), randomUUID(), hash("submission command"),
      randomUUID(), JSON.stringify(intent), actor, now]);
  const after = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  const beforeTask = before.items.find(item => item.taskId === fixture.prerequisite.head.id)!;
  const afterTask = after.items.find(item => item.taskId === fixture.prerequisite.head.id)!;
  assert.ok(after.changeSequence > before.changeSequence);
  assert.ok(afterTask.workChangeSequence > beforeTask.workChangeSequence);
  assert.equal(afterTask.latestProgress?.entityKind, "submission");
  assert.equal(afterTask.timing.current.stage, "awaiting_delivery");
  assert.equal(afterTask.timing.current.source?.id, submissionId);
  assert.equal(afterTask.timing.latestEffectiveProgress?.kind, "submission");
  await pool.query(`UPDATE ordinary_run_submission SET state='blocked',version=2,
    reason='Seal preflight needs review',updated_at_utc='2026-10-28T00:10:00Z'
    WHERE project_id=$1 AND run_id=$2`, [fixture.project.id, runId]);
  const blocked = await readLeaderWorkTasks(pool, fixture.project.id, { view: "tasks", limit: 10 });
  assert.ok(blocked.changeSequence > after.changeSequence);
  assert.equal(blocked.items.find(item => item.taskId === fixture.prerequisite.head.id)?.latestProgress?.entityKind,
    "submission");
});

test("the SQL timing query keeps four reserved Runs through their automatic assignment revisions", async () => {
  const fixture = await seedProject();
  const projectId = fixture.project.id, taskId = fixture.prerequisite.head.id;
  const sessionId = randomUUID();
  const target = { kind: "owned" as const, sessionId };
  const clockAt = (minute: number) => new Date(Date.parse("2026-10-28T01:00:00Z") + minute * 60_000).toISOString();
  let clock = clockAt(0);
  const workflow = new WorkflowService({ uow, clock: { now: () => clock }, ids: { next: randomUUID },
    hasher: { hash } });
  const who = { actorId: actor, projectIds: [projectId],
    permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  await uow.transaction(projectId, async tx => {
    await tx.insertRuntimeSession({ projectId, id: sessionId, roleId: actor,
      cwd: "/tmp/leader-work", authorizationScope: "project", model: null, sandbox: "danger-full-access",
      approvalPolicy: "never", state: "ready", version: 1, nativeThreadId: `thread-${sessionId}`,
      nativeSessionId: `native-${sessionId}`, operationId: randomUUID(), actorId: actor,
      createdAt: clock, updatedAt: clock });
    await tx.sessionAssignments!.saveTaskSessionAssignment({ projectId, taskId, version: 1,
      taskRevisionId: fixture.prerequisite.revision.id, target, recipientActorId: actor,
      state: "assigned", ack: null, actorId: actor, reason: "Assign this Task", updatedAt: clock }, 0);
  });
  const rounds: Array<{ runId: string; submissionId: string; deliveryId: string;
    submittedAt: string; terminalAt: string }> = [];
  let taskVersion = 1, assignmentVersion = 1;
  for (let round = 0; round < 4; round++) {
    const base = round * 20, runId = randomUUID(), submissionId = randomUUID(), deliveryId = randomUUID();
    clock = clockAt(base + 1);
    const revisionId = randomUUID(), basisSetId = randomUUID(), reserveOperationId = randomUUID();
    // Reproduce reserveRuntime's persisted transaction shape, including trigger sequence.
    await uow.transaction(projectId, async tx => {
      const head = (await tx.getTask(taskId))!;
      const previous = (await tx.getTaskRevision(taskId, head.currentRevisionId))!;
      const assignment = (await tx.sessionAssignments!.getTaskSessionAssignment(taskId))!;
      await tx.insertTaskRevision({ ...previous, id: revisionId, version: head.version + 1,
        basisSetId, state: "in_progress", reason: "Runtime dispatch reserved", createdAt: clock });
      await tx.insertSealedBasisSet({ ...fixture.prerequisite.basis, id: basisSetId,
        taskRevisionId: revisionId });
      await tx.updateTask({ ...head, version: head.version + 1,
        currentRevisionId: revisionId }, head.version);
      await tx.insertRuntimeRun({ projectId, id: runId, taskId, taskRevisionId: revisionId,
        basisSetId, sessionId, operationId: reserveOperationId, input: `Fixed attempt ${round + 1}`,
        inputHash: hash(`Fixed attempt ${round + 1}`), state: "requested", version: 1,
        nativeTurnId: null, interruptRequested: false, resultSummary: null, actorId: actor,
        createdAt: clock, updatedAt: clock });
      await tx.sessionAssignments!.saveTaskSessionAssignment({ ...assignment,
        version: assignment.version + 1, taskRevisionId: revisionId, state: "assigned", ack: null,
        reason: "Runtime dispatch reserved with unchanged Task input", updatedAt: clock }, assignment.version);
      await tx.insertOperation({ projectId, id: reserveOperationId, actorId: actor,
        commandHash: hash(`reserve-${round}`), commandType: "runtime.run.reserve",
        result: { status: "applied", operationId: reserveOperationId, entityId: runId,
          version: 1, revisionId }, createdAt: clock });
      for (const [kind, entityId, version] of [
        ["task.assignment.set", taskId, assignment.version + 1],
        ["runtime.run.requested", runId, 1],
      ] as const) await tx.appendOutbox({ projectId, id: randomUUID(), operationId: reserveOperationId,
        effectKey: `${projectId}:${kind}:${entityId}`, kind, entityId, version, createdAt: clock });
    });
    taskVersion++;
    assignmentVersion++;
    const auto = await pool.query(`SELECT a.updated_at,r.created_at,ac.sequence AS assignment_sequence,
      rc.sequence AS run_sequence,op.command_type FROM task_session_assignment_revision a
      JOIN runtime_run r ON r.project_id=a.project_id AND r.task_id=a.task_id
        AND r.task_revision_id=a.task_revision_id AND r.session_id=a.target_id
      JOIN leader_work_change ac ON ac.project_id=a.project_id AND ac.task_id=a.task_id
        AND ac.entity_kind='assignment' AND ac.version=a.version
      JOIN leader_work_change rc ON rc.project_id=r.project_id AND rc.task_id=r.task_id
        AND rc.entity_kind='run' AND rc.entity_id=r.run_id AND rc.version=1
      JOIN operation_journal op ON op.project_id=r.project_id AND op.operation_id=r.operation_id
      JOIN outbox_event ae ON ae.project_id=op.project_id AND ae.operation_id=op.operation_id
        AND ae.kind='task.assignment.set' AND ae.entity_id=a.task_id AND ae.version=a.version
      JOIN outbox_event re ON re.project_id=op.project_id AND re.operation_id=op.operation_id
        AND re.kind='runtime.run.requested' AND re.entity_id=r.run_id AND re.version=1
      WHERE a.project_id=$1 AND a.task_id=$2 AND a.version=$3`, [projectId, taskId, assignmentVersion]);
    assert.equal(auto.rows[0]?.updated_at?.toISOString(), auto.rows[0]?.created_at?.toISOString());
    assert.equal(Number(auto.rows[0]?.assignment_sequence), Number(auto.rows[0]?.run_sequence) + 1);
    assert.equal(auto.rows[0]?.command_type, "runtime.run.reserve");
    const boundAt = clockAt(base + 2), submittedAt = clockAt(base + 4), terminalAt = clockAt(base + 5);
    await pool.query(`INSERT INTO runtime_record_event(project_id,event_id,run_id,session_id,kind,detail,
      native_turn_id,actor_id,created_at) VALUES($1,$2,$3,$4,'run.bound','Native Turn bound',$5,$6,$7)`,
      [projectId,randomUUID(),runId,sessionId,`turn-${runId}`,actor,boundAt]);
    clock = clockAt(base + 3);
    const ack = await workflow.execute(who, { type: "task.assignment.acknowledge", projectId,
      operationId: randomUUID(), taskId, expectedVersion: assignmentVersion,
      expectedTaskVersion: taskVersion, evidence: "Accepted fixed Run" });
    assert.equal(ack.status, "applied", JSON.stringify(ack));
    assignmentVersion++;
    await pool.query(`INSERT INTO ordinary_run_submission(project_id,submission_id,run_id,task_id,
      session_id,task_revision_id,run_input_hash,operation_id,command_hash,delivery_operation_id,
      delivery_intent,submitted_by,state,version,created_at_utc,updated_at_utc)
      SELECT project_id,$2,run_id,task_id,session_id,task_revision_id,input_hash,$3,$4,$5,
      $6::jsonb,$7,'submitted',1,$8,$8 FROM runtime_run WHERE project_id=$1 AND run_id=$9`,
      [projectId,submissionId,randomUUID(),hash(`command-${round}`),randomUUID(),
        JSON.stringify({artifactRef:"fixture://timing",artifactRevision:"v1",contentHash:hash("artifact"),
          technicalResult:"passed",technicalEvidence:"Fixture",reason:"Fixture"}),actor,submittedAt,runId]);
    await pool.query(`UPDATE runtime_run SET state='completed',native_turn_id=$3,version=2,updated_at=$4
      WHERE project_id=$1 AND run_id=$2`, [projectId,runId,`turn-${runId}`,terminalAt]);
    await pool.query(`INSERT INTO runtime_record_event(project_id,event_id,run_id,session_id,kind,detail,
      native_turn_id,actor_id,created_at) VALUES($1,$2,$3,$4,'run.status','completed after submission',$5,$6,$7)`,
      [projectId,randomUUID(),runId,sessionId,`turn-${runId}`,actor,terminalAt]);
    await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,
      artifact_revision,content_hash,technical_result,technical_evidence,reason,actor_id,created_at,run_id)
      VALUES($1,$2,$3,$4,'fixture://timing','v1',$5,'passed','Fixture','Fixture',$6,$7,$8)`,
      [projectId,deliveryId,taskId,revisionId,hash("artifact"),actor,clockAt(base + 6),runId]);
    rounds.push({runId,submissionId,deliveryId,submittedAt,terminalAt});
    if (round < 3) {
      clock = clockAt(base + 19);
      await uow.transaction(projectId, async tx => {
        const previous = (await tx.sessionAssignments!.getTaskSessionAssignment(taskId))!;
        const operationId = randomUUID();
        await tx.sessionAssignments!.saveTaskSessionAssignment({ ...previous,
          version: previous.version + 1, state: "assigned", ack: null,
          reason: "Distinct later assignment after completed Run", updatedAt: clock }, previous.version);
        await tx.insertOperation({ projectId, id: operationId, actorId: actor,
          commandHash: hash(`reassign-${round}`), commandType: "task.assignment.set",
          result: { status: "applied", operationId, entityId: taskId, version: previous.version + 1 },
          createdAt: clock });
        await tx.appendOutbox({ projectId, id: randomUUID(), operationId,
          effectKey: `${projectId}:task.assignment.set:${taskId}`, kind: "task.assignment.set",
          entityId: taskId, version: previous.version + 1, createdAt: clock });
      });
      assignmentVersion++;
    }
  }
  const value = await readLeaderWorkTask(pool, projectId, taskId, clockAt(85));
  assert.equal(value?.phase, "awaiting_acceptance");
  assert.equal(value?.timing.current.stage, "awaiting_acceptance");
  for (const round of rounds) {
    const intervals = value!.timing.rounds.flatMap(item => item.intervals);
    assert.equal(intervals.find(item => item.stage === "running" && item.source?.id === round.runId)?.endedAt,
      round.submittedAt);
    assert.equal(intervals.find(item => item.stage === "awaiting_delivery" && item.source?.id === round.submissionId)?.endedAt,
      clockAt(rounds.indexOf(round) * 20 + 6));
    assert.ok(!intervals.some(item => item.stage === "awaiting_run" && item.startedAt === clockAt(rounds.indexOf(round) * 20 + 3)));
    assert.ok(!intervals.some(item => item.stage === "awaiting_submission" && item.startedAt === round.terminalAt));
  }
  for (let round = 0; round < 3; round++) {
    const laterAssignmentAt = clockAt(round * 20 + 19);
    assert.ok(value!.timing.rounds.flatMap(item => item.intervals).some(item =>
      item.stage === "awaiting_ack" && item.startedAt === laterAssignmentAt),
    "a distinct assignment after a completed Run must still create a new waiting interval");
  }
  assert.deepEqual(value?.timing.current.waitingFor, { kind: "role", id: actor });
  assert.equal(value?.timing.latestEffectiveProgress?.sourceId, rounds.at(-1)?.deliveryId);
});

test("only a current assignment gives the executor responsibility, and waiting restarts when the Task changes", async () => {
  const fixture = await seedProject();
  const projectId = fixture.project.id, taskId = fixture.prerequisite.head.id, assignedRevision = fixture.prerequisite.revision.id;
  const sessionId = randomUUID();
  const revisedAt = "2026-10-28T01:00:00.000Z";
  const observedAt = "2026-10-28T01:20:00.000Z";
  await uow.transaction(projectId, async tx => {
    await tx.insertRuntimeSession({ projectId, id: sessionId, roleId: actor,
      cwd: "/tmp/leader-work", authorizationScope: "project", model: null, sandbox: "danger-full-access",
      approvalPolicy: "never", state: "ready", version: 1, nativeThreadId: `thread-${sessionId}`,
      nativeSessionId: `native-${sessionId}`, operationId: randomUUID(), actorId: actor, createdAt: now, updatedAt: now });
    await tx.sessionAssignments!.saveTaskSessionAssignment({ projectId, taskId, version: 1, taskRevisionId: assignedRevision,
      target: { kind: "owned", sessionId }, recipientActorId: actor, state: "assigned", ack: null, actorId: actor,
      reason: "Assign this Task", updatedAt: now }, 0);
  });
  const before = await readLeaderWorkTask(pool, projectId, taskId);
  assert.equal(before?.assignment?.taskRevisionId, assignedRevision);
  assert.equal(before?.currentRevisionId, assignedRevision);
  assert.equal(before?.phase, "awaiting_assignment");
  assert.equal(before?.responsible.id, sessionId);
  assert.equal(before?.timing.current.startedAt, now);

  // A new Task revision without a new assignment.
  const nextRevision = randomUUID(), nextBasis = randomUUID();
  await uow.transaction(projectId, async tx => {
    const head = (await tx.getTask(taskId))!;
    const previous = (await tx.getTaskRevision(taskId, head.currentRevisionId))!;
    await tx.insertTaskRevision({ ...previous, id: nextRevision, version: 2, basisSetId: nextBasis, reason: "revised",
      createdAt: revisedAt });
    await tx.insertSealedBasisSet({ ...fixture.prerequisite.basis, taskRevisionId: nextRevision, id: nextBasis });
    await tx.updateTask({ ...head, version: 2, currentRevisionId: nextRevision }, 1);
  });
  const after = await readLeaderWorkTask(pool, projectId, taskId, observedAt);
  assert.equal(after?.currentRevisionId, nextRevision);
  assert.equal(after?.assignment?.state, "assigned");
  assert.equal(after?.assignment?.taskRevisionId, assignedRevision, "the assignment's own fixed revision, not the Task's");
  assert.notEqual(after?.assignment?.taskRevisionId, after?.currentRevisionId);
  assert.equal(after?.phase, "unassigned");
  assert.deepEqual(after?.responsible, { kind: "role", id: actor, label: `负责 Role ${actor}` });
  assert.deepEqual(after?.timing.current, { stage: "unassigned", startedAt: revisedAt, endedAt: null,
    source: { kind: "task_revision", id: nextRevision }, waitingFor: { kind: "role", id: actor }, elapsedMs: 20 * 60_000 });
  assert.ok(after?.timing.rounds[0]?.intervals.some(interval =>
    interval.stage === "awaiting_ack" && interval.startedAt === now && interval.endedAt === revisedAt),
  "the previous wait stays in history and ends with the revision");
  const page = await readLeaderWorkTasks(pool, projectId, { view: "tasks", limit: 50, taskId }, observedAt);
  assert.deepEqual(page.items[0], after, "the list and detail share the same phase, responsibility and clock");
  assert.equal(page.counts.unassigned, 1);
  assert.equal(page.counts.awaiting_assignment, 0);

  await uow.transaction(projectId, async tx => tx.sessionAssignments!.saveTaskSessionAssignment({
    projectId, taskId, version: 2, taskRevisionId: nextRevision,
    target: { kind: "owned", sessionId }, recipientActorId: actor, state: "assigned", ack: null, actorId: actor,
    reason: "Assign the current version", updatedAt: "2026-10-28T01:15:00.000Z",
  }, 1));
  const assigned = await readLeaderWorkTask(pool, projectId, taskId, observedAt);
  assert.equal(assigned?.phase, "awaiting_assignment");
  assert.equal(assigned?.responsible.id, sessionId);
  assert.equal(assigned?.timing.current.elapsedMs, 5 * 60_000);
  assert.equal(assigned?.assignment?.taskRevisionId, nextRevision);

  const acknowledgedAt = "2026-10-28T01:18:00.000Z";
  await uow.transaction(projectId, async tx => tx.sessionAssignments!.saveTaskSessionAssignment({
    projectId, taskId, version: 3, taskRevisionId: nextRevision,
    target: { kind: "owned", sessionId }, recipientActorId: actor, state: "accepted", actorId: actor,
    ack: { method: "direct", actorId: actor, observerActorId: actor, evidence: "Accepted", sourceRef: null, at: acknowledgedAt },
    reason: "Accepted this version", updatedAt: acknowledgedAt,
  }, 2));
  const accepted = await readLeaderWorkTask(pool, projectId, taskId, observedAt);
  assert.equal(accepted?.phase, "ready");
  assert.equal(accepted?.responsible.id, sessionId);
  assert.equal(accepted?.timing.current.elapsedMs, 2 * 60_000);
});

test("the Leader index can page beyond the former 5000-row ceiling", async () => {
  const projectId = randomUUID(), count = 5_001;
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Large Leader index',$2)",
    [projectId, now]);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,
      adopted_revision_id,kind,status)
      SELECT $1,md5('bulk-document-'||g)::uuid,'Bulk Task '||g,1,md5('bulk-document-revision-'||g)::uuid,
        NULL,'task','draft'
      FROM generate_series(1,$2) g`, [projectId, count]);
    await client.query(`INSERT INTO document_revision(project_id,document_id,revision_id,body,format,
      content_hash,author,created_at,previous_revision_id,reason)
      SELECT $1,md5('bulk-document-'||g)::uuid,md5('bulk-document-revision-'||g)::uuid,
        '# Bulk Task '||g,'markdown',repeat('a',64),$3,$4,NULL,'bulk fixture'
      FROM generate_series(1,$2) g`, [projectId, count, actor, now]);
    await client.query(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,
      owner,state,kind,content_document_id,content_revision_id)
      SELECT $1,md5('bulk-task-'||g)::uuid,1,md5('bulk-task-revision-'||g)::uuid,
        'Bulk Task '||g,'Visible acceptance',$3,'todo','implementation',
        md5('bulk-document-'||g)::uuid,md5('bulk-document-revision-'||g)::uuid
      FROM generate_series(1,$2) g`, [projectId, count, actor]);
    await client.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,
      owner,state,kind,content_document_id,content_revision_id,basis_set_id,actor_id,reason,created_at)
      SELECT $1,md5('bulk-task-'||g)::uuid,md5('bulk-task-revision-'||g)::uuid,1,
        'Bulk Task '||g,'Visible acceptance',$3,'todo','implementation',
        md5('bulk-document-'||g)::uuid,md5('bulk-document-revision-'||g)::uuid,NULL,$3,'bulk fixture',$4
      FROM generate_series(1,$2) g`, [projectId, count, actor, now]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  let cursor: string | undefined, pages = 0;
  const ids = new Set<string>();
  const pageMs: number[] = [], startedPaging = Date.now();
  do {
    const startedPage = Date.now();
    const page = await readLeaderWorkTasks(pool, projectId,
      { view: "tasks", limit: 100, ...(cursor ? { cursor } : {}) });
    assert.equal(page.partial, false);
    assert.equal(page.total, count);
    assert.equal(page.counts.unassigned, count);
    assert.ok(page.items.length <= 100);
    for (const item of page.items) ids.add(item.taskId);
    cursor = page.nextCursor ?? undefined;
    pages++;
    pageMs.push(Date.now() - startedPage);
  } while (cursor);
  assert.equal(ids.size, count);
  assert.equal(pages, 51);
  await explainSlowPaging(Date.now() - startedPaging, pageMs);
});

// The very slow and the stopped CI runs of this test (page 0 alone 350-540 s, or past the 600 s limit, while the other 50 pages
// took under a second each) were page 0 planned without statistics for the rows just inserted: it read the whole project once
// per Task. work-index.ts now asks for those rows by key, and work-index-plan.test.ts holds that. Should the paging be slow
// again, say what was different — per-page times (uniformly slow = plan or CPU, a few spikes = waits), machine load, planner
// statistics and other active backends — so the slow run explains itself. Silent when the paging is fast.
const SLOW_PAGING_MS = 20_000;
async function explainSlowPaging(totalMs: number, pageMs: number[]): Promise<void> {
  if (totalMs < SLOW_PAGING_MS) return;
  const sorted = [...pageMs].sort((a, b) => a - b);
  const stats = await pool.query(
    `SELECT relname, n_live_tup, n_mod_since_analyze, last_analyze IS NOT NULL AS analyzed, last_autoanalyze IS NOT NULL AS autoanalyzed
       FROM pg_stat_user_tables WHERE schemaname = $1 ORDER BY relname`, [schema]);
  const settings = await pool.query("SELECT name, setting FROM pg_settings WHERE name IN ('jit','jit_above_cost','work_mem','shared_buffers','max_parallel_workers_per_gather','random_page_cost')");
  const active = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid()");
  const cpus = os.cpus().length, load = os.loadavg().map(value => Number(value.toFixed(2)));
  console.error(`SLOW-PAGING total=${totalMs}ms pages=${pageMs.length} median=${sorted[sorted.length >> 1]}ms p90=${sorted[Math.floor(sorted.length * 0.9)]}ms max=${sorted.at(-1)}ms `
    + `slowestPages=${pageMs.map((ms, index) => [index, ms] as const).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([index, ms]) => `#${index}:${ms}ms`).join(",")} `
    + `cpus=${cpus} loadavg=${load.join("/")} otherActiveBackends=${active.rows[0].n}`);
  console.error(`SLOW-PAGING settings ${settings.rows.map(row => `${row.name}=${row.setting}`).join(" ")}`);
  console.error(`SLOW-PAGING tables ${stats.rows.filter(row => ["task", "task_revision", "process_document", "document_revision"].includes(row.relname))
    .map(row => `${row.relname}(live=${row.n_live_tup},modSinceAnalyze=${row.n_mod_since_analyze},analyzed=${row.analyzed},autoanalyzed=${row.autoanalyzed})`).join(" ")}`);
}

test("change sequence allocation waits for the earlier uncommitted project writer", async () => {
  const fixture = await seedProject();
  const before = await readLeaderWorkChanges(pool, fixture.project.id, 100);
  assert.ok(before.nextCursor);
  const first = await pool.connect(), second = await pool.connect();
  let secondSettled = false;
  try {
    await first.query("BEGIN");
    await first.query("UPDATE task_work_plan SET priority=4 WHERE project_id=$1 AND task_id=$2",
      [fixture.project.id, fixture.dependent.head.id]);
    await second.query("BEGIN");
    const secondWrite = second.query(`INSERT INTO task_work_plan(project_id,task_id,version,priority,actor_id,reason,updated_at)
      VALUES($1,$2,1,1,$3,'Second committed change',$4)`,
      [fixture.project.id, fixture.prerequisite.head.id, actor, now]).then(() => { secondSettled = true; });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(secondSettled, false, "a later sequence cannot bypass an uncommitted earlier writer");
    await first.query("COMMIT");
    await secondWrite;
    await second.query("COMMIT");
    const changes = await readLeaderWorkChanges(pool, fixture.project.id, 100, before.nextCursor);
    assert.equal(changes.items.filter(item => item.entityKind === "plan").length, 2);
    assert.deepEqual(changes.items.map(item => item.sequence), [...changes.items.map(item => item.sequence)].sort((a, b) => a - b));
  } catch (error) {
    await first.query("ROLLBACK").catch(() => {});
    await second.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    first.release();
    second.release();
  }
});

/**
 * Defect b1f5d4c7: a Task whose declared consumer already signed `used` for the current Delivery was still counted as 待验收, with a closed Task as its next
 * responsibility. Real shape per Task: in_progress, one passed Delivery, the declared consumer's observation, and the Leader's follow-up (waiting_on / release handoff).
 */
async function waitFixture(projectId: string, title: string, options: { observation?: "used" | "failed" | "notUsed" | null; observer?: string; technical?: "passed" | "failed";
  state?: Task["state"]; waitingOn?: { kind: string; id: string | null } | null; handoff?: Record<string, string> | null } = {}) {
  const item = task(projectId, title, options.state ?? "in_progress");
  await uow.transaction(projectId, async tx => {
    await tx.insertDocument(item.primary.head);
    await tx.insertDocumentRevision(item.primary.revision);
    await tx.insertTask(item.head);
    await tx.insertTaskRevision(item.revision);
    await tx.insertSealedBasisSet(item.basis);
  });
  await pool.query(`INSERT INTO task_proposal(project_id,task_id,task_revision_id,stage_id,consumer,use_required,evidence,stop_condition,created_at)
    VALUES($1,$2,$3,NULL,'accept-agent',true,'evidence','stop',$4)`, [projectId, item.head.id, item.revision.id, now]);
  const deliveryId = randomUUID();
  await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,artifact_revision,content_hash,technical_result,
    technical_evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'fixture://pr','r1',$5,$8,'fixture','fixture',$6,$7)`,
    [projectId, deliveryId, item.head.id, item.revision.id, hash(title), actor, now, options.technical ?? "passed"]);
  if (options.observation) await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,
    evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,$5,'agent',$6,'checked','checked',$5,$7)`,
    [projectId, randomUUID(), item.head.id, deliveryId, options.observer ?? "accept-agent", options.observation, now]);
  if (options.waitingOn || options.handoff) await pool.query(`INSERT INTO task_attention_follow_up(project_id,task_id,task_revision_id,version,waiting_on,
    decision,action_taken,release_handoff,actor_id,reason,updated_at) VALUES($1,$2,$3,1,$4::jsonb,'waiting','waiting',$5::jsonb,$6,'fixture',$7)`,
    [projectId, item.head.id, item.revision.id, options.waitingOn ? JSON.stringify(options.waitingOn) : null,
      options.handoff ? JSON.stringify(options.handoff) : null, actor, now]);
  return item;
}

test("a legacy consumer can find the exact delivery that needs use recorded again", async () => {
  const project: Project = { id: randomUUID(), title: "Legacy acceptance", createdAt: now };
  await uow.transaction(project.id, tx => tx.insertProject(project));
  const fixture = await waitFixture(project.id, "Legacy delivery", { observation: "used" });
  const taskId = fixture.head.id;
  const view = await readLeaderWorkTask(pool, project.id, taskId);
  const deliveryId = view!.delivery!.deliveryId;
  const clock = { now: () => "2026-10-27T23:59:00.000Z" }, ids = { next: randomUUID };
  const workflow = new WorkflowService({ uow, clock, ids, hasher: { hash } });
  const relay = new AcceptanceRelayService({ pool, workflow,
    messages: new SessionMessageService({ uow, clock, ids, grantFor: async () => null }), principals: async () => [],
    canWrite: () => false, leaderSession: async () => null, qualify: async () => null, capabilities: async () => [] });
  const closer = { ...principal, projectIds: [project.id] };
  const consumer = { ...closer, actorId: "accept-agent", identityKind: "agent" as const };
  const other = { ...consumer, actorId: "other-reviewer" };
  const record = (observer: typeof consumer, result: "used" | "failed") => workflow.execute(observer, {
    type: "observation.record", projectId: project.id, operationId: randomUUID(), taskId, deliveryId,
    observer: observer.actorId, observerKind: "agent", result, evidence: "Checked the fixed artifact", reason: "Looked again", ...(result === "used" ? { conditionResults: [{ number: 1, result: "passed" as const }] } : {})
  });
  const close = () => workflow.execute(closer, { type: "task.close", projectId: project.id, operationId: randomUUID(),
    taskId, deliveryId, expectedVersion: 1, acceptanceResult: "met", acceptanceEvidence: "Observed use", reason: "Close" });

  assert.equal(await relay.directForTask(consumer, project.id, taskId), null);
  assert.equal((await record(other, "failed")).status, "applied");
  const blocked = await close();
  assert.equal(blocked.status === "rejected" && blocked.code, "USE_NOT_OBSERVED");
  const outstanding = await relay.directForTask(consumer, project.id, taskId);
  assert.equal(outstanding?.deliveryId, deliveryId);
  assert.equal(outstanding?.last, "used");
  assert.equal(outstanding?.resignRequired, true);
  assert.match(outstanding?.nextAction ?? "", /重新核对/);
  assert.deepEqual((await relay.mineDirect(consumer, project.id)).items, [outstanding]);
  assert.equal(await relay.directForTask(other, project.id, taskId), null);
  assert.equal((await record(consumer, "used")).status, "applied");
  assert.equal(await relay.directForTask(consumer, project.id, taskId), null);
  assert.equal((await close()).status, "applied");
});

test("a Task whose declared consumer signed used leaves 待验收 for exactly one of 等关闭／等发布／等前置, counts and rows from the same classification", async () => {
  const project: Project = { id: randomUUID(), title: "Used waits", createdAt: now };
  await uow.transaction(project.id, async tx => { await tx.insertProject(project); });
  const open = await waitFixture(project.id, "Open prerequisite", { observation: null });
  const closedPrerequisite = await waitFixture(project.id, "Closed prerequisite", { state: "done" });
  const waitingAcceptance = await waitFixture(project.id, "No conclusion yet", { observation: null });
  const failed = await waitFixture(project.id, "Consumer failed", { observation: "failed" });
  const onlyOtherSigned = await waitFixture(project.id, "Someone else signed", { observation: "used", observer: "not-the-consumer" });
  const close = await waitFixture(project.id, "Used, waiting for close", { observation: "used" });
  const closeAfterClosed = await waitFixture(project.id, "Used, prerequisite closed", { observation: "used",
    waitingOn: { kind: "task", id: closedPrerequisite.head.id } });
  const prerequisite = await waitFixture(project.id, "Used, prerequisite open", { observation: "used",
    waitingOn: { kind: "task", id: open.head.id } });
  const release = await waitFixture(project.id, "Used, release handoff", { observation: "used",
    handoff: { recipient: "requirements", artifactRef: "fixture://release", note: "ready", readyForPublicationAt: now } });
  const publisherWait = await waitFixture(project.id, "Used, publisher wait", { observation: "used", waitingOn: { kind: "publisher", id: "requirements" } });
  const namedCloser = await waitFixture(project.id, "Used, leader closes", { observation: "used", waitingOn: { kind: "leader", id: "leader-codex-agent" } });
  // The closure itself: a closed prerequisite needs a closure row at its current revision to count as satisfied elsewhere, but the wait only needs state done.

  const page = await readLeaderWorkTasks(pool, project.id, { view: "tasks", limit: 100 });
  const phase = (item: { head: Task }) => page.items.find(x => x.taskId === item.head.id)!;
  // No conclusion (or someone other than the declared consumer signed): still waiting for acceptance, never hidden.
  assert.equal(phase(waitingAcceptance).phase, "awaiting_acceptance");
  assert.equal(phase(onlyOtherSigned).phase, "awaiting_acceptance");
  assert.equal(phase(open).phase, "awaiting_acceptance");
  assert.equal(phase(failed).phase, "rework", "a failed conclusion is rework, not a wait");
  // Signed used: out of 待验收, and each in exactly one other class with its actual responsible party.
  assert.equal(phase(close).phase, "awaiting_close");
  assert.deepEqual(phase(close).responsible, { kind: "leader", id: null, label: "负责关闭的 Leader（未登记具体身份）" });
  assert.equal(phase(namedCloser).phase, "awaiting_close");
  assert.equal(phase(namedCloser).responsible.id, "leader-codex-agent");
  assert.equal(phase(prerequisite).phase, "awaiting_prerequisite");
  assert.deepEqual([phase(prerequisite).responsible.kind, phase(prerequisite).responsible.id], ["task", open.head.id]);
  assert.match(phase(prerequisite).responsible.label, /前置任务 .*（in_progress）/, "the prerequisite's current state is shown");
  assert.equal(phase(release).phase, "awaiting_release");
  assert.deepEqual([phase(release).responsible.kind, phase(release).responsible.id], ["publisher", "requirements"]);
  assert.equal(phase(publisherWait).phase, "awaiting_release");
  assert.deepEqual([phase(publisherWait).responsible.kind, phase(publisherWait).responsible.id], ["publisher", "requirements"]);
  // The prerequisite closed: it is no longer anyone's next move, in the phase, the responsible party and the timing's waitingFor alike.
  assert.equal(phase(closeAfterClosed).phase, "awaiting_close");
  assert.notEqual(phase(closeAfterClosed).responsible.id, closedPrerequisite.head.id);
  assert.deepEqual(phase(closeAfterClosed).responsible.kind, "leader");
  assert.notEqual(phase(closeAfterClosed).timing.current.waitingFor.kind, "task");
  assert.deepEqual(phase(prerequisite).waitingTask, { taskId: open.head.id, state: "in_progress" }, "the prerequisite's id and current state are structured, not only in a label");
  assert.equal(phase(close).waitingTask, null);
  // A conclusion is not closure: all of them are still open Tasks.
  for (const item of [close, closeAfterClosed, prerequisite, release, publisherWait, namedCloser]) assert.equal(phase(item).taskState, "in_progress");
  // The counts and the rows come from one classification.
  const byPhase = new Map<string, number>();
  for (const item of page.items) byPhase.set(item.phase, (byPhase.get(item.phase) ?? 0) + 1);
  for (const name of ["awaiting_acceptance", "awaiting_close", "awaiting_release", "awaiting_prerequisite", "rework"])
    assert.equal(page.counts[name], byPhase.get(name) ?? 0, `${name} count equals its rows`);
  assert.deepEqual([page.counts.awaiting_acceptance, page.counts.awaiting_close, page.counts.awaiting_release, page.counts.awaiting_prerequisite],
    [3, 3, 2, 1]);
  assert.equal(Object.entries(page.counts).filter(([key]) => !["total", "review_acknowledged", "review_deferred"].includes(key))
    .reduce((sum, [, value]) => sum + value, 0), page.total, "the classes are mutually exclusive and cover every Task");
});

test("a review that only left conditions unchecked keeps its Delivery in 待验收; used on a failed Delivery says how to go on", async () => {
  const project: Project = { id: randomUUID(), title: "Unchecked", createdAt: now };
  await uow.transaction(project.id, async tx => { await tx.insertProject(project); });
  const review = (item: { head: Task }, ...results: string[]) => pool.query(`ALTER TABLE consumer_observation DISABLE TRIGGER USER;
    UPDATE consumer_observation SET condition_review='${JSON.stringify({ format: "perCondition", taskRevisionId: item.head.currentRevisionId,
      results: results.map((result, i) => ({ number: i + 1, condition: `c${i + 1}`, result })) })}' WHERE task_id='${item.head.id}';
    ALTER TABLE consumer_observation ENABLE TRIGGER USER`);
  const unchecked = await waitFixture(project.id, "One condition waits", { observation: "notUsed" });
  await review(unchecked, "passed", "notChecked");
  const sentBack = await waitFixture(project.id, "One condition failed", { observation: "notUsed" });
  await review(sentBack, "failed", "notChecked");
  const usedFailed = await waitFixture(project.id, "Used a failed Delivery", { observation: "used" });
  await pool.query(`ALTER TABLE delivery DISABLE TRIGGER USER; UPDATE delivery SET technical_result='failed' WHERE task_id='${usedFailed.head.id}';
    ALTER TABLE delivery ENABLE TRIGGER USER`);

  const page = await readLeaderWorkTasks(pool, project.id, { view: "tasks", limit: 100 });
  const row = (item: { head: Task }) => page.items.find(x => x.taskId === item.head.id)!;
  assert.equal(row(unchecked).phase, "awaiting_acceptance");
  assert.equal(row(unchecked).consumerAnswer, null);
  assert.equal(row(unchecked).timing.current.stage, "awaiting_acceptance");
  assert.deepEqual([row(unchecked).responsible.kind, row(unchecked).responsible.id], ["consumer", "accept-agent"]);
  assert.match(row(unchecked).nextAction, /不用返工.*accept-agent 对同一份交付重新登记/);
  assert.equal(row(sentBack).phase, "rework");
  assert.match(row(sentBack).nextAction, /安排返工并重新交付/);
  assert.match(row(usedFailed).nextAction, /不能据此关闭.*重新登记一份 passed 的交付/);
  assert.equal(page.counts.awaiting_acceptance, 1);
});

/**
 * Defect 422d95ce: the work board's (and the flow view's) 待验收 counted acceptance relays in pending/linked, capped at 100. `linked` only means the arrangement's message is
 * saved and bound; nothing ends a relay when its Task closes, so 212 of 251 formal rows were `linked` on closed Tasks and the number sat at the cap.
 */
test("work board 待验收 is the Leader index's awaiting_acceptance, uncapped; relays still waiting for their recipient are counted under their own name", async () => {
  const project: Project = { id: randomUUID(), title: "Board count", createdAt: now };
  await uow.transaction(project.id, async tx => { await tx.insertProject(project); });
  const relay = async (item: { head: Task; revision: TaskRevision }, state: string, deliveryOf: string) => {
    await pool.query(`INSERT INTO task_acceptance_relay(project_id,relay_id,operation_id,request_hash,task_id,task_revision_id,delivery_id,stage,scope_key,scope_description,
      publication_ref,reason,mode,recipient_actor_id,state,arranged_by,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'candidate',$8,'scope',NULL,'fixture','human',
      'named-human',$9,'leader',$10,$10)`, [project.id, randomUUID(), randomUUID(), hash(randomUUID()), item.head.id, item.revision.id, deliveryOf, `scope-${randomUUID()}`, state, now]);
  };
  const deliveryOf = async (item: { head: Task }) => (await pool.query("SELECT delivery_id FROM delivery WHERE project_id=$1 AND task_id=$2", [project.id, item.head.id])).rows[0].delivery_id as string;
  const noConclusionLinked = await waitFixture(project.id, "No conclusion, relay linked", { observation: null });
  const noConclusionPending = await waitFixture(project.id, "No conclusion, relay pending", { observation: null });
  const noConclusionReleased = await waitFixture(project.id, "No conclusion, relay released", { observation: null });
  const noRelay = await waitFixture(project.id, "No conclusion, no relay", { observation: null });
  const usedWaitingRelease = await waitFixture(project.id, "Used, waiting for release, relay linked", { observation: "used",
    handoff: { recipient: "requirements", artifactRef: "fixture://release", note: "ready", readyForPublicationAt: now } });
  await relay(noConclusionLinked, "linked", await deliveryOf(noConclusionLinked));
  await relay(noConclusionPending, "pending", await deliveryOf(noConclusionPending));
  await relay(noConclusionReleased, "released", await deliveryOf(noConclusionReleased));
  await relay(usedWaitingRelease, "linked", await deliveryOf(usedWaitingRelease));
  // 125 relays that stayed `linked` after their Task closed: more than the old LIMIT 100, and none of them is waiting for acceptance.
  for (let n = 0; n < 125; n++) {
    const closed = await waitFixture(project.id, `Closed ${n}`, { state: "done", observation: "used" });
    await relay(closed, "linked", await deliveryOf(closed));
  }

  const board = await readWorkBoard(pool, project.id);
  const list = await readLeaderWorkTasks(pool, project.id, { view: "tasks", limit: 100 });
  // Four open Tasks have no conclusion (whatever their relay says); the used Task waiting for release, and every closed Task, are not 待验收.
  assert.equal(board.graph.counts.pendingAcceptance, 4);
  assert.equal(board.graph.counts.pendingAcceptance, list.counts.awaiting_acceptance, "the board and the Task list count the same Tasks");
  assert.equal(list.items.filter(item => item.phase === "awaiting_acceptance").length, 4);
  assert.equal(list.counts.awaiting_release, 1);
  // Relays still waiting for their recipient: open Task, pending or linked, no observation linked. Closed Tasks' linked rows and the released one are not.
  assert.equal(board.graph.counts.acceptanceRelaysUnanswered, 3);
  assert.equal(board.graph.inFlight.filter(item => item.kind === "acceptance").length, 3, "closed Tasks' relays are not in flight");
  assert.notEqual(noRelay.head.id, usedWaitingRelease.head.id);
});

/**
 * 今天 listed nine Tasks under 被打回 that their declared consumer had signed used: the Delivery's technical result was recorded as failed, and that branch
 * came before the consumer's answer. The consumer's used settles it; a failed Delivery nobody signed used, or one the consumer judged notUsed or failed, is still rework.
 */
test("a Delivery recorded as failed that the declared consumer signed used is not rework; unsigned or rejected failed Deliveries still are", async () => {
  const project: Project = { id: randomUUID(), title: "Failed then used", createdAt: now };
  await uow.transaction(project.id, async tx => { await tx.insertProject(project); });
  const usedClose = await waitFixture(project.id, "Failed, used, nothing else", { technical: "failed", observation: "used" });
  const usedRelease = await waitFixture(project.id, "Failed, used, publisher", { technical: "failed", observation: "used", waitingOn: { kind: "publisher", id: "requirements" } });
  const unsigned = await waitFixture(project.id, "Failed, unsigned", { technical: "failed", observation: null });
  const signedByOther = await waitFixture(project.id, "Failed, signed used by someone else", { technical: "failed", observation: "used", observer: "not-the-consumer" });
  const rejected = await waitFixture(project.id, "Failed, consumer said notUsed", { technical: "failed", observation: "notUsed" });
  const passedUsed = await waitFixture(project.id, "Passed, used", { observation: "used" });
  const page = await readLeaderWorkTasks(pool, project.id, { view: "tasks", limit: 100 });
  const row = (item: { head: Task }) => page.items.find(x => x.taskId === item.head.id)!;
  assert.equal(row(usedClose).phase, "awaiting_close");
  assert.equal(row(usedRelease).phase, "awaiting_release");
  assert.equal(row(passedUsed).phase, "awaiting_close");
  assert.match(row(usedClose).nextAction, /技术结果记的是 failed，关不掉.*作者重新登记一份技术检查通过的交付，使用方再重签/);
  assert.match(row(usedRelease).nextAction, /技术结果记的是 failed，关不掉.*作者重新登记一份技术检查通过的交付，使用方再重签/);
  assert.doesNotMatch(row(passedUsed).nextAction, /技术结果记的是 failed，关不掉.*作者重新登记一份技术检查通过的交付，使用方再重签/);
  assert.equal(row(unsigned).phase, "rework");
  assert.equal(row(signedByOther).phase, "rework", "only the declared consumer's answer settles a failed Delivery");
  assert.equal(row(rejected).phase, "rework");
  assert.equal(page.counts.rework, 3); assert.equal(page.counts.awaiting_close, 2); assert.equal(page.counts.awaiting_release, 1);
});

/**
 * Defect a29100df: the declared consumer's latest answer for the current Delivery is notUsed (or failed): 待验收 was wrong, the timeline said 返工中. Four shapes:
 * notUsed, failed, used then notUsed, notUsed and then the author delivered again (the new Delivery has no answer yet).
 */
test("a current Delivery the declared consumer judged notUsed or failed is rework, not 待验收; the latest answer wins; a newer Delivery with no answer is 待验收 again", async () => {
  const project: Project = { id: randomUUID(), title: "Not used", createdAt: now };
  await uow.transaction(project.id, async tx => { await tx.insertProject(project); });
  const later = (seconds: number) => new Date(Date.parse(now) + seconds * 1000).toISOString();
  const answer = (item: { head: Task }, deliveryId: string, result: string, at: string, observer = "accept-agent") => pool.query(
    `INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
     VALUES($1,$2,$3,$4,$5,'agent',$6,'checked','checked',$5,$7)`, [project.id, randomUUID(), item.head.id, deliveryId, observer, result, at]);
  const deliveryOf = async (item: { head: Task }) => (await pool.query(`SELECT delivery_id FROM delivery WHERE project_id=$1 AND task_id=$2 ORDER BY created_at DESC LIMIT 1`,
    [project.id, item.head.id])).rows[0].delivery_id as string;

  const notUsed = await waitFixture(project.id, "Consumer said notUsed", { observation: "notUsed" });
  const failed = await waitFixture(project.id, "Consumer said failed", { observation: "failed" });
  const usedThenNotUsed = await waitFixture(project.id, "Used, then notUsed", { observation: "used" });
  await answer(usedThenNotUsed, await deliveryOf(usedThenNotUsed), "notUsed", later(60));
  const notUsedThenRedelivered = await waitFixture(project.id, "NotUsed, then a new Delivery", { observation: "notUsed" });
  await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,artifact_revision,content_hash,technical_result,
    technical_evidence,reason,actor_id,created_at) SELECT project_id,$3,task_id,task_revision_id,'fixture://pr2','r2',$4,'passed','fixture','redelivered',actor_id,$5
    FROM delivery WHERE project_id=$1 AND task_id=$2 ORDER BY created_at LIMIT 1`, [project.id, notUsedThenRedelivered.head.id, randomUUID(), hash("redelivered"), later(120)]);
  const notUsedThenUsed = await waitFixture(project.id, "NotUsed, then used", { observation: "notUsed" });
  await answer(notUsedThenUsed, await deliveryOf(notUsedThenUsed), "used", later(60));
  const noAnswer = await waitFixture(project.id, "No answer yet", { observation: null });
  const otherSignedNotUsed = await waitFixture(project.id, "Someone else said notUsed", { observation: "notUsed", observer: "not-the-consumer" });
  const usedWait = await waitFixture(project.id, "Used, waiting for close", { observation: "used" });

  const page = await readLeaderWorkTasks(pool, project.id, { view: "tasks", limit: 100 });
  const row = (item: { head: Task }) => page.items.find(x => x.taskId === item.head.id)!;
  for (const item of [notUsed, failed, usedThenNotUsed]) {
    assert.equal(row(item).phase, "rework", `${item.head.title}: rework`);
    assert.deepEqual([row(item).responsible.kind, row(item).responsible.id], ["role", item.head.owner], "the next responsibility is the author's Role, not the acceptor");
    assert.equal(row(item).timing.current.stage, "rework", "the timeline stage says the same");
    assert.match(row(item).nextAction, /不需要再验收；在原任务安排返工并重新交付/);
  }
  assert.match(row(notUsed).nextAction, /记的是“未使用”/); assert.match(row(failed).nextAction, /记的是“使用失败”/); assert.match(row(usedThenNotUsed).nextAction, /记的是“未使用”/);
  assert.equal(row(notUsedThenRedelivered).phase, "awaiting_acceptance", "a new Delivery without an answer is back in 待验收");
  assert.equal(row(notUsedThenUsed).phase, "awaiting_close", "the latest answer wins: notUsed then used is a used wait");
  assert.equal(row(noAnswer).phase, "awaiting_acceptance", "no answer yet stays in 待验收");
  assert.equal(row(otherSignedNotUsed).phase, "awaiting_acceptance", "only the declared consumer's answer counts");
  assert.equal(row(usedWait).phase, "awaiting_close", "#469's used classes do not regress");
  assert.equal(page.counts.rework, 3); assert.equal(page.counts.awaiting_acceptance, 3); assert.equal(page.counts.awaiting_close, 2);
  const byPhase = new Map<string, number>();
  for (const item of page.items) byPhase.set(item.phase, (byPhase.get(item.phase) ?? 0) + 1);
  for (const name of ["awaiting_acceptance", "awaiting_close", "rework"]) assert.equal(page.counts[name], byPhase.get(name) ?? 0, `${name} count equals its rows`);
  // The same Task read alone (the detail) classifies the same.
  for (const item of [notUsed, usedThenNotUsed, notUsedThenRedelivered]) {
    const single = await readLeaderWorkTasks(pool, project.id, { view: "tasks", limit: 1, taskId: item.head.id });
    assert.equal(single.items[0]!.phase, row(item).phase);
  }
});

test("a Task with a declared completion boundary does not wait for a release once it was used: the Leader closes it", async () => {
  const project: Project = { id: randomUUID(), title: "Declared boundary", createdAt: now };
  await uow.transaction(project.id, async tx => { await tx.insertProject(project); });
  const handoff = { recipient: "requirements", artifactRef: "fixture://release", note: "ready", readyForPublicationAt: now };
  const declare = (item: { head: Task }, boundary: string) => pool.query(`ALTER TABLE task_proposal DISABLE TRIGGER USER;
    UPDATE task_proposal SET completion_boundary='${boundary}' WHERE task_id='${item.head.id}'; ALTER TABLE task_proposal ENABLE TRIGGER USER`);
  const merged = await waitFixture(project.id, "Merged, publisher wait", { observation: "used", waitingOn: { kind: "publisher", id: "requirements" } });
  const delivered = await waitFixture(project.id, "Delivered, release handoff", { observation: "used", handoff });
  const undeclared = await waitFixture(project.id, "No boundary, release handoff", { observation: "used", handoff });
  const open = await waitFixture(project.id, "Open prerequisite", { observation: null });
  const prerequisite = await waitFixture(project.id, "Merged, the Leader waits for a Task", { observation: "used", waitingOn: { kind: "task", id: open.head.id } });
  await declare(merged, "merged"); await declare(delivered, "delivered"); await declare(prerequisite, "merged");

  const page = await readLeaderWorkTasks(pool, project.id, { view: "tasks", limit: 100 });
  const row = (item: { head: Task }) => page.items.find(x => x.taskId === item.head.id)!;
  for (const [item, says] of [[merged, /PR 合并进主干后由负责关闭的人关闭，不等发布/], [delivered, /按验收结论关闭，不等发布/]] as const) {
    assert.equal(row(item).phase, "awaiting_close");
    assert.equal(row(item).responsible.kind, "leader");
    assert.match(row(item).nextAction, says);
  }
  assert.equal(row(undeclared).phase, "awaiting_release", "a Task that declared no boundary keeps its release wait");
  assert.equal(row(prerequisite).phase, "awaiting_prerequisite", "a Task the Leader chose to wait for still counts");
  assert.deepEqual([page.counts.awaiting_close, page.counts.awaiting_release, page.counts.awaiting_prerequisite], [2, 1, 1]);
});
