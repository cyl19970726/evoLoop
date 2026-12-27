// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgSchedulingStore } from "@evoloop/adapter-postgres/scheduling";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { SchedulingService } from "@evoloop/core/scheduling";
import type { Principal } from "@evoloop/contracts";
import { SchedulingPump } from "../../apps/coordinator/src/scheduling/pump.js";
import { ConfigurationRefused, ConfigurationSectionClosed } from "../../apps/coordinator/src/configuration-sections.js";
import { ScheduleDirectDispatcher } from "../../apps/coordinator/src/scheduling/direct-dispatch.js";
import { sessionDenial, type DirectAuthorizationConfig } from "../../apps/coordinator/src/scheduling/direct-authorization.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const database = process.env.TEST_DATABASE_URL;
if (!database || !/^\/evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(database).pathname)) throw new Error("A dedicated evoloop_*_test database is required");
const HOUR = 3_600_000;

/**
 * The real path end to end: schedules and Tasks through WorkflowService, the occurrence made by SchedulingService and PgSchedulingStore (the Task, its
 * dispatch intent and the missing triage notice in one transaction), the coordinator's own ScheduleDirectDispatcher appending to a real Session line,
 * and the records and Leader notices the database makes. Only the clock is ours.
 */
async function rig(t: import("node:test").TestContext) {
  const schema = `direct_dispatch_${randomUUID().replaceAll("-", "")}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); const admin = new pg.Client({ connectionString: database }); await admin.connect(); try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } });
  const projectId = randomUUID();
  const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const writer: Principal = { actorId: "writer", projectIds: [projectId], permissions: ["task", "document", "session"] };
  const reader: Principal = { actorId: "reader", projectIds: [projectId], permissions: [] };
  const noRead: Principal = { actorId: "no-read", projectIds: [randomUUID()], permissions: ["task", "document", "session"] };
  const sessionActor: Principal = { actorId: "session-actor", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const targetOwner: Principal = { actorId: "target-owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const businessActors = new Map<string, string>();
  const deps = { uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
    sessionLineBusinessActor: async (_projectId: string, sessionId: string) => businessActors.get(sessionId) ?? null };
  const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
  const applied = async (who: Principal, command: Record<string, unknown>) => { const r = await workflow.execute(who, { ...command, projectId, operationId: randomUUID() } as never); assert.equal(r.status, "applied", JSON.stringify(r)); return r; };
  const refused = async (who: Principal, command: Record<string, unknown>) => workflow.execute(who, { ...command, projectId, operationId: randomUUID() } as never)
    .then(r => ({ code: (r as { code?: string }).code ?? r.status }), (error: { code?: string; message: string }) => ({ code: error.code ?? error.message }));
  await applied(lead, { type: "project.create", title: "Direct dispatch" });
  const role = fixtureRoleId("scheduled-role"); await seedFixtureRole(pool, projectId, role);
  const session = async (cwd = "/tmp/direct", who: Principal = sessionActor, businessActor = who.actorId, ofRole = role) => {
    const sessionId = randomUUID();
    await applied(who, { type: "runtime.session.reserve", sessionId, roleId: ofRole, cwd, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
    await runtime.beginSessionCreate(projectId, sessionId);
    const saved = (await deps.uow.read(projectId, r => r.getRuntimeSession(sessionId)))!;
    await runtime.bindSession(projectId, sessionId, { owner: "evoloop-codex-app-server", projectId, sessionId, roleId: ofRole, cwd, authorizationScope: "project",
      nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`, resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox,
        approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
    businessActors.set(sessionId, businessActor);
    return sessionId;
  };
  const store = new PgSchedulingStore(pool);
  /** The private configuration as the dispatcher sees it, changeable between triggers: which Sessions' runtime grants exist. */
  const config = { enabled: true, granted: new Set<string>(), reads: 0, allGranted: true, recipientDenied: new Map<string, string>(), errors: [] as string[], closed: null as Error | null,
    /** Who these Sessions are cannot be read now. */ unread: new Map<string, Error>() };
  const dispatcher = new ScheduleDirectDispatcher({ pool, workflow: { execute: async (who, command) => { if (config.closed) throw config.closed; return await workflow.execute(who, command as never) as never; } }, newId: randomUUID,
    sessionDenial: sessionDenial(pool, async (): Promise<DirectAuthorizationConfig> => { config.reads++; return { runtime: { enabled: config.enabled },
      hasRuntimeGrant: scope => config.allGranted || config.granted.has(scope.cwd), allowedRuntimeCwd: async () => true }; }),
    recipientDenial: async (_project, sessionId) => config.recipientDenied.get(sessionId) ?? null,
    sessionLineBusinessActor: async (_project, sessionId) => { const wrong = config.unread.get(sessionId); if (wrong) throw wrong; return businessActors.get(sessionId) ?? null; },
    onError: error => config.errors.push(error.message) });
  // Pinned to 03:00 UTC of YESTERDAY, not to the moment the test runs: the daily budget counts calendar days, so a base near midnight UTC makes T0 + a few hours fall on the next day
  // (seen at 22:24 UTC); and a base at 03:00 of today is still in the future before 03:00 (the schedule refuses a watermark ahead of now, seen at 01:5x UTC).
  const T0 = new Date().setUTCHours(3, 0, 0, 0) - 24 * 3600_000;
  let scheduleSeq = 0;
  /** An hourly schedule (skip while the previous occurrence is open) whose first trigger is one hour after T0. */
  const makeSchedule = async (overrides: Record<string, unknown> = {}) => {
    const scheduleId = randomUUID(); scheduleSeq++;
    await applied(lead, { type: "schedule.create", scheduleId, revisionId: randomUUID(), timezone: "UTC", rule: { kind: "interval", anchorUtc: new Date(T0).toISOString(), everyMinutes: 60 },
      misfire: { kind: "latest" }, overlap: "skip", template: { title: `Scheduled ${scheduleSeq}`, content: "# Scheduled work", acceptance: "Done", owner: role },
      authorization: { scopeId: "scope", roleId: role, authorizedBy: lead.actorId, expiresAtUtc: null }, watermarkUtc: new Date(T0).toISOString(), state: "active",
      reason: "direct dispatch test", ...overrides });
    return scheduleId;
  };
  const fire = async (hoursAfter: number) => new SchedulingService(store).tick(lead, projectId, new Date(T0 + hoursAfter * HOUR + 60_000).toISOString(), ["scope"]);
  const dispatchAt = async (hoursAfter: number) => dispatcher.process(projectId, lead, new Date(T0 + hoursAfter * HOUR + 120_000).toISOString());
  const setList = async (sessions: string[], ofRole = role) => {
    const current = await pool.query("SELECT version FROM direct_dispatch_list WHERE project_id=$1 AND role_id=$2", [projectId, ofRole]);
    return applied(lead, { type: "schedule.directList.set", roleId: ofRole, expectedVersion: current.rows[0]?.version ?? 0, sessionIds: sessions, reason: "direct list" });
  };
  const setPolicy = async (scheduleId: string, fields: Record<string, unknown> = {}) => {
    const current = await pool.query("SELECT version FROM schedule_dispatch_policy WHERE project_id=$1 AND schedule_id=$2", [projectId, scheduleId]);
    return applied(lead, { type: "schedule.dispatch.set", scheduleId, expectedVersion: current.rows[0]?.version ?? 0, mode: "direct", state: "active", reason: "approve direct dispatch", ...fields });
  };
  const taskOfOccurrence = async (scheduleId: string, n = 0) => String((await pool.query("SELECT task_id FROM schedule_occurrence WHERE project_id=$1 AND schedule_id=$2 AND task_id IS NOT NULL ORDER BY planned_at_utc OFFSET $3 LIMIT 1", [projectId, scheduleId, n])).rows[0]?.task_id);
  const notices = async (taskId: string) => (await pool.query("SELECT kind, level FROM leader_result_notice WHERE project_id=$1 AND task_id=$2 ORDER BY kind", [projectId, taskId])).rows as Array<{ kind: string; level: string }>;
  const logOf = async (scheduleId: string) => (await pool.query("SELECT state, reason, session_id FROM schedule_dispatch_log WHERE project_id=$1 AND schedule_id=$2 ORDER BY planned_at_utc", [projectId, scheduleId])).rows as Array<{ state: string; reason: string; session_id: string | null }>;
  const lineOf = async (sessionId: string) => (await pool.query("SELECT entry_id, task_id, state, source FROM session_line_entry WHERE project_id=$1 AND session_id=$2 ORDER BY position", [projectId, sessionId])).rows as Array<{ entry_id: string; task_id: string; state: string; source: string }>;
  const records = async (kind: string) => (await pool.query("SELECT task_id, source_ref FROM leader_event_record WHERE project_id=$1 AND kind=$2 ORDER BY occurred_at", [projectId, kind])).rows;
  const leaderTask = async (title: string) => { const taskId = randomUUID(); await applied(lead, { type: "task.create", taskId, title, content: `# ${title}`, acceptance: "ok", owner: role }); return taskId; };
  const appendLeader = async (sessionId: string, taskId: string) => applied(lead, { type: "line.append", sessionId, taskId, expectedTaskVersion: 1, source: "leader", reason: "arranged" });
  return { dispatcher, store, config, pool, projectId, lead, writer, reader, noRead, sessionActor, targetOwner, businessActors, workflow, role, session,
    makeSchedule, fire, dispatchAt, setList, setPolicy, taskOfOccurrence, notices, logOf, lineOf, records, leaderTask, appendLeader, applied, refused, T0 };
}

test("a direct list Session whose business identity is the controller is refused even when another identity created it", async t => {
  const r = await rig(t);
  const own = await r.session("/tmp/own-direct", r.targetOwner, r.lead.actorId);
  const creator = await r.pool.query("SELECT actor_id FROM runtime_session WHERE project_id=$1 AND session_id=$2", [r.projectId, own]);
  assert.equal(creator.rows[0].actor_id, r.targetOwner.actorId);
  await r.setList([own]);
  const scheduleId = await r.makeSchedule();
  await r.setPolicy(scheduleId);
  await r.fire(1);
  const taskId = await r.taskOfOccurrence(scheduleId);
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 0, fellBack: 1 });
  assert.deepEqual(await r.lineOf(own), []);
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.reason]), [["fell_back", "NOT_AVAILABLE:CONTROLLER_SESSION"]]);
  assert.deepEqual((await r.notices(taskId)).map(row => row.kind), ["direct_dispatch_blocked", "task_todo"]);
});

test("while a section of the configuration is wrong a scheduled Task waits for its Session, and does not go to the Leader", async t => {
  const r = await rig(t), session = await r.session();
  await r.setList([session]);
  const scheduleId = await r.makeSchedule();
  await r.setPolicy(scheduleId); await r.fire(1);
  const taskId = await r.taskOfOccurrence(scheduleId);
  for (const wrong of [new ConfigurationSectionClosed("leaderResultNotices"), new ConfigurationRefused(["leaderResultNotices"])]) {
    r.config.closed = wrong;
    assert.deepEqual(await r.dispatchAt(1), { dispatched: 0, fellBack: 0 }, wrong.name);
  }
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.reason]), [["pending", ""]]);
  assert.deepEqual([await r.notices(taskId), await r.lineOf(session)], [[], []]);
  assert.ok(r.config.errors.length === 2 && r.config.errors.every(line => /waits.*leaderResultNotices/.test(line)));
  r.config.closed = null;
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 1, fellBack: 0 });
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.session_id]), [["dispatched", session]]);
});

test("while it cannot be read who a Session is, its scheduled Task waits, and the rest of the round goes on: another Role's Task, the next authorization and the daily Tasks", async t => {
  const r = await rig(t), other = fixtureRoleId("other-role"); await seedFixtureRole(r.pool, r.projectId, other);
  const unread = await r.session(), free = await r.session("/tmp/other", undefined, undefined, other);
  await r.setList([unread]); await r.setList([free], other);
  let clock = r.T0, daily = 0;
  const pump = new SchedulingPump({ store: r.store, canWrite: () => true, enabled: () => true, now: () => new Date(clock).toISOString(),
    credentials: () => [{ token: "t".repeat(40), actorId: "lead", projectIds: [r.projectId], permissions: ["task", "document", "session", "management"], decisions: true }],
    grants: () => ["scope", "next"].map(scopeId => ({ projectId: r.projectId, actorId: "lead", scopeId, roleId: r.role })),
    taskTiming: { tick: async () => { daily++; return []; } } as never, directDispatch: r.dispatcher });
  const template = { title: "Of another Role", content: "# Work", acceptance: "Done", owner: other };
  // Due half an hour before the two others: it is looked at first.
  const waiting = await r.makeSchedule({ rule: { kind: "interval", anchorUtc: new Date(r.T0 - HOUR / 2).toISOString(), everyMinutes: 60 } });
  const beside = await r.makeSchedule({ template }), next = await r.makeSchedule({ template, authorization: { scopeId: "next", roleId: r.role, authorizedBy: r.lead.actorId, expiresAtUtc: null } });
  for (const schedule of [waiting, beside, next]) await r.setPolicy(schedule);
  const states = () => Promise.all([waiting, beside, next].map(async schedule => (await r.logOf(schedule)).map(row => row.state).join()));
  clock = r.T0 + HOUR + 60_000;
  r.config.unread.set(unread, new ConfigurationSectionClosed("residentQueue"));
  await pump.tickOnce();
  assert.deepEqual([await states(), daily], [["pending", "dispatched", "dispatched"], 2]);
  // Of a file that is refused whole nothing is known either.
  r.config.unread.set(unread, new ConfigurationRefused());
  await pump.tickOnce();
  assert.deepEqual([(await states())[0], await r.notices(await r.taskOfOccurrence(waiting))], ["pending", []]);
  // Twice a round: each authorization of the project looks at what waits.
  assert.ok(r.config.errors.length === 4 && r.config.errors.every(line => line.startsWith("Direct dispatch waits: Invalid integration configuration")), r.config.errors.join("\n"));
  // Any other error is not this: it is not hidden.
  r.config.unread.set(unread, new Error("the database is away"));
  await assert.rejects(pump.tickOnce(), /the database is away/);
  r.config.unread.clear();
  await pump.tickOnce();
  assert.deepEqual((await r.logOf(waiting)).map(row => [row.state, row.session_id]), [["dispatched", unread]]);
});

test("a controller-created Session with another business identity is not mistaken for the controller's own", async t => {
  const r = await rig(t);
  const development = await r.session("/tmp/controller-created-normal", r.lead, "codex-dev-agent");
  const creator = await r.pool.query("SELECT actor_id FROM runtime_session WHERE project_id=$1 AND session_id=$2", [r.projectId, development]);
  assert.equal(creator.rows[0].actor_id, r.lead.actorId);
  await r.setList([development]);
  const scheduleId = await r.makeSchedule();
  await r.setPolicy(scheduleId);
  await r.fire(1);
  const taskId = await r.taskOfOccurrence(scheduleId);
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 1, fellBack: 0 });
  assert.deepEqual((await r.lineOf(development)).map(row => [row.task_id, row.state, row.source]), [[taskId, "queued", "schedule"]]);
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.session_id]), [["dispatched", development]]);
});

test("a direct schedule's Task is made without a triage notice, then appended to the line of the first idle Session on the list; the Leader gets a record, not a notice", async t => {
  const r = await rig(t);
  const a = await r.session(), b = await r.session();
  await r.setList([a, b]);
  const scheduleId = await r.makeSchedule();
  await r.setPolicy(scheduleId);
  const made = await r.fire(1);
  assert.equal(made[0]?.state, "created");
  const taskId = await r.taskOfOccurrence(scheduleId);
  // The schedule's Task is recorded as "not part of any stage (schedule routine)", not refused and not left unassigned.
  assert.deepEqual((await r.pool.query("SELECT stage_id, no_stage_reason FROM task_stage WHERE task_id=$1", [taskId])).rows, [{ stage_id: null, no_stage_reason: "不属于阶段（日程例行）" }]);
  assert.deepEqual(await r.notices(taskId), [], "no triage notice for a Task that goes straight to a line");
  assert.deepEqual((await r.logOf(scheduleId)).map(row => row.state), ["pending"], "the intent was written with the Task: a restart before the append loses nothing");
  // Restart in between: a fresh dispatcher finishes what is pending.
  const result = await r.dispatchAt(1);
  assert.deepEqual(result, { dispatched: 1, fellBack: 0 });
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.session_id]), [["dispatched", a]], "idle Sessions tie on the line, so list order decides");
  assert.deepEqual((await r.lineOf(a)).map(row => [row.task_id, row.state, row.source]), [[taskId, "queued", "schedule"]]);
  assert.deepEqual(await r.lineOf(b), []);
  assert.deepEqual(await r.notices(taskId), [], "still no notice");
  assert.deepEqual((await r.records("direct_dispatched")).map(row => row.task_id), [taskId], "the Leader can see it in the records");
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 0, fellBack: 0 }, "nothing is dispatched twice");
});

test("project readers can read policy, direct list and a paged dispatch trail without management authority; the four observable outcomes correlate with occurrences", async t => {
  const r = await rig(t);
  const a = await r.session(), b = await r.session();
  await r.setList([a, b]);
  const scheduleId = await r.makeSchedule({ overlap: "queue" });
  await r.setPolicy(scheduleId, { waitLimitMinutes: 1 });

  // direct + dispatched
  await r.fire(1);
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 1, fellBack: 0 });
  await r.dispatchAt(1.1); // past the one-minute wait limit: the dispatched row now carries escalatedAt
  const directPolicy = await r.workflow.getScheduleDispatchPolicy(r.reader, r.projectId, scheduleId);
  assert.equal(directPolicy?.mode, "direct");
  assert.equal(directPolicy?.state, "active");
  assert.equal(directPolicy?.waitLimitMinutes, 1);
  assert.equal(directPolicy?.dailyRunBudget, null);
  assert.equal(directPolicy?.revertReason, null);
  assert.equal(directPolicy?.version, 1);
  assert.equal(directPolicy?.actorId, r.lead.actorId);
  assert.ok(directPolicy?.updatedAt);
  const directList = await r.workflow.getRoleDirectDispatchList(r.reader, r.projectId, r.role);
  assert.deepEqual(directList && { ...directList, updatedAt: undefined },
    { projectId: r.projectId, roleId: r.role, version: 1, sessionIds: [a, b], actorId: r.lead.actorId, reason: "direct list", updatedAt: undefined });
  assert.ok(directList?.updatedAt);

  const occurrences = await r.workflow.listScheduleOccurrences(r.reader, r.projectId, scheduleId);
  const beforeWithdraw = await r.workflow.listScheduleDispatches(r.reader, r.projectId, scheduleId);
  assert.equal(beforeWithdraw.items.length, 1);
  const first = beforeWithdraw.items[0]!;
  assert.equal(first.state, "dispatched");
  assert.equal(first.sessionId, a);
  assert.ok(first.taskId);
  assert.ok(first.entryId);
  assert.ok(first.decidedAt);
  assert.ok(first.dispatchedAt);
  assert.ok(first.escalatedAt);
  assert.equal(occurrences.find(item => item.plannedAtUtc === first.plannedAtUtc)?.taskId, first.taskId,
    "the dispatch row joins to the same occurrence by plannedAtUtc");

  // Withdrawn while queued in the Session's line, then handed to the Leader.
  const firstEntry = (await r.lineOf(a)).find(row => row.task_id === first.taskId)!;
  await r.applied(r.lead, { type: "schedule.directEntry.withdraw", entryId: firstEntry.entry_id, expectedVersion: 1, choice: "to_leader", reason: "Leader will arrange it" });
  const withdrawn = (await r.workflow.listScheduleDispatches(r.reader, r.projectId, scheduleId)).items[0]!;
  assert.deepEqual([withdrawn.state, withdrawn.reason], ["dispatched", "WITHDRAWN_TO_LEADER"]);
  // Close the handed-over Task so the next trigger can create another occurrence on this schedule.
  await r.applied(r.lead, { type: "task.cancel", taskId: first.taskId!, expectedVersion: 1, reason: "arranged by the Leader" });
  await r.fire(2);
  assert.deepEqual(await r.dispatchAt(2), { dispatched: 1, fellBack: 0 });
  const firstPage = await r.workflow.listScheduleDispatches(r.reader, r.projectId, scheduleId, 1);
  assert.equal(firstPage.items.length, 1);
  assert.ok(firstPage.nextCursor);
  assert.deepEqual([firstPage.items[0]!.state, firstPage.items[0]!.reason], ["dispatched", "WITHDRAWN_TO_LEADER"]);
  const secondPage = await r.workflow.listScheduleDispatches(r.reader, r.projectId, scheduleId, 1, firstPage.nextCursor!);
  assert.equal(secondPage.items.length, 1);
  assert.equal(secondPage.nextCursor, null);
  assert.ok(secondPage.items[0]!.plannedAtUtc > firstPage.items[0]!.plannedAtUtc);
  await assert.rejects(r.workflow.listScheduleDispatches(r.reader, r.projectId, scheduleId, 1, "not-a-cursor"),
    (error: { code?: string }) => error.code === "INVALID_CURSOR");

  // Template change returns the same schedule to the Leader with the reason visible.
  const current = (await r.pool.query("SELECT version FROM schedule_definition WHERE project_id=$1 AND schedule_id=$2", [r.projectId, scheduleId])).rows[0].version;
  await r.applied(r.lead, { type: "schedule.revise", scheduleId, revisionId: randomUUID(), expectedVersion: current, state: "active", timezone: "UTC",
    rule: { kind: "interval", anchorUtc: new Date(r.T0).toISOString(), everyMinutes: 60 }, misfire: { kind: "latest" }, overlap: "queue",
    template: { title: "Changed", content: "# Different", acceptance: "Done", owner: r.role },
    authorization: { scopeId: "scope", roleId: r.role, authorizedBy: "lead", expiresAtUtc: null }, reason: "edit template" });
  const changed = await r.workflow.getScheduleDispatchPolicy(r.reader, r.projectId, scheduleId);
  assert.deepEqual([changed?.mode, changed?.revertReason, changed?.version], ["leader", "TEMPLATE_CHANGED", 2]);

  // Revocation is visible on policy and on the next trigger's fallback record.
  const revokedSchedule = await r.makeSchedule({ overlap: "queue" });
  await r.setPolicy(revokedSchedule, { state: "revoked" });
  await r.fire(27);
  const revoked = await r.workflow.getScheduleDispatchPolicy(r.reader, r.projectId, revokedSchedule);
  assert.deepEqual([revoked?.mode, revoked?.state], ["direct", "revoked"]);
  const revokedLog = await r.workflow.listScheduleDispatches(r.reader, r.projectId, revokedSchedule);
  assert.deepEqual(revokedLog.items.map(item => [item.state, item.reason]), [["fell_back", "POLICY_REVOKED"]]);

  // A schedule without a policy is explicit null, not manufactured defaults.
  const unconfigured = await r.makeSchedule();
  assert.equal(await r.workflow.getScheduleDispatchPolicy(r.reader, r.projectId, unconfigured), null);

  // Project read is required for all three; review is not.
  for (const read of [
    () => r.workflow.getScheduleDispatchPolicy(r.noRead, r.projectId, scheduleId),
    () => r.workflow.listScheduleDispatches(r.noRead, r.projectId, scheduleId),
    () => r.workflow.getRoleDirectDispatchList(r.noRead, r.projectId, r.role),
  ]) await assert.rejects(read(), (error: { code?: string }) => error.code === "FORBIDDEN");

  // The same IDs under another project are absent rather than exposed.
  const otherProject = randomUUID();
  const otherLead: Principal = { actorId: "other-lead", projectIds: [otherProject], permissions: ["task", "document", "session", "management"], decisions: true };
  const otherReader: Principal = { actorId: "other-reader", projectIds: [otherProject], permissions: [] };
  const created = await r.workflow.execute(otherLead, { type: "project.create", projectId: otherProject, operationId: randomUUID(), title: "Other" });
  assert.equal(created.status, "applied");
  for (const read of [
    () => r.workflow.getScheduleDispatchPolicy(otherReader, otherProject, scheduleId),
    () => r.workflow.listScheduleDispatches(otherReader, otherProject, scheduleId),
    () => r.workflow.getRoleDirectDispatchList(otherReader, otherProject, r.role),
  ]) await assert.rejects(read(), (error: { code?: string }) => error.code === "NOT_FOUND");
});

test("busy Sessions: an idle one first, then the shortest line, then list order", async t => {
  const r = await rig(t);
  const a = await r.session(), b = await r.session(), c = await r.session();
  await r.setList([a, b, c]);
  await r.appendLeader(a, await r.leaderTask("A one")); await r.appendLeader(a, await r.leaderTask("A two"));
  await r.appendLeader(b, await r.leaderTask("B one"));
  const chosen: string[] = [];
  for (let i = 0; i < 3; i++) {
    const scheduleId = await r.makeSchedule();
    await r.setPolicy(scheduleId);
    await r.fire(1); await r.dispatchAt(1);
    chosen.push((await r.logOf(scheduleId))[0]!.session_id!);
  }
  // Lines start A:2, B:1, C:0. C is idle, so it goes there first although A and B are earlier on the list; then B and C are tied at 1 (B is earlier);
  // then C (1) is shorter than B (2); A (2) is never chosen over a shorter line.
  assert.deepEqual(chosen, [c, b, c]);
  assert.deepEqual([(await r.lineOf(a)).length, (await r.lineOf(b)).length, (await r.lineOf(c)).length], [2, 2, 2]);
});

test("taking a scheduled Task out of its line needs a choice: cancel it, or hand it to the Leader (and then it gets the triage it never had)", async t => {
  const r = await rig(t);
  const a = await r.session();
  await r.setList([a]);
  const scheduleId = await r.makeSchedule({ overlap: "queue" });
  await r.setPolicy(scheduleId);
  await r.fire(1); await r.dispatchAt(1);
  const first = await r.taskOfOccurrence(scheduleId, 0);
  const entry = (await r.lineOf(a))[0]!;
  assert.equal((await r.refused(r.lead, { type: "line.remove", entryId: entry.entry_id, expectedVersion: 1, reason: "no choice" })).code, "SCHEDULE_CHOICE_REQUIRED", "the plain removal refuses a scheduled entry");
  await r.applied(r.lead, { type: "schedule.directEntry.withdraw", entryId: entry.entry_id, expectedVersion: 1, choice: "to_leader", reason: "I will arrange it" });
  assert.deepEqual((await r.notices(first)).map(row => row.kind), ["task_todo"], "handed to the Leader: it is offered for triage now");
  assert.equal((await r.lineOf(a))[0]!.state, "withdrawn");
  const secondSchedule = await r.makeSchedule();
  await r.setPolicy(secondSchedule);
  await r.fire(1); await r.dispatchAt(1);
  const second = await r.taskOfOccurrence(secondSchedule);
  const entry2 = (await r.lineOf(a)).find(row => row.task_id === second)!;
  await r.applied(r.lead, { type: "schedule.directEntry.withdraw", entryId: entry2.entry_id, expectedVersion: 1, choice: "cancel", reason: "not needed today" });
  assert.equal(((await r.pool.query("SELECT state FROM task WHERE project_id=$1 AND task_id=$2", [r.projectId, second])).rows[0]).state, "cancelled", "cancelled: the Task is closed");
  assert.deepEqual(await r.notices(second), [], "and the Leader is not asked about it");
  assert.equal((await r.refused(r.writer, { type: "schedule.directEntry.withdraw", entryId: entry2.entry_id, expectedVersion: 1, choice: "cancel", reason: "x" })).code, "FORBIDDEN");
});

test("changing the template returns the schedule to the Leader at once; a paused or revoked policy and a used-up daily budget do not dispatch", async t => {
  const r = await rig(t);
  const a = await r.session();
  await r.setList([a]);
  const scheduleId = await r.makeSchedule({ overlap: "queue" });
  await r.setPolicy(scheduleId, { dailyRunBudget: 1 });
  await r.fire(1); await r.dispatchAt(1);
  // The first Task is closed, so the second trigger of the same day is not an overlap: it is the budget that stops it.
  const firstTask = await r.taskOfOccurrence(scheduleId);
  await r.applied(r.lead, { type: "task.cancel", taskId: firstTask, expectedVersion: 1, reason: "closed" });
  await r.fire(2);
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.reason]), [["dispatched", ""], ["skipped", "DAILY_BUDGET"]], "the second trigger of the same day is skipped");
  assert.equal((await r.records("direct_dispatch_skipped")).length, 1, "and recorded");
  // Revise the template: the policy reads "leader" immediately.
  const current = (await r.pool.query("SELECT version FROM schedule_definition WHERE project_id=$1 AND schedule_id=$2", [r.projectId, scheduleId])).rows[0].version;
  await r.applied(r.lead, { type: "schedule.revise", scheduleId, revisionId: randomUUID(), expectedVersion: current, state: "active", timezone: "UTC",
    rule: { kind: "interval", anchorUtc: new Date(r.T0).toISOString(), everyMinutes: 60 }, misfire: { kind: "latest" }, overlap: "queue",
    template: { title: "Changed", content: "# Different", acceptance: "Done", owner: r.role }, authorization: { scopeId: "scope", roleId: r.role, authorizedBy: "lead", expiresAtUtc: null }, reason: "edit template" });
  const policy = (await r.pool.query("SELECT mode, revert_reason FROM schedule_dispatch_policy WHERE project_id=$1 AND schedule_id=$2", [r.projectId, scheduleId])).rows[0];
  assert.deepEqual([policy.mode, policy.revert_reason], ["leader", "TEMPLATE_CHANGED"]);
  await r.fire(26);
  const changed = await r.taskOfOccurrence(scheduleId, 1);
  assert.deepEqual((await r.notices(changed)).map(row => row.kind), ["task_todo"], "the next Task goes to the Leader, with its triage notice");
  // Revoked and paused policies do not dispatch either.
  const other = await r.makeSchedule({ overlap: "queue" });
  await r.setPolicy(other, { state: "revoked" });
  await r.fire(27);
  const revoked = await r.taskOfOccurrence(other);
  assert.deepEqual((await r.notices(revoked)).map(row => row.kind), ["task_todo"], "revoked: to the Leader");
  assert.deepEqual((await r.logOf(other)).map(row => [row.state, row.reason]), [["fell_back", "POLICY_REVOKED"]]);
});

test("a direct schedule goes by what was accepted of its Role: a revision that waits, a new Session or a continued trial leaves it direct; an accepted new text returns it to the Leader", async t => {
  const r = await rig(t), a = await r.session(); await r.setList([a]);
  const now = Date.now(), at = (days: number) => new Date(now + days * 24 * HOUR).toISOString();
  const firstTaskId = await r.leaderTask("the Role's first Task");
  const written = (over: Record<string, unknown> = {}) => ({ title: "Release stewardship", goal: "Own release health", independentResponsibility: "Judge readiness", ownerScope: "releases", inputs: ["plan"],
    writableAssets: ["notes"], deliverables: ["decision"], triggers: ["candidate release"], workflow: "Inspect and test", handoffBoundary: "hand off to product",
    evidence: [["rework", "repeated failures"], ["effect", "blocked users"], ["cost", "six hours"]].map(([kind, observation]) => ({ kind, observation, sourceRef: `task:${kind}`, observedAtUtc: at(-1) })),
    alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind, assessment: `${kind} does not own it`, estimatedCost: "high" })),
    firstTaskId, baseline: "three failures", expectedEffect: "fewer failures", costLimit: "two hours", trialDays: 14, reviewAtUtc: at(7), exitCriteria: "retire if no improvement", ...over });
  const roleRow = async () => (await r.pool.query("SELECT version,state,current_revision_id FROM role_definition WHERE project_id=$1 AND role_id=$2", [r.projectId, r.role])).rows[0] as { version: number; state: string; current_revision_id: string };
  const onRole = async (type: string, fields: Record<string, unknown>) => { await r.applied(r.lead, { type, roleId: r.role, expectedVersion: (await roleRow()).version, ...fields }); return roleRow(); };
  const revise = (over: Record<string, unknown>) => onRole("role.revise", { proposal: written(over), reason: "try another text" });
  const decide = (decision: string) => onRole("role.decide", { decision, reason: "decided" });
  const review = (decision: string, more: Record<string, unknown> = {}) => onRole("role.review", { decision, effectEvidence: "seen", effectEvidenceRefs: ["task:trial"], costEvidence: "one hour", costEvidenceRefs: ["run:cost"], baselineComparison: "better", reason: "reviewed", ...more });
  const policyOf = async (scheduleId: string) => (await r.pool.query("SELECT mode,revert_reason,role_revision_id FROM schedule_dispatch_policy WHERE project_id=$1 AND schedule_id=$2", [r.projectId, scheduleId])).rows[0] as { mode: string; revert_reason: string | null; role_revision_id: string };
  /** The next trigger of the schedule: how it was handled, and the Role revision it says it went by. */
  let hour = 0;
  const next = async (scheduleId: string) => { hour++; await r.fire(hour); const row = (await r.pool.query(`SELECT state,reason,role_revision_id FROM schedule_dispatch_log
    WHERE project_id=$1 AND schedule_id=$2 ORDER BY planned_at_utc DESC LIMIT 1`, [r.projectId, scheduleId])).rows[0];
    // Closed, so that the trigger after this one does not wait for them.
    for (const { task_id } of (await r.pool.query(`SELECT o.task_id FROM schedule_occurrence o JOIN task t ON t.project_id=o.project_id AND t.task_id=o.task_id AND t.state='todo' WHERE o.project_id=$1`, [r.projectId])).rows)
      await r.applied(r.lead, { type: "task.cancel", taskId: task_id, expectedVersion: 1, reason: "closed" });
    return [row.state, row.reason, row.role_revision_id]; };

  const first = await revise({}); assert.equal(first.state, "candidate"); const accepted = await decide("accept-trial"); assert.equal(accepted.state, "trial");
  const scheduleId = await r.makeSchedule({ overlap: "queue" }); await r.setPolicy(scheduleId);
  assert.equal((await policyOf(scheduleId)).role_revision_id, accepted.current_revision_id);
  assert.deepEqual(await next(scheduleId), ["pending", "", accepted.current_revision_id]);
  // Written down, waiting or put off: nothing of it is so yet.
  await revise({ goal: "Own everything" }); assert.deepEqual(await next(scheduleId), ["pending", "", accepted.current_revision_id]);
  assert.equal((await decide("defer")).state, "deferred"); assert.deepEqual(await next(scheduleId), ["pending", "", accepted.current_revision_id]);
  // Approved while one waits: for the text that is so, not for the one that waits.
  const later = await r.makeSchedule({ overlap: "queue" }); await r.setPolicy(later); assert.equal((await policyOf(later)).role_revision_id, accepted.current_revision_id);
  // Refused, the Role has its old text back under a new revision; so has a Session that is bound to it, and a trial that goes on.
  const back = await decide("reject"); assert.equal(back.state, "trial"); assert.notEqual(back.current_revision_id, accepted.current_revision_id);
  assert.deepEqual(await next(scheduleId), ["pending", "", back.current_revision_id]);
  const bound = await onRole("role.bindSession", { sessionId: a, note: "its Session" }); assert.deepEqual(await next(scheduleId), ["pending", "", bound.current_revision_id]);
  const on = await review("continue-trial", { nextReviewAtUtc: at(20) }); assert.deepEqual(await next(scheduleId), ["pending", "", on.current_revision_id]);
  assert.deepEqual([(await policyOf(scheduleId)).mode, (await policyOf(later)).mode], ["direct", "direct"]);
  // Accepted, another text is so: the Leader looks at it again, also where it was approved while that text waited.
  await revise({ goal: "Own everything" }); const changed = await decide("accept-trial");
  assert.deepEqual(await next(scheduleId), ["fell_back", "RETURNED_TO_LEADER", changed.current_revision_id]);
  for (const id of [scheduleId, later]) { const { mode, revert_reason } = await policyOf(id); assert.deepEqual([mode, revert_reason], ["leader", "ROLE_BINDING_CHANGED"]); }
  // On its way out the Role keeps its text. The trigger makes no Task then; asked all the same, the function sends nothing straight.
  await r.setPolicy(scheduleId); assert.equal((await next(scheduleId))[0], "pending");
  assert.equal((await review("retire")).state, "retirement-pending");
  assert.equal((await r.pool.query("SELECT schedule_direct_intent($1,$2,$3::timestamptz,$3::timestamptz) AS intent", [r.projectId, scheduleId, new Date(r.T0 + 90 * HOUR).toISOString()])).rows[0].intent, "leader");
  assert.equal((await policyOf(scheduleId)).mode, "leader");
});

/** The rest of what a direct schedule's Role can have behind it, written as rows: a next revision of it, and what the trigger after it decides. */
async function roleRows(r: Awaited<ReturnType<typeof rig>>) {
  await r.setList([await r.session()]);
  const scheduleId = await r.makeSchedule(); let hour = 0;
  const write = async (text: string, state: "candidate" | "trial") => { const id = randomUUID(); await r.pool.query(`WITH v AS (UPDATE role_definition SET state=$5,version=version+1,current_revision_id=$3
      WHERE project_id=$1 AND role_id=$2 RETURNING version) INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      SELECT $1,$2,$3,version,$5,jsonb_build_object('goal',$4::text),'fixture','written',now(),now()+interval '30 days' FROM v`, [r.projectId, r.role, id, text, state]); return id; };
  const intent = async () => { hour++; return (await r.pool.query("SELECT schedule_direct_intent($1,$2,$3::timestamptz,$3::timestamptz) AS intent",
    [r.projectId, scheduleId, new Date(r.T0 + hour * HOUR).toISOString()])).rows[0].intent; };
  const approvedFor = async () => (await r.pool.query("SELECT role_revision_id FROM schedule_dispatch_policy WHERE project_id=$1 AND schedule_id=$2", [r.projectId, scheduleId])).rows[0].role_revision_id;
  return { scheduleId, write, intent, approvedFor };
}

test("an approval that an older version wrote down for a revision that waited returns the schedule to the Leader once that one is accepted, as before", async t => {
  const r = await rig(t), role = await roleRows(r);
  await role.write("one", "trial"); const waits = await role.write("two", "candidate"); await r.setPolicy(role.scheduleId);
  await r.pool.query("UPDATE schedule_dispatch_policy SET role_revision_id=$3 WHERE project_id=$1 AND schedule_id=$2", [r.projectId, role.scheduleId, waits]);
  assert.equal(await role.intent(), "direct", "nothing was written since"); await role.write("two", "trial"); assert.equal(await role.intent(), "leader");
});

test("a Role that was never accepted goes by nothing: whatever is written of it next returns the schedule to the Leader, as before", async t => {
  const r = await rig(t), role = await roleRows(r);
  // The fixture's Role is accepted from the start; its first revision is made one that was not.
  await r.pool.query("ALTER TABLE role_revision DISABLE TRIGGER role_revision_immutable");
  await r.pool.query("UPDATE role_revision SET state='candidate' WHERE project_id=$1 AND role_id=$2", [r.projectId, r.role]);
  await r.pool.query("ALTER TABLE role_revision ENABLE TRIGGER role_revision_immutable");
  const one = await role.write("one", "candidate"); await r.setPolicy(role.scheduleId); assert.equal(await role.approvedFor(), one);
  assert.equal(await role.intent(), "direct"); await role.write("two", "candidate"); assert.equal(await role.intent(), "leader");
  await r.setPolicy(role.scheduleId); assert.equal(await role.intent(), "direct"); await role.write("two", "trial"); assert.equal(await role.intent(), "leader", "accepted as it was, it is looked at again");
});

test("no Session can take it: the Task goes to the Leader and the dispatch is reported as blocked at once", async t => {
  const r = await rig(t);
  const a = await r.session();
  await r.setList([a]);
  await r.pool.query("INSERT INTO session_recovery_gate(project_id,session_id,version,phase,updated_at) VALUES($1,$2,1,'blocked',now()) ON CONFLICT (project_id,session_id) DO UPDATE SET phase='blocked'", [r.projectId, a]);
  const scheduleId = await r.makeSchedule();
  await r.setPolicy(scheduleId);
  await r.fire(1);
  const taskId = await r.taskOfOccurrence(scheduleId);
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 0, fellBack: 1 });
  assert.deepEqual((await r.notices(taskId)).map(row => [row.kind, row.level]), [["direct_dispatch_blocked", "immediate"], ["task_todo", "digest"]]);
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.reason]), [["fell_back", "NOT_AVAILABLE:RECOVERY_GATE_CLOSED"]]);
});

test("two failed Runs in a row open the breaker; a stopped or completed one does not count; the second skip in a row is escalated; a Task waiting past its limit is reported once", async t => {
  const r = await rig(t);
  const a = await r.session();
  await r.setList([a]);
  const scheduleId = await r.makeSchedule({ overlap: "skip" });
  await r.setPolicy(scheduleId, { waitLimitMinutes: 1 });
  await r.fire(1); await r.dispatchAt(1);
  const first = await r.taskOfOccurrence(scheduleId);
  // The previous occurrence is still open, so the next two triggers skip; the second in a row is told to the Leader.
  await r.fire(2);
  assert.deepEqual((await r.notices(first)).filter(row => row.kind === "schedule_skips_escalated"), [], "one skip is only counted");
  await r.fire(3);
  assert.deepEqual((await r.notices(first)).filter(row => row.kind === "schedule_skips_escalated").map(row => row.level), ["digest"], "two in a row: escalated");
  assert.equal((await r.records("direct_dispatch_skipped")).length, 2);
  // The Task waits in the line past its limit (one minute): reported once.
  await r.dispatchAt(1.5);
  await r.dispatchAt(2);
  assert.equal((await r.notices(first)).filter(row => row.kind === "direct_dispatch_blocked").length, 1, "reported once, not on every pass");
  // The breaker: runEnded events of the dispatched entry.
  const entry = (await r.lineOf(a))[0]!;
  const event = (runState: string, runId: string | null = null) => r.pool.query(`INSERT INTO session_line_event(project_id,session_id,entry_id,task_id,kind,detail,actor_id,at)
    VALUES($1,$2,$3,$4,'entry.runEnded',$5::jsonb,'worker',now())`, [r.projectId, a, entry.entry_id, entry.task_id, JSON.stringify({ runState, runId })]);
  const failures = async () => Number((await r.pool.query("SELECT consecutive_failures AS n FROM schedule_dispatch_policy WHERE project_id=$1 AND schedule_id=$2", [r.projectId, scheduleId])).rows[0].n);
  await event("failed"); assert.equal(await failures(), 1);
  await event("completed"); assert.equal(await failures(), 0, "a completed Run resets the count");
  await event("failed"); await event("interrupted");
  const policy = (await r.pool.query("SELECT mode, state, revert_reason FROM schedule_dispatch_policy WHERE project_id=$1 AND schedule_id=$2", [r.projectId, scheduleId])).rows[0];
  assert.deepEqual([policy.mode, policy.state, policy.revert_reason], ["leader", "circuit_open", "CIRCUIT_OPEN"], "two failures in a row: back to the Leader, breaker open");
  assert.deepEqual((await r.notices(first)).filter(row => row.kind === "direct_circuit_open").map(row => row.level), ["immediate"]);
});

test("direct dispatch decisions need management authority, a Role's own Sessions and a non-empty list", async t => {
  const r = await rig(t);
  const a = await r.session();
  const scheduleId = await r.makeSchedule();
  const managementOnly: Principal = { actorId: "management-only", projectIds: [r.projectId], permissions: ["management"] };
  assert.equal((await r.refused(r.writer, { type: "schedule.directList.set", roleId: r.role, expectedVersion: 0, sessionIds: [a], reason: "x" })).code, "FORBIDDEN");
  assert.equal((await r.refused(managementOnly, { type: "schedule.directList.set", roleId: r.role, expectedVersion: 0, sessionIds: [a], reason: "x" })).code, "FORBIDDEN");
  assert.equal((await r.refused(managementOnly, { type: "schedule.dispatch.set", scheduleId, expectedVersion: 0, mode: "direct", state: "active", reason: "x" })).code, "FORBIDDEN");
  assert.equal((await r.refused(r.lead, { type: "schedule.dispatch.set", scheduleId, expectedVersion: 0, mode: "direct", state: "active", reason: "x" })).code, "DIRECT_LIST_EMPTY");
  assert.equal((await r.refused(r.lead, { type: "schedule.directList.set", roleId: r.role, expectedVersion: 0, sessionIds: [randomUUID()], reason: "x" })).code, "NOT_FOUND");
  await r.setList([a]);
  assert.equal((await r.refused(r.lead, { type: "schedule.directList.set", roleId: r.role, expectedVersion: 0, sessionIds: [a], reason: "stale" })).code, "VERSION_CONFLICT");
  await r.setPolicy(scheduleId);
  assert.equal((await r.refused(r.lead, { type: "schedule.dispatch.set", scheduleId, expectedVersion: 0, mode: "leader", state: "active", reason: "stale" })).code, "VERSION_CONFLICT");

  // The real direct-dispatch path a management-only identity could try to use: the occurrence exists, the Session is
  // eligible, but the append is refused before it can leave a line entry for the decision-enabled pump to consume.
  await r.fire(1);
  const refusedTask = await r.taskOfOccurrence(scheduleId);
  assert.deepEqual(await r.dispatcher.process(r.projectId, managementOnly, new Date(r.T0 + 2 * HOUR).toISOString()),
    { dispatched: 0, fellBack: 1 });
  assert.deepEqual(await r.lineOf(a), []);
  assert.deepEqual((await r.pool.query(`SELECT state, version
      FROM task WHERE project_id=$1 AND task_id=$2`,
    [r.projectId, refusedTask])).rows[0], { state: "todo", version: 1 });
  assert.deepEqual((await r.pool.query(`SELECT
      (SELECT count(*)::int FROM runtime_run WHERE project_id=$1 AND task_id=$2) AS runs,
      (SELECT count(*)::int FROM task_session_assignment WHERE project_id=$1 AND task_id=$2) AS assignments,
      (SELECT count(*)::int FROM session_message WHERE project_id=$1 AND context_task_id=$2) AS confirmations`,
    [r.projectId, refusedTask])).rows[0],
  { runs: 0, assignments: 0, confirmations: 0 });
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.reason]), [["fell_back", "APPEND_FORBIDDEN"]]);

  const second = await r.makeSchedule();
  await r.setPolicy(second);
  await r.fire(1);
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 1, fellBack: 0 },
    "a management identity with decision authority can dispatch");
  const dispatchedTask = await r.taskOfOccurrence(second);
  assert.deepEqual((await r.lineOf(a)).map(row => [row.task_id, row.state]),
    [[dispatchedTask, "queued"]], "the accepted append has no confirmation or Run yet");
});

test("execution authorization is read afresh at every trigger: a Session without it is passed over, none left means the Leader gets the Task with the reason, and a withdrawn grant is honoured at the next trigger", async t => {
  const r = await rig(t);
  const a = await r.session("/tmp/direct-a"), b = await r.session("/tmp/direct-b");
  await r.setList([a, b]);
  r.config.allGranted = false;
  // Only B's working directory has a runtime grant: A (first on the list, idle) is passed over for B.
  r.config.granted = new Set(["/tmp/direct-b"]);
  const first = await r.makeSchedule(); await r.setPolicy(first);
  const readsBefore = r.config.reads;
  await r.fire(1); await r.dispatchAt(1);
  assert.deepEqual((await r.logOf(first)).map(row => [row.state, row.session_id]), [["dispatched", b]], "an unauthorized Session is never sent work");
  assert.ok(r.config.reads > readsBefore, "the configuration was read at this trigger");
  // The grant of B is withdrawn: the next trigger finds nobody authorized; the Task goes to the Leader and the notice says why.
  r.config.granted = new Set();
  const second = await r.makeSchedule(); await r.setPolicy(second);
  await r.fire(1); const before = r.config.reads;
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 0, fellBack: 1 });
  assert.ok(r.config.reads > before, "read again, not remembered from the last trigger");
  const taskId = await r.taskOfOccurrence(second);
  assert.deepEqual((await r.notices(taskId)).map(row => [row.kind, row.level]), [["direct_dispatch_blocked", "immediate"], ["task_todo", "digest"]]);
  assert.deepEqual((await r.logOf(second)).map(row => [row.state, row.reason]), [["fell_back", "NOT_AUTHORIZED:NO_EXECUTION_GRANT"]]);
  const notice = (await r.pool.query("SELECT source_ref FROM leader_result_notice WHERE project_id=$1 AND task_id=$2 AND kind='direct_dispatch_blocked'", [r.projectId, taskId])).rows[0];
  assert.match(notice.source_ref, /NOT_AUTHORIZED:NO_EXECUTION_GRANT/, "the reason is on the notice the Leader reads");
  // Runtime switched off altogether: the same.
  r.config.allGranted = true; r.config.enabled = false;
  const third = await r.makeSchedule(); await r.setPolicy(third);
  await r.fire(1); await r.dispatchAt(1);
  assert.deepEqual((await r.logOf(third)).map(row => row.reason), ["NOT_AUTHORIZED:RUNTIME_NOT_ENABLED"]);
});

test("a cancelled or closed scheduled Task's entry is cleared by a supported path, and the Session can be sent work again on the next trigger", async t => {
  const r = await rig(t);
  const a = await r.session();
  await r.setList([a]);
  const first = await r.makeSchedule(); await r.setPolicy(first);
  await r.fire(1); await r.dispatchAt(1);
  const task = await r.taskOfOccurrence(first);
  const entry = (await r.lineOf(a))[0]!;
  // The entry was suspended (the kind that blocks its Session for good), then its Task was cancelled.
  await r.pool.query("UPDATE session_line_entry SET state='suspended',suspend_reason='RECIPIENT_UNAVAILABLE',version=version+1 WHERE project_id=$1 AND entry_id=$2", [r.projectId, entry.entry_id]);
  await r.applied(r.lead, { type: "task.cancel", taskId: task, expectedVersion: 1, reason: "no longer needed" });
  assert.equal((await r.refused(r.lead, { type: "line.remove", entryId: entry.entry_id, expectedVersion: 2, reason: "x" })).code, "SCHEDULE_CHOICE_REQUIRED", "the plain removal still needs the choice");
  // The supported command now clears it although the Task is already closed.
  await r.applied(r.lead, { type: "schedule.directEntry.withdraw", entryId: entry.entry_id, expectedVersion: 2, choice: "cancel", reason: "clear the stale entry" });
  assert.equal((await r.lineOf(a))[0]!.state, "withdrawn");
  // And without anyone running that command: a second stale entry is cleared by the dispatcher itself on its next pass, and the Session is sent work.
  const second = await r.makeSchedule(); await r.setPolicy(second);
  await r.fire(1); await r.dispatchAt(1);
  const secondEntry = (await r.lineOf(a)).find(row => row.state !== "withdrawn")!;
  await r.pool.query("UPDATE session_line_entry SET state='suspended',suspend_reason='RECIPIENT_UNAVAILABLE',version=version+1 WHERE project_id=$1 AND entry_id=$2", [r.projectId, secondEntry.entry_id]);
  await r.applied(r.lead, { type: "task.cancel", taskId: secondEntry.task_id, expectedVersion: 1, reason: "no longer needed" });
  const third = await r.makeSchedule(); await r.setPolicy(third);
  await r.fire(1);
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 1, fellBack: 0 }, "the stale suspended head neither blocks the Session nor is counted as its queue");
  assert.equal((await r.lineOf(a)).find(row => row.entry_id === secondEntry.entry_id)!.state, "withdrawn", "cleared by the dispatcher");
  assert.deepEqual((await r.logOf(third)).map(row => row.state), ["dispatched"]);
});

test("the signing identity is part of the same check: a Session that shares its Role and has no identity of its own is passed over, and if none can sign the Task goes to the Leader with the reason, not as a suspended entry", async t => {
  const r = await rig(t);
  const a = await r.session("/tmp/a"), b = await r.session("/tmp/b");
  await r.setList([a, b]);
  r.config.recipientDenied.set(a, "Session a shares its Role with 1 other live Session(s) and has no runtime.materialCli entry of its own");
  const one = await r.makeSchedule(); await r.setPolicy(one);
  await r.fire(1); await r.dispatchAt(1);
  assert.deepEqual((await r.logOf(one)).map(row => [row.state, row.session_id]), [["dispatched", b]], "A cannot sign: B is chosen");
  r.config.recipientDenied.set(b, "Session b has no configured business identity");
  const two = await r.makeSchedule(); await r.setPolicy(two);
  await r.fire(1); assert.deepEqual(await r.dispatchAt(1), { dispatched: 0, fellBack: 1 });
  const task = await r.taskOfOccurrence(two);
  assert.deepEqual((await r.notices(task)).map(row => row.kind), ["direct_dispatch_blocked", "task_todo"], "the Leader gets the Task and a blocked dispatch, never only a suspended entry");
  const [row] = await r.logOf(two);
  assert.match(row!.reason, /^RECIPIENT_UNAVAILABLE:/);
  assert.deepEqual(await r.lineOf(a), [], "nothing was appended to A"); assert.equal((await r.lineOf(b)).length, 1, "and B only has the first Task");
  assert.equal((await r.pool.query("SELECT count(*)::int AS n FROM leader_result_notice WHERE project_id=$1 AND kind='line_entry_suspended'", [r.projectId])).rows[0].n, 0);
});

test("the real scheduling pump runs the whole path: due occurrence, direct intent, authorization and identity checks, append; an exhausted budget is a record only", async t => {
  const r = await rig(t);
  const a = await r.session();
  await r.setList([a]);
  let clock = r.T0;
  const pump = new SchedulingPump({ store: r.store, canWrite: () => true, enabled: () => true, now: () => new Date(clock).toISOString(),
    credentials: () => [{ token: "t".repeat(40), actorId: "lead", projectIds: [r.projectId], permissions: ["task", "document", "session", "management"], decisions: true }],
    grants: () => [{ projectId: r.projectId, actorId: "lead", scopeId: "scope", roleId: r.role }], directDispatch: r.dispatcher });
  const scheduleId = await r.makeSchedule(); await r.setPolicy(scheduleId, { dailyRunBudget: 1 });
  clock = r.T0 + HOUR + 60_000;
  const first = await pump.tickOnce();
  assert.equal(first.state, "completed");
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.session_id]), [["dispatched", a]], "one pump tick made the Task and appended it");
  const task = await r.taskOfOccurrence(scheduleId);
  await r.applied(r.lead, { type: "task.cancel", taskId: task, expectedVersion: 1, reason: "done for today" });
  clock = r.T0 + 2 * HOUR + 60_000;
  await pump.tickOnce();
  assert.deepEqual((await r.logOf(scheduleId)).map(row => [row.state, row.reason]), [["dispatched", "WITHDRAWN_CANCELLED"], ["skipped", "DAILY_BUDGET"]], "the cancelled Task is cleared from the line but its dispatch still counts against the budget");
  assert.equal((await r.records("direct_dispatch_skipped")).length, 1, "the exhausted budget is a record, which the Leader can read");
  assert.equal((await r.pool.query("SELECT count(*)::int AS n FROM leader_result_notice WHERE project_id=$1 AND task_id=$2 AND kind LIKE 'direct%'", [r.projectId, task])).rows[0].n, 0, "and wakes no one (a known limit: it is not a notice)");
  // Revoked: the pump no longer dispatches directly.
  await r.setPolicy(scheduleId, { state: "revoked" });
  clock = r.T0 + 26 * HOUR;
  await pump.tickOnce();
  const last = (await r.logOf(scheduleId)).at(-1)!;
  assert.deepEqual([last.state, last.reason], ["fell_back", "POLICY_REVOKED"]);
});

/** A stale entry (its Task cancelled) put straight into a Session's line, as the earlier dispatch would have left it. */
const staleEntry = async (r: Awaited<ReturnType<typeof rig>>, sessionId: string, title: string, state: "suspended" | "started", ended = false) => {
  const taskId = await r.leaderTask(title);
  await r.applied(r.lead, { type: "task.cancel", taskId, expectedVersion: 1, reason: "no longer needed" });
  const entryId = randomUUID();
  await r.pool.query(`INSERT INTO session_line(project_id,session_id,controller_actor_id,version,created_at,updated_at) SELECT $1,$2,'lead',1,now(),now()
    WHERE NOT EXISTS(SELECT 1 FROM session_line WHERE project_id=$1 AND session_id=$2)`, [r.projectId, sessionId]);
  await r.pool.query(`INSERT INTO session_line_entry(project_id,entry_id,session_id,task_id,position,state,suspend_reason,source,source_actor_id,schedule_id,run_id,run_ended_at,version,appended_at,updated_at)
    VALUES($1,$2,$3,$4,(SELECT COALESCE(max(position),0)+1 FROM session_line_entry WHERE project_id=$1 AND session_id=$3),$5,$6,'schedule','dispatcher:schedule',$7,$8,$9,1,now(),now())`,
    [r.projectId, entryId, sessionId, taskId, state, state === "suspended" ? "RECIPIENT_UNAVAILABLE" : null, randomUUID(), state === "started" ? randomUUID() : null, ended ? new Date().toISOString() : null]);
  return { entryId, taskId };
};
const cleanupEvents = async (r: Awaited<ReturnType<typeof rig>>) => (await r.pool.query("SELECT entry_id, detail FROM session_line_event WHERE project_id=$1 AND kind='entry.cleanupFailed' ORDER BY event_seq", [r.projectId])).rows;

test("a started entry whose Run has ended is finished work: it is not selected, counted or cleared, and it does not make the cleanup fail", async t => {
  const r = await rig(t);
  const a = await r.session("/tmp/a"), b = await r.session("/tmp/b");
  await r.setList([a, b]);
  const finished = await staleEntry(r, a, "Finished", "started", true);
  const scheduleId = await r.makeSchedule(); await r.setPolicy(scheduleId);
  await r.fire(1);
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 1, fellBack: 0 });
  assert.equal((await r.logOf(scheduleId))[0]!.session_id, a, "A's finished entry does not count as a queue: A and B tie at 0 and the list order picks A");
  assert.equal((await r.lineOf(a)).find(row => row.entry_id === finished.entryId)!.state, "started", "the finished entry was left as it is");
  assert.deepEqual(await cleanupEvents(r), [], "nothing was attempted on it, so nothing failed");
  assert.deepEqual(r.config.errors, []);
});

test("a cleanup that is refused is told with the entry, the reason and the operation, once, not silently every pass", async t => {
  const r = await rig(t);
  const a = await r.session();
  await r.setList([a]);
  const stuck = await staleEntry(r, a, "Stuck", "suspended");
  // The dispatcher is given an identity without management authority: the withdrawal is refused.
  await r.dispatcher.process(r.projectId, r.writer, new Date(r.T0 + HOUR).toISOString());
  const events = await cleanupEvents(r);
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].entry_id, events[0].detail.operation, events[0].detail.code], [stuck.entryId, "schedule.directEntry.withdraw", "FORBIDDEN"]);
  assert.equal(r.config.errors.length, 1); assert.match(r.config.errors[0]!, new RegExp(stuck.entryId));
  await r.dispatcher.process(r.projectId, r.writer, new Date(r.T0 + HOUR + 60_000).toISOString());
  assert.equal((await cleanupEvents(r)).length, 1, "the same failure is not recorded again");
  assert.equal(r.config.errors.length, 1);
  // With the right authority the same entry is cleared and nothing is left over.
  await r.dispatcher.process(r.projectId, r.lead, new Date(r.T0 + HOUR + 120_000).toISOString());
  assert.equal((await r.lineOf(a)).find(row => row.entry_id === stuck.entryId)!.state, "withdrawn");
});

test("more than one page of stale entries is cleared completely, and the Session is then sent work: a real suspended head is never hidden behind the first 50", async t => {
  const r = await rig(t);
  const a = await r.session();
  await r.setList([a]);
  const total = 55;
  for (let i = 0; i < total; i++) await staleEntry(r, a, `Stale ${i}`, "suspended");
  const scheduleId = await r.makeSchedule(); await r.setPolicy(scheduleId);
  await r.fire(1);
  assert.deepEqual(await r.dispatchAt(1), { dispatched: 1, fellBack: 0 }, "every stale suspended head was cleared in one pass and the Session took the work");
  const states = (await r.lineOf(a)).map(row => row.state);
  assert.equal(states.filter(state => state === "withdrawn").length, total, "all 55 were cleared, not only the first page");
  assert.deepEqual(await cleanupEvents(r), []);
});
