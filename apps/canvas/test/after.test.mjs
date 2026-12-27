// What an agent wrote in the moment of a change is on the canvas. Then comes the next one, and the canvas looks after what it has moved aside, or a program
// was ended in the middle: that is not to take anything away again either. Beside the agent's there is always something of the person's.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { main } from "../src/cli.mjs";
import { KEPT, MANY, ROOM, past, put, untouched } from "../src/service/aside.mjs";
import { Folder, hash } from "../src/service/folder.mjs";
import { zip } from "../src/picture/zip.mjs";
import { serve } from "../src/service/server.mjs";
import { goesAlong, takeIn } from "../src/service/share.mjs";
import { fresh } from "./kit.mjs";
import { A, B, both, canvas, first, list, mine, once, page, pause, theirs, was } from "./race.mjs";

const LIST = "canvas.json", SENT = "1700000000000-0a0a0a0a", later = page("第一段", "预览最后这样开");
const none = t => { t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" }); }); syncBuiltinESMExports(); return () => { t.mock.restoreAll(); syncBuiltinESMExports(); }; };
/** Every change so far as if it had been made this long ago. */
const older = async (dir, ms) => { const aside = join(dir, ".canvas", "aside"); for (const name of await readdir(aside)) await rename(join(aside, name), join(aside, name.replace(/^\d+/, made => String(Number(made) - ms)))); };
/** The person moves the first board and gives it a name, on the page. */
const moves = async folder => { const { index, indexHash } = await folder.read(); index.boards[A].x = 77; index.boards[A].title = "我起的名"; assert.equal((await folder.save({ index: { value: index, base: indexHash } })).ok, true); };
/** One change that a program was ended in: moved aside, and nothing put there. */
const broken = async (dir, path, real = path) => { const side = join(dir, ".canvas", "aside", `${Date.now()}-0a0a0a0a`), text = await readFile(join(dir, real), "utf8"); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path, real, stamp: "", was: hash(text), now: hash("x") })); await writeFile(join(side, "new"), "x"); await rename(join(dir, real), join(side, "old")); };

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

test("a canvas somebody has sent puts nothing outside itself, and shows nothing from there", async () => {
  const target = await fresh(), sent = async (made, real, how = "file") => { const side = join(made, ".canvas", "aside", SENT); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path: A, real, stamp: "", was: "x", now: "y" })); if (how === "file") await writeFile(join(side, "old"), theirs); else await symlink(how, join(side, "old")); await writeFile(join(side, "new"), "y"); };
  // By its words, by a whole path, over a link, and over one that is called the same but for upper and lower case, which is one file on a Mac.
  for (const [real, link] of [[`${"../".repeat(12)}${target.slice(1)}/new.dc.html`], [`里面/../../${target.split("/").at(-1)}/new.dc.html`], [join(target, "new.dc.html")], ["door/new.dc.html", true], ["DOOR/new.dc.html", true]]) { const { dir, at, text } = await canvas(); if (link) await symlink(target, at("door")); await sent(dir, real); const folder = await Folder.open(dir); await folder.guard(); await folder.read(); assert.deepEqual(readdirSync(target), [], real); assert.equal(await text(A), was); }
  // The board itself is a link, to a file there or to one still to be made.
  for (const there of [true, false]) { const { dir, at } = await canvas(), out = join(target, "new.dc.html"); if (there) await writeFile(out, "别人的"); await rm(at(A)); await symlink(out, at(A)); await sent(dir, A); const folder = await Folder.open(dir); await folder.guard(); await folder.read(); if (there) { assert.equal(await readFile(out, "utf8"), "别人的"); await rm(out); } assert.deepEqual(readdirSync(target), []); }
  // The whole folder of moved-aside files, or one of them, lies elsewhere.
  for (const which of ["aside", `aside/${SENT}`]) { const { dir, at } = await canvas(), away = await fresh(); await sent(away, B); await mkdir(join(at(".canvas"), which, ".."), { recursive: true }); await symlink(join(away, ".canvas", which), join(at(".canvas"), which)); await rm(at(B)); const folder = await Folder.open(dir); await folder.guard(); assert.equal(await folder.text(B), null, which); assert.ok(existsSync(join(away, ".canvas/aside", SENT, "old")), which); assert.equal((await folder.save({ files: [{ path: A, text: mine, base: hash(was), from: was }] })).ok, true); assert.deepEqual(readdirSync(join(away, ".canvas/aside")), [SENT], which); }
  { const { dir, at } = await canvas(), secret = join(target, "secret"); await writeFile(secret, "只有我看"); await rm(at(A)); await sent(dir, A, secret); const folder = await Folder.open(dir); await folder.guard(); assert.equal(await folder.text(A), null); assert.equal(existsSync(at(A)), false); await rm(secret); }
  // What was moved aside is a link: with the person's words over it and without, begun and over, and where nobody can tell which board it was.
  for (const [how, said, begun] of [["with a hand", { hand: true, now: hash(was) }], ["without", {}], ["its time not over", { late: true }], ["not to be told", null], ["begun", {}, true]]) {
    const { dir, at, text, folder: { hand } } = await canvas(), secret = join(target, "secret"), side = join(at(".canvas/aside"), said?.late ? `${Date.now()}-0a0a0a0a` : SENT); await writeFile(secret, "只有我看"); await mkdir(side, { recursive: true });
    await writeFile(join(side, "about.json"), said ? JSON.stringify({ path: A, real: A, stamp: "", was: "x", now: "y", ...said }) : "{"); await symlink(secret, join(side, "old")); if (begun) { await writeFile(join(side, "new"), "x"); await rm(at(A)); }
    if (said?.hand) { await mkdir(at(".canvas/hand")); await writeFile(at(".canvas/hand/list.json"), JSON.stringify({ files: { [A]: { told: true } }, said: [], lost: [] })); for (const which of ["base", "mine"]) await writeFile(hand.file(A, which), was); }
    const folder = await Folder.open(dir); await folder.guard(); await folder.read(); if (begun) assert.equal(existsSync(at(A)), false, how); else { assert.equal(await text(A), was, how); await writeFile(at(A), theirs); }
    assert.equal(await readFile(secret, "utf8"), "只有我看", how); assert.deepEqual(readdirSync(dir, { recursive: true }).filter(name => name.includes("replaced/")), [], how); await rm(secret);
  }
  // The whole side folder lies elsewhere, beside somebody's own things in a folder of the same name.
  { const { dir, at, save } = await canvas(), own = join(target, "aside", "2024-trip"); await mkdir(own, { recursive: true }); await writeFile(join(own, "old"), "照片"); await symlink(target, at(".canvas")); assert.equal((await save(mine, was)).ok, true); await (await Folder.open(dir)).guard(); assert.equal(await readFile(join(own, "old"), "utf8"), "照片"); for (const name of readdirSync(target)) await rm(join(target, name), { recursive: true }); }
  { const { dir, at } = await canvas(); await mkdir(at(".canvas")); await symlink(target, at(".canvas/replaced")); await sent(dir, "../x"); await older(dir, 0); await (await Folder.open(dir)).guard().catch(() => undefined); assert.deepEqual(readdirSync(target), []); }
  // In a zip: what lies there is not even taken out of it.
  const { folder, dir, text } = await canvas(), file = join(await fresh(), "back.zip"), all = await goesAlong(folder), body = value => Buffer.from(value); await writeFile(file, zip([{ name: LIST, body: body(JSON.stringify(list())) }, { name: B, body: body(was) }, ...all.map(({ path, body }) => ({ name: path, body })), { name: `.canvas/aside/${SENT}/about.json`, body: body(JSON.stringify({ path: A, real: A, stamp: "", was: "x", now: "y" })) }, { name: `.canvas/aside/${SENT}/old`, body: body(theirs) }, { name: `.canvas/aside/${SENT}/new`, body: body("y") }, { name: `.Canvas/Aside/${SENT}/about.json`, body: body(JSON.stringify({ path: A, real: A, stamp: "", was: "x", now: "y" })) }, { name: `.Canvas/Aside/${SENT}/old`, body: body(theirs) }, { name: `.Canvas/Aside/${SENT}/new`, body: body("y") }]));
  assert.equal(await main(["merge", dir, file]), 0); assert.equal(existsSync(join(dir, A)), false, "they had taken it away"); assert.ok(await text(B));
});
test("what the person has moved is remembered on, whenever an older list comes; what a command has moved is not taken for the person's", async () => {
  const old = JSON.stringify(list()), place = async ({ index }) => { const { boards } = await index(); return [boards[A].x, boards[A].title]; };
  // Between the look at what is the person's and the reading of the list.
  { const one = await canvas(), { folder, at } = one; await moves(folder); const { read } = folder; folder.read = async function () { folder.read = read; writeFileSync(at(LIST), old); return read.call(folder); }; await folder.changeIndex(({ index }) => { index.boards[B].y = 900; }); await folder.guard(); assert.deepEqual(await place(one), [77, "我起的名"]); assert.equal((await one.index()).boards[B].y, 900); }
  // Right after the command has written.
  { const one = await canvas(), { folder, at } = one; await moves(folder); const { put } = folder; folder.put = async function (...given) { const went = await put.apply(folder, given); if (given[0] === LIST) { folder.put = put; writeFileSync(at(LIST), old); } return went; }; await folder.changeIndex(({ index }) => { index.boards[B].y = 900; }); await folder.guard(); assert.deepEqual(await place(one), [77, "我起的名"]); const said = (await folder.byHand()).join("\n"); assert.match(said, /我起的名/); assert.equal(said.includes("乙"), false, said); }
  { const one = await canvas(), { folder, at } = one; await moves(folder); await folder.changeIndex(({ index }) => { index.boards[A].x = 300; }); await writeFile(at(LIST), old); await folder.guard(); assert.deepEqual(await place(one), [0, "我起的名"]); }
  // Only half of it is there yet.
  const one = await canvas(), { folder, at } = one, agents = JSON.stringify(list({ notes: { n1: { kind: "text", x: 5, y: 5, text: "它写的便条" } } })); let wrote = pause(0); const { put } = folder; folder.put = (...given) => { folder.put = put; const file = fs.openSync(at(LIST), "w"); fs.writeSync(file, agents.slice(0, 90)); wrote = pause(50).then(() => { fs.writeSync(file, agents.slice(90)); fs.closeSync(file); }); return put.apply(folder, given); };
  await folder.changeIndex(({ index }) => { index.boards[B].y = 900; }); await wrote; const now = await one.index(); assert.deepEqual([now.boards[B].y, now.notes.n1?.text], [900, "它写的便条"]);
});
test("what the person wrote into a board is remembered on when the other side's changes come into it", async () => {
  const hers = was.replace("</div>", "<p>她加的</p></div>"), all = both.replace("</div>", "<p>她加的</p></div>");
  for (const when of ["before it is read", "afterwards"]) {
    const { folder, at, text, save } = await canvas(), dir = await fresh(); await writeFile(join(dir, LIST), JSON.stringify(list())); for (const path of [A, B]) await writeFile(join(dir, path), was); for (const { path, body } of await goesAlong(folder)) { await mkdir(join(dir, path, ".."), { recursive: true }); await writeFile(join(dir, path), body); }
    await writeFile(join(dir, A), hers); const other = await Folder.open(dir); await goesAlong(other); await save(mine, was); await folder.sure("合之前", "智能体");
    if (when === "afterwards") { await takeIn(folder, other, "小李"); await writeFile(at(A), theirs.replace("</div>", "<p>她加的</p></div>")); }
    else { const { changeIndex } = folder; folder.changeIndex = work => { folder.changeIndex = changeIndex; const { read } = folder; let first = true; folder.read = async function () { if (first) { first = false; folder.read = read; writeFileSync(at(A), theirs); } return read.call(folder); }; return changeIndex.call(folder, work); }; await takeIn(folder, other, "小李"); }
    await folder.guard(); assert.equal(await text(A), all, when);
  }
});
test("a board that is gone costs nothing, and one that cannot be put right holds up no other", async () => {
  { const { folder, at, dir, save } = await canvas(); let from = was; for (let i = 0; i < 12; i++) { const next = page(`写到 ${i}`, "预览怎么开"); await save(next, from); from = next; } await rm(at(A)); const { bytes } = folder; let asked = 0; folder.bytes = path => { asked++; return bytes.call(folder, path); };
    await folder.list(); assert.equal(asked, 1); await older(dir, 60_000); await folder.list(); assert.equal(asked, 1, "long over"); }
  // Its folder is a file by now.
  { const { folder, at, dir, save } = await canvas(), path = "里面/S.dc.html"; await mkdir(at("里面")); await writeFile(at(path), was); assert.equal((await folder.save({ files: [{ path, text: mine, base: hash(was), from: was }] })).ok, true); await rm(at("里面"), { recursive: true }); await writeFile(at("里面"), "");
    assert.equal((await save(first, was)).ok, true); await older(dir, 2 * KEPT); assert.equal((await save(mine, first)).ok, true); assert.deepEqual(await readdir(join(dir, ".canvas", "aside")).then(names => names.length), 1); }
  // Whatever else goes wrong with it: the others are saved, and in the end it is kept.
  { const { folder, dir, save } = await canvas(); await folder.ownSide(); await broken(dir, B); const { mend } = folder; folder.mend = (one, ...more) => { if (one.path === B) throw new Error("EIO"); return mend.call(folder, one, ...more); }; assert.equal((await save(first, was)).ok, true);
    await older(dir, 2 * KEPT); assert.equal((await save(mine, first)).ok, true); const said = (await folder.byHand()).join("\n"), where = /放不回去，另一份放在 (\S+)/.exec(said)?.[1]; assert.ok(where, said); assert.equal(readFileSync(join(dir, where), "utf8"), was); }
  // Nobody knows of what it was: in the end it is kept.
  const { folder, dir } = await canvas(), side = join(dir, ".canvas", "aside", `${Date.now()}-0a0a0a0a`); await folder.ownSide(); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), ""); await writeFile(join(side, "old"), theirs); await folder.guard(); assert.ok(existsSync(side)); await older(dir, 2 * KEPT); const said = (await folder.byHand()).join("\n"), where = /不知道是哪一块的，另一份放在 (\S+)/.exec(said)?.[1]; assert.ok(where, said); assert.equal(readFileSync(join(dir, where), "utf8"), theirs);
});
test("a program that had the list open writes it after a command, though the person had moved something before: the command's stands, theirs is kept beside", async () => {
  for (const opened of ["before the person", "before the command"]) {
    const { folder, at, dir, index } = await canvas(); if (opened === "before the command") await moves(folder); const file = fs.openSync(at(LIST), "r+"); if (opened === "before the person") await moves(folder); await folder.changeIndex(({ index }) => { index.boards[B].y = 900; }); fs.ftruncateSync(file, 0); fs.writeSync(file, JSON.stringify(list({ title: "它的" })), 0); fs.closeSync(file);
    const said = (await folder.byHand()).join("\n"), where = /另一份放在 (\S+)/.exec(said)?.[1], { boards } = await index(); assert.deepEqual([boards[A].x, boards[B].y], [77, 900], opened); assert.ok(where, said); assert.equal(JSON.parse(readFileSync(join(dir, where), "utf8")).title, "它的");
  }
});
test("on a drive that knows no second name: ended while it copied, or with no room left, the board is whole again", async t => {
  const over = none(t), copy = fs.copyFileSync; let how = "";
  t.mock.method(fs, "copyFileSync", (from, to, ...more) => { if (how === "full") throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); return copy(from, to, ...more); }); syncBuiltinESMExports();
  try {
    for (const rest of ["new", "old"]) { const { folder, at, dir, text } = await canvas(); await folder.ownSide(); await broken(dir, A); const [name] = readdirSync(join(dir, ".canvas", "aside")), side = join(dir, ".canvas", "aside", name); await writeFile(join(side, "new"), `${mine}<!-- 长一点 -->`); await writeFile(at(A), (rest === "new" ? mine : was).slice(0, 60)); await (await Folder.open(dir)).guard(); assert.equal(await text(A), was, rest); }
    const { text, save } = await canvas(); how = "full"; await assert.rejects(save(mine, was), /ENOSPC/); how = ""; assert.equal(await text(A), was); assert.equal((await save(mine, was)).ok, true); assert.equal(await text(A), mine);
  } finally { over(); }
  // Where a file can have two, half of one is what somebody is writing there.
  const { folder, at, dir, text } = await canvas(); await folder.ownSide(); await broken(dir, A); await writeFile(at(A), was.slice(0, 60)); await folder.guard(); assert.equal(await text(A), was.slice(0, 60));
});
test("whether it was written into since is told by its time, unless that is of the same moment", async () => {
  { const { folder, at, text, save } = await canvas(); await utimes(at(A), new Date(), new Date(Date.now() - 5000)); const file = fs.openSync(at(A), "r+"); await save(mine, was); await folder.guard(); fs.ftruncateSync(file, 0); fs.writeSync(file, theirs, 0); fs.closeSync(file); await folder.guard(); assert.equal(await text(A), both); }
  const dir = await fresh(); await writeFile(join(dir, "old"), "x"); const { size, mtimeMs } = fs.statSync(join(dir, "old")), one = { dir, path: A, real: A, was: "a", now: "b", hand: true, stamp: `${size} ${mtimeMs}`, state: "10", begun: false };
  assert.deepEqual([500, 50, -3].map(after => untouched({ ...one, at: mtimeMs + after })), [true, false, false]); assert.equal(untouched({ ...one, at: mtimeMs + 500, stamp: `${size} ${mtimeMs - 1}` }), false);
});
test("two looks that find nothing are two different ones when a change was ended in between", async t => {
  const { folder, at, dir } = await canvas(), aside = join(dir, ".canvas", "aside"), side = join(aside, `${Date.now()}-0a0a0a0a`); await folder.ownSide(); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path: A, real: A, stamp: "", was: hash(was), now: "x" })); await writeFile(join(side, "new"), "x"); await rename(at(A), join(dir, "weg"));
  const real = fs.readdirSync; let looks = 0; t.mock.method(fs, "readdirSync", (...given) => { if (given[0] === aside && ++looks === 2) { fs.renameSync(join(dir, "weg"), at(A)); fs.rmSync(join(side, "new")); } return real(...given); }); syncBuiltinESMExports();
  try { assert.equal(await folder.text(A), was); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
test("where nothing can be moved to, both looks count; a picture asked for while it is changed comes as it is", async t => {
  const { at, text, save } = await canvas(), real = { rename: fs.renameSync, write: fs.writeFileSync }; await save(first, was); let agent = 1;
  t.mock.method(fs, "renameSync", (from, to) => { if (/aside/.test(to)) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" }); return real.rename(from, to); }); t.mock.method(fs, "writeFileSync", (to, ...more) => { real.write(to, ...more); if (/\.tmp$/.test(String(to)) && agent-- === 1) real.write(at(A), theirs); }); syncBuiltinESMExports();
  try { assert.equal((await save(mine, first)).ok, true); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); } assert.equal(agent < 1, true); assert.equal(await text(A), both);
  const one = await canvas(), picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0, 0x80]); await writeFile(one.at("p.png"), picture); const service = await serve(one.folder);
  try { const { pass } = await (await fetch(`${service.url}api/state`)).json(); await broken(one.dir, "p.png"); const [name] = readdirSync(join(one.dir, ".canvas", "aside")); const asked = fetch(`${new URL(service.url).origin}/files/${pass}/p.png`); await pause(40); const old = join(one.dir, ".canvas", "aside", name, "old"); if (existsSync(old) && !existsSync(one.at("p.png"))) fs.linkSync(old, one.at("p.png")); assert.deepEqual(Buffer.from(await (await asked).arrayBuffer()), picture); } finally { await service.close(); }
});
test("what the agent writes away knowingly stands only once it has heard that it was put back before; and stays in a version", async () => {
  const { folder, at, text, save } = await canvas(), older = async () => { await writeFile(at(A), theirs); await folder.guard(); };
  await save(mine, was); assert.match((await folder.byHand()).join("\n"), /我写的话/);
  // It writes from its old copy three times before it listens again: each time the person's is put back.
  for (let i = 0; i < 3; i++) { await older(); assert.equal(await text(A), both, `time ${i + 1}`); }
  // One more comes in the very moment in which it is being told.
  { const { hand } = folder, { tell } = hand; hand.tell = async function () { writeFileSync(at(A), theirs); await pause(20); return tell.call(hand); }; assert.match((await folder.byHand()).join("\n"), /再写一次，这回算数/); hand.tell = tell; await folder.guard(); assert.equal(await text(A), both, "written before it had heard"); }
  await folder.byHand(); await pause(20); const count = (await folder.versions()).length; await older(); assert.equal(await text(A), theirs, "now it is meant"); await older(); assert.equal(await text(A), theirs);
  const versions = await folder.versions(); assert.equal(versions.length, count + 1); assert.ok(readdirSync(at(".canvas/texts")).some(name => readFileSync(at(`.canvas/texts/${name}`), "utf8") === both), "it can be found again");
});
test("the list as the person had it is the version's own list: going back to that brings their places, and no board called like the list", async () => {
  const one = await canvas(), { folder, at } = one, old = JSON.stringify(list()), stale = async () => { await writeFile(at(LIST), old); await folder.guard(); }, place = async () => { const { boards } = await one.index(); return [boards[A].x, boards[A].title]; };
  await moves(folder); await folder.byHand(); await stale(); assert.deepEqual(await place(), [77, "我起的名"]); await folder.byHand(); await pause(20); await stale(); assert.deepEqual(await place(), [0, "甲"], "now it is meant");
  const { n, index: kept, files } = (await folder.versions()).at(-1); assert.deepEqual([kept.boards[A].x, kept.boards[A].title], [77, "我起的名"]); assert.deepEqual(Object.keys(files).sort(), [A, B]); await folder.restore(n, [], "使用者"); assert.deepEqual(await place(), [77, "我起的名"]); const now = await folder.read(); assert.deepEqual(Object.keys(now.index.boards).sort(), [A, B]); assert.deepEqual(now.trouble, []);
  // Put there under an older time, as `mv` of an earlier draft does: it came after it was heard, and counts.
  const two = await canvas(); await two.save(mine, was); await two.folder.byHand(); const draft = join(two.dir, "draft.txt"), anew = async () => { await writeFile(draft, theirs); await utimes(draft, 1, 1); await rename(draft, two.at(A)); await two.folder.guard(); }; await anew(); assert.equal(await two.text(A), both); await two.folder.byHand(); await pause(20); await anew(); assert.equal(await two.text(A), theirs);
});
test("a board that is a link: taken away, the link goes and not what it leads to; one that leads to nothing can be written, and to outside nothing is", async () => {
  { const { folder, at, text, dir } = await canvas(); await writeFile(at("真的.html"), was); await rm(at(A)); await symlink("真的.html", at(A)); await folder.remove([A], "智能体"); assert.equal(await text("真的.html"), was); assert.equal(fs.lstatSync(at(A), { throwIfNoEntry: false }), undefined); assert.equal(await folder.text(A), null);
    await symlink(B, at(A)); await folder.remove([A], "智能体"); assert.equal(await text(B), was); assert.deepEqual(Object.keys((await folder.read()).files).sort(), [B, "真的.html"]); assert.deepEqual(readdirSync(join(dir, ".canvas"), { recursive: true, withFileTypes: true }).filter(item => item.isSymbolicLink()), []); }
  { const { folder, at, text } = await canvas(); await rm(at(A)); await symlink("weg.html", at(A)); assert.equal((await folder.save({ files: [{ path: A, text: mine, base: null, from: null }] })).ok, true); assert.equal(await text(A), mine); assert.equal(existsSync(at("weg.html")), false); }
  { const { dir, at } = await canvas(), away = join(await fresh(), "x.html"); await writeFile(away, was); await rm(at(A)); await symlink(away, at(A)); await assert.rejects(put(dir, A, was, mine), { code: "PATH" }); assert.equal(await readFile(away, "utf8"), was); }
});
