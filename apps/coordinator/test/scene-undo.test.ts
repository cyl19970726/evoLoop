import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { planTurn, RESTORE_MS, undosIn, UndoJournal, plan, type UndoRecord } from "../src/scene/undo.js";
import type { TurnMarks } from "../src/scene/turns.js";
import { lines, sceneWorld } from "./scene-fixture.js";

type World = ReturnType<typeof sceneWorld>;
async function undoOf(w: World, marks: TurnMarks, include?: string[]): Promise<UndoRecord> {
  const turn = (await marks.latest())!, now = await w.shadow.snapshot();
  return { kind: "undo", operationId: randomUUID(), turnOperationId: turn.operationId, turnId: turn.turnId!, at: "", done: false, ...await planTurn(w.shadow, turn, now, include) };
}
const turn = async (marks: TurnMarks, work: () => Promise<void> | void, id = "1") => { assert.equal(await marks.begin(`op-${id}`, 20_000), true); await marks.bound(`op-${id}`, `turn-${id}`); const step = (running: boolean) => marks.doings.step({ id: "command", turnId: `turn-${id}`, kind: "tool", running, durationMs: null, at: Date.now() }); step(true); await work(); step(false); await marks.ended(`turn-${id}`); };
const swapLine = (text: string, n: number, to: string) => text.replace(new RegExp(`^line ${n}$`, "m"), to);

test("of the undos only those that came to their end and took something away are told, and as taken back only once that is over", () => {
  const change = { path: "a.txt" } as unknown as UndoRecord["changes"][number], at = "2026-01-01T00:00:00.000Z", now = Date.parse(at);
  const one = (more: Partial<UndoRecord>): UndoRecord => ({ kind: "undo", operationId: "first", turnOperationId: "op", turnId: "turn", at, done: true, now: "", result: "", changes: [change], kept: [], moved: [], excluded: [], ...more });
  const told = (...journal: UndoRecord[]) => undosIn(journal, now).map(({ undoId, files, restored }) => [undoId, files, restored]), back = one({ kind: "restore", operationId: "back", of: "first" });
  assert.deepEqual(told(one({}), one({ operationId: "cut-off", done: false }), one({ operationId: "nothing", changes: [] })), [["first", 1, null]]);
  assert.deepEqual(told(one({}), { ...back, done: false }), [["first", 1, null]]); assert.deepEqual(told(one({}), { ...back, of: "another" }), [["first", 1, null]]);
  assert.deepEqual(told(one({ changes: [change, change] }), back), [["first", 2, { at, files: 1 }]]);
  assert.equal(undosIn([one({})], now + RESTORE_MS).length, 1); assert.equal(undosIn([one({})], now + RESTORE_MS + 1).length, 0);
});

test("only this Turn goes back: the Turn before it, what is staged and later edits stay, and nothing of the repository is touched", async t => {
  const w = sceneWorld(t, { "a.txt": lines(30), "same.txt": lines(30), "gone.txt": "gone\n", "bin.dat": "\0one", "run.sh": "#!/bin/sh\n", "中文 名.txt": "一\n", "dir/x.txt": "x\n", ".gitignore": "*.log\n" });
  const marks = w.marks();
  await turn(marks, () => { w.put("a.txt", swapLine(w.read("a.txt"), 5, "the Turn before")); });
  w.put("staged.txt", "staged\n"); w.git("add", "staged.txt"); w.put("staged.txt", "staged\nand not\n");
  const start = (await w.shadow.snapshot()).tree;
  await turn(marks, () => {
    w.put("a.txt", swapLine(w.read("a.txt"), 20, "this Turn")); w.put("same.txt", swapLine(w.read("same.txt"), 10, "this Turn"));
    unlinkSync(join(w.wt, "gone.txt")); w.put("bin.dat", "\0two"); chmodSync(join(w.wt, "run.sh"), 0o755); w.put("中文 名.txt", "二\n");
    w.put("new/deep/n.txt", "n\n"); symlinkSync("a.txt", join(w.wt, "link")); rmSync(join(w.wt, "dir"), { recursive: true }); w.put("dir", "now a file\n"); w.put("x.log", "ignored");
  }, "2");
  w.put("a.txt", `${w.read("a.txt")}mine, later\n`); w.put("same.txt", w.read("same.txt").replace("this Turn", "mine, same line")); w.put("mine.txt", "mine\n");
  const theirs = w.theirs(), before = (await w.shadow.snapshot()).tree, record = await undoOf(w, marks), journal = new UndoJournal(w.shadow);
  assert.deepEqual(record.kept, [{ path: "same.txt", why: "later" }]);
  await journal.perform(record);
  assert.equal(w.theirs(), theirs);
  assert.equal((await w.shadow.snapshot()).tree, record.result);
  assert.deepEqual((await w.shadow.changes(start, record.result)).map(c => c.path).sort(), ["a.txt", "mine.txt", "same.txt"]);
  assert.match(w.read("a.txt"), /the Turn before[^]*line 20\n[^]*mine, later/);
  assert.equal(existsSync(join(w.wt, "new")), false); assert.equal(w.read("dir/x.txt"), "x\n"); assert.equal(existsSync(join(w.wt, "x.log")), true);
  assert.equal(statSync(join(w.wt, "run.sh")).mode & 0o100, 0); assert.equal(w.read("staged.txt"), "staged\nand not\n");
  // Taken back again, with an edit made after the undo.
  w.put("mine.txt", "mine, edited since\n");
  const now = (await w.shadow.snapshot()).tree, back = await plan(w.shadow, record.result, record.changes, now);
  await journal.perform({ ...record, kind: "restore", of: record.operationId, operationId: randomUUID(), now, kept: [], ...back });
  assert.deepEqual((await w.shadow.changes(before, (await w.shadow.snapshot()).tree)).map(c => c.path), ["mine.txt"]);
  assert.equal(lstatSync(join(w.wt, "link")).isSymbolicLink(), true);
});

test("whatever the owner did in a terminal at the same time is still there afterwards", async t => {
  // A fixed pseudo-random run: the same steps every time.
  let seed = 7; const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const rounds = Number(process.env.SCENE_ROUNDS ?? 8);
  for (let round = 0; round < rounds; round++) {
    const names = ["f0", "f1", "f2", "f3", "f4"], w = sceneWorld(t, Object.fromEntries(names.map(name => [name, lines(20)]))), marks = w.marks();
    const touched = new Set<string>(); let active = false, n = 0; const ends = [false, false];
    const insert = (name: string, line: string) => { const all = existsSync(join(w.wt, name)) ? w.read(name).split("\n") : [""]; all.splice(pick(all.length), 0, line); w.put(name, all.join("\n")); };
    const agent = () => { const name = names[pick(5)]!; if (pick(6) === 0) rmSync(join(w.wt, name), { force: true }); else insert(name, `agent ${++n}`); if (active) touched.add(name); };
    const owner = () => { const name = names[pick(5)]!; insert(name, `owner ${++n}`); touched.add(name); };
    if (pick(3) === 0) { active = true; await marks.terminal("t", true); }
    const start = (await w.shadow.snapshot()).tree;
    await turn(marks, async () => {
      for (let step = 0; step < 14; step++) {
        const what = pick(5);
        if (what < 2) agent(); else if (what === 2 && active) owner(); else if (what > 2) { active = !active; await marks.terminal("t", active, 20_000); }
      }
    }, `${round}`);
    ends[0] = active; if (active) await marks.terminal("t", false);
    for (let i = pick(3); i > 0; i--) owner();
    const snapshot = () => Object.fromEntries(names.map(name => [name, existsSync(join(w.wt, name)) ? w.read(name) : ""])), before = snapshot(), record = await undoOf(w, marks);
    // Every second round the service stops half-way and another one finishes.
    if (round % 2) {
      let left = pick(3); const cut = new UndoJournal(w.shadow, { beforeSwap: async () => { if (left-- === 0) await new Promise(() => undefined); } });
      await Promise.race([cut.perform(record), new Promise(done => setTimeout(done, 400))]);
      await new UndoJournal(w.shadow).finish();
    } else await new UndoJournal(w.shadow).perform(record);
    const after = snapshot(), kept = new Set(record.kept.map(k => k.path));
    for (const name of names) {
      for (const line of before[name]!.split("\n")) if (line.startsWith("owner")) assert.ok(after[name]!.split("\n").includes(line), `round ${round}: ${name} lost "${line}"`);
      if (kept.has(name)) assert.equal(after[name], before[name], `round ${round}: ${name} was to stay`);
    }
    const differs = new Set((await w.shadow.changes(start, (await w.shadow.snapshot()).tree)).map(c => c.path));
    for (const name of names) if (!touched.has(name)) assert.ok(!differs.has(name), `round ${round}: ${name} was the agent's alone and is not back`);
  }
});

test("a terminal that began too late to be copied makes more the owner's, never less", async t => {
  const w = sceneWorld(t), marks = w.marks();
  await turn(marks, async () => {
    w.put("a.txt", swapLine(w.read("a.txt"), 3, "agent"));
    const begun = marks.terminal("t", true, 0); w.put("b.txt", swapLine(w.read("b.txt"), 3, "owner")); await begun;
    await marks.terminal("t", false, 20_000);
  });
  assert.deepEqual((await undoOf(w, marks)).kept.map(k => k.path), ["a.txt", "b.txt"]);
  const named = await undoOf(w, marks, ["a.txt"]);
  assert.deepEqual([named.changes.map(c => c.path), named.kept.map(k => k.path)], [["a.txt"], ["b.txt"]]);
});

test("another line while the last one's done is still being saved: the second line's work is the owner's too", async t => {
  const w = sceneWorld(t, { "a.txt": lines(10), "b.txt": lines(10), "c.txt": lines(10) }), marks = w.marks();
  await turn(marks, async () => {
    await marks.terminal("t", true, 20_000);
    w.put("a.txt", swapLine(w.read("a.txt"), 3, "owner"));
    const done = marks.terminal("t", false);                       // the prompt is back: its copy is being saved
    const again = marks.terminal("t", true, 20_000);               // and the owner types another line meanwhile
    await again;
    await done;
    w.put("b.txt", swapLine(w.read("b.txt"), 5, "owner"));         // the second line's work, after the first one's done was saved
    await marks.terminal("t", false, 20_000);
    w.put("c.txt", swapLine(w.read("c.txt"), 3, "agent"));
  });
  assert.deepEqual((await undoOf(w, marks)).kept.map(k => k.path), ["a.txt", "b.txt"], "both lines' files are the owner's, the agent's alone go back");
});

test("done, at work, done again while the first is still saving: the first does not use up the second's mark", async t => {
  const w = sceneWorld(t, { "a.txt": lines(10), "c.txt": lines(10), "d.txt": lines(10) }), marks = w.marks();
  await turn(marks, async () => {
    await marks.terminal("t", true, 20_000);
    w.put("a.txt", swapLine(w.read("a.txt"), 3, "owner"));
    const first = marks.terminal("t", false);                      // its copy is being saved
    await marks.terminal("t", true, 20_000);                       // another line
    const second = marks.terminal("t", false);                     // and its prompt back too, while the first is still saving
    await first;
    w.put("c.txt", swapLine(w.read("c.txt"), 3, "owner"));         // still before the second one is saved: the owner's
    await second;
    w.put("d.txt", swapLine(w.read("d.txt"), 3, "agent"));
  });
  assert.deepEqual((await undoOf(w, marks)).kept.map(k => k.path), ["a.txt", "c.txt"]);
});

test("a file that cannot be written: everything is as it was; a file changed since the look: nothing is done", async t => {
  const w = sceneWorld(t, { "a.txt": lines(5), "b.txt": lines(5), "c.txt": lines(5) }), marks = w.marks();
  await turn(marks, () => { for (const name of ["a.txt", "b.txt", "c.txt"]) w.put(name, "agent\n"); });
  const record = await undoOf(w, marks), before = (await w.shadow.snapshot()).tree;
  let n = 0;
  await assert.rejects(new UndoJournal(w.shadow, { beforeSwap: async () => { if (++n === 3) throw new Error("disk"); } }).perform(record), /退回原样/);
  assert.equal((await w.shadow.snapshot()).tree, before);
  assert.equal(await new UndoJournal(w.shadow).finish(), false, "nothing is left open");
  w.put("b.txt", "owner\n");
  await assert.rejects(new UndoJournal(w.shadow).perform(record), { code: "SCENE_CHANGED" });
  assert.deepEqual([w.read("a.txt"), w.read("b.txt"), w.read("c.txt")], ["agent\n", "owner\n", "agent\n"]);
});

test("a directory that became a link to somewhere else is not written through", async t => {
  const w = sceneWorld(t, { "dir/a.txt": "a\n" }), marks = w.marks(), outside = join(w.root, "outside");
  mkdirSync(outside); writeFileSync(join(outside, "a.txt"), "agent\n");
  await turn(marks, () => { w.put("dir/a.txt", "agent\n"); });
  const record = await undoOf(w, marks);
  await assert.rejects(new UndoJournal(w.shadow, { beforeSwap: async () => { rmSync(join(w.wt, "dir"), { recursive: true, force: true }); symlinkSync(outside, join(w.wt, "dir")); } }).perform(record));
  assert.equal(existsSync(join(outside, "a.txt")) && !lstatSync(join(outside, "a.txt")).isSymbolicLink(), true);
  assert.notEqual(String(statSync(join(outside, "a.txt")).size), "2");
});

test("a large file is not copied: the Turn says it cannot go back; a repository inside is left alone", async t => {
  const w = sceneWorld(t, { "a.txt": "a\n", "was-large.bin": "x".repeat(3000) }, { fileBytes: 1000, newBytes: 1500 }), marks = w.marks();
  w.put("old-large.bin", "x".repeat(2000)); mkdirSync(join(w.wt, "inner")); w.git("init", "-q", "inner"); w.put("inner/f", "f");
  await turn(marks, () => {
    w.put("a.txt", "agent\n"); w.put("new-large.bin", "x".repeat(2000)); w.put("was-large.bin", "y".repeat(3000));
    for (let i = 0; i < 4; i++) w.put(`part${i}`, `${i}`.repeat(500 + i)); // Together above the other limit.
  });
  const record = await undoOf(w, marks);
  assert.deepEqual(record.kept, ["new-large.bin", "part2", "part3", "was-large.bin"].map(path => ({ path, why: "unsaved" })));
  assert.deepEqual(record.changes.map(c => c.path), ["a.txt", "part0", "part1"]);
  await new UndoJournal(w.shadow).perform(record);
  assert.equal(statSync(join(w.wt, "new-large.bin")).size, 2000);
});

test("a start that takes too long does not hold the Turn, is not taken for one, and the next start is copied", async t => {
  const w = sceneWorld(t), marks = w.marks(), snapshot = w.shadow.snapshot.bind(w.shadow);
  let slow = true;
  w.shadow.snapshot = async () => { if (slow) await new Promise(done => setTimeout(done, 300)); return snapshot(); };
  const from = performance.now();
  assert.equal(await marks.begin("op-1", 50), false);
  assert.ok(performance.now() - from < 200);
  await marks.bound("op-1", "turn-1"); w.put("a.txt", "agent\n"); await marks.ended("turn-1");
  const latest = (await marks.latest())!;
  assert.deepEqual([latest.turnId, latest.marks[0]!.missed], ["turn-1", true]);
  slow = false;
  await turn(marks, () => { w.put("b.txt", "agent\n"); }, "2");
  assert.deepEqual((await undoOf(w, marks)).changes.map(c => c.path), ["b.txt"]);
  // After a restart the same record is read from the disk.
  assert.deepEqual((await w.marks().latest())!.marks.map(m => m.kind), ["start", "bound", "end"]);
});

test("old Turns are dropped by number and their space is given back; removing leaves nothing", async t => {
  const w = sceneWorld(t);
  const { TurnMarks: Marks } = await import("../src/scene/turns.js");
  const marks = new Marks(w.shadow, { now: () => "", note: words => { w.notes.push(words); }, keep: { turns: 3, bytes: 1e9 } });
  const { randomBytes } = await import("node:crypto");
  for (let i = 0; i < 8; i++) await turn(marks, () => { w.put("a.bin", randomBytes(200_000)); }, `${i}`);
  assert.equal((await w.shadow.refs("refs/turns/")).length, 3);
  assert.ok(await w.shadow.bytes() < 5 * 210_000, `${await w.shadow.bytes()} bytes`);
  await w.shadow.remove();
  assert.equal(existsSync(join(w.root, "state", "s")), false);
  assert.deepEqual(w.notes, []);
});
