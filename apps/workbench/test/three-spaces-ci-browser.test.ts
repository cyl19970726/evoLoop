// Built-app regression (DEC-057, step 2 of docs/frontend/core-layout-design.md; replaces the navigation cleanup test of task 34f2a392): the outer rail has
// three spaces, 今天, 工作, 团队, with the icons of the design canvas and the count of what waits for me on 今天 on every page; each space lists its own
// sections and nothing is folded (运转 is gone); 运行与接入 opens from the account menu with no space selected (协作回执 too, where the deployment has it:
// collaboration-switch-ci-browser.test.ts); every old
// address opens its page or its new place. Over the screenshot fixture at 1440×900 and 390×844.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_NAV_SCREENSHOT_DIR keeps screenshots; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const shots = process.env.EVOLOOP_NAV_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("三个空间: 今天, 工作, 团队 with their sections, the count on 今天, the account menu's pages, and every old address still opening", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  if (shots) mkdirSync(shots, { recursive: true });
  const login = async (page: any) => { await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click(); await page.waitForTimeout(600); };
  const open = async (width: number, height: number, path: string) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
    await page.goto(`${fixture.base}${path}`); await login(page);
    await page.locator("main").waitFor({ timeout: 30000 });
    return { page, context, errors };
  };
  const here = (page: any) => { const url = new URL(page.url()); return url.pathname + url.search; };
  const root = `/p/${projectId}`;
  // The three spaces are the phone's tab bar; each tab reads its label first, 今天 then says the count in words. It is in the page at every width
  // (hidden on a wide screen), so which space a page belongs to is read from it everywhere.
  const tabBar = (page: any) => page.locator("[data-shell=tabs]");
  const tabLinks = (page: any) => tabBar(page).locator("a:has([data-space-icon])");
  const spaceNames = (page: any) => tabLinks(page).evaluateAll((links: Element[]) => links.map(link =>
    `${link.querySelector("[data-space-icon]")?.getAttribute("data-space-icon")}:${link.childNodes[1]?.textContent}${link.getAttribute("aria-current") ? "*" : ""}`));
  // The sidebar (the drawer on a phone) lists every entry in three groups: 今天分区 (no heading), 工作分区, 团队分区.
  const sidebar = (page: any, width: number) => page.locator(width < 760 ? ".mobile-navigation" : "[data-shell=sidebar]");
  const openDrawer = async (page: any, width: number) => { if (width < 760 && !await page.getByRole("dialog").count()) { await page.getByRole("button", { name: "打开项目导航" }).click(); await page.waitForTimeout(300); } };
  const sections = async (page: any, width: number, name: string) => { await openDrawer(page, width); return sidebar(page, width).getByRole("navigation", { name: `${name}分区` }); };
  const entries = (navigation: any) => navigation.locator("a[data-entry]").evaluateAll((links: Element[]) => links.map(link =>
    `${link.querySelector("span")?.textContent?.trim()}${link.getAttribute("aria-current") ? "*" : ""}`));
  const marked = async (page: any, width: number) => { await openDrawer(page, width); return sidebar(page, width).locator("a[data-entry][aria-current=page]").evaluateAll((links: Element[]) => links.map(link => link.getAttribute("data-entry"))); };
  const closeDrawer = async (page: any, width: number) => { if (width < 760 && await page.getByRole("dialog").count()) { await page.keyboard.press("Escape"); await page.waitForTimeout(300); } };

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    // 1. The project opens on 今天. The sidebar lists every entry in its three groups, with the count of what waits for me on 今天.
    {
      const { page, context, errors } = await open(width, height, root);
      await page.getByRole("heading", { name: "今天", exact: true }).waitFor({ state: "attached" });
      assert.deepEqual(await spaceNames(page), ["today:今天*", "work:工作", "team:团队"], `${width}: the three spaces, 今天 current`);
      if (width < 760) {
        assert.match(await tabLinks(page).first().innerText(), /^今天\s*3\s*，3 件等你处理$/, `${width}: the 今天 tab carries the count, said in words`);
        assert.equal(await tabBar(page).getByRole("link", { name: /待我处理|智能体/ }).count(), 0, `${width}: 待我处理 and 智能体 are no longer spaces`);
        await tabBar(page).getByRole("button", { name: "我的：账号与设置" }).waitFor();
      }
      const todayGroup = await sections(page, width, "今天");
      assert.deepEqual(await entries(todayGroup), ["今天*", "目标与里程碑"], `${width}: 今天 and 目标与里程碑, 今天 current`);
      assert.match(await todayGroup.locator("a[data-entry=overview]").innerText(), /^今天\s*3\s*，3 件等你处理$/, `${width}: 今天 carries the count, said in words`);
      assert.deepEqual(await entries(await sections(page, width, "工作")), ["任务", "文档", "知识空间", "日程"], `${width}: 工作's entries are listed on 今天 too`);
      assert.deepEqual(await entries(await sections(page, width, "团队")), ["统筹安排", "职责", "复盘"], `${width}: and 团队's`);
      const side = sidebar(page, width);
      assert.equal(await side.getByRole("link", { name: /^(总览|待我处理|结果未知的操作)/ }).count(), 0, `${width}: 待我处理 and 结果未知的操作 are not entries`);
      // 今天 is one page: its own entry is the day's report, and under the entries the sidebar lists the earlier reports by day.
      const past = side.getByRole("navigation", { name: "往日日报" });
      assert.ok(await past.locator("[data-rail-brief]").count() >= 1, `${width}: the earlier reports are listed by day`);
      assert.equal(await past.getByRole("link", { name: /今天的工作日报/ }).count(), 0, `${width}: the day's own report is the 今天 entry, not listed again`);
      assert.equal(await page.getByRole("button", { name: "运转" }).count(), 0, `${width}: no folded 运转 group`);
      assert.equal(await page.evaluate(() => document.querySelectorAll("aside[aria-label=项目导航] ul ul").length), 0, `${width}: one level of entries`);
      if (shots) await page.screenshot({ path: `${shots}/space-today-${width}.png` });
      await closeDrawer(page, width);

      // 2. 工作: 任务, 文档, 知识空间 (the fixture has a knowledge backend), 日程. On a phone the 工作 tab opens 任务.
      if (width < 760) await tabLinks(page).nth(1).click(); else await (await sections(page, width, "工作")).getByRole("link", { name: /^任务/ }).click();
      await page.getByRole("heading", { name: "任务", exact: true, level: 1 }).waitFor({ state: "attached" });
      assert.match(here(page), new RegExp(`^${root}/work`), `${width}: 工作 opens 任务`);
      assert.deepEqual(await spaceNames(page), ["today:今天", "work:工作*", "team:团队"]);
      if (width < 760) assert.match(await tabLinks(page).first().innerText(), /3 件等你处理/, `${width}: the count stays on the 今天 tab in another space`);
      assert.match(await (await sections(page, width, "今天")).locator("a[data-entry=overview]").innerText(), /3 件等你处理/, `${width}: the count stays on 今天 on another page`);
      assert.deepEqual(await entries(await sections(page, width, "工作")), ["任务*", "文档", "知识空间", "日程"], `${width}: 工作's entries`);
      if (shots) await page.screenshot({ path: `${shots}/space-work-${width}.png` });
      await (await sections(page, width, "工作")).getByRole("link", { name: "日程", exact: true }).click();
      await page.getByRole("heading", { name: "日程", exact: true, level: 1 }).waitFor({ state: "attached" });
      assert.deepEqual(await entries(await sections(page, width, "工作")), ["任务", "文档", "知识空间", "日程*"], `${width}: 日程 is an entry of 工作`);
      await closeDrawer(page, width);

      // 3. 团队: 统筹安排, 职责, 复盘 (分工讨论 is a view of 复盘, not an entry), then the agent directory, the system layer first.
      if (width < 760) await tabLinks(page).nth(2).click(); else await (await sections(page, width, "团队")).getByRole("link", { name: /^统筹安排/ }).click();
      await page.getByRole("heading", { name: "统筹安排", exact: true }).waitFor({ state: "attached" });
      assert.equal(here(page), `${root}/arrangement`, `${width}: 团队 opens 统筹安排`);
      assert.deepEqual(await spaceNames(page), ["today:今天", "work:工作", "team:团队*"]);
      const team = await sections(page, width, "团队");
      assert.deepEqual(await entries(team), ["统筹安排*", "职责", "复盘"], `${width}: 团队's entries`);
      const directory = page.locator(width < 760 ? ".mobile-navigation .session-navigation" : "aside[aria-label=项目导航] .session-navigation");
      await directory.locator(".session-nav-class").first().waitFor();
      const groups = await directory.locator(".session-nav-class [data-nav-caption]").evaluateAll((labels: Element[]) => labels.map(label => label.textContent?.replace(/ · \d+$/, "")));
      assert.deepEqual(groups, ["系统层", "业务层"], `${width}: the system layer is listed above the business layer`);
      assert.equal(await directory.locator("[data-arrangement-entry]").count(), 0, `${width}: 统筹安排 is the entry, not a second link in the directory`);
      assert.match(await directory.locator("[data-directory-total]").innerText(), /^共 \d+ 个智能体$/);
      if (shots) await page.screenshot({ path: `${shots}/space-team-${width}.png` });
      // 职责 and 复盘 are team pages: the space stays, the entry is marked.
      // 职责 may carry how many trials wait for a review after its name (step 6), so the link is found by how its name begins.
      await team.getByRole("link", { name: /^职责/ }).click();
      await page.getByRole("heading", { name: "职责", exact: true, level: 1 }).waitFor({ state: "attached" });
      assert.deepEqual(await entries(await sections(page, width, "团队")), ["统筹安排", "职责*", "复盘"]);
      await (await sections(page, width, "团队")).getByRole("link", { name: "复盘", exact: true }).click();
      await page.getByRole("heading", { name: "组织复盘", exact: true }).waitFor({ state: "attached" });
      assert.equal(here(page), `${root}/reviews`, `${width}: 复盘 is the existing 组织复盘 page at its own address`);
      assert.deepEqual(await entries(await sections(page, width, "团队")), ["统筹安排", "职责", "复盘*"]);
      assert.deepEqual(await marked(page, width), ["reviews"], `${width}: one entry is marked in the whole sidebar`);
      await closeDrawer(page, width);
      assert.deepEqual(await spaceNames(page), ["today:今天", "work:工作", "team:团队*"]);

      // 4. The account menu: 项目设置, 运行与接入, 微信连接, then 线上版本 (step 5); neither 仓库规范 nor 结果未知的操作. The fixture's service has the external
      // sync off, so 协作回执 is not listed (collaboration-switch-ci-browser.test.ts covers both sides).
      await page.getByRole("button", { name: width < 760 ? "我的：账号与设置" : "设置与账号" }).click();
      const menu = page.getByRole("menu");
      await menu.getByRole("menuitem", { name: "项目设置" }).waitFor();
      // Each entry is its name after a coloured tile; some end with a reading (项目设置: 含仓库规范, 运行与接入: the runtime's state), so the name is read from its own span.
      assert.deepEqual(await menu.getByRole("menuitem").evaluateAll((items: Element[]) => items.map(item => (item.querySelector("[data-menu-label]") ?? item).textContent?.trim()).slice(0, 4)), ["项目设置", "运行与接入", "微信连接", "线上版本"], `${width}: the account menu's pages`);
      assert.equal(await menu.getByRole("menuitem", { name: /^(仓库规范|结果未知的操作|协作回执)/ }).count(), 0);
      await menu.locator("[data-menu-version]").getByText(/构建/).waitFor(); // read when the menu opens
      assert.match(await menu.locator("[data-menu-version]").textContent() ?? "", /^线上版本\s*00000000 · 构建 /, `${width}: 线上版本 is in the menu, with the commit and build time on the entry`);
      assert.equal(await menu.locator("[aria-current=page]").count(), 0, `${width}: no menu page is marked while the reader is on a page of a space`);
      if (shots) await page.screenshot({ path: `${shots}/account-menu-${width}.png` });
      // 运行与接入 is a page of the account: no space and no entry is marked, and the sidebar lists the page's own parts under the entries.
      await menu.getByRole("menuitem", { name: "运行与接入" }).click();
      await page.getByRole("heading", { name: "运行与接入", exact: true }).waitFor({ state: "attached" });
      assert.equal(here(page), `${root}/runtime`);
      assert.deepEqual(await spaceNames(page), ["today:今天", "work:工作", "team:团队"], `${width}: 运行与接入 selects no space`);
      assert.deepEqual(await marked(page, width), [], `${width}: and no entry`);
      await sidebar(page, width).getByRole("link", { name: "运行总览与新建", exact: true }).waitFor();
      await closeDrawer(page, width);
      assert.equal(await tabLinks(page).nth(2).getAttribute("href"), `${root}/reviews`, `${width}: the 团队 tab leads back to the page the reader left`);
      assert.deepEqual(errors, [], `${width}: no page error`); await context.close();
    }
  }

  // 5. A count that cannot be read is a question mark, never a number: on the 今天 entry and on the phone's 今天 tab.
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const page = await context.newPage();
    await page.route("**/decisions-for-me", (route: any) => route.fulfill({ status: 500, json: { code: "X", message: "boom" } }));
    await page.goto(`${fixture.base}${root}/overview`); await login(page);
    if (width < 760) {
      const tab = tabLinks(page).first();
      await tab.locator("[data-count=unknown]").waitFor({ timeout: 30000 }); // the read is tried again before it counts as failed
      assert.match(await tab.innerText(), /等你处理的数目待核对/, `${width}: the 今天 tab says the count is to be checked`);
      assert.doesNotMatch((await tab.innerText()).replace(/数目待核对/g, ""), /\d/, `${width}: no number on the tab while a part cannot be read`);
    }
    const entry = (await sections(page, width, "今天")).locator("a[data-entry=overview]");
    await entry.locator("[data-section-wait]").getByText("?", { exact: true }).waitFor({ timeout: 30000 });
    const said = await entry.innerText();
    assert.match(said, /等你处理的数目待核对/, `${width}: 今天 says the count is to be checked`);
    assert.doesNotMatch(said.replace(/数目待核对/g, ""), /\d/, `${width}: no number on 今天 while a part cannot be read`);
    await context.close();
  }

  // 6. Every old address opens its page or its new place, in the right space; none says 找不到这个页面.
  const lands: Array<[path: string, landing: RegExp, space: string | null, hash?: string]> = [
    ["", /\/p\/[^/]+$/, "today"], ["/overview", /\/overview$/, "today"], ["/journey", /\/journey$/, "today"], ["/inbox", /\/overview$/, "today", "#waiting"], ["/operations", /\/operations$/, "today"],
    ["/work", /\/work(\?|$)/, "work"], ["/documents", /\/documents$/, "work"], ["/documents?kind=organization_review", /\/documents\?kind=organization_review$/, "work"],
    ["/knowledge", /\/knowledge(\?|$)/, "work"], ["/schedules", /\/schedules$/, "work"], ["/evaluations", /\/evaluations$/, "work"],
    ["/arrangement", /\/arrangement$/, "team"], ["/sessions", /\/sessions$/, "team"], ["/roles", /\/roles(\?|$)/, "team"], ["/reviews", /\/reviews$/, "team"], ["/discussions", /\/discussions$/, "team"],
    ["/runtime?view=roles", /\/roles$/, "team"], ["/runtime?view=discussions", /\/discussions$/, "team"],
    ["/runtime", /\/runtime$/, null], ["/collaboration", /\/collaboration$/, null], ["/settings", /\/settings$/, "today"], ["/connectors", /\/connectors$/, "today"],
    ["/repository", /\/settings$/, "today", "#settings-repository"],
  ];
  for (const [path, landing, space, hash] of lands) {
    const { page, context, errors } = await open(1440, 900, `${root}${path}`);
    const url = new URL(page.url());
    assert.match(url.pathname + url.search, landing, `${path || "/"} opens ${landing}`);
    if (hash) assert.equal(url.hash, hash);
    assert.ok(!/找不到这个页面/.test(await page.locator("body").innerText()), `${path || "/"} opens a page`);
    const current = (await spaceNames(page)).find((name: string) => name.endsWith("*"))?.split(":")[0] ?? null;
    assert.equal(current, space, `${path || "/"} has the expected space selection`);
    assert.deepEqual(errors, [], `${path || "/"}: no page error`); await context.close();
  }
  // 7. 仓库规范 reads inside 项目设置; 复盘 is still a filter of 文档 as well; /sessions with no agent shows 统筹安排 and marks its entry.
  {
    const settings = await open(1440, 900, `${root}/settings`);
    await settings.page.getByRole("heading", { name: "仓库规范", exact: true }).waitFor();
    await settings.page.getByText("登记 Git 固定来源").first().waitFor();
    // The menu marks 项目设置. 线上版本 (step 5) opens its part of 项目设置 and brings it into view.
    await settings.page.getByRole("button", { name: "设置与账号" }).click();
    const settingsMenu = settings.page.getByRole("menu");
    assert.deepEqual(await settingsMenu.locator("[role=menuitem][aria-current=page] [data-menu-label]").allInnerTexts(), ["项目设置"], "the menu marks the page the reader is on");
    // The menu and the section say the build time on one clock, in one form, the zone written out (no hover on a phone).
    const menuBuilt = await settingsMenu.locator("[data-menu-version-built]").innerText();
    assert.match(menuBuilt, /^\d{2}-\d{2} \d{2}:\d{2} UTC[+-]\d/, "the menu writes the reader's time with its zone");
    await settingsMenu.locator("[data-menu-version]").click();
    await settings.page.waitForFunction(() => { const top = document.getElementById("settings-version")?.getBoundingClientRect().top ?? 9999; return location.hash === "#settings-version" && top >= 0 && top < innerHeight / 2; });
    assert.match(await settings.page.locator("[data-settings-version]").innerText(), /源码提交[\s\S]*构建时间[\s\S]*启动时间[\s\S]*不是发布时间/);
    assert.ok((await settings.page.locator("[data-settings-version]").innerText()).includes(menuBuilt), `the section's 构建时间 is the menu's ${menuBuilt}`);
    await settings.context.close();
    const docs = await open(1440, 900, `${root}/documents?kind=organization_review`);
    const filter = docs.page.getByRole("combobox", { name: "文档类型筛选" });
    await filter.waitFor();
    assert.equal(await filter.locator("option:checked").innerText(), "复盘");
    await docs.context.close();
    const agents = await open(1440, 900, `${root}/sessions`);
    await agents.page.getByRole("heading", { name: "统筹安排", exact: true }).waitFor();
    assert.deepEqual(await entries(await sections(agents.page, 1440, "团队")), ["统筹安排*", "职责", "复盘"]);
    await agents.context.close();
  }
});
