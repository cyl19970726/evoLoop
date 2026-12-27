/** The built client as a script sees it: started with its own data directory and a pretend keychain, driven over Chromium's debugging port. */
import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const electron = createRequire(import.meta.url)("electron") as unknown as string;
export const app = fileURLToPath(new URL("..", import.meta.url));
/** What is tried: the packaged application when EVOLOOP_DESKTOP_APP names one (made with --measure), else dist/ in the Electron of node_modules. */
const packaged = process.env.EVOLOOP_DESKTOP_APP, program = packaged ? `${packaged}/Contents/MacOS/evoLoop Desktop` : electron;
export const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

/** The page of one running client, over the debugging port Chromium offers. */
export class Page {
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
  static async open(data: string, more: string[] = []): Promise<Page> {
    const child = spawn(program, [...packaged ? [] : [app], `--user-data-dir=${data}`, "--use-mock-keychain", "--remote-debugging-port=0", "--inspect=0", ...more], { stdio: ["ignore", "ignore", "pipe"] });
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
  /** Runs a line in the main process, with `electron` at hand, and gives back its value. */
  async inMain<T>(expression: string): Promise<T> {
    const socket = new WebSocket(this.main);
    await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
    const answered = new Promise<{ result: { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } } }>(done => { socket.onmessage = ({ data }) => done(JSON.parse(String(data))); });
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `(async electron => (${expression}))(process.mainModule.require("electron"))`, awaitPromise: true, returnByValue: true } }));
    const { result } = await answered; socket.close();
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  }
  /** Closes the window as the red button does. The page's own `window.close()` is something else: it ends the page. */
  closeWindow(): Promise<void> { return this.inMain("electron.BrowserWindow.getAllWindows()[0].close()"); }
  call(method: string, params: object = {}): Promise<any> {
    const id = this.next += 1;
    return new Promise((done, failed) => { this.answers.set(id, message => { this.answers.delete(id); if (message.error) failed(new Error(message.error.message)); else done(message.result); });
      this.socket.send(JSON.stringify({ id, method, params })); });
  }
  async read<T>(expression: string): Promise<T> { return (await this.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value as T; }
  async until(text: string, every = 50, within = "body"): Promise<void> {
    for (let tries = 0; !await this.read<boolean>(`[...document.querySelectorAll(${JSON.stringify(within)})].some(part => part.innerText.includes(${JSON.stringify(text)}))`); tries += 1) {
      if (tries * every > 15_000) throw new Error(`never saw "${text}"; the page ends with: ${await this.read("document.body.innerText.slice(-400)")}`);
      await wait(every);
    }
  }
  async type(selector: string, text: string): Promise<void> {
    await this.read(`(() => { const box = document.querySelector(${JSON.stringify(selector)}); box.focus(); box.select(); })()`);
    await this.call("Input.insertText", { text });
  }
  async press(name: string): Promise<void> {
    const at = await this.read<{ x: number; y: number } | undefined>(`(() => { const box = [...document.querySelectorAll("button, [role=menuitem]")].find(item => item.innerText.trim().startsWith(${JSON.stringify(name)}) || item.getAttribute("aria-label") === ${JSON.stringify(name)})?.getBoundingClientRect(); return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    if (!at) throw new Error(`there is no button "${name}"`);
    for (const type of ["mousePressed", "mouseReleased"]) await this.call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
  }
  async picture(file: string): Promise<void> { await wait(250); writeFileSync(file, Buffer.from((await this.call("Page.captureScreenshot", { format: "png" })).data, "base64")); console.log(file); }
  async close(): Promise<void> { if (this.process.exitCode !== null || this.process.signalCode !== null) return; const ended = new Promise(done => this.process.once("exit", done)); this.process.kill(); await ended; }
}
