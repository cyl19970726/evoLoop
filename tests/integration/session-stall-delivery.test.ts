import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test, { type TestContext } from "node:test";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { explainSessionStall, refreshSessionStalls, sessionAttentionGiven, sessionIsShut } from "@evoloop/adapter-postgres/session-attention";
import { WorkflowService } from "@evoloop/core";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import { buildServer } from "../../apps/coordinator/src/server.js";
import { requireAttentionRecipient, requireRequirementsAttentionRecipient, requirementsAttentionRecipient, standInAttentionRecipient } from "../../apps/coordinator/src/session-attention/recipient.js";
import { OpsAlertPump } from "../../apps/coordinator/src/ops-alerts/pump.js";
import { SessionAttentionPump, attentionText, listSessionAttention, openOwnerSessionAttention, pgSessionAttentionStore, postAttentionMessage } from "../../apps/coordinator/src/session-attention/pump.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const databaseUrl = process.env.TEST_DATABASE_URL!;
const migrationsDir = resolve("packages/adapter-postgres/migrations");

async function migrationNames() {
  return (await readdir(migrationsDir))
    .filter(name => /^\d{3}_.*\.mjs$/.test(name))
    .sort()
    .map(name => name.slice(0, -4));
}

async function fixture(t: TestContext, before?: number, now = () => new Date().toISOString()) {
  const schema = "stall_" + randomUUID().replaceAll("-", "");
  if (before) {
    const count = (await migrationNames()).filter(name => Number(name.slice(0, 3)) <= before).length;
    await runner({ databaseUrl, dir: migrationsDir, schema, createSchema: true, createMigrationsSchema: true,
      migrationsTable: "pgmigrations", direction: "up", count, log: () => {} });
  } else {
    await migrate(databaseUrl, schema);
  }
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    const admin = new pg.Pool({ connectionString: databaseUrl });
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const projectId = randomUUID(), roleId = fixtureRoleId("stall-fixture"), source = randomUUID(), recipient = randomUUID();
  const sender: Principal = { actorId: "notifier", projectIds: [projectId], permissions: ["task", "session", "document", "management"], decisions: true };
  const uow = new PostgresUnitOfWork(pool);
  const workflow = new WorkflowService({ uow, clock: { now },
    ids: { next: randomUUID }, hasher: { hash: input => createHash("sha256").update(input).digest("hex") } });
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'isolated alerts',now())", [projectId]);
  await seedFixtureRole(pool, projectId, roleId);
  for (const session of [source, recipient]) {
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/stall-fixture','project','danger-full-access','never','ready',1,$4,$4,$5,'fixture',now(),now())`,
      [projectId, session, roleId, "thread-" + session, randomUUID()]);
  }
  const post = (p: string, to: string, content: string, messageId: string, operationId: string) =>
    postAttentionMessage(workflow, sender, p, to, content, messageId, operationId);
  const pump = (send = post) => new SessionAttentionPump({ store: pgSessionAttentionStore(pool), canWrite: () => true,
    requirementsSessions: async () => [{ sessionId: recipient, actorId: "requirements" }],
    post: (p, to, ...payload) => send(p, to.sessionId, ...payload), onError: error => { throw error; } });
  const received = async () => (await pool.query("SELECT message_id,operation_id,content FROM session_message WHERE project_id=$1 AND session_id=$2",
    [projectId, recipient])).rows;
  const queue = async (at: string) => {
    const message = randomUUID();
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'fixture','fixture','queued',1,$5,$5)`, [projectId, message, randomUUID(), source, at]);
    return message;
  };
  const cancel = (message: string, at: string) => pool.query(
    "UPDATE session_message SET state='cancelled',version=version+1,updated_at=$3 WHERE project_id=$1 AND message_id=$2", [projectId, message, at]);
  const scan = (at: string) => refreshSessionStalls(pool, 10, null, new Date(at));
  const deliveries = async () => (await pool.query(
    "SELECT d.state,d.message_id,d.operation_id FROM session_attention_delivery d WHERE project_id=$1 ORDER BY d.attention_id", [projectId])).rows;
  return { pool, uow, workflow, sender, projectId, roleId, source, recipient, schema, post, pump, received, queue, cancel, scan, deliveries };
}

test("upgrade from 144 recovers the real legacy notice and its operation", async t => {
  const second = new Date().toISOString().slice(0, -5);
  let commandTime = second + ".123Z";
  const f = await fixture(t, 144, () => commandTime);
  const taskId = randomUUID(), attentionTime = second + ".123456Z";
  const task = await f.workflow.execute(f.sender, { projectId: f.projectId, operationId: randomUUID(), type: "task.create",
    taskId, title: "legacy attention", content: "fixture", acceptance: "check fixture", owner: f.roleId });
  assert.equal(task.status, "applied");
  const { revision } = await f.workflow.getTask(f.sender, f.projectId, taskId);
  const item = { projectId: f.projectId, sessionId: f.source, cause: "RECIPIENT_UNBOUND", taskId, createdAt: attentionTime };
  const delivered = [
    { label: "blocked in the same millisecond", state: "blocked", reason: "POST_FAILED: lost acknowledgement", timestamp: second + ".123Z" },
    { label: "pending in the same millisecond", state: "pending", reason: null, timestamp: second + ".123Z" },
    { label: "blocked in the following millisecond", state: "blocked", reason: "POST_FAILED: lost acknowledgement", timestamp: second + ".124Z" },
  ].map(sample => ({ ...sample, attentionId: randomUUID(), messageId: randomUUID(), operationId: randomUUID() }));
  for (const sample of delivered) {
    commandTime = sample.timestamp;
    await f.pool.query(`INSERT INTO session_attention(project_id,attention_id,session_id,event_id,cause,task_id,task_revision_id,created_at)
      VALUES($1,$2,$3,$2,$4,$5,$6,$7)`, [f.projectId, sample.attentionId, f.source, item.cause, taskId, revision.id, attentionTime]);
    await f.pool.query(`INSERT INTO session_attention_delivery(project_id,attention_id,recipient_session_id,state,reason)
      VALUES($1,$2,$3,$4,$5)`, [f.projectId, sample.attentionId, f.recipient, sample.state, sample.reason]);
    assert.deepEqual(await f.post(f.projectId, f.recipient, attentionText({ ...item, attentionId: sample.attentionId }),
      sample.messageId, sample.operationId), { ok: true });
  }
  const unsent = randomUUID(), ambiguous = randomUUID();
  for (const [id, state, reason] of [[unsent, "pending", null], [ambiguous, "blocked", "POST_FAILED: missing old operation"]]) {
    await f.pool.query(`INSERT INTO session_attention(project_id,attention_id,session_id,event_id,cause,task_id,task_revision_id)
      VALUES($1,$2,$3,$2,$4,$5,$6)`, [f.projectId, id, f.source, item.cause, taskId, revision.id]);
    await f.pool.query(`INSERT INTO session_attention_delivery(project_id,attention_id,recipient_session_id,state,reason)
      VALUES($1,$2,$3,$4,$5)`, [f.projectId, id, f.recipient, state, reason]);
  }
  commandTime = new Date().toISOString();
  await migrate(databaseUrl, f.schema);
  await migrate(databaseUrl, f.schema);
  await f.pump().tick();
  await f.pump().tick();
  const receiptFor = async (id: string) => (await f.pool.query(
    "SELECT state,message_id,operation_id FROM session_attention_delivery WHERE project_id=$1 AND attention_id=$2",
    [f.projectId, id])).rows[0];
  const messages = await f.received();
  for (const sample of delivered) {
    await t.test(sample.label, async () => {
      assert.deepEqual(messages.filter(message => message.content.includes(sample.attentionId)).map(message => [message.message_id, message.operation_id]),
        [[sample.messageId, sample.operationId]]);
      assert.deepEqual(await receiptFor(sample.attentionId),
        { state: "posted", message_id: sample.messageId, operation_id: sample.operationId });
    });
  }
  assert.equal((await receiptFor(unsent)).state, "posted");
  assert.deepEqual(await receiptFor(ambiguous), { state: "blocked", message_id: null, operation_id: null });
  assert.equal(messages.length, 4);
});

test("upgrade from 153 preserves an original execution-loss delivery from 152", async t => {
  const second = new Date().toISOString().slice(0, -5);
  const f = await fixture(t, 153, () => second + ".123Z");
  const ledger = async () => (await f.pool.query("SELECT name FROM pgmigrations ORDER BY id")).rows.map(row => row.name);
  const before = await ledger();
  assert.deepEqual(before.slice(-2), ["152_execution_loss_attention", "153_decision_request_subjects"]);
  const attentionId = randomUUID(), originalId = randomUUID();
  const noticeId = (kind: string) => {
    const hash = createHash("sha256").update(`session-attention:${kind}:${f.projectId}:${attentionId}:${f.recipient}`).digest("hex");
    return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  };
  const messageId = noticeId("message"), operationId = noticeId("operation");
  await f.pool.query(`INSERT INTO session_attention(project_id,attention_id,session_id,event_id,cause,created_at)
    VALUES($1,$2,$3,$4,'connection_unavailable',$5)`, [f.projectId, attentionId, f.source, originalId, second + ".123456Z"]);
  await f.pool.query(`INSERT INTO session_attention_delivery(project_id,attention_id,recipient_session_id,state,reason)
    VALUES($1,$2,$3,'blocked','POST_FAILED: lost acknowledgement')`, [f.projectId, attentionId, f.recipient]);
  const content = attentionText({ projectId: f.projectId, attentionId, sessionId: f.source, originalId, cause: "connection_unavailable",
    taskId: null, createdAt: second + ".123Z" });
  assert.deepEqual(await f.post(f.projectId, f.recipient, content, messageId, operationId), { ok: true });
  const expected = await migrationNames();
  assert.deepEqual(expected.slice(0, before.length + 1), [...before, "154_session_stall_attention"]);
  await runner({ databaseUrl, dir: migrationsDir, schema: f.schema, migrationsTable: "pgmigrations",
    direction: "up", count: 1, log: () => {} });
  assert.deepEqual(await ledger(), [...before, "154_session_stall_attention"]);
  const checkReceipt = async () => {
    assert.deepEqual(await f.deliveries(), [{ state: "posted", message_id: messageId, operation_id: operationId }]);
    assert.deepEqual(await f.received(), [{ message_id: messageId, operation_id: operationId, content }]);
  };
  const checkOriginal = async () => {
    await f.pump().tick();
    await checkReceipt();
    assert.equal((await listSessionAttention(f.pool, f.projectId)).items[0]?.originalId, originalId);
  };
  await checkReceipt();

  // The pump as it is now needs four things from later migrations: the idle-queue columns of 158, the own_session table of
  // 209_own_session, which keeps the owner's own Sessions out of the team's alarms, the loss reason and recoverable-gate view of
  // 214_child_loss_gate_recovery, and the view of 232_quota_pause_by_account that says which Sessions a pause stops. Exercise it at the
  // first checkpoint with all of them (an installation migrates the database before the service of that version starts), after verifying the original receipt at 154. A row
  // from before 214 has no loss reason, so its notice reads as it did.
  const firstUsable = expected.indexOf("232_quota_pause_by_account");
  if (firstUsable !== -1) {
    const checkpoint = expected.slice(0, firstUsable + 1);
    await runner({ databaseUrl, dir: migrationsDir, schema: f.schema, migrationsTable: "pgmigrations",
      direction: "up", count: checkpoint.length - before.length - 1, log: () => {} });
    assert.deepEqual(await ledger(), checkpoint);
  }
  await checkOriginal();

  for (let pass = 0; pass < 2; pass++) {
    await migrate(databaseUrl, f.schema);
    assert.deepEqual(await ledger(), expected);
    await checkOriginal();
  }
});

test("a resolved stall reconciles an accepted message without sending again", async t => {
  const f = await fixture(t);
  const message = await f.queue("2026-12-13T03:52:00Z");
  await f.scan("2026-12-13T04:02:01Z");
  await f.pump(async (...args) => {
    await f.post(...args);
    throw new Error("lost acknowledgement");
  }).tick();
  const [notice] = await f.received();
  await f.cancel(message, "2026-12-13T04:03:00Z");
  await f.scan("2026-12-13T04:03:01Z");
  await f.pump(async () => { assert.fail("a resolved incident must not send"); }).tick();
  assert.deepEqual(await f.deliveries(), [{ state: "posted", message_id: notice.message_id, operation_id: notice.operation_id }]);
  assert.equal((await f.received()).length, 1);
});

test("a resolved stall retains the original rejected operation and its attempt timestamp", async t => {
  const f = await fixture(t);
  const message = await f.queue("2026-12-13T03:52:00Z");
  await f.scan("2026-12-13T04:02:01Z");
  const delivery = async () => (await f.pool.query(`SELECT state,reason,operation_id,attempted_at::text
    FROM session_attention_delivery WHERE project_id=$1`, [f.projectId])).rows[0];
  const recipientState = (state: "unknown" | "ready") => f.pool.query(
    "UPDATE runtime_session SET state=$3,version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2",
    [f.projectId, f.recipient, state]);
  let outcome: Awaited<ReturnType<typeof f.post>> | undefined;
  await f.pump(async (...args) => {
    await recipientState("unknown");
    outcome = await f.post(...args);
    throw new Error("lost refusal acknowledgement");
  }).tick();
  assert.deepEqual(outcome, {
    ok: false, reason: "MESSAGE_POST_REJECTED:SESSION_NOT_READY", definitelyRejected: true,
  });
  const original = await delivery();
  assert.ok(original.attempted_at);
  await recipientState("ready");
  await f.cancel(message, "2026-12-13T04:03:00Z");
  await f.scan("2026-12-13T04:03:01Z");
  let sent = 0;
  const restart = () => f.pump(async () => { sent += 1; throw new Error("resolved incident attempted delivery"); });
  await restart().tick();
  await restart().tick();
  const settled = await delivery();
  assert.equal(settled.state, "blocked");
  assert.equal(settled.operation_id, original.operation_id);
  assert.equal(settled.attempted_at, original.attempted_at);
  const { rows: [receipt] } = await f.pool.query(
    "SELECT result FROM operation_journal WHERE project_id=$1 AND operation_id=$2", [f.projectId, settled.operation_id]);
  assert.equal(receipt?.result.status, "rejected");
  assert.equal(receipt?.result.code, "SESSION_NOT_READY");
  assert.equal(sent, 0);
  assert.deepEqual(await f.received(), []);
  assert.deepEqual(await pgSessionAttentionStore(f.pool).open(7), []);
  assert.deepEqual(await openOwnerSessionAttention(f.pool, f.projectId), []);
});

test("two non-overlapping stalls between scans have separate causes and notifications", async t => {
  const f = await fixture(t);
  const one = await f.queue("2026-12-13T03:52:00Z");
  await f.scan("2026-12-13T04:02:01Z");
  await f.pump().tick();
  await f.cancel(one, "2026-12-13T04:03:00Z");
  const two = await f.queue("2026-12-13T04:04:00Z");
  await f.scan("2026-12-13T04:14:01Z");
  await f.pump().tick();
  await f.scan("2026-12-13T04:14:02Z");
  await f.pump().tick();
  const { rows } = await f.pool.query("SELECT cause_message_id,resolved_at FROM session_stall_incident ORDER BY started_at");
  assert.deepEqual(rows.map(row => [row.cause_message_id, !!row.resolved_at]), [[one, true], [two, false]]);
  assert.equal((await f.received()).length, 2);
});

test("recheck binds the original requirements identity and its Session read permission at the message write", async t => {
  const f = await fixture(t);
  type Config = Parameters<typeof requirementsAttentionRecipient>[1];
  const configuration = (actorId: string) => ({ runtime: { enabled: true, materialCli: [
    { projectId: f.projectId, sessionId: f.recipient, sessionActorId: "fixture", cliActorId: actorId, command: "/tmp/test-cli" },
  ] } } as Config);
  const identity = (actorId: string, sessionId: string): AuthConfig[number] => ({
    token: randomUUID(), actorId, projectIds: [f.projectId], sessionIds: [sessionId], permissions: ["session"], senderClass: "requirements",
  });
  const identities = [identity("requirements", f.recipient), identity("replacement", f.recipient)];
  const original = await f.uow.read(f.projectId, reader =>
    requirementsAttentionRecipient(reader, configuration("requirements"), identities, f.projectId, f.recipient));
  assert.deepEqual(original, { actorId: "requirements", sessionId: f.recipient });
  const post = (current: Config, credentials: AuthConfig) => postAttentionMessage(f.workflow, f.sender,
    f.projectId, f.recipient, "alert", randomUUID(), randomUUID(),
    reader => requireRequirementsAttentionRecipient(reader, current, credentials, f.projectId, original!));
  const stale = await post(configuration("replacement"), identities);
  assert.deepEqual(stale, { ok: false, reason: "MESSAGE_POST_REJECTED:ATTENTION_RECIPIENT_UNAVAILABLE", definitelyRejected: true });
  assert.deepEqual(await post(configuration("requirements"), [identity("requirements", f.source)]), stale);
  assert.equal((await f.received()).length, 0);
  assert.deepEqual(await post(configuration("requirements"), identities), { ok: true });
  assert.equal((await f.received()).length, 1);
});

test("owner scope filters new incident history and Today, including delivery recipients", async t => {
  const f = await fixture(t);
  const message = await f.queue("2026-12-13T03:52:00Z");
  await f.scan("2026-12-13T04:02:01Z");
  await f.pump().tick();
  const credentials = [
    { token: randomUUID(), actorId: "owner", identityKind: "human" as const, projectIds: [f.projectId], permissions: ["session" as const] },
    { token: randomUUID(), actorId: "limited-owner", identityKind: "human" as const, projectIds: [f.projectId], permissions: ["session" as const], sessionIds: [f.source] },
    { token: randomUUID(), actorId: "outside-owner", identityKind: "human" as const, projectIds: [f.projectId], permissions: ["session" as const], sessionIds: [f.recipient] },
    { token: randomUUID(), actorId: "operator", identityKind: "human" as const, projectIds: [f.projectId], permissions: ["session" as const, "management" as const] },
  ];
  const app = await buildServer({ service: f.workflow, credentials,
    decisionsForMe: async () => ({ items: [], observedAt: new Date().toISOString() }),
    isSessionAttentionOwner: async (p, a) => p === f.projectId && a !== "operator",
    ownerSessionAttention: (p, scope) => openOwnerSessionAttention(f.pool, p, scope),
    sessionAttention: (p, visibility) => listSessionAttention(f.pool, p, visibility),
  });
  t.after(() => app.close());
  const get = async (actor: string, path: string) => {
    const token = credentials.find(c => c.actorId === actor)!.token;
    const response = await app.inject({ url: `/api/projects/${f.projectId}/${path}`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const owner = (await get("owner", "session-attention")).items[0];
  assert.equal(owner.causeMessageId, message);
  assert.equal(owner.deliveries.length, 1);
  assert.equal((await get("limited-owner", "session-attention")).items[0].deliveries.length, 0);
  assert.equal((await get("limited-owner", "decisions-for-me")).sessionAttention[0].causeMessageId, message);
  assert.deepEqual((await get("outside-owner", "session-attention")).items, []);
  assert.deepEqual((await get("outside-owner", "decisions-for-me")).sessionAttention, []);
  assert.deepEqual((await get("operator", "session-attention")).items, []);
  assert.equal((await get("operator", "decisions-for-me")).sessionAttention, undefined);
});

test("settlement of a never-sent incident preserves zero deliveries", async t => {
  const f = await fixture(t);
  const message = await f.queue("2026-12-13T03:52:00Z");
  await f.scan("2026-12-13T04:02:01Z");
  await f.pump(async () => ({ ok: false, reason: "NOTICE_SENDER_UNAVAILABLE" })).tick();
  await f.cancel(message, "2026-12-13T04:03:00Z");
  await f.scan("2026-12-13T04:03:01Z");
  await f.pump(async () => { assert.fail("a resolved incident cannot start a delivery"); }).tick();
  assert.equal((await f.received()).length, 0);
});

test("a post claimed before recovery cannot write after resolution", async t => {
  const f = await fixture(t);
  const message = await f.queue("2026-12-13T03:52:00Z");
  await f.scan("2026-12-13T04:02:01Z");
  let claimed = false;
  await f.pump(async (...args) => {
    claimed = true;
    await f.cancel(message, "2026-12-13T04:03:00Z");
    await f.scan("2026-12-13T04:03:01Z");
    const result = await f.post(...args);
    assert.deepEqual(result, {
      ok: false, reason: "MESSAGE_POST_REJECTED:STORAGE_REJECTED", definitelyRejected: true,
    });
    return result;
  }).tick();
  assert.equal(claimed, true);
  await f.pump(async () => { assert.fail("a resolved incident cannot retry its post"); }).tick();
  assert.equal((await f.received()).length, 0);
});

/** The production wiring: recipients found from configuration and identities, checked again at the write. `recipient` is the Leader's Session. */
async function withoutRequirementsSession(t: TestContext, squad?: { up?: Record<string, string>; lead?: "lead" | "source"; packets?: false; enabled?: false }) {
  const f = await fixture(t), lead = randomUUID();
  if (squad) {
    const members = [["boss", f.recipient, "leader"], ["arch", lead, "lead"], ["dev", f.source, "worker"]].map(([name, sessionId, actorId]) => ({ name, roleId: f.roleId, actorId, sessionId }));
    await f.pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/stall-fixture','project','danger-full-access','never','ready',1,$4,$4,$5,'fixture',now(),now())`, [f.projectId, lead, f.roleId, "thread-" + lead, randomUUID()]);
    await f.pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'leader','seed',now())", [f.projectId, { members, routes: [], channels: [],
      notices: { to: "boss", sender: "notifier", level: "all" }, squads: [squad.lead === "source" ? { name: "dev", title: "开发组", lead: "dev", members: ["arch"] } : { name: "dev", title: "开发组", lead: "arch", members: ["dev"], ...(squad.up && { up: squad.up }) }] }]);
  }
  type Config = Parameters<typeof requirementsAttentionRecipient>[1];
  const config = { runtime: { enabled: true, materialCli: [] }, leaderResultNotices: { enabled: squad?.enabled ?? true, packets: squad?.packets ?? true, targets: [
    { projectId: f.projectId, sessionId: f.recipient, receiverRoleId: f.roleId, receiverActorId: "leader", senderActorId: "notifier" }] } } as unknown as Config;
  const identities: AuthConfig = [
    { token: randomUUID(), actorId: "leader", projectIds: [f.projectId], permissions: ["session", "management"], decisions: true, senderClass: "leader" },
    // The requirements identity works from outside the instance: it has no Session that a message could reach.
    { token: randomUUID(), actorId: "requirements", projectIds: [f.projectId], permissions: ["session"], senderClass: "requirements" },
    { token: randomUUID(), actorId: "lead", projectIds: [f.projectId], permissions: ["session", "task"] },
    { token: randomUUID(), actorId: "worker", projectIds: [f.projectId], permissions: ["session", "task"] },
  ];
  let at = "", later = 0;
  const engine = { connected: true };
  const refused = new Set<string>();
  const pump = new SessionAttentionPump({ store: pgSessionAttentionStore(f.pool), canWrite: () => true,
    requirementsSessions: projectId => f.uow.read(projectId, async reader => {
      const found = [];
      for (const id of [f.source, f.recipient]) { const one = await requirementsAttentionRecipient(reader, config, identities, projectId, id); if (one) found.push(one); }
      return found;
    }),
    standIn: async item => {
      const explained = await explainSessionStall(f.pool, item.projectId, item.attentionId, new Date(at), 10);
      return f.uow.read(item.projectId, reader => standInAttentionRecipient(reader, config, identities, item, explained, {
        shut: sessionId => sessionIsShut(f.pool, item.projectId, sessionId, engine.connected),
        given: sessionId => sessionAttentionGiven(f.pool, item.projectId, item.attentionId, sessionId) }, Date.now() + later * 60_000));
    },
    post: async (projectId, to, content, messageId, operationId) => refused.has(to.sessionId) ? { ok: false, reason: "no room", definitelyRejected: true } : postAttentionMessage(f.workflow, f.sender, projectId, to.sessionId, content, messageId, operationId,
      reader => requireAttentionRecipient(reader, config, identities, projectId, to)),
    onError: error => { throw error; } });
  const round = async (time: string, minutesLater = 0) => { at = time; later = minutesLater; await f.scan(time); await pump.tick(); };
  const told = async (sessionId: string) => (await f.pool.query("SELECT content FROM session_message WHERE project_id=$1 AND session_id=$2 AND sender_actor_id='notifier' ORDER BY created_at", [f.projectId, sessionId])).rows.map(row => String(row.content));
  /** The leader's turn has come: the messages in its queue were read. */
  const reads = () => f.pool.query("UPDATE session_message SET state='processing',version=version+1,updated_at=now() WHERE project_id=$1 AND session_id=$2 AND state='queued'", [f.projectId, lead]);
  const skipped = async () => (await f.pool.query("SELECT reason FROM session_attention_skip WHERE project_id=$1", [f.projectId])).rows.map(row => String(row.reason).split(":")[0]);
  const work = async (sessionId: string) => {
    const message = randomUUID();
    await f.pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'fixture','long work','queued',1,now(),now())`, [f.projectId, message, randomUUID(), sessionId]);
    await f.pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,receiver_actor_id,operation_id,read_only_policy_fingerprint,state,version,started_at,updated_at)
      VALUES($1,$2,$3,$4,'fixture',$5,repeat('a',64),'dispatching',1,now(),now())`, [f.projectId, randomUUID(), message, sessionId, randomUUID()]);
    await f.pool.query("UPDATE session_message SET state='processing',version=version+1 WHERE project_id=$1 AND message_id=$2", [f.projectId, message]);
    return message;
  };
  const release = (time: string) => f.pool.query("UPDATE runtime_provider_hold SET state='released',released_at=$2,released_by='lead',release_reason='paid',version=2 WHERE project_id=$1", [f.projectId, time]);
  return { ...f, lead, engine, identities, refused, reads, round, told, skipped, work, release };
}

test("without a managed requirements Session, a stall reaches the Leader's Session, once", async t => {
  const f = await withoutRequirementsSession(t);
  const message = await f.queue("2026-12-13T03:52:00Z");
  await f.round("2026-12-13T04:02:01Z");
  const [notice, ...more] = await f.received();
  assert.equal(more.length, 0);
  assert.ok(notice, "the Leader's Session has the message");
  assert.match(notice.content, /【会话卡住】/); assert.ok(notice.content.includes(f.source)); assert.ok(notice.content.includes(message));
  assert.deepEqual(await f.deliveries(), [{ state: "posted", message_id: notice.message_id, operation_id: notice.operation_id }]);
  assert.deepEqual(await f.skipped(), []);
  await f.round("2026-12-13T04:12:01Z"); await f.round("2026-12-13T05:12:01Z");
  assert.equal((await f.received()).length, 1, "the same stall is told once");
});

test("in a squad the leader hears of a stall first; the coordinator is told once the leader has had it for as long as the file says", async t => {
  const f = await withoutRequirementsSession(t, { up: { stuck: "30m" } });
  const message = await f.queue("2026-12-13T03:52:00Z");
  await f.round("2026-12-13T04:02:01Z"); await f.round("2026-12-13T04:12:01Z", 29);
  const [first, ...more] = await f.told(f.lead);
  assert.equal(more.length, 0); assert.match(first!, /^【会话卡住】/); assert.ok(first!.includes(message));
  assert.deepEqual(await f.told(f.recipient), []); await f.reads();
  await f.round("2026-12-13T04:42:01Z", 31); assert.equal((await f.told(f.recipient)).length, 1, "after the file's 30 minutes, not the usual hour");
  await f.round("2026-12-13T05:42:01Z", 90);
  assert.equal((await f.told(f.lead)).length, 1);
  const [second, ...again] = await f.told(f.recipient);
  assert.equal(again.length, 0); assert.match(second!, /^「开发组」的组长先收到了这一条，到现在还没好。【会话卡住】/);
});

test("a leader who is busy holds nobody up: the coordinator is told in time, and that the leader has not seen it yet", async t => {
  const f = await withoutRequirementsSession(t, {});
  await f.queue("2026-12-13T03:52:00Z"); await f.round("2026-12-13T04:02:01Z"); await f.round("2026-12-13T05:02:01Z", 61);
  assert.equal((await f.told(f.lead)).length, 1);
  assert.match((await f.told(f.recipient))[0]!, /^这一条发给了「开发组」的组长，组长还没看到。【会话卡住】/);
});

test("a gate that closes after the leader was told makes it the coordinator's at once; so does the leader's own gate", async t => {
  const f = await withoutRequirementsSession(t, {});
  await f.queue(new Date(Date.now() - 11 * 60_000).toISOString()); await f.round(minutesOn(0));
  assert.equal((await f.told(f.lead)).length, 1); assert.deepEqual(await f.told(f.recipient), []);
  await quotaFailure(f); await f.round(minutesOn(1), 1); await f.round(minutesOn(2), 2);
  const [notice, ...more] = await f.told(f.recipient);
  assert.equal(more.length, 0); assert.match(notice!, /^恢复门关着、处理结果不明或原生连接断了，「开发组」的组长动不了。【会话卡住】/);

  const own = await withoutRequirementsSession(t, {});
  await own.queue("2026-12-13T03:52:00Z"); await quotaFailure(own, own.lead); await own.round("2026-12-13T04:02:01Z");
  assert.match((await own.told(own.recipient))[0]!, /^「开发组」的组长现在收不到。【会话卡住】/); assert.deepEqual(await own.told(own.lead), []);
});

test("while Codex is not connected it is the coordinator's; what a quiet Session was last seen on before a restart says nothing", async t => {
  const f = await withoutRequirementsSession(t, {});
  await f.queue("2026-12-13T03:52:00Z"); await f.round("2026-12-13T04:02:01Z");
  for (const session of [f.source, f.lead]) await f.pool.query(`INSERT INTO session_native_observation(project_id,session_id,thread_id,connection_id,version,observed_at,last_event_at,freshness,stale_reason,projection)
    VALUES($1,$2,$3,$4,1,now(),now(),'stale','disconnected','{}')`, [f.projectId, session, "thread-" + session, randomUUID()]);
  await f.round("2026-12-13T04:03:01Z", 1); assert.deepEqual([(await f.told(f.lead)).length, await f.told(f.recipient)], [1, []]);
  f.engine.connected = false; await f.round("2026-12-13T04:03:06Z", 1);
  assert.match((await f.told(f.recipient))[0]!, /「开发组」的组长动不了。【会话卡住】/);
});

test("without notice packets a leader gets nothing, this neither", async t => {
  const f = await withoutRequirementsSession(t, { packets: false });
  await f.queue("2026-12-13T03:52:00Z"); await f.round("2026-12-13T04:02:01Z");
  assert.match((await f.told(f.recipient))[0]!, /^【会话卡住】/); assert.deepEqual(await f.told(f.lead), []);

  const off = await withoutRequirementsSession(t, { enabled: false });
  await off.queue("2026-12-13T03:52:00Z"); await off.round("2026-12-13T04:02:01Z");
  assert.deepEqual([await off.told(off.lead), await off.skipped()], [[], ["NO_REQUIREMENTS_SESSION"]]);
});

test("a message that is there is not one that did not get through, whatever its receipt says", async t => {
  const f = await withoutRequirementsSession(t, {});
  await f.queue("2026-12-13T03:52:00Z"); await f.round("2026-12-13T04:02:01Z");
  for (const state of ["pending", "blocked"]) {
    await f.pool.query("UPDATE session_attention_delivery SET state=$3 WHERE project_id=$1 AND recipient_session_id=$2", [f.projectId, f.lead, state]);
    await f.round("2026-12-13T04:02:06Z");
  }
  assert.equal((await f.told(f.lead)).length, 1); assert.deepEqual(await f.told(f.recipient), []);
});

test("a notice this service was stopped before sending is not one that did not get through: the leader gets it, the coordinator hears nothing", async t => {
  const f = await withoutRequirementsSession(t, {});
  await f.queue("2026-12-13T03:52:00Z"); f.refused.add(f.lead); await f.round("2026-12-13T04:02:01Z");
  await f.pool.query("UPDATE session_attention_delivery SET state='pending',reason=NULL WHERE project_id=$1 AND recipient_session_id=$2", [f.projectId, f.lead]);
  f.refused.clear(); await f.round("2026-12-13T04:02:06Z");
  assert.equal((await f.told(f.lead)).length, 1); assert.deepEqual(await f.told(f.recipient), []);
});

test("a stall told late is new to the leader all the same: the coordinator waits from when the leader got it", async t => {
  const f = await withoutRequirementsSession(t, {});
  await f.work(f.source); await f.queue("2026-12-13T03:52:00Z");
  await f.round("2026-12-13T04:02:01Z"); assert.deepEqual(await f.skipped(), ["SESSION_WORKING"]);
  await f.round("2026-12-13T05:52:01Z"); await f.round("2026-12-13T06:52:01Z", 59);
  assert.equal((await f.told(f.lead)).length, 1); assert.deepEqual(await f.told(f.recipient), []);
});

test("what does not get through to the leader is told to the coordinator in the next round, and the leader gets it later", async t => {
  const f = await withoutRequirementsSession(t, {});
  await f.queue("2026-12-13T03:52:00Z"); f.refused.add(f.lead);
  await f.round("2026-12-13T04:02:01Z"); await f.round("2026-12-13T04:02:06Z");
  assert.deepEqual(await f.told(f.lead), []);
  assert.match((await f.told(f.recipient))[0]!, /^这一条没能送到「开发组」的组长。【会话卡住】/);
  f.refused.clear(); await f.round("2026-12-13T04:02:11Z"); await f.round("2026-12-13T05:42:11Z", 90);
  assert.equal((await f.told(f.lead)).length, 1); assert.equal((await f.told(f.recipient)).length, 1);
});

test("the coordinator alone hears of the leader's own stall, of a leader out of reach, and of what no leader can clear", async t => {
  const own = await withoutRequirementsSession(t, { lead: "source" });
  await own.queue("2026-12-13T03:52:00Z"); await own.round("2026-12-13T04:02:01Z");
  assert.equal((await own.told(own.recipient)).length, 1); assert.deepEqual(await own.told(own.source), []);

  const gone = await withoutRequirementsSession(t, {});
  gone.identities.splice(gone.identities.findIndex(i => i.actorId === "lead"), 1);
  await gone.queue("2026-12-13T03:52:00Z"); await gone.round("2026-12-13T04:02:01Z");
  assert.match((await gone.told(gone.recipient))[0]!, /^「开发组」的组长现在收不到。/); assert.deepEqual(await gone.told(gone.lead), []);

  const gate = await withoutRequirementsSession(t, {});
  await quotaFailure(gate); await gate.round(minutesOn(11));
  const [notice] = await gate.told(gate.recipient);
  assert.match(notice!, /^【会话卡住】.*恢复闸门被挡住/); assert.deepEqual(await gate.told(gate.lead), []);
});

test("the Leader is not told of a stall that the provider's pause explains, and is told when it outlasts the pause", async t => {
  const f = await withoutRequirementsSession(t);
  await f.queue("2026-12-13T03:52:00Z");
  await f.pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted','spent',1,'2026-12-13T03:50:00Z')`, [f.projectId, randomUUID()]);
  await f.round("2026-12-13T04:02:01Z");
  assert.equal((await f.received()).length, 0); assert.deepEqual(await f.skipped(), ["PROVIDER_HELD"]);
  await f.release("2026-12-13T04:03:00Z");
  for (const time of ["2026-12-13T04:03:01Z", "2026-12-13T04:12:59Z"]) {
    await f.round(time);
    assert.equal((await f.received()).length, 0, "the Session gets the stall time again to take up its queue"); assert.deepEqual(await f.skipped(), ["PROVIDER_JUST_RELEASED"]);
  }
  await f.round("2026-12-13T04:13:01Z");
  assert.equal((await f.received()).length, 1); assert.deepEqual(await f.skipped(), []);
});

test("after a pause of many hours a Session that is working again is no alarm; the two hours count from the release", async t => {
  const f = await withoutRequirementsSession(t);
  await f.queue("2026-12-13T03:52:00Z");
  await f.pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted','spent',1,'2026-12-13T03:50:00Z')`, [f.projectId, randomUUID()]);
  await f.round("2026-12-13T23:00:00Z");
  await f.release("2026-12-13T23:00:30Z");
  await f.work(f.source);
  await f.round("2026-12-13T23:30:00Z");
  assert.equal((await f.received()).length, 0); assert.deepEqual(await f.skipped(), ["SESSION_WORKING"]);
  await f.round("2026-12-14T01:01:00Z");
  assert.equal((await f.received()).length, 1);
});

test("a message the provider had no room for is no alarm for the Leader while its tries go on; once they are over it is", async t => {
  const f = await withoutRequirementsSession(t);
  const limited = await f.work(f.source);
  // As after a refused try (migration 190): the same message, back in the queue, with the time of the next one.
  const requeue = async (retryAt: string) => {
    await f.pool.query("ALTER TABLE session_message DISABLE TRIGGER USER; ALTER TABLE session_message_processing DISABLE TRIGGER USER");
    await f.pool.query("DELETE FROM session_message_processing WHERE message_id=$1", [limited]);
    await f.pool.query("UPDATE session_message SET state='queued',created_at='2026-12-13T03:00:00Z',updated_at='2026-12-13T03:00:00Z',blocked_reason='RATE_LIMITED: later',retry_at=$2 WHERE message_id=$1", [limited, retryAt]);
    await f.pool.query("ALTER TABLE session_message ENABLE TRIGGER USER; ALTER TABLE session_message_processing ENABLE TRIGGER USER");
  };
  await requeue("2026-12-13T07:00:00Z");
  await f.queue("2026-12-13T03:10:00Z"); // waits behind it
  for (const time of ["2026-12-13T04:00:00Z", "2026-12-13T06:59:00Z", "2026-12-13T07:00:20Z"]) {
    await f.round(time);
    assert.equal((await f.received()).length, 0, time); assert.deepEqual([...new Set(await f.skipped())], ["RATE_LIMITED"]);
  }
  // Nothing sent it at its time: that is a stall.
  await f.round("2026-12-13T07:06:00Z");
  assert.equal((await f.received()).length, 1);
});

test("a message waiting behind work in progress is no alarm for the Leader until it has waited two hours", async t => {
  const f = await withoutRequirementsSession(t);
  await f.work(f.source);
  await f.queue("2026-12-13T03:52:00Z");
  await f.round("2026-12-13T04:02:01Z");
  assert.equal((await f.received()).length, 0); assert.deepEqual(await f.skipped(), ["SESSION_WORKING"]);
  await f.round("2026-12-13T05:52:01Z");
  assert.equal((await f.received()).length, 1);
});

test("a Session waiting on its question to the owner is no alarm for the Leader, however long the owner takes", async t => {
  const f = await withoutRequirementsSession(t);
  await f.work(f.source);
  await f.pool.query(`INSERT INTO session_native_input_request(project_id,input_request_id,session_id,connection_id,native_request_id,thread_id,turn_id,item_id,
      method,questions,is_blocking,supported,observed_at,state,version,created_at,updated_at)
    VALUES($1,$2,$3,$4,'"q1"','thread','turn','item','item/tool/requestUserInput',$5,false,true,$6,'pending',1,$6,$6)`,
    [f.projectId, randomUUID(), f.source, randomUUID(), JSON.stringify([{ id: "q", header: "选择", question: "用哪个？", options: null, isOther: false }]), "2026-12-13T03:50:00Z"]);
  await f.queue("2026-12-13T03:52:00Z");
  for (const time of ["2026-12-13T04:02:01Z", "2026-12-13T05:52:01Z", "2026-12-14T03:00:00Z"]) {
    await f.round(time);
    assert.equal((await f.received()).length, 0, time); assert.deepEqual([...new Set(await f.skipped())], ["SESSION_ASKING"]);
  }
});

test("a stuck Leader is not written to; its stall stays on the owner's page with the reason on record", async t => {
  const f = await withoutRequirementsSession(t);
  await f.pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'fixture','for the Leader','queued',1,$5,$5)`, [f.projectId, randomUUID(), randomUUID(), f.recipient, "2026-12-13T03:52:00Z"]);
  await f.round("2026-12-13T04:02:01Z");
  assert.equal((await f.received()).length, 1, "only the message that was already waiting");
  assert.deepEqual(await f.skipped(), ["LEADER_ITSELF_STUCK"]);
  assert.deepEqual((await openOwnerSessionAttention(f.pool, f.projectId)).map(row => row.sessionId), [f.recipient]);
});

/** The source Session's gate closed by an ordinary message whose Turn failed on a spent quota (the database trigger closes it, as in service). */
async function quotaFailure(f: Awaited<ReturnType<typeof withoutRequirementsSession>>, session = f.source) {
  const message = randomUUID(), processing = randomUUID();
  await f.pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'fixture','evening summary','processing',1,now(),now())`, [f.projectId, message, randomUUID(), session]);
  await f.pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,receiver_actor_id,operation_id,read_only_policy_fingerprint,state,native_turn_id,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,'fixture',$5,repeat('a',64),'running',$6,1,now(),now())`, [f.projectId, processing, message, session, randomUUID(), `turn-${message}`]);
  await f.pool.query(`UPDATE session_message_processing SET state='failed',failure='Model provider quota or balance exhausted',failure_category='quota_exhausted',version=version+1,updated_at=now()
    WHERE project_id=$1 AND processing_id=$2`, [f.projectId, processing]);
  await f.pool.query("UPDATE session_message SET state='failed',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2", [f.projectId, message]);
  assert.equal((await f.pool.query("SELECT phase FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2", [f.projectId, session])).rows[0].phase, "blocked");
  return message;
}
const minutesOn = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

/** The real alert pump on the fixture's database with a local command as its outlet: `/usr/bin/true` gets every message through, `/usr/bin/false` none. */
const alertPump = (f: Awaited<ReturnType<typeof withoutRequirementsSession>>, command: string) => new OpsAlertPump({ pool: f.pool, projects: async () => [f.projectId], canWrite: () => true,
  settings: async () => ({ enabled: true, pollIntervalMs: 15000, stallMinutes: 30, outlet: { kind: "command", argv: [command], timeoutMs: 5000 } }), onError: error => { throw error; } });
const quotaAlertRows = async (f: Awaited<ReturnType<typeof withoutRequirementsSession>>) => (await f.pool.query(
  "SELECT state,open_attempts,open_delivered_at FROM ops_alert WHERE project_id=$1 AND kind='session_quota_block'", [f.projectId])).rows;

test("a Session that a spent quota blocked is the on-call's for half an hour once its alert got through: the Leader is not told meanwhile", async t => {
  const f = await withoutRequirementsSession(t);
  await quotaFailure(f);
  await alertPump(f, "/usr/bin/true").tick();
  const [alert] = await quotaAlertRows(f);
  assert.ok(alert?.open_delivered_at, "the on-call has the alert");
  await f.round(minutesOn(11)); await f.round(minutesOn(29));
  assert.equal((await f.received()).length, 0); assert.deepEqual(await f.skipped(), ["QUOTA_ON_CALL"]);
});

test("a quota block the on-call has had for half an hour is told to the Leader too, once; one that ended before that is not", async t => {
  const f = await withoutRequirementsSession(t);
  await quotaFailure(f);
  await alertPump(f, "/usr/bin/true").tick();
  await f.round(minutesOn(29));
  assert.equal((await f.received()).length, 0);
  await f.round(minutesOn(31));
  const [notice] = await f.received();
  assert.match(notice?.content ?? "", /恢复闸门被挡住/); assert.deepEqual(await f.skipped(), []);
  await f.round(minutesOn(32)); await f.round(minutesOn(300));
  assert.equal((await f.received()).length, 1);

  const ended = await withoutRequirementsSession(t);
  await quotaFailure(ended);
  await alertPump(ended, "/usr/bin/true").tick();
  await ended.round(minutesOn(20));
  const gate = (await ended.pool.query("SELECT version,cause_id,resume_message_id FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2", [ended.projectId, ended.source])).rows[0];
  const resumed = await ended.workflow.execute(ended.sender, { type: "runtime.session.recovery.resume", projectId: ended.projectId, operationId: randomUUID(), sessionId: ended.source,
    expectedVersion: gate.version, expectedCauseId: gate.cause_id, resumeMessageId: gate.resume_message_id, evidenceRef: "ops://switched", reason: "Model switched" } as never);
  assert.equal(resumed.status, "applied", JSON.stringify(resumed));
  await ended.round(minutesOn(31)); await ended.round(minutesOn(90));
  assert.equal((await ended.received()).length, 0);
});

test("when the alert outlet fails, the Leader is still told of a quota-blocked Session, once", async t => {
  const f = await withoutRequirementsSession(t);
  await quotaFailure(f);
  await alertPump(f, "/usr/bin/false").tick();
  const [alert] = await quotaAlertRows(f);
  assert.deepEqual([alert?.state, alert?.open_attempts, alert?.open_delivered_at], ["open", 1, null], "the alert is open but did not get through");
  await f.round(minutesOn(11));
  assert.deepEqual(await f.skipped(), []);
  await f.round(minutesOn(90));
  const notices = await f.received();
  assert.equal(notices.length, 1); assert.match(notices[0].content, /恢复闸门被挡住/);
});

test("without an alert outlet a quota-blocked Session is still told to the Leader, once", async t => {
  const f = await withoutRequirementsSession(t);
  await quotaFailure(f);
  await f.round(minutesOn(11));
  assert.deepEqual(await f.skipped(), []);
  await f.round(minutesOn(90));
  const notices = await f.received();
  assert.equal(notices.length, 1); assert.match(notices[0].content, /恢复闸门被挡住/);
});

test("an alert left open from an earlier span does not silence the Leader for a later one: the pump stopped, the gate was released and closed again", async t => {
  const f = await withoutRequirementsSession(t);
  await quotaFailure(f);
  await alertPump(f, "/usr/bin/true").tick();
  assert.ok((await quotaAlertRows(f))[0]?.open_delivered_at, "span 1 reached the on-call");
  // The alert pump stops looking at the project (alerts turned off, or the project left its list): span 1's alert stays open.
  const gate = (await f.pool.query("SELECT version,cause_id,resume_message_id FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2", [f.projectId, f.source])).rows[0];
  const resumed = await f.workflow.execute(f.sender, { type: "runtime.session.recovery.resume", projectId: f.projectId, operationId: randomUUID(), sessionId: f.source,
    expectedVersion: gate.version, expectedCauseId: gate.cause_id, resumeMessageId: gate.resume_message_id, evidenceRef: "ops://switched", reason: "Model switched" } as never);
  assert.equal(resumed.status, "applied", JSON.stringify(resumed));
  await quotaFailure(f); // span 2, with no pump to tell the on-call
  assert.deepEqual((await quotaAlertRows(f)).map(row => row.state), ["open"], "only span 1's stale alert exists");
  await f.round(minutesOn(11));
  assert.deepEqual(await f.skipped(), []);
  const notices = await f.received();
  assert.equal(notices.length, 1, "the Leader is told of span 2"); assert.match(notices[0].content, /恢复闸门被挡住/);
});
