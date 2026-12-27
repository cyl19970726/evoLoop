#!/usr/bin/env node
// Tries a release on a copy of the database before it is installed: the migrations run, no table loses rows, and the new version can read what is in
// it (docs/development/local-run.md, 装之前演练一遍). It takes a dump and a built release directory and never the address of a database that is in use.
// Everything it starts is its own and is gone when it ends, also when it is stopped half way.
//
//   node scripts/release/rehearse.mjs --dump FILE --release DIR [--allow-loss TABLE,TABLE] [--details FILE]
//   env: EVOLOOP_TEST_PG_ROOT (private absolute path), EVOLOOP_PG_BIN_DIR (PostgreSQL 18), EVOLOOP_MIN_FREE_GIB
//
// Exit 0: it passed. 1: something did not. 2: it could not be tried. The screen says only which kind did not pass; ids and errors are in the details file.
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import pg from "pg";
import { assertDevelopmentDatabase } from "../lib/database-target.mjs";
import { availableDiskBytes, requireDiskSpace } from "../lib/disk-space.mjs";
import { start as startServer, stop as stopServer } from "../ops/test-pg.mjs";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const execute = promisify(execFile), wait = ms => new Promise(done => setTimeout(done, ms));
/** Reads of a whole project that come from the database, beside each of its tasks and questions. */
export const PAGES = ["goal-map?timeZone=Asia/Shanghai", "goals", "team", "tasks", "decisions-for-me", "live-use", "group-harness/decision-answers"];
/** Without engines and without the private configuration these answer the same whatever is in the database, so a good answer would say nothing: they are not asked, and that is said. */
export const NOT_SEEN = ["capability-trials", "collaboration", "runtime", "members"];
/** The details file is this program's own when it says so: any other file under that name stays as it is. */
const OURS = "evoloop-release-rehearsal";
/** It could not be tried, which is neither passed nor failed. */
class NotTried extends Error {}

const connected = async (url, use) => { const client = new pg.Client({ connectionString: url }); client.on("error", () => undefined); await client.connect(); try { return await use(client); } finally { await client.end(); } };
const query = (url, sql, values = []) => connected(url, async client => (await client.query(sql, values)).rows);
/** Every table with how many rows it has; one of `public` goes by its bare name. */
const rowsOf = url => connected(url, async client => {
  const counts = new Map(), tables = (await client.query("SELECT schemaname AS schema, tablename AS name, format('%I.%I', schemaname, tablename) AS quoted FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1,2")).rows;
  for (const { schema, name, quoted } of tables) counts.set(schema === "public" ? name : `${schema}.${name}`, BigInt((await client.query(`SELECT count(*) AS n FROM ${quoted}`)).rows[0].n));
  return counts;
});
const freePort = () => new Promise((done, failed) => { const server = createServer(); server.on("error", failed); server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => done(port)); }); });

/** A server of its own, and the dump restored into it. */
export const ownServer = ({ root, binDir, name = `rehearse-${process.pid}-${randomBytes(3).toString("hex")}` }) => ({
  start: async () => (await startServer({ root, name, worktree: repoRoot, binDir })).url,
  restore: async (dump, url, options) => { await execute(join(binDir, "pg_restore"), ["--no-owner", "--no-acl", "--exit-on-error", "-d", url, dump], options); },
  stop: async () => { stopServer({ root, name, binDir }); },
});

/** Runs the service of the release on `url`, gives what it says of itself to `use`, and stops it. */
async function serve({ release, url, projectIds, home, env, signal, patience }, use) {
  const port = await freePort(), token = randomBytes(32).toString("hex"), place = await mkdtemp(join(home, "service-")), auth = join(place, "auth.json"), base = `http://127.0.0.1:${port}`;
  await writeFile(auth, JSON.stringify([{ token, actorId: "rehearsal", projectIds, permissions: ["task", "document", "session", "management"], identityKind: "human" }]), { mode: 0o600 });
  // It refuses to keep the originals of documents inside the directory it runs in.
  for (const name of ["blobs", "work"]) await mkdir(join(place, name));
  signal?.throwIfAborted();
  const child = spawn(process.execPath, [join(release, "apps/coordinator/dist/main.js")], { cwd: join(place, "work"), stdio: ["ignore", "pipe", "pipe"],
    env: { ...env, HOME: place, EVOLOOP_DATABASE_URL: url, EVOLOOP_AUTH_FILE: auth, EVOLOOP_BLOB_ROOT: join(place, "blobs"), EVOLOOP_PORT: String(port) } });
  let log = ""; for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log = (log + chunk).slice(-200_000); });
  const gone = new Promise(done => { child.once("exit", done); child.once("error", done); });
  const get = path => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]) });
  try {
    let health = null;
    for (const until = Date.now() + patience; !health; await wait(200)) {
      signal?.throwIfAborted();
      if (child.exitCode !== null || child.signalCode) throw Object.assign(new Error("服务自己退了"), { log });
      // One that is still starting says "unavailable" and nothing more.
      const said = await get("/health").then(reply => reply.json(), () => null);
      if (said?.readOnly || said?.status === "ok") health = said;
      else if (Date.now() > until) throw Object.assign(new Error("服务没起来"), { log });
    }
    return await use({ health, get, log: () => log });
  } finally {
    child.kill("SIGTERM");
    const late = setTimeout(() => child.kill("SIGKILL"), 15_000); await gone; clearTimeout(late);
  }
}

/**
 * `database` is where the copy is put: `start` gives its address, `restore` fills it, `stop` takes it away. Resolves with the kinds tried, each with
 * whether it passed, and the details. A kind that could not be tried has `passed: null`.
 */
export async function rehearse({ dump, release, database, allowLoss = [], say = () => {}, signal, patience = 60_000 }) {
  const kinds = [], details = [], unknown = `999999_rehearsal_${randomBytes(4).toString("hex")}`;
  const kind = (name, passed, words = "", more = null) => { kinds.push({ name, passed }); if (more) details.push({ kind: name, ...more }); say(`${passed === null ? "没做成" : passed ? "过" : "没过"}　${name}${words ? `：${words}` : ""}`); return passed; };
  // Nothing of the caller's environment but where programs are: no address and no token of a service in use can come through.
  const env = { PATH: process.env.PATH, TMPDIR: tmpdir(), LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8", TZ: process.env.TZ ?? "" };
  // Its real path: where the temporary directory is a link, as on a Mac, what a program compares with its own directory would look different here than elsewhere.
  const home = await mkdtemp(join(await realpath(tmpdir()), "evoloop-rehearsal-"));
  const tried = async (name, words, work) => { try { return await work(); } catch (error) { signal?.throwIfAborted(); kind(name, false, words, { error: String(error.stderr || error.message).slice(-4000), log: error.log?.slice(-8000) }); return null; } };
  const migrate = url => execute(process.execPath, [join(release, "apps/coordinator/dist/migrate.js")], { cwd: home, env: { ...env, HOME: home, EVOLOOP_DATABASE_URL: url }, signal, maxBuffer: 1 << 26 });
  const onlyThis = health => Array.isArray(health.readOnly?.migrations) && health.readOnly.migrations.length === 1 && health.readOnly.migrations[0] === unknown;
  try {
    signal?.throwIfAborted();
    const url = await database.start();
    // Before anything is written: it is a test database on a server that holds nothing else.
    await assertDevelopmentDatabase(url, { env: {} });
    signal?.throwIfAborted();
    if (!await tried("恢复备份", "", async () => { await database.restore(dump, url, { env, signal, maxBuffer: 1 << 26 }); return kind("恢复备份", true); })) return { kinds, details };
    const before = await rowsOf(url), notThere = allowLoss.filter(name => !before.has(name));
    if (notThere.length) throw new NotTried(`点名放过的表，备份里没有：${notThere.join("、")}`);
    if (!await tried("跑迁移", "", async () => { await migrate(url); return kind("跑迁移", true); })) return { kinds, details };
    const after = await rowsOf(url), lost = [...before].filter(([name, rows]) => !allowLoss.includes(name) && !(after.get(name) >= rows)).map(([name]) => name);
    const gone = lost.filter(name => !after.has(name)), fewer = lost.filter(name => after.has(name));
    kind("每张表的行数", !lost.length, [gone.length && `没了的表 ${gone.join("、")}`, fewer.length && `少了行的表 ${fewer.join("、")}`].filter(Boolean).join("；") || (allowLoss.length ? `点名放过 ${allowLoss.join("、")}` : ""));

    // A service that may write acts on what the copy says of this very machine: it ends the terminals recorded as open, by process id, and those are the
    // ones somebody is using. So the copy gets a migration nobody knows, and only a version that then reads and no more is started on it. Which version
    // does that is seen on an empty database first, where there is nothing to act on.
    const probe = new URL(url); probe.pathname = `/evoloop_rehearsal_${randomBytes(4).toString("hex")}_test`;
    const reads = await tried("先在空库上认：库比它新，它就只能看", "起不来，没拿备份的拷贝起", async () => {
      await query(url, `CREATE DATABASE ${probe.pathname.slice(1)}`);
      await migrate(probe.href); await query(probe.href, "INSERT INTO pgmigrations(name,run_on) VALUES($1,now())", [unknown]);
      return serve({ release, url: probe.href, projectIds: [randomUUID()], home, env, signal, patience }, ({ health }) => kind("先在空库上认：库比它新，它就只能看", onlyThis(health), onlyThis(health) ? "" : "这个版本照样会写，没拿备份的拷贝起", { health }));
    });
    if (!reads) return { kinds, details };

    await query(url, "INSERT INTO pgmigrations(name,run_on) VALUES($1,now())", [unknown]);
    const projectIds = (await query(url, "SELECT project_id AS id FROM project ORDER BY 1")).map(row => row.id);
    if (!projectIds.length) { kind("读得出", null, "备份里一个项目都没有"); return { kinds, details }; }
    await tried("在拷贝上起来", "", () => serve({ release, url, projectIds, home, env, signal, patience }, async ({ health, get, log }) => {
      kind("在拷贝上起来", true);
      // More than the one put there: the new version does not know a migration the database already has.
      if (!kind("只能看，不认识的只有演练加的那一个", onlyThis(health), "", { health })) return;
      const asks = [];
      for (const id of projectIds) {
        const at = `/api/projects/${id}`;
        for (const page of PAGES) asks.push({ of: `整页 ${page.split("?")[0]}`, path: `${at}/${page}` });
        for (const { task } of await query(url, "SELECT task_id AS task FROM task WHERE project_id=$1", [id])) asks.push({ of: "任务", path: `${at}/tasks/${task}` });
        for (const { request } of await query(url, "SELECT request_id AS request FROM decision_request WHERE project_id=$1", [id])) asks.push({ of: "问题", path: `${at}/decision-requests/${request}` });
      }
      const bad = [], left = [...asks];
      await Promise.all(Array.from({ length: 6 }, async () => { for (let ask; (ask = left.pop());) {
        signal?.throwIfAborted();
        const answer = await get(ask.path).then(async reply => ({ status: reply.status, body: await reply.text(), json: reply.headers.get("content-type")?.includes("json") }), error => ({ status: 0, body: error.message }));
        signal?.throwIfAborted();
        // Some pages answer 200 and say in it that they could not be read.
        if (answer.status !== 200 || !answer.json || JSON.parse(answer.body)?.status === "unavailable") bad.push({ ...ask, status: answer.status, body: answer.body.slice(0, 600) });
      } }));
      if (bad.length) details.push({ kind: "读不出的", bad, log: log().slice(-8000) });
      for (const [name, mine] of [["整页的读法", of => of.startsWith("整页")], ["每件任务", of => of === "任务"], ["每个问题", of => of === "问题"]]) {
        const wrong = [...new Set(bad.filter(one => mine(one.of)).map(one => one.of.replace("整页 ", "")))].sort();
        // Nothing to read is not the same as everything could be read.
        if (!asks.some(one => mine(one.of))) name === "每件任务" ? kind(name, null, "备份里一件任务都没有，读了等于没读") : say(`没有　${name}：备份里一个都没有`);
        else kind(name, !wrong.length, name === "整页的读法" ? wrong.join("、") : "");
      }
      say(`没看　${NOT_SEEN.join("、")} 这几页：没有引擎和私有配置，读不到旧数据`);
      // The page is read, with the proposals anybody who decides is shown. What is asked of one person by name is not in it: nobody asks this identity.
      say("没看　decisions-for-me 里指名问某个人的那几样：演练用的身份没人问。要人决定的问题，看“每个问题”");
      say("没看　新版能不能写：演练里它只能看，写要等装上以后看发布后检查");
    }));
    return { kinds, details };
  } finally {
    try { await database.stop(); } finally { await rm(home, { recursive: true, force: true }); }
  }
}
/** 0: passed. 1: something did not. 2: it could not be tried to the end. */
export const exitCodeOf = ({ kinds }) => kinds.some(one => one.passed === false) ? 1 : kinds.length && kinds.every(one => one.passed) ? 0 : 2;

async function main() {
  const { values } = parseArgs({ options: { dump: { type: "string" }, release: { type: "string" }, "allow-loss": { type: "string" }, details: { type: "string" } } });
  if (!values.dump || !values.release) throw new NotTried("用法：rehearse.mjs --dump 库的导出文件 --release 打好包的版本目录 [--allow-loss 表,表] [--details 文件]");
  const root = process.env.EVOLOOP_TEST_PG_ROOT, binDir = process.env.EVOLOOP_PG_BIN_DIR;
  if (!root || !isAbsolute(root) || !binDir) throw new NotTried("要先设 EVOLOOP_TEST_PG_ROOT（放临时库的私有绝对路径）和 EVOLOOP_PG_BIN_DIR（PostgreSQL 18 的 bin）");
  const dump = await realpath(values.dump), release = await realpath(values.release), details = resolve(values.details ?? join(root, "rehearsal.json"));
  if (!(await stat(dump)).isFile()) throw new NotTried("--dump 要是一份导出文件");
  for (const name of ["main.js", "migrate.js"]) if (!await stat(join(release, "apps/coordinator/dist", name)).then(found => found.isFile(), () => false)) throw new NotTried(`版本目录里没有 apps/coordinator/dist/${name}，没打好包`);
  if (details.startsWith(repoRoot + sep)) throw new NotTried("细处里有项目里的内容，不能写进仓库目录：用 --details 换个地方");
  const there = await stat(details).catch(() => null);
  if (there && !(there.isFile() && await readFile(details, "utf8").then(text => JSON.parse(text).kind === OURS).catch(() => false))) throw new NotTried(`${details} 已经有了，不是演练写的，没动它：用 --details 换个地方`);
  requireDiskSpace("演练", availableDiskBytes(root), process.env.EVOLOOP_MIN_FREE_GIB);
  const stopped = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => stopped.abort(new NotTried("中途被停下，临时的库和服务都收掉了")));
  const allowLoss = values["allow-loss"]?.split(",").map(name => name.trim()).filter(Boolean) ?? [];
  const startedAt = new Date().toISOString();
  const keep = async result => { await rm(details, { force: true }); await writeFile(details, `${JSON.stringify({ kind: OURS, dump, release, startedAt, ...result }, null, 2)}\n`, { mode: 0o600, flag: "wx" }); };
  await mkdir(root, { recursive: true, mode: 0o700 });
  // Not left to say of this one what an earlier one came to.
  await keep({ passed: false, error: "没有走完" });
  const result = await rehearse({ dump, release, allowLoss, database: ownServer({ root, binDir }), say: line => console.log(line), signal: stopped.signal }).catch(async error => { await keep({ passed: false, error: error.message }); throw error; });
  const code = exitCodeOf(result);
  await keep({ passed: code === 0, ...result });
  console.log(`${["演练过了", "演练没过", "演练没做成"][code]}。细处在 ${details}（只有自己读得到，里面有项目里的内容，别发出去）`);
  process.exitCode = code;
}
if (import.meta.main === undefined) throw new Error(`Node 24.2 or a later 24 is needed, this is ${process.version}`);
if (import.meta.main) await main().catch(error => { console.error(`演练没做成：${error.message}`); process.exitCode = 2; });
