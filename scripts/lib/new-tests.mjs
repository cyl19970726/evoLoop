#!/usr/bin/env node
// Runs the test files a pull request adds or changes many times over, several at once. A test that is red once in four runs passes the suite
// most of the time, gets into main, and is then red on everybody else's pull request. Red here means: this test does not say the same thing
// twice, make it so before it goes in.
//   node scripts/lib/new-tests.mjs --kind unit|browser [--base <commit>] [--times 12] [--seconds 180] [--list] [file ...]
// Files named take the place of the ones that differ from --base; --list only prints which would run. Integration tests are left out: their files share databases and cannot run beside themselves.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "node:test";
import { listBrowserTests, repoRoot } from "./browser-tests.mjs";

export const INTEGRATION = /^(tests\/integration|packages\/adapter-postgres\/test)\//;
const git = (root, ...args) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: root, encoding: "utf8" });

/** Test files of `kind` that differ between where this branch left `base` and now. Removed ones are not run. `unit` is every test CI runs without a browser or a database of its own. */
export function changedTests(kind, base, root = repoRoot, unit = unitTests(root)) {
  const changed = git(root, "diff", "--name-only", "--diff-filter=d", `${base}...HEAD`).split("\n").filter(path => /\.test\.(ts|mjs)$/.test(path));
  const browser = new Set(listBrowserTests(root));
  return changed.filter(path => kind === "browser" ? browser.has(path) : unit.has(path) && !browser.has(path) && !INTEGRATION.test(path));
}

/** What `npm run test:unit` runs, read from its own words in package.json, so the two never part. */
export function unitTests(root = repoRoot) {
  const words = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["test:unit"], env = { ...process.env }; delete env.EVOLOOP_TEST_GROUP;
  const list = execFileSync("sh", ["-c", `${words.slice(words.indexOf("files=$("), words.lastIndexOf(" && node "))} && printf '%s\\n' $files`], { cwd: root, env, encoding: "utf8" });
  return new Set(list.split("\n").filter(Boolean));
}

/** How the suite runs a file of each kind. */
export const HOW = { unit: { execArgv: ["--import", "tsx", "--import", "./scripts/lib/left-open.mjs"] }, browser: { timeout: 240_000 } };

const once = async (file, { cwd, execArgv, timeout, fileTimeout }) => {
  const reds = new Map(), started = Date.now(), stop = new AbortController(); const skipped = []; let ran = 0, said = "", late = false;
  const itself = name => name === file || name.endsWith(`/${file}`);
  // `timeout` ends a test, not its file: one that never exits would keep this going until CI cancels the job, without a word about which file it is.
  const clock = setTimeout(() => { late = true; stop.abort(); }, fileTimeout);
  const tests = run({ files: [file], cwd, isolation: "process", execArgv, timeout, signal: stop.signal });
  // A file in which nothing ran is reported as one passed test with the name of the file. A suite that is left out has no tests of its own to report.
  tests.on("test:pass", ({ name, details, skip }) => { if (details.type === "suite" ? skip !== undefined : !itself(name)) { ran += 1; if (skip !== undefined) skipped.push(name); } });
  tests.on("test:fail", ({ name, details, todo }) => {
    if (!itself(name)) ran += 1;
    // A suite that is red only for a test in it says so; red by itself, a hook of it failed.
    if (todo !== undefined || details.error?.failureType === "subtestsFailed") return;
    const { cause, exitCode, signal } = details.error ?? {};
    reds.set(name, itself(name) ? `test file failed${signal ? `, ended by ${signal}` : exitCode ? `, exit code ${exitCode}` : ""}` : String(cause?.stack ?? cause ?? details.error));
  });
  const hear = message => { said = (said + message).slice(-20_000); };
  tests.on("test:stderr", ({ message }) => hear(message));
  tests.on("test:diagnostic", ({ message }) => { if (/^(Error|Warning):/.test(message)) hear(`${message}\n`); }); // An error thrown after the last test is told here only.
  for await (const _ of tests); // Reads to the end: the run is over when its events are.
  clearTimeout(clock);
  // What went wrong with the file itself, rather than in one of its tests, stands beside the tests.
  const own = [...reds.keys()].filter(itself), why = own.map(name => reds.get(name)).join("\n"); for (const name of own) reds.delete(name);
  const last = said.trim().slice(-3000);
  let told = true; // Where the file itself is what is wrong, stderr is its reason. Beside a red test nobody has heard it yet.
  if (late) reds.set("(the file did not exit)", `not over after ${fileTimeout / 1000} s\n${last}`);
  else if (!ran) reds.set("(no test ran)", `${why}\n${last || "nothing on stderr"}`.trim());
  else if (own.length && !reds.size) reds.set("(the file itself)", `${why}\n${last || "nothing on stderr"}`);
  else told = false;
  return { reds, ran, skipped, said: told ? "" : said.trim(), took: Date.now() - started };
};

/**
 * Every file up to `times` times, in turn, as many at once as the suite runs. After `seconds` nothing more is started, nor what would probably not be
 * over by then: the suite has run every file once already. A red is told when it happens, with its reason the first time; how many there were, at the end.
 * `each` hears of every run when it is over, with the load at its start.
 */
export async function runManyTimes(files, { cwd = repoRoot, times = 12, seconds = 180, atOnce = Math.max(1, availableParallelism() - 1), execArgv = ["--import", "tsx"], timeout = 400_000, fileTimeout = 360_000, say = console.log, each = () => {} } = {}) {
  const runs = new Map(files.map(file => [file, { begun: 0, over: 0, slowest: 0, red: 0, names: new Map() }])), ends = Date.now() + seconds * 1000;
  const path = file => relative(cwd, file) || file;
  const next = () => files.filter(file => runs.get(file).begun < times && Date.now() + runs.get(file).slowest < ends).sort((a, b) => runs.get(a).begun - runs.get(b).begun)[0];
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (let file = next(); file; file = next()) {
      const all = runs.get(file), number = all.begun += 1, load = loadavg()[0];
      const { reds, ran, skipped, said, took } = await once(file, { cwd, execArgv, timeout, fileTimeout });
      all.over += 1; all.slowest = Math.max(all.slowest, took); if (reds.size) all.red += 1;
      each({ file: path(file), number, reds: [...reds.keys()], ran, skipped, took, load });
      const news = [...reds.keys()].some(name => !all.names.has(name));
      for (const [name, why] of reds) {
        if (!all.names.has(name)) say(`red: ${path(file)}: ${name}\n${why.split("\n").slice(0, 24).map(line => `      ${line}`).join("\n")}`);
        all.names.set(name, (all.names.get(name) ?? 0) + 1);
      }
      // As the suite shows it: a service that ended by itself is only refused connections to the test, and says why here.
      if (news && said) say(`    on stderr, ${path(file)}:\n${said.split("\n").map(line => `      ${line}`).join("\n")}`);
    }
  }));
  for (const [file, { over, red, slowest, names }] of runs) {
    say(over ? `${red ? "✖" : "✔"} ${path(file)}: ${over} times, ${red} red, at most ${Math.round(slowest / 1000)} s` : `– ${path(file)}: not run again, the time was over`);
    for (const [name, count] of names) say(`    red ${count} of ${over}: ${name}`);
  }
  return [...runs.values()].every(({ red }) => !red);
}

const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  process.setMaxListeners(0); // Every run adds its own.
  const args = process.argv.slice(2), value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const kind = value("--kind"), named = args.filter((arg, at) => !arg.startsWith("--") && !args[at - 1]?.startsWith("--"));
  if (kind !== "unit" && kind !== "browser") { console.error("new-tests: give --kind unit or --kind browser"); process.exit(2); }
  const files = named.length ? named : changedTests(kind, value("--base") ?? "origin/main");
  if (args.includes("--list")) { process.stdout.write(files.map(file => `${file}\n`).join("")); process.exit(0); }
  if (!files.length) { console.log(`new-tests: no ${kind} test file is added or changed`); process.exit(0); }
  const good = await runManyTimes(files, { ...HOW[kind], times: Number(value("--times") ?? 12), seconds: Number(value("--seconds") ?? 180) });
  if (!good) console.error("new-tests: a test that is red in some of these runs depends on time, on order or on the machine. Make it wait for the thing it is about; waiting longer only hides it.");
  process.exit(good ? 0 : 1);
}
