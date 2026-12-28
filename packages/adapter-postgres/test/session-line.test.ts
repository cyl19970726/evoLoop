// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { localDecisionPrincipal } from "../../../apps/coordinator/src/auth.ts";
import { createCommunicationAuthority } from "../../../apps/coordinator/src/session-messages/communication.ts";
import { RuntimeWorkflowService, WorkflowService, communicationRule, type CommunicationCheck } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import type { Team } from "@evoloop/contracts/team";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { SessionMessagePump } from "../../../apps/coordinator/src/session-messages/pump.ts";
import { SessionLinePump, type SessionLinePumpDeps } from "../../../apps/coordinator/src/session-line/pump.ts";
import { readLeaderWorkTask } from "../src/work-index.ts";
import { PgSessionMessages } from "../src/session-messages.ts";
import { refreshSessionStalls } from "../src/session-attention.ts";
import { AcceptanceRelayService } from "../../../apps/coordinator/src/acceptance-relay/service.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_line_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool, { lead: async (_client, projectId, actor) => projectId === p && actor === "lead" });
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const businessActors = new Map<string, string>();
let leadCanDispatch = true;
let humanCanReceive = true;
const communicationCheck: CommunicationCheck = async (reader, request) => {
  const kind = (actor: string | null | undefined) => (actor === "lead" && leadCanDispatch) || actor === "target-owner" ? "central" : "member";
  await communicationRule(reader, request, {senderClass: kind(request.sender), receiverClass: kind(request.receiver),
    explicitMessageGrant: false});
};
let fixtureTime: string | undefined;
const deps = { uow, communicationCheck, canReceiveHandoff: async (_project: string, actor: string) => actor === "human" && humanCanReceive,
  memberRegistered: async (_project: string, actor: string) => ["lead", "worker", "agent", "human"].includes(actor), clock: { now: () => fixtureTime ?? new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash },
  sessionLineBusinessActor: async (_projectId: string, sessionId: string) => businessActors.get(sessionId) ?? null };
const workflow = new WorkflowService(deps);
const runtime = new RuntimeWorkflowService(deps);
const p = randomUUID(), role = randomUUID(), roleRev = randomUUID(), session = randomUUID();
const lead: Principal = { actorId: "lead", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const worker: Principal = { actorId: "worker", projectIds: [p], permissions: ["task", "document", "session"], decisions: true };
const targetOwner: Principal = { actorId: "target-owner", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const managementOnly: Principal = { actorId: "management-only", projectIds: [p], permissions: ["management"] };

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(lead, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Session line" });
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [p, role, roleRev]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [p, role, roleRev]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  await apply({ type: "runtime.session.reserve", projectId: p, operationId: randomUUID(), sessionId: session, roleId: role, cwd: "/tmp/line",
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, worker);
  await runtime.beginSessionCreate(p, session);
  const saved = (await uow.read(p, r => r.getRuntimeSession(session)))!;
  await runtime.bindSession(p, session, { owner: "evoloop-codex-app-server", projectId: p, sessionId: session, roleId: role, cwd: "/tmp/line",
    authorizationScope: "project", nativeThreadId: `thread-${session}`, nativeSessionId: `native-${session}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  businessActors.set(session, worker.actorId);
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

async function apply(command: Parameters<WorkflowService["execute"]>[1], who: Principal = lead) {
  const result = await workflow.execute(who, command);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result;
}
const reject = async (command: Parameters<WorkflowService["execute"]>[1], who: Principal = lead) => {
  const result = await workflow.execute(who, command).catch(error => ({ status: "rejected" as const, code: (error as { code: string }).code, message: String(error) }));
  assert.equal(result.status, "rejected", JSON.stringify(result));
  return (result as { code: string }).code;
};
const newTask = async (title: string, start = false) => {
  const taskId = randomUUID();
  await apply({ type: "task.create", projectId: p, operationId: randomUUID(), taskId, title, content: `# ${title}`, acceptance: "Result", owner: role });
  if (start) await apply({ type: "task.start", projectId: p, operationId: randomUUID(), taskId, expectedVersion: 1, reason: "start" });
  return taskId;
};
const task = (id: string) => uow.read(p, r => r.getTask(id)).then(t => t!);
const append = async (taskId: string) => apply({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId: session, taskId,
  expectedTaskVersion: (await task(taskId)).version, reason: "arranged by the Leader" });
const entries = (ended = false) => workflow.listSessionLineEntries(lead, p, session, ended);
const entryOf = async (taskId: string) => (await entries(true)).find(e => e.taskId === taskId)!;
const eventKinds = async () => (await workflow.listSessionLineEvents(lead, p, 0, 500, session)).map(e => e.kind);
async function removeSessionLine(sessionId: string) {
  await pool.query("DELETE FROM session_line_entry WHERE project_id=$1 AND session_id=$2", [p, sessionId]);
  await pool.query("DELETE FROM session_line WHERE project_id=$1 AND session_id=$2", [p, sessionId]);
}
async function finishRun(runId: string) {
  await runtime.beginDispatch(p, runId);
  const stored = (await uow.read(p, r => r.getRuntimeRun(runId)))!;
  await runtime.bindTurn(p, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
  await runtime.recordTurn(p, runId, `turn-${runId}`, "completed", "done", { completedAtUtc: new Date().toISOString() });
}
const pump = new SessionLinePump({ workflow, credentials: async () => [lead, worker], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
  onError: error => { throw error; }, recipientActorId: async () => "worker", retryBackoffMs: () => 0 });
// W5 follow-up: what a line event does to the Leader. Only some become notices; the rest are records that wake no one.
const lineNotices = async (taskId: string) => (await pool.query(`SELECT kind, level, source_session_id FROM leader_result_notice WHERE project_id=$1 AND task_id=$2 AND kind LIKE 'line\\_%' ORDER BY occurred_at, kind`, [p, taskId])).rows;
const lineRecords = async (taskId: string) => (await pool.query(`SELECT kind, source_ref FROM leader_event_record WHERE project_id=$1 AND task_id=$2 AND kind LIKE 'line\\_%' ORDER BY occurred_at, source_ref`, [p, taskId])).rows;
const settle = async () => { for (let i = 0; i < 4; i++) await pump.tick(); };

test("entries keep their order, move one step, and a queued Task cannot be started, reserved or reassigned another way", async () => {
  const a = await newTask("A"), b = await newTask("B"), c = await newTask("C");
  const readB = () => readLeaderWorkTask(pool, p, b);
  assert.equal((await readB())?.sessionLine, null);
  const first = await append(a); await append(b); await append(c);
  const waiting = await readB();
  assert.equal(waiting?.phase, "unassigned");
  assert.equal(waiting.assignment, null);
  assert.deepEqual(waiting.sessionLine, { sessionId: session, state: "queued" });
  assert.deepEqual((await entries()).map(e => e.taskId), [a, b, c]);
  assert.equal(await reject({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId: session, taskId: a,
    expectedTaskVersion: (await task(a)).version, reason: "again" }), "TASK_ALREADY_QUEUED");
  const entryC = await entryOf(c);
  await apply({ type: "line.move", projectId: p, operationId: randomUUID(), entryId: entryC.id, expectedVersion: entryC.version, direction: "forward" });
  assert.deepEqual((await entries()).map(e => e.taskId), [a, c, b], "relative move: C passes B");
  const top = await entryOf(a);
  assert.equal(await reject({ type: "line.move", projectId: p, operationId: randomUUID(), entryId: top.id, expectedVersion: top.version, direction: "forward" }), "LINE_END");
  // Direct arrangements are refused while the Task waits; the line's own path is the only way in.
  assert.equal(await reject({ type: "task.start", projectId: p, operationId: randomUUID(), taskId: a, expectedVersion: 1, reason: "start" }), "QUEUED_IN_SESSION_LINE");
  assert.equal(await reject({ type: "runtime.run.reserve", projectId: p, operationId: randomUUID(), runId: randomUUID(), taskId: a, sessionId: session,
    expectedVersion: 1, input: "x" }), "QUEUED_IN_SESSION_LINE");
  assert.equal(await reject({ type: "task.assignment.set", projectId: p, operationId: randomUUID(), taskId: a, expectedTaskVersion: 1,
    target: { kind: "owned", sessionId: session }, recipientActorId: "worker", expectedVersion: 0, reason: "reassign" }), "QUEUED_IN_SESSION_LINE");
  // Removing the entry frees the Task for an ordinary arrangement.
  const removed = await entryOf(b);
  await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: removed.id, expectedVersion: removed.version, reason: "Leader decided otherwise" });
  assert.equal((await readB())?.sessionLine, null, "a withdrawn entry no longer identifies the next Session");
  await apply({ type: "task.start", projectId: p, operationId: randomUUID(), taskId: b, expectedVersion: 1, reason: "start directly" });
  assert.equal((await task(b)).state, "in_progress");
  for (const entry of await entries()) await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: entry.id, expectedVersion: entry.version, reason: "cleanup" });
  assert.equal((await entries()).length, 0);
  assert.ok(first.entityId);
  assert.ok((await eventKinds()).includes("entry.appended") && (await eventKinds()).includes("entry.moved") && (await eventKinds()).includes("entry.removed"));
});

test("a management-only issuer cannot append work for a decision-enabled line pump to start", async () => {
  const t = await newTask("No borrowed decision");
  const before = await task(t);
  assert.equal(await reject({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId: session, taskId: t,
    expectedTaskVersion: before.version, source: "leader", reason: "try to borrow the pump's decision" }, managementOnly), "FORBIDDEN");
  assert.deepEqual((await pool.query(`SELECT
      (SELECT count(*)::int FROM session_line_entry WHERE project_id=$1 AND task_id=$2) AS entries,
      (SELECT count(*)::int FROM task_session_assignment WHERE project_id=$1 AND task_id=$2) AS assignments,
      (SELECT count(*)::int FROM runtime_run WHERE project_id=$1 AND task_id=$2) AS runs,
      (SELECT count(*)::int FROM session_message WHERE project_id=$1 AND context_task_id=$2) AS confirmations`,
    [p, t])).rows[0], { entries: 0, assignments: 0, runs: 0, confirmations: 0 });
  assert.deepEqual(await task(t), before, "Task phase and version remain unchanged");

  await append(t);
  const queued = await entryOf(t);
  assert.equal(queued.state, "queued");
  assert.equal((await task(t)).state, "todo", "appending authorizes waiting, not an unconfirmed start");
  await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: queued.id,
    expectedVersion: queued.version, reason: "cleanup" });
});

test("a controller's own business Session is refused even when another identity created it, and the refusal writes nothing", async () => {
  const own = randomUUID();
  await apply({ type: "runtime.session.reserve", projectId: p, operationId: randomUUID(), sessionId: own, roleId: role, cwd: "/tmp/own-line",
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, targetOwner);
  await runtime.beginSessionCreate(p, own);
  const saved = (await uow.read(p, r => r.getRuntimeSession(own)))!;
  assert.equal(saved.actorId, targetOwner.actorId, "the creator is deliberately not the business identity");
  await runtime.bindSession(p, own, { owner: "evoloop-codex-app-server", projectId: p, sessionId: own, roleId: role, cwd: "/tmp/own-line",
    authorizationScope: "project", nativeThreadId: `thread-${own}`, nativeSessionId: `native-${own}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  businessActors.set(own, lead.actorId);
  const t = await newTask("Controller's own Session");
  const refusal = await workflow.execute(lead, { type: "line.append", projectId: p, operationId: randomUUID(), sessionId: own, taskId: t,
    expectedTaskVersion: (await task(t)).version, source: "leader", reason: "try the Leader's own Session" })
    .catch(error => ({ status: "rejected" as const, code: (error as { code: string }).code, message: String((error as Error).message) }));
  assert.equal(refusal.code, "SELF_SESSION_LINE_FORBIDDEN");
  assert.match(refusal.message, /自己的 Task 直接执行/);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM session_line WHERE project_id=$1 AND session_id=$2", [p, own])).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM session_line_entry WHERE project_id=$1 AND session_id=$2", [p, own])).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM session_message WHERE project_id=$1 AND context_task_id=$2", [p, t])).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM runtime_run WHERE project_id=$1 AND task_id=$2", [p, t])).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM task_session_assignment WHERE project_id=$1 AND task_id=$2", [p, t])).rows[0].n, 0);
  assert.equal((await task(t)).state, "todo");
});

test("a Session created by the controller but signing as a development identity can be queued", async () => {
  const development = randomUUID();
  await apply({ type: "runtime.session.reserve", projectId: p, operationId: randomUUID(), sessionId: development, roleId: role, cwd: "/tmp/controller-created-dev",
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, lead);
  await runtime.beginSessionCreate(p, development);
  const saved = (await uow.read(p, r => r.getRuntimeSession(development)))!;
  assert.equal(saved.actorId, lead.actorId);
  await runtime.bindSession(p, development, { owner: "evoloop-codex-app-server", projectId: p, sessionId: development, roleId: role, cwd: "/tmp/controller-created-dev",
    authorizationScope: "project", nativeThreadId: `thread-${development}`, nativeSessionId: `native-${development}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  businessActors.set(development, "codex-dev-agent");
  const t = await newTask("Controller-created development Session");
  await apply({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId: development, taskId: t,
    expectedTaskVersion: (await task(t)).version, source: "leader", reason: "normal development work" });
  assert.equal((await workflow.listSessionLineEntries(lead, p, development)).length, 1);
  await removeSessionLine(development);
});

test("a Session created by a development identity can be queued", async () => {
  const development = randomUUID();
  await apply({ type: "runtime.session.reserve", projectId: p, operationId: randomUUID(), sessionId: development, roleId: role, cwd: "/tmp/developer-created-dev",
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, worker);
  await runtime.beginSessionCreate(p, development);
  const saved = (await uow.read(p, r => r.getRuntimeSession(development)))!;
  assert.equal(saved.actorId, worker.actorId);
  await runtime.bindSession(p, development, { owner: "evoloop-codex-app-server", projectId: p, sessionId: development, roleId: role, cwd: "/tmp/developer-created-dev",
    authorizationScope: "project", nativeThreadId: `thread-${development}`, nativeSessionId: `native-${development}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  businessActors.set(development, "codex-dev-agent");
  const t = await newTask("Developer-created development Session");
  await apply({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId: development, taskId: t,
    expectedTaskVersion: (await task(t)).version, source: "leader", reason: "normal development work" });
  assert.equal((await workflow.listSessionLineEntries(lead, p, development)).length, 1);
  await removeSessionLine(development);
});

test("a busy Session makes entries wait; on its Run's end the first entry is confirmed, started, and the next follows after its Run", async () => {
  const busy = await newTask("Busy", true);
  const busyRun = randomUUID();
  await apply({ type: "runtime.run.reserve", projectId: p, operationId: randomUUID(), runId: busyRun, taskId: busy, sessionId: session,
    expectedVersion: (await task(busy)).version, input: "Current work" });
  const directParticipants = () => uow.read(p, reader => reader.openTaskCommunicationParticipants!(busy));
  assert.ok((await directParticipants()).some(row => row.sessionId === session && row.actorId === null));
  const a = await newTask("Line A"), b = await newTask("Line B");
  await append(a); await append(b);
  await settle();
  assert.deepEqual((await entries()).map(e => e.state), ["queued", "queued"], "busy: both wait, nothing is suspended");

  await finishRun(busyRun);
  assert.ok(!(await directParticipants()).some(row => row.sessionId === session));
  await settle();
  let entryA = await entryOf(a);
  assert.equal(entryA.state, "starting"); assert.equal(entryA.step, "confirm", "the Session is asked first");
  assert.equal((await task(a)).state, "todo", "not started before the confirmation");
  const message = (await pool.query("SELECT content,context_task_id FROM session_message WHERE message_id=$1", [entryA.messageId])).rows[0];
  assert.equal(message.context_task_id, a); assert.match(message.content, /执行确认/);

  const assignment = (await workflow.getTaskAssignment(lead, p, a))!;
  await apply({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId: a, expectedVersion: assignment.version,
    expectedTaskVersion: (await task(a)).version, evidence: "read the fixed Task", verdict: "confirm", plan: "Do A in two steps",
    expectedRevisionId: (await task(a)).currentRevisionId }, worker);
  await settle();
  entryA = await entryOf(a);
  assert.equal(entryA.state, "started", JSON.stringify(entryA));
  const runA = (await uow.read(p, r => r.listRuntimeRuns(a)))[0]!;
  assert.equal(runA.id, entryA.runId); assert.equal((await task(a)).state, "in_progress");
  // Task c58b83e2: the timeline reads how the line took the Run in, by run id: who queued it and whether that is the line's controller.
  const line = (await uow.read(p, r => r.sessionLines!.getSessionLine(session)))!;
  const read = (id: string) => uow.read(p, r => r.sessionLines!.listRunDispatches!([id, randomUUID()]));
  const dispatched = (await read(runA.id)).get(runA.id)!;
  assert.deepEqual({ source: dispatched.source, actorId: dispatched.actorId, viaController: dispatched.viaController },
    { source: "leader", actorId: entryA.sourceActorId, viaController: entryA.sourceActorId === line.controllerActorId });
  assert.equal((await read(runA.id)).size, 1, "a Run no entry names is absent, never guessed");
  // Another identity queuing for the line is not the controller; a schedule entry carries its schedule.
  const scheduleId = randomUUID();
  await pool.query("UPDATE session_line_entry SET source_actor_id='requirements-claude-agent' WHERE project_id=$1 AND entry_id=$2", [p, entryA.id]);
  assert.equal((await read(runA.id)).get(runA.id)!.viaController, false);
  await pool.query("UPDATE session_line_entry SET source='schedule',schedule_id=$3 WHERE project_id=$1 AND entry_id=$2", [p, entryA.id, scheduleId]);
  const scheduled = (await read(runA.id)).get(runA.id)!;
  assert.equal(scheduled.source, "schedule"); assert.equal(scheduled.scheduleId, scheduleId);
  await pool.query("UPDATE session_line_entry SET source='leader',schedule_id=NULL,source_actor_id=$3 WHERE project_id=$1 AND entry_id=$2", [p, entryA.id, entryA.sourceActorId]);
  // Task 586504eb: an ordinary entry's texts carry no rework wording and no Task revision (the Run is bound to a revision made after the text).
  const requestA = (await workflow.getSessionMessageRecord(lead, p, entryA.messageId!))!;
  const revisionsA = (await workflow.listTaskRevisions(lead, p, a)).map(item => item.revision.id);
  for (const text of [requestA.content, runA.input]) {
    assert.doesNotMatch(text, /返工|观察/);
    for (const id of revisionsA) assert.ok(!text.includes(id), `revision ${id} written in: ${text}`);
  }
  assert.ok(runA.input.includes("taskRevisionId") && revisionsA.includes(runA.taskRevisionId));
  assert.equal((await entryOf(b)).state, "queued", "B waits while A's Run is live");

  await finishRun(runA.id);
  await settle();
  const entryB = await entryOf(b);
  assert.equal(entryB.state, "starting", "A's Run ended: B is next");
  assert.equal(entryB.step, "confirm");

  // The Session returns B: it leaves the line and stays unstarted.
  const assignmentB = (await workflow.getTaskAssignment(lead, p, b))!;
  assert.equal(await reject({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId: b, expectedVersion: assignmentB.version,
    expectedTaskVersion: (await task(b)).version, evidence: "read", verdict: "return", expectedRevisionId: (await task(b)).currentRevisionId }, worker), "MISSING_REQUIRED");
  await apply({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId: b, expectedVersion: assignmentB.version,
    expectedTaskVersion: (await task(b)).version, evidence: "read", verdict: "return", missing: ["which repository?"],
    expectedRevisionId: (await task(b)).currentRevisionId }, worker);
  await settle();
  const returned = await entryOf(b);
  assert.equal(returned.state, "withdrawn"); assert.match(returned.withdrawnReason!, /returned/);
  assert.equal((await task(b)).state, "todo");
  const events = await workflow.listSessionLineEvents(lead, p, 0, 500, session);
  assert.ok(events.some(e => e.kind === "entry.returned" && e.detail.level === "summary"));
  assert.ok(events.some(e => e.kind === "entry.started"));
  assert.ok(events.some(e => e.kind === "entry.runEnded" && e.taskId === a && e.detail.runState === "completed"), "one item's Run end is written once");
  assert.equal(events.filter(e => e.kind === "entry.runEnded" && e.taskId === a).length, 1);
  assert.ok(events.every((e, i) => i === 0 || e.seq > events[i - 1]!.seq), "events are ordered");
  // W5 follow-up: appended, started and ended are records (no notice); a returned confirmation is a digest notice for the Leader.
  assert.deepEqual(await lineNotices(a), [], "appending, starting and ending raise no notice");
  assert.deepEqual((await lineRecords(a)).map(row => row.kind), ["line_entry_appended", "line_entry_started", "line_entry_ended"], "they are recorded, in order");
  assert.deepEqual((await lineNotices(b)).map(row => [row.kind, row.level, String(row.source_session_id)]), [["line_confirmation_returned", "digest", session]],
    "the returned execution confirmation is a digest notice");
  assert.deepEqual((await lineRecords(b)).map(row => row.kind), ["line_entry_appended"]);
});

test("an unresolved business identity suspends the entry before any assignment or Run, with a reason that names the Session", async () => {
  const x = await newTask("Unresolved identity");
  await append(x);
  const reason = `Session ${session} shares its Role with 2 other live Session(s) and has no runtime.materialCli entry of its own; the business identity is not guessed from the Role`;
  const unresolved = new SessionLinePump({ workflow, credentials: async () => [lead, worker], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
    onError: error => { throw error; }, recipientActorId: async () => ({ unresolved: reason }) });
  await unresolved.tick(); await unresolved.tick();
  const suspended = await entryOf(x);
  assert.equal(suspended.state, "suspended"); assert.match(suspended.suspendReason!, /^RECIPIENT_UNAVAILABLE/);
  assert.match(suspended.suspendReason!, new RegExp(session)); assert.match(suspended.suspendReason!, /not guessed from the Role/);
  assert.equal((await task(x)).state, "todo", "nothing started");
  assert.equal(await workflow.getTaskAssignment(lead, p, x), null, "no assignment was written for another identity");
  assert.equal((await pool.query("SELECT count(*)::int n FROM runtime_run WHERE project_id=$1 AND task_id=$2", [p, x])).rows[0].n, 0, "no Run, so no preflight failure");
});

test("an entry that cannot start is suspended with its reason and an immediate event, and the next entry moves up; resume puts it back", async () => {
  const x = await newTask("Blocked"), y = await newTask("Next");
  await append(x); await append(y);
  let recipient: string | null = null;
  const blocked = new SessionLinePump({ workflow, credentials: async () => [lead, worker], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
    onError: error => { throw error; }, recipientActorId: async () => recipient });
  await blocked.tick(); await blocked.tick();
  const suspended = await entryOf(x);
  assert.equal(suspended.state, "suspended"); assert.match(suspended.suspendReason!, /^RECIPIENT_UNAVAILABLE/);
  recipient = "worker";
  await blocked.tick(); await blocked.tick();
  assert.equal((await entryOf(y)).state, "starting", "the entry behind it moves up");
  assert.equal((await entryOf(y)).step, "confirm");
  assert.equal((await task(x)).state, "todo", "the suspended Task was not started");
  const events = await workflow.listSessionLineEvents(lead, p, 0, 500, session);
  assert.ok(events.some(e => e.kind === "entry.suspended" && e.detail.level === "immediate" && e.entryId === suspended.id));
  // W5 follow-up: a suspended entry is an immediate notice for the Leader, once; the entry behind it raised none.
  assert.deepEqual((await lineNotices(x)).map(row => [row.kind, row.level]), [["line_entry_suspended", "immediate"]]);
  assert.deepEqual(await lineNotices(y), []);
  assert.equal(await reject({ type: "line.move", projectId: p, operationId: randomUUID(), entryId: (await entryOf(y)).id, expectedVersion: (await entryOf(y)).version, direction: "back" }), "ENTRY_STARTING");
  const again = await entryOf(x);
  await apply({ type: "line.resume", projectId: p, operationId: randomUUID(), entryId: again.id, expectedVersion: again.version, reason: "recipient configured" });
  assert.equal((await entryOf(x)).state, "queued");
});

test("resuming a suspended entry cancels the previous attempt's queued confirmation and the next attempt starts normally", async () => {
  await cleanLine();
  const t = await newTask("Resume with a new attempt");
  await append(t);
  const waiting = makePump();
  await ticks(waiting, 2);
  const first = await entryOf(t);
  assert.equal(first.state, "starting");
  assert.equal(first.step, "confirm");
  const oldMessage = (await pool.query("SELECT state,version,blocked_reason FROM session_message WHERE project_id=$1 AND message_id=$2",
    [p, first.messageId])).rows[0]!;
  assert.equal(oldMessage.state, "queued");
  await apply({ type: "line.suspend", projectId: p, operationId: randomUUID(), entryId: first.id, expectedVersion: first.version,
    code: "TEST_SUSPEND", reason: "pause this attempt" });
  const suspended = await entryOf(t);
  await apply({ type: "line.resume", projectId: p, operationId: randomUUID(), entryId: suspended.id, expectedVersion: suspended.version,
    reason: "try a new attempt" });
  const cancelled = (await pool.query("SELECT state,blocked_reason FROM session_message WHERE project_id=$1 AND message_id=$2",
    [p, first.messageId])).rows[0]!;
  assert.equal(cancelled.state, "cancelled");
  assert.match(cancelled.blocked_reason, /SESSION_LINE_ATTEMPT_SUPERSEDED/);
  await ticks(waiting, 2);
  const second = await entryOf(t);
  assert.equal(second.attempt, 2);
  assert.notEqual(second.messageId, first.messageId);
  const newMessage = (await pool.query("SELECT state FROM session_message WHERE project_id=$1 AND message_id=$2",
    [p, second.messageId])).rows[0]!;
  assert.equal(newMessage.state, "queued");
  await confirmTask(t);
  await ticks(waiting, 3);
  assert.equal((await entryOf(t)).state, "started");
  assert.equal((await runsOf(t)).length, 1);
  await finishRun((await runsOf(t))[0]!.id);
  await ticks(waiting, 2);
});

test("an older queued message goes first; a Task is queued in one place only; a plain acknowledgement is unchanged", async () => {
  for (const left of await entries()) await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: left.id, expectedVersion: left.version, reason: "cleanup" });
  const other = await newTask("Other");
  const entry = await append(other);
  assert.ok(entry.entityId);
  await assert.rejects(pool.query(`INSERT INTO session_line_entry(project_id,entry_id,session_id,task_id,position,state,source,source_actor_id,version,appended_at,updated_at)
    VALUES($1,$2,$3,$4,99,'queued','leader','lead',1,now(),now())`, [p, randomUUID(), session, other]), /session_line_entry_task_live/, "the database refuses a second live entry");
  // The Session serves whichever arrived first: with an older message still queued the entry stays queued.
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'lead','an earlier question','queued',1,now()-interval '1 hour',now()-interval '1 hour')`, [p, randomUUID(), randomUUID(), session]);
  const fair = makePump();
  await fair.tick(); await fair.tick();
  assert.equal((await entryOf(other)).state, "queued", "an older message is served first");
  await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='queued'", [p, session]);
  await fair.tick();
  assert.equal((await entryOf(other)).state, "starting");
  const plain = await newTask("Plain ack");
  await apply({ type: "task.assignment.set", projectId: p, operationId: randomUUID(), taskId: plain, expectedTaskVersion: 1,
    target: { kind: "owned", sessionId: session }, recipientActorId: "worker", expectedVersion: 0, reason: "direct" });
  await apply({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId: plain, expectedVersion: 1, expectedTaskVersion: 1, evidence: "read" }, worker);
  assert.equal((await workflow.getTaskAssignment(lead, p, plain))!.state, "accepted", "an acknowledgement without a verdict is unchanged");
  assert.equal(await reject({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId: plain, expectedVersion: 2, expectedTaskVersion: 1,
    evidence: "read", verdict: "confirm", plan: "x", expectedRevisionId: randomUUID() }, worker), "ALREADY_ACCEPTED");
});

// ---- review 7851a79c -------------------------------------------------------------------------------------------------------------
const cleanLine = async () => {
  for (const left of await entries()) await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: left.id, expectedVersion: left.version, reason: "cleanup" });
  // Requests of removed entries and other test messages are never delivered here: cancel them so they do not count as older work.
  for (const queued of (await pool.query("SELECT message_id,version FROM session_message WHERE project_id=$1 AND session_id=$2 AND state='queued'", [p, session])).rows)
    await apply({ type: "session.message.cancel", projectId: p, operationId: randomUUID(), messageId: queued.message_id, expectedVersion: queued.version, reason: "cleanup" });
};
const edit = async (taskId: string) => {
  const t = await task(taskId);
  await apply({ type: "task.update", projectId: p, operationId: randomUUID(), taskId, expectedVersion: t.version, title: t.title, content: `${t.title} edited`, acceptance: t.acceptance, owner: t.owner, reason: "edit" });
};
const makePump = (over: Partial<SessionLinePumpDeps> = {}, exec?: (real: WorkflowService["execute"], command: Parameters<WorkflowService["execute"]>[1]) => ReturnType<WorkflowService["execute"]> | null) => {
  const wf = exec ? new Proxy(workflow, { get: (target, key) => key === "execute"
    ? (principal: Principal, command: Parameters<WorkflowService["execute"]>[1]) => exec(target.execute.bind(target), command) ?? target.execute(principal, command)
    : (target as never)[key] }) as WorkflowService : workflow;
  return new SessionLinePump({ workflow: wf, credentials: async () => [lead, worker], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
    onError: error => { throw error; }, recipientActorId: async () => "worker", retryBackoffMs: () => 0, ...over });
};
const ticks = async (pumpUnderTest: SessionLinePump, n = 6) => { for (let i = 0; i < n; i++) await pumpUnderTest.tick(); };
const confirmTask = async (taskId: string) => {
  const assignment = (await workflow.getTaskAssignment(lead, p, taskId))!;
  const task0 = await task(taskId);
  await apply({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId, expectedVersion: assignment.version,
    expectedTaskVersion: task0.version, evidence: "read", verdict: "confirm", plan: "go", expectedRevisionId: task0.currentRevisionId }, worker);
};
const busyRun = async () => {
  const busy = await newTask("Busy " + randomUUID().slice(0, 4), true);
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", projectId: p, operationId: randomUUID(), runId, taskId: busy, sessionId: session, expectedVersion: (await task(busy)).version, input: "busy" });
  return runId;
};
test("the work board identifies the oldest overdue message only while its Session is idle and ready", async () => {
  await cleanLine();
  const { readWorkBoard } = await import("../src/work-board.ts");
  const boardSession = async () => (await readWorkBoard(pool, p)).sessions.find(s => s.sessionId === session)!;
  const post = async (minutesAgo: number) => {
    const messageId = randomUUID();
    const { rows } = await pool.query(`INSERT INTO session_message
      (project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES ($1,$2,$3,'owned',$4,'lead','waiting','queued',1,now()-make_interval(mins => $5),now())
      RETURNING created_at`, [p, messageId, randomUUID(), session, minutesAgo]);
    return { messageId, queuedAt: rows[0].created_at.toISOString() };
  };
  const runId = await busyRun();
  await post(29);
  const oldest = await post(31);
  assert.deepEqual((await boardSession()).overdueMessage, oldest, "a reserved Run has no active Turn yet");
  await runtime.beginDispatch(p, runId);
  const run = (await uow.read(p, r => r.getRuntimeRun(runId)))!;
  await runtime.bindTurn(p, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: run.operationId });
  assert.equal((await boardSession()).overdueMessage, undefined, "active work accounts for the wait");
  await runtime.recordTurn(p, runId, `turn-${runId}`, "completed", "done", { completedAtUtc: deps.clock.now() });
  const idle = await boardSession();
  assert.equal(idle.queuedMessages, 2);
  assert.deepEqual(idle.overdueMessage, oldest);
  await apply({ type: "session.message.cancel", projectId: p, operationId: randomUUID(), messageId: oldest.messageId,
    expectedVersion: 1, reason: "withdraw oldest message" });
  assert.equal((await boardSession()).overdueMessage, undefined, "the remaining message is younger than 30 minutes");
  await cleanLine();
});

const runsOf = (taskId: string) => uow.read(p, r => r.listRuntimeRuns(taskId));

async function atTime<T>(at: string, use: () => Promise<T>) {
  fixtureTime = at;
  try { return await use(); } finally { fixtureTime = undefined; }
}

async function postQueuedAt(at: string) {
  const messageId = randomUUID();
  await atTime(at, () => apply({ type: "session.message.post", projectId: p, operationId: randomUUID(), messageId,
    target: { kind: "owned", sessionId: session }, content: "Ordinary message" }));
  return messageId;
}

const queueMessages = new SessionMessageService({ ...deps, grantFor: async (message, target) => ({
  projectId: p, sessionId: target.id, senderActorId: message.senderActorId, receiverActorId: worker.actorId,
  receiverRoleId: target.roleId, cwd: target.cwd, enabled: true,
}) });
const pendingForLine = async () => (await queueMessages.pending(p, 100)).filter(item =>
  item.target.kind === "owned" && item.target.sessionId === session).map(item => item.id);

async function dispatchQueuedMessage(messageId: string) {
  assert.ok((await pendingForLine()).includes(messageId), "message candidate from the real ordinary-message query");
  await queueMessages.beginDispatch(p, messageId, randomUUID(), randomUUID(), "a".repeat(64));
  assert.equal((await queueMessages.get(p, messageId)).state, "processing");
}

async function finishQueuedMessage(messageId: string) {
  const id = "turn-" + messageId;
  await queueMessages.bindTurn(p, messageId, { id, status: "inProgress" });
  await queueMessages.settle(p, messageId, { id, status: "completed", completedAtUtc: deps.clock.now() }, null);
}

// ---- an entry that leaves the line takes its undelivered confirmation request with it ----------------------------------------------
const messageRow = async (messageId: string) => (await pool.query(
  "SELECT state,version,blocked_reason FROM session_message WHERE project_id=$1 AND message_id=$2", [p, messageId])).rows[0]!;
const lineEvent = async (entryId: string, kind: string) =>
  (await workflow.listSessionLineEvents(lead, p, 0, 500, session)).filter(e => e.entryId === entryId && e.kind === kind).at(-1)!;
const remove = async (taskId: string) => {
  const entry = await entryOf(taskId);
  await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: entry.id, expectedVersion: entry.version, reason: "not now" });
};
/** An entry at its confirm step; its request is queued and undelivered. */
const askedEntry = async (title: string) => {
  const taskId = await newTask(title);
  await append(taskId);
  await ticks(makePump(), 2);
  const entry = await entryOf(taskId);
  assert.equal(entry.step, "confirm");
  assert.equal((await messageRow(entry.messageId!)).state, "queued");
  return { taskId, entry, messageId: entry.messageId! };
};
/** What line.remove left behind before it cancelled the request: the entry is withdrawn, the message still queued. */
const strand = (entryId: string) => pool.query(`UPDATE session_line_entry SET state='withdrawn',step=NULL,withdrawn_reason='removed: earlier version',
  version=version+1 WHERE project_id=$1 AND entry_id=$2`, [p, entryId]);
/** The real message pump over a scripted native runtime; `started` lists the texts that began a Turn. */
const messagePump = (held: () => boolean = () => false, busy: () => boolean = () => false) => {
  const started: string[] = [], engine = { up: true };
  const runtime = { isReady: () => engine.up, registerBinding: async () => {}, listTurns: async () => ({ data: [], nextCursor: null }),
    listItems: async () => ({ data: [], nextCursor: null }),
    // Busy, it answers as the Codex engine does.
    qualifyConversationThread: async () => busy() ? { available: false, reason: "Owned native Thread is active", fingerprint: null, busy: true }
      : { available: true, reason: "", fingerprint: "a".repeat(64) },
    startConversationTurn: async (_binding: unknown, input: string) => { started.push(input); return { id: `turn-${randomUUID()}`, status: "inProgress" as const }; } };
  const messages = new SessionMessagePump({ service: queueMessages, runtime: () => runtime as never, projects: async () => [p], holdNewStarts: async () => held(),
    canStart: async () => true, canWrite: () => true, pollIntervalMs: 1000, onError: error => { throw error; } });
  return Object.assign(engine, { started, tick: () => messages.tick() });
};
const finishTurn = async (messageId: string) => queueMessages.settle(p, messageId, { id: (await queueMessages.processing(p, messageId))!.nativeTurnId!,
  status: "completed", completedAtUtc: deps.clock.now() }, null);

test("removing a starting entry cancels its undelivered confirmation request, and the Session is never woken for it", async () => {
  await cleanLine();
  const { taskId, entry, messageId } = await askedEntry("Removed before delivery");
  await remove(taskId);
  const cancelled = await messageRow(messageId);
  assert.equal(cancelled.state, "cancelled");
  assert.match(cancelled.blocked_reason, /^SESSION_LINE_ENTRY_WITHDRAWN/);
  assert.deepEqual((await lineEvent(entry.id, "entry.removed")).detail,
    { reason: "not now", cancelledMessage: { messageId, reason: cancelled.blocked_reason } });
  const native = messagePump();
  await native.tick();
  assert.deepEqual(native.started, []);
  // A suspended entry keeps its request until it leaves the line.
  const held = await askedEntry("Suspended, then removed");
  await apply({ type: "line.suspend", projectId: p, operationId: randomUUID(), entryId: held.entry.id, expectedVersion: held.entry.version, code: "TEST_SUSPEND", reason: "pause" });
  assert.equal((await messageRow(held.messageId)).state, "queued");
  await remove(held.taskId);
  assert.equal((await messageRow(held.messageId)).state, "cancelled");
});

test("taking a scheduled entry out of the line cancels its undelivered request too", async () => {
  await cleanLine();
  const { taskId, entry, messageId } = await askedEntry("Scheduled, then withdrawn");
  await pool.query("UPDATE session_line_entry SET source='schedule',schedule_id=$3 WHERE project_id=$1 AND entry_id=$2", [p, entry.id, randomUUID()]);
  await apply({ type: "schedule.directEntry.withdraw", projectId: p, operationId: randomUUID(), entryId: entry.id, expectedVersion: entry.version,
    choice: "cancel", reason: "not needed" });
  assert.equal((await entryOf(taskId)).state, "withdrawn");
  assert.equal((await messageRow(messageId)).state, "cancelled");
});

test("a returned entry's request that never left the queue is cancelled with it", async () => {
  await cleanLine();
  const { taskId, entry, messageId } = await askedEntry("Returned before delivery");
  const assignment = (await workflow.getTaskAssignment(lead, p, taskId))!, current = await task(taskId);
  await apply({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId, expectedVersion: assignment.version,
    expectedTaskVersion: current.version, evidence: "read", verdict: "return", missing: ["the input"], expectedRevisionId: current.currentRevisionId }, worker);
  await makePump().tick();
  assert.equal((await entryOf(taskId)).state, "withdrawn");
  assert.equal((await messageRow(messageId)).state, "cancelled");
  assert.equal(((await lineEvent(entry.id, "entry.returned")).detail.cancelledMessage as { messageId: string }).messageId, messageId);
});

test("removing an entry leaves a request that was already delivered alone", async () => {
  await cleanLine();
  const { taskId, entry, messageId } = await askedEntry("Removed after delivery");
  const native = messagePump();
  await native.tick();
  assert.equal(native.started.length, 1);
  const delivered = await messageRow(messageId);
  assert.equal(delivered.state, "processing");
  await remove(taskId);
  assert.deepEqual(await messageRow(messageId), delivered);
  assert.equal((await lineEvent(entry.id, "entry.removed")).detail.cancelledMessage, null);
  assert.equal(await queueMessages.cancelWithdrawnLineRequest(p, messageId), false, "the pump's cancellation does not touch it either");
  assert.deepEqual(await messageRow(messageId), delivered);
  await finishTurn(messageId);
});

test("a request an earlier version left queued is cancelled by the message pump after drain, and the next message goes on", async () => {
  await cleanLine();
  const { taskId, entry, messageId } = await askedEntry("Stranded by an earlier version");
  assert.equal(await queueMessages.cancelWithdrawnLineRequest(p, messageId), false, "a live entry's request is kept");
  assert.equal((await messageRow(messageId)).state, "queued");
  await strand(entry.id);
  // An ordinary message about the same Task is not the entry's request.
  const ordinary = randomUUID();
  await apply({ type: "session.message.post", projectId: p, operationId: randomUUID(), messageId: ordinary, target: { kind: "owned", sessionId: session },
    context: { taskId, taskRevisionId: (await task(taskId)).currentRevisionId }, content: "A question about this Task" });
  let draining = true;
  const native = messagePump(() => draining);
  await native.tick();
  assert.equal((await messageRow(messageId)).state, "queued", "drain mode drops nothing");
  draining = false;
  await native.tick(); await native.tick();
  const cancelled = await messageRow(messageId);
  assert.equal(cancelled.state, "cancelled");
  assert.match(cancelled.blocked_reason, /^SESSION_LINE_ENTRY_WITHDRAWN/);
  assert.equal(await queueMessages.processing(p, messageId), null, "no Turn was reserved for it");
  assert.equal((await messageRow(ordinary)).state, "processing");
  assert.equal(native.started.length, 1);
  assert.match(native.started[0]!, /A question about this Task/);
  await finishTurn(ordinary);
});

test("a stranded request of an earlier attempt is recognised once its entry is withdrawn", async () => {
  await cleanLine();
  const { taskId, entry, messageId } = await askedEntry("Two attempts");
  await apply({ type: "line.suspend", projectId: p, operationId: randomUUID(), entryId: entry.id, expectedVersion: entry.version, code: "TEST_SUSPEND", reason: "pause" });
  // An earlier version resumed the entry without cancelling the first request.
  await pool.query("UPDATE session_line_entry SET state='queued',suspend_reason=NULL,version=version+1 WHERE project_id=$1 AND entry_id=$2", [p, entry.id]);
  await ticks(makePump(), 2);
  const second = await entryOf(taskId);
  assert.equal(second.attempt, 2);
  assert.notEqual(second.messageId, messageId);
  await remove(taskId);
  assert.equal((await messageRow(second.messageId!)).state, "cancelled");
  assert.equal((await messageRow(messageId)).state, "queued", "the entry names only its last request");
  const native = messagePump();
  await native.tick();
  assert.equal((await messageRow(messageId)).state, "cancelled");
  assert.deepEqual(native.started, []);
});

for (const direction of ["forward", "back"] as const) {
  test(`an ordinary message between two entries goes first after a line entry moves ${direction}`, async () => {
    await cleanLine();
    try {
      const first = await newTask("Earlier entry"), second = await newTask("Later entry");
      await atTime("2026-12-14T08:43:16Z", () => append(first));
      const message = await postQueuedAt("2026-12-14T08:44:04Z");
      await atTime("2026-12-14T08:46:10Z", () => append(second));
      const moved = await entryOf(direction === "forward" ? second : first);
      await apply({ type: "line.move", projectId: p, operationId: randomUUID(),
        entryId: moved.id, expectedVersion: moved.version, direction });
      assert.deepEqual((await entries()).map(item => item.taskId), [second, first]);

      const line = makePump({ messageBusy: (projectId, sessionId) => queueMessages.isBusy(projectId, sessionId) });
      await line.tick();
      assert.deepEqual((await entries()).map(item => item.state), ["queued", "queued"]);
      await dispatchQueuedMessage(message);
      await line.tick();
      assert.equal((await entryOf(second)).state, "queued", "an in-flight message occupies the Session");
      await finishQueuedMessage(message);
      await line.tick();
      assert.equal((await entryOf(second)).state, "starting", "the actual head starts after the message");
      assert.equal((await entryOf(first)).state, "queued");
    } finally {
      await cleanLine();
    }
  });
}

test("two ordinary messages around one entry dispatch in message, entry, message order", async () => {
  await cleanLine();
  try {
    const first = await postQueuedAt("2026-12-14T08:44:04Z");
    const taskId = await newTask("Between ordinary messages");
    await atTime("2026-12-14T08:45:00Z", () => append(taskId));
    const second = await postQueuedAt("2026-12-14T08:46:10Z");
    const line = makePump({ messageBusy: (projectId, sessionId) => queueMessages.isBusy(projectId, sessionId) });
    await line.tick();
    assert.equal((await entryOf(taskId)).state, "queued");
    assert.deepEqual(await pendingForLine(), [first]);
    await dispatchQueuedMessage(first);
    await finishQueuedMessage(first);
    await ticks(line, 2);
    const head = await entryOf(taskId);
    assert.equal(head.state, "starting");
    assert.deepEqual(await pendingForLine(), [head.messageId], "only the head's confirmation may pass a starting entry");
    await confirmTask(taskId);
    await ticks(line);
    const started = await entryOf(taskId);
    assert.equal(started.state, "started");
    assert.ok(started.runId);
    await finishRun(started.runId);
    if (head.messageId) {
      const own = await queueMessages.get(p, head.messageId);
      await apply({ type: "session.message.cancel", projectId: p, operationId: randomUUID(),
        messageId: own.id, expectedVersion: own.version, reason: "confirmation already supplied by the fixture" });
    }
    await dispatchQueuedMessage(second);
    await finishQueuedMessage(second);
  } finally {
    await cleanLine();
  }
});

test("review 1: a refusal that only meant wait is retried under fresh ids and the entry starts", async () => {
  await cleanLine();
  const t = await newTask("Retry me"); await append(t);
  let blocked: string | null = null;
  // The first reserve meets a Session that became busy a moment earlier: a real, journalled SESSION_BUSY.
  const pumpUnderTest = makePump({}, (real, command) => {
    if (command.type === "runtime.run.reserve" && command.taskId === t && !blocked) {
      return (async () => { blocked = await busyRun(); return real(lead, command); })();
    }
    return null;
  });
  await ticks(pumpUnderTest, 3);
  await confirmTask(t);
  await ticks(pumpUnderTest, 2);
  assert.ok(blocked, "the busy Run was created right before the reserve");
  let entry = await entryOf(t);
  assert.equal(entry.state, "starting"); assert.equal(entry.stepTry, 1, "the refusal was retried, not replayed");
  assert.ok((await eventKinds()).includes("entry.retried"));
  await finishRun(blocked!);
  await ticks(pumpUnderTest, 4);
  entry = await entryOf(t);
  assert.equal(entry.state, "started", JSON.stringify(entry));
  assert.equal((await runsOf(t)).length, 1);
  await finishRun((await runsOf(t))[0]!.id); await ticks(pumpUnderTest, 2);
});

test("review 2: a Run that already exists is recorded, never reserved twice", async () => {
  await cleanLine();
  const t = await newTask("One Run only"); await append(t);
  let lost = false;
  const pumpUnderTest = makePump({}, (_real, command) => {
    if (command.type === "line.started" && !lost) { lost = true; return Promise.resolve({ status: "rejected", operationId: command.operationId, code: "VERSION_CONFLICT", message: "lost reply" }); }
    return null;
  });
  await ticks(pumpUnderTest, 3);
  await confirmTask(t);
  await ticks(pumpUnderTest, 6);
  assert.ok(lost);
  assert.equal((await entryOf(t)).state, "started");
  assert.equal((await runsOf(t)).length, 1, "exactly one Run");
  await finishRun((await runsOf(t))[0]!.id); await ticks(pumpUnderTest, 2);
});

test("review 3, 4, 5: a stale confirmation, a plain acknowledgement, a failed request and a missing answer; the start step can leave", async () => {
  await cleanLine();
  // 4a: a plain acknowledgement while the confirmation is awaited is refused.
  const a = await newTask("Awaiting"); await append(a);
  const wait = makePump();
  await ticks(wait, 2);
  const assignment = (await workflow.getTaskAssignment(lead, p, a))!;
  assert.equal(await reject({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId: a, expectedVersion: assignment.version,
    expectedTaskVersion: (await task(a)).version, evidence: "ok" }, worker), "CONFIRMATION_VERDICT_REQUIRED");
  // 4b: no answer in time suspends the entry.
  // The request has reached the Session (it left the queue) and nobody answers: the answer period runs out.
  const delivered = (over: Record<string, unknown>) => new Proxy(workflow, { get: (target, key) => key === "getSessionMessageRecord"
    ? async (...args: unknown[]) => { const record = await (target.getSessionMessageRecord as (...a: unknown[]) => Promise<Record<string, unknown> | null>)(...args);
      return record ? { ...record, ...over } : record; }
    : (target as never)[key] }) as WorkflowService;
  const deliveredNow = new Date().toISOString();
  const late = makePump({ workflow: delivered({ state: "processing", updatedAt: deliveredNow }), now: () => Date.now() + 2 * 60 * 60 * 1000, confirmationTimeoutMs: 60 * 60 * 1000 });
  await ticks(late, 2);
  assert.match((await entryOf(a)).suspendReason!, /^CONFIRMATION_TIMEOUT/);
  // 4c: a request that failed suspends it.
  await cleanLine();
  const b = await newTask("Undelivered"); await append(b);
  await ticks(wait, 2);
  const requestId = (await entryOf(b)).messageId!;
  const request = (await pool.query("SELECT version FROM session_message WHERE message_id=$1", [requestId])).rows[0];
  await apply({ type: "session.message.cancel", projectId: p, operationId: randomUUID(), messageId: requestId, expectedVersion: request.version, reason: "never delivered" });
  await ticks(wait, 2);
  assert.match((await entryOf(b)).suspendReason!, /^MESSAGE_UNDELIVERED/);
  // 3: the Task changed after the confirmation: the guard and the pump both refuse to start it.
  await cleanLine();
  const c = await newTask("Changed after confirm"); await append(c);
  await ticks(wait, 2); await confirmTask(c);
  const hold = await busyRun();
  await ticks(wait, 2);
  assert.equal((await entryOf(c)).step, "start", "waiting at the start step while the Session is busy");
  // 5: the start step can leave while no Run was reserved for it.
  const atStart = await entryOf(c);
  const before = await task(c);
  await edit(c);
  const changed = await task(c);
  assert.notEqual(changed.currentRevisionId, before.currentRevisionId);
  await finishRun(hold);
  await ticks(wait, 3);
  const after = await entryOf(c);
  assert.equal(after.state, "suspended"); assert.match(after.suspendReason!, /^CONFIRMATION_STALE/); assert.equal((await task(c)).state, "todo");
  assert.ok(atStart.step === "start");
  await cleanLine();
  const d = await newTask("Leaves at start"); await append(d);
  await ticks(wait, 2); await confirmTask(d);
  const hold2 = await busyRun();
  await ticks(wait, 2);
  const stuck = await entryOf(d); assert.equal(stuck.step, "start");
  await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: stuck.id, expectedVersion: stuck.version, reason: "no longer wanted" });
  assert.equal((await entryOf(d)).state, "withdrawn");
  await finishRun(hold2);
});

test("review 8: a pending basis review suspends the head and the next entry moves up", async () => {
  await cleanLine();
  const bad = await newTask("Basis pending"), good = await newTask("Fine");
  await append(bad); await append(good);
  const pumpUnderTest = makePump();
  const old = (await pool.query("SELECT content_revision_id FROM task WHERE task_id=$1", [bad])).rows[0];
  await edit(bad);
  const row = (await pool.query("SELECT content_document_id,content_revision_id,current_revision_id FROM task WHERE task_id=$1", [bad])).rows[0];
  await pool.query(`INSERT INTO impact_review(project_id,impact_id,task_id,task_revision_id,document_id,from_revision_id,to_revision_id,state,created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'pending',now())`, [p, randomUUID(), bad, row.current_revision_id, row.content_document_id, old.content_revision_id, row.content_revision_id]);
  await ticks(pumpUnderTest, 2);
  await confirmTask(bad);
  await ticks(pumpUnderTest, 4);
  const suspended = await entryOf(bad);
  assert.equal(suspended.state, "suspended"); assert.match(suspended.suspendReason!, /^PENDING_BASIS_REVIEW/);
  assert.equal((await task(bad)).state, "todo");
  assert.ok((await workflow.listSessionLineEvents(lead, p, 0, 500, session)).some(e => e.kind === "entry.suspended" && e.entryId === suspended.id && e.detail.level === "immediate"));
  assert.notEqual((await entryOf(good)).state, "queued", "the entry behind it moved up");
  await cleanLine();
});

test("L1, L2, L4, L6 and fairness: exemptions only in their step, no swap with a starting entry, line version, older message, message pump yields", async () => {
  await cleanLine();
  const first = await newTask("First"), second = await newTask("Second"); await append(first); await append(second);
  const versionBefore = (await workflow.listSessionLines(lead, p))[0]!.version;
  const wait = makePump();
  await ticks(wait, 2);
  const head = await entryOf(first);
  assert.equal(head.step, "confirm");
  assert.ok((await workflow.listSessionLines(lead, p))[0]!.version > versionBefore, "the line version follows its entries");
  // L1: the start operation is not an exemption while the entry is at the confirm step.
  assert.equal(await reject({ type: "task.start", projectId: p, operationId: head.startOperationId!, taskId: first, expectedVersion: (await task(first)).version, reason: "early" }), "QUEUED_IN_SESSION_LINE");
  // L2: the waiting entry cannot be moved past the starting one.
  const behind = await entryOf(second);
  assert.equal(await reject({ type: "line.move", projectId: p, operationId: randomUUID(), entryId: behind.id, expectedVersion: behind.version, direction: "forward" }), "LINE_END");
  // Fairness: the message pump leaves a message newer than a waiting entry; the entry's own request is exempt.
  const client = await pool.connect();
  try {
    const messages = new PgSessionMessages(client, p);
    const pending = (await messages.listPendingSessionMessages(50)).map(m => m.id);
    assert.ok(pending.includes(head.messageId!), "the confirmation request itself is delivered");
    const newer = randomUUID();
    await client.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'lead','a later question','queued',1,now()+interval '1 minute',now()+interval '1 minute')`, [p, newer, randomUUID(), session]);
    assert.ok(!(await messages.listPendingSessionMessages(50)).some(m => m.id === newer), "an entry appended before the message goes first");
    // L6: a message queued before an entry was appended makes the line wait (real query, not a stub).
    assert.equal(await workflow.hasOlderQueuedMessage(lead, p, session, new Date(Date.now() + 2 * 60 * 1000).toISOString()), true);
    assert.equal(await workflow.hasOlderQueuedMessage(lead, p, session, new Date(Date.now() - 60 * 60 * 1000).toISOString()), false);
    await client.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE message_id=$1", [newer]);
  } finally { client.release(); }
  await cleanLine();
});

test("review 6: the capacity view separates a busy Session from queued line items, and the line's own assignment is not unfinished work", async () => {
  await cleanLine();
  const relay = new AcceptanceRelayService({ pool, workflow, messages: {} as never, principals: async () => [lead], canWrite: () => true,
    leaderSession: async () => null, qualify: async () => null, capabilities: async () => [] });
  const view = async () => ((await relay.capacity(lead, p)) as Array<Record<string, unknown>>).find(row => row.sessionId === session)!;
  const base = await view();   // earlier tests leave an accepted assignment behind; it is the baseline
  const queued = await newTask("Queued only"), second = await newTask("Second queued");
  await append(queued); await append(second);
  let row = await view();
  assert.equal(row.lineQueued, 2); assert.equal(row.lineStarting, 0);
  assert.equal(row.persistedWorkIdle, base.persistedWorkIdle, "items waiting in the line do not change whether the Session is available");
  assert.equal(row.openAssignments, base.openAssignments); assert.equal(row.queueEntries, base.queueEntries);
  const start = makePump();
  await ticks(start, 2);
  row = await view();
  assert.equal(row.lineStarting, 1, "the entry being started is the Session's occupation");
  assert.equal(row.lineQueued, 1);
  assert.equal(row.openAssignments, base.openAssignments, "the assignment the line wrote before the Task started is not an unfinished arrangement");
  assert.equal(row.persistedWorkIdle, false);
  await cleanLine();
});

// ---- follow-up: retry cap, temporary blocks, confirmation re-check, pump read scope ------------------------------------------------
const refuseReserve = (code: string, log: string[] = []) => (_real: WorkflowService["execute"], command: Parameters<WorkflowService["execute"]>[1]) => {
  if (command.type !== "runtime.run.reserve") return null;
  log.push(code);
  return Promise.resolve({ status: "rejected" as const, code, message: `${code} (test)` }) as ReturnType<WorkflowService["execute"]>;
};
const countKind = async (kind: string, taskId: string) =>
  (await workflow.listSessionLineEvents(lead, p, 0, 500, session)).filter(e => e.kind === kind && (e as { taskId?: string }).taskId !== "other" && JSON.stringify(e).includes(taskId)).length;
/** Drive an entry to its start step: appended, requested, confirmed. */
const toStartStep = async (title: string, pumpUnderTest: SessionLinePump, startTask = false) => {
  const t = await newTask(title, startTask); await append(t);
  await ticks(pumpUnderTest, 2); await confirmTask(t); await ticks(pumpUnderTest, 1);
  assert.equal((await entryOf(t)).step, "start");
  return t;
};

test("follow-up 1a: a blocked recovery gate suspends the entry once, with no retry", async () => {
  await cleanLine();
  const log: string[] = [];
  const blocked = makePump({}, refuseReserve("RECOVERY_BLOCKED", log));
  const t = await toStartStep("Gate blocked", blocked);
  await ticks(blocked, 6);
  const entry = await entryOf(t);
  assert.equal(entry.state, "suspended"); assert.match(entry.suspendReason!, /^RECOVERY_BLOCKED/);
  assert.equal(log.length, 1, "the refused reserve was sent once");
  assert.equal(entry.stepTry, 0);
  assert.equal(await countKind("entry.retried", t), 0, "no entry.retried event");
  assert.equal(await countKind("entry.suspended", t), 1, "one immediate-level suspension");
});

test("follow-up 1b: a retryable refusal is retried within the cap, then the entry is suspended with the reason", async () => {
  await cleanLine();
  const log: string[] = [];
  const capped = makePump({ maxStepRetries: 3 }, refuseReserve("SESSION_BUSY", log));
  const t = await toStartStep("Busy forever", capped);
  await ticks(capped, 12);
  const entry = await entryOf(t);
  assert.equal(entry.state, "suspended"); assert.match(entry.suspendReason!, /^RETRY_LIMIT: .*SESSION_BUSY/);
  assert.equal(entry.stepTry, 3);
  assert.equal(await countKind("entry.retried", t), 3, "exactly the cap of retries were written");
  assert.equal(log.length, 4, "the first try plus three retries");
  const suspended = (await workflow.listSessionLineEvents(lead, p, 0, 500, session)).filter(e => e.kind === "entry.suspended" && JSON.stringify(e).includes(t));
  assert.equal(suspended.length, 1); assert.match(JSON.stringify(suspended[0]), /immediate/);
  await ticks(capped, 3);
  assert.equal(log.length, 4, "a suspended entry sends nothing more");
});

test("follow-up 1c: retries back off instead of repeating on every poll", async () => {
  await cleanLine();
  const log: string[] = [];
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const slow = makePump({ retryBackoffMs: n => 300 * n, maxStepRetries: 9 }, refuseReserve("SESSION_BUSY", log));
  const t = await toStartStep("Backoff", slow);
  await ticks(slow, 6); // polled six times at once: the first refusal is written, then nothing until the backoff passes
  assert.equal(log.length, 1); assert.equal((await entryOf(t)).stepTry, 1);
  await sleep(350); await ticks(slow, 1); assert.equal(log.length, 2); assert.equal((await entryOf(t)).stepTry, 2);
  await sleep(350); await ticks(slow, 3); assert.equal(log.length, 2, "the second backoff (600 ms) is longer than the first");
  await sleep(300); await ticks(slow, 1); assert.equal(log.length, 3);
  assert.equal(await countKind("entry.retried", t), 3, "one retry per refusal, none per poll");
});

test("confirmation timers: waiting behind other input does not use the answer period; it has its own longer limit and reason", async () => {
  await cleanLine();
  const t = await newTask("Busy session"); await append(t);
  await ticks(makePump(), 2);
  const hour = 60 * 60 * 1000;
  const view = (over: Record<string, unknown>) => new Proxy(workflow, { get: (target, key) => key === "getSessionMessageRecord"
    ? async (...args: unknown[]) => { const record = await (target.getSessionMessageRecord as (...a: unknown[]) => Promise<Record<string, unknown> | null>)(...args);
      return record ? { ...record, ...over } : record; }
    : (target as never)[key] }) as WorkflowService;
  const parked = { state: "queued", blockedReason: "SESSION_INPUT_BUSY: another native send owns this Session" };
  // 1: queued behind another input for longer than the answer period: still waiting.
  await ticks(makePump({ workflow: view(parked), now: () => Date.now() + 2 * hour, confirmationTimeoutMs: hour, confirmationDeliveryTimeoutMs: 6 * hour }), 3);
  assert.equal((await entryOf(t)).state, "starting", "not suspended while undelivered");
  // 1 (continued): it is delivered late; the answer period counts from delivery, not from the request.
  const deliveredAt = new Date(Date.now() + 2 * hour).toISOString();
  await ticks(makePump({ workflow: view({ state: "processing", updatedAt: deliveredAt }), now: () => Date.now() + 2 * hour + 30 * 1000, confirmationTimeoutMs: hour }), 3);
  assert.equal((await entryOf(t)).state, "starting", "30 seconds after delivery is not late");
  // 3: undelivered past the longer limit: suspended with its own reason.
  await ticks(makePump({ workflow: view(parked), now: () => Date.now() + 7 * hour, confirmationTimeoutMs: hour, confirmationDeliveryTimeoutMs: 6 * hour }), 3);
  const e = await entryOf(t);
  assert.equal(e.state, "suspended"); assert.match(e.suspendReason!, /^CONFIRMATION_NOT_DELIVERED/);
  await cleanLine();
});

test("follow-up 2: SESSION_INPUT_BUSY on the confirmation request keeps the entry waiting; any other reason suspends", async () => {
  await cleanLine();
  const wait = makePump();
  const t = await newTask("Parked request"); await append(t);
  await ticks(wait, 2);
  const requestId = (await entryOf(t)).messageId!;
  // The message pump records blockedReason on the message; the pump under test sees the record with it (a message cannot be edited in place).
  let reason: string | null = null;
  const seesBlock = new Proxy(workflow, { get: (target, key) => key === "getSessionMessageRecord"
    ? async (...args: unknown[]) => { const record = await (target.getSessionMessageRecord as (...a: unknown[]) => Promise<Record<string, unknown> | null>)(...args);
      return record && reason ? { ...record, blockedReason: reason } : record; }
    : (target as never)[key] }) as WorkflowService;
  const parked = makePump({ workflow: seesBlock });
  reason = "SESSION_INPUT_BUSY: another native send owns this Session";
  await ticks(parked, 3);
  assert.equal((await entryOf(t)).state, "starting", "waiting, not suspended");
  assert.equal(requestId, (await entryOf(t)).messageId);
  reason = null;
  await confirmTask(t); await ticks(wait, 6);
  const started = await entryOf(t);
  assert.equal(started.state, "started", JSON.stringify(started));
  await finishRun((await runsOf(t))[0]!.id); await ticks(wait, 2);
  await cleanLine();
  const u = await newTask("Other block"); await append(u);
  await ticks(wait, 2);
  reason = "GRANT_MISSING: no grant";
  await ticks(parked, 2);
  const other = await entryOf(u);
  assert.equal(other.state, "suspended"); assert.match(other.suspendReason!, /^MESSAGE_UNDELIVERED: .*GRANT_MISSING/);
});

// ---- a release: the instance winds down, then goes on -------------------------------------------------------------------------------
test("an entry whose turn comes while the instance winds down waits with its request, and goes on by itself afterwards", async () => {
  await cleanLine();
  let draining = true;
  const native = messagePump(() => draining), line = makePump();
  const { taskId, messageId } = await askedEntry("Its turn came during a release");
  await native.tick();
  assert.match((await messageRow(messageId)).blocked_reason, /^DRAINING:/);
  await ticks(line, 3);
  const held = await entryOf(taskId);
  assert.deepEqual([held.state, held.suspendReason], ["starting", null], "nobody has to resume it");
  draining = false;
  await native.tick();
  assert.equal((await messageRow(messageId)).state, "processing");
  await confirmTask(taskId); await finishTurn(messageId); await ticks(line);
  assert.equal((await entryOf(taskId)).state, "started");
  assert.equal(native.started.length, 1, "asked once");
  await finishRun((await runsOf(taskId))[0]!.id); await ticks(line, 2);
});

test("what was said before an entry goes before it, also when both waited for the instance to go on", async () => {
  await cleanLine();
  let draining = true;
  const native = messagePump(() => draining), line = makePump({ messageBusy: (projectId, sessionId) => queueMessages.isBusy(projectId, sessionId) });
  const said = await postQueuedAt("2026-12-14T08:43:16Z"), taskId = await newTask("Arranged after it");
  await atTime("2026-12-14T08:44:04Z", () => append(taskId));
  await native.tick();
  assert.match((await messageRow(said)).blocked_reason, /^DRAINING:/);
  await ticks(line, 2);
  assert.equal((await entryOf(taskId)).state, "queued");
  draining = false;
  // The line looks first after the release: the words still carry the reason they waited for.
  await line.tick();
  assert.equal((await entryOf(taskId)).state, "queued");
  await native.tick();
  assert.equal((await messageRow(said)).state, "processing");
  await finishTurn(said); await line.tick();
  assert.equal((await entryOf(taskId)).state, "starting");
  await cleanLine();
});

test("an entry does not wait behind words that need somebody, nor behind words whose interjection is not known", async () => {
  await cleanLine();
  const said = await postQueuedAt("2026-12-14T08:43:16Z"), taskId = await newTask("Goes past them");
  await atTime("2026-12-14T08:44:04Z", () => append(taskId));
  const line = makePump({ messageBusy: (projectId, sessionId) => queueMessages.isBusy(projectId, sessionId) });
  const older = () => workflow.hasOlderQueuedMessage(lead, p, session, "2026-12-14T08:44:04Z");
  for (const [reason, waits] of [["DRAINING: later", true], ["MESSAGE_GRANT_MISSING: no grant", false], ["DRAINING: later", true]] as const) {
    await queueMessages.noteBlocked(p, said, reason);
    assert.equal(await older(), waits, reason);
  }
  await pool.query(`INSERT INTO session_direct_input(project_id,session_id,input_id,operation_id,actor_id,content,mode,source_kind,source_id,expected_turn_id,from_message_id,state,version,created_at,updated_at)
    VALUES($1,$2,$3,$4,'lead','said','steer','message',$5,'turn-gone',$6,'unknown',1,now(),now())`, [p, session, randomUUID(), randomUUID(), randomUUID(), said]);
  assert.equal(await older(), false);
  await line.tick();
  assert.equal((await entryOf(taskId)).state, "starting");
  await cleanLine();
});

test("nobody is told of an idle Session with work in its queue while the instance winds down, nor in the first minutes after", async () => {
  await cleanLine();
  const taskId = await newTask("Waits for the release");
  await append(taskId);
  const told = async () => (await pool.query("SELECT 1 FROM session_stall_incident WHERE project_id=$1 AND session_id=$2 AND cause='idle_queue' AND resolved_at IS NULL", [p, session])).rowCount;
  const inTenMinutes = new Date(Date.now() + 600_000);
  const drain = (state: string, at: number) => pool.query("UPDATE instance_drain SET state=$1,version=version+1,changed_at=$2", [state, new Date(inTenMinutes.getTime() - at * 60_000)]);
  try {
    for (const [state, minutesAgo, count] of [["draining", 9, 0], ["active", 1, 0], ["active", 6, 1]] as const) {
      await drain(state, minutesAgo);
      await refreshSessionStalls(pool, 30, null, inTenMinutes);
      assert.equal(await told(), count, `${state}, ${minutesAgo} minutes ago`);
    }
  } finally { await pool.query("UPDATE instance_drain SET state='active',version=1"); }
  await cleanLine();
});

for (const code of ["RUNTIME_NOT_READY", "NATIVE_STARTS_UNAVAILABLE", "PROVIDER_HELD", "SESSION_BUSY"])
  test(`an entry waits while its request does for ${code}, which is over by itself`, async () => {
    await cleanLine();
    const { taskId, messageId } = await askedEntry(`Waits for ${code}`);
    await queueMessages.noteBlocked(p, messageId, `${code}: later`);
    assert.equal((await messageRow(messageId)).blocked_reason, `${code}: later`);
    await ticks(makePump(), 2);
    assert.equal((await entryOf(taskId)).state, "starting");
    await cleanLine();
  });

test("an engine that is still busy keeps the order: what was said first goes first, and an entry whose request meets it waits", async () => {
  await cleanLine();
  let busy = true;
  const native = messagePump(undefined, () => busy), line = makePump({ messageBusy: (projectId, sessionId) => queueMessages.isBusy(projectId, sessionId) });
  const said = await postQueuedAt("2026-12-14T08:43:16Z"), taskId = await newTask("Arranged while it was busy");
  await atTime("2026-12-14T08:44:04Z", () => append(taskId));
  await native.tick();
  assert.match((await messageRow(said)).blocked_reason, /^SESSION_BUSY: 会话正在处理另一项工作/);
  await ticks(line, 2);
  assert.equal((await entryOf(taskId)).state, "queued", "the words were said before it");
  busy = false;
  await native.tick(); await finishTurn(said); await line.tick();
  // Now its own request meets a busy engine.
  busy = true;
  await line.tick(); await native.tick();
  const { messageId } = await entryOf(taskId);
  assert.match((await messageRow(messageId!)).blocked_reason, /^SESSION_BUSY:/);
  await ticks(line, 2);
  assert.equal((await entryOf(taskId)).state, "starting");
  // The engine goes away meanwhile: that is what is waited for now, and what is said.
  native.up = false;
  await native.tick();
  assert.match((await messageRow(messageId!)).blocked_reason, /^RUNTIME_NOT_READY:/);
  native.up = true; busy = false;
  await native.tick();
  assert.equal((await messageRow(messageId!)).state, "processing");
  await finishTurn(messageId!); await cleanLine();
});

test("the time its provider is paused or the instance winds down does not count towards the delivery limit, and nothing else is left out", async () => {
  const hour = 3_600_000, start = Date.now() - 100 * hour, at = (hours: number) => new Date(start + hours * hour);
  const look = (hours: number) => ticks(makePump({ now: () => at(hours).getTime() }), 1);
  const provider = (await pool.query("SELECT runtime_provider FROM runtime_session WHERE project_id=$1 AND session_id=$2", [p, session])).rows[0].runtime_provider;
  const hold = (which: string, from: number, to: number | null) => pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,opened_at,released_at,released_by,version)
    VALUES($1,$2,$3,$4,'quota_exhausted','spent',$5,$6,$7,1)`, [p, randomUUID(), which, to === null ? "held" : "released", at(from), to === null ? null : at(to), to === null ? null : "test"]);
  let version = 1000;
  const drained = async (from: number, to: number) => { for (const [action, hours] of [["start", from], ["release", to]] as const)
    await pool.query("INSERT INTO instance_drain_event(event_id,action,version,actor_id,reason,at) VALUES($1,$2,$3,'test','a release',$4)", [randomUUID(), action, version++, at(hours)]); };
  /** The entry has asked at hour 0; still waiting at the first hour, stopped at the second. */
  const waits = async (name: string, pause: () => Promise<unknown>, still: number[], stopped: number | null) => {
    await cleanLine();
    const { taskId, entry } = await askedEntry(name);
    await pool.query("UPDATE session_line_entry SET updated_at=$3,version=version+1 WHERE project_id=$1 AND entry_id=$2", [p, entry.id, at(0)]);
    try {
      await pause();
      for (const hours of still) { await look(hours); assert.equal((await entryOf(taskId)).state, "starting", `${name}: hour ${hours}`); }
      if (stopped === null) return;
      await look(stopped);
      assert.match((await entryOf(taskId)).suspendReason!, /^CONFIRMATION_NOT_DELIVERED: .*behind the Session's other input/, `${name}: hour ${stopped}`);
    } finally { await pool.query("DELETE FROM runtime_provider_hold WHERE project_id=$1 AND reason='spent'", [p]); }
  };
  await waits("another provider", () => hold(provider === "codex" ? "claude" : "codex", 1, 31), [5], 7);
  await waits("still paused", () => hold(provider, 1, null), [5, 90], null);
  await waits("paused for 30 hours, twice at once", () => hold(provider, 1, 31).then(() => hold(provider, 2, 30)), [29, 35], 37);
  // Last: what is written of a release stays. Two of an hour each, so the limit is only that much later.
  await waits("two releases", () => drained(1, 2).then(() => drained(4, 5)), [7.9], 8.1);
  await cleanLine();
});

test("a request that waited too long for something else than the Session's work says for what", async () => {
  await cleanLine();
  const { taskId, messageId } = await askedEntry("Stopped for a day");
  await queueMessages.noteBlocked(p, messageId, "RECOVERY_BLOCKED: 会话停住了，要放行。");
  await ticks(makePump({ now: () => Date.now() + 7 * 3_600_000 }), 1);
  assert.match((await entryOf(taskId)).suspendReason!, /^MESSAGE_UNDELIVERED: .*RECOVERY_BLOCKED: 会话停住了/);
  await cleanLine();
});

test("a confirmation request the provider had no room for keeps the entry waiting for its next try, up to the delivery limit", async () => {
  await cleanLine();
  const t = await newTask("Rate limited request"); await append(t);
  await ticks(makePump(), 2);
  const hour = 60 * 60 * 1000;
  const view = (over: Record<string, unknown>) => new Proxy(workflow, { get: (target, key) => key === "getSessionMessageRecord"
    ? async (...args: unknown[]) => { const record = await (target.getSessionMessageRecord as (...a: unknown[]) => Promise<Record<string, unknown> | null>)(...args);
      return record ? { ...record, ...over } : record; }
    : (target as never)[key] }) as WorkflowService;
  const waiting = { state: "queued", blockedReason: "RATE_LIMITED: 模型服务暂时没有容量（第 3 次，最多再试 12 次）" };
  await ticks(makePump({ workflow: view(waiting), now: () => Date.now() + 5 * hour }), 3);
  assert.equal((await entryOf(t)).state, "starting", "waiting, not suspended");
  await ticks(makePump({ workflow: view({ state: "failed", blockedReason: waiting.blockedReason }) }), 1);
  const e = await entryOf(t);
  assert.equal(e.state, "suspended"); assert.match(e.suspendReason!, /^MESSAGE_UNDELIVERED/, "out of tries: the Leader hears");
  await cleanLine();
});

test("a confirmation request held because the Session is stopped keeps the entry waiting, not suspended", async () => {
  await cleanLine();
  const t = await newTask("Stopped Session request"); await append(t);
  await ticks(makePump(), 2);
  const view = new Proxy(workflow, { get: (target, key) => key === "getSessionMessageRecord"
    ? async (...args: unknown[]) => { const record = await (target.getSessionMessageRecord as (...a: unknown[]) => Promise<Record<string, unknown> | null>)(...args);
      return record ? { ...record, state: "queued", blockedReason: "RECOVERY_BLOCKED: 会话停住了，要放行。" } : record; }
    : (target as never)[key] }) as WorkflowService;
  await ticks(makePump({ workflow: view }), 3);
  assert.equal((await entryOf(t)).state, "starting", "it goes out when the Session is released");
  await cleanLine();
});

test("follow-up 3: an in_progress Task revised after the Session confirmed it is CONFIRMATION_STALE and no Run is opened", async () => {
  await cleanLine();
  const wait = makePump();
  const t = await toStartStep("Started then revised", wait, true);
  assert.equal((await task(t)).state, "in_progress");
  const hold = await busyRun();
  await ticks(wait, 2);
  const before = await task(t);
  await apply({ type: "task.update", projectId: p, operationId: randomUUID(), taskId: t, expectedVersion: before.version, title: `${before.title} (retitled)`,
    content: before.content, acceptance: before.acceptance, owner: before.owner, reason: "retitle after the confirmation" });
  assert.notEqual((await task(t)).currentRevisionId, before.currentRevisionId, "the in_progress Task has a new revision");
  await finishRun(hold);
  await ticks(wait, 4);
  const entry = await entryOf(t);
  assert.equal(entry.state, "suspended", JSON.stringify(entry)); assert.match(entry.suspendReason!, /^CONFIRMATION_STALE/);
  assert.equal((await runsOf(t)).length, 0, "no Run was opened");
});

test("follow-up 3b: the revision made by the line's own task.start is not a change, also across a retry", async () => {
  await cleanLine();
  const log: string[] = [];
  let refuse = true;
  const own = makePump({ maxStepRetries: 4 }, (real, command) => command.type === "runtime.run.reserve" && refuse ? refuseReserve("SESSION_BUSY", log)(real, command) : null);
  const t = await toStartStep("Own start", own); // todo Task: the line starts it, then the reserve is refused and retried
  await ticks(own, 3);
  assert.equal((await task(t)).state, "in_progress"); assert.ok(log.length >= 2, "the reserve was retried after the Task started");
  assert.equal((await entryOf(t)).state, "starting", "its own start does not make the confirmation stale");
  refuse = false; await ticks(own, 3);
  assert.equal((await entryOf(t)).state, "started");
  await finishRun((await runsOf(t))[0]!.id); await ticks(own, 2);
});

test("follow-up 4: the pump reads only unfinished entries; finished old ones are no longer read", async () => {
  await cleanLine();
  const done = await newTask("Finished long ago"); await append(done);
  const quick = makePump();
  await ticks(quick, 2); await confirmTask(done); await ticks(quick, 4);
  await finishRun((await runsOf(done))[0]!.id); await ticks(quick, 2);
  assert.ok((await entryOf(done)).runEndedAt, "the old entry's Run end is recorded");
  const gone = await newTask("Withdrawn"); await append(gone);
  const g = await entryOf(gone); await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: g.id, expectedVersion: g.version, reason: "no" });
  const waiting = await newTask("Waiting now"); await append(waiting);
  const seen: string[][] = []; const asked: string[] = [];
  const spy = new Proxy(workflow, { get: (target, key) => {
    if (key === "listSessionLineEntries") return (...args: unknown[]) => { asked.push("all"); return (target.listSessionLineEntries as (...a: unknown[]) => unknown)(...args); };
    if (key === "listUnfinishedSessionLineEntries") return async (...args: unknown[]) => {
      asked.push("unfinished");
      const rows = await (target.listUnfinishedSessionLineEntries as (...a: unknown[]) => Promise<Array<{ taskId: string }>>)(...args);
      seen.push(rows.map(row => row.taskId)); return rows;
    };
    return (target as never)[key];
  } }) as WorkflowService;
  await ticks(makePump({ workflow: spy }), 2);
  assert.deepEqual([...new Set(asked)], ["unfinished"], "the pump never asks for the whole history");
  for (const rows of seen) { assert.ok(!rows.includes(done), "the finished entry is not read"); assert.ok(!rows.includes(gone), "the withdrawn entry is not read"); }
  assert.ok(seen.some(rows => rows.includes(waiting)));
  // A started entry whose Run end is still unrecorded is read, so the end gets recorded.
  const live = (await workflow.listUnfinishedSessionLineEntries(lead, p, session)).map(e => e.taskId);
  assert.ok(!live.includes(done) && !live.includes(gone));
  const all = (await workflow.listSessionLineEntries(lead, p, session, true)).map(e => e.taskId);
  assert.ok(all.includes(done) && all.includes(gone), "the full history is still there for the workbench");
});

test("Q2 defect 52eb5ecf: the work board and the event stream follow the Session line — append, move, remove, suspend, resume, start, end — and the measures are not zero", async () => {
  const { readSchedEvents, readWorkBoard } = await import("../src/work-board.ts");
  const { computeBoardMetrics } = await import("../../../apps/coordinator/src/work-board/metrics.ts");
  for (const entry of await entries()) await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: entry.id, expectedVersion: entry.version, reason: "Q2 scenario starts from an empty line" });
  const startSeq = (await readSchedEvents(pool, p, { limit: 1 })).head;
  const startedAt = new Date().toISOString();
  const busy = await newTask("Q2 busy", true);
  const busyRun = randomUUID();
  await apply({ type: "runtime.run.reserve", projectId: p, operationId: randomUUID(), runId: busyRun, taskId: busy, sessionId: session,
    expectedVersion: (await task(busy)).version, input: "Current work" });
  const a = await newTask("Q2 line A"), b = await newTask("Q2 line B"), c = await newTask("Q2 line C");
  const ready = (board: Awaited<ReturnType<typeof readWorkBoard>>) => board.readyNotQueued.map(t => t.taskId);
  const baseline = (await readWorkBoard(pool, p)).graph.counts.queued!;
  const ours = (m: { queue: Array<{ taskId: string }> }) => m.queue.map(q => q.taskId).filter(id => [a, b, c].includes(id));
  assert.ok(ready(await readWorkBoard(pool, p)).includes(a), "before it is in a line, a ready Task is listed as ready and not queued");
  await append(a); await append(b); await append(c);
  let board = await readWorkBoard(pool, p);
  let mine = board.sessions.find(s => s.sessionId === session)!;
  assert.deepEqual(ours(mine), [a, b, c], "the board's queue is the Session line, in order");
  assert.ok(mine.queue.filter(q => [a, b, c].includes(q.taskId)).every(q => q.state === "queued" && q.source === "lead" && q.waitedSeconds >= 0));
  assert.equal(board.graph.counts.queued, baseline + 3); assert.equal(board.graph.counts.running, 1);
  assert.ok(![a, b, c].some(id => ready(board).includes(id)), "a Task that waits in a line is not 'ready but in no line'");
  assert.ok(mine.current?.kind === "run", "the Session is busy with the Run");
  const entryC = await entryOf(c);
  await apply({ type: "line.move", projectId: p, operationId: randomUUID(), entryId: entryC.id, expectedVersion: entryC.version, direction: "forward" });
  board = await readWorkBoard(pool, p); mine = board.sessions.find(s => s.sessionId === session)!;
  assert.deepEqual(ours(mine), [a, c, b], "a move shows");
  const entryB = await entryOf(b);
  await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: entryB.id, expectedVersion: entryB.version, reason: "no longer needed" });
  board = await readWorkBoard(pool, p); mine = board.sessions.find(s => s.sessionId === session)!;
  assert.deepEqual(ours(mine), [a, c], "a removed entry leaves the board's queue");
  assert.equal(board.graph.counts.queued, baseline + 2); assert.ok(ready(board).includes(b), "and its Task is ready again");

  await finishRun(busyRun);
  await settle();
  board = await readWorkBoard(pool, p); mine = board.sessions.find(s => s.sessionId === session)!;
  assert.equal(mine.queue.find(q => q.taskId === a)?.state, "claimed", "the head's turn has come: it is being started");

  const page = await readSchedEvents(pool, p, { after: startSeq, limit: 500 });
  const lineEvents = page.items.filter(e => e.subject.kind === "line_entry");
  const kinds = lineEvents.map(e => e.kind);
  for (const kind of ["task.queued", "task.reordered", "task.removed", "task.turn"]) assert.ok(kinds.includes(kind), `${kind} in ${kinds.join(",")}`);
  assert.equal(lineEvents.filter(e => e.kind === "task.queued").length, 3);
  assert.ok(lineEvents.find(e => e.kind === "task.queued")!.from === "lead", "the appended entry names who added it");
  assert.ok(lineEvents.every(e => e.sessionId === session && e.taskId));
  const metrics = computeBoardMetrics(page.items, startedAt, new Date(Date.now() + 1000).toISOString());
  const lead_ = metrics.queueWait.find(w => w.source === "lead");
  assert.ok(lead_ && lead_.count >= 1 && lead_.medianSeconds !== null, `queue wait by source is measured: ${JSON.stringify(metrics.queueWait)}`);
  const idle = metrics.sessionIdle.find(s => s.sessionId === session);
  assert.ok(idle && idle.idleWithWorkSeconds > 0, `idle with work waiting is measured: ${JSON.stringify(metrics.sessionIdle)}`);
});

test("Q2 defect 52eb5ecf: a suspended entry is held on the board and an event, resuming it is an event too", async () => {
  const { readSchedEvents, readWorkBoard } = await import("../src/work-board.ts");
  for (const entry of await entries()) await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: entry.id, expectedVersion: entry.version, reason: "Q2 scenario starts from an empty line" });
  const start = (await readSchedEvents(pool, p, { limit: 1 })).head;
  const t = await newTask("Q2 suspended"); await append(t);
  const entry = await entryOf(t);
  await pool.query("UPDATE session_line_entry SET state='suspended',suspend_reason='AUTHORIZATION_MISSING',version=version+1,updated_at=now() WHERE entry_id=$1", [entry.id]);
  const board = await readWorkBoard(pool, p);
  const item = board.sessions.find(s => s.sessionId === session)!.queue.find(q => q.taskId === t)!;
  assert.equal(item.state, "held"); assert.equal(item.holdCode, "AUTHORIZATION_MISSING");
  assert.ok(board.graph.counts.held >= 1);
  await pool.query("UPDATE session_line_entry SET state='queued',suspend_reason=NULL,version=version+1,updated_at=now() WHERE entry_id=$1", [entry.id]);
  const kinds = (await readSchedEvents(pool, p, { after: start, limit: 500 })).items.filter(e => e.taskId === t && e.subject.kind === "line_entry").map(e => e.kind);
  assert.deepEqual(kinds, ["task.queued", "task.held", "task.resumed"]);
  await pool.query("UPDATE session_line_entry SET state='withdrawn',withdrawn_reason='cleanup',version=version+1 WHERE entry_id=$1", [entry.id]);
});

test("Q2 defect 52eb5ecf (re-work): a hold made by the line's own pump — not by SQL — reads back on the board and the event stream, and resume reads back too", async () => {
  const { readSchedEvents, readWorkBoard } = await import("../src/work-board.ts");
  for (const entry of await entries()) await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: entry.id, expectedVersion: entry.version, reason: "hold readback starts from an empty line" });
  const start = (await readSchedEvents(pool, p, { limit: 1 })).head;
  const t = await newTask("Hold readback"); await append(t);
  let recipient: string | null = null;
  const pump = new SessionLinePump({ workflow, credentials: async () => [lead, worker], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
    onError: error => { throw error; }, recipientActorId: async () => recipient });
  await pump.tick(); await pump.tick();
  const held = await entryOf(t);
  assert.equal(held.state, "suspended");
  const board = await readWorkBoard(pool, p);
  const item = board.sessions.find(s => s.sessionId === session)!.queue.find(q => q.taskId === t)!;
  assert.equal(item.state, "held");
  assert.match(item.holdCode ?? "", /^RECIPIENT_UNAVAILABLE/, "the board reads the entry's own hold reason");
  assert.ok(board.graph.counts.held >= 1);
  assert.equal(board.sessions.find(s => s.sessionId === session)!.current, null, "a held entry is not current work");
  recipient = "worker";
  const again = await entryOf(t);
  await apply({ type: "line.resume", projectId: p, operationId: randomUUID(), entryId: again.id, expectedVersion: again.version, reason: "recipient configured" });
  const resumed = (await readWorkBoard(pool, p)).sessions.find(s => s.sessionId === session)!.queue.find(q => q.taskId === t)!;
  assert.equal(resumed.state, "queued"); assert.equal(resumed.holdCode, null);
  const kinds = (await readSchedEvents(pool, p, { after: start, limit: 500 })).items.filter(e => e.taskId === t && e.subject.kind === "line_entry").map(e => e.kind);
  // The pump takes the entry into its start step (task.turn) before the step refuses it; the hold and the resume follow in order.
  assert.deepEqual(kinds, ["task.queued", "task.turn", "task.held", "task.resumed"]);
  const left = await entryOf(t);
  await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: left.id, expectedVersion: left.version, reason: "hold readback cleanup" });
});

test("named dispatch preserves personal handoff and the recipient binding while central messages ignore historical routes", async t => {
  await cleanLine();
  const person = { ...worker, actorId: "human", decisions: false };
  const members = [
    { name: "lead", actorId: lead.actorId, roleId: role },
    { name: "fix", actorId: worker.actorId, roleId: role, sessionId: session },
    { name: "review", actorId: person.actorId, roleId: role },
  ];
  const configure = { type: "team.configure" as const, projectId: p, operationId: randomUUID(), expectedVersion: 0,
    spec: { members, routes: [{ from: "lead", to: "fix", via: "task" as const }, { from: "lead", to: "review", via: "task" as const }] },
    reason: "two named routes" };
  assert.equal(await reject(configure, managementOnly), "FORBIDDEN");
  assert.equal(await reject({ ...configure, operationId: randomUUID(), spec: { ...configure.spec,
    members: members.map(m => m.name === "fix" ? { ...m, actorId: "agent" } : m) } }), "TEAM_BINDING_CHANGED");
  await apply(configure);
  assert.equal(await reject({ ...configure, operationId: randomUUID() }), "VERSION_CONFLICT");
  assert.equal((await workflow.getTeam(lead, p))!.version, 1);
  let teamVersion = 1;
  const updateTeam = async (spec: Team | null) => {
    await apply({ ...configure, expectedVersion: teamVersion, operationId: randomUUID(), spec });
    teamVersion++;
  };

  const dispatch = (taskId: string, to: string) => ({ type: "team.dispatch" as const, projectId: p, operationId: randomUUID(),
    taskId, expectedTaskVersion: 1, expectedTeamVersion: teamVersion, to, reason: "Check the scoped case and record the result" });
  const personal = await newTask("Check the missing approval");
  const ask = dispatch(personal, "review");
  assert.equal(await reject({ ...ask, expectedTeamVersion: 2, operationId: randomUUID() }), "VERSION_CONFLICT");
  assert.equal(await reject({ ...ask, expectedTaskVersion: 2, operationId: randomUUID() }), "VERSION_CONFLICT");
  assert.equal(await reject(dispatch(personal, "unknown")), "TEAM_MEMBER_UNKNOWN");
  const [a, b] = await Promise.all([apply(ask), apply(ask)]);
  assert.deepEqual(a, b);
  const waiting = await readLeaderWorkTask(pool, p, personal);
  assert.equal(waiting?.responsible.id, person.actorId);
  assert.equal(waiting?.phase, "awaiting_assignment");
  assert.equal(waiting?.timing.current.waitingFor.kind, "user");
  assert.equal(waiting?.personalHandoff?.state, "assigned");
  const { readWorkBoard } = await import("../src/work-board.ts");
  assert.ok(!(await readWorkBoard(pool, p)).readyNotQueued.some(t => t.taskId === personal));
  assert.equal(await reject(dispatch(personal, "fix")), "TASK_HANDED_OFF");
  assert.equal((await workflow.listPersonalHandoffs(lead, p, null, 5)).items.length, 0);
  assert.deepEqual((await workflow.listPersonalHandoffs(person, p, null, 5)).items.map(h => h.taskId), [personal]);
  assert.equal(await reject({ type: "line.append", projectId: p, operationId: randomUUID(), taskId: personal,
    sessionId: session, expectedTaskVersion: 1, reason: "another route" }), "TASK_HANDED_OFF");
  const reply = (taskId: string, action: "accept" | "return" | "submit", expectedVersion: number) => ({
    type: "task.handoff.respond" as const, projectId: p, operationId: randomUUID(), taskId, action, expectedVersion, evidence: "scoped evidence" });
  assert.equal(await reject(reply(personal, "accept", 1), worker), "RECIPIENT_MISMATCH");
  assert.equal(await reject(reply(personal, "submit", 1), person), "INVALID_STATE");
  await apply(reply(personal, "accept", 1), person);
  assert.equal(await reject(reply(personal, "submit", 1), person), "VERSION_CONFLICT");
  await apply(reply(personal, "submit", 2), person);
  assert.equal((await workflow.getTask(lead, p, personal)).personalHandoff?.state, "submitted");
  const responded = await readLeaderWorkTask(pool, p, personal);
  assert.equal(responded?.personalHandoff?.reviewBy, lead.actorId);
  assert.equal(responded?.responsible.id, lead.actorId);
  assert.equal(responded?.timing.current.waitingFor.id, lead.actorId);
  const reviewBoard = await readWorkBoard(pool, p);
  assert.ok(!reviewBoard.readyNotQueued.some(t => t.taskId === personal));
  assert.ok(reviewBoard.awaitingLeader.some(t => t.kind === "personal_handoff" && t.taskId === personal && t.waitingOn?.id === lead.actorId));
  assert.equal((await task(personal)).state, "todo");
  assert.equal((await task(personal)).owner, role);
  assert.deepEqual((await workflow.getHandoffHistory(lead, p, personal, null, 5)).items.map(h => h.state), ["submitted", "accepted", "assigned"]);
  assert.equal((await workflow.listPersonalHandoffs(person, p, null, 5)).items.length, 0);
  await t.test("only the dispatcher can send evidence back or approve it into one traceable Delivery", async () => {
    const reviewCommand = {projectId: p, taskId: personal, expectedVersion: 3, operationId: randomUUID(), reason: "Repeat the original check"};
    const sendBack = {...reviewCommand, type: "task.handoff.sendBack" as const, conditionNumber: 1};
    assert.equal(await reject({...sendBack, operationId: randomUUID()}, worker), "DISPATCHER_REQUIRED");
    assert.equal(await reject({...sendBack, operationId: randomUUID(), conditionNumber: 2}), "INVALID_CONDITION");
    const originalResponse = await workflow.getHandoffHistory(lead, p, personal, null, 5);
    try {
      leadCanDispatch = false;
      assert.equal(await reject({...sendBack, operationId: randomUUID()}), "COMMUNICATION_TASK_REQUIRED");
      assert.deepEqual(await workflow.getHandoffHistory(lead, p, personal, null, 5), originalResponse);
      assert.deepEqual((await workflow.listPersonalHandoffs(person, p, null, 5)).items, []);

      leadCanDispatch = true;
      humanCanReceive = false;
      assert.equal(await reject({...sendBack, operationId: randomUUID()}), "TEAM_MEMBER_UNKNOWN");
      assert.deepEqual(await workflow.getHandoffHistory(lead, p, personal, null, 5), originalResponse);
      assert.deepEqual((await workflow.listPersonalHandoffs(person, p, null, 5)).items, []);
    } finally {
      leadCanDispatch = true;
      humanCanReceive = true;
    }
    await updateTeam({ members: members.filter(member => member.actorId !== person.actorId),
      routes: configure.spec.routes.filter(route => route.to !== "review") });
    assert.equal(await reject({...sendBack, operationId: randomUUID()}), "TEAM_MEMBER_UNKNOWN");
    assert.deepEqual(await workflow.getHandoffHistory(lead, p, personal, null, 5), originalResponse);
    assert.deepEqual((await workflow.listPersonalHandoffs(person, p, null, 5)).items, []);
    await updateTeam(configure.spec);
    assert.deepEqual(await apply(sendBack), await apply(sendBack));
    const [again] = (await workflow.listPersonalHandoffs(person, p, null, 5)).items;
    assert.equal(again?.state, "assigned");
    assert.equal(again?.teamVersion, teamVersion);
    assert.match(again!.note, /1：Result/);
    assert.match(again!.note, /Repeat the original check/);
    assert.equal((await readLeaderWorkTask(pool, p, personal))?.personalHandoff?.reviewBy, undefined);
    const release = {type: "task.handoff.release" as const, projectId: p, operationId: randomUUID(), taskId: personal,
      expectedVersion: 4, reason: "withdraw"};
    assert.equal(await reject(release, worker), "DISPATCHER_REQUIRED");
    await apply(reply(personal, "accept", 4), person);
    await apply(reply(personal, "submit", 5), person);
    const approve = {...reviewCommand, type: "task.handoff.approve" as const, operationId: randomUUID(), expectedVersion: 6};
    assert.equal(await reject({...approve, operationId: randomUUID()}, worker), "DISPATCHER_REQUIRED");
    assert.equal(await reject({...approve, operationId: randomUUID(), expectedVersion: 3}), "VERSION_CONFLICT");
    assert.deepEqual(await apply(approve), await apply(approve));
    const detail = await workflow.getTask(lead, p, personal);
    assert.equal(detail.personalHandoff?.state, "reviewed");
    assert.equal(detail.deliveries.length, 1);
    const delivered = detail.deliveries[0]!;
    assert.equal(delivered.id, detail.personalHandoff?.deliveryId);
    assert.equal(delivered.submittedByActorId, person.actorId);
    assert.equal(delivered.actorId, lead.actorId);
    assert.equal(delivered.contentHash, hash("scoped evidence"));
    const docId = /documents\/([^?]+)/.exec(delivered.artifactRef)![1]!;
    const saved = await uow.read(p, r => r.getDocumentRevision(docId, delivered.artifactRevision));
    assert.equal(saved?.body, delivered.technicalEvidence);
    assert.equal(saved?.contentHash, delivered.contentHash);
    const original = (await workflow.getHandoffHistory(lead, p, personal, 7, 1)).items[0]!;
    assert.equal(original.version, 6);
    assert.equal(delivered.technicalEvidence, original.note);
    assert.equal(detail.observations.length, 0);
    assert.equal((await readWorkBoard(pool, p)).awaitingLeader.some(t => t.kind === "personal_handoff" && t.taskId === personal), false);
  });
  await t.test("withdrawal, closure and cancellation retire active handoffs", async () => {
    const withdrawn = await newTask("Dispatcher withdraws their assignment");
    await apply(dispatch(withdrawn, "review"));
    await apply({type: "task.handoff.release", projectId: p, taskId: withdrawn, expectedVersion: 1, operationId: randomUUID(), reason: "withdraw"});
    assert.equal((await workflow.getTask(lead, p, withdrawn)).personalHandoff?.state, "released");
    const cancelled = await newTask("Cancel personal work");
    await apply(dispatch(cancelled, "review"));
    await apply({type: "task.cancel", projectId: p, operationId: randomUUID(), taskId: cancelled, expectedVersion: 1, reason: "cancel"});
    assert.equal((await workflow.getTask(lead, p, cancelled)).personalHandoff?.state, "released");
    await apply({type: "task.reopen", projectId: p, operationId: randomUUID(), taskId: cancelled, expectedVersion: 2, reason: "later scope"});
    assert.equal((await workflow.listPersonalHandoffs(person, p, null, 5)).items.some(h => h.taskId === cancelled), false);
    const closing = await newTask("Close personal work", true);
    await apply({...dispatch(closing, "review"), expectedTaskVersion: 2});
    await apply(reply(closing, "accept", 1), person);
    const d = await apply({type: "delivery.record", projectId: p, operationId: randomUUID(), taskId: closing,
      expectedVersion: 2, artifactRef: "repo:readme", artifactRevision: "proof", contentHash: hash("proof"),
      technicalResult: "passed", technicalEvidence: "proof", reason: "record"});
    await apply({type: "observation.record", projectId: p, operationId: randomUUID(), taskId: closing, deliveryId: d.revisionId!,
      observer: worker.actorId, observerKind: "agent", result: "used", evidence: "checked delivery", reason: "consumer readback", conditionResults: [{ number: 1, result: "passed" }]}, worker);
    await apply({type: "task.close", projectId: p, operationId: randomUUID(), taskId: closing, expectedVersion: 3,
      deliveryId: d.revisionId!, acceptanceResult: "met", acceptanceEvidence: "checked", reason: "close"});
    assert.equal((await workflow.getTask(lead, p, closing)).personalHandoff?.state, "released");
    assert.equal((await workflow.listPersonalHandoffs(person, p, null, 5)).items.some(h => h.taskId === closing), false);
  });
  const stale = await newTask("Revised scope");
  await apply(dispatch(stale, "review"));
  await edit(stale);
  assert.equal((await workflow.listPersonalHandoffs(person, p, null, 5)).items[0]!.stale, true);
  assert.equal(await reject(reply(stale, "accept", 1), person), "BASELINE_CHANGED");
  await apply(reply(stale, "return", 1), person);
  assert.equal((await readLeaderWorkTask(pool, p, stale))?.personalHandoff?.reviewBy, undefined);
  assert.equal(await reject({type: "task.handoff.approve", projectId: p, taskId: stale, expectedVersion: 2, operationId: randomUUID(), reason: "review"}), "HANDOFF_NOT_PENDING");
  const explained = await newTask("Record a returned explanation");
  await apply(dispatch(explained, "review"));
  await apply(reply(explained, "return", 1), person);
  await apply({type: "task.handoff.approve", projectId: p, taskId: explained, expectedVersion: 2, operationId: randomUUID(), reason: "review"});
  const explanation = (await workflow.getTask(lead, p, explained)).deliveries[0]!;
  assert.equal(explanation.technicalResult, "failed");
  assert.equal(explanation.technicalEvidence, "scoped evidence");
  const back = await newTask("Clarify terms");
  await apply(dispatch(back, "review"));
  await apply(reply(back, "return", 1), person);
  assert.equal((await readLeaderWorkTask(pool, p, back))?.personalHandoff?.reviewBy, lead.actorId);
  await apply(dispatch(back, "review"));
  assert.ok(!(await readWorkBoard(pool, p)).awaitingLeader.some(t => t.taskId === back));
  const managed = await newTask("Reproduce the agent view");
  const chat = () => ({ type: "session.message.post" as const, projectId: p, messageId: randomUUID(), operationId: randomUUID(),
    target: { kind: "owned" as const, sessionId: session }, content: "ordinary text" });
  const context = { taskId: managed, taskRevisionId: (await task(managed)).currentRevisionId };
  const centralMessage = { ...chat(), context };
  await apply(centralMessage);
  await apply({type:"session.message.cancel", projectId:p, operationId:randomUUID(), messageId:centralMessage.messageId, expectedVersion:1, reason:"test readback"});
  assert.equal(await reject(chat(), person), "COMMUNICATION_TASK_REQUIRED");
  await apply(dispatch(managed, "fix"));
  await settle();
  const entry = await entryOf(managed);
  assert.equal(entry.pinnedActorId, worker.actorId);
  assert.equal(entry.step, "confirm", JSON.stringify(entry));
  assert.equal((await workflow.getSessionMessageRecord(lead, p, entry.messageId!))!.context?.taskId, managed);
  await confirmTask(managed);
  await settle();
  const started = await entryOf(managed);
  assert.equal(started.state, "started", JSON.stringify(started));
  await finishRun(started.runId!);
  await settle();
  await cleanLine();
  const drift = await newTask("Identity changed");
  await apply(dispatch(drift, "fix"));
  await ticks(makePump({ recipientActorId: async () => "agent" }), 3);
  assert.equal((await entryOf(drift)).state, "suspended");
  assert.equal(await workflow.getTaskAssignment(lead, p, drift), null);
  await cleanLine();
  await updateTeam({ members, routes: [{ from: "lead", to: "fix", via: "direct" }] });
  await apply(chat());
  const memberAllow = { from: "lead", to: "fix", via: "direct" as const };
  for (const via of ["task", "deny"] as const) {
    await updateTeam({ members, routes: [memberAllow], roleRoutes: [{ fromRoleId: role, toRoleId: role, via }] });
    await apply(chat());
  }
  await updateTeam(null);
  await cleanLine();
});

test("resident queues ignore historical team routes and exclude concurrent personal or Session dispatch", async () => {
  const { readWorkBoard } = await import("../src/work-board.ts");
  const person = { ...worker, actorId: "human", decisions: false };
  const members = [
    { name: "lead", actorId: lead.actorId, roleId: role },
    { name: "fix", actorId: worker.actorId, roleId: role, sessionId: session },
    { name: "review", actorId: person.actorId, roleId: role },
  ];
  let version = (await workflow.getTeam(lead, p))?.version ?? 0;
  const configure = async (via: "task" | "deny") => {
    await apply({ type: "team.configure", operationId: randomUUID(), projectId: p, expectedVersion: version,
      spec: { members, routes: [{ from: "lead", to: "fix", via }, { from: "lead", to: "review", via: "task" }] },
      reason: "review queue permissions" });
    version++;
  };
  const dispatch = (taskId: string, to = "review") => ({ type: "team.dispatch" as const, taskId, to,
    projectId: p, operationId: randomUUID(), expectedTeamVersion: version, expectedTaskVersion: 2, reason: "inspect" });
  const queue = async (taskId: string) => ({ type: "queue.create" as const, projectId: p, operationId: randomUUID(),
    queueId: randomUUID(), maxRuns: 1, reason: "inspect", entries: [{ id: randomUUID(), taskId,
      taskRevisionId: (await task(taskId)).currentRevisionId, sessionId: session, roleId: role,
      dependsOn: [], consumerId: "lead", useRequired: true, releaseRule: "accepted" as const }] });
  const reply = (taskId: string, action: "accept" | "return" | "submit", expectedVersion: number) => apply({
    type: "task.handoff.respond", projectId: p, operationId: randomUUID(), taskId, action, expectedVersion, evidence: "sample" }, person);
  const readQueue = (queueId: string) => uow.read(p, r => r.queue!.getResidentQueue(queueId));
  await configure("task");
  const held = await newTask("resident first", true);
  const create = await queue(held);
  const { queueId } = create, entryId = create.entries[0]!.id;
  await apply(create);
  for (const state of ["queued", "held"]) {
    if (state === "held") await apply({ type: "queue.hold", projectId: p, operationId: randomUUID(), queueId, entryId, reason: "pause" });
    for (const name of ["review", "fix"]) assert.equal(await reject(dispatch(held, name)), "TASK_ALREADY_QUEUED");
    assert.equal(await reject({ type: "line.append", operationId: randomUUID(), projectId: p, taskId: held,
      sessionId: session, expectedTaskVersion: 2, reason: "old client" }), "TASK_ALREADY_QUEUED");
    assert.equal((await readQueue(queueId))?.entries[0]?.state, state);
    assert.ok(!(await workflow.getTask(lead, p, held)).personalHandoff);
    assert.ok(!(await entries()).some(e => e.taskId === held));
  }
  const personal = await newTask("member first", true);
  await apply(dispatch(personal));
  assert.equal(await reject(await queue(personal)), "TASK_HANDED_OFF");
  await reply(personal, "return", 1);
  await apply(await queue(personal));
  assert.ok(!(await readLeaderWorkTask(pool, p, personal))?.personalHandoff?.reviewBy);
  assert.ok(!(await readWorkBoard(pool, p)).awaitingLeader.some(t => t.taskId === personal));
  const managed = await newTask("line first", true);
  await apply(dispatch(managed, "fix"));
  assert.equal(await reject(await queue(managed)), "QUEUED_IN_SESSION_LINE");
  await cleanLine();
  await configure("deny");
  const centralDispatch = await queue(await newTask("central route", true));
  await apply(centralDispatch);
  assert.ok(await readQueue(centralDispatch.queueId));
  assert.equal(await reject({ projectId: p, queueId, type: "queue.adopt", operationId: randomUUID(), expectedVersion: 1 }, {...worker, permissions:lead.permissions}), "COMMUNICATION_TASK_REQUIRED");
  for (const action of ["return", "submit"] as const) {
    const id = await newTask("blocked " + action, true);
    const dependency = await newTask("prerequisite");
    await pool.query(`INSERT INTO task_dependency(project_id,task_id,depends_on_task_id,actor_id,reason,created_at)
      VALUES($1,$2,$3,$4,$5,now())`, [p, id, dependency, lead.actorId, "await prerequisite"]);
    await apply(dispatch(id));
    if (action === "submit") await reply(id, "accept", 1);
    await reply(id, action, action === "submit" ? 2 : 1);
    const current = await readLeaderWorkTask(pool, p, id);
    assert.equal(current?.phase, "blocked");
    assert.equal(current?.personalHandoff?.reviewBy, lead.actorId);
    assert.equal(current?.responsible.id, lead.actorId);
    assert.equal(current?.timing.current.stage, "blocked");
    assert.equal(current?.timing.current.waitingFor.id, lead.actorId);
    assert.ok((await readWorkBoard(pool, p)).awaitingLeader.some(t => t.taskId === id && t.waitingOn?.id === lead.actorId));
  }
  await apply({ type: "team.configure", projectId: p, operationId: randomUUID(), expectedVersion: version, spec: null, reason: "cleanup" });
});

test("a task-scoped message is saved with its basis and the dispatcher refuses it when the task closes", async () => {
  const reviewer = { ...worker, actorId:"reviewer" };
  const identities = [lead, worker, reviewer].map(value => ({ ...value, token: `fixture-${value.actorId}`,
    senderClass: value === lead ? "leader" as const : "session" as const }));
  const decisionPrincipals = identities.map(localDecisionPrincipal);
  const config = {projectOwners:[],sessionMessages:{enabled:true,grants:[]},runtime:{enabled:true,
    materialCli:[{projectId:p,sessionId:session,sessionActorId:worker.actorId,cliActorId:worker.actorId}]}};
  const authority = createCommunicationAuthority(async () => config as never, async () => identities);
  const service = new WorkflowService({ ...deps, communicationCheck: authority.check, decisionRequestRecipients: decisionPrincipals });
  const messages = new SessionMessageService({...deps,grantFor:(message,target,reader) =>
    authority.ordinaryGrant(reader,{projectId:p,sender:message.senderActorId,taskId:message.context?.taskId,action:"message"},target)});
  const taskId = randomUUID();
  await apply({type:"task.create",projectId:p,taskId,operationId:randomUUID(),title:"Verify one handoff",content:"Use test objects",
    acceptance:"checked",consumer:reviewer.actorId,owner:role});
  const revision = (await task(taskId)).currentRevisionId;
  await apply({type:"task.assignment.set",projectId:p,operationId:randomUUID(),taskId,expectedVersion:0,expectedTaskVersion:1,
    target:{kind:"owned",sessionId:session},recipientActorId:worker.actorId,reason:"review"});
  const actors = () => uow.read(p, async r => (await r.openTaskCommunicationParticipants!(taskId)).map(participant=>participant.actorId));
  assert.deepEqual((await actors()).sort(),[lead.actorId,reviewer.actorId,worker.actorId].sort());
  const message = {type:"session.message.post" as const,projectId:p,operationId:randomUUID(),messageId:randomUUID(),
    target:{kind:"owned" as const,sessionId:session},context:{taskId,taskRevisionId:revision},content:"请核对交接"};
  assert.equal((await service.execute(reviewer,message)).status,"applied");
  assert.deepEqual((await workflow.getSessionMessageRecord(lead,p,message.messageId))!.context,message.context);
  await messages.preflightDispatch(p,message.messageId);
  const {PgDirectInputs} = await import("../src/direct-input.ts");
  const inputs = new PgDirectInputs(pool);
  const insert = {inputId:randomUUID(),operationId:randomUUID(),content:"related work",
    expectedTurnId:"already-ended",context:message.context};
  const grant = {projectId:p,sessionId:session,senderActorId:reviewer.actorId,receiverActorId:worker.actorId,
    receiverRoleId:role,cwd:"/tmp/line",enabled:true,canSteer:true,canStart:true};
  const fallback = await inputs.reserve(p,session,reviewer.actorId,insert,grant,"");
  assert.equal(fallback.record.queuedMessageId,insert.inputId);
  assert.deepEqual(fallback.record.context,message.context);
  assert.deepEqual((await workflow.getSessionMessageRecord(lead,p,insert.inputId))!.context,message.context);
  await assert.rejects(inputs.reserve(p,session,reviewer.actorId,{...insert,context:undefined},grant,""),{code:"INPUT_ID_CONFLICT"});
  await messages.preflightDispatch(p,insert.inputId);
  await apply({type:"task.cancel",projectId:p,operationId:randomUUID(),expectedVersion:1,taskId,reason:"case closed"});
  assert.deepEqual(await actors(),[]);
  await assert.rejects(messages.preflightDispatch(p,insert.inputId),/规则三/);
  await assert.rejects(messages.preflightDispatch(p,message.messageId),/规则三/);
  // A closed task does not prevent asking someone to decide, which has its own authority and named recipient.
  const requestId = randomUUID();
  const decision = await service.execute(decisionPrincipals[0]!, { type: "decision.request.create", projectId: p, operationId: randomUUID(),
    requestId, requestedFrom: worker.actorId, subject: "Review", question: "Proceed?" });
  assert.equal(decision.status,"applied",JSON.stringify(decision));
  const saved = await uow.read(p, reader => reader.decisionRequests?.getDecisionRequest(requestId));
  assert.deepEqual(saved?.recipientSubjects, [decisionPrincipals[1]!.decisionSubject]);
});

test("a project in the identity file that the database does not have is reported, and the next project's line and queues are still read", async () => {
  const { ResidentQueuePump } = await import("../../../apps/coordinator/src/resident-queue/pump.ts");
  const missing = randomUUID(), read: string[] = [], errors: Array<[string, string | undefined]> = [];
  const watched = new Proxy(workflow, { get(target, key) {
    const value = Reflect.get(target, key);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => { if (key === "listSessionLines" || key === "listResidentQueues") read.push(`${key} ${args[1] === p ? "present" : "missing"}`);
      return value.apply(target, args); };
  } });
  const deps = { workflow: watched, credentials: async () => [{ ...lead, projectIds: [missing, p] }], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
    onError: (error: unknown, projectId?: string) => { errors.push([(error as { code: string }).code, projectId]); } };
  await new SessionLinePump({ ...deps, recipientActorId: async () => "worker" }).tick();
  await new ResidentQueuePump(deps).tick();
  assert.deepEqual(read, ["listSessionLines missing", "listSessionLines present", "listResidentQueues missing", "listResidentQueues present"]);
  assert.deepEqual(errors, [["NOT_FOUND", missing], ["NOT_FOUND", missing]]);
});

test("a Task of another Role is refused by every way of giving it out, with the steps that then work", async () => {
  const refusal = async (command: Parameters<WorkflowService["execute"]>[1]) => {
    const result = await workflow.execute(lead, command).catch(error => ({ status: "rejected" as const, code: (error as { code: string }).code, message: (error as Error).message }));
    assert.equal(result.status, "rejected", JSON.stringify(result)); return result as { code: string; message: string };
  };
  const team = (await workflow.getTeam(lead, p))?.version ?? 0;
  await apply({ type: "team.configure", projectId: p, operationId: randomUUID(), expectedVersion: team, reason: "one to give it to",
    spec: { members: [{ name: "lead", actorId: lead.actorId, roleId: role }, { name: "review", actorId: "human", roleId: role }], routes: [{ from: "lead", to: "review", via: "task" }] } });
  const docs = randomUUID(), docsRev = randomUUID(), taskId = randomUUID(), c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [p, docs, docsRev]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{"title":"写文档的"}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [p, docs, docsRev]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  await apply({ type: "task.create", projectId: p, operationId: randomUUID(), taskId, title: "归错了人", content: "# 归错了人", acceptance: "Result", owner: docs });
  const give = async () => {
    const { version } = await task(taskId), common = { projectId: p, taskId };
    return [
      { ...common, type: "task.assignment.set" as const, operationId: randomUUID(), expectedTaskVersion: version, expectedVersion: 0, target: { kind: "owned" as const, sessionId: session }, recipientActorId: "worker", reason: "派活" },
      { ...common, type: "line.append" as const, operationId: randomUUID(), expectedTaskVersion: version, sessionId: session, reason: "派活" },
      { ...common, type: "team.dispatch" as const, operationId: randomUUID(), expectedTaskVersion: version, expectedTeamVersion: team + 1, to: "review", reason: "派活" },
      { ...common, type: "runtime.run.reserve" as const, operationId: randomUUID(), expectedVersion: version, runId: randomUUID(), sessionId: session, input: "派活" },
    ];
  };
  // Not begun: a Run is refused for that, before anybody asks whose it is.
  for (const command of (await give()).slice(0, 3)) {
    const { code, message } = await refusal(command); assert.equal(code, "ROLE_MISMATCH", command.type);
    assert.match(message, /“写文档的”/, command.type); assert.doesNotMatch(message, /task\.reopen/, command.type);
  }
  await apply({ type: "task.start", projectId: p, operationId: randomUUID(), taskId, expectedVersion: 1, reason: "start" });
  for (const command of await give()) {
    const { code, message } = await refusal(command); assert.equal(code, "ROLE_MISMATCH", command.type);
    assert.match(message, new RegExp(`task\\.reopen.*task\\.update.*${role}.*task\\.start.*再派`), command.type);
  }
  // What it says is what works.
  await apply({ type: "task.reopen", projectId: p, operationId: randomUUID(), taskId, expectedVersion: 2, reason: "改归属" });
  const back = await task(taskId);
  await apply({ type: "task.update", projectId: p, operationId: randomUUID(), taskId, expectedVersion: back.version, title: back.title, content: back.content, acceptance: back.acceptance, owner: role, reason: "改归属" });
  await apply({ type: "task.start", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "start" });
  await apply((await give())[1]!);
  const mine = (await entries()).find(entry => entry.taskId === taskId); assert.ok(mine, "given out");
  await apply({ type: "line.remove", projectId: p, operationId: randomUUID(), entryId: mine.id, expectedVersion: mine.version, reason: "cleanup" });
  await apply({ type: "team.configure", projectId: p, operationId: randomUUID(), expectedVersion: team + 1, reason: "as before", spec: null });
});
