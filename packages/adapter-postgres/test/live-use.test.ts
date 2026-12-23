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
import { PgLeaderWorkWriter, readLeaderWorkTask } from "../src/work-index.ts";
import { PgResidentQueue } from "../src/queues.ts";
import { PgTaskTimingQueries, PgTaskTimingStore } from "../src/task-timing.ts";
import { taskTimingScopeId } from "@evoloop/contracts/task-timing";
import { gitMergeFacts } from "../../../apps/coordinator/src/completion/merge-facts.ts";
import { reworkBlock } from "../../../apps/coordinator/src/session-line/dispatch-text.ts";
import { LiveUseReminder } from "../../../apps/coordinator/src/completion/live-use-reminder.ts";
import { seedSealingWorkerSubmission } from "./signed-worker-fixture.js";
import { canonicalTaskInputJson, taskInputSignature } from "../../core/src/task-input.ts";
import { reserveRuntime } from "../../core/src/runtime/reserve.ts";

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
  await apply({ ...base(taskId), acceptanceItems: items, taskSize: "hard", notPass: "旧任务打不开", liveUsePlan: plan() });
  await onClient(client => new PgTaskTimingQueries(client, projectId)
    .create(taskId, { executeAtUtc: first, timezone: "Asia/Taipei", repeat: "daily" }, lead.actorId, new Date().toISOString()));
  const tick = (at: string) => new PgTaskTimingStore(pool).tick(projectId, at, lead.actorId, roleId, taskTimingScopeId(taskId));
  await tick(first);
  const copy = (await tick(second))[0]!;
  assert.equal(copy.created, true);
  const made = await read(copy.taskId);
  assert.equal(made.proposal?.completionBoundary, "used");
  assert.equal(made.proposal?.taskSize, "hard");
  assert.equal(made.proposal?.notPass, "旧任务打不开");
  assert.deepEqual(made.proposal?.acceptanceItems, items);
  assert.equal(made.completion?.liveUse?.plan?.by, user.actorId);
  assert.equal(made.completion?.liveUse?.plan?.dueAt, second);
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
  const past = () => new Date(Date.now() - 60_000).toISOString();
  const { taskId, deliveryId, merge } = await accepted(10, { by: user.actorId, dueAt: past(), where: "任务页" });
  merge();
  renameSync(dir, `${dir}-away`);
  try {
    const round = await workflow.recordHandovers(projectId);
    assert.deepEqual([round.recorded, round.failed], [[], []]);
    assert.match((await read(taskId)).completion!.reason, /读不到/);
    const row = await indexRow(taskId);
    assert.equal(row.phase, "awaiting_close");
    assert.match(row.nextAction, /completion\.reason/);
  } finally { renameSync(`${dir}-away`, dir); }
  assert.deepEqual((await workflow.recordHandovers(projectId)).recorded, [taskId]);

  const mine = (await workflow.liveUseWaiting(user, projectId)).items.find(item => item.taskId === taskId)!;
  assert.deepEqual([mine.due, mine.forYou, mine.deliveryId], [true, true, deliveryId]);
  assert.equal((await workflow.liveUseWaiting(lead, projectId)).items.find(item => item.taskId === taskId)!.forYou, false);
  assert.match((await indexRow(taskId)).nextAction, /约定的真用时间已过/);

  const sent: string[] = [];
  const reminder = () => new LiveUseReminder({ waiting: id => workflow.liveUseReminders(id),
    session: async (_project, actorId) => actorId === user.actorId ? sessionId : null,
    post: async (_project, _session, content, messageId) => { sent.push(`${messageId} ${content}`); return { ok: true }; } });
  const one = reminder();
  await one.remind(projectId); await one.remind(projectId);
  assert.equal(sent.length, 1, "told once; the Task without a date or with a later one is not told");
  assert.match(sent[0]!, /到日子该真用了/);
  await reminder().remind(projectId);
  assert.equal(sent[1], sent[0], "after a restart the same message identifier is posted, which the message ledger takes once");
  await apply({ type: "task.liveUse.plan", taskId, by: user.actorId, dueAt: past(), where: "手机", reason: "改约" });
  await one.remind(projectId);
  assert.notEqual(sent[2]!.split(" ")[0], sent[0]!.split(" ")[0], "a new agreement is a new reminder");

  const started = await dependentOn(taskId), waiting = await dependentOn(taskId);
  await apply({ type: "task.start", taskId: started, expectedVersion: await version(started), reason: "Start" });
  await apply(use(taskId, deliveryId, "bad", "打不开。"), user);
  assert.equal((await workflow.liveUseWaiting(user, projectId)).items.some(item => item.taskId === taskId), false);
  const going = await indexRow(started), held = await indexRow(waiting);
  assert.equal(going.dependencies[0]!.liveUseFailed, true);
  assert.match(going.nextAction, /前一件真用没过.*本件已开工，照做/);
  assert.deepEqual(await blockers(started), [], "a started dependent is not called back");
  assert.match(held.nextAction, /前一件真用没过/);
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
