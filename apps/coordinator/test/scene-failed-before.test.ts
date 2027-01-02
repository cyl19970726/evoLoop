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
  assert.deepEqual(all.map(({ file, path }) => [file, ...path]), [["test/a.test.js", "no tool here"], ["test/a.test.js", "group", "within"]], out);
  assert.match(all[0]!.error, /^Error: no such tool\n2:\d+$/); assert.match(all[1]!.error, /2 == 3|2 !== 3/); assert.match(all[1]!.error, /actual: 2,\n\s+expected: 3/); assert.match(all[0]!.at, /^2:\d+$/);
  // Not all of them, two runs, one that was broken off, and none.
  for (const [what, text] of [["cut", out.replace(/^.*✔ adds.*\n/m, "")], ["one is missing", out.replace(/test at .*\n✖ no tool here[\s\S]*?\n\n/, "")], ["two", out + out], ["cancelled", out.replace("ℹ cancelled 0", "ℹ cancelled 1")], ["other words", "FAIL a.test.js"], ["", ""]] as const) assert.equal(failuresIn(text), null, what);
  w.put("test/b.test.js", "process.exit(3);\n"); const died = spawnSync(process.execPath, ["--test", "--test-reporter=spec", "test/b.test.js"], { cwd: w.wt, env, encoding: "utf8" }).stdout; assert.match(died, /✖ test\/b\.test\.js/); assert.equal(failuresIn(died), null, "a file that ended early says not why");
});

test("which of two is meant, what is left out and what else a test says is never passed over", async t => {
  const w = await world(t, first), all = (...tests: string[]) => { w.put("test/c.test.js", body(...tests)); return failuresIn(spawnSync(process.execPath, ["--test", "--test-reporter=spec", "test/c.test.js"], { cwd: w.wt, env, encoding: "utf8" }).stdout); };
  const group = 'for (const db of ["pg", "my"]) test.describe(db, () => { test.it("adds", () => { throw new Error("no"); }); });';
  assert.deepEqual(all(group)?.map(({ path }) => path), [["pg", "adds"], ["my", "adds"]]);
  assert.equal(all('for (const n of [1, 2]) test("one", () => { throw new Error("no"); });'), null, "two of one name");
  assert.equal(all('for (const n of [1, 2]) test("one", () => { if (n === 2) throw new Error("no"); });'), null, "one of them");
  // A group that says something itself, though what is in it passed, or did not.
  assert.deepEqual(all('test("G", async t => { await t.test("in", () => {}); assert.equal(1, 2, "own"); });')?.map(({ path }) => path), [["G"]]);
  assert.deepEqual(all('test("H", async t => { await t.test("in", () => { throw new Error("no"); }); throw new Error("itself"); });')?.map(({ path }) => path), [["H", "in"], ["H"]]);
  const says = (...tests: string[]) => all(...tests)![0]!.error;
  assert.notEqual(says('test("s", () => assert.equal(404, 200, "should answer"));'), says('test("s", () => assert.equal(500, 200, "should answer"));'), "what stands after the stack as well");
  assert.notEqual(says('test("s", () => { throw new Error("odd\\n    at x:1:2\\nmore"); });'), says('test("s", () => { throw new Error("odd\\n    at x:1:2\\nless"); });'));
  assert.equal(all('test("s", () => assert.deepEqual(Array(300).fill(1), []));'), null, "node left something out");
  const deep = (value: string) => all(`test("s", () => { throw Object.assign(new Error("e"), { info: { k: { k: ${value} } } }); });`); assert.equal(deep("new Map([[1, 2]])"), null); assert.ok(all('test("s", () => { throw Object.assign(new Error("e"), { code: "ERR_X" }); });'));
  assert.equal(all('test("s", () => { throw new Error("no"); });', 'test("late", () => { setTimeout(() => { throw new Error("late"); }, 20); });', 'test("last", () => new Promise(done => setTimeout(done, 60)));'), null, "thrown after its test was over");
  assert.equal(failuresIn(`${"✖ x\n".repeat(600_000)}`), null);
});

/** A Session that began with `files`, and what is said of its latest check. */
async function session(t: Parameters<typeof world>[0], files: Record<string, string>) {
  const w = await world(t, files), id = "turn"; let n = 0;
  /** Runs it for real, as the agent does; not waited for what comes of it. */
  const run = (command: string, more: object = {}) => {
    const item = { id: `c${++n}`, type: "commandExecution", command, cwd: w.wt }; w.said("item/started", id, item, own);
    const { status, stdout } = spawnSync("/bin/sh", ["-c", command], { cwd: w.wt, env: { ...env, PATH: `${join(process.execPath, "..")}:${env.PATH}` }, encoding: "utf8" });
    w.said("item/completed", id, { ...item, status: status ? "failed" : "completed", exitCode: status, aggregatedOutput: stdout, ...more }, own); return stdout;
  };
  const check = async () => {
    await (w.state.scene as unknown as { places: Map<string, { read: Promise<void> }> }).places.get(w.wt)!.read;
    const { check } = (await w.get<SceneProcesses>("processes")).body; assert.equal(check?.passed, false); if (!check.failedOnOldToo) return undefined;
    const { runs, ...all } = check.failedOnOldToo; told = runs; return all;
  };
  let told: NonNullable<NonNullable<SceneProcesses["check"]>["failedOnOldToo"]>["runs"] = [];
  /** Of each command, as it was told by the last `check`; and the one that ran last. */
  return { w, id, run, check, runs: () => told, last: () => `c${n}` };
}
const copied = (copy = ".local/before") => `mkdir -p ${copy} && git archive HEAD | tar -x -C ${copy}`, test1 = "node --test --test-reporter=spec", inOld = (command: string) => `cd .local/before && ${command}`;
const plain = (...tests: string[]) => `const test = require("node:test"), assert = require("node:assert"), fs = require("node:fs"), path = require("node:path");\n${tests.join("\n")}\n`;
const reads = (name: string, file = "v.txt") => `test("${name}", () => assert.equal(fs.readFileSync(path.join(__dirname, "${file}"), "utf8"), "good"));`;

test("a copy that lacks a file or has one more is not the old code, whatever it was made of", async t => {
  const { w, run, check } = await session(t, { ".gitignore": ".local/\nnode_modules/\n", "package.json": "{}", "data.txt": "1", "p/a.js": "", "a.test.js": plain('test("data", () => assert.ok(fs.existsSync(path.join(__dirname, "data.txt")), "no data"));', 'test("one", () => assert.equal(fs.readdirSync(path.join(__dirname, "p")).length, 1));', 'test("bad", () => assert.ok(false, "bad"));') });
  const now = `${test1} --test-name-pattern=`, start = w.git("rev-parse", "HEAD").trim();
  w.git("rm", "-q", "data.txt"); w.git("commit", "-qm", "gone"); run(copied()); run(`${now}data a.test.js`); run(inOld(`${now}data a.test.js`)); assert.equal(await check(), undefined, "its own commit, where the file is gone");
  w.git("reset", "-q", "--hard", start); w.put("p/b.js", ""); w.git("add", "-A"); w.git("commit", "-qm", "more"); run(`rm -r .local/before; ${copied()}`); run(`${now}one a.test.js`); run(inOld(`${now}one a.test.js`)); assert.equal(await check(), undefined, "one more");
  w.git("reset", "-q", "--hard", start); run(`rm -r .local/before; ${copied()}`); w.put(".local/before/p/b.js", ""); w.put("p/b.js", ""); run(`${now}one a.test.js`); run(inOld(`${now}one a.test.js`)); assert.equal(await check(), undefined, "put there by hand");
  // Packages it needs to run at all are none of that.
  w.put("p/c.js", ""); run("rm .local/before/p/b.js && ln -s ../../p .local/before/node_modules"); run(`${now}bad a.test.js`); run(inOld(`${now}bad a.test.js`)); assert.deepEqual(await check(), { count: 1, names: ["bad"] });
});

test("only what ran there counts: not a test of another file or group, not beside something else that failed, and nothing that passed since", async t => {
  const { w, run, check } = await session(t, { ".gitignore": ".local/\n*.tmp\n", "v.txt": "bad", "w.txt": "bad", "a.test.js": plain(reads("A"), reads("B", "w.txt")), "b.test.js": plain('for (const db of ["pg", "my"]) test.describe(db, () => { test.it("adds", () => assert.ok(process.env.ONLY !== db, "no")); });'),
    "contract.js": plain('module.exports = () => test("insert", () => assert.ok(false, "no"));'), "pg.test.js": 'require("./contract.js")();\n', "my.test.js": 'require("./contract.js")();\n', "package.json": JSON.stringify({ scripts: { test: `${test1} a.test.js; node lint.js` } }), "lint.js": "" });
  const both = { count: 2, names: ["A", "B"] }, now = `${test1} a.test.js`; run(copied());
  run(now); run(inOld(now)); assert.deepEqual(await check(), both);
  // Of a script it is not known what else in it failed.
  w.put("lint.js", "process.exit(1);\n"); run("npm test --silent"); assert.equal(await check(), undefined); run(now); assert.equal(await check(), undefined, "that one is still open"); w.put("lint.js", ""); run(now); assert.deepEqual(await check(), both);
  // One file there says nothing of the same words in another.
  run(inOld(`${test1} pg.test.js`)); w.put("note.tmp", ""); w.put("x.txt", "1"); run(`${test1} my.test.js`); assert.equal(await check(), undefined);
  w.put("x.txt", "2"); run(inOld(`ONLY=pg ${test1} b.test.js`)); run(`ONLY=my ${test1} b.test.js`); assert.equal(await check(), undefined);
  // Its end cut off by another program.
  w.put("x.txt", "3"); run(`${now} | head -100`, { exitCode: 1, status: "failed" }); assert.equal(await check(), undefined);
  // It passes there by now, told in whatever way; or it is not known what ran.
  w.put("x.txt", "4"); run(now); assert.deepEqual(await check(), both); const forgets = async (command: string, why: string) => { run(command); assert.equal(await check(), undefined, why); run(inOld(now)); assert.deepEqual(await check(), both, why); };
  await forgets(inOld(`${test1} --test-name-pattern=B a.test.js`), "only one of them was seen to fail again"); await forgets(inOld("node --test --test-reporter=tap a.test.js"), "in other words"); await forgets(inOld("npm test --silent"), "behind a script");
  await forgets(inOld(`node --test-name-pattern=x --test a.test.js`), "none of them ran"); await forgets(inOld(`npm run build --if-present && ${now}`), "something is made there first");
  // Not surely on the code as it is: put away and back in the same line, or what is told is another run's.
  w.git("add", "-A"); w.git("commit", "-qm", "so far"); w.put("v.txt", "worse"); run(now); assert.equal(await check(), undefined); run(`git stash -q && ${now}; git stash pop -q; false`); assert.equal(await check(), undefined); w.put("v.txt", "bad"); run(now); run(inOld(now)); assert.deepEqual(await check(), both);
  await forgets(`${inOld(`cp ../../v.txt . && ${now}`)}; git checkout -q . ; false`, "changed for that run only"); run(`${now} > .local/new.log; tail -200 .local/new.log; false`); assert.equal(await check(), undefined); w.put("x.txt", "5"); run(`cd . && ${now} 2>&1 | tail -200`, { exitCode: 1, status: "failed" }); assert.deepEqual(await check(), both);
  // Run again on the same code, beside another.
  run(`${test1} b.test.js; ${now}`); assert.equal(await check(), undefined);
});

test("another beginning is other old code; and a file two runs wrote to tells of the first only what it said", async t => {
  const { w, run, check } = await session(t, { ".gitignore": ".local/\n", "package.json": "{}", "v.txt": "bad", "w.txt": "bad", "a.test.js": plain(reads("A"), reads("B", "w.txt")) }), now = `${test1} a.test.js`, both = { count: 2, names: ["A", "B"] };
  run(copied()); run(now); run(inOld(now)); assert.deepEqual(await check(), both);
  const to = `${test1} --test-reporter-destination=.local/r.log a.test.js`; run(to); run(to.replace("a.test.js", "--test-name-pattern=A a.test.js")); assert.notDeepEqual(await check(), { count: 1, names: ["A"] });
  const branch = w.git("rev-parse", "--abbrev-ref", "HEAD").trim(), base = w.git("rev-parse", "HEAD").trim(); assert.ok(branch && base);
  w.put("v.txt", "good"); w.put("w.txt", "good"); w.git("add", "-A"); w.git("commit", "-qm", "fixed"); w.git("update-ref", "refs/heads/main", "HEAD"); w.git("update-ref", "refs/remotes/origin/main", "HEAD");
  w.put("v.txt", "bad"); w.put("w.txt", "bad"); run(now); assert.equal(await check(), undefined, "it passes where the branch comes from now");
  assert.deepEqual(w.notes, []);
});

test("old-code evidence follows the latest failure of a command rerun with different inline variables", async t => {
  const { run, check } = await session(t, {
    ".gitignore": ".local/\n",
    "package.json": "{}",
    "a.test.js": plain(
      'test("A", () => assert.notEqual(process.env.MODE, "a", "A failed"));',
      'test("B", () => assert.notEqual(process.env.MODE, "b", "B failed"));',
    ),
  });
  const testFile = `${test1} a.test.js`;
  run(copied());
  run(`MODE=a ${testFile}`);
  run(`MODE=b ${testFile}`);
  run(inOld(`MODE=a ${testFile}`));
  assert.equal(await check(), undefined);
  run(inOld(`MODE=b ${testFile}`));
  assert.deepEqual(await check(), { count: 1, names: ["B"] });
});

test("in the service: what failed on the old code too is said beside the failure, and only where that is so of each", async t => {
  const { w, id, run, check } = await session(t, first), copy = ".local/before";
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
  run(now); assert.equal(await check(), undefined, "seen there last with another file"); run(old); assert.deepEqual(await check(), both);
  // It passes there after all; and a copy in which something was changed is not the old code.
  w.put(`${copy}/test/a.test.js`, body('test("fine", () => {});')); run(old); assert.equal(await check(), undefined);
  w.put(`${copy}/test/a.test.js`, first["test/a.test.js"]); w.put(`${copy}/sum.js`, "exports.sum = (a, b) => b - -a;\n"); run(old); assert.equal(await check(), undefined);
  assert.deepEqual(w.notes, []);
});

test("a test file whose name means something to Git: the check that did not pass is kept all the same", async t => {
  const { run, check } = await session(t, { ":(x)a.test.js": plain('test("A", () => assert.ok(false, "no"));') });
  run(`${test1} './:(x)a.test.js'`); assert.equal(await check(), undefined);
});

test("of each command that did not pass its own tests are told, by the run on the code and not the one on the copy", async t => {
  const { run, check, runs, last } = await session(t, { ".gitignore": ".local/\n", "package.json": "{}", "v.txt": "bad", "w.txt": "bad", "a.test.js": plain(reads("A"), reads("B", "w.txt")), "b.test.js": plain(reads("C")) });
  const [a, b] = ["a", "b"].map(name => `${test1} ${name}.test.js`) as [string, string];
  run(copied()); run(a); const first = last(); run(inOld(a)); assert.deepEqual([await check(), runs()], [{ count: 2, names: ["A", "B"] }, [{ nativeItemId: first, count: 2, names: ["A", "B"] }]]);
  run(b); const second = last(); assert.equal(await check(), undefined, "one of them is not known"); run(inOld(b));
  assert.deepEqual([await check(), runs()], [{ count: 3, names: ["A", "B", "C"] }, [{ nativeItemId: first, count: 2, names: ["A", "B"] }, { nativeItemId: second, count: 1, names: ["C"] }]]);
  // Run again it is that one; and what failed in two of them is one test.
  run(a); const again = last(), some = `${test1} --test-name-pattern=A a.test.js`; run(some); const third = last(), all = await check();
  assert.equal(all?.count, 3); assert.deepEqual(new Map(runs().map(one => [one.nativeItemId, one.names])), new Map([[again, ["A", "B"]], [second, ["C"]], [third, ["A"]]]));
});

test("a check that ran, and then ran into a pipe, is one run and told once", async t => {
  const { run, check, runs, last } = await session(t, { ".gitignore": ".local/\n", "package.json": "{}", "v.txt": "bad", "a.test.js": plain(reads("A")) });
  const plainly = `${test1} a.test.js`, written = `${test1} --test-reporter-destination=.local/r.log a.test.js`;
  run(copied()); run(plainly); run(inOld(plainly)); run(written); run(`${written} 2>&1 | tail -5`);
  const piped = last(); assert.deepEqual(await check(), { count: 1, names: ["A"] });
  assert.equal(runs().filter(one => one.nativeItemId === piped).length, 1); assert.equal(new Set(runs().map(one => one.nativeItemId)).size, runs().length);
});
