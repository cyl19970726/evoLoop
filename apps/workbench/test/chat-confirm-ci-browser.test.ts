// Built-app regression for 对话与确认 step 1 on the agent page (drawing boards ChatAsk, ChatDone, PhoneChat): the agent's own open request is
// pinned above the composer as the same card 今天 shows, with 等你 at the top of the right column; a click opens 5 seconds to undo and nothing is
// sent inside them; done, the card is one line; a request answered elsewhere first says so without an error; a reply's ```html block is a
// card that opens the page in the reading column (sandboxed, 页面 / 源码), and a link to a file is a small card. Over the screenshot fixture with FIXTURE_CHAT_ASK=1, where the
// member 功能开发会话 (dev-impl) is displayed as the agent 前端实现.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browserless = any;

test("对话与确认：智能体问你的事钉在输入框上面，5 秒内可撤销，答完收成一行；回复里的网页在沙盒里预览", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  Object.assign(process.env, { FIXTURE_CHAT_ASK: "1" });
  t.after(() => { delete process.env.FIXTURE_CHAT_ASK; });
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { NOW, projectId, token, agentKey, agents, id } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href) as Record<string, Browserless>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  const mine = { kind: "decision_request", id: id(960), title: "列设置默认", proposedBy: "dev-impl", at: at(6), taskId: null,
    detail: "表格视图的列设置已经做好，要定默认显示哪几列。", options: ["按我的方案", "全部显示", "先不定"], version: 1,
    readerBrief: { question: "表格默认只显示标题、状态、负责三列，可以吗？", facts: ["影响：所有人打开任务表格时看到的列", "能否撤回：之后在设置里随时能改", "建议：按我的方案。"] } };
  const others = { ...mine, id: id(961), proposedBy: "leader", readerBrief: { question: "统筹问的另一件事？", facts: [] } };

  const open = async ({ width = 1440, height = 900, touch = false, reduced = false, closed = false } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: reduced ? "reduce" : "no-preference",
      ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    const open = new Map([[mine.id, mine], [others.id, others]]);
    const commands: Browserless[] = [];
    await page.route(`**/api/projects/${projectId}/members`, async (route: Browserless) => {
      const body = await (await route.fetch()).json();
      await route.fulfill({ json: { ...body, items: body.items.map((item: Browserless) => item.actorId === "dev-impl" ? { ...item, displayBinding: { kind: "session", id: agents.dev.sessionId } } : item) } });
    });
    await page.route(`**/api/projects/${projectId}/decisions-for-me`, (route: Browserless) => route.fulfill({ json: { observedAt: new Date(NOW).toISOString(), items: [...open.values()] } }));
    await page.route("**/api/commands", (route: Browserless) => {
      const command = route.request().postDataJSON();
      if (command.type !== "decision.request.answer") return route.fallback();
      commands.push(command);
      open.delete(command.requestId);
      // Someone else answered first: the service refuses, and the request has left the list.
      if (closed) return route.fulfill({ status: 409, json: { code: "DECISION_CLOSED", message: "The request is closed" } });
      return route.fulfill({ json: { status: "applied", operationId: command.operationId, entityId: command.requestId, version: 2 } });
    });
    await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    const card = page.locator("[data-pinned-decision] [data-decision-card]").filter({ visible: true }).first();
    await card.waitFor();
    return { page, context, errors, commands, card };
  };

  await t.test("1440: pinned above the composer, 等你 on the right, undo, then one line", async () => {
    const { page, context, errors, commands, card } = await open();
    t.after(() => context.close());
    await card.getByRole("heading", { name: mine.readerBrief.question }).waitFor();
    assert.equal(await page.getByText(others.readerBrief.question).count(), 0, "only this agent's own request is pinned here");
    const [cardBox, composerBox] = [await card.boundingBox(), await page.locator(".session-composer-host").boundingBox()];
    assert.ok(cardBox && composerBox && cardBox.y + cardBox.height <= composerBox.y + 1, "the card stands right above the composer");
    assert.match(await card.innerText(), /影响：所有人打开任务表格时看到的列 · 能否撤回：之后在设置里随时能改/, "the facts are one line in the conversation");
    const waiting = page.locator("aside[aria-label=右栏] section[aria-label=等你]");
    assert.match(await waiting.innerText(), /等你[\s\S]*1 件[\s\S]*表格默认只显示标题、状态、负责三列，可以吗？[\s\S]*已等/);
    assert.doesNotMatch(await waiting.innerText(), /输入框上面那张卡/, "no explanation line");
    assert.match(await card.getByRole("link", { name: "也在今天页" }).getAttribute("href") ?? "", new RegExp(`/p/${projectId}/overview#`));
    // The advised option is the main button; a click opens 5 seconds to undo and nothing is sent.
    const advised = card.getByRole("button", { name: "按我的方案", exact: true });
    assert.match(await advised.getAttribute("class") ?? "", /bg-warning/);
    await advised.click();
    await card.locator("[data-decision-undo]").getByText("你答了：按我的方案").waitFor();
    assert.equal((await card.locator(".undo-drain").evaluate((el: HTMLElement) => el.getAnimations().length)), 1, "the bar drains");
    await card.getByRole("button", { name: "撤销" }).click();
    await advised.waitFor();
    assert.equal(commands.length, 0, "undone inside the window: nothing was sent");
    // The number key answers the focused card.
    await card.focus();
    await page.keyboard.press("2");
    await card.locator("[data-decision-undo]").getByText("你答了：全部显示").waitFor();
    await page.waitForTimeout(1000);
    assert.equal(commands.length, 0, "still inside the window");
    await card.getByText("已答复：全部显示").waitFor({ timeout: 10_000 });
    assert.deepEqual(commands.map(({ requestId, answer, reason, expectedVersion }) => [requestId, answer, reason, expectedVersion]), [[mine.id, "全部显示", "未填写理由", 1]]);
    assert.equal(await card.getAttribute("data-decision-state"), "done");
    await waiting.getByText("你刚答了它 1 件").waitFor();
    assert.deepEqual(errors, []);
  });

  await t.test("answered elsewhere first: the card says so, without an error", async () => {
    const { context, errors, commands, card } = await open({ closed: true });
    t.after(() => context.close());
    await card.getByRole("button", { name: "按我的方案", exact: true }).click();
    await card.getByText("这件已经在别处答过了，先到的答案算数").waitFor({ timeout: 10_000 });
    assert.equal(commands.length, 1);
    assert.equal(await card.getByRole("alert").count(), 0, "no error is shown");
    assert.equal(await card.getAttribute("data-decision-state"), "elsewhere");
    assert.deepEqual(errors, []);
  });

  await t.test("a reply's page is a card that opens beside the conversation, shown there sandboxed with 页面 / 源码; a file is a small card", async () => {
    const { page, context, errors } = await open();
    t.after(() => context.close());
    // On the agent page the page is not drawn in the reply (ChatReader, ReaderStates 6): a card names it and opens it in the reading column.
    const figure = page.locator("[data-html-page]").first();
    await figure.waitFor();
    assert.match(await figure.innerText(), /列设置预览\s*它生成的报告 · \d+ B\s*在旁边打开/);
    assert.doesNotMatch(await figure.innerText(), /沙盒|联网/, "no small sentence explains the sandbox");
    assert.equal(await figure.locator("iframe").count(), 0, "the page is shown only in the reading column");
    const cardBox = await figure.boundingBox();
    assert.ok(cardBox && cardBox.height < 80, `the card is one compact row (${cardBox?.height}px)`);
    await figure.getByRole("button", { name: /在旁边打开/ }).click();
    const opened = page.locator("[data-reader-page]");
    await opened.waitFor();
    assert.equal(await opened.getAttribute("sandbox"), "allow-popups allow-popups-to-escape-sandbox", "no scripts, no forms; its links open outside");
    assert.match(await opened.getAttribute("srcdoc") ?? "", /default-src 'none'; script-src 'none'; connect-src 'none'[\s\S]*<base target="_blank">/);
    await page.frameLocator("[data-reader-page]").getByText("任务表格 · 列设置").waitFor();
    assert.ok(await figure.locator("[data-page-showing]").isVisible(), "the reply says it is open on the right");
    assert.match(await figure.innerText(), /在右边开着/);
    await page.locator("[data-reader-view=source]").click();
    assert.match(await page.locator("[data-reader] [data-numbered]").innerText(), /<table><tr><th>标题<\/th>/);
    await page.locator("[data-reader-close]").click();
    await opened.waitFor({ state: "detached" });
    const file = page.locator("a.file-card").first();
    assert.equal(await file.getAttribute("data-ext"), "PNG");
    assert.equal(await file.getAttribute("data-note"), "改前改后两张截图");
    assert.equal(await file.innerText(), "列设置对比.png");
    assert.deepEqual(errors, []);
  });

  await t.test("390: the main option is a 48px full-width row, the panel sits above the composer", async () => {
    const { page, context, errors, card } = await open({ width: 390, height: 844, touch: true });
    t.after(() => context.close());
    const advised = card.getByRole("button", { name: "按我的方案", exact: true });
    const [box, cardBox] = [await advised.boundingBox(), await card.boundingBox()];
    assert.ok(box && cardBox && box.height >= 47.5 && box.width >= cardBox.width - 40, `the advised option fills the row ${JSON.stringify({ box, cardBox })}`);
    const composer = await page.locator(".session-composer-host").filter({ visible: true }).first().boundingBox();
    assert.ok(composer && cardBox && cardBox.y < composer.y, "the request panel is above the composer");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, "nothing scrolls sideways");
    assert.deepEqual(errors, []);
  });

  await t.test("减少动态效果: the undo bar stands still and nothing moves", async () => {
    const { context, errors, card } = await open({ reduced: true });
    t.after(() => context.close());
    await card.getByRole("button", { name: "按我的方案", exact: true }).click();
    const bar = card.locator(".undo-drain");
    await bar.waitFor();
    assert.equal(await bar.evaluate((el: HTMLElement) => el.getAnimations().length), 0);
    assert.equal(await card.evaluate((el: HTMLElement) => el.getAnimations().length), 0);
    await card.getByText("5 秒内可以撤销，之后才告诉它").waitFor({ state: "attached" });
    assert.deepEqual(errors, []);
  });
});
