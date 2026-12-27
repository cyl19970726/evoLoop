// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
// `release-drain.mjs start` against a service that can only be read, because its database is newer than it is: the drain is turned on in the database, and the
// release goes on only where it is on, nothing is in flight and nothing else may write (docs/architecture/deployment.md, 发布脚本的边界). The real routes, the real
// script and two databases: the one the service reads, and a copy of it as after a restore. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { WorkflowService } from "@evoloop/core";
import { migrate } from "@evoloop/adapter-postgres";
import { buildServer } from "../../apps/coordinator/src/server.ts";
import { DrainControl, isInstanceMaintainer } from "../../apps/coordinator/src/drain/service.ts";
// @ts-expect-error a script without types
import { turnDrainOnInDatabase } from "../../scripts/lib/release-drain.mjs";

const base = process.env.TEST_DATABASE_URL!;
const name = `evoloop_drain_${randomBytes(6).toString("hex")}`, at = (database: string) => { const url = new URL(base); url.pathname = `/${database}`; return url.href; };
const own = at(`${name}_test`), copy = at(`${name}_copy_test`), projectId = randomUUID(), roleId = randomUUID(), sessionId = randomUUID();
const query = async (url: string, sql: string, values: unknown[] = []) => { const client = new pg.Client({ connectionString: url }); await client.connect(); try { return (await client.query(sql, values)).rows; } finally { await client.end(); } };
const tokens = { maintainer: "m".repeat(40), business: "b".repeat(40) }, all = ["task", "document", "session", "management"] as Array<"task" | "document" | "session" | "management">;
let pool: pg.Pool, app: Awaited<ReturnType<typeof buildServer>>, origin = "";

before(async () => {
  await query(base, `CREATE DATABASE ${name}_test`); await migrate(own);
  await query(own, "INSERT INTO project(project_id,title,created_at) VALUES($1,'Drain',now())", [projectId]);
  const revision = randomUUID(), client = new pg.Client({ connectionString: own }); await client.connect();
  await client.query("BEGIN");
  await client.query("INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc) VALUES($1,$2,1,$3,'active','a','2026-11-10T00:00:00.000Z','2026-12-06T00:00:00.000Z')", [projectId, roleId, revision]);
  await client.query("INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc) VALUES($1,$2,$3,1,'active','{}'::jsonb,'a','t','2026-11-10T00:00:00.000Z','2026-12-06T00:00:00.000Z')", [projectId, roleId, revision]);
  await client.query("COMMIT"); await client.end();
  await query(own, `INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/drain','project','danger-full-access','never','ready',1,'thread','native',$4,'agent',now(),now())`, [projectId, sessionId, roleId, randomUUID()]);
  await query(base, `CREATE DATABASE ${name}_copy_test TEMPLATE ${name}_test`);
  pool = new pg.Pool({ connectionString: own, options: "-c default_transaction_read_only=on" });
  const service = new Proxy({} as Record<string, unknown>, { get: () => async () => undefined }) as unknown as WorkflowService;
  app = await buildServer({ service, canWrite: () => false, newerMigrations: ["998_what_comes_later"],
    credentials: [{ token: tokens.maintainer, actorId: "maintainer", projectIds: [projectId], permissions: all, decisions: true }, { token: tokens.business, actorId: "business", projectIds: [projectId], permissions: ["task", "document"] }],
    drain: { control: new DrainControl(pool), isMaintainer: principal => isInstanceMaintainer(pool, principal) } });
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
after(async () => {
  await app?.close(); await pool?.end();
  for (const database of [`${name}_test`, `${name}_copy_test`]) await query(base, `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
});

const start = (database: string | null = own, token = tokens.maintainer) => new Promise<{ code: number | null; out: any; said: string }>(done => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../../scripts/release-drain.mjs", import.meta.url)), "start", "--reason", "the way on"],
    { env: { PATH: process.env.PATH, HOME: process.env.HOME, EVOLOOP_API_URL: origin, EVOLOOP_TOKEN: token, ...(database ? { EVOLOOP_DATABASE_URL: database } : {}) } });
  let out = "", said = ""; child.stdout.on("data", chunk => { out += chunk; }); child.stderr.on("data", chunk => { said += chunk; });
  child.on("close", code => done({ code, out: out ? JSON.parse(out) : null, said }));
});
/** The drain and its history as they stand in a database: to the microsecond, and with everything that was recorded. */
const drain = async (url = own) => (await query(url, "SELECT (SELECT to_jsonb(d) FROM instance_drain d) AS now,(SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.version),'[]') FROM instance_drain_event e) AS events"))[0] as { now: Record<string, unknown>; events: Array<Record<string, unknown>> };
/** It stops, with a word that says why, and the drain is in both databases as it was. */
const stops = async (word: RegExp, database?: string | null, token?: string) => {
  const before = [await drain(), await drain(copy)], run = await start(database, token);
  assert.ok(run.code !== 0 && run.code !== null, run.said); assert.equal(run.out, null); assert.match(run.said, word); assert.doesNotMatch(run.said, /postgres(ql)?:\/\/|not-to-be-said/);
  assert.deepEqual([await drain(), await drain(copy)], before, "the drain was changed");
  return run;
};

test("the drain is off: it does not go on without the database, for somebody else, in another database, or beside a service that may write", async () => {
  assert.equal((await drain()).now.state, "active");
  await stops(/EVOLOOP_DATABASE_URL/, null);
  await stops(/Only an instance maintainer/, own, tokens.business);
  await stops(/ECONNREFUSED/, "postgresql://somebody:not-to-be-said@127.0.0.1:1/evoloop_test");
  // The version is another one; then the version is the same, and the moment another.
  await query(copy, "UPDATE instance_drain SET version=version+1"); await stops(/not the one the service reads/, copy);
  await query(copy, "UPDATE instance_drain SET version=version-1,changed_at=changed_at+interval '1 second'"); await stops(/not the one the service reads/, copy);
  await query(copy, "UPDATE instance_drain SET changed_at=changed_at-interval '1 second'");
  const writer = new pg.Client({ connectionString: own }); await writer.connect();
  try { await writer.query("SELECT pg_advisory_lock(731209842)"); await stops(/something else that may write is at work/); } finally { await writer.end(); }
});

test("the drain and its record are written together or not at all", async () => {
  const before = await drain(), client = new pg.Client({ connectionString: own }); await client.connect();
  try {
    await assert.rejects(turnDrainOnInDatabase({ client, said: await new DrainControl(pool).status(), actorId: "maintainer", reason: "the way on", status: async () => assert.fail("it went on"),
      record: async (db: pg.Client) => { await db.query("UPDATE instance_drain SET state='draining',version=version+1"); throw new Error("the record was not written"); } }), /the drain is not on: the record was not written/);
  } finally { await client.end(); }
  assert.deepEqual(await drain(), before);
});

test("a copy of the database has the same version and moment: turned on there, the service does not see it, and the release stops", async () => {
  const before = await drain(), run = await start(copy);
  assert.equal(run.code, 2, run.said); assert.equal(run.out, null); assert.match(run.said, /the service does not see it/);
  assert.deepEqual(await drain(), before); assert.equal((await drain(copy)).now.state, "draining");
});

test("what is in flight does not end without an engine: the drain is turned on first, then it stops at once and names it, and where the drain cannot be turned on it says that too", async () => {
  const messageId = randomUUID();
  await query(own, "INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at) VALUES($1,$2,$3,'owned',$4,'sender','hello','queued',1,now(),now())", [projectId, messageId, randomUUID(), sessionId]);
  await query(own, "INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,read_only_policy_fingerprint,state,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'receiver',$6,'unknown',1,now(),now())", [projectId, randomUUID(), messageId, sessionId, randomUUID(), "a".repeat(64)]);
  const kept = (await query(own, "SELECT * FROM instance_drain"))[0], named = new RegExp(`message ${messageId} \\(unknown\\).*Session ${sessionId}`);
  const began = Date.now(), without = await stops(named, null); assert.match(without.said, /The drain: The drain is not on.*EVOLOOP_DATABASE_URL/);
  // A name with two addresses, and nobody at either: that error has no words of its own.
  const nobody = await stops(named, "postgresql://somebody:not-to-be-said@localhost:1/evoloop_test"); assert.match(nobody.said, /The drain: The drain is not on.*could not be reached.*ECONNREFUSED/); assert.doesNotMatch(nobody.said, /stays on/);
  await query(copy, "UPDATE instance_drain SET version=version+1"); assert.match((await stops(named, copy)).said, /The drain: .*not the one the service reads.*Nothing was changed/); await query(copy, "UPDATE instance_drain SET version=version-1");
  const before = await drain(), first = await start(), now = await drain();
  assert.deepEqual([first.code, first.out], [2, null], first.said); assert.match(first.said, named); assert.match(first.said, /The drain is on, and stays on/);
  assert.deepEqual([now.now.state, now.now.version, now.now.actor_id, now.events.slice(before.events.length).map(event => event.action)], ["draining", Number(before.now.version) + 1, "maintainer", ["start"]]);
  // Again: it is on already, and the database is not asked for.
  assert.match((await stops(named, null)).said, /The drain is on, and stays on/);
  assert.ok(Date.now() - began < 30_000, "it waited");
  await query(own, "UPDATE instance_drain SET state=$1,actor_id=$2,reason=$3", [kept.state, kept.actor_id, kept.reason]); await query(own, "UPDATE session_message_processing SET state='failed',failure='test: the Turn ended',version=version+1,updated_at=now()");
});

test("the drain is off and nothing is in flight: it is turned on and recorded, the service sees it, and only then the release goes on; on, it is left alone", async () => {
  const before = await drain(), run = await start();
  assert.equal(run.code, 0, run.said);
  assert.deepEqual(run.out, { drained: true, safeToStop: true, queued: { runs: 0, messages: 1 }, turnedOn: true, readOnly: ["998_what_comes_later"] });
  const now = await drain(), version = Number(before.now.version) + 1;
  assert.deepEqual([now.now.state, now.now.version, now.now.actor_id, now.now.reason], ["draining", version, "maintainer", "the way on"]);
  assert.deepEqual(now.events.slice(before.events.length).map(event => [event.action, event.version, event.actor_id, event.reason]), [["start", version, "maintainer", "the way on"]]);
  const seen = await fetch(`${origin}/api/instance/drain`, { headers: { authorization: `Bearer ${tokens.maintainer}` } }).then(reply => reply.json());
  assert.deepEqual([seen.state, seen.holding, seen.version], ["drained", true, version]);
  assert.equal((await query(own, "SELECT pg_try_advisory_lock(731209842) AS free"))[0].free, true, "it keeps the new version from writing");
  // Again, as after a release that stopped later: nothing to change, and the database is not asked for.
  const again = await start(null);
  assert.deepEqual([again.code, again.out.drained, again.out.turnedOn], [0, true, false]); assert.deepEqual(await drain(), now);
});
