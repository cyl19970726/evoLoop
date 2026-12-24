/**
 * The preview in the built client, for trying with a real pointer: the native view over the frame, the still that stands in for it, and picking an
 * element of a page that tries to get in the way. Synthetic input cannot show this, so the script sets the scene and then only watches.
 *   npm run build --workspace @evoloop/desktop && node --import tsx apps/desktop/scripts/preview-try.ts [seconds] [recording.mov]
 * With a file named, the script itself puts the still in place and takes it away a few times while the rectangle the window stands in is
 * recorded (needs the system's leave to record the screen; what lies over the window is recorded with it).
 * Prints where the window stands, then a line for every change: what is picked, how often the page under the
 * view was pressed. Its own data directory, a pretend keychain and a stand-in service: nothing of an installed client is touched.
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeService, projectId, uuid } from "../test/fixture/service";
import { accept } from "../test/fixture/websocket";
import { Page, wait } from "./page";

const seconds = Number(process.argv[2] ?? 120), recording = process.argv[3];

// ---- A development server with a page that changes what scripts would ask it, and counts what presses reach it ----

let presses = 0;
const dev = createServer((request, response) => {
  if (request.url === "/pressed") { presses += 1; response.writeHead(204); response.end(); return; }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><meta charset="utf-8"><title>登录</title>
<style>body{margin:0;font-family:sans-serif;min-height:100vh;display:flex;flex-direction:column;justify-content:flex-end;padding:24px;box-sizing:border-box;background:#f4f5f7}
h1{margin:0 0 auto}input{height:44px;margin-bottom:12px;font-size:16px}button.primary{height:44px;background:#2c4068;color:#fff;border:0;border-radius:8px;font-size:16px}</style>
<h1>登录</h1><form class="login" onsubmit="return false"><input placeholder="手机号" style="width:100%;box-sizing:border-box"><button class="primary" style="width:100%">登录</button></form>
<script>
  addEventListener("pointerdown", () => fetch("/pressed"), true);
  // What a script of the page's own world would be fooled by.
  Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 1, height: 1 });
  Object.defineProperty(HTMLElement.prototype, "innerText", { get: () => "假的" });
  Array.from = () => ["假的"];
</script>`);
});
await new Promise<void>(done => dev.listen(0, "127.0.0.1", done));
const port = (dev.address() as { port: number }).port;

// ---- The stand-in service: one session of one's own with that server among its processes ----

const sessionId = uuid(800), at = new Date().toISOString();
const session = { projectId, id: uuid(801), seatId: uuid(802), sessionId, sessionKey: `owned:${sessionId}`, title: "登录页修一下", mode: "branch_new",
  repository: { id: uuid(803), name: "示例仓库" }, branch: "fix/login-mobile", model: { model: "fixture", name: "示例模型", runtime: "codex" }, state: "open", problem: null,
  firstMessage: null, activity: "idle", waitingYou: false, changes: { files: 0, added: 0, removed: 0 }, pullRequest: null, createdAt: at, lastAt: at, version: 1 };
const service = await fakeService();
service.routes = (method, path) => {
  if (method !== "GET") return null;
  const found: Record<string, unknown> = {
    "/own-sessions": [session], "/own-sessions/options": { allowed: true, reason: null, repositories: [], models: [], terminal: false },
    [`/sessions/${sessionId}/scene/processes`]: { commands: [], services: [{ pid: 1, name: "开发服务", port, since: at, by: "session" }], unavailable: null, asOf: at, check: null },
    [`/sessions/${sessionId}/terminals`]: { items: [], allowed: false, reason: "这里不开终端。" },
  };
  return path in found ? { status: 200, body: found[path] } : null;
};
service.upgrade = (request, socket) => {
  if (!request.url!.endsWith(`/sessions/${sessionId}/scene/ports/${port}/tunnel`)) return void socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
  const side = accept(request, socket), to = connect(port, "127.0.0.1");
  side.onData(bytes => to.write(bytes));
  side.onClose(() => to.destroy());
  to.on("data", bytes => side.send(bytes));
  to.on("end", () => side.close());
  to.on("error", () => side.close());
};

// ---- The client, as far as the preview ----

const page = await Page.open(mkdtempSync(join(tmpdir(), "evoloop-preview-try-")));
try {
  await page.until("登录 evoLoop");
  await page.type("input:not([type=password])", service.origin);
  await page.type("input[type=password]", "fixture-owner-token");
  await page.press("登录");
  await page.until(session.title);
  const frame = await page.inMain<{ x: number; y: number; width: number; height: number }>(`(() => { const w = electron.BrowserWindow.getAllWindows()[0]; w.setBounds({ x: 40, y: 60, width: 1280, height: 820 }); w.show(); w.setAlwaysOnTop(true); w.moveTop(); w.focus(); return w.getBounds(); })()`);
  await page.press(session.title);
  await page.until("预览");
  await page.press("预览");
  await page.until(`localhost:${port}`, 100).catch(() => undefined);
  await wait(1500);
  console.log(JSON.stringify({ window: frame, port }));
  const state = () => page.read<object>(`(() => ({
    address: document.querySelector("[aria-label=地址]")?.value ?? null,
    picking: document.querySelector("button[aria-pressed=true]")?.innerText.trim() ?? null,
    still: !!document.querySelector("img[alt=定住的画面]"),
    mark: [...document.querySelectorAll("[aria-label=预览画面] span")].map(item => item.innerText)[0] ?? null,
    box: !!document.querySelector("[aria-label=对选中的说一句]"),
    boxHasCursor: document.activeElement?.getAttribute("aria-label") === "对选中的说一句",
    chip: [...document.querySelectorAll("button")].find(item => /移除|去掉|拿掉/.test(item.getAttribute("aria-label") ?? ""))?.parentElement?.innerText ?? null,
  }))()`);
  /** Presses what the selector names, where it stands. */
  const click = async (selector: string) => {
    const where = await page.read<{ x: number; y: number }>(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.call("Input.dispatchMouseEvent", { type, ...where, button: "left", clickCount: 1 });
  };
  const escape = () => page.read(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  if (recording) {
    const film = spawn("screencapture", ["-v", "-V", "16", `-R${frame.x},${frame.y},${frame.width},${frame.height}`, recording], { stdio: "inherit" });
    const filmed = new Promise(done => film.once("exit", done));
    await wait(3000);
    for (let turn = 0; turn < 2; turn += 1) { await click("[aria-label=画面宽度]"); await wait(1200); await escape(); await wait(1200); }
    await click("button[aria-pressed]"); await wait(1500); await click("button[aria-pressed]"); await wait(1500);
    await page.press("结束会话"); await wait(1500); await escape(); await wait(1500);
    await filmed;
  }
  /** Where the view lies and where its frame stands, in the window's own pixels: the two have to agree. */
  const placed = async () => ({
    view: await page.inMain<object>(`electron.BrowserWindow.getAllWindows()[0].contentView.children.filter(item => item.getVisible() && item.webContents?.getURL().startsWith("http://localhost")).map(item => item.getBounds())[0] ?? null`),
    frame: await page.read<object>(`(() => { const e = document.querySelector("[aria-label=预览画面]"), box = e.getBoundingClientRect(); return { x: Math.round(box.x + e.clientLeft), y: Math.round(box.y + e.clientTop), width: e.clientWidth, height: e.clientHeight }; })()`),
  });
  console.log(`placed ${JSON.stringify(await placed())}`);
  let last = "";
  for (const until = Date.now() + seconds * 1000; Date.now() < until; await wait(100)) {
    const now = JSON.stringify({ ...await state(), presses });
    if (now !== last) console.log(`${new Date().toISOString().slice(11, 23)} ${now}`);
    last = now;
  }
  console.log(page.problems.length ? `page problems: ${JSON.stringify(page.problems)}` : "no page problems");
} finally {
  await page.close();
  await service.close();
  dev.closeAllConnections(); dev.close();
}
