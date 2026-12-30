// A Session can write in the git directory of its repository and may be kept from the rest of the computer. What the service keeps there, and copies out of
// there, is not read or written through a link the Session put in its place. Real git, no database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { carry, clearWithin, dropOldDiscarded, keepNested, keepRepositories, leftBehind, newIgnored, notCarried, rememberIgnored, standing, unbranched, workingState } from "../src/own-sessions/git.js";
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
  w.put(".gitattributes", "*.txt ident\n"); w.put("a.txt", "$Id: 1 $\n");
  const { tree } = await new Shadow(w.wt, state).snapshot();
  assert.ok(lstatSync(join(state, "git", "info", "exclude")).isFile()); assert.equal(readFileSync(join(state, "git", "info", "exclude"), "utf8"), "seen.txt\n");
  assert.ok(lstatSync(join(state, "altered")).isFile()); assert.match(readFileSync(join(state, "altered"), "utf8"), /a\.txt/);
  assert.ok(tree); w.untouched();
});

test("one list of ignored names kept for many repositories counts through its link, and is not copied", async t => {
  const w = world(t), list = join(w.root, "my-excludes"); writeFileSync(list, ".env\n");
  w.link(join(w.common, "info", "exclude"), list); w.put(".env", SECRET); w.put("b.txt", "b\n");
  const { tree } = await w.shadow.snapshot(), names = execFileSync("git", ["--git-dir", join(w.root, "state", "s", "git"), "ls-tree", "-r", "--name-only", tree], { encoding: "utf8" }).split("\n");
  assert.deepEqual([names.includes("b.txt"), names.includes(".env")], [true, false]); assert.equal(readFileSync(list, "utf8"), ".env\n");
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

/** A repository of somebody else's beside the worktree, with a commit no remote has and a file git ignores. */
function theirs(w: ReturnType<typeof world>) {
  const at = join(w.root, "theirs"), sh = (...args: string[]) => execFileSync("git", ["-C", at, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
  mkdirSync(at); sh("init", "-q"); writeFileSync(join(at, "private"), SECRET); writeFileSync(join(at, ".gitignore"), ".env\n"); sh("add", "."); sh("commit", "-qm", "theirs"); writeFileSync(join(at, ".env"), SECRET);
  const refs = sh("for-each-ref"), files = readdirSync(join(at, ".git"));
  return { at, head: sh("rev-parse", "HEAD").trim(), same: () => { assert.equal(sh("for-each-ref"), refs); assert.deepEqual(readdirSync(join(at, ".git")), files); } };
}
const inWorktree = (w: ReturnType<typeof world>, ...args: string[]) => execFileSync("git", ["-C", w.wt, ...args], { encoding: "utf8" });

test("a repository behind a link on the way is not one of the worktree's: it is neither packed nor looked into", async t => {
  const w = world(t), other = theirs(w);
  inWorktree(w, "update-index", "--add", "--cacheinfo", `160000,${other.head},up/theirs`);
  w.link(join(w.wt, "up"), w.root);
  const now = await standing(w.wt);
  assert.deepEqual([now.repositories, now.inner, now.ignored.names], [[], [], []]); other.same();
});

test("history kept for submodules is not taken from where a link or a .git file leads", async t => {
  const w = world(t), other = theirs(w);
  for (const [at, to] of [["modules", w.root], ["modules/sub", join(other.at, ".git")]] as const) {
    rmSync(join(w.own, "modules"), { recursive: true, force: true }); if (at !== "modules") mkdirSync(join(w.own, "modules"));
    w.link(join(w.own, at), to);
    assert.deepEqual((await standing(w.wt)).inner, [], at);
    assert.deepEqual((await leftBehind(w.main, w.wt))?.inner, [], at);
  }
  rmSync(join(w.own, "modules"), { recursive: true });
  // A submodule whose .git file says that its history is over there.
  mkdirSync(join(w.wt, "sub")); writeFileSync(join(w.wt, "sub", ".git"), `gitdir: ${join(other.at, ".git")}\n`); w.put("sub/private", SECRET); w.put("sub/mine", "mine\n");
  w.put(".gitmodules", '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n'); inWorktree(w, "update-index", "--add", "--cacheinfo", `160000,${other.head},sub`);
  const now = await standing(w.wt);
  assert.deepEqual(now.inner, []); assert.ok(now.ignored.names.some(name => name.startsWith("sub/")), "said to go unsaved");
  await keepNested(w.wt, "one", now.inner); other.same();
});

test("a git directory of the worktree's own that takes its history from elsewhere is not packed, and is said to go unsaved", async t => {
  const w = world(t), other = theirs(w), there = join(other.at, ".git"), modules = join(w.own, "modules"), at = join(modules, "sub");
  const said = (names: readonly string[] | undefined) => (names ?? []).filter(name => name.startsWith("sub/（")).length;
  const bare = (to: string) => { rmSync(to, { recursive: true, force: true }); execFileSync("git", ["init", "-q", "--bare", to]); };
  const ways: Array<[string, (to: string) => void]> = [
    ["commondir", to => { rmSync(to, { recursive: true, force: true }); mkdirSync(to, { recursive: true }); writeFileSync(join(to, "HEAD"), readFileSync(join(there, "HEAD"))); writeFileSync(join(to, "commondir"), `${there}\n`); }],
    ["links", to => { bare(to); writeFileSync(join(to, "HEAD"), readFileSync(join(there, "HEAD"))); for (const name of ["refs", "objects"]) w.link(join(to, name), join(there, name)); }],
    ["a link further in", to => { bare(to); w.link(join(to, "refs", "heads", "x"), join(there, "refs", "heads")); }],
  ];
  mkdirSync(modules);
  for (const [way, make] of ways) {
    make(at); const now = await standing(w.wt), left = await leftBehind(w.main, w.wt);
    assert.deepEqual([now.inner, now.submoduleCommits, said(now.ignored.names)], [[], [], 1], way);
    assert.deepEqual([left?.inner, left?.submoduleCommits, said(left?.unsaved)], [[], [], 1], way); other.same();
  }
  await carry(w.wt, "next", null); assert.match(inWorktree(w, "log", "-1", "--format=%B", "refs/evoloop/carried/next"), /"inner":\["sub"\]/, "the Session that goes on from here is told");
  rmSync(modules, { recursive: true });
  // The same in the `.git` of one that keeps its own beside its files.
  mkdirSync(join(w.wt, "sub")); w.put(".gitmodules", '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n'); inWorktree(w, "update-index", "--add", "--cacheinfo", `160000,${other.head},sub`);
  ways[0]![1](join(w.wt, "sub", ".git")); const now = await standing(w.wt);
  assert.deepEqual([now.inner, said(now.ignored.names)], [[], 1]); other.same();
  // With nothing uncommitted in it too: what is only in its history is not looked at, so it is said.
  execFileSync("git", ["-C", join(w.wt, "sub"), "reset", "-q", "--hard"]); const clean = await standing(w.wt);
  assert.deepEqual([(await workingState(w.wt)).nested, clean.inner, said(clean.ignored.names)], [[], [], 1]); other.same();
  // One that has its history to itself is packed, with links among its hooks and its excluded names.
  rmSync(join(w.wt, "sub"), { recursive: true }); execFileSync("git", ["clone", "-q", other.at, join(w.wt, "sub")]);
  const mine = join(w.wt, "sub"), git = (...args: string[]) => execFileSync("git", ["-C", mine, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
  w.link(join(mine, ".git", "info", "exclude")); mkdirSync(join(mine, ".git", "hooks"), { recursive: true }); w.link(join(mine, ".git", "hooks", "pre-push")); w.link(join(mine, ".git", "rr-cache"), w.out); git("commit", "-q", "--allow-empty", "-m", "mine");
  const own = await standing(w.wt); assert.deepEqual([own.inner.map(one => one.name), own.submoduleCommits, said(own.ignored.names)], [["sub"], ["sub"], 0]);
  await keepNested(w.wt, "one", own.inner); assert.equal(readdirSync(join(w.common, "evoloop-discarded", "one")).filter(name => name.endsWith(".bundle")).length, 1);
});

test("what is in no remote is packed at every depth where a submodule keeps its history beside its files", async t => {
  const w = world(t), other = theirs(w), outer = join(w.wt, "outer"), as = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "protocol.file.allow=always"];
  const git = (at: string, ...args: string[]) => execFileSync("git", ["-C", at, ...as, ...args], { encoding: "utf8", stdio: "pipe" });
  git(w.wt, "clone", "-q", other.at, outer); git(outer, "submodule", "add", "-q", other.at, "inner"); git(outer, "commit", "-qm", "inner"); git(w.wt, "submodule", "add", "-q", other.at, "outer");
  git(join(outer, "inner"), "commit", "-q", "--allow-empty", "-m", "only here");
  assert.ok(lstatSync(join(outer, ".git")).isDirectory()); assert.ok(lstatSync(join(outer, ".git", "modules", "inner")).isDirectory());
  const now = await standing(w.wt); assert.deepEqual([now.inner.map(one => one.name).sort(), now.submoduleCommits, now.ignored.names], [["outer", "outer/inner"], ["outer", "outer/inner"], []]);
  await keepNested(w.wt, "one", now.inner); assert.equal(readdirSync(join(w.common, "evoloop-discarded", "one")).filter(name => name.endsWith(".bundle")).length, 2);
});

test("a submodule whose name is not its path is packed under its path, and is not said to go unsaved", async t => {
  const w = world(t), other = theirs(w), as = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "protocol.file.allow=always"];
  const git = (at: string, ...args: string[]) => execFileSync("git", ["-C", at, ...as, ...args], { encoding: "utf8", stdio: "pipe" });
  git(w.wt, "submodule", "add", "-q", "--name", "called", other.at, "stands"); git(join(w.wt, "stands"), "commit", "-q", "--allow-empty", "-m", "only here"); writeFileSync(join(w.wt, "stands", "new"), "new\n");
  const now = await standing(w.wt); assert.deepEqual([now.inner.map(one => one.name), now.submoduleCommits, now.ignored.names], [["stands"], ["stands"], []]);
});

test("a further worktree of a submodule is packed with its directory and is not said to go unsaved", async t => {
  const w = world(t), other = theirs(w), at = join(w.own, "modules", "sub"), run = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });
  mkdirSync(join(w.own, "modules")); run("clone", "-q", "--bare", other.at, at); run("-C", at, "worktree", "add", "-q", "-b", "more", join(w.wt, "further"));
  const now = await standing(w.wt); assert.deepEqual([now.repositories, now.inner.map(one => one.name), now.ignored.names], [["further"], ["sub"], []]);
});

test("with the working directory gone its own git directory is found, whatever else lies beside it", async t => {
  const w = world(t), other = theirs(w), all = join(w.common, "worktrees");
  mkdirSync(join(w.own, "modules")); execFileSync("git", ["clone", "-q", "--bare", other.at, join(w.own, "modules", "sub")]);
  mkdirSync(join(all, "aaa")); writeFileSync(join(all, ".DS_Store"), "x"); rmSync(w.wt, { recursive: true });
  const left = await leftBehind(w.main, w.wt);
  assert.deepEqual([left?.directory.endsWith(join("worktrees", "wt")), left?.inner.map(one => one.name), left?.submoduleCommits], [true, ["sub"], ["sub"]]);
  assert.equal(await leftBehind(w.main, join(w.root, "never-was")), null);
});

test("what git put aside is named by a commit and nothing else, and a pipe there holds nobody up", async t => {
  const w = world(t), dir = join(w.own, "rebase-merge"), note = join(dir, "autostash"); mkdirSync(dir);
  w.put("a.txt", "put aside\n"); const commit = inWorktree(w, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "stash", "create").trim();
  const none = (rmSync(dir, { recursive: true }), await unbranched(w.wt)); mkdirSync(dir);
  writeFileSync(note, `${commit}\n`); assert.equal(await unbranched(w.wt), none + 1);
  writeFileSync(note, "HEAD\n"); assert.equal(await unbranched(w.wt), none);
  const elsewhere = join(w.root, "commit"); writeFileSync(elsewhere, `${commit}\n`); w.link(note, elsewhere); assert.equal(await unbranched(w.wt), none);
  rmSync(note); execFileSync("mkfifo", [note]); assert.equal(await unbranched(w.wt), none);
});

test("a link put there while a pack is made or old ones are cleared leads nowhere either", async t => {
  const w = world(t), beside = join(w.common, "evoloop-discarded"), one = join(beside, "one");
  // The second pack's name is known beforehand; it becomes a link while the first is made.
  mkdirSync(join(w.wt, "first")); writeFileSync(join(w.wt, "first", "f"), Buffer.alloc(30_000_000, "x")); mkdirSync(join(w.wt, "second")); writeFileSync(join(w.wt, "second", "f"), "f");
  await keepRepositories(w.wt, "one", ["first", "second"]); const second = readdirSync(one).find(name => name.startsWith("2-"))!;
  const packing = keepRepositories(w.wt, "one", ["first", "second"]); w.link(join(one, second)); await packing;
  assert.ok(lstatSync(join(one, second)).isFile()); w.untouched(); assert.deepEqual(readdirSync(one).filter(name => !/^(\d-\w{12}\.tar\.gz|repositories\.json)$/.test(name)), []);
  // Old ones are cleared, new ones stay, and what stands in a directory of the same name elsewhere is left alone however the names change.
  const long = new Date(Date.now() - 30 * 86_400_000), old = (at: string) => utimesSync(at, long, long);
  for (const name of ["a", "b"]) { mkdirSync(join(beside, name)); writeFileSync(join(beside, name, "f"), "f"); old(join(beside, name)); }
  await dropOldDiscarded(w.main, new Date()); assert.deepEqual(readdirSync(beside), ["one"]);
  const away = join(w.root, "away"); mkdirSync(join(away, "big"), { recursive: true }); writeFileSync(join(away, "big", "keep"), "keep");
  const here = realpathSync(w.common); w.link(join(here, "swapped"), away); await clearWithin(join(here, "swapped"), ["big"]); assert.deepEqual(readdirSync(join(away, "big")), ["keep"]);
  rmSync(join(here, "swapped")); mkdirSync(join(here, "swapped", "big"), { recursive: true }); mkdirSync(join(here, "swapped", "-rf new")); w.link(join(here, "swapped", "big", "out"), away);
  await clearWithin(join(here, "swapped"), ["big", "gone"]); assert.deepEqual(readdirSync(join(here, "swapped")), ["-rf new"]); assert.deepEqual(readdirSync(join(away, "big")), ["keep"]);
});
