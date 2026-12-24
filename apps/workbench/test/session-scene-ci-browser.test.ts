// The right half of a Session's page (apps/desktop/src/renderer/pages/scene) by itself, with made-up reads and writes and the packaged
// application's own content policy. The page it is put on is apps/desktop/test/scene-page, built here by its path. Needs EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE, like the desktop's other page tests.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { after, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { at, chatOf, open as openApp, pages, read as answered, turn, uuid, words } from "./desktop-pages-harness";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";
const repo = resolve(import.meta.dirname, "../../..");

let built: Promise<string> | undefined;
const page_ = () => built ??= (async () => {
  const out = await mkdtemp(join(tmpdir(), "evoloop-desktop-scene-"));
  const { build } = await import("vite"), { default: tailwindcss } = await import("@tailwindcss/vite");
  await build({ configFile: false, root: join(repo, "apps/desktop/test/scene-page"), base: "./", plugins: [tailwindcss()], logLevel: "error",
    build: { outDir: out, emptyOutDir: true, target: "chrome140", assetsInlineLimit: 0, modulePreload: { polyfill: false } } });
  return out;
})();
let launched: Promise<any> | undefined;
const browser = () => launched ??= (async () => (await import(pathToFileURL(modulePath!).href)).default.chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }))();
after(async () => { if (launched) await (await launched).close(); if (built) await rm(await built, { recursive: true, force: true }); });

/** The policy the application serves its pages with, read from where it is written. */
async function policy(nonce: string): Promise<string> {
  const source = await readFile(join(repo, "apps/desktop/src/main/page.ts"), "utf8");
  const list = /const policy = \(nonce: string\) => (\[[\s\S]*?\])\.join\("; "\)/.exec(source);
  assert.ok(list, "the content policy is no longer where this test reads it");
  return (new Function("nonce", `return ${list[1]}`)(nonce) as string[]).join("; ");
}

// ---- What is made up ----

const patchOf = (from: number, lines: string[]) => `@@ -${from},${lines.filter(line => line[0] !== "+").length} +${from},${lines.filter(line => line[0] !== "-").length} @@\n${lines.join("\n")}\n`;
// The counts beside a file are those of its lines.
const count = (patch: string | null, sign: string) => (patch ?? "").split("\n").filter(line => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length;
const file = (path: string, patch: string | null, more: Record<string, unknown> = {}) => ({ path, change: "update", added: count(patch, "+"), removed: count(patch, "-"), patch, patchTruncated: false, ...more });
const css = file("src/login/login.css", patchOf(18, [" .login {", "   display: flex;", "-  min-height: 100vh;", "+  min-height: 100dvh;", "-  padding: 24px;", "+  padding: 24px 24px 32px;", " }"]));
const tsx = file("src/login/LoginPage.tsx", patchOf(2, ["   return (", "-    <form>", "+    <form noValidate>", "       <Brand />"]));
const odd = [file("文档/说明 一.md", patchOf(1, ["+中文的一行"]), { change: "add" }), file("img/logo.png", "diff --git a/img/logo.png b/img/logo.png\nBinary files a/img/logo.png and b/img/logo.png differ\n"),
  file("old/name.ts", "diff --git a/old/a.ts b/old/name.ts\nsimilarity index 100%\nrename from old/a.ts\nrename to old/name.ts\n", { change: "rename" }), file("big.json", null, { patchTruncated: true })];
const changes = (files: unknown[], more: Record<string, unknown> = {}) => ({ range: "turn", base: "main", branch: "fix/login-mobile", files, truncated: false, asOf: "2026-01-01T00:00:00Z", tree: "tree-1", unavailable: null,
  undo: { available: true, turnId: "turn-1", files: files.length, kept: [] }, ...more });
const many = (shift: number) => Array.from({ length: 200 }, (_, n) => file(`pkg/part-${String(n).padStart(3, "0")}.ts`,
  patchOf(1, [...Array.from({ length: n === 0 ? shift : 0 }, (_, i) => `+inserted ${i}`), ...Array.from({ length: 50 }, (_, i) => `+part ${n} line ${i}`)])));
const source = "export function LoginPage() {\n  const [error, setError] = useState('')\n  const inset = useKeyboard()\n  // 键盘\n  return null\n}\n";
const own = { mode: "branch_new", branch: "fix/login-mobile", changes: { files: 3, added: 24, removed: 9 }, pullRequest: null };
const processes = {
  commands: [{ entryId: "e1", command: "npm test -- login", state: "failed", exitCode: 1, startedAt: null, endedAt: null, turnId: "turn-1", nativeItemId: "n1" }],
  services: [{ pid: 4, name: "开发服务", port: 5173, since: new Date().toISOString(), by: "session" }, { pid: 5, name: "自己起的", port: 9999, since: new Date().toISOString(), by: "terminal" }],
  unavailable: null, asOf: "2026-01-01T00:00:00Z", check: { command: "npm test -- login", passed: true, staleSinceChange: false },
};
const scene = (more: Record<string, unknown> = {}, reads: Record<string, unknown> = {}) => ({
  own, outputs: { n1: { output: "\u001b[32m✓ 390 宽，按钮不超出\u001b[0m\n✗ 键盘弹出时，按钮还看得见\n\n  tests/login.test.ts:58\n  按钮底边 712，可见区域到 508\n  差 204 像素\n", cut: true } },
  reads: {
    "changes:turn": changes([css, tsx, ...odd]), "changes:uncommitted": changes([css, tsx, odd[0], file("src/gone.ts", patchOf(1, ["-gone"]), { change: "delete" })]), "changes:branch": changes([css]),
    "tree:": { items: [{ name: "src", kind: "directory", change: null }, { name: "package.json", kind: "file", change: null }] },
    "tree:src": { items: [{ name: "login", kind: "directory", change: null }] },
    "tree:src/login": { items: [{ name: "LoginPage.tsx", kind: "file", change: "modified" }] },
    "file:src/login/LoginPage.tsx": { kind: "text", path: "src/login/LoginPage.tsx", byteSize: source.length, text: source, truncated: false },
    "file:src/login/login.css": { kind: "text", path: "src/login/login.css", byteSize: 4, text: "a {}\n", truncated: false },
    processes, ...reads,
  }, ...more,
});

async function open(t: TestContext, given: Record<string, unknown>) {
  const dist = await page_(), nonce = "scene-test-nonce", csp = await policy(nonce);
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://x").pathname, name = path === "/" ? "index.html" : path.slice(1);
    try {
      let body: Buffer | string = await readFile(join(dist, name));
      if (name === "index.html") body = body.toString().replaceAll("__NONCE__", nonce);
      response.writeHead(200, { "content-type": ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml" } as Record<string, string>)[extname(name)] ?? "application/octet-stream", "content-security-policy": csp });
      response.end(body);
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const page = await (await browser()).newPage({ viewport: { width: 1440, height: 900 } });
  const problems: string[] = [];
  page.on("pageerror", (error: Error) => problems.push(error.message));
  page.on("console", (message: any) => { if (message.type() === "error") problems.push(message.text()); });
  t.after(async () => { await page.close(); server.closeAllConnections(); server.close(); assert.deepEqual(problems, [], "the page reported errors"); });
  await page.addInitScript(`window.given = ${JSON.stringify(given)}; window.h = {};
    document.addEventListener("securitypolicyviolation", event => console.error("policy: " + event.violatedDirective + " " + event.blockedURI));`);
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  await page.getByRole("tablist", { name: "现场页签" }).waitFor();
  return page;
}
const calls = (page: any, name: string): Promise<any[][]> => page.evaluate((wanted: string) => (window as any).h.calls.filter((call: unknown[]) => call[0] === wanted).map((call: unknown[]) => call.slice(1)), name);
const until = async (what: () => Promise<boolean>, said: string) => { for (let tries = 0; tries < 100; tries += 1) { if (await what()) return; await new Promise(done => setTimeout(done, 50)); } assert.fail(said); };
const box = (page: any) => page.getByRole("group", { name: "对选中的说一句" });
/** Presses on one line's number and lets go on another's. */
async function drag(page: any, from: any, to: any) {
  const a = await from.boundingBox(), b = await to.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 }); await page.mouse.up();
}
const number = (page: any, path: string, words: string) => page.locator(`[data-group="${path}"]`, { hasText: words }).locator("[data-gutter]");

test("changes: files of every kind, a pick of lines said in one sentence, and words that do not get through stay", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  for (const name of ["src/login/login.css", "src/login/LoginPage.tsx", "文档/说明 一.md", "img/logo.png", "old/name.ts", "big.json"]) await page.getByRole("button", { name: new RegExp(name.replace(/[.]/g, "\\.")) }).waitFor();
  for (const note of ["二进制文件，不显示内容", "只改了名字", "这个文件的改动太大，没带内容"]) await page.getByText(note).waitFor();
  await drag(page, number(page, "src/login/login.css", "min-height: 100dvh"), number(page, "src/login/login.css", "padding: 24px 24px 32px"));
  await box(page).waitFor();
  const [[pointed]] = (await calls(page, "point")).slice(-1) as any;
  assert.deepEqual(pointed, { kind: "changes", label: "login.css，第 20–21 行", where: ["src/login/login.css", "改后第 20–21 行", "改前第 21 行", "看的是：本轮改动"], quote: "+  min-height: 100dvh;\n-  padding: 24px;\n+  padding: 24px 24px 32px;" });
  // Typed where the box is, sent by Enter; a refusal leaves the words and says why.
  await page.evaluate(() => { (window as any).h.refuse = "现在发不出去"; });
  await page.keyboard.type("32 的依据是什么？");
  await page.keyboard.press("Enter");
  await box(page).getByRole("alert").filter({ hasText: "现在发不出去" }).waitFor();
  assert.equal(await box(page).getByRole("textbox").inputValue(), "32 的依据是什么？");
  await page.evaluate(() => { (window as any).h.refuse = null; });
  await page.keyboard.press("Enter");
  await box(page).waitFor({ state: "detached" });
  assert.equal((await calls(page, "say")).at(-1)![0], "32 的依据是什么？");
  // Esc lets the pick go; the words half typed are still there at the next pick.
  await number(page, "src/login/LoginPage.tsx", "noValidate").click();
  await page.keyboard.type("半句");
  await page.keyboard.press("Escape");
  await box(page).waitFor({ state: "detached" });
  assert.equal((await calls(page, "point")).at(-1)![0], null);
  await number(page, "src/login/LoginPage.tsx", "Brand").click();
  assert.equal(await box(page).getByRole("textbox").inputValue(), "半句");
});

test("changes: 200 files and 10000 lines come at once, draw few rows, and the place being read does not move when lines are written above it", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:turn": changes(many(0), { truncated: true }) }));
  await page.getByText("改动太多，这里只列了一部分。").waitFor();
  const list = page.getByRole("region", { name: "改了哪些行" });
  assert.ok(await list.locator("[data-line]").count() < 120, "too many rows in the page");
  await list.evaluate((element: HTMLElement) => { element.scrollTop = 40 * 1 + 24 * 3000; });
  const first = () => list.evaluate((element: HTMLElement) => { const top = element.getBoundingClientRect().top; return [...element.querySelectorAll<HTMLElement>("[data-line]")].find(row => row.getBoundingClientRect().top >= top - 1)?.textContent ?? ""; });
  await until(async () => /part \d\d/.test(await first()), "not scrolled");
  const before = await first();
  const started = Date.now();
  await page.evaluate((next: unknown) => (window as any).h.set("changes:turn", next), changes(many(30), { truncated: true, tree: "tree-2" }));
  await until(async () => (await list.evaluate((element: HTMLElement) => element.scrollTop)) > 40 + 24 * 3000, "the place did not move with the rows");
  assert.equal((await first()).replace(/^\d+/, ""), before.replace(/^\d+/, ""));
  assert.ok(Date.now() - started < 2000);
});

test("changes: what is being written about does not move; the newer ones come when asked", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  await number(page, "src/login/login.css", "min-height: 100dvh").click();
  await box(page).waitFor();
  await page.evaluate((next: unknown) => (window as any).h.set("changes:turn", next), changes([file("src/login/login.css", patchOf(1, ["+rewritten"]))], { tree: "tree-2" }));
  const newer = page.getByRole("button", { name: "有新改动" });
  await newer.waitFor();
  await page.getByText("min-height: 100dvh;").waitFor();
  assert.equal(await page.getByText("rewritten").count(), 0);
  await newer.click();
  await page.getByText("rewritten").waitFor();
});

test("changes: the check, 撤销本轮 with what goes back and what stays said first, 恢复 as the service keeps it, and 提交并创建 PR", { skip, timeout: 60_000 }, async t => {
  const offered = { available: true, turnId: "turn-1", files: 2, paths: ["src/login/login.css", "src/login/LoginPage.tsx"], kept: [], running: [] };
  const page = await open(t, scene({}, { "changes:turn": changes([css], { undo: offered }) }));
  const set = (undo: unknown, more: Record<string, unknown> = {}) => page.evaluate((next: unknown) => (window as any).h.set("changes:turn", next), changes([css], { undo, ...more }));
  await page.getByText("检查通过").waitFor();
  // Nothing would stay: the names are still shown first, and that edits made meanwhile go back with them.
  await page.getByRole("button", { name: "撤销本轮" }).click();
  const asked = page.getByRole("group", { name: "撤销本轮前" });
  await asked.getByText("会退回这 2 个文件：这一轮期间变过的，包括你自己在这段时间改的。").waitFor();
  assert.deepEqual(await asked.getByRole("list", { name: "会退回的文件" }).getByRole("listitem").allTextContents(), offered.paths);
  assert.equal(await asked.getByText("这几个不会跟着退").count(), 0);
  assert.deepEqual(await calls(page, "undo"), []);
  await asked.getByRole("button", { name: "不撤" }).click();
  // What cannot be told apart can be named and is left unless it is; what has no copy can only be listed. A service still running is said.
  await set({ ...offered, kept: [{ path: "a.ts", why: "mixed" }, { path: "b.ts", why: "later" }, { path: "big.bin", why: "unsaved" }], running: [{ pid: 9, name: "node", since: "2026-01-01T00:00:00Z", port: 5173 }] });
  await page.getByRole("button", { name: "撤销本轮" }).click();
  await asked.getByText("这一轮结束后又被改过").waitFor();
  await asked.getByText("它开的服务还开着（node :5173），撤完它可能又写文件。").waitFor();
  assert.deepEqual([await asked.getByRole("checkbox").count(), await asked.getByRole("checkbox").isChecked()], [1, false]);
  await asked.getByRole("checkbox").check();
  await asked.getByRole("button", { name: "撤销", exact: true }).click();
  await until(async () => (await calls(page, "undo")).length === 1, "not undone");
  assert.deepEqual(await calls(page, "undo"), [[{ turnId: "turn-1", expectedTree: "tree-1", include: ["a.ts"] }]]);
  await until(async () => (await calls(page, "again")).length > 0, "not read again after the write");
  // 恢复 stands where 撤销本轮 did, from what the service says: nothing is remembered here.
  await set({ available: false, reason: "这一轮已经撤销了。", restore: { undoId: "u9", at: "2026-01-01T00:00:00Z", files: 2 } }, { tree: "tree-9" });
  await page.getByRole("status").filter({ hasText: "已撤销本轮的 2 个文件" }).waitFor();
  assert.deepEqual([await page.getByRole("button", { name: "撤销本轮" }).count(), await page.getByText("这一轮已经撤销了。").count()], [0, 0]);
  await page.getByRole("tab", { name: "文件" }).click();
  await page.getByRole("tab", { name: "改动" }).click();
  await page.getByRole("button", { name: "恢复" }).click();
  await until(async () => (await calls(page, "restore")).length === 1, "not restored");
  assert.deepEqual((await calls(page, "restore"))[0], [{ undoId: "u9", expectedTree: "tree-9" }]);
  // The next Turn has begun.
  await page.evaluate((next: unknown) => (window as any).h.setProps({ own: next }), { ...own, activity: "working" });
  await page.getByRole("button", { name: "恢复" }).waitFor({ state: "detached" });
  await page.evaluate((next: unknown) => (window as any).h.setProps({ own: next }), { ...own, activity: "idle" });
  // Why it cannot be done, in the service's words, and asked again while it is on screen.
  await page.clock.install();
  await set({ available: false, reason: "它开的命令还在跑：node（进程 123）。停掉以后才能撤销或恢复。", restore: null });
  await page.getByRole("status").filter({ hasText: "进程 123" }).waitFor();
  const before = (await calls(page, "again")).length;
  await page.clock.fastForward(5_100);
  await until(async () => (await calls(page, "again")).length > before, "the reason was not asked about again");
  await page.getByRole("button", { name: "提交并创建 PR" }).click();
  await page.getByRole("button", { name: "已经让它去做" }).waitFor();
});

test("files: the changed ones and the whole tree, a file in colour with its changed lines marked, lines to point at, and its changes", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "files" }));
  await page.getByRole("button", { name: "改过的 4" }).waitFor();
  await page.getByRole("button", { name: "全部" }).click();
  for (const name of ["src", "login", "LoginPage.tsx"]) await page.getByRole("treeitem", { name: new RegExp(`^${name}`) }).click();
  const view = page.getByRole("region", { name: "src/login/LoginPage.tsx" });
  await view.locator(".hljs-keyword").first().waitFor();
  assert.equal(await view.locator(".hljs-keyword").first().evaluate((element: Element) => getComputedStyle(element).color), "rgb(169, 184, 232)");
  assert.equal(await view.locator('[data-line="3"] > span').first().getAttribute("class"), "w-[3px] flex-none bg-[var(--role-green)]");
  await drag(page, view.locator('[data-line="2"] [data-gutter]'), view.locator('[data-line="3"] [data-gutter]'));
  await box(page).waitFor();
  assert.equal(((await calls(page, "point")).at(-1)![0] as any).label, "LoginPage.tsx，第 2–3 行");
  await view.getByRole("button", { name: "看改动" }).click();
  await page.getByRole("button", { name: "看哪些改动：还没提交的" }).waitFor();
  await page.getByRole("button", { name: /src\/login\/LoginPage\.tsx/ }).waitFor();
  // A deleted file has no words to read, only its change.
  await page.getByRole("tab", { name: "文件" }).click();
  await page.getByRole("button", { name: "改过的 4" }).click().catch(() => undefined);
  await page.getByRole("treeitem", { name: /gone\.ts/ }).click();
  await page.getByText("这个文件删掉了。").waitFor();
});

test("terminal: what the agent ran, its output to point at, 重跑, and one of the person's own that keeps its keys", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "terminal" }));
  const left = page.getByRole("navigation", { name: "终端" });
  await left.getByRole("button", { name: /npm test -- login.*没过/s }).waitFor();
  await left.getByRole("button", { name: /开发服务.*:5173/s }).waitFor();
  assert.equal(await left.getByText("自己起的").count(), 0);
  // More than one line cannot be typed for the person: no 重跑 for it.
  await page.evaluate((next: unknown) => (window as any).h.set("processes", next), { ...processes, commands: [...processes.commands, { ...processes.commands[0], entryId: "e2", command: "cat <<'X'\nline\nX", nativeItemId: "n2" }] });
  await page.getByRole("button", { name: "重跑" }).waitFor({ state: "detached" });
  await left.getByRole("button", { name: /npm test -- login/ }).click();
  const output = page.getByRole("region", { name: "输出内容" });
  await output.getByText("✓ 390 宽，按钮不超出").waitFor();
  await page.getByText("只有末尾的部分").waitFor();
  // Marked as any text is, by the mouse.
  const a = await output.getByText("tests/login.test.ts:58").boundingBox(), b = await output.getByText("差 204 像素").boundingBox();
  await page.mouse.move(a.x + 40, a.y + a.height / 2); await page.mouse.down(); await page.mouse.move(b.x + 60, b.y + b.height / 2, { steps: 5 }); await page.mouse.up();
  await box(page).waitFor();
  assert.deepEqual((await calls(page, "point")).at(-1)![0], { kind: "terminal", label: "npm test -- login的输出，3 行", where: ["npm test -- login"], quote: "  tests/login.test.ts:58\n  按钮底边 712，可见区域到 508\n  差 204 像素" });
  await box(page).getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "重跑" }).click();
  await until(async () => (await calls(page, "terminal.watch")).length === 1, "no terminal was opened");
  assert.deepEqual((await calls(page, "terminal.open"))[0], ["npm test -- login"]);
  const screen = page.locator(".xterm");
  await screen.getByText("中文一行").waitFor();
  // The command's output stays above it.
  await output.getByText("差 204 像素").waitFor();
  // Its own style sheets got in under the page's policy: the word written in green is drawn in another colour than the rest.
  const colours = await screen.evaluate((element: Element) => [...element.querySelectorAll(".xterm-rows span")].filter(span => span.textContent?.includes("ok")).map(span => getComputedStyle(span).color));
  assert.ok(new Set(colours).size > 1, `one colour only: ${colours}`);
  await page.keyboard.type("ls 1");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Escape");
  await until(async () => (await calls(page, "terminal.input")).map(call => call[1]).join("") === "ls 1\u0003\u001b", "keys did not arrive as typed");
  assert.ok((await calls(page, "terminal.resize")).length > 0);
  await page.getByRole("tab", { name: "文件" }).click();
  await until(async () => (await calls(page, "terminal.leave")).length === 1, "still attached after leaving");
  assert.deepEqual(await calls(page, "terminal.close"), []);
});

const textbox = (page: any) => box(page).getByRole("textbox");
const focused = (locator: any) => locator.evaluate((element: Element) => element === document.activeElement);
const inTerminal = (page: any) => page.evaluate(() => !!document.activeElement?.classList.contains("xterm-helper-textarea"));
const typedToShell = async (page: any) => (await calls(page, "terminal.input")).map(call => call[1]).join("");
/** Marks words by the mouse, from a little inside the first to `length` along. */
async function sweep(page: any, on: any, length: number) {
  const a = await on.boundingBox();
  await page.mouse.move(a.x + 2, a.y + a.height / 2); await page.mouse.down(); await page.mouse.move(a.x + length, a.y + a.height / 2, { steps: 5 }); await page.mouse.up();
}

test("words marked by the mouse bring the box but not the cursor: they can still be copied; a press on a line number goes straight to typing", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "files" }));
  await page.getByRole("navigation", { name: "文件" }).getByRole("treeitem", { name: /LoginPage/ }).click();
  const words = page.getByRole("region", { name: "文件内容" }).locator('[data-line="4"] .select-text');
  await sweep(page, words, 70);
  await box(page).waitFor();
  assert.equal(await focused(textbox(page)), false, "the box took the cursor");
  assert.ok((await page.evaluate(() => window.getSelection()!.toString())).trim(), "what was marked is no longer marked");
  await textbox(page).click();
  await page.keyboard.type("这一行");
  assert.equal(await textbox(page).inputValue(), "这一行");
  await page.getByRole("region", { name: "文件内容" }).locator('[data-line="2"] [data-gutter]').click();
  await until(() => focused(textbox(page)), "a press on a line number did not go to the box");
});

test("terminal: marked words are copied as ever, and typing on goes to the shell and puts the box away", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "terminal" }));
  await page.getByRole("button", { name: "开一个" }).click();
  const row = page.locator(".xterm-rows > div", { hasText: "中文一行" });
  await row.waitFor();
  // A program's own exact colour comes out, under the page's policy.
  await page.evaluate(() => (window as any).h.output("t1", "\r\n\u001b[38;2;200;100;50mexact\u001b[0m\r\n"));
  const exact = page.locator(".xterm-rows span", { hasText: "exact" });
  await exact.waitFor();
  assert.equal(await exact.evaluate((element: Element) => getComputedStyle(element).color), "rgb(200, 100, 50)");
  await sweep(page, row, 60);
  await box(page).waitFor();
  assert.equal(await inTerminal(page), true, "the cursor left the terminal");
  await page.evaluate(() => document.addEventListener("copy", event => { (window as any).h.copied = event.clipboardData!.getData("text/plain"); }));
  await page.evaluate(() => document.execCommand("copy"));
  assert.match(await page.evaluate(() => (window as any).h.copied ?? ""), /中文/);
  await page.keyboard.press("Meta+c");
  await box(page).waitFor();
  assert.equal(await typedToShell(page), "");
  await page.keyboard.type("ls");
  await page.keyboard.press("Enter");
  await until(async () => await typedToShell(page) === "ls\r", "the keys did not reach the shell");
  await box(page).waitFor({ state: "detached" });
  assert.deepEqual((await calls(page, "point")).at(-1), [null]);
  assert.deepEqual(await calls(page, "say"), []);
});

test("terminal: what is sent again from before is not answered, what comes now is", { skip, timeout: 60_000 }, async t => {
  // What vim and its like ask of a terminal when they start: what it is, where the cursor is, its colours.
  const asked = "\u001b[?1049h\u001b[>c\u001b]10;?\u0007\u001b]11;?\u0007\u001b[6n\u001b[c\u001b[?1049lback\r\n$ ";
  const page = await open(t, scene({ tab: "terminal", replay: asked.repeat(40) }));
  await page.getByRole("button", { name: "开一个" }).click();
  await page.locator(".xterm-rows > div", { hasText: "back" }).first().waitFor();
  await new Promise(done => setTimeout(done, 300));
  assert.equal(await typedToShell(page), "");
  await page.keyboard.type("a");
  await until(async () => await typedToShell(page) === "a", "typing after the replay did not arrive");
  await page.evaluate(() => (window as any).h.output("t1", "\u001b[6n"));
  await until(async () => /^a\u001b\[\d+;\d+R$/.test(await typedToShell(page)), "a question asked now was not answered");
});

test("terminal: only an address that can be read is a link, and it opens outside", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "terminal" }));
  const dialogs: string[] = [];
  page.on("dialog", (dialog: any) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await page.getByRole("button", { name: "开一个" }).click();
  await page.locator(".xterm-rows > div", { hasText: "中文一行" }).waitFor();
  await page.evaluate(() => (window as any).h.output("t1", "\u001b[2J\u001b[H\u001b]8;;https://hidden.example/x\u0007press here\u001b]8;;\u0007\r\n看 https://seen.example/page。\r\n"));
  const at = async (words: string) => { const row = page.locator(".xterm-rows > div", { hasText: words }); await row.waitFor(); const a = await row.boundingBox(); return { x: a.x + 60, y: a.y + a.height / 2 }; };
  const hidden = await at("press here");
  await page.mouse.move(hidden.x - 5, hidden.y); await page.mouse.move(hidden.x, hidden.y); await page.mouse.down(); await page.mouse.up();
  await new Promise(done => setTimeout(done, 300));
  assert.deepEqual([dialogs, await calls(page, "openExternal")], [[], []]);
  const seen = await at("seen.example");
  await page.mouse.move(seen.x, seen.y); await page.mouse.down(); await page.mouse.up();
  await until(async () => (await calls(page, "openExternal")).length === 1, "the address did not open");
  assert.deepEqual(await calls(page, "openExternal"), [["https://seen.example/page"]]);
});

test("a second press too soon does nothing twice: 重跑 opens one terminal, and the preview does not stay still", { skip, timeout: 60_000 }, async t => {
  const terminal = await open(t, scene({ tab: "terminal" }));
  await terminal.getByRole("button", { name: "重跑" }).dblclick();
  await terminal.locator(".xterm").waitFor();
  assert.equal((await calls(terminal, "terminal.open")).length, 1);
  const page = await open(t, scene({ tab: "preview", stillDelay: 400 }));
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  const still = page.locator('img[alt="定住的画面"]');
  await page.getByRole("button", { name: "画面宽度" }).dblclick();
  await page.getByRole("menuitem", { name: "手机 390" }).click();
  await new Promise(done => setTimeout(done, 800));
  assert.equal(await still.count(), 0, "still held after the menu closed");
  await page.getByRole("button", { name: "选取元素" }).dblclick();
  await new Promise(done => setTimeout(done, 800));
  assert.equal(await page.getByRole("button", { name: "选取元素" }).getAttribute("aria-pressed"), "false");
  assert.equal(await still.count(), 0, "still held after picking was called off");
});

test("files: not read yet and not to be had are not called unchanged", { skip, timeout: 60_000 }, async t => {
  const none = scene({ tab: "files" });
  delete (none.reads as Record<string, unknown>)["changes:uncommitted"];
  const unread = await open(t, none);
  await unread.getByRole("navigation", { name: "文件" }).getByText("读不到。").waitFor();
  assert.equal(await unread.getByText("还没改过文件").count(), 0);
  const gone = await open(t, scene({ tab: "files" }, { "changes:uncommitted": changes([], { unavailable: "这个会话的工作目录不在了。" }) }));
  await gone.getByText("这个会话的工作目录不在了。").waitFor();
  assert.equal(await gone.getByText("还没改过文件").count(), 0);
  const clean = await open(t, scene({ tab: "files" }, { "changes:uncommitted": changes([]) }));
  await clean.getByText("还没改过文件。").waitFor();
});

test("a very long line is cut short until the whole of it is asked for", { skip, timeout: 60_000 }, async t => {
  const long = `${"x".repeat(20_000)}TAIL`;
  const page = await open(t, scene({ tab: "files", outputs: { n1: { output: `${long}\n`, cut: false } } }, {
    "changes:turn": changes([file("src/min.js", patchOf(1, [`+${long}`]))]), "changes:uncommitted": changes([file("src/min.js", patchOf(1, [`+${long}`]))]),
    "file:src/min.js": { kind: "text", path: "src/min.js", byteSize: long.length, text: `${long}\n`, truncated: false },
  }));
  const cut = async (name: string) => {
    const region = page.getByRole("region", { name });
    const more = region.getByRole("button", { name: /看全行/ });
    await more.waitFor();
    assert.equal((await region.textContent()).includes("TAIL"), false, `${name}: not cut`);
    // In sight without scrolling to the end of the line.
    const [b, r] = [await more.boundingBox(), await region.boundingBox()];
    assert.ok(b.x + b.width <= r.x + r.width + 1, `${name}: the button is out of sight`);
    await more.click();
    await until(async () => (await region.textContent()).includes("TAIL"), `${name}: the rest did not come`);
  };
  await page.getByRole("navigation", { name: "文件" }).getByRole("treeitem", { name: /min\.js/ }).click();
  await cut("文件内容");
  await page.getByRole("tab", { name: "改动" }).click();
  await cut("改了哪些行");
  await page.getByRole("tab", { name: "终端" }).click();
  await cut("输出内容");
});

test("preview: the view over the frame, out of the way for whatever floats, and an element picked on a still picture", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }));
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  const frame = await page.getByRole("region", { name: "预览画面" }).boundingBox();
  const [shown] = (await calls(page, "show")).at(-1) as any;
  // Inside the frame's edge, so that the still that stands in for the view lies exactly where it was.
  assert.deepEqual([shown.port, shown.width, Math.round(shown.rect.x), Math.round(shown.rect.width)], [5173, 390, Math.round(frame.x) + 1, 390]);
  // A page that slid into place changed no size: the view is placed again when it has stopped.
  const before = (await calls(page, "show")).length;
  await page.getByRole("region", { name: "预览画面" }).dispatchEvent("animationend");
  await until(async () => (await calls(page, "show")).length > before, "not placed again after sliding in");
  assert.equal(await page.getByRole("textbox", { name: "地址" }).inputValue(), "localhost:5173/");
  // A dialog of the page asks first, and only then is it covered.
  await page.evaluate(() => (window as any).h.cover());
  const order = () => page.evaluate(() => (window as any).h.calls.map((call: unknown[]) => call[0]).filter((name: string) => ["still", "hide", "covered", "show"].includes(name)));
  // The view is put away only after its picture is drawn, and the dialog is told after that.
  assert.deepEqual((await order()).slice(-3), ["still", "hide", "covered"]);
  await page.getByRole("img", { name: "定住的画面" }).waitFor();
  await page.evaluate(() => (window as any).h.release());
  await page.getByRole("img", { name: "定住的画面" }).waitFor({ state: "detached" });
  assert.equal((await order()).at(-1), "show");
  // Its own menu too.
  await page.getByRole("button", { name: "画面宽度" }).click();
  await page.getByRole("menuitem", { name: "平板 768" }).waitFor();
  // By its attribute: with a menu open the rest of the page is hidden from roles.
  await page.locator('img[alt="定住的画面"]').waitFor();
  await page.getByRole("menuitem", { name: "手机 390" }).click();
  await page.getByRole("img", { name: "定住的画面" }).waitFor({ state: "detached" });
  // Picking: a still, a mark that follows, a click.
  await page.getByRole("button", { name: "选取元素" }).click();
  const still = page.getByRole("img", { name: "定住的画面" });
  const at = await still.boundingBox();
  await page.mouse.move(at.x + 190, at.y + 560, { steps: 3 });
  await page.getByText("button.primary 342 × 44").waitFor();
  await page.mouse.down(); await page.mouse.up();
  await box(page).waitFor();
  assert.deepEqual((await calls(page, "point")).at(-1)![0], { kind: "preview", label: "button.primary", where: ["localhost:5173/", "画面宽 390", "元素 form.login > button.primary", "大小 342 × 44"], quote: "登录" });
  // Beside the picture, not over it.
  assert.ok((await box(page).boundingBox()).x >= at.x + at.width);
  await page.keyboard.type("离底边太近");
  await page.keyboard.press("Enter");
  await still.waitFor({ state: "detached" });
  assert.equal((await calls(page, "say")).at(-1)![0], "离底边太近");
  // Another port typed into the address.
  await page.getByRole("textbox", { name: "地址" }).fill("localhost:4000/admin");
  await page.keyboard.press("Enter");
  assert.deepEqual((await calls(page, "go")).at(-1), [{ port: 4000, path: "/admin" }]);
  const hidden = (await calls(page, "hide")).length;
  await page.getByRole("tab", { name: "改动" }).click();
  await until(async () => (await calls(page, "hide")).length > hidden, "the view stayed after leaving the tab");
});

test("terminal: where none can be opened it says why, and one taken elsewhere says so", { skip, timeout: 60_000 }, async t => {
  const none = await open(t, scene({ tab: "terminal", terminalsOff: "团队智能体的会话开不了终端。" }));
  await none.getByText("团队智能体的会话开不了终端。").waitFor();
  assert.deepEqual([await none.getByRole("button", { name: "开一个" }).count(), await none.getByRole("button", { name: "重跑" }).count()], [0, 0]);
  const page = await open(t, scene({ tab: "terminal", terminals: [{ id: "t1", title: "终端 1", state: "open" }] }));
  await until(async () => (await calls(page, "terminal.watch")).length === 1, "not watched");
  await page.evaluate(() => (window as any).h.terminal("t1", { kind: "state", state: "elsewhere" }));
  await page.getByText("这个终端在别处打开了").waitFor();
  const say = (event: unknown) => page.evaluate((next: unknown) => (window as any).h.terminal("t1", next), event);
  await say({ kind: "state", state: "lost", reason: "服务正在重启。" });
  await page.getByText("服务正在重启。").waitFor();
  await say({ kind: "state", state: "open" });
  await say({ kind: "command", code: 1 });
  await page.getByText("要跑的那条命令结束了（退出码 1）").waitFor();
  // What was typed and lost is said, until something is typed again.
  await say({ kind: "unsent" });
  const lost = page.getByText("刚才打的可能没送到，没有补发。");
  await lost.waitFor();
  await page.locator(".xterm-helper-textarea").press("a");
  await lost.waitFor({ state: "detached" });
  // Nothing running inside: closed at once. Something running: named first.
  const busy = await open(t, scene({ tab: "terminal", terminals: [{ id: "t1", title: "终端 1", state: "open" }], running: [{ pid: 7, name: "node" }] }));
  await busy.getByRole("button", { name: "关掉这个终端" }).click();
  await busy.getByText("里面还在跑：node（进程 7）。关掉会一起停。").waitFor();
  assert.deepEqual(await calls(busy, "terminal.close"), []);
  await busy.getByRole("group", { name: "关掉终端前" }).getByRole("button", { name: "关掉" }).click();
  await until(async () => (await calls(busy, "terminal.close")).length === 1, "not closed");
  await page.getByRole("button", { name: "关掉这个终端" }).click();
  await until(async () => (await calls(page, "terminal.close")).length === 1, "an idle one is not closed at once");
});

test("preview: where the view is, what it would not follow, and a dialog that opens over it", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }));
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  const say = (more: Record<string, unknown>) => page.evaluate((state: unknown) => (window as any).h.preview(state), { port: 5173, path: "/", title: "", state: "ready", message: null, external: null, ...more });
  // The page moved itself to another port of the Session's: the address bar says where it is.
  await say({ port: 4000, path: "/next" });
  await until(async () => await page.getByRole("textbox", { name: "地址" }).inputValue() === "localhost:4000/next", "the address did not follow");
  await say({ message: "页面想跳到外面，没有跟过去。", external: "https://example.com/pay" });
  const bar = page.getByRole("alert").filter({ hasText: "没有跟过去" });
  const above = await bar.boundingBox(), frame = await page.getByRole("region", { name: "预览画面" }).boundingBox();
  assert.ok(above.y + above.height <= frame.y, "the line lies under the view");
  await bar.getByRole("button", { name: "用浏览器打开" }).click();
  assert.deepEqual(await calls(page, "openExternal"), [["https://example.com/pay"]]);
  // Only an https address can be opened outside: no button that would do nothing.
  await say({ message: "页面想跳到外面，没有跟过去。", external: "http://example.com/" });
  await bar.getByRole("button", { name: "用浏览器打开" }).waitFor({ state: "detached" });
  await say({ state: "failed", message: "这个端口没有东西在听。" });
  await page.getByRole("button", { name: "再试一次" }).click();
  await until(async () => (await calls(page, "reload")).length === 1, "not tried again");
  // A dialog anywhere on the page: the view is put away for it, and comes back after.
  await say({});
  const hidden = (await calls(page, "hide")).length, shown = (await calls(page, "show")).length;
  await page.evaluate(() => { const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); dialog.id = "over"; document.body.append(dialog); });
  await until(async () => (await calls(page, "hide")).length > hidden, "the view stayed over the dialog");
  await page.evaluate(() => document.getElementById("over")!.remove());
  await until(async () => (await calls(page, "show")).length > shown, "the view did not come back");
});

test("a team agent's Session is only read, and the PR tab of an own one", { skip, timeout: 60_000 }, async t => {
  const team = await open(t, scene({ own: null }));
  assert.deepEqual(await team.getByRole("tab").allInnerTexts(), ["改动\n4", "文件"]);
  assert.equal(await team.getByRole("button", { name: "撤销本轮" }).count(), 0);
  assert.equal(await team.getByRole("button", { name: "提交并创建 PR" }).count(), 0);
  const made = await open(t, scene({ tab: "pr", own: { ...own, pullRequest: { number: 12, url: "https://example.test/pr/12", state: "open" } } }));
  await made.getByText("PR #12").waitFor();
  await made.getByRole("button", { name: "打开" }).click();
  assert.deepEqual(await calls(made, "openExternal"), [["https://example.test/pr/12"]]);
});

test("in the application: the scene is read through the bridge, and the writes go out as the service takes them", { skip, timeout: 120_000 }, async t => {
  const session = { projectId: uuid(1), id: uuid(601), seatId: uuid(701), sessionId: uuid(801), sessionKey: `owned:${uuid(801)}`, title: "登录页修一下", mode: "branch_new",
    repository: { id: "r", name: "示例仓库" }, branch: "fix/login-mobile", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null, firstMessage: null,
    activity: "idle", waitingYou: false, changes: { files: 1, added: 2, removed: 2 }, pullRequest: null, createdAt: at(0), lastAt: at(0), version: 1 };
  const { page, sent } = await openApp(t, await pages(), { chat: chatOf([words("q", "看一下")], [turn()]), clock: "2026-01-01T09:00:00Z",
    sceneReads: { changes: changes([css], { tree: "a".repeat(40) }), processes },
    resources: { "resource:ownOptions": answered({ allowed: true, reason: null, repositories: [], models: [], terminal: false }), "resource:ownSessions": answered([session]) } });
  await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下/ }).click();
  await page.getByRole("button", { name: /src\/login\/login\.css/ }).waitFor();
  await page.getByText("检查通过").waitFor();
  const wanted = (await sent("scene.read")).map(input => input.read);
  assert.deepEqual([wanted.some(read => read.name === "changes" && read.range === "turn"), wanted.some(read => read.name === "processes")], [true, true]);
  await page.getByRole("button", { name: "撤销本轮" }).click();
  await page.getByRole("group", { name: "撤销本轮前" }).getByRole("button", { name: "撤销", exact: true }).click();
  // Read again after the write, without waiting to be told.
  await page.getByRole("button", { name: "恢复" }).click();
  await page.getByRole("button", { name: "撤销本轮" }).waitFor();
  await page.getByRole("button", { name: "提交并创建 PR" }).click();
  const [undo] = await sent("scene.undo"), [restore] = await sent("scene.restore"), [pr] = await sent("own.pullRequest");
  const shape = (input: Record<string, unknown>) => ({ ...input, operationId: /^[0-9a-f-]{36}$/.test(String(input.operationId)), spaceId: undefined });
  assert.deepEqual(shape(undo), { spaceId: undefined, sessionId: uuid(801), operationId: true, turnId: "turn-1", expectedTree: "a".repeat(40), include: [] });
  assert.deepEqual(shape(restore), { spaceId: undefined, sessionId: uuid(801), undoId: "u1", operationId: true, expectedTree: "after" });
  assert.deepEqual(shape(pr), { spaceId: undefined, id: uuid(601), operationId: true });
});
