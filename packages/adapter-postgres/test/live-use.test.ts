// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// DEC-073 against a real database and a real git repository: acceptance items, "handed over", the record of real use.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { PgLeaderWorkWriter, readLeaderWorkTask, readLeaderWorkTasks, readTaskStageFacts } from "../src/work-index.ts";
import { PgResidentQueue } from "../src/queues.ts";
import { disposeStalePendingTodo, disposeStaleTodoMessage } from "../src/leader-result-notices.ts";
import { projectEventHead, readProjectEvents } from "../src/project-events.ts";
import { PgTaskTimingQueries, PgTaskTimingStore } from "../src/task-timing.ts";
import { PgTaskOrigins } from "../src/task-origin.ts";
import { sendsBack } from "../../core/src/live-use.ts";
import { cameToNothing, wasSentBack } from "@evoloop/contracts/came-to-nothing";
import { taskTimingScopeId } from "@evoloop/contracts/task-timing";
import { gitMergeFacts } from "../../../apps/coordinator/src/completion/merge-facts.ts";
import { reworkBlock } from "../../../apps/coordinator/src/session-line/dispatch-text.ts";
import { LiveUseReminder, liveUseText } from "../../../apps/coordinator/src/completion/live-use-reminder.ts";
import { queueIntentId, ResidentQueuePump } from "../../../apps/coordinator/src/resident-queue/pump.ts";
import { seedSealingWorkerSubmission } from "./signed-worker-fixture.js";
import { canonicalTaskInputJson, taskInputSignature } from "../../core/src/task-input.ts";
import { reserveRuntime } from "../../core/src/runtime/reserve.ts";
import { deliverySentBack } from "../../core/src/live-use.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname))
  throw new Error("dedicated evoloop_*_test database required");
const schema = `live_use_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

const dir = mkdtempSync(join(tmpdir(), "evoloop-live-use-"));
const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.test",
  "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
const commit = (name: string) => { writeFileSync(join(dir, name), name); git("add", name); git("commit", "-q", "-m", `add ${name}`); return git("rev-parse", "HEAD"); };

const projectId = randomUUID();
const roleId = randomUUID();
const sessionId = randomUUID();
const businessActors = new Map<string, string>();
const deps = {
  uow,
  clock: { now: () => new Date().toISOString() },
  ids: { next: randomUUID },
  hasher: { hash },
  sessionLineBusinessActor: async (_projectId: string, id: string) => businessActors.get(id) ?? null,
  mergeFacts: gitMergeFacts(() => [{ projectId, root: dir }]),
  requireCompletionBoundary: true,
};
const workflow = new WorkflowService(deps);
const runtime = new RuntimeWorkflowService(deps);
const all: Principal["permissions"] = ["task", "document", "session"];
const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: [...all, "management"], decisions: true };
const worker: Principal = { actorId: "worker", projectIds: [projectId], permissions: all, decisions: true };
const checker: Principal = { actorId: "checker", projectIds: [projectId], permissions: all };
const user: Principal = { actorId: "person", projectIds: [projectId], permissions: all, identityKind: "human" };

before(async () => {
  await migrate(url!, schema);
  git("init", "-q", "-b", "main"); git("remote", "add", "origin", "git@github.com:owner/repo.git"); commit("base");
  await apply({ type: "project.create", title: "Three layers of done" });
  const revisionId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, roleId, revisionId]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [projectId, roleId, revisionId]);
    await client.query("COMMIT");
  } finally { client.release(); }
  await apply({ type: "runtime.session.reserve", sessionId, roleId, cwd: "/tmp/live-use", authorizationScope: "project",
    sandbox: "danger-full-access", approvalPolicy: "never" }, worker);
  await runtime.beginSessionCreate(projectId, sessionId);
  const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)))!;
  await runtime.bindSession(projectId, sessionId, {
    owner: "evoloop-codex-app-server", projectId, sessionId, roleId, cwd: "/tmp/live-use",
    authorizationScope: "project", nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId },
  });
  businessActors.set(sessionId, worker.actorId);
});

after(async () => {
  await pool.end();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
  rmSync(dir, { recursive: true, force: true });
});

const run = (data: Record<string, unknown>, principal: Principal = lead): Promise<CommandResult> =>
  workflow.execute(principal, { operationId: randomUUID(), ...data, projectId } as Command)
    .catch(error => ({ status: "rejected", operationId: "", code: (error as { code?: string }).code ?? "ERROR", message: String(error.message ?? error) }));
async function apply(data: Record<string, unknown>, principal: Principal = lead) {
  const result = await run(data, principal);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as Extract<CommandResult, { status: "applied" }>;
}
async function refused(code: string, data: Record<string, unknown>, principal: Principal = lead) {
  const result = await run(data, principal);
  assert.equal(result.status, "rejected", JSON.stringify(result));
  const rejection = result as { code: string; message: string };
  assert.equal(rejection.code, code, rejection.message);
  return rejection.message;
}

const task = async (taskId: string) => (await uow.read(projectId, reader => reader.getTask(taskId)))!;
const version = async (taskId: string) => (await task(taskId)).version;
const read = (taskId: string) => workflow.getTask(lead, projectId, taskId);
const indexRow = async (taskId: string) => (await readLeaderWorkTask(pool, projectId, taskId))!;
const blockers = (taskId: string) => uow.read(projectId, reader => reader.listTaskDependencyBlockers!(taskId));

const base = (taskId: string) => ({ type: "task.create", taskId, owner: roleId, consumer: checker.actorId,
  title: "改任务页", content: "## 出了什么事\n看不到做到哪。", completionBoundary: "used" });
const items = [
  { how: "打开任务页", expect: "看到进度线" },
  { how: "点“交了”那一格", expect: "看到交付和检查记录" },
];
const plan = () => ({ by: user.actorId, dueAt: new Date(Date.now() + 86_400_000).toISOString(), where: "任务页" });

type Reserve = (runId: string, expectedVersion: number) => Promise<unknown>;
const ordinary = (taskId: string): Reserve => (runId, expectedVersion) =>
  apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion, input: "Do it." });
async function deliver(taskId: string, artifact: { artifactRef: string; artifactRevision: string; contentHash: string }, reserve = ordinary(taskId), runId: string = randomUUID()) {
  await reserve(runId, await version(taskId));
  await runtime.beginDispatch(projectId, runId);
  const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
  await runtime.recordTurn(projectId, runId, `turn-${runId}`, "completed", "Fixed result", { completedAtUtc: new Date().toISOString() });
  const expectedVersion = await version(taskId), operationId = randomUUID();
  const intent = { ...artifact, technicalResult: "passed" as const, technicalEvidence: "CI green", reason: "Delivered" };
  await seedSealingWorkerSubmission(pool, projectId, taskId, runId, worker.actorId, operationId, expectedVersion, intent);
  return (await apply({ type: "delivery.record", operationId, taskId, runId, expectedVersion, ...intent }, worker)).revisionId!;
}
const passed = [{ number: 1, result: "passed", seen: "任务页最上面有一条进度线" }, { number: 2, result: "passed", seen: "点开后列出了交付和检查结论" }];
const accept = (taskId: string, deliveryId: string, conditionResults: unknown = passed) => ({ type: "observation.record", taskId, deliveryId,
  observer: checker.actorId, observerKind: "agent", result: "used", evidence: "Opened the page", reason: "Checked", conditionResults });
const close = async (taskId: string, deliveryId: string) => ({ type: "task.close", taskId, deliveryId, expectedVersion: await version(taskId),
  acceptanceResult: "met", acceptanceEvidence: "Used", reason: "Close" });
const use = (taskId: string, deliveryId: string, result: "good" | "bad", seen: string) => ({ type: "task.liveUse.record", taskId, deliveryId,
  usedAt: new Date().toISOString(), where: "任务页", seen, result });

test("a Task with a missing side registers but is not dispatched or started; old wording writes pass", async () => {
  const taskId = randomUUID();
  await refused("ACCEPTANCE_ITEMS_CONFLICT", { ...base(taskId), acceptance: "text", acceptanceItems: items });
  await refused("ACCEPTANCE_ITEMS_CONFLICT", base(taskId));
  await apply({ ...base(taskId), acceptanceItems: [items[0], { how: "点那一格" }], notPass: "旧任务打不开" });
  for (const command of [
    { type: "task.start", taskId, expectedVersion: 1, reason: "Start" },
    { type: "line.append", sessionId, taskId, expectedTaskVersion: 1, reason: "Queue" },
    { type: "task.assignment.set", taskId, expectedTaskVersion: 1, target: { kind: "owned", sessionId }, recipientActorId: worker.actorId, expectedVersion: 0, reason: "Assign" },
  ]) assert.match(await refused("ACCEPTANCE_ITEM_INCOMPLETE", command), /第 2 条缺“应该看到”/);

  const first = await read(taskId);
  assert.equal(first.task.acceptance, "1. 怎么试：打开任务页；应该看到：看到进度线\n2. 怎么试：点那一格；应该看到：（没写）\n\n什么不算过：旧任务打不开");
  assert.match(first.task.content, /\| 1 \| 打开任务页 \| 看到进度线 \|/);
  assert.match(first.task.content, /\| 2 \| 点那一格 \| （没写） \|/);

  const update = async (extra: Record<string, unknown>) => ({ type: "task.update", taskId, expectedVersion: await version(taskId), title: "改任务页",
    content: (await task(taskId)).content, owner: roleId, reason: "Edit", ...extra });
  // An old caller writes back what it read: the same acceptance and the body with its table.
  await apply(await update({ acceptance: (await task(taskId)).acceptance }));
  await refused("ACCEPTANCE_ITEMS_OWNED", await update({ acceptance: "换一段话" }));
  await apply(await update({ acceptanceItems: items, notPass: null }));
  await refused("NOT_PASS_REQUIRED", { type: "task.start", taskId, expectedVersion: await version(taskId), reason: "Start" });
  await apply(await update({ taskSize: "small" }));
  await apply({ type: "task.start", taskId, expectedVersion: await version(taskId), reason: "Start" });
  const now = await read(taskId);
  assert.equal(now.task.content.match(/## 怎样算完成/g)?.length, 1, "the table is rewritten, not appended again");
  assert.equal(now.proposal?.taskSize, "small");
});

test("a waiting Task reviewed once is announced again when its prerequisite is handed over, and when real use of it turns out bad", async () => {
  const prerequisite = randomUUID();
  await apply({ ...base(prerequisite), acceptanceItems: items, notPass: "旧任务打不开", liveUsePlan: plan() });
  // A Task that waits for it: its todo notice is about a revision that is no longer current, and the Leader has reviewed the current one.
  const waiting = async () => {
    const taskId = randomUUID(), writer = new PgLeaderWorkWriter(pool);
    await apply({ ...base(taskId), completionBoundary: "delivered", acceptanceItems: items, taskSize: "small" });
    await writer.setTaskDependencies(lead, projectId, { operationId: randomUUID(), projectId, taskId, expectedTaskVersion: 1, expectedDependencyVersion: 0,
      dependsOnTaskIds: [prerequisite], reason: "Needs it" });
    await apply({ ...base(taskId), type: "task.update", completionBoundary: undefined, expectedVersion: 1, reason: "Said more clearly" });
    return taskId;
  };
  const review = async (taskId: string) => {
    const row = await indexRow(taskId);
    assert.equal((await new PgLeaderWorkWriter(pool).setTaskReview(lead, projectId, { operationId: randomUUID(), projectId, taskId, expectedTaskVersion: row.version,
      expectedTaskRevisionId: row.currentRevisionId, expectedWorkChangeSequence: row.workChangeSequence, decision: "deferred", reason: "It waits" })).status, "applied");
    assert.ok((await indexRow(taskId)).review, "reviewed");
  };
  const notices = async (taskId: string) => (await pool.query(`SELECT notice_id,message_id,state,blocked_reason,task_revision_id FROM leader_result_notice
    WHERE project_id=$1 AND task_id=$2 AND kind='task_todo' ORDER BY occurred_at,notice_id`, [projectId, taskId])).rows;
  /** The old notice is retired unsent, or as a message that still waits in the Leader's Session: both ask whether the review still stands. */
  const retire = async (taskId: string, sent: boolean) => {
    const [old] = await notices(taskId);
    if (!sent) { assert.equal(await disposeStalePendingTodo(pool, projectId, old.notice_id), "disposed"); return; }
    await pool.query(`UPDATE leader_result_notice SET state='linked',recipient_session_id=$3,receiver_role_id=$4,receiver_actor_id='lead',sender_actor_id='lead',
      linked_session_id=$3,updated_at=now() WHERE project_id=$1 AND notice_id=$2`, [projectId, old.notice_id, sessionId, roleId]);
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,context_task_id,context_task_revision_id,
      state,version,created_at,updated_at) VALUES($1,$2,$3,'owned',$4,'lead','Old todo',$5,$6,'queued',1,now(),now())`,
    [projectId, old.message_id, randomUUID(), sessionId, taskId, old.task_revision_id]);
    assert.equal(await disposeStaleTodoMessage(pool, projectId, old.notice_id, old.message_id), "disposed");
  };
  const announcedAgain = async (taskId: string) => { const all = await notices(taskId), now = (await task(taskId)).currentRevisionId;
    return all.filter(notice => notice.task_revision_id === now && notice.state === "pending").length; };
  const [before, handed, handedSent, bad, badSent] = [await waiting(), await waiting(), await waiting(), await waiting(), await waiting()];

  await apply({ type: "task.start", taskId: prerequisite, expectedVersion: 1, reason: "Start" });
  git("checkout", "-q", "-b", "waited-for"); const head = commit("waited-for"); git("checkout", "-q", "main");
  const deliveryId = await deliver(prerequisite, { artifactRef: "https://github.com/owner/repo/pull/70", artifactRevision: head, contentHash: "7".repeat(64) });
  await apply(accept(prerequisite, deliveryId), checker);
  for (const taskId of [before, handed, handedSent]) await review(taskId);
  await retire(before, false); assert.equal(await announcedAgain(before), 0, "nothing changed since the review: said once is enough");

  git("merge", "--no-ff", "-q", "-m", "Merge pull request #70 from owner/waited-for", "waited-for");
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [prerequisite]);
  for (const [taskId, sent] of [[handed, false], [handedSent, true]] as const) {
    assert.equal((await indexRow(taskId)).review, null, "the page asks for another look");
    await retire(taskId, sent); assert.equal(await announcedAgain(taskId), 1, "so it is announced again");
  }

  for (const taskId of [bad, badSent]) await review(taskId);
  await apply(use(prerequisite, deliveryId, "bad", "进度线点不开。"), user);
  for (const [taskId, sent] of [[bad, false], [badSent, true]] as const) {
    assert.equal((await indexRow(taskId)).review, null);
    await retire(taskId, sent); assert.equal(await announcedAgain(taskId), 1);
  }
  // A notice settled before stays settled: only what is retired from now on is asked about.
  assert.equal((await indexRow(before)).review, null); assert.equal(await announcedAgain(before), 0);
  assert.equal(await disposeStalePendingTodo(pool, projectId, (await notices(before))[0]!.notice_id), "current");
  assert.equal(await announcedAgain(before), 0);
});

test("accepted and merged is handed over, not done; a bad use sends it back; a good one closes it", async () => {
  const taskId = randomUUID(), dependent = randomUUID();
  await apply({ ...base(taskId), acceptanceItems: items, notPass: "旧任务打不开", liveUsePlan: plan() });
  await apply({ ...base(dependent), completionBoundary: "delivered", acceptanceItems: items, taskSize: "small" });
  await new PgLeaderWorkWriter(pool).setTaskDependencies(lead, projectId, { operationId: randomUUID(), projectId, taskId: dependent,
    expectedTaskVersion: 1, expectedDependencyVersion: 0, dependsOnTaskIds: [taskId], reason: "Needs it" });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  // A rework entry goes back into the author's Session line, so the line has to exist.
  await apply({ type: "line.append", sessionId, taskId, expectedTaskVersion: 2, reason: "Line" });
  const queued = (await workflow.listSessionLineEntries(lead, projectId, sessionId))[0]!;
  await apply({ type: "line.remove", entryId: queued.id, expectedVersion: queued.version, reason: "Run it directly" });

  git("checkout", "-q", "-b", "feature"); const head = commit("feature"); git("checkout", "-q", "main");
  const artifact = { artifactRef: "https://github.com/owner/repo/pull/7", artifactRevision: head, contentHash: "a".repeat(64) };
  const deliveryId = await deliver(taskId, artifact);
  await refused("CONDITION_SEEN_REQUIRED", accept(taskId, deliveryId, [{ number: 1, result: "passed" }, { number: 2, result: "passed" }]), checker);
  await refused("CONDITION_SEEN_REQUIRED", accept(taskId, deliveryId, [passed[0], { number: 2, result: "passed", seen: "通过。" }]), checker);
  await apply(accept(taskId, deliveryId), checker);

  // Not merged yet: not handed over, and not closable.
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, []);
  await refused("MERGE_NOT_VERIFIED", await close(taskId, deliveryId));
  await refused("LIVE_USE_NOT_HANDED_OVER", use(taskId, deliveryId, "good", "看到了"), user);
  assert.equal((await blockers(dependent)).length, 1);

  git("merge", "--no-ff", "-q", "-m", "Merge pull request #7 from owner/feature", "feature");
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [taskId]);
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [], "written once");
  let detail = await read(taskId);
  assert.equal(detail.task.state, "in_progress");
  assert.equal(detail.completion?.boundary, "used");
  assert.equal(detail.completion?.met, false);
  assert.equal(detail.completion?.handedOver?.deliveryId, deliveryId);
  assert.match(detail.completion!.reason, /交了，等真用/);
  let row = await indexRow(taskId);
  assert.equal(row.phase, "awaiting_live_use");
  assert.equal(row.responsible.id, user.actorId);
  assert.equal(row.liveUse?.where, "任务页");
  assert.deepEqual(await blockers(dependent), [], "handed over releases the dependent");
  assert.equal((await indexRow(dependent)).dependencies[0]!.acceptanceSatisfied, true);
  await refused("LIVE_USE_MISSING", await close(taskId, deliveryId));
  assert.equal((await workflow.closeRefusal(projectId, taskId, deliveryId))?.code, "LIVE_USE_MISSING");

  await refused("LIVE_USE_BY_AUTHOR", use(taskId, deliveryId, "good", "看到了"), worker);
  await refused("LIVE_USE_NOT_ALLOWED", use(taskId, deliveryId, "good", "看到了"), checker);
  const bad = (await apply(use(taskId, deliveryId, "bad", "进度线点不开。"), user)).revisionId!;
  row = await indexRow(taskId);
  assert.equal(row.phase, "rework");
  assert.match(row.nextAction, /真用下来不好/);
  assert.equal((await read(taskId)).completion?.handedOver, null);
  assert.equal((await blockers(dependent)).length, 1, "a dependent that has not started waits again");
  const entry = (await workflow.listSessionLineEntries(lead, projectId, sessionId)).find(item => item.taskId === taskId)!;
  assert.equal(entry.source, "rework");
  assert.equal(entry.reworkLiveUseId, bad);
  const record = (await read(taskId)).completion!.liveUse!.records[0]!;
  assert.match(reworkBlock(projectId, taskId, { deliveryId, observationId: null, observation: null, liveUse: { id: bad, record } }, 2000),
    /进度线点不开/);
  await apply({ type: "line.remove", entryId: entry.id, expectedVersion: entry.version, reason: "Redo by hand" });

  await apply({ type: "task.reopen", taskId, expectedVersion: await version(taskId), reason: "Rework" });
  await apply({ type: "task.start", taskId, expectedVersion: await version(taskId), reason: "Rework" });
  await refused("RESUBMIT_REJECTED_ARTIFACT", { type: "delivery.record", taskId, expectedVersion: await version(taskId), ...artifact,
    technicalResult: "passed", technicalEvidence: "CI green", reason: "Again" }, worker);
  // PR #7 is merged already, so the fix arrives as a new PR.
  git("checkout", "-q", "-b", "fix"); const fixed = commit("fix"); git("checkout", "-q", "main");
  git("merge", "--no-ff", "-q", "-m", "Merge pull request #8 from owner/fix", "fix");
  const second = await deliver(taskId, { artifactRef: "https://github.com/owner/repo/pull/8", artifactRevision: fixed, contentHash: "b".repeat(64) });
  // Within one round a Task still keeps one PR: a second one would leave it never handed over, so it is refused when delivered.
  await refused("TASK_PR_MISMATCH", { type: "delivery.record", taskId, expectedVersion: await version(taskId), artifactRef: "https://github.com/owner/repo/pull/9",
    artifactRevision: fixed, contentHash: "f".repeat(64), technicalResult: "passed", technicalEvidence: "CI green", reason: "Another PR" }, worker);
  await apply(accept(taskId, second), checker);
  await refused("STALE_DELIVERY", use(taskId, deliveryId, "good", "看到了"), user);
  // A record before the periodic check hands it over on the spot.
  await apply(use(taskId, second, "good", "点开能看到每一步。"), user);
  detail = await read(taskId);
  assert.equal(detail.completion?.met, true);
  assert.equal((await indexRow(taskId)).phase, "awaiting_close");
  await apply(await close(taskId, second));
  detail = await read(taskId);
  assert.equal(detail.task.state, "done");
  assert.equal(detail.completion?.met, true);
  assert.deepEqual(detail.completion?.liveUse?.records.map(item => item.result), ["bad", "good"]);
  assert.deepEqual(await blockers(dependent), []);
});

test("a free-text Task with the old boundary closes as before; used without a PR hands over on the acceptance alone", async () => {
  const old = randomUUID(), research = randomUUID();
  await apply({ ...base(old), completionBoundary: "delivered", acceptance: "1. 页面能打开" });
  await apply({ type: "task.start", taskId: old, expectedVersion: 1, reason: "Start" });
  const delivery = await deliver(old, { artifactRef: "repo://old", artifactRevision: "r1", contentHash: "c".repeat(64) });
  await apply(accept(old, delivery, [{ number: 1, result: "passed" }]), checker);
  await apply(await close(old, delivery));
  assert.equal((await read(old)).task.content, base(old).content, "no table is added to a free-text Task");

  await apply({ ...base(research), acceptance: "1. 结论能读" });
  await refused("LIVE_USE_NOT_EXPECTED", { type: "task.liveUse.plan", taskId: old, ...plan(), reason: "no" });
  await apply({ type: "task.start", taskId: research, expectedVersion: 1, reason: "Start" });
  const report = await deliver(research, { artifactRef: "doc://report", artifactRevision: "r1", contentHash: "d".repeat(64) });
  await apply(accept(research, report, [{ number: 1, result: "passed" }]), checker);
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [research]);
  const unplanned = await indexRow(research);
  assert.equal(unplanned.responsible.kind, "leader", "nobody is agreed to use it yet");
  assert.match(unplanned.nextAction, /约谁、什么时候、在哪真用/);
  await apply({ type: "task.liveUse.plan", taskId: research, ...plan(), reason: "Agreed" });
  assert.equal((await indexRow(research)).responsible.id, user.actorId);
});

async function onClient<T>(run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query("BEGIN"); const result = await run(client); await client.query("COMMIT"); return result; }
  catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

test("a queue claim is released once its Task is handed over", async () => {
  const taskId = randomUUID(), queueId = randomUUID(), entryId = randomUUID(), claimId = randomUUID();
  const runId = randomUUID(), runOperationId = randomUUID();
  await apply({ ...base(taskId), acceptance: "1. 页面能打开" });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  await pool.query(`INSERT INTO role_session_binding(project_id,binding_id,role_id,session_id,role_revision_id,actor_id,note,created_at_utc)
    SELECT $1,$2,$3,$4,current_revision_id,'lead','owned',now() FROM role_definition WHERE project_id=$1 AND role_id=$3`,
    [projectId, randomUUID(), roleId, sessionId]);
  const revision = (await task(taskId)).currentRevisionId;
  const source = await uow.read(projectId, async reader => canonicalTaskInputJson(await taskInputSignature(reader, (await reader.getTask(taskId))!)));
  const queued = (client: pg.PoolClient) => new PgResidentQueue(client, projectId, async () => true,
    async () => source, async () => true, async () => true);
  await onClient(async client => {
    const queue = queued(client);
    await queue.createResidentQueue({ projectId, id: queueId, version: 1, adoptedVersion: null, maxRuns: 1, reason: "one", actorId: "lead",
      entries: [{ projectId, queueId, id: entryId, taskId, taskRevisionId: revision, sourceInputJson: source, sessionId, roleId,
        position: 0, dependsOn: [], consumerId: checker.actorId, useRequired: true, releaseRule: "accepted", state: "queued",
        holdCode: null, holdReason: null, claimId: null, version: 1 }] });
    await queue.adoptResidentQueue(queueId, 1, "lead");
    assert.ok(await queue.claimResidentQueue(queueId, entryId, 1, claimId, { runId, operationId: runOperationId, taskRevisionId: revision }));
  });
  const delivery = await deliver(taskId, { artifactRef: "doc://queued", artifactRevision: "r1", contentHash: "e".repeat(64) },
    (_, expectedVersion) => uow.transaction(projectId, async tx => {
      const reserved = await reserveRuntime({ tx, principal: lead, now: new Date().toISOString(), nextId: randomUUID, hash,
        command: { type: "runtime.run.reserve", projectId, operationId: runOperationId, runId, taskId, sessionId, expectedVersion, input: "Do it." },
        queueClaim: { claimId, runId, operationId: runOperationId, taskId, sessionId, actorId: lead.actorId } });
      await tx.insertOperation({ projectId, id: runOperationId, actorId: lead.actorId, commandHash: hash("queue fixture"),
        commandType: "queue.claim", result: reserved.result, createdAt: new Date().toISOString() });
    }), runId);
  assert.equal(await onClient(client => queued(client).releaseResidentQueueAccepted(claimId)), false, "nobody has accepted it yet");
  await apply(accept(taskId, delivery, [{ number: 1, result: "passed" }]), checker);
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [taskId]);
  assert.equal(await onClient(client => queued(client).releaseResidentQueueAccepted(claimId)), true);
  assert.equal((await onClient(client => queued(client).getResidentQueueClaim(claimId)))?.releaseKind, "handed_over");
});

test("a daily copy keeps the items, the size and the person who will use it", async () => {
  const taskId = randomUUID(), first = "2027-01-07T00:00:00.000Z", second = "2027-01-08T00:00:00.000Z";
  // Agreed three days after the Task runs: each copy keeps that gap from its own running time.
  await apply({ ...base(taskId), acceptanceItems: items, taskSize: "hard", needs: ["see-images"], notPass: "旧任务打不开", liveUsePlan: { ...plan(), dueAt: "2027-01-20T00:00:00.000Z" } });
  // Agreed wrongly at first, put right before the run: the last agreement in force at the running time counts.
  await apply({ type: "task.liveUse.plan", taskId, ...plan(), dueAt: "2027-01-10T00:00:00.000Z", reason: "Agreed again" });
  await onClient(client => new PgTaskTimingQueries(client, projectId)
    .create(taskId, { executeAtUtc: first, timezone: "Asia/Taipei", repeat: "daily" }, lead.actorId, new Date().toISOString()));
  const tick = (at: string) => new PgTaskTimingStore(pool).tick(projectId, at, lead.actorId, roleId, taskTimingScopeId(taskId));
  await tick(first);
  // An agreement made after the run (a missed use, moved on) says nothing about how long after its run a copy is due.
  await pool.query(`INSERT INTO "${schema}".task_live_use_plan(project_id,task_id,version,by_actor_id,due_at,used_where,actor_id,reason,created_at)
    SELECT project_id,task_id,version+1,by_actor_id,'2027-01-30T00:00:00Z',used_where,actor_id,'Moved after the run','2027-01-07T01:00:00Z'
    FROM "${schema}".task_live_use_plan WHERE task_id=$1 ORDER BY version DESC LIMIT 1`, [taskId]);
  const copy = (await tick(second))[0]!;
  assert.equal(copy.created, true);
  const made = await read(copy.taskId);
  assert.equal(made.proposal?.completionBoundary, "used");
  assert.equal(made.proposal?.taskSize, "hard");
  assert.deepEqual(made.proposal?.needs, ["see-images"]);
  assert.equal(made.proposal?.notPass, "旧任务打不开");
  assert.deepEqual(made.proposal?.acceptanceItems, items);
  assert.equal(made.completion?.liveUse?.plan?.by, user.actorId);
  assert.equal(made.completion?.liveUse?.plan?.dueAt, "2027-01-11T00:00:00.000Z");
});

test("a daily copy of a Task whose agreed time was not after its running time gets a day, never a time already due", async () => {
  const taskId = randomUUID(), first = "2027-02-07T00:00:00.000Z", second = "2027-02-08T00:00:00.000Z";
  await apply({ ...base(taskId), acceptance: "1. 页面能打开", liveUsePlan: plan() });
  await onClient(client => new PgTaskTimingQueries(client, projectId)
    .create(taskId, { executeAtUtc: first, timezone: "Asia/Taipei", repeat: "daily" }, lead.actorId, new Date().toISOString()));
  const tick = (at: string) => new PgTaskTimingStore(pool).tick(projectId, at, lead.actorId, roleId, taskTimingScopeId(taskId));
  await tick(first);
  const copy = (await tick(second))[0]!;
  assert.equal((await read(copy.taskId)).completion?.liveUse?.plan?.dueAt, "2027-02-09T00:00:00.000Z");
});

/** A started `used` Task whose PR is accepted; merging it is the caller's step. */
async function accepted(number: number, liveUsePlan: Record<string, unknown>) {
  const taskId = randomUUID(), branch = `work-${number}`;
  await apply({ ...base(taskId), acceptance: "1. 页面能打开", liveUsePlan });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  git("checkout", "-q", "-b", branch); const head = commit(branch); git("checkout", "-q", "main");
  const deliveryId = await deliver(taskId, { artifactRef: `https://github.com/owner/repo/pull/${number}`, artifactRevision: head,
    contentHash: hash(branch) });
  await apply(accept(taskId, deliveryId, [{ number: 1, result: "passed" }]), checker);
  const merge = () => git("merge", "--no-ff", "-q", "-m", `Merge pull request #${number} from owner/${branch}`, branch);
  return { taskId, deliveryId, merge };
}
async function dependentOn(prerequisite: string) {
  const taskId = randomUUID();
  await apply({ ...base(taskId), completionBoundary: "delivered", acceptance: "1. 页面能打开" });
  await new PgLeaderWorkWriter(pool).setTaskDependencies(lead, projectId, { operationId: randomUUID(), projectId, taskId,
    expectedTaskVersion: 1, expectedDependencyVersion: 0, dependsOnTaskIds: [prerequisite], reason: "Needs it" });
  return taskId;
}

test("an unreadable repository hands nothing over; a passed date is listed and told once; dependents learn of a bad use", async () => {
  // A date that has since passed: agreed through a service whose clock is still two days back.
  const earlier = new WorkflowService({ ...deps, clock: { now: () => new Date(Date.now() - 172_800_000).toISOString() } });
  const agreedEarlier = async (taskId: string, where: string, reason: string) => {
    const result = await earlier.execute(lead, { type: "task.liveUse.plan", projectId, operationId: randomUUID(), taskId, by: user.actorId,
      dueAt: new Date(Date.now() - 86_400_000).toISOString(), where, reason } as Command);
    assert.equal(result.status, "applied", JSON.stringify(result));
  };
  const { taskId, deliveryId, merge } = await accepted(10, plan());
  await agreedEarlier(taskId, "任务页", "约定");
  merge();
  renameSync(dir, `${dir}-away`);
  try {
    const round = await workflow.recordHandovers(projectId);
    assert.deepEqual([round.recorded, round.failed], [[], []]);
    assert.match((await read(taskId)).completion!.reason, /读不到/);
    const row = await indexRow(taskId);
    assert.equal(row.phase, "awaiting_close");
    assert.match(row.nextAction, /打开任务看卡在哪/);
  } finally { renameSync(`${dir}-away`, dir); }
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [taskId]);

  const mine = (await workflow.liveUseWaiting(user, projectId)).items.find(item => item.taskId === taskId)!;
  assert.deepEqual([mine.due, mine.forYou, mine.deliveryId], [true, true, deliveryId]);
  assert.equal((await workflow.liveUseWaiting(lead, projectId)).items.find(item => item.taskId === taskId)!.forYou, false);
  assert.match((await indexRow(taskId)).nextAction, /约定的真用时间已过/);

  const sent: string[] = [];
  const reminder = () => new LiveUseReminder({ waiting: (id, unread) => workflow.liveUseReminders(id, unread), log: line => { throw new Error(line); },
    session: async (_project, actorId) => actorId === user.actorId ? sessionId : null,
    post: async (_project, _session, content, messageId) => { sent.push(`${messageId} ${content}`); return { ok: true }; } });
  const one = reminder();
  await one.remind(projectId); await one.remind(projectId);
  assert.equal(sent.length, 1, "told once; the Task without a date or with a later one is not told");
  assert.match(sent[0]!, /到日子该真用了/);
  await reminder().remind(projectId);
  assert.equal(sent[1], sent[0], "after a restart the same message identifier is posted, which the message ledger takes once");
  await agreedEarlier(taskId, "手机", "改约");
  await one.remind(projectId);
  assert.notEqual(sent[2]!.split(" ")[0], sent[0]!.split(" ")[0], "a new agreement is a new reminder");

  const started = await dependentOn(taskId), waiting = await dependentOn(taskId);
  await apply({ type: "task.start", taskId: started, expectedVersion: await version(started), reason: "Start" });
  const itsRun = randomUUID();
  await apply({ type: "runtime.run.reserve", runId: itsRun, taskId: started, sessionId, expectedVersion: await version(started), input: "Do it." });
  await finishRun(itsRun);
  await apply(use(taskId, deliveryId, "bad", "打不开。"), user);
  assert.equal((await workflow.liveUseWaiting(user, projectId)).items.some(item => item.taskId === taskId), false);
  const going = await indexRow(started), held = await indexRow(waiting);
  assert.equal(going.dependencies[0]!.liveUseFailed, true);
  assert.match(going.nextAction, /前一件又没过.*本件已开工，照做/);
  assert.deepEqual(await blockers(started), [], "a started dependent is not called back");
  assert.match(held.nextAction, /前一件又没过/);
  assert.doesNotMatch(held.nextAction, /本件已开工/);
  assert.equal((await blockers(waiting)).length, 1);
});

test("the user themself is the configured owner with a person's credential; an agent's never counts", async () => {
  const taskId = randomUUID();
  await apply({ ...base(taskId), acceptance: "1. 结论能读", liveUsePlan: { ...plan(), by: "someone-agreed" } });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  const deliveryId = await deliver(taskId, { artifactRef: "doc://owner", artifactRevision: "r1", contentHash: hash("owner") });
  await apply(accept(taskId, deliveryId, [{ number: 1, result: "passed" }]), checker);
  const owned = new WorkflowService({ ...deps, projectOwner: async () => "owner" });
  const record = async (principal: Principal) => owned.execute(principal,
    { ...use(taskId, deliveryId, "good", "读得懂。"), operationId: randomUUID(), projectId } as Command)
    .then(result => result.status === "rejected" ? result.code : result.status, (error: { code?: string }) => error.code);
  const person = (actorId: string): Principal => ({ actorId, projectIds: [projectId], permissions: all, identityKind: "human" });
  assert.equal(await record(person("another-person")), "LIVE_USE_NOT_ALLOWED", "deciding about Tasks is not enough once an owner is configured");
  assert.equal(await record({ actorId: "owner", projectIds: [projectId], permissions: all, decisions: true }), "LIVE_USE_NOT_ALLOWED");
  assert.equal(await record(person("owner")), "applied");
});

// The queue commands go through the real service, with the authority a configured coordinator would give.
const queueFlow = new WorkflowService({ ...deps,
  uow: new PostgresUnitOfWork(pool, { grant: async () => true, binding: async () => true, lead: async () => true,
    input: async (reader, id) => canonicalTaskInputJson(await taskInputSignature(reader, (await reader.getTask(id))!)) }),
  collaborationAuthority: { actorForRole: async () => worker.actorId, isAuthorizedRoleActor: async () => true,
    isProjectActor: async () => true, hasEngineeringActionGrant: async () => false } });

/** A Session of its own, so that a claim or a recovery gate left by one test cannot hold another. */
async function freshSession() {
  const id = randomUUID();
  await apply({ type: "runtime.session.reserve", sessionId: id, roleId, cwd: `/tmp/live-use-${id}`, authorizationScope: "project",
    sandbox: "danger-full-access", approvalPolicy: "never" }, worker);
  await runtime.beginSessionCreate(projectId, id);
  const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(id)))!;
  await runtime.bindSession(projectId, id, { owner: "evoloop-codex-app-server", projectId, sessionId: id, roleId, cwd: `/tmp/live-use-${id}`,
    authorizationScope: "project", nativeThreadId: `thread-${id}`, nativeSessionId: `native-${id}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  businessActors.set(id, worker.actorId);
  await pool.query(`INSERT INTO role_session_binding(project_id,binding_id,role_id,session_id,role_revision_id,actor_id,note,created_at_utc)
    SELECT $1,$2,$3,$4,current_revision_id,'lead','owned',now() FROM role_definition WHERE project_id=$1 AND role_id=$3`,
    [projectId, randomUUID(), roleId, id]);
  return id;
}
async function started(extra: Record<string, unknown> = {}) {
  const taskId = randomUUID();
  await apply({ ...base(taskId), acceptance: "1. 页面能打开", ...extra });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  return taskId;
}
async function finishRun(runId: string, state: "completed" | "failed" = "completed") {
  await runtime.beginDispatch(projectId, runId);
  const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
  await runtime.recordTurn(projectId, runId, `turn-${runId}`, state, "Fixed result", { completedAtUtc: new Date().toISOString() });
}
/** The Delivery of a Run the queue already reserved. */
async function deliverRun(taskId: string, runId: string, ref: string) {
  await finishRun(runId);
  const expectedVersion = await version(taskId), operationId = randomUUID();
  const intent = { artifactRef: ref, artifactRevision: "r1", contentHash: hash(ref), technicalResult: "passed" as const,
    technicalEvidence: "CI green", reason: "Delivered" };
  await seedSealingWorkerSubmission(pool, projectId, taskId, runId, worker.actorId, operationId, expectedVersion, intent);
  return (await apply({ type: "delivery.record", operationId, taskId, runId, expectedVersion, ...intent }, worker)).revisionId!;
}
async function queueOf(session: string, taskIds: string[], maxRuns = 5) {
  const queueId = randomUUID(), entryIds = taskIds.map(() => randomUUID());
  const execute = async (data: Record<string, unknown>) => {
    const operationId = (data.operationId as string) ?? randomUUID();
    const result = await queueFlow.execute(lead, { ...data, operationId, projectId, queueId } as Command);
    assert.equal(result.status, "applied", JSON.stringify(result));
    return (result as unknown as { queue?: { claimId: string | null; runId: string | null; held: string | null } }).queue!;
  };
  const queueVersion = async () => (await uow.read(projectId, reader => reader.queue!.getResidentQueue(queueId)))!.version;
  // Each entry waits for the one before it.
  await execute({ type: "queue.create", maxRuns, reason: "In order", entries: await Promise.all(taskIds.map(async (taskId, i) => ({
    id: entryIds[i]!, taskId, taskRevisionId: (await task(taskId)).currentRevisionId, sessionId: session, roleId,
    dependsOn: i ? [entryIds[i - 1]!] : [], consumerId: checker.actorId, useRequired: true, releaseRule: "accepted" }))) });
  await execute({ type: "queue.adopt", expectedVersion: 1 });
  const reserving = async (type: string, data: Record<string, unknown>) => {
    const runId = randomUUID(), operationId = randomUUID();
    return { ...await execute({ type, runId, operationId, runOperationId: operationId, expectedVersion: await queueVersion(), ...data }), reserved: runId };
  };
  return { queueId, entryIds,
    claim: (i: number) => reserving("queue.claim", { entryId: entryIds[i], claimId: randomUUID() }),
    retry: (i: number, data: Record<string, unknown>) => reserving("queue.retryFailed", { entryId: entryIds[i], ...data }),
    release: (i: number, claimId: string) => execute({ type: "queue.release", entryId: entryIds[i], claimId }) };
}
const handOver = async (taskId: string, deliveryId: string) => {
  await apply(accept(taskId, deliveryId, [{ number: 1, result: "passed" }]), checker);
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [taskId]);
};

test("a queue item behind a handed-over one is claimed through queue.claim", async () => {
  const session = await freshSession(), first = await started(), next = await started();
  const queue = await queueOf(session, [first, next]);
  const claimed = await queue.claim(0);
  await handOver(first, await deliverRun(first, claimed.reserved, "doc://queue-first"));
  await queue.release(0, claimed.claimId!);
  const second = await queue.claim(1);
  assert.deepEqual([second.held, second.runId], [null, second.reserved]);
});

test("a failed Run, its retry, the acceptance and the handover leave the Session open for the next item and an ordinary Run", async () => {
  const session = await freshSession(), first = await started(), next = await started(), after = await started();
  const queue = await queueOf(session, [first, next]);
  const claimed = await queue.claim(0);
  await finishRun(claimed.reserved, "failed");
  const source = (await uow.read(projectId, reader => reader.getRuntimeRun(claimed.reserved)))!;
  const gate = (await uow.read(projectId, reader => reader.recovery!.getRecoveryGate(session)))!;
  assert.equal(gate.phase, "blocked");
  const profile = (await uow.read(projectId, reader => reader.getRuntimeSession(session)))!.executionProfile!;
  const retried = await queue.retry(0, { claimId: claimed.claimId, expectedGateVersion: gate.version, sourceRunId: source.id,
    expectedSourceRunVersion: source.version, expectedTaskRevisionId: (await task(first)).currentRevisionId,
    expectedExecutionProfileRevisionId: profile.revision.revisionId, expectedInputHash: source.inputHash,
    resumeMessageId: null, evidenceRef: "review://retry", reason: "Retry the failed Run" });
  await handOver(first, await deliverRun(first, retried.reserved, "doc://queue-retried"));
  await queue.release(0, claimed.claimId!);
  assert.equal((await uow.read(projectId, reader => reader.recovery!.getRecoveryGate(session)))!.phase, "open");
  // Between two queue items the Session takes an ordinary Run again, then the next item is claimed.
  const ordinaryRun = randomUUID();
  await apply({ type: "runtime.run.reserve", runId: ordinaryRun, taskId: after, sessionId: session,
    expectedVersion: await version(after), input: "Do it." });
  await finishRun(ordinaryRun);
  const second = await queue.claim(1);
  assert.deepEqual([second.held, second.runId], [null, second.reserved]);
});

test("after a bad use a dependent that never reserved a Run stays held, from todo through start to reserve", async () => {
  const session = await freshSession();
  const { taskId, deliveryId, merge } = await accepted(20, plan());
  merge();
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
  const unstarted = await dependentOn(taskId), running = await dependentOn(taskId);
  const reserve = async (dependent: string) => run({ type: "runtime.run.reserve", runId: randomUUID(), taskId: dependent,
    sessionId: session, expectedVersion: await version(dependent), input: "Do it." });
  for (const dependent of [unstarted, running])
    await apply({ type: "task.start", taskId: dependent, expectedVersion: await version(dependent), reason: "Start" });
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", runId, taskId: running, sessionId: session, expectedVersion: await version(running), input: "Do it." });
  await finishRun(runId);
  await apply(use(taskId, deliveryId, "bad", "打不开。"), user);

  const held = await reserve(unstarted);
  assert.equal(held.status === "rejected" && held.code, "TASK_DEPENDENCY_BLOCKED", JSON.stringify(held));
  assert.deepEqual(await blockers(running), [], "it was let through once");
  assert.match((await indexRow(running)).nextAction, /本件已开工，照做/);
  assert.doesNotMatch((await indexRow(unstarted)).nextAction, /本件已开工/);
  // Whatever happens to the prerequisite afterwards: a new revision of it does not call the started one back.
  await apply({ type: "task.update", taskId, expectedVersion: await version(taskId), title: "改任务页（换了标题）",
    content: (await task(taskId)).content, owner: roleId, reason: "Rename" });
  assert.deepEqual(await blockers(running), []);
  assert.equal((await blockers(unstarted)).length, 1);
});

test("handed over or sent back is one answer: the SQL function and the core rule agree on every case", async () => {
  const checked = [{ number: 1, result: "passed" }];
  const observe = (result: string, extra: Record<string, unknown> = {}) => (taskId: string, deliveryId: string) =>
    apply({ type: "observation.record", taskId, deliveryId, observer: checker.actorId, observerKind: "agent", result,
      evidence: "Looked", reason: "Checked", ...extra }, checker);
  const used = observe("used", { conditionResults: checked });
  const failed = observe("failed", { conditionResults: [{ number: 1, result: "failed", reason: "打不开" }] });
  const unchecked = observe("notUsed", { conditionResults: [{ number: 1, result: "notChecked" }] });
  const changeNeeded = observe("notUsed", { conditionResults: [{ number: 1, result: "failed", reason: "少一栏" }] });
  const outside = observe("notUsed", { conditionResults: checked, outsideConditions: true });
  const bare = observe("notUsed");
  const record = (result: "good" | "bad") => (taskId: string, deliveryId: string) => apply(use(taskId, deliveryId, result, "实际看到的"), user);
  // 要使用者定 is only accepted from a Flow's reviewer, so the row is written as that command would leave it.
  const ownerVerdict = async (_taskId: string, deliveryId: string) => {
    const columns = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema=$1
      AND table_name='consumer_observation' AND column_name<>'sequence'`, [schema])).rows.map(row => row.column_name as string).join(",");
    await pool.query(`INSERT INTO consumer_observation(${columns}) SELECT ${columns} FROM (
        SELECT (jsonb_populate_record(o,jsonb_build_object('observation_id',$2::uuid,'result','notUsed','review_verdict','owner'))).*
        FROM consumer_observation o WHERE o.delivery_id=$1 ORDER BY o.sequence DESC LIMIT 1) copy`, [deliveryId, randomUUID()]);
  };
  const cases: [string, ((taskId: string, deliveryId: string) => Promise<unknown>)[], boolean][] = [
    ["accepted", [], false],
    ["then failed", [failed], true],
    ["failed, then used again", [failed, used], false],
    ["then not checkable yet", [unchecked], false],
    ["failed, then not checkable", [failed, unchecked], true],
    ["then not used, something to change", [changeNeeded], true],
    ["then not used, outside the conditions", [outside], true],
    ["then not used, saying nothing more", [bare], true],
    ["then waiting for the user's decision", [ownerVerdict], false],
    ["used well", [record("good")], false],
    ["used badly", [record("bad")], true],
    ["used badly, then accepted again", [record("bad"), used], true],
  ];
  for (const [name, steps, sentBack] of cases) {
    const taskId = await started({ liveUsePlan: plan() });
    const deliveryId = await deliver(taskId, { artifactRef: `doc://${name}`, artifactRevision: "r1", contentHash: hash(name) });
    await handOver(taskId, deliveryId);
    for (const step of steps) await step(taskId, deliveryId);
    const inSql = (await pool.query("SELECT task_delivery_sent_back($1,$2) AS back, task_handed_over_delivery($1,$3) AS handed",
      [projectId, deliveryId, taskId])).rows[0];
    const inCore = await uow.read(projectId, async reader => deliverySentBack(
      (await reader.listObservations(taskId)).filter(item => item.deliveryId === deliveryId),
      (await reader.liveUse!.listLiveUses(taskId)).filter(item => item.deliveryId === deliveryId),
      (await reader.getTaskProposal(taskId))?.flowName));
    assert.deepEqual([inSql.back, inCore, inSql.handed], [sentBack, sentBack, sentBack ? null : deliveryId], name);
    // Closing follows the same answer once there is a good record.
    if (name === "then not checkable yet") {
      await record("good")(taskId, deliveryId);
      await apply(await close(taskId, deliveryId));
    }
  }
});

test("a failed acceptance after the handover ends the round: a new pull request may deliver, and started dependents keep going", async () => {
  const session = await freshSession();
  const { taskId, deliveryId, merge } = await accepted(30, plan());
  merge();
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
  const running = await dependentOn(taskId);
  await apply({ type: "task.start", taskId: running, expectedVersion: await version(running), reason: "Start" });
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", runId, taskId: running, sessionId: session, expectedVersion: await version(running), input: "Do it." });
  await finishRun(runId);
  await apply({ type: "observation.record", taskId, deliveryId, observer: checker.actorId, observerKind: "agent", result: "failed",
    evidence: "Opened again", reason: "Broken", conditionResults: [{ number: 1, result: "failed", reason: "打不开" }] }, checker);
  assert.deepEqual(await blockers(running), []);
  assert.match((await indexRow(running)).nextAction, /前一件又没过.*本件已开工/);
  assert.equal((await read(taskId)).completion?.handedOver, null);
  // The failed acceptance queued the rework in the author's Session line; this round is redone by hand.
  const entry = (await workflow.listSessionLineEntries(lead, projectId, sessionId)).find(item => item.taskId === taskId);
  if (entry) await apply({ type: "line.remove", entryId: entry.id, expectedVersion: entry.version, reason: "Redo by hand" });
  await apply({ type: "task.reopen", taskId, expectedVersion: await version(taskId), reason: "Rework" });
  await apply({ type: "task.start", taskId, expectedVersion: await version(taskId), reason: "Rework" });
  git("checkout", "-q", "-b", "work-31"); const head = commit("work-31"); git("checkout", "-q", "main");
  const next = await deliver(taskId, { artifactRef: "https://github.com/owner/repo/pull/31", artifactRevision: head, contentHash: hash("work-31") });
  await apply(accept(taskId, next, [{ number: 1, result: "passed" }]), checker);
  git("merge", "--no-ff", "-q", "-m", "Merge pull request #31 from owner/work-31", "work-31");
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
});

test("the repository is read only for an accepted Task, a plan cannot name the author, an unreadable owner refuses", async () => {
  const read: number[] = [];
  const counting = new WorkflowService({ ...deps, mergeFacts: async input => { read.push(input.pullRequest); return { state: "unreadable", detail: "not asked" }; } });
  const taskId = await started({ liveUsePlan: plan() });
  git("checkout", "-q", "-b", "work-40"); const head = commit("work-40"); git("checkout", "-q", "main");
  const deliveryId = await deliver(taskId, { artifactRef: "https://github.com/owner/repo/pull/40", artifactRevision: head, contentHash: hash("work-40") });
  await counting.recordHandovers(projectId);
  assert.equal(read.includes(40), false, "nobody has accepted it yet");
  await apply(accept(taskId, deliveryId, [{ number: 1, result: "passed" }]), checker);
  await counting.recordHandovers(projectId);
  assert.equal(read.includes(40), true);

  await refused("LIVE_USE_BY_AUTHOR", { type: "task.liveUse.plan", taskId, by: worker.actorId,
    dueAt: plan().dueAt, where: "任务页", reason: "约作者" });
  const blind = new WorkflowService({ ...deps, projectOwner: async () => { throw new Error("integrations file is broken"); } });
  await assert.rejects(blind.execute(user, { ...use(taskId, deliveryId, "good", "看到了"), operationId: randomUUID(), projectId } as Command),
    (error: { code?: string }) => error.code === "PROJECT_OWNER_UNREADABLE");
});

test("waiting on a handed-over Task is over, and a threshold can be set on the waiting phase", async () => {
  const { taskId: prerequisite, merge } = await accepted(50, plan());
  const waiting = await started({ completionBoundary: "delivered" });
  const deliveryId = await deliver(waiting, { artifactRef: "doc://waiting", artifactRevision: "r1", contentHash: hash("waiting") });
  await apply(accept(waiting, deliveryId, [{ number: 1, result: "passed" }]), checker);
  const current = await task(waiting);
  await apply({ type: "task.attention.followUp.set", taskId: waiting, expectedTaskVersion: current.version,
    expectedTaskRevisionId: current.currentRevisionId, expectedVersion: 0, reason: "Wait", waitingOn: { kind: "task", id: prerequisite },
    decision: "waiting", actionTaken: "Waiting for the prerequisite", evidenceRef: null, nextCheckAt: null, releaseHandoff: null });
  assert.equal((await indexRow(waiting)).phase, "awaiting_prerequisite");
  merge();
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(prerequisite));
  assert.equal((await indexRow(waiting)).phase, "awaiting_close");

  await apply({ type: "task.attention.thresholds.set", reason: "Watch it", expectedVersion: 0, stageId: null, phase: "awaiting_live_use",
    stageOverdueMs: 86_400_000, activityWithoutProgressMs: null, observationGapMs: null });
});

test("renaming a daily copy keeps its wording and the line the service added", async () => {
  const taskId = randomUUID(), first = "2026-02-07T00:00:00.000Z", second = "2026-02-08T00:00:00.000Z";
  await apply({ ...base(taskId), acceptanceItems: items, taskSize: "small" });
  await onClient(client => new PgTaskTimingQueries(client, projectId)
    .create(taskId, { executeAtUtc: first, timezone: "Asia/Taipei", repeat: "daily" }, lead.actorId, new Date().toISOString()));
  const tick = (at: string) => new PgTaskTimingStore(pool, { lateStartRuleFor: () => true })
    .tick(projectId, at, lead.actorId, roleId, taskTimingScopeId(taskId));
  await tick(first);
  const copy = (await tick(second))[0]!;
  const before = await task(copy.taskId);
  assert.match(before.acceptance, /迟启规则/);
  const rename = async (title: string) => apply({ type: "task.update", taskId: copy.taskId, expectedVersion: await version(copy.taskId),
    title, content: before.content, owner: roleId, reason: "Rename" });
  await rename("改任务页（补做）");
  await apply({ type: "task.start", taskId: copy.taskId, expectedVersion: await version(copy.taskId), reason: "Start" });
  await rename("改任务页（补做二）");
  const renamed = await task(copy.taskId);
  assert.deepEqual([renamed.acceptance, renamed.content], [before.acceptance, before.content]);
});

// Found by trying the feature by hand (the first independent trial of `used`).
const reasonOf = async (taskId: string) => (await read(taskId)).completion!.reason;
const messageOf = async (data: Record<string, unknown>, principal: Principal = lead) => {
  const result = await run(data, principal);
  assert.equal(result.status, "rejected", JSON.stringify(result));
  return result as { code: string; message: string };
};

test("between acceptance and the recorded handover the reason says it is being recorded, not that acceptance is pending", async () => {
  const taskId = randomUUID();
  await apply({ ...base(taskId), acceptance: "1. 页面能打开" });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  const deliveryId = await deliver(taskId, { artifactRef: "doc://window", artifactRevision: "r1", contentHash: hash("window") });
  assert.match(await reasonOf(taskId), /^还没交了（验收还没过）$/);
  await apply(accept(taskId, deliveryId, [{ number: 1, result: "passed" }]), checker);
  assert.equal(await reasonOf(taskId), "验收过了，正在登记“交了”");
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
  assert.match(await reasonOf(taskId), /^交了，等真用/);
});

test("a handed-over Task refuses an edit that would silently void the handover; after a bad use it is editable again", async () => {
  const { taskId, deliveryId, merge } = await accepted(201, plan());
  merge();
  await workflow.recordHandovers(projectId);
  const edit = async () => { const now = await task(taskId); return { type: "task.update", taskId, expectedVersion: now.version,
    title: "只改个标题", content: now.content, acceptance: now.acceptance, owner: now.owner, reason: "typo" }; };
  const refusal = await messageOf(await edit());
  assert.equal(refusal.code, "REOPEN_REQUIRED", refusal.message);
  assert.match(refusal.message, /已经交了.*作废.*重开.*真用记完/);
  assert.match(await reasonOf(taskId), /^交了，等真用/);
  await apply(use(taskId, deliveryId, "bad", "打开以后是一片空白。"), user);
  await apply(await edit());
});

test("a use recorded on a delivery from before a redo says so, instead of naming the same Delivery again", async () => {
  const { taskId, deliveryId, merge } = await accepted(202, plan());
  merge();
  await workflow.recordHandovers(projectId);
  await apply({ type: "task.reopen", taskId, expectedVersion: await version(taskId), reason: "Change it" });
  await apply({ type: "task.start", taskId, expectedVersion: await version(taskId), reason: "Start again" });
  const refusal = await messageOf(use(taskId, deliveryId, "good", "任务页最上面有进度线。"), user);
  assert.equal(refusal.code, "STALE_DELIVERY", refusal.message);
  assert.match(refusal.message, /退回重做过.*重新交付.*重新验收/);
  assert.doesNotMatch(refusal.message, new RegExp(deliveryId));
});

test("an agent's verdict words are not what was seen, in an acceptance or in a record of use; a person's word stands", async () => {
  const taskId = randomUUID();
  await apply({ ...base(taskId), acceptanceItems: items, taskSize: "small", liveUsePlan: { ...plan(), by: checker.actorId } });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  const deliveryId = await deliver(taskId, { artifactRef: "doc://seen", artifactRevision: "r1", contentHash: hash("seen") });
  for (const empty of ["通过了", "已验证通过", "pass ✓", "见上", "好的，OK。", "没问题，通过"]) {
    const refusal = await messageOf(accept(taskId, deliveryId, [passed[0], { ...passed[1], seen: empty }]), checker);
    assert.equal(refusal.code, "CONDITION_SEEN_REQUIRED", `${empty}: ${refusal.message}`);
    assert.match(refusal.message, /写你看到了什么/);
  }
  await apply(accept(taskId, deliveryId), checker);
  await workflow.recordHandovers(projectId);
  const refusal = await messageOf(use(taskId, deliveryId, "good", "好"), checker);
  assert.equal(refusal.code, "CONDITION_SEEN_REQUIRED", refusal.message);
  assert.match(refusal.message, /写你看到了什么/);
  await apply(use(taskId, deliveryId, "good", "任务页最上面有进度线，点开有记录"), checker);
});

test("a use is agreed only with an identity that exists, written exactly, and for a time still to come", async () => {
  const known = new Set([lead, worker, checker, user].map(principal => principal.actorId));
  const strict = new WorkflowService({ ...deps, collaborationAuthority: { actorForRole: async () => null, isAuthorizedRoleActor: async () => false,
    isProjectActor: async (_project, actorId) => known.has(actorId), hasEngineeringActionGrant: async () => false } });
  const refusedBy = async (data: Record<string, unknown>) => {
    const result = await strict.execute(lead, { operationId: randomUUID(), ...data, projectId } as Command);
    assert.equal(result.status, "rejected", JSON.stringify(result));
    return result as { code: string; message: string };
  };
  const taskId = randomUUID(), past = new Date(Date.now() - 60_000).toISOString();
  await apply({ ...base(taskId), acceptance: "1. 页面能打开" });
  for (const by of ["nobody", "Person"]) {
    const refusal = await refusedBy({ type: "task.liveUse.plan", taskId, ...plan(), by, reason: "agree" });
    assert.equal(refusal.code, "LIVE_USE_NOT_ALLOWED", refusal.message);
    assert.match(refusal.message, /没有.*身份/);
  }
  assert.match((await refusedBy({ type: "task.liveUse.plan", taskId, ...plan(), dueAt: past, reason: "agree" })).message, /时间已经过了.*北京时间/);
  assert.match((await refusedBy({ ...base(randomUUID()), acceptance: "1. 页面能打开", type: "task.create", liveUsePlan: { ...plan(), by: "nobody" } })).message, /没有.*身份/);
  assert.match((await refusedBy({ ...base(randomUUID()), acceptance: "1. 页面能打开", type: "task.create", liveUsePlan: { ...plan(), dueAt: past } })).message, /时间已经过了/);
  const good = await strict.execute(lead, { operationId: randomUUID(), type: "task.liveUse.plan", taskId, ...plan(), reason: "agree", projectId } as Command);
  assert.equal(good.status, "applied", JSON.stringify(good));
});

test("what a person reads in the used flow is Chinese: refusals, the reason, the next step", async () => {
  const taskId = randomUUID(), branch = "words";
  await apply({ ...base(taskId), acceptance: "1. 页面能打开", liveUsePlan: { ...plan(), dueAt: "2027-03-01T01:30:00.000Z" } });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  git("checkout", "-q", "-b", branch); const head = commit(branch); git("checkout", "-q", "main");
  const deliveryId = await deliver(taskId, { artifactRef: "https://github.com/owner/repo/pull/203", artifactRevision: head, contentHash: hash(branch) });
  const unaccepted = await messageOf(use(taskId, deliveryId, "good", "任务页最上面有进度线。"), user);
  assert.equal(unaccepted.code, "LIVE_USE_NOT_HANDED_OVER");
  assert.doesNotMatch(unaccepted.message, /[A-Za-z]+ [A-Za-z]+ [A-Za-z]+/, "no English sentence inside");
  await apply(accept(taskId, deliveryId, [{ number: 1, result: "passed" }]), checker);
  const unmerged = await messageOf(await close(taskId, deliveryId));
  assert.equal(unmerged.code, "MERGE_NOT_VERIFIED", unmerged.message);
  assert.match(unmerged.message, /PR #203.*还没有合并进主干/);
  const next = async () => (await indexRow(taskId)).nextAction;
  assert.doesNotMatch(await next(), /声明消费者|完成边界|completion\.reason|task\.liveUse/);
  git("merge", "--no-ff", "-q", "-m", `Merge pull request #203 from owner/${branch}`, branch);
  await workflow.recordHandovers(projectId);
  assert.match(await reasonOf(taskId), /2027-03-01 09:30（北京时间）/);
  assert.doesNotMatch(await reasonOf(taskId), /前于|01:30|task\.liveUse/);
  assert.doesNotMatch(await next(), /声明消费者|完成边界|completion\.reason|task\.liveUse/);

  const dependent = await dependentOn(taskId);
  await apply(use(taskId, deliveryId, "bad", "打开以后是一片空白。"), user);
  await apply({ type: "task.start", taskId: dependent, expectedVersion: await version(dependent), reason: "Start" });
  const blocked = await messageOf({ type: "runtime.run.reserve", runId: randomUUID(), taskId: dependent, sessionId: await freshSession(),
    expectedVersion: await version(dependent), input: "Do it." });
  assert.equal(blocked.code, "TASK_DEPENDENCY_BLOCKED", blocked.message);
  assert.match(blocked.message, /交了/);
  assert.doesNotMatch(blocked.message, /dependencies/);
  const started = await task(taskId);
  const reopen = await messageOf({ type: "task.update", taskId, expectedVersion: started.version, title: started.title, content: started.content,
    acceptance: "1. 换一条", owner: started.owner, reason: "scope" });
  assert.equal(reopen.code, "REOPEN_REQUIRED", reopen.message);
  assert.doesNotMatch(reopen.message, /Return the Task/);
});

test("the responsible Role is named, not shown as a string of characters", async () => {
  const unnamed = await started({ completionBoundary: "delivered" });
  assert.equal((await indexRow(unnamed)).responsible.label, `负责 Role ${roleId}`, "no title registered: the identifier is all there is");
  const named = randomUUID(), revisionId = randomUUID();
  await onClient(async client => {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, named, revisionId]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{"title":"页面开发"}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [projectId, named, revisionId]);
    await client.query("COMMIT");
  });
  const taskId = await started({ completionBoundary: "delivered", owner: named });
  assert.equal((await indexRow(taskId)).responsible.label, "负责人：页面开发");
});

test("the milestone counts read what was really used from the records: a good use, not a handover or an old closure", async () => {
  const countedAsUsed = async (taskId: string) => (await readTaskStageFacts(pool, projectId)).find(fact => fact.taskId === taskId)!.usedForReal;
  const { taskId, deliveryId, merge } = await accepted(204, plan());
  merge();
  await workflow.recordHandovers(projectId);
  assert.equal(await countedAsUsed(taskId), false, "handed over is not yet used");
  await apply(use(taskId, deliveryId, "good", "任务页最上面有进度线。"), user);
  assert.equal(await countedAsUsed(taskId), true, "used, not yet closed");
  await apply(await close(taskId, deliveryId));
  assert.equal(await countedAsUsed(taskId), true, "used and closed");
  const bad = await accepted(205, plan());
  bad.merge();
  await workflow.recordHandovers(projectId);
  await apply(use(bad.taskId, bad.deliveryId, "good", "任务页最上面有进度线。"), user);
  await apply(use(bad.taskId, bad.deliveryId, "bad", "第二次打开是一片空白。"), user);
  assert.equal(await countedAsUsed(bad.taskId), false, "a bad use takes it back");
  const old = await started({ completionBoundary: "delivered" });
  const oldDelivery = await deliver(old, { artifactRef: "doc://old-count", artifactRevision: "r1", contentHash: hash("old-count") });
  await apply(accept(old, oldDelivery, [{ number: 1, result: "passed" }]), checker);
  await apply(await close(old, oldDelivery));
  assert.equal(await countedAsUsed(old), false, "finished without an agreed real use");
});

test("what a person reads about real use has no long identifier or command name outside the line meant for an agent", async () => {
  const { taskId, deliveryId, merge } = await accepted(206, plan());
  merge();
  await workflow.recordHandovers(projectId);
  const people = (text: string) => text.split("\n").filter(line => !line.startsWith("（智能体用：")).join("\n");
  const plain = (text: string) => assert.doesNotMatch(people(text), /task\.liveUse|记 bad|[0-9a-f]{8}-[0-9a-f]{4}/);
  const item = (await workflow.liveUseReminders(projectId)).items.find(entry => entry.taskId === taskId)!;
  const reminder = liveUseText(item);
  plain(reminder);
  assert.ok(reminder.includes(`（智能体用：task.liveUse.record，taskId ${taskId}，deliveryId ${deliveryId}`), reminder);
  const missing = await messageOf(await close(taskId, deliveryId));
  assert.equal(missing.code, "LIVE_USE_MISSING", missing.message);
  plain(missing.message);
  const stale = await messageOf(use(taskId, randomUUID(), "good", "任务页最上面有进度线。"), user);
  assert.equal(stale.code, "STALE_DELIVERY", stale.message);
  plain(stale.message);
  assert.ok(stale.message.includes(`（智能体用：deliveryId 填 ${deliveryId}）`), stale.message);
});

test("a Task changed between its acceptance and the recorded handover says the acceptance no longer counts", async () => {
  const { taskId } = await accepted(207, plan());
  const now = await task(taskId);
  await apply({ type: "task.update", taskId, expectedVersion: now.version, title: "改了要做的事", content: now.content,
    acceptance: now.acceptance, owner: now.owner, reason: "scope" });
  assert.match((await indexRow(taskId)).nextAction, /^任务改过了，上次的验收不算，要重新交付。/);
  assert.equal(await reasonOf(taskId), "还没交了：任务改过了，要重新交付");
});

const voided = /任务改过了，上次的验收不算/;
/** The words for a changed Task, on the task page and in the work list alike. */
async function says(taskId: string, expected: boolean, at: string) {
  assert.equal(/任务改过了/.test(await reasonOf(taskId)), expected, `${at}: ${await reasonOf(taskId)}`);
  assert.equal(voided.test((await indexRow(taskId)).nextAction), expected, `${at}: ${(await indexRow(taskId)).nextAction}`);
}
const reserveRework = async (taskId: string) => {
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: await version(taskId), input: "Do it again." });
  return runId;
};
const redo = async (taskId: string) => {
  // Where the author has a line the rework queues itself there; these rounds are redone by hand.
  const entry = (await workflow.listSessionLineEntries(lead, projectId, sessionId)).find(item => item.taskId === taskId);
  if (entry) await apply({ type: "line.remove", entryId: entry.id, expectedVersion: entry.version, reason: "Redo by hand" });
  await apply({ type: "task.reopen", taskId, expectedVersion: await version(taskId), reason: "Rework" });
  await apply({ type: "task.start", taskId, expectedVersion: await version(taskId), reason: "Rework" });
};

test("a new revision with the same content is not a changed Task: rework after a failed acceptance, rework after a bad use, back to todo", async () => {
  // Acceptance failed, the rework Run reserved.
  const failed = randomUUID();
  await apply({ ...base(failed), acceptance: "1. 页面能打开", liveUsePlan: plan() });
  await apply({ type: "task.start", taskId: failed, expectedVersion: 1, reason: "Start" });
  const failedDelivery = await deliver(failed, { artifactRef: "git:owner/repo", artifactRevision: "a1", contentHash: hash("failed-rework") });
  await apply({ type: "observation.record", taskId: failed, deliveryId: failedDelivery, observer: checker.actorId, observerKind: "agent",
    result: "failed", evidence: "Opened", reason: "Broken", conditionResults: [{ number: 1, result: "failed", reason: "打不开" }] }, checker);
  await redo(failed);
  const first = await reserveRework(failed);
  await says(failed, false, "failed acceptance, rework reserved");
  await finishRun(first);

  // Bad use, the rework Run reserved.
  const bad = await accepted(208, plan());
  bad.merge();
  await workflow.recordHandovers(projectId);
  await apply(use(bad.taskId, bad.deliveryId, "bad", "打开是一片空白。"), user);
  await redo(bad.taskId);
  const second = await reserveRework(bad.taskId);
  await says(bad.taskId, false, "bad use, rework reserved");
  await finishRun(second);
  const late = await messageOf(use(bad.taskId, bad.deliveryId, "good", "现在打开能看到了。"), user);
  assert.equal(late.code, "STALE_DELIVERY", late.message);
  assert.doesNotMatch(late.message, /任务改过了/, "a reserved Run changed no words");

  // Accepted, not yet handed over, back to todo: and then the title really changes.
  const back = await accepted(209, plan());
  await apply({ type: "task.reopen", taskId: back.taskId, expectedVersion: await version(back.taskId), reason: "Back to todo" });
  await says(back.taskId, false, "back to todo");
  const now = await task(back.taskId);
  await apply({ type: "task.update", taskId: back.taskId, expectedVersion: now.version, title: "改了标题", content: now.content,
    acceptance: now.acceptance, owner: now.owner, reason: "scope" });
  await says(back.taskId, true, "title changed");
  await apply({ type: "task.start", taskId: back.taskId, expectedVersion: await version(back.taskId), reason: "Again" });
  const changed = await messageOf(use(back.taskId, back.deliveryId, "good", "现在打开能看到了。"), user);
  assert.match(changed.message, /任务改过了/);
});

test("sent back it stays until it is handed over anew, whatever comes of making it again; what nobody sent back only came to nothing", async () => {
  const seen = async (taskId: string) => { const row = await indexRow(taskId); return [row.phase, row.sentBack, wasSentBack(row), cameToNothing(row)]; };
  // A Run that broke off holds its Session, so each has its own.
  const breaksOff = async (taskId: string) => { const runId = randomUUID();
    await apply({ type: "runtime.run.reserve", runId, taskId, sessionId: await freshSession(), expectedVersion: await version(taskId), input: "Do it again." });
    await finishRun(runId, "failed"); };
  const handIn = (taskId: string, ref: string) => deliver(taskId, { artifactRef: `doc://${ref}`, artifactRevision: "r1", contentHash: hash(ref) });
  const failed = (taskId: string, deliveryId: string) => apply({ type: "observation.record", taskId, deliveryId, observer: checker.actorId, observerKind: "agent",
    result: "failed", evidence: "Opened", reason: "Broken", conditionResults: [{ number: 1, result: "failed", reason: "打不开" }] }, checker);

  const tried = await started();
  await failed(tried, await handIn(tried, "tried"));
  assert.deepEqual(await seen(tried), ["rework", true, true, null], "sent back by who tried it");
  await redo(tried); await breaksOff(tried);
  assert.deepEqual(await seen(tried), ["rework", true, true, "broke"], "given out again, which writes it anew, and that broke off");
  await redo(tried); await handIn(tried, "tried-again");
  assert.deepEqual(await seen(tried), ["awaiting_acceptance", false, false, null], "handed over anew");
  await redo(tried); await breaksOff(tried);
  assert.deepEqual(await seen(tried), ["rework", false, false, "broke"], "what was sent back was the one before");

  const used = await accepted(212, plan());
  used.merge(); await workflow.recordHandovers(projectId);
  assert.equal((await indexRow(used.taskId)).sentBack, false);
  await apply(use(used.taskId, used.deliveryId, "bad", "打开是一片空白。"), user);
  assert.deepEqual(await seen(used.taskId), ["rework", true, true, null], "sent back by a real use");
  await redo(used.taskId); await breaksOff(used.taskId);
  assert.deepEqual(await seen(used.taskId), ["rework", true, true, "broke"]);

  const never = await started();
  assert.equal((await indexRow(never)).sentBack, false);
  await breaksOff(never);
  assert.deepEqual(await seen(never), ["rework", false, false, "broke"], "never handed over");
});

test("one Task whose words cannot be compared does not stop the work list, and a cancelled Task is not compared", async t => {
  const broken = await accepted(210, plan()), gone = await accepted(211, plan());
  await apply({ type: "task.reopen", taskId: broken.taskId, expectedVersion: await version(broken.taskId), reason: "Back" });
  await apply({ type: "task.cancel", taskId: gone.taskId, expectedVersion: await version(gone.taskId), reason: "Not doing it" });
  // The accepted revision loses its sealed basis, as no command would leave it: comparing it throws.
  await pool.query(`ALTER TABLE "${schema}".task_revision DROP CONSTRAINT task_revision_basis_state_check, DISABLE TRIGGER USER`);
  await pool.query(`UPDATE "${schema}".task_revision SET basis_set_id=NULL
    WHERE (task_id,revision_id) IN (SELECT task_id,task_revision_id FROM "${schema}".delivery WHERE task_id=ANY($1))`, [[broken.taskId, gone.taskId]]);
  await pool.query(`ALTER TABLE "${schema}".task_revision ENABLE TRIGGER USER`);
  const warned = t.mock.method(console, "warn", () => {});
  const page = await readLeaderWorkTasks(pool, projectId, { view: "tasks", limit: 200, includeClosed: true });
  assert.doesNotMatch(page.items.find(item => item.taskId === broken.taskId)!.nextAction, /任务改过了/);
  const lines = warned.mock.calls.map(call => String(call.arguments[0]));
  assert.ok(lines.some(line => line.includes(broken.taskId)), lines.join("\n"));
  assert.ok(!lines.some(line => line.includes(gone.taskId)), "a cancelled Task is skipped");
});

/** The resident queue pump against the real service, looking at one queue. `beforeRelease` runs once, after the pump's read. */
function pumpOn(queueId: string, beforeRelease?: () => Promise<unknown>, saved?: (operationId: string) => CommandResult | null) {
  const errors: string[] = [];
  let pending = beforeRelease;
  const service = Object.assign(Object.create(queueFlow) as WorkflowService, {
    listResidentQueues: async (principal: Principal, project: string) =>
      (await queueFlow.listResidentQueues(principal, project)).filter(queue => queue.id === queueId),
    execute: async (principal: Principal, command: Command) => {
      if (command.type === "queue.release" && pending) { const once = pending; pending = undefined; await once(); }
      return saved?.((command as { operationId: string }).operationId) ?? queueFlow.execute(principal, command);
    },
  });
  const pump = new ResidentQueuePump({ workflow: service, credentials: async () => [lead], enabled: async () => true, canWrite: () => true,
    pollIntervalMs: 60_000, onError: error => errors.push(String((error as Error).message)) });
  return { errors, tick: () => pump.tick() };
}
const entriesOf = async (queueId: string) => (await uow.read(projectId, reader => reader.queue!.getResidentQueue(queueId)))!.entries
  .sort((a, b) => a.position - b.position);
/** A recovery gate that is busy with something else than this claim, then open again. */
const gateBusy = (session: string) => pool.query(`UPDATE session_recovery_gate SET phase='blocked',cause_kind='message',
  cause_id=$3,cause_state='failed',reason='test: a failed message',version=version+1 WHERE project_id=$1 AND session_id=$2`,
  [projectId, session, randomUUID()]);
const gateOpen = (session: string) => pool.query(`UPDATE session_recovery_gate SET phase='open',cause_kind=NULL,cause_id=NULL,
  cause_state=NULL,reason='',version=version+1 WHERE project_id=$1 AND session_id=$2`, [projectId, session]);
async function claimedAndDelivered(extra: Record<string, unknown> = {}) {
  const session = await freshSession(), first = await started(extra);
  const queue = await queueOf(session, [first]);
  const claimed = await queue.claim(0);
  const deliveryId = await deliverRun(first, claimed.reserved, `doc://pump-${first}`);
  return { session, first, queue, claimed, deliveryId };
}
const observe = (taskId: string, deliveryId: string, result: "used" | "failed") => apply({ type: "observation.record", taskId, deliveryId,
  observer: checker.actorId, observerKind: "agent", result, evidence: "Looked again", reason: "Checked",
  conditionResults: [result === "used" ? { number: 1, result: "passed" } : { number: 1, result: "failed", reason: "打不开" }] }, checker);

test("a release the recovery gate cannot take yet leaves nothing behind: the pump releases once the gate is open", async () => {
  const { session, first, queue, deliveryId } = await claimedAndDelivered();
  await handOver(first, deliveryId);
  const pump = pumpOn(queue.queueId);
  await gateBusy(session);
  await pump.tick(); await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "claimed");
  await gateOpen(session);
  await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "released");
  assert.deepEqual(pump.errors, [], "waiting is not an error");
});

test("sent back between the pump's read and the release, then judged used again: the next round releases", async () => {
  const { first, queue, deliveryId } = await claimedAndDelivered();
  await handOver(first, deliveryId);
  const pump = pumpOn(queue.queueId, () => observe(first, deliveryId, "failed"));
  await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "claimed");
  await observe(first, deliveryId, "used");
  await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "released");
  assert.deepEqual(pump.errors, []);
});

test("an accepted release the recovery gate cannot take yet is retried too (the same fault, older than `used`)", async () => {
  const { session, first, queue, deliveryId } = await claimedAndDelivered({ completionBoundary: "delivered" });
  await apply(accept(first, deliveryId, [{ number: 1, result: "passed" }]), checker);
  await apply(await close(first, deliveryId));
  const pump = pumpOn(queue.queueId);
  await gateBusy(session);
  await pump.tick(); await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "claimed");
  await gateOpen(session);
  await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "released");
  assert.deepEqual(pump.errors, []);
});

test("a queue item held because its handed-over prerequisite was sent back goes on by itself after the next handover", async () => {
  const session = await freshSession(), first = await started(), next = await started();
  const queue = await queueOf(session, [first, next]);
  const claimed = await queue.claim(0);
  const deliveryId = await deliverRun(first, claimed.reserved, `doc://pump-${first}`);
  await handOver(first, deliveryId);
  await queue.release(0, claimed.claimId!);
  await observe(first, deliveryId, "failed");
  const pump = pumpOn(queue.queueId);
  await pump.tick(); await pump.tick(); await pump.tick();
  const waiting = (await entriesOf(queue.queueId))[1]!;
  assert.deepEqual([waiting.state, waiting.holdCode], ["held", "handover_withdrawn"]);
  assert.match(waiting.holdReason!, /重新交了以后，这一项自动接着走/);
  assert.equal((await indexRow(next)).queueHold, "dependency", "a reader of the Task sees a dependency hold");
  assert.deepEqual(pump.errors, []);
  await observe(first, deliveryId, "used");
  await pump.tick();
  const going = (await entriesOf(queue.queueId))[1]!;
  assert.deepEqual([going.state, going.holdCode], ["claimed", null]);
  assert.deepEqual(pump.errors, []);
});

test("a claim the recovery gate cannot take yet leaves nothing behind: the pump claims once the gate is open", async () => {
  const session = await freshSession(), first = await started();
  const queue = await queueOf(session, [first]);
  const pump = pumpOn(queue.queueId);
  assert.equal((await gateBusy(session)).rowCount, 1);
  await pump.tick(); await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "queued");
  assert.equal((await gateOpen(session)).rowCount, 1);
  await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "claimed");
  assert.deepEqual(pump.errors, [], "waiting is not an error");
});

test("a refusal of that kind saved by an older build does not keep its entry queued for ever", async () => {
  const session = await freshSession(), first = await started();
  const queue = await queueOf(session, [first]);
  const [entry] = await entriesOf(queue.queueId);
  // What the older build journalled under the pump's operation ID, replayed by the service on every round.
  const adopted = (await uow.read(projectId, reader => reader.queue!.getResidentQueue(queue.queueId)))!.adoptedVersion;
  const saved = queueIntentId("run.reserve", projectId, queue.queueId, entry!.id, String(adopted), String(entry!.version), "1");
  const replayed: string[] = [];
  const pump = pumpOn(queue.queueId, undefined, operationId => operationId !== saved ? null
    : (replayed.push(operationId), { status: "rejected", operationId, code: "SESSION_RECOVERY_REQUIRED", message: "saved earlier" }));
  await pump.tick();
  assert.equal(replayed.length, 1, "the pump asked under the saved ID");
  assert.equal((await entriesOf(queue.queueId))[0]!.state, "claimed");
  assert.deepEqual(pump.errors, []);
});

test("what lets a held item go on by itself is its hold code, not the sentence written for people", async () => {
  const session = await freshSession(), first = await started(), next = await started();
  const queue = await queueOf(session, [first, next]);
  const claimed = await queue.claim(0);
  const deliveryId = await deliverRun(first, claimed.reserved, `doc://reworded-${first}`);
  await handOver(first, deliveryId);
  await queue.release(0, claimed.claimId!);
  await observe(first, deliveryId, "failed");
  const pump = pumpOn(queue.queueId);
  await pump.tick(); await pump.tick();
  const held = (await entriesOf(queue.queueId))[1]!;
  assert.equal(held.state, "held");
  await pool.query("UPDATE resident_queue_entry SET hold_reason='换了一种说法' WHERE project_id=$1 AND queue_id=$2 AND entry_id=$3",
    [projectId, queue.queueId, queue.entryIds[1]]);
  await observe(first, deliveryId, "used");
  await pump.tick();
  assert.equal((await entriesOf(queue.queueId))[1]!.state, "claimed");
  assert.deepEqual(pump.errors, []);
});

test("a Run reserved before the prerequisite was ever handed over does not count as having been let through", async () => {
  const session = await freshSession(), dependent = await started();
  const early = randomUUID();
  await apply({ type: "runtime.run.reserve", runId: early, taskId: dependent, sessionId: session,
    expectedVersion: await version(dependent), input: "Do it." });
  await finishRun(early, "failed");
  const later = await freshSession();
  const { taskId, deliveryId, merge } = await accepted(91, plan());
  await new PgLeaderWorkWriter(pool).setTaskDependencies(lead, projectId, { operationId: randomUUID(), projectId, taskId: dependent,
    expectedTaskVersion: await version(dependent), expectedDependencyVersion: 0, dependsOnTaskIds: [taskId], reason: "Needs it after all" });
  merge();
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
  await apply(use(taskId, deliveryId, "bad", "打不开。"), user);
  const held = await run({ type: "runtime.run.reserve", runId: randomUUID(), taskId: dependent, sessionId: later,
    expectedVersion: await version(dependent), input: "Do it." });
  assert.equal(held.status === "rejected" && held.code, "TASK_DEPENDENCY_BLOCKED", JSON.stringify(held));
  assert.doesNotMatch((await indexRow(dependent)).nextAction, /本件已开工/);
});

// The project event stream (migration 199) hears of all three through leader_work_change: a client reads the Task again.
test("handed over, the agreed use and each record of use reach the project event stream as changes of the Task", async () => {
  const { taskId, deliveryId, merge } = await accepted(92, plan());
  merge();
  const tasksHeard = async (work: () => Promise<unknown>) => {
    const start = await projectEventHead(pool, projectId);
    await work();
    return (await readProjectEvents(pool, projectId, start, 500)).rows
      .flatMap(row => row.event.kind === "object.changed" && row.event.objectType === "task" ? [row.event.objectId] : []);
  };
  assert.ok((await tasksHeard(() => workflow.recordHandovers(projectId))).includes(taskId), "handed over");
  assert.ok((await tasksHeard(() => apply({ type: "task.liveUse.plan", taskId, ...plan(), reason: "Agreed again" }))).includes(taskId), "agreed use");
  assert.ok((await tasksHeard(() => apply(use(taskId, deliveryId, "good", "能用。"), user))).includes(taskId), "record of use");
});

test("what was agreed before the start still counts after it: the group a Task came from hears once that it is made and not used yet, the Sessions page counts what waits for acceptance", async () => {
  const groupId = randomUUID(), now = () => new Date().toISOString(), acting = now(), origins = new PgTaskOrigins(pool, projectId);
  await apply({ type: "message.group.register", groupId, provider: "wechat", connectionId: "wx", conversationId: "group-1@chatroom", label: "群 1", audience: "agency", ownerActorId: lead.actorId, sessionId, wake: "doorbell" });
  const collect = async (from = origins) => (await from.collect(acting, change => change.kind, now(), sendsBack as never)).map(notice => [notice.taskId, notice.kind]);
  const waiting = () => uow.read(projectId, async reader => (await reader.sessionObservation!("").directory({ limit: 1, membership: "all" })).attention.pendingAcceptance!);
  /** Made, put right, started, delivered and accepted as people do it: the second revision has what counts, the later ones say nothing of it. */
  const made = async (name: string) => {
    const taskId = randomUUID(), before = await waiting(), agreed = { ...base(taskId), acceptance: "1. 结论能读" }; await apply({ ...agreed, consumer: "earlier-checker", completionBoundary: "delivered" });
    await origins.recordOrigin({ taskId, sessionId, groupId, source: "caller", actorId: lead.actorId, at: now() });
    await apply({ ...agreed, type: "task.update", expectedVersion: 1, reason: "Agreed" }); await apply({ type: "task.start", taskId, expectedVersion: 2, reason: "Start" });
    const delivery = await deliver(taskId, { artifactRef: `doc://${name}`, artifactRevision: "r1", contentHash: "d".repeat(64) });
    assert.equal(await waiting(), before + 1, "delivered: its acceptance waits"); await apply(accept(taskId, delivery, [{ number: 1, result: "passed" }]), checker); assert.equal(await waiting(), before);
    assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [taskId]); return taskId;
  };
  const told = await made("told"); assert.deepEqual(await collect(), [[told, "awaiting_use"]]); assert.deepEqual(await collect(), [], "once");

  // Not checked is not answered yet. Sent back, it waits for its author; delivered again, for its acceptance; opened again, what was delivered before does not count.
  const back = randomUUID(), quiet = await waiting(), start = async () => apply({ type: "task.start", taskId: back, expectedVersion: await version(back), reason: "Start" });
  const handIn = (ref: string) => deliver(back, { artifactRef: `doc://${ref}`, artifactRevision: "r1", contentHash: hash(ref) }), answer = (delivery: string, result: string) =>
    apply({ ...accept(back, delivery, [{ number: 1, result, ...(result === "failed" && { reason: "打不开" }) }]), result: "notUsed" }, checker);
  await apply({ ...base(back), acceptance: "1. 结论能读" }); await start(); const first = await handIn("back-1"); assert.equal(await waiting(), quiet + 1);
  await answer(first, "notChecked"); assert.equal(await waiting(), quiet + 1, "only not checked"); await answer(first, "failed"); assert.equal(await waiting(), quiet, "sent back");
  const again = async () => {
    const queued = await uow.read(projectId, reader => reader.sessionLines!.getLiveSessionLineEntryForTask(back));
    if (queued) await apply({ type: "line.remove", entryId: queued.id, expectedVersion: queued.version, reason: "Redo by hand" });
    await apply({ type: "task.reopen", taskId: back, expectedVersion: await version(back), reason: "Rework" }); await start();
  };
  await again(); await handIn("back-2"); assert.equal(await waiting(), quiet + 1, "delivered again"); await again(); assert.equal(await waiting(), quiet, "nothing is delivered for what it is now");

  // As it was read before, from the current revision alone, nothing was said, and it was noted as seen: reading it right now does not bring it up again.
  let asBefore = 0; const old = (sql: string) => sql.replace(/LEFT JOIN LATERAL \(SELECT a\.completion_boundary[^]*?\) tp ON true/, () => { asBefore += 1;
    return "LEFT JOIN task_proposal tp ON tp.project_id=t.project_id AND tp.task_id=t.task_id AND tp.task_revision_id=t.current_revision_id"; });
  const before = new PgTaskOrigins({ connect: async () => { const client = await pool.connect();
    return { query: (sql: string, values?: unknown[]) => client.query(old(sql), values), release: () => client.release() }; } } as unknown as pg.Pool, projectId);
  await made("missed"); assert.deepEqual(await collect(before), [], "what was wrong"); assert.equal(asBefore, 1); assert.deepEqual(await collect(), [], "missed then is not told now");
});
