// The command is run for real against a small repository of the test's own: real git, npm and processes; `gh`, the build and the stand are made up.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkPullRequest, differentPackages, down, LIMITS, loadConfig, startedAt, status, up, watch, WATCHING } from "./try-pr.mjs";

const GB = 1024 ** 3, plenty = () => 100 * GB, wait = ms => new Promise(done => setTimeout(done, ms));
// Not in tmpdir(): on macOS that path alone is too long for the socket of a database under it, which loadConfig refuses.
const base = realpathSync(mkdtempSync("/tmp/tp-")), path = process.env.PATH, made = [];
/**
 * Most of what is written down is gone by the time it is cleared, and its id may be somebody else's by then: a busy machine goes round all of
 * them within half a minute. So each is written down with when it started, and only what still is that process is ended.
 */
const still = one => !!one.started && startedAt(one.pid) === one.started;
const endOurs = list => { for (const one of list) if (still(one)) try { process.kill(one.pid, "SIGKILL"); } catch { /* it ended meanwhile */ } };
const written = file => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
after(async () => { process.env.PATH = path; for (const f of made) endOurs(f.processes()); rmSync(base, { recursive: true, force: true }); });
const until = async (what, look, seen = () => "") => { for (let tries = 0; tries < 200; tries += 1) { if (await look()) return; await wait(50); } assert.fail(`waited too long: ${what}${seen()}`); };

// In the build, the stand and the client below: writes a process down, in the given files, with when it started.
const NOTE = `import { startedAt } from ${JSON.stringify(new URL("./try-pr.mjs", import.meta.url).href)};
const note = (pid, ...files) => { const line = JSON.stringify({ pid, started: startedAt(pid) }) + "\\n"; for (const file of files) appendFileSync(file, line); };`;
const BUILD = `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
${NOTE}
const control = readFileSync("control", "utf8"), mode = existsSync(control + "/build") ? readFileSync(control + "/build", "utf8") : "";
note(process.pid, control + "/processes"); writeFileSync(control + "/env.json", JSON.stringify(process.env));
mkdirSync("dist", { recursive: true }); writeFileSync("dist/made", "x");
if (mode === "fail") { console.error("build broke"); process.exit(1); }
if (mode === "hang") setInterval(() => {}, 1000);
if (mode === "slow helper") { const { spawn } = await import("node:child_process"), helper = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => setTimeout(() => process.exit(), 1500)); console.log(1); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise(done => helper.stdout.once("data", done)); note(helper.pid, control + "/processes"); setInterval(() => {}, 1000); }`;
const STAND = `import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
${NOTE}
const [, , action, root] = process.argv, control = readFileSync("control", "utf8"), mode = existsSync(control + "/stand") ? readFileSync(control + "/stand", "utf8") : "";
const run = code => { const child = spawn(process.execPath, ["-e", code], { detached: true, stdio: ["ignore", "pipe", "ignore"], cwd: root }); note(child.pid, control + "/processes", root + "/own"); child.unref(); return child; };
if (action === "up") {
  mkdirSync(root + "/database", { recursive: true }); writeFileSync(root + "/.evoloop-stand", "");
  writeFileSync(root + "/tokens.json", JSON.stringify([{ token: "secret-token-of-the-owner", identityKind: "human", projectIds: ["one", "two"] }, { token: "secret-token-of-an-agent", identityKind: "agent", projectIds: ["one"] },
    { token: "secret-token-elsewhere", identityKind: "human", projectIds: ["two"] }, { token: "secret-token-of-another", identityKind: "human", projectIds: ["one"] }]), { mode: 0o600 }); console.log("said by mistake: secret-token-of-the-owner");
  run("setInterval(() => {}, 1000)");
  if (mode === "database") { console.error("no database"); process.exit(1); }
  const child = run("const s = require('http').createServer((q, r) => { " + (mode === "mute" ? "return;" : "") + " r.statusCode = " + (mode === "silent" ? 500 : 200) + "; r.end('ok'); }).listen(0, '127.0.0.1', () => console.log(s.address().port))");
  const port = await new Promise(done => child.stdout.once("data", data => done(Number(data)))); child.stdout.destroy();
  if (mode === "service") { console.error("no service"); process.exit(1); }
  writeFileSync(root + "/stand.json", JSON.stringify({ origin: "http://127.0.0.1:" + port })); process.exit(0);
}
if (mode === "slow") { appendFileSync(control + "/downs", process.pid + "\\n"); while (readFileSync(control + "/stand", "utf8") === "slow") await new Promise(done => setTimeout(done, 50)); }
if (mode === "stays") { console.error("数据库没停下（进程 1）"); process.exit(1); }
for (const { pid, started } of readFileSync(root + "/own", "utf8").split("\\n").filter(Boolean).map(line => JSON.parse(line))) if (started && startedAt(pid) === started) try { process.kill(pid, "SIGKILL"); } catch {}
rmSync(root, { recursive: true, force: true });`;

/** Stands in for Electron: it says where it listens, as Chromium does, and answers with its window. */
const CLIENT = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"; import { createServer } from "node:http";
${NOTE}
const control = readFileSync("control", "utf8"), mode = existsSync(control + "/client") ? readFileSync(control + "/client", "utf8") : "";
note(process.pid, control + "/processes"); writeFileSync(control + "/client.json", JSON.stringify({ args: process.argv.slice(2), env: process.env }));
if (mode === "fail") { console.error("no window"); process.exit(3); }
const server = createServer((request, response) => mode === "mute" || (writeFileSync(control + "/asked", ""), setTimeout(() => response.end(JSON.stringify([{ type: "page", url: "evoloop-desktop://app/" }])), mode === "late" ? 700 : 0))).listen(0, "127.0.0.1", () => console.error("DevTools listening on ws://127.0.0.1:" + server.address().port + "/devtools/browser/one"));`;

/** A repository with PR 1, its clone, a seed with dependencies, a workspace and a lock nobody holds. */
function fixture() {
  const root = mkdtempSync(join(base, "f")), at = name => join(root, name), git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  for (const dir of ["w", "control", "bin", "seed/node_modules/tsx", "seed/node_modules/electron/dist", "src/apps/desktop/scripts/stand"]) mkdirSync(at(dir), { recursive: true });
  const lock = version => JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "apps/one": {}, "node_modules/one": { link: true, resolved: "apps/one" }, "node_modules/tsx": { version }, "node_modules/for-another-system": { version: "1.0.0", optional: true, os: [`!${process.platform}`] } } });
  const install = version => { mkdirSync(at("seed/node_modules/tsx"), { recursive: true }); writeFileSync(at("seed/node_modules/tsx/package.json"), JSON.stringify({ name: "tsx", version, type: "module", exports: "./index.js" })); };
  writeFileSync(at("seed/node_modules/tsx/index.js"), ""); install("1.0.0"); symlinkSync("../apps/one", at("seed/node_modules/one"));
  writeFileSync(at("seed/node_modules/electron/path.txt"), "run"); writeFileSync(at("seed/node_modules/electron/dist/client.mjs"), CLIENT); writeFileSync(at("seed/node_modules/electron/dist/run"), `#!/bin/sh\nexec node "$(dirname "$0")/client.mjs" "$@"\n`, { mode: 0o755 });
  const src = at("src"), write = (name, text) => writeFileSync(join(src, name), text);
  git(src, "init", "-q", "-b", "main");
  write("package.json", JSON.stringify({ name: "tried", private: true, workspaces: ["apps/desktop"], scripts: { build: "node build.mjs" } }));
  write("apps/desktop/package.json", JSON.stringify({ name: "@evoloop/desktop", version: "0.0.0", scripts: { build: "node build.mjs" } })); write("apps/desktop/build.mjs", `import { existsSync, mkdirSync, writeFileSync } from "node:fs"; if (existsSync("broken")) process.exit(1); mkdirSync("dist", { recursive: true }); writeFileSync("dist/main.cjs", "");`); write("build.mjs", BUILD); write("control", at("control")); write("package-lock.json", lock("1.0.0"));
  write("apps/desktop/scripts/stand/stand.ts", STAND);
  const commit = message => { git(src, "add", "-A"); git(src, "commit", "-q", "-m", message); return git(src, "rev-parse", "HEAD"); };
  const start = commit("main");
  git(src, "checkout", "-q", "-b", "pr"); write("changed", "by the pull request"); const head = commit("change");
  git(src, "update-ref", "refs/pull/1/head", head); git(src, "checkout", "-q", "main");
  git(root, "clone", "-q", src, at("repo"));
  writeFileSync(at("bin/gh"), `#!/bin/sh\ncat '${at("answer.json")}'\n`, { mode: 0o755 });
  const answer = (over = {}) => writeFileSync(at("answer.json"), JSON.stringify({ number: 1, state: "OPEN", headRefOid: f.head, baseRefOid: start, isCrossRepository: false, headRepository: { name: "tried" }, headRepositoryOwner: { login: "us" }, ...over }));
  const f = { head, at, git, src, write, commit, lock, install, answer, said: [], config: { github: "us/tried", repo: at("repo"), seed: at("seed"), workspace: at("w"), lock: at("heavy.lock"), pgBinDir: at("bin") },
    mode: (what, value) => writeFileSync(at(`control/${what}`), value), processes: () => written(at("control/processes")),
    up: over => up({ config: f.config, number: 1, head: f.head, free: plenty, say: line => f.said.push(line), watcher: () => f.idle(), ...over }), down: () => down({ config: f.config, say: line => f.said.push(line) }),
    // In the place of the one that looks at the disk and the clock: it only lives.
    idle: () => { const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", cwd: base }); child.unref(); const one = { pid: child.pid, started: startedAt(child.pid) }; writeFileSync(at("control/processes"), `${JSON.stringify(one)}\n`, { flag: "a" }); return { ...one, why: WATCHING }; },
    status: () => { const lines = []; status({ config: f.config, say: line => lines.push(line), free: plenty }); return lines.join("\n"); },
    record: () => JSON.parse(readFileSync(at("w/try-pr.json"), "utf8")) };
  answer(); process.env.PATH = `${at("bin")}${delimiter}${path}`; made.push(f);
  return f;
}
const alive = pid => startedAt(pid) !== null;
/** No worktree, nothing built, no process, no database directory, no lock, nothing written down. */
async function nothingLeft(f, but = []) {
  assert.deepEqual(readdirSync(f.at("w")).filter(name => !/^try-pr-last\./.test(name) && !but.includes(name)), []);
  assert.equal(f.git(f.at("repo"), "worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);
  assert.equal(existsSync(f.config.lock), false, "the place is free");
  // One written down without it would be neither ended nor missed.
  assert.ok(f.processes().every(one => one.started), "when each process it started began is known");
  await until("every process it started is gone", () => !f.processes().some(still));
}

test("an id that was given to somebody else meanwhile is left alone, by the clearing up here and by the made-up stand", async () => {
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }), before = { pid: other.pid, started: "Thu Jan  1 00:00:00 1970" };
  try {
    const f = fixture(); await f.up(); for (const file of [f.at("control/processes"), join(f.record().stand, "own")]) writeFileSync(file, `${JSON.stringify(before)}\n`, { flag: "a" });
    await f.down(); await wait(200); assert.equal(other.signalCode, null, "the stand");
    endOurs(f.processes()); await wait(200); assert.equal(other.signalCode, null, "the clearing up"); await nothingLeft(f);
    endOurs([{ pid: other.pid, started: startedAt(other.pid) }]); await until("the very one that was written down is ended", () => other.signalCode === "SIGKILL");
  } finally { other.kill("SIGKILL"); }
});

test("which pull requests may be opened: only the configured repository's own, at the commit that was asked for, and not closed unmerged", () => {
  const head = "a".repeat(40), asked = { github: "Us/Tried", head, number: 7 }, good = { number: 7, state: "OPEN", headRefOid: head, isCrossRepository: false, headRepository: { name: "tried" }, headRepositoryOwner: { login: "us" } };
  assert.equal(checkPullRequest(good, asked), null); assert.equal(checkPullRequest({ ...good, state: "MERGED" }, asked), null);
  for (const [over, words] of [[{ isCrossRepository: true }, /别的仓库/], [{ isCrossRepository: undefined }, /别的仓库/], [{ headRepositoryOwner: { login: "them" } }, /别的仓库/], [{ headRepository: null }, /别的仓库/],
    [{ headRefOid: "b".repeat(40) }, /不是要看的/], [{ state: "CLOSED" }, /已经关了/], [{ number: 8 }, /答的是 8/]]) assert.match(checkPullRequest({ ...good, ...over }, asked), words);
});

test("each package that is installed is compared, not the two lock files", () => {
  const f = fixture(), lock = JSON.parse(f.lock("1.0.0"));
  assert.deepEqual(differentPackages(lock, f.at("seed")), [], "a link and one for another system are no difference");
  f.install("0.9.0"); assert.deepEqual(differentPackages(lock, f.at("seed")), ["tsx 要 1.0.0，装着的是 0.9.0"]);
  rmSync(f.at("seed/node_modules/tsx"), { recursive: true }); assert.deepEqual(differentPackages(lock, f.at("seed")), ["tsx 要 1.0.0，装着的是 没有"]); f.install("1.0.0");
  // An optional one that is not there: npm leaves out what is for another system, and says nothing of one that would not install.
  const without = (more, root = {}) => differentPackages({ packages: { ...lock.packages, "": root, ...more } }, f.at("seed"));
  assert.deepEqual(without({ "node_modules/terminal": { version: "1.0.0", optional: true } }, { optionalDependencies: { terminal: "1" } }), ["terminal 要 1.0.0，装着的是 没有"], "asked for by the repository itself");
  assert.deepEqual(without({ "node_modules/native": { version: "1.0.0", optional: true, os: [process.platform], cpu: [process.arch] } }), ["native 要 1.0.0，装着的是 没有"], "for this very system");
  assert.deepEqual(without({ "node_modules/native": { version: "1.0.0", optional: true, os: [process.platform], cpu: ["another"] } }), []);
  assert.deepEqual(without({ "node_modules/tsx": { version: "1.0.0", optional: true, dependencies: { headers: "1" } }, "node_modules/headers": { version: "1.0.0", optional: true } }), [], "only another optional one asks for it");
  // A package of the repository is a link in there: one the pull request adds has none.
  assert.deepEqual(without({ "node_modules/two": { link: true, resolved: "packages/two" } }), ["two 是仓库里的包，借来的依赖里没有它的链接"]);
  assert.deepEqual(without({ "node_modules/one": { link: true, resolved: "packages/one" } }), ["one 是仓库里的包，借来的依赖里没有它的链接"], "moved");
});

test("refused before anything is made: from outside, another commit, closed, dependencies, disk, the place taken, a directory that is somebody's", async () => {
  const refused = async (f, words, over = {}, later = false) => { await assert.rejects(f.up(over), error => { assert.match(error.message, words); assert.equal(!!error.later, later); return true; }); };
  for (const [over, words] of [[{ isCrossRepository: true, headRepositoryOwner: { login: "them" } }, /别的仓库/], [{ headRefOid: "b".repeat(40) }, /不是要看的/], [{ state: "CLOSED" }, /已经关了/]]) {
    const f = fixture(); f.answer(over); await refused(f, words); await nothingLeft(f); }
  const changed = fixture(); changed.git(changed.src, "checkout", "-q", "pr"); changed.write("package-lock.json", changed.lock("2.0.0")); changed.head = changed.commit("a dependency");
  changed.git(changed.src, "update-ref", "refs/pull/1/head", changed.head); changed.answer(); await refused(changed, /这个 PR 改了依赖（tsx 要 2\.0\.0/); await nothingLeft(changed);
  const old = fixture(); old.install("0.9.0"); await refused(old, /借用的那份依赖旧了，先更新它/); await nothingLeft(old);
  const behind = fixture(); behind.write("package-lock.json", behind.lock("2.0.0")); behind.commit("main moved on"); behind.install("2.0.0"); await refused(behind, /落后主线，主线后来改了依赖/); await nothingLeft(behind);
  // Merged, main has the pull request's own commit: what it started from is still told apart from what it changed.
  const merge = f => { f.git(f.src, "merge", "-q", "--no-ff", "-m", "merged", f.head); f.answer({ state: "MERGED" }); };
  const since = fixture(); merge(since); since.write("package-lock.json", since.lock("2.0.0")); since.commit("main moved on"); since.install("2.0.0"); await refused(since, /合并以后，主线又改了依赖/); await nothingLeft(since);
  const itself = fixture(); itself.git(itself.src, "checkout", "-q", "pr"); itself.write("package-lock.json", itself.lock("2.0.0")); itself.head = itself.commit("a dependency"); itself.git(itself.src, "update-ref", "refs/pull/1/head", itself.head);
  itself.git(itself.src, "checkout", "-q", "main"); merge(itself); itself.write("package-lock.json", itself.lock("3.0.0")); itself.commit("main moved on"); await refused(itself, /这个 PR 改了依赖/); await nothingLeft(itself);
  const full = fixture(); await refused(full, /磁盘只剩 9\.0 GB/, { free: () => 9 * GB }); await nothingLeft(full);
  const taken = fixture(); mkdirSync(taken.config.lock); writeFileSync(join(taken.config.lock, "谁"), "别人 在打包\n"); await refused(taken, /重活位被占着（别人 在打包）/, {}, true);
  assert.equal(readFileSync(join(taken.config.lock, "谁"), "utf8"), "别人 在打包\n", "the lock of somebody else is as it was"); await taken.down();
  assert.ok(existsSync(join(taken.config.lock, "谁"))); rmSync(taken.config.lock, { recursive: true }); await nothingLeft(taken);
  const there = fixture(); mkdirSync(there.at("w/pr-1")); await refused(there, /不是我记过的/); assert.match(there.status(), /不是我记过的目录/); await nothingLeft(there, ["pr-1"]);
  const linked = fixture(); symlinkSync(linked.at("gone"), linked.at("w/pr-1")); await refused(linked, /不是我记过的/); assert.ok(lstatSync(linked.at("w/pr-1")).isSymbolicLink()); await nothingLeft(linked, ["pr-1"]);
  // Without them it could neither tell its processes from others nor see who sits in its directory.
  for (const tool of ["ps", "lsof"]) { const blind = fixture(); writeFileSync(blind.at(`bin/${tool}`), "#!/bin/sh\nexit 1\n", { mode: 0o755 }); await refused(blind, new RegExp(`用不了 ${tool}`)); rmSync(blind.at(`bin/${tool}`)); await nothingLeft(blind); }
});

test("opened, used and put back: the commit that was asked for, no token anywhere but in its file, and down twice is no error", async () => {
  const f = fixture(); process.env.GH_TOKEN = "a-login-of-this-machine";
  try { await f.up(); } finally { delete process.env.GH_TOKEN; }
  const record = f.record(); assert.equal(record.state, "open"); assert.ok((await fetch(`${record.origin}/health`)).ok); assert.ok(existsSync(join(record.worktree, "changed"))); assert.match(readFileSync(join(f.config.lock, "谁"), "utf8"), /看 PR 1/);
  const env = JSON.parse(readFileSync(f.at("control/env.json"), "utf8")); assert.equal(env.GH_TOKEN, undefined, "the pull request's code gets no login"); assert.ok(env.HOME.startsWith(record.dir));
  const said = f.status(); assert.match(said, new RegExp(`提交 ${f.head}`)); assert.ok(said.includes(record.origin));
  for (const [who, name, token] of [["项目所有者", "owner.token", "secret-token-of-the-owner"], ["另一个人", "other.token", "secret-token-of-another"]]) {
    const file = join(record.dir, name); assert.ok(said.includes(`用${who}登录：--token-file ${file}`)); assert.equal(readFileSync(file, "utf8"), token); assert.equal(statSync(file).mode & 0o777, 0o600); }
  await assert.rejects(f.up(), error => error.later && /已经开着 PR 1/.test(error.message));
  await f.down(); assert.match(f.said.at(-1), /收好了.*重活位放开了/); await nothingLeft(f); await f.down(); assert.match(f.said.at(-1), /没有开着的/);
  const kept = readFileSync(f.at("w/try-pr-last.log"), "utf8"); assert.match(kept, /said by mistake/); assert.doesNotMatch([kept, said, JSON.stringify(record), readFileSync(f.at("w/try-pr-last.json"), "utf8"), ...f.said].join("\n"), /secret-token/);
});

test("with its desktop client: in this version's shell, with data of its own, ended with the rest; one that changes the client is not opened without it", async () => {
  const f = fixture(); f.git(f.src, "checkout", "-q", "pr"); f.write("apps/desktop/changed", "x"); f.head = f.commit("the client"); f.git(f.src, "update-ref", "refs/pull/1/head", f.head); f.answer();
  await assert.rejects(f.up(), /改了桌面端，要加 --desktop/); await nothingLeft(f);
  process.env.GH_TOKEN = "a-login-of-this-machine"; try { await f.up({ desktop: true }); } finally { delete process.env.GH_TOKEN; }
  const { client, dir, worktree } = f.record(), { args, env } = JSON.parse(readFileSync(f.at("control/client.json"), "utf8"));
  assert.deepEqual(args, [fileURLToPath(new URL("../../apps/desktop/scripts/stand/shell", import.meta.url)), `--user-data-dir=${join(dir, "client/data")}`, "--use-mock-keychain", "--remote-debugging-port=0"]);
  assert.equal(env.EVOLOOP_SHELL_APP, join(worktree, "apps/desktop/dist/main.cjs")); assert.ok(existsSync(env.EVOLOOP_SHELL_APP)); assert.equal(env.EVOLOOP_SHELL_DIR, client.dir); assert.equal(env.GH_TOKEN, undefined);
  assert.match(f.status(), new RegExp(`客户端 seat-browser attach ${client.port}（`)); await f.down(); await nothingLeft(f);
  const plain = fixture(); await plain.up(); assert.equal(plain.record().client, undefined); assert.ok(!existsSync(join(plain.record().worktree, "apps/desktop/dist")), "not built for nothing"); assert.doesNotMatch(plain.status(), /客户端/); await plain.down(); await nothingLeft(plain);
  const broken = fixture(); broken.git(broken.src, "checkout", "-q", "pr"); broken.write("apps/desktop/broken", ""); broken.head = broken.commit("breaks"); broken.git(broken.src, "update-ref", "refs/pull/1/head", broken.head); broken.answer();
  await assert.rejects(broken.up({ desktop: true }), /“打包客户端”没做成/); await nothingLeft(broken);
  const shut = fixture(); shut.mode("client", "fail"); await assert.rejects(shut.up({ desktop: true }), /“起客户端”没做成（退出码 3）/); await nothingLeft(shut);
  assert.match(readFileSync(shut.at("w/try-pr-last.log"), "utf8"), /no window/);
  // Its window hangs: the port takes the call and says nothing. Neither that nor being asked to stop meanwhile holds the place.
  const mute = fixture(); mute.mode("client", "mute"); let began = Date.now(); await assert.rejects(mute.up({ desktop: true, limits: { ...LIMITS, clientForMs: 1000 } }), /没看成：客户端.*没有打开窗口/); assert.ok(Date.now() - began < 20_000); await nothingLeft(mute);
  const late = fixture(), run = {}; late.mode("client", "mute"); const opening = late.up({ desktop: true, run }); void until("the client is up", () => existsSync(late.at("control/client.json"))).then(() => { run.stopped = "没看成：开到一半被叫停"; began = Date.now(); });
  await assert.rejects(opening, /被叫停/); assert.ok(Date.now() - began < 15_000); await nothingLeft(late);
  // Asked to stop while it answers after all: it is not left open.
  const last = fixture(), stopping = {}; last.mode("client", "late"); void until("the client is asked", () => existsSync(last.at("control/asked"))).then(() => { stopping.stopped = "没看成：开到一半被叫停"; });
  await assert.rejects(last.up({ desktop: true, run: stopping }), /被叫停/); await nothingLeft(last);
  // It went by itself while the rest is open.
  const gone = fixture(); await gone.up({ desktop: true }); assert.doesNotMatch(gone.status(), /退了/); const own = gone.record().processes.find(one => one.why === "客户端").pid; process.kill(own, "SIGKILL"); await until("the client is gone", () => !alive(own));
  assert.match(gone.status(), /客户端已经退了/); assert.doesNotMatch(gone.status(), /attach/); await gone.down(); await nothingLeft(gone);
});

test("in the shell nobody agrees to anything or is disturbed, and a client whose data is not this trial's own is ended", () => {
  const dir = mkdtempSync("/tmp/tp-"), at = name => join(dir, name), shell = fileURLToPath(new URL("../../apps/desktop/scripts/stand/shell/main.cjs", import.meta.url));
  try {
    writeFileSync(at("electron.cjs"), `const paths = {}, app = { requestSingleInstanceLock() { console.log("asked for the lock in " + paths.userData); return true; }, setActivationPolicy() {}, dock: {}, focus() { throw new Error("focus"); }, setPath: (name, to) => { paths[name] = to; }, getPath: name => paths[name] };
      const outside = () => { throw new Error("left the window"); }; class Notification { constructor(said) { Object.assign(this, said); } show() { outside(); } } class BrowserWindow { static getAllWindows() { return []; } focus() { outside(); } }
      const electron = { app, BrowserWindow, Notification, shell: { openExternal: outside }, dialog: { showMessageBox: outside, showMessageBoxSync: outside, showErrorBox: outside, showOpenDialog: outside, showSaveDialog: outside } };
      const module_ = require("node:module"), load = module_._load; module_._load = (name, ...rest) => name === "electron" ? electron : load(name, ...rest);`);
    const run = (name, code) => { writeFileSync(at(name), code); return spawnSync(process.execPath, ["-r", at("electron.cjs"), shell], { env: { PATH: process.env.PATH, EVOLOOP_SHELL_APP: at(name), EVOLOOP_SHELL_DIR: dir }, encoding: "utf8" }); };
    const asked = run("asks.cjs", `const { app, BrowserWindow, dialog, Notification, shell } = require("electron"); (async () => {
      const window = new BrowserWindow(); app.focus(); window.focus(); new Notification({ title: "Done", body: "it is" }).show(); await shell.openExternal("https://example.com/"); dialog.showErrorBox("Broken", "badly");
      console.log(JSON.stringify([await dialog.showMessageBox(window, { message: "Delete?", buttons: ["Delete", "Keep"], cancelId: 1 }), await dialog.showMessageBox({ message: "Delete?", buttons: ["Delete"] }),
        dialog.showMessageBoxSync({ message: "Quit?", cancelId: 2 }), await dialog.showOpenDialog({}), await dialog.showSaveDialog(window, {})])); })();`);
    assert.equal(asked.status, 0, asked.stderr);
    assert.deepEqual(JSON.parse(asked.stdout), [{ response: 1, checkboxChecked: false }, { response: -1, checkboxChecked: false }, 2, { canceled: true, filePaths: [] }, { canceled: true, filePath: "" }]);
    const said = readFileSync(at("outside.log"), "utf8"); for (const one of ["notification Done: it is", "open outside https://example.com/", "error box Broken: badly", "Delete?", "Quit?"]) assert.ok(said.includes(one), said);
    // The client asks for the lock of its data directory as it is loaded, and an open client of whoever sits here would answer by coming to the front.
    for (const name of ["userData", "sessionData"]) for (const to of ["/tmp/somebody-elses", `${dir}/../somebody-elses`]) {
      const theirs = run("theirs.cjs", `const { app } = require("electron"); app.setPath("${name}", "${to}"); app.requestSingleInstanceLock(); setTimeout(() => console.log("went on"), 20);`);
      assert.equal(theirs.status, 1); assert.equal(theirs.stdout, "", "gone before it asked for anything"); assert.match(theirs.stderr, /not this trial's/);
    }
    const inner = run("inner.cjs", `const { app } = require("electron"), { join } = require("node:path"); app.setPath("userData", join(app.getPath("userData"), "inner")); app.setPath("logs", "/tmp/elsewhere"); app.requestSingleInstanceLock();`);
    assert.equal(inner.status, 0, inner.stderr); assert.match(inner.stdout, /asked for the lock in .*data\/inner/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a step that fails clears up first: the code, the dependencies, the build, the database, the service, an address that does not answer", async () => {
  const breaks = { 取代码: f => writeFileSync(f.at("repo/.git/hooks/post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 }),
    克隆依赖: f => { writeFileSync(f.at("seed/node_modules/shut"), ""); chmodSync(f.at("seed/node_modules/shut"), 0); }, 打包: f => f.mode("build", "fail"), 起试场: f => f.mode("stand", "database"), "起试场 ": f => f.mode("stand", "service"), 没有回应: f => f.mode("stand", "silent") };
  for (const [what, breaking] of Object.entries(breaks)) {
    const f = fixture(); breaking(f);
    await assert.rejects(f.up(), error => { assert.match(error.message, new RegExp(`没看成：.*${what.trim()}`)); return true; }); await nothingLeft(f);
    assert.match(f.status(), /上一趟：PR 1.*没看成/s, what);
  }
});

test("what cannot be cleared stays, with the place still held, and is said to be left", async () => {
  const f = fixture(); await f.up(); f.mode("stand", "stays"); const { dir } = f.record();
  await assert.rejects(f.down(), /没收干净.*试场收不掉：数据库没停下/); assert.ok(existsSync(dir)); assert.ok(existsSync(f.config.lock)); assert.equal(f.record().state, "stuck");
  assert.match(f.status(), /没收干净：试场收不掉/); assert.doesNotMatch(f.said.join("\n"), /收好了/);
  await assert.rejects(f.up(), /没收干净/, "nor does the next one open over it");
  f.mode("stand", ""); await f.down(); await nothingLeft(f);
  const failing = fixture(); failing.mode("build", "fail"); chmodSync(failing.at("w"), 0o755); failing.mode("stand", "stays");
  await assert.rejects(failing.up(), /打包/); await nothingLeft(failing);
});

test("killed half way, the next down or up knows what it left for its own and clears it", async () => {
  const driver = join(base, "driver.mjs"); writeFileSync(driver, `import { up } from ${JSON.stringify(fileURLToPath(new URL("./try-pr.mjs", import.meta.url)))};
const [config, head] = process.argv.slice(2); await up({ config: JSON.parse(config), number: 1, head, free: () => 100 * 1024 ** 3, watcher: () => null });`);
  for (const next of ["down", "up"]) {
    const f = fixture(); f.mode("build", "hang"); const child = spawn(process.execPath, [driver, JSON.stringify(f.config), f.head], { stdio: "ignore", env: process.env });
    await until("it builds", () => f.processes().length === 1); assert.match(f.status(), /开到“打包”。正在开/); await assert.rejects(f.down(), error => error.later && /正在忙/.test(error.message));
    child.kill("SIGKILL"); await until("it is gone", () => !alive(child.pid)); assert.match(f.status(), /已经不在了/); assert.ok(still(f.processes()[0]), "what it had started goes on");
    f.mode("build", ""); if (next === "up") { await f.up(); assert.match(f.said[0], /上一趟（PR 1）没收完/); assert.equal(f.record().state, "open"); }
    await f.down(); await nothingLeft(f);
  }
});

test("cut short while it clears, it says so, and the one that watches, the next up or the next down goes on where it was", async () => {
  const driver = join(base, "clearing.mjs"); writeFileSync(driver, `import { down } from ${JSON.stringify(fileURLToPath(new URL("./try-pr.mjs", import.meta.url)))}; await down({ config: JSON.parse(process.argv[2]), say: () => {} });`);
  for (const next of ["watch", "up", "down"]) {
    const f = fixture(); await f.up(); const { id } = f.record(); f.mode("stand", "slow"); const child = spawn(process.execPath, [driver, JSON.stringify(f.config)], { stdio: "ignore", env: process.env });
    const downs = () => existsSync(f.at("control/downs")) ? readFileSync(f.at("control/downs"), "utf8").split("\n").filter(Boolean) : [];
    await until("the stand is being ended", () => downs().length === 1); assert.match(f.status(), /正在收/); assert.doesNotMatch(f.status(), /开着/);
    child.kill("SIGKILL"); await until("it is gone", () => !alive(child.pid)); assert.match(f.status(), /收到一半断了/); assert.ok(f.record().processes.some(one => one.why === WATCHING && alive(one.pid)), "the one that watches is not ended first");
    const goes = next === "watch" ? watch({ config: f.config, id, limits: { ...LIMITS, lookEveryMs: 20 }, free: plenty }) : f[next](); await wait(400); assert.deepEqual(downs().length, 1, "the one ending the stand is waited for, not started twice");
    f.mode("stand", ""); await goes; if (next === "up") { assert.equal(f.record().state, "open"); await f.down(); } await nothingLeft(f);
  }
});

test("open with nobody watching any more: it says so, and the next one takes its place", async () => {
  const f = fixture(); await f.up(); const old = f.record(); assert.doesNotMatch(f.status(), /没人盯/);
  endOurs(old.processes); await until("it is gone", () => !old.processes.some(still));
  assert.match(f.status(), /没人盯着磁盘和时间了，看完马上 down/); await f.up(); assert.notEqual(f.record().id, old.id); await f.down(); await nothingLeft(f);
});

test("the place is given back only when it is this one's: by its name, or taken by it and not named yet", async () => {
  const theirs = fixture(); await theirs.up(); const who = join(theirs.config.lock, "谁"); writeFileSync(who, "别人 在打包\n");
  await theirs.down(); assert.equal(readFileSync(who, "utf8"), "别人 在打包\n"); assert.match(theirs.said.at(-1), /收好了.*重活位不是这一趟占的，没动：别人 在打包/); assert.doesNotMatch(theirs.said.join("\n"), /放开了/); rmSync(theirs.config.lock, { recursive: true }); await nothingLeft(theirs);
  const unnamed = fixture(); await unnamed.up(); rmSync(join(unnamed.config.lock, "谁")); await unnamed.down(); await nothingLeft(unnamed);
  const before = fixture(); await before.up(); rmSync(join(before.config.lock, "谁")); const { place, ...record } = before.record(); assert.equal(place, "taken"); writeFileSync(before.at("w/try-pr.json"), JSON.stringify(record));
  await before.down(); assert.ok(existsSync(before.config.lock), "cut short before it took the place: an unnamed one is somebody else's"); rmSync(before.config.lock, { recursive: true }); await nothingLeft(before);
});

test("a worktree git still holds locked, as one whose making was cut short, goes all the same", async () => {
  const f = fixture(); await f.up(); f.git(f.at("repo"), "worktree", "lock", f.record().worktree); await f.down(); await nothingLeft(f);
});

test("cut short while the worktree itself is being removed, git no longer takes it for one: the next down removes it all the same", async () => {
  const f = fixture(); await f.up(); const { worktree } = f.record(), git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  // As git does it: the files go, the one that makes it a worktree among them, and it is ended before it takes its own note of it away.
  writeFileSync(f.at("bin/git"), `#!/bin/sh\ncase "$*" in *"worktree remove"*) rm -rf '${worktree}/.git' '${worktree}/package.json'; kill -KILL $$;; esac\nexec '${git}' "$@"\n`, { mode: 0o755 });
  await assert.rejects(f.down(), /没收干净/); assert.equal(f.record().state, "stuck"); assert.ok(existsSync(f.config.lock));
  rmSync(f.at("bin/git")); mkdirSync(worktree, { recursive: true }); writeFileSync(join(worktree, "still here"), "");
  await f.down(); await nothingLeft(f);
});

test("down ends only what is written down with the moment it started", async () => {
  const f = fixture(); await f.up();
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", cwd: base });
  const record = f.record(); record.processes.push({ pid: other.pid, started: "Mon Jan  1 00:00:00 2024", why: "id used again" }); writeFileSync(f.at("w/try-pr.json"), JSON.stringify(record));
  try { await f.down(); assert.ok(alive(other.pid)); await nothingLeft(f); } finally { process.kill(other.pid, "SIGKILL"); }
  const sat = fixture(); await sat.up(); const guest = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", cwd: sat.record().worktree });
  try { await assert.rejects(sat.down(), /还有进程在它的目录里/); assert.ok(alive(guest.pid)); } finally { guest.kill("SIGKILL"); }
  await until("the guest left", () => !alive(guest.pid)); await sat.down(); await nothingLeft(sat);
});

test("too little disk while it is being opened or stays open, or two hours, and it is cleared without being asked", async () => {
  const opening = fixture(); opening.mode("build", "hang"); let building = false; const limits = { ...LIMITS, lookEveryMs: 20 };
  void until("it builds", () => opening.processes().length === 1).then(() => { building = true; });
  await assert.rejects(opening.up({ limits, free: () => building ? 6 * GB : 100 * GB }), /磁盘不够（剩 6\.0 GB），停在“打包”/); await nothingLeft(opening);
  // The first process of the build ends at once, its helper a while later: that one is waited for, not taken for a stranger.
  const helped = fixture(); helped.mode("build", "slow helper"); let both = false; void until("both run", () => helped.processes().length === 2).then(() => { both = true; });
  await assert.rejects(helped.up({ limits, free: () => both ? 6 * GB : 100 * GB }), /磁盘不够/); await nothingLeft(helped);
  for (const [over, words] of [[{ free: () => 6 * GB }, /没看成：磁盘不够/], [{ free: plenty, now: () => Date.now() + LIMITS.openForMs }, /开了两小时/]]) {
    const f = fixture(); await f.up(); const { id } = f.record(); let quiet = true;
    const calm = watch({ config: f.config, id, limits, free: plenty }).then(() => { quiet = false; }); await wait(100); assert.ok(quiet); assert.equal(f.record().state, "open", "nothing is wrong yet");
    await watch({ config: f.config, id, limits, ...over }); await calm; await nothingLeft(f); assert.match(f.status(), words);
  }
  const forgotten = fixture(); await forgotten.up(); const old = forgotten.record(); writeFileSync(forgotten.at("w/try-pr.json"), JSON.stringify({ ...old, openedAt: new Date(Date.now() - LIMITS.openForMs).toISOString() }));
  await forgotten.up(); assert.notEqual(forgotten.record().id, old.id, "nobody watched it: the next one clears it"); await forgotten.down(); await nothingLeft(forgotten);
});

test("a build that never ends, or an address that takes the call and says nothing, does not hold the place for ever", async () => {
  const hangs = fixture(); hangs.mode("build", "hang"); await assert.rejects(hangs.up({ limits: { ...LIMITS, lookEveryMs: 20, openingForMs: 1500 } }), /没看成：.*还没开好，停在“打包”/); await nothingLeft(hangs);
  const mute = fixture(); mute.mode("stand", "mute"); await assert.rejects(mute.up({ limits: { ...LIMITS, answerForMs: 300 } }), /没看成：.*没有回应/); await nothingLeft(mute);
  // Asked to stop while it waits for the answer, it does not stay open.
  const late = fixture(), run = {}; late.mode("stand", "mute"); const opening = late.up({ run, limits: { ...LIMITS, answerForMs: 1500 } }); void until("the stand is up", () => existsSync(late.at("w/pr-1/stand/stand.json"))).then(() => { run.stopped = "没看成：开到一半被叫停"; });
  await assert.rejects(opening, /被叫停/); await nothingLeft(late);
});

test("of a log that has grown huge the end is kept; whatever is wrong with it does not stop the clearing", async () => {
  const f = fixture(); await f.up(); const log = join(f.record().dir, "log"); truncateSync(log, 3 * GB); writeFileSync(log, "\nthe end of it, secret-token-of-the-owner\n", { flag: "a" });
  await f.down(); await nothingLeft(f); const kept = readFileSync(f.at("w/try-pr-last.log"), "utf8"); assert.match(kept, /the end of it/); assert.ok(kept.length < 8 * 1024 * 1024); assert.doesNotMatch(kept, /secret-token/);
  const odd = fixture(); await odd.up(); writeFileSync(join(odd.record().dir, "log"), "secret-token-of-the-owner"); writeFileSync(join(odd.record().stand, "tokens.json"), "[{"); writeFileSync(odd.at("w/try-pr-last.log"), "of the try before");
  await odd.down(); await nothingLeft(odd); assert.equal(existsSync(odd.at("w/try-pr-last.log")), false, "what the tokens are is not known: nothing is kept");
  // Cleared in two goes, the second has no stand to know the tokens from.
  const twice = fixture(); await twice.up(); const guest = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", cwd: twice.record().worktree });
  try { await assert.rejects(twice.down(), /还有进程在它的目录里/); } finally { guest.kill("SIGKILL"); } await until("the guest left", () => !alive(guest.pid));
  await twice.down(); await nothingLeft(twice); const said = readFileSync(twice.at("w/try-pr-last.log"), "utf8"); assert.match(said, /said by mistake/); assert.doesNotMatch(said, /secret-token/);
});

test("the one that watches saw it half open and gets to it when it is open: it leaves it", async () => {
  const f = fixture(); await f.up(); const record = f.record(), file = f.at("w/try-pr.json"); writeFileSync(f.at("open.json"), JSON.stringify(record)); writeFileSync(file, JSON.stringify({ ...record, state: "opening" }));
  // The very moment it takes its turn, the one that opened it writes it down as open.
  writeFileSync(f.at("bin/ps"), `#!/bin/sh\nmv '${f.at("open.json")}' '${file}' 2>/dev/null\nPATH='${path}' exec ps "$@"\n`, { mode: 0o755 });
  const watching = watch({ config: f.config, id: record.id, limits: { ...LIMITS, lookEveryMs: 20 }, free: plenty }); await until("it took its turn", () => !existsSync(f.at("open.json"))); await wait(500);
  assert.equal(f.record().state, "open"); await f.down(); await watching; await nothingLeft(f);
});

test("the one that watches is handed the way to its tools and nothing else of this machine's", async () => {
  const f = fixture(), file = f.at("config.json"); writeFileSync(file, JSON.stringify(f.config)); process.env.GH_TOKEN = "a-login-of-this-machine"; process.env.EVOLOOP_TRY_PR_CONFIG = file;
  try { await f.up({ watcher: undefined }); const { pid } = f.record().processes.find(one => one.why === WATCHING), env = execFileSync("ps", process.platform === "darwin" ? ["-Eww", "-o", "command=", "-p", String(pid)] : ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    assert.match(env, /EVOLOOP_TRY_PR_CONFIG=/); assert.doesNotMatch(env, /a-login-of-this-machine/); assert.ok(alive(pid));
    // Given up on one of these, it says how things are: one that is gone, one that is stuck and one that is slow all look the same from here.
    const seen = () => { let said; try { said = f.status(); } catch (error) { said = error.message; } return `. The one that watches is ${alive(pid) ? "alive" : "gone"}. ${said}`; };
    // And that is enough for it to clear up. It takes its first look about now, and one that reads half a record is gone: the new one takes the place of the old one whole, as `up` does it.
    writeFileSync(f.at("due.json"), JSON.stringify({ ...f.record(), openedAt: new Date(Date.now() - LIMITS.openForMs).toISOString() })); renameSync(f.at("due.json"), f.at("w/try-pr.json"));
    await until("it cleared by itself", () => !existsSync(f.at("w/try-pr.json")), seen); assert.match(f.status(), /开了两小时/); await until("it ended", () => !alive(pid), seen); }
  finally { delete process.env.GH_TOKEN; delete process.env.EVOLOOP_TRY_PR_CONFIG; }
  await nothingLeft(f);
});

test("asked to stop while it opens, it clears up like after any other failure", async () => {
  const f = fixture(); f.mode("build", "hang"); const run = {}; const opening = f.up({ run }); void until("it builds", () => f.processes().length === 1).then(() => { run.stopped = "没看成：开到一半被叫停"; });
  await assert.rejects(opening, /被叫停/); await nothingLeft(f);
});

test("the paths come from a file outside the repository", () => {
  const f = fixture(), file = f.at("config.json"), write = over => { writeFileSync(file, JSON.stringify({ ...f.config, ...over })); return file; };
  assert.equal(loadConfig(write()).workspace, f.at("w"));
  for (const [over, words] of [[{ github: "nobody" }, /owner\/name/], [{ lock: "heavy.lock" }, /lock 要写绝对路径/], [{ workspace: fileURLToPath(new URL("..", import.meta.url)) }, /不能在仓库里/]]) assert.throws(() => loadConfig(write(over)), words);
  assert.throws(() => loadConfig(undefined), /绝对路径/); assert.throws(() => loadConfig(fileURLToPath(new URL("../../package.json", import.meta.url))), /不能放在仓库里/);
  const long = f.at("x".repeat(90)); mkdirSync(long); assert.throws(() => loadConfig(write({ workspace: long })), /路径太长/);
});
