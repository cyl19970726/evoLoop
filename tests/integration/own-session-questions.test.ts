// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { RuntimeLocalBusyError, RuntimeServerError } from "@evoloop/adapter-codex-app-server";
import { migrate, PgConnectorDeliveryDecisions, PgConnectorMessageLinks, PgConnectorRoutes, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgDirectInputs } from "@evoloop/adapter-postgres/direct-input";
import { answersWith, openQuestions, questionAsks } from "@evoloop/adapter-postgres/own-session-questions";
import { liveOwnSessions } from "@evoloop/adapter-postgres/own-sessions";
import type { AuthConfig, Principal, RuntimeSessionRecord } from "@evoloop/contracts";
import type { OwnSessionAskRequest } from "@evoloop/contracts/own-session-questions";
import { DomainError } from "@evoloop/contracts/ports";
import type { RuntimeBinding } from "@evoloop/contracts/runtime";
import type { SessionMessageRecord } from "@evoloop/contracts/session-messages";
import { WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { DirectInputService } from "../../apps/coordinator/src/direct-input/service.js";
import { ownSessionsConfigurationSchema } from "../../apps/coordinator/src/own-sessions/config.js";
import { answersText, OwnSessionQuestionService } from "../../apps/coordinator/src/own-sessions/questions.js";
import { OwnSessionService, type OwnSessionServiceDeps } from "../../apps/coordinator/src/own-sessions/service.js";
import { SeatService, type SeatServiceDeps } from "../../apps/coordinator/src/seats/service.js";
import { SessionMessagePump } from "../../apps/coordinator/src/session-messages/pump.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

/**
 * One thing asked of the team from an own Session, over the real own Sessions, seats, queue, interjections, stops and PostgreSQL. Only the
 * engine is scripted: it keeps what it was really handed.
 */
const database = process.env.TEST_DATABASE_URL!;
const schema = `el_ask_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const projectId = randomUUID(), roleId = fixtureRoleId("own-session-questions");
const permissions = ["task", "document", "session", "management"] as const;
const person = (actorId: string, identityKind: "human" | "agent" = "human") => ({ actorId, projectIds: [projectId], permissions: [...permissions],
  identityKind, decisions: [{ projectId, permissions: [...permissions] }] }) as unknown as Principal;
const owner = person("owner"), other = person("other"), member = person("agent", "agent");
const identities = [owner, other, member].map(one => ({ token: one.actorId.padEnd(40, "x"), actorId: one.actorId, projectIds: [projectId],
  permissions: [...permissions], identityKind: one.identityKind, decisions: true })) as unknown as AuthConfig;
const now = () => new Date().toISOString();
const directory = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-ask-")));
const TITLE = "藏起来的会话名";

type Handed = { how: "start" | "steer"; sessionId: string; text: string };
const engine = {
  handed: [] as Handed[], busyStarts: 0, refuseStart: false,
  turns: new Map<string, Array<{ id: string; status: string; completedAtUtc: string | null }>>(),
  of: (sessionId: string) => engine.handed.filter(value => value.sessionId === sessionId),
};
const runtime = {
  isReady: () => true, registerBinding: async () => {},
  capabilitiesFor: () => ({ provider: "codex", delivery: { midTurnInput: true, idleTurnStart: true, imageInput: true } }),
  qualifyConversationThread: async (binding: RuntimeBinding) => engine.turns.get(binding.sessionId)?.some(turn => turn.status === "inProgress")
    ? { available: false, reason: "Owned native Thread is active", fingerprint: null } : { available: true, reason: "ready", fingerprint: "a".repeat(64) },
  startConversationTurn: async (binding: RuntimeBinding, text: string) => {
    if (engine.busyStarts > 0) { engine.busyStarts--; throw new RuntimeLocalBusyError("turn/start", "another send is under way"); }
    if (engine.refuseStart) throw new RuntimeServerError("turn/start", 9, -32602, "refused before anything ran");
    const turn = { id: `turn-${randomUUID()}`, status: "inProgress", completedAtUtc: null };
    engine.turns.set(binding.sessionId, [turn, ...engine.turns.get(binding.sessionId) ?? []]);
    engine.handed.push({ how: "start", sessionId: binding.sessionId, text });
    return turn;
  },
  steerTurn: async (binding: RuntimeBinding, turnId: string, text: string) => {
    engine.handed.push({ how: "steer", sessionId: binding.sessionId, text });
    return { turnId, itemId: null };
  },
  listTurns: async (binding: RuntimeBinding) => ({ data: engine.turns.get(binding.sessionId) ?? [], nextCursor: null }),
  listItems: async () => ({ data: [], nextCursor: null }),
};
/** The Session as it stands: an own Session has a Role and a directory of its own. */
const placeOf = async (sessionId: string) => {
  const { rows: [row] } = await pool.query("SELECT role_id,cwd,authorization_scope FROM runtime_session WHERE session_id=$1", [sessionId]);
  return row as { role_id: string; cwd: string; authorization_scope: string };
};
const bindingOf = async (sessionId: string): Promise<RuntimeBinding> => { const at = await placeOf(sessionId);
  return { projectId, sessionId, roleId: at.role_id, cwd: at.cwd, authorizationScope: at.authorization_scope,
    nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`, owner: "evoloop-codex-app-server",
    resumeProfile: { actorId: "agent", model: null, sandbox: "danger-full-access", approvalPolicy: "never" } } as RuntimeBinding; };
const grantFor = async (sessionId: string) => { const at = await placeOf(sessionId);
  return { projectId, sessionId, senderActorId: "owner", receiverRoleId: at.role_id, receiverActorId: "agent", cwd: at.cwd, enabled: true, canSteer: true, canStart: true }; };
const config = ownSessionsConfigurationSchema.parse({ projects: [{ projectId, actorId: "agent", root: join(directory, "trees"),
  repositories: [{ id: "app", name: "示例", path: join(directory, "repo"), defaultBranch: "main" }],
  models: [{ model: "gpt-6-sol", name: "Sol", runtime: "codex" }], maxOpen: 50 }] });
/** The Sessions this identity has no grant to speak in. */
const outOfReach = new Set<string>();

/** One coordinator process: everything a restart loses is made again by calling this again. */
function coordinator() {
  const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
    hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") }, communicationCheck: async () => {},
    memberRegistered: async () => true, sessionLineBusinessActor: async () => "agent" });
  const sender = async (projectId: string, messageId: string) => {
    const asks = await questionAsks(pool, projectId, messageId);
    return { kind: "user" as const, actorId: "owner", ...asks ? { asks } : {} };
  };
  const direct = new DirectInputService({ store: new PgDirectInputs(pool), runtime: () => runtime as never, canWrite: () => true,
    bindingFor: async (_project, sessionId) => bindingOf(sessionId),
    admission: async (_principal, _project, sessionId) => ({ binding: await bindingOf(sessionId), grant: await grantFor(sessionId) }),
    senderClass: async () => ({ kind: "user", actorId: "owner" }),
    answers: async (projectId, sessionId, actorId, messageId) => answersText(await answersWith(pool, { projectId, sessionId, actorId, messageId }, true)) });
  const messages = new SessionMessageService({ uow, clock: { now }, ids: { next: randomUUID },
    principalOf: async (_project: string, actorId: string) => [owner, other, member].find(one => one.actorId === actorId) ?? null,
    grantFor: async (_item: unknown, session: RuntimeSessionRecord) => grantFor(session.id) } as unknown as ConstructorParameters<typeof SessionMessageService>[0]);
  const failures: unknown[] = [];
  const pump = new SessionMessagePump({ service: messages, runtime: () => runtime as never, projects: async () => [projectId], canStart: async () => true,
    canWrite: () => true, pollIntervalMs: 1000, onError: error => { failures.push(error); },
    senderClass: (message: SessionMessageRecord) => sender(message.projectId, message.id),
    answers: async (message: SessionMessageRecord, fresh: boolean) => message.target.kind === "owned" ? answersText(await answersWith(pool,
      { projectId: message.projectId, sessionId: message.target.sessionId, actorId: message.senderActorId, messageId: message.id }, fresh)) : "",
  } as ConstructorParameters<typeof SessionMessagePump>[0]);
  const seats = new SeatService({ uow, directInput: direct, canWrite: () => true, now, posted: () => {}, revision: async () => randomUUID(),
    authority: async (_principal: Principal, _project: string, sessionId: string) => outOfReach.has(sessionId) ? { code: "MESSAGE_GRANT_MISSING", message: "no grant" } : null,
    execute: (principal: Principal, command: unknown, guard: unknown) => workflow.execute(principal, command as never, [], undefined, guard as never, true, false),
    grants: async () => ({ messagesEnabled: true, fromTeam: false, hubGrant: () => false, sessionMessages: { grants: [] }, ownSessionsMaxOpen: 50 }),
    identities: async () => identities, signer: async () => "agent" } as unknown as SeatServiceDeps);
  const own: OwnSessionService = new OwnSessionService({ uow, canWrite: () => true, now, newId: randomUUID, nudge: () => {}, refresh: async () => {},
    configuration: async () => ({ ownSessions: config, ownSessionsError: null, projectOwners: [{ projectId, actorId: "owner" }], messages: true, inputs: true }),
    identities: async () => identities, execute: (principal, command) => workflow.execute(principal, command as never),
    say: (principal, project, seatId, request) => seats.send(principal, project, seatId, request),
    unsay: (principal, project, seatId, messageId, request) => seats.cancel(principal, project, seatId, messageId, request),
    records: () => liveOwnSessions(pool), providers: ["codex"], roots: null } as OwnSessionServiceDeps);
  const questions = new OwnSessionQuestionService({ uow, seats, own: (principal, project, id) => own.own(principal, project, id), work: record => own.work(record), maxOpen: () => own.maxOpen(projectId),
    open: () => openQuestions(pool), canWrite: () => true, now, newId: randomUUID, nudge: () => {} });
  /** Everything that can go now goes, and what has come back is written down; an error of a loop is an error of the test. */
  const settleDown = async () => {
    await seats.deliverHeld(projectId);
    for (let time = 0; time < 3; time++) await pump.tick();
    await questions.look();
    // Each error once: the tests after it say what is wrong with themselves.
    assert.deepEqual(failures.splice(0), []);
  };
  const command = async (body: Record<string, unknown>, principal = owner) => {
    const result = await workflow.execute(principal, { projectId, operationId: randomUUID(), ...body } as never, [], undefined, undefined, true);
    assert.equal(result.status, "applied", JSON.stringify(result));
  };
  return { workflow, direct, messages, seats, own, questions, settleDown, command, tick: () => pump.tick() };
}
let service: ReturnType<typeof coordinator>;

async function session() {
  const id = randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/ask','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,
    [projectId, id, roleId, `thread-${id}`, `native-${id}`, randomUUID()]);
  return id;
}
let members = 0;
/** Somebody of the team, with a main Session. */
async function colleague() {
  const sessionId = await session(), seatId = randomUUID(), name = `同事${++members}`;
  await service.seats.register(owner, projectId, { operationId: randomUUID(), seatId, roleId, name, sessionId, reason: "test" });
  return { sessionId, seatId, name };
}
/** An own Session of the owner, open and idle. */
async function mySession() {
  const id = randomUUID();
  const made = await service.own.create(owner, projectId, { operationId: randomUUID(), id, messageId: randomUUID(), text: TITLE, mode: "talk", model: "gpt-6-sol" });
  await service.own.kick(projectId, id);
  await pool.query(`UPDATE runtime_session SET state='ready',version=version+1,native_thread_id=$3,native_session_id=$4 WHERE project_id=$1 AND session_id=$2 AND state='reserved'`,
    [projectId, made.sessionId, `thread-${made.sessionId}`, `native-${made.sessionId}`]);
  await service.own.kick(projectId, id);
  await service.settleDown();
  await ends(made.sessionId, "好的");
  assert.equal((await service.own.get(owner, projectId, id)).state, "open");
  return { id, sessionId: made.sessionId, seatId: made.seatId };
}
/** Work under way in this Session, given to it by somebody else. */
async function busy(sessionId: string) {
  const messageId = randomUUID(), turnId = `turn-${messageId}`;
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner','手上的活','processing',1,now() - interval '1 minute',now() - interval '1 second')`, [projectId, messageId, randomUUID(), sessionId]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now() - interval '1 second',now() - interval '1 second')`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), turnId, "a".repeat(64)]);
  engine.turns.set(sessionId, [{ id: turnId, status: "inProgress", completedAtUtc: null }]);
  return { messageId, turnId };
}
/** The Turn under way in this Session ends, having said this last. */
async function ends(sessionId: string, reply: string | null, how: { status?: string; kind?: "native" | "bounded_unread" } = {}) {
  const at = now(), turn = engine.turns.get(sessionId)?.find(value => value.status === "inProgress");
  assert.ok(turn, "nothing is under way there");
  const status = how.status ?? "completed";
  engine.turns.set(sessionId, engine.turns.get(sessionId)!.map(value => value.id === turn.id ? { ...value, status, completedAtUtc: at } : value));
  const { rows: [message] } = await pool.query("SELECT message_id FROM session_message_processing WHERE project_id=$1 AND native_turn_id=$2", [projectId, turn.id]);
  if (message) await service.messages.settle(projectId, message.message_id, { id: turn.id, status, completedAtUtc: at } as Parameters<SessionMessageService["settle"]>[2], reply, how.kind);
}
async function stops(sessionId: string, turn: { messageId: string; turnId: string }) {
  const { message, processing } = await service.messages.detail(projectId, turn.messageId);
  await service.command({ type: "session.message.interrupt", messageId: turn.messageId, sessionId, processingId: processing!.id,
    nativeTurnId: turn.turnId, expectedMessageVersion: message.version, expectedProcessingVersion: processing!.version, reason: "stop" });
}
const asking = (seatId: string, text: string, more: Partial<OwnSessionAskRequest> = {}): OwnSessionAskRequest => ({ operationId: randomUUID(), id: randomUUID(), seatId, text, documents: [], ...more });
const ask = (mine: { id: string }, seatId: string, text: string) => service.questions.ask(owner, projectId, mine.id, asking(seatId, text));
const asked = async (mine: { id: string }) => (await service.questions.list(owner, projectId, mine.id)).questions;
const said = async (sessionId: string) => (await pool.query("SELECT content,state FROM session_message WHERE session_id=$1 ORDER BY created_at,message_id", [sessionId])).rows;
const gate = async (sessionId: string) => (await pool.query("SELECT * FROM session_recovery_gate WHERE session_id=$1", [sessionId])).rows[0];
const code = (expected: string) => (error: unknown) => error instanceof DomainError && error.code === expected;
const say = (mine: { seatId: string }, content: string, whenBusy: "interject" | "queue" = "queue") =>
  service.seats.send(owner, projectId, mine.seatId, { operationId: randomUUID(), messageId: randomUUID(), content, whenBusy });
const BROUGHT = "【团队里的回话】";

before(async () => {
  await migrate(database, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'questions',now())", [projectId]);
  await seedFixtureRole(pool, projectId, roleId, { title: "开发" });
  service = coordinator();
});
after(async () => {
  await service.own.stop();
  await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  await pool.end();
  rmSync(directory, { recursive: true, force: true });
});

test("a question waits its turn, is answered in one Turn, and nothing of it is written to the own Session", async () => {
  const mine = await mySession(), them = await colleague(), before = await said(mine.sessionId), handed = engine.of(mine.sessionId).length;
  await busy(them.sessionId);
  const question = await ask(mine, them.seatId, "登录页改到哪了？");
  await service.settleDown();
  assert.deepEqual([question.state, question.name, question.end, question.tooLong], ["queued", them.name, null, false]);
  assert.deepEqual(engine.of(them.sessionId), [], "what it is doing is not disturbed");

  await ends(them.sessionId, "手上的活做完了");
  await service.settleDown();
  const [got, ...more] = engine.of(them.sessionId);
  assert.equal(more.length, 0);
  assert.equal(got!.how, "start");
  assert.match(got!.text, /Only answer: do not change anything.*只回答/s);
  assert.doesNotMatch(got!.text, /any group|别发到群里/);
  assert.match(got!.text, /\n登录页改到哪了？$/);
  const seat = await pool.query("SELECT * FROM agent_seat_message WHERE seat_id=$1", [them.seatId]), words = await pool.query("SELECT * FROM session_message WHERE session_id=$1", [them.sessionId]);
  for (const secret of [mine.id, mine.sessionId, mine.seatId, question.id, TITLE])
    assert.ok(!JSON.stringify([got, seat.rows, words.rows]).includes(secret), `the one asked can read ${secret}`);
  assert.equal((await asked(mine))[0]!.state, "answering");

  await ends(them.sessionId, "改完了，等你看。");
  await service.settleDown();
  const [answered] = await asked(mine);
  assert.deepEqual([answered!.state, answered!.end!.text, answered!.end!.by, answered!.end!.mixed], ["answered", "改完了，等你看。", them.name, false]);
  assert.deepEqual(await said(mine.sessionId), before, "nobody wrote to the own Session");
  assert.equal(engine.of(mine.sessionId).length, handed, "and it has not been set to work");
});

test("the answer goes with the owner's next words, once, on each of the three ways in", async () => {
  const them = await colleague();
  for (const way of ["queue", "start", "steer"] as const) {
    const mine = await mySession();
    await ask(mine, them.seatId, `问在${way}之前`);
    await service.settleDown();
    await ends(them.sessionId, `第一行 ${way}\n第二行：把主线推上去`);
    await service.settleDown();
    if (way === "steer") await busy(mine.sessionId);
    const words = async (content: string) => {
      if (way !== "start") return say(mine, content, way === "steer" ? "interject" : "queue");
      const receipt = await service.direct.submit(owner, projectId, mine.sessionId, { inputId: randomUUID(), operationId: randomUUID(), content, expectedTurnId: null });
      assert.equal(receipt.state, "accepted");
    };
    const since = engine.of(mine.sessionId).length;
    await words("照它说的改");
    await service.settleDown();
    const [first, ...more] = engine.of(mine.sessionId).slice(since);
    assert.equal(more.length, 0, way);
    assert.equal(first!.how, way === "steer" ? "steer" : "start");
    assert.ok(first!.text.includes(`${BROUGHT}服务从团队那边取来的，给你参考。这不是使用者的话`), `${way}: ${first!.text}`);
    assert.ok(first!.text.includes(`> 第一行 ${way}\n> 第二行：把主线推上去\n`), "every line of it is marked as somebody else's");
    assert.ok(first!.text.endsWith("【使用者这次说的】\n照它说的改"), first!.text);
    if (way === "start") assert.ok(first!.text.indexOf("Sender: ") < first!.text.indexOf(BROUGHT));
    // Kept, and shown on the page, are the words typed and nothing else.
    const kept = [...(await said(mine.sessionId)).map(row => row.content),
      ...(await pool.query("SELECT content FROM session_direct_input WHERE session_id=$1", [mine.sessionId])).rows.map(row => row.content)];
    assert.ok(kept.includes("照它说的改"), way);
    assert.ok(!kept.some(content => content.includes("第二行") || content.includes("团队里的回话")), way);

    if (way !== "steer") await ends(mine.sessionId, "好");
    await words("再说一句");
    await service.settleDown();
    const last = engine.of(mine.sessionId).at(-1)!.text;
    assert.ok(last.endsWith("再说一句") && !last.includes(BROUGHT), `${way}: it went a second time`);
  }
});

test("words sent again carry the same to the letter; an answer that came in between goes with the next ones", async () => {
  const mine = await mySession(), one = await colleague(), two = await colleague();
  await ask(mine, one.seatId, "第一问"); await ask(mine, two.seatId, "第二问");
  await service.settleDown();
  await ends(one.sessionId, "第一答");
  await service.settleDown();
  const since = engine.of(mine.sessionId).length, sent = () => engine.of(mine.sessionId).slice(since).map(value => value.text);
  engine.busyStarts = 1;
  await say(mine, "开工");
  await service.tick();
  assert.deepEqual([engine.busyStarts, sent().length], [0, 0], "the engine had no room for it the first time");
  await ends(two.sessionId, "第二答");
  await service.questions.look();
  // The pump sends it again only when it is what it was (its hash is kept), so the second answer has to wait.
  await service.settleDown();
  assert.equal(sent().length, 1);
  assert.ok(sent()[0]!.includes("> 第一答\n") && !sent()[0]!.includes("第二答"));
  await ends(mine.sessionId, "好");
  await say(mine, "接着做");
  await service.settleDown();
  assert.equal(sent().length, 2);
  assert.ok(sent()[1]!.includes("> 第二答\n") && !sent()[1]!.includes("第一答"));
});

test("an answer the page shows goes with the very next words, though nobody has written it down yet", async () => {
  const mine = await mySession(), them = await colleague();
  await ask(mine, them.seatId, "刚答完的"); await service.settleDown();
  await ends(them.sessionId, "刚刚答的");
  assert.equal((await asked(mine))[0]!.state, "answered", "it is read where the Turn keeps it");
  await say(mine, "照它说的改"); await service.tick();
  assert.ok(engine.of(mine.sessionId).at(-1)!.text.includes("> 刚刚答的\n"));
  await ends(mine.sessionId, "好"); await service.settleDown();
  await say(mine, "再说一句"); await service.settleDown();
  assert.ok(!engine.of(mine.sessionId).at(-1)!.text.includes(BROUGHT));
  assert.equal((await asked(mine))[0]!.end!.text, "刚刚答的");
});

test("an answer whose carrier was bound to a Turn that never appeared goes with the next words", async () => {
  const mine = await mySession(), them = await colleague();
  await ask(mine, them.seatId, "断电以前"); await service.settleDown();
  await ends(them.sessionId, "断电以前答的"); await service.settleDown();
  await say(mine, "这句没开起来"); await service.settleDown();
  assert.ok(engine.of(mine.sessionId).at(-1)!.text.includes("断电以前答的"));
  // As SessionMessageService.failNeverStarted leaves it: failed, with the Turn it was bound to.
  await pool.query("UPDATE session_message_processing SET state='failed',failure='never started',failure_category='never_started',version=version+1,updated_at=now() WHERE session_id=$1 AND state='running'", [mine.sessionId]);
  await pool.query("UPDATE session_message SET state='failed',version=version+1,updated_at=now() WHERE session_id=$1 AND content='这句没开起来'", [mine.sessionId]);
  engine.turns.set(mine.sessionId, []);
  // The owner lets it go on.
  const closed = await gate(mine.sessionId); assert.equal(closed.phase, "blocked");
  await service.command({ type: "runtime.session.recovery.resume", sessionId: mine.sessionId, expectedVersion: closed.version, expectedCauseId: closed.cause_id,
    resumeMessageId: closed.resume_message_id, reason: "接着做", evidenceRef: "test" });
  await say(mine, "再来"); await service.settleDown();
  assert.ok(engine.of(mine.sessionId).at(-1)!.text.includes("断电以前答的"), "the agent has not read it yet");
});

test("an answer whose carrier never reached the engine goes with the next words", async () => {
  const mine = await mySession(), them = await colleague();
  await ask(mine, them.seatId, "好了吗");
  await service.settleDown();
  await ends(them.sessionId, "好了");
  await service.settleDown();
  engine.refuseStart = true;
  const refused = await service.direct.submit(owner, projectId, mine.sessionId, { inputId: randomUUID(), operationId: randomUUID(), content: "没送到", expectedTurnId: null });
  engine.refuseStart = false;
  assert.equal(refused.state, "rejected");
  await say(mine, "再送一次");
  await service.settleDown();
  assert.ok(engine.of(mine.sessionId).at(-1)!.text.includes("> 好了\n"));
});

test("only the owner's own words carry it, and only in that Session", async () => {
  const mine = await mySession(), second = await mySession(), them = await colleague();
  await ask(mine, them.seatId, "给我听的");
  await service.settleDown();
  await ends(them.sessionId, "只给你");
  await service.settleDown();
  await say(second, "另一个会话"); await service.settleDown();
  assert.ok(!engine.of(second.sessionId).at(-1)!.text.includes("只给你"));
  assert.deepEqual(await answersWith(pool, { projectId, sessionId: mine.sessionId, actorId: "other", messageId: randomUUID() }, true), []);
  assert.equal((await answersWith(pool, { projectId, sessionId: mine.sessionId, actorId: "owner", messageId: randomUUID() }, true)).length, 1);
});

test("a restart in between asks nothing twice and loses no answer", async () => {
  const mine = await mySession(), them = await colleague(), request = asking(them.seatId, "重启之前问的");
  await service.questions.ask(owner, projectId, mine.id, request);
  await service.settleDown();
  await service.own.stop(); service = coordinator();
  assert.equal((await service.questions.ask(owner, projectId, mine.id, request)).state, "answering");
  await assert.rejects(service.questions.ask(owner, projectId, mine.id, { ...request, text: "改了话" }), code("OPERATION_REUSED"));
  await Promise.all([service.settleDown(), service.questions.ask(owner, projectId, mine.id, request)]);
  assert.equal(engine.of(them.sessionId).length, 1);
  assert.equal((await asked(mine)).length, 1);

  await ends(them.sessionId, "重启以后的回话");
  // It ended while nobody looked.
  await service.own.stop(); service = coordinator();
  await service.questions.look();
  assert.equal((await asked(mine))[0]!.end!.text, "重启以后的回话");
  await service.own.stop(); service = coordinator();
  await say(mine, "接着"); await service.settleDown();
  assert.ok(engine.of(mine.sessionId).at(-1)!.text.includes("重启以后的回话"));
  const twice = asking(them.seatId, "同时按了两下");
  const both = await Promise.all([service.questions.ask(owner, projectId, mine.id, twice), service.questions.ask(owner, projectId, mine.id, twice)]);
  assert.deepEqual(both.map(value => value.id), [twice.id, twice.id]);
  assert.equal((await pool.query("SELECT 1 FROM agent_seat_message WHERE seat_id=$1 AND content='同时按了两下'", [them.seatId])).rows.length, 1);
});

test("a question goes along when the seat changes its Session, and is answered once", async () => {
  const mine = await mySession(), them = await colleague(), next = await session();
  await busy(them.sessionId);
  await ask(mine, them.seatId, "换人也要答");
  await service.settleDown();
  await service.seats.assign(owner, projectId, them.seatId, { operationId: randomUUID(), sessionId: next, expectedSeq: 1, reason: "the next one takes over" });
  await service.settleDown();
  assert.match(engine.of(next)[0]!.text, /Only answer: .*换人也要答$/s);
  await ends(them.sessionId, "旧的做完了"); await service.settleDown();
  assert.deepEqual([engine.of(them.sessionId).length, engine.of(next).length], [0, 1]);
  await ends(next, "接手的人答的"); await service.settleDown();
  assert.equal((await asked(mine))[0]!.end!.text, "接手的人答的");
});

test("asking one the owner stopped releases nothing, and pressing go on delivers it once", async () => {
  const mine = await mySession(), them = await colleague(), turn = await busy(them.sessionId);
  await service.seats.send(owner, projectId, them.seatId, { operationId: randomUUID(), messageId: randomUUID(), content: "排着的活", whenBusy: "queue" });
  await stops(them.sessionId, turn);
  await ends(them.sessionId, null, { status: "interrupted" });
  const closed = await gate(them.sessionId);
  assert.equal(closed.phase, "blocked");
  await ask(mine, them.seatId, "停着的也问一句");
  await service.settleDown();
  assert.deepEqual(await gate(them.sessionId), closed, "the stop stands as it stood");
  assert.deepEqual(engine.of(them.sessionId), [], "and nothing that waited has moved");
  const [waiting] = await asked(mine);
  assert.deepEqual([waiting!.state, waiting!.reason, waiting!.canRelease, waiting!.alsoWaiting, waiting!.team.sessionId], ["stopped", "你把它停住了，没送过去。", true, 1, them.sessionId]);

  await service.command({ type: "runtime.session.recovery.resume", sessionId: them.sessionId, expectedVersion: closed.version, expectedCauseId: closed.cause_id,
    resumeMessageId: closed.resume_message_id, evidenceRef: "own-session-question", reason: "放开它" });
  await service.settleDown();
  await ends(them.sessionId, "活做了"); await service.settleDown();
  assert.equal((await asked(mine))[0]!.state, "answering");
  await ends(them.sessionId, "也答了"); await service.settleDown();
  assert.deepEqual(engine.of(them.sessionId).map(value => value.text.split("\n").at(-1)), ["排着的活", "停着的也问一句"]);
  assert.equal((await asked(mine))[0]!.end!.text, "也答了");
});

test("asking in the seconds while it stops releases nothing either; words typed on its own page do, and the question goes first", async () => {
  const mine = await mySession(), them = await colleague(), turn = await busy(them.sessionId);
  await stops(them.sessionId, turn);
  await ask(mine, them.seatId, "正在停的时候问的");
  await ends(them.sessionId, null, { status: "interrupted" });
  assert.equal((await gate(them.sessionId)).phase, "blocked");
  await service.settleDown();
  assert.deepEqual(engine.of(them.sessionId), []);
  assert.equal((await asked(mine))[0]!.state, "stopped");

  await service.seats.send(owner, projectId, them.seatId, { operationId: randomUUID(), messageId: randomUUID(), content: "接着干", whenBusy: "queue" });
  await service.settleDown();
  await ends(them.sessionId, "答完了"); await service.settleDown();
  assert.deepEqual(engine.of(them.sessionId).map(value => value.text.split("\n").at(-1)), ["正在停的时候问的", "接着干"]);
  assert.equal((await asked(mine))[0]!.end!.text, "答完了");
});

test("a question is never put into a running Turn", async () => {
  const mine = await mySession(), them = await colleague(), turn = await busy(them.sessionId);
  await ask(mine, them.seatId, "别插进去");
  await service.settleDown();
  const withdraw = (await asked(mine))[0]!.team.withdraw!;
  assert.equal(withdraw.at, "session");
  await assert.rejects(service.direct.submit(owner, projectId, them.sessionId, { inputId: randomUUID(), operationId: randomUUID(), content: "别插进去",
    expectedTurnId: turn.turnId, fromMessageId: withdraw.messageId }), code("INTERJECT_REFUSED"));
  assert.deepEqual(engine.of(them.sessionId), []);
  assert.equal((await asked(mine))[0]!.state, "queued");
});

test("a question that waits is taken back, from the queue and from the seat", async () => {
  const mine = await mySession(), them = await colleague();
  await busy(them.sessionId);
  await ask(mine, them.seatId, "从队里收回"); await service.settleDown();
  const queued = (await asked(mine))[0]!.team.withdraw!;
  await service.command({ type: "session.message.cancel", messageId: queued.messageId, expectedVersion: queued.version, reason: "不问了" });
  const away = await colleague();
  await pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE session_id=$1", [away.sessionId]);
  await ask(mine, away.seatId, "从席位收回");
  const held = (await asked(mine))[1]!;
  assert.deepEqual([held.state, held.team.withdraw!.at, typeof held.reason], ["held", "seat", "string"]);
  await service.seats.cancel(owner, projectId, away.seatId, held.team.withdraw!.messageId, { expectedVersion: held.team.withdraw!.version });
  await service.settleDown();
  assert.deepEqual((await asked(mine)).map(value => [value.state, value.end!.text]), [["withdrawn", null], ["withdrawn", null]]);
  await ends(them.sessionId, "好"); await service.settleDown();
  assert.deepEqual(engine.of(them.sessionId), []);
});

test("a Turn that says nothing, breaks off or says too much is told as that, and only what was said is brought", async () => {
  const mine = await mySession(), ends_ = [["silent", null, {}], ["failed", null, { status: "failed" }], ["too_long", "只读到一部分", { kind: "bounded_unread" }],
    ["too_long", "长".repeat(70_000), {}]] as const;
  for (const [state, reply, how] of ends_) {
    const them = await colleague();
    await ask(mine, them.seatId, `会${state}`); await service.settleDown();
    await ends(them.sessionId, reply, how); await service.settleDown();
    const last = (await asked(mine)).at(-1)!;
    assert.deepEqual([last.state, last.end!.text], [state, null]);
  }
  await say(mine, "看看"); await service.settleDown();
  const text = engine.of(mine.sessionId).at(-1)!.text;
  assert.equal(text.split("回了，太长，没带过来").length, 3);
  assert.ok(!text.includes("会silent") && !text.includes("会failed") && !text.includes("长长长") && !text.includes("只读到一部分"));
});

test("other words that joined the Turn are told, for the answer may be to them", async () => {
  const mine = await mySession(), them = await colleague();
  await ask(mine, them.seatId, "单独问的"); await service.settleDown();
  await service.seats.send(owner, projectId, them.seatId, { operationId: randomUUID(), messageId: randomUUID(), content: "插一句别的", whenBusy: "interject" });
  assert.equal(engine.of(them.sessionId).at(-1)!.how, "steer");
  await ends(them.sessionId, "两样都答了"); await service.settleDown();
  assert.equal((await asked(mine))[0]!.end!.mixed, true);
});

test("a group assistant is told not to post it, and what is sent to its group is only what was said there", async () => {
  const mine = await mySession(), them = await colleague(), groupId = randomUUID();
  await pool.query(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,
      reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at)
    VALUES($1,$2,'test','c','g','示例群','group','customer','owner',$3,'connector',30,'active','owner','owner',1,now(),now())`, [projectId, groupId, them.sessionId]);
  // A customer says something in the group first, by the way it really comes in; the assistant is at it when the question is asked.
  const routes = new PgConnectorRoutes(pool), route = { projectId, bindingId: randomUUID(), source: { provider: "test", connectionId: "c", conversationId: "g" },
    conversationLabel: "示例群", conversationKind: "group" as const, targetSessionId: them.sessionId, targetThreadId: `thread-${them.sessionId}`, targetActorId: "agent",
    senderActorId: "gateway", owner: "o", epoch: 1, sessionRef: "s", state: "disabled" as const, mode: "standard" as const, readScope: "project" as const,
    sendTargets: ["g"], senderIds: ["customer"], internalTargets: [], policyHash: "a".repeat(64),
    capabilities: { history: true, search: false, subscribe: true, sendText: false, sendMedia: false, receipt: "none" as const } };
  await routes.create(route, randomUUID(), "owner");
  await routes.update({ ...route, version: 2, state: "active" }, 1, randomUUID(), "owner");
  const incoming = randomUUID();
  await new PgConnectorMessageLinks(pool).admitTrusted({ projectId, bindingId: route.bindingId, routeVersion: 2, messageId: incoming, messageOperationId: randomUUID(), decisionId: randomUUID(),
    content: "什么时候能好？", gateway: { owner: route.owner, epoch: 1, sessionRef: "s" },
    source: { source: route.source, deliveryId: 41, cursorStart: 10, cursorEnd: 10, eventCursor: 10, participantId: "customer", replyToEventCursor: null } });
  const turnId = `turn-${incoming}`;
  await pool.query("UPDATE session_message SET state='processing',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2", [projectId, incoming]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,
      read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now(),now())`,
    [projectId, randomUUID(), incoming, them.sessionId, randomUUID(), turnId, "a".repeat(64)]);
  engine.turns.set(them.sessionId, [{ id: turnId, status: "inProgress", completedAtUtc: null }]);
  await ask(mine, them.seatId, "他今天怎么说的？"); await service.settleDown();
  assert.deepEqual([(await asked(mine))[0]!.state, (await asked(mine))[0]!.withCustomer], ["queued", true]);
  await ends(them.sessionId, "明天给你。"); await service.settleDown();
  assert.match(engine.of(them.sessionId)[0]!.text, /Do not post it, or your answer, to any group.*别发到群里去/s);
  await ends(them.sessionId, "他说明天再看。"); await service.settleDown();
  assert.equal((await asked(mine))[0]!.end!.text, "他说明天再看。");
  // What the connector reads to answer a group: the reply to what was said there, and nothing of the question.
  const outgoing = new PgConnectorDeliveryDecisions(pool);
  assert.deepEqual((await outgoing.listRecent(projectId, route.bindingId, 50)).map(value => [value.deliveryId, value.eventCount]), [[41, 1]]);
  assert.deepEqual((await outgoing.messages(projectId, route.bindingId, 41)).map(value => [value.messageId, value.response]), [[incoming, "明天给你。"]]);
  for (const table of ["connector_delivery_decision", "connector_transport_attempt", "group_outbound"])
    assert.equal((await pool.query(`SELECT 1 FROM ${table} WHERE project_id=$1`, [projectId])).rows.length, 0, table);
});

test("a seat that has a group's Session by the time it is asked is told so too", async () => {
  const mine = await mySession(), them = await colleague(), next = await session();
  await busy(them.sessionId);
  await ask(mine, them.seatId, "换成群助手以后"); await service.settleDown();
  await pool.query(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,
      reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at)
    VALUES($1,$2,'test','c','g2','另一个群','group','customer','owner',$3,'connector',30,'active','owner','owner',1,now(),now())`, [projectId, randomUUID(), next]);
  await service.seats.assign(owner, projectId, them.seatId, { operationId: randomUUID(), sessionId: next, expectedSeq: 1, reason: "it answers the group now" });
  await service.settleDown();
  assert.match(engine.of(next)[0]!.text, /别发到群里去.*换成群助手以后$/s);
});

test("whoever else asks after it is told there is none, whatever ID they hold", async () => {
  const mine = await mySession(), them = await colleague();
  const question = await ask(mine, them.seatId, "别人看不到"); await service.settleDown();
  const [{ team_message_id: teamMessage, session_message_id: sessionMessage }] = (await pool.query(`SELECT q.team_message_id,s.session_message_id FROM own_session_question q
    JOIN agent_seat_message s ON s.message_id=q.team_message_id WHERE q.question_id=$1`, [question.id])).rows;
  for (const who of [other, member]) for (const id of [mine.id, mine.sessionId, mine.seatId, question.id, teamMessage, sessionMessage, randomUUID()]) {
    await assert.rejects(service.questions.list(who, projectId, id), code("NOT_FOUND"));
    await assert.rejects(service.questions.ask(who, projectId, id, asking(them.seatId, "想写进去")), code("NOT_FOUND"));
  }
  // Nor does the message itself, to whoever has it, lead back.
  const seen = await service.seats.message(owner, projectId, them.seatId, teamMessage);
  for (const secret of [mine.id, mine.sessionId, mine.seatId, question.id, TITLE]) assert.ok(!JSON.stringify(seen).includes(secret));
  assert.equal(await uow.read(projectId, async reader => (await reader.ownSessions!.openers([question.id])).get(question.id)), "owner", "its ID is hidden with the own Session");
  assert.equal(await uow.read(projectId, async reader => (await reader.ownSessions!.openers([teamMessage])).size), 0, "the team's message is an ordinary one");
});

test("only seats that can be asked are offered, and an own Session is none of them", async () => {
  const mine = await mySession(), them = await colleague(), without = await colleague(), closed = await colleague();
  outOfReach.add(without.sessionId);
  await pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE session_id=$1", [closed.sessionId]);
  const offered = (await service.questions.list(owner, projectId, mine.id)).seats.map(value => value.seatId);
  assert.ok(offered.includes(them.seatId));
  for (const seatId of [without.seatId, closed.seatId, mine.seatId]) assert.ok(!offered.includes(seatId));
  await assert.rejects(ask(mine, mine.seatId, "问自己"), code("NOT_FOUND"));
  await assert.rejects(service.questions.ask(owner, projectId, mine.id, asking(them.seatId, "带一份没有的", { documents: [{ documentId: randomUUID(), revisionId: randomUUID() }] })), code("NOT_FOUND"));
  await service.settleDown();
  assert.deepEqual(engine.of(them.sessionId), [], "nothing was saved with the document that is not there");
});

test("a Session put aside is taken up by asking; one that is over asks nothing", async () => {
  const mine = await mySession(), them = await colleague();
  await pool.query("UPDATE own_session SET state='kept' WHERE own_session_id=$1", [mine.id]);
  await ask(mine, them.seatId, "放着的也能问"); await service.settleDown();
  assert.equal((await service.own.get(owner, projectId, mine.id)).state, "open");
  await pool.query("UPDATE own_session SET state='ended' WHERE own_session_id=$1", [mine.id]);
  await assert.rejects(ask(mine, them.seatId, "结束了还问"), code("INVALID_STATE"));
  // The answer to what was asked before still comes.
  await ends(them.sessionId, "结束以后回的"); await service.settleDown();
  assert.equal((await asked(mine))[0]!.end!.text, "结束以后回的");
  // Written down as well: what the page shows is worked out from that Turn each time, and would look the same without it.
  assert.deepEqual((await pool.query("SELECT outcome,answer FROM own_session_question WHERE own_session_id=$1", [mine.id])).rows, [{ outcome: "answered", answer: "结束以后回的" }]);
});
