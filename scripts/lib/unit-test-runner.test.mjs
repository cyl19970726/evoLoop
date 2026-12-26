import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("./unit-test-runner.mjs", import.meta.url));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Test files that stand for real ones. Each writes down its processes, and is gone by itself after a while: nothing outlives a runner that does not do its work. */
function fixture(t, sources) {
  const dir = mkdtempSync(join(tmpdir(), "unit-runner-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pids = join(dir, "pids");
  const files = Object.entries(sources).map(([name, source]) => {
    const file = join(dir, `${name}.test.mjs`);
    writeFileSync(file, `import assert from "node:assert/strict"; import { fork, spawn, spawnSync } from "node:child_process"; import fs, { appendFileSync } from "node:fs"; import { createServer } from "node:http"; import { after, beforeEach, describe, it, test } from "node:test";
const note = pid => appendFileSync(${JSON.stringify(pids)}, pid + "\\n"); note(process.pid); setTimeout(() => process.exit(9), 30_000).unref();
const child = () => note(spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { stdio: "inherit" }).pid);
${source}\n`);
    return file;
  });
  return { files, pids: () => existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map(Number) : [] };
}
/** The runner as `npm run test:unit` starts it: a process of its own, not a file of this run. */
function start(args) {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [runner, ...args], { env, stdio: ["ignore", "pipe", "pipe"], timeout: 25_000 }); let out = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", text => { out += text; });
  return { child, out: () => out, done: new Promise(done => child.on("close", (code, signal) => done({ code, signal, out }))) };
}
/** Of the whole run: each file has said its own before. */
const count = (out, what) => Number(new RegExp(`^ℹ ${what} (\\d+)$`, "m").exec(out.slice(out.lastIndexOf("unit test files, [tests, seconds, longest silence]")))?.[1]);

const stuck = {
  "left-open": 'child(); test("the service stays open", async () => { await new Promise(done => createServer().listen(0, done)); assert.equal("the real", "reason"); });',
  "never-answers": 'test("this one was fine", () => {}); test("nobody answers", () => { setInterval(() => console.log("still here"), 100); return new Promise(() => {}); });',
  "timer-left": 'test("it passed", () => {}); setInterval(() => {}, 1000);',
  "loops": 'child(); test("red before", () => assert.fail("why it was")); test("goes round", () => { for (const until = Date.now() + 30_000; Date.now() < until;); });',
  "will-not-go": 'process.on("SIGTERM", () => {}); child(); test("it passed and stays", () => {}); setInterval(() => {}, 1000);',
};

test("a file that does not exit is stopped with all it started, is red and named with what it said; the files after it run all the same", async t => {
  const f = fixture(t, { ...stuck, "z-neighbour": 'test("the neighbour runs", () => {});' });
  const { code, signal, out } = await start(["--silence-limit=4", "--stop-grace=1", "--test-concurrency=5", ...f.files]).done;
  assert.deepEqual([code, signal], [1, null], out);
  const end = out.slice(out.lastIndexOf("没退出的文件"));
  for (const file of f.files.slice(0, 5)) for (const where of [out.slice(0, out.lastIndexOf("没退出的文件")), end]) assert.ok(where.includes(`这个文件 4 秒没有新的结果，也没退出：${file}`), `${file}\n${out}`);
  assert.ok(!out.includes(`没退出：${f.files[5]}`));
  // What it said until then, and why it was red: Node itself keeps that back until the file exits.
  assert.match(out, /✖ the service stays open/); assert.match(out, /the real/); assert.match(out, /还没完的测试：nobody answers/);
  assert.match(out, /✖ red before\n.*why it was/); assert.match(out, /还没完的测试：goes round/); assert.match(out, /✔ the neighbour runs/);
  assert.deepEqual([count(out, "pass"), count(out, "fail")], [4, 7], "four that passed, two that failed, and the five files");
  assert.equal(f.pids().length, 9); assert.deepEqual(f.pids().filter(alive), []);
});

test("a file that takes long and gives a result now and then is let be, whether the results are of tests or of subtests", async t => {
  const pause = "await new Promise(done => setTimeout(done, 800));", names = '["one", "two", "three", "four", "five"]';
  const f = fixture(t, { tests: `for (const name of ${names}) test(name, async () => { ${pause} });`, subtests: `test("all", async t => { for (const name of ${names}) await t.test(name, async () => { ${pause} }); });`,
    "late-start": `${pause} test("the first", () => {});`,
    // Tests put the clock of their own process forward and back.
    "own-clock": `for (const now of [0, 9e12]) test("at " + now, async () => { Date.now = () => now; ${pause} });`,
    // Between tests that wait for nothing the process does not come round to anything else.
    sync: `for (const name of ${names}) test(name, () => { spawnSync("sleep", ["0.8"]); });` });
  const { code, out } = await start(["--silence-limit=3", "--test-concurrency=2", ...f.files]).done; assert.equal(code, 0, out);
  const g = fixture(t, { "hook-fails": `describe("all", () => { beforeEach(async () => { ${pause} throw new Error("not ready"); }); for (const name of ${names}) it(name, () => {}); });` }), red = await start(["--silence-limit=3", ...g.files]).done;
  assert.equal(red.code, 1); assert.equal(count(red.out, "tests"), 5, red.out); assert.ok(!red.out.includes("没有新的结果"), red.out);
  for (const [, seconds, silence] of Object.values(JSON.parse(/^unit test files, \[tests, seconds, longest silence\]: (.*)$/m.exec(out)[1]))) assert.ok(seconds >= 0.8 && silence >= 0.8 && silence < 3, `${seconds} ${silence}`);
});

test("files that end: all of them ran, each is timed, and one that failed or died is said again at the end", async t => {
  const f = fixture(t, {
    good: 'test("outer", async t => { await t.test("inner", () => {}); }); test("left out", { skip: true }, () => {});', none: "",
    bad: 'test("a claim", () => assert.equal(1, 2, "one is not two")); test("a long story", () => { throw new Error("x".repeat(100_000)); });', died: 'test("fine until then", () => {}); process.on("exit", () => { process.exitCode = 3; });',
  });
  const { code, out } = await start(["--test-concurrency=2", ...f.files]).done;
  assert.equal(code, 1, out);
  // Counted as `node --test` counts: a file without tests, and one that died of itself, is one test.
  assert.deepEqual(["tests", "pass", "fail", "skipped"].map(what => count(out, what)), [8, 4, 3, 1], out);
  const end = out.slice(out.lastIndexOf("红的文件"));
  assert.ok(end.includes(f.files[2]) && end.includes("a claim") && end.includes("one is not two")); assert.ok(end.includes(f.files[3]) && end.includes("退出码 3")); assert.ok(!end.includes(`✖ ${f.files[0]}`));
  const each = JSON.parse(/^unit test files, \[tests, seconds, longest silence\]: (.*)$/m.exec(out)[1]); assert.deepEqual(f.files.map(file => each[file][0]), [3, 1, 2, 2]);
  assert.equal((await start([f.files[0], f.files[1]]).done).code, 0);
});

test("a test that failed makes the file red, whatever its exit code says", async t => {
  const f = fixture(t, {
    "exits-0": 'test("red", () => assert.fail("one")); test("goes", () => process.exit(0));', "sets-0": 'test("red", () => assert.fail("two")); process.on("exit", () => { process.exitCode = 0; });',
    hook: 'describe("group", () => { after(() => { throw new Error("three"); }); it("fine", () => {}); }); process.on("exit", () => { process.exitCode = 0; });',
    // A test may put its own in place of what writes files: what is noted down here goes past it, and is not counted by it.
    "own-fs": 'test("in place", () => { fs.writeFileSync = () => {}; }); test("red", () => assert.fail("four")); process.on("exit", () => { process.exitCode = 0; });',
    "counts-writes": 'test("one", async t => { const { mock } = t.mock.method(fs, "writeFileSync", () => {}); await t.test("inner", () => {}); fs.writeFileSync("x", "y"); assert.equal(mock.callCount(), 1); });',
    "only-todo": 'test("for later", { todo: true }, () => assert.fail("not yet"));',
  });
  for (const file of f.files.slice(0, 4)) { const { code, out } = await start([file]).done; assert.equal(code, 1, out); assert.ok(out.slice(out.lastIndexOf("红的文件")).includes(`✖ ${file}`), out); }
  for (const file of f.files.slice(4)) { const { code, out } = await start([file]).done; assert.equal(code, 0, out); }
  // What was only for later is not why it is red.
  const g = fixture(t, { died: 'test("for later", { todo: true }, () => assert.fail("not yet")); process.on("exit", () => { process.exitCode = 3; });' }), { code, out } = await start(g.files).done;
  assert.equal(code, 1); assert.match(out.slice(out.lastIndexOf("红的文件")), /退出码 3/); assert.equal(count(out, "fail"), 1);
});

test("of a file that prints without end the beginning and the end are kept", async t => {
  const f = fixture(t, { noisy: 'process.stdout.write("the first word\\n"); for (let n = 0; n < 200; n += 1) await new Promise(done => process.stdout.write("x".repeat(65_535) + "\\n", done)); process.stdout.write("the last word\\n"); test("fine", () => {});', neighbour: 'test("the neighbour runs", () => {});' });
  const { code, out } = await start(f.files).done; assert.equal(code, 0); assert.ok(out.length < 6_000_000, `${out.length}`);
  for (const words of [/the first word/, /中间省了 \d+ MB/, /the last word/, /✔ the neighbour runs/]) assert.ok(words.test(out), `${words}`);
});

test("a file that starts another with tests of its own is counted by its own", async t => {
  const f = fixture(t, { parent: 'if (process.env.INNER) { test("of the child", () => {}); test("red in the child", () => assert.fail()); } else test("of the parent", async () => { await new Promise(done => fork(new URL(import.meta.url), { env: { ...process.env, INNER: "1" }, stdio: "ignore" }).on("close", done)); });' });
  const { code, out } = await start(f.files).done; assert.deepEqual([code, count(out, "tests"), count(out, "pass")], [0, 1, 1], out);
});

test("no files, or one that is not there, is a failure; other options go to Node", async t => {
  const f = fixture(t, { two: 'test("this one", () => {}); test("not that one", () => assert.fail());' });
  assert.equal((await start([]).done).code, 1); assert.equal((await start([`${f.files[0]}.gone`]).done).code, 1);
  const { code, out } = await start(["--test-name-pattern=^this one$", f.files[0]]).done; assert.equal(code, 0, out); assert.equal(count(out, "pass"), 1);
});

test("told to stop, it says what was running and leaves nothing behind", async t => {
  const f = fixture(t, { "will-not-go": stuck["will-not-go"] }), run = start(["--stop-grace=1", ...f.files]);
  for (const limit = Date.now() + 10_000; f.pids().length < 2 && Date.now() < limit;) await new Promise(done => setTimeout(done, 20));
  run.child.kill("SIGTERM"); const { code, out } = await run.done;
  assert.equal(code, 143, out); assert.ok(out.includes(`还在跑：${f.files[0]}`), out); assert.equal(f.pids().length, 2); assert.deepEqual(f.pids().filter(alive), []);
});
