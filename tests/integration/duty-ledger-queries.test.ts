// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "../../packages/adapter-postgres/src/index.js";
import { WorkflowService } from "../../packages/core/src/index.js";
import { LEDGER_QUERIES, buildLedger, collectLedgerData, periodFrom } from "../../scripts/duty-ledger.mjs";
import { withReadOnlyMetrics } from "../../scripts/lib/metrics-read-only.mjs";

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
test("duty-ledger queries against the current PostgreSQL schema", async t => {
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
  const reviewed = await trialRole(pool, projectId, "已回看", "2026-11-20T00:00:00Z", "2026-11-20T00:00:00Z");
  const never = await trialRole(pool, projectId, "从未回看", "2026-11-20T00:00:00Z", null);

  const scoped = new URL(url);
  scoped.searchParams.set("options", `-c search_path=${schema}`);
  const period = periodFrom({ start: "2026-11-17", end: "2026-11-23" });
  await t.test("a continued trial is overdue again unless reviewed on or after its current review date", async () => {
    const data = await collectLedgerData(scoped.toString(), projectId, period);
    assert.deepEqual(Object.keys(data).sort(), Object.keys(LEDGER_QUERIES).sort());
    const roles = new Map(data.roles.map((role: { role_id: string; title: string; role_class: string; reviewed: boolean }) =>
      [role.role_id, [role.title, role.role_class, role.reviewed]]));
    assert.deepEqual(roles.get(lapsed), ["续过又到期", "business", false]);
    assert.deepEqual(roles.get(reviewed), ["已回看", "business", true]);
    assert.deepEqual(roles.get(never), ["从未回看", "business", false]);
    for (const [key, rows] of Object.entries(data)) if (key !== "roles") assert.deepEqual(rows, [], key);

    const ledger = buildLedger({ projectId, period, data });
    const overdueIds = ledger.duties.flatMap(duty => duty.roles.filter(role => role.overdue).map(role => role.roleId));
    assert.deepEqual(overdueIds.sort(), [lapsed, never].sort());
    assert.equal(ledger.totals.rolesOverdue, 2);
  });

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

  await t.test("delivery and review SQL include the start and exclude the end, and reviews choose one relay", async () => {
    const workflow = new WorkflowService({
      uow: new PostgresUnitOfWork(pool),
      clock: { now: () => "2026-11-01T00:00:00Z" },
      ids: { next: randomUUID },
      hasher: { hash: text => createHash("sha256").update(text).digest("hex") },
    });
    const taskId = randomUUID();
    const created = await workflow.execute({ actorId: "fixture", projectIds: [projectId], permissions: ["task"] }, {
      type: "task.create", projectId, operationId: randomUUID(), taskId, owner: lapsed,
      title: "Ledger window", content: "Fixture for the ledger time window.", acceptance: "Read the exact rows.",
    });
    assert.equal(created.status, "applied", JSON.stringify(created));

    const beforeStart = new Date(Date.parse(period.start) - 1000).toISOString();
    const duringWindow = "2026-11-22T00:00:00.000Z";
    const afterEnd = new Date(Date.parse(period.end) + 1000).toISOString();
    const [before, start, inside, end, after] = [
      { at: beforeStart, result: "failed" },
      { at: period.start, result: "used" },
      { at: duringWindow, result: "notUsed" },
      { at: period.end, result: "failed" },
      { at: afterEnd, result: "used" },
    ].map(row => ({ ...row, deliveryId: randomUUID(), observationId: randomUUID() }));
    const recordObservation = (id: string, deliveryId: string, result: string, at: string) =>
      pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,
        observer,observer_kind,result,evidence,reason,actor_id,created_at)
        VALUES($1,$2,$3,$4,'reviewer','agent',$5,'fixture','fixture','reviewer',$6)`,
      [projectId, id, taskId, deliveryId, result, at]);
    for (const row of [before, start, inside, end, after]) {
      await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,
        artifact_ref,artifact_revision,content_hash,technical_result,technical_evidence,reason,actor_id,created_at)
        VALUES($1,$2,$3,$4,'fixture:ledger','r1',$5,'passed','fixture','fixture','fixture',$6)`,
      [projectId, row.deliveryId, taskId, created.revisionId, "a".repeat(64), row.at]);
      await recordObservation(row.observationId, row.deliveryId, row.result, row.at);
    }
    const lateObservationId = randomUUID();
    await recordObservation(lateObservationId, start.deliveryId, "failed", afterEnd);

    const bounds = [projectId, period.start, period.end];
    await withReadOnlyMetrics(scoped.toString(), async query => {
      const deliveries = await query(LEDGER_QUERIES.deliveries.sql, bounds);
      assert.deepEqual(deliveries.map(({ delivery_id, created_at }) => [delivery_id, created_at.toISOString()]).sort(),
        [start, inside].map(row => [row.deliveryId, row.at]).sort(), "deliveries by delivery time");

      const observations = await query(LEDGER_QUERIES.observations.sql, bounds);
      assert.deepEqual(observations.map(({ delivery_id, result }) => [delivery_id, result]).sort(), [
        [start.deliveryId, "used"], [inside.deliveryId, "notUsed"], [start.deliveryId, "failed"],
      ].sort(), "delivery outcomes include a later observation of an in-window delivery");

      // The link table only allows one link per observation. Feed the real query
      // extra relay links with CTEs to test its defensive deduplication without weakening that constraint.
      const reviews = await query(`WITH
        task_acceptance_observation_link(project_id, relay_id, observation_id) AS (
          VALUES ($1::uuid,20,$4::uuid), ($1,30,$4), ($1,10,$4), ($1,5,$4),
                 ($1,40,$5::uuid), ($1,50,$6::uuid), ($1,60,$7::uuid), ($1,70,$8::uuid), ($1,80,$9::uuid)
        ),
        task_acceptance_relay(project_id, relay_id, created_at, session_id) AS (
          VALUES ($1::uuid,20,$2::timestamptz - interval '1 second','later'),
                 ($1,30,$2 - interval '2 seconds','tied-later-id'),
                 ($1,10,$2 - interval '2 seconds','winner'),
                 ($1,5,$2 - interval '3 seconds',null),
                 ($1,40,$2 - interval '2 seconds','before-start'),
                 ($1,50,$2,'inside-window'),
                 ($1,60,$3::timestamptz - interval '1 second','at-end'),
                 ($1,70,$3,'after-end'),
                 ($1,80,$3,'later-observation')
        )
        ${LEDGER_QUERIES.reviews.sql}`, [
        ...bounds, start.observationId, before.observationId, inside.observationId, end.observationId, after.observationId, lateObservationId,
      ]);
      assert.deepEqual(reviews.map(({ observation_id, result, created_at, session_id }) =>
        [observation_id, result, created_at.toISOString(), session_id]).sort(), [
        [start.observationId, "used", period.start, "winner"],
        [inside.observationId, "notUsed", duringWindow, "inside-window"],
      ].sort(), "review observations by their own time, using the oldest session relay and stable tie-break");
    });
  });
});
