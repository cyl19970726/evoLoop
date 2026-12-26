import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { dealtTo, integrationGroups, testGroup } from "./integration-groups.mjs";
import { unitTests } from "./new-tests.mjs";
import { TIMES_FILE, unitGroup } from "./unit-group.mjs";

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
  assert.match(job("app"), /needs: \[unit-shard, integration-shard, browser-shard, new-tests\]/);
  assert.match(job("app"), /\[ "\$RESULTS" = "success success success" \]/);
});

test("`app` waits for every group itself, not behind the names in between, and one that is red, ended or left out makes it red", () => {
  const app = job("app"), needs = /^    needs: \[(.*)\]$/m.exec(app)[1].split(", "), jobs = [...workflow.slice(workflow.indexOf("\njobs:\n")).matchAll(/^  ([\w-]+):\s*(?:#.*)?$/gm)].map(match => match[1]);
  // The three names only repeat what their groups say. Any other job, also one added later, has to be waited for here.
  assert.deepEqual([...needs].sort(), jobs.filter(name => !["app", "unit", "integration", "browser"].includes(name)).sort());
  assert.match(app, /if: \$\{\{ always\(\) \}\}/, "a skipped check passes branch protection");
  assert.doesNotMatch(workflow, /continue-on-error/, "a job or a step that may fail counts as one that succeeded"); assert.equal(app.match(/\bif:/g).length, 1, "a step that is left out succeeds");
  // The step as it is written, with what GitHub would put in for each job: for a matrix, success only when every one of its jobs is.
  const script = app.slice(app.indexOf("run: |\n") + 7).replace(/^ {10}/gm, ""), names = [...app.matchAll(/^          (\w+): (.*\$\{\{.*)$/gm)];
  const green = (event, results) => spawnSync("bash", ["-e", "-c", script], { env: { PATH: process.env.PATH, ...Object.fromEntries(names.map(([, name, value]) => [name, value.replace(/\$\{\{ needs\.([\w-]+)\.result \}\}/g, (_, need) => { assert.ok(needs.includes(need), `${need} is read but not waited for`); return results[need]; }).replace("${{ github.event_name }}", event)])) } }).status === 0;
  for (const [event, own] of [["pull_request", "success"], ["push", "skipped"]]) {
    const all = { ...Object.fromEntries(needs.map(need => [need, "success"])), "new-tests": own };
    assert.ok(green(event, all), event);
    for (const need of needs) for (const result of ["failure", "cancelled", "skipped", "success", ""]) if (result !== all[need]) assert.ok(!green(event, { ...all, [need]: result }), `${event}: ${need} is ${result || "nothing"}`);
  }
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

test("however many groups, every unit test file is in exactly one of them, and the recorded long ones do not stand together", () => {
  const files = [...unitTests()], seconds = JSON.parse(readFileSync(TIMES_FILE, "utf8"));
  for (let total = 1; total <= 6; total++) {
    const groups = Array.from({ length: total }, (_, index) => unitGroup(files, `${index + 1}/${total}`, seconds));
    assert.deepEqual(groups.flat().sort(), [...files].sort(), `${total} groups`);
    const times = groups.map(group => group.reduce((sum, file) => sum + (seconds[file] ?? 1), 0));
    assert.ok(Math.max(...times) - Math.min(...times) <= Math.max(...Object.values(seconds)), `${total}: ${times}`);
  }
  assert.deepEqual(unitGroup(files, undefined, seconds), files, "nothing asked: everything, in the same order"); assert.deepEqual(unitGroup(files, "", seconds), files);
  // A file that is new, or gone from the table, is still run.
  assert.deepEqual(["1/2", "2/2"].flatMap(group => unitGroup(files, group, { "apps/gone.test.ts": 900 })).sort(), [...files].sort());
});

test("the unit tests: a group that cannot be read, a file that is not there or named twice, and an empty list stop the command before a test runs", t => {
  const command = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["test:unit"];
  // npm hands the script to sh. The same words, with the tests' own command replaced by one that says what it was given.
  const choose = command.slice(command.indexOf("files=$("), command.lastIndexOf(" && node ")), run = (group, words = choose) => {
    const env = { ...process.env }; delete env.EVOLOOP_TEST_GROUP; if (group !== undefined) env.EVOLOOP_TEST_GROUP = group;
    const ran = spawnSync("sh", ["-c", `${words} && echo RAN $files`], { cwd: root, env, encoding: "utf8" });
    return { status: ran.status, ran: ran.stdout.startsWith("RAN ") ? ran.stdout.trim().split(" ").slice(1) : null };
  };
  const all = run(), three = ["1/3", "2/3", "3/3"].map(group => run(group));
  assert.ok(all.ran.length > 600); assert.deepEqual(run("").ran, all.ran);
  assert.ok(three.every(({ status, ran }) => status === 0 && ran.length > 100)); assert.deepEqual(three.flatMap(({ ran }) => ran).sort(), [...all.ran].sort());
  for (const wrong of ["4/3", "x"]) assert.deepEqual([run(wrong).status !== 0, run(wrong).ran], [true, null], wrong);
  assert.equal(run("1/3", choose.replace("apps/hub/test/*.test.ts", "apps/nowhere/test/*.test.ts")).ran, null, "a pattern that finds nothing");
  assert.equal(run("1/3", choose.replace("apps/hub/test/*.test.ts", "apps/hub/test/*.test.ts apps/hub/test/*.test.ts")).ran, null);
  const dir = mkdtempSync(join(tmpdir(), "test-groups-")), spaced = join(dir, "a b.test.mjs"); t.after(() => rmSync(dir, { recursive: true, force: true })); writeFileSync(spaced, "");
  assert.throws(() => unitGroup([spaced], undefined, {}), /would not be run: .*a b/); assert.doesNotMatch(command, /--test-shard/, "cut twice, most files would be in no group");
  assert.throws(() => unitGroup([], "1/3", {}), /no unit test files/); assert.throws(() => unitGroup(["package.json"], "1/2", {}), /cannot split/);
});

test("a new commit ends the older run of its own pull request and of nothing else: every commit on main is judged", () => {
  const [, group, cancel] = /^concurrency:\n  group: app-\$\{\{ (.*) \}\}\n  cancel-in-progress: (.*)$/m.exec(readFileSync(join(root, ".github/workflows/app.yml"), "utf8")) ?? [];
  assert.equal(cancel, "true");
  const of = github => Function("github", `return ${group}`)({ event: { pull_request: {} }, ...github }); // GitHub reads what is not there as nothing, as this does with an empty one.
  const pull = (number, sha) => of({ sha, event: { pull_request: { number } } });
  assert.equal(pull(7, "a"), pull(7, "b")); assert.notEqual(pull(7, "a"), pull(8, "a")); assert.notEqual(of({ sha: "a" }), of({ sha: "b" })); assert.equal(of({ sha: "a" }), "a");
});

test("the seconds of the long unit test files are printed in the shape of the table", t => {
  const dir = mkdtempSync(join(tmpdir(), "test-groups-")), env = { ...process.env }; delete env.NODE_TEST_CONTEXT; t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "events.mjs"), `import fileSeconds from ${JSON.stringify(new URL("./file-seconds.mjs", import.meta.url).href)}; import { join } from "node:path";
    const event = (type, name, nesting, seconds) => ({ type, data: { file: join(process.cwd(), name), nesting, details: { duration_ms: seconds * 1000 } } });
    for await (const line of fileSeconds([event("test:pass", "b.test.ts", 0, 4), event("test:pass", "b.test.ts", 1, 90), event("test:fail", "b.test.ts", 0, 3), event("test:pass", "a.test.ts", 0, 4), event("test:start", "a.test.ts", 0, 60)])) process.stdout.write(line);`);
  assert.equal(spawnSync(process.execPath, [join(dir, "events.mjs")], { cwd: dir, env, encoding: "utf8" }).stdout, 'unit test file seconds: {"b.test.ts":7}\n');
  assert.match(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["test:unit"], /--test-reporter=spec --test-reporter-destination=stdout --test-reporter=\.\/scripts\/lib\/file-seconds\.mjs --test-reporter-destination=stdout \$files$/);
});
