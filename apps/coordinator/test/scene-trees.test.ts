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

test("a git that takes too long is ended with what it started; one that is over, with nobody left, is not: its number may be somebody else's", async t => {
  const w = sceneWorld(t), sent: unknown[] = [], state = { taken: false }, kill = process.kill.bind(process);
  t.mock.method(process, "kill", (pid: number, signal?: string | number) => { if (signal !== 0) sent.push(signal); return state.taken || kill(pid, signal); });
  const run = (script: string, timeoutMs: number) => assert.rejects(git(["-c", `alias.long=!${script}`, "long"], { cwd: w.wt, timeoutMs }), new RegExp(`^GitError: git long: no answer within ${timeoutMs} ms$`));
  // Holds what git writes to, from a group of its own, after git is over.
  const away = `"${process.execPath}" -e 'require("node:child_process").spawn("sleep", ["3"], { detached: true, stdio: "inherit" }).unref()'`;
  const since = Date.now();
  await run("sleep 30", 300); assert.deepEqual(sent.splice(0), ["SIGKILL"]);
  // Git is over, and what it left in its group is not.
  await run("sleep 30 &", 700); assert.deepEqual(sent.splice(0), ["SIGKILL"]); assert.ok(Date.now() - since < 5_000);
  await run(away, 2_000); assert.deepEqual(sent.splice(0), []);
  // The last of them ended a while after git did, and the number was given out since.
  const taken = setTimeout(() => { state.taken = true; }, 2_000);
  try { await run(`sleep 0.6 & ${away}`, 2_400); } finally { clearTimeout(taken); state.taken = false; }
  assert.deepEqual(sent, []);
});
