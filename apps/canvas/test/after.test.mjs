// What an agent wrote in the moment of a change is on the canvas. Then comes the next one, and the canvas looks after what it has moved aside, or a program
// was ended in the middle: that is not to take anything away again either. Beside the agent's there is always something of the person's.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { main } from "../src/cli.mjs";
import { blankBoard, blankTable } from "../src/board/format.mjs";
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
const broken = async (dir, path) => { const side = join(dir, ".canvas", "aside", `${Date.now()}-0a0a0a0a`), text = await readFile(join(dir, path), "utf8"); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path, stamp: "", was: hash(text), now: hash("x") })); await writeFile(join(side, "new"), "x"); await rename(join(dir, path), join(side, "old")); };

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
  // The list, and nobody came for a long time.
  { const { folder, at, dir, index } = await canvas(); await folder.ownSide(); await broken(dir, LIST); assert.equal(existsSync(at(LIST)), false); await older(dir, 2 * KEPT);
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
  const one = (n, ago, size = 10, state = "10") => ({ dir: String(n), at: Date.now() - ago, path: A, was: "a", now: "b", stamp: `${size} 1`, state, begun: false }), count = all => past(all).size;
  assert.equal(count(Array.from({ length: MANY + 7 }, (_, i) => one(i, 60_000 - i))), 7); assert.equal(count(Array.from({ length: MANY + 7 }, (_, i) => one(i, 500))), 0, "a moment ago"); assert.equal(count([one(1, 60_000), one(2, 50_000, ROOM), one(3, 40_000)]), 2); assert.equal(count([one(1, KEPT + 1), one(2, KEPT / 2), one(3, 60_000, 10, "00")]), 2);
});
test("where nothing can be moved to it says so, and what stood there stands as it was", async t => {
  const { at, dir, text, save } = await canvas(), real = fs.renameSync; await save(first, was); t.mock.method(fs, "renameSync", (from, to) => { if (/aside/.test(to)) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" }); return real(from, to); }); syncBuiltinESMExports();
  try { await assert.rejects(save(mine, first), /另一块盘上.*A\.dc\.html 没有存，原来的没动/); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.equal(await text(A), first); assert.equal((await save(mine, first)).ok, true); assert.equal(readdirSync(dir).some(name => /tmp$/.test(name)), false);
});

const LINKED = /：这是个链接，画布里只认普通文件和普通文件夹。要改请改它指的那份/;
/** All that lies in a folder, and what each holds. */
const whole = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).map(item => join(item.parentPath, item.name)).sort().map(at => fs.lstatSync(at).isFile() ? [at, readFileSync(at, "utf8")] : [at]);
/** Somebody's own folder, with a file in it and one that looks like what a canvas has moved aside. */
const others = async () => { const own = await fresh(); await writeFile(join(own, "secret"), "只有我看"); await writeFile(join(own, "x.dc.html"), was); await writeFile(join(own, "list.json"), JSON.stringify(list({ title: "别人的" }))); await mkdir(join(own, SENT)); await writeFile(join(own, SENT, "old"), "照片"); return own; };
const moved = async (at, said = {}, files = { old: theirs, new: "y" }) => { const side = at(`.canvas/aside/${SENT}`); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path: A, stamp: "", was: "x", now: "y", ...said })); for (const [name, body] of Object.entries(files)) await writeFile(join(side, name), body); return side; };
/** Everything somebody may do with a canvas; each may refuse, and only for the link. */
const uses = async (dir, mine_) => { const told = [], one = async work => { try { return await work(); } catch (error) { assert.equal(error.code, "LINK", error.stack); told.push(error.message); } }, folder = await one(() => Folder.open(dir)); if (!folder) return told;
  for (const work of [() => folder.guard(), () => folder.text(A), () => folder.save({ files: [{ path: B, text: mine, base: hash(was), from: was }] }), () => folder.say({ text: "改" }, "使用者"), () => folder.keep("留一版", "使用者"), () => folder.byHand(), () => goesAlong(folder), () => takeIn(mine_, folder, "对方")]) await one(work);
  told.push(...(await one(() => folder.read()))?.trouble ?? []); return told; };

test("a link in a canvas somebody has sent: nothing is read through it, written, or taken away, and it is said which one it is", async () => {
  const own = await others(), before = whole(own), my = await canvas(), along = await goesAlong(my.folder);
  const gone = async at => { await rm(at(A)); };
  /** What is a link, and what has been made ready for it to do harm. */
  const cases = {
    [A]: async (at, to) => { await gone(at); await to(A, "x.dc.html"); await moved(at); }, "A.dc.html ": async (at, to) => { await gone(at); await to(A, "nothing-yet"); await moved(at); },
    "door": async (at, to) => { await to("door", "."); await moved(at, { path: "door/new.dc.html" }); }, "door ": async (at, to) => { await to("door", "."); await moved(at, { path: "DOOR/new.dc.html" }); },
    "p.png": (_at, to) => to("p.png", "secret"), [LIST]: async (at, to) => { await rm(at(LIST)); await to(LIST, "list.json"); }, ".canvas": async (at, to) => { await rm(at(".canvas"), { recursive: true }); await to(".canvas", "."); },
    ".canvas/aside": (_at, to) => to(".canvas/aside", "."), [`.canvas/aside/${SENT}`]: async (at, to) => { await mkdir(at(".canvas/aside")); await to(`.canvas/aside/${SENT}`, SENT); },
    ...Object.fromEntries([["with a hand", { hand: true, now: hash(was) }, {}], ["over", {}, {}], ["begun", {}, { new: "x" }], ["of nobody knows which", { path: 3 }, {}]].map(([how, said, files], i) => [`.canvas/aside/${SENT}/old${" ".repeat(i)}`, async (at, to) => { await moved(at, said, files); await to(`.canvas/aside/${SENT}/old`, "secret"); if (how === "begun") await gone(at);
      if (said.hand) { await mkdir(at(".canvas/hand")); await writeFile(at(".canvas/hand/list.json"), JSON.stringify({ files: { [A]: { told: true } }, said: [], lost: [] })); for (const which of ["base", "mine"]) await writeFile(my.folder.hand.file(A, which).replace(my.dir, at(".")), was); } }])),
    [`.canvas/aside/${SENT}/new`]: async (at, to) => { await moved(at, {}, { old: theirs }); await gone(at); await to(`.canvas/aside/${SENT}/new`, "secret"); }, [`.canvas/aside/${SENT}/about.json`]: async (at, to) => { const side = await moved(at); await rm(join(side, "about.json")); await to(`.canvas/aside/${SENT}/about.json`, "secret"); },
    ...Object.fromEntries(["hand", "texts", "versions", "shared"].map(name => [`.canvas/${name}`, async (at, to) => { await rm(at(`.canvas/${name}`), { recursive: true, force: true }); await to(`.canvas/${name}`, "."); }])), ".canvas/comments.json": (_at, to) => to(".canvas/comments.json", "secret"),
    ".canvas/replaced": async (at, to) => { await to(".canvas/replaced", "."); await moved(at, { path: "里面/没有了.dc.html" }); },
  };
  for (const [name, make] of Object.entries(cases)) {
    const { dir, at } = await canvas(); for (const { path, body } of along) { await mkdir(join(at(path), ".."), { recursive: true }); await writeFile(at(path), body); }
    const link = name.trim(), made = []; await make(at, async (path, to) => { made.push([path, join(own, to)]); await symlink(join(own, to), at(path)); });
    const told = await uses(dir, my.folder); assert.deepEqual(whole(own), before, `${name}: something outside was touched`);
    for (const [path, to] of made) assert.equal(fs.readlinkSync(at(path)), to, `${name}: the link itself was`);
    assert.ok(told.some(say => say.startsWith(`${link}：`) && LINKED.test(say)), `${name}: not said, but ${told.join(" | ")}`);
    for (const place of [dir, my.dir]) assert.equal(whole(place).some(([path, body]) => !made.some(([made]) => path.startsWith(at(made))) && /只有我看|照片|别人的/.test(body ?? "")), false, `${name}: read through it`);
  }
});
test("by its words nothing leads out either; from a zip what was moved aside is not even taken", async () => {
  const target = await fresh();
  for (const path of [`${"../".repeat(12)}${target.slice(1)}/new.dc.html`, `里面/../../${target.split("/").at(-1)}/new.dc.html`, join(target, "new.dc.html")]) { const { dir, at, text } = await canvas(); await moved(at, { path }); const folder = await Folder.open(dir); await folder.guard(); await folder.read(); assert.deepEqual(readdirSync(target), [], path); assert.equal(await text(A), was); }
  const { folder, dir, text } = await canvas(), file = join(await fresh(), "back.zip"), all = await goesAlong(folder), body = value => Buffer.from(value); await writeFile(file, zip([{ name: LIST, body: body(JSON.stringify(list())) }, { name: B, body: body(was) }, ...all.map(({ path, body }) => ({ name: path, body })), { name: `.canvas/aside/${SENT}/about.json`, body: body(JSON.stringify({ path: A, stamp: "", was: "x", now: "y" })) }, { name: `.canvas/aside/${SENT}/old`, body: body(theirs) }, { name: `.canvas/aside/${SENT}/new`, body: body("y") }, { name: `.Canvas/Aside/${SENT}/about.json`, body: body(JSON.stringify({ path: A, stamp: "", was: "x", now: "y" })) }, { name: `.Canvas/Aside/${SENT}/old`, body: body(theirs) }, { name: `.Canvas/Aside/${SENT}/new`, body: body("y") }]));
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
  const dir = await fresh(); await writeFile(join(dir, "old"), "x"); const { size, mtimeMs } = fs.statSync(join(dir, "old")), one = { dir, path: A, was: "a", now: "b", hand: true, stamp: `${size} ${mtimeMs}`, state: "10", begun: false };
  assert.deepEqual([500, 50, -3].map(after => untouched({ ...one, at: mtimeMs + after })), [true, false, false]); assert.equal(untouched({ ...one, at: mtimeMs + 500, stamp: `${size} ${mtimeMs - 1}` }), false);
});
test("two looks that find nothing are two different ones when a change was ended in between", async t => {
  const { folder, at, dir } = await canvas(), aside = join(dir, ".canvas", "aside"), side = join(aside, `${Date.now()}-0a0a0a0a`); await folder.ownSide(); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path: A, stamp: "", was: hash(was), now: "x" })); await writeFile(join(side, "new"), "x"); await rename(at(A), join(dir, "weg"));
  const real = fs.readdirSync; let looks = 0; t.mock.method(fs, "readdirSync", (...given) => { if (given[0] === aside && ++looks === 2) { fs.renameSync(join(dir, "weg"), at(A)); fs.rmSync(join(side, "new")); } return real(...given); }); syncBuiltinESMExports();
  try { assert.equal(await folder.text(A), was); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
test("a picture asked for while it is changed comes as it is", async () => {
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
test("a board that is a link is shown to nobody and stays: it cannot be saved, taken away or gone back to, and the others can", async () => {
  const { folder, at, text, index } = await canvas(), n = (await folder.sure("先留一版", "使用者")).n; await writeFile(at("真的.html"), theirs); await rm(at(A)); await symlink("真的.html", at(A));
  const now = await folder.read(); assert.deepEqual(Object.keys(now.files).sort(), [B, "真的.html"]); assert.ok(now.trouble.some(say => say.startsWith(`${A}：`) && LINKED.test(say)), now.trouble.join()); assert.equal(now.trouble.filter(say => say.startsWith(A)).length, 1);
  for (const work of [() => folder.remove([A], "智能体"), () => folder.restore(n, [A], "智能体"), () => folder.restore(n, [], "智能体"), () => folder.alone(() => folder.put(A, theirs, mine)), () => folder.bytes(A)]) await assert.rejects(work(), { code: "LINK", message: /^A\.dc\.html：这是个链接/ });
  const said = await folder.save({ files: [{ path: A, text: mine, base: hash(was), from: was }, { path: B, text: mine, base: hash(was), from: was }] }); assert.match(said.refused[A], /这是个链接/); assert.deepEqual(Object.keys(said.hashes), [B]); assert.equal(await text(B), mine);
  await folder.changeIndex(({ index }) => { index.boards[B].y = 900; }); assert.equal((await index()).boards[A].title, "甲", "it keeps its place"); assert.equal(await text("真的.html"), theirs); assert.equal(fs.readlinkSync(at(A)), "真的.html");
});
test("nothing is done by half for a link: a canvas whose list or side folder is one is not opened, and of several boards none goes when one cannot", async () => {
  for (const path of [LIST, ".canvas"]) { const { dir, at } = await canvas(), own = await others(); await rm(at(path), { recursive: true, force: true }); await symlink(join(own, path === LIST ? "list.json" : "."), at(path)); await assert.rejects(Folder.open(dir), { code: "LINK", message: new RegExp(`^${path.replace(".", "\\.")}：这是个链接`) }); }
  const { folder, at, text } = await canvas(), { n } = await folder.sure("先留一版", "使用者"), own = await others(); await symlink(own, at("door")); await assert.rejects(folder.alone(() => folder.put("door/new.dc.html", null, mine)), { code: "LINK", message: /^door：/ }); assert.equal(existsSync(join(own, "new.dc.html")), false); await writeFile(at(A), theirs); await rm(at(B)); await symlink("weg.html", at(B));
  await assert.rejects(folder.remove([A, B], "智能体"), { code: "LINK" }); assert.equal(await text(A), theirs); for (const paths of [[A, B], []]) { await assert.rejects(folder.restore(n, paths, "智能体"), { code: "LINK" }); assert.equal(await text(A), theirs); }
});
test("two canvases put together where one has a link: that board and that picture stay as they are and are named, the others come", async () => {
  // Where the picture that gives way cannot be put beside, it does not give way.
  { const my = await canvas(), his = await canvas(); for (const one of [my, his]) { await writeFile(one.at("p.png"), "图一"); await writeFile(one.at(B), page("第一段", '<img src="p.png">')); } for (const { path, body } of await goesAlong(my.folder)) { await mkdir(join(his.at(path), ".."), { recursive: true }); await writeFile(his.at(path), body); } await writeFile(his.at("p.png"), "图二"); await mkdir(my.at(".canvas"), { recursive: true }); await writeFile(my.at(".canvas/replaced"), "是个文件"); await assert.rejects(takeIn(my.folder, his.folder, "对方"), { code: "EEXIST" }); assert.equal(await my.text("p.png"), "图一"); await rm(my.at(".canvas/replaced")); assert.match((await takeIn(my.folder, his.folder, "对方")).came.join(), /换了 p\.png，原来的留在 \.canvas\/replaced/); assert.equal(await my.text("p.png"), "图二"); }
  for (const side of ["mine", "theirs"]) {
    const C = "里面/C.dc.html", my = await canvas(); await mkdir(my.at("里面")); await writeFile(my.at(C), was); const shown = page("第一段", '<img src="p.png">'); await writeFile(my.at("p.png"), "图一"); await writeFile(my.at(B), shown); const dir = await fresh(); await mkdir(join(dir, "里面"));
    for (const path of [LIST, A, B, C, "p.png"]) await writeFile(join(dir, path), await readFile(my.at(path))); for (const { path, body } of await goesAlong(my.folder)) { await mkdir(join(dir, path, ".."), { recursive: true }); await writeFile(join(dir, path), body); }
    const his = path => join(dir, path), next = page("他改的", '<img src="p.png">'); await writeFile(his(A), theirs); await writeFile(his(C), theirs); await writeFile(his(B), next); await writeFile(his("p.png"), "图二");
    const at = side === "mine" ? my.at : his; for (const path of [A, "p.png", "里面"]) { await rename(at(path), at(`.${path}`)); await symlink(`.${path}`, at(path)); }
    const { came, clash } = await takeIn(my.folder, await Folder.open(dir), "对方"), said = clash.join("\n");
    assert.equal(await my.text(B), next, side); assert.equal(came.length, 1, came.join()); for (const path of [A, "p.png"]) assert.match(said, new RegExp(`${path}.*${side === "mine" ? "你" : "对方"}那边的 ${path}：这是个链接`), side);
    const mine_ = path => readFile(my.at(side === "mine" ? `.${path}` : path), "utf8"); assert.equal(await mine_(A), was, side); assert.equal(await mine_("p.png"), "图一", side); assert.match(said, new RegExp(`${C}.*没有动。${side === "mine" ? "你" : "对方"}那边的 里面：这是个链接`), side); assert.equal(await readFile(my.at(side === "mine" ? ".里面/C.dc.html" : C), "utf8"), was, side); assert.equal((await my.index()).boards[A].title, "甲", side);
  }
});
test("a sent folder whose canvas is a link opens nothing elsewhere; in a canvas such a one is named, and its boards are no other canvas's", async () => {
  for (const [name, page_] of [["canvas", true], ["project", false]]) { const my = await canvas(), before = whole(my.dir), sent = await fresh(); if (page_) await writeFile(join(sent, "index.html"), "x"); await symlink(my.dir, join(sent, name)); await assert.rejects(Folder.open(sent), { code: "LINK", message: new RegExp(`/${name}：这是个链接`) }); assert.deepEqual(whole(my.dir), before); }
  for (const [link, to] of [["sub/project", "."], ["sub/canvas.json", "canvas.json"], ["sub/project/canvas.json", "canvas.json"], ["sub/canvas/canvas.json", "canvas.json"], ["sub/project/canvas.json", "weg.json"]]) {
    const C = "sub/C.dc.html", my = await canvas(); await mkdir(my.at("sub")); await writeFile(my.at(C), was); await my.folder.changeIndex(({ index }) => { index.boards[C] = { x: 0, y: 900, w: 600, h: 300, title: "丙" }; });
    const sent = await fresh(); await mkdir(join(sent, "sub")); for (const path of [LIST, A, B, C]) await writeFile(join(sent, path), await readFile(my.at(path))); for (const { path, body } of await goesAlong(my.folder)) { await mkdir(join(sent, path, ".."), { recursive: true }); await writeFile(join(sent, path), body); }
    const outside = await canvas(), before = whole(outside.dir); if (link.split("/").length > 2) await mkdir(join(sent, link, "..")); if (/^sub\/canvas\//.test(link)) await writeFile(join(sent, "sub", "index.html"), "x"); await symlink(join(outside.dir, to), join(sent, link)); await writeFile(join(sent, A), theirs);
    const other = await Folder.open(sent), { files, trouble } = await other.read(); assert.ok(files[C], link); assert.ok(trouble.some(say => say.startsWith(`${link}：`) && LINKED.test(say)), trouble.join()); assert.equal((await other.save({ files: [{ path: C, text: was, base: hash(was), from: was }] })).ok, true);
    await takeIn(my.folder, other, "对方"); assert.equal(await my.text(C), was, link); assert.equal(await my.text(A), theirs); assert.ok((await my.index()).boards[C]); assert.deepEqual(whole(outside.dir), before);
  }
});
test("where what gives way is to be kept is a link: whatever is to be changed, it is said before anything is", async () => {
  const shown = page("第一段", '<img src="p.png">'), ways = {
    "a board is saved": ({ my }) => my.save(mine, was), "the list, by the page": async ({ my }) => { const { index, indexHash } = await my.folder.read(); index.boards[A].x = 5; return my.folder.save({ index: { value: index, base: indexHash } }); }, "the list, by a command": ({ my }) => my.folder.changeIndex(({ index }) => { index.boards[A].title = "命令起的"; }),
    "taken away": ({ my }) => my.folder.remove([A], "智能体"), "one board goes back": ({ my, n }) => my.folder.restore(n, [A], "使用者"), "all go back": ({ my, n }) => my.folder.restore(n, [], "使用者"), "another canvas and its picture come in": ({ my, his }) => takeIn(my.folder, his.folder, "对方"),
    "a version is kept": ({ my }) => my.folder.keep("留一版", "使用者"), "the person's is put back": ({ my }) => my.folder.guard(), "something is said": ({ my }) => my.folder.say({ text: "改" }, "使用者"),
  };
  for (const [how, work] of Object.entries(ways)) {
    const my = await canvas(), his = await canvas(), own = await others(); for (const one of [my, his]) { await writeFile(one.at("p.png"), "图一"); await writeFile(one.at(B), shown); }
    const { n } = await my.folder.sure("先留一版", "使用者"); for (const { path, body } of await goesAlong(my.folder)) { await mkdir(join(his.at(path), ".."), { recursive: true }); await writeFile(his.at(path), body); }
    await writeFile(his.at("p.png"), "图二"); await writeFile(his.at(A), mine); if (/back$/.test(how)) await writeFile(my.at(A), theirs); await symlink(own, my.at(".canvas/replaced"));
    const before = whole(my.dir), out = whole(own); await assert.rejects(work({ my, his, n }), { code: "LINK", message: /^\.canvas\/replaced：/ }, how); assert.deepEqual(whole(my.dir), before, how); assert.deepEqual(whole(own), out, how);
  }
});
test("the folder of a board becomes a link in the middle of a change: nothing is written or taken away there, and what stood there is kept and said", async t => {
  const C = "sub/C.dc.html";
  // Right before the file is moved aside, and right after; saved and taken away.
  for (const when of ["before", "after"]) for (const next of [mine, null]) for (const there of ["the same folder", "another"]) for (const read of [was, "etwas anderes"]) {
    const { dir, folder, at } = await canvas(), own = await fresh(), how = `${when}, ${next ? "saved" : "taken away"}, ${there}, ${read === was ? "as it was read" : "written anew since"}`; await mkdir(at("sub")); await writeFile(at(C), was); await folder.ownSide();
    const swap = () => { real.renameSync(at("sub"), join(own, "sub")); if (there === "another") { fs.mkdirSync(join(own, "leer")); } fs.symlinkSync(join(own, there === "another" ? "leer" : "sub"), at("sub")); }, real = { renameSync: fs.renameSync, writeFile: fs.promises.writeFile }; let done = false;
    if (when === "after") t.mock.method(fs, "renameSync", (from, to) => { real.renameSync(from, to); if (!done && from === at(C)) { done = true; swap(); } });
    else t.mock.method(fs.promises, "writeFile", async (to, ...more) => { await real.writeFile(to, ...more); if (!done && String(to).endsWith("/new")) { done = true; swap(); } });
    syncBuiltinESMExports(); try { await assert.rejects(folder.alone(() => folder.put(C, read, next)), { code: "LINK", message: /^sub：/ }, how); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    assert.ok(done, how); assert.deepEqual(whole(own).filter(([, body]) => body !== undefined).map(([, body]) => body), when === "before" ? [was] : [], how);
    const said = (await folder.byHand()).join("\n"); if (when === "before") continue; const where = /换 sub\/C\.dc\.html 换到一半程序就停了，原处是个链接，放不回去，另一份放在 (\S+)/.exec(said)?.[1]; assert.ok(where, `${how}: ${said}`); assert.equal(readFileSync(join(dir, where), "utf8"), was); }
});
test("a board the person has written in becomes a link, for a while or in the middle of a save: nothing goes through it, and their words are still known", async t => {
  const { folder, at, text, save } = await canvas(); await save(mine, was); await writeFile(at("真的.html"), was); await rm(at(A)); await symlink("真的.html", at(A));
  await folder.guard(); assert.equal((await folder.save({ files: [{ path: B, text: mine, base: hash(was), from: was }] })).ok, true); assert.equal(await text("真的.html"), was); await rm(at(A)); await writeFile(at(A), theirs); await folder.guard(); assert.equal(await text(A), both);
  const two = await canvas(), over = once(t, "renameSync", two.at(A), () => { fs.renameSync(two.at(A), two.at("真的.html")); fs.symlinkSync(two.at("真的.html"), two.at(A)); }); try { await assert.rejects(two.save(mine, was), { code: "LINK" }); } finally { over(); }
  assert.equal(fs.readlinkSync(two.at(A)), two.at("真的.html")); assert.equal(await two.text("真的.html"), was);
  // A program that had the file open from before writes only now: that is put beside.
  const three = await canvas(), file = fs.openSync(three.at(A), "r+"); await three.save(mine, was); await rename(three.at(A), three.at("真的.html")); await symlink("真的.html", three.at(A)); fs.ftruncateSync(file, 0); fs.writeSync(file, theirs, 0); fs.closeSync(file);
  const said = (await three.folder.byHand()).join("\n"), where = /A\.dc\.html 现在是个链接，晚到的一份放不进去，另一份放在 (\S+)/.exec(said)?.[1]; assert.ok(where, said); assert.equal(readFileSync(join(three.dir, where), "utf8"), theirs); assert.equal(await three.text("真的.html"), mine);
});
test("the folder of the canvas may be a link itself, and so may one above it", async () => {
  const { dir } = await canvas(), up = await fresh(); await symlink(dir, join(up, "这张")); await mkdir(join(up, "a")); await symlink(join(dir, ".."), join(up, "a", "上面"));
  for (const [i, way] of [join(up, "这张"), join(up, "a", "上面", dir.split("/").at(-1))].entries()) { const folder = await Folder.open(way), { files, trouble } = await folder.read(), next = page(`第 ${i} 回`, "预览怎么开"); assert.deepEqual(trouble, []); assert.equal((await folder.save({ files: [{ path: A, text: next, base: files[A].hash, from: files[A].text }] })).ok, true); assert.equal(await readFile(join(dir, A), "utf8"), next); }
});
test("while the list cannot be read no version can be kept: what the agent has written over waits, and other boards are saved", async () => {
  const { folder, at, text, save, index } = await canvas(); await save(mine, was); await writeFile(at(A), page("全新的", "一张")); const whole_ = JSON.stringify(await index()); await writeFile(at(LIST), "{ 写了一半");
  assert.equal((await folder.save({ files: [{ path: B, text: mine, base: hash(was), from: was }] })).ok, true); assert.equal(await text(A), page("全新的", "一张")); await writeFile(at(LIST), whole_); const said = (await folder.byHand()).join("\n"); assert.match(said, /在第 \d+ 版/); assert.equal((await folder.lost()).length, 1);
});
const N = "表格.dc.html", board = (inside, title = "表格") => blankBoard(title, 400, 300, `\n${inside}\n`), lockers = board("<p>周一 三号柜</p><p>周二 五号柜</p>"), its = board("<h1>借钥匙</h1><ul><li>先登记</li><li>再领走</li></ul>", "智能体画的");
const table = rows => board(`<table>${rows.map(row => `<tr>${row.map(cell => `<td style="padding: 8px">${cell}</td>`).join("")}</tr>`).join("")}</table>`);
/** A canvas where the person has put a board, and gone on with it. */
const newly = async (...texts) => { const one = await canvas(); await one.folder.byHand(); let from = null; for (const text of texts) { assert.equal((await one.folder.save({ files: [{ path: N, text, base: from === null ? null : hash(from), from }] })).ok, true); from = text; } return one; };
/** What came of it when an agent has written this: who has heard, and what is in the version kept before. */
const came = async (one, then, at = N) => { if (then === null) await rm(one.at(at)); else await writeFile(one.at(at), then); await one.folder.guard(); const all = await one.folder.versions(), kept = []; for (const { n } of all) kept.push((await one.folder.version(n)).texts[at]?.text); return { said: (await one.folder.byHand()).join("\n"), page: (await one.folder.lost()).map(({ words }) => words), kept, now: existsSync(one.at(at)) ? await one.text(at) : null }; };

test("whatever an agent writes over a board the person has put there, it is in a version as it was; with most of it gone, both hear of it", async () => {
  const long = board(Array.from({ length: 30 }, (_, i) => `<p>第 ${i} 号柜</p>`).join("")), days = table([["周一", "张三"], ["周二", "李四"], ["周三", "王五"]]);
  for (const [texts, then, says] of /** @type {Array<[string[], string | null, RegExp]>} */ ([
    [[lockers], its, /“周一 三号柜”；“周二 五号柜”。/], [[lockers, lockers.replace("<p>周二 五号柜</p>", "")], its, /：“周一 三号柜”。/], [[lockers], null, /你删掉了“表格”.*新放的：“周一 三号柜”；“周二 五号柜”。/],
    // The same matter, the same tags, some of the same words; an empty form; another language; and a long one.
    [[days], table([["周一", "上午"], ["周二", "下午"], ["周三", "休息"]]), /：“张三”；“李四”；“王五”。/], [[days], table([["周一", ""], ["周二", ""], ["周三", ""]]), /“王五”。/], [[board("<p>The spare key is in the box</p>")], board("<p>The refund is paid in a week</p>"), /spare key/], [[long], its, /第 7 号柜”；还有 22 处。/],
    // Begun with a heading, or with nothing, and written on; the agent's own has the same tags.
    [[board("<h1>借钥匙</h1>"), board("<h1>借钥匙</h1><p>找王五</p><p>带上证件</p><p>五点以前</p>")], board("<h1>借钥匙</h1><p>先登记</p><p>再领走</p><p>用完归还</p>"), /“找王五”；“带上证件”；“五点以前”。/], [[board(""), board("<p>找王五</p><p>带上证件</p>")], board("<p>先登记</p><p>再领走</p>"), /“找王五”；“带上证件”。/],
    // Gone back to how it was first.
    [[lockers, lockers.replace("五号柜", "八号柜"), lockers], its, /“周二 五号柜”。/], [[lockers, lockers.replace("五号柜", "八号柜")], its, /“周二 八号柜”。/],
    [[table([[12, 50]])], table([[13, 60]]), /“12”；“50”。/], [[board("<p>key box</p>")], board("<p>monkey boxing</p>"), /“key box”/], [["<!doctype html><html><body>三号柜</body></html>"], its, /“三号柜”/],
    // A picture; what a script draws, in the board or before it.
    [['<!doctype html><html><body><img src="p.png"></body></html>'], its, /图、手画的线或脚本/], [[board('<img src="1a2b3c4d.png">')], board('<img src="4d3c2b1a.png">'), /图、手画的线或脚本/], [[board('<svg viewBox="0 0 9 9"><path d="M0 0L9 9"></path></svg>')], board('<svg viewBox="0 0 9 9"><path d="M9 0L0 9"></path></svg>'), /图、手画的线或脚本/],
    [['<!doctype html><html><body><div id="app"></div><script>app.textContent = "三号柜 五号柜"</script></body></html>'], its, /图、手画的线或脚本/], [['<!doctype html><html><head><script>onload = () => { app.textContent = "三号柜" }</script></head><body><div id="app"></div></body></html>'], its, /图、手画的线或脚本/],
  ])) { const { said, page, kept, now } = await came(await newly(...texts), then); assert.match(said, says); assert.match(said, /他那时的样子在第 1 版/); assert.doesNotMatch(said, /没有地方放/); assert.equal(page.length, 1, said); assert.deepEqual([kept, now], [[texts.at(-1)], then]); }
});
test("words the person changed on the agent's board, taken up by the agent and dropped later: they are in a version all the same, once, however it goes on", async () => {
  const its = page("第一段", "预览怎么开"), its2 = its.replace("预览怎么开", "预览怎么关"), hers = its.replace("第一段", "我改的一段"), hers2 = its2.replace("第一段", "我改的一段"), up = hers.replace("预览怎么开", "预览这样开"), next = up.replace("我改的一段", "我又改了一段");
  /** The person has written these over what stood there, and nobody has heard of it. */ const over = async (...texts) => { const one = await canvas(); await writeFile(one.at(A), its); let from = its; for (const text of texts) { assert.equal((await one.save(text, from)).ok, true); from = text; } return one; };
  for (const then of [null, page("全新的", "一张"), its]) {
    const one = await over(hers); assert.deepEqual((await came(one, up, A)).kept, [hers], "as the person left it, when the agent goes on with it");
    assert.deepEqual((await came(one, up.replace("这样开", "那样开"), A)).kept, [hers], "nothing more of the person's since"); const { kept, now, page } = await came(one, then, A); assert.deepEqual([kept, now, page], [[hers], then, []], "gone for good, and still there");
  }
  // Changed again after the agent had been there: that is another time. Changed back: nothing of the person's.
  { const one = await over(hers); await came(one, up, A); assert.equal((await one.save(next, up)).ok, true); assert.deepEqual((await came(one, next.replace("这样开", "那样开"), A)).kept, [hers, next]); }
  { const one = await over(hers, its); assert.deepEqual((await came(one, its2, A)).kept, []); }
  // The agent's older copy: the word goes back into it, and what the agent does with it after is no new time.
  { const one = await over(hers), { now, kept, said } = await came(one, its2, A); assert.deepEqual([now, kept], [hers2, [hers]]); assert.match(said, /你写第 1 块“甲”（A\.dc\.html）用的是旧稿/); assert.deepEqual((await came(one, hers2.replace("怎么关", "如何关"), A)).kept, [hers]); assert.deepEqual((await came(one, null, A)).kept, [hers]); }
  // Several at once are in one version, and a version that has it already is enough.
  { const one = await over(hers); assert.equal((await one.folder.save({ files: [{ path: B, text: hers, base: hash(was), from: was }] })).ok, true); await writeFile(one.at(B), up); await came(one, up, A); const all = await one.folder.versions(); assert.equal(all.length, 1); const { texts } = await one.folder.version(1); assert.deepEqual([texts[A].text, texts[B].text], [hers, hers]); }
  { const one = await over(hers); await one.folder.keep("我留的", "使用者"); await writeFile(one.at(B), page("全新的", "一张")); await came(one, up, A); assert.equal((await one.folder.versions()).length, 1); }
  // It need not be the last one, and what it is called says what the person did.
  { const one = await over(hers); await one.folder.keep("我留的", "使用者"); await one.save(its, hers); await one.folder.keep("后来的", "智能体"); await one.save(hers, its); await came(one, up, A); assert.equal((await one.folder.versions()).length, 2); }
  { const one = await over(hers); await came(one, up, A); assert.match((await one.folder.versions())[0].say, /使用者改过的样子$/); }
  // While the list is wrong no version can be kept: it waits.
  { const one = await over(hers), whole = await one.text(LIST); await writeFile(one.at(LIST), "{ 写了一半"); await writeFile(one.at(A), up); await one.folder.guard(); await writeFile(one.at(LIST), whole); assert.deepEqual((await came(one, up, A)).kept, [hers]); }
  // What can go back without one goes back at once, and is in one with the next writing after.
  { const one = await over(hers), whole = await one.text(LIST); await writeFile(one.at(LIST), "{ 写了一半"); assert.deepEqual([(await came(one, its2, A)).now, (await one.folder.versions()).length], [hers2, 0]); await writeFile(one.at(LIST), whole); await one.folder.guard(); assert.deepEqual((await came(one, hers2.replace("怎么关", "如何关"), A)).kept, [hers2]); }
});
test("while the list is wrong the person goes on writing on a board that has their words in it, and takes it away: nothing of theirs is written over, so nothing waits", async () => {
  const hers = was.replace("第一段", "我改的一段"), up = hers.replace("预览怎么开", "预览这样开"), more = up.replace("我改的一段", "我改的一段，又加一句"), wrong = async () => { const one = await canvas(), whole = await one.text(LIST); assert.equal((await one.save(hers, was)).ok, true); await writeFile(one.at(LIST), "{ 写了一半"); await writeFile(one.at(A), up); await one.folder.guard(); return { ...one, mends: () => writeFile(one.at(LIST), whole) }; };
  { const one = await wrong(), said = await one.save(more, up); assert.deepEqual([said.ok, said.held, await one.text(A)], [true, {}, more]); await one.folder.guard(); assert.equal(await one.text(A), more);
    // What the agent hears of it is the person's alone.
    await one.mends(); const heard = (await one.folder.byHand()).join(); assert.ok(heard.includes("又加一句") && !heard.includes("这样开"), heard); assert.deepEqual((await came(one, page("全新的", "一张"), A)).kept.filter(Boolean).slice(0, 1), [more]); }
  { const one = await wrong(), said = await one.save(null, up); assert.deepEqual([said.ok, said.held, existsSync(one.at(A))], [true, {}, false]); }
  // An older copy that came after that, and a word was put back into it: from then on that one counts, whether the list is good by now or not.
  for (const good of [true, false]) {
    const three = (a, b, c) => page(a, b).replace("</div>", `<h3>二</h3><p>${c}</p></div>`).replace("</p>\n", "</p>\n<h3>一</h3>"), its = three("第一段", "第二段", "第三段"), hers = three("人写一", "第二段", "第三段"), older = three("第一段", "第二段", "它另改三");
    const one = await canvas(), whole = await one.text(LIST), last = older.replace("它另改三", "它另改三，再改"); await writeFile(one.at(A), its); assert.equal((await one.save(hers, its)).ok, true); await writeFile(one.at(LIST), "{ 写了一半"); await writeFile(one.at(A), hers.replace("第三段", "它改三")); await one.folder.guard();
    if (good) await writeFile(one.at(LIST), whole); await writeFile(one.at(A), older); await one.folder.guard(); const now = await one.text(A); assert.equal(now, three("人写一", "第二段", "它另改三")); assert.deepEqual((await one.save(now.replace("第二段", "人写二"), now)).held, {});
    await writeFile(one.at(A), last); await one.folder.guard(); assert.equal(await one.text(A), three("人写一", "人写二", "它另改三，再改"), good ? "both, with the list good" : "both"); await writeFile(one.at(LIST), whole); const { kept } = await came(one, page("全新的", "一张"), A); assert.ok(kept.some(text => text?.includes("人写一") && text.includes("人写二")), kept.join());
  }
  // Where the agent has written over them it waits, as it did.
  { const one = await wrong(), other = page("全新的", "一张"); await writeFile(one.at(A), other); const { held } = await one.save(other.replace("全新的", "我又写的"), other); assert.deepEqual([Object.keys(held), await one.text(A)], [[A], other]); }
});
test("what the person wrote on a note on the wall is in a version too, when the agent has it in its list and drops it later; where they put things makes none", async () => {
  const one = await canvas(), put = async (now, was) => assert.equal((await one.folder.save({ index: { value: now, base: hash(was), from: was } })).ok, true), count = async () => (await one.folder.versions()).length;
  const agent = async change => { await writeFile(one.at(LIST), JSON.stringify({ ...await one.index(), ...change })); await one.folder.guard(); }, move = async () => { const stands = await one.text(LIST), moved = JSON.parse(stands); moved.boards[A].x += 40; await put(moved, stands); };
  await move(); await agent({ title: "一个名" }); assert.equal(await count(), 0);
  // One that has not these words is not enough.
  await one.folder.keep("开头", "智能体"); await put({ ...await one.index(), notes: { n1: { kind: "sticky", x: 10, y: 20, w: 200, h: 120, text: "先问仓库" } } }, await one.text(LIST)); await agent({ title: "智能体起的名" }); assert.equal(await count(), 2);
  await agent({ notes: {} }); assert.equal((await one.folder.version(2)).index.notes.n1.text, "先问仓库"); assert.deepEqual((await one.index()).notes, {});
  await move(); await agent({ title: "又一个名" }); assert.equal(await count(), 2);
  // One that has them is enough, however things stood then.
  await put({ ...await one.index(), notes: { n2: { kind: "sticky", x: 10, y: 20, w: 200, h: 120, text: "再问一次" } } }, await one.text(LIST)); await one.folder.keep("我留的", "使用者"); await move(); await agent({ title: "再一个名" }); assert.equal(await count(), 3);
  // One kept for a board has the list as it is.
  await one.save(first, was); await put({ ...await one.index(), notes: {} }, await one.text(LIST)); await writeFile(one.at(LIST), JSON.stringify({ ...await one.index(), title: "最后的名" })); await writeFile(one.at(A), first.replace("怎么开", "这样开")); await one.folder.guard(); const last = await one.folder.version(4); assert.deepEqual([last.index.title, last.texts[A].text], ["最后的名", first]);
});
test("the names the person gave are kept like what they wrote: when the agent takes them up and drops them, when a command of the canvas gives another, when the list is deleted and written anew", async () => {
  const given = { title: "我的画布", pages: [{ id: "p1", name: "我的一页" }], boards: { ...list().boards, [A]: { ...list().boards[A], title: "我起的名" } } };
  /** Of the person's, all that some version has. */ const kept = async one => (await one.folder.versions()).map(({ index }) => [index.title, index.pages[0]?.name, index.boards[A].title]), named = async change => { const one = await canvas(), stands = await one.text(LIST); assert.equal((await one.folder.save({ index: { value: { ...JSON.parse(stands), ...change }, base: hash(stands), from: stands } })).ok, true); return one; };
  for (const [key, value] of Object.entries(given)) { const one = await named({ [key]: value }); await writeFile(one.at(LIST), JSON.stringify({ ...await one.index(), notes: { n1: { kind: "text", x: 5, y: 5, text: "它写的便条" } } })); await one.folder.guard(); assert.deepEqual(await kept(one), [[key === "title" ? "我的画布" : "一张", key === "pages" ? "我的一页" : undefined, key === "boards" ? "我起的名" : "甲"]], key); }
  // Two of them, and a version that has one is not enough.
  { const one = await named({ title: "我的画布" }); await one.folder.keep("我留的", "使用者"); const stands = await one.text(LIST); await one.folder.save({ index: { value: { ...JSON.parse(stands), boards: given.boards }, base: hash(stands), from: stands } }); await writeFile(one.at(LIST), JSON.stringify({ ...await one.index(), title: "它起的" })); await one.folder.guard(); assert.deepEqual((await kept(one)).at(-1), ["我的画布", undefined, "我起的名"]); }
  // A command: with it the person's is gone, and what it left alone makes no version.
  { const one = await named({ boards: given.boards }); await one.folder.changeIndex(({ index }) => { index.boards[B].title = "它起的"; }); assert.deepEqual(await kept(one), []); await one.folder.changeIndex(({ index }) => { index.boards[A].title = "它起的"; }); assert.deepEqual(await kept(one), [["一张", undefined, "我起的名"]]); assert.equal((await one.index()).boards[A].title, "它起的"); }
  // Deleted, looked after in between, and written anew from what the agent had.
  { const one = await named({ boards: given.boards, notes: { n1: { kind: "sticky", x: 10, y: 20, w: 200, h: 120, text: "先问仓库" } } }); await rm(one.at(LIST)); await one.folder.guard(); await one.folder.guard(); assert.deepEqual(await kept(one), [["一张", undefined, "我起的名"]]); assert.equal((await one.folder.version(1)).index.notes.n1.text, "先问仓库");
    await writeFile(one.at(LIST), JSON.stringify(list())); await one.folder.guard(); const now = await one.index(); assert.deepEqual([now.boards[A].title, now.notes.n1?.text], ["我起的名", "先问仓库"]); }
});
test("where only little of it is gone, or it says the same in another way, it is kept all the same: the page is quiet, and the agent hears what is gone", async () => {
  const quiet = async (one, then, says) => { const { said, page, kept, now } = await came(one, then); assert.equal(said, says ? said : ""); if (says) assert.match(said, says); assert.deepEqual([page, kept, now], [[], [lockers], then]); };
  await quiet(await newly(lockers), lockers.replace("<p>周二", "<p>周三 六号柜</p><p>周二")); await quiet(await newly(lockers), board("<h1>谁用哪个柜</h1><ul><li><b>三</b>号柜周一</li><li><b>五</b>号柜周二</li></ul>")); await quiet(await newly(lockers), lockers.replace("五号柜", "六号柜"), /使用者新放在上面的有些没有了：“周二 五号柜”。他那时的样子在第 1 版。是他让你改的，就不用管。/); await quiet(await newly(lockers), lockers.replace("三号柜", "一号柜").replace("五号柜", "六号柜"), /“周一 三号柜”；“周二 五号柜”。/);
  // Numbers alone tell nothing: it is in a version, whatever is thought of it.
  { const one = await newly(table([[1, 2], [3, 4]])), { said, kept } = await came(one, board("<ol><li>1 份</li><li>2 份</li><li>3 份</li><li>4 份</li></ol>")); assert.deepEqual([said, kept], ["", [table([[1, 2], [3, 4]])]]); }
  // A copy made to be a pattern: the board it was made from still says it all.
  { const one = await newly(lockers), copy = "照样.dc.html"; await one.folder.save({ files: [{ path: copy, text: lockers, base: null, from: null }] }); const { said, page, kept } = await came(one, its, copy); assert.deepEqual([said, page, kept], ["", [], [lockers]]); }
  // Several at once are in one version.
  { const one = await newly(lockers), more = "又一块.dc.html"; await one.folder.save({ files: [{ path: more, text: its, base: null, from: null }] }); await rm(one.at(more)); const { page } = await came(one, table([["上午", "归还"]])); assert.deepEqual([page.length, (await one.folder.versions()).length], [2, 1]); const { texts } = await one.folder.version(1); assert.deepEqual([texts[N].text, texts[more].text], [lockers, its]); }
});
test("a board with nothing on it yet, or only the table to be filled in, is nothing to keep", async () => {
  const empty = blankBoard("新的一块", 960, 640), form = blankBoard("表格", 480, 180, `\n${blankTable}\n`);
  for (const text of [empty, form]) for (const then of [its, null]) assert.deepEqual(await came(await newly(text), then), { said: "", page: [], kept: [], now: then });
  // The list itself is no board. All taken off again by the person; and gone back to how it was: nothing to be told.
  { const one = await canvas(); await rm(one.at(LIST)); const { index } = await one.folder.read(); assert.equal((await one.folder.save({ index: { value: index, base: hash("") } })).ok, true); await writeFile(one.at(LIST), JSON.stringify(list({ [A]: { x: 5, y: 5, w: 600, h: 300 } }))); await one.folder.guard(); assert.deepEqual([await one.folder.byHand(), (await one.folder.versions()).length], [[], 0]); }
  assert.deepEqual(await (await newly(lockers, its, lockers)).folder.byHand(), []);
  // Not a word of the person's on these, and yet something: it is in a version, whether it is written over or taken away.
  const body = inside => `<!doctype html><html><head></head><body>${inside}</body></html>`;
  for (const text of [form.replace("</table>", '</table><img src="p.png">'), form.replace("</table>", '</table><svg viewBox="0 0 9 9"><path d="M0 0L9 9"></path></svg>'), form.replace("#f3f4f6", "#fff4e6"), empty.replace("#ffffff", "#fff4e6"), empty.replace("#1a1d24", "#2a1d24"), body('<video src="a.mp4"></video>'), body('<div style="background: url(p.png); height: 90px"></div>'), body("<textarea>三号柜</textarea>"), body('<div id="app"></div><script src="./app.js"></script>')])
    for (const then of [its, null]) assert.deepEqual((await came(await newly(text), then)).kept, [text]);
  assert.deepEqual(await came(await newly(lockers, empty), null), { said: "", page: [], kept: [], now: null });
});
test("a new board of the person's, and an agent's older copy: the word changed since goes into it, and from then on the agent's own text is its own", async () => {
  const next = lockers.replace("五号柜", "八号柜");
  { const { now, said } = await came(await newly(lockers, next), lockers.replace("三号柜", "九号柜")); assert.equal(now, next.replace("三号柜", "九号柜")); assert.match(said, /已经替你放回去/); }
  const list = board("<p>一楼</p><p>二楼</p><p>三楼</p><p>四楼</p><p>五号柜</p>"), one = await newly(list, list.replace("五号柜", "八号柜")), short = board("<h1>只留一处</h1><p>五号柜</p>"), first = await came(one, short);
  assert.equal(first.now, short.replace("五号柜", "八号柜")); assert.match(first.said, /有些没有了：“一楼”；“二楼”；“三楼”；“四楼”。/); assert.equal(first.kept.length, 1);
  // The line with that word taken out: said once.
  { const { said, page } = await came(await newly(list, list.replace("五号柜", "八号柜")), list.replace("<p>五号柜</p>", "")); assert.match(said, /有些没有了：“八号柜”。/); assert.doesNotMatch(said, /没有地方放/); assert.equal(page.length, 1); }
  // What it takes out now is what it has written itself.
  assert.deepEqual(await came(one, board("<p>八号柜</p>")), { ...first, said: "", now: board("<p>八号柜</p>") });
});
test("a board the person has written into goes on being theirs under another name, and once it was taken away and brought back", async () => {
  const next = lockers.replace("五号柜", "八号柜"), M = "值班.dc.html";
  { const one = await newly(lockers, next); await rename(one.at(N), one.at(M)); await one.folder.guard(); assert.match((await one.folder.byHand()).join(), /使用者自己改过.*值班\.dc\.html.*八号柜/); assert.equal((await came(one, lockers, M)).now, next); }
  { const one = await newly(lockers); await rename(one.at(N), one.at(M)); await one.folder.guard(); const { said, page, kept } = await came(one, its, M); assert.match(said, /三号柜/); assert.deepEqual([page.length, kept], [1, [lockers]]); }
  { const one = await newly(lockers, next); await one.folder.save({ files: [{ path: N, text: null, base: hash(next), from: next }] }); await one.folder.save({ files: [{ path: N, text: next, base: null, from: null }] }); const { said, now } = await came(one, lockers); assert.match(said, /已经替你放回去/); assert.equal(now, next); }
  // An agent that has read what stood there in between; and one that puts the board where the person has another.
  { const last = next.replace("八号柜", "九号柜"), one = await newly(lockers, next, last); await rename(one.at(N), one.at(M)); await one.folder.guard(); assert.equal((await came(one, next.replace("三号柜", "一号柜"), M)).now, last.replace("三号柜", "一号柜")); }
  { const one = await newly(lockers); await one.folder.save({ files: [{ path: M, text: its, base: null, from: null }] }); await rename(one.at(N), one.at(M)); await one.folder.guard(); await came(one, page("别的", "话"), M); const { texts } = await one.folder.version(1); assert.deepEqual([texts[N].text, texts[M].text], [lockers, its]); }
  { const one = await canvas(); for (const [path, text, from] of [[A, mine, was], [N, its, null]]) await one.folder.save({ files: [{ path, text, base: from === null ? null : hash(from), from }] }); await rename(one.at(A), one.at(N)); await one.folder.guard(); await came(one, page("别的", "话")); const all = []; for (const { n } of await one.folder.versions()) all.push(...Object.values((await one.folder.version(n)).texts).map(({ text }) => text)); assert.ok(all.includes(mine) && all.includes(its)); }
  // Where the person has taken another away before: that has no part in it.
  { const one = await newly(lockers, next), more = next.replace("三号柜", "一号柜"), save = (text, from) => one.folder.save({ files: [{ path: M, text, base: from === null ? null : hash(from), from }] }); await save(its, null); await save(null, its); await rename(one.at(N), one.at(M)); await one.folder.guard(); await save(more, next); assert.match((await came(one, lockers, M)).now, /一号柜.*八号柜/); }
  // Another board under the name of one taken away is that other one.
  { const one = await newly(lockers), save = (text, from) => one.folder.save({ files: [{ path: N, text, base: from === null ? null : hash(from), from }] }); await save(null, lockers); await save(its, null); await one.folder.guard(); assert.deepEqual([await one.folder.byHand(), (await one.folder.versions()).length], [[], 0]); assert.deepEqual((await came(one, lockers)).kept, [its]); }
  // Its place on the wall is in the version, though the agent has taken it out of the list as well.
  { const one = await newly(lockers), { index, indexHash } = await one.folder.read(), without = await readFile(one.at(LIST), "utf8"); index.boards[N].x = 901; assert.equal((await one.folder.save({ index: { value: index, base: indexHash } })).ok, true); await one.folder.save({ files: [{ path: N, text: next, base: hash(lockers), from: lockers }] }); await one.folder.byHand(); await writeFile(one.at(LIST), without); await came(one, null); assert.equal((await one.folder.version(1)).index.boards[N].x, 901); }
  // Somebody else's canvas put together with this one has changed a word in it meanwhile.
  { const one = await newly(lockers); await one.folder.alone(async () => { await one.folder.put(N, lockers, next); await one.folder.hand.goesOn(N, lockers, next, had => had.replace("五号柜", "八号柜")); }); assert.deepEqual((await came(one, its)).kept, [next]); }
  // As it was when somebody else wrote over it, however often the person had gone on with it.
  { const third = next.replace("三号柜", "一号柜"), one = await newly(lockers, next, third, third.replace("周一", "周五")); assert.deepEqual((await came(one, its)).kept, [third.replace("周一", "周五")]); }
});
test("what an agent has made stays its own: taken away by the person and brought back, or copied, it may write that anew and nobody is told that something of the person's is gone", async () => {
  const back = async (one, text) => { for (const [next, from] of [[null, text], [text, null]]) assert.equal((await one.folder.save({ files: [{ path: A, text: next, base: from === null ? null : hash(from), from }] })).ok, true); };
  { const one = await canvas(); await one.folder.byHand(); await back(one, was); assert.deepEqual(await came(one, its, A), { said: "", page: [], kept: [], now: its }); }
  for (const texts of [[was], [was, later, was]]) { const one = await newly(...texts); await pause(20); assert.deepEqual((await came(one, null)).kept, [was]); assert.deepEqual(await came(one, its, A), { said: "", page: [], kept: [was], now: its }); }
  // Written by the agent while it was away: what the person had there before has no part in what they change in it now.
  { const one = await newly(lockers, lockers.replace("五号柜", "八号柜"), lockers.replace("五号柜", "九号柜")), last = lockers.replace("五号柜", "九号柜"), more = its.replace("先登记", "先签名"); await one.folder.save({ files: [{ path: N, text: null, base: hash(last), from: last }] }); await writeFile(one.at(N), its); await one.folder.save({ files: [{ path: N, text: more, base: hash(its), from: its }] }); assert.deepEqual(readdirSync(one.at(".canvas/hand")).filter(name => /steps$/.test(name)), []); assert.match((await one.folder.byHand()).join(), /“先登记” → “先签名”/); }
  // So many are remembered, and no more.
  { const one = await canvas(); for (let i = 0; i < 30; i++) { const path = `第${i}块.dc.html`; await one.folder.save({ files: [{ path, text: its, base: null, from: null }] }); await one.folder.save({ files: [{ path, text: null, base: hash(its), from: its }] }); } assert.equal(Object.keys((await one.folder.hand.all()).away).length, 24); assert.equal(readdirSync(one.at(".canvas/hand")).length, 24 * 2 + 1); }
});
test("a folder where the person's new board was is one that is gone, and holds up no other", async () => {
  const one = await newly(lockers); await rm(one.at(N)); await mkdir(one.at(N)); await one.folder.guard(); assert.match((await one.folder.byHand()).join(), /你删掉了.*三号柜/); assert.equal((await one.folder.version(1)).texts[N].text, lockers); assert.equal((await one.folder.save({ files: [{ path: A, text: mine, base: hash(was), from: was }] })).ok, true);
});
test("while no version can be kept nothing more goes over what the person had: neither what they write into the agent's text, nor its removal", async () => {
  for (const [then, next] of /** @type {Array<[string | null, string | null]>} */ ([[its, its.replace("先登记", "先签名")], [its, null], [null, its], [its, lockers]])) {
    const one = await newly(lockers), list_ = await readFile(one.at(LIST), "utf8"); await writeFile(one.at(LIST), "{"); if (then === null) await rm(one.at(N)); else await writeFile(one.at(N), then); await one.folder.guard();
    const { held } = await one.folder.save({ files: [{ path: N, text: next, base: then === null ? null : hash(then), from: then }] });
    // The person's own again: that may stand there.
    if (next === lockers) { assert.deepEqual([held, await one.text(N)], [{}, lockers]); continue; }
    assert.deepEqual(Object.keys(held), [N]); assert.equal(existsSync(one.at(N)) ? await one.text(N) : null, then);
    await writeFile(one.at(LIST), list_); await one.folder.guard(); assert.equal((await one.folder.version(1)).texts[N].text, lockers);
    assert.deepEqual((await one.folder.save({ files: [{ path: N, text: next, base: then === null ? null : hash(then), from: then }] })).held, {});
  }
});
test("the list that can be read again right after the save has looked after what the person had: that is kept first all the same", async () => {
  const one = await newly(lockers), good = await one.text("canvas.json"), its = board("<p>别人的</p>"), next = board("<p>别人的，又加一句</p>"), guard = one.folder.hand.guard.bind(one.folder.hand); let looks = 0;
  await writeFile(one.at("canvas.json"), "{"); await writeFile(one.at(N), its); one.folder.hand.guard = async () => { await guard(); if (!looks++) await writeFile(one.at("canvas.json"), good); };
  const said = await one.folder.save({ files: [{ path: N, text: next, base: hash(its), from: its }] }); assert.deepEqual([said.ok, said.held, await one.text(N)], [true, {}, next]);
  assert.deepEqual((await Promise.all((await one.folder.versions()).map(({ n }) => one.folder.version(n)))).map(kept => kept.texts[N]?.text), [lockers]);
  // Never kept, as when somebody writes on and on: then it is not written over either, and the page tries again.
  const other = await newly(lockers); await writeFile(other.at(N), its); other.folder.hand.guard = async () => undefined;
  assert.deepEqual([(await other.folder.save({ files: [{ path: N, text: next, base: hash(its), from: its }] })).clash, await other.text(N)], [[N], its]);
});
test("things in one another ever deeper hold up nothing: the board is saved, and so are the others when an agent has written such a one", async () => {
  const deep = board(`${"<div>".repeat(9000)}三号柜${"</div>".repeat(9000)}`), one = await newly(deep); assert.equal(await one.text(N), deep);
  await writeFile(one.at(N), board("<div>".repeat(9000))); assert.equal((await one.folder.save({ files: [{ path: A, text: mine, base: hash(was), from: was }] })).ok, true); assert.equal((await one.folder.version(1)).texts[N].text, deep);
});
