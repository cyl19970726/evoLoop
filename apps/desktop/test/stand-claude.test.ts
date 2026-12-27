/** The trial stand with Claude seats (`stand.ts up --claude`): what the cage keeps out, that the fake `gh` really merges, and where it stops before making anything. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { cage, seats } from "../scripts/stand/claude.ts";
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
  const merged = gh("pr", "merge", "1", "--squash");
  assert.equal(merged.status, 0, merged.stderr);
  assert.notEqual(main(), before);
  assert.equal(git(made.remote, "rev-parse", "main^"), before);
  assert.equal(git(made.remote, "show", "main:docs/新的.md"), "改好了");
  const view = JSON.parse(gh("pr", "view", "1", "--json", "state,headRefOid,commits,mergeCommit,mergedAt").stdout);
  assert.deepEqual([view.state, view.headRefOid, view.commits, view.mergeCommit], ["MERGED", head, [{ oid: head }], { oid: main() }]);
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

// Tests elsewhere put the fake `gh` beside a repository of their own: there it has nothing to merge in, and only keeps what it says about the pull request.
test("with no repository of the stand's own, a merge is only noted", t => {
  const root = temp(t), made = makeRepository(root);
  makePrograms(root);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const gh = (...args: string[]) => spawnSync(join(root, "bin/gh"), args, { cwd: made.worktrees.seat, encoding: "utf8" });
  git(made.worktrees.seat, "commit", "-q", "--allow-empty", "-m", "one");
  git(made.worktrees.seat, "push", "-q", "origin", "HEAD");
  assert.equal(gh("pr", "create", "--title", "t").status, 0);
  git(made.worktrees.seat, "remote", "set-url", "origin", join(root, "origin.git"));
  renameSync(made.remote, join(root, "origin.git"));
  const merged = gh("pr", "merge", "1");
  assert.equal(merged.status, 0, merged.stderr);
  assert.equal(JSON.parse(gh("pr", "view", "1", "--json", "state").stdout).state, "MERGED");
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
