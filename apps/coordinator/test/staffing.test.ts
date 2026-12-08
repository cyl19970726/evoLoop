// The team growth rules at the coordinator (apps/coordinator/src/staffing): the door on `runtime.session.reserve`, the 分工检查 read route, the
// staffing section of the private configuration, and the pump that turns a due trial into one review Task.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import Fastify from "fastify";
import type { Principal } from "@evoloop/contracts";
import type { StaffingCheck, StaffingTrialDue } from "@evoloop/contracts/staffing";
import type { WorkflowService } from "@evoloop/core";
import { loadIntegrations } from "../src/configuration.js";
import type { RuntimeRunner } from "../src/runtime/runner.js";
import { buildServer } from "../src/server.js";
import { assertStaffingAllows, staffingReadOptions, type StaffingGateDeps } from "../src/staffing/gate.js";
import { reviewGrants, reviewTaskCommand, reviewTaskExists, reviewTaskId, TrialReviewPump, type ReviewTaskGrant } from "../src/staffing/review-pump.js";
import { DomainError } from "@evoloop/contracts/ports";
import { registerWorkManagementRoutes } from "../src/work-management/routes.js";

const projectId = randomUUID(), otherProject = randomUUID();
const leaderRole = randomUUID(), devRole = randomUUID();
const reviewer: Principal = { actorId: "reviewer", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
const due: StaffingTrialDue = { roleId: devRole, title: "功能开发", layer: "business", reviewAtUtc: "2026-11-23T00:00:00.000Z", daysOverdue: 4, openSessions: 3 };
const check = (extra: Partial<StaffingCheck> = {}): StaffingCheck => ({ projectId, observedAt: "2026-11-27T08:00:00.000Z", thresholds: { idleDays: 3 },
  team: [{ roleId: leaderRole, title: "Leader", layer: "system", state: "trial", openSessions: 1 }, { roleId: devRole, title: "功能开发", layer: "business", state: "trial", openSessions: 3 }],
  trialsDue: [], lastAddition: null, idle: [], blockers: [], ...extra });
const blocked = check({ trialsDue: [due], blockers: [{ code: "TRIAL_REVIEW_OVERDUE", message: "有 1 个试行职责已过回看日还没有回看。" }] });
const deps = (current: StaffingCheck, configuration: Awaited<ReturnType<StaffingGateDeps["configuration"]>> = { enabled: true, projectIds: [projectId], idleDays: 5 },
  seen: unknown[] = []): StaffingGateDeps => ({
  configuration: async () => configuration,
  check: async (_principal, project, options) => { seen.push([project, options]); return current; },
  dynamicSessionIds: async () => ["loop-session"],
});

test("the door refuses a business Session while the check has blockers, and lets a system Role or a written exception through", async () => {
  const seen: unknown[] = [];
  const gate = deps(blocked, undefined, seen);
  await assert.rejects(assertStaffingAllows(gate, reviewer, { projectId, roleId: devRole }),
    (error: Error & { code?: string }) => error.code === "TRIAL_REVIEW_OVERDUE" && /staffingException/.test(error.message));
  assert.deepEqual(seen, [[projectId, { idleDays: 5, excludeSessionIds: ["loop-session"] }]], "the check is read with the configured threshold and without loop Sessions");
  assert.deepEqual(await assertStaffingAllows(gate, reviewer, { projectId, roleId: leaderRole, staffingException: "起步配置" }), []);
  await assertStaffingAllows(gate, reviewer, { projectId, roleId: devRole, staffingException: "起步配置" });
  assert.deepEqual(await assertStaffingAllows(deps(check()), reviewer, { projectId, roleId: devRole, staffingException: "起步配置" }), []);
});

test("the door is off without a staffing section, when disabled, and for a project the section does not list", async () => {
  const never: StaffingGateDeps["check"] = async () => { throw new Error("the check must not be read while the door is off"); };
  const replay = async () => { throw new Error("the journal must not be read while the door is off"); };
  for (const configuration of [undefined, { enabled: false, projectIds: [projectId], idleDays: 3 }, { enabled: true, projectIds: [otherProject], idleDays: 3 }])
    await assertStaffingAllows({ ...deps(blocked), configuration: async () => configuration, check: never }, reviewer, { projectId, roleId: devRole }, replay);
  // On, a journalled operation is a replay: it was judged when it was first made.
  await assertStaffingAllows({ ...deps(blocked), check: never }, reviewer, { projectId, roleId: devRole }, async () => true);
  // No section, disabled, or a project it does not list: the pump has no grants and so creates nothing.
  const reviewGrant: ReviewTaskGrant = { projectId, actorId: "leader-agent", owner: leaderRole, consumer: "requirements-agent" };
  assert.deepEqual(reviewGrants(undefined), []);
  assert.deepEqual(reviewGrants({ enabled: false, projectIds: [projectId], reviewTasks: [reviewGrant] }), []);
  assert.deepEqual(reviewGrants({ enabled: true, projectIds: [otherProject], reviewTasks: [reviewGrant] }), []);
  assert.deepEqual(reviewGrants({ enabled: true, projectIds: [projectId], reviewTasks: [reviewGrant, { ...reviewGrant, projectId: otherProject }] }), [reviewGrant]);
  assert.deepEqual(await staffingReadOptions(deps(blocked, undefined))(projectId), { gateEnabled: true, idleDays: 5, excludeSessionIds: ["loop-session"] });
  assert.deepEqual(await staffingReadOptions({ configuration: async () => undefined, dynamicSessionIds: async () => [] })(projectId), { gateEnabled: false, excludeSessionIds: [] });
});

test("the staffing section has defaults, and a review grant must name a Role and an accepting identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-staffing-"));
  const file = join(directory, "integrations.json");
  try {
    await writeFile(file, JSON.stringify({}));
    assert.equal((await loadIntegrations(file, { allowedRoots: null })).staffing, undefined);
    await writeFile(file, JSON.stringify({ staffing: { enabled: true, projectIds: [projectId] } }));
    assert.deepEqual((await loadIntegrations(file, { allowedRoots: null })).staffing, { enabled: true, projectIds: [projectId], idleDays: 3, pollIntervalMs: 300000, reviewTasks: [] });
    await writeFile(file, JSON.stringify({ staffing: { enabled: true, projectIds: [projectId], idleDays: 7,
      reviewTasks: [{ projectId, actorId: "leader-agent", owner: leaderRole, consumer: "requirements-agent" }] } }));
    assert.equal((await loadIntegrations(file, { allowedRoots: null })).staffing?.reviewTasks[0]?.owner, leaderRole);
    await writeFile(file, JSON.stringify({ staffing: { enabled: true, reviewTasks: [{ projectId, actorId: "leader-agent", owner: "not-a-role-id", consumer: "x" }] } }));
    await assert.rejects(loadIntegrations(file, { allowedRoots: null }), /Invalid integration configuration/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("the staffing check is one project-read route and passes the host's read options", async () => {
  const calls: unknown[] = [];
  const service = new Proxy({
    getStaffingCheck: async (who: Principal, project: string, options: unknown) => { calls.push([who.actorId, project, options]); return blocked; },
  }, { get: (target, key) => (target as Record<string | symbol, unknown>)[key] ?? (() => { throw new Error(`unused ${String(key)}`); }) }) as unknown as WorkflowService;
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = { actorId: "reader", projectIds: [projectId], permissions: [] }; });
  let enabled = true, projects = [projectId];
  const options = staffingReadOptions({ ...deps(blocked), configuration: async () => ({ enabled, projectIds: projects, idleDays: 5 }) });
  await registerWorkManagementRoutes(app, service, undefined, { options });
  const bare = Fastify();
  bare.decorateRequest("principal", null);
  bare.addHook("onRequest", async request => { request.principal = { actorId: "reader", projectIds: [projectId], permissions: [] }; });
  await registerWorkManagementRoutes(bare, service);
  try {
    const read = await app.inject({ url: `/api/projects/${projectId}/staffing-check` });
    assert.equal(read.statusCode, 200);
    assert.deepEqual(read.json(), { ...blocked, gateEnabled: true });
    assert.deepEqual((await bare.inject({ url: `/api/projects/${projectId}/staffing-check` })).json(), { ...blocked, gateEnabled: false });
    assert.deepEqual(calls, [["reader", projectId, { idleDays: 5, excludeSessionIds: ["loop-session"] }], ["reader", projectId, {}]]);
    enabled = false;
    assert.deepEqual((await app.inject({ url: `/api/projects/${projectId}/staffing-check` })).json(), { ...blocked, gateEnabled: false });
    enabled = true; projects = [otherProject];
    assert.deepEqual((await app.inject({ url: `/api/projects/${projectId}/staffing-check` })).json(), { ...blocked, gateEnabled: false });
  } finally { await app.close(); await bare.close(); }
});

test("through /api/commands: a refused reservation never reaches core, an exception or a replay does, and a managed loop's Session is not judged", async () => {
  const token = "r".repeat(40), sessionId = randomUUID(), cwd = process.cwd();
  const grant = { projectId, actorId: "reviewer", roleId: devRole, authorizationScope: "task:bounded", cwd, sandbox: "danger-full-access" as const, approvalPolicy: "never" as const, model: "gpt-6" };
  const credentials = [{ token, actorId: "reviewer", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }];
  const headers = { authorization: `Bearer ${token}` };
  const command = { type: "runtime.session.reserve", projectId, operationId: randomUUID(), sessionId, roleId: devRole,
    authorizationScope: grant.authorizationScope, cwd, sandbox: "danger-full-access", approvalPolicy: "never", model: "gpt-6" };
  const executed: Array<Record<string, unknown>> = [];
  const bypasses: string[][] = [];
  let checkError: Error | undefined;
  const current = check({ blockers: [...blocked.blockers, { code: "LAST_ADDITION_UNPROVEN", message: "尚无交付" }] });
  const journalled = new Set<string>();
  let journalReads = 0, off = false;
  const service = {
    listRoles: async () => ({ items: [], nextCursor: null }), listRoleRevisions: async () => [], listRoleReviews: async () => [],
    listRoleHandoffs: async () => [], listRoleSessionBindings: async () => [], listSchedules: async () => [], listScheduleRevisions: async () => [],
    listScheduleOccurrences: async () => [], roleRuntimeProvider: async () => "codex" as const,
    getOperation: async (_who: Principal, _project: string, operationId: string) => { journalReads += 1; return journalled.has(operationId) ? { operationId } : null; },
    getStaffingCheck: async () => { if (checkError) throw checkError; return current; },
    execute: async (_who: Principal, value: Record<string, unknown>, bypass: string[]) => { bypasses.push(bypass); executed.push(value); return { status: "applied", operationId: value.operationId, entityId: sessionId, version: 1 }; },
  } as unknown as WorkflowService;
  const gate: StaffingGateDeps = { ...deps(blocked),
    configuration: async () => off ? undefined : { enabled: true, projectIds: [projectId], idleDays: 5 },
    check: async () => { if (off) throw new Error("the check must not be read without a staffing section"); if (checkError) throw checkError; return current; } };
  const dynamic = new Set<string>();
  const app = await buildServer({ service, credentials: credentials as never, runtime: { status: () => ({ available: true, error: null }) } as RuntimeRunner,
    listRuntimeModels: async () => ({ status: "available", models: ["gpt-6"], error: null, observedAtUtc: new Date().toISOString() }),
    allowedRuntimeCwd: async () => true, hasRuntimeGrant: scope => scope.roleId === grant.roleId && scope.actorId === grant.actorId,
    isDynamicSession: async (_project, id) => dynamic.has(id), authorizeDynamicSession: async () => true,
    staffingGate: (principal, value, isReplay) => assertStaffingAllows(gate, principal, value, isReplay) });
  const post = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/commands", headers, payload });
  try {
    const refused = await post(command);
    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(refused.json().code, "TRIAL_REVIEW_OVERDUE");
    assert.equal(executed.length, 0, "a refused reservation is not sent to core");

    const excepted = await post({ ...command, operationId: randomUUID(), staffingException: "起步配置：产品、架构、开发各一个" });
    assert.equal(excepted.statusCode, 200, excepted.body);
    assert.equal(executed.at(-1)!.staffingException, "起步配置：产品、架构、开发各一个", "the exception travels with the reservation");
    assert.deepEqual(bypasses.at(-1), ["TRIAL_REVIEW_OVERDUE", "LAST_ADDITION_UNPROVEN"]);
    assert.equal((await post({ ...command, operationId: randomUUID(), staffingException: "   " })).statusCode, 400, "a blank exception is not an exception");

    // The original reservation was journalled before the rule began to refuse: its replay is not judged again.
    journalled.add(command.operationId);
    assert.equal((await post(command)).statusCode, 200);

    const loopSession = randomUUID(); dynamic.add(loopSession);
    assert.equal((await post({ ...command, operationId: randomUUID(), sessionId: loopSession })).statusCode, 200, "a managed loop's own Session is not a staffing decision");
    assert.equal(executed.length, 3);
    assert.deepEqual(bypasses.slice(-2), [[], []]);

    checkError = new DomainError("STAFFING_CHECK_LIMIT_EXCEEDED", "too many roles");
    const overflowRead = await app.inject({ url: `/api/projects/${projectId}/staffing-check`, headers });
    const overflowReserve = await post({ ...command, operationId: randomUUID() });
    for (const response of [overflowRead, overflowReserve]) {
      assert.equal(response.statusCode, 409, response.body);
      assert.equal(response.json().code, "STAFFING_CHECK_LIMIT_EXCEEDED");
    }
    assert.equal((await post({ ...command, operationId: randomUUID(), staffingException: "先放行" })).statusCode, 200);
    assert.deepEqual(bypasses.at(-1), ["STAFFING_CHECK_LIMIT_EXCEEDED"]);
    checkError = new DomainError("FORBIDDEN", "unrelated failure");
    assert.equal((await post({ ...command, operationId: randomUUID(), staffingException: "先放行" })).statusCode, 403);
    checkError = undefined;

    // No staffing section: the reservation goes through as it did before #549, and nothing more is read on the way, not even the journal.
    off = true; const readsBefore = journalReads;
    const unconfigured = await post({ ...command, operationId: randomUUID(), sessionId: randomUUID() });
    assert.equal(unconfigured.statusCode, 200, unconfigured.body);
    assert.equal(executed.length, 5);
    assert.equal(journalReads, readsBefore, "the journal is not read while the rules are off");
  } finally { await app.close(); }
});

test("a due trial becomes one review Task: the same Task id every round, a new operation every attempt, created once, as the configured actor and owner", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const grant: ReviewTaskGrant = { projectId, actorId: "leader-agent", owner: leaderRole, consumer: "requirements-agent" };
  const command = reviewTaskCommand(grant, due);
  assert.equal(reviewTaskId(projectId, devRole, due.reviewAtUtc), command.taskId);
  assert.match(command.taskId, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const retry = reviewTaskCommand(grant, due);
  assert.equal(retry.taskId, command.taskId, "every attempt names the same Task");
  assert.notEqual(retry.operationId, command.operationId, "and is a new operation, so a journalled refusal is not replayed to it");
  assert.notEqual(reviewTaskId(projectId, devRole, "2026-12-07T00:00:00.000Z"), command.taskId, "a trial continued to a new date gets a new Task when that date passes");
  assert.equal(command.title, "试行回看：功能开发（2026-11-23 到期）（UTC）");
  assert.equal(command.owner, leaderRole);
  assert.equal(command.consumer, "requirements-agent");
  assert.equal(command.stageId, undefined); assert.ok(command.noStageReason);
  assert.equal(command.completionBoundary, "delivered");
  assert.match(command.content, /role\.review/);
  assert.match(command.content, /^关闭后下一步：/m);
  assert.match(command.content, new RegExp(devRole));

  const tasks = new Set<string>();
  const created: string[] = [], said: string[] = [];
  // As core does: the result of an operation is journalled under its id and replayed, refusals included, when the same id comes again.
  const journal = new Map<string, { status: string; code?: string }>();
  let writable = true, current = blocked, refuse = false;
  const pump = new TrialReviewPump({ canWrite: () => writable, grants: async () => [grant, { ...grant, actorId: "gone" }],
    principal: async value => value.actorId === "gone" ? null : { actorId: value.actorId, projectIds: [projectId], permissions: ["task"] },
    check: async () => current,
    taskExists: async (_principal, _project, taskId) => tasks.has(taskId),
    createTask: async (principal, value) => {
      const prior = journal.get(value.operationId);
      if (prior) return prior;
      const result = refuse ? { status: "rejected", code: "TASK_OWNER_ROLE_REQUIRED" } : { status: "applied" };
      if (!refuse) { created.push(`${principal.actorId}:${value.taskId}`); tasks.add(value.taskId); }
      journal.set(value.operationId, result);
      return result;
    },
    onCreated: (_project, taskId, item) => said.push(`created ${taskId} ${item.roleId}`), onRefused: (_project, taskId, code) => said.push(`refused ${taskId} ${code}`) }, 60_000);

  writable = false; await pump.tick();
  assert.deepEqual(created, [], "nothing is written while this process may not write");
  writable = true; await pump.tick(); await pump.tick();
  assert.deepEqual(created, [`leader-agent:${command.taskId}`], "one Task, however many rounds");
  assert.deepEqual(said, [`created ${command.taskId} ${devRole}`]);

  // The trial was continued and is due again: a second Task. A refusal is said once, and its next real attempt gets a fresh operation id.
  const again = { ...due, reviewAtUtc: "2026-12-07T00:00:00.000Z" };
  current = check({ trialsDue: [again] }); refuse = true;
  await pump.tick(); await pump.tick();
  const second = reviewTaskId(projectId, devRole, again.reviewAtUtc);
  assert.deepEqual(said.slice(1), [`refused ${second} TASK_OWNER_ROLE_REQUIRED`]);
  refuse = false; t.mock.timers.tick(120_000); await pump.tick();
  assert.deepEqual(created, [`leader-agent:${command.taskId}`, `leader-agent:${second}`]);

  current = check(); await pump.tick();
  assert.equal(created.length, 2, "no due trial, nothing made");
});

test("a round whose reads fail creates nothing, reports the failure, and tries again next round", async () => {
  const grant: ReviewTaskGrant = { projectId, actorId: "leader-agent", owner: leaderRole, consumer: "requirements-agent" };
  const taskId = reviewTaskId(projectId, devRole, due.reviewAtUtc);
  const tasks = new Set<string>(), created: string[] = [], errors: string[] = [];
  let checkFails = true, taskReadFails = false;
  const pump = new TrialReviewPump({ canWrite: () => true, grants: async () => [grant],
    principal: async value => ({ actorId: value.actorId, projectIds: [projectId], permissions: ["task"] }),
    check: async () => { if (checkFails) throw new Error("database unavailable"); return blocked; },
    taskExists: (_principal, _project, id) => reviewTaskExists(async () => {
      if (taskReadFails) throw new DomainError("FORBIDDEN", "the actor can no longer read Tasks");
      if (!tasks.has(id)) throw new DomainError("NOT_FOUND", "no such Task");
      return { id };
    }),
    createTask: async (_principal, value) => { created.push(value.taskId); tasks.add(value.taskId); return { status: "applied" }; },
    onError: error => errors.push((error as Error).message) }, 60_000);

  await pump.tick();
  assert.deepEqual([created, errors], [[], ["database unavailable"]], "the staffing check could not be read: nothing is created");
  checkFails = false; taskReadFails = true; await pump.tick();
  assert.deepEqual([created, errors.at(-1)], [[], "the actor can no longer read Tasks"], "whether the Task exists is unknown: nothing is created");
  taskReadFails = false; await pump.tick(); await pump.tick();
  assert.deepEqual(created, [taskId], "once the reads work, one Task");
  assert.equal(errors.length, 2);
});

test("one failing trial or project does not hold up the others in the same round", async () => {
  const otherDue: StaffingTrialDue = { ...due, roleId: leaderRole, title: "方案审阅", reviewAtUtc: "2026-11-24T00:00:00.000Z" };
  const grants: ReviewTaskGrant[] = [{ projectId: otherProject, actorId: "leader-agent", owner: leaderRole, consumer: "requirements-agent" },
    { projectId, actorId: "leader-agent", owner: leaderRole, consumer: "requirements-agent" }];
  const brokenTask = reviewTaskId(projectId, devRole, due.reviewAtUtc);
  const created: string[] = [], errors: string[] = [];
  const pump = new TrialReviewPump({ canWrite: () => true, grants: async () => grants,
    principal: async value => ({ actorId: value.actorId, projectIds: [projectId, otherProject], permissions: ["task"] }),
    check: async (_principal, project) => { if (project === otherProject) throw new Error("the other project's check failed"); return check({ trialsDue: [due, otherDue] }); },
    taskExists: async (_principal, _project, taskId) => { if (taskId === brokenTask) throw new Error("the first trial's Task could not be read"); return created.includes(taskId); },
    createTask: async (_principal, value) => { created.push(value.taskId); return { status: "applied" }; },
    onError: error => errors.push((error as Error).message) }, 60_000);
  await pump.tick();
  assert.deepEqual(created, [reviewTaskId(projectId, leaderRole, otherDue.reviewAtUtc)], "the second trial of the listed project is reviewed");
  assert.deepEqual(errors, ["the other project's check failed", "the first trial's Task could not be read"]);
});

test("the review date in the title and body follows the daily window, with a visible UTC fallback", () => {
  const grant = { projectId, actorId: "reviewer", owner: leaderRole, consumer: "consumer" };
  const section = { enabled: true, projectIds: [projectId], reviewTasks: [grant] };
  const local = reviewTaskCommand(reviewGrants(section, "America/Los_Angeles")[0]!, due);
  const utc = reviewTaskCommand(reviewGrants(section)[0]!, due);
  assert.match(local.title, /（2026-11-22 到期）$/);
  assert.match(local.content, /回看日是 2026-11-22，/);
  assert.match(utc.title, /（2026-11-23 到期）（UTC）$/);
  assert.match(utc.content, /回看日是 2026-11-23，/);
  assert.equal(local.taskId, utc.taskId);
});

test("repeated refusals back off per trial up to one day and recover on the next eligible attempt", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const poll = 300_000;
  const grant = { projectId, actorId: "reviewer", owner: leaderRole, consumer: "consumer" };
  const first = reviewTaskId(projectId, due.roleId, due.reviewAtUtc);
  const other = { ...due, roleId: leaderRole };
  const attempts: number[] = [], created = new Set<string>();
  let trialsDue = [due], refuse = true;
  const pump = new TrialReviewPump({ canWrite: () => true, grants: async () => [grant], principal: async () => reviewer,
    check: async () => check({ trialsDue }), taskExists: async (_principal, _project, id) => created.has(id),
    createTask: async (_principal, cmd) => {
      if (cmd.taskId === first) {
        attempts.push(Date.now() / poll);
        if (refuse) return { status: "rejected" };
      }
      created.add(cmd.taskId);
      return { status: "applied" };
    } });
  await pump.tick();
  trialsDue = [due, other];
  for (let round = 1; round <= 798; round++) {
    t.mock.timers.tick(poll);
    await pump.tick();
    if (round === 1) assert.deepEqual([...created], [reviewTaskId(projectId, other.roleId, other.reviewAtUtc)]);
  }
  assert.deepEqual(attempts, [0, 2, 6, 14, 30, 62, 126, 254, 510, 798]);
  refuse = false;
  t.mock.timers.tick(288 * poll);
  await pump.tick();
  assert.ok(created.has(first));
  assert.equal(attempts.at(-1), 1086);
});

test("a corrected or re-enabled review grant discards the old refusal delay", async () => {
  const grant = { projectId, actorId: "reviewer", owner: leaderRole, consumer: "old" };
  let grants = [grant];
  const consumers: string[] = [];
  const pump = new TrialReviewPump({ canWrite: () => true, grants: async () => grants, principal: async () => reviewer,
    check: async () => blocked, taskExists: async () => false, createTask: async (_principal, cmd) => {
      consumers.push(cmd.consumer);
      return { status: "rejected" };
    } });
  await pump.tick();
  await pump.tick();
  grants = [{ ...grant, consumer: "new" }];
  await pump.tick();
  grants = [];
  await pump.tick();
  grants = [{ ...grant, consumer: "new" }];
  await pump.tick();
  assert.deepEqual(consumers, ["old", "new", "new"]);
});

test("the unconfigured review timer reads configuration once per round without database or creation calls", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let reads = 0;
  const calls: string[] = [];
  const pump = new TrialReviewPump({ canWrite: () => true, grants: async () => { reads++; return reviewGrants(undefined); },
    principal: async () => { calls.push("principal"); return reviewer; }, check: async () => { calls.push("check"); return blocked; },
    taskExists: async () => { calls.push("exists"); return false; }, createTask: async () => { calls.push("create"); return { status: "applied" }; } });
  try {
    pump.start();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
    t.mock.timers.tick(300_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 2);
    assert.deepEqual(calls, []);
  } finally { pump.stop(); }
});
