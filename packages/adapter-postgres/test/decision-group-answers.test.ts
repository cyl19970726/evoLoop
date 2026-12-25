// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { PgGroupOutbound } from "../src/group-harness.ts";
import { GROUP_QUESTION_HOURS, PgDecisionGroupAnswers, groupAnswerClaimId, type GroupAnswerSettleContext } from "../src/decision-group-answers.ts";
import { ensureDecisionDeliveries } from "../src/decision-delivery.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_gans_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });
const p = randomUUID();
const leader: Principal = { actorId: "leader", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const groups = Array.from({ length: 20 }, () => randomUUID());
const answers = new PgDecisionGroupAnswers(pool, p);
const outbound = new PgGroupOutbound(pool, p);
// Each test has its own asked person: a sender id as the group's records keep it, bound to that identity (the private configuration).
const sender = (actor: string) => `wx-${actor}-sender`;
const ctx = (actor: string, now = new Date().toISOString()): GroupAnswerSettleContext => ({ now,
  speakers: [{ senderId: sender(actor), actorId: actor, label: "负责人" }], subjectsFor: actorId => [`local:${actorId}`] });

async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, values);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Group answers" });
  for (const [i, groupId] of groups.entries()) {
    const sessionId = randomUUID();
    await asReplica(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'group-assistant',now(),now())`, [p, sessionId, randomUUID(), `thread-${i}`, `native-${i}`, randomUUID()]);
    const result = await workflow.execute(leader, { type: "message.group.register", projectId: p, operationId: randomUUID(), groupId, provider: "wechat", connectionId: "wx",
      conversationId: `group-${i}@chatroom`, label: `内部群 ${i}`, audience: "internal", ownerActorId: "leader", sessionId, wake: "doorbell" } as never);
    assert.equal(result.status, "applied", JSON.stringify(result));
  }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
/** An open request for `from`, addressed to its subject, raised `age` minutes ago. */
/** By default marked `routine`, the one category a group answer settles. */
async function request(from: string, options: string[], age = 60, more: { id?: string; category?: string | null; state?: string } = {}): Promise<string> {
  const id = more.id ?? randomUUID(), state = more.state ?? "open";
  await pool.query(`INSERT INTO decision_request(project_id,request_id,requested_by,requested_from,subject,question,options,state,version,created_at,updated_at,recipient_subjects,category,
      answer,answered_by,answered_at)
    VALUES($1,$2,'group-assistant',$3,$4,'要不要发？',$5::jsonb,$8,1,$6,$6,$7,$9,$10,$11,$12)`, [p, id, from, `请求 ${id.slice(0, 8)}`, JSON.stringify(options), minutesAgo(age),
    [`local:${from}`], state, more.category === undefined ? "routine" : more.category, state === "answered" ? "x" : null, state === "answered" ? from : null, state === "answered" ? minutesAgo(age) : null]);
  return id;
}
const row = async (id: string) => (await pool.query("SELECT state,answer,answered_by,answer_relay FROM decision_request WHERE project_id=$1 AND request_id=$2", [p, id])).rows[0];
/** A message the group assistant read in this group: by default written 2 minutes ago and read by a plain read command. */
async function said(groupId: string, cursor: string, from: string, text: string, more: { sentAt?: string | null; verified?: boolean; readAt?: string } = {}): Promise<void> {
  await outbound.recordIncoming(groupId, [{ cursor, sender: from, text, readAt: more.readAt ?? minutesAgo(1), sentAt: more.sentAt === undefined ? minutesAgo(2) : more.sentAt,
    verified: more.verified ?? true }], minutesAgo(0), { keepText: true });
}
const sessionOf = async (groupId: string) => (await pool.query("SELECT session_id FROM message_group WHERE project_id=$1 AND group_id=$2", [p, groupId])).rows[0].session_id as string;
/** The group was sent a notice naming the request's short id, through the send gate, `age` minutes ago. */
async function notified(groupId: string, requestId: string, age = 30): Promise<void> {
  const id = randomUUID();
  await outbound.save({ outboundId: id, groupId, sessionId: await sessionOf(groupId), text: `待你决定 ${requestId.slice(0, 8)}：A 发 / B 不发`, kind: "message", verdict: "pass",
    rules: [], findings: [], isQuestion: false, withResult: false, seenCursor: null, actorId: "group-assistant", createdAt: minutesAgo(age) });
  await outbound.markSent(id, { sent: true, detail: null, at: minutesAgo(age) });
}
const submit = (groupId: string, cursor: string, requestRef: string | null = null) =>
  answers.submit({ groupId, evidence: { kind: "incoming", cursor }, requestRef, submittedBy: "group-assistant", at: new Date().toISOString() });
const settled = async (groupId: string, cursor: string, actor: string, now?: string) => (await answers.settle((await submit(groupId, cursor)).claim.claimId, ctx(actor, now))).claim;

test("one open request shown in the group: the registered owner's 'A' closes it, recorded as answered in the group by proxy", async () => {
  const g = groups[0]!;
  const id = await request("owner1", ["同意发布", "先不发"]);
  await notified(g, id);
  await said(g, "7001", sender("owner1"), "A");
  const { claim, created } = await submit(g, "7001");
  assert.equal(created, true);
  assert.equal(claim.claimId, groupAnswerClaimId(p, g, { kind: "incoming", cursor: "7001" }));
  const result = await answers.settle(claim.claimId, ctx("owner1"));
  assert.equal(result.claim.state, "answered");
  assert.equal(result.claim.requestId, id);
  assert.equal(result.claim.notice.needed, false, "settled while the recorder waited: nothing to tell later");
  const r = await row(id);
  assert.equal(r.state, "answered"); assert.equal(r.answer, "同意发布"); assert.equal(r.answered_by, "owner1");
  assert.deepEqual(r.answer_relay.messages, [{ kind: "incoming", cursor: "7001", senderLabel: "负责人" }]);
  assert.equal(r.answer_relay.recordedBy, "group-assistant");
  assert.equal(r.answer_relay.groupLabel, "内部群 0");
  assert.equal(r.answer_relay.claimId, claim.claimId);
  const again = await submit(g, "7001");
  assert.equal(again.created, false); assert.equal(again.claim.state, "answered");
  await ensureDecisionDeliveries(pool);
  assert.equal((await pool.query("SELECT state FROM decision_request_delivery WHERE project_id=$1 AND request_id=$2", [p, id])).rows[0].state, "skipped");
});

test("the only open request, never shown in this group: a 'yes' said there asks 是指哪一条 instead of closing it", async () => {
  const g = groups[1]!, other = groups[2]!;
  const id = await request("owner2", [], 60);
  await notified(other, id);
  await said(g, "10", sender("owner2"), "可以");
  const claim = await settled(g, "10", "owner2");
  assert.equal(claim.state, "clarify");
  assert.deepEqual(claim.candidates, [id]);
  assert.equal((await row(id)).state, "open", "said in a group that never saw it");
});

test("two open requests and an unclear answer: one question, nothing closed; two different waiting answers need 短号 + 答案", async () => {
  const g = groups[3]!;
  const a = await request("owner3", ["同意", "退回"], 120), b = await request("owner3", ["同意", "退回"], 90);
  await said(g, "10", sender("owner3"), "A");
  const first = await settled(g, "10", "owner3");
  assert.equal(first.state, "clarify");
  assert.equal(first.askedIn, first.claimId);
  assert.match(first.question!, /^是指哪一条？/);
  assert.deepEqual([...first.candidates].sort(), [a, b].sort());
  assert.equal((await row(a)).state, "open"); assert.equal((await row(b)).state, "open");

  await said(g, "11", sender("owner3"), "B");
  const second = await settled(g, "11", "owner3");
  assert.equal(second.state, "clarify");
  assert.equal(second.question, null, "no second question");
  assert.equal(second.askedIn, first.claimId);

  // A and B both wait: the short id alone does not pick one of them.
  await said(g, "12", sender("owner3"), b.slice(0, 8));
  const bare = await settled(g, "12", "owner3");
  assert.equal(bare.refusal?.code, "PENDING_ANSWERS_DIFFER");
  assert.equal((await row(b)).state, "open");
  await said(g, "13", sender("owner3"), `${b.slice(0, 8)} B`);
  const reply = await settled(g, "13", "owner3");
  assert.equal(reply.state, "answered");
  const closed = await row(b);
  assert.equal(closed.answer, "退回");
  assert.deepEqual(closed.answer_relay.messages.map((m: { cursor: string }) => m.cursor), ["11", "13"]);
  assert.equal((await row(a)).state, "open", "the other request is untouched");
  assert.deepEqual((await answers.list({ groupId: g })).map(c => [c.evidence.kind === "incoming" ? c.evidence.cursor : "", c.state]).sort(),
    [["10", "resolved"], ["11", "resolved"], ["12", "refused"], ["13", "answered"]]);
});

test("a request raised after the question is never added to it: the old question lapses and a new one lists all", async () => {
  const g = groups[4]!;
  const a = await request("owner4", [], 120), b = await request("owner4", [], 90);
  await said(g, "20", sender("owner4"), "可以", { sentAt: minutesAgo(10) });
  const first = await settled(g, "20", "owner4");
  assert.equal(first.state, "clarify");
  const c = await request("owner4", [], 5);
  await said(g, "21", sender("owner4"), "不用", { sentAt: minutesAgo(2) });
  const second = await settled(g, "21", "owner4");
  assert.equal(second.state, "clarify");
  assert.equal(second.askedIn, second.claimId, "it asks its own question");
  assert.deepEqual([...second.candidates].sort(), [a, b, c].sort());
  assert.equal((await answers.claim(first.claimId))!.state, "lapsed");
});

test("a sender who is not registered, or only shares the owner's display name, answers nothing; a question answers nothing", async () => {
  const g = groups[5]!;
  const id = await request("owner5", [], 60);
  await notified(g, id);
  await said(g, "20", "wx-someone-else", "负责人：可以");
  assert.equal((await settled(g, "20", "owner5")).refusal?.code, "SPEAKER_NOT_REGISTERED");
  await said(g, "21", "负责人", "可以");
  assert.equal((await settled(g, "21", "owner5")).refusal?.code, "SPEAKER_NOT_REGISTERED", "the label is never a sender id");
  await said(g, "22", sender("owner5"), "A");
  assert.equal((await settled(g, "22", "owner5")).refusal?.code, "LETTER_WITHOUT_OPTIONS");
  await said(g, "23", sender("owner5"), "可以吗？");
  const asked = await settled(g, "23", "owner5");
  assert.deepEqual([asked.refusal?.code, asked.question], ["QUESTION_NOT_ANSWER", null], "a question gets no hint");
  assert.equal((await row(id)).state, "open");
});

test("the message's own time decides: written before the request was raised, it is not that request's answer, however late it was read", async () => {
  const g = groups[6]!;
  // Written 20 minutes ago, the request raised 15 minutes ago, the message first read a minute ago.
  await said(g, "30", sender("owner6"), "可以", { sentAt: minutesAgo(20), readAt: minutesAgo(1) });
  const id = await request("owner6", [], 15);
  await notified(g, id, 14);
  assert.equal((await settled(g, "30", "owner6")).refusal?.code, "NO_OPEN_REQUEST");
  assert.equal((await row(id)).state, "open");
  // No time of its own: only by naming the request.
  await said(g, "31", sender("owner6"), "可以", { sentAt: null });
  assert.equal((await settled(g, "31", "owner6")).refusal?.code, "MESSAGE_TIME_UNKNOWN");
  await said(g, "32", sender("owner6"), `${id.slice(0, 8)} 可以`, { sentAt: null });
  assert.equal((await settled(g, "32", "owner6")).state, "answered");
});

test("only a verified read counts; money, what cannot be undone and a group's add approval stay out of the group", async () => {
  const g = groups[7]!;
  const free = await request("owner7", [], 60);
  await notified(g, free);
  await said(g, "40", sender("owner7"), "可以", { verified: false });
  // Not read by a plain read yet: it waits for one, and only a whole day of waiting refuses it.
  const waiting = await settled(g, "40", "owner7");
  assert.deepEqual([waiting.state, waiting.waitingFor], ["waiting", "plain_read"]);
  assert.equal((await answers.settle(waiting.claimId, ctx("owner7", new Date(Date.now() + 25 * 3_600_000).toISOString()))).claim.refusal?.code, "MESSAGE_NOT_VERIFIED");
  await pool.query("UPDATE decision_request SET state='withdrawn', withdrawn_reason='test', version=version+1 WHERE project_id=$1 AND request_id=$2", [p, free]);
  for (const [i, category] of ["spend", "irreversible"].entries()) {
    const id = await request("owner7", [], 60, { category });
    await said(g, `5${i}`, sender("owner7"), `${id.slice(0, 8)} 可以`);
    assert.equal((await settled(g, `5${i}`, "owner7")).refusal?.code, "NOT_ANSWERABLE_IN_GROUP", category);
    assert.equal((await row(id)).state, "open");
    await pool.query("UPDATE decision_request SET state='withdrawn', withdrawn_reason='test', version=version+1 WHERE project_id=$1 AND request_id=$2", [p, id]);
  }
  const approval = await request("owner7", [], 60);
  await asReplica(`INSERT INTO group_add_plan(project_id,plan_id,operation_id,created_by,created_at,template_session_id,group_id,session_id,team_version,input,plan,approval_request_id)
    VALUES($1,$2,$3,'leader',now(),$4,$5,$4,1,'{}'::jsonb,'{}'::jsonb,$6)`, [p, randomUUID(), randomUUID(), await sessionOf(g), randomUUID(), approval]);
  await said(g, "60", sender("owner7"), `${approval.slice(0, 8)} 同意`);
  assert.equal((await settled(g, "60", "owner7")).refusal?.code, "NOT_ANSWERABLE_IN_GROUP");
  assert.equal((await row(approval)).state, "open");
});

test("digits that name another request of the project, in any state, never pass as plain text", async () => {
  const g = groups[8]!;
  const open = await request("owner8", [], 60);
  await notified(g, open);
  const digits = `${String(Date.now()).slice(-8)}`;
  await request("someone-else", [], 60, { id: `${digits}-0000-4000-8000-000000000abc`, state: "answered" });
  await said(g, "70", sender("owner8"), `${digits} 可以`);
  assert.equal((await settled(g, "70", "owner8")).refusal?.code, "NAMED_REQUEST_NOT_OPEN");
  assert.equal((await row(open)).state, "open");
});

test("a message not yet stored waits, settles when it is, is told once, and the notice is dropped once the recorder got the result", async () => {
  const g = groups[9]!;
  const id = await request("owner9", [], 60);
  await notified(g, id);
  const { claim } = await submit(g, "30");
  const early = await answers.settle(claim.claimId, ctx("owner9"));
  assert.deepEqual([early.claim.state, early.changed], ["waiting", false]);
  assert.deepEqual(await answers.waiting(g), [claim.claimId]);
  assert.ok((await answers.waitingAll()).some(w => w.claimId === claim.claimId && w.groupId === g));
  await said(g, "30", sender("owner9"), "不用");
  const later = await answers.settle(claim.claimId, ctx("owner9"), { later: true });
  assert.equal(later.claim.state, "answered");
  assert.equal((await row(id)).answer, "不用");
  assert.ok((await answers.unnoticed()).some(c => c.claimId === claim.claimId));
  // The recorder points at it again and gets the result: the notice is not sent as well.
  assert.equal(await answers.returnedToCaller(claim.claimId, 2), false, "another attempt's repeat changes nothing");
  assert.equal(await answers.returnedToCaller(claim.claimId, later.claim.attempt), true);
  assert.equal(await answers.returnedToCaller(claim.claimId, later.claim.attempt), false, "once");
  assert.ok(!(await answers.unnoticed()).some(c => c.claimId === claim.claimId));
  const lost = await answers.submit({ groupId: g, evidence: { kind: "incoming", cursor: "39" }, requestRef: null, submittedBy: "group-assistant", at: minutesAgo(25 * 60) });
  assert.equal((await answers.settle(lost.claim.claimId, ctx("owner9"))).claim.refusal?.code, "MESSAGE_NOT_OBSERVED");
});

test("the Leader answers in the group only by its own message through the send gate", async () => {
  const g = groups[10]!;
  const id = await request("leader", ["同意", "退回"], 60);
  const sent = randomUUID();
  await outbound.save({ outboundId: sent, groupId: g, sessionId: await sessionOf(g), text: `${id.slice(0, 8)} B`, kind: "message", verdict: "pass", rules: [], findings: [],
    isQuestion: false, withResult: false, seenCursor: null, actorId: "leader", createdAt: minutesAgo(5) });
  const pending = await answers.settle((await answers.submit({ groupId: g, evidence: { kind: "outbound", outboundId: sent }, requestRef: null, submittedBy: "group-assistant", at: minutesAgo(4) })).claim.claimId, ctx("leader"));
  assert.equal(pending.claim.state, "waiting", "not sent yet");
  await outbound.markSent(sent, { sent: true, detail: null, at: minutesAgo(4) });
  const done = await answers.settle(pending.claim.claimId, ctx("leader"));
  assert.equal(done.claim.state, "answered");
  const r = await row(id);
  assert.deepEqual([r.answer, r.answered_by], ["退回", "leader"]);
  assert.deepEqual(r.answer_relay.messages, [{ kind: "outbound", outboundId: sent }]);
  assert.ok(GROUP_QUESTION_HOURS > 0);
});

test("re-read and re-reported in the same Turn: the report waits for the plain read and closes once the Turn's messages are stored", async () => {
  const g = groups[12]!;
  const id = await request("owner12", [], 60);
  await notified(g, id);
  // First read through a pipe: stored, not verified. Reported, it waits for a plain read instead of being refused.
  await said(g, "80", sender("owner12"), "可以", { verified: false, sentAt: minutesAgo(3) });
  const first = await settled(g, "80", "owner12");
  assert.deepEqual([first.state, first.waitingFor, first.refusal], ["waiting", "plain_read", null]);
  // In the same Turn the assistant reads the group plainly and reports the same cursor again: still waiting, no new attempt.
  const again = await submit(g, "80");
  assert.deepEqual([again.created, again.retried, again.claim.state, again.claim.attempt], [false, undefined, "waiting", 1]);
  assert.equal((await answers.settle(again.claim.claimId, ctx("owner12"))).claim.state, "waiting");
  // The Turn ends: the plain read is stored and verifies the row (first seen and read times kept); the harness settles the report.
  const before = (await pool.query("SELECT seen_at,read_at FROM group_incoming_message WHERE project_id=$1 AND group_id=$2 AND cursor='80'", [p, g])).rows[0];
  await said(g, "80", sender("owner12"), "可以", { verified: true, sentAt: minutesAgo(3), readAt: minutesAgo(0) });
  const after = (await pool.query("SELECT seen_at,read_at,verified FROM group_incoming_message WHERE project_id=$1 AND group_id=$2 AND cursor='80'", [p, g])).rows[0];
  assert.deepEqual([after.verified, after.seen_at, after.read_at], [true, before.seen_at, before.read_at]);
  const done = await answers.settle(again.claim.claimId, ctx("owner12"), { later: true });
  assert.equal(done.claim.state, "answered");
  assert.equal((await row(id)).answer, "可以");
  assert.ok((await answers.unnoticed()).some(c => c.claimId === done.claim.claimId), "the recorder is told");
});

test("after a day without a plain read the report is refused; it may be reported again, at most five times, and a stale attempt's notice result never marks a newer one", async () => {
  const g = groups[15]!;
  const id = await request("owner15", [], 60);
  await notified(g, id);
  await said(g, "110", sender("owner15"), "可以", { verified: false });
  const day = new Date(Date.now() + 25 * 3_600_000).toISOString();
  const refused = (await answers.settle((await submit(g, "110")).claim.claimId, ctx("owner15", day), { later: true })).claim;
  assert.equal(refused.refusal?.code, "MESSAGE_NOT_VERIFIED");
  assert.match(refused.refusal!.message, /单独一条 wechat\.py read/);
  const retried = await submit(g, "110");
  assert.deepEqual([retried.retried, retried.claim.state, retried.claim.attempt], [true, "waiting", 2]);
  // A notice result written for attempt 1 is ignored on attempt 2.
  await said(g, "110", sender("owner15"), "可以", { verified: true });
  const done = (await answers.settle(retried.claim.claimId, ctx("owner15"), { later: true })).claim;
  assert.equal(done.state, "answered");
  await answers.markNotice(done.claimId, 1, { messageId: randomUUID(), at: new Date().toISOString() });
  await answers.markNotice(done.claimId, 1, { refusal: "MESSAGE_POST_REJECTED", at: new Date().toISOString() });
  assert.ok((await answers.unnoticed()).some(c => c.claimId === done.claimId), "neither a stale post nor a stale refusal silences it");
  await answers.markNotice(done.claimId, 2, { messageId: randomUUID(), at: new Date().toISOString() });
  assert.ok(!(await answers.unnoticed()).some(c => c.claimId === done.claimId));
  // At most five attempts: the fifth refusal says the limit is reached, and the message is not reopened again.
  await said(g, "111", sender("owner15"), "可以", { verified: false });
  const capped = (await submit(g, "111")).claim;
  await pool.query("UPDATE decision_group_answer SET attempts=5 WHERE project_id=$1 AND claim_id=$2", [p, capped.claimId]);
  const fifth = (await answers.settle(capped.claimId, ctx("owner15", day), { later: true })).claim;
  assert.equal(fifth.refusal?.code, "MESSAGE_NOT_VERIFIED");
  assert.match(fifth.refusal!.message, /到上限[\s\S]*evoLoop/);
  const sixth = await submit(g, "111");
  assert.deepEqual([sixth.retried, sixth.claim.state, sixth.claim.attempt], [undefined, "refused", 5]);
});

test("a verified message never changes: a later read with other words, plain or not, leaves it as it was", async () => {
  const g = groups[13]!;
  await said(g, "90", sender("owner13"), "A", { verified: true, sentAt: minutesAgo(5) });
  await said(g, "90", "wx-someone-else", "B", { verified: true, sentAt: minutesAgo(1) });
  await said(g, "90", "wx-someone-else", "C", { verified: false });
  const stored = (await pool.query("SELECT sender,text,verified FROM group_incoming_message WHERE project_id=$1 AND group_id=$2 AND cursor='90'", [p, g])).rows[0];
  assert.deepEqual([stored.sender, stored.text, stored.verified], [sender("owner13"), "A", true]);
  await assert.rejects(pool.query("UPDATE group_incoming_message SET text='x' WHERE project_id=$1 AND group_id=$2 AND cursor='90'", [p, g]), /immutable/);
  // A refusal for another reason is not reopened by pointing at the message again.
  const id = await request("owner13", [], 60);
  await notified(g, id);
  await said(g, "91", sender("owner13"), "可以吗");
  assert.equal((await settled(g, "91", "owner13")).refusal?.code, "QUESTION_NOT_ANSWER");
  const again = await submit(g, "91");
  assert.deepEqual([again.retried, again.claim.state], [undefined, "refused"]);
});

test("category decides: only a routine request is answered in the group; none, spend and outbound are not", async () => {
  const g = groups[14]!;
  const unmarked = await request("owner14", [], 60, { category: null });
  await said(g, "100", sender("owner14"), `${unmarked.slice(0, 8)} 可以`);
  const none = await settled(g, "100", "owner14");
  assert.equal(none.refusal?.code, "NOT_ANSWERABLE_IN_GROUP");
  assert.match(none.refusal!.message, /没有标类别[\s\S]*evoLoop/);
  const spend = await request("owner14", [], 60, { category: "spend" });
  await said(g, "101", sender("owner14"), `${spend.slice(0, 8)} 可以`);
  assert.equal((await settled(g, "101", "owner14")).refusal?.code, "NOT_ANSWERABLE_IN_GROUP");
  const outbound = await request("owner14", [], 60, { category: "outbound" });
  await said(g, "103", sender("owner14"), `${outbound.slice(0, 8)} 可以`);
  assert.equal((await settled(g, "103", "owner14")).refusal?.code, "NOT_ANSWERABLE_IN_GROUP", "words in the user's name stay with the user");
  const routine = await request("owner14", [], 60, { category: "routine" });
  await said(g, "102", sender("owner14"), `${routine.slice(0, 8)} 可以`);
  assert.equal((await settled(g, "102", "owner14")).state, "answered");
  assert.deepEqual([(await row(unmarked)).state, (await row(spend)).state, (await row(outbound)).state, (await row(routine)).state], ["open", "open", "open", "answered"]);
});

test("an unclear reply closes nothing and is answered at most once: pointing at it again reopens nothing", async () => {
  const g = groups[17]!;
  const id = await request("owner17", [], 60);
  await notified(g, id);
  await said(g, "120", sender("owner17"), "我看看");
  const first = await settled(g, "120", "owner17");
  assert.equal(first.refusal?.code, "NOT_AN_ANSWER");
  assert.match(first.question!, /“可以”或“不行”/, "the hint for the group");
  assert.equal((await row(id)).state, "open");
  const again = await submit(g, "120");
  assert.deepEqual([again.created, again.retried, again.claim.state, again.claim.claimId], [false, undefined, "refused", first.claimId], "the same submission: one hint, one operation");
  // Another unclear reply about the same request the same day: refused, and no second hint.
  await said(g, "121", sender("owner17"), "可以，但是先等一下");
  const second = await settled(g, "121", "owner17");
  assert.deepEqual([second.refusal?.code, second.question], ["NOT_AN_ANSWER", null]);
  // Anything before the words, even a form of address, is not a piece: no answer.
  await said(g, "122", sender("owner17"), "Leader：可以");
  assert.equal((await settled(g, "122", "owner17")).refusal?.code, "NOT_AN_ANSWER");
  await said(g, "123", sender("owner17"), "可以");
  assert.equal((await settled(g, "123", "owner17")).state, "answered");
});

test("a hint for requests with options asks for the short id and a letter; none when no open request may be answered in the group", async () => {
  const g = groups[18]!;
  const id = await request("owner18", ["同意", "退回"], 60);
  await notified(g, id);
  await said(g, "130", sender("owner18"), "可以");
  const refused = await settled(g, "130", "owner18");
  assert.equal(refused.refusal?.code, "ANSWER_NOT_AN_OPTION");
  assert.equal(refused.question, `这条没法记成答复：请回短号加选项字母，例如“${id.replace(/-/g, "").slice(0, 8)} A”；也可以在 evoLoop 里答。`);
  const h = groups[19]!;
  const unmarked = await request("owner19", [], 60, { category: null });
  await notified(h, unmarked);
  await said(h, "140", sender("owner19"), "我看看");
  const blocked = await settled(h, "140", "owner19");
  assert.deepEqual([blocked.refusal?.code, blocked.question], ["NOT_ANSWERABLE_IN_GROUP", null], "no 可以/不行 hint for a request that cannot be answered here");
});

