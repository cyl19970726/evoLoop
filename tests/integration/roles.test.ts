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
import { postRoleNotices, roleDescriptionDeliveries } from "../../apps/coordinator/src/session-preparation/role-notices.js";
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
    senderClass: async message => classify(senderFromMessage(message))});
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
    assert.equal(message.content, [`职责说明 · 第 ${i + 3} 版`, `职责：${spec.title}`, `负责范围：${spec.ownerScope}`, `做法：${spec.workflow}`,
      `交付：${spec.deliverables.join("\n")}`, `交接边界：${spec.handoffBoundary}`, `回看日：${spec.reviewAtUtc}`,
      `开工前读取当前职责：evoloop read role ${roleId} --project ${projectId}`].join("\n"));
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
