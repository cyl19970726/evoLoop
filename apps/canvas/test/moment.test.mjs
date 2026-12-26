// An agent writes files by itself and knows nothing of the canvas's lock. What it writes in the very moment in which the canvas writes: between the
// reading and the writing, and in the moment in which one file goes and the other comes. Each is done at just that point, not by chance.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { Folder, hash } from "../src/service/folder.mjs";
import { goesAlong, takeIn } from "../src/service/share.mjs";
import { fresh } from "./kit.mjs";

const page = (one, two) => `<!doctype html>\n<html><body><div><p>${one}</p>\n<p>${two}</p></div>\n</body></html>\n`, A = "A.dc.html", B = "B.dc.html", pause = ms => new Promise(done => setTimeout(done, ms));
const was = page("第一段", "预览怎么开"), first = page("我写的话", "预览怎么开"), mine = page("我写的话，又加一句", "预览怎么开"), theirs = page("第一段", "预览这样开"), both = page("我写的话，又加一句", "预览这样开");
const list = (more = {}) => ({ v: 3, title: "一张", pages: [], order: [A, B], boards: { [A]: { x: 0, y: 0, w: 600, h: 300, title: "甲" }, [B]: { x: 700, y: 0, w: 600, h: 300, title: "乙" } }, notes: {}, ...more });
const canvas = async () => {
  const made = await fresh(); await writeFile(join(made, "canvas.json"), JSON.stringify(list())); for (const path of [A, B]) await writeFile(join(made, path), was);
  const folder = await Folder.open(made), dir = folder.root, at = path => join(dir, path);
  return { dir, folder, at, text: path => readFile(at(path), "utf8"), index: async () => JSON.parse(await readFile(at("canvas.json"), "utf8")), save: (text, from) => folder.save({ files: [{ path: A, text, base: hash(from), from }] }) };
};
/** Once, right before this call to the system is made for this file. @param {import("node:test").TestContext} t */
function once(t, call, at, work) {
  const real = fs[call]; let done = false;
  t.mock.method(fs, call, (...given) => { if (!done && given.includes(at)) { done = true; work(); } return real(...given); }); syncBuiltinESMExports();
  return () => { t.mock.restoreAll(); syncBuiltinESMExports(); assert.ok(done, `${call} was to be made for ${at}`); };
}
const { renameSync } = fs;
const ways = { "over the old one": ["renameSync", at => writeFileSync(at, theirs)], "another in its place": ["renameSync", at => { writeFileSync(`${at}.agent`, theirs); renameSync(`${at}.agent`, at); }], "anew, while there is none": ["linkSync", at => writeFileSync(at, theirs)] };

test("what an agent writes in the moment of saving stays, and so does what the person wrote", async t => {
  for (const [how, [call, write]] of Object.entries(ways)) {
    const { folder, at, text, save } = await canvas(); await save(first, was);
    const over = once(t, call, at(A), () => write(at(A))), said = await save(mine, first); over();
    assert.equal(await text(A), both, how); assert.deepEqual([said.ok, said.texts[A], said.hashes[A]], [true, both, hash(both)], how); assert.deepEqual(await folder.lost(), []);
  }
});
test("a file an agent has emptied and is still writing is not taken for what it wrote; one it had open from before is looked at once more", async t => {
  { const { at, text, save } = await canvas(); await save(first, was); let file = 0, wrote = pause(0);
    // Its time may be a little ahead of the clock.
    const over = once(t, "renameSync", at(A), () => { file = fs.openSync(at(A), "w"); fs.futimesSync(file, new Date(), new Date(Date.now() + 40)); wrote = pause(60).then(() => { fs.writeSync(file, theirs); fs.closeSync(file); }); }), said = await save(mine, first); over(); await wrote;
    assert.equal(await text(A), both); assert.equal(said.ok, true); }
  { const { folder, at, text, save } = await canvas(); await save(first, was); const file = fs.openSync(at(A), "r+");
    await save(mine, first); fs.ftruncateSync(file, 0); fs.writeSync(file, theirs, 0); fs.closeSync(file); assert.equal(await text(A), mine, "written into the one that is gone");
    await folder.guard(); assert.equal(await text(A), both); assert.match((await folder.byHand()).join(), /你写第 1 块“甲”（A\.dc\.html）用的是旧稿/); }
  // Something else stands there by now: that stays, the other is not lost, and it is said where it is.
  { const { folder, at, text, save, dir } = await canvas(), file = fs.openSync(at(A), "r+"), other = page("别的程序写的", "别的程序写的"); await save(mine, was); await writeFile(at(A), other); await folder.guard();
    const stands = await text(A); fs.ftruncateSync(file, 0); fs.writeSync(file, theirs, 0); fs.closeSync(file); const said = (await folder.byHand()).join("\n"), where = /另一份放在 (\S+)/.exec(said)?.[1]; assert.equal(await text(A), stands); assert.ok(where, said); assert.equal(readFileSync(join(dir, where), "utf8"), theirs); }
});
test("what the canvas puts back does not go over what an agent writes just then", async t => {
  for (const [how, [call, write]] of Object.entries(ways)) {
    const { folder, at, text, save } = await canvas(); await save(mine, was); await writeFile(at(A), was.replace("怎么开", "先这样开"));
    const over = once(t, call, at(A), () => write(at(A))); await folder.guard(); over(); assert.equal(await text(A), both, how);
  }
});
test("the list of places: what an agent writes into it while a command or the page does stays, and so does the command's", async t => {
  for (const [how, [call]] of Object.entries(ways)) {
    const { folder, at, index } = await canvas(), agents = list({ launch: { file: B }, notes: { n1: { kind: "text", x: 5, y: 5, text: "它写的便条" } } }); agents.boards[B].x = 1400;
    const write = file => { if (how.startsWith("another")) { writeFileSync(`${file}.agent`, JSON.stringify(agents)); renameSync(`${file}.agent`, file); } else writeFileSync(file, JSON.stringify(agents)); };
    let over = once(t, call, at("canvas.json"), () => write(at("canvas.json"))); await folder.changeIndex(({ index }) => { index.boards[A].y = 900; index.order = [B, A]; }); over();
    const now = await index(); assert.deepEqual([now.boards[A].y, now.boards[B].x, now.notes.n1?.text, now.launch?.file, now.order], [900, 1400, "它写的便条", B, [B, A]], how);
    // The page is told, and does it again with what stands there.
    const raw = await readFile(at("canvas.json"), "utf8"), value = JSON.parse(raw); value.boards[A].x = 77; over = once(t, call, at("canvas.json"), () => write(at("canvas.json"))); const said = await folder.save({ index: { value, base: hash(raw) } }); over();
    assert.deepEqual([said.ok, said.clash], [false, ["canvas.json"]], how); assert.deepEqual(await index(), agents, how);
  }
  const { folder, at } = await canvas(), over = once(t, "renameSync", at("canvas.json"), () => writeFileSync(at("canvas.json"), "{ 写坏了")); await assert.rejects(folder.changeIndex(({ index }) => { index.boards[A].y = 900; }), /读不懂/); over(); assert.equal(await readFile(at("canvas.json"), "utf8"), "{ 写坏了");
});
test("a board an agent writes in the moment in which it is taken away, or put back as it was: it stays, that is said, and the others are done", async t => {
  { const { folder, at, text, index } = await canvas(), over = once(t, "renameSync", at(A), () => writeFileSync(at(A), theirs)); await assert.rejects(folder.remove([A, B], "智能体"), /A\.dc\.html 刚刚又改过，没有撤，别的都撤了/); over();
    assert.equal(await text(A), theirs); assert.equal(existsSync(at(B)), false); const { boards } = await index(); assert.equal(boards[A]?.title, "甲"); assert.equal(boards[B], undefined); }
  for (const paths of [[], [A, B]]) {
    const { folder, at, text } = await canvas(); const { n } = await folder.sure("开头", "智能体"); for (const path of [A, B]) await writeFile(at(path), page("后来的", "后来的"));
    const over = once(t, "renameSync", at(A), () => writeFileSync(at(A), theirs)); await assert.rejects(folder.restore(n, paths, "智能体"), /A\.dc\.html 刚刚又改过，没有退，别的都退回了第 1 版/); over(); assert.deepEqual([await text(A), await text(B)], [theirs, was]);
  }
  // A whole version that has not got it.
  const { folder, at, text, index } = await canvas(), C = "C.dc.html"; const { n } = await folder.sure("开头", "智能体"); await writeFile(at(C), was); const over = once(t, "renameSync", at(C), () => writeFileSync(at(C), theirs)); await assert.rejects(folder.restore(n, [], "智能体"), /C\.dc\.html 刚刚又改过，没有退/); over(); assert.equal(await text(C), theirs); assert.ok((await index()).boards[C]);
});
test("the other side's changes are not put over what an agent writes just then: they come the next time", async t => {
  const { folder, at, text } = await canvas(), dir = await fresh(); await writeFile(join(dir, "canvas.json"), JSON.stringify(list())); for (const path of [A, B]) await writeFile(join(dir, path), was);
  for (const { path, body } of await goesAlong(folder)) { await mkdir(join(dir, path, ".."), { recursive: true }); await writeFile(join(dir, path), body); }
  const hers = page("她改的", "预览怎么开"); for (const path of [A, B]) await writeFile(join(dir, path), hers); const other = await Folder.open(dir); await goesAlong(other);
  const over = once(t, "renameSync", at(A), () => writeFileSync(at(A), theirs)), said = await takeIn(folder, other, "小李"); over();
  assert.equal(await text(A), theirs); assert.equal(await text(B), hers); assert.match(said.clash.join(), /甲.*你这边刚刚又改过，对方的没有放进来/); assert.equal(said.came.length, 1, said.came.join());
  await takeIn(folder, other, "小李"); assert.equal(await text(A), page("她改的", "预览这样开"));
});
test("who looks in the moment in which a file is changed sees it all the same; a change that was broken off is put right", async () => {
  for (const path of [A, "canvas.json"]) {
    const { dir, folder, at } = await canvas(), whole = await folder.read(); await folder.ownSide();
    /** Moved aside, and the new one not there yet. */
    const begin = async id => { const side = join(dir, ".canvas", "aside", `${Date.now()}-${id}`), text = await readFile(at(path), "utf8"); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path, was: hash(text), now: hash("x") })); await writeFile(join(side, "new"), text); await rename(at(path), join(side, "old")); return side; };
    const side = await begin("a"), looking = Folder.open(dir).then(async other => [await other.read(), await other.list(), await other.text(path)]); await pause(60); await rename(join(side, "new"), at(path));
    const [seen, names, text] = await looking; assert.deepEqual([seen.index, seen.files, seen.trouble], [whole.index, whole.files, whole.trouble], path); assert.ok(names.includes(path)); assert.ok(text);
    await begin("b"); assert.equal(existsSync(at(path)), false); await (await Folder.open(dir)).guard(); assert.deepEqual((await folder.read()).index, whole.index); assert.ok(existsSync(at(path)));
  }
  // Taken away by somebody: gone, and not waited for.
  const { folder, at, save } = await canvas(); await save(mine, was); await rm(at(A)); const from = Date.now(); assert.equal((await folder.read()).files[A], undefined); assert.ok(Date.now() - from < 1000);
});
test("on a drive that knows no second name for a file it goes the same way; what was moved aside does not stay for ever", async t => {
  t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" }); }); syncBuiltinESMExports();
  const { folder, at, text, save, dir } = await canvas(), real = fs.renameSync; let done = false;
  t.mock.method(fs, "renameSync", (...given) => { if (!done && given[0] === at(A)) { done = true; writeFileSync(at(A), theirs); } return real(...given); }); syncBuiltinESMExports();
  try { assert.equal((await save(mine, was)).ok, true); assert.equal(await text(A), both); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  const aside = join(dir, ".canvas", "aside"), names = readdirSync(aside); assert.ok(names.length); for (const name of names) await rename(join(aside, name), join(aside, name.replace(/^\d+/, String(Date.now() - 60_000)))); await folder.guard(); assert.deepEqual(readdirSync(aside), []);
});
