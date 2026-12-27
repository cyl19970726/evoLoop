// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { readWorkingSessions } from "@evoloop/adapter-postgres/work-health";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { OpsAlertPump } from "../../apps/coordinator/src/ops-alerts/pump.js";
import { SessionMessagePump } from "../../apps/coordinator/src/session-messages/pump.js";
import { judgeWork, WorkWatch } from "../../apps/coordinator/src/work-health.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const database = process.env.TEST_DATABASE_URL;
if (!database || !/^\/evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(database).pathname)) throw new Error("A dedicated evoloop_*_test database is required");

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
/** What /health would say of the real tables. The rows are made now; only the clock it is asked by is moved on. */
async function harness(t: { after: (fn: () => Promise<void>) => void }) {
  const schema = `work_health_${randomUUID().replaceAll("-", "")}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); const admin = new pg.Client({ connectionString: database }); await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } });
  const projectId = randomUUID(), role = fixtureRoleId("work-health"), own = fixtureRoleId("work-health-own");
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Work health',now())", [projectId]);
  await seedFixtureRole(pool, projectId, role); await seedFixtureRole(pool, projectId, own);
  await pool.query("INSERT INTO own_session_role(project_id,runtime_provider,role_id,created_at) VALUES($1,'codex',$2,now())", [projectId, own]);
  const says = async (minutes = 0, startedAt = new Date(0), engineGoneSince: Date | null = null, runsNotStarted: string[] = []) => { const now = new Date(Date.now() + minutes * MINUTE);
    const { state, why, since, lastFinishedAt } = judgeWork(await readWorkingSessions(pool, { now, startedAt, engineGoneSince, runsNotStarted }), now); return { state, why: why.join(), since, lastFinishedAt }; };
  const brief = async (minutes = 0, startedAt?: Date, engineGoneSince?: Date | null, runsNotStarted?: string[]) => { const { state, why } = await says(minutes, startedAt, engineGoneSince, runsNotStarted); return why ? `${state} ${why}` : state; };
  /** Rows of a kind whose own fixtures are long: only the row that is read, without what it refers to. */
  const alone = async (sql: string, values: unknown[]) => { const c = await pool.connect();
    try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role=replica"); await c.query(sql, values); await c.query("COMMIT"); }
    catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); } };
  const session = async (provider = "codex", state = "ready", roleId = role) => { const id = randomUUID(), native = state === "ready" ? randomUUID() : null;
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
      VALUES($1,$2,$3,'/tmp/work-health','project','danger-full-access','never',$6,1,$4,$4,$5,'worker',now(),now(),$7)`, [projectId, id, roleId, native, randomUUID(), state, provider]); return id; };
  const message = async (sessionId: string, reason: string | null = null, more: { state?: string; retryAt?: Date } = {}) => { const id = randomUUID();
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at,blocked_reason,retry_at)
      VALUES($1,$2,$3,'owned',$4,'lead','work',$5,1,now(),now(),$6,$7)`, [projectId, id, randomUUID(), sessionId, more.state ?? "queued", reason, more.retryAt ?? null]); return id; };
  /** A Turn that is under way; `end` ends it as the service does, and a failure closes the gate. */
  const turn = async (sessionId: string, startedAt = new Date()) => { const id = await message(sessionId, null, { state: "processing" });
    await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,$8,$8)`, [projectId, randomUUID(), id, sessionId, randomUUID(), `turn-${id}`, "a".repeat(64), startedAt]);
    return { id, end: async (state: "completed" | "failed", at = new Date()) => {
      await pool.query("UPDATE session_message_processing SET state=$2,failure=$3,version=version+1,updated_at=$4 WHERE message_id=$1", [id, state, state === "failed" ? "boom" : null, at]);
      await pool.query("UPDATE session_message SET state=$2,version=version+1 WHERE message_id=$1", [id, state === "failed" ? "failed" : "replied"]); } }; };
  const worked = async (sessionId: string, at = new Date()) => { const one = await turn(sessionId, at); await one.end("completed", at); };
  const hold = async (provider: string) => { const id = randomUUID();
    await pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,version,opened_at) VALUES($1,$2,$3,'held','authentication_failed','x',1,now())`, [projectId, id, provider]);
    return () => pool.query("UPDATE runtime_provider_hold SET state='released',version=2,released_at=now(),released_by='lead' WHERE hold_id=$1", [id]); };
  const suspended = async (sessionId: string) => { const id = randomUUID();
    await alone(`INSERT INTO session_line_entry(project_id,entry_id,session_id,task_id,position,state,suspend_reason,source,source_actor_id,version,appended_at,updated_at)
      VALUES($1,$2,$3,$4,1,'suspended','a person decides','leader','lead',1,now()-interval '1 hour',now()-interval '1 hour')`, [projectId, id, sessionId, randomUUID()]); return id; };
  /** Tries the model service had no room for: when each was begun and turned away, in minutes from now. */
  const turnedAway = async (sessionId: string, messageId: string, tries: [number, number][]) => { for (const [attempt, [begun, failed]] of tries.entries())
    await pool.query(`INSERT INTO session_message_rate_limited_attempt(project_id,message_id,attempt,message_version,processing_id,operation_id,session_id,native_turn_id,failure_category,failure,started_at,failed_at,retry_at,processing)
      VALUES($1,$2,$3,1,$4,$5,$6,$7,'provider_unavailable','x',$8,$9,$9::timestamptz+interval '1 hour','{}')`, [projectId, messageId, attempt + 1, randomUUID(), randomUUID(), sessionId, `turn-${messageId}-${attempt}`,
      new Date(Date.now() + begun * MINUTE), new Date(Date.now() + failed * MINUTE)]); };
  /** A Session that is there for two hours. */
  const old = async (sessionId: string) => { await alone("UPDATE runtime_session SET created_at=now()-interval '2 hours' WHERE session_id=$1", [sessionId]);
    await alone("UPDATE session_recovery_gate SET updated_at=now()-interval '2 hours' WHERE session_id=$1", [sessionId]); };
  /** Its gate was opened for one message, which goes first. */
  const letGoOn = (sessionId: string, messageId: string, minutesAgo = 0) =>
    alone("UPDATE session_recovery_gate SET phase='message_pending',resume_message_id=$2,updated_at=now()-make_interval(mins=>$3) WHERE session_id=$1", [sessionId, messageId, minutesAgo]);
  const cancelAll = () => alone("UPDATE session_message SET state='cancelled' WHERE state='queued'", []);
  return { pool, projectId, role, own, says, brief, alone, session, message, turn, worked, hold, suspended, turnedAway, old, letGoOn, cancelAll };
}

test("a paused model service: a part while the others can work, everything when all are paused, and nothing when nobody uses it", async t => {
  const h = await harness(t);
  assert.deepEqual(await h.says(), { state: "yes", why: "", since: null, lastFinishedAt: null }, "nobody has anything to do");
  const a = await h.session("codex"), b = await h.session("claude"), at = new Date(Date.now() - MINUTE);
  await h.worked(a, at); await h.worked(b, new Date(at.getTime() - MINUTE));
  assert.deepEqual(await h.says(), { state: "yes", why: "", since: null, lastFinishedAt: at.toISOString() });
  const release = await h.hold("codex"); assert.equal(await h.brief(), "partly provider_held");
  const releaseOther = await h.hold("claude"); const all = await h.says(); assert.deepEqual([all.state, all.why], ["no", "provider_held"]);
  assert.equal(all.since, (await h.pool.query("SELECT min(opened_at) AS at FROM runtime_provider_hold")).rows[0].at.toISOString());
  await release(); assert.equal(await h.brief(), "partly provider_held"); await releaseOther(); assert.equal(await h.brief(), "yes");
});

test("a Session nobody uses any more, a closed one and the owner's own keep nothing from being said", async t => {
  const h = await harness(t);
  await h.worked(await h.session("codex"));
  // On the other model service: never used, unused for over a week, closed, and the owner's own.
  await h.session("claude"); await h.worked(await h.session("claude"), new Date(Date.now() - 8 * DAY));
  const closed = await h.session("claude"); await h.worked(closed); await h.alone("UPDATE runtime_session SET state='closed' WHERE session_id=$1", [closed]);
  await h.worked(await h.session("claude", "ready", h.own));
  const release = await h.hold("claude"); assert.equal(await h.brief(), "yes", "the one that is paused has nobody"); await release();
  await h.hold("codex"); assert.equal(await h.brief(), "no provider_held", "the only one in use is paused: they do not make it a part");
});

test("a closed gate: only with something behind it, from five minutes, also where the moment it closed was never written, and not when a person stopped it", async t => {
  const h = await harness(t);
  await h.worked(await h.session());
  const s = await h.session(); await (await h.turn(s)).end("failed");
  assert.equal((await h.pool.query("SELECT phase FROM session_recovery_gate WHERE session_id=$1", [s])).rows[0].phase, "blocked");
  assert.equal(await h.brief(60), "yes", "nothing waits behind it");
  // What waits on purpose is nothing that waits behind it: an entry that is suspended, a message its sender has not confirmed.
  const entry = await h.suspended(s), sent = await h.message(s); await h.alone("UPDATE session_message SET superseded_at=now(),superseded_by_run=$2 WHERE message_id=$1", [sent, randomUUID()]);
  assert.equal(await h.brief(60), "yes"); await h.alone("DELETE FROM session_line_entry WHERE entry_id=$1", [entry]);
  await h.message(s, "RECOVERY_BLOCKED: x"); assert.deepEqual([await h.brief(4), await h.brief(6)], ["yes", "partly gate_closed"]);
  const closed = async (column: string) => (await h.pool.query(`SELECT ${column} AS at FROM session_recovery_gate WHERE session_id=$1`, [s])).rows[0].at?.toISOString() ?? null;
  assert.equal((await h.says(6)).since, await closed("blocked_since"));
  // As one closed before migration 154 and not touched since.
  await h.alone("UPDATE session_recovery_gate SET blocked_since=NULL,updated_at=now()-interval '3 days' WHERE session_id=$1", [s]);
  assert.equal(await closed("blocked_since"), null); const old = await h.says(); assert.deepEqual([old.state, old.why, old.since], ["partly", "gate_closed", await closed("updated_at")]);
  await h.alone("UPDATE session_message SET state='cancelled' WHERE session_id=$1 AND state='queued'", [s]); assert.equal(await h.brief(), "yes", "an old one with nothing behind it");

  const stopped = await h.session(), byPerson = await h.turn(stopped);
  await h.pool.query("UPDATE session_message_processing SET interrupt_operation_id=$2,interrupt_actor_id='lead',interrupt_reason='enough',interrupt_requested_at=now(),version=version+1 WHERE message_id=$1", [byPerson.id, randomUUID()]);
  await byPerson.end("failed"); await h.message(stopped, "RECOVERY_BLOCKED: x");
  assert.equal(await h.brief(60), "yes");
});

test("a queue nobody takes: nineteen minutes are fine, twenty-one are not; what waits on purpose does not count", async t => {
  const h = await harness(t);
  const s = await h.session(); await h.message(s); assert.deepEqual([await h.brief(19), await h.brief(21)], ["yes", "no queue_stuck"]);
  // Counted from when the service started: the time it was away is nobody's.
  assert.deepEqual([await h.brief(60, new Date(Date.now() + 41 * MINUTE)), await h.brief(60, new Date(Date.now() + 39 * MINUTE))], ["yes", "no queue_stuck"]);
  const working = await h.turn(s); assert.equal(await h.brief(60), "yes", "it waits behind the Turn that runs"); await working.end("completed", new Date(Date.now() + 50 * MINUTE));
  assert.deepEqual([await h.brief(60), await h.brief(71)], ["yes", "no queue_stuck"], "and has its time from when that ended");
  await h.alone("UPDATE session_message SET state='cancelled' WHERE session_id=$1 AND state='queued'", [s]); assert.equal(await h.brief(120), "yes");

  await h.message(s, "DRAINING: x"); await h.message(s, "MEDIA_NOT_STORED: x"); await h.message(s, "MESSAGE_GRANT_MISSING: x"); assert.equal(await h.brief(120), "yes");
  const sent = await h.message(s); await h.alone("UPDATE session_message SET superseded_at=now(),superseded_by_run=$2 WHERE message_id=$1", [sent, randomUUID()]);
  assert.equal(await h.brief(120), "yes", "its sender has not confirmed it");
  const entry = await h.suspended(s);
  assert.equal(await h.brief(120), "yes", "it is suspended");
  await h.alone("UPDATE session_line_entry SET state='queued',suspend_reason=NULL WHERE entry_id=$1", [entry]); assert.equal(await h.brief(120), "no queue_stuck");
});

test("no engine: the twenty-first minute says it, also of a Session that is not ready, and of a Turn and a Run that the tables still call running or asked for", async t => {
  const h = await harness(t);
  const s = await h.session(), id = await h.message(s);
  const service = new SessionMessageService({ uow: new PostgresUnitOfWork(h.pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, grantFor: async () => null });
  // What the pump does while its engine never comes: it writes why on the message, and the reason is no longer empty.
  await new SessionMessagePump({ service, runtime: () => ({ isReady: () => false }) as never, projects: async () => [h.projectId], canWrite: () => true, canStart: async () => true, pollIntervalMs: 1000, onError: error => { throw error; } }).tick();
  assert.match((await service.get(h.projectId, id)).blockedReason!, /^RUNTIME_NOT_READY: /);
  assert.deepEqual([await h.brief(19), await h.brief(21)], ["yes", "no queue_stuck"]);
  await h.cancelAll(); await h.worked(s); assert.equal(await h.brief(21), "yes");
  await h.message(await h.session("codex", "reserved"), "SESSION_NOT_READY: x"); assert.deepEqual([await h.brief(19), await h.brief(21)], ["yes", "partly queue_stuck"]);
  await h.cancelAll(); assert.equal(await h.brief(21), "yes");

  // It went away in the middle of a Turn: nobody sees that Turn to its end. With an engine a Turn may take as long as it does.
  const gone = new Date(Date.now() + 30 * MINUTE), working = await h.turn(s);
  assert.equal(await h.brief(600), "yes"); assert.deepEqual([await h.brief(49, undefined, gone), await h.brief(51, undefined, gone)], ["yes", "no queue_stuck"]);
  assert.equal((await h.says(60, undefined, gone)).since, gone.toISOString());
  assert.equal(await h.brief(60, new Date(Date.now() + 45 * MINUTE), gone), "yes", "the service was started again meanwhile"); await working.end("completed");
  assert.equal(await h.brief(60, undefined, gone), "yes", "nobody has anything to do");
  // A Run that is asked for: with an engine it may wait for its place, or for a person to look at what it is based on.
  const run = randomUUID();
  await h.alone(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,execution_profile_snapshot,state,version,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'x',$8,'{}'::jsonb,'requested',1,'worker',now(),now())`, [h.projectId, run, randomUUID(), randomUUID(), randomUUID(), s, randomUUID(), "b".repeat(64)]);
  assert.equal(await h.brief(600), "yes"); assert.deepEqual([await h.brief(49, undefined, gone), await h.brief(51, undefined, gone)], ["yes", "no queue_stuck"]);
  assert.deepEqual([await h.brief(19, undefined, new Date(0)), await h.brief(21, undefined, new Date(0))], ["yes", "no queue_stuck"], "it was gone before the Run was asked for");
  // The engine is there, and too old to start anything on.
  assert.deepEqual([await h.brief(19, undefined, null, [run]), await h.brief(21, undefined, null, [run]), await h.brief(600, undefined, null, [randomUUID()])], ["yes", "no queue_stuck", "yes"]);
});

test("the engine is there and does not take the words: a queue nobody takes; what waits in good order, or for a person, is none", async t => {
  const h = await harness(t); const s = await h.session();
  for (const reason of ["PROVIDER_HELD: x", "EXECUTION_PROFILE_UNVERIFIED: x", "Claude Code 1.0.0 is too old; evoLoop needs 2.0.0 or later", "Owned native Thread could not be read",
    "Native Thread identity does not match the owned Session", "Full conversation readback requires a pinned modern protocol", "Connector receiver identity or restricted profile is not exact"]) {
    await h.message(s, reason); assert.deepEqual([await h.brief(19), await h.brief(21)], ["yes", "no queue_stuck"], reason); await h.cancelAll(); }
  for (const reason of ["Original Task turn is active or unresolved", "Original Task answer continues first", "Waiting for one ready Task turn after the previous ordinary message"]) await h.message(s, reason);
  assert.equal(await h.brief(120), "yes");
});

test("a Session that was let go on: not a closed gate any more, and a queue nobody takes when it does not go on", async t => {
  const h = await harness(t); const s = await h.session(); await (await h.turn(s)).end("failed");
  const first = await h.message(s); await h.old(s); await h.letGoOn(s, first);
  assert.deepEqual([await h.brief(19), await h.brief(21)], ["yes", "no queue_stuck"]);
  await h.alone("UPDATE session_message SET blocked_reason='MEDIA_NOT_STORED: x' WHERE message_id=$1", [first]); assert.equal(await h.brief(60), "yes", "a person has to see to it, and nothing is behind it");
  await h.message(s); assert.equal(await h.brief(60), "no queue_stuck");
});

test("no room at the model service: counted from the first try, however often it is sent again, and not from before a pause ended", async t => {
  const h = await harness(t);
  const s = await h.session(), id = await h.message(s, "RATE_LIMITED: x", { retryAt: new Date(Date.now() + 60 * MINUTE) });
  await h.turnedAway(s, id, [[-15, -15], [0, 0]]);
  assert.equal(await h.brief(4), "yes"); const stuck = await h.says(6); assert.deepEqual([stuck.state, stuck.why], ["no", "queue_stuck"]);
  assert.equal(stuck.since, (await h.pool.query("SELECT min(failed_at) AS at FROM session_message_rate_limited_attempt")).rows[0].at.toISOString());
  await (await h.hold("codex"))(); assert.deepEqual([await h.brief(6), await h.brief(21)], ["yes", "no queue_stuck"]);
});

test("no room, with more behind it, or in a Session that was just let go on: the time is that of the try, not of what waits", async t => {
  const h = await harness(t);
  // Taking the try back took its Turn out of the tables: without it, the one behind would have waited since it was sent.
  const s = await h.session(); await h.old(s); const later = { retryAt: new Date(Date.now() + 60 * MINUTE) }, id = await h.message(s, "RATE_LIMITED: x", later), behind = await h.message(s);
  await h.alone("UPDATE session_message SET created_at=now()-interval '1 hour' WHERE message_id=$1", [behind]);
  await h.turnedAway(s, id, [[-15, -15]]); assert.deepEqual([await h.brief(4), await h.brief(6)], ["yes", "no queue_stuck"]);
  await h.letGoOn(s, id, 60); assert.deepEqual([await h.brief(4), await h.brief(6)], ["yes", "no queue_stuck"]);
  // One that was at work for long in between had its place: it counts from when it lost it.
  await h.cancelAll(); const long = await h.message(s, "RATE_LIMITED: x", later); await h.letGoOn(s, long, 60);
  await h.turnedAway(s, long, [[-60, -60], [-55, -10], [-1, -1]]); assert.deepEqual([await h.brief(9), await h.brief(11)], ["yes", "no queue_stuck"]);
});

test("the instance winds down on purpose: nothing counts, until a while after it is let go on", async t => {
  const h = await harness(t);
  const s = await h.session(); await (await h.turn(s)).end("failed"); await h.message(s); await h.message(await h.session());
  assert.equal(await h.brief(60), "no gate_closed,queue_stuck");
  const drain = (state: string, version: number) => h.pool.query("UPDATE instance_drain SET state=$1,version=$2,changed_at=now()", [state, version]);
  await drain("draining", 2); assert.equal(await h.brief(60), "yes");
  await drain("active", 3); assert.deepEqual([await h.brief(4), await h.brief(6), await h.brief(21)], ["yes", "partly gate_closed", "no gate_closed,queue_stuck"]);
});

test("the loop of the alerts looks, also where no alert is configured or its settings cannot be read, and a database that is away is said as not known", async t => {
  const h = await harness(t); await h.worked(await h.session()); await h.hold("codex");
  let now = Date.now(), broken = false; const errors: unknown[] = [];
  const work = new WorkWatch({ unreadable: () => [], read: async at => { if (broken) throw new Error("no database"); return readWorkingSessions(h.pool, { now: at, startedAt: new Date(0), engineGoneSince: null, runsNotStarted: [] }); }, able: () => true, engine: () => true, now: () => new Date(now), onError: error => { errors.push(error); } });
  const loop = (settings: () => Promise<null>) => new OpsAlertPump({ pool: h.pool, work, projects: async () => [], canWrite: () => true, settings, onError: () => {} }).tick();
  await loop(async () => null); assert.deepEqual([work.health().state, work.health().why], ["no", ["provider_held"]]);
  now += MINUTE; await loop(async () => { throw new Error("the configuration is wrong"); }); assert.equal(work.health().checkedAt, new Date(now).toISOString());
  now += MINUTE; broken = true; await loop(async () => null); assert.deepEqual([work.health().state, errors.length], ["unknown", 1]);
  // Nothing in it says which Session, which model or which project.
  const said = JSON.stringify(work.health()); for (const name of ["codex", h.projectId, h.role]) assert.equal(said.includes(name), false);
});

test("settings that cannot be read count in the project of a Session that is in use, and in no other", async t => {
  const h = await harness(t), unread = new Map([[h.projectId, "2026-01-01T00:00:00.000Z"]]), other = new Map([[randomUUID(), "2026-01-01T00:00:00.000Z"]]);
  const brief = async (of: Map<string, string>) => { const now = new Date(), { state, why } = judgeWork(await readWorkingSessions(h.pool, { now, startedAt: new Date(0), engineGoneSince: null, runsNotStarted: [] }), now, of); return `${state} ${why}`; };
  const s = await h.session(); assert.equal(await brief(unread), "yes ", "nobody has worked in it yet");
  await h.worked(s); assert.deepEqual([await brief(unread), await brief(other)], ["partly settings_unreadable", "yes "]);
  await h.hold("codex"); assert.equal(await brief(unread), "no provider_held,settings_unreadable");
});
