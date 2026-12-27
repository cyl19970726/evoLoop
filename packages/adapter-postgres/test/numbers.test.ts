// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The queries of the numbers against the schema as it is today, over work that went through the service itself. All of it is made up.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import type { Command, Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { PgGroupHarness, PgGroupOutbound, type PlatformRejection } from "../src/group-harness.ts";
import { NumbersTooSlow, PgNumbers, type NumbersReads } from "../src/numbers.ts";
import { numbers, type NumbersQuery } from "../../../apps/coordinator/src/numbers/service.ts";
import { recognizeTurn } from "../../../apps/coordinator/src/group-harness/recognize.ts";
import { seedSealingWorkerSubmission } from "./signed-worker-fixture.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `numbers_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool), projectId = randomUUID(), roleId = randomUUID();
/** Four Sessions of the team that work, one the owner opened for themself, two of group assistants. */
const [sessionId, second, third, fourth, own, groupSession, otherGroupSession] = Array.from({ length: 7 }, () => randomUUID()) as [string, string, string, string, string, string, string];
const groups = [randomUUID(), randomUUID()] as [string, string];

const day = (n: number, hour = 0) => `2026-11-${String(n).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
/** Before: 1 to 9. After: 12 to 20. */
const asked = { installed: day(9), checked: day(12) }, today = day(20);
let clock = day(1);
const deps = { uow, clock: { now: () => clock }, ids: { next: randomUUID }, hasher: { hash: (text: string) => createHash("sha256").update(text).digest("hex") },
  sessionLineBusinessActor: async (_project: string, id: string) => [sessionId, second, third, fourth].includes(id) ? worker.actorId : null };
const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
const worker: Principal = { actorId: "worker", projectIds: [projectId], permissions: ["task", "document", "session"], decisions: true };
const checker: Principal = { actorId: "checker", projectIds: [projectId], permissions: ["task", "document", "session"] };

async function apply(data: Record<string, unknown>, principal = lead) {
  const result = await workflow.execute(principal, { operationId: randomUUID(), ...data, projectId } as unknown as Command);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as { revisionId?: string };
}
/** Rows whose neighbours do not matter here: no foreign keys, no triggers. */
async function row(table: string, values: Record<string, unknown>) {
  const client = await pool.connect(), columns = Object.keys(values);
  try {
    await client.query("BEGIN"); await client.query("SET LOCAL session_replication_role = replica");
    await client.query(`INSERT INTO ${table}(${columns.join(",")}) VALUES(${columns.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(values));
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
const bare = (id: string) => ({ project_id: projectId, session_id: id, role_id: randomUUID(), cwd: "/tmp/numbers", authorization_scope: "project", sandbox: "danger-full-access", approval_policy: "never", state: "ready", version: 1,
  native_thread_id: `thread-${id}`, native_session_id: `native-${id}`, operation_id: randomUUID(), actor_id: "assistant", created_at: day(1), updated_at: day(1) });
const version = async (taskId: string) => (await uow.read(projectId, reader => reader.getTask(taskId)))!.version;
async function create(taskId: string, title: string) {
  await apply({ type: "task.create", taskId, owner: roleId, consumer: checker.actorId, title, content: "做它。", acceptance: "1. 看得到。" });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
}
async function assign(taskId: string, to: string, at: string) {
  clock = at;
  const now = await uow.read(projectId, reader => reader.sessionAssignments!.getTaskSessionAssignment(taskId));
  await apply({ type: "task.assignment.set", taskId, expectedTaskVersion: await version(taskId), target: { kind: "owned", sessionId: to }, recipientActorId: worker.actorId, expectedVersion: now?.version ?? 0, reason: "做它" });
}
/** A Run that began, as the service writes it down. */
async function runs(taskId: string, session: string, at: string): Promise<{ runId: string; ends: (at: string, how: "completed" | "failed", failureCategory?: string) => Promise<unknown>; lost: (at: string) => Promise<unknown> }> {
  clock = at;
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId: session, expectedVersion: await version(taskId), input: "Do it." });
  await runtime.beginDispatch(projectId, runId);
  const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
  return { runId, ends: (at, how, failureCategory) => { clock = at; return runtime.recordTurn(projectId, runId, `turn-${runId}`, how, "Fixed result", { completedAtUtc: at, ...(failureCategory ? { failureCategory } : {}) }); },
    lost: at => { clock = at; return runtime.markRunUnknown(projectId, runId, "nobody knows"); } };
}
/** A Run, and what it delivered. */
async function deliver(taskId: string, at: string, session = sessionId): Promise<string> {
  const run = await runs(taskId, session, at), { runId } = run;
  await run.ends(at, "completed");
  const expectedVersion = await version(taskId), operationId = randomUUID();
  const intent = { artifactRef: `result-${runId}`, artifactRevision: runId, contentHash: deps.hasher.hash(runId), technicalResult: "passed" as const, technicalEvidence: "ran", reason: "Delivered" };
  await seedSealingWorkerSubmission(pool, projectId, taskId, runId, worker.actorId, operationId, expectedVersion, intent);
  return (await apply({ type: "delivery.record", operationId, taskId, runId, expectedVersion, ...intent }, worker)).revisionId!;
}
const observe = (taskId: string, deliveryId: string, result: "used" | "failed", reason: string, at: string) => { clock = at;
  return apply({ type: "observation.record", taskId, deliveryId, observer: checker.actorId, observerKind: "agent", result, evidence: "opened it", reason,
    ...(result === "used" ? { conditionResults: [{ number: 1, result: "passed", seen: "打开后看到了要的那一格" }] } : {}) }, checker); };
/** A Session that stood still, as the service writes it down: `source` is the Run or message it stood at. */
const stall = async (session: string, cause: string, from: string, to: string | null, source: string = randomUUID(), queued: { message?: string; entry?: string } = {}) => {
  const attentionId = randomUUID();
  await row("session_attention", { project_id: projectId, attention_id: attentionId, session_id: session, cause, event_id: randomUUID(), created_at: from });
  await row("session_stall_incident", { project_id: projectId, session_id: session, attention_id: attentionId, cause, source_id: source, started_at: from, resolved_at: to, cause_queue_entry_id: queued.entry ?? null, cause_message_id: queued.message ?? null });
};
/** The journal of a Run or a message Turn, by the function that writes it for every change of either. */
async function journal(table: "runtime_run" | "session_message_processing", of: Record<string, unknown>, states: Array<[state: string, at: string]>) {
  let previous: string | null = null;
  for (const [state, updated_at] of states) { await pool.query("SELECT append_session_observation_row($1,$2::jsonb,$3)", [table, JSON.stringify({ project_id: projectId, ...of, state, updated_at }), previous]); previous = state; }
}
/** A Run that ran and failed. */
async function fails(taskId: string, session: string, from: string, until: string, more: Record<string, unknown> = {}): Promise<string> {
  const runId = randomUUID(), state = String(more.state ?? "failed");
  await row("runtime_run", { project_id: projectId, run_id: runId, task_id: taskId, task_revision_id: randomUUID(), basis_set_id: randomUUID(), session_id: session, operation_id: randomUUID(), input: "x", input_hash: "a".repeat(64),
    state, version: 2, interrupt_requested: false, actor_id: "worker", execution_profile_snapshot: "{}", created_at: from, updated_at: until, ...more });
  await journal("runtime_run", { run_id: runId, session_id: session, task_id: taskId }, [["requested", from], ["dispatching", from], ["running", from], [state, until]]);
  return runId;
}
const message = async (taskId: string | null, session: string, at: string, state = "queued"): Promise<string> => {
  const messageId = randomUUID();
  await row("session_message", { project_id: projectId, message_id: messageId, operation_id: randomUUID(), target_kind: "owned", session_id: session, sender_actor_id: "lead", content: "x", context_task_id: taskId, context_task_revision_id: taskId && randomUUID(),
    state, version: 2, created_at: at, updated_at: at });
  return messageId;
};
/** The Turn of a message, for a Task or for none. */
async function turn(taskId: string | null, session: string, from: string, until: string, more: Record<string, unknown> = {}): Promise<string> {
  const messageId = await message(taskId, session, from, "failed"), processingId = randomUUID(), state = String(more.state ?? "failed");
  await row("session_message_processing", { project_id: projectId, processing_id: processingId, message_id: messageId, session_id: session, operation_id: randomUUID(), receiver_actor_id: "worker", state, read_only_policy_fingerprint: "a".repeat(64),
    version: 2, started_at: from, updated_at: until, ...more });
  await journal("session_message_processing", { processing_id: processingId, message_id: messageId, session_id: session }, [["dispatching", from], ["running", from], [state, until]]);
  return messageId;
}
const ask = (measure: NumbersQuery["measure"], more: Partial<NumbersQuery> = {}) => numbers({ store: project => new PgNumbers(pool, project), mayOpenTask: async () => true, mayOpenSession: async () => true, ownPeople: async () => new Map([[groups[0], [{ senderId: "boss", label: "老板" }]]]), whoStopped: async (_project, actorId) => actorId === "owner" || actorId === "lead" ? "hand" : "unknown",
  now: () => today }, lead, projectId, { ...asked, measure, ...more });

before(async () => {
  await migrate(url!, schema);
  // This database has had its tables for a month.
  await pool.query("UPDATE pgmigrations SET run_on='2026-10-20T00:00:00Z'");
  await apply({ type: "project.create", title: "Numbers" });
  const revisionId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',$4,'2027-01-01',$4)`, [projectId, roleId, revisionId, day(1)]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',$4,'2027-01-01')`, [projectId, roleId, revisionId, day(1)]);
    await client.query("COMMIT");
  } finally { client.release(); }
  for (const id of [sessionId, second, third, fourth]) {
    await apply({ type: "runtime.session.reserve", sessionId: id, roleId, cwd: `/tmp/numbers-${id}`, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, worker);
    await runtime.beginSessionCreate(projectId, id);
    const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(id)))!;
    await runtime.bindSession(projectId, id, { owner: "evoloop-codex-app-server", projectId, sessionId: id, roleId, cwd: saved.cwd, authorizationScope: "project", nativeThreadId: `thread-${id}`, nativeSessionId: `native-${id}`,
      resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  }
  for (const id of [own, groupSession, otherGroupSession]) await row("runtime_session", bare(id));
  await row("own_session", { project_id: projectId, own_session_id: randomUUID(), seat_id: randomUUID(), session_id: own, role_id: randomUUID(), title: "自己的", mode: "talk", cwd: "/tmp/numbers", model: "m", model_name: "m",
    runtime_provider: "codex", state: "open", owner_actor_id: "owner", first_message_id: randomUUID(), created_at: day(1), last_at: day(1) });
  for (const [i, groupId] of groups.entries()) await apply({ type: "message.group.register", groupId, provider: "wechat", connectionId: "wx", conversationId: `group-${i}@chatroom`, label: `群 ${i}`, audience: "agency",
    ownerActorId: "lead", sessionId: [groupSession, otherGroupSession][i], wake: "doorbell" });
});
after(async () => {
  await pool.end();
  const client = new pg.Client({ connectionString: url }); await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
});

test("Deliveries sent back, by when they were delivered", async () => {
  const [redone, waiting, elsewhere, early] = Array.from({ length: 4 }, () => randomUUID()) as [string, string, string, string];
  clock = day(1);
  for (const [taskId, title] of [[redone, "重做过的"], [waiting, "没跑起来的"], [elsewhere, "别处的"], [early, "早先的"]] as const) await create(taskId, title);

  // Sent out and delivered before; sent back only after: it counts before. Done again after, and good.
  await assign(redone, sessionId, day(2));
  const first = await deliver(redone, day(3));
  await observe(redone, first, "failed", "\n  打不开  \n第二行是细节", day(13));
  await observe(redone, first, "failed", "还是打不开", day(13, 1));
  // The Leader has it done again by the same Session: it is still the sending of day 2.
  clock = day(13, 2);
  for (const type of ["task.reopen", "task.start"]) await apply({ type, taskId: redone, expectedVersion: await version(redone), reason: "Once more" });
  await assign(redone, sessionId, day(13, 3));
  const again = await deliver(redone, day(14));
  const sent = await ask("work-stalled");
  assert.deepEqual([sent.before!.of, sent.after!.of], [1, 0]);
  const back = await ask("deliveries-sent-back");
  assert.equal(back.state, "answered");
  assert.deepEqual([back.before!.of, back.before!.hit, back.before!.items], [1, 1, [{ at: day(3), taskId: redone, title: "重做过的", deliveryId: first, reasons: ["打不开", "还是打不开"] }]]);
  assert.deepEqual([back.after!.state, back.after!.of, back.after!.hit], ["unjudged", 1, null]);
  await observe(redone, again, "used", "看到了", day(15));
  assert.deepEqual([(await ask("deliveries-sent-back")).after!.state, (await ask("deliveries-sent-back")).after!.hit], ["counted", 0]);
});

test("sent back to a Session that has a line, the service puts it there by itself, in the same moment: still the same sending", async () => {
  const taskId = randomUUID(), other = randomUUID(), was = await ask("work-stalled");
  clock = day(1);
  await create(taskId, "自动返工的"); await create(other, "先排着的");
  await assign(taskId, third, day(2));
  const deliveryId = await deliver(taskId, day(3), third);
  clock = day(4); await apply({ type: "line.append", sessionId: third, taskId: other, expectedTaskVersion: await version(other), reason: "排队" });
  await observe(taskId, deliveryId, "failed", "打不开", day(13));
  assert.deepEqual((await pool.query("SELECT source,appended_at FROM session_line_entry WHERE task_id=$1", [taskId])).rows, [{ source: "rework", appended_at: new Date(day(13)) }]);
  const now = await ask("work-stalled");
  assert.deepEqual([now.before!.of! - was.before!.of!, now.after!.of! - was.after!.of!], [2, 0]);
});

test("a Task without an assignment is sent out by its Run", async () => {
  const taskId = randomUUID(), before = (await ask("work-stalled")).before!.of;
  clock = day(6);
  await create(taskId, "直接开的");
  await deliver(taskId, day(7));
  assert.equal((await ask("work-stalled")).before!.of, before + 1);
});

test("work that stood still: by when it was sent out, at the Task the Turn was for, and not where somebody stopped it", async () => {
  const names = ["quota", "waits", "behind", "stopped", "asked", "unstarted", "refused", "outside", "person", "message", "returned", "back", "let go"] as const;
  const ids = Object.fromEntries(names.map(name => [name, randomUUID()])) as Record<typeof names[number], string>;
  const was = (await ask("work-stalled")).after!;
  clock = day(12);
  for (const name of names) await create(ids[name], name);
  await assign(ids.quota, sessionId, day(13));
  // Waits in the line of a Session: sent out, though it is assigned to nobody yet.
  const line = async (taskId: string, at: string) => { clock = at;
    return (await apply({ type: "line.append", sessionId: second, taskId, expectedTaskVersion: await version(taskId), reason: "排队" }) as unknown as { entityId: string }).entityId; };
  const first = await line(ids.waits, day(13, 1)); await line(ids.behind, day(13, 2));
  for (const [i, name] of (["stopped", "asked", "unstarted", "message", "returned"] as const).entries()) await assign(ids[name], sessionId, day(13, 3 + i));
  await row("task_session_assignment_revision", { project_id: projectId, task_id: ids.outside, version: 1, target_kind: "external", target_id: randomUUID(), state: "assigned", task_revision_id: randomUUID(), actor_id: "lead", reason: "x", updated_at: day(13) });
  let version_ = 0;
  const hand = (taskId: string, state: string, at: string) => row("task_handoff_revision", { project_id: projectId, task_id: taskId, task_revision_id: randomUUID(), version: ++version_, team_version: 1, recipient_actor_id: "somebody", assigned_by: "lead", actor_id: "lead",
    state, note: "x", at });
  await hand(ids.person, "assigned", day(13));
  // Given back and given out once more, to the same person.
  for (const [taskId, state] of [[ids.back, "returned"], [ids["let go"], "released"]] as const) { await hand(taskId, "assigned", day(2)); await hand(taskId, state, day(3)); await hand(taskId, "assigned", day(13)); }
  const sent = (await ask("work-stalled")).after!;
  assert.deepEqual([sent.of! - was.of!, sent.state, sent.hit], [8, "counted", 0]);
  assert.match(sent.words, /另有 4 件派给真人或外面的，没算$/);

  await stall(sessionId, "recovery_blocked", day(14, 1), day(14, 3), await fails(ids.quota, sessionId, day(14), day(14, 1), { failure_category: "quota_exhausted" }));
  await stall(second, "idle_queue", day(14, 1), null, second, { entry: first });
  // A Run the owner interrupted; that is an event of the Run. And one that was asked to stop.
  const pressed = await fails(ids.stopped, sessionId, day(15), day(15, 1), { state: "interrupted", native_turn_id: "turn-x", interrupt_requested: true });
  await row("runtime_record_event", { project_id: projectId, event_id: randomUUID(), run_id: pressed, session_id: sessionId, kind: "run.interruptRequested", detail: "x", actor_id: "owner", created_at: day(15) });
  await stall(sessionId, "recovery_blocked", day(15, 1), day(15, 5), pressed);
  await stall(sessionId, "recovery_blocked", day(15, 7), day(15, 8), await fails(ids.asked, sessionId, day(15, 6), day(15, 7), { state: "interrupted", native_turn_id: "turn-z", stop_requested_at: day(15, 6), stop_reason: "x", stop_requested_by: "lead" }));
  // A start that failed twice before one did not.
  const refuse = (taskId: string, at: string) => row("session_start_event", { project_id: projectId, session_id: sessionId, cause: "BUSINESS_IDENTITY_UNBOUND", source: "refusal", task_id: taskId, task_revision_id: randomUUID(), occurred_at: at });
  for (const hour of [1, 2]) await refuse(ids.unstarted, day(16, hour));
  const again = await fails(ids.unstarted, sessionId, day(16, 3), day(16, 4));
  await row("session_start_event", { project_id: projectId, session_id: sessionId, cause: "THREAD_UNAVAILABLE", source: "run", run_id: again, task_id: ids.unstarted, task_revision_id: randomUUID(), occurred_at: day(16, 4) });
  await fails(ids.unstarted, sessionId, day(16, 5), day(16, 6), { state: "completed", native_turn_id: "turn-y" });
  // Assigned to nobody, and refused before there was a Run: that is all there is of it.
  await refuse(ids.refused, day(16, 7));
  // A message about a Task whose end nobody knows; one of nothing in hand; one the owner stopped; and one that only waited behind work.
  await stall(sessionId, "message_unknown", day(17, 1), day(17, 2), await turn(ids.message, sessionId, day(17), day(17, 1), { state: "unknown" }));
  await stall(sessionId, "recovery_blocked", day(17, 4), day(17, 5), await turn(null, sessionId, day(17, 3), day(17, 4), { failure: "x" }));
  await stall(sessionId, "recovery_blocked", day(17, 7), day(17, 8), await turn(null, sessionId, day(17, 6), day(17, 7), { interrupt_operation_id: randomUUID(), interrupt_actor_id: "owner", interrupt_reason: "x", interrupt_requested_at: day(17, 6) }));
  await turn(null, sessionId, day(18), day(18, 5), { state: "completed", response: "x" });
  await stall(sessionId, "queue_overdue", day(18, 1), day(18, 5));
  await stall(own, "recovery_blocked", day(18), null);
  // The Session gave it back out of its line; what it stood at after that was not in its hands.
  await row("session_line_entry", { project_id: projectId, entry_id: randomUUID(), session_id: sessionId, task_id: ids.returned, position: 9, state: "withdrawn", withdrawn_reason: "returned: x", source: "leader", source_actor_id: "lead", attempt: 0, step_try: 0, release_rule: "run_end",
    version: 2, appended_at: day(13, 7), updated_at: day(13, 9) });
  await stall(sessionId, "recovery_blocked", day(13, 11), day(13, 12), await fails(ids.returned, sessionId, day(13, 10), day(13, 11)));
  const still = (await ask("work-stalled")).after!;
  const title = new Map<string, string>(names.map(name => [ids[name], name]));
  assert.deepEqual(still.items.map(item => [title.get(item.taskId!), item.causes, item.times, item.stillStalled]), [["returned", ["unread"], 1, false], ["message", ["outcome_unknown"], 1, false], ["waits", ["not_started"], 1, true], ["quota", ["quota_exhausted"], 1, false]]);
  assert.deepEqual(still.unstarted!.items.map(item => [title.get(item.taskId!), item.causes, item.times, item.stillStalled]), [["refused", ["BUSINESS_IDENTITY_UNBOUND"], 1, true], ["unstarted", ["BUSINESS_IDENTITY_UNBOUND", "THREAD_UNAVAILABLE"], 1, false]]);
  assert.deepEqual(still.items.filter(item => item.taskId === ids.returned).map(item => item.at), [day(13, 10)], "sent out once more by the Run that followed");
  assert.deepEqual([still.of, still.hit, still.unstarted!.hit], [sent.of! + 1, 4, 2]);
  assert.match(still.words, /4 件停住过，共 4 回（.*额度用完 1 件.*），1 件还没解开；2 件没能开工，共 2 回（.*），1 件还没解开。同一件可能两边都有，不能相加；另有 2 件是人按停的；另有 1 回停住时没挂在活上；另有 4 件派给真人或外面的，没算$/);

  // Taken out of the line, it is in nobody's hands, and no longer stands.
  clock = day(19);
  const entry = (await uow.read(projectId, reader => reader.sessionLines!.getSessionLineEntry(first)))!;
  await apply({ type: "line.remove", entryId: first, expectedVersion: entry.version, reason: "先不做" });
  const out = (await ask("work-stalled")).after!;
  assert.deepEqual([out.items.filter(item => item.stillStalled), out.of, out.hit], [[], still.of, still.hit], "what was sent out stays counted, whatever became of it");
  // Nor does it when the Task is given up.
  await apply({ type: "task.cancel", taskId: ids.behind, expectedVersion: await version(ids.behind), reason: "不做了" });
  assert.equal((await ask("work-stalled")).after!.of, still.of);
});

test("why nothing began: by the journal the service writes, whoever asks and whenever", async () => {
  const names = ["lost", "older", "asks", "held", "tried", "reserved", "asked", "follows", "kept"] as const, ids = Object.fromEntries(names.map(name => [name, randomUUID()])) as Record<typeof names[number], string>;
  clock = day(12);
  for (const name of names) await create(ids[name], name);
  const found = async () => { const { items, words } = (await ask("work-stalled")).after!; return [names.flatMap(name => items.filter(item => item.taskId === ids[name]).map(item => [name, ...item.causes!, item.times])), Number(/另有 (\d+) 回停住时/.exec(words)?.[1] ?? 0)] as const; };
  const [, idle] = await found();
  // Its end was lost at 2 and found at 5; the row says 5.
  await assign(ids.lost, third, day(13));
  const run = await runs(ids.lost, third, day(13, 1));
  await run.lost(day(13, 2));
  await stall(third, "queue_overdue", day(13, 1), day(13, 6), randomUUID());
  assert.deepEqual(await found(), [[["lost", "outcome_unknown", 1]], idle]);
  await run.ends(day(13, 5), "completed");
  assert.deepEqual(await found(), [[["lost", "outcome_unknown", 1]], idle], "the same when it is known");
  // Of a message and work in the line, the older goes first.
  clock = day(14);
  const entry = (await apply({ type: "line.append", sessionId: third, taskId: ids.older, expectedTaskVersion: await version(ids.older), reason: "排队" }) as unknown as { entityId: string }).entityId;
  await stall(third, "idle_queue", day(14, 1), day(14, 2), third, { entry, message: await message(null, third, day(13, 23)) });
  assert.deepEqual(await found(), [[["lost", "outcome_unknown", 1]], idle + 1], "the message is about no Task");
  await stall(third, "idle_queue", day(14, 3), day(14, 4), third, { entry, message: await message(null, third, day(14, 1)) });
  assert.deepEqual(await found(), [[["lost", "outcome_unknown", 1], ["older", "not_started", 1]], idle + 1]);
  // What waits is a message about a Task; what it waits for is the quota of the provider, which another Session had used up.
  for (const name of ["asks", "held", "tried", "reserved"] as const) await assign(ids[name], third, day(15));
  const asks = await message(ids.asks, third, day(15, 1)), held = await message(ids.held, third, day(15, 3));
  await stall(third, "queue_overdue", day(15, 1), day(15, 2), asks, { message: asks });
  await row("runtime_provider_hold", { project_id: projectId, hold_id: randomUUID(), provider: "codex", state: "released", category: "quota_exhausted", reason: "x", version: 2, opened_at: day(15, 3), released_at: day(15, 4), released_by: "owner" });
  await stall(third, "queue_overdue", day(15, 3), day(15, 4), held, { message: held });
  // A message put back in the queue after a rate limit: its row is gone, what it ran is kept.
  const tried = await message(ids.tried, third, day(16)), processingId = randomUUID();
  await journal("session_message_processing", { processing_id: processingId, message_id: tried, session_id: third }, [["dispatching", day(16)], ["running", day(16)], ["removed", day(16)]]);
  await row("session_message_rate_limited_attempt", { project_id: projectId, message_id: tried, attempt: 1, message_version: 1, processing_id: processingId, operation_id: randomUUID(), session_id: third, native_turn_id: "turn-t", failure_category: "rate_limited", failure: "x",
    started_at: day(16), failed_at: day(16, 1), retry_at: day(16, 2), processing: "{}" });
  await stall(third, "queue_overdue", day(16), day(16, 1), tried, { message: tried });
  assert.deepEqual(await found(), [[["lost", "outcome_unknown", 1], ["older", "not_started", 1], ["asks", "not_started", 1], ["held", "quota_exhausted", 1]], idle + 1], "an hour of work is not an hour of standing");
  await stall(third, "queue_overdue", day(16), day(16, 2), tried, { message: tried });
  assert.deepEqual((await found())[0].at(-1), ["tried", "rate_limited", 1]);
  // Reserved, and nothing dispatches it: it stands at that one, whatever waits behind.
  const runId = randomUUID();
  await row("runtime_run", { project_id: projectId, run_id: runId, task_id: ids.reserved, task_revision_id: randomUUID(), basis_set_id: randomUUID(), session_id: third, operation_id: randomUUID(), input: "x", input_hash: "a".repeat(64),
    state: "failed", version: 2, interrupt_requested: false, actor_id: "worker", execution_profile_snapshot: "{}", created_at: day(17), updated_at: day(17, 3) });
  await journal("runtime_run", { run_id: runId, session_id: third, task_id: ids.reserved }, [["requested", day(17)], ["failed", day(17, 3)]]);
  await stall(third, "queue_overdue", day(17, 1), day(17, 2), asks, { message: asks });
  assert.deepEqual((await found())[0].slice(2), [["asks", "not_started", 1], ["held", "quota_exhausted", 1], ["tried", "rate_limited", 1], ["reserved", "not_started", 1]]);
  // A Run somebody asked to stop leaves the Session open: what comes next and does not begin stands. It came to the line before the message that is written down.
  await assign(ids.asked, fourth, day(17)); await assign(ids.kept, fourth, day(17));
  clock = day(17, 1);
  const follows = (await apply({ type: "line.append", sessionId: fourth, taskId: ids.follows, expectedTaskVersion: await version(ids.follows), reason: "排队" }) as unknown as { entityId: string }).entityId;
  await fails(ids.asked, fourth, day(17, 2), day(17, 3), { state: "interrupted", native_turn_id: "turn-m", stop_requested_at: day(17, 2), stop_reason: "x", stop_requested_by: "lead" });
  const kept = await message(ids.kept, fourth, day(17, 2));
  await stall(fourth, "queue_overdue", day(17, 2), null, kept, { message: kept, entry: follows });
  assert.deepEqual((await found())[0].slice(-1), [["follows", "not_started", 1]]);
  // A Run that was turned away before it could begin says why where that was written down.
  const refused = await fails(ids.reserved, third, day(18), day(18, 1));
  await row("session_start_event", { project_id: projectId, session_id: third, cause: "TASK_CHANGED", source: "run", run_id: refused, task_id: ids.reserved, task_revision_id: randomUUID(), occurred_at: day(18, 1) });
  await stall(third, "recovery_blocked", day(18, 1), day(18, 2), refused);
  assert.deepEqual((await found())[0].slice(-2), [["reserved", "not_started", "TASK_CHANGED", 2], ["follows", "not_started", 1]]);
  // Closed at a Turn while a message waited, and opened by a decision: from then on it is the message that does not begin.
  const again = await message(ids.tried, third, day(18, 3));
  await fails(ids.reserved, third, day(18, 3), day(18, 4), { failure_category: "native_failure" });
  await row("session_recovery_decision", { project_id: projectId, decision_id: randomUUID(), session_id: third, kind: "resume", expected_gate_version: 1, cause_id: randomUUID(), resume_message_id: again, actor_id: "lead", reason: "x", evidence_ref: "x", created_at: day(18, 5) });
  await stall(third, "queue_overdue", day(18, 3), day(18, 8), again, { message: again });
  assert.deepEqual((await found())[0].slice(-3), [["tried", "rate_limited", "not_started", 2], ["reserved", "not_started", "TASK_CHANGED", "native_failure", 3], ["follows", "not_started", 1]]);
  // A message about nothing waits for hours; what began meanwhile had come long before by its place in the line, or by when its message was sent, or only just.
  const [before, beside] = await found(), entryOf = (more: Record<string, unknown>, at: string) => row("session_line_entry", { project_id: projectId, entry_id: randomUUID(), session_id: third, task_id: ids.asks, position: 90, state: "started", source: "leader",
    source_actor_id: "lead", attempt: 0, step_try: 0, release_rule: "run_end", version: 2, appended_at: at, updated_at: at, ...more });
  await stall(third, "queue_overdue", day(19), day(19, 9), randomUUID());
  await entryOf({ run_id: await fails(ids.asks, third, day(19, 1), day(19, 2), { state: "completed", native_turn_id: "turn-n" }) }, day(18, 9));
  await entryOf({ run_id: randomUUID(), message_id: await turn(ids.asks, third, day(19, 3), day(19, 4), { state: "completed", response: "x" }) }, day(18, 9));
  await fails(ids.asks, third, day(19, 5), day(19, 6), { state: "completed", native_turn_id: "turn-o" });
  await turn(ids.asks, third, day(19, 7), day(19, 9), { state: "completed", response: "x" });
  assert.deepEqual(await found(), [before.map(([name, ...rest]) => name === "asks" ? ["asks", "not_started", 3] : [name, ...rest]), beside + 2]);
});

test("platform rejections: Turns that asked the platform, by when they started", async () => {
  const store = new PgGroupHarness(pool, projectId), code = "EXAMPLE_CODE";
  const reject = (errorCode: string, orderRef: string): PlatformRejection => ({ code: errorCode, orderRef, accountRef: null, operation: "order.lock", httpStatus: 409, source: "envelope" });
  let n = 0;
  const turn = async (at: string, rejections: PlatformRejection[], asked = 3, readState: "read" | "unreadable" | null = "read", group = 0) => {
    const turnId = `turn-${++n}`, messageId = randomUUID(), session = [groupSession, otherGroupSession][group]!;
    await row("session_message_processing", { project_id: projectId, processing_id: randomUUID(), message_id: messageId, session_id: session, operation_id: randomUUID(), receiver_actor_id: "assistant", state: "completed",
      native_turn_id: turnId, read_only_policy_fingerprint: "a".repeat(64), version: 1, started_at: at, updated_at: at });
    if (readState) assert.equal(await store.recordObservation({ turn: { groupId: groups[group]!, sessionId: session, turnId, messageId, startedAt: at, settledAt: at, conversationId: null }, readState,
      itemCount: readState === "read" ? 7 : 0, platformResults: readState === "read" ? asked : 0, rejections, observedAt: today }, 99), true);
    return turnId;
  };
  assert.deepEqual([(await ask("platform-rejections", { code })).after!.state], ["unread"], "nobody has looked yet");
  await turn(day(1), []);
  const twice = await turn(day(2), [reject(code, "A"), reject(code, "B"), reject(code, "B"), reject("OTHER", "A")]);
  const later = await turn(day(3), [reject("OTHER", "A"), reject(code, "D")]);
  await turn(day(8), [], 0);
  await turn(day(9), [reject(code, "C")]);
  await turn(day(10), [reject(code, "C")]);
  const last = await turn(day(12), [reject(code, "C")], 1, "read", 1);
  await turn(day(13), []);
  await turn(day(14), [], 0, "unreadable");
  await turn(day(15), [], 0, null);
  const found = await ask("platform-rejections", { code });
  assert.deepEqual([found.before!.of, found.before!.hit, found.before!.items], [3, 2, [{ sessionId: groupSession, turnId: later, at: day(3), times: 1 }, { sessionId: groupSession, turnId: twice, at: day(2), times: 2 }]],
    "the newest first; one order in one Turn is once, and a Turn that asked nothing is not in the share");
  assert.deepEqual([found.after!.of, found.after!.hit, found.after!.items.map(item => [item.sessionId, item.turnId])], [2, 1, [[otherGroupSession, last]]]);
  assert.equal(found.after!.words, "2 轮跟平台打过交道，1 轮退过，一共退了 1 次；另有 1 轮读不出来；另有 1 轮没看过");
  assert.equal((await ask("platform-rejections", { code: code.toLowerCase() })).before!.hit, 0, "another code");
});

test("the first word in a group: what they said, what its assistant sent through the gate or past it, and its Turns", async () => {
  const at = (on: number, minutes: number) => new Date(Date.parse(day(on)) + minutes * 60_000).toISOString(), store = new PgGroupOutbound(pool, projectId), harness = new PgGroupHarness(pool, projectId);
  const word = (n: number, sentAt: string | null, text = "单子好了吗", more: { group?: number; seen?: string; sender?: string } = {}) =>
    store.recordIncoming(groups[more.group ?? 0]!, [{ cursor: String(n), sender: more.sender ?? "other", text, sentAt }], more.seen ?? at(16, 0), { keepText: true });
  const send = async (when: string, how: "sent" | "failed" | "pending" | "blocked", group = 0, judged?: string) => {
    const outboundId = randomUUID();
    await store.save({ outboundId, groupId: groups[group]!, sessionId: [groupSession, otherGroupSession][group]!, text: "好了", kind: "message", verdict: how === "blocked" ? "blocked" : "pass", rules: how === "blocked" ? ["too_long"] : [], findings: [],
      isQuestion: false, withResult: false, seenCursor: null, actorId: "assistant", createdAt: how === "pending" ? when : judged ?? new Date(Date.parse(when) - 60_000).toISOString() });
    if (how === "sent" || how === "failed") await store.markSent(outboundId, { sent: how === "sent", detail: null, at: when });
  };
  /** A Turn of the assistant, looked at afterwards. */
  const turn = async (turnId: string, from: string, until: string, bypassSends = 0, bypassSentAt?: Array<string | null>, session = groupSession, group = groups[0]) => {
    const messageId = randomUUID();
    await journal("session_message_processing", { processing_id: randomUUID(), message_id: messageId, session_id: session }, [["dispatching", from], ["running", from], ["completed", until]]);
    assert.equal(await harness.recordObservation({ turn: { groupId: group, sessionId: session, turnId, messageId, startedAt: from, settledAt: until, conversationId: null }, readState: "read", itemCount: 1, platformResults: 0, bypassSends, bypassSentAt, rejections: [], observedAt: until }, 99), true);
  };
  assert.deepEqual([(await ask("group-first-reply")).before!.state, (await ask("group-first-reply")).after!.state], ["unread", "unread"], "nothing is kept yet");
  // Read on the 5th: what was said before that can be read back only as far as it was seen then.
  await word(1, at(5, 0), "单子好了吗", { seen: at(5, 1) });
  await turn("first-1", at(5, 1), at(5, 30));
  await send(at(5, 4), "sent");
  await word(2, at(13, 0)); await word(3, at(13, 5), "收到");
  await send(at(13, 2), "blocked"); await send(at(13, 3), "failed"); await send(at(13, 14), "sent");
  await word(4, at(13, 100), "收到"); await turn("first-2", at(13, 101), at(13, 109), 2);
  await word(5, at(14, 0)); await turn("first-3", at(14, -1), at(14, 30), 1, []);
  // Past the gate: one time that was noted, one that was not though the message went out, and the one before there were such times.
  await word(10, at(14, 200)); await turn("first-4", at(14, 201), at(14, 230), 3, [at(14, 203), at(14, 220)]);
  await word(11, at(14, 400)); await turn("first-5", at(14, 401), at(14, 430), 1, [null]);
  await word(6, at(15, 0)); await send(at(15, 1), "pending");
  // A result written down two hours late: it was sent somewhen between.
  await word(12, at(15, 600)); await turn("first-7", at(15, 601), at(15, 610)); await send(at(15, 720), "sent", 0, at(15, 602));
  // In a Turn of the Session the group had before.
  await turn("first-6", at(14, 600), at(14, 640), 0, [], otherGroupSession); await word(13, at(14, 601));
  // Read by the assistant of the other group when it first came, days later.
  await word(14, at(6, 0), "单子好了吗", { group: 1 });
  await word(7, null, "单子好了吗", { seen: at(16, 0) });
  await word(8, at(15, 200), "单子好了吗", { sender: "boss" });
  await word(9, at(15, 400), "单子好了吗", { group: 1 }); await send(at(15, 401), "sent", 0);
  const found = await ask("group-first-reply");
  assert.deepEqual([found.before!.of, found.before!.hit, found.before!.replies!.half], [1, 0, 4]);
  assert.deepEqual([found.after!.of, found.after!.hit, found.after!.replies], [9, 4, { unanswered: 3, unsure: 2, half: 30, busy: { of: 2, hit: 2, unanswered: 2, unsure: 0, half: null }, idle: { of: 7, hit: 2, unanswered: 1, unsure: 2, half: 14 }, ours: { of: 0, hit: 0, unanswered: 0, unsure: 0, half: null } }]);
  assert.deepEqual(found.after!.items, [{ at: at(15, 400), sessionId: otherGroupSession, waited: null, busy: false }, { at: at(14, 601), sessionId: groupSession, waited: null, busy: true }, { at: at(14, 0), sessionId: groupSession, waited: null, busy: true }, { at: at(13, 0), sessionId: groupSession, waited: 14, busy: false }]);
  assert.match(found.after!.words, /；另有 1 段没回，也不像在问，没算；另有 1 句来话没带时间，没算；另有 1 个群这段里一句发话都没记到，先核发送命令认不认得；另有 1 轮读不出来；另有 1 轮没看过$/);
  assert.match(found.before!.words, /闲着的，1 段慢了 0 段；另有 1 句来话是群助手接手以前说的，没算$/, "and that group had nobody to keep anything of it then");
  assert.match(found.words.at(-1)!, /^群里来话只留一段时间，2026-11-05 08:01.*以前的不全。$/);
  const talk = await new PgNumbers(pool, projectId).at(reads => reads.groupTalk({ from: at(5, 0), to: at(13, 101) }));
  assert.deepEqual([talk.heard.map(one => [one.at, one.text]), talk.sent.map(one => [one.at, one.turnId])], [[[at(5, 0), "单子好了吗"], [at(6, 0), "单子好了吗"], [at(13, 0), "单子好了吗"], [at(13, 5), null], [at(13, 100), null]], [[at(5, 4), "first-1"], [at(13, 14), null]]], "the end is not in it, and what asks nothing is not read");
  assert.deepEqual(groups.map(id => talk.groups.find(one => one.groupId === id)!.since), [day(1), at(11, 23 * 60)], "since the group was there, and not before an hour ahead of the first Turn that was looked at");
  assert.deepEqual((await new PgNumbers(pool, projectId).at(reads => reads.groupTalk({ from: at(15, 600), to: at(15, 721) }))).sent.map(one => [one.from, one.at, one.turnId]), [[at(15, 602), at(15, 720), "first-7"]], "in the Turn it was judged in");
  // It was kept before it was written down when it was said.
  await pool.query("UPDATE pgmigrations SET run_on='2026-11-10T00:00:00Z' WHERE name LIKE '215%'");
  try { assert.equal((await ask("group-first-reply")).before!.state, "unread"); } finally { await pool.query("UPDATE pgmigrations SET run_on='2026-10-20T00:00:00Z' WHERE name LIKE '215%'"); }
  // The assistant of the other group sends with a script of its own: whether that was noted is up to what the configuration takes for a send command.
  const looked = async (turnId: string, sendCommand: string, exitCode = 0) => {
    const items = [{ type: "commandExecution", command: "python3 tools/example.py say --id 1 --text 好了", aggregatedOutput: "", exitCode, status: "completed", startedAt: at(15, 404) }];
    const facts = recognizeTurn(items, [], { readCommand: "example\\.py read", sendCommand });
    await turn(turnId, at(15, 402), at(15, 410), facts.directSends, facts.directSentAt, otherGroupSession, groups[1]);
    const { of, hit, words } = (await ask("group-first-reply")).after!;
    return [of, hit, /另有 (\d+) 个群这段里一句发话都没记到，先核发送命令认不认得/.exec(words)?.[1]];
  };
  const never = (from: string, to: string) => new PgNumbers(pool, projectId).at(reads => reads.groupsNeverPastGate({ from, to }));
  assert.deepEqual(await looked("first-8", "another\\.py say"), [9, 4, "1"], "it takes something else for one: that is no reply, and it is said that this is to be looked at first");
  assert.deepEqual([await never(at(15, 410), at(15, 500)), await never(at(15, 300), at(15, 402)), await never(at(15, 300), at(15, 403))], [[groups[1]], [], [groups[1]]], "a Turn that ran at some time in it");
  await harness.recordObservation({ turn: { groupId: groups[1], sessionId: otherGroupSession, turnId: "first-9", messageId: randomUUID(), startedAt: at(15, 440), settledAt: at(15, 450), conversationId: null }, readState: "unreadable", itemCount: 0, platformResults: 0, rejections: [], observedAt: at(15, 450) }, 99);
  assert.deepEqual(await never(at(15, 411), at(15, 500)), [], "it was looked at, and could not be read");
  assert.deepEqual(await looked("first-10", "example\\.py say", 1), [9, 4, undefined], "it knows the command, which did not send");
  assert.deepEqual(await looked("first-11", "example\\.py say"), [9, 3, undefined]);
  await pool.query("UPDATE group_turn_observation SET bypass_sends=NULL,bypass_sent_at=NULL WHERE group_id=$1", [groups[1]]);
  assert.deepEqual(await never(at(15, 300), at(15, 403)), [], "from before that was counted: nobody knows");
});

test("real use that went badly, by when it was used; before there was such a record, none is no answer", async () => {
  const [good, bad, unused] = Array.from({ length: 3 }, () => randomUUID()) as [string, string, string], tasks = new Map<string, string>();
  for (const [deliveryId, at] of [[good, day(13)], [bad, day(3)], [unused, day(14)]] as const) {
    const taskId = randomUUID(); tasks.set(deliveryId, taskId);
    clock = day(1); await create(taskId, "用起来");
    await row("task_handover", { project_id: projectId, task_id: taskId, delivery_id: deliveryId, task_revision_id: randomUUID(), handed_over_at: at });
  }
  const use = (deliveryId: string, at: string, result: string) => row("task_live_use", { project_id: projectId, live_use_id: randomUUID(), task_id: tasks.get(deliveryId), task_revision_id: randomUUID(), delivery_id: deliveryId,
    actor_id: "owner", used_at: at, used_where: "页面", seen: "看到了", result, created_at: today });
  await use(good, day(14), "good"); await use(bad, day(15), "bad"); await use(bad, day(16), "good");
  const found = await ask("bad-use");
  assert.deepEqual([found.after!.of, found.after!.hit, found.after!.items], [3, 1, [{ at: day(15), taskId: tasks.get(bad), title: "用起来", deliveryId: bad }]]);
  assert.equal(found.after!.words, "真用记了 3 次，1 次不好；另有 1 件交了还没人用");
  assert.equal(found.before!.words, "还没碰上，这段里一回也没有，没法比", "what was handed over before has been used since");
  await pool.query("UPDATE pgmigrations SET run_on=$1 WHERE name='200_live_use'", [day(10)]);
  const younger = await ask("bad-use");
  assert.deepEqual([younger.before!.state, younger.after!.state, younger.words.length], ["unread", "counted", 3]);
});

test("a query that takes too long is no number, writes are refused, and the connection is good again after either", async () => {
  const lock = await pool.connect();
  try {
    await lock.query("BEGIN"); await lock.query("LOCK TABLE task_live_use IN ACCESS EXCLUSIVE MODE");
    const slow = new PgNumbers(pool, projectId, 100);
    await assert.rejects(slow.at(reads => reads.uses({ from: day(1), to: day(9) })), NumbersTooSlow);
    assert.equal((await slow.at(reads => reads.platformTurns({ from: day(1), to: day(9) }, "X"))).of, 3);
  } finally { await lock.query("ROLLBACK"); lock.release(); }
  const client = (reads: NumbersReads) => (reads as unknown as { client: pg.PoolClient }).client;
  await assert.rejects(new PgNumbers(pool, projectId).at(reads => client(reads).query("DELETE FROM task_live_use")), /read-only transaction/);
  assert.equal((await pool.query("SHOW statement_timeout")).rows[0].statement_timeout, "0", "the limit is gone with its transaction");
});

test("the Sessions of groups: not of one that is retired, nor a closed one", async () => {
  const store = new PgNumbers(pool, projectId);
  assert.deepEqual((await store.groupSessions()).toSorted(), [groupSession, otherGroupSession].toSorted());
  assert.deepEqual(await new PgNumbers(pool, randomUUID()).groupSessions(), []);
  await pool.query("UPDATE message_group SET state='retired' WHERE group_id=$1", [groups[1]]);
  assert.deepEqual(await store.groupSessions(), [groupSession]);
  const shut = randomUUID();
  await row("runtime_session", { ...bare(shut), state: "closed" });
  await row("message_group", { project_id: projectId, group_id: randomUUID(), provider: "wechat", connection_id: "wx", conversation_id: "shut@chatroom", conversation_kind: "group", label: "群 2", audience: "agency", owner_actor_id: "lead",
    session_id: shut, wake: "doorbell", reply_limit_minutes: 10, state: "active", changed_by: "lead", registered_by: "lead", version: 1, created_at: day(1), updated_at: day(1) });
  assert.deepEqual(await store.groupSessions(), [groupSession]);
});

test("since when something is written down does not hang on the time zone of the service", async () => {
  await pool.query("UPDATE pgmigrations SET run_on='2026-11-05T00:00:00' WHERE name='158_session_idle_queue_attention'");
  for (const zone of ["UTC", "Asia/Shanghai"]) {
    const there = new pg.Pool({ connectionString: url, options: `-c search_path=${schema} -c TimeZone=${zone}` });
    try { assert.equal(await new PgNumbers(there, projectId).at(reads => reads.stallsSince()), zone === "UTC" ? "2026-11-05T00:00:00.000Z" : "2026-11-04T16:00:00.000Z"); } finally { await there.end(); }
  }
});

test("what is handed on: every step of a Task, the Turns by the journal of each, and who stopped them", async () => {
  const [all, waits, ran, halted, talked] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string], [quiet, other] = [randomUUID(), randomUUID()] as const;
  clock = day(1);
  for (const taskId of [all, waits, ran, halted, talked]) { await create(taskId, "从头到尾"); await assign(taskId, second, day(2)); }
  for (const id of [quiet, other]) await row("runtime_session", bare(id));
  const deliveryId = await deliver(all, day(3), second);
  await observe(all, deliveryId, "failed", "打不开", day(4));
  await row("task_live_use", { project_id: projectId, live_use_id: randomUUID(), task_id: all, task_revision_id: randomUUID(), delivery_id: deliveryId, actor_id: "owner", used_at: day(5), used_where: "页面", seen: "看到了", result: "bad", created_at: day(5) });
  await row("task_session_assignment_revision", { project_id: projectId, task_id: all, version: 99, target_kind: "owned", target_id: second, state: "released", task_revision_id: randomUUID(), actor_id: "lead", reason: "x", updated_at: day(6) });
  clock = day(7);
  await apply({ type: "task.cancel", taskId: all, expectedVersion: await version(all), reason: "不做了" });
  const read = (from: string, back = true) => new PgNumbers(pool, projectId).at(reads => reads.work({ from, to: today }, () => back));
  const steps = async (back?: boolean) => [...new Set((await read(day(1), back)).steps.flatMap(step => step.taskId === all ? [`${step.at} ${step.kind}`] : []))].toSorted();
  // The service puts it back in the line by itself, and takes it from the Session when it is given up.
  const back = `${day(4)} sentBack`, told = [`${day(2)} dispatched`, `${day(3)} dispatched`, `${day(3)} delivered`, back, `${day(4)} lined`, `${day(5)} sentBack`, `${day(6)} released`, `${day(7)} closed`, `${day(7)} released`].toSorted();
  assert.deepEqual(await steps(), told);
  assert.deepEqual(await steps(false), told.filter(step => step !== back), "whether a remark sends it back is not for the query to say");

  // Sent out long before; what waits, what ran and what somebody stopped since then is asked about all the same.
  await stall(quiet, "queue_overdue", day(13), day(16), randomUUID(), { message: await message(waits, quiet, day(13)) });
  await stall(other, "queue_overdue", day(13), day(16), randomUUID());
  const [run, beside] = [randomUUID(), randomUUID()] as const;
  for (const [runId, id, state] of [[run, quiet, "completed"], [beside, other, "running"]] as const) await row("runtime_run", { project_id: projectId, run_id: runId, task_id: ran, task_revision_id: randomUUID(), basis_set_id: randomUUID(), session_id: id, operation_id: randomUUID(), input: "x",
    input_hash: "a".repeat(64), state, version: 2, interrupt_requested: false, actor_id: "worker", execution_profile_snapshot: "{}", created_at: day(13), updated_at: day(16), native_turn_id: `turn-${runId}` });
  // Its start could not be sent the first time. Meanwhile a Run of another Session goes on.
  const of = { run_id: run, session_id: quiet, task_id: ran };
  await journal("runtime_run", of, [["requested", day(13)], ["dispatching", day(13, 1)], ["requested", day(13, 2)], ["dispatching", day(13, 3)]]);
  await journal("runtime_run", { run_id: beside, session_id: other, task_id: ran }, [["running", day(13, 4)]]);
  await pool.query("SELECT append_session_observation_row('runtime_run',$1::jsonb,'dispatching')", [JSON.stringify({ project_id: projectId, ...of, state: "running", updated_at: day(13, 5) })]);
  await pool.query("SELECT append_session_observation_row('runtime_run',$1::jsonb,'running')", [JSON.stringify({ project_id: projectId, ...of, state: "completed", updated_at: day(13, 6) })]);
  // A message that waited for a day before it had its Turn, and one that was put back after a rate limit.
  const waited = await message(null, quiet, day(13)), limited = await message(null, quiet, day(15)), processingId = randomUUID();
  await journal("session_message_processing", { processing_id: randomUUID(), message_id: waited, session_id: quiet }, [["dispatching", day(14)], ["running", day(14)], ["completed", day(14, 1)]]);
  await journal("session_message_processing", { processing_id: processingId, message_id: limited, session_id: quiet }, [["dispatching", day(15)], ["running", day(15)], ["removed", day(15, 2)]]);
  await row("session_message_rate_limited_attempt", { project_id: projectId, message_id: limited, attempt: 1, message_version: 1, processing_id: processingId, operation_id: randomUUID(), session_id: quiet, native_turn_id: "turn-k", failure_category: "rate_limited", failure: "x",
    started_at: day(15), failed_at: day(15, 1), retry_at: day(15, 3), processing: "{}" });
  // Three Turns that somebody stopped: by the stop of a Run, by its interruption, and that of a message.
  const stopped = await fails(halted, quiet, day(17), day(17, 1), { state: "interrupted", native_turn_id: "turn-l", stop_requested_at: day(17), stop_reason: "x", stop_requested_by: "lead" });
  const pressed = await fails(halted, quiet, day(18), day(18, 1), { state: "interrupted", native_turn_id: "turn-p", interrupt_requested: true });
  await row("runtime_record_event", { project_id: projectId, event_id: randomUUID(), run_id: pressed, session_id: quiet, kind: "run.interruptRequested", detail: "x", actor_id: "owner", created_at: day(18) });
  const asked = await turn(talked, quiet, day(19), day(19, 1), { failure: "x", interrupt_operation_id: randomUUID(), interrupt_actor_id: "owner", interrupt_reason: "x", interrupt_requested_at: day(19) });
  await row("session_start_event", { project_id: projectId, session_id: quiet, cause: "OK", source: "run", run_id: stopped, task_id: halted, task_revision_id: randomUUID(), occurred_at: day(17) });

  const found = await read(day(13)), mine = found.turns.filter(turn => turn.sessionId === quiet || turn.sessionId === other);
  assert.deepEqual(mine.map(({ id, from, until, state, category, begun, since }) => [id, from, until, state, category, begun, since]), [
    [run, day(13), day(13, 1), "running", null, false, day(13)], [run, day(13, 1), day(13, 2), "requested", null, false, day(13)], [run, day(13, 2), day(13, 3), "running", null, false, day(13)],
    [run, day(13, 3), day(13, 6), "completed", null, true, day(13)], [beside, day(13, 4), null, "running", null, true, day(13)],
    [waited, day(14), day(14, 1), "completed", null, true, day(13)], [limited, day(15), day(15, 1), "failed", "rate_limited", true, day(15)]]);
  assert.deepEqual(found.stops.filter(stop => stop.sessionId === quiet).map(stop => [stop.turnId, stop.by, stop.at, stop.expected]).toSorted(), [[stopped, "lead", day(17), true], [pressed, "owner", day(18), false], [asked, "owner", day(19), false]].toSorted());
  assert.deepEqual(found.startFailures.filter(failure => failure.sessionId === quiet), []);
  for (const taskId of [waits, ran, halted, talked]) assert.ok(found.steps.some(step => step.taskId === taskId && step.at === day(2)), "sent out before");
  assert.ok(!found.steps.some(step => step.taskId === all), "nothing happened to it since");
});
