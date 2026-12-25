#!/usr/bin/env node
// Discovers the browser tests that `npm run test:browser` runs, so adding one never means editing package.json: the old
// one-line list of files made every PR that added a browser test conflict with every other (#469 and #470 did, on 2026-11-16).
// npm runs the discovered files with --run. Without it, print the list for inspection.
// --shard-index <i> --shard-count <n> (i from 0) keeps one of n groups of the list; CI runs each group in a job of its own.
// Prints repo-relative paths, one per line, sorted.
//
// The rule: a browser test that CI runs is a file named `apps/workbench/test/**/<name>-ci-browser.test.ts`. The other
// `*-browser.test.ts` files in that directory are local-only and stay out of CI, exactly as before.
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const TEST_DIR = "apps/workbench/test";
export const CI_PATTERN = /-ci-browser\.test\.ts$/;

// The tests CI already ran by name before discovery existed and whose names do not end in `-ci-browser`. This list is
// frozen: do NOT add to it, name a new test `<name>-ci-browser.test.ts` instead. An entry whose file is gone is an error.
export const LEGACY = [
  "apps/workbench/test/button-colors-browser.test.ts",
  "apps/workbench/test/flow-view-browser.test.ts",
  "apps/workbench/test/runtime-fault-display-browser.test.ts",
  "apps/workbench/test/session-live-shape-browser.test.ts",
  "apps/workbench/test/task-used-waits-browser.test.ts",
  "apps/workbench/test/theme-switch-browser.test.ts",
];

function walk(dir, out) {
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (CI_PATTERN.test(name)) out.push(path);
  }
  return out;
}

const exists = path => { try { return statSync(path).isFile(); } catch { return false; } };

/** Browser test files `test:browser` runs under `root`, as repo-relative posix paths. */
export function listBrowserTests(root = repoRoot) {
  const dir = join(root, TEST_DIR);
  const found = walk(dir, []).map(path => relative(root, path).split(sep).join("/"));
  const missing = LEGACY.filter(path => !exists(join(root, path)));
  if (missing.length) throw new Error(`legacy browser tests are missing: ${missing.join(", ")}`);
  return [...new Set([...LEGACY, ...found])].sort();
}

/** An empty or garbled list must fail instead of running fewer tests. */
export function assertValidList(list) {
  if (!Array.isArray(list) || list.length === 0) throw new Error("browser test discovery found no tests; test:browser would silently skip them all");
  const bad = list.filter(path => typeof path !== "string" || !/^apps\/workbench\/test\/[\w./-]+-browser\.test\.ts$/.test(path));
  if (bad.length) throw new Error(`browser test discovery produced unparsable entries: ${bad.slice(0, 3).join(", ")}`);
  if (new Set(list).size !== list.length) throw new Error("browser test discovery produced duplicate entries");
  return list;
}

/** Seconds each file took in CI, from the table the runner prints. Only the balance of the groups depends on it. */
export const TIMES_FILE = "scripts/lib/browser-test-times.json";
export const readTimes = (root = repoRoot) => JSON.parse(readFileSync(join(root, TIMES_FILE), "utf8"));

/**
 * `files` in `count` groups of about equal recorded time, longest first into the lightest group. Every file is in exactly one
 * group, whether it has a time or not (a new test counts as the median one), and each job computes the same groups.
 * The desktop client's files (`desktop-*`) are long and alike, so they are dealt first, each to the lightest of the groups that
 * have the fewest of them: no group gets a second while one has none.
 */
export function splitBrowserTests(files, count, seconds) {
  if (!Number.isInteger(count) || count < 1 || count > files.length)
    throw new Error(`cannot split ${files.length} browser test files into ${count} groups`);
  const known = Object.values(seconds).sort((a, b) => a - b), median = known[known.length >> 1] ?? 1;
  const of = file => seconds[file] ?? median;
  const dealtFirst = file => Number(file.includes("/desktop-"));
  const groups = Array.from({ length: count }, () => ({ total: 0, first: 0, files: [] }));
  for (const file of [...files].sort((a, b) => dealtFirst(b) - dealtFirst(a) || of(b) - of(a) || (a < b ? -1 : 1))) {
    const held = group => dealtFirst(file) ? group.first : 0;
    const lightest = groups.reduce((best, group) => held(group) < held(best) || held(group) === held(best) && group.total < best.total ? group : best);
    lightest.first += dealtFirst(file);
    lightest.files.push(file);
    lightest.total += of(file);
  }
  return groups.map(group => group.files.sort());
}

/** The group the arguments ask for, or every file when they ask for none. Half a request or a wrong one fails. */
export function selectShard(files, args, seconds) {
  const value = name => args.includes(name) ? Number(args[args.indexOf(name) + 1] || NaN) : undefined;
  const index = value("--shard-index"), count = value("--shard-count");
  if (index === undefined && count === undefined) return files;
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || index >= count)
    throw new Error("give --shard-index <i> and --shard-count <n> together, with 0 <= i < n");
  return splitBrowserTests(files, count, seconds)[index];
}

const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  const rootArg = process.argv.indexOf("--root");
  const root = rootArg > 0 ? resolve(process.argv[rootArg + 1]) : repoRoot;
  // Any failure exits non-zero before emitting a partial list.
  try {
    const all = assertValidList(listBrowserTests(root));
    const sharded = process.argv.some(arg => arg.startsWith("--shard"));
    const files = sharded ? selectShard(all, process.argv, readTimes(root)) : all;
    if (process.argv.includes("--run")) {
      console.log(`browser-tests: running ${files.length} of ${all.length} files`);
      const { runBrowserTests } = await import("./browser-test-runner.mjs");
      process.exitCode = await runBrowserTests(files, { cwd: root }) ? 0 : 1;
    } else {
      process.stdout.write(files.map(path => `${path}\n`).join(""));
    }
  } catch (error) {
    process.stderr.write(`browser-tests: ${error.message}\n`);
    process.exitCode = 1;
  }
}
