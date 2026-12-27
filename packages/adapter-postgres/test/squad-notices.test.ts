// What reaches a squad's leader (组长) and what reaches the coordinator: the real pump over the real store. Only time, the Sessions' readiness and the
// reading of a packet are set by hand.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type { Principal } from "@evoloop/contracts";
import { leaderNoticeKinds, type LeaderNoticeKind } from "@evoloop/contracts/leader-notices";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { leaderHearsFirst } from "@evoloop/core/squads";
import { LeaderResultNoticePump, type LeaderResultNoticeConfig } from "../../../apps/coordinator/src/leader-results/pump.ts";
import { pgLeaderPacketPorts, type LeaderPacketPorts } from "../../../apps/coordinator/src/leader-results/packet-ports.ts";
import { listLeaderNotices } from "../src/leader-result-notices.ts";
import { raiseSquadNotice } from "../src/squad-notices.ts";
import { boardWithSquads } from "../../../apps/coordinator/src/work-board/squads.ts";
import { briefWorkBoard } from "../../../apps/coordinator/src/work-board/brief.ts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Squad notices test requires a dedicated evoloop_*_test database");
const schema = `el_squadn_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const p = randomUUID();
const principal = (actorId: string, more: Partial<Principal> = {}): Principal => ({ actorId, projectIds: [p], permissions: ["task", "document", "session", "management"], ...more });
const boss = principal("boss", { decisions: true }), bot = principal("notice-bot");
// Two squads, somebody in none, and a Role (`mixed`) that has members in both squads.
const roles = { boss: randomUUID(), arch: randomUUID(), dev: randomUUID(), mixed: randomUUID(), product: randomUUID(), ops: randomUUID() };
const people = { boss: "boss", arch: "arch", dev: "dev", dev2: "mixed", product: "product", writer: "mixed", ops: "ops" } as const;
type Name = keyof typeof people;
const names = Object.keys(people) as Name[];
const session = Object.fromEntries(names.map(n => [n, randomUUID()])) as Record<Name, string>;
const who = Object.fromEntries(names.map(n => [n, n === "boss" ? boss : principal(n)])) as Record<Name, Principal>;
const link = randomUUID();
const deps = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash: (text: string) => createHash("sha256").update(text).digest("hex") },
  memberRegistered: async () => true, leaderNoticeServiceActor: async () => bot.actorId, sessionLineBusinessActor: async (_p: string, id: string) => names.find(n => session[n] === id) ?? null };
const workflow = new WorkflowService(deps);

const minutes = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const squads = [{ name: "dev", title: "开发组", lead: "arch", members: ["dev", "dev2"] }, { name: "product", title: "产品组", lead: "product", members: ["writer"] }];
const spec = (withSquads: unknown[] | null) => ({ members: names.map(n => ({ name: n, roleId: roles[people[n]], actorId: n, sessionId: session[n] })), routes: [], channels: [],
  notices: { to: "boss", sender: "notice-bot", level: "all" }, ...(withSquads && { squads: withSquads }) });
/** The team as it stands from now on, written long ago unless said otherwise: a leader hears of what happened since. */
async function setTeam(withSquads: unknown[] | null, at = minutes(3 * 24 * 60)) {
  const version = await uow.read(p, r => r.team!.version()) ?? 0;
  const result = await apply(boss, { type: "team.configure", expectedVersion: version, spec: spec(withSquads), reason: "test" });
  await pool.query("ALTER TABLE team_revision DISABLE TRIGGER USER");
  await pool.query("UPDATE team_revision SET at=$2 WHERE project_id=$1 AND version=$3", [p, at, version + 1]);
  await pool.query("ALTER TABLE team_revision ENABLE TRIGGER USER");
  return result;
}

before(async () => {
  await migrate(url!, schema);
  await apply(boss, { type: "project.create", title: "Squad notices" });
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
    const sessionId = session[n], roleId = roles[people[n]], cwd = `/tmp/squad-notice-${n}`;
    await apply(boss, { type: "runtime.session.reserve", sessionId, roleId, cwd, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
    await runtime.beginSessionCreate(p, sessionId);
    const saved = (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
    await runtime.bindSession(p, sessionId, { owner: "evoloop-codex-app-server", projectId: p, sessionId, roleId, cwd, authorizationScope: "project",
      nativeThreadId: `thread-${n}`, nativeSessionId: `native-${n}`, resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox,
        approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  }
  await pool.query("INSERT INTO leader_notice_packet_mode(project_id,enabled) VALUES($1,true)", [p]);
  // Only so that a notice can be made older than it is.
  await pool.query("ALTER TABLE leader_result_notice DISABLE TRIGGER leader_result_notice_identity");
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

type Fields = Record<string, unknown>;
const run = (as: Principal, command: Fields) => workflow.execute(as, { projectId: p, operationId: randomUUID(), ...command } as never);
async function apply(as: Principal, command: Fields) {
  const result = await run(as, command);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result;
}
const task = (id: string) => uow.read(p, r => r.getTask(id)).then(t => t!);
const held = (id: string) => uow.read(p, r => r.sessionAssignments!.getTaskSessionAssignment(id));
/** A started Task: its "new Task" notice is out of date, so only what a test adds is about it. */
const newTask = async (role: keyof typeof roles) => {
  const taskId = randomUUID();
  await apply(boss, { type: "task.create", taskId, title: "整理接口说明", content: "# 整理接口说明", acceptance: "1. 说明能照着用", consumer: "boss", owner: roles[role] });
  await apply(boss, { type: "task.start", taskId, expectedVersion: 1, reason: "开工" });
  return taskId;
};
const assign = async (as: Principal, taskId: string, to: Name) => apply(as, { type: "task.assignment.set", taskId, expectedTaskVersion: (await task(taskId)).version,
  expectedVersion: (await held(taskId))?.version ?? 0, target: { kind: "owned", sessionId: session[to] }, recipientActorId: to, reason: "你管接口" });
const release = async (as: Principal, taskId: string) => apply(as, { type: "task.assignment.release", taskId, expectedVersion: (await held(taskId))!.version, reason: "先放一放" });

/** One notice of this kind about the Task, that long ago. */
async function notice(kind: LeaderNoticeKind, taskId: string, minutesAgo = 0): Promise<string> {
  const event = randomUUID();
  await pool.query("SELECT enqueue_leader_result_notice($1,$2,$3,$4,$5,NULL,NULL,'test',$6)", [p, kind, event, taskId, (await task(taskId)).currentRevisionId, minutes(minutesAgo)]);
  return String((await pool.query("SELECT notice_id FROM leader_result_notice WHERE project_id=$1 AND source_event_id=$2", [p, event])).rows[0].notice_id);
}
const age = (noticeId: string, minutesAgo: number) => pool.query("UPDATE leader_result_notice SET occurred_at=$3 WHERE project_id=$1 AND notice_id=$2", [p, noticeId, minutes(minutesAgo)]);

// ---- the pump, with the Sessions' readiness and this process's clock set by hand ----
let level: "all" | "immediate" = "all", packetsOn = true, mayWrite = true, clock = 1_800_000_000_000;
const reads = { pages: 0, asked: [] as string[][] };
const down = new Set<Name>(), busy = new Set<Name>(), closed = new Set<Name>(), broken = new Set<Name>(), errors: unknown[] = [];
const nameOf = (sessionId: string) => names.find(n => session[n] === sessionId)!;
const real = pgLeaderPacketPorts(pool, uow);
const ports: LeaderPacketPorts = { ...real, candidates: (project, page) => { reads.pages++; return real.candidates(project, page); },
  leadersOf: (project, taskIds) => { reads.asked.push(taskIds); return real.leadersOf(project, taskIds); }, leaderState: async (project, sessionId, except) => {
  const state = await real.leaderState(project, sessionId, except), n = nameOf(sessionId);
  return { ...state, busy: state.busy || busy.has(n), gateOpen: state.gateOpen && !closed.has(n), gateBlocked: closed.has(n) };
} };
const config = (): LeaderResultNoticeConfig => ({ enabled: true, packets: packetsOn,
  targets: [{ projectId: p, sessionId: session.boss, receiverRoleId: roles.boss, receiverActorId: "boss", senderActorId: bot.actorId, level }] });
const pump = new LeaderResultNoticePump({
  store: { listPending: async () => ({ items: [], nextCursor: null }), getByMessageId: async () => null, attentionSourceCurrent: async () => "current" } as never,
  workflow: { listRoles: async () => ({ items: [{ id: roles.boss, state: "active", proposal: { templateKey: "lead", roleClass: "system" } }], nextCursor: null }),
    listRuntimeSessions: (as: Principal, project: string) => workflow.listRuntimeSessions(as, project), execute: (as: Principal, command: never) => workflow.execute(as, command) } as never,
  messages: {} as never, configuration: async () => config(), principals: async () => [bot, ...names.map(n => who[n])],
  canExecuteSession: async s => { if (broken.has(nameOf(s.id))) throw new Error("no answer"); return !down.has(nameOf(s.id)); }, hasMessageGrant: async () => true,
  readTaskFacts: async (_project, taskId) => { const t = await task(taskId), a = await held(taskId); return { currentRevisionId: t.currentRevisionId, state: t.state, assigned: !!a && a.state !== "released" }; },
  canWrite: () => mayWrite, canStartNative: () => true, pollIntervalMs: 1000, onError: error => errors.push(error), packets: ports, packetDebounceSeconds: 0, now: () => clock });

const sent = async (n: Name) => (await pool.query(`SELECT x.notice_id,x.state,x.version,k.packet_id,k.squad,k.content,k.state AS packet FROM leader_notice_packet_item x
  JOIN leader_notice_packet k ON k.project_id=x.project_id AND k.packet_id=x.packet_id WHERE k.project_id=$1 AND k.session_id=$2 AND x.state<>'withdrawn' ORDER BY k.created_at,x.position`, [p, session[n]])).rows;
/** Which packet of this person carried the notice last; undefined: none did. */
const got = async (n: Name, noticeId: string) => (await sent(n)).filter(row => row.notice_id === noticeId).at(-1);
/** What was told about a notice: the coordinator's own notice for it. */
const raised = async (noticeId: string) => (await pool.query("SELECT notice_id,source_ref FROM leader_result_notice WHERE project_id=$1 AND kind='squad_raised' AND source_event_id=$2", [p, noticeId])).rows;
const why = async (noticeId: string) => (await raised(noticeId)).map(r => r.source_ref);
/** Every packet that is out is read to the end by whoever has it. */
async function readAll() {
  for (const packet of await real.openPackets(p)) await apply(bot, { type: "leader.noticePacket.observe", packetId: packet.id, outcome: "seen", turnId: `turn-${packet.id}`, turnStarted: true });
}
async function tick() { await pump.tick(); assert.deepEqual(errors.splice(0), []); }
/** Everything that can be sent is sent and read, whatever earlier steps left. */
async function round() { for (let i = 0; i < 3; i++) { await tick(); await readAll(); } }
const decide = async (as: Principal, type: "handle" | "raise", n: Name, noticeId: string, more: Fields = {}) => {
  const row = (await got(n, noticeId))!;
  return { as, command: { type: `leader.notice.${type}`, noticeId, packetId: row.packet_id, expectedVersion: row.version, reason: "看过了", ...(type === "handle" ? { disposition: "handled" } : {}), ...more } };
};
const does = async (...args: Parameters<typeof decide>) => { const { as, command } = await decide(...args); return apply(as, command); };

test("every kind of notice has been put somewhere", () => {
  const top = leaderNoticeKinds.filter(kind => !leaderHearsFirst(kind));
  assert.deepEqual([...top].sort(), ["acceptance_blocked", "direct_circuit_open", "direct_dispatch_blocked", "line_entry_suspended", "review_needs_owner", "schedule_skips_escalated",
    "session_repeated_failure", "squad_raised"]);
  assert.equal(leaderNoticeKinds.length - top.length, 16);
});

test("without a squad that has a leader every notice goes to the coordinator, in one packet that names no squad", async () => {
  for (const team of [null, [{ name: "dev", members: ["arch", "dev", "dev2"] }]]) {
    await setTeam(team);
    const taskId = await newTask("dev"), ids = [await notice("task_blocker", taskId, 300), await notice("delivery", taskId, 300)];
    await tick();
    const rows = await Promise.all(ids.map(id => got("boss", id)));
    assert.equal(new Set(rows.map(row => row!.packet_id)).size, 1);
    assert.equal(rows[0]!.squad, null);
    assert.match(rows[0]!.content, /^Leader 通知包 .*用 command run 提交 leader\.notice\.handle（noticeId、expectedVersion、/s);
    await round();
    assert.deepEqual([(await sent("arch")).length, await why(ids[0]!)], [0, []], "nothing to a leader, nothing raised, however long it lies");
  }
});

test("a squad with a leader can be written, and it is said when its leader would get nothing", async () => {
  assert.equal("notices" in await setTeam(squads), false);
  packetsOn = false; await tick();
  assert.equal((await listLeaderNotices(pool, p, { limit: 1 })).packets, false);
  assert.match(JSON.stringify(await setTeam(squads)), /没开通知包.*组长收不到：通知照旧都到 boss/);
  packetsOn = true; await tick();
  assert.equal((await listLeaderNotices(pool, p, { limit: 1 })).packets, true);
});

test("what a member delivers, asks or is stuck on goes to the leader, not to the coordinator", async () => {
  await setTeam(squads);
  const taskId = await newTask("dev"); await assign(boss, taskId, "dev");
  const ids = await Promise.all((["delivery", "task_question", "task_blocker", "observation_failed", "observation_used"] as const).map(kind => notice(kind, taskId)));
  await round();
  for (const id of ids) {
    const row = await got("arch", id);
    assert.deepEqual([row?.state, row?.squad, await got("boss", id), await why(id)], ["seen", "dev", undefined, []]);
    assert.match(row!.content, /^「开发组」组长通知包 .*packetId=.*leader\.notice\.raise.*马上到统筹/s);
  }
});

test("what a leader cannot mend, what asks for the owner, the leader's own work and what is nobody's go to the coordinator at once", async () => {
  await setTeam(squads);
  const dev = await newTask("dev"), own = await newTask("arch"), shared = await newTask("mixed"), nobodys = await newTask("ops");
  const ids = [await notice("session_repeated_failure", dev), await notice("direct_circuit_open", dev), await notice("review_needs_owner", dev), await notice("observation_failed", own),
    await notice("task_question", shared), await notice("task_question", nobodys)];
  // The Role is in both squads: it is somebody's as soon as somebody does it.
  const later = await newTask("mixed"); await assign(boss, later, "dev2");
  const theirs = await notice("task_question", later);
  await round();
  for (const id of ids) assert.deepEqual([(await got("boss", id))?.squad, await got("arch", id), await got("product", id)], [null, undefined, undefined]);
  assert.equal((await got("arch", theirs))?.squad, "dev");
});

test("left lying: after an hour the coordinator is told once, with the squad, the matter and how long; the leader keeps the notice", async () => {
  await setTeam(squads);
  const taskId = await newTask("dev"), id = await notice("task_blocker", taskId, 59);
  await round();
  assert.deepEqual([(await got("arch", id))!.state, await why(id)], ["seen", []]);
  await age(id, 61); await round();
  assert.deepEqual(await why(id), ["squad:dev:unhandled"]);
  const told = (await got("boss", (await raised(id))[0].notice_id))!;
  assert.match(told.content, new RegExp(`\\[立即·组里报上来的\\].*「开发组」有一件事没人管：Task 接收者报告阻塞，报上来时已过 1 小时 1 分；原通知 ${id}`, "s"));
  assert.deepEqual([(await got("arch", id))!.state, await got("boss", id)], ["seen", undefined], "still the leader's");
  await age(id, 24 * 60); await round();
  assert.equal((await raised(id)).length, 1);
  await does(who.arch, "handle", "arch", id);
});

test("how long that is, by kind and by what the file says", async () => {
  await setTeam([{ ...squads[0], up: { stuck: "30m" } }, { ...squads[1], up: { again: "2h", done: "now" } }]);
  const dev = await newTask("dev"), product = await newTask("mixed"); await assign(boss, product, "writer");
  const at = async (kind: LeaderNoticeKind, taskId: string, ago: number) => { const id = await notice(kind, taskId, ago); return async () => (await why(id)).map(ref => ref.split(":").at(-1)); };
  const cases: Array<[string[], () => Promise<string[]>]> = [
    [[], await at("task_question", dev, 29)], [["unhandled"], await at("task_question", dev, 31)],
    [[], await at("delivery", dev, 239)], [["unhandled"], await at("delivery", dev, 241)],
    [[], await at("observation_failed", dev, 239)], [["unhandled"], await at("observation_failed", dev, 241)],          // `daily`: left lying is still told
    [[], await at("observation_failed", product, 119)], [["unhandled"], await at("observation_failed", product, 121)],
    [[], await at("observation_used", dev, 3000)], [["used"], await at("observation_used", product, 0)],
    [[], await at("task_question", product, 59)], [["unhandled"], await at("task_question", product, 61)],
  ];
  await round();
  for (const [i, [expected, now]] of cases.entries()) assert.deepEqual(await now(), expected, `case ${i}`);
  // Of a Task that has ended since, not even that somebody used it: there is nothing left to do about it.
  await setTeam([{ ...squads[0], up: { done: "now" } }, squads[1]]);
  const over = await newTask("dev"); await apply(boss, { type: "task.cancel", taskId: over, expectedVersion: (await task(over)).version, reason: "不做了" });
  const [live, ended] = [await at("observation_used", dev, 0), await at("observation_used", over, 0)];
  await round();
  assert.deepEqual([await live(), await ended()], [["used"], []]);
});

test("a leader who is busy for hours holds nobody up, and what lies there is told all the same", async () => {
  await setTeam(squads);
  busy.add("arch");
  try {
    const taskId = await newTask("dev"), stuck = await notice("task_blocker", taskId, 120), top = await notice("line_entry_suspended", taskId), fresh = await notice("task_question", taskId, 20);
    const other = await newTask("mixed"); await assign(boss, other, "writer");
    const second = await notice("task_question", other);
    await round();
    assert.equal((await got("boss", top))?.state, "seen"); assert.equal((await got("product", second))?.squad, "product");
    assert.deepEqual([await got("arch", stuck), await why(stuck), await why(fresh)], [undefined, ["squad:dev:unhandled"], []], "busy is not out of reach");
  } finally { busy.delete("arch"); }
  // A packet the leader has not read yet is no reason either to keep the coordinator's waiting.
  const taskId = await newTask("dev"), mine = await notice("task_question", taskId);
  await tick();
  assert.equal((await got("arch", mine))?.packet, "sent");
  const top = await notice("line_entry_suspended", taskId);
  await tick();
  assert.equal((await got("boss", top))?.packet, "sent");
  await readAll();
});

test("dealt with: decided, put off until then, or the Task moved by the leader; nobody else's move counts", async () => {
  await setTeam(squads);
  const on = async (ago = 0) => { const taskId = await newTask("dev"); await assign(boss, taskId, "dev"); return { taskId, id: await notice("task_blocker", taskId, ago) }; };
  const handled = await on(), future = await on(), due = await on(), late = await on(), moved = await on(), others = await on();
  await round();
  await does(who.arch, "handle", "arch", handled.id);
  await does(who.arch, "handle", "arch", future.id, { disposition: "deferred", notBefore: minutes(-30) });
  await does(who.arch, "handle", "arch", due.id, { disposition: "deferred", notBefore: minutes(59) });
  await does(who.arch, "handle", "arch", late.id, { disposition: "deferred", notBefore: minutes(61), reason: "等上游先修" });
  for (const { id } of [handled, future, due, late, moved, others]) await age(id, 200);
  await release(who.arch, moved.taskId); await assign(who.arch, moved.taskId, "dev");
  // The coordinator moves it, the member goes on with it: the leader has still done nothing about it.
  await release(boss, others.taskId); await assign(boss, others.taskId, "dev");
  await apply(who.dev, { type: "task.assignment.acknowledge", taskId: others.taskId, expectedVersion: (await held(others.taskId))!.version, expectedTaskVersion: (await task(others.taskId)).version, evidence: "读了",
    verdict: "confirm", plan: "接着做", expectedRevisionId: (await task(others.taskId)).currentRevisionId });
  await round();
  assert.deepEqual(await Promise.all([handled, future, due, late, moved, others].map(x => why(x.id))), [[], [], [], ["squad:dev:unhandled"], [], ["squad:dev:unhandled"]]);
  assert.match((await got("boss", (await raised(late.id))[0].notice_id))!.content, /组长上次写的：等上游先修/);
  // Put off, and due again: it came back to the leader.
  assert.equal((await sent("arch")).filter(row => row.notice_id === due.id).length, 2);
  // Stuck again on the Task the leader had moved: counted from the new one.
  const again = await notice("task_blocker", moved.taskId, 0);
  await pool.query("ALTER TABLE task_session_assignment_revision DISABLE TRIGGER USER");
  await pool.query("UPDATE task_session_assignment_revision SET updated_at=$3 WHERE project_id=$1 AND task_id=$2", [p, moved.taskId, minutes(180)]);
  await pool.query("ALTER TABLE task_session_assignment_revision ENABLE TRIGGER USER");
  await age(again, 61); await round();
  assert.deepEqual(await why(again), ["squad:dev:unhandled"]);
  // Over with: a Task that ended, and a notice that was out of date before anybody read it.
  const ended = await on(); await round();
  await apply(boss, { type: "task.cancel", taskId: ended.taskId, expectedVersion: (await task(ended.taskId)).version, reason: "不做了" });
  await age(ended.id, 200);
  const stale = await notice("close_ready", await newTask("dev"), 300);
  await pool.query("UPDATE leader_result_notice n SET task_revision_id=(SELECT revision_id FROM task_revision r WHERE r.task_id=n.task_id AND r.version=1) WHERE notice_id=$1", [stale]);
  await round();
  assert.deepEqual([await why(ended.id), await why(stale)], [[], []]);
});

test("passed on: the coordinator has it at once with the leader's words, and only a leader passes on what came to that leader", async () => {
  await setTeam(squads);
  const taskId = await newTask("dev"), id = await notice("task_question", taskId);
  await round();
  const refusal = async (...args: Parameters<typeof decide>) => { const { as, command } = await decide(...args); return run(as, command).then(r => assert.fail(JSON.stringify(r)), (e: { code: string; message: string }) => `${e.code} ${e.message}`); };
  assert.match(await refusal(who.product, "raise", "arch", id), /FORBIDDEN .*不是送到你这里的/);
  assert.match(await refusal(who.dev, "raise", "arch", id), /FORBIDDEN Decision authority/);
  assert.match(await refusal(boss, "raise", "arch", id), /FORBIDDEN 只有组长能把通知交给统筹/);
  await does(who.arch, "raise", "arch", id, { reason: "要不要换供应商，我定不了" });
  assert.deepEqual([(await got("arch", id))!.state, await why(id)], ["handled", ["squad:dev:raised"]]);
  await round();
  assert.match((await got("boss", (await raised(id))[0].notice_id))!.content, /「开发组」的组长定不了，交上来一件：Task 接收者提了问题，.*组长说：要不要换供应商，我定不了/);
  await age(id, 300); await round();
  assert.equal((await raised(id)).length, 1);
  // Told already because it lay there: the words are kept with the leader's notice, and a second one is not written.
  const slow = await notice("task_question", taskId, 90);
  await round();
  const { as, command } = await decide(who.arch, "raise", "arch", slow, { reason: "我才看到" });
  assert.match(JSON.stringify(await apply(as, command)), /这一条已经写给统筹了，不再写第二条。还没发出去的，会带上你这句话/);
  assert.deepEqual(await why(slow), ["squad:dev:unhandled"]);
  assert.equal(JSON.stringify(await run(as, command)).includes("VERSION_CONFLICT"), true, "a second decision about it is a conflict, as always");
});

test("out of reach: nothing is lost or told for ten minutes, then one for each thing that is stuck; back again, the leader gets them all", async () => {
  await setTeam(squads);
  for (const state of [down, closed]) {
    const taskId = await newTask("dev"), old = await notice("task_blocker", taskId, 30), fresh = await notice("task_question", taskId, 5), work = await notice("delivery", taskId, 30);
    state.add("arch");
    try {
      await round(); clock += 9 * 60_000; await round();
      assert.deepEqual([await got("arch", old), await why(old)], [undefined, []], "the notice is old, the leader is not gone for long");
      clock += 60_000; await round();
      assert.deepEqual([await why(old), await why(fresh), await why(work)], [["squad:dev:unreachable"], [], []]);
      assert.match((await got("boss", (await raised(old))[0].notice_id))!.content, /「开发组」的组长收不到，压着一件：Task 接收者报告阻塞/);
      await age(fresh, 11); await round();
      assert.deepEqual([await why(fresh), (await raised(old)).length], [["squad:dev:unreachable"], 1]);
    } finally { state.delete("arch"); }
    await round();
    for (const id of [old, fresh, work]) assert.equal((await got("arch", id))?.state, "seen");
    // Gone for a moment starts from nothing.
    const next = await notice("task_blocker", taskId, 30);
    busy.add("arch"); state.add("arch"); await round(); state.delete("arch"); await round(); busy.delete("arch");
    assert.deepEqual(await why(next), []);
    await round();
  }
});

test("what waits follows the Task to another squad; what a leader already has stays there", async () => {
  await setTeam(squads);
  const taskId = await newTask("mixed"); await assign(boss, taskId, "dev2");
  const had = await notice("task_question", taskId);
  await round();
  busy.add("arch");
  const waiting = await notice("task_blocker", taskId);
  await round();
  await release(boss, taskId); await assign(boss, taskId, "writer");
  await round(); busy.delete("arch"); await round();
  assert.deepEqual([(await got("arch", had))?.state, await got("product", had)], ["seen", undefined]);
  assert.deepEqual([await got("arch", waiting), (await got("product", waiting))?.squad], [undefined, "product"]);
});

test("a squad taken out: what is on its way comes back to the coordinator, what its leader still holds is told when it is due", async () => {
  await setTeam(squads);
  const taskId = await newTask("dev"), held = await notice("task_blocker", taskId);
  await round();
  const going = await notice("task_question", taskId);
  await tick();
  const row = (await got("arch", going))!, message = { projectId: p, id: (await real.attempt(p, row.packet_id))!.messageId!, target: { kind: "owned", sessionId: session.arch } } as never;
  assert.deepEqual(await pump.messageAdmission(message), { allowed: true, reason: null });
  await setTeam([squads[1]]);
  assert.deepEqual(await pump.messageAdmission(message), { allowed: false, reason: "SQUAD_LEADER_CHANGED" });
  await round();
  assert.equal((await got("boss", going))?.squad, null);
  assert.deepEqual(await why(held), []);
  await age(held, 61); await setTeam(null); await round();
  assert.deepEqual(await why(held), ["squad:dev:unhandled"]);
  assert.match((await got("boss", (await raised(held))[0].notice_id))!.content, /组 dev有一件事没人管/);
});

test("only what happened since the squad has a leader is the leader's; `immediate` is said of the coordinator's share alone", async () => {
  await setTeam([squads[1]], minutes(120)); await round(); // the other squad has had its leader for longer
  level = "immediate";
  try {
    const taskId = await newTask("dev"), old = await notice("delivery", taskId, 100);
    await setTeam(squads, minutes(60));
    const since = await notice("delivery", taskId, 50), digest = await notice("schedule_skips_escalated", taskId);
    await round();
    assert.deepEqual([await got("arch", old), await got("boss", old), await why(old)], [undefined, undefined, []], "not sent to anybody before, nor now");
    assert.equal((await got("arch", since))?.squad, "dev");
    assert.equal(await got("boss", digest), undefined, "it stays for the daily summary");
  } finally { level = "all"; }
  await round();
});

test("the board says whom each thing waits for: which squad's leader, or the Leader", async () => {
  const board = () => boardWithSquads(pool, uow, p);
  await setTeam(squads);
  // The board names the thirty a squad's leader has had longest: what earlier steps left there is dealt with first.
  for (const row of (await sent("arch")).filter(item => item.state === "seen"))
    await apply(who.arch, { type: "leader.notice.handle", noticeId: row.notice_id, packetId: row.packet_id, expectedVersion: row.version, disposition: "handled", reason: "看过了" });
  const taskId = await newTask("dev"), ready: Record<string, string> = {};
  for (const role of ["dev", "ops", "mixed", "arch"] as const) await apply(boss, { type: "task.create", taskId: ready[role] = randomUUID(), title: "等人派", content: "# 等人派", acceptance: "1. 有人做", consumer: "boss", owner: roles[role] });
  const theirs = await notice("task_question", taskId, 55), ours = await notice("session_repeated_failure", taskId);
  await round();
  const now = await board(), [dev, product] = now.squads!;
  assert.deepEqual([dev!.name, dev!.title, dev!.lead, product!.name, product!.lead], ["dev", "开发组", "arch", "product", "product"]);
  const row = dev!.waiting.find(item => item.id === theirs)!;
  assert.deepEqual([row.kind, row.taskId, row.squad, row.state], ["notice", taskId, "dev", "seen"]);
  assert.ok(dev!.count >= dev!.waiting.length);
  assert.ok(!now.awaitingLeader.some(item => item.id === theirs)); assert.ok(now.awaitingLeader.some(item => item.id === ours && item.squad === undefined));
  // Handed out by: the squad's leader; the Leader for nobody's squad, for a Role two squads share, and for the leader's own.
  assert.deepEqual(Object.values(ready).map(id => now.readyNotQueued.find(item => item.taskId === id)!.squad), ["dev", undefined, undefined, undefined]);
  const brief = briefWorkBoard(now) as { squads: Array<{ name: string; waiting: number; since?: string }>; ready: Array<{ task: string; squad?: string }> };
  assert.deepEqual([brief.squads[0]!.name, brief.squads[0]!.waiting, brief.squads[0]!.since], ["dev", dev!.count, dev!.waiting[0]!.since]);

  // Only the Leader can put a stopped packet back, so it stays there, with the squad it was for.
  const stopped = (await sent("arch")).at(-1)!.packet_id;
  await pool.query("ALTER TABLE leader_notice_packet DISABLE TRIGGER USER");
  const was = (await pool.query("SELECT state FROM leader_notice_packet WHERE packet_id=$1", [stopped])).rows[0].state;
  await pool.query("UPDATE leader_notice_packet SET state='blocked' WHERE packet_id=$1", [stopped]);
  assert.equal((await board()).awaitingLeader.find(item => item.id === stopped)?.squad, "dev");
  await pool.query("UPDATE leader_notice_packet SET state=$2 WHERE packet_id=$1", [stopped, was]);
  await pool.query("ALTER TABLE leader_notice_packet ENABLE TRIGGER USER");

  // A leader who may not hand out: a ready Task waits for the Leader.
  await setTeam([{ ...squads[0], decides: ["rework"] }, squads[1]]);
  assert.equal((await board()).readyNotQueued.find(item => item.taskId === ready.dev)!.squad, undefined);

  // Another leader now, or no squad: what the earlier one was sent waits for the Leader, who alone may settle it.
  for (const [now, led] of [[[{ ...squads[0], lead: "ops", members: ["dev"] }, squads[1]], ["dev", "product"]], [[squads[1]], ["product"]]] as const) {
    await setTeam([...now]);
    const after = await board();
    assert.deepEqual(after.squads!.map(s => s.name), led);
    assert.ok(!after.squads!.some(s => s.waiting.some(item => item.id === theirs)));
    assert.equal(after.awaitingLeader.find(item => item.id === theirs)?.squad, "dev");
  }
  assert.equal((await board()).readyNotQueued.find(item => item.taskId === ready.dev)!.squad, undefined);
  for (const id of Object.values(ready)) await apply(boss, { type: "task.cancel", taskId: id, expectedVersion: 1, reason: "测完了" });
});

test("told, and dealt with before the coordinator could be given it: taken back; what the leader passed on is told all the same", async () => {
  await setTeam(squads);
  const on = async (minutesAgo = 61) => { const taskId = await newTask("dev"); await assign(boss, taskId, "dev"); return { taskId, id: await notice("task_blocker", taskId, minutesAgo) }; };
  const handled = await on(), ended = await on(), moved = await on(), left = await on(), passed = await on(0);
  busy.add("boss");
  try {
    await tick(); await readAll(); await does(who.arch, "raise", "arch", passed.id, { reason: "要换供应商" }); await tick();
    assert.deepEqual(await Promise.all([handled, ended, moved, left, passed].map(x => why(x.id))), [["squad:dev:unhandled"], ["squad:dev:unhandled"], ["squad:dev:unhandled"], ["squad:dev:unhandled"], ["squad:dev:raised"]]);
    await does(who.arch, "handle", "arch", handled.id, { reason: "已经改派" });
    for (const { taskId } of [ended, passed]) await apply(boss, { type: "task.cancel", taskId, expectedVersion: (await task(taskId)).version, reason: "不做了" });
    await release(who.arch, moved.taskId); await assign(who.arch, moved.taskId, "dev");
    await release(boss, left.taskId); await assign(boss, left.taskId, "dev");
  } finally { busy.delete("boss"); }
  await round();
  const told = async (x: { id: string }) => (await got("boss", (await raised(x.id))[0].notice_id))?.packet;
  assert.deepEqual(await Promise.all([handled, ended, moved, left, passed].map(told)), [undefined, undefined, undefined, "seen", "seen"]);
  assert.deepEqual((await pool.query("SELECT DISTINCT withdrawn_reason FROM leader_notice_packet_item WHERE project_id=$1 AND notice_id=ANY($2)", [p, (await Promise.all([handled, ended, moved].map(x => raised(x.id)))).map(r => r[0].notice_id)])).rows,
    [{ withdrawn_reason: "SQUAD_NOTICE_SETTLED" }]);
  // Settled a moment before it is written: not written either.
  const settled = await notice("task_blocker", await newTask("dev")); await round(); await does(who.arch, "handle", "arch", settled);
  assert.equal(await raiseSquadNotice(pool, p, { noticeId: settled, squad: "dev", why: "unhandled", actorId: null, sessionId: null }), false);
  assert.deepEqual(await why(settled), []);
});

test("told, and passed on before the coordinator could be given it: it goes there with the leader's words, also when it had been taken back", async () => {
  await setTeam(squads);
  const on = async () => { const taskId = await newTask("dev"); await assign(boss, taskId, "dev"); return { taskId, id: await notice("task_blocker", taskId, 61) }; };
  const waiting = await on(), ended = await on(), back = await on(), given = async (x: { id: string }) => got("boss", (await raised(x.id))[0].notice_id);
  busy.add("boss");
  try {
    await tick(); await readAll(); await tick();
    for (const x of [waiting, ended, back]) assert.deepEqual(await why(x.id), ["squad:dev:unhandled"]);
    await does(who.arch, "raise", "arch", waiting.id, { reason: "要换供应商，我定不了" });
    await does(who.arch, "raise", "arch", ended.id, { reason: "先停了，要你定" });
    await apply(boss, { type: "task.cancel", taskId: ended.taskId, expectedVersion: (await task(ended.taskId)).version, reason: "不做了" });
    // Taken back because the leader had moved the Task, and only then passed on.
    await release(who.arch, back.taskId); await assign(who.arch, back.taskId, "dev");
  } finally { busy.delete("boss"); }
  await round();
  assert.match((await given(waiting))!.content, /「开发组」的组长定不了，交上来一件：.*组长说：要换供应商，我定不了/);
  assert.match((await given(ended))!.content, /组长说：先停了，要你定/);
  assert.equal(await given(back), undefined);
  await does(who.arch, "raise", "arch", back.id, { reason: "换了人也不行" }); await round();
  const told = (await given(back))!;
  assert.match(told.content, /组长说：换了人也不行/);
  await round(); await round();
  assert.deepEqual([(await given(back))!.packet_id, await why(back.id)], [told.packet_id, ["squad:dev:unhandled"]], "once, and one notice");
});

test("a long word from the leader is cut, with the packet that holds it whole; a notice out of date in the leader's hands is not told", async () => {
  await setTeam(squads);
  const taskId = await newTask("dev"), long = await notice("task_question", taskId), stale = await notice("close_ready", taskId);
  await round();
  const packet = (await got("arch", long))!.packet_id, words = "说".repeat(301);
  await does(who.arch, "raise", "arch", long, { reason: words }); await round();
  const text = String((await got("boss", (await raised(long))[0].notice_id))!.content);
  assert.ok(text.includes(`${"说".repeat(300)}……（全文在通知包 ${packet}）`)); assert.ok(!text.includes(words));
  assert.equal((await uow.read(p, r => r.leaderNoticePackets!.listLeaderNoticePacketItems(packet))).find(item => item.noticeId === long)!.handledReason, words);
  await apply(boss, { type: "task.reopen", taskId, expectedVersion: (await task(taskId)).version, reason: "还差一段" });
  await age(stale, 300); await round();
  assert.deepEqual(await why(stale), []);
});

test("a leader who cannot be checked keeps nothing from the coordinator, and what is on its way there stays; a pause of this service counts nobody out", async () => {
  await setTeam(squads);
  const taskId = await newTask("dev"), going = await notice("task_question", taskId);
  await tick();
  broken.add("arch");
  try {
    const top = await notice("session_repeated_failure", taskId);
    await pump.tick();
    assert.deepEqual(errors.splice(0).map(e => (e as Error).message), ["no answer"]);
    assert.equal((await got("boss", top))?.packet, "sent"); assert.equal((await got("arch", going))?.packet, "sent");
  } finally { broken.delete("arch"); }
  await round();
  down.add("arch");
  try {
    const waiting = await notice("task_question", taskId, 30);
    await tick(); mayWrite = false; await tick(); clock += 30 * 60_000; mayWrite = true; await tick();
    assert.deepEqual(await why(waiting), [], "half an hour in which nobody looked is not half an hour out of reach");
    clock += 10 * 60_000; await tick();
    assert.deepEqual(await why(waiting), ["squad:dev:unreachable"]);
  } finally { down.delete("arch"); mayWrite = true; }
  await round();
});

test("a pile, however deep, is read at once, asked about at once, and hides nothing; what is older than the leader is not asked about", async () => {
  await setTeam(null); await round();
  const old = await newTask("dev"), taskId = await newTask("dev"), pile = async (kind: LeaderNoticeKind, id: string, at: string) => pool.query(
    "SELECT enqueue_leader_result_notice($1,$5,gen_random_uuid(),$2,$3,NULL,NULL,'test',$4::timestamptz) FROM generate_series(1,520)", [p, id, (await task(id)).currentRevisionId, at, kind]);
  await pool.query("UPDATE leader_result_notice SET occurred_at=$3 WHERE project_id=$1 AND task_id=$2", [p, old, minutes(50)]);
  // The coordinator's own pile is of what can wait: what cannot goes in front of it, and the leader's pile, which cannot either, takes no place of it.
  await pile("delivery", old, minutes(50)); await setTeam(squads, minutes(40)); await pile("task_question", taskId, minutes(1));
  down.add("arch"); down.add("boss");
  try {
    await tick(); reads.pages = 0; reads.asked.length = 0; await tick();
    assert.equal(reads.pages, 1); assert.ok(reads.asked.length <= 2); // what waits, and what is not settled
    assert.ok(reads.asked.flat().includes(taskId)); assert.ok(!reads.asked.flat().includes(old));
    down.delete("boss");
    const top = await notice("line_entry_suspended", taskId);
    await tick();
    assert.equal((await got("boss", top))?.packet, "sent");
    await readAll();
  } finally { down.clear(); }
});
