// The team growth rules end to end on real rows (DEC-038, DEC-055): a trial Role past its review date blocks a new business Session and gets one review
// Task through the real `task.create`; a written exception travels into the reservation's event; the recorded review lifts the first block and the
// unproven addition remains the second. Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { assertStaffingAllows, type StaffingGateDeps } from "../../apps/coordinator/src/staffing/gate.js";
import { reviewTaskExists, reviewTaskId, TrialReviewPump, type ReviewTaskGrant } from "../../apps/coordinator/src/staffing/review-pump.js";

const database = process.env.TEST_DATABASE_URL;
if (!database || !/^\/evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(database).pathname)) throw new Error("A dedicated evoloop_*_test database is required");

const day = 86_400_000;
const seedRole = async (pool: pg.Pool, projectId: string, roleId: string, proposal: Record<string, unknown>, reviewInDays: number) => {
  const client = await pool.connect(), revisionId = randomUUID();
  const started = new Date(Date.now() - 20 * day).toISOString(), review = new Date(Date.now() + reviewInDays * day).toISOString();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,trial_started_at_utc,review_at_utc)
      VALUES($1,$2,1,$3,'trial','fixture',$4,$4,$5)`, [projectId, roleId, revisionId, started, review]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial',$4::jsonb,'fixture','integration fixture',$5,$6)`, [projectId, roleId, revisionId, JSON.stringify(proposal), started, review]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
};

test("a due trial blocks a business Session, becomes one review Task, and stops blocking once the review is recorded", async t => {
  const schema = `el_staffing_it_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); const admin = new pg.Client({ connectionString: database }); await admin.connect(); try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } });
  const projectId = randomUUID(), leader = randomUUID(), dev = randomUUID();
  const decider: Principal = { actorId: "decider", projectIds: [projectId], permissions: ["read", "write", "task", "document", "session", "management"], decisions: true };
  const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") }, requireTaskStage: true, requireCompletionBoundary: true });
  const applied = async (command: Record<string, unknown>) => {
    const result = await workflow.execute(decider, { projectId, operationId: randomUUID(), ...command } as never);
    assert.equal(result.status, "applied", JSON.stringify(result));
    return result;
  };
  await applied({ type: "project.create", title: "Staffing" });
  await seedRole(pool, projectId, leader, { title: "Leader", roleClass: "system", templateKey: "lead" }, 30);
  await seedRole(pool, projectId, dev, { title: "功能开发", roleClass: "business" }, -3);
  const tasks = async () => (await pool.query("SELECT task_id,title,owner,state FROM task WHERE project_id=$1 ORDER BY title", [projectId])).rows;

  const first = await workflow.getStaffingCheck(decider, projectId);
  assert.deepEqual(first.trialsDue.map(item => [item.roleId, item.title, item.layer, item.daysOverdue]), [[dev, "功能开发", "business", 3]]);
  assert.deepEqual(first.blockers.map(item => item.code), ["TRIAL_REVIEW_OVERDUE"]);
  assert.equal(first.lastAddition, null);

  const gate: StaffingGateDeps = { configuration: async () => ({ enabled: true, projectIds: [projectId], idleDays: 3 }),
    check: (principal, project, options) => workflow.getStaffingCheck(principal, project, options), dynamicSessionIds: async () => [] };
  await assert.rejects(assertStaffingAllows(gate, decider, { projectId, roleId: dev }), (error: unknown) => error instanceof DomainError && error.code === "TRIAL_REVIEW_OVERDUE");
  await assertStaffingAllows(gate, decider, { projectId, roleId: leader });

  // The pump makes the review Task through the real command, once.
  const refusals: string[] = [];
  const pump = new TrialReviewPump({ canWrite: () => true, grants: async () => [{ projectId, actorId: decider.actorId, owner: leader, consumer: "requirements-agent" }],
    principal: async () => decider, check: (principal, project) => workflow.getStaffingCheck(principal, project),
    taskExists: async (principal, project, taskId) => {
      try { await workflow.getTask(principal, project, taskId); return true; }
      catch (error) { if (error instanceof DomainError && error.code === "NOT_FOUND") return false; throw error; }
    },
    createTask: (principal, command) => workflow.execute(principal, command),
    onRefused: (_project, _task, code) => refusals.push(code), onError: error => { throw error; } }, 60_000);
  await pump.tick(); await pump.tick();
  assert.deepEqual(refusals, []);
  const reviewAt = first.trialsDue[0]!.reviewAtUtc, taskId = reviewTaskId(projectId, dev, reviewAt);
  assert.deepEqual(await tasks(), [{ task_id: taskId, title: `试行回看：功能开发（${reviewAt.slice(0, 10)} 到期）（UTC）`, owner: leader, state: "todo" }], "one Task, owned by the configured Role");
  assert.deepEqual((await pool.query("SELECT stage_id,no_stage_reason FROM task_stage WHERE task_id=$1", [taskId])).rows.map(row => [row.stage_id, !!row.no_stage_reason]), [[null, true]]);
  assert.deepEqual((await pool.query("SELECT consumer,acceptance_mode,completion_boundary FROM task_proposal WHERE task_id=$1", [taskId])).rows,
    [{ consumer: "requirements-agent", acceptance_mode: "independent_agent", completion_boundary: "delivered" }]);

  // A business Session added with a written exception keeps the reason in its reservation event, and is then the unproven last addition.
  const sessionId = randomUUID();
  const reservation = { projectId, operationId: randomUUID(), type: "runtime.session.reserve" as const, sessionId, roleId: dev, cwd: "/tmp/evoloop-staffing", authorizationScope: "project", model: "gpt-6",
    sandbox: "danger-full-access" as const, approvalPolicy: "never" as const, staffingException: "起步配置：先放一个开发" };
  const bypassed = await assertStaffingAllows(gate, decider, reservation);
  const reserved = await workflow.execute(decider, reservation, bypassed);
  assert.equal(reserved.status, "applied");
  assert.deepEqual(await workflow.execute(decider, reservation), reserved, "replay returns the original result without judging the gate again");
  assert.deepEqual((await pool.query("SELECT kind,detail FROM runtime_record_event WHERE project_id=$1 AND session_id=$2", [projectId, sessionId])).rows,
    [{ kind: "session.reserved", detail: "Session reserved before external creation; staffing exception (TRIAL_REVIEW_OVERDUE): 起步配置：先放一个开发" }]);
  const second = await workflow.getStaffingCheck(decider, projectId);
  assert.equal(second.lastAddition?.sessionId, sessionId);
  assert.equal(second.lastAddition?.proven, false);
  assert.deepEqual(second.blockers.map(item => item.code), ["TRIAL_REVIEW_OVERDUE", "LAST_ADDITION_UNPROVEN"]);
  assert.deepEqual(second.team.map(row => [row.title, row.layer, row.openSessions]), [["Leader", "system", 0], ["功能开发", "business", 1]]);

  // The review is recorded: the trial is no longer due and no second Task is made; the unproven addition still blocks the next one.
  await applied({ type: "role.review", roleId: dev, expectedVersion: 1, decision: "continue-trial", effectEvidence: "三周里承接 12 件，被接受 9 件", effectEvidenceRefs: [`task:${taskId}`],
    costEvidence: "已记花费 40 美元", costEvidenceRefs: ["ledger:2026-11"], baselineComparison: "比基线多完成 5 件", reason: "继续试行两周",
    nextReviewAtUtc: new Date(Date.now() + 14 * day).toISOString() });
  await pump.tick();
  const third = await workflow.getStaffingCheck(decider, projectId);
  assert.deepEqual(third.trialsDue, []);
  assert.deepEqual(third.blockers.map(item => item.code), ["LAST_ADDITION_UNPROVEN"]);
  assert.equal((await tasks()).length, 1);
  await assert.rejects(assertStaffingAllows(gate, decider, { projectId, roleId: dev }), (error: unknown) => error instanceof DomainError && error.code === "LAST_ADDITION_UNPROVEN");
  await assertStaffingAllows(gate, decider, { projectId, roleId: dev, staffingException: "第二个开发：第一个的任务已排满" });
});

// Core journals a refused command under its operation id and replays the refusal for that id; the same id with a different command is OPERATION_REUSED.
// The pump therefore uses a new operation id for every attempt and lets only the fixed Task id prevent a second Task.
test("a refused review Task is tried afresh: a corrected grant is not a reused operation, and once the owner exists the Tasks are made", async t => {
  const schema = `el_staffing_retry_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); const admin = new pg.Client({ connectionString: database }); await admin.connect(); try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } });
  const projectId = randomUUID(), dev = randomUUID(), design = randomUUID(), firstOwner = randomUUID(), secondOwner = randomUUID();
  const decider: Principal = { actorId: "decider", projectIds: [projectId], permissions: ["read", "write", "task", "document", "session", "management"], decisions: true };
  const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") }, requireTaskStage: true, requireCompletionBoundary: true });
  assert.equal((await workflow.execute(decider, { type: "project.create", projectId, operationId: randomUUID(), title: "Staffing retry" } as never)).status, "applied");
  await seedRole(pool, projectId, dev, { title: "功能开发", roleClass: "business" }, -3);
  await seedRole(pool, projectId, design, { title: "方案审阅", roleClass: "business" }, -2);
  const tasks = async () => (await pool.query("SELECT task_id,owner FROM task WHERE project_id=$1 ORDER BY task_id", [projectId])).rows;
  const journal = async () => (await pool.query<{ status: string; created_at: Date }>(
    "SELECT result->>'status' AS status, created_at FROM operation_journal WHERE project_id=$1 AND command_type='task.create' ORDER BY created_at", [projectId])).rows;

  const reviewTasks = (await workflow.getStaffingCheck(decider, projectId)).trialsDue.map(item => reviewTaskId(projectId, item.roleId, item.reviewAtUtc));
  assert.equal(reviewTasks.length, 2);

  const poll = 55 * 60_000, start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  // The grant names an owner Role that is not recorded yet, so task.create refuses.
  let grant: ReviewTaskGrant = { projectId, actorId: decider.actorId, owner: firstOwner, consumer: "requirements-agent" };
  const refusals: string[] = [], errors: unknown[] = [];
  const pump = new TrialReviewPump({ canWrite: () => true, grants: async () => [grant], principal: async () => decider,
    check: (principal, project) => workflow.getStaffingCheck(principal, project),
    taskExists: (principal, project, taskId) => reviewTaskExists(() => workflow.getTask(principal, project, taskId)),
    createTask: (principal, command) => workflow.execute(principal, command),
    onRefused: (_project, _task, code) => refusals.push(code), onError: error => errors.push(error) }, poll);

  await pump.tick();
  assert.deepEqual(refusals, ["TASK_OWNER_ROLE_REQUIRED", "TASK_OWNER_ROLE_REQUIRED"], "both due trials are refused, each said once");
  assert.deepEqual([await tasks(), errors], [[], []]);

  // The configuration is corrected to another owner. An operation id derived from the Role and date would now be OPERATION_REUSED and stop the round.
  grant = { ...grant, owner: secondOwner };
  await pump.tick();
  assert.deepEqual([await tasks(), errors], [[], []], "still refused, as a fresh attempt, and nothing thrown");

  // With 55-minute polls the last eligible poll within a day is 26 rounds later (23h50m).
  for (let round = 1; round <= 57; round++) {
    t.mock.timers.tick(poll);
    if (round === 31) await seedRole(pool, projectId, secondOwner, { title: "Leader", roleClass: "system", templateKey: "lead" }, 30);
    await pump.tick();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(await tasks(), [...reviewTasks].sort().map(task_id => ({ task_id, owner: secondOwner })));
  assert.equal(refusals.length, 2, "a refusal is said once per Task");
  const rows = await journal();
  const rounds = (status: string) => rows.filter(row => row.status === status).map(row => (row.created_at.getTime() - start) / poll);
  assert.deepEqual(rounds("rejected"), [0, 0, 0, 0, 2, 2, 6, 6, 14, 14, 30, 30], "each grant change or eligible retry is a fresh operation");
  assert.deepEqual(rounds("applied"), [56, 56], "both Tasks must be created within 24 hours of their last refusal");
});

test("review proof follows the signing Session, governing closure and exact rework source", async t => {
  const schema = `el_staff_proof_${randomUUID().replaceAll("-", "")}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    const admin = new pg.Client({ connectionString: database }); await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const projectId = randomUUID(), owner = randomUUID(), author = randomUUID(), reviewer = randomUUID(), successor = randomUUID();
  const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["read", "write", "task", "document", "session", "management"], decisions: true };
  const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() },
    ids: { next: randomUUID }, hasher: { hash: s => createHash("sha256").update(s).digest("hex") } });
  const apply = async (command: Record<string, unknown>) => {
    const outcome = await workflow.execute(lead, { projectId, operationId: randomUUID(), ...command } as never);
    assert.equal(outcome.status, "applied", JSON.stringify(outcome)); return outcome;
  };
  await apply({ type: "project.create", title: "Staffing review proof" });
  await seedRole(pool, projectId, owner, { title: "Business", roleClass: "business" }, 30);
  const reserve = (sessionId: string) => apply({ type: "runtime.session.reserve", sessionId, roleId: owner, cwd: "/tmp/proof",
    authorizationScope: "project", model: "gpt-6", sandbox: "danger-full-access", approvalPolicy: "never" });
  await reserve(author); await reserve(reviewer);
  const task = async () => {
    const taskId = randomUUID();
    const created = await apply({ type: "task.create", taskId, title: "Review", content: "验收样本。关闭后下一步：无", acceptance: "Review evidence",
      owner, consumer: "qa", acceptanceTarget: "business_session" });
    await apply({ type: "task.start", taskId, expectedVersion: created.version, reason: "fixture" });
    const { revision } = await workflow.getTask(lead, projectId, taskId);
    return { taskId, revisionId: revision.id, basis: revision.basisSetId, version: revision.version };
  };
  type Sample = Awaited<ReturnType<typeof task>>;
  const makeRun = async (s: Sample, sessionId: string, input: string) => {
    const runId = randomUUID();
    await pool.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,
      state,version,native_turn_id,actor_id,created_at,updated_at,execution_profile_snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'completed',1,$10,'lead',now(),now(),NULL)`,
      [projectId,runId,s.taskId,s.revisionId,s.basis,sessionId,randomUUID(),input,createHash("sha256").update(input).digest("hex"),randomUUID()]);
    return runId;
  };
  const deliver = async (s: Sample, runId: string | null, submitter = "developer") => {
    const id = randomUUID();
    await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,run_id,artifact_ref,artifact_revision,content_hash,
      technical_result,technical_evidence,reason,actor_id,submitted_by_actor_id,source_run_version,created_at)
      VALUES($1,$2,$3,$4,$5,'fixture:report','r1',$6,'passed','tested','delivered','lead',$7,1,now())`,
      [projectId,id,s.taskId,s.revisionId,runId,"a".repeat(64),submitter]);
    return id;
  };
  const observe = async (s: Sample, delivery: string, result: string, sessionId: string | null, stage = "candidate", signer = "qa") => {
    const observation = randomUUID(), relay = randomUUID();
    if (sessionId) await pool.query(`INSERT INTO task_acceptance_relay(project_id,relay_id,operation_id,request_hash,task_id,task_revision_id,
      delivery_id,stage,scope_key,scope_description,reason,mode,recipient_actor_id,session_id,native_thread_id,role_id,sender_actor_id,
      message_id,message_operation_id,state,arranged_by,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'review','review','session','qa',$10,'thread',$11,'lead',$12,$13,'linked','lead',now(),now())`,
      [projectId,relay,randomUUID(),"a".repeat(64),s.taskId,s.revisionId,delivery,stage,relay,sessionId,owner,randomUUID(),randomUUID()]);
    await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
      VALUES($1,$2,$3,$4,'qa','agent',$5,'read','fixture',$6,now())`, [projectId,observation,s.taskId,delivery,result,signer]);
    if (sessionId) await pool.query(`INSERT INTO task_acceptance_observation_link(project_id,relay_id,observation_id,operation_id,actor_id,evidence_level,linked_at)
      VALUES($1,$2,$3,$4,'qa','actor_message_turn',now())`, [projectId,relay,observation,randomUUID()]);
    return { observation, relay };
  };
  const read = async (excludeSessionIds: string[] = []) => (await workflow.getStaffingCheck(lead, projectId, { excludeSessionIds })).lastAddition!;
  // The historical submitter used a different actor in this same Session. Even a linked use and a real closure cannot prove independence.
  const mine = await task(), myDelivery = await deliver(mine, await makeRun(mine, reviewer, "my implementation"), "former-actor");
  await observe(mine, myDelivery, "used", reviewer);
  await apply({ type: "task.close", taskId: mine.taskId, expectedVersion: mine.version, deliveryId: myDelivery,
    acceptanceResult: "met", acceptanceEvidence: "used", reason: "close fixture" });
  const onlySelf = await read();
  assert.deepEqual([onlySelf.proven, onlySelf.acceptedDeliveries, onlySelf.adoptedReviews, onlySelf.reviewEvidence[0]?.finding],
    [false, 0, 0, "ownDelivery"]);

  const a = await task(), original = await deliver(a, await makeRun(a, author, "implement"));
  const candidate = await observe(a, original, "used", reviewer);
  const pending = await read();
  assert.deepEqual([pending.proven, pending.proofStatus, pending.adoptedReviews], [false, "noAdoption", 0]);
  assert.deepEqual(pending.reviewEvidence.map(g => g.finding), ["noDecision", "ownDelivery"]);

  // The same actor is later assigned a different Session on the same delivery. Only the formal arrangement governs closure.
  await reserve(successor);
  const formal = await observe(a, original, "used", successor, "formal");
  await apply({ type: "task.close", taskId: a.taskId, expectedVersion: a.version, deliveryId: original,
    acceptanceResult: "met", acceptanceEvidence: "formal acceptance", reason: "adopt formal review" });
  const closed = await read();
  assert.deepEqual([closed.sessionId, closed.proofStatus, closed.proofSource, closed.acceptedDeliveries, closed.adoptedReviews],
    [successor, "proven", "adoptedReview", 0, 1], JSON.stringify(closed.reviewEvidence));
  assert.equal(closed.reviewEvidence[0]?.examples[0]?.observationId, formal.observation);
  assert.ok(closed.reviewEvidence[0]?.examples[0]?.closureId);
  const older = await read([successor]);
  assert.equal(older.proven, false);
  assert.deepEqual(older.reviewEvidence.filter(g => g.finding !== "ownDelivery").map(g => [g.finding,g.examples[0]?.observationId]), [["ineffectiveStage",candidate.observation]]);

  const b = await task(), rejected = await deliver(b, await makeRun(b, author, "implement"));
  const refusal = await observe(b, rejected, "failed", reviewer);
  const unrelated = await observe(b, rejected, "notUsed", reviewer);
  await deliver(b, null); // A manual delivery follows both observations. Time alone proves neither caused it.
  const incomplete = await read([successor]);
  assert.deepEqual([incomplete.proven, incomplete.proofStatus, incomplete.adoptedReviews], [false,"insufficientEvidence",0]);
  assert.equal(incomplete.reviewEvidence.find(g => g.finding === "missingReworkSource")?.count, 2);

  // Only not checked yet: no rework is owed for it, so it is not a missing rework source.
  const waits = await task(), waiting = await observe(waits, await deliver(waits, await makeRun(waits, author, "implement")), "notUsed", reviewer);
  await pool.query("ALTER TABLE consumer_observation DISABLE TRIGGER USER");
  await pool.query(`UPDATE consumer_observation SET condition_review='{"results":[{"number":1,"condition":"Review evidence","result":"notChecked"}]}' WHERE observation_id=$1`, [waiting.observation]);
  await pool.query("ALTER TABLE consumer_observation ENABLE TRIGGER USER");
  const unchecked = await read([successor]);
  assert.equal(unchecked.reviewEvidence.find(g => g.finding === "missingReworkSource")?.count, 2);
  assert.equal(unchecked.reviewEvidence.find(g => g.finding === "noDecision")?.examples[0]?.observationId, waiting.observation);

  const redo = await makeRun(b, author, `交付 ${rejected}；观察 ${refusal.observation}`);
  await pool.query("INSERT INTO session_line(project_id,session_id,controller_actor_id,version,created_at,updated_at) VALUES($1,$2,'lead',1,now(),now())",[projectId,author]);
  await pool.query(`INSERT INTO session_line_entry(project_id,entry_id,session_id,task_id,position,state,source,source_actor_id,version,appended_at,updated_at,
    rework_observation_id,rework_delivery_id,run_id) VALUES($1,$2,$3,$4,1,'started','rework','qa',1,now(),now(),$5,$6,$7)`,
    [projectId,randomUUID(),author,b.taskId,refusal.observation,rejected,redo]);
  assert.equal((await read([successor])).reviewEvidence.find(g => g.finding === "missingReplacement")?.count, 1);
  const replacement = await deliver(b, redo);
  const reworked = await read([successor]);
  assert.deepEqual([reworked.proven, reworked.proofSource, reworked.adoptedReviews], [true,"adoptedReview",1]);
  const evidence = reworked.reviewEvidence.find(g => g.finding === "reworked")?.examples[0];
  assert.deepEqual([evidence?.observationId,evidence?.reworkRunId,evidence?.replacementDeliveryId], [refusal.observation,redo,replacement]);
  assert.equal(reworked.reviewEvidence.find(g => g.finding === "missingReworkSource")?.examples[0]?.observationId, unrelated.observation);

  const direct = await observe(b, replacement, "failed", null);
  const forged = await observe(b, replacement, "failed", successor, "candidate", "different-actor");
  const gaps = await read();
  assert.equal(gaps.adoptedReviews, 1, "neither direct nor borrowed signatures count");
  const unbound = gaps.reviewEvidence.find(g => g.finding === "missingSignerSession")?.examples[0];
  assert.deepEqual([unbound?.observationId,unbound?.signerSessionId], [direct.observation,null]);
  assert.equal(gaps.reviewEvidence.find(g => g.finding === "signerMismatch")?.examples[0]?.observationId, forged.observation);

  const selfTask = await task(), own = await deliver(selfTask, await makeRun(selfTask, successor, "my implementation"), "qa");
  await observe(selfTask, own, "failed", successor);
  const self = await read();
  assert.equal(self.reviewEvidence.find(g => g.finding === "ownDelivery")?.count, 1);
  assert.equal(self.adoptedReviews, 1);
  const developer = await read([reviewer, successor]);
  assert.equal(developer.proofSource, "ownDelivery");
  assert.ok(developer.acceptedDeliveryIds.includes(original));

  // A direct observation on a manually re-delivered Task has no fixed signer Session. It is visible at project scope only.
  const newest = randomUUID();
  await reserve(newest);
  const manualTask = await task(), manual = await deliver(manualTask, null);
  const unassigned = await observe(manualTask, manual, "failed", null);
  await deliver(manualTask, null);
  const uncertain = await read();
  const gap = uncertain.reviewEvidence.find(g => g.finding === "missingSignerSession");
  assert.deepEqual([uncertain.proven, uncertain.proofStatus, uncertain.adoptedReviews, gap?.scope],
    [false, "insufficientEvidence", 0, "projectUnattributed"]);
  assert.ok(gap?.examples.some(example => example.observationId === unassigned.observation && example.signerSessionId === null && example.reworkEntryId === null));
});
