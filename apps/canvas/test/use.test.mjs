// What people who used it for real work ran into, each as they did it: in a real browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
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
  t.test("all of it and back; a number goes to that board", () => onPage(async ({ page, press, text, key, type }) => {
    const stood = () => page.run(`document.querySelector(".world").style.transform`), fly = () => pause(600);
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 0, deltaY: -300, modifiers: cmd }); await pause(300); const was = await stood();
    await press(".tb.all"); await fly(); assert.notEqual(await stood(), was); assert.equal(await text(".tb.all"), "回刚才那里"); await press(".tb.all"); await fly(); assert.equal(await stood(), was);
    await key("f", { code: "KeyF", modifiers: cmd, windowsVirtualKeyCode: 70 }); await type("7"); await till(async () => await text(".find .where") === "7 · 第 7 件事", "board 7 to be found first");
  }, wall)),
  t.test("words begun and left are kept and marked", () => onPage(async ({ page, folder, press, key, type, many }) => {
    await key(...C); await press('.name[data-file="6.dc.html"] .what'); await type("写了一半"); await key(...Esc); assert.equal(await many(".pin.begun"), 1);
    await press(".pin.begun"); assert.equal(await page.run(`document.querySelector(".say textarea")?.value`), "写了一半"); await key(...Enter);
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
]));
