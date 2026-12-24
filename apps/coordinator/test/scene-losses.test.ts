import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { RuntimeLocalBusyError } from "@evoloop/contracts/runtime";
import type { SceneChanges, SceneUndone } from "@evoloop/contracts/scene";
import { UndoJournal } from "../src/scene/undo.js";
import type { Shadow } from "../src/scene/shadow.js";
import { lines } from "./scene-fixture.js";
import { own, projectId, world } from "./scene-world.js";

type World = Awaited<ReturnType<typeof world>>;
const seen = async (w: World) => (await w.get<SceneChanges>("changes")).body;
/** Looks, undoes the latest Turn, and says what went back and what stayed. */
async function undo(w: World, include?: string[]) {
  const now = await seen(w);
  assert.ok(now.undo.available, (now.undo as { reason?: string }).reason);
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
test("a command left running in the background does not make everything after it the agent's", async t => {
  const w = await world(t, { "during.txt": "1\n", "after.txt": "1\n", "next.txt": "1\n", "late.txt": "1\n" });
  await w.turn(async id => {
    w.report(id, "server", "tool", "running"); w.put("during.txt", "while it was waited for\n"); await pause(1_300);
    w.report(id, "words", "message", "running"); await pause(400); w.put("after.txt", "owner\n"); await pause(400);
    await w.command(id, () => w.put("next.txt", "agent\n")); await pause(400); w.put("late.txt", "owner\n");
  }, "startTurn", randomUUID(), true);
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
test("a command that goes on after the Turn was stopped: nothing is undone under its hands; a service is said and does not stop it", async t => {
  const w = await world(t, { "ticks.txt": "0\n", "a.txt": "1\n" }), started: ChildProcess[] = []; t.after(() => { for (const child of started) try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } });
  const run = (program: string, cwd = w.wt) => { const child = spawn(process.execPath, ["-e", program], { cwd, stdio: "ignore", detached: true }); started.push(child); return child; };
  const stop = async (child: ChildProcess) => { const gone = new Promise(done => child.once("exit", done)); child.kill("SIGKILL"); await gone; };
  // The owner's own, begun while the agent did nothing.
  run("setInterval(() => {}, 1000)"); await pause(2_200);
  let watch!: ChildProcess;
  await w.turn(async id => { w.put("a.txt", "agent\n"); w.report(id, "watch", "tool", "running"); watch = run("let n = 0; setInterval(() => require('fs').writeFileSync('ticks.txt', ++n + '\\n'), 50)"); w.report(id, "elsewhere", "tool", "running"); run("setInterval(() => {}, 1000)", w.main); await pause(400); }, "startTurn", randomUUID(), true);
  const now = await seen(w), reason = (now.undo as { reason: string }).reason; assert.equal(now.undo.available, false);
  assert.match(reason, new RegExp(`^它开的命令还在跑：node（进程 ${watch.pid}）。停掉以后才能撤销`)); assert.ok(now.files.some(f => f.path === "ticks.txt"), "what it changed is shown all the same");
  const refused = await w.post("undo", { operationId: randomUUID(), turnId: "turn-1", expectedTree: now.tree }); assert.equal(refused.status, 409); assert.equal(w.read("a.txt"), "agent\n");
  w.restart(); assert.equal(((await seen(w)).undo as { reason: string }).reason, reason, "also after a restart");
  // One Turn later nothing else is left to undo, or something is; the command of the Turn before is still said, also after a restart.
  await w.turn(async id => { await w.command(id, () => w.put("ticks.txt", "agent\n")); await pause(200); }, "startTurn", randomUUID(), true); await pause(200);
  assert.equal(((await seen(w)).undo as { reason: string }).reason, reason, "all it changed was written over again");
  await w.turn(async id => { await w.command(id, () => w.put("a.txt", "agent again\n")); }, "startTurn", randomUUID(), true);
  w.restart(); assert.equal(((await seen(w)).undo as { reason: string }).reason, reason, "a command of an earlier Turn");
  await stop(watch); const { undo: offer } = await seen(w); assert.deepEqual(offer.available && [offer.paths, offer.running], [["a.txt"], []]); assert.deepEqual((await undo(w)).undone, ["a.txt"]); assert.equal(w.read("a.txt"), "agent\n");
  const w2 = await world(t); await w2.turn(async id => { await w2.command(id, async () => { w2.put("a.txt", "agent\n"); started.push(spawn("/bin/sh", ["-c", `"${process.execPath}" -e "require('http').createServer().listen(0, '127.0.0.1')" & wait`], { cwd: w2.wt, stdio: "ignore", detached: true })); await pause(500); }); }, "startTurn", randomUUID(), true);
  const { undo: beside } = await seen(w2); assert.ok(beside.available, (beside as { reason?: string }).reason); assert.deepEqual([beside.running.length, beside.running[0]?.name], [1, "node"]); assert.deepEqual((await undo(w2)).undone, ["a.txt"]);
});
