// A headless Chrome of this program's own for pictures, PDFs and checks: a fresh profile in the temporary folder, every address outside this machine led
// to a dead end except Google's fonts, ended when the work is done. Never the owner's browser or profile.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { homedir, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { CanvasError } from "../service/folder.mjs";

export function findChrome(env = process.env) {
  const some = [env.CANVAS_CHROME, env.CHROME_PATH];
  if (platform() === "darwin") for (const base of ["/Applications", join(homedir(), "Applications")]) some.push(`${base}/Google Chrome.app/Contents/MacOS/Google Chrome`, `${base}/Chromium.app/Contents/MacOS/Chromium`, `${base}/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`);
  else for (const dir of (env.PATH ?? "").split(":").filter(Boolean)) for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]) some.push(join(dir, name));
  return some.find(path => path && existsSync(path)) ?? null;
}

/** Where each thread of a process sleeps, so many of a name at a place; Linux tells, elsewhere nothing. @param {number} pid */
async function waitingOn(pid) {
  const read = (/** @type {string} */ path) => readFile(path, "utf8").then(text => text.trim(), () => "?"), of = `/proc/${pid}/task`;
  const each = await Promise.all((await readdir(of).catch(() => [])).map(async thread => `${await read(`${of}/${thread}/comm`)} ${await read(`${of}/${thread}/wchan`)}`));
  return [...new Set(each)].map(one => `${one} ×${each.filter(other => other === one).length}`).join("，");
}

/** Spoken to through two pipes, not through a port: no other program can listen in, and Chrome ends when this program does, however that ended. */
class Line {
  /** @param {import("node:child_process").ChildProcess} child */
  constructor(child) {
    this.out = /** @type {import("node:stream").Writable} */ (child.stdio[3]); this.next = 0; this.over = false;
    /** @type {Map<number, { done: (value: any) => void, failed: (error: Error) => void }>} */ this.waiting = new Map();
    /** @type {Set<(message: any) => void>} */ this.ears = new Set();
    const from = /** @type {import("node:stream").Readable} */ (child.stdio[4]);
    let said = /** @type {Buffer[]} */ ([]);
    from.on("data", (/** @type {Buffer} */ part) => {
      for (let at = part.indexOf(0); at >= 0; at = part.indexOf(0)) { said.push(part.subarray(0, at)); this.heard(JSON.parse(Buffer.concat(said).toString("utf8"))); said = []; part = part.subarray(at + 1); }
      if (part.length) said.push(part);
    });
    const end = () => { this.over = true; for (const one of this.waiting.values()) one.failed(new Error("Chrome 关了")); this.waiting.clear(); };
    this.out.on("error", end); from.on("error", end); from.on("close", end); child.once("exit", end);
  }
  /** @param {any} message */
  heard(message) {
    const one = message.id && this.waiting.get(message.id);
    if (!one) { for (const ear of this.ears) ear(message); return; }
    this.waiting.delete(message.id);
    if (message.error) one.failed(new Error(message.error.message)); else one.done(message.result);
  }
  /** @param {string} method @param {object} [params] @param {string} [sessionId] @returns {Promise<any>} */
  send(method, params = {}, sessionId) {
    if (this.over) return Promise.reject(new Error("Chrome 关了"));
    // Made here, not when the time is up: by then nobody knows any more who asked.
    const id = ++this.next, what = /** @type {any} */ (params), silent = new Error(`这一块一直没有画完，三十秒了（没有回话的是 ${[method, what.type, what.url?.split("?")[0], what.expression?.slice(0, 80).replace(/\s+/g, " ")].filter(Boolean).join(" ")}）`);
    return new Promise((done, failed) => {
      // A board whose script never comes to an end is not waited for.
      const late = setTimeout(() => { this.waiting.delete(id); failed(silent); }, 30_000);
      this.waiting.set(id, { done: value => { clearTimeout(late); done(value); }, failed: error => { clearTimeout(late); failed(error); } });
      this.out.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }
}

export class Chrome {
  static async start(env = process.env) {
    const program = findChrome(env);
    if (!program) throw new CanvasError("这台机器上没有 Chrome、Chromium 或 Edge；装一个，或用 CANVAS_CHROME 指定它在哪", "NO_CHROME");
    const home = await mkdtemp(join(tmpdir(), "canvas-chrome-"));
    const child = spawn(program, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${home}`, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-sync", "--disable-extensions", "--disable-component-update",
      "--password-store=basic", "--use-mock-keychain", "--hide-scrollbars", "--mute-audio", "--force-color-profile=srgb", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost , EXCLUDE fonts.googleapis.com , EXCLUDE fonts.gstatic.com",
      ...env.CANVAS_NO_SANDBOX ? ["--no-sandbox"] : [], "about:blank"], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    // The last of what it says for itself: what there is to go by where it does not come up. Read all along, or it would stand still on a full pipe.
    let said = "";
    child.stderr?.setEncoding("utf8").on("data", part => { said = (said + part).slice(-20_000); }).on("error", () => undefined);
    const gone = new Promise(done => { child.once("exit", done); child.once("error", done); });
    // Asked to go, and made to when it takes its time: the profile is a throw-away one.
    const end = async () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) { void line.send("Browser.close").catch(() => undefined); await Promise.race([gone, new Promise(done => setTimeout(done, 500))]); if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await gone; } }
      // What it started may hold this open after it has gone.
      child.stderr?.destroy();
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => undefined);
    };
    const line = new Line(child);
    try { await Promise.race([line.send("Browser.getVersion"), gone.then(code => { throw new Error(String(code)); })]); return new Chrome(line, end); }
    catch (error) {
      // Still there and silent, or gone: said with what can be told of it, for it may not happen again where somebody looks. Its pipes close before it is
      // heard to have ended: a moment for that, and all of this before `end`, which ends it itself.
      const moment = () => new Promise(done => setTimeout(done, 300).unref());
      await Promise.race([gone, moment()]);
      const left = child.signalCode ?? child.exitCode, threads = left === null && child.pid ? await waitingOn(child.pid) : "";
      // The last of its words may still be on the way.
      if (child.stderr && !child.stderr.closed) await Promise.race([new Promise(done => child.stderr?.once("close", done)), moment()]);
      await end();
      // Where it broke, it says why first and a long stack after it.
      const lines = said.trim().split("\n"), words = [...new Set([...lines.filter(line => /FATAL|Check failed/.test(line)).slice(0, 3), ...lines.slice(-12)])].join("\n");
      throw new CanvasError([`Chrome 起不来（${/** @type {Error} */ (error).message}）`, left !== null && `它退出了：${left}`, threads && `它的线程停在：${threads}`, words && `Chrome 自己说的：\n${words}`].filter(Boolean).join("\n"), "NO_CHROME");
    }
  }
  /** @param {Line} line @param {() => Promise<void>} end */
  constructor(line, end) { this.line = line; this.end_ = end; }
  get over() { return this.line.over; }
  /** A page of this size, for as long as `work` takes. @template T @param {{ width: number, height: number, scale?: number, dark?: boolean }} size @param {(page: Page) => Promise<T>} work @returns {Promise<T>} */
  async page(size, work) {
    const { targetId } = await this.line.send("Target.createTarget", { url: "about:blank" });
    try {
      const { sessionId } = await this.line.send("Target.attachToTarget", { targetId, flatten: true });
      const page = new Page(this.line, sessionId);
      await page.begin(size);
      return await work(page);
    } finally { await this.line.send("Target.closeTarget", { targetId }).catch(() => undefined); }
  }
  async close() { await this.line.send("Browser.close").catch(() => undefined); await this.end_(); }
}

export class Page {
  /** @param {Line} line @param {string} session */
  constructor(line, session) {
    this.line = line; this.session = session; this.loaded = false;
    /** @type {string[]} */ this.trouble = [];
    /** @type {Set<string>} */ this.busy = new Set(); this.quiet = Date.now();
    line.ears.add(message => {
      if (message.sessionId !== this.session) return;
      const { method, params } = message;
      if (method === "Page.loadEventFired") this.loaded = true;
      else if (method === "Runtime.exceptionThrown") this.trouble.push((params.exceptionDetails.exception?.description ?? params.exceptionDetails.text ?? "").split("\n")[0]);
      else if (method === "Log.entryAdded" && params.entry.level === "error") this.trouble.push(`${params.entry.text}${params.entry.url ? `（${params.entry.url.replace(/^https?:\/\/[^/]+/, "")}）` : ""}`);
      // A line kept open for news never comes to an end: it is not waited for.
      else if (method === "Network.requestWillBeSent" && params.type !== "EventSource") { this.busy.add(params.requestId); this.quiet = Date.now(); }
      else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") { this.busy.delete(params.requestId); this.quiet = Date.now(); }
    });
  }
  /** @param {string} method @param {object} [params] */
  send(method, params) { return this.line.send(method, params, this.session); }
  /** @param {{ width: number, height: number, scale?: number, dark?: boolean }} size */
  async begin({ width, height, scale = 1, dark }) {
    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"].map(method => this.send(method)));
    await this.send("Emulation.setDeviceMetricsOverride", { width: Math.round(width), height: Math.round(height), deviceScaleFactor: scale, mobile: false });
    await this.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
  }
  /** Until it has loaded, its fonts are there and the network has been still for a moment. @param {string} url */
  async open(url, most = 15_000) {
    this.loaded = false;
    await this.send("Page.navigate", { url });
    const late = Date.now() + most;
    while (Date.now() < late && (!this.loaded || this.busy.size > 0 && Date.now() - this.quiet < 4000 || Date.now() - this.quiet < 60)) await new Promise(done => setTimeout(done, 20));
    await this.run("document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))").catch(() => undefined);
  }
  /** @param {string} expression @returns {Promise<any>} */
  async run(expression) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error((exceptionDetails.exception?.description ?? exceptionDetails.text).split("\n")[0]);
    return result.value;
  }
  /** @param {{ clip?: { x: number, y: number, width: number, height: number }, type?: "png" | "jpeg" | "webp", quality?: number, clear?: boolean }} [options] */
  async shot({ clip, type = "png", quality, clear } = {}) {
    if (clear) await this.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    const { data } = await this.send("Page.captureScreenshot", { format: type, ...quality ? { quality } : {}, captureBeyondViewport: true, ...clip ? { clip: { ...clip, scale: 1 } } : {} });
    return Buffer.from(data, "base64");
  }
  /** One sheet of exactly this size, or as many as the content needs on paper. @param {{ width: number, height: number, flow?: boolean }} size in px */
  async pdf({ width, height, flow }) {
    const { data } = await this.send("Page.printToPDF", { printBackground: true, preferCSSPageSize: false, paperWidth: width / 96, paperHeight: height / 96, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0, ...flow ? {} : { pageRanges: "1" } });
    return Buffer.from(data, "base64");
  }
}
