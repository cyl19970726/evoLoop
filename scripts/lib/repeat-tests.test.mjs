import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { listBrowserTests, repoRoot } from "./browser-tests.mjs";
import { SECONDS, asked } from "./repeat-tests.mjs";

const REPEAT = "scripts/lib/repeat-tests.mjs", QUICK = "scripts/lib/test-groups.test.mjs";
const read = path => readFileSync(join(repoRoot, path), "utf8");
const node = (args, more = {}) => {
  const env = { ...process.env, ...more }; delete env.NODE_TEST_CONTEXT;
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: repoRoot, env, encoding: "utf8", timeout: 60_000 });
  return { status, out: stdout + stderr };
};
/** Runs test files that are written here, which no list of the repository names. */
function repeat(t, sources, times, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "repeat-tests-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = Object.entries(sources).map(([name, source]) => { writeFileSync(join(dir, name), `import assert from "node:assert/strict"; import { mkdirSync } from "node:fs"; import { test } from "node:test";\n${source}\n`); return join(dir, name); });
  writeFileSync(join(dir, "go.mjs"), `import { repeat } from ${JSON.stringify(new URL("./repeat-tests.mjs", import.meta.url).href)}; process.setMaxListeners(0); process.exit(await repeat(${JSON.stringify({ kind: "unit", files, times })}, ${JSON.stringify(options)}) ? 0 : 1);`);
  return node([join(dir, "go.mjs")]);
}

test("every run is told with its time and the load, one red is enough, and the runs after it are still made and counted", t => {
  const third = 'const mine = () => { for (let n = 1; ; n += 1) try { mkdirSync(new URL(`./run-${n}`, import.meta.url)); return n; } catch {} };\ntest("now and then", () => assert.notEqual(mine(), 3, "the third is late"));';
  const { status, out } = repeat(t, { "sometimes.test.mjs": third, "always.test.mjs": 'test("fine", () => {});' }, 5);
  assert.equal(status, 1, out);
  const lines = name => out.split("\n").filter(line => new RegExp(`^[✔✖] run \\d of 5 .*${name}: \\d+\\.\\d s, load \\d+\\.\\d`).test(line));
  assert.deepEqual(lines("sometimes.test.mjs").map(line => line.slice(6, 7)).sort(), ["1", "2", "3", "4", "5"], out);
  assert.equal(lines("sometimes.test.mjs").filter(line => line.startsWith("✖") && line.includes("now and then")).length, 1, out); assert.equal(lines("always.test.mjs").filter(line => line.startsWith("✔")).length, 5, out);
  assert.match(out, /the third is late/); assert.match(out, /sometimes\.test\.mjs: 5 times, 1 red/); assert.match(out, /in all: 10 of 10 runs, 1 red\n/);
  assert.match(out, /^\d+ processors, up to \d+ files at once/m);
});

test("green is only what ran as often as was asked, and ran at all on this machine", t => {
  const fine = { "fine.test.mjs": 'test("fine", () => {});' };
  assert.equal(repeat(t, fine, 2).status, 0);
  const late = repeat(t, fine, 2, { seconds: 0 }); assert.equal(late.status, 1, late.out); assert.match(late.out, /in all: 0 of 2 runs, 0 red\n/); assert.match(late.out, /not every run was made.*fewer files or fewer runs/);
  const skipped = repeat(t, { "elsewhere.test.mjs": 'test("one", { skip: "only on a Mac" }, () => {}); test("two", { skip: true }, () => {});' }, 2);
  assert.equal(skipped.status, 1, skipped.out); assert.match(skipped.out, /elsewhere\.test\.mjs: every test in it is skipped on this machine/);
  // Green, but it says which tests that does not speak for: the one somebody asks about may be among them.
  const half = repeat(t, { "half.test.mjs": 'test("only there", { skip: "only on a Mac" }, () => {}); test("two", () => {});' }, 3);
  assert.equal(half.status, 0, half.out); assert.match(half.out, /1 of 2 tests skipped/); assert.match(half.out, /in all: 3 of 3 runs, 0 red\nskipped on this machine in 3 of these runs, .*half\.test\.mjs: only there\n/);
});

test("what is asked for has to be there: a kind, test files of that kind and one to twenty runs", () => {
  const browser = listBrowserTests()[0], as = (KIND, FILES, TIMES = "2") => () => asked({ REPEAT_KIND: KIND, REPEAT_FILES: FILES, REPEAT_TIMES: TIMES });
  assert.deepEqual(as("unit", ` ${QUICK},  scripts/lib/new-tests.test.mjs ${QUICK}\n`, "20")(), { kind: "unit", files: [QUICK, "scripts/lib/new-tests.test.mjs"], times: 20 });
  assert.deepEqual(as("browser", browser)(), { kind: "browser", files: [browser], times: 2 });
  assert.throws(as("unit", `${QUICK} scripts/lib/not-there.test.mjs`), /no unit test file: "scripts\/lib\/not-there\.test\.mjs"/);
  assert.throws(as("unit", "test-groups.test.mjs"), /"test-groups\.test\.mjs", perhaps scripts\/lib\/test-groups\.test\.mjs/);
  assert.throws(as("unit", browser), /it is a browser test/); assert.throws(as("browser", QUICK), /it is a unit test/);
  assert.throws(as("browser", "apps/workbench/test/shell-browser.test.ts"), /GitHub never runs this browser test/);
  assert.throws(as("unit", "tests/integration/store.test.ts"), /integration tests share their databases/);
  for (const files of ["", " , ", undefined]) assert.throws(as("unit", files), /no test file is named/);
  for (const files of ["scripts/lib/*.test.mjs", "$(touch x)", "--list", "/etc/hosts", `./${QUICK}`]) assert.throws(as("unit", files), /no unit test file/, files);
  for (const times of ["0", "21", "-1", "1.5", "", "1e1", "ten", undefined]) assert.throws(() => asked({ REPEAT_KIND: "unit", REPEAT_FILES: QUICK, REPEAT_TIMES: times }), /1 to 20/, String(times));
  for (const kind of ["integration", "", undefined]) assert.throws(as(kind, QUICK), /unit or browser/);
});

test("the command stops before it runs anything when a name is wrong, and only looks when told to", () => {
  const wrong = node([REPEAT, "--check"], { REPEAT_KIND: "unit", REPEAT_FILES: "nope.test.ts", REPEAT_TIMES: "2" });
  assert.equal(wrong.status, 2, wrong.out); assert.match(wrong.out, /^repeat-tests: no unit test file: "nope\.test\.ts"\n$/);
  const good = { REPEAT_KIND: "unit", REPEAT_FILES: "scripts/lib/left-open.test.mjs", REPEAT_TIMES: "1" };
  const look = node([REPEAT, "--check"], good); assert.equal(look.status, 0, look.out); assert.match(look.out, /^1 time each:\nscripts\/lib\/left-open\.test\.mjs\n$/);
  const ran = node([REPEAT], good); assert.equal(ran.status, 0, ran.out); assert.match(ran.out, /in all: 1 of 1 runs, 0 red/);
});

const plain = path => read(path).replace(/^ *#.*\n/gm, ""), stepsOf = text => text.split("    steps:\n")[1].trimEnd().split(/\n(?=      - )/);

test("the workflow is started by hand only, may only read, and what is typed into its form never becomes part of a command", () => {
  const workflow = plain(".github/workflows/repeat.yml");
  // From `on:` to the job without a gap, so that no other trigger, permission or job can stand between or after.
  assert.match(workflow, /^on:\n  workflow_dispatch:\n    inputs:\n(?:      .*\n)+\npermissions:\n  contents: read\n\nconcurrency:\n  group: repeat\n  cancel-in-progress: false\n  queue: max\n\njobs:\n  repeat:\n(?:    .*\n)+$/m);
  assert.equal(workflow.match(/permissions:/g).length, 1); assert.doesNotMatch(workflow, /secrets\.|github\.token|GITHUB_TOKEN|continue-on-error/);
  // The form's words stand in the title of the run, in `if:` and in `env:`. Every command is one line and holds no expression at all.
  for (const line of workflow.split("\n").filter(line => /inputs\./.test(line))) assert.match(line, /^(run-name: .*|      - if: inputs\.kind == '(unit|browser)'|          REPEAT_(KIND|FILES|TIMES): \$\{\{ inputs\.\w+ \}\})$/);
  for (const line of workflow.split("\n").filter(line => /\brun:/.test(line))) { assert.match(line, /run: (node|npm) /); assert.doesNotMatch(line, /\$\{\{/); }
  // The machine ends the job without a word about the tests, so the script has to be over first: its time, the last file's six minutes, ten to install and build.
  assert.ok(Number(/timeout-minutes: (\d+)/.exec(workflow)[1]) * 60 >= SECONDS + 360 + 600);
});

test("a wrong name stops before anything is installed, and then each kind is run as the pull request's own repeated runs are", () => {
  const workflow = plain(".github/workflows/repeat.yml"), steps = stepsOf(workflow);
  const form = ["KIND", "FILES", "TIMES"].map(name => `          REPEAT_${name}: \${{ inputs.${name.toLowerCase()} }}`).join("\n");
  const newTests = /^  new-tests:\n(?:    .*\n|\n)*/m.exec(plain(".github/workflows/app.yml"))[0], theirs = stepsOf(newTests);
  // Step for step what `new-tests` in app.yml does: change both. Only what is run differs, and who says so.
  const run = "node scripts/lib/repeat-tests.mjs", expected = theirs.map(step => step
    .replace("if: steps.files.outputs.any && matrix.kind ==", "if: inputs.kind ==").replace("- if: steps.files.outputs.any\n        ", "- ")
    .replace(/^      - id: files\n[^]*$/, `      - run: ${run} --check\n        env:\n${form}`)
    .replace(/run: node scripts\/lib\/new-tests\.mjs --kind \w+ --base "\$BASE"(?:\n        env:)?/, `run: ${run}\n        env:\n${form}`));
  assert.deepEqual(steps, expected); assert.equal(steps.filter(step => step.includes(`run: ${run}\n`)).length, 2);
  const database = /TEST_DATABASE_URL: .*/.exec(newTests)[0], before = workflow.slice(workflow.indexOf("\njobs:\n"), workflow.indexOf("    steps:\n"));
  assert.ok(before.endsWith(`    env:\n      ${database}\n`), before); assert.doesNotMatch(before, /EVOLOOP_/);
});

test("its job has none of the names a merge waits for", () => {
  const jobs = path => [...read(path).split("\njobs:\n")[1].matchAll(/^  ([\w-]+):$/gm)].map(([, name]) => name);
  const others = readdirSync(join(repoRoot, ".github/workflows")).filter(name => name !== "repeat.yml").flatMap(name => jobs(`.github/workflows/${name}`));
  assert.ok(others.includes("app") && others.includes("docs")); assert.deepEqual(jobs(".github/workflows/repeat.yml"), ["repeat"]); assert.ok(!others.includes("repeat"));
  assert.doesNotMatch(read(".github/workflows/repeat.yml"), /^    name:/m); // A name of its own would be the one that is shown.
});
