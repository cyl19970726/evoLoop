import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";

const url = process.env.TEST_DATABASE_URL!;
const schema = "member_names_" + randomUUID().replaceAll("-", "");
const pool = new pg.Pool({ connectionString: url, options: "-c search_path=" + schema });
const uow = new PostgresUnitOfWork(pool);
const project = randomUUID(), other = randomUUID(), memberId = "field-inspector-007";
const principal = { actorId: "registrar", permissions: ["management" as const], projectIds: [project, other] };
const service = new WorkflowService({ uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: value => createHash("sha256").update(value).digest("hex") }, memberRegistered: async (_, id) => id === memberId });
const command = (displayName: string | null, expectedVersion: number) => ({
  type: "project.member.name.set" as const, projectId: project, operationId: randomUUID(), expectedVersion, memberId, displayName, reason: "项目成员登记",
});
const names = (id: string) => uow.read(id, reader => reader.listMemberNames!());

before(async () => {
  await migrate(url, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Alpha',now()), ($2,'Beta',now())", [project, other]);
});
after(async () => {
  await pool.end();
  const cleanup = new pg.Client({ connectionString: url });
  await cleanup.connect();
  try { await cleanup.query('DROP SCHEMA "' + schema + '" CASCADE'); } finally { await cleanup.end(); }
});

test("names belong to registered project identities, each successful change has exactly one revision", async () => {
  assert.deepEqual(await names(project), []);
  const first = command("巡检员", 0);
  assert.equal((await service.execute(principal, first)).status, "applied");
  await service.execute(principal, first);
  const updates = await Promise.all(["西区巡检", "南区巡检"].map(name => service.execute(principal, command(name, 1))));
  assert.deepEqual(updates.map(result => result.status).sort(), ["applied", "rejected"]);
  const [updated] = await names(project);
  assert.equal(updated?.version, 2);
  assert.ok(["西区巡检", "南区巡检"].includes(updated.displayName!));
  assert.deepEqual(await names(other), []);
  assert.equal((await service.execute(principal, { ...command("新名字", 0), memberId: "absent" })).status, "rejected");
  await assert.rejects(service.execute({ ...principal, permissions: [] }, command(null, 2)), { code: "FORBIDDEN" });
  assert.equal((await service.execute(principal, command(null, 2))).status, "applied");
  assert.deepEqual(await names(project), [{ memberId, displayName: null, version: 3 }]);
  const history = await pool.query("SELECT changed_by, reason, version FROM project_member_name_revision WHERE project_id=$1 ORDER BY version", [project]);
  assert.deepEqual(history.rows, [1, 2, 3].map(version => ({ changed_by: "registrar", reason: "项目成员登记", version })));
});

test("upgrading the existing project registers its old labels, a second project gets none", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // A private temp schema lets the real migration see projects that predate the directory.
    await client.query("CREATE TEMP TABLE project(project_id uuid PRIMARY KEY)");
    const existing = "f7ebb738-2025-4609-b9a7-2b4120627c9f";
    await client.query("INSERT INTO project VALUES ($1), ($2)", [existing, other]);
    await client.query("SET LOCAL search_path TO pg_temp");
    const migration = await readFile(new URL("../schema/132_project_member_name.sql", import.meta.url), "utf8");
    await client.query(migration);
    const { rows } = await client.query("SELECT project_id, member_id, display_name, version, changed_by FROM project_member_name_revision");
    assert.equal(rows.length, 8);
    assert.ok(rows.every(row => row.project_id === existing && row.version === 1 && row.changed_by === "migration:132"));
    assert.equal(rows.find(row => row.member_id === "user-experience")?.display_name, "使用者");
    assert.equal(rows.find(row => row.member_id === "dev-impl-hard")?.display_name, "疑难开发会话");
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
