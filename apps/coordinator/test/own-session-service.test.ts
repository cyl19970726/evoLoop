// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The whole built service on a real database, with a stand-in for the Codex program: what the owner of an own Session reads of it,
// what everybody else is told at the same addresses, and undo, checks and services on its working tree. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

const base = process.env.TEST_DATABASE_URL;
if (!base) throw new Error("A dedicated evoloop test database is required");
const repository = fileURLToPath(new URL("../../..", import.meta.url));
const projectId = randomUUID(), owner = "项目所有者", leader = "统筹", permissions = ["task", "document", "session", "management"];
const tokens = { owner: randomBytes(24).toString("hex"), leader: randomBytes(24).toString("hex"), other: randomBytes(24).toString("hex") };
const database = `evoloop_own_${randomBytes(6).toString("hex")}_test`;
const home = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-own-service-"))), at = (name: string) => join(home, name);
let server: ChildProcess | null = null, origin = "", log = "";
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const admin = async (sql: string) => { const client = new pg.Client({ connectionString: base }); await client.connect(); try { await client.query(sql); } finally { await client.end(); } };

/** A small program with one test, cloned from a remote of its own. */
function makeRepository(): string {
  const origin = at("origin.git"), path = at("app");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, path], { stdio: "ignore" });
  git(path, "config", "user.name", "试验"); git(path, "config", "user.email", "test@example.test");
  mkdirSync(join(path, "src")); mkdirSync(join(path, "web")); mkdirSync(join(path, "test"));
  writeFileSync(join(path, "src", "money.js"), "export const money = value => `¥${value}`;\n");
  writeFileSync(join(path, "web", "checkout.css"), ".checkout { display: block; }\n");
  writeFileSync(join(path, "test", "money.test.js"), 'import test from "node:test";\ntest("money", () => {});\n');
  writeFileSync(join(path, "package.json"), '{ "type": "module" }\n');
  git(path, "add", "-A"); git(path, "commit", "-q", "-m", "start"); git(path, "push", "-q", "origin", "main");
  return path;
}

before(async () => {
  await admin(`CREATE DATABASE ${database}`);
  const url = new URL(base); url.pathname = `/${database}`;
  execFileSync(process.execPath, [join(repository, "apps/coordinator/dist/migrate.js")], { env: { ...process.env, EVOLOOP_DATABASE_URL: url.href }, stdio: "ignore" });
  const app = makeRepository(), program = at("codex/codex");
  // With `switch` beside its state, the stand-in really changes the working tree when a message names a scene (scripts/stand/scenes.mjs).
  for (const directory of ["codex", "blobs", "work", "switch"]) mkdirSync(at(directory), { mode: 0o700 });
  writeFileSync(program, `#!/bin/sh\nexport EVOLOOP_STAND_STATE='${at("codex")}'\nexec '${process.execPath}' '${join(repository, "apps/desktop/scripts/stand/codex.mjs")}' "$@"\n`, { mode: 0o755 });
  writeFileSync(at("tokens.json"), JSON.stringify([
    { token: tokens.owner, actorId: owner, projectIds: [projectId], permissions, identityKind: "human", decisions: true },
    { token: tokens.leader, actorId: leader, projectIds: [projectId], permissions, identityKind: "agent", decisions: true },
    { token: tokens.other, actorId: "另一个人", projectIds: [projectId], permissions, identityKind: "human", decisions: true }]), { mode: 0o600 });
  // No projectOwners: the entry itself names the owner.
  writeFileSync(at("integrations.json"), JSON.stringify({
    runtime: { enabled: true, executable: program, protocolVersion: "0.170.0", protocolCheck: "surface", minimumVersion: "0.170.0", codexHome: at("codex"), grants: [] },
    sessionMessages: { enabled: true, pollIntervalMs: 500, grants: [] },
    directInputs: { enabled: true, grants: [] },
    ownSessions: { projects: [{ projectId, actorId: leader, ownerActorId: owner, root: at("own-worktrees"),
      repositories: [{ id: "app", name: "示例仓库", path: app, defaultBranch: "main" }], models: [{ model: "gpt-6-sol", name: "gpt-6-sol", runtime: "codex", default: true }] }] },
  }), { mode: 0o600 });
  const port = await new Promise<number>(done => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)); }); });
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(repository, "apps/coordinator/dist/main.js")], { cwd: at("work"), stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, HOME: home,
      EVOLOOP_DATABASE_URL: url.href, EVOLOOP_AUTH_FILE: at("tokens.json"), EVOLOOP_INTEGRATIONS_FILE: at("integrations.json"), EVOLOOP_BLOB_ROOT: at("blobs"), EVOLOOP_PORT: String(port) } });
  server.stdout!.on("data", chunk => { log += chunk; }); server.stderr!.on("data", chunk => { log += chunk; });
  for (let tries = 0; !await fetch(`${origin}/health`).then(reply => reply.ok, () => false); tries += 1) {
    assert.ok(server.exitCode === null && tries < 300, `the service did not start:\n${log.slice(-2000)}`);
    await wait(100);
  }
  const send = async (payload: Record<string, unknown>) => {
    const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
      body: JSON.stringify({ operationId: randomUUID(), projectId, ...payload }) });
    const body = await reply.json() as Record<string, any>;
    assert.equal(body.status, "applied", JSON.stringify(body));
    return body;
  };
  const created = await send({ type: "project.create", title: "示例项目" });
  await send({ type: "role.bootstrap", roleId: randomUUID(), projectCreateOperationId: created.operationId, reason: "试验", proposal: {
    title: "统筹", roleClass: "system", templateKey: "lead", goal: "统筹", independentResponsibility: "自己判断。", ownerScope: "试验", inputs: ["任务"], writableAssets: ["文档"],
    deliverables: ["交付"], triggers: ["收到任务"], workflow: "读任务，做完。", handoffBoundary: "无", evidence: ["backlog", "effect", "cost"].map(kind =>
      ({ kind, observation: "试验。", sourceRef: `project:${projectId}`, observedAtUtc: new Date().toISOString() })),
    alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind, assessment: "试验。", estimatedCost: "低" })),
    baseline: "无", expectedEffect: "有人承接。", costLimit: "无", trialDays: 14, reviewAtUtc: new Date(Date.now() + 14 * 864e5).toISOString(), exitCriteria: "两周后看。" } });
});

after(async () => {
  if (server && server.exitCode === null) { const gone = new Promise(done => server!.once("exit", done)); server.kill("SIGTERM"); await Promise.race([gone, wait(10_000)]); if (server.exitCode === null) server.kill("SIGKILL"); }
  await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  rmSync(home, { recursive: true, force: true });
});

const as = (token: string) => async (path: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const reply = await fetch(`${origin}/api/projects/${projectId}${path}`, { method: body === undefined ? "GET" : "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) } });
  const text = await reply.text();
  return { status: reply.status, body: reply.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
};
const mine = as(tokens.owner), theirs = as(tokens.other);
const ok = async (path: string, body?: unknown) => { const reply = await mine(path, body); assert.equal(reply.status, 200, `${path}: ${reply.status} ${JSON.stringify(reply.body)}\n${log.slice(-1500)}`); return reply.body; };
async function until<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  let last: T | undefined;
  for (let tries = 0; tries < 150; tries += 1) { last = await read(); if (done(last)) return last; await wait(200); }
  throw new Error(`${what}: ${JSON.stringify(last)}\n${log.slice(-1500)}`);
}

test("the owner reads the own Session, undoes and restores its changes, and ends it; everybody else is told there is none", async () => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "改三个文件", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const idle = () => until("idle", () => ok(`/own-sessions/${id}`), view => view.state === "open" && view.activity === "idle");
  const opened = await idle(), sessionId = opened.sessionId as string, seatId = opened.seatId as string, key = `owned:${sessionId}`;
  const work = `/session-work/${encodeURIComponent(key)}`, session = `/sessions/${sessionId}`;

  // The words and the steps, one step in full, and the earlier part a page back.
  const page = await until("the first Turn", () => ok(`${work}/timeline?limit=50`), value => value.entries.some((entry: any) => entry.kind === "tool"));
  assert.ok(page.entries.some((entry: any) => entry.kind === "message" && JSON.stringify(entry).includes("改三个文件")), JSON.stringify(page.entries).slice(0, 600));
  const step = page.entries.find((entry: any) => entry.kind === "tool");
  const item = `${work}/timeline/items/${encodeURIComponent(step.nativeItemId)}?turnId=${encodeURIComponent(step.turnId)}`;
  await ok(item);
  const short = await ok(`${work}/timeline?limit=1&source=native`);
  assert.ok(short.nextCursor, "there is something earlier");
  await ok(`${work}/timeline?limit=1&source=native&cursor=${encodeURIComponent(short.nextCursor)}`);

  // The connection drops, words are said meanwhile, and reading from where it stopped brings them.
  const from = (await ok(`${work}/timeline/updates?waitMs=0`)).cursor as string;
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "读几个文件" });
  await until("said", () => ok(`${work}/timeline?limit=50`), value => JSON.stringify(value.entries).includes("读几个文件"));
  const missed = await ok(`${work}/timeline/updates?after=${encodeURIComponent(from)}&waitMs=0`);
  assert.ok(missed.resetRequired || JSON.stringify(missed.entries).includes("读几个文件"), JSON.stringify(missed).slice(0, 600));
  await idle();

  const reads = [`${work}`, `${work}/timeline`, item, `${work}/timeline/updates?waitMs=0`, `${work}/messages`, `${work}/activities`, `${work}/profile`,
    `${session}/media`, `${session}/scene/changes?range=uncommitted`, `${session}/scene/tree`, `${session}/scene/processes`, `${session}/turns/${encodeURIComponent(step.turnId)}/diff`,
    `/runtime/sessions/${sessionId}`, `/runtime/sessions/${sessionId}/recovery`, `/runtime/sessions/${sessionId}/inputs`, `${session}/direct-input-capability`,
    `/seats/${seatId}`, `/seats/${seatId}/messages?state=held`, `/seats/${seatId}/work`];
  for (const path of reads) {
    await ok(path);
    assert.equal((await theirs(path)).status, 404, `another identity at ${path}`);
  }
  // Changes of one Session are paged with the cursor its snapshot gave, which nobody else can get.
  await ok(`/session-work/changes?cursor=${encodeURIComponent((await ok(work)).observationCursor)}&limit=20&key=${encodeURIComponent(key)}`);
  for (const membership of ["current", "all"]) {
    const listed = await ok(`/session-work?membership=${membership}&limit=50`);
    assert.ok(!listed.items.some((value: any) => value.key === key), "not among the team's");
  }
  assert.ok(!(await ok("/seats")).some?.((seat: any) => seat.seatId === seatId));

  // What the Turn changed goes back and comes again.
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "改三个文件" });
  const changes = () => ok(`${session}/scene/changes?range=turn`);
  const changed = await until("the Turn's changes", changes, value => value.undo?.available === true);
  // The only working tree there is.
  let tree = at("own-worktrees");
  while (!existsSync(join(tree, ".git"))) tree = join(tree, readdirSync(tree)[0]!);
  const money = () => readFileSync(join(tree, "src/money.js"), "utf8"), written = money();
  assert.ok(changed.files.some((file: any) => file.path === "src/money.js"), JSON.stringify(changed.files).slice(0, 400));
  const undo = { operationId: randomUUID(), turnId: changed.undo.turnId, expectedTree: changed.tree };
  assert.notEqual((await theirs(`${session}/scene/undo`, undo)).status, 200);
  assert.equal(money(), written);
  const undone = await ok(`${session}/scene/undo`, undo);
  assert.ok(undone.undone.includes("src/money.js"), JSON.stringify(undone));
  assert.notEqual(money(), written);
  const restored = await ok(`${session}/scene/undo/${undone.undoId}/restore`, { operationId: randomUUID(), expectedTree: undone.tree });
  assert.ok(restored.restored.includes("src/money.js"), JSON.stringify(restored));
  assert.equal(money(), written);

  // Ending reads the checks and services from the scene.
  const ending = await ok(`/own-sessions/${id}/ending`);
  assert.deepEqual(ending.unread, []);
  assert.equal(ending.checks?.passed, true, JSON.stringify(ending.checks));
  await ok(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: (await ok(`/own-sessions/${id}`)).version, expectedTree: ending.tree, how: "discard" });
  await until("ended", () => ok(`/own-sessions/${id}`), view => view.state === "ended");
  // Its history is still the owner's to read, and still nobody else's.
  await ok(`${work}/timeline`);
  assert.equal((await theirs(`${work}/timeline`)).status, 404);
  assert.equal(existsSync(tree), false);
});
