// The page in a real browser, used as a person does: with the mouse and the keyboard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Chrome, findChrome } from "../src/picture/chrome.mjs";
import { Folder } from "../src/service/folder.mjs";
import { serve } from "../src/service/server.mjs";
import { board, fresh } from "./kit.mjs";

const chrome = findChrome();
if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
const pause = ms => new Promise(done => setTimeout(done, ms));
/** @param {() => Promise<any>} what */
const till = async (what, say, most = 12_000) => { for (const late = Date.now() + most; Date.now() < late; await pause(60)) { const got = await what().catch(() => null); if (got) return got; } assert.fail(`waited for: ${say}`); };

/** A page on a canvas of one board, and what a person's hand does there. */
async function onPage(work) {
  const dir = await fresh(); await writeFile(join(dir, "A.dc.html"), board()); await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "一张", boards: { "A.dc.html": { x: 0, y: 0, w: 600, h: 300, title: "甲" } }, order: ["A.dc.html"], pages: [], notes: {} }));
  let service = await serve(await Folder.open(dir)); const made = await Chrome.start();
  try {
    await made.page({ width: 1200, height: 800 }, async page => {
      await page.open(service.url); await page.run("window.canvasReady"); await page.run("void (window.first = true)");
      const at = tag => page.run(`(() => { const frame = document.querySelector(".board iframe"), box = frame.getBoundingClientRect(), z = box.width / parseFloat(frame.style.width), el = frame.contentDocument.querySelector("${tag}").getBoundingClientRect(); return [box.x + (el.x + 12) * z, box.y + (el.y + el.height / 2) * z]; })()`);
      const mouse = (type, [x, y], count) => page.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: count });
      await work({
        page, dir, same: () => page.run("window.first === true"),
        click: async (tag, times = 1) => { const spot = await at(tag); await mouse("mouseMoved", spot, 0); for (let n = 1; n <= times; n++) { await mouse("mousePressed", spot, n); await mouse("mouseReleased", spot, n); } await pause(200); },
        type: text => page.send("Input.insertText", { text }),
        key: async (key, more = {}) => { for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code: key, ...more }); await pause(150); },
        /** Another run of the service at the same address, as when a newer program has taken over; waits till the page has found it. */
        again: async () => { const { port } = service; await service.close(); await till(() => page.run(`document.body.innerText.includes("服务停了")`), "the page to miss its service"); service = await serve(await Folder.open(dir), { port }); await till(() => page.run(`document.body.innerText.includes("又连上了") || !window.first`), "the page to find it again"); },
      });
      assert.deepEqual(page.trouble.filter(say => !/ERR_|Failed to load/.test(say)), []);
    });
  } finally { await made.close(); await service.close(); }
}

test("a page whose service was started again takes itself anew, but never from under what is being written", { skip: chrome ? false : "no Chrome on this machine", timeout: 120_000 }, async t => {
  await t.test("words not sent yet", () => onPage(async ({ page, dir, same, click, type, key, again }) => {
    const box = () => page.run(`document.querySelector(".say textarea")?.value ?? null`);
    await key("c", { code: "KeyC", windowsVirtualKeyCode: 67 }); await click("p"); await type("这里的金额写错了，应该是"); assert.equal(await box(), "这里的金额写错了，应该是");
    await again(); await pause(1500); assert.ok(await same()); assert.equal(await box(), "这里的金额写错了，应该是");
    // Shut without sending, they are kept, and so is the page.
    await key("Escape", { windowsVirtualKeyCode: 27 }); assert.equal(await box(), null); await pause(1000); assert.ok(await same());
    await key("c", { code: "KeyC", windowsVirtualKeyCode: 67 }); await click("p"); assert.equal(await box(), "这里的金额写错了，应该是");
    await type(" 15"); await key("Enter", { windowsVirtualKeyCode: 13, text: "\r" });
    await till(async () => !await same(), "the page to be taken anew once they are sent");
    assert.match(await readFile(join(dir, ".canvas/comments.json"), "utf8"), /这里的金额写错了，应该是 15/);
  }));
  await t.test("words on a board", () => onPage(async ({ page, dir, same, click, type, key, again }) => {
    await click("h1", 2); await key("a", { code: "KeyA", modifiers: process.platform === "darwin" ? 4 : 2, windowsVirtualKeyCode: 65, commands: ["selectAll"] }); await type("退款到");
    await again(); await pause(1500); assert.ok(await same()); await type("哪了");
    await key("Escape", { windowsVirtualKeyCode: 27 });
    await till(async () => !await same(), "the page to be taken anew once it is written"); await page.run("window.canvasReady");
    assert.match(await readFile(join(dir, "A.dc.html"), "utf8"), />退款到哪了<\/h1>/);
  }));
  await t.test("nothing in hand: at once, and where it stood", () => onPage(async ({ page, same, again }) => {
    const stood = () => page.run(`(() => { const { x, y, width } = document.querySelector(".board iframe").getBoundingClientRect(); return [x, y, width].map(Math.round).join(); })()`);
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 90, deltaY: 70 }); await pause(300); const was = await stood();
    await again(); await till(async () => !await same() && await page.run("window.canvasReady.then(() => true)"), "the page to be taken anew"); assert.equal(await stood(), was);
  }));
});
