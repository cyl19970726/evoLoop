// The canvas on disk and served on this machine: nobody's change is lost, nothing reaches outside the folder, and no other website is answered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import fs, { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setInner } from "../src/board/change.mjs";
import * as format from "../src/board/format.mjs";
import { Folder, hash, tellThread } from "../src/service/folder.mjs";
import { putBack } from "../src/service/hand.mjs";
import { serve } from "../src/service/server.mjs";
import { board, fresh, idOf } from "./kit.mjs";

test("what is taken out is kept beside the canvas, and nothing of the same name is lost", async () => {
  const dir = await fresh(); await writeFile(join(dir, "canvas.json"), "{}");
  const folder = await Folder.open(dir), out = name => folder.own("out", name);
  assert.equal(await folder.takeOut("退款.png", Buffer.from("一")), "退款.png");
  assert.equal(await folder.takeOut("退款.png", Buffer.from("一")), "退款.png");
  assert.equal(await folder.takeOut("退款.png", Buffer.from("二")), "退款 2.png");
  assert.equal(await readFile(out("退款.png"), "utf8"), "一"); assert.equal(await readFile(out("退款 2.png"), "utf8"), "二");
  assert.deepEqual(await folder.list(), ["canvas.json"], "no part of the canvas");
  await assert.rejects(folder.taken("../../canvas.json"), /不在了/); assert.equal(await folder.taken("退款.png"), out("退款.png"));
});

test("names and links do not lead out of the folder", async () => {
  for (const bad of ["../a.html", "/etc/passwd", "a/../../b.html", ".canvas/x.html", "a//b.html", "", null, "a\\..\\b.html"]) assert.equal(format.safePath(bad), false, String(bad));
  assert.equal(format.safePath("第一页/退款.dc.html"), true);
  const dir = await fresh(), out = await fresh();
  await writeFile(join(out, "secret.html"), "no"); await writeFile(join(dir, "canvas.json"), "{}"); await symlink(out, join(dir, "way"));
  const folder = new Folder(dir);
  assert.throws(() => folder.at("way/secret.html"), /^CanvasError: way：这是个链接|^Error: way：这是个链接/);
  assert.match((await folder.save({ files: [{ path: "way/new.html", text: "x", base: null }] })).refused["way/new.html"], /^way：这是个链接/);
  assert.equal(existsSync(join(out, "new.html")), false);
});

test("a person's edit does not undo an agent's, and says so when both touched one place", async () => {
  const dir = await fresh(), base = board();
  await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), base);
  const folder = new Folder(dir), mine = setInner(base, idOf(base, "h1"), "退款三步");
  await writeFile(join(dir, "a.dc.html"), base.replace("12", "13"));
  const first = await folder.save({ files: [{ path: "a.dc.html", text: mine, base: hash(base), from: base }] });
  assert.equal(first.ok, true);
  const now = await readFile(join(dir, "a.dc.html"), "utf8");
  assert.ok(now.includes("退款三步") && now.includes("13"));
  await writeFile(join(dir, "a.dc.html"), now.replace("退款三步", "退款四步"));
  const second = await folder.save({ files: [{ path: "a.dc.html", text: now.replace("退款三步", "退款五步"), base: hash(now), from: now }] });
  assert.deepEqual([second.ok, second.clash], [false, ["a.dc.html"]]);
  assert.ok((await readFile(join(dir, "a.dc.html"), "utf8")).includes("退款四步"), "what the agent wrote stays");
});

test("an index that cannot be read is left as it is, and the boards are still saved", async () => {
  const dir = await fresh(), base = board(), broken = `{ "v": 3, "boards": { "a.dc.html": { "x": 7 } },, }`;
  await writeFile(join(dir, "canvas.json"), broken); await writeFile(join(dir, "a.dc.html"), base);
  const folder = new Folder(dir), text = base.replace("12", "14");
  const said = await folder.save({ files: [{ path: "a.dc.html", text, base: hash(base), from: base }], index: { value: { v: 3, boards: {}, order: [], notes: {}, pages: [] }, base: null } }).catch(error => ({ error }));
  assert.equal(await readFile(join(dir, "canvas.json"), "utf8"), broken);
  assert.equal(await readFile(join(dir, "a.dc.html"), "utf8"), text, JSON.stringify(said));
  await assert.rejects(folder.keep("第一版"), /读不懂/);
});

test("only this page may write: other sites and other names for this machine get nothing", async () => {
  const dir = await fresh();
  await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), board());
  const made = await serve(new Folder(dir)), { port } = new URL(made.url);
  const ask = (method, path, headers, body) => new Promise((done, fail) => { const one = request({ host: "127.0.0.1", port, method, path, headers }, back => { back.resume(); back.on("end", () => done(back.statusCode)); }); one.on("error", fail); one.end(body); });
  try {
    const own = { "x-canvas": "1", "content-type": "application/json", host: `127.0.0.1:${port}` };
    assert.equal(await ask("GET", "/api/state", { host: `127.0.0.1:${port}` }), 200);
    assert.equal(await ask("GET", "/api/state", { host: `evil.example:${port}` }), 403, "a name that was turned to this machine");
    assert.equal(await ask("POST", "/api/save", { ...own, origin: "http://evil.example" }, "{}"), 403);
    assert.equal(await ask("POST", "/api/save", { ...own, origin: "null" }, "{}"), 403, "a board's own frame");
    assert.equal(await ask("POST", "/api/save", { host: own.host, "content-type": "text/plain" }, "{}"), 403, "a plain form from anywhere");
    const { pass } = await (await fetch(`${made.url}api/state`)).json(), files = `/files/${pass}`;
    assert.equal(await ask("GET", `${files}/a.dc.html`, { host: own.host }), 200);
    assert.equal(await ask("GET", "/files/a.dc.html", { host: own.host }) >= 400, true, "without the word only this page has");
    assert.equal(await ask("GET", `${files}/%2e%2e/%2e%2e/etc/passwd`, { host: own.host }) >= 400, true);
    assert.equal(await ask("GET", `${files}/.canvas/comments.json`, { host: own.host }) >= 400, true);
  } finally { await made.close(); }
});

test("what a page wrote and someone wrote over in the same moment is told to the page", { timeout: 20_000 }, async () => {
  const dir = await fresh(), was = board(), heard = [];
  await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), was); await writeFile(join(dir, "c.dc.html"), was);
  const made = await serve(new Folder(dir)), { port, origin } = new URL(made.url), stop = new AbortController();
  try {
    const lines = (await fetch(`${origin}/api/events`, { signal: stop.signal })).body.pipeThrough(new TextDecoderStream());
    const hears = (async () => { let text = ""; for await (const more of lines) { text += more; const ends = text.split("\n\n"); text = ends.pop(); for (const one of ends) if (one.startsWith("event: files")) heard.push(JSON.parse(one.slice(one.indexOf("data: ") + 6)).files); } })().catch(() => undefined);
    const { files } = await (await fetch(`${origin}/api/state`)).json(), wrote = was.replace("</", "！</"), theirs = was.replace("</", "？</");
    const said = await (await fetch(`${origin}/api/save`, { method: "POST", headers: { "x-canvas": "1", "content-type": "application/json", origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ files: [{ path: "a.dc.html", text: wrote, base: files["a.dc.html"].hash, from: was }, { path: "b.dc.html", text: was, base: null }, { path: "c.dc.html", text: null, base: files["c.dc.html"].hash }] }) })).json();
    assert.equal(said.ok, true, JSON.stringify(said));
    await writeFile(join(dir, "a.dc.html"), theirs); await rm(join(dir, "b.dc.html")); await writeFile(join(dir, "c.dc.html"), was);
    const last = path => heard.filter(all => path in all).at(-1)?.[path];
    for (let i = 0; i < 100 && !(last("b.dc.html") === null && last("a.dc.html")?.text === theirs && last("c.dc.html")?.text === was); i++) await new Promise(done => setTimeout(done, 50));
    assert.equal(last("b.dc.html"), null, "the board that is gone"); assert.equal(last("a.dc.html")?.text, theirs, "the text that is theirs"); assert.equal(last("c.dc.html")?.text, was, "the board that is back");
    stop.abort(); await hears;
  } finally { await made.close(); }
});

test("asked to close while somebody looks, it waits until they have gone", { timeout: 20_000 }, async () => {
  const dir = await fresh(); await writeFile(join(dir, "canvas.json"), "{}"); let over = false;
  const made = await serve(new Folder(dir), { onIdle: () => { over = true; } }), { port, origin } = new URL(made.url), look = new AbortController(), pause = ms => new Promise(done => setTimeout(done, ms));
  try {
    const page = await fetch(`${origin}/api/events`, { signal: look.signal }); await page.body.getReader().read();
    const said = await (await fetch(`${origin}/api/stop`, { method: "POST", headers: { "x-canvas": "1", "content-type": "application/json", origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ key: made.key, when: "alone" }) })).json();
    assert.deepEqual(said, { ok: true, eyes: 1 }); await pause(4500); assert.equal(over, false, "still there while it is looked at");
    look.abort(); for (let i = 0; i < 120 && !over; i++) await pause(50); assert.equal(over, true, "gone once nobody looks");
  } finally { look.abort(); await made.close(); }
});

test("a board the person has just written on, its file taken away by the agent: both are told, and it comes back with its words, its title and its place", async () => {
  for (const [listed, kept] of [[true, false], [false, true], [false, false]]) {
    const dir = await fresh(), at = join(dir, "A.dc.html"), from = board("<p>一句</p>"), index = { v: 3, title: "删", pages: [], notes: {}, order: ["A.dc.html", "B.dc.html"], boards: { "A.dc.html": { x: 700, y: 40, w: 600, h: 300, title: "甲" }, "B.dc.html": { x: 0, y: 40, w: 600, h: 300, title: "乙" } } };
    await writeFile(join(dir, "canvas.json"), JSON.stringify(index)); await writeFile(at, from); await writeFile(join(dir, "B.dc.html"), board()); const folder = await Folder.open(dir);
    if (kept) await folder.keep("开头", "智能体");
    await folder.save({ files: [{ path: "A.dc.html", text: board("<p>人写的</p>"), base: hash(from), from }] }); await rm(at);
    if (!listed) { delete index.boards["A.dc.html"]; index.order = ["B.dc.html"]; await writeFile(join(dir, "canvas.json"), JSON.stringify(index)); }
    const said = (await folder.byHand()).join("\n"), n = Number(/在第 (\d+) 版/.exec(said)?.[1]); assert.match(said, /你删掉了“甲”（A\.dc\.html），里面有使用者自己改的：.*人写的/); assert.ok(n, said);
    const [lost] = await folder.lost(); assert.deepEqual([lost.file, lost.version, lost.gone], ["A.dc.html", n, true]); assert.equal(existsSync(at), false, "it is not put back by itself");
    await folder.restore(n, ["A.dc.html"], "智能体"); assert.match(await readFile(at, "utf8"), /人写的/); const { title, x, y, w, h } = (await folder.read()).index.boards["A.dc.html"]; assert.deepEqual([title, x, y, w, h], ["甲", 700, 40, 600, 300]);
  }
  // Another name, the same words: moved, not taken away.
  { const dir = await fresh(), from = board("<p>一句</p>"); await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "A.dc.html"), from); const folder = await Folder.open(dir); await folder.save({ files: [{ path: "A.dc.html", text: board("<p>人写的</p>"), base: hash(from), from }] }); await rename(join(dir, "A.dc.html"), join(dir, "B.dc.html")); await folder.guard(); assert.deepEqual(await folder.lost(), []); assert.match((await folder.byHand()).join(), /使用者自己改过.*B\.dc\.html.*人写的/); }
  // Gone for a moment only, as some editors write.
  const dir = await fresh(), at = join(dir, "A.dc.html"), from = board("<p>一句</p>"), mine = board("<p>人写的</p>"); await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(at, from); const folder = await Folder.open(dir); await folder.save({ files: [{ path: "A.dc.html", text: mine, base: hash(from), from }] });
  await rm(at); const looked = folder.guard(); setTimeout(() => void writeFile(at, from.replace("12", "13")), 40); await looked; assert.deepEqual(await folder.lost(), []); assert.match(await readFile(at, "utf8"), /人写的/);
});
test("the agent is quicker than what is noted beside the person's writing: a board it takes away is still told by its name and with its place", async () => {
  const dir = await fresh(), was = board(), mine = was.replace("退款", "我的退款"), at = join(dir, "canvas.json"), index = { v: 3, boards: { "a.dc.html": { x: 40, y: 80, w: 600, h: 300, title: "退款那一页" } }, order: ["a.dc.html"], notes: {}, pages: [] };
  await writeFile(at, JSON.stringify(index)); await writeFile(join(dir, "a.dc.html"), was);
  const folder = await Folder.open(dir), wrote = folder.hand.wrote.bind(folder.hand), put = folder.hand.put.bind(folder.hand);
  folder.hand.wrote = async (...given) => { await writeFile(at, JSON.stringify({ ...index, boards: {}, order: [] })); return wrote(...given); };
  await folder.save({ files: [{ path: "a.dc.html", text: mine, base: hash(was), from: was }] }); await rm(join(dir, "a.dc.html"));
  folder.hand.put = async all => { await new Promise(done => setTimeout(done, 150)); return put(all); };
  // Asked in the moment in which its version is there already.
  const guarding = folder.guard(); while (!existsSync(join(dir, ".canvas", "versions", "1.json"))) await new Promise(done => setTimeout(done, 2));
  assert.deepEqual((await folder.lost()).map(({ words, gone }) => [words, gone]), [["退款那一页", true]]); await guarding;
  const { x, y } = (await folder.version(1)).index.boards["a.dc.html"]; assert.deepEqual([x, y], [40, 80]);
});

test("a ring drawn round something is kept with what lay in it, and told; what is no ring is not", async () => {
  const dir = await fresh(); await writeFile(join(dir, "A.dc.html"), board()); await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "一张", pages: [], order: ["A.dc.html"], boards: { "A.dc.html": { x: 0, y: 0, w: 600, h: 300, title: "甲" } }, notes: { n1: { kind: "text", x: 700, y: 0, text: "记一笔" } } }));
  const folder = await Folder.open(dir), told = async thread => tellThread(thread, (await folder.read()).index), many = Array.from({ length: 20 }, (_, i) => ({ el: `0.${i}`, tag: "p", quote: `第 ${i} 段`, x: 1, y: i, junk: "x" }));
  const all = await folder.say({ file: "A.dc.html", text: "太挤", ring: { x: 10.4, y: 20, w: 100.2, h: 50 }, things: [...many, { el: "0.99", x: "1", y: 0 }, null] }, "智能体"); assert.deepEqual([all.ring, all.things.length, all.many, all.things[0]], [{ x: 10, y: 20, w: 101, h: 50 }, 12, 20, { el: "0.0", tag: "p", quote: "第 0 段", x: 1, y: 0 }]); assert.match(await told(all), /里面有 20 样[\s\S]*还有 8 样/);
  assert.match(await told(await folder.say({ file: "A.dc.html", text: "整块换个样子", ring: { x: -8, y: -8, w: 616, h: 316 }, things: [] }, "智能体")), /圈着：整块。/); assert.match(await told(await folder.say({ text: "这儿加一块", ring: { x: 0, y: 900, w: 300, h: 200 } }, "智能体")), /^#3 墙上的一片\n {2}圈着：墙上从 \(0, 900\) 起、300 × 200 的一片，是空的墙/);
  assert.match(await told(await folder.say({ text: "放一起", ring: { x: 0, y: 0, w: 900, h: 300 }, things: [{ file: "A.dc.html", x: 0, y: 0 }, { note: "n1", quote: "记一笔", x: 700, y: 0 }] }, "智能体")), /第 1 块“甲”（A\.dc\.html）\n {4}便条 n1：记一笔/);
  for (const ring of [{ x: 0, y: 0, w: 0, h: 5 }, { x: "a", y: 0, w: 5, h: 5 }, "ring", null]) { const thread = await folder.say({ file: "A.dc.html", text: "话", ring, things: many }, "智能体"); assert.deepEqual([thread.ring, thread.things], [undefined, undefined]); }
});

test("two write the same words at the same time: one stands, and what gave way is kept for as long as one wants it", async () => {
  const dir = await fresh(); await writeFile(join(dir, "canvas.json"), "{}"); const from = board("<p>一句</p>"), at = join(dir, "A.dc.html"); await writeFile(at, from); const folder = await Folder.open(dir), save = text => folder.save({ files: [{ path: "A.dc.html", text, base: hash(from), from }] });
  assert.equal((await save(board("<p>甲写的</p>"))).ok, true); assert.deepEqual((await save(board("<p>乙写的</p>"))).clash, ["A.dc.html"]); assert.match(await readFile(at, "utf8"), /甲写的/);
  const last = (await folder.versions()).at(-1); assert.match(last.say, /^第 1 块“.*”同一处两边都改了，这是没留下的那份$/); assert.match((await folder.version(last.n)).texts["A.dc.html"].text, /乙写的/);
});
test("what the person gave its look is not told as lost when the board was drawn anew round it", () => {
  const page = (...parts) => `<!doctype html>\n<html><body>\n<div>\n${parts.join("\n")}\n</div>\n</body></html>\n`, plain = '<button style="font-size:15px">我来接</button>', big = '<button style="font-size:19px;background-color:#15803d">我来接</button>';
  const base = page("<h1>待办</h1>", plain, "<p>两小时没人回</p>"), mine = page("<h1>待办</h1>", big, "<p>两小时没人回</p>"), anew = kept => page('<section style="display:flex"><b>1</b><b>2</b></section>', "<h2>等我回的</h2>", `<article><header>林小雨</header>${kept}</article>`);
  assert.deepEqual(putBack(base, mine, anew(big), true).lost, []); assert.equal(putBack(base, mine, anew(big), true).text, anew(big));
  assert.match(putBack(base, mine, anew('<a class="x">接</a>'), true).lost.join(), /我来接/);
});
test("an agent's copy from between two of the person's writings takes neither away; words it changed knowing them stand", { timeout: 20_000 }, async () => {
  const dir = await fresh(), at = join(dir, "a.dc.html"), text = () => readFile(at, "utf8"), html = (title, line) => `<!doctype html>\n<html><body>\n<div>\n<h1>${title}</h1>\n<p>${line}</p>\n<ul><li>一</li><li>二</li></ul>\n</div>\n</body></html>\n`;
  await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(at, html("标题", "一行")); const folder = await Folder.open(dir);
  const person = async next => { const now = await text(); assert.equal((await folder.save({ files: [{ path: "a.dc.html", text: next(now), base: hash(now), from: now }] })).ok, true); };
  await person(now => now.replace("标题", "人写的一")); await person(now => now.replace("人写的一", "人写的二")); const copy = await text(); await person(now => now.replace("人写的二", "人写的三"));
  await writeFile(at, copy.replace("一行", "智能体写的")); await folder.guard(); assert.equal(await text(), html("人写的三", "智能体写的")); assert.deepEqual(await folder.lost(), []);
  await person(now => now.replace("人写的三", "人写的四")); await writeFile(at, (await text()).replace("人写的四", "照他说的改").replace("<li>二</li>", "<li>二</li><li>三</li>")); await folder.guard();
  assert.match(await text(), /照他说的改[\s\S]*<li>三<\/li>/);
});

/** What a page would hear, until `stop`. @param {string} url @param {(kind: string, data: any) => void} tell */
const hear = async (url, stop, tell) => {
  const { body } = await fetch(`${new URL(url).origin}/api/events`, { signal: stop.signal });
  void (async () => { let rest = ""; for await (const bit of body.pipeThrough(new TextDecoderStream())) { rest += bit; const parts = rest.split("\n\n"); rest = parts.pop() ?? ""; for (const part of parts) { const [, kind, data] = /^event: (.*)\ndata: (.*)$/s.exec(part) ?? []; if (kind) tell(kind, JSON.parse(data)); } } })().catch(() => undefined);
};
const pause = ms => new Promise(done => setTimeout(done, ms));
const till = async (what, say) => { for (const late = Date.now() + 15_000; !what(); await pause(20)) assert.ok(Date.now() < late, `waited for: ${say}`); };

test("what a page is told last is what was read last, however long an earlier reading took", async () => {
  const dir = await fresh(); await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), board());
  const folder = await Folder.open(dir), service = await serve(folder), stop = new AbortController(), told = /** @type {string[]} */ ([]), versions = folder.versions.bind(folder);
  try {
    await hear(service.url, stop, (kind, data) => { if (kind === "side") told.push(data.threads.map(one => one.replies.length).join()); });
    await folder.say({ text: "改短一点" }, "使用者"); await till(() => told.at(-1) === "0", "what was said");
    let slow = 0; folder.versions = async () => { if (!slow++) await pause(1200); return versions(); };
    // The slow reading has begun before the answer is there; were it told after the quick one, the page would be back at no answer.
    await folder.told([1]); await till(() => slow > 0, "the slow reading"); await folder.reply(1, "改好了", "智能体"); await till(() => told.at(-1) === "1", "the answer"); await pause(1500);
    assert.equal(told.at(-1), "1", told.join(" "));
  } finally { stop.abort(); await service.close(); }
});

test("while another program holds the canvas, what is said reaches the page all the same; what was lost is told once that one is done", async () => {
  const dir = await fresh(), side = join(dir, ".canvas"), lock = join(side, "lock"); await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), board());
  const folder = await Folder.open(dir); await folder.say({ text: "第一句" }, "使用者");
  const service = await serve(folder), stop = new AbortController(), said = /** @type {number[]} */ ([]), lost = /** @type {string[]} */ ([]);
  try {
    await hear(service.url, stop, (kind, data) => { if (kind === "side") said.push(data.threads.length); if (kind === "lost") lost.push(data.lost.map(one => one.words).join()); });
    // As a command of the agent's does it: the canvas taken, something said, a version, and only then the note of what went.
    await writeFile(lock, `${process.pid} another`); const at = join(side, "comments.json"), all = JSON.parse(await readFile(at, "utf8")); all.threads.push({ ...all.threads[0], id: 2, by: "智能体", text: "第二句" });
    await writeFile(`${at}.tmp`, JSON.stringify(all)); await rename(`${at}.tmp`, at); await till(() => said.at(-1) === 2, "what was said, with the canvas held"); assert.ok(existsSync(lock)); assert.deepEqual(lost, []);
    await mkdir(join(side, "hand"), { recursive: true }); await writeFile(join(side, "hand", "list.json"), JSON.stringify({ lost: [{ file: "b.dc.html", words: "退款那一页", version: 1, at: new Date().toISOString(), gone: true }] })); await pause(200); assert.deepEqual(lost, []);
    await rm(lock); await till(() => lost.length > 0, "what was lost"); assert.equal(lost[0], "退款那一页");
  } finally { stop.abort(); await service.close(); }
});

test("a system that is late to tell of a changed file, or never does: what changed is told all the same, and nothing when all is still", async t => {
  const dir = await fresh(); await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), board());
  const told = /** @type {string[]} */ ([]);
  /** What is told when it is told, and that nothing follows it. */
  const next = async () => { for (const late = Date.now() + 15_000; !told.length && Date.now() < late;) await pause(50); await pause(1300); return told.splice(0); };
  for (const how of ["says nothing", "has none left"]) {
    t.mock.method(fs, "watch", () => { if (how === "has none left") throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); return Object.assign(new EventEmitter(), {}); }); syncBuiltinESMExports();
    const folder = await Folder.open(dir), stop = folder.watch(what => told.push(Object.keys(what).filter(key => what[key]).join("+")));
    try {
      await pause(1300); assert.deepEqual(told.splice(0), [], how);
      await writeFile(join(dir, "a.tmp"), board(`<p>${how}</p>`)); await rename(join(dir, "a.tmp"), join(dir, "a.dc.html")); const files = await next(); assert.deepEqual([...new Set(files)], ["files"], how);
      // Said by the agent: for what the person says a version is kept first, which is a change of its own.
      await folder.say({ text: "改短一点" }, "智能体"); assert.deepEqual(await next(), ["side"], how);
    } finally { stop(); t.mock.restoreAll(); syncBuiltinESMExports(); }
  }
});

test("who stops looking at the folder holds nobody up, and who still looks goes on being told", async () => {
  const took = /** @type {number[]} */ ([]);
  for (let i = 0; i < 3; i++) {
    const dir = await fresh(); await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), board());
    const folder = await Folder.open(dir), told = /** @type {string[]} */ ([]), one = folder.watch(() => told.push("one")), other = folder.watch(what => told.push(`other${what.files}`));
    await pause(200); const from = performance.now(); one(); took.push(performance.now() - from);
    // The system may still have been telling of how the folder was made.
    told.length = 0; await writeFile(join(dir, "a.dc.html"), board("<p>改了</p>")); await till(() => told.length > 0, "the change"); assert.deepEqual([...new Set(told)], ["othertrue"]); other();
  }
  // The quickest of three: what else runs on this machine may hold up one of them.
  assert.ok(Math.min(...took) < 20, took.join(" "));
});

test("a program that looked at the folder ends by itself, also when a folder was made in it meanwhile", async () => {
  const dir = await fresh(); await writeFile(join(dir, "canvas.json"), "{}");
  const words = `import { mkdir, writeFile } from "node:fs/promises"; import { join } from "node:path"; import { Folder } from ${JSON.stringify(new URL("../src/service/folder.mjs", import.meta.url).href)};
    const [dir] = process.argv.slice(-1), folder = await Folder.open(dir), stop = folder.watch(() => undefined); await new Promise(done => setTimeout(done, 200));
    await mkdir(join(dir, "later", "still"), { recursive: true }); await writeFile(join(dir, "later", "still", "a.dc.html"), ""); await new Promise(done => setTimeout(done, 700)); stop(); console.log("done");`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", words, "--", dir], { cwd: fileURLToPath(new URL("..", import.meta.url)), timeout: 30_000 });
  assert.equal(stdout, "done\n");
});
