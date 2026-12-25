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
const groups = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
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
async function request(from: string, options: string[], age = 60): Promise<string> {
  const id = randomUUID();
  await pool.query(`INSERT INTO decision_request(project_id,request_id,requested_by,requested_from,subject,question,options,state,version,created_at,updated_at,recipient_subjects)
    VALUES($1,$2,'group-assistant',$3,$4,'要不要发？',$5::jsonb,'open',1,$6,$6,$7)`, [p, id, from, `请求 ${id.slice(0, 8)}`, JSON.stringify(options), minutesAgo(age), [`local:${from}`]]);
  return id;
}
const row = async (id: string) => (await pool.query("SELECT state,answer,answered_by,answer_relay FROM decision_request WHERE project_id=$1 AND request_id=$2", [p, id])).rows[0];
async function said(groupId: string, cursor: string, from: string, text: string): Promise<void> {
  await outbound.recordIncoming(groupId, [{ cursor, sender: from, text, readAt: minutesAgo(1) }], minutesAgo(0), { keepText: true });
}
const submit = (groupId: string, cursor: string, requestRef: string | null = null) =>
  answers.submit({ groupId, evidence: { kind: "incoming", cursor }, requestRef, submittedBy: "group-assistant", at: new Date().toISOString() });

test("one open request: the registered owner's 'A' closes it, recorded as answered in the group by proxy", async () => {
  const g = groups[0]!;
  const id = await request("owner1", ["同意发布", "先不发"]);
  await said(g, "4101", sender("owner1"), "A");
  const { claim, created } = await submit(g, "4101");
  assert.equal(created, true);
  assert.equal(claim.claimId, groupAnswerClaimId(p, g, { kind: "incoming", cursor: "4101" }));
  const settled = await answers.settle(claim.claimId, ctx("owner1"));
  assert.equal(settled.claim.state, "answered");
  assert.equal(settled.claim.requestId, id);
  assert.equal(settled.claim.notice.needed, false, "settled while the recorder waited: nothing to tell later");
  const r = await row(id);
  assert.equal(r.state, "answered"); assert.equal(r.answer, "同意发布"); assert.equal(r.answered_by, "owner1");
  assert.deepEqual(r.answer_relay.messages, [{ kind: "incoming", cursor: "4101", senderLabel: "负责人" }]);
  assert.equal(r.answer_relay.recordedBy, "group-assistant");
  assert.equal(r.answer_relay.groupLabel, "内部群 0");
  assert.equal(r.answer_relay.claimId, claim.claimId);
  // The same message again reads back what it became; it never answers twice.
  const again = await submit(g, "4101");
  assert.equal(again.created, false); assert.equal(again.claim.state, "answered");
  // The answer goes back to the raising Session with its relay (none here: the request had no Session, so it is skipped, but the row says so).
  await ensureDecisionDeliveries(pool);
  assert.equal((await pool.query("SELECT state FROM decision_request_delivery WHERE project_id=$1 AND request_id=$2", [p, id])).rows[0].state, "skipped");
});

test("two open requests and an unclear answer: one question, nothing closed; a second unclear answer does not ask again; the reply closes one", async () => {
  const g = groups[1]!;
  const a = await request("owner2", ["同意", "退回"], 120), b = await request("owner2", ["同意", "退回"], 90);
  await said(g, "10", sender("owner2"), "A");
  const first = await answers.settle((await submit(g, "10")).claim.claimId, ctx("owner2"));
  assert.equal(first.claim.state, "clarify");
  assert.equal(first.claim.askedIn, first.claim.claimId);
  assert.match(first.claim.question!, /^是指哪一条？/);
  assert.deepEqual([...first.claim.candidates].sort(), [a, b].sort());
  assert.equal((await row(a)).state, "open"); assert.equal((await row(b)).state, "open");

  await said(g, "11", sender("owner2"), "B");
  const second = await answers.settle((await submit(g, "11")).claim.claimId, ctx("owner2"));
  assert.equal(second.claim.state, "clarify");
  assert.equal(second.claim.question, null, "no second question");
  assert.equal(second.claim.askedIn, first.claim.claimId);

  await said(g, "12", sender("owner2"), b.slice(0, 8));
  const reply = await answers.settle((await submit(g, "12")).claim.claimId, ctx("owner2"));
  assert.equal(reply.claim.state, "answered");
  assert.equal(reply.claim.requestId, b);
  const closed = await row(b);
  assert.equal(closed.answer, "退回", "the newest waiting answer (B) applies");
  assert.deepEqual(closed.answer_relay.messages.map((m: { cursor: string }) => m.cursor), ["11", "12"]);
  assert.equal((await row(a)).state, "open", "the other request is untouched");
  assert.deepEqual((await answers.list({ groupId: g })).map(c => [c.evidence.kind === "incoming" ? c.evidence.cursor : "", c.state]).sort(),
    [["10", "resolved"], ["11", "resolved"], ["12", "answered"]]);
});

test("a sender who is not registered, or only shares the owner's display name, answers nothing", async () => {
  const g = groups[2]!;
  const id = await request("owner3", [], 60);
  await said(g, "20", "wx-someone-else", "负责人：可以");
  const stranger = await answers.settle((await submit(g, "20")).claim.claimId, ctx("owner3"));
  assert.equal(stranger.claim.state, "refused");
  assert.equal(stranger.claim.refusal?.code, "SPEAKER_NOT_REGISTERED");
  await said(g, "21", "负责人", "可以");
  const byName = await answers.settle((await submit(g, "21")).claim.claimId, ctx("owner3"));
  assert.equal(byName.claim.refusal?.code, "SPEAKER_NOT_REGISTERED", "the label is never a sender id");
  assert.equal((await row(id)).state, "open");
  // A bare letter does not answer a request without options.
  await said(g, "22", sender("owner3"), "A");
  assert.equal((await answers.settle((await submit(g, "22")).claim.claimId, ctx("owner3"))).claim.refusal?.code, "LETTER_WITHOUT_OPTIONS");
  assert.equal((await row(id)).state, "open");
});

test("a message not yet stored waits, settles when it is, and is marked for telling the recorder", async () => {
  const g = groups[3]!;
  const id = await request("owner4", [], 60);
  const { claim } = await submit(g, "30");
  const early = await answers.settle(claim.claimId, ctx("owner4"));
  assert.deepEqual([early.claim.state, early.changed], ["waiting", false]);
  assert.deepEqual(await answers.waiting(g), [claim.claimId]);
  await said(g, "30", sender("owner4"), "不需要人工跟进");
  const later = await answers.settle(claim.claimId, ctx("owner4"), { later: true });
  assert.equal(later.claim.state, "answered");
  assert.equal((await row(id)).answer, "不需要人工跟进");
  assert.deepEqual((await answers.unnoticed()).map(c => c.claimId), [claim.claimId]);
  await answers.markNotice(claim.claimId, { messageId: randomUUID(), at: new Date().toISOString() });
  assert.deepEqual(await answers.unnoticed(), []);
  // Never stored within a day: refused, nothing closed.
  const lost = await answers.submit({ groupId: g, evidence: { kind: "incoming", cursor: "39" }, requestRef: null, submittedBy: "group-assistant", at: minutesAgo(25 * 60) });
  assert.equal((await answers.settle(lost.claim.claimId, ctx("owner4"))).claim.refusal?.code, "MESSAGE_NOT_OBSERVED");
});

test("the Leader answers in the group only by its own message through the send gate; a request raised after the message is not a candidate", async () => {
  const g = groups[4]!;
  const id = await request("leader", ["同意", "退回"], 60);
  const sent = randomUUID();
  await outbound.save({ outboundId: sent, groupId: g, sessionId: (await pool.query("SELECT session_id FROM message_group WHERE project_id=$1 AND group_id=$2", [p, g])).rows[0].session_id,
    text: `${id.slice(0, 8)} B`, kind: "message", verdict: "pass", rules: [], findings: [], isQuestion: false, withResult: false, seenCursor: null, actorId: "leader", createdAt: minutesAgo(5) });
  const pending = await answers.settle((await answers.submit({ groupId: g, evidence: { kind: "outbound", outboundId: sent }, requestRef: null, submittedBy: "group-assistant", at: minutesAgo(4) })).claim.claimId, ctx("leader"));
  assert.equal(pending.claim.state, "waiting", "not sent yet");
  await outbound.markSent(sent, { sent: true, detail: null, at: minutesAgo(4) });
  const done = await answers.settle(pending.claim.claimId, ctx("leader"));
  assert.equal(done.claim.state, "answered");
  const r = await row(id);
  assert.deepEqual([r.answer, r.answered_by], ["退回", "leader"]);
  assert.deepEqual(r.answer_relay.messages, [{ kind: "outbound", outboundId: sent }]);
  // An owner message older than the request cannot answer it.
  const g2 = groups[5]!;
  await said(g2, "50", sender("owner5"), "可以");
  await request("owner5", [], 0);
  assert.equal((await answers.settle((await submit(g2, "50")).claim.claimId, ctx("owner5", new Date(Date.now() + 60_000).toISOString()))).claim.refusal?.code, "NO_OPEN_REQUEST");
  assert.ok(GROUP_QUESTION_HOURS > 0);
});
