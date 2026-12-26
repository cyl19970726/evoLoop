// What people who used it for real work ran into, each as they did it: in a real browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tellThread } from "../src/service/folder.mjs";
import { chrome, onPage, pause, till } from "./hands.mjs";

const html = body => `<!doctype html>\n<html><body>\n<div style="width:900px;height:500px;font:18px sans-serif;padding:40px;box-sizing:border-box">${body}</div>\n</body></html>\n`;
const files = {}, boards = {};
for (let i = 1; i <= 12; i++) { files[`${i}.dc.html`] = html(`<h1>第 ${i} 块讲的事</h1><p>第一段话</p><h2>预览怎么开</h2><button style="padding:10px 20px">打开</button>`); boards[`${i}.dc.html`] = { x: ((i - 1) % 4) * 980, y: Math.floor((i - 1) / 4) * 640, w: 900, h: 500, title: `${i} · 第 ${i} 件事` }; }
const wall = { files, index: { boards, notes: { s1: { kind: "section", x: -40, y: 600, w: 3960, h: 580, name: "第二层" } } } };
const Esc = ["Escape", { windowsVirtualKeyCode: 27 }], Enter = ["Enter", { windowsVirtualKeyCode: 13, text: "\r" }], C = ["c", { code: "KeyC", windowsVirtualKeyCode: 67 }], cmd = process.platform === "darwin" ? 4 : 2, all = ["a", { code: "KeyA", modifiers: cmd, windowsVirtualKeyCode: 65, commands: ["selectAll"] }];

test("what people ran into", { skip: chrome ? false : "no Chrome on this machine", timeout: 120_000, concurrency: 3 }, t => Promise.all([
  t.test("shown one by one: from the first, or only the area chosen; from there to saying something", () => onPage(async ({ press, text, key, many }) => {
    const play = '.bar.right button[title^="演示"]';
    await press(play); assert.match(await text(".play .top"), /1 \/ 12[\s\S]*第 1 件事/); await key(...Esc);
    await press(".sect"); await press(play); assert.match(await text(".play .top"), /1 \/ 4[\s\S]*第 5 件事/);
    await key(...C); assert.equal(await many(".play"), 0); await press('.name[data-file="5.dc.html"] .what'); assert.equal(await text(".say .at"), "5 · 第 5 件事", "said at a board's name, it is of that board");
  }, wall)),
  t.test("all of it and back; a number goes to that board", () => onPage(async ({ page, press, text, key, type, rest }) => {
    const stood = () => page.run(`document.querySelector(".world").style.transform`);
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 0, deltaY: -300, modifiers: cmd }); await rest(); const was = await stood();
    await press(".tb.all"); await till(async () => await text(".tb.all") === "回刚才那里", "the way back"); await rest(); assert.notEqual(await stood(), was); await press(".tb.all"); await till(async () => await stood() === was, "it to stand where it stood");
    await key("f", { code: "KeyF", modifiers: cmd, windowsVirtualKeyCode: 70 }); await type("7"); await till(async () => await text(".find .where") === "7 · 第 7 件事", "board 7 to be found first");
  }, wall)),
  t.test("in a narrow window what was spoken of is seen, not covered by the list or by the box, also when an answer comes", () => onPage(async ({ page, folder, press, many, text, rest }) => {
    await folder().say({ file: "11.dc.html", text: "这里再大一点" }, "使用者"); await folder().say({ text: "整面墙说的", spot: { x: 6000, y: 3000 } }, "使用者"); await till(async () => await many(".pin") === 2, "both marks");
    const box = what => page.run(`(() => { const b = document.querySelector(${JSON.stringify(what)}).getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; })()`), rows = () => page.run(`[...document.querySelectorAll(".panel .list-row")].map(one => one.innerText)`);
    await press(".bar.corner button"); const which = async () => (await rows()).findIndex(one => one.includes("这里再大一点")); await till(async () => await which() >= 0, "it in the list"); await press(".panel .list-row", { nth: await which() });
    const list = await till(async () => { const [left, top, right, bottom] = await box('.board[data-file="11.dc.html"]'), [, list] = await box(".panel"), [, say] = await box(".say"); return left >= 0 && right <= 390 && top >= 60 && bottom <= list && right - left > 250 && say >= list && list; }, "the board to be seen whole, above the list and the box"); await rest();
    await folder().reply(1, "大了一号", "智能体"); await till(async () => (await text(".say .thread")).includes("大了一号"), "the answer"); const [, stays] = await box(".say"); assert.ok(stays >= list, `${stays} ${list}`);
    await page.run(`[...document.querySelectorAll(".panel .list-row")].find(one => one.innerText.includes("整面墙说的")).click()`); await till(async () => { const seen = await box('.board[data-file="1.dc.html"]'); return seen[0] >= 0 && seen[1] >= 0 && seen[3] <= list; }, "boards, not an empty piece of wall");
  }, { ...wall, size: { width: 390, height: 780 } })),
  t.test("areas are found by their names, whatever the space in them; far off a board is one thing, and a double click goes to it", () => onPage(async ({ page, press, text, key, type, many, click, rest }) => {
    const seen = () => page.run(`document.querySelector('.board[data-file="6.dc.html"]').getBoundingClientRect().width`), find = async words => { await key("f", { code: "KeyF", modifiers: cmd, windowsVirtualKeyCode: 70 }); await key(...all); await type(words); };
    await find("二　层 怎么走"); await till(async () => await text(".find .where") === "二 层　怎么走", "the area"); await find("第一段话"); await till(async () => await many(".find .hits button") === 12, "the boards they are on"); await press(".find .hits button", { nth: 2 }); await rest(); assert.match(await text(".find .where"), /^3 · /); await key(...Esc);
    for (let i = 0; i < 30 && await seen() > 120; i++) { await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 0, deltaY: 120, modifiers: cmd }); await pause(60); }
    const spot = await page.run(`(() => { const b = document.querySelector('.board[data-file="6.dc.html"]').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height * 0.7]; })()`), was = await seen(); await click(spot, 2); await rest(); assert.equal(await many(".pick.typing"), 0); assert.ok(await seen() > was * 3, `${was} ${await seen()}`);
  }, { ...wall, index: { ...wall.index, notes: { s1: { ...wall.index.notes.s1, name: "二 层　怎么走" } } } })),
  t.test("something new outside is not in sight any more: all of it is seen again; where one stood is shown for a moment", () => onPage(async ({ page, dir, folder, press, text, many }) => {
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 0, deltaY: -500, modifiers: cmd }); await pause(100); await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 0, deltaY: -500, modifiers: cmd }); await pause(300);
    await press(".tb.all"); await till(async () => await text(".tb.all") === "回刚才那里" && /刚才在这里/.test(await text(".pick.stood")), "the way back, and where one stood"); await till(async () => await many(".pick.stood") === 0, "it to go by itself");
    await writeFile(join(dir, "13.dc.html"), files["1.dc.html"]); await folder().changeIndex(({ index }) => { index.boards["13.dc.html"] = { x: 9000, y: 0, w: 900, h: 500, title: "新来的" }; index.order.push("13.dc.html"); });
    await till(async () => await text(".tb.all") === "看全部", "the way to see the new one"); await press(".tb.all"); await till(async () => { const right = await page.run(`document.querySelector('.board[data-file="13.dc.html"]').getBoundingClientRect().right`); return right > 0 && right <= 1200; }, "the new one to be in sight");
  }, wall)),
  t.test("pulled with the say tool it draws a ring: what lies in it is spoken of, waits with the words, and goes along when the board does", () => onPage(async ({ page, dir, folder, pull, press, click, type, key, many, text, rest }) => {
    const place = (file, tag) => page.run(`(() => { const frame = document.querySelector('.board[data-file="${file}"] iframe'), out = frame.getBoundingClientRect(), z = out.width / parseFloat(frame.style.width), b = frame.contentDocument.querySelector("${tag}").getBoundingClientRect(); return [out.x + b.x * z, out.y + b.y * z, out.x + b.right * z, out.y + b.bottom * z]; })()`), ring = () => page.run(`(() => { const b = document.querySelector(".pick.ring")?.getBoundingClientRect(); return b && [b.x, b.y, b.right, b.bottom]; })()`), near = (a, b, most = 3) => a.every((one, i) => Math.abs(one - b[i]) <= most);
    await press('.name[data-file="6.dc.html"] .what'); await key("@", { code: "Digit2", windowsVirtualKeyCode: 50, modifiers: 8 }); await rest(); const words = await place("6.dc.html", "p"), title = await place("6.dc.html", "h2"), from = [words[0] - 14, words[1] - 3], to = [words[0] + 200, title[3] + 3], drawn = [...from, ...to];
    await key(...C); await pull(from, to, async () => { assert.ok(near(await ring(), drawn), "the ring under the hand"); assert.equal(await many(".pick.in-ring"), 2, "what it would take"); });
    assert.equal(await text(".say .at"), "6 · 第 6 件事　圈着 2 样"); assert.ok(near(await ring(), drawn), "the ring stays"); await type("这两样对调"); await key(...Esc); assert.equal(await many(".pick.ring"), 0); assert.equal(await many(".pin.begun"), 1);
    await press(".pin.begun"); assert.ok(near(await ring(), drawn), "the ring is there again with the words"); await key(...Enter); await till(async () => await many('.pin[data-pin="1"]') === 1, "the mark");
    const [thread] = (await folder().comments()).threads; assert.deepEqual([thread.file, thread.el, thread.things.map(one => [one.tag, one.quote])], ["6.dc.html", undefined, [["p", "第一段话"], ["h2", "预览怎么开"]]]); assert.match(tellThread(thread, (await folder().read()).index), /第 6 块[\s\S]*圈着：这一块里从 \(\d+, \d+\) 起[\s\S]*里面有 2 样。看图：shot --said 1\n {4}<p> 元素 \S+：第一段话\n {4}<h2> 元素 \S+：预览怎么开\n {2}使用者说：这两样对调/);
    // Something new above it: the ring goes down with what it was drawn round.
    await writeFile(join(dir, "6.dc.html"), files["6.dc.html"].replace("<p>", '<div style="height:60px">新的一段</div><p>')); await till(async () => (await place("6.dc.html", "p"))[1] > words[1] + 20, "the words to have gone down"); const down = (await place("6.dc.html", "p"))[1] - words[1]; await press('.pin[data-pin="1"]'); await till(async () => near(await ring(), [drawn[0], drawn[1] + down, drawn[2], drawn[3] + down]), "the ring to go along");
    await key(...Esc); await folder().changeIndex(({ index }) => { index.boards["6.dc.html"].x += 100; }); await till(async () => (await place("6.dc.html", "p"))[0] > words[0] + 20, "the board to have moved"); const right = (await place("6.dc.html", "p"))[0] - words[0]; await press('.pin[data-pin="1"]'); await till(async () => near(await ring(), [drawn[0] + right, drawn[1] + down, drawn[2] + right, drawn[3] + down]), "the ring to go along with the board"); await key(...Esc);
    // A hand that shook points at the place.
    await key(...C); const button = await place("6.dc.html", "button"); await pull([button[0] + 8, button[1] + 8], [button[0] + 13, button[1] + 11]); assert.equal(await text(".say .at"), "按钮 “打开”"); assert.equal(await many(".pick.ring"), 0);
  }, wall)),
  t.test("in a drawing the words in the ring are meant, and where there are none its lines", () => onPage(async ({ folder, pull, type, key, text, rest, page }) => {
    await rest(); const [x, y, z] = await page.run(`(() => { const b = document.querySelector(".board").getBoundingClientRect(); return [b.x, b.y, b.width / 900]; })()`), said = async (from, to, words, many) => { await key(...C); await pull([x + from[0] * z, y + from[1] * z], [x + to[0] * z, y + to[1] * z]); await type(words); await key(...Enter); const { threads } = await till(async () => { const all = await folder().comments(); return all.threads.length === many && all; }, "it to be said"); return tellThread(threads.at(-1), (await folder().read()).index); };
    assert.match(await said([230, 170], [640, 280], "对调", 1), /里面有 2 样。[^\n]*\n {4}<text> 元素 \S+：排队\n {4}<text> 元素 \S+：打包\n/); assert.match(await said([80, 380], [820, 420], "画粗一点", 2), /指着：<path> 元素/); assert.match(await said([300, 20], [500, 120], "这儿加一句", 3), /没有圈住哪一样。看图/);
  }, { files: { "图.dc.html": `<!doctype html>\n<html><body>\n<svg width="900" height="500" viewBox="0 0 900 500">${["收单", "排队", "打包", "发走"].map((name, i) => `<rect x="${40 + i * 215}" y="180" width="170" height="90" fill="#e8f0fe"/><text x="${125 + i * 215}" y="232" text-anchor="middle" font-size="24">${name}</text>`).join("")}<path d="M100 400 L800 400" stroke="#333"/></svg>\n</body></html>\n` }, index: { boards: { "图.dc.html": { x: 0, y: 0, w: 900, h: 500, title: "图" } }, notes: {} } })),
  t.test("a ring round several boards, and several that were chosen: all of them are spoken of, not the first", () => onPage(async ({ page, folder, pull, press, type, key, many, text, rest }) => {
    await rest(); const box = file => page.run(`(() => { const b = document.querySelector('.board[data-file="${file}"]').getBoundingClientRect(); return [b.x, b.y, b.right, b.bottom]; })()`), one = await box("2.dc.html"), two = await box("3.dc.html"), last = async many_ => { const { threads } = await till(async () => { const all = await folder().comments(); return all.threads.length === many_ && all; }, "it to be said"); return threads.at(-1); };
    await key(...C); await pull([one[0] - 4, one[1] - 4], [two[2] + 4, two[3] + 4]); assert.equal(await text(".say .at"), "圈着 2 样"); await type("这两块讲重了"); await key(...Enter);
    const said = await last(1); assert.deepEqual([said.file, said.things.map(thing => thing.file)], [null, ["2.dc.html", "3.dc.html"]]); assert.match(tellThread(said, (await folder().read()).index), /^#1 墙上的一片\n {2}圈着：墙上[\s\S]*第 2 块“2 · 第 2 件事”（2\.dc\.html）[\s\S]*第 3 块/);
    await press('.name[data-file="9.dc.html"] .what'); await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: 8 }); const at = await page.run(`(() => { const b = document.querySelector('.name[data-file="10.dc.html"] .what').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`); for (const what of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type: what, x: at[0], y: at[1], button: "left", buttons: what === "mousePressed" ? 1 : 0, clickCount: 1, modifiers: 8 }); await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
    await till(async () => await many(".pick.board-pick") === 2, "both to be chosen"); await key("µ", { code: "KeyM", modifiers: cmd + 1, windowsVirtualKeyCode: 77 }); assert.equal(await text(".say .at"), "圈着 2 样"); await type("合成一块"); await key(...Enter); assert.deepEqual((await last(2)).things.map(thing => thing.file), ["9.dc.html", "10.dc.html"]);
  }, wall)),
  t.test("one sees whether the agent has what was said", () => onPage(async ({ folder, press, key, type, text, many }) => {
    await key(...C); await press('.name[data-file="6.dc.html"] .what'); await type("改短一点"); await key(...Enter); await till(async () => await many(".pin") === 1, "the mark"); await press(".bar.corner button"); await till(async () => await text(".panel .standing") === "它还没看到", "not seen yet"); assert.equal(await many(".pin.busy"), 0);
    await folder().told([1]); await till(async () => await text(".panel .standing") === "它看到了，在办" && await many(".pin.busy") === 1, "seen"); await folder().reply(1, "改好了", "智能体"); await till(async () => await many(".standing") === 0 && await many(".pin.busy") === 0, "answered");
  }, wall)),
  t.test("Enter is the end of one line; a button made taller keeps its words in the middle; what the person did is not ringed as the agent's", () => onPage(async ({ page, dir, click, type, key, press, many }) => {
    const at = join(dir, "1.dc.html"), now = () => readFile(at, "utf8"), one = await now(); await writeFile(at, one.replace("第一段话", "它换的话")); await till(async () => await many(".pick.newer") === 1, "the agent's change to be ringed");
    await click("h1", 2, "1.dc.html"); await key(...all); await type("我写的标题"); await key(...Enter); assert.equal(await many(".pick.typing"), 0); await till(async () => />我写的标题<\/h1>/.test(await now()), "the title to be in the file"); await pause(400); assert.equal(await many(".pick.newer"), 1, "only what the agent changed");
    await click("div.go", 1, "1.dc.html"); await till(async () => await many(".pick .grip") > 0, "it to be chosen"); const box = await page.run(`(() => { const b = document.querySelector(".pick .grip[data-grip='s']").getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`), mouse = (type, y, count = 1) => page.send("Input.dispatchMouseEvent", { type, x: box[0], y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: count });
    await mouse("mousePressed", box[1]); for (let i = 1; i <= 6; i++) { await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box[0], y: box[1] + i * 5, button: "left", buttons: 1 }); await pause(20); } await mouse("mouseReleased", box[1] + 30); await till(async () => /padding-top: [\d.]+px/.test(await now()), "the room round the words to grow");
    const style = /class="go" style="([^"]*)"/.exec(await now())[1], [top, bottom] = ["top", "bottom"].map(side => Number(new RegExp(`padding-${side}: ([\\d.]+)px`).exec(style)?.[1])); assert.ok(top > 12 && top === bottom && !/height/.test(style), style);
  }, { files: { "1.dc.html": files["1.dc.html"].replace("</div>\n</body>", '<div class="go" style="display:inline-block;padding:10px 20px;background:#1c5fd6;color:#fff">去办</div></div>\n</body>') }, index: { boards: { "1.dc.html": boards["1.dc.html"] }, notes: {} } })),
  t.test("a colour is told as it is, and the size as one sees it", () => onPage(async ({ page, click, press, type, key }) => {
    const told = name => page.run(`[...document.querySelectorAll('.panel input[aria-label="${name}"]')].at(-1)?.value`);
    await click("div.go", 1, "1.dc.html"); await press('.bar.right button[title*="样子"]'); await till(async () => await told("底色") === "#1c5fd6", "its colour"); const high = await page.run(`document.querySelector(".board iframe").contentDocument.querySelector(".go").offsetHeight`); assert.equal(Number(await told("高")), high);
    await press('.panel input[aria-label="底色"]:not([type=color])'); await key(...all); await type("green"); await key(...Enter); await till(async () => await told("底色") === "#008000", "green to be told");
  }, { files: { "1.dc.html": files["1.dc.html"].replace("</div>\n</body>", '<div class="go" style="display:inline-block;padding:10px 20px;background:#1c5fd6;color:#fff">去办</div></div>\n</body>') }, index: { boards: { "1.dc.html": boards["1.dc.html"] }, notes: {} } })),
  t.test("what was written while one wrote over it is told, and may stand instead", () => onPage(async ({ page, dir, click, type, key, press, text }) => {
    const at = join(dir, "1.dc.html"), now = () => readFile(at, "utf8"); await click("h1", 2, "1.dc.html"); await key(...all); await type("我写的标题"); await writeFile(at, (await now()).replace("第 1 块讲的事", "它同时写的标题"));
    // Written after it, so once this one is seen the page has heard of the other too.
    await writeFile(join(dir, "2.dc.html"), files["2.dc.html"].replace("第一段话", "它换的话")); await till(() => page.run(`document.querySelector('.board[data-file="2.dc.html"] iframe').contentDocument.body.innerText.includes("它换的话")`), "the page to have heard"); await key(...Enter);
    await till(async () => />我写的标题</.test(await now()), "the person's to stand"); assert.match(await text(".toasts"), /你写的时候，这里刚被改成“它同时写的标题”，留下的是你的/); await press('.toast[data-kind="theirs"] button'); await till(async () => />它同时写的标题</.test(await now()), "the other to stand");
  }, wall)),
  t.test("one board of an earlier version comes back alone", () => onPage(async ({ dir, folder, press, text, many }) => {
    await folder().keep("两块", "智能体"); await folder().changeIndex(({ index }) => { delete index.boards["2.dc.html"]; index.order = ["1.dc.html"]; }); await rm(join(dir, "2.dc.html")); await writeFile(join(dir, "1.dc.html"), html("<h1>后来改的</h1>")); await till(async () => await many(".board") === 1, "it to be gone");
    await press('.bar.right button[data-tab="versions"]'); await press(".panel .list-row"); const nth = (await till(async () => { const all = await text(".dialog-in"); return all?.includes("把这一块放回来") && all; }, "the versions")).indexOf("第 2 件事") > (await text(".dialog-in")).indexOf("第 1 件事") ? 1 : 0;
    await press(".pair h3 .tb", { nth }); await till(async () => /第 2 块讲的事/.test(await readFile(join(dir, "2.dc.html"), "utf8")), "the file"); assert.equal(await many(".dialog"), 0); assert.match(await readFile(join(dir, "1.dc.html"), "utf8"), /后来改的/); await till(async () => (await folder().read()).index.boards["2.dc.html"]?.title === "2 · 第 2 件事", "its place and its name");
  }, { files: { "1.dc.html": files["1.dc.html"], "2.dc.html": files["2.dc.html"] }, index: { boards: { "1.dc.html": boards["1.dc.html"], "2.dc.html": boards["2.dc.html"] }, notes: {} } })),
  t.test("words begun and left are kept and marked", () => onPage(async ({ page, folder, press, key, type, many }) => {
    await key(...C); await press('.name[data-file="6.dc.html"] .what'); await type("写了一半"); await key(...Esc); assert.equal(await many(".pin.begun"), 1);
    await press(".pin.begun"); assert.equal(await page.run(`document.querySelector(".say textarea")?.value`), "写了一半"); await type("，再加几个字");
    // The page is gone with the box still open, and comes again.
    const url = await page.run("location.origin"); await page.open(`${url}/`); await page.run("window.canvasReady"); await press(".pin.begun"); assert.equal(await page.run(`document.querySelector(".say textarea")?.value`), "写了一半，再加几个字"); await key(...Enter);
    await till(async () => (await folder().comments()).threads[0]?.file === "6.dc.html", "the words to be sent"); await till(async () => await many(".pin.begun") === 0, "the mark to go");
  }, wall)),
  t.test("what an agent changed is ringed, on the wall and beside the version before", () => onPage(async ({ dir, folder, press, many, page }) => {
    const at = join(dir, "2.dc.html"); await folder().keep("改之前", "智能体"); await writeFile(at, files["2.dc.html"].replace("第一段话", "换过的话").replace(">打开<", ">在浏览器里打开<"));
    await till(async () => await many(".pick.newer") === 2, "two rings on the wall");
    await press('.bar.right button[data-tab="versions"]'); await press(".panel .list-row"); await till(() => page.run(`(async () => { const both = [...document.querySelectorAll(".pair .view iframe")]; return both.length === 2 && (await Promise.all(both.map(async one => (/<style>([^{]*)\\{outline/.exec(await (await fetch(one.src)).text()) ?? [])[1]?.split(",").length))).join() === "2,2"; })()`), "two rings in each of the two");
  }, { files: { "1.dc.html": files["1.dc.html"], "2.dc.html": files["2.dc.html"] }, index: { boards: { "1.dc.html": boards["1.dc.html"], "2.dc.html": boards["2.dc.html"] }, notes: {} } })),
  t.test("a second click on chosen words writes in them, small as they are, and it is seen", () => onPage(async ({ dir, click, type, key, many }) => {
    await click("button", 1, "9.dc.html"); assert.equal(await many(".pick.typing"), 0); await pause(500); await click("button", 1, "9.dc.html"); assert.equal(await many(".pick.typing"), 1);
    await key(...all); await type("导出表格"); await key(...Esc); await till(async () => />导出表格<\/button>/.test(await readFile(join(dir, "9.dc.html"), "utf8")), "the words to be in the file");
  }, wall)),
  t.test("the menu's second page stays on the screen", () => onPage(async ({ page, press }) => {
    await press('.name[data-file="9.dc.html"] .what'); await press('.name[data-file="9.dc.html"] .what', { right: true });
    const nth = await page.run(`[...document.querySelectorAll(".menu-more > button")].findIndex(one => one.innerText.includes("存出去"))`); await press(".menu-more > button", { nth });
    const [top, bottom, high] = await page.run(`(() => { const box = document.querySelector(".menu").getBoundingClientRect(); return [box.top, box.bottom, innerHeight]; })()`); assert.ok(top >= 0 && bottom <= high, `${top} ${bottom} ${high}`);
  }, wall)),
  t.test("what the person wrote outlives an agent's older copy, on the page too; when it has no place, the person is told", () => onPage(async ({ page, dir, click, type, key, text }) => {
    const at = join(dir, "1.dc.html"), now = () => readFile(at, "utf8"); await click("p", 2, "1.dc.html"); await key(...all); await type("我自己写的话"); await key(...Esc); await till(async () => /我自己写的话/.test(await now()), "the words to be in the file");
    await writeFile(at, files["1.dc.html"].replace("预览怎么开", "预览这样开")); await till(async () => /我自己写的话/.test(await now()) && /预览这样开/.test(await now()), "both to stand");
    await till(() => page.run(`/我自己写的话[\\s\\S]*预览这样开/.test(document.querySelector('.board[data-file="1.dc.html"] iframe').contentDocument.body.innerText)`), "both to be seen");
    await writeFile(at, html("<h2>全都重画了</h2>")); await till(async () => /我自己写的话/.test(await text(".toasts") ?? ""), "the person to be told");
  }, wall)),
  t.test("a board the agent takes away from under the person's words: told, seen as it was, and put back with one press", () => onPage(async ({ dir, click, type, key, text, press, many }) => {
    const at = join(dir, "2.dc.html"), now = () => readFile(at, "utf8").catch(() => ""), list = async () => JSON.parse(await readFile(join(dir, "canvas.json"), "utf8")); await click("p", 2, "2.dc.html"); await key(...all); await type("我自己写的话"); await key(...Esc); await till(async () => /我自己写的话/.test(await now()), "the words to be in the file");
    const index = await list(); delete index.boards["2.dc.html"]; await writeFile(join(dir, "canvas.json"), JSON.stringify(index)); await rm(at);
    await till(async () => /智能体删掉了“2 · 第 2 件事”，里面有你改过的/.test(await text(".toasts") ?? ""), "the person to be told"); assert.equal(await many('.board[data-file="2.dc.html"]'), 0);
    await press(".toasts button"); await till(async () => await many(".pair .edge") === 1, "the one that went, alone"); await press(".pair .edge");
    await till(async () => /我自己写的话/.test(await now()), "the board to be back"); await till(async () => (await list()).boards["2.dc.html"]?.x === boards["2.dc.html"].x, "it to stand where it stood");
  }, wall)),
]));
