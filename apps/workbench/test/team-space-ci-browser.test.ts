// Built-app regression for 团队 (the team page drawing of 2026-12-11 and TodayE): the sentence and four figures, 出了状况的 capped at five rows that each
// say whose move is next, every person under their duty (eight or fewer), only 正在做 moving, the reader's words, no sideways scroll at 390, the rail's
// people by duty; a duty's trial detail with its striped overdue span; 今天's rail ends with 团队现在, which opens 团队. At 1440×900 and 390×844.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
// The fixture's clock: its dates (a trial review two days behind, milestones on 12-02 and 12-07) are written against it.
const fixedNow = Date.parse("2026-11-10T03:00:00.000Z");

test("团队: the sentence, four figures, 出了状况的, people by duty and the rail; a duty's trial; 团队现在 on 今天", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId, agentKey, agents, roles } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const root = `/p/${projectId}`;
  const open = async (width: number, height: number, path: string) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    // The same ready session has a directory title but no registered display name or standing name.
    await context.route((url: URL) => url.pathname.endsWith("/session-work"), async (route: any) => {
      const response = await route.fetch();
      const directory = await response.json();
      const lead = directory.items.find((item: { key: string }) => item.key === agentKey("lead"));
      if (lead) { lead.title = "Leader"; lead.profile = null; }
      await route.fulfill({ response, json: directory });
    });
    await context.route((url: URL) => url.pathname.endsWith(`/roles/${roles.lead.id}/standing`), async (route: any) => {
      const response = await route.fetch();
      const standing = await response.json();
      const lead = standing.sessions.find((item: { sessionId: string }) => item.sessionId === agents.lead.sessionId);
      assert.ok(lead);
      lead.name = null;
      await route.fulfill({ response, json: standing });
    });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(fixedNow));
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`${fixture.base}${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("main").waitFor({ timeout: 30000 });
    return { page, context, errors };
  };
  const here = (page: any) => { const url = new URL(page.url()); return url.pathname + url.search; };
  const rail = async (page: any, width: number) => {
    if (width < 760 && !await page.getByRole("dialog").count()) { await page.getByRole("button", { name: "打开项目导航" }).click(); await page.waitForTimeout(300); }
    return page.locator(width < 760 ? ".mobile-navigation" : "aside[aria-label=项目导航]");
  };
  const closeDrawer = async (page: any, width: number) => { if (width < 760 && await page.getByRole("dialog").count()) { await page.keyboard.press("Escape"); await page.waitForTimeout(300); } };

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const { page, context, errors } = await open(width, height, `${root}/team`);
    await page.getByRole("heading", { name: "团队", exact: true, level: 1 }).waitFor({ state: "attached" });
    const main = page.locator("[data-team-page]");
    const people = main.locator("[data-team-person]");
    await people.first().waitFor();

    // 1. The sentence and the four figures, in the drawing's order.
    assert.match(await main.locator("[data-team-sentence]").innerText(), /^\d+ 个智能体/);
    assert.deepEqual(await main.locator("[data-team-tile]").evaluateAll((tiles: HTMLElement[]) => tiles.map(tile => tile.innerText.split("\n")[0]!.trim())),
      ["团队的事等你", "现在", "出了状况", "今天用了"], `${width}: four tiles`);

    // 2. 出了状况的: at most five rows; each says what, who and whose move is next, with a link.
    const flags = main.locator("[data-team-flag]");
    assert.ok(await flags.count() <= 5, `${width}: at most five rows`);
    for (const row of await flags.all()) {
      assert.match(await row.innerText(), /接下来是.+的事|等你/, `${width}: a row says whose move is next`);
      // A row about one thing links to it; a row that counts several tasks opens exactly those under it, each with its own link.
      const opener = row.locator("[data-team-flag-open]");
      if (await opener.count()) {
        const named = Number(/\d+/.exec(await opener.innerText())![0]);
        await opener.click();
        assert.equal(await opener.getAttribute("aria-expanded"), "true");
        assert.equal(await row.locator("[data-team-flag-tasks] li").count(), named, `${width}: 看这 N 项 opens N tasks`);
        assert.equal(await row.locator("[data-team-flag-tasks] li a").count(), named, `${width}: each listed task links to itself`);
        await opener.click();
        assert.equal(await row.locator("[data-team-flag-tasks]").count(), 0, `${width}: and closes again`);
      } else assert.ok(await row.locator("a").count() >= 1, `${width}: a row links to its evidence`);
    }
    // Every agent is drawn as itself (its own colour and mark), never two agents of one duty alike by default.
    assert.equal(await main.locator("[data-team-person] [data-avatar=identity]").count(), await main.locator("[data-team-person]").count(), `${width}: one identity avatar per person row`);

    // 3. 职责和人: eight people or fewer, so every duty is open and every agent has a row under its duty; a 正在做 row carries the running mark.
    const agentCount = await people.count();
    assert.ok(agentCount > 0 && agentCount <= 8);
    assert.equal(await main.locator("[data-team-duty]").count() > 0, true);
    for (const row of await main.locator("[data-team-person][data-state=doing]").all()) assert.match(await row.innerText(), /正在做/);
    assert.equal(await main.locator("[data-team-person]:not([data-state=doing]) .animate-pulse, [data-team-person]:not([data-state=doing]) [data-live]").count(), 0, `${width}: only 正在做 moves`);

    // 4. The reader's words: no internal word, no unit name, no raw identifier in what the page writes itself.
    const text = await main.innerText();
    assert.doesNotMatch(text, /token|Evocation|回执|投影|协调器|候选/i, `${width}: no internal words`);
    assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/, `${width}: no raw identifiers`);
    assert.match(await main.locator("#team-spend").or(main.getByRole("heading", { name: /^花了多少/ })).first().innerText(), /花了多少/);
    // 花了多少 (spend drawing of 2026-12-15): the cut-off and the 08:00 day, one sentence, today's parts, the cap, the duty × day table that opens.
    const spend = main.locator("[data-team-spend]");
    assert.match(await spend.locator("[data-spend-cutoff]").innerText(), /^截至今天 \d{2}:\d{2} · 一天从 08:00 算$/);
    assert.match(await spend.locator("[data-spend-sentence]").innerText(), /^今天到 \d{2}:\d{2} 用了 \d+ 万/);
    assert.match(await spend.locator("[data-spend-parts]").innerText(), /重读前面读过的[\s\S]*新读入[\s\S]*写出/);
    assert.equal(await spend.locator("[data-spend-days] [data-now]").count(), 1, `${width}: today is lit`);
    assert.ok(await spend.locator("[data-spend-cap]").count() === 1, `${width}: the daily cap has its own card`);
    const duty = spend.locator("[data-spend-duty]").first();
    await duty.locator("xpath=ancestor-or-self::*[self::button][1]").or(duty.getByRole("button").first()).first().click();
    await spend.locator("[data-spend-agent]").first().waitFor();
    await spend.locator("[data-spend-definitions] summary").click();
    assert.match(await spend.locator("[data-spend-definitions]").innerText(), /北京时间 08:00 到第二天 08:00/);

    // 5. No sideways scroll on a phone.
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${width}: no horizontal overflow`);

    // 6. The rail lists the people by duty; the 团队 entry is the marked one.
    const side = await rail(page, width);
    await side.locator("[data-team-rail-person]").first().waitFor();
    assert.equal(await side.locator("[data-team-rail-person]").count(), agentCount, `${width}: the rail lists the same people`);
    assert.deepEqual(await side.locator("a[data-entry][aria-current=page]").evaluateAll((links: Element[]) => links.map(link => link.getAttribute("data-entry"))), ["team"]);
    await closeDrawer(page, width);

    // The team's named agent and the duty's standing row refer to the same ready session.
    const leader = main.locator('[data-team-person="统筹"]');
    assert.equal(await leader.count(), 1, `${width}: the team can name the ready session`);
    const leaderLink = new URL(await leader.getByRole("link").first().getAttribute("href"), fixture.base);
    assert.equal(leaderLink.searchParams.get("session"), agentKey("lead"));
    await main.locator(`a[data-duty-link][href="${root}/roles?role=${roles.lead.id}"]`).click();
    const standingRow = page.locator("[data-session-line]").filter({ has: page.getByText("统筹", { exact: true }) });
    await standingRow.waitFor();
    assert.equal(await standingRow.getAttribute("data-session-line"), "current");
    assert.equal(await standingRow.getByRole("cell").nth(1).innerText(), "第 3 版");
    assert.match(await page.locator('[data-tile="一直生效吗"]').innerText(), /第 3 版干活 · 统筹/);

    assert.deepEqual(errors, [], `${width}: no page error`);
    await context.close();
  }

  // 8. 职责: each duty in its colour with where its trial stands; a trial past its review date is drawn as a span with the overdue part striped.
  {
    const { page, context, errors } = await open(1440, 900, `${root}/roles?role=${roles.verify.id}`);
    await page.getByRole("heading", { name: "独立验收", exact: true, level: 1 }).waitFor({ state: "attached" });
    const directory = page.getByRole("navigation", { name: "职责目录" });
    assert.deepEqual(await directory.locator("a:has([data-role-trial])").evaluateAll((rows: HTMLElement[]) => rows.map(row => `${row.querySelector("span.truncate")?.textContent}:${row.querySelector("[data-role-trial]")?.getAttribute("data-role-trial")}`)),
      ["功能开发:active", "独立验收:due", "体验设计:trial", "统筹:active", "文档整理:other"]);
    assert.equal(await directory.locator("[data-role-trial=due]").innerText(), "待回看");
    assert.equal(await directory.locator("[data-role-trial=due]").getAttribute("data-tone"), "overdue", "待回看 is striped, so it does not rest on colour");
    const panel = page.getByRole("complementary", { name: "右栏" });
    const bar = panel.locator("[data-trial-bar]");
    assert.equal(await bar.getAttribute("data-trial-bar"), "due");
    assert.match(await bar.locator("[role=img]").getAttribute("aria-label") ?? "", /^试行从 10-25 开始，回看日 11-08，已过 2 天/);
    assert.equal(await bar.locator("[data-tone=overdue]").count(), 1, "the part past the review date is its own striped stretch");
    assert.match(await panel.locator("[data-role-overdue]").innerText(), /回看日已过 2 天，还没有回看记录/);
    // A duty that is not on trial has no bar: nothing is drawn for dates it does not have.
    await directory.getByRole("link", { name: /功能开发/ }).click();
    await page.getByRole("heading", { name: "功能开发", exact: true, level: 1 }).waitFor({ state: "attached" });
    assert.equal(await panel.locator("[data-trial-bar]").count(), 0);
    assert.equal(await panel.locator("[data-role-overdue]").count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 7. 今天's rail ends with 团队现在: who runs, who waits for the reader, and the way to 团队.
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const { page, context, errors } = await open(width, height, `${root}/overview`);
    await page.getByRole("heading", { name: "今天", exact: true }).waitFor({ state: "attached" });
    const card = (await rail(page, width)).locator("[data-team-now]");
    await card.getByText("在等你回一个问题").waitFor();
    assert.match((await card.innerText()).replace(/\s+/g, " "), /团队现在 2 个在运行[\s\S]*设计走查在等你回一个问题。/);
    assert.equal(await card.locator("[data-avatar=agent]").count(), 5, `${width}: every agent of the directory, Leader first`);
    assert.equal(await card.locator("[data-avatar=agent]").first().getAttribute("data-shape"), "square");
    await card.click();
    await page.getByRole("heading", { name: "团队", exact: true, level: 1 }).waitFor({ state: "attached" });
    assert.equal(here(page), `${root}/team`);
    assert.deepEqual(errors, [], `${width}: no page error`);
    await context.close();
  }
});
