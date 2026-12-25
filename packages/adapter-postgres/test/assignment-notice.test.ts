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
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { readLeaderWorkTask } from "../src/work-index.ts";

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
  for (const sessionId of [s1, s2]) {
    await apply({ type: "runtime.session.reserve", projectId: p, operationId: randomUUID(), sessionId, roleId: role, cwd: `/tmp/notice-${sessionId}`,
      authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
    await runtime.beginSessionCreate(p, sessionId);
    const saved = (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
    await runtime.bindSession(p, sessionId, { owner: "evoloop-codex-app-server", projectId: p, sessionId, roleId: role, cwd: `/tmp/notice-${sessionId}`,
      authorizationScope: "project", nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
      resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
        executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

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
