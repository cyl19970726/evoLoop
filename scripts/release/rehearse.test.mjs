// What `rehearse.mjs` refuses before it starts anything, and what its details file says of a rehearsal that came to nothing. The rehearsal itself, with a
// database and the real service: tests/integration/release-rehearsal.test.ts.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath as real, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const root = await mkdtemp(join(tmpdir(), "rehearse-cli-")), here = name => join(root, name), repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
after(() => rm(root, { recursive: true, force: true }));
await mkdir(here("release/apps/coordinator/dist"), { recursive: true }); await mkdir(here("bin"));
for (const name of ["main.js", "migrate.js"]) await writeFile(here(`release/apps/coordinator/dist/${name}`), "");
await writeFile(here("db.dump"), "the only copy");
// A server that cannot be set up: nothing further is reached.
await writeFile(here("bin/initdb"), "#!/bin/sh\nexit 1\n"); await chmod(here("bin/initdb"), 0o755);
const run = (args, env = {}) => new Promise(done => execFile(process.execPath, [join(repository, "scripts/release/rehearse.mjs"), ...args],
  { env: { PATH: process.env.PATH, TMPDIR: tmpdir(), EVOLOOP_TEST_PG_ROOT: here("pg"), EVOLOOP_PG_BIN_DIR: here("bin"), EVOLOOP_MIN_FREE_GIB: "0.01", ...env } }, (error, out, said) => done({ code: error?.code ?? 0, out, said })));
const full = ["--dump", here("db.dump"), "--release", here("release")];
const refused = async (word, args, env) => { const { code, out, said } = await run(args, env); assert.deepEqual([code, out], [2, ""], said); assert.match(said, word); };

test("what is missing or in the wrong place is said before anything is started", async () => {
  await refused(/用法/, ["--release", here("release")]);
  await refused(/EVOLOOP_TEST_PG_ROOT/, full, { EVOLOOP_TEST_PG_ROOT: "" });
  await refused(/没打好包/, ["--dump", here("db.dump"), "--release", here("bin")]);
  await refused(/要是一份导出文件/, ["--dump", here("bin"), "--release", here("release")]);
  await refused(/不能写进仓库目录/, [...full, "--details", join(repository, "rehearsal.json")]);
  await assert.rejects(stat(here("pg")), { code: "ENOENT" });
});

test("a file that is not its own is never replaced: the dump itself, somebody's file, a directory", async () => {
  await writeFile(here("notes.json"), '{"passed":true}');
  for (const name of ["db.dump", "notes.json", "bin"]) await refused(/不是演练写的，没动它/, [...full, "--details", here(name)]);
  assert.equal(await readFile(here("db.dump"), "utf8"), "the only copy"); assert.equal(await readFile(here("notes.json"), "utf8"), '{"passed":true}');
});

test("one that comes to nothing does not leave the word of an earlier one that passed", async () => {
  const file = here("pg/rehearsal.json"); await mkdir(here("pg"), { recursive: true });
  await writeFile(file, JSON.stringify({ kind: "evoloop-release-rehearsal", passed: true }));
  const { code, said } = await run(full); assert.equal(code, 2); assert.match(said, /演练没做成/);
  const { startedAt, error, ...rest } = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(rest, { kind: "evoloop-release-rehearsal", dump: await real(here("db.dump")), release: await real(here("release")), passed: false }); assert.match(error, /initdb/); assert.ok(Date.parse(startedAt));
  assert.equal((await stat(file)).mode & 0o777, 0o600); assert.deepEqual(await readdir(here("pg")), ["rehearsal.json"], "its server's directory is left");
});
