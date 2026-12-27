// What a squad's leader may decide (组长), against the real store and the real rule for who may hand out work. The leader's identity never has `decisions`.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type { Principal } from "@evoloop/contracts";
import { teamSchema } from "@evoloop/contracts/team-spec";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { createCommunicationAuthority } from "../../../apps/coordinator/src/session-messages/communication.ts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Squad leader test requires a dedicated evoloop_*_test database");
const schema = `el_squad_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const p = randomUUID();
const principal = (actorId: string, more: Partial<Principal> = {}): Principal => ({ actorId, projectIds: [p], permissions: ["task", "document", "session", "management"], ...more });
const boss = principal("boss", { decisions: true });
// Two squads, somebody in none, and a Role (`mixed`) that has members in both squads.
const roles = { boss: randomUUID(), arch: randomUUID(), dev: randomUUID(), mixed: randomUUID(), product: randomUUID(), ops: randomUUID() };
const people = { boss: "boss", arch: "arch", dev: "dev", dev2: "mixed", product: "product", writer: "mixed", ops: "ops" } as const;
type Name = keyof typeof people;
const names = Object.keys(people) as Name[];
const session = Object.fromEntries(names.map(n => [n, randomUUID()])) as Record<Name, string>;
const who = Object.fromEntries(names.map(n => [n, n === "boss" ? boss : principal(n)])) as Record<Name, Principal>;
const link = randomUUID();

const identities = names.map(n => ({ ...who[n], token: `fixture-${n}`, senderClass: n === "boss" ? "leader" as const : "session" as const }));
const authority = createCommunicationAuthority(async () => ({ projectOwners: [], sessionMessages: { enabled: true, grants: [] }, runtime: { enabled: true,
  materialCli: names.map(n => ({ projectId: p, sessionId: session[n], sessionActorId: "boss", cliActorId: n })) } }) as never, async () => identities as never);
const deps = { uow, communicationCheck: authority.check, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (text: string) => createHash("sha256").update(text).digest("hex") }, memberRegistered: async () => true,
  sessionLineBusinessActor: async (_p: string, id: string) => names.find(n => session[n] === id) ?? null };
const workflow = new WorkflowService(deps);

const squads = [{ name: "dev", title: "开发组", lead: "arch", members: ["dev", "dev2"] }, { name: "product", title: "产品组", lead: "product", members: ["writer"] }];
let version = 0;
/** Written past `team.configure`, which asks for Sessions that are ready: some teams here have one that is not there. */
async function setTeam(withSquads: unknown[] | null, moved: Partial<Record<Name, string>> = {}) {
  const spec = teamSchema.parse({ members: names.map(n => ({ name: n, roleId: roles[people[n]], actorId: n, sessionId: moved[n] ?? session[n] })), routes: [], channels: [],
    notices: { to: "boss", sender: "notice-bot", level: "all" }, ...(withSquads && { squads: withSquads }) });
  await uow.transaction(p, tx => tx.team!.configure({ projectId: p, version: ++version, spec, actorId: "boss", reason: "test", at: new Date().toISOString() }));
}

before(async () => {
  await migrate(url!, schema);
  await apply(boss, { type: "project.create", title: "Squads" });
  for (const roleId of Object.values(roles)) {
    const revision = randomUUID(), c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
        VALUES($1,$2,1,$3,'trial','boss',now(),now()+interval '1 day',now())`, [p, roleId, revision]);
      await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
        VALUES($1,$2,$3,1,'trial','{}'::jsonb,'boss','trial',now(),now()+interval '1 day')`, [p, roleId, revision]);
      await c.query("COMMIT");
    } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  }
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("INSERT INTO role_host_link(project_id,link_id,role_id,version,state) VALUES($1,$2,$3,1,'registered')", [p, link, roles.dev]);
    await c.query(`INSERT INTO role_host_link_revision(project_id,link_id,version,role_id,host,claimed_capabilities,verified_capabilities,state,actor_id,reason,created_at_utc)
      VALUES($1,$2,1,$3,$4::jsonb,'[]'::jsonb,'[]'::jsonb,'registered','boss','fixture',now())`, [p, link, roles.dev, JSON.stringify({ kind: "external", provider: "codex-desktop", ref: `chat:${link}` })]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  const runtime = new RuntimeWorkflowService(deps);
  for (const n of names) {
    const sessionId = session[n], roleId = roles[people[n]], cwd = `/tmp/squad-${n}`;
    await apply(boss, { type: "runtime.session.reserve", sessionId, roleId, cwd, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
    await runtime.beginSessionCreate(p, sessionId);
    const saved = (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
    await runtime.bindSession(p, sessionId, { owner: "evoloop-codex-app-server", projectId: p, sessionId, roleId, cwd, authorizationScope: "project",
      nativeThreadId: `thread-${n}`, nativeSessionId: `native-${n}`, resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox,
        approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  }
  await pool.query("INSERT INTO leader_notice_packet_mode(project_id,enabled) VALUES($1,true)", [p]);
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

type Fields = Record<string, unknown>;
const run = (as: Principal, command: Fields, service = workflow) => service.execute(as, { projectId: p, operationId: randomUUID(), ...command } as never);
async function apply(as: Principal, command: Fields) {
  const result = await run(as, command);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result;
}
/** Refused for want of authority: thrown, so it is never kept as the answer of the operation. */
const refused = (as: Principal, command: Fields, why: RegExp, service = workflow) =>
  assert.rejects(run(as, command, service), (error: { code?: string; message: string }) => { assert.equal(error.code, "FORBIDDEN", error.message); assert.match(error.message, why); return true; });
/** The refusal everybody without decision authority has always got, word for word. */
const noDecision = /^Decision authority for (task|session|management) is required for this project$/;

const task = (id: string) => uow.read(p, r => r.getTask(id)).then(t => t!);
const held = (id: string) => uow.read(p, r => r.sessionAssignments!.getTaskSessionAssignment(id));
const newTask = async (role: keyof typeof roles) => {
  const taskId = randomUUID();
  await apply(boss, { type: "task.create", taskId, title: "整理接口说明", content: "# 整理接口说明", acceptance: "1. 说明能照着用", consumer: "boss", owner: roles[role] });
  return taskId;
};
const start = async (taskId: string) => ({ type: "task.start", taskId, expectedVersion: (await task(taskId)).version, reason: "开工" });
const assign = async (taskId: string, to: Name) => ({ type: "task.assignment.set", taskId, expectedTaskVersion: (await task(taskId)).version,
  expectedVersion: (await held(taskId))?.version ?? 0, target: { kind: "owned", sessionId: session[to] }, recipientActorId: to, reason: "你管接口" });
const release = async (taskId: string) => ({ type: "task.assignment.release", taskId, expectedVersion: (await held(taskId))!.version, reason: "先放一放" });
const reopen = async (taskId: string) => ({ type: "task.reopen", taskId, expectedVersion: (await task(taskId)).version, reason: "还差一段" });
const close = async (taskId: string, deliveryId: string = randomUUID()) => ({ type: "task.close", taskId, deliveryId, expectedVersion: (await task(taskId)).version,
  acceptanceResult: "met", acceptanceEvidence: "照着做过", reason: "试过，能用" });
/** Confirmed and delivered by whoever has it, and tried by the coordinator; the Delivery's id. */
async function deliver(taskId: string, by: Name) {
  const now = await task(taskId), assignment = await held(taskId);
  if (assignment) await apply(who[by], { type: "task.assignment.acknowledge", taskId, expectedVersion: assignment.version, expectedTaskVersion: now.version, evidence: "读了任务",
    verdict: "confirm", plan: "照验收写", expectedRevisionId: now.currentRevisionId });
  await apply(who[by], { type: "delivery.record", taskId, expectedVersion: (await task(taskId)).version, artifactRef: "https://example.invalid/result", artifactRevision: "1",
    contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "照验收看过", reason: "交付" });
  const { id } = (await uow.read(p, r => r.listDeliveries(taskId))).at(-1)!;
  await apply(boss, { type: "observation.record", taskId, deliveryId: id, observer: "boss", observerKind: "agent", result: "used", evidence: "照着做了一遍", reason: "能用",
    conditionResults: [{ number: 1, result: "passed", seen: "照着写的能跑通" }] });
  return id;
}

test("without a squad that has a leader nothing changes: who has no decision authority decides nothing", async () => {
  const taskId = await newTask("dev"), working = await newTask("dev");
  await apply(boss, await start(working)); await apply(boss, await assign(working, "dev"));
  const all = async () => {
    for (const command of [await start(taskId), await assign(taskId, "dev"), await release(working), await reopen(working), await close(working),
      { type: "leader.notice.handle", noticeId: randomUUID(), packetId: randomUUID(), expectedVersion: 1, disposition: "handled", reason: "看过" }])
      await refused(who.arch, command, noDecision);
  };
  await all();                                                                       // no team at all
  await setTeam(null); await all();                                                  // a team without squads
  await setTeam([{ name: "dev", members: ["arch", "dev", "dev2"] }]); await all();   // a squad nobody leads
});

test("a leader starts, hands out, takes back, closes and sends back the squad's own Task", async () => {
  await setTeam(squads);
  const taskId = await newTask("dev");
  await apply(who.arch, await start(taskId));
  await apply(who.arch, await assign(taskId, "dev"));
  assert.deepEqual([(await held(taskId))!.state, (await held(taskId))!.actorId], ["assigned", "arch"], "under the leader's own name");
  await apply(who.arch, await release(taskId));
  assert.equal((await held(taskId))!.state, "released");
  await apply(who.arch, await assign(taskId, "dev"));
  const deliveryId = await deliver(taskId, "dev");
  // Every condition of closing still stands: this one names a Delivery that is not there.
  const wrong = await run(who.arch, await close(taskId));
  assert.deepEqual([wrong.status, wrong.status === "rejected" && wrong.code], ["rejected", "STALE_DELIVERY"]);
  await apply(who.arch, await close(taskId, deliveryId));
  assert.equal((await task(taskId)).state, "done");
  await apply(who.arch, await reopen(taskId));
  assert.equal((await task(taskId)).state, "todo");
});

test("the squad of a Task is the squad of whoever does it, and only then that of its Role", async () => {
  await setTeam(squads);
  // The Role is in both squads: nobody's until somebody does it.
  const shared = await newTask("mixed");
  for (const n of ["arch", "product"] as const) await refused(who[n], await start(shared), /归统筹/);
  await apply(boss, await start(shared)); await apply(boss, await assign(shared, "dev2"));
  await refused(who.product, await release(shared), /不归「产品组」，归「开发组」/);
  await apply(who.arch, await release(shared));
  await refused(who.arch, await assign(shared, "dev2"), /归统筹/);
  // Done by somebody outside the team: the coordinator's, whatever its Role.
  const outside = await newTask("dev");
  await apply(boss, { ...await assign(outside, "dev"), target: { kind: "external", linkId: link }, recipientActorId: "outsider" });
  await refused(who.arch, await start(outside), /归统筹/);
});

test("nothing outside the squad, and nothing that is not on the list", async () => {
  await setTeam(squads);
  const own = await newTask("dev"), theirs = await newTask("product"), nobodys = await newTask("ops");
  for (const to of ["writer", "product", "ops", "boss"] as const) await refused(who.arch, await assign(own, to), /只能派给「开发组」里绑了会话的人/);
  await refused(who.arch, { ...await assign(own, "dev"), target: { kind: "external", linkId: link } }, /只能派给「开发组」里绑了会话的人/);
  await refused(who.arch, await start(theirs), /不归「开发组」，归「产品组」/);
  await refused(who.arch, await start(nobodys), /不归「开发组」，归统筹/);
  await apply(boss, await start(theirs)); await apply(boss, await assign(theirs, "product"));
  await refused(who.arch, await close(theirs, await deliver(theirs, "product")), /不归「开发组」，归「产品组」/);
  await refused(who.arch, await reopen(theirs), /不归「开发组」，归「产品组」/);
  // The Session is the squad's, and the one who would sign for the work is not.
  await refused(who.arch, { ...await assign(own, "dev"), recipientActorId: "ops" }, /只能派给「开发组」里绑了会话的人/);
  // A member of the squad, and a leader's words brought in by the hub, are not the leader.
  for (const as of [who.dev, principal("arch", { origin: "hub" })]) await refused(as, await start(own), noDecision);
  // Without the Task permission the file gives nothing.
  await refused(principal("arch", { permissions: ["document"] }), await start(own), /task/i);
  // Not on the list, for the leader's own squad either.
  await refused(who.arch, { type: "task.cancel", taskId: own, expectedVersion: 1, reason: "不做了" }, noDecision);
  await refused(who.arch, { type: "line.append", sessionId: session.dev, taskId: own, expectedTaskVersion: 1, reason: "排队" }, noDecision);
  await refused(who.arch, { type: "team.configure", expectedVersion: version, spec: null, reason: "拆了" }, noDecision);
  await refused(who.arch, { type: "team.dispatch", taskId: own, to: "dev", expectedTeamVersion: version, expectedTaskVersion: 1, reason: "派" }, noDecision);
  assert.deepEqual([(await task(own)).state, await held(own)], ["todo", null], "nothing of it happened");
  // What the coordinator called off stays off.
  await apply(boss, { type: "task.cancel", taskId: own, expectedVersion: (await task(own)).version, reason: "不做了" });
  await refused(who.arch, await reopen(own), /取消了，要不要重开由统筹定/);
  await apply(boss, await reopen(own));
});

test("a leader who is refused has set nothing going: whether the Session can do the work is not even asked", async () => {
  await setTeam(squads);
  const asked: unknown[] = [], asking = new WorkflowService({ ...deps, capabilityGate: async (_p, what) => { asked.push(what); return null; } });
  const theirs = await newTask("product"), own = await newTask("dev"), now = await start(own);
  for (const command of [await start(theirs), await assign(theirs, "product"), await assign(own, "writer")]) await refused(who.arch, command, /「开发组」/, asking);
  assert.deepEqual(asked, []);
  assert.equal((await run(who.arch, now, asking)).status, "applied");
  assert.deepEqual(asked, [{ taskId: own }], "asked for a dispatch the leader may make, as for anybody's");
});

test("a member who is given another Session keeps the Task, and the squad keeps it too", async () => {
  await setTeam(squads);
  const taskId = await newTask("dev");
  await apply(who.arch, await start(taskId)); await apply(who.arch, await assign(taskId, "dev"));
  await setTeam(squads, { dev: randomUUID() });
  await refused(who.product, await release(taskId), /不归「产品组」，归「开发组」/);
  await apply(who.arch, await release(taskId));
  // The leader's own work too.
  await setTeam(squads);
  const own = await newTask("arch");
  await apply(boss, await start(own)); await apply(boss, await assign(own, "arch"));
  await setTeam(squads, { arch: randomUUID() });
  await refused(who.arch, await release(own), /你自己手里的活，由统筹定/);
});

test("a leader's own work is the coordinator's to decide", async () => {
  await setTeam(squads);
  const taskId = await newTask("arch");
  await refused(who.arch, await start(taskId), /你自己手里的活，由统筹定/);
  await apply(boss, await start(taskId)); await apply(boss, await assign(taskId, "arch"));
  const deliveryId = await deliver(taskId, "arch");
  for (const command of [await release(taskId), await reopen(taskId), await close(taskId, deliveryId)]) await refused(who.arch, command, /你自己手里的活，由统筹定/);
  await apply(boss, await close(taskId, deliveryId));
  // A Task of the squad that nobody was given and the leader delivered: not closed by the one who made it.
  const theirs = await newTask("dev");
  await apply(who.arch, await start(theirs));
  const own = await deliver(theirs, "arch");
  await refused(who.arch, await close(theirs, own), /你自己交的，由统筹来关/);
  await apply(boss, await close(theirs, own));
});

test("another squad's Task cannot be made the own squad's by changing its Role", async () => {
  await setTeam(squads);
  const theirs = await newTask("product"), nobodys = await newTask("ops"), own = await newTask("dev");
  const update = async (taskId: string, owner: string) => ({ type: "task.update", taskId, expectedVersion: (await task(taskId)).version, title: "整理接口说明", content: "# 整理接口说明",
    acceptance: "1. 说明能照着用", owner, reason: "换人" });
  // Not by the leader, by a member the leader asks, or by the leader's words brought in by the hub.
  for (const as of [who.arch, who.dev, principal("arch", { origin: "hub" })]) for (const taskId of [theirs, nobodys])
    await refused(as, await update(taskId, roles.dev), /不归「开发组」，不能把职责改成你们组的/);
  // As before: the text of any Task, a Task of the squad to another Role of it, giving one away, and whoever is not in that squad.
  await apply(who.dev, await update(own, roles.arch));
  await apply(boss, await update(own, roles.dev));
  await apply(who.arch, await update(theirs, roles.product));
  await apply(who.arch, await update(own, roles.product));
  await apply(who.ops, await update(nobodys, roles.dev));
  // A squad nobody leads: nobody gains a right by it.
  await setTeam([{ name: "dev", members: ["arch", "dev", "dev2"] }]);
  await apply(who.dev, await update(theirs, roles.dev));
});

test("`decides` says which of the three; the squad's right goes with the squad, at once", async () => {
  await setTeam([{ ...squads[0], decides: ["assign"] }, squads[1]]);
  const taskId = await newTask("dev");
  await apply(who.arch, await start(taskId)); await apply(who.arch, await assign(taskId, "dev"));
  await refused(who.arch, await reopen(taskId), /「开发组」的组长不能退回重做：团队文件里这个组的 decides 没有 rework/);
  await refused(who.arch, await close(taskId, await deliver(taskId, "dev")), /不能关任务.*没有 close/);
  // The same operation, refused, goes through once the file says so: a refusal is not kept as its answer.
  const again = { ...await reopen(taskId), operationId: randomUUID() };
  await refused(who.arch, again, /没有 rework/);
  await setTeam(squads);
  await apply(who.arch, again);
  // Taken out between the first look and the lock: what counts is the team as it is when the command is carried out.
  let once = true;
  const late = new WorkflowService({ ...deps, uow: new Proxy(uow, { get(target, key) {
    if (key !== "transaction") { const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; }
    return async (project: string, work: never) => { if (once) { once = false; await setTeam(null); } return target.transaction(project, work); };
  } }) });
  const now = await start(taskId);
  await refused(who.arch, now, /^团队文件里你不是组长了/, late);
  await refused(who.arch, now, noDecision);
  assert.equal((await task(taskId)).state, "todo");
  // Written by a newer version in a way this one cannot read: nobody is taken for a leader, and the version before it is not used instead.
  await setTeam(squads);
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) SELECT project_id,$2,spec||'{\"fromLater\":{}}'::jsonb,actor_id,reason,now() FROM team_revision WHERE project_id=$1 AND version=$3",
    [p, version + 1, version]);
  version++;
  await assert.rejects(uow.read(p, r => r.team!.current()), { code: "TEAM_UNREADABLE" });
  await refused(who.arch, now, noDecision);
  // A squad led by somebody else now.
  await setTeam([{ name: "dev", lead: "dev", members: ["arch", "dev2"] }]);
  await refused(who.arch, now, noDecision);
});

test("a leader handles what was sent to the leader's own Session, and names the packet", async () => {
  await setTeam(squads);
  /** One notice in a packet that this Session has read. */
  const packet = async (noticeId: string, to: Name) => {
    const packetId = randomUUID(), at = new Date().toISOString();
    await uow.transaction(p, async tx => {
      const store = tx.leaderNoticePackets!;
      await store.buildLeaderNoticePacket({ packetId, sessionId: session[to], messageId: randomUUID(), operationId: randomUUID(), content: "一包通知", noticeIds: [noticeId], withdraw: [],
        debounceSeconds: 0, recipient: { receiverRoleId: roles[people[to]], receiverActorId: to, senderActorId: "notice-bot" }, at });
      await store.observeLeaderNoticePacket({ packetId, outcome: "seen", turnId: `turn-${packetId}`, turnStarted: true, gateBlocked: false, evidence: null, at });
    });
    return packetId;
  };
  const noticeOf = async (role: keyof typeof roles) => String((await pool.query("SELECT notice_id FROM leader_result_notice WHERE project_id=$1 AND task_id=$2", [p, await newTask(role)])).rows[0].notice_id);
  const item = (packetId: string) => uow.read(p, r => r.leaderNoticePackets!.listLeaderNoticePacketItems(packetId)).then(items => items[0]!);
  const handle = async (noticeId: string, packetId: string, more: Fields = {}) => ({ type: "leader.notice.handle", noticeId, packetId, expectedVersion: (await item(packetId)).version,
    disposition: "handled", reason: "已经派了", ...more });

  const mine = await noticeOf("dev"), first = await packet(mine, "arch"), theirs = await noticeOf("product"), other = await packet(theirs, "product");
  const { packetId: _none, ...unnamed } = await handle(mine, first);
  await refused(who.arch, unnamed, /要写明是哪一包：带上 packetId/);
  await refused(who.arch, await handle(theirs, other), /不是送到你这里的/);
  await refused(who.arch, { ...await handle(mine, first), packetId: randomUUID() }, /不是送到你这里的/);
  await refused(who.dev, await handle(mine, first), noDecision);
  // Somebody else's notice under the leader's own packet: it is not in there.
  const mixed = await run(who.arch, { ...await handle(theirs, other), packetId: first });
  assert.deepEqual([mixed.status, mixed.status === "rejected" && mixed.code], ["rejected", "NOT_FOUND"]);
  assert.equal((await item(other)).state, "seen", "untouched");

  // Put off, and sent again in a second packet, this time to the coordinator: the leader's packet no longer decides about it.
  await apply(who.arch, await handle(mine, first, { disposition: "deferred", notBefore: new Date(Date.now() - 60_000).toISOString() }));
  assert.deepEqual([(await item(first)).state, (await item(first)).handledBy], ["handled", "arch"]);
  const second = await packet(mine, "boss");
  const old = await run(who.arch, await handle(mine, first));
  assert.deepEqual([old.status, old.status === "rejected" && old.code], ["rejected", "ITEM_NOT_READ"]);
  assert.equal((await item(second)).state, "seen", "what the coordinator has is not touched");
  // The coordinator goes on without naming a packet: it is the latest one.
  const { packetId: _latest, ...latest } = await handle(mine, second);
  await apply(boss, latest);
  assert.equal((await item(second)).state, "handled");
  // A squad may take no part in deciding and its leader still handles the own post.
  await setTeam([{ ...squads[0], decides: [] }, squads[1]]);
  const more = await noticeOf("dev"), third = await packet(more, "arch");
  await apply(who.arch, await handle(more, third));
});
