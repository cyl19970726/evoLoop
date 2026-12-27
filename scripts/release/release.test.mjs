import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readdir, readlink, readFile, rm, statfs, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import test, { after } from "node:test";
import { STEPS, checkDatabaseTarget, checkVersion, loadConfig, repoRoot, rollback, run, sameCommit, selectSteps, syncRunningSkills, writeBuildInfo } from "./release.mjs";
import { duplicateMigrationNumbers } from "./preflight.mjs";

const hooks = { "wait-idle": ["wait"], stop: ["stop"], start: ["start"], "post-check": ["check"] };
const base = (root, extraHooks = {}) => ({ releaseRoot: join(root, "rel"), currentLink: join(root, "current"), stateDir: join(root, "state"),
  backup: { out: join(root, "bk"), blobRoot: join(root, "blobs") }, database: { name: "evoloop_live_db" }, skipTests: true, skipVersionCheck: true, hooks: { ...hooks, ...extraHooks } });
const ENV = { EVOLOOP_DATABASE_URL: "postgres://u:p@db.example:5432/evoloop_live_db" };
const SHA = "c".repeat(40);
const quiet = () => {};
const fresh = async (withPrevious = true, { relative: relativeLink = false } = {}) => {
  const root = await mkdtemp(join(tmpdir(), "rel-"));
  after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "rel", "old"), { recursive: true });
  if (withPrevious) await symlink(relativeLink ? join("rel", "old") : join(root, "rel", "old"), join(root, "current"));
  return root;
};
const stateOf = async (root, id) => JSON.parse(await readFile(join(root, "state", `release-${id}.json`), "utf8"));

/**
 * A fake machine. `fail` maps a command name to how many times it fails (default once); `log` records every command
 * in order, so the tests can say what ran before what. Git, the migration status and the counts hook answer like the real ones.
 */
const sim = ({ fail = {}, counts = ["10", "10"], originHead = SHA, onMain = true, migrations = [["a", "b"], ["a", "b", "c"]], countsFail = 0 } = {}) => {
  const log = [], failures = { ...fail }, pending = [...counts], statuses = migrations.map(list => [...list]);
  let countsRuns = 0;
  const runner = async (argv, options) => {
    const name = argv[0] === "node" ? argv[1] : argv[0];
    log.push(name === "git" ? `git ${argv.slice(argv.indexOf("-C") + 2, argv.indexOf("-C") + 3)}`.trim() : name);
    if (failures[name] > 0) { failures[name] -= 1; throw new Error(`${name} failed`); }
    if (name === "git") {
      const rest = argv.slice(argv.indexOf("-C") + 2);
      if (rest[0] === "worktree") { await mkdir(rest.at(-2), { recursive: true }); return ""; }
      if (rest[0] === "rev-parse") return rest[1].startsWith("origin/") ? originHead : SHA;
      if (rest[0] === "merge-base" && !onMain) throw new Error("not an ancestor");
      return "";
    }
    if (name === "scripts/release/migration-status.mjs") return (statuses.shift() ?? []).join("\n");
    if (name === "counts") { countsRuns += 1; if (countsRuns <= countsFail) throw new Error("counts failed"); return pending.shift() ?? ""; }
    return "";
  };
  return { log, runner };
};
const go = (root, extra = {}) => run({ config: base(root, extra.hooks), id: "r1", execute: true, env: ENV, log: quiet, ...extra, config: base(root, extra.hooks) });
const order = (log, a, b) => assert.ok(log.indexOf(a) >= 0 && log.indexOf(b) >= 0 && log.indexOf(a) < log.indexOf(b), `${a} should run before ${b}: ${log.join(",")}`);

test("config must live and point outside the repository, name every host hook and the expected database", () => {
  const ok = JSON.stringify(base("/srv/x"));
  assert.ok(loadConfig(ok, "/etc/evo/release.json"));
  assert.ok(loadConfig(JSON.stringify(base("/srv/x", { "post-migrate": ["pm"], "data-counts": ["counts"] })), "/etc/evo/release.json"));
  assert.throws(() => loadConfig(ok, join(repoRoot, "release.json")), /outside the repository/);
  assert.throws(() => loadConfig(JSON.stringify({ ...base("/srv/x"), releaseRoot: join(repoRoot, "r") }), "/etc/r.json"), /outside/);
  assert.throws(() => loadConfig(JSON.stringify({ ...base("/srv/x"), hooks: { stop: ["stop"] } }), "/etc/r.json"), /hooks.wait-idle is required/);
  assert.throws(() => loadConfig(JSON.stringify({ ...base("/srv/x"), hooks: { ...hooks, drain: ["x"] } }), "/etc/r.json"), /Unknown hook/);
  assert.throws(() => loadConfig(JSON.stringify({ ...base("/srv/x"), database: {} }), "/etc/r.json"), /database.name is required/);
});

test("a database that differs from the configured one is refused before any step runs", async () => {
  const root = await fresh();
  const config = base(root);
  assert.doesNotThrow(() => checkDatabaseTarget(config, ENV));
  assert.throws(() => checkDatabaseTarget(config, { EVOLOOP_DATABASE_URL: "postgres://u:p@h/evoloop_other" }), /does not match the expected "evoloop_live_db"/);
  assert.throws(() => checkDatabaseTarget({ ...config, database: { name: "evoloop_live_db", host: "db.example", port: 5433 } }, ENV), /port/);
  assert.throws(() => checkDatabaseTarget(config, {}), /not set/);
  const { log, runner } = sim();
  await assert.rejects(run({ config, id: "x", execute: true, env: { EVOLOOP_DATABASE_URL: "postgres://u:p@h/evoloop_other" }, log: quiet, runner }), /Refusing to release/);
  assert.equal(log.length, 0);
});

test("dry run executes nothing and lists every step in order", async () => {
  const root = await fresh();
  const lines = [];
  await run({ config: base(root), id: "r1", log: line => lines.push(line), runner: () => assert.fail("must not execute") });
  assert.deepEqual(lines.map(line => line.split(":")[0].replace("PLAN ", "")), STEPS);
});

test("a full release runs in order and records the release facts the acceptance needs", async () => {
  const root = await fresh();
  const { log, runner } = sim();
  const manifest = JSON.stringify({ files: [{ path: "db.dump" }, { path: "blobs/x" }] });
  const result = await go(root, { runner, hooks: { "data-counts": ["counts"], "post-migrate": ["pm"] }, readManifest: async () => manifest });
  assert.equal(await readlink(join(root, "current")), join(root, "rel", "r1"));
  order(log, "stop", "counts"); // counts are taken while the service is stopped
  order(log, "counts", "scripts/backup.mjs");
  order(log, "npm", "pm");
  assert.equal(log.lastIndexOf("counts") > log.indexOf("npm"), true); // the after-count is also taken after the migration, before the switch
  assert.ok(log.lastIndexOf("counts") < log.indexOf("start"));
  const saved = await stateOf(root, "r1");
  assert.equal(saved.previous, join(root, "rel", "old"));
  assert.equal(saved.releaseDir, join(root, "rel", "r1"));
  assert.equal(saved.acceptance.postCheck, "passed");
  assert.equal(saved.acceptance.countsEqual, true);
  assert.equal(saved.acceptance.postMigrateCheck, "passed");
  assert.deepEqual(saved.acceptance.migrationsApplied, ["c"]);
  assert.ok(typeof saved.acceptance.downtimeSeconds === "number" && saved.acceptance.stopCompletedAt);
  assert.deepEqual(saved.commit && { sha: saved.commit.sha, onRemote: saved.commit.onRemote, equalsRemoteHead: saved.commit.equalsRemoteHead }, { sha: SHA, onRemote: true, equalsRemoteHead: true });
  assert.equal(saved.backup.dir, join(root, "bk", "r1-1"));
  assert.equal(saved.backup.files, 2);
  assert.match(saved.backup.manifestSha256, /^[0-9a-f]{64}$/);
  assert.equal(result.steps.at(-1).step, "post-check");
});

test("the release commit is checked against the remote main: unmerged is refused unless allowed, and the facts are recorded", async () => {
  const root = await fresh();
  const refused = sim({ onMain: false, originHead: "d".repeat(40) });
  await assert.rejects(go(root, { runner: refused.runner }), /not on origin\/main/);
  assert.ok(!refused.log.includes("stop"));
  assert.equal((await stateOf(root, "r1")).failedAt, "preflight");
  const rehearsal = sim({ onMain: false, originHead: "d".repeat(40) });
  await go(root, { runner: rehearsal.runner, allowOffMain: true, from: "preflight" });
  const saved = await stateOf(root, "r1");
  assert.deepEqual([saved.commit.onRemote, saved.commit.equalsRemoteHead], [false, false]);
});

test("a failure before the stop changes nothing and does not touch the running service", async () => {
  const root = await fresh();
  const { log, runner } = sim({ fail: { sh: 1 } });
  await assert.rejects(go(root, { runner }), /sh failed/);
  assert.ok(!log.includes("start") && !log.includes("stop"));
  assert.equal(await readlink(join(root, "current")), join(root, "rel", "old"));
  const saved = await stateOf(root, "r1");
  assert.equal(saved.failedAt, "build");
  assert.equal(saved.recovery, undefined);
});

test("F1: after a failure past the stop and a successful restore, the stop-and-after steps are undone and a resume must restart at wait-idle", async () => {
  for (const [failing, migrated] of [["scripts/backup.mjs", false], ["npm", true]]) {
    const root = await fresh();
    const first = sim({ fail: { [failing]: 1 } });
    await assert.rejects(go(root, { runner: first.runner }));
    const failed = await stateOf(root, "r1");
    assert.equal(failed.recovery.result, "restored");
    assert.equal(failed.acceptance.dataMayBeChanged, migrated);
    const resultOf = step => failed.steps.find(entry => entry.step === step)?.result;
    assert.equal(resultOf("wait-idle"), "undone");
    assert.equal(resultOf("stop"), "undone");
    if (migrated) assert.equal(resultOf("backup"), "undone");
    assert.equal(resultOf("preflight"), "ok");
    // Resuming at migrate (the dangerous shortcut) is refused and the message says where to resume.
    const shortcut = sim();
    await assert.rejects(go(root, { runner: shortcut.runner, from: "migrate" }), /earlier steps not completed.*wait-idle.*resume with --from wait-idle/s);
    assert.equal(shortcut.log.length, 0);
    // Resuming at wait-idle works, takes a NEW backup target, and clears the failure.
    const second = sim();
    await go(root, { runner: second.runner, from: "wait-idle" });
    const finished = await stateOf(root, "r1");
    assert.equal(finished.failedAt, undefined);
    assert.equal(finished.recovery, undefined);
    assert.equal(finished.acceptance.dataMayBeChanged, undefined);
    assert.equal(finished.failures.length, 1);
    assert.equal(finished.backup.dir, join(root, "bk", migrated ? "r1-2" : "r1-2"));
    order(second.log, "wait", "stop");
    assert.equal(await readlink(join(root, "current")), join(root, "rel", "r1"));
  }
});

test("F1: the backup target of a retry is a different directory, so an existing earlier one cannot make it fail", async () => {
  const root = await fresh();
  const targets = [];
  const runner = (inner => async (argv, options) => { if (argv[1] === "scripts/backup.mjs") targets.push(argv[argv.indexOf("--out") + 1]); return inner(argv, options); })(sim({ fail: { npm: 1 } }).runner);
  await assert.rejects(go(root, { runner }));
  await go(root, { runner: (inner => async (argv, options) => { if (argv[1] === "scripts/backup.mjs") targets.push(argv[argv.indexOf("--out") + 1]); return inner(argv, options); })(sim().runner), from: "wait-idle" });
  assert.deepEqual(targets.map(target => relative(root, target)), [join("bk", "r1-1"), join("bk", "r1-2")]);
});

test("F2: the automatic restore stops whatever is running first, then starts the old version", async () => {
  for (const failing of ["check", "start"]) {
    const root = await fresh();
    const { log, runner } = sim({ fail: { [failing]: 1 } });
    await assert.rejects(go(root, { runner }));
    const after = log.slice(log.indexOf(failing) + 1);
    assert.deepEqual(after.filter(name => ["stop", "start", "check"].includes(name)), ["stop", "start", "check"], `failing ${failing}`);
    assert.equal((await stateOf(root, "r1")).recovery.result, "restored");
    assert.equal(await readlink(join(root, "current")), join(root, "rel", "old"));
  }
});

test("F2: if the new version cannot be stopped, the old one is not started on top of it and the restore is recorded as failed", async () => {
  const root = await fresh();
  const { log, runner } = sim({ fail: { check: 1 } });
  const stops = { n: 0 };
  const wrapped = async (argv, options) => { if (argv[0] === "stop") { stops.n += 1; if (stops.n === 2) throw new Error("stop hung"); } return runner(argv, options); };
  await assert.rejects(go(root, { runner: wrapped }));
  const saved = await stateOf(root, "r1");
  assert.equal(saved.recovery.result, "failed");
  assert.match(saved.recovery.error, /stop hung/);
  assert.equal(log.filter(name => name === "start").length, 1); // only the failed new start, never the old one
  // The next run refuses until a human says the service was restored by hand.
  await assert.rejects(go(root, { runner: sim().runner, from: "wait-idle" }), /Restore it by hand.*--acknowledge-manual-recovery/s);
  await go(root, { runner: sim().runner, from: "wait-idle", acknowledgeManualRecovery: true });
  assert.equal((await stateOf(root, "r1")).recovery, undefined);
});

test("a start failure after the switch points the link back and starts the old version", async () => {
  const root = await fresh();
  const { log, runner } = sim({ fail: { start: 1 } });
  await assert.rejects(go(root, { runner }), /start failed/);
  assert.equal(await readlink(join(root, "current")), join(root, "rel", "old"));
  assert.equal(log.filter(name => name === "start").length, 2);
  assert.equal((await stateOf(root, "r1")).recovery.result, "restored");
});

test("F3: a counts hook that fails is recorded and never triggers a restore or a rollback", async () => {
  // fails before the stop phase is over (the first call), after the migration (the second), or both
  for (const countsFail of [1, 2]) {
    const root = await fresh();
    const { log, runner } = sim({ countsFail });
    await go(root, { runner, hooks: { "data-counts": ["counts"] } });
    const saved = await stateOf(root, "r1");
    assert.equal(saved.recovery, undefined);
    assert.equal(saved.failedAt, undefined);
    assert.equal(await readlink(join(root, "current")), join(root, "rel", "r1")); // the healthy new version stays
    assert.equal(log.filter(name => name === "start").length, 1);
    assert.match(saved.acceptance.countsBeforeError ?? saved.acceptance.countsAfterError, /counts failed/);
    assert.notEqual(saved.acceptance.countsEqual, true);
  }
});

test("F3: counts unequal while stopped is reported as such, and a migration-status failure is only recorded", async () => {
  const root = await fresh();
  const { runner } = sim({ counts: ["10", "11"], fail: { "scripts/release/migration-status.mjs": 2 } });
  await go(root, { runner, hooks: { "data-counts": ["counts"] } });
  const saved = await stateOf(root, "r1");
  assert.equal(saved.acceptance.countsEqual, false);
  assert.match(saved.acceptance.migrationsBeforeError, /failed/);
  assert.equal(saved.recovery, undefined);
});

test("the backup manifest that cannot be read is recorded, not fatal", async () => {
  const root = await fresh();
  await go(root, { runner: sim().runner, readManifest: async () => { throw new Error("no manifest"); } });
  assert.match((await stateOf(root, "r1")).backup.manifestError, /no manifest/);
});

test("a rerun without --from reuses the working tree of the same commit and refuses one at another commit", async () => {
  const root = await fresh();
  const first = sim({ fail: { sh: 1 } });
  await assert.rejects(go(root, { runner: first.runner }));
  const second = sim();
  await go(root, { runner: second.runner }); // no --from: prepare meets the existing directory
  assert.ok(!second.log.includes("git worktree"), second.log.join(","));
  const root2 = await fresh();
  const failing = sim({ fail: { sh: 1 } });
  await assert.rejects(go(root2, { runner: failing.runner }));
  const other = sim();
  const wrong = async (argv, options) => (argv[0] === "git" && argv.includes("rev-parse") && argv.includes("HEAD") && argv.includes(join(root2, "rel", "r1")) ? "e".repeat(40) : other.runner(argv, options));
  await assert.rejects(go(root2, { runner: wrong }), /already exists at eeeeeeee, not cccccccc/);
});

test("the previous release is stored as an absolute path even when the link is relative", async () => {
  const root = await fresh(true, { relative: true });
  await go(root, { runner: sim().runner });
  const saved = await stateOf(root, "r1");
  assert.ok(isAbsolute(saved.previous));
  assert.equal(saved.previous, join(root, "rel", "old"));
});

test("resuming keeps the original previous release, so rollback still works", async () => {
  const root = await fresh();
  const config = base(root);
  const old = join(root, "rel", "old"), next = join(root, "rel", "r6");
  await mkdir(next, { recursive: true });
  await mkdir(config.stateDir, { recursive: true });
  const ok = step => ({ step, result: "ok" });
  await writeFile(join(config.stateDir, "release-r6.json"), JSON.stringify({ id: "r6", previous: old, releaseDir: next, steps: STEPS.slice(0, STEPS.indexOf("repoint-cli")).map(ok), failedAt: "start" }));
  await rm(join(root, "current"));
  await symlink(next, join(root, "current")); // the link already points at the new release
  await run({ config, id: "r6", execute: true, from: "repoint-cli", env: ENV, log: quiet, runner: sim().runner });
  assert.equal((await stateOf(root, "r6")).previous, old);
  await rollback({ config, id: "r6", execute: true, env: {}, log: quiet, runner: sim().runner });
  assert.equal(await readlink(join(root, "current")), old);
  assert.equal((await stateOf(root, "r6")).rollbacks.length, 1);
});

test("rollback checks before stopping anything: the link must be this release and the previous directory must exist", async () => {
  const root = await fresh();
  await go(root, { runner: sim().runner });
  const config = base(root);
  // the previous release directory was removed: nothing would be left to start
  await rm(join(root, "rel", "old"), { recursive: true });
  const missing = sim();
  await assert.rejects(rollback({ config, id: "r1", execute: true, env: {}, log: quiet, runner: missing.runner }), /previous release directory .* no longer exists/);
  assert.equal(missing.log.length, 0);
  await mkdir(join(root, "rel", "old"), { recursive: true });
  // a good rollback, then a second one finds the link no longer pointing at this release
  await rollback({ config, id: "r1", execute: true, env: {}, log: quiet, runner: sim().runner });
  assert.equal(await readlink(join(root, "current")), join(root, "rel", "old"));
  const again = sim();
  await assert.rejects(rollback({ config, id: "r1", execute: true, env: {}, log: quiet, runner: again.runner }), /current link points at .*rel\/old, not at this release/);
  assert.equal(again.log.length, 0);
  // and a link that was replaced by another release
  await symlink(join(root, "rel", "r9"), join(root, "current.tmp"));
  await rm(join(root, "current")); await symlink(join(root, "rel", "r9"), join(root, "current"));
  await assert.rejects(rollback({ config, id: "r1", execute: true, env: {}, log: quiet, runner: sim().runner }), /not at this release/);
});

/** What GET /health of the service that runs now answers, once per question; an Error: nobody answers. */
const health = (...answers) => { const asked = []; return { asked, fetchHealth: async url => { asked.push(url); const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer; } }; };
const NEWER = { status: "unavailable", readOnly: { reason: "database_is_newer", migrations: ["219_a", "220_b"] } };
const LIVE = { skipVersionCheck: false, versionUrl: "http://127.0.0.1:4999/api/version" };

test("a rollback that does not come through is in the record: which step, that the code is back, and what the service says of its database", async () => {
  for (const [step, fail] of [["start", { start: 1 }], ["post-check", { check: 1 }]]) for (const [answer, service, said] of [
    [NEWER, { readOnly: ["219_a", "220_b"], status: "unavailable" }, /can only be read.*219_a, 220_b/],
    [{ status: "ok" }, { readOnly: null, status: "ok" }, /does not say that its database is newer/],
    [new Error("connect ECONNREFUSED"), { asked: "no usable answer: connect ECONNREFUSED" }, /may be down/]]) {
    const root = await fresh(), lines = [], asks = health(answer), config = { ...base(root), ...LIVE };
    await go(root, { runner: sim().runner });
    await assert.rejects(rollback({ config, id: "r1", execute: true, log: line => lines.push(line), runner: sim({ fail }).runner, env: {}, ...asks }), new RegExp(`${Object.keys(fail)[0]} failed`));
    assert.equal(await readlink(join(root, "current")), join(root, "rel", "old"));
    const { rollbacks: [attempt], ...state } = await stateOf(root, "r1");
    assert.deepEqual([attempt.failedAt, attempt.error, attempt.steps, attempt.service, typeof attempt.endedAt, state.rollbacks],
      [step, `${Object.keys(fail)[0]} failed`, ["stop", "switch", "start"].slice(0, step === "start" ? 2 : 3), service, "string", undefined]);
    assert.deepEqual(asks.asked, ["http://127.0.0.1:4999/health"]);
    assert.match(lines.at(-1), new RegExp(`FAILED rollback ${step}.*code is switched back`)); assert.match(lines.at(-1), said);
  }
  // Nothing was switched: the service is not asked, and it is not said that the code is back.
  const root = await fresh(), lines = [], asks = health(); await go(root, { runner: sim().runner });
  await assert.rejects(rollback({ config: { ...base(root), ...LIVE }, id: "r1", execute: true, log: line => lines.push(line), runner: sim({ fail: { stop: 1 } }).runner, env: {}, ...asks }), /stop failed/);
  const [attempt] = (await stateOf(root, "r1")).rollbacks;
  assert.deepEqual([attempt.failedAt, attempt.steps, attempt.service, asks.asked], ["stop", [], undefined, []]); assert.match(lines.at(-1), /code is not switched/); assert.doesNotMatch(lines.at(-1), /nothing was started/);
  await assert.rejects(rollback({ config: { ...base(root, { "repoint-cli": ["repoint"] }), ...LIVE }, id: "r1", execute: true, log: line => lines.push(line), runner: sim({ fail: { repoint: 1 } }).runner, env: {}, ...asks }), /repoint failed/);
  assert.deepEqual([(await stateOf(root, "r1")).rollbacks[1].failedAt, asks.asked], ["repoint-cli", []]); assert.match(lines.at(-1), /code is switched back.*The service is stopped, and nothing was started/);
  await rm(join(root, "current")); await symlink(join(root, "rel", "r1"), join(root, "current"));
  // Without an address of the service there is nobody to ask, and one that came through has nothing to say.
  await assert.rejects(rollback({ config: base(root), id: "r1", execute: true, log: quiet, runner: sim({ fail: { start: 1 } }).runner, env: {} }), /start failed/);
  assert.deepEqual((await stateOf(root, "r1")).rollbacks[2].service, { asked: "not asked: config.versionUrl is not set" });
});

test("the service is really asked: one that can only be read answers 503, and that is an answer", async t => {
  const server = createServer((request, reply) => { reply.writeHead(request.url === "/health" ? 503 : 404, { "content-type": "application/json" }); reply.end(JSON.stringify(NEWER)); }).listen(0, "127.0.0.1");
  await once(server, "listening"); t.after(() => server.close());
  const versionUrl = `http://127.0.0.1:${server.address().port}/api/version`, root = await fresh(); await go(root, { runner: sim().runner });
  const back = config => rollback({ config: { ...base(root), ...LIVE, ...config }, id: "r1", execute: true, log: quiet, runner: sim({ fail: { start: 1 } }).runner, env: {} });
  await assert.rejects(back({ versionUrl }), /start failed/);
  await rm(join(root, "current")); await symlink(join(root, "rel", "r1"), join(root, "current"));
  await assert.rejects(back({ versionUrl: "http://127.0.0.1:1/api/version" }), /start failed/);
  const [answered, silent] = (await stateOf(root, "r1")).rollbacks.map(one => one.service);
  assert.deepEqual(answered, { readOnly: ["219_a", "220_b"], status: "unavailable" }); assert.match(silent.asked, /^no usable answer: /);
});

test("a rollback that is broken off is in the record as far as it came, and a record that cannot be written stops nothing", async () => {
  const root = await fresh(), seen = [], lines = []; await go(root, { runner: sim().runner });
  const machine = sim(), look = async (argv, options) => { seen.push((await stateOf(root, "r1")).rollbacks?.[0]); return machine.runner(argv, options); };
  await rollback({ config: base(root), id: "r1", execute: true, log: quiet, runner: look, env: {} });
  // The first is the look whether the version before can read what is there (can-read.mjs): it comes before there is anything to record.
  assert.deepEqual(seen.map(one => [one?.steps, one?.endedAt]), [[undefined, undefined], [[], undefined], [["stop", "switch"], undefined], [["stop", "switch", "start"], undefined]]);
  const other = await fresh(); await go(other, { runner: sim().runner });
  await mkdir(join(other, "state", "release-r1.json.new")); // nothing can be written under that name
  await rollback({ config: base(other), id: "r1", execute: true, log: line => lines.push(line), runner: sim().runner, env: {} });
  assert.equal(await readlink(join(other, "current")), join(other, "rel", "old")); assert.ok(lines.some(line => /WARN the release record could not be written/.test(line)));
  assert.equal((await stateOf(other, "r1")).rollbacks, undefined, "the record that was there is whole");
});

test("the automatic restore says the same of an old service that can only be read, and not that the new one may still be running", async () => {
  const root = await fresh(), lines = [], asks = health(NEWER);
  await assert.rejects(run({ config: { ...base(root), ...LIVE }, id: "r1", execute: true, env: ENV, log: line => lines.push(line), runner: sim({ fail: { start: 2 } }).runner, ...asks }), /start failed/);
  const { recovery } = await stateOf(root, "r1");
  assert.deepEqual([recovery.result, recovery.failedAt, recovery.error, recovery.steps, recovery.service], ["failed", "start", "start failed", ["stop", "switch"], { readOnly: ["219_a", "220_b"], status: "unavailable" }]);
  const line = lines.find(text => text.startsWith("RECOVERY FAILED")); assert.match(line, /can only be read.*219_a, 220_b/); assert.doesNotMatch(line, /new version may still be running/);
  // Whoever does not say so may be either: that stays said.
  const other = await fresh(), more = [];
  await assert.rejects(run({ config: { ...base(other), ...LIVE }, id: "r1", execute: true, env: ENV, log: line => more.push(line), runner: sim({ fail: { start: 2 } }).runner, ...health(new Error("no")) }), /start failed/);
  assert.match(more.find(text => text.startsWith("RECOVERY FAILED")), /new version may still be running/);
});

test("the drain a release asked for is told when the old service is brought back, and only as on where nothing was started since", async () => {
  // The host's start hook may lift the drain, and the script cannot see it: `really` is what the hooks have made of it.
  const said = async (fail, { lifts = true, only, root } = {}) => {
    const lines = [], machine = sim({ fail }); let really = !!root; root ??= await fresh();
    const runner = async (argv, options) => { const out = await machine.runner(argv, options); if (argv[0] === "wait") really = true; if (argv[0] === "start" && lifts) really = false; return out; };
    await assert.rejects(go(root, { runner, only, log: line => lines.push(line) }), / failed/);
    const { recovery } = await stateOf(root, "r1"), told = lines.filter(line => line.startsWith("The drain "));
    assert.equal(told.length, 1); assert.match(told[0], recovery.drain === "on" ? /^The drain is on: .*nothing was started since/ : /^The drain may be on: .*release-drain\.mjs status/);
    return { result: recovery.result, drain: recovery.drain, really };
  };
  // Without the skill sync the way back never asks for a drain of its own. `npm` is the migration.
  const found = {}; for (const step of ["npm", "start", "check"]) found[step] = [await said({ [step]: 1 }), await said({ [step]: 1 }, { lifts: false })];
  const either = [{ result: "restored", drain: "may be on", really: false }, { result: "restored", drain: "may be on", really: true }];
  assert.deepEqual(found, { npm: either, start: either, check: either });
  // The way back stops before it starts anything: then it is on, and that is said as a fact.
  assert.deepEqual(await said({ stop: 2 }), { result: "failed", drain: "on", really: true });
  // A wait of an earlier run: it may have been lifted since.
  const root = await fresh(); await assert.rejects(go(root, { runner: sim({ fail: { wait: 1 } }).runner }), /wait failed/);
  assert.equal((await said({ stop: 2 }, { only: STEPS.slice(STEPS.indexOf("stop")), root })).drain, "may be on");
});

test("rollback asks for the database the config names, where one is given, before it touches anything", async () => {
  const root = await fresh(); await go(root, { runner: sim().runner });
  for (const execute of [true, false]) {
    const machine = sim();
    await assert.rejects(rollback({ config: base(root), id: "r1", execute, log: quiet, runner: machine.runner, env: { EVOLOOP_DATABASE_URL: "postgres://u:p@h/evoloop_other" } }), /Refusing to roll back: .*does not match the expected "evoloop_live_db"/);
    assert.deepEqual(machine.log, []);
  }
  assert.equal((await stateOf(root, "r1")).rollbacks, undefined); assert.equal(await readlink(join(root, "current")), join(root, "rel", "r1"));
  await rollback({ config: base(root), id: "r1", execute: true, log: quiet, runner: sim().runner, env: {} });
  assert.equal(await readlink(join(root, "current")), join(root, "rel", "old"));
});

test("before the stop nothing was changed, but the wait for idle may have left the drain on, and says so", async () => {
  const said = async fail => { const lines = [], root = await fresh(); await assert.rejects(go(root, { runner: sim({ fail }).runner, log: line => lines.push(line) })); return lines.at(-1); };
  assert.match(await said({ wait: 1 }), /FAILED wait-idle before anything was stopped: the code and the database schema are as they were; the drain may be on and stays on/);
  assert.match(await said({ sh: 1 }), /before anything was stopped: nothing changed/);
});

test("a new release that stops at the wait for idle has its earlier steps done, and goes on without that step once somebody has decided", async () => {
  const root = await fresh(), old = join(root, "rel", "old");
  await assert.rejects(go(root, { runner: sim({ fail: { wait: 1 } }).runner }), /wait failed/);
  assert.equal(await readlink(join(root, "current")), old);
  const machine = sim(); await go(root, { runner: machine.runner, only: STEPS.slice(STEPS.indexOf("stop")) });
  assert.equal(await readlink(join(root, "current")), join(root, "rel", "r1")); assert.ok(!machine.log.includes("wait"));
  const state = await stateOf(root, "r1");
  assert.deepEqual([state.previous, state.failedAt, STEPS.filter(step => step !== "wait-idle").every(step => state.steps.some(item => item.step === step && item.result !== "failed"))], [old, undefined, true]);
});

test("rollback of a first release (no previous) is refused with a clear reason", async () => {
  const root = await fresh(false);
  const config = base(root);
  await run({ config, id: "r8", execute: true, allowNoPrevious: true, env: ENV, log: quiet, runner: sim().runner });
  await assert.rejects(rollback({ config, id: "r8", execute: true, env: {}, log: quiet, runner: sim().runner }), /first release/);
});

test("--from needs every earlier step done for that release; unknown step names are rejected", async () => {
  const root = await fresh();
  await assert.rejects(go(root, { runner: sim().runner, from: "migrate" }), /earlier steps not completed/);
  assert.throws(() => selectSteps({ only: ["stpo"] }), /Unknown step: stpo/);
  assert.throws(() => selectSteps({ from: "nope" }), /Unknown step/);
  assert.deepEqual(selectSteps({ only: ["stop", "start"] }), ["stop", "start"]);
});

test("without a current link a release is refused unless it is explicitly the first one", async () => {
  const root = await fresh(false);
  await assert.rejects(go(root, { runner: sim().runner }), /--allow-no-previous/);
  await go(root, { runner: sim().runner, allowNoPrevious: true });
});

test("a previous release directory that is gone refuses the release before anything is stopped", async () => {
  const root = await fresh();
  await rm(join(root, "rel", "old"), { recursive: true });
  const { log, runner } = sim();
  await assert.rejects(go(root, { runner }), /previous release directory .* no longer exists/);
  assert.equal(log.length, 0);
});

test("the test step needs a dedicated test database that is not the live one", async () => {
  const root = await fresh();
  const config = { ...base(root), skipTests: false };
  const runner = sim().runner;
  await assert.rejects(run({ config, id: "r9", execute: true, env: ENV, log: quiet, runner }), /EVOLOOP_RELEASE_TEST_DATABASE_URL/);
  await assert.rejects(run({ config, id: "r9", execute: true, env: { ...ENV, EVOLOOP_RELEASE_TEST_DATABASE_URL: ENV.EVOLOOP_DATABASE_URL }, log: quiet, runner }), /must not be the live database/);
  let seen;
  await run({ config, id: "r9", execute: true, only: ["test"], env: { ...ENV, EVOLOOP_RELEASE_TEST_DATABASE_URL: "postgres://t@h/evoloop_x_test" }, log: quiet, runner: async (argv, { env }) => { if (argv[0] === "npm") seen = [env.TEST_DATABASE_URL, env.EVOLOOP_DATABASE_URL]; return ""; } });
  assert.deepEqual(seen, ["postgres://t@h/evoloop_x_test", ""], "the tests see the live database");
});

test("the test step runs every unit test, also from a shell in which one group of them was asked for", async t => {
  const root = await fresh(), config = { ...base(root), skipTests: false }, source = join(root, "rel", "r10"), before = process.env.EVOLOOP_TEST_GROUP;
  // The real command in a process of its own: what it is handed is what counts, not what the step meant to hand it.
  await mkdir(source); await writeFile(join(source, "package.json"), JSON.stringify({ scripts: { "test:unit": `node -e "require('fs').writeFileSync('ran', 'group: ' + (process.env.EVOLOOP_TEST_GROUP || 'all') + ', ' + process.env.TEST_DATABASE_URL)"` } }));
  t.after(() => { if (before === undefined) delete process.env.EVOLOOP_TEST_GROUP; else process.env.EVOLOOP_TEST_GROUP = before; });
  process.env.EVOLOOP_TEST_GROUP = "1/2";
  await run({ config, id: "r10", execute: true, only: ["test"], env: { ...ENV, EVOLOOP_RELEASE_TEST_DATABASE_URL: "postgres://t@h/evoloop_x_test" }, log: quiet });
  assert.equal(await readFile(join(source, "ran"), "utf8"), "group: all, postgres://t@h/evoloop_x_test");
});

test("duplicate migration numbers are reported with their files", () => {
  assert.deepEqual(duplicateMigrationNumbers(["078_a.mjs", "078_b.mjs", "079_c.mjs"]), [{ number: "078", files: ["078_a.mjs", "078_b.mjs"] }]);
});

test("sourceSubdir puts the checkout in <release>/source: every build step runs there, hooks still see the release directory and the source path", async () => {
  const root = await fresh();
  await mkdir(join(root, "rel", "old", "source"), { recursive: true });
  const seen = [];
  const inner = sim().runner;
  const runner = async (argv, options) => { seen.push({ name: argv[0] === "node" ? argv[1] : argv[0], cwd: options.cwd, source: options.env?.EVOLOOP_RELEASE_SOURCE, dir: options.env?.EVOLOOP_RELEASE_DIR, argv }); return inner(argv, options); };
  const config = { ...base(root), sourceSubdir: "source" };
  await run({ config, id: "r1", execute: true, env: ENV, log: quiet, runner });
  const release = join(root, "rel", "r1");
  const at = name => seen.find(item => item.name === name);
  assert.ok(at("git").argv.includes(join(release, "source")), "the working tree is created at <release>/source");
  assert.ok(!at("git").argv.includes(release), "not at the release directory itself");
  for (const name of ["sh", "scripts/release/preflight.mjs", "scripts/backup.mjs", "npm"]) assert.equal(at(name).cwd, join(release, "source"), name);
  for (const name of ["wait", "stop", "start", "check"]) { assert.equal(at(name).dir, release, name); assert.equal(at(name).source, join(release, "source"), name); }
  assert.equal(await readlink(join(root, "current")), release); // the link still points at the release directory, not at source
  assert.equal((await stateOf(root, "r1")).releaseDir, release);
});

test("sourceSubdir is a relative path without ..; the default keeps the release directory as the checkout", () => {
  for (const bad of ["/abs", "../up", "a/../b"]) assert.throws(() => loadConfig(JSON.stringify({ ...base("/srv/x"), sourceSubdir: bad }), "/etc/r.json"), /sourceSubdir/);
  assert.ok(loadConfig(JSON.stringify({ ...base("/srv/x"), sourceSubdir: "source" }), "/etc/r.json"));
  assert.ok(loadConfig(JSON.stringify(base("/srv/x")), "/etc/r.json"));
});

test("with sourceSubdir the restore after a failure hands the previous release's own source path to the hooks", async () => {
  const root = await fresh();
  const seen = [];
  const inner = sim({ fail: { check: 1 } }).runner;
  const runner = async (argv, options) => { seen.push({ name: argv[0], source: options.env?.EVOLOOP_RELEASE_SOURCE, dir: options.env?.EVOLOOP_RELEASE_DIR }); return inner(argv, options); };
  await assert.rejects(run({ config: { ...base(root), sourceSubdir: "source" }, id: "r1", execute: true, env: ENV, log: quiet, runner }));
  const restoreStart = seen.filter(item => item.name === "start").at(-1);
  assert.equal(restoreStart.dir, join(root, "rel", "old"));
  assert.equal(restoreStart.source, join(root, "rel", "old", "source"));
});

test("the build step carries the previous version's chunk files into the new build and records it", async () => {
  const root = await fresh();
  const assets = release => join(root, "rel", release, "apps", "workbench", "dist", "assets");
  await mkdir(assets("old"), { recursive: true });
  await writeFile(join(assets("old"), "ArrangementPage-OLD.js"), "old page");
  await writeFile(join(assets("old"), "vendor-1.js"), "old vendor");
  const { log, runner: base } = sim();
  // The fake build writes what the real one would: new hashed names, and one name that is the same in both versions.
  const runner = async (argv, options) => {
    if (argv[0] === "sh") { await mkdir(assets("r1"), { recursive: true }); await writeFile(join(assets("r1"), "ArrangementPage-NEW.js"), "new page"); await writeFile(join(assets("r1"), "vendor-1.js"), "new vendor"); }
    return base(argv, options);
  };
  await go(root, { runner });
  assert.deepEqual((await readdir(assets("r1"))).sort(), ["ArrangementPage-NEW.js", "ArrangementPage-OLD.js", "vendor-1.js"]);
  assert.equal(await readFile(join(assets("r1"), "vendor-1.js"), "utf8"), "new vendor", "a same-named file is not overwritten");
  const carried = (await stateOf(root, "r1")).acceptance.carriedAssets;
  const { oldestUsableEntry, ...counts } = carried;
  assert.deepEqual(counts, { generation: 1, copied: 1, expired: 0, unchanged: 1, bytes: "old page".length, retainedGenerations: 2 });
  assert.equal(oldestUsableEntry.generation, 0, "the readback names the oldest entry that still works");
  assert.match(oldestUsableEntry.builtAt, /^\d{4}-\d\d-\d\dT/);
  order(log, "sh", "stop"); // carried before anything is stopped
});

test("carryAssets can be switched off and is validated in the config", async () => {
  const root = await fresh();
  const assets = release => join(root, "rel", release, "apps", "workbench", "dist", "assets");
  await mkdir(assets("old"), { recursive: true }); await writeFile(join(assets("old"), "A-OLD.js"), "x");
  const { runner: inner } = sim();
  const runner = async (argv, options) => { if (argv[0] === "sh") { await mkdir(assets("r1"), { recursive: true }); await writeFile(join(assets("r1"), "A-NEW.js"), "y"); } return inner(argv, options); };
  await run({ config: { ...base(root), carryAssets: false }, id: "r1", execute: true, env: ENV, log: quiet, runner });
  assert.deepEqual(await readdir(assets("r1")), ["A-NEW.js"]);
  for (const bad of [{ keep: 0 }, { keep: 1.5 }, { keepDays: -1 }, { keepDays: "7" }, { assetsDir: "/abs" }, { assetsDir: "../x" }, "yes"])
    assert.throws(() => loadConfig(JSON.stringify({ ...base("/srv/x"), carryAssets: bad }), "/etc/r.json"), /carryAssets/);
  assert.ok(loadConfig(JSON.stringify({ ...base("/srv/x"), carryAssets: { keep: 5, keepDays: 14, assetsDir: "web/dist/assets" } }), "/etc/r.json"));
});

// ---- Task b3f61c08: the release writes build-info.json and proves /api/version reports the released commit.
const withVersionCheck = (root, over = {}) => ({ ...base(root), skipVersionCheck: false, versionUrl: "http://127.0.0.1:4319/api/version", versionCheck: { retries: 2, intervalMs: 0 }, ...over });
const goChecked = (root, { runner, fetchVersion, config = {}, id = "r1" }) => run({ config: withVersionCheck(root, config), id, execute: true, env: ENV, log: quiet, runner, fetchVersion, sleep: async () => {} });

test("V1. the build step writes build-info.json with the release commit and a build time, and records it", async () => {
  const root = await fresh();
  const { runner } = sim();
  const seen = [];
  const result = await goChecked(root, { runner, fetchVersion: async url => { seen.push(url); return { commit: SHA, builtAt: "2026-11-15T08:00:00.000Z" }; } });
  const info = JSON.parse(await readFile(join(root, "rel", "r1", "build-info.json"), "utf8"));
  assert.equal(info.commit, SHA);
  assert.ok(!Number.isNaN(Date.parse(info.builtAt)) && new Date(info.builtAt).toISOString() === info.builtAt);
  assert.deepEqual(result.acceptance.buildInfo, info);
  assert.equal(result.acceptance.versionCheck.result, "passed");
  assert.equal(result.acceptance.versionCheck.commit, SHA);
  assert.deepEqual(seen, ["http://127.0.0.1:4319/api/version"]);
});

test("V2. the file is written where the server reads it: the source directory root (sourceSubdir honoured)", async () => {
  const root = await fresh();
  const { runner } = sim();
  await goChecked(root, { runner, config: { sourceSubdir: "source" }, fetchVersion: async () => ({ commit: SHA }) });
  assert.equal(JSON.parse(await readFile(join(root, "rel", "r1", "source", "build-info.json"), "utf8")).commit, SHA);
});

test("V3. a service that reports another commit fails the post-check: the old service is restored, the failure is recorded, the link goes back", async () => {
  const root = await fresh();
  const { log, runner } = sim();
  await assert.rejects(goChecked(root, { runner, fetchVersion: async () => ({ commit: "a".repeat(40) }) }), /Version check failed after 3 tries: the service reports commit aaaaaaaaaaaa, not the release commit cccccccccccc/);
  const saved = await stateOf(root, "r1");
  assert.equal(saved.failedAt, "post-check");
  assert.equal(saved.recovery.result, "restored");
  assert.equal(saved.acceptance.versionCheck.result, "failed");
  assert.equal(saved.acceptance.postCheck, "failed");
  assert.equal(await readlink(join(root, "current")), join(root, "rel", "old"), "the link points back at the previous release");
  assert.ok(log.lastIndexOf("start") > log.indexOf("check"), "the old version was started again after the failed check");
});

test("V4. a service that reports no commit (build-info.json missing) fails the same way; a service that is slow to answer is asked again", async () => {
  const root = await fresh();
  const { runner } = sim();
  await assert.rejects(goChecked(root, { runner, fetchVersion: async () => ({ commit: null, builtAt: null }) }), /the service reports no commit/);
  const root2 = await fresh();
  let calls = 0;
  const ok = await goChecked(root2, { runner: sim().runner, fetchVersion: async () => { calls += 1; if (calls < 3) throw new Error("connect ECONNREFUSED"); return { commit: SHA }; } });
  assert.equal(ok.acceptance.versionCheck.attempts, 3);
  const root3 = await fresh();
  await assert.rejects(goChecked(root3, { runner: sim().runner, fetchVersion: async () => { throw new Error("connect ECONNREFUSED"); } }), /no usable answer \(connect ECONNREFUSED\)/);
});

test("V5. if build-info.json cannot be written the build step fails before anything is stopped", async () => {
  const root = await fresh();
  const failing = sim();
  const runner = async (argv, options) => (argv[0] === "git" && argv.includes("rev-parse") && argv.includes("HEAD") && !argv.some(part => String(part).startsWith("origin/")) && failing.log.includes("sh") ? "not-a-hash" : failing.runner(argv, options));
  await assert.rejects(goChecked(root, { runner, fetchVersion: async () => ({ commit: SHA }) }), /Cannot write build-info.json/);
  assert.ok(!failing.log.includes("stop"), `nothing was stopped: ${failing.log.join(",")}`);
  const saved = await stateOf(root, "r1");
  assert.equal(saved.failedAt, "build"); assert.equal(saved.recovery, undefined);
});

test("V6. the config needs versionUrl (http or https) unless skipVersionCheck is set; the skip is recorded and warned about", async () => {
  const withoutUrl = { ...base("/srv/x"), skipVersionCheck: undefined };
  assert.throws(() => loadConfig(JSON.stringify(withoutUrl), "/etc/r.json"), /config\.versionUrl .* is required, or set config\.skipVersionCheck: true/);
  assert.throws(() => loadConfig(JSON.stringify({ ...withoutUrl, versionUrl: "ftp://x/api/version" }), "/etc/r.json"), /versionUrl/);
  assert.ok(loadConfig(JSON.stringify({ ...withoutUrl, versionUrl: "http://127.0.0.1:4318/api/version" }), "/etc/r.json"));
  assert.ok(loadConfig(JSON.stringify(base("/srv/x")), "/etc/r.json"), "skipVersionCheck: true is an explicit opt-out");
  assert.throws(() => loadConfig(JSON.stringify({ ...base("/srv/x"), skipVersionCheck: "yes" }), "/etc/r.json"), /must be true or false/);
  assert.throws(() => loadConfig(JSON.stringify({ ...withoutUrl, versionUrl: "http://h/v", versionCheck: { retries: -1 } }), "/etc/r.json"), /versionCheck\.retries/);
  const root = await fresh(); const lines = [];
  const result = await run({ config: base(root), id: "r1", execute: true, env: ENV, log: line => lines.push(line), runner: sim().runner });
  assert.equal(result.acceptance.versionCheck, "skipped by config");
  assert.ok(lines.some(line => /WARN version check skipped/.test(line)));
});

test("V7. sameCommit takes a prefix of either side (7 to 40 hex digits) and nothing else; the dry run says build-info and the version check are planned", async () => {
  assert.ok(sameCommit(SHA, SHA) && sameCommit(SHA.slice(0, 7), SHA) && sameCommit(SHA, SHA.slice(0, 12)));
  assert.ok(!sameCommit(null, SHA) && !sameCommit("", SHA) && !sameCommit("cccccc", SHA) && !sameCommit("d".repeat(7), SHA) && !sameCommit("not-hex!", SHA));
  const root = await fresh(); const lines = [];
  await run({ config: withVersionCheck(root), id: "r1", execute: false, env: ENV, log: line => lines.push(line), runner: sim().runner });
  assert.ok(lines.some(line => /PLAN build:.*write build-info\.json/.test(line)));
  assert.ok(lines.some(line => /PLAN post-check:.*GET \/api\/version must report the release commit/.test(line)));
});

test("K1. skill sync: the release records which workspaces read the release's skills and which do not; a workspace left behind does not stop the steps, and the release then ends as failed", async () => {
  const root = await fresh();
  const { runner: inner } = sim();
  const source = join(root, "rel", "r1");
  // the fake `git worktree add` creates the source directory; this one also puts the release's skills in it
  const runner = async (argv, options) => {
    const out = await inner(argv, options);
    if (argv[0] === "git" && argv.includes("worktree")) { await mkdir(join(source, ".agents", "skills", "x"), { recursive: true }); await writeFile(join(source, ".agents", "skills", "x", "SKILL.md"), "x\n"); }
    return out;
  };
  const config = { ...base(root), skillSync: { workspaces: [join(root, "no-such-workspace")], lister: async () => [] } };
  const lines = [];
  const result = await run({ config, id: "r1", execute: true, env: ENV, log: line => lines.push(line), runner });
  assert.equal(result.steps.at(-1).step, "post-check");
  const saved = await stateOf(root, "r1");
  assert.equal(saved.acceptance.postCheck, "passed", "every step ran: the instance is up on the new release");
  assert.equal(saved.acceptance.skillSync.summary, "技能同步：1 个工作区，0 个一致（其中本次更新 0 个），1 个未同步，没同步的要人处理");
  assert.match(saved.skillSyncFailed, /1 个未同步/, "the release ends as failed and says why");
  assert.ok(lines.some(line => /^FAILED skills: /.test(line)), "loudly, as the last word of the run");
  assert.deepEqual(saved.acceptance.skillSync.unsynced.map(item => item.reason), ["目录不存在"]);
  assert.ok(lines.some(line => /技能同步：1 个工作区/.test(line)) && lines.some(line => /未同步 .*no-such-workspace：目录不存在/.test(line)));
  // a release with no skillSync configured records nothing about it
  const root2 = await fresh();
  await run({ config: base(root2), id: "r2", execute: true, env: ENV, log: quiet, runner: sim().runner });
  assert.equal((await stateOf(root2, "r2")).acceptance.skillSync, undefined);
  // a source directory without skills: recorded as not checked, the release is still fine
  const root3 = await fresh();
  await run({ config: { ...base(root3), skillSync: { workspaces: [join(root3, "w")] } }, id: "r3", execute: true, env: ENV, log: quiet, runner: sim().runner });
  const third = await stateOf(root3, "r3");
  assert.equal(third.acceptance.postCheck, "passed"); assert.match(third.acceptance.skillSync.summary, /没有核对/);
});

test("K2. the skill sync workspaces are config: absolute, outside the repository", () => {
  const ok = { ...base("/srv/x"), skillSync: { workspaces: ["/srv/ws/one"] } };
  assert.doesNotThrow(() => loadConfig(JSON.stringify(ok), "/etc/release.json"));
  assert.throws(() => loadConfig(JSON.stringify({ ...ok, skillSync: { workspaces: ["rel/ws"] } }), "/etc/release.json"), /absolute paths/);
  assert.deepEqual(loadConfig(JSON.stringify({ ...ok, skillSync: { workspaces: ["/srv/ws/one"], sessions: { cli: "/srv/bin/evoloop", project: "P" } } }), "/etc/release.json").skillSync.sessions, { cli: "/srv/bin/evoloop", project: "P" });
  assert.throws(() => loadConfig(JSON.stringify({ ...ok, skillSync: { workspaces: ["/srv/ws/one"], sessions: { cli: "evoloop", project: "P" } } }), "/etc/release.json"), /skillSync\.sessions/);
  assert.throws(() => loadConfig(JSON.stringify({ ...ok, skillSync: { workspaces: [join(repoRoot, "apps")] } }), "/etc/release.json"), /outside the repository/);
});

test("K3. dry run, stopped-window sync, read-only post-check and rollback on temporary workspaces", async t => {
  const root = await fresh();
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" }).trim();
  const head = dir => git(dir, "rev-parse", "HEAD");
  const previous = join(root, "rel", "old"), source = join(root, "rel", "next");
  const clean = join(root, "clean"), edited = join(root, "edited"), file = ".agents/skills/example/SKILL.md";
  await mkdir(join(previous, ".agents/skills/example"), { recursive: true });
  git(previous, "init", "-qb", "main");
  await writeFile(join(previous, file), "old");
  git(previous, "add", "."); git(previous, "commit", "-qm", "old");
  for (const dest of [source, clean, edited]) git(root, "clone", "-q", previous, dest);
  await writeFile(join(source, file), "new"); git(source, "commit", "-qam", "new");
  git(clean, "fetch", "-q", source, "main");
  await writeFile(join(edited, file), "local");
  const old = head(previous), next = head(source);
  const config = { ...base(root), skillSync: { workspaces: [clean, edited], lister: async () => [] } };
  const id = "next", lines = [];
  const options = { id, ref: next, config, env: ENV, log: line => lines.push(line) };
  await run({ ...options, runner: () => assert.fail("dry run executed a hook") });
  const plan = lines.map(line => line.split(":")[0]);
  order(plan, "PLAN stop", "PLAN skill-sync"); order(plan, "PLAN skill-sync", "PLAN start");
  order(plan, "PLAN post-check", "PLAN skill-verify");
  assert.equal(head(clean), old);
  const { runner: simulate } = sim();
  let changeAfterCheck = false;
  const atHooks = [];
  const runner = async (argv, options) => {
    if (argv[0] === "git" && argv.includes("rev-parse")) return argv[2] === previous ? old : next;
    if (["wait", "stop", "start", "check"].includes(argv[0])) atHooks.push([argv[0], head(clean)]);
    if (argv[0] === "check" && changeAfterCheck) git(clean, "checkout", "-q", "--detach", old);
    return simulate(argv, options);
  };
  await run({ ...options, execute: true, runner });
  assert.deepEqual(atHooks, [["wait", old], ["stop", old], ["start", next], ["check", next]]);
  const { skillSync, skillVerification } = (await stateOf(root, id)).acceptance;
  assert.ok(skillSync.stoppedWindow.waitIdleCompletedAt && skillSync.stoppedWindow.stopCompletedAt);
  assert.deepEqual(skillSync.workspaces.map(row => [row.from, row.to, row.result]), [[old, next, "updated"], [old, old, "unsynced"]]);
  assert.match(skillSync.workspaces[1].reason, /技能目录有本地改动/);
  assert.equal(await readFile(join(edited, file), "utf8"), "local");
  assert.deepEqual(skillVerification.workspaces.map(row => row.differentFiles), [[], ["example/SKILL.md"]]);

  // A clean, idle checkout drifts during the post-check hook. A second sync could move it.
  changeAfterCheck = true;
  await run({ ...options, execute: true, only: ["post-check"], runner });
  assert.equal(head(clean), old, "post-check must leave a clean but divergent checkout alone");
  assert.deepEqual((await stateOf(root, id)).acceptance.skillVerification.workspaces[0].differentFiles, ["example/SKILL.md"]);
  changeAfterCheck = false;
  await run({ ...options, execute: true, only: ["stop"], runner });
  assert.equal(head(clean), old, "an earlier drain in the record cannot authorize this partial run");
  assert.match((await stateOf(root, id)).acceptance.skillSync.error, /wait-idle/);

  git(clean, "checkout", "-q", "main");
  atHooks.length = 0;
  const heard = [];
  const asked = [];
  await rollback({ ...options, execute: true, log: line => heard.push(line), runner: async (argv, opts) => {
    if (["wait", "stop", "start"].includes(argv[0])) asked.push((await stateOf(root, id)).rollbacks.at(-1).drain); return runner(argv, opts);
  } });
  assert.deepEqual(atHooks, [["wait", next], ["stop", next], ["start", old], ["check", old]]);
  const back = (await stateOf(root, id)).rollbacks.at(-1);
  // It turned the drain on for that and turned nothing off: whoever switched back has to know. Once the service is started, its hook may have.
  assert.deepEqual([asked, back.drain], [["may be on", "on", "may be on"], "may be on"]); assert.match(heard.at(-1), /^The drain may be on: .*release-drain\.mjs status.*release-drain\.mjs release/);
  assert.equal(back.skillSync.commit, old);
  assert.deepEqual(back.skillSync.workspaces.map(row => [row.from, row.to]), [[next, old], [old, old]]);
  assert.equal(git(clean, "rev-parse", "main"), next, "rollback preserves the base branch");
  assert.deepEqual(back.skillVerification.workspaces[0].differentFiles, []);
  assert.equal(await readFile(join(edited, file), "utf8"), "local");

  // When a post-check fails after start, recovery needs a fresh drain before restoring workspaces.
  atHooks.length = 0;
  let failOnce = true;
  await assert.rejects(run({ ...options, execute: true, runner: async (argv, opts) => {
    const out = await runner(argv, opts);
    if (argv[0] === "check" && failOnce) { failOnce = false; throw new Error("rehearsal post-check failed"); }
    return out;
  } }), /rehearsal post-check failed/);
  const { recovery } = await stateOf(root, id);
  assert.equal(recovery.result, "restored");
  assert.deepEqual(atHooks.slice(-4), [["wait", next], ["stop", next], ["start", old], ["check", old]]);
  assert.equal(recovery.skillSync.commit, old); assert.equal(recovery.drain, "may be on");
  assert.deepEqual(recovery.skillVerification.workspaces[0].differentFiles, []);

  // The hook that did not get to the end of its wait may have turned it on all the same, and that is said also where the way back fails.
  git(clean, "checkout", "-q", "main"); await run({ ...options, execute: true, runner }); heard.length = 0;
  await assert.rejects(rollback({ ...options, execute: true, log: line => heard.push(line), runner: async (argv, opts) => {
    if (argv[0] === "wait" || argv[0] === "start") throw new Error(`no ${argv[0]}`); return runner(argv, opts);
  } }), /no start/);
  assert.equal((await stateOf(root, id)).rollbacks.at(-1).drain, "may be on"); assert.match(heard.at(-1), /^The drain may be on: /);
});

test("release retention deletes only superseded and safely failed releases, with the previous worktree still usable for rollback", async t => {
  const root = await mkdtemp(join(tmpdir(), "release-retention-"));
  const config = { ...base(root), sourceSubdir: "source" };
  const git = async (args, { cwd }) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const sha = (await git(["-C", repoRoot, "rev-parse", "HEAD"], { cwd: repoRoot })).trim();
  const outside = join(config.releaseRoot, "unrelated");
  t.after(async () => {
    for (const id of await readdir(config.releaseRoot)) {
      try { await git(["-C", repoRoot, "worktree", "remove", "--force", join(config.releaseRoot, id, "source")], { cwd: repoRoot }); } catch {}
    }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(outside, { recursive: true });
  const readManifest = async () => JSON.stringify({ files: ["db.dump"] });
  const runIsolated = async (id, extra = {}) => {
    const fake = sim(extra);
    const runner = (argv, options) => {
      if (argv[0] !== "git") return fake.runner(argv, options);
      if (argv[3] === "fetch") return "";
      if (argv[3] === "rev-parse" && argv[4] === "origin/main") return sha;
      if (argv[3] === "merge-base") return git([...argv.slice(1, -1), sha], options);
      return git(argv.slice(1), options);
    };
    return run({ config, id, runner, allowNoPrevious: id === "r1", execute: true, env: ENV,
      readManifest, log: quiet, listWorkingDirectories: () => [] });
  };
  await runIsolated("r1");
  await assert.rejects(runIsolated("broken", { fail: { sh: 1 } }), /sh failed/);
  assert.deepEqual((await readdir(config.releaseRoot)).sort(), ["broken", "r1", "unrelated"]);
  const r2 = await runIsolated("r2");
  assert.deepEqual(r2.acceptance.retention.removed, ["broken"]);
  assert.deepEqual((await readdir(config.releaseRoot)).sort(), ["r1", "r2", "unrelated"]);
  const r3 = await runIsolated("r3");
  assert.deepEqual(r3.acceptance.retention, { keep: 2, removed: ["r1"], skipped: [] });
  assert.deepEqual((await readdir(config.releaseRoot)).sort(), ["r2", "r3", "unrelated"]);
  const worktrees = await git(["-C", repoRoot, "worktree", "list", "--porcelain"], { cwd: repoRoot });
  assert.ok(!worktrees.includes(join(config.releaseRoot, "r1", "source")));
  assert.equal((await stateOf(root, "broken")).failedAt, "build");
  await rollback({ config, id: "r3", execute: true, env: {}, log: quiet, runner: sim().runner });
  assert.equal(await readlink(config.currentLink), join(config.releaseRoot, "r2"));
  assert.equal((await git(["-C", join(config.releaseRoot, "r2", "source"), "rev-parse", "HEAD"], { cwd: repoRoot })).trim(), sha);
});

test("a threshold higher than available space stops release before hooks, worktrees or a state directory", async t => {
  const root = await mkdtemp(join(tmpdir(), "pre-release-disk-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { bavail, bsize } = await statfs(root);
  const env = { ...ENV, EVOLOOP_MIN_FREE_GIB: String(Math.ceil(bavail * bsize / (1024 ** 3)) + 1) };
  const config = base(root);
  await assert.rejects(run({ config, id: "low", execute: true, env, log: quiet, runner: () => assert.fail("no command may run") }),
    /磁盘空间不足，发布尚未开始。剩余 \d+\.\d+ GiB/);
  assert.deepEqual(await readdir(root), []);
  assert.throws(() => loadConfig(JSON.stringify({ ...config, retainReleases: 1 }), join(root, "config.json")), /retainReleases/);
  assert.equal(loadConfig(JSON.stringify({ ...config, retainReleases: 3 }), join(root, "config.json")).retainReleases, 3);
});

test("K4. a workspace left behind ends the release with code 3 and is synced later while the service runs; a seat at work waits, a clean check clears the mark", async t => {
  const root = await fresh();
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" }).trim();
  const head = dir => git(dir, "rev-parse", "HEAD");
  const previous = join(root, "rel", "old"), source = join(root, "rel", "next");
  const seat = join(root, "seat"), file = ".agents/skills/example/SKILL.md";
  await mkdir(join(previous, ".agents/skills/example"), { recursive: true });
  git(previous, "init", "-qb", "main");
  await writeFile(join(previous, file), "old");
  git(previous, "add", "."); git(previous, "commit", "-qm", "old");
  for (const dest of [source, seat]) git(root, "clone", "-q", previous, dest);
  await writeFile(join(source, file), "new"); git(source, "commit", "-qam", "new");
  git(seat, "fetch", "-q", source, "main");
  await writeFile(join(seat, "README.md"), "a tracked edit\n"); git(seat, "add", "README.md");
  const old = head(previous), next = head(source);
  const config = { ...base(root), skillSync: { workspaces: [seat], lister: async () => [] } };
  const id = "next", lines = [];
  const { runner: simulate } = sim();
  const runner = async (argv, options) => argv[0] === "git" && argv.includes("rev-parse") ? (argv[2] === previous ? old : next) : simulate(argv, options);
  const options = { id, config, env: ENV, log: line => lines.push(line), runner };
  await run({ ...options, ref: next, execute: true });
  const failed = await stateOf(root, id);
  assert.equal(failed.acceptance.postCheck, "passed", "the release itself is in place");
  assert.match(failed.skillSyncFailed, /1 个未同步/);
  assert.ok(lines.some(line => /^FAILED skills: the new release is running/.test(line)));
  assert.ok(lines.some(line => line.includes(`release.mjs skills --id ${id} --execute`)), "the way on is named");
  assert.equal(head(seat), old);

  // The person deals with the edit; the seat is at work when the live sync comes, so it waits and the mark stays.
  git(seat, "reset", "-q", "--hard");
  const plan = await syncRunningSkills({ ...options, runActive: async () => false });
  assert.equal(head(seat), old, "without --execute nothing moves");
  assert.equal(plan.plan.workspaces[0].result, "different");
  const busy = await syncRunningSkills({ ...options, execute: true, runActive: async () => "Run 1234abcd" });
  assert.equal(head(seat), old);
  assert.match(busy.acceptance.skillSync.unsynced[0].reason, /进行中的 Run（Run 1234abcd）/);
  assert.ok(busy.skillSyncFailed);
  // Idle now: synced without any hook (no stop, backup, migrate or start), and the clean check clears the mark.
  const hooksBefore = lines.filter(line => /^RUN /.test(line)).length;
  const done = await syncRunningSkills({ ...options, execute: true, runActive: async () => false });
  assert.equal(head(seat), next);
  assert.equal(done.skillSyncFailed, undefined);
  assert.equal((await stateOf(root, id)).skillSyncFailed, undefined);
  assert.equal(lines.filter(line => /^RUN /.test(line)).length, hooksBefore, "no release step ran");
  await assert.rejects(syncRunningSkills({ ...options, id: "other", execute: true, runActive: async () => false }), /No release record/);
});

test("K5. a post-check alone clears an earlier skills failure once every workspace matches, and only then", async t => {
  const root = await fresh();
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" }).trim();
  const previous = join(root, "rel", "old"), source = join(root, "rel", "next"), seat = join(root, "seat"), file = ".agents/skills/example/SKILL.md";
  await mkdir(join(previous, ".agents/skills/example"), { recursive: true });
  git(previous, "init", "-qb", "main");
  await writeFile(join(previous, file), "old"); git(previous, "add", "."); git(previous, "commit", "-qm", "old");
  for (const dest of [source, seat]) git(root, "clone", "-q", previous, dest);
  await writeFile(join(source, file), "new"); git(source, "commit", "-qam", "new");
  await writeFile(join(seat, file), "local");
  const old = git(previous, "rev-parse", "HEAD"), next = git(source, "rev-parse", "HEAD");
  const { runner: simulate } = sim();
  const runner = async (argv, options) => argv[0] === "git" && argv.includes("rev-parse") ? (argv[2] === previous ? old : next) : simulate(argv, options);
  const options = { id: "next", ref: next, config: { ...base(root), skillSync: { workspaces: [seat], lister: async () => [] } }, env: ENV, log: () => {}, runner };
  await run({ ...options, execute: true });
  assert.ok((await stateOf(root, "next")).skillSyncFailed);
  await run({ ...options, execute: true, only: ["post-check"] });
  assert.ok((await stateOf(root, "next")).skillSyncFailed, "still different: still marked");
  git(seat, "checkout", "-q", "--", file); git(seat, "fetch", "-q", source, "main"); git(seat, "merge", "-q", "--ff-only", "FETCH_HEAD");
  await run({ ...options, execute: true, only: ["post-check"] });
  assert.equal((await stateOf(root, "next")).skillSyncFailed, undefined, "fixed by hand and checked: cleared");
});
