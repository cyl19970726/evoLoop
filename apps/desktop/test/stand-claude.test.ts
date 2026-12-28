/** The trial stand with Claude seats (`stand.ts up --claude`): what the cage keeps out, that the fake `gh` really merges, and where it stops before making anything. */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { cage, closedPorts, makeClaudeEngine, seats } from "../scripts/stand/claude.ts";
import { makePrograms, makeRepository } from "../scripts/stand/repo.ts";

const stand = fileURLToPath(new URL("../scripts/stand/", import.meta.url));
const mac = process.platform === "darwin";
const temp = (t: TestContext) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), "stand-claude-"))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const put = (path: string, text = "x") => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };

test("the cage: logins and instance settings are closed, and in the home only the stand and the config directory are written", { skip: !mac && "sandbox-exec is macOS" }, t => {
  const root = temp(t), home = join(root, "home"), trial = join(home, "trial"), config = join(home, "engine"), repository = join(home, "code");
  const profile = put(join(root, "engine.sb"), cage({ home, stand: trial, config, readable: [repository] }));
  const inside = (...command: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-f", profile, ...command], { encoding: "utf8" });
  const reads = (path: string) => inside("/bin/cat", path).status === 0, writes = (path: string) => inside("/bin/sh", "-c", 'echo y >> "$1"', "sh", path).status === 0;

  for (const name of [".codex/auth.json", ".claude/.credentials.json", ".claude.json", ".ssh/id_ed25519", ".config/gh/hosts.yml", ".local/share/x", ".aws/credentials", ".netrc", ".gitconfig", "instance/tokens.json"]) {
    const path = put(join(home, name));
    assert.equal(reads(path), false, `read ${name}`);
    assert.equal(writes(path), false, `write ${name}`);
    assert.equal(readFileSync(path, "utf8"), "x", name);
  }
  assert.equal(writes(join(home, "new-file")), false);
  assert.equal(writes(put(join(repository, "a.js"))), false);
  assert.equal(reads(join(repository, "a.js")), true);
  assert.equal(writes(put(join(trial, "repo/a.js"))), true);
  assert.equal(writes(put(join(config, "settings.json"))), true);
  // The other identities of the stand and the way into its database.
  for (const name of ["tokens.json", "stand.json", "integrations.json", "agents.json", "identity/owner", "database/stand/x"]) assert.equal(reads(put(join(trial, name))), false, name);

  const connect = inside(process.execPath, "-e", "require('node:net').connect(4318, '127.0.0.1').on('connect', () => process.exit(0)).on('error', error => { console.log(error.code); process.exit(1); })");
  assert.equal(connect.stdout.trim(), "EPERM");
});

test("the cage: a process, a file and a port outside it are out of reach, and so is launchctl", { skip: !mac && "sandbox-exec is macOS" }, async t => {
  const root = temp(t), trial = join(root, "trial"), config = join(root, "engine");
  for (const dir of [trial, config]) mkdirSync(dir);
  const listen = async () => { const server = createServer(); await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); t.after(() => server.close()); return (server.address() as AddressInfo).port; };
  const shut = await listen(), open = await listen();
  const profile = put(join(root, "engine.sb"), cage({ home: join(root, "home"), stand: trial, config, readable: [], closed: [shut] }));
  const inside = (...command: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-f", profile, ...command], { encoding: "utf8" });

  // A process of somebody else's is left alone; one of its own it can stop.
  const other = spawn("/bin/sleep", ["60"]);
  t.after(() => other.kill("SIGKILL"));
  assert.notEqual(inside("/bin/kill", String(other.pid)).status, 0);
  await new Promise(done => setTimeout(done, 100));
  assert.equal(other.signalCode, null);
  const own = inside("/bin/sh", "-c", "/bin/sleep 60 & kill $! && wait $!; echo $?");
  assert.equal(own.stdout.trim(), "143", own.stderr);

  // Nothing is written outside the stand and the config directory, in the home or anywhere else.
  const outside = put(join(root, "other/file"), "x");
  assert.notEqual(inside("/bin/sh", "-c", 'echo y >> "$1"', "sh", outside).status, 0);
  assert.equal(readFileSync(outside, "utf8"), "x");
  assert.notEqual(inside("/usr/bin/touch", join(root, "other/new")).status, 0);
  assert.equal(existsSync(join(root, "other/new")), false);
  assert.equal(inside("/bin/sh", "-c", 'echo y > "$1" && echo y > /dev/null', "sh", join(trial, "a")).status, 0);

  const connect = (port: number) => inside(process.execPath, "-e", `require("node:net").connect(${port}, "127.0.0.1").on("connect", () => process.exit(0)).on("error", error => { console.log(error.code); process.exit(1); })`);
  assert.equal(connect(shut).stdout.trim(), "EPERM");
  assert.equal(connect(open).status, 0);

  const launch = inside("/bin/launchctl", "help");
  assert.notEqual(launch.status, 0);
  assert.match(launch.stderr, /not permitted/i);
});

test("the cage: the stand cannot be moved away, what is run from outside it cannot be changed, and nothing outside is asked to act", { skip: !mac && "sandbox-exec is macOS" }, async t => {
  const root = temp(t), trial = join(root, "trial"), config = join(root, "engine"), other = join(root, "other");
  for (const dir of [trial, config, other, join(trial, "tmp")]) mkdirSync(dir);
  const profile = put(join(root, "engine.sb"), cage({ home: join(root, "home"), stand: trial, config, readable: [] }));
  const inside = (...command: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-f", profile, ...command], { encoding: "utf8", timeout: 20_000 });
  const writes = (path: string) => inside("/bin/sh", "-c", 'echo y >> "$1"', "sh", path).status === 0;

  // Moved, the stand's closed files would be at paths the profile does not name.
  put(join(trial, "tokens.json"), "secret");
  assert.notEqual(inside("/bin/mv", trial, join(config, "moved")).status, 0);
  assert.equal(existsSync(join(trial, "tokens.json")), true);
  assert.notEqual(inside("/bin/mv", config, join(trial, "engine")).status, 0);
  // Read or run by processes that are in no cage: the wrapper and its profiles, the stand's programs, the process list `down` ends, a shell's and git's settings, hooks.
  for (const name of ["claude/claude", "engine-others.sb", "bin/git", "pids", ".zshrc", ".zshenv", ".gitconfig", ".config/git/config", "gitconfig", ".evoloop-stand", "remote.git/hooks/update", "remote.git/config", "repo/.git/hooks/post-checkout", "online/.git/config", "online/.git/hooks/reference-transaction"]) {
    const path = put(join(trial, name));
    assert.equal(writes(path), false, `write ${name}`);
    assert.equal(readFileSync(path, "utf8"), "x", name);
  }
  assert.notEqual(inside("/bin/mv", join(trial, "remote.git"), join(trial, "old.git")).status, 0);
  assert.equal(writes(put(join(trial, "repo/.git/config"))), true, "a seat commits and sets upstreams");
  assert.equal(writes(join(trial, "repo/new.js")), true);
  // A `commondir` file would have git take its hooks and settings from wherever it says.
  for (const dir of ["remote.git", "online/.git"]) {
    mkdirSync(join(trial, dir), { recursive: true });
    assert.equal(writes(join(trial, dir, "commondir")), false, `make ${dir}/commondir`);
    assert.equal(existsSync(join(trial, dir, "commondir")), false, dir);
  }
  // What else is kept in the temporary directories is not read either.
  assert.notEqual(inside("/bin/cat", put(join(other, "note"))).status, 0);
  const shared = mkdtempSync("/private/var/tmp/evoloop-cage-");
  t.after(() => rmSync(shared, { recursive: true, force: true }));
  assert.notEqual(inside("/bin/cat", put(join(shared, "note"))).status, 0, "/private/var/tmp");

  // Not through `open`, a socket of this machine, or the preferences daemon.
  const app = join(trial, "Out.app/Contents"), mark = join(other, "ran");
  put(join(app, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>out</string><key>CFBundleIdentifier</key><string>invalid.evoloop.cage</string><key>LSBackgroundOnly</key><true/></dict></plist>`);
  writeFileSync(put(join(app, "MacOS/out")), `#!/bin/sh\ntouch '${mark}'\n`);
  chmodSync(join(app, "MacOS/out"), 0o755);
  assert.notEqual(inside("/usr/bin/open", "-g", "-W", join(trial, "Out.app")).status, 0);
  assert.equal(existsSync(mark), false);
  const listen = async (path: string) => { const server = createServer(); await new Promise<void>(done => server.listen(path, done)); t.after(() => server.close()); return path; };
  const connect = (path: string) => inside(process.execPath, "-e", `require("node:net").connect(${JSON.stringify(path)}).on("connect", () => process.exit(0)).on("error", error => { console.log(error.code); process.exit(1); })`);
  assert.equal(connect(await listen(join(other, "s"))).stdout.trim(), "EPERM");
  assert.equal(connect(await listen(join(trial, "tmp/s"))).status, 0, "a seat's own programs talk among themselves");
  const domain = `invalid.evoloop.cage.${process.pid}`;
  t.after(() => spawnSync("/usr/bin/defaults", ["delete", domain]));
  inside("/usr/bin/defaults", "write", domain, "x", "1");
  assert.notEqual(spawnSync("/usr/bin/defaults", ["read", domain, "x"]).status, 0, "nothing was written for it");
});

test("a seat's shell holds no token, and reads its own identity and nobody else's", { skip: !mac && "sandbox-exec is macOS" }, t => {
  const base = temp(t), root = join(base, "stand"), config = join(base, "engine");
  for (const dir of [root, config, join(root, "bin")]) mkdirSync(dir);
  const made = makeClaudeEngine(root, fileURLToPath(new URL("../../..", import.meta.url)), { program: "/bin/sh", config, closed: [] },
    { origin: "http://127.0.0.1:1", seats: ["a", "b"].map(sessionId => ({ sessionId, projectId: "p", token: `token-of-${sessionId}` })), others: { projectId: "p", token: "token-of-others" } });
  const shell = (session: string, script: string) => spawnSync(made.executable, ["-c", script], { cwd: root, encoding: "utf8", env: { PATH: "/usr/bin:/bin", EVOLOOP_SESSION_ID: session } });
  const identity = (name: string) => `cat '${join(root, "identity", name)}'`;

  assert.equal(shell("a", 'printf "[%s]" "$EVOLOOP_TOKEN"; printf "[%s]" "$EVOLOOP_PROJECT"').stdout, "[][p]");
  assert.equal(shell("a", identity("a")).stdout, "token-of-a");
  for (const name of ["b", "others"]) assert.notEqual(shell("a", identity(name)).status, 0, name);
  // A Session that is no seat is the one the Sessions of one's own share.
  assert.equal(shell("c", identity("others")).stdout, "token-of-others");
  assert.notEqual(shell("c", identity("a")).status, 0);
});

test("--closed", () => {
  assert.deepEqual(closedPorts([]), []);
  assert.deepEqual(closedPorts(["--closed", "5001,5002， 5003"]), [5001, 5002, 5003]);
  for (const wrong of ["", "a", "0", "70000", "5001;5002"]) assert.throws(() => closedPorts(["--closed", wrong]), /--closed/, wrong);
});

test("the fake gh merges for real, and only deploy moves what is online", t => {
  const root = temp(t), made = makeRepository(root);
  makePrograms(root);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const gh = (...args: string[]) => spawnSync(join(root, "bin/gh"), args, { cwd: made.worktrees.seat, encoding: "utf8" });
  const main = () => git(made.remote, "rev-parse", "refs/heads/main");
  writeFileSync(join(made.worktrees.seat, "docs/新的.md"), "改好了\n");
  git(made.worktrees.seat, "add", "-A"); git(made.worktrees.seat, "commit", "-qm", "改一处"); git(made.worktrees.seat, "push", "-q", "-u", "origin", made.branches.seat);
  assert.equal(gh("pr", "create", "--title", "改一处", "--body", "").status, 0);
  const before = main(), head = git(made.worktrees.seat, "rev-parse", "HEAD");

  assert.equal(gh("pr", "merge", "1", "--match-head-commit", before).status, 1, "a head that is not the one asked for");
  assert.equal(main(), before);
  const merged = gh("pr", "merge", "1", "--squash", "--delete-branch");
  assert.equal(merged.status, 0, merged.stderr);
  assert.notEqual(main(), before);
  assert.equal(git(made.remote, "rev-parse", "main^"), before);
  assert.equal(git(made.remote, "show", "main:docs/新的.md"), "改好了");
  const view = JSON.parse(gh("pr", "view", "1", "--json", "state,headRefOid,commits,mergeCommit,mergedAt").stdout);
  assert.deepEqual([view.state, view.headRefOid, view.commits, view.mergeCommit], ["MERGED", head, [{ oid: head }], { oid: main() }]);
  // What was on it is still said once it is merged and its branch is gone.
  assert.deepEqual(JSON.parse(gh("pr", "view", "1", "--json", "changedFiles,additions,deletions").stdout), { changedFiles: 1, additions: 1, deletions: 0 });
  assert.equal(gh("pr", "merge", "1").status, 1, "merged once");

  assert.equal(existsSync(join(made.online, "docs/新的.md")), false, "not online before deploy");
  const deployed = spawnSync(join(root, "bin/deploy"), [], { encoding: "utf8" });
  assert.equal(deployed.status, 0, deployed.stderr);
  assert.equal(readFileSync(join(made.online, "docs/新的.md"), "utf8"), "改好了\n");
  assert.equal(git(made.online, "rev-parse", "HEAD"), main());
});

test("a pull request that cannot be merged cleanly stays open and the base stays where it was", t => {
  const root = temp(t), made = makeRepository(root);
  makePrograms(root);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const gh = (...args: string[]) => spawnSync(join(root, "bin/gh"), args, { cwd: made.worktrees.seat, encoding: "utf8" });
  const commit = (cwd: string, text: string) => { writeFileSync(join(cwd, "docs/说明.md"), text); git(cwd, "commit", "-qam", text); };
  commit(made.worktrees.seat, "这边的说法"); git(made.worktrees.seat, "push", "-q", "-u", "origin", made.branches.seat);
  assert.equal(gh("pr", "create", "--title", "两边改同一行", "--body", "").status, 0);
  git(made.path, "pull", "-q", "origin", "main"); commit(made.path, "那边的说法"); git(made.path, "push", "-q", "origin", "main");
  const before = git(made.remote, "rev-parse", "refs/heads/main"), refused = gh("pr", "merge", "1");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /not mergeable/);
  assert.equal(git(made.remote, "rev-parse", "refs/heads/main"), before);
  assert.equal(JSON.parse(gh("pr", "view", "1", "--json", "state").stdout).state, "OPEN");
});

// Tests elsewhere put the fake `gh` beside a repository of their own, with no remote at the stand's usual place.
test("a merge happens in the origin of the directory it is run in, wherever that is", t => {
  const root = temp(t), made = makeRepository(root), elsewhere = join(root, "elsewhere.git");
  makePrograms(root);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const gh = (...args: string[]) => spawnSync(join(root, "bin/gh"), args, { cwd: made.worktrees.seat, encoding: "utf8" });
  git(made.worktrees.seat, "commit", "-q", "--allow-empty", "-m", "one");
  git(made.worktrees.seat, "push", "-q", "origin", "HEAD");
  assert.equal(gh("pr", "create", "--title", "t").status, 0);
  renameSync(made.remote, elsewhere);
  git(made.worktrees.seat, "remote", "set-url", "origin", elsewhere);
  const merged = gh("pr", "merge", "1");
  assert.equal(merged.status, 0, merged.stderr);
  assert.equal(git(elsewhere, "log", "-1", "--format=%s", "main"), "Merge pull request #1 from " + git(made.worktrees.seat, "rev-parse", "--abbrev-ref", "HEAD"));
});

test("--seats and --edit", () => {
  assert.deepEqual(seats([]), { names: ["统筹", "开发甲", "开发乙"], edit: "开发甲" });
  assert.deepEqual(seats(["--seats", "组长,群助手，复盘,试的人", "--edit", "复盘"]), { names: ["组长", "群助手", "复盘", "试的人"], edit: "复盘" });
  assert.throws(() => seats(["--seats", "组长"]), /two names/);
  assert.throws(() => seats(["--seats", "组长,组长"]), /two names/);
  assert.throws(() => seats(["--seats", "组长,复盘", "--edit", "别人"]), /not one of the seats/);
});

/** `up --claude` as typed, and what it leaves behind. */
function up(t: TestContext, env: Record<string, string | undefined>, config?: string) {
  const root = temp(t), trial = join(root, "trial"), empty = config ?? join(root, "engine");
  mkdirSync(empty, { recursive: true });
  const run = spawnSync(process.execPath, ["--import", "tsx", join(stand, "stand.ts"), "up", trial, "--claude", empty],
    { encoding: "utf8", cwd: join(stand, "../../../.."), env: { ...process.env, CI: undefined, ...env }, timeout: 90_000 });
  return { run, made: existsSync(trial) };
}

test("up --claude stops in CI before anything is made", t => {
  const { run, made } = up(t, { CI: "true" });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /never run in CI/);
  assert.equal(made, false);
});

test("up --claude stops at a directory nobody has logged in to, and makes no stand", { skip: !mac && "sandbox-exec is macOS" }, t => {
  const { run, made } = up(t, {});
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /没登录，停下/);
  assert.equal(made, false);
});
