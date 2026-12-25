// What differs between two copies is told from the copies alone. The working tree goes on changing while somebody looks: git takes a file from there
// instead of the copy when its size and time still say it is the same, and dies when that file is cut short in the middle of the reading.
import assert from "node:assert/strict";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { SceneChanges } from "@evoloop/contracts/scene";
import { changedBetween, workingState } from "../src/own-sessions/git.js";
import { git, GitError } from "../src/scene/git.js";
import { diffFiles } from "../src/scene/read.js";
import { lines, sceneWorld } from "./scene-fixture.js";
import { world } from "./scene-world.js";

const then = new Date("2026-01-01T00:00:00Z");
/** Written so that nothing git looks at tells it from what was there: the same length, the same time, and only that is compared. */
const writer = (w: { wt: string; git(...args: string[]): string }) => {
  w.git("config", "core.trustctime", "false");
  return (path: string, text: string) => { writeFileSync(join(w.wt, path), text); utimesSync(join(w.wt, path), then, then); };
};

test("changes are shown as they were kept, not as the file is by now", async t => {
  const w = await world(t, { "a.txt": lines(30), "raw.txt": lines(3), ".gitattributes": "raw.txt -diff\n" }), write = writer(w);
  await w.turn(() => { write("a.txt", `${lines(30)}as kept\n`); write("raw.txt", `${lines(3)}as kept\n`); });
  write("a.txt", `${lines(30)}by now!\n`); write("raw.txt", `${lines(3)}by now!\n`);
  for (const range of ["turn", "uncommitted", "branch"]) {
    const { files } = (await w.get<SceneChanges>(`changes?range=${range}`)).body, [a, raw] = files;
    assert.deepEqual(files.map(file => [file.path, file.added, file.removed]), [["a.txt", 1, 0], ["raw.txt", 0, 0]], range);
    assert.match(a!.patch!, /^\+as kept$/m, range); assert.doesNotMatch(a!.patch!, /by now!/, range);
    assert.match(raw!.patch!, /^Binary files .* differ$/m, `${range}: what .gitattributes asks for still holds`);
  }
});

test("lines are counted, and a file under another name is found, from what was kept", async t => {
  const w = sceneWorld(t, { "old.txt": lines(30), "a.txt": lines(30) }), write = writer(w), before = await w.shadow.snapshot();
  w.git("mv", "old.txt", "new.txt"); write("new.txt", `${lines(30)}more\n`); write("a.txt", `${lines(30)}one\n`);
  const after = await w.shadow.snapshot(), length = `${lines(30)}more\n`.length;
  // Neither like what it was, nor with as many lines.
  write("new.txt", "\n".repeat(length)); write("a.txt", "\n".repeat(`${lines(30)}one\n`.length));
  assert.deepEqual(await w.shadow.renames(before.tree, after.tree), [{ from: "old.txt", to: "new.txt" }]);
  const { files } = await diffFiles(w.shadow, before.tree, after.tree);
  assert.deepEqual(files.map(file => [file.path, file.change, file.added, file.removed]), [["a.txt", "update", 1, 0], ["new.txt", "rename", 1, 0]]);
});

test("an own Session's changes are counted from what was kept, also when a submodule moved", async t => {
  const w = sceneWorld(t, { "a.txt": lines(30) }), write = writer(w), sub = join(w.root, "sub");
  const inSub = (...args: string[]) => w.git("-C", sub, ...args);
  w.git("init", "-q", "-b", "main", sub); writeFileSync(join(sub, "s"), "1\n"); inSub("add", "s"); inSub("commit", "-qm", "1");
  w.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub"); w.git("commit", "-qm", "sub"); const before = (await workingState(w.wt)).tree;
  writeFileSync(join(w.wt, "sub", "s"), "2\n"); w.git("-C", join(w.wt, "sub"), "commit", "-qam", "2");
  write("a.txt", `${lines(30)}one\n`); w.git("add", "a.txt", "sub"); write("a.txt", "\n".repeat(`${lines(30)}one\n`.length));
  const { changes, tree } = await workingState(w.wt);
  assert.deepEqual([changes.files, changes.added, changes.removed], [2, 2, 1]); assert.deepEqual(await changedBetween(w.wt, before, tree), ["a.txt", "sub"]);
});

test("a git that was ended by a signal says which, and which command it was", async t => {
  const w = sceneWorld(t);
  await assert.rejects(git(["-c", "alias.end=!kill -TERM $PPID", "end"], { cwd: w.wt }), (error: unknown) =>
    error instanceof GitError && error.code === null && /^git end: ended by SIGTERM/.test(error.message));
  await assert.rejects(git(["rev-parse", "--verify", "nothing"], { cwd: w.wt }), /^GitError: git rev-parse: fatal: /);
});
