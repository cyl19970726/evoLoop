// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
// Task b5993311: the `merged` completion boundary against a real PostgreSQL project database and real git repositories (no network): a Task whose Delivery names a PR
// closes only once that PR is merged into the repository's main line; a closer's claim counts for nothing; `delivered` and older Tasks close as before.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import { PostgresUnitOfWork, migrate } from "@evoloop/adapter-postgres";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import { gitMergeFacts } from "../../apps/coordinator/src/completion/merge-facts.js";
import { loadIntegrations } from "../../apps/coordinator/src/configuration.js";
import { completionBoundaryFact } from "../../apps/workbench/src/features/workflow/acceptanceConventionPresentation.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/evoloop.*test/.test(new URL(url).pathname)) throw new Error("dedicated evoloop test DB required");
const schema = `el_completion_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const projectId = randomUUID();
const repository = "github.com/owner/repo";
const dir = mkdtempSync(join(tmpdir(), "evoloop-completion-"));
const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
const commit = (name: string) => { writeFileSync(join(dir, name), name); git("add", name); git("commit", "-q", "-m", `add ${name}`); return git("rev-parse", "HEAD"); };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const owner: Principal = { actorId: "owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
const consumer: Principal = { actorId: "consumer", projectIds: [projectId], permissions: ["task", "document", "session"] };
let observationTime: string | undefined;
const registered = [{projectId, root: dir}];
const service = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => observationTime ?? new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash: sha },
  mergeFacts: gitMergeFacts(() => registered), requireCompletionBoundary: true });
const run = (who: Principal, data: Record<string, unknown>): Promise<CommandResult> => service.execute(who, { ...data, projectId, operationId: randomUUID() } as Command);
const yes = (r: CommandResult) => { assert.equal(r.status, "applied", JSON.stringify(r)); return r as Extract<CommandResult, { status: "applied" }>; };
const refused = (r: CommandResult, code: string) => { assert.equal(r.status, "rejected", JSON.stringify(r)); return r.status === "rejected" ? (assert.equal(r.code, code), r.message) : ""; };

test("a `merged` Task closes only after its PR is merged into the repository's main line", async t => {
  await migrate(url, schema);
  t.after(async () => { await pool.end(); const c = new pg.Client({ connectionString: url }); await c.connect(); try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); } rmSync(dir, { recursive: true, force: true }); });
  git("init", "-q", "-b", "main"); git("remote", "add", "origin", "git@github.com:owner/repo.git"); commit("base");
  git("checkout", "-q", "-b", "feature"); const firstHead = commit("feature");
  git("checkout", "-q", "main");
  const roleId = fixtureRoleId("owner"); yes(await run(owner, { type: "project.create", title: "Completion boundary" })); await seedFixtureRole(pool, projectId, roleId);

  // A new delivery Task must declare a boundary.
  const base = { type: "task.create", title: "Ship it", content: "Deliver", acceptance: "Used and merged", owner: roleId, consumer: "consumer" };
  const missing = refused(await run(owner, { ...base, taskId: randomUUID() }), "COMPLETION_BOUNDARY_REQUIRED");
  assert.match(missing, /completionBoundary/);

  const taskId = randomUUID();
  yes(await run(owner, { ...base, taskId, completionBoundary: "merged" }));
  yes(await run(owner, { type: "task.start", taskId, expectedVersion: 1, reason: "Start" }));
  const prUrl = "https://github.com/owner/repo/pull/12";
  const firstLink = prUrl + "/files/" + firstHead + "#diff-abcdR1";
  const first = yes(await run(owner, { type: "delivery.record", taskId, expectedVersion: 2, artifactRef: firstLink, artifactRevision: firstHead,
    contentHash: "b".repeat(64), technicalResult: "passed", technicalEvidence: "First candidate", reason: "Delivered" }));
  yes(await run(consumer, { type: "observation.record", taskId, deliveryId: first.revisionId, observer: "consumer", observerKind: "agent", result: "used", evidence: "Used first head", reason: "Checked", conditionResults: [{ number: 1, result: "passed" }] }));
  const originalInput = (await service.getTask(owner, projectId, taskId)).task.contentRevisionId;
  git("checkout", "-q", "feature"); const headSha = commit("revised"); git("checkout", "-q", "main");
  const delivered = yes(await run(owner, { type: "delivery.record", taskId, expectedVersion: first.version, artifactRef: prUrl, artifactRevision: headSha, contentHash: "c".repeat(64),
    technicalResult: "passed", technicalEvidence: "CI green", reason: "Delivered" }));
  const revised = await service.getTask(owner, projectId, taskId);
  assert.equal(revised.task.contentRevisionId, originalInput);
  assert.deepEqual(revised.deliveries?.map(d => d.artifactRevision), [firstHead, headSha]);
  assert.deepEqual(revised.deliveries?.map(d => d.artifactRef), [firstLink, prUrl]);
  const deliveryId = delivered.revisionId!;
  observationTime = "2026-12-12T10:00:00Z";
  yes(await run(consumer, { type: "observation.record", taskId, deliveryId, observer: "consumer", observerKind: "agent", result: "notUsed", evidence: "First read", reason: "Incomplete check" }));
  observationTime = "2026-12-12T09:00:00Z";
  yes(await run(consumer, { type: "observation.record", taskId, deliveryId, observer: "consumer", observerKind: "agent", result: "used", evidence: "Used it", reason: "Checked", conditionResults: [{ number: 1, result: "passed" }] }));
  observationTime = undefined;
  const history = (await service.getTask(owner, projectId, taskId)).observations!.filter(obs => obs.deliveryId === deliveryId);
  assert.deepEqual(history.map(obs => obs.result), ["notUsed", "used"]);
  assert.ok(history[0]!.createdAt > history[1]!.createdAt);
  const close = (extra: Record<string, unknown> = {}) => run(owner, { type: "task.close", taskId, expectedVersion: delivered.version, deliveryId, acceptanceResult: "met", acceptanceEvidence: "Independent review passed", reason: "Close", ...extra });

  // Both repositories contain the same candidate. Only the unrelated repository has merged PR #12.
  const otherRoot = mkdtempSync(join(tmpdir(), "evoloop-other-mirror-"));
  t.after(() => rmSync(otherRoot, {recursive: true, force: true}));
  execFileSync("git", ["clone", "-q", dir, otherRoot]);
  const other = (...args: string[]) => execFileSync("git", ["-C", otherRoot, "-c", "user.name=t", "-c", "user.email=t@example.test", ...args]);
  other("remote", "set-url", "origin", "https://github.com/other/repo.git");
  other("merge", "--no-ff", "-q", "-m", "Merge pull request #12", headSha);
  other("update-ref", "refs/remotes/origin/main", "HEAD");
  registered.unshift({projectId, root: otherRoot});
  const mirrorFact = gitMergeFacts(() => registered);
  assert.equal((await mirrorFact({projectId, repository: "github.com/other/repo", pullRequest: 12, head: headSha})).state, "merged");
  other("remote", "set-url", "origin", "https://github.com/owner/repo.git");
  assert.equal((await service.getTask(owner, projectId, taskId)).completion?.met, null);
  refused(await close(), "MERGE_FACT_UNREADABLE");
  other("remote", "set-url", "origin", "https://github.com/other/repo.git");
  // Not merged: refused, readable; the readback says not met.
  const message = refused(await close(), "MERGE_NOT_VERIFIED");
  assert.match(message, /PR #12/); assert.match(message, new RegExp(headSha.slice(0, 8))); assert.match(message, /还没有合并进主干/);
  const before = (await service.getTask(owner, projectId, taskId)).completion;
  assert.deepEqual([before?.boundary, before?.met, before?.pullRequest], ["merged", false, 12]);
  // The closer's claim counts for nothing.
  refused(await close({ acceptanceEvidence: "PR #12 已合并进主干", reason: "已合并" }), "MERGE_NOT_VERIFIED");
  // The same PR merged (a merge commit made by the host): the same close is accepted.
  git("merge", "--no-ff", "-q", "-m", "Merge pull request #12 from owner/feature", "feature");
  assert.equal((await service.getTask(owner, projectId, taskId)).completion?.met, true);
  yes(await close());
  const closed = await service.getTask(owner, projectId, taskId);
  assert.equal(closed.task.state, "done");
  assert.equal(closed.completion?.met, true);

  const reopened = yes(await run(owner, {type: "task.reopen", taskId, expectedVersion: (await service.getTask(owner, projectId, taskId)).task.version, reason: "new criteria"}));
  const change = yes(await run(owner, {title: base.title, content: base.content, owner: roleId, type: "task.update", taskId, expectedVersion: reopened.version, acceptance: "Verify revised criteria", reason: "changed criteria"}));
  const restarted = yes(await run(owner, {type: "task.start", taskId, expectedVersion: change.version, reason: "recheck"}));
  refused(await run(consumer, {type: "observation.record", taskId, deliveryId, observer: "consumer", observerKind: "agent", result: "used", evidence: "old candidate", reason: "recheck", conditionResults: [{ number: 1, result: "passed" }]}), "STALE_DELIVERY");
  refused(await close({expectedVersion: restarted.version}), "STALE_DELIVERY");
  const current = await service.getTask(owner, projectId, taskId);
  const completion = current.completion!;
  assert.equal(completion.met, false);
  assert.equal(completion.head, null);
  assert.equal(completion.fact, null);
  assert.equal(completion.previousDelivery?.id, deliveryId);
  assert.equal(completion.previousDelivery?.taskRevisionId, revised.deliveries?.at(-1)?.taskRevisionId);
  assert.equal(completion.previousDelivery?.head, headSha);
  assert.equal(completion.previousDelivery?.fact?.state, "merged");
  const displayed = completionBoundaryFact(current.proposal?.completionBoundary, completion)!;
  assert.equal(displayed.tone, "wait");
  assert.match(displayed.value, /等待新交付/);
  assert.match(displayed.note, /上次交付.*PR #12 已合并/);

  // Task 456f01b0: the consumer sent a candidate back, the rework left no Delivery and the artifact turned out right. The old Delivery takes no more use and the same
  // artifact cannot simply be recorded again; a revision that states the condition is the supported way, and both refusals say so.
  const sentBack = randomUUID();
  yes(await run(owner, { ...base, taskId: sentBack, completionBoundary: "merged" }));
  yes(await run(owner, { type: "task.start", taskId: sentBack, expectedVersion: 1, reason: "Start" }));
  const artifact = { type: "delivery.record", taskId: sentBack, artifactRef: prUrl, artifactRevision: headSha, contentHash: "c".repeat(64), technicalResult: "passed", technicalEvidence: "CI green", reason: "Delivered" };
  const observe = (id: string, result: string) => run(consumer, { type: "observation.record", taskId: sentBack, deliveryId: id, observer: "consumer", observerKind: "agent", result, evidence: "Read it", reason: "Checked", ...(result === "used" ? { conditionResults: [{ number: 1, result: "passed" as const }] } : {}) });
  const original = yes(await run(owner, { ...artifact, expectedVersion: 2 }));
  yes(await observe(original.revisionId!, "failed"));
  const again = yes(await run(owner, { type: "task.reopen", taskId: sentBack, expectedVersion: original.version, reason: "Rework" }));
  const working = yes(await run(owner, { type: "task.start", taskId: sentBack, expectedVersion: again.version, reason: "Rework" }));
  assert.match(refused(await observe(original.revisionId!, "used"), "STALE_DELIVERY"), /当前修订还没有交付.*RESUBMIT_REJECTED_ARTIFACT.*需求把验收条件写清/);
  refused(await run(owner, { ...artifact, expectedVersion: working.version }), "RESUBMIT_REJECTED_ARTIFACT");
  const reopenedAgain = yes(await run(owner, { type: "task.reopen", taskId: sentBack, expectedVersion: working.version, reason: "State the condition" }));
  const stated = yes(await run(owner, { title: base.title, content: base.content, owner: roleId, type: "task.update", taskId: sentBack, expectedVersion: reopenedAgain.version, acceptance: "Used and merged; the review report counts", reason: "State the condition" }));
  const restartedAgain = yes(await run(owner, { type: "task.start", taskId: sentBack, expectedVersion: stated.version, reason: "Go on" }));
  const redelivered = yes(await run(owner, { ...artifact, expectedVersion: restartedAgain.version }));
  yes(await observe(redelivered.revisionId!, "used"));
  yes(await run(owner, { type: "task.close", taskId: sentBack, expectedVersion: redelivered.version, deliveryId: redelivered.revisionId, acceptanceResult: "met", acceptanceEvidence: "Used on the current revision", reason: "Close" }));

  // A squash-merged PR (head not in main, the PR number in the subject) counts as merged only when the squash commit carries exactly the head's change.
  const facts = gitMergeFacts(() => [{ projectId, root: dir }]);
  git("checkout", "-q", "-b", "squash-src", "main"); const squashHead = commit("squash-src"); git("checkout", "-q", "main");
  git("merge", "--squash", "-q", "squash-src"); git("commit", "-q", "-m", "Add squashed work (#33)");
  const squashed = await facts({ projectId, repository, pullRequest: 33, head: squashHead });
  assert.equal(squashed.state, "merged"); assert.match(squashed.detail, /改动一致/);
  // Counter-examples (acceptance-2): the PR number on main never decides on its own; the fact is about THIS head.
  // C1 — the PR was merged with an older head; the Delivery names a reworked head that never landed.
  git("checkout", "-q", "-b", "rework", "feature"); const reworkHead = commit("rework"); git("checkout", "-q", "main");
  const c1 = await facts({ projectId, repository, pullRequest: 12, head: reworkHead });
  assert.equal(c1.state, "not_merged", "a reworked head is not merged because PR #12 has a merge commit");
  // C2 — a head that is in the repository but not on main, under a PR number that does have a merge commit.
  git("checkout", "-q", "-b", "other", "main"); const otherHead = commit("other"); git("checkout", "-q", "main");
  const c2 = await facts({ projectId, repository, pullRequest: 33, head: otherHead });
  assert.equal(c2.state, "not_merged", "an unmerged head is not merged under a squashed PR number");
  assert.match(c2.detail, /不等于这个头合并了/);
  // C3 — a head the repository has never seen, under a PR number that has a squash commit: nothing can be matched to it.
  const c3 = await facts({ projectId, repository, pullRequest: 33, head: "0".repeat(39) + "a" });
  assert.equal(c3.state, "unreadable"); assert.match(c3.detail, /不能替代头提交/);
  assert.equal((await facts({ projectId, repository, pullRequest: 12, head: "e".repeat(40) })).state, "unreadable");
  // A project with no registered repository cannot be read at all.
  assert.equal((await gitMergeFacts(() => [])({ projectId, repository, pullRequest: 12, head: headSha })).state, "unreadable");

  // With `repositories` wrong at the start of the service a Task that names a PR is read as ever, and does not close: whether it is merged is not known, and it says why.
  const integrations = join(dir, "..", `${projectId}.json`); writeFileSync(integrations, JSON.stringify({ repositories: "not this" }));
  t.after(() => rmSync(integrations, { force: true }));
  const started = await loadIntegrations(integrations, { allowedRoots: null });
  const unread = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash: sha },
    mergeFacts: gitMergeFacts(() => started.repositories), requireCompletionBoundary: true });
  const inMain = git("rev-parse", "main"), wrongSection = randomUUID();
  yes(await run(owner, { ...base, taskId: wrongSection, completionBoundary: "merged" }));
  yes(await run(owner, { type: "task.start", taskId: wrongSection, expectedVersion: 1, reason: "Start" }));
  const there = yes(await run(owner, { type: "delivery.record", taskId: wrongSection, expectedVersion: 2, artifactRef: "https://github.com/owner/repo/pull/44", artifactRevision: inMain, contentHash: "e".repeat(64), technicalResult: "passed", technicalEvidence: "ok", reason: "d" }));
  yes(await run(consumer, { type: "observation.record", taskId: wrongSection, deliveryId: there.revisionId, observer: "consumer", observerKind: "agent", result: "used", evidence: "ok", reason: "c", conditionResults: [{ number: 1, result: "passed" }] }));
  const seen = (await unread.getTask(owner, projectId, wrongSection)).completion;
  assert.equal(seen?.met, null, "neither merged nor not merged"); assert.match(seen!.reason, /repositories.*写错了/);
  const closing = { type: "task.close", taskId: wrongSection, expectedVersion: there.version, deliveryId: there.revisionId, acceptanceResult: "met", acceptanceEvidence: "ok", reason: "Close" };
  assert.match(refused(await unread.execute(owner, { ...closing, projectId, operationId: randomUUID() } as Command), "MERGE_FACT_UNREADABLE"), /repositories.*写错了/);
  assert.equal((await service.getTask(owner, projectId, wrongSection)).completion?.met, true); yes(await run(owner, closing));

  // `delivered` closes on the Delivery alone, with no repository read.
  const plain = randomUUID();
  yes(await run(owner, { ...base, taskId: plain, completionBoundary: "delivered" }));
  yes(await run(owner, { type: "task.start", taskId: plain, expectedVersion: 1, reason: "Start" }));
  const plainDelivery = yes(await run(owner, { type: "delivery.record", taskId: plain, expectedVersion: 2, artifactRef: "repo://x", artifactRevision: "r1", contentHash: "d".repeat(64), technicalResult: "passed", technicalEvidence: "ok", reason: "d" }));
  yes(await run(consumer, { type: "observation.record", taskId: plain, deliveryId: plainDelivery.revisionId, observer: "consumer", observerKind: "agent", result: "used", evidence: "ok", reason: "c", conditionResults: [{ number: 1, result: "passed" }] }));
  yes(await run(owner, { type: "task.close", taskId: plain, expectedVersion: plainDelivery.version, deliveryId: plainDelivery.revisionId, acceptanceResult: "met", acceptanceEvidence: "ok", reason: "Close" }));
  assert.equal((await service.getTask(owner, projectId, plain)).completion?.boundary, "delivered");
});
