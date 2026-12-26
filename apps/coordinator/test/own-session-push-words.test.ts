// Why no pull request was made when the remote is not at the local head (apps/coordinator/src/own-sessions/git.ts `pullRequestFacts`):
// three different things, told apart. The remote here is a bare repository on disk; nothing goes over a network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pullRequestFacts } from "../src/own-sessions/git.js";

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
  assert.equal(await said(), "连不上 GitHub，不知道推上去没有。");
});
