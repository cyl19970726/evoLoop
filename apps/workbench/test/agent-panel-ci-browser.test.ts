// Built-app regression (CI: build the workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE): the agent page's header and
// right column follow the design drawing (tools/design-canvas AgentE, docs/frontend/pages/sessions.md 页头、右栏) and every figure
// in them is a reading: the header's avatar, name, layer, state chip and Task chip with the long status kept on its second line;
// the 动态 / 资料库 switch and 重新读取; the identity block (glowing only while running); 正在做 with its step bar and 接下来;
// the context ring and today's use against the project's daily limit with seven day-columns (a day without a record is dashed);
// the trial as a span of time (none for a duty not on trial); the latest deliveries. An unread usage answer draws no figure.
// Everything is the screenshot fixture (scripts/frontend/fixture/) at its fixed clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const shots = process.env.EVOLOOP_AGENT_PANEL_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
// Playwright is not a dependency (it is loaded from the module path above), so its pages and locators go untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browserless = any;

test("the agent page's header and right column draw the drawing's figures from real readings", { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench" }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { NOW, projectId, token, agentKey, roles } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const { roleRecord } = await import(pathToFileURL(`${fixtureDir}/team.mjs`).href);
  const { usage: usageFixture } = await import(pathToFileURL(`${fixtureDir}/agents.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());

  async function open(name: string, width: number, height: number, before?: (page: Browserless) => Promise<unknown>, checkHeader?: (page: Browserless) => Promise<void>) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    if (before) await before(page);
    await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(agentKey(name))}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("heading", { level: 1 }).filter({ visible: true }).first().waitFor();
    // The header is checked before a narrow window's drawer covers it.
    if (checkHeader) await checkHeader(page);
    if (width < 1100) { await page.getByRole("button", { name: "会话详情" }).click(); await page.getByRole("dialog").first().waitFor(); }
    const panel = page.locator(".session-panel").filter({ visible: true }).first();
    await panel.locator("section[aria-label=正在做]").waitFor();
    let last = -1;
    for (let tries = 0; tries < 40; tries++) { const top = (await panel.boundingBox())?.y ?? -1; if (top === last) break; last = top; await page.waitForTimeout(100); }
    return { page, panel, errors, context };
  }
  const sideways = (page: Browserless) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const outside = (panel: Browserless) => panel.evaluate((root: Element) => [...root.querySelectorAll("*")]
    .filter(element => element.getBoundingClientRect().right > root.getBoundingClientRect().right + 1 && element.getClientRects().length && !element.closest(".sr-only"))
    .map(element => element.className).slice(0, 3));
  const roleRoute = (key: string, change: Record<string, unknown>) => (page: Browserless) => page.route(/\/roles(\?|$)/, (route: Browserless) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ items: Object.keys(roles).map(item => item === key ? { ...roleRecord(item), ...change } : roleRecord(item)), nextCursor: null }) }));

  // 前端实现: running a Task, its duty established (持续职责, no trial card).
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const header = async (page: Browserless) => {
      const header = page.locator(".session-detail-header");
      assert.equal((await header.getByRole("heading", { level: 1 }).innerText()).trim(), "前端实现");
      assert.match(await header.innerText(), /业务层的智能体/);
      // The long status stays on the header's second line, with the same judgement's tone.
      const status = header.locator(".session-status-badge");
      assert.match(await status.innerText(), /^正在做任务「任务列表与筛选」/);
      assert.equal(await status.getAttribute("data-tone"), "progress");
      const chip = header.locator("[data-tone=running]").filter({ hasText: "运行中" });
      assert.equal(await chip.locator("[data-live]").count(), 1, `${width}: the running chip has its pulsing dot`);
      const taskChip = header.getByRole("link", { name: "任务列表与筛选" });
      assert.match(await taskChip.getAttribute("href") ?? "", new RegExp(`/p/${projectId}/tasks/[^?]+\\?return=`));
      for (const label of ["重新读取", "会话详情", "关闭受管智能体"]) assert.equal(await header.getByRole("button", { name: label }).count(), 1, `${width}: ${label} stays in the header`);
    };
    const { page, panel, errors, context } = await open("dev", width, height, undefined, header);
    // Top row: the segmented switch and 重新读取.
    await panel.getByRole("tab", { name: "动态" }).waitFor();
    assert.equal(await panel.getByRole("tab", { name: "动态" }).getAttribute("aria-selected"), "true");
    const top = panel.locator(":scope > div").first();
    assert.equal(await top.getByRole("tablist").count(), 1);
    assert.equal(await top.getByRole("button", { name: "重新读取智能体信息", exact: true }).count(), 1, "重新读取 sits beside the switch, under its own name");
    // Identity: the running glow, what the duty is for, the layer and the duty's standing.
    const identity = panel.locator("section[aria-label=智能体]");
    assert.equal(await identity.locator("[data-running]").count(), 1, "the avatar glows while the agent runs");
    assert.match(await identity.innerText(), /前端实现[\s\S]*实现工作台页面并交付可用版本[\s\S]*业务层[\s\S]*持续职责/);
    // What the drawing has no place for sits under the chips as a line anyone can read (not a hover hint): the duty's name, whose it is, where it belongs.
    assert.match(await identity.locator("[data-identity-facts]").innerText(), /^功能开发 · 项目受管 · 当前团队 · /);
    // 正在做: the Task, its step bar placed from its phase (running → 进行), and 接下来 in the same card.
    const now = panel.locator("section[aria-label=正在做]");
    const steps = now.locator("[data-figure=steps]");
    assert.equal(await steps.getAttribute("aria-label"), "进度：进行，第 2 步，共 4 步");
    assert.match(await steps.locator("[aria-current=step]").innerText(), /^进行/);
    assert.match(await now.locator(".session-next-work").innerText(), /接下来\s*2 项[\s\S]*日程提醒接入/);
    // 上下文: a ring with its reading.
    const usage = panel.locator("section[aria-label=上下文与用量]");
    await usage.locator("[data-figure=ring]").waitFor();
    assert.equal(await usage.locator("[data-figure=ring]").getAttribute("aria-label"), "上下文已用 48%，9.6 万 / 20 万（48%）");
    // 今天的用量: the big figure in 万, the share of the project's daily limit (said as such), seven columns with only today read.
    const figure = usage.locator(".session-usage-figure");
    assert.match(await figure.innerText(), /18\.2\s*万 token[\s\S]*输入占项目日上限 150 万的 12%/);
    assert.match(await figure.locator("[data-figure=meter]").getAttribute("aria-label") ?? "", /^这个智能体今天的输入占项目日上限 150 万的 12%$/);
    const bars = figure.locator("[data-figure=day-bars]");
    assert.equal(await bars.locator("[data-no-reading]").count(), 6, "the six days the service lists no row for are no reading, not 0");
    assert.equal(await bars.locator("[data-now]").count(), 1, "today is lit");
    assert.match(await bars.getAttribute("aria-label") ?? "", /11-04 到 11-10[\s\S]*无读数、无读数、无读数、无读数、无读数、无读数、18\.24$/);
    // No trial card for an established duty; the latest delivery as a row with its kind and use.
    assert.equal(await panel.locator("section[aria-label=试行]").count(), 0);
    const recent = panel.locator("section[aria-label=最近的成果]");
    assert.match(await recent.innerText(), /右栏信息核对\s*没有使用记录/);
    assert.equal(await recent.getByRole("img", { name: "代码修订" }).count(), 1);
    // Everything the column offered before is still there, below the cards.
    for (const section of ["运行环境"]) await panel.locator(`section[aria-label=${section}]`).waitFor({ state: "attached" });
    await panel.locator(".session-information").waitFor({ state: "attached" });
    assert.ok(await sideways(page) <= 1, `${width}: no sideways scroll`);
    assert.deepEqual(await outside(panel), [], `${width}: nothing sticks out of the right column`);
    // 资料库: the deliveries as rows with icon tiles.
    await panel.getByRole("tab", { name: "资料库" }).click();
    await panel.getByRole("heading", { name: "成果与使用" }).waitFor();
    assert.equal(await panel.locator(".session-results li").getByRole("img", { name: "代码修订" }).count(), 1);
    if (shots) { await panel.getByRole("tab", { name: "动态" }).click(); await page.waitForTimeout(300); await panel.screenshot({ path: `${shots}/dev-panel-${width}.png` }); await page.screenshot({ path: `${shots}/dev-page-${width}.png` }); }
    // 关闭受管智能体 opens its panel where the reader sees it (under the identity block, scrolled into view), not below the cards.
    if (width === 1440) {
      await panel.getByRole("tab", { name: "动态" }).click();
      const closeButton = page.locator(".session-workspace-actions").getByRole("button", { name: "关闭受管智能体" });
      assert.match(await closeButton.innerText(), /关闭受管智能体/, "the action that ends something keeps its words on a wide screen");
      await closeButton.click();
      const closePanel = page.locator("#session-close-panel");
      await closePanel.waitFor();
      await page.waitForTimeout(400);
      const box = await closePanel.boundingBox();
      assert.ok(box && box.y >= 0 && box.y < 600, `the close panel is on the first screen (y=${box?.y})`);
      assert.equal(await closeButton.getAttribute("aria-expanded"), "true");
      await closeButton.click();
      await closePanel.waitFor({ state: "detached" });
    }
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 设计走查: not running (it asked the reader a question that is still open), its duty on trial with the review date five days ahead.
  {
    const { page, panel, errors, context } = await open("design", 1440, 900);
    const identity = panel.locator("section[aria-label=智能体]");
    await identity.getByText("试行中").waitFor();
    assert.equal(await identity.locator("[data-running]").count(), 0, "no glow while it is not running");
    assert.equal((await page.locator(".session-detail-header .session-status-badge").innerText()).trim().startsWith("等你处理"), true, "an agent that waits for the reader is not called 空闲");
    // No Task in hand: no step bar.
    const now = panel.locator("section[aria-label=正在做]");
    assert.equal(await now.locator("[data-figure=steps]").count(), 0);
    assert.match(await now.innerText(), /没有正在做的任务或消息/);
    const trial = panel.locator("section[aria-label=试行]");
    await trial.waitFor();
    assert.match(await trial.innerText(), /11-01 开始[\s\S]*11-15 回看日[\s\S]*还有 5 天到回看日/);
    assert.equal(await trial.locator("[data-tone=overdue]").count(), 0);
    const link = trial.getByRole("link", { name: "查看职责" });
    const target = new URL(await link.getAttribute("href"), fixture.base);
    assert.equal(target.pathname, `/p/${projectId}/roles`);
    assert.equal(target.searchParams.get("role"), roles.design.id);
    assert.match(target.searchParams.get("return") ?? "", /\/sessions\?session=/);
    // No usage record at all: a dashed ring and dashed columns, said in words, never 0.
    const usage = panel.locator("section[aria-label=上下文与用量]");
    await usage.getByText("这个智能体还没有用量记录，不按 0 计").waitFor();
    assert.equal(await usage.locator("[data-figure=meter]").count(), 0);
    assert.equal(await usage.locator("[data-figure=day-bars] [data-no-reading]").count(), 7);
    assert.match(await usage.locator("[data-figure=ring]").getAttribute("aria-label") ?? "", /^上下文没有读数/);
    // No delivery: a dashed row that says so.
    assert.match(await panel.locator("section[aria-label=最近的成果]").innerText(), /还没有交付记录/);
    if (shots) await panel.screenshot({ path: `${shots}/design-panel-1440.png` });
    assert.deepEqual(errors, []);
    await context.close();
  }

  // The same trial five days past its review date: striped past the date, 待回看, and 去回看 to the duty.
  {
    const review = new Date(NOW - 5 * 86_400_000).toISOString();
    const { panel, errors, context } = await open("design", 390, 844, roleRoute("design", { reviewAtUtc: review, trialStartedAtUtc: new Date(NOW - 19 * 86_400_000).toISOString() }));
    const trial = panel.locator("section[aria-label=试行]");
    await trial.getByText("回看日已过 5 天").waitFor();
    assert.equal(await trial.locator("[data-tone=overdue]").count(), 1, "the part past the review date is striped");
    assert.match(await trial.innerText(), /10-22 开始[\s\S]*11-05 回看日[\s\S]*今天/);
    await trial.getByRole("link", { name: "去回看" }).waitFor();
    await panel.locator("section[aria-label=智能体]").getByText("待回看").waitFor();
    if (shots) await panel.screenshot({ path: `${shots}/design-overdue-390.png` });
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 文档整理: its duty is only proposed (not on trial), so there is no trial card and no trial chip; no project limit, no meter.
  {
    const unlimited = usageFixture();
    unlimited.budget = { configured: false, state: "unconfigured", limitKind: null, limit: null, used: null, ratio: null, warningRatio: 0.8, pauseOrdinaryTurns: false, costComplete: true, reason: null };
    const { panel, errors, context } = await open("docs", 1440, 900, page => page.route(/\/runtime\/usage\?/, (route: Browserless) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(unlimited) })));
    const usage = panel.locator("section[aria-label=上下文与用量]");
    await usage.locator(".session-usage-figure").getByText("项目没有设每日上限，只记录用量").waitFor();
    assert.equal(await usage.locator("[data-figure=meter]").count(), 0, "no limit, no meter");
    assert.equal(await panel.locator("section[aria-label=试行]").count(), 0, "a duty not on trial has no trial card");
    const chips = await panel.locator("section[aria-label=智能体]").innerText();
    assert.doesNotMatch(chips, /试行中|待回看|持续职责/);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // A cost limit cannot be turned into a share of tokens: no meter, and the caption says why.
  {
    const costly = usageFixture();
    costly.budget = { ...costly.budget, limitKind: "cost_usd", limit: 20, used: 3, ratio: 0.15 };
    const { panel, errors, context } = await open("dev", 1440, 900, page => page.route(/\/runtime\/usage\?/, (route: Browserless) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(costly) })));
    const usage = panel.locator("section[aria-label=上下文与用量]");
    await usage.getByText(/项目每日上限按费用计/).waitFor();
    assert.equal(await usage.locator("[data-figure=meter]").count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // An unread usage answer draws no ring, meter or columns and says so; the rest of the column is unaffected.
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const { page, panel, errors, context } = await open("dev", width, height, page => page.route(/\/runtime\/usage\?/, (route: Browserless) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "服务暂不可用" }) })));
    const usage = panel.locator("section[aria-label=上下文与用量]");
    await usage.getByText(/用量暂不可读取/).waitFor();
    for (const kind of ["ring", "meter", "day-bars"]) assert.equal(await usage.locator(`[data-figure=${kind}]`).count(), 0, `${width}: no ${kind} without a reading`);
    assert.doesNotMatch(await usage.innerText(), /\b0%|0 万/);
    await panel.locator("section[aria-label=正在做] [data-figure=steps]").waitFor();
    assert.ok(await sideways(page) <= 1, `${width}: no sideways scroll`);
    assert.deepEqual(errors, []);
    await context.close();
  }
});
