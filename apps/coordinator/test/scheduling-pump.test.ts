import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Occurrence, ScheduleDefinition, ScheduleStore } from "@evoloop/contracts/scheduling";
import { TaskTimingTickPartialError } from "@evoloop/adapter-postgres/task-timing";
import type { AuthConfig } from "../src/auth.js";
import { SchedulingPump, type ScheduleGrant, type TaskTimingGrant } from "../src/scheduling/pump.js";

const projectId = randomUUID(), scheduleId = randomUUID(), revisionId = randomUUID();
const at = "2026-10-20T10:00:00.000Z";
const grant: ScheduleGrant = { projectId, actorId: "scheduler-owner", scopeId: "scope:daily", roleId: "temporary-role" };
const credentials: AuthConfig = [{ token: "t".repeat(32), actorId: grant.actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }];
const definition: ScheduleDefinition = {
  projectId, id: scheduleId, version: 1, currentRevisionId: revisionId, state: "active",
  watermarkUtc: "2026-10-20T09:00:00.000Z",
  revision: { projectId, scheduleId, id: revisionId, version: 1, timezone: "UTC",
    rule: { kind: "once", atUtc: "2026-10-20T09:30:00.000Z" }, misfire: { kind: "latest" },
    overlap: "skip", template: { title: "Inspect", content: "# Check", acceptance: "Record", owner: "temporary-role" },
    authorization: { scopeId: grant.scopeId, roleId: grant.roleId, authorizedBy: grant.actorId, expiresAtUtc: null },
    actorId: grant.actorId, reason: "explicit scope", createdAtUtc: "2026-10-20T09:00:00.000Z" },
};

function fixture(taskTiming?: { tick(projectId: string, nowUtc: string, actorId: string, roleId: string, scopeId: string): Promise<{ created: boolean }[]> }) {
  let currentGrants: ScheduleGrant[] = [grant];
  let currentTimingGrants: TaskTimingGrant[] = [];
  let currentCredentials: AuthConfig = credentials;
  let enabled = true, writable = true, created = 0;
  let onList: (() => Promise<void>) | null = null;
  let onOverlap: (() => void) | null = null;
  const store: ScheduleStore = {
    create: async value => value,
    get: async () => definition,
    listActive: async () => { if (onList) await onList(); return [definition]; },
    revise: async value => value,
    materialize: async (_value, plannedAtUtc, observedAtUtc, state, reason): Promise<Occurrence> => {
      created++;
      return { projectId, scheduleId, revisionId, plannedAtUtc, observedAtUtc, state, taskId: state === "created" ? randomUUID() : null,
        operationId: randomUUID(), reason };
    },
    getOccurrence: async () => null,
    hasOpenOccurrence: async () => { onOverlap?.(); return false; },
    listQueued: async () => [],
    advanceWatermark: async () => undefined,
  };
  const pump = new SchedulingPump({ store, taskTiming, canWrite: () => writable, credentials: () => currentCredentials,
    grants: () => currentGrants, taskTimingGrants: () => currentTimingGrants,
    enabled: () => enabled, now: () => at, intervalMs: 60_000 });
  return { pump, get created() { return created; }, setGrants: (value: ScheduleGrant[]) => { currentGrants = value; },
    setTimingGrants: (value: TaskTimingGrant[]) => { currentTimingGrants = value; },
    setCredentials: (value: AuthConfig) => { currentCredentials = value; }, setEnabled: (value: boolean) => { enabled = value; },
    setWritable: (value: boolean) => { writable = value; }, setOnList: (value: (() => Promise<void>) | null) => { onList = value; },
    setOnOverlap: (value: (() => void) | null) => { onOverlap = value; } };
}

test("pump reports disabled, lease loss and revoked authority without producing tasks", async () => {
  const f = fixture();
  f.setEnabled(false);
  assert.equal((await f.pump.tickOnce()).state, "disabled");
  f.setEnabled(true); f.setWritable(false);
  assert.equal((await f.pump.tickOnce()).state, "unavailable");
  f.setWritable(true); f.setGrants([]);
  assert.equal((await f.pump.tickOnce()).state, "no-authority");
  f.setGrants([grant]); f.setCredentials([{ ...credentials[0]!, permissions: [], decisions: false }]);
  assert.equal((await f.pump.tickOnce()).state, "no-authority");
  assert.equal(f.created, 0);
});

test("pump prevents reentry and rechecks grants after asynchronous schedule reads", async () => {
  const f = fixture();
  let release!: () => void;
  f.setOnList(() => new Promise<void>(resolve => { release = resolve; }));
  const first = f.pump.tickOnce();
  assert.equal((await f.pump.tickOnce()).state, "busy");
  f.setGrants([]);
  release();
  assert.equal((await first).state, "completed");
  assert.equal(f.created, 0);
  assert.equal(f.pump.status().state, "idle");
});

test("revocation during due calculation fails visibly before reservation", async () => {
  const f = fixture();
  f.setOnOverlap(() => f.setGrants([]));
  await assert.rejects(f.pump.tickOnce(), /authority or coordinator lease was withdrawn/);
  assert.equal(f.created, 0);
  assert.equal(f.pump.status().state, "error");
  assert.match(f.pump.status().lastError ?? "", /withdrawn/);
});

test("start ticks immediately and stop prevents later work", async () => {
  const f = fixture();
  assert.equal((await f.pump.start()).state, "completed");
  assert.equal(f.created, 1);
  await f.pump.stop();
  assert.equal((await f.pump.tickOnce()).state, "stopped");
  assert.equal(f.created, 1);
});

test("a failed first tick is reported but the timer still runs, so the next tick recovers without a restart", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = fixture();
  let failing = true;
  f.setOnList(async () => { if (failing) throw new Error("Cannot access 'lineRecipient' before initialization"); });
  await assert.rejects(f.pump.start(), /before initialization/);
  assert.equal(f.pump.status().state, "error");
  assert.equal(f.created, 0);
  await assert.rejects(f.pump.start(), /already started/);
  failing = false;
  t.mock.timers.tick(60_000);
  for (let i = 0; i < 50 && f.pump.status().state !== "idle"; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.pump.status().state, "idle");
  assert.equal(f.pump.status().lastError, null);
  assert.equal(f.created, 1);
  await f.pump.stop();
  t.mock.timers.tick(60_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.created, 1);
});

test("a failed first tick keeps retrying on the timer while the cause lasts", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const errors: unknown[] = [];
  let ticks = 0;
  const pump = new SchedulingPump({ store: {
      create: async value => value, get: async () => definition,
      listActive: async () => { ticks++; throw new Error("still unavailable"); },
      revise: async value => value,
      materialize: async () => { throw new Error("must not materialize"); },
      getOccurrence: async () => null, hasOpenOccurrence: async () => false, listQueued: async () => [], advanceWatermark: async () => undefined },
    canWrite: () => true, credentials: () => credentials, grants: () => [grant], enabled: () => true, now: () => at, intervalMs: 60_000,
    onError: error => errors.push(error) });
  await assert.rejects(pump.start(), /still unavailable/);
  for (let round = 0; round < 3; round++) {
    t.mock.timers.tick(60_000);
    for (let i = 0; i < 20 && errors.length < round + 1; i++) await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(ticks, 4);
  assert.equal(errors.length, 3);
  assert.equal(pump.status().state, "error");
  await pump.stop();
});

test("Task copies receive the exact current scheduling grant scope", async () => {
  const received: string[] = [];
  const f = fixture({ tick: async (project, now, actor, role, scope) => {
    assert.deepEqual([project, now, actor, role], [projectId, at, grant.actorId, grant.roleId]);
    received.push(scope);
    return [{ created: true }];
  } });
  assert.equal((await f.pump.tickOnce()).state, "completed");
  assert.deepEqual(received, [grant.scopeId]);
  assert.equal(f.pump.status().lastCreated, 2);
});

test("Role timing capability works for new Task IDs without authorizing legacy Schedules", async () => {
  const received: string[] = [];
  const f = fixture({tick: async (project, now, actor, role, scope) => {
    received.push(scope);
    assert.deepEqual([project,now,actor,role],[projectId,at,grant.actorId,grant.roleId]);
    return [{created:true}];
  }});
  f.setGrants([]);
  f.setTimingGrants([{projectId,actorId:grant.actorId,roleId:grant.roleId}]);
  f.setCredentials([{...credentials[0]!,permissions:["task","document","session","management"],decisions:true}]);
  assert.equal((await f.pump.tickOnce()).state,"completed");
  assert.deepEqual(received,["task-timing:*"]);
  assert.equal(f.created,0);
  f.setCredentials([]);
  assert.equal((await f.pump.tickOnce()).state,"no-authority");
  f.setCredentials([{...credentials[0]!,permissions:["task","document","session"],decisions:false}]);
  assert.equal((await f.pump.tickOnce()).state,"no-authority");
  f.setCredentials([{...credentials[0]!,permissions:["task","document","session","management"],decisions:true}]);
  f.setTimingGrants([{projectId:randomUUID(),actorId:grant.actorId,roleId:grant.roleId}]);
  assert.equal((await f.pump.tickOnce()).state,"no-authority");
  f.setTimingGrants([]);
  assert.equal((await f.pump.tickOnce()).state,"no-authority");
});

/** Two grants, each with its own schedules; `fails` says for which of them no Task can be made, as when its Role is on its way out. */
function several(options: { fails?: string[]; withdrawn?: boolean; dispatch?: (scopes: string[]) => Promise<void>; timing?: (scopeId: string) => Promise<{ created: boolean }[]>; daily?: (scopeId: string) => Promise<void> } = {}) {
  const scopes = ["scope:first", "scope:second"]; let grants = scopes.map(scopeId => ({ ...grant, scopeId }));
  const schedules = scopes.flatMap(scopeId => ["one", "two"].map((name): ScheduleDefinition => { const id = randomUUID(); return { ...definition, id,
    revision: { ...definition.revision, scheduleId: id, template: { ...definition.revision.template, title: `${scopeId}/${name}` }, authorization: { ...definition.revision.authorization, scopeId } } }; }));
  const titleOf = (id: string) => schedules.find(item => item.id === id)!.revision.template.title;
  const made: string[] = [], dispatched: string[][] = [];
  const store: ScheduleStore = { create: async value => value, revise: async value => value, get: async (_project, id) => schedules.find(item => item.id === id)!, listActive: async () => { if (options.withdrawn) { grants = []; throw new Error("the list cannot be read"); } return schedules; },
    materialize: async (value, plannedAtUtc, observedAtUtc, state, reason): Promise<Occurrence> => {
      const title = titleOf(value.id); if (options.fails?.includes(title)) throw new Error(`no Task for ${title}`);
      made.push(title); return { projectId, scheduleId: value.id, revisionId, plannedAtUtc, observedAtUtc, state, taskId: randomUUID(), operationId: randomUUID(), reason }; },
    getOccurrence: async () => null, hasOpenOccurrence: async () => false, listQueued: async () => [], advanceWatermark: async () => undefined };
  const pump = new SchedulingPump({ store, canWrite: () => true, credentials: () => credentials, grants: () => grants, enabled: () => true, now: () => at,
    directDispatch: { process: async () => { dispatched.push([...made]); await options.dispatch?.(made); } },
    ...options.timing ? { taskTiming: { tick: async (_project, _now, _actor, _role, scopeId) => options.timing!(scopeId) } } : {},
    ...options.daily ? { dispatchDailyTasks: async (_project, _principal, _role, scopeId) => options.daily!(scopeId) } : {} });
  return { pump, made, dispatched };
}

test("a schedule that fails holds up neither what its own grant made, nor the grants after it; the round still ends as an error that says so", async () => {
  const asked: string[] = [];
  const f = several({ fails: ["scope:first/one"], timing: async scopeId => { asked.push(scopeId); return [{ created: true }]; } });
  await assert.rejects(f.pump.tickOnce(), /no Task for scope:first\/one/);
  assert.deepEqual(f.made, ["scope:first/two", "scope:second/one", "scope:second/two"]);
  assert.deepEqual(f.dispatched, [["scope:first/two"], f.made], "each grant's round goes on to the lines, with what was made");
  assert.deepEqual(asked, ["scope:first", "scope:second"]);
  const status = f.pump.status();
  assert.deepEqual([status.state, status.lastTickAt, status.lastCreated], ["error", at, 5], "three Tasks of schedules and two copies were made");
  assert.match(status.lastError!, /no Task for scope:first\/one/); assert.doesNotMatch(status.lastError!, /errors in this round/);
});

test("the first of several errors is told, with how many there were, and none of them is lost", async () => {
  const f = several({ fails: ["scope:first/one", "scope:second/two"], dispatch: async made => { if (made.length === 1) throw new Error("no line to put it in"); },
    timing: async scopeId => { throw scopeId === "scope:first" ? new TaskTimingTickPartialError([{ seriesId: "s", taskId: "t", plannedAtUtc: at, created: true }], [{ seriesId: "x", reason: "y" }]) : new Error("no copies"); },
    daily: async scopeId => { if (scopeId === "scope:first") throw new Error("no daily line"); } });
  const thrown = await f.pump.tickOnce().then(() => null, error => error as AggregateError);
  assert.ok(thrown instanceof AggregateError);
  const said = thrown.errors.map(error => (error as Error).message);
  assert.equal(said.length, 6);
  for (const [index, words] of [/scope:first\/one/, /no line to put it in/, /1 Task timing series/, /no daily line/, /scope:second\/two/, /no copies/].entries()) assert.match(said[index]!, words);
  const status = f.pump.status();
  assert.equal(status.state, "error"); assert.equal(status.lastError, `6 errors in this round, the first: ${said[0]}`); assert.equal(thrown.message, status.lastError);
  assert.equal(status.lastCreated, 3, "two Tasks of schedules, and the copy made before its own round failed");
});

test("a grant that is withdrawn in the middle does nothing more, whatever failed before", async () => {
  const f = several({ withdrawn: true, timing: async () => { throw new Error("must not be asked"); } });
  await assert.rejects(f.pump.tickOnce(), /the list cannot be read/);
  assert.deepEqual([f.made, f.dispatched], [[], []]); assert.doesNotMatch(f.pump.status().lastError!, /errors in this round/, "nothing after it was asked any more");
});

test("a daily-copy grant whose turn comes while the grants cannot be read does not hold up the next one", async () => {
  const roles = ["role:first", "role:second"], copied: string[] = []; let reads = 0;
  const pump = new SchedulingPump({ store: {} as ScheduleStore, canWrite: () => true, credentials: () => credentials, grants: () => [], enabled: () => true, now: () => at,
    taskTimingGrants: () => { if (++reads === 2) throw new Error("the file cannot be read"); return roles.map(roleId => ({ projectId, actorId: grant.actorId, roleId })); },
    taskTiming: { tick: async (_project, _now, _actor, roleId) => { copied.push(roleId); return [{ created: true }]; } } });
  await assert.rejects(pump.tickOnce(), /the file cannot be read/);
  assert.deepEqual([copied, pump.status().state, pump.status().lastCreated], [["role:second"], "error", 1]);
});

test("copies that fail as the write lease is lost are not sent on to a line", async () => {
  let writable = true; const sent: string[] = [];
  const pump = new SchedulingPump({ store: {} as ScheduleStore, canWrite: () => writable, credentials: () => credentials, grants: () => [], enabled: () => true, now: () => at,
    taskTimingGrants: () => [{ projectId, actorId: grant.actorId, roleId: grant.roleId }], taskTiming: { tick: async () => { writable = false; throw new Error("the lease is gone"); } },
    dispatchDailyTasks: async () => { sent.push("sent"); } });
  await assert.rejects(pump.tickOnce(), /the lease is gone/); assert.deepEqual(sent, []);
});
