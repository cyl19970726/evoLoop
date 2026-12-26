// Dedicated PostgreSQL only. How a Task gets nominated for architecture review (migrations 181 and 186): one line of an
// ordinary message names the PR and the whole message is delivered; what the Leader writes like a nomination but cannot
// take effect is refused with the correct form, never silently an ordinary message.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import pg from "pg";
import { runner } from "node-pg-migrate";
import type { Principal } from "@evoloop/contracts";
import { mergeReviewFacts } from "../../apps/coordinator/src/merge-review.js";
import { loadIntegrations } from "../../apps/coordinator/src/configuration.js";
import { nominatorClass } from "../../apps/coordinator/src/session-messages/sender.js";
import { flowProject } from "./flow-fixture.js";

const seats = [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
  { name: "architecture", actorId: "architect" }];

async function nominationProject(t: Parameters<typeof flowProject>[0], leaderActors: string[] = [], nominator?: (projectId: string, actorId: string) => Promise<"leader" | "requirements" | null>) {
  const p = await flowProject(t, { seats, leader: "leader", leaderActors, ...(nominator ? { nominator } : {}), flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    patchFlow: text => text.replace("to: [check, check-2]", "to: [check]")
      .replace("to: [architecture]\n      required: true", "to: [architecture]\n      required: true\n      when: nominated\n      accept: verdict") });
  const post = async (content: string, taskId: string | null, as: Principal = p.owner) => {
    const messageId = randomUUID();
    const result = await p.run({ type: "session.message.post", messageId, target: { kind: "owned", sessionId: p.sessions["architecture"] }, content,
      ...(taskId ? { context: { taskId, taskRevisionId: (await p.task(taskId)).currentRevisionId } } : {}) }, as, true) as
      { status: string; code?: string; message?: string; notices?: string[] };
    const stored = (await p.pool.query("SELECT content FROM session_message WHERE project_id=$1 AND message_id=$2", [p.projectId, messageId])).rows[0]?.content ?? null;
    return { ...result, stored, messageId };
  };
  const checks = async (deliveryId: string) => (await p.queue(deliveryId)).map(i => i.check_id);
  return { ...p, post, checks };
}

// What the real Leader wrote on 12-20 in the isolated run; the review step silently did not exist.
const realMessage = (deliveryId: string) => `要求架构审核 local/duration#1

当前 Delivery：${deliveryId}
说明产物：DURATION.md。

按 Task 要求只核说明和代码是否一致，并通过本 Task 返回架构审核结论。`;

test("a message the system composes nominates nothing and is never refused, though it quotes a nomination under the Leader's identity", async t => {
  // In production the Session line is controlled by the Leader's own identity, so its messages are the Leader's.
  const p = await nominationProject(t, ["line-dispatcher"]);
  const nominations = async () => (await p.pool.query("SELECT count(*)::int n FROM session_message_review_nomination WHERE project_id=$1", [p.projectId])).rows[0].n;
  for (const quoted of ["输出不对。\n要求架构审核 local/duration#1\n改完再点名。", "输出不对。\n- 要求架构审核：local/duration#1"]) {
    const taskId = await p.createTask();
    const first = await p.firstDelivery(taskId, "impl");
    await p.apply({ type: "observation.record", taskId, deliveryId: first.deliveryId, observer: "dev-check", observerKind: "agent", result: "failed",
      evidence: quoted, reason: quoted }, p.actors["check"]);
    // The confirmation request quotes the return, the author confirms, the rework Run starts and delivers again.
    const second = await p.reworkDelivery(taskId, "impl");
    const request = (await p.pool.query("SELECT sender_actor_id,content FROM session_message WHERE project_id=$1 AND context_task_id=$2 AND content LIKE 'Session 队伍轮到任务%'",
      [p.projectId, taskId])).rows;
    assert.equal(request.length, 1);
    assert.equal(request[0].sender_actor_id, "line-dispatcher");
    assert.ok(request[0].content.includes(quoted), "the author reads what the checker wrote");
    assert.equal(await nominations(), 0);
    assert.deepEqual(await p.checks(second.deliveryId), ["check"], "no review step appears");
  }
  // The same identity writing the line itself does nominate.
  const taskId = await p.createTask();
  assert.equal((await p.post("要求架构审核 local/duration#1", taskId, p.lineDispatcher)).status, "applied");
  assert.equal(await nominations(), 1);
});

test("a nomination line inside a longer message queues the review step, keeps the whole message, and the merge gate reads it", async t => {
  const p = await nominationProject(t);
  const taskId = await p.createTask();
  const { deliveryId } = await p.firstDelivery(taskId, "impl");
  assert.deepEqual(await p.checks(deliveryId), ["check"]);
  const content = realMessage(deliveryId);
  const sent = await p.post(content, taskId);
  assert.equal(sent.status, "applied", sent.message);
  assert.equal(sent.notices, undefined);
  assert.equal(sent.stored, content, "the rest of the message is delivered as written");
  assert.deepEqual(await p.checks(deliveryId), ["check", "review"]);
  // The gate finds it by the PR the line names, and by no other number.
  const gate = (pr: number) => mergeReviewFacts(p.pool, p.projectId, "Local/Duration", pr, "owner");
  assert.deepEqual((await gate(1)).nominations.map(n => [n.taskId, n.messageId]), [[taskId, sent.messageId]]);
  assert.deepEqual((await gate(11)).nominations, []);
  // Read back, the message says who nominated.
  assert.equal((await p.workflow.getSessionMessageRecord(p.owner, p.projectId, sent.messageId))?.reviewNominatorClass, "leader");
});

test("a nomination that cannot take effect is refused with the correct form and nothing is sent", async t => {
  const p = await nominationProject(t);
  const taskId = await p.createTask();
  for (const [content, task, why] of [
    ["要求架构审核 local/duration#1，交付 f888ac00", taskId, /这一行不合格式：「要求架构审核 local\/duration#1，交付 f888ac00」/],
    ["请看下面。\n要求架构审核 #714", taskId, /「要求架构审核 #714」/],
    ["要求架构审核 a/b#1\n要求架构审核 a/b#2", taskId, /一条消息只能点名一个 PR/],
    ["要求架构审核 local/duration#1", null, /没有带 Task/],
  ] as const) {
    const refused = await p.post(content, task);
    assert.deepEqual([refused.status, refused.code, refused.stored], ["rejected", "INVALID_REVIEW_NOMINATION", null], content);
    assert.match(refused.message!, /没有生效/);
    assert.match(refused.message!, why);
    assert.match(refused.message!, /单独一行 `要求架构审核 <仓库>#<PR号>`/);
  }
  assert.equal((await p.pool.query("SELECT count(*)::int n FROM session_message_review_nomination WHERE project_id=$1", [p.projectId])).rows[0].n, 0);
  // Talking about a nomination is not one.
  assert.equal((await p.post("已向架构席发送“要求架构审核 local/duration#1”，等结论。", taskId)).status, "applied");
});

test("while the section that names the Leader is wrong, a nomination is refused with that and nothing is sent; a message without one goes as before", async t => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-nominator-")), file = join(directory, "integrations.json");
  t.after(() => rm(directory, { recursive: true, force: true }));
  // As the coordinator asks it: from the private configuration as it stands at the message.
  const p = await nominationProject(t, [], async (projectId, actorId) => nominatorClass([{ actorId: "owner", projectIds: [projectId] }], await loadIntegrations(file, { allowedRoots: null }), projectId, actorId));
  const right = { leaderResultNotices: { enabled: true, targets: [{ projectId: p.projectId, sessionId: p.sessions["leader"], receiverRoleId: randomUUID(), receiverActorId: "owner", senderActorId: "notifier" }] } };
  const put = (content: unknown) => writeFile(file, JSON.stringify(content)), line = "要求架构审核 local/duration#1", taskId = await p.createTask();
  await put({ leaderResultNotices: { ...right.leaderResultNotices, targets: "not this" } });
  const refused = await p.post(line, taskId);
  assert.deepEqual([refused.status, refused.stored], ["rejected", null], JSON.stringify(refused)); assert.match(refused.message!, /leaderResultNotices/);
  assert.equal((await p.post("先看看这个。", taskId)).status, "applied");
  await put(right);
  const sent = await p.post(line, taskId);
  assert.deepEqual([sent.status, sent.notices], ["applied", undefined], sent.message);
  assert.equal((await p.workflow.getSessionMessageRecord(p.owner, p.projectId, sent.messageId))?.reviewNominatorClass, "leader");
});

test("the same line from someone who may not nominate is delivered as ordinary text, and the result says it nominated nothing", async t => {
  const p = await nominationProject(t);
  const taskId = await p.createTask();
  const { deliveryId } = await p.firstDelivery(taskId, "impl");
  const sent = await p.post("要求架构审核 local/duration#1", taskId, p.actors["impl"]);
  assert.equal(sent.status, "applied", sent.message);
  assert.match(sent.notices!.join(), /没有点名架构审核：只有本项目的统筹或需求身份能点名/);
  assert.equal(sent.stored, "要求架构审核 local/duration#1");
  assert.deepEqual(await p.checks(deliveryId), ["check"]);
});

test("a nomination written before 186 keeps its row and gets the PR it names", async t => {
  const url = process.env.TEST_DATABASE_URL!;
  const schema = "nom_" + randomUUID().replaceAll("-", "").slice(0, 16);
  const source = fileURLToPath(new URL("../../packages/adapter-postgres/", import.meta.url));
  const before = await mkdtemp(join(tmpdir(), "before-186-"));
  t.after(async () => {
    await rm(before, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  await cp(join(source, "schema"), join(before, "schema"), { recursive: true });
  await cp(join(source, "migrations"), join(before, "migrations"), { recursive: true,
    filter: path => !(/\/(\d{3})_[^/]+\.mjs$/.exec(path) && Number(/\/(\d{3})_/.exec(path)![1]) > 185) });
  const run = (dir: string) => runner({ databaseUrl: url, dir, migrationsTable: "pgmigrations", schema, migrationsSchema: schema, createSchema: true,
    createMigrationsSchema: true, direction: "up", singleTransaction: true, log: () => {} });
  await run(join(before, "migrations"));
  const db = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 1 });
  t.after(() => db.end());
  // Only the nomination's own row matters here; its references belong to other tests.
  await db.query("SET session_replication_role=replica");
  const project = randomUUID(), message = randomUUID();
  await db.query(`INSERT INTO session_message_review_nomination(project_id,message_id,operation_id,nominator_class,sender_actor_id,session_id,
    context_task_id,context_task_revision_id,content,created_at) VALUES($1,$2,$3,'leader','owner',$4,$5,$6,'要求架构审核 team/repo#714','2026-12-18Z')`,
  [project, message, randomUUID(), randomUUID(), randomUUID(), randomUUID()]);
  await run(join(source, "migrations"));
  const { rows } = await db.query("SELECT message_id,content,review_ref FROM session_message_review_nomination WHERE project_id=$1", [project]);
  assert.deepEqual(rows, [{ message_id: message, content: "要求架构审核 team/repo#714", review_ref: "team/repo#714" }]);
  // The line, not the whole text, is what the row must have.
  const insert = (content: string) => db.query(`INSERT INTO session_message_review_nomination(project_id,message_id,operation_id,nominator_class,sender_actor_id,session_id,
    context_task_id,context_task_revision_id,content,created_at) VALUES($1,$2,$3,'leader','owner',$4,$5,$6,$7,now()) RETURNING review_ref`,
  [project, randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), content]);
  assert.equal((await insert("说明\r\n要求架构审核 a/b#12\r\n更多")).rows[0].review_ref, "a/b#12");
  await assert.rejects(insert("要求架构审核 a/b#12，交付 x"), { code: "23502" });
});
