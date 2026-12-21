// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import type { Principal } from "@evoloop/contracts";
import { canonicalTaskInputJson, taskInputSignature } from "../../packages/core/src/task-input.js";
import { buildServer } from "../../apps/coordinator/src/server.js";
import { createLeaderWorkIndexReader } from "../../apps/coordinator/src/work-management/work-index.js";
import { listLeaderNotices } from "@evoloop/adapter-postgres/leader-result-notices";
import { OrdinaryRunSubmissionService } from "../../apps/coordinator/src/ordinary-run-submission/service.js";
import { createOrdinaryRunSealer } from "../../apps/coordinator/src/ordinary-run-submission/seal.js";
import { mergeReviewFacts } from "../../apps/coordinator/src/merge-review.js";
import { prepareRequest } from "../../apps/cli/src/requests.js";
import { deliveryTarget } from "../../apps/workbench/src/shared/deliveryPresentation.js";

const database = process.env.TEST_DATABASE_URL;
if (!database || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(database).pathname))
  throw new Error("dedicated evoloop_*_test database required");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

test("real CLI Leader writes connect to the HTTP round, recovery, authorization and Delivery", async t => {
  const schema = `el_leader_round_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await migrate(database, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    const cleanup = new pg.Client({ connectionString: database });
    await cleanup.connect();
    try { await cleanup.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await cleanup.end(); }
  });

  const projectId = randomUUID(), roleId = "b14ec6d9-348a-4737-96c1-42047d023bd8", roleRevisionId = randomUUID();
  const prerequisiteTaskId = randomUUID(), dependentTaskId = randomUUID();
  const sessionId = randomUUID(), prerequisiteQueueId = randomUUID(), dependentQueueId = randomUUID();
  const prerequisiteEntry = randomUUID(), dependentEntry = randomUUID();
  const worker: Principal = { actorId: "business-worker", projectIds: [projectId], permissions: ["task", "document", "session"] };
  const consumer: Principal = { actorId: "acceptance-owner", projectIds: [projectId], permissions: ["task", "document", "session"] };
  const lead: Principal = { actorId: "leader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const workerToken = "w".repeat(40), consumerToken = "c".repeat(40), leadToken = "l".repeat(40);
  const cliDirectory = await mkdtemp(join(tmpdir(), "evoloop-leader-cli-"));
  t.after(() => rm(cliDirectory, { recursive: true, force: true }));
  const uow = new PostgresUnitOfWork(pool, {
    grant: async () => true, binding: async () => true, lead: async () => true,
    input: async (reader, taskId) => canonicalTaskInputJson(await taskInputSignature(reader, (await reader.getTask(taskId))!)),
  });
  let leadCanNominate = true;
  const workflow = new WorkflowService({ uow,
    reviewNominatorClass: async (p, actor) => p === projectId && actor === lead.actorId && leadCanNominate ? "leader" : null, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    hasher: { hash }, collaborationAuthority: {
      actorForRole: async () => worker.actorId, isAuthorizedRoleActor: async () => true,
      isProjectActor: async () => true, hasEngineeringActionGrant: async () => false,
    } });
  const trusted = new RuntimeWorkflowService({ uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID } });
  const ordinary = new OrdinaryRunSubmissionService(pool, uow);
  const app = await buildServer({
    service: workflow,
    workIndex: createLeaderWorkIndexReader(pool),
    leaderNotices: { list: (projectId, query) => listLeaderNotices(pool, projectId, query) },
    ordinarySubmissions: ordinary,
    credentials: [
      { token: workerToken, actorId: worker.actorId, projectIds: [projectId], permissions: ["task", "document", "session"] },
      { token: consumerToken, actorId: consumer.actorId, projectIds: [projectId], permissions: ["task", "document", "session"] },
      { token: leadToken, actorId: lead.actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true },
    ],
  });
  let dependencyOperation: string | null = null, dependencyUnavailable = true;
  let reviewLostOperation: string | null = null;
  app.addHook("preHandler", async (request, reply) => {
    if (dependencyUnavailable && request.method === "PUT" && request.url ===
      `/api/projects/${projectId}/work-management/tasks/${dependentTaskId}/dependencies` &&
      (request.body as { operationId?: string }).operationId === dependencyOperation) {
      dependencyUnavailable = false;
      return reply.code(503).send({ code: "BACKEND_BUSY", message: "Injected failure before transaction" });
    }
  });
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.method === "PUT" && request.url ===
      `/api/projects/${projectId}/work-management/tasks/${dependentTaskId}/review` &&
      (request.body as { operationId?: string }).operationId === reviewLostOperation) reply.raw.destroy();
    return payload;
  });
  t.after(() => app.close());
  const apiUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  async function cli(args: string[], token = leadToken, expectedCode = 0) {
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((done, fail) => {
      const child = spawn(process.execPath, [resolve("apps/cli/dist/main.js"), ...args], {
        env: { ...process.env, EVOLOOP_API_URL: apiUrl, EVOLOOP_TOKEN: token,
          EVOLOOP_PROJECT: projectId, EVOLOOP_STATE_DIR: join(cliDirectory, "receipts") },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      child.stdout.on("data", data => { stdout += String(data); });
      child.stderr.on("data", data => { stderr += String(data); });
      child.once("error", fail);
      child.once("close", code => done({ code, stdout, stderr }));
    });
    assert.equal(result.code, expectedCode, result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : { diagnostic: result.stderr };
  }
  async function request(name: string, taskId: string, body: Record<string, unknown>, token = leadToken, expectedCode = 0) {
    const file = join(cliDirectory, `${body.operationId}.json`);
    await writeFile(file, JSON.stringify(body), { mode: 0o600 });
    return cli(["request", name, "--id", taskId, "--file", file], token, expectedCode);
  }

  const applied = (command: Parameters<typeof workflow.execute>[1], principal = lead) =>
    workflow.execute(principal, command, [], undefined, undefined, true).then(result => {
      assert.equal(result.status, "applied", JSON.stringify(result));
      return result;
    });
  const command = (token: string, payload: Record<string, unknown>) => app.inject({
    method: "POST", url: "/api/commands", headers: { authorization: `Bearer ${token}` }, payload,
  });

  await applied({ type: "project.create", projectId, operationId: randomUUID(), title: "Leader round" });
  const setup = await pool.connect();
  try {
    await setup.query("BEGIN");
    await setup.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,
      proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','leader',now(),now()+interval '1 day',now())`,
      [projectId, roleId, roleRevisionId]);
    await setup.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,
      actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'leader','trial',now(),now()+interval '1 day')`,
      [projectId, roleId, roleRevisionId]);
    await setup.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,model,
      sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/leader-round','project',NULL,'danger-full-access','never','ready',1,$4,$5,$6,'leader',now(),now())`,
      [projectId, sessionId, roleId, `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
    await setup.query(`INSERT INTO role_session_binding(project_id,binding_id,role_id,session_id,
      role_revision_id,actor_id,note,created_at_utc)
      VALUES($1,$2,$3,$4,$5,'leader','owned',now())`,
      [projectId, randomUUID(), roleId, sessionId, roleRevisionId]);
    await setup.query("COMMIT");
  } catch (error) {
    await setup.query("ROLLBACK");
    throw error;
  } finally {
    setup.release();
  }

  for (const [taskId, title] of [[prerequisiteTaskId, "Accepted prerequisite"], [dependentTaskId, "Dependent delivery"]] as const) {
    const created = await command(workerToken, {
      projectId, operationId: randomUUID(), type: "task.create", taskId, title, content: `# ${title}\n关闭后下一步：无`,
      acceptance: "Acceptance owner uses the fixed result", owner: roleId,
      consumer: consumer.actorId,
    });
    assert.equal(created.statusCode, 200, created.body);
    assert.equal(created.json().status, "applied");
    const started = await command(leadToken, {
      projectId, operationId: randomUUID(), type: "task.start", taskId, expectedVersion: 1,
      reason: "Seal the fixed Task input",
    });
    assert.equal(started.statusCode, 200, started.body);
  }
  const notices = await cli(["work", "leader", "notices", "--project", projectId,
    "--task", prerequisiteTaskId]);
  assert.equal(notices.items[0]?.kind, "task_todo");
  assert.equal(notices.items[0]?.taskId, prerequisiteTaskId);
  assert.equal(notices.items[0]?.stale, true);
  for (const taskId of [prerequisiteTaskId, dependentTaskId]) {
    const task = (await workflow.getTask(lead, projectId, taskId)).task;
    const assigned = await command(leadToken, {
      projectId, operationId: randomUUID(), type: "task.assignment.set", taskId,
      expectedTaskVersion: task.version, expectedVersion: 0,
      target: { kind: "owned", sessionId }, recipientActorId: worker.actorId,
      reason: "Assign the fixed Session",
    });
    assert.equal(assigned.statusCode, 200, assigned.body);
    const acknowledged = await command(workerToken, {
      projectId, operationId: randomUUID(), type: "task.assignment.acknowledge", taskId,
      expectedTaskVersion: task.version, expectedVersion: 1,
      evidence: "Worker read the fixed Task", sourceRef: "fixture://leader-round",
    });
    assert.equal(acknowledged.statusCode, 200, acknowledged.body);
  }

  const exactUrl = `/api/projects/${projectId}/work-management/tasks/${dependentTaskId}`;
  const projected = await app.inject({ url: exactUrl, headers: { authorization: `Bearer ${leadToken}` } });
  assert.equal(projected.statusCode, 200, projected.body);
  const projectedTask = projected.json() as { version: number; workChangeSequence: number; currentRevisionId: string };
  const planOperation = randomUUID();
  const planBody = { operationId: planOperation, expectedTaskVersion: projectedTask.version, expectedPlanVersion: 0,
    plannedStartAt: new Date(Date.now() + 60_000).toISOString(),
    dueAt: new Date(Date.now() + 3_600_000).toISOString(), priority: 2,
    reason: "Leader scheduled the fixed round" };
  const plan = await request("work.plan.set", dependentTaskId, planBody);
  assert.equal(plan.status, "applied");
  assert.equal((await cli(["get", exactUrl])).plan.priority, 2);
  const planOperationRead = await app.inject({
    url: `/api/projects/${projectId}/operations/${planOperation}`,
    headers: { authorization: `Bearer ${leadToken}` },
  });
  assert.equal(planOperationRead.statusCode, 200, planOperationRead.body);
  assert.equal(planOperationRead.json().commandType, "work.plan.set");

  dependencyOperation = randomUUID();
  const dependencyBody = { operationId: dependencyOperation, expectedTaskVersion: projectedTask.version,
    expectedDependencyVersion: 0, dependsOnTaskIds: [prerequisiteTaskId],
    reason: "Require the current prerequisite acceptance" };
  await request("work.dependencies.set", dependentTaskId, dependencyBody, leadToken, 3);
  assert.equal((await cli(["receipts", "show", dependencyOperation])).state, "pending");
  await cli(["receipts", "reconcile", dependencyOperation], leadToken, 3);
  const dependency = await cli(["receipts", "retry", dependencyOperation]);
  assert.equal(dependency.state, "confirmed");
  assert.equal(dependency.method, "PUT");
  assert.deepEqual((await cli(["get", exactUrl])).dependencies.map((item: { taskId: string }) => item.taskId), [prerequisiteTaskId]);
  const replay = await app.inject({ method: "PUT", url: `${exactUrl}/dependencies`,
    headers: { authorization: `Bearer ${leadToken}` }, payload: dependencyBody });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.deepEqual(replay.json(), dependency.result);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM operation_journal WHERE project_id=$1 AND operation_id=$2",
    [projectId, dependencyOperation])).rows[0]?.n, 1);
  const workBeforeReview = await cli(["get", exactUrl]);
  const reviewOperation = randomUUID();
  reviewLostOperation = reviewOperation;
  await request("work.review.set", dependentTaskId, {
    operationId: reviewOperation, expectedTaskVersion: workBeforeReview.version,
    expectedTaskRevisionId: workBeforeReview.currentRevisionId,
    expectedWorkChangeSequence: workBeforeReview.workChangeSequence,
    decision: "deferred", reason: "Wait for the prerequisite acceptance" }, leadToken, 3);
  assert.equal((await cli(["receipts", "show", reviewOperation])).state, "pending");
  const review = await cli(["receipts", "reconcile", reviewOperation]);
  assert.equal(review.state, "confirmed");
  assert.equal(review.result.status, "applied");
  reviewLostOperation = null;
  assert.equal((await cli(["get", exactUrl])).review.operationId, reviewOperation);
  const conflictOperation = randomUUID();
  const conflict = await request("work.plan.set", dependentTaskId, { ...planBody, operationId: conflictOperation,
    priority: 3, reason: "Stale plan version must fail" }, leadToken, 1);
  assert.match(conflict.diagnostic, /VERSION_CONFLICT/);
  assert.equal((await cli(["receipts", "show", conflictOperation])).state, "rejected");
  assert.equal((await cli(["get", exactUrl])).plan.priority, 2);
  const deniedOperation = randomUUID();
  const denied = await request("work.review.set", dependentTaskId, {
    operationId: deniedOperation, expectedTaskVersion: workBeforeReview.version,
    expectedTaskRevisionId: workBeforeReview.currentRevisionId,
    expectedWorkChangeSequence: workBeforeReview.workChangeSequence,
    decision: "deferred", reason: "Actor lacks project review permission" }, workerToken, 1);
  assert.match(denied.diagnostic, /FORBIDDEN/);
  assert.equal((await cli(["receipts", "show", deniedOperation])).state, "rejected");
  const prerequisite = (await workflow.getTask(lead, projectId, prerequisiteTaskId)).task;
  const dependent = (await workflow.getTask(lead, projectId, dependentTaskId)).task;
  for (const [queueId, entryId, taskId, revisionId] of [
    [prerequisiteQueueId, prerequisiteEntry, prerequisiteTaskId, prerequisite.currentRevisionId],
    [dependentQueueId, dependentEntry, dependentTaskId, dependent.currentRevisionId],
  ] as const) {
    const queue = await command(leadToken, {
      projectId, operationId: randomUUID(), type: "queue.create", queueId, maxRuns: 1,
      reason: "Leader fixed one Task input", entries: [
        { id: entryId, taskId, taskRevisionId: revisionId,
          sessionId, roleId, dependsOn: [], consumerId: consumer.actorId, useRequired: true, releaseRule: "accepted" },
      ],
    });
    assert.equal(queue.statusCode, 200, queue.body);
    assert.equal(queue.json().status, "applied");
    const adopted = await command(leadToken, {
      projectId, operationId: randomUUID(), type: "queue.adopt", queueId, expectedVersion: 1,
    });
    assert.equal(adopted.statusCode, 200, adopted.body);
  }

  const blockedOperation = randomUUID();
  const blocked = await command(leadToken, {
    projectId, operationId: blockedOperation, type: "queue.claim", queueId: dependentQueueId, entryId: dependentEntry,
    expectedVersion: 1, claimId: randomUUID(), runId: randomUUID(), runOperationId: blockedOperation,
  });
  assert.equal(blocked.statusCode, 409, blocked.body);
  assert.equal(blocked.json().status, "rejected");
  assert.equal(blocked.json().code, "TASK_DEPENDENCY_BLOCKED");
  assert.equal((await workflow.getResidentQueue(lead, projectId, dependentQueueId)).entries[0]!.state, "queued");

  const prerequisiteClaimOperation = randomUUID(), prerequisiteRunId = randomUUID(), prerequisiteClaimId = randomUUID();
  const prerequisiteClaim = await command(leadToken, {
    projectId, operationId: prerequisiteClaimOperation, type: "queue.claim", queueId: prerequisiteQueueId,
    entryId: prerequisiteEntry,
    expectedVersion: 1, claimId: prerequisiteClaimId, runId: prerequisiteRunId, runOperationId: prerequisiteClaimOperation,
  });
  assert.equal(prerequisiteClaim.statusCode, 200, prerequisiteClaim.body);
  assert.equal(prerequisiteClaim.json().status, "applied", prerequisiteClaim.body);
  const runBefore = await workflow.getRuntimeRun(lead, projectId, prerequisiteRunId);
  await trusted.beginDispatch(projectId, prerequisiteRunId);
  await trusted.bindTurn(projectId, prerequisiteRunId, { id: `turn-${prerequisiteRunId}` },
    { kind: "startReply", operationId: runBefore.operationId });
  const reportId=randomUUID(), reportBody='Fixed leader round artifact\n下次同类工作先要知道的事：无';
  const report=await workflow.execute(lead,{type:'document.create',projectId,operationId:randomUUID(),
    documentId:reportId,title:'Fixed leader round artifact',body:reportBody,kind:'report'});
  assert.equal(report.status,'applied',JSON.stringify(report));
  const reportRevision=report.revisionId!;
  const deliveryOperationId = randomUUID(), deliveryIntent = {
    artifactRef: `document:${reportId}@${reportRevision}`, artifactRevision: reportRevision,
    contentHash: hash(reportBody), technicalResult: "passed" as const,
    technicalEvidence: `架构审核 example/test#2 ${dependentTaskId} ${"a".repeat(40)} 要使用者定`, reason: "Signed ordinary result",
  };
  const submission = {
    projectId, operationId: randomUUID(), submissionId: randomUUID(), deliveryOperationId,
    runId: prerequisiteRunId, taskId: prerequisiteTaskId, sessionId,
    taskRevisionId: runBefore.taskRevisionId, runInputHash: runBefore.inputHash, deliveryIntent,
  };
  // Task 3797cbdd: a report original without the “下次同类工作先要知道的事” line is refused on the ordinary submission route; nothing is recorded.
  const bareBody='Report without the required line', bareId=randomUUID();
  const bare=await workflow.execute(lead,{type:'document.create',projectId,operationId:randomUUID(),documentId:bareId,title:'Bare report',body:bareBody,kind:'report'});
  assert.equal(bare.status,'applied',JSON.stringify(bare));
  const noLine=await app.inject({method:'POST',url:`/api/projects/${projectId}/ordinary-runs/submissions`,
    headers:{authorization:`Bearer ${workerToken}`},payload:{...submission,deliveryIntent:{...deliveryIntent,
      artifactRef:`document:${bareId}@${bare.revisionId!}`,artifactRevision:bare.revisionId!,contentHash:hash(bareBody)}}});
  assert.equal(noLine.statusCode,409,noLine.body);
  assert.equal(noLine.json().code,'REPORT_NEXT_TIME_LINE_REQUIRED');
  const missingRevision=await app.inject({method:'POST',url:`/api/projects/${projectId}/ordinary-runs/submissions`,
    headers:{authorization:`Bearer ${workerToken}`},payload:{...submission,deliveryIntent:{...deliveryIntent,artifactRef:`document:${reportId}`}}});
  assert.equal(missingRevision.statusCode,409,missingRevision.body);
  assert.equal(missingRevision.json().code,'ARTIFACT_DOCUMENT_REVISION_REQUIRED');
  const wrongHash=await app.inject({method:'POST',url:`/api/projects/${projectId}/ordinary-runs/submissions`,
    headers:{authorization:`Bearer ${workerToken}`},payload:{...submission,deliveryIntent:{...deliveryIntent,contentHash:'a'.repeat(64)}}});
  assert.equal(wrongHash.statusCode,409,wrongHash.body);
  assert.equal(wrongHash.json().code,'ARTIFACT_HASH_MISMATCH');
  const signed = await app.inject({
    method: "POST", url: `/api/projects/${projectId}/ordinary-runs/submissions`,
    headers: { authorization: `Bearer ${workerToken}` },
    payload: prepareRequest('ordinary.submit',projectId,submission).body,
  });
  assert.equal(signed.statusCode, 200, signed.body);
  const saved=await app.inject({method:'GET',url:`/api/projects/${projectId}/ordinary-runs/operations/${submission.operationId}`,
    headers:{authorization:`Bearer ${workerToken}`}});
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(saved.json().submission.deliveryIntent.artifactRef,
    `#/p/${projectId}/documents/${reportId}?revision=${reportRevision}`);
  assert.equal((await mergeReviewFacts(pool, projectId, "example/test", 2, lead.actorId)).reviews.length, 0);
  await trusted.recordTurn(projectId, prerequisiteRunId, `turn-${prerequisiteRunId}`, "completed", "Fixed result completed");
  const sealed = await createOrdinaryRunSealer({
    readSubmission: (p, r) => ordinary.readSubmission(p, r),
    updateSubmission: (next, expected) => ordinary.updateSubmission(next, expected),
    readRun: (p, r) => ordinary.readRun(p, r),
    readDeliveryOperation: submission => ordinary.readDeliveryOperation(submission),
    readDelivery: (p, d) => ordinary.readDelivery(p, d),
    resolveSubmittedActor: async () => ({ actorId: worker.actorId, projectIds: [projectId], permissions: ["task", "document", "session"] }),
    workflow, sealer: { actorId: "system:ordinary-run-sealer", projectIds: [projectId],
      permissions: ["task", "document", "session", "management"], decisions: true },
    now: () => new Date().toISOString(), canWrite: () => true,
  })(projectId, prerequisiteRunId);
  assert.equal(sealed.status, "sealed", JSON.stringify(sealed));
  const reviewFacts = () => mergeReviewFacts(pool, projectId, "example/test", 2, lead.actorId);
  const [architectureRecord] = (await reviewFacts()).reviews;
  assert.deepEqual([architectureRecord?.deliveryId, architectureRecord?.reviewer, architectureRecord?.roleRevisionId, architectureRecord?.verdict, architectureRecord?.passed],
    [sealed.deliveryId, worker.actorId, roleRevisionId, "要使用者定", false]);
  const deliveryId = sealed.deliveryId;
  const delivered=(await workflow.getTask(lead,projectId,prerequisiteTaskId)).deliveries?.find(d=>d.id===deliveryId);
  assert.equal(delivered?.artifactRef,`#/p/${projectId}/documents/${reportId}?revision=${reportRevision}`);
  assert.equal(delivered?.artifactRevision,reportRevision);
  assert.equal(delivered?.contentHash,hash(reportBody));
  // The stored reference keeps its #/p/ form; the workbench opens it as a path.
  assert.deepEqual(deliveryTarget(delivered!,projectId),{kind:'document',documentId:reportId,
    revisionId:reportRevision,href:`/p/${projectId}/documents/${reportId}?revision=${reportRevision}`});

  const used = await command(consumerToken, {
    projectId, operationId: randomUUID(), type: "observation.record", taskId: prerequisiteTaskId,
    deliveryId, observer: consumer.actorId, observerKind: "agent", result: "used",
    evidence: "Consumer used the fixed artifact", reason: "Independent use confirmed", conditionResults: [{ number: 1, result: "passed" }]
  });
  assert.equal(used.statusCode, 200, used.body);
  const current = (await workflow.getTask(lead, projectId, prerequisiteTaskId)).task;
  const closed = await command(leadToken, {
    projectId, operationId: randomUUID(), type: "task.close", taskId: prerequisiteTaskId,
    expectedVersion: current.version, deliveryId, acceptanceResult: "met",
    acceptanceEvidence: "Independent consumer used the fixed artifact", reason: "Accepted current delivery",
  });
  assert.equal(closed.statusCode, 200, closed.body);
  const released = await command(leadToken, {
    projectId, operationId: randomUUID(), type: "queue.release", queueId: prerequisiteQueueId,
    entryId: prerequisiteEntry,
    claimId: prerequisiteClaimId,
  });
  assert.equal(released.statusCode, 200, released.body);
  assert.equal(released.json().status, "applied");

  const dependentOperation = randomUUID();
  const dependentClaim = await command(leadToken, {
    projectId, operationId: dependentOperation, type: "queue.claim", queueId: dependentQueueId,
    entryId: dependentEntry,
    expectedVersion: 1, claimId: randomUUID(), runId: randomUUID(), runOperationId: dependentOperation,
  });
  assert.equal(dependentClaim.statusCode, 200, dependentClaim.body);
  assert.equal(dependentClaim.json().status, "applied", dependentClaim.body);
  const leadReread = await app.inject({ url: exactUrl, headers: { authorization: `Bearer ${leadToken}` } });
  assert.equal(leadReread.statusCode, 200, leadReread.body);
  assert.equal(leadReread.json().latestRun.state, "requested");
  assert.ok(leadReread.json().workChangeSequence > projectedTask.workChangeSequence);

  const post = {type:"session.message.post", projectId, operationId:randomUUID(), messageId:randomUUID(),
    target:{kind:"owned",sessionId}, content:"要求架构审核 example/test#2",
    context:{taskId:prerequisiteTaskId, taskRevisionId:runBefore.taskRevisionId}} as const;
  const [nomination, concurrent] = await Promise.all([applied(post), applied(post)]);
  assert.deepEqual(concurrent, nomination);
  // The command entry is where a person's or agent's own words come in: the same line nominates there too.
  const entered = {...post, operationId:randomUUID(), messageId:randomUUID(), content:"要求架构审核 example/test#3\n说明写在这一行。"};
  const enteredReply = await command(leadToken, entered);
  assert.equal(enteredReply.statusCode, 200, enteredReply.body);
  assert.equal((await workflow.getSessionMessageRecord(lead,projectId,entered.messageId))?.reviewNominatorClass,"leader");
  leadCanNominate = false;
  assert.deepEqual((await workflow.getOperation(lead,projectId,post.operationId))?.result, nomination);
  assert.deepEqual(await applied(post), nomination);
  await assert.rejects(workflow.execute(lead,{...post, content:"changed"}), {code:"OPERATION_REUSED"});
  await assert.rejects(workflow.execute(worker,post), {code:"OPERATION_REUSED"});
  const ordinaryPost = {...post, messageId:randomUUID(), operationId:randomUUID()};
  await applied(ordinaryPost);
  assert.equal((await workflow.getSessionMessageRecord(lead,projectId,post.messageId))?.reviewNominatorClass,"leader");
  assert.equal((await workflow.getSessionMessageRecord(lead,projectId,ordinaryPost.messageId))?.reviewNominatorClass,undefined);

  const facts = await reviewFacts();
  assert.deepEqual(facts.nominations.map(n => [n.messageId,n.taskRevisionId,n.senderClass]), [
    [nomination.entityId,runBefore.taskRevisionId,"leader"],
  ]);
  // Reusing an ordinary message or operation must fail even at the storage boundary.
  const ids = [projectId,ordinaryPost.messageId,ordinaryPost.operationId];
  for (const [id,operation] of [[ordinaryPost.messageId, randomUUID()],[randomUUID(),ordinaryPost.operationId]]) {
    await assert.rejects(pool.query(`INSERT INTO session_message_review_nomination
      (project_id,message_id,operation_id,nominator_class,sender_actor_id,session_id,
       context_task_id,context_task_revision_id,content,reply_to_message_id,created_at)
      SELECT project_id,$4,$5,'leader',sender_actor_id,session_id,context_task_id,context_task_revision_id,
        content,reply_to_message_id,created_at FROM session_message
      WHERE project_id=$1 AND message_id=$2 AND operation_id=$3`, [...ids,id,operation]), {code:"23505"});
  }
  for (const sql of ["UPDATE session_message_review_nomination SET nominator_class='requirements'",
                     "DELETE FROM session_message_review_nomination"]) {
    await assert.rejects(pool.query(sql+" WHERE project_id=$1 AND message_id=$2",[projectId,post.messageId]),{code:"23514"});
  }
  // A rejected credential must roll back the nested message insert. Replay uses
  // the original rejection even after the temporary constraint is removed.
  leadCanNominate = true;
  await pool.query("ALTER TABLE session_message_review_nomination ADD CONSTRAINT refuse_new CHECK (false) NOT VALID");
  const refused = {...post,messageId:randomUUID(),operationId:randomUUID()};
  const rejection = await workflow.execute(lead,refused,[],undefined,undefined,true);
  assert.equal(rejection.status,"rejected");
  await pool.query("ALTER TABLE session_message_review_nomination DROP CONSTRAINT refuse_new");
  assert.deepEqual(await workflow.execute(lead,refused),rejection);
  assert.equal(await workflow.getSessionMessageRecord(lead,projectId,refused.messageId),null);
  assert.deepEqual((await reviewFacts()).nominations,facts.nominations);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM session_message_processing WHERE project_id=$1 AND message_id=ANY($2::uuid[])",
    [projectId,[post.messageId,ordinaryPost.messageId,refused.messageId]])).rows[0].count,0);
});
