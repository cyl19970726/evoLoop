import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { RuntimeLocalBusyError } from "@evoloop/contracts/runtime";
import type { SceneChanges, SceneUndone } from "@evoloop/contracts/scene";
import { listProcesses, tools } from "../src/scene/processes.js";
import { UndoJournal } from "../src/scene/undo.js";
import { Shadow } from "../src/scene/shadow.js";
import { WALK_LIMITS } from "../src/scene/walk.js";
import { lines } from "./scene-fixture.js";
import { own, projectId, world } from "./scene-world.js";

type World = Awaited<ReturnType<typeof world>>;
const seen = async (w: World) => (await w.get<SceneChanges>("changes")).body;
/** Looks, undoes the latest Turn, and says what went back and what stayed. */
async function undo(w: World, include?: string[]) {
  const now = await seen(w);
  assert.ok(now.undo.available, `${(now.undo as { reason?: string }).reason} ${w.notes}`);
  const { status, body } = await w.post<SceneUndone>("undo", { operationId: randomUUID(), turnId: now.undo.turnId, expectedTree: now.tree, ...(include ? { include } : {}) });
  assert.equal(status, 200, JSON.stringify(body)); return { ...body, offered: now.undo };
}
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
const why = (kept: SceneUndone["kept"], path: string) => kept.find(k => k.path === path)?.why ?? null;

test("a file that was there and only became visible is never deleted: no longer ignored, renamed, copied and removed, a repository inside opened up", async t => {
  const cases: Record<string, (w: World) => string> = {
    "its line taken out of .gitignore": w => { w.put(".gitignore", "*.log\n"); return ".env"; },
    "renamed": w => { renameSync(join(w.wt, ".env"), join(w.wt, "settings.txt")); return "settings.txt"; },
    "copied, then removed": w => { copyFileSync(join(w.wt, ".env"), join(w.wt, "copy.txt")); rmSync(join(w.wt, ".env")); return "copy.txt"; },
    "put in the place of a file there was a copy of": w => { renameSync(join(w.wt, ".env"), join(w.wt, "a.txt")); return "a.txt"; },
    "moved out of an ignored directory": w => { renameSync(join(w.wt, "private/notes.txt"), join(w.wt, "notes.txt")); return "notes.txt"; },
    "moved with its directory": w => { renameSync(join(w.wt, "private"), join(w.wt, "shown")); return "shown/notes.txt"; },
    "a repository inside without its .git": w => { rmSync(join(w.wt, "inner/.git"), { recursive: true }); return "inner/f"; },
    "brought in from outside": w => { renameSync(join(w.root, "..", "outside.txt"), join(w.wt, "inside.txt")); return "inside.txt"; },
  };
  for (const [name, act] of Object.entries(cases)) {
    const w = await world(t, { "a.txt": lines(5), ".gitignore": ".env\nprivate/\n*.log\n" });
    w.put(".env", "KEY=the owner's\n"); w.put("private/notes.txt", "the owner's own notes\n"); w.git("init", "-q", "inner"); w.put("inner/f", "the owner's work\n"); writeFileSync(join(w.root, "..", "outside.txt"), "the owner's, from outside\n");
    await pause(20); let path = "";
    await w.turn(() => { w.put("really-new.txt", "the agent's own file\n"); path = act(w); });
    const text = w.read(path), done = await undo(w);
    assert.equal(existsSync(join(w.wt, path)) && w.read(path), text, name); assert.equal(why(done.kept, path), "unsaved", name);
    assert.deepEqual([existsSync(join(w.wt, "really-new.txt")), done.undone.includes("really-new.txt")], [false, true], `${name}: what is surely new goes`);
  }
});

test("a file Git changes on its way in is not taken back from the changed copy", async t => {
  const strip = { "note.ipynb": "code\nOUTPUT one\n", "crlf.txt": "one\r\ntwo\r\n", "mixed.txt": "one\r\ntwo\n", "plain.txt": "one\ntwo\n", "id.c": "$Id$\n", ".gitattributes": "*.ipynb filter=strip\n*.txt text\nid.c ident\n" };
  const w = await world(t, strip); w.git("config", "filter.strip.clean", "grep -v OUTPUT"); w.git("config", "filter.strip.smudge", "cat");
  // As the owner has them: with output, with the line ends of another system, and with the number Git filled in.
  w.put("note.ipynb", "code\nOUTPUT two\n"); w.put("crlf.txt", "one\r\nmine\r\n"); w.put("mixed.txt", "one\r\nmine\n"); w.put("id.c", "$Id: 1234 $\n");
  await w.turn(() => { for (const path of ["note.ipynb", "crlf.txt", "mixed.txt", "plain.txt", "id.c"]) w.put(path, `${w.read(path)}agent\n`); });
  const now = Object.fromEntries(Object.keys(strip).map(path => [path, w.read(path)])), done = await undo(w);
  assert.equal(w.read("plain.txt"), "one\ntwo\n", "nothing is changed on the way in: it goes back"); assert.deepEqual(done.undone, ["plain.txt"]);
  for (const path of ["note.ipynb", "crlf.txt", "mixed.txt", "id.c"]) { assert.equal(w.read(path), now[path], path); assert.equal(why(done.kept, path), "unsaved", path); }
});
test("a file checked out in another form than Git keeps, untouched until the agent changes it", async t => {
  const w = await world(t, { "crlf.txt": "one\ntwo\n", "big.lfs": "pointer\n", ".gitattributes": "crlf.txt text eol=crlf\n*.lfs filter=fat\n" });
  w.git("config", "filter.fat.smudge", "echo the real content"); w.git("config", "filter.fat.clean", "echo pointer");
  rmSync(join(w.wt, "crlf.txt")); rmSync(join(w.wt, "big.lfs")); w.git("checkout", "--", ".");
  assert.deepEqual([w.read("crlf.txt"), w.read("big.lfs")], ["one\r\ntwo\r\n", "the real content\n"]);
  await w.turn(() => { w.put("crlf.txt", "agent\n"); w.put("big.lfs", "pointer\n"); w.put("new.txt", "agent\n"); });
  const done = await undo(w); assert.deepEqual(done.undone, ["new.txt"]);
  assert.deepEqual([w.read("crlf.txt"), w.read("big.lfs"), why(done.kept, "crlf.txt")], ["agent\n", "pointer\n", "unsaved"]);
});

test("somebody reading the page keeps nothing on the disk; one Turn cannot fill it either", async t => {
  const { randomBytes } = await import("node:crypto"), w = await world(t), size = (dir: string): number => existsSync(dir) ? readdirSync(dir, { withFileTypes: true, recursive: true }).filter(e => e.isFile()).reduce((n, e) => n + statSync(join(e.parentPath, e.name)).size, 0) : 0;
  await w.state.scene.warm(w.wt); await seen(w); const before = size(w.root);
  for (let i = 0; i < 6; i++) { w.put("big.bin", randomBytes(3_000_000)); for (const range of ["turn", "uncommitted", "branch"]) await w.get(`changes?range=${range}`); await w.get("tree"); await w.state.scene.uncommitted(w.wt); await w.state.scene.latestCheck(projectId, own); }
  assert.ok(size(w.root) - before < 200_000, `${size(w.root) - before} bytes more after looking`);
});

test("what the agent did goes back; what changed while it did nothing is offered apart", async t => {
  const w = await world(t, { "patched.txt": "1\n", "by-command.txt": "1\n", "mine.txt": "1\n", "gone-by-command.txt": "1\n", "sub/gone-by-me.txt": "1\n", "both.txt": "1\n", "dir/moved.txt": "1\n" });
  await w.turn(async id => {
    w.put("patched.txt", "agent\n"); w.patched(id, ["patched.txt"]); w.put("both.txt", "agent\n"); w.patched(id, ["both.txt"]);
    await pause(400); w.put("mine.txt", "owner\n"); w.put("both.txt", "agent\nowner\n"); rmSync(join(w.wt, "sub/gone-by-me.txt")); await pause(400);
    await w.command(id, () => { w.put("by-command.txt", "agent\n"); w.put("made.txt", "agent\n"); rmSync(join(w.wt, "gone-by-command.txt")); renameSync(join(w.wt, "dir"), join(w.wt, "moved")); });
  }, "startTurn", randomUUID(), true);
  const done = await undo(w), agents = ["by-command.txt", "dir/moved.txt", "gone-by-command.txt", "made.txt", "moved/moved.txt", "patched.txt"];
  assert.deepEqual(done.undone, agents); assert.deepEqual(done.offered.paths, agents, "said before it is pressed");
  assert.deepEqual(done.kept, ["both.txt", "mine.txt", "sub/gone-by-me.txt"].map(path => ({ path, why: "mixed" })));
  assert.deepEqual([w.read("mine.txt"), w.read("both.txt"), w.read("patched.txt")], ["owner\n", "agent\nowner\n", "1\n"]);
  const w2 = await world(t); await w2.turn(() => { w2.put("a.txt", "outside of any command\n"); }, "startTurn", randomUUID(), true);
  assert.deepEqual((await undo(w2, ["a.txt"])).undone, ["a.txt"], "named by the owner, it goes back too");
});
test("a patch in a command that runs on: the end of the command does not make the agent's what the owner wrote meanwhile", async t => {
  const w = await world(t, { "page.css": "1\n", "other.css": "1\n" });
  await w.turn(async id => {
    const item = { id: "serve", type: "commandExecution", command: `apply_patch <<'E'\n*** Begin Patch\n*** Update File: page.css\n@@\n-1\n+agent\n*** Update File: other.css\n@@\n-1\n+agent\n*** End Patch\nE\nnpm run dev`, cwd: w.wt };
    w.said("item/started", id, item, own); w.report(id, "serve", "tool", "running"); w.put("page.css", "agent\n"); w.put("other.css", "agent\n"); await pause(400);
    w.report(id, "words", "message", "running"); await pause(400); w.put("page.css", "agent\nowner\n"); await pause(400);
    w.said("item/completed", id, { ...item, status: "failed", exitCode: 143, aggregatedOutput: "Success. Updated the following files:\nM page.css\nM other.css\n" }, own); w.report(id, "serve", "tool", "completed");
  }, "startTurn", randomUUID(), true);
  const done = await undo(w); assert.deepEqual([done.undone, done.kept], [["other.css"], [{ path: "page.css", why: "mixed" }]]); assert.equal(w.read("page.css"), "agent\nowner\n");
});
test("a command left running in the background does not make everything after it the agent's", async t => {
  const w = await world(t, { "during.txt": "1\n", "after.txt": "1\n", "next.txt": "1\n", "late.txt": "1\n" });
  await w.turn(async id => {
    w.report(id, "server", "tool", "running"); w.put("during.txt", "while it was waited for\n"); await pause(1_300);
    w.report(id, "words", "message", "running"); await pause(400); w.put("after.txt", "owner\n"); await pause(400);
    await w.command(id, () => w.put("next.txt", "agent\n")); await pause(400); w.put("late.txt", "owner\n");
  }, "startTurn", randomUUID(), true);
  assert.equal(await settledReason(w), "available"); // The step was never told to be over: at first it is not known what it left.
  const { undo: offer } = await seen(w); assert.ok(offer.available); assert.deepEqual([offer.paths, offer.kept.map(k => k.path)], [["during.txt", "next.txt"], ["after.txt", "late.txt"]]);
});

test("what may be done with a file is as it was: a private one stays private", async t => {
  const w = await world(t, { "a.txt": "1\n" }), mode = (path: string) => (statSync(join(w.wt, path)).mode & 0o777).toString(8);
  for (const [path, bits] of [["private.key", 0o600], ["tool.sh", 0o700], ["gone.key", 0o600], ["shared.txt", 0o664], ["later.key", 0o600]] as const) { w.put(path, "owner\n"); chmodSync(join(w.wt, path), bits); }
  await w.turn(() => { for (const path of ["private.key", "tool.sh", "shared.txt", "later.key"]) { rmSync(join(w.wt, path)); w.put(path, "agent\n"); } rmSync(join(w.wt, "gone.key")); w.put("made.key", "agent\n"); chmodSync(join(w.wt, "made.key"), 0o600); });
  chmodSync(join(w.wt, "later.key"), 0o640);
  const done = await undo(w); assert.deepEqual(["private.key", "tool.sh", "gone.key", "shared.txt", "later.key"].map(mode), ["600", "700", "600", "664", "640"]);
  const back = await w.post(`undo/${done.undoId}/restore`, { operationId: randomUUID(), expectedTree: (await seen(w)).tree }); assert.equal(back.status, 200); assert.equal(mode("made.key"), "600");
});

test("two edits of the same place are never written together, whatever the repository says about merging", async t => {
  const w = await world(t, { "CHANGES.md": lines(5), "own.md": lines(5), ".gitattributes": "CHANGES.md merge=union\nown.md merge=mine\n" }), ran = join(w.root, "..", "ran");
  w.git("config", "merge.mine.driver", `touch '${ran}'`);
  await w.turn(() => { for (const path of ["CHANGES.md", "own.md"]) w.put(path, w.read(path).replace("line 3", "agent")); w.put("other.md", "agent\n"); });
  for (const path of ["CHANGES.md", "own.md"]) w.put(path, w.read(path).replace("agent", "owner, after it"));
  const now = [w.read("CHANGES.md"), w.read("own.md")], done = await undo(w);
  assert.deepEqual([w.read("CHANGES.md"), w.read("own.md")], now); assert.deepEqual(done.kept, ["CHANGES.md", "own.md"].map(path => ({ path, why: "later" }))); assert.equal(existsSync(ran), false, "a program the repository names is not run");
});

/** The service stops in the middle of an undo, after `files` files; another one takes over. */
async function cutOff(w: World, files: number) {
  const now = await seen(w); assert.ok(now.undo.available);
  const places = (w.state.scene as unknown as { places: Map<string, { shadow: Shadow; journal: UndoJournal }> }).places, place = places.get(w.wt)!;
  let left = files; place.journal = new UndoJournal(place.shadow, { beforeSwap: async () => { if (left-- === 0) await new Promise(() => undefined); } });
  void w.post("undo", { operationId: randomUUID(), turnId: now.undo.turnId, expectedTree: now.tree });
  for (let i = 0; i < 100 && left >= 0; i++) await pause(30);
  assert.equal(left, -1); w.restart(); for (let i = 0; w.lock.isBusy(projectId, own) && i < 1; i++) w.freed();
}
test("no Turn starts before an undo that was cut off is finished, and one file that takes no writing does not stop the Session for ever", async t => {
  const w = await world(t, { "one.txt": "1\n", "sub/two.txt": "2\n", "three.txt": "3\n" }), files = ["one.txt", "sub/two.txt", "three.txt"], texts = () => files.map(w.read);
  await w.turn(() => { for (const path of files) w.put(path, "agent\n"); }); await cutOff(w, 1);
  assert.equal(texts().filter(text => text === "agent\n").length, 2, "half done");
  let begun: string[] = []; w.state.engine.work = () => { begun = texts(); }; const { id } = await w.engine().startTurn(w.binding(), "words", randomUUID()); w.state.scene.onTurn(projectId, own, id, false);
  assert.deepEqual(begun, ["1\n", "2\n", "3\n"], "whole before the engine is asked");
  // One of them cannot be written.
  await w.turn(() => { for (const path of files) w.put(path, "agent\n"); }); await cutOff(w, 0); chmodSync(join(w.wt, "sub"), 0o500);
  try {
    const start = () => w.engine().startTurn(w.binding(), "words", randomUUID()); w.state.engine.calls = [];
    await assert.rejects(start(), (error: unknown) => error instanceof RuntimeLocalBusyError && /撤销还没收完/.test(error.message)); assert.equal(w.state.engine.calls.length, 0, "nothing was sent");
    const { undo: said } = await seen(w); assert.match((said as { reason: string }).reason, /上一次撤销还没收完（写不进 sub\/two.txt）/);
    await assert.rejects(start());
    // Half a minute later it is given up: that file stays as it is, whole, and the Session works again.
    const { places } = w.state.scene as unknown as { places: Map<string, { stuck: { since: number } }> }; places.get(w.wt)!.stuck.since -= 60_000;
    w.state.engine.work = () => { begun = texts(); }; await start(); assert.deepEqual(begun, ["1\n", "agent\n", "3\n"]);
  } finally { chmodSync(join(w.wt, "sub"), 0o700); }
});
test("what an undo took away can be taken back after a restart and after other Turns, for 7 days", async t => {
  let ahead = 0; const w = await world(t, undefined, { now: () => new Date(Date.now() - ahead).toISOString() });
  ahead = 8 * 24 * 60 * 60_000; await w.turn(() => w.put("old.txt", "agent, 8 days ago\n")); const old = await undo(w);
  ahead = 0; await w.turn(() => w.put("a.txt", "agent\n")); const { undoId } = await undo(w); w.restart();
  const { undo: offer } = await seen(w); assert.deepEqual(!offer.available && [offer.restore?.undoId, offer.restore?.files], [undoId, 1]);
  await w.turn(() => w.put("b.txt", "the next Turn\n")); await w.state.scene.sweep();
  const back = async (of: string) => w.post<{ restored: string[] }>(`undo/${of}/restore`, { operationId: randomUUID(), expectedTree: (await seen(w)).tree });
  assert.deepEqual((await back(undoId)).body.restored, ["a.txt"]); assert.equal(w.read("a.txt"), "agent\n"); assert.match((await back(old.undoId)).body.message!, /7 天/);
});
test("nobody has looked: nothing is told, whatever happens in the Session", async t => {
  const w = await world(t), heard: unknown[] = []; w.state.scene.subscribe(event => heard.push(event));
  await w.turn(async id => { w.put("a.txt", "agent\n"); w.state.scene.onCommand(projectId, own, "npm test", 0); w.patched(id, ["a.txt"]); }); await pause(400); assert.deepEqual(heard, []);
  await seen(w); await w.turn(() => w.put("b.txt", "agent\n")); assert.ok(heard.length > 0);
});
/** An engine as a process of its own, as it is in the service: the agent's commands are its children, not this program's. */
async function hands(t: TestContext) {
  const engine = spawn(process.execPath, ["-e", `const { spawn } = require("child_process"), all = new Set();
    process.on("message", ({ args, cwd }) => { const child = spawn(args[0], args.slice(1), { cwd, stdio: "ignore", detached: true }); all.add(child); process.send(child.pid);
      // Nobody is left in its group either: from now on that number may be somebody else's group.
      child.on("exit", () => { try { process.kill(-child.pid, 0); } catch (error) { if (error.code === "ESRCH") all.delete(child); } }); });
    // One that ended and whose id is in use again: that is somebody else. While anybody is left in its group, the id is not given out.
    const another = child => { if (child.exitCode === null && child.signalCode === null) return false; try { process.kill(child.pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };
    process.on("disconnect", () => { for (const child of all) if (!another(child)) try { process.kill(-child.pid, "SIGKILL"); } catch {} process.exit(); })`], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(async () => { const over = once(engine, "exit"); engine.disconnect(); await over; });
  const start = async (cwd: string, ...args: string[]): Promise<number> => { const answer = once(engine, "message"); engine.send({ args, cwd }); return (await answer)[0] as number; };
  return { start, run: (cwd: string, program: string) => start(cwd, process.execPath, "-e", program),
    stop: async (pid: number) => { process.kill(pid, "SIGKILL"); for (;;) { try { process.kill(pid, 0); } catch { return; } await pause(5); } } };
}
const idle = "setInterval(() => {}, 1000)", writes = "let n = 0; setInterval(() => require('fs').writeFileSync('ticks.txt', ++n + '\\n'), 50)";
const reasonOf = async (w: World) => { const { undo: offer } = await seen(w); return offer.available ? "available" : offer.reason; };
/** As a page does it: while it is not clear, it reads again when it is told to, and not before. */
const settledReason = async (w: World) => {
  let told!: () => void, next = new Promise<void>(done => { told = done; }); const stop = w.state.scene.subscribe(event => { if (event.what.includes("changes")) told(); });
  try {
    for (;;) {
      const reason = await reasonOf(w); if (!UNCLEAR.test(reason)) return reason;
      await Promise.race([next, pause(20_000).then(() => { throw new Error("not clear, and nobody is told to look again"); })]); next = new Promise<void>(done => { told = done; });
    }
  } finally { stop(); }
};
const UNCLEAR = /^没看清它开的命令停没停，先不给撤销，过一会儿再看$/;

test("a command that goes on after the Turn was stopped: nothing is undone under its hands; a service is said and does not stop it", async t => {
  const w = await world(t, { "ticks.txt": "0\n", "a.txt": "1\n" }), agent = await hands(t);
  // Begun while no tool of the agent's ran: a helper of the engine's, for one.
  await agent.run(w.wt, idle); await pause(3_200);
  let watch = 0;
  await w.turn(async id => { w.put("a.txt", "agent\n"); w.report(id, "watch", "tool", "running"); watch = await agent.run(w.wt, writes); w.report(id, "elsewhere", "tool", "running"); await agent.run(w.main, idle); await pause(400); }, "startTurn", randomUUID(), true);
  const now = await seen(w), reason = (now.undo as { reason: string }).reason; assert.equal(now.undo.available, false);
  assert.match(reason, new RegExp(`^它开的命令还在跑：node（进程 ${watch}）。停掉以后才能撤销`)); assert.ok(now.files.some(f => f.path === "ticks.txt"), "what it changed is shown all the same");
  const refused = await w.post("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: now.tree }); assert.equal(refused.status, 409); assert.equal(w.read("a.txt"), "agent\n");
  w.restart(); assert.equal(await reasonOf(w), reason, "also after a restart");
  // One Turn later nothing else is left to undo, or something is; the command of the Turn before is still said, also after a restart.
  await w.turn(async id => { await w.command(id, () => w.put("ticks.txt", "agent\n")); await pause(200); }, "startTurn", randomUUID(), true); await pause(200);
  assert.equal(await reasonOf(w), reason, "all it changed was written over again");
  await w.turn(async id => { await w.command(id, () => w.put("a.txt", "agent again\n")); }, "startTurn", randomUUID(), true);
  w.restart(); assert.equal(await reasonOf(w), reason, "a command of an earlier Turn");
  await agent.stop(watch); const { undo: offer } = await seen(w); assert.deepEqual(offer.available && [offer.paths, offer.running], [["a.txt"], []]); assert.deepEqual((await undo(w)).undone, ["a.txt"]); assert.equal(w.read("a.txt"), "agent\n");
  const w2 = await world(t); await w2.turn(async id => { await w2.command(id, async () => { w2.put("a.txt", "agent\n"); await agent.start(w2.wt, "/bin/sh", "-c", `"${process.execPath}" -e "require('http').createServer().listen(0, '127.0.0.1')" & wait`); await pause(500); }); }, "startTurn", randomUUID(), true);
  const { undo: beside } = await seen(w2); assert.ok(beside.available, (beside as { reason?: string }).reason); assert.deepEqual([beside.running.length, beside.running[0]?.name], [1, "node"]); assert.deepEqual((await undo(w2)).undone, ["a.txt"]);
  assert.deepEqual(Object.keys((beside.available && beside.running[0]) || {}).sort(), ["name", "pid", "port", "since"], "the other processes of the command stay in the service");
});
test("a command whose step is told late is recognised all the same", async t => {
  const w = await world(t, { "ticks.txt": "0\n", "a.txt": "1\n" }), agent = await hands(t); let watch = 0;
  await w.turn(async id => { w.put("a.txt", "agent\n");
    // The system's list knows whole seconds only: begun at the end of one, told in the middle of the next.
    await pause(1_000 - Date.now() % 1_000 + 900); watch = await agent.run(w.wt, writes); await pause(500); w.report(id, "watch", "tool", "running"); }, "startTurn", randomUUID(), true);
  assert.match(await reasonOf(w), new RegExp(`^它开的命令还在跑：node（进程 ${watch}）`));
});
test("when a process began is known to a fraction of a second where the system tells it, and never put after the truth", async t => {
  const agent = await hands(t), w = await world(t), errors: number[] = [];
  for (let i = 0; i < 6; i++) { const pid = await agent.run(w.wt, idle), at = Date.now(), all = await listProcesses(); errors.push(Date.parse(all.get(pid)!.since) - at); await pause(170); }
  t.diagnostic(`${process.platform}: begun ${errors.join(", ")} ms from when it was started`);
  for (const error of errors) assert.ok(error < 30 && error > (process.platform === "linux" ? -300 : -1_300), String(errors));
});
test("what runs cannot be told: no undo until it can, and the page hears when to look again", async t => {
  const w = await world(t, { "ticks.txt": "0\n", "a.txt": "1\n" }), agent = await hands(t), { ps, lsof } = tools; t.after(() => Object.assign(tools, { ps, lsof }));
  const fake = (name: string, body: string) => { const path = join(w.root, "..", name); writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return path; };
  let watch = 0; await w.turn(async id => { w.put("a.txt", "agent\n"); w.report(id, "watch", "tool", "running"); watch = await agent.run(w.wt, writes); await pause(200); }, "startTurn", randomUUID(), true);
  const runs = new RegExp(`^它开的命令还在跑：node（进程 ${watch}）`); assert.match(await reasonOf(w), runs);
  for (const [name, body] of [["ends with an error and says nothing", "exit 1"], ["is killed", "kill -9 $$"], ["gives half of its list", `${ps} "$@" | head -4`], ["fails", "echo no >&2; exit 2"]] as const) {
    tools.ps = fake("ps", body); assert.match(await reasonOf(w), UNCLEAR, `ps ${name}`); const now = await seen(w);
    const refused = await w.post("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: now.tree }); assert.equal(refused.status, 409, name); assert.equal(w.read("a.txt"), "agent\n"); }
  tools.ps = ps; assert.match(await reasonOf(w), runs);
  if (process.platform === "darwin") { for (const body of ["exit 1", "exit 2"]) { tools.lsof = fake("lsof", body); assert.match(await reasonOf(w), UNCLEAR, `lsof ${body}`); } tools.lsof = lsof; }
  await agent.stop(watch); assert.equal(await settledReason(w), "available");
  tools.ps = fake("ps", "exit 1"); assert.match(await reasonOf(w), UNCLEAR); const again = settledReason(w); tools.ps = ps; assert.equal(await again, "available");
});
test("stopped just as a command was begun: no undo before it had the time to show", async t => {
  const w = await world(t, { "ticks.txt": "0\n", "a.txt": "1\n" }), agent = await hands(t);
  await w.turn(id => { w.put("a.txt", "agent\n"); w.report(id, "watch", "tool", "running"); }, "startTurn", randomUUID(), true);
  assert.match(await reasonOf(w), UNCLEAR); const watch = await agent.run(w.wt, writes); assert.match(await reasonOf(w), new RegExp(`^它开的命令还在跑：node（进程 ${watch}）`));
  await agent.stop(watch); assert.equal(await settledReason(w), "available");
});
test("a program of the system's that nobody may ask where it is at work does not keep the undo away for good", async t => {
  const w = await world(t, { "a.txt": "1\n" }), agent = await hands(t), { lsof } = tools; t.after(() => { tools.lsof = lsof; });
  // Linux tells nobody about a program that cannot be read, as it does about those with more rights. Elsewhere lsof is made to leave it out.
  // Its copy keeps its name: where one program is all of coreutils (Ubuntu since 25.10), it goes by that.
  const mac = process.platform === "darwin", program = mac ? "/bin/sleep" : join(w.root, "..", "sleep"), number = join(w.root, "..", "number"); if (!mac) { copyFileSync("/bin/sleep", program); chmodSync(program, 0o111); }
  let pid = 0; t.after(() => { if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
  await w.turn(async id => { await w.command(id, async () => { w.put("a.txt", "agent\n"); await agent.start(w.wt, "/bin/sh", "-c", `"${program}" 600 > /dev/null 2>&1 & echo $! > "${number}"`); await pause(500); }); }, "startTurn", randomUUID(), true);
  pid = Number(readFileSync(number, "utf8")); process.kill(pid, 0); if (!mac && process.getuid!() !== 0) assert.throws(() => readlinkSync(`/proc/${pid}/cwd`), { code: "EACCES" });
  if (mac) { const path = join(w.root, "..", "lsof"); writeFileSync(path, `#!/bin/sh\n${lsof} "$@" | /usr/bin/awk '/^p/ { out = $0 == "p${pid}" } !out'\n`, { mode: 0o755 }); tools.lsof = path; }
  assert.equal(await reasonOf(w), "available");
});
test("a program that ends while it is looked at has stopped; one of the engine's that keeps silent is named in the notes", { skip: process.platform !== "darwin" }, async t => {
  const w = await world(t, { "a.txt": "1\n" }), agent = await hands(t), { lsof } = tools; t.after(() => { tools.lsof = lsof; }); let pid = 0;
  const silent = (more: string) => { const path = join(w.root, "..", "lsof"); writeFileSync(path, `#!/bin/sh\n${more}\n${lsof} "$@" | /usr/bin/awk '/^p/ { out = $0 == "p${pid}" } !out'\n`, { mode: 0o755 }); tools.lsof = path; };
  await w.turn(async id => { await w.command(id, async () => { w.put("a.txt", "agent\n"); pid = await agent.run(w.wt, idle); await pause(300); }); }, "startTurn", randomUUID(), true);
  silent(""); assert.match(await reasonOf(w), UNCLEAR); assert.match(w.notes.join("\n"), new RegExp(`where it is at work: node \\(${pid}, child of \\d+\\)`));
  // Not told the first two times, and gone the third.
  silent(`echo x >> "$0.count"; [ "$(wc -l < "$0.count")" -lt 3 ] || kill -9 ${pid} 2>/dev/null`); assert.equal(await reasonOf(w), "available");
});
test("the engine itself is not one of its commands, also when it was started again while a step was open", async t => {
  const w = await world(t, { "a.txt": "1\n" }); let engine!: ChildProcess; t.after(() => { engine.kill("SIGKILL"); });
  await w.turn(async id => { await w.command(id, async () => { w.put("a.txt", "agent\n"); engine = spawn(process.execPath, ["-e", idle], { cwd: w.wt, stdio: "ignore" }); await pause(300); }); }, "startTurn", randomUUID(), true);
  assert.equal(await reasonOf(w), "available");
});

test("a directory made a link to another place: what was in it counts as gone, everything stays readable, and an undo puts it back", async t => {
  const ways: Record<string, (w: World) => void> = {
    "one file less behind it": w => { mkdirSync(join(w.root, "..", "far")); writeFileSync(join(w.root, "..", "far/x.txt"), "far x\n"); },
    "all the same behind it": w => cpSync(join(w.wt, "d"), join(w.root, "..", "far"), { recursive: true, preserveTimestamps: true }),
    "nothing behind it": () => {},
  };
  for (const [name, make] of Object.entries(ways)) for (const ignore of ["", "/d\n"]) {
    const w = await world(t, { "a.txt": "1\n", "d/x.txt": "x\n", "d/deep/y.txt": "y\n", ".gitignore": "*.log\n" }), far = join(w.root, "..", "far"), says = `${name}, ${ignore ? "ignored" : "seen"}`; make(w);
    const behind = existsSync(far) ? readdirSync(far, { recursive: true }).length : 0;
    await w.turn(() => { rmSync(join(w.wt, "d"), { recursive: true }); symlinkSync(far, join(w.wt, "d")); w.put("a.txt", "agent\n"); if (ignore) w.put(".gitignore", `*.log\n${ignore}`); });
    for (const range of ["turn", "uncommitted"]) { const { status, body } = await w.get<SceneChanges>(`changes?range=${range}`); assert.equal(status, 200, `${says}: ${JSON.stringify(body)}`);
      assert.deepEqual(body.files.filter(f => f.path.startsWith("d")).map(f => `${f.change} ${f.path}`).sort(), [...ignore ? [] : ["add d"], "delete d/deep/y.txt", "delete d/x.txt"], says); }
    assert.equal((await w.get("tree")).status, 200, says); w.restart(); assert.equal((await w.get("changes")).status, 200, says);
    const done = await undo(w); assert.equal(w.read("a.txt"), "1\n", says); assert.equal(existsSync(far) ? readdirSync(far, { recursive: true }).length : 0, behind, `${says}: nothing is touched behind the link`);
    // An ignored link is in no copy, so it stays, and what was there cannot come back in its place.
    if (ignore) { assert.ok(lstatSync(join(w.wt, "d")).isSymbolicLink(), says); assert.deepEqual(done.undone, [".gitignore", "a.txt"], says); continue; }
    assert.deepEqual([w.read("d/x.txt"), w.read("d/deep/y.txt"), lstatSync(join(w.wt, "d")).isDirectory()], ["x\n", "y\n", true], says);
    const back = await w.post("undo/" + done.undoId + "/restore", { operationId: randomUUID(), expectedTree: done.tree }); assert.equal(back.status, 200, JSON.stringify(back.body)); assert.equal(readlinkSync(join(w.wt, "d")), far, says);
    w.git("add", "-A"); w.git("commit", "-qm", "with a link"); assert.equal((await w.get("changes?range=uncommitted")).status, 200, says);
    await w.turn(() => w.put("a.txt", "again\n")); assert.deepEqual((await undo(w)).undone, ["a.txt"], says);
  }
});
test("a copy put away behind a link of the same name is still the only one", async t => {
  const w = await world(t, { "a.txt": "1\n", ".gitignore": "d/\n" }); w.put("d/key", "the owner's\n"); w.put("d/other", "the owner's as well\n");
  await w.turn(() => { cpSync(join(w.wt, "d"), join(w.wt, "moved"), { recursive: true }); rmSync(join(w.wt, "d"), { recursive: true }); symlinkSync("moved", join(w.wt, "d")); w.put("d/other", "changed through the link\n"); w.put("a.txt", "agent\n"); });
  const done = await undo(w); assert.deepEqual([w.read("moved/key"), w.read("d/key")], ["the owner's\n", "the owner's\n"], "and is still found where it was");
  assert.equal(w.read("d/other"), "changed through the link\n");
  assert.deepEqual([why(done.kept, "moved/key"), why(done.kept, "d"), done.undone], ["unsaved", "unsaved", ["a.txt"]]);
});
test("one path that cannot be read is said by name; all others are shown and undone", async t => {
  const w = await world(t, { "a.txt": "1\n", "bad.x": "1\n" }); w.put(".gitattributes", "*.x working-tree-encoding=UTF-16\n");
  await w.turn(() => { w.put("a.txt", "agent\n"); w.put("bad.x", "agent\n"); w.put("new.x", "agent\n"); for (let i = 0; i < 40; i++) w.put(`many/${i}.txt`, `${i}\n`); });
  const { status, body } = await w.get<SceneChanges>("changes"); assert.equal(status, 200, JSON.stringify(body)); assert.deepEqual(body.unread, ["bad.x", "new.x"]); assert.equal(body.files.length, 41);
  assert.equal((await w.get("tree")).status, 200); assert.deepEqual(w.notes, []);
  const done = await undo(w); assert.equal(done.undone.length, 41); assert.deepEqual([why(done.kept, "bad.x"), why(done.kept, "new.x"), w.read("bad.x"), w.read("new.x")], ["unsaved", "unsaved", "agent\n", "agent\n"]);
});
test("a directory nobody may enter: what is in it is not read, not gone", { skip: process.getuid?.() === 0 }, async t => {
  const w = await world(t, { "a.txt": "1\n", "d/x": "x\n" });
  await w.turn(() => { w.put("a.txt", "agent\n"); chmodSync(join(w.wt, "d"), 0); });
  const { body } = await w.get<SceneChanges>("changes"); assert.deepEqual([body.files.map(f => f.path), body.unread], [["a.txt"], ["d/x"]]);
  const inside = await w.get("tree?path=d"); assert.deepEqual([inside.status, inside.body.message], [403, "没有权限读这个目录"]);
  const done = await undo(w); assert.deepEqual([done.undone, why(done.kept, "d/x")], [["a.txt"], "unsaved"]); chmodSync(join(w.wt, "d"), 0o755); assert.equal(w.read("d/x"), "x\n");
});
test("a filter that fails, though it is required, keeps nothing from being shown: its files are taken as they are", async t => {
  const w = await world(t, { "a.txt": "1\n", "bad.x": "1\n", "worse.x": "1\n", ".gitattributes": "*.x filter=broken\n" }); w.git("config", "filter.broken.clean", "exit 3"); w.git("config", "filter.broken.required", "true");
  await w.turn(() => { w.put("a.txt", "agent\n"); w.put("bad.x", "agent\n"); w.put("new.x", "agent\n"); });
  const { status, body } = await w.get<SceneChanges>("changes"); assert.equal(status, 200, JSON.stringify(body)); assert.deepEqual([body.unread, body.files.map(f => f.path)], [undefined, ["a.txt", "bad.x", "new.x"]]);
  assert.deepEqual((await undo(w)).undone, ["a.txt", "bad.x", "new.x"]); assert.deepEqual([w.read("bad.x"), w.notes], ["1\n", []]);
});
test("when the names could not all be listed, nothing the Turn left behind is written over or deleted", async t => {
  const w = await world(t, { "a.txt": lines(5), "b.txt": "b\n", "gone.txt": "gone\n", ".gitignore": ".env\n" }); w.put(".env", "KEY=the owner's\n");
  const list = Shadow.prototype.list; Shadow.prototype.list = async () => ({ list: null }); t.after(() => { Shadow.prototype.list = list; });
  await w.turn(() => { renameSync(join(w.wt, ".env"), join(w.wt, "a.txt")); w.put("b.txt", "agent\n"); w.put("new.txt", "agent\n"); rmSync(join(w.wt, "gone.txt")); });
  const done = await undo(w); assert.equal(w.read("a.txt"), "KEY=the owner's\n"); assert.deepEqual(done.undone, ["gone.txt"]);
  assert.deepEqual(["a.txt", "b.txt", "new.txt"].map(path => why(done.kept, path)), ["unsaved", "unsaved", "unsaved"]);
});
test("a file Git was told to look away from has no copy: renamed, copied or put over another one, it stays", async t => {
  for (const flag of ["--skip-worktree", "--assume-unchanged"]) for (const [name, path, act] of [
    ["renamed", "moved.txt", w => renameSync(join(w.wt, "local.cfg"), join(w.wt, "moved.txt"))],
    ["copied and removed", "copy.txt", w => { copyFileSync(join(w.wt, "local.cfg"), join(w.wt, "copy.txt")); rmSync(join(w.wt, "local.cfg")); }],
    ["over another one", "a.txt", w => renameSync(join(w.wt, "local.cfg"), join(w.wt, "a.txt"))],
    ["a directory in its place", "moved.txt", w => { renameSync(join(w.wt, "local.cfg"), join(w.wt, "moved.txt")); w.put("local.cfg/x", "agent\n"); }],
  ] as Array<[string, string, (w: World) => void]>) {
    const w = await world(t, { "a.txt": "1\n", "local.cfg": "default\n" }), says = `${flag}, ${name}`; w.git("update-index", flag, "local.cfg"); w.put("local.cfg", "the owner's own\n");
    await w.turn(() => { act(w); w.put("new.txt", "agent\n"); });
    const done = await undo(w); assert.equal(w.read(path), "the owner's own\n", says); assert.equal(why(done.kept, path), "unsaved", says); assert.ok(done.undone.includes("new.txt"), says);
  }
});
test("a terminal in an editor the owner opened from the Dock while the agent worked is not a command of the agent's", { skip: process.platform !== "darwin" }, async t => {
  const w = await world(t), app = join(w.root, "..", "Some Editor.app/Contents/MacOS/Some Editor"), pids = join(w.root, "..", "pids"); mkdirSync(join(app, ".."), { recursive: true }); symlinkSync(process.execPath, app);
  const both = () => existsSync(pids) ? w.read("../pids").trim().split("\n").map(Number) : [];
  const note = `require('fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')`, stays = `${note}; ${idle}`;
  // As the Dock does it: the system is its parent, and the editor starts the terminal in the working tree.
  try { await w.turn(async () => { w.put("a.txt", "agent\n");
    spawn("/bin/sh", ["-c", '"$0" -e "$1" "$2" "$3" &', app, `${note}; require('child_process').spawn(process.argv[1], ['-e', process.argv[2]], { cwd: ${JSON.stringify(w.wt)}, stdio: 'ignore', detached: true }); setInterval(() => {}, 1000)`, process.execPath, stays], { cwd: "/", stdio: "ignore" });
    for (let i = 0; i < 80 && both().length < 2; i++) await pause(50); await pause(200); });
  assert.equal(both().length, 2, "both run"); assert.deepEqual((await undo(w)).undone, ["a.txt"]);
  } finally { for (const pid of both()) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
});

test("what the owner takes off the list stays as it is, is still shown, and is no part of taking the undo back", async t => {
  const w = await world(t, { "a.txt": lines(9), "b.txt": "b\n", "gone.txt": "gone\n" });
  await w.turn(() => { w.put("a.txt", `${lines(9)}agent\n`); w.put("b.txt", "agent\n"); w.put("new.txt", "agent\n"); rmSync(join(w.wt, "gone.txt")); }); w.put("mine.txt", "mine\n");
  const now = await seen(w), ask = (exclude: string[], more: object = {}) => w.post<SceneUndone>("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: now.tree, exclude, ...more });
  assert.ok(now.undo.available); assert.equal(now.undo.moved, undefined);
  for (const [exclude, more, words] of [[["mine.txt"], {}, /不在会退的那几个里/], [["b.txt", "nothing.txt"], {}, /不在会退的那几个里/], [now.undo.paths, {}, /全勾掉了/], [["b.txt"], { include: ["b.txt"] }, /不在分不清的那几个里|不能又要退又要留/]] as const) {
    const { status, body } = await ask([...exclude], more); assert.equal(status, 409, String(exclude)); assert.match(body.message!, words); assert.equal(w.read("a.txt"), `${lines(9)}agent\n`); }
  const operationId = randomUUID(), { status, body } = await ask(["b.txt", "gone.txt"], { operationId }); assert.equal(status, 200, JSON.stringify(body)); assert.deepEqual([body.undone, body.kept, body.excluded], [["a.txt", "new.txt"], [], ["b.txt", "gone.txt"]]);
  assert.deepEqual([w.read("a.txt"), w.read("b.txt"), existsSync(join(w.wt, "new.txt")), existsSync(join(w.wt, "gone.txt")), w.read("mine.txt")], [lines(9), "agent\n", false, false, "mine\n"]);
  assert.deepEqual((await ask(["b.txt", "gone.txt"], { operationId })).body, body, "asked again with the same number: the same answer");
  const after = await seen(w); assert.deepEqual(after.files.map(f => `${f.change} ${f.path}`), ["update b.txt", "delete gone.txt"]); assert.equal((after.undo as { restore: { files: number } }).restore.files, 2);
  w.put("b.txt", "changed since\n"); const back = await w.post<{ restored: string[] }>(`undo/${body.undoId}/restore`, { operationId: randomUUID(), expectedTree: (await seen(w)).tree });
  assert.deepEqual([back.status, back.body.restored, w.read("a.txt"), w.read("b.txt"), existsSync(join(w.wt, "gone.txt"))], [200, ["a.txt", "new.txt"], `${lines(9)}agent\n`, "changed since\n", false]);
});
test("a file that got another name goes back whole or not at all, whichever of its names is taken off the list", async t => {
  const ways: Record<string, (w: World) => void> = { "only renamed": w => renameSync(join(w.wt, "old.txt"), join(w.wt, "to/new.txt")), "renamed and rewritten": w => { renameSync(join(w.wt, "old.txt"), join(w.wt, "to/new.txt")); w.put("to/new.txt", "all of it is new\n"); },
    "written again under the other name": w => { w.put("to/new.txt", `${w.read("old.txt")}more\n`); rmSync(join(w.wt, "old.txt")); } };
  for (const [name, act] of Object.entries(ways)) for (const off of ["old.txt", "to/new.txt"]) {
    const w = await world(t, { "old.txt": lines(20), "a.txt": "1\n", "to/x": "x\n" }), says = `${name}, ${off} taken off`; await w.turn(() => { act(w); w.put("a.txt", "agent\n"); });
    const now = await seen(w), text = w.read("to/new.txt"); assert.ok(now.undo.available); assert.deepEqual(now.undo.moved, [{ from: "old.txt", to: "to/new.txt" }], says);
    const { status, body } = await w.post<SceneUndone>("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: now.tree, exclude: [off] }); assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual([body.undone, body.excluded, w.read("to/new.txt"), existsSync(join(w.wt, "old.txt"))], [["a.txt"], ["old.txt", "to/new.txt"], text, false], says);
  }
  const w = await world(t, { "old.txt": lines(20), "a.txt": "1\n" }); await w.turn(() => { renameSync(join(w.wt, "old.txt"), join(w.wt, "new.txt")); });
  const now = await seen(w), only = await w.post("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: now.tree, exclude: ["new.txt"] }); assert.equal(only.status, 409); assert.match(only.body.message!, /全勾掉了/);
  assert.deepEqual((await undo(w)).undone, ["new.txt", "old.txt"]); assert.equal(w.read("old.txt"), lines(20));
});

/** An engine that starts what it is told to with pipes, as Codex does (Node would use sockets). `helper`: both ends of its talk are in the engine's hands; `command`: nothing to read. */
const engineWithPipes = `use strict; $| = 1; my @kept; while (my $line = <STDIN>) { chomp $line; my ($kind, @run) = split /\\t/, $line;
  pipe(my $in, my $say); pipe(my $hear, my $out); my $pid = fork;
  if (!$pid) { if ($kind eq "helper") { open(STDIN, "<&", $in); } else { open(STDIN, "<", "/dev/null"); } open(STDOUT, ">&", $out); close $_ for $in, $say, $hear, $out; exec @run; }
  close $in; close $out; push @kept, $say, $hear; print "$pid\\n"; }`;
test("a helper the engine talks with is not one of the agent's commands, also when it was started while a step was open", async t => {
  const w = await world(t, { "a.txt": "1\n", "b.txt": "1\n" }), engine = spawn("perl", ["-e", engineWithPipes], { cwd: w.wt, stdio: ["pipe", "pipe", "inherit"] }), pids: number[] = [];
  t.after(() => { for (const pid of [...pids, engine.pid!]) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
  const start = async (kind: "helper" | "command", ...run: string[]) => { engine.stdin.write(`${[kind, ...run].join("\t")}\n`); const pid = Number(String((await once(engine.stdout, "data"))[0])); pids.push(pid); return pid; };
  // The second is started by a program in between, which hands its own ends on (npx does), the third has something of its own at work.
  const between = `const c = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(idle)}], { stdio: "inherit" }); process.on("SIGTERM", () => c.kill()); process.stdin.on("end", () => c.kill())`, beside = between.replace('"inherit"', '"ignore"');
  const children = () => { for (const pid of [...pids]) for (const child of execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).split("\n").map(line => line.trim().split(/\s+/).map(Number))) if (child[1] === pid && !pids.includes(child[0]!)) pids.push(child[0]!); };
  await w.turn(async id => { await w.command(id, async () => { w.put("a.txt", "agent\n"); for (const script of [idle, between, beside]) await start("helper", process.execPath, "-e", script); await pause(500); children(); }); }, "startTurn", randomUUID(), true);
  assert.equal(pids.length, 5); assert.equal(await reasonOf(w), "available");
  // One without anything to read is a command, whoever else is there.
  let command = 0; await w.turn(async id => { await w.command(id, async () => { w.put("b.txt", "agent\n"); command = await start("command", process.execPath, "-e", idle); await pause(300); }); }, "startTurn", randomUUID(), true);
  assert.match(await reasonOf(w), new RegExp(`^它开的命令还在跑：node（进程 ${command}）`));
  process.kill(command, "SIGKILL"); await pause(300); assert.equal(await settledReason(w), "available");
});
test("the helper of an engine that is a Node program is none either; a command it gives something to read is, when its words go to a file", async t => {
  const w = await world(t, { "a.txt": "1\n" }), program = `const { spawn } = require("child_process"), { openSync } = require("fs"), kept = []; process.on("message", ([kind, file]) => { const c = spawn(process.execPath, ["-e", ${JSON.stringify(idle)}], { stdio: kind === "helper" ? "pipe" : ["pipe", openSync(file, "w"), "ignore"] }); kept.push(c); process.send(c.pid); });`;
  const engine = spawn(process.execPath, ["-e", program], { cwd: w.wt, stdio: ["pipe", "pipe", "inherit", "ipc"] }), pids: number[] = []; t.after(() => { for (const pid of [...pids, engine.pid!]) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
  const start = async (kind: "helper" | "command") => { engine.send([kind, join(w.root, "..", "said")]); const pid = (await once(engine, "message"))[0] as number; pids.push(pid); await pause(300); return pid; };
  await w.turn(async id => { await w.command(id, async () => { w.put("a.txt", "agent\n"); await start("helper"); }); }, "startTurn", randomUUID(), true); assert.equal(await reasonOf(w), "available");
  let command = 0; await w.turn(async id => { await w.command(id, async () => { w.put("a.txt", "again\n"); command = await start("command"); }); }, "startTurn", randomUUID(), true);
  assert.match(await reasonOf(w), new RegExp(`^它开的命令还在跑：node（进程 ${command}）`));
});
test("what goes on below a file that was taken off the list stays because of that, not because it changed later", async t => {
  const w = await world(t, { "dir/x.txt": "x\n", "dir/y.txt": "y\n", "a.txt": "1\n" }); await w.turn(() => { rmSync(join(w.wt, "dir"), { recursive: true }); w.put("dir", "a file now\n"); w.put("a.txt", "agent\n"); });
  const now = await seen(w); assert.ok(now.undo.available);
  const { status, body } = await w.post<SceneUndone>("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: now.tree, exclude: ["dir"] }); assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual([body.undone, body.kept, body.excluded, w.read("dir")], [["a.txt"], [], ["dir", "dir/x.txt", "dir/y.txt"], "a file now\n"]);
});
test("a file and a directory of the same name: what the owner did there after the Turn stays and is said", async t => {
  const make = async (files: Record<string, string>, act: (w: World) => void, later: (w: World) => void) => { const w = await world(t, { ...files, "a.txt": "1\n" }); await w.turn(() => { act(w); w.put("a.txt", "agent\n"); }); later(w); return { w, done: await undo(w) }; };
  const gone = (w: World, path: string) => rmSync(join(w.wt, path), { recursive: true });
  const one = await make({ "at/x.txt": "x\n" }, w => { gone(w, "at"); w.put("at", "agent\n"); }, w => w.put("at", "the owner's\n"));
  assert.deepEqual([one.w.read("at"), one.done.undone, one.done.kept], ["the owner's\n", ["a.txt"], [{ path: "at", why: "later" }, { path: "at/x.txt", why: "later" }]]);
  const two = await make({ at: "file\n" }, w => { gone(w, "at"); }, w => w.put("at/mine.txt", "the owner's\n"));
  assert.deepEqual([two.w.read("at/mine.txt"), two.done.undone, two.done.kept], ["the owner's\n", ["a.txt"], [{ path: "at", why: "later" }]]);
  const three = await make({ at: "file\n" }, w => { gone(w, "at"); w.put("at/x.txt", "agent\n"); }, w => w.put("at/x.txt", "the owner's\n"));
  assert.deepEqual([three.w.read("at/x.txt"), three.done.undone, three.done.kept], ["the owner's\n", ["a.txt"], [{ path: "at", why: "later" }, { path: "at/x.txt", why: "later" }]]);
  const four = await make({ "at/x.txt": "x\n" }, w => { gone(w, "at"); symlinkSync("a.txt", join(w.wt, "at")); }, w => { gone(w, "at"); w.put("at", "the owner's\n"); });
  assert.deepEqual([four.w.read("at"), four.done.undone], ["the owner's\n", ["a.txt"]]);
});
test("a change of the same size in the second the index was written is seen, also when that was the end of the second", async t => {
  /** Writes other text of the same length in the second the file was last noted in, and puts the index at the very end of it. False: the second went by. */
  const rewrite = (w: World, index: string, text: string) => {
    const at = join(w.wt, "a.txt"), before = statSync(at); w.put("a.txt", text); const now = statSync(at), second = Math.floor(before.mtimeMs / 1000);
    utimesSync(index, second + 0.9997, second + 0.9997); return [before.ctimeMs, now.mtimeMs, now.ctimeMs].every(ms => Math.floor(ms / 1000) === second);
  };
  const early = async () => { await pause(1_005 - Date.now() % 1_000); };
  // The first copy is made from the owner's index, right after a commit.
  for (let tries = 0; ; tries++) {
    const w = await world(t, { "a.txt": "old\n", "b.txt": "1\n" }), index = w.git("rev-parse", "--path-format=absolute", "--git-path", "index").trim();
    await early(); w.put("a.txt", "new\n"); w.git("add", "a.txt"); if (!rewrite(w, index, "own\n")) { assert.ok(tries < 9, "too slow"); continue; }
    await w.turn(() => { w.put("a.txt", "agent\n"); w.put("b.txt", "agent\n"); }); await undo(w); assert.equal(w.read("a.txt"), "own\n"); break;
  }
  // Every look at the page has a copy of the private one.
  for (let tries = 0; ; tries++) {
    const w = await world(t, { "a.txt": "old\n" }), index = () => join(w.root, readdirSync(w.root).find(name => existsSync(join(w.root, name, "worktree")))!); await seen(w);
    const file = readdirSync(index(), { withFileTypes: true, recursive: true }).filter(item => item.name === "index" && existsSync(join(item.parentPath, "ready"))).map(item => join(item.parentPath, item.name))[0]!; assert.ok(file);
    await early(); w.put("a.txt", "new\n"); await w.turn(() => {}); if (!rewrite(w, file, "own\n")) { assert.ok(tries < 9, "too slow"); continue; }
    assert.match(JSON.stringify((await w.get<SceneChanges>("changes?range=uncommitted")).body.files), /own/); break;
  }
});
test("an empty directory that was left in the place of a file does not keep it from coming back; one with something in it does", async t => {
  const w = await world(t, { at: "file\n", "a.txt": "1\n" }); await w.turn(() => { rmSync(join(w.wt, "at")); mkdirSync(join(w.wt, "at/deep/er"), { recursive: true }); w.put("a.txt", "agent\n"); });
  assert.deepEqual([(await undo(w)).undone, w.read("at")], [["a.txt", "at"], "file\n"]);
  await w.turn(() => { rmSync(join(w.wt, "at")); w.put(".gitignore", "*.log\n"); w.put("at/deep/mine.log", "agent\n"); }); const done = await undo(w);
  assert.equal(why(done.kept, "at"), "later"); assert.equal(w.read("at/deep/mine.log"), "agent\n");
});
test("a file renamed out of a directory that cannot come back stays under its new name, also when it was edited", async t => {
  const make = async (more: (w: World) => void = () => {}) => { const w = await world(t, { "dir/x.txt": lines(20), "dir/y.txt": "y\n", "a.txt": "1\n" });
    await w.turn(() => { renameSync(join(w.wt, "dir/x.txt"), join(w.wt, "moved.txt")); rmSync(join(w.wt, "dir"), { recursive: true }); rmSync(join(w.wt, "moved.txt")); w.put("moved.txt", `${lines(20)}agent\n`); w.put("dir", "a file now\n"); w.put("a.txt", "agent\n"); more(w); }); return w; };
  const w = await make(), now = await seen(w); assert.ok(now.undo.available); assert.deepEqual(now.undo.moved, [{ from: "dir/x.txt", to: "moved.txt" }]);
  const { status, body } = await w.post<SceneUndone>("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: now.tree, exclude: ["dir"] }); assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual([body.undone, body.kept, body.excluded, w.read("moved.txt")], [["a.txt"], [], ["dir", "dir/x.txt", "dir/y.txt", "moved.txt"], `${lines(20)}agent\n`]);
  // The same when the owner is in the way, and what stays for that is in the way of nothing else that comes back.
  const w2 = await make(w => { w.put("other", "agent\n"); }); w2.put("dir", "the owner's\n"); const done = await undo(w2);
  assert.deepEqual([done.undone, w2.read("moved.txt"), w2.read("dir")], [["a.txt", "other"], `${lines(20)}agent\n`, "the owner's\n"]); assert.equal(why(done.kept, "moved.txt"), "later");
  // moved -> last: its old place is taken by one that stays, so it stays as well.
  const w3 = await world(t, { "dir/x.txt": lines(20), "moved.txt": lines(40), "a.txt": "1\n" });
  await w3.turn(() => { renameSync(join(w3.wt, "moved.txt"), join(w3.wt, "last.txt")); renameSync(join(w3.wt, "dir/x.txt"), join(w3.wt, "moved.txt")); rmSync(join(w3.wt, "dir"), { recursive: true }); w3.put("dir", "a file now\n"); w3.put("a.txt", "agent\n"); });
  const at = await seen(w3), last = await w3.post<SceneUndone>("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: at.tree, exclude: ["dir"] }); assert.equal(last.status, 200, JSON.stringify(last.body));
  assert.deepEqual([last.body.undone, last.body.kept, last.body.excluded, w3.read("moved.txt"), w3.read("last.txt")], [["a.txt"], [], ["dir", "dir/x.txt", "last.txt", "moved.txt"], lines(20), lines(40)]);
});
test("a directory nobody can enter is named as not read, and what lies beside it can be undone as usual", { skip: process.getuid?.() === 0 }, async t => {
  const w = await world(t, { "a.txt": "1\n", ".gitignore": "secret/\n" }), dir = join(w.wt, "secret"); w.put("secret/key.txt", "the owner's\n"); chmodSync(dir, 0);
  try {
  await w.turn(() => { w.put("a.txt", "agent\n"); w.put("new.txt", "agent\n"); });
  const now = await seen(w); assert.deepEqual(now.unread, ["secret/"]); assert.ok(now.undo.available); assert.deepEqual([now.undo.paths, now.undo.kept, now.undo.unlisted], [["a.txt", "new.txt"], [], undefined]);
  assert.deepEqual((await undo(w)).undone, ["a.txt", "new.txt"]); assert.equal(existsSync(join(w.wt, "new.txt")), false);
  // Opened in the Turn: what is new may have been in there.
  await w.turn(() => { chmodSync(dir, 0o755); cpSync(join(dir, "key.txt"), join(w.wt, "out.txt")); rmSync(join(dir, "key.txt")); chmodSync(dir, 0); });
  assert.match(await reasonOf(w), /^开轮前读不了目录 secret，后来它又变过.*没有能退的$/); assert.equal(w.read("out.txt"), "the owner's\n");
  // Its names cannot be listed, but whoever knows one reaches the file.
  chmodSync(dir, 0o300); await w.turn(() => { w.put("late.txt", "agent\n"); }); assert.match(await reasonOf(w), /^开轮前读不了目录 secret，.*每一轮都会这样.*没有能退的$/);
  } finally { chmodSync(dir, 0o755); }
});
test("a file Git was told to look away from has no copy either when the names could not all be listed", async t => {
  const w = await world(t, { "local.cfg": "default\n", "a.txt": "1\n" }), list = Shadow.prototype.list; Shadow.prototype.list = async () => ({ list: null }); t.after(() => { Shadow.prototype.list = list; });
  w.git("update-index", "--skip-worktree", "local.cfg"); w.put("local.cfg", "the owner's own\n");
  await w.turn(() => { rmSync(join(w.wt, "local.cfg")); w.put("local.cfg/x.txt", "agent\n"); rmSync(join(w.wt, "a.txt")); }); rmSync(join(w.wt, "local.cfg/x.txt"));
  const done = await undo(w); assert.deepEqual([done.undone, why(done.kept, "local.cfg"), lstatSync(join(w.wt, "local.cfg")).isDirectory()], [["a.txt"], "unsaved", true], "the committed text is not the owner's");
});
test("too many files to list: said so, with the directory that has the most, and that waiting does not help", async t => {
  const w = await world(t, { "a.txt": "1\n", "gone.txt": "1\n" }), { files } = WALK_LIMITS; t.after(() => { WALK_LIMITS.files = files; });
  for (let i = 0; i < 30; i++) w.put(`packages/big/f${i}`, "x"); WALK_LIMITS.files = 20;
  await w.turn(() => { w.put("a.txt", "agent\n"); }); const words = /^开轮前目录里的文件超过 20 个，最多的在 packages\/big，.*每一轮都会这样/; assert.match(await reasonOf(w), words);
  await w.turn(() => { w.put("a.txt", "again\n"); rmSync(join(w.wt, "gone.txt")); }); const { undo: offer } = await seen(w); assert.ok(offer.available); assert.deepEqual([offer.paths, offer.kept], [["gone.txt"], [{ path: "a.txt", why: "unsaved" }]]); assert.match(offer.unlisted!, words);
});
