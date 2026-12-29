// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pgLeaderResultStore } from "../../apps/coordinator/src/leader-results/store.js";
import { LeaderResultNoticePump } from "../../apps/coordinator/src/leader-results/pump.js";
import { currentLeaderRecipientAlert, leaderReadyPeriods, hasAmbiguousLegacyNotice, syncLeaderRecipientAlert } from "@evoloop/adapter-postgres/ops-alerts";
import { notifyRequirementsOfAmbiguity } from "../../apps/coordinator/src/ops-alerts/requirements.js";
import { postAttentionMessage } from "../../apps/coordinator/src/session-attention/pump.js";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { buildServer } from "../../apps/coordinator/src/server.js";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { EngineTroubles } from "../../apps/coordinator/src/runtime/engine-troubles.js";
import { MAX_DELIVERY_ATTEMPTS, OpsAlertPump, type AlertSettings, type SchedulingProbe } from "../../apps/coordinator/src/ops-alerts/pump.js";
import type { AlertOutletConfig } from "../../apps/coordinator/src/ops-alerts/outlet.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const database = process.env.TEST_DATABASE_URL;
if (!database || !/^\/evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(database).pathname)) throw new Error("A dedicated evoloop_*_test database is required");

/**
 * Task 5da8b6d9: when a provider pause opens or lifts, or the organisation stalls with work waiting, the system sends one message to a configured outlet
 * outside the workbench. The pauses here are the real ones (a Run failing on the account opens the hold; the real release command lifts it); the outlet is
 * a real HTTP receiver or a real local command; the database is real. Only the clock the pump is given is ours, to move past the stall time and the retry wait.
 */
async function harness(t: { after: (fn: () => Promise<void>) => void }, now = () => new Date().toISOString()) {
  const schema = `ops_alert_${randomUUID().replaceAll("-", "")}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  const directory = await mkdtemp(join(tmpdir(), "ops-alert-"));
  const received: Array<Record<string, any>> = [];
  const servers: Server[] = [];
  const receiver = async (status = 200): Promise<string> => {
    const server = createServer((request, response) => { const chunks: Buffer[] = []; request.on("data", c => chunks.push(c)); request.on("end", () => {
      if (status < 300) received.push({ ...JSON.parse(Buffer.concat(chunks).toString("utf8")), _auth: request.headers.authorization ?? null });
      response.statusCode = status; response.end("ignored body"); }); });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", () => done())); servers.push(server);
    return `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`;
  };
  t.after(async () => { for (const server of servers) server.close(); await pool.end(); const admin = new pg.Client({ connectionString: database }); await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } await rm(directory, { recursive: true, force: true }); });
  const deps = { uow: new PostgresUnitOfWork(pool), clock: { now }, ids: { next: randomUUID }, hasher: { hash: (v: string) => createHash("sha256").update(v).digest("hex") } };
  const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
  const projectId = randomUUID(), role = fixtureRoleId("ops-alert-owner");
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Ops alert',now())", [projectId]);
  await seedFixtureRole(pool, projectId, role);
  const reviewer = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"] as const, decisions: true };
  const scheduler = { state: "disabled", lastTickAt: null as string | null, lastError: null as string | null };
  const probe: SchedulingProbe = { status: () => ({ ...scheduler }), intervalMs: 30_000 };
  const state = { outlet: { kind: "webhook", url: "http://127.0.0.1:1/unused", headers: {}, timeoutMs: 1500 } as AlertOutletConfig, stallMinutes: 30, schedulingStallMinutes: undefined as number | undefined, offsetMs: 0, canWrite: true, gaveUp: [] as string[], errors: 0 };
  const pump = (more: Partial<ConstructorParameters<typeof OpsAlertPump>[0]> = {}) => new OpsAlertPump({ ...more, pool, scheduling: probe, projects: async () => [projectId], canWrite: () => state.canWrite, now: () => new Date(Date.now() + state.offsetMs),
    settings: async (): Promise<AlertSettings> => ({ enabled: true, pollIntervalMs: 15000, stallMinutes: state.stallMinutes, schedulingStallMinutes: state.schedulingStallMinutes, outlet: state.outlet }),
    onGiveUp: line => state.gaveUp.push(line), onError: () => { state.errors++; } });
  /** A Session (provider codex) with a Task and a Run in the given state; returns what is needed to fail it. */
  async function run(runState: "requested" | "dispatching" | "unknown" | "running" | "completed" | "failed_preflight", createdAt = new Date().toISOString()) {
    const sessionId = randomUUID(), runId = randomUUID(), taskId = randomUUID(), revisionId = randomUUID(), basisId = randomUUID(), documentId = randomUUID(), docRev = randomUUID();
    const c = await pool.connect();
    try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/ops-alert','project','danger-full-access','never','ready',1,$4,$4,$5,'worker',$6,$6)`, [projectId, sessionId, role, randomUUID(), randomUUID(), createdAt]);
    await c.query("INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,kind,status) VALUES($1,$2,'Fixed Task',1,$3,'task','draft')", [projectId, documentId, docRev]);
    await c.query("INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,reason) VALUES($1,$2,$3,'Fixed task','markdown',$4,'lead',$5,'fixture')", [projectId, documentId, docRev, "a".repeat(64), createdAt]);
    await c.query(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,content_document_id,content_revision_id) VALUES($1,$2,1,$3,'Fixed Task','Result',$4,'in_progress',$5,$6)`, [projectId, taskId, revisionId, role, documentId, docRev]);
    await c.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,basis_set_id,actor_id,reason,created_at,content_document_id,content_revision_id) VALUES($1,$2,$3,1,'Fixed Task','Result',$7,'in_progress',$4,'lead','fixture',$8,$5,$6)`, [projectId, taskId, revisionId, basisId, documentId, docRev, role, createdAt]);
    await c.query("INSERT INTO basis_set(project_id,task_id,task_revision_id,basis_set_id,sealed) VALUES($1,$2,$3,$4,false)", [projectId, taskId, revisionId, basisId]);
    await c.query("INSERT INTO basis_member(project_id,task_id,task_revision_id,basis_set_id,document_id,document_revision_id) VALUES($1,$2,$3,$4,$5,$6)", [projectId, taskId, revisionId, basisId, documentId, docRev]);
    await c.query("UPDATE basis_set SET sealed=true WHERE basis_set_id=$1", [basisId]);
    const operationId = randomUUID();
    await c.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,state,version,native_turn_id,actor_id,created_at,updated_at,result_summary)
      VALUES($1,$2,$3,$4,$5,$6,$7,'Fixed input',$8,$9,1,$10,'worker',$11,$11,$12)`, [projectId, runId, taskId, revisionId, basisId, sessionId, operationId, "b".repeat(64), runState === "failed_preflight" ? "failed" : runState,
      runState === "requested" || runState === "dispatching" || runState === "unknown" || runState === "failed_preflight" ? null : `turn-${runId}`, createdAt, runState === "completed" ? "done" : runState === "failed_preflight" ? "RECIPIENT_UNBOUND: no business identity" : null]);
    await c.query("INSERT INTO operation_journal(project_id,operation_id,actor_id,command_hash,command_type,result,created_at) VALUES($1,$2,'worker',$3,'runtime.run.reserve','{}',$4)", [projectId, operationId, "c".repeat(64), createdAt]);
    await c.query("COMMIT");
    } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
    return { sessionId, runId, taskId };
  }
  /** A Task that is ready and in nobody's line: work waiting. */
  const readyTask = async (title = "Ready work", owner = role) => { const taskId = randomUUID();
    const result = await workflow.execute(reviewer, { type: "task.create", projectId, operationId: randomUUID(), taskId, title, content: "# Work", acceptance: "Used", owner, consumer: "named-human",
      acceptanceTarget: "human" } as never);
    assert.equal(result.status, "applied", JSON.stringify(result)); return taskId; };
  /** An ordinary message Turn on a Session (not a Run): the message, and the processing record of the Turn it started at `startedAt`. */
  const messageTurn = async (startedAt: string, turnState: "completed" | "running" = "completed") => {
    let sessionId: string | undefined = (await pool.query("SELECT session_id FROM runtime_session WHERE project_id=$1 ORDER BY created_at LIMIT 1", [projectId])).rows[0]?.session_id;
    if (!sessionId) {
      sessionId = randomUUID();
      await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
        VALUES($1,$2,$3,'/tmp/ops-alert','project','danger-full-access','never','ready',1,$4,$4,$5,'worker',now(),now())`, [projectId, sessionId, role, randomUUID(), randomUUID()]);
    }
    const messageId = randomUUID(), operationId = randomUUID();
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'needs-agent','Periodic request',$5,1,$6,$6)`, [projectId, messageId, operationId, sessionId, turnState === "completed" ? "replied" : "processing", startedAt]);
    await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'agent',$6,$7,$8,1,$9,$9)`, [projectId, randomUUID(), messageId, sessionId, operationId, turnState, `turn-${messageId}`, "a".repeat(64), startedAt]);
  };
  /** A Delivery of a Task's current revision that passed its technical check, with the given observations ("used" / "notUsed" / "failed") recorded on it. */
  const delivered = async (results: Array<"used" | "notUsed" | "failed">) => {
    const item = await run("completed");
    const task = (await pool.query("SELECT current_revision_id FROM task WHERE project_id=$1 AND task_id=$2", [projectId, item.taskId])).rows[0];
    const deliveryId = randomUUID();
    await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,artifact_revision,content_hash,technical_result,technical_evidence,reason,actor_id,created_at)
      VALUES($1,$2,$3,$4,'fixture:report','r1',$5,'passed','fixture','delivery','author',now())`, [projectId, deliveryId, item.taskId, task.current_revision_id, "a".repeat(64)]);
    for (const result of results) await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
      VALUES($1,$2,$3,$4,'named-human','human',$5,'checked','recorded','named-human',now())`, [projectId, randomUUID(), item.taskId, deliveryId, result]);
    return item;
  };
  const holds = async () => (await pool.query("SELECT hold_id,version,state FROM runtime_provider_hold WHERE project_id=$1 ORDER BY opened_at", [projectId])).rows;
  const alerts = async () => (await pool.query("SELECT alert_key,kind,state,open_attempts,open_delivered_at,resolved_attempts,resolved_delivered_at,last_error FROM ops_alert WHERE project_id=$1 ORDER BY opened_at", [projectId])).rows;
  return { scheduler, pool, projectId, role, workflow, runtime, reviewer, state, pump, run, readyTask, messageTurn, delivered, holds, alerts, receiver, received, directory };
}

test("a provider pause and its release each send one message with the reason, the start, the affected Sessions and the work waiting; restarts and repeats send nothing more", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: { authorization: "Bearer outlet-secret" }, timeoutMs: 2000 };
  const failing = await h.run("running"); await h.run("requested");
  await h.readyTask("Waiting for a Session");
  const pump = h.pump();
  await pump.tick();
  assert.equal(h.received.length, 0, "nothing is sent while nothing is wrong");
  // The real opening: a Run fails on the provider's account.
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  const [hold] = await h.holds(); assert.equal(hold?.state, "held");
  await pump.tick();
  assert.equal(h.received.length, 1);
  const opened = h.received[0]!;
  assert.deepEqual([opened.schema, opened.kind, opened.event, opened.key], ["evoloop.alert.v1", "provider_hold", "opened", `hold:${hold!.hold_id}`]);
  assert.equal(opened._auth, "Bearer outlet-secret", "the configured header reaches the receiver");
  assert.match(opened.text, /Codex（自己那个账号）已暂停（额度用完）/); assert.match(opened.text, /从 \d{4}-\d\d-\d\dT[\d:.]+Z 起/);
  assert.match(opened.text, /2 个 Session 受影响/); assert.match(opened.text, /压着 \d+ 件活（就绪未派 1，在队伍里排队 0，等验收 0）/);
  assert.equal(opened.facts.provider, "codex"); assert.equal(opened.facts.pending.ready, 1);
  assert.equal(JSON.stringify({ ...opened, _auth: undefined }).includes("outlet-secret"), false, "the credential is not in the message");
  // Repeats and a restart (a new pump on the same database) send nothing more for the same pause.
  await pump.tick(); await pump.tick(); await h.pump().tick();
  assert.equal(h.received.length, 1, "the same pause is not sent again");
  // The real release.
  const release = await h.workflow.execute(h.reviewer, { type: "runtime.providerHold.release", projectId: h.projectId, operationId: randomUUID(), provider: "codex", holdId: hold!.hold_id,
    expectedVersion: hold!.version, evidenceRef: "ops://balance-restored", reason: "Balance restored" } as never);
  assert.equal(release.status, "applied");
  await pump.tick();
  // EVOLOOP_ALERT_TRANSCRIPT=1 prints the messages the receiver got, as the candidate acceptance reads them back.
  if (process.env.EVOLOOP_ALERT_TRANSCRIPT === "1") for (const m of h.received) console.log(`ALERT ${m.event} ${m.kind}: ${m.text}`);
  assert.equal(h.received.length, 2);
  assert.deepEqual([h.received[1]!.kind, h.received[1]!.event, h.received[1]!.key], ["provider_hold", "resolved", `hold:${hold!.hold_id}`]);
  assert.match(h.received[1]!.text, /已放行，共暂停 \d+ 分钟/); assert.match(h.received[1]!.text, /放行人 lead/); assert.match(h.received[1]!.text, /Balance restored/);
  await pump.tick(); await h.pump().tick();
  assert.equal(h.received.length, 2, "the release is sent once");
  assert.deepEqual((await h.alerts()).map(a => [a.state, a.open_attempts, a.resolved_attempts]), [["resolved", 1, 1]]);
});

test("an unreachable outlet changes nothing about the pause or its release; the message waits with a growing delay and goes out in order when the outlet is back", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: "http://127.0.0.1:1/closed", headers: {}, timeoutMs: 1000 };
  const failing = await h.run("running");
  const pump = h.pump();
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  await pump.tick();
  let [alert] = await h.alerts();
  assert.deepEqual([alert!.state, alert!.open_attempts, alert!.open_delivered_at], ["open", 1, null]);
  assert.match(alert!.last_error, /request failed|timed out/);
  assert.doesNotMatch(String(alert!.last_error), /127\.0\.0\.1/, "the address is not copied into the record");
  await pump.tick(); [alert] = await h.alerts();
  assert.equal(alert!.open_attempts, 1, "no second attempt within the wait");
  // The pause is untouched and can be released while the outlet is down.
  const [hold] = await h.holds(); assert.equal(hold?.state, "held");
  assert.equal((await h.workflow.execute(h.reviewer, { type: "runtime.providerHold.release", projectId: h.projectId, operationId: randomUUID(), provider: "codex", holdId: hold!.hold_id,
    expectedVersion: hold!.version, evidenceRef: "ops://restored", reason: "Restored while the outlet was down" } as never)).status, "applied");
  assert.equal((await h.holds())[0]!.state, "released");
  // The outlet comes back: the opening goes first, then the release.
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  h.state.offsetMs = 3600_000; // an hour on: well past the retry wait
  await pump.tick();
  assert.deepEqual(h.received.map(m => m.event), ["opened", "resolved"], "in order, both delivered");
  assert.equal(h.state.errors, 0);
  [alert] = await h.alerts(); assert.ok(alert!.open_delivered_at && alert!.resolved_delivered_at);
});

test("a server error or a command that fails is a recorded failure, not an exception; a command receives the alert as JSON on its standard input", async t => {
  const h = await harness(t);
  const failing = await h.run("running");
  h.state.outlet = { kind: "webhook", url: await h.receiver(500), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=authentication_failed", { completedAtUtc: new Date().toISOString(), failureCategory: "authentication_failed" });
  await pump.tick();
  assert.equal((await h.alerts())[0]!.last_error, "HTTP 500");
  const out = join(h.directory, "stdin.json"), script = join(h.directory, "outlet.sh");
  await writeFile(script, `#!/bin/sh\ncat > "${out}"\n`); await chmod(script, 0o755);
  h.state.outlet = { kind: "command", argv: [script], timeoutMs: 5000 }; h.state.offsetMs = 3600_000;
  await pump.tick();
  const message = JSON.parse(await readFile(out, "utf8"));
  assert.deepEqual([message.kind, message.event, message.facts.category], ["provider_hold", "opened", "authentication_failed"]);
  await h.pump().tick(); assert.equal((await h.alerts()).length, 1, "it said the login already");
  assert.match(message.text, /认证失败/);
  assert.ok((await h.alerts())[0]!.open_delivered_at);
  // A command that exits non-zero, and one that is not there, are failures too.
  const failer = join(h.directory, "fail.sh"); await writeFile(failer, "#!/bin/sh\nexit 3\n"); await chmod(failer, 0o755);
  const hold = (await h.holds())[0]!;
  await h.workflow.execute(h.reviewer, { type: "runtime.providerHold.release", projectId: h.projectId, operationId: randomUUID(), provider: "codex", holdId: hold.hold_id, expectedVersion: hold.version, evidenceRef: "ops://x", reason: "ok" } as never);
  h.state.outlet = { kind: "command", argv: [failer], timeoutMs: 5000 }; h.state.offsetMs = 2 * 3600_000;
  await pump.tick(); assert.match((await h.alerts())[0]!.last_error, /command failed/);
  h.state.outlet = { kind: "command", argv: ["/nonexistent/outlet"], timeoutMs: 5000 }; h.state.offsetMs = 3 * 3600_000;
  await pump.tick(); assert.match((await h.alerts())[0]!.last_error, /command failed/);
  assert.equal(h.state.errors, 0, "none of it throws");
});

test("a stall is announced once after the configured time when work waits and nothing runs, and resolved when a Run starts; quiet time without work does not alert", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  // No work and a long quiet time: no alert.
  h.state.offsetMs = 60 * 60_000; await pump.tick();
  assert.equal(h.received.length, 0, "a quiet project with nothing waiting is not a stall");
  // Work waits. Before the time: nothing. After it: one message.
  await h.readyTask("Waiting one");
  h.state.offsetMs = 10 * 60_000; await pump.tick(); assert.equal(h.received.length, 0, "not yet 30 minutes");
  h.state.offsetMs = 31 * 60_000; await pump.tick();
  assert.equal(h.received.length, 1);
  const stall = h.received[0]!;
  assert.deepEqual([stall.kind, stall.event], ["stall", "opened"]);
  assert.match(stall.text, /已超过 30 分钟没有新的 Run/); assert.match(stall.text, /压着 1 件活（就绪未派 1/);
  await pump.tick(); await h.pump().tick(); assert.equal(h.received.length, 1, "the same stall is not repeated");
  // A new Run starts (created at the pump's own time): the stall is over and one recovery goes out.
  const at = new Date(Date.now() + 40 * 60_000).toISOString();
  h.state.offsetMs = 40 * 60_000; await h.run("running", at); await pump.tick();
  assert.equal(h.received.length, 2);
  assert.deepEqual([h.received[1]!.kind, h.received[1]!.event], ["stall", "resolved"]);
  assert.match(h.received[1]!.text, /停摆已解除，共持续/);
  await pump.tick(); assert.equal(h.received.length, 2);
});

test("a reopened Task whose old confirmation is still kept is work that waits for somebody", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const { sessionId } = await h.run("completed");
  const taskId = await h.readyTask("Reopened"), { rows: [{ current_revision_id: revisionId, owner }] } = await h.pool.query("SELECT current_revision_id,owner FROM task WHERE task_id=$1", [taskId]);
  await h.pool.query(`INSERT INTO task_session_assignment(project_id,task_id,version,task_revision_id,target_kind,target_id,recipient_actor_id,state,ack_method,ack_actor_id,ack_observer_actor_id,ack_evidence,ack_at,actor_id,reason,updated_at)
    VALUES($1,$2,1,$3,'owned',$4,'worker','accepted','direct','worker','worker','Read it',now(),'reviewer','Dispatch',now())`, [h.projectId, taskId, revisionId, sessionId]);
  const pump = h.pump(); h.state.offsetMs = 31 * 60_000; await pump.tick(); assert.equal(h.received.length, 0, "somebody has it");
  const revised = await h.workflow.execute(h.reviewer, { type: "task.update", projectId: h.projectId, operationId: randomUUID(), taskId, expectedVersion: 1, title: "Reopened", content: "# Reopened", owner, consumer: "named-human", reason: "Another revision" });
  assert.equal(revised.status, "applied", JSON.stringify(revised)); await pump.tick(); assert.match(h.received[0]?.text ?? "", /压着 1 件活（就绪未派 1/);
});

test("while a provider is paused the stall is not announced a second time, and the clock restarts at the release; a lease that is not ours sends nothing", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const failing = await h.run("running"); await h.readyTask();
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  const pump = h.pump();
  h.state.offsetMs = 2 * 3600_000; await pump.tick();
  assert.deepEqual(h.received.map(m => m.kind), ["provider_hold"], "the pause explains the stillness; no stall message on top");
  h.state.canWrite = false; await pump.tick();
  const hold = (await h.holds())[0]!;
  h.state.canWrite = true;
  await h.workflow.execute(h.reviewer, { type: "runtime.providerHold.release", projectId: h.projectId, operationId: randomUUID(), provider: "codex", holdId: hold.hold_id, expectedVersion: hold.version, evidenceRef: "ops://x", reason: "ok" } as never);
  h.state.offsetMs = 10 * 60_000; await pump.tick(); // ten minutes after the release (the real release time is "now" here)
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["provider_hold:opened", "provider_hold:resolved"], "work resumes after a release: the stall clock starts there, so no stall yet");
  h.state.offsetMs = 40 * 60_000; await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`).slice(2), ["stall:opened"], "still nothing runs 31 minutes after the release, with work waiting");
});

test("defect rework (abcf2a12): ordinary message Turns neither end an announced stall nor send a second alert; only a Run created after the stall began does, with one recovery", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  await h.readyTask("Waiting");
  const pump = h.pump();
  h.state.offsetMs = 31 * 60_000; await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"]);
  // During the stall a periodic request is answered, again and again, and one is running right now: none of it is a Run.
  for (const minute of [33, 40, 47]) { await h.messageTurn(new Date(Date.now() + minute * 60_000).toISOString()); h.state.offsetMs = minute * 60_000 + 1000; await pump.tick(); }
  await h.messageTurn(new Date(Date.now() + 50 * 60_000).toISOString(), "running"); h.state.offsetMs = 51 * 60_000; await pump.tick();
  await h.pump().tick(); // a restart, too
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"], "no recovery and no second alert while only message Turns happen");
  assert.deepEqual((await h.alerts()).map(a => a.state), ["open"]);
  // A Run is created after the stall began: that ends it, with one recovery, and nothing else is sent.
  await h.run("running", new Date(Date.now() + 55 * 60_000).toISOString()); h.state.offsetMs = 56 * 60_000; await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened", "stall:resolved"]);
});

test("defect rework (abcf2a12): a periodic message shorter than the stall time does not silence the alert", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  await h.readyTask("Waiting");
  const pump = h.pump();
  // Requests every 10 minutes (shorter than the 30), the last one 5 minutes before the check at 41 minutes. Counting them as activity would keep the clock at 5 minutes for ever.
  for (const minute of [10, 20, 30, 36]) await h.messageTurn(new Date(Date.now() + minute * 60_000).toISOString());
  h.state.offsetMs = 41 * 60_000; await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"], "the stall is announced although messages keep coming");
  assert.match(h.received[0]!.text, /项目里还没有 Run/);
});

test("defect rework (abcf2a12): work waiting for acceptance counts deliveries nobody has observed; one sent back (notUsed or failed) or accepted (used) does not", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  await h.delivered([]);                       // waiting: no observation yet
  await h.delivered(["notUsed"]);              // sent back to its author
  await h.delivered(["failed"]);               // sent back as well
  await h.delivered(["used"]);                 // accepted
  await h.delivered(["notUsed", "used"]);      // first sent back, then used after the rework: accepted
  const pump = h.pump();
  h.state.offsetMs = 31 * 60_000; await pump.tick();
  assert.equal(h.received.length, 1);
  assert.deepEqual(h.received[0]!.facts.pending, { ready: 0, queued: 0, awaitingAcceptance: 1 }, "only the delivery nobody observed waits");
  assert.match(h.received[0]!.text, /压着 1 件活（就绪未派 0，在队伍里排队 0，等验收 1）/);
  // With only returned and accepted deliveries, nothing waits: no stall at all.
  const h2 = await harness(t);
  h2.state.outlet = { kind: "webhook", url: await h2.receiver(), headers: {}, timeoutMs: 2000 };
  await h2.delivered(["notUsed"]); await h2.delivered(["used"]);
  h2.state.offsetMs = 3 * 3600_000; await h2.pump().tick();
  assert.equal(h2.received.length, 0, "returned or accepted deliveries are not work waiting for the organisation to run");
});

test("defect rework (5cce25e2): a Run that failed its start-up checks (RECIPIENT_UNBOUND and the like) neither ends a stall nor sends a second alert, however often it repeats; only a Run that really started ends it, with exactly one recovery", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  await h.readyTask("Waiting");
  const pump = h.pump();
  h.state.offsetMs = 31 * 60_000; await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"]);
  // One preflight failure, then more of them over more than two stall periods (31 -> 100 minutes), a pump restart in between: the same stall stays, nothing is sent.
  for (const minute of [40, 55, 70, 85, 100]) {
    await h.run("failed_preflight", new Date(Date.now() + minute * 60_000).toISOString());
    h.state.offsetMs = minute * 60_000 + 1000; await pump.tick();
    if (minute === 70) await h.pump().tick();
  }
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"], "no recovery and no second opened while only preflight-failed Runs appear");
  assert.deepEqual((await h.alerts()).map(a => a.state), ["open"], "the one stall stays open");
  // A Run that really starts (it has its native Turn and is running): it ends the stall, with one recovery, and nothing more after it.
  await h.run("running", new Date(Date.now() + 105 * 60_000).toISOString()); h.state.offsetMs = 106 * 60_000; await pump.tick(); await pump.tick(); await h.pump().tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened", "stall:resolved"]);
});

test("defect rework (5cce25e2): repeated preflight failures shorter than the stall time do not silence the alert before it is announced", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  await h.readyTask("Waiting");
  const pump = h.pump();
  for (const minute of [10, 20, 30, 36]) await h.run("failed_preflight", new Date(Date.now() + minute * 60_000).toISOString());
  h.state.offsetMs = 41 * 60_000; await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"], "Runs that never started are not activity");
  assert.match(h.received[0]!.text, /项目里还没有 Run/, "the message does not call a failed start-up the last Run");
});

test("defect rework 4 (7376b8e9): a Run stuck in requested, dispatching or unknown, or one that failed its start-up checks, neither ends nor postpones a stall, however often it repeats; the same Run, or a new one, that really starts ends it with exactly one recovery", async t => {
  for (const kind of ["requested", "dispatching", "unknown", "failed_preflight"] as const) {
    const h = await harness(t);
    h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
    await h.readyTask("Waiting");
    const pump = h.pump();
    // The dispatch is stuck from the first minute: a Run of this kind exists, and 31 minutes later the stall must still be announced on time (it does not postpone it).
    const first = await h.run(kind, new Date(Date.now() + 1 * 60_000).toISOString());
    h.state.offsetMs = 32 * 60_000; await pump.tick();
    assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"], `${kind}: announced on time although a Run of this kind exists`);
    // More of the same, over more than two stall periods (32 -> 100 minutes), with a restart in between: still the one stall, nothing sent.
    for (const minute of [40, 55, 70, 85, 100]) {
      await h.run(kind, new Date(Date.now() + minute * 60_000).toISOString());
      h.state.offsetMs = minute * 60_000 + 1000; await pump.tick();
      if (minute === 70) await h.pump().tick();
    }
    assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"], `${kind}: no recovery and no second opened`);
    assert.deepEqual((await h.alerts()).map(a => a.state), ["open"], `${kind}: the one stall stays open`);
    // Now it really starts. For the kinds that are a stuck Run, that same Run starts (it gets its native Turn and runs); for the failed one a new Run starts.
    if (kind === "failed_preflight") await h.run("running", new Date(Date.now() + 105 * 60_000).toISOString());
    else await h.pool.query("UPDATE runtime_run SET state='running', native_turn_id=$2, version=version+1 WHERE project_id=$1 AND run_id=$3", [h.projectId, `turn-${first.runId}`, first.runId]);
    // (the stuck Run was created at minute 1, before the stall began at minute 32: starting it now is not "a new Run after the stall" for the created_at rule, so a new Run follows for those kinds)
    if (kind !== "failed_preflight") await h.run("running", new Date(Date.now() + 105 * 60_000).toISOString());
    h.state.offsetMs = 106 * 60_000; await pump.tick(); await pump.tick(); await h.pump().tick();
    assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened", "stall:resolved"], `${kind}: exactly one recovery once a Run really runs`);
  }
});

test("Task 70da6d67: one provider paused, another provider's Session has ready work and nothing starts: the stall is announced with the paused Sessions named; work only the paused Sessions could do is not", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const failing = await h.run("running");
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  const pump = h.pump();
  // Only the paused provider's Role has work waiting: the pause explains it, no stall.
  await h.readyTask("Codex work");
  h.state.offsetMs = 2 * 3600_000; await pump.tick();
  assert.deepEqual(h.received.map(m => m.kind), ["provider_hold"], "work that only a paused Session can do is explained by the pause");
  // A Role whose only Session is on another provider has ready work, and still nothing starts.
  const other = fixtureRoleId("ops-alert-claude-role");
  await seedFixtureRole(h.pool, h.projectId, other);
  await h.pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
    VALUES($1,$2,$3,'/tmp/ops-alert','project','danger-full-access','never','ready',1,'n1','n1',$4,'worker',now(),now(),'claude')`, [h.projectId, randomUUID(), other, randomUUID()]);
  await h.readyTask("Claude work", other);
  await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["provider_hold:opened", "stall:opened"]);
  const stall = h.received[1]!;
  assert.match(stall.text, /另有 1 个 Session 因 Codex 暂停/);
  assert.match(stall.text, /压着 1 件活（就绪未派 1/, "only the other provider's work is counted");
  await pump.tick(); assert.equal(h.received.length, 2, "the same stall is not repeated");
});

test("one account of an engine is paused: only its Sessions are named, and work for another account of the same engine that does not start is a stall", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const failing = await h.run("running");
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  const other = fixtureRoleId("ops-alert-other-account");
  await seedFixtureRole(h.pool, h.projectId, other);
  await h.pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,model,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
    VALUES($1,$2,$3,'/tmp/ops-alert','project','danger-full-access','never','kimi-code/k','ready',1,'n1','n1',$4,'worker',now(),now(),'codex')`, [h.projectId, randomUUID(), other, randomUUID()]);
  await h.readyTask("Work of the spent account"); await h.readyTask("Work of the other", other);
  h.state.offsetMs = 2 * 3600_000; await h.pump().tick();
  assert.deepEqual(h.received.map(m => m.kind).sort(), ["provider_hold", "stall"]);
  const [hold, stall] = ["provider_hold", "stall"].map(kind => h.received.find(m => m.kind === kind)!);
  assert.match(hold!.text, /Codex（自己那个账号）已暂停（额度用完）/); assert.match(hold!.text, /1 个 Session 受影响/);
  assert.match(stall!.text, /另有 1 个 Session 因 Codex 暂停/); assert.match(stall!.text, /压着 1 件活（就绪未派 1/);
});

test("while a provider is paused, a delivery only its paused consumer can accept is explained by the pause; the consumer was agreed on before the Task started", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const failing = await h.run("running");
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  const execute = async (command: Record<string, unknown>) => { const result = await h.workflow.execute(h.reviewer, { projectId: h.projectId, operationId: randomUUID(), ...command } as never); assert.equal(result.status, "applied", JSON.stringify(result)); };
  // One consumer's only Session is on the paused provider, the other's is not.
  for (const [consumer, provider] of [["paused-checker", "codex"], ["ready-checker", "claude"]] as const) {
    await h.pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
      VALUES($1,$2,$3,'/tmp/ops-alert','project','danger-full-access','never','ready',1,$4,$4,$5,$6,now(),now(),$7)`, [h.projectId, randomUUID(), h.role, randomUUID(), randomUUID(), consumer, provider]);
    const taskId = randomUUID();
    const task = { taskId, title: `For ${consumer}`, content: "# Work", acceptance: "Used", owner: h.role };
    await execute({ type: "task.create", ...task, consumer: "earlier-checker" });
    await execute({ type: "task.update", ...task, consumer, expectedVersion: 1, reason: "Another consumer" });
    await execute({ type: "task.start", taskId, expectedVersion: 2, reason: "Start" });
    await execute({ type: "delivery.record", taskId, expectedVersion: 3, artifactRef: "fixture:report", artifactRevision: "r1", contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "Checked", reason: "Delivered" });
  }
  h.state.offsetMs = 2 * 3600_000; await h.pump().tick();
  const stall = h.received.find(message => message.kind === "stall");
  assert.deepEqual(stall?.facts.pending, { ready: 0, queued: 0, awaitingAcceptance: 1 });
});

test("a pause that opened for a spent quota and turns out to need a login is told once more, once, and ends with the one release message", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const failing = await h.run("running"), pump = h.pump();
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  await pump.tick();
  const [hold] = await h.holds(), now = (category: string) => h.pool.query("UPDATE runtime_provider_hold SET category=$2 WHERE hold_id=$1", [hold!.hold_id, category]);
  assert.equal(h.received.length, 1);
  await now("authentication_failed"); await pump.tick();
  assert.equal(h.received.length, 2);
  const told = h.received[1]!;
  assert.deepEqual([told.kind, told.event, told.key, told.facts.category], ["provider_hold", "opened", `hold:${hold!.hold_id}:login`, "authentication_failed"]);
  assert.match(told.text, /Codex（自己那个账号）还停着.*打开时是额度用完.*登录也失效了.*先重新登录/); assert.match(told.text, /1 个 Session 受影响/);
  await pump.tick(); await now("quota_exhausted"); await pump.tick(); await now("authentication_failed"); await pump.tick(); await h.pump().tick();
  assert.equal(h.received.length, 2, "back and forth, or after a restart, it is not said again");
  const release = await h.workflow.execute(h.reviewer, { type: "runtime.providerHold.release", projectId: h.projectId, operationId: randomUUID(), provider: "codex", holdId: hold!.hold_id,
    expectedVersion: hold!.version, evidenceRef: "ops://logged-in", reason: "Logged in" } as never);
  assert.equal(release.status, "applied"); await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.slice(2).map(m => `${m.event} ${m.key}`), [`resolved hold:${hold!.hold_id}`], "one end for both");
  assert.equal(h.state.errors, 0);
});

/** A pause for a spent quota, seen by the pump; `now`: what a later try finds it to be. */
const quotaPause = async (h: Awaited<ReturnType<typeof harness>>, outlet: string) => {
  h.state.outlet = { kind: "webhook", url: outlet, headers: {}, timeoutMs: 1000 };
  const failing = await h.run("running"), pump = h.pump();
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  await pump.tick();
  const [hold] = await h.holds(), key = `hold:${hold!.hold_id}`;
  return { pump, key, now: (category: string) => h.pool.query("UPDATE runtime_provider_hold SET category=$2 WHERE hold_id=$1", [hold!.hold_id, category]),
    out: (url: string) => { h.state.outlet = { kind: "webhook", url, headers: {}, timeoutMs: 1000 }; }, told: () => h.received.map(m => `${m.event} ${m.key}`),
    release: async () => assert.equal((await h.workflow.execute(h.reviewer, { type: "runtime.providerHold.release", projectId: h.projectId, operationId: randomUUID(), provider: "codex", holdId: hold!.hold_id,
      expectedVersion: hold!.version, evidenceRef: "ops://logged-in", reason: "Logged in" } as never)).status, "applied") };
};
const CLOSED = "http://127.0.0.1:1/closed";

test("a late login that did not get through is taken back once it is no longer so: nobody is told to log in after the login, or after the release", async t => {
  const h = await harness(t), open = await h.receiver(), p = await quotaPause(h, open), waiting = async () => (await h.alerts()).filter(a => a.alert_key === `${p.key}:login`).map(a => a.open_attempts);
  assert.deepEqual(p.told(), [`opened ${p.key}`]);
  p.out(CLOSED); await p.now("authentication_failed"); await p.pump.tick(); assert.deepEqual(await waiting(), [1], "it is tried");
  await p.now("quota_exhausted"); await p.pump.tick(); assert.deepEqual(await waiting(), [], "somebody logged in, and only the quota is left");
  await p.now("authentication_failed"); await p.pump.tick(); assert.deepEqual(await waiting(), [1], "it was never told, so it may be told now");
  await p.release(); p.out(open); h.state.offsetMs = 3600_000; await p.pump.tick(); await p.pump.tick();
  assert.deepEqual(p.told(), [`opened ${p.key}`, `resolved ${p.key}`]); assert.equal((await h.alerts()).length, 1); assert.equal(h.state.errors, 0);
});

test("a late login never overtakes the message that the pause opened with, and is still told where that one was given up on", async t => {
  const h = await harness(t), open = await h.receiver(), p = await quotaPause(h, CLOSED);
  await p.now("authentication_failed"); await p.pump.tick(); assert.deepEqual((await h.alerts()).map(a => a.alert_key), [p.key]);
  p.out(open); await p.pump.tick(); assert.deepEqual(p.told(), [], "the first one waits for its next try, and so does what comes after it");
  h.state.offsetMs = 3600_000; await p.pump.tick(); await p.pump.tick(); await p.pump.tick();
  assert.deepEqual(p.told(), [`opened ${p.key}`, `opened ${p.key}:login`]);

  const g = await harness(t), q = await quotaPause(g, CLOSED);
  await g.pool.query("UPDATE ops_alert SET open_attempts=$2 WHERE project_id=$1", [g.projectId, MAX_DELIVERY_ATTEMPTS]);
  await q.now("authentication_failed"); q.out(await g.receiver()); await q.pump.tick(); await q.pump.tick();
  assert.deepEqual(q.told(), [`opened ${q.key}:login`]);
});

test("Task 70da6d67: a scheduling stall (state=error, or a stale last tick) is announced once with the project, state, the start of lastError and lastTickAt; a healthy scheduler with nothing due is not a stall; recovery is announced once", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  // Healthy, ticking, nothing due: an hour passes and the scheduler keeps ticking: no alert.
  for (const minute of [0, 20, 40, 60]) { h.state.offsetMs = minute * 60_000; h.scheduler.state = "idle"; h.scheduler.lastTickAt = at(minute); await pump.tick(); }
  assert.equal(h.received.length, 0, "no schedule due is not a stall");
  // The first round failed (as in f508a86e): error with a reason.
  h.scheduler.state = "error"; h.scheduler.lastError = "relation \"schedule\" does not exist " + "x".repeat(400); h.scheduler.lastTickAt = at(60);
  await pump.tick();
  assert.equal(h.received.length, 1);
  const opened = h.received[0]!;
  assert.deepEqual([opened.kind, opened.event, opened.projectId], ["scheduling_stall", "opened", h.projectId]);
  assert.match(opened.text, /排程停摆/); assert.match(opened.text, new RegExp(h.projectId)); assert.match(opened.text, /error/); assert.match(opened.text, /relation "schedule" does not exist/); assert.ok(opened.text.includes(h.scheduler.lastTickAt!));
  assert.ok(opened.text.length < 600, "the error is cut");
  await pump.tick(); await h.pump().tick(); assert.equal(h.received.length, 1, "a lasting stall is not repeated");
  // Healthy again: one recovery.
  h.scheduler.state = "idle"; h.scheduler.lastError = null; h.scheduler.lastTickAt = at(61); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["scheduling_stall:opened", "scheduling_stall:resolved"]);
  assert.match(h.received[1]!.text, /排程已恢复/);
  await pump.tick(); assert.equal(h.received.length, 2);
  // The ticks stop advancing while the state still reads idle: after the threshold (5 minutes by default) an alert opens, and not before.
  h.state.offsetMs = 64 * 60_000; await pump.tick(); assert.equal(h.received.length, 2, "3 minutes of silence is within the threshold");
  h.state.offsetMs = 67 * 60_000; await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`).slice(2), ["scheduling_stall:opened"]);
  // A configured threshold replaces the default; a disabled scheduler is not watched.
  h.scheduler.state = "disabled"; await pump.tick();
  assert.equal(h.received.length, 4, "disabled counts as healthy: the open alert resolves");
  h.state.schedulingStallMinutes = 60; h.scheduler.state = "idle"; await pump.tick();
  assert.equal(h.received.length, 4, "60 minutes configured: 6 minutes of silence is fine");
});

test("Task 70da6d67: an outlet that fails costs a recorded error for the scheduling alert and nothing else; the scheduler's own status is only read", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: "http://127.0.0.1:1/unused", headers: {}, timeoutMs: 800 };
  h.scheduler.state = "error"; h.scheduler.lastError = "boom"; h.scheduler.lastTickAt = new Date().toISOString();
  const before = JSON.stringify(h.scheduler);
  await h.pump().tick();
  const [alert] = await h.alerts();
  assert.equal(alert!.kind, "scheduling_stall"); assert.equal(alert!.open_delivered_at, null); assert.ok(alert!.last_error, "the failure is recorded");
  assert.equal(h.state.errors, 0, "a failed send is not an exception of the pump");
  assert.equal(JSON.stringify(h.scheduler), before, "the scheduler's status is untouched");
});

test("Task 70da6d67 rework: a failing tick that runs longer than the poll interval (running and error alternating) is one stall with one alert and one recovery; recovery needs a successful tick", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  h.scheduler.state = "idle"; h.scheduler.lastTickAt = at(0); await pump.tick();
  // Each tick fails after a while: the status shows error, then `running` with the error cleared (the next tick began), then error again.
  for (let i = 1; i <= 4; i++) {
    h.state.offsetMs = i * 20_000;
    h.scheduler.state = "error"; h.scheduler.lastError = "Query read timeout"; h.scheduler.lastTickAt = at(i / 3); await pump.tick();
    h.scheduler.state = "running"; h.scheduler.lastError = null; await pump.tick();
  }
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["scheduling_stall:opened"], "one stall, one alert, no false recovery while ticks keep failing");
  // A tick succeeds: the recovery goes out once.
  h.scheduler.state = "idle"; h.scheduler.lastError = null; h.scheduler.lastTickAt = at(2); h.state.offsetMs = 2 * 60_000; await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["scheduling_stall:opened", "scheduling_stall:resolved"]);
  // A restarted alert pump that first sees `running` with an alert open does not take it for a recovery.
  h.scheduler.state = "error"; h.scheduler.lastError = "boom"; h.scheduler.lastTickAt = at(2.1); await pump.tick();
  assert.equal(h.received.length, 3);
  const restarted = h.pump(); h.scheduler.state = "running"; h.scheduler.lastError = null; await restarted.tick();
  assert.equal(h.received.length, 3, "running with nothing known is not healthy");
  h.scheduler.state = "idle"; h.scheduler.lastTickAt = at(2.2); await restarted.tick();
  assert.equal(h.received.length, 4);
});

test("Task 70da6d67 rework: a provider pause that opens while a stall alert is open does not end it; the stall ends when a Run starts or nothing waits at all", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  await h.run("completed");
  const other = fixtureRoleId("ops-alert-claude-role-2");
  await seedFixtureRole(h.pool, h.projectId, other);
  await h.pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
    VALUES($1,$2,$3,'/tmp/ops-alert','project','danger-full-access','never','ready',1,'n2','n2',$4,'worker',now(),now(),'claude')`, [h.projectId, randomUUID(), other, randomUUID()]);
  await h.readyTask("Codex work");
  const pump = h.pump();
  h.state.offsetMs = 2 * 3600_000; await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened"], "no pause yet: the work waiting is a stall");
  // The provider is paused now: the only waiting work is the paused Sessions' own. The open stall stays open.
  const failing = await h.run("running");
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", "Native failure; category=quota_exhausted", { completedAtUtc: new Date().toISOString(), failureCategory: "quota_exhausted" });
  await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["stall:opened", "provider_hold:opened"], "no false 'stall resolved' when a pause opens");
});

test("an open Leader alert and its receipts survive a restart; a single-seat gap starts a fresh five-minute interval", async t => {
  const before = Date.now();
  let now = before;
  const h = await harness(t, () => new Date(now).toISOString());
  const leadRole = randomUUID(), first = "a0000000-0000-4000-8000-000000000001", second = "a0000000-0000-4000-8000-000000000006";
  const reqSession = randomUUID(), sender = { ...h.reviewer, actorId: "notifier" };
  const conf = { enabled: true, targets: [{ projectId: h.projectId, sessionId: first, receiverRoleId: leadRole,
    receiverActorId: h.reviewer.actorId, senderActorId: sender.actorId }] };
  await seedFixtureRole(h.pool, h.projectId, leadRole, { templateKey: "lead", roleClass: "system" });
  async function ready(id: string, role: string) {
    await h.pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
      state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp','project','danger-full-access','never','ready',1,$4,$4,$5,'fixture',$6,$6)`,
    [h.projectId, id, role, randomUUID(), randomUUID(),new Date(now)]);
    await h.pool.query(`INSERT INTO runtime_record_event(project_id,event_id,session_id,kind,detail,actor_id,created_at)
      VALUES ($1,$2,$3,'session.bound','fixture binding','fixture',$4)`, [h.projectId,randomUUID(),id,new Date(now)]);
  }
  await ready(first, leadRole);
  await ready(reqSession, h.role);
  const clock = { now: () => new Date().toISOString() }, uow = new PostgresUnitOfWork(h.pool);
  const messages = new SessionMessageService({ uow, clock, ids: { next: randomUUID }, grantFor: async () => null });
  const pump = () => new LeaderResultNoticePump({
    store: pgLeaderResultStore(h.pool), workflow: h.workflow, messages,
    configuration: async () => conf, principals: async () => [h.reviewer, sender], canExecuteSession: async () => true,
    hasMessageGrant: async () => true, canWrite: () => true, canStartNative: () => true, pollIntervalMs: 2000,
    onError: error => { throw error; }, readTaskFacts: (projectId, taskId) => uow.read(projectId, async reader => {
      const task = await reader.getTask(taskId);
      return task && { state: task.state, currentRevisionId: task.currentRevisionId, assigned: false };
    }),
    ambiguity: {
      current: async projectId => (await currentLeaderRecipientAlert(h.pool,projectId))?.alert ?? null,
      readyPeriods: (p, roleId, since) => leaderReadyPeriods(h.pool,p,roleId,since), now: () => now, legacyWaiting: (p, immediate) => hasAmbiguousLegacyNotice(h.pool,p,immediate),
      sync: (p,alert) => syncLeaderRecipientAlert(h.pool,p,alert) },
  });
  const workflow = h.workflow;
  const app = await buildServer({ service: workflow, credentials: [{ ...h.reviewer, token: "r".repeat(40) }],
    leaderRecipientAlert: async projectId => (await currentLeaderRecipientAlert(h.pool, projectId))?.alert ?? null });
  t.after(() => app.close());
  async function readAlert() {
    const response = await app.inject({url: `/api/projects/${h.projectId}/runtime/leader-recipient-alert`, headers: {authorization: "Bearer " + "r".repeat(40)}});
    assert.equal(response.statusCode, 200, response.body);
    return response.json().alert;
  }
  const notices = (taskId: string) => h.pool.query("SELECT state,linked_session_id,blocked_reason FROM leader_result_notice WHERE project_id=$1 AND task_id=$2", [h.projectId,taskId]);
  let results = pump();
  const control = await h.readyTask();
  await results.tick();
  assert.equal((await notices(control)).rows[0].linked_session_id, first);
  assert.equal(await readAlert(), null);
  now = before + 1000;
  await ready(second, leadRole);
  const task = await h.readyTask();
  // An unrelated row update falls between binding and the first poll. Neither moves the deadline.
  now = before + 5000;
  await h.pool.query("UPDATE runtime_session SET updated_at=$3,version=version+1 WHERE project_id=$1 AND session_id=$2",
    [h.projectId,second,new Date(before+4000)]);
  await results.tick();
  now = before + 300_999;
  await results.tick();
  assert.equal(await readAlert(),null);
  now++;
  await results.tick();
  assert.deepEqual(await readAlert(),{since:new Date(before+1000).toISOString(),sessionIds:[first,second]});

  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 1500 };
  const outlet = h.pump();
  await outlet.tick();
  const opened = h.received.filter(item => item.kind === "leader_session_ambiguous" && item.event === "opened").at(-1);
  assert.ok(opened?.text.includes(first) && opened.text.includes(second));
  const notify = () => notifyRequirementsOfAmbiguity(h.pool,h.projectId, { canWrite: () => true,
    requirementsSessions: async () => [{actorId: "requirements",sessionId: reqSession}],
    post: (p,r,content,mid,oid) => postAttentionMessage(workflow,sender,p,r.sessionId,content,mid,oid) });
  await notify();
  await notify();
  const req = await h.pool.query("SELECT content FROM session_message WHERE project_id=$1 AND session_id=$2",[h.projectId,reqSession]);
  assert.deepEqual(req.rows,[{content: opened.text}]);
  const receipts = async () => (await h.pool.query(
    "SELECT alert_key,message_id,operation_id,posted_at FROM leader_recipient_alert_delivery WHERE project_id=$1", [h.projectId])).rows;
  const originalReceipts = await receipts();
  const originalAlerts = await h.alerts();
  const originalNotice = (await h.pool.query("SELECT message_id,operation_id FROM leader_result_notice WHERE task_id=$1",[task])).rows;
  assert.equal(originalReceipts.length,1);
  results.stop();
  results = pump();
  for (const elapsed of [0,299_999,300_000]) {
    now = before + 301_000 + elapsed;
    await results.tick();
    await outlet.tick();
    await notify();
    assert.deepEqual(await readAlert(),{since:new Date(before+1000).toISOString(),sessionIds:[first,second]});
    assert.deepEqual(await h.alerts(),originalAlerts);
    assert.deepEqual(await receipts(),originalReceipts);
    assert.deepEqual(h.received.map(item => item.event),["opened"]);
  }
  async function closeLeader(id: string, version: number) {
    const close = randomUUID();
    const result = await workflow.execute(h.reviewer, {type:"runtime.session.close",projectId:h.projectId,sessionId:id,
      expectedVersion:version,operationId:close,reason:"Finish isolated dual-Leader sample"});
    assert.equal(result.status,"applied",JSON.stringify(result));
    const closing = await workflow.getRuntimeSession(h.reviewer,h.projectId,id);
    await h.runtime.confirmSessionClosed(h.projectId,{projectId:h.projectId,sessionId:id,roleId:leadRole,
      nativeThreadId:closing.nativeThreadId!,nativeSessionId:closing.nativeSessionId!,cwd:closing.cwd,
      authorizationScope:closing.authorizationScope,owner:"evoloop-codex-app-server"},close);
  }
  await closeLeader(second,2);
  await results.tick();
  await outlet.tick();
  assert.equal(await readAlert(), null);
  assert.deepEqual(h.received.filter(item => item.key === opened.key).map(item => item.event), ["opened","resolved"]);
  assert.equal((await notices(task)).rows[0].linked_session_id, first);
  assert.deepEqual((await h.pool.query("SELECT message_id,operation_id FROM leader_result_notice WHERE task_id=$1",[task])).rows,originalNotice);

  // B leaves before C binds in the very same clock millisecond. The pump misses the single-seat read.
  const b = randomUUID(), c = randomUUID();
  await ready(b,leadRole);
  await h.readyTask();
  await results.tick();
  now += 289_500;
  await results.tick();
  now += 500;
  await closeLeader(b,1);
  assert.deepEqual((await workflow.listRuntimeSessions(h.reviewer,h.projectId))
    .filter(s => s.roleId === leadRole && s.state === "ready").map(s => s.id),[first]);
  const joinedAt = now;
  await ready(c,leadRole);
  for (const elapsed of [10_000,299_999]) {
    now = joinedAt + elapsed;
    await results.tick();
    await outlet.tick();
    await notify();
    assert.equal(await readAlert(),null);
    assert.deepEqual(h.received.map(item => item.event),["opened","resolved"]);
    assert.deepEqual(await receipts(),originalReceipts);
  }
  now++;
  await results.tick();
  assert.deepEqual(await readAlert(),{since:new Date(joinedAt).toISOString(),sessionIds:[first,c].sort()});
  await outlet.tick();
  await notify();
  assert.deepEqual(h.received.map(item => item.event),["opened","resolved","opened"]);
  assert.equal((await receipts()).length,2);
});

/**
 * A Session that a spent quota stopped and that the release of the provider's pause could not take back (in the case this comes from, its
 * execution profile was being changed, so the resume was refused with PROFILE_NOT_ACTIVE and the gate stayed closed for many hours with no
 * alert). The real failure opens the pause and closes the gate; the real release skips the Session; the real resume ends the block.
 */
async function quotaBlockedAfterRelease(h: Awaited<ReturnType<typeof harness>>, category = "quota_exhausted") {
  const failing = await h.run("running");
  await h.runtime.recordTurn(h.projectId, failing.runId, `turn-${failing.runId}`, "failed", `Native failure; category=${category}`, { completedAtUtc: new Date().toISOString(), failureCategory: category });
  const gate = async () => (await h.pool.query("SELECT phase,version,cause_id,resume_message_id FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2", [h.projectId, failing.sessionId])).rows[0];
  assert.deepEqual([(await gate()).phase, (await gate()).cause_id], ["blocked", failing.runId], "the failed Turn closed the Session's gate");
  // The Session's execution profile is being changed: a resume is refused until it is confirmed.
  await h.pool.query("UPDATE session_execution_profile SET activation_state='pending' WHERE project_id=$1 AND session_id=$2", [h.projectId, failing.sessionId]);
  return { ...failing, gate };
}
const releaseHold = async (h: Awaited<ReturnType<typeof harness>>) => {
  const [hold] = await h.holds();
  const result = await h.workflow.execute(h.reviewer, { type: "runtime.providerHold.release", projectId: h.projectId, operationId: randomUUID(), provider: "codex", holdId: hold!.hold_id,
    expectedVersion: hold!.version, evidenceRef: "ops://balance-restored", reason: "Balance restored" } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return (await h.pool.query("SELECT release_summary FROM runtime_provider_hold WHERE project_id=$1 AND hold_id=$2", [h.projectId, hold!.hold_id])).rows[0].release_summary;
};

test("a Session that a spent quota keeps blocked after the pause is released: one alert to the on-call outlet, one recovery when it is resumed; no message to any Session, no decision request", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  const blocked = await quotaBlockedAfterRelease(h);
  const messagesBefore = Number((await h.pool.query("SELECT count(*) FROM session_message WHERE project_id=$1", [h.projectId])).rows[0].count);
  await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["provider_hold:opened"], "while the provider is paused, the pause's own alert is the one message");
  const summary = await releaseHold(h);
  assert.deepEqual(summary.skipped, [{ code: "PROFILE_NOT_ACTIVE", sessionId: blocked.sessionId }], "the release could not take this Session back");
  assert.equal((await blocked.gate()).phase, "blocked");
  await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["provider_hold:opened", "provider_hold:resolved", "session_quota_block:opened"]);
  const alert = h.received[2]!;
  assert.match(alert.key, new RegExp(`^quota-block:${blocked.sessionId}:${blocked.runId}:\\d+$`), "the key names the Session, the failed Turn and when the gate closed");
  assert.match(alert.text, /运营值守/); assert.match(alert.text, /因模型额度用完被挡住/); assert.match(alert.text, /没有跟着接回（PROFILE_NOT_ACTIVE）/);
  assert.match(alert.text, /quota_exhausted/); assert.match(alert.text, /不用找负责人，不开决定请求/); assert.ok(alert.text.includes(blocked.runId));
  assert.deepEqual([alert.facts.sessionId, alert.facts.causeKind, alert.facts.causeId, alert.facts.category, alert.facts.resumeRefused],
    [blocked.sessionId, "run", blocked.runId, "quota_exhausted", "PROFILE_NOT_ACTIVE"]);
  // Repeated looks and a restart during the same span send nothing more.
  h.state.offsetMs = 3600_000; await pump.tick(); await pump.tick(); await h.pump().tick();
  assert.equal(h.received.length, 3, "one alert per blocked span");
  // The on-call confirms the profile and resumes the Session through the real recovery command.
  await h.pool.query("UPDATE session_execution_profile SET activation_state='active' WHERE project_id=$1 AND session_id=$2", [h.projectId, blocked.sessionId]);
  const gate = await blocked.gate();
  const resumed = await h.workflow.execute(h.reviewer, { type: "runtime.session.recovery.resume", projectId: h.projectId, operationId: randomUUID(), sessionId: blocked.sessionId,
    expectedVersion: gate.version, expectedCauseId: gate.cause_id, resumeMessageId: gate.resume_message_id, evidenceRef: "ops://model-switched", reason: "Model switched by the on-call" } as never);
  assert.equal(resumed.status, "applied", JSON.stringify(resumed));
  await pump.tick();
  assert.deepEqual(h.received.slice(3).map(m => `${m.kind}:${m.event}`), ["session_quota_block:resolved"]);
  assert.match(h.received[3]!.text, /不再被额度挡住，共挡住/); assert.match(h.received[3]!.text, /放行人 lead/); assert.match(h.received[3]!.text, /Model switched by the on-call/);
  await pump.tick(); await h.pump().tick();
  assert.equal(h.received.length, 4, "the recovery is sent once");
  assert.equal(Number((await h.pool.query("SELECT count(*) FROM session_message WHERE project_id=$1", [h.projectId])).rows[0].count), messagesBefore, "the alert writes to no Session");
  assert.equal(Number((await h.pool.query("SELECT count(*) FROM decision_request WHERE project_id=$1", [h.projectId])).rows[0].count), 0, "and opens no decision request");
  assert.equal(h.state.errors, 0);
});

test("a gate closed by anything but a spent quota sends no quota alert: authentication, a native failure", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  // Authentication failure: it pauses the provider too, and the release skips the Session the same way.
  const auth = await quotaBlockedAfterRelease(h, "authentication_failed");
  await pump.tick(); await releaseHold(h); await pump.tick();
  assert.equal((await auth.gate()).phase, "blocked");
  // A native failure: no pause, the gate closes all the same.
  const plain = await h.run("running");
  await h.runtime.recordTurn(h.projectId, plain.runId, `turn-${plain.runId}`, "failed", "Native failure; category=native_failure", { completedAtUtc: new Date().toISOString(), failureCategory: "native_failure" });
  assert.equal((await h.pool.query("SELECT phase FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2", [h.projectId, plain.sessionId])).rows[0].phase, "blocked");
  h.state.offsetMs = 5 * 60_000; await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["provider_hold:opened", "provider_hold:resolved"]);
  assert.equal((await h.alerts()).filter(a => a.kind === "session_quota_block").length, 0);
});

test("a quota block that the release did take back is no alert: the pause's own two messages are all", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  const blocked = await quotaBlockedAfterRelease(h);
  await h.pool.query("UPDATE session_execution_profile SET activation_state='active' WHERE project_id=$1 AND session_id=$2", [h.projectId, blocked.sessionId]);
  await pump.tick();
  const summary = await releaseHold(h);
  assert.deepEqual(summary.resumed, [blocked.sessionId]);
  await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["provider_hold:opened", "provider_hold:resolved"]);
});

/** A ready codex Session of the given Role (the harness's own by default), with no Run. */
async function bareSession(h: Awaited<ReturnType<typeof harness>>, role = h.role, minutesAgo = 0) {
  const sessionId = randomUUID();
  await h.pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/ops-alert','project','danger-full-access','never','ready',1,$4,$4,$5,'worker',now()-$6*interval '1 minute',now())`, [h.projectId, sessionId, role, randomUUID(), randomUUID(), minutesAgo]);
  return sessionId;
}
/** An ordinary message on the Session whose Turn fails as the runtime records it, with the given category; the gate trigger closes the gate. */
async function failedMessage(h: Awaited<ReturnType<typeof harness>>, sessionId: string, category = "quota_exhausted", minutesAgo = 0) {
  const messageId = randomUUID(), processingId = randomUUID();
  await h.pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'needs-agent','Evening summary','processing',1,now(),now())`, [h.projectId, messageId, randomUUID(), sessionId]);
  await h.pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now()-$8*interval '1 minute',now())`, [h.projectId, processingId, messageId, sessionId, randomUUID(), `turn-${messageId}`, "a".repeat(64), minutesAgo]);
  await h.pool.query(`UPDATE session_message_processing SET state='failed',failure=$3,failure_category=$4,version=version+1,updated_at=now() WHERE project_id=$1 AND processing_id=$2`,
    [h.projectId, processingId, category === "quota_exhausted" ? "Model provider quota or balance exhausted" : "Native turn failed", category]);
  await h.pool.query("UPDATE session_message SET state='failed',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2", [h.projectId, messageId]);
  return messageId;
}
const gateOf = async (h: Awaited<ReturnType<typeof harness>>, sessionId: string) =>
  (await h.pool.query("SELECT phase,version,cause_id,resume_message_id FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2", [h.projectId, sessionId])).rows[0];
const resume = async (h: Awaited<ReturnType<typeof harness>>, sessionId: string, reason = "Model switched by the on-call") => {
  const gate = await gateOf(h, sessionId);
  const result = await h.workflow.execute(h.reviewer, { type: "runtime.session.recovery.resume", projectId: h.projectId, operationId: randomUUID(), sessionId,
    expectedVersion: gate.version, expectedCauseId: gate.cause_id, resumeMessageId: gate.resume_message_id, evidenceRef: "ops://model-switched", reason } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
};
const quotaAlerts = async (h: Awaited<ReturnType<typeof harness>>) => (await h.pool.query(
  "SELECT alert_key,state,opened_at,resolved_at,details FROM ops_alert WHERE project_id=$1 AND kind='session_quota_block' ORDER BY opened_at,alert_key", [h.projectId])).rows;

test("the real case: an ordinary message fails on a spent quota, the pause's release skips the Session, the on-call gets one alert naming the message", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  const sessionId = await bareSession(h);
  const messageId = await failedMessage(h, sessionId);
  const closed = await gateOf(h, sessionId);
  assert.deepEqual([closed.phase, closed.cause_id], ["blocked", messageId]);
  // The pause the failure opened, as the runtime opens it.
  await h.pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,cause_message_id,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted',$3,$4,'Model provider quota or balance exhausted',1,now())`, [h.projectId, randomUUID(), sessionId, messageId]);
  await h.pool.query("UPDATE session_execution_profile SET activation_state='pending' WHERE project_id=$1 AND session_id=$2", [h.projectId, sessionId]);
  await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["provider_hold:opened"]);
  const summary = await releaseHold(h);
  assert.deepEqual(summary.skipped, [{ code: "PROFILE_NOT_ACTIVE", sessionId }]);
  await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["provider_hold:opened", "provider_hold:resolved", "session_quota_block:opened"]);
  const alert = h.received[2]!;
  assert.deepEqual([alert.facts.causeKind, alert.facts.causeId, alert.facts.reason, alert.facts.resumeRefused], ["message", messageId, "Model provider quota or balance exhausted", "PROFILE_NOT_ACTIVE"]);
  assert.match(alert.text, /挡住它的消息/); assert.ok(alert.text.includes(messageId));
  await h.pool.query("UPDATE session_execution_profile SET activation_state='active' WHERE project_id=$1 AND session_id=$2", [h.projectId, sessionId]);
  await resume(h, sessionId);
  await pump.tick();
  assert.deepEqual(h.received.slice(3).map(m => `${m.kind}:${m.event}`), ["session_quota_block:resolved"]);
});

test("with no pause at all a quota block alerts directly; after it is resumed, a second quota failure of the same Session is a new span with a new alert", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  const sessionId = await bareSession(h);
  const first = await failedMessage(h, sessionId);
  await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["session_quota_block:opened"], "no pause: the block itself is told");
  await resume(h, sessionId);
  await pump.tick();
  const second = await failedMessage(h, sessionId);
  await pump.tick(); await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["session_quota_block:opened", "session_quota_block:resolved", "session_quota_block:opened"]);
  assert.deepEqual([h.received[0]!.facts.causeId, h.received[2]!.facts.causeId], [first, second]);
  assert.notEqual(h.received[0]!.key, h.received[2]!.key);
  for (const row of await quotaAlerts(h)) if (row.resolved_at) assert.ok(new Date(row.resolved_at) >= new Date(row.opened_at));
});

test("given the model of another account, a quota block opens by itself: it is told only when it is still there minutes later", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const blocked = async (model: string, minutesAgo: number, closedMinutesAgo = minutesAgo) => {
    const sessionId = await bareSession(h, h.role, 20), uow = new PostgresUnitOfWork(h.pool); await failedMessage(h, sessionId, "quota_exhausted", 10);
    await uow.transaction(h.projectId, async tx => {
      const session = (await tx.getRuntimeSession(sessionId))!, before = session.executionProfile!.revision;
      await tx.recovery!.adoptExecutionProfile({ ...before, revisionId: randomUUID(), previousRevisionId: before.revisionId, version: before.version + 1, model, provenance: "revised", operationId: randomUUID(),
        reason: "another model", evidenceRef: "fixture://grant", createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString() }, session.version, { appliesNextTurn: true });
    });
    await h.pool.query(`ALTER TABLE session_recovery_gate DISABLE TRIGGER session_gate_stamp_blocked; UPDATE session_recovery_gate SET blocked_since=now()-interval '${closedMinutesAgo} minutes' WHERE session_id='${sessionId}';
      ALTER TABLE session_recovery_gate ENABLE TRIGGER session_gate_stamp_blocked`);
    return sessionId;
  };
  // The last one was given it while its Turn ran, and that one has failed only now.
  await blocked("kimi-code/k", 1); await blocked("kimi-code/k", 8, 0); const [late, same] = [await blocked("kimi-code/k", 4), await blocked("gpt-6-luna", 1)];
  await h.pump().tick();
  assert.deepEqual(h.received.map(m => [m.kind, m.event, m.facts.sessionId]).sort(), [late, same].map(id => ["session_quota_block", "opened", id]).sort());
});

test("a quota block ends when the Session is closed or when another cause holds its gate; a gate closed again for review with the same cause is no quota block", async t => {
  const h = await harness(t);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  // 1. The Session is closed while blocked.
  const closing = await bareSession(h);
  await failedMessage(h, closing);
  await pump.tick();
  h.state.offsetMs = 20 * 60_000;
  await h.pool.query("UPDATE runtime_session SET state='closed',version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2", [h.projectId, closing]);
  await pump.tick();
  let rows = await quotaAlerts(h);
  assert.deepEqual(rows.map(r => [r.state, r.details.gatePhase]), [["resolved", "closed"]]);
  assert.ok(new Date(rows[0].resolved_at) >= new Date(rows[0].opened_at), "the recovery is never dated before the alert");
  assert.match(h.received.at(-1)!.text, /不再被额度挡住/); assert.match(h.received.at(-1)!.text, /会话已关闭/);
  // 2. Another cause takes over the closed gate: the Session stays blocked, not by the quota.
  const other = await bareSession(h);
  const quota = await failedMessage(h, other);
  await pump.tick();
  const plain = await failedMessage(h, await bareSession(h), "native_failure"); // a failed Turn that is not about quota, to point the gate at
  await h.pool.query("UPDATE session_recovery_gate SET cause_id=$3,version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2", [h.projectId, other, plain]);
  await pump.tick(); await pump.tick();
  rows = await quotaAlerts(h);
  assert.deepEqual(rows.slice(1).map(r => [r.details.causeId, r.state]), [[quota, "resolved"]], "ended, and not opened again for the other cause");
  // 3. The same quota cause, but the gate closed again by a bounded claim release that needs a review: not a quota block.
  const reviewed = await bareSession(h);
  await failedMessage(h, reviewed);
  await pump.tick();
  await h.pool.query("UPDATE session_recovery_gate SET reason='Bounded original claim release requires explicit recovery review',version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2", [h.projectId, reviewed]);
  await pump.tick(); await pump.tick();
  rows = await quotaAlerts(h);
  assert.deepEqual(rows.slice(2).map(r => r.state), ["resolved"], "a review close with the old cause is not read as a quota block, and opens nothing new");
  assert.equal(rows.length, 3);
  assert.equal(h.state.errors, 0);
});

test("the owner's own Session is not reported; alerts given up on never keep a newer one from being sent", async t => {
  const h = await harness(t);
  const ownRole = fixtureRoleId("ops-alert-own-role");
  await seedFixtureRole(h.pool, h.projectId, ownRole);
  await h.pool.query("INSERT INTO own_session_role(project_id,runtime_provider,role_id,created_at) VALUES($1,'codex',$2,now())", [h.projectId, ownRole]);
  const own = await bareSession(h, ownRole);
  await failedMessage(h, own);
  // Twenty-one old alerts whose opening was given up on (all tries used): before, they filled every delivery batch.
  for (let i = 0; i < 21; i++) await h.pool.query(`INSERT INTO ops_alert(project_id,alert_key,kind,state,opened_at,resolved_at,open_attempts,last_attempt_at,last_error)
    VALUES($1,$2,'stall','resolved',now()-interval '2 days',now()-interval '2 days',12,now()-interval '1 day','HTTP 500')`, [h.projectId, `stall:old-${i}`]);
  h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const pump = h.pump();
  await pump.tick(); await pump.tick();
  assert.equal((await quotaAlerts(h)).length, 0, "the owner's own Session is the owner's to see, in the Session itself");
  const team = await bareSession(h);
  await failedMessage(h, team);
  await pump.tick();
  assert.deepEqual(h.received.map(m => `${m.kind}:${m.event}`), ["session_quota_block:opened"], "the new alert goes out past the given-up ones");
});

/** What the engine says about itself, as the service hears it: the real EngineTroubles, and an engine whose words are ours. */
function engineSaying(h: Awaited<ReturnType<typeof harness>>) {
  let connection: string | null = randomUUID(), hear: (event: never) => void = () => {}, turn = 0;
  const troubles = new EngineTroubles({ canWrite: () => true, now: () => new Date().toISOString(), announce: async () => {}, log: () => {} });
  const attach = () => troubles.attach({ onEvent: listener => { hear = listener as never; return () => {}; }, onDisconnect: () => () => {}, nativeInputConnectionId: () => connection });
  attach();
  const say = (sessionId: string, method: string, params: object, turnId?: string) => hear({ projectId: h.projectId, sessionId, method, params, ...(turnId ? { turnId } : {}) } as never);
  return { troubles, unknown: (sessionId: string, model = "a-model") => say(sessionId, "warning", { message: `Model metadata for \`${model}\` not found. Defaulting to fallback metadata.` }),
    /** A whole Turn somebody spoke in. */
    turn: (sessionId: string) => { const id = `turn-${turn += 1}`; say(sessionId, "item/started", { item: { type: "userMessage" } }, id); say(sessionId, "turn/completed", { turn: { status: "completed" } }, id); },
    circles: (sessionId: string, share = 0.91) => { const id = `turn-${turn += 1}`;
      for (let n = 0; n < 2; n += 1) { for (const method of ["item/started", "item/completed"]) say(sessionId, method, { item: { type: "contextCompaction" } }, id);
        say(sessionId, "thread/tokenUsage/updated", { tokenUsage: { last: { inputTokens: share * 1000 }, modelContextWindow: 1000 } }, id); }
      return () => say(sessionId, "turn/completed", { turn: { status: "completed" } }, id); },
    restart: () => { connection = randomUUID(); attach(); }, die: () => { connection = null; } };
}
const sent = (h: Awaited<ReturnType<typeof harness>>, from = 0) => h.received.slice(from).map(m => `${m.kind}:${m.event}:${m.facts.sessionId}`);

test("an engine that does not know the model, or compacts in circles: one alert to the on-call outlet for each, one when it is over, whatever is looked at again", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const engine = engineSaying(h), pump = h.pump({ engineTroubles: engine.troubles }), a = await bareSession(h), b = await bareSession(h);
  await pump.tick(); assert.equal(h.received.length, 0);
  engine.unknown(a); const over = engine.circles(b);
  await pump.tick(); await pump.tick();
  assert.deepEqual(sent(h).sort(), [`compacting_in_circles:opened:${b}`, `model_unknown:opened:${a}`]);
  const [model, circles] = ["model_unknown", "compacting_in_circles"].map(kind => h.received.find(m => m.kind === kind)!);
  assert.match(model!.text, /用的型号 a-model，引擎不认识，按默认设置在跑/); assert.match(model!.key, new RegExp(`^engine:model_unknown:${a}:\\d+$`));
  assert.match(circles!.text, /在原地打转：记忆压缩了 2 次，每次压完还占 91%/); assert.match(circles!.text, /系统不会替你停/);
  // Turns without the sentence and the Turn that ended: both are over, and said once.
  over(); engine.turn(a); engine.turn(a);
  await pump.tick(); await pump.tick();
  assert.deepEqual(sent(h, 2).sort(), [`compacting_in_circles:resolved:${b}`, `model_unknown:resolved:${a}`]);
  assert.match(h.received.slice(2).find(m => m.kind === "model_unknown")!.text, /又跑了一轮，引擎没再说不认识型号 a-model/);
  assert.match(h.received.slice(2).find(m => m.kind !== "model_unknown")!.text, /不再原地打转/);
  // It begins again: that is another alert.
  engine.circles(b); await pump.tick(); assert.deepEqual(sent(h, 4), [`compacting_in_circles:opened:${b}`]);
  assert.notEqual(h.received[4]!.key, circles!.key);
  assert.equal(Number((await h.pool.query("SELECT count(*) FROM session_message WHERE project_id=$1", [h.projectId])).rows[0].count), 0, "no Session is told, and nothing is stopped");
  assert.equal(h.state.errors, 0);
});

test("an engine or a service that started anew ends the alert without a word that all is well; so do another model and a closed Session", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const engine = engineSaying(h), pump = h.pump({ engineTroubles: engine.troubles }), a = await bareSession(h);
  engine.unknown(a); await pump.tick();
  engine.restart(); await pump.tick();
  assert.deepEqual(sent(h), [`model_unknown:opened:${a}`, `model_unknown:resolved:${a}`]);
  const forgotten = /到此结束：引擎断开过，或者服务重新开过，以前的不算了。再出现会另发一条/;
  assert.match(h.received[1]!.text, forgotten); assert.doesNotMatch(h.received[1]!.text, /恢复|没再说/);
  engine.unknown(a); await pump.tick();
  // The same model, not known by the engine that came after it either, and both before anybody looked: two alerts, because the first engine is gone.
  await new Promise(done => setTimeout(done, 5)); engine.restart(); engine.unknown(a); await pump.tick();
  assert.deepEqual(sent(h, 3), [`model_unknown:resolved:${a}`, `model_unknown:opened:${a}`]); assert.match(h.received[3]!.text, forgotten); h.received.splice(3, 2);
  // Another service process: it has heard nothing yet.
  const next = engineSaying(h); await h.pump({ engineTroubles: next.troubles }).tick();
  assert.match(h.received[3]!.text, forgotten);
  next.unknown(a, "one"); await h.pump({ engineTroubles: next.troubles }).tick(); next.unknown(a, "two"); await h.pump({ engineTroubles: next.troubles }).tick();
  assert.deepEqual(h.received.slice(4).map(m => `${m.event}:${m.facts.model}`), ["opened:one", "resolved:one", "opened:two"]); assert.match(h.received[5]!.text, /换了一个型号，引擎还是不认识/);
  await h.pool.query("UPDATE runtime_session SET state='closing',version=version+1,close_operation_id=$2,updated_at=now() WHERE session_id=$1", [a, randomUUID()]);
  await h.pump({ engineTroubles: next.troubles }).tick(); assert.match(h.received[7]!.text, /【evoLoop 更新】.*开始关了，“引擎认不出型号 two”到此结束/);
  assert.equal(h.received.length, 8); assert.equal(h.state.errors, 0);
});

test("an engine that is gone and not back is not said to have started again; a model that is unknown again before anybody looked is the same alert", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const engine = engineSaying(h), pump = h.pump({ engineTroubles: engine.troubles }), a = await bareSession(h);
  engine.unknown(a); await pump.tick();
  // One Turn without the sentence, and then it is there again: nothing new to say, and no model was replaced.
  engine.turn(a); engine.turn(a); assert.deepEqual(engine.troubles.of(h.projectId, a), []); await new Promise(done => setTimeout(done, 5)); engine.unknown(a);
  await pump.tick(); await pump.tick(); assert.deepEqual(sent(h), [`model_unknown:opened:${a}`]);
  engine.turn(a); engine.turn(a); await pump.tick(); assert.deepEqual(sent(h, 1), [`model_unknown:resolved:${a}`]); assert.match(h.received[1]!.text, /没再说不认识型号 a-model/);
  engine.unknown(a); await pump.tick(); engine.die(); await pump.tick();
  assert.deepEqual(sent(h, 2), [`model_unknown:opened:${a}`, `model_unknown:resolved:${a}`]);
  assert.match(h.received[3]!.text, /引擎断开过，或者服务重新开过/); assert.equal(h.received[3]!.facts.troubleEnded, "forgotten"); assert.equal(h.state.errors, 0);
});

test("the owner's own Session is not reported when its engine goes wrong", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  const ownRole = fixtureRoleId("ops-alert-own-engine"); await seedFixtureRole(h.pool, h.projectId, ownRole);
  await h.pool.query("INSERT INTO own_session_role(project_id,runtime_provider,role_id,created_at) VALUES($1,'codex',$2,now())", [h.projectId, ownRole]);
  const engine = engineSaying(h), own = await bareSession(h, ownRole); engine.unknown(own); engine.circles(own);
  const pump = h.pump({ engineTroubles: engine.troubles }); await pump.tick(); await pump.tick();
  assert.deepEqual([h.received, Number((await h.pool.query("SELECT count(*) FROM ops_alert WHERE project_id=$1", [h.projectId])).rows[0].count)], [[], 0]);
});

test("an alert of a kind this version does not know is left for the version that does: it is not sent as something else", async t => {
  const h = await harness(t); h.state.outlet = { kind: "webhook", url: await h.receiver(), headers: {}, timeoutMs: 2000 };
  await h.pool.query("ALTER TABLE ops_alert DROP CONSTRAINT ops_alert_kind_check");
  await h.pool.query("INSERT INTO ops_alert(project_id,alert_key,kind,state,opened_at,resolved_at) VALUES($1,'later:1','a_later_kind','resolved',now(),now()),($1,'later:2','a_later_kind','open',now(),NULL)", [h.projectId]);
  const pump = h.pump(); await pump.tick(); await pump.tick();
  assert.deepEqual(h.received, []);
  assert.deepEqual((await h.pool.query("SELECT open_attempts,open_delivered_at,state FROM ops_alert WHERE project_id=$1 ORDER BY alert_key", [h.projectId])).rows,
    [{ open_attempts: 0, open_delivered_at: null, state: "resolved" }, { open_attempts: 0, open_delivered_at: null, state: "open" }]);
  assert.equal(h.state.errors, 0);
});
