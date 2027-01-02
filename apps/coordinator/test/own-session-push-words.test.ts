// Why no pull request was made when the remote is not at the local head (apps/coordinator/src/own-sessions/git.ts `pullRequestFacts`):
// three different things, told apart. The remote here is a bare repository on disk; nothing goes over a network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { goesPast, pullRequestFacts, workingState } from "../src/own-sessions/git.js";
import { leftBeside, problemNow, pullRequestProblem } from "../src/own-sessions/pull-request-words.js";

const home = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-push-words-")));
after(() => rmSync(home, { recursive: true, force: true }));
const origin = join(home, "origin.git"), app = join(home, "app");
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const commit = (words: string) => { writeFileSync(join(app, "money.js"), `${words}\n`); git(app, "add", "-A"); git(app, "commit", "-q", "-m", words); };

test("not pushed: whether GitHub has the branch at all, has an older one, or could not be asked", async () => {
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, app], { stdio: "ignore" });
  git(app, "config", "user.name", "试验"); git(app, "config", "user.email", "test@example.test");
  git(app, "checkout", "-q", "-b", "work/money");
  commit("第一版");
  const said = async () => { const facts = await pullRequestFacts(app, "work/money"); assert.equal(facts.pushed, null, "nothing here got there"); return facts.missing; };
  assert.equal(await said(), "推送没成功，GitHub 上还没有这条分支。");
  git(app, "push", "-q", "origin", "work/money");
  writeFileSync(join(app, "money.js"), "没提交\n");
  assert.equal(await said(), "还有没提交的改动。");
  commit("第二版");
  assert.equal(await said(), "推送没成功，GitHub 上还是旧的一版。");
  // Somebody else pushed to the branch meanwhile: what is there is not an older one of ours.
  const other = join(home, "other");
  execFileSync("git", ["clone", "-q", "-b", "work/money", origin, other], { stdio: "ignore" });
  git(other, "-c", "user.name=别人", "-c", "user.email=other@example.test", "commit", "-q", "--allow-empty", "-m", "别人的提交");
  git(other, "push", "-q", "origin", "work/money");
  const theirs = "推送没成功，GitHub 上有本地没有的改动。再试一次，它会先合进来。";
  assert.equal(await said(), theirs);
  // The same once it has been fetched and is here to be compared with.
  git(app, "fetch", "-q", "origin");
  assert.equal(await said(), theirs);
  git(app, "remote", "set-url", "origin", join(home, "nowhere.git"));
  assert.equal(await said(), "仓库的远端不是 GitHub 上的仓库。");
  assert.equal((await pullRequestFacts(app, "work/money")).known, true, "there can be no pull request there, so there is nothing to wait for");
});

test("what was written then, said of the working directory as it is now", async () => {
  const remote = join(home, "second.git"), cwd = join(home, "second"), write = (text: string, file = "money.js") => writeFileSync(join(cwd, file), `${text}\n`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]); execFileSync("git", ["clone", "-q", remote, cwd], { stdio: "ignore" });
  git(cwd, "config", "user.name", "试验"); git(cwd, "config", "user.email", "test@example.test"); git(cwd, "checkout", "-q", "-b", "work");
  const save = () => { git(cwd, "add", "-A"); git(cwd, "commit", "-q", "-m", "改"); };
  write("第一版"); save(); git(cwd, "push", "-q", "origin", "work");
  const now = async (problem: string | null) => { const { changes, names } = await workingState(cwd); return problemNow(problem, { cwd, branch: "work", files: changes.files, names }); };
  const closed = "推上去了，但 PR 可能已经关了或者合了。", unread = "推上去了，但查不到 PR，服务那台电脑没登录 GitHub，或者现在连不上。", older = "PR 没更新成：推送没成功，GitHub 上还是旧的一版。";
  // Whatever else is written stays as it is, changed since or not.
  const others = [null, "PR 没更新成：还有没提交的改动。", "PR 没更新成：推送没成功，GitHub 上有本地没有的改动。再试一次，它会先合进来。", "没建成 PR：推送没成功，GitHub 上还是旧的一版。", "结束前工作目录又变了，什么都没删。看过新的改动再结束。"];

  assert.deepEqual([await now(closed), await now(unread)], [closed, unread]);
  write("第二版"); write("多一个", "extra.js");
  assert.equal(await now(closed), "推上去了，但后来又改了 2 个文件，还没推。"); assert.equal(await now(unread), "推上去了，但后来又改了 2 个文件，还没推。");
  // All that is committed got there, so the push went through since: what is there is not the older version.
  assert.equal(await now(older), "推上去了，但后来又改了 2 个文件，还没推。");
  for (const problem of others) assert.equal(await now(problem), problem);
  save(); assert.equal(await now(older), older, "committed and not there");
  write("第三版"); assert.equal(await now(older), "PR 没更新成：GitHub 上还是旧的一版，后来又改了 1 个文件。", "changed on top of a commit that is not there");
  assert.equal(await now(closed), "推上去了，但后来又改了 1 个文件，还没推。");
  git(cwd, "checkout", "-q", "money.js"); assert.equal(await now(older), older);
  for (const problem of [closed, unread]) assert.equal(await now(problem), "推上去了，但后来又有新的提交，还没推。");
  for (const problem of others) assert.equal(await now(problem), problem);
  // Why it did not get there is still so with something changed on top; and gone once it is there.
  const login = "PR 没更新成：推送没成功，会话里没登录 GitHub。"; assert.equal(await now(login), login);
  write("第四版"); assert.equal(await now(login), login); git(cwd, "checkout", "-q", "money.js");
  // An older commit is looked at: that says nothing of the branch.
  git(cwd, "checkout", "-q", "--detach", "HEAD~1"); assert.equal(await now(older), older); git(cwd, "checkout", "-q", "work");
  git(cwd, "push", "-q", "origin", "work"); assert.deepEqual([await now(older), await now(login)], [null, null], "it got there since"); assert.equal(await now(closed), closed);
  for (const problem of others) assert.equal(await now(problem), problem);
  // A clone that follows one branch keeps no trace of what it pushed to another: nobody can say, and nothing is written to say it.
  const single = join(home, "single"); execFileSync("git", ["clone", "-q", "--single-branch", "-b", "work", `file://${remote}`, single], { stdio: "ignore" });
  git(single, "config", "user.name", "试验"); git(single, "config", "user.email", "test@example.test"); git(single, "checkout", "-q", "-b", "other");
  writeFileSync(join(single, "money.js"), "另一条分支\n"); git(single, "commit", "-q", "-a", "-m", "改"); git(single, "push", "-q", "origin", "other");
  const refs = git(single, "for-each-ref"), there = { cwd: single, branch: "other" };
  for (const problem of [closed, unread, older]) assert.equal(await problemNow(problem, { ...there, files: 0, names: [] }), problem);
  assert.equal(await problemNow(older, { ...there, files: 1, names: ["money.js"] }), "PR 没更新成：GitHub 上还是旧的一版，后来又改了 1 个文件。");
  assert.equal(git(single, "for-each-ref"), refs);
});

test("whether a push got there since is told by what was there when it did not", async () => {
  const cwd = join(home, "since"), remote = join(home, "since.git"), add = (words: string) => git(cwd, "commit", "-q", "--allow-empty", "-m", words), at = (rev = "HEAD") => git(cwd, "rev-parse", rev).trim();
  execFileSync("git", ["init", "-q", "--bare", remote]); execFileSync("git", ["init", "-q", "-b", "work", cwd]); git(cwd, "config", "user.name", "试验"); git(cwd, "config", "user.email", "test@example.test"); git(cwd, "remote", "add", "origin", remote);
  const rule = "PR 没更新成：推送没成功，GitHub 不收这次推送，仓库的规矩拦下了。", old = "PR 没更新成：GitHub 上还是旧的一版。", push = () => git(cwd, "push", "-q", "origin", "work"), gone = () => git(remote, "update-ref", "-d", "refs/heads/work");
  const now = (problem = rule, files = 0) => problemNow(problem, { cwd, branch: "work", files, names: [] }), refused = async () => assert.match((await pullRequestFacts(cwd, "work")).missing!, /^推送没成功，/);
  add("一"); push(); add("二"); await refused(); assert.equal(await now(), rule);
  add("三"); assert.equal(await now(), rule, "nothing got there since");
  push(); assert.equal(await now(), null); add("四"); assert.equal(await now(), old, "what was refused is there, and this was not tried");
  assert.equal(await now(old), old); assert.equal(await now("PR 没更新成：推送没成功，没查出原因，GitHub 上还是旧的一版。"), old); assert.equal(await now(rule, 2), "PR 没更新成：GitHub 上还是旧的一版，后来又改了 2 个文件。");
  // Refused again.
  await refused(); assert.equal(await now(), rule); push(); assert.equal(await now(), null);
  // Deleted there: git goes on taking it to be where it was, and that is no push that got there.
  gone(); await refused(); assert.equal(at("refs/remotes/origin/work"), at()); assert.equal(await now(), rule); assert.equal(await now(rule, 1), rule);
  add("五"); assert.equal(await now(), rule); push(); assert.equal(await now(), null);
  // An older one is there: that git hears of it is no push either.
  const first = at("HEAD~4"); git(remote, "update-ref", "refs/heads/work", at("HEAD~3")); await refused(); assert.equal(await now(), rule); git(cwd, "fetch", "-q", "origin", "+refs/heads/work:refs/remotes/origin/work"); assert.equal(await now(), rule);
  // Somebody else's commit is not one of these; and what was refused taken back, all there is is there.
  git(cwd, "update-ref", "refs/remotes/origin/work", git(cwd, "commit-tree", "HEAD^{tree}", "-p", first, "-m", "别人的").trim()); assert.equal(await now(), rule);
  git(cwd, "fetch", "-q", "origin", "+refs/heads/work:refs/remotes/origin/work"); git(cwd, "reset", "-q", "--hard", "refs/remotes/origin/work"); assert.equal(await now(), null);
  assert.equal(git(cwd, "status", "--porcelain"), "", "what is kept of it is in git's own directory");
  // Somebody else's, taken in here, is in the branch and is no push of it.
  add("六"); await refused(); const other = git(cwd, "commit-tree", "HEAD^{tree}", "-p", at("HEAD~1"), "-m", "别人的").trim(); git(cwd, "update-ref", "refs/remotes/origin/work", other); git(cwd, "merge", "-q", "-m", "并", other); assert.equal(await now(), rule);
  // Written anew and pushed so, it is ours all the same.
  git(cwd, "commit", "-q", "--amend", "--allow-empty", "-m", "改写"); git(cwd, "push", "-q", "-f", "origin", "work"); add("七"); assert.equal(await now(), old); git(cwd, "commit", "-q", "--amend", "--allow-empty", "-m", "又改写"); git(cwd, "rebase", "-q", "--onto", "HEAD~2", "HEAD~1"); assert.equal(await now(), old, "nor when it is written anew after that");
  // What stands in that file may be anything, and be of another branch: then it is as without it.
  const file = join(cwd, ".git", "evoloop-not-there.json"), kept = JSON.parse(readFileSync(file, "utf8")) as object;
  for (const text of ["null", "[]", "1", "", "{", '{"branch":"work"}', JSON.stringify({ ...kept, at: "?" }), JSON.stringify({ ...kept, there: 1 }), JSON.stringify({ ...kept, branch: "other" })]) { writeFileSync(file, text); assert.equal(await now(), rule, text); await pullRequestFacts(cwd, "work"); }
});

test("whether there is more here than on the pull request: only what was committed after its commit and that no push took", async () => {
  const cwd = join(home, "past"), remote = join(home, "past.git"), at = (rev = "HEAD") => git(cwd, "rev-parse", rev).trim(), add = (words: string) => git(cwd, "commit", "-q", "--allow-empty", "-m", words);
  execFileSync("git", ["init", "-q", "--bare", remote]); execFileSync("git", ["init", "-q", "-b", "work", cwd]); git(cwd, "config", "user.name", "试验"); git(cwd, "config", "user.email", "test@example.test"); git(cwd, "remote", "add", "origin", remote);
  add("一"); git(cwd, "push", "-q", "origin", "work"); const head = at(), past = (commit = head) => goesPast(cwd, cwd, "work", commit);
  assert.equal(await past(), false); writeFileSync(join(cwd, "a.txt"), "没提交\n"); assert.equal(await past(), false, "not committed is another matter");
  add("二"); assert.equal(await past(), true);
  // Looked at elsewhere it is not known which of the two is meant.
  git(cwd, "checkout", "-q", "--detach", head); assert.equal(await past(), false); git(cwd, "checkout", "-q", "work");
  // Pushed, and GitHub not asked since: what it said is still about the commit before.
  git(cwd, "push", "-q", "origin", "work"); assert.equal(await past(), false); assert.equal(await past(at()), false);
  // Somebody else pushed more, known here or not; or it was written anew.
  add("三"); const other = git(cwd, "commit-tree", "HEAD^{tree}", "-p", head, "-m", "别人的").trim(); assert.equal(await past(other), false); assert.equal(await past("f".repeat(40)), false); assert.equal(await past(at("HEAD~1")), true);
  assert.equal(await goesPast(cwd, cwd, "gone", head), false);
  // Ours got there, and somebody's went on top of it.
  const mine = at(), later = git(cwd, "commit-tree", "HEAD^{tree}", "-p", mine, "-m", "又是别人的").trim(); assert.equal(await past(), true); git(cwd, "update-ref", "refs/remotes/origin/work", later); assert.equal(await past(), false);
});

test("what was left beside a pull request is said as it is now, by a few names that cannot break the line", async () => {
  const cwd = join(home, "beside"); execFileSync("git", ["init", "-q", "-b", "work", cwd]);
  git(cwd, "-c", "user.name=试验", "-c", "user.email=test@example.test", "commit", "-q", "--allow-empty", "-m", "起");
  const was = "PR 开好了，还有 1 个文件没提交：done.log。", now = async () => { const { changes, names } = await workingState(cwd); return problemNow(was, { cwd, branch: "work", files: changes.files, names }); };
  assert.equal(await now(), null, "committed or taken away since");
  for (const name of ["d.txt", "c.txt", "b.txt", "a.txt"]) writeFileSync(join(cwd, name), "x\n");
  assert.equal(await now(), "PR 开好了，还有 4 个文件没提交：a.txt、b.txt、c.txt 等。");
  // All of it is in there only while nothing was committed since that is not.
  const pushed = () => git(cwd, "update-ref", "refs/remotes/origin/work", "refs/heads/work"); pushed(); assert.equal((await now())!.startsWith("PR 开好了"), true);
  git(cwd, "-c", "user.name=试验", "-c", "user.email=test@example.test", "commit", "-q", "--allow-empty", "-m", "又一件");
  assert.equal(await now(), "PR 没更新成：还有没提交的改动。"); pushed(); assert.equal((await now())!.startsWith("PR 开好了"), true);
  assert.equal(leftBeside({ files: 1, names: ["记录\n第二行.log"] }), "PR 开好了，还有 1 个文件没提交：记录 第二行.log。");
  assert.equal(leftBeside({ files: 1, names: [`${"很深/".repeat(60)}done.log`] })!.length < 100, true); assert.match(leftBeside({ files: 1, names: [`${"很深/".repeat(60)}done.log`] })!, /…[^…]*done\.log。$/);
  assert.equal(leftBeside({ files: 0, names: [] }), null);
});

test("how it is written: none was made, one that is open is out of date, or it was pushed and the pull request was not found", () => {
  const missing = "查不到 PR，服务那台电脑没登录 GitHub，或者现在连不上。";
  // GitHub did not answer: that is not that there is none.
  assert.equal(pullRequestProblem({ pushed: "unread", missing, known: false }, false), `还不知道 PR 建没建：${missing}会再查。`);
  assert.equal(pullRequestProblem({ pushed: null, missing: "连不上 GitHub。", known: false }, false), "还不知道 PR 建没建：连不上 GitHub。会再查。");
  assert.equal(pullRequestProblem({ pushed: null, missing: "连不上 GitHub。", known: false }, true), "还不知道 PR 更新没有：连不上 GitHub。会再查。");
  assert.equal(pullRequestProblem({ pushed: "unread", missing, known: false }, true), `推上去了，但${missing}`);
  assert.equal(pullRequestProblem({ pushed: "none", missing: "这条分支还没有开着的 PR。", known: true }, false), "没建成 PR：这条分支还没有开着的 PR。");
  assert.equal(pullRequestProblem({ pushed: "none", missing: "这条分支还没有开着的 PR。", known: true }, true), "推上去了，但 PR 可能已经关了或者合了。");
  assert.equal(pullRequestProblem({ pushed: null, missing: "还有没提交的改动。", known: true }, true), "PR 没更新成：还有没提交的改动。");
});
