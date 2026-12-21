// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
// The Leader hears once, per Delivery, that a Task met every condition `task.close` checks. Real PostgreSQL and a real git repository: `used` is signed first, the
// merge comes later and leaves no event in the database. The notice never closes the Task and never appears while the close would be refused.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import { PostgresUnitOfWork, migrate } from "@evoloop/adapter-postgres";
import { readLeaderWorkTask } from "@evoloop/adapter-postgres/work-index";
import { closeReadyCandidates, onlyClosingLeft, recordCloseReady } from "@evoloop/adapter-postgres/close-ready";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import { gitMergeFacts } from "../../apps/coordinator/src/completion/merge-facts.js";
import { CloseReadyPump } from "../../apps/coordinator/src/completion/close-ready-pump.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/evoloop.*test/.test(new URL(url).pathname)) throw new Error("dedicated evoloop test DB required");
const schema = `el_close_ready_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const projectId = randomUUID(), roleId = fixtureRoleId("owner");
const dir = mkdtempSync(join(tmpdir(), "evoloop-close-ready-"));
const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
const commit = (name: string) => { writeFileSync(join(dir, name), name); git("add", name); git("commit", "-q", "-m", `add ${name}`); return git("rev-parse", "HEAD"); };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const owner: Principal = { actorId: "owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
const consumer: Principal = { actorId: "consumer", projectIds: [projectId], permissions: ["task", "document", "session"] };
// Two hours ago by default, so a `used` is past the quiet time.
let at = new Date(Date.now() - 2 * 3600_000).toISOString();
const deps = { uow: new PostgresUnitOfWork(pool), clock: { now: () => at }, ids: { next: randomUUID }, hasher: { hash: sha }, mergeFacts: gitMergeFacts(() => [{ projectId, root: dir }]) };
const service = new WorkflowService({ ...deps, requireCompletionBoundary: true }), undeclared = new WorkflowService(deps);
const run = (who: Principal, data: Record<string, unknown>, by = service): Promise<CommandResult> => by.execute(who, { ...data, projectId, operationId: randomUUID() } as Command);
const yes = (r: CommandResult) => { assert.equal(r.status, "applied", JSON.stringify(r)); return r as Extract<CommandResult, { status: "applied" }>; };
let writable = true;
const errors: unknown[] = [];
const pump = new CloseReadyPump({ projects: async () => [projectId], candidates: (id, after, batch) => closeReadyCandidates(pool, id, 30, after, batch),
  onlyClosingLeft: (id, taskId) => onlyClosingLeft(pool, id, taskId),
  refusal: (id, taskId, deliveryId) => service.closeRefusal(id, taskId, deliveryId), record: (id, item) => recordCloseReady(pool, id, item),
  canWrite: () => writable, pollIntervalMs: 60_000, onError: error => errors.push(error) });
const announced = async () => { await pump.tick(); assert.deepEqual(errors, []); return (await pool.query("SELECT task_id,source_event_id,level FROM leader_result_notice WHERE kind='close_ready'")).rows; };

async function delivered(boundary: "merged" | "delivered" | null, artifact: { artifactRef: string; artifactRevision: string }, technicalResult = "passed") {
  const taskId = randomUUID();
  yes(await run(owner, { type: "task.create", taskId, title: "Ship it", content: "Deliver", acceptance: "Used", owner: roleId, consumer: "consumer", ...(boundary ? { completionBoundary: boundary } : {}) }, boundary ? service : undeclared));
  yes(await run(owner, { type: "task.start", taskId, expectedVersion: 1, reason: "Start" }));
  const delivery = yes(await run(owner, { type: "delivery.record", taskId, expectedVersion: 2, ...artifact, contentHash: sha(taskId), technicalResult, technicalEvidence: "Checked", reason: "Delivered" }));
  return { taskId, deliveryId: delivery.revisionId!, version: delivery.version! };
}
const observe = async (item: { taskId: string; deliveryId: string }, result: string) =>
  yes(await run(consumer, { type: "observation.record", taskId: item.taskId, deliveryId: item.deliveryId, observer: "consumer", observerKind: "agent", result, evidence: "Read it", reason: "Checked", ...(result === "used" ? { conditionResults: [{ number: 1, result: "passed" as const }] } : {}) }));
const close = (item: { taskId: string; deliveryId: string; version: number }) => run(owner, { type: "task.close", taskId: item.taskId, deliveryId: item.deliveryId,
  expectedVersion: item.version, acceptanceResult: "met", acceptanceEvidence: "Used", reason: "Close" });

after(async () => { await pool.end(); const c = new pg.Client({ connectionString: url }); await c.connect(); try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); } rmSync(dir, { recursive: true, force: true }); });

test("the Leader is told once that a Task can be closed, only when the close rule would accept it", async () => {
  await migrate(url, schema);
  git("init", "-q", "-b", "main"); git("remote", "add", "origin", "git@github.com:owner/repo.git"); commit("base");
  git("checkout", "-q", "-b", "feature"); const head = commit("feature"); git("checkout", "-q", "main");
  yes(await run(owner, { type: "project.create", title: "Close ready" })); await seedFixtureRole(pool, projectId, roleId);

  const merged = await delivered("merged", { artifactRef: "https://github.com/owner/repo/pull/12", artifactRevision: head });
  assert.equal((await service.closeRefusal(projectId, merged.taskId, merged.deliveryId))?.code, "MERGE_NOT_VERIFIED");
  assert.deepEqual(await announced(), [], "no use yet");
  await observe(merged, "used");
  assert.deepEqual(await announced(), [], "used, but the PR is not on the main line");
  git("merge", "--no-ff", "-q", "-m", "Merge pull request #12 from owner/feature", "feature");
  writable = false;
  assert.deepEqual(await announced(), [], "a coordinator without the write lease records nothing");
  writable = true;
  assert.deepEqual(await announced(), [{ task_id: merged.taskId, source_event_id: merged.deliveryId, level: "digest" }]);
  assert.equal((await announced()).length, 1, "once per Delivery");
  const left = await service.getTask(owner, projectId, merged.taskId);
  assert.deepEqual([left.task.state, left.task.version, left.closures?.length], ["in_progress", merged.version, 0], "the check and the notice change nothing on the Task");
  yes(await close(merged));
  assert.equal((await service.closeRefusal(projectId, merged.taskId, merged.deliveryId))?.code, "INVALID_STATE");
});

test("what the close rule refuses, and a fresh `used`, are not announced", async () => {
  const before = (await announced()).length;
  const artifact = () => ({ artifactRef: `fixture:${randomUUID()}`, artifactRevision: "v1" });
  const failed = await delivered("delivered", artifact(), "failed"); await observe(failed, "used");
  const sentBack = await delivered("delivered", artifact()); await observe(sentBack, "used"); await observe(sentBack, "failed");
  const arranged = await delivered("delivered", artifact()); await observe(arranged, "used");
  await pool.query(`INSERT INTO task_acceptance_relay(project_id,relay_id,operation_id,request_hash,task_id,task_revision_id,delivery_id,stage,scope_key,scope_description,
    reason,mode,recipient_actor_id,state,arranged_by,created_at,updated_at) SELECT project_id,$3,$4,$5,task_id,current_revision_id,$2,'candidate','all','scope','fixture','human',
    'named-human','linked','leader',now(),now() FROM task WHERE task_id=$1`, [arranged.taskId, arranged.deliveryId, randomUUID(), randomUUID(), sha("relay")]);
  at = new Date().toISOString();
  const fresh = await delivered("delivered", artifact()); await observe(fresh, "used");
  assert.equal((await announced()).length, before);
  // Each of the first three is refused by the close itself; the fresh one only waits for its quiet time.
  for (const item of [failed, sentBack, arranged]) assert.equal((await close(item)).status, "rejected");
  assert.equal(await service.closeRefusal(projectId, fresh.taskId, fresh.deliveryId), null);
  assert.deepEqual((await closeReadyCandidates(pool, projectId, 0)).map(item => item.taskId), [fresh.taskId]);
});

const followUp = async (item: { taskId: string }, waitingOn: { kind: string; id: string }) => {
  const { task } = await service.getTask(owner, projectId, item.taskId);
  yes(await run(owner, { type: "task.attention.followUp.set", taskId: item.taskId, expectedTaskVersion: task.version, expectedTaskRevisionId: task.currentRevisionId, expectedVersion: 0,
    waitingOn, decision: "waiting", actionTaken: "Waits", evidenceRef: null, nextCheckAt: new Date(Date.now() + 3600_000).toISOString(), releaseHandoff: null, reason: "Explicit wait" }));
};
const phase = async (item: { taskId: string }) => (await readLeaderWorkTask(pool, projectId, item.taskId))?.phase;

test("nothing is announced while the work index says the Task waits for a release or for another open Task", async () => {
  at = new Date(Date.now() - 2 * 3600_000).toISOString();
  const artifact = () => ({ artifactRef: `fixture:${randomUUID()}`, artifactRevision: "v1" });
  const told = async (item: { taskId: string }) => (await announced()).some(row => row.task_id === item.taskId);
  // Registered before boundaries had to be declared.
  const legacy = await delivered(null, artifact()); await followUp(legacy, { kind: "publisher", id: "publisher" }); await observe(legacy, "used");
  const first = await delivered("delivered", artifact());
  const waits = await delivered("delivered", artifact()); await followUp(waits, { kind: "task", id: first.taskId }); await observe(waits, "used");
  for (const [item, expected] of [[legacy, "awaiting_release"], [waits, "awaiting_prerequisite"]] as const) {
    assert.equal(await phase(item), expected);
    assert.equal(await service.closeRefusal(projectId, item.taskId, item.deliveryId), null, "the close rule itself does not look at the wait");
    assert.equal(await told(item), false);
  }
  yes(await run(owner, { type: "task.cancel", taskId: first.taskId, expectedVersion: first.version, reason: "Not needed" }));
  assert.equal(await phase(waits), "awaiting_close");
  assert.equal(await told(waits), true);
  assert.equal(await told(legacy), false);
});

test("Tasks the close rule keeps refusing do not keep the others from their turn", async () => {
  const before = new Set((await closeReadyCandidates(pool, projectId, 30)).map(item => item.taskId));
  for (let pull = 101; pull <= 104; pull++) await observe(await delivered("merged", { artifactRef: `https://github.com/owner/repo/pull/${pull}`, artifactRevision: String(pull).padStart(40, "a") }), "used");
  const ready = await delivered("delivered", { artifactRef: "fixture:ready", artifactRevision: "v1" }); await observe(ready, "used");
  const asked: string[] = [];
  const small = new CloseReadyPump({ projects: async () => [projectId], candidates: (id, after, batch) => closeReadyCandidates(pool, id, 30, after, batch), batch: 2,
    onlyClosingLeft: (id, taskId) => onlyClosingLeft(pool, id, taskId), record: (id, item) => recordCloseReady(pool, id, item), canWrite: () => true, pollIntervalMs: 60_000, onError: error => errors.push(error),
    refusal: (id, taskId, deliveryId) => { asked.push(taskId); return service.closeRefusal(id, taskId, deliveryId); } });
  const rounds = Math.floor((before.size + 5) / 2) + 1;
  for (let tick = 1; tick <= rounds; tick++) { const seen = asked.length; await small.tick(); assert.ok(asked.length - seen <= 2, "one tick judges at most its batch"); }
  assert.deepEqual(errors, []);
  assert.equal(new Set(asked).size, asked.length, "nothing is judged twice in one round");
  assert.equal((await pool.query("SELECT 1 FROM leader_result_notice WHERE kind='close_ready' AND task_id=$1", [ready.taskId])).rowCount, 1);
});

test("judging a close does not wait for, or hold, the project's write lock", async () => {
  const item = await delivered("delivered", { artifactRef: "fixture:lock", artifactRevision: "v1" }); await observe(item, "used");
  const writer = await pool.connect();
  try {
    await writer.query("BEGIN");
    await writer.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [projectId]);
    assert.equal(await Promise.race([service.closeRefusal(projectId, item.taskId, item.deliveryId), new Promise(resolve => setTimeout(resolve, 5000, "blocked"))]), null);
  } finally { await writer.query("ROLLBACK"); writer.release(); }
});
