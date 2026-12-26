// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { RuntimeWorkflowService, WorkflowService, type CommunicationCheck } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { SessionObservationService } from "@evoloop/core/session-observation";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { readAssignmentNotices } from "../src/assignment-notices.ts";
import { readWorkBoard } from "../src/work-board.ts";
import { readLeaderWorkTask, readLeaderWorkTasks } from "../src/work-index.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Assignment notice test requires a dedicated evoloop_*_test database");
const schema = `el_notice_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const p = randomUUID(), role = randomUUID(), roleRev = randomUUID(), s1 = randomUUID(), s2 = randomUUID(), link = randomUUID();
const signer = new Map<string, string>([[s1, "worker"], [s2, "worker2"]]);
let refuseMessages = false;
const communicationCheck: CommunicationCheck = async (_reader, request) => {
  if (refuseMessages && request.action === "message") throw new DomainError("COMMUNICATION_TASK_REQUIRED", "规则三（其余走任务）");
};
const clock = { now: () => new Date().toISOString() }, ids = { next: randomUUID };
const deps = { uow, communicationCheck, clock, ids, hasher: { hash },
  memberRegistered: async () => true, sessionLineBusinessActor: async (_p: string, sessionId: string) => signer.get(sessionId) ?? null };
const workflow = new WorkflowService(deps);
const runtime = new RuntimeWorkflowService(deps);
const messages = new SessionMessageService({ uow, clock, ids, grantFor: async (item, session) => ({ enabled: true, projectId: p,
  sessionId: session.id, senderActorId: item.senderActorId, receiverActorId: signer.get(session.id)!, receiverRoleId: session.roleId, cwd: session.cwd }) });
const all = ["task", "document", "session", "management"] as Principal["permissions"];
const lead: Principal = { actorId: "lead", projectIds: [p], permissions: all, decisions: true };
const worker: Principal = { actorId: "worker", projectIds: [p], permissions: all, decisions: true };
const customer: Principal = { actorId: "customer", projectIds: [p], permissions: all, decisions: true };
/** May decide Tasks, but may reach only the second Session. */
const narrow: Principal = { actorId: "narrow", projectIds: [p], permissions: all, decisions: true, sessionIds: [s2] };

before(async () => {
  await migrate(url!, schema);
  await apply({ type: "project.create", projectId: p, operationId: randomUUID(), title: "Assignment notices" });
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [p, role, roleRev]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [p, role, roleRev]);
    await c.query("INSERT INTO role_host_link(project_id,link_id,role_id,version,state) VALUES($1,$2,$3,1,'registered')", [p, link, role]);
    await c.query(`INSERT INTO role_host_link_revision(project_id,link_id,version,role_id,host,claimed_capabilities,verified_capabilities,state,actor_id,reason,created_at_utc)
      VALUES($1,$2,1,$3,$4::jsonb,'[]'::jsonb,'[]'::jsonb,'registered','lead','fixture',now())`,
      [p, link, role, JSON.stringify({ kind: "external", provider: "codex-desktop", ref: `chat:${link}` })]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  for (const sessionId of [s1, s2]) await bindSession(sessionId);
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

async function bindSession(sessionId: string) {
  await apply({ type: "runtime.session.reserve", projectId: p, operationId: randomUUID(), sessionId, roleId: role, cwd: `/tmp/notice-${sessionId}`,
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
  await runtime.beginSessionCreate(p, sessionId);
  const saved = (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
  await runtime.bindSession(p, sessionId, { owner: "evoloop-codex-app-server", projectId: p, sessionId, roleId: role, cwd: `/tmp/notice-${sessionId}`,
    authorizationScope: "project", nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
}
/** One of its own, for what leaves a Session at work, in doubt or stopped. */
const newSession = async (actorId: string) => { const sessionId = randomUUID(); signer.set(sessionId, actorId); await bindSession(sessionId); return sessionId; };

type Command = Parameters<WorkflowService["execute"]>[1];
async function apply(command: Command, who: Principal = lead) {
  const result = await workflow.execute(who, command);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as Extract<typeof result, { status: "applied" }>;
}
const task = (id: string) => uow.read(p, r => r.getTask(id)).then(t => t!);
const assignment = (id: string) => uow.read(p, r => r.sessionAssignments.getTaskSessionAssignment(id)).then(a => a!);
const newTask = async (start = true) => {
  const taskId = randomUUID();
  await apply({ type: "task.create", projectId: p, operationId: randomUUID(), taskId, title: "整理接口说明", content: "# 整理接口说明",
    acceptance: "说明能照着用", owner: role });
  if (start) await apply({ type: "task.start", projectId: p, operationId: randomUUID(), taskId, expectedVersion: 1, reason: "start" });
  return taskId;
};
const assign = async (taskId: string, target: { kind: "owned"; sessionId: string } | { kind: "external"; linkId: string } = { kind: "owned", sessionId: s1 },
  recipientActorId: string | null = target.kind === "owned" ? signer.get(target.sessionId)! : "outside") =>
  ({ type: "task.assignment.set" as const, projectId: p, operationId: randomUUID(), taskId, expectedTaskVersion: (await task(taskId)).version,
    expectedVersion: (await uow.read(p, r => r.sessionAssignments.getTaskSessionAssignment(taskId)))?.version ?? 0,
    target, recipientActorId, reason: "你管接口文档" });
/** The assignment notices of a Task, oldest first. */
const notices = async (taskId: string) => (await pool.query(`SELECT m.message_id,m.state,m.session_id,m.content,m.blocked_reason,m.operation_id
  FROM session_message m JOIN operation_journal j ON j.project_id=m.project_id AND j.operation_id=m.operation_id
  WHERE m.project_id=$1 AND m.context_task_id=$2 AND j.command_type='task.assignment.set' ORDER BY m.created_at,m.message_id`, [p, taskId])).rows;
const acknowledge = async (taskId: string, who = worker) => {
  const current = await task(taskId), held = await assignment(taskId);
  return apply({ type: "task.assignment.acknowledge", projectId: p, operationId: randomUUID(), taskId, expectedVersion: held.version,
    expectedTaskVersion: current.version, evidence: "读了任务", verdict: "confirm", plan: "照验收写", expectedRevisionId: current.currentRevisionId }, who);
};
let turns = 0;
/** The notice's Turn begins; `whileRunning` happens inside it; then the provider has no room and the message waits to be sent again. */
async function rateLimited(messageId: string, whileRunning: () => Promise<unknown> = async () => {}) {
  const turnId = `turn-${++turns}-${messageId}`;
  await messages.beginDispatch(p, messageId, randomUUID(), randomUUID(), "a".repeat(64));
  await messages.bindTurn(p, messageId, { id: turnId, status: "inProgress" } as never);
  await whileRunning();
  await messages.settle(p, messageId, { id: turnId, status: "failed", completedAtUtc: new Date().toISOString(),
    error: { category: "rate_limited", summary: "busy" } } as Parameters<SessionMessageService["settle"]>[2], null);
  const back = await messages.get(p, messageId);
  assert.equal(back.state, "queued"); assert.ok(back.retryAt, "waits to be sent again");
}
/** Settle whatever the Session has queued so the next test starts from an empty queue. */
async function drain(sessionId: string) {
  await pool.query(`UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='queued'`, [p, sessionId]);
}

test("a direct assignment tells its Session once, with a confirmation it can copy; a replay returns the same receipt", async () => {
  const taskId = await newTask();
  const command = await assign(taskId);
  const first = await apply(command);
  const [notice, ...more] = await notices(taskId);
  assert.equal(more.length, 0);
  assert.equal(notice.state, "queued"); assert.equal(notice.session_id, s1); assert.equal(notice.operation_id, command.operationId);
  assert.match(notice.content, /任务「整理接口说明」.*派给你了，派的人：lead。/);
  assert.match(notice.content, /为什么派给你：你管接口文档/);
  assert.match(notice.content, /"type":"task\.assignment\.acknowledge"/);
  assert.match(notice.content, /"expectedVersion":1,"expectedTaskVersion":2,"verdict":"confirm"/);
  assert.match(notice.content, /确认后就动手/);
  assert.deepEqual(first.notices, [`已通知会话 ${s1}（接手人 worker），消息 ${notice.message_id}。不用再另发消息。对方确认后就在这一轮里做；要按 Run 做，改用 line.append。`]);
  const again = await workflow.execute(lead, command);
  assert.deepEqual(again, first, "a replay gives back the journalled receipt");
  assert.equal((await notices(taskId)).length, 1, "and writes no second message");
  await drain(s1);
});

test("what is not told is said in the receipt, and the assignment still stands", async () => {
  const self = await newTask();
  const toSelf = await apply(await assign(self, { kind: "owned", sessionId: s1 }, "lead"));
  assert.deepEqual(toSelf.notices, ["没有通知到：派给自己。下一步：自己做就行。"]);
  const outside = await newTask();
  const external = await apply(await assign(outside, { kind: "external", linkId: link }));
  assert.match(external.notices?.[0] ?? "", /^没有通知到：接手方在外部。下一步：你去告诉对方；对方接了，用 task\.assignment\.observeAcceptance 记下。$/);
  const nobody = await newTask();
  const unnamed = await apply(await assign(nobody, { kind: "owned", sessionId: s1 }, null));
  assert.deepEqual(unnamed.notices, ["没有通知到：没写接手人（recipientActorId 空）。下一步：写上再派一次；不写，对方没法确认。"]);
  refuseMessages = true;
  try {
    const ruled = await newTask();
    const refused = await apply(await assign(ruled));
    assert.deepEqual(refused.notices, ["没有通知到：规则不让两方直接说话（COMMUNICATION_TASK_REQUIRED）。下一步：查 team.yml 的通道，或改用 line.append。"]);
    assert.equal((await assignment(ruled)).state, "assigned");
  } finally { refuseMessages = false; }
  const elsewhere = await newTask();
  const forbidden = await apply(await assign(elsewhere), narrow);
  assert.deepEqual(forbidden.notices, ["没有通知到：派的人没有这个会话的权限。下一步：换有权限的人派。"]);
  for (const id of [self, outside, nobody, elsewhere]) assert.deepEqual(await notices(id), [], "nothing was queued");
  // A todo Task: the Session only confirms, and the assigner is told how to have it start.
  const later = await newTask(false);
  const todo = await apply(await assign(later));
  assert.equal(todo.notices?.[1], "任务还没开始，对方只会确认。要对方动手，先 task.start，再派一次。");
  assert.match((await notices(later))[0].content, /任务还没开始，这次只确认，先不要动手。\n如果分派已经是你确认过的，不用再做什么。$/);
  await drain(s1);
});

test("a notice not yet delivered is withdrawn by every new version of the assignment", async () => {
  const taskId = await newTask();
  await apply(await assign(taskId));
  await apply(await assign(taskId, { kind: "owned", sessionId: s2 }));
  let [first, second] = await notices(taskId);
  assert.equal(first.state, "cancelled"); assert.match(first.blocked_reason, /^ASSIGNMENT_NOTICE_STALE: /);
  assert.equal(second.state, "queued"); assert.equal(second.session_id, s2);
  // Assigned again to the same Session: the queued one makes way for one with the version that is now current.
  await apply(await assign(taskId, { kind: "owned", sessionId: s2 }));
  const third = (await notices(taskId))[2];
  [first, second] = await notices(taskId);
  assert.equal(second.state, "cancelled"); assert.equal(third.state, "queued");
  assert.match(third.content, /"expectedVersion":3,/);
  assert.equal((await notices(taskId)).filter(n => n.state === "queued").length, 1);
  await apply({ type: "task.assignment.release", projectId: p, operationId: randomUUID(), taskId, expectedVersion: 3, reason: "not now" });
  assert.equal((await notices(taskId))[2].state, "cancelled", "a release withdraws it");
  // Confirmed in another way (the lead saw it): the notice is not needed any more.
  const observed = await newTask();
  await apply(await assign(observed));
  await apply({ type: "task.assignment.observeAcceptance", projectId: p, operationId: randomUUID(), taskId: observed, expectedVersion: 1,
    expectedTaskVersion: (await task(observed)).version, evidence: "说过了" });
  assert.equal((await notices(observed))[0].state, "cancelled");
  // Confirmed directly, before the notice was sent.
  const direct = await newTask();
  await apply(await assign(direct));
  await acknowledge(direct);
  assert.equal((await notices(direct))[0].state, "cancelled");
});

test("a Task change withdraws the notice at once and the change's receipt says so; a delivery says nothing", async () => {
  const taskId = await newTask(false);
  await apply(await assign(taskId));
  const updated = await apply({ type: "task.update", projectId: p, operationId: randomUUID(), taskId, expectedVersion: 1,
    title: "整理接口说明", content: "# 整理接口说明\n多一句", owner: role, consumer: null, reason: "补一句" });
  assert.equal((await notices(taskId))[0].state, "cancelled");
  assert.ok(updated.notices?.includes("刚才那条分派通知还没送到，任务改了，已作废。要重新派：task.assignment.set，expectedVersion 1。"),
    JSON.stringify(updated.notices));
  await apply(await assign(taskId));
  const started = await apply({ type: "task.start", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "start" });
  assert.equal((await notices(taskId))[1].state, "cancelled");
  assert.ok(started.notices?.includes("刚才那条分派通知还没送到，任务改了，已作废。要重新派：task.assignment.set，expectedVersion 2。"),
    JSON.stringify(started.notices));
  // A change that withdrew nothing says nothing about it.
  const quiet = await apply({ type: "task.reopen", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "back" });
  assert.equal(quiet.notices, undefined);
});

test("ending a Task releases the assignment nobody confirmed and withdraws its notice; a confirmed one stays", async () => {
  const open = await newTask();
  await apply(await assign(open));
  await apply({ type: "task.cancel", projectId: p, operationId: randomUUID(), taskId: open, expectedVersion: (await task(open)).version, reason: "不做了" });
  const released = await assignment(open);
  assert.equal(released.state, "released"); assert.equal(released.reason, "任务已结束"); assert.equal(released.version, 2);
  assert.equal((await notices(open))[0].state, "cancelled");
  const refused = await workflow.execute(lead, await assign(open));
  assert.equal(refused.status === "rejected" && refused.code, "TASK_NOT_OPEN");
  // No stretch of "nobody has it" appears at the moment it ended.
  const timing = (await readLeaderWorkTask(pool, p, open))!.timing;
  const intervals = timing.rounds.flatMap(round => round.intervals);
  assert.equal(intervals.filter(i => i.stage === "unassigned" && i.startedAt === intervals.at(-1)!.startedAt).length, 0, JSON.stringify(intervals));
  const done = await newTask();
  await apply(await assign(done));
  await acknowledge(done);
  await apply({ type: "task.cancel", projectId: p, operationId: randomUUID(), taskId: done, expectedVersion: (await task(done)).version, reason: "不做了" });
  const kept = await assignment(done);
  assert.equal(kept.state, "accepted", "who did the work stays on record");
});

test("a notice already being handled is left alone when its Task is cancelled", async () => {
  const taskId = await newTask();
  await apply(await assign(taskId));
  const [notice] = await notices(taskId);
  const turnId = `turn-handled-${notice.message_id}`;
  await messages.beginDispatch(p, notice.message_id, randomUUID(), randomUUID(), "a".repeat(64));
  await messages.bindTurn(p, notice.message_id, { id: turnId, status: "inProgress" } as never);
  await apply({ type: "task.cancel", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "不做了" });
  assert.equal((await notices(taskId))[0].state, "processing");
  assert.equal((await assignment(taskId)).state, "released");
  await messages.settle(p, notice.message_id, { id: turnId, status: "completed", completedAtUtc: new Date().toISOString() } as
    Parameters<SessionMessageService["settle"]>[2], "好的");
});

test("a notice that went stale while queued is cancelled before it is sent, not delivered", async () => {
  const taskId = await newTask();
  await apply(await assign(taskId));
  const [notice] = await notices(taskId);
  await apply({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId: s1, taskId, expectedTaskVersion: (await task(taskId)).version,
    reason: "按 Run 做" });
  await assert.rejects(messages.preflightDispatch(p, notice.message_id), (error: DomainError) => error.code === "ASSIGNMENT_NOTICE_STALE");
  assert.equal(await messages.cancelStaleAssignmentNotice(p, notice.message_id), true);
  const after = (await notices(taskId))[0];
  assert.equal(after.state, "cancelled"); assert.match(after.blocked_reason, /^ASSIGNMENT_NOTICE_STALE: /);
  await pool.query("DELETE FROM session_line_entry WHERE project_id=$1 AND task_id=$2", [p, taskId]);
});

test("the Session confirms in the notice's Turn, the provider refuses it: the notice is sent again, and only a Task change or a Run withdraws it", async () => {
  const taskId = await newTask();
  await apply(await assign(taskId));
  const [notice] = await notices(taskId);
  await rateLimited(notice.message_id, () => acknowledge(taskId));
  assert.equal((await assignment(taskId)).state, "accepted");
  await messages.preflightDispatch(p, notice.message_id);
  assert.equal((await notices(taskId))[0].state, "queued", "still waits to wake the Session to go on");
  await apply({ type: "task.cancel", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "不做了" });
  assert.equal((await notices(taskId))[0].state, "cancelled", "cancelled while it waited: not sent");

  // The confirmation is saved only after the Turn came back refused: the notice waiting to be sent again still stays.
  const late = await newTask();
  await apply(await assign(late));
  await rateLimited((await notices(late))[0].message_id);
  await acknowledge(late);
  assert.equal((await notices(late))[0].state, "queued", "this Session's own confirmation keeps the notice that will wake it");
  await apply({ type: "task.cancel", projectId: p, operationId: randomUUID(), taskId: late, expectedVersion: (await task(late)).version, reason: "不做了" });

  // Not confirmed, refused, then the Task changes: withdrawn on the spot, and the change says so.
  const unread = await newTask(false);
  await apply(await assign(unread));
  await rateLimited((await notices(unread))[0].message_id);
  const changed = await apply({ type: "task.update", projectId: p, operationId: randomUUID(), taskId: unread, expectedVersion: 1,
    title: "整理接口说明", content: "# 整理接口说明\n改了", owner: role, consumer: null, reason: "改" });
  assert.equal((await notices(unread))[0].state, "cancelled");
  assert.ok(changed.notices?.some(line => line.includes("已作废")), JSON.stringify(changed.notices));

  // Confirmed, refused, then the assigner opens a Run: the Run wakes the Session, the notice goes.
  const run = await newTask();
  await apply(await assign(run));
  await rateLimited((await notices(run))[0].message_id, () => acknowledge(run));
  const runId = randomUUID();
  await apply({ type: "runtime.run.reserve", projectId: p, operationId: randomUUID(), runId, taskId: run, sessionId: s1,
    expectedVersion: (await task(run)).version, input: "照验收写" });
  assert.equal((await notices(run))[0].state, "cancelled", "done once, by the Run");
  await runtime.rejectDispatch(p, runId, "test ends before any native dispatch");
});

test("the notice in work was given again to the same Session, then the provider refused its Turn: only the new one is sent", async () => {
  const taskId = await newTask();
  await apply(await assign(taskId));
  const [old] = await notices(taskId);
  await rateLimited(old.message_id, async () => apply(await assign(taskId)));
  const [, fresh] = await notices(taskId);
  await assert.rejects(messages.preflightDispatch(p, old.message_id), (error: DomainError) => error.code === "ASSIGNMENT_NOTICE_STALE",
    "it names the version before; nothing was confirmed, so it has nothing to wake the Session for");
  assert.equal(fresh.state, "queued");
  await drain(s1);
});

const observation = new SessionObservationService({ uow });
const words = { none: "没有通知到", undelivered: "没确定送到", delivered: "已送到", confirmed: "对方确认接手了" };
/** What every reading of the assignment says about the notice; all of them must say the same. */
async function told(taskId: string) {
  const detail = (await workflow.getTask(lead, p, taskId)).assignment, work = await readLeaderWorkTask(pool, p, taskId), session = await observation.assignment(lead, p, taskId);
  assert.deepEqual(work?.assignment?.notice, detail?.notice, "the work index and the Task"); assert.deepEqual(session?.notice, detail?.notice, "the Session page and the Task");
  // Each state is said in words as well, the same ones every time.
  const { words: said, ...notice } = detail?.notice ?? {}; assert.equal(said, detail?.notice && words[detail.notice.state]);
  return { notice: detail?.notice && notice as Omit<typeof detail.notice, "words">, nextAction: work!.nextAction };
}
const set = (messageId: string, state: string, reason: string | null = null) =>
  pool.query("UPDATE session_message SET state=$3,blocked_reason=$4,version=version+1 WHERE project_id=$1 AND message_id=$2", [p, messageId, state, reason]);
test("reading: assigned again to the same Session, it is the newer notice that counts", async () => {
  const taskId = await newTask(); await apply(await assign(taskId)); await apply(await assign(taskId));
  const [old, fresh] = await notices(taskId); assert.equal(old.state, "cancelled");
  assert.deepEqual((await told(taskId)).notice, { state: "undelivered", by: "message", messageId: fresh.message_id, reason: "还在排队" });
  await drain(s1);
});

const yes = { state: "confirmed", by: null, messageId: null, reason: null };
const none = (reason: string, by: string | null = null, messageId: string | null = null) => ({ state: "none", by, messageId, reason });

test("reading: waiting, stopped, in work, answered, put into a running Turn, withdrawn", async () => {
  const taskId = await newTask(); await apply(await assign(taskId));
  const messageId = (await notices(taskId))[0].message_id, by = "message";
  assert.deepEqual(await told(taskId), { notice: { state: "undelivered", by, messageId, reason: "还在排队" }, nextAction: "还没通知到：还在排队" });
  await messages.noteBlocked(p, messageId, "MESSAGE_BUDGET_EXHAUSTED: 额度用完");
  assert.deepEqual(await told(taskId), { notice: { state: "undelivered", by, messageId, reason: "MESSAGE_BUDGET_EXHAUSTED: 额度用完" }, nextAction: "还没通知到：MESSAGE_BUDGET_EXHAUSTED: 额度用完" });
  await rateLimited(messageId, async () => {
    const working = await told(taskId);
    assert.deepEqual(working.notice, { state: "delivered", by, messageId, reason: null }); assert.match(working.nextAction, /^等待承接者确认/);
  });
  assert.equal((await told(taskId)).notice?.state, "undelivered", "back in the queue: this time it was not told");
  for (const [state, reason, expected] of [["cancelled", "INTERJECTED: 已作为插话送入正在进行的这一轮（输入 x）", { state: "delivered", by, messageId, reason: null }],
    ["cancelled", "有人取消了", none("有人取消了", by, messageId)], ["cancelled", null, none("通知被取消", by, messageId)]] as const) {
    const one = await newTask(); await apply(await assign(one)); const id = (await notices(one))[0].message_id; await set(id, state, reason);
    assert.deepEqual((await told(one)).notice, { ...expected, messageId: id });
  }
  const answered = await newTask(); await apply(await assign(answered)); const id = (await notices(answered))[0].message_id;
  await messages.beginDispatch(p, id, randomUUID(), randomUUID(), "b".repeat(64)); await messages.bindTurn(p, id, { id: `turn-${id}`, status: "inProgress" } as never);
  await messages.settle(p, id, { id: `turn-${id}`, status: "completed", completedAtUtc: new Date().toISOString() } as Parameters<SessionMessageService["settle"]>[2], "看到了");
  assert.deepEqual((await told(answered)).notice, { state: "delivered", by, messageId: id, reason: null }, "it answered without confirming");
  await drain(s1);
});

test("reading: a service that only reads its database opens no Session, and what was saved about the wait does not say that it will", async () => {
  const taskId = await newTask(); await apply(await assign(taskId)); const messageId = (await notices(taskId))[0].message_id;
  await messages.noteBlocked(p, messageId, "RECOVERY_BLOCKED: 模型服务一时没有容量，会话暂停着，会自动恢复。恢复后，话会按先后顺序自动送过去。");
  assert.match((await told(taskId)).nextAction, /，会自动恢复/);
  const reading = new pg.Pool({ connectionString: url, options: `-c search_path=${schema} -c default_transaction_read_only=on` });
  try {
    const work = await readLeaderWorkTask(reading, p, taskId), detail = await new WorkflowService({ ...deps, uow: new PostgresUnitOfWork(reading) }).getTask(lead, p, taskId);
    const now = "RECOVERY_BLOCKED: 模型服务一时没有容量，先停着。这个服务现在只能看，要等装上新版才会恢复。恢复后，话会按先后顺序自动送过去。";
    assert.deepEqual([work!.nextAction, work!.assignment!.notice!.reason, detail.assignment!.notice!.reason], [`还没通知到：${now}`, now, now]);
  } finally { await reading.end(); }
  await drain(s1);
});

test("reading: nobody was told, and why", async () => {
  for (const [target, recipient, reason] of [[{ kind: "owned", sessionId: s1 }, "lead", "派给自己"], [{ kind: "external", linkId: link }, "outside", "接手方在外部"],
    [{ kind: "owned", sessionId: s1 }, null, "没写接手人"]] as const) {
    const taskId = await newTask(); await apply(await assign(taskId, target, recipient));
    const read = await told(taskId); assert.deepEqual(read.notice, none(reason));
    if (reason === "派给自己") assert.match(read.nextAction, /^等待承接者确认/, "nobody else is to be told"); else assert.equal(read.nextAction, `还没通知到：${reason}`);
  }
  refuseMessages = true; const ruled = await newTask(); try { await apply(await assign(ruled)); } finally { refuseMessages = false; }
  assert.deepEqual((await told(ruled)).notice, none("没有自动通知的记录，可能有人手工说过"));
  const changed = await newTask(false); await apply(await assign(changed)); const [notice] = await notices(changed);
  await apply({ type: "task.update", projectId: p, operationId: randomUUID(), taskId: changed, expectedVersion: (await task(changed)).version,
    title: "整理接口说明", content: "# 整理接口说明\n改了", owner: role, consumer: null, reason: "改" });
  assert.equal((await notices(changed))[0].message_id, notice.message_id); assert.deepEqual((await told(changed)).notice, none("任务改过，要重新派"));
  const unassigned = await newTask(); assert.equal((await workflow.getTask(lead, p, unassigned)).assignment, null);
  const released = await newTask(); await apply(await assign(released));
  await apply({ type: "task.assignment.release", projectId: p, operationId: randomUUID(), taskId: released, expectedVersion: 1, reason: "先不做" });
  assert.equal((await told(released)).notice, undefined, "a released assignment asks nobody for anything");
  await drain(s1);
});

test("reading: only a Turn that began counts as told; what will not be sent again does not say it waits", async () => {
  const by = "message", one = async (actorId: string) => { const sessionId = await newSession(actorId), taskId = await newTask(); await apply(await assign(taskId, { kind: "owned", sessionId }));
    return { taskId, messageId: (await notices(taskId))[0].message_id as string, operationId: randomUUID() }; };
  const begin = (item: { messageId: string; operationId: string }) => messages.beginDispatch(p, item.messageId, randomUUID(), item.operationId, "c".repeat(64));
  const refused = await one("refused"); await begin(refused);
  assert.deepEqual(await told(refused.taskId), { notice: { state: "undelivered", by, messageId: refused.messageId, reason: "正在送" }, nextAction: "还没通知到：正在送" });
  assert.equal(await messages.noteDispatchRetry(p, refused.messageId, refused.operationId, "SESSION_INPUT_BUSY: another input", null), true);
  assert.deepEqual((await told(refused.taskId)).notice, { state: "undelivered", by, messageId: refused.messageId, reason: "SESSION_INPUT_BUSY: another input" });
  await messages.failBeforeStart(p, refused.messageId, "thread cannot be resumed");
  assert.deepEqual((await told(refused.taskId)).notice, { state: "undelivered", by, messageId: refused.messageId, reason: "没送进去：thread cannot be resumed。不会自动再送，要重新派" });

  const broken = await one("broken"), id = `turn-${broken.messageId}`; await begin(broken); await messages.bindTurn(p, broken.messageId, { id, status: "inProgress" } as never);
  assert.equal((await told(broken.taskId)).notice?.state, "delivered");
  await messages.settle(p, broken.messageId, { id, status: "failed", completedAtUtc: new Date().toISOString(),
    error: { category: "native_failure", providerCode: null, httpStatus: null, summary: "tool crashed" } } as Parameters<SessionMessageService["settle"]>[2], null);
  const stopped = (await told(broken.taskId)).notice; assert.equal(stopped?.state, "undelivered"); assert.match(stopped?.reason ?? "", /^那一轮没跑完：.+。对方可能读过。不会自动再送，要重新派$/);

  const lost = await one("lost"); await begin(lost); await messages.markUnknown(p, lost.messageId, "connection lost");
  assert.deepEqual((await told(lost.taskId)).notice, { state: "undelivered", by, messageId: lost.messageId, reason: "送没送到还不清楚。先核对原来那一轮，别急着重新派" });
});

const reserve = async (taskId: string, sessionId = s1) => { const runId = randomUUID(); await apply({ type: "runtime.run.reserve", projectId: p, operationId: randomUUID(), runId, taskId, sessionId,
  expectedVersion: (await task(taskId)).version, input: "照验收写" }); return runId; };
const restart = async (taskId: string) => { await again(taskId); await apply({ type: "task.start", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "接着改" }); };
const again = async (taskId: string) => apply({ type: "task.reopen", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "重来" });

test("reading: a Run told it once its Turn began; what the Run and the Delivery write into the Task is not a change of it", async () => {
  const run = async (taskId: string) => runtime.rejectDispatch(p, await reserve(taskId), "test ends before any native dispatch");
  const direct = await newTask(); await apply(await assign(direct)); const runId = await reserve(direct);
  assert.deepEqual((await told(direct)).notice, { state: "undelivered", by: "run", messageId: null, reason: "Run 还没开始" });
  await runtime.rejectDispatch(p, runId, "no such model");
  const failed = await told(direct); assert.equal(failed.notice?.state, "none"); assert.equal(failed.notice?.by, "run"); assert.match(failed.notice?.reason ?? "", /^Run 没开起来：.*no such model/);
  const halted = await newTask(); await apply(await assign(halted)); const haltedRun = await reserve(halted);
  await apply({ type: "runtime.run.stop", projectId: p, operationId: randomUUID(), runId: haltedRun, expectedVersion: 1, reason: "先停一下" });
  const left = await told(halted); assert.equal(left.notice?.state, "none"); assert.match(left.nextAction, /^上一个 Run 已按请求停止（先停一下），不是待返工；还没通知到：Run 没开起来：.*先停一下/);
  const own = await newSession("runs"), begun = await newTask(); await apply(await assign(begun, { kind: "owned", sessionId: own })); const begunId = await reserve(begun, own);
  await runtime.beginDispatch(p, begunId); assert.equal((await told(begun)).notice?.reason, "Run 还没开始", "sent, not answered yet");
  await runtime.bindTurn(p, begunId, { id: `turn-${begunId}`, status: "inProgress" } as never,
    { kind: "startReply", operationId: (await uow.read(p, r => r.getRuntimeRun(begunId)))!.operationId });
  assert.deepEqual((await told(begun)).notice, { state: "delivered", by: "run", messageId: null, reason: null }, "its Turn began");
  await runtime.recordTurn(p, begunId, `turn-${begunId}`, "failed", "tool crashed");
  await apply({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId: own, taskId: begun, expectedTaskVersion: (await task(begun)).version, reason: "再做一次" });
  assert.deepEqual((await told(begun)).notice, none("排在队伍里，轮到时会通知", "line"), "the Run before told it of the work before, not of this turn");
  await pool.query("UPDATE session_line_entry SET state='suspended',suspend_reason='CAPABILITY_LACKING: no browser' WHERE project_id=$1 AND task_id=$2", [p, begun]);
  assert.deepEqual((await told(begun)).notice, none("在队伍里停住了：CAPABILITY_LACKING: no browser", "line"));

  const confirmed = await newTask(); await apply(await assign(confirmed)); await acknowledge(confirmed);
  assert.deepEqual((await told(confirmed)).notice, yes);
  await run(confirmed); assert.notEqual((await assignment(confirmed)).taskRevisionId, (await task(confirmed)).currentRevisionId, "the Run froze a revision of its own");
  assert.deepEqual((await told(confirmed)).notice, yes, "still the Task it confirmed");

  const delivered = await newTask(); await apply(await assign(delivered)); await acknowledge(delivered);
  await apply({ type: "delivery.record", projectId: p, operationId: randomUUID(), taskId: delivered, expectedVersion: (await task(delivered)).version, artifactRef: "https://example.invalid/result",
    artifactRevision: "1", contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "照验收看过", reason: "交付" }, worker);
  assert.notEqual((await assignment(delivered)).taskRevisionId, (await task(delivered)).currentRevisionId); assert.deepEqual((await told(delivered)).notice, yes);
  await again(confirmed); assert.deepEqual((await told(confirmed)).notice, none("任务改过，要重新派"), "this one is a change");
  await drain(s1);
});

test("reading: in a Session line only the request of the turn it is at counts", async () => {
  const own = await newSession("lined"), line = await newTask(); await apply(await assign(line, { kind: "owned", sessionId: own }));
  await apply({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId: own, taskId: line, expectedTaskVersion: (await task(line)).version, reason: "按 Run 做" });
  const waits = none("排在队伍里，轮到时会通知", "line"), later = randomUUID();
  assert.deepEqual((await told(line)).notice, waits, "the line asks for itself; the notice that still waits is no longer what tells");
  const at = async (state: string, reason: string | null = null, messageId: string | null = later) =>
    pool.query("UPDATE session_line_entry SET state=$3::text,step=CASE WHEN $3::text='starting' THEN 'confirm' END,suspend_reason=$4,message_id=$5 WHERE project_id=$1 AND task_id=$2", [p, line, state, reason, messageId]);
  await at("starting"); assert.deepEqual((await told(line)).notice, none("轮到了，正在通知", "line"), "its number is taken before it is written");
  await apply({ type: "session.message.post", projectId: p, operationId: randomUUID(), messageId: later, target: { kind: "owned", sessionId: own }, content: "请确认" });
  assert.deepEqual((await told(line)).notice, { state: "undelivered", by: "line", messageId: later, reason: "还在排队" });
  await at("suspended", "RECIPIENT_UNAVAILABLE: no identity", null);
  assert.deepEqual(await told(line), { notice: none("在队伍里停住了：RECIPIENT_UNAVAILABLE: no identity", "line"), nextAction: "还没通知到：在队伍里停住了：RECIPIENT_UNAVAILABLE: no identity" });
  await at("starting"); await messages.beginDispatch(p, later, randomUUID(), randomUUID(), "d".repeat(64)); await messages.bindTurn(p, later, { id: `turn-${later}`, status: "inProgress" } as never);
  assert.deepEqual((await told(line)).notice, { state: "delivered", by: "line", messageId: later, reason: null });
  await at("suspended", "CONFIRMATION_TIMEOUT: no answer");
  assert.deepEqual(await told(line), { notice: { state: "delivered", by: "line", messageId: later, reason: "在队伍里停住了：CONFIRMATION_TIMEOUT: no answer" }, nextAction: "已通知到，在队伍里停住了：CONFIRMATION_TIMEOUT: no answer" });
  await at("queued"); assert.deepEqual((await told(line)).notice, waits, "resumed: the request before says nothing about the one to come");
  await again(line); assert.deepEqual((await told(line)).notice, waits, "in a line it cannot be assigned again by hand: the line does it");
  await at("suspended", "CONFIRMATION_STALE: changed"); assert.deepEqual((await told(line)).notice, none("在队伍里停住了：CONFIRMATION_STALE: changed", "line"), "it was told of the Task before the change");
});

/** A Task waiting at the head of a line of its own, driven by the line's own commands. */
async function lined(actorId: string) {
  const sessionId = await newSession(actorId), taskId = await newTask();
  await apply({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId, taskId, expectedTaskVersion: (await task(taskId)).version, reason: "按 Run 做" });
  return atHead(sessionId, taskId);
}
function atHead(sessionId: string, taskId: string) {
  const entry = async () => (await uow.read(p, r => r.sessionLines!.getLiveSessionLineEntryForTask(taskId)))!;
  const step = async (command: { type: "line.suspend"; code: string; reason: string } | { type: "line.resume" | "line.remove"; reason: string } | { type: "line.advance"; to: "confirm" | "start" }) => {
    const { id: entryId, version: expectedVersion } = await entry(); await apply({ ...command, projectId: p, operationId: randomUUID(), entryId, expectedVersion }); };
  const begin = async () => { const { id: entryId, version: expectedVersion } = await entry(); await apply({ type: "line.begin", projectId: p, operationId: randomUUID(), entryId, expectedVersion,
    assignOperationId: randomUUID(), startOperationId: randomUUID(), reassignOperationId: randomUUID(), reserveOperationId: randomUUID(), messageId: randomUUID() }); };
  /** Its turn comes: it is assigned and asked, and the Turn that asks begins. */
  const ask = async (begun = false) => {
    if (!begun) await begin();
    const at = await entry(), messageId = at.messageId!, turnId = `turn-${messageId}`;
    await apply({ ...await assign(taskId, { kind: "owned", sessionId }), operationId: at.assignOperationId! });
    await apply({ type: "session.message.post", projectId: p, operationId: randomUUID(), messageId, target: { kind: "owned", sessionId }, content: "请确认" });
    await messages.beginDispatch(p, messageId, randomUUID(), randomUUID(), "e".repeat(64)); await messages.bindTurn(p, messageId, { id: turnId, status: "inProgress" } as never);
    return { messageId, turnId };
  };
  return { sessionId, taskId, entry, begin, ask, suspend: (code: string, reason: string) => step({ type: "line.suspend", code, reason }), resume: () => step({ type: "line.resume", reason: "再试一次" }),
    remove: () => step({ type: "line.remove", reason: "先不排" }), advance: (to: "confirm" | "start") => step({ type: "line.advance", to }) };
}
const settled = (id: string, status: "completed" | "failed") => ({ id, status, completedAtUtc: new Date().toISOString(),
  ...(status === "failed" && { error: { category: "native_failure", providerCode: null, httpStatus: null, summary: "tool crashed" } }) }) as unknown as Parameters<SessionMessageService["settle"]>[2];

test("reading: a Turn that began and whose outcome is not known did tell it", async () => {
  const sessionId = await newSession("doubt"), taskId = await newTask(); await apply(await assign(taskId, { kind: "owned", sessionId })); const messageId = (await notices(taskId))[0].message_id;
  await messages.beginDispatch(p, messageId, randomUUID(), randomUUID(), "f".repeat(64)); await messages.bindTurn(p, messageId, { id: `turn-${messageId}`, status: "inProgress" } as never);
  await messages.markUnknown(p, messageId, "connection lost");
  assert.deepEqual(await told(taskId), { notice: { state: "delivered", by: "message", messageId, reason: "那一轮开始了，结果还不清楚。先核对那一轮，别急着重新派" },
    nextAction: "已通知到，那一轮开始了，结果还不清楚。先核对那一轮，别急着重新派" });
});

test("reading: a Turn that is proved never to have begun told nobody", async () => {
  const sessionId = await newSession("never"), taskId = await newTask(); await apply(await assign(taskId, { kind: "owned", sessionId })); const messageId = (await notices(taskId))[0].message_id;
  await messages.beginDispatch(p, messageId, randomUUID(), randomUUID(), "f".repeat(64)); await messages.bindTurn(p, messageId, { id: `turn-${messageId}`, status: "inProgress" } as never);
  await messages.markUnknown(p, messageId, "connection lost");
  const { startedAt } = (await uow.read(p, r => r.sessionMessages!.getSessionMessageProcessing(messageId)))!;
  const later = new SessionMessageService({ uow, ids, clock: { now: () => new Date(Date.now() + 86_400_000).toISOString() }, grantFor: async () => { throw new Error("not asked"); } });
  await later.failNeverStarted(p, messageId, { nativeTurnId: `turn-${messageId}`, newestTurnId: "turn-before", newestCompletedAtUtc: new Date(Date.parse(startedAt) - 60_000).toISOString(),
    processingStartedAt: new Date(startedAt).toISOString() });
  const { notice } = await told(taskId); assert.equal(notice?.state, "undelivered"); assert.match(notice?.reason ?? "", /^没送进去：Bound native Turn .+。不会自动再送，要重新派$/);
  assert.doesNotMatch(notice?.reason ?? "", /可能读过/, "nobody read it");
});

test("reading: a line that stopped because its request failed or is in doubt still says what became of the request", async () => {
  const broken = await lined("line-broken"), first = await broken.ask(); await messages.settle(p, first.messageId, settled(first.turnId, "failed"), null);
  await broken.suspend("MESSAGE_UNDELIVERED", "the confirmation request failed");
  const failed = (await told(broken.taskId)).notice; assert.equal(failed?.state, "undelivered"); assert.equal(failed?.by, "line"); assert.equal(failed?.messageId, first.messageId);
  assert.match(failed?.reason ?? "", /^在队伍里停住了：MESSAGE_UNDELIVERED: the confirmation request failed。那一轮没跑完：.+。对方可能读过$/);

  const lost = await lined("line-lost"), second = await lost.ask(); await messages.markUnknown(p, second.messageId, "connection lost");
  await lost.suspend("MESSAGE_UNDELIVERED", "the confirmation request unknown");
  assert.deepEqual((await told(lost.taskId)).notice, { state: "delivered", by: "line", messageId: second.messageId,
    reason: "在队伍里停住了：MESSAGE_UNDELIVERED: the confirmation request unknown。那一轮开始了，结果还不清楚。先核对那一轮，别急着重新派" });
});

test("reading: resumed and stopped again before its turn came, the request of the turn before does not count", async () => {
  const line = await lined("line-resumed"), { messageId, turnId } = await line.ask(); await messages.settle(p, messageId, settled(turnId, "completed"), "看到了");
  await line.suspend("CONFIRMATION_TIMEOUT", "no answer");
  assert.equal((await told(line.taskId)).notice?.state, "delivered", "stopped at the turn that asked");
  await line.resume(); await line.suspend("CAPABILITY_LACKING", "no browser");
  assert.deepEqual((await told(line.taskId)).notice, none("在队伍里停住了：CAPABILITY_LACKING: no browser", "line"), "nobody asked it since");
  await line.resume(); await line.ask(); assert.equal((await told(line.taskId)).notice?.state, "delivered", "asked again");
});

const checker: Principal = { actorId: "checker", projectIds: [p], permissions: all, decisions: true };
/** A Task `actorId` confirmed, on a Session that has a line; `inRun`: done in a Run, as the line needs to give it back. */
async function taken(actorId: string, inRun: boolean) {
  const sessionId = await newSession(actorId), taskId = randomUUID(), who: Principal = { ...worker, actorId };
  const other = await newTask(); await apply({ type: "line.append", projectId: p, operationId: randomUUID(), sessionId, taskId: other, expectedTaskVersion: (await task(other)).version, reason: "建队伍" });
  await atHead(sessionId, other).remove();
  await apply({ type: "task.create", projectId: p, operationId: randomUUID(), taskId, title: "整理接口说明", content: "# 整理接口说明", acceptance: "1. 说明能照着用", owner: role, consumer: checker.actorId });
  await apply({ type: "task.start", projectId: p, operationId: randomUUID(), taskId, expectedVersion: 1, reason: "start" });
  await apply(await assign(taskId, { kind: "owned", sessionId })); await acknowledge(taskId, who);
  const runs = async (runId: string, end = true) => { const turnId = `turn-${runId}`; await runtime.beginDispatch(p, runId);
    await runtime.bindTurn(p, runId, { id: turnId, status: "inProgress" } as never, { kind: "startReply", operationId: (await uow.read(p, r => r.getRuntimeRun(runId)))!.operationId });
    if (end) await runtime.recordTurn(p, runId, turnId, "completed", null); };
  let runId: string | null = null; if (inRun) { runId = await reserve(taskId, sessionId); await runs(runId); }
  const deliver = async (revision = "1") => { await apply({ type: "delivery.record", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, artifactRef: "https://example.invalid/result",
    artifactRevision: revision, contentHash: revision.repeat(64), technicalResult: "passed", technicalEvidence: "照验收看过", reason: "交付", ...(runId && revision === "1" && { runId }) }, who);
    return (await uow.read(p, r => r.listDeliveries(taskId))).at(-1)!.id; };
  const observe = (deliveryId: string, result: "used" | "failed" | "notUsed", condition: "passed" | "failed" | "notChecked") => apply({ type: "observation.record", projectId: p, operationId: randomUUID(), taskId, deliveryId,
    observer: checker.actorId, observerKind: "agent", result, evidence: "看过", reason: "照着做打不开", conditionResults: [condition === "failed" ? { number: 1, result: condition, reason: "打不开" } : { number: 1, result: condition }] }, checker);
  return { sessionId, taskId, who, runs, deliver, observe };
}

test("reading: a Delivery sent back is news to whoever confirmed the work, until something told them", async () => {
  const back = none("交付被退回了，没有自动通知的记录，可能有人手工说过"), work = await taken("sent-back", false), first = await work.deliver();
  assert.deepEqual((await told(work.taskId)).notice, yes, "handed over");
  await work.observe(first, "notUsed", "notChecked"); assert.deepEqual((await told(work.taskId)).notice, yes, "not checked yet sends nothing back");
  await work.observe(first, "failed", "failed"); assert.deepEqual((await told(work.taskId)).notice, back);
  await work.observe(first, "used", "passed"); assert.deepEqual((await told(work.taskId)).notice, yes, "looked at again, it is good after all");
  await work.observe(first, "failed", "failed"); assert.deepEqual((await told(work.taskId)).notice, back);
  await work.deliver("2"); assert.deepEqual((await told(work.taskId)).notice, yes, "delivered again: the one sent back is no longer the one that counts");

  const later = await taken("sent-back-later", false), unchecked = await later.deliver(); await later.observe(unchecked, "notUsed", "notChecked");
  await restart(later.taskId); await apply(await assign(later.taskId, { kind: "owned", sessionId: later.sessionId })); await acknowledge(later.taskId, later.who); await later.runs(await reserve(later.taskId, later.sessionId));
  assert.deepEqual((await told(later.taskId)).notice, yes); await later.observe(unchecked, "failed", "failed");
  assert.deepEqual((await told(later.taskId)).notice, back, "a Run from when it was only not checked yet was not told of this");
});

test("reading: assigned again after it was sent back, the new assignment's own notice and confirmation count", async () => {
  const back = none("交付被退回了，没有自动通知的记录，可能有人手工说过");
  /** The notice of the latest assignment, from the queue to the confirmation. */
  const follows = async (taskId: string, who: Principal) => {
    const { message_id: messageId } = (await notices(taskId)).at(-1)!, turnId = `turn-${messageId}`, notice = async () => (await told(taskId)).notice;
    assert.deepEqual(await notice(), { state: "undelivered", by: "message", messageId, reason: "还在排队" });
    await messages.beginDispatch(p, messageId, randomUUID(), randomUUID(), "f".repeat(64)); await messages.bindTurn(p, messageId, { id: turnId, status: "inProgress" } as never);
    assert.deepEqual(await notice(), { state: "delivered", by: "message", messageId, reason: null });
    await acknowledge(taskId, who); assert.deepEqual(await notice(), yes); await messages.settle(p, messageId, settled(turnId, "completed"), "看到了");
  };
  const work = await taken("reopened", false), first = await work.deliver(); await work.observe(first, "failed", "failed");
  await restart(work.taskId); await apply(await assign(work.taskId, { kind: "owned", sessionId: work.sessionId })); await follows(work.taskId, work.who);
  await work.observe(first, "used", "passed"); await work.observe(first, "failed", "failed");
  assert.deepEqual((await told(work.taskId)).notice, back, "good in between, then sent back after that confirmation");

  // Not reopened, only named anew, which a started Task allows: also a revision with nothing done on it yet, and the one sent back is still the latest.
  const revised = await taken("revised", false); await revised.observe(await revised.deliver(), "failed", "failed");
  await apply({ type: "task.update", projectId: p, operationId: randomUUID(), taskId: revised.taskId, expectedVersion: (await task(revised.taskId)).version, title: "接口说明：先写怎么打开", content: "# 整理接口说明",
    acceptance: "1. 说明能照着用", owner: role, consumer: checker.actorId, reason: "说清楚" });
  assert.deepEqual((await told(revised.taskId)).notice, none("任务改过，要重新派"));
  await apply(await assign(revised.taskId, { kind: "owned", sessionId: revised.sessionId })); await follows(revised.taskId, revised.who);

  const stopped = await taken("rework-broke", false); await stopped.observe(await stopped.deliver(), "failed", "failed"); await restart(stopped.taskId);
  await apply(await assign(stopped.taskId, { kind: "owned", sessionId: stopped.sessionId })); await drain(stopped.sessionId); await runtime.rejectDispatch(p, await reserve(stopped.taskId, stopped.sessionId), "no such model");
  assert.match((await told(stopped.taskId)).notice?.reason ?? "", /^Run 没开起来：.*no such model/, "its rework Run never began");
  const next = await newSession("takes-over"); await apply(await assign(stopped.taskId, { kind: "owned", sessionId: next }, "takes-over")); await follows(stopped.taskId, { ...worker, actorId: "takes-over" });
});

test("reading: rework in a line is told by the line's request and by the Run, not by the Run that was sent back", async () => {
  const work = await taken("rework", true); await work.observe(await work.deliver(), "failed", "failed");
  const line = atHead(work.sessionId, work.taskId); assert.equal((await line.entry()).source, "rework");
  assert.deepEqual((await told(work.taskId)).notice, none("排在队伍里，轮到时会通知", "line"));
  await line.begin(); assert.deepEqual((await told(work.taskId)).notice, none("轮到了，正在通知", "line"));
  const { messageId, turnId } = await line.ask(true); assert.deepEqual((await told(work.taskId)).notice, { state: "delivered", by: "line", messageId, reason: null });
  await line.advance("confirm"); await acknowledge(work.taskId, work.who); await messages.settle(p, messageId, settled(turnId, "completed"), "看到了"); await line.advance("start");
  const { reserveOperationId, id: entryId } = await line.entry(), runId = randomUUID();
  await apply({ type: "runtime.run.reserve", projectId: p, operationId: reserveOperationId!, runId, taskId: work.taskId, sessionId: work.sessionId, expectedVersion: (await task(work.taskId)).version, input: "返工" });
  await apply({ type: "line.started", projectId: p, operationId: randomUUID(), entryId, expectedVersion: (await line.entry()).version, runId });
  assert.deepEqual((await told(work.taskId)).notice, yes, "confirmed since it came back: a Run that has not begun takes nothing from that");
  await work.runs(runId); assert.deepEqual((await told(work.taskId)).notice, yes);

  // Reopened as well, the line assigns it once more on the revision it starts, which nobody confirms: the request told it, whatever becomes of the Run.
  const anew = await taken("rework-anew", true); await anew.observe(await anew.deliver(), "failed", "failed"); await again(anew.taskId);
  const its = atHead(anew.sessionId, anew.taskId), heard = await its.ask(); await its.advance("confirm"); await acknowledge(anew.taskId, anew.who); await messages.settle(p, heard.messageId, settled(heard.turnId, "completed"), "看到了");
  await its.advance("start"); const at = await its.entry(), second = randomUUID(), byLine = { state: "delivered", by: "line", messageId: heard.messageId, reason: null };
  await apply({ type: "task.start", projectId: p, operationId: at.startOperationId!, taskId: anew.taskId, expectedVersion: (await task(anew.taskId)).version, reason: "返工" });
  await apply({ ...await assign(anew.taskId, { kind: "owned", sessionId: anew.sessionId }), operationId: at.reassignOperationId! });
  await apply({ type: "runtime.run.reserve", projectId: p, operationId: at.reserveOperationId!, runId: second, taskId: anew.taskId, sessionId: anew.sessionId, expectedVersion: (await task(anew.taskId)).version, input: "返工" });
  await apply({ type: "line.started", projectId: p, operationId: randomUUID(), entryId: at.id, expectedVersion: at.version, runId: second });
  assert.deepEqual((await told(anew.taskId)).notice, byLine, "the Run is only asked for");
  await runtime.rejectDispatch(p, second, "no such model"); assert.deepEqual((await told(anew.taskId)).notice, byLine, "the Run never began");

  const doubt = await taken("rework-doubt", true); await doubt.observe(await doubt.deliver(), "failed", "failed");
  const broke = atHead(doubt.sessionId, doubt.taskId), half = await broke.ask(); await messages.settle(p, half.messageId, settled(half.turnId, "failed"), null);
  await broke.suspend("MESSAGE_UNDELIVERED", "the confirmation request failed"); await broke.remove(); const half2 = (await told(doubt.taskId)).notice;
  assert.equal(half2?.state, "undelivered"); assert.equal(half2?.by, "line"); assert.match(half2?.reason ?? "", /^那一轮没跑完：.+。对方可能读过。不会自动再送，要重新派$/, "out of the line, nothing asks again");

  const left = await taken("rework-left", true), leftDelivery = await left.deliver(); await left.observe(leftDelivery, "failed", "failed");
  const gone = atHead(left.sessionId, left.taskId), asked = await gone.ask(); await messages.settle(p, asked.messageId, settled(asked.turnId, "completed"), "看到了");
  await gone.suspend("CONFIRMATION_TIMEOUT", "no answer"); await gone.remove();
  assert.deepEqual((await told(left.taskId)).notice, { state: "delivered", by: "line", messageId: asked.messageId, reason: null }, "out of the line, and it was told");
  await left.observe(leftDelivery, "failed", "failed"); assert.equal((await told(left.taskId)).notice?.state, "delivered", "said once more, with nothing good in between, is not sent back once more");
  await left.observe(leftDelivery, "used", "passed"); await left.observe(leftDelivery, "failed", "failed");
  assert.deepEqual((await told(left.taskId)).notice, none("交付被退回了，没有自动通知的记录，可能有人手工说过"), "good in between, then sent back again: what told them was the time before");
  const never = await taken("rework-never", true); await never.observe(await never.deliver(), "failed", "failed"); await atHead(never.sessionId, never.taskId).remove();
  assert.deepEqual((await told(never.taskId)).notice, none("交付被退回了，没有自动通知的记录，可能有人手工说过"), "taken out before its turn: the Run on record is the one that was sent back");
});

test("reading: what the line asked counts for the assignment it asked about, reopened or not, and not for one made by hand after it", async () => {
  /** Sent back, asked by the line and told, no answer, taken out of the line. */
  const asked = async (actorId: string, reopened = false) => {
    const work = await taken(actorId, true); await work.observe(await work.deliver(), "failed", "failed"); if (reopened) await again(work.taskId);
    const line = atHead(work.sessionId, work.taskId), { messageId, turnId } = await line.ask(); await messages.settle(p, messageId, settled(turnId, "completed"), "看到了");
    await line.suspend("CONFIRMATION_TIMEOUT", "no answer"); await line.remove(); assert.deepEqual((await told(work.taskId)).notice, { state: "delivered", by: "line", messageId, reason: null });
    return work;
  };
  const change = async (taskId: string) => apply({ type: "task.update", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, title: "接口说明：先写怎么打开", content: "# 整理接口说明",
    acceptance: "1. 说明能照着用", owner: role, consumer: checker.actorId, reason: "说清楚" });
  // Reopened before its turn came, it is not started again: there is no Delivery that counts, and it was told all the same.
  await asked("asked-reopened", true);

  const unnamed = await asked("asked-unnamed"); await change(unnamed.taskId); await apply(await assign(unnamed.taskId, { kind: "owned", sessionId: unnamed.sessionId }, null));
  assert.deepEqual((await told(unnamed.taskId)).notice, none("没写接手人"), "nobody was told of the new one");
  const broke = await asked("asked-broke"); await change(broke.taskId); await apply(await assign(broke.taskId, { kind: "owned", sessionId: broke.sessionId }));
  await drain(broke.sessionId); await runtime.rejectDispatch(p, await reserve(broke.taskId, broke.sessionId), "no such model");
  assert.match((await told(broke.taskId)).notice?.reason ?? "", /^Run 没开起来：.*no such model/, "its own notice was not sent and its Run never began");
});

test("a page of Tasks asks once for all notices", async () => {
  const ids: string[] = []; for (let i = 0; i < 12; i += 1) { const taskId = await newTask(); await apply(await assign(taskId)); ids.push(taskId); }
  let asked = 0; const counting = { query: ((...args: unknown[]) => { asked += 1; return (pool.query as (...a: unknown[]) => unknown)(...args); }) as typeof pool.query };
  const found = await readAssignmentNotices(counting, p, ids);
  assert.equal(asked, 1); assert.deepEqual([...found.keys()].sort(), [...ids].sort());
  const listed = new Map<string, unknown>(); let cursor: string | undefined;
  do { const page = await readLeaderWorkTasks(pool, p, { view: "tasks", limit: 50, ...(cursor && { cursor }) }); for (const item of page.items) listed.set(item.taskId, item.assignment?.notice); cursor = page.nextCursor ?? undefined; } while (cursor);
  for (const id of ids) assert.deepEqual(listed.get(id), found.get(id));
  assert.deepEqual(await readAssignmentNotices(counting, p, []), new Map()); assert.equal(asked, 1, "nothing asked for nothing");
  await drain(s1);
});

test("rows from before: the Task ended and its assignment was never confirmed; every reading says released, the row stays", async () => {
  const old = async (state: "assigned" | "accepted") => {
    const taskId = await newTask(); await apply({ type: "task.cancel", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "不做了" });
    await pool.query(`INSERT INTO task_session_assignment(project_id,task_id,version,task_revision_id,target_kind,target_id,recipient_actor_id,state,ack_method,ack_actor_id,ack_observer_actor_id,ack_evidence,ack_at,actor_id,reason,updated_at)
      VALUES($1,$2,1,$3,'owned',$4,'worker2',$5::text,CASE WHEN $5='accepted' THEN 'direct' END,CASE WHEN $5='accepted' THEN 'worker2' END,CASE WHEN $5='accepted' THEN 'worker2' END,CASE WHEN $5='accepted' THEN '读了' END,CASE WHEN $5='accepted' THEN now() END,'lead','当时派的',now())`,
      [p, taskId, (await task(taskId)).currentRevisionId, s2, state]);
    return taskId;
  };
  const row = async (id: string) => (await pool.query("SELECT * FROM task_session_assignment WHERE project_id=$1 AND task_id=$2", [p, id])).rows[0];
  const readings = async (id: string) => [await workflow.getTaskAssignment(lead, p, id), (await workflow.getTask(lead, p, id)).assignment, await observation.assignment(lead, p, id)].map(a => [a?.state, a?.reason, a?.version]);
  const shown = async () => (await observation.snapshot(lead, p, `owned:${s2}`)).assignments.map(a => a.task.id);
  const left = await old("assigned"), took = await old("accepted"), before = await row(left);
  assert.deepEqual(await readings(left), Array(3).fill(["released", "任务已结束", 1])); assert.equal((await readLeaderWorkTask(pool, p, left))?.assignment?.state, "released");
  assert.deepEqual(await readings(took), Array(3).fill(["accepted", "当时派的", 1])); assert.equal((await readLeaderWorkTask(pool, p, took))?.assignment?.state, "accepted");
  const listed = await shown(); assert.ok(!listed.includes(left)); assert.ok(listed.includes(took));
  assert.equal((await told(left)).notice, undefined);
  assert.deepEqual(await row(left), before, "read, not written");
});

test("a Session page shows open assignments first, and says there are more only when an open one is left out", async () => {
  const page = async () => { const snapshot = (await observation.snapshot(lead, p, `owned:${s2}`));
    return { ids: snapshot.assignments.map(a => a.task.id), more: snapshot.metadata.limitations.some(line => line.startsWith("分派首屏")) }; };
  const to2 = { kind: "owned", sessionId: s2 } as const, open = await newTask(); await apply(await assign(open, to2));
  for (let i = 0; i < 21; i += 1) { const taskId = await newTask(); await apply(await assign(taskId, to2)); await acknowledge(taskId, { ...worker, actorId: "worker2" });
    await apply({ type: "task.cancel", projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "不做了" }); }
  const ended = await page(); assert.equal(ended.ids[0], open, "the oldest, and the only one still open"); assert.equal(ended.ids.length, 20); assert.equal(ended.more, false, "what is left out has ended");
  for (let i = 0; i < 20; i += 1) await apply(await assign(await newTask(), to2));
  const many = await page(); assert.equal(many.ids.length, 20); assert.equal(many.more, true); await drain(s2);
});

test("a Task that was confirmed, ended and reopened is one nobody has taken on", async () => {
  const taskId = await newTask(); await apply(await assign(taskId)); await acknowledge(taskId);
  const ready = async () => (await readWorkBoard(pool, p)).readyNotQueued.some(item => item.taskId === taskId);
  for (const type of ["task.cancel", "task.reopen"] as const) await apply({ type, projectId: p, operationId: randomUUID(), taskId, expectedVersion: (await task(taskId)).version, reason: "改主意" });
  assert.equal((await assignment(taskId)).state, "accepted", "kept: it says who did it"); assert.equal(await ready(), true);
  assert.equal((await readLeaderWorkTask(pool, p, taskId))?.phase, "unassigned", "as the work index says");
  await apply(await assign(taskId)); assert.equal(await ready(), false); await drain(s1);
});

test("customer words before a notice go first; a notice stopped by the assigner's budget does not hold back what comes after", async () => {
  await drain(s1);
  const say = async (content: string) => {
    const messageId = randomUUID();
    await apply({ type: "session.message.post", projectId: p, operationId: randomUUID(), messageId, target: { kind: "owned", sessionId: s1 }, content }, customer);
    return messageId;
  };
  const before = await say("先看这个");
  const taskId = await newTask();
  await apply(await assign(taskId));
  const [notice] = await notices(taskId);
  const after = await say("再看这个");
  const head = async () => (await messages.pending(p, 30, 0)).filter(m => m.target.kind === "owned" && m.target.sessionId === s1).map(m => m.id);
  assert.deepEqual(await head(), [before], "the customer's earlier words go first");
  await pool.query(`UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND message_id=$2`, [p, before]);
  assert.deepEqual(await head(), [notice.message_id], "then the notice; what came after waits behind it");
  await messages.noteBlocked(p, notice.message_id, "MESSAGE_BUDGET_EXHAUSTED: 此发送人与会话的普通回复额度已用完，消息保留待处理。");
  assert.deepEqual((await head()).sort(), [notice.message_id, after].sort(), "a notice the assigner's budget stops does not hold the customer back");
  await messages.noteBlocked(p, notice.message_id, "EXECUTION_PROFILE_NOT_ALLOWED: no grant");
  assert.ok((await head()).includes(after));
  await drain(s1);
});

test("a seat moving to another Session leaves the notice where the assignment is", async () => {
  const taskId = await newTask();
  await apply(await assign(taskId));
  const left = await uow.read(p, r => r.seats.unprocessed(s1));
  const [notice] = await notices(taskId);
  assert.deepEqual(left.find(item => item.messageId === notice.message_id), { messageId: notice.message_id, leftReason: "SYSTEM_OWNED" });
  await drain(s1);
});
