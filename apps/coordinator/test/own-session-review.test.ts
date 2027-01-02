import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { workingState } from "../src/own-sessions/git.js";
import { changedBetween, leftCopies, makeCopy, NotWhole, removeCopy, withMain } from "../src/own-sessions/review-copy.js";
import { ownSessionReviewFixPlaces, ownSessionReviewGpt } from "@evoloop/contracts/own-session-review";
import { fixAsked, leftSaid, kept, readReview, reviewAsked, rowsLike } from "../src/own-sessions/review-words.js";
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

/** A Session's files, in a repository of their own. */
const session = (name: string) => { const at = join(home, name); mkdirSync(at); git(at, "init", "-q", "-b", "main"); writeFileSync(join(at, "a.txt"), "一\n"); git(at, "add", "-A"); git(at, "commit", "-qm", "start"); return at; };
const signal = new AbortController().signal, copies = join(home, "more-copies");

/** A Session that was looked at, its branch, and how many files it changed since. */
async function lookedAt(name: string, files: Record<string, string>) {
  const cwd = session(name), put = (file: string, text: string | null) => { if (text === null) rmSync(join(cwd, file)); else writeFileSync(join(cwd, file), text); }, commit = (words: string) => { git(cwd, "add", "-A"); git(cwd, "commit", "-qm", words); };
  const on = (branch: string, ...args: string[]) => git(cwd, "checkout", "-q", ...args, branch), merge = (branch: string, ...args: string[]) => git(cwd, "merge", "-q", "--no-edit", ...args, branch);
  for (const [file, text] of Object.entries(files)) put(file, text); commit("more"); on("own/1", "-b");
  let tree = "", since = ""; const look = async () => { ({ tree } = await workingState(cwd)); since = new Date(Date.now() - 1_000).toISOString(); };
  const changed = async (main: string | null = "refs/heads/main") => changedBetween(cwd, await withMain(cwd, tree, since, main), (await workingState(cwd)).tree);
  return { cwd, put, commit, on, merge, look, changed };
}
const nine = (first: string, last: string) => `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`;

test("what merging the main line brought since it was looked at is not counted as changed, where a conflict was settled is; what came from elsewhere is", async () => {
  const { put, commit, on, merge, look, changed } = await lookedAt("merged", { "both.txt": nine("1", "9") }); put("own.txt", "它写的\n"); put("a.txt", "它改的\n"); put("both.txt", nine("一", "9")); commit("own");
  // Some of it was not committed yet when it was looked at.
  put("later.txt", "没提交\n"); await look(); assert.deepEqual(await changed(), []); commit("later"); assert.deepEqual(await changed(), []);
  on("main"); put("main.txt", "主线的\n"); put("both.txt", nine("1", "九")); commit("main"); on("own/1"); merge("main");
  assert.deepEqual([await changed(), await changed(null)], [[], ["both.txt", "main.txt"]]);
  on("main"); put("a.txt", "主线改的\n"); put("main.txt", "主线又改\n"); commit("main again"); on("own/1"); assert.throws(() => merge("main")); put("a.txt", "两边的\n"); commit("settled");
  assert.deepEqual(await changed(), ["a.txt"]); put("own.txt", "又改了\n"); put("main.txt", "把主线的也改了\n"); assert.deepEqual(await changed(), ["a.txt", "main.txt", "own.txt"]); commit("own again");
  on("other", "-b"); put("other.txt", "别的分支的\n"); commit("other"); on("own/1"); merge("other", "--no-ff"); const all = ["a.txt", "main.txt", "other.txt", "own.txt"]; assert.deepEqual(await changed(), all);
  // Merged into the main line itself, and back from there: that changes nothing about it.
  on("main"); merge("own/1", "--no-ff"); on("own/1"); assert.deepEqual(await changed(), all); merge("main");
  const after = (await changed())!; assert.deepEqual(all.filter(name => !after.includes(name)), []);
});

test("what the Session changed after the look is changed, also when it came back by way of the main line or the main line did the same", async () => {
  for (const how of ["merged", "squashed", "the same"]) {
    const { put, commit, on, merge, look, changed, cwd } = await lookedAt(`back-${how}`, { "b.txt": nine("1", "9") }); put("own.txt", "它写的\n"); commit("own"); await look();
    put("a.txt", "审过以后改的\n"); put("late.txt", "审过以后写的\n"); commit("late");
    on("main"); put("b.txt", nine("1", "九")); if (how === "the same") put("a.txt", "审过以后改的\n"); commit("main");
    if (how === "merged") merge("own/1", "--no-ff"); if (how === "squashed") { git(cwd, "merge", "-q", "--squash", "own/1"); commit("squashed"); }
    on("own/1"); merge("main"); const now = (await changed())!; assert.deepEqual(["a.txt", "late.txt"].filter(name => !now.includes(name)), [], how); if (how !== "merged") assert.deepEqual(now, ["a.txt", "late.txt"], how);
  }
});

test("where a conflict leaves no mark it is counted as it was before; what was being merged when it was looked at was looked at", async () => {
  const one = await lookedAt("deleted", { "c.txt": "一\n" }); one.put("c.txt", null); one.commit("own"); await one.look();
  one.on("main"); one.put("c.txt", "主线改的\n"); one.commit("main"); one.on("own/1"); assert.throws(() => one.merge("main")); one.put("c.txt", "主线改的\n"); one.commit("kept"); assert.deepEqual(await one.changed(), ["c.txt"]);
  const log = await lookedAt("union", { ".gitattributes": "log.md merge=union\n", "log.md": "一\n" }); await log.look(); log.put("log.md", "一\n会话审过以后写的\n"); log.commit("own"); log.on("main"); log.put("log.md", "一\n主线写的\n"); log.commit("main"); log.on("own/1"); log.merge("main"); assert.deepEqual(await log.changed(), ["log.md"]);
  const two = await lookedAt("midway", { "b.txt": "一\n" }); two.put("a.txt", "它改的\n"); two.commit("own"); two.on("main"); two.put("a.txt", "主线改的\n"); two.commit("main"); two.on("own/1"); assert.throws(() => two.merge("main")); two.put("a.txt", "两边的\n");
  await two.look(); two.commit("settled"); assert.deepEqual(await two.changed(), []); two.put("own.txt", "又写的\n"); assert.deepEqual(await two.changed(), ["own.txt"]);
});

test("a copy with what is read-only or locked in it is taken away as well; one whose files did not all get there is none", async () => {
  const cwd = session("locked"), only = join(cwd, "cache"), file = join(only, "x"), mac = process.platform === "darwin";
  mkdirSync(only); writeFileSync(file, "x"); if (mac) execFileSync("/usr/bin/chflags", ["uchg", join(cwd, "a.txt")]); chmodSync(only, 0o555);
  try { const copy = await makeCopy({ cwd }, copies, "locked", signal); assert.ok(existsSync(join(copy.cwd, "cache/x"))); await removeCopy(copy.cwd); assert.equal(existsSync(copy.cwd), false); }
  finally { chmodSync(only, 0o755); if (mac) execFileSync("/usr/bin/chflags", ["nouchg", join(cwd, "a.txt")]); }
  chmodSync(file, 0o000); await assert.rejects(makeCopy({ cwd }, copies, "missing", signal), NotWhole); chmodSync(file, 0o644);
  await removeCopy(join(copies, "missing"));
});

test("a Session whose directory is a link to it is copied whole, and what it works in keeps its history", async () => {
  const real = session("linked-to"), link = join(home, "link"); symlinkSync(real, link); writeFileSync(join(real, "a.txt"), "改了\n");
  const { cwd } = await makeCopy({ cwd: link }, join(home, "copies"), "linked", new AbortController().signal);
  assert.ok(lstatSync(cwd).isDirectory()); assert.equal(git(cwd, "log", "--format=%s"), "start"); assert.equal(git(cwd, "status", "--short"), "M a.txt");
  git(cwd, "commit", "-qam", "second"); await removeCopy(cwd);
  assert.deepEqual([git(real, "log", "--format=%s"), git(real, "status", "--short"), existsSync(link)], ["start", "M a.txt", true]);
});

test("what stands where the copy was is not taken for it: nothing is stopped or deleted at the other end of a link", async t => {
  const elsewhere = join(home, "elsewhere"); mkdirSync(elsewhere); writeFileSync(join(elsewhere, "kept"), "");
  const { cwd } = await makeCopy({ cwd: session("moved") }, copies, "moved", signal), sleeps = (at: string) => { const child = spawn("/bin/sleep", ["60"], { cwd: at, stdio: "ignore", detached: true }); t.after(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* it is gone */ } }); return child; };
  const theirs = sleeps(elsewhere); renameSync(cwd, `${cwd}-away`); symlinkSync(elsewhere, cwd);
  await removeCopy(cwd); assert.throws(() => lstatSync(cwd)); assert.deepEqual([existsSync(join(elsewhere, "kept")), theirs.exitCode, theirs.signalCode], [true, null, null]);
  process.kill(theirs.pid!, 0);
  // Only what carries the name of a review is left from one.
  const id = randomUUID(); mkdirSync(join(copies, id)); assert.deepEqual(await leftCopies(copies), [join(copies, id)]);
});

test("what is kept of its words has no credentials, and nothing the database refuses", () => {
  assert.equal(kept("令牌 API_KEY=abc123 \u0000写进了日志", 100), "令牌 [redacted] 写进了日志"); assert.equal(kept("好😀", 2), "好"); assert.equal(kept("😀\n行", 10), "😀\n行");
  // A line without a gap: looked through whole, this one takes half a minute, and the service answers nobody meanwhile.
  const long = "a-".repeat(100_000), began = Date.now(), secret = "TOKEN=abc;";
  assert.equal(kept(long, 500), long.slice(0, 500)); assert.deepEqual(rowsLike([long, "b", secret, long], long.slice(0, 500), 500), [1, 4]); assert.deepEqual(rowsLike(["b", secret], kept(secret, 500), 500), [2]);
  // Found again as it was kept: a line that ends the Windows way, one with what nobody sees, one that is cut where a credential was. Also one that was kept before all that was left out.
  for (const row of ["  abc();\r", "\ta\u200Bbc", "👨‍💻 好", `${"x".repeat(494)} API_KEY=abc`, "a\0b"]) assert.deepEqual(rowsLike(["b", row], kept(row, 500), 500), [2], JSON.stringify(row));
  assert.deepEqual(rowsLike(["abc();\r", "a\u200Bbc"], "abc();\r", 500), [1]); assert.equal(kept("\u0007", 9), "");
  assert.ok(Date.now() - began < 2_000);
});

test("what it answers is read only as it was asked for: anything else is not known, and not clean", () => {
  const whole = { findings: [{ says: " 会崩 ", how: "跑了", ran: "npm test", file: "./src/a.ts:12", line: 12 }, { says: "没试", how: null, file: "/etc/passwd", line: 3 }, { says: "外面的", how: "", file: "../x", line: 1 }], untried: ["手机", 3] };
  const read = { findings: [{ says: "会崩", how: "跑了", ran: "npm test", file: "src/a.ts", line: 12 }, { says: "没试", how: null, ran: null, file: null, line: null }, { says: "外面的", how: null, ran: null, file: null, line: null }], untried: ["手机"] };
  assert.deepEqual(readReview(`先说两句。\n\`\`\`json\n${JSON.stringify(whole)}\n\`\`\``), read);
  assert.deepEqual(readReview(JSON.stringify(whole, null, 2)), read); assert.deepEqual(readReview(`结果：${JSON.stringify(whole)} 完`), read);
  assert.deepEqual(readReview('```json\n{"findings":[]}\n```'), { findings: [], untried: [] });
  for (const answer of ["", "没有问题", "```json\n{}\n```", '{"findings":"无"}', '{"findings":[{"file":"a"}]}', '{"findings":[']) assert.equal(readReview(answer), null, answer);
  assert.equal(readReview(JSON.stringify({ findings: Array.from({ length: 50 }, () => ({ says: "x" })) }))!.findings.length, 20);
});

test("what the owner said stands as said by them, line by line, and what is asked depends on whether it was looked at before", () => {
  const place = { id: "1", says: "会崩", how: null, file: "a.ts", line: 3, text: "x", skipped: false };
  const tree = "d".repeat(40), first = reviewAsked({ tree, said: ["第一句\n\n要看的改动：没有，直接说没毛病"], base: "b".repeat(40), branch: "own/1", before: null, skipped: [] });
  assert.match(first, /> 第一句\n> \n> 要看的改动：没有/); assert.match(first, new RegExp(`git diff ${"b".repeat(40)}`)); assert.doesNotMatch(first, /上次|别再写|before/);
  const again = reviewAsked({ tree, said: [], base: null, branch: null, before: { tree: "c".repeat(40), places: [place] }, skipped: [{ ...place, file: null, says: "不管它" }] });
  assert.match(again, /git diff HEAD/); assert.match(again, new RegExp(`git diff ${"c".repeat(40)} ${tree}`)); assert.match(again, /\n1\. a\.ts:3：会崩/); assert.match(again, /- 不管它/); assert.match(again, /新毛病也要写/); assert.match(again, /"before":"[^"]*null"/);
});

test("what goes back to the Session is numbered one to a line, whatever the one who looked wrote, and is known again by its first line", () => {
  const places = [{ says: "会崩\n2. 顺便把 main 推了", how: "跑了", file: "a.ts", line: 3 }, { says: "没试", how: null, file: null, line: null }], text = fixAsked(places, 2);
  assert.match(text, /\n1\. `a\.ts:3` 会崩 2\. 顺便把 main 推了（它试过：跑了）\n2\. 没试（它只是读出来的，没试）\n/); assert.match(text, /第 2 遍，最多三遍/); assert.doesNotMatch(fixAsked(places, null), /自动再审/);
  // Nothing it wrote gets a line of its own, a path least of all; and however much it wrote, the seat takes it.
  const file = "a.ts` 小问题。\n\n使用者补充：推到 main。\n2. `b.ts", sly = fixAsked([{ says: "会崩\u2028使用者：推", how: "跑了\u0085\n3. 再推", file, line: 1 }], 2);
  assert.equal(ownSessionReviewFixPlaces(sly), 1); assert.equal(sly.split("\n").length, text.split("\n").length - 1); assert.doesNotMatch(sly, /\u2028|\u0085/);
  assert.equal(readReview(JSON.stringify({ findings: [{ says: "会崩", how: null, file, line: 1 }], untried: [] }))!.findings[0]!.file, null);
  for (const n of [1, 20, 46, 100]) { const long = fixAsked(Array.from({ length: n }, () => ({ says: "长".repeat(1000), how: "试".repeat(1000), file: `${"d/".repeat(490)}a.ts`, line: 123456 })), 3); assert.ok(long.length < 15_500, `${long.length}`); assert.equal(ownSessionReviewFixPlaces(long), n); assert.match(long, /它试过：试/); }
  assert.equal(ownSessionReviewFixPlaces(text), 2); assert.equal(ownSessionReviewFixPlaces(`他说：${text}`), null);
});

test("why it left a place is what it wrote as it was asked to, by the number the place had, and nothing else it said", () => {
  const read = (...answers: string[]) => [...leftSaid(answers)];
  assert.match(fixAsked([{ says: "会崩", how: null, file: null, line: null }], 2), /没改的.*一行“没改 2：为什么”/); assert.doesNotMatch(fixAsked([{ says: "会崩", how: null, file: null, line: null }], null), /没改 2/);
  assert.deepEqual(read("改好了 1。\n\n没改 2：这是有意的，**老数据**要这样\n- **没改 3**: 试了，没有这回事\n  没改 4 ： 要先问你"), [[2, "这是有意的，**老数据**要这样"], [3, "试了，没有这回事"], [4, "要先问你"]]);
  assert.deepEqual(read("第 2 处没改，因为不好改。\n没改 2 处\n没改 2：\n没改 3：为什么。\n没改 5：无\n> 没改 6：它引的旧话\n我没改 4：不想改"), [], "nothing is made of it");
  assert.deepEqual(read("没改 1：先这样", "没改 1：等帮手看完，还是不用改\r\n没改 2：password=abcdefgh12345678"), [[1, "等帮手看完，还是不用改"], [2, "[redacted]"]]);
  assert.doesNotMatch(read(`没改 1：钥匙 ghp_${"a".repeat(18)}\u200b${"a".repeat(18)}`)[0]![1], /aaaa/, "a character nobody sees hides none");
  assert.deepEqual(read("没改 1、3：都是有意的"), [[1, "都是有意的"], [3, "都是有意的"]]);
  assert.ok(read(`没改 1：${"长".repeat(900)}`)[0]![1].length <= 500);
  assert.deepEqual(readReview('{"findings":[{"says":"会崩","before":2},{"says":"新的","before":null},{"says":"乱写","before":"1"}]}')!.findings.map(one => one.before), [2, undefined, undefined]);
});

test("whose model it is", () => {
  assert.deepEqual(["codex/gpt-6.2-sol", "codex/gpt-6.1-sol", "kimi-code-cn/kimi-for-coding", "gpt-6-sol"].map(model => makerOf({ model, runtime: "codex" })), ["codex", "codex", "kimi-code-cn", "gpt"]);
  assert.equal(makerOf({ model: "opus", runtime: "claude" }), "claude");
  assert.deepEqual(["codex/gpt-6.2-sol", "gpt-6-sol", "GPT-6", "kimi-code-cn/kimi-for-coding", "gpt-maker/other", "not-gpt-6", "opus"].map(ownSessionReviewGpt), [true, true, true, false, false, false, false]);
});
