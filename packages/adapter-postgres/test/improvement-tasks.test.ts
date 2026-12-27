// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// 改进任务, against a real database, with the real commands: what is held back before anybody starts, who has to give it out, and one at a time.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService, type WorkflowDependencies } from "@evoloop/core";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { SessionLinePump } from "../../../apps/coordinator/src/session-line/pump.ts";
import { ManagedLoopRunner, type ManagedLoopDependencies } from "../../../apps/coordinator/src/orchestration/runner.ts";
import { ConfigurationSectionClosed } from "../../../apps/coordinator/src/configuration-sections.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `improve_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool, { lead: async () => true });
const projectId = randomUUID(), leadRole = randomUUID(), retroRole = randomUUID(), deskRole = randomUUID(), deskA = randomUUID(), deskB = randomUUID();
const METHOD = "method-improve-one-thing";
type Settings = NonNullable<Awaited<ReturnType<NonNullable<WorkflowDependencies["improvementTasks"]>>>>;
const on: Settings = { leaderRoleId: null, owner: "person", timeZone: "Asia/Shanghai" };
let settings: () => Promise<Settings | null> = async () => on, reads = 0;
const hash = (body: string) => createHash("sha256").update(body).digest("hex");
const deps: WorkflowDependencies = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash },
  sessionLineBusinessActor: async (_project, sessionId) => ({ [deskA]: "night-a-actor", [deskB]: "night-b-actor" })[sessionId] ?? null,
  taskMethods: { describe: async name => name === METHOD ? { name, title: "改进任务", maturity: "trial", parts: ["document"] }
    : name === "method-other" ? { name, title: "别的", maturity: "trial" } : null, resultReviewer: () => null },
  memberRegistered: async () => true, canReceiveHandoff: async () => true, improvementTasks: async () => { reads++; return settings(); } };
const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
const all: Principal["permissions"] = ["task", "document", "session"];
const who = (actorId: string, more: Partial<Principal> = {}): Principal => ({ actorId, projectIds: [projectId], permissions: [...all, "management"], decisions: true, ...more });
const lead = who("leader-actor"), retro = who("retro-actor"), night = who("night-a-actor"), user = who("person", { identityKind: "human" }), checker = who("checker", { decisions: false });

before(async () => {
  await migrate(url!, schema);
  await apply({ type: "project.create", title: "One thing at a time" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const [role, proposal] of [[leadRole, { templateKey: "lead" }], [retroRole, { templateKey: "cognition" }], [deskRole, { roleClass: "business" }]] as const) {
      const revision = randomUUID();
      await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
        VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, role, revision]);
      await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
        VALUES($1,$2,$3,1,'trial',$4,'lead','trial',now(),now()+interval '1 day')`, [projectId, role, revision, proposal]);
    }
    await client.query("COMMIT");
  } finally { client.release(); }
  for (const [sessionId, by] of [[deskA, night], [deskB, who("night-b-actor")]] as const) {
    await apply({ type: "runtime.session.reserve", sessionId, roleId: deskRole, cwd: "/tmp/improve", authorizationScope: `desk:${sessionId}`, sandbox: "danger-full-access", approvalPolicy: "never" }, by);
    await runtime.beginSessionCreate(projectId, sessionId);
    const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)))!;
    await runtime.bindSession(projectId, sessionId, { owner: "evoloop-codex-app-server", projectId, sessionId, roleId: deskRole, cwd: "/tmp/improve",
      authorizationScope: saved.authorizationScope, nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
      resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  }
  // The team is written directly: team.configure has its own tests.
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'owner','seed',now())", [projectId, { routes: [], members: [
    { name: "leader", roleId: leadRole, actorId: "leader-actor" }, { name: "retro", roleId: retroRole, actorId: "retro-actor" },
    { name: "night-a", roleId: deskRole, actorId: "night-a-actor", sessionId: deskA }, { name: "night-b", roleId: deskRole, actorId: "night-b-actor", sessionId: deskB }, { name: "dev", roleId: deskRole, actorId: "dev-actor" }] }]);
});
after(async () => {
  await pool.end();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
});

// `written`: it came in through the command entry, as everything a person or an agent sends does.
const run = (data: Record<string, unknown>, by: Principal = lead, written = true): Promise<CommandResult> =>
  workflow.execute(by, { operationId: randomUUID(), ...data, projectId } as Command, [], undefined, undefined, written)
    .catch(error => ({ status: "rejected", operationId: "", code: (error as { code?: string }).code ?? "ERROR", message: String(error.message ?? error) }));
async function apply(data: Record<string, unknown>, by: Principal = lead) {
  const result = await run(data, by);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as Extract<CommandResult, { status: "applied" }>;
}
async function refused(code: string, data: Record<string, unknown>, by: Principal = lead, written = true) {
  const result = await run(data, by, written) as { status: string; code: string; message: string };
  assert.equal(result.status, "rejected", JSON.stringify(result));
  assert.equal(result.code, code, result.message);
  assert.doesNotMatch(result.message, /单子/, "read by people: never called that");
  return result.message;
}
const DAY = 86_400_000, day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10), at = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const text = (more: { who?: string; kind?: string; asks?: string; by?: string; day?: string } = {}) => `## 出自哪件真事

上周三夜班的一次交接。

## 什么毛病

同一个问题被问了两遍。

## 改哪一样

哪一类：${more.kind ?? "做法"}
改到谁：${more.who ?? "night-a"}
要先问的：${more.asks ?? "没有"}

改成：交接先写已经问过什么。

## 哪天装

${more.day ?? day(2)}

## 以前的数

一周里重复问了 7 次

## 谁提的

谁：${more.by ?? "night-a"}
原话在哪：交接记录第 3 条

关闭后下一步：无
`;
async function create(fields: Record<string, unknown> = {}, title = "交接先写已经问过什么") {
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title, owner: deskRole, consumer: "checker", acceptance: "装的地方看得到新写法", completionBoundary: "used", method: METHOD,
    content: text(), liveUsePlan: { by: "retro-actor", dueAt: at(9), where: "交接记录，重复问了几次" }, ...fields });
  return taskId;
}
const task = (taskId: string) => uow.read(projectId, async reader => (await reader.getTask(taskId))!);
const start = async (taskId: string) => ({ type: "task.start", taskId, expectedVersion: (await task(taskId)).version, reason: "开工" });
const queue = async (taskId: string, sessionId = deskA) => ({ type: "line.append", sessionId, taskId, expectedTaskVersion: (await task(taskId)).version, reason: "派给夜班" });
const assign = async (taskId: string) => ({ type: "task.assignment.set", taskId, expectedTaskVersion: (await task(taskId)).version, target: { kind: "owned", sessionId: deskA },
  recipientActorId: "night-a-actor", expectedVersion: 0, reason: "派给夜班" });
const update = async (taskId: string, fields: Record<string, unknown>) => { const now = await task(taskId);
  return { type: "task.update", taskId, expectedVersion: now.version, title: now.title, content: now.content, owner: now.owner, reason: "改一下", ...fields }; };
const cancel = async (taskId: string) => apply({ type: "task.cancel", taskId, expectedVersion: (await task(taskId)).version, reason: "收掉" });
const entryOf = async (taskId: string) => (await pool.query("SELECT * FROM session_line_entry WHERE project_id=$1 AND task_id=$2 ORDER BY appended_at DESC LIMIT 1", [projectId, taskId])).rows[0];
const clear = async (taskId: string) => { const entry = await entryOf(taskId);
  if (entry && entry.state !== "started") await apply({ type: "line.remove", entryId: entry.entry_id, expectedVersion: entry.version, reason: "拿出来" }); await cancel(taskId); };
const pump = new SessionLinePump({ workflow, credentials: async () => [lead, night], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
  onError: error => { throw error; }, recipientActorId: async () => "night-a-actor", retryBackoffMs: () => 0 });
const confirm = async (taskId: string) => { const assignment = (await workflow.getTaskAssignment(lead, projectId, taskId))!;
  const now = await task(taskId);
  await apply({ type: "task.assignment.acknowledge", taskId, expectedVersion: assignment.version, expectedTaskVersion: now.version, evidence: "读过这一版正文", verdict: "confirm", plan: "照正文改",
    expectedRevisionId: now.currentRevisionId }, night); };
/** The run it was started in is over: until then the Task cannot be cancelled. */
async function ended(taskId: string) {
  const runId = (await entryOf(taskId)).run_id;
  await runtime.beginDispatch(projectId, runId);
  const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
  await runtime.recordTurn(projectId, runId, `turn-${runId}`, "completed", "done", { completedAtUtc: new Date().toISOString() });
}
/** `run`: the paper is written in that run, which has to be over before it is handed in. */
async function installed(taskId: string, run?: { runId: string; end(): Promise<unknown> }) {
  const documentId = randomUUID(), body = "装在夜班的交接页，昨天装的。", saved = await apply({ type: "document.create", documentId, title: "装在哪", body, kind: "discussion" }, night);
  await run?.end();
  await apply({ type: "delivery.record", taskId, expectedVersion: (await task(taskId)).version, technicalResult: "passed", technicalEvidence: "看过", reason: "装上了",
    artifactRef: `document:${documentId}@${saved.revisionId}`, artifactRevision: saved.revisionId, contentHash: hash(body), ...(run && { runId: run.runId }) }, night);
  const deliveryId = (await workflow.getTask(lead, projectId, taskId)).deliveries!.at(-1)!.id;
  await apply({ type: "observation.record", taskId, deliveryId, observer: "checker", observerKind: "agent", result: "used", evidence: "去交接页看过", reason: "和正文一样",
    conditionResults: [{ number: 1, result: "passed", seen: "交接页第一行就是已经问过什么" }] }, checker);
  assert.ok((await workflow.recordHandovers(projectId)).recorded.includes(taskId));
  return deliveryId;
}
const used = (taskId: string, deliveryId: string, result: "good" | "bad") =>
  apply({ type: "task.liveUse.record", taskId, deliveryId, usedAt: new Date().toISOString(), where: "交接记录", seen: "这一周重复问了 2 次", result }, user);

test("off, it is a Task like any other: nothing is asked of it, whoever gives it out", async () => {
  for (const off of [async () => null, undefined] as const) {
    const plain = new WorkflowService({ ...deps, improvementTasks: off } as WorkflowDependencies);
    const one = await create({ content: "什么都没写。", liveUsePlan: undefined }), two = await create({ content: "什么都没写。", liveUsePlan: undefined });
    for (const taskId of [one, two]) assert.equal((await plain.execute(night, { ...await start(taskId), operationId: randomUUID(), projectId } as Command)).status, "applied", "whoever sends it, the service too");
    await cancel(one); await cancel(two);
  }
});

test("on, a Task of another method is not looked at, the settings are not even read, and it takes no place", async () => {
  const before = reads, others: string[] = [];
  for (const method of [null, "method-other"]) {
    others.push(await create({ method, content: "什么都没写。", liveUsePlan: undefined }));
    await apply(await start(others.at(-1)!), night);
  }
  assert.equal(reads, before);
  const taskId = await create();
  await apply(await start(taskId));
  for (const id of [...others, taskId]) await cancel(id);
});

test("it registers with parts missing; every way of giving it out names all of them at once, and nothing has moved", async () => {
  const taskId = await create({ content: "## 什么毛病\n\n同一个问题被问了两遍。", liveUsePlan: undefined });
  for (const command of [await start(taskId), await queue(taskId), await assign(taskId)])
    assert.match(await refused("IMPROVEMENT_INCOMPLETE", command), /出自哪件真事.*改哪一样（哪一类）.*哪天装.*以前的数.*liveUsePlan/);
  assert.equal((await task(taskId)).version, 1);
  assert.equal(await entryOf(taskId), undefined);
  await cancel(taskId);
});

test("what it hands in is the paper that says it is in place: a Task that struck it out, or that ends before it is used, does not start", async () => {
  const struck = await create({ parts: [{ kind: "document", without: "改代码，交 PR" }] });
  assert.match(await refused("IMPROVEMENT_INCOMPLETE", await start(struck)), /parts.*文档/);
  const short = await create({ completionBoundary: "delivered", liveUsePlan: undefined });
  assert.match(await refused("IMPROVEMENT_INCOMPLETE", await start(short)), /completionBoundary.*used/);
  await cancel(struck); await cancel(short);
});

test("once started the paper cannot be struck out, and a pull request in its place is not handed in", async () => {
  const taskId = await create(), without = [{ kind: "document", name: "文档", without: "改代码，交 PR" }];
  assert.deepEqual((await workflow.getTask(lead, projectId, taskId)).proposal?.parts, [{ kind: "document", name: "文档", fromMethod: true }]);
  await apply(await start(taskId));
  await refused("REOPEN_REQUIRED", await update(taskId, { parts: without }));
  await refused("REOPEN_REQUIRED", await update(taskId, { completionBoundary: "delivered" }));
  assert.match(await refused("DELIVERY_PARTS_MISSING", { type: "delivery.record", taskId, expectedVersion: (await task(taskId)).version, technicalResult: "passed", technicalEvidence: "看过", reason: "合了",
    artifactRef: "https://github.com/acme/widgets/pull/7", artifactRevision: "a".repeat(40), contentHash: hash("pr") }, night), /文档/);
  // Back in todo it can be, and then it does not start.
  await apply({ type: "task.reopen", taskId, expectedVersion: (await task(taskId)).version, reason: "改一下" });
  await apply(await update(taskId, { parts: without }));
  assert.match(await refused("IMPROVEMENT_INCOMPLETE", await start(taskId)), /parts.*文档/);
  await cancel(taskId);
});

test("the Leader gives it out and that is the agreement; nobody else's giving out counts, however much they may decide", async () => {
  const taskId = await create();
  for (const command of [await start(taskId), await queue(taskId), await assign(taskId)])
    for (const other of [night, retro]) assert.match(await refused("IMPROVEMENT_NOT_AGREED", command, other), /统筹/);
  await apply(await start(taskId));
  await cancel(taskId);
  const own = await create();
  await apply(await start(own), user);
  await cancel(own);
});

test("who is the Leader goes by what was accepted of a Role last: a revision still waiting to be accepted makes nobody the Leader, and takes nobody's place", async () => {
  const taskId = await create();
  const propose = async (roleId: string, proposal: object) => {
    const revision = randomUUID(), client = await pool.connect();
    const before = (await client.query<{ revision: string }>("SELECT current_revision_id AS revision FROM role_definition WHERE project_id=$1 AND role_id=$2", [projectId, roleId])).rows[0]!.revision;
    try {
      await client.query("BEGIN");
      await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
        VALUES($1,$2,$3,2,'candidate',$4,'retro-actor','proposed',now(),now()+interval '1 day')`, [projectId, roleId, revision, proposal]);
      await client.query("UPDATE role_definition SET version=2,state='candidate',current_revision_id=$3 WHERE project_id=$1 AND role_id=$2", [projectId, roleId, revision]);
      await client.query("COMMIT");
    } finally { client.release(); }
    return () => pool.query("UPDATE role_definition SET version=1,state='trial',current_revision_id=$3 WHERE project_id=$1 AND role_id=$2", [projectId, roleId, before]);
  };
  const back = [await propose(retroRole, { templateKey: "lead" }), await propose(leadRole, { roleClass: "business" })];
  try {
    assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId), retro), /统筹/);
    await apply(await start(taskId));
  } finally { for (const undo of back) await undo(); }
  await cancel(taskId);
});

test("a step the service takes by itself is nobody's agreement, though it signs as the Leader or the user", async () => {
  const taskId = await create();
  for (const command of [await start(taskId), await queue(taskId), await assign(taskId)])
    for (const by of [lead, user]) assert.match(await refused("IMPROVEMENT_NOT_AGREED", command, by, false), /没有人点过头/);
  await cancel(taskId);
});

test("to somebody without a Session it is not given at all: with its paper it is refused as before, and one a Flow took over has no paper", async () => {
  const give = async (taskId: string) => ({ type: "team.dispatch", taskId, expectedTaskVersion: (await task(taskId)).version, expectedTeamVersion: 1, to: "retro", reason: "给你" });
  const flow = (expectedVersion: number, spec: unknown) => apply({ type: "flow.configure", name: "change", expectedVersion, spec, reason: "试" });
  const plain = await create({ owner: retroRole });
  await refused("TASK_PARTS_UNSUPPORTED", await give(plain));
  await flow(0, { title: "改动", for: { taskKind: ["implementation"] }, checks: [{ id: "look", to: ["night-a"], required: true }], onNotUsed: "author", escalate: { notStarted: "30m" } });
  const taken = await create({ owner: retroRole, kind: "implementation", consumer: undefined });
  await flow(1, null);
  assert.equal((await workflow.getTask(lead, projectId, taken)).proposal?.parts ?? null, null);
  assert.match(await refused("IMPROVEMENT_INCOMPLETE", await give(taken)), /parts.*文档/);
  await cancel(plain); await cancel(taken);
});

test("the managed loop signs as the Leader and starts what it dispatched, and an 改进任务 it does not", async () => {
  const loop = { projectId, id: randomUUID(), state: "active", cognitiveRoleId: retroRole, bootstrapEventId: randomUUID() }, none = async () => ({ items: [], nextCursor: null });
  const loopStarts = async (taskId: string) => {
    const dispatch = { projectId, id: randomUUID(), loopId: loop.id, sourceEventId: randomUUID(), taskId, taskVersion: (await task(taskId)).version, parentDispatchId: null,
      recipientRoleId: deskRole, purpose: "work", authorizationScopeId: "loop", state: "dispatching" };
    const runner = new ManagedLoopRunner({ projects: [projectId], reader: () => lead, workflow, now: () => new Date().toISOString(), canWrite: () => true, runtime: { pump: async () => {} },
      orchestration: { listLoops: async () => ({ items: [loop], nextCursor: null }), getLoop: async () => loop, listSourceFacts: none, listInbox: none,
        listDispatches: async () => ({ items: [dispatch], nextCursor: null }) },
      controller: async () => ({ principal: lead, authorizationScopeId: "loop", cwd: "/tmp/improve", sandbox: "danger-full-access", approvalPolicy: "never" }) } as unknown as ManagedLoopDependencies);
    await runner.pump();
    return runner.status().faults.map(fault => fault.code).join();
  };
  const plain = await create({ method: null }), taskId = await create();
  assert.doesNotMatch(await loopStarts(plain), /IMPROVEMENT/);
  assert.equal((await task(plain)).state, "in_progress");
  assert.match(await loopStarts(taskId), /^WORKFLOW_IMPROVEMENT_NOT_AGREED: .*没有人点过头/);
  assert.equal((await task(taskId)).state, "todo");
  await cancel(plain); await cancel(taskId);
});

test("the user assigned it to a Session, and that is not yet the word to start: the Leader is told who has to start it", async () => {
  const taskId = await create({ content: text({ kind: "规矩" }) });
  await apply(await assign(taskId), user);
  assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /使用者本人把它排进队伍，或者点“开始任务”；只分派给会话不算/);
  await apply(await start(taskId), user);
  await cancel(taskId);
});

test("whoever the Leader's notices go to is the Leader, whatever its Role was made from", async () => {
  const taskId = await create();
  try {
    settings = async () => ({ ...on, leaderRoleId: deskRole });
    assert.match(await refused("IMPROVEMENT_NOT_AGREED", await start(taskId)), /改到统筹自己头上/);
  } finally { settings = async () => on; }
  await cancel(taskId);
});

test("what is the user's to agree to is given out by the user alone, and the refusal says why", async () => {
  await apply({ type: "project.member.name.set", memberId: "leader-actor", displayName: "Big Boss", expectedVersion: 0, reason: "登记" }, user);
  for (const [more, why] of [[{ who: "leader" }, /改到统筹自己头上/], [{ who: "night-a、retro" }, /改到复盘自己头上/], [{ who: "nobody" }, /没有「nobody」/], [{ kind: "规矩" }, /改的是规矩/],
    [{ asks: "新页面" }, /新页面/], [{ by: "统筹" }, /统筹自己提的/], [{ by: "leader-actor" }, /统筹自己提的/], [{ by: "Big Boss" }, /统筹自己提的/]] as const) {
    const taskId = await create({ content: text(more) });
    const message = await refused("IMPROVEMENT_NOT_AGREED", await start(taskId));
    assert.match(message, why); assert.match(message, /使用者/);
    await apply(await start(taskId), user);
    await cancel(taskId);
  }
});

test("no user known, no team known, or settings that cannot be read: it is held back and said, never taken as agreed", async () => {
  const taskId = await create(), asked = await create({ content: text({ kind: "规矩" }) });
  try {
    settings = async () => ({ ...on, owner: null });
    await refused("IMPROVEMENT_NOT_AGREED", await start(asked), user);
    settings = async () => { throw new ConfigurationSectionClosed("improvementTasks"); };
    for (const command of [await start(taskId), await queue(taskId), await assign(taskId)])
      await assert.rejects(workflow.execute(lead, { ...command, operationId: randomUUID(), projectId } as Command), (error: unknown) => error instanceof ConfigurationSectionClosed && error.section === "improvementTasks");
    assert.equal((await task(taskId)).state, "todo");
    settings = async () => on;
    await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,2,NULL,'owner','retired',now())", [projectId]);
    await refused("IMPROVEMENT_NOT_AGREED", await start(taskId));
  } finally {
    settings = async () => on;
    await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) SELECT project_id,3,spec,actor_id,reason,now() FROM team_revision WHERE project_id=$1 AND version=1", [projectId]);
  }
  await cancel(taskId); await cancel(asked);
});

test("two given out in the same moment: one goes, the other is told which one it waits for", async () => {
  for (let round = 0; round < 5; round++) {
    const one = await create({}, "第一件"), two = await create({}, "第二件");
    const results = await Promise.all([run(await queue(one, deskA)), run(await queue(two, deskB))]);
    assert.deepEqual(results.map(result => result.status).sort(), ["applied", "rejected"], JSON.stringify(results));
    const lost = results.findIndex(result => result.status === "rejected"), said = results[lost] as { code: string; message: string };
    assert.equal(said.code, "IMPROVEMENT_ON_TRIAL"); assert.match(said.message, lost ? /第一件/ : /第二件/);
    assert.match(said.message, /还没开工.*line\.remove/, "it only waits: there is nothing to wait for that will be found good");
    await refused("IMPROVEMENT_ON_TRIAL", await start(lost ? two : one));
    await clear(one); await clear(two);
  }
});

test("the place is free once it was found good or was cancelled, and not while it is in use or was found bad", async () => {
  const first = await create(), next = await create({}, "下一件");
  await apply(await start(first));
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(next)), /还没有结论.*记了好用/);
  const deliveryId = await installed(first);
  await refused("IMPROVEMENT_ON_TRIAL", await start(next));
  await used(first, deliveryId, "bad");
  await refused("IMPROVEMENT_ON_TRIAL", await start(next));
  await cancel(first);
  await apply(await start(next));
  const last = await create({}, "最后一件");
  await refused("IMPROVEMENT_ON_TRIAL", await start(last));
  const nextDelivery = await installed(next);
  await used(next, nextDelivery, "good");
  await apply(await start(last));
  await cancel(last);
  await used(next, nextDelivery, "bad"); // It was good, and then it was not: it is on trial again.
  const after = await create({}, "再下一件");
  await refused("IMPROVEMENT_ON_TRIAL", await start(after));
  await cancel(next); await cancel(after);
});

test("through a line: the entry keeps who gave it out, and the Task starts on that", async () => {
  const taskId = await create();
  await apply(await queue(taskId));
  await pump.tick(); await pump.tick();
  assert.equal((await entryOf(taskId)).step, "confirm", (await entryOf(taskId)).suspend_reason);
  await confirm(taskId);
  for (let i = 0; i < 3; i++) await pump.tick();
  assert.equal((await task(taskId)).state, "in_progress", (await entryOf(taskId)).suspend_reason);
  await ended(taskId); await pump.tick();
  await cancel(taskId);
});

test("found bad: where it is turned on it is to be taken out; where it is not, it goes back with the words every Task has", async () => {
  for (const [state, words] of [[{ ...on, sender: "herald" }, /【撤掉】/], [null, /【返工】/]] as const) {
    settings = async () => state;
    const taskId = await create();
    await apply(await queue(taskId)); await pump.tick(); await pump.tick(); await confirm(taskId);
    for (let i = 0; i < 3; i++) await pump.tick();
    const runId = (await entryOf(taskId)).run_id;
    await runtime.beginDispatch(projectId, runId);
    const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
    await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
    const deliveryId = await installed(taskId, { runId, end: () => runtime.recordTurn(projectId, runId, `turn-${runId}`, "completed", "done", { completedAtUtc: new Date().toISOString() }) });
    await used(taskId, deliveryId, "bad");
    // Which wait it is, by which nobody is told the same twice: the line gives it out again and they say that they have it, and it is still that one.
    const wait = async () => (await workflow.improvementWatch(projectId))?.chase.find(chase => chase.taskId === taskId), before = await wait(), given = (await workflow.getTaskAssignment(lead, projectId, taskId))!.version;
    assert.equal(before?.stage, state ? "undo" : undefined);
    for (let i = 0; i < 3; i++) await pump.tick();
    const { content } = (await pool.query("SELECT content FROM session_message WHERE project_id=$1 AND content LIKE '%'||$2||'%' ORDER BY created_at DESC LIMIT 1", [projectId, taskId])).rows[0];
    assert.match(content, words);
    await confirm(taskId);
    assert.ok((await workflow.getTaskAssignment(lead, projectId, taskId))!.version > given); assert.deepEqual(await wait(), before);
    await clear(taskId);
  }
  settings = async () => on;
});

test("changed while it waited in the line, it stops there and says so; another day to put it in is no change", async () => {
  const changed = await create();
  await apply(await queue(changed));
  await apply(await update(changed, { content: text().replace("交接先写已经问过什么。", "交接什么都不写。") }), night);
  await pump.tick(); await pump.tick();
  const stopped = await entryOf(changed);
  assert.equal(stopped.state, "suspended"); assert.match(stopped.suspend_reason, /^IMPROVEMENT_NOT_AGREED: .*改过/);
  assert.equal((await task(changed)).state, "todo");
  await clear(changed);

  const easier = await create();
  await apply(await queue(easier));
  await apply(await update(easier, { acceptance: "随便写一行就行" }), night);
  await pump.tick(); await pump.tick();
  assert.match((await entryOf(easier)).suspend_reason, /^IMPROVEMENT_NOT_AGREED: .*验收又改过/);
  await clear(easier);

  const later = await create();
  await apply(await queue(later));
  await apply(await update(later, { content: text({ day: day(4) }) }), night);
  await pump.tick(); await pump.tick();
  assert.equal((await entryOf(later)).step, "confirm", (await entryOf(later)).suspend_reason);
  await clear(later);
});

test("put into a line by the clock, nobody agreed to it: it stops when its turn comes", async () => {
  const taskId = await create();
  await apply(await queue(taskId));
  await pool.query("UPDATE session_line_entry SET source='schedule',schedule_id=$3 WHERE project_id=$1 AND task_id=$2", [projectId, taskId, randomUUID()]);
  await pump.tick(); await pump.tick();
  const stopped = await entryOf(taskId);
  assert.equal(stopped.state, "suspended"); assert.match(stopped.suspend_reason, /^IMPROVEMENT_NOT_AGREED: .*没有人点过头/);
  await pool.query("UPDATE session_line_entry SET source='leader',schedule_id=NULL WHERE project_id=$1 AND task_id=$2", [projectId, taskId]);
  await clear(taskId);
});

test("the settings cannot be read when its turn comes: it is not stopped, and goes on by itself once they are right", async () => {
  const taskId = await create(), said: unknown[] = [];
  await apply(await queue(taskId));
  settings = async () => { throw new ConfigurationSectionClosed("improvementTasks"); };
  const patient = new SessionLinePump({ workflow, credentials: async () => [lead, night], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
    onError: error => { said.push(error); }, recipientActorId: async () => "night-a-actor", retryBackoffMs: () => 0 });
  try { await patient.tick(); await patient.tick(); } finally { settings = async () => on; }
  assert.equal((await entryOf(taskId)).state, "starting"); assert.ok(said.length && said.every(error => error instanceof ConfigurationSectionClosed));
  await pump.tick();
  assert.equal((await entryOf(taskId)).step, "confirm", (await entryOf(taskId)).suspend_reason);
  await clear(taskId);
});

test("two that already waited when it was turned on do not hold each other up: the first whose turn comes starts", async () => {
  const one = await create({}, "第一件"), two = await create({}, "第二件");
  settings = async () => null;
  await apply(await queue(one, deskA)); await apply(await queue(two, deskB));
  settings = async () => on;
  await pump.tick(); await pump.tick();
  await confirm(one);
  for (let i = 0; i < 3; i++) await pump.tick();
  assert.equal((await task(one)).state, "in_progress", (await entryOf(one)).suspend_reason);
  assert.equal((await task(two)).state, "todo");
  await clear(two); await ended(one); await pump.tick(); await cancel(one);
});

/** Those two Sessions serve a chat group each, while `work` runs: before and after it nobody is on the roster, and every one takes up everything. */
async function inGroups(work: () => Promise<void>, groups: Record<string, string> = { [deskA]: "active", [deskB]: "active" }) {
  for (const [sessionId, state] of Object.entries(groups))
    await pool.query(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at)
      VALUES($1,$2,'chat','one',$3,'一个群','group','customer','person',$4,'doorbell',10,$5,'person','person',1,now(),now())`, [projectId, randomUUID(), `room-${sessionId}`, sessionId, state]);
  try { await work(); } finally { await pool.query("DELETE FROM message_group WHERE project_id=$1", [projectId]); }
}
const about = (who: string, title = "这一件", more: Parameters<typeof text>[0] = {}) => create({ content: text({ who, ...more }) }, title);

test("one group at a time: another group can start, and what shares a group or takes up everything waits, and is told for which and why", () => inGroups(async () => {
  const first = await about("night-a", "第一件"), other = await about("night-b", "另一个群");
  await apply(await start(first));
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(await about("night-a"))), /「第一件」也改到「night-a」，还没有结论/);
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(await about("night-b、night-a"))), /「第一件」也改到「night-a」，还没有结论/);
  for (const [who, why] of [["所有人", "改到所有人"], ["night-b、leader", "改到统筹"], ["night-b、retro", "改到复盘"], ["night-b、dev", "群名册里没有「dev」"], ["nobody", "团队里没有「nobody」"]] as const)
    assert.ok((await refused("IMPROVEMENT_ON_TRIAL", await start(await about(who)), user)).includes(`这件占全部（${why}），「第一件」还没有结论`), who);
  await apply(await start(other));
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(await about("所有人")), user), /前面一共 2 件，都要等/);
  await cancel(first);
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(await about("night-b、night-a")), user), /「另一个群」也改到「night-b」/);
  await cancel(other);
  const all = await about("所有人", "改到大家");
  await apply(await start(all), user);
  for (const who of ["night-a", "night-b"]) assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(await about(who))), /「改到大家」占全部（改到所有人），还没有结论/);
  await cancel(all);
  for (const { task_id: left } of (await pool.query("SELECT task_id FROM task WHERE project_id=$1 AND state='todo'", [projectId])).rows) await cancel(left);
}));

test("a Session that is not on the roster is no group; one whose group was retired still is", () => inGroups(async () => {
  const first = await about("night-a", "第一件"), next = await about("night-b");
  await apply(await start(first));
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(next)), /这件占全部（群名册里没有「night-b」），「第一件」还没有结论/);
  await cancel(first); await cancel(next);
}, { [deskA]: "active" }).then(() => inGroups(async () => {
  const first = await about("night-a"), next = await about("night-b");
  await apply(await start(first)); await apply(await start(next));
  await cancel(first); await cancel(next);
}, { [deskA]: "retired", [deskB]: "human" })));

test("another Session under that name while the roster still has the one before: it takes up everything, on trial already or not, until the roster has it too", () => inGroups(async () => {
  const { spec } = (await pool.query("SELECT spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [projectId])).rows[0];
  const sits = (sessionId: string) => pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) SELECT $1,max(version)+1,$2,'owner','seed',now() FROM team_revision WHERE project_id=$1",
    [projectId, { ...spec, members: spec.members.map((one: { name: string }) => one.name === "night-b" ? { ...one, sessionId } : one) }]);
  const moved = randomUUID(), trial = await about("night-b", "试着的"), other = await about("night-a", "别的群");
  await apply(await start(trial));
  try {
    await sits(moved);
    assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(other)), /「试着的」占全部（群名册里没有「night-b」），还没有结论/);
    await cancel(trial); await apply(await start(other));
    const next = await about("night-b");
    assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(next)), /这件占全部（群名册里没有「night-b」），「别的群」还没有结论/);
    await pool.query("UPDATE message_group SET session_id=$2 WHERE project_id=$1 AND session_id=$3", [projectId, moved, deskB]);
    await apply(await start(next));
    await cancel(next); await cancel(other);
  } finally { await sits(deskB); }
}));

test("one that was started before this was turned on, and says nowhere on whom, takes up everything", () => inGroups(async () => {
  settings = async () => null;
  const first = await create({ content: "什么都没写。", liveUsePlan: undefined }, "早就开工的");
  await apply(await start(first));
  settings = async () => on;
  const next = await about("night-b");
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(next)), /「早就开工的」占全部（没写清改到谁）/);
  await cancel(first); await cancel(next);
}));

test("what it says cannot change while it is tried; put back and written for another group, it takes up that one and not the first", () => inGroups(async () => {
  const taskId = await about("night-a", "换了群的"), content = text({ who: "night-b" });
  await apply(await start(taskId));
  await refused("REOPEN_REQUIRED", await update(taskId, { content }));
  await apply({ type: "task.reopen", taskId, expectedVersion: (await task(taskId)).version, reason: "换到另一个群试" });
  await apply(await update(taskId, { content }));
  await apply(await start(taskId));
  const same = await about("night-b"), free = await about("night-a");
  assert.match(await refused("IMPROVEMENT_ON_TRIAL", await start(same)), /「换了群的」也改到「night-b」/);
  await apply(await start(free));
  for (const each of [taskId, same, free]) await cancel(each);
}));

test("given out in the same moment: two for two groups both go, and of two for one group only one does", () => inGroups(async () => {
  for (let round = 0; round < 5; round++) for (const [who, applied] of [["night-b", 2], ["night-a", 1]] as const) {
    const one = await about("night-a"), two = await about(who);
    const results = await Promise.all([run(await queue(one, deskA)), run(await queue(two, deskB))]);
    assert.equal(results.filter(result => result.status === "applied").length, applied, JSON.stringify(results));
    for (const result of results) if (result.status === "rejected") assert.equal((result as { code: string }).code, "IMPROVEMENT_ON_TRIAL");
    await clear(one); await clear(two);
  }
}));

test("one that waits for more than one group is not passed again and again: once its day has come, those registered after it let it go first", () => inGroups(async () => {
  const trial = await about("night-a", "在试的"), before = await about("night-b", "早登记的"), due = { day: day(0) };
  await apply(await start(trial));
  const waits = await about("dev", "改到大家的", due);
  const late = async () => about("night-b", "晚登记的"), goes = async (taskId: string) => { await apply(await start(taskId)); await cancel(taskId); };
  const next = await late(), said = await refused("IMPROVEMENT_ON_TRIAL", await start(next));
  assert.match(said, /先让「改到大家的」/); assert.match(said, /占全部（群名册里没有「dev」）/); assert.ok(said.includes(waits)); assert.match(said, /“哪天装”往后挪，或者取消那件/);
  await refused("IMPROVEMENT_ON_TRIAL", await queue(next, deskB)); await refused("IMPROVEMENT_ON_TRIAL", await assign(next));
  await goes(before);

  const becomes = async (content: string) => apply(await update(waits, { content }));
  await becomes(text({ who: "dev", day: day(2) })); await goes(next); // Its day may move, and it says so.
  for (const content of [text({ who: "dev", ...due }).replace("一周里重复问了 7 次", "待定"), text({ who: "所有人", ...due })]) { await becomes(content); await goes(await late()); } // Not complete; the user's to agree to, and they have not.
  await becomes(text({ who: "dev", ...due })); const again = await late(); await refused("IMPROVEMENT_ON_TRIAL", await start(again));
  const unsaid = [{ how: "打开交接页" }], written = [{ how: "打开交接页", expect: "第一行就是已经问过什么" }], checks = async (acceptanceItems: unknown) => apply(await update(waits, { acceptanceItems, notPass: "只改了一处" }));
  await checks(unsaid); await goes(await late()); await checks(written); await refused("IMPROVEMENT_ON_TRIAL", await start(again)); // It would be refused itself, whatever is on trial.
  await cancel(waits); await goes(again);
  const same = await about("night-a", "也日子到了，等的是另一个群", due); await goes(await late()); await cancel(same);

  const third = await about("dev", "又一件改到大家的", { day: day(2) }), last = await about("night-b", "先进了队伍的");
  await apply(await queue(last));
  await apply(await update(third, { content: text({ who: "dev", ...due }) }));
  await pump.tick(); await pump.tick();
  assert.equal((await entryOf(last)).step, "confirm", `it was in a line before: ${(await entryOf(last)).suspend_reason}`);
  await clear(last);
  const small = await late(); await refused("IMPROVEMENT_ON_TRIAL", await start(small));
  await cancel(trial);
  await apply(await start(third)); await cancel(third); await goes(small);
}));

test("nothing on trial keeps it: it can go, and then whoever gives them out chooses which goes first", () => inGroups(async () => {
  const first = await about("dev", "改到大家的", { day: day(0) }), after = await about("night-b");
  await apply(await start(after));
  await cancel(after); await cancel(first);
}));
