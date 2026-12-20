import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { applyRenumber, numbersHeldByOtherPrs, ownMigrationFiles, planRenumber, proseMentions, touchedFiles } from "./lib/renumber-migration.mjs";
import { describeConflicts, describeOpenPrConflicts } from "./lib/migration-numbers.mjs";

const P = "packages/adapter-postgres";
const run = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const pair = (root, n, stem) => {
  put(root, `${P}/migrations/${n}_${stem}.mjs`, `export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/${n}_${stem}.sql", import.meta.url), "utf8")); };\n`);
  put(root, `${P}/schema/${n}_${stem}.sql`, `-- ${n}_${stem}\nSELECT 1;\n`);
};
function repo() {
  const root = mkdtempSync(join(tmpdir(), "renumber-"));
  run(root, "init", "-q", "-b", "main"); run(root, "config", "user.email", "t@example.test"); run(root, "config", "user.name", "t");
  pair(root, "184", "old_one"); pair(root, "185", "flow_adoption");
  put(root, `${P}/rollback/118_drop.sql`, "DROP TABLE x;\n");
  run(root, "add", "-A"); run(root, "commit", "-qm", "main");
  run(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  run(root, "checkout", "-q", "-b", "feature");
  return root;
}
const prFiles = (...paths) => paths.map(path => ({ path }));

test("R1. the branch's own migration moves past main and past every number another open PR holds; both files and the references in them follow", () => {
  const root = repo();
  try {
    pair(root, "186", "mine");
    put(root, "apps/x/test.ts", 'import "186_mine"; // 迁移 186 adds a column\n');
    run(root, "add", "-A"); run(root, "commit", "-qm", "feature");
    const { own, onBase } = ownMigrationFiles(root, "origin/main");
    assert.deepEqual(own.map(file => file.path), [`${P}/migrations/186_mine.mjs`, `${P}/schema/186_mine.sql`]);
    const others = numbersHeldByOtherPrs([{ number: 779, files: prFiles(`${P}/migrations/186_other.mjs`, `${P}/schema/186_other.sql`) },
      { number: 780, files: prFiles(`${P}/migrations/187_more.mjs`) }, { number: 5, files: prFiles(`${P}/migrations/185_flow_adoption.mjs`) }], onBase.filter(path => path.includes("185_")).concat(), 780);
    assert.deepEqual(others.sort(), ["186"], "own PR is skipped; a file main already has holds nothing");
    const plan = planRenumber({ own, onBase, otherPrNumbers: ["186", "187"] });
    assert.deepEqual(plan.renames, [["186_mine", "188_mine"]]);
    const touched = touchedFiles(root, "origin/main");
    const changed = applyRenumber(root, plan, { touched });
    assert.ok(existsSync(join(root, `${P}/migrations/188_mine.mjs`)) && existsSync(join(root, `${P}/schema/188_mine.sql`)));
    assert.ok(!existsSync(join(root, `${P}/migrations/186_mine.mjs`)));
    assert.match(readFileSync(join(root, `${P}/migrations/188_mine.mjs`), "utf8"), /\.\.\/schema\/188_mine\.sql/);
    assert.match(readFileSync(join(root, "apps/x/test.ts"), "utf8"), /188_mine/);
    assert.ok(changed.includes("apps/x/test.ts"));
    assert.deepEqual(proseMentions(root, plan, touched), ["apps/x/test.ts:1"], "a prose '迁移 186' is listed for the author, not rewritten");
    assert.match(run(root, "status", "--porcelain"), /188_mine/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R2. a number at or below the base maximum is refused, a taken number is refused, a pair stays a pair, two migrations keep their order", () => {
  const onBase = [`${P}/migrations/185_a.mjs`, `${P}/schema/185_a.sql`];
  const own = [{ dir: "migrations", name: "150_x.mjs", number: "150", stem: "x", path: `${P}/migrations/150_x.mjs` },
    { dir: "schema", name: "150_x.sql", number: "150", stem: "x", path: `${P}/schema/150_x.sql` },
    { dir: "migrations", name: "151_y.mjs", number: "151", stem: "y", path: `${P}/migrations/151_y.mjs` },
    { dir: "schema", name: "151_y.sql", number: "151", stem: "y", path: `${P}/schema/151_y.sql` }];
  assert.throws(() => planRenumber({ own, onBase, to: "184" }), /大于基线上的最大号 185/);
  assert.throws(() => planRenumber({ own, onBase, to: "185" }), /大于基线上的最大号 185/);
  assert.throws(() => planRenumber({ own, onBase, otherPrNumbers: ["187"], to: "186" }), /已被另一个开放 PR 占用/);
  assert.deepEqual(planRenumber({ own, onBase }).renames, [["150_x", "186_x"], ["151_y", "187_y"]]);
  assert.deepEqual(planRenumber({ own, onBase, from: ["151"] }).renames, [["151_y", "186_y"]]);
  assert.deepEqual(planRenumber({ own, onBase, otherPrNumbers: ["186"], to: "190" }).moves.map(move => move.to).sort(),
    [`${P}/migrations/190_x.mjs`, `${P}/migrations/191_y.mjs`, `${P}/schema/190_x.sql`, `${P}/schema/191_y.sql`]);
  assert.throws(() => planRenumber({ own, onBase, from: ["999"] }), /没有编号为 999/);
  assert.throws(() => planRenumber({ own: [], onBase }), /不用改号/);
});

test("R3. the failure messages name the one-step command", () => {
  assert.match(describeConflicts({ conflicts: [], outOfOrder: [], baseMaximum: 185, next: "186" }), /node scripts\/renumber-migration\.mjs/);
  assert.match(describeOpenPrConflicts({ conflicts: [], next: "188" }), /node scripts\/renumber-migration\.mjs/);
});
