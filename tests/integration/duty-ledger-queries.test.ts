// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate } from "../../packages/adapter-postgres/src/index.js";
import { LEDGER_QUERIES, collectLedgerData, periodFrom } from "../../scripts/duty-ledger.mjs";
import { seedFixtureRole } from "./role-fixture.test.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/\/evoloop(?:_[a-z0-9]+)*_test(?:\?|$)/.test(url)) throw new Error("Use a dedicated evoloop_*_test database");
const schema = `duty_ledger_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

// The ledger is run by hand against the live database, so a column renamed by a later migration would only show
// there. This runs every one of its queries against the schema as migrated today, the way the script runs them.
test("every duty-ledger query runs against the current schema in a read-only transaction", async t => {
  await migrate(url, schema);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
  });
  const projectId = randomUUID(), roleId = randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Duty ledger queries',now())", [projectId]);
  await seedFixtureRole(pool, projectId, roleId, { title: "功能开发（Codex）", roleClass: "business" });

  const scoped = new URL(url);
  scoped.searchParams.set("options", `-c search_path=${schema}`);
  const data = await collectLedgerData(scoped.toString(), projectId, periodFrom({ start: "2026-11-17", end: "2026-11-23" }));

  assert.deepEqual(Object.keys(data).sort(), Object.keys(LEDGER_QUERIES).sort());
  assert.deepEqual(data.roles.map((role: { role_id: string; title: string; role_class: string; state: string; reviewed: boolean }) =>
    [role.role_id, role.title, role.role_class, role.state, role.reviewed]), [[roleId, "功能开发（Codex）", "business", "trial", false]]);
  for (const [key, rows] of Object.entries(data)) if (key !== "roles") assert.deepEqual(rows, [], key);
});
