// A pull request that only took the main line in was tried already (docs/architecture/own-sessions.md §7). Real repositories, no database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { onlyMainAdded } from "../src/own-sessions/git.js";

const directory = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-only-main-")));
after(() => rmSync(directory, { recursive: true, force: true }));
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env }).trim();
const origin = join(directory, "origin.git"), work = join(directory, "work"), service = join(directory, "service");
git(directory, "init", "--bare", "--initial-branch=main", "origin.git");
git(directory, "clone", origin, "work");
const commit = (file: string, text: string) => { writeFileSync(join(work, file), text); git(work, "add", "-A"); git(work, "commit", "-m", `${file} ${text}`); return git(work, "rev-parse", "HEAD"); };
commit("a", "1\n2\n3\n"); git(work, "push", "origin", "main");
// The repository the service reads: it was cloned before any of what follows was pushed.
git(directory, "clone", origin, "service");
git(work, "checkout", "-b", "change");
const tried = commit("b", "b");
const main = (file: string, text: string) => { git(work, "checkout", "main"); const sha = commit(file, text); git(work, "push", "origin", "main"); git(work, "checkout", "change"); return sha; };
const push = () => { const sha = git(work, "rev-parse", "HEAD"); git(work, "push", "-f", "origin", "change", "HEAD:refs/pull/7/head"); return sha; };
const at = (sha: string) => git(work, "reset", "--hard", sha);
const only = (from: string, to: string, merged?: string) => onlyMainAdded(service, "main", 7, from, to, merged);

test("the main line merged in, once or more, is nothing new; anything else is", async () => {
  main("c", "c"); git(work, "merge", "--no-edit", "main");
  const once = push();
  assert.equal(await only(tried, once), true, "read from the remote: the service's repository had neither");
  main("c", "cc"); git(work, "merge", "--no-edit", "main");
  const twice = push();
  assert.equal(await only(tried, twice), true);
  assert.equal(await only(twice, twice), true);

  const more = commit("b", "bb"); push();
  assert.equal(await only(tried, more), false, "a commit of its own");
  assert.equal(await only(twice, tried), false, "back to an older one");

  at(twice); main("d", "d"); git(work, "merge", "--no-commit", "--no-ff", "main"); writeFileSync(join(work, "b"), "smuggled"); git(work, "add", "-A"); git(work, "commit", "-m", "merge");
  assert.equal(await only(twice, push()), false, "something of its own inside the merge");

  at(twice); git(work, "checkout", "-b", "other", "main"); const other = commit("e", "e"); git(work, "checkout", "change"); git(work, "merge", "--no-edit", other);
  assert.equal(await only(twice, push()), false, "another branch than the main line");
});

test("once it was merged, what it brought is on the main line too: it is the main line before that is asked about", async () => {
  const land = (...how: string[]) => { git(work, "checkout", "main"); git(work, "merge", "--no-edit", ...how, "change"); if (how.includes("--squash")) git(work, "commit", "-m", "squashed"); const sha = git(work, "rev-parse", "HEAD"); git(work, "push", "origin", "main"); git(work, "checkout", "change"); return sha; };
  const start = (file: string) => { git(work, "checkout", "-B", "change", "main"); return commit(file, file); };
  const mine = start("f"); git(work, "checkout", "-b", "aside", "main"); const aside = commit("g", "g"); git(work, "checkout", "change"); git(work, "merge", "--no-edit", aside);
  const both = push(), landed = land("--no-ff");
  assert.equal(await only(mine, both, landed), false, "another branch came in with it, and nobody tried that");
  const plain = start("h"); main("i", "i"); git(work, "merge", "--no-edit", "main"); const caught = push();
  assert.equal(await only(plain, caught, land("--no-ff")), true, "only the main line");
  const squashed = start("j"); main("k", "k"); git(work, "merge", "--no-edit", "main"); const up = push();
  assert.equal(await only(squashed, up, land("--squash")), true, "squashed, too");
  assert.equal(await only(squashed, up, "e".repeat(40)), false, "the commit it was merged as is not there");
});

test("a conflict solved by hand, commits written anew and what cannot be read are tried again", async () => {
  at(tried); const mine = commit("a", "mine\n2\n3\n"); main("a", "theirs\n2\n3\n");
  try { git(work, "merge", "--no-edit", "main"); assert.fail("no conflict"); } catch { writeFileSync(join(work, "a"), "both\n2\n3\n"); git(work, "add", "-A"); git(work, "commit", "-m", "merge"); }
  assert.equal(await only(mine, push()), false);
  at(tried); git(work, "commit", "--amend", "-m", "said otherwise");
  assert.equal(await only(tried, push()), false);
  assert.equal(await only(tried, "f".repeat(40)), false);
  assert.equal(await only("--all", tried), false, "not a commit at all");
  assert.equal(await only("main", "main"), false, "a name can stand for another commit a moment later");
  assert.equal(await onlyMainAdded(join(directory, "nothing"), "main", 7, tried, mine), false);
});
