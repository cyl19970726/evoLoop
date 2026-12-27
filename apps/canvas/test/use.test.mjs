// What people who used it for real work ran into, each as they did it: in a real browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
  t.test("one sees whether the agent has what was said", () => onPage(async ({ folder, press, key, type, text, many }) => {
    await key(...C); await press('.name[data-file="6.dc.html"] .what'); await type("改短一点"); await key(...Enter); await till(async () => await many(".pin") === 1, "the mark"); await press(".bar.corner button"); await till(async () => await text(".panel .standing") === "它还没看到", "not seen yet"); assert.equal(await many(".pin.busy"), 0);
    await folder().told([1]); await till(async () => await text(".panel .standing") === "它看到了，在办" && await many(".pin.busy") === 1, "seen"); await folder().reply(1, "改好了", "智能体"); await till(async () => await many(".standing") === 0 && await many(".pin.busy") === 0, "answered");
  }, wall)),
  t.test("a press counts, whatever comes in before the finger is off", () => onPage(async ({ page, folder, press, hold, type, key, text, many, rest, dir }) => {
    let n = 0; const news = async () => { const title = `新名字 ${++n}`; await folder().changeIndex(({ index }) => { index.boards["6.dc.html"].title = title; }); await till(() => page.run(`document.body.innerText.includes(${JSON.stringify(title)})`), title); await pause(100); };
    await folder().say({ file: "6.dc.html", text: "改短一点" }, "使用者"); await till(async () => await many(".pin") === 1, "the mark");
    await hold(".bar.corner button", async () => { await folder().told([1]); await till(async () => await many(".pin.busy") === 1, "seen"); await pause(100); }); assert.equal(await text(".panel .standing"), "它看到了，在办", "the list opens, and tells what is so by now"); assert.equal(await many(".bar.corner .on"), 1, "and the button is drawn anew after it");
    await hold(".panel .list-row", async () => { await folder().reply(1, "哪一段", "智能体"); await till(async () => await many(".pin.busy") === 0, "the question"); await pause(100); }); await till(async () => (await text(".say .thread"))?.includes("哪一段"), "that remark, with the question");
    const field = () => page.run(`(({ value, selectionStart }) => [value, selectionStart])(document.querySelector(".say textarea"))`);
    await press(".say textarea"); await type("第段"); await key("ArrowLeft", { windowsVirtualKeyCode: 37 }); await folder().reply(1, "快说", "智能体"); await till(async () => (await text(".say .thread")).includes("快说"), "it to hurry one"); assert.deepEqual(await field(), ["第段", 1], "what one is writing, and where"); await type("二"); await press('.pin[data-pin="1"]'); assert.equal((await field())[0], "第二段", "nor is it lost when the mark is pressed again");
    await hold(".say .tb.main", async () => { await folder().reply(1, "或者第三段", "智能体"); await till(async () => (await text(".toasts"))?.includes("或者第三段"), "one more"); await pause(100); });
    await till(async () => (await text(".say .thread")).includes("第二段"), "what was said"); assert.equal((await folder().comments()).threads[0].replies.filter(one => one.text === "第二段").length, 1); await till(async () => (await field())[0] === "", "it not to stand there to be said again");
    // The hand stays in the field: what is typed next is words, no short cut of the wall's. And the field is a small one again.
    const high = () => page.run(`document.querySelector(".say textarea").offsetHeight`), low = await high(); await type("一\n二\n三\n四\n五"); await till(async () => await high() > low, "it to grow"); const own = folder(), reply = own.reply.bind(own);
    const slow = () => { own.reply = async (...said) => { await pause(400); own.reply = reply; return reply(...said); }; }, said = async words => { await till(async () => (await folder().comments()).threads[0].replies.at(-1).text === words, words); await pause(200); };
    slow(); await press(".say .tb.main"); await key("t", { code: "KeyT", windowsVirtualKeyCode: 84, text: "t" }); await said("一\n二\n三\n四\n五"); assert.deepEqual([(await field())[0], await high()], ["t", low], "what was typed on");
    // Enter twice says it once; and what was changed in the middle meanwhile is not wiped.
    const many_ = async () => (await folder().comments()).threads[0].replies.length, before = await many_(); slow(); await key(...Enter); await key(...Enter); await said("t"); await pause(400); assert.deepEqual([await many_(), (await field())[0]], [before + 1, ""], "said once");
    await type("甲乙"); slow(); await key(...Enter); await key("ArrowLeft", { windowsVirtualKeyCode: 37 }); await type("丙"); await said("甲乙"); assert.equal((await field())[0], "甲丙乙"); await key(...all); await key("Backspace", { windowsVirtualKeyCode: 8 });
    await page.run(`document.querySelector('.say [title="更多"]').focus()`); await folder().reply(1, "第四段", "智能体"); await till(async () => (await text(".say .thread")).includes("第四段"), "another"); assert.equal(await page.run("document.activeElement.localName"), "textarea", "nor is it lost with a button that is drawn anew"); await key("Backspace", { windowsVirtualKeyCode: 8 });
    await key(...Esc); await press('.panel button[title="收起来"]'); await hold('.bar.right button[data-tab="versions"]', news); assert.equal(await many(".panel.open"), 1, "the versions"); await press('.panel button[title="收起来"]');
    await key(...C); await press('.name[data-file="6.dc.html"] .what'); await type("写了一半"); await key(...Esc); await hold(".pin.begun", news); assert.equal(await page.run(`document.querySelector(".say textarea")?.value`), "写了一半", "the words begun"); await key(...Esc);
    // Where a place in a board is meant, it is the place as it is by now, or none.
    const above = async (n, words) => { const at = join(dir, `${n}.dc.html`); await writeFile(at, (await readFile(at, "utf8")).replace("<h1>", `<h1>${words}</h1><h1>`)); await till(() => page.run(`document.querySelector('.board[data-file="${n}.dc.html"] iframe').contentDocument.body.innerText.includes("${words}")`), words); await pause(100); }, chosen = () => page.run(`document.querySelector(".tree.on .t")?.innerText ?? null`);
    await key("f", { code: "KeyF", modifiers: cmd, windowsVirtualKeyCode: 70 }); await type("第一段话"); await till(async () => await many(".find .hits button") === 12, "the boards they are on"); await hold(".find .hits button:nth-child(3)", () => above(1, "第一段话也在这里")); assert.match(await text(".find .where"), /^3 · /);
    await hold('.find button[title="下一处"]', () => above(4, "插在上面的")); await key(...Esc); await press('.bar.right button[title*="样子"]'); await press(".tabs button", { nth: 1 }); assert.match(await chosen(), /第一段话/, "the next place, not what stands there now");
    const row = await page.run(`[...document.querySelectorAll(".tree")].findIndex(one => /预览怎么开/.test(one.innerText))`); await hold(`.tree:nth-child(${row + 1})`, () => above(4, "又插一句")); assert.match(await chosen(), /第一段话|预览怎么开/, "what was pressed, or what was chosen before: nothing else"); await press('.panel button[title="收起来"]');
    // Pressed twice in a row: the first one's end is not the end of the second.
    { const n = Number(await text(".bar.corner .count")); await hold(".bar.corner button", async () => { await folder().say({ file: "6.dc.html", text: "两下" }, "使用者"); await till(async () => await many('.pin[title="两下"]') === 1, "its mark"); await pause(100); await page.run(`void (dispatchEvent(new PointerEvent("pointerup")), document.querySelector(".bar.corner button").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })))`); await pause(100); assert.equal(Number(await text(".bar.corner .count")), n, "it waits for the second"); }); assert.equal(Number(await text(".bar.corner .count")), n + 1); await press('.panel button[title="收起来"]'); }
    // Let go of where the page does not see it: what waited is drawn all the same.
    for (const [way, gone] of [["the mouse is back with no button down", () => page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 300, y: 300, button: "none", buttons: 0 })], ["another window", () => page.run(`void dispatchEvent(new Event("blur"))`)], ["the system takes it", () => page.run(`void dispatchEvent(new PointerEvent("pointercancel"))`)]]) { const n = Number(await text(".bar.corner .count")); await hold(".bar.corner button", async () => { await folder().say({ file: "6.dc.html", text: way }, "使用者"); await till(async () => await many(`.pin[title="${way}"]`) === 1, "its mark"); await pause(100); assert.equal(Number(await text(".bar.corner .count")), n, "it waits"); await gone(); await till(async () => Number(await text(".bar.corner .count")) === n + 1, way); }); if (await many(".panel.open")) await press('.panel button[title="收起来"]'); }
    // Of itself, too: a field that is left draws the panel anew, just when the finger is on the next button.
    await press(".tb.all"); await rest(); await press('.name[data-file="1.dc.html"] .what'); await press('.bar.right button[title*="样子"]'); await press('.panel input[aria-label="宽"]'); await key(...all); await type("700"); await hold('.panel button[title="收起来"]', () => pause(300)); assert.equal(await many(".panel.open"), 0, "put away with one press"); await till(async () => (await folder().read()).index.boards["1.dc.html"].w === 700, "the width");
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
    await writeFile(at, files["1.dc.html"].replace("预览怎么开", "预览这样开")); await till(async () => /我自己写的话/.test(await now()) && /预览这样开/.test(await now()), async () => { const text = await now(); return `both to stand; not there: ${[[/我自己写的话/, "the person's"], [/预览这样开/, "the agent's"]].filter(([one]) => !one.test(text)).map(([, whose]) => whose).join(" and ") || "none, it came too late"}\n${text}`; });
    await till(() => page.run(`/我自己写的话[\\s\\S]*预览这样开/.test(document.querySelector('.board[data-file="1.dc.html"] iframe').contentDocument.body.innerText)`), "both to be seen");
    await writeFile(at, html("<h2>全都重画了</h2>")); await till(async () => /我自己写的话/.test(await text(".toasts") ?? ""), "the person to be told");
  }, wall)),
  t.test("what one has written and the folder has not is there again after the page was gone at once, still counts as not saved, and is saved when it can be", () => onPage(async ({ page, dir, click, key, type, text }) => {
    const list = join(dir, "canvas.json"), good = await readFile(list, "utf8"), at = join(dir, "A.dc.html"), said = "画布的清单坏了", shown = () => page.run(`document.querySelector('.board[data-file="A.dc.html"] iframe').contentDocument.body.innerText`);
    const writes = async words => { await click("h1", 2); await key("a", { code: "KeyA", modifiers: process.platform === "darwin" ? 4 : 2, windowsVirtualKeyCode: 65, commands: ["selectAll"] }); await type(words); await key("Escape", { windowsVirtualKeyCode: 27 }); }, stands = async words => (await readFile(at, "utf8")).includes(words);
    await writes("我写的标题"); await till(() => stands("我写的标题"), "it to be saved");
    // The agent draws it anew while its list is half written: no version of the person's can be kept, so nothing goes over it yet.
    await writeFile(list, "{ 写了一半"); await writeFile(at, `<!doctype html>\n<html><body style="margin:0">\n<div style="padding:40px"><h1 style="font-size:40px">另起一张</h1><p>智能体加的</p></div>\n</body></html>\n`); await till(async () => (await shown()).includes("智能体加的"), "the agent's");
    await writes("我改的标题"); await till(async () => (await text("body")).includes(said), "that it waits"); await pause(200); assert.equal(await stands("我改的标题"), false);
    const url = await page.run("location.href"); void page.send("Page.crash").catch(() => undefined); await pause(500); await page.open(url); await page.run("window.canvasReady");
    await till(async () => (await shown()).includes("我改的标题"), "the words"); assert.ok((await shown()).includes("智能体加的")); await till(async () => (await text("body")).includes(said), "that it waits still");
    await writeFile(list, good); await till(() => stands("我改的标题"), "it to be saved"); await till(() => page.run("localStorage.length === 0"), "the browser to let go of it"); assert.equal(await stands("智能体加的"), true);
  })),
  t.test("a board the agent takes away from under the person's words: told, seen as it was, and put back with one press", () => onPage(async ({ dir, click, type, key, text, press, many }) => {
    const at = join(dir, "2.dc.html"), now = () => readFile(at, "utf8").catch(() => ""), list = async () => JSON.parse(await readFile(join(dir, "canvas.json"), "utf8")); await click("p", 2, "2.dc.html"); await key(...all); await type("我自己写的话"); await key(...Esc); await till(async () => /我自己写的话/.test(await now()), "the words to be in the file");
    const index = await list(); delete index.boards["2.dc.html"]; await writeFile(join(dir, "canvas.json"), JSON.stringify(index)); await rm(at);
    await till(async () => /智能体删掉了“2 · 第 2 件事”，里面有你改过的/.test(await text(".toasts") ?? ""), "the person to be told"); assert.equal(await many('.board[data-file="2.dc.html"]'), 0);
    await press(".toasts button"); await till(async () => await many(".pair .edge") === 1, "the one that went, alone"); await press(".pair .edge");
    await till(async () => /我自己写的话/.test(await now()), "the board to be back"); await till(async () => (await list()).boards["2.dc.html"]?.x === boards["2.dc.html"].x, "it to stand where it stood");
  }, wall)),
]));
