// The coordinator starts as it is installed: its own entry point (apps/coordinator/src/main.ts, as dist/main.js runs it) with a migrated
// database and an identity file, no integrations file, and answers /health. Every route main.ts registers is registered here, so two features
// that declare the same method and path (Fastify refuses that at ready) fail this test instead of an installation. A second start has private settings,
// for what runs only with them: an engine and the group harness.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import pg from "pg";
import { migrate } from "@evoloop/adapter-postgres";
import { seedFixtureRole } from "./role-fixture.test.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const freePort = () => new Promise<number>((done, fail) => {
  const server = createServer().once("error", fail).listen(0, "127.0.0.1", () => { const port = (server.address() as { port: number }).port; server.close(() => done(port)); });
});

type Loop = { on: boolean; lastRunAt: string | null };
type Health = { status: string; loops: Record<string, Loop>; disk: { freeBytes: number; minimumBytes: number }; backup: unknown; gateway: unknown; work: unknown };

/** The service on a database and in a home of its own. `prepare`: what is in the database before it starts, and its private settings; none: no integrations file. */
async function start(t: TestContext, prepare?: (projectId: string, directory: string, pool: pg.Pool) => Promise<Record<string, unknown>>) {
  const schema = `el_start_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const directory = await mkdtemp(join(tmpdir(), "evoloop-start-"));
  const admin = new pg.Client({ connectionString: url }); await admin.connect();
  let output = "";
  const child = { process: null as ReturnType<typeof spawn> | null };
  t.after(async () => {
    const running = child.process;
    if (running && running.exitCode === null && running.signalCode === null) {
      const closed = new Promise<void>(done => running.once("close", () => done()));
      running.kill("SIGTERM");
      const force = setTimeout(() => running.kill("SIGKILL"), 5000);
      try { await closed; } finally { clearTimeout(force); }
    }
    // IF EXISTS: when the migration failed the schema may not be there, and the cleanup must not hide that failure.
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).finally(() => admin.end());
    await rm(directory, { recursive: true, force: true });
  });
  await migrate(url!, schema);
  const projectId = randomUUID(), token = `${randomUUID()}${randomUUID()}`, port = await freePort();
  const authFile = join(directory, "auth.json");
  await writeFile(authFile, JSON.stringify([{ token, actorId: "local-agent", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true,
    identityKind: "agent" }, { token: `${randomUUID()}${randomUUID()}`, actorId: "local-person", projectIds: [projectId], permissions: ["task"], identityKind: "human" }]), { mode: 0o600 });
  const databaseUrl = `${url}${url!.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  // A home of its own: no Hub, machine directory or other private file of this machine is found; no integrations file: no runtime, no connector.
  const home = join(directory, "home"), integrations = join(directory, "integrations.json");
  if (prepare) {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    try { await writeFile(integrations, JSON.stringify(await prepare(projectId, directory, pool)), { mode: 0o600 }); } finally { await pool.end(); }
  }
  child.process = spawn(process.execPath, ["--import", "tsx", resolve("apps/coordinator/src/main.ts")], { cwd: resolve("."), stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: home, EVOLOOP_DATABASE_URL: databaseUrl, EVOLOOP_AUTH_FILE: authFile, EVOLOOP_PORT: String(port), EVOLOOP_BLOB_ROOT: join(directory, "blobs"),
      ...(prepare ? { EVOLOOP_INTEGRATIONS_FILE: integrations } : {}) } });
  child.process.stdout!.on("data", data => { output = (output + String(data)).slice(-4000); });
  child.process.stderr!.on("data", data => { output = (output + String(data)).slice(-4000); });
  const base = `http://127.0.0.1:${port}`, deadline = Date.now() + 60_000;
  let health: Response | null = null;
  while (Date.now() < deadline) {
    if (child.process.exitCode !== null || child.process.signalCode !== null)
      assert.fail(`the coordinator exited before /health answered:\n${output.replaceAll(token, "<token>")}`);
    try { health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) }); if (health.ok) break; } catch { /* not listening yet */ }
    await new Promise(done => setTimeout(done, 250));
  }
  assert.equal(health?.status, 200, `no /health within a minute:\n${output.replaceAll(token, "<token>")}`);
  return { base, projectId, token, databaseUrl, process: child.process, said: await health!.json() as Health, output: () => output.replaceAll(token, "<token>") };
}

test("the coordinator starts with every route main.ts registers and answers /health", { timeout: 120_000 }, async t => {
  const service = await start(t), { base, projectId, token, databaseUrl } = service;
  // What /health says beside its status, of a service with no engine, no connector and nothing told of a backup: every loop by name, those that do not
  // run as off, one that does has run within seconds, and no path or account of this machine.
  let { said } = service;
  assert.equal(said.status, "ok"); assert.ok(said.disk.freeBytes > 0 && said.disk.minimumBytes > 0);
  assert.deepEqual([said.backup, said.gateway], [{ state: "none", lastGoodAt: null }, { state: "off", at: null }]);
  // It has no engine: what it sees of the queues says nothing of itself.
  assert.deepEqual(said.work, { state: "unknown", why: [], since: null, lastFinishedAt: null, checkedAt: null });
  assert.deepEqual(Object.keys(said.loops).filter(name => !said.loops[name]!.on).sort(), ["capabilityTrials", "collaboration", "connectorIngress", "engine", "groupHarness",
    "managedLoops", "providerRecovery", "sessionMessages"]);
  for (const until = Date.now() + 15_000; Date.now() < until && !(said.loops.acceptance!.lastRunAt && said.loops.seats!.lastRunAt && said.loops.scheduling!.lastRunAt);) {
    await new Promise(done => setTimeout(done, 250)); said = await (await fetch(`${base}/health`)).json() as typeof said;
  }
  for (const name of ["acceptance", "seats", "scheduling", "ownSessions"]) assert.ok(Math.abs(Date.now() - Date.parse(said.loops[name]!.lastRunAt!)) < 20_000, `${name}: ${JSON.stringify(said.loops[name])}`);
  assert.doesNotMatch(JSON.stringify([said.loops, said.disk, said.backup, said.gateway]), /\/|local-agent/);
  // A route of each kind answers through the whole server: the task page's own origin read, and the group harness's.
  const read = (path: string) => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
  // An unknown project or task is the route's own answer (a code); a route that is not there is Fastify's "Route … not found".
  for (const path of [`/api/projects/${projectId}/tasks/${randomUUID()}/group-origin`, `/api/projects/${projectId}/tasks/${randomUUID()}/origin`]) {
    const body = await (await read(path)).text();
    assert.doesNotMatch(body, /Route (GET|PUT):\S+ not found/, `${path} is registered: ${body.slice(0, 200)}`);
  }
  // The identity file is what tells a person from an agent: a Task only an agent may accept is refused when it names the person, not when it names the agent.
  const command = async (value: Record<string, unknown>) => await (await fetch(`${base}/api/commands`, { method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ projectId, operationId: randomUUID(), ...value }) })).json() as { status: string; message?: string };
  assert.equal((await command({ type: "project.create", title: "Start" })).status, "applied");
  const owner = randomUUID(), pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  try { await seedFixtureRole(pool, projectId, owner); } finally { await pool.end(); }
  const named = (consumer: string) => command({ type: "task.create", taskId: randomUUID(), title: "Check", content: "# Check\n\n关闭后下一步：无", acceptance: "Used", owner, consumer });
  const person = await named("local-person"), agent = await named("local-agent");
  assert.match(JSON.stringify(person), /ACCEPTANCE_UNSIGNABLE/, "main.ts hands the service who is a person");
  assert.doesNotMatch(JSON.stringify(agent), /ACCEPTANCE_UNSIGNABLE/);
});

test("with private settings the group harness is started too: its loop is there, does its round by those settings, and the service stops when it is asked to", { timeout: 180_000 }, async t => {
  const group = randomUUID(), gone = randomUUID();
  const service = await start(t, async (projectId, directory, pool) => {
    // An engine that is there and is never given anything to do: it says its version, and nothing else.
    const executable = join(directory, "claude");
    await writeFile(executable, "#!/bin/sh\n[ \"$1\" = --version ] && echo '2.1.400 (Claude Code)'\n"); await chmod(executable, 0o700);
    // Two projects with a group. The harness clears what was said there: after the seven days that are set here, and after the usual fourteen where nothing is.
    for (const [project, groupId] of [[projectId, group], [gone, gone]] as const) {
      await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Start',now())", [project]);
      const client = await pool.connect();
      try {
        // Only the two rows: the Session of a group and its history are not what this is about.
        await client.query("SET session_replication_role=replica");
        await client.query(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,reply_limit_minutes,state,
          changed_by,registered_by,version,created_at,updated_at) VALUES($1,$2,'wechat','connection',$2::uuid::text,'Group','group','internal','local-person',gen_random_uuid(),'doorbell',30,'active','local-person','local-person',1,now(),now())`, [project, groupId]);
        await client.query(`INSERT INTO group_incoming_message(project_id,group_id,cursor,sender,text,seen_at) VALUES($1,$2,'1','member','a month ago',now()-interval '31 days'),
          ($1,$2,'2','member','ten days ago',now()-interval '10 days'),($1,$2,'3','member','today',now())`, [project, groupId]);
        await client.query("SET session_replication_role=DEFAULT");
      } finally { client.release(); }
    }
    return { runtime: { enabled: true, provider: "claude", claude: { executable, configRoot: join(directory, "claude-home") }, grants: [] },
      groupHarness: [{ projectId, enabled: true, mode: "record", actorId: "local-agent", pollIntervalMs: 1000, incomingRetentionDays: 7, defect: { owner: "dev" }, groups: [{ groupId: group, owners: [{ senderId: "member", label: "Owner" }] }] }] };
  });
  assert.deepEqual(Object.keys(service.said.loops).filter(name => !service.said.loops[name]!.on).sort(), ["collaboration", "connectorIngress", "managedLoops"], "what these settings leave out");
  const pool = new pg.Pool({ connectionString: service.databaseUrl, max: 1 }), kept = async () => (await pool.query("SELECT group_id,text FROM group_incoming_message ORDER BY text,group_id")).rows;
  try {
    for (const until = Date.now() + 30_000; Date.now() < until && (await kept()).length > 3;) await new Promise(done => setTimeout(done, 250));
    assert.deepEqual(await kept(), [{ group_id: gone, text: "ten days ago" }, ...[group, gone].sort().map(group_id => ({ group_id, text: "today" }))], service.output());
  } finally { await pool.end(); }
  // Each of these has run since the service started; what starts before it is noted is there with its next run, two seconds later.
  const names = ["engine", "groupHarness", "groupNotices", "sessionMessages", "providerRecovery", "capabilityTrials"];
  let loops = service.said.loops;
  for (const until = Date.now() + 30_000; Date.now() < until && names.some(name => !loops[name]!.lastRunAt);) {
    await new Promise(done => setTimeout(done, 250));
    ({ loops } = await (await fetch(`${service.base}/health`)).json() as Health);
  }
  assert.deepEqual(names.filter(name => !loops[name]!.lastRunAt), [], service.output());
  assert.doesNotMatch(service.output(), /Group harness/, "it says so when its settings are wrong or a step of its round fails");
  const ended = new Promise<[number | null, string | null]>(done => service.process.once("close", (code, signal) => done([code, signal])));
  service.process.kill("SIGTERM");
  assert.deepEqual(await Promise.race([ended, new Promise(done => setTimeout(done, 20_000, "still there after 20 seconds").unref())]), [0, null], service.output());
});
