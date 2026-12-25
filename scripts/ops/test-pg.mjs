#!/usr/bin/env node
// The convention for a developer's test PostgreSQL instance, so it can be found and reclaimed instead of guessed at:
//   location  EVOLOOP_TEST_PG_ROOT/<name>/        (one directory per instance; the root is a private path)
//   name      the worktree directory's name (lowercase letters, digits, - and _), e.g. wt-effort
//   marker    <dir>/.evoloop-test-pg.json  { name, worktree, branch, port, createdAt } — written at start; the reclaim job reads it.
//             `branch` lets `disk-reclaim --branch NAME` still find the instance after its worktree has been reclaimed.
//   database  evoloop_<name with _ for ->_test    (matches the integration-test guard)
//   stop      `test-pg.mjs stop --name NAME`; the reclaim job also stops it once its worktree is merged and gone
// Binaries come from EVOLOOP_PG_BIN_DIR (a PostgreSQL 18 bin directory), as in the backup documentation.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const MARKER = ".evoloop-test-pg.json";
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function instanceName(value) {
  const name = String(value ?? "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(name)) throw new Error(`instance name must be lowercase letters, digits, - or _ (got "${value}")`);
  return name;
}
export const databaseName = name => `evoloop_${instanceName(name).replaceAll("-", "_")}_test`;

/** The instance directory, which must be a direct child of the configured root (never the root, never outside it). */
export function instancePath(root, name) {
  if (!root || !isAbsolute(root)) throw new Error("EVOLOOP_TEST_PG_ROOT must be an absolute path");
  const realRoot = (() => { try { return realpathSync(root); } catch { return resolve(root); } })();
  if (realRoot === repoRoot || realRoot.startsWith(repoRoot + sep)) throw new Error("EVOLOOP_TEST_PG_ROOT must be outside the repository");
  return join(realRoot, instanceName(name));
}

const freePort = () => new Promise((resolvePort, reject) => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolvePort(port)); }); server.on("error", reject); });

/** The branch checked out in `worktree`, or null (detached HEAD, not a git worktree, git missing). */
export function currentBranch(worktree, exec = execFileSync) {
  if (!worktree) return null;
  try { const name = String(exec("git", ["-C", worktree, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).trim(); return name && name !== "HEAD" ? name : null; } catch { return null; }
}

export async function start({ root, name, worktree, branch, binDir, exec = execFileSync }) {
  const dir = instancePath(root, name);
  const bin = file => join(binDir, file);
  mkdirSync(dir, { recursive: true });
  const port = await freePort();
  const data = join(dir, "data");
  exec(bin("initdb"), ["-D", data, "-U", "evoloop", "-A", "trust", "--no-sync"], { stdio: "ignore" });
  exec(bin("pg_ctl"), ["-D", data, "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, "-l", join(dir, "log"), "start", "-w"], { stdio: "ignore" });
  const database = databaseName(name);
  exec(bin("psql"), ["-h", "127.0.0.1", "-p", String(port), "-U", "evoloop", "-d", "postgres", "-c", `CREATE DATABASE ${database}`], { stdio: "ignore" });
  writeFileSync(join(dir, MARKER), JSON.stringify({ name: instanceName(name), worktree: worktree ? resolve(worktree) : null, branch: branch ?? currentBranch(worktree, exec), port, createdAt: new Date().toISOString() }, null, 2));
  return { dir, port, url: `postgres://evoloop@127.0.0.1:${port}/${database}` };
}

/**
 * The process id of the server that runs on this data directory, or null. The number in postmaster.pid alone does not say so: one that was
 * killed leaves it behind, and by now it may be another program's, or another server's. pg_ctl signals whoever has it. A server works in its
 * data directory; its command does not always name it (`pg_ctl restart`, PGDATA). Throws when that cannot be found out.
 */
export function serverOn(data, exec = execFileSync) {
  let pid = 0, command = "";
  try { pid = Number(readFileSync(join(data, "postmaster.pid"), "utf8").split("\n")[0]); } catch { return null; }
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  // Without a UTF-8 locale lsof writes a path that is not ASCII as escapes.
  const ask = (file, args) => String(exec(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "en_US.UTF-8" } }));
  try { command = ask("ps", ["-ww", "-o", "command=", "-p", String(pid)]).trim(); }
  // ps says 1 when there is no such process. Anything else says nothing about the server, whose directory is about to be removed.
  catch (error) { if (error.status === 1) return null; throw error; }
  if (!/(?:^|\/)postgres(?: |$)/.test(command)) return null;
  try {
    const its = statSync(process.platform === "linux" ? `/proc/${pid}/cwd` : /^n(.+)$/m.exec(ask("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]))[1]), here = statSync(data);
    return its.dev === here.dev && its.ino === here.ino ? pid : null;
  } catch (error) { throw new Error(`process ${pid} is a server, and where it works cannot be found out: nothing is stopped or removed (${error.message.split("\n")[0]})`); }
}

/** Stops the server and removes its directory; one that does not stop keeps it. */
export function stop({ root, name, binDir, exec = execFileSync }) {
  const dir = instancePath(root, name), data = join(dir, "data");
  if (serverOn(data, exec)) try { exec(join(binDir, "pg_ctl"), ["-D", data, "stop", "-m", "fast", "-w"], { stdio: "ignore" }); } catch { /* looked at below */ }
  const still = serverOn(data, exec);
  if (still) throw new Error(`process ${still} still runs on ${data}, which is kept; is EVOLOOP_PG_BIN_DIR right?`);
  rmSync(dir, { recursive: true, force: true });
  return dir;
}

export function list(root) {
  const base = instancePath(root, "x").replace(/x$/, "");
  return readdirSync(base, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => {
    try { return { dir: join(base, entry.name), ...JSON.parse(readFileSync(join(base, entry.name, MARKER), "utf8")) }; } catch { return { dir: join(base, entry.name), name: entry.name, worktree: null, unmarked: true }; }
  });
}

const isMainModule = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMainModule()) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { name: { type: "string" }, worktree: { type: "string" }, branch: { type: "string" } } });
  const root = process.env.EVOLOOP_TEST_PG_ROOT, binDir = process.env.EVOLOOP_PG_BIN_DIR;
  const command = positionals[0];
  try {
    if (command === "list") console.log(JSON.stringify(list(root), null, 2));
    else if (command === "start" || command === "stop") {
      if (!binDir) throw new Error("EVOLOOP_PG_BIN_DIR must point at a PostgreSQL 18 bin directory");
      const name = values.name ?? basename(values.worktree ?? process.cwd());
      if (command === "start") { const result = await start({ root, name, worktree: values.worktree ?? process.cwd(), branch: values.branch, binDir }); console.log(`export TEST_DATABASE_URL=${result.url}   # ${result.dir}`); }
      else console.log(`stopped and removed ${stop({ root, name, binDir })}`);
    } else { console.error("usage: test-pg.mjs start|stop [--name NAME] [--worktree PATH] [--branch NAME] | list\nenv: EVOLOOP_TEST_PG_ROOT (private absolute path), EVOLOOP_PG_BIN_DIR"); process.exit(2); }
  } catch (error) { console.error(error.message); process.exit(1); }
}
