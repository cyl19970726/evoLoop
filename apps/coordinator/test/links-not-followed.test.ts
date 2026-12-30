// A Session can write in the git directory of its repository and may be kept from the rest of the computer. What the service keeps there, and copies out of
// there, is not read or written through a link the Session put in its place. Real git, no database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { dropOldDiscarded, keepRepositories, newIgnored, notCarried, rememberIgnored, workingState } from "../src/own-sessions/git.js";
import { makePlain, readPlain, writePlain } from "../src/scene/plain-files.js";
import { Shadow } from "../src/scene/shadow.js";
import { sceneWorld } from "./scene-fixture.js";

const SECRET = "what-only-the-service-may-read";
function world(t: TestContext) {
  const w = sceneWorld(t), out = join(w.root, "outside"), key = join(out, "key"), common = join(w.main, ".git"), own = join(common, "worktrees", "wt");
  mkdirSync(out); writeFileSync(key, SECRET);
  const link = (at: string, to = key) => { rmSync(at, { recursive: true, force: true }); symlinkSync(to, at); };
  const holds = (dir: string): string[] => readdirSync(dir, { withFileTypes: true, recursive: true }).filter(one => one.isFile() && readFileSync(join(one.parentPath, one.name)).includes(SECRET)).map(one => one.name);
  return { ...w, out, key, common, own, link, holds, untouched: () => { assert.deepEqual(readdirSync(out), ["key"]); assert.equal(readFileSync(key, "utf8"), SECRET); } };
}

test("a copy of the working tree takes in nothing a link leads to, and writes nothing there", async t => {
  const w = world(t), state = join(w.root, "state", "s");
  w.put("seen.txt", "x\n"); w.link(join(w.common, "info", "exclude"));
  assert.ok((await w.shadow.snapshot()).tree);
  assert.deepEqual(w.holds(state), []);
  // The Session's own git runs commands the repository names, and may reach what is kept of it.
  w.link(join(state, "altered")); w.link(join(state, "git", "info", "exclude"));
  rmSync(join(w.common, "info", "exclude")); writeFileSync(join(w.common, "info", "exclude"), "seen.txt\n");
  writeFileSync(join(w.common, "info", "attributes"), "*.txt ident\n"); w.put("a.txt", "changed\n");
  const { tree } = await new Shadow(w.wt, state).snapshot();
  assert.ok(lstatSync(join(state, "git", "info", "exclude")).isFile()); assert.equal(readFileSync(join(state, "git", "info", "exclude"), "utf8"), "seen.txt\n");
  assert.ok(tree); w.untouched();
});

test("an index that is a link is not copied: the tree is read anew, and is the same", async t => {
  const w = world(t); w.put("new.txt", "x\n");
  const before = await workingState(w.wt), index = readFileSync(join(w.own, "index"));
  const elsewhere = join(w.root, "index-elsewhere"); writeFileSync(elsewhere, index);
  await assert.rejects(readPlain(join(w.own, "missing")), { code: "ENOENT" });
  w.link(join(w.own, "index"), elsewhere);
  assert.equal((await workingState(w.wt)).tree, before.tree); assert.deepEqual(readFileSync(elsewhere), index);
});

test("what the service notes in the git directory replaces a link there, and is not read through one", async t => {
  const w = world(t), note = join(w.own, "evoloop-ignored.json"), carried = join(w.own, "evoloop-not-carried");
  writeFileSync(join(w.common, "info", "exclude"), "*.log\n"); w.put("one.log", "x");
  w.link(note); await rememberIgnored(w.wt);
  assert.ok(lstatSync(note).isFile()); w.untouched();
  assert.deepEqual((await newIgnored(w.wt, ["one.log"])).names, []);
  w.link(note); assert.deepEqual((await newIgnored(w.wt, ["one.log"])).names, ["one.log"], "all of it counts as new");
  writeFileSync(join(w.root, "broken"), "{"); rmSync(note); writeFileSync(note, "{"); assert.deepEqual((await newIgnored(w.wt, ["one.log"])).names, ["one.log"]);
  writeFileSync(carried, "没带过来：b.txt"); assert.equal(await notCarried(w.wt), "没带过来：b.txt");
  w.link(carried); assert.equal(await notCarried(w.wt), null);
});

test("what is packed before a worktree goes is not written, nor cleared, behind a link", async t => {
  const w = world(t), beside = join(w.common, "evoloop-discarded");
  mkdirSync(join(w.wt, "inner")); writeFileSync(join(w.wt, "inner", "f"), "f");
  w.link(beside, w.out); await assert.rejects(keepRepositories(w.wt, "one", ["inner"]), { code: "ENOTPLAIN" });
  const long = new Date(Date.now() - 30 * 86_400_000); utimesSync(w.key, long, long);
  await dropOldDiscarded(w.main, new Date()); w.untouched();
  rmSync(beside); mkdirSync(beside); w.link(join(beside, "one"), w.out); await assert.rejects(keepRepositories(w.wt, "one", ["inner"]), { code: "ENOTPLAIN" }); w.untouched();
  rmSync(join(beside, "one")); await keepRepositories(w.wt, "one", ["inner"]);
  const packed = readdirSync(join(beside, "one")).find(name => name.endsWith(".tar.gz"))!; w.link(join(beside, "one", packed)); w.link(join(beside, "one", "repositories.json"));
  await keepRepositories(w.wt, "one", ["inner"]); w.untouched();
  assert.match(execFileSync("tar", ["-tzf", join(beside, "one", packed)], { encoding: "utf8" }), /inner\/f/); assert.ok(lstatSync(join(beside, "one", "repositories.json")).isFile());
});

test("a pipe is refused without waiting for its other end; a write that fails leaves nothing beside", async t => {
  const w = world(t), pipe = join(w.root, "pipe"); execFileSync("mkfifo", [pipe]);
  await assert.rejects(readPlain(pipe), { code: "ENOTPLAIN" }); await assert.rejects(readPlain(w.out), { code: "ENOTPLAIN" });
  await assert.rejects(writePlain(w.out, "x")); w.untouched(); assert.deepEqual(readdirSync(w.root).filter(name => name.startsWith("outside.")), []);
  assert.ok(existsSync(await makePlain(w.root, "a", "b"))); assert.ok(existsSync(await makePlain(w.root, "a", "b")));
});
