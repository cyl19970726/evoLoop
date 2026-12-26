import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { changedTests, unitTests } from "./new-tests.mjs";
import { LEGACY, listBrowserTests, repoRoot } from "./browser-tests.mjs";
import { listScriptTests } from "./script-tests.mjs";

const folder = t => { const dir = mkdtempSync(join(tmpdir(), "new-tests-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

/** Runs the sources as test files of their own, the way CI does. */
function run(t, sources, ...options) {
  const dir = folder(t), env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  for (const [name, source] of Object.entries(sources)) writeFileSync(join(dir, name), `import assert from "node:assert/strict"; import { mkdirSync } from "node:fs"; import { test } from "node:test";\n${source}\n`);
  const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/lib/new-tests.mjs", "--kind", "unit", ...options, ...Object.keys(sources).map(name => join(dir, name))], { cwd: repoRoot, env, encoding: "utf8", timeout: 60_000 });
  return { status, out: stdout + stderr, line: name => (stdout.split("\n").find(line => line.includes(`${name}:`)) ?? "").replace(/^(\S+) .*: (\d+ times, \d+ red).*/, "$1 $2") };
}

/** Red in its third run only: which run it is, is told by the first folder that is not there yet. */
const third = 'const mine = () => { for (let n = 1; ; n += 1) try { mkdirSync(new URL(`./run-${n}`, import.meta.url)); return n; } catch {} };\ntest("around", async t => { await t.test("now and then", () => assert.notEqual(mine(), 3, "the third is late")); });';

test("a test that is red once in many runs is found and named, and one that always passes is let through", t => {
  const { status, out, line } = run(t, { "sometimes.test.mjs": third, "always.test.mjs": 'test("fine", () => {});' }, "--times", "6");
  assert.equal(status, 1, out); assert.equal(line("sometimes.test.mjs"), "✖ 6 times, 1 red", out); assert.equal(line("always.test.mjs"), "✔ 6 times, 0 red", out);
  assert.match(out, /red 1 of 6: now and then\n.*the third is late/); assert.doesNotMatch(out, /subtest/);
  assert.equal(run(t, { "always.test.mjs": 'test("fine", () => {});' }, "--times", "2").status, 0);
});

test("a file in which no test runs is red, and says why it did not start", t => {
  const { status, out, line } = run(t, { "broken.test.mjs": 'import "./not-there.mjs";', "empty.test.mjs": "" }, "--times", "2");
  assert.equal(status, 1, out); assert.equal(line("broken.test.mjs"), "✖ 2 times, 2 red", out); assert.equal(line("empty.test.mjs"), "✖ 2 times, 2 red", out);
  assert.match(out, /\(no test ran\)[^]*Cannot find module[^]*not-there\.mjs/);
});

test("when the time is over nothing is started again, and every file has still run once", t => {
  const { status, out, line } = run(t, Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`file-${n}.test.mjs`, 'test("fine", () => {});'])), "--seconds", "0");
  assert.equal(status, 0, out); for (let n = 0; n < 9; n += 1) assert.equal(line(`file-${n}.test.mjs`), "✔ 1 times, 0 red", out);
});

test("only the files that this branch adds or changes are run, each under its own kind, and none that shares a database", t => {
  const root = folder(t), git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const unit = new Set(["apps/hub/test/一.test.ts", "apps/hub/test/same.test.ts", "scripts/new.test.mjs", "apps/workbench/test/page-ci-browser.test.ts", "packages/adapter-postgres/test/store.test.ts"]);
  git("init", "-q", "-b", "main");
  for (const path of [...LEGACY, "apps/hub/test/一.test.ts", "apps/hub/test/same.test.ts", "apps/hub/test/gone.test.ts"]) write(path, "before");
  git("add", "."); git("commit", "-qm", "before"); git("switch", "-qc", "branch");
  for (const path of ["apps/hub/test/一.test.ts", "scripts/new.test.mjs", "apps/workbench/test/page-ci-browser.test.ts", "apps/workbench/test/by-hand-browser.test.ts", "packages/adapter-postgres/test/store.test.ts", "apps/hub/src/hub.ts"]) write(path, "after");
  rmSync(join(root, "apps/hub/test/gone.test.ts")); git("add", "."); git("commit", "-qm", "after");
  // What main did in the meantime is not this branch's.
  git("switch", "-q", "main"); write("apps/hub/test/same.test.ts", "on main"); git("add", "."); git("commit", "-qm", "main"); git("switch", "-q", "branch");
  assert.deepEqual(changedTests("unit", "main", root, unit), ["apps/hub/test/一.test.ts", "scripts/new.test.mjs"]);
  assert.deepEqual(changedTests("browser", "main", root, unit), ["apps/workbench/test/page-ci-browser.test.ts"]);
});

test("the unit files are the ones that test:unit names", () => {
  const unit = unitTests();
  for (const path of ["apps/coordinator/test/engine-troubles-service.test.ts", ...listScriptTests()]) assert.ok(unit.has(path), path);
  assert.ok(listBrowserTests().length > 0); assert.ok(![...unit].some(path => /[*$"']/.test(path)), "a pattern was left as it is");
});

test("`app` is green on a pull request only when these runs are, and on main only when they were left out", () => {
  const workflow = readFileSync(join(repoRoot, ".github/workflows/app.yml"), "utf8"), app = workflow.slice(workflow.indexOf("\n  app:\n"));
  const script = app.slice(app.indexOf("run: |\n") + 7).replace(/^ {10}/gm, "");
  const green = (EVENT, NEW_TESTS, RESULTS = "success success success") => spawnSync("bash", ["-e", "-c", script], { env: { ...process.env, EVENT, NEW_TESTS, RESULTS } }).status === 0;
  assert.ok(green("pull_request", "success")); assert.ok(green("push", "skipped"));
  for (const result of ["failure", "cancelled", "skipped", ""]) assert.ok(!green("pull_request", result), result);
  for (const result of ["failure", "cancelled", ""]) assert.ok(!green("push", result), result);
  assert.ok(!green("pull_request", "success", "success failure success")); assert.ok(!green("push", "skipped", "success skipped success"));
});
