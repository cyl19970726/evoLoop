import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { runner } from "node-pg-migrate";
import type { Task, TaskRevision } from "@evoloop/contracts";
import { PostgresUnitOfWork } from "../src/index.ts";
import { readLeaderWorkTask, readTimingEvents } from "../src/work-index.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("Personal handoff migration tests require a dedicated TEST_DATABASE_URL");
const dir = fileURLToPath(new URL("../migrations/", import.meta.url));
const actorId = "handoff-fixture";
const at = "2026-11-01T10:00:00.000Z";
const handoffAt = "2026-11-01T11:00:00.000Z";

async function fixture(t: import("node:test").TestContext) {
  const schema = `el_handoff_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    const cleanup = new pg.Client({ connectionString: url });
    await cleanup.connect();
    try { await cleanup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await cleanup.end(); }
  });
  const upTo = (count: number) => runner({ databaseUrl: url, dir, migrationsTable: "pgmigrations", schema,
    createSchema: true, createMigrationsSchema: true, direction: "up", singleTransaction: true, timestamp: true, count, log: () => {} });
  const version = async () => (await pool.query("SELECT name FROM pgmigrations ORDER BY id DESC LIMIT 1")).rows[0]?.name;
  const projectId = randomUUID(), sessionId = randomUUID();
  const uow = new PostgresUnitOfWork(pool);
  async function seedProject() {
    await uow.transaction(projectId, async tx => {
      await tx.insertProject({ id: projectId, title: "Handoff migration", createdAt: at });
      await tx.insertRuntimeSession({ projectId, id: sessionId, roleId: actorId,
        cwd: "/tmp/handoff-migration", authorizationScope: "project", model: null, sandbox: "danger-full-access",
        approvalPolicy: "never", state: "ready", version: 1, nativeThreadId: `thread-${sessionId}`,
        nativeSessionId: `native-${sessionId}`, operationId: randomUUID(), actorId, createdAt: at, updatedAt: at });
    });
  }
  async function seedTask() {
    const taskId = randomUUID(), taskRevisionId = randomUUID(), documentId = randomUUID(), documentRevisionId = randomUUID();
    const title = "Handoff and Session assignment", body = "# Fixture";
    const task: Task = { projectId, id: taskId, version: 1, currentRevisionId: taskRevisionId, title, content: body,
      contentDocumentId: documentId, contentRevisionId: documentRevisionId, kind: "implementation", acceptance: "Observed",
      owner: actorId, state: "todo" };
    const revision: TaskRevision = { projectId, taskId, id: taskRevisionId, version: 1, title, content: body,
      contentDocumentId: documentId, contentRevisionId: documentRevisionId, kind: "implementation", acceptance: task.acceptance,
      owner: actorId, state: task.state, basisSetId: null, actorId, reason: "Fixture", createdAt: at };
    await uow.transaction(projectId, async tx => {
      await tx.insertDocument({ projectId, id: documentId, title, version: 1, currentRevisionId: documentRevisionId,
        adoptedRevisionId: null, kind: "task", status: "draft" });
      await tx.insertDocumentRevision({ projectId, documentId, id: documentRevisionId, body, format: "markdown",
        mediaType: "text/markdown", originalName: "fixture.md", payloadRef: null, entrypoint: null, assetsManifest: [],
        contentHash: createHash("sha256").update(body).digest("hex"), author: actorId, createdAt: at,
        previousRevisionId: null, reason: "Fixture" });
      await tx.insertTask(task);
      await tx.insertTaskRevision(revision);
    });
    return { taskId, taskRevisionId };
  }
  const seedTeam = () => pool.query("INSERT INTO team_revision(project_id,version,actor_id,reason,at) VALUES($1,1,$2,'Fixture',$3)",
    [projectId, actorId, at]);
  const handoff = (client: Pick<pg.Pool, "query">, task: Awaited<ReturnType<typeof seedTask>>, time: string) =>
    client.query(`INSERT INTO task_handoff_revision(project_id,task_id,task_revision_id,version,team_version,
      recipient_actor_id,assigned_by,actor_id,state,note,at)
      VALUES($1,$2,$3,1,1,$4,$4,$4,'assigned','Fixture',$5)`,
    [projectId, task.taskId, task.taskRevisionId, actorId, time]);
  const assign = async (client: Pick<pg.Pool, "query">, task: Awaited<ReturnType<typeof seedTask>>, time: string) => {
    const columns = "project_id,task_id,version,task_revision_id,target_kind,target_id,recipient_actor_id,state,actor_id,reason,updated_at";
    await client.query(`INSERT INTO task_session_assignment(${columns})
      VALUES($1,$2,1,$3,'owned',$4,$5,'assigned',$5,'Fixture',$6)`,
    [projectId, task.taskId, task.taskRevisionId, sessionId, actorId, time]);
    await client.query(`INSERT INTO task_session_assignment_revision(${columns})
      SELECT ${columns} FROM task_session_assignment WHERE project_id=$1 AND task_id=$2`, [projectId, task.taskId]);
  };
  const changes = async (taskId: string) => (await pool.query<{ entity_kind: string; sequence: string }>(
    `SELECT entity_kind, sequence FROM leader_work_change WHERE project_id=$1 AND task_id=$2
       AND entity_kind IN ('assignment','personal_handoff') ORDER BY sequence`, [projectId, taskId])).rows;
  const events = async (taskId: string) => (await readTimingEvents(pool, projectId, [taskId])).get(taskId)!
    .filter(event => event.kind === "assignment" || event.kind === "personal_handoff");
  const progress = async (taskId: string) => (await readLeaderWorkTask(pool, projectId, taskId))?.latestProgress;
  return { pool, upTo, version, projectId, seedProject, seedTask, seedTeam, handoff, assign, changes, events, progress };
}

test("142 upgrades the empty 134 schema and can be rerun without applying another migration", async t => {
  const f = await fixture(t);
  await f.upTo(134);
  assert.match(await f.version(), /^134_/);
  await f.upTo(142);
  assert.equal(await f.version(), "142_personal_handoff_work_change");
  assert.deepEqual(await f.upTo(142), []);
});

test("134 data survives 142, and new same-version events have their own sequences", async t => {
  const f = await fixture(t);
  await f.upTo(134);
  await f.seedProject();
  const task = await f.seedTask();
  await f.upTo(142);
  await f.seedTeam();
  await f.handoff(f.pool, task, handoffAt);
  const handoff = (await f.changes(task.taskId))[0]!;
  assert.equal(handoff.entity_kind, "personal_handoff");
  assert.equal((await f.progress(task.taskId))?.eventName, "个人交接已更新");
  await f.assign(f.pool, task, handoffAt);
  const [, assignment] = await f.changes(task.taskId);
  assert.equal(assignment?.entity_kind, "assignment");
  const events = await f.events(task.taskId);
  assert.deepEqual(events.map(event => [event.kind, String(event.sequence)]).sort(),
    [["assignment", assignment?.sequence], ["personal_handoff", handoff.sequence]]);
  assert.equal((await f.progress(task.taskId))?.sequence, Number(assignment?.sequence));
  const row = await readLeaderWorkTask(f.pool, f.projectId, task.taskId);
  assert.equal(row?.timing.latestEffectiveProgress?.kind, "assignment", "the later sequence wins when event times match");
});

for (const previousVersion of [135, 140]) {
  test(`${previousVersion} history keeps cursor positions when upgrading to 142, including ambiguous timestamps`, async t => {
    const f = await fixture(t);
    await f.upTo(previousVersion);
    assert.ok((await f.version()).startsWith(`${previousVersion}_`));
    await f.seedProject();
    await f.seedTeam();
    const task = await f.seedTask(), ambiguous = await f.seedTask();
    await f.handoff(f.pool, task, handoffAt);
    await f.assign(f.pool, task, handoffAt);
    const before = await f.changes(task.taskId);
    assert.deepEqual(before.map(change => change.entity_kind), ["assignment", "assignment"]);

    const client = await f.pool.connect();
    try {
      await client.query("BEGIN");
      const time = (await client.query("SELECT now()::text AS time")).rows[0].time;
      await f.handoff(client, ambiguous, time);
      await f.assign(client, ambiguous, time);
      await client.query("COMMIT");
    } finally { await client.query("ROLLBACK"); client.release(); }
    const ambiguousBefore = await f.changes(ambiguous.taskId);

    await f.upTo(142);
    assert.equal(await f.version(), "142_personal_handoff_work_change");
    const after = await f.changes(task.taskId);
    assert.deepEqual(after, [{ ...before[0], entity_kind: "personal_handoff" }, before[1]]);
    assert.deepEqual((await f.events(task.taskId)).map(event => [event.kind, String(event.sequence)]).sort(),
      [["assignment", before[1]!.sequence], ["personal_handoff", before[0]!.sequence]]);
    assert.deepEqual(await f.changes(ambiguous.taskId), ambiguousBefore);
    assert.deepEqual((await f.events(ambiguous.taskId)).map(event => [event.kind, event.sequence]).sort(),
      [["assignment", null], ["personal_handoff", null]]);
    assert.equal((await f.progress(ambiguous.taskId))?.eventName, "交接或分派有更新");
    assert.deepEqual(await f.upTo(142), []);
    const sql = readFileSync(new URL("../schema/142_personal_handoff_work_change.sql", import.meta.url), "utf8");
    await f.pool.query(`BEGIN; ${sql} COMMIT;`);
    assert.deepEqual(await f.changes(task.taskId), after);
    assert.deepEqual(await f.changes(ambiguous.taskId), ambiguousBefore);
  });
}

test("the 142 handoff trigger waits for the same transaction-scoped project lock", async t => {
  const f = await fixture(t);
  await f.upTo(142);
  await f.seedProject();
  await f.seedTeam();
  const task = await f.seedTask();
  const holder = await f.pool.connect(), writer = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('leader-work:'||$1,0))", [f.projectId]);
    await writer.query("SET statement_timeout='5s'");
    pending = f.handoff(writer, task, handoffAt);
    void pending.catch(() => {});
    for (let attempt = 0; attempt < 50; attempt++) {
      const blocked = await holder.query("SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting", [writer.processID]);
      if (blocked.rows[0].waiting) break;
      await delay(20);
    }
    assert.equal((await holder.query("SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting",
      [writer.processID])).rows[0].waiting, true);
  } finally {
    try { await holder.query("ROLLBACK"); await pending; } finally { holder.release(); writer.release(); }
  }
  assert.equal((await f.changes(task.taskId))[0]?.entity_kind, "personal_handoff");
});

test("151 upgrades an installed acceptance queue and retires only the closed historical handoff", async t => {
  const f = await fixture(t);
  await f.upTo(142);
  await f.seedProject();
  await f.seedTeam();
  const reopened = await f.seedTask(), ongoing = await f.seedTask();
  await f.handoff(f.pool, reopened, handoffAt);
  await f.handoff(f.pool, ongoing, handoffAt);
  const uow = new PostgresUnitOfWork(f.pool);
  for (const state of ["cancelled", "todo"] as const) {
    await uow.transaction(f.projectId, async tx => {
      const task = (await tx.getTask(reopened.taskId))!;
      const prior = (await tx.getTaskRevision(task.id, task.currentRevisionId))!;
      const revision = {...prior, id: randomUUID(), state, version: prior.version + 1};
      await tx.insertTaskRevision(revision);
      await tx.updateTask({...task, state, version: revision.version, currentRevisionId: revision.id}, task.version);
    });
  }
  const applied = await f.upTo(148);
  assert.deepEqual(applied.map(migration => Number(migration.name.slice(0, 3))), [144, 145, 146, 148]);
  assert.deepEqual((await f.upTo(151)).map(migration => migration.name), ["151_personal_handoff_review"]);
  assert.deepEqual(await f.upTo(151), []);
  const history = (id: string) => f.pool.query("SELECT state FROM task_handoff_revision WHERE project_id=$1 AND task_id=$2 ORDER BY version", [f.projectId,id]);
  assert.deepEqual((await history(reopened.taskId)).rows.map(row => row.state), ["assigned", "released"]);
  assert.deepEqual((await history(ongoing.taskId)).rows.map(row => row.state), ["assigned"]);
});
