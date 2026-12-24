import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import Fastify from "fastify";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { RuntimeNotSentError, RuntimeUnknownError, type RuntimeBinding } from "@evoloop/contracts/runtime";
import type { SceneChanges, SceneProcesses, SceneTree } from "@evoloop/contracts/scene";
import { SessionSteerLock } from "../src/runtime/session-steer-lock.js";
import { CodexAppServerAdapter } from "@evoloop/adapter-codex-app-server";
import { followRuntimes } from "../src/scene/compose.js";
import { registerSceneRoutes } from "../src/scene/routes.js";
import { withTurnCopies } from "../src/scene/runtime.js";
import { SceneService, type SceneChanged, type SceneDeps } from "../src/scene/service.js";
import { lines, sceneWorld } from "./scene-fixture.js";

const projectId = randomUUID(), own = randomUUID(), team = randomUUID();
const who = (actorId: string, over: Partial<Principal> = {}): Principal => ({ actorId, identityKind: "human", projectIds: [projectId], permissions: ["session"], ...over } as Principal);
const owner = who("owner");
type Work = (turnId: string) => void | Promise<void>;
/** An engine as the adapters are: a class with private fields whose methods call each other. */
class FakeEngine {
  #turns = 0; calls: unknown[][] = []; work: Work = () => {}; fail: Error | null = null;
  async startConversationTurn(...args: unknown[]) { this.calls.push(args); if (this.fail) throw this.fail; const id = `turn-${++this.#turns}`; await this.work(id); return { id }; }
  async startTurn(...args: unknown[]) { return this.startConversationTurn(...args); }
  async startConnectorTurn(...args: unknown[]) { return this.startConversationTurn(...args); }
  async steerTurn(...args: unknown[]) { this.calls.push(args); return { id: `turn-${this.#turns}` }; }
}
async function world(t: TestContext, files?: Record<string, string>, over: Partial<SceneDeps> = {}) {
  const repo = sceneWorld(t, files), root = join(repo.root, "copies"), lock = new SessionSteerLock(), busy = { now: null as "working" | "unknown" | null }, notes: string[] = [];
  const deps: SceneDeps = { root, session: async (_p, id) => id === own || id === team ? { cwd: repo.wt } : null, own: (p, id) => p === projectId && id === own ? { worktree: repo.wt, base: "main" } : null,
    isOwner: async (_p, actor) => actor === "owner", canWrite: () => true, lock: (p, s) => lock.tryAcquire(p, s), busy: async () => busy.now, shared: async () => false, turnDiff: async () => ({ reason: "没有记录到改动" }),
    commands: async () => [], redact: text => text.replace(/TOKEN=\S+/, "[redacted]"), now: () => new Date().toISOString(), note: words => { notes.push(words); }, ...over };
  const make = () => { const scene = new SceneService(deps); t.after(() => scene.close()); return scene; };
  const state = { scene: make(), engine: new FakeEngine() }, runtime = () => withTurnCopies(state.engine as never, state.scene) as unknown as FakeEngine;
  let engine = runtime();
  const app = Fastify(); let principal: Principal | null = owner;
  app.decorateRequest("principal", null); app.addHook("onRequest", async req => { req.principal = principal; });
  app.setErrorHandler((error, _r, reply) => reply.code(error instanceof DomainError ? error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409 : 400).send({ code: (error as { code?: string }).code, message: (error as Error).message }));
  registerSceneRoutes(app, new Proxy({} as SceneService, { get: (_t, key) => (state.scene as never as Record<string | symbol, (...a: unknown[]) => unknown>)[key]!.bind(state.scene) })); await app.ready(); t.after(() => app.close());
  const base = `/api/projects/${projectId}/sessions`;
  return { ...repo, root, lock, busy, notes, state, app, as: (p: Principal | null) => { principal = p; },
    get: async <T>(path: string, id = own) => { const r = await app.inject({ url: `${base}/${id}/scene/${path}` }); return { status: r.statusCode, body: r.json() as T & { code?: string; message?: string } }; },
    post: async <T>(path: string, payload: object, id = own) => { const r = await app.inject({ method: "POST", url: `${base}/${id}/scene/${path}`, payload }); return { status: r.statusCode, body: r.json() as T & { code?: string; message?: string } }; },
    /** The coordinator dies and comes back; the engine it had is gone with it. */
    restart: () => { state.scene.close(); state.scene = make(); state.engine = new FakeEngine(); engine = runtime(); },
    engine: () => engine, binding: (sessionId = own) => ({ projectId, sessionId }) as RuntimeBinding,
    /** One whole Turn. */
    turn: async (work: Work, method: "startTurn" | "startConversationTurn" | "startConnectorTurn" = "startConversationTurn", operationId = randomUUID()) => {
      state.engine.work = work; const { id } = await engine[method]({ projectId, sessionId: own }, "words", operationId);
      state.scene.onTurn(projectId, own, id, false); await state.scene.uncommitted(repo.wt); return id;
    } };
}

test("a Session that is not the owner's own passes through untouched and nothing waits", async t => {
  const w = await world(t), promise = Promise.resolve({ id: "x" }), seen: unknown[] = [];
  // `before` and the rest must not even be reached.
  const never = () => { throw new Error("must not be called"); };
  for (const method of ["startTurn", "startConversationTurn", "startConnectorTurn"] as const) {
    const engine = { [method](this: unknown, ...args: unknown[]) { seen.push(this, args); return promise; } }, plain = engine[method];
    const wrapped = withTurnCopies(engine as never, { own: () => false, before: never, after: never, notStarted: never }) as unknown as typeof engine;
    const binding = w.binding(team), extra = { any: 1 }, answer = wrapped[method]!(binding, "words", "op", extra, undefined);
    assert.equal(answer, promise, "the engine's own promise, not one made from it");
    assert.equal(seen[0], engine); assert.deepEqual(seen[1], [binding, "words", "op", extra, undefined]); assert.equal((seen[1] as unknown[])[0], binding);
    assert.notEqual(wrapped[method], plain); seen.length = 0;
  }
  const failed = new Error("refused"); w.state.engine.fail = failed;
  await assert.rejects(w.engine().startTurn(w.binding(team), "words", "op"), error => error === failed);
  w.state.engine.fail = null; await w.engine().startConnectorTurn(w.binding(team), "words", "op");
  w.state.scene.onTurn(projectId, team, "turn-1", false); w.state.scene.onCommand(projectId, team, "npm test", 0);
  assert.equal(existsSync(w.root), false, "no copy of a team Session's working tree was made");
});
test("every way a Turn starts is copied before the engine works, once", async t => {
  const w = await world(t);
  for (const method of ["startTurn", "startConversationTurn", "startConnectorTurn"] as const) {
    const turnId = await w.turn(() => w.put(`${method}.txt`, "new\n"), method);
    const { body } = await w.get<SceneChanges>("changes");
    assert.deepEqual(body.files.map(f => [f.path, f.change, f.added]), [[`${method}.txt`, "add", 1]]);
    assert.ok(body.undo.available && body.undo.turnId === turnId, method);
  }
  // Words for the running Turn belong to it: the start stays where it was.
  w.state.engine.work = () => w.put("one.txt", "1\n"); const { id } = await w.engine().startConversationTurn(w.binding(), "words", randomUUID());
  await w.engine().steerTurn(w.binding(), "more words", id); w.put("two.txt", "2\n");
  const running = (await w.get<SceneChanges>("changes")).body;
  assert.deepEqual(running.files.map(f => f.path), ["one.txt", "two.txt"]); assert.deepEqual(running.undo, { available: false, reason: "这一轮还在跑，停下来以后才能撤销", restore: null });
});
test("a start that did not happen leaves the Turn before it the latest; one whose answer was lost gets its number later", async t => {
  const w = await world(t), first = await w.turn(() => w.put("a.txt", "one\n"));
  w.state.engine.fail = new RuntimeNotSentError("turn/start", "busy");
  await assert.rejects(w.engine().startTurn(w.binding(), "words", randomUUID()));
  const after = (await w.get<SceneChanges>("changes")).body; assert.ok(after.undo.available && after.undo.turnId === first);
  w.state.engine.fail = new RuntimeUnknownError("turn/start", 1, "no answer");
  await assert.rejects(w.engine().startTurn(w.binding(), "words", randomUUID()));
  w.put("b.txt", "two\n"); w.state.scene.onTurn(projectId, own, "turn-9", true); w.state.scene.onTurn(projectId, own, "turn-9", false);
  const late = (await w.get<SceneChanges>("changes")).body;
  assert.deepEqual([late.files.map(f => f.path), late.undo.available && late.undo.turnId], [["b.txt"], "turn-9"]);
});
test("a start refused because a Turn runs leaves that Turn's record as it is, also when it ends in between", async t => {
  for (const between of [false, true]) {
    const w = await world(t); w.state.engine.work = () => w.put("a.txt", "agent\n"); const { id } = await w.engine().startConversationTurn(w.binding(), "words", randomUUID());
    w.state.engine.fail = new RuntimeNotSentError("turn/start", "busy");
    const refused = w.engine().startTurn(w.binding(), "words", randomUUID()); if (between) w.state.scene.onTurn(projectId, own, id, false);
    await assert.rejects(refused); if (!between) w.state.scene.onTurn(projectId, own, id, false); await w.state.scene.uncommitted(w.wt);
    const { body } = await w.get<SceneChanges>("changes"); assert.deepEqual([body.files.map(f => f.path), body.undo.available && body.undo.turnId], [["a.txt"], id]);
  }
});
test("the real Codex adapter behind the wrapper, against a stand-in for its program", async t => {
  const w = await world(t), fixture = join(import.meta.dirname, "../../../packages/adapter-codex-app-server/test/fixture.mjs");
  const adapter = withTurnCopies(new CodexAppServerAdapter({ executable: process.execPath, spawnArgs: [fixture, "full-sequence"], expectedVersion: "codex-cli 0.170.0", initializationTimeoutMs: 5_000 }), w.state.scene);
  t.after(() => adapter.close()); await adapter.open();
  const stop = followRuntimes(w.state.scene, { onWorkspaceUpdate: l => adapter.onWorkspaceUpdate(l), onRuntimeEvent: l => adapter.onEvent(l), onWorkspaceDisconnect: l => adapter.onDisconnect(l) }); t.after(stop);
  const binding = await adapter.create({ actorId: "agent", sessionId: own, roleId: "role", projectId, cwd: "/tmp/evoloop-fixture", authorizationScope: "task:fixture", model: "gpt-6-sol", sandbox: "danger-full-access", approvalPolicy: "never" });
  for (const n of [1, 2]) {
    assert.equal((await adapter.qualifyConversationThread(binding)).available, true);
    assert.equal((await adapter.startConversationTurn(binding, "words", randomUUID())).id, `turn-${n}`);
    let reason = ""; for (let i = 0; i < 50 && reason !== "这一轮没有改文件"; i++) { await new Promise(done => setTimeout(done, 50)); reason = ((await w.get<SceneChanges>("changes")).body.undo as { reason: string }).reason; }
    assert.equal(reason, "这一轮没有改文件", "its start, its number and its end were all seen");
  }
  assert.deepEqual(w.notes, []);
});
test("undo and take it back over HTTP; asked twice it happens once; the next Turn ends the offer", async t => {
  const w = await world(t), before = w.read("a.txt"), theirs = w.theirs();
  w.put("mine.txt", "the owner's, uncommitted\n");
  const turnId = await w.turn(() => { w.put("a.txt", `${before}agent\n`); w.put("new.txt", "agent\n"); rmSync(join(w.wt, "b.txt")); });
  const seen = (await w.get<SceneChanges>("changes?range=turn")).body, operationId = randomUUID(), request = { operationId, turnId, expectedTree: seen.tree };
  assert.deepEqual(seen.files.map(f => [f.path, f.change]), [["a.txt", "update"], ["b.txt", "delete"], ["new.txt", "add"]]);
  assert.deepEqual((await w.get<SceneChanges>("changes?range=uncommitted")).body.files.map(f => f.path), ["a.txt", "b.txt", "mine.txt", "new.txt"]);
  const done = await w.post<{ undoId: string; undone: string[]; tree: string }>("undo", request);
  assert.deepEqual([done.status, done.body.undone], [200, ["a.txt", "b.txt", "new.txt"]]); assert.equal(w.read("a.txt"), before); assert.ok(!existsSync(join(w.wt, "new.txt"))); assert.equal(w.read("mine.txt"), "the owner's, uncommitted\n");
  w.put("a.txt", "written after the undo\n");
  assert.deepEqual((await w.post("undo", request)).body, done.body, "the answer it gave the first time"); assert.equal(w.read("a.txt"), "written after the undo\n");
  w.put("a.txt", before);
  const undone = (await w.get<SceneChanges>("changes")).body;
  assert.deepEqual([undone.files, undone.undo], [[], { available: false, reason: "这一轮已经撤销了", restore: { undoId: done.body.undoId } }]);
  // From another service process: what it needs is on disk.
  w.restart();
  const back = await w.post<{ restored: string[] }>(`undo/${done.body.undoId}/restore`, { operationId: randomUUID(), expectedTree: undone.tree });
  assert.deepEqual([back.status, back.body.restored], [200, ["a.txt", "b.txt", "new.txt"]]); assert.equal(w.read("a.txt"), `${before}agent\n`); assert.ok(!existsSync(join(w.wt, "b.txt")));
  const again = (await w.get<SceneChanges>("changes")).body; assert.equal(again.undo.available, true, "it can be undone again");
  const second = await w.post<{ undoId: string; tree: string }>("undo", { operationId: randomUUID(), turnId, expectedTree: again.tree }); assert.equal(second.status, 200);
  await w.turn(() => w.put("c.txt", "next\n"));
  const refused = await w.post(`undo/${second.body.undoId}/restore`, { operationId: randomUUID(), expectedTree: (await w.get<SceneChanges>("changes")).body.tree });
  assert.deepEqual([refused.status, refused.body.code], [409, "UNDO_UNAVAILABLE"]);
  assert.equal(w.theirs(), theirs, "their repository is as it was"); assert.deepEqual(w.notes, []);
});
test("an undo holds the admission for a Turn's start from the first look to the last file", async t => {
  const w = await world(t); let during: unknown = "not asked", checked = false;
  const turnId = await w.turn(() => w.put("a.txt", "agent\n")), { tree } = (await w.get<SceneChanges>("changes")).body, request = { operationId: randomUUID(), turnId, expectedTree: tree };
  const release = w.lock.tryAcquire(projectId, own)!;
  assert.deepEqual((await w.post("undo", request)).body.code, "SESSION_INPUT_BUSY"); release();
  w.state.scene.subscribe(() => { checked = true; assert.ok(!w.lock.isBusy(projectId, own), "given back afterwards"); });
  const watch = setInterval(() => { if (w.lock.isBusy(projectId, own)) during = w.lock.tryAcquire(projectId, own); }, 0);
  assert.equal((await w.post("undo", request)).status, 200); clearInterval(watch); assert.equal(during, null); assert.ok(checked);
});
test("undo is refused with a reason", async t => {
  const w = await world(t), turnId = await w.turn(() => w.put("a.txt", "agent\n")), look = async () => (await w.get<SceneChanges>("changes")).body, seen = await look();
  const ask = (over: object = {}) => w.post("undo", { operationId: randomUUID(), turnId, expectedTree: seen.tree, ...over });
  w.as(who("someone")); assert.equal((await ask()).status, 403); w.as(owner);
  assert.equal((await w.post("undo", { operationId: randomUUID(), turnId, expectedTree: seen.tree }, team)).status, 403, "never in a team Session");
  assert.equal((await ask({ include: ["a.txt"] })).status, 409, "only what cannot be told apart may be named");
  assert.equal((await ask({ include: ["../outside"] })).status, 409);
  w.busy.now = "working"; assert.match((await ask()).body.message!, /还在跑/); w.busy.now = "unknown"; assert.match((await ask()).body.message!, /没核清/); w.busy.now = null;
  w.put("later.txt", "x\n"); assert.equal((await ask()).body.code, "SCENE_CHANGED"); rmSync(join(w.wt, "later.txt"));
  assert.equal((await ask({ turnId: "turn-0" })).body.code, "SCENE_CHANGED");
  w.git("add", "-A"); w.git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "kept");
  assert.match((await ask({ expectedTree: (await look()).tree })).body.message!, /已经提交过/); assert.equal(w.read("a.txt"), "agent\n");
});
test("the service stops in the middle of a Turn: it says so instead of taking later work for the Turn's", async t => {
  const w = await world(t); await w.turn(() => w.put("a.txt", "one\n"));
  w.state.engine.work = () => w.put("b.txt", "half\n"); await w.engine().startConversationTurn(w.binding(), "words", randomUUID()); await w.state.scene.uncommitted(w.wt);
  w.restart(); w.put("c.txt", "the owner's\n");
  const { body } = await w.get<SceneChanges>("changes"); assert.deepEqual(body.files, []); assert.match(body.unavailable!, /中途断过/); assert.equal(body.undo.available, false);
  const next = await w.turn(() => w.put("d.txt", "next\n")), after = (await w.get<SceneChanges>("changes")).body;
  assert.deepEqual([after.files.map(f => f.path), after.undo.available && after.undo.turnId], [["d.txt"], next]);
});
test("an engine that went away does not leave the Turn running for ever", async t => {
  const w = await world(t); w.state.engine.work = () => w.put("a.txt", "half\n"); const { id } = await w.engine().startConversationTurn(w.binding(), "words", randomUUID());
  await w.state.scene.uncommitted(w.wt); w.state.scene.runtimeLost();
  assert.match(((await w.get<SceneChanges>("changes")).body.undo as { reason: string }).reason, /中途断过/);
  w.state.scene.onTurn(projectId, own, id, false); assert.equal((await w.get<SceneChanges>("changes")).body.undo.available, true, "it said how it ended after all");
});
test("what is compared with the branch it came from, renames, binaries and names in any script, 200 files and more in under a second", async t => {
  const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`src/目录 ${i % 9}/文件 "${i}".txt`, lines(20 + i)])), w = await world(t, { ...files, "pic.bin": "\0\x01old", "旧名.txt": lines(40) });
  await w.turn(() => { for (const [path, text] of Object.entries(files)) w.put(path, `${text}多一行\n`); w.put("pic.bin", Buffer.from([0, 1, 2, 3])); renameSync(join(w.wt, "旧名.txt"), join(w.wt, "新名.txt")); w.put("big.txt", "x".repeat(100_000)); });
  await w.get("changes"); const from = performance.now(), { body } = await w.get<SceneChanges>("changes"), took = performance.now() - from;
  assert.ok(took < 1_000, `${took} ms`); assert.equal(body.files.length, 200); assert.equal(body.truncated, true); t.diagnostic(`203 files: ${Math.round(took)} ms`);
  const by = new Map(body.files.map(f => [f.path, f]));
  assert.deepEqual([by.get("big.txt")!.patch, by.get("big.txt")!.patchTruncated, by.get("big.txt")!.added], [null, true, 1]); assert.match(by.get("pic.bin")!.patch!, /Binary files/);
  assert.match(body.files.find(f => f.path.startsWith("src/目录 1/"))!.patch!, /目录 1/, "a name is not written as \\345…");
  const some = by.get('src/目录 0/文件 "0".txt')!; assert.deepEqual([some.added, some.removed], [1, 0]); assert.match(some.patch!, /\+多一行/);
  for (const path of Object.keys(files)) rmSync(join(w.wt, path)); w.git("checkout", "-q", "--", "src");
  const few = (await w.get<SceneChanges>("changes?range=uncommitted")).body, moved = few.files.find(f => f.path === "新名.txt")!;
  assert.deepEqual([few.files.length, moved.change, moved.added, moved.removed], [3, "rename", 0, 0]); assert.match(moved.patch!, /rename from/);
  w.git("add", "-A"); w.git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "on the branch"); w.put("extra.txt", "x\n");
  const branch = (await w.get<SceneChanges>("changes?range=branch")).body; assert.deepEqual([branch.base, branch.branch, branch.files.length], ["main", "work", 4]);
  assert.deepEqual((await w.get<SceneChanges>("changes?range=uncommitted")).body.files.map(f => f.path), ["extra.txt"]);
});
test("names in any script in the tree, in what is undone and in a worktree whose own path has them", async t => {
  const w = await world(t, { "说明/读我.md": "旧\n", "说明/别动.md": "旧\n" });
  const turnId = await w.turn(() => { w.put("说明/读我.md", "新\n"); w.put("说明/多的 文件.md", "新\n"); });
  assert.deepEqual((await w.get<SceneTree>(`tree?path=${encodeURIComponent("说明")}`)).body.items.map(i => [i.name, i.change]).sort(), [["别动.md", null], ["多的 文件.md", "added"], ["读我.md", "modified"]].sort());
  const { tree } = (await w.get<SceneChanges>("changes")).body, done = await w.post<{ undone: string[] }>("undo", { operationId: randomUUID(), turnId, expectedTree: tree });
  assert.deepEqual(done.body.undone.sort(), ["说明/多的 文件.md", "说明/读我.md"].sort()); assert.equal(w.read("说明/读我.md"), "旧\n");
  const elsewhere = join(w.root, "..", "中文 目录"); w.git("worktree", "add", "-q", "-b", "other", elsewhere); await w.state.scene.warm(elsewhere);
  writeFileSync(join(elsewhere, "说明/别动.md"), "改了\n"); assert.equal((await w.state.scene.uncommitted(elsewhere)).files, 1); assert.deepEqual(w.notes, []);
});
test("one level of the tree; nothing outside the working directory, by .. or by a link", async t => {
  const w = await world(t, { "src/a.ts": "a\n", "src/deep/b.ts": "b\n", "gone/c.ts": "c\n", ".gitignore": "built/\n*.log\n", "readme.md": "r\n" });
  mkdirSync(join(w.root, "..", "secret")); symlinkSync(join(w.root, "..", "secret"), join(w.wt, "out")); symlinkSync(join(w.wt, "src"), join(w.wt, "in"));
  w.put("built/x.js", "x"); w.put("a.log", "x"); w.put("src/new.ts", "n"); w.put("readme.md", "changed\n"); rmSync(join(w.wt, "gone"), { recursive: true });
  const top = (await w.get<SceneTree>("tree")).body;
  assert.deepEqual(top.items.map(i => [i.name, i.kind, i.change]), [["gone", "directory", "deleted"], ["src", "directory", null], [".gitignore", "file", null], ["in", "file", "added"], ["out", "file", "added"], ["readme.md", "file", "modified"]]);
  assert.deepEqual((await w.get<SceneTree>("tree?path=src")).body.items.map(i => [i.name, i.kind, i.change]), [["deep", "directory", null], ["a.ts", "file", null], ["new.ts", "file", "added"]]);
  assert.deepEqual((await w.get<SceneTree>("tree?path=gone")).body.items.map(i => [i.name, i.change]), [["c.ts", "deleted"]]);
  for (const path of ["..", "../secret", "src/../..", "/etc", "out", "in", "in/deep", ".git", "src/%00"]) assert.ok([403, 404].includes((await w.get(`tree?path=${path}`)).status), path);
});
test("who may look: the Session's own permission, and only the Sessions it names", async t => {
  const w = await world(t);
  for (const [principal, status] of [[who("agent", { permissions: ["task"] } as never), 403], [who("agent", { sessionIds: [team] } as never), 403], [who("agent", { sessionIds: [own] } as never), 200], [who("agent", { projectIds: [] }), 403]] as const) {
    w.as(principal); for (const path of ["changes", "tree", "processes"]) assert.equal((await w.get(path)).status, status, path);
  }
  w.as(null); assert.equal((await w.get("changes")).status, 403); w.as(owner); assert.equal((await w.get("changes", randomUUID())).status, 404);
});
test("the latest check: its own command, whether it passed, and whether something changed since; also after a restart", async t => {
  const w = await world(t), check = async () => (await w.get<SceneProcesses>("processes")).body.check; assert.equal(await check(), null);
  const ran = async (command: string, exit: number | null) => { w.state.scene.onCommand(projectId, own, command, exit); await w.state.scene.uncommitted(w.wt); };
  await ran("/bin/zsh -lc 'TOKEN=abc npm test'", 1); assert.deepEqual(await check(), { command: "[redacted] npm test", passed: false, staleSinceChange: false });
  await ran("git status", 0); await ran("npm test", null); assert.equal((await check())!.passed, false, "neither is a finished check");
  w.put("a.txt", "fixed\n"); assert.equal((await check())!.staleSinceChange, true);
  await ran("npm test | tail -3", 0); assert.deepEqual(await check(), { command: "npm test | tail -3", passed: null, staleSinceChange: false });
  w.restart(); assert.deepEqual(await w.state.scene.latestCheck(projectId, own), { command: "npm test | tail -3", passed: null, staleSinceChange: false });
});
test("a team Session: its runtime's own record of the Turn, or the reason there is none; a shared directory is said", async t => {
  const file = { path: "a.txt", change: "update" as const, added: 1, removed: 0, patch: "p", patchTruncated: false };
  const recorded = await world(t, undefined, { turnDiff: async () => ({ files: [file], truncated: false }), shared: async () => true }), { body } = await recorded.get<SceneChanges>("changes", team);
  assert.deepEqual([body.files, body.unavailable, body.undo.available], [[file], null, false]);
  assert.match((await recorded.get<SceneProcesses>("processes", team)).body.unavailable!, /共用这个目录/);
  const none = await world(t); assert.equal((await none.get<SceneChanges>("changes", team)).body.unavailable, "没有记录到改动");
  assert.deepEqual(readdirSync(none.root).length, 1); const { scene } = none.state; none.put("a.txt", "x\n");
  assert.equal((await none.get<SceneChanges>("changes?range=uncommitted", team)).body.files.length, 1); await scene.sweep(); assert.equal(readdirSync(none.root).length, 1, "looked at just now");
  rmSync(none.wt, { recursive: true }); await scene.sweep(); assert.deepEqual(readdirSync(none.root), [], "the working tree is gone, and its copies with it");
});
test("clients hear of a change only while somebody looks, and only of a real one", async t => {
  const w = await world(t, { "a.txt": "a\n", ".gitignore": "built/\n" }), heard: SceneChanged[] = []; w.state.scene.subscribe(event => heard.push(event));
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms)), changes = () => heard.filter(e => e.what.includes("changes")).length;
  w.put("a.txt", "nobody looks\n"); await pause(700); assert.equal(heard.length, 0);
  await w.get("changes"); await pause(400); heard.length = 0; w.put("built/out.js", "x"); w.put("a.txt", "nobody looks\n"); await pause(1_500); assert.equal(changes(), 0, "ignored, and written with what it had");
  w.put("a.txt", "a change\n"); for (let i = 0; i < 40 && !changes(); i++) await pause(100); assert.deepEqual(heard[0], { projectId, sessionId: own, what: ["changes", "files"] });
});
test("what is written while a comparison is under way is not lost", async t => {
  const w = await world(t), heard: SceneChanged[] = []; w.state.scene.subscribe(event => heard.push(event)); await w.get("changes");
  const { shadow } = (w.state.scene as unknown as { places: Map<string, { shadow: { snapshot(): Promise<{ tree: string }> } }> }).places.get(w.wt)!, read = shadow.snapshot.bind(shadow);
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms)); let slow = true, first = "";
  // The copy is taken, then the file is written again, and the system has told of it before the comparison is done.
  shadow.snapshot = async () => { const now = await read(); if (slow) { slow = false; first = now.tree; w.put("a.txt", "second\n"); await pause(1_000); } return now; };
  w.put("a.txt", "first\n");
  for (let i = 0; i < 50 && heard.filter(e => e.what.includes("changes")).length < 2; i++) await pause(100);
  assert.equal(heard.filter(e => e.what.includes("changes")).length, 2, "told of both"); assert.notEqual((await w.get<SceneChanges>("changes")).body.tree, first);
});
