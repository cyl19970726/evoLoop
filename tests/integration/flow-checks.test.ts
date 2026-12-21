// Dedicated PostgreSQL only. The development team's Flow, end to end: one Delivery is queued to two check Sessions at
// once, a not-used by the second checker sends the work back to the author, and the Task closes only once both checks
// used the Delivery. The Leader relays nothing.
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { escalateFlowChecks, listAcceptanceQueue, listFlowRecipients } from "@evoloop/adapter-postgres/acceptance-queue";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { tickAcceptanceQueue } from "../../apps/coordinator/src/acceptance-relay/automatic.js";
import { mergeAcceptanceRoutes } from "../../apps/coordinator/src/acceptance-relay/flow-routes.js";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.js";
import { readManifest } from "../../apps/cli/src/team-manifest.js";
import { seedSealingWorkerSubmission } from "../../packages/adapter-postgres/test/signed-worker-fixture.js";

test("a dev-team Flow queues both checks at once, sends a not-used back to the author and closes only when both used", async t => {
  const database = process.env.TEST_DATABASE_URL;
  assert.ok(database);
  const schema = "flow_checks_" + randomUUID().replaceAll("-", "").slice(0, 16);
  await migrate(database, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  const scratch = await mkdtemp(join(tmpdir(), "flow-checks-"));
  t.after(async () => {
    await pool.end();
    await rm(scratch, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: database });
    await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const uow = new PostgresUnitOfWork(pool), hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const businessActors = new Map<string, string>();
  const deps = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash },
    sessionLineBusinessActor: async (_: string, sessionId: string) => businessActors.get(sessionId) ?? null };
  const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
  const projectId = randomUUID(), roleId = randomUUID(), roleRevisionId = randomUUID();
  const principal = (actorId: string, permissions: Principal["permissions"] = ["task", "document", "session"]): Principal =>
    ({ actorId, projectIds: [projectId], permissions, decisions: true });
  const owner = principal("owner", ["task", "document", "session", "management"]);
  const author = principal("dev-impl"), checker = principal("dev-check"), checker2 = principal("dev-check-2"), architect = principal("architect");
  const dispatcher = principal("flow-dispatcher", ["task", "session", "document"]);
  const apply = async (command: Record<string, unknown>, as: Principal = owner) => {
    const result = await workflow.execute(as, { projectId, operationId: randomUUID(), ...command } as never);
    assert.equal(result.status, "applied", JSON.stringify(result));
    return result;
  };
  const refuse = async (command: Record<string, unknown>, as: Principal = owner) => {
    const result = await workflow.execute(as, { projectId, operationId: randomUUID(), ...command } as never)
      .catch(error => ({ status: "rejected" as const, code: (error as { code?: string }).code, message: String(error) }));
    assert.equal(result.status, "rejected", JSON.stringify(result));
    return result as { code: string; message: string };
  };

  await apply({ type: "project.create", title: "Flow checks" });
  const seed = await pool.connect();
  try {
    await seed.query("BEGIN");
    await seed.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','owner',now(),now()+interval '1 day',now())`, [projectId, roleId, roleRevisionId]);
    await seed.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'owner','trial',now(),now()+interval '1 day')`, [projectId, roleId, roleRevisionId]);
    await seed.query("COMMIT");
  } finally { seed.release(); }
  const session = async (actor: Principal) => {
    const id = randomUUID();
    await apply({ type: "runtime.session.reserve", sessionId: id, roleId, cwd: `/tmp/flow-checks-${id}`,
      authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, author);
    await runtime.beginSessionCreate(projectId, id);
    const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(id)))!;
    await runtime.bindSession(projectId, id, { owner: "evoloop-codex-app-server", projectId, sessionId: id, roleId, cwd: saved.cwd,
      authorizationScope: "project", nativeThreadId: `thread-${id}`, nativeSessionId: `native-${id}`,
      resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
        executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
    businessActors.set(id, actor.actorId);
    return id;
  };
  // All five seats share one Role, as in the dev instance: names tell them apart.
  const authorSession = await session(author), checkSession = await session(checker), check2Session = await session(checker2),
    architectureSession = await session(architect), leaderSession = await session(owner);
  const member = (name: string, actor: Principal, sessionId: string) => ({ name, roleId, actorId: actor.actorId, sessionId });
  // team.configure has its own tests and checks registered signers; write the revision the way it would be stored.
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'owner','seed',now())", [projectId,
    { members: [member("leader", owner, leaderSession), member("impl", author, authorSession), member("check", checker, checkSession),
      member("check-2", checker2, check2Session), member("architecture", architect, architectureSession)], routes: [] }]);

  // The repository's dev-team example, retargeted to this project, applied through the same manifest reader as the CLI.
  const file = join(scratch, "flow.yml");
  await writeFile(file, (await readFile(new URL("../../examples/flows/dev-team.flow.yml", import.meta.url), "utf8"))
    .replace(/^projectId: .*$/m, `projectId: ${projectId}`));
  const manifest = await readManifest(file, "flow");
  assert.equal((await workflow.execute(owner, manifest.command(randomUUID()))).status, "applied");

  // Registration: no acceptance declared, so the Flow fills it in and pins its revision.
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "Change", content: "Make the fixed change.", acceptance: "The change works.",
    owner: roleId, kind: "implementation" });
  const proposal = await uow.read(projectId, reader => reader.getTaskProposal(taskId));
  assert.deepEqual([proposal?.consumer, proposal?.acceptanceTarget, proposal?.acceptanceMode, proposal?.flowName, proposal?.flowVersion],
    ["dev-check", "named_agent", "independent_agent", "code-change", 1]);
  const declared = randomUUID();
  await apply({ type: "task.create", taskId: declared, title: "Declared", content: "Own acceptance.", acceptance: "Used.",
    owner: roleId, kind: "implementation", consumer: "architect" });
  assert.equal((await uow.read(projectId, reader => reader.getTaskProposal(declared)))?.flowName, undefined,
    "a declared consumer outside the first check step wins");

  // The author's Run and its signed Delivery.
  const task = async () => (await uow.read(projectId, reader => reader.getTask(taskId)))!;
  await apply({ type: "line.append", sessionId: authorSession, taskId, expectedTaskVersion: (await task()).version, reason: "Author's line" });
  const entry = (await workflow.listSessionLineEntries(owner, projectId, authorSession)).find(item => item.taskId === taskId)!;
  await apply({ type: "line.remove", entryId: entry.id, expectedVersion: entry.version, reason: "Run directly" });
  await apply({ type: "task.start", taskId, expectedVersion: (await task()).version, reason: "Start" });
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId: authorSession, expectedVersion: (await task()).version, input: "Do it." });
  await runtime.beginDispatch(projectId, runId);
  const run = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: run.operationId });
  await runtime.recordTurn(projectId, runId, `turn-${runId}`, "completed", "Fixed result", { completedAtUtc: new Date().toISOString() });
  const operationId = randomUUID(), version = (await task()).version;
  const intent = { artifactRef: "fixture:change", artifactRevision: "v1", contentHash: hash("change"), technicalResult: "passed" as const,
    technicalEvidence: "#999 focused tests", reason: "Record the change" };
  await seedSealingWorkerSubmission(pool, projectId, taskId, runId, author.actorId, operationId, version, intent);
  const delivered = await workflow.execute(author, { type: "delivery.record", projectId, operationId, taskId, runId, expectedVersion: version, ...intent });
  assert.equal(delivered.status, "applied", JSON.stringify(delivered));
  const deliveryId = (await uow.read(projectId, reader => reader.listDeliveries(taskId))).at(-1)!.id;

  const items = async () => (await pool.query(`SELECT check_id,recipient,state FROM delivery_acceptance_queue
    WHERE project_id=$1 AND delivery_id=$2 ORDER BY check_id`, [projectId, deliveryId])).rows;
  assert.deepEqual(await items(), [{ check_id: "check", recipient: "dev-check", state: "waiting" }, { check_id: "review", recipient: "architect", state: "waiting" }]);

  // Routes come from team members' Sessions and send only check items; the old private route for dev-check keeps only
  // the declared-consumer items.
  const merged = mergeAcceptanceRoutes({ flow: await listFlowRecipients(pool),
    legacy: [{ projectId, recipient: "dev-check", sessionId: leaderSession, sender: "someone" }],
    senders: [{ projectId, sender: dispatcher.actorId }], leaderSenders: [] });
  assert.deepEqual(merged.overridden, [projectId]);
  assert.deepEqual(merged.routes.map(r => [r.recipient, r.sessionId, r.scope]).sort(),
    [["architect", architectureSession, "checks"], ["dev-check", checkSession, "checks"], ["dev-check", leaderSession, "declared"],
      ["dev-check-2", check2Session, "checks"]].sort());
  assert.deepEqual(await listAcceptanceQueue(pool, merged.routes.find(r => r.recipient === "architect")!).then(rows => rows.map(r => r.checkId)), ["review"]);
  const relay = new AcceptanceRelayService({ pool, workflow, messages: {} as never, principals: async () => [dispatcher],
    canWrite: () => true, leaderSession: async () => leaderSession, qualify: async () => null, capabilities: async () => [] });
  const queue = { pool, workflow, relay, routes: async () => merged.routes, canWrite: () => true, principals: async () => [dispatcher], qualify: async () => null };

  // One tick puts the Delivery in both checkers' Sessions at the same time.
  await tickAcceptanceQueue(queue);
  const messages = (await pool.query("SELECT session_id,sender_actor_id,context_task_id,content FROM session_message WHERE project_id=$1 ORDER BY session_id",
    [projectId])).rows;
  assert.deepEqual(messages.map(m => m.session_id).sort(), [architectureSession, checkSession].sort());
  assert.ok(messages.every(m => m.sender_actor_id === dispatcher.actorId && m.context_task_id === taskId && m.content.includes(deliveryId)));
  assert.deepEqual((await items()).map(i => i.state), ["sent", "sent"]);

  // Not started within escalate.notStarted (30m): one immediate Leader notice per item, once.
  assert.equal(await escalateFlowChecks(pool, new Date()), 0);
  const late = new Date(Date.now() + 31 * 60_000);
  assert.equal(await escalateFlowChecks(pool, late), 2);
  assert.equal(await escalateFlowChecks(pool, late), 0);
  const notices = (await pool.query("SELECT kind,level,source_actor_id FROM leader_result_notice WHERE project_id=$1 AND kind='check_not_started' ORDER BY source_actor_id", [projectId])).rows;
  assert.deepEqual(notices, [{ kind: "check_not_started", level: "immediate", source_actor_id: "architect" },
    { kind: "check_not_started", level: "immediate", source_actor_id: "dev-check" }]);

  const observe = (as: Principal, result: "used" | "notUsed") => apply({ type: "observation.record", taskId, deliveryId,
    observer: as.actorId, observerKind: "agent", result, evidence: `${as.actorId} checked the fixed Delivery`, reason: result, ...(result === "used" ? { conditionResults: [{ number: 1, result: "passed" as const }] } : {}) }, as);
  const close = () => ({ type: "task.close", taskId, deliveryId, expectedVersion: 0, acceptanceResult: "met",
    acceptanceEvidence: "both checks used", reason: "done" });
  const tryClose = async () => refuse({ ...close(), expectedVersion: (await task()).version });

  // Someone the Flow did not queue cannot check this Task.
  assert.equal((await refuse({ type: "observation.record", taskId, deliveryId, observer: "dev-check-2", observerKind: "agent",
    result: "used", evidence: "x", reason: "x", conditionResults: [{ number: 1, result: "passed" }] }, checker2)).code, "CONSUMER_MISMATCH");
  await observe(checker, "used");
  assert.equal((await tryClose()).code, "FLOW_CHECKS_INCOMPLETE");

  // The second checker's not-used goes straight back to the author's Session line.
  await observe(architect, "notUsed");
  const rework = (await workflow.listSessionLineEntries(owner, projectId, authorSession, true))
    .filter(item => item.taskId === taskId && item.source === "rework");
  assert.equal(rework.length, 1);
  assert.equal(rework[0]!.reworkDeliveryId, deliveryId);
  assert.equal(rework[0]!.sourceActorId, "architect");
  const refused = await tryClose();
  assert.equal(refused.code, "FLOW_CHECKS_INCOMPLETE");
  assert.match(refused.message, /review \(architect\)/);

  // A rework Delivery returns to the checker who saw the first one, whatever the written order.
  const sticky = await pool.query("SELECT flow_pick_member($1,$2,'check',ARRAY['check-2','check'],NULL,'dev-impl',1) AS actor", [projectId, taskId]);
  assert.equal(sticky.rows[0].actor, "dev-check");

  // Every step used the Delivery, but the checker's latest use left condition 1 unchecked (to check after the merge, say): no close yet.
  await observe(architect, "used");
  await apply({ type: "observation.record", taskId, deliveryId, observer: checker.actorId, observerKind: "agent", result: "used",
    evidence: "candidate checked; the rest after the merge", reason: "used", conditionResults: [{ number: 1, result: "notChecked" }] }, checker);
  const unchecked = await tryClose();
  assert.equal(unchecked.code, "TASK_CONDITIONS_UNCHECKED");
  assert.match(unchecked.message, /第 1 条还没核/);
  // Signed again with every condition passed, the Task closes.
  await observe(checker, "used");
  await apply({ ...close(), expectedVersion: (await task()).version });
  assert.equal((await task()).state, "done");

  // The Leader relayed nothing: every Session message came from the Flow sender to a check Session.
  const all = (await pool.query("SELECT session_id,sender_actor_id FROM session_message WHERE project_id=$1", [projectId])).rows;
  assert.ok(all.length >= 2);
  assert.ok(all.every(m => m.sender_actor_id === dispatcher.actorId && m.session_id !== leaderSession), JSON.stringify(all));
  assert.equal((await pool.query("SELECT 1 FROM session_message WHERE project_id=$1 AND sender_actor_id=$2", [projectId, owner.actorId])).rowCount, 0);
});
