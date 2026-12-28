// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import { SessionSteerLock } from "../../../apps/coordinator/src/runtime/session-steer-lock.js";
import { RuntimeServerError } from "@evoloop/contracts/runtime";
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import type { DirectInputCapability, DirectInputReceipt } from "@evoloop/contracts/direct-input";
import { DomainError } from "@evoloop/contracts/ports";
import { RATE_LIMITED_GATE_WAIT_MS, RATE_LIMIT_RETRY_DELAYS_MS } from "@evoloop/contracts/provider-hold";
import { inSeatSegment, seatEntryTime } from "@evoloop/contracts/seats";
import { WorkflowService } from "@evoloop/core";
import { SessionObservationService } from "@evoloop/core/session-observation";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { projectEventHead, readProjectEvents, seatSessions } from "../src/project-events.ts";
import { heldSeatProjects, seatMainSession } from "../src/seats.ts";
import { readRecoveryHold } from "../src/session-recovery.ts";
import { RuntimeLocalBusyError } from "@evoloop/adapter-codex-app-server";
import { PgDirectInputs } from "../src/direct-input.ts";
import { DirectInputService } from "../../../apps/coordinator/src/direct-input/service.ts";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { missingGrants } from "../../../apps/coordinator/src/seats/grants.ts";
import { readTeamCompositions } from "../../../apps/coordinator/src/team-composition.ts";
import { SessionTimelineService } from "../../../apps/coordinator/src/session-timeline/index.ts";
import { SeatService, type SeatServiceDeps } from "../../../apps/coordinator/src/seats/service.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(url).pathname.slice(1)))
  throw new Error("Agent seat PG tests require a dedicated evoloop_*_test database");
const schema = `el_seats_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const projectId = randomUUID(), roleId = randomUUID();
const owner: Principal = { actorId: "owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], identityKind: "human" };
const identities: AuthConfig = [{ token: "t".repeat(40), actorId: "owner", projectIds: [projectId],
  permissions: ["task", "document", "session", "management"], identityKind: "human" }];
const now = () => new Date().toISOString();

/** Sessions the sender has no grant for, the actor each Session signs as, and what the interjection service answers. */
const noGrant = new Set<string>(), signs = new Map<string, string>(), grants: Array<{ projectId: string; sessionId: string; senderActorId: string; enabled: boolean }> = [];
let capability: DirectInputCapability = { available: false, mode: null, expectedTurnId: null, reasonCode: "NATIVE_UNAVAILABLE", observedAt: now() };
const interjected: Array<{ sessionId: string; content: string }> = [];

const uow = new PostgresUnitOfWork(pool);
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
  communicationCheck: async (_reader, request) => {
    if (request.action === "message" && request.sessionId && noGrant.has(request.sessionId))
      throw new DomainError("MESSAGE_GRANT_MISSING", "no grant");
  },
  memberRegistered: async () => true,
  sessionLineBusinessActor: async (_project, sessionId) => signs.get(sessionId) ?? null });
type Guard = Parameters<typeof workflow.execute>[4];
const post = (principal: Principal, command: unknown, guard?: Guard) =>
  workflow.execute(principal, command as Parameters<typeof workflow.execute>[1], [], undefined, guard, true, false);
const deps = { uow, execute: post,
  authority: async (_principal: Principal, _project: string, sessionId: string) =>
    noGrant.has(sessionId) ? { code: "MESSAGE_GRANT_MISSING", message: "no grant" } : null,
  revision: async () => JSON.stringify([[...noGrant], [...signs]]),
  directInput: {
    capability: async () => capability,
    submit: async (_principal, _project, sessionId, command) => {
      interjected.push({ sessionId, content: command.content });
      return { inputId: command.inputId, sessionId, state: "accepted" } as unknown as DirectInputReceipt;
    },
    get: async () => { throw new DomainError("NOT_FOUND", "none"); },
  },
  grants: async () => ({ messagesEnabled: true, fromTeam: false, hubGrant: () => false, sessionMessages: { grants } }),
  identities: async () => identities, posted: () => {}, canWrite: () => true, now,
  signer: async (_project: string, sessionId: string) => signs.get(sessionId) ?? null } as unknown as SeatServiceDeps;
const seats = new SeatService(deps);
/** The same seats behind a service that can only be read, for its database is newer than it. */
const readingSeats = () => new SeatService({ ...deps, canWrite: () => false, readOnly: true });

async function session(actorId = "agent") {
  const id = randomUUID();
  signs.set(id, actorId);
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/seat-test','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,
    [projectId, id, roleId, `thread-${id}`, `native-${id}`, randomUUID()]);
  return id;
}
const close = (sessionId: string) => pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE project_id=$1 AND session_id=$2", [projectId, sessionId]);
async function register(name: string, sessionId?: string) {
  const seatId = randomUUID();
  await seats.register(owner, projectId, { operationId: randomUUID(), seatId, roleId, name, ...(sessionId ? { sessionId } : {}), reason: "test" });
  return seatId;
}
const send = (seatId: string, content: string, whenBusy: "interject" | "queue" = "interject") =>
  seats.send(owner, projectId, seatId, { operationId: randomUUID(), messageId: randomUUID(), content, whenBusy });
/** The words queued or running in a Session, in the order it will read them. */
const inSession = async (sessionId: string) => (await pool.query(`SELECT content,state FROM session_message WHERE project_id=$1 AND session_id=$2
  ORDER BY created_at,message_id`, [projectId, sessionId])).rows.map(row => `${row.content}:${row.state}`);
/** A message whose Turn is under way: the Session is busy. */
// Stamped a second back: the commands stamp these rows with this process's millisecond clock, and a stamp may not go backwards.
async function running(sessionId: string, content: string) {
  const messageId = randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner',$5,'processing',1,now() - interval '1 minute',now() - interval '1 second')`, [projectId, messageId, randomUUID(), sessionId, content]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now() - interval '1 second',now() - interval '1 second')`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), `turn-${messageId}`, "a".repeat(64)]);
  return messageId;
}
const PLAIN = /^[^A-Za-z]*$/;

before(async () => {
  await migrate(url!, schema);
  const createOperation = randomUUID(), later = new Date(Date.now() + 14 * 86400000).toISOString();
  const created = await workflow.execute(owner, { type: "project.create", projectId, operationId: createOperation, title: "Seat test" });
  assert.equal(created.status, "applied");
  const role = await workflow.execute(owner, { type: "role.bootstrap", projectId, operationId: randomUUID(), roleId,
    projectCreateOperationId: createOperation, reason: "test", proposal: { title: "Lead", roleClass: "system", templateKey: "lead", goal: "g",
      independentResponsibility: "r", ownerScope: "project", inputs: ["goals"], writableAssets: [], deliverables: ["plan"], triggers: ["message"],
      workflow: "w", handoffBoundary: "h", evidence: [
        { kind: "backlog", observation: "o", sourceRef: `project:${projectId}`, observedAtUtc: now() },
        { kind: "effect", observation: "o", sourceRef: "s", observedAtUtc: now() },
        { kind: "cost", observation: "o", sourceRef: "s", observedAtUtc: now() }],
      alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind =>
        ({ kind: kind as "method", assessment: "a", estimatedCost: "low" })),
      baseline: "b", expectedEffect: "e", costLimit: "c", trialDays: 14, reviewAtUtc: later, exitCriteria: "x" } });
  assert.equal(role.status, "applied");
});
after(async () => {
  await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  await pool.end();
});

test("changing the main Session keeps one chat: queued words move in order, the running one stays", async () => {
  const a = await session(), b = await session();
  const seatId = await register("keeper", a);
  await running(a, "running");
  capability = { ...capability, reasonCode: "NATIVE_STEER_UNAVAILABLE" };
  const first = await send(seatId, "first"), second = await send(seatId, "second");
  assert.equal(first.state, "sent");
  assert.equal(first.waiting?.code, "STEER_UNSUPPORTED");
  grants.push({ projectId, sessionId: a, senderActorId: "owner", enabled: true });

  const preview = await seats.preview(owner, projectId, seatId, b);
  assert.deepEqual(preview.transfers.map(item => item.leftReason), ["IN_PROGRESS", null, null]);
  assert.deepEqual(preview.missingGrants.map(gap => [gap.kind, gap.actorId]), [["message", "owner"]]);
  assert.deepEqual(await inSession(b), [], "a preview writes nothing");

  const operationId = randomUUID();
  const changed = await seats.assign(owner, projectId, seatId, { operationId, sessionId: b, expectedSeq: 1, reason: "the first one is full" });
  assert.deepEqual(await inSession(a), ["running:processing", "first:cancelled", "second:cancelled"]);
  assert.deepEqual(await inSession(b), ["first:queued", "second:queued"]);
  assert.deepEqual(changed.segments.map(segment => [segment.seq, segment.sessionKey]), [[2, `owned:${b}`], [1, `owned:${a}`]]);
  assert.equal(changed.segments[0]!.from, changed.segments[1]!.to);
  assert.equal(changed.segments[1]!.from, null);
  assert.equal(changed.segments[0]!.handover?.reason, "the first one is full");
  assert.deepEqual(changed.segments[0]!.handover?.missingGrants.map(gap => gap.kind), ["message"]);
  assert.deepEqual(changed.segments[0]!.handover?.transfers.map(item => [item.leftReason, item.toMessageId !== null]),
    [["IN_PROGRESS", false], [null, true], [null, true]]);
  const moved = await seats.message(owner, projectId, seatId, second.messageId);
  assert.equal(moved.sessionKey, `owned:${b}`);
  assert.equal(moved.sessionMessageId, changed.segments[0]!.handover!.transfers[2]!.toMessageId);

  const replay = await seats.assign(owner, projectId, seatId, { operationId, sessionId: b, expectedSeq: 1, reason: "the first one is full" });
  assert.equal(replay.segments.length, 2);
  assert.deepEqual(await inSession(b), ["first:queued", "second:queued"]);
  await assert.rejects(seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: a, expectedSeq: 1, reason: "x" }),
    { code: "SEAT_CHANGED" });
  const older = await seats.detail(owner, projectId, seatId, { limit: 1 });
  assert.equal(older.olderSeq, 2);
  assert.deepEqual((await seats.detail(owner, projectId, seatId, { limit: 1, beforeSeq: 2 })).segments.map(segment => [segment.seq, segment.to]),
    [[1, changed.segments[1]!.to]]);
  await assert.rejects(pool.query("UPDATE agent_seat_tenure SET reason='changed' WHERE project_id=$1", [projectId]), /immutable|cannot/i);
});

test("the preview's seat lookup: only a team seat's current main Session, with its runtime state and directory", async () => {
  const a = await session(), b = await session();
  const seatId = await register("previewed", a);
  assert.deepEqual(await seatMainSession(pool, projectId, a), { seatId, state: "ready", cwd: "/tmp/seat-test" });
  assert.equal(await seatMainSession(pool, projectId, b), null, "no seat has it as main");
  assert.equal(await seatMainSession(pool, randomUUID(), a), null, "another project");
  await seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "replaced" });
  assert.equal(await seatMainSession(pool, projectId, a), null, "replaced as the seat's main Session");
  await close(b);
  assert.equal((await seatMainSession(pool, projectId, b))?.state, "closed", "closed: the gate refuses it");
  await pool.query("UPDATE agent_seat SET kind='own' WHERE project_id=$1 AND seat_id=$2", [projectId, seatId]);
  assert.equal(await seatMainSession(pool, projectId, b), null, "an own seat is not a team seat");
  await pool.query("UPDATE agent_seat SET kind='team' WHERE project_id=$1 AND seat_id=$2", [projectId, seatId]);
});

test("words for a closed Session are kept with a plain reason and go out in order after the change", async () => {
  const a = await session(), b = await session();
  const seatId = await register("closed-one", a);
  await close(a);
  const first = await send(seatId, "one"), second = await send(seatId, "two"), third = await send(seatId, "three");
  assert.equal(first.state, "held");
  assert.equal(first.held?.code, "SESSION_CLOSED");
  assert.equal(second.held?.code, "EARLIER_MESSAGE_HELD");
  for (const message of [first, second]) for (const text of [message.held!.reason, ...message.held!.actions]) assert.match(text, PLAIN);
  await seats.deliverHeld(projectId);
  assert.deepEqual((await seats.held(owner, projectId, seatId)).map(message => message.content), ["one", "two", "three"]);
  assert.deepEqual(await inSession(a), []);

  const stranger: Principal = { actorId: "stranger", projectIds: [projectId], permissions: ["session"] };
  await assert.rejects(seats.cancel(stranger, projectId, seatId, third.messageId, { expectedVersion: third.version }), { code: "FORBIDDEN" });
  const held = (await seats.held(owner, projectId, seatId))[2]!;
  assert.equal((await seats.cancel(owner, projectId, seatId, third.messageId, { expectedVersion: held.version })).state, "cancelled");

  await seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "replace the closed one" });
  assert.deepEqual(await inSession(b), ["one:queued", "two:queued"]);
  assert.equal((await seats.list(owner, projectId)).find(seat => seat.seatId === seatId)!.heldCount, 0);
});

test("without a grant the words wait and go out once it is there", async () => {
  const a = await session();
  const seatId = await register("ungranted", a);
  noGrant.add(a);
  const message = await send(seatId, "please");
  assert.equal(message.held?.code, "MESSAGE_GRANT_MISSING");
  assert.match(message.held!.reason, PLAIN);
  noGrant.delete(a);
  await seats.deliverHeld(projectId);
  assert.equal((await seats.message(owner, projectId, seatId, message.messageId)).state, "sent");
  assert.deepEqual(await inSession(a), ["please:queued"]);
});

test("a successor the service cannot identify is listed, and its words are kept with that reason", async () => {
  const a = await session(), b = await session();
  const seatId = await register("unnamed", a);
  signs.delete(b); noGrant.add(b);
  assert.deepEqual((await seats.preview(owner, projectId, seatId, b)).missingGrants.map(gap => [gap.kind, gap.actorId]), [["recipient", null]]);
  await seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "x" });
  const message = await send(seatId, "are you there");
  assert.equal(message.held?.code, "RECIPIENT_UNIDENTIFIED");
  assert.match(message.held!.reason, PLAIN);
  signs.set(b, "agent"); noGrant.delete(b);
  await seats.deliverHeld(projectId);
  assert.deepEqual(await inSession(b), ["are you there:queued"]);
});

test("while the agent is busy the words are interjected, or queued and said to be", async () => {
  const a = await session();
  const seatId = await register("busy-one", a);
  await running(a, "work");
  capability = { available: true, mode: "steer", expectedTurnId: "turn", reasonCode: "READY_TO_STEER", observedAt: now() };
  const steered = await send(seatId, "look at this too");
  assert.equal(steered.delivery, "interjected");
  assert.deepEqual(interjected, [{ sessionId: a, content: "look at this too" }]);
  const queued = await send(seatId, "after that", "queue");
  assert.equal(queued.delivery, "posted");
  assert.equal(queued.waiting?.code, "SESSION_BUSY");
  assert.equal(interjected.length, 1);
  capability = { available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_GRANT_MISSING", observedAt: now() };
  assert.equal((await send(seatId, "and this")).waiting?.code, "STEER_NOT_GRANTED");
  // Whether there is a grant is not known while its section is wrong: only that the agent is busy is said.
  capability = { ...capability, reasonCode: "CONFIGURATION_SECTION_CLOSED" };
  assert.equal((await send(seatId, "and that")).waiting?.code, "SESSION_BUSY");
});

test("interjecting goes through the real direct input service, and a refused one is queued once", async () => {
  const a = await session();
  const seatId = await register("steered", a);
  const primary = await running(a, "long work"), turn = { id: `turn-${primary}`, status: "inProgress" as const, completedAtUtc: null };
  const binding = { projectId, sessionId: a, roleId, cwd: "/tmp/seat-test", authorizationScope: "project", nativeThreadId: `thread-${a}`,
    nativeSessionId: `native-${a}`, owner: "evoloop-codex-app-server" as const,
    resumeProfile: { actorId: "agent", model: null, sandbox: "danger-full-access" as const, approvalPolicy: "never" as const } };
  const writes: string[] = [];
  let refuse = false;
  const runtime = { isReady: () => true, registerBinding: async () => {}, qualifyConversationThread: async () => ({ available: true, reason: "", fingerprint: "a".repeat(64) }),
    capabilities: () => ({ delivery: { midTurnInput: true, idleTurnStart: true } }) as never,
    startConversationTurn: async () => turn,
    steerTurn: async (_binding: unknown, _turnId: string, content: string) => {
      if (refuse) throw Object.assign(new Error("refused"), { category: "not_steerable" });
      writes.push(content);
      return { turnId: turn.id, itemId: null };
    },
    listTurns: async () => ({ data: [turn], nextCursor: null }), listItems: async () => ({ data: [], nextCursor: null }) };
  const direct = new DirectInputService({ store: new PgDirectInputs(pool), runtime: () => runtime, canWrite: () => true, bindingFor: async () => binding,
    admission: async () => ({ binding, grant: { projectId, sessionId: a, senderActorId: "owner", receiverRoleId: roleId, receiverActorId: "agent",
      cwd: "/tmp/seat-test", maxTurns: 5, enabled: true, canSteer: true, canStart: true } }) });
  const real = new SeatService({ ...deps, directInput: direct });
  const say = (content: string) => real.send(owner, projectId, seatId, { operationId: randomUUID(), messageId: randomUUID(), content, whenBusy: "interject" });
  const steered = await say("one more thing");
  assert.deepEqual([steered.state, steered.delivery, steered.sessionMessageId], ["sent", "interjected", steered.messageId]);
  assert.deepEqual(writes, ["one more thing"]);
  assert.deepEqual(await inSession(a), ["long work:processing"], "interjected words are not also queued");
  refuse = true;
  const second = await say("and another");
  const inputs = (await pool.query("SELECT input_id,state FROM session_direct_input WHERE project_id=$1 AND session_id=$2 AND input_id=$3",
    [projectId, a, second.messageId])).rows;
  assert.equal(inputs.length, 1);
  // Whatever the runtime answered, the words are in exactly one place and the seat says which.
  const queued = (await inSession(a)).filter(value => value.startsWith("and another")).length;
  assert.equal(second.state, "sent");
  assert.equal(queued, second.delivery === "posted" ? 1 : 0);
  assert.equal(writes.length, 1);
});

test("team seats follow team.yml, and can only be moved there", async () => {
  const a = await session("first-agent"), b = await session("second-agent");
  const member = (name: string, actorId: string, sessionId: string) => ({ name, roleId, actorId, sessionId });
  const configure = async (expectedVersion: number, members: ReturnType<typeof member>[]) => workflow.execute(owner, { type: "team.configure",
    projectId, operationId: randomUUID(), expectedVersion, reason: `version ${expectedVersion + 1}`, spec: { members, routes: [] } });
  assert.equal((await configure(0, [member("lead", "first-agent", a), member("dev", "second-agent", b)])).status, "applied");
  const lead = await register("lead", a), dev = await register("dev", b);
  await running(a, "lead work");
  await send(lead, "for the lead", "queue");

  await assert.rejects(seats.assign(owner, projectId, lead, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "x" }),
    { code: "SEAT_FOLLOWS_TEAM" });
  // The two swap Sessions: each signs with its own identity, so the signing identities swap with the manifest.
  signs.set(a, "second-agent"); signs.set(b, "first-agent");
  const applied = await configure(1, [member("lead", "first-agent", b), member("dev", "second-agent", a)]);
  assert.equal(applied.status, "applied");
  assert.ok(applied.status === "applied" && applied.notices?.some(notice => notice.includes("lead")), "the running message is reported as left");
  const leadDetail = await seats.detail(owner, projectId, lead, { limit: 5 }), devDetail = await seats.detail(owner, projectId, dev, { limit: 5 });
  assert.equal(leadDetail.seat.sessionKey, `owned:${b}`);
  assert.equal(devDetail.seat.sessionKey, `owned:${a}`);
  assert.equal(leadDetail.segments[0]!.handover?.fromSessionKey, `owned:${a}`);
  assert.equal(leadDetail.seat.current?.source, "team");
  await seats.deliverHeld(projectId);
  assert.deepEqual(await inSession(b), ["for the lead:queued"]);
});

test("seats are previewed from team history and written only for the previewed hash", async () => {
  const a = await session("third-agent"), b = await session("third-agent");
  const current = (await pool.query("SELECT version,spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [projectId])).rows[0];
  let version = current.version as number;
  for (const sessionId of [a, b]) {
    const result = await workflow.execute(owner, { type: "team.configure", projectId, operationId: randomUUID(), expectedVersion: version,
      reason: "reviewer joins", spec: { members: [...current.spec.members, { name: "reviewer", roleId, actorId: "third-agent", sessionId }], routes: [] } });
    assert.equal(result.status, "applied");
    version += 1;
  }
  const plan = await seats.plan(owner, projectId);
  const entry = plan.seats.find(seat => seat.name === "reviewer")!;
  assert.deepEqual([entry.status, entry.tenures.map(tenure => tenure.sessionId)], ["new", [a, b]]);
  assert.equal((await seats.list(owner, projectId)).some(seat => seat.name === "reviewer"), false, "a preview writes nothing");
  await assert.rejects(seats.apply(owner, projectId, { operationId: randomUUID(), hash: "0".repeat(64) }), { code: "SEAT_PLAN_CHANGED" });
  const operationId = randomUUID();
  await seats.apply(owner, projectId, { operationId, hash: plan.hash });
  await seats.apply(owner, projectId, { operationId, hash: plan.hash });
  const reviewer = (await seats.list(owner, projectId)).find(seat => seat.name === "reviewer")!;
  assert.equal(reviewer.sessionKey, `owned:${b}`);
  const detail = await seats.detail(owner, projectId, reviewer.seatId, { limit: 5 });
  assert.deepEqual(detail.segments.map(segment => [segment.seq, segment.sessionKey]), [[2, `owned:${b}`], [1, `owned:${a}`]]);
  assert.deepEqual((await seats.work(owner, projectId, reviewer.seatId, { limit: 10 })).items, []);
});

/** A change of main Session that lands between the service reading the seat and delivering to it. */
const moveSeat = (seatId: string, sessionId: string) => uow.transaction(projectId, tx => tx.seats!.changeSession({ seatId, sessionId, at: now(),
  actorId: "owner", reason: "meanwhile", source: "assign", teamVersion: null, operationId: randomUUID(), missingGrants: [] }));
/** The real direct input service over a runtime that is running `turnOf` and takes whatever is steered into it. */
function realDirect(sessionId: string, primary: string, steered: string[]) {
  const turn = { id: `turn-${primary}`, status: "inProgress" as const, completedAtUtc: null };
  const binding = { projectId, sessionId, roleId, cwd: "/tmp/seat-test", authorizationScope: "project", nativeThreadId: `thread-${sessionId}`,
    nativeSessionId: `native-${sessionId}`, owner: "evoloop-codex-app-server" as const,
    resumeProfile: { actorId: "agent", model: null, sandbox: "danger-full-access" as const, approvalPolicy: "never" as const } };
  const runtime = { isReady: () => true, registerBinding: async () => {}, qualifyConversationThread: async () => ({ available: true, reason: "", fingerprint: "a".repeat(64) }),
    capabilities: () => ({ delivery: { midTurnInput: true, idleTurnStart: true } }) as never, startConversationTurn: async () => turn,
    steerTurn: async (_binding: unknown, _turnId: string, content: string) => { steered.push(content); return { turnId: turn.id, itemId: null }; },
    listTurns: async () => ({ data: [turn], nextCursor: null }), listItems: async () => ({ data: [], nextCursor: null }) };
  return new DirectInputService({ store: new PgDirectInputs(pool), runtime: () => runtime, canWrite: () => true, bindingFor: async () => binding,
    admission: async () => ({ binding, grant: { projectId, sessionId, senderActorId: "owner", receiverRoleId: roleId, receiverActorId: "agent",
      cwd: "/tmp/seat-test", maxTurns: 5, enabled: true, canSteer: true, canStart: true } }) });
}
const say = (service: SeatService, seatId: string, content: string) =>
  service.send(owner, projectId, seatId, { operationId: randomUUID(), messageId: randomUUID(), content, whenBusy: "interject" });

test("race: a change of main Session while words are on their way sends them to the new Session", async () => {
  const a = await session(), b = await session();
  const seatId = await register("racing", a);
  let once = true;
  const service = new SeatService({ ...deps, execute: async (principal: Principal, command: unknown, guard?: Guard) => {
    if (once) { once = false; await moveSeat(seatId, b); }
    return post(principal, command, guard);
  } } as unknown as SeatServiceDeps);
  const message = await say(service, seatId, "where do you go");
  assert.equal(message.sessionKey, `owned:${b}`);
  assert.deepEqual([await inSession(a), await inSession(b)], [[], ["where do you go:queued"]]);
});

test("race: a change of main Session while words are being interjected does not leave them in the old one", async () => {
  const a = await session(), b = await session();
  const seatId = await register("racing-steer", a);
  const primary = await running(a, "long"), steered: string[] = [];
  const direct = realDirect(a, primary, steered);
  let once = true;
  const service = new SeatService({ ...deps, directInput: { capability: direct.capability.bind(direct), get: direct.get.bind(direct),
    submit: async (...args: Parameters<typeof direct.submit>) => {
      if (once) { once = false; await moveSeat(seatId, b); }
      return direct.submit(...args);
    } } } as unknown as SeatServiceDeps);
  const message = await say(service, seatId, "steer where");
  assert.equal(message.sessionKey, `owned:${b}`);
  assert.deepEqual(steered, []);
  assert.deepEqual(await inSession(b), ["steer where:queued"]);
});

test("race: words withdrawn while on their way are not sent", async () => {
  const a = await session();
  const seatId = await register("withdrawn", a);
  let once = true;
  const messageId = randomUUID();
  const service = new SeatService({ ...deps, execute: async (principal: Principal, command: unknown, guard?: Guard) => {
    if (once) {
      once = false;
      await uow.transaction(projectId, async tx => {
        const row = (await tx.seats!.message(messageId))!;
        await tx.seats!.updateMessage({ ...row, state: "cancelled", version: row.version + 1 }, row.version);
      });
    }
    return post(principal, command, guard);
  } } as unknown as SeatServiceDeps);
  const message = await service.send(owner, projectId, seatId, { operationId: randomUUID(), messageId, content: "never mind", whenBusy: "queue" });
  assert.equal(message.state, "cancelled");
  assert.deepEqual(await inSession(a), []);
});

test("words that stay held add nothing to the append-only operation journal", async () => {
  const a = await session();
  const seatId = await register("quiet", a);
  noGrant.add(a);
  const message = await say(seats, seatId, "waiting");
  const journal = async () => Number((await pool.query("SELECT count(*) FROM operation_journal WHERE project_id=$1", [projectId])).rows[0].count);
  const before = await journal();
  for (let pass = 0; pass < 5; pass++) await seats.deliverHeld(projectId);
  assert.equal(await journal() - before, 0);
  noGrant.delete(a);
  await seats.deliverHeld(projectId);
  assert.equal((await seats.message(owner, projectId, seatId, message.messageId)).state, "sent");
});

test("one seat's delivery failure stops neither the others nor a change that already happened", async () => {
  const a = await session(), b = await session(), c = await session(), d = await session();
  const broken = await register("broken", a), fine = await register("fine", c);
  await close(a); await close(c);
  await say(seats, broken, "boom"); const kept = await say(seats, fine, "arrive");
  const service = new SeatService({ ...deps, execute: async (principal: Principal, command: unknown, guard?: Guard) => {
    if ((command as { content: string }).content === "boom") throw new Error("storage hiccup");
    return post(principal, command, guard);
  } } as unknown as SeatServiceDeps);
  await service.assign(owner, projectId, broken, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "replace" });
  await service.assign(owner, projectId, fine, { operationId: randomUUID(), sessionId: d, expectedSeq: 1, reason: "replace" });
  await service.deliverHeld(projectId);
  assert.equal((await service.message(owner, projectId, fine, kept.messageId)).state, "sent");
  assert.deepEqual(await inSession(d), ["arrive:queued"]);
  assert.equal((await service.held(owner, projectId, broken)).length, 1);
  await close(b);
});

test("crash: a change of main Session after words were posted but before anything else was recorded", async () => {
  const a = await session(), b = await session();
  const seatId = await register("crashed", a);
  const service = new SeatService({ ...deps, execute: async (principal: Principal, command: unknown, guard?: Guard) => {
    await post(principal, command, guard);
    throw new Error("the process stopped here");
  } } as unknown as SeatServiceDeps);
  await say(service, seatId, "half way").catch(() => undefined);
  await seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "replace" });
  assert.deepEqual(await inSession(b), ["half way:queued"]);
  assert.deepEqual(await seats.held(owner, projectId, seatId), []);
});

test("crash: an unrecorded post left by an earlier run moves instead of colliding with its own seat row", async () => {
  const a = await session(), b = await session();
  const seatId = await register("leftover", a);
  noGrant.add(a);
  const message = await say(seats, seatId, "left over");
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner','left over','queued',1,now(),now())`, [projectId, message.messageId, randomUUID(), a]);
  await seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "replace" });
  assert.deepEqual(await inSession(b), ["left over:queued"]);
  noGrant.delete(a);
});

test("one seat that cannot follow the team does not hold the others back", async () => {
  const [a, b, c, d] = [await session("m-one"), await session("m-two"), await session("m-one"), await session("m-two")];
  const current = (await pool.query("SELECT version,spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [projectId])).rows[0];
  const member = (name: string, actorId: string, sessionId: string) => ({ name, roleId, actorId, sessionId });
  const configure = (expectedVersion: number, members: ReturnType<typeof member>[]) => workflow.execute(owner, { type: "team.configure",
    projectId, operationId: randomUUID(), expectedVersion, reason: "swap", spec: { members, routes: [] } });
  assert.equal((await configure(current.version, [member("stuck", "m-one", a), member("moves", "m-two", b)])).status, "applied");
  const stuck = await register("stuck", a), moves = await register("moves", b);
  await pool.query(`CREATE FUNCTION refuse_stuck() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
    IF NEW.seat_id='${stuck}' THEN RAISE EXCEPTION 'cannot record this tenure'; END IF; RETURN NEW; END $f$`);
  await pool.query("CREATE TRIGGER refuse_stuck BEFORE INSERT ON agent_seat_tenure FOR EACH ROW EXECUTE FUNCTION refuse_stuck()");
  try {
    const applied = await configure(current.version + 1, [member("stuck", "m-one", c), member("moves", "m-two", d)]);
    assert.equal(applied.status, "applied");
    const list = await seats.list(owner, projectId);
    assert.equal(list.find(seat => seat.seatId === moves)!.sessionKey, `owned:${d}`);
    assert.equal(list.find(seat => seat.seatId === stuck)!.sessionKey, `owned:${a}`);
    assert.ok(applied.status === "applied" && applied.notices?.some(notice => notice.includes("stuck") && notice.includes("cannot record")));
  } finally { await pool.query("DROP TRIGGER refuse_stuck ON agent_seat_tenure"); await pool.query("DROP FUNCTION refuse_stuck()"); }
});

test("a seat carries what is wrong with the engine in the Session it has now, and says nothing when nothing is", async () => {
  const a = await session(), b = await session(), seatId = await register("troubled", a);
  const troubles = [{ kind: "model_unknown" as const, since: "2026-12-25T00:00:00.000Z", words: "a sentence" }], asked: string[][] = [];
  const seen = new SeatService({ ...deps, troubles: (...of) => { asked.push(of); return of[1] === a ? troubles : []; } });
  const both = async () => [(await seen.list(owner, projectId)).find(seat => seat.seatId === seatId)!, (await seen.detail(owner, projectId, seatId, { limit: 5 })).seat];
  for (const seat of await both()) assert.deepEqual(seat.troubles, troubles);
  assert.ok(asked.every(([project]) => project === projectId));
  await moveSeat(seatId, b);
  for (const seat of await both()) assert.equal("troubles" in seat, false);
});

test("a repeat of a saved request is the same request, down to its context, choice, Session and reason", async () => {
  const a = await session(), b = await session();
  const registration = { operationId: randomUUID(), seatId: randomUUID(), roleId, name: "repeated", sessionId: a, reason: "start" };
  await seats.register(owner, projectId, registration);
  await seats.register(owner, projectId, registration);
  for (const changed of [{ reason: "other" }, { sessionId: b }]) await assert.rejects(
    seats.register(owner, projectId, { ...registration, ...changed }), { code: "OPERATION_REUSED" });
  const change = { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "replace" };
  await seats.assign(owner, projectId, registration.seatId, change);
  await assert.rejects(seats.assign(owner, projectId, registration.seatId, { ...change, reason: "other" }), { code: "OPERATION_REUSED" });
  const words = { operationId: randomUUID(), messageId: randomUUID(), content: "again", whenBusy: "queue" as const };
  await seats.send(owner, projectId, registration.seatId, words);
  await seats.send(owner, projectId, registration.seatId, words);
  await assert.rejects(seats.send(owner, projectId, registration.seatId, { ...words, whenBusy: "interject" }), { code: "SEAT_MESSAGE_CONFLICT" });
  await assert.rejects(seats.send(owner, projectId, registration.seatId,
    { ...words, context: { taskId: randomUUID(), taskRevisionId: randomUUID() } }), { code: "SEAT_MESSAGE_CONFLICT" });
});

test("each refusal is kept with its own reason, and an unchanged one is not tried again by the pump", async () => {
  const a = await session();
  const seatId = await register("refused", a);
  let code = "COMMUNICATION_TASK_REQUIRED", asked = 0, revision = 0;
  const service = new SeatService({ ...deps, revision: async () => String(revision),
    authority: async () => { asked++; return { code, message: "" }; } } as unknown as SeatServiceDeps);
  const message = await say(service, seatId, "not allowed");
  assert.equal(message.held?.code, "MESSAGE_ROUTE_DENIED");
  await service.deliverHeld(projectId);
  await service.deliverHeld(projectId);
  assert.equal(asked, 1);
  for (const [refusal, held] of [["TASK_REVISION_MISMATCH", "TASK_MISMATCH"], ["SOMETHING_NEW", "DELIVERY_REFUSED"]] as const) {
    code = refusal; revision++;
    await service.deliverHeld(projectId);
    assert.equal((await service.message(owner, projectId, seatId, message.messageId)).held?.code, held);
  }
});

test("an interjection refused after it was reserved is queued under another ID, and a busy one is tried once more", async () => {
  const a = await session();
  const seatId = await register("reserved", a);
  await running(a, "long");
  /** Reserves like the real service (the claim commits), then answers each try in turn. */
  const service = (answers: Array<"busy" | "refused" | "accepted">) => {
    let reserved = false;
    return new SeatService({ ...deps, directInput: {
      capability: async () => ({ available: true, mode: "steer", expectedTurnId: "turn", reasonCode: "READY_TO_STEER", observedAt: now() }),
      submit: async (_principal: Principal, _project: string, sessionId: string, command: { inputId: string }, caller: { claim(tx: unknown): Promise<void> }) => {
        if (!reserved) await uow.transaction(projectId, tx => caller.claim(tx));
        reserved = true;
        const answer = answers.shift()!;
        if (answer === "busy") throw new DomainError("SESSION_INPUT_BUSY", "busy");
        return { inputId: command.inputId, sessionId, state: answer === "refused" ? "rejected" : "accepted" };
      }, abandon: async () => {}, get: async () => { throw new DomainError("NOT_FOUND", "none"); } } } as unknown as SeatServiceDeps);
  };
  const retried = await say(service(["busy", "accepted"]), seatId, "second try");
  assert.deepEqual([retried.state, retried.delivery, retried.sessionMessageId], ["sent", "interjected", retried.messageId]);
  for (const [answers, content] of [[["busy", "busy"], "still busy"], [["refused"], "refused outright"]] as const) {
    const queued = await say(service([...answers]), seatId, content);
    assert.deepEqual([queued.state, queued.delivery], ["sent", "posted"]);
    assert.notEqual(queued.sessionMessageId, queued.messageId);
  }
  assert.deepEqual(await inSession(a), ["long:processing", "still busy:queued", "refused outright:queued"]);
});

/** Sends to the seat from another process that is killed partway through the interjection. */
async function crash(dies: "sending" | "refused", sessionId: string, seatId: string, turnId: string) {
  const messageId = randomUUID();
  const child = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./agent-seats-crash-child.ts", import.meta.url))],
    { env: { ...process.env, EVOLOOP_SEAT_CRASH: JSON.stringify({ url, schema, projectId, roleId, sessionId, seatId, messageId, turnId, dies }) },
      encoding: "utf8", timeout: 60_000 });
  assert.equal(child.signal, "SIGKILL", child.stderr);
  return messageId;
}
const inputState = async (inputId: string) =>
  (await pool.query("SELECT state FROM session_direct_input WHERE project_id=$1 AND input_id=$2", [projectId, inputId])).rows[0]?.state;

test("killed while interjecting: the words are shown as unconfirmed, and are never sent again by themselves", async () => {
  const a = await session(), b = await session();
  const seatId = await register("killed-sending", a);
  const primary = await running(a, "long");
  const messageId = await crash("sending", a, seatId, `turn-${primary}`);
  assert.equal(await inputState(messageId), "attempted");
  const seen = await seats.message(owner, projectId, seatId, messageId);
  assert.deepEqual([seen.delivery, seen.unconfirmed?.code], [null, "DELIVERY_UNCONFIRMED"]);
  assert.deepEqual((await seats.unconfirmed(owner, projectId, seatId)).map(value => value.messageId), [messageId]);
  await seats.deliverHeld(projectId);
  await seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "replace" });
  assert.deepEqual([await inSession(a), await inSession(b)], [["long:processing"], []]);
});

test("killed after a refusal was saved but before the seat heard of it: the words are sent again", async () => {
  const a = await session();
  const seatId = await register("killed-refused", a);
  const primary = await running(a, "long");
  const messageId = await crash("refused", a, seatId, `turn-${primary}`);
  assert.equal(await inputState(messageId), "rejected");
  assert.ok((await heldSeatProjects(pool)).includes(projectId), "the pump looks at this project");
  await seats.deliverHeld(projectId);
  const seen = await seats.message(owner, projectId, seatId, messageId);
  assert.deepEqual([seen.state, seen.delivery], ["sent", "posted"]);
  assert.deepEqual(await inSession(a), ["long:processing", "refused and died:queued"]);
});

test("a second try that fails before anything is sent is not counted as sent", async () => {
  const a = await session();
  const seatId = await register("second-try", a);
  const primary = await running(a, "long"), steered: string[] = [];
  const turn = { id: `turn-${primary}`, status: "inProgress" as const, completedAtUtc: null };
  let ready = true;
  const runtime = { isReady: () => ready, registerBinding: async () => {}, qualifyConversationThread: async () => ({ available: true, reason: "", fingerprint: "a".repeat(64) }),
    capabilities: () => ({ delivery: { midTurnInput: true, idleTurnStart: true } }) as never, startConversationTurn: async () => turn,
    // The adapter refuses before writing, then the connection is gone when the same input is tried again.
    steerTurn: async (): Promise<never> => { ready = false; throw new RuntimeLocalBusyError("busy"); },
    listTurns: async () => ({ data: [turn], nextCursor: null }), listItems: async () => ({ data: [], nextCursor: null }) };
  const binding = { projectId, sessionId: a, roleId, cwd: "/tmp/seat-test", authorizationScope: "project", nativeThreadId: `thread-${a}`,
    nativeSessionId: `native-${a}`, owner: "evoloop-codex-app-server" as const,
    resumeProfile: { actorId: "agent", model: null, sandbox: "danger-full-access" as const, approvalPolicy: "never" as const } };
  const direct = new DirectInputService({ store: new PgDirectInputs(pool), runtime: () => runtime, canWrite: () => true, bindingFor: async () => binding,
    admission: async () => ({ binding, grant: { projectId, sessionId: a, senderActorId: "owner", receiverRoleId: roleId, receiverActorId: "agent",
      cwd: "/tmp/seat-test", maxTurns: 5, enabled: true, canSteer: true, canStart: true } }) });
  const message = await say(new SeatService({ ...deps, directInput: direct }), seatId, "not lost");
  assert.deepEqual([message.state, message.delivery], ["sent", "posted"]);
  assert.equal(await inputState(message.messageId), "rejected");
  assert.deepEqual(await inSession(a), ["long:processing", "not lost:queued"]);
  assert.deepEqual(steered, []);
});

test("a command refused although the read-only check passed is tried again under a new operation", async () => {
  const a = await session();
  const seatId = await register("narrow", a);
  const service = new SeatService({ ...deps, authority: async () => null, revision: async () => "unchanged" } as unknown as SeatServiceDeps);
  noGrant.add(a);
  const message = await say(service, seatId, "through in the end");
  assert.equal(message.held?.code, "MESSAGE_GRANT_MISSING");
  noGrant.delete(a);
  await new Promise(resolve => setTimeout(resolve, 3100));
  await service.deliverHeld(projectId);
  assert.equal((await service.message(owner, projectId, seatId, message.messageId)).state, "sent");
  const memory = service as unknown as { refusals: Map<string, unknown>; complaints: Map<string, unknown> };
  assert.equal(memory.refusals.has(message.messageId) || memory.complaints.has(message.messageId), false);
});

/** The real direct input service over a runtime whose steer does whatever the test says. */
function steering(sessionId: string, primary: string, steerTurn: () => Promise<{ turnId: string; itemId: string | null }>, lock?: SessionSteerLock) {
  const turn = { id: `turn-${primary}`, status: "inProgress" as const, completedAtUtc: null };
  const binding = { projectId, sessionId, roleId, cwd: "/tmp/seat-test", authorizationScope: "project", nativeThreadId: `thread-${sessionId}`,
    nativeSessionId: `native-${sessionId}`, owner: "evoloop-codex-app-server" as const,
    resumeProfile: { actorId: "agent", model: null, sandbox: "danger-full-access" as const, approvalPolicy: "never" as const } };
  const runtime = { isReady: () => true, registerBinding: async () => {}, qualifyConversationThread: async () => ({ available: true, reason: "", fingerprint: "a".repeat(64) }),
    capabilities: () => ({ delivery: { midTurnInput: true, idleTurnStart: true } }) as never, startConversationTurn: async () => turn,
    steerTurn, listTurns: async () => ({ data: [turn], nextCursor: null }), listItems: async () => ({ data: [], nextCursor: null }) };
  return new DirectInputService({ store: new PgDirectInputs(pool), runtime: () => runtime, canWrite: () => true, bindingFor: async () => binding, ...(lock ? { lock } : {}),
    admission: async () => ({ binding, grant: { projectId, sessionId, senderActorId: "owner", receiverRoleId: roleId, receiverActorId: "agent",
      cwd: "/tmp/seat-test", maxTurns: 5, enabled: true, canSteer: true, canStart: true } }) });
}
const someone = (actorId: string, permissions: Principal["permissions"], sessionIds?: string[]): Principal =>
  ({ actorId, projectIds: [projectId], permissions, identityKind: "human", ...(sessionIds ? { sessionIds } : {}) });

test("words kept or unconfirmed are read by their sender and by whoever may enter that Session", async () => {
  const a = await session(), elsewhere = await session(), other = await session();
  const seatId = await register("private", a), otherSeat = await register("private-two", other);
  noGrant.add(a);
  const held = await say(seats, seatId, "kept");
  const service = new SeatService({ ...deps, directInput: steering(other, await running(other, "long"), async () => { throw new Error("no answer"); }) });
  const lost = await say(service, otherSeat, "perhaps arrived");
  assert.equal(lost.unconfirmed?.code, "DELIVERY_UNCONFIRMED");
  const read = async (who: Principal, seat: string, messageId: string, list: "held" | "unconfirmed") => ({
    listed: (await service[list](who, projectId, seat)).map(value => value.content),
    one: await service.message(who, projectId, seat, messageId).then(value => value.content, error => (error as DomainError).code) });
  for (const who of [someone("no-session-right", ["task"]), someone("other-session", ["session"], [elsewhere])]) {
    assert.deepEqual(await read(who, seatId, held.messageId, "held"), { listed: [], one: "FORBIDDEN" }, who.actorId);
    assert.deepEqual(await read(who, otherSeat, lost.messageId, "unconfirmed"), { listed: [], one: "FORBIDDEN" }, who.actorId);
  }
  // The sender, whatever rights are left to them, and whoever may enter the Session.
  for (const who of [someone("owner", ["task"]), someone("colleague", ["session"]), someone("narrow", ["session"], [a, other])]) {
    assert.deepEqual(await read(who, seatId, held.messageId, "held"), { listed: ["kept"], one: "kept" }, who.actorId);
    assert.deepEqual(await read(who, otherSeat, lost.messageId, "unconfirmed"), { listed: ["perhaps arrived"], one: "perhaps arrived" }, who.actorId);
  }
  noGrant.delete(a);
});

test("refused several times and restarted: old refusals are not waited out again, a new one is", async () => {
  const a = await session();
  const seatId = await register("restarted", a);
  const coordinator = () => new SeatService({ ...deps, authority: async () => null, revision: async () => "unchanged" } as unknown as SeatServiceDeps);
  const first = coordinator();
  // Only this seat's Session is refused, so the journal rows counted below are its own.
  noGrant.clear();
  noGrant.add(a);
  const message = await say(first, seatId, "eventually");
  const refusals = async () => Number((await pool.query(`SELECT count(*) FROM operation_journal WHERE project_id=$1 AND command_type='session.message.post'
    AND result->>'status'='rejected' AND result->>'code'='MESSAGE_GRANT_MISSING'`, [projectId])).rows[0].count);
  const before = await refusals();
  for (let time = 2; time <= 5; time++) {
    // As if the wait had passed.
    (first as unknown as { refusals: Map<string, { notBefore: number }> }).refusals.get(message.messageId)!.notBefore = 0;
    await first.deliverHeld(projectId);
  }
  assert.equal(await refusals() - before, 4);
  const restarted = coordinator();
  await restarted.deliverHeld(projectId);
  await restarted.deliverHeld(projectId);
  assert.equal(await refusals() - before, 5, "one new refusal at once, and the next is waited for");
  noGrant.delete(a);
  await coordinator().deliverHeld(projectId);
  assert.equal((await seats.message(owner, projectId, seatId, message.messageId)).state, "sent");
});

test("an interjection still on its way is being sent, not unconfirmed", async () => {
  const a = await session();
  const seatId = await register("on-its-way", a);
  let arrive!: (receipt: { turnId: string; itemId: null }) => void, reached!: () => void;
  const reachedRuntime = new Promise<void>(resolve => { reached = resolve; });
  const primary = await running(a, "long");
  const service = new SeatService({ ...deps, directInput: steering(a, primary, () => { reached(); return new Promise(resolve => { arrive = resolve; }); }) });
  const messageId = randomUUID();
  const sending = service.send(owner, projectId, seatId, { operationId: randomUUID(), messageId, content: "coming", whenBusy: "interject" });
  await reachedRuntime;
  const during = await service.message(owner, projectId, seatId, messageId);
  assert.deepEqual([during.sending, during.delivery, during.unconfirmed], [true, null, null]);
  assert.deepEqual(await service.unconfirmed(owner, projectId, seatId), []);
  // A process that is not delivering it, as after a restart, cannot say that it is on its way.
  assert.equal((await seats.message(owner, projectId, seatId, messageId)).unconfirmed?.code, "DELIVERY_UNCONFIRMED");
  arrive({ turnId: `turn-${primary}`, itemId: null });
  const done = await sending;
  assert.deepEqual([done.sending, done.delivery, done.unconfirmed], [false, "interjected", null]);
});

test("registering, words and succession are events of the seat, and events of its main Session name it", async () => {
  const a = await session(), b = await session();
  const since = async (head: number) => (await readProjectEvents(pool, projectId, head, 200)).rows.map(row => row.event);
  const ofSeat = async (head: number, seatId: string) => (await since(head)).flatMap(event =>
    event.kind === "object.changed" && event.objectType === "seat" && event.objectId === seatId ? [[event.sessionId, event.seatId]] : []);
  let head = await projectEventHead(pool, projectId);
  const seatId = await register("eventful", a);
  assert.deepEqual(await ofSeat(head, seatId), [[a, seatId]]);

  noGrant.clear();
  noGrant.add(a);
  head = await projectEventHead(pool, projectId);
  await say(seats, seatId, "kept for now");
  // Only the seat's own row names a Session.
  assert.ok((await ofSeat(head, seatId)).length > 0);
  assert.ok((await ofSeat(head, seatId)).every(([session, seat]) => session === null && seat === null));
  noGrant.delete(a);

  head = await projectEventHead(pool, projectId);
  await seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "next" });
  assert.ok((await ofSeat(head, seatId)).some(([session, seat]) => session === b && seat === seatId));
  head = await projectEventHead(pool, projectId);
  await pool.query("UPDATE runtime_session SET version=version+1 WHERE project_id=$1 AND session_id=ANY($2)", [projectId, [a, b]]);
  const named = new Map((await since(head)).flatMap(event => event.kind === "object.changed" && event.objectType === "session"
    ? [[event.objectId, event.seatId] as const] : []));
  assert.deepEqual([named.get(a), named.get(b)], [null, seatId]);
  assert.equal((await seatSessions(pool, projectId)).get(b), seatId);
  assert.equal((await seatSessions(pool, projectId)).get(a), undefined);
});

/** A fake engine that, like Codex, reports when a Turn started to the second only and gives its entries no time at all. */
function fakeEngine() {
  const turns = new Map<string, Array<{ id: string; startedAt: string; reply: string | null; steer?: { clientId: string; itemId: string; body: string } }>>();
  const toTheSecond = () => new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
  const start = (sessionId: string, id: string, reply: string | null = null) => {
    const turn: { id: string; startedAt: string; reply: string | null; steer?: { clientId: string; itemId: string; body: string } } = { id, startedAt: toTheSecond(), reply };
    turns.set(sessionId, [...turns.get(sessionId) ?? [], turn]);
    return turn;
  };
  /** Takes every waiting message of the Session, one Turn each, and answers it. */
  const answer = async (sessionId: string) => {
    const { rows } = await pool.query(`SELECT message_id,content FROM session_message WHERE project_id=$1 AND session_id=$2 AND state='queued'
      ORDER BY created_at,message_id`, [projectId, sessionId]);
    for (const row of rows) {
      const turnId = `turn-${row.message_id}`;
      await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
          native_turn_id,response,read_only_policy_fingerprint,version,started_at,updated_at)
        VALUES($1,$2,$3,$4,$5,'agent','completed',$6,$7,$8,1,now(),now())`,
      [projectId, randomUUID(), row.message_id, sessionId, randomUUID(), turnId, `re ${row.content}`, "a".repeat(64)]);
      for (const state of ["processing", "replied"])
        await pool.query("UPDATE session_message SET state=$3,version=version+1 WHERE project_id=$1 AND message_id=$2", [projectId, row.message_id, state]);
      start(sessionId, turnId, `re ${row.content}`);
    }
  };
  const item = (sessionId: string, turnId: string, itemId: string, role: "input" | "assistant", body: string, clientId: string | null) => ({
    id: `native:thread-${sessionId}:${turnId}:${itemId}`, kind: "message" as const, role, phase: role === "input" ? "unknown" as const : "final_answer" as const,
    body, clientId, state: "completed" as const, turnId, nativeItemId: itemId, nativeKind: role === "input" ? "userMessage" : "agentMessage",
    author: { kind: "native" as const, id: null, label: "Agent" }, origin: null, occurredAt: null, observedAt: new Date().toISOString(),
    freshness: "persisted" as const, truncated: false, order: { kind: "native-item" as const, key: `${turnId}:${itemId}`, position: 1, generation: "fake" } });
  const runner = {
    workspaceBinding: async (_p: Principal, _project: string, sessionId: string) => ({ nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}` }),
    workspaceHistory: async (_p: Principal, _project: string, sessionId: string) => {
      const mine = turns.get(sessionId) ?? [];
      return { entries: mine.flatMap(turn => [...turn.steer ? [item(sessionId, turn.id, turn.steer.itemId, "input", turn.steer.body, turn.steer.clientId)] : [],
        ...turn.reply ? [item(sessionId, turn.id, `answer-${turn.id}`, "assistant", turn.reply, null)] : []]),
      turns: mine.map(turn => ({ id: turn.id, state: "completed" as const, startedAt: turn.startedAt, completedAt: turn.startedAt, origin: null })),
      nextCursor: null, observedAt: new Date().toISOString(), historyMode: "paginated" as const, method: "items" as const, partial: false,
      limitations: [], unsupportedKinds: [] };
    },
    nativeAdapter: () => ({ onWorkspaceUpdate: true }), status: () => ({ available: true }),
    onWorkspaceUpdate: () => () => {}, onWorkspaceDisconnect: () => () => {},
  };
  const timeline = new SessionTimelineService({ uow, observation: new SessionObservationService({ uow }), runner: runner as never,
    directInputs: new PgDirectInputs(pool) });
  /** The chat as the guide tells a client to read it: each text shown, with the tenure it is shown in. */
  const chat = async (seatId: string) => {
    const detail = await seats.detail(owner, projectId, seatId, { limit: 20 });
    const moved = new Set(detail.segments.flatMap(segment => segment.handover?.transfers.flatMap(t => t.toMessageId ? [`message:${t.fromMessageId}`] : []) ?? []));
    const shown: string[] = [];
    for (const segment of detail.segments) {
      const page = await timeline.page(owner, projectId, segment.sessionKey, { limit: 50 });
      for (const entry of new Map([...page.pending, ...page.entries].map(value => [value.id, value])).values()) {
        if (entry.kind !== "message" || moved.has(entry.id)) continue;
        if (inSeatSegment(segment, seatEntryTime(entry, page.turns.find(turn => turn.id === entry.turnId)))) shown.push(`${segment.seq}:${entry.body}`);
      }
    }
    return shown.sort();
  };
  return { answer, start, chat, turns };
}
const assign = async (seatId: string, sessionId: string, expectedSeq: number) =>
  seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId, expectedSeq, reason: "next" });
const tell = (seatId: string, content: string) => send(seatId, content, "queue");

test("what is said right after a change of main Session, and its reply, are in the chat once, under that tenure", async () => {
  noGrant.clear();
  const engine = fakeEngine(), a = await session(), b = await session(), c = await session();
  const seatId = await register("seconds", a);
  await tell(seatId, "first");
  await engine.answer(a);
  // A Turn with no saved words behind it, within the same second as the change that follows.
  engine.start(a, "native-a", "own work of a");
  await assign(seatId, b, 1);
  engine.start(b, "native-b", "own work of b");
  await tell(seatId, "right after");
  await engine.answer(b);
  // Delivered by the service later, not by the request that said it.
  noGrant.add(b);
  await tell(seatId, "kept");
  noGrant.delete(b);
  await seats.deliverHeld(projectId);
  await engine.answer(b);
  // Still waiting when the seat moves on.
  await tell(seatId, "moved over");
  await assign(seatId, c, 2);
  await engine.answer(c);
  // The first Session again, a second or more later: within one second the later stretch would keep what `a` did itself.
  await new Promise(resolve => setTimeout(resolve, 1100));
  await assign(seatId, a, 3);
  await tell(seatId, "back home");
  await engine.answer(a);
  assert.deepEqual(await engine.chat(seatId), [
    "1:first", "1:own work of a", "1:re first",
    "2:kept", "2:own work of b", "2:re kept", "2:re right after", "2:right after",
    "3:moved over", "3:re moved over",
    "4:back home", "4:re back home",
  ].sort());
});

test("words said into a Turn that was already running when the seat took the Session keep its reply in the chat, not what was said before", async () => {
  noGrant.clear();
  const engine = fakeEngine(), a = await session(), d = await session();
  const seatId = await register("joined", a);
  const primary = await running(d, "already under way");
  await assign(seatId, d, 1);
  const turn = engine.start(d, `turn-${primary}`, "done, with your words");
  let inputId = "";
  const service = new SeatService({ ...deps, directInput: steering(d, primary, async () => ({ turnId: turn.id, itemId: "steer-1" })) });
  const said = await say(service, seatId, "one more thing");
  assert.equal(said.delivery, "interjected");
  inputId = said.sessionMessageId!;
  turn.steer = { clientId: inputId, itemId: "steer-1", body: "native input" };
  assert.deepEqual(await engine.chat(seatId), ["2:done, with your words", "2:one more thing"]);
});

/** A Turn that fails closes the Session's recovery gate, as it does in life. */
async function fail(messageId: string) {
  await pool.query("UPDATE session_message_processing SET state='failed',failure='boom',version=version+1,updated_at=now() WHERE message_id=$1", [messageId]);
  await pool.query("UPDATE session_message SET state='failed',version=version+1 WHERE message_id=$1", [messageId]);
}
/** The release a person gives in the Session's page. */
async function release(sessionId: string) {
  const { rows: [gate] } = await pool.query("SELECT version,cause_id,resume_message_id FROM session_recovery_gate WHERE session_id=$1", [sessionId]);
  const result = await workflow.execute(owner, { type: "runtime.session.recovery.resume", projectId, operationId: randomUUID(), sessionId,
    expectedVersion: gate.version, expectedCauseId: gate.cause_id, resumeMessageId: gate.resume_message_id, reason: "looked", evidenceRef: "test" });
  assert.equal(result.status, "applied", JSON.stringify(result));
}

test("words for a stopped Session are kept, say why, and go in order after the release", async () => {
  noGrant.clear();
  const a = await session();
  const seatId = await register("stopped", a);
  await fail(await running(a, "will fail"));
  const first = await send(seatId, "first after the stop"), second = await send(seatId, "second after the stop");
  assert.deepEqual([first.state, first.held?.code], ["held", "RECOVERY_BLOCKED"]);
  assert.match(first.held!.reason, /停住了，要放行/);
  assert.equal(second.state, "held");
  assert.equal((await seats.list(owner, projectId)).find(seat => seat.seatId === seatId)!.blocked?.code, "RECOVERY_BLOCKED");
  assert.deepEqual(await inSession(a), ["will fail:failed"]);
  await seats.deliverHeld(projectId);
  assert.deepEqual(await inSession(a), ["will fail:failed"]);
  await release(a);
  await seats.deliverHeld(projectId);
  assert.deepEqual(await inSession(a), ["will fail:failed", "first after the stop:queued", "second after the stop:queued"]);
});

test("words already queued when the Session stopped say they wait for the release", async () => {
  noGrant.clear();
  const a = await session();
  const seatId = await register("queued then stopped", a);
  const primary = await running(a, "will fail");
  const said = await send(seatId, "queued before the stop", "queue");
  assert.equal(said.state, "sent");
  await pool.query("UPDATE session_message SET blocked_reason='MESSAGE_GRANT_MISSING: an older refusal',version=version+1 WHERE message_id=$1", [said.sessionMessageId]);
  await fail(primary);
  const view = await seats.message(owner, projectId, seatId, said.messageId);
  assert.equal(view.waiting?.code, "RECOVERY_BLOCKED");
  assert.match(view.waiting!.reason, /停住了，要放行/);
});

test("a Session that was another seat's starts in the new seat's chat only from when it left that seat", async () => {
  noGrant.clear();
  const engine = fakeEngine(), x = await session(), y = await session();
  const first = await register("moved on", x);
  await tell(first, "for the first seat");
  await engine.answer(x);
  await new Promise(resolve => setTimeout(resolve, 1100));
  await assign(first, y, 1);
  engine.start(x, "native-between", "own work of x");
  const second = await register("took over", x);
  await tell(second, "for the second seat");
  await engine.answer(x);
  assert.deepEqual(await engine.chat(second), ["1:for the second seat", "1:own work of x", "1:re for the second seat"]);
  assert.deepEqual(await engine.chat(first), ["1:for the first seat", "1:re for the first seat"]);
  const segment = (await seats.detail(owner, projectId, second, { limit: 5 })).segments[0]!;
  assert.equal(segment.from, (await seats.detail(owner, projectId, first, { limit: 5 })).segments[1]!.to);
  assert.deepEqual(Object.keys((await seats.list(owner, projectId)).find(seat => seat.seatId === second)!.current!).sort(),
    ["by", "reason", "seq", "sessionId", "source", "startedAt", "teamVersion"]);
});

/** A service whose first authority check is slow, as a busy machine's is: the next send arrives while it is still going. */
function slowFirst() {
  let first = true;
  return new SeatService({ ...deps, authority: async (principal, project, sessionId) => {
    if (first) { first = false; await new Promise(resolve => setTimeout(resolve, 250)); }
    return deps.authority(principal, project, sessionId);
  } });
}
const later = <T>(action: () => Promise<T>) => new Promise(resolve => setTimeout(resolve, 80)).then(action);

test("words sent together to an idle seat all go at once, in order, and none is reported as kept", async () => {
  noGrant.clear();
  const a = await session();
  const seatId = await register("together", a);
  const service = slowFirst();
  const request = (content: string) => ({ operationId: randomUUID(), messageId: randomUUID(), content, whenBusy: "queue" as const });
  const one = request("one"), two = request("two");
  const results = await Promise.all([service.send(owner, projectId, seatId, one), later(() => service.send(owner, projectId, seatId, two))]);
  assert.deepEqual(results.map(result => [result.state, result.held]), [["sent", null], ["sent", null]]);
  assert.deepEqual(await inSession(a), ["one:queued", "two:queued"]);
});

test("the same words sent twice at once get the same answer", async () => {
  noGrant.clear();
  const a = await session();
  const seatId = await register("twice at once", a);
  const service = slowFirst();
  const request = { operationId: randomUUID(), messageId: randomUUID(), content: "once only", whenBusy: "queue" as const };
  const results = await Promise.all([service.send(owner, projectId, seatId, request), later(() => service.send(owner, projectId, seatId, request))]);
  assert.deepEqual(results.map(result => [result.state, result.delivery, result.held]), [["sent", "posted", null], ["sent", "posted", null]]);
  assert.deepEqual(await inSession(a), ["once only:queued"]);
});

test("an identity limited to some Sessions is told at once what would keep its words from a seat without one", async () => {
  noGrant.clear();
  const seatId = await register("no main yet");
  const limited = { ...owner, sessionIds: [await session()] };
  const request = () => ({ operationId: randomUUID(), messageId: randomUUID(), content: "to whoever comes", whenBusy: "queue" as const });
  const first = await seats.send(limited, projectId, seatId, request()), second = await seats.send(limited, projectId, seatId, request());
  for (const kept of [first, second]) {
    assert.equal(kept.held?.code, "SEAT_NO_SESSION");
    assert.match(kept.held!.reason, /会送不出去/);
    assert.match(kept.held!.reason, PLAIN);
  }
  // The condition stays written after the service has looked again.
  await seats.deliverHeld(projectId);
  assert.match((await seats.message(owner, projectId, seatId, first.messageId)).held!.reason, /会送不出去/);
});

test("what people read about a change of main Session names no setting and no Session ID, and what is missing is said in Chinese", async () => {
  noGrant.clear();
  const a = await session(), b = await session();
  const seatId = await register("plain words", a);
  signs.delete(b);
  grants.push({ projectId, sessionId: a, senderActorId: "owner", enabled: true });
  identities.push({ token: "l".repeat(40), actorId: "limited", projectIds: [projectId], sessionIds: [a], permissions: ["session"], identityKind: "human" });
  const preview = await seats.preview(owner, projectId, seatId, b);
  identities.pop();
  grants.pop();
  assert.deepEqual(preview.missingGrants.map(gap => gap.kind), ["recipient", "message", "session-access"]);
  const fixes = preview.missingGrants.map(gap => gap.fix);
  for (const fix of fixes) assert.doesNotMatch(fix, /[0-9a-f]{8}-[0-9a-f]{4}|team\.yml|runtime\.|materialCli|sessionIds|sessionMessages|私有配置/);
  assert.match(fixes[1]!, /“owner”的发消息授权/);
  await assert.rejects(seats.detail(owner, projectId, randomUUID(), { limit: 5 }), { code: "NOT_FOUND", message: "找不到这个席位。" });
  await assert.rejects(seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: randomUUID(), expectedSeq: 1, reason: "x" }),
    { code: "NOT_FOUND", message: "找不到这个会话。" });
});

/** The saved words of a queued message start to run: the Session is busy with them. */
async function dispatched(messageId: string, sessionId: string) {
  await pool.query("UPDATE session_message SET state='processing',version=version+1 WHERE message_id=$1", [messageId]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now() - interval '1 second',now() - interval '1 second')`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), `turn-${messageId}`, "a".repeat(64)]);
}
const gatePhase = async (sessionId: string) =>
  (await pool.query("SELECT phase FROM session_recovery_gate WHERE session_id=$1", [sessionId])).rows[0].phase as string;

for (const phase of ["message_pending", "reworking"]) test(`after a release, words can be spoken into the Turn that is running (${phase})`, async () => {
  noGrant.clear();
  const a = await session(), seatId = await register(`released ${phase}`, a);
  const primary = await running(a, "will fail");
  const pinned = await send(seatId, "queued before the stop", "queue");
  await fail(primary);
  await release(a);
  await dispatched(pinned.sessionMessageId!, a);
  if (phase === "reworking") await pool.query("UPDATE session_recovery_gate SET phase='reworking',retry_run_id=$2,version=version+1 WHERE session_id=$1", [a, randomUUID()]);
  assert.equal(await gatePhase(a), phase);
  let refuse = false;
  const service = new SeatService({ ...deps, directInput: steering(a, pinned.sessionMessageId!, async () => {
    if (refuse) throw new RuntimeServerError("turn/steer", 7, -32600, "no active turn to steer");
    return { turnId: `turn-${pinned.sessionMessageId}`, itemId: "steer-1" };
  }) });
  assert.equal((await service.list(owner, projectId)).find(seat => seat.seatId === seatId)!.blocked, null);
  const steered = await say(service, seatId, "one more thing");
  assert.deepEqual([steered.state, steered.delivery, steered.held], ["sent", "interjected", null]);
  // Words that cannot join this Turn wait for the recovery, and say which.
  // The runtime says outright that the Turn takes no input: the words queue in the Session behind the recovery, once.
  refuse = true;
  const refused = await say(service, seatId, "not taken");
  assert.deepEqual([refused.state, refused.delivery, refused.unconfirmed], ["sent", "posted", null]);
  assert.equal(refused.waiting?.code, "RECOVERY_IN_PROGRESS");
  assert.deepEqual((await inSession(a)).filter(line => line.startsWith("not taken")), ["not taken:queued"]);
  noGrant.clear();
});

test("words a running recovery Turn cannot take wait at the seat and say it is recovering", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("released no steer", a);
  const primary = await running(a, "will fail");
  const pinned = await send(seatId, "queued before the stop", "queue");
  await fail(primary);
  await release(a);
  await dispatched(pinned.sessionMessageId!, a);
  capability = { available: false, mode: null, expectedTurnId: null, reasonCode: "NATIVE_STEER_UNAVAILABLE", observedAt: now() };
  const kept = await send(seatId, "for later");
  assert.deepEqual([kept.state, kept.held?.code], ["held", "RECOVERY_IN_PROGRESS"]);
  assert.match(kept.held!.reason, /已经放行，正在恢复/);
  assert.equal(kept.held!.recovers, true);
  const readingKept = (await readingSeats().message(owner, projectId, seatId, kept.messageId)).held!;
  assert.match(readingKept.reason, /^已经让它接着做了，还没恢复好。这个服务现在只能看，要等装上新版才会接着恢复。/); assert.equal("recovers" in readingKept, false);
});

test("a stopped Session says what stopped it: nobody is told to release what releasing would not help", async () => {
  noGrant.clear();
  const failed = async (sessionId: string, category: string, meanwhile = async () => {}) => {
    const messageId = await running(sessionId, "will fail"); await meanwhile();
    await pool.query("UPDATE session_message_processing SET state='failed',failure='boom',failure_category=$2,version=version+1,updated_at=now() WHERE message_id=$1", [messageId, category]);
    await pool.query("UPDATE session_message SET state='failed',version=version+1 WHERE message_id=$1", [messageId]);
  };
  const limited = await session(), limitedSeat = await register("rate limited", limited);
  let behind = ""; await failed(limited, "rate_limited", async () => { behind = (await send(limitedSeat, "behind it", "queue")).messageId; });
  const soon = await send(limitedSeat, "whenever it can");
  assert.deepEqual([soon.held?.code, soon.held?.canRelease, soon.held?.recovers], ["RECOVERY_BLOCKED", false, true]);
  assert.match(soon.held!.reason, /会自动恢复/);
  const blockOf = async (service: SeatService) => (await service.list(owner, projectId)).find(seat => seat.seatId === limitedSeat)!.blocked!;
  assert.equal((await blockOf(seats)).recovers, true); assert.equal((await seats.message(owner, projectId, limitedSeat, behind)).waiting!.recovers, true);
  assert.equal("recovers" in await blockOf(readingSeats()), false); assert.equal("recovers" in (await readingSeats().message(owner, projectId, limitedSeat, behind)).waiting!, false);
  // Minutes past the time at which it should have opened, a person releases it. Where the service can only be read, nobody can.
  const soonHold = (await readRecoveryHold(pool, projectId, limited))!, overdue = (await readRecoveryHold(pool, projectId, limited, -(RATE_LIMITED_GATE_WAIT_MS + 1000)))!;
  assert.equal(soonHold.recovers, true); assert.deepEqual([overdue.code, overdue.canRelease, "recovers" in overdue], ["RECOVERY_BLOCKED", true, false]); assert.equal(overdue.reason, "会话上次因模型服务没有容量停住了，到点没自己恢复，要放行。");
  const unread = (await readRecoveryHold(pool, projectId, limited, -(RATE_LIMITED_GATE_WAIT_MS + 1000), true))!; assert.equal(unread.canRelease, false); assert.match(unread.reason, /只能看，要等装上新版才会恢复/);
  // Words kept by an older service say nothing of it: neither does this one, until it looks again and writes down what is so.
  await pool.query("UPDATE agent_seat_message SET held=held-'recovers',version=version+1 WHERE message_id=$1", [soon.messageId]);
  assert.equal("recovers" in (await seats.message(owner, projectId, limitedSeat, soon.messageId)).held!, false);
  await seats.deliverHeld(projectId);
  assert.deepEqual((await seats.message(owner, projectId, limitedSeat, soon.messageId)).held, soon.held);
  // A service that can only be read says at the seat, and of what waits in the Session, that another version has to come first.
  const reading = readingSeats(), waits = /只能看，要等装上新版才会恢复/;
  const shown = (await reading.list(owner, projectId)).find(seat => seat.seatId === limitedSeat)!.blocked!.reason;
  assert.match(shown, waits); assert.doesNotMatch(shown, /自动恢复/); assert.match((await seats.list(owner, projectId)).find(seat => seat.seatId === limitedSeat)!.blocked!.reason, /会自动恢复/);
  assert.match((await reading.message(owner, projectId, limitedSeat, behind)).waiting!.reason, waits);
  // What was kept at the seat while the service could still write has the words of then.
  const keptWords = (await reading.message(owner, projectId, limitedSeat, soon.messageId)).held!; assert.match(keptWords.reason, waits); assert.doesNotMatch(keptWords.reason, /自动恢复/); assert.equal("recovers" in keptWords, false); assert.deepEqual({ ...keptWords, reason: "", recovers: true }, { ...soon.held, reason: "" });
  assert.doesNotMatch([soon.held!.reason, ...soon.held!.actions.slice(0, 1)].join(""), /放行/);

  const spent = await session(), spentSeat = await register("out of quota", spent);
  await failed(spent, "quota_exhausted");
  const holdId = randomUUID();
  await pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted',$3,'spent',1,now())`, [projectId, holdId, spent]);
  try {
    const kept = await send(spentSeat, "after the quota");
    assert.deepEqual([kept.held?.code, kept.held?.canRelease, "recovers" in kept.held!, kept.held?.pausedFor], ["PROVIDER_HELD", false, false, "quota"]);
    assert.match(kept.held!.reason, /额度用完/);
    assert.doesNotMatch([kept.held!.reason, ...kept.held!.actions].join(""), /放行/);
    assert.match(kept.held!.reason, PLAIN);
    const direct = steering(spent, randomUUID(), async () => ({ turnId: "t", itemId: null }));
    const capability = await direct.capability(owner, projectId, spent);
    assert.deepEqual([capability.available, capability.reasonCode, capability.canRelease, "recovers" in capability], [false, "PROVIDER_HELD", false, false]);
    assert.match(capability.detail!, /额度用完/);
    // Another Session on the same model service: its own gate is open, it waits all the same, and it says for what.
    const other = await session(), otherSeat = await register("same model service", other), waitsToo = await send(otherSeat, "in line", "queue");
    await pool.query("UPDATE session_message SET blocked_reason='PROVIDER_HELD: x',version=version+1 WHERE message_id=$1", [waitsToo.sessionMessageId]);
    assert.deepEqual(await uow.read(projectId, tx => tx.seats!.stop(other)), { held: null, pausedFor: "quota" });
    for (const service of [seats, readingSeats()]) {
      const { waiting } = await service.message(owner, projectId, otherSeat, waitsToo.messageId);
      assert.deepEqual([waiting?.code, waiting?.pausedFor, "canRelease" in waiting!, "recovers" in waiting!], ["PROVIDER_HELD", "quota", false, false]);
    }
    const openGate = await steering(other, randomUUID(), async () => ({ turnId: "t", itemId: null })).capability(owner, projectId, other);
    assert.deepEqual([openGate.available, openGate.reasonCode, openGate.pausedFor], [false, "PROVIDER_HELD", "quota"]);
  } finally {
    await pool.query("UPDATE runtime_provider_hold SET state='released',version=version+1,released_at=now(),released_by='owner' WHERE hold_id=$1", [holdId]);
  }
  // The hold is gone and this Session is still shut: now releasing is what helps, and the words say why it stopped.
  await seats.deliverHeld(projectId);
  const after = (await seats.detail(owner, projectId, spentSeat, { limit: 5 })).seat;
  assert.deepEqual([after.blocked?.code, after.blocked?.canRelease], ["RECOVERY_BLOCKED", true]);
  assert.match(after.blocked!.reason, /额度.*要放行/);
});

test("a Turn whose outcome is unknown leaves the seat stopped, asking for a check and not for a release", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("unknown outcome", a);
  const primary = await running(a, "lost track of");
  await pool.query("UPDATE session_message_processing SET state='unknown',version=version+1,updated_at=now() WHERE message_id=$1", [primary]);
  await pool.query("UPDATE session_message SET state='unknown',version=version+1 WHERE message_id=$1", [primary]);
  const blocked = (await seats.list(owner, projectId)).find(seat => seat.seatId === seatId)!.blocked;
  assert.equal(blocked?.code, "RECOVERY_BLOCKED");
  const kept = await send(seatId, "after the lost Turn");
  assert.deepEqual([kept.state, kept.held?.code], ["held", "RECOVERY_BLOCKED"]);
  for (const words of [blocked!, kept.held!]) {
    assert.match(words.reason, /结果不明，要先核对/);
    assert.doesNotMatch([words.reason, words.actions[0]].join(""), /放行/);
    assert.match(words.reason, PLAIN);
  }
});

test("a stopped Session whose model settings are not confirmed offers no release", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("unconfirmed model", a);
  const primary = await running(a, "will fail");
  await fail(primary);
  await pool.query("UPDATE session_execution_profile SET activation_state='pending' WHERE project_id=$1 AND session_id=$2", [projectId, a]);
  const kept = await send(seatId, "while the settings wait");
  assert.deepEqual([kept.held?.code, kept.held?.canRelease], ["RECOVERY_BLOCKED", false]);
  assert.match(kept.held!.reason, /模型设置还没确认/);
  assert.match(kept.held!.reason, PLAIN);
});

test("a reason that is not about a stopped Session carries no canRelease", async () => {
  noGrant.clear();
  const seatId = await register("nobody yet");
  const kept = await send(seatId, "for later");
  assert.equal(kept.held?.code, "SEAT_NO_SESSION");
  assert.equal("canRelease" in kept.held!, false);
});

/** Real direct input into a running Turn, with a slow runtime and a lock the test can hold. */
function slowSteering(sessionId: string, primary: string, ms: number, lock = new SessionSteerLock()) {
  return { lock, direct: steering(sessionId, primary, async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
    return { turnId: `turn-${primary}`, itemId: null };
  }, lock) };
}

test("words said while the sentence before them is still on its way are spoken into the Turn too", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("quick talker", a);
  const service = new SeatService({ ...deps, directInput: slowSteering(a, await running(a, "long work"), 250).direct });
  const results = await Promise.all([say(service, seatId, "first"), later(() => say(service, seatId, "second"))]);
  assert.deepEqual(results.map(result => [result.state, result.delivery]), [["sent", "interjected"], ["sent", "interjected"]]);
  assert.deepEqual(await inSession(a), ["long work:processing"]);
});

test("someone else's input holding the Session for a moment does not turn an interjection into a queued message", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("shared input", a);
  const { direct, lock } = slowSteering(a, await running(a, "long work"), 0);
  const release = lock.acquire(projectId, a);
  setTimeout(release, 250);
  const said = await say(new SeatService({ ...deps, directInput: direct }), seatId, "after you");
  assert.deepEqual([said.state, said.delivery], ["sent", "interjected"]);
  assert.deepEqual(await inSession(a), ["long work:processing"]);
});

test("the explanation for a limited identity is not replaced by the plain one when the pump gets there first", async () => {
  noGrant.clear();
  const seatId = await register("pump first");
  const elsewhere = await session();
  const limited: Principal = { ...owner, actorId: "fenced", sessionIds: [elsewhere] };
  identities.push({ token: "f".repeat(40), actorId: "fenced", projectIds: [projectId], sessionIds: [elsewhere], permissions: ["session"], identityKind: "human" });
  try {
    let first = true;
    const slow = new SeatService({ ...deps, grants: async project => {
      if (first) { first = false; await new Promise(resolve => setTimeout(resolve, 250)); }
      return deps.grants(project);
    } });
    const request = { operationId: randomUUID(), messageId: randomUUID(), content: "to whoever comes", whenBusy: "queue" as const };
    const [sent] = await Promise.all([slow.send(limited, projectId, seatId, request), later(() => seats.deliverHeld(projectId))]);
    assert.match(sent.held!.reason, /会送不出去/);
    assert.match((await seats.message(limited, projectId, seatId, request.messageId)).held!.reason, /会送不出去/);
  } finally { identities.pop(); }
});

/** What an identity is missing after a change of main Session names which of the three it is. */
test("each missing grant says which one it is", async () => {
  const at = { projectId, sessionId: "previous", senderActorId: "owner" };
  const gaps = missingGrants({ fromTeam: false, sessionMessages: { grants: [{ ...at, enabled: true }] },
    directInputs: { grants: [{ ...at, canSteer: true, canStart: true }] },
    leaderResultNotices: { targets: [{ projectId, sessionId: "previous", receiverActorId: "owner" }] } }, [], projectId, "previous", "next");
  assert.deepEqual(gaps.map(gap => /身份“owner”的(.*?)授权/.exec(gap.fix)![1]), ["发消息", "插话", "开新一轮", "接收结果通知的"]);
});

test("words kept while the Session was stopped are spoken into the recovery Turn by the service's own delivery", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("recovering", a);
  const primary = await running(a, "will fail");
  const pinned = await send(seatId, "queued before the stop", "queue");
  await fail(primary);
  const first = await send(seatId, "kept one"), second = await send(seatId, "kept two");
  assert.deepEqual([first.state, second.state], ["held", "held"]);
  await release(a);
  await dispatched(pinned.sessionMessageId!, a);
  const spoken: string[] = [];
  const service = new SeatService({ ...deps, directInput: steering(a, pinned.sessionMessageId!, async () => {
    spoken.push("steer");
    return { turnId: `turn-${pinned.sessionMessageId}`, itemId: null };
  }) });
  await service.deliverHeld(projectId);
  for (const messageId of [first.messageId, second.messageId])
    assert.equal((await service.message(owner, projectId, seatId, messageId)).delivery, "interjected");
  assert.equal(spoken.length, 2);
});

test("a sentence that may join the Turn does not overtake an earlier one said to wait", async () => {
  noGrant.clear();
  const seatId = await register("order kept");
  const first = await send(seatId, "read me later", "queue"), second = await send(seatId, "then this");
  const a = await session(), primary = await running(a, "long work");
  const service = new SeatService({ ...deps, directInput: steering(a, primary, async () => ({ turnId: `turn-${primary}`, itemId: null })) });
  // The service delivers by itself after the change of Session.
  await service.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: a, expectedSeq: 0, reason: "test" });
  for (const messageId of [first.messageId, second.messageId])
    assert.equal((await service.message(owner, projectId, seatId, messageId)).delivery, "posted");
  assert.deepEqual(await inSession(a), ["long work:processing", "read me later:queued", "then this:queued"]);
});

test("a held model service suggests another main Session only when there is one on another service", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("one provider", a);
  const primary = await running(a, "will fail");
  await fail(primary);
  const holdId = randomUUID();
  await pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,reason,version,opened_at)
    VALUES($1,$2,'codex','held','authentication_failed',$3,'logged out',1,now())`, [projectId, holdId, a]);
  try {
    await session();
    const alone = await send(seatId, "while logged out");
    assert.equal(alone.held?.code, "PROVIDER_HELD");
    assert.doesNotMatch(alone.held!.actions.join(""), /主会话/);
    const other = randomUUID();
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
        native_thread_id,native_session_id,operation_id,actor_id,runtime_provider,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/seat-test','project','danger-full-access','never','ready',1,$4,$5,$6,'agent','claude',now(),now())`,
      [projectId, other, roleId, `thread-${other}`, `native-${other}`, randomUUID()]);
    try {
      await seats.deliverHeld(projectId);
      const now = await seats.message(owner, projectId, seatId, alone.messageId);
      assert.match(now.held!.actions.join(""), /换一个用别的模型服务的主会话/);
      assert.match(now.held!.actions.join(""), PLAIN);
    } finally { await close(other); }
  } finally {
    await pool.query("UPDATE runtime_provider_hold SET state='released',version=version+1,released_at=now(),released_by='owner' WHERE hold_id=$1", [holdId]);
  }
});

test("words behind a message waiting to be sent again say the model service had no room", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("retrying", a);
  const first = await send(seatId, "hit the limit", "queue");
  await dispatched(first.sessionMessageId!, a);
  // The real path: the Turn fails for lack of room, and the message goes back to the queue to be sent again.
  const messages = new SessionMessageService({ uow, clock: { now }, ids: { next: randomUUID } } as ConstructorParameters<typeof SessionMessageService>[0]);
  await messages.settle(projectId, first.sessionMessageId!, { id: `turn-${first.sessionMessageId}`, status: "failed",
    completedAtUtc: now(), error: { category: "rate_limited", summary: "busy" } } as Parameters<SessionMessageService["settle"]>[2], null);
  const second = await send(seatId, "one more while waiting");
  for (const view of [second, await seats.message(owner, projectId, seatId, first.messageId)]) {
    assert.deepEqual([view.state, view.waiting?.code, view.waiting?.canRelease, view.waiting?.recovers], ["sent", "RATE_LIMITED", false, true]);
    assert.match(view.waiting!.reason, /没有容量，会自动再试/);
    assert.match(view.waiting!.reason, PLAIN);
  }
  assert.equal((await readingSeats().message(owner, projectId, seatId, first.messageId)).waiting!.reason, "模型服务一时没有容量。这个服务现在只能看，要等装上新版才会再试。话已经排队，轮到时读。");
  // The list says when, to those who see only the agent; not where the service can only be read, for nothing is sent there.
  const retryAt = async (of = seats) => (await of.list(owner, projectId)).find(seat => seat.seatId === seatId)!.retryAt;
  const due = (await pool.query("SELECT retry_at FROM session_message WHERE message_id=$1", [first.sessionMessageId])).rows[0].retry_at as Date;
  assert.equal(await retryAt(), due.toISOString()); assert.equal(await retryAt(readingSeats()), undefined);
  assert.equal((await seats.list(owner, projectId)).filter(seat => seat.retryAt).length, 1, "no other seat waits for it");
  // The Session is at something else meanwhile: nothing is sent at that time.
  const other = await running(a, "something else meanwhile"); assert.equal(await retryAt(), undefined);
  await messages.settle(projectId, other, { id: `turn-${other}`, status: "completed", completedAtUtc: now() } as Parameters<SessionMessageService["settle"]>[2], "done");
  assert.equal(await retryAt(), due.toISOString());
  // Nor is a time told that has passed.
  const clock = Date.now; Date.now = () => due.getTime();
  try { assert.equal(await retryAt(), undefined); } finally { Date.now = clock; }
  // Nor while the model service is paused.
  const hold = randomUUID();
  await pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted',$3,'spent',1,now())`, [projectId, hold, a]);
  assert.equal(await retryAt(), undefined);
  await pool.query("UPDATE runtime_provider_hold SET state='released',version=version+1,released_at=now(),released_by='owner' WHERE hold_id=$1", [hold]);
  // What is sent again now needs somebody: what waits behind it does not get going by itself either.
  const recovers = async () => (await seats.message(owner, projectId, seatId, second.messageId)).waiting!.recovers;
  await pool.query("UPDATE session_message SET blocked_reason='MESSAGE_BUDGET_EXHAUSTED: x',version=version+1 WHERE message_id=$1", [first.sessionMessageId]);
  assert.equal(await recovers(), undefined); assert.equal(await retryAt(), undefined);
});

test("once the last of the tries found no room either, the list says no time any more, and that the Session stands still", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("tried out", a), said = await send(seatId, "no room at all", "queue"), id = said.sessionMessageId!;
  const messages = new SessionMessageService({ uow, clock: { now }, ids: { next: randomUUID } } as ConstructorParameters<typeof SessionMessageService>[0]);
  const seat = async () => (await seats.list(owner, projectId)).find(one => one.seatId === seatId)!;
  const refused = async () => { await dispatched(id, a); await messages.settle(projectId, id, { id: `turn-${id}`, status: "failed",
    completedAtUtc: now(), error: { category: "rate_limited", summary: "busy" } } as Parameters<SessionMessageService["settle"]>[2], null); };
  for (let n = 1; n <= RATE_LIMIT_RETRY_DELAYS_MS.length; n++) {
    await refused();
    const { retryAt, blocked } = await seat(); assert.ok(retryAt, `try ${n}`); assert.equal(blocked, null, "it is not stopped: it goes on by itself");
  }
  await refused();
  const over = await seat();
  assert.equal((await pool.query("SELECT state FROM session_message WHERE message_id=$1", [id])).rows[0].state, "failed");
  assert.equal(over.retryAt, undefined); assert.equal(over.blocked?.code, "RECOVERY_BLOCKED"); assert.match(over.blocked!.reason, PLAIN);
});

test("an interrupted Turn still being checked is said as that, not as the agent being busy", async () => {
  noGrant.clear();
  const a = await session(), seatId = await register("checking", a);
  const primary = await running(a, "cut off");
  await pool.query("UPDATE session_message SET blocked_reason=$2,version=version+1 WHERE message_id=$1",
    [primary, "等待原生终态核对：原轮次已中断，没有完成时间；等待线程连续 10 分钟没有新事件"]);
  const blocked = (await seats.list(owner, projectId)).find(seat => seat.seatId === seatId)!.blocked;
  assert.deepEqual([blocked?.code, blocked?.canRelease], ["TURN_UNSETTLED", false]);
  assert.match(blocked!.reason, /上一轮中断了，正在核对，最多等约 10 分钟.*要你放行/);
  const said = await send(seatId, "during the check", "queue");
  assert.deepEqual([said.state, said.waiting?.code, said.waiting?.canRelease, "recovers" in said.waiting!], ["sent", "TURN_UNSETTLED", false, false]);
  assert.match(said.waiting!.reason, /上一轮中断了/);
  const later = "上一轮中断了，还没核对完。这个服务现在只能看，要等装上新版才会接着核对。", reading = readingSeats();
  assert.equal((await reading.list(owner, projectId)).find(seat => seat.seatId === seatId)!.blocked!.reason, later);
  assert.equal((await reading.message(owner, projectId, seatId, said.messageId)).waiting!.reason, `${later}话已经排队，按先后顺序读。`);
  const direct = steering(a, primary, async () => ({ turnId: "t", itemId: null }));
  const capability = await direct.capability(owner, projectId, a);
  assert.deepEqual([capability.available, capability.reasonCode, capability.canRelease], [false, "TURN_UNSETTLED", false]);
});

/** The owner presses stop on a running Turn and the engine ends it as interrupted. */
async function stopByOwner(sessionId: string, messageId: string) {
  const messages = new SessionMessageService({ uow, clock: { now }, ids: { next: randomUUID } } as unknown as ConstructorParameters<typeof SessionMessageService>[0]);
  const { message, processing } = await messages.detail(projectId, messageId);
  const result = await workflow.execute(owner, { type: "session.message.interrupt", projectId, operationId: randomUUID(), messageId, sessionId,
    processingId: processing!.id, nativeTurnId: processing!.nativeTurnId!, expectedMessageVersion: message.version,
    expectedProcessingVersion: processing!.version, reason: "stop" });
  assert.equal(result.status, "applied", JSON.stringify(result));
  await messages.settle(projectId, messageId, { id: processing!.nativeTurnId!, status: "interrupted", completedAtUtc: now() }, null);
}
const releases = async (sessionId: string) => (await pool.query("SELECT reason FROM session_recovery_decision WHERE session_id=$1", [sessionId])).rows.map(row => row.reason);

test("the owner's next words to a seat they stopped release it and go in, once", async () => {
  noGrant.clear();
  const a = await session();
  const seatId = await register("stopped by me", a);
  await stopByOwner(a, await running(a, "the work"));
  const second: Principal = { ...owner, actorId: "second-person" };
  const theirs = await seats.send(second, projectId, seatId, { operationId: randomUUID(), messageId: randomUUID(), content: "not mine to release", whenBusy: "interject" });
  assert.deepEqual([theirs.state, theirs.held?.code], ["held", "RECOVERY_BLOCKED"]);
  assert.deepEqual(await releases(a), []);
  const request = { operationId: randomUUID(), messageId: randomUUID(), content: "go on", whenBusy: "interject" as const };
  assert.equal((await seats.send(owner, projectId, seatId, request)).state, "sent");
  await seats.send(owner, projectId, seatId, request);
  await send(seatId, "and then this", "queue");
  assert.deepEqual(await releases(a), ["所有者停下后又说了一句"]);
  assert.deepEqual(await inSession(a), ["the work:failed", "go on:queued", "and then this:queued"]);
});

test("words queued before the owner's stop still go first after they say something more", async () => {
  noGrant.clear();
  const a = await session();
  const seatId = await register("stopped with words waiting", a);
  const primary = await running(a, "the work");
  const before = await send(seatId, "queued before the stop", "queue");
  await stopByOwner(a, primary);
  const after = await send(seatId, "said after the stop");
  assert.deepEqual([after.state, after.held?.code], ["held", "RECOVERY_IN_PROGRESS"]);
  assert.deepEqual(await releases(a), ["所有者停下后又说了一句"]);
  assert.deepEqual(await inSession(a), ["the work:failed", "queued before the stop:queued"]);
  await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE message_id=$1", [before.sessionMessageId]);
  await seats.deliverHeld(projectId);
  assert.deepEqual(await inSession(a), ["the work:failed", "queued before the stop:cancelled", "said after the stop:queued"]);
});

test("words said before the stop and delivered around its end release nothing", async () => {
  noGrant.clear();
  const a = await session();
  const seatId = await register("old words delivered late", a);
  const primary = await running(a, "the work");
  noGrant.add(a);
  assert.equal((await send(seatId, "said before the stop", "queue")).held?.code, "MESSAGE_GRANT_MISSING");
  noGrant.clear();
  // The Turn ends between the pump reading the Session and its posting of the words.
  let ending: (() => Promise<void>) | null = () => stopByOwner(a, primary);
  const late = new SeatService({ ...deps, authority: async (...args: Parameters<typeof deps.authority>) => {
    const end = ending; ending = null; await end?.();
    return deps.authority(...args);
  } } as unknown as SeatServiceDeps);
  await late.deliverHeld(projectId);
  assert.equal(ending, null, "the delivery was under way");
  assert.deepEqual(await releases(a), []);
});

test("the owner's words that cannot be delivered to a stopped seat release nothing", async () => {
  noGrant.clear();
  const a = await session();
  const seatId = await register("stopped and without a grant", a);
  await stopByOwner(a, await running(a, "the work"));
  noGrant.add(a);
  // Kept, under the gate that is still closed.
  assert.equal((await send(seatId, "cannot go in")).state, "held");
  assert.deepEqual(await releases(a), []);
  noGrant.clear();
});

test("a team revision written by a newer version: words still go out, and nothing takes the team before it for the team now", async () => {
  noGrant.clear();
  const a = await session("reading-agent"), b = await session("reading-agent");
  const seatId = await register("reading", a);
  const latest = async () => (await pool.query("SELECT version FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [projectId])).rows[0] as { version: number } | undefined;
  const member = (sessionId: string) => ({ name: "reading", roleId, actorId: "reading-agent", sessionId });
  const configure = (expectedVersion: number, spec: object | null) => workflow.execute(owner, { type: "team.configure", projectId, operationId: randomUUID(),
    expectedVersion, reason: "reading", spec } as never);
  const start = await latest() ?? { version: 0 };
  assert.equal((await configure(start.version, { members: [member(a)], routes: [] })).status, "applied");
  // What a newer version may write: the member moved to another Session, and a section this version has never heard of.
  const newer = start.version + 2;
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,$2,$3,'owner','newer',now())",
    [projectId, newer, { members: [member(b)], routes: [], future: [{ x: 1 }] }]);

  const said = await send(seatId, "words for an agent", "queue");
  assert.equal(said.state, "sent");
  assert.deepEqual(await inSession(a), ["words for an agent:queued"]);

  const unreadable = (error: unknown) => error instanceof DomainError && error.code === "TEAM_UNREADABLE" && error.message.includes(`第 ${newer} 版`) && error.message.includes("future");
  await assert.rejects(workflow.getTeam(owner, projectId), unreadable);
  await assert.rejects(seats.plan(owner, projectId), unreadable);
  // By the team before it this seat's member is on Session a, and by no team at all the seat could be moved by hand: neither may be the answer.
  await assert.rejects(seats.assign(owner, projectId, seatId, { operationId: randomUUID(), sessionId: b, expectedSeq: 1, reason: "x" }), unreadable);
  await assert.rejects(seats.preview(owner, projectId, seatId, b), unreadable);
  const compositions: Array<{ projectId: string; version: number; part: string }> = [];
  assert.ok(!(await readTeamCompositions(pool, compositions)).some(c => c.projectId === projectId));
  assert.deepEqual(compositions, [{ projectId, version: newer, part: "future" }], "the service can say that it fell back");

  // A revision this version can write replaces it; the past keeps the gap and says so.
  assert.equal((await configure(start.version, { members: [member(b)], routes: [] })).status, "rejected");
  assert.equal((await configure(newer, { members: [member(b)], routes: [] })).status, "applied");
  const plan = await seats.plan(owner, projectId);
  assert.deepEqual([plan.teamVersion, plan.unreadableTeam], [newer + 1, [{ version: newer, part: "future" }]]);
  assert.deepEqual(plan.seats.map(seat => [seat.name, seat.tenures.map(tenure => tenure.sessionId)]), [["reading", [a, b]]]);
});

test("squads are stored as written and read back whole, and one with a leader says when that leader would get nothing", async () => {
  const lead = await session("squad-lead"), one = await session("squad-one");
  const team = { members: [{ name: "coordinator", roleId, actorId: "coordinator" }, { name: "first", roleId, actorId: "squad-lead", sessionId: lead },
    { name: "second", roleId, actorId: "squad-one", sessionId: one }], routes: [] };
  const version = async () => (await workflow.getTeam(owner, projectId))!.version;
  const configure = async (spec: object) => workflow.execute(owner, { type: "team.configure", projectId, operationId: randomUUID(), expectedVersion: await version(), reason: "squads", spec } as never);
  const squads = [{ name: "helpers", title: "帮手", members: ["first", "second"] }];
  assert.equal((await configure({ ...team, squads })).status, "applied");
  assert.deepEqual((await workflow.getTeam(owner, projectId))!.spec!.squads, squads);

  const channels = [{ between: ["first", "second"], within: "task" }];
  const led = [{ name: "helpers", lead: "first", members: ["coordinator"] }];
  const written = await configure({ members: team.members, routes: [], channels, notices: { to: "second", sender: "notice-bot", level: "all" }, squads: led });
  assert.equal(written.status, "applied");
  assert.match(JSON.stringify(written), /没开通知包.*组长收不到：通知照旧都到 second/);
  assert.deepEqual((await workflow.getTeam(owner, projectId))!.spec!.squads, led);
});
