import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { PAGE_CSP, PAGE_LIMITS, pageProblems, withTheme } from "@evoloop/contracts/published-pages";

/** Files a page may bundle. Anything else (and anything outside the page's own directory) is reported as missing, never read. */
const mime: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff" };
const assetLimit = 1024 * 1024;

export interface PreparedPage { html: string; bundled: number; missing: string[]; problems: string[] }
/**
 * Reads the page and bundles its local images (and fonts): `src="./a.png"` and `url(a.png)` become `data:` addresses so the stored page stands
 * alone. A path has to stay inside the page's own directory (subfolders are fine, `..` out of it is not); an absolute path is
 * allowed only when it is under that directory. http(s), `data:` and `#` references are left alone (the server and the preview report external ones).
 */
export async function preparePage(file: string): Promise<PreparedPage> {
  const path = resolve(file), base = dirname(path);
  let html = await readFile(path, "utf8");
  const missing: string[] = [];
  let bundled = 0;
  const cache = new Map<string, string | null>();
  const load = async (ref: string): Promise<string | null> => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null;
    const clean = ref.split(/[?#]/)[0]!;
    const target = isAbsolute(clean) ? clean : resolve(base, clean);
    if (!(target + "/").startsWith(base + "/")) { missing.push(`${ref}（在页面所在目录之外，不打包）`); return null; }
    if (cache.has(target)) return cache.get(target)!;
    const type = mime[extname(target).toLowerCase()];
    let out: string | null = null;
    if (!type) missing.push(`${ref}（不是可打包的图片或字体类型）`);
    else try {
      const s = await stat(target);
      if (!s.isFile() || s.size > assetLimit) missing.push(`${ref}（不是文件，或超过 ${assetLimit} 字节）`);
      else { out = `data:${type};base64,${(await readFile(target)).toString("base64")}`; bundled++; }
    } catch { missing.push(`${ref}（找不到文件）`); }
    cache.set(target, out);
    return out;
  };
  const replacements: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
    [/(\bsrc\s*=\s*)(["'])([^"']+)\2/gi, m => m[3]!], [/(\bposter\s*=\s*)(["'])([^"']+)\2/gi, m => m[3]!],
    [/(url\(\s*)(["']?)([^"')]+)\2(\s*\))/gi, m => m[3]!],
  ];
  for (const [pattern, refOf] of replacements) {
    const found = [...html.matchAll(pattern)];
    for (const m of found) { await load(refOf(m)); }
    html = html.replace(pattern, (whole, ...parts) => {
      const m = [whole, ...parts] as unknown as RegExpMatchArray;
      const target = (() => { const ref = refOf(m); const clean = ref.split(/[?#]/)[0]!; return isAbsolute(clean) ? clean : resolve(base, clean); })();
      const data = cache.get(target);
      return data ? whole.replace(refOf(m), data) : whole;
    });
  }
  return { html, bundled, missing: [...new Set(missing)], problems: pageProblems(html) };
}

export interface PreviewResult {
  screenshot: string | null; width: number; theme: "light" | "dark"; contentHeight: number;
  console: Array<{ level: string; text: string }>; missingImages: string[]; bundled: number; unbundled: string[]; problems: string[];
}
const chromePath = (env: Record<string, string | undefined>) => env.EVOLOOP_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** One round trip of the DevTools protocol over the global WebSocket (Node 22+). */
class Cdp {
  private id = 0;
  private readonly waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  readonly events: Array<{ method: string; params: any }> = [];
  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", e => {
      const m = JSON.parse(String(e.data));
      if (m.id) { const w = this.waiting.get(m.id); this.waiting.delete(m.id); if (w) m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); }
      else this.events.push({ method: m.method, params: m.params });
    });
  }
  static async connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((ok, bad) => { ws.addEventListener("open", () => ok()); ws.addEventListener("error", () => bad(new Error("DevTools connection failed"))); });
    return new Cdp(ws);
  }
  send(method: string, params: object = {}): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  close() { try { this.ws.close(); } catch { /* already closed */ } }
}

export async function previewPage(prepared: PreparedPage, options: { out?: string; width: number; theme: "light" | "dark"; env: Record<string, string | undefined> }): Promise<PreviewResult> {
  const dir = await mkdtemp(join(tmpdir(), "evoloop-preview-"));
  // The preview applies the policy a <meta> can carry, so network and external loads fail here as they will when published.
  const csp = `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP.join("; ")}">`;
  const withPolicy = withTheme(prepared.html).replace(/<head[^>]*>/i, m => m + csp);
  const doc = /<head/i.test(withTheme(prepared.html)) ? withPolicy : csp + withTheme(prepared.html);
  const htmlPath = join(dir, "page.html");
  await writeFile(htmlPath, doc);
  const child = spawn(chromePath(options.env), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "profile")}`, "--no-first-run", "--no-default-browser-check",
    "--disable-gpu", "--hide-scrollbars", "--mute-audio", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const endpoint = await new Promise<string>((ok, bad) => {
      let buffer = "";
      const timer = setTimeout(() => bad(new Error("Chrome 没有在 15 秒内启动（用 EVOLOOP_CHROME 指定 Chrome 可执行文件）")), 15_000);
      child.stderr!.on("data", chunk => {
        buffer += chunk.toString();
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
        if (m) { clearTimeout(timer); ok(m[1]!); }
      });
      child.on("error", e => { clearTimeout(timer); bad(new Error(`无法启动 Chrome：${e.message}（用 EVOLOOP_CHROME 指定可执行文件）`)); });
      child.on("exit", code => { clearTimeout(timer); bad(new Error(`Chrome 提前退出（${code}）`)); });
    });
    const port = new URL(endpoint).port;
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    const page = targets.find(t => t.type === "page");
    if (!page) throw new Error("Chrome 没有可用的页面");
    const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
    try {
      await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Log.enable");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: options.width, height: 100, deviceScaleFactor: 1, mobile: false });
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: options.theme }] });
      await cdp.send("Page.navigate", { url: `file://${htmlPath}` });
      const deadline = Date.now() + 15_000;
      while (!cdp.events.some(e => e.method === "Page.loadEventFired") && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
      await new Promise(r => setTimeout(r, 500));
      const evaluate = async (expression: string) => (await cdp.send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
      const contentHeight = Number(await evaluate("Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0))"));
      const missingImages = await evaluate("[...document.images].filter(i => !i.complete || i.naturalWidth === 0).map(i => (i.getAttribute('src') || '').slice(0, 120))") as string[];
      const messages = cdp.events.flatMap(e => e.method === "Runtime.consoleAPICalled" ? [{ level: String(e.params.type), text: (e.params.args ?? []).map((a: any) => String(a.value ?? a.description ?? "")).join(" ").slice(0, 500) }]
        : e.method === "Runtime.exceptionThrown" ? [{ level: "error", text: String(e.params.exceptionDetails?.exception?.description ?? e.params.exceptionDetails?.text ?? "").slice(0, 500) }]
        : e.method === "Log.entryAdded" ? [{ level: String(e.params.entry.level), text: String(e.params.entry.text).slice(0, 500) }] : []);
      let screenshot: string | null = null;
      if (options.out) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: options.width, height: Math.max(1, Math.min(contentHeight, PAGE_LIMITS.maxHeight)), deviceScaleFactor: 1, mobile: false });
        const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
        await writeFile(options.out, Buffer.from(shot.data, "base64"), { mode: 0o600 });
        screenshot = resolve(options.out);
      }
      return { screenshot, width: options.width, theme: options.theme, contentHeight, console: messages, missingImages, bundled: prepared.bundled, unbundled: prepared.missing, problems: prepared.problems };
    } finally { cdp.close(); }
  } finally {
    child.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
