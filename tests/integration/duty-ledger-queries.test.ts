// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { migrate } from "../../packages/adapter-postgres/src/index.js";
import { LEDGER_QUERIES, collectLedgerData, periodFrom } from "../../scripts/duty-ledger.mjs";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/\/evoloop(?:_[a-z0-9]+)*_test(?:\?|$)/.test(url)) throw new Error("Use a dedicated evoloop_*_test database");
const schema = `duty_ledger_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const runCli = promisify(execFile);
const script = fileURLToPath(new URL("../../scripts/duty-ledger.mjs", import.meta.url));

async function trialRole(pool: pg.Pool, projectId: string, title: string, reviewAtUtc: string, reviewedAtUtc: string | null): Promise<string> {
  const roleId = randomUUID(), revisionId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,trial_started_at_utc,review_at_utc)
      VALUES($1,$2,1,$3,'trial','fixture','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z',$4)`, [projectId, roleId, revisionId, reviewAtUtc]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial',$4::jsonb,'fixture','fixture','2026-11-01T00:00:00Z',$5)`,
      [projectId, roleId, revisionId, JSON.stringify({ title, roleClass: "business" }), reviewAtUtc]);
    if (reviewedAtUtc) await client.query(`INSERT INTO role_trial_review(project_id,review_id,role_id,revision_id,decision,effect_evidence,effect_evidence_refs,
        cost_evidence,cost_evidence_refs,baseline_comparison,actor_id,reason,created_at_utc)
      VALUES($1,$2,$3,$4,'continue-trial','fixture','[]'::jsonb,'fixture','[]'::jsonb,'fixture','fixture','fixture',$5)`,
      [projectId, randomUUID(), roleId, revisionId, reviewedAtUtc]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
  return roleId;
}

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
  const projectId = randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Duty ledger queries',now())", [projectId]);
  // "Continue trial" moves the review date on, so a review from before the current date does not settle it.
  const lapsed = await trialRole(pool, projectId, "续过又到期", "2026-11-20T00:00:00Z", "2026-11-05T00:00:00Z");
  const reviewed = await trialRole(pool, projectId, "已回看", "2026-11-20T00:00:00Z", "2026-11-21T00:00:00Z");
  const never = await trialRole(pool, projectId, "从未回看", "2026-11-20T00:00:00Z", null);

  const scoped = new URL(url);
  scoped.searchParams.set("options", `-c search_path=${schema}`);
  const period = periodFrom({ start: "2026-11-17", end: "2026-11-23" });
  const data = await collectLedgerData(scoped.toString(), projectId, period);

  assert.deepEqual(Object.keys(data).sort(), Object.keys(LEDGER_QUERIES).sort());
  const roles = new Map(data.roles.map((role: { role_id: string; title: string; role_class: string; reviewed: boolean }) =>
    [role.role_id, [role.title, role.role_class, role.reviewed]]));
  assert.deepEqual(roles.get(lapsed), ["续过又到期", "business", false]);
  assert.deepEqual(roles.get(reviewed), ["已回看", "business", true]);
  assert.deepEqual(roles.get(never), ["从未回看", "business", false]);
  for (const [key, rows] of Object.entries(data)) if (key !== "roles") assert.deepEqual(rows, [], key);

  await t.test("all CLI formats report no sessions and exit 2 on empty reads", async () => {
    const message = "没有读到任何会话，先核对项目 id";
    for (const id of [randomUUID(), projectId]) {
      for (const format of ["markdown", "text", "json"]) {
        await assert.rejects(runCli(process.execPath, [script, "--project", id, "--start", "2026-11-17", "--end", "2026-11-23", "--format", format], {
          env: { ...process.env, EVOLOOP_METRICS_DATABASE_URL: scoped.toString() },
        }), (error: Error & { code?: number; stdout?: string; stderr?: string }) => {
          assert.equal(error.code, 2, format);
          assert.equal(error.stderr, "");
          if (format === "json") assert.deepEqual(JSON.parse(error.stdout!).error, { code: "NO_SESSIONS", message });
          else assert.ok(error.stdout?.includes(message), format);
          return true;
        });
      }
    }
  });

  await t.test("multiple links choose the oldest session relay with a stable tie-break", async () => {
    // CTEs feed the real query a fan-out without changing the production unique constraint on observation links.
    const { rows } = await pool.query(`WITH
      task_acceptance_observation_link(project_id, relay_id, observation_id) AS (
        VALUES ($1::uuid,20,1), ($1,30,1), ($1,10,1), ($1,5,1), ($1,40,2)
      ),
      task_acceptance_relay(project_id, relay_id, created_at, session_id) AS (
        VALUES ($1::uuid,20,'2026-11-21T00:00:00Z'::timestamptz,'later'),
               ($1,30,'2026-11-20T00:00:00Z','tied-later-id'),
               ($1,10,'2026-11-20T00:00:00Z','winner'),
               ($1,5,'2026-11-19T00:00:00Z',null),
               ($1,40,'2026-11-21T00:00:00Z','outside-window')
      ),
      consumer_observation(project_id, observation_id, created_at, result) AS (
        VALUES ($1::uuid,1,'2026-11-22T00:00:00Z'::timestamptz,'used'),
               ($1,2,$3::timestamptz,'failed')
      )
      ${LEDGER_QUERIES.reviews.sql}`, [projectId, period.start, period.end]);
    assert.deepEqual(rows.map(({ observation_id, result, session_id }) => [observation_id, result, session_id]), [[1, "used", "winner"]]);
  });

  await t.test("a delivery keeps its observation recorded after the report window", async () => {
    const { rows } = await pool.query(`WITH
      delivery(project_id, delivery_id, created_at) AS (
        VALUES ($1::uuid,1,$2::timestamptz), ($1,2,$3::timestamptz)
      ),
      consumer_observation(project_id, delivery_id, result, created_at) AS (
        VALUES ($1::uuid,1,'used','2026-11-24T00:00:00Z'::timestamptz),
               ($1,2,'failed','2026-11-24T00:00:00Z')
      )
      ${LEDGER_QUERIES.observations.sql}`, [projectId, period.start, period.end]);
    assert.deepEqual(rows, [{ delivery_id: 1, result: "used" }]);
  });
});
