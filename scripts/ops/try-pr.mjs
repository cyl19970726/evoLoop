#!/usr/bin/env node
// Opens the version of one pull request on this machine, so that whoever checks it independently can use it in a browser, and puts everything
// back afterwards. One at a time.
//   try-pr.mjs up <PR number> --head <40 hex commit> [--desktop]
//                                                      checks, takes the machine's place for heavy work, worktree, build, stand; prints the address.
//                                                      --desktop: also its desktop client, in a window nobody sees, for `seat-browser attach`
//   try-pr.mjs status                                  what is open, who holds the place, what was left behind
//   try-pr.mjs down                                    ends what `up` started and deletes what it made
// Run it from the INSTALLED version, never from the pull request: the pull request must not decide how it is tried. What is tried (the service and
// its stand, apps/desktop/scripts/stand) does come from the pull request; the shell around its client (…/stand/shell) does not.
//
// Only pull requests of the configured repository itself: it is public, and code from outside does not run on this machine.
// Everything `up` makes is written down BEFORE it is made (<workspace>/try-pr.json), so what a killed `up` left is known for its own and cleared by
// the next `up` or `down`. Whatever is not written down there is named and left alone. A step that fails clears up before it says so; what cannot be
// cleared stays where it is, with the place still held, and is said to be left. It never says cleared when it is not.
//
// Paths are private: EVOLOOP_TRY_PR_CONFIG names a JSON file OUTSIDE the repository:
//   { "github": "owner/name", "repo": a clone, "seed": a worktree with installed dependencies, "workspace": where it may make things,
//     "lock": the directory whose existence means the machine's place for heavy work is taken, "pgBinDir": a PostgreSQL 18 bin directory }
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { availableDiskBytes } from "../lib/disk-space.mjs";

const GIB = 1024 ** 3;
export const LIMITS = { freeToOpen: 10 * GIB, freeToStay: 7 * GIB, openForMs: 2 * 60 * 60_000, openingForMs: 30 * 60_000, answerForMs: 10_000, clientForMs: 30_000, lookEveryMs: 5_000 };
const here = fileURLToPath(import.meta.url), repoRoot = resolve(dirname(here), "../..");
const wait = ms => new Promise(done => setTimeout(done, ms));
const gib = bytes => (bytes / GIB).toFixed(1);
/** Two processes that a clearing does not begin by ending: the one beside an open stand, and the one ending the stand. */
export const WATCHING = "盯磁盘和时间";
const CLIENT = "客户端";
const ENDING_STAND = "收试场";

/** Not opened: nothing was made. `later`: nothing is wrong with the pull request, the place is taken. */
export class Refused extends Error { constructor(message, later = false) { super(message); this.later = later; } }
/** Something `up` made could not be cleared. It stays, and so does the place. */
export class Left extends Error {}

export function loadConfig(path) {
  if (!path || !isAbsolute(path)) throw new Error("EVOLOOP_TRY_PR_CONFIG 要写一个本机文件的绝对路径");
  if (resolve(path).startsWith(repoRoot + sep)) throw new Error("EVOLOOP_TRY_PR_CONFIG 指的文件不能放在仓库里，里面是本机路径");
  const config = JSON.parse(readFileSync(path, "utf8"));
  if (!/^[\w.-]+\/[\w.-]+$/.test(config.github ?? "")) throw new Error("github 要写成 owner/name");
  for (const key of ["repo", "seed", "workspace", "lock", "pgBinDir"]) if (typeof config[key] !== "string" || !isAbsolute(config[key])) throw new Error(`${key} 要写绝对路径`);
  // Resolved, so that a path compares equal to what git and a process call it.
  const workspace = realpathSync(config.workspace);
  if (workspace === repoRoot || workspace.startsWith(repoRoot + sep)) throw new Error("workspace 不能在仓库里");
  // PostgreSQL's socket lives under the stand; the system allows 103 bytes for its path.
  const socket = join(workspace, "pr-99999/stand/database/stand/.s.PGSQL.65535");
  if (Buffer.byteLength(socket) > 103) throw new Error(`workspace 的路径太长，数据库开不起来：${workspace}`);
  return { ...config, workspace };
}

// ---- which process is whose ----

/** When the process started, or null when there is none. An id alone proves nothing, because it is used again; the two together do. */
export function startedAt(pid) {
  try { return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null; }
  catch { return null; }
}
const same = one => !!one?.started && startedAt(one.pid) === one.started;

/** Ends the process groups written down, and only those whose first process is still the one written down. Returns what is still there. */
const end = processes => endGroups(processes.filter(one => one.pid !== process.pid && same(one)));
/** Once its first process is known for ours the whole group is, also after that one ended: the id is not given out again while anybody is in the group. */
async function endGroups(own) {
  const left = () => own.filter(({ pid }) => { try { process.kill(-pid, 0); return true; } catch (error) { return error.code === "EPERM"; } });
  const send = signal => { for (const { pid } of left()) try { process.kill(-pid, signal); } catch { /* it ended meanwhile */ } };
  for (const signal of ["SIGTERM", "SIGKILL"]) { send(signal); for (let tries = 0; tries < 50 && left().length; tries += 1) await wait(100); }
  return left();
}

/** Processes sitting in a directory that is about to go. Not ended: nothing shows they are ours. When lsof could look at all, this process is in what it says. */
function sittingIn(dir) {
  let found = "";
  // Without a UTF-8 locale lsof writes other letters as codes. It exits 1 when some process could not be looked at; what it printed is right.
  try { found = execFileSync("lsof", ["-a", "-u", String(process.getuid()), "-d", "cwd", "-Fpn"], { env: { ...process.env, LC_ALL: "en_US.UTF-8" }, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 }).toString(); }
  catch (error) { found = String(error.stdout ?? ""); }
  if (!found.split("\n").includes(`p${process.pid}`)) throw new Left("用不了 lsof，看不出还有没有进程在它的目录里");
  let pid = 0;
  return found.split("\n").flatMap(line => {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    return line.startsWith("n") && pid !== process.pid && (line.slice(1) === dir || line.startsWith(`n${dir}${sep}`)) ? [pid] : [];
  });
}

// ---- what is written down ----

const files = config => ({ record: join(config.workspace, "try-pr.json"), busy: join(config.workspace, "try-pr.busy"), last: join(config.workspace, "try-pr-last.json"), log: join(config.workspace, "try-pr-last.log") });
const readJson = path => { try { return JSON.parse(readFileSync(path, "utf8")); } catch (error) { if (error.code === "ENOENT") return null; throw new Error(`${path} 读不懂，先看看它：${error.message}`); } };
function writeJson(path, value) { writeFileSync(`${path}.new`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); renameSync(`${path}.new`, path); }
const save = (config, record) => writeJson(files(config).record, record);
/** Open, and somebody looks at the disk and the clock: not so after that process was ended or the machine was started anew. */
const watched = record => record.processes.some(one => one.why === WATCHING && same(one));

/** One command at a time makes or clears. Held by a process that is gone, it is free. */
async function alone(config, work) {
  const { busy } = files(config), holder = readJson(busy), started = startedAt(process.pid);
  if (!started) throw new Refused("用不了 ps，分不清哪个进程是谁的，什么都没动");
  if (holder && same(holder)) throw new Refused(`另一条 try-pr 正在忙（进程 ${holder.pid}，${holder.doing}），等它做完`, true);
  if (holder) rmSync(busy);
  try { writeFileSync(busy, JSON.stringify({ pid: process.pid, started, doing: process.argv[2] ?? "" }), { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code === "EEXIST") throw new Refused("另一条 try-pr 刚开始忙，等它做完", true); throw error; }
  try { return await work(); } finally { rmSync(busy, { force: true }); }
}

// ---- the machine's place for heavy work, the same directory everybody here uses ----

const holderFile = lock => join(lock, "谁");
const holderOf = lock => { try { return readFileSync(holderFile(lock), "utf8").trim() || "没写是谁"; } catch { return "没写是谁"; } };
function takePlace(config, record) {
  try { mkdirSync(config.lock); } catch (error) { if (error.code === "EEXIST") throw new Refused(`没开：重活位被占着（${holderOf(config.lock)}）。等它放开再来，不算没过`, true); throw error; }
  // Written down before the name goes in: cut short in between, an unnamed place is still known for ours.
  record.place = "taken"; save(config, record);
  writeFileSync(holderFile(config.lock), `独立体验 try-pr ${new Date().toISOString()} 看 PR ${record.number}（${record.id}）\n`);
}
/** Says what became of it. */
function leavePlace(config, record) {
  if (!existsSync(config.lock)) return "重活位早就空了";
  const unnamed = !existsSync(holderFile(config.lock));
  if (unnamed ? record.place !== "taken" : !holderOf(config.lock).includes(record.id)) return `重活位不是这一趟占的，没动：${holderOf(config.lock)}`;
  rmSync(holderFile(config.lock), { force: true });
  try { rmdirSync(config.lock); } catch (error) { throw new Left(`重活位放不开（${error.code}）：${config.lock}`); }
  return "重活位放开了";
}

// ---- may this one be opened ----

const git = (config, ...args) => execFileSync("git", ["-C", config.repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });

export function checkPullRequest(found, { github, head, number }) {
  if (found.number !== number) return `没开：问的是 PR ${number}，答的是 ${found.number}`;
  // Said to be from the same repository, and named as it: whatever is missing counts as from outside.
  if (found.isCrossRepository !== false || `${found.headRepositoryOwner?.login}/${found.headRepository?.name}`.toLowerCase() !== github.toLowerCase())
    return "没开：这个 PR 是从别的仓库来的。仓库是公开的，外面的代码不在这台机器上跑";
  if (found.state !== "OPEN" && found.state !== "MERGED") return "没开：这个 PR 已经关了，没有合并";
  if (found.headRefOid !== head) return `没开：PR 现在的提交是 ${found.headRefOid}，不是要看的 ${head}。问清楚看哪一个`;
  return null;
}

/** Whether a package that says which systems it is for is for this one. */
const fits = (list, mine) => !list || (list.some(one => one.startsWith("!")) ? !list.includes(`!${mine}`) : list.includes(mine));
/** What the lock file asks for that is not installed in that version. Each package itself is looked at: a lock file can be newer than what was installed by it. */
export function differentPackages(lock, seed) {
  const all = Object.entries(lock.packages ?? {}), asked = new Set(all.filter(([, one]) => !one.optional).flatMap(([, one]) => ["dependencies", "devDependencies", "optionalDependencies"].flatMap(kind => Object.keys(one[kind] ?? {}))));
  return all.flatMap(([path, wanted]) => {
    if (!path.includes("node_modules/")) return [];
    const name = path.split("node_modules/").at(-1), at = join(seed, path);
    if (wanted.link) {
      let to = null;
      try { to = resolve(dirname(at), readlinkSync(at)); } catch { /* no link there */ }
      return to === resolve(seed, wanted.resolved) ? [] : [`${name} 是仓库里的包，借来的依赖里没有它的链接`];
    }
    let installed = null;
    try { installed = JSON.parse(readFileSync(join(at, "package.json"), "utf8")).version; } catch { /* not there */ }
    // npm leaves out an optional one that is for another system. It also says nothing when one would not install: that is a difference if it is for
    // this very system or anything but another optional one asks for it.
    if (installed === null && wanted.optional && (!fits(wanted.os, process.platform) || !fits(wanted.cpu, process.arch) || !(wanted.os || wanted.cpu || asked.has(name)))) return [];
    return installed === wanted.version ? [] : [`${name} 要 ${wanted.version}，装着的是 ${installed ?? "没有"}`];
  });
}

/** `base`: what the pull request itself started from. Once it is merged, main has all of it and says nothing about that any more. */
function checkDependencies(config, head, base, merged) {
  const lockAt = commit => git(config, "show", `${commit}:package-lock.json`), wanted = lockAt(head), main = lockAt("origin/main");
  const different = differentPackages(JSON.parse(wanted), config.seed);
  if (!different.length) return null;
  const some = `${different.slice(0, 3).join("；")}${different.length > 3 ? `，一共 ${different.length} 个` : ""}`;
  if (wanted === main) return `没开：借用的那份依赖旧了，先更新它（${some}）。不是这个 PR 的事`;
  // Behind main, its lock file differs from main's though it touched no dependency itself.
  if (wanted === lockAt(base)) return merged ? `没看成：这个 PR 合并以后，主线又改了依赖（${some}）。要看它，看主线上现在的` : `没开：这个 PR 落后主线，主线后来改了依赖。先让它跟上主线（${some}）`;
  return `没看成：这个 PR 改了依赖（${some}）。这里不自己装依赖，交给组长`;
}

// ---- opening ----

/** What the pull request's own code is handed: no login, no token and no home of this machine's user. It runs as that user all the same, and could go and look. */
const environment = (config, record) => ({ PATH: `${dirname(process.execPath)}:${process.env.PATH}`, HOME: join(record.dir, "home"), TMPDIR: join(record.dir, "tmp"), LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8",
  EVOLOOP_PG_BIN_DIR: config.pgBinDir });
const STARTING_STAND = "起试场";
const standScript = ["--import", "tsx", "apps/desktop/scripts/stand/stand.ts"];

/** One step in a process group of its own, written down while it runs, ended when the disk runs short or `up` itself is asked to stop. */
async function step(run, why, file, args, options = {}) {
  const { config, record, limits, free } = run;
  if (run.stopped) throw new Error(run.stopped);
  record.step = why;
  const log = openSync(join(record.dir, "log"), "a", 0o600);
  const child = spawn(file, args, { cwd: record.dir, detached: true, stdio: ["ignore", log, log], env: environment(config, record), ...options });
  closeSync(log);
  const ended = new Promise(done => { child.once("error", error => done(error.message)); child.once("exit", (code, signal) => done(code === 0 ? null : `退出码 ${code ?? signal}`)); });
  const one = child.pid ? { pid: child.pid, started: startedAt(child.pid), why } : null;
  if (one?.started) record.processes.push(one);
  save(config, record);
  let asked = false;
  const look = setInterval(() => {
    if (!run.stopped && free(config.workspace) < limits.freeToStay) run.stopped = `没看成：磁盘不够（剩 ${gib(free(config.workspace))} GB），停在“${why}”`;
    if (!run.stopped && Date.now() - Date.parse(record.startedAt) >= limits.openingForMs) run.stopped = `没看成：开了 ${Math.round(limits.openingForMs / 60_000)} 分钟还没开好，停在“${why}”`;
    if (run.stopped && one && !asked) { asked = true; void end([one]); }
  }, Math.min(limits.lookEveryMs, 1_000));
  const problem = await ended;
  clearInterval(look);
  // What it started may outlast it, also when it was told to end: waited for here. Of a stand that is up that is as it should be; of anything else it would sit in the directory that has to go.
  if (one && (problem || run.stopped || why !== STARTING_STAND)) await endGroups([one]);
  record.processes = record.processes.filter(item => item !== one);
  save(config, record);
  if (run.stopped) throw new Error(run.stopped);
  if (problem) throw new Error(`没看成：“${why}”没做成（${problem}）。记录在 ${files(config).log}`);
}

export async function up({ config, number, head, desktop = false, limits = LIMITS, free = availableDiskBytes, say = console.log, run = {}, watcher = startWatcher }) {
  return alone(config, async () => {
    const { record: recordFile, last } = files(config), before = readJson(recordFile);
    if (before?.state === "open" && watched(before) && Date.now() - Date.parse(before.openedAt) < limits.openForMs)
      throw new Refused(`没开：已经开着 PR ${before.number}（${before.head.slice(0, 7)}），看完先 down`, true);
    if (before) { say(`上一趟（PR ${before.number}）没收完，先收掉`); say(await clear(config, before)); }

    try { sittingIn(config.workspace); } catch (error) { throw new Refused(`没开：${error.message}`); }
    const left = free(config.workspace);
    if (left < limits.freeToOpen) throw new Refused(`没开：磁盘只剩 ${gib(left)} GB，要 ${gib(limits.freeToOpen)} GB 才开`);
    const found = JSON.parse(execFileSync("gh", ["pr", "view", String(number), "--repo", config.github, "--json", "number,state,headRefOid,baseRefOid,isCrossRepository,headRepository,headRepositoryOwner"], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }));
    const refusal = checkPullRequest(found, { github: config.github, head, number });
    if (refusal) throw new Refused(refusal);
    git(config, "fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main");
    git(config, "fetch", "--no-tags", "--no-write-fetch-head", "origin", `refs/pull/${number}/head`);
    try { git(config, "cat-file", "-e", `${head}^{commit}`); } catch { throw new Refused(`没开：取不到提交 ${head}`); }
    const base = git(config, "merge-base", found.baseRefOid, head).trim(), other = checkDependencies(config, head, base, found.state === "MERGED");
    if (other) throw new Refused(other);
    if (!desktop && git(config, "diff", "--name-only", base, head, "--", "apps/desktop").trim()) throw new Refused("没开：这个 PR 改了桌面端，要加 --desktop 一起开");
    const dir = join(config.workspace, `pr-${number}`);
    if (lstatSync(dir, { throwIfNoEntry: false })) throw new Refused(`没开：${dir} 已经在了，不是我记过的，没动它。先看看是谁的`);

    const record = { id: randomUUID(), number, head, dir, worktree: join(dir, "code"), stand: join(dir, "stand"), state: "opening", step: "占位", processes: [], freeBefore: left, startedAt: new Date().toISOString() };
    Object.assign(run, { config, record, limits, free });
    save(config, record);
    try {
      try { takePlace(config, record); } catch (error) { if (error instanceof Refused) rmSync(recordFile); throw error; }
      for (const path of ["", "home", "tmp"]) mkdirSync(join(dir, path), { mode: 0o700 });
      await step(run, "取代码", "git", ["-C", config.repo, "worktree", "add", "--detach", record.worktree, head]);
      // A clone shares its blocks with the original until something is changed; only macOS has it under this name.
      await step(run, "克隆依赖", "cp", [...(process.platform === "darwin" ? ["-c", "-R"] : ["-R", "--reflink=auto"]), join(config.seed, "node_modules"), join(record.worktree, "node_modules")]);
      await step(run, "打包", "npm", ["run", "build"], { cwd: record.worktree });
      if (desktop) await step(run, "打包客户端", "npm", ["run", "build", "--workspace", "@evoloop/desktop"], { cwd: record.worktree });
      await step(run, STARTING_STAND, process.execPath, [...standScript, "up", record.stand, "--own"], { cwd: record.worktree });
      const { origin } = readJson(join(record.stand, "stand.json")) ?? {};
      const answers = !!origin && await fetch(`${origin}/health`, { signal: AbortSignal.timeout(limits.answerForMs) }).then(reply => reply.ok, () => false);
      if (run.stopped) throw new Error(run.stopped);
      if (!answers) throw new Error("没看成：试场说起好了，网页地址没有回应");
      if (desktop) record.client = await startClient(run);
      // Its last question may have been answered after all.
      if (run.stopped) throw new Error(run.stopped);
      Object.assign(record, { state: "open", step: null, origin, logins: writeLogins(record), openedAt: new Date().toISOString() });
      // It looks at the disk and the clock from here on. Without it nothing may stay open.
      const watching = watcher(record.id);
      if (watching) record.processes.push(watching);
      save(config, record);
      rmSync(last, { force: true });
    } catch (error) {
      if (!(error instanceof Refused)) await clear(config, record, error.message);
      throw error;
    }
    return record;
  });
}

/** One token to a file, as `seat-browser login --token-file` reads it: the owner of the stand's project, and another person of it, to see which pages only the owner has. */
function writeLogins(record) {
  const [owner, ...others] = readJson(join(record.stand, "tokens.json")) ?? [];
  const other = others.find(one => one.identityKind === "human" && one.projectIds?.includes(owner?.projectIds?.[0]));
  return [["项目所有者", "owner.token", owner], ["另一个人", "other.token", other]].flatMap(([who, name, one]) => {
    if (!one?.token) return [];
    const file = join(record.dir, name); writeFileSync(file, one.token, { mode: 0o600 });
    return [{ who, file }];
  });
}

/** The pull request's client in the shell of this version. Its data, its keys and its window are its own; only its debugging port, on this machine, says it is there. */
async function startClient(run) {
  const { config, record, limits } = run, electron = join(record.worktree, "node_modules/electron"), dir = join(record.dir, "client"), log = join(record.dir, "log"), before = statSync(log).size;
  record.step = "起客户端";
  mkdirSync(dir, { mode: 0o700 });
  const out = openSync(log, "a", 0o600);
  const child = spawn(join(electron, "dist", readFileSync(join(electron, "path.txt"), "utf8").trim()), [join(repoRoot, "apps/desktop/scripts/stand/shell"), `--user-data-dir=${join(dir, "data")}`, "--use-mock-keychain", "--remote-debugging-port=0"],
    { cwd: record.worktree, detached: true, stdio: ["ignore", out, out], env: { ...environment(config, record), EVOLOOP_SHELL_APP: join(record.worktree, "apps/desktop/dist/main.cjs"), EVOLOOP_SHELL_DIR: dir } });
  closeSync(out);
  let ended = null;
  child.once("error", error => { ended = error.message; }); child.once("exit", (code, signal) => { ended ??= `退出码 ${code ?? signal}`; });
  child.unref();
  const started = child.pid ? startedAt(child.pid) : null;
  if (started) record.processes.push({ pid: child.pid, started, why: CLIENT });
  save(config, record);
  // By the clock, and each question for itself: a window that hangs takes the call and says nothing, and until this is over nobody looks at the disk.
  for (const until = Date.now() + limits.clientForMs; Date.now() < until && !run.stopped; await wait(100)) {
    if (ended) throw new Error(`没看成：“起客户端”没做成（${ended}）。记录在 ${files(config).log}`);
    const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(readFileSync(log).subarray(before).toString())?.[1];
    if (port && await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1_000) }).then(async reply => (await reply.json()).some(one => one.type === "page"), () => false)) return { port: Number(port), dir };
  }
  throw new Error(run.stopped ?? `没看成：客户端 ${Math.round(limits.clientForMs / 1000)} 秒没有打开窗口。记录在 ${files(config).log}`);
}

/** For two hours anybody of this user can read what it was started with, so it is given the way to its tools and its file, and nothing else. */
function startWatcher(id) {
  const child = spawn(process.execPath, [here, "watch", id], { detached: true, stdio: "ignore", env: { PATH: process.env.PATH, EVOLOOP_TRY_PR_CONFIG: process.env.EVOLOOP_TRY_PR_CONFIG } });
  child.unref();
  const started = child.pid ? startedAt(child.pid) : null;
  if (!started) throw new Error("没看成：盯磁盘的那个进程没起来");
  return { pid: child.pid, started, why: WATCHING };
}

// ---- clearing ----

const LOG_KEPT = 4 * 1024 * 1024;
/** Keeps the end of what the steps wrote, without the stand's tokens, before the directory goes. When it cannot say what the tokens are it keeps nothing. */
function keepLog(config, record) {
  const from = join(record.dir, "log"), { log } = files(config);
  // Whatever becomes of this one, the last try's is not to be taken for it.
  rmSync(log, { force: true });
  if (!existsSync(from)) return;
  const file = openSync(from, "r"), { size } = fstatSync(file), last = Buffer.alloc(Math.min(size, LOG_KEPT));
  try { readSync(file, last, 0, last.length, size - last.length); } finally { closeSync(file); }
  let text = last.toString("utf8");
  // Cut in the middle of a line, it could begin with half a token.
  if (size > last.length) text = text.slice(text.indexOf("\n") + 1 || 1_000);
  for (const { token } of readJson(join(record.stand, "tokens.json")) ?? []) if (token) text = text.replaceAll(token, "（令牌）");
  writeFileSync(log, text, { mode: 0o600 });
}

/** A stand has its own way of ending what it started, its database included. In a group of its own and written down: cut short, a clearing leaves it going, and the next one waits for it. */
async function endStand(config, record) {
  // An empty directory is one it had not begun with.
  const there = () => existsSync(record.stand) && readdirSync(record.stand).length > 0, said = join(record.dir, "down.log"), until = Date.now() + 180_000;
  const over = async one => { while (same(one) && Date.now() < until) await wait(200); return !same(one); };
  const before = record.processes.find(one => one.why === ENDING_STAND);
  if (before && !(await over(before))) throw new Left(`试场收了三分钟还没收完（进程 ${before.pid}）`);
  if (!there()) return;
  const out = openSync(said, "w", 0o600);
  const child = spawn(process.execPath, [...standScript, "down", record.stand], { cwd: record.worktree, detached: true, stdio: ["ignore", out, out], env: environment(config, record) });
  closeSync(out);
  const ended = new Promise(done => { child.once("error", error => done(error.message)); child.once("exit", code => done(code === 0 ? null : readFileSync(said, "utf8"))); });
  const one = { pid: child.pid, started: child.pid ? startedAt(child.pid) : null, why: ENDING_STAND };
  record.processes = [...record.processes.filter(item => item.why !== ENDING_STAND), ...(one.started ? [one] : [])]; save(config, record);
  if (one.started && !(await over(one))) throw new Left(`试场收了三分钟还没收完（进程 ${one.pid}）`);
  const problem = await ended;
  if (problem !== null) throw new Left(`试场收不掉：${problem.trim().split("\n").filter(line => !/^\s+at |^Node\.js/.test(line)).slice(-3).join(" ").slice(0, 600)}`);
  if (existsSync(record.stand)) throw new Left(`试场说收了，目录还在：${record.stand}`);
}

/** Clears what is written down in the record, looks that it is gone, and only then leaves the place and forgets the record. Says what became of the place. */
export async function clear(config, record, why = record.why ?? null) {
  // Said before anything ends: cut short from here on, it is no longer open, and whoever comes next goes on with it.
  Object.assign(record, { state: "clearing", why }); save(config, record);
  let place;
  try {
    // The one that watches is ended last: were this one cut short, it would go on with the clearing.
    const running = await end(record.processes.filter(one => one.why !== WATCHING && one.why !== ENDING_STAND));
    if (running.length) throw new Left(`停不下来：${running.map(one => `${one.why}（进程 ${one.pid}）`).join("、")}`);
    // Once only: in a second go the stand may be gone, and with it what its tokens are.
    if (!record.logSeen) { try { keepLog(config, record); } catch { /* the log is not worth leaving everything else for */ } record.logSeen = true; save(config, record); }
    await endStand(config, record);
    const sitting = sittingIn(record.dir);
    if (sitting.length) throw new Left(`还有进程在它的目录里（${sitting.join("、")}），看不出是不是这一趟起的，没动`);
    // Its files first, and not by git: cut short in the middle of them, git no longer takes it for a worktree and refuses it from then on. Of one that is gone it only drops its note.
    rmSync(record.worktree, { recursive: true, force: true });
    // Twice --force: a worktree whose making was cut short is still locked by git.
    if (git(config, "worktree", "list", "--porcelain").split("\n").includes(`worktree ${record.worktree}`)) git(config, "worktree", "remove", "--force", "--force", record.worktree);
    rmSync(record.dir, { recursive: true, force: true });
    if (existsSync(record.dir)) throw new Left(`目录删不掉：${record.dir}`);
    place = leavePlace(config, record);
  } catch (error) {
    const left = error instanceof Left ? error : new Left(`收到一半出错：${error.message}`);
    save(config, { ...record, state: "stuck", stuck: left.message });
    throw new Left(`${why ? `${why}。` : ""}没收干净，停在这里：${left.message}。目录和重活位都留着，弄好以后再 down 一次`);
  }
  writeJson(files(config).last, { number: record.number, head: record.head, why, clearedAt: new Date().toISOString() });
  rmSync(files(config).record, { force: true });
  await end(record.processes.filter(one => one.why === WATCHING));
  return place;
}

export async function down({ config, say = console.log }) {
  return alone(config, async () => {
    const record = readJson(files(config).record);
    if (!record) return void say("没有开着的，不用收");
    const place = await clear(config, record);
    say(`收好了：PR ${record.number} 的程序、数据库、工作树和打包产物都没了。${place}。磁盘开之前 ${gib(record.freeBefore)} GB，现在 ${gib(availableDiskBytes(config.workspace))} GB`);
  });
}

/** Runs beside an open one: too little disk, or two hours, and it is cleared without being asked. Also goes on with a clearing whose command was cut short. */
export async function watch({ config, id, limits = LIMITS, free = availableDiskBytes, now = Date.now }) {
  const look = () => readJson(files(config).record);
  const due = record => record.state !== "open" ? record.why ?? "收到一半断了，自己接着收了" : free(config.workspace) < limits.freeToStay ? `没看成：磁盘不够（剩 ${gib(free(config.workspace))} GB），自己收了`
    : now() - Date.parse(record.openedAt) >= limits.openForMs ? "开了两小时还没收，自己收了" : null;
  for (;; await wait(limits.lookEveryMs)) {
    const seen = look();
    if (seen?.id !== id || seen.state === "stuck") return;
    if (!due(seen)) continue;
    // Refused: somebody is at it. Judged anew once it is alone: what was half open may be open by now, and what was being cleared may be gone.
    try { await alone(config, async () => { const record = look(), why = record?.id === id && record.state !== "stuck" && due(record); if (why) await clear(config, record, why); }); } catch (error) { if (!(error instanceof Refused)) return; }
  }
}

export function status({ config, say = console.log, free = availableDiskBytes }) {
  const { record: recordFile, last } = files(config), record = readJson(recordFile), before = readJson(last);
  if (!record) say("没有开着的");
  else if (record.state === "open") {
    say(`开着：PR ${record.number}，提交 ${record.head}，${record.openedAt} 开的`); say(`网页 ${record.origin}`);
    if (record.client && !record.processes.some(one => one.why === CLIENT && same(one))) say("客户端已经退了，网页还开着。要再看客户端，down 以后重新开");
    else if (record.client) say(`客户端 seat-browser attach ${record.client.port}（窗口看不见；现在会弹到窗口外面的那几样都记在 ${join(record.client.dir, "outside.log")}）`);
    say(`试场目录 ${record.stand}`);
    for (const { who, file } of record.logins ?? []) say(`用${who}登录：--token-file ${file}`);
    if (!watched(record)) say("没人盯着磁盘和时间了，看完马上 down");
  }
  else if (record.state === "clearing") say(`PR ${record.number} ${same(readJson(files(config).busy)) ? "正在收" : "收到一半断了，down 一次接着收"}`);
  else if (record.state === "stuck") say(`PR ${record.number} 没收干净：${record.stuck}。目录 ${record.dir} 和重活位都留着，弄好以后再 down 一次`);
  else say(`PR ${record.number} 开到“${record.step}”。${same(readJson(files(config).busy)) ? "正在开" : "开它的那条命令已经不在了，down 一次收掉"}`);
  if (!record && before) say(`上一趟：PR ${before.number}（${before.head.slice(0, 7)}）${before.clearedAt} 收的${before.why ? `，${before.why}` : ""}`);
  if (existsSync(config.lock) && !(record && holderOf(config.lock).includes(record.id))) say(`重活位是别人占的：${holderOf(config.lock)}`);
  for (const name of readdirSync(config.workspace)) if (/^pr-\d+$/.test(name) && join(config.workspace, name) !== record?.dir && statSync(join(config.workspace, name)).isDirectory()) say(`不是我记过的目录，没动：${join(config.workspace, name)}`);
  say(`磁盘剩 ${gib(free(config.workspace))} GB`);
}

const isMain = () => { try { return realpathSync(here) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  const [action, ...rest] = process.argv.slice(2), usage = "用法：try-pr.mjs up <PR 号> --head <40 位提交> [--desktop] | status | down";
  try {
    const number = Number(rest[0]), head = rest[1] === "--head" ? rest[2] : undefined, desktop = rest[3] === "--desktop";
    if (!["up", "status", "down", "watch"].includes(action) || action === "up" && (!Number.isSafeInteger(number) || number < 1 || !/^[0-9a-f]{40}$/.test(head ?? "") || rest.length !== (desktop ? 4 : 3))) { console.error(usage); process.exit(2); }
    const config = loadConfig(process.env.EVOLOOP_TRY_PR_CONFIG);
    if (action === "up") {
      // Asked to stop, it stops the step it is at and clears up like after any other failure.
      const run = {};
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { run.stopped ??= `没看成：开到一半被叫停（${signal}）`; });
      await up({ config, number, head, desktop, run });
      status({ config });
    } else if (action === "down") await down({ config });
    else if (action === "watch") await watch({ config, id: rest[0] });
    else status({ config });
  } catch (error) { console.error(error.message); process.exitCode = error instanceof Refused && error.later ? 75 : 1; }
}
