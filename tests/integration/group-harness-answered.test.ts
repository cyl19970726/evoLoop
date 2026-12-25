// The send gate's "already answered" rule against the observer's real order of events (docs/architecture/group-assistant-harness.md §5.5):
// within one group assistant Turn the assistant reads the group, then asks; the observer stores what that read returned only when the Turn has
// settled. A message read before the question is never its answer, however late it was stored. PostgreSQL stores, the real pump and recognizer.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgGroupHarness, PgGroupOutbound } from "@evoloop/adapter-postgres/group-harness";
import { groupHarnessConfigurationSchema } from "../../apps/coordinator/src/group-harness/configuration.ts";
import { GroupHarnessPump } from "../../apps/coordinator/src/group-harness/pump.ts";
import { submitOutbound } from "../../apps/coordinator/src/group-harness/outbound.ts";
import { DEFAULT_GATE_TUNING } from "../../apps/coordinator/src/group-harness/gate.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_answered_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });
const projectId = randomUUID(), sessionId = randomUUID(), groupId = randomUUID();
const leader: Principal = { actorId: "leader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };

async function asReplica(sql: string, values: unknown[]): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, values);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
}
before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId, operationId: randomUUID(), title: "Harness" });
  await asReplica(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`, [projectId, sessionId, randomUUID(), `thread-${sessionId}`, `native-${sessionId}`, randomUUID()]);
  const result = await workflow.execute(leader, { type: "message.group.register", projectId, operationId: randomUUID(), groupId, provider: "wechat", connectionId: "wx",
    conversationId: "group-0@chatroom", label: "群 0", audience: "agency", ownerActorId: "leader", sessionId, wake: "doorbell" } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  // IF EXISTS: when the migration failed the schema may not be there, and the cleanup must not hide that failure.
  try { await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await c.end(); }
});

/** A group assistant Turn that settled at `settledAt`. */
async function settledTurn(settledAt: string): Promise<string> {
  const messageId = randomUUID(), turnId = `turn-${randomUUID()}`;
  await asReplica(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'wechat-doorbell','新消息','replied',1,$5,$5)`, [projectId, messageId, randomUUID(), sessionId, settledAt]);
  await asReplica(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,
    read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'assistant','completed',$6,$7,1,$8,$8)`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), turnId, "a".repeat(64), settledAt]);
  return turnId;
}
/** What the runtime gives back for a Turn: one group read, with the start its page entry carries (absent when `readAt` is null). */
const readItem = (readAt: number | null, events: Array<[number, string, string]>) => ({ id: randomUUID(), type: "commandExecution", command: "python3 wechat.py read --id group-0@chatroom", exitCode: 0,
  ...(readAt === null ? {} : { startedAtMs: readAt, completedAtMs: readAt + 800 }),
  aggregatedOutput: JSON.stringify({ events: events.map(([cursor, sender, text]) => ({ cursor, direction: "incoming", kind: "message_observed", message: { sender, text } })) }) });

test("a message the assistant read before asking, stored when that Turn settled, does not answer the question; one read after it does", async () => {
  const entry = groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "harness", sendGate: "enforce", defect: { owner: "dev" },
    quietStart: false, groups: [{ groupId, owners: [{ senderId: "wxid_boss", label: "老王" }] }] }])[0]!;
  const itemsOf = new Map<string, unknown[]>();
  const errors: string[] = [];
  const pump = new GroupHarnessPump({ canWrite: () => true, entries: async () => [entry], store: p => new PgGroupHarness(pool, p),
    items: async (_p, _s, turnId) => itemsOf.get(turnId) ?? [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null,
    execute: async () => ({ status: "applied" }), incoming: p => new PgGroupOutbound(pool, p), now: () => new Date().toISOString(),
    onError: (error, context) => errors.push(`${context}: ${error instanceof Error ? error.message : String(error)}`) });
  const outbound = new PgGroupOutbound(pool, projectId);
  const settings = { tuning: DEFAULT_GATE_TUNING, owners: entry.groups[0]!.owners };
  const assistant = { actorId: "assistant", mayWrite: () => true };
  const ask = async (text: string, at: number) => {
    const r = await submitOutbound(outbound, async () => [], assistant, { outboundId: randomUUID(), groupId, text, kind: "message" }, new Date(at).toISOString(), "enforce", settings);
    if (r.outbound.verdict === "pass") await outbound.markSent(r.outbound.outboundId, { sent: true, detail: "ok", at: new Date(at + 1_000).toISOString() });
    return r.outbound;
  };
  const t0 = Date.now() - 60 * 60_000, minute = 60_000;

  // Turn 1, in its real order: the assistant reads the group (the agency says H-8001's charge failed), then asks about H-8001; the Turn settles
  // and only then does the observer store what the read returned. The question was asked with no newer cursor seen.
  const turn1 = await settledTurn(new Date(t0 + 3 * minute).toISOString());
  itemsOf.set(turn1, [readItem(t0 + minute, [[101, "wxid_agent", "H-8001 扣款失败了"]])]);
  const first = await ask("H-8001 要换号吗？", t0 + 2 * minute);
  assert.deepEqual([first.verdict, first.seenCursor], ["pass", null]);
  await pump.observe(entry);
  const stored = await outbound.incomingSince(groupId, new Date(t0 - minute).toISOString());
  assert.deepEqual(stored.map(m => [m.cursor, m.readAt, m.seenAt]), [["101", new Date(t0 + minute).toISOString(), new Date(t0 + 3 * minute).toISOString()]],
    "stored at the Turn's end, with when it was read");
  // The same question again: what was read before it is no answer.
  const again = await ask("H-8001 这个号要不要换？", t0 + 4 * minute);
  assert.deepEqual([again.verdict, again.rules], ["pass", []], "read before the question: not its answer");

  // Turn 2: a read whose start the runtime did not give. A reply there is not counted: better let a question through than stop it wrongly.
  const turn2 = await settledTurn(new Date(t0 + 6 * minute).toISOString());
  itemsOf.set(turn2, [readItem(null, [[102, "wxid_agent", "H-8001 换了，新号 H-8009"]])]);
  await pump.observe(entry);
  const unknownTime = await ask("H-8001 这个号换了没有？", t0 + 7 * minute);
  assert.ok(!unknownTime.rules.includes("answered_question"), "a reply read at an unknown time does not count");

  // Turn 3: the agency answers after the question and the assistant reads it then: now the question is answered.
  const turn3 = await settledTurn(new Date(t0 + 10 * minute).toISOString());
  itemsOf.set(turn3, [readItem(t0 + 9 * minute, [[103, "wxid_agent", "H-8001 已换好，新号 H-8010"]])]);
  await pump.observe(entry);
  const answered = await ask("H-8001 这个号换好了吗？", t0 + 11 * minute);
  assert.deepEqual([answered.verdict, answered.rules], ["blocked", ["answered_question"]]);
  assert.match(answered.findings[0]!.message, /来信游标 103/);
  assert.deepEqual(errors, []);
});
