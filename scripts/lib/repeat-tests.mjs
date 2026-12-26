#!/usr/bin/env node
// Runs the test files somebody names many times over, for .github/workflows/repeat.yml, which says when to use it.
//   REPEAT_KIND=unit|browser REPEAT_FILES="one.test.ts two.test.ts" REPEAT_TIMES=20 node scripts/lib/repeat-tests.mjs [--check]
// All three come from the environment: what a person types into a form on GitHub is then never read by a shell. --check only looks whether they can be run.
// Several runs at once, as in new-tests.mjs. One red run is enough for red; the others are still made, so that the count at the end says how often.
import { realpathSync } from "node:fs";
import { availableParallelism, cpus } from "node:os";
import { fileURLToPath } from "node:url";
import { listBrowserTests, repoRoot } from "./browser-tests.mjs";
import { HOW, INTEGRATION, runManyTimes, unitTests } from "./new-tests.mjs";

/** After this nothing more is started; repeat.yml gives the machine longer. */
export const SECONDS = 40 * 60;
const MOST = 20;

/** What to run, or an error that says what is wrong with what was asked. */
export function asked({ REPEAT_KIND: kind, REPEAT_FILES: named = "", REPEAT_TIMES: count = "" }, root = repoRoot) {
  if (kind !== "unit" && kind !== "browser") throw new Error(`choose unit or browser, not ${JSON.stringify(kind ?? "")}`);
  const times = /^\d{1,2}$/.test(count) ? Number(count) : 0;
  if (times < 1 || times > MOST) throw new Error(`the number of runs is 1 to ${MOST}, not ${JSON.stringify(count)}`);
  const files = [...new Set(named.split(/[\s,]+/).filter(Boolean))];
  if (!files.length) throw new Error("no test file is named: give paths from the root of the repository, with spaces between them");
  const browser = new Set(listBrowserTests(root)), unit = new Set([...unitTests(root)].filter(path => !browser.has(path) && !INTEGRATION.test(path)));
  const [mine, other] = kind === "unit" ? [unit, browser] : [browser, unit];
  const wrong = files.filter(file => !mine.has(file)).map(file => {
    if (kind === "browser" && unit.has(file) && file.endsWith("-browser.test.ts")) return `${JSON.stringify(file)}, GitHub never runs this browser test: run it on your own machine`;
    if (other.has(file)) return `${JSON.stringify(file)}, it is a ${kind === "unit" ? "browser" : "unit"} test`;
    if (INTEGRATION.test(file)) return `${JSON.stringify(file)}, integration tests share their databases and cannot run beside themselves`;
    const like = [...mine].filter(path => path.endsWith(`/${file.split("/").at(-1)}`)).slice(0, 3);
    return JSON.stringify(file) + (like.length ? `, perhaps ${like.join(" or ")}` : "");
  });
  if (wrong.length) throw new Error(`no ${kind} test file: ${wrong.join("; ")}`);
  return { kind, files, times };
}

/** True when every file ran `times` times, green each time. */
export async function repeat({ kind, files, times }, { seconds = SECONDS, say = console.log } = {}) {
  let made = 0, red = 0; const nothing = new Set(), left = new Map(), all = files.length * times, atOnce = Math.max(1, availableParallelism() - 1);
  say(`${cpus().length} processors, up to ${atOnce} files at once`);
  await runManyTimes(files, { ...HOW[kind], times, seconds, atOnce, say, each: ({ file, number, reds, ran, skipped, took, load }) => {
    made += 1; if (reds.length) red += 1; else if (ran === skipped.length) nothing.add(file);
    for (const name of skipped) left.set(`${file}: ${name}`, (left.get(`${file}: ${name}`) ?? 0) + 1);
    say(`${reds.length ? "✖" : "✔"} run ${number} of ${times} ${file}: ${(took / 1000).toFixed(1)} s, load ${load.toFixed(1)}${skipped.length ? `, ${skipped.length} of ${ran} tests skipped` : ""}${reds.length ? `, red: ${reds.join("; ")}` : ""}`);
  } });
  say(`in all: ${made} of ${all} runs, ${red} red`);
  for (const [name, count] of left) say(`skipped on this machine in ${count} of these runs, so nothing is said about it: ${name}`);
  for (const file of nothing) say(`${file}: every test in it is skipped on this machine, so its runs say nothing`);
  if (made < all) say(`not every run was made: the ${Math.round(seconds / 60)} minutes were over. Name fewer files or fewer runs`);
  return !red && !nothing.size && made === all;
}

const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  let what; try { what = asked(process.env); } catch (error) { console.error(`repeat-tests: ${error.message}`); process.exit(2); }
  if (process.argv.includes("--check")) { console.log(`${what.times} ${what.times === 1 ? "time" : "times"} each:\n${what.files.join("\n")}`); process.exit(0); }
  for (const name of ["REPEAT_KIND", "REPEAT_FILES", "REPEAT_TIMES"]) delete process.env[name]; // The tests see what they see in the suite.
  process.setMaxListeners(0); // Every run adds its own.
  process.exit(await repeat(what) ? 0 : 1);
}
