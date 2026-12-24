// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runner } from "node-pg-migrate";
import pg from "pg";
import type { Command, Principal } from "@evoloop/contracts";
import { WorkflowService } from "@evoloop/core";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { readCapabilityNeeds } from "../src/capability-trials.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Capability upgrade requires a dedicated evoloop_*_test database");
const schema = `el_capability_up_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
after(async () => { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await pool.end(); });

test("a database of migration 202 with Tasks in it upgrades to 203: every old row stays, old Tasks read and are given out as before", async () => {
  const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
  await runner({ databaseUrl: url!, dir: migrations, migrationsTable: "pgmigrations", schema, createSchema: true, createMigrationsSchema: true, direction: "up",
    singleTransaction: true, log: () => {}, count: readdirSync(migrations).filter(name => /^\d{3}_.*\.mjs$/.test(name) && Number(name.slice(0, 3)) <= 202).length });
  const projectId = randomUUID(), roleId = randomUUID(), revisionId = randomUUID();
  const service = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    hasher: { hash: (text: string) => createHash("sha256").update(text).digest("hex") } });
  const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const apply = async (command: Record<string, unknown>) => {
    const result = await service.execute(lead, { projectId, operationId: randomUUID(), ...command } as Command);
    assert.equal(result.status, "applied", JSON.stringify(result));
  };
  await apply({ type: "project.create", title: "Before 203" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc)
      VALUES($1,$2,1,$3,'active','lead',now(),now()+interval '1 day')`, [projectId, roleId, revisionId]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'active','{}'::jsonb,'lead','old',now(),now()+interval '1 day')`, [projectId, roleId, revisionId]);
    await client.query("COMMIT");
  } finally { client.release(); }
  await apply({ type: "role.settings.configure", roleId, expectedVersion: 0, spec: { skills: ["evoloop-workflow"] }, reason: "old" });
  const tasks = [randomUUID(), randomUUID()];
  for (const taskId of tasks) await apply({ type: "task.create", taskId, title: "Old", content: "Old work.", acceptance: "1. It works.", owner: roleId, kind: "implementation", taskSize: "small" });
  const rows = async () => Object.fromEntries(await Promise.all((await pool.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relkind='r' ORDER BY 1`, [schema])).rows.map(async ({ name }) => [name, (await pool.query(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n])));
  const before = await rows(), read = async () => Promise.all(tasks.map(taskId => service.getTask(lead, projectId, taskId))), old = await read();

  await migrate(url!, schema);
  // Later migrations add tables of their own: what was there keeps its rows, and every table that came with the upgrade is empty.
  const now = await rows(), added = Object.keys(now).filter(name => !(name in before));
  assert.ok(added.includes("capability_trial") && added.includes("capability_result"));
  assert.deepEqual(added.filter(name => now[name] !== 0), [], "a new table starts empty");
  assert.deepEqual({ ...Object.fromEntries(Object.keys(before).map(name => [name, now[name]])), pgmigrations: before.pgmigrations }, before,
    "no old row was added, taken away or moved");
  assert.equal((now.pgmigrations as number) - (before.pgmigrations as number), readdirSync(migrations).filter(name => /^\d{3}_.*\.mjs$/.test(name) && Number(name.slice(0, 3)) > 202).length);
  assert.deepEqual(await read(), old, "an old Task reads the same");
  assert.deepEqual(await readCapabilityNeeds(pool, projectId, roleId, tasks[0]!), { role: [], task: [] });
  await apply({ type: "task.start", taskId: tasks[0], expectedVersion: 1, reason: "Start" });
  await apply({ type: "task.update", taskId: tasks[1], expectedVersion: 1, title: "Old", content: "Old work.", owner: roleId, reason: "Say what it needs", needs: ["see-images"] });
  assert.deepEqual(await readCapabilityNeeds(pool, projectId, roleId, tasks[1]!), { role: [], task: ["see-images"] });
});
