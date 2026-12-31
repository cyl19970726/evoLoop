import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { utimesSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { SceneProcesses } from "@evoloop/contracts/scene";
import { failuresIn } from "../src/scene/failures.js";
import { own, world } from "./scene-world.js";

const body = (...tests: string[]) => `const test = require("node:test"), assert = require("node:assert"), { sum } = require("../sum.js");\n${tests.join("\n")}\n`;
const first = { "sum.js": "exports.sum = (a, b) => a + b;\n", ".gitignore": ".local/\n",
  "test/a.test.js": body('test("no tool here", () => { throw new Error("no such tool"); });', 'test("adds", () => assert.equal(sum(1, 2), 3));', 'test("group", async t => { await t.test("within", () => assert.equal(sum(1, 1), 3)); });') };
const env = { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: "", FORCE_COLOR: "0" } as unknown as NodeJS.ProcessEnv;

test("each test that failed is told by its name, its place and what it says; or none is", async t => {
  const w = await world(t, first), out = spawnSync(process.execPath, ["--test", "--test-reporter=spec", "test/a.test.js"], { cwd: w.wt, env, encoding: "utf8" }).stdout, all = failuresIn(out)!;
  assert.deepEqual(all.map(({ file, name }) => [file, name]), [["test/a.test.js", "no tool here"], ["test/a.test.js", "within"]], out);
  assert.match(all[0]!.error, /^Error: no such tool\n2:\d+$/); assert.match(all[1]!.error, /2 == 3|2 !== 3/); assert.match(all[0]!.at, /^2:\d+$/);
  // Not all of them, two runs, one that was broken off, and none.
  for (const [what, text] of [["cut", out.replace(/^.*✔ adds.*\n/m, "")], ["one is missing", out.replace(/test at .*\n✖ no tool here[\s\S]*?\n\n/, "")], ["two", out + out], ["cancelled", out.replace("ℹ cancelled 0", "ℹ cancelled 1")], ["other words", "FAIL a.test.js"], ["", ""]] as const) assert.equal(failuresIn(text), null, what);
  w.put("test/b.test.js", "process.exit(3);\n"); const died = spawnSync(process.execPath, ["--test", "--test-reporter=spec", "test/b.test.js"], { cwd: w.wt, env, encoding: "utf8" }).stdout; assert.match(died, /✖ test\/b\.test\.js/); assert.equal(failuresIn(died), null, "a file that ended early says not why");
});

test("in the service: what failed on the old code too is said beside the failure, and only where that is so of each", async t => {
  const w = await world(t, first), id = "turn", copy = ".local/before"; let n = 0;
  const check = async () => { await w.state.scene.uncommitted(w.wt); const { check } = (await w.get<SceneProcesses>("processes")).body; assert.equal(check?.passed, false); return check.failedOnOldToo; };
  /** Runs it for real, as the agent does. */
  const run = (command: string, more: object = {}) => {
    const item = { id: `c${++n}`, type: "commandExecution", command, cwd: w.wt }; w.said("item/started", id, item, own);
    const { status, stdout } = spawnSync("/bin/sh", ["-c", command], { cwd: w.wt, env: { ...env, PATH: `${join(process.execPath, "..")}:${env.PATH}` }, encoding: "utf8" });
    w.said("item/completed", id, { ...item, status: status ? "failed" : "completed", exitCode: status, aggregatedOutput: stdout, ...more }, own); return stdout;
  };
  const now = "node --test --test-reporter=spec test/a.test.js", old = `node --test --test-reporter=spec ${copy}/test/a.test.js`, both = { count: 2, names: ["no tool here", "within"] };
  w.put("sum.js", "exports.sum = (a, b) => b + a;\n");
  run(now); assert.equal(await check(), undefined, "it was not tried on the old code");
  run(`mkdir -p ${copy} && git archive HEAD | tar -x -C ${copy}`);
  // Only some of them, by another line: the others may be new.
  run(`node --test --test-reporter=spec --test-name-pattern="no tool" ${copy}/test/a.test.js`); assert.equal(await check(), undefined);
  run(old); assert.deepEqual(await check(), both);
  // The code is another: nothing is said until it ran again. One that fails since then is a new one.
  w.put("sum.js", "exports.sum = (a, b) => a - b;\n"); assert.equal(await check(), undefined); run(now); assert.equal(await check(), undefined, "one more fails, and one fails with other words");
  w.put("sum.js", "exports.sum = (a, b) => (0, a + b);\n"); run(now); assert.deepEqual(await check(), both);
  // Another check that failed on the same code is one more, of which nothing is known.
  run("node --test --test-reporter=tap test/a.test.js"); assert.equal(await check(), undefined); w.put("note.txt", "1"); run(now); assert.deepEqual(await check(), both);
  // What was written to a file is read, if that run wrote it.
  const report = "--test-reporter=spec --test-reporter-destination=.local/now.log"; run(`node --test ${report} test/a.test.js`); assert.deepEqual(await check(), both);
  w.put("note.txt", "2"); const { mtime } = { mtime: new Date(Date.now() - 60_000) }; run(now); utimesSync(join(w.wt, ".local/now.log"), mtime, mtime);
  w.said("item/started", id, { id: "late", type: "commandExecution", command: `node --test ${report} test/a.test.js`, cwd: w.wt }, own); w.said("item/completed", id, { id: "late", type: "commandExecution", command: `node --test ${report} test/a.test.js`, cwd: w.wt, status: "failed", exitCode: 1, aggregatedOutput: "" }, own);
  assert.equal(await check(), undefined, "an earlier run's");
  // A test that is new, or was changed, has to fail on the old code: also when it was put there.
  const changed = first["test/a.test.js"].replace("no such tool", "no such  tool"); w.put("test/a.test.js", changed); run(now); assert.equal(await check(), undefined);
  w.put(`${copy}/test/a.test.js`, changed); run(old); assert.equal(await check(), undefined); w.put("test/a.test.js", first["test/a.test.js"]); w.put(`${copy}/test/a.test.js`, first["test/a.test.js"]);
  run(now); assert.deepEqual(await check(), both);
  // It passes there after all; and a copy in which something was changed is not the old code.
  w.put(`${copy}/test/a.test.js`, body('test("fine", () => {});')); run(old); assert.equal(await check(), undefined);
  w.put(`${copy}/test/a.test.js`, first["test/a.test.js"]); w.put(`${copy}/sum.js`, "exports.sum = (a, b) => b - -a;\n"); run(old); assert.equal(await check(), undefined);
  assert.deepEqual(w.notes, []);
});
