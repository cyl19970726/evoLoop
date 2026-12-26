#!/usr/bin/env node
// Runs the test files a pull request adds or changes many times over, several at once. A test that is red once in four runs passes the suite
// most of the time, gets into main, and is then red on everybody else's pull request. Red here means: this test does not say the same thing
// twice, make it so before it goes in.
//   node scripts/lib/new-tests.mjs --kind unit|browser [--base <commit>] [--times 12] [--seconds 180] [--list] [file ...]
// Files named take the place of the ones that differ from --base; --list only prints which would run. Integration tests are left out: their files share databases and cannot run beside themselves.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "node:test";
import { listBrowserTests, repoRoot } from "./browser-tests.mjs";

const INTEGRATION = /^(tests\/integration|packages\/adapter-postgres\/test)\//;
const git = (root, ...args) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: root, encoding: "utf8" });

/** Test files of `kind` that differ between where this branch left `base` and now. Removed ones are not run. `unit` is every test CI runs without a browser or a database of its own. */
export function changedTests(kind, base, root = repoRoot, unit = unitTests(root)) {
  const changed = git(root, "diff", "--name-only", "--diff-filter=d", `${base}...HEAD`).split("\n").filter(path => /\.test\.(ts|mjs)$/.test(path));
  const browser = new Set(listBrowserTests(root));
  return changed.filter(path => kind === "browser" ? browser.has(path) : unit.has(path) && !browser.has(path) && !INTEGRATION.test(path));
}

/** What `npm run test:unit` runs, read from its own words in package.json, so the two never part. */
export function unitTests(root = repoRoot) {
  const words = JSON.parse(git(root, "show", "HEAD:package.json")).scripts["test:unit"];
  const list = execFileSync("sh", ["-c", `files=$(node scripts/lib/script-tests.mjs); printf '%s\\n' ${words.slice(words.lastIndexOf("--test-timeout")).replace(/^\S+/, "")}`], { cwd: root, encoding: "utf8" });
  return new Set(list.split("\n").filter(Boolean));
}

const once = async (file, { cwd, execArgv, timeout }) => {
  const reds = [], started = Date.now(); let count = 0, said = "";
  const tests = run({ files: [file], cwd, isolation: "process", execArgv, timeout });
  // A file in which nothing ran is reported as one passed test with the name of the file.
  tests.on("test:pass", ({ name, details }) => { if (details.type !== "suite" && name !== file && !name.endsWith(`/${file}`)) count += 1; });
  tests.on("test:fail", ({ name, details }) => { if (details.type !== "suite" && details.error?.failureType !== "subtestsFailed") reds.push({ name, why: String(details.error?.cause?.stack ?? details.error?.cause ?? details.error) }); });
  tests.on("test:stderr", ({ message }) => { said = (said + message).slice(-4000); });
  for await (const _ of tests); // Reads to the end: the run is over when its events are.
  // A file that does not start says why only on stderr; node reports it as "test failed".
  if (!count && !reds.some(({ name }) => name !== file && !name.endsWith(`/${file}`))) reds.splice(0, reds.length, { name: "(no test ran)", why: said.trim() || "nothing on stderr" });
  return { file, reds, count, took: Date.now() - started };
};

/**
 * Every file up to `times` times, in turn, as many at once as the suite runs. A file is not started again when it would probably not be over
 * within `seconds`; every file runs at least once. Says nothing of a file it ran only once: the suite has done that much.
 */
export async function runManyTimes(files, { cwd = repoRoot, times = 12, seconds = 180, atOnce = Math.max(1, availableParallelism() - 1), execArgv = ["--import", "tsx"], timeout = 400_000, say = console.log } = {}) {
  const runs = new Map(files.map(file => [file, []])), begun = new Map(files.map(file => [file, 0])), started = Date.now();
  const next = () => {
    const left = seconds * 1000 - (Date.now() - started);
    const may = files.filter(file => begun.get(file) < times && (begun.get(file) === 0 || Math.max(0, ...runs.get(file).map(({ took }) => took)) < left));
    return may.sort((a, b) => begun.get(a) - begun.get(b))[0];
  };
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (let file = next(); file; file = next()) { begun.set(file, begun.get(file) + 1); runs.get(file).push(await once(file, { cwd, execArgv, timeout })); }
  }));
  let good = true;
  for (const [file, all] of runs) {
    const path = relative(cwd, file) || file, red = all.filter(one => one.reds.length), slowest = Math.round(Math.max(...all.map(one => one.took)) / 1000);
    say(`${red.length ? "✖" : "✔"} ${path}: ${all.length} times, ${red.length} red, at most ${slowest} s`);
    if (!red.length) continue;
    good = false;
    const names = new Map(); for (const one of red) for (const { name, why } of one.reds) names.set(name, [...names.get(name) ?? [], why]);
    for (const [name, whys] of names) say(`    red ${whys.length} of ${all.length}: ${name}\n${whys[0].split("\n").slice(0, 14).map(line => `      ${line}`).join("\n")}`);
  }
  return good;
}

const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  const args = process.argv.slice(2), value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const kind = value("--kind"), named = args.filter((arg, at) => !arg.startsWith("--") && !args[at - 1]?.startsWith("--"));
  if (kind !== "unit" && kind !== "browser") { console.error("new-tests: give --kind unit or --kind browser"); process.exit(2); }
  const files = named.length ? named : changedTests(kind, value("--base") ?? "origin/main");
  if (args.includes("--list")) { process.stdout.write(files.map(file => `${file}\n`).join("")); process.exit(0); }
  if (!files.length) { console.log(`new-tests: no ${kind} test file is added or changed`); process.exit(0); }
  const options = kind === "browser" ? { timeout: 240_000 } : { execArgv: ["--import", "tsx", "--import", "./scripts/lib/left-open.mjs"] };
  const good = await runManyTimes(files, { ...options, times: Number(value("--times") ?? 12), seconds: Number(value("--seconds") ?? 180) });
  if (!good) console.error("new-tests: a test that is red in some of these runs depends on time, on order or on the machine. Make it wait for the thing it is about; waiting longer only hides it.");
  process.exit(good ? 0 : 1);
}
