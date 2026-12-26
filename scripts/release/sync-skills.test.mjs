import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { PROGRAMS, SKILLS_DIR, checkSkillSync, differences, hashTree, processesIn, sessionRunCheck, syncSkills, syncWorkspace, verifySkills } from "./sync-skills.mjs";

const git = (cwd, ...args) => {
  const result = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};
const write = (root, path, text) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text); };
const none = async () => [];

/** A repository with two commits: c1 (skills v1) and c2 (one skill file changed, one added, a business file changed). Returns the paths and both hashes. */
function origin() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "skills-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "origin");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  write(repo, `${SKILLS_DIR}/a/SKILL.md`, "a v1\n"); write(repo, `${SKILLS_DIR}/b/SKILL.md`, "b v1\n"); write(repo, "app.txt", "app v1\n");
  git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "c1");
  const c1 = git(repo, "rev-parse", "HEAD");
  write(repo, `${SKILLS_DIR}/a/SKILL.md`, "a v2\n"); write(repo, `${SKILLS_DIR}/c/SKILL.md`, "c v2\n"); write(repo, "app.txt", "app v2\n");
  git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "c2");
  const c2 = git(repo, "rev-parse", "HEAD");
  return { root, repo, c1, c2 };
}
const clone = (root, repo, name, at) => { const dir = join(root, name); git(root, "clone", "-q", repo, dir); if (at) git(dir, "checkout", "-q", at); return dir; };
const skillHashes = dir => hashTree(join(dir, SKILLS_DIR));

test("S1. a clean idle workspace on main is fast-forwarded, a clean idle one on a detached old commit is checked out: both end with the release's skills, file by file", async () => {
  const { root, repo, c1, c2 } = origin();
  const onMain = clone(root, repo, "on-main"), detached = clone(root, repo, "detached", c1);
  git(onMain, "reset", "-q", "--hard", c1); git(detached, "checkout", "-q", "--detach", c1);
  assert.equal(git(onMain, "branch", "--show-current"), "main");
  const want = await skillHashes(repo);
  const a = await syncWorkspace({ path: onMain, sha: c2, want, lister: none });
  const b = await syncWorkspace({ path: detached, sha: c2, want, lister: none });
  assert.equal(a.result, "updated"); assert.match(a.mode, /main 快进到发布提交/); assert.equal(a.changed, 2, "a changed, c added, b equal: 2 files differ");
  assert.equal(b.result, "updated"); assert.match(b.mode, /游离提交/);
  for (const dir of [onMain, detached]) { assert.deepEqual(differences(want, await skillHashes(dir)), []); assert.equal(git(dir, "rev-parse", "HEAD"), c2); }
  assert.equal(git(onMain, "branch", "--show-current"), "main", "the branch is still main"); assert.equal(git(detached, "branch", "--show-current"), "", "a detached workspace stays detached");
});

test("S2. a workspace with local changes under the skills, or in use, or on a business branch, or not there, is not touched and says why in the stopped window", async t => {
  const { root, repo, c1, c2 } = origin();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stoppedWindow = { waitIdleCompletedAt: "drained", stopCompletedAt: "stopped" };
  const want = await skillHashes(repo);
  const edited = clone(root, repo, "edited", c1); write(edited, `${SKILLS_DIR}/a/SKILL.md`, "my own change\n"); write(edited, `${SKILLS_DIR}/mine/SKILL.md`, "new skill\n");
  const busy = clone(root, repo, "busy", c1);
  const feature = clone(root, repo, "feature", c1); git(feature, "checkout", "-q", "-b", "feat/x"); write(feature, "own.txt", "unmerged work\n"); git(feature, "add", "-A"); git(feature, "commit", "-q", "-m", "own work"); const featureHead = git(feature, "rev-parse", "HEAD");
  const notRepo = join(root, "plain"); mkdirSync(notRepo);
  const before = { edited: await skillHashes(edited), busy: await skillHashes(busy), feature: await skillHashes(feature) };
  const using = async () => [{ pid: 4242, command: "codex", cwd: join(busy, "apps") }];
  const results = {
    edited: await syncWorkspace({ path: edited, sha: c2, want, stoppedWindow, lister: none }),
    busy: await syncWorkspace({ path: busy, sha: c2, want, stoppedWindow, lister: using }),
    feature: await syncWorkspace({ path: feature, sha: c2, want, stoppedWindow, lister: none }),
    missing: await syncWorkspace({ path: join(root, "nowhere"), sha: c2, want, stoppedWindow, lister: none }),
    plain: await syncWorkspace({ path: notRepo, sha: c2, want, stoppedWindow, lister: none }),
  };
  assert.equal(results.edited.result, "unsynced"); assert.match(results.edited.reason, /技能目录有本地改动（\d+ 项.*），未动/);
  assert.equal(results.busy.result, "unsynced"); assert.match(results.busy.reason, /正被使用（codex\[4242\].*未切换/);
  assert.equal(results.feature.result, "unsynced"); assert.match(results.feature.reason, /在业务分支 feat\/x 上，有 1 个提交不在发布提交里（未合并），不切换分支也不移动它/);
  assert.equal(results.missing.reason, "目录不存在"); assert.equal(results.plain.reason, "不是 git 工作区");
  assert.deepEqual(await skillHashes(edited), before.edited, "the local change is still there, byte for byte");
  assert.equal(readFileSync(join(edited, SKILLS_DIR, "a", "SKILL.md"), "utf8"), "my own change\n");
  assert.deepEqual(await skillHashes(busy), before.busy); assert.equal(git(busy, "rev-parse", "HEAD"), c1, "a workspace in use is not switched");
  assert.deepEqual(await skillHashes(feature), before.feature); assert.equal(git(feature, "branch", "--show-current"), "feat/x"); assert.equal(git(feature, "rev-parse", "HEAD"), featureHead);
  const unlisted = await syncWorkspace({ path: busy, sha: c2, want, lister: async () => { throw new Error("no lsof"); } });
  assert.match(unlisted.reason, /无法列出进程工作目录.*未动/, "when processes cannot be listed nothing is assumed idle");
});

test("S3. the summary line and the list: counts of consistent and unsynced, a missing directory does not fail, the second run changes nothing", async () => {
  const { root, repo, c1, c2 } = origin();
  const sourceDir = clone(root, repo, "release-source", c2);
  const idleMain = clone(root, repo, "idle-main", c1), idleDetached = clone(root, repo, "idle-detached", c1); git(idleDetached, "checkout", "-q", "--detach", c1);
  const already = clone(root, repo, "already", c2), edited = clone(root, repo, "edited", c1); write(edited, `${SKILLS_DIR}/b/SKILL.md`, "local\n");
  const workspaces = [idleMain, idleDetached, already, edited, join(root, "gone")];
  const first = await syncSkills({ workspaces, sourceDir, sha: c2, lister: none });
  assert.equal(first.summary, "技能同步：5 个工作区，3 个一致（其中本次更新 2 个），2 个未同步，没同步的要人处理");
  assert.deepEqual(first.unsynced.map(item => [item.path.split("/").pop(), item.reason.slice(0, 9)]), [["edited", "技能目录有本地改动"], ["gone", "目录不存在"]]);
  assert.equal(first.consistent, 3); assert.equal(first.updated.length, 2); assert.equal(first.commit, c2);
  // the same release again: the two updated ones are consistent now, nothing else moves
  const heads = Object.fromEntries(workspaces.slice(0, 4).map(dir => [dir, git(dir, "rev-parse", "HEAD")]));
  const second = await syncSkills({ workspaces, sourceDir, sha: c2, lister: none });
  assert.equal(second.summary, "技能同步：5 个工作区，3 个一致（其中本次更新 0 个），2 个未同步，没同步的要人处理");
  assert.deepEqual(second.updated, []);
  for (const dir of workspaces.slice(0, 4)) assert.equal(git(dir, "rev-parse", "HEAD"), heads[dir], `${dir} did not move`);
  assert.equal(git(edited, "status", "--porcelain", "--", SKILLS_DIR), "M .agents/skills/b/SKILL.md", "the local change is untouched and still the only change");
});

test("S4. a release without skills to compare, and the config check: absolute paths only", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "skills-empty-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const none1 = await syncSkills({ workspaces: [join(root, "x")], sourceDir: root, sha: "a".repeat(40), lister: none });
  assert.match(none1.summary, /没有核对（发布里没有 \.agents\/skills）/); assert.equal(none1.unsynced.length, 0);
  assert.equal(checkSkillSync(undefined), null); assert.equal(checkSkillSync(false), null);
  assert.deepEqual(checkSkillSync({ workspaces: ["/srv/a"] }).workspaces, ["/srv/a"]);
  assert.throws(() => checkSkillSync({ workspaces: ["relative/dir"] }), /list of absolute paths/);
  assert.throws(() => checkSkillSync({ workspaces: "/srv/a" }), /list of absolute paths/);
  assert.throws(() => checkSkillSync({ workspaces: [], baseBranch: "" }), /baseBranch/);
});

test("S5. processes: only those whose working directory is the workspace or inside it count", async () => {
  const lister = async () => [{ pid: 1, command: "a", cwd: "/w/one" }, { pid: 2, command: "b", cwd: "/w/one/sub" }, { pid: 3, command: "c", cwd: "/w/one-other" }, { pid: 4, command: "d", cwd: "/w" }];
  assert.deepEqual((await processesIn("/w/one", { lister })).map(item => item.pid), [1, 2]);
  assert.equal(await processesIn("/w/one", { lister: async () => { throw new Error("x"); } }), null);
});

test("S6. a workspace written through a symlink is still seen as in use: the process list is compared by real path (the /tmp -> /private/tmp case)", async () => {
  const { root, repo, c1, c2 } = origin();
  const want = await skillHashes(repo);
  const busy = clone(root, repo, "busy-real", c1);
  const link = join(root, "busy-link");
  symlinkSync(busy, link); // the configured path goes through a symlink, the process's working directory is the real one
  // 1. a process list that reports the real path (what lsof does), and a workspace configured through the link
  const fake = async () => [{ pid: 7, command: "codex", cwd: join(busy, "apps") }];
  assert.deepEqual((await processesIn(link, { lister: fake })).map(item => item.pid), [7]);
  const viaLink = await syncWorkspace({ path: link, sha: c2, want, lister: fake });
  assert.equal(viaLink.result, "unsynced"); assert.match(viaLink.reason, /正被使用（codex\[7\]/);
  assert.equal(git(busy, "rev-parse", "HEAD"), c1, "not switched");
  // 2. the other direction: a process list that reports the link, a workspace configured by its real path
  assert.deepEqual((await processesIn(busy, { lister: async () => [{ pid: 8, command: "claude", cwd: link }] })).map(item => item.pid), [8]);
  // 3. a real process and the default lsof lister, a workspace configured through the link
  const child = spawn("sleep", ["30"], { cwd: busy, stdio: "ignore" });
  try {
    await new Promise(done => setTimeout(done, 300));
    const real = await syncWorkspace({ path: link, sha: c2, want });
    assert.equal(real.result, "unsynced", "a live process in the workspace is found through the link"); assert.match(real.reason, /正被使用（sleep\[\d+\]/);
    assert.equal(git(busy, "rev-parse", "HEAD"), c1);
  } finally { child.kill(); }
  // a directory that is only similarly named is not inside it
  assert.deepEqual(await processesIn(busy, { lister: async () => [{ pid: 9, command: "x", cwd: `${busy}-other` }] }), []);
});

test("S7. a clean idle workspace on a business branch already merged into the release (0 ahead) is checked out detached at the release commit, the branch is kept, the record says from which branch", async () => {
  const { root, repo, c1, c2 } = origin();
  const want = await skillHashes(repo);
  const merged = clone(root, repo, "merged", c1); git(merged, "checkout", "-q", "-b", "feat/done");
  const result = await syncWorkspace({ path: merged, sha: c2, want, lister: none, runActive: async () => null });
  assert.equal(result.result, "updated"); assert.equal(result.fromBranch, "feat/done"); assert.match(result.mode, /从已合并分支 feat\/done 切到发布提交/);
  assert.equal(git(merged, "rev-parse", "HEAD"), c2); assert.equal(git(merged, "branch", "--show-current"), "", "detached now");
  assert.equal(git(merged, "rev-parse", "feat/done"), c1, "the branch itself is not moved or deleted");
  assert.deepEqual(differences(want, await skillHashes(merged)), []);
  // through syncSkills: the list for the release record carries the branch, the count says updated
  const again = clone(root, repo, "merged2", c1); git(again, "checkout", "-q", "-b", "feat/old");
  const all = await syncSkills({ workspaces: [again], sourceDir: repo, sha: c2, lister: none, runActive: async () => false });
  assert.equal(all.updated[0].fromBranch, "feat/old"); assert.match(all.summary, /1 个一致（其中本次更新 1 个），0 个未同步/);
});

test("S8. a merged branch is still left alone when it has commits ahead, a changed work tree (tracked or untracked, outside the skills too), a process in it, or a Session with a Run in progress; the reason names which", async () => {
  const { root, repo, c1, c2 } = origin();
  const want = await skillHashes(repo);
  const branchAt = name => { const dir = clone(root, repo, name, c1); git(dir, "checkout", "-q", "-b", `feat/${name}`); return dir; };
  const ahead = branchAt("ahead"); write(ahead, "own.txt", "x\n"); git(ahead, "add", "-A"); git(ahead, "commit", "-q", "-m", "own");
  const tracked = branchAt("tracked"); write(tracked, "app.txt", "edited\n");
  const untracked = branchAt("untracked"); write(untracked, "notes.txt", "scratch\n");
  const process_ = branchAt("process");
  const running = branchAt("running");
  const heads = Object.fromEntries([ahead, tracked, untracked, process_, running].map(dir => [dir, git(dir, "rev-parse", "HEAD")]));
  const r = {
    ahead: await syncWorkspace({ path: ahead, sha: c2, want, lister: none }),
    tracked: await syncWorkspace({ path: tracked, sha: c2, want, lister: none }),
    untracked: await syncWorkspace({ path: untracked, sha: c2, want, lister: none }),
    process: await syncWorkspace({ path: process_, sha: c2, want, lister: async () => [{ pid: 55, command: "claude", cwd: process_ }] }),
    running: await syncWorkspace({ path: running, sha: c2, want, lister: none, runActive: async () => "Run 199e7f08" }),
  };
  for (const [name, item] of Object.entries(r)) assert.equal(item.result, "unsynced", name);
  assert.match(r.ahead.reason, /有 1 个提交不在发布提交里（未合并）/);
  assert.match(r.tracked.reason, /分支 feat\/tracked 已合并，但工作树有改动（1 项，如 M app\.txt），未动/);
  assert.match(r.untracked.reason, /分支 feat\/untracked 已合并，但工作树有改动（1 项，如 \?\? notes\.txt）/);
  assert.match(r.process.reason, /正被使用（claude\[55\]/);
  assert.match(r.running.reason, /它的 Session 有进行中的 Run（Run 199e7f08），未切换/);
  for (const dir of Object.keys(heads)) { assert.equal(git(dir, "rev-parse", "HEAD"), heads[dir], `${dir} did not move`); assert.match(git(dir, "branch", "--show-current"), /^feat\//, `${dir} is still on its branch`); }
  assert.equal(readFileSync(join(tracked, "app.txt"), "utf8"), "edited\n", "the change is still there");
  const unknown = await syncWorkspace({ path: running, sha: c2, want, lister: none, runActive: async () => { throw new Error("service down"); } });
  assert.match(unknown.reason, /无法确认它的 Session 有没有进行中的 Run（service down），未动/);
});

test("S9. no process in the workspace but a Session there is busy: read from the coordinator (list sessions + work board), the merged branch stays; idle switches; no source or an unreadable one leaves it", async () => {
  const { root, repo, c1, c2 } = origin();
  const want = await skillHashes(repo);
  const dir = (name) => { const d = clone(root, repo, name, c1); git(d, "checkout", "-q", "-b", `feat/${name}`); return d; };
  const busy = dir("busy"), idle = dir("idle"), noSource = dir("nosource"), unreadable = dir("unreadable");
  // what the CLI would print: the sessions with their cwd, and the board with what each is doing now
  const sessions = [{ id: "aaaaaaaa-1", cwd: busy, state: "ready" }, { id: "bbbbbbbb-2", cwd: idle, state: "ready" }, { id: "cccccccc-3", cwd: idle, state: "closed" }];
  const board = { sessions: [{ sessionId: "aaaaaaaa-1", state: "ready", current: { kind: "run", id: "e35174d8-76cb", taskTitle: "缺陷：技能同步" } }, { sessionId: "bbbbbbbb-2", state: "ready", current: null }] };
  const calls = [];
  const exec = async (...argv) => { calls.push(argv.join(" ")); return JSON.stringify(argv.includes("sessions") ? sessions : board); };
  const check = sessionRunCheck({ cli: "/x/evoloop", project: "P", exec });
  // no lsof process is listed anywhere: only the coordinator says the first one is busy
  const a = await syncWorkspace({ path: busy, sha: c2, want, lister: none, runActive: check });
  assert.equal(a.result, "unsynced"); assert.match(a.reason, /它的 Session 有进行中的 Run（Run e35174d8 · 缺陷：技能同步），未切换/);
  assert.equal(git(busy, "rev-parse", "HEAD"), c1); assert.equal(git(busy, "branch", "--show-current"), "feat/busy");
  const b = await syncWorkspace({ path: idle, sha: c2, want, lister: none, runActive: check });
  assert.equal(b.result, "updated"); assert.equal(b.fromBranch, "feat/idle"); assert.equal(git(idle, "rev-parse", "HEAD"), c2);
  assert.ok(calls.every(call => call.startsWith("/x/evoloop ") && call.endsWith("--project P")) && calls.some(call => call.includes("list sessions")) && calls.some(call => call.includes("work board")), "only read commands are run");
  // a Session that is being closed or in another state counts as in use; a message Turn counts like a Run
  const turn = sessionRunCheck({ cli: "/x/evoloop", project: "P", exec: async (...argv) => JSON.stringify(argv.includes("sessions") ? [{ id: "d", cwd: busy, state: "ready" }] : { sessions: [{ sessionId: "d", state: "ready", current: { kind: "message", id: "1b40b31a-0000" } }] }) });
  assert.match(await turn(busy), /消息轮次 1b40b31a/);
  const closing = sessionRunCheck({ cli: "/x/evoloop", project: "P", exec: async (...argv) => JSON.stringify(argv.includes("sessions") ? [{ id: "d", cwd: busy, state: "closing" }] : { sessions: [{ sessionId: "d", state: "closing", current: null }] }) });
  assert.match(await closing(busy), /状态 closing/);
  // no source configured: a business branch is not switched; the reason says what is missing
  const c = await syncWorkspace({ path: noSource, sha: c2, want, lister: none });
  assert.equal(c.result, "unsynced"); assert.match(c.reason, /没有配置能读出 Session 进行中 Run 的来源（skillSync\.sessions），不能确认没有在使用，未切换/);
  assert.equal(git(noSource, "rev-parse", "HEAD"), c1);
  // the source cannot be read (service down, bad answer): cannot confirm, untouched
  for (const exec2 of [async () => { throw new Error("connect ECONNREFUSED"); }, async () => "not json", async () => JSON.stringify({ sessions: "x" })]) {
    const d = await syncWorkspace({ path: unreadable, sha: c2, want, lister: none, runActive: sessionRunCheck({ cli: "/x/evoloop", project: "P", exec: exec2 }) });
    assert.equal(d.result, "unsynced"); assert.match(d.reason, /无法确认它的 Session 有没有进行中的 Run/);
    assert.equal(git(unreadable, "rev-parse", "HEAD"), c1);
  }
  assert.deepEqual(checkSkillSync({ workspaces: ["/srv/a"], sessions: { cli: "/x/evoloop", project: "P" } }).sessions, { cli: "/x/evoloop", project: "P" });
  assert.throws(() => checkSkillSync({ workspaces: [], sessions: { cli: "evoloop", project: "P" } }), /skillSync\.sessions/);
});

test("S10. the default reader runs the real CLI executable with read-only commands (a fake `evoloop` script), and the release config accepts skillSync.sessions", async () => {
  const { root, repo, c1, c2 } = origin();
  const want = await skillHashes(repo);
  const busy = clone(root, repo, "cli-busy", c1); git(busy, "checkout", "-q", "-b", "feat/cli-busy");
  const cli = join(root, "evoloop");
  writeFileSync(cli, `#!/bin/sh
echo "$@" >> "${root}/cli.log"
case "$1 $2" in
  "list sessions") echo '[{"id":"s1","cwd":"${busy}","state":"ready"}]' ;;
  "work board") echo '{"sessions":[{"sessionId":"s1","state":"ready","current":{"kind":"run","id":"abcdef12-0000","taskTitle":"T"}}]}' ;;
  *) echo bad >&2; exit 1 ;;
esac
`); chmodSync(cli, 0o755);
  const result = await syncWorkspace({ path: busy, sha: c2, want, lister: none, runActive: sessionRunCheck({ cli, project: "P" }) });
  assert.equal(result.result, "unsynced"); assert.match(result.reason, /进行中的 Run（Run abcdef12 · T）/);
  assert.equal(git(busy, "rev-parse", "HEAD"), c1);
  const log = readFileSync(join(root, "cli.log"), "utf8").trim().split("\n").sort();
  assert.deepEqual(log, ["list sessions --project P", "work board --project P"]);
  // a CLI that fails: cannot confirm
  writeFileSync(cli, "#!/bin/sh\nexit 1\n");
  const failed = await syncWorkspace({ path: busy, sha: c2, want, lister: none, runActive: sessionRunCheck({ cli, project: "P" }) });
  assert.match(failed.reason, /无法确认它的 Session 有没有进行中的 Run/);
});

test("stopped window permits a clean merged branch and protects main and detached trees whose tracked files were edited; scratch files never block", async t => {
  const { root, repo, c1, c2 } = origin();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const merged = clone(root, repo, "merged", c1);
  git(merged, "checkout", "-qb", "done");
  const main = clone(root, repo, "main");
  git(main, "reset", "--hard", c1);
  const detached = clone(root, repo, "detached", c1);
  for (const path of [main, detached]) write(path, "app.txt", "local edit\n");
  // The 12-20 release left five live workspaces stale only for files like these: an agent's scratch output, never tracked.
  const scratchMain = clone(root, repo, "scratch-main"); git(scratchMain, "reset", "-q", "--hard", c1);
  const scratchDetached = clone(root, repo, "scratch-detached", c1);
  for (const path of [scratchMain, scratchDetached]) write(path, ".qa-111/alldocs.json", "{}");
  const result = await syncSkills({ sourceDir: repo, sha: c2, workspaces: [merged, main, detached, scratchMain, scratchDetached], lister: none,
    stoppedWindow: { waitIdleCompletedAt: "drained", stopCompletedAt: "stopped" },
    runActive: () => { throw new Error("coordinator is stopped"); } });
  assert.deepEqual(result.workspaces.map(({ from, to }) => [from, to]), [[c1, c2], [c1, c1], [c1, c1], [c1, c2], [c1, c2]]);
  assert.equal(result.updated[0].fromBranch, "done");
  assert.equal(result.failed, true);
  for (const row of result.unsynced) {
    assert.match(row.reason, /已跟踪的文件有改动/);
    assert.equal(readFileSync(join(row.path, "app.txt"), "utf8"), "local edit\n");
  }
  for (const path of [scratchMain, scratchDetached]) assert.equal(readFileSync(join(path, ".qa-111/alldocs.json"), "utf8"), "{}", "the scratch file stays");
});

test("files only the workspace has under its skills are never deleted, and leave it out of step until a person removes them", async t => {
  const { root, repo, c1, c2 } = origin();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const old = clone(root, repo, "old", c1), fresh = clone(root, repo, "fresh", c2);
  for (const path of [old, fresh]) write(path, `${SKILLS_DIR}/retired/SKILL.md`, "an old skill nobody tracks\n");
  const result = await syncSkills({ sourceDir: repo, sha: c2, workspaces: [old, fresh], lister: none,
    stoppedWindow: { waitIdleCompletedAt: "drained", stopCompletedAt: "stopped" } });
  assert.deepEqual(result.workspaces.map(row => row.result), ["unsynced", "unsynced"]);
  assert.equal(result.failed, true);
  assert.match(result.unsynced[0].reason, /发布里没有的文件（如 retired\/SKILL.md），席位会把它当技能读到/);
  assert.deepEqual(result.leftovers.map(row => [row.path, row.files]), [[old, ["retired/SKILL.md"]], [fresh, ["retired/SKILL.md"]]]);
  assert.match(result.summary, /2 个工作区有发布里没有的技能文件（已列出，未删除）/);
  for (const path of [old, fresh]) assert.equal(readFileSync(join(path, SKILLS_DIR, "retired/SKILL.md"), "utf8"), "an old skill nobody tracks\n");
  assert.equal(readFileSync(join(old, SKILLS_DIR, "a/SKILL.md"), "utf8"), "a v2\n", "the release's own files are still brought up to date");
  assert.deepEqual(differences(await skillHashes(repo), await skillHashes(old)), []);
  const verified = await verifySkills({ sourceDir: repo, sha: c2, workspaces: [old] });
  assert.equal(verified.failed, true);
  assert.deepEqual(verified.workspaces[0].extraFiles, ["retired/SKILL.md"]);
  // Once a person removes it, the workspace is in step.
  rmSync(join(old, SKILLS_DIR, "retired"), { recursive: true, force: true });
  assert.equal((await verifySkills({ sourceDir: repo, sha: c2, workspaces: [old] })).failed, false);
});

test("a program that a skill runs out of the workspace is compared and brought up to date too: only the release's own files of it, and never over someone's changes", async t => {
  const { root, repo } = origin(), [program] = PROGRAMS, main = `${program}/bin/main.mjs`;
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(repo, main, "v1\n"); git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "c3"); const c3 = git(repo, "rev-parse", "HEAD");
  // The next release changes nothing but the program.
  write(repo, main, "v2\n"); git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "c4"); const c4 = git(repo, "rev-parse", "HEAD");
  const idle = clone(root, repo, "idle", c3), edited = clone(root, repo, "edited", c3); write(edited, main, "my own\n");
  // What using a program leaves beside it, in the workspace and where the release was built.
  for (const dir of [idle, repo]) write(dir, `${program}/examples/one/.canvas/view.json`, dir);
  const workspaces = [idle, edited], before = await verifySkills({ workspaces, sourceDir: repo, sha: c4 });
  assert.deepEqual(before.workspaces.map(row => [row.result, row.differentFiles, row.extraFiles]), [["different", [main], undefined], ["different", [main], undefined]], "an old program is not called consistent");
  const synced = await syncSkills({ workspaces, sourceDir: repo, sha: c4, lister: none, stoppedWindow: { waitIdleCompletedAt: "drained", stopCompletedAt: "stopped" } });
  assert.deepEqual(synced.workspaces.map(row => row.result), ["updated", "unsynced"]);
  assert.equal(readFileSync(join(idle, main), "utf8"), "v2\n"); assert.equal(git(idle, "rev-parse", "HEAD"), c4);
  assert.ok(readFileSync(join(idle, `${program}/examples/one/.canvas/view.json`)), "what was left beside it stays");
  assert.match(synced.workspaces[1].reason, /^技能目录或它直接跑的程序有本地改动（1 项，如 M apps\/canvas\/bin\/main\.mjs）/); assert.equal(readFileSync(join(edited, main), "utf8"), "my own\n");
  assert.deepEqual((await verifySkills({ workspaces: [idle], sourceDir: repo, sha: c4 })).workspaces[0], { path: idle, result: "consistent", differentFiles: [] });
  // Back to a release from before there was such a program: only the skills count.
  git(repo, "checkout", "-q", c3); git(repo, "rm", "-q", "-r", program); git(repo, "commit", "-q", "-m", "without");
  assert.equal((await verifySkills({ workspaces: [idle], sourceDir: repo, sha: c3 })).failed, false);
});
