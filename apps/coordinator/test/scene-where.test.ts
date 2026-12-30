// Which working tree the right pane reads for a Session that is not the owner's own (src/scene/where.ts): told from what the engine reports, one Turn
// after another. The changes, the files, the ports and the gate of the preview all ask the same function.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { type TestContext } from "node:test";
import type { SceneChanges, SceneProcesses, SceneTree } from "@evoloop/contracts/scene";
import type { FileReadResult } from "@evoloop/contracts/session-media";
import { SessionMediaService, type MediaServiceDeps } from "../src/chat-media/media.js";
import { seatSessionIn } from "../src/scene/compose.js";
import type { SceneChanged, SceneDeps } from "../src/scene/service.js";
import { checkAccess } from "../src/terminal/gate.js";
import { checkPort, realPortDeps } from "../src/terminal/tunnel.js";
import { own, owner, projectId, team, world } from "./scene-world.js";

/** The team's Session with two more working trees of its repository, and what its engine says it does. */
async function seat(t: TestContext, over: Partial<SceneDeps> = {}) {
  const w = await world(t, undefined, over), tree = (name: string) => { const path = join(w.wt, "..", name); w.git("worktree", "add", "-q", "-b", name.replaceAll(" ", "-"), path); return path; };
  const one = tree("one"), two = tree("two");
  let turnId = "";
  const turn = (id = randomUUID()) => { turnId = id; w.said("turn/started", id); return id; };
  return { ...w, one, two, tree, turn,
    /** Files it changed with its own tool, in this order. */
    patch: (paths: string[], status = "completed", id = turnId) => w.said("item/completed", id, { id: randomUUID(), type: "fileChange", status, changes: paths.map(path => ({ path, kind: { type: "update" }, diff: "" })) }),
    /** A command as it begins, and unless `open` as it ends. */
    run: (cwd: string, { open = false, id = turnId, item = randomUUID() as string } = {}) => { for (const method of open ? ["item/started"] : ["item/started", "item/completed"]) w.said(method, id, { id: item, type: "commandExecution", command: "ls", cwd, status: "completed", exitCode: 0 }); return item; },
    at: () => w.state.scene.directory(projectId, team, w.wt) };
}

test("it changed a file in another working tree: the pane lists that tree's changes and files", async t => {
  const w = await seat(t); writeFileSync(join(w.wt, "home.txt"), "h\n"); writeFileSync(join(w.one, "new.txt"), "n\n");
  assert.deepEqual((await w.get<SceneChanges>("changes?range=uncommitted", team)).body.files.map(f => f.path), ["home.txt"], "nothing told yet: the Session's own directory");
  w.turn(); w.patch([join(w.one, "new.txt")]);
  const { body } = await w.get<SceneChanges>("changes?range=uncommitted", team);
  assert.deepEqual([body.branch, body.files.map(f => f.path), body.unavailable], ["one", ["new.txt"], null]);
  const tree = (await w.get<SceneTree>("tree", team)).body;
  assert.equal(tree.root, w.one);
  assert.ok(tree.items.some(i => i.name === "new.txt" && i.change === "added"));
  assert.deepEqual((await w.get<SceneChanges>("changes?range=uncommitted")).body.files.map(f => f.path), ["home.txt"], "the owner's own Session stays where it is");
});

test("a patch written as a command, with another command after it, tells the tree as a change does; one that did not go in does not", async t => {
  const w = await seat(t), id = w.turn();
  const command = `apply_patch <<'E'\n*** Begin Patch\n*** Update File: ${join(w.one, "a.txt")}\n@@\n-a\n+b\n*** End Patch\nE\nls`;
  const ran = (aggregatedOutput: string) => w.said("item/completed", id, { id: randomUUID(), type: "commandExecution", command, cwd: w.wt, status: "completed", exitCode: 0, aggregatedOutput });
  ran("Failed to find expected lines in a.txt:\na\n"); assert.equal(await w.at(), w.wt);
  ran(`Success. Updated the following files:\nM ${join(w.one, "a.txt")}\n`); assert.equal(await w.at(), w.one);
});

test("a patch in a command that ran on: what was told of other files meanwhile may be later, and stands", async t => {
  const w = await seat(t), id = w.turn(), command = `apply_patch <<'E'\n*** Begin Patch\n*** Update File: ${join(w.one, "a.txt")}\n@@\n-a\n+b\n*** End Patch\nE\nnpm run dev`;
  const item = { type: "commandExecution", command, cwd: w.wt }, over = { status: "completed", exitCode: 0, aggregatedOutput: `Success. Updated the following files:\nM ${join(w.one, "a.txt")}\n` };
  w.said("item/started", id, { ...item, id: "long" }); w.patch([join(w.two, "a.txt")]); w.said("item/completed", id, { ...item, ...over, id: "long" }); assert.equal(await w.at(), w.two);
  w.said("item/started", id, { ...item, id: "next" }); w.said("item/completed", id, { ...item, ...over, id: "next" }); assert.equal(await w.at(), w.one, "nothing was told since this one began");
});

test("a file opened from the tree is read in the directory the tree is of; what is not there is not looked for elsewhere", async t => {
  const w = await seat(t), media = new SessionMediaService({ uow: { read: async (_p: string, work: (r: object) => unknown) => work({ getRuntimeSession: async (id: string) => ({ id, projectId, cwd: w.wt }) }) }, canWrite: () => true,
    directory: (project: string, session: string, cwd: string) => w.state.scene.directory(project, session, cwd) } as unknown as MediaServiceDeps);
  const read = async (path: string) => { const file: FileReadResult = await media.readFile(owner, projectId, team, path); return file.kind === "text" ? file.text : file.kind; };
  const before = await read("a.txt"); writeFileSync(join(w.one, "a.txt"), "changed\n"); writeFileSync(join(w.one, "new.txt"), "new\n"); rmSync(join(w.one, "b.txt")); assert.equal(await read("a.txt"), before, "nothing told yet");
  w.turn(); w.patch([join(w.one, "a.txt")]);
  assert.deepEqual([await read("a.txt"), await read("new.txt"), await read(join(w.one, "new.txt"))], ["changed\n", "new\n", "new\n"]);
  await assert.rejects(read("b.txt"), { code: "NOT_FOUND" }, "deleted there: not the one the Session's own directory still has");
  assert.equal(await read(join(w.wt, "a.txt")), before, "a full path into the directory it was given is read as before"); await assert.rejects(read(join(w.two, "a.txt")), { code: "FORBIDDEN" }); await assert.rejects(read("../two/a.txt"), { code: "FORBIDDEN" });
});

test("a server it starts there is listed, and the preview's gate lets the owner through to it", async t => {
  const w = await seat(t), port = await new Promise<number>(done => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
  spawn("sh", ["-c", `${JSON.stringify(process.execPath)} -e "require('net').createServer().listen(${port},'127.0.0.1');setTimeout(()=>{},60000)" >/dev/null 2>&1 &`], { cwd: w.one, stdio: "ignore" });
  t.after(() => { spawn("pkill", ["-f", `listen\\(${port},`]); });
  w.turn(); w.run(w.one, { open: true });
  let found: SceneProcesses["services"] = [];
  for (let i = 0; i < 50 && !found.length; i++) { await new Promise(done => setTimeout(done, 100)); found = (await w.get<SceneProcesses>("processes", team)).body.services; }
  assert.equal(found[0]?.port, port, "listed as soon as the command that serves it has begun");
  const row = { seat_id: "seat", state: "ready", cwd: w.wt }, pool = { query: async () => ({ rows: [row] }) };
  const access = await checkAccess({ owner: async () => "owner", settings: async () => ({ terminal: false }), ownSession: async () => null, seatSession: seatSessionIn(pool, w.state.scene) }, "tunnel", projectId, team, owner.actorId);
  assert.deepEqual(access, { cwd: w.one, seatId: "seat" });
  const passed = await checkPort(realPortDeps(() => new Set()), (access as { cwd: string }).cwd, port);
  assert.ok("pids" in passed, JSON.stringify(passed));
  assert.equal(await seatSessionIn({ query: async () => ({ rows: [] }) }, w.state.scene)(projectId, team), null, "no seat's main Session: as before");
});

test("without the tool that changes files: the tree with the most commands, not the last; of two alike the later", async t => {
  const w = await seat(t); w.turn();
  for (const dir of [w.one, w.wt, w.wt, w.wt, w.one, w.two]) w.run(dir);
  assert.equal(await w.at(), w.one, "the Session's own directory is not counted, however many");
  w.run(w.two); assert.equal(await w.at(), w.two, "two each: the later");
  mkdirSync(join(w.one, "src")); w.run(join(w.one, "src")); assert.equal(await w.at(), w.one, "a directory inside counts for its tree");
});

test("a changed file goes before any number of commands; what is changed outside the repository, or run in the Session's directory after it, moves nothing", async t => {
  const w = await seat(t), notes = join(w.wt, "..", "notes"); mkdirSync(notes); w.turn();
  for (let i = 0; i < 5; i++) w.run(w.two);
  w.patch([join(w.one, "a.txt")]); w.patch([join(notes, "n.md")]); w.run(w.wt); w.run(w.two); w.run(w.two);
  assert.equal(await w.at(), w.one);
  w.patch([join(w.two, "a.txt"), join(notes, "n.md")]); assert.equal(await w.at(), w.two, "the latest that lies in a working tree");
  w.patch([join(w.one, "a.txt")], "declined"); w.patch([join(w.one, "a.txt")], "failed"); assert.equal(await w.at(), w.two, "nothing was changed");
  w.patch([join(w.wt, "a.txt")]); assert.equal(await w.at(), w.wt, "back in the Session's own directory");
});

test("the working tree it changed files in is gone within the Turn: its commands elsewhere count again", async t => {
  const w = await seat(t); w.turn(); w.run(w.two); w.patch([join(w.one, "a.txt")]); assert.equal(await w.at(), w.one);
  w.git("worktree", "remove", "--force", w.one); w.run(w.wt); assert.equal(await w.at(), w.wt); w.run(w.two); assert.equal(await w.at(), w.two);
  const three = w.tree("three"); w.turn(); w.run(three); w.run(three); assert.equal(await w.at(), three); w.git("worktree", "remove", "--force", three); w.run(w.two); assert.equal(await w.at(), w.two, "commands in a tree that is gone do not count");
});

test("the last file of a directory is deleted and the directory with it: still a change in that tree", async t => {
  const w = await seat(t); w.turn(); w.run(w.two); w.patch([join(w.one, "gone", "away", "a.txt")]); assert.equal(await w.at(), w.one);
});

test("a Turn that tells nothing leaves it as it was; one that does decides anew", async t => {
  const w = await seat(t); w.turn(); w.patch([join(w.one, "a.txt")]);
  w.turn(); assert.equal(await w.at(), w.one); w.run(w.wt); w.run("/"); assert.equal(await w.at(), w.one, "only the Session's directory, and none of the repository's");
  w.turn(); w.run(w.two); assert.equal(await w.at(), w.two, "commands of a later Turn go before files of an earlier one");
});

test("a command an earlier Turn left running and that ends now says nothing about this Turn", async t => {
  const w = await seat(t), first = w.turn(), server = w.run(w.two, { open: true }); assert.equal(await w.at(), w.two);
  w.turn(); w.patch([join(w.one, "a.txt")]);
  w.run(w.two, { id: first, item: server }); w.run(w.two, { id: first }); w.patch([join(w.two, "a.txt")], "completed", first);
  assert.equal(await w.at(), w.one); w.run(w.two); assert.equal(await w.at(), w.one, "and the file changed in this Turn still counts");
});

test("a command is counted once, as it begins or, where that was missed, as it ends", async t => {
  const w = await seat(t); w.turn(); w.run(w.two, { open: true }); w.run(w.two, { open: true }); w.run(w.one); assert.equal(await w.at(), w.two, "two that still run, and one that has ended");
  const id = w.turn(); w.said("item/completed", id, { id: "x", type: "commandExecution", command: "ls", cwd: w.two }); assert.equal(await w.at(), w.two);
});

test("paths as file:// addresses, with spaces and in any script, relative ones, and through a link", async t => {
  const w = await seat(t), odd = w.tree("名字 带空格 100%"); w.turn();
  w.run(pathToFileURL(odd).href); assert.equal(await w.at(), odd);
  w.turn(); w.patch([join(w.one, "a.txt")]); assert.equal(await w.at(), w.one);
  w.patch([pathToFileURL(join(odd, "说明 一.md")).href]); assert.equal(await w.at(), odd);
  w.patch(["../two/a.txt"]); assert.equal(await w.at(), w.two, "as seen from the Session's directory");
  symlinkSync(w.one, join(w.wt, "..", "link")); w.patch([join(w.wt, "..", "link", "a.txt")]); assert.equal(await w.at(), w.one);
  for (const bad of ["file://elsewhere/share/a.txt", "file:///%zz/a.txt", "", "\0"]) { w.patch([bad]); w.run(bad); } assert.equal(await w.at(), w.one, "what is no path of this machine is passed over");
  assert.deepEqual(w.notes, []);
});

test("the working tree is taken away: the Session's own directory again, without an error, and whoever looks is told", async t => {
  const w = await seat(t), heard: SceneChanged[] = []; w.state.scene.subscribe(event => heard.push(event));
  w.turn(); w.patch([join(w.one, "a.txt")]); await w.get("changes?range=uncommitted", team); writeFileSync(join(w.wt, "home.txt"), "h\n");
  heard.length = 0; w.git("worktree", "remove", "--force", w.one);
  for (let i = 0; i < 60 && !heard.some(e => e.what.includes("changes")); i++) await new Promise(done => setTimeout(done, 100));
  assert.deepEqual(heard.find(e => e.what.includes("changes")), { projectId, sessionId: team, what: ["changes", "files", "processes"] });
  // Read by somebody who only asks what runs, before it was noticed: whoever has the changes open is told all the same.
  w.turn(); w.patch([join(w.two, "a.txt")]); await w.get("changes?range=uncommitted", team); w.git("worktree", "remove", "--force", w.two); heard.length = 0; await w.get("processes", team);
  assert.ok(heard.some(e => e.what.includes("changes")));
  const { status, body } = await w.get<SceneChanges>("changes?range=uncommitted", team); assert.deepEqual([status, body.branch, body.files.map(f => f.path)], [200, "work", ["home.txt"]]);
  assert.equal((await w.get("tree", team)).status, 200); assert.equal((await w.get("processes", team)).status, 200);
  assert.equal(readdirSync(join(w.root, "sessions")).length, 1); await w.state.scene.sweep(); assert.deepEqual(readdirSync(join(w.root, "sessions")), [], "and its record goes with it");
});

test("nothing but what the Session's own repository lists: not a directory outside, not another repository's tree, also inside it, not a copy", async t => {
  const w = await seat(t), other = join(w.wt, "..", "other"), inner = join(w.one, "vendor"), copy = join(w.wt, "..", "copy"); w.turn();
  for (const dir of [other, inner]) { mkdirSync(dir); w.git("init", "-q", dir); }
  w.git("-C", other, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "x"); w.git("-C", other, "worktree", "add", "-q", join(w.wt, "..", "theirs"));
  mkdirSync(copy); writeFileSync(join(copy, ".git"), `gitdir: ${w.git("-C", w.one, "rev-parse", "--absolute-git-dir")}`);
  // Taken away without a word to git, and another repository made in its place: git still lists it.
  rmSync(w.two, { recursive: true }); mkdirSync(w.two); w.git("init", "-q", w.two);
  for (const dir of [join(w.wt, ".."), other, inner, join(w.wt, "..", "theirs"), copy, w.two]) { w.patch([join(dir, "a.txt")]); w.run(dir); assert.equal(await w.at(), w.wt, dir); }
  assert.ok(!existsSync(join(w.root, "sessions")));
});

test("a bare repository with its trees inside it: the bare one is none", async t => {
  const w = await seat(t), bare = join(w.wt, "..", "bare"); w.git("clone", "-q", "--bare", w.main, join(bare, ".git"));
  const [a, b] = ["a", "b"].map(name => { w.git("-C", bare, "worktree", "add", "-q", "-b", name, join(bare, name)); return join(bare, name); }) as [string, string];
  const inside = await seat(t, { session: async () => ({ cwd: a }) }), at = () => inside.state.scene.directory(projectId, team, a); inside.turn();
  inside.run(bare); inside.run(bare); assert.equal(await at(), a); inside.run(b); assert.equal(await at(), b);
});

test("a Session whose directory is in no repository stays there", async t => {
  const w = await seat(t), plain = join(w.wt, ".."), scene = await seat(t, { session: async () => ({ cwd: plain }) }); scene.turn(); scene.patch([join(w.one, "a.txt")]); scene.run(w.one);
  assert.equal(await scene.state.scene.directory(projectId, team, plain), plain); assert.deepEqual(scene.notes, []);
});

test("the working tree of a Session the owner opened is not shown through the team's", async t => {
  const mine: string[] = [], w = await seat(t, { ownDirectories: () => mine }); w.turn(); w.patch([join(w.two, "a.txt")]); mine.push(w.one);
  w.patch([join(w.one, "a.txt")]); w.run(w.one); assert.equal(await w.at(), w.two, "only its opener may read it");
  mine.push(w.two); assert.equal(await w.at(), w.wt, "also when it became one afterwards");
});

test("it is still known after the service starts again", async t => {
  const w = await seat(t); w.turn(); w.patch([join(w.one, "a.txt")]); assert.equal(await w.at(), w.one);
  w.restart(); assert.equal(await w.at(), w.one); w.turn(); w.run(w.wt); assert.equal(await w.at(), w.one); w.run(w.two); assert.equal(await w.at(), w.two);
  await w.state.scene.sweep(); assert.equal(await w.at(), w.two, "a tree that is there keeps its record");
});

test("an own Session, and a service that may not write, keep no such record", async t => {
  const w = await seat(t, { canWrite: () => false }); w.turn(); w.patch([join(w.one, "a.txt")]); assert.equal(await w.at(), w.wt); assert.ok(!existsSync(w.root));
  const o = await seat(t); o.said("turn/started", "t", undefined, own); o.said("item/completed", "t", { id: "f", type: "fileChange", status: "completed", changes: [{ path: join(o.one, "a.txt") }] }, own);
  assert.equal(await o.state.scene.directory(projectId, own, o.wt), o.wt); assert.ok(!existsSync(join(o.root, "sessions")));
});

test("whoever looks is told when it moves, and hears of changes where it is now", async t => {
  const w = await seat(t), heard: SceneChanged[] = []; w.state.scene.subscribe(event => heard.push(event)); const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
  await w.get("changes?range=uncommitted", team); await pause(400); heard.length = 0;
  w.turn(); w.patch([join(w.one, "a.txt")]); await w.at(); assert.deepEqual(heard, [{ projectId, sessionId: team, what: ["changes", "files", "processes"] }]);
  w.patch([join(w.one, "b.txt")]); await w.at(); assert.equal(heard.length, 1, "it did not move");
  await w.get("changes?range=uncommitted", team); await pause(400); heard.length = 0;
  writeFileSync(join(w.wt, "home.txt"), "h\n"); await pause(1_500); assert.equal(heard.length, 0, "the directory it left is not watched any more");
  writeFileSync(join(w.one, "a.txt"), "changed\n"); for (let i = 0; i < 40 && !heard.length; i++) await pause(100); assert.deepEqual(heard[0]?.what, ["changes", "files"]);
});

test("whether a directory is shared is asked of where the Sessions are at work, not of the directories they were given", async t => {
  const other = randomUUID(), asked: string[][] = [], w = await seat(t, { session: async (_p, id) => id === team || id === other ? { cwd: w.wt } : null,
    others: async (_p, _s, dirs, ids) => { asked.push(ids); return dirs.includes(w.wt) || ids.includes(other) ? [{ projectId, sessionId: other, cwd: w.wt }] : []; } });
  const unavailable = async () => (await w.get<SceneProcesses>("processes", team)).body.unavailable, theirs = (dir: string) => { w.said("turn/started", dir, undefined, other); w.said("item/started", dir, { id: dir, type: "commandExecution", command: "ls", cwd: dir }, other); };
  assert.match((await unavailable())!, /共用这个目录/, "both where they were set to work");
  w.turn(); w.run(w.one); assert.equal(await unavailable(), null, "this one went to a tree of its own");
  theirs(w.one); await w.state.scene.directory(projectId, other, w.wt); assert.match((await unavailable())!, /共用这个目录/, "the other followed"); assert.ok(asked.at(-1)!.includes(other));
  theirs(w.two); await w.state.scene.directory(projectId, other, w.wt); assert.equal(await unavailable(), null);
});
