// Narrowed, the conversation and the right side of a page are one row of tabs, one at a time (canvas board NarrowKept). See
// desktop-pages-harness.ts; the native view of the preview is not here, only what the page asks of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push, stood } from "./desktop-pages-harness";

const session = (n: number, title: string) => ({ projectId: uuid(1), id: uuid(600 + n), seatId: uuid(700 + n), sessionId: uuid(800 + n), sessionKey: `owned:${uuid(800 + n)}`,
  title, mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null,
  firstMessage: null, activity: "working", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: at(1), version: 1 });
const own = { "resource:ownOptions": read({ allowed: true, reason: null, repositories: [], models: [], terminal: false }),
  "resource:ownSessions": read([session(1, "做个小店页面")]), preview: { port: null, path: "/", title: "", state: "ready", message: null, external: null, loadedAt: null, usedAt: null, typedAt: null } };

const asked = words("q", "开个服务");
const first = turn({ state: "running", completedAt: null });
const next = (state: "running" | "completed") => turn({ id: "t2", startedAt: at(5), state, completedAt: state === "running" ? null : at(6) });
const chat = (turns: unknown[] = [first], ...more: unknown[]) => chatOf([asked, ...more], turns as never, { session: "working" });
const reply = (body: string) => ({ ...words("a", body), role: "assistant" });
const listening = (...ports: Array<[port: number, minute: number]>) => ({ commands: [], unavailable: null, check: null, asOf: at(10),
  services: ports.map(([port, minute]) => ({ pid: port, name: "node", port, since: at(minute), by: "session" })) });

test("the desktop pages: narrowed, the two sides are one row of tabs", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  async function settle(page: any) {
    await stood(page);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  }
  /** A session's page at this width. `kept`: how its right half was left. */
  async function entered(t: Parameters<typeof open>[0], width: number, kept: Record<string, unknown> = {}, said: unknown[] = [], services: unknown = listening()) {
    const opened = await open(t, dist, { chat: chat([first], ...said), resources: own, sceneReads: { processes: services } }), { page } = opened;
    await page.evaluate((text: string) => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => { const answer = await request(name, input); return name === "place.read" ? { ok: true, value: { text } } : answer; };
    }, JSON.stringify({ open: true, wide: false, tab: "changes", pointed: null, ...kept }));
    await page.setViewportSize({ width, height: 640 });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /做个小店页面/ }).click();
    await page.getByRole("heading", { name: "做个小店页面" }).waitFor({ timeout: 5_000 });
    await page.getByText("开个服务").waitFor({ state: "attached", timeout: 5_000 });
    await settle(page);
    return opened;
  }
  async function serve(page: any, processes: unknown) {
    await page.evaluate((value: unknown) => { (window as any).sceneReads.processes = value; }, processes);
    await push(page, "scene", { what: ["processes"] });
    await settle(page);
  }
  const strip = (page: any) => page.getByRole("tablist", { name: "现场页签" }).getByRole("tab");
  const names = async (page: any): Promise<string[]> => (await strip(page).allInnerTexts()).map((text: string) => text.replace(/\s+/g, ""));
  const tab = (page: any, name: string | RegExp, selected?: boolean) => page.getByRole("tab", { name, exact: typeof name === "string", ...selected === undefined ? {} : { selected } });
  const closing = (page: any) => page.getByRole("button", { name: /收起右半边|放大右半边|缩回右半边|打开右边/ }).count();
  const words_ = (page: any) => page.getByText("开个服务");
  const box = (page: any) => page.getByRole("textbox", { name: "给它发消息" });
  const rect = async (locator: any) => (await locator.boundingBox())!;

  await t.test("at the narrowest the conversation and the right side are one row of tabs, one at a time, the box under whichever", async t => {
    const { page, sent } = await entered(t, 760);
    assert.deepEqual(await names(page), ["对话", "预览", "改动", "终端", "文件", "PR"]);
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
    assert.equal(await closing(page), 0);
    assert.equal(await words_(page).isVisible(), true);
    const row = await rect(page.getByRole("tablist", { name: "现场页签" }));
    assert.ok(row.y + row.height <= (await rect(words_(page))).y, "the row of tabs is above what is said");

    await tab(page, "改动").click();
    await page.getByRole("tabpanel", { name: "改动" }).waitFor({ timeout: 5_000 });
    assert.equal(await words_(page).isVisible(), false);
    const panel = await rect(page.getByRole("tabpanel", { name: "改动" })), under = await rect(box(page));
    assert.ok(panel.y + panel.height <= under.y && panel.width > 400, `${panel.y + panel.height} over ${under.y}, ${panel.width} wide`);
    // Drawn over the conversation, not only laid there: what a press on its middle reaches is in it.
    assert.equal(await page.getByRole("tabpanel", { name: "改动" }).evaluate((element: Element) => {
      const place = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(place.x + place.width / 2, place.y + place.height / 2));
    }), true, "the tab's content is drawn");
    await box(page).fill("把价钱对齐");
    await box(page).press("Enter");
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "chat.send"), undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send"))[0].content, "把价钱对齐");
    await tab(page, "改动", true).waitFor({ timeout: 5_000 });
  });

  await t.test("what it finishes saying while another tab is up is marked on 对话", async t => {
    const { page } = await entered(t, 760);
    await tab(page, "改动").click();
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat([first, next("running")])) });
    await settle(page);
    assert.equal(await tab(page, /对话.*有新的/).count(), 0, "not while it is at it");
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([asked, { ...reply("改好了。"), id: "a2", turnId: "t2" }], [first, next("completed")], { session: "idle" })) });
    await tab(page, /对话.*有新的/).waitFor({ timeout: 5_000 });
    await tab(page, /对话/).click();
    await settle(page);
    assert.equal(await tab(page, /有新的/).count(), 0);
    assert.equal(await words_(page).isVisible(), true);
  });

  await t.test("widened they are two sides again, the right one where it was; narrowed again the conversation is up", async t => {
    const { page } = await entered(t, 760, { open: false });
    await tab(page, "文件").click();
    await page.getByRole("tabpanel", { name: "文件" }).waitFor({ timeout: 5_000 });
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.getByRole("button", { name: "收起右半边" }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await names(page), ["预览", "改动", "终端", "文件", "PR"]);
    await tab(page, "文件", true).waitFor({ timeout: 5_000 });
    assert.equal(await words_(page).isVisible(), true);
    assert.ok((await rect(page.getByRole("tabpanel", { name: "文件" }))).x > (await rect(box(page))).x, "beside the conversation");
    await page.setViewportSize({ width: 760, height: 640 });
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
  });

  await t.test("a right side that filled the page stays up when narrowed", async t => {
    const { page } = await entered(t, 1280, { wide: true, tab: "files" });
    await page.setViewportSize({ width: 760, height: 640 });
    await tab(page, "文件", true).waitFor({ timeout: 5_000 });
  });

  await t.test("a page that is ready does not turn there by itself: 预览 is marked, and pressing it goes there", async t => {
    const { page, sent } = await entered(t, 760, { tab: "preview" });
    await serve(page, listening([3000, 1]));
    await tab(page, /预览.*有新的/).waitFor({ timeout: 5_000 });
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
    assert.deepEqual(await sent("preview.go"), []);
    assert.deepEqual(await sent("preview.show"), []);
    await tab(page, /预览/).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go" && item[1].port === 3000), undefined, { timeout: 5_000 });
  });

  await t.test("narrowed and widened again, a page they typed in is still the one there", async t => {
    const { page, sent } = await entered(t, 1280, { tab: "preview" }, [], listening([3000, -30]));
    const before = Date.now() - 30_000;
    await push(page, "preview", { ...own.preview, port: 3000, loadedAt: before, usedAt: before, typedAt: before });
    await serve(page, listening([3000, -30], [3001, 1]));
    await tab(page, /预览.*有新的/).waitFor({ timeout: 5_000 });
    await page.setViewportSize({ width: 760, height: 640 });
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.getByRole("button", { name: "收起右半边" }).waitFor({ timeout: 5_000 });
    await settle(page);
    assert.deepEqual(await sent("preview.go"), []);
    await tab(page, /预览.*有新的/).waitFor({ timeout: 5_000 });
  });

  await t.test("an address pressed in the conversation turns to the preview", async t => {
    const { page, sent } = await entered(t, 760, {}, [reply("开着：http://localhost:3000/")], listening([3000, -30]));
    await page.getByRole("button", { name: /localhost:3000/ }).or(page.getByRole("link", { name: /localhost:3000/ })).first().click();
    await tab(page, "预览", true).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go" && item[1].port === 3000), undefined, { timeout: 5_000 });
    assert.equal((await sent("preview.go")).length, 1);
  });

  await t.test("an agent's page is the same, its right side shut or not", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "开个服务")], [turn()]) });
    await page.setViewportSize({ width: 760, height: 640 });
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
    assert.deepEqual(await names(page), ["对话", "预览", "改动", "文件"]);
    assert.equal(await closing(page), 0);
    await tab(page, "改动").click();
    await page.getByRole("tabpanel", { name: "改动" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("textbox", { name: "给开发甲发消息" }).isVisible(), true);
    await tab(page, "对话").click();
    assert.equal(await words_(page).isVisible(), true);
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.getByRole("button", { name: "收起右半边" }).waitFor({ timeout: 5_000 });
  });
});
