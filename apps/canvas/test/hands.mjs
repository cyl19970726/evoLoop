// A person's hands on the page in a real browser: the mouse, the keyboard, and what is seen after.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Chrome, findChrome } from "../src/picture/chrome.mjs";
import { Folder } from "../src/service/folder.mjs";
import { serve } from "../src/service/server.mjs";
import { board, fresh } from "./kit.mjs";

export const chrome = findChrome();
if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
export const pause = ms => new Promise(done => setTimeout(done, ms));
/** @param {() => Promise<any>} what @param {string | (() => Promise<string>)} say what is waited for, or how it stands when it did not come */
export const till = async (what, say, most = 12_000) => { for (const late = Date.now() + most; Date.now() < late; await pause(60)) { const got = await what().catch(() => null); if (got) return got; } assert.fail(`waited for: ${typeof say === "function" ? await say() : say}`); };

/** A key goes to the frame that has the focus. When it closes that very frame (Esc while a board is shown), Chrome never answers for the key let go: its frame is no more. So: answered, or the frame gone. */
export async function given(page, method, params) {
  const framed = await page.run(`(window.keyed = document.activeElement)?.localName === "iframe"`), sent = page.send(method, params);
  if (!framed) return sent;
  let over = false; const answered = sent.finally(() => { over = true; });
  await Promise.race([answered, (async () => { while (!over && await page.run("window.keyed.isConnected")) await pause(20); })()]);
}

/** A page on a canvas, of one board unless told otherwise, and what a person's hand does there. */
export async function onPage(work, { files = { "A.dc.html": board() }, index = { boards: { "A.dc.html": { x: 0, y: 0, w: 600, h: 300, title: "甲" } }, notes: {} }, size = { width: 1200, height: 800 } } = {}) {
  const dir = await fresh(); for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "一张", pages: [], order: Object.keys(index.boards), ...index }));
  let folder = await Folder.open(dir), service = await serve(folder); const made = await Chrome.start();
  try {
    await made.page(size, async page => {
      await page.open(service.url); await page.run("window.canvasReady"); await page.run("void (window.first = true)");
      const at = (tag, file = "A.dc.html") => page.run(`(() => { const frame = document.querySelector('.board[data-file="${file}"] iframe'), box = frame.getBoundingClientRect(), z = box.width / parseFloat(frame.style.width), el = frame.contentDocument.querySelector("${tag}").getBoundingClientRect(); return [box.x + (el.x + 12) * z, box.y + (el.y + el.height / 2) * z]; })()`);
      const mouse = (type, [x, y], count) => page.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: count });
      const where = (what, nth = 0) => till(() => page.run(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(what)})][${nth}], box = el?.getBoundingClientRect(); return box?.width ? [box.x + box.width / 2, box.y + box.height / 2] : null; })()`), what);
      await work({
        page, dir, folder: () => folder, same: () => page.run("window.first === true"),
        click: async (tag, times = 1, file) => { const spot = Array.isArray(tag) ? tag : await at(tag, file); await mouse("mouseMoved", spot, 0); for (let n = 1; n <= times; n++) { await mouse("mousePressed", spot, n); await mouse("mouseReleased", spot, n); } await pause(200); },
        /** Pressed at one place, let go at another; `half` is done while it is still held. */
        pull: async (from, to, half) => { await mouse("mouseMoved", from, 0); await mouse("mousePressed", from, 1); for (let i = 1; i <= 6; i++) { await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from[0] + (to[0] - from[0]) * i / 6, y: from[1] + (to[1] - from[1]) * i / 6, button: "left", buttons: 1 }); await pause(20); } await half?.(); await mouse("mouseReleased", to, 1); await pause(200); },
        /** A press on something of the page itself. */
        press: async (what, { nth = 0, right = false } = {}) => { const spot = await where(what, nth); await mouse("mouseMoved", spot, 0); for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: spot[0], y: spot[1], button: right ? "right" : "left", buttons: type === "mousePressed" ? right ? 2 : 1 : 0, clickCount: 1 }); await pause(200); },
        /** The same, but the finger stays down till `then` is through. */
        hold: async (what, then) => { const spot = await where(what); await mouse("mouseMoved", spot, 0); await mouse("mousePressed", spot, 1); await then(); await mouse("mouseReleased", spot, 1); await pause(200); },
        text: what => page.run(`document.querySelector(${JSON.stringify(what)})?.innerText ?? null`), many: what => page.run(`document.querySelectorAll(${JSON.stringify(what)}).length`),
        /** Words, once there is something to write in: a box that is still opening would lose them. */
        type: async text => { await till(() => page.run(`(() => { const on = document.activeElement, el = on?.localName === "iframe" ? on.contentDocument?.activeElement : on; return !!el && (el.isContentEditable || /^(input|textarea)$/.test(el.localName)); })()`), "something to write in"); await page.send("Input.insertText", { text }); },
        key: async (key, more = {}) => { for (const type of ["keyDown", "keyUp"]) await given(page, "Input.dispatchKeyEvent", { type, key, code: key, ...more }); await pause(150); },
        /** The wall has come to rest, however long this machine takes for the way there. */
        rest: async () => { await pause(250); let was = "", same = 0; await till(async () => { const now = await page.run(`JSON.stringify(document.querySelector(".world").getBoundingClientRect())`); same = now === was ? same + 1 : 0; was = now; return same > 3; }, "the wall to come to rest"); },
        /** The page is gone at once, nobody has asked it, and the canvas is opened in another. */
        lose: async () => {
          const url = await page.run("location.href"), { targetInfo } = await page.send("Target.getTargetInfo"), next = await made.line.send("Target.createTarget", { url: "about:blank" }), { sessionId } = await made.line.send("Target.attachToTarget", { targetId: next.targetId, flatten: true });
          await made.line.send("Target.closeTarget", { targetId: targetInfo.targetId }); page.session = sessionId; page.busy.clear(); await page.begin(size); await page.open(url); await page.run("window.canvasReady");
        },
        /** Another run of the service at the same address, as when a newer program has taken over; waits till the page has found it. */
        again: async () => { const { port } = service; await service.close(); await till(() => page.run(`document.body.innerText.includes("画布关了")`), "the page to miss its service"); folder = await Folder.open(dir); service = await serve(folder, { port }); await till(() => page.run(`document.body.innerText.includes("又连上了") || !window.first`), "the page to find it again"); },
      });
      assert.deepEqual(page.trouble.filter(say => !/ERR_|Failed to load/.test(say)), []);
    });
  } finally { await made.close(); await service.close(); }
}
