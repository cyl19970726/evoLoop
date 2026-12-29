// Web files with no server: after a Turn that wrote one the preview shows it, and a reply's link to one shows that one. See
// desktop-pages-harness.ts; the native view and the service that hands the files out are not here, only what the page asks of them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push, stood } from "./desktop-pages-harness";

const session = (n: number, title: string) => ({ projectId: uuid(1), id: uuid(600 + n), seatId: uuid(700 + n), sessionId: uuid(800 + n), sessionKey: `owned:${uuid(800 + n)}`,
  title, mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null,
  firstMessage: null, activity: "working", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: at(1), version: 1 });
const nothing = { port: null, path: "/", title: "", state: "ready", message: null, external: null, loadedAt: null, usedAt: null };
const own = { "resource:ownOptions": read({ allowed: true, reason: null, repositories: [], models: [], terminal: false }),
  "resource:ownSessions": read([session(1, "做个小店页面")]), preview: nothing };

const asked = words("q", "做个页面");
const edit = (...paths: string[]) => ({ id: "e1", turnId: "t1", nativeItemId: "e1", kind: "tool", name: "File change", summary: "Changed", preview: paths.join(", "), state: "completed",
  exitCode: null, durationMs: 1, occurredAt: at(1), origin: null, files: paths.map(path => ({ path, kind: "add", added: 1, removed: 0 })) });
const command = { id: "c1", turnId: "t1", nativeItemId: "c1", kind: "tool", name: "Command", summary: "Command", preview: "python3 build.py", state: "completed",
  exitCode: 0, durationMs: 1, occurredAt: at(1), origin: null };
const reply = (body: string) => ({ ...words("a", body), role: "assistant" });
const chat = (running: boolean, ...more: unknown[]) => chatOf([asked, ...more], [turn(running ? { state: "running", completedAt: null } : {})], { session: running ? "working" : "idle" });
const listening = (...ports: Array<[port: number, minute: number]>) => ({ commands: [], unavailable: null, check: null, asOf: at(10),
  services: ports.map(([port, minute]) => ({ pid: port, name: "node", port, since: at(minute), by: "session" })) });
const changes = (...paths: string[]) => ({ range: "turn", turnId: "t1", base: null, branch: null, files: paths.map(path => ({ path, change: "add", added: 1, removed: 0, patch: null, patchTruncated: false })),
  truncated: false, asOf: at(2), tree: null, unavailable: null, undo: { available: false, reason: "", restore: null } });
const tree = { items: [], truncated: false, root: "/work/shop" };

test("the desktop pages: a web file is shown where no server is", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  async function entered(t: Parameters<typeof open>[0], reads: Record<string, unknown> = {}, said: ReturnType<typeof chat> = chat(true)) {
    const opened = await open(t, dist, { chat: said, resources: own, sceneReads: { processes: listening(), tree, ...reads } }), { page } = opened;
    await page.evaluate((text: string) => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => { const answer = await request(name, input); return name === "place.read" ? { ok: true, value: { text } } : answer; };
    }, JSON.stringify({ open: true, wide: false, tab: "changes", pointed: null }));
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /做个小店页面/ }).click();
    await page.getByRole("heading", { name: "做个小店页面" }).waitFor({ timeout: 5_000 });
    await page.getByText("做个页面").waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.name === "processes"), undefined, { timeout: 5_000 });
    await settle(page);
    return opened;
  }
  async function settle(page: any) {
    await stood(page);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.waitForTimeout(100);
  }
  async function says(page: any, running: boolean, ...more: unknown[]) {
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(running, ...more)) });
    await settle(page);
  }
  /** What runs has changed: the service says so, and the page reads it again. */
  async function serve(page: any, processes: unknown) {
    const count = () => page.evaluate(() => (window as any).sent.filter((item: any) => item[0] === "scene.read" && item[1].read.name === "processes").length);
    const before = await count();
    await page.evaluate((value: unknown) => { (window as any).sceneReads.processes = value; }, processes);
    await push(page, "scene", { what: ["processes"] });
    await page.waitForFunction((n: number) => (window as any).sent.filter((item: any) => item[0] === "scene.read" && item[1].read.name === "processes").length > n, before, { timeout: 5_000 });
    await settle(page);
  }
  const tab = (page: any, name: string | RegExp, selected?: boolean) => page.getByRole("tab", { name, ...selected === undefined ? {} : { selected } });
  const wentTo = (page: any, count: number) => page.waitForFunction((n: number) => (window as any).sent.filter((item: any) => item[0] === "preview.go").length >= n, count, { timeout: 5_000 });
  const gone = async (sent: (name: string) => Promise<any[]>) => (await sent("preview.go")).map(input => [input.port, input.path, input.keep]);

  await t.test("a Turn that wrote a web page, with no server, shows it, under its file name", async t => {
    const { page, sent } = await entered(t, { "changes:turn": changes("index.html", "cart.css") });
    await says(page, true, edit("index.html", "cart.css"));
    assert.deepEqual(await gone(sent), [], "not while it runs");
    await says(page, false, edit("index.html", "cart.css"), reply("做好了。"));
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await wentTo(page, 1);
    assert.deepEqual(await gone(sent), [[0, "/index.html", true]]);
    await push(page, "preview", { ...nothing, port: 0, path: "/index.html", loadedAt: 1 });
    await settle(page);
    assert.equal(await page.getByRole("textbox", { name: "地址" }).inputValue(), "index.html");
    assert.equal(await page.getByRole("button", { name: "在浏览器里打开" }).isDisabled(), true);
    await says(page, false, edit("index.html", "cart.css"), reply("做好了。"));
    assert.equal((await gone(sent)).length, 1, "once");
  });

  await t.test("the one the reply links to is shown, by a full path too", async t => {
    const { page, sent } = await entered(t, { "changes:turn": changes("index.html", "web/关于.html") });
    await says(page, true, edit("index.html", "web/关于.html"));
    await says(page, false, edit("index.html", "web/关于.html"), reply("打开 [关于页](/work/shop/web/%E5%85%B3%E4%BA%8E.html) 看看"));
    await wentTo(page, 1);
    assert.deepEqual(await gone(sent), [[0, "/web/%E5%85%B3%E4%BA%8E.html", true]]);
  });

  await t.test("what a command wrote is asked of the service, and of several the index comes first", async t => {
    const { page, sent } = await entered(t, { "changes:turn": changes("a.html", "site/index.html", "site/x.html") });
    await says(page, true, command);
    await says(page, false, command, reply("生成好了。"));
    await wentTo(page, 1);
    assert.deepEqual(await gone(sent), [[0, "/site/index.html", true]]);
  });

  await t.test("a server that answers is looked at, not the file; one that comes later takes the preview from the file", async t => {
    const first = await entered(t, { processes: listening([3000, -30]), "changes:turn": changes("index.html") });
    await says(first.page, true, edit("index.html"));
    await says(first.page, false, edit("index.html"), reply("改好了。"));
    await first.page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.probe" && item[1].port === 3000), undefined, { timeout: 5_000 });
    await settle(first.page);
    assert.deepEqual(await gone(first.sent), []);

    const { page, sent } = await entered(t, { "changes:turn": changes("index.html") });
    await says(page, true, edit("index.html"));
    await says(page, false, edit("index.html"), reply("做好了。"));
    await wentTo(page, 1);
    await page.evaluate((value: unknown) => { (window as any).sceneReads.processes = value; }, listening([3000, 1]));
    await push(page, "scene", { what: ["processes"] });
    await wentTo(page, 2);
    assert.deepEqual((await gone(sent))[1], [3000, "/", true]);
  });

  await t.test("a server the Turn started and stopped again does not keep the file from being shown", async t => {
    const { page, sent } = await entered(t, { "changes:turn": changes("index.html") });
    await says(page, true, edit("index.html"));
    await serve(page, listening([3000, 1]));
    await wentTo(page, 1);
    await serve(page, listening());
    await says(page, false, edit("index.html"), reply("做好了。"));
    await wentTo(page, 2);
    assert.deepEqual((await gone(sent)).map(go => go[0]), [3000, 0]);
  });

  await t.test("come back to, the preview still shows the file, though something that is no page listens", async t => {
    const { page, sent } = await entered(t, { processes: listening([5432, -30]), "changes:turn": changes("index.html") });
    await page.evaluate(() => { (window as any).notPages = [5432]; });
    await says(page, true, edit("index.html"));
    await says(page, false, edit("index.html"), reply("做好了。"));
    await wentTo(page, 1);
    await push(page, "preview", { ...nothing, port: 0, path: "/index.html", loadedAt: 1 });
    await settle(page);
    await page.getByRole("complementary", { name: "项目导航" }).getByRole("button", { name: "今天" }).click();
    await settle(page);
    const before = (await sent("preview.show")).length;
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /做个小店页面/ }).click();
    await page.waitForFunction((n: number) => (window as any).sent.filter((item: any) => item[0] === "preview.show").length > n, before, { timeout: 5_000 });
    await settle(page);
    assert.deepEqual([...new Set((await sent("preview.show")).slice(before).map(input => input.port))], [0]);
  });

  await t.test("a page they have typed in since the Turn began is not turned to the file", async t => {
    const { page, sent } = await entered(t, { "changes:turn": changes("index.html") });
    await tab(page, /预览/).click();
    await says(page, true, edit("index.html"));
    await push(page, "preview", { ...nothing, port: 0, path: "/about.html", loadedAt: 1, usedAt: Date.now(), typedAt: Date.now(), wandered: false });
    await says(page, false, edit("index.html"), reply("做好了。"));
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.probe" && item[1].port === 0), undefined, { timeout: 5_000 });
    await settle(page);
    assert.deepEqual(await gone(sent), []);
  });

  await t.test("a page typed in is not turned to a file a later Turn writes while they are on another tab", async t => {
    const { page, sent } = await entered(t, { "changes:turn": changes("index.html") });
    await says(page, true, edit("index.html"));
    await says(page, false, edit("index.html"), reply("做好了。"));
    await wentTo(page, 1);
    await push(page, "preview", { ...nothing, port: 0, path: "/index.html", loadedAt: 1, usedAt: Date.now(), typedAt: Date.now(), wandered: false });
    await tab(page, "文件").click();
    const second = (running: boolean) => chatOf([asked, edit("index.html"), reply("做好了。"), words("q2", "再做一页", "t2"), { ...edit("about.html"), id: "e2", nativeItemId: "e2", turnId: "t2" },
      ...running ? [] : [{ ...reply("也做好了。"), id: "a2", nativeItemId: "a2", turnId: "t2" }]],
    [turn(), turn({ id: "t2", startedAt: at(3), ...running ? { state: "running", completedAt: null } : { completedAt: at(4) } })], { session: running ? "working" : "idle" });
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(true)) });
    await settle(page);
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(false)) });
    await tab(page, /预览.*有新的/).waitFor({ timeout: 5_000 });
    await settle(page);
    assert.equal((await gone(sent)).length, 1);
  });

  await t.test("a server still running whose first page is no page keeps the file from being shown", async t => {
    const said = await entered(t, { processes: listening([3000, -30]), "changes:turn": changes("index.html") });
    await said.page.evaluate(() => { (window as any).notPages = ["3000/"]; });
    await says(said.page, true, edit("index.html"));
    await says(said.page, false, edit("index.html"), reply("接口页在 http://localhost:3000/docs"));
    await wentTo(said.page, 1);
    await said.page.waitForTimeout(500);
    assert.deepEqual((await gone(said.sent)).map(go => [go[0], go[1]]), [[3000, "/docs"]]);

    const on = await entered(t, { processes: listening([3000, -30]), "changes:turn": changes("index.html") });
    await on.page.evaluate(() => { (window as any).notPages = ["3000/"]; });
    await tab(on.page, /预览/).click();
    await push(on.page, "preview", { ...nothing, port: 3000, path: "/app/", loadedAt: 1 });
    await says(on.page, true, edit("index.html"));
    await says(on.page, false, edit("index.html"), reply("改好了。"));
    await on.page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.probe" && item[1].path === "/app/"), undefined, { timeout: 5_000 });
    await settle(on.page);
    assert.deepEqual(await gone(on.sent), []);
  });

  await t.test("somebody who turned to another tab in the Turn gets the mark alone", async t => {
    const { page, sent } = await entered(t, { "changes:turn": changes("index.html") });
    await says(page, true, edit("index.html"));
    await tab(page, "文件").click();
    await says(page, false, edit("index.html"), reply("做好了。"));
    await tab(page, /预览.*有新的/).waitFor({ timeout: 5_000 });
    assert.deepEqual(await gone(sent), []);
    await tab(page, /预览/).click();
    await wentTo(page, 1);
    assert.deepEqual(await gone(sent), [[0, "/index.html", true]]);
  });

  await t.test("a Turn over before the page was looked at opens nothing", async t => {
    const { page, sent } = await entered(t, { "changes:turn": changes("index.html") }, chat(false, edit("index.html"), reply("做好了。")));
    await page.waitForTimeout(500);
    assert.deepEqual(await gone(sent), []);
    assert.deepEqual(await sent("preview.probe"), []);
  });

  await t.test("a link to a web page shows that page; where the service cannot hand files out it is read among them", async t => {
    const said = chat(false, edit("about.html"), reply("[看页面](/work/shop/about.html)"));
    const { page, sent } = await entered(t, {}, said);
    await page.getByRole("button", { name: "看页面", exact: true }).click();
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await wentTo(page, 1);
    assert.deepEqual(await gone(sent), [[0, "/about.html", undefined]]);
    await page.evaluate(() => { (window as any).notPages = [0]; });
    await tab(page, "改动").click();
    await page.getByRole("button", { name: "看页面", exact: true }).click();
    await tab(page, "文件", true).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.name === "file" && item[1].read.path === "about.html"), undefined, { timeout: 5_000 });
    assert.equal((await gone(sent)).length, 1);
  });

  const written = (words_: string) => ({ kind: "html", path: "demo/index.html", byteSize: words_.length, text: words_, truncated: false });
  /** A session that only talks has no repository: nothing says what a command changed. */
  const untold = { ...changes(), files: [], turnId: undefined, unavailable: "这个会话的工作目录不是一个 Git 工作树，看不了改动" };
  const reloads = async (sent: (name: string) => Promise<any[]>) => (await sent("preview.reload")).map(input => input.itself);
  const looked = (page: any, count: number) => page.waitForFunction((n: number) => (window as any).sent.filter((item: any) => item[0] === "scene.read" && item[1].read.name === "file").length >= n, count, { timeout: 5_000 });
  const rests = async (page: any, version: number) => {
    await push(page, "resource:ownSessions", read([{ ...session(1, "做个小店页面"), activity: "idle", version }]));
    await settle(page);
  };
  const writes = (page: any, words_: string) => page.evaluate((value: unknown) => { (window as any).sceneReads.file = value; }, written(words_));
  /** The preview stands on demo/index.html, its words looked at once. */
  async function filed(t: Parameters<typeof open>[0], more: Record<string, unknown> = {}) {
    const { page, sent } = await entered(t, { file: written("<h1>要买的</h1>"), "changes:turn": untold });
    await tab(page, /预览/).click();
    const stands = { ...nothing, port: 0, path: "/demo/index.html", loadedAt: Date.now(), typedAt: null, ...more };
    await push(page, "preview", stands);
    await looked(page, 1);
    await settle(page);
    return { page, sent, stands };
  }

  await t.test("one only clicked in since the work began is left, with a mark, though nothing has said yet that the Turn is over", async t => {
    const { page, sent, stands } = await filed(t);
    await push(page, "preview", { ...stands, usedAt: Date.now() });
    await writes(page, "<h1>今天要买的</h1>");
    // The session rests before the conversation says so.
    await rests(page, 2);
    await page.getByRole("button", { name: "重新读取，改过了" }).waitFor({ timeout: 5_000 });
    await says(page, false, reply("改好了。"));
    assert.deepEqual(await reloads(sent), []);
  });

  await t.test("clicked in before the work began, it is read again", async t => {
    const { page, sent } = await entered(t, { file: written("<h1>要买的</h1>"), "changes:turn": untold }, chat(false));
    await tab(page, /预览/).click();
    await push(page, "preview", { ...nothing, port: 0, path: "/demo/index.html", loadedAt: Date.now(), usedAt: Date.now(), typedAt: null });
    await looked(page, 1);
    await settle(page);
    const second = (running: boolean) => chatOf([asked, words("q2", "改标题", "t2"), ...running ? [] : [{ ...reply("改好了。"), id: "a2", nativeItemId: "a2", turnId: "t2" }]],
      [turn(), turn({ id: "t2", startedAt: at(3), ...running ? { state: "running", completedAt: null } : { completedAt: at(4) } })], { session: running ? "working" : "idle" });
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(true)) });
    await settle(page);
    await writes(page, "<h1>今天要买的</h1>");
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(false)) });
    await rests(page, 2);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("a link followed in the page: the words of the page it goes to are read as that load begins", async t => {
    const { page, sent, stands } = await filed(t);
    await writes(page, "<p>乙</p>");
    // Begun after the one that stands there, and before any change seen from here on.
    const going = { ...stands, loadedAt: stands.loadedAt + 1, going: "/demo/b.html" };
    await push(page, "preview", { ...going, state: "loading" });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.name === "file" && item[1].read.path === "demo/b.html"), undefined, { timeout: 5_000 });
    await settle(page);
    // Written while the page it went to still loads.
    await writes(page, "<p>乙改了</p>");
    await push(page, "preview", { ...going, path: "/demo/b.html" });
    await settle(page);
    await says(page, false, reply("改好了。"));
    await rests(page, 2);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("the first read of a load, answered after the last one made, is still held against", async t => {
    const { page, sent } = await entered(t, { file: written("<h1>要买的</h1>"), "changes:turn": untold });
    await tab(page, /预览/).click();
    const stands = { ...nothing, port: 0, path: "/demo/index.html", loadedAt: Date.now(), typedAt: null };
    await page.evaluate(() => { const w = window as any; w.sceneReads.file = new Promise(done => { w.first = done; }); });
    await push(page, "preview", { ...stands, state: "loading" });
    await looked(page, 1);
    await writes(page, "<h1>今天要买的</h1>");
    await push(page, "preview", stands);
    await looked(page, 2);
    await says(page, false, reply("改好了。"));
    await rests(page, 2);
    await settle(page);
    assert.deepEqual(await reloads(sent), []);
    await page.evaluate((value: unknown) => (window as any).first(value), written("<h1>要买的</h1>"));
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("a later load is the one asked about later, though the clock was set back in between", async t => {
    const { page, sent, stands } = await filed(t);
    await writes(page, "<h1>今天要买的</h1>");
    await push(page, "preview", { ...stands, loadedAt: stands.loadedAt - 60_000 });
    await looked(page, 2);
    await settle(page);
    await says(page, false, reply("改好了。"));
    await rests(page, 2);
    await looked(page, 3);
    await settle(page);
    assert.deepEqual(await reloads(sent), []);
  });

  await t.test("and where it is loaded before that first read is answered, the first read still counts", async t => {
    const { page, sent } = await entered(t, { file: written("<h1>要买的</h1>"), "changes:turn": untold });
    await tab(page, /预览/).click();
    const stands = { ...nothing, port: 0, path: "/demo/index.html", loadedAt: Date.now(), typedAt: null };
    const hold = (name: string) => page.evaluate((key: string) => { const w = window as any; w.sceneReads.file = new Promise(done => { w[key] = done; }); }, name);
    const answer = (name: string, words_: string) => page.evaluate(([key, value]) => (window as any)[key as string](value), [name, written(words_)] as const);
    await hold("first");
    await push(page, "preview", { ...stands, state: "loading" });
    await looked(page, 1);
    await hold("second");
    await push(page, "preview", stands);
    await looked(page, 2);
    // The one asked later is answered first.
    await answer("second", "<h1>今天要买的</h1>");
    await settle(page);
    await answer("first", "<h1>要买的</h1>");
    await settle(page);
    await says(page, false, reply("改好了。"));
    await rests(page, 2);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("what the page is loaded with is read as the load begins, not once it is done", async t => {
    const { page, sent } = await entered(t, { file: written("<h1>要买的</h1>"), "changes:turn": untold });
    await tab(page, /预览/).click();
    const stands = { ...nothing, port: 0, path: "/demo/index.html", loadedAt: Date.now(), typedAt: null };
    await push(page, "preview", { ...stands, state: "loading" });
    await looked(page, 1);
    await settle(page);
    // Written while the page still loads.
    await writes(page, "<h1>今天要买的</h1>");
    await push(page, "preview", stands);
    await looked(page, 2);
    await says(page, false, reply("改好了。"));
    await rests(page, 2);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("a file shown is looked at itself once the work is over, whatever its steps said, and read again where its words are others", async t => {
    const { page, sent } = await filed(t);
    await writes(page, "<h1>今天要买的</h1>");
    // Not one step says that it changes a file.
    await says(page, true, reply("我只改大标题。"));
    assert.deepEqual(await reloads(sent), [], "not while it works");
    await says(page, false, reply("改好了。"));
    await rests(page, 2);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
    await settle(page);
    assert.deepEqual(await reloads(sent), [true], "once, and as the client's own");
  });

  await t.test("while a helper it opened still writes, the file shown is not looked at yet", async t => {
    const { page, sent } = await filed(t), listed = (more: object) => push(page, "resource:ownSessions", read([{ ...session(1, "做个小店页面"), activity: "idle", ...more }]));
    await writes(page, "<h1>今天要买的</h1>");
    await listed({ version: 2, helpersAtWork: true });
    await says(page, false, reply("分给帮手了。"));
    assert.deepEqual(await reloads(sent), []);
    await listed({ version: 3 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
    await settle(page);
    assert.deepEqual(await reloads(sent), [true]);
  });

  await t.test("a file whose words are the same is not read again; one typed into only says it has changed", async t => {
    const same = await filed(t);
    await says(same.page, false, reply("看过了。"));
    await rests(same.page, 2);
    await looked(same.page, 2);
    await settle(same.page);
    assert.deepEqual(await reloads(same.sent), []);

    const typed = await filed(t, { usedAt: Date.now(), typedAt: Date.now() });
    await writes(typed.page, "<h1>今天要买的</h1>");
    await says(typed.page, false, reply("改好了。"));
    await rests(typed.page, 2);
    await typed.page.getByRole("button", { name: "重新读取，改过了" }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await reloads(typed.sent), []);
  });

  await t.test("where nobody can tell what was changed, the web page the reply links to is shown", async t => {
    for (const [link, path] of [["[demo/index.html](/work/shop/demo/index.html)", "/demo/index.html"], ["[页面](./demo/shop.html#top)", "/demo/shop.html"]] as const) {
      const { page, sent } = await entered(t, { "changes:turn": untold });
      await says(page, true, command);
      await says(page, false, command, reply(`做好了：${link}，说明在 [说明](demo/notes.md)`));
      await wentTo(page, 1);
      assert.deepEqual(await gone(sent), [[0, path, true]]);
    }
    // Told that nothing of the web was written, a link alone opens nothing.
    const told = await entered(t, { "changes:turn": changes("a.txt") });
    await says(told.page, true, command);
    await says(told.page, false, command, reply("页面还是 [demo/index.html](/work/shop/demo/index.html)"));
    await told.page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.name === "changes"), undefined, { timeout: 5_000 });
    await told.page.waitForTimeout(500);
    assert.deepEqual(await gone(told.sent), []);
  });

  await t.test("a web page a helper of the agent's wrote is shown too", async t => {
    const helper = { ...command, id: "h1", nativeItemId: "h1", name: "Task", summary: "Task", preview: "做首页" };
    const { page, sent } = await entered(t, { "changes:turn": changes("index.html") });
    await says(page, true, helper);
    await says(page, false, helper, reply("做好了。"));
    await wentTo(page, 1);
    assert.deepEqual(await gone(sent), [[0, "/index.html", true]]);
  });
});
