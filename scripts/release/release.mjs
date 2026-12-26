#!/usr/bin/env node
// Reusable release runner. It contains only generic steps; every host, path, service name and
// identity file comes from a private config file outside the repository (EVOLOOP_RELEASE_CONFIG).
// Default is a dry run that prints the plan. Nothing is executed without --execute.
import { carryAssets, DEFAULT_KEEP, DEFAULT_KEEP_DAYS } from "./carry-assets.mjs";
import { checkSkillSync, sessionRunCheck, skippedWorkspaces, syncSkills, verifySkills } from "./sync-skills.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, rmdir, stat, symlink, readlink, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { availableDiskBytes, requireDiskSpace } from "../lib/disk-space.mjs";
import { readOnlyForGood } from "../lib/release-drain.mjs";
import { makeAdapters } from "../ops/disk-reclaim.mjs";
import { pruneReleases, retainedReleaseCount, validReleaseId } from "./release-retention.mjs";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const STEPS = ["prepare", "build", "test", "preflight", "wait-idle", "stop", "backup", "migrate", "switch", "repoint-cli", "start", "post-check"];
// Steps from "stop" on change what is running; a failure there must restore the old service.
const FIRST_DISRUPTIVE = STEPS.indexOf("stop");
// Hook steps have no default: the host-specific action must be named in the private config.
const HOOKS = new Set(["wait-idle", "stop", "repoint-cli", "start", "post-check"]);
const OPTIONAL_HOOKS = new Set(["repoint-cli"]);
// optional: data-counts prints a stable text snapshot of row counts (run while the service is stopped);
// post-migrate runs project-specific checks right after the migration, still before the switch.
const EXTRA_HOOKS = new Set(["data-counts", "post-migrate"]);
const fromRepo = path => resolve(path).startsWith(repoRoot + sep) || resolve(path) === repoRoot;

export function loadConfig(text, path) {
  if (!isAbsolute(path) || fromRepo(path)) throw new Error("Release config must be an absolute path outside the repository");
  const config = JSON.parse(text);
  retainedReleaseCount(config);
  if (config.protectedPaths !== undefined && (!Array.isArray(config.protectedPaths)
    || !config.protectedPaths.every(path => typeof path === "string" && isAbsolute(path)))) throw new Error("config.protectedPaths must list absolute paths");
  for (const key of ["releaseRoot", "currentLink", "stateDir"]) {
    if (!config[key] || !isAbsolute(config[key])) throw new Error(`config.${key} must be an absolute path`);
    if (fromRepo(config[key])) throw new Error(`config.${key} must be outside the repository`);
  }
  for (const [name, argv] of Object.entries(config.hooks ?? {})) {
    if (!HOOKS.has(name) && !EXTRA_HOOKS.has(name)) throw new Error(`Unknown hook: ${name}`);
    if (!Array.isArray(argv) || !argv.length || argv.some(part => typeof part !== "string")) throw new Error(`hooks.${name} must be a non-empty argv array`);
  }
  for (const name of HOOKS) if (!OPTIONAL_HOOKS.has(name) && !config.hooks?.[name]) throw new Error(`config.hooks.${name} is required`);
  if (config.carryAssets !== undefined && config.carryAssets !== false) {
    const { assetsDir, keep, keepDays } = config.carryAssets ?? {};
    if (typeof config.carryAssets !== "object" || (keep !== undefined && (!Number.isInteger(keep) || keep < 1)) || (keepDays !== undefined && (typeof keepDays !== "number" || !Number.isFinite(keepDays) || keepDays < 0))) throw new Error("config.carryAssets must be false or { keep (whole number >= 1), keepDays (number >= 0), assetsDir }");
    if (assetsDir !== undefined && (typeof assetsDir !== "string" || isAbsolute(assetsDir) || assetsDir.split(/[\\/]/).includes(".."))) throw new Error("config.carryAssets.assetsDir must be a relative path inside the source directory");
  }
  if (!config.backup?.out || !isAbsolute(config.backup.out) || !config.backup.blobRoot) throw new Error("config.backup.out (absolute) and config.backup.blobRoot are required");
  // Where the source tree sits inside a release directory: "" (default) = the release directory itself is the checkout;
  // "source" = a layout of <release>/source plus sibling directories (runtime, artifacts) that hooks fill in.
  if (config.sourceSubdir !== undefined && (typeof config.sourceSubdir !== "string" || isAbsolute(config.sourceSubdir) || config.sourceSubdir.split(/[\\/]/).includes("..") || /[\0]/.test(config.sourceSubdir))) throw new Error("config.sourceSubdir must be a relative path without ..");
  // Optional: only read, to say whether the version before can read it too (can-read.mjs). The private configuration is the one named in backup.integrations.
  if (config.identityFile !== undefined && (typeof config.identityFile !== "string" || !isAbsolute(config.identityFile) || fromRepo(config.identityFile))) throw new Error("config.identityFile must be an absolute path outside the repository");
  if (!config.database?.name) throw new Error("config.database.name is required: the release refuses a database other than the one it expects");
  // The release proves what it deployed: after post-check, GET <versionUrl> must report the release commit (written to build-info.json by the build step).
  // Without it a release can succeed while the page silently shows "version not read". Opting out must be explicit.
  if (config.skipVersionCheck !== undefined && typeof config.skipVersionCheck !== "boolean") throw new Error("config.skipVersionCheck must be true or false");
  if (!config.skipVersionCheck) {
    let url; try { url = new URL(config.versionUrl); } catch { url = null; }
    if (!url || !/^https?:$/.test(url.protocol)) throw new Error("config.versionUrl (the http(s) URL of GET /api/version of the service being released) is required, or set config.skipVersionCheck: true");
  }
  // Between stop and start, the managed workspaces may be updated to the release commit; the
  // workspaces are named here, in the private config, never in the repository.
  const skillSync = checkSkillSync(config.skillSync);
  for (const path of skillSync?.workspaces ?? []) if (fromRepo(path)) throw new Error(`config.skillSync.workspaces must be outside the repository: ${path}`);
  const check = config.versionCheck ?? {};
  for (const key of ["retries", "intervalMs", "timeoutMs"]) if (check[key] !== undefined && (!Number.isInteger(check[key]) || check[key] < 0)) throw new Error(`config.versionCheck.${key} must be a non-negative integer`);
  return config;
}

/** The commit the service reports and the one released are the same when one is a prefix of the other (7–40 hex digits each). */
export const sameCommit = (reported, expected) => {
  const a = String(reported ?? "").toLowerCase(), b = String(expected ?? "").toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(a) && /^[0-9a-f]{7,40}$/.test(b) && (a.startsWith(b) || b.startsWith(a));
};

/** build-info.json in the deployed directory root: what GET /api/version and the roadmap's "deployed milestone" read. */
export async function writeBuildInfo({ sourceDir, runner, env, now = () => new Date() }) {
  const commit = String(await runner(["git", "-C", sourceDir, "rev-parse", "HEAD"], { cwd: sourceDir, env, capture: true })).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Cannot write build-info.json: HEAD of ${sourceDir} is not a commit hash`);
  const info = { commit, builtAt: now().toISOString() };
  await writeFile(join(sourceDir, "build-info.json"), `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

const fetchVersionJson = async (url, timeoutMs) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`GET /api/version answered ${response.status}`);
  return response.json();
};

/**
 * After the service is up: GET /api/version must report the commit that was released. A service that is not answering yet is asked again
 * (`retries` times, `intervalMs` apart); an answer with another commit, or with none, fails at once at the last try. Throws on failure.
 */
export async function checkVersion({ url, expected, fetchVersion = fetchVersionJson, retries = 10, intervalMs = 3000, timeoutMs = 5000, sleep = ms => new Promise(done => setTimeout(done, ms)), log = () => {} }) {
  let last = "no answer";
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const body = await fetchVersion(url, timeoutMs);
      const commit = body?.commit ?? null;
      if (sameCommit(commit, expected)) return { commit, builtAt: body?.builtAt ?? null, attempts: attempt + 1 };
      last = commit === null ? "the service reports no commit (build-info.json missing or unreadable)" : `the service reports commit ${String(commit).slice(0, 12)}, not the release commit ${expected.slice(0, 12)}`;
    } catch (error) { last = `no usable answer (${String(error.message).split("\n")[0].slice(0, 100)})`; }
    if (attempt < retries) { log(`version check: ${last}; asking again in ${intervalMs} ms`); await sleep(intervalMs); }
  }
  throw new Error(`Version check failed after ${retries + 1} tries: ${last}`);
}

const fetchHealthJson = async (url, timeoutMs) => (await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })).json(); // one that may not write answers 503, with its reasons
/** What the service that runs now says of its database, for the record of a switch back that did not come through: asked once, and never guessed. */
async function askService(config, fetchHealth) {
  if (!config.versionUrl) return { asked: "not asked: config.versionUrl is not set" };
  try {
    const health = await fetchHealth(new URL("../health", config.versionUrl).href, config.versionCheck?.timeoutMs ?? 5000);
    if (typeof health?.status !== "string") throw new Error("not the answer of this service");
    return { readOnly: readOnlyForGood(health), status: health.status };
  } catch (error) { return { asked: `no usable answer: ${String(error.message).split("\n")[0].slice(0, 100)}${error.cause?.code ? ` (${error.cause.code})` : ""}` }; }
}
const RUNS_OLD = new Set(["start", "post-check"]); // in a switch back: where the service that answers may be the old one
const saidOf = service => service.readOnly ? `The service that runs can only be read: its database has migrations it does not know (${service.readOnly.join(", ")}). What can be done: docs/architecture/deployment.md §2, 发布脚本的边界.`
  : service.asked ? `What runs now is not known (${service.asked}); the service may be down.` : `The service that runs answers "${service.status}" and does not say that its database is newer than it is.`;

// The live database named by EVOLOOP_DATABASE_URL must be exactly the one the private config expects.
export function checkDatabaseTarget(config, env = process.env, doing = "release") {
  const url = env.EVOLOOP_DATABASE_URL;
  if (!url) throw new Error("EVOLOOP_DATABASE_URL is not set");
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error("EVOLOOP_DATABASE_URL is not a valid PostgreSQL URL"); }
  const name = decodeURIComponent(parsed.pathname.slice(1));
  const expected = config.database;
  const problems = [];
  if (name !== expected.name) problems.push(`database name "${name}" does not match the expected "${expected.name}"`);
  if (expected.host && parsed.hostname !== expected.host) problems.push(`database host does not match the expected host`);
  if (expected.port && String(parsed.port || "5432") !== String(expected.port)) problems.push(`database port does not match the expected port`);
  if (problems.length) throw new Error(`Refusing to ${doing}: ${problems.join("; ")}`);
}

const testEnv = env => {
  const test = env.EVOLOOP_RELEASE_TEST_DATABASE_URL;
  if (!test) throw new Error("The test step needs EVOLOOP_RELEASE_TEST_DATABASE_URL (a dedicated evoloop_*_test database) or config.skipTests");
  if (test === env.EVOLOOP_DATABASE_URL) throw new Error("EVOLOOP_RELEASE_TEST_DATABASE_URL must not be the live database");
  // No test may see the live database, nor behave as if one were configured. EVOLOOP_TEST_GROUP cuts `test:unit` into the groups of the CI jobs. Left over in the operator's shell it would test a part and call it passed.
  return { TEST_DATABASE_URL: test, EVOLOOP_DATABASE_URL: "", EVOLOOP_TEST_GROUP: "" };
};

// Argv for each step; null means the step is a built-in action (prepare, switch) or skipped.
export function commandFor(step, config, ctx) {
  if (HOOKS.has(step)) return config.hooks?.[step] ?? null;
  switch (step) {
    case "build": return ["sh", "-c", "npm ci && npm run build"]; // then carryAssets (built in, see run())
    case "test": return config.skipTests ? null : ["npm", "run", "test:unit"];
    case "preflight": return ["node", "scripts/release/preflight.mjs", "--backup-out", ctx.backupDir];
    case "backup": return ["node", "scripts/backup.mjs", "--out", ctx.backupDir, "--blob-root", config.backup.blobRoot,
      ...(config.backup.wikiSnapshot ? ["--wiki-snapshot", config.backup.wikiSnapshot] : ["--wiki-disabled"]),
      ...(config.backup.integrations ? ["--integrations", config.backup.integrations] : [])];
    case "migrate": return ["npm", "run", "db:migrate"];
    default: return null;
  }
}

// A runner executes argv and resolves with captured stdout when `capture` is set.
const exec = (argv, { cwd, env, capture = false }) => new Promise((resolvePromise, reject) => {
  const child = spawn(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit" });
  let out = "";
  child.stdout?.on("data", chunk => { out += chunk; });
  child.on("error", reject);
  child.on("close", code => code === 0 ? resolvePromise(out) : reject(new Error(`${argv[0]} exited with ${code}`)));
});

/** Where the current link points, as an absolute path (a relative link is resolved against the link's directory). */
async function currentTarget(link) {
  try { return resolve(dirname(link), await readlink(link)); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// Atomic switch: create a temporary link next to the real one and rename over it.
export async function switchLink(link, target) {
  const temp = `${link}.new-${process.pid}`;
  await rm(temp, { force: true });
  await symlink(target, temp);
  await rename(temp, link);
}

const stateFileFor = (config, id) => join(config.stateDir, `release-${id}.json`);
const readState = async (config, id) => { try { return JSON.parse(await readFile(stateFileFor(config, id), "utf8")); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };
const exists = async path => { try { await stat(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };

export function selectSteps({ from = null, only = null }) {
  for (const name of [from, ...(only ?? [])]) if (name && !STEPS.includes(name)) throw new Error(`Unknown step: ${name}. Steps: ${STEPS.join(", ")}`);
  return STEPS.slice(from ? STEPS.indexOf(from) : 0).filter(step => !only || only.includes(step));
}

// Steps from here on are undone when the old service is restored: the wait for idle, the stop, the backup and
// everything after are no longer true of a running system, so a resume must start again from wait-idle.
const FIRST_UNDONE = STEPS.indexOf("wait-idle");
const RESUME_AFTER_RECOVERY = "wait-idle";

async function gitFacts({ runner, env, releaseDir, ref, remote, branch }) {
  const out = async (argv, cwd) => String(await runner(argv, { cwd, env, capture: true })).trim();
  const sha = await out(["git", "-C", releaseDir, "rev-parse", "HEAD"], releaseDir);
  await runner(["git", "-C", repoRoot, "fetch", "--quiet", remote, branch], { cwd: repoRoot, env });
  const remoteHead = await out(["git", "-C", repoRoot, "rev-parse", `${remote}/${branch}`], repoRoot);
  let onRemote = true;
  try { await runner(["git", "-C", repoRoot, "merge-base", "--is-ancestor", sha, `${remote}/${branch}`], { cwd: repoRoot, env }); } catch { onRemote = false; }
  return { sha, ref, remote: `${remote}/${branch}`, remoteHead, onRemote, equalsRemoteHead: sha === remoteHead, checkedAt: new Date().toISOString() };
}

// Hook completion is the authority for a stopped window; never infer it from an old release record.
// `runActive` instead of a stopped window: the live sync of `release skills`, where each workspace's Sessions are asked first.
async function recordSkills({ config, sourceDir, env, runner, log, stoppedWindow, rollbackFrom, runActive, verify = false }) {
  const label = verify ? "技能只读核对" : "技能同步";
  try {
    if (!verify && !runActive && !(stoppedWindow?.waitIdleCompletedAt && stoppedWindow.stopCompletedAt)) throw new Error("缺少本次 wait-idle 和 stop 均已完成的依据，未动");
    const sha = String(await runner(["git", "-C", sourceDir, "rev-parse", "HEAD"], { cwd: sourceDir, env, capture: true })).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("无法读取目标发布提交");
    const settings = config.skillSync;
    const result = verify
      ? await verifySkills({ workspaces: settings.workspaces, sourceDir, sha })
      : await syncSkills({ workspaces: settings.workspaces, sourceDir, sha, stoppedWindow: runActive ? undefined : stoppedWindow, rollbackFrom, runActive,
        baseBranch: settings.baseBranch ?? config.baseBranch ?? "main", remote: settings.remote ?? config.remote ?? "origin", lister: settings.lister });
    log(result.failed ? `FAILED ${result.summary}` : result.summary);
    for (const item of result.updated ?? []) if (item.fromBranch) log(`  已切换 ${item.path}：${item.mode}`);
    for (const item of result.unsynced ?? []) log(`  未同步 ${item.path}：${item.reason}`);
    for (const item of verify ? result.workspaces.filter(row => row.result !== "consistent") : [])
      log(`  不一致 ${item.path}：${item.reason ?? item.differentFiles.slice(0, 5).join("、")}`);
    // Leftovers are listed, never deleted: a person decides whether a file the release does not have should go.
    for (const item of verify ? result.workspaces.filter(row => row.extraFiles?.length).map(row => ({ path: row.path, files: row.extraFiles })) : result.leftovers ?? [])
      log(`  多出的技能文件（未删除）${item.path}：${item.files.slice(0, 8).join("、")}${item.files.length > 8 ? ` 等 ${item.files.length} 个` : ""}`);
    return verify ? result : { ...result, stoppedWindow };
  } catch (error) {
    const summary = `${label}：没有完成（${error.message}）`;
    log(`FAILED ${summary}`);
    return { error: error.message, summary, failed: true, workspaces: await skippedWorkspaces(config.skillSync.workspaces, error.message) };
  }
}

/**
 * The skills verdict of this invocation only: a check that found every workspace consistent clears an earlier failure; a failed sync or
 * check (re)marks it; an invocation that did neither leaves the record as it was.
 */
function markSkills(state, synced, verified, log) {
  if (verified && !verified.failed) { delete state.skillSyncFailed; return; }
  const failures = [synced, verified].filter(item => item?.failed).map(item => item.summary);
  if (!failures.length) return;
  state.skillSyncFailed = failures.join("；");
  log(`FAILED skills: the new release is running; only the seat workspaces below did not get its skills. ${state.skillSyncFailed}`);
  log(`  Fix what each line names, then: release.mjs skills --id ${state.id} --execute (syncs while the service runs; a seat with work in progress is left for later)`);
}

/**
 * Sync the seat workspaces to the running release's skills without stopping anything: each workspace whose Session has a Run or message
 * Turn in progress (read through the coordinator, `skillSync.sessions`) is left alone and named, so run it again later. Then the read-only
 * check, whose result alone decides the record's `skillSyncFailed`. Without `execute` only the check runs.
 */
export async function syncRunningSkills({ config, id, execute = false, log = console.log, runner = exec, env = process.env, runActive }) {
  if (!validReleaseId(id)) throw new Error("Invalid release ID");
  if (!config.skillSync) throw new Error("This release config has no skillSync");
  const operation = async () => {
    const state = await readState(config, id);
    if (!state) throw new Error(`No release record for ${id}`);
    const current = await currentTarget(config.currentLink);
    if (!current || resolve(current) !== resolve(state.releaseDir)) throw new Error(`${id} is not the running release (the current link points at ${current ?? "nothing"}); sync only the running one`);
    const sourceDir = state.sourceDir ?? (config.sourceSubdir ? join(state.releaseDir, config.sourceSubdir) : state.releaseDir);
    const acceptance = state.acceptance ??= {};
    let synced = null;
    if (execute) {
      const busy = runActive ?? (config.skillSync.sessions ? sessionRunCheck(config.skillSync.sessions) : null);
      if (!busy) throw new Error("skillSync.sessions is needed: without stopping the service, only the coordinator can say which seats have work in progress");
      acceptance.skillSync = synced = { ...await recordSkills({ config, sourceDir, env, runner, log, runActive: busy }), live: true };
    }
    const verified = await recordSkills({ config, sourceDir, env, runner, log, verify: true });
    if (!execute) return { ...state, plan: verified };
    acceptance.skillVerification = verified;
    markSkills(state, synced, verified, log);
    await writeFile(stateFileFor(config, id), JSON.stringify(state, null, 2));
    return state;
  };
  return execute ? withReleaseLock(config, operation) : operation();
}

/** `drain`: what this leaves behind. Nothing here lifts it, but a start hook of the host may, so it is only known to be on until a service is started. */
async function drainForRollback({ config, cwd, env, runner, log }) {
  try {
    await runner(config.hooks["wait-idle"], { cwd, env });
    return { completedAt: new Date().toISOString(), drain: "on" };
  } catch (error) {
    log(`WARN rollback wait-idle: ${error.message}; workspace updates will be skipped`);
    return { completedAt: null, drain: "may be on" };
  }
}
const saidOfDrain = drain => `The drain ${drain === "on" ? "is on" : "may be on"}: the release or the switch back asked for it, ${drain === "on" ? "and nothing was started since" : "and whether the wait came that far, or a start hook has lifted it since, is not known here. Ask: node scripts/release-drain.mjs status"}. No new work starts while it lasts. Once a service that can write runs and is checked, lift it: node scripts/release-drain.mjs release --reason TEXT`;

const CAN_READ = join(repoRoot, "scripts/release/can-read.mjs");
const WHAT = { configuration: "the private configuration", identities: "the identity file", teams: "the team files", roles: "the Role settings" };
/** What becomes of a version that starts all the same, where that is more than going without the section. */
const STARTS = { teams: "start, and fail wherever it reads the team", roles: "start, and fail wherever it reads the Role settings of that project, also to change them or to start a Session for that Role; what its `can` holds back may be let through" };
/** Without a `can` nothing is held back: whoever takes it out does at once what the refusal is there to prevent. */
const TAKE_OUT = { roles: " Of a `can` take out only the categories it does not know, never the whole of it: a Role without a `can` uses every grant its members have, at once." };
/**
 * Whether the release `older` can read what `newer` runs on, by its own code (can-read.mjs). Never throws: what could not be looked at is said, and is
 * neither read nor unread. `unread` and `unknown` are the words for what it cannot read and what was not looked at, null when there is none of it: the
 * outermost names of sections, never what stands in them.
 */
async function canRead({ config, older, newer, env, processEnv, runner, log }) {
  const { integrations } = config.backup, { identityFile } = config; let reads;
  try {
    const out = await runner(["node", CAN_READ, "--older", older, "--newer", newer, ...(integrations ? ["--integrations", integrations] : []), ...(identityFile ? ["--identities", identityFile] : [])],
      { cwd: repoRoot, env: { ...env, EVOLOOP_DATABASE_URL: processEnv.EVOLOOP_DATABASE_URL ?? "" }, capture: true });
    reads = JSON.parse(String(out).trim().split("\n").at(-1));
  } catch (error) { reads = Object.keys(WHAT).map(what => ({ what, said: "not looked at", why: error.message })); }
  const good = reads.filter(({ said }) => said === "read"), blank = reads.filter(({ said }) => said === "not looked at");
  if (good.length) log(`can-read: read by the version before: ${good.map(({ what }) => WHAT[what]).join(", ")}`);
  // Not a warning: a service that belongs to no Hub has none. Where it has, a version can refuse the whole configuration for a directory outside of them.
  const { roots } = good.find(({ what }) => what === "configuration") ?? {};
  if (roots) log(`can-read: the directories this machine allows were ${roots}. If the service runs with it, look again with it`);
  for (const { what, both } of good) if (both) log(`can-read: ${WHAT[what]}: neither version can read ${both.join(", ")}`);
  const unknown = blank.length ? `NOT LOOKED AT: ${blank.map(({ what, why }) => `${WHAT[what]} (${why})`).join(", ")}. Whether the version before can read that is not known.` : null;
  if (unknown) log(`WARN can-read: ${unknown}`);
  const words = reads.filter(({ said }) => said === "unread").map(({ what, sections, why, starts, compared }) =>
    `${WHAT[what]} (${[sections.join(", "), why].filter(Boolean).join("; ") || "which section is not known"}): it would ${!starts ? "not start" : STARTS[what] ?? "start and go without"}${compared === false ? ", which may be so for the newer one too: that one gave no answer" : ""}`);
  return { reads, unread: words.length ? words.join(". ") : null, unknown };
}

// One owner at a time for release state, the current link, and the rollback directory.
async function withReleaseLock(config, operation) {
  await mkdir(config.stateDir, { recursive: true });
  const lock = join(config.stateDir, ".release.lock");
  try { await mkdir(lock); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error("Release or rollback already in progress. Check the release lock in stateDir.");
    throw error;
  }
  try { return await operation(); }
  finally { await rmdir(lock); }
}

export async function run(options) {
  const { config, id, execute = false, env = process.env } = options;
  if (!validReleaseId(id)) throw new Error("Invalid release ID");
  if (!execute) return runRelease(options);
  checkDatabaseTarget(config, env);
  retainedReleaseCount(config);
  requireDiskSpace("发布", availableDiskBytes(config.releaseRoot), env.EVOLOOP_MIN_FREE_GIB);
  return withReleaseLock(config, () => runRelease(options));
}

async function runRelease({ config, id, ref = "HEAD", execute = false, from = null, only = null, allowNoPrevious = false, allowOffMain = false, acknowledgeManualRecovery = false,
  env: processEnv = process.env, log = console.log, runner = exec, readManifest = path => readFile(path, "utf8"), fetchVersion = undefined, fetchHealth = fetchHealthJson, sleep = undefined, now = () => new Date(), listWorkingDirectories = () => makeAdapters(config).cwds().map(process => process.cwd) }) {
  const steps = selectSteps({ from, only });
  const releaseDir = join(config.releaseRoot, id);
  const sourceDir = config.sourceSubdir ? join(releaseDir, config.sourceSubdir) : releaseDir;
  const prior = await readState(config, id);
  // A resumed run keeps the original `previous`: the link may already point at this release. Always absolute.
  const previous = prior ? prior.previous : await currentTarget(config.currentLink);
  const state = prior ?? { id, ref, previous, releaseDir, sourceDir, startedAt: new Date().toISOString(), steps: [], backupAttempts: 0 };
  state.releaseDir ??= releaseDir;
  // Each backup attempt gets its own target: a retry after a failed or undone attempt must not trip over the earlier directory.
  const attempt = (state.backupAttempts ?? 0) + 1;
  const ctx = { id, ref, releaseDir, previous, backupDir: join(config.backup.out, `${id}-${attempt}`) };
  const env = { EVOLOOP_RELEASE_ID: id, EVOLOOP_RELEASE_DIR: releaseDir, EVOLOOP_RELEASE_SOURCE: sourceDir, EVOLOOP_RELEASE_PREVIOUS: previous ?? "", EVOLOOP_RELEASE_CURRENT_LINK: config.currentLink };
  const done = new Set(state.steps.filter(entry => entry.result === "ok" || entry.result === "skipped").map(entry => entry.step));
  const first = STEPS.indexOf(steps[0]);
  const reachesDisruptive = steps.some(step => STEPS.indexOf(step) >= FIRST_DISRUPTIVE);
  if (execute) {
    if (state.recovery?.result === "failed" && !acknowledgeManualRecovery) throw new Error(`The automatic restore of the old service failed earlier (${state.recovery.error}). Restore it by hand, then run again with --acknowledge-manual-recovery --from ${RESUME_AFTER_RECOVERY}.`);
    // Resuming at a step requires every earlier step to have succeeded (and not been undone) for this same release.
    const missing = STEPS.slice(0, first).filter(step => !done.has(step));
    if (missing.length && !only) {
      const undone = state.steps.some(entry => entry.result === "undone");
      throw new Error(`Cannot start at ${steps[0]}: earlier steps not completed for ${id}: ${missing.join(", ")}.${undone ? ` The old service was restored after a failure, so the stop, backup and later steps were undone: resume with --from ${RESUME_AFTER_RECOVERY}.` : ""}`);
    }
    if (reachesDisruptive && !previous && !allowNoPrevious) throw new Error("No current release link exists, so there is nothing to restore after a failure. Pass --allow-no-previous for a first release.");
    if (reachesDisruptive && previous && !(await exists(previous))) throw new Error(`The previous release directory ${previous} no longer exists, so a failed release could not be restored.`);
    if (steps.includes("test") && !config.skipTests) testEnv(processEnv);
  }
  state.resumedAt = prior ? new Date().toISOString() : undefined;
  const save = () => execute ? writeFile(stateFileFor(config, id), JSON.stringify(state, null, 2)) : Promise.resolve();
  const acceptance = state.acceptance ??= {};
  // Recording hooks never fail the release: a count or status that cannot be read is written down, not acted on.
  const record = async (label, argv) => {
    try { return String(await runner(argv, { cwd: sourceDir, env, capture: true })).trim(); }
    catch (error) { acceptance[`${label}Error`] = error.message; log(`WARN ${label} could not be recorded: ${error.message} (the release continues)`); return null; }
  };
  const counts = async label => { if (config.hooks?.["data-counts"]) { const text = await record(label, config.hooks["data-counts"]); if (text !== null) acceptance[label] = text; } };
  let stopAt = null, waitIdleCompletedAt = null, syncedNow = null, verifiedNow = null;
  // What the wait for idle has left on. One of an earlier run may have been lifted since, or have turned it on before it failed.
  let drain = state.steps.some(item => item.step === "wait-idle") ? "may be on" : null;
  for (const step of steps) {
    const argv = commandFor(step, config, ctx);
    const action = step === "prepare" ? `git worktree add --detach ${sourceDir} ${ref}` : step === "switch" ? `link ${config.currentLink} -> ${releaseDir}` : argv ? argv.join(" ") : "(skipped)";
    const extra = step === "build" ? "; then write build-info.json (commit, builtAt) in the source directory" : step === "post-check" ? (config.skipVersionCheck ? "; then NO version check (config.skipVersionCheck)" : "; then GET /api/version must report the release commit") : step === "preflight" && previous ? "; then say whether the version before can read the configuration, the identity file, the team files and the Role settings" : "";
    log(`${execute ? "RUN " : "PLAN"} ${step}: ${action}${extra}`);
    if (!execute) {
      if (config.skillSync && step === "stop") log("PLAN skill-sync: after successful wait-idle and stop, update eligible workspaces");
      if (config.skillSync && step === "post-check") log("PLAN skill-verify: compare workspace skill files read-only");
      continue;
    }
    if (step === "start") { waitIdleCompletedAt = null; if (drain) drain = "may be on"; }
    const entry = { step, startedAt: new Date().toISOString() };
    state.steps = state.steps.filter(old => old.step !== step).concat(entry);
    try {
      if (step === "prepare") {
        await mkdir(config.releaseRoot, { recursive: true });
        let created = false;
        try { await mkdir(releaseDir); created = true; }
        catch (error) { if (error.code !== "EEXIST") throw error; }
        if (created) {
          const identity = await lstat(releaseDir, { bigint: true });
          state.releaseDirectoryIdentity = `${identity.dev}:${identity.ino}`;
          state.sourceDir = sourceDir;
          await save();
        }
        if (!(created && sourceDir === releaseDir) && await exists(sourceDir)) {
          // A rerun without --from: reuse the working tree only when it is exactly the commit asked for.
          const have = String(await runner(["git", "-C", sourceDir, "rev-parse", "HEAD"], { cwd: repoRoot, env, capture: true })).trim();
          const want = String(await runner(["git", "-C", repoRoot, "rev-parse", `${ref}^{commit}`], { cwd: repoRoot, env, capture: true })).trim();
          if (have !== want) throw new Error(`${sourceDir} already exists at ${have.slice(0, 8)}, not ${want.slice(0, 8)} (${ref}); remove it or use a new release id`);
          log(`reusing the existing working tree ${sourceDir} at ${have.slice(0, 8)}`);
        } else { await mkdir(dirname(sourceDir), { recursive: true }); await runner(["git", "-C", repoRoot, "worktree", "add", "--detach", sourceDir, ref], { cwd: repoRoot, env }); }
      } else if (step === "switch") await switchLink(config.currentLink, releaseDir);
      else if (step === "backup") { state.backupAttempts = attempt; await save(); await runner(argv, { cwd: sourceDir, env }); }
      else if (argv) await runner(argv, { cwd: sourceDir, env: { ...env, ...(step === "test" ? testEnv(processEnv) : {}) } });
      if (step === "preflight" && previous) {
        // It holds nothing up: the version before runs now. It says what would be in the way of a rollback.
        const { reads, unread } = await canRead({ config, older: config.sourceSubdir ? join(previous, config.sourceSubdir) : previous, newer: sourceDir, env, processEnv, runner, log });
        acceptance.previousReads = reads;
        if (unread) log(`WARN can-read: the version before cannot read all that is there now, so a rollback to it would be refused. ${unread}`);
      }
      if (step === "build" && config.carryAssets !== false) {
        // The previous version's chunk files the new build lacks, so tabs opened before this release keep working.
        const settings = config.carryAssets ?? {};
        const assetsDir = settings.assetsDir ?? "apps/workbench/dist/assets";
        if (!previous) log("carry-assets: no previous release, nothing to carry");
        else {
          const previousSource = config.sourceSubdir ? join(previous, config.sourceSubdir) : previous;
          const carried = await carryAssets({ previousAssets: join(previousSource, assetsDir), newAssets: join(sourceDir, assetsDir), keep: settings.keep ?? DEFAULT_KEEP, keepDays: settings.keepDays ?? DEFAULT_KEEP_DAYS });
          acceptance.carriedAssets = { generation: carried.generation, copied: carried.copied.length, expired: carried.expired.length, unchanged: carried.unchanged.length, bytes: carried.bytes, retainedGenerations: carried.retained, oldestUsableEntry: carried.oldestUsable, ...(carried.skipped ? { skipped: carried.skipped } : {}) };
          log(`carry-assets: copied ${carried.copied.length} (${carried.bytes} bytes), expired ${carried.expired.length}, same name ${carried.unchanged.length}${carried.skipped ? `; ${carried.skipped}` : ""}`);
          // The readback: the oldest entry whose tabs can still open any page after this release.
          log(`carry-assets: oldest entry still usable after this release: ${carried.oldestUsable ? `${carried.oldestUsable.builtAt} (generation ${carried.oldestUsable.generation}, ${carried.retained} generations retained)` : "none (nothing carried)"}`);
        }
      }
      if (step === "build") {
        // Written after the build and the asset carry so the file describes exactly this build; the step fails (and nothing has been stopped) if it cannot be written.
        const info = await writeBuildInfo({ sourceDir, runner, env, now });
        state.buildInfo = info; acceptance.buildInfo = { commit: info.commit, builtAt: info.builtAt };
        log(`build-info.json written: commit ${info.commit.slice(0, 8)}, builtAt ${info.builtAt}`);
      }
      if (step === "post-check") {
        if (config.skipVersionCheck) { acceptance.versionCheck = "skipped by config"; log("WARN version check skipped by config.skipVersionCheck: a release that reports no version would pass"); }
        else {
          const expected = state.buildInfo?.commit ?? state.commit?.sha ?? String(await runner(["git", "-C", sourceDir, "rev-parse", "HEAD"], { cwd: sourceDir, env, capture: true })).trim();
          const settings = config.versionCheck ?? {};
          const seen = await checkVersion({ url: config.versionUrl, expected, fetchVersion, sleep, retries: settings.retries, intervalMs: settings.intervalMs, timeoutMs: settings.timeoutMs, log });
          acceptance.versionCheck = { result: "passed", commit: seen.commit, builtAt: seen.builtAt, attempts: seen.attempts };
          log(`version check passed: /api/version reports commit ${String(seen.commit).slice(0, 8)}`);
        }
      }
      if (step === "preflight") {
        // Record what is being released and how it relates to the remote main; an unmerged commit is refused unless allowed.
        state.commit = await gitFacts({ runner, env, releaseDir: sourceDir, ref, remote: config.remote ?? "origin", branch: config.baseBranch ?? "main" });
        if (!state.commit.onRemote && !allowOffMain) throw new Error(`Release commit ${state.commit.sha.slice(0, 8)} is not on ${state.commit.remote} (${state.commit.remoteHead.slice(0, 8)}); merge it first or pass --allow-off-main for a rehearsal`);
      }
      entry.result = argv || step === "prepare" || step === "switch" ? "ok" : "skipped";
      if (step === "wait-idle" && argv) { waitIdleCompletedAt = new Date().toISOString(); drain = "on"; }
      if (step === "stop" && argv) { stopAt = Date.now(); acceptance.stopCompletedAt = new Date().toISOString(); }
      if (step === "stop" && config.skillSync) {
        acceptance.skillSync = syncedNow = await recordSkills({ config, sourceDir, runner, env, log,
          stoppedWindow: { waitIdleCompletedAt, stopCompletedAt: argv ? acceptance.stopCompletedAt : null } });
      }
      if (step === "migrate") {
        if (config.hooks?.["post-migrate"]) await runner(config.hooks["post-migrate"], { cwd: sourceDir, env });
        acceptance.postMigrateCheck = config.hooks?.["post-migrate"] ? "passed" : "not configured";
      }
    } catch (error) {
      entry.result = "failed"; entry.error = error.message; entry.endedAt = new Date().toISOString();
      state.failedAt = step;
      (state.failures ??= []).push({ step, error: error.message, at: entry.endedAt });
      if (STEPS.indexOf(step) < FIRST_DISRUPTIVE) {
        await save();
        log(`FAILED ${step} before anything was stopped: ${step === "wait-idle" ? "the code and the database schema are as they were; the drain may be on and stays on" : "nothing changed"}. Fix the cause and run again (resume with --from ${step}).`);
      } else {
        // Past the stop the service is down: stop whatever is running, bring the old version back automatically.
        state.recovery = await recoverOldService({ config, state, execute, env, log, runner, fetchHealth, waitIdleCompletedAt, drain, switched: state.steps.some(item => item.step === "switch" && item.result === "ok") });
        if (step === "post-check") { acceptance.postCheck = "failed"; if (/^Version check failed/.test(error.message)) acceptance.versionCheck = { result: "failed", error: error.message }; }
        acceptance.dataMayBeChanged = STEPS.indexOf(step) >= STEPS.indexOf("migrate");
        if (state.recovery.result === "restored") {
          // The system is back to the old version: the stop-and-after steps no longer describe it.
          for (const item of state.steps) if (STEPS.indexOf(item.step) >= FIRST_UNDONE && item !== entry && (item.result === "ok" || item.result === "skipped")) { item.result = "undone"; item.undoneAt = state.recovery.at; }
        }
        await save();
        log(`FAILED ${step} after the stop. Old service restore: ${state.recovery.result}.${acceptance.dataMayBeChanged ? " The database may already be migrated; check it before trusting the old version." : ""}`);
        log(state.recovery.result === "restored"
          ? `The stop, backup and later steps are marked undone. Resume with --from ${RESUME_AFTER_RECOVERY} (a fresh backup is taken; migrate is NOT safe to resume on its own).`
          : `The old service was not restored. Restore it by hand, then run again with --acknowledge-manual-recovery --from ${RESUME_AFTER_RECOVERY}.`);
      }
      throw error;
    }
    entry.endedAt = new Date().toISOString(); await save();
    // Everything below is recorded, never acted on: a failure here does not trigger a restore.
    if (step === "stop") await counts("countsBefore");
    if (step === "backup") {
      state.backup = { dir: ctx.backupDir, attempt };
      try { const text = await readManifest(join(ctx.backupDir, "manifest.json")); const parsed = JSON.parse(text); state.backup.manifestSha256 = createHash("sha256").update(text).digest("hex"); state.backup.files = Array.isArray(parsed.files) ? parsed.files.length : Object.keys(parsed.files ?? {}).length; }
      catch (error) { state.backup.manifestError = error.message; log(`WARN the backup manifest could not be read: ${error.message}`); }
      const status = await record("migrationsBefore", ["node", "scripts/release/migration-status.mjs"]);
      if (status !== null) acceptance.migrationsBefore = status.split("\n").filter(Boolean);
    }
    if (step === "migrate") {
      const status = await record("migrationsAfter", ["node", "scripts/release/migration-status.mjs"]);
      if (status !== null) { acceptance.migrationsAfter = status.split("\n").filter(Boolean); if (acceptance.migrationsBefore) acceptance.migrationsApplied = acceptance.migrationsAfter.filter(name => !acceptance.migrationsBefore.includes(name)); }
      await counts("countsAfter"); // still stopped: before and after differ only by what the migration did
    }
    await save();
  }
  if (execute && stopAt) { acceptance.downtimeSeconds = Math.round((Date.now() - stopAt) / 1000); log(`downtime (stop to last step): ${acceptance.downtimeSeconds}s`); }
  if (execute && typeof acceptance.countsBefore === "string" && typeof acceptance.countsAfter === "string") acceptance.countsEqual = acceptance.countsBefore === acceptance.countsAfter;
  if (execute && steps.includes("post-check") && config.skillSync) {
    acceptance.skillVerification = verifiedNow = await recordSkills({ config, sourceDir, env, runner, log, verify: true });
  }
  if (execute && steps.includes("post-check")) {
    // A successful run clears the failure that was being resumed; the history stays in `failures`.
    delete state.failedAt; delete state.recovery; acceptance.postCheck = "passed"; delete acceptance.dataMayBeChanged;
  }
  // Every seat workspace must carry the release's skills. The instance is already back up here; a workspace left behind ends the release with
  // its own exit code (3), the record saying which and why, instead of waiting quietly for the next release.
  if (execute && config.skillSync) markSkills(state, syncedNow, verifiedNow, log);
  state.endedAt = new Date().toISOString(); await save();
  if (execute && steps.includes("post-check") && STEPS.every(step => state.steps.some(entry => entry.step === step && ["ok", "skipped"].includes(entry.result)))) {
    try {
      acceptance.retention = await pruneReleases({ config, state, runner, env, repoRoot, currentTarget, listWorkingDirectories, log });
    } catch (error) {
      acceptance.retention = { error: error.message };
      log(`WARN release retention could not complete: ${error.message}`);
    }
    await save();
  }
  return state;
}

// Stop whatever is running first (the new version may be up after a failed post-check or a half-finished start),
// then point the link back, re-point the CLI wrapper and start the previous version. Never throws:
// the outcome is recorded so the operator sees whether the old service is really up.
async function recoverOldService({ config, state, execute, env, log, runner, fetchHealth, switched, waitIdleCompletedAt, drain }) {
  if (!execute) return { result: "not attempted (dry run)" };
  if (!state.previous) return { result: "not possible: no previous release was recorded" };
  const prevEnv = { ...env, EVOLOOP_RELEASE_DIR: state.previous, EVOLOOP_RELEASE_SOURCE: config.sourceSubdir ? join(state.previous, config.sourceSubdir) : state.previous };
  const steps = [];
  const skills = {}, left = drain ? { drain } : {};
  let step = "stop";
  try {
    if (config.skillSync && !waitIdleCompletedAt) {
      const again = await drainForRollback({ config, cwd: env.EVOLOOP_RELEASE_SOURCE, env, runner, log });
      waitIdleCompletedAt = again.completedAt;
      if (left.drain !== "on") left.drain = again.drain;
    }
    await runner(config.hooks.stop, { cwd: state.previous, env }); steps.push("stop");
    if (config.skillSync) skills.skillSync = await recordSkills({ config, sourceDir: prevEnv.EVOLOOP_RELEASE_SOURCE, env: prevEnv, runner, log,
      stoppedWindow: { waitIdleCompletedAt, stopCompletedAt: new Date().toISOString() }, rollbackFrom: state.buildInfo?.commit ?? state.commit?.sha ?? state.acceptance?.skillSync?.commit });
    if (switched) { step = "switch"; await switchLink(config.currentLink, state.previous); steps.push("switch"); }
    if (config.hooks["repoint-cli"]) { step = "repoint-cli"; await runner(config.hooks["repoint-cli"], { cwd: state.previous, env: prevEnv }); steps.push("repoint-cli"); }
    step = "start"; if (left.drain) left.drain = "may be on";
    await runner(config.hooks.start, { cwd: state.previous, env: prevEnv }); steps.push("start");
    step = "post-check"; await runner(config.hooks["post-check"], { cwd: state.previous, env: prevEnv }); steps.push("post-check");
    if (config.skillSync) skills.skillVerification = await recordSkills({ config, sourceDir: prevEnv.EVOLOOP_RELEASE_SOURCE, env: prevEnv, runner, log, verify: true });
    return { result: "restored", ...left, ...skills, steps, at: new Date().toISOString() };
  } catch (error) {
    const service = RUNS_OLD.has(step) ? { service: await askService(config, fetchHealth) } : {};
    log(`RECOVERY FAILED after ${steps.join(", ") || "no step"}: ${error.message}. ${service.service?.readOnly ? saidOf(service.service) : "The service may be down or the new version may still be running; restore it by hand."}`);
    return { result: "failed", ...left, ...skills, steps, failedAt: step, ...service, error: error.message, at: new Date().toISOString() };
  } finally { if (left.drain) log(saidOfDrain(left.drain)); }
}

// Rollback restores CODE only: stop, point the link at the previous release, start, check.
// Data written under the new schema is never undone here; restore the backup into a new empty
// database as described in docs/architecture/deployment.md.
export async function rollback(options) {
  if (!validReleaseId(options.id)) throw new Error("Invalid release ID");
  return options.execute ? withReleaseLock(options.config, () => rollbackRelease(options)) : rollbackRelease(options);
}

async function rollbackRelease({ config, id, execute = false, allowUnread = false, env: processEnv = process.env, log = console.log, runner = exec, fetchHealth = fetchHealthJson }) {
  // Not needed to switch the code. Where it is given, it is the database the hooks work on: a wrong one there is a mistake about which service this is.
  if (processEnv.EVOLOOP_DATABASE_URL) checkDatabaseTarget(config, processEnv, "roll back");
  const state = await readState(config, id);
  if (!state) throw new Error(`No release record for ${id}`);
  if (!state.previous) throw new Error("No previous release recorded (first release); there is no code to roll back to");
  // Before anything is stopped: the link must still be this release (not already rolled back or replaced) and the
  // previous release directory must still exist; otherwise stopping the service could leave nothing to start.
  const current = await currentTarget(config.currentLink);
  const releaseDir = state.releaseDir ?? join(config.releaseRoot, id);
  if (current !== resolve(releaseDir)) throw new Error(`Cannot roll back ${id}: the current link points at ${current ?? "nothing"}, not at this release (${releaseDir}). It may already have been rolled back or replaced by a later release.`);
  if (!(await exists(state.previous))) throw new Error(`Cannot roll back ${id}: the previous release directory ${state.previous} no longer exists.`);
  const env = { EVOLOOP_RELEASE_ID: id, EVOLOOP_RELEASE_DIR: state.previous, EVOLOOP_RELEASE_SOURCE: config.sourceSubdir ? join(state.previous, config.sourceSubdir) : state.previous, EVOLOOP_RELEASE_PREVIOUS: state.previous, EVOLOOP_RELEASE_CURRENT_LINK: config.currentLink };
  log(`${execute ? "RUN " : "PLAN"} rollback can-read: whether ${state.previous} can read the configuration, the identity file, the team files and the Role settings as they are now`);
  const asked = execute ? await canRead({ config, older: env.EVOLOOP_RELEASE_SOURCE, newer: config.sourceSubdir ? join(releaseDir, config.sourceSubdir) : releaseDir, env, processEnv, runner, log }) : null;
  if (asked?.unread && !allowUnread) throw new Error(`Cannot roll back ${id}: the version before cannot read all that is there now. ${asked.unread}. Nothing was stopped. Take out first what that version does not know; what is in the history of the team files stays there.${asked.reads.map(({ what, said }) => said === "unread" && TAKE_OUT[what] || "").join("")} To go back all the same: --allow-unread.`);
  if (asked?.unread) log(`WARN rollback can-read: going back all the same (--allow-unread). ${asked.unread}`);
  const attempt = { startedAt: new Date().toISOString(), to: state.previous, steps: [], ...(asked ? { reads: asked.reads } : {}) };
  // Written before anything is stopped and after every step: one that is broken off half way is in the record too, without `endedAt`. Whole or not at
  // all, and a record that cannot be written does not keep the old service from being started.
  const save = async () => {
    const file = stateFileFor(config, id);
    try { await writeFile(`${file}.new`, JSON.stringify(state, null, 2)); await rename(`${file}.new`, file); }
    catch (error) { log(`WARN the release record could not be written: ${error.message}`); }
  };
  if (execute) { (state.rollbacks ??= []).push(attempt); await save(); }
  let waitIdleCompletedAt = null;
  if (config.skillSync) {
    const sourceDir = config.sourceSubdir ? join(releaseDir, config.sourceSubdir) : releaseDir;
    log(`${execute ? "RUN " : "PLAN"} rollback wait-idle: drain the running release before skill sync`);
    if (execute) {
      // Before it is asked for: a wait can be long, and one that is broken off leaves the drain on.
      attempt.drain = "may be on"; await save();
      ({ completedAt: waitIdleCompletedAt, drain: attempt.drain } = await drainForRollback({ config, cwd: sourceDir, env: { ...env, EVOLOOP_RELEASE_DIR: releaseDir, EVOLOOP_RELEASE_SOURCE: sourceDir }, runner, log }));
      await save();
    }
  }
  for (const step of ["stop", "switch", "repoint-cli", "start", "post-check"]) {
    const argv = commandFor(step, config, { id, releaseDir: state.previous });
    log(`${execute ? "RUN " : "PLAN"} rollback ${step}: ${step === "switch" ? `link ${config.currentLink} -> ${state.previous}` : argv ? argv.join(" ") : "(skipped)"}`);
    if (!execute) {
      if (config.skillSync && step === "stop") log("PLAN rollback skill-sync: update eligible workspaces to previous release");
      if (config.skillSync && step === "post-check") log("PLAN rollback skill-verify: compare workspace skill files read-only");
      continue;
    }
    try {
      if (step === "start" && attempt.drain) { attempt.drain = "may be on"; await save(); }
      if (step === "switch") await switchLink(config.currentLink, state.previous);
      else if (argv) await runner(argv, { cwd: state.previous, env });
      if (step === "switch" || argv) { attempt.steps.push(step); await save(); }
    } catch (error) {
      // Nothing is taken back here: the record says how far it came, and what runs now.
      Object.assign(attempt, { failedAt: step, error: error.message });
      if (RUNS_OLD.has(step)) attempt.service = await askService(config, fetchHealth);
      attempt.endedAt = new Date().toISOString();
      if (asked.unknown) log(`WARN rollback can-read: ${asked.unknown}`);
      log(`FAILED rollback ${step}: ${error.message}. ${attempt.steps.includes("switch") ? `The code is switched back to ${state.previous}.` : "The code is not switched: the current link still points at this release."}${attempt.service ? ` ${saidOf(attempt.service)}` : attempt.steps.includes("stop") ? " The service is stopped, and nothing was started." : ""}`);
      if (attempt.drain) log(saidOfDrain(attempt.drain));
      await save();
      throw error;
    }
    if (config.skillSync && step === "stop") {
      attempt.skillSync = await recordSkills({ config, sourceDir: env.EVOLOOP_RELEASE_SOURCE, env, runner, log,
        stoppedWindow: { waitIdleCompletedAt, stopCompletedAt: argv ? new Date().toISOString() : null }, rollbackFrom: state.buildInfo?.commit ?? state.commit?.sha ?? state.acceptance?.skillSync?.commit });
      await save();
    }
    if (config.skillSync && step === "post-check") attempt.skillVerification = await recordSkills({ config, sourceDir: env.EVOLOOP_RELEASE_SOURCE, env, runner, log, verify: true });
  }
  if (execute) {
    attempt.endedAt = new Date().toISOString();
    if (asked.unknown) log(`WARN rollback can-read: done, and still ${asked.unknown}`);
    if (attempt.drain) log(saidOfDrain(attempt.drain));
    await save();
  }
}

// Undefined, and not false, on a Node that does not have it yet: then this would do nothing and exit 0.
if (import.meta.main === undefined) throw new Error(`Node 24.2 or a later 24 is needed, this is ${process.version}`);
if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    id: { type: "string" }, ref: { type: "string", default: "HEAD" }, execute: { type: "boolean", default: false },
    from: { type: "string" }, only: { type: "string" }, config: { type: "string" }, "allow-no-previous": { type: "boolean", default: false },
    "allow-off-main": { type: "boolean", default: false }, "acknowledge-manual-recovery": { type: "boolean", default: false },
    "allow-unread": { type: "boolean", default: false },
  } });
  const command = positionals[0] ?? "plan";
  const path = values.config ?? process.env.EVOLOOP_RELEASE_CONFIG;
  if (!["plan", "run", "rollback", "skills"].includes(command) || !path || !validReleaseId(values.id)) {
    console.error("usage: release.mjs [plan|run|rollback|skills] --id RELEASE_ID [--ref GIT_REF] [--from STEP] [--only A,B] [--allow-no-previous] [--allow-off-main] [--acknowledge-manual-recovery] [--allow-unread] [--execute]\nconfig: --config PATH or EVOLOOP_RELEASE_CONFIG (outside the repository)");
    process.exit(2);
  }
  try {
    const config = loadConfig(await readFile(path, "utf8"), resolve(path));
    // 3: the release itself is in place and running; only seat workspaces lack its skills (never a reason to roll back).
    if (command === "rollback") await rollback({ config, id: values.id, execute: values.execute, allowUnread: values["allow-unread"] });
    else if (command === "skills") { if ((await syncRunningSkills({ config, id: values.id, execute: values.execute }))?.skillSyncFailed) process.exitCode = 3; }
    else if ((await run({ config, id: values.id, ref: values.ref, execute: values.execute && command === "run", from: values.from, only: values.only?.split(","), allowNoPrevious: values["allow-no-previous"], allowOffMain: values["allow-off-main"], acknowledgeManualRecovery: values["acknowledge-manual-recovery"] }))?.skillSyncFailed) process.exitCode = 3;
  } catch (error) { console.error(error.message); process.exit(1); }
}
