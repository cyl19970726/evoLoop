#!/usr/bin/env node
// Which of the unit test files one CI job of several runs. `test:unit` hands it every file, by name, and runs what it prints, one per line.
// Without EVOLOOP_TEST_GROUP that is all of them, as they came. `EVOLOOP_TEST_GROUP=1/3`: the first of three groups of about equal time.
// Node's own --test-shard deals the files in turn by name; the long ones, most of them `own-session-*`, then came to stand in one group,
// which took three times as long as the shortest. Any failure exits non-zero with nothing printed, so the command stops instead of running fewer tests.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { testGroup } from "./integration-groups.mjs";

/** Seconds of the files that take five or more, from the line `unit test file seconds:` of the CI jobs. Only the balance of the groups depends on it. */
export const TIMES_FILE = new URL("./unit-test-times.json", import.meta.url);

/** `files` in `count` groups, longest first into the lightest: each file is in exactly one, and each job computes the same groups. */
export function splitUnitTests(files, count, seconds) {
  if (count > files.length) throw new Error(`cannot split ${files.length} unit test files into ${count} groups`);
  const of = file => seconds[file] ?? 1, groups = Array.from({ length: count }, () => ({ total: 0, files: [] }));
  for (const file of [...files].sort((a, b) => of(b) - of(a) || (a < b ? -1 : 1))) {
    const lightest = groups.reduce((best, group) => group.total < best.total ? group : best);
    lightest.files.push(file); lightest.total += of(file);
  }
  return groups.map(group => group.files);
}

export function unitGroup(files, asked, seconds) {
  // A pattern the shell found nothing for arrives as it was written.
  const missing = files.filter(file => { try { return !statSync(file).isFile(); } catch { return true; } });
  if (missing.length) throw new Error(`no such unit test file: ${missing.slice(0, 3).join(", ")}`);
  // The shell splits what is printed at spaces, and node leaves out in silence a name that then fits no file.
  const odd = files.find(file => !/^[\w./-]+$/.test(file)); if (odd) throw new Error(`a unit test file with this name would not be run: ${odd}`);
  if (!files.length || new Set(files).size !== files.length) throw new Error(files.length ? "a unit test file is named twice" : "no unit test files were named");
  const group = testGroup(asked);
  return group ? splitUnitTests(files, group.total, seconds)[group.index - 1] : files;
}

const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (isMain()) {
  try { process.stdout.write(unitGroup(process.argv.slice(2), process.env.EVOLOOP_TEST_GROUP, JSON.parse(readFileSync(TIMES_FILE, "utf8"))).map(file => `${file}\n`).join("")); }
  catch (error) { process.stderr.write(`unit-group: ${error.message}\n`); process.exitCode = 1; }
}
