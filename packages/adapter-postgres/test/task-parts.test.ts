// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// 一件任务交几样, against a real database, with the real commands: what a Task asks for, what a Delivery brings, and the signed entry.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { canonicalJson, RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import type { Command, CommandResult, MergeFact, Principal } from "@evoloop/contracts";
import { taskTimingScopeId } from "@evoloop/contracts/task-timing";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { PgTaskTimingQueries, PgTaskTimingStore } from "../src/task-timing.ts";
import { readLeaderWorkTask } from "../src/work-index.ts";
import { OrdinaryRunSubmissionService } from "../../../apps/coordinator/src/ordinary-run-submission/service.ts";
import { createOrdinaryRunSealer } from "../../../apps/coordinator/src/ordinary-run-submission/seal.ts";
import { prepareRequest } from "../../../apps/cli/src/requests.ts";
import { AcceptanceRelayService } from "../../../apps/coordinator/src/acceptance-relay/service.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `task_parts_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const projectId = randomUUID(), roleId = randomUUID(), sessionId = randomUUID();
const deps = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash },
  sessionLineBusinessActor: async () => "worker", requireCompletionBoundary: true, taskTimingAuthority: async () => true,
  canReceiveHandoff: async () => true, requireInterfaceMethod: true,
  taskMethods: { describe: async (name: string) => name === "method-change-software" ? { name, title: "改软件", maturity: "trial" as const, parts: ["pull_request" as const] }
    : name === "method-prototype-ui" ? { name, title: "照原型改界面", maturity: "trial" as const } : null, resultReviewer: () => null },
  mergeFacts: async (): Promise<MergeFact> => ({ state: "merged", mainCommit: "f".repeat(40), via: "ancestor", detail: "merged" }) };
const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
const all: Principal["permissions"] = ["task", "document", "session"];
const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: [...all, "management"], decisions: true };
const worker: Principal = { actorId: "worker", projectIds: [projectId], permissions: all, decisions: true };
const checker: Principal = { actorId: "checker", projectIds: [projectId], permissions: all };
const user: Principal = { actorId: "person", projectIds: [projectId], permissions: all, identityKind: "human" };

before(async () => {
  await migrate(url!, schema);
  await apply({ type: "project.create", title: "Pieces" });
  const revisionId = randomUUID(), client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, roleId, revisionId]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [projectId, roleId, revisionId]);
    await client.query("COMMIT");
  } finally { client.release(); }
  await apply({ type: "runtime.session.reserve", sessionId, roleId, cwd: "/tmp/task-parts", authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, worker);
  await runtime.beginSessionCreate(projectId, sessionId);
  const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)))!;
  await runtime.bindSession(projectId, sessionId, { owner: "evoloop-codex-app-server", projectId, sessionId, roleId, cwd: "/tmp/task-parts",
    authorizationScope: "project", nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
});
after(async () => {
  await pool.end();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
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
  const result = await run(data, principal) as { status: string; code: string; message: string };
  assert.equal(result.status, "rejected", JSON.stringify(result));
  assert.equal(result.code, code, result.message);
  return result.message;
}
const read = (taskId: string) => workflow.getTask(lead, projectId, taskId);
const version = async (taskId: string) => (await read(taskId)).task.version;
const lastDelivery = async (taskId: string) => (await read(taskId)).deliveries!.at(-1)!;

const base = { type: "task.create", owner: roleId, consumer: "checker", title: "写装法", content: "把装法写清楚。", completionBoundary: "used", taskSize: "small",
  acceptanceItems: [{ how: "照着装一遍", expect: "装得上" }] };
async function create(fields: Record<string, unknown> = {}, start = true) {
  const taskId = randomUUID();
  await apply({ ...base, taskId, ...fields });
  if (start) await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  return taskId;
}
const change = async (taskId: string, fields: Record<string, unknown>) => ({ type: "task.update", taskId, expectedVersion: await version(taskId),
  title: base.title, content: (await read(taskId)).task.content, owner: roleId, reason: "Change", ...fields });
async function write(title: string, body = `# ${title}\n\n${randomUUID()}`, kind = "discussion") {
  const documentId = randomUUID(), saved = await apply({ type: "document.create", documentId, title, body, kind }, worker);
  return { artifactRef: `document:${documentId}@${saved.revisionId}`, artifactRevision: saved.revisionId!, contentHash: hash(body) };
}
const route = (ref: string) => ref.replace(/^document:(.*)@(.*)$/, `#/p/${projectId}/documents/$1?revision=$2`);
const pr = (n = 7, head = "a") => ({ artifactRef: `https://github.com/owner/repo/pull/${n}`, artifactRevision: head.repeat(40), contentHash: head.repeat(64) });
const record = async (taskId: string, main: Record<string, unknown>, parts?: unknown[], extra: Record<string, unknown> = {}) => ({ type: "delivery.record", taskId,
  expectedVersion: await version(taskId), technicalResult: "passed", technicalEvidence: "Checked", reason: "Delivered", ...main, ...(parts && { parts }), ...extra });
const observe = (taskId: string, deliveryId: string, result: "used" | "failed") => ({ type: "observation.record", taskId, deliveryId, observer: "checker", observerKind: "agent",
  result, evidence: "Tried it", reason: "第二节写错了。", ...(result === "used" ? { conditionResults: [{ number: 1, result: "passed", seen: "照着装上了，开得起来" }] } : {}) });
/** Accepted, handed over, really used, closed: the way every `used` Task ends. */
async function finish(taskId: string) {
  const { id: deliveryId } = await lastDelivery(taskId);
  await apply(observe(taskId, deliveryId, "used"), checker);
  const between = [await read(taskId), await readLeaderWorkTask(pool, projectId, taskId)];
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
  await apply({ type: "task.liveUse.plan", taskId, by: "person", dueAt: new Date(Date.now() + 86_400_000).toISOString(), where: "手册", reason: "Agreed" });
  const waiting = [await read(taskId), await readLeaderWorkTask(pool, projectId, taskId)];
  await apply({ type: "task.liveUse.record", taskId, deliveryId, usedAt: new Date().toISOString(), where: "手册", seen: "照着装上了", result: "good" }, user);
  await apply({ type: "task.close", taskId, deliveryId, expectedVersion: await version(taskId), acceptanceResult: "met", acceptanceEvidence: "Used", reason: "Close" });
  assert.equal((await read(taskId)).task.state, "done");
  return [...between, ...waiting, await read(taskId)];
}

test("one PR and nothing said about pieces: registered, handed in, used and closed as before", async () => {
  const taskId = await create();
  await apply(await record(taskId, pr()), worker);
  const detail = await read(taskId);
  assert.equal("parts" in detail.proposal!, false);
  assert.equal("parts" in detail.deliveries![0]!, false);
  const [, accepted] = await finish(taskId);
  assert.match(JSON.stringify(accepted), /有 PR 的先合并进主干/, "what it says next is what it said");
});

test("a Task that hands in one document and no PR goes all the way, and nothing on the way speaks of a PR or of something missing", async () => {
  const taskId = await create({ parts: [{ kind: "document" }] });
  assert.deepEqual((await read(taskId)).proposal?.parts, [{ kind: "document", name: "文档" }], "the kind's own title is the name when none is written");
  await apply(await record(taskId, await write("装法")), worker);
  for (const seen of await finish(taskId)) assert.doesNotMatch(JSON.stringify(seen), /\bPR\b|pull request|合并|还缺/i);
  const refusedPr = await create({ parts: [{ kind: "document" }, { kind: "pull_request", without: "不动代码" }] });
  await apply(await record(refusedPr, await write("装法")), worker);
  await apply(observe(refusedPr, (await lastDelivery(refusedPr)).id, "used"), checker);
  assert.match((await readLeaderWorkTask(pool, projectId, refusedPr))!.nextAction!, /系统记下交了以后等人用/);
});

test("a PR and a document: without the document it is refused by name; with it both are read back", async () => {
  const taskId = await create({ parts: [{ kind: "pull_request" }, { kind: "document", name: "装法说明" }, { kind: "link", without: "没有对外的页面" }] });
  const guide = await write("装法说明");
  const missing = await refused("DELIVERY_PARTS_MISSING", await record(taskId, pr()), worker);
  assert.match(missing, /还缺 1 样：文档「装法说明」/);
  assert.match(missing, /"name":"装法说明"/, "what to write is in the refusal");
  assert.doesNotMatch(missing, /链接/, "a piece that is not wanted is not missing");
  // The document alone lacks the PR, and a short commit is not a PR's fixed version.
  assert.match(await refused("DELIVERY_PARTS_MISSING", await record(taskId, guide), worker), /还缺 1 样：PR.*40 位完整提交/);
  assert.match(await refused("DELIVERY_PARTS_MISSING", await record(taskId, { ...pr(), artifactRevision: "abc1234" }, [{ kind: "document", name: "装法说明", ...guide }]), worker), /还缺 1 样：PR/);
  // A name that is not the one asked for says so; a kind that is not the one asked for as well.
  assert.match(await refused("DELIVERY_PARTS_MISSING", await record(taskId, pr(), [{ kind: "document", name: "安装说明", ...guide }]), worker), /「安装说明」不在任务要的名字里/);
  assert.match(await refused("DELIVERY_PARTS_INVALID", await record(taskId, pr(), [{ kind: "link", name: "装法说明", artifactRef: "https://example.test/a", artifactRevision: "2026-12-26" }]), worker),
    /「装法说明」是文档，交的写成了链接/);
  assert.equal((await read(taskId)).deliveries!.length, 0);
  // A result that says it failed brings what it has.
  await apply(await record(taskId, pr(), undefined, { technicalResult: "failed" }), worker);
  await apply(await record(taskId, pr(7, "b"), [{ kind: "document", name: "装法说明", ...guide }, { kind: "link", name: "样例", artifactRef: "https://example.test/a", artifactRevision: "2026-12-26" }]), worker);
  const delivery = await lastDelivery(taskId);
  assert.equal(delivery.artifactRef, pr().artifactRef);
  assert.deepEqual(delivery.parts, [{ kind: "document", name: "装法说明", ...guide, artifactRef: route(guide.artifactRef) },
    { kind: "link", name: "样例", artifactRef: "https://example.test/a", artifactRevision: "2026-12-26" }]);

  // Whoever tries it reads every piece, and who looks at each.
  const relay = new AcceptanceRelayService({ pool, workflow, messages: {} as never, principals: async () => [], canWrite: () => false, leaderSession: async () => null, qualify: async () => null, capabilities: async () => [] });
  const mine = await relay.directForTask(checker, projectId, taskId) as { parts?: Array<Record<string, unknown>> };
  assert.deepEqual(mine.parts?.map(part => [part.kind, part.name, part.artifactRef, part.checkedBy]), [
    ["pull_request", "PR", pr().artifactRef, "没参与的人照每一条点一遍"], ["document", "装法说明", route(guide.artifactRef), "没参与的人照着做一遍"],
    ["link", "样例", "https://example.test/a", "点得开，内容对"]]);
  await finish(taskId);

  const plain = await create();
  await apply(await record(plain, pr(8)), worker);
  assert.equal("parts" in (await relay.directForTask(checker, projectId, plain))!, false, "a single thing is read as before");
});

test("two documents and only the main piece: the refusal names the one that is missing", async () => {
  const taskId = await create({ parts: [{ kind: "document", name: "装法" }, { kind: "document", name: "退回" }] });
  const install = await write("装法"), back = await write("退回");
  const message = await refused("DELIVERY_PARTS_MISSING", await record(taskId, install), worker);
  assert.match(message, /还缺 1 样：文档「退回」/);
  // What it says to do next does not lead to one document standing for both.
  assert.match(message, /主件算作文档「装法」；不是的话，主件换成「装法」，这一份挪进 parts/);
  for (const parts of [[{ kind: "document", name: "退回", ...back }], [{ kind: "document", name: "退回", ...back, artifactRef: route(back.artifactRef) }]])
    assert.match(await refused("DELIVERY_PARTS_INVALID", await record(taskId, back, parts), worker), /「退回」和主件是同一份.*算不了两样/, "the same address in another form is the same document");
  assert.match(await refused("DELIVERY_PARTS_INVALID", await record(taskId, install, [{ kind: "document", name: "退回", ...back }, { kind: "document", name: "附录", ...back }]), worker), /「附录」和「退回」是同一份/);
  // The other way round: the main piece is 退回, said by naming 装法.
  await apply(await record(taskId, back, [{ kind: "document", name: "装法", ...install }]), worker);
  await finish(taskId);
});

test("a document does not pass for the drawing as well, and what is missing says so", async () => {
  const taskId = await create({ parts: [{ kind: "prototype" }, { kind: "document", name: "装法" }] });
  const guide = await write("装法"), drawing = await write("画稿");
  assert.match(await refused("DELIVERY_PARTS_MISSING", await record(taskId, guide), worker), /主件算作画稿；不是的话，主件换成画稿，这一份挪进 parts/);
  await refused("DELIVERY_PARTS_INVALID", await record(taskId, guide, [{ kind: "document", name: "装法", ...guide }]), worker);
  await apply(await record(taskId, drawing, [{ kind: "document", name: "装法", ...guide }]), worker);
});

test("sent back for its document: the same PR with a new document may come again, the very same pieces may not", async () => {
  const taskId = await create({ parts: [{ kind: "pull_request" }, { kind: "document", name: "装法" }, { kind: "document", name: "退回" }] });
  const back = { kind: "document", name: "退回", ...await write("退回") }, wrong = { kind: "document", name: "装法", ...await write("装法") };
  await apply(await record(taskId, pr(), [wrong, back]), worker);
  await apply(observe(taskId, (await lastDelivery(taskId)).id, "failed"), checker);
  await refused("RESUBMIT_REJECTED_ARTIFACT", await record(taskId, pr(), [wrong, back]), worker);
  await refused("RESUBMIT_REJECTED_ARTIFACT", await record(taskId, pr(), [back, wrong]), worker);
  // The same commit under another address of the pull request is the same commit.
  await refused("RESUBMIT_REJECTED_ARTIFACT", await record(taskId, { ...pr(), artifactRef: `${pr().artifactRef}/files` }, [wrong, back]), worker);
  const right = { kind: "document", name: "装法", ...await write("装法") };
  await apply(await record(taskId, pr(), [right, back]), worker);

  // The same after a bad record of real use, which is another way of being sent back.
  await apply(observe(taskId, (await lastDelivery(taskId)).id, "used"), checker);
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
  await apply({ type: "task.liveUse.plan", taskId, by: "person", dueAt: new Date(Date.now() + 86_400_000).toISOString(), where: "手册", reason: "Agreed" });
  await apply({ type: "task.liveUse.record", taskId, deliveryId: (await lastDelivery(taskId)).id, usedAt: new Date().toISOString(), where: "手册", seen: "第三步装不上", result: "bad" }, user);
  await refused("RESUBMIT_REJECTED_ARTIFACT", await record(taskId, pr(), [back, right]), worker);
  await apply(await record(taskId, pr(), [{ kind: "document", name: "装法", ...await write("装法") }, back]), worker);
});

test("sent back: which of the two documents is called the main one changes nothing", async () => {
  const taskId = await create({ parts: [{ kind: "document", name: "装法" }, { kind: "document", name: "退回" }] });
  const install = await write("装法"), back = await write("退回");
  await apply(await record(taskId, install, [{ kind: "document", name: "退回", ...back }]), worker);
  await apply(observe(taskId, (await lastDelivery(taskId)).id, "failed"), checker);
  await refused("RESUBMIT_REJECTED_ARTIFACT", await record(taskId, back, [{ kind: "document", name: "装法", ...install }]), worker);
  await apply(await record(taskId, back, [{ kind: "document", name: "装法", ...await write("装法") }]), worker);
});

test("sent back: a link given a fingerprint, or made the main piece, is still the link that was sent back", async () => {
  const taskId = await create({ parts: [{ kind: "document", name: "装法" }, { kind: "link", name: "帖子" }] });
  const install = await write("装法"), post = { artifactRef: "https://example.test/post", artifactRevision: "2026-12-26" }, contentHash = "c".repeat(64);
  await apply(await record(taskId, install, [{ kind: "link", name: "帖子", ...post }]), worker);
  await apply(observe(taskId, (await lastDelivery(taskId)).id, "failed"), checker);
  await refused("RESUBMIT_REJECTED_ARTIFACT", await record(taskId, install, [{ kind: "link", name: "帖子", ...post, contentHash }]), worker);
  await refused("RESUBMIT_REJECTED_ARTIFACT", await record(taskId, { ...post, contentHash }, [{ kind: "document", name: "装法", ...install }]), worker);
  await apply(await record(taskId, install, [{ kind: "link", name: "帖子", ...post, artifactRevision: "2026-12-27" }]), worker);
});

test("a pull request nobody asked for is still one that has to be merged, and what comes next says so", async () => {
  const taskId = await create({ parts: [{ kind: "document" }] });
  await apply(await record(taskId, pr(), [{ kind: "document", name: "文档", ...await write("装法") }]), worker);
  await apply(observe(taskId, (await lastDelivery(taskId)).id, "used"), checker);
  assert.match(JSON.stringify(await readLeaderWorkTask(pool, projectId, taskId)), /有 PR 的先合并进主干/);
});

test("a PR is only ever the main piece, and an extra piece has to be what it is called", async () => {
  const taskId = await create({ parts: [{ kind: "link", name: "帖子" }] });
  const post = { artifactRef: "https://example.test/post", artifactRevision: "2026-12-26", contentHash: "c".repeat(64) };
  const { contentHash: _, ...address } = post, guide = await write("装法");
  assert.match(await refused("DELIVERY_PARTS_MISSING", await record(taskId, pr()), worker), /还缺 1 样：链接「帖子」/, "a PR does not pass as a link");
  for (const part of [{ kind: "link", name: "改动", ...pr() }, { kind: "document", name: "改动", ...pr() }, { kind: "pull_request", name: "PR", ...pr() },
    ...["https://github.com/owner/repo/pull/7/files", "https://github.com/owner/repo/pull/7/checks", "https://github.com/owner/repo/pull/7/checks?check_run_id=1", "https://github.com/owner/repo/pull/7.diff",
      "https://api.github.com/repos/owner/repo/pulls/7"].map(artifactRef => ({ kind: "link", name: "改动", artifactRef, artifactRevision: "2026-12-26" }))])
    assert.match(await refused("DELIVERY_PARTS_INVALID", await record(taskId, post, [part]), worker), /PR 只能当主件/, part.artifactRef);
  // Nor as the main piece: what is no address of a pull request itself is never asked whether it was merged.
  for (const parts of [undefined, [{ kind: "link", name: "帖子", ...address }]])
    assert.match(await refused("DELIVERY_PARTS_INVALID", await record(taskId, { ...post, artifactRef: `${pr().artifactRef}/checks` }, parts), worker), /查不到它合没合/);
  assert.match(await refused("DELIVERY_PARTS_INVALID", await record(taskId, post, [{ kind: "document", name: "装法", ...address }]), worker), /要系统里的一份文档/);
  assert.match(await refused("DELIVERY_PARTS_INVALID", await record(taskId, post, [{ kind: "document", name: "装法", artifactRef: guide.artifactRef, artifactRevision: guide.artifactRevision }]), worker), /要写 contentHash/);
  await refused("DELIVERY_PARTS_INVALID", await record(taskId, post, [{ kind: "document", name: "装法", ...guide }, { kind: "link", name: "装法", ...address }]), worker);
  assert.match(await refused("ARTIFACT_HASH_MISMATCH", await record(taskId, post, [{ kind: "document", name: "装法", ...guide, contentHash: "d".repeat(64) }]), worker), /文档「装法」/);
  const nowhere = randomUUID();
  await refused("ARTIFACT_DOCUMENT_NOT_FOUND", await record(taskId, post, [{ kind: "document", name: "装法", artifactRef: `document:${nowhere}@${nowhere}`, artifactRevision: nowhere, contentHash: "d".repeat(64) }]), worker);
  await apply(await record(taskId, post, [{ kind: "document", name: "装法", ...guide }]), worker);
  await finish(taskId);
});

test("what a Task with pieces cannot be is said when it is registered or changed", async () => {
  const create = (fields: Record<string, unknown>) => ({ ...base, taskId: randomUUID(), ...fields });
  assert.match(await refused("TASK_PARTS_INVALID", create({ completionBoundary: "merged", parts: [{ kind: "document" }] })), /没有 PR，这样永远交不成/);
  assert.match(await refused("TASK_PARTS_INVALID", create({ completionBoundary: "merged", parts: [{ kind: "pull_request", without: "先不交" }] })), /没有 PR/);
  assert.match(await refused("TASK_PARTS_INVALID", create({ parts: [{ kind: "document" }, { kind: "document" }] })), /都叫「文档」/);
  assert.match(await refused("TASK_PARTS_INVALID", create({ parts: [{ kind: "pull_request" }, { kind: "pull_request", name: "第二个" }] })), /只能有一个 PR/);
  // Only the service may say where a piece came from, and an unknown kind is not a piece.
  await assert.rejects(workflow.execute(lead, { ...create({ parts: [{ kind: "document", fromMethod: true }] }), projectId, operationId: randomUUID() } as never), /fromMethod/);
  await assert.rejects(workflow.execute(lead, { ...create({ parts: [{ kind: "video" }] }), projectId, operationId: randomUUID() } as never), /kind/);

  const taskId = randomUUID();
  await apply({ ...base, taskId, parts: [{ kind: "document" }] });
  assert.match(await refused("TASK_PARTS_INVALID", await change(taskId, { completionBoundary: "merged" })), /没有 PR/);
  await apply(await change(taskId, { completionBoundary: "merged", parts: [{ kind: "pull_request" }] }));
  await apply(await change(taskId, { parts: [] }));
  assert.equal((await read(taskId)).proposal?.parts, undefined, "an empty list is no list");
});

test("changing the pieces: a title keeps them; one more may be asked for after the start, one less may not", async () => {
  const taskId = await create({ parts: [{ kind: "pull_request" }, { kind: "document", name: "装法" }] });
  const guide = { kind: "document", name: "装法", ...await write("装法") };
  await apply(await change(taskId, { title: "写清装法" }));
  assert.deepEqual((await read(taskId)).proposal?.parts, [{ kind: "pull_request", name: "PR" }, { kind: "document", name: "装法" }]);
  assert.match(await refused("REOPEN_REQUIRED", await change(taskId, { parts: [{ kind: "pull_request" }] })), /先退回待办/);
  await refused("REOPEN_REQUIRED", await change(taskId, { parts: [{ kind: "pull_request" }, { kind: "document", name: "装法", without: "不写了" }] }));
  await apply(await record(taskId, pr(), [guide]), worker);
  const first = await lastDelivery(taskId);
  // Asked for after it was handed in: that Delivery is no longer the current one, and the next has to bring the new piece too.
  await apply(await change(taskId, { parts: [{ kind: "pull_request" }, { kind: "document", name: "装法" }, { kind: "document", name: "退回" }] }));
  assert.notEqual((await read(taskId)).task.currentRevisionId, first.taskRevisionId);
  assert.match(await refused("DELIVERY_PARTS_MISSING", await record(taskId, pr(), [guide]), worker), /还缺 1 样：文档「退回」/);
  await apply(await record(taskId, pr(), [guide, { kind: "document", name: "退回", ...await write("退回") }]), worker);
  await apply(observe(taskId, (await lastDelivery(taskId)).id, "used"), checker);
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
  await refused("REOPEN_REQUIRED", await change(taskId, { parts: [{ kind: "pull_request" }] }));
});

test("a Task with pieces is not given to a person, and a person's Task takes none; to a seat it goes as before", async () => {
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'lead','seed',now())", [projectId,
    { members: [{ name: "seat", roleId, actorId: "worker", sessionId }, { name: "somebody", roleId, actorId: "person" }], routes: [] }]);
  const give = async (taskId: string, to: string) => ({ type: "team.dispatch", taskId, expectedTaskVersion: await version(taskId), expectedTeamVersion: 1, to, reason: "Give" });
  const parts = [{ kind: "document", name: "装法" }, { kind: "document", name: "退回" }];
  const several = await create({ parts }, false), single = await create({}, false);
  assert.match(await refused("TASK_PARTS_UNSUPPORTED", await give(several, "somebody")), /不能交给个人[^]*先把 parts 写成 \[\]/);
  // What a method page brought goes with the method, as the hint says.
  const paged = await create({ method: "method-change-software" }, false);
  assert.match(await refused("TASK_PARTS_UNSUPPORTED", await give(paged, "somebody")), /同时把 method 换成不带零件的方法（或 null）、把 parts 写成 \[\]/);
  await refused("TASK_PARTS_INVALID", await change(paged, { parts: [] })); await apply(await change(paged, { method: null, parts: [] })); await apply(await give(paged, "somebody"));
  await apply(await give(several, "seat"));
  await apply(await give(single, "somebody"));
  assert.match(await refused("TASK_PARTS_UNSUPPORTED", await change(single, { parts })), /交给了个人/);
  await apply(await change(single, { title: "换个标题" }));
  await apply({ type: "task.handoff.release", taskId: single, expectedVersion: 1, reason: "Take it back" });
  await apply(await change(single, { parts }));
});

test("a drawing already fixed on the Task is not handed in again; without one it is a document like any other", async () => {
  const shots = randomUUID(), revision = await apply({ type: "document.create", documentId: shots, title: "画稿", body: "# 画稿", kind: "discussion" });
  const asset = (name: string) => ({ path: name, mediaType: "image/png", bytes: 1, contentHash: "e".repeat(64), payloadRef: `sha256/${"e".repeat(64)}` });
  // The pictures themselves are uploaded over HTTP; what the Task reads is the list kept with the revision.
  await pool.query("ALTER TABLE document_revision DISABLE TRIGGER USER");
  await pool.query("UPDATE document_revision SET assets_manifest=$2::jsonb WHERE revision_id=$1", [revision.revisionId, JSON.stringify([asset("current/before.png"), asset("target/after.png")])]);
  await pool.query("ALTER TABLE document_revision ENABLE TRIGGER USER");
  await apply({ type: "document.publish", documentId: shots, expectedVersion: 1, revisionId: revision.revisionId, reason: "Publish" });
  const parts = [{ kind: "pull_request" }, { kind: "prototype" }];
  assert.match(await refused("TASK_PARTS_INVALID", { ...base, taskId: randomUUID(), affectsInterface: true, documentIds: [shots], parts: [{ kind: "pull_request" }, { kind: "prototype", without: "不画了" }] }), /画稿拿不掉/);
  const page = await create({ affectsInterface: true, documentIds: [shots], parts });
  await apply(await record(page, pr()), worker);
  // The page 改软件 brings both by itself, and the Delivery is one PR as ever.
  const bug = await create({ affectsInterface: true, documentIds: [shots], method: "method-change-software" });
  const brought = [{ kind: "pull_request", name: "PR", fromMethod: true }, { kind: "prototype", name: "画稿", fromMethod: true }];
  assert.deepEqual((await read(bug)).proposal?.parts, brought);
  await apply(await record(bug, pr()), worker);
  const skill = (name: string, title: string) => ({ state: "skill" as const, method: { name, title, maturity: "trial" as const, path: `.agents/skills/${name}/SKILL.md`, commit: "a".repeat(40), contentHash: "b".repeat(64) } });
  const relay = new AcceptanceRelayService({ pool, workflow, messages: {} as never, principals: async () => [checker], canWrite: () => true, leaderSession: async () => null, qualify: async () => null, capabilities: async () => [],
    taskMethodForHandoff: async name => name === "method-change-software" ? skill(name, "改软件") : name === "method-prototype-ui" ? skill(name, "照原型改界面") : null });
  const mine = await relay.directForTask(checker, projectId, bug) as { method?: string; methodGuidance?: string } | null;
  assert.equal(mine?.method, "method-change-software");
  assert.match(mine!.methodGuidance!, /方法「改软件」[^]*画稿这一样照「照原型改界面」那一页的“怎么验”/, "whoever tries it reads both pages");
  assert.match(mine!.methodGuidance!, /固定版本：method-change-software，提交 a{40}[^]*固定版本：method-prototype-ui，提交 a{40}，哈希 b{64}/);
  // No method was written, and there is a drawing: who made it was given that page, and so is who tries it.
  const bare = await relay.directForTask(checker, projectId, page) as { method?: string; methodGuidance?: string } | null;
  assert.equal(bare?.method, "method-prototype-ui"); assert.match(bare!.methodGuidance!, /^这件任务还改使用者看得到的页面，画稿这一样照「照原型改界面」那一页的“怎么验”/);
  assert.doesNotMatch(String((await relay.directForTask(checker, projectId, await handedIn()) as { methodGuidance?: string } | null)?.methodGuidance), /照原型改界面/);
  const plain = await create({ parts });
  assert.match(await refused("DELIVERY_PARTS_MISSING", await record(plain, pr()), worker), /还缺 1 样：画稿/);
  await apply(await record(plain, pr(), [{ kind: "prototype", name: "画稿", ...await write("画稿") }]), worker);
});

const handedIn = async () => { const taskId = await create({ method: "method-change-software" }); await apply(await record(taskId, pr()), worker); return taskId; };

test("a daily copy asks for the same pieces", async () => {
  const taskId = await create({ method: "method-change-software", parts: [{ kind: "document", name: "日报" }, { kind: "link", without: "不对外" }, { kind: "pull_request", without: "只写日报" }] }, false);
  const first = "2027-01-07T00:00:00.000Z", second = "2027-01-08T00:00:00.000Z", client = await pool.connect();
  try { await client.query("BEGIN"); await new PgTaskTimingQueries(client, projectId).create(taskId, { executeAtUtc: first, timezone: "Asia/Taipei", repeat: "daily" }, "lead", new Date().toISOString()); await client.query("COMMIT"); }
  finally { client.release(); }
  const tick = (at: string) => new PgTaskTimingStore(pool).tick(projectId, at, "lead", roleId, taskTimingScopeId(taskId));
  await tick(first);
  const copy = (await tick(second))[0]!;
  const wanted = [{ kind: "document", name: "日报" }, { kind: "link", name: "链接", without: "不对外" }, { kind: "pull_request", name: "PR", without: "只写日报", fromMethod: true }];
  assert.deepEqual((await read(copy.taskId)).proposal?.parts, wanted);
  // An edit of the whole series writes the agreement of the present copy again.
  await apply({ ...await change(copy.taskId, { title: "写日报" }) });
  assert.deepEqual((await read(copy.taskId)).proposal?.parts, wanted);
  // So does a change of its times that gives it new words.
  const again = await pool.connect(), expectedTaskVersion = await version(copy.taskId);
  try { await again.query("BEGIN"); await new PgTaskTimingQueries(again, projectId).set({ type: "task.timing.set", projectId, operationId: randomUUID(), taskId: copy.taskId, expectedTaskVersion, expectedTimingVersion: 1,
    scope: "this_and_future", executeAtUtc: second, timezone: "Asia/Taipei", repeat: "daily", title: "写当天的日报", reason: "Say which day" }, "lead", new Date().toISOString()); await again.query("COMMIT"); }
  finally { again.release(); }
  const renamed = await read(copy.taskId);
  assert.deepEqual([renamed.task.title, renamed.proposal?.parts], ["写当天的日报", wanted]);
});

test("a daily Task that is given pieces later: the copies to come have them only when they are meant too", async () => {
  const taskId = await create({}, false), client = await pool.connect();
  const days = ["2027-02-01", "2027-02-02", "2027-02-03", "2027-02-04"].map(day => `${day}T00:00:00.000Z`);
  try { await client.query("BEGIN"); await new PgTaskTimingQueries(client, projectId).create(taskId, { executeAtUtc: days[0]!, timezone: "Asia/Taipei", repeat: "daily" }, "lead", new Date().toISOString()); await client.query("COMMIT"); }
  finally { client.release(); }
  const tick = (at: string) => new PgTaskTimingStore(pool).tick(projectId, at, "lead", roleId, taskTimingScopeId(taskId));
  await tick(days[0]!);
  const second = (await tick(days[1]!))[0]!.taskId, parts = [{ kind: "document", name: "日报" }];
  await apply(await change(second, { parts }));
  const third = (await tick(days[2]!))[0]!.taskId;
  assert.deepEqual([(await read(second)).proposal?.parts, (await read(third)).proposal?.parts], [parts, undefined], "changed on that one alone");
  const expectedTimingVersion = (await uow.transaction(projectId, tx => tx.taskTiming!.get(third)))!.version;
  await apply(await change(third, { parts, repeatScope: "this_and_future", expectedTimingVersion }));
  const fourth = (await tick(days[3]!))[0]!.taskId;
  assert.deepEqual([(await read(third)).proposal?.parts, (await read(fourth)).proposal?.parts], [parts, parts]);
});

/** A Task whose Run is really going on, with its fixed recipient, as an ordinary Session has it. */
async function running(fields: Record<string, unknown>) {
  const taskId = await create(fields), runId = randomUUID();
  await apply({ type: "task.assignment.set", taskId, expectedVersion: 0, expectedTaskVersion: await version(taskId), target: { kind: "owned", sessionId }, recipientActorId: "worker", reason: "Assign" });
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: await version(taskId), input: "Do it." });
  await runtime.beginDispatch(projectId, runId);
  const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}`, status: "inProgress" }, { kind: "startReply", operationId: stored.operationId });
  const complete = () => runtime.recordTurn(projectId, runId, `turn-${runId}`, "completed", "Fixed result", { completedAtUtc: new Date().toISOString() });
  return { taskId, runId, complete, submission: (main: Record<string, unknown>, parts?: unknown[]) => ({ projectId, operationId: randomUUID(), submissionId: randomUUID(), deliveryOperationId: randomUUID(),
    runId, taskId, sessionId, taskRevisionId: stored.taskRevisionId, runInputHash: stored.inputHash,
    deliveryIntent: { ...main, technicalResult: "passed", technicalEvidence: "Checked", reason: "Delivered", ...(parts && { parts }) } }) as never };
}
const ordinary = new OrdinaryRunSubmissionService(pool, uow);
const seal = (readDelivery = (p: string, d: string) => ordinary.readDelivery(p, d)) => createOrdinaryRunSealer({ readSubmission: (p, r) => ordinary.readSubmission(p, r), updateSubmission: (next, expected) => ordinary.updateSubmission(next, expected),
  readRun: (p, r) => ordinary.readRun(p, r), readDeliveryOperation: submission => ordinary.readDeliveryOperation(submission), readDelivery,
  resolveSubmittedActor: async () => worker, workflow, sealer: { ...lead, actorId: "system:ordinary-run-sealer" }, now: () => new Date().toISOString(), canWrite: () => true });
const code = (expected: string, words = /./) => (error: Error & { code?: string }) => { assert.equal(error.code, expected, error.message); assert.match(error.message, words); return true; };

test("signed while its Run goes on: looked at before it is signed, kept in one form, and recorded as signed", async () => {
  const f = await running({ parts: [{ kind: "pull_request" }, { kind: "document", name: "装法" }] });
  const guide = await write("装法"), part = { kind: "document", name: "装法", ...guide };
  await assert.rejects(ordinary.submit(worker, f.submission(pr())), code("DELIVERY_PARTS_MISSING", /文档「装法」/));
  await assert.rejects(ordinary.submit(worker, f.submission(pr(), [{ ...part, contentHash: "d".repeat(64) }])), code("ARTIFACT_HASH_MISMATCH"));
  await assert.rejects(ordinary.submit(worker, f.submission(pr(), [part, { kind: "link", name: "改动", artifactRef: pr(9).artifactRef, artifactRevision: "2026-12-26" }])), code("DELIVERY_PARTS_INVALID"));
  const bare = await write("交付报告", "没有那一行", "report");
  await assert.rejects(ordinary.submit(worker, f.submission(pr(), [part, { kind: "document", name: "报告", ...bare }])), code("REPORT_NEXT_TIME_LINE_REQUIRED"));
  // As the command line sends it; its receipt is confirmed by the hash of the very body it saved.
  const { body } = prepareRequest("ordinary.submit", projectId, f.submission(pr(), [part]));
  const signed = await ordinary.submit(worker, body as never);
  assert.equal(signed.commandHash, hash(canonicalJson({ actorId: "worker", command: body })));
  assert.deepEqual(signed.deliveryIntent.parts, [{ ...part, artifactRef: route(guide.artifactRef) }]);

  // Nothing about the pieces changes while the signed result is on its way, or it would have nowhere to go.
  await refused("TASK_BUSY", await change(f.taskId, { parts: [] }));
  await f.complete();
  assert.match(await refused("TASK_BUSY", await change(f.taskId, { parts: [{ kind: "pull_request" }, { kind: "document", name: "装法" }, { kind: "document", name: "退回" }] })), /签了字，还没记成交付/);
  const sealed = await seal()(projectId, f.runId);
  assert.equal(sealed.status, "sealed", JSON.stringify(sealed));
  assert.deepEqual((await lastDelivery(f.taskId)).parts, signed.deliveryIntent.parts);
  await finish(f.taskId);
});

test("what is recorded under a signed operation has the signed pieces, or the database refuses it", async () => {
  const f = await running({ parts: [{ kind: "document", name: "装法" }, { kind: "document", name: "退回" }] });
  const [install, back] = [await write("装法"), await write("退回")];
  await ordinary.submit(worker, f.submission(install, [{ kind: "document", name: "退回", ...back }]));
  await f.complete();
  // The row the trigger compares with is changed under it, as a wrong program would write it.
  await pool.query(`CREATE FUNCTION lose_the_pieces() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.parts:=NULL; RETURN NEW; END $$;
    CREATE TRIGGER lose_the_pieces BEFORE INSERT ON delivery FOR EACH ROW EXECUTE FUNCTION lose_the_pieces()`);
  try {
    assert.equal((await seal()(projectId, f.runId)).status, "unknown");
    assert.equal((await read(f.taskId)).deliveries!.length, 0);
  } finally { await pool.query("DROP TRIGGER lose_the_pieces ON delivery; DROP FUNCTION lose_the_pieces()"); }
  assert.equal((await seal()(projectId, f.runId)).status, "sealed", "the right program then records it");
  // Sent straight to the service in the short form; signed, and so recorded, in the one form an address has.
  assert.deepEqual((await lastDelivery(f.taskId)).parts, [{ kind: "document", name: "退回", ...back, artifactRef: route(back.artifactRef) }]);
  // A Delivery read back without its pieces is not the signed one: it stops there, for somebody to look at.
  const g = await running({ parts: [{ kind: "document", name: "装法" }, { kind: "document", name: "退回" }] });
  await ordinary.submit(worker, g.submission(await write("装法"), [{ kind: "document", name: "退回", ...await write("退回") }]));
  await g.complete();
  const lost = async (p: string, d: string) => { const { parts: _, ...rest } = (await ordinary.readDelivery(p, d))!; return rest; };
  assert.deepEqual(await seal(lost)(projectId, g.runId), { status: "pending", reason: "DELIVERY_MISMATCH" });
});

test("recorded after the Run: an extra document written since then is not that Run's result", async () => {
  const f = await running({ parts: [{ kind: "document", name: "装法" }, { kind: "document", name: "退回" }] });
  const install = await write("装法"), early = await write("退回");
  await f.complete();
  await new Promise(done => setTimeout(done, 20));
  const late = await write("退回"), recorded = async (piece: Record<string, unknown>) => record(f.taskId, install, [{ kind: "document", name: "退回", ...piece }], { runId: f.runId });
  assert.match(await refused("DELIVERY_ARTIFACT_AFTER_RUN", await recorded(late), worker), /文档「退回」写于/);
  await apply(await recorded(early), worker);
  assert.equal((await lastDelivery(f.taskId)).recordedAfterRun, true);
});
