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
import { PgGroupHarness, type PlatformRejection } from "../src/group-harness.ts";
import { NumbersTooSlow, PgNumbers, type NumbersReads } from "../src/numbers.ts";
import { numbers, type NumbersQuery } from "../../../apps/coordinator/src/numbers/service.ts";
import { seedSealingWorkerSubmission } from "./signed-worker-fixture.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `numbers_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool), projectId = randomUUID(), roleId = randomUUID();
/** Two Sessions of the team that work, one the owner opened for themself, two of group assistants. */
const [sessionId, second, own, groupSession, otherGroupSession] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
const groups = [randomUUID(), randomUUID()] as [string, string];

const day = (n: number, hour = 0) => `2026-11-${String(n).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
/** Before: 1 to 9. After: 12 to 20. */
const asked = { installed: day(9), checked: day(12) }, today = day(20);
let clock = day(1);
const deps = { uow, clock: { now: () => clock }, ids: { next: randomUUID }, hasher: { hash: (text: string) => createHash("sha256").update(text).digest("hex") },
  sessionLineBusinessActor: async (_project: string, id: string) => id === sessionId || id === second ? worker.actorId : null };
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
/** A Run, and what it delivered. */
async function deliver(taskId: string, at: string): Promise<string> {
  clock = at;
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: await version(taskId), input: "Do it." });
  await runtime.beginDispatch(projectId, runId);
  const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
  await runtime.recordTurn(projectId, runId, `turn-${runId}`, "completed", "Fixed result", { completedAtUtc: at });
  const expectedVersion = await version(taskId), operationId = randomUUID();
  const intent = { artifactRef: `result-${runId}`, artifactRevision: runId, contentHash: deps.hasher.hash(runId), technicalResult: "passed" as const, technicalEvidence: "ran", reason: "Delivered" };
  await seedSealingWorkerSubmission(pool, projectId, taskId, runId, worker.actorId, operationId, expectedVersion, intent);
  return (await apply({ type: "delivery.record", operationId, taskId, runId, expectedVersion, ...intent }, worker)).revisionId!;
}
const observe = (taskId: string, deliveryId: string, result: "used" | "failed", reason: string, at: string) => { clock = at;
  return apply({ type: "observation.record", taskId, deliveryId, observer: checker.actorId, observerKind: "agent", result, evidence: "opened it", reason,
    ...(result === "used" ? { conditionResults: [{ number: 1, result: "passed", seen: "打开后看到了要的那一格" }] } : {}) }, checker); };
const stall = async (session: string, cause: string, from: string, to: string | null) => {
  const attentionId = randomUUID();
  await row("session_attention", { project_id: projectId, attention_id: attentionId, session_id: session, cause, event_id: randomUUID(), created_at: from });
  await row("session_stall_incident", { project_id: projectId, session_id: session, attention_id: attentionId, cause, source_id: randomUUID(), started_at: from, resolved_at: to });
};
const ask = (measure: NumbersQuery["measure"], more: Partial<NumbersQuery> = {}) => numbers({ store: project => new PgNumbers(pool, project), mayOpenTask: async () => true, mayOpenSession: async () => true,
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
  for (const id of [sessionId, second]) {
    await apply({ type: "runtime.session.reserve", sessionId: id, roleId, cwd: `/tmp/numbers-${id}`, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, worker);
    await runtime.beginSessionCreate(projectId, id);
    const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(id)))!;
    await runtime.bindSession(projectId, id, { owner: "evoloop-codex-app-server", projectId, sessionId: id, roleId, cwd: saved.cwd, authorizationScope: "project", nativeThreadId: `thread-${id}`, nativeSessionId: `native-${id}`,
      resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  }
  for (const id of [own, groupSession, otherGroupSession]) await row("runtime_session", { project_id: projectId, session_id: id, role_id: randomUUID(), cwd: "/tmp/numbers", authorization_scope: "project", sandbox: "danger-full-access",
    approval_policy: "never", state: "ready", version: 1, native_thread_id: `thread-${id}`, native_session_id: `native-${id}`, operation_id: randomUUID(), actor_id: "assistant", created_at: day(1), updated_at: day(1) });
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

test("Deliveries sent back, by when they were delivered; work stood still, by when it was sent out", async () => {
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
  const back = await ask("deliveries-sent-back");
  assert.equal(back.state, "answered");
  assert.deepEqual([back.before!.of, back.before!.hit, back.before!.items], [1, 1, [{ at: day(3), taskId: redone, title: "重做过的", deliveryId: first, reasons: ["打不开", "还是打不开"] }]]);
  assert.deepEqual([back.after!.state, back.after!.of, back.after!.hit], ["unjudged", 1, null]);
  await observe(redone, again, "used", "看到了", day(15));
  assert.deepEqual([(await ask("deliveries-sent-back")).after!.state, (await ask("deliveries-sent-back")).after!.hit], ["counted", 0]);

  // Sent out after, and never got a Turn: its Session stood still, and still does.
  await assign(early, second, day(4));
  await assign(waiting, sessionId, day(16));
  await assign(elsewhere, second, day(17));
  await stall(sessionId, "recovery_blocked", day(17), null);
  await stall(second, "queue_overdue", day(5), day(6));
  await stall(own, "recovery_blocked", day(18), null);
  await stall(groupSession, "message_unknown", day(18), day(19));
  const still = await ask("work-stalled");
  assert.deepEqual([still.before!.of, still.before!.hit, still.before!.items.map(item => [item.taskId, item.causes, item.stillStalled])], [2, 1, [[early, ["queue_overdue"], false]]]);
  assert.deepEqual([still.after!.of, still.after!.hit, still.after!.items], [2, 1, [{ at: day(16), taskId: waiting, title: "没跑起来的", sessionId, causes: ["recovery_blocked"], stillStalled: true }]]);
  assert.equal(still.after!.words, "派出去 2 件，1 件停住过，1 件还没解开；另有 1 回停住时手上没有活", "the owner's own Session is not spoken of");

  // Sent on to somebody else before it was started: out twice, one Task. The failed starts are its own.
  await assign(elsewhere, sessionId, day(18));
  await row("session_attention", { project_id: projectId, session_id: sessionId, cause: "RUN_SESSION_BUSY", event_id: randomUUID(), task_id: elsewhere, task_revision_id: randomUUID(), created_at: day(18, 5) });
  const more = await ask("work-stalled");
  assert.deepEqual([more.after!.of, more.after!.hit, more.after!.items.map(item => [item.taskId, item.at, item.causes!.toSorted()])], [2, 2, [[elsewhere, day(18), ["RUN_SESSION_BUSY", "recovery_blocked"]], [waiting, day(16), ["recovery_blocked"]]]]);
});

test("a Task without an assignment is sent out by its Run", async () => {
  const taskId = randomUUID(), before = (await ask("work-stalled")).before!.of;
  clock = day(6);
  await create(taskId, "直接开的");
  await deliver(taskId, day(7));
  assert.equal((await ask("work-stalled")).before!.of, before + 1);
});

test("platform rejections: Turns that asked the platform, by when they started", async () => {
  const store = new PgGroupHarness(pool, projectId), code = "ORDER_LOCKED";
  const reject = (errorCode: string, orderRef: string): PlatformRejection => ({ code: errorCode, orderRef, accountRef: null, operation: "order.lock", httpStatus: 409, source: "envelope" });
  let n = 0;
  const turn = async (at: string, rejections: PlatformRejection[], asked = 3, readState: "read" | "unreadable" | null = "read", group = 0) => {
    const turnId = `turn-${++n}`, messageId = randomUUID(), session = [groupSession, otherGroupSession][group]!;
    await row("session_message_processing", { project_id: projectId, processing_id: randomUUID(), message_id: messageId, session_id: session, operation_id: randomUUID(), receiver_actor_id: "assistant", state: "completed",
      native_turn_id: turnId, read_only_policy_fingerprint: "a".repeat(64), version: 1, started_at: at, updated_at: at });
    if (readState) assert.equal(await store.recordObservation({ turn: { groupId: groups[group]!, sessionId: session, turnId, messageId, startedAt: at, settledAt: today, conversationId: null }, readState,
      itemCount: readState === "read" ? 7 : 0, platformResults: readState === "read" ? asked : 0, rejections, observedAt: today }, 99), true);
    return turnId;
  };
  assert.deepEqual([(await ask("platform-rejections", { code })).after!.state], ["unread"], "nobody has looked yet");
  await turn(day(1), []);
  const twice = await turn(day(2), [reject(code, "A"), reject(code, "B"), reject(code, "B"), reject("OTHER", "A")]);
  await turn(day(3), [reject("OTHER", "A")]);
  await turn(day(8), [], 0);
  await turn(day(9), [reject(code, "C")]);
  await turn(day(10), [reject(code, "C")]);
  const last = await turn(day(12), [reject(code, "C")], 1, "read", 1);
  await turn(day(13), []);
  await turn(day(14), [], 0, "unreadable");
  await turn(day(15), [], 0, null);
  const found = await ask("platform-rejections", { code });
  assert.deepEqual([found.before!.of, found.before!.hit, found.before!.items], [3, 1, [{ sessionId: groupSession, turnId: twice, at: day(2), times: 2 }]], "one order in one Turn is once, and a Turn that asked nothing is not in the share");
  assert.deepEqual([found.after!.of, found.after!.hit, found.after!.items.map(item => [item.sessionId, item.turnId])], [2, 1, [[otherGroupSession, last]]]);
  assert.equal(found.after!.words, "2 轮跟平台打过交道，1 轮退过，一共退了 1 次；另有 1 轮读不出来；另有 1 轮没看过");
  assert.equal((await ask("platform-rejections", { code: "order_locked" })).before!.hit, 0, "another code");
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
  assert.equal(found.before!.words, "还没碰上", "what was handed over before has been used since");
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

test("how many groups an identity is the assistant of", async () => {
  const store = new PgNumbers(pool, projectId);
  assert.deepEqual([await store.groupsServedBy("assistant"), await store.groupsServedBy("worker"), await new PgNumbers(pool, randomUUID()).groupsServedBy("assistant")], [2, 0, 0]);
  await pool.query("UPDATE message_group SET state='retired' WHERE group_id=$1", [groups[1]]);
  assert.equal(await store.groupsServedBy("assistant"), 1, "a retired one is not served");
});
