// A Session raises a decision request and stops; the owner answers once and tells nobody anything; the Session starts its next Turn and reads the answer.
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { dueDecisionDeliveries } from "@evoloop/adapter-postgres/decision-delivery";
import { readDecisionRequest, readDecisionsForMe } from "@evoloop/adapter-postgres/decisions-for-me";
import { WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import type { Principal } from "@evoloop/contracts";
import { DecisionDeliveryPump, decisionMessageText } from "../../apps/coordinator/src/decision-delivery/pump.js";
import { postAttentionMessage } from "../../apps/coordinator/src/session-attention/pump.js";
import { SessionMessagePump } from "../../apps/coordinator/src/session-messages/pump.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const url = process.env.TEST_DATABASE_URL!;

async function fixture(t: TestContext) {
  const schema = "decision_delivery_" + randomUUID().replaceAll("-", "").slice(0, 16);
  await migrate(url, schema);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    const admin = new pg.Pool({ connectionString: url });
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const projectId = randomUUID(), roleId = fixtureRoleId("decision-delivery"), session = randomUUID(), leaderSession = randomUUID();
  const all: Principal["permissions"] = ["task", "document", "session", "management"];
  const owner: Principal = { actorId: "owner", decisionSubject: "local-owner", projectIds: [projectId], permissions: all, identityKind: "human" };
  const agent: Principal = { actorId: "agent", decisionSubject: "local-agent", projectIds: [projectId], permissions: all, decisions: true, sessionIds: [session] };
  const roaming: Principal = { actorId: "roaming", decisionSubject: "local-roaming", projectIds: [projectId], permissions: all, decisions: true };
  const notifier: Principal = { actorId: "notifier", projectIds: [projectId], permissions: all, decisions: true };
  let commandNow = () => new Date().toISOString();
  const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => commandNow() }, ids: { next: randomUUID },
    decisionRequestRecipients: [owner, agent, roaming], hasher: { hash: v => createHash("sha256").update(v).digest("hex") } });
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'decision delivery',now())", [projectId]);
  await seedFixtureRole(pool, projectId, roleId);
  const addSession = async (id: string, actor: string, state = "ready") => pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/decision-delivery','project','danger-full-access','never',$6,1,$4,$4,$5,$7,now(),now())`,
    [projectId, id, roleId, "thread-" + id, randomUUID(), state, actor]);
  await addSession(session, "agent");
  await addSession(leaderSession, "leader");
  const send = (who: Principal, command: Record<string, unknown>) => workflow.execute(who, { projectId, operationId: randomUUID(), ...command } as never);
  const posts: Array<{ to: string; content: string; messageId: string; operationId: string }> = [];
  const pump = (over: Partial<ConstructorParameters<typeof DecisionDeliveryPump>[0]> = {}) => new DecisionDeliveryPump({
    pool, canWrite: () => true, fallbackSession: async () => leaderSession,
    post: async (p, to, content, messageId, operationId) => {
      posts.push({ to, content, messageId, operationId });
      return postAttentionMessage(workflow, notifier, p, to, content, messageId, operationId);
    }, onError: error => { throw error; }, ...over });
  const messagesTo = async (id: string) => (await pool.query("SELECT message_id,content,state FROM session_message WHERE project_id=$1 AND session_id=$2 ORDER BY created_at", [projectId, id])).rows;
  const delivery = async (requestId: string) => (await pool.query("SELECT * FROM decision_request_delivery WHERE project_id=$1 AND request_id=$2", [projectId, requestId])).rows[0];
  const ask = async (who: Principal, extra: Record<string, unknown> = {}) => {
    const requestId = randomUUID();
    const created = await send(who, { type: "decision.request.create", requestId, requestedFrom: "owner", subject: "要不要发布这一页", question: "页面已经做好，要现在发布吗？",
      options: ["发布", "先不发"], ...extra });
    assert.equal(created.status, "applied", JSON.stringify(created));
    return requestId;
  };
  /** As a version that took a default for anything left it: open, with a time and a default, and not a routine matter. */
  const askedBefore = async (category: string | null, expiresAt: string, defaultAnswer: string, who = agent) => {
    const requestId = await ask(who, category ? { category } : {});
    await pool.query("UPDATE decision_request SET expires_at=$3,default_answer=$4 WHERE project_id=$1 AND request_id=$2", [projectId, requestId, expiresAt, defaultAnswer]);
    return requestId;
  };
  return { pool, workflow, projectId, roleId, session, leaderSession, owner, agent, roaming, notifier, send, pump, posts, messagesTo, delivery, ask, askedBefore, addSession,
    setClock: (fn: () => string) => { commandNow = fn; } };
}

test("the answer goes back to the Session that asked, once, and the Session reads it in its next Turn", async t => {
  const f = await fixture(t);
  // The Session is in the middle of a Turn (received by its business identity) when it raises the request.
  const mid = randomUUID(), proc = randomUUID();
  await f.pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner','做好这一页','processing',1,now(),now())`, [f.projectId, mid, randomUUID(), f.session]);
  await f.pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,read_only_policy_fingerprint,state,version,started_at,updated_at,native_turn_id)
    VALUES($1,$2,$3,$4,$5,'agent',$6,'running',1,now(),now(),'turn-asked')`, [f.projectId, proc, mid, f.session, randomUUID(), "a".repeat(64)]);

  // The agent's own identity is scoped to its Session: nothing in the command names it.
  const requestId = await f.ask(f.agent, { category: "outbound" });
  const raised = await readDecisionRequest(f.pool, f.projectId, f.owner, requestId);
  assert.equal(raised?.sessionId, f.session);
  assert.equal(raised?.turnId, "turn-asked");
  assert.equal(raised?.category, "outbound");
  assert.equal(raised?.delivery, null);
  const open = (await readDecisionsForMe(f.pool, f.projectId, f.owner, true)).items.find(item => item.id === requestId);
  assert.ok(open && open.kind === "decision_request" && open.sessionId === f.session && open.turnId === "turn-asked");

  // The owner answers once. No reason, no other message.
  const answered = await f.send(f.owner, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "发布" });
  assert.equal(answered.status, "applied", JSON.stringify(answered));
  assert.equal((await f.messagesTo(f.session)).length, 1, "only the earlier message so far");

  const pump = f.pump();
  await pump.tick();
  const messages = (await f.messagesTo(f.session)).filter(m => m.content.includes(requestId));
  assert.equal(messages.length, 1);
  const text = messages[0]!.content;
  for (const part of [requestId, "要不要发布这一页", "页面已经做好，要现在发布吗？", "答案：发布", "没有写理由", "答复人：owner", "答复时间："])
    assert.ok(text.includes(part), `message says ${part}: ${text}`);
  assert.equal(messages[0]!.state, "queued");

  // Told once: not again by the same pump, nor by a fresh one after a restart.
  await pump.tick();
  await f.pump().tick();
  assert.equal((await f.messagesTo(f.session)).filter(m => m.content.includes(requestId)).length, 1);

  const afterTell = await readDecisionRequest(f.pool, f.projectId, f.owner, requestId);
  assert.equal(afterTell?.state, "answered");
  assert.equal(afterTell?.answerReason, null);
  assert.equal(afterTell?.delivery?.state, "posted");
  assert.equal(afterTell?.delivery?.reachedOrigin, true);
  assert.ok(afterTell?.delivery?.deliveredAt);
  assert.equal(afterTell?.delivery?.readAt, null, "not read until the Session starts the Turn that handles the message");

  // The Session's message pump takes the message as an ordinary queued one and starts its next Turn.
  await f.pool.query("UPDATE session_message_processing SET state='completed',version=version+1,updated_at=now() WHERE project_id=$1 AND processing_id=$2", [f.projectId, proc]);
  await f.pool.query("UPDATE session_message SET state='replied',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2", [f.projectId, mid]);
  const service = new SessionMessageService({ uow: new PostgresUnitOfWork(f.pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    grantFor: async (message, session) => ({ enabled: true, projectId: f.projectId, sessionId: session.id, senderActorId: message.senderActorId,
      receiverRoleId: session.roleId, receiverActorId: "agent", cwd: session.cwd }) });
  const inputs: string[] = [];
  const messagePump = new SessionMessagePump({ service, projects: async () => [f.projectId], canWrite: () => true, pollIntervalMs: 1000, canStart: async () => true,
    runtime: () => ({ isReady: () => true, registerBinding: async () => {},
      qualifyConversationThread: async () => ({ available: true, reason: "ready", fingerprint: "b".repeat(64) }),
      startConversationTurn: async (_binding, input) => { inputs.push(input); return { id: "turn-next", status: "inProgress", completedAtUtc: null }; },
      listTurns: async () => ({ data: [], nextCursor: null }), listItems: async () => ({ data: [], nextCursor: null }) } as never),
    onError: error => { throw error; } });
  await messagePump.tick();
  assert.equal(inputs.length, 1, "the Session starts a Turn by itself");
  assert.ok(inputs[0]!.includes("答案：发布") && inputs[0]!.includes(requestId), "and the Turn's input carries the answer");
  const read = await readDecisionRequest(f.pool, f.projectId, f.owner, requestId);
  assert.ok(read?.delivery?.readAt, "readAt is when that Turn started");
  const listed = (await readDecisionsForMe(f.pool, f.projectId, f.owner, true));
  assert.equal(listed.items.some(item => item.id === requestId), false);
  assert.equal(listed.recentlyAnswered?.[0]?.id, requestId);
  assert.ok(listed.recentlyAnswered?.[0]?.delivery?.readAt);
});

test("an unknown outcome retries the same operation: the Session is told once", async t => {
  const f = await fixture(t);
  const requestId = await f.ask(f.agent);
  await f.send(f.owner, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "先不发", reason: "还有一处没改" });
  let lost = true;
  const flaky = f.pump({ post: async (p, to, content, messageId, operationId) => {
    f.posts.push({ to, content, messageId, operationId });
    const result = await postAttentionMessage(f.workflow, { actorId: "notifier", projectIds: [f.projectId], permissions: ["task", "document", "session", "management"], decisions: true }, p, to, content, messageId, operationId);
    if (lost) { lost = false; throw new Error("lost acknowledgement"); }
    return result;
  }, onError: () => {} });
  await flaky.tick();
  assert.equal((await f.delivery(requestId)).state, "pending");
  await f.pool.query("UPDATE decision_request_delivery SET attempted_at=now()-interval '1 minute' WHERE project_id=$1 AND request_id=$2", [f.projectId, requestId]);
  await flaky.tick();
  assert.equal((await f.delivery(requestId)).state, "posted");
  assert.equal(f.posts.length, 2);
  assert.deepEqual([f.posts[0]!.messageId, f.posts[0]!.operationId], [f.posts[1]!.messageId, f.posts[1]!.operationId]);
  const messages = (await f.messagesTo(f.session)).filter(m => m.content.includes(requestId));
  assert.equal(messages.length, 1);
  assert.ok(messages[0]!.content.includes("理由：还有一处没改"));
});

test("a request whose Session is closed goes to its successor, else to the Leader, and says it did not reach the original", async t => {
  const f = await fixture(t);
  const successor = randomUUID();
  const first = await f.ask(f.agent);
  const second = await f.ask(f.agent);
  await f.pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE project_id=$1 AND session_id=$2", [f.projectId, f.session]);
  await f.addSession(successor, "agent");
  await f.send(f.owner, { type: "decision.request.answer", requestId: first, expectedVersion: 1, answer: "发布" });
  await f.pump().tick();
  assert.equal((await f.messagesTo(successor)).filter(m => m.content.includes(first)).length, 1);
  const viaSuccessor = await readDecisionRequest(f.pool, f.projectId, f.owner, first);
  assert.deepEqual([viaSuccessor?.delivery?.state, viaSuccessor?.delivery?.targetSessionId, viaSuccessor?.delivery?.reachedOrigin], ["posted", successor, false]);
  assert.ok((await f.messagesTo(successor)).find(m => m.content.includes(first))!.content.includes("已经关闭"));
  await f.pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE project_id=$1 AND session_id=$2", [f.projectId, successor]);
  await f.send(f.owner, { type: "decision.request.answer", requestId: second, expectedVersion: 1, answer: "先不发" });
  await f.pump().tick();
  const viaLeader = await readDecisionRequest(f.pool, f.projectId, f.owner, second);
  assert.deepEqual([viaLeader?.delivery?.state, viaLeader?.delivery?.targetSessionId, viaLeader?.delivery?.reachedOrigin], ["posted", f.leaderSession, false]);
});

test("a definite refusal is recorded with its reason and tried again with a new operation", async t => {
  const f = await fixture(t);
  const requestId = await f.ask(f.agent);
  await f.send(f.owner, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "发布" });
  const refusing = f.pump({ post: async (p, to, content, messageId, operationId) => {
    f.posts.push({ to, content, messageId, operationId });
    return { ok: false, reason: "MESSAGE_POST_REJECTED:FORBIDDEN", definitelyRejected: true };
  } });
  await refusing.tick();
  const row = await f.delivery(requestId);
  assert.equal(row.state, "blocked");
  assert.equal(row.reason, "MESSAGE_POST_REJECTED:FORBIDDEN");
  await f.pool.query("UPDATE decision_request_delivery SET attempted_at=now()-interval '2 minutes' WHERE project_id=$1 AND request_id=$2", [f.projectId, requestId]);
  await f.pump().tick();
  assert.equal((await f.delivery(requestId)).state, "posted");
  assert.notEqual(f.posts[0]!.operationId, (await f.delivery(requestId)).operation_id);
});

test("no answer to a routine matter by the time: the request closes by its default, leaves the waiting list, and the Session is told", async t => {
  const f = await fixture(t);
  const soon = new Date(Date.now() + 2 * 60_000).toISOString();
  const requestId = await f.ask(f.agent, { expiresAt: soon, defaultAnswer: "先不发", category: "routine" });
  assert.ok((await readDecisionsForMe(f.pool, f.projectId, f.owner, true)).items.some(item => item.id === requestId));
  // Not yet due: nothing happens.
  await f.pump().tick();
  assert.equal((await readDecisionRequest(f.pool, f.projectId, f.owner, requestId))?.state, "open");
  // Time passes.
  const later = () => new Date(Date.now() + 3 * 60_000);
  f.setClock(() => later().toISOString());
  const refused = await f.send(f.owner, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "发布" });
  assert.equal(refused.status === "rejected" && refused.code, "DECISION_EXPIRED");
  await f.pump({ now: later }).tick();
  const closed = await readDecisionRequest(f.pool, f.projectId, f.owner, requestId);
  assert.equal(closed?.state, "expired");
  assert.equal(closed?.expiryNote, "按默认：先不发");
  assert.equal(closed?.delivery?.kind, "expired");
  assert.equal(closed?.delivery?.state, "posted");
  const text = (await f.messagesTo(f.session)).find(m => m.content.includes(requestId))!.content;
  assert.ok(text.includes("没等到答复") && text.includes("按默认：先不发"), text);
  const listed = await readDecisionsForMe(f.pool, f.projectId, f.owner, true);
  assert.equal(listed.items.some(item => item.id === requestId), false, "it no longer waits");
  assert.equal(listed.recentlyExpired?.[0]?.id, requestId);
  assert.deepEqual([listed.recentlyExpired?.[0]?.defaultAnswer, listed.recentlyExpired?.[0]?.answer], ["先不发", "先不发"]);
});

const NOT_TO_DO = "没人答，不要做；还要办就重新问";
test("no answer to anything else by the time, asked before this was refused: nothing is done by default, and the Session and the page say so", async t => {
  const f = await fixture(t), soon = new Date(Date.now() + 2 * 60_000).toISOString(), later = () => new Date(Date.now() + 3 * 60_000);
  for (const category of ["spend", "outbound", "irreversible", null]) {
    const requestId = await f.askedBefore(category, soon, "今晚就发");
    f.setClock(() => later().toISOString());
    const late = await f.send(f.owner, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "发布" });
    assert.ok(late.status === "rejected" && late.code === "DECISION_EXPIRED" && !/default applies/.test(late.message ?? ""), JSON.stringify(late));
    await f.pump({ now: later }).tick(); f.setClock(() => new Date().toISOString());
    const text = (await f.messagesTo(f.session)).find(m => m.content.includes(requestId))!.content;
    assert.ok(text.includes(NOT_TO_DO) && !text.includes("按默认") && !text.includes("今晚就发"), `${category}: ${text}`);
    const closed = await readDecisionRequest(f.pool, f.projectId, f.owner, requestId);
    assert.deepEqual([closed?.state, closed?.expiryNote, closed?.answer, closed?.delivery?.state], ["expired", NOT_TO_DO, null, "posted"], `${category}`);
    assert.equal(closed?.defaultAnswer, "今晚就发", "what was asked stays as it was asked");
    const listed = (await readDecisionsForMe(f.pool, f.projectId, f.owner, true)).recentlyExpired?.find(item => item.id === requestId);
    assert.deepEqual([listed?.expiryNote, listed?.answer], [NOT_TO_DO, null], `${category}`);
  }
  // Nobody to tell, and the page still does not say that the default stands.
  const alone = await f.askedBefore("spend", soon, "今晚就发", f.roaming); await f.pump({ now: later }).tick();
  assert.deepEqual([(await f.delivery(alone)).state, (await readDecisionRequest(f.pool, f.projectId, f.owner, alone))?.expiryNote], ["skipped", NOT_TO_DO]);
});

test("out of time before the upgrade: a Session not told yet is told not to do it, and what one was already told stays on the record", async t => {
  const f = await fixture(t), past = new Date(Date.now() - 60_000).toISOString(), old = "按默认：今晚就发";
  const asked = async (category: string | null) => f.askedBefore(category, past, "今晚就发");
  const [untold, unmarked, refused, told, lost] = [await asked("spend"), await asked(null), await asked("outbound"), await asked("spend"), await asked("spend")];
  await f.pool.query("UPDATE decision_request SET state='expired',expired_at=now(),expiry_note=$2 WHERE project_id=$1", [f.projectId, old]);
  const row = (id: string, state: string) => f.pool.query(`INSERT INTO decision_request_delivery(project_id,request_id,kind,state,target_session_id,origin_reached,delivered_at)
    VALUES($1,$2,'expired',$3,$4,$5,$6)`, [f.projectId, id, state, ...state === "posted" ? [f.session, true, new Date()] : [null, null, null]]);
  for (const id of [untold, unmarked, lost]) await row(id, "pending");
  await row(refused, "blocked"); await row(told, "posted");
  // This one got there, and the service stopped before it wrote that down: the same operation is tried again, and cannot say anything else.
  const mine = await f.delivery(lost), job = (await dueDecisionDeliveries(f.pool, 20)).find(item => item.requestId === lost)!;
  assert.deepEqual(await postAttentionMessage(f.workflow, f.notifier, f.projectId, f.session, decisionMessageText(job, true), mine.message_id, mine.operation_id), { ok: true });
  const read = async (id: string) => (await readDecisionRequest(f.pool, f.projectId, f.owner, id))!;
  const versions = async () => Promise.all([untold, unmarked, refused].map(async id => (await read(id)).version));
  // Changed in the first round, and not again while it cannot be told.
  const away = f.pump({ post: async () => ({ ok: false, reason: "the Session cannot be reached" }) });
  await away.tick(); const before = await versions(); await away.tick();
  assert.deepEqual(await versions(), before, "changed once, not on every round");
  await f.pool.query("UPDATE decision_request_delivery SET attempted_at=attempted_at-interval '1 hour' WHERE project_id=$1 AND state<>'posted'", [f.projectId]);
  await f.pump().tick(); await f.pump().tick();
  for (const id of [untold, unmarked, refused, lost]) {
    const words = (await f.messagesTo(f.session)).filter(message => message.content.includes(id)), was = id === lost;
    assert.deepEqual([words.length, words[0]?.content.includes(NOT_TO_DO), words[0]?.content.includes(old)], [1, !was, was], id);
    assert.deepEqual([(await read(id)).expiryNote, (await read(id)).delivery?.state], [was ? old : NOT_TO_DO, "posted"]);
  }
  assert.equal((await read(told)).expiryNote, old); assert.equal((await f.messagesTo(f.session)).some(message => message.content.includes(told)), false);
});

test("only a routine matter may be settled by nobody answering: anything else with a default is refused, and nothing is asked", async t => {
  const f = await fixture(t), expiresAt = new Date(Date.now() + 3_600_000).toISOString(), defaultAnswer = "先不发";
  const create = async (extra: Record<string, unknown>) => { const requestId = randomUUID(); return { requestId, ...await f.send(f.agent, { type: "decision.request.create", requestId, requestedFrom: "owner",
    subject: "s", question: "q", options: ["发布", "先不发"], ...extra }) as { status: string; code?: string; message?: string } }; };
  for (const category of ["spend", "outbound", "irreversible", undefined]) for (const extra of [{ expiresAt, defaultAnswer }, { expiresAt }, { defaultAnswer }]) {
    const refused = await create({ category, ...extra });
    assert.deepEqual([refused.status, refused.code], ["rejected", "DEFAULT_ONLY_FOR_ROUTINE"], `${category}`); assert.match(refused.message ?? "", /去掉/);
    assert.equal(await readDecisionRequest(f.pool, f.projectId, f.owner, refused.requestId), null);
    // Without the default the same matter is asked, and waits.
    const asked = await create({ category }); assert.equal(asked.status, "applied"); assert.equal((await readDecisionRequest(f.pool, f.projectId, f.owner, asked.requestId))?.expiresAt, null);
  }
  assert.equal((await create({ category: "routine", expiresAt, defaultAnswer })).status, "applied");
  assert.equal((await create({ category: "routine", question: "付 PHP 1,234 吗", expiresAt, defaultAnswer })).code, "ROUTINE_MENTIONS_MONEY");
});

test("the expiry pair and the default are validated when the request is made", async t => {
  const f = await fixture(t);
  const bad = async (extra: Record<string, unknown>) => (await f.send(f.agent, { type: "decision.request.create", requestId: randomUUID(), requestedFrom: "owner",
    subject: "s", question: "q", options: ["发布", "先不发"], category: "routine", ...extra })) as { status: string; code?: string };
  const future = new Date(Date.now() + 3_600_000).toISOString();
  assert.equal((await bad({ expiresAt: future })).code, "INVALID_COMMAND");
  assert.equal((await bad({ defaultAnswer: "先不发" })).code, "INVALID_COMMAND");
  assert.equal((await bad({ expiresAt: future, defaultAnswer: "随便" })).code, "INVALID_COMMAND");
  assert.equal((await bad({ expiresAt: new Date(Date.now() - 1000).toISOString(), defaultAnswer: "先不发" })).code, "INVALID_COMMAND");
  assert.equal((await bad({ expiresAt: "tomorrow", defaultAnswer: "先不发" })).code, "INVALID_COMMAND", "not an ISO date-time");
  assert.equal((await bad({ expiresAt: future.slice(0, 19), defaultAnswer: "先不发" })).code, "INVALID_COMMAND", "no offset");
  assert.equal((await bad({ sessionId: randomUUID() })).code, "FORBIDDEN", "a Session outside the caller's scope");
});

test("a request with no Session behind it is not delivered anywhere, and says why", async t => {
  const f = await fixture(t);
  const requestId = await f.ask(f.roaming);
  assert.equal((await readDecisionRequest(f.pool, f.projectId, f.owner, requestId))?.sessionId, null);
  await f.send(f.owner, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "发布" });
  await f.pump().tick();
  const row = await f.delivery(requestId);
  assert.deepEqual([row.state, row.reason], ["skipped", "NO_ORIGIN_SESSION"]);
  assert.equal(f.posts.length, 0);
});

test("requests answered before the upgrade are not delivered afterwards", async t => {
  const f = await fixture(t);
  const requestId = await f.ask(f.agent);
  await f.send(f.owner, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "发布" });
  // Rebuild the state of an instance upgraded after this was answered: the migration marks such rows as skipped.
  await f.pool.query("DELETE FROM decision_request_delivery WHERE project_id=$1", [f.projectId]);
  await f.pool.query(`INSERT INTO decision_request_delivery(project_id,request_id,kind,state,reason) VALUES($1,$2,'answered','skipped','BEFORE_DELIVERY_EXISTED')`, [f.projectId, requestId]);
  await f.pump().tick();
  assert.equal(f.posts.length, 0);
});

test("upgrading from 156 skips the requests already answered and keeps the rest answerable", async t => {
  const schema = "decision_upgrade_" + randomUUID().replaceAll("-", "").slice(0, 16);
  const migrationsDir = resolve("packages/adapter-postgres/migrations");
  const names = (await readdir(migrationsDir)).filter(name => /^\d{3}_.*\.mjs$/.test(name)).sort();
  await runner({ databaseUrl: url, dir: migrationsDir, schema, createSchema: true, createMigrationsSchema: true, migrationsTable: "pgmigrations",
    direction: "up", count: names.filter(name => Number(name.slice(0, 3)) <= 156).length, log: () => {} });
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    const admin = new pg.Pool({ connectionString: url });
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const projectId = randomUUID(), answered = randomUUID(), open = randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'old',now())", [projectId]);
  for (const [id, state] of [[answered, "answered"], [open, "open"]])
    await pool.query(`INSERT INTO decision_request(project_id,request_id,requested_by,requested_from,subject,question,options,state,answer,answer_reason,answered_by,answered_at,version,created_at,updated_at,recipient_subjects)
      VALUES($1,$2,'a','b','s','q','[]',$3,$4,'未填写理由',$5,$6,1,now(),now(),ARRAY['x'])`, [projectId, id, state, state === "answered" ? "yes" : null, state === "answered" ? "b" : null, state === "answered" ? new Date() : null]);
  await migrate(url, schema);
  const rows = (await pool.query("SELECT request_id,state,reason FROM decision_request_delivery WHERE project_id=$1", [projectId])).rows;
  assert.deepEqual(rows, [{ request_id: answered, state: "skipped", reason: "BEFORE_DELIVERY_EXISTED" }]);
  const old = (await pool.query("SELECT session_id,expires_at,category,answer_reason FROM decision_request WHERE project_id=$1 AND request_id=$2", [projectId, answered])).rows[0];
  assert.deepEqual([old.session_id, old.expires_at, old.category, old.answer_reason], [null, null, null, "未填写理由"], "old answers keep their text");
});
