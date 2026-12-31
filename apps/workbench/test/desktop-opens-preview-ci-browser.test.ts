// A session's preview opens by itself when a page is ready, without taking the cursor, and only marks its tab where the person is at something
// else. See desktop-pages-harness.ts; the native view of the preview is not here, only what the page asks of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push, stood } from "./desktop-pages-harness";

const session = (n: number, title: string) => ({ projectId: uuid(1), id: uuid(600 + n), seatId: uuid(700 + n), sessionId: uuid(800 + n), sessionKey: `owned:${uuid(800 + n)}`,
  title, mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null,
  firstMessage: null, activity: "working", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: at(1), version: 1 });
const own = { "resource:ownOptions": read({ allowed: true, reason: null, repositories: [], models: [], terminal: false }),
  "resource:ownSessions": read([session(1, "做个小店页面"), session(2, "核对口径")]), preview: { port: null, path: "/", title: "", state: "ready", message: null, external: null } };

/** The Turn that runs began at minute 0; a server begun at a later minute is its own. */
const asked = words("q", "开个服务");
const running = turn({ state: "running", completedAt: null });
const chat = (...more: unknown[]) => chatOf([asked, ...more], [running], { session: "working" });
const listening = (...ports: Array<[port: number, minute: number]>) => ({ commands: [], unavailable: null, check: null, asOf: at(10),
  services: ports.map(([port, minute]) => ({ pid: port, name: "node", port, since: at(minute), by: "session" })) });
const reply = (body: string) => ({ ...words("a", body), role: "assistant" });

test("the desktop pages: a session's preview opens by itself", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  /** A session's page, looked at once: what it lists and says then is known to it. `kept`: how its right half was left. */
  async function entered(t: Parameters<typeof open>[0], kept: Record<string, unknown>, services: unknown = listening(), said: unknown[] = [], resources: typeof own = own) {
    const opened = await open(t, dist, { chat: chat(...said), resources, sceneReads: { processes: services } }), { page } = opened;
    await page.evaluate((text: string) => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => { const answer = await request(name, input); return name === "place.read" ? { ok: true, value: { text } } : answer; };
    }, JSON.stringify({ open: true, wide: false, tab: "changes", pointed: null, ...kept }));
    await enter(page, "做个小店页面");
    return opened;
  }
  async function enter(page: any, title: string) {
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: new RegExp(title) }).click();
    await page.getByRole("heading", { name: title }).waitFor({ timeout: 5_000 });
    await page.getByText("开个服务").waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.name === "processes"), undefined, { timeout: 5_000 });
    await settle(page);
  }
  /** What the page was told has been drawn and acted on. */
  async function settle(page: any) {
    await stood(page);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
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
  /** The Turn that ran is over. */
  async function over(page: any, ...said: unknown[]) {
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([asked, ...said], [turn({ completedAt: at(3) })])) });
    await settle(page);
  }
  /** What runs has changed, and the Turn is over with it still running: when a server that no reply gives is turned to. */
  async function left(page: any, processes: unknown, ...said: unknown[]) {
    await serve(page, processes);
    await over(page, ...said);
  }
  const tab = (page: any, name: string | RegExp, selected?: boolean) => page.getByRole("tab", { name, ...selected === undefined ? {} : { selected } });
  const goneTo = (page: any, port: number) => page.waitForFunction((wanted: number) => (window as any).sent.some((item: any) => item[0] === "preview.go" && item[1].port === wanted), port, { timeout: 5_000 });
  const marked = (page: any) => tab(page, /预览.*有新的/).waitFor({ timeout: 5_000 });

  await t.test("a server started in this Turn opens the right half on its page when the Turn is over", async t => {
    const { page, sent } = await entered(t, { open: false });
    await serve(page, listening([3000, 1]));
    assert.deepEqual(await sent("preview.probe"), [], "not while the Turn runs: a test's server is gone by its end");
    await over(page);
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await goneTo(page, 3000);
    assert.deepEqual(await sent("preview.probe"), [{ spaceId: "a".repeat(32), sessionId: uuid(801), port: 3000, path: "/" }]);
    // Only the first: a second one beside it does not turn the page again.
    await serve(page, listening([3000, 1], [3001, 2]));
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "preview.probe").length === 2, undefined, { timeout: 5_000 });
    await settle(page);
    assert.deepEqual((await sent("preview.go")).map(input => input.port), [3000]);
  });

  await t.test("an address its reply gives is gone to once the reply is said, from whatever tab is shown", async t => {
    const { page, sent } = await entered(t, {}, listening([3000, -30]));
    assert.deepEqual(await sent("preview.probe"), []);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("开好了：http://localhost:3000/shop ，别的 http://localhost:9999/ 不是"))) });
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await goneTo(page, 3000);
    assert.deepEqual((await sent("preview.probe")).map(input => [input.port, input.path]), [[3000, "/shop"]]);
  });

  await t.test("what was there when the session was opened turns nothing, and a port that is no web page does not either", async t => {
    const { page, sent } = await entered(t, {}, listening([3000, 1]), [reply("开着：http://localhost:3000/")]);
    await page.evaluate(() => { (window as any).notPages = [3306]; });
    await left(page, listening([3000, 1], [3306, 2]));
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.probe"), undefined, { timeout: 5_000 });
    await settle(page);
    assert.deepEqual((await sent("preview.probe")).map(input => input.port), [3306]);
    await tab(page, "改动", true).waitFor({ timeout: 5_000 });
    assert.equal(await tab(page, /有新的/).count(), 0);
  });

  /** A second Turn after the one that runs, over with a web file written in it, or still running. */
  const second = (running: boolean, ...before: unknown[]) => chatOf([asked, ...before, words("q2", "接着做", "t2"), ...running ? [] : [
    { id: "w2", kind: "tool", turnId: "t2", sequence: 4, occurredAt: at(5), state: "completed", name: "Write", title: "index.html", files: [{ kind: "add", path: "index.html" }] },
    { ...words("a2", "做好了", "t2"), role: "assistant" }]],
  [turn({ completedAt: at(3) }), turn({ id: "t2", state: running ? "running" : "completed", startedAt: at(4), completedAt: running ? null : at(6) })], running ? { session: "working" } : {});
  const probes = (page: any, count: number) => page.waitForFunction((n: number) => (window as any).sent.filter((item: any) => item[0] === "preview.probe").length >= n, count, { timeout: 15_000 });

  await t.test("a server with no page yet turns nothing; its page written later is turned to when the Turn is over", async t => {
    const { page, sent } = await entered(t, { open: false });
    // Only a list of files, as the application's probe says of it: asked again twice, and given up.
    await page.evaluate(() => { (window as any).notPages = [3000]; });
    await left(page, listening([3000, 1]));
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "preview.probe").length === 3, undefined, { timeout: 15_000 });
    await settle(page);
    assert.deepEqual(await sent("preview.go"), []);
    await page.evaluate(() => { (window as any).notPages = []; });
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(false)) });
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await goneTo(page, 3000);
  });

  await t.test("a port its reply has opened on another path is not turned to again when a later Turn writes a page", async t => {
    const { page, sent } = await entered(t, {});
    await page.evaluate(() => { (window as any).notPages = ["3000/"]; });
    await serve(page, listening([3000, 1]));
    const said = reply("开好了：http://localhost:3000/shop/");
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(said)) });
    await goneTo(page, 3000);
    // The port's first page has been asked about to the last.
    await over(page, said);
    await probes(page, 4);
    await tab(page, "改动").click();
    await page.evaluate(() => { (window as any).notPages = []; });
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(false, said)) });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.name === "changes" && item[1].read.range === "turn"), undefined, { timeout: 5_000 });
    await page.waitForTimeout(400);
    assert.equal((await sent("preview.go")).length, 1);
    await tab(page, "改动", true).waitFor({ timeout: 5_000 });
  });

  await t.test("the next Turn begun while a server with no page yet is being asked: its page is still turned to", async t => {
    const { page } = await entered(t, { open: false });
    await page.evaluate(() => { (window as any).holdProbes = true; });
    await left(page, listening([3000, 1]));
    await page.waitForFunction(() => (window as any).probing?.length === 1, undefined, { timeout: 5_000 });
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(true)) });
    await settle(page);
    await page.evaluate(() => { (window as any).holdProbes = false; (window as any).probing[0](false); });
    await settle(page);
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(false)) });
    await goneTo(page, 3000);
  });

  await t.test("an older server with a page does not keep a new one, with none yet, from being asked again", async t => {
    const { page } = await entered(t, { open: false }, listening([3001, -30]));
    await page.evaluate(() => { (window as any).notPages = [3000]; });
    await left(page, listening([3001, -30], [3000, 1]));
    await probes(page, 1);
    await page.evaluate(() => { (window as any).notPages = []; });
    await push(page, "chat", { kind: "snapshot", snapshot: read(second(false)) });
    await goneTo(page, 3000);
  });

  await t.test("what is being typed, a pinyin still being composed with it, stays where it is", async t => {
    const { page } = await entered(t, { open: false });
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await box.click();
    await box.evaluate((element: HTMLElement) => { const seen = window as any; seen.ended = 0; seen.left = 0; element.addEventListener("compositionend", () => seen.ended++); element.addEventListener("blur", () => seen.left++); });
    const input = await page.context().newCDPSession(page);
    await input.send("Input.imeSetComposition", { text: "kai", selectionStart: 3, selectionEnd: 3 });
    await left(page, listening([3000, 1]));
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await goneTo(page, 3000);
    await settle(page);
    assert.deepEqual(await page.evaluate(() => [(window as any).ended, (window as any).left]), [0, 0]);
    await input.send("Input.insertText", { text: "开" });
    assert.equal(await box.inputValue(), "开");
  });

  /** As the application says of the page of the preview: when they last clicked or typed in it, and when they last typed. */
  const inUse = (usedAt: number | null, typedAt: number | null, path = "/", wandered = false) =>
    ({ port: 3000, path, title: "示例小店", state: "ready", message: null, external: null, loadedAt: Date.now() - 60_000, usedAt, typedAt, wandered });

  /** 重新读取, lit for a page found and not gone to. */
  const waiting = (page: any) => page.getByRole("button", { name: "重新读取，有新的" });

  await t.test("a page they have typed in is not taken from under them, whenever they typed: pressing 预览 shows it still, and 重新读取 turns to the new one", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    // Typed before the Turn that runs was looked at.
    await push(page, "preview", inUse(Date.now() - 30_000, Date.now() - 30_000));
    await settle(page);
    await left(page, listening([3000, -30], [3001, 1]));
    await waiting(page).waitFor({ timeout: 5_000 });
    // Said on the button that turns there; its own tab, which would turn nothing, says nothing.
    assert.equal(await tab(page, /有新的/).count(), 0);
    await tab(page, /预览/).click();
    await settle(page);
    assert.deepEqual(await sent("preview.go"), []);
    await tab(page, "文件").click();
    await marked(page);
    await tab(page, /预览/).click();
    await waiting(page).waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.deepEqual(await sent("preview.go"), []);
    await waiting(page).click();
    await goneTo(page, 3001);
    await settle(page);
    assert.equal(await waiting(page).count(), 0);
    assert.equal(await tab(page, /有新的/).count(), 0);
    assert.deepEqual(await sent("preview.reload"), []);
  });

  await t.test("a click alone turns it as before; one they clicked their way elsewhere in is left, and marked", async t => {
    const only = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(only.page, "preview", inUse(Date.now(), null));
    await settle(only.page);
    await left(only.page, listening([3000, -30], [3001, 1]));
    await goneTo(only.page, 3001);

    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "preview", inUse(Date.now(), null, "/cart", true));
    await settle(page);
    await left(page, listening([3000, -30], [3001, 1]));
    await marked(page);
    assert.deepEqual(await sent("preview.go"), []);
  });

  await t.test("an address of the page they are on is nothing new to them", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30], [3001, -30]));
    await push(page, "preview", inUse(Date.now() - 30_000, Date.now() - 30_000, "/shop"));
    await settle(page);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("还在 http://localhost:3000/shop"))) });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.probe"), undefined, { timeout: 5_000 });
    await settle(page);
    assert.equal(await tab(page, /有新的/).count(), 0);
    assert.deepEqual(await sent("preview.go"), []);
  });

  await t.test("a probe answered while they are away from the page they stand on leaves no mark for that same page", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "preview", inUse(Date.now() - 30_000, Date.now() - 30_000, "/shop"));
    // As the application does: it says how the page stands to whoever watches it anew.
    await page.evaluate(() => {
      const bridge = (window as any).evoloop, subscribe = bridge.subscribe;
      const last = { port: 3000, path: "/shop", title: "", state: "ready", message: null, external: null, loadedAt: 1, usedAt: 1, typedAt: 1, wandered: false };
      bridge.subscribe = (topic: any, listener: (value: unknown) => void) => subscribe(topic, topic.kind === "preview" ? () => listener(last) : listener);
      (window as any).holdProbes = true;
    });
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("还在 http://localhost:3000/shop"))) });
    await page.waitForFunction(() => (window as any).probing?.length === 1, undefined, { timeout: 5_000 });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /核对口径/ }).click();
    await page.getByRole("heading", { name: "核对口径" }).waitFor({ timeout: 5_000 });
    await page.evaluate(() => { (window as any).holdProbes = false; (window as any).probing[0](true); });
    await enter(page, "做个小店页面");
    await settle(page);
    assert.equal(await tab(page, /有新的/).count(), 0);
    assert.deepEqual(await sent("preview.go"), []);
  });

  await t.test("on another tab, an address of the page the preview holds is marked all the same: they do not see that page", async t => {
    const { page } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "preview", inUse(null, null));
    await tab(page, "改动").click();
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("改好了：http://localhost:3000/"))) });
    await marked(page);
  });

  await t.test("the next Turn begun before the answer: the page they are on is still nothing new", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "preview", inUse(Date.now() - 30_000, Date.now() - 30_000, "/shop"));
    await page.evaluate(() => { (window as any).holdProbes = true; });
    const said = reply("还在 http://localhost:3000/shop");
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(said)) });
    await page.waitForFunction(() => (window as any).probing?.length === 1, undefined, { timeout: 5_000 });
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([asked, said], [running, turn({ id: "t2", startedAt: at(5), state: "running", completedAt: null })], { session: "working" })) });
    await settle(page);
    await page.evaluate(() => { (window as any).probing[0](true); });
    await settle(page);
    assert.equal(await tab(page, /有新的/).count(), 0);
    assert.deepEqual(await sent("preview.go"), []);
  });

  await t.test("come back to from another page, a page they typed in is still not turned: 重新读取 is what turns it", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    // The application says how the page stands to whoever watches it anew.
    await page.evaluate(() => {
      const bridge = (window as any).evoloop, subscribe = bridge.subscribe, said = (window as any).push;
      let last: unknown;
      (window as any).push = (key: string, message: unknown) => { if (key === "preview") last = message; said(key, message); };
      bridge.subscribe = (topic: any, listener: (value: unknown) => void) => subscribe(topic, topic.kind === "preview" ? (value: unknown) => listener(last ?? value) : listener);
    });
    await push(page, "preview", inUse(Date.now() - 30_000, Date.now() - 30_000));
    await settle(page);
    await left(page, listening([3000, -30], [3001, 1]));
    await waiting(page).waitFor({ timeout: 5_000 });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /核对口径/ }).click();
    await page.getByRole("heading", { name: "核对口径" }).waitFor({ timeout: 5_000 });
    await enter(page, "做个小店页面");
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.deepEqual(await sent("preview.go"), []);
    await tab(page, /预览/).click();
    await page.waitForTimeout(300);
    assert.deepEqual(await sent("preview.go"), []);
    await waiting(page).click();
    await goneTo(page, 3001);
  });

  await t.test("someone typing in the terminal gets a mark, and looking at the preview then shows the new page", async t => {
    const { page, sent } = await entered(t, {});
    // As xterm makes it: the cursor is in a box inside the terminal's own element.
    await page.evaluate(() => { const terminal = document.body.appendChild(document.createElement("div")); terminal.className = "xterm"; terminal.appendChild(document.createElement("textarea")).focus(); });
    await left(page, listening([3000, 1]));
    await marked(page);
    await tab(page, "改动", true).waitFor({ timeout: 5_000 });
    assert.deepEqual(await sent("preview.go"), []);
    await tab(page, /预览/).click();
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await goneTo(page, 3000);
    assert.equal(await tab(page, /有新的/).count(), 0);
  });

  await t.test("on the preview already, a new address only changes it, though they turned there themselves", async t => {
    const { page, sent } = await entered(t, {});
    await tab(page, "预览").click();
    await left(page, listening([3000, 1]));
    await goneTo(page, 3000);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("开好了：http://localhost:3000/shop"))) });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go" && item[1].path === "/shop"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("preview.go")).map(input => input.path), ["/", "/shop"]);
  });

  await t.test("a picked element is not taken from under them: the address waits till it is let go", async t => {
    const picked = { kind: "preview", label: "button", where: ["http://localhost:3000/"], quote: "" };
    const { page, sent } = await entered(t, { pointed: picked });
    await left(page, listening([3000, 1]));
    await marked(page);
    await tab(page, /预览/).click();
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await settle(page);
    assert.deepEqual(await sent("preview.go"), []);
    await page.getByRole("group", { name: "带着选中的一处" }).getByRole("button", { name: "移除" }).click();
    await goneTo(page, 3000);
  });

  await t.test("with a mark up, the address they press in the chat is the one shown", async t => {
    const { page, sent } = await entered(t, {}, listening([3000, -30]));
    await tab(page, "文件").click();
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("商店 http://localhost:3000/shop ，后台 http://localhost:3000/admin"))) });
    await marked(page);
    await page.getByRole("link", { name: "http://localhost:3000/shop" }).click();
    await goneTo(page, 3000);
    await settle(page);
    assert.deepEqual((await sent("preview.go")).map(input => input.path), ["/shop"]);
    assert.equal(await tab(page, /有新的/).count(), 0);
  });

  await t.test("an answer that comes after they have pressed an address does not take its place", async t => {
    const { page, sent } = await entered(t, {}, listening(), [reply("开着：http://localhost:3000/shop")]);
    await page.evaluate(() => { (window as any).holdProbes = true; });
    await left(page, listening([3001, 1]), reply("开着：http://localhost:3000/shop"));
    await page.waitForFunction(() => (window as any).probing?.length === 1, undefined, { timeout: 5_000 });
    await page.getByRole("link", { name: "http://localhost:3000/shop" }).click();
    await goneTo(page, 3000);
    await page.evaluate(() => { (window as any).probing[0](true); });
    await settle(page);
    assert.deepEqual((await sent("preview.go")).map(input => input.port), [3000]);
  });

  await t.test("asked about a server, gone and back before the answer: the page that is up is marked", async t => {
    const { page } = await entered(t, {});
    await page.evaluate(() => { (window as any).holdProbes = true; });
    await left(page, listening([3000, 1]));
    await page.waitForFunction(() => (window as any).probing?.length === 1, undefined, { timeout: 5_000 });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /核对口径/ }).click();
    await page.getByRole("heading", { name: "核对口径" }).waitFor({ timeout: 5_000 });
    await enter(page, "做个小店页面");
    await page.evaluate(() => { (window as any).probing[0](true); });
    await marked(page);
    await tab(page, "改动", true).waitFor({ timeout: 5_000 });
  });

  await t.test("someone writing in a box on the right half is not turned away from it", async t => {
    const { page, sent } = await entered(t, {});
    await page.getByRole("tabpanel").evaluate((panel: HTMLElement) => panel.appendChild(document.createElement("textarea")).focus());
    await left(page, listening([3000, 1]));
    await marked(page);
    await tab(page, "改动", true).waitFor({ timeout: 5_000 });
    assert.deepEqual(await sent("preview.go"), []);
  });

  await t.test("after they turned to another tab themselves in this Turn, a mark", async t => {
    const { page } = await entered(t, {});
    await tab(page, "文件").click();
    await left(page, listening([3000, 1]));
    await marked(page);
    await tab(page, "文件", true).waitFor({ timeout: 5_000 });
  });

  await t.test("after they put the right half away, the button that opens it is marked, and opens it on the preview", async t => {
    const { page } = await entered(t, {});
    await page.getByRole("button", { name: "收起右半边" }).click();
    await left(page, listening([3000, 1]));
    await page.getByRole("button", { name: "打开右边，预览有新的" }).click();
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
  });

  await t.test("gone to another page and back in the same Turn, a mark", async t => {
    const { page } = await entered(t, {});
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /核对口径/ }).click();
    await page.getByRole("heading", { name: "核对口径" }).waitFor({ timeout: 5_000 });
    await page.evaluate((value: unknown) => { (window as any).sceneReads.processes = value; }, listening([3000, 1]));
    await enter(page, "做个小店页面");
    await over(page);
    await marked(page);
    await tab(page, "改动", true).waitFor({ timeout: 5_000 });
  });

  /** The preview shows this port, with a key pressed in the page or only clicks and scrolling. */
  const shows = (port: number, typed: boolean) => ({ port, path: "/", title: "", state: "ready", message: null, external: null, loadedAt: Date.now(), usedAt: typed ? Date.now() : null, typedAt: typed ? Date.now() : null, wandered: false });
  const probed = (page: any, port: number) => page.waitForFunction((wanted: number) => (window as any).sent.some((item: any) => item[0] === "preview.probe" && item[1].port === wanted), port, { timeout: 5_000 });

  await t.test("a page they have pressed a key in is not turned to a new address, only marked, by a server or a reply", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "preview", shows(3000, true));
    await left(page, listening([3000, -30], [3001, 1]));
    await probed(page, 3001);
    await settle(page);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("改好了：http://localhost:3000/shop"))) });
    await probed(page, 3000);
    await waiting(page).waitFor({ timeout: 5_000 });
    await settle(page);
    assert.deepEqual(await sent("preview.go"), []);
  });

  await t.test("one only clicked and scrolled in is turned as before", async t => {
    const { page } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "preview", shows(3000, false));
    await left(page, listening([3000, -30], [3001, 1]));
    await goneTo(page, 3001);
  });

  await t.test("typed in, but what it shows can no longer be reached: turned", async t => {
    const { page } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "preview", shows(3000, true));
    await page.evaluate(() => { (window as any).notPages = [3000]; });
    await left(page, listening([3001, 1]));
    await goneTo(page, 3001);
  });

  await t.test("a mark made before they typed is not acted on", async t => {
    const picked = { kind: "preview", label: "button", where: ["http://localhost:3000/"], quote: "" };
    const { page, sent } = await entered(t, { pointed: picked }, listening([3000, -30]));
    await left(page, listening([3000, -30], [3001, 1]));
    await marked(page);
    // Looked at while something is picked: the address waits. A key is pressed in the page meanwhile.
    await tab(page, /预览/).click();
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await push(page, "preview", shows(3000, true));
    // While something is picked the button cannot turn there: the tab goes on saying it.
    await settle(page);
    await marked(page);
    await page.getByRole("group", { name: "带着选中的一处" }).getByRole("button", { name: "移除" }).click();
    await settle(page);
    await waiting(page).waitFor({ timeout: 5_000 });
    assert.deepEqual(await sent("preview.go"), []);
  });

  await t.test("come back to the session, the page typed in is asked for again, not the first listed", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30], [5173, -30]), [], { ...own, preview: shows(5173, true) });
    const shownPorts = async () => [...new Set((await sent("preview.show")).map(input => input.port))];
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.show"), undefined, { timeout: 5_000 });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /核对口径/ }).click();
    await page.getByRole("heading", { name: "核对口径" }).waitFor({ timeout: 5_000 });
    await enter(page, "做个小店页面");
    await settle(page);
    assert.deepEqual(await shownPorts(), [5173]);
  });

  /** As the view says when it has been sent to a port's root. */
  const atRoot = (port: number, more: Record<string, unknown> = {}) => ({ port, path: "/", title: "", state: "ready", message: null, external: null, loadedAt: Date.now(), usedAt: null, typedAt: null, wandered: false, ...more });
  const paths = async (sent: (name: string) => Promise<any[]>) => (await sent("preview.go")).map(input => input.path);

  await t.test("left to pick the port itself, the preview opens the path the reply of this Turn gives for it, once", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([8000, -30]), [reply("地址：http://127.0.0.1:8000/page/ 页面返回正常")]);
    await push(page, "preview", atRoot(8000));
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go"), undefined, { timeout: 5_000 });
    // A server that sends the path back to its root is not asked over and over.
    await push(page, "preview", atRoot(8000, { path: "/page/" }));
    await push(page, "preview", atRoot(8000));
    await settle(page);
    assert.deepEqual(await paths(sent), ["/page/"]);
  });

  await t.test("not over a place they clicked their way to, nor one they typed in", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([8000, -30]), [reply("地址：http://127.0.0.1:8000/page/")]);
    await push(page, "preview", atRoot(8000, { usedAt: Date.now(), wandered: true }));
    await settle(page);
    await push(page, "preview", atRoot(8000, { usedAt: Date.now(), typedAt: Date.now() }));
    await settle(page);
    assert.deepEqual(await paths(sent), []);
  });

  await t.test("an address the reply writes as code counts, and turns a root opened before it was said", async t => {
    const { page } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "preview", atRoot(3000));
    await settle(page);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("开好了，在 `http://localhost:3000/page/`"))) });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go" && item[1].path === "/page/"), undefined, { timeout: 5_000 });
  });

  await t.test("a server a test put up, gone by the time the Turn is over, turns nothing", async t => {
    const { page, sent } = await entered(t, { open: false });
    await serve(page, listening([3000, 1]));
    await left(page, listening());
    assert.deepEqual([await sent("preview.probe"), await sent("preview.go")], [[], []]);
  });

  await t.test("a mark goes when its server stops: it would lead to a page that says so", async t => {
    const { page } = await entered(t, {});
    await tab(page, "文件").click();
    await left(page, listening([3000, 1]));
    await marked(page);
    await serve(page, listening());
    await tab(page, /有新的/).waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("gone back by its button, it stays on the page they went back to", async t => {
    const { page, sent } = await entered(t, { tab: "preview" }, listening([3000, -30]));
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(reply("开好了：http://127.0.0.1:3000/page/"))) });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go"), undefined, { timeout: 5_000 });
    await push(page, "preview", atRoot(3000, { path: "/page/" }));
    await page.getByRole("button", { name: "后退" }).click();
    await push(page, "preview", atRoot(3000));
    await settle(page);
    await page.waitForTimeout(500);
    assert.deepEqual(await paths(sent), ["/page/"]);
  });
});
