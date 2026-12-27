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
  return { ...one, page, opens, service, mends: () => writeFile(one.at(LIST), good), texts: async (path = A) => { const all = []; for (const { n } of await one.folder.versions()) all.push((await one.folder.version(n)).texts[path]?.text); return all; } };
}
/** The service does not answer any more: nothing arrives. */ const gone = page => { page.sending = () => { throw new Error("gone"); }; };

test("what was written and did not arrive is there when the canvas is opened anew, is saved then, and the browser has it no longer", async t => {
  const { opens, text } = await shut(t, page => { gone(page); page.commit("改字", { files: { [A]: hers } }); page.commit("写一张", { index: draft => { draft.notes.n1 = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "先问仓库" }; } }); }, false);
  assert.equal(await text(A), put); const page = await opens(); assert.deepEqual([page.S.files.get(A).text, page.S.index.notes.n1?.text, page.S.saving], [hers, "先问仓库", true]);
  assert.equal(await page.flush(), true); assert.equal(await text(A), hers); assert.equal((await opens()).S.index.notes.n1.text, "先问仓库"); await pause(300); assert.equal(kept.size, 0); assert.deepEqual(page.says(), []);
});
test("while the list is wrong it goes on waiting, and is said to; once it is good it is saved, with the place of a new board, and what the agent did meanwhile", async t => {
  const { opens, text, index, at, mends } = await shut(t, async page => { page.commit("加一块", { files: { [N]: put }, index: draft => { draft.boards[N] = { x: 0, y: 400, w: 600, h: 300, title: "新的" }; draft.order.push(N); draft.notes.n1 = { kind: "sticky", x: 5, y: 6, w: 200, h: 120, text: "先问仓库" }; } }); });
  const page = await opens(); assert.deepEqual([page.S.files.get(N)?.text, page.S.index.boards[N]?.title, page.S.index.notes.n1?.text, page.S.saving], [put, "新的", "先问仓库", true]); await writeFile(at(B), its); await till(() => page.S.files.get(B).text === its, "the agent's comes in"); assert.equal(page.S.index.boards[N].title, "新的");
  await mends(); await till(() => !page.S.saving, "it saves itself"); const now = await index(); assert.deepEqual([await text(N), now.boards[N].x, now.boards[N].y, now.boards[N].title, now.notes.n1.text, await text(B)], [put, 0, 400, "新的", "先问仓库", its]); await pause(300); assert.equal(kept.size, 0);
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
  const first = await opens(); writes(first, "n1"); await pause(300); assert.equal(kept.size, 1); const second = await opens(); assert.equal(second.S.index.notes.n1, undefined); writes(second, "n2"); await pause(300); assert.equal(kept.size, 2);
  await opens(); await pause(300); assert.equal(kept.size, 2); first.close(); second.close(); await mends(); const page = await opens(); await till(() => !page.S.saving, "saved"); const { notes } = await index(); assert.deepEqual([notes.n1?.text, notes.n2?.text], ["我是 n1", "我是 n2"]); await pause(300); assert.equal(kept.size, 0);
});
test("two that were closed had each written on the same board: what either wrote is there; where it cannot be saved yet, the other's stays where it is", async t => {
  const one = put.replace("三号柜", "一号柜"), both = one.replace("五号柜", "八号柜"), writes = async (opens, text) => { const page = await opens(); gone(page); page.commit("改字", { files: { [A]: text } }); await pause(400); return page; };
  const { opens, text } = await shut(t, async () => undefined, false), first = await writes(opens, one), second = await writes(opens, hers); assert.equal(kept.size, 2); first.close(); second.close();
  const page = await opens(); assert.equal(await page.flush(), true); assert.equal(await text(A), both); await pause(300); assert.equal(kept.size, 0);
});
test("while one goes on and on, and nothing is sent yet, the browser has it already", async t => {
  const { opens } = await shut(t, async () => undefined, false), page = await opens(), before = page.saves; for (let i = 0; i < 6; i++) { page.commit("改字", { files: { [A]: hers.replace("周一", `周一${i}`) } }); await pause(60); }
  assert.equal(page.saves, before); assert.match([...kept.values()].join(), /周一[2-5]/);
});
test("where the browser keeps nothing, or has no room, the page saves as ever; and what cannot be read is let be", async t => {
  const { opens, text } = await shut(t, async () => undefined, false), page = await opens();
  // Not an older state of it either: what was taken back since would come again.
  page.sending = () => { throw new Error("gone"); }; page.commit("改字", { files: { [A]: its } }); await pause(400); assert.equal(kept.size, 1); page.full = true; page.commit("改字", { files: { [A]: put } }); page.commit("改字", { files: { [A]: hers } }); await pause(400); assert.equal(kept.size, 0); page.sending = null;
  page.commit("改字", { files: { [A]: hers } }); assert.equal(await page.flush(), true); assert.equal(await text(A), hers);
  page.close(); kept.set(`canvas-waits:${page.S.root}:x`, "{ 写了一半"); const next = await opens(); assert.equal(next.S.files.get(A).text, hers); assert.equal(next.S.saving, false); assert.equal(kept.size, 0);
});
