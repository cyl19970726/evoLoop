import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate } from "../../packages/adapter-postgres/src/index.js";
import { mergeReviewFacts } from "../../apps/coordinator/src/merge-review.js";

test("reviews require a binding at signing time and preserve ordered verdicts", async t => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url);
  await migrate(url);
  const pool = new pg.Pool({connectionString:url, max:1});
  t.after(() => pool.end());
  // Each timestamp is explicit so late role bindings and verdict order do not depend on wall time.
  for (const table of ["ordinary_run_submission","runtime_run","delivery","role_session_binding","role_revision"]) {
    await pool.query(`CREATE TEMP TABLE ${table} AS SELECT * FROM public.${table} WITH NO DATA`);
  }
  const project = randomUUID(), role = "b14ec6d9-348a-4737-96c1-42047d023bd8", revision = randomUUID();
  const session = randomUUID(), task = randomUUID(), taskRevision = randomUUID(), head = "e".repeat(40);
  await pool.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,created_at_utc)
    VALUES($1,$2,$3,1,'trial','2026-01-01Z')`,[project,role,revision]);
  await pool.query(`INSERT INTO role_session_binding(project_id,session_id,role_id,role_revision_id,created_at_utc)
    VALUES($1,$2,$3,$4,'2026-01-03Z')`,[project,session,role,revision]);
  async function sign(day: number, verdict: string, signer = "reviewer", submittingSession = session) {
    const run = randomUUID(), delivery = randomUUID();
    await pool.query(`INSERT INTO runtime_run(project_id,run_id,session_id,task_id,task_revision_id)
      VALUES($1,$2,$3,$4,$5)`,[project,run,submittingSession,task,taskRevision]);
    await pool.query(`INSERT INTO delivery(project_id,run_id,delivery_id,task_id,actor_id,submitted_by_actor_id,
      technical_result,technical_evidence) VALUES($1,$2,$3,$4,$5,$5,'passed',$6)`,
      [project,run,delivery,task,signer,`架构审核 team/repo#2 ${task} ${head} ${verdict}`]);
    await pool.query(`INSERT INTO ordinary_run_submission(project_id,run_id,session_id,task_id,task_revision_id,
      delivery_id,submission_id,submitted_by,state,created_at_utc) VALUES($1,$2,$3,$4,$5,$6,$7,'reviewer','sealed',$8)`,
      [project,run,submittingSession,task,taskRevision,delivery,randomUUID(),`2026-01-0${day}T12:00:00Z`]);
  }
  await sign(2,"通过");
  await sign(4,"通过");
  await sign(5,"要改");
  await sign(6,"要使用者定");
  await sign(7,"通过","another signer");
  await sign(8,"通过","reviewer",randomUUID());
  const facts = await mergeReviewFacts(pool,project,"team/repo",2,"leader");
  assert.deepEqual(facts.reviews.map(r => [r.verdict,r.passed,r.roleRevisionId]), [
    ["要使用者定",false,revision],["要改",false,revision],["通过",true,revision],
  ]);
});
