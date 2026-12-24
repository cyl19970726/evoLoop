import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/index.ts";
import { readLeaderWorkDocuments, readLeaderWorkTasks, readTaskStageFacts } from "../src/work-index.ts";

// The work index on a project the planner has no statistics for: the state right after a bulk load, a restore or an
// upgrade. The planner then counts one Task in the project, and any join it is free to order reads the whole project
// once per Task. That is minutes on 5000 Tasks. What is asserted here is the rows each step of a statement handled,
// not how long it took.

const connectionString = process.env.TEST_DATABASE_URL!;
const schema = `el_work_plan_${randomUUID().replaceAll("-", "")}`;
const actor = "work-index-plan-test", now = "2026-10-28T00:00:00.000Z", count = 500, limit = 10;
const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
const tables = ["process_document", "document_revision", "task", "task_revision", "task_dependency", "task_attention_follow_up"];

/** `size` Tasks, each with its document; every one after the first depends on the first and waits for it. */
async function seed(projectId: string, size: number) {
  const id = (prefix: string, column = "g") => `md5('${projectId}${prefix}'||${column})::uuid`;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const insert = (sql: string, values: unknown[] = []) =>
      client.query(sql, [projectId, size, ...values]);
    await client.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Plan',$2)", [projectId, now]);
    await insert(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,adopted_revision_id,kind,status)
      SELECT $1,${id("d")},'Task '||g,1,${id("dr")},NULL,'task','draft' FROM generate_series(1,$2::int) g`);
    await insert(`INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,previous_revision_id,reason)
      SELECT $1,${id("d")},${id("dr")},'# Task '||g,'markdown',repeat('a',64),$3,$4,NULL,'bulk' FROM generate_series(1,$2::int) g`, [actor, now]);
    await insert(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,kind,content_document_id,content_revision_id)
      SELECT $1,${id("t")},1,${id("tr")},'Task '||g,'Visible acceptance',$3,'todo','implementation',${id("d")},${id("dr")} FROM generate_series(1,$2::int) g`, [actor]);
    await insert(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,kind,content_document_id,content_revision_id,basis_set_id,actor_id,reason,created_at)
      SELECT $1,${id("t")},${id("tr")},1,'Task '||g,'Visible acceptance',$3,'todo','implementation',${id("d")},${id("dr")},NULL,$3,'bulk',$4 FROM generate_series(1,$2::int) g`, [actor, now]);
    await insert(`INSERT INTO task_dependency(project_id,task_id,depends_on_task_id,actor_id,reason,created_at)
      SELECT $1,${id("t")},${id("t", "1")},$3,'after the first',$4 FROM generate_series(2,$2::int) g`, [actor, now]);
    await insert(`INSERT INTO task_attention_follow_up(project_id,task_id,task_revision_id,version,waiting_on,decision,action_taken,actor_id,reason,updated_at)
      SELECT $1,${id("t")},${id("tr")},1,jsonb_build_object('kind','task','id',${id("t", "1")}::text),'waiting','waits for the first',$3,'bulk',$4
      FROM generate_series(2,$2::int) g`, [actor, now]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

const projectId = randomUUID();
before(async () => {
  await migrate(connectionString, schema);
  for (const table of tables) await pool.query(`ALTER TABLE ${table} SET (autovacuum_enabled=false)`);
  // The statistics describe a few small projects; the project read below arrives after them and is never analyzed.
  for (let index = 0; index < 5; index++) await seed(randomUUID(), 3);
  for (const table of tables) await pool.query(`ANALYZE ${table}`);
  await seed(projectId, count);
});
after(async () => {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
});

interface PlanNode {
  "Node Type": string; "Relation Name"?: string; Alias?: string; Plans?: PlanNode[];
  "Actual Rows": number; "Actual Loops": number; "Rows Removed by Filter"?: number; "Rows Removed by Join Filter"?: number;
}

/** The step of a plan that handled the most rows, over all its loops. */
function busiest(node: PlanNode): { rows: number; step: string } {
  const own = {
    rows: (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0) + (node["Rows Removed by Join Filter"] ?? 0))
      * node["Actual Loops"],
    step: `${node["Node Type"]} ${node["Relation Name"] ?? ""} ${node.Alias ?? ""}`.trim(),
  };
  return (node.Plans ?? []).map(busiest).reduce((most, next) => next.rows > most.rows ? next : most, own);
}

test("the work index asks for each Task's facts by key, so it stays linear without statistics", async () => {
  const statements: Array<{ name: string; sql: string; values: unknown[] }> = [];
  // Not a pg.Pool, so the readers use it as it is and every statement they send is seen here.
  const recording = (name: string) => ({
    query: (sql: string, values: unknown[] = []) => {
      if (sql.startsWith("WITH facts")) statements.push({ name, sql, values });
      return pool.query(sql, values);
    },
  }) as unknown as pg.Pool;

  const tasks = await readLeaderWorkTasks(recording("tasks"), projectId, { view: "tasks", limit });
  assert.equal(tasks.total, count);
  assert.equal(tasks.items.length, limit);
  const documents = await readLeaderWorkDocuments(recording("documents"), projectId, { view: "documents", limit });
  assert.equal(documents.total, count);
  assert.equal(documents.items.length, limit);
  assert.equal((await readTaskStageFacts(recording("stages"), projectId)).length, count);
  assert.deepEqual(statements.map(statement => statement.name), ["tasks", "tasks", "documents", "documents", "stages"]);

  for (const { name, sql, values } of statements) {
    const explained = await pool.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, values);
    const most = busiest(explained.rows[0]["QUERY PLAN"][0].Plan as PlanNode);
    // Reading the whole project once per Task is count*count (250000 here); once per row of a page is count*limit.
    assert.ok(most.rows <= count * limit * 4, `${name}: ${most.step} handled ${most.rows} rows for ${count} Tasks`);
  }
});
