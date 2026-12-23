/**
 * Runs the built client against the stand-in service and takes pictures: sign-in, a refused token, the shell, offline, opened again.
 * Also closes the window and opens it again, and ends the page's process, and says how long the content took to be back.
 *   npm run build --workspace @evoloop/desktop && npm run look --workspace @evoloop/desktop -- <directory for the pictures>
 * Its own data directory and a pretend keychain: nothing of an installed client is touched. The window is shown for a few seconds.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeService } from "../test/fixture/service";

const electron = createRequire(import.meta.url)("electron") as unknown as string;
const app = fileURLToPath(new URL("..", import.meta.url));
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

/** The page of one running client, over the debugging port Chromium offers. */
class Page {
  private next = 0;
  private readonly answers = new Map<number, (message: { result?: any; error?: { message: string } }) => void>();
  readonly problems: string[] = [];
  private constructor(private readonly socket: WebSocket, readonly process: ChildProcess, readonly port: string, readonly main: string) {
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data));
      if (message.id) this.answers.get(message.id)?.(message);
      else if (message.method === "Log.entryAdded") this.problems.push(message.params.entry.text);
      else if (message.method === "Runtime.exceptionThrown") this.problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    };
  }
  static async open(data: string): Promise<Page> {
    const child = spawn(electron, [app, `--user-data-dir=${data}`, "--use-mock-keychain", "--remote-debugging-port=0", "--inspect=0"], { stdio: ["ignore", "ignore", "pipe"] });
    const { port, main } = await new Promise<{ port: string; main: string }>((done, failed) => {
      let text = "";
      child.stderr!.on("data", chunk => {
        text += chunk;
        const page = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(text), main = /Debugger listening on (ws:\S+)\s/.exec(text);
        if (page && main) done({ port: page[1]!, main: main[1]! });
      });
      child.once("exit", code => failed(new Error(`the client ended (${code}): ${text}`)));
    });
    return Page.attach(child, port, main);
  }
  static async attach(child: ChildProcess, port: string, main: string): Promise<Page> {
    for (let tries = 0; ; tries += 1) {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json() as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
      const found = pages.find(item => item.type === "page" && item.url.startsWith("evoloop-desktop:"));
      if (found) {
        const socket = new WebSocket(found.webSocketDebuggerUrl);
        await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
        const page = new Page(socket, child, port, main);
        for (const domain of ["Runtime", "Log"]) void page.call(`${domain}.enable`).catch(() => undefined);
        return page;
      }
      if (tries > 100) throw new Error("no page appeared");
      await wait(50);
    }
  }
  /** Closes the window as the red button does. The page's own `window.close()` is something else: it ends the page. */
  async closeWindow(): Promise<void> {
    const socket = new WebSocket(this.main);
    await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
    const answered = new Promise(done => { socket.onmessage = done; });
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `process.mainModule.require("electron").BrowserWindow.getAllWindows()[0].close()` } }));
    await answered; socket.close();
  }
  call(method: string, params: object = {}): Promise<any> {
    const id = this.next += 1;
    return new Promise((done, failed) => { this.answers.set(id, message => { this.answers.delete(id); if (message.error) failed(new Error(message.error.message)); else done(message.result); });
      this.socket.send(JSON.stringify({ id, method, params })); });
  }
  async read<T>(expression: string): Promise<T> { return (await this.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value as T; }
  async until(text: string): Promise<void> {
    for (let tries = 0; !await this.read<boolean>(`document.body.innerText.includes(${JSON.stringify(text)})`); tries += 1) {
      if (tries > 200) throw new Error(`never saw "${text}"; the page says: ${await this.read("document.body.innerText")}`);
      await wait(50);
    }
  }
  async type(selector: string, text: string): Promise<void> {
    await this.read(`(() => { const box = document.querySelector(${JSON.stringify(selector)}); box.focus(); box.select(); })()`);
    await this.call("Input.insertText", { text });
  }
  async press(name: string): Promise<void> {
    const at = await this.read<{ x: number; y: number }>(`(() => { const box = [...document.querySelectorAll("button, [role=menuitem]")].find(item => item.innerText.trim().startsWith(${JSON.stringify(name)})).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await this.call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
  }
  async picture(file: string): Promise<void> { await wait(250); writeFileSync(file, Buffer.from((await this.call("Page.captureScreenshot", { format: "png" })).data, "base64")); console.log(file); }
  async close(): Promise<void> { const ended = new Promise(done => this.process.once("exit", done)); this.process.kill(); await ended; }
}

const out = resolve(process.argv[2] ?? "look"); mkdirSync(out, { recursive: true });
const data = mkdtempSync(join(tmpdir(), "evoloop-look-"));
const service = await fakeService();
const problems: string[] = [];
let page: Page | undefined;
try {
  page = await Page.open(data);
  await page.until("登录 evoLoop");
  await page.type("input:not([type=password])", service.origin);
  await page.type("input[type=password]", "wrong-token");
  await page.press("登录");
  await page.until("令牌不对");
  await page.picture(join(out, "1-令牌不对.png"));
  await page.type("input[type=password]", "fixture-owner-token");
  await page.press("登录");
  await page.until("群助手");
  await page.picture(join(out, "2-侧栏.png"));
  await page.press("示例项目");
  await page.until("连接另一个服务");
  await page.picture(join(out, "3-切换项目.png"));
  await page.read(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await wait(200);
  await page.press("统筹");
  await page.picture(join(out, "4-智能体.png"));

  await page.closeWindow();
  await wait(500);
  const hidden = await page.read<string>("document.visibilityState");
  await page.read(`window.shownAt = null, document.addEventListener("visibilitychange", () => { if (!document.hidden) requestAnimationFrame(() => { window.shownAt = 1; }); })`);
  const second = spawn(electron, [app, `--user-data-dir=${data}`, "--use-mock-keychain"], { stdio: "ignore" });
  await new Promise(done => second.once("exit", done));
  for (let tries = 0; !await page.read("window.shownAt") && tries < 100; tries += 1) await wait(50);
  console.log(`closed: the page is ${hidden}; opened again: ${await page.read("document.visibilityState")}, still at ${JSON.stringify(await page.read<string>("document.querySelector('main').innerText.split('\\n')[0]"))}`);
  problems.push(...page.problems);
  console.log("what the page can reach:", await page.read(`(async () => JSON.stringify({ bridge: Object.keys(window.evoloop), require: typeof require, process: typeof process, fetch: await fetch(${JSON.stringify(`${service.origin}/api/session`)}).then(() => "allowed", () => "refused") }))()`));

  const { process: client, port, main } = page;
  await page.read("window.fromBefore = true");
  const lost = Date.now();
  void page.call("Page.crash").catch(() => undefined);
  for (;;) {
    // The old page still answers for a moment, and a page being replaced may not answer at all.
    page = await Page.attach(client, port, main);
    const fresh = await Promise.race([page.read<boolean>(`!window.fromBefore && document.body.innerText.includes("群助手")`).catch(() => false), wait(200).then(() => false)]);
    if (fresh) break;
    if (Date.now() - lost > 15_000) throw new Error("no new page after the old one's process ended");
    await wait(20);
  }
  console.log(`the page's process ended: a new page had the content after ${Date.now() - lost} ms`);
  await page.close();

  await service.close();
  page = await Page.open(data);
  await page.until("群助手"); await page.until("正在重新连接"); await page.until("离线，内容截至");
  await page.picture(join(out, "5-断网打开.png"));
  problems.push(...page.problems);
} finally {
  await page?.close(); await service.close().catch(() => undefined);
  rmSync(data, { recursive: true, force: true });
}
console.log(problems.length ? `problems on the page:\n${problems.join("\n")}` : "no errors on the page");
