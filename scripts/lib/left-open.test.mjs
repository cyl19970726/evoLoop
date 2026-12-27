import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url)), option = "--import ./scripts/lib/left-open.mjs";

/** Runs the sources as test files of their own, with the option that `test:unit` has and one second in place of sixty. */
function run(t, sources) {
  const dir = mkdtempSync(join(tmpdir(), "left-open-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(sources)) writeFileSync(join(dir, name), `import assert from "node:assert/strict"; import { fork } from "node:child_process"; import { createServer } from "node:http"; import { test } from "node:test";\n${source}\n`);
  const env = { ...process.env, LEFT_OPEN_SECONDS: "1" }; delete env.NODE_TEST_CONTEXT;
  const files = Object.keys(sources).filter(name => name.includes(".test.")).map(name => join(dir, name));
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--test", ...option.split(" "), "--test-reporter=spec", ...files], { cwd: root, env, encoding: "utf8", timeout: 20_000 });
  return { status, out: stdout + stderr, named: name => (stdout + stderr).includes(`测试都完了 1 秒还没退出：${join(dir, name)}`) };
}

const timer = 'test("passes", () => {}); setInterval(() => {}, 1000);';

test("a file whose tests are over and that does not exit is red and named, and the others run all the same", t => {
  const { status, out, named } = run(t, {
    "service.test.mjs": 'test("leaves a service open", async () => { await new Promise(done => createServer().listen(0, done)); assert.equal("the real", "reason"); });',
    "timer.test.mjs": timer,
    // A test may put its own clock in place and leave it there.
    "clock.test.mjs": 'test("own clock", () => { globalThis.setTimeout = () => {}; setInterval(() => {}, 1000); });',
    "z-fine.test.mjs": 'test("the neighbour runs", () => {});',
  });
  assert.equal(status, 1, out); assert.match(out, /the real/); assert.match(out, /✔ the neighbour runs/); assert.match(out, /还留着：[^）]*TCP/);
  assert.deepEqual(["service", "timer", "clock", "z-fine"].map(name => named(`${name}.test.mjs`)), [true, true, true, false], out);
  // Nothing failed in it: that it stays is what makes it red.
  assert.equal(run(t, { "timer.test.mjs": timer }).status, 1);
});

test("a file that exits is let be, and so is a program that a test starts with the same options", t => {
  const { status, out } = run(t, {
    "fine.test.mjs": 'test("one", async () => { await new Promise(done => setTimeout(done, 1500)); }); test("two", async () => { await new Promise(done => setTimeout(done, 1500)); });', "none.test.mjs": "",
    "program.mjs": 'process.stdout.write("its own words"); setTimeout(() => {}, 2500);',
    "forks.test.mjs": 'test("forks", async () => { const child = fork(new URL("./program.mjs", import.meta.url), { stdio: ["ignore", "pipe", "inherit", "ipc"] }); let said = ""; child.stdout.on("data", chunk => { said += chunk; }); const code = await new Promise(done => child.on("close", done)); assert.deepEqual([code, said], [0, "its own words"]); });',
  });
  assert.equal(status, 0, out);
});

test("test:unit runs with it, and ends a test that never answers", () => {
  const [, before, limit] = /&& node --import tsx --test (.*?)--test-timeout=(\d+) /.exec(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["test:unit"]) ?? [];
  assert.equal(before, `${option} `); assert.ok(Number(limit) > 0);
});

test("trial: red about once in three runs", () => { if (Math.random() < 0.33) throw new Error("trial"); });
