import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { LEGACY, assertValidList, listBrowserTests, readTimes, repoRoot, selectShard, splitBrowserTests } from "./browser-tests.mjs";

// The set CI ran before discovery existed (the old one-line list in package.json); it must not change.
const BEFORE = [
  "apps/workbench/test/button-colors-browser.test.ts",
  "apps/workbench/test/chunk-retention-ci-browser.test.ts",
  "apps/workbench/test/delivery-link-ci-browser.test.ts",
  "apps/workbench/test/flow-view-browser.test.ts",
  "apps/workbench/test/runtime-fault-display-browser.test.ts",
  "apps/workbench/test/focus-ring-ci-browser.test.ts",
  "apps/workbench/test/key-pages-ci-browser.test.ts",
  "apps/workbench/test/session-live-shape-browser.test.ts",
  "apps/workbench/test/task-used-waits-browser.test.ts",
  "apps/workbench/test/theme-switch-browser.test.ts",
];

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "browser-tests-"));
  for (const path of files) { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), ""); }
  return root;
}

test("discovery finds every browser test CI ran before, and nothing else", () => {
  const found = listBrowserTests(repoRoot);
  for (const path of BEFORE) assert.ok(found.includes(path), `${path} must still run`);
  // Anything new must follow the naming rule; a file that is neither legacy nor `-ci-browser` would be a leak.
  for (const path of found.filter(path => !BEFORE.includes(path))) assert.match(path, /-ci-browser\.test\.ts$/);
});

test("a new `-ci-browser` test is discovered without touching any shared list; a local-only browser test is not", () => {
  const root = fixture([...LEGACY, "apps/workbench/test/new-thing-ci-browser.test.ts", "apps/workbench/test/sub/deep-ci-browser.test.ts", "apps/workbench/test/local-only-browser.test.ts", "apps/workbench/test/unit.test.ts"]);
  try {
    const found = listBrowserTests(root);
    assert.ok(found.includes("apps/workbench/test/new-thing-ci-browser.test.ts"));
    assert.ok(found.includes("apps/workbench/test/sub/deep-ci-browser.test.ts"));
    assert.ok(!found.includes("apps/workbench/test/local-only-browser.test.ts"));
    assert.ok(!found.includes("apps/workbench/test/unit.test.ts"));
    assert.equal(found.length, LEGACY.length + 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a legacy entry whose file is gone fails instead of silently running fewer tests", () => {
  const root = fixture(LEGACY.slice(1));
  try {
    assert.throws(() => listBrowserTests(root), /legacy browser tests are missing/);
    const run = spawnSync(process.execPath, [join(repoRoot, "scripts/lib/browser-tests.mjs"), "--root", root], { encoding: "utf8" });
    assert.notEqual(run.status, 0);
    assert.equal(run.stdout, "", "nothing may be printed when discovery fails");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("an empty, duplicated or garbled list is rejected", () => {
  assert.throws(() => assertValidList([]), /no tests/);
  assert.throws(() => assertValidList(["a-ci-browser.test.ts"]), /unparsable/);
  assert.throws(() => assertValidList([BEFORE[0], BEFORE[0]]), /duplicate/);
  assert.deepEqual(assertValidList(BEFORE), BEFORE);
});

test("package.json test:browser asks discovery instead of listing files", () => {
  const script = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).scripts["test:browser"];
  assert.match(script, /scripts\/lib\/browser-tests\.mjs/);
  assert.doesNotMatch(script, /\.test\.ts\s+\S*\.test\.ts/, "the files must not be listed back on one line");
});

test("however many groups, every file is in exactly one of them, and each job computes the same ones", () => {
  const files = listBrowserTests(), seconds = readTimes();
  // A file added since the times were recorded, and a recorded time whose file is gone.
  const grown = [...files, "apps/workbench/test/not-yet-timed-ci-browser.test.ts"];
  for (const list of [files, grown, files.slice(1)])
    for (let count = 1; count <= 8; count++) {
      const groups = splitBrowserTests(list, count, seconds);
      assert.equal(groups.length, count);
      assert.ok(groups.every(group => group.length), `an empty group at ${count}`);
      assert.deepEqual(groups.flat().sort(), [...list].sort(), `${count} groups`);
      assert.deepEqual(splitBrowserTests([...list].reverse(), count, seconds), groups);
    }
});

test("groups are balanced by recorded time, not by number of files", () => {
  const groups = splitBrowserTests(["a", "b", "c", "d", "e"], 2, { a: 9, b: 3, c: 3, d: 2 });
  // e has no time and counts as the median, 3.
  assert.deepEqual(groups, [["a", "d"], ["b", "c", "e"]]);
});

test("the desktop client's files are dealt one to a group, however the times fall", () => {
  const files = listBrowserTests(), desktop = files.filter(file => file.includes("/desktop-"));
  assert.ok(desktop.length >= 1);
  // However many groups and desktop files there are: no group gets one more while another has two fewer.
  for (const seconds of [readTimes(), {}, Object.fromEntries(desktop.map(file => [file, 1]))])
    for (let count = 1; count <= files.length; count++) {
      const each = splitBrowserTests(files, count, seconds).map(group => group.filter(file => desktop.includes(file)).length);
      assert.ok(Math.max(...each) - Math.min(...each) <= 1, `${count} groups: ${each.join(" ")}`);
    }
});

test("the command line keeps one group, and refuses a request it cannot read", () => {
  const script = join(repoRoot, "scripts/lib/browser-tests.mjs");
  const list = args => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const groups = [0, 1, 2].map(index => list(["--shard-index", String(index), "--shard-count", "3"]));
  assert.ok(groups.every(run => run.status === 0), groups.map(run => run.stderr).join(""));
  assert.deepEqual(groups.flatMap(run => run.stdout.trim().split("\n")).sort(), listBrowserTests());
  for (const args of [["--shard-index", "0"], ["--shard-count", "3"], ["--shard-index", "3", "--shard-count", "3"],
    ["--shard-index", "", "--shard-count", "3"], ["--shard-index", "0", "--shard-count", "1000"]]) {
    const run = list(args);
    assert.notEqual(run.status, 0, args.join(" "));
    assert.equal(run.stdout, "");
  }
  assert.throws(() => selectShard(["a"], ["--shard-index", "-1", "--shard-count", "1"], {}), /together/);
});

test("CI runs every group, and `browser` is green only when all of them are", () => {
  const workflow = readFileSync(join(repoRoot, ".github/workflows/app.yml"), "utf8");
  const job = name => new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n|  #.*\\n)*)`, "m").exec(workflow)?.[1] ?? "";
  const groups = job("browser-shard"), summary = job("browser"), app = job("app");
  // Taken from the matrix itself, so the number of jobs and the number of groups cannot differ.
  assert.match(groups, /npm run test:browser -- --shard-index \$\{\{ strategy\.job-index \}\} --shard-count \$\{\{ strategy\.job-total \}\}/);
  assert.match(groups, /fail-fast: false/);
  assert.doesNotMatch(groups, /continue-on-error|include:|exclude:/);
  assert.match(summary, /if: \$\{\{ always\(\) \}\}/, "a skipped check passes branch protection");
  assert.match(summary, /needs: \[browser-shard\]/);
  assert.match(summary, /RESULT: \$\{\{ needs\.browser-shard\.result \}\}/);
  assert.match(summary, /\[ "\$RESULT" = "success" \]/);
  assert.match(app, /needs: \[unit-shard, integration-shard, browser-shard, new-tests\]/);
});
