// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { PostgresUnitOfWork, migrate } from "@evoloop/adapter-postgres";
import { PgOrdinaryRunSubmissionStore } from "@evoloop/adapter-postgres/ordinary-run-submission";
import { submitOrdinaryRun } from "@evoloop/core/ordinary-run-submission";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import { buildServer } from "../../apps/coordinator/src/server.js";
import type { RuntimeRunner } from "../../apps/coordinator/src/runtime/runner.js";


function withPersistedResumeProfile(runtime: RuntimeWorkflowService, uow: PostgresUnitOfWork): RuntimeWorkflowService {
  const bind = runtime.bindSession.bind(runtime);
  runtime.bindSession = async (projectId, sessionId, binding) => {
    const saved = await uow.read(projectId, reader => reader.getRuntimeSession(sessionId));
    const profile = saved?.executionProfile;
    if (!saved || !profile) throw new Error("fixture Session execution profile unavailable");
    return bind(projectId, sessionId, { ...binding, resumeProfile: { actorId: saved.actorId, model: saved.model,
      sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: profile.revision.revisionId } });
  };
  return runtime;
}
const url = process.env.TEST_DATABASE_URL;
if (!url || !/\/evoloop_[a-z0-9_]*test$/.test(new URL(url).pathname)) {
  throw new Error("dedicated evoloop_runtime_test database required");
}
const schema = `el_runtime_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const deps = {
  uow,
  clock: { now: () => new Date().toISOString() },
  ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
};
const workflow = new WorkflowService(deps);
const runtime = new RuntimeWorkflowService(deps);
withPersistedResumeProfile(runtime,uow);
const projectId = randomUUID();
const principal: Principal = { actorId: "runtime-owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
const issue = async (data: Record<string, unknown>, operationId = randomUUID()): Promise<CommandResult> =>
  workflow.execute(principal, { ...data, projectId, operationId } as Command);
const applied = (result: CommandResult) => {
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as Extract<CommandResult, { status: "applied" }>;
};
const rejected = (result: CommandResult, code: string) => {
  assert.equal(result.status, "rejected", JSON.stringify(result));
  if (result.status === "rejected") assert.equal(result.code, code);
};

test("runtime reservations freeze task basis and recover uncertain native starts without replay", async t => {
  await migrate(url, schema);
  t.after(async () => {
    await pool.end();
    const cleanup = new pg.Client({ connectionString: url });
    await cleanup.connect();
    try { await cleanup.query(`DROP SCHEMA "${schema}" CASCADE`); }
    finally { await cleanup.end(); }
  });

  applied(await issue({ type: "project.create", title: "Runtime integration" }));
  const ownerRoleId=fixtureRoleId("runtime-owner");
  await seedFixtureRole(pool,projectId,ownerRoleId);
  const documentId = randomUUID();
  const document = applied(await issue({ type: "document.create", documentId, title: "Requirement", body: "Original basis" }));
  applied(await issue({ type: "document.adopt", documentId, expectedVersion: 1, revisionId: document.revisionId, reason: "Initial basis" }));
  const taskId = randomUUID();
  applied(await issue({ type: "task.create", taskId, title: "Produce output", content: "# One artifact\nProduce output from the fixed source.", acceptance: "Review output", owner: ownerRoleId, documentIds: [documentId], evidence: "Accepted requirement" }));
  const ready = applied(await issue({ type: "task.start", taskId, expectedVersion: 1, basis: [{ documentId, revisionId: document.revisionId }], reason: "Begin work" }));
  const otherTaskId = randomUUID();
  applied(await issue({ type: "task.create", taskId: otherTaskId, title: "Second output", content: "# One artifact\nProduce another output.", acceptance: "Review output", owner: ownerRoleId, documentIds: [documentId], evidence: "Second accepted requirement" }));
  applied(await issue({ type: "task.start", taskId: otherTaskId, expectedVersion: 1, basis: [{ documentId, revisionId: document.revisionId }], reason: "Begin second task" }));

  const sessionId = randomUUID();
  const ownedThreadId = randomUUID();
  const sessionOperation = randomUUID();
  const reserveSession = { type: "runtime.session.reserve", sessionId, roleId: ownerRoleId, cwd: "/tmp/evoloop-runtime-test", authorizationScope: "project-workspace", sandbox: "danger-full-access", approvalPolicy: "never" };
  const sessionReceipt = applied(await issue(reserveSession, sessionOperation));
  assert.deepEqual(await issue(reserveSession, sessionOperation), sessionReceipt);
  const oldCommand={...reserveSession,projectId,operationId:sessionOperation};
  const ownerToken="o".repeat(40),otherToken="n".repeat(40);
  const app=await buildServer({service:workflow,credentials:[
    {token:ownerToken,actorId:principal.actorId,projectIds:[projectId],permissions:["task", "document", "session", "management"], decisions: true},
    {token:otherToken,actorId:"other-reviewer",projectIds:[projectId],permissions:["task", "document", "session", "management"], decisions: true}],
    runtime:{status:()=>({available:false,error:"offline"})} as RuntimeRunner});
  try{
    const post=(token:string,payload:unknown)=>app.inject({method:"POST",url:"/api/commands",
      headers:{authorization:`Bearer ${token}`},payload});
    const recovered=await post(ownerToken,oldCommand);
    assert.equal(recovered.statusCode,200,recovered.body);
    assert.deepEqual(recovered.json(),sessionReceipt,"same ID returns the durable result while runtime is unavailable");
    const changed=await post(ownerToken,{...oldCommand,cwd:"/tmp/changed"});
    assert.equal(changed.json().code,"OPERATION_REUSED","core still checks the original command hash");
    const foreign=await post(otherToken,oldCommand);
    assert.equal(foreign.json().code,"FORBIDDEN","another actor cannot read the old operation");
    assert.deepEqual((await workflow.getOperation(principal,projectId,sessionOperation))?.result,sessionReceipt);
  }finally{await app.close();}
  assert.equal((await runtime.beginSessionCreate(projectId, sessionId)).state, "creating");
  await runtime.recordSessionApprovalDeclined(projectId, sessionId, ownedThreadId, null, "Approval declined before durable native binding");
  assert.equal((await workflow.listRuntimeSessionEvents(principal, projectId, sessionId)).some(e => e.kind === "runtime.approvalDeclined"), true);
  await assert.rejects(runtime.beginSessionCreate(projectId, sessionId), /already attempted/);
  assert.deepEqual(await runtime.recoverDispatching(projectId), { sessions: [sessionId], runs: [] });
  const binding = { owner: "evoloop-codex-app-server" as const, projectId, sessionId, roleId: ownerRoleId, cwd: "/tmp/evoloop-runtime-test", authorizationScope: "project-workspace", nativeThreadId: ownedThreadId, nativeSessionId: "owned-session-1", observedModel:"gpt-6-sol",observedProvider:"openai" };
  await assert.rejects(runtime.bindSession(projectId, sessionId, { ...binding, projectId: randomUUID() }), /does not match/);
  assert.equal((await runtime.bindSession(projectId, sessionId, binding)).state, "ready");
  await assert.rejects(runtime.recordSessionApprovalDeclined(projectId, sessionId, "foreign-thread", null, "Invalid"), /owned thread/);
  assert.equal((await workflow.getRuntimeSession(principal, projectId, sessionId)).nativeThreadId, ownedThreadId);
  const childStartId=randomUUID();
  await runtime.recordNativeChildDiagnostic(projectId,{
    startId:childStartId,pid:1234,startedAtUtc:'2026-11-06T00:00:00.000Z',
    observedAtUtc:'2026-11-06T00:01:00.000Z',firstLossAtUtc:'2026-11-06T00:01:00.000Z',
    firstLossReason:'stdout_closed',stopReason:'process_exited',exitObserved:true,
    exitedAtUtc:'2026-11-06T00:01:01.000Z',exitCode:1,exitSignal:null,nativeTurnOutcome:'unknown'});
  const childEvents=await runtime.recentNativeChildDiagnostics(projectId);
  assert.equal(childEvents[0]?.kind,'native.childDiagnostic');
  assert.equal(childEvents[0]?.sessionId,sessionId);
  assert.equal(JSON.parse(childEvents[0]!.detail).startId,childStartId);
  const observed=await workflow.getRuntimeSession(principal,projectId,sessionId);
  assert.equal(observed.model,null,"configured default remains distinct from native observation");
  assert.equal(observed.observedModel,"gpt-6-sol");
  assert.equal(observed.observedProvider,"openai");

  const runId = randomUUID();
  const runOperation = randomUUID();
  const reserveRun = { type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: ready.version, input: "Produce the artifact from the sealed requirement" };
  rejected(await issue({ ...reserveRun, expectedVersion: ready.version + 1 }), "VERSION_CONFLICT");
  const runReceipt = applied(await issue(reserveRun, runOperation));
  assert.deepEqual(await issue(reserveRun, runOperation), runReceipt);
  const run = await workflow.getRuntimeRun(principal, projectId, runId);
  const legacyClient = await pool.connect();
  try {
    assert.equal(await new PgOrdinaryRunSubmissionStore(legacyClient, projectId).getFixedRecipient(runId), null,
      "an unassigned direct Run has no durable recipient fact; its reserver cannot be inferred as author");
  } finally { legacyClient.release(); }
  const frozen = await workflow.getTaskRevision(principal, projectId, taskId, run.taskRevisionId);
  assert.equal(frozen.revision.state, "in_progress");
  assert.equal(frozen.basis?.id, run.basisSetId);
  assert.equal(frozen.basis?.members.find(x => x.documentId === documentId)?.revisionId, document.revisionId);
  assert.equal(frozen.revision.content, "# One artifact\nProduce output from the fixed source.");
  assert.notEqual(run.taskRevisionId, ready.revisionId);
  rejected(await issue({ ...reserveRun, runId: randomUUID() }), "VERSION_CONFLICT");
  rejected(await issue({ ...reserveRun, runId: randomUUID(), taskId: otherTaskId }), "SESSION_BUSY");
  assert.equal((await runtime.beginDispatch(projectId, runId)).state, "dispatching");
  assert.deepEqual(await runtime.recoverDispatching(projectId), { sessions: [], runs: [runId] });
  await assert.rejects(runtime.beginDispatch(projectId, runId), /already attempted/);
  await assert.rejects(runtime.bindTurn(projectId, runId, { id: "turn-1", status: "running" }, { kind: "startReply", operationId: runOperation }), /history/);
  await assert.rejects(runtime.bindTurn(projectId, runId, { id: "turn-1", status: "running" }, { kind: "historyMarker", operationId: randomUUID() }), /durable dispatch/);
  assert.equal((await runtime.bindTurn(projectId, runId, { id: "turn-1", status: "running" }, { kind: "historyMarker", operationId: runOperation })).state, "running");
  await assert.rejects(runtime.recordTurn(projectId, runId, "foreign-turn", "completed"), /does not match/);
  const inFlight = await workflow.getRuntimeRun(principal, projectId, runId);
  const taskDuringRun = await workflow.getTask(principal, projectId, taskId);
  const unsafeReopen = await issue({ type: "task.reopen", taskId, expectedVersion: taskDuringRun.task.version,
    reason: "Cannot change the executing input" });
  assert.equal(unsafeReopen.status, "rejected", "an in-flight Run must keep its fixed Task input");
  assert.equal((await workflow.getTask(principal, projectId, taskId)).task.contentRevisionId,
    taskDuringRun.task.contentRevisionId);
  await assert.rejects(runtime.reconcileTerminalObservation(projectId, runId, "turn-1", "completed", "Too early",
    { itemsDigest: "a".repeat(64), completedAtUtc: "2026-10-20T12:00:00.000Z" }, inFlight.version,
    principal, "Native turn has not finished"), /only a terminal bound run/);
  const interruptOperation = randomUUID();
  const interrupt = { type: "runtime.run.interrupt", runId, reason: "Stop the current turn" };
  const interruptReceipt = applied(await issue(interrupt, interruptOperation));
  assert.deepEqual(await issue(interrupt, interruptOperation), interruptReceipt);
  await runtime.recordInterruptResult(projectId, runId, "acknowledged", "Native interrupt RPC accepted");
  await assert.rejects(runtime.recordApprovalDeclined(projectId, runId, "foreign-turn", "Declined"), /another turn/);
  await runtime.recordApprovalDeclined(projectId, runId, "turn-1", "Escalated approval was declined");
  const firstTerminal = await runtime.recordTurn(projectId, runId, "turn-1", "interrupted", "Premature native list observation", { cursor: "cursor-1", itemsDigest: "sha256:items" });
  const oldEvents = await workflow.listRuntimeEvents(principal, projectId, runId);
  const oldTask = await workflow.getTask(principal, projectId, taskId);
  const reviewer: Principal = { actorId: "runtime-reviewer", projectIds: [projectId], permissions: ["session", "management"], decisions: true };
  const checkpoint = { itemsDigest: "a".repeat(64), completedAtUtc: "2026-10-20T12:00:00.000Z" };
  await assert.rejects(runtime.reconcileTerminalObservation(projectId, runId, "foreign-turn", "completed", "Confirmed", checkpoint,
    firstTerminal.version, reviewer, "Native history completed later"), /does not match bound run/);
  await assert.rejects(runtime.reconcileTerminalObservation(projectId, runId, "turn-1", "completed", "Confirmed", checkpoint,
    firstTerminal.version + 1, reviewer, "Native history completed later"), /run changed/);
  await assert.rejects(runtime.reconcileTerminalObservation(projectId, runId, "turn-1", "completed", "Confirmed", checkpoint,
    firstTerminal.version, { ...reviewer, permissions: [] }, "Native history completed later"), /Session decision authority/);
  await assert.rejects(runtime.reconcileTerminalObservation(projectId, runId, "turn-1", "completed", "Confirmed", checkpoint,
    firstTerminal.version, { ...reviewer, projectIds: [randomUUID()] }, "Native history completed later"), /Session decision authority/);
  await assert.rejects(runtime.reconcileTerminalObservation(projectId, runId, "turn-1", "completed", "Confirmed",
    { ...checkpoint, completedAtUtc: "not-a-date" }, firstTerminal.version, reviewer, "Invalid native timestamp"), /completed UTC/);
  const completed = await runtime.reconcileTerminalObservation(projectId, runId, "turn-1", "completed", "Native turn completed",
    checkpoint, firstTerminal.version, reviewer, "Native list now has a final completedAt timestamp");
  assert.equal(completed.state, "completed");
  assert.equal(completed.version, firstTerminal.version + 1);
  assert.deepEqual(await workflow.getTask(principal, projectId, taskId), oldTask, "terminal reconciliation does not change the task or basis");
  const reconciledEvents = await workflow.listRuntimeEvents(principal, projectId, runId);
  assert.deepEqual(reconciledEvents.slice(0, oldEvents.length), oldEvents, "the earlier terminal observation remains immutable");
  assert.equal(reconciledEvents.at(-1)?.kind, "run.reconciled");
  assert.equal(reconciledEvents.at(-1)?.actorId, reviewer.actorId);
  assert.equal(reconciledEvents.at(-1)?.itemsDigest, checkpoint.itemsDigest);
  assert.match(reconciledEvents.at(-1)?.detail ?? "", /completedAtUtc=2026-10-20T12:00:00.000Z/);
  const outbox = await pool.query("SELECT kind, version FROM outbox_event WHERE project_id=$1 AND entity_id=$2 AND kind='runtime.run.reconciled'", [projectId, runId]);
  assert.deepEqual(outbox.rows, [{ kind: "runtime.run.reconciled", version: completed.version }]);
  const confirmedAgain = await runtime.reconcileTerminalObservation(projectId, runId, "turn-1", "completed", "Native turn completed",
    checkpoint, completed.version, reviewer, "Confirm the same fixed native observation");
  assert.equal(confirmedAgain.version, completed.version);
  assert.equal((await workflow.listRuntimeEvents(principal, projectId, runId)).at(-1)?.kind, "run.reviewed");
  assert.deepEqual((await pool.query("SELECT kind, version FROM outbox_event WHERE project_id=$1 AND entity_id=$2 AND kind='runtime.run.reconciled'", [projectId, runId])).rows,
    outbox.rows,"unchanged native evidence does not emit another Run version");
  await assert.rejects(runtime.reconcileTerminalObservation(projectId, runId, "turn-1", "completed", "Duplicate", checkpoint,
    firstTerminal.version, reviewer, "stale retry"), /run changed/);
  await assert.rejects(runtime.recordHandoffReceipt(projectId, runId, "adopted", "Too early"), /previous handoff/);
  await runtime.recordHandoffReceipt(projectId, runId, "received", "Receiving role saw the result");
  await runtime.recordHandoffReceipt(projectId, runId, "read", "Receiving role read the artifact");
  const events = await workflow.listRuntimeEvents(principal, projectId, runId);
  assert.ok(events.some(item => item.kind === "run.status" && item.cursor === "cursor-1"));
  assert.ok(events.some(item => item.kind === "handoff.read"));
  assert.ok(events.some(item => item.kind === "runtime.approvalDeclined"));
  await assert.rejects(workflow.getRuntimeRun({ actorId: "foreign", projectIds: [randomUUID()], permissions: [] }, projectId, runId), /Project membership is required/);
  assert.equal(await uow.read(randomUUID(), tx => tx.getRuntimeRun(runId)), null);

  const resumeKnown=async(sourceId:string)=>{
    const recovery=(await workflow.getSessionRecovery(principal,projectId,sessionId)).gate!;
    assert.equal(recovery.phase,'blocked','known outcomes do not implicitly permit another native startup');
    assert.equal(recovery.causeId,sourceId);
    const runs=(await workflow.listRuntimeRuns(principal,projectId)).filter(r=>r.sessionId===sessionId);
    assert.ok(runs.every(r=>['completed','failed','interrupted'].includes(r.state)));
    applied(await issue({type:'runtime.session.recovery.resume',sessionId,expectedVersion:recovery.version,
      expectedCauseId:recovery.causeId,resumeMessageId:recovery.resumeMessageId,
      evidenceRef:'fixture://known-terminal-review',reason:'Reviewer confirms original operation was reconciled before continuing'}));
  };
  assert.equal((await workflow.getRuntimeRun(principal,projectId,runId)).state,'completed');
  await resumeKnown(runId);
  // rejectDispatch from `requested` is a preflight rejection: no native Turn, the model never started, so the gate stays open
  // and the next Run needs no explicit resume. A started or uncertain Turn still blocks (resumeKnown above, and the unknown case below).
  const assertPreflightLeavesGateOpen=async(failedRunId:string)=>{
    const gate=(await workflow.getSessionRecovery(principal,projectId,sessionId)).gate!;
    assert.equal(gate.phase,'open','a preflight failure does not close the recovery gate');
    assert.notEqual(gate.causeId,failedRunId,'the preflight-failed Run is not recorded as the gate cause');
    assert.ok((await workflow.listRuntimeRuns(principal,projectId)).filter(r=>r.sessionId===sessionId)
      .every(r=>['completed','failed','interrupted'].includes(r.state)));
  };
  const followupId = randomUUID();
  rejected(await issue({ ...reserveRun, runId: followupId,
    expectedVersion: ready.version! + 1, input: "Inspect the first native result and continue this accepted task" }),
    "RUN_COMPLETED_UNDELIVERED");
  assert.equal(await uow.read(projectId, tx => tx.getRuntimeRun(followupId)), null,
    "a completed Run cannot be followed by an ordinary reserve on the same Task revision");

  const followupTaskId = randomUUID();
  applied(await issue({ type: "task.create", taskId: followupTaskId, title: "Follow-up output",
    content: "# One artifact\nContinue with a separately accepted Task.", acceptance: "Review output",
    owner: ownerRoleId, documentIds: [documentId], evidence: "Follow-up accepted requirement" }));
  const followupReady = applied(await issue({ type: "task.start", taskId: followupTaskId, expectedVersion: 1,
    basis: [{ documentId, revisionId: document.revisionId }], reason: "Begin follow-up task" }));
  const followupRunId = randomUUID();
  const followup = applied(await issue({ ...reserveRun, runId: followupRunId, taskId: followupTaskId,
    expectedVersion: followupReady.version, input: "Inspect the first native result and continue accepted work" }));
  const followupRun = await workflow.getRuntimeRun(principal, projectId, followupRunId);
  assert.notEqual(followupRun.taskRevisionId, followupReady.revisionId, "each Turn freezes a new task revision");
  assert.equal((await workflow.getTaskRevision(principal, projectId, taskId, run.taskRevisionId)).basis?.id,
    run.basisSetId, "the first Turn keeps its sealed basis");
  rejected(await issue({ ...reserveRun, runId: randomUUID(), taskId: followupTaskId,
    expectedVersion: followupReady.version + 1 }), "SESSION_BUSY");
  await runtime.beginDispatch(projectId, followupRunId);
  await runtime.bindTurn(projectId, followupRunId, { id: "turn-2", status: "running" },
    { kind: "historyMarker", operationId: followup.operationId });
  assert.equal((await runtime.recordTurn(projectId, followupRunId, "turn-2", "completed", "Follow-up native Turn completed")).state,
    "completed");
  assert.equal((await workflow.getTask(principal, projectId, taskId)).task.state, "in_progress",
    "native completion never closes the accepted Task");

  const preflightRunId = randomUUID();
  applied(await issue({ ...reserveRun, runId: preflightRunId, taskId: otherTaskId }));
  const failed = await runtime.rejectDispatch(projectId, preflightRunId, "Sealed document body hash did not match");
  assert.equal(failed.state, "failed");
  assert.equal(failed.nativeTurnId, null);
  await assert.rejects(runtime.beginDispatch(projectId, preflightRunId), /already attempted/);
  assert.equal((await workflow.getTask(principal, projectId, otherTaskId)).task.state, "in_progress");
  await assertPreflightLeavesGateOpen(preflightRunId);

  const readyTask = async (title: string) => {
    const id = randomUUID();
    applied(await issue({ type: "task.create", taskId: id, title, content: "# One artifact\nUse the accepted basis.", acceptance: "Review output", owner: ownerRoleId, documentIds: [documentId], evidence: "Accepted basis" }));
    applied(await issue({ type: "task.start", taskId: id, expectedVersion: 1, basis: [{ documentId, revisionId: document.revisionId }], reason: "Begin work" }));
    return id;
  };
  const [thirdTaskId, fourthTaskId] = await Promise.all([readyTask("Third output"), readyTask("Fourth output")]);
  const concurrent = await Promise.all([
    issue({ ...reserveRun, runId: randomUUID(), taskId: thirdTaskId }),
    issue({ ...reserveRun, runId: randomUUID(), taskId: fourthTaskId }),
  ]);
  assert.equal(concurrent.filter(result => result.status === "applied").length, 1);
  assert.equal(concurrent.filter(result => result.status === "rejected" && result.code === "SESSION_BUSY").length, 1);
  const reserved = concurrent.find(result => result.status === "applied");
  assert.ok(reserved && reserved.status === "applied");
  const updatedDocument = applied(await issue({ type: "document.revise", documentId, expectedVersion: 2, body: "Revised basis", reason: "Change after reservation" }));
  applied(await issue({ type: "document.adopt", documentId, expectedVersion: 3, revisionId: updatedDocument.revisionId, reason: "New adopted basis" }));
  await assert.rejects(runtime.beginDispatch(projectId, reserved.entityId), /review pending basis impacts before dispatch/);
  assert.equal((await runtime.rejectDispatch(projectId, reserved.entityId, "Source changed after task freeze")).state, "failed");
  await assertPreflightLeavesGateOpen(reserved.entityId);

  const manuallyStartedTaskId = randomUUID();
  applied(await issue({ type: "task.create", taskId: manuallyStartedTaskId, title: "Manual start", content: "# Try a Turn",
    acceptance: "Review output", owner: ownerRoleId, documentIds: [documentId], evidence: "Current adopted basis" }));
  const manualStart = applied(await issue({ type: "task.start", taskId: manuallyStartedTaskId,
    expectedVersion: 1, basis: [{ documentId, revisionId: updatedDocument.revisionId }], reason: "Human starts Task" }));
  const assignmentClient = await pool.connect();
  try {
    await assignmentClient.query(`INSERT INTO task_session_assignment(project_id,task_id,version,task_revision_id,
      target_kind,target_id,recipient_actor_id,state,actor_id,reason,updated_at)
      VALUES($1,$2,1,$3,'owned',$4,$5,'assigned',$5,'fixed recipient before reserve',now())`,
      [projectId,manuallyStartedTaskId,manualStart.revisionId,sessionId,principal.actorId]);
  } finally { assignmentClient.release(); }
  const manualRunId = randomUUID();
  const lead: Principal = { ...principal, actorId: "runtime-lead" };
  applied(await workflow.execute(lead, { ...reserveRun, projectId, operationId: randomUUID(),
    runId: manualRunId, taskId: manuallyStartedTaskId, expectedVersion: manualStart.version } as Command));
  const recipientClient = await pool.connect();
  try {
    await recipientClient.query("BEGIN");
    const store = new PgOrdinaryRunSubmissionStore(recipientClient, projectId);
    const fixedRun = (await store.getRun(manualRunId))!;
    assert.notEqual(fixedRun.taskRevisionId, manualStart.revisionId);
    assert.equal(fixedRun.actorId, lead.actorId);
    assert.equal(await store.getFixedRecipient(manualRunId), principal.actorId,
      "real reserve R1→R2 keeps the fixed assignment recipient");
    const signedIntent = { projectId, operationId: randomUUID(), submissionId: randomUUID(),
      deliveryOperationId: randomUUID(), runId: manualRunId, taskId: manuallyStartedTaskId,
      sessionId, taskRevisionId: fixedRun.taskRevisionId, runInputHash: fixedRun.inputHash,
      deliveryIntent: { artifactRef: "repo:test", artifactRevision: "r1", contentHash: "a".repeat(64),
        technicalResult: "passed" as const, technicalEvidence: "test", reason: "result" } };
    await assert.rejects(submitOrdinaryRun(store, lead, signedIntent, new Date().toISOString(), deps.hasher),
      { code: "FORBIDDEN" });
    const signed = await submitOrdinaryRun(store, principal, signedIntent, new Date().toISOString(), deps.hasher);
    assert.equal(signed.submittedBy, principal.actorId);
    await recipientClient.query("COMMIT");
  } catch (error) { await recipientClient.query("ROLLBACK"); throw error; }
  finally { recipientClient.release(); }
  assert.equal((await runtime.rejectDispatch(projectId, manualRunId, "No external Turn started")).state, "failed");
  await assertPreflightLeavesGateOpen(manualRunId);

  const unresolvedTaskId = randomUUID();
  applied(await issue({ type: "task.create", taskId: unresolvedTaskId, title: "Uncertain dispatch", content: "# Try one Turn",
    acceptance: "Review output", owner: ownerRoleId, documentIds: [documentId], evidence: "Current adopted basis" }));
  const unresolvedReady = applied(await issue({ type: "task.start", taskId: unresolvedTaskId,
    expectedVersion: 1, basis: [{ documentId, revisionId: updatedDocument.revisionId }], reason: "Begin uncertain dispatch" }));
  const unresolvedRunId = randomUUID();
  applied(await issue({ ...reserveRun, runId: unresolvedRunId, taskId: unresolvedTaskId,
    expectedVersion: unresolvedReady.version }));
  await runtime.beginDispatch(projectId, unresolvedRunId);
  assert.deepEqual(await runtime.recoverDispatching(projectId), { sessions: [], runs: [unresolvedRunId] });
  rejected(await issue({ ...reserveRun, runId: randomUUID(), taskId: unresolvedTaskId,
    expectedVersion: unresolvedReady.version! + 1 }), "RECOVERY_BLOCKED");

  // The same migrated PG row and HTTP review entry must permit one continuation
  // only for an explicit, exact pre-turn native refusal. No new Run or operation is made.
  const continuationSessionId=randomUUID(),continuationThreadId=randomUUID();
  applied(await issue({...reserveSession,sessionId:continuationSessionId}));
  await runtime.beginSessionCreate(projectId,continuationSessionId);
  await runtime.bindSession(projectId,continuationSessionId,{
    ...binding,sessionId:continuationSessionId,nativeThreadId:continuationThreadId,nativeSessionId:randomUUID(),
  });
  const continuationTaskId=randomUUID();
  applied(await issue({type:'task.create',taskId:continuationTaskId,title:'Writer handoff',
    content:'Keep the original operation',acceptance:'One reviewed continuation',owner:ownerRoleId}));
  const continuationReady=applied(await issue({type:'task.start',taskId:continuationTaskId,expectedVersion:1,
    reason:'Controlled native writer refusal'}));
  const continuationRunId=randomUUID();
  applied(await issue({...reserveRun,runId:continuationRunId,taskId:continuationTaskId,
    sessionId:continuationSessionId,expectedVersion:continuationReady.version}));
  await runtime.beginDispatch(projectId,continuationRunId);
  const beforeRefusal=await workflow.getRuntimeRun(principal,projectId,continuationRunId);
  const fixedInputHash=createHash('sha256').update('controlled original input').digest('hex');
  const bodyHash=createHash('sha256').update('controlled original').digest('hex');
  const approvedPictures={hash:createHash('sha256').update(' input').digest('hex'),kind:'attached' as const,count:2};
  const refused=await runtime.markRunUnknown(projectId,continuationRunId,'Exact native thread/resume writer refusal',{
    threadId:continuationThreadId,operationId:beforeRefusal.operationId,requestId:41,code:-32600,inputHash:fixedInputHash,
    inputParts:{bodyHash,pictures:approvedPictures},
  });
  assert.equal(refused.preTurnProof?.status,'observed');
  assert.deepEqual(refused.preTurnProof?.inputParts,{bodyHash,pictures:approvedPictures},'what the approved input is made of is kept with it');
  await assert.rejects(pool.query(`UPDATE runtime_run SET pre_turn_proof=jsonb_set(pre_turn_proof,'{status}','"approved"'),
    version=version+1 WHERE project_id=$1 AND run_id=$2`,[projectId,continuationRunId]),
    /blocked gate|durable review/,'direct proof mutation cannot bypass reviewed continuation');
  const blockedGate=(await workflow.getSessionRecovery(principal,projectId,continuationSessionId)).gate!;
  assert.equal(blockedGate.phase,'blocked');
  let reviewFailure:unknown;
  let nativeAvailable=true;
  const reviewApp=await buildServer({service:workflow,credentials:[{
    token:ownerToken,actorId:principal.actorId,projectIds:[projectId],permissions:['task', 'document', 'session', 'management'], decisions: true,
  }],hasRuntimeGrant:()=>true,runtime:{
    nativeStartsAvailable:()=>nativeAvailable,
    readPreTurnContinuationDecision:(p:string,id:string,actor:Principal,
      command:Parameters<RuntimeWorkflowService['approvePreTurnContinuation']>[3])=>
      runtime.readPreTurnContinuationDecision(p,id,actor,command),
    approvePreTurnContinuation:async(p:string,id:string,actor:Principal,command:Parameters<RuntimeWorkflowService['approvePreTurnContinuation']>[3])=>{
      try{return await runtime.approvePreTurnContinuation(p,id,actor,command);}
      catch(error){reviewFailure=error;throw error;}
    },
  } as unknown as RuntimeRunner});
  try{
    const reviewBody={operationId:randomUUID(),sessionId:continuationSessionId,originalOperationId:beforeRefusal.operationId,
      expectedVersion:refused.version,expectedGateVersion:blockedGate.version,
      evidenceRef:'fixture://writer-released',reason:'Controlled same Thread writer handoff'};
    const reviewed=await reviewApp.inject({method:'POST',url:`/api/projects/${projectId}/runtime/runs/${continuationRunId}/pre-turn-continue`,
      headers:{authorization:`Bearer ${ownerToken}`},payload:reviewBody});
    assert.equal(reviewed.statusCode,200,`${reviewed.body}; ${String(reviewFailure)}`);
    assert.equal(reviewed.json().preTurnProof.status,'approved');
    const reviewEvents=await workflow.listRuntimeEvents(principal,projectId,continuationRunId);
    assert.equal(reviewEvents.filter(event=>event.kind==='run.reviewed'&&event.actorId===principal.actorId).length,1);
    nativeAvailable=false;
    const duplicate=await reviewApp.inject({method:'POST',url:`/api/projects/${projectId}/runtime/runs/${continuationRunId}/pre-turn-continue`,
      headers:{authorization:`Bearer ${ownerToken}`},payload:reviewBody});
    assert.equal(duplicate.statusCode,200,'the same decision reads its original result');
    assert.equal(duplicate.json().version,reviewed.json().version);
    const offlineNew=await reviewApp.inject({method:'POST',url:`/api/projects/${projectId}/runtime/runs/${continuationRunId}/pre-turn-continue`,
      headers:{authorization:`Bearer ${ownerToken}`},payload:{...reviewBody,operationId:randomUUID()}});
    assert.equal(offlineNew.json().code,'RUNTIME_UNAVAILABLE');
    nativeAvailable=true;
    const changedFirstIntent=await reviewApp.inject({method:'POST',url:`/api/projects/${projectId}/runtime/runs/${continuationRunId}/pre-turn-continue`,
      headers:{authorization:`Bearer ${ownerToken}`},payload:{...reviewBody,reason:'changed old review'}});
    assert.equal(changedFirstIntent.statusCode,409);
    assert.equal(changedFirstIntent.json().code,'PRE_TURN_DECISION_REUSED');
    // The pictures were lost after the approval: the same Task text goes out with a different pictures part, recorded once with the claim.
    const change={approvedInputHash:fixedInputHash,inputHash:createHash('sha256').update('controlled original failed').digest('hex'),
      pictures:{hash:createHash('sha256').update(' failed').digest('hex'),kind:'failed' as const,count:0},reason:'批准时附上 2 张，这次取图出错。'};
    const [firstClaim,duplicateClaim]=await Promise.all([
      runtime.claimPreTurnContinuation(projectId,continuationRunId,change),
      runtime.claimPreTurnContinuation(projectId,continuationRunId,change),
    ]);
    assert.equal([firstClaim,duplicateClaim].filter(Boolean).length,1);
    assert.deepEqual((firstClaim??duplicateClaim)?.preTurnProof?.inputParts,{bodyHash,pictures:approvedPictures});
    const changes=(await workflow.listRuntimeEvents(principal,projectId,continuationRunId)).filter(event=>event.kind==='run.continuationInput');
    assert.equal(changes.length,1,'recorded once, with the one claim that won');
    assert.ok(changes[0]!.detail.includes(fixedInputHash)&&changes[0]!.detail.includes(change.inputHash)&&changes[0]!.detail.includes(change.reason));
    const refusedAgain=await runtime.markRunUnknown(projectId,continuationRunId,
      'Second exact writer refusal',{threadId:continuationThreadId,operationId:beforeRefusal.operationId,
        requestId:42,code:-32600,inputHash:fixedInputHash});
    const changedOld=await reviewApp.inject({method:'POST',url:`/api/projects/${projectId}/runtime/runs/${continuationRunId}/pre-turn-continue`,
      headers:{authorization:`Bearer ${ownerToken}`},payload:{...reviewBody,expectedVersion:refusedAgain.version}});
    assert.equal(changedOld.statusCode,409,'old decision cannot approve a later refusal with updated version');
    assert.equal(changedOld.json().code,'PRE_TURN_DECISION_REUSED');
    const originalReadback=await reviewApp.inject({method:'POST',url:`/api/projects/${projectId}/runtime/runs/${continuationRunId}/pre-turn-continue`,
      headers:{authorization:`Bearer ${ownerToken}`},payload:reviewBody});
    assert.equal(originalReadback.statusCode,200);
    assert.equal(originalReadback.json().version,reviewed.json().version);
    const newReview=await reviewApp.inject({method:'POST',url:`/api/projects/${projectId}/runtime/runs/${continuationRunId}/pre-turn-continue`,
      headers:{authorization:`Bearer ${ownerToken}`},payload:{...reviewBody,operationId:randomUUID(),
        expectedVersion:refusedAgain.version,evidenceRef:'fixture://writer-released-again'}});
    assert.equal(newReview.statusCode,200,newReview.body);
    assert.equal((await workflow.listRuntimeEvents(principal,projectId,continuationRunId))
      .filter(event=>event.kind==='run.reviewed').length,2);
  }finally{await reviewApp.close();}
  const [claimed,secondClaim]=await Promise.all([
    runtime.claimPreTurnContinuation(projectId,continuationRunId),
    runtime.claimPreTurnContinuation(projectId,continuationRunId),
  ]);
  assert.equal([claimed,secondClaim].filter(Boolean).length,1);
  assert.equal((await workflow.getRuntimeRun(principal,projectId,continuationRunId)).preTurnProof?.status,'attempting');
  const resumed=await runtime.bindTurn(projectId,continuationRunId,{id:'original-operation-turn',status:'running'},
    {kind:'startReply',operationId:beforeRefusal.operationId});
  assert.equal(resumed.state,'running');
  assert.equal(resumed.operationId,beforeRefusal.operationId);
  assert.equal(resumed.preTurnProof?.status,'consumed');
  assert.equal(await runtime.claimPreTurnContinuation(projectId,continuationRunId),null);
});
