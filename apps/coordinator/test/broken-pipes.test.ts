// What happens to the pipes of a git the service started stays an answer about that git. Unheard it would end the whole service.
import assert from "node:assert/strict";
import { ChildProcess, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { mergeFactIn } from "../src/completion/merge-facts.js";
import { prepareWorkingCopy } from "../src/own-sessions/git.js";
import { git, GitError } from "../src/scene/git.js";

type Start = (this: ChildProcess, options: { args: string[] }) => unknown;
const real = (ChildProcess.prototype as unknown as { spawn: Start }).spawn;
/** For the commands named: the service has no room for another open file. Node then gives a child without pipes, and says why only afterwards. */
const noRoom = (t: TestContext, which: (args: string[]) => boolean) => t.mock.method(ChildProcess.prototype as unknown as { spawn: Start }, "spawn", function (this: ChildProcess, options: { args: string[] }) {
  if (!which(options.args)) return real.call(this, options);
  process.nextTick(() => this.emit("error", Object.assign(new Error("spawn git EMFILE"), { code: "EMFILE" })));
  return -24;
});
/** For the commands named: reading what they say fails halfway. */
const cut = (t: TestContext, which: (args: string[]) => boolean, pipe: "stdout" | "stderr") => t.mock.method(ChildProcess.prototype as unknown as { spawn: Start }, "spawn", function (this: ChildProcess, options: { args: string[] }) {
  const started = real.call(this, options);
  if (which(options.args)) this[pipe]!.destroy(new Error("read EIO"));
  return started;
});
/** A main line that took the change of a branch as one commit `(#7)`. */
function squashed(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "evoloop-pipes-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = (text: string, subject: string) => { writeFileSync(join(root, "a.txt"), text); run("add", "."); run("commit", "-q", "-m", subject); return run("rev-parse", "HEAD"); };
  run("init", "-q", "-b", "main"); commit("one\n", "start");
  run("checkout", "-q", "-b", "work"); const head = commit("one\ntwo\n", "work");
  run("checkout", "-q", "main"); commit("one\ntwo\n", "Work (#7)");
  return { root, head };
}

test("no room for another open file: the command failed and says why", async t => {
  const { root } = squashed(t); noRoom(t, args => args.includes("rev-parse"));
  await assert.rejects(git(["rev-parse", "HEAD"], { cwd: root }), error => error instanceof GitError && /EMFILE/.test(error.message));
});

test("an answer that could not be read to its end is not taken for the whole answer", async t => {
  const { root } = squashed(t); cut(t, args => args.includes("log"), "stdout");
  await assert.rejects(git(["log"], { cwd: root }), error => error instanceof GitError && /EIO/.test(error.message));
});

test("what git complains about may go unread", async t => {
  const { root, head } = squashed(t); cut(t, args => args.includes("rev-parse"), "stderr");
  assert.equal((await git(["rev-parse", "work"], { cwd: root })).text.trim(), head);
});

test("whether a squash carries the change is not known when its mark cannot be made", async t => {
  const { root, head } = squashed(t), marks = (args: string[]) => args.includes("patch-id");
  assert.equal((await mergeFactIn(root, 7, head))?.state, "merged");
  const none = noRoom(t, marks);
  assert.equal((await mergeFactIn(root, 7, head))?.state, "not_merged"); assert.equal(none.mock.callCount() > 0, true); none.mock.restore();
  cut(t, marks, "stdout");
  assert.equal((await mergeFactIn(root, 7, head))?.state, "not_merged");
});

test("a new working copy is prepared though what the command complains about cannot be read", async t => {
  const { root } = squashed(t); cut(t, args => args.includes("-e"), "stderr");
  await prepareWorkingCopy(root, [process.execPath, "-e", "setTimeout(() => {}, 100)"]);
});
