// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import type { DirectInputCapability, DirectInputReceipt } from "@evoloop/contracts/direct-input";
import { DomainError } from "@evoloop/contracts/ports";
import { WorkflowService } from "@evoloop/core";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { PgDirectInputs } from "../src/direct-input.ts";
import { DirectInputService } from "../../../apps/coordinator/src/direct-input/service.ts";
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
const deps: SeatServiceDeps = { uow, execute: (principal, command) => workflow.execute(principal, command as Parameters<typeof workflow.execute>[1]),
  directInput: {
    capability: async () => capability,
    submit: async (_principal, _project, sessionId, command) => {
      interjected.push({ sessionId, content: command.content });
      return { inputId: command.inputId, state: "accepted" } as unknown as DirectInputReceipt;
    },
    get: async () => { throw new DomainError("NOT_FOUND", "none"); },
  },
  grants: async () => ({ messagesEnabled: true, fromTeam: false, hubGrant: () => false, sessionMessages: { grants } }),
  identities: async () => identities, posted: () => {}, canWrite: () => true, now,
  signer: async (_project, sessionId) => signs.get(sessionId) ?? null };
const seats = new SeatService(deps);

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
async function running(sessionId: string, content: string) {
  const messageId = randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner',$5,'processing',1,now() - interval '1 minute',now())`, [projectId, messageId, randomUUID(), sessionId, content]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now(),now())`,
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
