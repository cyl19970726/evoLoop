import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import Fastify from "fastify";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgPublishedPages, PgPullRequests, PgSessionMedia, PgTurnDiffs } from "@evoloop/adapter-postgres/chat-media";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { PullRequestSnapshot, PullRequestSource } from "@evoloop/contracts/pull-requests";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import { MediaFiles } from "../../apps/coordinator/src/chat-media/files.js";
import { SessionMediaService } from "../../apps/coordinator/src/chat-media/media.js";
import { TurnDiffService } from "../../apps/coordinator/src/chat-media/diffs.js";
import { PullRequestService } from "../../apps/coordinator/src/chat-media/pull-requests.js";
import { PublishedPagesService, buildPagesServer } from "../../apps/coordinator/src/chat-media/pages.js";
import { TimelineEnricher } from "../../apps/coordinator/src/chat-media/enrich.js";
import { registerChatMediaRoutes } from "../../apps/coordinator/src/chat-media/routes.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const databaseUrl = process.env.TEST_DATABASE_URL!;
const png = (w = 1, h = 1, extra = 0) => {
  const b = Buffer.alloc(33 + extra);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
};

async function fixture(t: TestContext, options: { thumbnail?: boolean; provider?: "codex" | "claude" } = {}) {
  const schema = "media_" + randomUUID().replaceAll("-", "");
  await migrate(databaseUrl, schema);
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  const root = await mkdtemp(join(tmpdir(), "media-int-"));
  const cwd = join(root, "work"), shots = join(root, "shots"), data = join(root, "data");
  await mkdir(cwd); await mkdir(shots);
  t.after(async () => {
    await pool.end();
    const admin = new pg.Pool({ connectionString: databaseUrl });
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const projectId = randomUUID(), roleId = fixtureRoleId("media-fixture"), sessionId = randomUUID(), otherSession = randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'media',now())", [projectId]);
  await seedFixtureRole(pool, projectId, roleId);
  for (const [id, dir] of [[sessionId, cwd], [otherSession, cwd]] as const)
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
      VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$5,$6,'fixture',now(),now(),$7)`,
      [projectId, id, roleId, dir, "thread-" + id, randomUUID(), options.provider ?? "codex"]);
  const uow = new PostgresUnitOfWork(pool);
  const store = new PgSessionMedia(pool);
  const files = new MediaFiles(data);
  const media = new SessionMediaService({ store, files, uow, canWrite: () => true,
    ...(options.thumbnail ? { thumbnail: async (_s: string, dst: string) => { await writeFile(dst, Buffer.from("thumb")); return true; } } : {}) });
  const principal: Principal = { actorId: "reader", projectIds: [projectId], permissions: ["session"], sessionIds: [sessionId] };
  const stranger: Principal = { actorId: "stranger", projectIds: [projectId], permissions: ["session"], sessionIds: [otherSession] };
  const taskOnly: Principal = { actorId: "tasker", projectIds: [projectId], permissions: ["task"] };
  return { pool, uow, store, files, media, projectId, sessionId, otherSession, cwd, shots, data, principal, stranger, taskOnly };
}
const viewed = (f: { projectId: string; sessionId: string }, itemId: string, path: string, turnId = "turn-1") => ({
  method: "item/completed", projectId: f.projectId, sessionId: f.sessionId, threadId: "t", turnId,
  params: { threadId: "t", turnId, item: { id: itemId, type: "imageView", path } } });
const reply = (f: { projectId: string; sessionId: string }, itemId: string, text: string, turnId = "turn-1") => ({
  method: "item/completed", projectId: f.projectId, sessionId: f.sessionId, threadId: "t", turnId,
  params: { threadId: "t", turnId, item: { id: itemId, type: "agentMessage", text } } });
const refused = (code: string) => (e: unknown) => e instanceof DomainError && e.code === code;

test("three screenshots stay readable after their originals are deleted", async t => {
  const f = await fixture(t);
  const paths: string[] = [];
  for (let i = 0; i < 3; i++) { const p = join(f.shots, `s${i}.png`); await writeFile(p, png(100 + i, 50)); paths.push(p); }
  paths.forEach((p, i) => f.media.onRuntimeEvent(viewed(f, `item-${i}`, p)));
  f.media.onRuntimeEvent(viewed(f, "item-0", paths[0]!)); // the same Item again: no second row
  await f.media.idle();
  await Promise.all(paths.map(p => import("node:fs/promises").then(m => m.rm(p))));
  const list = await f.media.list(f.principal, f.projectId, f.sessionId);
  assert.equal(list.length, 3);
  assert.deepEqual(list.map(x => x.state), ["stored", "stored", "stored"]);
  assert.deepEqual(list.map(x => x.width).sort(), [100, 101, 102]);
  const first = list.find(x => x.itemId === "item-0")!;
  const bytes = await f.media.bytes(f.principal, f.projectId, f.sessionId, first.id, "original");
  assert.equal(bytes.mediaType, "image/png");
  assert.deepEqual(bytes.bytes, png(100, 50));
  const entry = { id: "e", turnId: "turn-1", nativeItemId: "item-0", kind: "notice", label: "Image" } as unknown as WorkspaceEntry;
  const [decorated] = await f.media.decorate(f.projectId, f.sessionId, [entry]);
  assert.equal(decorated!.media?.length, 1);
  assert.equal(decorated!.media![0]!.width, 100);
  assert.equal(decorated!.media![0]!.mediaId, first.id);
});

test("images that cannot be stored say why, and nothing outside the working directory is read for replies", async t => {
  const f = await fixture(t);
  const inside = join(f.cwd, "chart.png"), outside = join(f.shots, "elsewhere.png"), fake = join(f.cwd, "fake.png"), big = join(f.shots, "big.png");
  await writeFile(inside, png(10, 10)); await writeFile(outside, png(10, 10)); await writeFile(fake, "plain text, not an image");
  await writeFile(big, png(10, 10, 10 * 1024 * 1024));
  await symlink(outside, join(f.cwd, "linked.png"));
  f.media.onRuntimeEvent(reply(f, "m1", `看 ![](chart.png) ![](${outside}) ![](linked.png) ![](fake.png) ![](https://example.com/x.png) ![](gone.png)`));
  f.media.onRuntimeEvent(viewed(f, "v-big", big));
  f.media.onRuntimeEvent(viewed(f, "v-gone", join(f.shots, "never-existed.png")));
  await f.media.idle();
  const rows = await f.store.list(f.projectId, f.sessionId, 50);
  const by = (name: string) => rows.find(r => r.name === name)!;
  assert.equal(by("chart.png").state, "stored");
  assert.equal(by("elsewhere.png").state, "skipped");
  assert.match(by("elsewhere.png").reason!, /工作目录之外/);
  assert.equal(by("linked.png").state, "skipped");
  assert.match(by("fake.png").reason!, /不是图片/);
  assert.equal(rows.some(r => r.name === "x.png"), false, "an external URL is never fetched or recorded");
  assert.match(by("big.png").reason!, /超过 10 MB/);
  assert.match(by("never-existed.png").reason!, /不存在/);
  assert.equal(by("elsewhere.png").storageKey, null);
  // An image the agent viewed itself is not limited to the working directory.
  f.media.onRuntimeEvent(viewed(f, "v-out", outside, "turn-2"));
  await f.media.idle();
  assert.equal((await f.store.forTurns(f.projectId, f.sessionId, ["turn-2"]))[0]!.state, "stored");
});

test("only a reader of this Session can list, read, upload or read files", async t => {
  const f = await fixture(t);
  const up = await f.media.upload(f.principal, f.projectId, f.sessionId, { name: "a.png", dataBase64: png().toString("base64") });
  for (const who of [f.stranger, f.taskOnly]) {
    await assert.rejects(f.media.list(who, f.projectId, f.sessionId), refused("FORBIDDEN"));
    await assert.rejects(f.media.bytes(who, f.projectId, f.sessionId, up.id, "original"), refused("FORBIDDEN"));
    await assert.rejects(f.media.upload(who, f.projectId, f.sessionId, { name: "a.png", dataBase64: png().toString("base64") }), refused("FORBIDDEN"));
    await assert.rejects(f.media.readFile(who, f.projectId, f.sessionId, "x"), refused("FORBIDDEN"));
  }
  // The same ID read through another Session does not exist.
  const wide: Principal = { ...f.principal, sessionIds: undefined };
  await assert.rejects(f.media.bytes(wide, f.projectId, f.otherSession, up.id, "original"), refused("NOT_FOUND"));
  const readOnly = new SessionMediaService({ store: f.store, files: f.files, uow: f.uow, canWrite: () => false });
  await assert.rejects(readOnly.upload(f.principal, f.projectId, f.sessionId, { name: "a.png", dataBase64: png().toString("base64") }), refused("FORBIDDEN"));
});

test("uploads: images by content, files as downloads, and attachments are prepared for the runtime", async t => {
  const f = await fixture(t);
  const image = await f.media.upload(f.principal, f.projectId, f.sessionId, { name: "shot.png", mediaType: "text/plain", dataBase64: png(640, 480).toString("base64") });
  assert.equal(image.kind, "image");
  assert.equal(image.mediaType, "image/png", "the type comes from the content, not the label");
  const doc = await f.media.upload(f.principal, f.projectId, f.sessionId, { name: "notes ../evil.txt", mediaType: "image/png", dataBase64: Buffer.from("hello").toString("base64") });
  assert.equal(doc.kind, "file");
  assert.equal(doc.mediaType, "application/octet-stream");
  await assert.rejects(f.media.upload(f.principal, f.projectId, f.sessionId, { name: "empty", dataBase64: "AA==".slice(0, 0) + "=" }), e => e instanceof Error);
  // A runtime without image input refuses clearly and sends nothing.
  await assert.rejects(f.media.prepareInputs(f.projectId, f.sessionId, [image.id], false, "claude"),
    e => e instanceof DomainError && e.code === "IMAGE_INPUT_UNSUPPORTED" && e.message.includes("claude"));
  const ok = await f.media.prepareInputs(f.projectId, f.sessionId, [image.id, doc.id], true, "codex");
  assert.equal(ok.imagePaths.length, 1);
  assert.equal((await readFile(ok.imagePaths[0]!)).length, 33);
  const copied = join(f.cwd, ".evoloop", "attachments", doc.id);
  assert.deepEqual(await readdir(copied), ["notes .._evil.txt"]);
  assert.equal(await readFile(join(copied, "notes .._evil.txt"), "utf8"), "hello");
  assert.ok(ok.note.includes(join(copied, "notes .._evil.txt")));
  const again = await f.media.prepareInputs(f.projectId, f.sessionId, [doc.id], false, "claude");
  assert.equal(again.imagePaths.length, 0, "files alone are fine for a runtime without images");
  await assert.rejects(f.media.prepareInputs(f.projectId, f.sessionId, [randomUUID()], true, "codex"), refused("NOT_FOUND"));
  await assert.rejects(f.media.prepareInputs(f.projectId, f.otherSession, [image.id], true, "codex"), refused("NOT_FOUND"));
  await f.media.consumed(f.projectId, ok.ids, randomUUID());
  const used = await f.pool.query("SELECT count(*)::int AS n FROM session_media WHERE consumed_input_id IS NOT NULL");
  assert.equal(used.rows[0].n, 2);
});

test("a Session that is over its size budget refuses new uploads", async t => {
  const f = await fixture(t);
  await f.pool.query(`INSERT INTO session_media(project_id,media_id,session_id,origin,kind,state,name,byte_size,storage_key)
    VALUES($1,$2,$3,'upload','file','stored','big',$4,'k')`, [f.projectId, randomUUID(), f.sessionId, 256 * 1024 * 1024 - 2]);
  await assert.rejects(f.media.upload(f.principal, f.projectId, f.sessionId, { name: "x.txt", dataBase64: Buffer.from("hello").toString("base64") }), refused("MEDIA_QUOTA"));
});

test("reading files: text, html as text, binary, images, and nothing outside the working directory", async t => {
  const f = await fixture(t);
  await writeFile(join(f.cwd, "a.txt"), "line one\nline two");
  await writeFile(join(f.cwd, "page.html"), "<!doctype html><h1>x</h1><script>alert(1)</script>");
  await writeFile(join(f.cwd, "blob.bin"), Buffer.from([1, 2, 0, 3]));
  await writeFile(join(f.cwd, "big.log"), "x".repeat(1024 * 1024 + 10));
  await writeFile(join(f.cwd, "pic.png"), png(30, 20));
  await writeFile(join(f.shots, "secret.txt"), "secret");
  await symlink(join(f.shots, "secret.txt"), join(f.cwd, "peek.txt"));
  const read = (p: string) => f.media.readFile(f.principal, f.projectId, f.sessionId, p);
  assert.deepEqual(await read("a.txt"), { kind: "text", path: "a.txt", byteSize: 17, text: "line one\nline two", truncated: false });
  const html = await read("page.html");
  assert.equal(html.kind, "html");
  assert.ok(html.kind === "html" && html.text.includes("<script>"), "HTML is returned as text, never rendered");
  assert.equal((await read("blob.bin")).kind, "binary");
  const big = await read("big.log");
  assert.ok(big.kind === "text" && big.truncated && big.text.length === 1024 * 1024);
  const image = await read(join(f.cwd, "pic.png"));
  assert.ok(image.kind === "image" && image.width === 30);
  assert.deepEqual((await f.media.bytes(f.principal, f.projectId, f.sessionId, (image as { mediaId: string }).mediaId, "original")).bytes, png(30, 20));
  await assert.rejects(read("peek.txt"), e => e instanceof DomainError && e.code === "FORBIDDEN" && /工作目录之外/.test(e.message) && !e.message.includes(f.shots));
  await assert.rejects(read("../shots/secret.txt"), refused("FORBIDDEN"));
  await assert.rejects(read(join(f.shots, "secret.txt")), refused("FORBIDDEN"));
  await assert.rejects(read("nope.txt"), refused("NOT_FOUND"));
});

test("thumbnails when the machine can make them, the original (and a header saying so) when it cannot", async t => {
  const withThumb = await fixture(t, { thumbnail: true });
  const a = await withThumb.media.upload(withThumb.principal, withThumb.projectId, withThumb.sessionId, { name: "w.png", dataBase64: png(800, 600).toString("base64") });
  assert.equal(a.hasThumbnail, true);
  const thumb = await withThumb.media.bytes(withThumb.principal, withThumb.projectId, withThumb.sessionId, a.id, "thumb");
  assert.equal(thumb.bytes.toString(), "thumb");
  assert.equal(thumb.fallback, false);
  const without = await fixture(t);
  const b = await without.media.upload(without.principal, without.projectId, without.sessionId, { name: "w.png", dataBase64: png(800, 600).toString("base64") });
  const fallback = await without.media.bytes(without.principal, without.projectId, without.sessionId, b.id, "thumb");
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.bytes.length, 33);
  const small = await without.media.upload(without.principal, without.projectId, without.sessionId, { name: "s.png", dataBase64: png(100, 100).toString("base64") });
  assert.equal((await without.media.bytes(without.principal, without.projectId, without.sessionId, small.id, "thumb")).fallback, false, "a small image is its own thumbnail");
});

test("cleanup: deleting a Session removes everything; closed Sessions and unused uploads expire into rows that say so", async t => {
  const f = await fixture(t);
  const p = join(f.shots, "x.png"); await writeFile(p, png(5, 5));
  f.media.onRuntimeEvent(viewed(f, "i1", p));
  await f.media.idle();
  const kept = await f.media.upload(f.principal, f.projectId, f.sessionId, { name: "k.png", dataBase64: png().toString("base64") });
  const dir = join(f.data, f.projectId);
  assert.equal((await readdir(dir)).length, 2);
  // An upload no input used for 7 days expires on its own; a used one does not.
  await f.pool.query("UPDATE session_media SET created_at=now()-interval '8 days' WHERE media_id=$1", [kept.id]);
  assert.equal(await f.media.sweep(90, 7), 1);
  const expired = await f.media.meta(f.principal, f.projectId, f.sessionId, kept.id);
  assert.equal(expired.state, "skipped");
  assert.match(expired.reason!, /7 天没有被任何输入使用/);
  await assert.rejects(f.media.bytes(f.principal, f.projectId, f.sessionId, kept.id, "original"), refused("MEDIA_NOT_STORED"));
  assert.equal((await readdir(dir)).length, 1);
  // A closed Session keeps its media for the retention period, then the bytes go and the row stays with a reason.
  await f.pool.query("UPDATE runtime_session SET state='closed', version=version+1, updated_at=now()-interval '10 days' WHERE session_id=$1", [f.sessionId]);
  assert.equal(await f.media.sweep(90, 7), 0, "inside the retention period nothing is removed");
  assert.equal(await f.media.sweep(5, 7), 1);
  assert.equal((await readdir(dir)).length, 0);
  assert.match((await f.store.list(f.projectId, f.sessionId, 10)).find(r => r.itemId === "i1")!.reason!, /已关闭超过 5 天/);
  // Deleting the Session removes the rows too.
  const second = await f.media.upload(f.principal, f.projectId, f.sessionId, { name: "again.png", dataBase64: png().toString("base64") });
  assert.ok(existsSync(f.files.pathOf((await f.store.get(f.projectId, f.sessionId, second.id))!.storageKey!)));
  assert.equal(await f.media.purgeSession(f.projectId, f.sessionId), 1);
  assert.equal((await f.store.list(f.projectId, f.sessionId, 10)).length, 0);
  assert.equal((await readdir(dir)).length, 0);
});

test("per-Turn diffs are stored per file with their own line counts and read back", async t => {
  const f = await fixture(t);
  const store = new PgTurnDiffs(f.pool);
  const diffs = new TurnDiffService({ store, uow: f.uow, flushMs: 5 });
  const event = (method: string, params: object, turnId = "turn-9") => ({ method, projectId: f.projectId, sessionId: f.sessionId, threadId: "t", turnId, params });
  const first = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n-x\n+y\n+z";
  const second = first + "\ndiff --git a/b.ts b/b.ts\nnew file mode 100644\n--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1 @@\n+q";
  diffs.onRuntimeEvent(event("turn/diff/updated", { diff: first }));
  diffs.onRuntimeEvent(event("turn/diff/updated", { diff: second }));
  await diffs.idle();
  let read = await diffs.read(f.principal, f.projectId, f.sessionId, "turn-9");
  assert.ok(read.available);
  assert.deepEqual([read.diff.filesChanged, read.diff.added, read.diff.removed, read.diff.complete], [2, 3, 1, false]);
  assert.deepEqual(read.diff.files.map(x => [x.path, x.change, x.added, x.removed]), [["a.ts", "update", 2, 1], ["b.ts", "add", 1, 0]]);
  diffs.onRuntimeEvent(event("turn/completed", {}));
  await diffs.idle();
  read = await diffs.read(f.principal, f.projectId, f.sessionId, "turn-9");
  assert.ok(read.available && read.diff.complete);
  // A late update after the Turn completed does not reopen it.
  diffs.onRuntimeEvent(event("turn/diff/updated", { diff: first }));
  await diffs.idle();
  assert.equal(((await diffs.read(f.principal, f.projectId, f.sessionId, "turn-9")) as { diff: { filesChanged: number } }).diff.filesChanged, 2);
  assert.deepEqual([...(await diffs.summaries(f.projectId, f.sessionId, ["turn-9", "other"])).entries()], [["turn-9", { filesChanged: 2, added: 3, removed: 1, truncated: false }]]);
  const none = await diffs.read(f.principal, f.projectId, f.sessionId, "turn-none");
  assert.ok(!none.available && /没有记录到改动/.test(none.reason));
  await assert.rejects(diffs.read(f.stranger, f.projectId, f.sessionId, "turn-9"), refused("FORBIDDEN"));
  const claude = await fixture(t, { provider: "claude" });
  const claudeDiffs = new TurnDiffService({ store: new PgTurnDiffs(claude.pool), uow: claude.uow });
  const unavailable = await claudeDiffs.read(claude.principal, claude.projectId, claude.sessionId, "t");
  assert.ok(!unavailable.available && /Claude/.test(unavailable.reason));
  diffs.close();
});

const snapshot = (n: number, state: PullRequestSnapshot["state"] = "open"): PullRequestSnapshot => ({ number: n, title: `PR ${n}`, url: `https://github.com/o/r/pull/${n}`, state,
  headBranch: "feat/x", baseBranch: "main", headSha: "a".repeat(40), commitCount: 3,
  checks: [{ name: "unit", status: "failure", detailsUrl: "https://github.com/o/r/actions/runs/7", logTail: ["boom"] }, { name: "lint", status: "success", detailsUrl: null }] });

test("PR status: fresh reads come from the cache, old ones are read again once, errors keep the last snapshot", async t => {
  const f = await fixture(t);
  let calls = 0, fail = false;
  const age = (seconds: number) => f.pool.query("UPDATE pull_request_status SET fetched_at=now()-make_interval(secs => $1::int)", [seconds]);
  const source: PullRequestSource = { read: async (_root, n) => { calls++; await new Promise(r => setTimeout(r, 20)); if (fail) throw new Error("gh: rate limited"); return snapshot(n, calls > 4 ? "merged" : "open"); } };
  const prs = new PullRequestService({ store: new PgPullRequests(f.pool), source, roots: () => ["/repo"], mayReadTask: async () => undefined });
  const [a, b] = await Promise.all([prs.status(f.projectId, 12), prs.status(f.projectId, 12)]);
  assert.equal(calls, 1, "simultaneous reads share one host call");
  assert.deepEqual(a.snapshot, b.snapshot);
  assert.equal(a.snapshot!.checks[0]!.logTail![0], "boom");
  assert.equal((await prs.status(f.projectId, 12)).stale, false);
  assert.equal(calls, 1, "a snapshot inside the freshness window is not read again");
  await age(16);
  fail = true;
  const stale = await prs.status(f.projectId, 12);
  assert.equal(calls, 2);
  assert.equal(stale.stale, true);
  assert.match(stale.error!, /rate limited/);
  assert.equal(stale.snapshot!.title, "PR 12", "the previous snapshot is kept");
  fail = false; await age(16);
  assert.equal((await prs.status(f.projectId, 12)).stale, false);
  // A repository that is not registered says so.
  const none = new PullRequestService({ store: new PgPullRequests(f.pool), source, roots: () => [], mayReadTask: async () => undefined });
  const missing = await none.status(f.projectId, 99);
  assert.equal(missing.snapshot, null);
  assert.match(missing.error!, /没有登记仓库/);
  await assert.rejects(prs.one(f.taskOnly.permissions.length ? { ...f.taskOnly, permissions: [] } : f.taskOnly, f.projectId, 12), refused("FORBIDDEN"));
  await assert.rejects(prs.forSession(f.stranger, f.projectId, f.sessionId), refused("FORBIDDEN"));
  const forSession = await prs.forSession(f.principal, f.projectId, f.sessionId);
  assert.deepEqual(forSession.items, []);
  assert.match(forSession.note!, /没有写明 PR 号/);
  const forTask = await prs.forTask(f.principal, f.projectId, randomUUID());
  assert.deepEqual(forTask.items, []);
});

test("published pages: stored, served only by token with the restrictive policy, woven into the timeline", async t => {
  const f = await fixture(t);
  const store = new PgPublishedPages(f.pool);
  const pages = new PublishedPagesService({ store, canWrite: () => true, pagesBaseUrl: "http://127.0.0.1:4319/" });
  const html = "<html><head><title>w</title></head><body><h1 style='color:var(--fg)'>本周数字</h1><script>document.title='x'</script></body></html>";
  const receipt = await pages.publish(f.principal, f.projectId, f.sessionId, { title: "本周数字", html, height: 420 });
  assert.equal(receipt.height, 420);
  assert.match(receipt.path, /^\/p\/[A-Za-z0-9_-]{32}$/);
  assert.equal(receipt.url, `http://127.0.0.1:4319${receipt.path}`);
  const stored = await f.pool.query("SELECT token_hash, html FROM published_pages");
  assert.equal(stored.rows.length, 1);
  assert.ok(!stored.rows[0].token_hash.includes(receipt.token), "only a hash of the token is kept");
  const server = buildPagesServer(pages, "https://workbench.example");
  const ok = await server.inject({ method: "GET", url: receipt.path });
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.body.includes("本周数字") && ok.body.includes("--bg:#ffffff") && ok.body.includes("prefers-color-scheme:dark"));
  const csp = String(ok.headers["content-security-policy"]);
  for (const part of ["connect-src 'none'", "default-src 'none'", "sandbox allow-scripts", "frame-ancestors https://workbench.example", "form-action 'none'"]) assert.ok(csp.includes(part), part);
  assert.equal(ok.headers["x-content-type-options"], "nosniff");
  assert.equal(ok.headers["referrer-policy"], "no-referrer");
  assert.equal((await server.inject({ method: "GET", url: "/p/" + "A".repeat(32) })).statusCode, 404);
  assert.equal((await server.inject({ method: "GET", url: "/p/short" })).statusCode, 404);
  assert.equal((await server.inject({ method: "GET", url: "/api/projects" })).statusCode, 404, "no API route exists on the page origin");
  assert.equal((await server.inject({ method: "POST", url: receipt.path })).statusCode, 404);
  await assert.rejects(pages.publish(f.principal, f.projectId, f.sessionId, { title: "x", html: "<iframe src=x></iframe>", height: 10 }), refused("PAGE_REFUSED"));
  await assert.rejects(pages.publish(f.principal, f.projectId, f.sessionId, { title: "x", html: "<p>" + "x".repeat(520 * 1024), height: 10 }), e => e instanceof Error);
  await assert.rejects(pages.publish(f.stranger, f.projectId, f.sessionId, { title: "x", html: "<p>x</p>", height: 10 }), refused("FORBIDDEN"));
  await assert.rejects(new PublishedPagesService({ store, canWrite: () => true, originConfigured: false }).publish(f.principal, f.projectId, f.sessionId, { title: "x", html: "<p>x</p>", height: 10 }), refused("PAGES_UNAVAILABLE"));
  // Height is clamped for display.
  assert.equal((await pages.publish(f.principal, f.projectId, f.sessionId, { title: "tall", html: "<p>x</p>", height: 99999 })).height, 1200);
  // The timeline gets an "it drew this" entry, a diff summary on the Turn and media on the Item.
  const diffStore = new PgTurnDiffs(f.pool);
  await diffStore.save(f.projectId, f.sessionId, "turn-1", { filesChanged: 2, added: 4, removed: 1, truncated: false }, [], true);
  const enricher = new TimelineEnricher({ media: f.media, diffs: new TurnDiffService({ store: diffStore, uow: f.uow }), pages });
  const before = new Date(Date.now() - 60_000).toISOString(), after = new Date(Date.now() + 60_000).toISOString();
  const entries = [{ id: "a", turnId: "turn-1", nativeItemId: "i", kind: "message", occurredAt: before }, { id: "b", turnId: "turn-1", nativeItemId: "j", kind: "message", occurredAt: after }] as unknown as WorkspaceEntry[];
  const out = await enricher.enrich({ projectId: f.projectId, sessionId: f.sessionId, title: "S", entries, turns: [{ id: "turn-1" } as never], pages: "latest" });
  assert.deepEqual(out.turns[0]!.diffSummary, { filesChanged: 2, added: 4, removed: 1, truncated: false });
  const ids = out.entries.map(e => e.id);
  assert.equal(ids.length, 4);
  assert.deepEqual([ids[0], ids[3]], ["a", "b"]);
  const page = out.entries.find(e => e.kind === "notice" && e.page?.title === "本周数字");
  assert.ok(page && page.kind === "notice" && page.page!.height === 420 && page.label === "Page");
  const live = await enricher.enrich({ projectId: f.projectId, sessionId: f.sessionId, title: "S", entries, turns: [], pages: null });
  assert.equal(live.entries.length, 2, "live reads carry no page entries");
});

test("the HTTP routes enforce the same rules and set safe headers", async t => {
  const f = await fixture(t);
  const app = Fastify();
  let current: Principal | null = f.principal;
  app.addHook("onRequest", async request => { (request as unknown as { principal: Principal | null }).principal = current; });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409).send({ code: error.code, message: error.message });
    return reply.code(400).send({ code: "BAD", message: String(error) });
  });
  const diffs = new TurnDiffService({ store: new PgTurnDiffs(f.pool), uow: f.uow });
  registerChatMediaRoutes(app, { media: f.media, diffs });
  const base = `/api/projects/${f.projectId}/sessions/${f.sessionId}`;
  const upload = await app.inject({ method: "POST", url: `${base}/attachments`, payload: { name: "a.png", dataBase64: png(40, 30).toString("base64") } });
  assert.equal(upload.statusCode, 201);
  const id = upload.json().id;
  const image = await app.inject({ method: "GET", url: `${base}/media/${id}` });
  assert.equal(image.statusCode, 200);
  assert.equal(image.headers["content-type"], "image/png");
  assert.equal(image.headers["x-content-type-options"], "nosniff");
  const file = await app.inject({ method: "POST", url: `${base}/attachments`, payload: { name: "r é.csv", dataBase64: Buffer.from("a,b").toString("base64") } });
  const download = await app.inject({ method: "GET", url: `${base}/media/${file.json().id}` });
  assert.equal(download.headers["content-type"], "application/octet-stream");
  assert.match(String(download.headers["content-disposition"]), /^attachment; filename\*=UTF-8''r%20%C3%A9\.csv$/);
  const listed = await app.inject({ method: "GET", url: `${base}/media` });
  assert.equal(listed.json().items.length, 2);
  await writeFile(join(f.cwd, "n.txt"), "note");
  assert.equal((await app.inject({ method: "GET", url: `${base}/files?path=n.txt` })).json().text, "note");
  const denied = await app.inject({ method: "GET", url: `${base}/files?path=${encodeURIComponent("../shots")}` });
  assert.equal(denied.statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: `${base}/turns/t1/diff` })).json().available, false);
  assert.equal((await app.inject({ method: "GET", url: `${base}/media/${id}?variant=huge` })).statusCode, 400);
  current = f.stranger;
  assert.equal((await app.inject({ method: "GET", url: `${base}/media/${id}` })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: `${base}/files?path=n.txt` })).statusCode, 403);
  current = null;
  assert.equal((await app.inject({ method: "GET", url: `${base}/media` })).statusCode, 403);
  await app.close();
  assert.ok((await stat(f.data)).isDirectory());
  void utimes;
});
