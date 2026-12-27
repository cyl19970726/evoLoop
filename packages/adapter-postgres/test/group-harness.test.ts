// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { cursorAfter, PgGroupHarness, PgGroupLedger, PgGroupOrders, PgGroupOutbound, PgGroupTakeovers, problemCardTaskId, takeoverId, takeoverPracticeId, type PlatformRejection, type UnobservedGroupTurn } from "../src/group-harness.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_harness_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });
const p = randomUUID();
const leader: Principal = { actorId: "leader", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const sessions = [randomUUID(), randomUUID(), randomUUID()];
const groups = [randomUUID(), randomUUID(), randomUUID()];
const store = new PgGroupHarness(pool, p);

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Harness" });
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
    for (const sessionId of sessions) await c.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`, [p, sessionId, randomUUID(), `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  for (const [i, groupId] of groups.entries()) {
    const result = await workflow.execute(leader, { type: "message.group.register", projectId: p, operationId: randomUUID(), groupId, provider: "wechat", connectionId: "wx",
      conversationId: `group-${i}@chatroom`, label: `群 ${i}`, audience: "agency", ownerActorId: "leader", sessionId: sessions[i]!, wake: "doorbell" } as never);
    assert.equal(result.status, "applied", JSON.stringify(result));
  }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

/** A fixture write that skips foreign keys and triggers (a Task row without its revision). */
async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, values);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
/** A settled ordinary message Turn of one group assistant. */
async function settledTurn(sessionIndex: number, state: "completed" | "failed" | "running" = "completed", minutesAgo = 5): Promise<string> {
  const messageId = randomUUID(), turnId = `turn-${randomUUID()}`, at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  await asReplica(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'wechat-doorbell','新消息',$5,1,$6,$6)`, [p, messageId, randomUUID(), sessions[sessionIndex], state === "running" ? "processing" : "replied", at]);
  await asReplica(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,
    read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'assistant',$6,$7,$8,1,$9,$9)`,
    [p, randomUUID(), messageId, sessions[sessionIndex], randomUUID(), state, turnId, "a".repeat(64), at]);
  return turnId;
}
const turnOf = async (turnId: string): Promise<UnobservedGroupTurn> => {
  const turn = (await store.unobservedTurns(72, 100)).find(t => t.turnId === turnId);
  assert.ok(turn, `turn ${turnId} is waiting for observation`);
  return turn;
};
const reject = (code: string, orderRef: string | null = null): PlatformRejection => ({ code, orderRef, accountRef: null, operation: "order.markFailed", httpStatus: 403, source: "envelope" });
const observe = (turn: UnobservedGroupTurn, rejections: PlatformRejection[], threshold = 2) =>
  store.recordObservation({ turn, readState: "read", itemCount: 7, platformResults: rejections.length, rejections, observedAt: new Date().toISOString() }, threshold);

test("only settled Turns of rostered groups are waiting, and each is observed once", async () => {
  const done = await settledTurn(0), running = await settledTurn(0, "running");
  const waiting = await store.unobservedTurns(72, 100);
  assert.ok(waiting.some(t => t.turnId === done && t.groupId === groups[0]));
  assert.equal(waiting.find(t => t.turnId === done)!.conversationId, "group-0@chatroom", "the group's own conversation comes with its Turn");
  assert.ok(!waiting.some(t => t.turnId === running), "a Turn still running is not observed");
  const turn = await turnOf(done);
  assert.equal(await observe(turn, []), true);
  assert.equal(await observe(turn, [reject("SOME_CODE")]), false, "a second observation of the same Turn writes nothing");
  assert.ok(!(await store.unobservedTurns(72, 100)).some(t => t.turnId === done));
  assert.equal(await store.card("SOME_CODE"), null, "the ignored second observation counted nothing");
  const old = await settledTurn(0, "completed", 60 * 80);
  assert.ok(!(await store.unobservedTurns(72, 100)).some(t => t.turnId === old), "outside the look-back window");
});

test("a retry loop in one Turn is one occurrence; the second Turn makes the card ask for its Task, across groups", async () => {
  const first = await turnOf(await settledTurn(0));
  await observe(first, [reject("FORBIDDEN_MARK_FAILED", "A-1"), reject("FORBIDDEN_MARK_FAILED", "A-1"), reject("FORBIDDEN_MARK_FAILED", "A-1")]);
  let card = await store.card("FORBIDDEN_MARK_FAILED");
  assert.deepEqual({ state: card?.state, occurrences: card?.occurrences, taskId: card?.taskId }, { state: "counting", occurrences: 1, taskId: null });
  const second = await turnOf(await settledTurn(1));
  await observe(second, [reject("FORBIDDEN_MARK_FAILED", "B-7")]);
  card = await store.card("FORBIDDEN_MARK_FAILED");
  assert.deepEqual({ state: card?.state, occurrences: card?.occurrences, groups: card?.groupCount, taskId: card?.taskId },
    { state: "task_pending", occurrences: 2, groups: 2, taskId: problemCardTaskId(p, "FORBIDDEN_MARK_FAILED", 1) });
  assert.deepEqual((await store.cardsAwaitingTask()).map(c => c.errorCode), ["FORBIDDEN_MARK_FAILED"]);
  const occurrences = await store.occurrences("FORBIDDEN_MARK_FAILED", 1);
  assert.deepEqual(occurrences.map(o => [o.orderRef, o.groupLabel]), [["A-1", "群 0"], ["B-7", "群 1"]]);
  await assert.rejects(pool.query("UPDATE group_problem_occurrence SET order_ref='x' WHERE project_id=$1", [p]), /immutable/);

  const third = await turnOf(await settledTurn(2));
  await observe(third, [reject("FORBIDDEN_MARK_FAILED", "C-2")]);
  card = await store.card("FORBIDDEN_MARK_FAILED");
  assert.deepEqual({ state: card?.state, occurrences: card?.occurrences, groups: card?.groupCount, generation: card?.generation },
    { state: "task_pending", occurrences: 3, groups: 3, generation: 1 }, "later occurrences count on the same card and ask for no second Task");
});

test("the Task is recorded once and its hand-over once; a closed Task makes the next occurrence open a new generation", async () => {
  const code = "REPORT_PREPARED_REFUSED";
  for (const index of [0, 0]) await observe(await turnOf(await settledTurn(index)), [reject(code, "R-1")]);
  const pending = await store.card(code);
  assert.equal(pending?.state, "task_pending", "two Turns of the same group also reach the threshold");
  const at = new Date().toISOString();
  await store.markTaskCreated(code, 1, at);
  await store.markTaskCreated(code, 1, new Date(Date.now() + 60_000).toISOString());
  await store.markDispatch(code, 1, { to: "tte-duty", at });
  await store.markDispatch(code, 1, { to: "someone-else", at });
  const created = await store.card(code);
  assert.deepEqual({ state: created?.state, taskCreatedAt: created?.taskCreatedAt, to: created?.dispatchedTo }, { state: "task_created", taskCreatedAt: at, to: "tte-duty" });
  assert.ok(!(await store.cardsAwaitingTask()).some(c => c.errorCode === code), "created and handed over: nothing left to do");

  // The Task is still open: a further occurrence counts on the same card.
  const taskId = created!.taskId!;
  // Only the Task's state matters to the card; the row stands in for one the defect step created.
  await asReplica(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,content_document_id,content_revision_id)
    VALUES($1,$2,1,$3,'缺陷','a','dev','in_progress',$4,$5)`, [p, taskId, randomUUID(), randomUUID(), randomUUID()]);
  await observe(await turnOf(await settledTurn(1)), [reject(code, "R-2")]);
  assert.deepEqual([(await store.card(code))?.generation, (await store.card(code))?.occurrences], [1, 3]);

  // Closed: the code coming back is a recurrence, counted from one on a new card that links the old Task.
  await asReplica("UPDATE task SET state='done' WHERE project_id=$1 AND task_id=$2", [p, taskId]);
  await observe(await turnOf(await settledTurn(2)), [reject(code, "R-3")]);
  const next = await store.card(code);
  assert.deepEqual({ generation: next?.generation, state: next?.state, occurrences: next?.occurrences, previous: next?.previousTaskId },
    { generation: 2, state: "counting", occurrences: 1, previous: taskId });
  assert.equal((await store.card(code, 1))?.state, "superseded");
  assert.equal((await store.cards()).filter(card => card.errorCode === code).length, 1, "the list shows the current generation");
  assert.equal((await store.cards({ includeSuperseded: true })).filter(card => card.errorCode === code).length, 2);
});

test("an unreadable Turn is recorded without facts, and a refused hand-over is kept", async () => {
  const turn = await turnOf(await settledTurn(1));
  assert.equal(await store.recordObservation({ turn, readState: "unreadable", itemCount: 0, platformResults: 0, rejections: [], observedAt: new Date().toISOString() }, 2), true);
  await assert.rejects(store.recordObservation({ turn: { ...turn, turnId: `${turn.turnId}-x` }, readState: "unreadable", itemCount: 3, platformResults: 0, rejections: [],
    observedAt: new Date().toISOString() }, 2), /check/i, "an unreadable observation carries no counts");
  const code = "HTTP_502";
  for (const index of [0, 1]) await observe(await turnOf(await settledTurn(index)), [reject(code)]);
  await store.markTaskCreated(code, 1, new Date().toISOString());
  await store.markDispatch(code, 1, { refusal: "FORBIDDEN: not a member", at: new Date().toISOString() });
  const card = await store.card(code);
  assert.deepEqual([card?.dispatchRefusal, card?.dispatchedAt], ["FORBIDDEN: not a member", null]);
  assert.ok(!(await store.cardsAwaitingTask()).some(c => c.errorCode === code), "a refused hand-over is not retried each round");
});

// ── Part 2: takeovers and the practice book ──
const takeovers = new PgGroupTakeovers(pool, p);
const detected = (turn: UnobservedGroupTurn, cursor: string, excerpt = "重新标记下订单失败后给新的订单") =>
  ({ groupId: turn.groupId, sessionId: turn.sessionId, turnId: turn.turnId, eventCursor: cursor, senderLabel: "负责人", signal: "重新", category: "correct" as const, excerpt,
    observedAt: new Date().toISOString() });

test("a takeover read by two Turns is saved once; its answer writes the practice in the same step and only once", async () => {
  const first = await turnOf(await settledTurn(0)); await observe(first, []);
  const second = await turnOf(await settledTurn(0)); await observe(second, []);
  assert.equal((await takeovers.recordTakeovers([detected(first, "1001")])).length, 1);
  assert.equal((await takeovers.recordTakeovers([detected(second, "1001")])).length, 0, "the same group message is one takeover");
  const id = takeoverId(p, groups[0]!, "1001");
  assert.deepEqual((await takeovers.takeoversAwaitingNotice()).map(t => t.takeoverId), [id]);
  await takeovers.markNotice(id, { messageId: randomUUID(), at: new Date().toISOString() });
  assert.deepEqual(await takeovers.takeoversAwaitingNotice(), []);
  assert.deepEqual((await takeovers.takeovers({ sessionId: sessions[0], state: "open" })).map(t => [t.takeoverId, t.groupLabel]), [[id, "群 0"]]);

  const answer = { takeoverId: id, cause: "做法本里没有 KYC 失败换号，提问模板先问扣款", actorId: "assistant", at: new Date().toISOString(),
    practice: { text: "KYC 失败不问扣款：原单标失败，同代理同规格补单", keywords: ["KYC", "扣款"], scope: "group" as const } };
  const answered = await takeovers.answer(answer);
  assert.deepEqual([answered.state, answered.practiceId], ["answered", takeoverPracticeId(p, id)]);
  assert.deepEqual((await takeovers.answer(answer)).answeredAt, answered.answeredAt, "the same answer again returns the saved one");
  await assert.rejects(takeovers.answer({ ...answer, cause: "另一个根因：负责人换了说法" }), (e: { code?: string }) => e.code === "TAKEOVER_ALREADY_ANSWERED");
  const book = await takeovers.practices({ forGroup: groups[0] });
  assert.deepEqual(book.map(x => [x.text, x.sourceKind, x.sourceRef, x.keywords]), [["KYC 失败不问扣款：原单标失败，同代理同规格补单", "takeover", id, ["KYC", "扣款"]]]);
  assert.deepEqual(await takeovers.practices({ forGroup: groups[1] }), [], "another group's book does not have it");
  await assert.rejects(pool.query("DELETE FROM group_takeover WHERE project_id=$1", [p]), /immutable/);
  await assert.rejects(pool.query("INSERT INTO group_takeover(project_id,takeover_id,group_id,session_id,turn_id,event_cursor,sender_label,signal,category,excerpt,observed_at,state,version) VALUES($1,$2,$3,$4,$5,'x','a','b','ask','c',now(),'answered',1)",
    [p, randomUUID(), groups[0], sessions[0], first.turnId]), /check/, "an answered takeover needs its cause and change");
});

test("practices: project-wide ones reach every group; a practice is retired once and never edited", async () => {
  const everyGroup = await takeovers.addPractice({ practiceId: randomUUID(), groupId: null, text: "代理群一律用英文", keywords: [], sourceKind: "leader", sourceRef: null, writtenBy: "leader", at: new Date().toISOString() });
  const own = await takeovers.addPractice({ practiceId: randomUUID(), groupId: groups[1]!, text: "Team 名照平台原样抄", keywords: ["Team"], sourceKind: "group_message", sourceRef: "cursor:88", writtenBy: "assistant", at: new Date(Date.now() + 1000).toISOString() });
  assert.deepEqual((await takeovers.practices({ forGroup: groups[1] })).map(x => x.text), ["Team 名照平台原样抄", "代理群一律用英文"]);
  assert.deepEqual((await takeovers.practices({ forGroup: groups[2] })).map(x => x.text), ["代理群一律用英文"]);
  assert.equal((await takeovers.addPractice({ ...own, text: "different", at: new Date().toISOString(), sourceKind: "group_message" })).text, own.text, "the same id keeps the first practice");
  await assert.rejects(pool.query("UPDATE group_practice SET text='x' WHERE project_id=$1 AND practice_id=$2", [p, own.practiceId]), /immutable/);
  const retired = await takeovers.retirePractice(everyGroup.practiceId, "the-owner", "已并入规则.md 第 10 版", new Date().toISOString());
  assert.equal(retired?.retireReason, "已并入规则.md 第 10 版");
  assert.equal((await takeovers.retirePractice(everyGroup.practiceId, "x", "again", new Date().toISOString()))?.retiredBy, "the-owner", "retired once");
  assert.deepEqual((await takeovers.practices({ forGroup: groups[2] })), []);
  assert.equal((await takeovers.practices({ forGroup: groups[2], includeRetired: true })).length, 1);
  assert.deepEqual(await takeovers.sessionGroup(sessions[1]!), { groupId: groups[1], label: "群 1", state: "trial", sessionActorId: "agent" });
});

// ── Part 3: orders, reminders and the daily list ──
const orders = new PgGroupOrders(pool, p);
const at = (hours: number) => new Date(Date.UTC(2026, 11, 20, 0, 0) + hours * 3_600_000).toISOString();
const fail = (order: string, account: string | null, code = "KYC_FAILED", step: string | null = null) => ({ orderRef: order, ok: false, code, accountRef: account, step });
const turnIn = (groupIndex: number, turnId: string) => ({ groupId: groups[groupIndex]!, sessionId: sessions[groupIndex]!, turnId });

test("orders: the second failure on the same account leaves one reminder; a retry in one Turn and a new account do not count", async () => {
  assert.deepEqual(await orders.applyResults(turnIn(0, "o-1"), [fail("A-1", "acc-7", "KYC_FAILED", "KYC"), fail("A-1", "acc-7")], at(0), 2), [], "a retry loop is one failure");
  assert.equal((await orders.order(groups[0]!, "A-1"))?.consecutiveFailures, 1);
  const second = await orders.applyResults(turnIn(0, "o-2"), [fail("A-1", "acc-7")], at(1), 2);
  assert.deepEqual(second.map(r => [r.reason, r.orderRef]), [["second_failure", "A-1"]]);
  assert.match(second[0]!.text, /单 A-1 用号 acc-7 已连续失败 2 次（最近 KYC_FAILED）/);
  assert.deepEqual(await orders.applyResults(turnIn(0, "o-3"), [fail("A-1", "acc-7")], at(2), 2), [], "the third is not a new reminder");
  await orders.applyResults(turnIn(0, "o-4"), [fail("A-1", "acc-8")], at(3), 2);
  let order = (await orders.order(groups[0]!, "A-1"))!;
  assert.deepEqual([order.accountRef, order.consecutiveFailures, order.step, order.stepSince, order.lastProgressAt], ["acc-8", 1, "KYC", at(0), at(0)], "another account counts from one");
  await orders.applyResults(turnIn(0, "o-5"), [{ orderRef: "A-1", ok: true, code: null, accountRef: "acc-8", step: "等出卡" }], at(4), 2);
  order = (await orders.order(groups[0]!, "A-1"))!;
  assert.deepEqual([order.consecutiveFailures, order.step, order.stepSince, order.lastProgressAt], [0, "等出卡", at(4), at(4)]);

  const taken = await orders.takeContextReminders(groups[0]!, at(5));
  assert.deepEqual(taken.map(r => r.reason), ["second_failure"]);
  assert.deepEqual(await orders.takeContextReminders(groups[0]!, at(6)), [], "each reminder reaches one Turn");
  await assert.rejects(pool.query("DELETE FROM group_order_reminder WHERE project_id=$1", [p]), /immutable/);
});

test("orders: a stall is reminded once per progress time; an agreed time once per time; closed orders are left alone", async () => {
  await orders.applyResults(turnIn(1, "o-10"), [{ orderRef: "B-1", ok: true, code: null, accountRef: null, step: "等对方付款" }], at(0), 2);
  const set = await orders.setOrder({ groupId: groups[1]!, orderRef: "B-1", actorId: "assistant", at: at(1), waitingOn: "them", remindAt: at(30), remindNote: "催付款" });
  assert.deepEqual([set?.waitingOn, set?.remindAt, set?.remindNote, set?.lastProgressAt], ["them", at(30), "催付款", at(0)], "who it waits on is not progress");
  const text = (o: { orderRef: string }) => `stall ${o.orderRef}`;
  assert.deepEqual((await orders.remindStalled(at(47), 48, text)).filter(r => r.groupId === groups[1]), []);
  assert.deepEqual((await orders.remindStalled(at(48), 48, text)).filter(r => r.groupId === groups[1]).map(r => r.text), ["stall B-1"]);
  assert.deepEqual((await orders.remindStalled(at(60), 48, text)).filter(r => r.groupId === groups[1]), [], "once per progress time");
  assert.deepEqual(await orders.remindDue(at(29), () => "due"), []);
  const due = await orders.remindDue(at(30), o => `due ${o.orderRef} ${o.remindNote}`);
  assert.deepEqual(due.map(r => [r.reason, r.text]), [["remind_at", "due B-1 催付款"]]);
  assert.deepEqual(await orders.remindDue(at(31), () => "due"), []);
  assert.deepEqual((await orders.remindersAwaitingPost()).map(r => r.reminderId), [due[0]!.reminderId]);
  await orders.markReminderPost(due[0]!.reminderId, { messageId: randomUUID(), at: at(30) });
  assert.deepEqual(await orders.remindersAwaitingPost(), []);
  assert.deepEqual((await orders.takeContextReminders(groups[1]!, at(61))).map(r => r.reason), ["stalled"], "a wake reminder is not repeated in the context");

  const step = await orders.setOrder({ groupId: groups[1]!, orderRef: "B-1", actorId: "assistant", at: at(62), step: "已付款，等出卡", remindAt: null });
  assert.deepEqual([step?.step, step?.stepSince, step?.lastProgressAt, step?.remindAt, step?.remindNote, step?.waitingOn], ["已付款，等出卡", at(62), at(62), null, null, "them"]);
  const done = await orders.doneOrder(groups[1]!, "B-1", "assistant", at(63));
  assert.deepEqual([done?.state, done?.doneBy], ["done", "assistant"]);
  await orders.applyResults(turnIn(1, "o-11"), [fail("B-1", null)], at(64), 2);
  assert.equal((await orders.order(groups[1]!, "B-1"))?.consecutiveFailures, 0, "a result does not reopen a closed order");
  assert.deepEqual((await orders.remindStalled(at(200), 48, text)).filter(r => r.groupId === groups[1]), []);
  assert.equal((await orders.setOrder({ groupId: groups[1]!, orderRef: "B-1", actorId: "assistant", at: at(65), note: "对方又要补单" }))?.state, "open", "setting it again reopens it");
  assert.deepEqual((await orders.orders({ groupId: groups[1]!, state: "open", stuckSince: at(62) })).map(o => o.orderRef), ["B-1"]);
  assert.deepEqual(await orders.orders({ groupId: groups[1]!, state: "open", stuckSince: at(61) }), []);
  assert.equal(await orders.setOrder({ groupId: randomUUID(), orderRef: "X", actorId: "a", at: at(1), note: "n" }), null);
});

test("daily list: one row per group and local day, the first wins; only a list with text waits to be posted", async () => {
  const duty = await orders.dutyGroups();
  assert.deepEqual(duty.map(g => g.groupId).sort(), [...groups].sort());
  await orders.recordDailyTodo({ groupId: groups[2]!, day: "2026-12-21", sessionId: sessions[2]!, openOrders: 3, listed: 3, text: "待办单", at: at(26) });
  const again = await orders.recordDailyTodo({ groupId: groups[2]!, day: "2026-12-21", sessionId: sessions[2]!, openOrders: 0, listed: 0, text: null, at: at(27) });
  assert.deepEqual([again.day, again.text, again.listed], ["2026-12-21", "待办单", 3]);
  await orders.recordDailyTodo({ groupId: groups[0]!, day: "2026-12-21", sessionId: sessions[0]!, openOrders: 0, listed: 0, text: null, at: at(26) });
  assert.deepEqual((await orders.dailyTodosAwaitingPost()).map(t => t.groupId), [groups[2]]);
  await orders.markDailyTodoPost(groups[2]!, "2026-12-21", { messageId: randomUUID(), at: at(26) });
  assert.deepEqual(await orders.dailyTodosAwaitingPost(), []);
  assert.ok((await orders.dailyTodo(groups[2]!, "2026-12-21"))?.postedAt);
  await assert.rejects(pool.query("INSERT INTO group_daily_todo(project_id,group_id,day,session_id,open_orders,listed,text,created_at) VALUES($1,$2,'2026-12-22',$3,1,1,NULL,now())",
    [p, groups[2], sessions[2]]), /check/, "a list with orders on it keeps its text");
});

// ── Part 4: the send gate's records ──
const outbound = new PgGroupOutbound(pool, p);
const message = (id: string, text: string, verdict: "pass" | "blocked", minutes: number, more: Partial<Parameters<PgGroupOutbound["save"]>[0]> = {}) => ({
  outboundId: id, groupId: groups[2]!, sessionId: sessions[2]!, text, kind: "message" as const, verdict, rules: verdict === "blocked" ? ["hollow"] : [],
  findings: verdict === "blocked" ? [{ rule: "hollow", message: "m" }] : [], isQuestion: text.includes("？"), withResult: false, seenCursor: null, actorId: "agent",
  createdAt: new Date(Date.UTC(2026, 11, 21, 2, minutes)).toISOString(), ...more });

test("send gate: the newest incoming cursor only moves forward, numerically", async () => {
  assert.ok(cursorAfter("10", "9") && !cursorAfter("9", "10") && cursorAfter("1", null) && !cursorAfter("010", "10"));
  const said = (cursor: string, sender: string | null = "wxid_agent", text = `消息 ${cursor}`) => ({ cursor, sender, text });
  const keep = { keepText: true };
  await outbound.recordIncoming(groups[2]!, [said("9"), said("10", "wxid_lead_a", "A-1 我来"), said("8", null)], at(1), keep);
  await outbound.recordIncoming(groups[2]!, [said("7"), said("9", "someone-else", "改写")], at(2), keep);
  assert.equal(await outbound.lastIncoming(groups[2]!), "10");
  await outbound.recordIncoming(groups[2]!, [{ ...said("11", "wxid_agent", "长".repeat(1200)), readAt: "2026-12-21T01:02:03.456+08:00" }], at(3), keep);
  const kept = await outbound.incomingSince(groups[2]!, at(0));
  assert.deepEqual(kept.map(m => [m.cursor, m.sender]), [["11", "wxid_agent"], ["7", "wxid_agent"], ["9", "wxid_agent"], ["8", null], ["10", "wxid_lead_a"]],
    "newest seen first; a message read twice keeps its first reading");
  assert.equal(Array.from(kept[0]!.text).length, 1000, "the text is cut to 1000 characters");
  assert.equal(kept[0]!.seenAt, at(3));
  assert.deepEqual(kept.map(m => m.readAt), ["2026-12-20T17:02:03.456Z", null, null, null, null], "when it was read, when the runtime said; else null");
  assert.deepEqual((await outbound.incomingSince(groups[2]!, at(2))).map(m => m.cursor), ["11", "7"]);
  // A NUL or other control character never loses the round: it is taken out, and the other messages are stored with it.
  await outbound.recordIncoming(groups[2]!, [said("12", "wx\u0000id", "A-1\u0000 扣了\u0007\n30"), said("13", "wxid_agent", "半个\ud800字")], at(4), keep);
  const odd = await outbound.incomingSince(groups[2]!, at(4));
  assert.deepEqual(odd.map(m => [m.cursor, m.sender, m.text]).sort(), [["12", "wxid", "A-1 扣了\n30"], ["13", "wxid_agent", "半个\ufffd字"]]);
  assert.equal(await outbound.lastIncoming(groups[2]!), "13");
  // Without keepText (a group the configuration does not list) only the cursor moves.
  await outbound.recordIncoming(groups[2]!, [said("14", "wxid_agent", "不存")], at(5));
  assert.deepEqual([await outbound.lastIncoming(groups[2]!), (await outbound.incomingSince(groups[2]!, at(5))).length], ["14", 0]);
  // Retention: everything seen before the cut is deleted, of this project only.
  assert.equal(await outbound.pruneIncoming(at(2)), 3, "the three messages first seen at at(1)");
  assert.deepEqual((await outbound.incomingSince(groups[2]!, at(0))).map(m => m.cursor).sort(), ["11", "12", "13", "7"]);
  await assert.rejects(pool.query("UPDATE group_incoming_message SET text='x' WHERE project_id=$1", [p]), /immutable/);
  assert.equal(await outbound.lastIncoming(groups[0]!), null, "another group has seen nothing");
  assert.equal(await outbound.lastIncoming(groups[2]!), "14");
  assert.deepEqual(await outbound.target(groups[2]!), { groupId: groups[2], sessionId: sessions[2], sessionActorId: "agent", conversationId: "group-2@chatroom", provider: "wechat", label: "群 2", state: "trial" });
});

test("send gate: a judged message is saved once, a passed one takes one send result, and nothing is edited or deleted", async () => {
  const first = await outbound.save(message(randomUUID(), "A-1 已出卡", "pass", 0));
  const blocked = await outbound.save(message(randomUUID(), "在查", "blocked", 1));
  const question = await outbound.save(message(randomUUID(), "A-2 扣款了吗？", "pass", 2, { seenCursor: "11" }));
  assert.deepEqual([first.sendState, blocked.sendState, blocked.rules], ["pending", null, ["hollow"]]);
  assert.equal((await outbound.save({ ...message(first.outboundId, "different", "pass", 5) })).text, "A-1 已出卡", "the same id keeps the first");
  assert.deepEqual(await outbound.passed(groups[2]!), [], "nothing is history until it was sent");
  const sent = await outbound.markSent(first.outboundId, { sent: true, detail: "ok", at: at(4) });
  assert.deepEqual([sent?.sendState, sent?.sendDetail], ["sent", "ok"]);
  await outbound.markSent(question.outboundId, { sent: false, detail: "wx-cli: timeout", at: at(4) });
  const watched = await outbound.save(message(randomUUID(), "收到在查", "would_block", 3, { rules: ["hollow"], findings: [{ rule: "hollow", message: "m" }] }));
  assert.equal(watched.sendState, "pending", "a would_block message is sent all the same");
  await outbound.markSent(watched.outboundId, { sent: true, detail: null, at: at(4) });
  assert.deepEqual((await outbound.passed(groups[2]!)).map(o => o.text), ["收到在查", "A-1 已出卡"], "sent ones only, newest first; the failed question is not history");
  assert.deepEqual(await outbound.passed(groups[2]!, { questions: true }), []);
  await assert.rejects(outbound.save({ ...message(randomUUID(), "y", "would_block", 7), rules: [] }), /check/, "would_block names its rules");
  assert.equal((await outbound.markSent(first.outboundId, { sent: false, detail: "late", at: at(5) }))?.sendState, "sent", "one result");
  await assert.rejects(pool.query("UPDATE group_outbound SET text='x' WHERE project_id=$1 AND outbound_id=$2", [p, question.outboundId]), /immutable/);
  await assert.rejects(pool.query("DELETE FROM group_outbound WHERE project_id=$1", [p]), /immutable/);
  await assert.rejects(outbound.save({ ...message(randomUUID(), "x", "blocked", 6), rules: [] }), /check/, "a blocked message names its rules");
  assert.deepEqual((await outbound.list({ groupId: groups[2], verdict: "blocked" })).map(o => o.text), ["在查"]);
  assert.equal(await outbound.hadDailyTodo(groups[2]!, at(0)), true, "the list recorded in part 3");
  assert.equal(await outbound.hadDailyTodo(groups[1]!, at(0)), false);
});

// ── Part 5: the per-turn ledger ──
test("ledger: each Turn counts its gate messages by time, its takeovers and its own writes; days follow the local zone", async () => {
  const ledger = new PgGroupLedger(pool, p);
  const t = (iso: string) => new Date(iso).toISOString();
  const turnAt = (turnId: string, start: string, end: string): UnobservedGroupTurn => ({ groupId: groups[1]!, sessionId: sessions[1]!, turnId, messageId: randomUUID(), startedAt: t(start), settledAt: t(end) });
  const late = turnAt("ledger-1", "2027-01-05T15:50:00Z", "2027-01-05T16:10:00Z");   // 23:50–00:10 in Beijing: settles on 01-06
  const next = turnAt("ledger-2", "2027-01-06T02:00:00Z", "2027-01-06T02:05:00Z");
  const old = turnAt("ledger-0", "2027-01-05T01:00:00Z", "2027-01-05T01:01:00Z");
  await store.recordObservation({ turn: late, readState: "read", itemCount: 9, platformResults: 3, platformWrites: 2, bypassSends: 1, bypassSentAt: [t("2027-01-05T15:55:00Z")], rejections: [reject("LEDGER_X", "L-1")], observedAt: t("2027-01-05T16:11:00Z") }, 99);
  await store.recordObservation({ turn: next, readState: "unreadable", itemCount: 0, platformResults: 0, platformWrites: 5, bypassSends: 5, bypassSentAt: [t("2027-01-06T02:01:00Z")], rejections: [], observedAt: t("2027-01-06T02:06:00Z") }, 99);
  // An observation from before migration 197 has no writes or bypass counts.
  await pool.query(`INSERT INTO group_turn_observation(project_id,session_id,turn_id,group_id,message_id,turn_started_at,turn_settled_at,read_state,item_count,platform_results,platform_rejections,observed_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'read',1,0,0,$7)`, [p, old.sessionId, old.turnId, old.groupId, old.messageId, old.startedAt, old.settledAt]);
  const say = (text: string, verdict: "pass" | "blocked", at: string, sendState: "sent" | "failed" | null, withResult = false) => outbound.save({ outboundId: randomUUID(), groupId: groups[1]!,
    sessionId: sessions[1]!, text, kind: "message", verdict, rules: verdict === "blocked" ? ["hollow"] : [], findings: [], isQuestion: false, withResult, seenCursor: null, actorId: "agent",
    createdAt: t(at) }).then(async o => sendState ? outbound.markSent(o.outboundId, { sent: sendState === "sent", detail: null, at: t(at) }) : o);
  await say("L-1 已出卡 4421", "pass", "2027-01-05T15:55:00Z", "sent", true);
  await say("L-1 在等对方", "pass", "2027-01-05T15:56:00Z", "sent");
  await say("在查", "blocked", "2027-01-05T15:57:00Z", null);
  await say("L-2 发送失败的那条", "pass", "2027-01-05T16:00:00Z", "failed");
  await say("L-3 没看到发送结束的那条", "pass", "2027-01-05T16:05:00Z", null);   // let through, no result: not "not sent", not known
  await say("轮次之外的一条 8 点", "pass", "2027-01-05T17:00:00Z", "sent", true);
  await outbound.save({ outboundId: randomUUID(), groupId: groups[1]!, sessionId: sessions[1]!, text: "收到在查 L-1 3 点", kind: "message", verdict: "would_block", rules: ["repeat"],
    findings: [], isQuestion: false, withResult: true, seenCursor: null, actorId: "agent", createdAt: t("2027-01-05T15:58:00Z") })
    .then(o => outbound.markSent(o.outboundId, { sent: true, detail: null, at: t("2027-01-05T15:58:00Z") }));
  await takeovers.recordTakeovers([{ groupId: groups[1]!, sessionId: sessions[1]!, turnId: "ledger-1", eventCursor: "ledger-c1", senderLabel: "负责人", signal: "为什么",
    category: "ask", excerpt: "为什么又问扣款", observedAt: t("2027-01-05T16:10:00Z") }]);

  const window = { since: t("2027-01-05T00:00:00Z"), until: t("2027-01-07T00:00:00Z") };
  const turns = await ledger.turns({ ...window, groupId: groups[1] });
  assert.deepEqual(turns.map(x => [x.turnId, x.readState, x.sentThroughGate, x.withResult, x.blocked, x.wouldBlock, x.notSent, x.sendUnknown, x.bypassSends, x.sent, x.takeovers, x.platformWrites, x.platformRejections]), [
    ["ledger-2", "unreadable", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    ["ledger-1", "read", 3, 2, 1, 1, 1, 1, 1, 4, 1, 2, 1],
    ["ledger-0", "read", 0, 0, 0, 0, 0, 0, null, null, 0, null, 0],
  ], "a would_block message sent while observing counts as sent; an unreadable Turn stores no counts; an old one has none to give");
  const days = await ledger.days({ ...window, groupId: groups[1], timeZone: "Asia/Shanghai" });
  assert.deepEqual(days.map(d => [d.day, d.turns, d.unreadableTurns, d.sentThroughGate, d.withResult, d.blocked, d.wouldBlock, d.notSent, d.sendUnknown, d.bypassSends, d.sent, d.takeovers, d.platformWrites, d.platformRejections]), [
    ["2027-01-05", 1, 0, 3, 2, 1, 1, 0, 0, 0, 3, 0, 0, 0],
    ["2027-01-06", 2, 1, 1, 1, 0, 0, 1, 1, 1, 2, 1, 2, 1],
  ], "Beijing days: the 23:50 messages on the 5th, the Turn settled after midnight and the 01:00 message on the 6th");
  const utc = await ledger.days({ ...window, groupId: groups[1], timeZone: "UTC" });
  assert.deepEqual(utc.map(d => [d.day, d.turns, d.sentThroughGate]), [["2027-01-05", 2, 4], ["2027-01-06", 1, 0]], "the failed send is not counted as sent");
  assert.deepEqual(await ledger.lastBypass(sessions[1]!), null, "the newest Turn sent nothing around the gate");
  await pool.query("UPDATE group_turn_observation SET turn_settled_at=$3 WHERE project_id=$1 AND turn_id=$2", [p, "ledger-1", t("2027-02-01T00:00:00Z")]);
  assert.deepEqual(await ledger.lastBypass(sessions[1]!), { turnId: "ledger-1", bypassSends: 1, settledAt: t("2027-02-01T00:00:00Z") });
  await assert.rejects(pool.query("UPDATE group_turn_observation SET bypass_sends=2 WHERE project_id=$1 AND turn_id=$2", [p, "ledger-2"]), /check/);
  // When they were sent: of a Turn that could be read, one for each that went well, empty where nothing says it. An old Turn does not know.
  const three = turnAt("ledger-3", "2027-03-01T00:00:00Z", "2027-03-01T00:09:00Z"), none = turnAt("ledger-4", "2027-03-01T01:00:00Z", "2027-03-01T01:01:00Z"), untold = turnAt("ledger-5", "2027-03-01T01:10:00Z", "2027-03-01T01:11:00Z");
  for (const [turn, bypassSends, bypassSentAt] of [[three, 3, [t("2027-03-01T00:02:00Z"), null]], [none, 0, []], [untold, 1, undefined]] as const)
    await store.recordObservation({ turn, readState: "read", itemCount: 1, platformResults: 0, bypassSends, bypassSentAt, rejections: [], observedAt: t("2027-03-01T02:00:00Z") }, 99);
  const sentAt = (await pool.query("SELECT turn_id,bypass_sent_at FROM group_turn_observation WHERE project_id=$1 AND turn_id LIKE 'ledger-%' ORDER BY turn_id", [p])).rows;
  assert.deepEqual(sentAt.map(x => [x.turn_id, x.bypass_sent_at && x.bypass_sent_at.map((at: Date | null) => at && at.toISOString())]),
    [["ledger-0", null], ["ledger-1", [t("2027-01-05T15:55:00Z")]], ["ledger-2", null], ["ledger-3", [t("2027-03-01T00:02:00Z"), null]], ["ledger-4", []], ["ledger-5", null]], "none is known where none was given, which is not that none went well");
  for (const [turnId, times] of [["ledger-2", []], ["ledger-4", [null]], ["ledger-0", [null]]] as const)
    await assert.rejects(pool.query("UPDATE group_turn_observation SET bypass_sent_at=$3::timestamptz[] WHERE project_id=$1 AND turn_id=$2", [p, turnId, times]), /bypass_sent_at/, "none of a Turn that could not be read, and no more than were counted");
});

test("the harness's start: the first observation's time; a look-back floor; quiet occurrences count without asking for a Task", async () => {
  assert.equal(await new PgGroupHarness(pool, randomUUID()).startedAt(), null, "a project never observed has no start");
  const before = await store.startedAt();
  assert.ok(before === null || !Number.isNaN(Date.parse(before)));
  const old = await settledTurn(2, "completed", 180), recent = await settledTurn(2, "completed", 30);
  const floor = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const waiting = (await store.unobservedTurns(72, 100, floor)).map(t => t.turnId);
  assert.ok(waiting.includes(recent) && !waiting.includes(old), "nothing settled before the floor");
  const code = "QUIET_START_CODE";
  for (const turnId of [old, recent]) {
    const turn = (await store.unobservedTurns(72, 100)).find(t => t.turnId === turnId)!;
    await store.recordObservation({ turn, readState: "read", itemCount: 1, platformResults: 1, rejections: [reject(code, turnId)], observedAt: new Date().toISOString() }, 2, { quiet: true });
  }
  assert.deepEqual([(await store.card(code))?.state, (await store.card(code))?.occurrences], ["counting", 2], "history reached the threshold without a Task");
  await observe(await turnOf(await settledTurn(2)), [reject(code, "live")]);
  assert.deepEqual([(await store.card(code))?.state, (await store.card(code))?.occurrences], ["task_pending", 3], "the first live occurrence asks for it");
  const started = await store.startedAt();
  assert.ok(started && (before === null || started === before), "the start is the earliest observation and does not move");
});

test("orders: failures counted while the harness only recorded still remind once it acts, at the next failure, and only once", async () => {
  // While recording (or before the start) the pump passes 0: failures count and never remind.
  for (const [n, turn] of ["r-1", "r-2", "r-3"].entries())
    assert.deepEqual(await orders.applyResults(turnIn(1, turn), [fail("B-9", "acc-1", "FORBIDDEN")], at(10 + n), 0), [], "recorded only");
  assert.equal((await orders.order(groups[1]!, "B-9"))?.consecutiveFailures, 3);
  // Acting from now on: the fourth failure is past the threshold and the streak was never reminded, so it reminds now.
  const owed = await orders.applyResults(turnIn(1, "a-1"), [fail("B-9", "acc-1", "FORBIDDEN")], at(13), 2);
  assert.deepEqual(owed.map(r => [r.reason, r.orderRef]), [["second_failure", "B-9"]]);
  assert.match(owed[0]!.text, /已连续失败 4 次/);
  assert.deepEqual(await orders.applyResults(turnIn(1, "a-2"), [fail("B-9", "acc-1")], at(14), 2), [], "one reminder per streak");
});

test("send gate: stored incoming text of a project left out of `keep` is deleted after the cut-off; a kept project's is not", async () => {
  await outbound.recordIncoming(groups[2]!, [{ cursor: "900", sender: "wxid_agent", text: "旧的一条" }], "2026-11-01T00:00:00.000Z", { keepText: true });
  const old = async () => (await pool.query("SELECT count(*)::int AS n FROM group_incoming_message WHERE project_id=$1 AND cursor='900'", [p])).rows[0].n;
  assert.equal(await PgGroupOutbound.pruneLeftoverIncoming(pool, "2026-11-15T00:00:00.000Z", [p]), 0, "a project with an enabled entry prunes its own");
  assert.equal(await old(), 1);
  assert.ok(await PgGroupOutbound.pruneLeftoverIncoming(pool, "2026-11-15T00:00:00.000Z", []) >= 1);
  assert.equal(await old(), 0, "without an enabled entry: deleted after the default retention");
});

test("takeovers: one marked RECORD_ONLY (seen while the harness only recorded) is left out of what may be told, and is never waiting for a notice", async () => {
  const turn = await turnOf(await settledTurn(2)); await observe(turn, []);
  await takeovers.recordTakeovers([detected(turn, "3001"), detected(turn, "3002")]);
  const recorded = takeoverId(p, groups[2]!, "3001"), told = takeoverId(p, groups[2]!, "3002");
  await takeovers.markNotice(recorded, { refusal: "RECORD_ONLY", at: new Date().toISOString() });
  assert.deepEqual((await takeovers.takeoversAwaitingNotice()).map(t => t.takeoverId).filter(id => id === recorded || id === told), [told]);
  const open = (filter: { told?: boolean }) => takeovers.takeovers({ sessionId: sessions[2], state: "open", ...filter }).then(list => list.map(t => t.takeoverId).sort());
  assert.deepEqual(await open({}), [recorded, told].sort(), "the ledger and the read routes still see both");
  assert.deepEqual(await open({ told: true }), [told], "a Turn's context sees only the one that may be told");
});
