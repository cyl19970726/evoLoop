// Built-app regression (CI: build the workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE): the agent page follows the drawing the
// owner approved on 2026-12-15 (docs/frontend/pages/sessions.md 智能体页) and every figure on it is a reading: the header (name, what the
// seat does and its duty, the state chip with its time, the ··· menu); 现在在做 with its step bar; the right column's four cards — 手上的活
// numbered with the one in progress lit and the unqueued assignment said apart, 最近做完 with its use, 花了多少 (today, the team share, the
// conversation ring, seven day-columns where a day without a record is dashed), 你能对它做什么 — and 运行环境与诊断 folded under them, where
// the trial is a span of time (none for a duty not on trial). Below 1100px the cards are four tabs under the 现在 card. Closing is in ···,
// which says what it does first. Everything is the screenshot fixture (scripts/frontend/fixture/) at its fixed clock.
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
    const panel = page.locator(".session-panel").filter({ visible: true }).first();
    if (width >= 1100) await panel.locator("section[aria-label=手上的活]").waitFor();
    else await page.locator("section[aria-label=现在在做]").filter({ visible: true }).first().waitFor();
    let last = -1;
    for (let tries = 0; tries < 40; tries++) { const top = (await page.locator("section[aria-label=现在在做]").filter({ visible: true }).first().boundingBox())?.y ?? -1; if (top === last) break; last = top; await page.waitForTimeout(100); }
    return { page, panel, errors, context };
  }
  const sideways = (page: Browserless) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const outside = (panel: Browserless) => panel.evaluate((root: Element) => [...root.querySelectorAll("*")]
    .filter(element => element.getBoundingClientRect().right > root.getBoundingClientRect().right + 1 && element.getClientRects().length && !element.closest(".sr-only"))
    .map(element => element.className).slice(0, 3));
  const roleRoute = (key: string, change: Record<string, unknown>) => (page: Browserless) => page.route(/\/roles(\?|$)/, (route: Browserless) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ items: Object.keys(roles).map(item => item === key ? { ...roleRecord(item), ...change } : roleRecord(item)), nextCursor: null }) }));
  const diagnostics = async (page: Browserless) => {
    await page.locator("[data-agent-menu]").filter({ visible: true }).first().click();
    await page.getByRole("menuitem", { name: /运行环境与诊断/ }).click();
    const fold = page.locator("[data-agent-diagnostics]").filter({ visible: true }).first();
    await fold.locator("[data-state=open]").first().waitFor();
    // The fold is drawn top down as its cards are read: its last row is in once all of it is.
    await fold.getByRole("button", { name: "记录、来源与原始标识" }).waitFor();
    return fold;
  };

  // 前端实现: running a Task, its duty established (持续职责, no trial card).
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const header = async (page: Browserless) => {
      const header = page.locator(".session-detail-header");
      assert.equal((await header.getByRole("heading", { level: 1 }).innerText()).trim(), "前端实现");
      assert.match(await header.locator("[data-agent-line]").innerText(), /^实现工作台页面并交付可用版本 · 业务职责「功能开发」/, `${width}: what the seat does, then its duty`);
      assert.doesNotMatch(await header.innerText(), /Leader|Evocation|[0-9a-f]{8}/, "no system words and no identifier in the header");
      // The long status is read with the chip, in the same judgement's tone as the directory row.
      const status = page.locator(".session-status-badge");
      assert.equal(await status.count(), 1);
      assert.match(await status.textContent() ?? "", /^正在做任务「任务列表与筛选」/);
      assert.equal(await status.getAttribute("data-tone"), "progress");
      const chipHost = width >= 760 ? header.locator("[data-header-status]") : page.locator("[data-agent-state-line]");
      assert.match(await chipHost.innerText(), /^在做 · 1 小时/, `${width}: the chip says it is working and for how long`);
      assert.equal(await chipHost.locator("[data-live]").count(), 1, `${width}: the working chip has its pulsing dot`);
      assert.equal(await header.locator("[data-agent-menu]").count(), 1, `${width}: one ··· menu, no row of header buttons`);
      assert.equal(await header.getByRole("button", { name: /关闭受管智能体|会话详情/ }).count(), 0);
    };
    const { page, panel, errors, context } = await open("dev", width, height, undefined, header);
    // 现在在做: the Task (a link back to it), its step bar placed from its phase (running → 进行).
    const now = page.locator("section[aria-label=现在在做]").filter({ visible: true }).first();
    assert.equal(await now.getAttribute("data-now-card"), "task");
    const steps = now.locator("[data-figure=steps]");
    assert.equal(await steps.getAttribute("aria-label"), "进度：进行，第 2 步，共 4 步");
    assert.match(await steps.locator("[aria-current=step]").innerText(), /^进行/);
    assert.match(await now.getByRole("link", { name: "任务列表与筛选" }).first().getAttribute("href") ?? "", new RegExp(`/p/${projectId}/tasks/[^?]+\\?return=`));
    assert.match(await now.innerText(), /已做\s*1 小时[\s\S]*上次动静\s*3 分钟前/);
    const hands = async (scope: Browserless) => {
      const card = scope.locator("section[aria-label=手上的活]");
      assert.match(await card.innerText(), /3 项[\s\S]*1\s*任务列表与筛选\s*正在做[\s\S]*2\s*日程提醒接入[\s\S]*已分派但没排进队：1 项[\s\S]*智能体返回入口/);
      assert.equal(await card.locator("[data-hand-current]").count(), 1, "the one in progress is lit");
    };
    const done = async (scope: Browserless) => assert.match(await scope.locator("section[aria-label=最近做完]").innerText(), /等验收[\s\S]*右栏信息核对/);
    const spend = async (scope: Browserless) => {
      const card = scope.locator("section[aria-label=花了多少]");
      assert.match(await card.innerText(), /今天[\s\S]*21\s*万\s*token[\s\S]*团队 58 万 · 占 36%/);
      assert.equal(await card.locator("[data-figure=ring]").getAttribute("aria-label"), "对话已用满 48%，到线会换新会话");
      const bars = card.locator("[data-figure=day-bars]");
      assert.equal(await bars.locator("[data-no-reading]").count(), 6, "the six days the service lists no row for are no reading, not 0");
      assert.equal(await bars.locator("[data-now]").count(), 1, "today is lit");
      // No money line until bills are connected (usage is counted, not converted; reports/spend-1215/notes.md), and no sentence saying so.
      assert.equal(await card.locator("[data-spend-money]").count(), 0, "no made-up money");
      assert.doesNotMatch(await card.innerText(), /\$|估算/, "no estimate from public prices");
    };
    const cards = async (scope: Browserless) => { await hands(scope); await done(scope); await spend(scope); };
    if (width >= 1100) {
      await cards(panel);
      assert.match(await panel.locator("section[aria-label=你能对它做什么]").innerText(), /发消息[\s\S]*插话[\s\S]*停止这一轮[\s\S]*关闭它[\s\S]*会退出团队/);
      const fold = await diagnostics(page);
      assert.match(await fold.innerText(), /运行环境[\s\S]*它能用的资料[\s\S]*记录、来源与原始标识/);
      assert.equal(await panel.locator("section[aria-label=试行]").count(), 0, "no trial card for an established duty");
      assert.ok(await sideways(page) <= 1, `${width}: no sideways scroll`);
      assert.deepEqual(await outside(panel), [], `${width}: nothing sticks out of the right column`);
      if (shots) { await panel.screenshot({ path: `${shots}/dev-panel-${width}.png` }); await page.screenshot({ path: `${shots}/dev-page-${width}.png` }); }
      // Choosing 关闭这个智能体… in ··· opens the check in a dialog, which says what closing does (no small line in the menu).
      await page.locator("[data-agent-menu]").filter({ visible: true }).first().click();
      const item = page.getByRole("menuitem", { name: /关闭这个智能体/ });
      await item.click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "关闭「前端实现」？" }).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    } else {
      // Four tabs under the 现在 card; counts on 手上 and 做完; the two tiles say the same as the cards.
      assert.deepEqual(await page.getByRole("tab").filter({ visible: true }).allInnerTexts(), ["对话", "手上3", "做完1", "花费"]);
      assert.match(await page.locator("[data-phone-tiles]").innerText(), /手上\s*3 项[\s\S]*今天花了\s*21 万[\s\S]*占团队 36%/);
      // Each tab shows its card (an inactive tab is not drawn); 对话 stays mounted so the draft and the place survive.
      const page390 = page.locator(".agent-page").filter({ visible: true }).first();
      for (const [tab, check] of [[/^手上/, hands], [/^做完/, done], ["花费", spend]] as const) {
        await page.getByRole("tab", { name: tab }).click();
        await check(page390.locator("[role=tabpanel][data-state=active]"));
      }
      assert.ok(await sideways(page) <= 1, `${width}: no sideways scroll`);
      if (shots) await page.screenshot({ path: `${shots}/dev-page-${width}.png` });
    }
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 设计走查: not running (it asked the reader a question that is still open), its duty on trial with the review date five days ahead.
  {
    const { page, panel, errors, context } = await open("design", 1440, 900);
    assert.equal((await page.locator(".session-detail-header .session-status-badge").innerText()).trim().startsWith("等你处理"), true, "an agent that waits for the reader is not called 空闲");
    // No Task in hand: no step bar.
    const now = page.locator("section[aria-label=现在在做]").filter({ visible: true }).first();
    assert.equal(await now.locator("[data-figure=steps]").count(), 0);
    assert.match(await now.innerText(), /没有正在做的任务或消息/);
    assert.match(await panel.locator("section[aria-label=手上的活]").innerText(), /手上没有排着的活/);
    assert.match(await panel.locator("section[aria-label=最近做完]").innerText(), /还没有交过东西/);
    // No usage record at all: a dashed ring and dashed columns, said in words, never 0.
    const spend = panel.locator("section[aria-label=花了多少]");
    assert.match(await spend.innerText(), /今天没有记录，不按 0 算/);
    assert.equal(await spend.locator("[data-figure=day-bars] [data-no-reading]").count(), 7);
    assert.match(await spend.locator("[data-figure=ring]").getAttribute("aria-label") ?? "", /^对话长度没有读数/);
    const fold = await diagnostics(page);
    const trial = fold.locator("section[aria-label=试行]");
    await trial.waitFor();
    assert.match(await trial.innerText(), /11-01 开始[\s\S]*11-15 回看日[\s\S]*还有 5 天到回看日/);
    assert.equal(await trial.locator("[data-tone=overdue]").count(), 0);
    const link = trial.getByRole("link", { name: "查看职责" });
    const target = new URL(await link.getAttribute("href"), fixture.base);
    assert.equal(target.pathname, `/p/${projectId}/roles`);
    assert.equal(target.searchParams.get("role"), roles.design.id);
    assert.match(target.searchParams.get("return") ?? "", /\/sessions\?session=/);
    if (shots) await panel.screenshot({ path: `${shots}/design-panel-1440.png` });
    assert.deepEqual(errors, []);
    await context.close();
  }

  // The same trial five days past its review date, on a phone: ··· → 运行环境与诊断 opens the column as a drawer; the trial is striped past the date.
  {
    const review = new Date(NOW - 5 * 86_400_000).toISOString();
    const { page, errors, context } = await open("design", 390, 844, roleRoute("design", { reviewAtUtc: review, trialStartedAtUtc: new Date(NOW - 19 * 86_400_000).toISOString() }));
    const fold = await diagnostics(page);
    const trial = fold.locator("section[aria-label=试行]");
    await trial.getByText("回看日已过 5 天").waitFor();
    assert.equal(await trial.locator("[data-tone=overdue]").count(), 1, "the part past the review date is striped");
    assert.match(await trial.innerText(), /10-22 开始[\s\S]*11-05 回看日[\s\S]*今天/);
    await trial.getByRole("link", { name: "去回看" }).waitFor();
    if (shots) await page.screenshot({ path: `${shots}/design-overdue-390.png` });
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 文档整理: its duty is only proposed (not on trial), so there is no trial card.
  {
    const { page, panel, errors, context } = await open("docs", 1440, 900);
    await panel.locator("section[aria-label=花了多少]").waitFor();
    await diagnostics(page);
    assert.equal(await panel.locator("section[aria-label=试行]").count(), 0, "a duty not on trial has no trial card");
    assert.deepEqual(errors, []);
    await context.close();
  }
});
