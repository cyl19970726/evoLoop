// Built-app regression (DEC-057, step 2 of docs/frontend/core-layout-design.md; replaces the navigation cleanup test of task 34f2a392): the outer rail has
// three spaces, 今天, 工作, 团队, with the icons of the design canvas and the count of what waits for me on 今天 on every page; each space lists its own
// sections and nothing is folded (运转 is gone); 运行与接入 and 协作回执 open from the account menu and keep the reader in the space they were in; every old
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
  // The spaces: the rail on a wide screen, the tab bar on a phone. Each link reads its label first; 今天 then says the count in words.
  const spaceBar = (page: any, width: number) => page.locator(width < 760 ? "[data-shell=tabs]" : "[data-shell=rail]");
  const spaceLinks = (page: any, width: number) => spaceBar(page, width).locator("a:has([data-space-icon])");
  const spaceNames = (page: any, width: number) => spaceLinks(page, width).evaluateAll((links: Element[]) => links.map(link =>
    `${link.querySelector("[data-space-icon]")?.getAttribute("data-space-icon")}:${link.childNodes[1]?.textContent}${link.getAttribute("aria-current") ? "*" : ""}`));
  // The sections: in the inner rail on a wide screen, in the drawer on a phone.
  const sections = async (page: any, width: number, name: string) => {
    if (width < 760 && !await page.getByRole("dialog").count()) { await page.getByRole("button", { name: "打开项目导航" }).click(); await page.waitForTimeout(300); }
    return page.getByRole("navigation", { name: `${name}分区` });
  };
  // 今天 has no sections: its rail lists 今天 and the briefs by day.
  const todayRail = async (page: any, width: number) => {
    if (width < 760 && !await page.getByRole("dialog").count()) { await page.getByRole("button", { name: "打开项目导航" }).click(); await page.waitForTimeout(300); }
    return page.getByRole("navigation", { name: "今天与简报" });
  };
  const entries = (navigation: any) => navigation.locator("> ul > li > a > span:first-of-type").evaluateAll((labels: Element[]) => labels.map(label =>
    `${label.textContent?.trim()}${label.parentElement?.getAttribute("aria-current") ? "*" : ""}`));
  const closeDrawer = async (page: any, width: number) => { if (width < 760 && await page.getByRole("dialog").count()) { await page.keyboard.press("Escape"); await page.waitForTimeout(300); } };

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    // 1. The project opens on 今天; three spaces in order, each with its icon, and the count of what waits for me on 今天.
    {
      const { page, context, errors } = await open(width, height, root);
      await page.getByRole("heading", { name: "今天", exact: true }).waitFor({ state: "attached" });
      assert.deepEqual(await spaceNames(page, width), ["today:今天*", "work:工作", "team:团队"], `${width}: the three spaces, 今天 current`);
      const today = spaceLinks(page, width).first();
      assert.match(await today.innerText(), /^今天\s*3\s*，3 件等你处理$/, `${width}: 今天 carries the count, said in words`);
      assert.equal(await spaceBar(page, width).getByRole("link", { name: /待我处理|智能体/ }).count(), 0, `${width}: 待我处理 and 智能体 are no longer spaces`);
      if (width < 760) await spaceBar(page, width).getByRole("button", { name: "我的：账号与设置" }).waitFor();
      // 今天 is one page (step 5): its rail lists 今天 itself and the briefs by day; 待我处理 and 结果未知的操作 are no longer entries.
      const navigation = await todayRail(page, width);
      const railEntries: string[] = await navigation.locator("[data-today-rail] > ul > li > a").evaluateAll((links: Element[]) => links.map(link =>
        `${link.querySelector("span")?.textContent?.trim()}${link.getAttribute("aria-current") ? "*" : ""}`));
      assert.equal(railEntries[0], "今天*", `${width}: the rail of 今天 starts with 今天, current (${railEntries.join(" / ")})`);
      assert.ok(railEntries.every((entry: string) => !/总览|待我处理|结果未知的操作/.test(entry)), `${width}: no sections under 今天 (${railEntries.join(" / ")})`);
      // As drawn, the 今天 row of the rail ends with its date only; the count is the badge on 今天 in the outer rail (inventory A9).
      assert.equal(await navigation.getByRole("link", { name: /^今天/ }).locator("[data-count], .sr-only").count(), 0, `${width}: no count on the 今天 row of the rail`);
      assert.doesNotMatch(await navigation.getByRole("link", { name: /^今天/ }).innerText(), /等你处理/);
      assert.ok(await navigation.locator("[data-rail-brief]").count() >= 1, `${width}: the briefs are listed by day`);
      assert.equal(await page.getByRole("button", { name: "运转" }).count(), 0, `${width}: no folded 运转 group`);
      assert.equal(await page.evaluate(() => document.querySelectorAll("aside[aria-label=项目导航] ul ul").length), 0, `${width}: one level of sections`);
      if (shots) await page.screenshot({ path: `${shots}/space-today-${width}.png` });
      await closeDrawer(page, width);

      // 2. 工作: 任务, 文档, 知识空间 (the fixture has a knowledge backend), 日程.
      await spaceLinks(page, width).nth(1).click();
      await page.getByRole("heading", { name: "任务", exact: true, level: 1 }).waitFor({ state: "attached" });
      assert.match(here(page), new RegExp(`^${root}/work`), `${width}: 工作 opens 任务`);
      assert.deepEqual(await spaceNames(page, width), ["today:今天", "work:工作*", "team:团队"]);
      assert.match(await spaceLinks(page, width).first().innerText(), /3 件等你处理/, `${width}: the count stays on 今天 in another space`);
      assert.deepEqual(await entries(await sections(page, width, "工作")), ["任务*", "文档", "知识空间", "日程"], `${width}: 工作's sections`);
      if (shots) await page.screenshot({ path: `${shots}/space-work-${width}.png` });
      await (await sections(page, width, "工作")).getByRole("link", { name: "日程", exact: true }).click();
      await page.getByRole("heading", { name: "日程", exact: true, level: 1 }).waitFor({ state: "attached" });
      assert.deepEqual(await entries(await sections(page, width, "工作")), ["任务", "文档", "知识空间", "日程*"], `${width}: 日程 is a section of 工作`);
      await closeDrawer(page, width);

      // 3. 团队: 统筹安排, 职责, 复盘 (分工讨论 is a view of 复盘, not an entry), then the agent directory, the system layer first.
      await spaceLinks(page, width).nth(2).click();
      await page.getByRole("heading", { name: "统筹安排", exact: true }).waitFor({ state: "attached" });
      assert.equal(here(page), `${root}/arrangement`, `${width}: 团队 opens 统筹安排`);
      assert.deepEqual(await spaceNames(page, width), ["today:今天", "work:工作", "team:团队*"]);
      const team = await sections(page, width, "团队");
      assert.deepEqual(await entries(team), ["统筹安排*", "职责", "复盘"], `${width}: 团队's sections`);
      const directory = page.locator(width < 760 ? ".mobile-navigation .session-navigation" : "aside[aria-label=项目导航] .session-navigation");
      await directory.locator(".session-nav-class").first().waitFor();
      const groups = await directory.locator(".session-nav-class [data-nav-caption]").evaluateAll((labels: Element[]) => labels.map(label => label.textContent?.replace(/ · \d+$/, "")));
      assert.deepEqual(groups, ["系统层", "业务层"], `${width}: the system layer is listed above the business layer`);
      assert.equal(await directory.locator("[data-arrangement-entry]").count(), 0, `${width}: 统筹安排 is the section entry, not a second link in the directory`);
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
      await closeDrawer(page, width);
      assert.deepEqual(await spaceNames(page, width), ["today:今天", "work:工作", "team:团队*"]);

      // 4. The account menu: 项目设置, 运行与接入, 微信连接, 协作回执, then 线上版本 (step 5); neither 仓库规范 nor 结果未知的操作.
      await page.getByRole("button", { name: width < 760 ? "我的：账号与设置" : "设置与账号" }).click();
      const menu = page.getByRole("menu");
      await menu.getByRole("menuitem", { name: "项目设置" }).waitFor();
      // Each entry is its name after a coloured tile; some end with a reading (项目设置: 含仓库规范, 运行与接入: the runtime's state), so the name is read from its own span.
      assert.deepEqual(await menu.getByRole("menuitem").evaluateAll((items: Element[]) => items.map(item => (item.querySelector("[data-menu-label]") ?? item).textContent?.trim()).slice(0, 4)), ["项目设置", "运行与接入", "微信连接", "协作回执"], `${width}: the account menu's pages`);
      assert.equal(await menu.getByRole("menuitem", { name: /^(仓库规范|结果未知的操作)/ }).count(), 0);
      await menu.locator("[data-menu-version]").getByText(/构建/).waitFor(); // read when the menu opens
      assert.match(await menu.locator("[data-menu-version]").textContent() ?? "", /^线上版本\s*00000000 · 构建 /, `${width}: 线上版本 is in the menu, with the commit and build time on the entry`);
      assert.equal(await menu.locator("[aria-current=page]").count(), 0, `${width}: no menu page is marked while the reader is on a page of a space`);
      if (shots) await page.screenshot({ path: `${shots}/account-menu-${width}.png` });
      // 运行与接入 belongs to no space: the reader stays in 团队, no section is marked, and 团队 leads back to the page they left.
      await menu.getByRole("menuitem", { name: "运行与接入" }).click();
      await page.getByRole("heading", { name: "运行与接入", exact: true }).waitFor({ state: "attached" });
      assert.equal(here(page), `${root}/runtime`);
      assert.deepEqual(await spaceNames(page, width), ["today:今天", "work:工作", "team:团队*"], `${width}: opening a page of the account menu does not change the space`);
      assert.deepEqual(await entries(await sections(page, width, "团队")), ["统筹安排", "职责", "复盘"], `${width}: no section is marked on 运行与接入`);
      await closeDrawer(page, width);
      assert.equal(await spaceLinks(page, width).nth(2).getAttribute("href"), `${root}/reviews`, `${width}: 团队 leads back to the page the reader left`);
      assert.deepEqual(errors, [], `${width}: no page error`); await context.close();
    }
  }

  // 5. A count that cannot be read is a question mark, never a number: on 今天 (rail and tab bar) and on the 今天 entry of its inner rail.
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const page = await context.newPage();
    await page.route("**/decisions-for-me", (route: any) => route.fulfill({ status: 500, json: { code: "X", message: "boom" } }));
    await page.goto(`${fixture.base}${root}/overview`); await login(page);
    const today = spaceLinks(page, width).first();
    await today.locator("[data-count=unknown]").waitFor({ timeout: 30000 }); // the read is tried again before it counts as failed
    const said = await today.innerText();
    assert.match(said, /等你处理的数目待核对/, `${width}: 今天 says the count is to be checked`);
    assert.doesNotMatch(said.replace(/数目待核对/g, ""), /\d/, `${width}: no number on 今天 while a part cannot be read`);
    const entry = (await todayRail(page, width)).getByRole("link", { name: /^今天/ });
    assert.equal(await entry.locator("[data-count]").count(), 0, `${width}: the 今天 row of the rail carries no count (A9), so no question mark either`);
    await context.close();
  }

  // 6. Every old address opens its page or its new place, in the right space; none says 找不到这个页面.
  const lands: Array<[path: string, landing: RegExp, space: string | null, hash?: string]> = [
    ["", /\/p\/[^/]+$/, "today"], ["/overview", /\/overview$/, "today"], ["/journey", /\/journey$/, "today"], ["/inbox", /\/overview$/, "today", "#waiting"], ["/operations", /\/operations$/, "today"],
    ["/work", /\/work(\?|$)/, "work"], ["/documents", /\/documents$/, "work"], ["/documents?kind=organization_review", /\/documents\?kind=organization_review$/, "work"],
    ["/knowledge", /\/knowledge(\?|$)/, "work"], ["/schedules", /\/schedules$/, "work"], ["/evaluations", /\/evaluations$/, "work"],
    ["/arrangement", /\/arrangement$/, "team"], ["/sessions", /\/sessions$/, "team"], ["/roles", /\/roles(\?|$)/, "team"], ["/reviews", /\/reviews$/, "team"], ["/discussions", /\/discussions$/, "team"],
    ["/runtime?view=roles", /\/roles$/, "team"], ["/runtime?view=discussions", /\/discussions$/, "team"],
    // The account menu's pages open in the space a fresh page starts in.
    ["/runtime", /\/runtime$/, null], ["/collaboration", /\/collaboration$/, null], ["/settings", /\/settings$/, null], ["/connectors", /\/connectors$/, null],
    ["/repository", /\/settings$/, null, "#settings-repository"],
  ];
  for (const [path, landing, space, hash] of lands) {
    const { page, context, errors } = await open(1440, 900, `${root}${path}`);
    const url = new URL(page.url());
    assert.match(url.pathname + url.search, landing, `${path || "/"} opens ${landing}`);
    if (hash) assert.equal(url.hash, hash);
    assert.ok(!/找不到这个页面/.test(await page.locator("body").innerText()), `${path || "/"} opens a page`);
    const current = (await spaceNames(page, 1440)).find((name: string) => name.endsWith("*"))?.split(":")[0];
    assert.equal(current, space ?? "today", `${path || "/"} is shown in ${space ?? "the space a fresh page starts in"}`);
    assert.deepEqual(errors, [], `${path || "/"}: no page error`); await context.close();
  }
  // 7. 仓库规范 reads inside 项目设置; 复盘 is still a filter of 文档 as well; /sessions with no agent shows 统筹安排 and marks its entry.
  {
    const settings = await open(1440, 900, `${root}/settings`);
    await settings.page.getByRole("heading", { name: "仓库规范", exact: true }).waitFor();
    await settings.page.getByText("登记 Git 固定来源").first().waitFor();
    // On a page of the account menu no space entry is lit, so the menu marks the page; 线上版本 (step 5) opens its part of 项目设置 and brings it into view.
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
