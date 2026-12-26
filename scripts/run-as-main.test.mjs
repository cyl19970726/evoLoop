// A script knows whether it is the one being run or only imported by another. Told apart by comparing process.argv[1] with its own address it is
// wrong through a symbolic link (a release's `current`, `.claude/skills`): argv[1] is the link, its own address the file behind it. It then took
// itself for imported, did nothing and exited 0; a restore in an emergency looked done.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { repoRoot } from "./lib/script-tests.mjs";
import { preflight } from "./release/preflight.mjs";

const node = (args, env = {}) => spawnSync(process.execPath, args, { encoding: "utf8", timeout: 60_000, env: { ...process.env, EVOLOOP_DATABASE_URL: "", EVOLOOP_RELEASE_CONFIG: "", ...env } });
/** The repository through a symbolic link, as a release is through `current`. */
function linked(t) {
  const root = mkdtempSync(join(tmpdir(), "as-main-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(repoRoot, join(root, "current"));
  return join(root, "current");
}

test("backup, restore and release started through a symbolic link with nothing given say what is missing and fail", t => {
  const current = linked(t);
  for (const [script, says] of [["scripts/backup.mjs", /EVOLOOP_DATABASE_URL is required/], ["scripts/restore.mjs", /EVOLOOP_DATABASE_URL is required/], ["scripts/release/release.mjs", /usage: release\.mjs/]]) {
    const ran = node([join(current, script)]);
    assert.notEqual(ran.status, 0, `${script} did nothing and called it done`);
    assert.match(ran.stderr, says, script);
  }
});

const SCRIPTS = ["scripts/backup.mjs", "scripts/restore.mjs", "scripts/release/release.mjs", "scripts/repair-organization-review-periods.mjs", "scripts/pilot-storage-check.mjs", "scripts/ops/wechat-doorbell.mjs",
  "scripts/capture-session-message-preflight.mjs", "scripts/check-open-pr-migrations.mjs", "scripts/model-ledger.mjs", "scripts/docs/frontend-pages.js", ".agents/skills/evoloop-evocation/scripts/review-cli.mjs"];
test("imported, they do nothing", () => {
  // Not the two that start a real engine: were this ever to go wrong, it would cost a model's quota.
  for (const script of SCRIPTS) {
    const ran = node(["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(join(repoRoot, script)).href)});`]);
    assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, "", ""], script);
  }
});

/** Statements that compare the path given on the command line with the file's own address, without looking behind links. */
export function comparesWithoutLinks(text) {
  if (!text.includes("import.meta.url")) return [];
  return text.split("\n").flatMap((line, index) => line.split(";").some(part => /process\.argv\[1\]/.test(part) && /[=!]==/.test(part) && !/realpathSync/.test(part)) ? [index + 1] : []);
}
const filesIn = dir => readdirSync(dir).filter(name => name !== "node_modules").flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? filesIn(path) : /\.(mjs|js)$/.test(name) ? [path] : []; });

test("no script tells by comparing process.argv[1] with its own address: import.meta.main says it, also through a link", () => {
  const found = ["scripts", ".agents"].flatMap(dir => filesIn(join(repoRoot, dir))).filter(path => path !== join(repoRoot, "scripts/run-as-main.test.mjs"))
    .flatMap(path => comparesWithoutLinks(readFileSync(path, "utf8")).map(line => `${path.slice(repoRoot.length + 1)}:${line}`));
  assert.deepEqual(found, [], "经软链接运行时它会什么都不做，退出码还是 0。改用 import.meta.main：if (import.meta.main) { … }");
  // What it is there to catch, in the forms the repository has had.
  for (const line of ["if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {", "if (import.meta.url === `file://${process.argv[1]}`) await main();",
    "const isMain = () => process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);", "const own = fileURLToPath(import.meta.url);\nif (process.argv[1] === own) main();"])
    assert.equal(comparesWithoutLinks(line).length, 1, line);
  for (const line of ["if (import.meta.main) main(import.meta.url);", "const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };",
    "run(new URL('./a.mjs', import.meta.url).href + '; take(process.argv[1])()');"]) assert.deepEqual(comparesWithoutLinks(line), [], line);
});

test("on a Node that does not have import.meta.main yet, backup, restore and release say so instead of doing nothing", () => {
  // As such a Node reads them: the property is not there.
  const older = `import { registerHooks } from "node:module";
    registerHooks({ load(url, context, next) { const read = next(url, context); return url.startsWith("file:") && /\\/scripts\\//.test(url) ? { ...read, source: String(read.source).replaceAll("import.meta.main", "import.meta.notThereYet") } : read; } });`;
  for (const script of ["scripts/backup.mjs", "scripts/restore.mjs", "scripts/release/release.mjs"]) {
    const ran = node(["--import", `data:text/javascript,${encodeURIComponent(older)}`, join(repoRoot, script), "--anything"]);
    assert.notEqual(ran.status, 0, `${script} did nothing and called it done`); assert.match(ran.stderr, /Node 24\.2 or a later 24 is needed/, script);
  }
});

test("the Node this repository asks for, and a release looks for before it stops anything, is one that has import.meta.main (24.2)", async t => {
  const range = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).engines.node;
  assert.equal(range, ">=24.2 <25"); assert.equal(JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8")).packages[""].engines.node, range);
  const root = mkdtempSync(join(tmpdir(), "as-main-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const problems = version => preflight({ backupOut: join(root, "backup"), env: { EVOLOOP_DATABASE_URL: "set" }, migrationsDir: root, version });
  for (const version of ["v24.2.0", "v24.22.3"]) assert.deepEqual(await problems(version), [], version);
  for (const version of ["v24.1.0", "v24.0.2", "v22.18.0", "v25.4.0"]) assert.deepEqual(await problems(version), [`Node 24.2 or a later 24 required, found ${version}`]);
});
