// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { readDecisionsForMe } from "../src/decisions-for-me.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_decide_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const p = randomUUID();
const leader: Principal = { decisionSubject: "local-test-leader", actorId: "leader", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const user: Principal = { decisionSubject: "local-test-user", actorId: "the-user", projectIds: [p], permissions: ["task", "document", "session", "management"], identityKind: "human" };
const other: Principal = { decisionSubject: "local-test-other", actorId: "someone-else", projectIds: [p], permissions: ["task", "document", "session"], decisions: true };
const noDecision: Principal = { actorId: "no-decision", decisionSubject: "local-task-writer", projectIds: [p], permissions: ["task"] };

const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  decisionRequestRecipients: [leader, user, other, noDecision,
    { ...other, actorId: "other-project", projectIds: [randomUUID()] },
    { ...user, actorId: "read-only-human", permissions: [] }],
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Decisions" });
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

const send = (who: Principal, command: Record<string, unknown>) => workflow.execute(who, { projectId: p, operationId: randomUUID(), ...command } as never);
const mine = (actorId = user.actorId, canDecide = true) => readDecisionsForMe(pool, p, [user, other, leader].find(actor => actor.actorId === actorId)!, canDecide);

/** Heavy history rows (Role revision, Goal, Stage, collaboration channel) are written past their foreign keys and guards: only their reading is under test. */
async function seed(fn: (query: (sql: string, values?: unknown[]) => Promise<unknown>) => Promise<void>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
    await fn((sql, values) => c.query(sql, values));
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}

test("Role proposals and stage proposals wait for an identity that can decide them, and leave the list when decided", async () => {
  const roleId = randomUUID(), revisionId = randomUUID(), stageId = randomUUID();
  await seed(async q => {
    await q(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc) VALUES($1,$2,1,$3,'candidate','leader',now(),now()+interval '1 day')`, [p, roleId, revisionId]);
    await q(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc) VALUES($1,$2,$3,1,'candidate',$4::jsonb,'leader','proposed',now(),now()+interval '1 day')`,
      [p, roleId, revisionId, JSON.stringify({ title: "Release steward", goal: "Own the release checklist" })]);
    await q(`INSERT INTO project_stage(project_id,stage_id,goal_id,version,deliverable,learning_question,state,actor_id,created_at) VALUES($1,$2,$3,1,'First usable board','Does the board help?','proposed','leader',now())`, [p, stageId, randomUUID()]);
  });
  const items = (await mine()).items;
  assert.deepEqual(items.map(i => i.kind).sort(), ["role_proposal", "stage_proposal"]);
  const role = items.find(i => i.kind === "role_proposal")!;
  assert.equal(role.title, "Release steward"); assert.equal(role.proposedBy, "leader"); assert.ok(role.at);
  assert.equal(role.kind === "role_proposal" && role.roleId, roleId);
  assert.deepEqual((await mine(other.actorId, false)).items, [], "an identity that cannot decide is not asked to");
  // Decided (accepted for trial / stage activated): it leaves the list.
  await seed(async q => {
    await q("UPDATE role_definition SET state='trial' WHERE project_id=$1 AND role_id=$2", [p, roleId]);
    await q("UPDATE project_stage SET state='active' WHERE project_id=$1 AND stage_id=$2", [p, stageId]);
  });
  assert.deepEqual((await mine()).items, []);
});

test("a decision request is listed only for the identity it names, can be answered only by them with one of its options, and then disappears", async () => {
  const requestId = randomUUID();
  const created = await send(leader, { type: "decision.request.create", requestId, requestedFrom: user.actorId, subject: "Dispatch to the new reviewer Role?",
    question: "The Role definition asks for your confirmation before it is dispatched.", options: ["确认派发", "先不派"] });
  assert.equal(created.status, "applied", JSON.stringify(created));
  const items = (await mine()).items;
  const item = items.find(i => i.id === requestId)!;
  assert.equal(item.kind, "decision_request"); assert.equal(item.title, "Dispatch to the new reviewer Role?"); assert.equal(item.proposedBy, "leader");
  assert.deepEqual((await mine(other.actorId, false)).items, [], "someone else does not see it");
  // Only the asked identity answers; only with an offered option; a stale version is refused.
  const wrong = await send(other, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "确认派发", reason: "not mine" });
  assert.equal((wrong as { code?: string }).code, "NOT_THE_DECIDER");
  const bad = await send(user, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "随便", reason: "x" });
  assert.equal((bad as { code?: string }).code, "ANSWER_NOT_AN_OPTION");
  const stale = await send(user, { type: "decision.request.answer", requestId, expectedVersion: 7, answer: "确认派发", reason: "x" });
  assert.equal((stale as { code?: string }).code, "VERSION_CONFLICT");
  assert.ok((await mine()).items.some(i => i.id === requestId), "refused answers do not clear it");
  const answered = await send(user, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "确认派发", reason: "reviewed the Role" });
  assert.equal(answered.status, "applied", JSON.stringify(answered));
  assert.ok(!(await mine()).items.some(i => i.id === requestId), "decided: gone from the list");
  const closed = (await mine()).recentlyAnswered?.find(i => i.id === requestId);
  assert.equal(closed?.askedAt, item.at, "it still says when it was asked"); assert.ok(closed!.at > item.at, "which is not when it was answered");
  const row = (await pool.query("SELECT state,answer,answered_by FROM decision_request WHERE request_id=$1", [requestId])).rows[0];
  assert.deepEqual(row, { state: "answered", answer: "确认派发", answered_by: user.actorId });
  // The asker can withdraw an open request; a request cannot be addressed to oneself.
  const second = randomUUID();
  await send(leader, { type: "decision.request.create", requestId: second, requestedFrom: user.actorId, subject: "Another", question: "Q?" });
  const noDecisionAuthority = await send(noDecision, { type: "decision.request.withdraw", requestId: second, expectedVersion: 1, reason: "r" });
  assert.equal((noDecisionAuthority as { code?: string }).code, "NOT_THE_ASKER");
  assert.equal((await send(leader, { type: "decision.request.withdraw", requestId: second, expectedVersion: 1, reason: "no longer needed" })).status, "applied");
  assert.ok(!(await mine()).items.some(i => i.id === second));
  const self = await send(leader, { type: "decision.request.create", requestId: randomUUID(), requestedFrom: leader.actorId, subject: "x", question: "y" });
  assert.equal((self as { code?: string }).code, "DECISION_SELF");
});

test("a question in a Task discussion that names me stays until I answer or resolve it; a reply or a resolved receipt clears only mine", async () => {
  const discussionId = randomUUID(), docId = randomUUID(), taskId = randomUUID(), revId = randomUUID(), questionEvent = randomUUID(), otherQuestion = randomUUID();
  await seed(async q => {
    await q(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,kind,status) VALUES($1,$2,'Which source should I use?',1,$3,'discussion','draft')`, [p, docId, revId]);
    await q(`INSERT INTO discussion(project_id,discussion_id,version,kind,status,document_id,prepared_document_revision_id,current_document_revision_id,task_id,task_revision_id,question,options,authorization_boundary,
      target_session_label,actor_id,created_at,updated_at,collaboration_run_id,collaboration_session_id,collaboration_issuer_actor_id,collaboration_recipient_actor_id)
      VALUES($1,$2,1,'task_collaboration','prepared',$3,$4,$4,$5,$6,'','[]'::jsonb,'','', 'worker',now(),now(),$7,$8,'worker','the-user')`, [p, discussionId, docId, revId, taskId, randomUUID(), randomUUID(), randomUUID()]);
    for (const [id, version, recipient] of [[questionEvent, 1, "the-user"], [otherQuestion, 2, "someone-else"]] as const)
      await q(`INSERT INTO discussion_event(project_id,discussion_id,event_id,version,kind,document_id,actor_id,created_at,collaboration_payload) VALUES($1,$2,$3,$4,'message',$5,'worker',now(),$6::jsonb)`,
        [p, discussionId, id, version, docId, JSON.stringify({ type: "message", kind: "question", recipientActorId: recipient, body: { documentId: docId, revisionId: revId }, replyToEventId: null })]);
  });
  let items = (await mine()).items.filter(i => i.kind === "task_question");
  assert.equal(items.length, 1, "only the question that names me");
  assert.equal(items[0]!.id, questionEvent); assert.equal(items[0]!.proposedBy, "worker");
  assert.equal(items[0]!.kind === "task_question" && items[0].taskId, taskId);
  // A resolved receipt by someone else does not clear mine; mine (the named identity) does.
  await seed(async q => q(`INSERT INTO discussion_event(project_id,discussion_id,event_id,version,kind,document_id,actor_id,created_at,collaboration_payload) VALUES($1,$2,$3,3,'receipt',$4,'worker',now(),$5::jsonb)`,
    [p, discussionId, randomUUID(), docId, JSON.stringify({ type: "receipt", messageEventId: questionEvent, stage: "resolved", evidence: { documentId: docId, revisionId: revId }, continuation: null })]));
  assert.equal((await mine()).items.filter(i => i.kind === "task_question").length, 1, "the asker's own receipt is not my answer");
  await seed(async q => q(`INSERT INTO discussion_event(project_id,discussion_id,event_id,version,kind,document_id,actor_id,created_at,collaboration_payload) VALUES($1,$2,$3,4,'message',$4,'the-user',now(),$5::jsonb)`,
    [p, discussionId, randomUUID(), docId, JSON.stringify({ type: "message", kind: "answer", recipientActorId: "worker", body: { documentId: docId, revisionId: revId }, replyToEventId: questionEvent })]));
  items = (await mine()).items.filter(i => i.kind === "task_question");
  assert.equal(items.length, 0, "my reply to the question clears it");
});

test("reader briefs are authored explicitly, private to the addressee and versioned separately from the full question", async () => {
  const requestId = randomUUID();
  const original = { subject: "旧标题", question: "完整问题和 HTTP 409 证据", options: ["同意", "再核对"] };
  const brief = { question: "是否采用新的安排？", facts: ["仍在等待你的确认。"] };
  const create = (id: string) => ({ type: "decision.request.create", requestId: id, requestedFrom: user.actorId, ...original });
  const set = (expectedVersion: number) => ({ type: "decision.request.brief.set", requestId, expectedVersion, readerBrief: brief });
  const resultCode = (result: Awaited<ReturnType<typeof send>>) => "code" in result ? result.code : null;
  const read = async (id: string) => (await mine()).items.find(value => value.kind === "decision_request" && value.id === id);
  assert.equal((await send(leader, create(requestId))).status, "applied");
  const before = await read(requestId);
  assert.ok(before?.kind === "decision_request");
  assert.equal(before.readerBrief, null);
  assert.equal(resultCode(await send(noDecision, set(1))), "NOT_THE_ASKER");
  await assert.rejects(send({ ...leader, permissions: ["document"] }, set(1)), { code: "FORBIDDEN" });
  assert.equal(resultCode(await send(leader, set(3))), "VERSION_CONFLICT");
  for (const internal of ["查看 https://example.invalid/a", "查看（/p/test/documents）", "查看 ../report.md", "检查 HTTP 409", "检查 MESSAGE_GRANT_MISSING",
    "看 awaiting_release", "核验 63e779f1-1036-43ea-8d07-fd79d1597771", "核验 " + "a".repeat(64)]) {
    assert.equal(resultCode(await send(leader, { ...create(randomUUID()), readerBrief: { ...brief, question: internal } })), "INVALID_COMMAND");
    assert.equal(resultCode(await send(leader, { ...set(1), readerBrief: { ...brief, facts: [internal] } })), "INVALID_COMMAND");
  }
  assert.deepEqual(await read(requestId), before);
  assert.equal((await send(other, set(1))).status, "applied");
  assert.deepEqual(await read(requestId), { ...before, readerBrief: brief, version: 2 });
  assert.ok(!(await mine(leader.actorId)).items.some(item => item.id === requestId));
  assert.ok(!(await mine(other.actorId)).items.some(item => item.id === requestId));
  assert.equal(resultCode(await send(leader, set(1))), "VERSION_CONFLICT");
  assert.equal((await send(user, { type: "decision.request.answer", requestId, expectedVersion: 2, answer: "同意", reason: "已读原问题" })).status, "applied");
  assert.equal(resultCode(await send(leader, set(3))), "DECISION_CLOSED");
  assert.equal(await read(requestId), undefined);

  const newId = randomUUID();
  assert.equal((await send(leader, { ...create(newId), readerBrief: brief })).status, "applied");
  const fromCreate = await read(newId);
  assert.ok(fromCreate?.kind === "decision_request");
  assert.deepEqual(fromCreate.readerBrief, brief);
  assert.equal(fromCreate.taskId, null);
  assert.equal(fromCreate.detail, original.question);
  assert.equal((await send(leader, { type: "decision.request.withdraw", requestId: newId, expectedVersion: 1, reason: "取消原请求" })).status, "applied");
  assert.equal(resultCode(await send(leader, { ...set(2), requestId: newId })), "DECISION_CLOSED");
  assert.equal(await read(newId), undefined);
});

test("a Task-only requester can maintain its requests while decisions stay with the named authority", async () => {
  const requestId = randomUUID();
  const create = (requestedFrom: string) => ({ type: "decision.request.create", requestId, requestedFrom, subject: "Review", question: "Proceed?" });
  for (const recipient of ["missing", "other-project", "read-only-human", noDecision.actorId]) {
    const result = await send(leader, create(recipient));
    assert.ok("code" in result && result.code === "INVALID_DECIDER", JSON.stringify(result));
  }
  assert.equal((await send(noDecision, create(other.actorId))).status, "applied");
  const brief = { question: "Proceed?", facts: ["Ready for review"] };
  const sameNameOtherSubject: Principal = { ...noDecision, origin: "hub", decisionSubject: "hub-service-with-same-name" };
  const setOwnBrief = { type: "decision.request.brief.set", requestId, expectedVersion: 1, readerBrief: brief };
  assert.equal((await send(sameNameOtherSubject, setOwnBrief) as {code?: string}).code, "NOT_THE_ASKER");
  assert.equal((await send(sameNameOtherSubject, { type: "decision.request.withdraw", requestId, expectedVersion: 1,
    reason: "not the original requester" }) as {code?: string}).code, "NOT_THE_ASKER");
  assert.equal((await send(noDecision, { type: "decision.request.brief.set", requestId, expectedVersion: 1, readerBrief: brief })).status, "applied");
  const answer = { type: "decision.request.answer", requestId, expectedVersion: 2, answer: "yes", reason: "reviewed" };
  await assert.rejects(send(noDecision, answer), { code: "FORBIDDEN" });
  await assert.rejects(send({ ...noDecision, actorId: other.actorId }, answer), { code: "FORBIDDEN" });
  const withdraw = { type: "decision.request.withdraw", requestId, expectedVersion: 2, reason: "resolved" };
  assert.equal((await send(noDecision, withdraw)).status, "applied");
  const another = randomUUID();
  assert.equal((await send(noDecision, { ...create(user.actorId), requestId: another })).status, "applied");
  assert.equal((await send(leader, { ...withdraw, requestId: another, expectedVersion: 1 })).status, "applied");
  await assert.rejects(send(noDecision, { type: "task.close", taskId: randomUUID(), expectedVersion: 1, deliveryId: randomUUID(),
    acceptanceResult: "met", acceptanceEvidence: "used", reason: "done" }), { code: "FORBIDDEN" });
  await assert.rejects(send(noDecision, { type: "stage.accept", stageId: randomUUID(), expectedVersion: 1, reason: "done" }), { code: "FORBIDDEN" });
});

test("an open legacy request stays held, and a bound request resumes only for its original eligible subject", async () => {
  const legacy = randomUUID(), bound = randomUUID();
  await pool.query(`INSERT INTO decision_request(project_id,request_id,requested_by,requested_from,subject,question,state,version,created_at,updated_at)
    VALUES($1,$2,$3,$4,'Earlier request','Proceed?','open',1,now(),now())`, [p, legacy, leader.actorId, user.actorId]);
  assert.equal((await send(leader, { type: "decision.request.create", requestId: bound, requestedFrom: user.actorId,
    subject: "Current request", question: "Proceed?" })).status, "applied");
  const answer = (actor: Principal, requestId: string) => send(actor, { type: "decision.request.answer",
    expectedVersion: 1, requestId, answer: "yes", reason: "Reviewed" });
  for (const actor of [user, { ...user, decisionSubject: "replacement" }]) {
    const inbox = await readDecisionsForMe(pool, p, actor, true);
    assert.ok(!inbox.items.some(item => item.id === legacy));
    assert.ok(!inbox.items.some(item => item.id === bound) || actor === user);
    assert.match(JSON.stringify(await answer(actor, legacy)), /NOT_THE_DECIDER/);
  }
  const demoted = { ...user, permissions: [] };
  assert.ok(!(await readDecisionsForMe(pool, p, demoted, false)).items.some(item => item.id === bound));
  await assert.rejects(answer(demoted, bound), { code: "FORBIDDEN" });
  assert.match(JSON.stringify(await answer({ ...user, decisionSubject: "replacement" }, bound)), /NOT_THE_DECIDER/);
  assert.equal((await answer(user, bound)).status, "applied");
  assert.equal((await send(leader, { type: "decision.request.withdraw", requestId: legacy, expectedVersion: 1,
    reason: "Reissue for the verified recipient" })).status, "applied");
});

test("a request marked routine that names an amount of money is refused at creation, with the hint to mark it spend", async () => {
  const code = (result: Awaited<ReturnType<typeof send>>) => "code" in result ? result.code : result.status;
  const ask = (category: string, question: string) => send(leader, { type: "decision.request.create", requestId: randomUUID(), requestedFrom: user.actorId,
    subject: "补一单", question, category });
  const refused = await ask("routine", "代理说另给 PHP 1,234 服务费，要不要接？");
  assert.equal(code(refused), "ROUTINE_MENTIONS_MONEY");
  assert.match((refused as { message?: string }).message ?? "", /spend/);
  assert.equal(code(await ask("spend", "代理说另给 PHP 1,234 服务费，要不要接？")), "applied", "marked spend it is fine");
  assert.equal(code(await ask("routine", "原单 0a1b2c3d 第 3 行换号，群 101–118 已确认")), "applied", "order numbers and cursors are not money");
});
