// A release is taken back, and the database keeps what the newer one did to it: the older service only reads it, says so, and leaves the lock to
// whoever may write. A built service on a database of its own, with an own Session open and an engine it must not start.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { unknownMigrations } from "@evoloop/adapter-postgres";
import { ONLY_READS_SQL } from "@evoloop/adapter-postgres/leader-result-notices";
import { readOnlyUrl } from "../src/lease.ts";
import { at, connect, mine, ok, origin, projectId, restart, rows, service, serviceLog, tokens, until, wait } from "./own-session-harness.ts";

const later = "998_what_comes_later", harmless = "999_one_more_column_older_code_runs";
const applied = (name: string) => rows("INSERT INTO pgmigrations(name,run_on) VALUES($1,now())", [name]);
const taken = (name: string) => rows("DELETE FROM pgmigrations WHERE name=$1", [name]);
const health = async () => { const reply = await fetch(`${origin}/health`); return { status: reply.status, body: await reply.json() as Record<string, any> }; };
/** What every table holds, read one after another on one connection. */
const everything = async () => {
  const client = await connect(), held: Record<string, unknown> = {};
  try {
    const tables = (await client.query<{ name: string }>("SELECT format('%I.%I',schemaname,tablename) AS name FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1")).rows;
    assert.ok(tables.length > 50);
    for (const { name } of tables) held[name] = (await client.query(`SELECT md5(coalesce(string_agg(t::text,E'\\n' ORDER BY t::text),'')) AS sum FROM ${name} t`)).rows[0].sum;
  } finally { await client.end(); }
  return held;
};
const open = (text: string) => mine("/own-sessions", { operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
let cut = "";
/** A seat of the team whose Session stopped a moment ago because the model service had no room, and a message that waits in it. */
const seatWithoutRoom = async () => {
  const [role] = await rows<{ role_id: string }>("SELECT role_id FROM role_definition WHERE project_id=$1 LIMIT 1", [projectId]), sessionId = randomUUID(), messageId = randomUUID(), seatId = randomUUID();
  await rows(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/seat','project','danger-full-access','never','ready',1,'thread-seat','native-seat',$4,'agent',now(),now())`, [projectId, sessionId, role!.role_id, randomUUID()]);
  await rows(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'somebody','no room','processing',1,now(),now())`, [projectId, messageId, randomUUID(), sessionId]);
  await rows(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'agent','running','turn-seat',$6,1,now(),now())`, [projectId, randomUUID(), messageId, sessionId, randomUUID(), "a".repeat(64)]);
  await rows("UPDATE session_message_processing SET state='failed',failure='no room',failure_category='rate_limited',version=version+1,updated_at=now() WHERE message_id=$1", [messageId]);
  await rows("UPDATE session_message SET state='failed',version=version+1 WHERE message_id=$1", [messageId]);
  await rows("INSERT INTO agent_seat(project_id,seat_id,role_id,name,current_seq,current_session_id,operation_id,create_reason,created_by,created_at) VALUES($1,$2,$3,'席位',1,$4,$5,'t','t',now())", [projectId, seatId, role!.role_id, sessionId, randomUUID()]);
  await rows("INSERT INTO agent_seat_tenure(project_id,seat_id,seq,session_id,started_at,actor_id,reason,source,operation_id) VALUES($1,$2,1,$3,now(),'t','t','register',$4)", [projectId, seatId, sessionId, randomUUID()]);
  const behind = randomUUID(); await rows(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,blocked_reason,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'somebody','behind it','queued','RECOVERY_BLOCKED: 模型服务一时没有容量，会话暂停着，会自动恢复。恢复后，话会按先后顺序自动送过去。',1,now(),now())`, [projectId, behind, randomUUID(), sessionId]);
  return { sessionId, behind };
};
const engines = () => spawnSync("pgrep", ["-P", String(service().pid)], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);

test("a migration it does not know: everything can be read, nothing is written, no engine runs, and /health says which one", async () => {
  await until("an engine", async () => engines().length, count => count > 0);
  const opened = await open("慢慢说"); assert.equal(opened.status, 200, JSON.stringify(opened.body));
  await until("at work", () => ok(`/own-sessions/${opened.body.id}`), value => value.state === "open" && value.activity === "working");
  // At work from the moment the words are reserved: what is cut off here is a Turn the engine has begun.
  await until("the engine at it", () => rows<{ native_turn_id: string | null }>("SELECT p.native_turn_id FROM own_session o JOIN session_message_processing p USING(project_id,session_id) WHERE o.own_session_id=$1", [opened.body.id]), found => !!found[0]?.native_turn_id);
  let before: Record<string, unknown> = {}, stopped!: Awaited<ReturnType<typeof seatWithoutRoom>>; cut = opened.body.id;
  await restart(async () => { stopped = await seatWithoutRoom(); await applied(later); before = await everything(); }, reply => reply.status === 503);
  const said = await health();
  assert.deepEqual([said.status, said.body.status, said.body.readOnly], [503, "unavailable", { reason: "database_is_newer", migrations: [later] }]);
  assert.match(serviceLog(), new RegExp(`数据库比这个服务新.*${later}`));
  assert.equal((await mine("/goals?limit=1")).status, 200);
  assert.equal((await ok(`/own-sessions/${opened.body.id}`)).id, opened.body.id);
  // A seat whose Session the service would open again by itself: here it cannot, and it says what has to come first.
  const [seat] = await ok("/seats"); assert.match(seat.blocked.reason, /没有容量.*只能看，要等装上新版才会恢复/); assert.doesNotMatch(seat.blocked.reason, /自动恢复/);
  // So does what waits in that Session, although the words were saved while the service could write.
  const key = encodeURIComponent(`owned:${stopped.sessionId}`), waiting = [(await ok(`/session-work/${key}/messages`)).items.find((one: any) => one.id === stopped.behind), (await ok(`/session-messages/${stopped.behind}`)).message, (await ok(`/session-work/${key}/timeline`)).pending.find((one: any) => one.id === `message:${stopped.behind}`)];
  for (const one of waiting) assert.match(one.blockedReason, /^RECOVERY_BLOCKED: 模型服务一时没有容量，先停着。这个服务现在只能看，要等装上新版才会恢复。恢复后，话会按先后顺序自动送过去。$/);
  const refused = await open("再开一个");
  assert.deepEqual([refused.status, refused.body.code], [503, "UNAVAILABLE"]); assert.match(refused.body.message, /数据库比这个服务新.*装上新的那一版/);
  // Longer than any of its loops waits between two rounds that matter here.
  await wait(8000);
  assert.deepEqual(await everything(), before, "it wrote to a database that is newer than it is");
  assert.deepEqual(engines(), [], "an engine runs that nothing can be saved of");
  const client = await connect();
  try { assert.equal((await client.query("SELECT pg_try_advisory_lock(731209842) AS free")).rows[0].free, true, "it keeps out the service that may write"); } finally { await client.end(); }
  // The way on is a release: it does not wait for the Turn that was at work, which nothing brings to its end here, and says so.
  const release = spawnSync(process.execPath, [fileURLToPath(new URL("../../../scripts/release-drain.mjs", import.meta.url)), "start", "--reason", "the way on"],
    { encoding: "utf8", timeout: 30_000, env: { PATH: process.env.PATH, EVOLOOP_API_URL: origin, EVOLOOP_TOKEN: tokens.owner } });
  assert.deepEqual([release.status, release.stdout], [2, ""], release.stderr); assert.match(release.stderr, /older than its database \(998_what_comes_later\)[^]*Stopped:[^]*1 more that are not named here: in own Sessions/);
  assert.equal(service().exitCode, null);
});

test("a service that knows the database again: what was cut off comes to its end by what the engine wrote down, and nothing is said twice", async () => {
  const old = service();
  await restart(async () => { await taken(later); await applied(harmless); });
  assert.deepEqual([old.exitCode, old.signalCode], [0, null], "the one that could only be read did not stop by itself");
  const said = await health();
  assert.deepEqual([said.status, said.body.status, "readOnly" in said.body], [200, "ok", false], "one that says of itself that older code runs with it keeps nobody from writing");
  const turn = () => rows("SELECT m.state,p.state AS turn,p.failure FROM own_session o JOIN session_message m USING(project_id,session_id) JOIN session_message_processing p USING(project_id,message_id) WHERE o.own_session_id=$1", [cut]);
  assert.deepEqual(await until("the end of what was cut off", turn, found => found.every(one => ["completed", "failed"].includes(one.turn))), [{ state: "failed", turn: "failed", failure: "Native Turn interrupted" }]);
  const told = (await readFile(at("codex/threads.jsonl"), "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(line => line.row?.item.type === "userMessage" && JSON.stringify(line.row.item.content).includes("慢慢说"));
  assert.equal(new Set(told.map(line => line.row.turnId)).size, 1, "the engine was told again");
  assert.equal((await open("再开一个")).status, 200);
  await until("an engine", async () => engines().length, count => count > 0);
});

test("which migrations are not known: by name, in the order they were applied, and none on a database that was never migrated", async t => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-migrations-")), client = await connect(), schema = "never_migrated";
  t.after(async () => { await client.query(`DROP SCHEMA ${schema} CASCADE`); await client.end(); await rm(directory, { recursive: true, force: true }); });
  for (const name of ["001_one.mjs", "002_two.mjs"]) await writeFile(join(directory, name), "");
  await client.query(`CREATE SCHEMA ${schema}`);
  const { user, password, host, port, database } = client, url = new URL("postgres://x"); url.host = `${host.startsWith("/") ? "localhost" : host}:${port}`; url.pathname = database!; url.username = user!; url.password = password ?? "";
  if (host.startsWith("/")) url.searchParams.set("host", host);
  url.searchParams.set("options", `-c search_path=${schema}`);
  assert.deepEqual(await unknownMigrations(url.href, directory), []);
  await client.query(`CREATE TABLE ${schema}.pgmigrations(id serial, name text)`);
  const have = async (...names: string[]) => { await client.query(`TRUNCATE ${schema}.pgmigrations`); for (const name of names) await client.query(`INSERT INTO ${schema}.pgmigrations(name) VALUES($1)`, [name]); return await unknownMigrations(url.href, directory); };
  assert.deepEqual(await have("001_one", "002_two"), []);
  assert.deepEqual(await have("001_one"), [], "one that is still to come is not this service's to say");
  assert.deepEqual(await have("001_one", "004_four", "003_three", "005_five_older_code_runs", "006_older_code_runs_not"), ["004_four", "003_three", "006_older_code_runs_not"]);
  // An address that cannot be taken apart is not told: it has the password in it.
  assert.throws(() => readOnlyUrl("postgres://me:secret@/db?host=/tmp"), (error: Error) => /解析不了/.test(error.message) && !/secret/.test(String(error.stack)) && !("input" in error) && !error.cause);
  // A read-only connection keeps what the address asked for already.
  const reads = new pg.Client({ connectionString: readOnlyUrl(url.href) }); await reads.connect();
  try {
    assert.equal((await reads.query("SELECT count(*)::int AS n FROM pgmigrations")).rows[0].n, 5);
    await assert.rejects(reads.query("DELETE FROM pgmigrations"), /read-only transaction/);
    // And whoever reads through it can tell, which is how what was saved about a wait is not told as it stands (whileReadOnly).
    const onlyReads = async (from: pg.Client) => (await from.query(`SELECT ${ONLY_READS_SQL} AS only`)).rows[0].only;
    assert.deepEqual([await onlyReads(reads), await onlyReads(client)], [true, false]);
  } finally { await reads.end(); }
});
