/**
 * Runs the built client against the stand-in service and takes pictures: sign-in, a refused token, the shell, offline, opened again.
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
  private constructor(private readonly socket: WebSocket, readonly process: ChildProcess) {
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data));
      if (message.id) this.answers.get(message.id)?.(message);
      else if (message.method === "Log.entryAdded") this.problems.push(message.params.entry.text);
      else if (message.method === "Runtime.exceptionThrown") this.problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    };
  }
  static async open(data: string): Promise<Page> {
    const child = spawn(electron, [app, `--user-data-dir=${data}`, "--use-mock-keychain", "--remote-debugging-port=0"], { stdio: ["ignore", "ignore", "pipe"] });
    const port = await new Promise<string>((done, failed) => {
      let text = "";
      child.stderr!.on("data", chunk => { text += chunk; const found = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(text); if (found) done(found[1]!); });
      child.once("exit", code => failed(new Error(`the client ended (${code}): ${text}`)));
    });
    for (let tries = 0; ; tries += 1) {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json() as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
      const found = pages.find(item => item.type === "page" && item.url.startsWith("evoloop-desktop:"));
      if (found) {
        const socket = new WebSocket(found.webSocketDebuggerUrl);
        await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
        const page = new Page(socket, child);
        await page.call("Runtime.enable"); await page.call("Log.enable");
        return page;
      }
      if (tries > 100) throw new Error("no page appeared");
      await wait(50);
    }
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
  problems.push(...page.problems);
  console.log("what the page can reach:", await page.read(`(async () => JSON.stringify({ bridge: Object.keys(window.evoloop), require: typeof require, process: typeof process, fetch: await fetch(${JSON.stringify(`${service.origin}/api/session`)}).then(() => "allowed", () => "refused") }))()`));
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
