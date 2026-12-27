// What waits to be saved when the page is closed by force, or is gone at once: the browser has it too, and the canvas opened anew goes on with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { serve } from "../src/service/server.mjs";
import { kept, leaf } from "./leaf.mjs";
import { A, B, canvas, page as board, pause } from "./race.mjs";

const LIST = "canvas.json", N = "新的.dc.html", put = board("周一 三号柜", "周二 五号柜"), hers = put.replace("五号柜", "八号柜"), its = board("借钥匙", "先登记再领走"), WAITS = "画布的清单坏了，你写的先留在这一页，改好了会自己存";
const till = async (is, what) => { for (let i = 0; i < 400; i++) { if (await is()) return; await pause(25); } assert.fail(`never: ${what}`); };
/** A canvas whose list is wrong, and a page of it that is closed with what `does` has done there. @param {import("node:test").TestContext} t */
async function shut(t, does, wrong = true) {
  kept.clear(); const one = await canvas(); await writeFile(one.at(A), put); const service = await serve(one.folder), pages = /** @type {any[]} */ ([]), opens = async how => { const page = await leaf(service.url, how); pages.push(page); return page; }, good = await one.text(LIST);
  t.after(async () => { for (const page of pages) page.close(); await service.close(); });
  const page = await opens(); if (wrong) { await writeFile(one.at(LIST), "{"); await till(() => page.S.broken, "it hears that the list is wrong"); }
  await does(page, one); await pause(400); page.close();
  return { ...one, good, page, opens, service, mends: () => writeFile(one.at(LIST), good), texts: async (path = A) => { const all = []; for (const { n } of await one.folder.versions()) all.push((await one.folder.version(n)).texts[path]?.text); return all; } };
}
/** The service does not answer any more: nothing arrives. */ const gone = page => { page.sending = () => { throw new Error("gone"); }; };

test("what was written and did not arrive is there when the canvas is opened anew, is saved then, and the browser has it no longer", async t => {
  const { opens, text } = await shut(t, page => { gone(page); page.commit("改字", { files: { [A]: hers } }); page.commit("写一张", { index: draft => { draft.notes.n1 = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "先问仓库" }; } }); }, false);
  assert.equal(await text(A), put); const page = await opens(); assert.deepEqual([page.S.files.get(A).text, page.S.index.notes.n1?.text, page.S.saving], [hers, "先问仓库", true]);
  assert.equal(await page.flush(), true); assert.equal(await text(A), hers); assert.equal((await opens()).S.index.notes.n1.text, "先问仓库"); await till(() => !kept.size, "nothing left behind"); assert.deepEqual(page.says(), []);
});
test("while the list is wrong it goes on waiting, and is said to; once it is good it is saved, with the place of a new board, and what the agent did meanwhile", async t => {
  const { opens, text, index, at, mends } = await shut(t, async page => { page.commit("加一块", { files: { [N]: put }, index: draft => { draft.boards[N] = { x: 0, y: 400, w: 600, h: 300, title: "新的" }; draft.order.push(N); draft.notes.n1 = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "先问仓库" }; } }); });
  const page = await opens(); assert.deepEqual([page.S.files.get(N)?.text, page.S.index.boards[N]?.title, page.S.index.notes.n1?.text, page.S.saving], [put, "新的", "先问仓库", true]); await writeFile(at(B), its); await till(() => page.S.files.get(B).text === its, "the agent's comes in"); assert.equal(page.S.index.boards[N].title, "新的");
  await mends(); await till(() => !page.S.saving, "it saves itself"); const now = await index(); assert.deepEqual([await text(N), now.boards[N].x, now.boards[N].y, now.boards[N].title, now.notes.n1.text, await text(B)], [put, 0, 400, "新的", "先问仓库", its]); await till(() => !kept.size, "nothing left behind");
});
test("what an agent has written in the same place since stands, and the person's is in a version and on offer; elsewhere both stand", async t => {
  const away = page => { gone(page); page.commit("改字", { files: { [A]: hers } }); };
  { const { opens, text, at } = await shut(t, away, false), then = put.replace("三号柜", "一号柜"); await writeFile(at(A), then); const page = await opens(); assert.equal(page.S.files.get(A).text, then.replace("五号柜", "八号柜"), "seen at once"); assert.equal(await page.flush(), true); assert.equal(await text(A), then.replace("五号柜", "八号柜")); }
  const { opens, text, texts, at } = await shut(t, away, false), then = put.replace("五号柜", "九号柜"); await writeFile(at(A), then); const page = await opens(); await page.flush(); await till(() => !page.S.saving, "it is settled");
  assert.deepEqual([await text(A), page.S.files.get(A).text], [then, then]); assert.ok((await texts()).includes(hers)); assert.match(page.says().join(), /同一处刚有人改过.*八号柜/);
});
test("a board the agent has taken away since comes back with what the person wrote on it, where it stood", async t => {
  const { opens, text, at, index } = await shut(t, page => { gone(page); page.commit("改字", { files: { [A]: hers } }); }, false); const had = await index(), { [A]: place, ...rest } = had.boards; await rm(at(A)); await writeFile(at(LIST), JSON.stringify({ ...had, boards: rest, order: [B] }));
  const page = await opens(); assert.equal(await page.flush(), true); assert.equal(await text(A), hers); assert.equal((await index()).boards[A].title, place.title);
});
test("a board taken away goes, but not when somebody has written on it since", async t => {
  const takes = page => { gone(page); page.commit("拿掉", { files: { [A]: null }, index: draft => { delete draft.boards[A]; draft.order = draft.order.filter(one => one !== A); } }); };
  { const { opens, at } = await shut(t, takes, false), page = await opens(); assert.equal(page.S.files.has(A), false); assert.equal(await page.flush(), true); await assert.rejects(rm(at(A)), /ENOENT/); }
  const { opens, at, text, index } = await shut(t, takes, false); await writeFile(at(A), its); const page = await opens(); assert.equal(page.S.files.get(A)?.text, its); assert.equal(await page.flush(), true); assert.equal(await text(A), its); assert.ok((await index()).boards[A]);
});
test("a note taken away goes, but not when its words are others by now; one the person wrote on stands where the agent has put it", async t => {
  for (const [then, stands] of [["先问仓库", undefined], ["先问仓库，周日不开", "先问仓库，周日不开"]]) {
    const note = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "先问仓库" }, { opens, index, at } = await shut(t, async page => { page.commit("写一张", { index: draft => { draft.notes.n1 = note; } }); assert.equal(await page.flush(), true); gone(page); page.commit("拿掉", { index: draft => { delete draft.notes.n1; } }); }, false);
    await writeFile(at(LIST), JSON.stringify({ ...await index(), notes: { n1: { ...note, text: then } } })); const page = await opens(); await page.flush(); assert.equal((await index()).notes.n1?.text, stands); assert.equal(page.S.index.notes.n1?.text, stands);
  }
  // Its words changed by the person, and where it is by the agent: both.
  const { opens, index, at } = await shut(t, async page => { page.commit("写一张", { index: draft => { draft.notes.n1 = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "先问仓库" }; } }); assert.equal(await page.flush(), true); gone(page); page.commit("改字", { index: draft => { draft.notes.n1.text = "先问前台"; } }); }, false);
  const had = await index(); had.notes.n1.x = 900; await writeFile(at(LIST), JSON.stringify(had)); await (await opens()).flush(); const { n1 } = (await index()).notes; assert.deepEqual([n1.text, n1.x], ["先问前台", 900]);
});
test("a page that is still open keeps its own: another one neither takes it nor clears it away; and two that were closed are both taken up", async t => {
  const { opens, index, mends } = await shut(t, async () => undefined), writes = (page, id) => page.commit("写一张", { index: draft => { draft.notes[id] = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: `我是 ${id}` }; } });
  const first = await opens(); writes(first, "n1"); await till(() => kept.size === 1, "the browser to have it"); const second = await opens(); assert.equal(second.S.index.notes.n1, undefined); writes(second, "n2"); await pause(300); assert.equal(kept.size, 2);
  await opens(); await pause(300); assert.equal(kept.size, 2); first.close(); second.close(); await mends(); const page = await opens(); await till(() => !page.S.saving, "saved"); const { notes } = await index(); assert.deepEqual([notes.n1?.text, notes.n2?.text], ["我是 n1", "我是 n2"]); await till(() => !kept.size, "nothing left behind");
});
test("two that were closed had each written on the same board: what either wrote is there; where it cannot be saved yet, the other's stays where it is", async t => {
  const one = put.replace("三号柜", "一号柜"), both = one.replace("五号柜", "八号柜"), writes = async (opens, text) => { const page = await opens(); gone(page); page.commit("改字", { files: { [A]: text } }); await pause(400); return page; };
  const { opens, text } = await shut(t, async () => undefined, false), first = await writes(opens, one), second = await writes(opens, hers); assert.equal(kept.size, 2); first.close(); second.close();
  const page = await opens(); assert.equal(await page.flush(), true); assert.equal(await text(A), both); await till(() => !kept.size, "nothing left behind");
});
test("while one goes on and on, and nothing is sent yet, the browser has it already", async t => {
  const { opens } = await shut(t, async () => undefined, false), page = await opens(), before = page.saves; for (let i = 0; i < 6; i++) { page.commit("改字", { files: { [A]: hers.replace("周一", `周一${i}`) } }); await pause(60); }
  assert.equal(page.saves, before); assert.match(JSON.stringify([...kept.values()]), /周一[2-5]/); await page.flush();
});
test("where the browser keeps nothing, or has no room, the page saves as ever; and what cannot be read is let be", async t => {
  const { opens, text } = await shut(t, async () => undefined, false), page = await opens();
  // Not an older state of it either: what was taken back since would come again.
  page.sending = () => { throw new Error("gone"); }; page.commit("改字", { files: { [A]: its } }); await till(() => kept.size === 1, "the browser to have it"); page.full = true; page.commit("改字", { files: { [A]: put } }); page.commit("改字", { files: { [A]: hers } }); await till(() => !kept.size, "the older state to go"); page.sending = null;
  page.commit("改字", { files: { [A]: hers } }); assert.equal(await page.flush(), true); assert.equal(await text(A), hers);
  page.close(); kept.set(`${page.S.root}\0x`, { another: "shape" }); const next = await opens(); assert.equal(next.S.files.get(A).text, hers); assert.equal(next.S.saving, false); assert.equal(kept.size, 0);
});
test("what an agent has done since with the same note, place or name stands, and the person's is on offer; what only one of the two has touched is as they left it", async t => {
  const note = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "先问仓库" };
  const { opens, index, at } = await shut(t, async page => { page.commit("写一张", { index: draft => { draft.notes.n1 = note; } }); assert.equal(await page.flush(), true); gone(page); page.commit("改", { index: draft => { draft.notes.n1.text = "先问前台"; draft.notes.n1.w = 300; draft.boards[A].x = 100; draft.boards[A].title = "借钥匙"; draft.title = "我起的名字"; } }); }, false);
  const had = await index(); had.notes.n1.text = "钥匙在三号柜"; had.notes.n1.y = 60; had.boards[A].x = 5000; had.title = "智能体起的名字"; await writeFile(at(LIST), JSON.stringify(had));
  const page = await opens(); assert.equal(await page.flush(), true); const now = await index();
  assert.deepEqual([now.notes.n1.text, now.notes.n1.w, now.notes.n1.y, now.boards[A].x, now.boards[A].title, now.title], ["钥匙在三号柜", 300, 60, 5000, "借钥匙", "智能体起的名字"]);
  const line = page.lines().find(one => /上次没存上的，有 3 处.*你写的是“先问前台”/.test(one.children[0].textContent)); assert.ok(line, page.says().join());
  line.children.at(-1).onclick(); assert.equal(await page.flush(), true); const mine = await index(); assert.deepEqual([mine.notes.n1.text, mine.notes.n1.w, mine.notes.n1.y, mine.boards[A].x, mine.title], ["先问前台", 300, 60, 100, "我起的名字"]);
});
test("a board taken away goes also when the agent has only moved it since, and nothing of it is left in the list", async t => {
  const { opens, at, index } = await shut(t, page => { gone(page); page.commit("拿掉", { files: { [A]: null }, index: draft => { delete draft.boards[A]; draft.order = draft.order.filter(one => one !== A); } }); }, false);
  const had = await index(); had.boards[A].x = 900; await writeFile(at(LIST), JSON.stringify(had)); const page = await opens(); assert.equal(await page.flush(), true); await assert.rejects(rm(at(A)), /ENOENT/); const now = await index(); assert.deepEqual([now.boards[A], now.order], [undefined, [B]]);
});
test("saved, but the page was gone before it heard so: it is not done once more over what an agent did with it after that", async t => {
  const { opens, index, at } = await shut(t, async (page, one) => { page.held = new Promise(() => undefined); page.commit("写一张", { index: draft => { draft.notes.n1 = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "先问仓库" }; draft.boards[A].x = 100; } }); await till(async () => (await one.index()).notes.n1, "it to arrive"); }, false);
  const had = await index(); assert.equal(had.notes.n1.text, "先问仓库", "it did arrive"); had.notes.n1.text = "钥匙在三号柜"; had.boards[A].x = 5000; await writeFile(at(LIST), JSON.stringify(had));
  await (await opens()).flush(); const now = await index(); assert.deepEqual([now.notes.n1.text, now.boards[A].x], ["钥匙在三号柜", 5000]);
});
test("while a save is on its way the browser has it still; and another canvas in the same browser does not get it", async t => {
  const { opens, page } = await shut(t, async page => { page.held = new Promise(() => undefined); page.commit("改", { files: { [A]: hers }, index: draft => { draft.boards[A].x = 100; } }); await pause(400); page.commit("再改", { index: draft => { draft.boards[B].x = 900; } }); }, false);
  const [[name, left]] = kept; assert.deepEqual([left.files.map(one => one.path), left.index.map(one => one.key).sort()], [[A], [`boards:${A}`, `boards:${B}`]]);
  kept.delete(name); kept.set(name.replace(page.S.root, `${page.S.root}别的`), left); const next = await opens(); assert.equal(next.S.index.boards[B].x, 700); assert.equal(kept.size, 1); kept.clear();
});
test("two were closed while the list was wrong: each waits with the browser till it can be saved, none is thrown away", async t => {
  const { opens, mends, index } = await shut(t, async () => undefined), writes = async id => { const page = await opens(); page.commit("写一张", { index: draft => { draft.notes[id] = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: `我是 ${id}` }; } }); return page; };
  const first = await writes("n1"), second = await writes("n2"); await pause(300); first.close(); second.close(); const page = await opens(); await pause(300); assert.equal(kept.size, 2); assert.equal(Object.keys(page.S.index.notes).length, 1); page.close(); assert.equal(kept.size, 2);
  await mends(); const last = await opens(); await till(() => !last.S.saving, "saved"); const { notes } = await index(); assert.deepEqual([notes.n1?.text, notes.n2?.text], ["我是 n1", "我是 n2"]);
});
test("opened anew while the list is wrong still: nothing is told of it, or thrown away, till it can be read; then what an agent did meanwhile stands, and all else is as the person left it", async t => {
  const all = /** @type {any[]} */ ([]); t.after(async () => { for (const one of all) await one.close(); });
  const note = (text, x = 5) => ({ kind: "sticky", x, y: 6, w: 200, h: 120, text });
  for (const theirs of [null, had => { had.notes.n1.text = "钥匙在三号柜"; had.notes.n1.x = 900; had.boards[B].x = 5000; }]) for (const twice of [false, true]) {
    kept.clear(); const one = await canvas(), service = await serve(one.folder), good = { ...await one.index(), notes: { n1: note("先问仓库"), n2: note("不要了", 300) } }; await writeFile(one.at(LIST), JSON.stringify(good)); await writeFile(one.at("C.dc.html"), put);
    const first = await leaf(service.url); all.unshift(first); all.push(service); await writeFile(one.at(LIST), "{"); await till(() => first.S.broken, "it hears that the list is wrong");
    first.commit("改", { files: { "C.dc.html": null }, index: draft => { draft.notes.n1.text = "先问前台"; delete draft.notes.n2; draft.boards[B].x = 800; draft.title = "我起的名字"; delete draft.boards["C.dc.html"]; } }); await pause(400); first.close();
    let page = await leaf(service.url); all.unshift(page); if (twice) { await pause(300); page.close(); page = await leaf(service.url); all.unshift(page); }
    assert.deepEqual([page.S.index.notes.n1.text, page.S.index.boards[B].x, page.S.index.title, page.S.saving, page.says().filter(say => !/读不懂|清单坏了/.test(say))], ["先问前台", 800, "我起的名字", true, []]);
    good.boards["C.dc.html"] = { x: 0, y: 900, w: 600, h: 300, title: "丙" }; good.order.push("C.dc.html"); theirs?.(good); await writeFile(one.at(LIST), JSON.stringify(good)); await till(() => !page.S.broken && !page.S.saving, "it saves itself"); const now = await one.index();
    assert.deepEqual([now.notes.n1.text, now.notes.n1.x, now.notes.n2, now.boards[B].x, now.boards[B].title, now.boards["C.dc.html"], now.title], [theirs ? "钥匙在三号柜" : "先问前台", theirs ? 900 : 5, undefined, theirs ? 5000 : 800, "乙", undefined, "我起的名字"]);
    assert.equal(page.says().some(say => /上次没存上的，有 2 处.*先问前台/.test(say)), !!theirs); assert.equal(page.says().some(say => /上次没存上/.test(say)), !!theirs); await till(() => !kept.size, "nothing left behind"); page.close();
  }
});
test("on a canvas with pages what waited is seen while the list is wrong, and is on its own page after", async t => {
  kept.clear(); const one = await canvas(), service = await serve(one.folder), had = await one.index(), note = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "旧的", page: "p2" };
  const good = { ...had, pages: [{ id: "p1", name: "一" }, { id: "p2", name: "二" }], boards: { [A]: { ...had.boards[A], page: "p1" }, [B]: { ...had.boards[B], page: "p2" } }, notes: { n1: note } }; await writeFile(one.at(LIST), JSON.stringify(good));
  const first = await leaf(service.url), all = /** @type {any[]} */ ([first, service]); t.after(async () => { for (const one of all) await one.close(); }); assert.deepEqual(first.shownBoards(), [A]); await writeFile(one.at(LIST), "{"); await till(() => first.S.broken, "it hears that the list is wrong");
  first.commit("改", { index: draft => { draft.boards[A].x = 40; draft.boards[B].x = 900; draft.notes.n1.text = "我改的"; draft.title = "一时起的"; } }); first.commit("改回来", { index: draft => { draft.title = had.title; } }); await pause(400); first.close();
  const page = await leaf(service.url); all.unshift(page); assert.deepEqual([page.shownBoards().sort(), page.shownNotes(), page.S.index.boards[B].x], [[A, B], ["n1"], 900]);
  await writeFile(one.at(LIST), JSON.stringify({ ...good, title: "智能体起的" })); await till(() => !page.S.broken && !page.S.saving, "it saves itself"); const now = await one.index();
  assert.deepEqual([page.shownBoards(), page.shownNotes(), now.boards[A].page, now.boards[A].x, now.boards[B].page, now.boards[B].x, now.notes.n1.page, now.notes.n1.text, now.title], [[A], [], "p1", 40, "p2", 900, "p2", "我改的", "智能体起的"]);
  assert.ok(!page.says().some(say => /上次没存上/.test(say)));
});
test("two that waited gave way to what an agent did since: one line tells of both, and brings both back", async t => {
  const note = (text, x) => ({ kind: "sticky", x, y: 6, w: 200, h: 120, text }), { opens, index, at, good: had } = await shut(t, async () => undefined, false), good = { ...JSON.parse(had), notes: { n1: note("旧一", 5), n2: note("旧二", 300) } };
  await writeFile(at(LIST), JSON.stringify(good)); const pages = [await opens(), await opens()]; await till(() => pages.every(one => one.S.index.notes.n2), "the notes"); await writeFile(at(LIST), "{"); await till(() => pages.every(one => one.S.broken), "both hear that the list is wrong");
  pages.forEach((one, i) => one.commit("改", { index: draft => { draft.notes[`n${i + 1}`].text = `我的 ${i + 1}`; } })); await till(() => kept.size === 2, "the browser to have both"); pages.forEach(one => one.close()); good.notes.n1.text = "它的 1"; good.notes.n2.text = "它的 2"; await writeFile(at(LIST), JSON.stringify(good));
  const page = await opens(); await till(() => page.says().some(say => /有 2 处后来又有人改过/.test(say)), "one line for both"); const texts = async () => { await page.flush(); const { notes } = await index(); return [notes.n1.text, notes.n2.text]; }; assert.deepEqual(await texts(), ["它的 1", "它的 2"]);
  page.lines().find(line => /上次没存上/.test(line.children[0]?.textContent)).children.at(-1).onclick(); assert.deepEqual(await texts(), ["我的 1", "我的 2"]);
});
