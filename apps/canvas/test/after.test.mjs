// What an agent wrote in the moment of a change is on the canvas. Then comes the next one, and the canvas looks after what it has moved aside, or a program
// was ended in the middle: that is not to take anything away again either. Beside the agent's there is always something of the person's.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { main } from "../src/cli.mjs";
import { KEPT, MANY, ROOM, past, put } from "../src/service/aside.mjs";
import { Folder, hash } from "../src/service/folder.mjs";
import { goesAlong, takeIn } from "../src/service/share.mjs";
import { fresh } from "./kit.mjs";
import { A, B, both, canvas, first, list, mine, once, page, theirs, was } from "./race.mjs";

const LIST = "canvas.json", later = page("第一段", "预览最后这样开");
const none = t => { t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" }); }); syncBuiltinESMExports(); return () => { t.mock.restoreAll(); syncBuiltinESMExports(); }; };
/** Every change so far as if it had been made this long ago. */
const older = async (dir, ms) => { const aside = join(dir, ".canvas", "aside"); for (const name of await readdir(aside)) await rename(join(aside, name), join(aside, name.replace(/^\d+/, made => String(Number(made) - ms)))); };
/** The person moves the first board and gives it a name, on the page. */
const moves = async folder => { const { index, indexHash } = await folder.read(); index.boards[A].x = 77; index.boards[A].title = "我起的名"; assert.equal((await folder.save({ index: { value: index, base: indexHash } })).ok, true); };
/** One change that a program was ended in: moved aside, and nothing put there. */
const broken = async (dir, path, real = path) => { const side = join(dir, ".canvas", "aside", `${Date.now()}-x`), text = await readFile(join(dir, real), "utf8"); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path, real, stamp: "", was: hash(text), now: hash("x") })); await writeFile(join(side, "new"), "x"); await rename(join(dir, real), join(side, "old")); };

test("an agent writes twice in one moment: the later one stands, and is not taken away by the earlier one afterwards", async t => {
  { const { folder, at, text, save } = await canvas(); await save(mine, was); await writeFile(at(A), was.replace("怎么开", "先这样开"));
    let twice = 0; const real = { rename: fs.renameSync, link: fs.linkSync }; t.mock.method(fs, "renameSync", (...given) => { if (given[0] === at(A) && !twice) { twice = 1; writeFileSync(at(A), theirs); } return real.rename(...given); }); t.mock.method(fs, "linkSync", (...given) => { if (given[1] === at(A) && twice === 1) { twice = 2; writeFileSync(at(A), later); } return real.link(...given); }); syncBuiltinESMExports();
    await folder.guard(); t.mock.restoreAll(); syncBuiltinESMExports(); assert.equal(twice, 2);
    for (const _ of [1, 2, 3]) { assert.equal(await text(A), page("我写的话，又加一句", "预览最后这样开")); await folder.guard(); } }
  const { folder, at, index } = await canvas(), note = n => JSON.stringify(list({ notes: Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, { kind: "text", x: i, y: 5, text: "它写的便条" }])) }));
  let twice = 0; const real = { rename: fs.renameSync, link: fs.linkSync }; t.mock.method(fs, "renameSync", (...given) => { if (given[0] === at(LIST) && !twice) { twice = 1; writeFileSync(at(LIST), note(1)); } return real.rename(...given); }); t.mock.method(fs, "linkSync", (...given) => { if (given[1] === at(LIST) && twice === 1) { twice = 2; writeFileSync(at(LIST), note(2)); } return real.link(...given); }); syncBuiltinESMExports();
  await folder.changeIndex(({ index }) => { index.boards[A].y = 900; }); t.mock.restoreAll(); syncBuiltinESMExports(); assert.equal(twice, 2);
  for (const _ of [1, 2]) { const now = await index(); assert.deepEqual([now.boards[A].y, Object.keys(now.notes)], [900, ["n0", "n1"]]); await folder.guard(); }
});
test("on a drive that knows no second name, too, what was put back once does not come over what is newer", async t => {
  const over = none(t), { folder, at, index, text, save } = await canvas(), real = fs.renameSync, agents = JSON.stringify(list({ notes: { n1: { kind: "text", x: 5, y: 5, text: "它写的便条" } } })); let left = 2;
  t.mock.method(fs, "renameSync", (...given) => { if (left && given[0] === at(left === 2 ? LIST : A)) writeFileSync(given[0], left-- === 2 ? agents : theirs); return real(...given); }); syncBuiltinESMExports();
  try {
    await folder.changeIndex(({ index }) => { index.boards[A].y = 900; }); await save(mine, was); assert.equal(left, 0);
    for (const _ of [1, 2]) { const now = await index(); assert.deepEqual([now.boards[A].y, now.notes.n1?.text, await text(A)], [900, "它写的便条", both]); await folder.guard(); }
  } finally { over(); }
});
test("what the person has moved on the wall stays when an agent writes an older list, in the moment of a command and after it", async t => {
  const { folder, at, index } = await canvas(); await moves(folder); const agents = JSON.stringify(list({ notes: { n1: { kind: "text", x: 5, y: 5, text: "它写的便条" } } }));
  const over = once(t, "renameSync", at(LIST), () => writeFileSync(at(LIST), agents)); await folder.changeIndex(({ index }) => { index.boards[B].y = 900; }); over();
  const now = await index(); assert.deepEqual([now.boards[A].x, now.boards[A].title, now.boards[B].y, now.notes.n1?.text], [77, "我起的名", 900, "它写的便条"]);
  { const { folder, at, index } = await canvas(); await moves(folder); await folder.changeIndex(({ index }) => { index.boards[B].y = 900; }); await writeFile(at(LIST), JSON.stringify(list())); await folder.guard(); const now = await index(); assert.deepEqual([now.boards[A].x, now.boards[A].title], [77, "我起的名"]); }
  // What the command itself has changed is not put back.
  { const { folder, at, index } = await canvas(); await moves(folder); await folder.changeIndex(({ index }) => { index.boards[A].x = 300; }); await writeFile(at(LIST), JSON.stringify({ ...await index(), launch: null })); await folder.guard(); assert.equal((await index()).boards[A].x, 300); assert.equal((await folder.byHand()).join().includes("挪了"), false); }
});
test("the person's words in a board that was to go, or to be as it was, are remembered when it stays because an agent has just written it", async t => {
  const stands = async ({ folder, text }) => { await folder.guard(); assert.equal(await text(A), both); };
  { const one = await canvas(); await one.save(mine, was); const over = once(t, "renameSync", one.at(A), () => writeFileSync(one.at(A), theirs)); await assert.rejects(one.folder.remove([A], "智能体"), /没有撤/); over(); await stands(one); }
  { const one = await canvas(); const { n } = await one.folder.sure("开头", "智能体"); await one.save(mine, was); const over = once(t, "renameSync", one.at(A), () => writeFileSync(one.at(A), theirs)); await assert.rejects(one.folder.restore(n, [A], "智能体"), /没有退/); over(); await stands(one); }
  const one = await canvas(), dir = await fresh(), hers = list(); hers.boards[A].title = "她起的名"; hers.boards[A].x = 5555; await writeFile(join(dir, LIST), JSON.stringify(list())); for (const path of [A, B]) await writeFile(join(dir, path), was);
  for (const { path, body } of await goesAlong(one.folder)) { await mkdir(join(dir, path, ".."), { recursive: true }); await writeFile(join(dir, path), body); }
  await writeFile(join(dir, A), was.replace("</div>", "<p>她加的</p></div>")); await writeFile(join(dir, LIST), JSON.stringify(hers)); const other = await Folder.open(dir); await goesAlong(other); await one.save(mine, was);
  const over = once(t, "renameSync", one.at(A), () => writeFileSync(one.at(A), theirs)), said = await takeIn(one.folder, other, "小李"); over(); assert.match(said.clash.join(), /再合一次/); assert.equal(said.came.join().includes("她起的名"), false); await stands(one);
  // The name and the place she gave it come with the board, the next time.
  await takeIn(one.folder, other, "小李"); const { boards } = await one.index(); assert.deepEqual([boards[A].title, boards[A].x], ["她起的名", 5555]); assert.equal(await one.text(A), both.replace("</div>", "<p>她加的</p></div>"));
});
test("what an agent writes into the list while a command puts a board there: its board's place, its page, its order; where both changed the same, theirs is kept beside", async t => {
  const C = "C.dc.html";
  { const { folder, at, index, dir } = await canvas(); await writeFile(at(C), was); const agents = list({ order: [A, B, C] }); agents.boards[C] = { x: 4000, y: 4000, w: 500, h: 400, title: "它起的名" };
    const over = once(t, "renameSync", at(LIST), () => writeFileSync(at(LIST), JSON.stringify(agents))); assert.equal(await main(["add", dir, "D.dc.html", "--title", "丁"]), 0); over(); const { boards } = await index(); assert.deepEqual([boards[C]?.x, boards[C]?.title, boards["D.dc.html"]?.title], [4000, "它起的名", "丁"]); assert.deepEqual(await folder.byHand(), []); }
  { const { folder, at, index, dir } = await canvas(), agents = list({ pages: [{ id: "p1", name: "第 1 页" }, { id: "p9", name: "它的页" }], order: [B, A] }); agents.boards[B].page = "p9";
    const over = once(t, "renameSync", at(LIST), () => writeFileSync(at(LIST), JSON.stringify(agents))); assert.equal(await main(["add", dir, "D.dc.html", "--page", "新页"]), 0); over(); const now = await index(); assert.ok(["它的页", "新页"].every(name => now.pages.some(page => page.name === name)), JSON.stringify(now.pages)); assert.equal(now.boards[B].page, "p9"); assert.deepEqual(now.order, [B, A, "D.dc.html"]); assert.deepEqual(await folder.byHand(), []); }
  const { folder, at, index, dir } = await canvas(), agents = list({ order: [B, A] }); agents.boards[B].x = 1400; const over = once(t, "renameSync", at(LIST), () => writeFileSync(at(LIST), JSON.stringify(agents))); await folder.changeIndex(({ index }) => { index.boards[B].x = 900; }); over();
  assert.deepEqual([(await index()).boards[B].x, (await index()).order], [900, [B, A]]); const said = (await folder.byHand()).join("\n"), where = /同一处（“乙”）.*另一份放在 (\S+)/.exec(said)?.[1]; assert.ok(where, said); assert.equal(JSON.parse(readFileSync(join(dir, where), "utf8")).boards[B].x, 1400);
});
test("a program was ended in the middle of a change: it is put right, or kept and said, and holds up nothing else", async () => {
  // Its folder has gone since.
  { const { folder, at, dir, save } = await canvas(), path = "里面/S.dc.html"; await folder.ownSide(); await mkdir(at("里面")); await writeFile(at(path), theirs); await broken(dir, path); await rm(at("里面"), { recursive: true });
    for (const [next, from] of [[first, was], [mine, first]]) assert.equal((await save(next, from)).ok, true); const said = (await folder.byHand()).join("\n"), where = /放不回去，另一份放在 (\S+)/.exec(said)?.[1]; assert.ok(where, said); assert.equal(readFileSync(join(dir, where), "utf8"), theirs); }
  // The list is a link to a file elsewhere in the folder, and nobody came for a long time.
  { const { folder, at, dir, index } = await canvas(); await folder.ownSide(); await mkdir(at("放这")); await rename(at(LIST), at("放这/list.json")); await symlink("放这/list.json", at(LIST)); await broken(dir, LIST, "放这/list.json"); assert.equal(existsSync(at(LIST)), false); await older(dir, 2 * KEPT);
    const { index: seen, trouble } = await (await Folder.open(dir)).read(); assert.deepEqual([seen.title, trouble], ["一张", []]); assert.deepEqual((await index()).boards, list().boards); }
  // Who has it open reads what was moved aside, however long nobody puts it right.
  const { folder, dir } = await canvas(); await folder.ownSide(); await broken(dir, A); assert.equal(await folder.text(A), was);
});
test("found nothing, and by the time one asks why it is over: that is no board that is gone", async t => {
  const { folder, at, dir } = await canvas(); await folder.ownSide(); await broken(dir, A); const [side] = readdirSync(join(dir, ".canvas", "aside")).map(name => join(dir, ".canvas", "aside", name)), over = once(t, "readdirSync", join(dir, ".canvas", "aside"), () => { fs.linkSync(join(side, "old"), at(A)); fs.rmSync(side, { recursive: true }); });
  const text = await folder.text(A); over(); assert.equal(text, was);
  // Writing that comes to nothing never looks, on its way out, as it did on its way in.
  const states = new Set(), aside = join(dir, ".canvas", "aside"), look = () => { for (const name of readdirSync(aside)) states.add(["old", "new"].map(file => existsSync(join(aside, name, file)) ? 1 : 0).join("")); }, real = fs.unlinkSync; t.mock.method(fs, "unlinkSync", file => { real(file); states.clear(); look(); assert.equal(states.has("01"), false, "moved aside, and looks as if it had not begun"); }); syncBuiltinESMExports();
  try { assert.equal(await put(dir, A, "etwas anderes", theirs), false); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
test("reading what was moved aside fails, or there is no room: the board is where it was", async t => {
  for (const [call, code] of [["readFileSync", "EMFILE"], ["writeFileSync", "ENOSPC"]]) {
    const { folder, at, text, save } = await canvas(), real = fs[call]; await save(first, was); let done = 0;
    // The second needs a writing that does not fit, so that something is written down after the moving.
    t.mock.method(fs, call, (...given) => { if (/aside.*(old|about\.json)$/.test(String(given[0])) && (call === "writeFileSync" || !existsSync(at(A))) && !done++) throw Object.assign(new Error(code), { code }); return real(...given); }); syncBuiltinESMExports();
    try { await assert.rejects(put(folder.root, A, call === "readFileSync" ? first : "anders", mine), new RegExp(code)); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    assert.equal(done, 1, call); assert.equal(await text(A), first, call); await folder.guard(); assert.equal(await text(A), first, call);
  }
});
test("a program that had the board open for minutes writes into the one that is gone: it is still found; what is kept has its bounds", async () => {
  { const { folder, at, dir, text, save } = await canvas(), file = fs.openSync(at(A), "r+"); await save(mine, was); await older(dir, KEPT / 2); await folder.guard(); fs.ftruncateSync(file, 0); fs.writeSync(file, theirs, 0); fs.closeSync(file); await folder.guard(); assert.equal(await text(A), both); }
  // Another agent has written it since, and the person's words are in that one: the newer one stays.
  { const { folder, at, dir, text, save } = await canvas(), file = fs.openSync(at(A), "r+"), stands = page("我写的话", "预览这样开"); await save(first, was); await writeFile(at(A), theirs); await folder.guard(); assert.equal(await text(A), stands);
    fs.ftruncateSync(file, 0); fs.writeSync(file, later, 0); fs.closeSync(file); const said = (await folder.byHand()).join("\n"), where = /另一份放在 (\S+)/.exec(said)?.[1]; assert.equal(await text(A), stands); assert.ok(where, said); assert.equal(readFileSync(join(dir, where), "utf8"), later); }
  // Over what a merge or a command has written, where nobody would put that back: beside it, and said. The program goes on writing into just that one.
  { const { folder, at, dir, text, index } = await canvas(), file = fs.openSync(at(LIST), "a+"), agents = list({ title: "它的" }); await folder.changeIndex(({ index }) => { index.boards[B].y = 900; }); fs.ftruncateSync(file, 0); fs.appendFileSync(file, JSON.stringify(agents)); const said = (await folder.byHand()).join("\n"), where = /另一份放在 (\S+)/.exec(said)?.[1];
    assert.equal((await index()).boards[B].y, 900); assert.ok(where, said); fs.appendFileSync(file, "\n还在写"); fs.closeSync(file); assert.match(readFileSync(join(dir, where), "utf8"), /它的.*还在写/s); assert.equal(await text(A), was); }
  const one = (n, ago, size = 10, state = "10") => ({ dir: String(n), at: Date.now() - ago, path: A, real: A, was: "a", now: "b", stamp: `${size} 1`, state, begun: false }), count = all => past(all).size;
  assert.equal(count(Array.from({ length: MANY + 7 }, (_, i) => one(i, 60_000 - i))), 7); assert.equal(count(Array.from({ length: MANY + 7 }, (_, i) => one(i, 500))), 0, "a moment ago"); assert.equal(count([one(1, 60_000), one(2, 50_000, ROOM), one(3, 40_000)]), 2); assert.equal(count([one(1, KEPT + 1), one(2, KEPT / 2), one(3, 60_000, 10, "00")]), 2);
});
test("where nothing can be moved to, or the list is a link to outside, it is still saved, and what was just written is seen", async t => {
  { const { at, text, save } = await canvas(), real = fs.renameSync; await save(first, was); let agent = 1; t.mock.method(fs, "renameSync", (from, to) => { if (/aside/.test(to)) { if (agent-- === 1) writeFileSync(at(A), theirs); throw Object.assign(new Error("EXDEV"), { code: "EXDEV" }); } return real(from, to); }); syncBuiltinESMExports();
    try { assert.equal((await save(mine, first)).ok, true); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); } assert.equal(await text(A), both); }
  const { folder, at, dir, index } = await canvas(), away = join(await fresh(), "list.json"), text = JSON.stringify(list()); await rm(at(LIST)); await writeFile(away, text); await symlink(away, at(LIST)); await (await Folder.open(dir)).changeIndex(({ index }) => { index.boards[B].y = 900; }); assert.equal((await index()).boards[B].y, 900); assert.equal(await readFile(away, "utf8"), text, "what lies elsewhere is not touched"); assert.equal((await folder.read()).index.boards[B].y, 900);
});
