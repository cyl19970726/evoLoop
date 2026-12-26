// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { RoleProposal } from "@evoloop/contracts/roles";
import { taskTimingScopeId } from "@evoloop/contracts/task-timing";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { PgSchedulingStore, ScheduleStoreConflict } from "../src/scheduling.ts";
import { PgTaskTimingStore, TaskTimingTickPartialError } from "../src/task-timing.ts";
import { standingRevisionSql } from "../src/roles.ts";
import { standingOf } from "@evoloop/core/roles";
import { currentConnectorBusinessActor } from "../../../apps/coordinator/src/message-connectors/business-actor.ts";
import { boundReadySession, roleActorCheck, roleMayRun } from "../../../apps/coordinator/src/resident-queue/role-actor.ts";
import { dispatchDueDailyTasks } from "../../../apps/coordinator/src/scheduling/daily-tasks.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("role.revise tests require a dedicated evoloop test database");
const schema = `el_role_revise_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const now = "2026-11-10T00:00:00.000Z";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const workflow = new WorkflowService({ uow, clock: { now: () => now }, ids: { next: randomUUID }, hasher: { hash: sha }, taskTimingAuthority: async () => true });
const projectId = randomUUID();
const writer = { actorId: "writer", projectIds: [projectId], permissions: ["task", "document", "session"] as ("task" | "document" | "session" | "management")[] };
const manager = { actorId: "manager", projectIds: [projectId], permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[] };
const reviewer = { actorId: "reviewer", projectIds: [projectId], permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };

async function task(title: string, owner: string, state = "todo"): Promise<string> {
  const taskId = randomUUID(), revisionId = randomUUID(), documentId = randomUUID(), contentId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,kind,status) VALUES($1,$2,$3,1,$4,'task','draft')`, [projectId, documentId, title, contentId]);
    await client.query(`INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,reason,media_type,original_name,assets_manifest)
      VALUES($1,$2,$3,$4,'markdown',$5,'seed',$6,'test','text/markdown','task.md','[]'::jsonb)`, [projectId, documentId, contentId, title, sha(title), now]);
    await client.query(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,content_document_id,content_revision_id) VALUES($1,$2,1,$3,$4,'accept',$5,$6,$7,$8)`,
      [projectId, taskId, revisionId, title, owner, state, documentId, contentId]);
    await client.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,content_document_id,content_revision_id,actor_id,reason,created_at)
      VALUES($1,$2,$3,1,$4,'accept',$5,$6,$7,$8,'seed','test',$9)`, [projectId, taskId, revisionId, title, owner, state, documentId, contentId, now]);
    await client.query("COMMIT");
    return taskId;
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
const proposal = (firstTaskId: string, over: Partial<RoleProposal> = {}): RoleProposal => ({
  title: "Release stewardship", goal: "Own release health", independentResponsibility: "Judge readiness", ownerScope: "this project releases",
  inputs: ["release plan"], writableAssets: ["release notes"], deliverables: ["release decision"], triggers: ["candidate release"], workflow: "Inspect, test and review", handoffBoundary: "hand off to product",
  evidence: [{ kind: "rework", observation: "repeated failures", sourceRef: "task:f", observedAtUtc: now }, { kind: "effect", observation: "blocked users", sourceRef: "review:c", observedAtUtc: now },
    { kind: "cost", observation: "six hours", sourceRef: "run:c", observedAtUtc: now }],
  alternatives: (["method", "knowledge", "another-instance", "temporary-assignment"] as const).map(kind => ({ kind, assessment: `${kind} does not own it`, estimatedCost: "high" })),
  firstTaskId, baseline: "three failures", expectedEffect: "fewer failures", costLimit: "two hours", trialDays: 14, reviewAtUtc: "2026-11-17T00:00:00.000Z", exitCriteria: "retire if no improvement", ...over });
const rows = <T>(sql: string, params: unknown[]) => pool.query(sql, params).then(result => result.rows as T[]);

before(async () => {
  await migrate(url!, schema);
  await uow.transaction(projectId, async tx => { await tx.insertProject({ id: projectId, title: "Role revise", createdAt: now }); });
});
after(async () => {
  await pool.end(); const client = new pg.Client({ connectionString: url! }); await client.connect();
  try { await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await client.end(); }
});

test("role.revise appends a candidate revision to a trial Role, keeps history and decisions, and role.decide accepts it", async () => {
  const first = await task("first trial task", "manager"), second = await task("second trial task", "manager");
  const roleId = randomUUID();
  const proposed = await workflow.execute(manager, { type: "role.propose", projectId, operationId: randomUUID(), roleId, proposal: proposal(first) });
  assert.equal(proposed.status, "applied");
  const accepted = await workflow.execute(reviewer, { type: "role.decide", projectId, operationId: randomUUID(), roleId, expectedVersion: 1, decision: "accept-trial", reason: "reviewed" });
  assert.equal(accepted.status, "applied");
  // A Task owned by the Role and the Role's decision exist before the revision.
  const owned = await task("owned by the role", roleId);
  const [decisionBefore] = await rows<{ decision_id: string; revision_id: string }>(`SELECT decision_id,revision_id FROM role_decision WHERE project_id=$1 AND role_id=$2`, [projectId, roleId]);
  const revisionsBefore = await uow.read(projectId, r => r.listRevisions(roleId));
  assert.deepEqual(revisionsBefore.map(item => [item.version, item.state]), [[1, "candidate"], [2, "trial"]]);

  const revised = proposal(second, { title: "Release stewardship v2", goal: "Own release and rollback health", reviewAtUtc: "2026-11-20T00:00:00.000Z" });
  const operationId = randomUUID();
  const command = { type: "role.revise" as const, projectId, operationId, roleId, expectedVersion: 2, proposal: revised, reason: "tighten scope" };
  await assert.rejects(() => workflow.execute(writer, command), (error: unknown) => /management/i.test((error as Error).message), "task/document/session writes alone cannot revise a Role");
  const result = await workflow.execute(reviewer, command);
  assert.equal(result.status, "applied", JSON.stringify(result));
  assert.deepEqual([result.status === "applied" && result.entityId, result.status === "applied" && result.version], [roleId, 3]);
  const role = await uow.read(projectId, r => r.getRole(roleId));
  assert.deepEqual([role?.id, role?.version, role?.state, role?.proposal.title, role?.reviewAtUtc], [roleId, 3, "candidate", "Release stewardship v2", "2026-11-20T00:00:00.000Z"]);
  assert.equal(role?.currentRevisionId, result.status === "applied" ? result.revisionId : "", "readback returns the new revision");
  assert.equal((await rows(`SELECT 1 FROM role_definition WHERE project_id=$1 AND role_id=$2`, [projectId, roleId])).length, 1, "no new Role row");
  const history = await uow.read(projectId, r => r.listRevisions(roleId));
  assert.deepEqual(history.map(item => [item.version, item.state]), [[1, "candidate"], [2, "trial"], [3, "candidate"]]);
  assert.deepEqual(history.slice(0, 2).map(item => item.proposal), revisionsBefore.map(item => item.proposal), "earlier revisions are unchanged");
  assert.equal(history[2]!.reason, "tighten scope");
  assert.equal(history[2]!.actorId, "reviewer");
  const [decisionAfter] = await rows<{ decision_id: string; revision_id: string }>(`SELECT decision_id,revision_id FROM role_decision WHERE project_id=$1 AND role_id=$2`, [projectId, roleId]);
  assert.deepEqual(decisionAfter, decisionBefore, "the earlier decision stays on its revision");
  const [taskRow] = await rows<{ owner: string; version: number }>(`SELECT owner,version FROM task WHERE project_id=$1 AND task_id=$2`, [projectId, owned]);
  assert.deepEqual([taskRow!.owner, taskRow!.version], [roleId, 1], "Task owner and revision are not touched");

  // Replaying the same operation with the same body returns the first result and writes nothing; another body is refused.
  const replay = await workflow.execute(reviewer, command);
  assert.deepEqual(replay, result);
  assert.equal((await uow.read(projectId, r => r.listRevisions(roleId))).length, 3);
  await assert.rejects(() => workflow.execute(reviewer, { ...command, proposal: { ...revised, title: "Another title" } }), (error: unknown) => (error as { code?: string }).code === "OPERATION_REUSED");
  assert.equal((await uow.read(projectId, r => r.listRevisions(roleId))).length, 3);

  // A stale version is refused and journaled with the current version; nothing is appended.
  const stale = await workflow.execute(reviewer, { ...command, operationId: randomUUID(), expectedVersion: 2 });
  assert.deepEqual([stale.status, stale.status === "rejected" && stale.code, stale.status === "rejected" && stale.currentVersion], ["rejected", "VERSION_CONFLICT", 3]);
  assert.equal((await uow.read(projectId, r => r.listRevisions(roleId))).length, 3);

  // The revision is a candidate: role.decide accepts it like any proposal, and the new trial starts then.
  const decided = await workflow.execute(reviewer, { type: "role.decide", projectId, operationId: randomUUID(), roleId, expectedVersion: 3, decision: "accept-trial", reason: "reviewed the revision" });
  assert.equal(decided.status, "applied", JSON.stringify(decided));
  const trial = await uow.read(projectId, r => r.getRole(roleId));
  assert.deepEqual([trial?.version, trial?.state, trial?.proposal.title, trial?.trialStartedAtUtc], [4, "trial", "Release stewardship v2", now]);
  const decisions = await rows<{ revision_id: string }>(`SELECT revision_id FROM role_decision WHERE project_id=$1 AND role_id=$2 ORDER BY created_at_utc`, [projectId, roleId]);
  assert.equal(decisions.length, 2);
  assert.notEqual(decisions[0]!.revision_id, decisions[1]!.revision_id);
});

test("role.revise refuses a closed Role and invalid first Task or review date; role.propose still creates a new Role", async () => {
  const open = await task("open first task", "manager"), done = await task("cancelled task", "manager", "cancelled");
  const roleId = randomUUID();
  await workflow.execute(manager, { type: "role.propose", projectId, operationId: randomUUID(), roleId, proposal: proposal(open) });
  const revise = (over: Record<string, unknown>) => workflow.execute(reviewer, { type: "role.revise", projectId, operationId: randomUUID(), roleId, expectedVersion: 1, proposal: proposal(open), ...over } as Parameters<typeof workflow.execute>[1]);
  const code = (result: Awaited<ReturnType<typeof revise>>) => result.status === "rejected" ? result.code : result.status;
  assert.equal(code(await revise({ proposal: proposal(done) })), "INVALID_FIRST_TASK");
  assert.equal(code(await revise({ proposal: proposal(randomUUID()) })), "INVALID_FIRST_TASK");
  assert.equal(code(await revise({ proposal: proposal(open, { reviewAtUtc: "2026-11-09T00:00:00.000Z" }) })), "INVALID_TRIAL");
  assert.equal(code(await revise({ proposal: proposal(open, { reviewAtUtc: "2027-02-01T00:00:00.000Z" }) })), "INVALID_TRIAL");
  assert.equal(code(await revise({ roleId: randomUUID() })), "NOT_FOUND");
  assert.equal((await uow.read(projectId, r => r.listRevisions(roleId))).length, 1, "refused revisions append nothing");
  // Rejected Roles are closed.
  await workflow.execute(reviewer, { type: "role.decide", projectId, operationId: randomUUID(), roleId, expectedVersion: 1, decision: "reject", reason: "no" });
  assert.equal(code(await revise({ expectedVersion: 2 })), "INVALID_STATE");
  // A new Role is still created by role.propose: version 1, candidate, its own row.
  const another = randomUUID();
  const created = await workflow.execute(manager, { type: "role.propose", projectId, operationId: randomUUID(), roleId: another, proposal: proposal(open, { title: "Another role" }) });
  assert.equal(created.status, "applied");
  const role = await uow.read(projectId, r => r.getRole(another));
  assert.deepEqual([role?.version, role?.state, role?.proposal.title], [1, "candidate", "Another role"]);
});

test("while a revision is pending, the Role is given Tasks, its Schedule and its daily Task make one when due, and who is named for it acts for it; one never accepted, or on its way out, has none of it", async () => {
  const actsFor = roleActorCheck({ role: (project, read) => uow.read(project, read), projectWriter: async () => true,
    configuration: async () => ({ enabled: true, roleActors: [...named].map(roleId => ({ projectId, actorId: "worker", roleId })) }) });
  const named = new Set<string>(), daily = new Map<string, string>();
  const store = new PgSchedulingStore(pool), first = await task("first task of those given work", "manager");
  const run = async (roleId: string, command: Record<string, unknown>) => {
    const result = await workflow.execute(reviewer, { projectId, operationId: randomUUID(), roleId, ...command } as Parameters<typeof workflow.execute>[1]);
    assert.equal(result.status, "applied", JSON.stringify(result));
  };
  /** A Task of its own that is copied every day, set while it stands. */
  const everyDay = async (roleId: string) => {
    const taskId = randomUUID();
    const result = await workflow.execute(reviewer, { type: "task.create", projectId, operationId: randomUUID(), taskId, title: "Daily work", content: "# Daily work", acceptance: "done", owner: roleId, documentIds: [],
      timing: { executeAtUtc: "2026-11-11T00:00:00.000Z", timezone: "UTC", repeat: "daily" } });
    assert.equal(result.status, "applied", JSON.stringify(result));
    daily.set(roleId, taskId);
  };
  let day = 11;
  /** What becomes of a Task written for it, of a Schedule of its own that is due, of the next day of its daily Task, and of who is named for it. */
  const given = async (roleId: string) => {
    named.add(roleId);
    const made = await workflow.execute(reviewer, { type: "task.create", projectId, operationId: randomUUID(), taskId: randomUUID(), title: "New work", content: "# New work", acceptance: "done", owner: roleId, documentIds: [] });
    const scheduleId = randomUUID(), revisionId = randomUUID(), planned = "2026-11-09T23:00:00.000Z", before = "2026-11-09T22:00:00.000Z";
    const definition: Parameters<typeof store.create>[0] = { projectId, id: scheduleId, version: 1, currentRevisionId: revisionId, state: "active", watermarkUtc: before,
      revision: { projectId, scheduleId, id: revisionId, version: 1, timezone: "UTC", rule: { kind: "once", atUtc: planned }, misfire: { kind: "latest" }, overlap: "skip",
        template: { title: "Due work", content: "# Due work", acceptance: "done", owner: roleId }, authorization: { scopeId: "scope:release", roleId, authorizedBy: "manager", expiresAtUtc: null },
        actorId: "manager", reason: "test", createdAtUtc: before } };
    await store.create(definition);
    const due = await store.materialize(definition, planned, now, "created", "tick").then(value => value.state, (error: unknown) => { if (error instanceof ScheduleStoreConflict) return error.message; throw error; });
    const [tasks] = await rows<{ n: number }>("SELECT count(*)::int AS n FROM schedule_occurrence o JOIN task t ON t.project_id=o.project_id AND t.task_id=o.task_id WHERE o.project_id=$1 AND o.schedule_id=$2 AND t.owner=$3", [projectId, scheduleId, roleId]);
    const copies = !daily.has(roleId) ? 0 : (await new PgTaskTimingStore(pool).tick(projectId, `2026-11-${String(++day).padStart(2, "0")}T00:00:00.000Z`, "reviewer", roleId, taskTimingScopeId(daily.get(roleId)!))
      .catch((error: unknown) => { if (error instanceof TaskTimingTickPartialError) return error.completed; throw error; })).filter(item => item.created).length;
    return [made.status === "rejected" ? made.code : made.status, due, tasks!.n, copies, await actsFor(projectId, "worker", roleId)];
  };
  const yes = ["applied", "created", 1, 1, true], no = ["TASK_OWNER_ROLE_REQUIRED", "scheduled Task owner Role must be active or trial", 0, 0, false];
  const propose = (roleId: string) => run(roleId, { type: "role.propose", proposal: proposal(first) });
  const decide = (roleId: string, expectedVersion: number, decision: string) => run(roleId, { type: "role.decide", expectedVersion, decision, reason: "decided" });

  const known = randomUUID();
  await propose(known); assert.deepEqual(await given(known), no, "nobody has accepted it yet");
  await decide(known, 1, "accept-trial"); await everyDay(known); assert.deepEqual(await given(known), yes);
  await run(known, { type: "role.revise", expectedVersion: 2, proposal: proposal(first, { title: "Wider scope" }), reason: "try a wider scope" });
  assert.deepEqual(await given(known), yes, "a revision waits to be accepted");
  await decide(known, 3, "defer"); assert.deepEqual(await given(known), yes, "the revision was put off");

  const never = randomUUID();
  await propose(never); await decide(never, 1, "defer"); assert.deepEqual(await given(never), no, "put off, and nothing accepted before it");
  await decide(never, 2, "reject"); assert.deepEqual(await given(never), no);

  const leaving = randomUUID();
  await propose(leaving); await decide(leaving, 1, "accept-trial"); await everyDay(leaving);
  await run(leaving, { type: "role.review", expectedVersion: 2, decision: "retire", effectEvidence: "none", effectEvidenceRefs: ["task:trial"], costEvidence: "two days", costEvidenceRefs: ["run:cost"], baselineComparison: "no better", reason: "not needed" });
  assert.deepEqual(await given(leaving), no, "on its way out");
  const cancelled = await workflow.execute(reviewer, { type: "task.cancel", projectId, operationId: randomUUID(), taskId: daily.get(leaving)!, expectedVersion: 1, reason: "the Role is leaving" });
  assert.equal(cancelled.status, "applied", JSON.stringify(cancelled));
  await run(leaving, { type: "role.retire", expectedVersion: 3, reason: "closed", knowledgeDisposition: "kept", runtimeDisposition: "none was opened" });
  assert.deepEqual(await given(leaving), no);
});

/** The daily copies of a series that are still open: the day, whether a Session has it in its queue, and whether it still waits to be put into one. */
const openCopies = (rootTaskId: string) => rows<{ day: string; queued: boolean; waits: boolean }>(`SELECT to_char(b.planned_at_utc AT TIME ZONE 'UTC','DD') AS day,
    EXISTS (SELECT 1 FROM session_line_entry e WHERE e.project_id=b.project_id AND e.task_id=b.task_id AND e.state='queued') AS queued,
    EXISTS (SELECT 1 FROM task_timing_dispatch d WHERE d.project_id=b.project_id AND d.task_id=b.task_id) AS waits
  FROM task_timing b JOIN task_timing_series s USING (project_id,series_id) JOIN task t USING (project_id,task_id)
  WHERE b.project_id=$1 AND s.root_task_id=$2 AND b.task_id<>s.root_task_id AND t.state='todo' ORDER BY b.planned_at_utc`, [projectId, rootTaskId]).then(list => list.map(item => [item.day, item.queued, item.waits]));

test("while a revision of its Role is pending, today's daily copy still goes into the Session's queue and the one nobody started is closed, by the text accepted last; the database and the service say the same of every state", async () => {
  const first = await task("first task of a daily Role", "manager"), roleId = randomUUID(), taskId = randomUUID(), sessionId = randomUUID(), store = new PgTaskTimingStore(pool);
  let at = now;
  const daily = new WorkflowService({ uow, clock: { now: () => at }, ids: { next: randomUUID }, hasher: { hash: sha }, taskTimingAuthority: async () => true });
  const run = async (command: Record<string, unknown>) => {
    const result = await workflow.execute(reviewer, { projectId, operationId: randomUUID(), ...command } as Parameters<typeof workflow.execute>[1]);
    assert.equal(result.status, "applied", JSON.stringify(result));
  };
  const decide = (expectedVersion: number, decision: string) => run({ type: "role.decide", roleId, expectedVersion, decision, reason: "decided" });
  const review = (expectedVersion: number, decision: string) => run({ type: "role.review", roleId, expectedVersion, decision, effectEvidence: "seen", effectEvidenceRefs: ["task:trial"], costEvidence: "one day", costEvidenceRefs: ["run:cost"], baselineComparison: "compared", reason: "reviewed" });
  /** The title the Role stands by, said by both. */
  const stands = async () => {
    const [bySql] = await rows<{ state: string; title: string }>(`SELECT standing.state,standing.proposal->>'title' AS title FROM role_definition role ${standingRevisionSql("role", "standing")} WHERE role.project_id=$1 AND role.role_id=$2`, [projectId, roleId]);
    const byService = await uow.read(projectId, async r => standingOf(await r.getRole(roleId), r));
    assert.deepEqual(bySql ?? null, byService && { state: byService.state, title: byService.proposal.title });
    return bySql?.title ?? null;
  };
  const make = (day: string) => { at = `2026-11-${day}T00:00:00.000Z`; return store.tick(projectId, at, "reviewer", roleId, taskTimingScopeId(taskId)); };
  const send = async () => { await dispatchDueDailyTasks(store, daily, projectId, reviewer, roleId, taskTimingScopeId(taskId), at); return openCopies(taskId); };
  await run({ type: "role.propose", roleId, proposal: proposal(first, { title: "Accepted" }) });
  assert.equal(await stands(), null, "nobody has accepted it yet");
  await decide(1, "accept-trial"); await review(2, "activate");
  await run({ type: "task.create", taskId, title: "Daily work", content: "# Daily work", acceptance: "done", owner: roleId, documentIds: [], timing: { executeAtUtc: "2026-11-11T00:00:00.000Z", timezone: "UTC", repeat: "daily" } });
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/work','project','danger-full-access','never','ready',1,$4,$5,$6,'seat',now(),now())`, [projectId, sessionId, roleId, `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
  await make("11"); await send(); await make("12");
  assert.deepEqual([await stands(), await send()], ["Accepted", [["12", true, false]]]);
  // Proposed to become a Lead, whose daily copies nobody puts into a queue: not before it is accepted. The older copy goes though it is in the queue.
  await run({ type: "role.revise", roleId, expectedVersion: 3, proposal: proposal(first, { title: "Proposed", templateKey: "lead", roleClass: "system" }), reason: "make it the Lead" });
  await make("13"); assert.deepEqual([await stands(), await send()], ["Accepted", [["13", true, false]]], "a revision waits to be accepted");
  await decide(4, "defer"); await make("14"); assert.deepEqual([await stands(), await send()], ["Accepted", [["14", true, false]]], "the revision was put off");
  await decide(5, "reject"); await make("15"); assert.deepEqual([await stands(), await send()], ["Accepted", [["15", true, false]]], "and turned down");
  await make("16"); await review(6, "retire");
  assert.deepEqual([await stands(), await send()], [null, [["15", true, false], ["16", false, true]]], "on its way out: nothing is sent, nothing is closed");
});

test("the daily copies of a Lead wait for the one before them, also while a revision that makes it no Lead is pending, and on its way out", async () => {
  const first = await task("first task of a Lead", "manager"), roleId = randomUUID(), taskId = randomUUID(), store = new PgTaskTimingStore(pool);
  const run = async (command: Record<string, unknown>) => {
    const result = await workflow.execute(reviewer, { projectId, operationId: randomUUID(), roleId, ...command } as Parameters<typeof workflow.execute>[1]);
    assert.equal(result.status, "applied", JSON.stringify(result));
  };
  const make = (day: string) => store.tick(projectId, `2026-11-${day}T00:00:00.000Z`, "reviewer", roleId, taskTimingScopeId(taskId));
  /** Whether the newest copy waits for the one before it, and the copies that are open. */
  const seen = async () => {
    const [newest] = await rows<{ task_id: string }>("SELECT b.task_id FROM task_timing b JOIN task_timing_series s USING (project_id,series_id) WHERE b.project_id=$1 AND s.root_task_id=$2 ORDER BY b.planned_at_utc DESC LIMIT 1", [projectId, taskId]);
    const timing = await uow.read(projectId, r => r.taskTiming!.get(newest!.task_id));
    return [timing?.waitForPreviousClosure, timing?.waitingReason, await openCopies(taskId)];
  };
  const waits = "上一份任务尚未结束";
  await run({ type: "role.propose", proposal: proposal(first, { title: "Lead", templateKey: "lead", roleClass: "system" }) });
  await run({ type: "role.decide", expectedVersion: 1, decision: "accept-trial", reason: "decided" });
  const created = await workflow.execute(reviewer, { type: "task.create", projectId, operationId: randomUUID(), taskId, title: "Lead routine", content: "# Lead routine", acceptance: "done", owner: roleId, documentIds: [], timing: { executeAtUtc: "2026-11-11T00:00:00.000Z", timezone: "UTC", repeat: "daily" } } as Parameters<typeof workflow.execute>[1]);
  assert.equal(created.status, "applied", JSON.stringify(created));
  await make("11"); await make("12");
  assert.deepEqual(await seen(), [true, waits, [["12", false, false]]]);
  await run({ type: "role.revise", expectedVersion: 2, proposal: proposal(first, { title: "No Lead" }), reason: "make it a business Role" });
  await make("13"); await dispatchDueDailyTasks(store, workflow, projectId, reviewer, roleId, taskTimingScopeId(taskId), "2026-11-13T00:00:00.000Z");
  assert.deepEqual(await seen(), [true, waits, [["12", false, false], ["13", false, false]]], "a revision waits to be accepted: nothing is sent, nothing is closed");
  await run({ type: "role.decide", expectedVersion: 3, decision: "reject", reason: "it stays the Lead" });
  await run({ type: "role.review", expectedVersion: 4, decision: "retire", effectEvidence: "none", effectEvidenceRefs: ["task:trial"], costEvidence: "two days", costEvidenceRefs: ["run:cost"], baselineComparison: "no better", reason: "not needed" });
  assert.deepEqual(await seen(), [true, waits, [["12", false, false], ["13", false, false]]], "on its way out");
});

test("the Sessions of a Role go on claiming, answering and running while a revision of it is pending; not of one never accepted or on its way out", async () => {
  const first = await task("first task of those who work", "manager"), known = randomUUID(), never = randomUUID(), sessions = new Map<string, string>();
  const run = async (command: Record<string, unknown>) => {
    const result = await workflow.execute(reviewer, { projectId, operationId: randomUUID(), ...command } as Parameters<typeof workflow.execute>[1]);
    assert.equal(result.status, "applied", JSON.stringify(result));
  };
  const decide = (roleId: string, expectedVersion: number, decision: string) => run({ type: "role.decide", roleId, expectedVersion, decision, reason: "decided" });
  for (const roleId of [known, never]) {
    await run({ type: "role.propose", roleId, proposal: proposal(first) });
    const sessionId = randomUUID(); sessions.set(roleId, sessionId);
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/work','project','danger-full-access','never','ready',1,$4,$5,$6,'seat',now(),now())`, [projectId, sessionId, roleId, `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
    await pool.query(`INSERT INTO role_session_binding(project_id,binding_id,role_id,session_id,role_revision_id,actor_id,note,created_at_utc)
      SELECT project_id,$3,role_id,$4,current_revision_id,'manager','test',now() FROM role_definition WHERE project_id=$1 AND role_id=$2`, [projectId, roleId, randomUUID(), sessionId]);
  }
  /** From the queue, for the outside connector, and with the browser. */
  const works = async (roleId: string) => {
    const sessionId = sessions.get(roleId)!;
    return [await boundReadySession(pool, projectId, roleId, sessionId), await currentConnectorBusinessActor({ projectId, id: sessionId, roleId, actorId: "seat" } as never, "worker",
      { residentQueue: { enabled: true, roleActors: [{ projectId, roleId, actorId: "worker" }] } } as never, pool, async () => true), await roleMayRun(pool, projectId, roleId)];
  };
  const yes = [true, true, true], no = [false, false, false];
  assert.deepEqual(await works(known), no, "nobody has accepted it yet");
  await decide(known, 1, "accept-trial"); assert.deepEqual(await works(known), yes);
  await run({ type: "role.revise", roleId: known, expectedVersion: 2, proposal: proposal(first, { title: "Wider scope" }), reason: "try a wider scope" });
  assert.deepEqual(await works(known), yes, "a revision waits to be accepted");
  await decide(known, 3, "defer"); assert.deepEqual(await works(known), yes, "the revision was put off");
  await decide(known, 4, "reject"); assert.deepEqual(await works(known), yes, "and turned down");
  assert.equal(await boundReadySession(pool, projectId, known, sessions.get(never)!), false, "a Session of another Role");
  const ready = (state: string) => pool.query("UPDATE runtime_session SET state=$3,version=version+1 WHERE project_id=$1 AND session_id=$2", [projectId, sessions.get(known), state]);
  await ready("unknown"); assert.equal(await boundReadySession(pool, projectId, known, sessions.get(known)!), false, "a Session that is not ready");
  await ready("ready");
  await run({ type: "role.review", roleId: known, expectedVersion: 5, decision: "retire", effectEvidence: "none", effectEvidenceRefs: ["task:trial"], costEvidence: "two days", costEvidenceRefs: ["run:cost"], baselineComparison: "no better", reason: "not needed" });
  assert.deepEqual(await works(known), no, "on its way out");
  await decide(never, 1, "defer"); assert.deepEqual(await works(never), no, "put off, and nothing accepted before it");
  await decide(never, 2, "reject"); assert.deepEqual(await works(never), no);
  assert.equal(await roleMayRun(pool, projectId, "a-role-kept-elsewhere"), true, "a Role that is not registered here is not judged");
});

test("rejecting a revision of an accepted Role returns it to its last accepted text; deferring keeps the revision pending", async () => {
  const first = await task("first accepted task", "manager"), second = await task("second revision task", "manager");
  const roleId = randomUUID();
  const run = (command: Record<string, unknown>) => workflow.execute(reviewer, { projectId, operationId: randomUUID(), roleId, ...command } as Parameters<typeof workflow.execute>[1]);
  await workflow.execute(manager, { type: "role.propose", projectId, operationId: randomUUID(), roleId, proposal: proposal(first) });
  assert.equal((await run({ type: "role.decide", expectedVersion: 1, decision: "accept-trial", reason: "reviewed" })).status, "applied");
  const accepted = await uow.read(projectId, r => r.getRole(roleId));
  assert.equal((await run({ type: "role.revise", expectedVersion: 2, proposal: proposal(second, { title: "Rejected wording", reviewAtUtc: "2026-11-20T00:00:00.000Z" }), reason: "try a wider scope" })).status, "applied");
  // Deferring keeps the revision pending: the Role is not live again until the revision is decided.
  assert.equal((await run({ type: "role.decide", expectedVersion: 3, decision: "defer", reason: "not this week" })).status, "applied");
  assert.deepEqual(await uow.read(projectId, r => r.getRole(roleId)).then(role => [role?.state, role?.proposal.title]), ["deferred", "Rejected wording"]);

  const rejected = await run({ type: "role.decide", expectedVersion: 4, decision: "reject", reason: "keep the accepted scope" });
  assert.equal(rejected.status, "applied", JSON.stringify(rejected));
  const role = await uow.read(projectId, r => r.getRole(roleId));
  assert.deepEqual([role?.version, role?.state, role?.proposal, role?.reviewAtUtc, role?.trialStartedAtUtc],
    [5, "trial", accepted?.proposal, accepted?.reviewAtUtc, accepted?.trialStartedAtUtc], "the Role is live again on the accepted text");
  const history = await uow.read(projectId, r => r.listRevisions(roleId));
  assert.deepEqual(history.map(item => [item.version, item.state]), [[1, "candidate"], [2, "trial"], [3, "candidate"], [4, "deferred"], [5, "trial"]]);
  assert.equal(history[4]!.reason, "keep the accepted scope");
  const decisions = await rows<{ decision: string; revision_id: string }>(`SELECT decision,revision_id FROM role_decision WHERE project_id=$1 AND role_id=$2 ORDER BY created_at_utc,decision`, [projectId, roleId]);
  assert.deepEqual(decisions.map(item => item.decision).sort(), ["accept-trial", "defer", "reject"]);
  assert.equal(decisions.find(item => item.decision === "reject")!.revision_id, history[4]!.id, "the reject decision is recorded on the restored revision");
  // The Role can be revised again; a first proposal that was rejected stays closed (previous test).
  assert.equal((await run({ type: "role.revise", expectedVersion: 5, proposal: proposal(second, { title: "Second try" }), reason: "narrower" })).status, "applied");
});

test("a Role with more than 1000 revisions can still be rejected back to its accepted text and revised again", async () => {
  const first = await task("long history task", "manager");
  const roleId = randomUUID();
  const run = (command: Record<string, unknown>) => workflow.execute(reviewer, { projectId, operationId: randomUUID(), roleId, ...command } as Parameters<typeof workflow.execute>[1]);
  await workflow.execute(manager, { type: "role.propose", projectId, operationId: randomUUID(), roleId, proposal: proposal(first) });
  assert.equal((await run({ type: "role.decide", expectedVersion: 1, decision: "accept-trial", reason: "reviewed" })).status, "applied");
  const accepted = (await uow.read(projectId, r => r.getRole(roleId)))!;
  // 1000 more pending revisions on top of the accepted one, written as role.revise writes them.
  await uow.transaction(projectId, async tx => {
    let role = (await tx.getRole(roleId))!;
    for (let i = 0; i < 1000; i++) {
      const next = { ...role, version: role.version + 1, currentRevisionId: randomUUID(), state: "candidate" as const, proposal: proposal(first, { title: `Wording ${i}` }) };
      await tx.advanceRole(next, role.version, { projectId, roleId, id: next.currentRevisionId, version: next.version, state: "candidate", proposal: next.proposal,
        actorId: "manager", reason: `revision ${i}`, createdAtUtc: now, reviewAtUtc: next.reviewAtUtc, mergeTargetRoleId: null });
      role = next;
    }
  });
  await assert.rejects(() => uow.read(projectId, r => r.listRevisions(roleId)), /exceeds read limit/, "the history list keeps its read limit");
  const rejected = await run({ type: "role.decide", expectedVersion: 1002, decision: "reject", reason: "keep the accepted scope" });
  assert.equal(rejected.status, "applied", JSON.stringify(rejected));
  const role = await uow.read(projectId, r => r.getRole(roleId));
  assert.deepEqual([role?.version, role?.state, role?.proposal, role?.reviewAtUtc], [1003, "trial", accepted.proposal, accepted.reviewAtUtc],
    "the Role is live again on the accepted text however long its history is");
  assert.equal((await run({ type: "role.revise", expectedVersion: 1003, proposal: proposal(first, { title: "After the long history" }), reason: "again" })).status, "applied");
  assert.equal((await run({ type: "role.decide", expectedVersion: 1004, decision: "reject", reason: "still keep it" })).status, "applied");
  assert.deepEqual(await uow.read(projectId, r => r.getRole(roleId)).then(value => [value?.version, value?.state, value?.proposal.title]), [1005, "trial", accepted.proposal.title]);
});
