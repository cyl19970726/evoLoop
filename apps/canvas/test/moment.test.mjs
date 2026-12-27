// An agent writes files by itself and knows nothing of the canvas's lock. What it writes in the very moment in which the canvas writes: between the
// reading and the writing, and in the moment in which one file goes and the other comes. Each is done at just that point; the last test leaves it to chance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once as comes } from "node:events";
import fs, { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { Folder, hash } from "../src/service/folder.mjs";
import { serve } from "../src/service/server.mjs";
import { goesAlong, takeIn } from "../src/service/share.mjs";
import { KEPT } from "../src/service/aside.mjs";
import { ways as howAgentsWrite } from "./agent.mjs";
import { fresh } from "./kit.mjs";
import { A, B, both, canvas, first, list, mine, once, page, pause, theirs, ways, was } from "./race.mjs";

const { renameSync } = fs;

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
    const { dir, folder, at } = await canvas(), whole = await folder.read(), other = await Folder.open(dir); await folder.ownSide();
    /** Moved aside, and the new one not there yet. */
    const begin = async id => { const side = join(dir, ".canvas", "aside", `${Date.now()}-${id}0a0a0a0`), text = await readFile(at(path), "utf8"); await mkdir(side, { recursive: true }); await writeFile(join(side, "about.json"), JSON.stringify({ path, real: path, was: hash(text), now: hash("x") })); await writeFile(join(side, "new"), text); await rename(at(path), join(side, "old")); return side; };
    const side = await begin("a"), looking = (async () => [await other.read(), await other.list(), await other.text(path)])(); await pause(60); await rename(join(side, "new"), at(path));
    const [seen, names, text] = await looking; assert.deepEqual([seen.index, seen.files, seen.trouble], [whole.index, whole.files, whole.trouble], path); assert.ok(names.includes(path)); assert.ok(text);
    // Nobody is there any more to end it: who opens the canvas next puts it right before looking.
    await begin("b"); assert.equal(existsSync(at(path)), false); await Folder.open(dir); assert.deepEqual((await folder.read()).index, whole.index); assert.ok(existsSync(at(path)));
  }
  // Taken away by somebody: gone, and not waited for.
  const { folder, at, save } = await canvas(); await save(mine, was); await rm(at(A)); const from = Date.now(); assert.equal((await folder.read()).files[A], undefined); assert.ok(Date.now() - from < 1000);
});
test("a change that cannot be made leaves the board where it was; a board that is a link stays one, also when the program ends half way", async t => {
  { const { folder, at, text, save } = await canvas(), real = fs.linkSync; let no = true;
    t.mock.method(fs, "linkSync", (from, to) => { if (no && to === at(A)) { no = false; fs.unlinkSync(from); throw Object.assign(new Error("EIO"), { code: "EIO" }); } return real(from, to); }); syncBuiltinESMExports();
    try { await assert.rejects(save(mine, was), /EIO/); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    assert.equal(await text(A), was); assert.equal((await save(mine, was)).ok, true); assert.equal(await text(A), mine); assert.deepEqual(await folder.lost(), []); }
  const { dir, folder, at, text, save } = await canvas(); await mkdir(at("放这")); await rename(at(A), at("放这/真的.html")); await symlink(at("放这/真的.html"), at(A));
  assert.equal((await save(mine, was)).ok, true); assert.ok(lstatSync(at(A)).isSymbolicLink()); assert.equal(await text("放这/真的.html"), mine); await folder.guard();
  const [side] = readdirSync(join(dir, ".canvas", "aside")).map(name => join(dir, ".canvas", "aside", name)); await writeFile(join(side, "new"), "x"); await rename(at("放这/真的.html"), join(side, "old")); await writeFile(join(side, "about.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(side, "about.json"), "utf8")), was: hash(mine) }));
  await folder.guard(); assert.equal(await text(A), mine);
});
test("on a drive that knows no second name for a file it goes the same way; what was moved aside does not stay for ever", async t => {
  t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" }); }); syncBuiltinESMExports();
  const { folder, at, text, save, dir } = await canvas(), real = fs.renameSync; let done = false;
  t.mock.method(fs, "renameSync", (...given) => { if (!done && given[0] === at(A)) { done = true; writeFileSync(at(A), theirs); } return real(...given); }); syncBuiltinESMExports();
  try { assert.equal((await save(mine, was)).ok, true); assert.equal(await text(A), both); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  const aside = join(dir, ".canvas", "aside"), names = readdirSync(aside); assert.ok(names.length); for (const name of names) await rename(join(aside, name), join(aside, name.replace(/^\d+/, String(Date.now() - KEPT - 1000)))); await folder.guard(); assert.deepEqual(readdirSync(aside), []);
});
test("the system never says that a file has changed: an agent writes, the person saves right after from what the page still has, and both stand", async t => {
  t.mock.method(fs, "watch", () => Object.assign(new EventEmitter(), { close() {} })); syncBuiltinESMExports();
  const { dir, at, text } = await canvas(), service = await serve(await Folder.open(dir)), { origin } = new URL(service.url);
  const save = async (next, from) => (await fetch(`${origin}/api/save`, { method: "POST", headers: { "x-canvas": "1", "content-type": "application/json", origin }, body: JSON.stringify({ files: [{ path: A, text: next, base: hash(from), from }] }) })).json();
  try {
    const { files } = await (await fetch(`${origin}/api/state`)).json(); assert.equal(files[A].text, was); await writeFile(at(A), theirs);
    const said = await save(first, was); assert.deepEqual([said.ok, said.texts[A]], [true, page("我写的话", "预览这样开")], "the page has what it did not know of with the answer"); assert.equal(await text(A), said.texts[A]);
    // An older copy once more, over what the page has just heard.
    await writeFile(at(A), page("第一段", "预览还是那样开")); const again = await save(page("我写的话，又加一句", "预览这样开"), said.texts[A]); assert.equal(again.ok, true); assert.equal(await text(A), page("我写的话，又加一句", "预览还是那样开"));
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); await service.close(); }
});
test("a hundred times, an agent writes while the person saves, at any moment and in any way: nothing of either is gone without a word", { timeout: 60_000 }, async t => {
  const agent = new Worker(new URL("./agent.mjs", import.meta.url)), gone = [], names = Object.keys(howAgentsWrite); let next = 0, stand = 0, refused = 0;
  agent.setMaxListeners(30);
  const answer = async id => { for (;;) { const [said] = await comes(agent, "message"); if (said.id === id) return said.went; } };
  const round = async id => {
    const { folder, at, text, save, dir } = await canvas(), how = names[id % names.length]; await save(first, was);
    const went = answer(id); agent.postMessage({ id, at: at(A), text: theirs, how, late: Math.random() * 4 }); const { clash } = await save(mine, first), wrote = await went; await pause(130); await folder.guard();
    // In the board; or in a version or beside it, and said.
    const end = await text(A), kept = [...(await folder.versions()).flatMap(one => Object.values(one.files)).map(key => readFileSync(join(dir, ".canvas", "texts", key), "utf8"))], beside = join(dir, ".canvas", "replaced"); if (existsSync(beside)) for (const name of readdirSync(beside)) kept.push(readFileSync(join(beside, name), "utf8"));
    const said = clash.length + (await folder.lost()).length + (await folder.byHand()).filter(one => /另一份放在/.test(one)).length > 0, found = words => end.includes(words) || said && kept.some(one => one.includes(words));
    if (end === both) stand++; else if (wrote !== "written") refused++;
    if (!found("我写的话，又加一句")) gone.push(`${how}: the person's`); if (wrote === "written" && !found("预览这样开")) gone.push(`${how}: the agent's`);
  };
  try { await Promise.all([1, 2, 3, 4].map(async () => { while (next < 100) await round(next++); })); } finally { await agent.terminate(); }
  t.diagnostic(`both on the board: ${stand} of 100; the agent's program was told that there is no such file: ${refused}`); assert.deepEqual(gone, []);
});
