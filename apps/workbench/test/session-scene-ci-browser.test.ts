// The right half of a Session's page (apps/desktop/src/renderer/pages/scene) by itself, with made-up reads and writes and the packaged
// application's own content policy. The page it is put on is apps/desktop/test/scene-page, built here by its path. Needs EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE, like the desktop's other page tests.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { after, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { at, chatOf, held, open as openApp, pages, read as answered, turn, uuid, words } from "./desktop-pages-harness";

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
  // One hook for all that a test opens: with one for each page, the first to find an error left the other pages' servers listening.
  const { closing, problems } = held(t);
  // The page first: a server cut off under a page still fetching would be one more error it reports.
  let page: any;
  closing.push(async () => { try { await page?.close(); } finally { server.closeAllConnections(); server.close(); } });
  page = await (await browser()).newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (error: Error) => problems.push(error.message));
  page.on("console", (message: any) => { if (message.type() === "error") problems.push(message.text()); });
  await page.addInitScript(`window.given = ${JSON.stringify(given)}; window.h = {};
    document.addEventListener("securitypolicyviolation", event => console.error("policy: " + event.violatedDirective + " " + event.blockedURI));`);
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  await page.getByRole("tablist", { name: "现场页签" }).waitFor();
  return page;
}
const calls = (page: any, name: string): Promise<any[][]> => page.evaluate((wanted: string) => (window as any).h.calls.filter((call: unknown[]) => call[0] === wanted).map((call: unknown[]) => call.slice(1)), name);
/** The head of one file in 改动: its name and folder are written, the whole path is said on the way over. */
const head = (page: any, path: string) => page.locator("button[aria-expanded]").filter({ has: page.getByTitle(path, { exact: true }) });
const until = async (what: () => Promise<boolean>, said: string) => { for (let tries = 0; tries < 100; tries += 1) { if (await what()) return; await new Promise(done => setTimeout(done, 50)); } assert.fail(said); };
const box = (page: any) => page.getByRole("group", { name: "对选中的说一句" });
/** A reason that is not written out: the keyboard stands on the thing, and it is shown and read there. */
async function reasonOf(page: any, on: any, words: string) {
  await on.focus();
  await page.getByRole("tooltip").filter({ hasText: words }).waitFor();
  assert.equal(await on.getAttribute("aria-description"), words);
}
const yellow = (locator: any) => locator.evaluate((element: Element) => {
  const probe = document.createElement("span"); probe.style.color = "var(--warning)"; document.body.append(probe);
  const warning = getComputedStyle(probe).color; probe.remove();
  return getComputedStyle(element).color === warning;
});
/** Presses on one line's number and lets go on another's. */
async function drag(page: any, from: any, to: any) {
  const a = await from.boundingBox(), b = await to.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 }); await page.mouse.up();
}
const number = (page: any, path: string, words: string) => page.locator(`[data-group="${path}"]`, { hasText: words }).locator("[data-gutter]");

test("the small box: what did not go through has a red cross; where nothing can be said, send is dimmed with the reason on it", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css]) }));
  await number(page, "src/login/login.css", "min-height: 100dvh").click();
  await box(page).waitFor();
  const words = box(page).getByRole("textbox"), send = box(page).getByRole("button", { name: "发送" });
  await page.evaluate(() => { (window as any).h.refuse = "太长了，删短一点"; });
  await words.fill("半句");
  await send.click();
  const said = box(page).getByRole("alert").filter({ hasText: "太长了" });
  await said.waitFor();
  assert.deepEqual([await yellow(said), await said.locator("svg.lucide-x").count()], [false, 1]);
  await page.evaluate(() => (window as any).h.setProps({ sayBlocked: "离线，发不出去" }));
  await until(async () => await send.getAttribute("aria-disabled") === "true", "not dimmed");
  // As the keyboard reaches it, from the words; and as the pointer does.
  await words.focus();
  await page.keyboard.press("Tab");
  await page.getByRole("tooltip").filter({ hasText: "离线，发不出去" }).waitFor();
  assert.deepEqual([await send.getAttribute("aria-description"), await send.evaluate((element: Element) => element === document.activeElement)], ["离线，发不出去", true]);
  await page.keyboard.press("Enter");
  await words.focus();
  await page.getByRole("tooltip").waitFor({ state: "detached" });
  // The pointer has rested on 发送 since it pressed it: it comes back from elsewhere.
  await page.mouse.move(0, 0);
  await send.hover();
  await page.getByRole("tooltip").filter({ hasText: "离线，发不出去" }).waitFor();
  assert.equal((await calls(page, "say")).length, 1);
  assert.equal(await box(page).getByText("离线，发不出去").count(), 0, "written on the page");
  assert.equal(await words.inputValue(), "半句");
});

test("a dimmed button says why when pressed, and keeps saying it until the pointer leaves", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css]) }));
  await number(page, "src/login/login.css", "min-height: 100dvh").click();
  await box(page).waitFor();
  const words = box(page).getByRole("textbox"), send = box(page).getByRole("button", { name: "发送" });
  const why = page.getByRole("tooltip").filter({ hasText: "离线，发不出去" }), closed = async () => await send.getAttribute("data-state") === "closed";
  await page.evaluate(() => { (window as any).h.refuse = "太长了，删短一点"; });
  await words.fill("半句");
  await send.click();
  await box(page).getByRole("alert").filter({ hasText: "太长了" }).waitFor();
  await page.evaluate(() => (window as any).h.setProps({ sayBlocked: "离线，发不出去" }));
  await until(async () => await send.getAttribute("aria-disabled") === "true", "not dimmed");
  // The pointer has not moved since it pressed: pressing again says why, and sends nothing. (`force`: the press on a dimmed button is the point.)
  await send.click({ force: true });
  await why.waitFor();
  await send.click({ force: true });
  assert.equal(await closed(), false, "put away by a press on it");
  assert.equal((await calls(page, "say")).length, 1);
  // In a few steps, as a pointer goes: the tooltip follows where it goes only from the move after the one that leaves.
  await page.mouse.move(0, 0, { steps: 5 });
  await page.getByRole("tooltip").waitFor({ state: "detached" });
});

test("changes: files of every kind, a pick of lines said in one sentence, and words that do not get through stay", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css, tsx, ...odd]) }));
  for (const name of ["src/login/login.css", "src/login/LoginPage.tsx", "文档/说明 一.md", "img/logo.png", "old/name.ts", "big.json"]) await head(page, name).waitFor();
  for (const note of ["二进制文件，不显示内容", "只改了名字", "这个文件的改动太大，没带内容"]) await page.getByText(note).waitFor();
  // The word for a new file carries no colour, here as among the files.
  assert.equal(await page.getByText("新", { exact: true }).first().evaluate((element: Element) => getComputedStyle(element).color),
    await page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--text-secondary)"; document.body.append(probe); const seen = getComputedStyle(probe).color; probe.remove(); return seen; }));
  await drag(page, number(page, "src/login/login.css", "min-height: 100dvh"), number(page, "src/login/login.css", "padding: 24px 24px 32px"));
  await box(page).waitFor();
  const [[pointed]] = (await calls(page, "point")).slice(-1) as any;
  assert.deepEqual(pointed, { kind: "changes", label: "login.css，第 20–21 行", where: ["src/login/login.css", "改后第 20–21 行", "改前第 21 行", "看的是：还没提交的"], quote: "+  min-height: 100dvh;\n-  padding: 24px;\n+  padding: 24px 24px 32px;" });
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
  // Words not sent stay as something else is picked.
  await number(page, "src/login/LoginPage.tsx", "noValidate").click();
  await page.keyboard.type("半句");
  await number(page, "src/login/LoginPage.tsx", "Brand").click();
  assert.equal(await box(page).getByRole("textbox").inputValue(), "半句");
});

test("each of the four picks says while its box stands on the tab, and draws none once the person has gone to the chat's box", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "files" }));
  const standing = async () => (await calls(page, "boxed")).reduce((now, [on]) => now + (on ? 1 : -1), 0);
  const away = (on: boolean) => page.evaluate((value: boolean) => (window as any).h.setProps({ away: value }), on);
  const tab = (name: string) => page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
  const goes = async (what: string) => {
    await box(page).waitFor();
    assert.equal(await standing(), 1, what);
    await away(true);
    await box(page).waitFor({ state: "detached" });
    assert.equal(await standing(), 0, what);
    await away(false);
    await box(page).waitFor();
  };
  const left = async (what: string) => { await box(page).waitFor({ state: "detached" }); assert.equal(await standing(), 0, what); };

  await page.getByRole("treeitem", { name: /^LoginPage\.tsx/ }).click();
  await page.getByRole("region", { name: "src/login/LoginPage.tsx" }).locator('[data-line="2"] [data-gutter]').click();
  await goes("a file's lines");
  await tab("改动");
  await left("another tab");

  await number(page, "src/login/login.css", "min-height: 100dvh").click();
  await goes("changes");
  // Folded, the file takes its box with it: there is none on the tab.
  await head(page, "src/login/login.css").click();
  await left("folded");
  await head(page, "src/login/login.css").click();
  await box(page).waitFor();

  await tab("终端");
  await left("another tab");
  await page.getByRole("navigation", { name: "终端" }).getByRole("button", { name: /测 login/ }).click();
  const output = page.getByRole("region", { name: "输出内容" });
  const a = await output.getByText("tests/login.test.ts:58").boundingBox(), b = await output.getByText("差 204 像素").boundingBox();
  await page.mouse.move(a.x + 40, a.y + a.height / 2); await page.mouse.down(); await page.mouse.move(b.x + 60, b.y + b.height / 2, { steps: 5 }); await page.mouse.up();
  await goes("a command's output");
  await page.getByRole("button", { name: "开一个" }).click();
  const row = page.locator(".xterm-rows > div", { hasText: "中文一行" });
  await row.waitFor();
  await sweep(page, row, 60);
  await goes("the person's own terminal");

  await tab("预览");
  await left("another tab");
  await page.getByRole("button", { name: "选取元素" }).click();
  const still = page.getByRole("img", { name: "定住的画面" });
  const at = await still.boundingBox();
  await page.mouse.move(at.x + 190, at.y + 560, { steps: 3 });
  await page.mouse.down(); await page.mouse.up();
  await goes("an element of the page");
});

test("a file asked for by name: a span that cannot be read or was cut short is stood on and not called missing; otherwise the person is left where they were", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "changes" }, { "changes:turn": changes([], { unavailable: "还没有跑过一轮" }) }));
  const asks = (path: string) => page.evaluate((wanted: string) => (window as any).h.setProps({ file: { path: wanted } }), path);
  const set = (key: string, value: unknown) => page.evaluate(([name, read]: [string, unknown]) => (window as any).h.set(name, read), [key, value] as [string, unknown]);
  const span = (name: string) => page.getByRole("button", { name: `看哪些改动：${name}` });
  const pick = async (from: string, to: string) => { await span(from).click(); await page.getByRole("menuitem", { name: to }).click(); await span(to).waitFor(); };
  const none = page.getByText("现在的改动里没有");

  // From a turn that cannot be read, what is not committed is looked in.
  await pick("还没提交的", "本轮改动");
  await asks("src/login/LoginPage.tsx");
  await span("还没提交的").waitFor();
  await head(page, "src/login/LoginPage.tsx").waitFor();
  assert.equal(await none.count(), 0);

  // In neither: said, on the span the person was on; gone once the file is there, with nothing jumping to it.
  await asks("docs/nowhere.md");
  await page.getByRole("status").filter({ hasText: "现在的改动里没有 nowhere.md" }).waitFor();
  await span("还没提交的").waitFor();
  const list = page.getByRole("region", { name: "改了哪些行" });
  await list.evaluate((element: Element) => { element.scrollTop = 0; });
  await set("changes:uncommitted", changes([css, tsx, file("docs/nowhere.md", patchOf(1, ["+here"]))]));
  await head(page, "docs/nowhere.md").waitFor();
  await none.waitFor({ state: "detached" });
  assert.equal(await list.evaluate((element: Element) => element.scrollTop), 0);

  // The branch was cut short: it may hold the file, so the page stands on it, where that is written.
  await set("changes:branch", changes(many(0), { truncated: true }));
  await asks("docs/elsewhere.md");
  await span("这条分支的").waitFor();
  await page.getByText("还有", { exact: true }).waitFor();
  assert.equal(await none.count(), 0);

  // What is not committed cannot be read: the page stands there and says why.
  await set("changes:uncommitted", changes([], { unavailable: "这一版还读不到" }));
  await set("changes:branch", changes([css]));
  await asks("docs/third.md");
  await span("还没提交的").waitFor();
  await page.getByText("这一版还读不到").waitFor();
  assert.equal(await none.count(), 0);
});

test("a file asked for by name: asked again before the search is over keeps where the person was; one the service could not read is not called missing", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "changes" }, { "changes:branch": undefined }));
  const asks = (path: string) => page.evaluate((wanted: string) => (window as any).h.setProps({ file: { path: wanted } }), path);
  const set = (key: string, value: unknown) => page.evaluate(([name, read]: [string, unknown]) => (window as any).h.set(name, read), [key, value] as [string, unknown]);
  const span = (name: string) => page.getByRole("button", { name: `看哪些改动：${name}` });
  const none = page.getByText("现在的改动里没有");

  // The branch is still being read when the second one is asked for.
  await span("还没提交的").waitFor();
  await asks("docs/nowhere.md");
  await span("这条分支的").waitFor();
  await asks("docs/other.md");
  await set("changes:branch", changes([css]));
  await page.getByRole("status").filter({ hasText: "现在的改动里没有 other.md" }).waitFor();
  await span("还没提交的").waitFor();

  // The service says it did not read these: the page stands where that is written.
  await set("changes:uncommitted", { ...changes([css]), unread: ["docs/locked.md", "vendor/"] });
  const locked = page.getByRole("note", { name: "docs/locked.md，没读到" });
  for (const path of ["docs/locked.md", "vendor/lib/a.js"]) {
    await asks(path);
    await page.waitForTimeout(300);
    await span("还没提交的").waitFor();
    await locked.waitFor();
    await page.getByRole("note", { name: "vendor/，没读到" }).waitFor();
    assert.equal(await none.count(), 0);
  }
  await locked.focus();
  await page.getByRole("tooltip").filter({ hasText: "没读到" }).waitFor();
});

test("the say box: 取消, and Esc, take what was written with them", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css, tsx]) }));
  const pick = (words: string) => number(page, "src/login/LoginPage.tsx", words).click();
  const written = () => box(page).getByRole("textbox").inputValue();
  for (const leave of [() => box(page).getByRole("button", { name: "取消" }).click(), () => page.keyboard.press("Escape")]) {
    await pick("noValidate");
    await page.keyboard.type("半句");
    await leave();
    await box(page).waitFor({ state: "detached" });
    assert.equal((await calls(page, "point")).at(-1)![0], null);
    await pick("Brand");
    assert.equal(await written(), "");
    await box(page).getByRole("button", { name: "取消" }).click();
  }
  // What is on its way is not taken back with the box: it comes back if it does not get through.
  await pick("noValidate");
  await page.evaluate(() => { Object.assign((window as any).h, { holdSay: true, refuse: "现在发不出去" }); });
  await page.keyboard.type("发出去的话");
  await page.keyboard.press("Enter");
  await box(page).getByRole("button", { name: "取消" }).click();
  await box(page).waitFor({ state: "detached" });
  await page.evaluate(() => { const h = (window as any).h; h.answerSay(); h.holdSay = false; });
  await pick("Brand");
  assert.equal(await written(), "发出去的话");
});

test("preview: Esc from outside the say box takes its words only while the box is open", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }));
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  const picking = page.getByRole("button", { name: "选取元素" }), still = page.getByRole("img", { name: "定住的画面" });
  const written = () => box(page).getByRole("textbox").inputValue();
  /** Picks the element and leaves the keys outside the box, by a press on the picture. */
  const pick = async () => {
    await picking.click();
    await still.waitFor();
    const at = await still.boundingBox();
    await page.mouse.move(at.x + 190, at.y + 560, { steps: 3 });
    await page.getByText("登录 342 × 44").waitFor();
    await page.mouse.down(); await page.mouse.up();
    await box(page).waitFor();
  };
  const outside = async () => { const at = await still.boundingBox(); await page.mouse.click(at.x + 20, at.y + 20); };
  await pick();
  await page.keyboard.type("半句");
  await outside();
  await page.keyboard.press("Escape");
  await still.waitFor({ state: "detached" });
  await pick();
  assert.equal(await written(), "");
  // Nothing picked yet, the words belong to an earlier place and were not taken back: Esc only ends the picking.
  await page.keyboard.type("另外半句");
  await picking.click();
  await still.waitFor({ state: "detached" });
  await picking.click();
  await still.waitFor();
  await page.keyboard.press("Escape");
  await still.waitFor({ state: "detached" });
  await pick();
  assert.equal(await written(), "另外半句");
  // The Esc that drops the input method's candidates is its own: the box and the words stay.
  await box(page).getByRole("textbox").evaluate((element: Element) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true })));
  await new Promise(done => setTimeout(done, 200));
  assert.equal(await box(page).count(), 1);
  assert.equal(await written(), "另外半句");
});

test("changes: 200 files and 10000 lines come at once, draw few rows, and the place being read does not move when lines are written above it", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes(many(0), { truncated: true }) }));
  // The session's own count of what is not committed is 3: it gives no number beyond the 200 listed.
  await page.getByText("还有", { exact: true }).waitFor();
  await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, changes: { files: 212, added: 1, removed: 1 } });
  await page.getByText("还有 12 个文件", { exact: true }).waitFor();
  const list = page.getByRole("region", { name: "改了哪些行" });
  assert.ok(await list.locator("[data-line]").count() < 120, "too many rows in the page");
  await list.evaluate((element: HTMLElement) => { element.scrollTop = 40 * 1 + 24 * 3000; });
  const first = () => list.evaluate((element: HTMLElement) => { const top = element.getBoundingClientRect().top; return [...element.querySelectorAll<HTMLElement>("[data-line]")].find(row => row.getBoundingClientRect().top >= top - 1)?.textContent ?? ""; });
  await until(async () => /part \d\d/.test(await first()), "not scrolled");
  const before = await first();
  const started = Date.now();
  await page.evaluate((next: unknown) => (window as any).h.set("changes:uncommitted", next), changes(many(30), { truncated: true, tree: "tree-2" }));
  await until(async () => (await list.evaluate((element: HTMLElement) => element.scrollTop)) > 40 + 24 * 3000, "the place did not move with the rows");
  assert.equal((await first()).replace(/^\d+/, ""), before.replace(/^\d+/, ""));
  assert.ok(Date.now() - started < 2000);
});

test("changes: what is being written about does not move; the newer ones come when asked", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  await number(page, "src/login/login.css", "min-height: 100dvh").click();
  await box(page).waitFor();
  await page.evaluate((next: unknown) => (window as any).h.set("changes:uncommitted", next), changes([file("src/login/login.css", patchOf(1, ["+rewritten"]))], { tree: "tree-2" }));
  const newer = page.getByRole("button", { name: "有新改动" });
  await newer.waitFor();
  await page.getByText("min-height: 100dvh;").waitFor();
  assert.equal(await page.getByText("rewritten").count(), 0);
  await newer.click();
  await page.getByText("rewritten").waitFor();
});

const offered = { available: true, turnId: "turn-1", files: 2, paths: ["src/login/login.css", "src/login/LoginPage.tsx"], kept: [] as Array<{ path: string; why: string }>, running: [] as unknown[] };
const putBack = { available: false, reason: "这一轮已经撤销了。", restore: { undoId: "u9", at: "2026-01-01T00:00:00Z", files: 2 } };
const changed = (page: any, undo: unknown, more: Record<string, unknown> = {}) => page.evaluate((next: unknown) => (window as any).h.set("changes:uncommitted", next), changes([css], { undo, ...more }));
const asking = (page: any) => page.getByRole("group", { name: "撤销本轮前" });
const listed = (page: any) => asking(page).getByRole("list", { name: "会退回的文件" }).getByRole("listitem").allTextContents();

test("changes: 撤销本轮 names what goes back before it does, also when nothing stays; 恢复 sends the files as they are read now", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: offered }) }));
  await page.getByRole("button", { name: "撤销本轮" }).click();
  await asking(page).getByText("会退回这些，可能有你自己改的").waitFor();
  assert.deepEqual(await listed(page), offered.paths);
  assert.deepEqual(await calls(page, "undo"), [], "undone at the first press");
  await asking(page).getByRole("button", { name: "不撤" }).click();
  await page.getByRole("button", { name: "撤销本轮" }).click();
  await asking(page).getByRole("button", { name: "撤销这 2 个" }).click();
  await until(async () => (await calls(page, "undo")).length === 1, "not undone");
  assert.deepEqual(await calls(page, "undo"), [[{ turnId: "turn-1", expectedTree: "tree-1", include: [] }]]);
  // The files change again after the undo: 恢复 is sent with what is read now, not with what the undo left.
  await changed(page, putBack, { tree: "tree-12" });
  await page.getByRole("status").filter({ hasText: "已撤销 2 个文件" }).waitFor();
  // A check that ran after the undo is said beside it; one from before is not.
  const checked = (staleSinceChange: boolean) => page.evaluate((next: unknown) => (window as any).h.set("processes", next), { ...processes, check: { command: "npm test", passed: false, staleSinceChange } });
  await checked(false); await page.getByText("检查没过").waitFor();
  assert.equal(await page.getByRole("status").filter({ hasText: "已撤销 2 个文件" }).count(), 1);
  await checked(true); await page.getByText("检查没过").waitFor({ state: "detached" });
  assert.equal(await page.getByText("还没重跑检查").count(), 0);
  await page.getByRole("button", { name: "恢复" }).click();
  await until(async () => (await calls(page, "restore")).length === 1, "not restored");
  assert.deepEqual((await calls(page, "restore"))[0], [{ undoId: "u9", expectedTree: "tree-12" }]);
});

test("changes: a file that would go back can be left, both names of a move together; a service that cannot leave one says so", { skip, timeout: 60_000 }, async t => {
  const paths = ["src/a.ts", "src/b.ts", "src/old.ts", "src/new.ts"];
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: { ...offered, files: 4, paths, moved: [{ from: "src/old.ts", to: "src/new.ts" }], kept: [{ path: "m.ts", why: "mixed" }] } }) }));
  await page.getByRole("button", { name: "撤销本轮" }).click();
  const rows = asking(page).getByRole("list", { name: "会退回的文件" });
  assert.deepEqual(await rows.getByRole("listitem").allTextContents(), ["src/a.ts", "src/b.ts", "src/old.ts → src/new.ts"]);
  assert.deepEqual(await Promise.all((await rows.getByRole("checkbox").all()).map(box => box.isChecked())), [true, true, true]);
  for (const box of await rows.getByRole("checkbox").all()) await box.uncheck();
  assert.equal(await asking(page).getByRole("button", { name: "撤销这 0 个" }).isDisabled(), true);
  await rows.getByRole("checkbox", { name: "src/b.ts" }).check();
  await asking(page).getByRole("button", { name: "撤销这 1 个" }).click();
  await until(async () => (await calls(page, "undo")).length === 1, "not undone");
  assert.deepEqual((await calls(page, "undo"))[0], [{ turnId: "turn-1", expectedTree: "tree-1", include: [], exclude: ["src/a.ts", "src/old.ts", "src/new.ts"] }]);
  // A service from before: nothing is undone, it is said, and the files that go back are only listed.
  await page.evaluate(() => { (window as any).h.noExclude = true; });
  await page.getByRole("button", { name: "撤销本轮" }).click();
  await rows.getByRole("checkbox", { name: "src/a.ts" }).uncheck();
  await asking(page).getByRole("button", { name: "撤销这 3 个" }).click();
  await page.getByRole("alert").filter({ hasText: "不能单独留下文件，什么都没退" }).waitFor();
  await rows.getByRole("checkbox").first().waitFor({ state: "detached" });
  assert.equal(await rows.getByRole("checkbox").count(), 0);
  assert.equal(await asking(page).getByRole("button", { name: "撤销这 4 个" }).isDisabled(), true);
  await asking(page).getByRole("button", { name: "看过了" }).click();
  await asking(page).getByRole("button", { name: "撤销这 4 个" }).click();
  await until(async () => (await calls(page, "undo")).length === 3, "not undone without the field");
  assert.deepEqual((await calls(page, "undo"))[2], [{ turnId: "turn-1", expectedTree: "tree-1", include: [] }]);
});

test("changes: only a reason that can change by itself is asked about again, ten seconds apart and only while seen", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  await page.clock.install();
  const withheld = (reason: string) => changed(page, { available: false, reason, restore: null });
  const asked = async () => (await calls(page, "again")).length;
  await withheld("这一轮没有改过文件。");
  const grey = page.getByRole("button", { name: "撤销本轮" });
  await until(async () => await grey.getAttribute("aria-description") === "这一轮没有改过文件。", "the reason is not on the button");
  let before = await asked();
  await page.clock.fastForward(60_000);
  assert.equal(await asked(), before, "a reason that stays was asked about again");
  await withheld("它开的命令还在跑：node（进程 123）。停掉以后才能撤销。");
  await until(async () => /进程 123/.test(await grey.getAttribute("aria-description") ?? ""), "the reason is not on the button");
  before = await asked();
  await page.clock.runFor(1_000);
  assert.equal(await asked(), before, "asked at once");
  await page.clock.runFor(1_000);
  await until(async () => await asked() === before + 1, "not asked soon");
  await page.clock.runFor(7_000);
  assert.equal(await asked(), before + 1, "asked again too soon");
  await page.clock.runFor(1_500);
  await until(async () => await asked() === before + 2, "not asked again");
  await page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, get: () => true })`);
  before = await asked();
  await page.clock.runFor(30_000);
  assert.equal(await asked(), before, "asked while the page is not seen");
});

test("changes: a check that did not pass is not ticked, nor one that is out of date", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { processes: { ...processes, check: { command: "npm test -- login", passed: false, staleSinceChange: false } } }));
  const line = page.getByRole("button", { name: "检查没过" });
  await line.waitFor();
  assert.deepEqual([await line.locator("svg.lucide-check").count(), await line.locator("svg.lucide-x").count()], [0, 1]);
  // What was run is there once the line is pressed.
  await line.click();
  await page.getByText("npm test -- login", { exact: true }).waitFor();
  await page.evaluate((next: unknown) => (window as any).h.set("processes", next), { ...processes, check: { command: "npm test -- login", passed: true, staleSinceChange: true } });
  const stale = page.getByRole("button", { name: "改过以后还没重跑检查" });
  await stale.waitFor();
  assert.equal(await stale.locator("svg.lucide-check").count(), 0);
});

test("a check whose failures the old code has too says so after 检查没过 and keeps it red; where that is not known nothing is added", { skip, timeout: 60_000 }, async t => {
  const names = Array.from({ length: 7 }, (_, n) => `登录页 › 第 ${n + 1} 条`), words = "旧代码上跑，这 7 条也没过";
  const failed = { command: "npm test", passed: false, staleSinceChange: false };
  // The same command once on the code and then on the old code, and another one.
  const ran = (entryId: string, command: string, check: boolean) => ({ entryId, command, state: "completed", exitCode: 0, startedAt: null, endedAt: null, turnId: "turn-1", nativeItemId: entryId, check });
  const given = { ...processes, services: [], check: { ...failed, failedOnOldToo: { count: 7, names, runs: [{ nativeItemId: "c1", count: 7, names }] } },
    commands: [ran("c1", "npm test 2>&1 | tail -20", false), ran("c2", "cd .local/before && npm test", false), ran("c3", "npm run lint", true)] };
  const output = (text: string) => ({ output: `${text}\n`, cut: false });
  const page = await open(t, { ...scene({}, { processes: given }), outputs: { c1: output("on the code"), c2: output("on the old code"), c3: output("lint") } });
  const line = page.getByRole("button", { name: /检查没过/ }), half = line.getByText(words);
  await half.waitFor();
  const colour = (on: any) => on.evaluate((element: Element) => getComputedStyle(element).color);
  assert.notEqual(await colour(half), await colour(line.locator("svg").first()), "the half is not red");
  // Where the buttons leave it less room the half is cut and said whole on the way over it; narrower still the buttons go under and nothing runs off.
  // How wide that is goes by the fonts: looked for, from a wide pane down.
  const beside = page.getByRole("button", { name: "提交并创建 PR" });
  let cut = false;
  for (let side = 640; side >= 360 && !cut; side -= 6) {
    await page.setViewportSize({ width: 420 + side, height: 700 });
    const [a, b] = [await line.boundingBox(), await beside.boundingBox()];
    cut = Math.abs(a!.y + a!.height / 2 - b!.y - b!.height / 2) < 4 && await half.evaluate((element: HTMLElement) => element.scrollWidth > element.clientWidth);
  }
  assert.equal(cut, true, "cut while the buttons stand beside it");
  assert.equal(await half.getAttribute("title"), words);
  await page.setViewportSize({ width: 420 + 331, height: 700 });
  for (const on of [half, page.getByRole("button", { name: "提交并创建 PR" })]) assert.equal(await on.evaluate((element: HTMLElement) => element.getBoundingClientRect().right <= document.documentElement.clientWidth), true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("tab", { name: "PR" }).click();
  await page.getByRole("region", { name: "PR" }).getByText(`检查没过，${words}`).waitFor();
  await page.getByRole("tab", { name: "终端" }).click();
  const left = page.getByRole("navigation", { name: "终端" }), out = page.getByRole("region", { name: "命令的输出" }), list = out.getByRole("list", { name: "旧代码上也没过的" });
  await left.getByText(words).waitFor();
  // Opened, the line shows the run on the code, not the one on the old code that came after it.
  await left.getByRole("button", { name: /全部测试/ }).click();
  await out.getByText("on the code").waitFor();
  assert.equal(await list.getByRole("listitem").count(), 5);
  await out.getByRole("button", { name: "还有 2 条" }).click();
  assert.equal(await list.getByRole("listitem").count(), 7);
  // Read, it does not turn by itself when the code changes and nothing is said any more.
  const set = (next: unknown) => page.evaluate((value: unknown) => (window as any).h.set("processes", value), next);
  await set({ ...given, check: { ...given.check, staleSinceChange: true } });
  await list.waitFor({ state: "detached" });
  await out.getByText("on the code").waitFor();
  await set(given); await list.waitFor();
  await out.getByRole("button", { name: /第 1 遍/ }).click();
  await page.getByRole("menuitem", { name: /第 2 遍/ }).click();
  await out.getByText("on the old code").waitFor();
  assert.equal(await list.count(), 0);
  // Another command: nothing of the first stays over its output, however often one turns between them.
  for (const at of [1, 2]) {
    await left.getByRole("button", { name: /全部测试/ }).click(); await list.waitFor();
    await left.getByRole("button", { name: /查写法/ }).click(); await out.getByText("lint", { exact: true }).waitFor();
    assert.equal(await list.count(), 0, `turn ${at}`);
    assert.equal(await out.getByRole("button", { name: "看全原话" }).count(), 1, `turn ${at}`);
  }
  // A run that comes after takes over from the one the press opened.
  await left.getByRole("button", { name: /全部测试/ }).click(); await out.getByText("on the code").waitFor();
  await set({ ...given, commands: [...given.commands, ran("c4", "npm test", false)] });
  await out.getByRole("button", { name: /第 3 遍/ }).waitFor();
  await set(given);
  // Not given: nothing is said of the old code, on any of the three.
  await left.getByRole("button", { name: /全部测试/ }).click(); await list.waitFor();
  await page.evaluate((next: unknown) => (window as any).h.set("processes", next), { ...given, check: failed });
  await list.waitFor({ state: "detached" });
  assert.equal(await page.getByText(/旧代码上跑/).count(), 0);
  await page.getByRole("tab", { name: "PR" }).click();
  await page.evaluate((next: unknown) => (window as any).h.set("processes", next), { ...given, check: failed });
  await page.getByRole("region", { name: "PR" }).getByText(/检查没过/).filter({ hasNotText: "旧代码" }).waitFor();
  await page.getByRole("tab", { name: "改动" }).click();
  await line.waitFor();
  assert.equal(await page.getByText(/旧代码/).count(), 0);
});

test("changes: what stays is listed with why and what cannot be told apart can be taken too; a refusal brings the list as it is now", { skip, timeout: 60_000 }, async t => {
  const kept = [{ path: "a.ts", why: "mixed" }, { path: "b.ts", why: "later" }, { path: "big.bin", why: "unsaved" }];
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: { ...offered, kept, running: [{ pid: 9, name: "node", since: "2026-01-01T00:00:00Z", port: 5173 }] } }) }));
  await page.getByText("检查通过").waitFor();
  await page.getByRole("button", { name: "撤销本轮" }).click();
  const asked = asking(page);
  for (const words of ["分不清是它改的还是你改的", "这一轮结束后又被改过", "没有原样可退", "它的服务还开着（node :5173），撤完可能又写文件"]) await asked.getByText(words).waitFor();
  assert.equal(await yellow(asked.getByText("它的服务还开着")), false, "a sentence in yellow");
  const also = asked.getByRole("checkbox", { name: "a.ts 也退掉" });
  assert.deepEqual([await asked.getByRole("checkbox", { checked: false }).count(), await also.isChecked()], [1, false]);
  await also.check();
  await asked.getByRole("button", { name: "撤销这 3 个" }).waitFor();
  // The files moved on between the look and the press.
  await page.evaluate(() => { (window as any).h.refuseUndo = "文件又变了，看过新的名单再撤。"; });
  await asked.getByRole("button", { name: "撤销这 3 个" }).click();
  await page.getByRole("alert").filter({ hasText: "文件又变了" }).waitFor();
  await changed(page, { ...offered, paths: [...offered.paths, "src/new.ts"], kept: [] }, { tree: "tree-2" });
  await until(async () => (await listed(page)).length === 3, "the list stayed as it was");
  assert.deepEqual(await listed(page), [...offered.paths, "src/new.ts新"]);
  await page.evaluate(() => { (window as any).h.refuseUndo = null; });
  await asked.getByRole("button", { name: "看过了" }).click();
  await asked.getByRole("button", { name: "撤销这 3 个" }).click();
  await until(async () => (await calls(page, "undo")).length === 2, "not undone");
  assert.deepEqual((await calls(page, "undo"))[1], [{ turnId: "turn-1", expectedTree: "tree-2", include: [] }]);
});

test("changes: where it cannot be undone the button stays, greyed, with why on it, asked again while shown; files not read are marked", { skip, timeout: 60_000 }, async t => {
  const why = "它开的命令还在跑：node（进程 123）。停掉以后才能撤销或恢复。";
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: { available: false, reason: why, restore: null }, unread: ["secret/key.pem"] }) }));
  await page.getByRole("note", { name: "secret/key.pem，没读到" }).waitFor();
  const undo = page.getByRole("button", { name: "撤销本轮" });
  assert.equal(await undo.getAttribute("aria-disabled"), "true");
  assert.equal(await page.getByText(why).count(), 0, "written out on the page");
  // Grey, the keyboard still reaches it; pressing writes why on the page.
  await reasonOf(page, undo, why);
  await page.keyboard.press("Enter");
  await page.getByRole("status").filter({ hasText: why }).waitFor();
  assert.equal(await asking(page).count(), 0);
  await page.clock.install();
  await changed(page, { available: false, reason: why, restore: null }, { tree: "tree-2" });
  const before = (await calls(page, "again")).length;
  await page.clock.fastForward(10_100);
  await until(async () => (await calls(page, "again")).length > before, "the reason was not asked about again");
  await changed(page, offered);
  // Pressed above and waited since: the box opens by itself.
  await asking(page).waitFor();
  assert.deepEqual(await calls(page, "undo"), []);
});

test("提交并创建 PR: pressed once it stays pressed over the tabs until its Turn is over; changes not read are not none", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "pr" }, { "changes:branch": changes([], { unavailable: "这个目录现在读不了。" }) }));
  await page.clock.install();
  const tab = page.getByRole("region", { name: "PR" });
  await tab.getByText("改动没读到").waitFor();
  assert.equal(await tab.getByText("0 个文件").count(), 0);
  await tab.getByRole("button", { name: "提交并创建 PR" }).click();
  await page.getByRole("tab", { name: "改动" }).click();
  await page.getByRole("button", { name: "正在开 PR" }).waitFor();
  await page.getByRole("tab", { name: "PR" }).click();
  await tab.getByRole("button", { name: "已经让它去做" }).waitFor();
  assert.equal((await calls(page, "pullRequest")).length, 1);
  // The page draws the new state a moment later, in its own time: waited for before the clock is wound on.
  const activity = async (next: string) => { await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, activity: next }); await new Promise(done => setTimeout(done, 200)); };
  // While a Turn runs it stays pressed, however long.
  await activity("working");
  await page.clock.runFor(120_000);
  assert.equal(await tab.getByRole("button", { name: "已经让它去做" }).count(), 1, "offered again while it is at work");
  // No PR and nothing running any more, seen from another tab: it can be asked again on coming back.
  await page.getByRole("tab", { name: "改动" }).click();
  await activity("idle");
  await page.clock.runFor(31_000);
  await page.getByRole("tab", { name: "PR" }).click();
  await tab.getByRole("button", { name: "提交并创建 PR" }).waitFor();
});

test("changes: the foot says where the pull request is, from the press on, and never loses its button to grey or to nothing", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ own: { ...own, version: 1 } }));
  const line = page.getByRole("group", { name: "PR 走到哪" }), button = (name: string | RegExp) => page.getByRole("button", { name });
  const become = async (more: Record<string, unknown>) => { await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, version: 2, activity: "idle", ...more }); };
  const says = async (words: string) => { await line.getByText(words, { exact: true }).waitFor(); };
  const pull = { number: 7, url: "https://example.test/pull/7", state: "open" };
  assert.equal(await line.count(), 0);
  await button("提交并创建 PR").click();
  await says("在核对开好没有");
  assert.deepEqual(await button("正在开 PR").evaluate((element: HTMLButtonElement) => [element.disabled, getComputedStyle(element).opacity]), [false, "1"]);
  await button("正在开 PR").click({ force: true });
  assert.equal((await calls(page, "pullRequest")).length, 1, "a second press");
  await become({ version: 1, activity: "working", waitingYou: true });
  await says("在等你回答");
  await become({ version: 1, activity: "working" });
  await says("正在推代码");
  // The pull request is known while it is still at work, with files not in it yet: not done with.
  await become({ activity: "working", pullRequest: pull });
  await says("正在推代码");
  await become({ pullRequest: pull, changes: { files: 0, added: 0, removed: 0 } });
  // Committed and not pushed reads as pushed does, so it is not said that all is in it.
  await button("看 PR #7").waitFor();
  await line.waitFor({ state: "detached" });
  assert.equal(await page.getByText("都在 PR 里了").count(), 0);
  // Where the service says that all of it was pushed, it is said.
  await become({ pullRequest: pull, changes: { files: 0, added: 0, removed: 0 }, checks: { at: "2020-01-01T00:00:00Z", head: "a".repeat(40), more: 0, conflict: "none", pushed: true, items: [{ name: "unit", status: "success", detailsUrl: null }] } });
  await line.getByText("都在 PR 里了", { exact: true }).waitFor();
  await line.getByText("检查过了 1 / 1", { exact: true }).waitFor();
  const green = () => line.locator('svg[class*="--role-green"]').count(), red = () => line.locator("svg.text-destructive").count();
  assert.equal(await green(), 1);
  // One that did not pass, or a conflict: red, and said as the PR tab says it, whether all is in it or not. Read a while ago: nothing is said.
  const shown = (more: Record<string, unknown>) => ({ at: "2020-01-01T00:00:00Z", head: "a".repeat(40), more: 0, conflict: "none", pushed: true, items: [{ name: "unit", status: "failure", detailsUrl: null }], ...more });
  await become({ pullRequest: pull, changes: { files: 0, added: 0, removed: 0 }, checks: shown({}) });
  await line.getByText("1 项没过", { exact: true }).waitFor();
  assert.deepEqual([await line.getByText("都在 PR 里了").count(), await green(), await red()], [1, 0, 1]);
  await become({ pullRequest: pull, changes: { files: 0, added: 0, removed: 0 }, checks: shown({ pushed: undefined, more: 3 }) });
  await line.getByText("至少 1 项没过", { exact: true }).waitFor();
  assert.deepEqual([await line.getByText("都在 PR 里了").count(), await green(), await red()], [0, 0, 1]);
  await become({ pullRequest: pull, changes: { files: 0, added: 0, removed: 0 }, checks: shown({ conflict: "conflict", items: [{ name: "unit", status: "success", detailsUrl: null }] }) });
  await line.getByText("有冲突", { exact: true }).waitFor();
  assert.deepEqual([await green(), await red()], [0, 1]);
  await become({ pullRequest: pull, changes: { files: 0, added: 0, removed: 0 }, checks: shown({ unread: true }) });
  await line.waitFor({ state: "detached" });
  await become({ pullRequest: pull, changes: { files: 0, added: 0, removed: 0 } });
  await line.waitFor({ state: "detached" });
  assert.equal(await button(/提交并|正在开/).count(), 0);
  // What it does afterwards is not the pull request being opened again.
  await become({ activity: "working", pullRequest: pull, changes: { files: 2, added: 1, removed: 1 } });
  await says("又改了 2 个文件");
  await says("还没进 PR");
  const checks = (items: string[], more = 0) => ({ at: "2026-01-01T00:00:00Z", items: items.map(status => ({ status })), more });
  const clean = { pullRequest: pull, changes: { files: 0, added: 0, removed: 0 } };
  await become({ ...clean, checks: checks(["success", "skipped", "pending"]) });
  await says("检查过了 2 / 3");
  await become({ ...clean, checks: checks([]) });
  await says("检查还没开始");
  // Not counted where only some are named.
  await become({ ...clean, checks: checks(["success"], 3) });
  await line.waitFor({ state: "detached" });
  await become({ pullRequest: pull, problem: "PR 开好了，还有 3 个文件没提交：a、b、c。" });
  await says("还有 3 个文件没进 PR");
  await become({ pullRequest: pull, problem: "推上去了，但后来又改了 3 个文件，还没推。" });
  await says("又改了 3 个文件");
  await button("提交并更新 PR").click();
  await button("正在开 PR").waitFor();
  assert.equal((await calls(page, "pullRequest")).length, 2);
  await become({ version: 3, pullRequest: pull, problem: "PR 没更新成：GitHub 上还是旧的一版。" });
  await says("GitHub 上还是旧的一版。");
  await says("PR 里还是旧的一版，新改的没丢");
  assert.equal(await line.locator("svg.lucide-circle-x").count(), 1);
  await button("再推一次").waitFor();
  await become({ version: 4, pullRequest: pull, problem: "还不知道 PR 更新没有：GitHub 没回话。" });
  await says("还不知道 PR 更新没有：GitHub 没回话。");
  assert.equal(await line.getByText(/旧的一版/).count(), 0, "nobody knows what is in it");
  assert.equal(await line.locator("svg").count(), 0, "not known is not failed");
  await become({ version: 5, problem: "没建成 PR：推送被拒绝。" });
  await says("推送被拒绝。");
  await says("改动都还在");
  await button("再开一次 PR").waitFor();
  assert.equal(await button(/看 PR/).count(), 0);
  await become({ version: 6, pullRequest: { ...pull, state: "merged" } });
  await button("提交并创建 PR").waitFor();
  assert.equal(await line.count(), 0);
  await become({ version: 7, ...clean });
  // Not read this time.
  await become({ version: 7, ...clean, checks: { ...checks(["success"]), unread: true } });
  await button("看 PR #7").waitFor();
  await line.waitFor({ state: "detached" });
  // While it is being ended by way of a pull request, nothing is offered here.
  await become({ version: 7, pullRequest: pull, state: "ending" });
  await line.waitFor({ state: "detached" });
  assert.equal(await button(/提交并|再推|看 PR/).count(), 0);
  // Pushed, then changed, and no pull request came of it.
  await become({ version: 8, problem: "推上去了，但后来又改了 3 个文件，还没推。" });
  await button("再开一次 PR").waitFor();
  await become({ version: 7, ...clean });
  await button("看 PR #7").click();
  await page.getByRole("region", { name: "PR" }).waitFor();
});

test("changes: a press for a pull request that is open already is not taken for done by what stood before it", { skip, timeout: 60_000 }, async t => {
  const pull = { number: 7, url: "https://example.test/pull/7", state: "open" }, clean = { files: 0, added: 0, removed: 0 };
  const behind = { ...own, version: 1, activity: "idle", pullRequest: pull, changes: clean, problem: "PR 没更新成：GitHub 上还是旧的一版。" };
  const page = await open(t, scene({ own: behind }));
  await page.clock.install();
  const line = page.getByRole("group", { name: "PR 走到哪" }), button = (name: string | RegExp) => page.getByRole("button", { name });
  const become = async (more: Record<string, unknown>) => { await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...behind, problem: null, ...more }); await new Promise(done => setTimeout(done, 150)); };
  // All committed and not pushed: asked again, nothing there to commit says it was done.
  await button("再推一次").click();
  await button("正在开 PR").waitFor();
  await become({ version: 2 });
  await button("正在开 PR").waitFor();
  await become({ version: 3, activity: "working" });
  await page.clock.runFor(120_000);
  await become({ version: 4 });
  assert.equal(await line.getByText("都在 PR 里了").count(), 0);
  // Over another tab the press is still looked after: what it is at work at later is not this.
  await page.getByRole("tab", { name: "PR" }).click();
  await page.clock.runFor(31_000);
  await become({ version: 5, activity: "working" });
  await page.getByRole("tab", { name: "改动" }).click();
  await button("看 PR #7").waitFor();
  assert.equal(await button("正在开 PR").count(), 0);
  assert.equal(await page.getByText("都在 PR 里了").count(), 0);
  // Files left beside it: those words stand before the press and do not end it.
  const left = { changes: { files: 2, added: 1, removed: 1 }, problem: "PR 开好了，还有 2 个文件没提交：a、b。" };
  await become({ version: 6, ...left });
  await button("提交并更新 PR").click();
  await button("正在开 PR").waitFor();
  // Said anew by the service since the press: it is over, at once.
  await become({ version: 7, ...left });
  await line.getByText("还有 2 个文件没进 PR").waitFor();
  assert.equal((await calls(page, "pullRequest")).length, 2);
  // A Session that has stopped is not at work: the button does not turn for ever.
  await button("提交并更新 PR").click();
  await line.getByText("在核对更新没有").waitFor();
  await become({ version: 8, activity: "blocked", changes: left.changes });
  await page.clock.runFor(31_000);
  await button("提交并更新 PR").waitFor();
  assert.equal(await button("正在开 PR").count(), 0);
});

test("a pull request's state is in the colour it has on the Task's page: open blue, merged green, closed grey", { skip, timeout: 60_000 }, async t => {
  for (const [state, words, look] of [["open", "开着", "--running"], ["merged", "合了", "--role-green"], ["closed", "关了", "--text-secondary"]] as const) {
    const page = await open(t, scene({ tab: "pr", own: { ...own, pullRequest: { number: 12, url: "https://example.test/pr/12", state } } }));
    const said = page.getByRole("region", { name: "PR" }).getByText(words, { exact: true });
    await said.waitFor();
    assert.equal(await said.evaluate((element: Element) => getComputedStyle(element).color),
      await page.evaluate((name: string) => { const probe = document.createElement("i"); probe.style.color = `var(${name})`; document.body.append(probe); const seen = getComputedStyle(probe).color; probe.remove(); return seen; }, look), words);
  }
});

test("the PR tab: how far it is, one square for each check, those that failed by name, and nothing said that is not known", { skip, timeout: 60_000 }, async t => {
  const pull = { number: 7, url: "https://example.test/pull/7", state: "open" }, clean = { files: 0, added: 0, removed: 0 };
  const made = { ...own, title: "登录页修一下", version: 1, activity: "idle", pullRequest: pull, changes: clean };
  const checks = (statuses: string[], more: Record<string, unknown> = {}) => ({ at: "2020-01-01T02:19:00Z", head: "a".repeat(40), more: 0, conflict: "none",
    items: statuses.map((status, at) => ({ name: `check (${at + 1})`, status, detailsUrl: at === 1 ? null : `https://example.test/checks/${at + 1}` })), ...more });
  const page = await open(t, scene({ tab: "pr", own: { ...made, checks: checks(["failure", "cancelled", "pending", "success", "skipped"]) } }));
  const tab = page.getByRole("region", { name: "PR" }), button = (name: string | RegExp) => tab.getByRole("button", { name });
  const become = async (more: Record<string, unknown>) => { await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...made, ...more }); };
  const status = async (words: string) => { await tab.getByRole("status").getByText(words, { exact: true }).waitFor(); };
  const marks = () => tab.getByRole("list", { name: "走到哪" }).getByRole("img").evaluateAll((all: Element[]) => all.map(each => each.getAttribute("aria-label")));
  // Looked at with the pointer elsewhere: under it the button has another colour.
  const primary = async () => { await page.mouse.move(0, 0); return button("在 GitHub 打开").evaluate((element: Element) => { const probe = document.createElement("i"); probe.style.color = "var(--brand)"; document.body.append(probe); const ink = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(element).backgroundColor === ink; }); };

  await status("2 项没过");
  await tab.getByRole("heading", { name: "登录页修一下" }).waitFor();
  assert.deepEqual(await marks(), ["做：完", "检查：没过"]);
  await tab.getByRole("img", { name: "5 项检查：2 项没过，1 项在跑，2 项过了" }).waitFor();
  assert.deepEqual(await tab.locator("[data-check]").evaluateAll((all: Element[]) => all.map(each => each.getAttribute("data-check"))), ["failure", "cancelled", "pending", "success", "skipped"]);
  // Only what failed is listed, one cancelled among them; the rest is one line until it is opened.
  const bad = tab.getByRole("list", { name: "没过的检查" }).getByRole("listitem");
  assert.deepEqual((await bad.allInnerTexts()).map((row: string) => row.split("\n").map(line => line.trim()).filter(Boolean)), [["check (1)", "看哪里错"], ["check (2)", "取消了"]]);
  await button("过了 2 项").click();
  assert.deepEqual(await tab.getByRole("list", { name: "过了的检查" }).getByRole("listitem").evaluateAll((all: Element[]) => all.map(each => each.textContent)), ["check (4)", "check (5)跳过了"]);
  await button("在 GitHub 打开").click();
  assert.deepEqual(await calls(page, "openExternal"), [["https://example.test/pull/7"]]);
  // Not said to be all pushed: what this machine counts may hold more than the pull request does.
  assert.equal(await tab.getByText(/个文件/).count(), 0);
  await become({ checks: checks(["failure", "success"], { pushed: true }) });
  await tab.getByText("1 个文件").last().waitFor();
  assert.equal(await button(/合进主线|自动合|让它/).count(), 0);

  await become({ checks: checks(["pending", "success", "success"]) });
  await status("在检查");
  await tab.getByText("2 / 3", { exact: true }).waitFor();
  assert.deepEqual(await marks(), ["做：完", "检查：在跑"]);
  // Nothing begun is not all passed.
  await become({ checks: checks([]) });
  await tab.getByText("检查还没开始", { exact: true }).waitFor();
  assert.deepEqual([await tab.getByText(/过了/).count(), await tab.locator("[data-check]").count(), await primary()], [0, 0, false]);
  // More than are listed: only what is known of them is counted.
  await become({ checks: checks(["failure", "failure"], { more: 9 }) });
  await status("至少 2 项没过");
  await tab.getByText("还有 9 项没列").waitFor();
  assert.equal(await button(/^过了/).count(), 0);
  // Whether it conflicts not known yet: neither that it does not, nor that it is the person's turn.
  await become({ checks: checks(["success", "success"], { conflict: "unknown" }) });
  await tab.getByText("在看有没有冲突", { exact: true }).waitFor();
  assert.deepEqual([await tab.getByText(/没冲突|等你/).count(), await primary()], [0, false]);
  await become({ checks: checks(["success", "success"], { conflict: "conflict" }) });
  await status("有冲突");
  assert.deepEqual(await marks(), ["做：完", "检查：完", "合进主线：没过"]);
  // All passed is not said to be the person's turn while the service does not say that all was pushed.
  await become({ checks: checks(["success", "success"]) });
  await status("都过了");
  assert.deepEqual([await tab.getByText(/等你/).count(), await primary(), await tab.getByText(/个文件/).count()], [0, false, 0]);
  // All pushed and nobody at work: the person's turn. Nobody else has looked, so the button is not the white one.
  const pushed = checks(["success", "success"], { pushed: true });
  await become({ checks: pushed });
  await status("等你");
  assert.deepEqual(await marks(), ["做：完", "检查：完", "合进主线：等你"]);
  assert.equal(await primary(), false);
  await tab.getByText("1 个文件").last().waitFor();
  const lookedOver = { id: "r1", state: "done", by: { model: "gpt", name: "GPT" }, startedAt: "2020-01-01T00:00:00Z", endedAt: null, found: 0, open: 0, changedSince: 0 };
  await become({ checks: pushed, review: lookedOver });
  await until(primary, "looked over and all passed, the one thing left to do is not the white button");
  // Still a draft: not to be merged, so never the person's turn, and said so where the merge would be.
  const draftNote = () => tab.getByText("还是草稿", { exact: true }).count();
  await become({ checks: { ...pushed, draft: true }, review: lookedOver });
  await status("草稿");
  assert.deepEqual(await marks(), ["做：完", "审：GPT，没挑出毛病", "检查：完"]);
  assert.deepEqual([await draftNote(), await tab.getByText(/等你|都过了/).count() - await tab.getByText("2 项都过了", { exact: true }).count()], [1, 0]);
  await until(async () => !await primary(), "a draft has the white button");
  await become({ checks: checks(["pending", "success"], { draft: true }) });
  await status("草稿");
  assert.deepEqual([await marks(), await draftNote()], [["做：完", "检查：在跑"], 1]);
  // What is wrong is said first; a conflict is what 合进主线 then tells of.
  await become({ checks: checks(["failure", "success"], { draft: true }) });
  await status("1 项没过");
  assert.equal(await draftNote(), 1);
  await become({ checks: checks(["success"], { draft: true, conflict: "conflict" }) });
  await status("有冲突");
  assert.deepEqual([await marks(), await draftNote()], [["做：完", "检查：完", "合进主线：没过"], 0]);
  // Not read this time: said as that, and what was read of it stays.
  await become({ checks: checks(["success"], { draft: true, unread: true }) });
  await status("没读到");
  assert.equal(await draftNote(), 1);
  // Left to do here, or somebody still at it: not yet.
  for (const more of [{ activity: "working" }, { activity: "unknown" }, { activity: "blocked" }, { helpersAtWork: true }, { changes: { files: 1, added: 1, removed: 0 } }, { changes: null },
    { review: { ...lookedOver, state: "looking" } }, { problem: "PR 没更新成：推送被拒绝了。" }]) {
    await become({ checks: pushed, review: lookedOver, ...more });
    await status("都过了");
    // A button's colour changes over a moment.
    await until(async () => !await primary(), `still the white button with ${JSON.stringify(more)}`);
  }
  // Said not to have got there: what this machine counts is not the pull request's.
  await become({ problem: "PR 没更新成：推送被拒绝了。", checks: checks(["success", "success"]) });
  await tab.getByText("改动", { exact: true }).waitFor();
  assert.equal(await tab.getByText(/个文件/).count(), 0);

  // Not read: the old stays, with its time, and it can be asked for once more.
  await become({ checks: checks(["failure", "success"], { unread: true }) });
  await status("没读到");
  await tab.getByText(/^看到的是 .*10:19 的$/).waitFor();
  assert.equal(await tab.locator("[data-check]").count(), 2);
  await page.evaluate(() => { (window as any).h.holdChecks = true; });
  await button("重试").click();
  await button("正在读").click({ force: true });
  assert.equal((await calls(page, "checks")).length, 1, "a second press");
  await page.evaluate(() => { (window as any).h.refuseChecks = "现在连不上服务，没有做。"; (window as any).h.answerChecks(); });
  await tab.getByRole("alert").filter({ hasText: "现在连不上服务" }).waitFor();
  await button("重试").waitFor();
  // Asked again, and read by itself before the answer: a refusal that comes then is not kept either.
  await button("重试").click();
  await become({ checks: checks(["success"]) });
  await status("都过了");
  await page.evaluate(() => (window as any).h.answerChecks());
  await become({ checks: checks(["failure", "success"], { unread: true }) });
  await status("没读到");
  await button("重试").waitFor();
  assert.equal(await tab.getByRole("alert").count(), 0);
  await button("重试").click();
  await page.evaluate(() => (window as any).h.answerChecks());
  await tab.getByRole("alert").filter({ hasText: "现在连不上服务" }).waitFor();
  // Read since: the refusal does not come back the next time the reading fails.
  await become({ checks: checks(["success"]) });
  await status("都过了");
  await become({ checks: checks(["success"], { unread: true }) });
  await status("没读到");
  assert.equal(await tab.getByRole("alert").count(), 0);
  // Just started, or a service from before it said: not read, and never all passed.
  await become({ checks: checks([], { at: null, conflict: "unknown" }) });
  await tab.getByText("还没读到检查", { exact: true }).waitFor();
  await button("重试").waitFor();
  await become({});
  await tab.getByText("没读到检查", { exact: true }).waitFor();
  assert.deepEqual([await button("重试").count(), await tab.getByText(/过了|等你/).count()], [0, 0]);

  // Merged: what is changed since goes into another.
  await become({ pullRequest: { ...pull, state: "merged" } });
  await status("合了");
  assert.equal(await button("提交并创建 PR").count(), 0);
  // Nobody to ask to end it: no button. With somebody, it is the one thing left.
  assert.equal(await button("结束会话").count(), 0);
  // As a string: a function written here would be given a name by the compiler that the page does not know.
  await page.evaluate("window.h.setProps({ end: () => { window.h.ended = (window.h.ended ?? 0) + 1; } })");
  await button("结束会话").click();
  assert.equal(await page.evaluate(() => (window as any).h.ended), 1);
  await become({ pullRequest: { ...pull, state: "merged" }, checks: checks(["success", "skipped"]) });
  await tab.getByText("2 项都过了").waitFor();
  assert.equal(await tab.getByRole("list", { name: "没过的检查" }).count(), 0);
  await become({ pullRequest: { ...pull, state: "merged" }, changes: { files: 2, added: 1, removed: 1 } });
  await button("提交并创建 PR").waitFor();
  assert.deepEqual([await tab.getByText(/个文件/).count(), await primary()], [0, false], "what is not in it is not counted as its own");
  // Nobody has looked it over: that place leads to the changes.
  await button(/没审/).click();
  await page.getByRole("button", { name: "看哪些改动：这条分支的" }).waitFor();

  // Asked to send what was changed, and nothing left to commit: until that is said to be done, the files are not counted as the pull request's.
  const sending = await open(t, scene({ tab: "changes", own: { ...made, changes: { files: 2, added: 1, removed: 1 }, checks: checks(["success"]) } }));
  const region = sending.getByRole("region", { name: "PR" });
  await sending.getByRole("button", { name: "提交并更新 PR" }).click();
  await sending.getByRole("tab", { name: /^PR/ }).click();
  await sending.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...made, checks: checks(["success"]) });
  await region.getByText("改动", { exact: true }).waitFor();
  // The branch is read anew with the tab, and until then there is nothing to count either way.
  await sending.waitForTimeout(500);
  assert.equal(await region.getByText(/个文件/).count(), 0);
});

test("what is wrong with a pull request can be had put right from the PR tab; while that goes on it is said and can be stopped, and why it stopped is said", { skip, timeout: 60_000 }, async t => {
  const pull = { number: 7, url: "https://example.test/pull/7", state: "open" };
  const made = { ...own, state: "open", title: "登录页修一下", version: 1, activity: "idle", pullRequest: pull, changes: { files: 0, added: 0, removed: 0 } };
  const checks = (statuses: string[], more: Record<string, unknown> = {}) => ({ at: "2020-01-01T02:19:00Z", head: "a".repeat(40), more: 0, conflict: "none", pushed: true,
    items: statuses.map((status, at) => ({ name: `check (${at + 1})`, status, detailsUrl: null })), ...more });
  const fix = (more: Record<string, unknown> = {}) => ({ what: "checks", state: "changing", round: 2, head: null, rest: null, ...more });
  // A service from before this gives no `pullRequestFix`: nothing is offered.
  const page = await open(t, scene({ tab: "pr", own: { ...made, checks: checks(["failure", "success"]) } }));
  const tab = page.getByRole("region", { name: "PR" }), button = (name: string | RegExp) => tab.getByRole("button", { name });
  const become = async (more: Record<string, unknown>) => { await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...made, ...more }); };
  const status = async (words: string) => { await tab.getByRole("status").getByText(words, { exact: true }).waitFor(); };
  const white = async (name: string) => { await page.mouse.move(0, 0); await page.waitForTimeout(250); return button(name).evaluate((element: Element) => { const probe = document.createElement("i"); probe.style.color = "var(--brand)"; document.body.append(probe); const ink = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(element).backgroundColor === ink; }); };
  const fixes = () => calls(page, "fixPullRequest");
  await status("1 项没过");
  assert.equal(await button(/让它/).count(), 0);

  // Not while the Session works.
  await become({ checks: checks(["failure", "success"]), pullRequestFix: null, activity: "working" });
  await reasonOf(page, button("让它去修"), "它还在干活，停下来再让它修。");
  await button("让它去修").click({ force: true });
  assert.equal((await fixes()).length, 0);
  await become({ checks: checks(["failure", "success"]), pullRequestFix: null });
  assert.deepEqual([await white("让它去修"), await white("在 GitHub 打开")], [true, false]);
  // Refused: the service's words. Taken: not taken twice.
  await page.evaluate(() => { (window as any).h.refuseFix = "它停住了，先放行，再让它修。"; });
  await button("让它去修").click();
  await tab.getByText("它停住了，先放行，再让它修。", { exact: true }).waitFor();
  await page.evaluate(() => { (window as any).h.refuseFix = undefined; });
  await button("让它去修").click();
  await until(async () => (await fixes()).length === 2, "not sent");
  assert.deepEqual((await fixes()).at(-1), ["checks"]);
  // Nor when the list of Sessions is read again with nothing new of it.
  await become({ checks: checks(["failure", "success"]), pullRequestFix: null, lastAt: "2026-01-01T00:00:01Z" });
  await button("让它去修").click({ force: true });
  assert.equal((await fixes()).length, 2);

  // At it: said so whatever GitHub still says of the commit before.
  await become({ checks: checks(["failure", "success"]), pullRequestFix: fix(), activity: "working" });
  await status("在修");
  await tab.getByText("在修，修完推上去再检查", { exact: true }).waitFor();
  await tab.getByText("检查第 2 遍，最多 3 遍", { exact: true }).waitFor();
  assert.equal(await button(/让它/).count(), 0);
  await button("停下").click();
  assert.equal((await calls(page, "stopPullRequestFix")).length, 1);
  // Pushed, and its Turn not over: no longer said to be putting it right, but waiting for what GitHub finds of what it pushed.
  await become({ checks: checks(["pending", "success"], { head: "b".repeat(40) }), pullRequestFix: fix({ head: "b".repeat(40) }), activity: "working" });
  await status("在检查");
  await tab.getByText("推上去了，在等检查", { exact: true }).waitFor();
  await tab.getByText("第 2 遍，在跑", { exact: true }).waitFor();
  assert.equal(await tab.getByText(/在修/).count(), 0);
  await button("停下").waitFor();
  // The third run is the last: it is not said to be sent this one again.
  await become({ checks: checks(["failure", "success"], { head: "b".repeat(40) }), pullRequestFix: fix({ round: 3, head: "b".repeat(40) }), activity: "working" });
  await tab.getByText("还没过", { exact: true }).waitFor();
  assert.equal(await tab.getByText(/再发给它/).count(), 0);
  // A conflict pushed away: nothing left to look for, though it is still at it.
  const merged = fix({ what: "conflict", head: "b".repeat(40) });
  await become({ checks: checks(["pending"], { head: "b".repeat(40), conflict: "unknown" }), pullRequestFix: merged, activity: "working" });
  await tab.getByText("推上去了，在看还有没有冲突", { exact: true }).waitFor();
  await become({ checks: checks(["pending"], { head: "b".repeat(40) }), pullRequestFix: merged, activity: "working" });
  await status("在检查");
  assert.equal(await tab.getByText(/在看还有没有冲突|在解决冲突/).count(), 0);
  // Pushed: which run of the checks these are.
  await become({ checks: checks(["pending", "success"], { head: "b".repeat(40) }), pullRequestFix: fix({ state: "checking", head: "b".repeat(40) }) });
  await status("在检查");
  await tab.getByText("第 2 遍，在跑", { exact: true }).waitFor();
  await tab.getByText("推上去了，在等检查", { exact: true }).waitFor();

  // What GitHub has said of that commit is not waited for any more.
  await become({ checks: checks(["failure", "success"], { head: "b".repeat(40) }), pullRequestFix: fix({ state: "checking", head: "b".repeat(40) }), activity: "working" });
  await tab.getByText("还没过，它停下来就再发给它", { exact: true }).waitFor();
  assert.equal(await tab.getByText("推上去了，在等检查", { exact: true }).count(), 0);

  // Why it goes no further is said while what it was about is still so; it can be asked again.
  await become({ checks: checks(["failure", "success"]), pullRequestFix: fix({ state: "over", round: 3, rest: "limit" }) });
  await tab.getByText("检查跑了三遍还没过，你来定", { exact: true }).waitFor();
  await button("让它去修").waitFor();
  assert.equal(await button("停下").count(), 0);
  await status("等你");
  // Stopped while it is still at this one: that one is finished. Said only of the press: not of whatever it is at later.
  await become({ checks: checks(["failure", "success"]), pullRequestFix: fix(), activity: "working" });
  await button("停下").press("Enter");
  await become({ checks: checks(["failure", "success"]), pullRequestFix: fix({ state: "over", rest: "stopped" }), activity: "working" });
  await tab.getByText("这一遍做完就停", { exact: true }).waitFor();
  await until(async () => tab.evaluate((element: Element) => element === document.activeElement), "the keyboard was dropped");
  await become({ checks: checks(["failure", "success"]), pullRequestFix: fix({ state: "over", rest: "stopped" }) });
  await tab.getByText("停下了，没再往下修", { exact: true }).waitFor();
  await become({ checks: checks(["failure", "success"]), pullRequestFix: fix({ state: "over", rest: "stopped" }), activity: "working" });
  await tab.getByText("停下了，没再往下修", { exact: true }).waitFor();
  await become({ checks: checks(["success", "success"]), pullRequestFix: fix({ state: "over", rest: "stopped" }) });
  await status("等你");
  assert.deepEqual([await tab.getByText(/停下了/).count(), await button(/让它/).count()], [0, 0]);

  // No check began: said only while there is none.
  await become({ checks: checks([]), pullRequestFix: fix({ state: "over", rest: "unseen" }) });
  await tab.getByText("推上去 15 分钟了，检查没开始", { exact: true }).waitFor();
  await become({ checks: checks(["success"]), pullRequestFix: fix({ state: "over", rest: "unseen" }) });
  await status("等你");
  assert.equal(await tab.getByText(/检查没开始/).count(), 0);
  await become({ checks: checks(["success"], { conflict: "conflict" }), pullRequestFix: fix({ what: "conflict", state: "over", rest: "limit" }) });
  await tab.getByText("解决了三遍还有冲突，你来定", { exact: true }).waitFor();

  // A conflict is asked for in its own words, and comes before what failed.
  await become({ checks: checks(["failure"], { conflict: "conflict" }), pullRequestFix: null });
  await button("让它解决冲突").click();
  await until(async () => (await fixes()).length === 3, "not sent");
  assert.deepEqual((await fixes()).at(-1), ["conflict"]);
  await become({ checks: checks(["success"], { conflict: "conflict" }), pullRequestFix: fix({ what: "conflict" }), activity: "working" });
  await status("在解决冲突");
  // Asked for and not brought up to date: the service's reason, on this tab too; and before there is one.
  const lost = (what: string) => ({ what, known: true, reason: "other", says: "GitHub 没登录。" });
  await become({ checks: checks(["success"]), pullRequestFix: null, pullRequestFailed: lost("update") });
  await tab.getByText("没推到 PR 上：GitHub 没登录。", { exact: true }).waitFor();
  await become({ pullRequest: null, pullRequestFailed: lost("open") });
  await tab.getByText("没开成 PR：GitHub 没登录。", { exact: true }).waitFor();
  // Put aside: offered, and says why not.
  await become({ state: "kept", checks: checks(["failure"]), pullRequestFix: null });
  await reasonOf(page, button("让它去修"), "这个会话先留着了，接回来再让它修。");
});

test("commits it made and did not push: said on both pages with 更新 PR, and nothing is offered to be put right on the version before", { skip, timeout: 60_000 }, async t => {
  const pull = { number: 7, url: "https://example.test/pull/7", state: "open" };
  const made = { ...own, state: "open", title: "登录页修一下", version: 1, activity: "idle", pullRequest: pull, changes: { files: 0, added: 0, removed: 0 }, pullRequestFix: null };
  const checks = (more: Record<string, unknown> = {}) => ({ at: "2020-01-01T02:19:00Z", head: "a".repeat(40), more: 0, conflict: "conflict", items: [{ name: "unit", status: "failure", detailsUrl: null }], ...more });
  const page = await open(t, scene({ tab: "pr", own: { ...made, checks: checks({ unpushed: true }) } }));
  const tab = page.getByRole("region", { name: "PR" }), update = tab.getByRole("button", { name: "更新 PR", exact: true });
  await tab.getByText("新改的还没推上去", { exact: true }).waitFor();
  await update.waitFor();
  assert.equal(await tab.getByRole("button", { name: /让它/ }).count(), 0);
  const become = async (more: Record<string, unknown>) => { await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...made, ...more }); };
  // While it works it may be about to push; a service that does not say so offers nothing new.
  await become({ checks: checks({ unpushed: true }), activity: "working" });
  await update.waitFor({ state: "detached" });
  await become({ checks: checks() });
  await tab.getByRole("button", { name: "让它解决冲突" }).waitFor();
  assert.deepEqual([await update.count(), await tab.getByText("新改的还没推上去").count()], [0, 0]);
  await become({ checks: checks({ unpushed: true }), pullRequestFix: { what: "conflict", state: "changing", round: 1, head: null, rest: null } });
  await tab.getByRole("button", { name: "停下" }).waitFor();
  assert.equal(await update.count(), 0);
  await become({ checks: checks({ unpushed: true }) });
  await update.click();
  await until(async () => (await calls(page, "pullRequest")).length === 1, "not sent");
  await tab.getByRole("button", { name: "已经让它去做" }).waitFor();

  // The same on 改动, on a page of its own so that nothing was asked for yet.
  const changes = await open(t, scene({ tab: "changes", own: { ...made, checks: checks({ unpushed: true }) } }));
  const line = changes.getByRole("group", { name: "PR 走到哪" });
  await line.getByText("新改的还没推上去", { exact: true }).waitFor();
  await changes.getByRole("button", { name: "看 PR #7" }).waitFor();
  await changes.getByRole("button", { name: "更新 PR", exact: true }).click();
  await until(async () => (await calls(changes, "pullRequest")).length === 1, "not sent");
});

test("a check that failed is opened on this page: its last lines read then, waited for in their place, and said when they cannot be", { skip, timeout: 60_000 }, async t => {
  const address = "https://example.test/checks/1";
  const own_ = { ...own, title: "登录页修一下", version: 1, activity: "idle", changes: { files: 0, added: 0, removed: 0 }, pullRequest: { number: 7, url: "https://example.test/pull/7", state: "open" },
    checks: { at: "2020-01-01T02:19:00Z", head: "a".repeat(40), more: 0, conflict: "none", items: [{ name: "unit", status: "failure", detailsUrl: address }, { name: "lint", status: "success", detailsUrl: null }] } };
  const page = await open(t, scene({ tab: "pr", own: own_ }));
  const tab = page.getByRole("region", { name: "PR" }), button = (name: string) => tab.getByRole("button", { name, exact: true }), log = tab.getByLabel("日志", { exact: true });
  await button("看哪里错：unit").waitFor();
  assert.deepEqual(await calls(page, "checkLog"), [], "asked for before it was opened");

  await page.evaluate(() => { const h = (window as any).h; h.holdLog = true; h.log = { lines: Array.from({ length: 80 }, (_, n) => `line ${n + 1}`), cut: true }; });
  await button("看哪里错：unit").click();
  await tab.getByText("在取", { exact: true }).waitFor();
  assert.deepEqual(await calls(page, "checkLog"), [[address]]);
  await page.evaluate(() => (window as any).h.answerLog());
  await log.waitFor();
  assert.ok((await log.innerText()).includes("line 80"));
  // Where it failed is at the end, and that is what is in sight.
  assert.ok(await log.evaluate((element: Element) => element.scrollHeight > element.clientHeight && element.scrollHeight - element.clientHeight - element.scrollTop < 2), "not at its end");
  await button("在 GitHub 看").click();
  assert.deepEqual(await calls(page, "openExternal"), [[address]]);
  await button("收起：unit").click();
  await log.waitFor({ state: "detached" });
  // Where a line says what failed, it is stood on; a long line is folded, not cut off at the side.
  await page.evaluate(() => { (window as any).h.holdLog = false; (window as any).h.log = { lines: [...Array.from({ length: 30 }, (_, n) => `line ${n + 1}`), "✖ failing tests:", `  AssertionError: ${"很长的一句".repeat(60)}`, ...Array.from({ length: 50 }, (_, n) => `at ${n + 1}`)], cut: true }; });
  await button("看哪里错：unit").click();
  await log.waitFor();
  const stood = await log.evaluate((element: Element) => ({ over: element.querySelector("span")!.getBoundingClientRect().top - element.getBoundingClientRect().top, wide: element.scrollWidth - element.clientWidth }));
  assert.ok(stood.over >= 0 && stood.over < 16 && stood.wide <= 0, JSON.stringify(stood));
  await button("收起：unit").click();
  await log.waitFor({ state: "detached" });

  // Not to be had: the service's words, its own page, and once more.
  await page.evaluate(() => { const h = (window as any).h; h.holdLog = false; h.log = { message: "没取到日志，过一会儿再试。" }; });
  await button("看哪里错：unit").click();
  await tab.getByRole("alert").filter({ hasText: "没取到日志，过一会儿再试。" }).waitFor();
  assert.equal(await log.count(), 0);
  await button("在 GitHub 看").waitFor();
  await page.evaluate(() => { const h = (window as any).h; h.holdLog = true; h.log = { lines: ["it failed here"], cut: false }; });
  await button("重试").press("Enter");
  await button("正在取").press("Enter");
  assert.equal((await calls(page, "checkLog")).length, 4, "a second press");
  await page.evaluate(() => (window as any).h.answerLog());
  await log.getByText("it failed here").waitFor();
  await until(async () => await log.evaluate((element: Element) => element === document.activeElement), "the keyboard was dropped");
  await button("收起：unit").click();

  // Two that share an address are each a row of their own, and the one that passed since is not left behind.
  const show = (items: Array<[string, string]>, at = address) => page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own_, checks: { ...own_.checks, items: items.map(([name, status]) => ({ name, status, detailsUrl: at })) } });
  const rows = () => tab.getByRole("list", { name: "没过的检查" }).getByRole("listitem");
  await show([["cov/patch", "failure"], ["cov/project", "failure"]]);
  await rows().filter({ hasText: "cov/project" }).waitFor();
  await show([["cov/patch", "failure"], ["lint", "failure"], ["cov/project", "success"]]);
  await rows().filter({ hasText: "lint" }).waitFor();
  await show([["lint", "failure"], ["lint", "failure"]]);
  await show([["lint", "failure"]]);
  await until(async () => await rows().count() === 1, "a row was left behind");

  // Not on GitHub: its own page, under its own name, and no asking again.
  await show([["elsewhere", "failure"]], "https://ci.example.org/build/1");
  await page.evaluate(() => { const h = (window as any).h; h.holdLog = false; h.log = { message: "这一项的日志不在 GitHub 上，点开它自己的网页看。" }; });
  await button("看哪里错：elsewhere").click();
  await tab.getByRole("alert").waitFor();
  assert.deepEqual([await button("重试").count(), await button("在 GitHub 看").count(), await button("打开它的网页").count()], [0, 0, 1]);
});

test("提交并创建 PR that was not done: a red cross and the service's words, not in yellow", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "pr" }));
  await page.evaluate(() => { (window as any).h.refusePr = "推送被拒绝了。"; });
  const tab = page.getByRole("region", { name: "PR" });
  await tab.getByRole("button", { name: "提交并创建 PR" }).click();
  const said = tab.getByRole("alert").filter({ hasText: "推送被拒绝了。" });
  await said.waitFor();
  assert.deepEqual([await yellow(said), await said.locator("svg.lucide-x").count()], [false, 1]);
  // No answer: it may have been done, so no cross says it was not.
  await page.evaluate(() => { (window as any).h.refusePr = { message: "服务没有回话。", unanswered: true }; });
  await tab.getByRole("button", { name: "提交并创建 PR" }).click();
  const unsure = tab.getByRole("alert").filter({ hasText: "服务没有回话。" });
  await unsure.waitFor();
  assert.deepEqual([await unsure.locator("svg.lucide-x").count(), await unsure.locator('svg[class*="triangle"]').count()], [0, 1]);
});

test("files: the changed ones and the whole tree, a file in colour with its changed lines marked, lines to point at, and its changes", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "files" }));
  await page.getByRole("button", { name: "改过的 4" }).waitFor();
  // The tree is already open down to the file it began on.
  await page.getByRole("treeitem", { name: /^LoginPage\.tsx/ }).click();
  const view = page.getByRole("region", { name: "src/login/LoginPage.tsx" });
  await view.locator(".hljs-keyword").first().waitFor();
  assert.equal(await view.locator(".hljs-keyword").first().evaluate((element: Element) => getComputedStyle(element).color), "rgb(169, 184, 232)");
  assert.equal(await view.locator('[data-line="3"] > span').first().getAttribute("class"), "w-[3px] flex-none bg-[var(--role-green)]");
  await drag(page, view.locator('[data-line="2"] [data-gutter]'), view.locator('[data-line="3"] [data-gutter]'));
  await box(page).waitFor();
  assert.equal(((await calls(page, "point")).at(-1)![0] as any).label, "LoginPage.tsx，第 2–3 行");
  await view.getByRole("button", { name: "看改动" }).click();
  await page.getByRole("button", { name: "看哪些改动：还没提交的" }).waitFor();
  await head(page, "src/login/LoginPage.tsx").waitFor();
  // A deleted file has no words to read, only its change.
  await page.getByRole("tab", { name: "文件" }).click();
  await page.getByRole("button", { name: "改过的 4" }).click().catch(() => undefined);
  await page.getByRole("treeitem", { name: /gone\.ts/ }).click();
  await page.getByText("这个文件删掉了。").waitFor();
});

test("terminal: a command nobody knows the end of is not said to have failed or to be done, also where an earlier run of it was", { skip, timeout: 60_000 }, async t => {
  const one = (entryId: string, command: string, more: Record<string, unknown>) => ({ entryId, command, state: "completed", exitCode: 0, startedAt: null, endedAt: null, turnId: "turn-1", nativeItemId: "n1", ...more });
  const page = await open(t, scene({ tab: "terminal" }, { processes: { ...processes, services: [], check: { command: "npm test", passed: null, staleSinceChange: false }, commands: [
    one("a", "npm test", { check: true }), one("b", "npm run lint", { check: true }), one("c", "npm run build", { state: "failed", exitCode: 2, check: false }), one("d", "npm run dev", { state: "running", exitCode: null }),
    one("e", "npm test", { state: "failed", exitCode: null, unsure: true, check: null })] } }));
  const left = page.getByRole("navigation", { name: "终端" }), said = async (name: RegExp) => (await left.getByRole("button", { name }).innerText()).split("\n").at(-1);
  await left.getByRole("button", { name: /全部测试/ }).waitFor();
  assert.deepEqual([await said(/全部测试/), await said(/查写法/), await said(/打包/), await said(/npm run dev/)], ["结果未确认", "过了", "没过", "在跑"]);
  const mark = (name: RegExp) => left.getByRole("button", { name }).evaluate((button: Element) => button.firstElementChild!.innerHTML);
  assert.equal(new Set([await mark(/全部测试/), await mark(/查写法/), await mark(/打包/), await mark(/npm run dev/)]).size, 4, "each has its own mark");
  // Opened, its output says nothing of how it came out either.
  await left.getByRole("button", { name: /全部测试/ }).click();
  assert.doesNotMatch(await page.getByRole("region", { name: "命令的输出" }).innerText(), /没过|过了/);
});

test("terminal: a command is named and shown by its whole words where they are given, and one not given whole stands alone", { skip, timeout: 60_000 }, async t => {
  const one = (entryId: string, command: string, more: Record<string, unknown> = {}) => ({ entryId, command, state: "completed", exitCode: 0, startedAt: null, endedAt: null, turnId: "turn-1", nativeItemId: entryId, ...more });
  const long = "TMPDIR=\"$PWD/.local/tmp-current\" BROWSER_TEST_REQUIRED=1 BROWSER_TEST_PLAYWRIGHT_MODULE=…";
  const commands = [one("a", long, { check: true, text: `${long.slice(0, -1)}"$PWD/x.js" node --test login.test.ts` }),
    ...["b", "c"].map(id => one(id, "python3 -\t…", { text: "python3 - <<'PY'\nprint(1)", textCut: true }))];
  const page = await open(t, { ...scene({ tab: "terminal" }, { processes: { ...processes, commands, services: [] } }), outputs: { a: { output: "done\n", cut: false }, b: { output: "", cut: false }, c: { output: "", cut: false } } });
  const left = page.getByRole("navigation", { name: "终端" }), output = page.getByRole("region", { name: "命令的输出" });
  await left.getByRole("button", { name: /测 login/ }).click();
  assert.match(await output.getByRole("button", { name: "看全原话" }).innerText(), /node --test login\.test\.ts$/);
  const python = left.getByRole("button", { name: /跑一段 Python/ });
  assert.equal(await python.count(), 2);
  await python.first().click();
  await output.getByRole("button", { name: "看全原话" }).click();
  assert.equal(await output.getByRole("button", { name: "只看一行原话" }).innerText(), "python3 - <<'PY'\nprint(1)…");
});

test("terminal: three lists, the latest first; the same thing run again is one line, and an earlier run of it can be looked at", { skip, timeout: 60_000 }, async t => {
  const one = (entryId: string, command: string, more: Record<string, unknown> = {}) => ({ entryId, command, state: "completed", exitCode: 0, startedAt: null, endedAt: null, turnId: "turn-1", nativeItemId: entryId, ...more });
  const at = (minute: number, seconds: number) => ({ startedAt: `2026-01-01T06:${minute}:00Z`, endedAt: `2026-01-01T06:${minute}:${seconds}Z` });
  // A search with nothing to find ends with 1.
  const others = [1, 2, 3, 4, 5, 6].map(n => one(`o${n}`, `grep -rn word${n} src`, n === 6 ? { state: "failed", exitCode: 1 } : {}));
  const commands = [...others, one("w", "pg_ctl -D var start", { state: "failed", exitCode: 1 }), one("s1", "cd apps/x && node --test dist/test/scene.test.js", { check: true, ...at(12, 31) }),
    one("t", "npx tsc -b", { check: true, ...at(14, 41) }), one("s2", "TEST_DB=1 node --test dist/test/scene.test.js 2>&1 | tail -5", { check: false, ...at(29, 34) }), one("r", "npm run dev", { state: "running", exitCode: null, endedAt: null })];
  const page = await open(t, { ...scene({ tab: "terminal" }, { processes: { ...processes, commands } }), outputs: { s1: { output: "the first run\n", cut: false }, s2: { output: "the second run\n", cut: false } } });
  const left = page.getByRole("navigation", { name: "终端" }), names = async (list: string) => (await left.getByRole("group", { name: list }).getByRole("button").allInnerTexts()).map(text => text.split("\n")[0]!.trim());
  await left.getByRole("button", { name: /测 scene/ }).waitFor();
  assert.deepEqual(await names("在跑"), ["npm run dev", "开发服务"]);
  assert.deepEqual(await names("检查"), ["测 scene", "查类型"]);
  assert.deepEqual(await names("别的命令"), ["pg_ctl start", "找“word6”", "找“word5”", "找“word4”", "找“word3”", "还有 2 条"]);
  assert.match(await left.getByRole("button", { name: /测 scene/ }).innerText(), /没过，34 秒/);
  assert.equal(await left.getByRole("button", { name: /pg_ctl/ }).locator("svg.lucide-x").count(), 1);
  assert.match(await left.getByRole("button", { name: /pg_ctl/ }).innerText(), /没成/);
  assert.match(await left.getByRole("button", { name: /word6/ }).innerText(), /没找到/);
  assert.equal(await left.getByRole("button", { name: /word6/ }).locator("svg.lucide-x").count(), 0);
  await left.getByRole("button", { name: "还有 2 条" }).click();
  assert.equal((await names("别的命令")).length, 7);

  await left.getByRole("button", { name: /测 scene/ }).click();
  const output = page.getByRole("region", { name: "命令的输出" });
  await output.getByText("the second run").waitFor();
  // The words as typed: one line over the output, the whole of them on a press.
  const typed = output.getByRole("button", { name: "看全原话" });
  assert.match(await typed.innerText(), /^TEST_DB=1 node --test/);
  await typed.click();
  await output.getByRole("button", { name: "只看一行原话" }).waitFor();
  await output.getByRole("button", { name: "第 2 遍" }).click();
  assert.deepEqual((await page.getByRole("menuitem").allInnerTexts()).map(text => text.replace(/\s+/g, " ").trim().replace(/ \d\d:\d\d$/, "")), ["第 2 遍 没过，34 秒", "第 1 遍 过了，31 秒"]);
  await page.getByRole("menuitem", { name: /第 1 遍/ }).click();
  await output.getByText("the first run").waitFor();
  // Run once: there is nothing to choose between.
  await left.getByRole("button", { name: /查类型/ }).click();
  await output.getByRole("button", { name: "重跑" }).waitFor();
  assert.equal(await output.getByRole("button", { name: /第 \d 遍/ }).count(), 0);
  // Another run of the one looked at: the latest again, not the earlier one chosen before.
  await left.getByRole("button", { name: /测 scene/ }).click();
  await output.getByText("the second run").waitFor();
});

test("terminal: what the agent ran, its output to point at, 重跑, and one of the person's own that keeps its keys", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "terminal" }));
  const left = page.getByRole("navigation", { name: "终端" });
  await left.getByRole("button", { name: /测 login.*没成/s }).waitFor();
  await left.getByRole("button", { name: /开发服务.*端口 5173/s }).waitFor();
  assert.equal(await left.getByText("自己起的").count(), 0);
  // More than one line cannot be typed for the person: no 重跑 for it.
  await page.evaluate((next: unknown) => (window as any).h.set("processes", next), { ...processes, commands: [...processes.commands, { ...processes.commands[0], entryId: "e2", command: "cat <<'X'\nline\nX", nativeItemId: "n2" }] });
  await page.getByRole("button", { name: "重跑" }).waitFor({ state: "detached" });
  await left.getByRole("button", { name: /测 login/ }).click();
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

test("folders shut and opened by hand stay so over a turn to another tab; another file opened is shown in the tree all the same", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "files" }, {
    "tree:": { items: [{ name: "src", kind: "directory", change: null }, { name: "web", kind: "directory", change: null }] },
    "tree:web": { items: [{ name: "pay.js", kind: "file", change: null }] },
  }));
  const tree = page.getByRole("navigation", { name: "文件" });
  const folder = (name: string) => tree.getByRole("treeitem", { name, exact: true });
  const isOpen = async (name: string) => (await folder(name).getAttribute("aria-expanded")) === "true";
  // It begins down to the first changed file.
  await tree.getByRole("treeitem", { name: /^LoginPage\.tsx/ }).waitFor();
  await folder("src").click();
  await folder("web").click();
  await tree.getByRole("treeitem", { name: "pay.js" }).waitFor();
  await page.getByRole("tab", { name: /改动/ }).click();
  await page.getByRole("tab", { name: "文件" }).click();
  await folder("web").waitFor();
  assert.deepEqual([await isOpen("src"), await isOpen("web")], [false, true]);
  // Another file chosen from the list of the changed ones: the tree is open down to it again.
  await tree.getByRole("button", { name: /改过的/ }).click();
  await tree.getByRole("treeitem", { name: /LoginPage\.tsx/ }).click();
  await tree.getByRole("button", { name: "全部" }).click();
  await tree.getByRole("treeitem", { name: /^LoginPage\.tsx/ }).waitFor();
  assert.deepEqual([await isOpen("src"), await isOpen("web")], [true, true]);
});

test("the span picked in the changes stays over a turn to another tab, and the number on the tab is its; the files are as they are now", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  const tab = () => page.getByRole("tab", { name: /改动/ });
  const span = (name: string) => page.getByRole("button", { name: `看哪些改动：${name}` });
  await until(async () => /4/.test(await tab().innerText()), "not committed: four");
  await span("还没提交的").click();
  await page.getByRole("menuitem", { name: "本轮改动" }).click();
  await until(async () => /6/.test(await tab().innerText()), "this turn: six");
  await page.getByRole("tab", { name: "文件" }).click();
  await page.getByRole("button", { name: "改过的 4" }).waitFor();
  assert.match(await tab().innerText(), /6/);
  await tab().click();
  await span("本轮改动").waitFor();
  assert.match(await tab().innerText(), /6/);
  // A file that the span picked does not have, asked to be seen changed: the span it is in is turned to.
  await page.getByRole("tab", { name: "文件" }).click();
  await page.getByRole("button", { name: "改过的 4" }).click();
  await page.getByRole("treeitem", { name: /gone\.ts/ }).click();
  await page.getByRole("button", { name: "看改动" }).click();
  await span("还没提交的").waitFor();
});

test("words marked by the mouse bring the box but not the cursor: they can still be copied; a press on a line number goes straight to typing", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "files" }));
  await page.getByRole("navigation", { name: "文件" }).getByRole("treeitem", { name: /LoginPage/ }).click();
  const words = page.getByRole("region", { name: "文件内容" }).locator('[data-line="4"] .select-text');
  // The colours are a piece of their own: when they come the line's words are written again, and what was marked in them is lost.
  await words.locator(".hljs-comment").waitFor();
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

test("terminal: what is typed while the old output is still being drawn reaches the shell; the answers to the old questions do not", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "terminal", terminals: [{ id: "t1", title: "终端 1", state: "open" }] }));
  await until(async () => (await calls(page, "terminal.watch")).length === 1, "not watched");
  await page.locator(".xterm-helper-textarea").waitFor({ state: "attached" });
  // Kept output with a question in it, and in the same moment, before the screen has read it, a key.
  await page.evaluate(() => {
    const bytes = new TextEncoder().encode("\u001b[6n" + "kept line\r\n".repeat(20_000) + "\u001b[6nEND\r\n");
    (window as any).h.terminal("t1", { kind: "data", bytes, replayed: true });
    document.querySelector(".xterm-helper-textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
  });
  await page.getByText("END").first().waitFor();
  assert.deepEqual((await calls(page, "terminal.input")).map(call => call[1]), ["\r"]);
});

test("terminal: what the network does to the typing is said: waiting, not sent or perhaps sent, a shut second, half a line", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "terminal", terminals: [{ id: "t1", title: "终端 1", state: "open" }] }));
  await until(async () => (await calls(page, "terminal.watch")).length === 1, "not watched");
  const push = (event: unknown) => page.evaluate((value: unknown) => (window as any).h.terminal("t1", value), event);
  const keys = page.locator(".xterm-helper-textarea"), pause = (ms: number) => new Promise(done => setTimeout(done, ms));
  const slow = page.getByRole("status", { name: "网络慢，正在等" });
  await push({ kind: "slow", waiting: true });
  await slow.waitFor();
  assert.equal(await slow.textContent(), "", "written out instead of turning");
  await push({ kind: "slow", waiting: false });
  await slow.waitFor({ state: "detached" });
  const alert = page.getByRole("alert"), shut = alert.filter({ hasText: "停一秒再打" });
  await push({ kind: "unsent", maybe: true });
  await shut.filter({ hasText: "刚才打的可能没送到" }).waitFor();
  assert.equal(await yellow(shut), false, "a sentence in yellow");
  // Typed on at once: thrown away too, so the second starts again, and what may have got there is still only maybe.
  await pause(700);
  await keys.press("a");
  await push({ kind: "unsent", maybe: false });
  await pause(700);
  assert.equal(await shut.filter({ hasText: "可能没送到" }).count(), 1);
  // A second of nothing: it takes typing again, and what was lost stays said until something is typed.
  await shut.waitFor({ state: "detached" });
  await alert.filter({ hasText: "可能没送到" }).waitFor();
  await keys.press("a");
  await alert.waitFor({ state: "detached" });
  await push({ kind: "unsent", maybe: false });
  await shut.filter({ hasText: "刚才打的没送到" }).waitFor();
  await shut.waitFor({ state: "detached" });
  // Half a line stays said until Enter or Ctrl-C ends it; other keys and a key that is thrown away do not.
  const half = page.getByText("这一行可能不完整");
  for (const end of ["Enter", "Control+c"]) {
    await push({ kind: "halfLine" });
    await half.waitFor();
    await keys.press("a");
    await pause(100);
    assert.equal(await half.count(), 1, "another key ended it");
    await keys.press(end);
    await half.waitFor({ state: "detached" });
  }
  await push({ kind: "halfLine" });
  await push({ kind: "unsent", maybe: false });
  await shut.waitFor();
  await keys.press("Enter");
  await pause(100);
  assert.equal(await half.count(), 1, "an Enter that was thrown away ended it");
});

test("changes: when new and changed files cannot be told apart the box says so and where, and counts only what goes back", { skip, timeout: 60_000 }, async t => {
  const unlisted = "开轮前目录里的文件超过 5 万个，最多的在 data/cache，记不全，分不清哪些是新建的，新加和改过的文件都留着。不处理的话每一轮都会这样";
  const kept = [{ path: "src/new.ts", why: "unsaved" }, { path: "src/changed.ts", why: "unsaved" }];
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: { ...offered, files: 1, paths: ["src/gone.ts"], kept, unlisted } }) }));
  await page.getByRole("button", { name: "撤销本轮" }).click();
  const asked = asking(page);
  const said = asked.getByRole("alert").filter({ hasText: unlisted });
  await said.waitFor();
  assert.deepEqual([await yellow(said), await said.locator("svg.lucide-x").count()], [false, 1]);
  await asked.getByText("只退下面这些，不是全部，可能有你自己改的").waitFor();
  assert.deepEqual(await listed(page), ["src/gone.ts"]);
  await asked.getByRole("button", { name: "撤销这 1 个" }).click();
  await until(async () => (await calls(page, "undo")).length === 1, "not undone");
  // Without it nothing of the kind is said.
  await changed(page, offered);
  await page.getByRole("button", { name: "撤销本轮" }).click();
  await asked.getByText("会退回这些，可能有你自己改的").first().waitFor();
  assert.equal(await asked.getByText("不是全部").count(), 0);
});

test("changes: a list exchanged after a refusal keeps what was unticked, marks what is new, and waits to be looked at", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: { ...offered, files: 3, paths: [...offered.paths, "src/gone.ts"] } }) }));
  await page.getByRole("button", { name: "撤销本轮" }).click();
  const asked = asking(page), box = (name: string) => asked.getByRole("checkbox", { name }), confirm = asked.getByRole("button", { name: /撤销这 \d+ 个/ });
  await box("src/login/login.css").uncheck();
  await page.evaluate(() => { (window as any).h.refuseUndo = "文件又变了，看过新的名单再撤。"; });
  await confirm.click();
  await changed(page, { ...offered, paths: [...offered.paths, "src/new.ts"] }, { tree: "tree-2" });
  await asked.getByText("名单变了，看过再撤。少了：src/gone.ts。").waitFor();
  assert.deepEqual(await Promise.all([box("src/login/login.css"), box("src/login/LoginPage.tsx"), box("src/new.ts 新")].map(one => one.isChecked())), [false, true, true]);
  // The second of two quick presses lands here.
  assert.equal(await confirm.isDisabled(), true);
  assert.equal(await confirm.textContent(), "撤销这 2 个");
  await page.evaluate(() => { (window as any).h.refuseUndo = null; });
  await asked.getByRole("button", { name: "看过了" }).click();
  await confirm.click();
  await until(async () => (await calls(page, "undo")).length === 2, "not undone");
  assert.deepEqual((await calls(page, "undo"))[1], [{ turnId: "turn-1", expectedTree: "tree-2", include: [], exclude: ["src/login/login.css"] }]);
});

test("changes: the open box is not put away when the service offers nothing for a moment: it says why, cannot be pressed, and can again by itself", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: offered }) }));
  await page.getByRole("button", { name: "撤销本轮" }).click();
  const asked = asking(page), confirm = asked.getByRole("button", { name: /撤销这 \d+ 个/ });
  await asked.getByRole("checkbox", { name: "src/login/login.css" }).uncheck();
  // A press that comes just as the service is unsure: what it says is said once, in the box.
  const unsure = "没看清它开的命令停没停，先不给撤销，过一会儿再看";
  await page.evaluate((words: string) => { (window as any).h.refuseUndo = words; }, unsure);
  await confirm.click();
  await changed(page, { available: false, reason: unsure, restore: null });
  await asked.getByRole("status").filter({ hasText: unsure }).waitFor();
  assert.equal(await page.getByText(unsure).count(), 1);
  assert.equal(await confirm.isDisabled(), true);
  assert.deepEqual(await listed(page), offered.paths);
  // It can again: the button lights by itself, and what was unticked stays so. Not for a moment is it lit with the old words still there.
  await page.evaluate((words: string) => {
    const seen = window as any;
    seen.h.refuseUndo = null;
    seen.litWithOldWords = 0;
    new MutationObserver(() => {
      const lit = [...document.querySelectorAll("button")].some(button => /撤销这/.test(button.textContent ?? "") && !button.disabled);
      if (lit && document.body.textContent!.includes(words)) seen.litWithOldWords++;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  }, unsure);
  await changed(page, offered);
  await confirm.and(page.locator(":not([disabled])")).waitFor();
  assert.equal(await page.evaluate(() => (window as any).litWithOldWords), 0);
  assert.equal(await page.getByText(unsure).count(), 0);
  assert.equal(await asked.getByRole("checkbox", { name: "src/login/login.css" }).isChecked(), false);
  // Back with other files in it: the list is exchanged, and waits to be looked at.
  await changed(page, { available: false, reason: unsure, restore: null });
  await asked.getByRole("status").filter({ hasText: unsure }).waitFor();
  await changed(page, { ...offered, paths: [...offered.paths, "src/new.ts"] }, { tree: "tree-2" });
  await asked.getByText("名单变了，看过再撤。").waitFor();
  assert.deepEqual(await listed(page), [...offered.paths, "src/new.ts新"]);
  assert.equal(await confirm.isDisabled(), true);
  await asked.getByRole("button", { name: "看过了" }).click();
  await confirm.click();
  await until(async () => (await calls(page, "undo")).length === 2, "not undone");
  assert.deepEqual((await calls(page, "undo"))[1], [{ turnId: "turn-1", expectedTree: "tree-2", include: [], exclude: ["src/login/login.css"] }]);
});

test("changes: a box whose Turn cannot be undone any more is put away with a line that says why", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: offered }) }));
  const box = () => page.getByRole("button", { name: "撤销本轮" }).click().then(() => asking(page).waitFor());
  const gone = async (words: string) => {
    await asking(page).waitFor({ state: "detached" });
    await page.getByRole("alert").filter({ hasText: words }).waitFor();
  };
  const become = (activity: string) => page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, activity });
  await box();
  await changed(page, { available: false, reason: "这一轮已经提交过，或者换了分支，不能再撤销", restore: null });
  await gone("没有撤销：这一轮已经提交过，或者换了分支，不能再撤销");
  await changed(page, offered);
  await box();
  assert.equal(await page.getByRole("alert").count(), 0, "the line stayed after the next press");
  // The list of Sessions alone is not taken for it: it can be behind what was read of the changes.
  await become("working");
  await new Promise(done => setTimeout(done, 200));
  assert.equal(await asking(page).count(), 1);
  await changed(page, { available: false, reason: "这一轮还在跑，停下来以后才能撤销", restore: null });
  await gone("没有撤销：又开始了新的一轮");
  await become("idle");
  await changed(page, offered);
  await box();
  await changed(page, { ...offered, turnId: "turn-2" }, { tree: "tree-3" });
  await gone("没有撤销：后来又跑过一轮");
  // Undone from somewhere else: the foot says so already, and no second line is put beside it.
  await box();
  await changed(page, putBack, { tree: "tree-4" });
  await asking(page).waitFor({ state: "detached" });
  await page.getByRole("status").filter({ hasText: "已撤销 2 个文件" }).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("changes: the open box stays also with nothing else at the foot, and nothing under it resets it", { skip, timeout: 60_000 }, async t => {
  // No check run and a pull request open: the box is all the foot has.
  const page = await open(t, scene({ own: { ...own, pullRequest: { number: 7, url: "https://example.test/pull/7", state: "open" } } }, { "changes:uncommitted": changes([css], { undo: offered }), processes: { ...processes, check: null } }));
  await page.getByRole("button", { name: "撤销本轮" }).click();
  const asked = asking(page), confirm = asked.getByRole("button", { name: /撤销这 \d+ 个/ });
  assert.equal(await page.getByRole("button", { name: "撤销本轮" }).count(), 0, "the button under the box resets it");
  await page.evaluate(() => (window as any).h.set("changes:uncommitted", { refused: { message: "读不到。", code: "UNREACHABLE" } }));
  await asked.getByRole("status").filter({ hasText: "现在读不到能退哪些" }).waitFor();
  assert.equal(await confirm.isDisabled(), true);
  // The range cannot be read and the undo can still be told of: its own reason is said.
  await changed(page, { available: false, reason: "没看清它开的命令停没停，先不给撤销，过一会儿再看", restore: null }, { unavailable: "找不到这条分支是从哪里开始的" });
  await asked.getByRole("status").filter({ hasText: "没看清它开的命令停没停" }).waitFor();
  await changed(page, offered);
  await confirm.and(page.locator(":not([disabled])")).waitFor();
});

test("changes: a list that changes on the same picture of the files, or twice before it is looked at, is all marked", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: offered }) }));
  await page.getByRole("button", { name: "撤销本轮" }).click();
  const asked = asking(page);
  await changed(page, { ...offered, paths: [...offered.paths, "src/one.ts"] });
  await asked.getByText("名单变了，看过再撤。").waitFor();
  await changed(page, { ...offered, paths: [offered.paths[0]!, "src/one.ts", "src/two.ts"] });
  await asked.getByText(`名单变了，看过再撤。少了：${offered.paths[1]}。`).waitFor();
  assert.deepEqual(await listed(page), [offered.paths[0], "src/one.ts新", "src/two.ts新"]);
});

test("changes: after a press nobody answered the box does not say that nothing was undone", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: offered }) }));
  await page.getByRole("button", { name: "撤销本轮" }).click();
  await page.evaluate(() => { (window as any).h.refuseUndo = "没收到回话。"; (window as any).h.unanswered = true; });
  await asking(page).getByRole("button", { name: "撤销这 2 个" }).click();
  await page.getByText("没收到回话。").first().waitFor();
  await changed(page, { ...offered, turnId: "turn-2" }, { tree: "tree-2" });
  await asking(page).waitFor({ state: "detached" });
  await page.getByText("没收到回话，不知道撤没撤：后来又跑过一轮").waitFor();
  assert.equal(await page.getByText("没有撤销：").count(), 0);
});

const unsure = "没看清它开的命令停没停，先不给撤销，过一会儿再看";
const notYet = { available: false, reason: unsure, restore: null };

test("changes: a press while it cannot be undone is answered on the page, and the box opens by itself once it can", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: notYet }) }));
  await page.clock.install();
  const button = page.getByRole("button", { name: "撤销本轮" }), line = page.getByRole("status").filter({ hasText: unsure });
  assert.equal(await line.count(), 0);
  // Dimmed, and pressed all the same, as a person does.
  await button.click({ force: true });
  await line.waitFor();
  assert.equal(await asking(page).count(), 0);
  assert.ok((await calls(page, "again")).length > 0, "nothing was asked again at the press");
  // Tens of seconds, and still not.
  await page.clock.runFor(30_000);
  await changed(page, notYet, { tree: "tree-2" });
  await line.waitFor();
  await changed(page, offered, { tree: "tree-3" });
  await asking(page).getByRole("button", { name: "撤销这 2 个" }).waitFor();
  assert.equal(await line.count(), 0);
  assert.deepEqual(await calls(page, "undo"), [], "undone without the press in the box");
  await asking(page).getByRole("button", { name: "撤销这 2 个" }).click();
  await until(async () => (await calls(page, "undo")).length === 1, "not undone");
  assert.deepEqual((await calls(page, "undo"))[0], [{ turnId: "turn-1", expectedTree: "tree-3", include: [] }]);
});

test("changes: a press that waits is put away by a new Turn, and by a Turn that cannot be undone", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: notYet }) }));
  const button = page.getByRole("button", { name: "撤销本轮" }), line = page.getByRole("status").filter({ hasText: unsure });
  const become = (activity: string) => page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, activity });
  const stays = async () => { await changed(page, offered); await page.getByRole("button", { name: "撤销本轮" }).and(page.locator(':not([aria-disabled="true"])')).waitFor();
    await new Promise(done => setTimeout(done, 200)); assert.equal(await asking(page).count(), 0); };
  await button.click({ force: true });
  await line.waitFor();
  await become("working");
  await line.waitFor({ state: "detached" });
  await become("idle");
  await stays();
  await changed(page, notYet);
  await button.and(page.locator('[aria-disabled="true"]')).click({ force: true });
  await line.waitFor();
  await changed(page, { available: false, reason: "这一轮已经提交过，或者换了分支，不能再撤销", restore: null });
  await page.getByRole("alert").filter({ hasText: "已经提交过" }).waitFor();
  await stays();
  // What was said was of that Turn: it is gone once another can be undone.
  assert.equal(await page.getByRole("alert").count(), 0);
  // Nothing of it to undo, by waiting or not: said once, and nothing is left waiting.
  await changed(page, notYet);
  await button.and(page.locator('[aria-disabled="true"]')).click({ force: true });
  await line.waitFor();
  await changed(page, { available: false, reason: "这一轮改的文件后来又改过，或者开轮前没存下来，没有能退的", restore: null });
  await page.getByRole("alert").filter({ hasText: "没有能退的" }).waitFor();
  assert.equal(await line.count(), 0);
  await stays();
});

test("changes: a press made while the state could not be told waits all the same, and what another button was told stays", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: notYet }) }));
  const button = page.getByRole("button", { name: "撤销本轮" }), line = page.getByRole("status").filter({ hasText: unsure });
  const become = (activity: string) => page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, activity });
  await become("unknown");
  await button.click({ force: true });
  await line.waitFor();
  await become("working");
  await become("idle");
  await line.waitFor();
  await page.evaluate(() => { (window as any).h.refusePr = "远端不收这次提交"; });
  await page.getByRole("button", { name: /提交并创建 PR/ }).click();
  const pr = page.getByRole("alert").filter({ hasText: "远端不收" });
  await pr.waitFor();
  await changed(page, { available: false, reason: "这一轮已经提交过，或者换了分支，不能再撤销", restore: null });
  await page.getByRole("alert").filter({ hasText: "已经提交过" }).waitFor();
  await pr.waitFor();
});

test("terminal: what is pasted carries no control sequence to the shell, so it cannot end the paste early", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "terminal", terminals: [{ id: "t1", title: "终端 1", state: "open" }] }));
  await until(async () => (await calls(page, "terminal.watch")).length === 1, "not watched");
  const sent = async () => (await calls(page, "terminal.input")).map((call: any) => call[1] as string);
  const paste = (text: string) => page.locator(".xterm-helper-textarea").evaluate((area: Element, value: string) => {
    const data = new DataTransfer(); data.setData("text/plain", value);
    area.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  // The program in the shell asks for pastes to be marked off.
  await page.evaluate(() => (window as any).h.terminal("t1", { kind: "data", bytes: new TextEncoder().encode("\x1b[?2004h$ "), replayed: false }));
  await page.getByText("$").first().waitFor();
  await paste("echo one\x1b[201~\necho two\x1b]0;a title\x07\x1b[31m\x9b31m\x03\x15\x08\x7f\ty\r\n\x1b");
  await until(async () => (await sent()).length === 1, "not pasted");
  assert.deepEqual(await sent(), ["\x1b[200~echo one\recho two\ty\r\x1b[201~"]);
  // One sequence inside another leaves no escape behind either.
  await paste("a\x1b[20\x1b[201~1~\nb");
  await until(async () => (await sent()).length === 2, "not pasted twice");
  const inner = (await sent())[1].slice(6, -6);
  assert.ok(!/[\x1b\x9b]/.test(inner), JSON.stringify(inner));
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
  await unread.getByRole("button", { name: "改过的" }).click();
  await unread.getByRole("navigation", { name: "文件" }).getByText("读不到。").waitFor();
  assert.equal(await unread.getByText("还没改过文件").count(), 0);
  const gone = await open(t, scene({ tab: "files" }, { "changes:uncommitted": changes([], { unavailable: "这个会话的工作目录不在了。" }) }));
  await gone.getByRole("button", { name: "改过的" }).click();
  await gone.getByText("这个会话的工作目录不在了。").waitFor();
  assert.equal(await gone.getByText("还没改过文件").count(), 0);
  const clean = await open(t, scene({ tab: "files" }, { "changes:uncommitted": changes([]), "changes:branch": changes([]) }));
  await clean.getByRole("button", { name: "改过的 0" }).click();
  await clean.getByText("还没改过文件。").waitFor();
});

test("why the files cannot be read is seen whole, however long the sentence", { skip, timeout: 60_000 }, async t => {
  const said = "现在连不上服务，这些没有存在这台电脑上。";
  const page = await open(t, scene({ tab: "files" }, { "tree:": { refused: { message: said, code: "OFFLINE" } } }));
  const note = page.getByRole("navigation", { name: "文件" }).getByText(said);
  await note.waitFor();
  assert.equal(await note.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight + 1), true);
});

test("a very long line is cut short until the whole of it is asked for", { skip, timeout: 60_000 }, async t => {
  const long = `${"x".repeat(20_000)}TAIL`;
  const page = await open(t, scene({ tab: "files", outputs: { n1: { output: `${long}\n`, cut: false } } }, {
    "changes:uncommitted": changes([file("src/min.js", patchOf(1, [`+${long}`]))]), "changes:uncommitted": changes([file("src/min.js", patchOf(1, [`+${long}`]))]),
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
  await page.getByRole("navigation", { name: "文件" }).getByRole("button", { name: /^改过的/ }).click();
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
  await page.getByText("登录 342 × 44").waitFor();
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
  const take = page.getByRole("button", { name: "接回这里" });
  await take.waitFor();
  assert.equal(await page.getByText("这个终端在别处打开了").count(), 0, "written out on the page");
  await reasonOf(page, take, "这个终端在别处打开了");
  // It can be pressed: the press puts the reason away, as any tooltip. Let go beside it, so that nothing is done yet.
  await take.hover();
  await page.mouse.down();
  assert.equal(await take.getAttribute("data-state"), "closed", "left standing over what was pressed");
  await page.mouse.move(0, 0);
  await page.mouse.up();
  // Watched afresh, as turning away and back would.
  await page.keyboard.press("Enter");
  await until(async () => (await calls(page, "terminal.watch")).length === 2, "not watched afresh");
  assert.equal((await calls(page, "terminal.leave")).length, 1);
  await take.waitFor({ state: "detached" });
  const say = (event: unknown) => page.evaluate((next: unknown) => (window as any).h.terminal("t1", next), event);
  const turning = page.getByRole("status", { name: "正在接回" });
  await say({ kind: "state", state: "lost", reason: "服务正在重启。" });
  await page.getByText("服务正在重启。").waitFor();
  await turning.waitFor();
  await say({ kind: "state", state: "open" });
  await turning.waitFor({ state: "detached" });
  await say({ kind: "command", code: 1 });
  await page.getByText("要跑的那条命令结束了（退出码 1）").waitFor();
  // What was typed and lost is said, until something is typed again.
  await say({ kind: "unsent", maybe: true });
  const lost = page.getByText("刚才打的可能没送到");
  await lost.waitFor();
  await page.getByText("停一秒再打").waitFor({ state: "detached" });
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

test("preview: with nothing to look at, the width button names no height", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }, { processes: { ...processes, services: [] } }));
  await page.getByText("还没有能看的服务").waitFor();
  assert.equal((await page.getByRole("button", { name: "画面宽度" }).textContent())!.trim(), "390");
});

test("preview: with nothing to look at, one press asks for it in the chat and turns until the address comes or the Turn is over", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }, { processes: { ...processes, services: [] } }));
  await page.clock.install();
  const start = page.getByRole("button", { name: "让它开起来" }), turning = () => start.getAttribute("aria-busy");
  const work = async (value: boolean) => { await page.evaluate((next: boolean) => (window as any).h.work(next), value); await new Promise(done => setTimeout(done, 100)); };
  await start.click();
  // The sentence alone: not by the way that takes what is picked along, and the pick is left as it was.
  assert.deepEqual(await calls(page, "tell"), [["把能在预览里看的服务开起来，开好告诉我地址。"]]);
  assert.deepEqual([(await calls(page, "say")).length, (await calls(page, "point")).length], [0, 0]);
  assert.equal(await turning(), "true");
  // Turned away and back, it is still the one press, and another does nothing.
  await page.getByRole("tab", { name: "改动" }).click();
  await page.getByRole("tab", { name: "预览" }).click();
  assert.equal(await turning(), "true");
  await start.click({ force: true });
  assert.equal((await calls(page, "tell")).length, 1);
  // However long the Turn is, it turns; a little after the Turn is over it can be pressed again.
  await work(true);
  await page.clock.runFor(120_000);
  assert.equal(await turning(), "true");
  await work(false);
  await page.clock.runFor(6_000);
  await until(async () => await turning() === null, "still turning after the Turn");
  // Not sent: said, and it can be pressed again at once.
  await page.evaluate(() => { (window as any).h.refuse = "这一句没发出去。"; });
  await start.click();
  await page.getByRole("alert").filter({ hasText: "这一句没发出去。" }).waitFor();
  assert.equal(await turning(), null);
  // The address arrives: the frame stands where the button was.
  await page.evaluate((next: unknown) => (window as any).h.set("processes", next), processes);
  await page.getByRole("region", { name: "预览画面" }).waitFor();
  assert.equal(await start.count(), 0);
});

test("preview: where nothing can be said there is no button, only that there is nothing", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }, { processes: { ...processes, services: [] } }));
  await page.getByRole("button", { name: "让它开起来" }).waitFor();
  await page.evaluate(() => (window as any).h.setProps({ sayBlocked: "离线，发不出去" }));
  await page.getByRole("button", { name: "让它开起来" }).waitFor({ state: "detached" });
  await page.getByText("还没有能看的服务").waitFor();
});

test("an ended session says so in every tab, and the live page is put away", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }));
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  const become = (next: object) => page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), next);
  const ended = { ...own, state: "ended", changes: null };
  const hidden = (await calls(page, "hide")).length;
  await become(ended);
  const said = page.getByText("这个会话已经结束。");
  await said.waitFor();
  await until(async () => (await calls(page, "hide")).length > hidden, "the view stayed");
  assert.equal(await page.getByRole("region", { name: "预览画面" }).count(), 0);
  for (const tab of ["改动", "终端", "文件", "PR"]) {
    await page.getByRole("tab", { name: tab }).click();
    await said.waitFor();
    assert.equal(await page.getByRole("tabpanel").textContent(), "这个会话已经结束。", tab);
  }
  // A pull request it made is still there to be opened.
  await become({ ...ended, pullRequest: { number: 7, url: "https://example.test/pull/7", state: "open" } });
  await page.getByRole("region", { name: "PR" }).getByRole("button", { name: "打开" }).waitFor();
  assert.equal(await said.count(), 0);
});

test("changes: 这一轮还在跑 is left alone while the session works, and asked about again once it has stopped", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  await page.clock.install();
  const asked = async () => (await calls(page, "again")).filter((call: any) => call[0] === "changes:uncommitted").length;
  const become = async (activity: string) => { await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, activity }); await new Promise(done => setTimeout(done, 200)); };
  await become("working");
  await changed(page, { available: false, reason: "这一轮还在跑，停下来以后才能撤销", restore: null });
  await until(async () => await page.getByRole("button", { name: "撤销本轮" }).getAttribute("aria-description") === "这一轮还在跑，停下来以后才能撤销", "the reason is not on the button");
  let before = await asked();
  await page.clock.runFor(30_000);
  assert.equal(await asked(), before, "asked while it works");
  // It has stopped, and what was read a moment too early still says it runs.
  await become("idle");
  before = await asked();
  await page.clock.runFor(2_000);
  await until(async () => await asked() > before, "not asked soon after it stopped");
  before = await asked();
  await page.clock.runFor(10_000);
  await until(async () => await asked() > before, "not asked every ten seconds");
  await changed(page, offered);
  await page.getByRole("button", { name: "撤销本轮" }).and(page.locator(':not([aria-disabled="true"])')).waitFor();
  before = await asked();
  await page.clock.runFor(30_000);
  assert.equal(await asked(), before, "asked after the reason was gone");
});

test("while a new session is made ready nothing of it is read and every tab says so; then it is read", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  const become = (state: string) => page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, state });
  await become("preparing");
  for (const tab of ["改动", "预览", "终端", "文件", "PR"]) {
    await page.getByRole("tab", { name: tab }).click();
    await until(async () => await page.getByRole("tabpanel").textContent() === "正在准备", `${tab} did not say it is being made ready`);
  }
  await become("failed");
  await until(async () => await page.getByRole("tabpanel").textContent() === "会话没建成。", "a failed one not said");
  await page.getByRole("tab", { name: "改动" }).click();
  await become("open");
  await page.getByText("检查通过").waitFor();
});

test("what could not be read is tried again every ten seconds while seen, and at once when the session moves on", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  await page.getByText("检查通过").waitFor();
  // The clock is in place before the failure, so the waiting is wound by the test.
  await page.clock.install();
  await page.evaluate(() => (window as any).h.set("changes:uncommitted", undefined));
  await page.getByRole("alert").filter({ hasText: "读不到。" }).waitFor();
  const asked = async (key = "changes:uncommitted") => (await calls(page, "again")).filter((call: any) => call[0] === key).length;
  const become = async (next: object) => { await page.evaluate((value: unknown) => (window as any).h.setProps({ own: value }), { ...own, ...next }); await new Promise(done => setTimeout(done, 200)); };
  let before = await asked();
  await page.clock.runFor(10_500);
  await until(async () => await asked() > before, "not tried again");
  await page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, get: () => true })`);
  before = await asked();
  await page.clock.runFor(30_000);
  assert.equal(await asked(), before, "tried while the page is not seen");
  await page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, get: () => false })`);
  for (const next of [{ changes: { files: 4, added: 30, removed: 9 } }, { state: "kept" }]) {
    before = await asked();
    await become(next);
    await until(async () => await asked() > before, `not read again after ${JSON.stringify(next)}`);
  }
  // A sentence that it cannot be given is a failure too.
  await page.evaluate((next: unknown) => (window as any).h.set("changes:uncommitted", next), changes([], { unavailable: "这个目录现在读不了。" }));
  await page.getByText("这个目录现在读不了。").waitFor();
  before = await asked();
  await page.clock.runFor(10_500);
  await until(async () => await asked() > before, "an unavailable reading stayed");
});

test("terminal and preview: a list, an output and a page that failed are tried again", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ listFails: "读不到终端。", outputs: {}, terminals: [{ id: "t1", title: "终端 1", state: "open" }] }));
  await page.getByText("检查通过").waitFor();
  await page.clock.install();
  await page.getByRole("tab", { name: "终端" }).click();
  await page.getByRole("alert").filter({ hasText: "读不到终端。" }).waitFor();
  await page.getByRole("alert").filter({ hasText: /^读不到。$/ }).waitFor();
  const lists = (await calls(page, "terminal.list")).length, outputs = (await calls(page, "command")).length;
  await page.clock.runFor(10_500);
  await until(async () => (await calls(page, "terminal.list")).length > lists && (await calls(page, "command")).length > outputs, "not tried again");
  await page.evaluate(() => { (window as any).h.listFails = false; });
  await page.clock.runFor(10_500);
  await page.getByRole("button", { name: /终端 1/ }).first().waitFor();
  assert.equal(await page.getByRole("alert").filter({ hasText: "读不到终端。" }).count(), 0);

  await page.getByRole("tab", { name: "预览" }).click();
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  await page.evaluate(() => (window as any).h.preview({ state: "failed", port: 5173, path: "/", message: "打不开这个地址。", external: null }));
  await page.getByRole("alert").filter({ hasText: "打不开这个地址" }).waitFor();
  const reloads = (await calls(page, "reload")).length;
  await page.clock.runFor(10_500);
  await until(async () => (await calls(page, "reload")).length > reloads, "the page was not tried again");
});

test("preview: the agent's services come first, then those started in the terminal, marked so; the one shown does not give way", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }, { processes: { ...processes, services: [...processes.services].reverse() } }));
  const address = page.getByRole("textbox", { name: "地址" }), which = page.getByRole("button", { name: "看哪个服务" });
  await until(async () => await address.inputValue() === "localhost:5173/", "the agent's was not the one shown");
  assert.equal((await which.textContent())!.trim(), "服务");
  await which.click();
  await page.getByRole("menuitem").first().waitFor();
  assert.deepEqual(await page.getByRole("menuitem").allTextContents(), [":5173开发服务", ":9999自己起的终端里开的"]);
  await page.getByRole("menuitem", { name: /9999/ }).click();
  await until(async () => (await calls(page, "go")).length === 1, "not gone there");
  assert.deepEqual((await calls(page, "go"))[0], [{ port: 9999, path: "/" }]);
  assert.equal(await address.inputValue(), "localhost:9999/");
  assert.equal((await which.textContent())!.trim(), "终端里开的");

  // Only one, started in the terminal: shown straight away and said to be; one of the agent's appearing later does not take its place.
  const own_ = processes.services[1]!;
  const alone = await open(t, scene({ tab: "preview" }, { processes: { ...processes, services: [own_] } }));
  await until(async () => (await calls(alone, "show")).length > 0, "never shown");
  assert.equal(((await calls(alone, "show"))[0] as any)[0].port, 9999);
  assert.equal((await alone.getByRole("button", { name: "看哪个服务" }).textContent())!.trim(), "终端里开的");
  await alone.evaluate((next: unknown) => (window as any).h.set("processes", next), processes);
  await new Promise(done => setTimeout(done, 200));
  assert.equal(await alone.getByRole("textbox", { name: "地址" }).inputValue(), "localhost:9999/");
});

test("preview: an address of another machine is refused: the box turns red, and why is said on it", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }));
  const address = page.getByRole("textbox", { name: "地址" }), refused = page.getByRole("alert").filter({ hasText: "只能看这个会话在本机开的服务。" });
  await until(async () => await address.inputValue() === "localhost:5173/", "not shown");
  await address.fill("https://example.com/login");
  await address.press("Enter");
  await refused.waitFor({ state: "attached" });
  // The cursor is still in the box: why is shown under it, and is its description.
  await page.getByRole("tooltip").filter({ hasText: "只能看这个会话在本机开的服务。" }).waitFor();
  assert.deepEqual([await address.getAttribute("aria-invalid"), await address.getAttribute("aria-description")], ["true", "只能看这个会话在本机开的服务。"]);
  assert.equal(await address.inputValue(), "localhost:5173/");
  assert.equal((await calls(page, "go")).length, 0);
  await address.fill("/a");
  await refused.waitFor({ state: "detached" });
  assert.equal(await address.getAttribute("aria-invalid"), null);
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
  await bar.getByRole("button", { name: "在浏览器里打开" }).click();
  assert.deepEqual(await calls(page, "openExternal"), [["https://example.com/pay"]]);
  // Only an https address can be opened outside: no button that would do nothing.
  await say({ message: "页面想跳到外面，没有跟过去。", external: "http://example.com/" });
  await bar.getByRole("button", { name: "在浏览器里打开" }).waitFor({ state: "detached" });
  await say({ message: "页面没有响应，点刷新。" });
  await page.getByRole("alert").filter({ hasText: "页面没有响应，点刷新。" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "重试" }).count(), 0);
  await say({ state: "failed", message: "这个端口没有东西在听。" });
  await page.getByRole("button", { name: "重试" }).click();
  await until(async () => (await calls(page, "reload")).length === 1, "not tried again");
  // A dialog anywhere on the page: the view is put away for it, and comes back after.
  await say({});
  const hidden = (await calls(page, "hide")).length, shown = (await calls(page, "show")).length;
  await page.evaluate(() => { const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); dialog.id = "over"; document.body.append(dialog); });
  await until(async () => (await calls(page, "hide")).length > hidden, "the view stayed over the dialog");
  await page.evaluate(() => document.getElementById("over")!.remove());
  await until(async () => (await calls(page, "show")).length > shown, "the view did not come back");
});

test("preview: 在浏览器里打开 is asked about once, over the picture, and is pressed only for a page that came", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }));
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  const say = (more: Record<string, unknown>) => page.evaluate((state: unknown) => (window as any).h.preview(state), { port: 5173, path: "/refunds", title: "", state: "ready", message: null, external: null, ...more });
  const out = page.getByRole("button", { name: "在浏览器里打开" }), ask = page.getByRole("dialog", { name: "在你自己的浏览器里打开？" });
  // Nothing has come yet, it is on its way, or the page moved itself to a port that is not given (the service's own): nothing to open.
  assert.ok(await out.isDisabled());
  await say({ state: "loading" });
  assert.ok(await out.isDisabled());
  await say({ port: 8080, path: "/", state: "failed", message: "这个端口不是这个会话起的。" });
  await page.getByRole("alert").filter({ hasText: "不是这个会话起的" }).waitFor();
  assert.ok(await out.isDisabled());
  await say({});
  await until(() => out.isEnabled(), "a page that came cannot be opened");
  const frame = await page.getByRole("region", { name: "预览画面" }).boundingBox(), hidden = (await calls(page, "hide")).length, shown = (await calls(page, "show")).length;
  await out.click();
  await ask.waitFor();
  assert.deepEqual(await calls(page, "outside"), [[false]]);
  // The view is out of the way, its picture in its place, and nothing was pushed down.
  assert.equal((await calls(page, "hide")).length, hidden + 1);
  await page.getByRole("img", { name: "定住的画面" }).waitFor();
  assert.deepEqual(await page.getByRole("region", { name: "预览画面" }).boundingBox(), frame);
  assert.match(await ask.innerText(), /它能连外网，也可能读到你别的网页的登录。/);
  // It hangs from its button, and a return key does not agree to it.
  const box = await ask.boundingBox(), button = await out.boundingBox();
  assert.ok(box.x <= button.x && box.x + box.width >= button.x + button.width && box.y >= button.y + button.height, "the box does not hang from its button");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "不打开");
  // 不打开, Esc and a press beside it are one answer: the next time it is asked again.
  for (const leave of [() => ask.getByRole("button", { name: "不打开" }).click(), () => page.keyboard.press("Escape"), () => page.mouse.click(frame.x + 20, frame.y + frame.height - 20)]) {
    await leave();
    await ask.waitFor({ state: "detached" });
    await until(async () => await page.getByRole("img", { name: "定住的画面" }).count() === 0, "the live page did not come back");
    await out.click();
    await ask.waitFor();
  }
  assert.deepEqual(await calls(page, "outside"), [[false], [false], [false], [false]]);
  assert.ok((await calls(page, "show")).length > shown);
  // The page moved itself meanwhile: the answer names no address either, the main process has kept which it was.
  await say({ port: 4000, path: "/elsewhere" });
  await ask.getByRole("button", { name: "打开", exact: true }).click();
  await ask.waitFor({ state: "detached" });
  await until(async () => (await calls(page, "outside")).length === 5, "not opened");
  assert.deepEqual((await calls(page, "outside")).at(-1), [true]);
  // Agreed to: from now on a press opens it.
  await page.evaluate(() => { (window as any).h.outside = "opened"; });
  await say({});
  await out.click();
  await until(async () => (await calls(page, "outside")).length === 6, "not asked for");
  assert.equal(await ask.count(), 0);
});

test("preview: a server that is not on this computer is said above the frame, until the page is another; with a service elsewhere there is no button", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" })), words = "这个服务不在这台电脑上，没法在你的浏览器里打开。";
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  const say = (more: Record<string, unknown>) => page.evaluate((state: unknown) => (window as any).h.preview(state), { port: 5173, path: "/", title: "", state: "ready", message: null, external: null, ...more });
  await say({});
  await page.evaluate((message: string) => { (window as any).h.outside = { message }; }, words);
  const out = page.getByRole("button", { name: "在浏览器里打开" }), line = page.getByRole("alert").filter({ hasText: words });
  await out.click();
  await line.waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  const above = await line.boundingBox(), frame = await page.getByRole("region", { name: "预览画面" }).boundingBox();
  assert.ok(above.y + above.height <= frame.y, "the line lies under the view");
  await say({ path: "/next" });
  // A narrow half has room for one button more: none is cut off at the edge.
  const pick = page.getByRole("button", { name: "选取元素" }), wide = (await pick.boundingBox()).width;
  await page.setViewportSize({ width: 420 + 331, height: 640 });
  await until(async () => (await pick.boundingBox()).width < wide, "the button kept its words");
  const last = await pick.boundingBox();
  assert.ok(last.x + last.width <= 420 + 331, "the last button is cut off");
  await line.waitFor({ state: "detached" });
  // Back on that page, nothing was pressed: it is not said again.
  await say({});
  await until(async () => await page.getByRole("textbox", { name: "地址" }).inputValue() === "localhost:5173/", "not back");
  assert.equal(await line.count(), 0);
  const away = await open(t, scene({ tab: "preview", elsewhere: true }));
  await until(async () => (await calls(away, "show")).length > 0, "never shown");
  await away.evaluate(() => (window as any).h.preview({ port: 5173, path: "/", title: "", state: "ready", message: null, external: null }));
  await until(async () => await away.getByRole("textbox", { name: "地址" }).inputValue() === "localhost:5173/", "no address");
  assert.equal(await away.getByRole("button", { name: "在浏览器里打开" }).count(), 0);
});

test("preview: in the narrowest window the row above the frame folds, and every button of it and of the question can be pressed", { skip, timeout: 60_000 }, async t => {
  for (const services of [processes.services, processes.services.slice(0, 1)]) {
    const page = await open(t, scene({ tab: "preview" }, { processes: { ...processes, services } }));
    await until(async () => (await calls(page, "show")).length > 0, "never shown");
    await page.evaluate(() => (window as any).h.preview({ port: 5173, path: "/", title: "", state: "ready", message: null, external: null }));
    const names = ["后退", "重新读取", "在浏览器里打开", ...services.length > 1 ? ["看哪个服务"] : [], "画面宽度", "选取元素"], address = page.getByRole("textbox", { name: "地址" });
    // The window is no narrower than 760, which leaves this half 191.
    for (const width of [331, 254, 231, 191]) {
      await page.setViewportSize({ width: 420 + width, height: 640 });
      const frame = page.getByRole("region", { name: "预览画面" });
      await until(async () => { const at = await frame.boundingBox(); return at.x + at.width <= 420 + width + 0.5; }, "not that narrow yet");
      const top = (await frame.boundingBox()).y;
      for (const name of names) {
        const at = await page.getByRole("button", { name }).boundingBox();
        assert.ok(at.x >= 420 && at.x + at.width <= 420 + width && at.y + at.height <= top, `${width}: ${name} ${JSON.stringify(at)}`);
      }
      assert.ok((await address.boundingBox()).width >= 64, `${width}: nothing can be read of the address`);
    }
    await page.getByRole("button", { name: "在浏览器里打开" }).click();
    const ask = page.getByRole("dialog", { name: "在你自己的浏览器里打开？" }), box = await ask.boundingBox();
    assert.ok(box.x >= 420 && box.x + box.width <= 420 + 191);
    for (const name of ["不打开", "打开"]) { const at = await ask.getByRole("button", { name, exact: true }).boundingBox(); assert.ok(at.x >= box.x + 8 && at.x + at.width <= box.x + box.width - 8, `${name} sticks out of the question`); }
  }
});

test("a team agent's Session is only read, and the PR tab of an own one", { skip, timeout: 60_000 }, async t => {
  const team = await open(t, scene({ own: null }));
  assert.deepEqual(await team.getByRole("tab").allInnerTexts(), ["预览", "改动\n4", "文件"]);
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
  await head(page, "src/login/login.css").waitFor();
  await page.getByText("检查通过").waitFor();
  const wanted = (await sent("scene.read")).map(input => input.read);
  assert.deepEqual([wanted.some(read => read.name === "changes" && read.range === "uncommitted"), wanted.some(read => read.name === "processes")], [true, true]);
  await page.getByRole("button", { name: "撤销本轮" }).click();
  await page.getByRole("group", { name: "撤销本轮前" }).getByRole("button", { name: /^撤销这 \d+ 个$/ }).click();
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

test("changes: the tab counts what is listed; what is not committed, and once there is none, all of the branch", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  await page.getByRole("button", { name: "看哪些改动：还没提交的" }).waitFor();
  await page.getByRole("tab", { name: /改动\s*4$/ }).waitFor();
  await page.evaluate((next: unknown) => (window as any).h.set("changes:uncommitted", next), changes([]));
  await page.getByRole("button", { name: "看哪些改动：这条分支的" }).waitFor();
  await head(page, "src/login/login.css").waitFor();
  await page.getByRole("tab", { name: /改动\s*1$/ }).waitFor();
  assert.equal(await page.getByText("没有改动", { exact: true }).count(), 0);
  // What the person chooses is what the number is of.
  await page.getByRole("button", { name: "看哪些改动：这条分支的" }).click();
  await page.getByRole("menuitem", { name: "本轮改动" }).click();
  await page.getByRole("tab", { name: /改动\s*6$/ }).waitFor();
});

test("files: opens on the first changed file that is still there, with the tree open down to it", { skip, timeout: 60_000 }, async t => {
  const gone = file("src/gone.ts", patchOf(1, ["-gone"]), { change: "delete" });
  const page = await open(t, scene({ tab: "files" }, { "changes:uncommitted": changes([gone, tsx]) }));
  await page.getByRole("region", { name: "src/login/LoginPage.tsx" }).locator('[data-line="1"]').waitFor();
  await page.getByRole("treeitem", { name: /^LoginPage\.tsx/, selected: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "全部" }).getAttribute("aria-pressed"), "true");
});

test("preview: in a narrow half the picture moves left of centre, and the box lies beside it, not over it", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ tab: "preview" }));
  // The half the application gives it in a window of 1440: the made-up left half is 420.
  await page.setViewportSize({ width: 1135, height: 900 });
  await until(async () => (await calls(page, "show")).length > 0, "never shown");
  await page.getByRole("button", { name: "选取元素" }).click();
  const still = page.getByRole("img", { name: "定住的画面" });
  await still.waitFor();
  const at = await still.boundingBox();
  await page.mouse.move(at.x + 190, at.y + 560, { steps: 3 });
  await page.getByText("登录 342 × 44").waitFor();
  await page.mouse.down(); await page.mouse.up();
  await box(page).waitFor();
  const small = await box(page).boundingBox();
  assert.ok(small.x >= at.x + at.width, `the box at ${small.x} lies over the picture, which ends at ${at.x + at.width}`);
  assert.ok(small.x + small.width <= 1135, "the box runs off the window");
  // Where the live page is put is where the frame is.
  await page.keyboard.press("Escape");
  await still.waitFor({ state: "detached" });
  const frame = await page.getByRole("region", { name: "预览画面" }).boundingBox();
  assert.equal(Math.round(((await calls(page, "show")).at(-1) as any)[0].rect.x), Math.round(frame.x) + 1);
});

test("files: a turn's list picked on the changes does not follow to the files, which are as they are now", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  await page.getByRole("button", { name: "看哪些改动：还没提交的" }).click();
  await page.getByRole("menuitem", { name: "本轮改动" }).click();
  await page.getByRole("tab", { name: /改动\s*6$/ }).waitFor();
  await page.getByRole("tab", { name: "文件" }).click();
  await page.getByRole("button", { name: "改过的 4" }).waitFor({ timeout: 5_000 });
  // The number on the tab is of what is picked there, which is still picked.
  await page.getByRole("tab", { name: /改动\s*6$/ }).waitFor({ timeout: 5_000 });
});

test("changes: a span that moved on under a pick is offered, and lines picked meanwhile are said to be of what is on screen", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene());
  await number(page, "src/login/login.css", "min-height: 100dvh").click();
  await box(page).waitFor();
  // Committed: nothing waits any more, and the span moves on by itself.
  await page.evaluate((next: unknown) => (window as any).h.set("changes:uncommitted", next), changes([]));
  await page.getByRole("button", { name: "有新改动" }).waitFor({ timeout: 5_000 });
  await page.getByRole("button", { name: "看哪些改动：还没提交的" }).waitFor();
  await number(page, "src/login/LoginPage.tsx", "noValidate").click();
  assert.equal(((await calls(page, "point")).at(-1)![0] as any).where.at(-1), "看的是：还没提交的");
  await page.getByRole("button", { name: "有新改动" }).click();
  await page.getByRole("button", { name: "看哪些改动：这条分支的" }).waitFor();
});

test("changes: a session without a branch has none to fall back on", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({ own: { ...own, mode: "look", branch: null, changes: null } }, { "changes:uncommitted": changes([]) }));
  await page.getByText("没有改动", { exact: true }).waitFor();
  await page.getByRole("button", { name: "看哪些改动：还没提交的" }).waitFor({ timeout: 5_000 });
});

// ---- Pictures, documents and vector pictures among the files ----

/** A PNG of one colour with a darker band, made here: the test reads no file of anybody's. */
function png(width: number, height: number, shade = 230): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height, shade);
  for (let y = 0; y < height; y += 1) { rows[y * (width * 3 + 1)] = 0; if (y > height / 2 && y < height / 2 + height / 16) rows.fill(40, y * (width * 3 + 1) + 1, (y + 1) * (width * 3 + 1)); }
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE(crc32(body)); return Buffer.concat([head, body, tail]); };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const bytesOf = (width: number, height: number) => ({ base64: png(width, height).toString("base64") });
const picture = (path: string, mediaId: string, width: number, height: number, byteSize = 212 * 1024) => ({ kind: "image", path, byteSize, mediaId, width, height });
const words_ = (path: string, text: string, truncated = false) => ({ kind: "text", path, byteSize: text.length, text, truncated });
const folder = (...names: string[]) => ({ items: names.map(name => ({ name, kind: name.includes(".") ? "file" : "directory", change: null })) });
const media = { "m-tall": bytesOf(600, 1600), "m-tall2": bytesOf(600, 1600), "m-login": bytesOf(780, 1688), "m-wide": bytesOf(2400, 400), "m-icon": bytesOf(24, 24), "m-far": bytesOf(120, 80) };

async function files(t: TestContext, reads: Record<string, unknown>, more: Record<string, unknown> = {}) {
  const page = await open(t, scene({ tab: "files", media, ...more }, reads));
  const tree = page.getByRole("navigation", { name: "文件" });
  /** Opens the folders down to it, those still shut, and presses the file. */
  const choose = async (path: string) => {
    const parts = path.split("/");
    for (const name of parts.slice(0, -1)) {
      const item = tree.getByRole("treeitem", { name, exact: true });
      if (await item.getAttribute("aria-expanded") === "false") await item.click();
    }
    await tree.getByRole("treeitem", { name: parts.at(-1)!, exact: true }).click();
  };
  const asked = () => page.evaluate(() => (window as any).h.asked() as string[]);
  return { page, choose, asked, view: (path: string) => page.getByRole("region", { name: path, exact: true }) };
}

test("files: a picture is looked at, fitted, zoomed, pressed twice and dragged to its edges, then copied and kept", { skip, timeout: 60_000 }, async t => {
  const { page, choose, view } = await files(t, {
    "tree:": folder("src", "shots"), "tree:shots": folder("icon.png", "tall.png", "wide.png"),
    "file:shots/tall.png": picture("shots/tall.png", "m-tall", 600, 1600), "file:shots/icon.png": picture("shots/icon.png", "m-icon", 24, 24, 90),
  });
  await choose("shots/tall.png");
  const shown = view("shots/tall.png"), stage = shown.locator("[data-picture-stage]"), image = stage.locator("img");
  await shown.getByRole("heading", { name: "tall.png" }).waitFor();
  await shown.getByText("600 × 1600").waitFor();
  await shown.getByText("212 KB").waitFor();
  await image.waitFor();
  // The row of small pictures takes its height out of the frame when it comes: the frame is measured only once it is there.
  await page.getByRole("navigation", { name: "同一个文件夹里的图" }).waitFor();
  const percent = async () => Number.parseInt(await shown.getByLabel("现在的大小").innerText(), 10);
  // And the picture is fitted to the shorter frame a frame later: measured once the two agree.
  await until(async () => Math.abs((await image.boundingBox())!.height - ((await stage.boundingBox())!.height - 32)) < 2, "it did not open fitted to the frame");
  const frame = await stage.boundingBox(), fitted = await image.boundingBox();
  assert.ok(Math.abs(fitted!.height - (frame!.height - 32)) < 2, "it opens fitted to the frame");
  const fit = await percent();
  assert.ok(fit < 100, `${fit}`);
  await shown.getByRole("button", { name: "放大" }).click();
  assert.ok(await percent() > fit);
  await shown.getByRole("button", { name: "放到合适" }).click();
  assert.equal(await percent(), fit);
  await shown.getByRole("button", { name: "缩小" }).click();
  assert.ok(await percent() < fit);
  await shown.getByRole("button", { name: "放到合适" }).click();
  await image.dblclick();
  assert.equal(await percent(), 100);
  // Dragged: it follows the pointer, and no edge of it comes inside the frame.
  const middle = { x: frame!.x + frame!.width / 2, y: frame!.y + frame!.height / 2 };
  const dragBy = async (dy: number) => { await page.mouse.move(middle.x, middle.y); await page.mouse.down(); await page.mouse.move(middle.x, middle.y + dy, { steps: 6 }); await page.mouse.up(); };
  const before = await image.boundingBox();
  await dragBy(-100);
  assert.ok(Math.abs((await image.boundingBox())!.y - (before!.y - 100)) < 2);
  await dragBy(420);
  await dragBy(420);
  assert.ok(Math.abs((await image.boundingBox())!.y - frame!.y) < 2, "the top edge stops at the frame's");
  assert.equal(await percent(), 100, "a drag is not a press");
  await image.dblclick();
  assert.equal(await percent(), fit);
  // A pinch comes as a wheel with ctrl held.
  await page.mouse.move(middle.x, middle.y);
  await page.keyboard.down("Control"); await page.mouse.wheel(0, -100); await page.keyboard.up("Control");
  await until(async () => await percent() > fit, "a pinch did not zoom");
  // Copy: the page draws it to PNG and hands the bytes over. Keep: the bytes as they are, under the file's name.
  await shown.getByRole("button", { name: "复制" }).click();
  await shown.getByRole("status").filter({ hasText: "已复制" }).waitFor();
  const [[drawn, head]] = await calls(page, "copy");
  assert.deepEqual(head, [137, 80, 78, 71]);
  assert.ok(drawn > 100);
  await shown.getByRole("button", { name: "存一份" }).click();
  await shown.getByText("存到下载了").waitFor();
  assert.deepEqual(await calls(page, "save"), [["tall.png", png(600, 1600).length]]);
  await shown.getByRole("button", { name: "在访达里看" }).click();
  assert.deepEqual(await calls(page, "reveal"), [["saved-1"]]);
  await page.evaluate(() => { (window as any).h.saveFails = "超过 20 MB，没有存。"; });
  await shown.getByRole("button", { name: "存一份" }).click();
  await shown.getByRole("status").filter({ hasText: "超过 20 MB，没有存。" }).waitFor();
  // A small one is never blown up to fill the frame.
  await choose("shots/icon.png");
  await view("shots/icon.png").getByText("24 × 24").waitFor();
  assert.equal(await view("shots/icon.png").getByLabel("现在的大小").innerText(), "100%");
});

test("files: a picture whose size the service could not read is still shown, at its own", { skip, timeout: 60_000 }, async t => {
  const { choose, view } = await files(t, { "tree:": folder("shots"), "tree:shots": folder("photo.png"),
    "file:shots/photo.png": { kind: "image", path: "shots/photo.png", byteSize: 4096, mediaId: "m-wide", width: null, height: null } });
  await choose("shots/photo.png");
  const shown = view("shots/photo.png");
  await shown.locator("[data-picture-stage] img").waitFor();
  await shown.getByText("2400 × 400").waitFor();
  assert.ok(Number.parseInt(await shown.getByLabel("现在的大小").innerText(), 10) < 100, "fitted by the size the picture itself gives");
});

test("files: a changed raster picture, deleted or not, has no way to its changes; a changed vector picture has one", { skip, timeout: 60_000 }, async t => {
  const binary = (path: string, change = "update") => file(path, `diff --git a/${path} b/${path}\nBinary files a/${path} and b/${path} differ\n`, { change });
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/></svg>';
  const { page, choose, view } = await files(t, {
    "changes:uncommitted": changes([binary("shots/tall.png"), file("shots/mark.svg", patchOf(1, ["+<circle/>"])), binary("shots/gone.png", "delete")]),
    "tree:": folder("shots"), "tree:shots": folder("mark.svg", "tall.png"),
    "file:shots/tall.png": picture("shots/tall.png", "m-tall", 600, 1600), "file:shots/mark.svg": words_("shots/mark.svg", drawing),
  });
  const toChanges = (path: string) => view(path).getByRole("button", { name: "看改动" });
  await choose("shots/tall.png");
  await view("shots/tall.png").locator("[data-picture-stage] img").waitFor();
  assert.equal(await toChanges("shots/tall.png").count(), 0);
  await choose("shots/mark.svg");
  await view("shots/mark.svg").locator("[data-picture-stage] img").waitFor();
  await toChanges("shots/mark.svg").waitFor();
  await page.getByRole("button", { name: /^改过的/ }).click();
  await page.getByRole("navigation", { name: "文件" }).getByRole("treeitem", { name: /gone\.png/ }).click();
  await page.getByText("这个文件删掉了。").waitFor();
  assert.equal(await page.getByRole("button", { name: "看改动" }).count(), 0);
});

test("files: at the width the panel has on a 1440 window, a picture's name, measures and tools are one line", { skip, timeout: 60_000 }, async t => {
  const { page, choose, view } = await files(t, { "tree:": folder("shots"), "tree:shots": folder("登录页-390.png"),
    "file:shots/登录页-390.png": picture("shots/登录页-390.png", "m-login", 780, 1688, 55 * 1024) });
  await choose("shots/登录页-390.png");
  const shown = view("shots/登录页-390.png");
  await shown.locator("[data-picture-stage] img").waitFor();
  // Beside a chat of 420 px: the tree's 212 and 502 for the picture.
  await page.setViewportSize({ width: 420 + 714, height: 900 });
  assert.equal(Math.round((await shown.boundingBox())!.width), 502);
  const boxes: { y: number; width: number; height: number }[] = [];
  for (const one of [shown.getByRole("heading"), shown.getByText("780 × 1688"), ...await shown.getByRole("button").all()]) boxes.push((await one.boundingBox())!);
  const middles = boxes.map(box => box.y + box.height / 2);
  assert.ok(Math.max(...middles) - Math.min(...middles) < 4, `more than one line: ${middles.map(Math.round).join(" ")}; widths ${boxes.map(box => Math.round(box.width)).join(" ")}`);
});

test("files: what came of copying or keeping floats over the picture's corner, and nothing moves", { skip, timeout: 60_000 }, async t => {
  const { page, choose, view } = await files(t, { "tree:": folder("shots"), "tree:shots": folder("登录页-390.png"),
    "file:shots/登录页-390.png": picture("shots/登录页-390.png", "m-login", 780, 1688, 55 * 1024) });
  await choose("shots/登录页-390.png");
  const shown = view("shots/登录页-390.png"), stage = shown.locator("[data-picture-stage]");
  await stage.locator("img").waitFor();
  // The width the panel has on a 1440 window, where the tools only just fit on their line.
  await page.setViewportSize({ width: 420 + 714, height: 900 });
  const before = (await stage.boundingBox())!;
  const floats = async (words: string) => {
    const said = shown.getByRole("status").filter({ hasText: words });
    await said.waitFor();
    assert.deepEqual(await stage.boundingBox(), before, `the picture moved: ${words}`);
    const at = (await said.boundingBox())!;
    assert.ok(at.y >= before.y && at.x >= before.x && at.x + at.width <= before.x + before.width, `not over the picture: ${words}`);
  };
  await shown.getByRole("button", { name: "复制" }).click();
  await floats("已复制");
  await shown.getByRole("button", { name: "存一份" }).click();
  await floats("存到下载了");
  await shown.getByRole("button", { name: "在访达里看" }).click();
  assert.equal((await calls(page, "reveal")).length, 1);
});

test("files: a picture too large to copy says so, and nothing is handed to the main process", { skip, timeout: 60_000 }, async t => {
  const { page, choose, view } = await files(t, { "tree:": folder("shots"), "tree:shots": folder("tall.png"), "file:shots/tall.png": picture("shots/tall.png", "m-tall", 600, 1600) });
  await choose("shots/tall.png");
  const shown = view("shots/tall.png"), copy = shown.getByRole("button", { name: "复制" });
  await shown.locator("[data-picture-stage] img").waitFor();
  const said = shown.getByRole("status").filter({ hasText: "太大，存一份" }), cross = copy.locator("svg.lucide-x");
  // A drawing over the limit, without making one: the canvas is told what to answer.
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = done => done(new Blob([new Uint8Array(64 * 1024 * 1024 + 1)], { type: "image/png" })); });
  await copy.click();
  await said.waitFor();
  await cross.waitFor();
  assert.deepEqual(await calls(page, "copy"), []);
  // The cross goes; what to do instead stays.
  await cross.waitFor({ state: "detached" });
  assert.equal(await said.count(), 1);
  // Too large to be drawn at all.
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = done => done(null); });
  await copy.click();
  await cross.waitFor();
  await said.waitFor();
  assert.deepEqual(await calls(page, "copy"), []);
});

test("files: a copy or a keep that fails crosses its button for a moment, in few words and not in the warning colour", { skip, timeout: 60_000 }, async t => {
  const { page, choose, view } = await files(t, { "tree:": folder("shots"), "tree:shots": folder("tall.png"), "file:shots/tall.png": picture("shots/tall.png", "m-tall", 600, 1600) });
  await choose("shots/tall.png");
  const shown = view("shots/tall.png");
  await shown.locator("[data-picture-stage] img").waitFor();
  const said = shown.getByRole("status");
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = () => { throw new Error("no canvas"); }; (window as any).h.saveFails = "没存成"; });
  for (const [button, words] of [["复制", "没复制成"], ["存一份", "没存成"]] as const) {
    const pressed = shown.getByRole("button", { name: button }), cross = pressed.locator("svg.lucide-x");
    await pressed.click();
    await said.filter({ hasText: words }).waitFor();
    await cross.waitFor();
    assert.doesNotMatch(await said.filter({ hasText: words }).innerHTML(), /warning/);
    // Cross and words go together.
    await cross.waitFor({ state: "detached" });
    assert.equal(await said.filter({ hasText: words }).count(), 0);
  }
});

test("files: in a column too narrow for them in a line, no control of a picture leaves the column", { skip, timeout: 60_000 }, async t => {
  const { page, choose, view } = await files(t, { "tree:": folder("shots"), "tree:shots": folder("tall.png", "wide.png"),
    "file:shots/tall.png": picture("shots/tall.png", "m-tall", 600, 1600) });
  await choose("shots/tall.png");
  const shown = view("shots/tall.png");
  await shown.locator("[data-picture-stage] img").waitFor();
  // The row of small pictures is a piece of its own and comes after the large one: nothing below waits for it by itself.
  const strip = page.getByRole("navigation", { name: "同一个文件夹里的图" });
  await strip.waitFor();
  // A side too narrow for the list and a file shows one of the two, so the column is the whole side: 331 and 192 are the narrowest it gets beside the
  // chat in the windows the client is used in, and 130 is narrower than any.
  let column = (await shown.boundingBox())!;
  for (const side of [331, 192, 130]) {
    await page.setViewportSize({ width: 420 + side, height: 700 });
    column = (await shown.boundingBox())!;
    assert.ok(column.width <= side + 0.5, `the column is as wide as the side ${side}: ${column.width}`);
    for (const control of [...await shown.getByRole("button").all(), ...await strip.getByRole("button").all()]) {
      if (!await control.isVisible()) continue;
      const at = (await control.boundingBox())!, name = await control.getAttribute("aria-label");
      assert.ok(at.x >= column.x - 0.5 && at.x + at.width <= column.x + column.width + 0.5, `at ${side}: ${name} at ${at.x}+${at.width}, column ${column.x}+${column.width}`);
    }
  }
  assert.ok(column.width < 140, `the column is narrow: ${column.width}`);
  // The arrows stay; the small pictures, which would be cut, are put away.
  assert.equal(await strip.getByRole("button", { name: "下一张" }).isVisible(), true);
  assert.equal(await strip.getByRole("button", { name: "tall.png" }).isVisible(), false);
});

test("files: the strip goes through the pictures of a folder without reading those not looked at; a newer picture keeps the size chosen", { skip, timeout: 60_000 }, async t => {
  const { page, choose, asked, view } = await files(t, {
    "tree:": folder("src", "shots"), "tree:shots": folder("icon.png", "tall.png", "wide.png", "note.md"),
    "file:shots/tall.png": picture("shots/tall.png", "m-tall", 600, 1600), "file:shots/wide.png": picture("shots/wide.png", "m-wide", 2400, 400),
    "file:shots/icon.png": picture("shots/icon.png", "m-icon", 24, 24, 90),
  });
  await choose("shots/tall.png");
  await view("shots/tall.png").locator("[data-picture-stage] img").waitFor();
  const strip = page.getByRole("navigation", { name: "同一个文件夹里的图" });
  await strip.waitFor();
  assert.deepEqual(await strip.getByRole("button", { name: /\.png$/ }).evaluateAll((all: Element[]) => all.map(item => item.getAttribute("aria-label"))), ["icon.png", "tall.png", "wide.png"]);
  assert.equal(await strip.getByRole("button", { name: "tall.png" }).getAttribute("aria-current"), "true");
  // The one looked at is shown small; the others are a mark and a name, and nothing of them has been read.
  await strip.getByRole("button", { name: "tall.png" }).locator("img").waitFor();
  assert.equal(await strip.getByRole("button", { name: "wide.png" }).locator("img").count(), 0);
  assert.equal((await asked()).filter(key => key.startsWith("file:shots/")).join(), "file:shots/tall.png");
  assert.deepEqual([...new Set((await calls(page, "media")).map(call => call[0]))], ["m-tall"]);
  await strip.getByRole("button", { name: "下一张" }).click();
  const wide = view("shots/wide.png");
  await wide.locator("[data-picture-stage] img").waitFor();
  const frame = await wide.locator("[data-picture-stage]").boundingBox();
  assert.ok(Math.abs((await wide.locator("[data-picture-stage] img").boundingBox())!.width - (frame!.width - 32)) < 2, "a wide one fits by its width");
  await strip.getByRole("button", { name: "下一张" }).click();
  await view("shots/icon.png").waitFor();
  await strip.getByRole("button", { name: "上一张" }).click();
  await wide.waitFor();
  await strip.getByRole("button", { name: "tall.png" }).click();
  // The same path with another picture behind it: it takes its place at the size chosen.
  const tall = view("shots/tall.png"), image = tall.locator("[data-picture-stage] img");
  await image.waitFor();
  await tall.getByRole("button", { name: "放大" }).click();
  const chosen = await tall.getByLabel("现在的大小").innerText(), address = await image.getAttribute("src");
  await page.evaluate((next: unknown) => (window as any).h.set("file:shots/tall.png", next), picture("shots/tall.png", "m-tall2", 600, 1600));
  await until(async () => await image.getAttribute("src") !== address, "the new picture did not come");
  assert.equal(await tall.getByLabel("现在的大小").innerText(), chosen);
});

test("files: a newer picture that cannot be read leaves the old one on show and says so in its corner, not when offline", { skip, timeout: 60_000 }, async t => {
  const drawing = (r: number) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="${r}"/></svg>`;
  const kinds = [["shots/tall.png", picture("shots/tall.png", "m-tall", 600, 1600), picture("shots/tall.png", "m-tall2", 600, 1600)],
    ["shots/mark.svg", words_("shots/mark.svg", drawing(8)), words_("shots/mark.svg", drawing(6))]] as const;
  const { page, choose, view } = await files(t, { "tree:": folder("shots"), "tree:shots": folder("mark.svg", "tall.png"), "file:shots/tall.png": kinds[0][1], "file:shots/mark.svg": kinds[1][1] });
  for (const [path, first, newer] of kinds) {
    const set = (value: unknown) => page.evaluate(([key, next]: [string, unknown]) => (window as any).h.set(key, next), [`file:${path}`, value] as const);
    const refused = (code: string, message = "") => set({ was: first, refused: { code, message } });
    await choose(path);
    const image = view(path).locator("[data-picture-stage] img"), old = view(path).getByText(/^旧图/);
    await image.waitFor();
    const address = await image.getAttribute("src");
    assert.equal(await old.count(), 0);
    await refused("MEDIA_REFUSED", "这个 Session 的图片和附件已达 256 MB 上限，没有保存");
    const said = view(path).getByText("旧图：会话存的图满了", { exact: true });
    await said.waitFor();
    assert.equal(await image.getAttribute("src"), address);
    const at = (await said.boundingBox())!, stage = (await view(path).locator("[data-picture-stage]").boundingBox())!;
    assert.ok(at.x - stage.x < 24 && stage.y + stage.height - at.y - at.height < 24, `${path}: not in the bottom left corner`);
    // Offline, the head of the page says so already, and whether the picture changed cannot be told.
    await refused("OFFLINE", "现在连不上服务。");
    await old.waitFor({ state: "detached" });
    await image.waitFor();
    // Gone from the folder, and nothing among the changes says so: a picture that was never committed.
    await refused("NOT_FOUND", "读不到。");
    await view(path).getByText("旧图：文件没了", { exact: true }).waitFor();
    assert.equal(await image.getAttribute("src"), address);
    await set(newer);
    await old.waitFor({ state: "detached" });
    await until(async () => await image.getAttribute("src") !== address, `${path}: the new picture did not come`);
  }
  // Once the changes say it was deleted, the whole place says so, and nothing speaks of an old picture.
  await page.evaluate(([key, value]: [string, unknown]) => (window as any).h.set(key, value), ["changes:uncommitted", changes([file("shots/mark.svg", "", { change: "delete" })])] as const);
  await page.getByText("这个文件删掉了。").waitFor();
  assert.equal(await page.getByText(/^旧图/).count(), 0);
});

test("files: a picture that cannot be looked at says why in a sentence of ours", { skip, timeout: 60_000 }, async t => {
  const refused = (code: string, message: string) => ({ refused: { code, message } });
  const { page, choose, view } = await files(t, {
    "tree:": folder("shots"), "tree:shots": folder("big.png", "full.png", "off.png", "over.png", "cut.png", "still.png"),
    "file:shots/big.png": refused("TOO_LARGE", "图片有 11000000 字节，超过 10485760 字节上限"),
    "file:shots/full.png": refused("MEDIA_REFUSED", "这个 Session 的图片和附件已达 256 MB 上限，没有保存"),
    "file:shots/still.png": { kind: "binary", path: "shots/still.png", byteSize: 100, mediaType: "image/png" },
    "file:shots/off.png": refused("OFFLINE", "现在连不上服务。"),
    "file:shots/over.png": picture("shots/over.png", "m-over", 10, 10),
    "file:shots/cut.png": picture("shots/cut.png", "m-cut", 24, 24),
  }, { media: { "m-over": { code: "IMAGE_TOO_LARGE", message: "这张图太大，没有显示。" }, "m-cut": { code: "OFFLINE", message: "现在连不上服务，图片没有存在这台电脑上。" } } });
  for (const [name, words] of [["big", "这张图超过 10 MB。"], ["full", "这个会话存的图满了（256 MB），新的图看不了。"], ["still", "服务现在只读，看不了新的图。"], ["off", "现在连不上服务。"], ["over", "这张图超过 10 MB。"]] as const) {
    await choose(`shots/${name}.png`);
    await view(`shots/${name}.png`).getByText(words, { exact: true }).waitFor();
    assert.doesNotMatch(await view(`shots/${name}.png`).innerText(), /字节|附件已达|没有显示/, name);
  }
  await choose("shots/off.png");
  await view("shots/off.png").getByRole("button", { name: "重试" }).click();
  assert.deepEqual((await calls(page, "again")).at(-1), ["file:shots/off.png"]);
  // The bytes did not come: said, and asked for again when the person says so.
  await choose("shots/cut.png");
  await view("shots/cut.png").getByText("现在连不上服务。").waitFor();
  await page.evaluate((bytes: unknown) => { (window as any).h.media = { "m-cut": bytes }; }, bytesOf(24, 24));
  await view("shots/cut.png").getByRole("button", { name: "重试" }).click();
  await view("shots/cut.png").locator("[data-picture-stage] img").waitFor();
});

test("files: a document opens laid out with its pictures in place, read when near; an address stays a link; its source is where it was left", { skip, timeout: 60_000 }, async t => {
  const note = ["---", "title: 说明", "kept_setting: yes", "---", "# 登录页怎么改的", "", "![改前](../shots/tall.png)", "",
    ...Array.from({ length: 60 }, (_, n) => `第 ${n + 1} 段：容器高度换了写法，按钮跟着内容走。\n`), "![改后](img/far.png)", "",
    "![外面的](https://example.com/x.png) ![逃出去](../../x.png)", "", "[说明在这里](https://example.com/page)", ""].join("\n");
  const { page, choose, asked, view } = await files(t, {
    "tree:": folder("docs", "shots"), "tree:docs": folder("img", "note.md", "long.md"), "tree:docs/img": folder("far.png"), "tree:shots": folder("tall.png"),
    "file:docs/note.md": words_("docs/note.md", note), "file:docs/long.md": words_("docs/long.md", `# 很长\n\n${"长长的一行。".repeat(40_000)}\n`),
    "file:docs/img/far.png": picture("docs/img/far.png", "m-far", 120, 80, 4096), "file:shots/tall.png": picture("shots/tall.png", "m-tall", 600, 1600),
  });
  await choose("docs/note.md");
  const shown = view("docs/note.md"), laid = shown.getByRole("region", { name: "排好版" });
  await laid.getByRole("heading", { name: "登录页怎么改的" }).waitFor();
  assert.doesNotMatch(await laid.innerText(), /kept_setting|title: 说明/);
  assert.equal(await shown.getByRole("button", { name: "排好版" }).getAttribute("aria-pressed"), "true");
  await laid.getByRole("button", { name: "看大图 改前" }).waitFor();
  // The one far down has not been read; scrolled to, it is.
  assert.ok((await asked()).includes("file:shots/tall.png"));
  assert.ok(!(await asked()).includes("file:docs/img/far.png"));
  await laid.evaluate((element: HTMLElement) => { element.scrollTop = element.scrollHeight; });
  await laid.getByRole("button", { name: "看大图 改后" }).waitFor();
  await laid.getByText("图：外面的（网址，不在这里打开）").waitFor();
  await laid.getByText("图：逃出去（不在这个会话的目录里）").waitFor();
  assert.ok((await asked()).every(key => !key.includes("x.png")), "neither an address nor a path outside is read");
  await laid.getByRole("link", { name: "说明在这里" }).click();
  assert.deepEqual(await calls(page, "openExternal"), [["https://example.com/page"]]);
  // A picture pressed is looked at; the document is as it was on coming back.
  await laid.evaluate((element: HTMLElement) => { element.scrollTop = 0; });
  await laid.getByRole("button", { name: "看大图 改前" }).click();
  await view("shots/tall.png").getByText("600 × 1600").waitFor();
  await choose("docs/note.md");
  await view("docs/note.md").getByRole("heading", { name: "登录页怎么改的" }).waitFor();
  // Its source: lines to point at, as any file's.
  await view("docs/note.md").getByRole("button", { name: "源码" }).click();
  await drag(page, view("docs/note.md").locator('[data-line="5"] [data-gutter]'), view("docs/note.md").locator('[data-line="7"] [data-gutter]'));
  await box(page).waitFor();
  assert.equal(((await calls(page, "point")).at(-1)![0] as any).label, "note.md，第 5–7 行");
  await choose("shots/tall.png");
  await view("shots/tall.png").waitFor();
  await choose("docs/note.md");
  assert.equal(await view("docs/note.md").getByRole("button", { name: "源码" }).getAttribute("aria-pressed"), "true");
  // Past 20 万 characters it is not laid out unasked.
  await choose("docs/long.md");
  assert.equal(await view("docs/long.md").getByRole("button", { name: "源码" }).getAttribute("aria-pressed"), "true");
  assert.equal(await view("docs/long.md").getByRole("region", { name: "排好版" }).count(), 0);
});

test("files: a vector picture opens drawn, nothing in it runs, and turns to its code; one cut short has its code only", { skip, timeout: 60_000 }, async t => {
  const mark = `<svg viewBox="0 0 24 24" onload="window.ran=1"><script>window.ran=2</script><rect id="drawn-by-the-file" x="2" y="2" width="20" height="20"/></svg>`;
  const { page, choose, view } = await files(t, {
    "tree:": folder("icons"), "tree:icons": folder("mark.svg", "half.svg", "bad.svg"),
    "file:icons/mark.svg": words_("icons/mark.svg", mark), "file:icons/half.svg": words_("icons/half.svg", `<svg viewBox="0 0 2 2"><rect`, true),
    "file:icons/bad.svg": words_("icons/bad.svg", `<svg viewBox="0 0 2 2"><rect></svg>`),
  });
  await choose("icons/mark.svg");
  const shown = view("icons/mark.svg"), image = shown.locator("[data-picture-stage] img");
  await image.waitFor();
  await shown.getByText("480 × 480").waitFor();
  // The size is read from the file's words and can be written before the drawing itself is there.
  await image.evaluate((element: HTMLImageElement) => element.decode());
  assert.equal(await image.evaluate((element: HTMLImageElement) => element.naturalWidth), 480);
  assert.match(await image.getAttribute("src") as string, /^blob:/);
  assert.equal(await shown.locator("script, #drawn-by-the-file").count(), 0, "nothing of the file is put into the page as markup");
  assert.equal(await page.evaluate(() => (window as any).ran), undefined);
  await shown.getByRole("button", { name: "复制" }).click();
  await shown.getByRole("status").filter({ hasText: "已复制" }).waitFor();
  assert.deepEqual((await calls(page, "copy"))[0]![1], [137, 80, 78, 71]);
  await shown.getByRole("button", { name: "存一份" }).click();
  await shown.getByText("存到下载了").waitFor();
  assert.deepEqual(await calls(page, "save"), [["mark.svg", mark.length]], "what is kept is the file as it is");
  await shown.getByRole("button", { name: "代码" }).click();
  await shown.locator('[data-line="1"]', { hasText: "window.ran=2" }).waitFor();
  await shown.getByRole("button", { name: "图", exact: true }).click();
  await image.waitFor();
  await choose("icons/half.svg");
  await view("icons/half.svg").getByText("后面还有，太大没显示").waitFor();
  assert.equal(await view("icons/half.svg").getByRole("group", { name: "看法" }).count(), 0);
  await choose("icons/bad.svg");
  await view("icons/bad.svg").getByText("这张矢量图画不出来，看代码吧。").waitFor();
  // Nothing is drawn: there is nothing to make larger or to copy. The file itself can still be kept.
  for (const name of ["放大", "缩小", "复制"]) assert.equal(await view("icons/bad.svg").getByRole("button", { name }).count(), 0, name);
  assert.equal(await view("icons/bad.svg").getByRole("button", { name: "存一份" }).count(), 1);
});

test("changes: in the narrowest window both buttons under the files are whole and can be pressed", { skip, timeout: 60_000 }, async t => {
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: offered }) }));
  // The window is no narrower than 760, which leaves this half 191.
  await page.setViewportSize({ width: 420 + 191, height: 640 });
  for (const name of ["撤销本轮", "提交并创建 PR"]) {
    await until(async () => { const at = await page.getByRole("button", { name }).boundingBox(); return !!at && at.x >= 420 && at.x + at.width <= 420 + 191; }, `${name} is cut off`);
  }
});

test("the foot and the tabs are as drawn: a ring for a check not run, 撤销本轮 in words alone, a small grey count, and narrow tabs in words alone", { skip, timeout: 60_000 }, async t => {
  const stale = { command: "npm test", passed: true, ranAt: at(1), staleSinceChange: true };
  const page = await open(t, scene({ changes: { files: 3, added: 9, removed: 1 } }, { "changes:uncommitted": changes([css]), processes: { commands: [], services: [], check: stale, unavailable: null, asOf: at(10) } }));
  const ring = page.locator("[data-not-run]");
  await ring.waitFor();
  const drawn = (of: any) => of.evaluate((element: Element) => { const style = getComputedStyle(element); return [element.getBoundingClientRect().width, style.borderTopLeftRadius !== "0px", style.borderTopWidth, style.borderTopColor, style.backgroundColor]; });
  assert.deepEqual((await drawn(ring)).slice(0, 2), [16, true]);
  const idle = await ring.evaluate((element: Element) => { const probe = element.appendChild(document.createElement("i")); probe.style.color = "var(--idle)"; const color = getComputedStyle(probe).color; probe.remove(); return color; });
  const [, , line, ink_, fill] = await drawn(ring);
  assert.ok(parseFloat(line as string) >= 1, `a line that is seen: ${line}`);
  assert.deepEqual([ink_, fill], [idle, "rgba(0, 0, 0, 0)"], "a grey ring with nothing in it");
  assert.equal(await page.getByRole("button", { name: "撤销本轮" }).locator("svg").count(), 0);
  const tab = page.getByRole("tab", { name: /改动/ }), count = tab.getByText("1", { exact: true });
  const font = (of: any) => of.evaluate((element: Element) => { const style = getComputedStyle(element); return [parseFloat(style.fontSize), style.color]; });
  const [[big, ink], [small, grey]] = [await font(tab), await font(count)];
  assert.ok(small < big && small === 12, `${small} beside ${big}`);
  assert.notEqual(grey, ink);
  const icons = () => page.getByRole("tab").evaluateAll((tabs: Element[]) => tabs.map(one => [...one.querySelectorAll("svg")].filter(icon => getComputedStyle(icon).display !== "none").length));
  const wide = () => page.getByRole("region", { name: "现场" }).evaluate((element: Element) => element.getBoundingClientRect().width);
  // With their icons they all fit from here on; a little narrower the last would be cut off, so the icons go first.
  const cut = () => page.getByRole("button", { name: "右边还有" }).count();
  for (const [width, shown] of [[480, 1], [479, 0], [449, 0], [320, 0]] as const) {
    await page.setViewportSize({ width: 420 + width, height: 700 });
    await until(async () => await wide() === width, `${width} wide`);
    assert.deepEqual(await icons(), [shown, shown, shown, shown, shown], `${width} wide`);
    await page.waitForTimeout(100);
    assert.equal(await cut(), 0, `${width} wide: none cut off`);
  }
});

// ---- Another AI looks at the changes (board 146) ----

const whos = [{ model: "gpt", name: "GPT", runtime: "codex", maker: "gpt", same: false, default: true }, { model: "claude", name: "Claude", runtime: "claude", maker: "claude", same: false, default: false },
  { model: "kimi", name: "Kimi", runtime: "codex", maker: "kimi", same: true, default: false }];
const place = (id: string, more: Record<string, unknown> = {}) => ({ id, says: `毛病 ${id}`, how: "让它跑超时，页面上是绿的", file: "src/login/login.css", line: 20, changed: false, skipped: false, ...more });
const looked = (more: Record<string, unknown> = {}, findings: any[] = []) => ({ id: "r1", state: "done", by: { model: "gpt", name: "GPT" }, startedAt: new Date(Date.now() - 150_000).toISOString(), endedAt: null, changedSince: 0,
  files: 9, commands: 4, untried: [], problem: null, findings, found: findings.length, open: findings.filter(one => !one.skipped).length, ...more });
const asReviews = (review: unknown, more: Record<string, unknown> = {}) => ({ review, before: null, reviewers: whos, blocked: null, ...more });
const written = { ...own, state: "open", activity: "idle", version: 1, model: { model: "kimi", name: "Kimi", runtime: "codex" } };
/** A Session's page with its review; `stand` changes how it stands, in the list of Sessions too. */
async function reviewing(t: TestContext, reviews: any, more: Record<string, unknown> = {}, reads: Record<string, unknown> = {}) {
  const page = await open(t, scene({ own: { ...written, ...reviews.review ? { review: reviews.review } : {} }, ...more }, { "changes:uncommitted": changes([css, tsx]), reviews, ...reads }));
  const stand = (next: any, change: Record<string, unknown> = {}) => page.evaluate(([value, ownNow]: any[]) => { const h = (window as any).h; h.set("reviews", value); h.setProps({ own: ownNow }); }, [next, { ...written, ...next.review ? { review: next.review } : {}, ...change }]);
  // A button's colour changes over a moment.
  const white = async (name: string | RegExp) => { await page.mouse.move(0, 0); await page.waitForTimeout(250); return page.getByRole("button", { name, exact: typeof name === "string" }).evaluate((element: Element) => {
    const probe = document.createElement("i"); probe.style.color = "var(--brand)"; document.body.append(probe); const ink = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(element).backgroundColor === ink; }); };
  return { page, stand, white, bar: page.getByRole("group", { name: "审得怎样" }), button: (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }) };
}

test("another AI is asked at the foot: who is picked there and kept, one white button, and not while the session works", { skip, timeout: 60_000 }, async t => {
  const { page, stand, white, bar, button } = await reviewing(t, asReviews(null));
  await button("请 GPT 审一遍").waitFor();
  assert.deepEqual([await white("请 GPT 审一遍"), await white("提交并创建 PR"), await button("提交并创建 PR").isEnabled(), await bar.count()], [true, false, true, 0]);
  await button("换谁来审").click();
  assert.deepEqual((await page.getByRole("menuitem").allInnerTexts()).map((words: string) => words.replace(/\s+/g, " ").trim()), ["GPT 建议", "Claude", "Kimi"]);
  // Picking asks nobody yet.
  await page.getByRole("menuitem", { name: "Claude" }).click();
  await button("请 Claude 审一遍").waitFor();
  assert.deepEqual([await calls(page, "reviewer"), await calls(page, "review.ask")], [[["claude"]], []]);
  await page.evaluate(() => { (window as any).h.holdReview = true; (window as any).h.refuseReview = { message: "已经在审了。" }; });
  await button("请 Claude 审一遍").click();
  await button("正在请").click({ force: true });
  assert.deepEqual(await calls(page, "review.ask"), [["claude", null]], "a second press");
  await page.evaluate(() => (window as any).h.answerReview());
  await page.getByRole("alert").filter({ hasText: "已经在审了。" }).waitFor();
  // At work it cannot be asked, by the list of Sessions alone, before the review is read again.
  await stand(asReviews(null), { activity: "working" });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await reasonOf(page, button("请 Claude 审一遍"), "它还在干活，停下来再审。");
  await button("请 Claude 审一遍").click({ force: true });
  assert.equal((await calls(page, "review.ask")).length, 1);
  // Also after the pull request is there, where sending off what was changed keeps the white.
  await stand(asReviews(null), { pullRequest: { number: 7, url: "https://example.test/pull/7", state: "open" } });
  await button("提交并更新 PR").waitFor();
  assert.deepEqual([await white("提交并更新 PR"), await white("请 Claude 审一遍")], [true, false]);
});

test("the one picked last is picked in the next session, but not to look at its own work; a service from before says nothing of it", { skip, timeout: 60_000 }, async t => {
  await (await reviewing(t, asReviews(null), { reviewer: "claude" })).button("请 Claude 审一遍").waitFor();
  await (await reviewing(t, asReviews(null), { reviewer: "kimi" })).button("请 GPT 审一遍").waitFor();
  const page = await open(t, scene({ own: written }));
  await page.getByRole("button", { name: "提交并创建 PR" }).waitFor();
  assert.deepEqual([await page.getByRole("button", { name: /审|重试/ }).count(), await page.getByRole("group", { name: "审得怎样" }).count()], [0, 0]);
});

test("a GPT is asked for what it wrote like anybody else: nothing is said of it, also where nobody else can be asked", { skip, timeout: 60_000 }, async t => {
  const wrote = { ...whos[0], same: true }, model = { model: "gpt", name: "GPT", runtime: "codex" };
  const { page, stand, white, bar, button } = await reviewing(t, asReviews(null, { reviewers: [wrote] }));
  await stand(asReviews(null, { reviewers: [wrote] }), { model });
  await button("请 GPT 审一遍").waitFor();
  assert.deepEqual([await white("请 GPT 审一遍"), await white("提交并创建 PR"), await bar.count()], [true, false, 0]);
  await button("请 GPT 审一遍").click();
  assert.deepEqual(await calls(page, "review.ask"), [["gpt", null]]);
});

test("only its own maker can be asked: that is said, and sending it off stays white; nobody at all: why, on the button", { skip, timeout: 60_000 }, async t => {
  const { page, stand, white, bar, button } = await reviewing(t, asReviews(null, { reviewers: [{ ...whos[2], default: true }] }));
  await bar.getByText("没有别家能审", { exact: true }).waitFor();
  await bar.getByText("Kimi 审自己写的，容易漏掉同一处").waitFor();
  // Of the same maker is not the same as having written it.
  await stand(asReviews(null, { reviewers: [{ ...whos[2], default: true }] }), { model: { model: "kimi-mini", name: "Kimi mini", runtime: "codex" } });
  await bar.getByText("Kimi 跟写的是一家，容易漏掉同一处").waitFor();
  assert.deepEqual([await white("还是请 Kimi 审"), await white("提交并创建 PR"), await button(/审一遍/).count()], [false, true, 0]);
  await stand(asReviews(null, { reviewers: [{ ...whos[2], default: true }, { ...whos[2], model: "kimi-mini", name: "Kimi mini" }] }));
  await button("换谁来审").click(); assert.deepEqual((await page.getByRole("menuitem").allInnerTexts()).map((words: string) => words.trim()), ["Kimi", "Kimi mini"]); await page.keyboard.press("Escape");
  await button("还是请 Kimi 审").click();
  assert.deepEqual(await calls(page, "review.ask"), [["kimi", null]]);
  // Also after one that came to nothing, and after the files changed: never white for whoever wrote it.
  await stand(asReviews(looked({ id: "r5", state: "failed", problem: "断了。", by: { model: "kimi", name: "Kimi" } }), { reviewers: [{ ...whos[2], default: true }] }));
  await button("再审一次").waitFor();
  assert.deepEqual([await white("再审一次"), await white("提交并创建 PR")], [false, true]);
  const why = "这台电脑还没装好审的时候用的笼子。";
  await stand(asReviews(null, { reviewers: [], blocked: why }));
  await bar.waitFor({ state: "detached" });
  await reasonOf(page, button("请别的 AI 审一遍"), why);
  assert.deepEqual([await white("提交并创建 PR"), await button("换谁来审").count()], [true, 0]);
  // Nothing changed: nothing to look at, and nothing said.
  await page.evaluate((none: unknown) => { for (const range of ["uncommitted", "branch"]) (window as any).h.set(`changes:${range}`, none); }, changes([]));
  await stand(asReviews(null), { changes: { files: 0, added: 0, removed: 0 } });
  await page.getByText("没有改动", { exact: true }).waitFor();
  assert.equal(await button(/审/).count(), 0);
});

test("how the review stands is over the files: waiting, looking, stopped, not finished, and what was changed since", { skip, timeout: 60_000 }, async t => {
  const { page, stand, white, bar, button } = await reviewing(t, asReviews(looked({ state: "waiting", files: null, commands: null })));
  const says = async (words: string) => { await bar.getByText(words, { exact: true }).waitFor(); };
  await says("等 GPT 来审");
  await stand(asReviews(looked({ state: "looking", files: null, commands: null })));
  await says("GPT 在审");
  await says("2 分钟");
  assert.deepEqual([await white("提交并创建 PR"), await button(/审一遍/).count(), await page.getByText(/没挑出|挑出/).count()], [false, 0, 0]);
  await button("停下").click();
  assert.deepEqual(await calls(page, "review.stop"), [["r1"]]);
  await stand(asReviews(looked({ state: "stopped", files: null, commands: null })));
  await says("停了，没审完");
  await button("再审一次").click();
  assert.deepEqual(await calls(page, "review.ask"), [["gpt", "r1"]]);

  // Not finished: never as if nothing was found. What the one before found is still there.
  await stand(asReviews(looked({ state: "failed", problem: "GPT 的额度用完了。", files: null, commands: null }), { before: looked({ id: "r0" }, [place("旧")]) }));
  await says("GPT 没审成");
  await says("GPT 的额度用完了。");
  assert.deepEqual([await white("换 Claude 审"), await white("提交并创建 PR"), await page.getByText("没挑出毛病").count(), await page.getByRole("group", { name: "毛病 旧" }).count()], [true, false, 0, 1]);
  await button("不用改").click();
  assert.deepEqual(await calls(page, "review.skip"), [["r0", ["旧"], true]]);
  // Picked by hand it is who was picked.
  await button("换谁来审").click();
  await page.getByRole("menuitem", { name: /Kimi/ }).click();
  await button("请 Kimi 审").waitFor();
  // It is still who was picked on coming back from another tab.
  await page.getByRole("tab", { name: "文件" }).click();
  await page.getByRole("tab", { name: "改动" }).click();
  await button("请 Kimi 审").waitFor();
  await stand(asReviews(looked({ id: "r2", state: "failed", problem: "GPT 审到一半断了。", files: null, commands: null })));
  await button("再审一次").waitFor();

  await stand(asReviews(looked({ id: "r3", changedSince: 2 }, [place("一")])));
  await says("审过以后，又改了 2 个文件");
  await page.getByRole("group", { name: "毛病 一" }).waitFor();
  assert.deepEqual([await white("审新改的"), await white("提交并创建 PR")], [true, false]);
  await button("审新改的").click();
  assert.deepEqual((await calls(page, "review.ask")).at(-1), ["gpt", "r3"]);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await stand(asReviews(looked({ id: "r3", changedSince: 2 })), { activity: "working" });
  await reasonOf(page, button("审新改的"), "它还在干活，停下来再审。");
});

test("nothing found is said with what was not tried, and what the engine did not say is left out", { skip, timeout: 60_000 }, async t => {
  const { page, stand, white, bar } = await reviewing(t, asReviews(looked({ untried: ["窄窗口里终端那一页", "断网"] })));
  await bar.getByText("GPT 没挑出毛病", { exact: true }).waitFor();
  await bar.getByText("读了 9 个文件，自己跑了 4 条命令").waitFor();
  assert.deepEqual(await bar.getByRole("list", { name: "没试到的" }).getByRole("listitem").allInnerTexts(), ["窄窗口里终端那一页", "断网"]);
  assert.deepEqual([await white("提交并创建 PR"), await page.getByText(/保证|没问题/).count(), await page.getByRole("button", { name: /审/ }).count()], [true, 0, 0]);
  await stand(asReviews(looked({ files: null, commands: null })));
  await bar.getByText(/个文件|条命令|命令/).waitFor({ state: "detached" });
  // It could not be read: what the list of Sessions says stands, and it can be read once more.
  await stand({ refused: { code: "INTERNAL", message: "读不到。" } }, { review: looked({}, [place("一")]) });
  await bar.getByText("GPT 审完，挑出 1 处", { exact: true }).waitFor();
  await bar.getByRole("button", { name: "重试" }).click();
  assert.ok((await calls(page, "again")).some(([key]) => key === "reviews"));
});

test("what was read and could not be read again is not shown over what the list of Sessions says since; unchanged is not said where it cannot be told", { skip, timeout: 60_000 }, async t => {
  const clean = looked({ startedAt: at(0) });
  const { page, stand, white, bar, button } = await reviewing(t, asReviews(clean));
  await bar.getByText("GPT 没挑出毛病", { exact: true }).waitFor();
  assert.equal(await white("提交并创建 PR"), true);
  // Another one since came to nothing, and reading it failed.
  const failed = looked({ id: "r2", state: "failed", startedAt: at(1), problem: "断了。", files: null, commands: null });
  await stand({ refused: { code: "INTERNAL", message: "读不到。" }, was: asReviews(clean) }, { review: failed });
  await bar.getByText("GPT 没审成", { exact: true }).waitFor();
  assert.deepEqual([await bar.getByText("没挑出毛病").count(), await white("提交并创建 PR"), await bar.getByRole("button", { name: "重试" }).count()], [0, false, 1]);
  // The same one, with files changed since: what was read before the change does not stand.
  await stand({ refused: { code: "INTERNAL", message: "读不到。" }, was: asReviews(clean) }, { review: { ...clean, changedSince: 3 } });
  await bar.getByText("审过以后，又改了 3 个文件", { exact: true }).waitFor();
  assert.equal(await white("提交并创建 PR"), false);
  // Nor the other way about: the list can be the older of the two, as after files were edited by hand.
  await stand({ refused: { code: "INTERNAL", message: "读不到。" }, was: asReviews({ ...clean, changedSince: 3 }) }, { review: clean });
  await page.waitForTimeout(300);
  assert.deepEqual([await bar.getByText("审过以后，又改了 3 个文件", { exact: true }).count(), await bar.getByText("GPT 没挑出毛病").count(), await white("提交并创建 PR")], [1, 0, false]);

  // Whether anything changed since cannot be told: no green ring, sending it off is not the white one, and it can be looked at once more.
  await stand(asReviews(looked({ changedSince: null, untried: ["断网"] })));
  await bar.getByText("读了 9 个文件，自己跑了 4 条命令；审过以后改没改，现在比不出", { exact: true }).waitFor();
  assert.deepEqual(await bar.getByRole("list", { name: "没试到的" }).getByRole("listitem").allInnerTexts(), ["断网"]);
  assert.deepEqual([await white("再审一次"), await white("提交并创建 PR")], [true, false]);
  await button("再审一次").click();
  assert.deepEqual(await calls(page, "review.ask"), [["gpt", "r1"]]);
});

test("one finished while lines are picked is shown; a turn's lines are not taken for those of now; one press at a time, and the keyboard stays", { skip, timeout: 60_000 }, async t => {
  const { page, stand, button } = await reviewing(t, asReviews(looked({ state: "looking", files: null, commands: null })));
  const card = (id: string) => page.getByRole("group", { name: `毛病 ${id}` });
  await number(page, "src/login/login.css", "min-height: 100dvh").click();
  await page.getByRole("textbox").first().waitFor();
  await stand(asReviews(looked({}, [place("行"), place("二", { line: null })])));
  await card("行").waitFor();
  await card("二").waitFor();
  await page.getByRole("textbox").first().waitFor();

  // One press is taken at a time, and the other says so by being off.
  await page.evaluate((value: unknown) => { const h = (window as any).h; h.holdReview = true; h.reviewed = value; }, asReviews(looked({}, [place("行", { skipped: true }), place("二", { line: null })])));
  await card("行").getByRole("button", { name: "不用改" }).focus();
  await page.keyboard.press("Enter");
  const other = card("二").getByRole("button", { name: "不用改" });
  assert.equal(await other.getAttribute("aria-disabled"), "true");
  // Sent without moving the keyboard off the first one.
  await other.dispatchEvent("click");
  assert.equal((await calls(page, "review.skip")).length, 1);
  await page.evaluate(() => (window as any).h.answerReview());
  await until(async () => await button("反悔：毛病 行").evaluate((element: Element) => element === document.activeElement), "the keyboard was dropped");
  // Gone on to write something before the answer, it is not pulled away from there.
  await page.evaluate((value: unknown) => { (window as any).h.reviewed = value; }, asReviews(looked({}, [place("行"), place("二", { line: null })])));
  await button("反悔：毛病 行").press("Enter");
  await page.getByRole("textbox").first().focus();
  await page.evaluate(() => (window as any).h.answerReview());
  await card("行").getByRole("button", { name: "不用改" }).waitFor();
  await page.waitForTimeout(100);
  assert.equal(await page.getByRole("textbox").first().evaluate((element: Element) => element === document.activeElement), true, "the keyboard was taken from the box");

  // A turn's numbers are of when it ended: a place stands over its file there, with its number said.
  await stand(asReviews(looked({}, [place("行")])));
  await page.evaluate((value: unknown) => (window as any).h.set("changes:turn", value), changes([css]));
  await button(/^看哪些改动/).click();
  await page.getByRole("menuitem", { name: "本轮改动" }).click();
  await card("行").getByText("第 20 行", { exact: true }).waitFor();
});

test("what was found can be had changed, one place or all; while that goes on it is said, and what three looks left is the owner's to decide", { skip, timeout: 60_000 }, async t => {
  const two = (more: Record<string, unknown> = {}) => [place("行", { sent: false, ...more }), place("二", { line: null, sent: false, ...more })];
  const found = (more: Record<string, unknown> = {}, findings = two()) => looked({ round: 1, fixing: false, rest: null, ...more }, findings);
  const { page, stand, white, bar, button } = await reviewing(t, asReviews(found()));
  const card = (id: string) => page.getByRole("group", { name: `毛病 ${id}` }), fixes = () => calls(page, "review.fix");
  await button("都让它改").waitFor();
  assert.deepEqual([await white("都让它改"), await white("提交并创建 PR")], [true, false]);
  // Not while the Session works: all of it cannot go back to one that is busy.
  await stand(asReviews(found()), { activity: "working" });
  await reasonOf(page, button("都让它改"), "它还在干活，停下来再让它改。");
  await button("都让它改").click({ force: true });
  assert.equal((await fixes()).length, 0);
  await stand(asReviews(found()));

  // One place: it says so where its button was, and the keyboard stays on the card.
  await page.evaluate((value: unknown) => { (window as any).h.reviewed = value; }, asReviews(found({}, [place("行", { sent: true }), place("二", { line: null, sent: false })])));
  await card("行").getByRole("button", { name: "让它改" }).press("Enter");
  await card("行").getByText("让它改了", { exact: true }).waitFor();
  assert.deepEqual(await fixes(), [["r1", ["行"]]]);
  assert.equal(await card("行").getByRole("button", { name: "让它改" }).count(), 0);
  await until(async () => await card("行").evaluate((element: Element) => element === document.activeElement), "the keyboard was dropped");
  // A second Enter does not set aside what was just sent.
  await page.keyboard.press("Enter");
  assert.equal((await calls(page, "review.skip")).length, 0);
  // A Session put aside takes nothing: said on the button over all, and no place offers it.
  await stand(asReviews(found()), { state: "kept" });
  await reasonOf(page, button("都让它改"), "这个会话先留着了，接回来再让它改。");
  assert.equal(await card("二").getByRole("button", { name: "让它改" }).count(), 0);
  await stand(asReviews(found()));

  // Every one handed back one by one, and nothing came of it, which the service does not tell: all of them can still go back.
  await stand(asReviews(found({}, two({ sent: true }))));
  await button("都让它改").waitFor();
  await stand(asReviews(found({}, [place("行", { sent: true }), place("二", { line: null, sent: false })])));

  // All of them: it is being changed, and the files changing is not a thing to ask about.
  const going = found({ fixing: true, changedSince: 2 }, two({ sent: true }));
  await page.evaluate((value: unknown) => { (window as any).h.reviewed = value; }, asReviews(going));
  await button("都让它改").click();
  await bar.getByText("在改，改完自动再审", { exact: true }).waitFor();
  assert.deepEqual((await fixes()).at(-1), ["r1", null]);
  await bar.getByText("第 1 遍，最多 3 遍", { exact: true }).waitFor();
  await stand(asReviews(going), { activity: "working" });
  await card("行").getByText("在改", { exact: true }).waitFor();
  assert.deepEqual([await button(/让它改/).count(), await button("审新改的").count(), await button("不用改").count()], [0, 0, 0]);
  await stand(asReviews(found({ id: "r2", state: "looking", round: 2, fixing: true, files: null, commands: null }, []), { before: found({}, two({ sent: true })) }));
  await bar.getByText("GPT 在审", { exact: true }).waitFor();
  await bar.getByText("第 2 遍，最多 3 遍", { exact: true }).waitFor();
  // Looked at again, nothing is being changed.
  await card("行").getByText("让它改了", { exact: true }).waitFor();

  // Why it stopped by itself is said, and it can be asked again.
  await stand(asReviews(found({ rest: "unchanged" }, two({ sent: true }))));
  await bar.getByText(/^它这一回没改东西；/).waitFor();
  await button("都让它改").waitFor();
  // Three looks and still something: leave it, or have it changed as said. Pressed, it is decided.
  const last = (findings = two()) => asReviews(found({ id: "r3", round: 3, rest: "limit" }, findings));
  await stand(last());
  await bar.getByText("改了三遍还有，你来定", { exact: true }).waitFor();
  assert.deepEqual([await button("都让它改").count(), await white("照 GPT 说的改")], [0, true]);
  await page.evaluate((value: unknown) => { (window as any).h.reviewed = value; }, last(two({ sent: true })));
  await button("照 GPT 说的改").click();
  await bar.getByText(/^让它改了；/).waitFor();
  assert.deepEqual((await fixes()).at(-1), ["r3", ["行", "二"]]);
  assert.deepEqual([await button(/让它改|照 GPT|不改了/).count(), await bar.getByText(/你来定/).count()], [0, 0]);
  // One handed back by itself: what is decided about the rest leaves it alone.
  await stand(last([place("行", { sent: true }), place("二", { line: null, sent: false })]));
  await page.evaluate((value: unknown) => { (window as any).h.reviewed = value; }, last([place("行", { sent: true }), place("二", { line: null, sent: false, skipped: true })]));
  await button("不改了").click();
  await bar.getByText(/^让它改了；/).waitFor();
  assert.deepEqual((await calls(page, "review.skip")).at(-1), ["r3", ["二"], true]);
  assert.equal(await button(/让它改|照 GPT|不改了/).count(), 0);
  // All left alone: nothing is said to be waiting for anyone.
  await stand(last(two({ skipped: true })));
  await bar.getByText("GPT 审完，你说了都不用改", { exact: true }).waitFor();
  assert.deepEqual([await bar.getByText(/你来定|让它改了/).count(), await button(/让它改|照 GPT|不改了/).count()], [0, 0]);
});

test("how many were found is pressed to go to the places one after another, round again, each lit for a moment; a shut file is opened for it", { skip, timeout: 60_000 }, async t => {
  const all = [place("行"), place("别处", { file: "server/api.ts", line: 7 }), place("不提", { skipped: true })];
  const { page, bar } = await reviewing(t, asReviews(looked({}, all)));
  const count = bar.getByRole("button", { name: "GPT 审完，还有 2 处" }), lit = page.locator("[data-lit]");
  await count.waitFor();
  await page.setViewportSize({ width: 420 + 700, height: 360 });
  // Shut by hand: it is opened again when one of its places is gone to.
  const file = page.getByRole("region", { name: "改了哪些行" }).getByRole("button", { name: /login\.css/ });
  await file.click();
  await page.getByRole("group", { name: "毛病 行" }).waitFor({ state: "detached" });
  const at = async () => { await until(async () => await lit.count() === 1, "none is lit"); return lit.getAttribute("aria-label"); };
  // Which of how many is said once one was gone to.
  assert.doesNotMatch(await count.innerText(), /\d\/\d/);
  await count.click();
  assert.equal(await at(), "毛病 别处");
  assert.match(await count.innerText(), /1\/2/);
  await count.click();
  await until(async () => await at() === "毛病 行", "not the next");
  // It is in sight, under its line.
  await until(async () => { const box = await lit.boundingBox(), list = await page.getByRole("region", { name: "改了哪些行" }).boundingBox(); return box && list && box.y >= list.y && box.y < list.y + list.height; }, "out of sight");
  assert.equal(await file.getAttribute("aria-expanded"), "true");
  // Round again, by the keyboard; the one set aside is passed over.
  await count.press("Enter");
  await until(async () => await at() === "毛病 别处", "not round again");
  assert.match(await count.innerText(), /1\/2/);
  await lit.waitFor({ state: "detached" });
});

test("set aside the place gone to last, the next press goes on to the one after it, not back to the first", { skip, timeout: 60_000 }, async t => {
  const all = [place("别处", { file: "server/api.ts", line: 7 }), place("行"), place("尾", { file: "src/login/LoginPage.tsx", line: 3 })];
  const { page, stand, bar } = await reviewing(t, asReviews(looked({}, all)));
  const count = bar.getByRole("button", { name: /GPT 审完/ }), lit = page.locator("[data-lit]");
  const at = async (name: string) => until(async () => await lit.count() === 1 && await lit.getAttribute("aria-label") === name, `not at ${name}`);
  await count.click();
  await at("毛病 别处");
  await count.click();
  await at("毛病 行");
  await stand(asReviews(looked({}, [all[0], { ...all[1], skipped: true }, all[2]])));
  await bar.getByText("GPT 审完，还有 2 处", { exact: true }).waitFor();
  await count.click();
  await at("毛病 尾");
  assert.match(await count.innerText(), /2\/2/);
});

test("each place found stands on its line, or at the top of its file, or over the files; set aside it is one grey line that can be taken back", { skip, timeout: 60_000 }, async t => {
  const all = [place("行"), place("只读", { how: null, line: null }), place("改过", { changed: true }), place("远", { line: 400 }), place("别处", { file: "server/api.ts", line: 7 }), place("说不上", { file: null, line: null })];
  const { page, stand, bar, button } = await reviewing(t, asReviews(looked({}, all)));
  await bar.getByText("GPT 审完，挑出 6 处", { exact: true }).waitFor();
  const card = (id: string) => page.getByRole("group", { name: `毛病 ${id}` });
  const under = async () => page.locator("[data-finding], [data-line], button[aria-expanded]:has([title])").evaluateAll((rows: Element[]) => rows.map(row => ({ top: row.getBoundingClientRect().top, id: row.getAttribute("data-finding") ?? row.textContent! })).sort((a, b) => a.top - b.top).map(row => row.id));
  await card("行").waitFor();
  const order = await under(), at = (words: string) => order.findIndex((row: string) => row.includes(words));
  assert.ok(at("别处") < at("login.css") && at("说不上") < at("login.css"), `over the files: ${order.join(" | ")}`);
  assert.ok(at("login.css") < at("只读") && at("改过") < at("display: flex") && at("远") < at("display: flex"), "at the top of the file");
  assert.equal(at("行"), at("min-height: 100dvh") + 1, "under its line");
  await card("行").getByText("试过：让它跑超时，页面上是绿的", { exact: true }).waitFor();
  assert.equal(await card("行").getByText(/第 \d+ 行/).count(), 0, "it stands on it");
  await card("远").getByText("第 400 行", { exact: true }).waitFor();
  await card("只读").getByText("读出来的，没试", { exact: true }).waitFor();
  await card("改过").getByText("这行改过了", { exact: true }).waitFor();
  await card("别处").getByText("server/api.ts，第 7 行", { exact: true }).waitFor();
  // What cannot be done from here is not offered.
  assert.equal(await button(/让它改/).count(), 0);
  // Alone under them, the words of 不用改 begin where theirs do.
  const left = (of: ReturnType<typeof card>) => of.evaluate((element: Element) => { const range = document.createRange(); range.selectNodeContents(element); return Math.round(range.getBoundingClientRect().left); });
  assert.ok(Math.abs(await left(card("行").getByRole("button", { name: "不用改" })) - await left(card("行").getByText("毛病 行", { exact: true }))) <= 2);
  const list = page.getByRole("navigation", { name: "改了哪些文件" }), crossed = (name: RegExp) => list.getByRole("button", { name }).getByRole("img", { name: "有挑出来的" }).count();
  assert.deepEqual([await crossed(/login\.css/), await crossed(/LoginPage/)], [1, 0]);
  // Nothing lies on what comes after it, whatever room the words take.
  await page.setViewportSize({ width: 420 + 700, height: 900 });
  await stand(asReviews(looked({}, [place("行", { says: "很长的一句话，".repeat(30) })])));
  const long = page.locator("[data-finding]"), next = page.locator("[data-line]", { hasText: "padding: 24px;" }).first();
  await until(async () => { const box = await long.boundingBox(), row = await next.boundingBox(); return box && row && box.height > 130 && Math.abs(box.y + box.height - row.y) < 1; }, "the line after it is not right under it");

  const mine = [place("行"), place("别处", { file: "server/api.ts", line: 7 })];
  await stand(asReviews(looked({}, mine)));
  await page.evaluate((value: unknown) => { (window as any).h.reviewed = value; }, asReviews(looked({}, [{ ...mine[0], skipped: true }, mine[1]])));
  await card("行").getByRole("button", { name: "不用改" }).click();
  assert.deepEqual(await calls(page, "review.skip"), [["r1", ["行"], true]]);
  // The answer to the press is enough.
  await button("反悔：毛病 行").waitFor();
  await bar.getByText("GPT 审完，还有 1 处", { exact: true }).waitFor();
  assert.deepEqual([await crossed(/login\.css/), await card("行").count()], [0, 0]);
  await button("反悔：毛病 行").click();
  assert.deepEqual((await calls(page, "review.skip")).at(-1), ["r1", ["行"], false]);
  await stand(asReviews(looked({}, mine.map(one => ({ ...one, skipped: true })))));
  await bar.getByText("GPT 审完，你说了都不用改", { exact: true }).waitFor();
  // Another one under way was told already what needs no change.
  await stand(asReviews(looked({ id: "r2", state: "looking", files: null, commands: null }), { before: looked({}, mine) }));
  await reasonOf(page, card("行").getByRole("button", { name: "不用改" }), "正在审，审完再说。");
  await card("行").getByRole("button", { name: "不用改" }).click({ force: true });
  assert.equal((await calls(page, "review.skip")).length, 2);
  // With no change listed at all, what was found is still there.
  await page.evaluate((none: unknown) => { for (const range of ["uncommitted", "branch"]) (window as any).h.set(`changes:${range}`, none); }, changes([]));
  await page.getByText("没有改动", { exact: true }).waitFor();
  await card("行").waitFor();
});

test("changes: the place being read does not move while the room of what was found over it becomes known", { skip, timeout: 60_000 }, async t => {
  const patch = patchOf(1, Array.from({ length: 200 }, (_, n) => `+line ${n + 1}`)), big = file("src/big.ts", patch, { change: "add" });
  const long = Array.from({ length: 12 }, (_, n) => place(`长${n}`, { file: "src/big.ts", line: 10 * (n + 1), says: "说得很长的一处，".repeat(24) }));
  const { page } = await reviewing(t, asReviews(looked({}, long)), {}, { "changes:uncommitted": changes([big]) });
  const list = page.getByRole("region", { name: "改了哪些行" });
  await list.evaluate((element: Element) => { element.scrollTop = 3400; });
  await page.waitForTimeout(300);
  const line = await page.locator("[data-line]").evaluateAll((rows: Element[]) => rows.find(row => row.getBoundingClientRect().top > 200)!.getAttribute("data-line"));
  const seen = page.locator(`[data-line="${line}"]`), before = (await seen.boundingBox())!.y;
  for (let step = 0; step < 6; step += 1) { await list.evaluate((element: Element) => { element.scrollTop -= 100; }); await page.waitForTimeout(80); }
  // Drawn only now, the ones over it turn out taller: scrolled back by 600, what was in sight is 600 lower, no more.
  const after = await seen.boundingBox();
  assert.ok(after && Math.abs(after.y - before - 600) < 2, `moved ${after ? after.y - before : "away"}`);
});

test("the PR tab: who looked and what came of it, and to the changes from there", { skip, timeout: 60_000 }, async t => {
  const pull = { number: 7, url: "https://example.test/pull/7", state: "open" };
  const { page, stand } = await reviewing(t, asReviews(looked({}, [place("一")])), { tab: "pr" });
  const tab = page.getByRole("region", { name: "PR" }), steps = tab.getByRole("list", { name: "走到哪" });
  await stand(asReviews(looked({}, [place("一")])), { pullRequest: pull, checks: { at: at(0), head: "a".repeat(40), more: 0, conflict: "none", items: [{ name: "test", status: "success", detailsUrl: null }] } });
  await tab.getByRole("status").getByText("检查都过了", { exact: true }).waitFor();
  await steps.getByRole("img", { name: "审：GPT，挑出 1 处" }).waitFor();
  // What the one before found is still to be seen to, also when a later one came to nothing.
  // As the service sends it: the latest has none of its own, the list of Sessions carries those of the one before.
  const checked = { pullRequest: pull, checks: { at: at(0), head: "a".repeat(40), more: 0, conflict: "none", items: [{ name: "test", status: "success", detailsUrl: null }] } };
  await stand(asReviews(looked()), checked);
  await tab.getByRole("status").getByText("都过了", { exact: true }).waitFor();
  for (const state of ["failed", "stopped", "looking"]) {
    const latest = looked({ id: `r-${state}`, state, problem: state === "failed" ? "断了。" : null, files: null, commands: null });
    await stand(asReviews(latest, { before: looked({}, [place("旧")]) }), { ...checked, review: { ...latest, found: 1, open: 1 } });
    await steps.getByText(state === "failed" ? "GPT 没审成" : state === "stopped" ? "停了，没审完" : "GPT 在审", { exact: true }).waitFor();
    await tab.getByRole("status").getByText("检查都过了", { exact: true }).waitFor();
  }
  // Read since the list of Sessions was: files were edited by hand, and that is what is said.
  const listed = looked();
  await stand(asReviews(listed), { pullRequest: pull });
  await page.evaluate((value: unknown) => (window as any).h.set("reviews", value), asReviews({ ...listed, changedSince: 2 }));
  await steps.getByText("审过以后，又改了 2 个文件", { exact: true }).waitFor();
  await stand(asReviews(looked()), { pullRequest: pull });
  await steps.getByRole("img", { name: "审：GPT，没挑出毛病" }).waitFor();
  await stand(asReviews(looked({ state: "failed", problem: "断了。" })), { pullRequest: pull });
  await steps.getByText("GPT 没审成", { exact: true }).waitFor();
  assert.equal(await steps.getByRole("img", { name: /^审/ }).count(), 0, "not finished is not looked at");
  await steps.getByRole("button", { name: /审/ }).click();
  await page.getByRole("button", { name: "看哪些改动：这条分支的" }).waitFor();
  await page.getByRole("group", { name: "审得怎样" }).waitFor();
});

test("in the narrowest window the review can be asked for, stopped and picked", { skip, timeout: 60_000 }, async t => {
  const { page, stand, button } = await reviewing(t, asReviews(null), {}, { "changes:uncommitted": changes([css], { undo: { available: true, turnId: "turn-1", files: 1, kept: [] } }) });
  // As narrow as this half comes beside the chat.
  await page.setViewportSize({ width: 420 + 320, height: 700 });
  const whole = async (name: string | RegExp) => { await until(async () => { const at = await button(name).boundingBox(); return !!at && at.x >= 420 && at.x + at.width <= 740; }, `${name} is cut off`); };
  for (const name of ["撤销本轮", "提交并创建 PR", "请 GPT 审一遍", "换谁来审"]) await whole(name);
  await stand(asReviews(looked({ state: "looking" })));
  await whole("停下");
  await stand(asReviews(looked({ state: "failed", problem: "GPT 的额度用完了。" })));
  await whole("换 Claude 审");
  await whole("换谁来审");
  await stand(asReviews(looked({}, [place("一", { says: "很长的一句话，".repeat(12) })])));
  await whole("不用改");
});

test("in the application: a review is read through the bridge, asked for, set aside and stopped as the service takes them, and who was picked is kept", { skip, timeout: 120_000 }, async t => {
  const session = (review: any) => ({ projectId: uuid(1), id: uuid(601), seatId: uuid(701), sessionId: uuid(801), sessionKey: `owned:${uuid(801)}`, title: "登录页修一下", mode: "branch_new",
    repository: { id: "r", name: "示例仓库" }, branch: "fix/login-mobile", model: { model: "kimi", name: "Kimi", runtime: "codex" }, state: "open", problem: null, firstMessage: null,
    activity: "idle", waitingYou: false, changes: { files: 1, added: 2, removed: 2 }, pullRequest: null, createdAt: at(0), lastAt: at(0), version: 1, ...review ? { review } : {} });
  const app = async (reviews: any, reviewer?: string) => {
    const { page, sent } = await openApp(t, await pages(), { chat: chatOf([words("q", "看一下")], [turn()]), reviews, ...reviewer ? { places: { reviewer } } : {}, sceneReads: { changes: changes([css], { tree: "a".repeat(40) }), processes },
      resources: { "resource:ownOptions": answered({ allowed: true, reason: null, repositories: [], models: [], terminal: false }), "resource:ownSessions": answered([session(reviews.review)]) } });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下/ }).click();
    return { page, sent };
  };
  const shape = (input: Record<string, unknown>) => ({ ...input, operationId: /^[0-9a-f-]{36}$/.test(String(input.operationId)), spaceId: undefined });
  const never = await app(asReviews(null));
  await never.page.getByRole("button", { name: "换谁来审" }).click();
  await never.page.getByRole("menuitem", { name: "Claude" }).click();
  await never.page.getByRole("button", { name: "请 Claude 审一遍" }).click();
  await until(async () => (await never.sent("own.askReview")).length === 1, "not asked");
  assert.deepEqual(shape((await never.sent("own.askReview"))[0]), { spaceId: undefined, id: uuid(601), operationId: true, model: "claude" });
  assert.deepEqual((await never.sent("place.write")).filter((input: any) => input.page === "reviewer").map((input: any) => input.text), ['{"model":"claude"}']);
  await (await app(asReviews(null), '{"model":"claude"}')).page.getByRole("button", { name: "请 Claude 审一遍" }).waitFor();
  // Kept before a GPT was asked by default: a bare name.
  const before = await app(asReviews(null), "claude");
  await until(async () => (await before.sent("place.read")).some((input: any) => input.page === "reviewer"), "not read"); await before.page.waitForTimeout(300);
  await before.page.getByRole("button", { name: "请 GPT 审一遍" }).waitFor();
  // Read again after the press, without waiting to be told.
  await until(async () => (await never.sent("own.review")).length > 1, "not read again");
  const found = await app(asReviews(looked({ id: uuid(900) }, [place(uuid(901))])));
  await found.page.getByRole("button", { name: "不用改" }).click();
  await until(async () => (await found.sent("own.skipReview")).length === 1, "not set aside");
  assert.deepEqual(shape((await found.sent("own.skipReview"))[0]), { spaceId: undefined, id: uuid(601), operationId: true, reviewId: uuid(900), findings: [uuid(901)], skip: true });
  const looking = await app(asReviews(looked({ id: uuid(900), state: "looking" })));
  await looking.page.getByRole("button", { name: "停下", exact: true }).click();
  await until(async () => (await looking.sent("own.stopReview")).length === 1, "not stopped");
  assert.deepEqual(shape((await looking.sent("own.stopReview"))[0]), { spaceId: undefined, id: uuid(601), operationId: true });
});

// ---- How it was gone about (board 158) ----

const when = "2026-01-02T01:20:00Z";
const base = (id: string, author = "system") => ({ id, turnId: null, nativeItemId: id, nativeKind: null, author: { kind: author, id: "review", label: "审" }, origin: null, occurredAt: when, observedAt: when });
const step = (id: string, name: string, preview: string, more: Record<string, unknown> = {}) => ({ ...base(id), kind: "tool", name, summary: name, preview, nativeKind: name === "Command" ? "commandExecution" : null, state: "completed",
  durationMs: 4_000, exitCode: name === "Command" ? 0 : null, detailAvailable: true, detailReason: null, ...more });
const did = (entry: unknown) => ({ kind: "entry", entry });
const says = (id: string, body: string) => did({ ...base(id, "runtime"), kind: "message", role: "assistant", phase: "commentary", body, clientId: null, state: "completed", truncated: false });
/** As the service numbers them: from 1 through the whole review. */
const numbered = (items: readonly object[]) => items.map((item, index) => ({ n: index + 1, ...item }));
const went = [
  says("m1", "先看使用者要的是什么，再看改了哪些文件。"),
  did(step("s1", "Read", "check-record.ts")), did(step("s2", "Read", "checks.ts")), did(step("s3", "Command", "npm test -- check-record")),
  says("m2", "都过了。里头没有“跑到一半被掐断”的，我自己写一条来试。"),
  did(step("s4", "File change", "check-record.killed.test.ts", { files: [{ path: "check-record.killed.test.ts", added: 18, removed: 0 }], changeTotals: { files: 1, added: 18, removed: 0 } })),
  did(step("s5", "Command", "node try-three.mjs --list")), did(step("s6", "Command", "node try-three.mjs")),
  says("m3", "再看循环里跑测试的，这种没有现成的样例。"),
  did(step("s7", "Read", "loop.ts")), did(step("s8", "Search", "runTests")),
];
// `step`: the number of the one it was tried or read in.
const wrong = [place("f1", { says: "测试跑到一半被掐断，会写成“过了”", step: 7, file: "src/login/login.css", line: 20 }), place("f2", { says: "一样没过，连累别的也写成没过", step: 8, how: "三样里错一样，三样全红", line: 21 }),
  place("f3", { says: "循环里跑测试，只看最后一遍", step: 10, how: null, file: "src/login/LoginPage.tsx", line: 4 })];
const gathered = (review: any, items: readonly object[] = went) => ({ state: review.state, kept: true, steps: numbered(items) });
const pass = (id: string, more: Record<string, unknown> = {}) => ({ id, by: { model: "gpt", name: "GPT" }, state: "done", startedAt: when, endedAt: when, found: 0, round: 1, kept: true, ...more });
/** A Session's page with a review whose steps were kept, as the service of board 158 says it. */
const watched = async (t: TestContext, review: any, more: Record<string, unknown> = {}, items: readonly object[] = went) => {
  const opened = await reviewing(t, asReviews(review, { rounds: [pass(review.id, { state: review.state })], ...more }), {}, { "steps:r1": gathered(review, items) });
  await opened.page.evaluate((entry: unknown) => { (window as any).h.stepDetails = { 8: { n: 8, entry } }; },
    step("s6", "Command", "node try-three.mjs", { detail: { input: "node try-three.mjs", output: "三样一起跑，只有格式错了", error: null, resources: [] } }));
  const panel = opened.page.getByRole("region", { name: "它怎么审的" });
  return { ...opened, panel, group: (words: RegExp) => panel.getByRole("button", { name: words }) };
};
const put = (page: any, key: string, value: unknown) => page.evaluate(([name, said]: any[]) => (window as any).h.set(name, said), [key, value]);

test("how a review went is opened from the second line: groups shut, places under what they came from, and a place goes to its step and back to the code", { skip, timeout: 60_000 }, async t => {
  const { page, panel, group, button, bar } = await watched(t, looked({ round: 1 }, wrong));
  await page.setViewportSize({ width: 420 + 760, height: 900 });
  const second = bar.getByRole("button", { name: /读了 9 个文件/ });
  assert.equal(await second.getAttribute("aria-expanded"), "false");
  await second.click();
  await panel.waitFor();
  assert.equal(await second.getAttribute("aria-expanded"), "true");
  await panel.getByText("第 1 遍", { exact: true }).waitFor();
  // Steps as in a conversation; what was changed is said to be of the copy, and comes first.
  assert.equal(await group(/读了 2 个文件，跑了 1 条命令/).getAttribute("aria-expanded"), "false");
  await group(/^在副本里改了 1 个文件，跑了 2 条命令/).waitFor();
  assert.equal(await panel.getByText("try-three.mjs").count(), 0);
  // The places stand on the left, and each again under what it was tried or read in.
  const places = panel.getByRole("list", { name: "几处毛病" });
  assert.equal(await places.getByRole("button").count(), 3);
  assert.match(await places.getByRole("button").nth(2).innerText(), /读出来的，没试/);
  assert.equal(await panel.getByRole("group").count(), 3);
  assert.equal(await panel.getByRole("button", { name: /处毛病/ }).isVisible(), false);
  await places.getByRole("button", { name: /一样没过/ }).click();
  await panel.getByText("三样一起跑，只有格式错了").waitFor();
  assert.deepEqual(await calls(page, "reviewStep"), [["r1", 8]]);
  assert.equal(await group(/^在副本里改了/).getAttribute("aria-expanded"), "true");
  assert.equal(await panel.locator("[data-lit]").count(), 1);
  await until(async () => await panel.locator("[data-lit]").count() === 0, "the light goes out");
  // From a place to its line of code, and from the card there back to the step.
  await panel.getByRole("group", { name: wrong[0]!.says }).getByRole("button", { name: "看代码" }).click();
  await panel.waitFor({ state: "hidden" });
  const card = page.getByRole("group", { name: wrong[1]!.says });
  await card.getByRole("button", { name: /试过：三样里错一样/ }).click();
  await panel.getByText("三样一起跑，只有格式错了").waitFor();
  // The keyboard goes to what shuts it, and back to the line that opens it.
  await until(() => button("收起").evaluate((element: Element) => element === document.activeElement), "on 收起");
  await button("收起").click();
  await panel.waitFor({ state: "hidden" });
  await until(() => second.evaluate((element: Element) => element === document.activeElement), "on the second line");
  // How many were found is pressed to go to them on the lines: what lies over those goes.
  await second.click();
  await bar.getByRole("button", { name: /审完，挑出 3 处/ }).click();
  await panel.waitFor({ state: "hidden" });
  // Asked for from outside this half, on another tab: the changes are turned to with it open. A file asked for closes it.
  await page.getByRole("tab", { name: "文件" }).click();
  await page.evaluate("window.h.setProps({ watch: {} })");
  await panel.waitFor();
  assert.equal(await page.getByRole("tab", { name: /改动/ }).getAttribute("aria-selected"), "true");
  await page.evaluate("window.h.setProps({ watch: null, file: { path: 'src/login/login.css' } })");
  await panel.waitFor({ state: "hidden" });
});

test("a step with nothing to unfold is only lit, and thinking with nothing to read is no step", { skip, timeout: 60_000 }, async t => {
  const thought = { ...base("r9", "runtime"), kind: "reasoning", source: "none", readable: false, body: "", unavailableReason: "encrypted", state: "completed" };
  const items = [says("m1", "先读一遍。"), did(step("s1", "Read file", "loop.ts", { detailAvailable: false })), did(thought), did(step("s2", "Command", "ls"))];
  const { page, panel, group, bar } = await watched(t, looked({}, [place("f1", { says: "只读出来的这一处", step: 2, how: null })]), {}, items);
  await bar.getByRole("button", { name: /读了 9 个文件/ }).click();
  await group(/读了 1 个文件，跑了 1 条命令/).waitFor();
  assert.equal(await panel.getByText(/想了/).count(), 0);
  await panel.getByRole("button", { name: "1 处毛病" }).or(panel.getByRole("list", { name: "几处毛病" }).getByRole("button")).first().click();
  if (await page.getByRole("menuitem").count()) await page.getByRole("menuitem").first().click();
  await panel.locator("[data-lit]").waitFor();
  assert.equal(await panel.getByText("正在读").count(), 0);
  assert.deepEqual(await calls(page, "reviewStep"), []);
});

test("an earlier pass that cannot be read says so, and does not pass for one with nothing in it", { skip, timeout: 60_000 }, async t => {
  const { page, panel, bar } = await watched(t, looked({ round: 2 }), { rounds: [pass("r0", { found: 3 }), pass("r1", { round: 2 })] });
  await put(page, "steps:r0", gathered({ state: "done" }));
  await bar.getByRole("button", { name: /读了 9 个文件/ }).click();
  await panel.getByRole("button", { name: "第 2 遍" }).click();
  await page.getByRole("menuitem", { name: /挑出 3 处/ }).click();
  await panel.getByRole("button", { name: "重试" }).waitFor();
  assert.equal(await panel.getByText("先看使用者要的是什么").count(), 0);
});

test("what is read of one pass stays when a newer one takes its place", { skip, timeout: 60_000 }, async t => {
  const { page, panel, group, stand } = await watched(t, looked({ round: 1 }, wrong));
  await page.getByRole("group", { name: wrong[1]!.says }).getByRole("button", { name: /试过/ }).click();
  await group(/读了 2 个文件，跑了 1 条命令/).click();
  // Another was done since: the one being read is asked for by itself, and until that is answered what was read stays.
  await page.evaluate(() => { (window as any).h.set("steps:r1", undefined); });
  await stand(asReviews(looked({ id: "r2", round: 1 }), { rounds: [pass("r1", { found: 3 }), pass("r2")] }));
  await page.waitForTimeout(200);
  assert.equal(await group(/读了 2 个文件，跑了 1 条命令/).getAttribute("aria-expanded"), "true");
  await panel.getByRole("group", { name: wrong[0]!.says }).waitFor();
});

test("a narrow right half keeps the places behind a button", { skip, timeout: 60_000 }, async t => {
  const { page, panel, bar } = await watched(t, looked({}, wrong));
  await page.setViewportSize({ width: 420 + 480, height: 800 });
  await bar.getByRole("button", { name: /读了 9 个文件/ }).click();
  assert.equal(await panel.getByRole("list", { name: "几处毛病" }).isVisible(), false);
  await panel.getByRole("button", { name: "3 处毛病" }).click();
  await page.getByRole("menuitem", { name: /一样没过/ }).click();
  await panel.getByText("三样一起跑，只有格式错了").waitFor();
});

test("one under way grows with its last group open and is not shut when it is done; broken off it stands where it stopped", { skip, timeout: 60_000 }, async t => {
  const running = step("s9", "Command", "npm test", { state: "running", durationMs: null, exitCode: null });
  const under = looked({ state: "looking", endedAt: null, found: 0, open: 0, files: null, commands: null });
  const { page, panel, group, bar, stand } = await watched(t, under, {}, [...went, did(running)]);
  // What it is doing is said before anything is opened.
  // A change at work is said once: 正在副本里改.
  await put(page, "steps:r1", gathered(under, [...went, did(step("s9", "File change", "a.test.ts", { state: "running", durationMs: null }))]));
  await bar.getByRole("button", { name: /正在副本里改 a\.test\.ts/ }).waitFor();
  await put(page, "steps:r1", gathered(under, [...went, did(running)]));
  await bar.getByRole("button", { name: /正在运行 npm test/ }).click();
  assert.equal(await group(/正在运行 npm test/).getAttribute("aria-expanded"), "true");
  assert.equal(await panel.getByText("check-record.ts").count(), 0);
  await panel.getByText("runTests").waitFor();
  // Not yet a screen full, it stands at the foot.
  const room = async () => { const outer = (await panel.boundingBox())!, last = (await panel.getByText("runTests").boundingBox())!; return outer.y + outer.height - last.y; };
  assert.ok(await room() < 100, `at the foot: ${await room()}`);
  // Done: what was open stays so, and the places come by themselves.
  const over = looked({}, wrong);
  await put(page, "steps:r1", gathered(over, [...went, did(step("s9", "Command", "npm test"))]));
  await stand(asReviews(over, { rounds: [pass("r1", { found: 3 })] }));
  await panel.getByRole("group", { name: wrong[2]!.says }).waitFor();
  assert.ok(await room() < 160, `and stays there once done: ${await room()}`);
  assert.equal(await group(/读了 1 个文件，查了 1 次，跑了 1 条命令/).getAttribute("aria-expanded"), "true");
  // Stopped: the step whose result never came says so, and its group stands open.
  const cut = looked({ state: "stopped", found: 0, open: 0 });
  await put(page, "steps:r1", gathered(cut, [{ kind: "missing", count: 12 }, { kind: "again", at: when }, ...went.slice(0, 4),
    did(step("s9", "Command", "npm test", { state: "unknown", durationMs: null, exitCode: null }))]));
  await stand(asReviews(cut, { rounds: [pass("r1", { state: "stopped", found: null })] }));
  await panel.getByText("停在这").waitFor();
  await panel.getByText("这里有 12 步没存下来").waitFor();
  await panel.getByText("09:20 服务重启，从头再审").waitFor();
});

test("the passes are picked from their line; one whose going was not kept cannot be opened, and then the second line has no arrow", { skip, timeout: 60_000 }, async t => {
  const at = (time: string) => ({ startedAt: time, endedAt: time });
  const rounds = [pass("r0", { found: 1, kept: false, ...at("2025-12-31T02:00:00Z") }), pass("r2", { found: 3, ...at("2026-01-02T01:22:00Z") }), pass("r1", { round: 2, ...at("2026-01-02T02:31:00Z") })];
  const { page, panel, bar, stand } = await watched(t, looked({ round: 2 }), { rounds });
  await put(page, "steps:r2", gathered({ state: "done" }));
  await put(page, "round:r2", looked({ id: "r2", round: 1 }, wrong));
  await bar.getByRole("button", { name: /读了 9 个文件/ }).click();
  await panel.getByRole("button", { name: "第 2 遍" }).click();
  const rows = page.getByRole("menuitem");
  assert.equal(await rows.count(), 3);
  assert.match(await rows.nth(0).innerText(), /第 2 遍[\s\S]*GPT，没挑出毛病[\s\S]*10:31/);
  assert.match(await rows.nth(2).innerText(), /过程没存/);
  assert.equal(await rows.nth(2).getAttribute("aria-disabled"), "true");
  await page.getByRole("separator").filter({ hasText: "12-31" }).waitFor();
  await rows.nth(1).click();
  await panel.getByRole("group", { name: wrong[0]!.says }).waitFor();
  await panel.getByRole("button", { name: "第 1 遍" }).click();
  await rows.nth(0).click();
  await panel.getByRole("button", { name: "第 2 遍" }).waitFor();
  // One looked at before steps were kept: nothing to open.
  await stand(asReviews(looked(), { rounds: [pass("r1", { kept: false })] }));
  await panel.waitFor({ state: "hidden" });
  assert.equal(await bar.getByRole("button", { name: /读了 9 个文件/ }).count(), 0);
  await bar.getByText(/读了 9 个文件/).waitFor();
});
