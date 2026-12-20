// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, {type TestContext} from "node:test";
import { WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { SessionObservationService } from "@evoloop/core/session-observation";
import { buildServer } from "../../apps/coordinator/src/server.js";
import { SessionMessagePump } from "../../apps/coordinator/src/session-messages/pump.js";
import type { RuntimeBinding, RuntimeTurn } from "@evoloop/contracts/runtime";
import { createSenderClassOf, senderFromMessage } from "../../apps/coordinator/src/session-messages/sender.js";
import { effectiveRoleRevisionId, postRoleNotices, roleDescriptionDeliveries } from "../../apps/coordinator/src/session-preparation/role-notices.js";
import { NEVER_STARTED_FAILURE_CATEGORY, NEVER_STARTED_FAILURE_ENDING } from "@evoloop/core/session-messages";
import { roleStanding } from "../../apps/coordinator/src/session-preparation/role-standing.js";
import { ordinaryRoleContext } from "../../apps/coordinator/src/session-messages/role-context.js";
import pg from "pg";
import type { Principal } from "@evoloop/contracts";
import type { RoleCommand, RoleProposal } from "@evoloop/contracts/roles";
import { applyRole, RoleRuleError } from "../../packages/core/src/roles/index.js";
import { PgRoleStore } from "../../packages/adapter-postgres/src/roles.js";
import { migrate, PostgresUnitOfWork } from "../../packages/adapter-postgres/src/index.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/\/evoloop_[a-z_]*test(?:\?|$)/.test(url)) throw new Error("TEST_DATABASE_URL must name a dedicated evoloop_*test database");
const now = "2026-10-20T09:00:00.000Z";
const proposal = (taskId: string): RoleProposal => ({
  title: "Release stewardship", goal: "Own release health", independentResponsibility: "Judge release readiness independently", ownerScope: "this project's releases",
  inputs: ["release plan"], writableAssets: ["release notes"], deliverables: ["release decision"], triggers: ["candidate release"], workflow: "Inspect, test and decide", handoffBoundary: "handoff to product owner",
  evidence: [
    { kind: "rework", observation: "three repeated release failures", sourceRef: "task:release-history", observedAtUtc: now },
    { kind: "effect", observation: "consumers lost a release", sourceRef: "review:consumer", observedAtUtc: now },
    { kind: "cost", observation: "six hours of recovery", sourceRef: "run:cost", observedAtUtc: now },
  ],
  alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind: kind as RoleProposal["alternatives"][number]["kind"], assessment: `${kind} does not own independent release judgement`, estimatedCost: "one day" })),
  firstTaskId: taskId, baseline: "three failures per month", expectedEffect: "fewer failures", costLimit: "two hours per release", trialDays: 14, reviewAtUtc: "2026-10-27T09:00:00.000Z", exitCriteria: "retire without measured improvement",
});

async function roleFixture(t: TestContext) {
  await migrate(url);
  const pool = new pg.Pool({ connectionString: url, max: 3 }); t.after(() => pool.end());
  const projectId = randomUUID(), taskId = randomUUID(), source = randomUUID(), target = randomUUID();
  const principal: Principal = { actorId: "manager", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'role fixture',now())", [projectId]);
  const initialRevisionId = randomUUID(), contentDocumentId = randomUUID(), contentRevisionId = randomUUID();
  const initialClient = await pool.connect();
  try {
    await initialClient.query("BEGIN");
    await initialClient.query("INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,kind,status) VALUES($1,$2,'Release',1,$3,'task','draft')", [projectId,contentDocumentId,contentRevisionId]);
    await initialClient.query("INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,previous_revision_id,reason) VALUES($1,$2,$3,'# Check readiness','markdown',$4,'manager',now(),null,'trial fixture')", [projectId,contentDocumentId,contentRevisionId,createHash("sha256").update("# Check readiness").digest("hex")]);
    await initialClient.query("INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,kind,content_document_id,content_revision_id) VALUES($1,$2,1,$3,'Release','Record result',$4,'todo',null,$5,$6)", [projectId,taskId,initialRevisionId,source,contentDocumentId,contentRevisionId]);
    await initialClient.query("INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,kind,content_document_id,content_revision_id,actor_id,reason,created_at) VALUES($1,$2,$3,1,'Release','Record result',$4,'todo',null,$5,$6,'manager','trial fixture',now())", [projectId,taskId,initialRevisionId,source,contentDocumentId,contentRevisionId]);
    await initialClient.query("COMMIT");
  } catch (error) { await initialClient.query("ROLLBACK"); throw error; } finally { initialClient.release(); }
  const store = new PgRoleStore(pool);
  const run = (command: RoleCommand, nowUtc = now) => store.transaction(projectId, tx => applyRole(tx, principal, command, { nowUtc, nextId: randomUUID }));
  const cmd = (type: RoleCommand["type"], roleId: string, rest: Record<string, unknown>): RoleCommand => ({ type, projectId, roleId, operationId: randomUUID(), ...rest } as RoleCommand);
  return {projectId, taskId, source, target, pool, principal, store, cmd, run, contentDocumentId, contentRevisionId};
}

test("PG role trial, immutable review, explicit task handoff and retirement gates", async t => {
  const {projectId, taskId, source, target, pool, store, cmd, run, contentDocumentId, contentRevisionId} = await roleFixture(t);
  let sourceResult = await run(cmd("role.propose", source, { proposal: proposal(taskId) }));
  let targetResult = await run(cmd("role.propose", target, { proposal: proposal(taskId) }));
  await assert.rejects(() => run(cmd("role.decide", source, { expectedVersion: 99, decision: "accept-trial", reason: "reviewed" })), (error: unknown) => error instanceof RoleRuleError && error.code === "VERSION_CONFLICT");
  sourceResult = await run(cmd("role.decide", source, { expectedVersion: sourceResult.version, decision: "accept-trial", reason: "trial approved" }));
  targetResult = await run(cmd("role.decide", target, { expectedVersion: targetResult.version, decision: "accept-trial", reason: "trial approved" }));
  targetResult = await run(cmd("role.review", target, { expectedVersion: targetResult.version, decision: "activate", effectEvidence: "readiness improved", effectEvidenceRefs: ["task:release-review"], costEvidence: "one hour", costEvidenceRefs: ["run:cost-report"], baselineComparison: "better than baseline", reason: "retain" }), "2026-10-27T10:00:00.000Z");
  const ownedSessionId = randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/fixture','scope','danger-full-access','never','ready',1,$4,$5,$6,'manager',now(),now())`, [projectId,ownedSessionId,target,`fixture-thread-${randomUUID()}`,`fixture-session-${randomUUID()}`,randomUUID()]);
  targetResult = await run(cmd("role.bindSession", target, { expectedVersion: targetResult.version, sessionId: ownedSessionId, note: "reserved runtime identity confirmed" }));
  assert.equal((await store.transaction(projectId, tx => tx.listSessionBindings(target))).length, 1);
  assert.equal((await store.transaction(projectId, tx => tx.getRole(source)))?.state, "trial", "review expiry alone does not create a permanent role");
  await assert.rejects(() => run(cmd("role.bindSession", source, { expectedVersion: sourceResult.version, sessionId: randomUUID(), note: "arbitrary desktop" })), (error: unknown) => error instanceof RoleRuleError && error.code === "SESSION_UNOWNED");
  const handoffId = randomUUID();
  sourceResult = await run(cmd("role.handoff", source, { expectedVersion: sourceResult.version, handoffId, kind: "task", sourceRef: taskId, targetRoleId: target, observedTaskVersion: 1, note: "manager reviewed assignment" }));
  sourceResult = await run(cmd("role.review", source, { expectedVersion: sourceResult.version, decision: "retire", effectEvidence: "no improvement", effectEvidenceRefs: ["task:release-review"], costEvidence: "three hours", costEvidenceRefs: ["run:cost-report"], baselineComparison: "worse than baseline", reason: "withdraw" }), "2026-10-27T10:00:00.000Z");
  await assert.rejects(() => run(cmd("role.retire", source, { expectedVersion: sourceResult.version, reason: "close", knowledgeDisposition: "knowledge awaiting handoff", runtimeDisposition: "runtime status unknown" })), (error: unknown) => error instanceof RoleRuleError && error.code === "RETIREMENT_BLOCKED");
  await assert.rejects(() => run(cmd("role.ackHandoff", source, { expectedVersion: sourceResult.version, handoffId, note: "claimed" })), (error: unknown) => error instanceof RoleRuleError && error.code === "TASK_TRANSFER_UNCONFIRMED");
  // Simulate a separate, reviewed Task workflow revision. Role command never changes Task owner.
  const taskRevisionId = randomUUID();
  const transferClient = await pool.connect();
  try {
    await transferClient.query("BEGIN");
    await transferClient.query("INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,kind,content_document_id,content_revision_id,actor_id,reason,created_at) VALUES($1,$2,$3,2,'Release','Record result',$4,'todo',null,$5,$6,'manager','reviewed owner transfer',now())", [projectId,taskId,taskRevisionId,target,contentDocumentId,contentRevisionId]);
    await transferClient.query("UPDATE task SET version=2,current_revision_id=$3,owner=$4 WHERE project_id=$1 AND task_id=$2", [projectId,taskId,taskRevisionId,target]);
    await transferClient.query("COMMIT");
  } catch (error) { await transferClient.query("ROLLBACK"); throw error; } finally { transferClient.release(); }
  sourceResult = await run(cmd("role.ackHandoff", source, { expectedVersion: sourceResult.version, handoffId, note: "new owner confirmed" }));
  const sessionId = randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/fixture','scope','danger-full-access','never','unknown',1,$4,'manager',now(),now())`, [projectId,sessionId,source,randomUUID()]);
  await assert.rejects(() => run(cmd("role.retire", source, { expectedVersion: sourceResult.version, reason: "close", knowledgeDisposition: "task handoff acknowledged", runtimeDisposition: "runtime remains unknown" })), (error: unknown) => error instanceof RoleRuleError && error.code === "RETIREMENT_BLOCKED");
  await pool.query("UPDATE runtime_session SET state='closed',version=2,updated_at=now() WHERE project_id=$1 AND session_id=$2", [projectId,sessionId]);
  sourceResult = await run(cmd("role.retire", source, { expectedVersion: sourceResult.version, reason: "handoff checked", knowledgeDisposition: "knowledge reviewed with new owner", runtimeDisposition: "all sessions closed" }));
  assert.equal((await store.transaction(projectId, tx => tx.getRole(source)))?.state, "retired");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM role_revision WHERE project_id=$1 AND role_id=$2", [projectId,source])).rows[0]?.n, sourceResult.version);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM role_trial_review WHERE project_id=$1 AND role_id=$2", [projectId,source])).rows[0]?.n, 1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM role_handoff_event WHERE project_id=$1 AND handoff_id=$2", [projectId,handoffId])).rows[0]?.n, 2);
  const history = await store.transaction(projectId, async tx => ({ page: await tx.listRoles(1), revisions: await tx.listRevisions(source), reviews: await tx.listReviews(source), handoffs: await tx.listHandoffs(source) }));
  assert.equal(history.page.items.length, 1);
  assert(history.page.nextCursor);
  assert.equal(history.revisions.length, sourceResult.version);
  assert.equal(history.reviews.length, 1);
  assert.equal(history.handoffs[0]?.state, "acknowledged");
  await assert.rejects(() => pool.query("DELETE FROM role_trial_review WHERE project_id=$1 AND role_id=$2", [projectId,source]), /immutable/);
});

test("bound sessions receive accepted descriptions once, catch up to the current version, and report native delivery", async t => {
  const {projectId, taskId, source: roleId, pool, principal, cmd} = await roleFixture(t);
  const sessionIds = [randomUUID(), randomUUID(), randomUUID()];
  const sender: Principal = {...principal, actorId: "fixture-notifier", permissions: ["session"], decisions: false};
  const token = randomUUID().repeat(2);
  const uow = new PostgresUnitOfWork(pool);
  const deps = {uow, clock: {now: () => now}, ids: {next: randomUUID}, hasher: {hash: (s: string) => createHash("sha256").update(s).digest("hex")}};
  const settings = {enabled: true, grants: sessionIds.map((sessionId, index) => ({enabled: true, projectId, sessionId,
    receiverRoleId: roleId, receiverActorId: `fixture-reader-${index}`, senderActorId: sender.actorId, cwd: "/fixture"}))};
  const messages = new SessionMessageService({...deps, grantFor: async (_message, session) => settings.grants.find(g => g.sessionId === session.id) ?? null});
  const classify = createSenderClassOf({identities: [], notices: () => ({senderActorId: sender.actorId, receiverActorId: "fixture-leader"}), grants: settings.grants});
  const received: Array<{sessionId: string; input: string; turn: RuntimeTurn}> = [];
  const runtime = {
    isReady: () => true, registerBinding: async () => {},
    qualifyConversationThread: async () => ({available: true, reason: "fixture", fingerprint: "a".repeat(64)}),
    startConversationTurn: async (binding: RuntimeBinding, input: string) => {
      const turn = {id: randomUUID(), status: "completed", completedAtUtc: now};
      received.push({sessionId: binding.sessionId, input, turn});
      return turn;
    },
    listTurns: async (b: RuntimeBinding) => ({data: received.filter(r => r.sessionId === b.sessionId).map(r => r.turn), nextCursor: null}),
    listItems: async () => ({data: [], nextCursor: null}),
  };
  const pump = new SessionMessagePump({service: messages, projects: async () => [projectId], runtime: () => runtime,
    canStart: async () => true, canWrite: () => true, pollIntervalMs: 1000, onError: error => {throw error;},
    senderClass: async message => classify(senderFromMessage(message)),
    // As the coordinator does: each Turn's Role pointer is the revision in force for that Session.
    roleContext: async message => message.target.kind !== "owned" ? null : ordinaryRoleContext({command: "evoloop", projectId, roleId,
      revisionId: (await effectiveRoleRevisionId(pool, projectId, roleId, message.target.sessionId))!, skills: []})});
  const start = async () => {
    const service = new WorkflowService(deps);
    const app = await buildServer({service, credentials: [{...principal, token}], sessionMessages: messages,
      sessionWork: new SessionObservationService({uow}), senderClassResolver: async () => classify});
    const url = await app.listen({host: "127.0.0.1", port: 0});
    return {app, service, url};
  };
  let coordinator = await start();
  t.after(() => coordinator.app.close());
  const post = (command: RoleCommand) => coordinator.service.execute(principal, command);
  const apply = async (command: RoleCommand) => {
    const result = await post(command);
    assert.equal(result.status, "applied", JSON.stringify(result));
    return result;
  };
  let attempts = 0;
  const tick = () => postRoleNotices(pool, {execute: (actor, command) => {
    attempts++; return coordinator.service.execute(actor, command);
  }}, sender, projectId, settings, async () => true, () => true);
  const statuses = () => roleDescriptionDeliveries(pool, projectId, roleId);
  const list = async (sessionId: string) => (await messages.list(projectId, {kind: "owned", sessionId}, 50)).items;
  const spec = proposal(taskId);
  await apply(cmd("role.propose", roleId, {proposal: spec}));
  await apply(cmd("role.decide", roleId, {decision: "accept-trial", expectedVersion: 1, reason: "initial acceptance"}));
  for (const [i, sessionId] of sessionIds.entries()) {
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/fixture','project','danger-full-access','never','ready',1,$4,$4,$5,'manager',now(),now())`,
      [projectId, sessionId, roleId, randomUUID(), randomUUID()]);
    await apply(cmd("role.bindSession", roleId, {sessionId, expectedVersion: i + 2, note: "fixture binding"}));
    await tick();
    const items = await list(sessionId);
    assert.equal(items.length, 1);
    const detail = await fetch(`${coordinator.url}/api/projects/${projectId}/session-messages/${items[0]!.id}`, {headers: {authorization: `Bearer ${token}`}});
    assert.equal(detail.status, 200);
    const {message} = await detail.json();
    assert.equal(message.senderClass, "system");
    assert.equal(message.senderActorId, sender.actorId);
    const [bound] = (await pool.query("SELECT role_revision_id FROM role_session_binding WHERE project_id=$1 AND session_id=$2", [projectId, sessionId])).rows;
    assert.equal(message.content, [`职责说明 · 第 ${i + 3} 版`, `职责：${spec.title}`, `目标：${spec.goal}`, `负责范围：${spec.ownerScope}`,
      `什么时候做：${spec.triggers.join("；")}`, `用到的输入：${spec.inputs.join("；")}`, `可以改的：${spec.writableAssets.join("；")}`,
      `做法：${spec.workflow}`, `交付：${spec.deliverables.join("；")}`, `交接边界：${spec.handoffBoundary}`, `回看日：${spec.reviewAtUtc}`,
      `本版完整原文：evoloop get /api/projects/${projectId}/roles/${roleId}/revisions/${bound.role_revision_id}`].join("\n"));
    assert.equal((await statuses()).find(s => s.sessionId === sessionId)?.deliveredVersion, null);
    await pump.tick(); await pump.tick();
    const envelope = received.filter(r => r.sessionId === sessionId);
    assert.equal(envelope.length, 1);
    assert.match(envelope[0]!.input, /fixture-notifier.*a platform notice/);
    assert.ok(envelope[0]!.input.endsWith(message.content));

  }
  await tick();
  assert.equal(attempts, 3, "each binding must be posted only once across repeated ticks");
  await apply(cmd("role.revise", roleId, {proposal: {...spec, ownerScope: "new scope"}, expectedVersion: 5, reason: "clarified scope"}));
  await tick();
  assert.equal(attempts, 3, "candidate must not produce a notification");
  // A pending revision is not in force: the pointer each Turn and Run gets stays on the Session's accepted version.
  const pendingRevision = (await pool.query("SELECT current_revision_id FROM role_definition WHERE project_id=$1 AND role_id=$2", [projectId, roleId])).rows[0].current_revision_id;
  for (const [i, sessionId] of sessionIds.entries()) {
    const pointer = await effectiveRoleRevisionId(pool, projectId, roleId, sessionId);
    assert.notEqual(pointer, pendingRevision);
    assert.equal((await pool.query("SELECT version FROM role_revision WHERE project_id=$1 AND revision_id=$2", [projectId, pointer])).rows[0].version, i + 3);
  }
  // Each Session last worked on its notice Turn, under the version its recorded pointer names. Binding versions repeat
  // the accepted text, so no Session counts as behind the Role's text in force (version 5).
  for (const [i, sessionId] of sessionIds.entries()) {
    const row = (await statuses()).find(s => s.sessionId === sessionId)!;
    assert.deepEqual([row.lastWorkedKind, row.lastWorkedVersion, row.lastWorkedAt, row.sameTextAsRole], ["message", i + 3, now, true]);
  }
  assert.ok((await statuses()).every(s => s.currentVersion === s.deliveredVersion && s.deliveredAt === now));
  const unavailable = sessionIds[2]!;
  const state = (value: string) => pool.query("UPDATE runtime_session SET state=$3,version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2",
    [projectId, unavailable, value]);
  await state("unknown");
  const accept = cmd("role.decide", roleId, {decision: "accept-trial", expectedVersion: 6, reason: "scope approved"});
  await apply(accept);
  assert.ok((await statuses()).every(s => s.currentVersion === 7 && s.deliveredVersion! < 7));
  await tick(); await apply(accept);
  await coordinator.app.close(); coordinator = await start();
  await tick();
  assert.equal(attempts, 5, "replay and coordinator restart must not attempt another post for the same version");
  for (const sessionId of sessionIds.slice(0, 2)) {
    const items = await list(sessionId);
    assert.equal(items.length, 2);
    const update = items.find(item => item.content.startsWith("职责说明更新到第 7 版\n"));
    assert.ok(update);
    for (const fact of ["修订理由：clarified scope", "接受理由：scope approved", "负责范围：new scope"]) assert.ok(update.content.includes(fact), fact);
  }
  await pump.tick(); await pump.tick();
  assert.equal(received.filter(r => r.input.includes("职责说明更新到第 7 版")).length, 2);
  assert.equal((await list(unavailable)).length, 1);
  await apply(cmd("role.review", roleId, {expectedVersion: 7, decision: "activate", effectEvidence: "ready", effectEvidenceRefs: ["test:effect"],
    costEvidence: "bounded", costEvidenceRefs: ["test:cost"], baselineComparison: "improved", reason: "trial complete"}));
  await tick(); await state("ready"); await tick(); await tick();
  const catchup = await list(unavailable);
  assert.equal(catchup.length, 2);
  assert.equal(catchup.filter(m => m.content.startsWith("职责说明更新到第 8 版\n")).length, 1);
  await pump.tick(); await pump.tick();
  const restored = received.filter(r => r.sessionId === unavailable);
  assert.equal(restored.length, 2);
  assert.ok(restored[1]!.input.includes("职责说明更新到第 8 版"));
  assert.equal(catchup.some(m => m.content.startsWith("职责说明更新到第 7 版")), false);
  await apply(cmd("role.revise", roleId, {proposal: spec, expectedVersion: 8, reason: "add review step"}));
  await apply(cmd("role.decide", roleId, {decision: "accept-trial", expectedVersion: 9, reason: "approved"}));
  await tick();
  const queued = (await list(unavailable)).find(m => m.content.startsWith("职责说明更新到第 10 版"))!;
  assert.equal(queued.state, "queued");
  await state("unknown");
  await apply(cmd("role.review", roleId, {expectedVersion: 10, decision: "continue-trial", nextReviewAtUtc: "2026-10-28T00:00:00.000Z",
    effectEvidence: "follow-up", effectEvidenceRefs: ["test:follow-up"], costEvidence: "bounded", costEvidenceRefs: ["test:cost"],
    baselineComparison: "improved", reason: "extend trial"}));
  await state("ready"); await tick(); await pump.tick(); await pump.tick();
  assert.equal((await messages.get(projectId, queued.id)).state, "cancelled");
  assert.ok(received.filter(r => r.sessionId === unavailable).at(-1)!.input.includes("职责说明更新到第 11 版"));

});

test("role standing names who accepted the text in force, keeps it through a pending, deferred and rejected revision, and counts the Role's work", async t => {
  const {projectId, taskId, source: roleId, pool, principal, cmd, run} = await roleFixture(t);
  const workflow = new WorkflowService({uow: new PostgresUnitOfWork(pool), clock: {now: () => now}, ids: {next: randomUUID},
    hasher: {hash: (s: string) => createHash("sha256").update(s).digest("hex")}});
  const standing = (who: Principal = principal) => roleStanding({pool, service: workflow, nowUtc: () => "2026-10-21T09:00:00.000Z"}, who, projectId, roleId, 7);
  const spec = proposal(taskId);
  await run(cmd("role.propose", roleId, {proposal: spec}));
  // A first proposal still pending, with no binding: nothing is in force, and the pointer is none, not the proposal.
  assert.equal(await effectiveRoleRevisionId(pool, projectId, roleId, randomUUID()), null);
  await run(cmd("role.decide", roleId, {decision: "accept-trial", expectedVersion: 1, reason: "the user asked for it"}));
  const empty = await standing();
  assert.deepEqual([empty.sessionScope, empty.sessions, empty.closedSessions], ["project", [], []]);
  const sessionId = randomUUID(), otherSession = randomUUID();
  for (const id of [sessionId, otherSession]) await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
    native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/fixture','project','danger-full-access','never','ready',1,$4,$4,$5,'manager',now(),now())`, [projectId, id, roleId, randomUUID(), randomUUID()]);
  await run(cmd("role.bindSession", roleId, {sessionId, expectedVersion: 2, note: "fixture binding"}));

  let view = await standing();
  assert.deepEqual(view.effective && [view.effective.version, view.effective.state, view.effective.decision, view.effective.actorId, view.effective.reason],
    [3, "trial", "accept-trial", "manager", "the user asked for it"], "the binding version carries the accepted text and its acceptance");
  assert.equal(view.pending, null);
  assert.deepEqual(view.sessions.map(s => [s.sessionId, s.currentVersion, s.sameTextAsRole, s.lastWorkedAt]), [[sessionId, 3, true, null]]);
  assert.deepEqual(view.evidence.firstTask, {id: taskId, title: "Release", state: "todo"});
  assert.deepEqual([view.evidence.tasks, view.evidence.runs, view.evidence.deliveries], [{todo: 1}, {}, {count: 0, tasks: 0, reworkedTasks: 0, used: 0}]);

  const accepted = view.effective!.revisionId;
  await run(cmd("role.revise", roleId, {proposal: {...spec, ownerScope: "every release"}, expectedVersion: 3, reason: "wider scope"}));
  view = await standing();
  assert.deepEqual([view.effective?.version, view.pending?.version, view.pending?.state, view.pending?.proposedBy, view.pending?.reason, view.pending?.deferred],
    [3, 4, "candidate", "manager", "wider scope", null]);
  assert.equal(await effectiveRoleRevisionId(pool, projectId, roleId, sessionId), accepted, "a candidate is not in force");
  assert.equal(await effectiveRoleRevisionId(pool, projectId, roleId, otherSession), accepted, "an unbound Session gets the Role's text in force");
  await run(cmd("role.decide", roleId, {decision: "defer", expectedVersion: 4, reason: "after the release"}));
  view = await standing();
  assert.deepEqual([view.pending?.version, view.pending?.state, view.pending?.reason, view.pending?.deferred?.reason], [5, "deferred", "wider scope", "after the release"]);
  await run(cmd("role.decide", roleId, {decision: "reject", expectedVersion: 5, reason: "keep the accepted scope"}));
  view = await standing();
  assert.deepEqual([view.pending, view.effective?.revisionId], [null, accepted], "the rejected revision leaves the accepted text in force");
  const role = await workflow.getRole(principal, projectId, roleId);
  assert.deepEqual([role.version, role.state, role.proposal.ownerScope], [6, "trial", spec.ownerScope]);
  assert.equal((await pool.query("SELECT count(*)::int n FROM role_session_notice WHERE project_id=$1 AND revision_id=$2", [projectId, role.currentRevisionId])).rows[0].n, 0,
    "returning to the accepted text sends no notice");

  // Work in the window: two Runs on one Task, each with a delivery (one rework), one used by its consumer; an older Run is outside.
  const work = await workflow.execute(principal, {type: "task.create", projectId, operationId: randomUUID(), taskId: randomUUID(), title: "Ship",
    content: "release work", acceptance: "released", owner: roleId, consumer: "qa", acceptanceTarget: "business_session"} as never);
  assert.equal(work.status, "applied", JSON.stringify(work));
  const shipId = work.status === "applied" ? work.entityId : "";
  await workflow.execute(principal, {type: "task.start", projectId, operationId: randomUUID(), taskId: shipId, expectedVersion: 1, reason: "fixture"} as never);
  const {revision} = await workflow.getTask(principal, projectId, shipId);
  // A started Run has its dispatch (first packet and Role pointer built) and its bound native Turn; a reserved one has neither.
  const event = (runId: string, kind: string, nativeTurnId: string | null, at: string) => pool.query(`INSERT INTO runtime_record_event(project_id,event_id,
    run_id,session_id,kind,detail,native_turn_id,actor_id,created_at) VALUES($1,$2,$3,$4,$5,'fixture',$6,'runtime',$7)`,
    [projectId, randomUUID(), runId, sessionId, kind, nativeTurnId, at]);
  const start = async (runId: string, dispatchedAt: string, boundAt: string) => {
    await event(runId, "run.dispatching", null, dispatchedAt);
    await event(runId, "run.bound", randomUUID(), boundAt);
  };
  const makeRun = async (createdAt: string, state: string) => {
    const runId = randomUUID(), started = state !== "requested";
    await pool.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,
      state,version,native_turn_id,actor_id,created_at,updated_at,execution_profile_snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7,'go',$8,$9,1,$10,'lead',$11,$11,NULL)`,
      [projectId, runId, shipId, revision.id, revision.basisSetId, sessionId, randomUUID(), "b".repeat(64), state, started ? randomUUID() : null, createdAt]);
    if (started) await start(runId, createdAt, createdAt);
    return runId;
  };
  const deliver = async (runId: string, createdAt: string) => {
    const id = randomUUID();
    await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,run_id,artifact_ref,artifact_revision,content_hash,
      technical_result,technical_evidence,reason,actor_id,submitted_by_actor_id,source_run_version,created_at)
      VALUES($1,$2,$3,$4,$5,'fixture:report','r1',$6,'passed','tested','delivered','lead','lead',1,$7)`, [projectId, id, shipId, revision.id, runId, "a".repeat(64), createdAt]);
    return id;
  };
  await makeRun("2026-10-01T09:00:00.000Z", "completed");
  const first = await deliver(await makeRun("2026-10-20T10:00:00.000Z", "completed"), "2026-10-20T11:00:00.000Z");
  // Reserved at 15:00 and not started (written before the failed Run, which closes the Session's start gate as a real failure does).
  const reserved = await makeRun("2026-10-20T15:00:00.000Z", "requested");
  await deliver(await makeRun("2026-10-20T12:00:00.000Z", "failed"), "2026-10-20T13:00:00.000Z");
  await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
    VALUES($1,$2,$3,$4,'qa','agent','used','used it','fixture','qa','2026-10-20T14:00:00.000Z')`, [projectId, randomUUID(), shipId, first]);
  view = await standing();
  assert.deepEqual([view.evidence.runs, view.evidence.deliveries], [{completed: 1, failed: 1, requested: 1}, {count: 2, tasks: 1, reworkedTasks: 1, used: 1}]);
  assert.deepEqual(view.evidence.tasks, {todo: 1, in_progress: 1});
  const row = view.sessions.find(s => s.sessionId === sessionId)!;
  assert.deepEqual([row.lastWorkedKind, row.lastWorkedAt, row.lastWorkedVersion], ["run", "2026-10-20T12:00:00.000Z", 3],
    "the Run reserved at 15:00 has not started: it has done no work and does not hide the last real work");
  // A Session-scoped reader sees only its own Sessions and their work.
  const scoped = await standing({...principal, sessionIds: [otherSession]});
  assert.deepEqual([scoped.sessions, scoped.evidence.runs, scoped.evidence.deliveries.count], [[], {}, 0]);

  const lastWork = async () => {
    const own = (await standing()).sessions.find(s => s.sessionId === sessionId)!;
    return [own.lastWorkedKind, own.lastWorkedAt, own.lastWorkedVersion];
  };
  // A version accepted after the Run was reserved and before it was dispatched is the one its first packet named.
  const later = new WorkflowService({uow: new PostgresUnitOfWork(pool), clock: {now: () => "2026-10-20T16:00:00.000Z"}, ids: {next: randomUUID},
    hasher: {hash: (s: string) => createHash("sha256").update(s).digest("hex")}});
  for (const command of [cmd("role.revise", roleId, {proposal: {...spec, ownerScope: "every release"}, expectedVersion: 6, reason: "wider scope again"}),
    cmd("role.decide", roleId, {decision: "accept-trial", expectedVersion: 7, reason: "now agreed"})]) {
    const result = await later.execute(principal, command);
    assert.equal(result.status, "applied", JSON.stringify(result));
  }
  assert.equal((await standing()).effective?.version, 8);
  await start(reserved, "2026-10-20T16:30:00.000Z", "2026-10-20T16:31:00.000Z");
  assert.deepEqual(await lastWork(), ["run", "2026-10-20T16:31:00.000Z", 8], "the Run worked by the version in force when it was dispatched");

  // A message whose Role pointer was saved at dispatch, but whose native start was then refused (no Turn bound), has done no work.
  const inForce = (await standing()).effective!.revisionId, messageId = randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'lead','refused start','failed',2,$5,$5)`, [projectId, messageId, randomUUID(), sessionId, "2026-10-20T17:00:00.000Z"]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,
    failure,read_only_policy_fingerprint,version,started_at,updated_at,role_context) VALUES($1,$2,$3,$4,$5,'reader','failed',NULL,'native start refused',$6,2,$7,$7,$8)`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), "a".repeat(64), "2026-10-20T17:00:00.000Z", `当前 Role 固定修订 ${roleId}@${inForce}`]);
  assert.deepEqual(await lastWork(), ["run", "2026-10-20T16:31:00.000Z", 8], "a message that never started does not hide the last real work");
  // A message that got a Turn id, which native history then proved never started (settled failed, the id kept), did no work either;
  // so did one settled that way before the category was written (only its failure text says so). One whose Turn ran and failed did.
  const message = async (at: string, failure: string, category: string | null) => {
    const id = randomUUID();
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'lead','work','failed',3,$5,$5)`, [projectId, id, randomUUID(), sessionId, at]);
    await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,
      failure,failure_category,read_only_policy_fingerprint,version,started_at,updated_at,role_context) VALUES($1,$2,$3,$4,$5,'reader','failed',$6,$7,$8,$9,3,$10,$10,$11)`,
      [projectId, randomUUID(), id, sessionId, randomUUID(), `turn-${randomUUID()}`, failure, category, "a".repeat(64), at, `当前 Role 固定修订 ${roleId}@${inForce}`]);
  };
  await message("2026-10-20T18:00:00.000Z", `Bound native Turn x never appeared in native history: the newest native Turn y ended earlier. ${NEVER_STARTED_FAILURE_ENDING}`,
    NEVER_STARTED_FAILURE_CATEGORY);
  await message("2026-10-20T18:30:00.000Z", `Bound native Turn z never appeared in native history. ${NEVER_STARTED_FAILURE_ENDING}`, null);
  assert.deepEqual(await lastWork(), ["run", "2026-10-20T16:31:00.000Z", 8], "a message proved never started does not hide the last real work");
  // Turns that ran and then ended badly are work. The settlement usually writes no category for them (no native error class).
  await message("2026-10-20T19:00:00.000Z", "Native Turn failed", null);
  assert.deepEqual(await lastWork(), ["message", "2026-10-20T19:00:00.000Z", 8], "a Turn that ran and failed, with no category, did work");
  await message("2026-10-20T19:10:00.000Z", "原生一侧已中断，没有完成时间", null);
  assert.deepEqual(await lastWork(), ["message", "2026-10-20T19:10:00.000Z", 8], "a Turn that ran and was interrupted, with no category, did work");
  await message("2026-10-20T19:20:00.000Z", "Native Turn failed", "turn_failed");
  assert.deepEqual(await lastWork(), ["message", "2026-10-20T19:20:00.000Z", 8], "a Turn that ran and failed with a native error class did work");

  await run(cmd("role.bindSession", roleId, {sessionId: otherSession, expectedVersion: 8, note: "replacement binding"}));
  await pool.query("UPDATE role_session_notice SET delivered_at=$3 WHERE project_id=$1 AND session_id=$2 AND initial",
    [projectId, sessionId, now]);
  const tokens = {owner: "o".repeat(40), scoped: "s".repeat(40), document: "d".repeat(40)};
  const app = await buildServer({
    service: workflow,
    roleStanding: (who, project, role, days) => roleStanding({pool, service: workflow, nowUtc: () => "2026-10-21T09:00:00.000Z"}, who, project, role, days),
    credentials: [
      {...principal, token: tokens.owner},
      {...principal, token: tokens.scoped, actorId: "only-original", sessionIds: [sessionId]},
      {...principal, token: tokens.document, actorId: "document-reader", permissions: ["document"]},
    ],
  });
  t.after(() => app.close());
  const read = async (token: string) => {
    const response = await app.inject({url: `/api/projects/${projectId}/roles/${roleId}/standing`, headers: {authorization: `Bearer ${token}`}});
    assert.equal(response.statusCode, 200, response.body);
    return response.json<Awaited<ReturnType<typeof roleStanding>>>();
  };
  const before = await read(tokens.owner);
  assert.deepEqual(before.sessions.map(row => row.sessionId).sort(), [sessionId, otherSession].sort());
  const original = before.sessions.find(row => row.sessionId === sessionId);
  assert.equal(original?.deliveredAt, now);

  await pool.query("UPDATE runtime_session SET state='closed',version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2", [projectId, sessionId]);
  const [after, scopedAfter, documentAfter] = await Promise.all([read(tokens.owner), read(tokens.scoped), read(tokens.document)]);
  assert.deepEqual(after.sessions.map(row => row.sessionId), [otherSession]);
  assert.deepEqual(after.closedSessions, [original]);
  assert.deepEqual(after.evidence, before.evidence, "closing the Session preserves historical work and deliveries");
  assert.deepEqual([scopedAfter.sessionScope, scopedAfter.sessions, scopedAfter.closedSessions], ["restricted", [], [original]]);
  assert.deepEqual(scopedAfter.evidence.deliveries, before.evidence.deliveries, "the scoped reader keeps its own history");
  assert.deepEqual([documentAfter.sessionScope, documentAfter.sessions, documentAfter.closedSessions, documentAfter.evidence.runs,
    documentAfter.evidence.deliveries.count], ["restricted", [], [], {}, 0]);
});
