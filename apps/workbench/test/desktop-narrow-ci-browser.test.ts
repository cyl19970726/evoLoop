// Narrowed, the conversation and the right side of a page are one row of tabs, one at a time (canvas board NarrowKept). See
// desktop-pages-harness.ts; the native view of the preview is not here, only what the page asks of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push, stood, stopped, failedChat, sessionId } from "./desktop-pages-harness";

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
  /** What runs has changed, and the Turn is over with it still running: when a server that no reply gives is turned to. */
  async function left(page: any, processes: unknown) {
    await serve(page, processes);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat([turn({ completedAt: at(3) })])) });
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

  await t.test("a question it stops to ask while another tab is up is marked on 对话 too, once", async t => {
    const { page } = await entered(t, 760);
    const question = (n: number, asks: string) => ({ id: uuid(500 + n), sessionId: uuid(801), version: 1, turnId: "t1", itemId: null, isBlocking: true, state: "pending", source: null, canReply: true,
      reason: null, response: null, createdAt: at(1), updatedAt: at(1), questions: [{ id: "where", header: "", question: asks, isOther: false, options: [{ label: "页面顶部", description: "" }] }] });
    const wait = (...all: unknown[]) => push(page, "resource:decisions", read({ items: [], observedAt: at(59), sessionQuestions: all, recentlyAnswered: [], recentlyExpired: [] }));
    // One already waiting, seen where it was asked.
    await wait(question(0, "按钮放哪里"));
    await page.getByText("按钮放哪里").first().waitFor({ timeout: 5_000 });
    await tab(page, "改动").click();
    await settle(page);
    assert.equal(await tab(page, /对话.*有新的/).count(), 0);
    await wait(question(0, "按钮放哪里"), question(1, "搜索框放哪里"));
    await tab(page, /对话.*有新的/).waitFor({ timeout: 5_000 });
    await tab(page, /对话/).click();
    await settle(page);
    assert.equal(await tab(page, /有新的/).count(), 0);
    // Seen and still waiting: turning away again does not mark it anew.
    await tab(page, "改动").click();
    await settle(page);
    assert.equal(await tab(page, /对话.*有新的/).count(), 0);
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
    await left(page, listening([3000, 1]));
    await tab(page, /预览.*有新的/).waitFor({ timeout: 5_000 });
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
    assert.deepEqual(await sent("preview.go"), []);
    assert.deepEqual(await sent("preview.show"), []);
    await tab(page, /预览/).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go" && item[1].port === 3000), undefined, { timeout: 5_000 });
  });

  await t.test("who answers is pressed while the preview is up: the page steps aside for the menu and comes back", async t => {
    const models = ["示例模型", "小模型"].map((name, n) => ({ model: n ? "s" : "m", name, runtime: "claude", default: !n, efforts: ["low", "medium"], defaultEffort: "medium" }));
    const resources = { ...own, "resource:ownOptions": read({ allowed: true, reason: null, repositories: [], models, terminal: false }),
      "resource:ownSessions": read([{ ...session(1, "做个小店页面"), effort: null, next: null, modelProblem: null }]) };
    const { page } = await open(t, dist, { chat: chat(), resources, sceneReads: { processes: listening([3000, 1]) } });
    await page.setViewportSize({ width: 760, height: 640 });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /做个小店页面/ }).click();
    await tab(page, /预览/).click();
    const asked = (name: string) => page.evaluate((wanted: string) => (window as any).sent.filter((item: any) => item[0] === wanted).length, name);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.show"), undefined, { timeout: 5_000 });
    assert.equal(await asked("preview.hide"), 0);
    const press = () => page.getByRole("group", { name: "谁在答" }).getByRole("button").click();
    const back = (count: number) => page.waitForFunction((n: number) => (window as any).sent.filter((item: any) => item[0] === "preview.show").length > n, count, { timeout: 5_000 });
    await press();
    await page.getByRole("menu").waitFor({ timeout: 5_000 });
    assert.equal(await asked("preview.hide"), 1, "the page stays over the menu");
    // Counted while the menu is up: nothing is shown under it.
    let before = await asked("preview.show");
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached", timeout: 5_000 });
    await back(before);
    // The button goes while its menu is up (there is nothing else left to pick): the page comes back all the same.
    await press();
    await page.getByRole("menu").waitFor({ timeout: 5_000 });
    before = await asked("preview.show");
    await push(page, "resource:ownOptions", read({ allowed: true, reason: null, repositories: [], models: [{ ...models[0], efforts: ["medium"] }], terminal: false }));
    await page.getByRole("menu").waitFor({ state: "detached", timeout: 5_000 });
    await back(before);
  });

  await t.test("narrowed and widened again, a page they typed in is still the one there", async t => {
    const { page, sent } = await entered(t, 1280, { tab: "preview" }, [], listening([3000, -30]));
    const before = Date.now() - 30_000;
    await push(page, "preview", { ...own.preview, port: 3000, loadedAt: before, usedAt: before, typedAt: before });
    await left(page, listening([3000, -30], [3001, 1]));
    const waiting = page.getByRole("button", { name: "重新读取，有新的" });
    await waiting.waitFor({ timeout: 5_000 });
    // Not on screen, it is the tab that says it.
    await page.setViewportSize({ width: 760, height: 640 });
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
    await tab(page, /预览.*有新的/).waitFor({ timeout: 5_000 });
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.getByRole("button", { name: "收起右半边" }).waitFor({ timeout: 5_000 });
    await settle(page);
    assert.deepEqual(await sent("preview.go"), []);
    await waiting.waitFor({ timeout: 5_000 });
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

  // ---- What is half done stays across a narrowing: the tab's content is only unseen ----------------------------------------------------------

  const patch = "@@ -0,0 +1,3 @@\n+一\n+二\n+三\n";
  const changed = { range: "uncommitted", base: "main", branch: "fix/x", files: [{ path: "a.txt", change: "add", added: 3, removed: 0, patch, patchTruncated: false }],
    truncated: false, asOf: at(9), tree: "t", unavailable: null, undo: { available: false, reason: "" } };
  const changes = { processes: listening(), changes: changed, "changes:uncommitted": changed, "changes:turn": { ...changed, range: "turn" }, "changes:branch": { ...changed, range: "branch" } };
  /** A session's page at this width with a list of changes, its right half as said. */
  async function reading(t: Parameters<typeof open>[0], width: number, kept: Record<string, unknown> = {}, talk: unknown = chat()) {
    const opened = await open(t, dist, { chat: talk, resources: own, sceneReads: changes }), { page } = opened;
    await page.evaluate((text: string) => {
      const bridge = (window as any).evoloop, request = bridge.request, subscribe = bridge.subscribe;
      (window as any).typed = [];
      bridge.request = async (name: string, input: any) => {
        if (name === "terminal.list") return { ok: true, value: { allowed: true, reason: null, items: [{ id: "term-1", title: "zsh", state: "open" }] } };
        if (name === "terminal.input") { (window as any).typed.push(input.data); return { ok: true, value: null }; }
        if (name.startsWith("terminal.")) return { ok: true, value: null };
        const answer = await request(name, input);
        return name === "place.read" ? { ok: true, value: { text } } : answer;
      };
      bridge.subscribe = (topic: any, listener: any) => topic.kind === "terminal" ? (queueMicrotask(() => listener({ kind: "state", state: "open" })), () => {}) : subscribe(topic, listener);
    }, JSON.stringify({ open: true, wide: false, tab: "changes", pointed: null, ...kept }));
    await page.setViewportSize({ width, height: 640 });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /做个小店页面/ }).click();
    await page.getByRole("heading", { name: "做个小店页面", includeHidden: true }).waitFor({ state: "attached", timeout: 5_000 });
    await settle(page);
    return opened;
  }
  const resize = async (page: any, width: number) => { await page.setViewportSize({ width, height: 640 }); await settle(page); await page.waitForTimeout(100); };
  const small = (page: any) => page.getByRole("textbox", { name: "对选中的说一句" });
  const typed = (page: any): Promise<string> => page.evaluate(() => (window as any).typed.join(""));
  const focused = (locator: any): Promise<boolean> => locator.evaluate((element: Element) => element === document.activeElement);

  await t.test("what is half written by a pick is still there after narrowing and widening, and the box of the chat shows the pick meanwhile", async t => {
    const { page } = await reading(t, 1280);
    await page.locator("[data-gutter]").first().click();
    await small(page).fill("这里改成");
    await resize(page, 760);
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
    assert.equal(await small(page).isVisible(), false);
    // Nothing stands on the tab now: the pick is on the box of the chat.
    const chip = page.getByRole("group", { name: "带着选中的一处" });
    await chip.waitFor({ timeout: 5_000 });
    await resize(page, 1280);
    await small(page).waitFor({ timeout: 5_000 });
    assert.equal(await small(page).inputValue(), "这里改成");
    assert.equal(await chip.count(), 0);
  });

  await t.test("a terminal left up takes no keys while the conversation is up, and takes none from the box when the window widens", async t => {
    const { page } = await reading(t, 1280, { tab: "terminal" });
    const shell = page.locator("textarea.xterm-helper-textarea");
    await shell.waitFor({ state: "attached", timeout: 5_000 });
    await shell.focus();
    await resize(page, 760);
    await tab(page, "对话", true).waitFor({ timeout: 5_000 });
    await page.keyboard.type("ls");
    assert.equal(await typed(page), "", "nothing unseen is typed into");
    await box(page).click();
    await page.keyboard.type("先写");
    await resize(page, 1280);
    await page.keyboard.type("完");
    assert.equal(await box(page).inputValue(), "ls先写完");
    assert.equal(await typed(page), "");
  });

  await t.test("a terminal first put up by widening does not take the cursor from the box", async t => {
    const { page } = await reading(t, 760, { tab: "terminal" });
    await box(page).click();
    await page.keyboard.type("先写");
    await resize(page, 1280);
    await page.locator("textarea.xterm-helper-textarea").waitFor({ state: "attached", timeout: 5_000 });
    await page.waitForTimeout(300);
    await page.keyboard.type("完");
    assert.equal(await focused(box(page)), true);
    assert.equal(await box(page).inputValue(), "先写完");
    assert.equal(await typed(page), "");
  });

  const inShell = (page: any) => page.waitForFunction(() => document.activeElement?.classList.contains("xterm-helper-textarea"), undefined, { timeout: 5_000 });

  await t.test("turning to 终端 puts the cursor in it, at both widths and back from the conversation", async t => {
    const wide = await reading(t, 1280);
    await tab(wide.page, "终端").click();
    await inShell(wide.page);
    await wide.page.keyboard.type("ls");
    assert.equal(await typed(wide.page), "ls");
    const { page } = await reading(t, 760);
    await tab(page, "终端").click();
    await inShell(page);
    await tab(page, "对话").click();
    await settle(page);
    await tab(page, "终端").click();
    await inShell(page);
    await page.keyboard.type("pwd");
    assert.equal(await typed(page), "pwd");
  });

  await t.test("widened while words are written, pressing for the shell still gets it: the tab already up, a key on a button", async t => {
    const { page } = await reading(t, 760, { tab: "terminal" });
    await box(page).click();
    await page.keyboard.type("先写");
    await resize(page, 1280);
    await page.locator("textarea.xterm-helper-textarea").waitFor({ state: "attached", timeout: 5_000 });
    // The tab that is up already.
    await tab(page, "终端").click();
    await inShell(page);
    await page.keyboard.type("ls");
    assert.equal(await typed(page), "ls");
    // Its own entry of the list, after the cursor has gone back to the box.
    await box(page).click();
    await page.getByRole("navigation", { name: "终端" }).getByRole("button", { name: /zsh/ }).click();
    await inShell(page);
    // And by the keyboard alone, onto a terminal not up yet.
    const other = await reading(t, 760, { tab: "changes" });
    await resize(other.page, 1280);
    await tab(other.page, "终端").focus();
    await other.page.keyboard.press("Enter");
    await inShell(other.page);
  });

  await t.test("a right side that filled the page, left for 对话 while narrow, comes back as two sides", async t => {
    const { page } = await reading(t, 1100, { wide: true });
    await resize(page, 760);
    await tab(page, /改动/, true).waitFor({ timeout: 5_000 });
    await tab(page, "对话").click();
    await box(page).click();
    await page.keyboard.type("接着");
    await resize(page, 1000);
    await page.getByRole("button", { name: "放大右半边" }).waitFor({ timeout: 5_000 });
    assert.equal(await box(page).isVisible(), true);
    assert.equal(await focused(box(page)), true);
  });

  await t.test("stopped, its one button is on the strip, whichever tab is up", async t => {
    const { page, sent } = await entered(t, 760);
    await push(page, "resource:ownSessions", read([{ ...session(1, "做个小店页面"), activity: "idle", version: 2 }]));
    await push(page, "chat", { kind: "snapshot", snapshot: read(failedChat()) });
    // The chat of these tests carries the harness's own session: its recovery is the one read.
    await push(page, `resource:recovery:${sessionId}`, read(stopped(true)));
    const strip = page.locator("[data-dock]"), button = page.getByRole("button", { name: "接着做", exact: true });
    const onStrip = strip.getByRole("button", { name: "接着做", exact: true });
    await onStrip.waitFor({ timeout: 5_000 });
    assert.equal(await button.count(), 1);
    // The strip lies with the box under whichever tab is up: the button does not move.
    await tab(page, "改动").click();
    await onStrip.waitFor({ timeout: 5_000 });
    assert.equal(await button.count(), 1);
    await tab(page, /对话/).click();
    await onStrip.waitFor({ timeout: 5_000 });
    // With another tab up it does what it does over the conversation.
    await tab(page, "改动").click();
    await settle(page);
    await onStrip.click();
    await page.waitForFunction(() => (window as any).sent.some(([name, value]: [string, any]) => name === "command.run" && value.command.type === "runtime.session.recovery.resume"), undefined, { timeout: 5_000 });
    assert.equal((await sent("command.run")).length, 1);
  });

  await t.test("the conversation stands where it was left, whichever tab was up and however wide", async t => {
    const long = chatOf([asked, ...Array.from({ length: 60 }, (_, n) => ({ ...reply(`第 ${n + 1} 段话。`), id: `p${n}` }))], [turn()], { session: "idle" });
    const { page } = await reading(t, 760, {}, long);
    const para = page.getByText("第 30 段话。", { exact: true });
    await page.getByText("第 60 段话。", { exact: true }).waitFor({ timeout: 5_000 });
    // Up by the wheel: a paragraph far from what is shown is not in the page.
    await page.getByText("第 60 段话。", { exact: true }).hover();
    for (let turns = 0; turns < 80 && !(await para.isVisible()); turns++) { await page.mouse.wheel(0, -200); await page.waitForTimeout(30); }
    await para.waitFor({ timeout: 5_000 });
    await settle(page);
    await page.waitForTimeout(300);
    const top = (await rect(para)).y;
    await tab(page, /改动/).click();
    await settle(page);
    await tab(page, /对话/).click();
    await settle(page);
    assert.ok(Math.abs((await rect(para)).y - top) < 2, `${(await rect(para)).y} was ${top}`);
    await resize(page, 1280);
    await resize(page, 760);
    await para.waitFor({ timeout: 5_000 });
    assert.ok(Math.abs((await rect(para)).y - top) < 60, `${(await rect(para)).y} was ${top}`);
  });
});
