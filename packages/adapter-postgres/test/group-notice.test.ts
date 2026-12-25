// One notice to several groups (migration 205, PgGroupNotices): once per operation, a delivery per group, what became of each copy.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/index.ts";
import { GroupNoticeConflict, PgGroupNotices } from "../src/group-notice.ts";
import { outboundTextHash } from "../src/group-harness.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_notice_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const p = randomUUID(), sessions = [randomUUID(), randomUUID(), randomUUID()], groups = [randomUUID(), randomUUID(), randomUUID()];
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 24, 3, 0) + minutes * 60_000).toISOString();
const notices = new PgGroupNotices(pool, p);

async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica"); await c.query(sql, values); await c.query("COMMIT"); }
  catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
before(async () => {
  await migrate(url!, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Fixture',$2)", [p, at(0)]);
  for (const [i, session] of sessions.entries()) {
    await asReplica(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,'assistant','/tmp','project','danger-full-access','never','ready',1,$3,$3,$4,'agent',$5,$5)`, [p, session, randomUUID(), randomUUID(), at(0)]);
    await asReplica(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,
      reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at) VALUES($1,$2,'wechat','wx',$3,$4,'group','agency','leader',$5,'doorbell',30,$6,'leader','leader',1,$7,$7)`,
      [p, groups[i], `g-${i}@chatroom`, `${i + 1} 号群`, session, i === 2 ? "retired" : "active", at(0)]);
  }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await c.end(); }
});

test("a notice is written once per operation, to groups on the roster; the same operation with other words or groups is refused", async () => {
  const operationId = randomUUID(), noticeId = randomUUID();
  const notice = await notices.create({ noticeId, operationId, authorActorId: "leader", text: " 明天 10 点停机维护半小时 ", groupIds: [groups[1]!, groups[0]!, groups[0]!], at: at(1) });
  assert.deepEqual([notice.text, notice.deliveries.map(d => d.groupId).sort()], ["明天 10 点停机维护半小时", [groups[0]!, groups[1]!].sort()], "trimmed; each group once");
  assert.equal((await notices.create({ noticeId, operationId, authorActorId: "leader", text: "明天 10 点停机维护半小时", groupIds: [groups[0]!, groups[1]!], at: at(2) })).createdAt, at(1),
    "the same operation again returns the notice it made");
  await assert.rejects(notices.create({ noticeId, operationId, authorActorId: "leader", text: "别的话", groupIds: [groups[0]!, groups[1]!], at: at(2) }),
    (e: GroupNoticeConflict) => e.code === "NOTICE_OPERATION_CONFLICT");
  await assert.rejects(notices.create({ noticeId: randomUUID(), operationId: randomUUID(), authorActorId: "leader", text: "x", groupIds: [groups[2]!], at: at(2) }),
    (e: GroupNoticeConflict) => e.code === "GROUP_NOT_FOUND", "a retired group");
  await assert.rejects(pool.query("UPDATE group_notice SET text='改了' WHERE project_id=$1", [p]), /immutable/);
});

test("what became of each copy: waiting (ready first), delivered, handled, refused and delivered again, sent into the group", async () => {
  const noticeId = randomUUID();
  await notices.create({ noticeId, operationId: randomUUID(), authorActorId: "leader", text: "本周五下午系统升级", groupIds: [groups[0]!, groups[1]!], at: at(10) });
  await asReplica(`UPDATE runtime_session SET state='unknown' WHERE project_id=$1 AND session_id=$2`, [p, sessions[0]]);
  let waiting = (await notices.waiting()).filter(w => w.noticeId === noticeId);
  assert.deepEqual(waiting.map(w => [w.groupId, w.ready, w.currentSessionId]), [[groups[1]!, true, sessions[1]!], [groups[0]!, false, sessions[0]!]], "the ready one first");
  const [toB] = waiting;
  await notices.markPosted(noticeId, groups[1]!, sessions[1]!, at(11));
  // The assistant's Session handled the message: its Turn replied.
  await asReplica(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'leader','x','replied',1,$5,$5)`, [p, toB!.messageId, randomUUID(), sessions[1], at(11)]);
  // It relayed the notice through the gate.
  const outbound = randomUUID();
  await asReplica(`INSERT INTO group_outbound(project_id,outbound_id,group_id,session_id,text,text_hash,kind,verdict,rules,findings,with_result,is_question,actor_id,created_at,send_state,sent_at,version)
    VALUES($1,$2,$3,$4,'本周五下午系统升级',$6,'message','pass','{}','[]',false,false,'assistant',$5,'sent',$5,1)`, [p, outbound, groups[1], sessions[1], at(12), outboundTextHash("本周五下午系统升级")]);
  assert.equal(await notices.recordRelay(noticeId, groups[1]!, outbound, at(12)), true);
  assert.equal(await notices.recordRelay(noticeId, groups[2]!, randomUUID(), at(12)), false, "not written to that group");
  // Group A refused for good, then delivered again: the same message id, a new operation.
  await notices.markRefused(noticeId, groups[0]!, "MESSAGE_POST_REJECTED:FORBIDDEN", at(13));
  assert.equal((await notices.waiting()).some(w => w.noticeId === noticeId), false);
  assert.equal(await notices.retry(noticeId, groups[1]!), false, "nothing refused there: it is delivered");
  assert.equal(await notices.retry(noticeId, groups[0]!), true);
  waiting = (await notices.waiting()).filter(w => w.noticeId === noticeId);
  assert.deepEqual(waiting.map(w => [w.groupId, w.attempts]), [[groups[0]!, 1]]);
  const notice = (await notices.notice(noticeId))!;
  const b = notice.deliveries.find(d => d.groupId === groups[1])!, a = notice.deliveries.find(d => d.groupId === groups[0])!;
  assert.deepEqual([b.deliveredAt, b.handled, b.sessionId, b.relayed.map(r => r.outboundId)], [at(11), true, sessions[1], [outbound]]);
  assert.deepEqual([a.deliveredAt, a.handled, a.refusal, a.attempts], [null, false, null, 1]);
  // Unexpected errors are this copy's own: given up after five.
  for (let n = 1; n <= 4; n++) assert.equal(await notices.countFailure(noticeId, groups[0]!, "ERROR:X", at(14)), false);
  assert.equal(await notices.countFailure(noticeId, groups[0]!, "ERROR:X", at(14)), true);
  assert.equal((await notices.waiting()).some(w => w.noticeId === noticeId), false, "given up: no longer waiting");
  assert.ok((await PgGroupNotices.projectsWaiting(pool)).includes(p), "the first notice's copies still wait: the project is listed");
});

test("a relay the gate stopped is shown as stopped, with its reason, and is not in the group; a copy left on an old Session goes again; refusals wait to be told once", async () => {
  const noticeId = randomUUID();
  await notices.create({ noticeId, operationId: randomUUID(), authorActorId: "leader", text: "下周一起换新的出卡流程", groupIds: [groups[0]!, groups[1]!], at: at(20) });
  const [toA] = (await notices.waiting()).filter(w => w.noticeId === noticeId && w.groupId === groups[0]);
  // A was posted to its Session and its answer lost: the message is there.
  await asReplica(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'leader','x','queued',1,$5,$5)`, [p, toA!.messageId, randomUUID(), sessions[0], at(21)]);
  assert.equal(await notices.postedTo(toA!.messageId), sessions[0]);
  await notices.markPosted(noticeId, groups[0]!, sessions[0]!, at(21));
  // The assistant sent it to the gate twice: stopped once, then let through and sent.
  const stopped = randomUUID(), sent = randomUUID();
  for (const [id, verdict, state] of [[stopped, "blocked", null], [sent, "pass", "sent"]] as const) {
    await asReplica(`INSERT INTO group_outbound(project_id,outbound_id,group_id,session_id,text,text_hash,kind,verdict,rules,findings,with_result,is_question,actor_id,created_at,send_state,sent_at,version)
      VALUES($1,$2,$3,$4,'下周一起换新的出卡流程',$5,'message',$6,$7,$8,false,false,'assistant',$9,$10,$11,1)`, [p, id, groups[0], sessions[0], outboundTextHash("下周一起换新的出卡流程"),
      verdict, verdict === "blocked" ? "{repeat}" : "{}", JSON.stringify(verdict === "blocked" ? [{ rule: "repeat", message: "跟最近发过的一条几乎一样" }] : []), at(22), state, state ? at(22) : null]);
    await notices.recordRelay(noticeId, groups[0]!, id, at(22));
  }
  let a = (await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[0])!;
  assert.deepEqual(a.relayed.map(r => [r.verdict, r.blockedBecause, r.sendState]), [["blocked", "跟最近发过的一条几乎一样", null], ["pass", null, "sent"]]);
  assert.equal(a.inGroup, true, "the second one reached the group");
  // B's assistant relayed it and its send result never came back: maybe in the group, not known to be.
  const cut = randomUUID();
  await asReplica(`INSERT INTO group_outbound(project_id,outbound_id,group_id,session_id,text,text_hash,kind,verdict,rules,findings,with_result,is_question,actor_id,created_at,send_state,sent_at,version)
    VALUES($1,$2,$3,$4,'下周一起换新的出卡流程',$5,'message','pass','{}','[]',false,false,'assistant',$6,'pending',NULL,1)`, [p, cut, groups[1], sessions[1], outboundTextHash("下周一起换新的出卡流程"), at(22)]);
  await notices.recordRelay(noticeId, groups[1]!, cut, at(22));
  const b = (await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[1])!;
  assert.deepEqual([b.inGroup, b.mayBeInGroup, (await notices.copy(noticeId, groups[1]!))!.mayBeInGroup], [false, true, true]);
  // The group moves to another Session before its assistant handled the copy: only noted, once, and waiting to be told; nothing goes again.
  await asReplica(`UPDATE message_group SET session_id=$3 WHERE project_id=$1 AND group_id=$2`, [p, groups[0], sessions[2]]);
  assert.ok((await PgGroupNotices.projectsWaiting(pool)).includes(p), "a copy left on an old Session brings its project round");
  assert.equal(await notices.noteLeftUnhandled(at(23)), 1);
  assert.equal(await notices.noteLeftUnhandled(at(24)), 0, "once");
  a = (await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[0])!;
  assert.deepEqual([a.deliveredAt != null, a.leftUnhandled != null, a.messageId], [true, true, toA!.messageId], "still the old copy");
  assert.ok(!(await notices.waiting()).some(w => w.noticeId === noticeId && w.groupId === groups[0]), "not posted again on its own");
  assert.ok((await notices.untold()).some(u => u.noticeId === noticeId && u.groupId === groups[0] && u.refusal === null && u.leftUnhandled));
  // The old Session handles it after all: no longer left unhandled, and the Leader is not told.
  const setState = (state: string) => asReplica(`UPDATE session_message SET state=$3 WHERE project_id=$1 AND message_id=$2`, [p, toA!.messageId, state]);
  await setState("replied");
  assert.ok((await PgGroupNotices.projectsWaiting(pool)).includes(p), "a note to clear brings its project round");
  assert.equal(await notices.noteLeftUnhandled(at(24)), 0);
  assert.equal((await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[0])!.leftUnhandled, null);
  assert.ok(!(await notices.untold()).some(u => u.noticeId === noticeId && u.groupId === groups[0]));
  await setState("queued");
  assert.equal(await notices.noteLeftUnhandled(at(24)), 1, "unhandled again (test only): noted again");
  // The Leader posts it again: what it meets, then a new message id, the earlier copy kept with its state.
  const copy = (await notices.copy(noticeId, groups[0]!))!;
  assert.deepEqual([copy.messageState, copy.sessionId, copy.inGroup], ["queued", sessions[0], true]);
  const next = randomUUID();
  assert.equal(await notices.repost(noticeId, groups[0]!, randomUUID(), next, "cancelled", at(25)), false, "only from the copy looked at");
  assert.equal(await notices.repost(noticeId, groups[0]!, toA!.messageId, next, "cancelled", at(25)), true);
  a = (await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[0])!;
  assert.deepEqual([a.messageId, a.deliveredAt, a.leftUnhandled, a.earlier.map(e => [e.messageId, e.sessionId, e.state])], [next, null, null, [[toA!.messageId, sessions[0], "cancelled"]]]);
  assert.ok((await notices.waiting()).some(w => w.noticeId === noticeId && w.groupId === groups[0] && w.currentSessionId === sessions[2]));
  await asReplica(`UPDATE message_group SET session_id=$3 WHERE project_id=$1 AND group_id=$2`, [p, groups[0], sessions[0]]);
  // B is refused for good: waiting to be told, once.
  await notices.markRefused(noticeId, groups[1]!, "MESSAGE_POST_REJECTED:FORBIDDEN", at(23));
  assert.ok((await notices.untold()).some(u => u.noticeId === noticeId && u.groupId === groups[1] && u.refusal === "MESSAGE_POST_REJECTED:FORBIDDEN"));
  await notices.markTold(noticeId, groups[1]!, at(24));
  assert.ok(!(await notices.untold()).some(u => u.noticeId === noticeId && u.groupId === groups[1]));
  assert.equal((await notices.notice(noticeId))!.deliveries.find(d => d.groupId === groups[1])!.told, true);
  // Retried and refused again: told again, as a new telling.
  assert.equal(await notices.retry(noticeId, groups[1]!), true);
  await notices.markRefused(noticeId, groups[1]!, "MESSAGE_POST_REJECTED:FORBIDDEN", at(26));
  const again = (await notices.untold()).find(u => u.noticeId === noticeId && u.groupId === groups[1])!;
  assert.deepEqual([again.toldCount, again.toldTries], [1, 0]);
  await notices.countToldTry(noticeId, groups[1]!);
  assert.equal((await notices.untold()).find(u => u.noticeId === noticeId && u.groupId === groups[1])!.toldTries, 1, "a Leader Session not ready: tried again later");
  // Retried meanwhile and refused again: the tries are not counted from zero again, so no try reuses an earlier operation.
  assert.equal(await notices.retry(noticeId, groups[1]!), true);
  await notices.markRefused(noticeId, groups[1]!, "MESSAGE_POST_REJECTED:FORBIDDEN", at(27));
  assert.deepEqual((({ toldCount, toldTries }) => [toldCount, toldTries])((await notices.untold()).find(u => u.noticeId === noticeId && u.groupId === groups[1])!), [1, 1]);
});
