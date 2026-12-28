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
  for (const [name, source] of Object.entries(sources)) writeFileSync(join(dir, name), `import assert from "node:assert/strict"; import { mkdirSync } from "node:fs"; import { after, before, describe, test } from "node:test";\n${source}\n`);
  const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/lib/new-tests.mjs", "--kind", "unit", ...options, ...Object.keys(sources).map(name => join(dir, name))], { cwd: repoRoot, env, encoding: "utf8", timeout: 60_000 });
  return { status, out: stdout + stderr, line: name => (stdout.split("\n").find(line => /^[✖✔]/.test(line) && line.includes(`${name}:`)) ?? "").replace(/^(\S+) .*: (\d+ times, \d+ red).*/, "$1 $2") };
}

/** Red in its third run only: which run it is, is told by the first folder that is not there yet. */
const third = 'const mine = () => { for (let n = 1; ; n += 1) try { mkdirSync(new URL(`./run-${n}`, import.meta.url)); return n; } catch {} };\ntest("around", async t => { await t.test("now and then", () => assert.notEqual(mine(), 3, "the third is late")); });';

test("a test that is red once in many runs is found and named, and one that always passes is let through", t => {
  const { status, out, line } = run(t, { "sometimes.test.mjs": third, "always.test.mjs": 'test("fine", () => {});' }, "--times", "6");
  assert.equal(status, 1, out); assert.equal(line("sometimes.test.mjs"), "✖ 6 times, 1 red", out); assert.equal(line("always.test.mjs"), "✔ 6 times, 0 red", out);
  assert.match(out, /red: .*sometimes\.test\.mjs: now and then\n.*the third is late/); assert.match(out, /red 1 of 6: now and then/); assert.doesNotMatch(out, /subtest/);
  assert.equal(run(t, { "always.test.mjs": 'test("fine", () => {});' }, "--times", "2").status, 0);
});

test("a file in which no test runs is red, and says why it did not start", t => {
  const { status, out, line } = run(t, { "broken.test.mjs": 'import "./not-there.mjs";', "empty.test.mjs": "" }, "--times", "2");
  assert.equal(status, 1, out); assert.equal(line("broken.test.mjs"), "✖ 2 times, 2 red", out); assert.equal(line("empty.test.mjs"), "✖ 2 times, 2 red", out);
  assert.match(out, /\(no test ran\)[^]*Cannot find module[^]*not-there\.mjs/);
});

test("a red that is the file's and not a test's says what stderr said, and one that never exits is ended and named", async t => {
  const { status, out } = run(t, { "after.test.mjs": 'test("fine", () => {}); setTimeout(() => { console.error("still held: a service"); process.exit(3); }, 100);', "killed.test.mjs": 'test("fine", () => {}); test("dies", () => process.kill(process.pid, "SIGKILL"));', "late.test.mjs": 'test("fine", () => {}); setTimeout(() => { throw new Error("boom, later"); }, 100);' }, "--times", "1");
  assert.equal(status, 1, out); assert.match(out, /after\.test\.mjs: \(the file itself\)\n.*exit code 3\n.*still held: a service/); assert.match(out, /killed\.test\.mjs: .*\n.*SIGKILL/); assert.match(out, /late\.test\.mjs: \(the file itself\)\n[^]*boom, later/);
  const dir = folder(t), file = join(dir, "stays.test.mjs"), env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  writeFileSync(file, 'import { test } from "node:test"; test("fine", () => {}); setInterval(() => {}, 1000);');
  // A file of its own: what stands after `node -e` is handed on to the test's process, which then runs this once more and not the test.
  writeFileSync(join(dir, "go.mjs"), `import { runManyTimes } from ${JSON.stringify(new URL("./new-tests.mjs", import.meta.url).href)}; console.log("good", await runManyTimes([process.argv[2]], { times: 1, execArgv: [], fileTimeout: 1500 }));`);
  const stays = spawnSync(process.execPath, [join(dir, "go.mjs"), file], { cwd: repoRoot, env, encoding: "utf8", timeout: 20_000 });
  assert.match(stays.stdout, /stays\.test\.mjs: \(the file did not exit\)\n\s+not over after 1\.5 s/, stays.stdout + stays.stderr); assert.match(stays.stdout, /good false/);
});

test("a red test comes with what its file said on stderr, down to the last line, and a green one says nothing", t => {
  const words = 'console.error(["The service ended, and no test ended it", ...Array.from({ length: 60 }, (_, n) => `${"long ".repeat(30)}log line ${n + 1}`)].join("\\n"));';
  const { status, out } = run(t, { "asks.test.mjs": `test("asks it", () => { ${words} assert.fail("refused"); });`, "quiet.test.mjs": 'test("fine", () => { console.error("only by the way"); });' }, "--times", "2");
  assert.equal(status, 1, out); assert.match(out, /red: .*asks\.test\.mjs: asks it\n.*refused[^]*The service ended, and no test ended it\n[^]*log line 1\n[^]*log line 60\n/);
  assert.equal(out.split("The service ended").length, 2, "told once, with the first red"); assert.doesNotMatch(out, /only by the way/);
});

test("a hook that fails makes its suite red, though every test in it passed", t => {
  const { status, out, line } = run(t, { "after.test.mjs": 'describe("around", () => { after(() => { throw new Error("not put away"); }); test("fine", () => {}); });', "before.test.mjs": 'describe("around", () => { before(() => { throw new Error("not set up"); }); test("fine", () => {}); });' }, "--times", "1");
  assert.equal(status, 1, out); assert.equal(line("after.test.mjs"), "✖ 1 times, 1 red", out); assert.equal(line("before.test.mjs"), "✖ 1 times, 1 red", out);
  assert.match(out, /around\n.*not put away/); assert.match(out, /not set up/);
});

test("what the suite does not take for a failure is none here: a file or a suite left out, a test still to be written", t => {
  const { status, out } = run(t, { "suite.test.mjs": 'describe("not here", { skip: "no browser" }, () => { test("one", () => assert.fail()); });', "left-out.test.mjs": 'test("not here", { skip: true }, () => assert.fail());', "todo.test.mjs": 'test("later", { todo: true }, () => assert.fail());' }, "--times", "2");
  assert.equal(status, 0, out); assert.equal((out.match(/✔ .*: 2 times, 0 red/g) ?? []).length, 3, out);
});

test("when the time is over nothing more is started, and it is said which files were left", t => {
  const { status, out } = run(t, { "fine.test.mjs": 'test("fine", () => {});' }, "--seconds", "0");
  assert.equal(status, 0, out); assert.match(out, /– .*fine\.test\.mjs: not run again, the time was over/);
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

test("the unit files are run without the browser's variables: tests that skip by them would look for a browser that is not there", () => {
  const steps = readFileSync(join(repoRoot, ".github/workflows/app.yml"), "utf8").split(/\n(?=      - )/).filter(step => /new-tests\.mjs --kind (unit|browser) --base/.test(step));
  assert.equal(steps.length, 2);
  for (const step of steps) assert.equal(/EVOLOOP_BROWSER_TEST_/.test(step.split(/\n(?=  \S)/)[0]), step.includes("--kind browser"), step);
});
