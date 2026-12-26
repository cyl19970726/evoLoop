#!/usr/bin/env node
// Runs the unit test files, each in a process of its own, as `node --test` does, with one thing more: a file that gives no new result for too long, and
// does not exit, is stopped, is red and is named, and the others still run. `node --test --test-timeout` ends a test and not its file: one that left a
// service open kept the whole run going until CI cancelled it, with no failure in the log (#991).
//   node scripts/lib/unit-test-runner.mjs [--silence-limit=<s>] [--stop-grace=<s>] [--test-concurrency=<n>] [options of node] <files…>
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readSync, realpathSync, rmSync } from "node:fs";
import { availableParallelism, constants, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Seconds a file may go without a new result: from its start to the first, from one to the next, and from the last until it is gone. How long it takes in
 * all does not count, and what it prints is no result. At least three times the longest silence in CI, which each run prints for every file.
 */
export const SILENCE_LIMIT = 600;
/** Seconds between asking it to stop and ending it. */
const STOP_GRACE = 5;

/** What a file prints is kept in parts of this many bytes: the first, and the last two. */
const KEPT = 1024 ** 2;

const COUNTS = { tests: "tests", suites: "suites", passed: "pass", failed: "fail", cancelled: "cancelled", skipped: "skipped", todo: "todo" };
const wait = ms => new Promise(done => setTimeout(done, ms));

/** A file leads a process group, so what it started goes with it. The group is there as long as anybody is in it, and its id is not given out again before. */
const signal = (pid, name) => { try { process.kill(-pid, name); return true; } catch (error) { return error.code === "EPERM"; } };
async function endGroup(pid, grace) {
  for (const [name, ms] of [["SIGTERM", grace * 1000], ["SIGKILL", 5000]]) {
    signal(pid, name);
    for (const until = Date.now() + ms; Date.now() < until; await wait(50)) if (!signal(pid, 0)) return;
  }
}

/**
 * What the reporter writes down, read on from where the last reading ended. A line only half there waits for the next. `moments` are when results were
 * found there, by the clock of this process: a test may set its own. While the computer sleeps that clock goes on.
 */
function follow(path) {
  const lines = [], moments = [], chunk = Buffer.alloc(65_536); let fd = null, rest = Buffer.alloc(0);
  return { lines, moments, close: () => { if (fd !== null) closeSync(fd); }, read() {
    if (fd === null) { if (!existsSync(path)) return; fd = openSync(path, "r"); }
    const known = lines.length;
    for (let size; (size = readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      const parts = Buffer.concat([rest, chunk.subarray(0, size)]), end = parts.lastIndexOf(10) + 1; rest = Buffer.from(parts.subarray(end));
      for (const line of parts.subarray(0, end).toString().split("\n")) if (line) lines.push(JSON.parse(line));
    }
    if (lines.slice(known).some(line => line.ended)) moments.push(performance.now());
  } };
}

/** The beginning and the end of what a file prints: one that prints without end must not fill the memory. */
function transcript() {
  const parts = []; let left = 0;
  return { add(chunk) {
    if (!parts.length || parts.at(-1).bytes >= KEPT) { parts.push({ bytes: 0, chunks: [] }); if (parts.length > 3) left += parts.splice(1, 1)[0].bytes; }
    parts.at(-1).chunks.push(chunk); parts.at(-1).bytes += chunk.length;
  }, text: () => Buffer.concat(parts.flatMap(({ chunks }, index) => index === 1 && left ? [Buffer.from(`\n……中间省了 ${Math.ceil(left / KEPT)} MB……\n`), ...chunks] : chunks)).toString() };
}

async function runFile(file, { options, limit, grace, events, running }) {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const at = performance.now(), printed = transcript(), reporter = new URL("./unit-test-reporter.mjs", import.meta.url); reporter.searchParams.set("to", events);
  const child = spawn(process.execPath, [...options, `--import=${reporter}`, "--test-reporter=spec", "--test-reporter-destination=stdout", `--test-reporter=${reporter}`, "--test-reporter-destination=stdout", file],
    { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", printed.add);
  const closed = new Promise(done => child.once("close", done));
  const ended = new Promise(done => { child.once("error", error => done(`起不来：${error.message}`)); child.once("exit", (code, name) => done(code === 0 ? null : name ? `被 ${name} 停掉` : `退出码 ${code}`)); });
  if (child.pid) running.set(file, child.pid);
  const written = follow(events);
  let gone = false, stuck = false; void ended.then(() => { gone = true; });
  while (!gone && !stuck) { await Promise.race([ended, wait(250)]); written.read(); stuck = !gone && performance.now() - (written.moments.at(-1) ?? at) >= limit * 1000; }
  if (stuck) await endGroup(child.pid, grace);
  const died = await ended;
  // Something it left running may hold on to its output: that is not waited for.
  await Promise.race([closed, new Promise(done => setTimeout(done, 1000).unref())]); child.stdout.destroy(); child.stderr.destroy(); running.delete(file);
  written.read(); written.close();
  const over = performance.now(), moments = [at, ...written.moments, over], silence = Math.max(...moments.slice(1).map((moment, index) => moment - moments[index]));
  return { file, stuck, died, seconds: (over - at) / 1000, silence: silence / 1000, said: printed.text(), lines: written.lines };
}

/**
 * How a file came out, counted as `node --test` counts: one without tests, one that died of itself and one that was stopped are a test each. A test that
 * failed makes it red whatever its exit code says. Without a summary Node may not have reported all: then what was heard as the tests ended goes for the rest.
 */
function judge({ file, stuck, died, lines }, limit) {
  const summary = lines.find(line => line.counts), reported = lines.filter(line => line.counted), names = reported.map(({ name }) => name), began = new Map();
  const unreported = summary ? [] : lines.filter(({ type, name }) => { const at = type === "test" ? names.indexOf(name) : 0; if (type === "test" && at >= 0) names.splice(at, 1); return at < 0; });
  const results = [...reported, ...unreported.map(({ name, threw }) => threw === undefined ? { counted: "passed" } : { counted: "failed", failed: name, why: threw })];
  const counts = Object.fromEntries(Object.keys(COUNTS).map(name => [name, summary?.counts[name] ?? results.filter(({ counted }) => counted === name).length]));
  if (!summary) counts.tests = results.length - counts.suites;
  const failures = results.filter(({ failed }) => failed !== undefined);
  for (const { began: id, name, ended } of lines) { if (id) began.set(id, name); if (ended) began.delete(ended); }
  const problem = stuck ? `这个文件 ${limit} 秒没有新的结果，也没退出：${file}` : died && !failures.length ? `${file}：${died}` : null;
  if (problem) { counts.tests += 1; counts.failed += 1; }
  else if (!counts.tests && !counts.suites) { counts.tests += 1; counts.passed += 1; }
  return { counts, failures, problem, cut: !summary, unfinished: [...began.values()], red: !!(stuck || died || failures.length || summary?.success === false) };
}

export async function runUnitTests(files, { options = [], limit = SILENCE_LIMIT, grace = STOP_GRACE, concurrency = Math.max(1, availableParallelism() - 1), say = console.log } = {}) {
  const queue = [...new Set(files)], running = new Map(), results = [], dir = mkdtempSync(join(tmpdir(), "unit-tests-"));
  let stopping = null;
  const stop = name => {
    stopping ??= (async () => {
      const left = [...running]; queue.length = 0;
      say(`被 ${name} 叫停。还在跑：${left.map(([file]) => file).join("、") || "没有"}`);
      await Promise.all(left.map(([, pid]) => endGroup(pid, grace))); process.exit(128 + constants.signals[name]);
    })();
  };
  // Not left behind either when this process itself goes wrong.
  const last = () => { for (const pid of running.values()) signal(pid, "SIGKILL"); rmSync(dir, { recursive: true, force: true }); };
  const stops = ["SIGINT", "SIGTERM", "SIGHUP"].map(name => [name, () => stop(name)]);
  for (const [name, act] of stops) process.on(name, act); process.on("exit", last);
  let next = 0;
  const work = async () => {
    for (let file; (file = queue.shift()) !== undefined;) {
      const result = await runFile(file, { options, limit, grace, running, events: join(dir, `${next += 1}.jsonl`) });
      if (stopping) return stopping;
      const judged = judge(result, limit); results.push({ ...result, ...judged });
      say(`\n${judged.red ? "✖" : "✔"} ${file}（${result.seconds.toFixed(1)} 秒）\n${result.said.trimEnd()}`);
      if (judged.problem) say(`✖ ${judged.problem}`);
      if (judged.cut) {
        for (const { failed, why } of judged.failures) say(`✖ ${failed}\n${why.replace(/^/gm, "  ")}`);
        if (judged.unfinished.length) say(`还没完的测试：${judged.unfinished.join("、")}`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, work));
  for (const [name, act] of stops) process.off(name, act); process.off("exit", last); last();

  const red = results.filter(result => result.red), stuck = red.filter(result => result.stuck);
  if (red.length) say(`\n红的文件 ${red.length} 个：`);
  for (const { file, died, stuck: late, failures } of red) say([`✖ ${file}${failures.length || late ? "" : `：${died ?? "没有全过"}`}`, ...failures.map(({ failed, why }) => `  ✖ ${failed}：${why.split("\n")[0]}`)].join("\n"));
  if (stuck.length) say(`\n没退出的文件 ${stuck.length} 个：\n${stuck.map(({ problem }) => `✖ ${problem}`).join("\n")}`);
  // For whoever sets the limit: `gh run view --log` has this line of every run.
  const tenth = value => Math.round(value * 10) / 10;
  say(`\nunit test files, [tests, seconds, longest silence]: ${JSON.stringify(Object.fromEntries(results.sort((a, b) => b.silence - a.silence).map(({ file, counts, seconds, silence }) => [file, [counts.tests, tenth(seconds), tenth(silence)]])))}`);
  for (const [name, word] of Object.entries(COUNTS)) say(`ℹ ${word} ${results.reduce((sum, { counts }) => sum + counts[name], 0)}`);
  say(`ℹ files ${results.length}`);
  return results.length > 0 && !red.length;
}

const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  const own = { "silence-limit": "limit", "stop-grace": "grace", "test-concurrency": "concurrency" }, settings = {}, options = [], files = [];
  for (const arg of process.argv.slice(2)) {
    const [, name, value] = /^--([\w-]+)=(.*)$/.exec(arg) ?? [];
    if (own[name]) { if (!(Number(value) > 0)) { console.error(`${arg}：要写一个大于 0 的数`); process.exit(1); } settings[own[name]] = Number(value); }
    else if (arg.startsWith("-")) options.push(arg); else files.push(arg);
  }
  if (!files.length) { console.error("没有要跑的测试文件"); process.exit(1); }
  process.exitCode = await runUnitTests(files, { ...settings, options }) ? 0 : 1;
}
