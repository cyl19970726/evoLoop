// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
// `rehearse.mjs` with the real migrations and the real service: what it lets pass, what it does not, and that it leaves nothing behind and touches nothing of
// this machine. The copy is made from a database here; its own server and `pg_restore` need PostgreSQL programs, which not every machine that runs this has.
// Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect, type AddressInfo, type Socket } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PostgresUnitOfWork, migrate } from "@evoloop/adapter-postgres";
import type { Command, Principal } from "@evoloop/contracts";
import { WorkflowService } from "@evoloop/core";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";
// @ts-expect-error a script without types
import { exitCodeOf, rehearse } from "../../scripts/release/rehearse.mjs";

const base = process.env.TEST_DATABASE_URL!, repository = fileURLToPath(new URL("../..", import.meta.url)), hex = randomBytes(5).toString("hex");
const at = (database: string) => { const url = new URL(base); url.pathname = `/${database}`; return url.href; };
const query = async (url: string, sql: string, values: unknown[] = []) => { const client = new pg.Client({ connectionString: url }); await client.connect(); try { return (await client.query(sql, values)).rows; } finally { await client.end(); } };
const source = `evoloop_src_${hex}_test`, nothing = `evoloop_src_${hex}_empty_test`, places = mkdtempSync(join(tmpdir(), "evoloop-releases-"));
const projectId = randomUUID(), taskId = randomUUID(), requestId = randomUUID();
let used: ChildProcess;

const project = async (url: string, work: (service: WorkflowService, who: Principal, pool: pg.Pool) => Promise<unknown>) => {
  await query(base, `CREATE DATABASE ${new URL(url).pathname.slice(1)}`); await migrate(url);
  const pool = new pg.Pool({ connectionString: url }), who: Principal = { actorId: "manager", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const service = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    decisionRequestRecipients: [{ actorId: "owner", decisionSubject: "local-owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], identityKind: "human" }], hasher: { hash: value => createHash("sha256").update(value).digest("hex") } });
  try { await run(service, who, { type: "project.create", title: "演练" }); await work(service, who, pool); } finally { await pool.end(); }
};
const run = async (service: WorkflowService, who: Principal, command: Record<string, unknown>) => { const result = await service.execute(who, { projectId, operationId: randomUUID(), ...command } as Command); assert.equal(result.status, "applied", JSON.stringify(result)); };

before(async () => {
  used = spawn("sleep", ["600"], { stdio: "ignore" });
  await project(at(nothing), async () => undefined);
  await project(at(source), async (service, who, pool) => {
    const owner = fixtureRoleId("manager"); await seedFixtureRole(pool, projectId, owner);
    for (const id of [taskId, randomUUID()]) await run(service, who, { type: "task.create", taskId: id, title: "旧任务", content: "## 目标\n旧的\n\n关闭后下一步：无", acceptance: "能打开。", owner, affectsInterface: false, completionBoundary: "delivered", noStageReason: "演练" });
    await run(service, who, { type: "decision.request.create", requestId, requestedFrom: "owner", subject: "要不要发布这一页", question: "页面已经做好，要现在发布吗？", options: ["要", "不要"] });
    // The copy says of this very machine that a terminal is open, with the process somebody is using.
    const started = new Date(execFileSync("ps", ["-o", "lstart=", "-p", String(used.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim());
    await pool.query("INSERT INTO terminal_session(project_id,terminal_id,session_id,operation_id,actor_id,host,pid,process_started_at,opened_at) VALUES($1,$2,$3,$4,'owner',$5,$6,$7,now())", [projectId, randomUUID(), randomUUID(), randomUUID(), hostname(), used.pid, started]);
    await pool.query("CREATE TABLE old_notes(note text)"); await pool.query("INSERT INTO old_notes VALUES('kept nowhere else')");
  });
});
after(async () => {
  used?.kill(); rmSync(places, { recursive: true, force: true });
  for (const { datname } of await query(base, "SELECT datname FROM pg_database WHERE datname LIKE $1 OR datname LIKE 'evoloop\\_rehearsal\\_%'", [`%${hex}%`])) await query(base, `DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
});

/** A release directory with the real programs behind these; `first` runs before the service does, `then` after the migrations. */
const releaseWith = ({ first = "", instead = "", then = "" }) => {
  const root = mkdtempSync(join(places, "release-")), dist = join(root, "apps/coordinator/dist"), real = (name: string) => JSON.stringify(new URL(`../../apps/coordinator/dist/${name}`, import.meta.url).href);
  mkdirSync(dist, { recursive: true }); writeFileSync(join(root, "package.json"), '{"type":"module"}'); writeFileSync(join(dist, "first.js"), first);
  writeFileSync(join(dist, "main.js"), instead || `import "./first.js";\nimport ${real("main.js")};\n`);
  writeFileSync(join(dist, "migrate.js"), `import { createRequire } from "node:module";\nawait import(${real("migrate.js")});\nconst { Client } = createRequire(${JSON.stringify(join(repository, "package.json"))})("pg"), client = new Client({ connectionString: process.env.EVOLOOP_DATABASE_URL }); await client.connect();\ntry { ${then} } finally { await client.end(); }\n`);
  return root;
};
/** Tries it, and looks afterwards: no program of its own is left, its database and its directory are gone, and the process somebody uses is still there. */
const tryOut = async (options: { from?: string; release?: string; allowLoss?: string[]; url?: string; through?: number; signal?: AbortSignal; onSay?: (line: string) => void }) => {
  const name = `evoloop_try_${hex}_${randomBytes(3).toString("hex")}_test`, lines: string[] = [], called: string[] = [], homes = () => readdirSync(tmpdir()).filter(entry => entry.startsWith("evoloop-rehearsal-")).sort();
  const children = () => execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n").filter(line => Number(line.trim().split(/\s+/)[1]) === process.pid && line.includes("dist/main.js")), had = homes();
  const database = {
    start: async () => { called.push("start"); if (options.url) return options.url; await query(base, `CREATE DATABASE ${name}`); const url = new URL(at(name)); if (options.through) { url.hostname = "127.0.0.1"; url.port = String(options.through); } return url.href; },
    restore: async () => { called.push("restore"); await query(base, `DROP DATABASE ${name}`); await query(base, `CREATE DATABASE ${name} TEMPLATE ${options.from ?? source}`); },
    stop: async () => { called.push("stop"); await query(base, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); },
  };
  const result = await rehearse({ dump: "/nowhere", release: options.release ?? repository, database, allowLoss: options.allowLoss, signal: options.signal, say: (line: string) => { lines.push(line); options.onSay?.(line); } }).catch((error: Error) => ({ error }));
  assert.equal(called.at(-1), "stop"); assert.deepEqual(children(), [], "a service is left"); assert.deepEqual(homes(), had, "its directory is left");
  assert.doesNotThrow(() => process.kill(used.pid!, 0), "it ended a process of this machine that the copy names"); assert.equal(used.signalCode, null);
  const said = lines.join("\n"); for (const id of [projectId, taskId, requestId]) assert.ok(!said.includes(id), "an id is on the screen");
  const kinds = Object.fromEntries((result.kinds ?? []).map((one: { name: string; passed: boolean | null }) => [one.name, one.passed]));
  return { ...result, kinds, said, called, code: result.kinds ? exitCodeOf(result) : 2 } as { error?: Error; kinds: Record<string, boolean | null>; details: any[]; said: string; called: string[]; code: number };
};
const notPassed = (kinds: Record<string, boolean | null>) => Object.keys(kinds).filter(name => kinds[name] !== true);

test("a good release passes: every kind was tried, and it says what it did not see", async () => {
  const tried = await tryOut({});
  assert.deepEqual([tried.code, notPassed(tried.kinds)], [0, []], `${tried.said}\n${JSON.stringify(tried.details)}`);
  assert.deepEqual(Object.keys(tried.kinds), ["恢复备份", "跑迁移", "每张表的行数", "先在空库上认：库比它新，它就只能看", "在拷贝上起来", "只能看，不认识的只有演练加的那一个", "整页的读法", "每件任务", "每个问题"]);
  assert.match(tried.said, /没看　新版能不能写/); assert.match(tried.said, /没看　capability-trials、collaboration、runtime、members 这几页/);
  assert.match(tried.said, /没看　decisions-for-me 里指名问某个人的那几样/);
});

test("a migration that loses rows or a table: it names the tables and no numbers; one that is meant to is let through by name", async () => {
  const release = releaseWith({ then: 'await client.query("DELETE FROM terminal_session"); await client.query("DROP TABLE IF EXISTS old_notes");' });
  const tried = await tryOut({ release });
  assert.deepEqual([tried.code, notPassed(tried.kinds)], [1, ["每张表的行数"]], tried.said);
  assert.match(tried.said, /没过　每张表的行数：没了的表 old_notes；少了行的表 terminal_session$/m);
  const meant = await tryOut({ release, allowLoss: ["old_notes", "terminal_session"] });
  assert.deepEqual([meant.code, notPassed(meant.kinds)], [0, []], meant.said); assert.match(meant.said, /点名放过 old_notes、terminal_session/);
  assert.match((await tryOut({ release, allowLoss: ["old_note"] })).error!.message, /备份里没有：old_note/);
});

test("what cannot be read: which page and which kind are on the screen, which task is in the details", async () => {
  const release = releaseWith({ first: `import dc from "node:diagnostics_channel";\ndc.subscribe("fastify.initialization", ({ fastify }) => fastify.addHook("onRequest", async (request, reply) => { if (/\\/(goals|decisions-for-me|tasks\\/${taskId})$/.test(request.url)) return reply.code(500).send({ code: "BROKEN" }); if (request.url.endsWith("/live-use")) return reply.send({ status: "unavailable", reason: "read_failed" }); }));` });
  const tried = await tryOut({ release });
  assert.deepEqual([tried.code, notPassed(tried.kinds)], [1, ["整页的读法", "每件任务"]], tried.said); assert.match(tried.said, /没过　整页的读法：decisions-for-me、goals、live-use$/m);
  assert.deepEqual(tried.details.find(one => one.bad).bad.map((one: any) => [one.of, one.status, one.path.endsWith(`/tasks/${taskId}`)]).sort(), [["任务", 500, true], ["整页 decisions-for-me", 500, false], ["整页 goals", 500, false], ["整页 live-use", 200, false]]);
});

test("a version that would write to a database newer than it is: it is never started on the copy", async () => {
  const seen = join(places, "seen"), release = releaseWith({ instead: `import { appendFileSync } from "node:fs"; import { createServer } from "node:http";\nappendFileSync(${JSON.stringify(seen)}, process.env.EVOLOOP_DATABASE_URL + "\\n");\ncreateServer((_, reply) => { reply.setHeader("content-type", "application/json"); reply.end('{"status":"ok"}'); }).listen(Number(process.env.EVOLOOP_PORT), "127.0.0.1");\n` });
  const tried = await tryOut({ release });
  assert.deepEqual([tried.code, notPassed(tried.kinds)], [1, ["先在空库上认：库比它新，它就只能看"]], tried.said); assert.match(tried.said, /照样会写，没拿备份的拷贝起/);
  assert.match(readFileSync(seen, "utf8"), /^\S+\/evoloop_rehearsal_[0-9a-f]{8}_test\n$/);
});

test("a migration in the database that the new version does not know: more than the one put there", async () => {
  const from = `evoloop_src_${hex}_more_test`; await query(base, `CREATE DATABASE ${from} TEMPLATE ${source}`); await query(at(from), "INSERT INTO pgmigrations(name,run_on) VALUES('998_from_elsewhere',now())");
  const tried = await tryOut({ from });
  assert.deepEqual([tried.code, notPassed(tried.kinds)], [1, ["只能看，不认识的只有演练加的那一个"]], tried.said);
});

test("the server goes away while the rows are counted: it ends like any other mistake, and takes everything away", async () => {
  const target = new URL(base), sockets = new Set<Socket>();
  const between = createServer(client => {
    const server = connect(Number(target.port || 5432), target.hostname); sockets.add(client).add(server);
    for (const [from, to] of [[client, server], [server, client]] as const) { from.on("error", () => to.destroy()); from.on("close", () => to.destroy()); }
    server.pipe(client); client.on("data", data => { if (data.includes("SELECT count(*) AS n FROM")) for (const socket of sockets) socket.resetAndDestroy(); else server.write(data); });
  }).listen(0, "127.0.0.1"); await new Promise(done => between.once("listening", done));
  try {
    const tried = await tryOut({ through: (between.address() as AddressInfo).port });
    assert.match(String(tried.error?.message), /ECONNRESET|terminated/); assert.deepEqual([tried.code, tried.called], [2, ["start", "restore", "stop"]]);
  } finally { between.close(); }
});

test("a copy without a task, a database that is none for tests, and being stopped half way are not a pass", async () => {
  const empty = await tryOut({ from: nothing });
  assert.deepEqual([empty.code, notPassed(empty.kinds)], [2, ["每件任务"]], empty.said); assert.match(empty.said, /没做成　每件任务：备份里一件任务都没有/);
  const live = await tryOut({ url: at("evoloop_live") });
  assert.match(live.error!.message, /Refusing to run/); assert.deepEqual(live.called, ["start", "stop"]);
  const stopped = new AbortController(), half = await tryOut({ signal: stopped.signal, onSay: line => { if (line.includes("在拷贝上起来")) stopped.abort(new Error("stopped")); } });
  assert.equal(half.error?.message, "stopped", half.said);
});
