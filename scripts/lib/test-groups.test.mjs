import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { dealtTo, integrationGroups, testGroup } from "./integration-groups.mjs";

const root = resolve(import.meta.dirname, "../..");
const workflow = readFileSync(join(root, ".github/workflows/app.yml"), "utf8");
const job = name => new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n|  #.*\\n)*)`, "m").exec(workflow)?.[1] ?? "";

test("CI runs every group of the unit and of the integration tests, and each name the merge gate waits for is green only when all of them are", () => {
  for (const name of ["unit", "integration"]) {
    const groups = job(`${name}-shard`), summary = job(name);
    // Numbered from one without a gap, and the total is the length of the matrix itself, so no group can be left out.
    const matrix = /^      matrix:\n        group: \[([\d, ]+)\]\n/m.exec(groups)?.[1].split(", ").map(Number);
    assert.deepEqual(matrix, Array.from({ length: matrix?.length ?? 0 }, (_, index) => index + 1), name);
    assert.ok(matrix.length > 1);
    assert.match(groups, new RegExp(`- run: npm run test:${name}\\n        env:\\n          EVOLOOP_TEST_GROUP: \\$\\{\\{ matrix\\.group \\}\\}/\\$\\{\\{ strategy\\.job-total \\}\\}\\n`));
    assert.match(groups, /fail-fast: false/);
    assert.doesNotMatch(groups, /continue-on-error|include:|exclude:/);
    assert.match(summary, /if: \$\{\{ always\(\) \}\}/, "a skipped check passes branch protection");
    assert.ok(summary.includes(`needs: [${name}-shard]`) && summary.includes(`RESULT: \${{ needs.${name}-shard.result }}`), name);
    assert.match(summary, /\[ "\$RESULT" = "success" \]/);
  }
  assert.match(job("app"), /needs: \[unit, integration, browser, new-tests\]/);
  assert.match(job("app"), /\[ "\$RESULTS" = "success success success" \]/);
});

test("however many groups, every integration test file is in exactly one of them, with every other file of its database", async () => {
  const there = ["packages/adapter-postgres/test", "tests/integration"].flatMap(dir => readdirSync(join(root, dir)).filter(name => name.endsWith(".test.ts")).map(name => `${dir}/${name}`)).sort();
  for (const shardSize of [4, 1, 1000]) {
    const all = await integrationGroups(root, "evoloop_ci_test", shardSize);
    assert.deepEqual(all.flat().map(file => file.path).sort(), there);
    assert.deepEqual(dealtTo(null, all), all, "nothing asked: everything, in the same order");
    for (let total = 1; total <= 6; total++) {
      const jobs = Array.from({ length: total }, (_, index) => dealtTo({ index: index + 1, total }, all));
      assert.deepEqual(jobs.flat(2).map(file => file.path).sort(), there, `${total} groups`);
      const databases = jobs.map(groups => new Set(groups.flat().map(file => file.database)));
      assert.equal(databases.reduce((sum, set) => sum + set.size, 0), new Set(all.flat().map(file => file.database)).size, "no database is in two groups");
    }
  }
  const all = await integrationGroups(root, "evoloop_ci_test", 4);
  assert.throws(() => dealtTo({ index: 900, total: 900 }, all), /No integration tests/, "an empty group is not a green one");
});

test("a group that cannot be read fails instead of running fewer tests", () => {
  assert.equal(testGroup(undefined), null); assert.equal(testGroup(""), null);
  assert.deepEqual(testGroup("2/2"), { index: 2, total: 2 });
  for (const wrong of ["0/2", "3/2", "1", "1/0", "a/b", "1/2/3", " 1/2", "/2"]) assert.throws(() => testGroup(wrong), /EVOLOOP_TEST_GROUP/, wrong);
});

test("the unit tests: the option package.json passes keeps each file in exactly one group, all of them when none is asked, and fails when it cannot be read", t => {
  const command = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["test:unit"];
  const [, option] = /--test-timeout=\d+ (\$\{\S+\}) packages\//.exec(command) ?? [];
  assert.ok(option, "the option stands before the files: after them it would be taken for one");
  const dir = mkdtempSync(join(tmpdir(), "test-groups-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = ["a", "b", "c", "d", "e"];
  for (const name of names) writeFileSync(join(dir, `${name}.test.mjs`), `import test from "node:test"; test("ran ${name}", () => {});\n`);
  const run = group => {
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.EVOLOOP_TEST_GROUP;
    if (group !== undefined) env.EVOLOOP_TEST_GROUP = group;
    // npm hands the script to sh.
    const ran = spawnSync("sh", ["-c", `"${process.execPath}" --test --test-reporter=spec ${option} *.test.mjs`], { cwd: dir, env, encoding: "utf8" });
    return { status: ran.status, ran: [...ran.stdout.matchAll(/ran (\w)/g)].map(match => match[1]).sort() };
  };
  assert.deepEqual(run(), { status: 0, ran: names }); assert.deepEqual(run(""), { status: 0, ran: names });
  const halves = [run("1/2"), run("2/2")];
  assert.ok(halves.every(half => half.status === 0 && half.ran.length >= 2));
  assert.deepEqual(halves.flatMap(half => half.ran).sort(), names);
  for (const wrong of ["3/2", "x"]) assert.deepEqual([run(wrong).status !== 0, run(wrong).ran], [true, []], wrong);
});
