// A seat's question nobody answers: released for nobody, never answered for anyone, and never overriding a person's answer.
// Real PostgreSQL store and service, the coordinator's bridge, and a runtime that records exactly what each question received.
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { NativeInputService, applyNativeInputReply } from "@evoloop/core/native-input";
import type { Principal, RuntimeSessionRecord } from "@evoloop/contracts";
import type { NativeInputCapture, NativeInputEvent } from "@evoloop/contracts/native-input";
import type { RuntimePort } from "@evoloop/contracts/runtime";
import { DomainError } from "@evoloop/contracts/ports";
import { NativeInputBridge } from "../../apps/coordinator/src/runtime/native-input.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("native input tests require a dedicated evoloop test database");
const schema = `el_nobody_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const projectId = randomUUID(), connectionId = randomUUID();
const start = "2026-10-27T00:00:00.000Z", later = "2026-10-27T06:00:00.000Z";
let clock = start;
const service = new NativeInputService({ uow, clock: { now: () => clock }, ids: { next: randomUUID } });
const owner: Principal = { actorId: "owner", identityKind: "human", projectIds: [projectId], permissions: ["task", "document", "session"], decisions: true };
/** One Session per question (a Session runs one message at a time), each with its Role. */
const sessions = new Map<string, { role: "development" | "assistant"; thread: string }>();

const live = new Set<string>();
const received: Array<{ id: string; answers: Record<string, string[]> }> = [];
let listener: ((event: NativeInputEvent) => void | Promise<void>) | null = null;
const runtime = {
  nativeInputConnectionId: () => connectionId,
  onNativeInput(value: typeof listener) { listener = value; return () => { listener = null; }; },
  hasPendingInput: (id: string, connection: string) => connection === connectionId && live.has(id),
  async respondToInput(id: string, _connection: string, answers: Record<string, string[]>) { received.push({ id, answers }); live.delete(id); },
} as unknown as RuntimePort;
const bridge = new NativeInputBridge({ service, canWrite: () => true, projects: async () => [projectId],
  principal: async (_project, actorId) => actorId === owner.actorId ? owner : null,
  session: async (_project, id) => {
    const value = sessions.get(id)!;
    return { projectId, id, roleId: value.role, state: "ready", nativeThreadId: value.thread } as RuntimeSessionRecord;
  },
  executionAuthorized: async () => true, now: () => clock,
  mayAsk: session => session.roleId === "development", answerWithinMs: 6 * 3600_000 });
bridge.attach(runtime);

before(async () => {
  await migrate(url!, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,$2,$3)", [projectId, "Nobody answers", start]);
});
after(async () => {
  bridge.detach(); await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

/** A question from the given seat, inside a message the owner sent it (its source), captured through the bridge. */
async function ask(role: "development" | "assistant", isOther: boolean): Promise<NativeInputCapture> {
  const s = { id: randomUUID(), thread: `thread-${randomUUID()}` }, turnId = `turn-${randomUUID()}`, messageId = randomUUID();
  sessions.set(s.id, { role, thread: s.thread });
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',$7,$7)`,
    [projectId, s.id, role, s.thread, `${s.thread}-session`, randomUUID(), start]);
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,
    content,state,version,created_at,updated_at) VALUES($1,$2,$3,'owned',$4,'owner','Do it','processing',1,$5,$5)`,
    [projectId, messageId, randomUUID(), s.id, start]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,
    receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'receiver','running',$6,$7,1,$8,$8)`, [projectId, randomUUID(), messageId, s.id, randomUUID(), turnId, "a".repeat(64), start]);
  const capture: NativeInputCapture = { projectId, sessionId: s.id, id: randomUUID(), connectionId, nativeRequestId: randomUUID(),
    threadId: s.thread, turnId, itemId: "item", method: "item/tool/requestUserInput", isBlocking: true, supported: true,
    unavailableReason: null, observedAt: clock,
    questions: [{ id: "q1", header: "方案", question: "用哪个方案？", isOther, options: [{ label: "甲", description: "一" }, { label: "乙", description: "二" }] }] };
  live.add(capture.id);
  await listener!({ type: "requested", request: capture });
  return capture;
}
const reply = (id: string, version: number, operationId = randomUUID(), answers = { q1: ["乙"] }) => uow.transaction(projectId, tx =>
  applyNativeInputReply(tx, owner, { type: "session.input.reply", projectId, operationId, inputRequestId: id, expectedVersion: version, answers }, clock));
const sentTo = (id: string) => received.filter(item => item.id === id);
const refused = (code: string, text: RegExp) => (error: unknown) => error instanceof DomainError && error.code === code && text.test(error.message);

for (const isOther of [false, true]) {
  const kind = isOther ? "a question that also takes free text" : "an option-only question";

  test(`a seat whose Role may not ask: ${kind} is released at once and never reaches the owner`, async () => {
    clock = start;
    const c = await ask("assistant", isOther);
    const record = (await service.get(projectId, c.id))!;
    // What the runtime received is what was saved, under the saved operation, for this question only.
    assert.deepEqual(sentTo(c.id), [{ id: c.id, answers: record.response!.answers }]);
    assert.deepEqual(record.response!.answers, isOther ? { q1: [record.response!.answers.q1![0]!] } : { q1: [] }, "an option is never picked");
    if (isOther) assert.match(record.response!.answers.q1![0]!, /不能停下来问使用者，没有人会回答/);
    assert.equal(record.response!.by, "role_not_allowed"); assert.equal(record.response!.outcome, "submitted");
    assert.ok(record.response!.operationId);
    assert.equal((await service.pendingQuestions(projectId)).some(item => item.id === c.id), false);
    await assert.rejects(() => reply(c.id, record.version), refused("INPUT_NOT_REPLYABLE", /不能停下来问使用者，已经让它按自己的判断接着做了/));
    await assert.rejects(() => bridge.requireReply(owner, projectId, c.id), /不能停下来问使用者，已经让它按自己的判断接着做了/);
  });

  test(`nobody answers in time: ${kind} is released once, and a late answer is told why in a sentence`, async () => {
    clock = start;
    const c = await ask("development", isOther);
    const asked = (await service.get(projectId, c.id))!;
    assert.equal(asked.state, "pending");
    assert.equal((await service.pendingQuestions(projectId)).some(item => item.id === c.id), true, "on the owner's list");
    clock = later;
    await bridge.pump(projectId, []);
    await bridge.pump(projectId, []);
    const record = (await service.get(projectId, c.id))!;
    assert.deepEqual(sentTo(c.id), [{ id: c.id, answers: record.response!.answers }], "released once");
    if (isOther) assert.match(record.response!.answers.q1![0]!, /6 小时内没有回答这个问题。请按你的判断继续/);
    else assert.deepEqual(record.response!.answers, { q1: [] });
    assert.equal(record.response!.by, "answer_timeout"); assert.equal(record.response!.outcome, "submitted");
    // The owner answers from the page they loaded before: the version they hold is stale, and the refusal still says why.
    await assert.rejects(() => reply(c.id, asked.version), refused("INPUT_NOT_REPLYABLE", /等了太久没人答，席位已经按自己的判断接着做了/));
    assert.deepEqual(sentTo(c.id).length, 1);
  });
}

test("the owner answers first and the time runs out after: the seat receives the owner's answer, once, under the owner's operation", async () => {
  clock = start;
  const c = await ask("development", false);
  const operationId = randomUUID();
  await reply(c.id, (await service.get(projectId, c.id))!.version, operationId);
  clock = later;
  await bridge.pump(projectId, []);
  await bridge.pump(projectId, []);
  const record = (await service.get(projectId, c.id))!;
  assert.deepEqual(sentTo(c.id), [{ id: c.id, answers: { q1: ["乙"] } }]);
  assert.equal(record.response!.operationId, operationId); assert.equal(record.response!.actorId, "owner");
  assert.equal(record.response!.by, undefined); assert.equal(record.response!.outcome, "submitted");
});

test("an answer and the time limit at the same moment: exactly one is saved, and the seat receives exactly that one", async () => {
  const outcomes = new Set<string>();
  for (let round = 0; round < 24; round++) {
    clock = start;
    const c = await ask("development", false);
    const version = (await service.get(projectId, c.id))!.version;
    const operationId = randomUUID();
    clock = later;
    // Staggered by a few milliseconds from round to round, so both orders happen.
    const late = (ms: number) => new Promise(resolveLate => setTimeout(resolveLate, ms));
    const [answered] = await Promise.allSettled([late(round % 6).then(() => reply(c.id, version, operationId)), bridge.pump(projectId, [])]);
    outcomes.add(answered.status);
    await bridge.pump(projectId, []);
    const record = (await service.get(projectId, c.id))!;
    assert.deepEqual(sentTo(c.id), [{ id: c.id, answers: record.response!.answers }], `round ${round}: sent once, what was saved`);
    if (answered.status === "fulfilled") {
      assert.equal(record.response!.operationId, operationId); assert.equal(record.response!.by, undefined);
      assert.deepEqual(record.response!.answers, { q1: ["乙"] });
    } else {
      assert.ok(refused("INPUT_NOT_REPLYABLE", /等了太久没人答/)(answered.reason), `round ${round}: ${String(answered.reason)}`);
      assert.equal(record.response!.by, "answer_timeout"); assert.deepEqual(record.response!.answers, { q1: [] });
    }
  }
  assert.deepEqual([...outcomes].sort(), ["fulfilled", "rejected"], "both orders were exercised");
});
