import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkMigrationNumbers, describeConflicts, readMigrationEntries } from "./lib/migration-numbers.mjs";

const pair = (number, stem) => [{ dir: "migrations", name: `${number}_${stem}.mjs` }, { dir: "schema", name: `${number}_${stem}.sql` }];

test("one migration (wrapper and schema sharing number and name) is not a conflict, and the next free number follows the highest", () => {
  const result = checkMigrationNumbers([...pair("068", "role_runtime"), ...pair("069", "document_history"), { dir: "migrations", name: "README.md" }]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.next, "070");
});

test("two different migrations under one number fail, naming every file involved and the next free number", () => {
  const result = checkMigrationNumbers([...pair("069", "document_history"), ...pair("070", "feature_a"), ...pair("070", "feature_b")]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.conflicts, [{ number: "070", files: [
    "migrations/070_feature_a.mjs", "migrations/070_feature_b.mjs", "schema/070_feature_a.sql", "schema/070_feature_b.sql"] }]);
  assert.equal(result.next, "071");
  const text = describeConflicts(result);
  assert.match(text, /number 070/);
  assert.match(text, /schema\/070_feature_b\.sql/);
  assert.match(text, /next free number: 071/);
});

test("a clash in only one directory is still found, and several clashes are all reported in order", () => {
  const result = checkMigrationNumbers([...pair("070", "a"), { dir: "schema", name: "070_other.sql" }, ...pair("072", "c"), ...pair("072", "d")]);
  assert.deepEqual(result.conflicts.map(item => item.number), ["070", "072"]);
  assert.equal(result.next, "073");
});

test("files that are not numbered migrations are ignored", () => {
  assert.equal(checkMigrationNumbers([{ dir: "schema", name: "notes.sql" }, { dir: "schema", name: "70_short.sql" }]).ok, true);
  assert.equal(checkMigrationNumbers([]).next, "001");
});

test("the real repository has unique migration numbers", () => {
  const root = join(import.meta.dirname, "..");
  assert.equal(checkMigrationNumbers(readMigrationEntries(root)).ok, true);
});

function cliFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "evoloop-migno-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const schema = join(root, "packages/adapter-postgres/schema");
  mkdirSync(schema, { recursive: true });
  mkdirSync(join(root, "packages/adapter-postgres/migrations"), { recursive: true });
  mkdirSync(join(root, "scripts/lib"), { recursive: true });
  for (const file of ["check-migration-numbers.mjs", "lib/migration-numbers.mjs"]) {
    copyFileSync(join(import.meta.dirname, file), join(root, "scripts", file));
  }
  const run = (base = "") => spawnSync(process.execPath, [join(root, "scripts/check-migration-numbers.mjs")], {
    encoding: "utf8", env: { ...process.env, MIGRATION_BASE_SHA: base },
  });
  return { root, schema, run };
}

test("the CLI exits non-zero with the conflict in a tree that has one, and zero in one that does not", t => {
  const { schema, run } = cliFixture(t);
  writeFileSync(join(schema, "001_first.sql"), "");
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /unique.*002/);
  writeFileSync(join(schema, "001_second.sql"), "");
  const clash = run();
  assert.equal(clash.status, 1);
  assert.match(clash.stderr, /number 001[\s\S]*001_first\.sql[\s\S]*001_second\.sql[\s\S]*next free number: 002/);
});

test("PR additions must exceed the maximum on the base, including when the PR removes that file", t => {
  const { root, schema, run } = cliFixture(t);
  writeFileSync(join(schema, "001_first.sql"), "");
  writeFileSync(join(schema, "124_existing.sql"), "");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("add", "packages");
  const base = git("write-tree");
  writeFileSync(join(schema, "001_first.sql"), "-- edit an existing path");
  assert.equal(run(base).status, 0, "editing an older migration does not introduce a number");
  writeFileSync(join(schema, "123_late.sql"), "");
  const checkLate = () => {
    const late = run(base);
    assert.equal(late.status, 1);
    assert.match(late.stderr, /123_late[\s\S]*124[\s\S]*next free number: 125/);
  };
  checkLate();
  rmSync(join(schema, "124_existing.sql"));
  checkLate();
  rmSync(join(schema, "123_late.sql"));
  writeFileSync(join(schema, "125_late.sql"), "");
  const forward = run(base);
  assert.equal(forward.status, 0, forward.stderr);
});
