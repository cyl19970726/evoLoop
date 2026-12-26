// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "./test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { migrate } from "@evoloop/adapter-postgres";
import { backup, repoRoot } from "./backup.mjs";
import { restore, verifyArchive } from "./restore.mjs";

const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl || new URL(adminUrl).pathname !== "/evoloop_backup_test") {
  throw new Error("Use dedicated evoloop_backup_test database as the test admin connection");
}
const databaseUrl = name => { const url = new URL(adminUrl); url.pathname = `/${name}`; return url.toString(); };

// Both ways a backup copies files: as this machine does (on a Mac, clones) and one by one, as where files cannot be cloned.
for (const [name, copying, how] of [["as this machine copies", {}, process.platform === "darwin" ? "clone" : "copy"], ["copied file by file", { look: { platform: "another" } }, "copy"]])
test(`stopped-writer PostgreSQL 18, blob and Wiki snapshot backup restores into empty targets only; ${name}`, async t => {
  const nonce = randomUUID().replaceAll("-", "").slice(0, 10);
  const sourceDb = `evoloop_backup_source_${nonce}_test`, targetDb = `evoloop_backup_target_${nonce}_test`;
  const root = await mkdtemp(join(tmpdir(), "evoloop-backup-test-"));
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  t.after(async () => {
    for (const name of [sourceDb, targetDb]) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
    await rm(root, { recursive: true, force: true });
  });
  await admin.query(`CREATE DATABASE ${sourceDb}`);
  await admin.query(`CREATE DATABASE ${targetDb}`);
  await migrate(databaseUrl(sourceDb));
  const projectId = randomUUID();
  const source = new pg.Client({ connectionString: databaseUrl(sourceDb) });
  await source.connect();
  await source.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Backup fixture',now())", [projectId]);
  const blobs = join(root, "blobs"), wiki = join(root, "wiki-export"), archive = join(root, "archive");
  await mkdir(join(blobs, "objects"), { recursive: true });
  await mkdir(wiki);
  await writeFile(join(blobs, "objects", "artifact"), "fixed artifact bytes");
  await writeFile(join(blobs, "objects", "picture"), "fixed picture bytes");
  await writeFile(join(wiki, "living.md"), "external Wiki content");

  const lock = await source.query("SELECT pg_try_advisory_lock(731209842) AS held");
  assert.equal(lock.rows[0]?.held, true);
  await assert.rejects(() => backup({ databaseUrl: databaseUrl(sourceDb), out: archive, blobRoot: blobs, wikiSnapshot: wiki }),
    /Coordinator is still writing/);
  await source.query("SELECT pg_advisory_unlock(731209842)");
  await source.end();

  const saved = await backup({ databaseUrl: databaseUrl(sourceDb), out: archive, blobRoot: blobs, wikiSnapshot: wiki, copying });
  assert.equal(saved.wikiMode, "external-snapshot"); assert.deepEqual(saved.copies, { blobs: how, wiki: how });
  assert.equal((await verifyArchive(archive)).manifest.files.length, 4);
  await assert.rejects(() => backup({ databaseUrl: databaseUrl(sourceDb), out: archive, blobRoot: blobs, wikiSnapshot: wiki }),
    /already exists/);
  const restoredBlobs = join(root, "restored-blobs"), restoredWiki = join(root, "restored-wiki-export");
  const result = await restore({ databaseUrl: databaseUrl(targetDb), from: archive,
    blobRoot: restoredBlobs, wikiSnapshotOut: restoredWiki, copying });
  assert.equal(result.wikiRemoteImportRequired, true); assert.deepEqual(result.copies, { blobs: how, wiki: how });
  assert.equal(await readFile(join(restoredBlobs, "objects", "artifact"), "utf8"), "fixed artifact bytes");
  assert.equal(await readFile(join(restoredWiki, "living.md"), "utf8"), "external Wiki content");
  const target = new pg.Client({ connectionString: databaseUrl(targetDb) });
  await target.connect();
  // Clients hold places of before the backup: the restored database makes each of them read again, without anybody having to remember it.
  assert.equal(result.positionsAfterMigrating, false);
  const floor = (await target.query("SELECT floor_seq::text AS seq FROM project_event_floor WHERE project_id=$1", [projectId])).rows[0]?.seq;
  assert.ok(Number(floor) > 1_000_000_000, `an old place is still taken for a good one: ${floor}`);
  assert.equal((await target.query("SELECT title FROM project WHERE project_id=$1", [projectId])).rows[0]?.title, "Backup fixture");
  await target.end();
  await assert.rejects(() => restore({ databaseUrl: databaseUrl(targetDb), from: archive,
    blobRoot: restoredBlobs, wikiSnapshotOut: restoredWiki }), /already exist/);
  await assert.rejects(() => restore({ databaseUrl: databaseUrl(targetDb), from: archive,
    blobRoot: join(root, "another-blob-target"), wikiSnapshotOut: join(root, "another-wiki-target") }),
    /Target database is not empty/);
  // What is in use afterwards is its own: the service goes on writing and deleting, and neither the backup nor what was restored from it follows.
  await writeFile(join(blobs, "objects", "artifact"), "changed after the backup"); await rm(join(blobs, "objects", "picture"));
  await writeFile(join(restoredBlobs, "objects", "picture"), "changed after the restore");
  assert.equal((await verifyArchive(archive)).manifest.files.length, 4);
  assert.equal(await readFile(join(archive, "blobs", "objects", "picture"), "utf8"), "fixed picture bytes");
  assert.equal(await readFile(join(restoredBlobs, "objects", "artifact"), "utf8"), "fixed artifact bytes");
  await writeFile(join(archive, "wiki", "living.md"), "tampered");
  await assert.rejects(() => verifyArchive(archive), /checksum mismatch/);
});

test("run through a symbolic link to the release, the backup is really written and the restore really fills the empty database", async t => {
  const nonce = randomUUID().replaceAll("-", "").slice(0, 10);
  const sourceDb = `evoloop_backup_source_${nonce}_test`, targetDb = `evoloop_backup_target_${nonce}_test`;
  const root = await mkdtemp(join(tmpdir(), "evoloop-backup-test-")), current = join(root, "current");
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  t.after(async () => {
    for (const name of [sourceDb, targetDb]) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
    await rm(root, { recursive: true, force: true });
  });
  for (const name of [sourceDb, targetDb]) await admin.query(`CREATE DATABASE ${name}`);
  await migrate(databaseUrl(sourceDb));
  const query = async (name, text, values) => {
    const client = new pg.Client({ connectionString: databaseUrl(name) });
    await client.connect();
    try { return (await client.query(text, values)).rows; } finally { await client.end(); }
  };
  const projectId = randomUUID(), blobs = join(root, "blobs"), archive = join(root, "archive"), restored = join(root, "restored-blobs");
  await query(sourceDb, "INSERT INTO project(project_id,title,created_at) VALUES($1,'Through the link',now())", [projectId]);
  await mkdir(blobs);
  await writeFile(join(blobs, "artifact"), "fixed artifact bytes");
  await symlink(repoRoot, current);
  const run = (script, name, ...args) => spawnSync(process.execPath, [join(current, "scripts", script), ...args], { encoding: "utf8", env: { ...process.env, EVOLOOP_DATABASE_URL: databaseUrl(name) } });

  const saved = run("backup.mjs", sourceDb, "--out", archive, "--blob-root", blobs, "--wiki-disabled");
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, process.platform === "darwin" ? /^Backup verified at .*附件：克隆$/m : /^Backup verified at .*附件：普通复制$/m);
  assert.equal((await verifyArchive(archive)).manifest.files.length, 2);
  const back = run("restore.mjs", targetDb, "--from", archive, "--blob-root", restored);
  assert.equal(back.status, 0, back.stderr);
  assert.match(back.stdout, /^Restored empty database /); assert.doesNotMatch(back.stdout, /project_event_invalidate_positions/);
  assert.deepEqual(await query(targetDb, "SELECT title FROM project WHERE project_id=$1", [projectId]), [{ title: "Through the link" }]);
  assert.equal(await readFile(join(restored, "artifact"), "utf8"), "fixed artifact bytes");

  // The last step does not work: everything is back, and still nobody is told that the restore is done, but which one statement is left.
  const again = async (name, change) => {
    await query(sourceDb, change); await admin.query(`DROP DATABASE ${targetDb} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${targetDb}`);
    const from = join(root, `archive-${name}`), saved = run("backup.mjs", sourceDb, "--out", from, "--blob-root", blobs, "--wiki-disabled"); assert.equal(saved.status, 0, saved.stderr);
    return run("restore.mjs", targetDb, "--from", from, "--blob-root", join(root, `restored-${name}`));
  };
  const broken = await again("broken", "CREATE OR REPLACE FUNCTION project_event_invalidate_positions() RETURNS bigint LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no more numbers'; END $$");
  assert.equal(broken.status, 1); assert.equal(broken.stdout, "");
  assert.match(broken.stderr, /^Restore failed: .*the restore is not finished: no more numbers.*run SELECT project_event_invalidate_positions\(\);/);
  assert.equal(await readFile(join(root, "restored-broken", "artifact"), "utf8"), "fixed artifact bytes");
  // A backup from before there were such places: they come with the migrations, and so does the step.
  const old = await again("old", "DROP FUNCTION project_event_invalidate_positions()");
  assert.equal(old.status, 0, old.stderr); assert.match(old.stdout, /run the migrations, then SELECT project_event_invalidate_positions\(\);/);
});
