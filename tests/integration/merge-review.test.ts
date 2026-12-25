import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate } from "../../packages/adapter-postgres/src/index.js";
import { mergeReviewFacts } from "../../apps/coordinator/src/merge-review.js";
// @ts-expect-error The gate is plain JavaScript.
import { assessArchitecture } from "../../scripts/release/architecture-review.mjs";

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

test("what a review says of the checks comes with its verdict, and the Tasks that handed the PR in are named", async t => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url);
  await migrate(url);
  const pool = new pg.Pool({connectionString:url, max:1});
  t.after(() => pool.end());
  for (const table of ["ordinary_run_submission","runtime_run","delivery","role_session_binding","role_revision","consumer_observation","team_revision"])
    await pool.query(`CREATE TEMP TABLE ${table} AS SELECT * FROM public.${table} WITH NO DATA`);
  const project = randomUUID(), role = "b14ec6d9-348a-4737-96c1-42047d023bd8", revision = randomUUID(), session = randomUUID(), run = randomUUID();
  const [task, other, third, elsewhere, taskRevision] = Array.from({length:5}, () => randomUUID()), head = "e".repeat(40);
  await pool.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,created_at_utc) VALUES($1,$2,$3,1,'trial','2026-01-01Z')`,[project,role,revision]);
  await pool.query(`INSERT INTO role_session_binding(project_id,session_id,role_id,role_revision_id,created_at_utc) VALUES($1,$2,$3,$4,'2026-01-02Z')`,[project,session,role,revision]);
  await pool.query(`INSERT INTO team_revision(project_id,version,at,spec) VALUES($1,1,'2026-01-02Z',$2)`,[project,{members:[{actorId:"reviewer",sessionId:session}]}]);
  const deliver = (id: string | undefined, ref: string, evidence = "", more: {run?: string} = {}) => { const delivery = randomUUID();
    return pool.query(`INSERT INTO delivery(project_id,run_id,delivery_id,task_id,actor_id,submitted_by_actor_id,technical_result,technical_evidence,artifact_ref,artifact_revision)
      VALUES($1,$2,$3,$4,'reviewer','reviewer','passed',$5,$6,$7)`, [project,more.run ?? null,delivery,id,evidence,ref,head]).then(() => delivery); };
  // Signed: one record reviews three PRs, and what stands under a verdict is said of that one alone, in whatever marks a list has. What only talks about it in passing is handed on as it stands: whoever reads it may be told of a loosened check there.
  await pool.query(`INSERT INTO runtime_run(project_id,run_id,session_id,task_id,task_revision_id) VALUES($1,$2,$3,$4,$5)`,[project,run,session,task,taskRevision]);
  const signed = await deliver(task, "report", [`架构审核 team/repo#1 ${task} ${head} 通过`, "放松检查：有，第一个的", `架构审核 team/repo#2 ${task} ${head} 通过`, "- **放松检查**：没有", " 放松检查: 说不准，少跑了一组 ", "放松检查没写冒号", "### 放松检查：有，写在标题里", "另外说到放松检查：少了一组",
    `架构审核 team/repo#3 ${task} ${head} 通过`, "放松检查：有，第三个的"].join("\n"), {run});
  await pool.query(`INSERT INTO ordinary_run_submission(project_id,run_id,session_id,task_id,task_revision_id,delivery_id,submission_id,submitted_by,state,created_at_utc)
    VALUES($1,$2,$3,$4,$5,$6,$7,'reviewer','sealed','2026-01-05Z')`,[project,run,session,task,taskRevision,signed,randomUUID()]);
  // Recorded on the Delivery itself, in either of its two texts.
  const reviewed = await deliver(other, "https://github.com/Team/Repo/pull/2/files?w=1"), plain = await deliver(third, "https://github.com/team/repo/pull/2/");
  await deliver(elsewhere, "https://github.com/team/repo/pull/21"); await deliver(elsewhere, "https://github.com/my-team/repo/pull/2"); await deliver(elsewhere, "见 https://github.com/team/repo/pull/2");
  await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,review_verdict,evidence,reason,actor_id,created_at)
    VALUES($1,$2,$3,$4,'reviewer','agent','used','pass','看了','放松检查：有，门槛低了','reviewer','2026-01-06Z')`,[project,randomUUID(),third,plain]);
  const facts = await mergeReviewFacts(pool,project,"team/repo",2,"leader");
  assert.deepEqual(facts.reviews.map(r => [r.taskId,r.relaxed]), [[third,["有，门槛低了"]],[task,["没有","说不准，少跑了一组","没写冒号","有，写在标题里","另外说到放松检查：少了一组"]]]);
  // Reviewed beside others and without a line of its own: none is taken from them.
  const beside = await deliver(task, "report", [`架构审核 team/repo#7 ${task} ${head} 通过`, "放松检查：没有", `架构审核 team/repo#8 ${task} ${head} 通过`].join("\n"), {run});
  await pool.query(`INSERT INTO ordinary_run_submission(project_id,run_id,session_id,task_id,task_revision_id,delivery_id,submission_id,submitted_by,state,created_at_utc)
    VALUES($1,$2,$3,$4,$5,$6,$7,'reviewer','sealed','2026-01-05Z')`,[project,run,session,task,taskRevision,beside,randomUUID()]);
  assert.deepEqual((await mergeReviewFacts(pool,project,"team/repo",8,"leader")).reviews.map(r => [r.passed,r.relaxed]), [[true,[]]]);
  assert.deepEqual(facts.deliveredBy, [other,third].sort()); assert.ok(reviewed);
});

test("a verdict recorded on the reviewed Delivery counts for the PR and commit of that Delivery", async t => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url);
  await migrate(url);
  const pool = new pg.Pool({connectionString:url, max:1});
  t.after(() => pool.end());
  for (const table of ["ordinary_run_submission","runtime_run","delivery","role_session_binding","role_revision","consumer_observation","team_revision"]) {
    await pool.query(`CREATE TEMP TABLE ${table} AS SELECT * FROM public.${table} WITH NO DATA`);
  }
  const project = randomUUID(), role = "b14ec6d9-348a-4737-96c1-42047d023bd8", revision = randomUUID(), task = randomUUID();
  await pool.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,created_at_utc) VALUES($1,$2,$3,1,'trial','2026-01-01Z')`,[project,role,revision]);
  const seat = randomUUID();
  // The binding records who bound the Session (requirements); the architect's seat comes from the team.
  await pool.query(`INSERT INTO role_session_binding(project_id,session_id,role_id,role_revision_id,actor_id,created_at_utc)
    VALUES($1,$2,$3,$4,'requirements','2026-01-02Z')`,[project,seat,role,revision]);
  await seatTeam(pool, project, 1, "2026-01-02Z", seat, role);
  async function record(day: number, ref: string, head: string, verdict: string, actor = "architect") {
    const delivery = randomUUID();
    await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,artifact_ref,artifact_revision) VALUES($1,$2,$3,$4,$5)`,[project,delivery,task,ref,head]);
    await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,actor_id,review_verdict,created_at)
      VALUES($1,$2,$3,$4,$5,$5,$6,$7)`,[project,randomUUID(),task,delivery,actor,verdict,`2026-01-0${day}T12:00:00Z`]);
  }
  await record(3,"https://github.com/Team/Repo/pull/2","a".repeat(40),"changes");
  await record(4,"https://github.com/team/repo/pull/2/","b".repeat(40),"pass");
  await record(5,"https://github.com/team/repo/pull/22","c".repeat(40),"pass");
  await record(6,"https://github.com/team/repo/pull/2","d".repeat(40),"pass","someone-else");
  const facts = await mergeReviewFacts(pool,project,"team/repo",2,"leader");
  assert.deepEqual(facts.reviews.map(r => [r.taskId,r.head[0],r.verdict,r.passed]), [[task,"b","通过",true],[task,"a","要改",false]]);
});

test("the gate reads marker lines and verdicts on the Delivery as one record: the latest on the commit decides, opposite ones at the same time block", async t => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url);
  await migrate(url);
  const pool = new pg.Pool({connectionString:url, max:1});
  t.after(() => pool.end());
  for (const table of ["ordinary_run_submission","runtime_run","delivery","role_session_binding","role_revision","consumer_observation","team_revision"]) {
    await pool.query(`CREATE TEMP TABLE ${table} AS SELECT * FROM public.${table} WITH NO DATA`);
  }
  const role = "b14ec6d9-348a-4737-96c1-42047d023bd8", revision = randomUUID(), session = randomUUID(), head = "f".repeat(40);
  const files = ["packages/core/src/index.ts"];
  async function project() {
    const id = randomUUID(), task = randomUUID(), taskRevision = randomUUID();
    await pool.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,created_at_utc) VALUES($1,$2,$3,1,'trial','2026-01-01Z')`,[id,role,revision]);
    await pool.query(`INSERT INTO role_session_binding(project_id,session_id,role_id,role_revision_id,actor_id,created_at_utc)
      VALUES($1,$2,$3,$4,'requirements','2026-01-02Z')`,[id,session,role,revision]);
    await seatTeam(pool, id, 1, "2026-01-02Z", session, role);
    // A marker line in the architect's own sealed submission (the old path).
    const line = async (at: string, verdict: string) => {
      const run = randomUUID(), delivery = randomUUID(), reviewTask = randomUUID();
      await pool.query(`INSERT INTO runtime_run(project_id,run_id,session_id,task_id,task_revision_id) VALUES($1,$2,$3,$4,$5)`,[id,run,session,reviewTask,taskRevision]);
      await pool.query(`INSERT INTO delivery(project_id,run_id,delivery_id,task_id,actor_id,submitted_by_actor_id,technical_result,technical_evidence)
        VALUES($1,$2,$3,$4,'architect','architect','passed',$5)`,[id,run,delivery,reviewTask,`架构审核 team/repo#3 ${task} ${head} ${verdict}`]);
      await pool.query(`INSERT INTO ordinary_run_submission(project_id,run_id,session_id,task_id,task_revision_id,delivery_id,submission_id,submitted_by,state,created_at_utc)
        VALUES($1,$2,$3,$4,$5,$6,$7,'architect','sealed',$8)`,[id,run,session,reviewTask,taskRevision,delivery,randomUUID(),at]);
    };
    // A verdict recorded on the reviewed Delivery itself (the Flow path, 184).
    const observation = async (at: string, verdict: string) => {
      const delivery = randomUUID();
      await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,artifact_ref,artifact_revision) VALUES($1,$2,$3,'https://github.com/team/repo/pull/3',$4)`,[id,delivery,task,head]);
      await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,actor_id,review_verdict,created_at)
        VALUES($1,$2,$3,$4,'architect','architect',$5,$6)`,[id,randomUUID(),task,delivery,verdict,at]);
    };
    const gate = async () => {
      const facts = await mergeReviewFacts(pool,id,"team/repo",3,"leader");
      return { facts, result: assessArchitecture({ files, facts, chain:[{ sha:head, safe:true }], acceptedTasks:[task], linked:[] }) };
    };
    return { line, observation, gate };
  }

  // An old line says 通过, a later verdict on the Delivery says 要改: the merge is blocked.
  const a = await project();
  await a.line("2026-01-03T12:00:00Z","通过");
  await a.observation("2026-01-04T12:00:00Z","changes");
  const blocked = await a.gate();
  assert.deepEqual(blocked.facts.reviews.map((r: { verdict: string }) => r.verdict), ["要改","通过"]);
  assert.equal(blocked.result.missing.length, 1);
  assert.match(blocked.result.blockingVerdicts[0], /要改/);

  // The other way round: a line says 要改, a later verdict on the Delivery says 通过. The latest on the commit decides, as for two lines.
  const b = await project();
  await b.line("2026-01-03T12:00:00Z","要改");
  await b.observation("2026-01-04T12:00:00Z","pass");
  const passed = await b.gate();
  assert.deepEqual(passed.facts.reviews.map((r: { verdict: string }) => r.verdict), ["通过","要改"]);
  assert.deepEqual([passed.result.missing, passed.result.blockingVerdicts], [[], []]);

  // Opposite verdicts from the two sources at the same time block, whichever way round.
  for (const [lineVerdict, observed] of [["通过","changes"],["要改","pass"]]) {
    const c = await project();
    await c.line("2026-01-05T12:00:00Z",lineVerdict!);
    await c.observation("2026-01-05T12:00:00Z",observed!);
    const tied = await c.gate();
    assert.equal(tied.result.missing.length, 1, `${lineVerdict} + ${observed}`);
    assert.equal(tied.result.blockingVerdicts.length, 1);
  }
});

test("a verdict on the Delivery counts only from a reviewer qualified as for a line: not after the role is retired, nor under a revision not in effect", async t => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url);
  await migrate(url);
  const pool = new pg.Pool({connectionString:url, max:1});
  t.after(() => pool.end());
  for (const table of ["ordinary_run_submission","runtime_run","delivery","role_session_binding","role_revision","consumer_observation","role_trial_review","team_revision"]) {
    await pool.query(`CREATE TEMP TABLE ${table} AS SELECT * FROM public.${table} WITH NO DATA`);
  }
  const role = "b14ec6d9-348a-4737-96c1-42047d023bd8";
  async function reviewed(revisionState: string, retiredAt: string | null) {
    const project = randomUUID(), revision = randomUUID(), task = randomUUID(), delivery = randomUUID();
    await pool.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,created_at_utc) VALUES($1,$2,$3,1,$4,'2026-01-01Z')`,[project,role,revision,revisionState]);
    const seat = randomUUID();
    await pool.query(`INSERT INTO role_session_binding(project_id,session_id,role_id,role_revision_id,actor_id,created_at_utc)
      VALUES($1,$2,$3,$4,'requirements','2026-01-02Z')`,[project,seat,role,revision]);
    await seatTeam(pool, project, 1, "2026-01-02Z", seat, role);
    if (retiredAt) await pool.query(`INSERT INTO role_trial_review(project_id,review_id,role_id,revision_id,decision,effect_evidence,effect_evidence_refs,
      cost_evidence,cost_evidence_refs,baseline_comparison,actor_id,reason,created_at_utc) VALUES($1,$2,$3,$4,'retire','e','["r"]','c','["r"]','b','owner','retired',$5)`,
      [project,randomUUID(),role,revision,retiredAt]);
    await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,artifact_ref,artifact_revision) VALUES($1,$2,$3,'https://github.com/team/repo/pull/4',$4)`,
      [project,delivery,task,"9".repeat(40)]);
    await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,actor_id,review_verdict,created_at)
      VALUES($1,$2,$3,$4,'architect','architect','pass','2026-01-05T12:00:00Z')`,[project,randomUUID(),task,delivery]);
    return (await mergeReviewFacts(pool,project,"team/repo",4,"leader")).reviews.length;
  }
  assert.equal(await reviewed("trial", null), 1);
  assert.equal(await reviewed("trial", "2026-01-04T00:00:00Z"), 0, "retired before the verdict");
  assert.equal(await reviewed("trial", "2026-01-06T00:00:00Z"), 1, "retired after the verdict");
  assert.equal(await reviewed("candidate", null), 0, "a revision never accepted");
});

/** One team revision whose architecture member signs as `architect` in the given Session. */
async function seatTeam(pool: pg.Pool, project: string, version: number, at: string, sessionId: string, roleId: string) {
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,$2,$3,'owner','seat',$4)",
    [project, version, { members: [{ name: "architecture", actorId: "architect", roleId, sessionId }], routes: [] }, at]);
}

test("a verdict on the Delivery counts from the architect's seat at that time, whoever bound the Session; not after the seat moved to an unbound Session", async t => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url);
  await migrate(url);
  const pool = new pg.Pool({connectionString:url, max:1});
  t.after(() => pool.end());
  for (const table of ["ordinary_run_submission","runtime_run","delivery","role_session_binding","role_revision","consumer_observation","role_trial_review","team_revision"]) {
    await pool.query(`CREATE TEMP TABLE ${table} AS SELECT * FROM public.${table} WITH NO DATA`);
  }
  const project = randomUUID(), role = "b14ec6d9-348a-4737-96c1-42047d023bd8", revision = randomUUID(), task = randomUUID();
  const bound = randomUUID(), unbound = randomUUID();
  await pool.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,created_at_utc) VALUES($1,$2,$3,1,'trial','2026-01-01Z')`,[project,role,revision]);
  await pool.query(`INSERT INTO role_session_binding(project_id,session_id,role_id,role_revision_id,actor_id,created_at_utc)
    VALUES($1,$2,$3,$4,'requirements','2026-01-02Z')`,[project,bound,role,revision]);
  await seatTeam(pool, project, 1, "2026-01-02Z", bound, role);
  // On the 5th the team moves the architect to a Session no one bound to the role.
  await seatTeam(pool, project, 2, "2026-01-05Z", unbound, role);
  const record = async (day: number, head: string) => {
    const delivery = randomUUID();
    await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,artifact_ref,artifact_revision) VALUES($1,$2,$3,'https://github.com/team/repo/pull/6',$4)`,
      [project,delivery,task,head]);
    await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,actor_id,review_verdict,created_at)
      VALUES($1,$2,$3,$4,'architect','architect','pass',$5)`,[project,randomUUID(),task,delivery,`2026-01-0${day}T12:00:00Z`]);
  };
  await record(4, "4".repeat(40));
  await record(6, "6".repeat(40));
  const facts = await mergeReviewFacts(pool,project,"team/repo",6,"leader");
  assert.deepEqual(facts.reviews.map(r => [r.head[0], r.reviewer, r.sessionId]), [["4", "architect", bound]]);
  // The binder is never the reviewer: a binding whose actor_id is the architect but whose Session is not its seat does not count.
  const other = randomUUID();
  await pool.query(`INSERT INTO role_session_binding(project_id,session_id,role_id,role_revision_id,actor_id,created_at_utc)
    VALUES($1,$2,$3,$4,'architect','2026-01-02Z')`,[project,other,role,revision]);
  assert.equal((await mergeReviewFacts(pool,project,"team/repo",6,"leader")).reviews.length, 1);
});
