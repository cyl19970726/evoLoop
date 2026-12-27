// What the person writes while no version can be kept of what an agent has written over: it is on the page, the page counts it as not saved, and it goes into
// the file by itself. All of it by the page's own way of saving.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { Folder, hash } from "../src/service/folder.mjs";
import { serve } from "../src/service/server.mjs";
import { leaf } from "./leaf.mjs";
import { A, B, canvas, page as board, pause } from "./race.mjs";

const N = "新的.dc.html", LIST = "canvas.json", put = board("周一 三号柜", "周二 五号柜"), its = board("借钥匙", "先登记再领走"), more = board("借钥匙", "先签名再领走"), WAITS = "画布的清单坏了，你写的先留在这一页，改好了会自己存";
const till = async (is, what) => { for (let i = 0; i < 400; i++) { if (await is()) return; await pause(25); } assert.fail(`never: ${what}`); };
/** A canvas that is open on a page, where the person has put a board. @param {import("node:test").TestContext} t */
async function begun(t, how) {
  const one = await canvas(), service = await serve(one.folder), page = await leaf(service.url, how); t.after(async () => { page.close(); await service.close(); });
  page.commit("加一块", { files: { [N]: put }, index: draft => { draft.boards[N] = { x: 0, y: 400, w: 600, h: 300, title: "新的" }; draft.order.push(N); } });
  assert.equal(await page.flush(), true); assert.equal(page.S.saving, false); assert.equal(await one.text(N), put);
  const good = await one.text(LIST), texts = async () => { const all = []; for (const { n } of await one.folder.versions()) all.push((await one.folder.version(n)).texts[N]?.text); return all; };
  return { ...one, page, service, texts, breaks: () => writeFile(one.at(LIST), "{"), mends: () => writeFile(one.at(LIST), good), writes: text => page.commit("改字", { files: { [N]: text } }) };
}

test("what the person writes into an agent's text while the list cannot be read is not saved yet, is not sent again and again, and saves itself once the list is good", async t => {
  const { page, at, text, texts, breaks, mends, writes } = await begun(t);
  await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both"); const before = page.saves;
  writes(more); await till(() => page.saves > before, "it was sent"); await pause(400);
  assert.equal(page.S.saving, true, "it is not saved, so the page is not to be left"); assert.equal(await page.flush(), false); assert.equal(page.S.files.get(N).text, more); assert.equal(await text(N), its); assert.deepEqual(page.says(), [WAITS]); const [line] = page.lines();
  // Another board goes on being saved; this one is not sent any more, though the person goes on with it.
  page.commit("改字", { files: { [B]: board("别的", "一块") } }); const last = more.replace("领走", "带走"); writes(last); await till(async () => await text(B) === board("别的", "一块"), "the other is saved"); const sent = page.saves; await pause(1500);
  assert.equal(page.saves, sent); assert.equal(page.S.saving, true); assert.deepEqual(page.says(), [WAITS]); assert.equal(page.lines()[0], line, "it is said once and stays");
  await mends(); await till(async () => await text(N) === last, "it saves itself"); await till(() => !page.S.saving, "and counts as saved");
  assert.deepEqual([page.says(), await texts(), await page.flush()], [[], [put], true]);
  // The news of the list goes with what waits for it, and with nothing after that.
  const heard = page.news.length; await writeFile(at(B), its); await till(() => page.S.files.get(B).text === its, "the page has the agent's"); assert.deepEqual(page.news.slice(heard).filter(one => one.index), []);
});
test("that places wait is said when the list goes wrong, though nothing is being saved, and not to a page that was opened later", async t => {
  const { page, breaks, mends, service } = await begun(t); await breaks(); await till(() => page.S.broken, "the page has heard"); assert.match(page.says().join(), /改好之前，挪动先不存/);
  const later = await leaf(service.url); t.after(() => later.close()); later.commit("改字", { files: { [B]: more } }); assert.equal(await later.flush(), true); assert.deepEqual(later.says(), []);
  await mends(); await till(() => !later.S.broken, "it has heard that it is good");
});
test("it is saved too when the page never heard that the list was wrong, or hears that it is good before it hears that it could not be saved", async t => {
  { const { page, at, text, texts, index, breaks, mends, writes } = await begun(t, { deaf: true });
    await breaks(); await writeFile(at(N), its); writes(put.replace("五号柜", "八号柜")); await page.flush(); assert.equal(page.S.broken, false); page.commit("挪", { index: draft => { draft.boards[B].x = 50; } }); assert.equal(await page.flush(), false); assert.equal(page.S.saving, true); assert.deepEqual(page.says(), [WAITS]);
    await page.hears(); await mends(); await till(() => !page.S.saving, "it is settled"); assert.deepEqual([await text(N), page.S.files.get(N).text, await texts()], [its, its, [put, put.replace("五号柜", "八号柜")]]); assert.equal((await index()).boards[B].x, 50); }
  const { page, at, text, texts, breaks, mends, writes } = await begun(t); let go = () => {};
  await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both");
  page.held = new Promise(done => { go = done; }); const before = page.saves; writes(more); await till(() => page.saves > before, "it was sent"); await pause(300);
  await mends(); await till(() => !page.S.broken, "the page has heard that it is good"); page.held = null; go(); await till(async () => await text(N) === more, "it saves itself"); assert.deepEqual(await texts(), [put]);
});
test("a page is told that the list is good when it waits for that, though nothing else has changed since it was told last", async t => {
  // The list goes wrong and is good again between two looks of the service.
  const one = await canvas(); let look = () => {}; one.folder.watch = tell => { look = () => tell({ files: true, side: false }); return () => undefined; };
  const service = await serve(one.folder), page = await leaf(service.url); t.after(async () => { page.close(); await service.close(); });
  page.commit("改字", { files: { [A]: put } }); assert.equal(await page.flush(), true); const good = await one.text(LIST);
  // The agent has written, and the list goes wrong right after it was looked at, before anything could be kept.
  const guard = one.folder.guard; one.folder.guard = async () => undefined; await writeFile(one.at(A), its); look(); await till(() => page.S.files.get(A).text === its, "the page has the agent's"); one.folder.guard = guard;
  await writeFile(one.at(LIST), "{"); page.commit("改字", { files: { [A]: more } }); assert.equal(await page.flush(), false); assert.equal(await one.text(A), its);
  await writeFile(one.at(LIST), good); look(); await till(async () => await one.text(A) !== its, "it saves itself"); await till(() => !page.S.saving, "and counts as saved");
  // The page alone has met it, when it wrote a place, and there is nothing else to tell.
  look(); await pause(100); await writeFile(one.at(LIST), "{"); page.commit("挪", { index: draft => { draft.boards[B].x = 50; } }); assert.equal(await page.flush(), false); assert.equal(page.S.broken, true);
  await writeFile(one.at(LIST), good); look(); await till(() => !page.S.saving, "the place is saved"); assert.deepEqual([(await one.index()).boards[B].x, page.S.broken, page.says()], [50, false, []]);
});
test("a board that cannot be saved for good is said once, as ever, and holds up nothing", async t => {
  const { page } = await begun(t); page.commit("加一块", { files: { "不行.txt": "字" } }); await page.flush(); await pause(300); assert.equal(page.S.saving, false); assert.equal(page.says().filter(one => /这个文件名不行，没有存上/.test(one)).length, 1, page.says().join());
});
test("what waits does not give way while the list is wrong, when nothing could keep it: the page goes on with it, and once the list is good it is in a version and offered back", async t => {
  const { page, at, text, texts, breaks, mends, writes } = await begun(t), mine = its.replace("领走", "带走"), again = its.replace("领走", "拿走");
  await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both"); writes(mine); await page.flush(); assert.deepEqual(page.says(), [WAITS]);
  const heard = page.news.length; await writeFile(at(N), again); await till(() => page.news.length > heard, "both wrote in one place"); await pause(400); assert.deepEqual([page.S.files.get(N).text, page.S.saving, page.says()], [mine, true, [WAITS]]);
  await mends(); await till(() => !page.S.saving, "it is settled"); assert.deepEqual([await text(N), page.S.files.get(N).text, await texts()], [again, again, [put, mine]]);
  assert.equal(page.says().includes(WAITS), false); assert.ok(page.says().some(one => one.includes("带走")), page.says().join());
});
test("what waited does not give way either when it is sent and does not arrive: the service is gone in that moment, or the list goes wrong again and the page reads everything anew", async t => {
  for (const path of [N, B]) for (const how of ["gone", "wrong again"]) {
    const { page, at, text, folder, breaks, mends } = await begun(t), mine = its.replace("领走", "带走"), again = its.replace("领走", "拿走"), said = `${path} ${how}`;
    if (path === B) { page.commit("改字", { files: { [B]: put } }); assert.equal(await page.flush(), true); }
    await breaks(); await writeFile(at(path), its); await till(() => page.S.broken && page.S.files.get(path).text === its, "the page has heard of both"); page.commit("改字", { files: { [path]: mine } }); assert.equal(await page.flush(), false);
    const heard = page.news.length; await writeFile(at(path), again); await till(() => page.news.length > heard, "both wrote in one place"); let went = false;
    page.sending = async () => { page.sending = null; went = true; if (how === "gone") throw new Error("gone"); await breaks(); await page.refresh(); };
    await mends(); await till(() => went, "it is sent"); if (how === "gone") await till(() => page.says().some(one => one.startsWith("没有存上")), "it did not arrive"); await page.refresh(); await pause(100);
    assert.equal(page.S.files.get(path).text, mine, said); assert.equal(page.S.saving, true, said); assert.equal(page.says().includes("用我的"), false, said);
    await mends(); await page.flush(); await till(() => !page.S.saving, "it is settled"); const all = [await text(path)]; for (const { n } of await folder.versions()) all.push((await folder.version(n)).texts[path]?.text); for (const one of [mine, again]) assert.ok(all.includes(one), `${said}: ${one}`); page.close();
  }
});
test("nor does what could not be sent the first time: another board in the same save cannot be written, or the answer is lost; with the list good as well", async t => {
  const mine = its.replace("领走", "带走"), again = its.replace("领走", "拿走"), lost = page => { page.held = { then: (_, no) => { page.held = null; no(new Error("lost")); } }; };
  for (const list of ["wrong", "good"]) for (const how of ["another", "lost"]) {
    const { page, at, text, folder, breaks, mends } = await begun(t), said = `${list}, ${how}`; if (list === "wrong") await breaks();
    await writeFile(at(N), its); await till(() => page.S.broken === (list === "wrong") && page.S.files.get(N).text === its, "the page has heard"); if (how === "another") { await rm(at(A)); await mkdir(at(A)); } else lost(page);
    page.commit("改字", { files: { [N]: mine, ...how === "another" ? { [A]: more } : {} } }); assert.equal(await page.flush(), false); assert.ok(page.says().some(one => one.startsWith("没有存上")), page.says().join());
    const heard = page.news.length; if (how === "another") page.sending = async () => { throw new Error("gone"); }; await writeFile(at(N), again); await till(() => page.news.slice(heard).some(one => one.files?.[N]?.text === again), "both wrote in one place"); await pause(400); page.sending = null;
    if (how === "another") { assert.equal(page.S.files.get(N).text, mine, said); await rm(at(A), { recursive: true }); } if (list === "wrong") await mends();
    await page.flush(); await till(() => !page.S.saving, "it is settled"); const all = [await text(N)]; for (const { n } of await folder.versions()) all.push((await folder.version(n)).texts[N]?.text); for (const one of [mine, again]) assert.ok(all.includes(one), `${said}: ${one}`); page.close();
  }
  // It had been written, though the page does not know: taken back, it is not called saved while the folder has something else.
  const { page, text, writes } = await begun(t, { deaf: true }); lost(page); writes(more); assert.equal(await page.flush(), false); assert.equal(await text(N), more); page.undo(); assert.equal(await page.flush(), true); assert.equal(page.S.files.get(N).text, await text(N));
});
test("a board taken away after a save of it that failed stays away, and one way back brings what was typed; and that it was not saved is not said any more once it is", async t => {
  const failed = one => one.startsWith("没有存上"), away = page => page.commit("拿掉", { files: { [N]: null }, index: draft => { delete draft.boards[N]; draft.order = draft.order.filter(one => one !== N); } });
  for (const list of ["good", "wrong"]) for (const how of ["not sent", "answer lost"]) {
    const { page, text, breaks, mends, writes } = await begun(t), said = `${list}, ${how}`; if (list === "wrong") { await breaks(); await till(() => page.S.broken, "the page has heard"); }
    if (how === "not sent") page.sending = async () => { page.sending = null; throw new Error("gone"); }; else page.held = { then: (_, no) => { page.held = null; no(new Error("lost")); } };
    writes(more); assert.equal(await page.flush(), false); assert.ok(page.says().some(failed), said); away(page); await page.refresh(); assert.equal(page.S.files.has(N), false, said);
    await page.flush(); if (list === "wrong") await mends(); await till(() => !page.S.saving, "it is settled"); await pause(300); await assert.rejects(text(N), { code: "ENOENT" }, said); assert.equal(page.S.files.has(N), false, said); assert.equal(page.says().some(failed), false, said);
    page.undo(); assert.equal(await page.flush(), true); assert.deepEqual([await text(N), page.S.files.get(N).text], [more, more], said); page.close();
  }
  // The next time it arrives, and gives way there: that is said, and not that it was not saved.
  { const { page, at, text, texts, writes } = await begun(t), mine = its.replace("领走", "带走"), again = its.replace("领走", "拿走"); await writeFile(at(N), its); await till(() => page.S.files.get(N).text === its, "the page has it");
    page.sending = async () => { throw new Error("gone"); }; writes(mine); assert.equal(await page.flush(), false); await writeFile(at(N), again); await page.refresh(); page.sending = null; await page.flush(); await till(() => !page.S.saving, "it is settled");
    assert.deepEqual([await text(N), page.S.files.get(N).text, (await texts()).includes(mine)], [again, again, true]); assert.ok(page.says().includes("用我的"), page.says().join()); assert.equal(page.says().some(failed), false, page.says().join()); page.close(); }
  // It had arrived, and the news says so before it is sent again: also while a place goes on waiting for the list.
  for (const list of ["good", "wrong"]) {
    const { page, text, breaks, writes } = await begun(t, { deaf: true }); page.held = { then: (_, no) => { page.held = null; no(new Error("lost")); } };
    writes(more); assert.equal(await page.flush(), false); assert.ok(page.says().some(failed)); if (list === "wrong") { await breaks(); page.commit("挪", { index: draft => { draft.boards[B].x = 50; } }); }
    await page.refresh(); await page.flush(); assert.equal(await text(N), more); assert.equal(page.S.saving, list === "wrong"); assert.equal(page.says().some(failed), false, `${list}: ${page.says().join()}`); page.close();
  }
});
test("what is written over it while it is on its way, before the answer is there: page and folder agree in the end, and nothing is without a version", async t => {
  const mine = its.replace("领走", "带走"), again = its.replace("领走", "拿走");
  for (const how of ["the answer is late", "taken away, and written anew before it arrives"]) {
    const { page, at, text, folder, breaks, mends, writes } = await begun(t), late = how === "the answer is late"; let went = false, go = () => {};
    await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both"); if (late) writes(mine); else page.commit("拿掉", { files: { [N]: null } }); assert.equal(await page.flush(), false);
    if (late) page.held = new Promise(done => { go = done; }); else page.sending = async () => { page.sending = null; await writeFile(at(N), again); await page.refresh(); went = true; };
    await mends(); if (late) { await till(async () => await text(N) === mine, "it is written"); const heard = page.news.length; await writeFile(at(N), again); await till(() => page.news.slice(heard).some(one => one.files?.[N]?.text === again), "the page has heard of the newer"); page.held = null; go(); } else await till(() => went, "it is sent");
    await till(() => !page.S.saving, "it is settled"); await pause(500); const there = await text(N).catch(() => null), all = [there]; for (const { n } of await folder.versions()) all.push((await folder.version(n)).texts[N]?.text);
    assert.equal(page.S.files.get(N)?.text ?? null, there, how); for (const one of late ? [mine, again] : [again]) assert.ok(all.includes(one), `${how}: ${one}`);
    // On its way it is a taking away like any other.
    if (!late) { assert.equal(there, null); assert.ok(page.says().includes("放回来"), page.says().join()); } page.close();
  }
});
test("what was written and taken back while it waited waits no more, and what the agent wrote meanwhile comes with the list", async t => {
  const { page, at, text, breaks, mends, writes } = await begun(t), again = its.replace("领走", "拿走");
  await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both");
  writes(more); assert.equal(await page.flush(), false); page.undo(); assert.equal(await page.flush(), true); assert.deepEqual([page.S.saving, page.says().includes(WAITS)], [false, false]);
  writes(its.replace("领走", "带走")); await page.flush(); const heard = page.news.length; await writeFile(at(N), again); await till(() => page.news.length > heard, "both wrote in one place"); page.undo(); await page.flush();
  await mends(); await till(() => !page.S.saving && page.S.files.get(N).text === again, "the page has the agent's"); assert.equal(await text(N), again);
});
test("that something waits is said till it is saved, also when the line was pushed away; and only the board that waits is held up", async t => {
  const { page, at, breaks, mends, writes } = await begun(t); await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both");
  writes(more); await page.flush(); assert.ok(page.stay() > 24 * 3600_000, "it stays for longer than anybody waits"); assert.deepEqual([page.onItsWay(), page.onItsWay(N), page.onItsWay(B)], [true, true, false]);
  page.lines()[0].remove(); writes(more.replace("领走", "带走")); await page.flush(); assert.deepEqual(page.says(), [WAITS]);
  page.commit("改字", { files: { [B]: more } }); assert.equal(page.onItsWay(B), true); await mends(); await till(() => !page.S.saving, "it is saved"); assert.deepEqual([page.onItsWay(), page.says()], [false, []]);
});
test("both writing in one place while no version can be kept waits as well, and holds up nothing that is saved with it", async t => {
  const { page, at, text, folder, breaks, mends, writes } = await begun(t, { deaf: true }), new_ = "一样的名字.dc.html";
  await breaks(); await writeFile(at(new_), its); await writeFile(at(N), its); page.commit("加一块", { files: { [new_]: more, [N]: its.replace("领走", "带走"), [B]: more } }); assert.equal(await page.flush(), false);
  assert.deepEqual([page.S.saving, page.says(), await text(B), await text(new_), await text(N)], [true, [WAITS], more, its, its]);
  await page.hears(); await mends(); await till(() => !page.S.saving, "it is settled"); assert.deepEqual([await text(new_), await text(N)], [its, its]);
  const all = []; for (const { n } of await folder.versions()) all.push(...Object.entries((await folder.version(n)).texts).map(([path, file]) => `${path} ${file.text}`)); for (const one of [`${new_} ${more}`, `${N} ${put}`, `${N} ${its.replace("领走", "带走")}`]) assert.ok(all.includes(one), one);
});
test("the canvas does not go back to an older version over what waits, and makes no picture without it", async t => {
  const { page, folder, at, breaks, mends, writes, texts } = await begun(t, { own: true }), { backTo, compare } = await import("../src/web/side/compare.mjs"), { copyAs, save } = await import("../src/web/edit/clip.mjs"), { net } = await import("../src/web/base/net.mjs"), { n } = await folder.keep("先留一版", "使用者");
  await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both"); writes(more); await page.flush();
  await backTo(n); assert.equal(page.S.files.get(N).text, more); assert.ok(page.says().includes("刚才改的还没存上，先不回去"), page.says().join());
  await compare(n); assert.ok(page.says().includes("刚才改的还没存上，先不比"), page.says().join());
  // A picture is made from the folder: it would not have what was just written, and be called done. Of another board it can be made.
  let made = []; net.picture = async ask => { made.push(ask.files); throw new Error("nothing is drawn here"); }; page.S.sel.boards.add(N);
  await copyAs("png"); assert.ok(page.says().includes("刚才改的还没存上，等存上了再做") && !page.says().some(one => one.startsWith("没有复制上")), page.says().join());
  await save({ format: "png", files: [N] }); await save({ format: "pdf" }); assert.deepEqual(made, []); assert.ok(page.says().includes("刚才改的还没存上，等存上了再做"), page.says().join());
  await save({ format: "png", files: [B] }); assert.deepEqual(made, [[B]]); page.S.sel.boards.clear();
  await mends(); await till(() => !page.S.saving, "it is saved"); await backTo(n); assert.equal(page.S.files.get(N).text, put); assert.equal((await texts()).at(-1), more); assert.equal(await page.flush(), true);
});
test("a board taken away while the list cannot be read goes once it can be, and one the agent took away while the person wrote on it comes back with that", async t => {
  const { page, at, text, texts, breaks, mends, writes } = await begun(t), hears = its => till(() => page.S.broken && page.S.files.get(N)?.text === its, "the page has heard of both");
  await breaks(); await writeFile(at(N), its); await hears(its); page.commit("拿掉", { files: { [N]: null } }); assert.equal(await page.flush(), false); assert.deepEqual([page.S.saving, page.says(), await text(N)], [true, [WAITS], its]);
  await mends(); await till(() => !page.S.saving, "it is gone by itself"); await assert.rejects(text(N), { code: "ENOENT" }); assert.deepEqual(await texts(), [put]);
  page.undo(); assert.equal(await page.flush(), true); writes(more); assert.equal(await page.flush(), true); await breaks(); await rm(at(N)); writes(more.replace("领走", "拿走")); await page.flush(); await till(() => page.S.broken, "the page has heard");
  await mends(); await till(() => !page.S.saving, "it is settled"); assert.equal(await text(N), more.replace("领走", "拿走"));
});
test("a board that waits to be taken away and is written anew meanwhile stays, with its place; one that is gone already does not wait", async t => {
  const { page, at, text, texts, index, folder, breaks, mends } = await begun(t), away = path => page.commit("拿掉", { files: { [path]: null }, index: draft => { delete draft.boards[path]; draft.order = draft.order.filter(one => one !== path); } });
  await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both"); away(N); assert.equal(await page.flush(), false); assert.deepEqual(page.says(), [WAITS]);
  // Another board of the person's comes to stand under that name.
  page.commit("改字", { files: { [A]: more } }); await till(async () => await text(A) === more, "it is saved"); await rename(at(A), at(N)); await till(() => page.S.files.get(N)?.text === more, "the page has it"); assert.equal(page.says().includes(WAITS), false);
  await mends(); await till(() => !page.S.saving && !page.S.broken, "it is settled"); await pause(400); assert.deepEqual([await text(N), page.S.files.get(N).text, page.S.index.boards[N].y, (await index()).boards[N].y, await texts()], [more, more, 400, 400, [put]]);
  await breaks(); await rm(at(N)); const { held } = await folder.save({ files: [{ path: N, text: null, base: hash(more), from: more }] }); assert.deepEqual(held, {});
});
test("a board that waits to be taken away does not come back because the canvas puts a word of the person's into it first, once the list is good", async t => {
  // By the service, or by a command of the canvas that comes first.
  for (const [heard, other] of [[true, false], [false, false], [true, true]]) {
    const { page, at, text, texts, folder, breaks, mends, writes } = await begun(t), typed = put.replace("三号柜", "三号柜小间"), older = put.replace("</body>", "<p>智能体加的一句</p></body>"); writes(typed); assert.equal(await page.flush(), true);
    await breaks(); await till(() => page.S.broken, "the page has heard of the list"); await writeFile(at(N), older); if (heard) await till(() => page.S.files.get(N).text === older, "and of the older copy");
    page.commit("拿掉", { files: { [N]: null } }); await page.flush(); await pause(300); if (other) { const { guard } = folder, command = await Folder.open(folder.root); folder.guard = async () => { folder.guard = guard; await command.guard(); }; } await mends(); await till(() => !page.S.saving && !page.S.broken, "it is settled"); await pause(400);
    assert.deepEqual([existsSync(at(N)), page.S.files.has(N)], [false, false], "with one press"); const kept = (await texts()).join(); assert.ok(kept.includes("三号柜小间") && kept.includes("智能体加的一句"), kept);
    assert.ok(page.says().includes("放回来"), page.says().join()); page.undo(); assert.equal(await page.flush(), true); assert.match(await text(N), /智能体加的一句/); page.close();
  }
});
test("but what an agent has written anew on it since then stays, with a word of the person's put back into it or not", async t => {
  const typed = put.replace("三号柜", "三号柜小间"), older = put.replace("</body>", "<p>智能体加的一句</p></body>"), fuller = older.replace("</body>", "<p>又写了整整一段</p></body>");
  // Written before the list is good, or right after the word was put back and before the page heard of that.
  for (const [anew, late] of [[its, false], [fuller, false], [its, true]]) {
    const { page, at, text, folder, index, breaks, mends, writes } = await begun(t); writes(typed); assert.equal(await page.flush(), true);
    await breaks(); await writeFile(at(N), older); await till(() => page.S.broken && page.S.files.get(N).text === older, "the page has heard of both");
    page.commit("拿掉", { files: { [N]: null } }); await page.flush(); await pause(300); if (late) { const { guard } = folder; folder.guard = async () => { folder.guard = guard; await folder.guard(); assert.match(await text(N), /三号柜小间/); await writeFile(at(N), anew); }; } else await writeFile(at(N), anew); await mends(); await till(() => !page.S.saving && !page.S.broken, "it is settled"); await pause(400);
    const now = await text(N); assert.ok(now.includes(anew === its ? "先登记再领走" : "又写了整整一段"), now); assert.equal(page.S.files.get(N)?.text, now); assert.ok((await index()).boards[N]); page.close();
  }
});
test("and so does what it writes anew when the page has just heard that the list is good, and has not sent yet that the board goes", async t => {
  const typed = put.replace("三号柜", "三号柜小间"), older = put.replace("</body>", "<p>智能体加的一句</p></body>"), { page, at, text, index, breaks, mends, writes } = await begun(t); writes(typed); assert.equal(await page.flush(), true);
  await breaks(); await writeFile(at(N), older); await till(() => page.S.broken && page.S.files.get(N).text === older, "the page has heard of both"); page.commit("拿掉", { files: { [N]: null } }); await page.flush(); await pause(300);
  // The next news right behind the one that says so.
  const push = page.news.push.bind(page.news); let behind = false; page.news.push = one => { if (!behind && !one.broken && one.files[N]) { behind = true; writeFileSync(at(N), its); queueMicrotask(() => page.take({ ...one, files: { [N]: { text: its, hash: hash(its) } } })); } return push(one); };
  await mends(); await till(() => behind && !page.S.saving && !page.S.broken, "it is settled"); await pause(400); assert.deepEqual([await text(N), page.S.files.get(N)?.text, !!(await index()).boards[N]], [its, its, true]);
});
test("with the only thing that waited there anew, nothing is left to save, and the page says so while the list is still wrong", async t => {
  const { page, at, breaks } = await begun(t); await breaks(); await writeFile(at(N), its); await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both");
  page.commit("拿掉", { files: { [N]: null } }); assert.equal(await page.flush(), false); await writeFile(at(N), more); await till(() => page.S.files.get(N)?.text === more, "it is there anew"); await till(() => !page.S.saving, "nothing is left"); assert.equal(page.says().includes(WAITS), false);
});
test("one taken away in the moment the agent wrote it goes once it can, and is offered back", async t => {
  const { page, at, text, breaks, mends } = await begun(t, { deaf: true }); await breaks(); await writeFile(at(N), its); page.commit("拿掉", { files: { [N]: null } }); assert.equal(await page.flush(), false);
  await page.hears(); await mends(); await till(() => !page.S.saving, "it is settled"); await assert.rejects(text(N), { code: "ENOENT" }); assert.ok(page.says().includes("放回来"), page.says().join()); page.undo(); assert.equal(await page.flush(), true); assert.equal(await text(N), its);
});
test("what goes away with a board that somebody else wrote in that very moment is in a version: the person has not seen it", async t => {
  for (const [list, path] of [["good", N], ["wrong", N], ["wrong", B]]) {
    const { page, at, text, folder, breaks, mends } = await begun(t, { deaf: true }); page.commit("改字", { files: { [A]: more } }); assert.equal(await page.flush(), true);
    if (list === "wrong") await breaks(); await rename(at(A), at(path)); page.commit("拿掉", { files: { [path]: null } }); await page.flush(); await page.hears(); if (list === "wrong") { await pause(300); assert.ok(page.says().includes(WAITS) && !page.says().join().includes("没有存上"), page.says().join()); await mends(); }
    await till(() => !page.S.saving, "it is settled"); await assert.rejects(text(path), { code: "ENOENT" });
    const all = []; for (const { n } of await folder.versions()) all.push(...Object.values((await folder.version(n)).texts).map(file => file.text)); assert.ok(all.includes(more), list); assert.ok(all.includes(put), list); assert.ok(page.says().includes("放回来"), page.says().join()); page.close();
  }
});
test("nor while it has not read anew what the next run has: once more is enough", async t => {
  const { page, folder, at, breaks, writes, text, mends, service } = await begun(t); for (let i = 0; i < 5; i++) { writes(put.replace("周一", `周一 ${i}`)); await page.flush(); }
  await till(() => page.news.at(-1)?.seq > 5, "it has heard how far the first has got"); page.close(); await service.close(); await breaks(); await writeFile(at(N), its); const next = await serve(await Folder.open(folder.root)); t.after(() => next.close()); page.url = next.url;
  const sent = page.saves; writes(more); await page.flush(); await pause(1500); assert.ok(page.saves <= sent + 2, `${page.saves - sent} times`); assert.equal(page.S.saving, true);
  await page.refresh(); await page.hears(); await mends(); await till(() => !page.S.saving, "it is settled"); const all = [await text(N)]; for (const { n } of await folder.versions()) all.push((await folder.version(n)).texts[N]?.text); assert.ok(all.includes(more) && all.includes(its), "both are there");
});
test("another run of the service counts anew: a page that has saved much with the one before does not send again and again either", async t => {
  const { page, folder, at, breaks, writes, text, texts, mends, service } = await begun(t); for (let i = 0; i < 5; i++) { writes(put.replace("周一", `周一 ${i}`)); await page.flush(); }
  const last = await text(N); await till(() => page.news.at(-1)?.seq > 5, "it has heard how far the first has got"); page.close(); await service.close(); await breaks(); await writeFile(at(N), its); const next = await serve(await Folder.open(folder.root)); t.after(() => next.close()); page.url = next.url; await page.refresh(); await page.hears();
  await till(() => page.S.broken && page.S.files.get(N).text === its, "the page has heard of both");
  const sent = page.saves; writes(more); await page.flush(); await pause(300); assert.equal(page.saves, sent + 1); assert.equal(page.S.saving, true);
  await mends(); await till(() => !page.S.saving, "it is settled"); assert.deepEqual([await text(N), await texts()], [more, [last]]);
});
