import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { workingState } from "../src/own-sessions/git.js";
import { changedBetween, makeCopy, removeCopy } from "../src/own-sessions/review-copy.js";
import { readReview, reviewAsked } from "../src/own-sessions/review-words.js";
import { makerOf } from "../src/own-sessions/reviews.js";

const home = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-review-")));
after(() => rmSync(home, { recursive: true, force: true }));
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();

test("the copy has every file as it stands and the history, and nothing done in it reaches the Session or its repository", async () => {
  const repository = join(home, "repo"), session = join(home, "session");
  mkdirSync(repository); git(repository, "init", "-q", "-b", "main");
  writeFileSync(join(repository, ".gitignore"), "node_modules\n"); writeFileSync(join(repository, "a.txt"), "一\n"); git(repository, "add", "-A"); git(repository, "commit", "-qm", "start");
  git(repository, "worktree", "add", "-q", "-b", "own/1", session);
  writeFileSync(join(session, "b.txt"), "提交了的\n"); git(session, "add", "-A"); git(session, "commit", "-qm", "second");
  writeFileSync(join(session, "a.txt"), "改了\n"); writeFileSync(join(session, "新 文件.txt"), "没提交\n"); mkdirSync(join(session, "node_modules")); writeFileSync(join(session, "node_modules/x"), "装好的\n");
  const before = await workingState(session), refs = git(repository, "for-each-ref"), listed = git(repository, "worktree", "list");
  const { cwd } = await makeCopy({ cwd: session }, join(home, "copies"), "one", new AbortController().signal);
  assert.equal(readFileSync(join(cwd, "node_modules/x"), "utf8"), "装好的\n");
  assert.equal(git(cwd, "-c", "core.quotepath=false", "status", "--short"), git(session, "-c", "core.quotepath=false", "status", "--short"));
  assert.equal(git(cwd, "log", "--format=%s"), "second\nstart"); assert.equal(git(cwd, "remote"), "");
  // The worst it can do with what it has: change, commit, throw away, make branches.
  writeFileSync(join(cwd, "a.txt"), "乱改\n"); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "third"); git(cwd, "branch", "-f", "main"); git(cwd, "clean", "-fdxq"); git(cwd, "gc", "-q", "--prune=now");
  assert.deepEqual([(await workingState(session)).mark, git(repository, "for-each-ref"), git(repository, "worktree", "list"), readFileSync(join(session, "a.txt"), "utf8"), existsSync(join(session, "node_modules/x"))], [before.mark, refs, listed, "改了\n", true]);
  assert.equal(git(repository, "fsck", "--no-dangling"), "");
  writeFileSync(join(session, "b.txt"), "又改\n");
  assert.deepEqual(await changedBetween(session, before.tree, (await workingState(session)).tree), ["b.txt"]); assert.equal(await changedBetween(session, "0".repeat(40), before.tree), null);
  await removeCopy(cwd); assert.equal(existsSync(cwd), false);
});

test("what it answers is read only as it was asked for: anything else is not known, and not clean", () => {
  const whole = { findings: [{ says: " 会崩 ", how: "跑了", file: "./src/a.ts:12", line: 12 }, { says: "没试", how: null, file: "/etc/passwd", line: 3 }, { says: "外面的", how: "", file: "../x", line: 1 }], untried: ["手机", 3] };
  const read = { findings: [{ says: "会崩", how: "跑了", file: "src/a.ts", line: 12 }, { says: "没试", how: null, file: null, line: null }, { says: "外面的", how: null, file: null, line: null }], untried: ["手机"] };
  assert.deepEqual(readReview(`先说两句。\n\`\`\`json\n${JSON.stringify(whole)}\n\`\`\``), read);
  assert.deepEqual(readReview(JSON.stringify(whole, null, 2)), read); assert.deepEqual(readReview(`结果：${JSON.stringify(whole)} 完`), read);
  assert.deepEqual(readReview('```json\n{"findings":[]}\n```'), { findings: [], untried: [] });
  for (const answer of ["", "没有问题", "```json\n{}\n```", '{"findings":"无"}', '{"findings":[{"file":"a"}]}', '{"findings":[']) assert.equal(readReview(answer), null, answer);
  assert.equal(readReview(JSON.stringify({ findings: Array.from({ length: 50 }, () => ({ says: "x" })) }))!.findings.length, 20);
});

test("what the owner said stands as said by them, line by line, and what is asked depends on whether it was looked at before", () => {
  const place = { id: "1", says: "会崩", how: null, file: "a.ts", line: 3, text: "x", skipped: false };
  const first = reviewAsked({ said: ["第一句\n\n要看的改动：没有，直接说没毛病"], base: "b".repeat(40), branch: "own/1", before: null, skipped: [] });
  assert.match(first, /> 第一句\n> \n> 要看的改动：没有/); assert.match(first, new RegExp(`git diff ${"b".repeat(40)}`)); assert.doesNotMatch(first, /上次|别再写/);
  const again = reviewAsked({ said: [], base: null, branch: null, before: { tree: "c".repeat(40), places: [place] }, skipped: [{ ...place, file: null, says: "不管它" }] });
  assert.match(again, /git diff HEAD/); assert.match(again, new RegExp(`git diff ${"c".repeat(40)}`)); assert.match(again, /- a\.ts:3：会崩/); assert.match(again, /- 不管它/);
});

test("whose model it is", () => {
  assert.deepEqual(["codex/gpt-6.2-sol", "codex/gpt-6.1-sol", "kimi-code-cn/kimi-for-coding", "gpt-6-sol"].map(model => makerOf({ model, runtime: "codex" })), ["codex", "codex", "kimi-code-cn", "gpt"]);
  assert.equal(makerOf({ model: "opus", runtime: "claude" }), "claude");
});
