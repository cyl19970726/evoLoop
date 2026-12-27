// The goal map (docs/architecture/goal-map.md) against a real database and the real commands: many Tasks stopped in every place,
// read by two identities, each Task compared with what the task list says about it. Dedicated evoloop_*_test database.
// GOAL_MAP_TASKS sets how many Tasks are built (default 300).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { dayIn } from "@evoloop/contracts/stage-projection";
import type { GoalMap, TaskPlace } from "@evoloop/contracts/goal-map";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgLeaderWorkWriter, readLeaderWorkTasks } from "../../packages/adapter-postgres/src/work-index.ts";
import { seedSealingWorkerSubmission } from "../../packages/adapter-postgres/test/signed-worker-fixture.js";
import { readGoalMap, registerGoalMapRoutes } from "../../apps/coordinator/src/goal-map/routes.ts";
import { createLeaderWorkIndexReader } from "../../apps/coordinator/src/work-management/work-index.ts";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.ts";
import { readDecisionsForMe } from "@evoloop/adapter-postgres/decisions-for-me";
import { ownSessionIsDoingIt, ownSessionIsStuck, ownSessionNoted, ownSessionWasMerged } from "@evoloop/contracts/own-session-store";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_goalmap_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const total = Number(process.env.GOAL_MAP_TASKS ?? 300);

const projectId = randomUUID(), roleId = randomUUID(), sessionId = randomUUID(), roleRevision = randomUUID();
const deps = {
  uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash },
  sessionLineBusinessActor: async () => "worker", requireCompletionBoundary: true,
};
const workflow = new WorkflowService(deps);
const runtime = new RuntimeWorkflowService(deps);
const all: Principal["permissions"] = ["task", "document", "session"];
const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: [...all, "management"], decisions: true, decisionSubject: "lead" };
const worker: Principal = { actorId: "worker", projectIds: [projectId], permissions: all, decisions: true };
const checker: Principal = { actorId: "checker", projectIds: [projectId], permissions: all };
const person: Principal = { actorId: "person", projectIds: [projectId], permissions: all, identityKind: "human", decisions: true, decisionSubject: "person" };
const outsider: Principal = { actorId: "outsider", projectIds: [randomUUID()], permissions: all };

const app = Fastify();
app.decorateRequest("principal", null);
app.addHook("onRequest", async (request, reply) => {
  request.principal = ({ "Bearer person": person, "Bearer lead": lead, "Bearer outsider": outsider } as Record<string, Principal>)[request.headers.authorization ?? ""] ?? null;
  if (!request.principal) return reply.code(401).send({ code: "UNAUTHENTICATED" });
});
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : 409).send({ code: error.code, message: error.message });
  return reply.code(400).send({ code: "INVALID_INPUT", message: (error as Error).message });
});
const personsOf = async () => (id: string) => id === person.actorId;
registerGoalMapRoutes(app, workflow, pool, personsOf);

async function apply(data: Record<string, unknown>, principal: Principal = lead) {
  const result = await workflow.execute(principal, { operationId: randomUUID(), ...data, projectId } as Command) as CommandResult;
  assert.equal(result.status, "applied", `${String(data.type)}: ${JSON.stringify(result)}`);
  return result as Extract<CommandResult, { status: "applied" }>;
}
const current = async (taskId: string) => (await uow.read(projectId, reader => reader.getTask(taskId)))!;
const version = async (taskId: string) => (await current(taskId)).version;

const items = [{ how: "打开页面", expect: "看到结果" }];
const passed = [{ number: 1, result: "passed", seen: "页面上出现了结果那一行" }];
/** What each built Task is meant to show the person, and the lead. */
const expected = new Map<string, { person: TaskPlace; lead: TaskPlace; kind: string }>();
const stages: string[] = [], goals: string[] = [];

async function create(kind: string, forPerson: TaskPlace, forLead: TaskPlace, extra: Record<string, unknown> = {}) {
  const taskId = randomUUID(), index = expected.size;
  await apply({ type: "task.create", taskId, owner: roleId, consumer: checker.actorId, title: `${kind} ${index}`, content: "做一件事。",
    completionBoundary: "used", acceptanceItems: items, notPass: "打不开", taskSize: "small", ...extra });
  // Every fifth Task belongs to no stage.
  if (index % 5 !== 0) await apply({ type: "task.stage.set", taskId, stageId: stages[index % stages.length], reason: "Plan" });
  expected.set(taskId, { person: forPerson, lead: forLead, kind });
  return taskId;
}

async function session(id: string) {
  await apply({ type: "runtime.session.reserve", sessionId: id, roleId, cwd: "/tmp/goal-map", authorizationScope: "project",
    sandbox: "danger-full-access", approvalPolicy: "never" }, worker);
  await runtime.beginSessionCreate(projectId, id);
  const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(id)))!;
  await runtime.bindSession(projectId, id, {
    owner: "evoloop-codex-app-server", projectId, sessionId: id, roleId, cwd: "/tmp/goal-map",
    authorizationScope: "project", nativeThreadId: `thread-${id}`, nativeSessionId: `native-${id}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId },
  });
  return id;
}

async function run(taskId: string, state: "completed" | "failed", on = sessionId) {
  const runId = randomUUID(), task = await current(taskId);
  if (task.state === "todo") await apply({ type: "task.start", taskId, expectedVersion: task.version, reason: "Start" });
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId: on, expectedVersion: await version(taskId), input: "Do it." });
  await runtime.beginDispatch(projectId, runId);
  const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
  await runtime.recordTurn(projectId, runId, `turn-${runId}`, state, "Result", { completedAtUtc: new Date().toISOString() });
  return runId;
}

/** After a delivery was sent back, the next one is made on a new revision. */
async function redo(taskId: string) {
  await apply({ type: "task.reopen", taskId, expectedVersion: await version(taskId), reason: "Rework" });
}

async function deliver(taskId: string) {
  const runId = await run(taskId, "completed"), expectedVersion = await version(taskId), operationId = randomUUID();
  const n = expected.size;
  const intent = { artifactRef: `artifact://result/${taskId}/${n}`, artifactRevision: hash(`${taskId}${operationId}`).slice(0, 40), contentHash: hash(operationId),
    technicalResult: "passed" as const, technicalEvidence: "CI green", reason: "Delivered" };
  await seedSealingWorkerSubmission(pool, projectId, taskId, runId, worker.actorId, operationId, expectedVersion, intent);
  return (await apply({ type: "delivery.record", operationId, taskId, runId, expectedVersion, ...intent }, worker)).revisionId!;
}

const observe = (taskId: string, deliveryId: string, observer: Principal, result: "used" | "failed") => apply({ type: "observation.record", taskId, deliveryId,
  observer: observer.actorId, observerKind: "agent", result, evidence: "Opened it", reason: "Checked",
  ...(result === "used" ? { conditionResults: passed } : {}) }, observer);
const use = (taskId: string, deliveryId: string) => apply({ type: "task.liveUse.record", taskId, deliveryId, usedAt: new Date().toISOString(),
  where: "页面", seen: "结果那一行在。", result: "good" }, person);

before(async () => {
  await migrate(url!, schema);
  await apply({ type: "project.create", title: "Goal map" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, roleId, roleRevision]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{"title":"开发"}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [projectId, roleId, roleRevision]);
    await client.query("COMMIT");
  } finally { client.release(); }
  await session(sessionId);

  for (let g = 0; g < 3; g++) {
    const goalId = randomUUID(); goals.push(goalId);
    await apply({ type: "goal.create", goalId, outcome: `目标 ${g}\n说明`, constraints: "无", consumer: "person", authority: "lead", scope: "这个项目", owner: "lead" });
    for (let s = 0; s < 8; s++) {
      const stageId = randomUUID(); stages.push(stageId);
      await apply({ type: "stage.propose", stageId, goalId, deliverable: `交付 ${g}-${s}`, learningQuestion: "有用吗？", shortName: `站 ${s}`,
        checkMethod: "打开看", dueOn: `2026-${String(1 + s).padStart(2, "0")}-15`, reason: "Plan" });
      await apply({ type: "stage.accept", stageId, expectedVersion: 1, reason: "Go" });
    }
  }

  const share = Math.floor(total / 10);
  const used: Array<[string, string]> = [], toHandOver: string[] = [];
  for (let i = 0; i < share; i++) await create("not_started", "not_started", "not_started");
  for (let i = 0; i < share; i++) {
    const taskId = await create("doing", "doing", "doing");
    await apply({ type: "task.assignment.set", taskId, expectedTaskVersion: 1, target: { kind: "owned", sessionId }, recipientActorId: worker.actorId,
      expectedVersion: 0, reason: "Assign" });
    await apply({ type: "task.assignment.release", taskId, expectedVersion: 1, reason: "Hand back" });
    await apply({ type: "task.assignment.set", taskId, expectedTaskVersion: 1, target: { kind: "owned", sessionId }, recipientActorId: worker.actorId,
      expectedVersion: 2, reason: "Assign again" });
    await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  }
  // Rework after several deliveries, each rejected.
  for (let i = 0; i < share; i++) {
    const taskId = await create("rework", "rework", "rework");
    await observe(taskId, await deliver(taskId), checker, "failed");
    await redo(taskId);
    await observe(taskId, await deliver(taskId), checker, "failed");
  }
  for (let i = 0; i < share; i++) await deliver(await create("accept_person", "waiting_you", "waiting_other",
    { consumer: person.actorId, acceptanceTarget: "human", acceptancePurpose: "acceptance" }));
  for (let i = 0; i < share; i++) await deliver(await create("accept_lead", "waiting_other", "waiting_you", { consumer: lead.actorId }));
  for (let i = 0; i < share; i++) {
    const taskId = await create("handed", "handed_over", "handed_over", { liveUsePlan: { by: person.actorId,
      dueAt: new Date(Date.now() + 3_600_000).toISOString(), where: "页面" } });
    await observe(taskId, await deliver(taskId), checker, "used");
    toHandOver.push(taskId);
  }
  for (let i = 0; i < share; i++) {
    const taskId = await create("used", "used", "used", { liveUsePlan: { by: person.actorId,
      dueAt: new Date(Date.now() + 3_600_000).toISOString(), where: "页面" } });
    // A first delivery that came back, then one that was accepted and used.
    await observe(taskId, await deliver(taskId), checker, "failed");
    await redo(taskId);
    const deliveryId = await deliver(taskId);
    await observe(taskId, deliveryId, checker, "used");
    await observe(taskId, deliveryId, checker, "used");
    used.push([taskId, deliveryId]);
  }
  for (let i = 0; i < share; i++) {
    const taskId = await create("cancelled", "cancelled", "cancelled");
    await apply({ type: "task.cancel", taskId, expectedVersion: 1, reason: "Not needed" });
  }
  // Closed at "delivered" without any real use: handed over, never green.
  for (let i = 0; i < share; i++) {
    const taskId = await create("closed", "handed_over", "handed_over", { completionBoundary: "delivered" });
    const deliveryId = await deliver(taskId);
    await observe(taskId, deliveryId, checker, "used");
    await apply({ type: "task.close", taskId, deliveryId, expectedVersion: await version(taskId), acceptanceResult: "met", acceptanceEvidence: "Used", reason: "Close" });
  }
  // The rest: questions and a prerequisite.
  const rest = total - share * 9;
  // The discussion commands need whole Runs and Documents; the reading only reads these rows.
  const raw = new pg.Client({ connectionString: url, options: `-c search_path=${schema}` });
  await raw.connect();
  await raw.query("SET session_replication_role = replica");
  const ask = async (taskId: string, answered: boolean) => {
    const discussionId = randomUUID(), questionId = randomUUID();
    // The Task's own body Document: the 今天 page's reading joins it for the title.
    const documentId = (await raw.query("SELECT content_document_id FROM task_revision WHERE project_id=$1 AND task_id=$2 ORDER BY version DESC LIMIT 1", [projectId, taskId])).rows[0].content_document_id as string;
    await raw.query(`INSERT INTO discussion(project_id,discussion_id,version,kind,status,document_id,prepared_document_revision_id,current_document_revision_id,
        question,options,authorization_boundary,target_session_label,actor_id,created_at,updated_at,task_id,task_revision_id,
        collaboration_run_id,collaboration_session_id,collaboration_issuer_actor_id,collaboration_recipient_actor_id)
      VALUES($1,$2,1,'task_collaboration','prepared',$3,$4,$4,'q','[]','b','s','worker',now(),now(),$5,$6,$7,$8,'worker',$9)`,
      [projectId, discussionId, documentId, randomUUID(), taskId, (await current(taskId)).currentRevisionId, randomUUID(), sessionId, person.actorId]);
    const event = (eventId: string, version: number, actor: string, payload: object) => raw.query(`INSERT INTO discussion_event(project_id,discussion_id,event_id,version,kind,document_id,actor_id,created_at,collaboration_payload)
      VALUES($1,$2,$3,$4,'message',$5,$6,now(),$7::jsonb)`, [projectId, discussionId, eventId, version, documentId, actor, JSON.stringify(payload)]);
    await event(questionId, 1, "worker", { kind: "question", recipientActorId: person.actorId });
    if (answered) await event(randomUUID(), 2, person.actorId, { kind: "answer", recipientActorId: "worker", replyToEventId: questionId });
  };
  for (let i = 0; i < rest; i++) {
    const kind = i % 5;
    if (kind === 0) {
      const taskId = await create("decision", "waiting_you", "waiting_other");
      // The command needs a registered decider; the reading only reads this row.
      await pool.query(`INSERT INTO decision_request(project_id,request_id,requested_by,requested_from,task_id,subject,question,options,state,version,created_at,updated_at,recipient_subjects,requester_subject,session_id)
        VALUES($1,$2,'worker',$3,$4,'选一个','选哪个？','[]','open',1,now(),now(),ARRAY[$3],'worker',$5)`, [projectId, randomUUID(), person.actorId, taskId, sessionId]);
    } else if (kind === 1) {
      const prerequisite = [...expected].find(([, value]) => value.kind === "not_started")![0];
      const taskId = await create("blocked", "waiting_other", "waiting_other");
      await new PgLeaderWorkWriter(pool).setTaskDependencies(lead, projectId, { operationId: randomUUID(), projectId, taskId,
        expectedTaskVersion: 1, expectedDependencyVersion: 0, dependsOnTaskIds: [prerequisite], reason: "Needs it" });
    } else if (kind === 2) {
      await ask(await create("question", "waiting_you", "waiting_other"), false);
    } else if (kind === 3) {
      await ask(await create("answered", "not_started", "not_started"), true);
    } else {
      const taskId = await create("failed_run", "doing", "doing");
      // A failed Run holds its Session for recovery, so each gets its own.
      await run(taskId, "failed", await session(randomUUID()));
    }
  }
  await raw.end();
  // Handovers are recorded in batches.
  for (let after: string | null = null; ;) {
    const batch: { next: string | null; failed: unknown[] } = await workflow.recordHandovers(projectId, after);
    assert.deepEqual(batch.failed, []);
    if (!(after = batch.next)) break;
  }
  for (const [taskId, deliveryId] of used) await use(taskId, deliveryId);
  assert.equal((await uow.read(projectId, reader => reader.listTaskStageFacts!())).length, total);
});

after(async () => {
  await app.close();
  await pool.end();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
});

async function read(as: "person" | "lead"): Promise<GoalMap> {
  const response = await app.inject({ method: "GET", url: `/api/projects/${projectId}/goal-map?timeZone=Asia/Shanghai`, headers: { authorization: `Bearer ${as}` } });
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as GoalMap;
}
async function list(): Promise<LeaderWorkTask[]> {
  const found: LeaderWorkTask[] = [];
  for (let cursor: string | undefined; ;) {
    const page = await readLeaderWorkTasks(pool, projectId, { includeClosed: true, limit: 100, cursor });
    found.push(...page.items);
    if (!page.nextCursor) return found;
    cursor = page.nextCursor;
  }
}

/** The places the task list's phase allows. */
const allowed: Record<LeaderWorkTask["phase"], TaskPlace[]> = {
  cancelled: ["cancelled"], closed: ["used", "handed_over"], awaiting_live_use: ["handed_over"], rework: ["rework", "doing"],
  awaiting_acceptance: ["waiting_you", "waiting_other"], awaiting_close: ["waiting_you", "waiting_other", "used"],
  blocked: ["waiting_you", "waiting_other"], unknown: ["waiting_you", "waiting_other"],
  awaiting_release: ["waiting_you", "waiting_other", "used"], awaiting_prerequisite: ["waiting_you", "waiting_other", "used"],
  running: ["doing", "waiting_you", "waiting_other"], awaiting_delivery: ["doing", "waiting_you", "waiting_other"],
  ready: ["doing", "not_started", "waiting_you", "waiting_other"], awaiting_assignment: ["doing", "not_started", "waiting_you", "waiting_other"],
  unassigned: ["doing", "not_started", "waiting_you", "waiting_other"],
};

test("every Task is in one place, the one it was built for, and the task list's phase agrees", async () => {
  const [mine, theirs, listed] = [await read("person"), await read("lead"), await list()];
  assert.equal(mine.tasks.length, total);
  assert.equal(new Set(mine.tasks.map(task => task.id)).size, total);
  assert.equal(mine.truncated, false);
  const phases = new Map(listed.map(task => [task.taskId, task]));
  assert.equal(phases.size, total);
  const counts = new Map<TaskPlace, number>();
  for (const task of mine.tasks) {
    const want = expected.get(task.id)!, other = theirs.tasks.find(item => item.id === task.id)!, listedTask = phases.get(task.id)!;
    assert.equal(task.place, want.person, `${want.kind} for the person (${listedTask.phase})`);
    assert.equal(other.place, want.lead, `${want.kind} for the lead (${listedTask.phase})`);
    assert.ok(allowed[listedTask.phase].includes(task.place), `${want.kind}: phase ${listedTask.phase} but place ${task.place}`);
    assert.equal(task.again, want.kind === "failed_run" ? "broke" : want.kind === "doing" ? "nobody" : undefined, want.kind);
    assert.equal(listedTask.sentBack, want.kind === "rework", want.kind);
    assert.equal(task.stageId, listedTask.stage?.stageId ?? null);
    assert.equal(task.goalId, listedTask.goal?.goalId ?? null);
    // Two identities read the same data: only whom it is for differs.
    const { place: a, forYou: b, forYouTo: _mine, ...same } = task, { place: c, forYou: d, forYouTo: _theirs, ...alsoSame } = other;
    assert.deepEqual(same, alsoSame, want.kind);
    assert.ok(b === false || a === "waiting_you" || a === "handed_over");
    counts.set(a, (counts.get(a) ?? 0) + 1);
  }
  assert.equal([...counts.values()].reduce((sum, n) => sum + n, 0), total);
  for (const place of ["waiting_you", "waiting_other", "rework", "doing", "not_started", "handed_over", "used", "cancelled"] as const)
    assert.ok((counts.get(place) ?? 0) >= Math.floor(total / 12), `${place}: ${counts.get(place) ?? 0}`);
});

test("who is waited for, since when, and the stages of each goal", async () => {
  const map = await read("person");
  const of = (kind: string) => map.tasks.filter(task => expected.get(task.id)!.kind === kind);
  assert.equal(of("accept_lead")[0]!.waitingOn, "lead");
  assert.equal(of("handed")[0]!.waitingOn, "person");
  assert.equal(of("handed")[0]!.closed, false);
  assert.ok(of("handed")[0]!.useDueAt);
  assert.equal(of("handed")[0]!.forYou, false, "not due yet");
  assert.deepEqual([of("accept_person")[0]!.forYouTo, of("accept_lead")[0]!.forYouTo, of("handed")[0]!.forYouTo], ["accept", null, null]);
  assert.equal(of("closed")[0]!.closed, true);
  assert.equal(of("closed")[0]!.waitingOn, null);
  assert.equal(of("closed")[0]!.useDueAt, null);
  assert.equal(of("blocked")[0]!.waitingTaskId, [...expected].find(([, value]) => value.kind === "not_started")![0]);
  assert.match(of("blocked")[0]!.waitingOn!, /^not_started /);
  assert.equal(of("doing")[0]!.sessionId, sessionId);
  assert.deepEqual([of("doing")[0]!.working, of("doing")[0]!.workSessionId, of("not_started")[0]!.workSessionId], [false, sessionId, null]);
  assert.equal(of("cancelled")[0]!.since, null);
  // The list's timeline cannot say since when a dependency holds a Task; the reading says nothing then, not a guess.
  for (const task of map.tasks.filter(item => item.place !== "cancelled")) assert.equal(task.since === null, expected.get(task.id)!.kind === "blocked",
    `${expected.get(task.id)!.kind}: since ${task.since}`);

  assert.equal(map.goals.length, 3);
  assert.deepEqual(map.goals.map(goal => goal.measure), [null, null, null]);
  assert.equal(map.stages.length, 24);
  assert.equal(map.stages.filter(stage => stage.current).length, 3);
  assert.ok(map.stages.filter(stage => stage.current).every(stage => stage.name === "站 0" && stage.status === "overdue_awaiting_review"));
  assert.equal(map.timeZone, "Asia/Shanghai");
  assert.match(map.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(map.stages.filter(stage => stage.status === "overdue_awaiting_review").every(stage => stage.reviewForYou));
});

test("what each Task waits for comes with it, in the same reading", async () => {
  const map = await read("person");
  for (const task of map.tasks) assert.equal(task.dependsOn!.length, expected.get(task.id)!.kind === "blocked" ? 1 : 0, expected.get(task.id)!.kind);
  const waitedFor = map.tasks.find(task => task.dependsOn!.length)!.dependsOn![0]!;
  assert.equal(expected.get(waitedFor)!.kind, "not_started");
});

test("one reading: how long it takes and how many statements it sends", async () => {
  const sent: string[] = [];
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    await read("person");
    times.push(performance.now() - started);
  }
  pool.on("acquire", client => {
    const query = client.query.bind(client);
    if (!Reflect.has(client, "counted")) Object.assign(client, { counted: true, query: (...args: unknown[]) => { sent.push(String(args[0]).slice(0, 40)); return (query as (...a: unknown[]) => unknown)(...args); } });
  });
  await read("person");
  const statements = sent.length;
  times.sort((a, b) => a - b);
  const lists: number[] = [];
  for (let i = 0; i < 9; i++) { const started = performance.now(); await list(); lists.push(performance.now() - started); }
  console.log(`task list, ${total} Tasks: median ${lists.sort((a, b) => a - b)[4]!.toFixed(0)} ms (${lists[0]!.toFixed(0)}–${lists[8]!.toFixed(0)})`);
  const shape = (await pool.query(`SELECT (SELECT count(*) FROM delivery)::int AS deliveries,(SELECT count(*) FROM consumer_observation)::int AS observations,
    (SELECT count(*) FROM task_session_assignment_revision)::int AS assignment_revisions,(SELECT count(*) FROM runtime_run)::int AS runs,
    (SELECT count(*) FROM leader_work_change)::int AS changes`)).rows[0];
  console.log(`goal map data: ${JSON.stringify(shape)}`);
  // A reading that asked once per Task would send hundreds.
  assert.ok(statements < 40, `${statements} statements`);
  console.log(`goal map, ${total} Tasks: median ${times[2]!.toFixed(0)} ms (${times[0]!.toFixed(0)}–${times[4]!.toFixed(0)}), ${statements} statements`);
});

test("an unmarked precondition keeps a delivery out of 等你 until it is marked", async () => {
  const held = [] as Array<{ taskId: string; deliveryId: string }>;
  // One a person accepts and one an agent does: only the first gives the list a reading of its own.
  for (const extra of [{ consumer: person.actorId, acceptanceTarget: "human", acceptancePurpose: "acceptance" }, { consumer: lead.actorId }]) {
    const taskId = await create("held", "waiting_other", "waiting_other", { ...extra, acceptancePrecondition: "release",
      // A `used` Task may not wait for a release before it is accepted.
      completionBoundary: "delivered" });
    held.push({ taskId, deliveryId: await deliver(taskId) });
  }
  const seen = async (as: "person" | "lead") => { const map = await read(as); return held.map(({ taskId }) => map.tasks.find(task => task.id === taskId)!); };
  for (const as of ["person", "lead"] as const)
    for (const task of await seen(as)) assert.deepEqual([task.place, task.forYou, task.waitingOn], ["waiting_other", false, "开发"], as);
  await sameAsTheOtherLists();

  for (const { taskId, deliveryId } of held) await apply({ type: "task.acceptancePrecondition.mark", taskId, deliveryId,
    evidence: "Released", satisfiedAt: new Date().toISOString() });
  assert.deepEqual((await seen("person")).map(task => task.place), ["waiting_you", "waiting_other"]);
  assert.deepEqual((await seen("lead")).map(task => task.place), ["waiting_other", "waiting_you"]);
  await sameAsTheOtherLists();
});

test("Tasks written before the rule that nobody could sign for wait for their owner, and the task list says what to copy", async () => {
  // This service is not told who is a person, so it registers them as the old ones were.
  const old = [] as string[];
  for (const extra of [{ consumer: person.actorId }, { consumer: person.actorId, acceptanceTarget: "human" }]) {
    old.push(await create("unsignable", "waiting_other", "waiting_other", extra));
    await deliver(old.at(-1)!);
  }
  const reader = createLeaderWorkIndexReader(pool, personsOf);
  for (const taskId of old) {
    for (const as of ["person", "lead"] as const) {
      const seen = (await read(as)).tasks.find(task => task.id === taskId)!;
      assert.deepEqual([seen.place, seen.forYou, seen.forYouTo, seen.waitingOn], ["waiting_other", false, null, "开发"], as);
    }
    const listed = await reader.task(lead, projectId, taskId) as LeaderWorkTask;
    assert.match(listed.nextAction, /task\.reopen[\s\S]*"acceptanceTarget": "human",\n"acceptancePurpose": "acceptance"/);
    assert.deepEqual([listed.responsible.kind, listed.responsible.id], ["role", roleId]);
  }
  // Where the identity file does not hold the person (a Hub account), they are known for one as they read it themselves, by nobody else.
  const elsewhere = createLeaderWorkIndexReader(pool, async () => () => false), kind = async (principal: Principal) => (await elsewhere.task(principal, projectId, old[0]!) as LeaderWorkTask).responsible.kind;
  assert.deepEqual([await kind(person), await kind(lead)], ["role", "consumer"]);
  await sameAsTheOtherLists();
  // Following it to the letter puts the Task back in front of the person, once it is delivered again.
  for (const taskId of old) {
    await apply({ type: "task.reopen", taskId, expectedVersion: await version(taskId), reason: "Mend who accepts" });
    const { task } = await workflow.getTask(lead, projectId, taskId);
    await apply({ type: "task.update", taskId, expectedVersion: task.version, title: task.title, content: "做一件事。", acceptanceItems: items, notPass: "打不开",
      owner: roleId, reason: "Mend who accepts", acceptanceTarget: "human", acceptancePurpose: "acceptance" });
    await deliver(taskId);
    const seen = (await read("person")).tasks.find(item => item.id === taskId)!;
    assert.deepEqual([seen.place, seen.forYouTo], ["waiting_you", "accept"]);
  }
  await sameAsTheOtherLists();
});

/**
 * The server's two other lists of what waits for a reader: the decisions the 今天 page reads, and `work acceptance mine`
 * (only what is ready). The goal map's `waiting_you` is the same Tasks, except those a `rework` place comes before.
 */
async function sameAsTheOtherLists() {
  const relay = new AcceptanceRelayService({ pool, workflow } as never);
  for (const [as, principal] of [["person", person], ["lead", lead]] as const) {
    const map = await read(as), rework = new Set(map.tasks.filter(task => task.place === "rework").map(task => task.id));
    const decisions = await readDecisionsForMe(pool, projectId, principal, true);
    const acceptance = await relay.mineDirect(principal, projectId);
    assert.equal(acceptance.complete, true);
    const elsewhere = new Set([
      ...decisions.items.flatMap(item => "taskId" in item && item.taskId ? [item.taskId] : []),
      ...(acceptance.items as Array<{ taskId: string; readiness: string }>).filter(item => item.readiness === "ready").map(item => item.taskId),
    ].filter(id => !rework.has(id)));
    assert.deepEqual(map.tasks.filter(task => task.place === "waiting_you").map(task => task.id).sort(), [...elsewhere].sort(), as);
  }
}

test("whether anybody is at work on a Task, whose work it was, and who looked at its delivery last", async () => {
  const one = async (taskId: string) => { const { place, working, sessionId: now, workSessionId: of, checkedBy } = (await read("person")).tasks.find(task => task.id === taskId)!; return { place, working, now, of, checkedBy: checkedBy?.id ?? null }; };
  const at = await session(randomUUID()), taskId = await create("working", "doing", "doing", { completionBoundary: "delivered" });
  assert.deepEqual(await one(taskId), { place: "not_started", working: false, now: null, of: null, checkedBy: null });
  await apply({ type: "task.assignment.set", taskId, expectedTaskVersion: 1, target: { kind: "owned", sessionId: at }, recipientActorId: worker.actorId, expectedVersion: 0, reason: "Assign" });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  const nobody = { place: "doing", working: false, now: at, of: at, checkedBy: null };
  assert.deepEqual(await one(taskId), nobody, "given, and not taken");

  // A Turn about it, of the Session it is given to; of another Session, or about something else, it is not work on this Task.
  const about = async (on: string, id: string | null) => { const messageId = randomUUID(), revision = id && (await current(id)).currentRevisionId;
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,context_task_id,context_task_revision_id,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'lead','做这件',$5,$6,'processing',1,now(),now())`, [projectId, messageId, randomUUID(), on, id, revision]);
    await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,read_only_policy_fingerprint,version,started_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'worker','running',$6,1,now(),now())`, [projectId, randomUUID(), messageId, on, randomUUID(), hash("policy")]);
    const to = (state: string) => pool.query("UPDATE session_message_processing SET state=$3,version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2", [projectId, messageId, state]);
    return { unheard: () => to("unknown"), over: async () => { await to("completed");
      await pool.query("UPDATE session_message SET state='replied',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2", [projectId, messageId]); } }; };
  const elsewhere = await about(await session(randomUUID()), taskId); assert.deepEqual(await one(taskId), nobody); await elsewhere.over();
  const other = await about(at, null); assert.deepEqual(await one(taskId), nobody); await other.over();
  const turn = await about(at, taskId); assert.deepEqual(await one(taskId), { ...nobody, working: true });
  await turn.unheard(); assert.equal((await one(taskId)).working, true, "it may still be going"); await turn.over();
  assert.deepEqual(await one(taskId), nobody);

  // An own Session has it: the service says so on the Task, as it now reads.
  const task = await current(taskId), says = (words: string, expectedVersion: number, reason: string = ownSessionNoted) => apply({ type: "task.attention.followUp.set", taskId, expectedTaskVersion: task.version, expectedTaskRevisionId: task.currentRevisionId,
    expectedVersion, waitingOn: { kind: "session", id: null }, decision: "waiting", actionTaken: words, evidenceRef: null, nextCheckAt: new Date(Date.now() + 864e5).toISOString(), releaseHandoff: null, reason });
  await says(ownSessionIsDoingIt, 0); await apply({ type: "task.assignment.release", taskId, expectedVersion: 1, reason: "Hand back" });
  assert.deepEqual(await one(taskId), { ...nobody, working: true, now: null, of: null }, "given back: not theirs any more");
  // It is for the lead then, since it was written; the list has the same.
  const left = async () => { const { again, since } = (await read("person")).tasks.find(task => task.id === taskId)!, had = (await list()).find(item => item.taskId === taskId)!.ownSessionLeft; assert.equal(had ? had.why : "nobody", again); if (had) assert.equal(had.at, since); return again; };
  await says(ownSessionIsStuck, 1); assert.deepEqual([await left(), (await one(taskId)).working], ["stuck", false]);
  await says("等那个会话回话再派", 2, "Say"); assert.equal((await one(taskId)).working, false); assert.equal(await left(), "nobody", "words of the lead's own");
  await says(ownSessionIsDoingIt, 3); assert.equal((await one(taskId)).working, true);
  await says(ownSessionWasMerged, 4, "Say"); assert.equal(await left(), "nobody", "the same words, and not the service's");
  // Merged is a fact: written once by the service, here by an earlier one that called the lead by another name, it stays so and so does since when, whatever is written afterwards.
  await says("PR 已经合了，任务还没交付好，等组长收。", 5); assert.deepEqual(await one(taskId), { ...nobody, now: null, of: null }, "merged, and nobody hands it in"); assert.equal(await left(), "merged");
  const next = async () => (await list()).find(item => item.taskId === taskId)!, first = (await next()).ownSessionLeft; assert.match((await next()).nextAction, /PR 已经合了，任务还没交付好，等统筹收$/);
  for (const [n, words] of ["我来收", ownSessionWasMerged, ownSessionIsDoingIt].entries()) {
    await says(words, 6 + n, n ? ownSessionNoted : "Say"); assert.deepEqual([await left(), (await one(taskId)).working, (await next()).ownSessionLeft], ["merged", false, first], words);
    assert.match((await next()).nextAction, n ? /等统筹收$/ : /等统筹收；跟进里写的：我来收$/, words);
  }
  // Given to somebody since, it is theirs, taken yet or not; given back, it is the lead's again, since then.
  await apply({ type: "task.assignment.set", taskId, expectedTaskVersion: await version(taskId), target: { kind: "owned", sessionId: at }, recipientActorId: worker.actorId, expectedVersion: 2, reason: "Assign" });
  const theirs = async (phase: string) => { const { phase: is, nextAction, ownSessionLeft } = await next(); assert.deepEqual([is, ownSessionLeft], [phase, null]); assert.doesNotMatch(nextAction, /等统筹收/); assert.equal((await read("person")).tasks.find(task => task.id === taskId)!.again, undefined); };
  await theirs("awaiting_assignment");
  await apply({ type: "task.assignment.acknowledge", taskId, expectedVersion: 3, expectedTaskVersion: await version(taskId), evidence: "Read it" }, worker); await theirs("ready");
  await apply({ type: "task.assignment.release", taskId, expectedVersion: 4, reason: "Hand back" }); assert.equal(await left(), "merged"); assert.ok((await next()).ownSessionLeft!.at! > first!.at!);

  // Run and handed in by another than the one who gave it back, looked at, closed: it is the other's, and that and who looked last both stay.
  const deliveryId = await deliver(taskId); await observe(taskId, deliveryId, checker, "used");
  assert.deepEqual([(await one(taskId)).working, (await one(taskId)).checkedBy, (await next()).ownSessionLeft], [false, checker.actorId, null]);
  await apply({ type: "task.close", taskId, deliveryId, expectedVersion: await version(taskId), acceptanceResult: "met", acceptanceEvidence: "Used", reason: "Close" });
  assert.deepEqual(await one(taskId), { place: "handed_over", working: false, now: null, of: sessionId, checkedBy: checker.actorId });
  assert.deepEqual((await read("person")).tasks.find(item => item.id === taskId)!.checkedBy!.name, null, "nobody gave them a name");
});

test("stopped, however it was given out; and sent back, whatever was written of it since", async () => {
  const one = async (taskId: string) => { const { place, again, working } = (await read("person")).tasks.find(task => task.id === taskId)!; return [place, again, working]; };
  const phaseOf = async (taskId: string) => (await list()).find(task => task.taskId === taskId)!.phase;
  const give = async (taskId: string, had = 0) => apply({ type: "task.assignment.set", taskId, expectedTaskVersion: await version(taskId), target: { kind: "owned", sessionId }, recipientActorId: worker.actorId, expectedVersion: had, reason: "Assign" });
  const take = async (taskId: string, had = 1) => apply({ type: "task.assignment.acknowledge", taskId, expectedVersion: had, expectedTaskVersion: await version(taskId), evidence: "Read it" }, worker);
  const start = async (taskId: string) => apply({ type: "task.start", taskId, expectedVersion: await version(taskId), reason: "Start" });
  const stopped = async (taskId: string) => { const runId = randomUUID();
    await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: await version(taskId), input: "Do it." });
    await apply({ type: "runtime.run.stop", runId, expectedVersion: 1, reason: "Not now" }); };

  // Taken before the Run began, which wrote the Task anew: the service has it as to be given out anew, and nobody took it back.
  const taken = await create("stopped", "doing", "doing"); await start(taken); await give(taken); await take(taken); await stopped(taken);
  assert.deepEqual([await phaseOf(taken), ...await one(taken)], ["unassigned", "doing", "broke", false]);
  // Not taken: the assignment goes with the Run to the new revision.
  const asked = await create("stopped", "doing", "doing"); await start(asked); await give(asked); await stopped(asked);
  assert.deepEqual([await phaseOf(asked), ...await one(asked)], ["awaiting_assignment", "doing", "broke", false]);
  // Taken once more since: nobody is at it all the same.
  await take(asked, 2);
  assert.deepEqual([await phaseOf(asked), ...await one(asked)], ["ready", "doing", "broke", false]);
  await apply({ type: "task.assignment.release", taskId: asked, expectedVersion: 3, reason: "Hand back" });
  assert.deepEqual([await phaseOf(asked), ...await one(asked)], ["ready", "doing", "nobody", false], "taken back: to be given to somebody");
  // Given to another since: it was not theirs that was stopped.
  const other = await create("stopped", "doing", "doing"); await start(other); await give(other); await stopped(other);
  await apply({ type: "task.assignment.release", taskId: other, expectedVersion: 2, reason: "Hand back" });
  await apply({ type: "task.assignment.set", taskId: other, expectedTaskVersion: await version(other), target: { kind: "owned", sessionId: await session(randomUUID()) }, recipientActorId: worker.actorId, expectedVersion: 3, reason: "Assign" });
  assert.deepEqual([await phaseOf(other), ...await one(other)], ["awaiting_assignment", "doing", undefined, false]);

  // Sent back; then only its title is written anew, then it is given out again and stopped.
  const back = await create("back", "rework", "rework"); await observe(back, await deliver(back), checker, "failed");
  assert.deepEqual(await one(back), ["rework", undefined, false]);
  const { task } = await workflow.getTask(lead, projectId, back);
  await apply({ type: "task.update", taskId: back, expectedVersion: task.version, title: `${task.title} 改名`, content: "做一件事。", acceptanceItems: items, notPass: "打不开", owner: roleId, reason: "Title" });
  assert.notEqual(await phaseOf(back), "rework");
  assert.deepEqual(await one(back), ["rework", undefined, false], "reworded");
  await redo(back); await start(back); await give(back); await stopped(back);
  assert.deepEqual([await phaseOf(back), ...await one(back)], ["awaiting_assignment", "rework", undefined, false], "given out again, and stopped");

  // Who is to accept it said no; that somebody else found it good settles nothing, not after it was given out again either.
  const said = await create("back", "rework", "rework"), first = await deliver(said); await observe(said, first, checker, "failed");
  // Only who is to accept it may say so now; of Tasks from before that there are such.
  await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
    VALUES($1,$2,$3,$4,'somebody-else','agent','used','checked','used','somebody-else',now())`, [projectId, randomUUID(), said, first]);
  assert.deepEqual([(await list()).find(item => item.taskId === said)!.sentBack, ...await one(said)], [true, "rework", undefined, false]);
  await redo(said); await run(said, "failed", await session(randomUUID()));
  assert.deepEqual([(await list()).find(item => item.taskId === said)!.sentBack, ...await one(said)], [true, "rework", undefined, false]);
  await sameAsTheOtherLists();
});

test("past the limit the reading says it is not all of them", async () => {
  const cut = await readGoalMap(pool, projectId, person, "UTC", 10);
  assert.equal(cut.tasks.length, 10);
  assert.equal(cut.truncated, true);
});

test("without a time zone in the request the day is the project's own; one in the request still counts; with neither it is UTC", async t => {
  const goal = Fastify(); goal.decorateRequest("principal", null); goal.addHook("onRequest", async request => { request.principal = person; });
  let own: string | null = "Pacific/Kiritimati"; registerGoalMapRoutes(goal, workflow, pool, undefined, async id => id === projectId ? own : null); t.after(() => goal.close());
  const map = async (query = "") => { const reply = await goal.inject({ url: `/api/projects/${projectId}/goal-map${query}` }); assert.equal(reply.statusCode, 200, reply.body); const { asOf, today, timeZone } = reply.json() as GoalMap; assert.equal(today, dayIn(asOf, timeZone)); return timeZone; };
  assert.deepEqual([await map(), await map("?timeZone=Asia/Shanghai")], ["Pacific/Kiritimati", "Asia/Shanghai"]);
  own = null; assert.equal(await map(), "UTC");
});

test("no sign-in, another project and a bad query are refused", async () => {
  assert.equal((await app.inject({ method: "GET", url: `/api/projects/${projectId}/goal-map` })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: `/api/projects/${projectId}/goal-map`, headers: { authorization: "Bearer outsider" } })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: `/api/projects/${projectId}/goal-map?timeZone=Nowhere`, headers: { authorization: "Bearer person" } })).statusCode, 400);
});
