// The page in a real browser, used as a person does: with the mouse and the keyboard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chrome, onPage, pause, till } from "./hands.mjs";

test("a page whose service was started again takes itself anew, but never from under what is being written", { skip: chrome ? false : "no Chrome on this machine", timeout: 120_000, concurrency: 3 }, t => Promise.all([
  t.test("words not sent yet", () => onPage(async ({ page, dir, same, click, type, key, again }) => {
    const box = () => page.run(`document.querySelector(".say textarea")?.value ?? null`);
    await key("c", { code: "KeyC", windowsVirtualKeyCode: 67 }); await click("p"); await type("这里的金额写错了，应该是"); assert.equal(await box(), "这里的金额写错了，应该是");
    await again(); await pause(1500); assert.ok(await same()); assert.equal(await box(), "这里的金额写错了，应该是");
    // Shut without sending, they are kept, and so is the page.
    await key("Escape", { windowsVirtualKeyCode: 27 }); assert.equal(await box(), null); await pause(1000); assert.ok(await same());
    await key("c", { code: "KeyC", windowsVirtualKeyCode: 67 }); await click("p"); assert.equal(await box(), "这里的金额写错了，应该是");
    await type(" 15"); await key("Enter", { windowsVirtualKeyCode: 13, text: "\r" });
    await till(async () => !await same(), "the page to be taken anew once they are sent");
    assert.match(await readFile(join(dir, ".canvas/comments.json"), "utf8"), /这里的金额写错了，应该是 15/);
  })),
  t.test("words on a board", () => onPage(async ({ page, dir, same, click, type, key, again }) => {
    await click("h1", 2); await key("a", { code: "KeyA", modifiers: process.platform === "darwin" ? 4 : 2, windowsVirtualKeyCode: 65, commands: ["selectAll"] }); await type("退款到");
    await again(); await pause(1500); assert.ok(await same()); await type("哪了");
    await key("Escape", { windowsVirtualKeyCode: 27 });
    await till(async () => !await same(), "the page to be taken anew once it is written"); await page.run("window.canvasReady");
    assert.match(await readFile(join(dir, "A.dc.html"), "utf8"), />退款到哪了<\/h1>/);
  })),
  t.test("nothing in hand: at once, and where it stood", () => onPage(async ({ page, same, again }) => {
    const stood = () => page.run(`(() => { const { x, y, width } = document.querySelector(".board iframe").getBoundingClientRect(); return [x, y, width].map(Math.round).join(); })()`);
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 90, deltaY: 70 }); await pause(300); const was = await stood();
    await again(); await till(async () => !await same() && await page.run("window.canvasReady.then(() => true)"), "the page to be taken anew"); assert.equal(await stood(), was);
  })),
]));
