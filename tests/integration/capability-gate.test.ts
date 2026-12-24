// Dedicated PostgreSQL only. Work is not given to somebody who was seen to lack what it needs (DEC-075): the real commands, Session line and trial
// service; only the engine is played (capability-fixture.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { SessionLinePump } from "../../apps/coordinator/src/session-line/pump.js";
import { capabilityProject, played, refusal } from "./capability-fixture.js";

const all = ["edit-code", "run-commands", "see-images", "open-pages", "ask-in-turn"] as const;
async function gated(t: TestContext) {
  const made = await capabilityProject(t), { p, world, service } = made;
  const actorOf = new Map(Object.entries(p.sessions).map(([name, id]) => [id, p.actors[name]!.actorId]));
  const pump = new SessionLinePump({ workflow: p.workflow, credentials: async () => [p.lineDispatcher], enabled: async () => true, canWrite: () => true, pollIntervalMs: 1000,
    onError: error => { throw error; }, recipientActorId: async (_project, sessionId) => actorOf.get(sessionId) ?? null, retryBackoffMs: () => 0, now: () => Date.now() + world.later * 60_000,
    capability: (projectId, sessionId, taskId, actorId) => service.verdict(projectId, { sessionId, taskId }, actorId, true) });
  // A Session that runs on a model of its own, which sees no pictures.
  const blind = p.sessions.check!, seeing = p.sessions.impl!;
  world.models[blind] = "text-only";
  world.engine = ask => played(ask.cwd, ask.prompt, ask.reply, ask.model === "text-only" ? ["edit-code", "run-commands"] : all);
  const version = async (taskId: string) => (await p.task(taskId)).version;
  const append = async (sessionId: string, taskId: string) => ({ type: "line.append", sessionId, taskId, expectedTaskVersion: await version(taskId), reason: "Line" });
  const entry = async (taskId: string) => (await p.pool.query("SELECT * FROM session_line_entry WHERE task_id=$1 ORDER BY appended_at DESC LIMIT 1", [taskId])).rows[0];
  const runs = async (taskId: string) => p.workflow.listRuntimeRuns(p.owner, p.projectId, taskId);
  /** A round of the line, then the trials it asked for. */
  const round = async () => { await pump.tick(); await service.tick(); };
  const messages = async () => (await p.pool.query("SELECT count(*)::int AS n FROM session_message")).rows[0].n as number;
  return { ...made, pump, blind, seeing, version, append, entry, runs, round, messages };
}
const line = (g: Awaited<ReturnType<typeof gated>>) => g.p.lineDispatcher;

test("the same Task that needs pictures is refused for one Session and started in another", async t => {
  const g = await gated(t), { p, service, blind, seeing } = g;
  await g.attempt({ sessionId: blind }, ["see-images"]);
  const taskId = await p.createTask({ needs: ["see-images"] });
  const refused = await p.refuse(await g.append(blind, taskId), line(g));
  assert.equal(refused.code, "CAPABILITY_LACKING");
  for (const part of [/缺能力，不派：看图/, /1 把缺的补上/, /2 换一个/, /3 /, /4 先不派/, /evoloop capability try/]) assert.match(refused.message, part);
  const assign = async (sessionId: string) => ({ type: "task.assignment.set", taskId, expectedTaskVersion: await g.version(taskId), target: { kind: "owned", sessionId },
    recipientActorId: p.actors[sessionId === blind ? "check" : "impl"]!.actorId, expectedVersion: 0, reason: "Direct" });
  assert.equal((await p.refuse(await assign(blind))).code, "CAPABILITY_LACKING");

  const team = (await p.pool.query("SELECT max(version)::int AS v FROM team_revision")).rows[0].v;
  assert.equal((await p.refuse({ type: "team.dispatch", taskId, expectedTaskVersion: await g.version(taskId), expectedTeamVersion: team, to: "check", reason: "Look" })).code, "CAPABILITY_LACKING");

  // Not tried yet: it may join the line, but is not given out directly. The refusal names what to do and is not kept against the operation.
  const direct = { ...await assign(seeing), operationId: randomUUID() }, untried = await p.refuse(direct);
  assert.equal(untried.code, "CAPABILITY_UNTRIED");
  assert.match(untried.message, new RegExp(`看图还没试过.*capability try --project ${p.projectId} --session ${seeing} --task ${taskId}`));
  assert.equal((await service.list(p.owner, p.projectId, null, 10)).length, 1, "being refused starts no trial");

  await p.apply(await g.append(seeing, taskId), line(g));
  const before = await g.messages();
  await g.pump.tick();
  assert.deepEqual([(await g.entry(taskId)).state, await g.messages()], ["queued", before], "its turn came: it is tried first, and the Session is asked nothing");
  await service.tick();
  const [trial] = await service.list(p.owner, p.projectId, null, 1);
  assert.deepEqual([trial!.source, trial!.capabilities, trial!.results[0]!.outcome], ["dispatch", ["see-images"], "has"]);
  await g.pump.tick(); await g.pump.tick();
  await p.settleMessages(seeing);
  const assignment = (await p.workflow.getTaskAssignment(p.owner, p.projectId, taskId))!;
  await p.apply({ type: "task.assignment.acknowledge", taskId, expectedVersion: assignment.version, expectedTaskVersion: await g.version(taskId), evidence: "Read it",
    verdict: "confirm", plan: "Look at the picture", expectedRevisionId: (await p.task(taskId)).currentRevisionId }, p.actors.impl);
  for (let i = 0; i < 4; i++) await g.pump.tick();
  assert.equal((await g.runs(taskId)).length, 1);
  assert.equal((await g.entry(taskId)).state, "started");
  const view = await service.view(p.owner, p.projectId, { taskId });
  assert.deepEqual([view.target.sessionId, view.missing, view.open], [seeing, [], []], "asked by the Task alone: whoever has it");

  // Settled now, so the direct way is open for another such Task; the operation refused before was not used up.
  const next = await p.createTask({ needs: ["see-images"] });
  await p.apply({ ...direct, taskId: next, expectedTaskVersion: await g.version(next) });
});

test("work in a line whose Session turns out to lack something stops before the Session hears of it, and the work behind it goes on", async t => {
  const g = await gated(t), { p, service, blind } = g;
  const pictures = await p.createTask({ needs: ["see-images"] }), plain = await p.createTask();
  await p.apply(await g.append(blind, pictures), line(g));
  await p.apply(await g.append(blind, plain), line(g));
  const before = await g.messages();
  await g.round();
  await g.pump.tick();
  const stopped = await g.entry(pictures);
  assert.deepEqual([stopped.state, await g.messages()], ["suspended", before]);
  assert.match(stopped.suspend_reason, /^CAPABILITY_LACKING: 缺能力，不派：看图（换了一题，两次都没做成/);
  assert.equal((await p.pool.query("SELECT count(*)::int AS n FROM leader_result_notice WHERE task_id=$1 AND kind='line_entry_suspended'", [pictures])).rows[0].n, 1, "the Leader hears of it");
  await g.pump.tick();
  assert.equal((await g.entry(plain)).state, "starting", "what needs nothing is not held up");
  assert.equal((await service.list(p.owner, p.projectId, null, 10)).length, 1, "and was not tried for");

  // Put right and found by hand, then the Leader lets it go on.
  g.world.engine = ask => played(ask.cwd, ask.prompt, ask.reply, all);
  await g.attempt({ sessionId: blind }, ["see-images"]);
  await p.apply({ type: "line.remove", entryId: (await g.entry(plain)).entry_id, expectedVersion: (await g.entry(plain)).version, reason: "Make room" }, line(g));
  await p.apply({ type: "line.resume", entryId: stopped.entry_id, expectedVersion: stopped.version, reason: "It sees now" }, line(g));
  await g.pump.tick();
  assert.equal((await g.entry(pictures)).state, "starting");
});

test("an engine's \"lacks\" may be another model's answer: it counts for a while, is tried again by itself, and the work comes back", async t => {
  const g = await gated(t), { p, world, service, seeing } = g, works = world.engine;
  const taskId = await p.createTask({ needs: ["see-images"] });
  await p.apply(await g.append(seeing, taskId), line(g));
  world.engine = ask => played(ask.cwd, ask.prompt, ask.reply, ["edit-code", "run-commands"]); // the gateway's stand-in; nothing tells it apart
  await g.round(); await g.pump.tick();
  const stopped = await g.entry(taskId), tried = async () => (await service.list(p.owner, p.projectId, null, 100)).length;
  assert.equal(stopped.state, "suspended");
  assert.match(stopped.suspend_reason, /也可能是网关临时换了模型，这个“没有”只算到北京时间 \d\d-\d\d \d\d:\d\d，过后自动再试/);
  assert.match(stopped.suspend_reason, /“有”也可能是网关换上的替身模型试出来的/, "and what a \"has\" does not say");
  world.later = 50;
  await g.round();
  assert.deepEqual([await tried(), (await g.entry(taskId)).state], [1, "suspended"], "it still counts");
  const until = (await service.view(p.owner, p.projectId, { taskId })).items[2]!.result!.countsUntil!;
  assert.ok(Math.abs(Date.parse(until) - Date.now() - 3_600_000) < 60_000);

  // Still the other model: found again by itself, so it counts longer, 3 hours and from the third time on a day. The Leader is not told again.
  for (const [minutes, count] of [[12, 2], [170, 2], [15, 3], [1430, 3], [15, 4], [1430, 4]] as const) {
    world.later += minutes;
    await g.round(); await g.round();
    assert.equal(await tried(), count, `after another ${minutes} minutes`);
  }
  assert.equal((await p.pool.query("SELECT count(*)::int AS n FROM leader_result_notice WHERE task_id=$1 AND kind='line_entry_suspended'", [taskId])).rows[0].n, 1);

  // The quota is back, and with it the model that was asked for.
  world.engine = works;
  world.later += 15;
  await g.round();
  assert.equal((await service.view(p.owner, p.projectId, { taskId })).items[2]!.state, "has");
  world.later += 2;
  await g.pump.tick(); await g.pump.tick();
  assert.equal((await g.entry(taskId)).state, "starting", "nobody had to put it back");
});

test("given out directly after a \"lacks\" stopped counting: tried again at once, then it goes; what the setup says stays", async t => {
  const g = await gated(t), { p, world, service, seeing } = g, works = world.engine;
  world.engine = ask => played(ask.cwd, ask.prompt, ask.reply, []);
  await g.attempt({ sessionId: seeing }, ["see-images"]);
  const taskId = await p.createTask({ needs: ["see-images"] });
  const direct = { type: "task.assignment.set", operationId: randomUUID(), taskId, expectedTaskVersion: 1, target: { kind: "owned", sessionId: seeing }, recipientActorId: p.actors.impl!.actorId, expectedVersion: 0, reason: "Direct" };
  assert.equal((await p.refuse(direct)).code, "CAPABILITY_LACKING");
  world.engine = works; world.later = 61;
  assert.equal((await service.view(p.owner, p.projectId, { taskId, sessionId: seeing })).items[2]!.state, "untried");
  const refused = await p.refuse(direct);
  assert.deepEqual([refused.code, /不再算数，正在再试/.test(refused.message)], ["CAPABILITY_UNTRIED", true]);
  await service.tick();
  await p.apply(direct);

  // Could not be tried again: that waits like anything that cannot be tried, and does not ask on every look.
  world.engine = ask => played(ask.cwd, ask.prompt, ask.reply, []);
  await g.attempt({ sessionId: seeing }, ["run-commands"]);
  world.engine = async () => refusal("rate_limited"); world.later = 130;
  const next = await p.createTask({ needs: ["run-commands"] }), asked = world.asked, again = { ...direct, operationId: randomUUID(), taskId: next };
  for (let i = 0; i < 3; i++) { assert.equal((await p.refuse(again)).code, "CAPABILITY_UNTRIED"); await service.tick(); }
  assert.equal(world.asked, asked + 1);

  world.setup = { hash: "bare", browserSkill: false, askInTurn: false };
  await g.attempt({ sessionId: seeing }, ["open-pages"]);
  world.later += 100_000;
  const pages = (await service.view(p.owner, p.projectId, { sessionId: seeing })).items[3]!;
  assert.deepEqual([pages.state, pages.result!.countsUntil], ["lacks", null], "no engine said so: it holds until the setup changes");
});

test("what stopped for a missing ability comes back when the Task no longer asks for it", async t => {
  const g = await gated(t), { p, world, blind } = g;
  const taskId = await p.createTask({ needs: ["see-images"] });
  await p.apply(await g.append(blind, taskId), line(g));
  await g.round(); await g.pump.tick();
  assert.equal((await g.entry(taskId)).state, "suspended");
  await p.apply({ type: "task.update", taskId, expectedVersion: await g.version(taskId), title: "Change", content: "Make the fixed change.", acceptance: "1. The change works well.", owner: p.roleId, needs: null, reason: "No pictures" });
  world.later = 2;
  await g.pump.tick(); await g.pump.tick();
  assert.equal((await g.entry(taskId)).state, "starting");
});

test("what cannot be tried just now waits 10, 30 minutes, then a day, lets the work behind it go first, and is told to the Leader once", async t => {
  const g = await gated(t), { p, world, service, seeing, blind } = g, works = world.engine;
  world.engine = async () => refusal("rate_limited");
  const waits = await p.createTask({ needs: ["see-images"] }), other = await p.createTask({ needs: ["see-images"] }), plain = await p.createTask();
  await p.apply(await g.append(seeing, waits), line(g));
  await p.apply(await g.append(blind, other), line(g));
  const tried = async () => (await service.list(p.owner, p.projectId, null, 100)).filter(trial => trial.model === null).length;
  await g.round();
  assert.equal(await tried(), 1);
  for (const [minutes, count] of [[9, 1], [2, 2], [28, 2], [3, 3], [1430, 3], [15, 4], [1430, 4], [15, 5]] as const) {
    world.later += minutes;
    await g.round(); await g.round();
    assert.equal(await tried(), count, `after another ${minutes} minutes`);
  }
  assert.deepEqual([(await g.entry(waits)).state, (await g.entry(other)).state], ["queued", "queued"], "nothing was called missing");
  assert.equal(world.told.length, 1, "two Tasks, two Sessions, many tries: one message");
  assert.match(world.told[0]!.words, /codex 连着 3 次没试成：引擎正在限流/);
  world.leader = "next";
  await g.round(); await g.round();
  assert.deepEqual(world.told.map(item => item.to), ["leader", "next"], "whoever takes over while it lasts hears of it too, once");
  const view = await service.view(p.owner, p.projectId, { taskId: waits });
  assert.deepEqual([view.items[2]!.state, view.items[2]!.result!.code, view.retry!.failures, view.waysOut], ["unsure", "RATE_LIMITED", 5, []]);

  await p.apply(await g.append(seeing, plain), line(g));
  await g.round();
  assert.deepEqual([(await g.entry(plain)).state, (await g.entry(waits)).state], ["starting", "queued"], "what needs nothing goes first, the other keeps its place");
  await p.apply({ type: "line.remove", entryId: (await g.entry(plain)).entry_id, expectedVersion: (await g.entry(plain)).version, reason: "Make room" }, line(g));
  world.engine = works;
  world.later += 61;
  await g.round();
  assert.equal(await tried(), 5, "by itself only once a day");
  await g.attempt({ sessionId: seeing }, ["see-images"]);
  assert.equal(await tried(), 6, "by hand at once");
  assert.equal((await service.view(p.owner, p.projectId, { sessionId: seeing, taskId: waits })).items[2]!.state, "has");
});

test("only an entry that waits to be tried again is passed over", async t => {
  const g = await gated(t), { p, seeing } = g;
  const first = await p.createTask({ needs: ["see-images"] }), second = await p.createTask();
  await p.apply(await g.append(seeing, first), line(g));
  await p.apply(await g.append(seeing, second), line(g));
  const ids = Object.fromEntries(["assignOperationId", "startOperationId", "reassignOperationId", "reserveOperationId", "messageId"].map(name => [name, randomUUID()]));
  const begin = async () => ({ type: "line.begin", entryId: (await g.entry(second)).entry_id, expectedVersion: 1, ...ids });
  assert.equal((await p.refuse(await begin(), line(g))).code, "NOT_AT_HEAD", "never tried is not a reason to pass it over");
  g.world.engine = async () => refusal("connection_lost");
  await g.attempt({ sessionId: seeing }, ["see-images"]);
  await p.apply(await begin(), line(g));
});

test("a spent quota or a lost login is tried again at once when the engine works again, not after the hour", async t => {
  const g = await gated(t), { p, world, service, seeing } = g, works = world.engine;
  const taskId = await p.createTask({ needs: ["see-images"] });
  await p.apply(await g.append(seeing, taskId), line(g));
  world.engine = async () => refusal("quota_exhausted");
  await g.round(); await g.round(); await g.round();
  const count = async () => (await service.list(p.owner, p.projectId, null, 100)).length;
  assert.equal(await count(), 1);
  const holdId = randomUUID();
  await p.pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted',$3,'spent',1,now())`, [p.projectId, holdId, seeing]);
  world.later = 30;
  await g.round();
  assert.equal(await count(), 2, "due, so it was asked for");
  assert.match((await service.list(p.owner, p.projectId, null, 1))[0]!.waitingFor!, /额度或登录/, "but nothing is spent while the engine is paused");
  world.engine = works; world.later = 0;
  await p.pool.query("UPDATE runtime_provider_hold SET state='released',version=2,released_at=now(),released_by='owner',release_reason='ok' WHERE hold_id=$1", [holdId]);
  await g.round();
  assert.equal((await service.view(p.owner, p.projectId, { taskId })).items[2]!.state, "has");

  // Without a pause: a Turn that ended well on the same engine says as much.
  const later = await p.createTask({ needs: ["run-commands"] });
  await p.apply({ type: "line.remove", entryId: (await g.entry(taskId)).entry_id, expectedVersion: (await g.entry(taskId)).version, reason: "Make room" }, line(g));
  await p.apply(await g.append(seeing, later), line(g));
  world.engine = async () => refusal("authentication_failed");
  await g.round(); await g.round();
  const before = await count();
  world.engine = works;
  await g.round();
  assert.equal(await count(), before);
  await p.firstDelivery(await p.createTask(), "architecture");
  await g.round();
  assert.equal((await service.view(p.owner, p.projectId, { taskId: later })).items[1]!.state, "has");
});

test("a try that keeps failing although Turns end well is not repeated after each of them; a lifted pause still brings one at once", async t => {
  const g = await gated(t), { p, world, service, seeing } = g;
  await p.apply(await g.append(seeing, await p.createTask({ needs: ["see-images"] })), line(g));
  world.engine = async () => refusal("quota_exhausted");
  const count = async () => (await service.list(p.owner, p.projectId, null, 100)).length;
  await g.round();
  for (const tries of [2, 3]) {
    await p.firstDelivery(await p.createTask(), "architecture");
    await g.round(); await g.round();
    assert.equal(await count(), tries, "a Turn that ended well is a reason to try");
  }
  await p.firstDelivery(await p.createTask(), "architecture");
  await g.round(); await g.round();
  assert.equal(await count(), 3, "but it was no help the last time");
  const holdId = randomUUID();
  await p.pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted',$3,'spent',1,now())`, [p.projectId, holdId, seeing]);
  await p.pool.query("UPDATE runtime_provider_hold SET state='released',version=2,released_at=now(),released_by='owner',release_reason='ok' WHERE hold_id=$1", [holdId]);
  await g.round(); await g.round();
  assert.equal(await count(), 4);
});

test("work that already began steps aside when the engine changed and cannot be tried, and comes back by itself", async t => {
  const g = await gated(t), { p, world, seeing } = g, works = world.engine;
  const taskId = await p.createTask({ needs: ["see-images"] }), plain = await p.createTask();
  await p.apply(await g.append(seeing, taskId), line(g));
  await p.apply(await g.append(seeing, plain), line(g));
  world.models[seeing] = "of-its-own"; // the starting entry is looked at again, for a key of its own
  await g.round();
  await g.pump.tick();
  const begun = await g.entry(taskId);
  assert.deepEqual([begun.state, begun.step], ["starting", "assign"]);
  world.engineVersion = "codex-cli 2.0.0";
  world.engine = async () => refusal("rate_limited");
  await g.pump.tick();
  assert.equal((await g.entry(taskId)).state, "starting", "it is being tried, so it is waited for");
  await g.service.tick();
  await g.pump.tick();
  const aside = await g.entry(taskId);
  assert.equal(aside.state, "suspended");
  assert.match(aside.suspend_reason, /^CAPABILITY_UNTRIED: 看图暂时试不了：引擎正在限流/);
  await g.pump.tick();
  assert.equal((await g.entry(plain)).state, "starting", "what is behind it goes on");
  await p.apply({ type: "line.remove", entryId: (await g.entry(plain)).entry_id, expectedVersion: (await g.entry(plain)).version, reason: "Make room" }, line(g));
  world.engine = works;
  world.later = 11;
  await g.round();
  world.later += 2;
  await g.pump.tick(); await g.pump.tick();
  assert.equal((await g.entry(taskId)).state, "starting");
});

test("an engine whose version cannot be read is told to the Leader once after ten minutes, and again only when it happens again", async t => {
  const g = await gated(t), { p, world, seeing } = g, version = world.engineVersion;
  await p.apply(await g.append(seeing, await p.createTask({ needs: ["see-images"] })), line(g));
  world.engineVersion = null as never;
  const wait = async (minutes: number) => { for (let i = 0; i < minutes; i++) { world.later++; await g.pump.tick(); } };
  await g.pump.tick();
  await wait(9);
  assert.equal(world.told.length, 0);
  await wait(30);
  assert.equal(world.told.length, 1);
  assert.match(world.told[0]!.words, /codex 的版本已经 10 分钟读不到/);
  world.engineVersion = version; world.paused = "实例停着";
  await g.pump.tick();
  world.engineVersion = null as never;
  await wait(12);
  assert.equal(world.told.length, 2);
});

test("an old Session whose Role is no Role of the project holds nothing up", async t => {
  const g = await gated(t), { p, service, seeing } = g, old = randomUUID();
  await p.pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    SELECT project_id,$2,'old-seat',cwd,authorization_scope,sandbox,approval_policy,'ready',1,$3,$3,$4,actor_id,now(),now() FROM runtime_session WHERE session_id=$1`, [seeing, old, `thread-${old}`, randomUUID()]);
  const taskId = await p.createTask(), needs = await p.createTask({ needs: ["see-images"] });
  // Today no command writes such an owner; Tasks from before Roles had numbers carry one.
  for (const table of ["task", "task_revision"]) {
    await p.pool.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    await p.pool.query(`UPDATE ${table} SET owner='old-seat' WHERE task_id=ANY($1)`, [[taskId, needs]]);
    await p.pool.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
  assert.equal(await service.verdict(p.projectId, { sessionId: old, taskId }, "owner", true), null);
  assert.equal(await service.verdict(p.projectId, { sessionId: old, taskId: needs }, "owner", true), null, "nobody there can be tried");
  await p.apply(await g.append(old, taskId), line(g));
  await g.pump.tick();
  assert.equal((await g.entry(taskId)).state, "starting");
});

test("while the instance is paused nothing is tried; started work goes on; a change in between is tried again before the Session gets the work", async t => {
  const g = await gated(t), { p, world, service, seeing } = g;
  world.paused = "实例停着";
  const taskId = await p.createTask({ needs: ["see-images"] });
  await p.apply(await g.append(seeing, taskId), line(g));
  const before = await g.messages();
  for (let i = 0; i < 3; i++) await g.round();
  assert.deepEqual([world.asked, (await g.entry(taskId)).state, await g.messages()], [0, "queued", before]);
  assert.equal((await service.view(p.owner, p.projectId, { taskId })).trial!.waitingFor, "实例停着");
  world.paused = null;
  await g.round(); await g.pump.tick(); await g.pump.tick();
  await p.settleMessages(seeing);
  const assignment = (await p.workflow.getTaskAssignment(p.owner, p.projectId, taskId))!;
  await p.apply({ type: "task.assignment.acknowledge", taskId, expectedVersion: assignment.version, expectedTaskVersion: await g.version(taskId), evidence: "Read it",
    verdict: "confirm", plan: "Look", expectedRevisionId: (await p.task(taskId)).currentRevisionId }, p.actors.impl);
  await g.pump.tick(); // confirmed: the next step starts the Task
  world.instanceVersion = "b".repeat(40);
  await g.pump.tick();
  assert.deepEqual([(await g.entry(taskId)).state, (await p.task(taskId)).state], ["starting", "todo"]);
  await service.tick();
  for (let i = 0; i < 3; i++) await g.pump.tick();
  const [run] = await g.runs(taskId);
  assert.ok(run);
  // It runs already: a new version, or seeing nothing any more, does not take it away.
  world.instanceVersion = "c".repeat(40);
  await p.finishRun(run.id);
  await g.pump.tick();
  assert.ok((await g.entry(taskId)).run_ended_at);
});

test("a Task and a Role that write nothing are given out as before, and nothing is tried", async t => {
  const g = await gated(t), { p, world, service } = g;
  world.engineVersion = null as never; // not even readable
  await p.firstDelivery(await p.createTask(), "impl");
  assert.deepEqual([world.asked, await service.list(p.owner, p.projectId, null, 10)], [0, []]);
  // Something is needed and the engine cannot be asked: not given out directly, and not called missing.
  const taskId = await p.createTask({ needs: ["run-commands"] });
  const refused = await p.refuse({ type: "task.start", taskId, expectedVersion: 1, reason: "Start" });
  assert.equal(refused.code, "CAPABILITY_UNTRIED");
  assert.match(refused.message, /不知道有没有/);
});
