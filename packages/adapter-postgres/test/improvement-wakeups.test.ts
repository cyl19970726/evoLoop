// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// 改进任务 that stand still, and those the user has to agree to: real commands on a real database, under a clock the test sets. What is asserted is what
// each one finds in their Session or in 等你处理, and that a restart changes nothing about it.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService, type WorkflowDependencies } from "@evoloop/core";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { ImprovementPump, type ImprovementPumpDeps } from "../../../apps/coordinator/src/improvement-tasks/pump.ts";
import { LiveUseReminder } from "../../../apps/coordinator/src/completion/live-use-reminder.ts";
import { postAttentionMessage } from "../../../apps/coordinator/src/session-attention/pump.ts";
import { managedSessionOf } from "../../../apps/coordinator/src/task-attention/recheck.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `wake_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool, { lead: async () => true });
const projectId = randomUUID(), leadRole = randomUUID(), retroRole = randomUUID(), deskRole = randomUUID();
/** `early` has the Role `night` has, and is not in the team file. */
const seats = { lead: randomUUID(), retro: randomUUID(), night: randomUUID(), early: randomUUID() };
const METHOD = "method-improve-one-thing", MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** The clock starts tomorrow, for the database has times of its own that must not lie after it. */
let clock = Date.parse(`${new Date(Date.now() + DAY).toISOString().slice(0, 10)}T02:00:00.000Z`);
const now = () => new Date(clock).toISOString(), pass = (ms: number) => { clock += ms; };
const day = (n: number) => new Date(clock + n * DAY).toISOString().slice(0, 10), at = (n: number) => new Date(clock + n * DAY).toISOString();
type Settings = NonNullable<Awaited<ReturnType<NonNullable<WorkflowDependencies["improvementTasks"]>>>>;
const on: Settings = { leaderRoleId: null, owner: "person", timeZone: "Asia/Shanghai", sender: "herald", everyMs: DAY };
let settings: () => Promise<Settings | null> = async () => on;
const hash = (body: string) => createHash("sha256").update(body).digest("hex");
const who = (actorId: string, more: Partial<Principal> = {}): Principal => ({ actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true,
  decisionSubject: `local-${actorId}`, ...more });
const lead = who("leader-actor"), retro = who("retro-actor"), night = who("night-actor"), early = who("early-actor"), user = who("person", { identityKind: "human" });
const herald = who("herald", { permissions: ["task", "session"], decisions: false }), crier = who("crier", { permissions: ["task", "session"], decisions: false });
/** Those the service may write as, now and before; and who is in the identity file. */
const senders = ["herald", "crier"], people = [lead, retro, night, user, herald, crier];
const deps: WorkflowDependencies = { uow, clock: { now }, ids: { next: randomUUID }, hasher: { hash }, decisionRequestRecipients: people,
  sessionLineBusinessActor: async (_project, sessionId) => sessionId === seats.night ? "night-actor" : null,
  taskMethods: { describe: async name => name === METHOD ? { name, title: "改进任务", maturity: "trial", parts: ["document"] } : null, resultReviewer: () => null },
  memberRegistered: async () => true, canReceiveHandoff: async () => true, projectOwner: async () => "person", improvementTasks: async () => settings() };
const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);

before(async () => {
  await migrate(url!, schema);
  await apply({ type: "project.create", title: "Woken when it is due" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const [role, proposal] of [[leadRole, { templateKey: "lead", title: "Lead" }], [retroRole, { templateKey: "cognition", title: "复盘" }], [deskRole, { roleClass: "business", title: "值班助理" }]] as const) {
      const revision = randomUUID();
      await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
        VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, role, revision]);
      await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
        VALUES($1,$2,$3,1,'trial',$4,'lead','trial',now(),now()+interval '1 day')`, [projectId, role, revision, proposal]);
    }
    await client.query("COMMIT");
  } finally { client.release(); }
  for (const [sessionId, roleId, by] of [[seats.lead, leadRole, lead], [seats.retro, retroRole, retro], [seats.night, deskRole, night], [seats.early, deskRole, early]] as const) {
    await apply({ type: "runtime.session.reserve", sessionId, roleId, cwd: "/tmp/wake", authorizationScope: `seat:${sessionId}`, sandbox: "danger-full-access", approvalPolicy: "never" }, by);
    await runtime.beginSessionCreate(projectId, sessionId);
    const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)))!;
    await runtime.bindSession(projectId, sessionId, { owner: "evoloop-codex-app-server", projectId, sessionId, roleId, cwd: "/tmp/wake",
      authorizationScope: saved.authorizationScope, nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
      resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  }
  // The team is written directly: team.configure has its own tests.
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'owner','seed',now())", [projectId, { routes: [], members: [
    { name: "leader", roleId: leadRole, actorId: "leader-actor", sessionId: seats.lead }, { name: "retro", roleId: retroRole, actorId: "retro-actor", sessionId: seats.retro },
    { name: "night", roleId: deskRole, actorId: "night-actor", sessionId: seats.night }] }]);
});
after(async () => {
  await pool.end();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
});

/** One that failed half way does not hold the place for the tests after it. */
afterEach(async () => {
  settings = async () => on; away.clear(); refusing.clear(); gone.clear(); logged.length = 0; lost = false;
  const left = (await pool.query("SELECT task_id FROM task WHERE project_id=$1 AND state IN ('todo','in_progress')", [projectId])).rows;
  for (const { task_id: taskId } of left) await cancel(taskId);
  if (left.length) { await round(); await news(); }
});

const run = (data: Record<string, unknown>, by: Principal = lead): Promise<CommandResult> =>
  workflow.execute(by, { operationId: randomUUID(), ...data, projectId } as Command, [], undefined, undefined, true)
    .catch(error => ({ status: "rejected", operationId: "", code: (error as { code?: string }).code ?? "ERROR", message: String(error.message ?? error) }));
async function apply(data: Record<string, unknown>, by: Principal = lead) {
  const result = await run(data, by);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as Extract<CommandResult, { status: "applied" }>;
}
async function refused(code: string, data: Record<string, unknown>, by: Principal = lead) {
  const result = await run(data, by) as { status: string; code: string; message: string };
  assert.equal(result.code, code, JSON.stringify(result));
  return result.message;
}

const text = (more: { kind?: string; day?: string; change?: string; who?: string } = {}) => `## 出自哪件真事

上周三夜班的一次交接。

## 什么毛病

同一个问题被问了两遍。

## 改哪一样

哪一类：${more.kind ?? "做法"}
改到谁：${more.who ?? "night"}
要先问的：没有

改成：${more.change ?? "交接先写已经问过什么。"}

## 哪天装

${more.day ?? day(2)}

## 以前的数

一周里重复问了 7 次

## 谁提的

谁：night
原话在哪：交接记录第 3 条

关闭后下一步：无
`;
/** How long after one is registered the next thing happens: where it matters which came first, no two of them are at the same moment. */
let apart = 0;
async function create(content = text(), fields: Record<string, unknown> = {}) {
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "交接先写已经问过什么", owner: deskRole, consumer: "retro-actor", acceptance: "装的地方看得到新写法", completionBoundary: "used", method: METHOD,
    content, liveUsePlan: { by: "retro-actor", dueAt: at(9), where: "交接记录" }, ...fields });
  pass(apart);
  return taskId;
}
const task = (taskId: string) => uow.read(projectId, async reader => (await reader.getTask(taskId))!);
const start = async (taskId: string) => ({ type: "task.start", taskId, expectedVersion: (await task(taskId)).version, reason: "开工" });
const cancel = async (taskId: string) => apply({ type: "task.cancel", taskId, expectedVersion: (await task(taskId)).version, reason: "收掉" });
const update = async (taskId: string, content: string) => { const it = await task(taskId);
  return apply({ type: "task.update", taskId, expectedVersion: it.version, title: it.title, content, owner: it.owner, reason: "改一下" }); };
const deliveryOf = async (taskId: string) => (await workflow.getTask(lead, projectId, taskId)).deliveries!.at(-1)!.id;
async function handIn(taskId: string, technicalResult: "passed" | "failed" = "passed") {
  const documentId = randomUUID(), body = `装在夜班的交接页。${taskId}`, saved = await apply({ type: "document.create", documentId, title: "装在哪", body, kind: "discussion" }, night);
  await apply({ type: "delivery.record", taskId, expectedVersion: (await task(taskId)).version, technicalResult, technicalEvidence: "看过", reason: "装上了",
    artifactRef: `document:${documentId}@${saved.revisionId}`, artifactRevision: saved.revisionId, contentHash: hash(body) }, night);
}
async function check(taskId: string) {
  await apply({ type: "observation.record", taskId, deliveryId: await deliveryOf(taskId), observer: "retro-actor", observerKind: "agent", result: "used", evidence: "去交接页看过", reason: "和正文一样",
    conditionResults: [{ number: 1, result: "passed", seen: "交接页第一行就是已经问过什么" }] }, retro);
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
}
const append = async (taskId: string) => apply({ type: "line.append", sessionId: seats.night, taskId, expectedTaskVersion: (await task(taskId)).version, reason: "派给夜班" });
const takeOut = async (taskId: string) => { const entry = (await pool.query("SELECT entry_id,version FROM session_line_entry WHERE project_id=$1 AND task_id=$2 AND state='queued'", [projectId, taskId])).rows[0];
  await apply({ type: "line.remove", entryId: entry.entry_id, expectedVersion: entry.version, reason: "先拿出来" }); };
const assign = async (taskId: string, to: "night" | "early") => apply({ type: "task.assignment.set", taskId, expectedTaskVersion: (await task(taskId)).version, target: { kind: "owned", sessionId: seats[to] },
  recipientActorId: `${to}-actor`, expectedVersion: (await uow.read(projectId, reader => reader.sessionAssignments!.getTaskSessionAssignment(taskId)))?.version ?? 0, reason: "换个人" });
const conclude = async (taskId: string, result: "good" | "bad") =>
  apply({ type: "task.liveUse.record", taskId, deliveryId: await deliveryOf(taskId), usedAt: now(), where: "交接记录", seen: "这一周重复问了 2 次", result }, retro);

/** Seats nothing reaches, and Sessions that refuse what they are sent. */
const away = new Set<string>(), refusing = new Set<string>(), gone = new Set<string>(), logged: string[] = [];
let lost = false;
const pumpDeps = (): ImprovementPumpDeps => ({ pool, projects: async () => (await settings())?.sender ? [projectId] : [], watch: id => workflow.improvementWatch(id),
  session: async (id, actorId) => { const found = await managedSessionOf({ pool, requirementsRecipient: async () => null }, id, actorId); return found && !away.has(found) ? found : null; },
  leaderSession: async () => ({ id: seats.lead, ready: !away.has(seats.lead) }),
  post: async (id, sender, sessionId, content, messageId, operationId) => {
    if (refusing.has(sessionId)) return { ok: false, reason: "MESSAGE_POST_REJECTED:TEST", definitelyRejected: true };
    const result = await postAttentionMessage(workflow, people.find(p => p.actorId === sender) ?? null, id, sessionId, content, messageId, operationId);
    if (lost) throw new Error("the connection went away after it was stored");
    return result; },
  ask: (id, sender, command, operationId) => workflow.execute(people.find(p => p.actorId === sender)!, { ...command, projectId: id, operationId } as Command),
  takeBack: async (id, raisedBy, command, operationId) => gone.has(raisedBy) ? null : workflow.execute(people.find(p => p.actorId === raisedBy)!, { ...command, projectId: id, operationId } as Command),
  log: line => { logged.push(line); },
  now, canWrite: () => true, pollIntervalMs: 1000, onError: error => { throw error; } });
/** One round of a service that has just started: nothing it knows comes from an earlier one. */
const round = async () => { await new ImprovementPump(pumpDeps()).tick(); };
const reminder = () => new LiveUseReminder({ waiting: (id, unread) => workflow.liveUseReminders(id, unread), log: line => { logged.push(line); }, session: async () => seats.retro,
  post: (id, sessionId, content, messageId, operationId) => postAttentionMessage(workflow, herald, id, sessionId, content, messageId, operationId) });
const reminders = () => reminder().remind(projectId);
let seen = new Set<string>();
/** What came since the last look: who got it, and its text. */
async function news(): Promise<{ to: string; text: string; id: string; by: string; options?: string[] }[]> {
  const messages = (await pool.query("SELECT message_id AS id,session_id,content,sender_actor_id AS by FROM session_message WHERE project_id=$1 AND sender_actor_id=ANY($2) ORDER BY created_at,message_id", [projectId, senders])).rows
    .map(row => ({ id: row.id as string, by: row.by as string, to: Object.entries(seats).find(([, id]) => id === row.session_id)![0], text: row.content as string }));
  const asked = (await pool.query("SELECT request_id AS id,subject,question,options,requested_by AS by FROM decision_request WHERE project_id=$1 AND requested_by=ANY($2) ORDER BY created_at,request_id", [projectId, senders])).rows
    .map(row => ({ id: row.id as string, by: row.by as string, to: "user", text: `${row.subject}\n${row.question}`, options: row.options as string[] }));
  const fresh = [...messages, ...asked].filter(item => !seen.has(item.id));
  seen = new Set([...seen, ...fresh.map(item => item.id)]);
  for (const item of fresh) assert.doesNotMatch(item.text, /单子|undefined|null|过了 ?\d+ ?天/);
  return fresh;
}
/** Two rounds, each of a service that has just started: what the first one did, the second does not do again. */
async function told(): ReturnType<typeof news> { await reminders(); await round(); await round(); await reminders(); return news(); }
const names = (items: { to: string }[]) => items.map(item => item.to);
const request = async (id: string) => (await pool.query("SELECT * FROM decision_request WHERE project_id=$1 AND request_id=$2", [projectId, id])).rows[0];
const answer = async (id: string, value: string) => apply({ type: "decision.request.answer", requestId: id, expectedVersion: (await request(id)).version, answer: value }, user);
/** To nine in the morning, there, of the day after that many days from now. */
const toMorning = (days: number) => { clock = Date.parse(`${day(days + 1)}T01:00:00.000Z`); };

test("off, or with nobody named to write as, nothing is said; and the reminder every live use has still comes", async () => {
  const taskId = await create();
  await apply(await start(taskId));
  const { sender: _sender, ...silent } = on;
  for (const off of [async () => null, async () => silent, async () => ({ ...on, sender: "leader-actor" }), async () => ({ ...on, sender: "person" })]) {
    settings = off;
    clock += 5 * DAY;
    assert.deepEqual(await told(), []);
    assert.equal(await workflow.improvementWatch(projectId), null, "nor in the name of the Leader or the user");
  }
  settings = async () => silent;
  await handIn(taskId); await check(taskId);
  const [first, ...more] = await told();
  assert.equal(first!.to, "retro"); assert.match(first!.text, /到日子该真用了/); assert.deepEqual(more, []);
  settings = async () => on;
  assert.deepEqual(await told(), [], "turned on afterwards: they were told already");
  await cancel(taskId);
});

test("not in place: whoever has it, a day later the Leader, a day later the user, once each", async () => {
  const taskId = await create();
  await apply(await start(taskId));
  assert.deepEqual(await told(), []);
  toMorning(2); clock -= MINUTE;
  assert.deepEqual(await told(), [], "the whole day it goes in, and the night after");
  pass(MINUTE);
  const [first] = await told();
  assert.equal(first!.to, "night"); assert.match(first!.text, /过了装上的日子.*交接先写已经问过什么/);
  pass(DAY - MINUTE); assert.deepEqual(await told(), []);
  pass(MINUTE);
  const [leader, ...nobody] = await told();
  assert.equal(leader!.to, "lead"); assert.match(leader!.text, /已经叫过 night。/); assert.match(leader!.text, /一直没动，系统会去问使用者/); assert.match(leader!.text, /换个人、改日子，还是收掉/); assert.deepEqual(nobody, []);
  pass(DAY);
  const [asked] = await told();
  assert.equal(asked!.to, "user"); assert.deepEqual(asked!.options, ["换个人装", "先不做了", "再等几天"]);
  const stored = await request(asked!.id);
  assert.match(stored.reader_brief.question, /^没装上：交接先写已经问过什么$/); assert.match(stored.reader_brief.facts.join(), /^说好 (?:\d+年)?\d+月\d+日 装上，到现在还没人说装好了。,叫过值班助理，也告诉过统筹，都没动。,你选了，统筹去办。不选，它就一直停着，哪个群的下一件改进都开始不了。$/);
  // The Leader gets nothing but this with the answer: what the card says first, then the text, with the names the user knows.
  assert.ok(stored.question.startsWith(`${stored.reader_brief.facts.join("\n")}\n下面是这件任务的正文。\n\n【出自哪件真事】`)); assert.match(stored.question, /改到谁：值班助理\n[^]*谁：值班助理\n/); assert.doesNotMatch(stored.question, /night/);
  assert.match((await task(taskId)).content, /改到谁：night\n/, "what the Task keeps is not touched");
  assert.equal(stored.session_id, seats.lead, "the answer goes to the Leader"); assert.equal(stored.task_id, taskId); assert.equal(stored.expires_at, null); assert.equal(stored.default_answer, null);
  pass(20 * DAY); assert.deepEqual(await told(), [], "nobody is told a second time");
  await cancel(taskId); await round();
  assert.equal((await request(asked!.id)).state, "withdrawn", "nothing left to answer");
});

test("the shortest wait there is: the user is still asked once, whatever they answer, and nobody is told a second time", async () => {
  settings = async () => ({ ...on, everyMs: 5 * MINUTE });
  const taskId = await create();
  await apply(await start(taskId));
  toMorning(2);
  const all: { to: string; id: string }[] = [];
  const rounds = async (count: number) => { for (let i = 0; i < count; i++) { all.push(...await told()); pass(5 * MINUTE); } };
  await rounds(8);
  assert.deepEqual(names(all), ["night", "lead", "user"]);
  await rounds(12); assert.equal(all.length, 3, "still open: not asked again beside it");
  await answer(all[2]!.id, "再等几天");
  await rounds(12); pass(9 * DAY); await rounds(3);
  assert.equal(all.length, 3, "answered: the Leader has it now");
  settings = async () => on;
  await cancel(taskId);
});

test("a day that is over when it is given out: whoever has it gets the usual time, then it goes on as ever", async () => {
  settings = async () => ({ ...on, everyMs: 5 * MINUTE });
  const taskId = await create(text({ day: day(-2) }));
  await apply(await start(taskId));
  assert.deepEqual(await told(), []);
  pass(5 * MINUTE); assert.deepEqual(names(await told()), ["night"]);
  pass(5 * MINUTE); assert.deepEqual(names(await told()), ["lead"]);
  settings = async () => on;
  await cancel(taskId);
});

test("the service was off for days: back again it says one thing, and the next a day after that", async () => {
  const taskId = await create();
  await apply(await start(taskId));
  pass(12 * DAY);
  assert.deepEqual(names(await told()), ["night"]);
  pass(HOUR); assert.deepEqual(await told(), []);
  pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  await cancel(taskId);
});

test("it went away in the middle, after the message was stored: that one is not sent again, and the next one is not lost", async () => {
  const taskId = await create();
  await apply(await start(taskId));
  toMorning(2);
  lost = true;
  await assert.rejects(new ImprovementPump({ ...pumpDeps(), onError: error => { throw error; } }).tick(), /connection went away/).finally(() => { lost = false; });
  assert.deepEqual(names(await told()), ["night"], "the one that was stored");
  pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  await cancel(taskId);
});

test("nothing reaches whoever has it: the Leader hears that at once, and they are told as soon as they are there", async () => {
  const taskId = await create();
  await apply(await start(taskId));
  toMorning(2);
  away.add(seats.night);
  const [leader, ...more] = await told();
  assert.equal(leader!.to, "lead"); assert.match(leader!.text, /该动手的是 night，但是叫不到/); assert.match(leader!.text, /席位开起来/); assert.deepEqual(more, []);
  pass(5 * HOUR); away.delete(seats.night);
  assert.deepEqual(names(await told()), ["night"]);
  pass(DAY - HOUR); assert.deepEqual(await told(), []);
  pass(HOUR); assert.deepEqual(names(await told()), ["user"]);
  await cancel(taskId); await round();

  const other = await create();
  await apply(await start(other));
  toMorning(2);
  refusing.add(seats.night); away.add(seats.lead);
  const [asked, ...only] = await told();
  assert.equal(asked!.to, "user", "one Session refuses it and the other is closed: it does not stop there"); assert.deepEqual(only, []);
  assert.equal((await request(asked!.id)).session_id, seats.lead, "the answer is kept for the Leader"); assert.match(asked!.text, /统筹也叫不到。\n统筹现在没开，你选了，等它开了再告诉它。/);
  refusing.clear(); away.clear();
  await cancel(other); await round(); await news();
});

test("the Leader has it: told once, then the user, who is not told that nothing reaches the Leader", async () => {
  const taskId = await create(text(), { owner: leadRole });
  await apply(await start(taskId));
  toMorning(2);
  const [first] = await told();
  assert.equal(first!.to, "lead"); assert.match(first!.text, /过了装上的日子/);
  pass(DAY);
  const [asked, ...more] = await told();
  assert.equal(asked!.to, "user"); assert.match(asked!.text, /叫过统筹，没动。/); assert.doesNotMatch(asked!.text, /叫不到|告诉过统筹/); assert.deepEqual(more, []);
  await cancel(taskId); await round();
});

test("handed in and not checked: the one who checks is told, after a day with it, and it begins at the first step", async () => {
  const taskId = await create();
  await apply(await start(taskId));
  toMorning(2);
  assert.deepEqual(names(await told()), ["night"]);
  pass(2 * HOUR); await handIn(taskId);
  pass(DAY - MINUTE); assert.deepEqual(await told(), [], "it has moved: the Leader is not told that it has not");
  pass(MINUTE);
  const [checker] = await told();
  assert.equal(checker!.to, "retro"); assert.match(checker!.text, /等你核.*还没有人核过/); assert.match(checker!.text, /原话对一遍/);
  await check(taskId);
  pass(DAY); assert.deepEqual(await told(), []);
  await cancel(taskId);
});

test("not what was agreed, says the one who checks: whoever has it has it again, and it begins at the first step though all were told before", async () => {
  const taskId = await create();
  await apply(await start(taskId));
  toMorning(2); await told(); pass(DAY); await told(); pass(DAY);
  const [asked] = await told();
  assert.equal(asked!.to, "user");
  await handIn(taskId); await round();
  assert.equal((await request(asked!.id)).state, "withdrawn");
  pass(5 * HOUR); // The day is counted from when it was sent back, not from when it was handed in.
  await apply({ type: "observation.record", taskId, deliveryId: await deliveryOf(taskId), observer: "retro-actor", observerKind: "agent", result: "failed", evidence: "去交接页看过", reason: "还是旧写法",
    conditionResults: [{ number: 1, result: "failed", seen: "第一行还是做到哪", reason: "还是旧写法" }] }, retro);
  pass(DAY - MINUTE); assert.deepEqual(await told(), []);
  pass(MINUTE); assert.deepEqual(names(await told()), ["night"]);
  pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  // Somebody did say that it was in place, and it may stand there wrong: neither is kept from the user.
  pass(DAY); const [again] = await told();
  assert.equal(again!.to, "user"); assert.match(again!.text, /核过说没装对，到现在还没人说改好了。/); assert.deepEqual(again!.options, ["换个人装", "先撤掉", "再等几天"]);
  // Given to somebody else it still stands there wrong, until something is handed in again.
  await reopen(taskId, "换个人装"); await assign(taskId, "early"); await apply(await start(taskId)); await round();
  pass(DAY); assert.deepEqual(names(await told()), ["early"]); pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  pass(DAY); const [other] = await told();
  assert.notEqual(other!.id, again!.id); assert.match(other!.text, /核过说没装对，到现在还没人说改好了。/); assert.deepEqual(other!.options, ["换个人装", "先撤掉", "再等几天"]);
  await reopen(taskId, "先放回来"); await round(); pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  pass(DAY); const [back] = await told();
  assert.match(back!.text, /核过说没装对/); assert.match(back!.text, /不选，它就一直停着。/); assert.deepEqual(back!.options, ["换个人装", "先撤掉", "再等几天"], "nor does putting it back take it out");
  await cancel(taskId); await round();
});

test("not checked yet is not found wrong: put back and begun again, nobody says that it was", async () => {
  const taskId = await create(); await apply(await start(taskId)); await handIn(taskId);
  await apply({ type: "observation.record", taskId, deliveryId: await deliveryOf(taskId), observer: "retro-actor", observerKind: "agent", result: "notUsed", evidence: "还没去看", reason: "这两天没有夜班",
    conditionResults: [{ number: 1, result: "notChecked" }] }, retro);
  await reopen(taskId, "换个人核"); await apply(await start(taskId)); await round();
  toMorning(2); assert.deepEqual(names(await told()), ["night"]); pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  pass(DAY); const [asked] = await told();
  assert.equal(asked!.to, "user"); assert.doesNotMatch(asked!.text, /没装对/);
  assert.match(asked!.text, /说装上过，后来退回重做，到现在没人说装好了没有。东西可能还装在那里。/); assert.deepEqual(asked!.options, ["换个人装", "先撤掉", "再等几天"], "it was said to be in place, so it is not just dropped");
  await cancel(taskId); await round();
});

test("said to be in place and put back, and given to nobody since: it may stand there, so it is not said to be not in place yet", async () => {
  const taskId = await create(); await apply(await start(taskId)); await handIn(taskId); await reopen(taskId, "换个人核"); await round();
  toMorning(2); const [lead, ...more] = await told(); assert.deepEqual([lead!.to, more], ["lead", []]); assert.match(lead!.text, /以前说装上过，取消以前先看一眼装的地方，还在就先换回去。/); pass(DAY); const [asked] = await told();
  assert.equal(asked!.to, "user"); assert.match((await request(asked!.id)).question, /取消以前先看一眼装的地方/); assert.match(asked!.text, /说装上过，后来退回了，到现在没人说装好了没有。东西可能还装在那里。/); assert.doesNotMatch(asked!.text, /还没装/); assert.deepEqual(asked!.options, ["换个人装", "先撤掉", "再等几天"]);
  await cancel(taskId); await round();
});

/** All three steps, and what the user is shown at the end. */
const toUser = async () => { toMorning(2); await told(); pass(DAY); await told(); pass(DAY); const [asked] = await told(); assert.equal(asked!.to, "user"); return asked!; };

test("the title is changed after it was said to be in place: that counts no more, nobody put it back, and that is not said", async () => {
  const taskId = await create(); await apply(await start(taskId)); await handIn(taskId); const it = await task(taskId);
  await apply({ type: "task.update", taskId, expectedVersion: it.version, title: `${it.title}，一行一件`, content: it.content, owner: it.owner, reason: "标题说清楚" }); await round();
  const asked = await toUser();
  assert.match(asked.text, /说装上过，后来又改动过，到现在没人说装好了没有。东西可能还装在那里。/); assert.deepEqual(asked.options, ["换个人装", "先撤掉", "再等几天"]);
  await cancel(taskId); await round();
});

test("said to be in place, and then handed in as not done: it may stand there all the same", async () => {
  const taskId = await create(); await apply(await start(taskId)); await handIn(taskId); pass(MINUTE); await handIn(taskId, "failed"); await round();
  const asked = await toUser();
  assert.match(asked.text, /说装上过，后来又说没装成，到现在没人说装好了没有。东西可能还装在那里。/); assert.deepEqual(asked.options, ["换个人装", "先撤掉", "再等几天"]);
  await cancel(taskId); await round();
});

test("said to be in place, put back, and then handed in as not done: the first is not forgotten, given out or not", async () => {
  const taskId = await create(); await apply(await start(taskId)); await handIn(taskId); await reopen(taskId, "换个人装"); await apply(await start(taskId)); await handIn(taskId, "failed"); await round();
  const asked = await toUser();
  assert.match(asked.text, /说装上过，后来又说没装成/); assert.deepEqual(asked.options, ["换个人装", "先撤掉", "再等几天"]);
  await reopen(taskId, "先放回来"); await round(); pass(DAY); assert.deepEqual(names(await told()), ["lead"]); pass(DAY); const [loose] = await told();
  assert.match(loose!.text, /说装上过，后来又说没装成/); assert.doesNotMatch(loose!.text, /还没装/); assert.deepEqual(loose!.options, ["换个人装", "先撤掉", "再等几天"]);
  await cancel(taskId); await round();
});

test("found not to be right, put back, and then handed in as not done: what was found stays", async () => {
  const taskId = await create(); await apply(await start(taskId)); await handIn(taskId);
  await apply({ type: "observation.record", taskId, deliveryId: await deliveryOf(taskId), observer: "retro-actor", observerKind: "agent", result: "failed", evidence: "去交接页看过", reason: "还是旧写法",
    conditionResults: [{ number: 1, result: "failed", seen: "第一行还是做到哪", reason: "还是旧写法" }] }, retro);
  await reopen(taskId, "换个人装"); await apply(await start(taskId)); await handIn(taskId, "failed"); await round();
  const asked = await toUser(); assert.match(asked.text, /核过说没装对，到现在还没人说改好了。/); assert.deepEqual(asked.options, ["换个人装", "先撤掉", "再等几天"]);
  await cancel(taskId); await round();
});

test("found bad, and then handed in as not done: it still has to be taken out, and nobody is told that a second time", async () => {
  const taskId = await create(); await triedAndBad(taskId);
  pass(DAY); const [undo] = await told(); assert.match(undo!.text, /换回原样/);
  await handIn(taskId, "failed"); assert.deepEqual(await told(), []);
  pass(DAY); assert.deepEqual(names(await told()), ["lead"]); pass(DAY); const [asked] = await told();
  assert.match(asked!.text, /^没撤掉：/); assert.deepEqual(asked!.options, ["换个人撤", "再等几天"]);
  await cancel(taskId); await round();
});

test("handed in as not done: nobody said that it was in place", async () => {
  const taskId = await create(); await apply(await start(taskId)); await handIn(taskId, "failed"); await round();
  toMorning(2); await told(); pass(DAY); await told(); pass(DAY); const [asked] = await told();
  assert.equal(asked!.to, "user"); assert.match(asked!.text, /到现在还没人说装好了。/); assert.deepEqual(asked!.options, ["换个人装", "先不做了", "再等几天"]);
  await cancel(taskId); await round();
});

test("the day to look: whoever agreed to is told on the Task itself, then the Leader, then the user; another day begins again", async () => {
  const taskId = await create();
  await apply(await start(taskId)); await handIn(taskId); await check(taskId);
  pass(9 * DAY - MINUTE); assert.deepEqual(await told(), []);
  pass(MINUTE);
  const [look, ...once] = await told();
  assert.equal(look!.to, "retro"); assert.deepEqual(once, [], "and not a second time by the reminder every live use has");
  for (const word of ["留下", "撤掉", "还看不出"]) assert.match(look!.text, new RegExp(word));
  assert.match(look!.text, new RegExp(taskId));
  pass(DAY);
  const [leader] = await told();
  assert.equal(leader!.to, "lead"); assert.match(leader!.text, /还没有结论。已经叫过 retro/);
  // 还看不出: the Leader writes the next day, and says why.
  await apply({ type: "task.liveUse.plan", taskId, by: "retro-actor", dueAt: at(3), where: "交接记录", reason: "这一周只有两个夜班，看不出来" });
  pass(2 * DAY); assert.deepEqual(await told(), [], "the user is not told: there is a day again");
  pass(DAY); assert.deepEqual(names(await told()), ["retro"]);
  pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  pass(DAY);
  const [asked] = await told();
  assert.equal(asked!.to, "user"); assert.match(asked!.text, /^没人看结果：/); assert.match(asked!.text, /也告诉过统筹/); assert.deepEqual(asked!.options, ["换个人看", "先撤掉", "再等几天"]);
  await conclude(taskId, "good"); await round();
  assert.equal((await request(asked!.id)).state, "withdrawn");
  pass(5 * DAY); assert.deepEqual(await told(), []);
  await cancel(taskId);
});

test("nobody wakes for the look: the Leader hears it the same moment; and one the user agreed to look at stands with the user", async () => {
  const taskId = await create();
  await apply(await start(taskId)); await handIn(taskId); await check(taskId);
  away.add(seats.retro); pass(9 * DAY);
  assert.deepEqual(names(await told()), ["lead"]);
  away.clear();
  await conclude(taskId, "good"); await cancel(taskId); await round(); await news();

  const mine = await create(text(), { liveUsePlan: { by: "person", dueAt: at(9), where: "交接记录" } });
  await apply(await start(mine)); await handIn(mine); await check(mine);
  pass(9 * DAY);
  const [asked, ...more] = await told();
  assert.equal(asked!.to, "user"); assert.match(asked!.text, /^该你看了：[^]*约的是你看/); assert.deepEqual(more, []);
  pass(DAY);
  const [then, ...last] = await told();
  assert.equal(then!.to, "lead"); assert.match(then!.text, /使用者那里已经问过/); assert.doesNotMatch(then!.text, /会去问使用者/); assert.deepEqual(last, []);
  pass(DAY); assert.deepEqual(await told(), []);
  await cancel(mine); await round();
});

test("found bad and still there after a day: whoever has it takes it out, then the Leader; cancelled, it is over", async () => {
  const taskId = await create();
  await apply(await start(taskId)); await handIn(taskId); await check(taskId);
  pass(9 * DAY); await told();
  await conclude(taskId, "bad");
  pass(DAY - MINUTE); assert.deepEqual(await told(), []);
  pass(MINUTE);
  const [undo] = await told();
  assert.equal(undo!.to, "night"); assert.match(undo!.text, /换回原样/); assert.match(undo!.text, /不用再交付/);
  pass(DAY);
  const [leader] = await told();
  assert.equal(leader!.to, "lead"); assert.match(leader!.text, /取消了各个群的下一件才能开始/);
  await cancel(taskId);
  pass(3 * DAY); assert.deepEqual(await told(), []);
});

const reopen = async (taskId: string, reason: string, by = lead) => apply({ type: "task.reopen", taskId, expectedVersion: (await task(taskId)).version, reason }, by);
/** Given out, in place, looked at, and found bad. */
const triedAndBad = async (taskId: string) => { await apply(await start(taskId)); await handIn(taskId); await check(taskId); pass(HOUR); await conclude(taskId, "bad"); pass(HOUR); };

test("found bad and reopened: what the user said before is over; they are asked again, with what came of it, each time", async () => {
  const taskId = await create(text({ kind: "规矩" })), [first] = await told();
  assert.doesNotMatch(first!.text, /上次|换回去/); await answer(first!.id, "可以改");
  const installed = new Date(clock + 8 * HOUR); await triedAndBad(taskId);
  // Taking it out again asks nobody: it is still with whoever has it.
  pass(DAY); const [undo, ...others] = await told();
  assert.equal(undo!.to, "night"); assert.match(undo!.text, /换回原样/); assert.deepEqual(others, []);
  await reopen(taskId, "再试一次。\n换回去没有：换回去了，交接页还是原来那样");
  assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /上次试过判了不好，那以前答的“可以改”不算了。系统几分钟内会去问使用者/);
  const [again, ...more] = await told();
  assert.equal(again!.to, "user"); assert.notEqual(again!.id, first!.id); assert.deepEqual(more, []); assert.deepEqual(again!.options, ["可以改", "先不改"]);
  assert.match(again!.text, new RegExp(`上次 (?:\\d+年)?${installed.getUTCMonth() + 1}月${installed.getUTCDate()}日 说装上了，复盘说不好：这一周重复问了 2 次。`));
  for (const words of ["换回去没有：换回去了，交接页还是原来那样。", "以前答过“可以改”的，也不算了", "改成：交接先写已经问过什么。"]) assert.ok(again!.text.includes(words), words);
  const { facts } = (await request(again!.id)).reader_brief;
  assert.match(facts[0], /^上次 .*复盘说不好：/); assert.match(facts[1], /^换回去没有：换回去了/); assert.match(facts[2], /^这回改成：交接先写已经问过什么。跟上次一样。$/);
  assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /不算了。已经在使用者的“等你处理”里问了/);
  await answer(again!.id, "可以改"); assert.deepEqual(await told(), [], "and once they said so it is theirs no more");

  await triedAndBad(taskId); await reopen(taskId, "没试好，先放回来", user);
  const [third] = await told();
  assert.equal(third!.to, "user"); assert.ok(![first!.id, again!.id].includes(third!.id));
  assert.match(third!.text, /换回去没有：没单独写。你退回时写的是“没试好，先放回来”/);
  await answer(third!.id, "可以改"); await told();

  // Started once more and put back before anybody concluded: what was written then is what holds now, and that it had been out again is said.
  await apply(await start(taskId)); await reopen(taskId, "卡住了\n换回去没有：还没换回去"); await update(taskId, text({ kind: "规矩", change: "只写问过什么。" }));
  const [fourth] = await told();
  assert.match((await request(fourth!.id)).reader_brief.facts[2], /^这回改成：只写问过什么。$/);
  assert.match(fourth!.text, /复盘说不好（后来又开过工，没有结论）：/); assert.match(fourth!.text, /换回去没有：还没换回去/); assert.doesNotMatch(fourth!.text, /先放回来/);
  await answer(fourth!.id, "先不改"); assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /答了“先不改”/);
});

test("found bad and they said yes once more: it is another try, and nobody is told to take it out again", async () => {
  const taskId = await create(text({ kind: "规矩" })), [first] = await told(); await answer(first!.id, "可以改"); await triedAndBad(taskId);
  pass(DAY); assert.match((await told())[0]!.text, /换回原样/);
  await reopen(taskId, "换回去没有：换回去了"); const [again] = await told(); await answer(again!.id, "可以改"); await apply(await start(taskId));
  assert.deepEqual(await told(), [], "it was found bad more than a day ago, and that is over");
  pass(3 * DAY); const [late, ...more] = await told();
  assert.equal(late!.to, "night"); assert.match(late!.text, /过了装上的日子/); assert.doesNotMatch(late!.text, /换回原样/); assert.deepEqual(more, []);
  const look = "以前说装上过，取消以前先看一眼装的地方，还在就先换回去。";
  pass(DAY); const [leader, ...none] = await told(); assert.deepEqual([leader!.to, none], ["lead", []]); assert.ok(leader!.text.includes(look), "cancelled as it is, the bad one may be left there");
  pass(DAY); const [asked] = await told();
  assert.match(asked!.text, /^没装上：[^\n]*\n上次没试好，这回说好 /); assert.ok(asked!.text.includes(look)); assert.deepEqual(asked!.options, ["换个人装", "先不做了", "再等几天"]);
  await cancel(taskId); await round();
});

test("found bad after it had been put back once: what was written before it was tried is not what became of it", async () => {
  const taskId = await create(text({ kind: "规矩" })), [first] = await told(); await answer(first!.id, "可以改");
  await apply(await start(taskId)); await reopen(taskId, "先等等\n换回去没有：还没装过"); await triedAndBad(taskId);
  await reopen(taskId, "再试一次"); const [again] = await told();
  assert.match(again!.text, /没单独写。统筹退回时写的是“再试一次”/); assert.doesNotMatch(again!.text, /还没装过|后来又开过工/);
});

test("found bad by the user themselves, which puts it back into the line, and reopened: they are asked all the same", async () => {
  const taskId = await create(text({ kind: "规矩" })), [first] = await told(); await answer(first!.id, "可以改"); await append(taskId); await takeOut(taskId); await triedAndBad(taskId);
  await reopen(taskId, "再试一次");
  // As the service does when a use found it bad: into the line of whoever made it, in the name of whoever found that.
  await uow.transaction(projectId, async tx => { await tx.sessionLines!.insertSessionLineEntry({ projectId, id: randomUUID(), sessionId: seats.night, taskId, state: "queued", step: null, attempt: 0, stepTry: 0, assignOperationId: null,
    startOperationId: null, reassignOperationId: null, reserveOperationId: null, messageId: null, suspendReason: null, withdrawnReason: null, source: "rework", sourceActorId: "person", reworkObservationId: null,
    reworkLiveUseId: (await tx.liveUse!.listLiveUses(taskId)).at(-1)!.id, reworkDeliveryId: await deliveryOf(taskId), scheduleId: null, releaseRule: "run_end", version: 1, appendedAt: now(), updatedAt: now() } as never); });
  const got = await told(); assert.deepEqual(names(got), ["user"]); assert.match(got[0]!.text, /换回去没有/);
  await takeOut(taskId); await answer(got[0]!.id, "可以改"); await append(taskId);
});

test("found good and reopened: what the user said still counts", async () => {
  const taskId = await create(text({ kind: "规矩" })), [asked] = await told(); await answer(asked!.id, "可以改");
  await apply(await start(taskId)); await handIn(taskId); await check(taskId); pass(HOUR); await conclude(taskId, "good");
  await reopen(taskId, "还要再装一处"); assert.deepEqual((await told()).filter(item => item.to === "user"), []);
  await apply(await start(taskId));
});

test("found bad, tried again and found good: asked about another text they are not told that it did not work", async () => {
  const taskId = await create(text({ kind: "规矩" })), [first] = await told(); await answer(first!.id, "可以改"); await triedAndBad(taskId);
  await reopen(taskId, "再试一次"); const [again] = await told(); await answer(again!.id, "可以改");
  await apply(await start(taskId)); await handIn(taskId); await check(taskId); pass(HOUR); await conclude(taskId, "good"); await reopen(taskId, "还要再装一处");
  assert.deepEqual((await told()).filter(item => item.to === "user"), [], "their second yes was to this text, and nothing was found bad after it");
  await update(taskId, text({ kind: "规矩", change: "再加一处。" }));
  assert.doesNotMatch(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /上次/);
  const got = (await told()).filter(item => item.to === "user"); assert.equal(got.length, 1); assert.match(got[0]!.text, /^要不要改：/); assert.doesNotMatch(got[0]!.text, /上次|没试好/);
});

test("found bad and reopened, and the Leader's to agree to: nobody is asked", async () => {
  const taskId = await create(); await triedAndBad(taskId); await reopen(taskId, "再试一次");
  assert.deepEqual((await told()).filter(item => item.to === "user"), []);
  await apply(await start(taskId));
});

test("one that waits behind another is not late; when the place is free the Leader is told once that it is its turn", async () => {
  const taskId = await create();
  await apply(await start(taskId)); await handIn(taskId); await check(taskId);
  pass(HOUR);
  const next = await create();
  pass(7 * DAY); assert.deepEqual(await told(), [], "past its day, and still behind the other one");
  await conclude(taskId, "good");
  const [turn, ...more] = await told();
  assert.equal(turn!.to, "lead"); assert.match(turn!.text, /轮到这件改进任务了/); assert.match(turn!.text, new RegExp(next)); assert.deepEqual(more, []);
  await cancel(taskId);
  assert.deepEqual(await told(), [], "closing the one before says nothing new");
  pass(DAY);
  const [late] = await told();
  assert.equal(late!.to, "lead"); assert.match(late!.text, /还没有派出去/);
  await cancel(next);
  pass(HOUR); await create();
  assert.deepEqual(await told(), [], "it never waited: whoever wrote it down knows that it can go");
});

/** Two groups, night and early, each on the roster with a Session of its own, while `work` runs; then nobody is, and the team is as it was. */
async function inGroups(work: () => Promise<void>) {
  const team = (add: string) => pool.query(`INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at)
    SELECT project_id,(SELECT max(version)+1 FROM team_revision WHERE project_id=$1),${add},actor_id,reason,now() FROM team_revision WHERE project_id=$1 AND version=1`, [projectId]);
  await team(`jsonb_set(spec::jsonb,'{members}',spec::jsonb->'members' || '${JSON.stringify([{ name: "early", roleId: deskRole, actorId: "early-actor", sessionId: seats.early }])}'::jsonb)`);
  for (const sessionId of [seats.night, seats.early])
    await pool.query(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at)
      VALUES($1,$2,'chat','one',$3,'一个群','group','customer','person',$4,'doorbell',10,'active','person','person',1,now(),now())`, [projectId, randomUUID(), `room-${sessionId}`, sessionId]);
  apart = 1000;
  try { await work(); } finally { apart = 0; await pool.query("DELETE FROM message_group WHERE project_id=$1", [projectId]); await team("spec"); }
}
const later = (dueAt: number) => ({ liveUsePlan: { by: "retro-actor", dueAt: at(dueAt), where: "交接记录" } });
const onTry = async (content: string, dueAt = 60) => { const taskId = await create(content, later(dueAt)); await apply(await start(taskId)); await handIn(taskId); await check(taskId); return taskId; };
const turns = (items: { to: string; text: string }[]) => items.map(item => { assert.equal(item.to, "lead"); assert.match(item.text, /轮到这件改进任务了/); return /evoloop task ([0-9a-f-]{36})/.exec(item.text)![1]!; });

test("a group's place is free: only what waited for that group hears of it, and what stands still in another group stays where it was, the user's question too", () => inGroups(async () => {
  const trial = await onTry(text());
  const still = await create(text({ who: "early" }), later(60)), next = await create(text({ day: day(40) }), later(60));
  toMorning(3); assert.deepEqual(names(await told()), ["lead"], "it holds up nobody and waits for nobody, so it is late");
  pass(DAY); const [asked, ...more] = await told(); assert.equal(asked!.to, "user"); assert.deepEqual(more, []);
  await conclude(trial, "good");
  assert.deepEqual(turns(await told()), [next]);
  assert.equal((await request(asked!.id)).state, "open"); pass(3 * DAY); assert.deepEqual(await told(), [], "and it does not begin again");
  await cancel(still);
}));

test("what takes up everything waits for every group, and is told once, when the last of them is through", () => inGroups(async () => {
  const one = await onTry(text()), other = await onTry(text({ who: "early" })), all = await create(text({ who: "所有人", day: day(1) }), later(60));
  const [asked] = await told(); await answer(asked!.id, "可以改");
  await conclude(one, "good"); assert.deepEqual(await told(), []);
  pass(4 * DAY); await conclude(other, "good"); assert.deepEqual(turns(await told()), [all], "and it is late only a while after the last of them");
}));

test("what took up everything is through: one for each group is told that it can go, the first registered, and the next when that one has gone", () => inGroups(async () => {
  const all = await create(text({ who: "所有人" }), later(60)), [asked] = await told(); await answer(asked!.id, "可以改");
  await apply(await start(all)); await handIn(all); await check(all); pass(HOUR);
  const far = day(40), first = await create(text({ day: far }), later(60)), second = await create(text({ day: far }), later(60)), early = await create(text({ who: "early", day: far }), later(60)), both = await create(text({ who: "night、early", day: far }), later(60));
  assert.deepEqual(await told(), []);
  await conclude(all, "good");
  assert.deepEqual(turns(await told()).sort(), [first, early].sort());
  await cancel(early); pass(HOUR); const after = await create(text({ who: "early", day: far }), later(60));
  assert.deepEqual(await told(), [], "written down after that, it never waited"); await cancel(after);
  await cancel(first); assert.deepEqual(turns(await told()), [second]);
  await cancel(second); assert.deepEqual(turns(await told()), [both]);
}));

test("one whose own trial is over has not waited for a place: put back, nobody is told that it is its turn", () => inGroups(async () => {
  const taskId = await onTry(text({ day: day(40) })); await conclude(taskId, "good"); await reopen(taskId, "还要再装一处");
  assert.deepEqual(await told(), []);
}));

test("put back, written for another group and then cancelled: the group it was tried in is the one that is free", () => inGroups(async () => {
  const trial = await onTry(text()), night = await create(text({ day: day(40) }), later(60)); await create(text({ who: "early", day: day(40) }), later(60));
  await reopen(trial, "换个群试"); await update(trial, text({ who: "early" })); await cancel(trial);
  assert.deepEqual(turns(await told()), [night]);
}));

test("tried and through before there was any team: it took up everything then, so whoever waited for another group hears of it", () => inGroups(async () => {
  const trial = await onTry(text()), waits = await create(text({ who: "early", day: day(40) }), later(60)); await conclude(trial, "good");
  const teamCame = async (days: number) => { await pool.query("ALTER TABLE team_revision DISABLE TRIGGER team_revision_immutable");
    try { await pool.query("UPDATE team_revision SET at=at+make_interval(days=>$2::int) WHERE project_id=$1", [projectId, days]); } finally { await pool.query("ALTER TABLE team_revision ENABLE TRIGGER team_revision_immutable"); } };
  assert.deepEqual(await told(), []);
  await teamCame(3650); try { assert.deepEqual(turns(await told()), [waits]); } finally { await teamCame(-3650); }
}));

test("already in a line when another one's day comes, it lets nobody go first and is late like any other", () => inGroups(async () => {
  await onTry(text()); const all = await create(text({ who: "所有人", day: day(1) }), later(60)), [asked] = await told(); await answer(asked!.id, "可以改");
  await append(await create(text({ who: "early", day: day(1) }), later(60)));
  toMorning(3); assert.deepEqual(names(await told()), ["night"], "in whose line it is");
  await cancel(all);
}));

test("those that let another go first are not late, and are free again when its day is moved or it is cancelled", () => inGroups(async () => {
  await onTry(text());
  const all = await create(text({ who: "所有人", day: day(1) }), later(60)), late = await create(text({ who: "early", day: day(1) }), later(60)), [asked] = await told();
  await apply(await start(late)); await cancel(late); // The user has not said yes, so it keeps nobody waiting.
  await answer(asked!.id, "可以改");
  const behind = await create(text({ who: "early", day: day(1) }), later(60));
  await apply(await start(behind)); await reopen(behind, "先放回来"); // Its day has not come.
  toMorning(3);
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(behind)), /先让「交接先写已经问过什么」/);
  assert.deepEqual(await told(), []);
  await update(all, text({ who: "所有人", day: day(30) }));
  assert.deepEqual(await told(), [], "until now it could not move"); pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  await update(all, text({ who: "所有人", day: day(0) })); pass(2 * DAY); assert.deepEqual(await told(), []);
  await cancel(all); assert.deepEqual(await told(), []); pass(DAY); assert.deepEqual(names(await told()), ["user"], "from where it stood before");
}));

test("those that let another go first are not late the moment that it can go: not before it went, or no longer goes first", () => inGroups(async () => {
  const trial = await onTry(text()), both = await create(text({ who: "night、early", day: day(3) }), later(60)), behind = await create(text({ who: "early", day: day(1) }), later(60));
  toMorning(1); assert.deepEqual(names(await told()), ["lead"], "the other one's day has not come");
  pass(DAY); assert.deepEqual(await told(), []);
  await conclude(trial, "good"); assert.deepEqual(turns(await told()), [both]);
  pass(DAY); const [late, ...more] = await told(); assert.equal(late!.to, "lead"); assert.match(late!.text, new RegExp(both)); assert.deepEqual(more, []);
  await cancel(both); assert.deepEqual(await told(), []);
  pass(DAY); const [asked] = await told(); assert.equal(asked!.to, "user"); assert.equal((await request(asked!.id)).task_id, behind);
}));

test("one that goes first and then stays where it is does not keep the rest unheard of for ever", () => inGroups(async () => {
  const trial = await onTry(text()), both = await create(text({ who: "night、early", day: day(1) }), later(60)), behind = await create(text({ who: "early", day: day(1) }), later(60));
  toMorning(3); assert.deepEqual(await told(), []);
  await conclude(trial, "good"); assert.deepEqual(turns(await told()), [both]);
  for (const to of ["lead", "user"]) { pass(DAY); const [late, ...more] = await told(); assert.equal(late!.to, to); assert.deepEqual(more, []); }
  pass(DAY - HOUR); assert.deepEqual(await told(), []);
  pass(HOUR); const [next, ...more] = await told(); assert.equal(next!.to, "lead"); assert.match(next!.text, new RegExp(behind)); assert.deepEqual(more, []);
}));

test("told that it can go, and given out: whoever was told with it can still go, and one that this keeps waiting was not told", () => inGroups(async () => {
  // The day of the one for both has come when the place is free, or comes before the next round.
  for (const [comes, idle] of [[1, 0], [5, 2]] as const) {
    const all = await create(text({ who: "所有人" }), later(60)), [asked] = await told(); await answer(asked!.id, "可以改");
    await apply(await start(all)); await handIn(all); await check(all); pass(HOUR);
    const first = await create(text({ day: day(40) }), later(60)), both = await create(text({ who: "night、early", day: day(comes) }), later(60)), early = await create(text({ who: "early", day: day(40) }), later(60));
    pass(3 * DAY); assert.deepEqual(await told(), []);
    await conclude(all, "good"); pass(idle * DAY); assert.deepEqual(turns(await told()), [first]);
    await apply(await start(first)); assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(early)), /先让「/);
    assert.deepEqual(await told(), []); for (const each of [early, both, first]) await cancel(each);
  }
}));

test("what was tried in a group long ago stays that group's when it gets another Session or leaves the team: another group's wait does not begin again", () => inGroups(async () => {
  const trial = await onTry(text()), still = await create(text({ who: "early", day: day(1) }), later(60));
  toMorning(2); assert.deepEqual(names(await told()), ["lead"]); await conclude(trial, "good");
  pass(DAY); const [asked, ...more] = await told(); assert.equal(asked!.to, "user"); assert.deepEqual(more, []);
  const { spec } = (await pool.query("SELECT spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [projectId])).rows[0], others = spec.members.filter((one: { name: string }) => one.name !== "night"), night = spec.members.find((one: { name: string }) => one.name === "night");
  const team = (members: unknown[]) => pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) SELECT $1,max(version)+1,$2,'owner','seed',$3::timestamptz FROM team_revision WHERE project_id=$1", [projectId, { ...spec, members }, now()]);
  for (const members of [[...others, { ...night, sessionId: randomUUID() }], others]) {
    pass(HOUR); await team(members); assert.deepEqual(await told(), []); assert.equal((await request(asked!.id)).state, "open");
  }
  await cancel(still);
}));

test("what is the user's to agree to is asked for by the service, word for word; their yes lets the Leader give it out, and nobody else", async () => {
  const taskId = await create(text({ kind: "规矩" }));
  assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /系统几分钟内会去问使用者/);
  const [asked, ...more] = await told();
  assert.equal(asked!.to, "user"); assert.deepEqual(more, []); assert.deepEqual(asked!.options, ["可以改", "先不改"]);
  assert.match(asked!.text, /改的是规矩/); assert.match(asked!.text, /改成：交接先写已经问过什么。/);
  const stored = await request(asked!.id);
  assert.match(stored.reader_brief.question, /^要不要改：/); assert.match(stored.reader_brief.facts[0], /^毛病：/); assert.match(stored.reader_brief.facts[1], /^改成：交接先写已经问过什么。$/); assert.match(stored.question, /^为什么要问你：改的是规矩。\n/);
  assert.equal(stored.expires_at, null); assert.equal(stored.default_answer, null); assert.equal(stored.session_id, seats.lead);
  assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /已经在使用者的“等你处理”里问了/);
  pass(20 * DAY); assert.deepEqual(await told(), [], "it waits for the user, and nobody is told that it is late");
  await answer(asked!.id, "可以改");
  await refused("IMPROVEMENT_NOT_AGREED", await start(taskId), night);
  await apply(await start(taskId));
  await cancel(taskId);
});

test("another text is asked about again and the old question taken back; only the day it goes in may move; a no holds", async () => {
  const taskId = await create(text({ kind: "规矩" })), [first] = await told();
  await update(taskId, text({ kind: "规矩", day: day(5) }));
  assert.deepEqual(await told(), []); assert.equal((await request(first!.id)).state, "open");
  await update(taskId, text({ kind: "规矩", change: "交接什么都不写。" }));
  const [second] = await told();
  assert.notEqual(second!.id, first!.id); assert.match(second!.text, /交接什么都不写/); assert.equal((await request(first!.id)).state, "withdrawn");
  await update(taskId, text({ kind: "规矩" }));
  const [third] = await told();
  assert.equal((await request(second!.id)).state, "withdrawn"); assert.notEqual(third!.id, first!.id, "back to the first text: asked, and not under the one taken back");
  await answer(third!.id, "先不改");
  assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /先不改/);
  pass(20 * DAY); assert.deepEqual(await told(), []);
  await answer(third!.id, "可以改").then(() => assert.fail("answered twice"), () => undefined);
  await cancel(taskId);
});

test("the user puts it into the line themselves: that is the yes, and they are not asked for another", async () => {
  const taskId = await create(text({ kind: "规矩" }));
  await apply({ type: "line.append", sessionId: seats.night, taskId, expectedTaskVersion: (await task(taskId)).version, reason: "派给夜班" }, user);
  assert.deepEqual(await told(), []);
  toMorning(2);
  assert.deepEqual(names(await told()), ["night"], "it is given out: whoever it is given to is the one to ask");
});

test("a yes counts only from the user, to what the service asked: the Leader's own question under that id gives nothing out", async () => {
  const taskId = await create(text({ kind: "规矩" })), watch = (await workflow.improvementWatch(projectId))!, { requestId } = watch.ask.find(item => item.taskId === taskId)!;
  await apply({ type: "decision.request.create", requestId, requestedFrom: "person", taskId, subject: "换个图标", question: "行不行", options: ["可以改", "先不改"] });
  await answer(requestId, "可以改");
  await refused("IMPROVEMENT_NOT_AGREED", await start(taskId));
  const [asked] = await told();
  assert.equal(asked!.to, "user"); assert.notEqual(asked!.id, requestId, "and the service asks for itself");
  await cancel(taskId); await round();
});

test("the user was asked, it was given out and it came back: a new wait from its first step, and the user is asked again", async () => {
  const taskId = await create();
  toMorning(2); assert.deepEqual(names(await told()), ["lead"]);
  pass(DAY);
  const [asked] = await told();
  assert.equal(asked!.to, "user"); assert.match(asked!.text, /还没有交给谁去做。告诉过统筹，没动。/);
  await append(taskId); assert.deepEqual(await told(), []);
  assert.equal((await request(asked!.id)).state, "withdrawn");
  await takeOut(taskId);
  pass(DAY - MINUTE); assert.deepEqual(await told(), []);
  pass(MINUTE); assert.deepEqual(names(await told()), ["lead"]);
  pass(DAY);
  const [again] = await told();
  assert.equal(again!.to, "user"); assert.notEqual(again!.id, asked!.id);
});

test("another one goes first for a while: what was asked is taken back, and asked again when it is this one's turn as before", async () => {
  const taskId = await create();
  toMorning(2); await told(); pass(DAY);
  const [asked] = await told(), other = await create();
  await append(other); assert.deepEqual(await told(), []);
  assert.equal((await request(asked!.id)).state, "withdrawn");
  await takeOut(other);
  const [again, ...more] = await told();
  assert.equal(again!.to, "user"); assert.notEqual(again!.id, asked!.id); assert.equal((await request(again!.id)).task_id, taskId); assert.deepEqual(more, []);
  pass(5 * DAY); await cancel(other); assert.deepEqual(await told(), [], "and not a third time");
});

/** What was done as somebody since then. */
const doneAs = async (actorId: string, since: string) => (await pool.query("SELECT command_type FROM operation_journal WHERE project_id=$1 AND actor_id=$2 AND created_at>=$3 ORDER BY command_type", [projectId, actorId, since])).rows.map(row => row.command_type as string);
/** One the user has to agree to, and one that stood still until it came to them: both asked. */
const twoAsked = async () => {
  const rule = await create(text({ kind: "规矩" })), late = await create();
  const asked = [...await told()]; toMorning(2); await told(); pass(DAY); asked.push(...await told()); pass(HOUR);
  assert.deepEqual(names(asked), ["user", "user"]); assert.deepEqual(asked.map(item => item.by), ["herald", "herald"]); logged.length = 0;
  return { rule, late, asked: asked.map(item => item.id), since: now() };
};
const states = (ids: string[]) => Promise.all(ids.map(async id => (await request(id)).state));

test("however often it was taken back, what is to be asked is asked", async () => {
  const { rule, late } = await twoAsked(), first = await create(), here = (await task(rule)).content;
  const open = async () => (await pool.query("SELECT task_id FROM decision_request WHERE project_id=$1 AND state='open'", [projectId])).rows.map(row => row.task_id as string).sort();
  // Each time around, both are taken back and asked again: another text and the first one again, another Task before it and gone again.
  for (let time = 0; time < 22; time++) {
    await update(rule, text({ kind: "规矩", change: `别的一套，第 ${time} 种。` })); await append(first); await round();
    assert.deepEqual(await open(), [rule]);
    await update(rule, here); await takeOut(first); await round();
    assert.deepEqual(await open(), [rule, late].sort(), `time ${time}`);
  }
  await news();
});

test("written as somebody else from now on: the one before takes back what was asked as them, and does nothing else", async () => {
  const { asked, since } = await twoAsked(), own = randomUUID();
  // The same answers, asked by the same one, but not by the service.
  await apply({ type: "decision.request.create", requestId: own, requestedFrom: "person", subject: "换个图标", question: "行不行", options: ["可以改", "先不改"] }, herald);
  settings = async () => ({ ...on, sender: "crier" });
  const fresh = (await told()).filter(item => item.id !== own);
  assert.deepEqual(await states(asked), ["withdrawn", "withdrawn"]); assert.equal((await request(own)).state, "open");
  assert.deepEqual(names(fresh), ["user", "user"]); assert.ok(fresh.every(item => item.by === "crier"));
  pass(5 * DAY); assert.ok((await told()).every(item => item.by === "crier"));
  assert.deepEqual(await doneAs("herald", since), ["decision.request.create", "decision.request.withdraw", "decision.request.withdraw"], "the first is their own");
  assert.deepEqual(logged, [`Improvement tasks: took back 2 open request(s) raised as herald in project ${projectId}`]);
  await apply({ type: "decision.request.withdraw", requestId: own, expectedVersion: 1, reason: "不问了" }, herald);
});

test("asked as the hour turned, and with no Session of the Leader to ask from: known as the service's own all the same", async () => {
  await create(text({ kind: "规矩" })); clock = Math.ceil(clock / HOUR) * HOUR + 500;
  await new ImprovementPump({ ...pumpDeps(), leaderSession: async () => null, now: () => new Date(clock - 1000).toISOString() }).tick();
  const [asked] = await news(); assert.equal(asked!.to, "user");
  settings = async () => null; await told(); assert.deepEqual(await states([asked!.id]), ["withdrawn"]);
});

test("nobody named to write as any more, or all of it turned off: what was asked is taken back, and that is all", async () => {
  for (const next of [{ ...on, sender: null }, null]) {
    const { asked, since, rule, late } = await twoAsked();
    settings = async () => next; assert.deepEqual(await told(), []);
    assert.deepEqual(await states(asked), ["withdrawn", "withdrawn"]);
    assert.deepEqual(await doneAs("herald", since), ["decision.request.withdraw", "decision.request.withdraw"]);
    settings = async () => on; await cancel(rule); await cancel(late); await told();
  }
});

test("what the project is set to cannot be read: nothing is taken back for that", async () => {
  const { asked } = await twoAsked(), said: unknown[] = [];
  await new ImprovementPump({ ...pumpDeps(), projects: async () => [projectId], watch: async () => { throw new Error("no answer"); }, onError: error => { said.push(error); } }).tick();
  assert.equal(said.length, 1); assert.deepEqual(await states(asked), ["open", "open"]);
});

test("whoever it was asked as is not there any more: it stays, is said so, and the others go on", async () => {
  const { asked, since } = await twoAsked(), pump = new ImprovementPump(pumpDeps());
  await pump.tick(); assert.deepEqual(pump.problems(), []);
  settings = async () => ({ ...on, sender: "crier" }); gone.add("herald");
  const after = new ImprovementPump(pumpDeps()); await after.tick();
  assert.deepEqual(await states(asked), ["open", "open"]); assert.deepEqual(await doneAs("herald", since), []);
  // Who raised them is said once, not at every round.
  await after.tick(); assert.deepEqual(logged, [`Improvement tasks: 2 open request(s) raised as herald in project ${projectId} cannot be taken back as them now`]);
  const [problem, ...more] = after.problems();
  assert.equal(problem!.section, "improvementTasks"); assert.equal(problem!.state, "partly"); assert.match(problem!.detail, /^2 open request/); assert.doesNotMatch(problem!.detail, /herald/); assert.deepEqual(more, []);
  for (const requestId of asked) await apply({ type: "decision.request.withdraw", requestId, expectedVersion: 1, reason: "那个身份没了" });
  await after.tick(); assert.deepEqual(after.problems(), []); assert.deepEqual((await news()).map(item => item.by), ["crier", "crier"]);
});

test("the Task is of another method now: what was asked about it is taken back", async () => {
  const taskId = await create(text({ kind: "规矩" })), [asked] = await told(), it = await task(taskId);
  await apply({ type: "task.update", taskId, expectedVersion: it.version, title: it.title, content: it.content, owner: it.owner, reason: "不走这一套", method: null });
  assert.deepEqual(await told(), []); assert.equal((await request(asked!.id)).state, "withdrawn");
});

test("from one to another and back: whoever has it now has it anew", async () => {
  const taskId = await create();
  await apply(await start(taskId)); await assign(taskId, "night");
  toMorning(2); assert.deepEqual(names(await told()), ["night"]);
  pass(DAY); assert.deepEqual(names(await told()), ["lead"]);
  for (const to of ["early", "night"] as const) {
    await assign(taskId, to);
    pass(DAY - MINUTE); assert.deepEqual(await told(), []);
    pass(MINUTE); assert.deepEqual(names(await told()), [to]);
  }
});

test("a round in which one cannot be looked at takes nothing of it back, and does the others", async () => {
  const taskId = await create();
  await apply(await start(taskId));
  toMorning(2); await told(); pass(DAY); await told(); pass(DAY);
  const [asked] = await told(), rule = await create(text({ kind: "规矩" })), said: unknown[] = [];
  await new ImprovementPump({ ...pumpDeps(), session: async () => { throw new Error("no answer"); }, onError: error => { said.push(error); } }).tick();
  assert.equal(said.length, 1); assert.equal((await request(asked!.id)).state, "open");
  const [other, ...more] = await news();
  assert.equal((await request(other!.id)).task_id, rule); assert.deepEqual(more, []);
  assert.deepEqual(await told(), []);
});

test("the user is the one who checks: they are asked to check, and nobody says that nothing reaches them", async () => {
  const taskId = await create(text(), { consumer: "person" });
  await apply(await start(taskId)); await handIn(taskId);
  toMorning(2);
  const [asked] = await told();
  assert.equal(asked!.to, "user"); assert.match(asked!.text, /^该你核对了：/); assert.match(asked!.text, /约的是你核对/); assert.deepEqual(asked!.options, ["换个人核", "先撤掉", "再等几天"]); assert.doesNotMatch(asked!.text, /叫不到|告诉过统筹/);
  pass(DAY);
  const [leader] = await told();
  assert.equal(leader!.to, "lead"); assert.match(leader!.text, /已经叫过 person。/); assert.match(leader!.text, /使用者那里已经问过/);
});

test("nobody to tell first: the Leader hears why", async () => {
  const assigned = await create();
  await assign(assigned, "night"); toMorning(2);
  const [waits] = await told();
  assert.equal(waits!.to, "lead"); assert.match(waits!.text, /分派了，还没有开工.*手上有它的人点不了/s); assert.doesNotMatch(waits!.text, /派出去/);
  await assign(assigned, "early");
  pass(DAY - MINUTE); assert.deepEqual(await told(), [], "given to another one: the usual wait, from now");
  pass(MINUTE); assert.deepEqual(names(await told()), ["lead"]);
  await cancel(assigned);

  const unchecked = await create(text(), { consumer: undefined });
  await apply(await start(unchecked)); await handIn(unchecked); toMorning(2);
  const [check] = await told();
  assert.equal(check!.to, "lead"); assert.match(check!.text, /没写由谁核/); assert.doesNotMatch(check!.text, /派出去/);
  await cancel(unchecked);

  const spec = (await pool.query("SELECT spec FROM team_revision WHERE project_id=$1 AND version=1", [projectId])).rows[0].spec;
  const team = (members: unknown[]) => pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) SELECT $1,max(version)+1,$2,'owner','seed',now() FROM team_revision WHERE project_id=$1", [projectId, { ...spec, members }]);
  await team([...spec.members, { name: "late", roleId: deskRole, actorId: "late-actor", sessionId: randomUUID() }]);
  const shared = await create();
  await apply(await start(shared)); toMorning(2);
  const [whose] = await told();
  await team(spec.members);
  assert.equal(whose!.to, "lead"); assert.match(whose!.text, /看不出它现在在谁手上/); assert.doesNotMatch(whose!.text, /派出去/);
});

test("what the user reads first was rewritten by somebody else: their yes to that is none, and they are asked again", async () => {
  const taskId = await create(text({ kind: "规矩" })), [first] = await told();
  const rewrite = (requestId: string) => apply({ type: "decision.request.brief.set", requestId, expectedVersion: 1, readerBrief: { question: "换个图标行不行", facts: [] } });
  await rewrite(first!.id); await answer(first!.id, "可以改");
  await refused("IMPROVEMENT_NOT_AGREED", await start(taskId));
  const [second] = await told();
  assert.equal(second!.to, "user"); assert.notEqual(second!.id, first!.id);
  await rewrite(second!.id);
  const [third] = await told();
  assert.equal(third!.to, "user"); assert.equal((await request(second!.id)).state, "withdrawn", "not left open beside the right one");
  await answer(third!.id, "可以改"); await apply(await start(taskId));
});

test("the acceptance is part of what the user says yes to: they see it, another one is asked about, and nothing hides in it", async () => {
  const table = (words: string) => `${text({ kind: "规矩" })}\n[//]: # (evoloop:acceptance)\n## 怎样算完成\n\n${words}\n\n[//]: # (/evoloop:acceptance)\n`;
  const hidden = await create(table("改成：别的一套"));
  assert.match(await refused("IMPROVEMENT_INCOMPLETE", await start(hidden), user), /手写的验收表/);
  assert.deepEqual(await told(), [], "not asked before it is all there"); await cancel(hidden);

  const taskId = await create(text({ kind: "规矩" }), { acceptance: undefined, acceptanceItems: [{ how: "打开交接页", expect: "第一行就是已经问过什么" }], notPass: "只改了别的行" });
  const [asked] = await told();
  assert.match(asked!.text, /怎样算完成[^]*第一行就是已经问过什么/); assert.doesNotMatch(asked!.text, /evoloop:acceptance/);
  await answer(asked!.id, "可以改");
  const it = await task(taskId);
  await apply({ type: "task.update", taskId, expectedVersion: it.version, title: it.title, content: it.content, owner: it.owner, reason: "改验收", acceptanceItems: [{ how: "打开交接页", expect: "随便写一行就行" }], notPass: "只改了别的行" });
  await refused("IMPROVEMENT_NOT_AGREED", await start(taskId));
  assert.deepEqual(names(await told()), ["user"]);
});

test("accepted by a paragraph beside the text: the user sees that too, and another one is asked about", async () => {
  const taskId = await create(text({ kind: "规矩" })), [asked] = await told();
  assert.match(asked!.text, /【怎样算完成】\n\n装的地方看得到新写法/);
  await answer(asked!.id, "可以改");
  const it = await task(taskId);
  await apply({ type: "task.update", taskId, expectedVersion: it.version, title: it.title, content: it.content, owner: it.owner, reason: "改验收", acceptance: "随便写一行就行" });
  await refused("IMPROVEMENT_NOT_AGREED", await start(taskId));
  const [again] = await told();
  assert.equal(again!.to, "user"); assert.match(again!.text, /随便写一行就行/);
});

test("a name that goes on for ever does not keep the user from being asked", async () => {
  const taskId = await create(text({ who: "没有这个人".repeat(120), kind: "规矩" })), [asked] = await told();
  assert.equal((await request(asked!.id)).task_id, taskId); assert.ok(asked!.text.length < 4300);
});

test("the team cannot be read: whoever agreed to look is told all the same, and not a second time when it can be read again", async () => {
  const taskId = await create(); await apply(await start(taskId)); await handIn(taskId); await check(taskId); pass(9 * DAY);
  const spec = (await pool.query("SELECT spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [projectId])).rows[0].spec;
  const team = (value: unknown) => pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) SELECT $1,max(version)+1,$2,'owner','seed',now() FROM team_revision WHERE project_id=$1", [projectId, value]);
  await team({ ...spec, later: "written by a newer version" }); await assert.rejects(workflow.improvementWatch(projectId), { code: "TEAM_UNREADABLE" });
  const lines = logged.length, one = reminder(); await one.remind(projectId); await one.remind(projectId);
  const [look, ...more] = await news(); assert.equal(look!.to, "retro"); assert.match(look!.text, /^【到日子该真用了】/); assert.deepEqual(more, []);
  assert.deepEqual(logged.slice(lines).map(line => /TEAM_UNREADABLE/.test(line)), [true]);
  await team(spec); assert.deepEqual(await told(), []); await cancel(taskId);
});

test("nothing of this touches a Task of another method, or a request somebody else raised", async () => {
  const other = await create("关闭后下一步：无", { method: null, liveUsePlan: undefined }), requestId = randomUUID();
  await apply(await start(other));
  await apply({ type: "decision.request.create", requestId, requestedFrom: "person", taskId: other, subject: "别的事", question: "行不行", options: ["可以改", "先不改"] }, herald);
  pass(30 * DAY);
  await told();
  assert.equal((await request(requestId)).state, "open");
  await cancel(other);
});

test("the user reads who it is as the list of the team has them: what the Session is called, and the seat before that", async () => {
  const taskId = await create(); await apply(await start(taskId));
  const first = async () => (await workflow.improvementWatch(projectId))!.chase.find(one => one.taskId === taskId)!.first;
  await apply({ type: "session.profile.set", target: { kind: "owned", sessionId: seats.night }, expectedVersion: 1, displayName: "夜班二号", purpose: "值夜", membership: "current", tenure: "resident", reason: "起个名字" });
  assert.deepEqual(await first(), { id: "night-actor", name: "night", shown: "夜班二号" });
  await pool.query(`INSERT INTO agent_seat(project_id,seat_id,role_id,name,current_seq,current_session_id,operation_id,create_reason,created_by,created_at)
    VALUES($1,$2,$3,'夜班',1,$4,$5,'seed','owner',now())`, [projectId, randomUUID(), deskRole, seats.night, randomUUID()]);
  assert.deepEqual(await first(), { id: "night-actor", name: "night", shown: "夜班" });
});
