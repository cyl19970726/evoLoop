// Built-app regression for the shared frame as the canvas draws it (boards 外壳, docs/frontend/layout.md): one sidebar whose entry for the
// page on screen is filled one step darker, the amber count on 今天, the work panel flush against the sidebar (no offset, no rounded sheet),
// the settings menu with its coloured tiles, its head, the segmented 外观 (keyboard included) and a real reading of the runtime in each of
// its states, and the phone's tab bar marking its space with the short glowing bar. Over the screenshot fixture, in both palettes where
// colour is checked.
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

test("the shared frame follows the drawings: one sidebar with its filled entry, the flush panel, settings menu, phone tab bar", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId, NOW } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const root = `/p/${projectId}`;
  const open = async (width: number, height: number, path: string, options: { now?: boolean; theme?: "light" | "dark"; runtime?: "ok" | "notice" | "faults" | "down" | "failed" | "slow"; builtAt?: string; longJourney?: boolean } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    if (options.theme) await context.addInitScript((value: string) => { try { localStorage.setItem("evoloop.theme", value); } catch { /* default */ } }, options.theme);
    const page = await context.newPage();
    if (options.now) await page.clock.setFixedTime(new Date(NOW)); // the fixture's own day: its brief of that day is 今天, the two before it are 往日日报
    else await page.clock.setSystemTime(new Date(NOW + 30 * 86_400_000)); // some weeks on, in the fixtures' year: their days are written without it
    const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
    if (options.runtime) await page.route(/\/api\/projects\/[^/]+\/runtime(\?.*)?$/, async (route: any) => {
      if (options.runtime === "failed") return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UNAVAILABLE", message: "down" } }) });
      if (options.runtime === "slow") return; // never answered: the menu says it is still reading
      // A service that answers can still hold a notice or faults: `available` stays true for both.
      const fault = { sessionId: "s", phase: "session_close", category: "native_rejected", observedAtUtc: "2026-11-10T02:00:00Z" };
      const body = options.runtime === "down" ? { available: false, error: "执行服务未连接", allowedCwds: [], grants: [], faults: [] }
        : { available: true, error: options.runtime === "ok" ? null : "会话归档尚未核实", allowedCwds: [], grants: [], faults: options.runtime === "faults" ? [fault] : [] };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    if (options.builtAt) await page.route(/\/api\/(?:projects\/[^/]+\/)?version(\?.*)?$/, (route: any) => route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ commit: "0".repeat(40), builtAt: options.builtAt, startedAt: "2026-11-10T00:00:00.000Z" }) }));
    if (options.longJourney) await page.route(`**/api/projects/${projectId}/stages/milestones*`, async route => {
      const response = await route.fetch();
      const projection = await response.json();
      const current = projection.stages.find((stage: { id: string }) => stage.id === projection.currentStageId);
      const extra = Array.from({ length: 8 }, (_, i) => ({
        ...current, id: `bad2000${i}-0000-4000-8000-000000000001`, shortName: `当前目标里程碑 ${i + 1}`,
      }));
      await route.fulfill({ response, json: { ...projection, stages: [...projection.stages, ...extra] } });
    });
    await page.goto(`${fixture.base}${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("main").waitFor({ timeout: 30000 });
    await page.waitForTimeout(600);
    return { page, context, errors };
  };
  // A token's value as the browser resolves it, as rgb(), to compare with computed colours.
  const tokenColor = (page: any, name: string) => page.evaluate((variable: string) => {
    const probe = document.createElement("span"); probe.style.color = `var(${variable})`; document.body.append(probe);
    const value = getComputedStyle(probe).color; probe.remove(); return value;
  }, name);

  // 1. Wide, both palettes: the entry of the page on screen, the count on 今天, the flush panel, the project and the account row.
  for (const theme of ["dark", "light"] as const) {
    const { page, context, errors } = await open(1440, 900, `${root}/team`, { theme });
    const label = `1440 ${theme}`;
    const side = page.locator("[data-shell=sidebar]");
    const selected = side.locator("a[data-entry][aria-current=page]");
    assert.equal(await selected.getAttribute("data-entry"), "team", `${label}: 团队 is the entry of this page`);
    const tile = await selected.evaluate((element: Element) => { const style = getComputedStyle(element); return { bg: style.backgroundColor, color: style.color, weight: style.fontWeight, shadow: style.boxShadow, height: element.getBoundingClientRect().height }; });
    assert.equal(tile.bg, await tokenColor(page, "--selected-on-shell"), `${label}: the entry the reader is on is filled one step darker than the shell`);
    assert.equal(tile.color, await tokenColor(page, "--text"), `${label}: its words are the text colour`);
    assert.deepEqual([tile.weight, tile.shadow, tile.height], ["600", "none", 36], `${label}: semibold, no outline, 36px tall as drawn`);
    const other = side.locator("a[data-entry]:not([aria-current])").first();
    assert.equal(await other.evaluate((element: Element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)", `${label}: the other entries have no ground`);
    const badge = await side.locator("a[data-entry=overview] [data-section-wait]").evaluate((element: Element) => {
      const box = element.getBoundingClientRect(), row = element.closest("a")!.getBoundingClientRect(), style = getComputedStyle(element);
      return { height: box.height, family: style.fontFamily, fromEnd: Math.round(row.right - box.right) };
    });
    assert.equal(badge.height, 20, `${label}: the count of things waiting on 今天 is a 20px pill`);
    assert.match(badge.family, /Barlow Semi Condensed/, `${label}: its number is in the narrow numerals`);
    assert.equal(badge.fromEnd, 10, `${label}: at the end of 今天's row`);

    const main = page.locator("#workspace-main");
    const sheet = await main.evaluate((element: Element) => { const style = getComputedStyle(element), box = element.getBoundingClientRect(); return { radius: style.borderTopLeftRadius, top: style.borderTopWidth, left: style.borderLeftWidth, x: box.left, y: box.top }; });
    assert.deepEqual(sheet, { radius: "0px", top: "0px", left: "0px", x: 248, y: 0 }, `${label}: the centre is flush against the 248px sidebar: no offset, no rounded sheet`);
    assert.equal(await page.locator("aside[aria-label=项目导航]").evaluate((element: Element) => getComputedStyle(element).borderRightWidth), "1px", `${label}: the sidebar's own right line divides them`);
    // The team page is one wide page with no right column; a page that has one with only its own facts (a task's page) shows the column's frame in this palette.
    assert.equal(await page.getByRole("complementary", { name: "右栏" }).count(), 0, `${label}: the team page has no right column`);
    {
      const work = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href) as Record<string, any>;
      const task = await open(1440, 900, `${root}/tasks/${work.tasks.t1.id}`, { theme });
      const page = task.page;
      const column = page.getByRole("complementary", { name: "右栏" });
      assert.deepEqual(await column.evaluate((element: Element) => [getComputedStyle(element).borderTopWidth, getComputedStyle(element).borderLeftWidth, Math.round(element.getBoundingClientRect().top) || 0]), ["0px", "1px", 0], `${label}: the right column starts at the top with its left line`);
      assert.equal(await column.locator("[data-panel-head=quiet]").count(), 1, `${label}: with only its own facts the column's head is the quiet row`);
      assert.equal(await column.getByRole("tab").count(), 0, `${label}: no tab pill for 信息 alone`);
      // The window still scrolls the centre.
      await page.evaluate(() => window.scrollTo(0, 400)); await page.waitForTimeout(100);
      assert.ok(await page.evaluate(() => window.scrollY) > 0, `${label}: the window scrolls the centre`);
      // A scroll that ends between two pixels leaves the top a hair off 0, which can round to -0: that is 0 here, and half a pixel either way is what rounding allows.
      assert.equal(await column.evaluate((element: Element) => Math.round(element.getBoundingClientRect().top) || 0), 0, `${label}: the right column stays in place while the centre scrolls`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await task.context.close();
    }

    // The state dots on the rail's avatars are their own colours: in the light palette a darker step, never the avatar's own colour.
    const dots = await page.locator("aside[aria-label=项目导航] [data-mark=dot]").evaluateAll((marks: Element[]) => marks.map(mark => ({
      state: mark.getAttribute("data-presence")!, dot: getComputedStyle(mark).backgroundColor, avatar: getComputedStyle(mark.parentElement!).backgroundColor })));
    assert.ok(dots.length >= 3, `${label}: the team rail shows its people's dots`);
    for (const { state, dot, avatar } of dots) {
      assert.equal(dot, await tokenColor(page, `--presence-${state}`), `${label}: a ${state} dot is the ${state} dot colour`);
      if (theme === "light") assert.notEqual(dot, avatar, `${label}: a ${state} dot is not its avatar's colour`);
    }

    // The project: the mark at 28px, then its name; the whole row leads to the project list.
    const switcher = page.locator("[data-project-switch]");
    assert.equal(await switcher.locator("svg").first().evaluate((element: Element) => `${element.getBoundingClientRect().width}:${element.getAttribute("viewBox")}`), "28:0 0 64 64", `${label}: the logo`);
    assert.match(await switcher.innerText(), /^工作台改版\s*切换项目$/, `${label}: the project's name, and what the row does for a screen reader`);
    assert.equal(await switcher.getAttribute("href"), "/", `${label}: it opens the project list`);
    const account = page.locator("[data-account-row]");
    assert.equal(await account.locator("[data-account-role]").innerText(), "项目管理", `${label}: one short line under the name`);
    assert.match(await account.getAttribute("title"), /可写：任务、文档、Session、项目管理/, `${label}: the full permissions stay in the row's title`);
    assert.equal(await account.getByRole("button", { name: "设置与账号" }).locator("[data-icon=sliders]").count(), 1, `${label}: the settings button is the sliders icon`);
    // The reader is 你 on the text colour (a 32px avatar); the entries' icons are 18px.
    const reader = account.locator("[data-avatar=person]");
    assert.deepEqual(await reader.evaluate((element: Element) => ({ text: element.textContent, width: element.getBoundingClientRect().width })), { text: "你", width: 32 }, `${label}: the reader's avatar`);
    assert.equal(await reader.evaluate((element: Element) => getComputedStyle(element).backgroundColor), await tokenColor(page, "--ink"), `${label}: on the text colour`);
    const sectionIcons = await page.locator("aside[aria-label=项目导航] [data-section-icon]").evaluateAll((icons: Element[]) => icons.map(icon => icon.getBoundingClientRect().width));
    assert.ok(sectionIcons.length > 0 && sectionIcons.every(size => size === 18), `${label}: the entries' icons are 18px (${sectionIcons})`);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 1b. The frame's measures against the drawings (audit 〇-1, 〇-2, 〇-5, 〇-7, 〇-9, 〇-11; 六-1, 六-6), as the audit's probe reads them.
  {
    const box = (locator: any) => locator.evaluate((element: Element) => { const r = element.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; });
    const team = await open(1440, 900, `${root}/team`);
    // The sidebar from the top: the project's row, 跳到, then the entries in two groups without headings (今天 and 目标与里程碑; 任务, 文档, 知识空间, 团队, 日程), 38px apart.
    // The fixture has a knowledge backend, so 知识空间 is listed: seven entries.
    const entries = team.page.locator("[data-shell=sidebar] a[data-entry]");
    assert.deepEqual(await entries.evaluateAll((links: Element[]) => links.map(link => `${link.getAttribute("data-entry")} ${Math.round(link.getBoundingClientRect().y)}`)),
      ["overview 112", "journey 150", "work 215", "documents 253", "knowledge 291", "team 329", "schedules 367"], "the entries and where they sit");
    assert.deepEqual(await team.page.locator("[data-shell=sidebar] nav[data-nav-group]").evaluateAll((groups: Element[]) => groups.map(group => `${group.getAttribute("aria-label")}:${group.querySelector("p")?.textContent ?? ""}`)),
      ["今天分区:", "工作分区:"], "two groups, neither with a heading");
    assert.deepEqual((await box(team.page.locator("[data-project-switch]"))).filter((_: number, index: number) => index !== 2), [14, 18, 28], "the project's row at 14,18, 28px tall");
    assert.deepEqual(await box(team.page.locator("aside[aria-label=项目导航] [data-jump-button]")), [8, 62, 231, 36], "跳到 under it on every page, 36px tall");
    assert.deepEqual(await box(team.page.locator("aside[aria-label=项目导航] a[data-entry][aria-current=page]")), [8, 329, 231, 36], "团队's row, 36px tall");
    assert.equal(await team.page.getByRole("complementary", { name: "右栏" }).count(), 0, "the team page is one wide page: no right column");
    await team.context.close();
    // A page with the 信息 column (a task's page): its collapse button and where the facts start.
    {
      const work = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href) as Record<string, any>;
      const task = await open(1440, 900, `${root}/tasks/${work.tasks.t1.id}`);
      const column = task.page.getByRole("complementary", { name: "右栏" });
      const [columnX, , columnWidth] = await box(column);
      assert.deepEqual(await box(column.getByRole("button", { name: "收起右栏" })), [columnX + columnWidth - 16 - 36, 14, 36, 36], "its collapse button is 36px, 14px down and 16px in from the edge");
      assert.equal(await column.locator("[data-panel-body]").evaluate((element: Element) => getComputedStyle(element).paddingTop), "12px", "under the 信息 head the facts start 12px down");
      await task.context.close();
    }
    // An agent's page (drawing of 2026-12-15) keeps the shell's 信息 head like every other page; its cards start under it, 12px down.
    const agentPage = await open(1440, 900, `${root}/sessions?session=${encodeURIComponent((await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href)).agentKey("dev"))}`);
    const agentColumn = agentPage.page.getByRole("complementary", { name: "右栏" });
    await agentColumn.locator("[data-panel-body]").waitFor();
    assert.equal(await agentColumn.locator("[data-panel-head]").count(), 1, "the agent's page keeps the shell's head row");
    assert.equal(await agentColumn.locator("[data-panel-body]").evaluate((element: Element) => getComputedStyle(element).paddingTop), "12px", "its cards start 12px down");
    await agentPage.context.close();
    // A page declares its column's drawn width (ContextPanelContent defaultWidth); the component samples declare 300.
    const samples = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
    await samples.goto(`${fixture.base}/ui`);
    const sampleColumn = samples.getByRole("complementary", { name: "右栏" });
    await sampleColumn.locator("[data-panel-sample]").waitFor();
    assert.equal(await sampleColumn.evaluate((element: Element) => Math.round(element.getBoundingClientRect().width)), 300, "the declared default width is used");
    await samples.context().close();
    const today = await open(1440, 900, `${root}/overview`, { now: true });
    assert.deepEqual(await box(today.page.locator("[data-jump-button]")), [8, 62, 231, 36], "跳到 under the project's row on 今天");
    assert.equal(await today.page.locator("[data-jump-button] kbd").evaluate((element: Element) => Math.round(element.getBoundingClientRect().height)), 23, "the shortcut's frame is 23px tall");
    const card = today.page.locator("[data-team-now]");
    // The shell places 团队现在 across the sidebar; the card's own corners and title belong to TeamNowCard.
    const look = await card.evaluate((element: Element) => { const r = element.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; });
    assert.deepEqual(look, { x: 8, w: 231 }, "团队现在 spans the sidebar (x 8, width 231)");
    // The list above 团队现在, as read: where its rows end and where the card begins, whether it is cut by the rail, its fade and end room.
    const railList = (page: any) => page.locator("[data-rail-list]").evaluate((element: Element) => {
      const r = element.getBoundingClientRect(), style = getComputedStyle(element), card = (document.querySelector("[data-team-now]") ?? document.querySelector("[data-account-row]"))!.getBoundingClientRect();
      const rows = [...element.querySelectorAll("a, button")].map(row => row.getBoundingClientRect()).filter(row => row.height > 0);
      return { bottom: r.bottom, cardTop: card.top, overflows: element.scrollHeight > element.clientHeight, mask: style.maskImage || style.webkitMaskImage, padding: style.paddingBottom,
        lastRow: Math.max(...rows.map(row => row.bottom)), visibleRows: rows.filter(row => row.top < r.bottom).length };
    });
    const fits = await railList(today.page);
    assert.ok(!fits.overflows && fits.lastRow <= fits.bottom - 24, `今天: the briefs fit and end above the fade, which shows nothing (last row ${fits.lastRow}, list ends ${fits.bottom})`);
    await today.context.close();
    // 目标与里程碑 lists the goal tree, longer than its room (no 往日日报 and no 团队现在 there: they belong to 今天's own page): its rows fade
    // out over the last 24px instead of being cut flush against the account row, which stays 8px and more below the list, and scrolled to its
    // end the last row is clear of the fade.
    const journey = await open(1440, 900, `${root}/journey`, { longJourney: true });
    await journey.page.getByRole("heading", { name: "目标与里程碑" }).waitFor();
    assert.deepEqual([await journey.page.locator("aside[aria-label=项目导航] [data-today-rail]").count(), await journey.page.locator("aside[aria-label=项目导航] [data-team-now]").count()], [0, 0], "目标与里程碑: neither 往日日报 nor 团队现在");
    const cut = await railList(journey.page);
    assert.ok(cut.overflows, "目标与里程碑: the list is longer than its room");
    assert.match(cut.mask, /^linear-gradient\(rgb\(0, 0, 0\) calc\(100% - 24px\), rgba\(0, 0, 0, 0\)\)$/, `the list's last 24px fade out (${cut.mask})`);
    assert.equal(cut.padding, "24px", "with room as tall as the fade at its end");
    assert.ok(cut.cardTop - cut.bottom >= 8, `the account row begins at least 8px below the list (${cut.cardTop - cut.bottom})`);
    // The keyboard brings a row in from below: Tab to the list's last row, and it stops above the fade with its focus ring (scroll-padding).
    const lastRow = journey.page.locator("[data-rail-list] a, [data-rail-list] button").last();
    await lastRow.focus();
    await journey.page.waitForTimeout(300);
    const focused = await lastRow.evaluate((element: Element) => ({ row: element.getBoundingClientRect().bottom, list: element.closest("[data-rail-list]")!.getBoundingClientRect().bottom,
      padding: getComputedStyle(element.closest("[data-rail-list]")!).scrollPaddingBottom, focused: element === document.activeElement }));
    assert.ok(focused.focused, "the list's last row has the focus");
    assert.equal(focused.padding, "24px", "the list scrolls a focused row in 24px above its foot, the fade's height");
    assert.ok(focused.row <= focused.list - 24 + 0.5, `the focused row and its ring stop above the fade (row ${focused.row}, list ends ${focused.list})`);
    await journey.page.locator("[data-rail-list]").evaluate((element: Element) => { element.scrollTop = 0; });
    await journey.page.locator("[data-rail-list]").evaluate((element: Element) => { element.scrollTop = element.scrollHeight; });
    const end = await railList(journey.page);
    assert.ok(end.lastRow <= end.bottom - 24, `scrolled to the end, the last row is above the fade (last row ${end.lastRow}, list ends ${end.bottom})`);
    assert.deepEqual(journey.errors, []);
    await journey.context.close();
    const phone = await open(390, 844, `${root}/overview`);
    const header = phone.page.locator("[data-shell=mobile-header]");
    assert.equal(await header.evaluate((element: Element) => Math.round(element.getBoundingClientRect().height)), 57, "the phone's top bar is 56px and its line (MobileE)");
    assert.match((await header.locator("[data-mobile-today]").innerText()).replace(/\s+/g, " "), /^今天 \d\d\.\d\d 周[一二三四五六日]$/, "on 今天 it says 今天, the date and the weekday on one line");
    // The day is 今天's own TodayDate (package 2), the same day the page's title line writes.
    const day = header.locator("[data-mobile-today] [data-today-date-bar]");
    assert.equal(await day.getAttribute("data-today-date-bar"), await header.locator("[data-mobile-today]").getAttribute("data-mobile-today"), "the bar's day is the shell's day");
    assert.deepEqual(await day.locator(":scope > span").evaluateAll((spans: Element[]) => spans.map(span => [getComputedStyle(span).fontSize, getComputedStyle(span).color])),
      [["20px", await tokenColor(phone.page, "--running")], ["12px", await tokenColor(phone.page, "--text-muted")]], "the date at the bar's 20px in blue, the weekday in small grey");
    assert.equal(await header.getByRole("button", { name: "打开项目导航" }).count(), 1, "the menu key stays");
    assert.deepEqual(await phone.page.locator("[data-shell=tabs] a[data-tab-space]").evaluateAll((links: Element[]) => links.map(link => [Math.round(link.getBoundingClientRect().height), getComputedStyle(link).fontSize])),
      [[68, "11px"], [68, "11px"], [68, "11px"]], "the tab bar is 68px with 11px names (MobileE)");
    await phone.page.locator("[data-shell=tabs] a[data-tab-space]").nth(1).click();
    await phone.page.waitForURL(/\/work/);
    // The address changes before the bar is drawn again: wait for the bar to leave Today, then check it.
    await header.locator("[data-mobile-today]").waitFor({ state: "detached" });
    assert.equal(await header.locator("[data-mobile-today]").count(), 0, "elsewhere the top bar says the page's name");
    await phone.context.close();
  }

  // 1b2. The sidebar is 248px on every page; collapsed it is 64px of icons with the same entries, each saying its name and its state.
  {
    const width = async (page: any) => page.locator("aside[aria-label=项目导航]").first().evaluate((element: Element) => Math.round(element.getBoundingClientRect().width));
    const { page, context } = await open(1440, 900, `${root}/overview`);
    const side = page.locator("[data-shell=sidebar]");
    assert.equal(await width(page), 248, "今天: 248");
    await side.getByRole("link", { name: /^任务/ }).click(); await page.waitForURL(/\/work/);
    assert.equal(await width(page), 248, "任务: 248");
    // The count at the end of 任务: 14px at 500 in the narrow numerals.
    const count = page.locator("[data-section-count=work]");
    await count.waitFor();
    assert.deepEqual(await count.evaluate((element: Element) => { const s = getComputedStyle(element); return [s.fontSize, s.fontWeight, s.fontFamily.split(",")[0]!.replace(/"/g, "")]; }),
      ["14px", "500", "Barlow Semi Condensed"], "任务's count: 14px, 500, narrow numerals");
    assert.equal(await page.locator("#workspace-main").evaluate((element: Element) => Math.round(element.getBoundingClientRect().x)), 248, "the panel starts after the sidebar");
    await side.getByRole("link", { name: /^团队/ }).click(); await page.waitForURL(/\/team/);
    assert.equal(await width(page), 248, "团队: 248");
    const names = await side.locator("a[data-entry]").evaluateAll((links: Element[]) => links.map(link => link.getAttribute("data-entry")));
    await side.getByRole("button", { name: "收起项目导航" }).click();
    assert.equal(await page.locator("[data-shell=frame]").getAttribute("data-rail"), "hidden");
    assert.equal(await page.locator("aside[aria-label=项目导航]").getAttribute("data-sidebar"), "icons", "collapsed, the sidebar is its icons");
    assert.equal(await width(page), 64, "64px wide");
    assert.equal(await page.locator("#workspace-main").evaluate((element: Element) => Math.round(element.getBoundingClientRect().x)), 64, "and the panel starts after it");
    const icons = await side.locator("a[data-entry]").evaluateAll((links: Element[]) => links.map(link => ({ entry: link.getAttribute("data-entry"), said: link.getAttribute("aria-label") ?? "", box: `${Math.round(link.getBoundingClientRect().width)}×${Math.round(link.getBoundingClientRect().height)}`, current: link.getAttribute("aria-current") })));
    assert.deepEqual(icons.map(icon => icon.entry), names, "the same entries");
    assert.ok(icons.every(icon => icon.box === "40×40"), `each a 40px icon (${icons.map(icon => icon.box)})`);
    assert.match(icons.find(icon => icon.entry === "overview")!.said, /^今天，\d+ 件等你处理$/, "今天 says its name and how many things wait");
    assert.equal(icons.find(icon => icon.entry === "team")!.current, "page", "the page on screen stays marked");
    await side.getByRole("button", { name: "展开项目导航" }).click();
    assert.equal(await page.locator("[data-shell=frame]").getAttribute("data-rail"), "shown");
    await context.close();
    // On a phone the rail is a drawer of its own width in every space.
    const phone = await open(390, 844, `${root}/work`);
    await phone.page.getByRole("button", { name: "打开项目导航" }).click();
    assert.equal(await phone.page.locator(".mobile-navigation").evaluate((element: Element) => Math.round(element.getBoundingClientRect().width)), 300, "the drawer is 300px in 工作 too");
    // The top bar's magnifier is the drawing's 44px key (MobileE).
    await phone.page.keyboard.press("Escape");
    assert.deepEqual(await phone.page.locator("[data-jump-phone]").evaluate((element: Element) => { const r = element.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), Math.round(element.querySelector("svg")!.getBoundingClientRect().width)]; }), [44, 44, 20], "the magnifier is 44px with a 20px icon");
    await phone.context.close();
    // In the phone's drawer the whole drawer scrolls: a list longer than the screen fades out over its last 24px instead of being cut by the
    // screen's edge, a link brought in by the keyboard stops above the fade, and scrolled to the end the account row is clear of it.
    {
      const tall = await open(390, 600, `${root}/journey`, { longJourney: true });
      await tall.page.getByRole("button", { name: "打开项目导航" }).click();
      const drawer = tall.page.locator(".mobile-navigation");
      await drawer.locator("[data-drawer-fade]").waitFor();
      const look = () => drawer.evaluate((element: Element) => {
        const box = element.getBoundingClientRect(), fade = element.querySelector("[data-drawer-fade]")!.getBoundingClientRect(), account = element.querySelector("[data-account-row]")!.getBoundingClientRect();
        return { overflows: element.scrollHeight > element.clientHeight, bottom: box.bottom, fadeTop: fade.top, fadeBottom: fade.bottom, account: account.bottom,
          image: getComputedStyle(element.querySelector("[data-drawer-fade]")!).backgroundImage, padding: getComputedStyle(element).scrollPaddingBottom };
      });
      const top = await look();
      assert.ok(top.overflows, "390×600 目标与里程碑: the drawer is longer than the screen");
      assert.deepEqual([Math.round(top.fadeBottom), Math.round(top.fadeBottom - top.fadeTop)], [Math.round(top.bottom), 24], "a 24px band stays at the drawer's bottom edge");
      assert.ok(top.image.startsWith("linear-gradient(to top") && top.image.includes(`${await tokenColor(tall.page, "--surface-sunken")} 0%`), `the band fades up from the drawer's ground (${top.image})`);
      assert.equal(top.padding, "24px", "the drawer scrolls a focused link in above the band");
      const links = drawer.locator("nav a");
      await links.nth((await links.count()) - 1).focus();
      await tall.page.waitForTimeout(300);
      const focused = await links.nth((await links.count()) - 1).evaluate((element: Element) => element.getBoundingClientRect().bottom);
      assert.ok(focused <= top.bottom - 24 + 0.5, `the last link of the list, focused, is above the band (${focused}, drawer ends ${top.bottom})`);
      await drawer.evaluate((element: Element) => { element.scrollTop = element.scrollHeight; });
      const end = await look();
      assert.ok(end.account <= end.fadeTop + 0.5, `scrolled to the end, the account row is clear of the band (${end.account}, band from ${end.fadeTop})`);
      assert.deepEqual(tall.errors, []);
      await tall.context.close();
    }
    // A page shorter than the screen is one ground down to the tab bar, in both palettes: no band of the shell colour under its content
    // (the 390 screenshots of 评价, 昨天的简报 and 复盘 showed one).
    for (const theme of ["dark", "light"] as const) {
      const short = await open(390, 844, `${root}/evaluations`, { theme });
      await short.page.getByRole("heading", { name: "评价与后果", level: 1 }).waitFor();
      const below = await short.page.evaluate(() => {
        const panel = document.querySelector("[data-shell=panel]")!.getBoundingClientRect(), tabs = document.querySelector("[data-shell=tabs]")!.getBoundingClientRect();
        // The first painted ground under a point (an anonymous function: tsx would wrap a named one in a helper the page does not have).
        const [between, inside] = [Math.round((panel.bottom + tabs.top) / 2), Math.round(panel.bottom) - 4].map(y => {
          let element = document.elementFromPoint(195, y);
          while (element) { const bg = getComputedStyle(element).backgroundColor; if (bg !== "rgba(0, 0, 0, 0)") return bg; element = element.parentElement; }
          return getComputedStyle(document.body).backgroundColor;
        });
        return { panelEnd: Math.round(panel.bottom), tabsTop: Math.round(tabs.top), between, inside };
      });
      assert.ok(below.panelEnd < below.tabsTop - 40, `390 ${theme}: the page is shorter than the screen (content ends at ${below.panelEnd}, tab bar at ${below.tabsTop})`);
      assert.equal(below.inside, await tokenColor(short.page, "--background"), `390 ${theme}: the content's ground is the panel colour`);
      assert.equal(below.between, below.inside, `390 ${theme}: under the content, down to the tab bar, the same ground`);
      assert.deepEqual(short.errors, []);
      await short.context.close();
    }
  }

  // 1b3. A dragged width belongs to its page: dragging a task page's column does not move an agent page's, and the task page keeps what was dragged.
  // (The team page is one wide page with no column, so 团队 takes no part here.)
  {
    const common = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
    const work = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href) as Record<string, any>;
    const agentPath = `${root}/sessions?session=${encodeURIComponent(common.agentKey("dev"))}`;
    const taskPath = `${root}/tasks/${work.tasks.t1.id}`;
    const { page, context } = await open(1440, 900, agentPath);
    const column = () => page.getByRole("complementary", { name: "右栏" });
    const columnWidth = () => column().evaluate((element: Element) => Math.round(element.getBoundingClientRect().width));
    await column().waitFor();
    const agentDefault = await columnWidth();
    assert.equal(agentDefault, 340, "an agent's page declares 340 (AgentE)");
    await page.getByRole("navigation", { name: "工作分区" }).getByRole("link", { name: /^任务/ }).click();
    await page.waitForURL(/\/work/);
    await page.goto(`${fixture.base}${taskPath}`); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click(); await column().waitFor();
    const before = await columnWidth();
    assert.notEqual(before, agentDefault, "a task's page declares its own width");
    const handle = await page.getByRole("separator", { name: "调整右栏宽度" }).boundingBox();
    await page.mouse.move(handle.x + 4, handle.y + 200); await page.mouse.down();
    await page.mouse.move(handle.x - 76, handle.y + 200, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(200);
    const dragged = await columnWidth();
    assert.ok(dragged >= before + 70, `the drag widened the task page's column (${before} → ${dragged})`);
    await page.goto(`${fixture.base}${agentPath}`); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await column().waitFor(); await page.waitForTimeout(300);
    assert.equal(await columnWidth(), agentDefault, "the agent's page keeps its own width");
    await page.goto(`${fixture.base}${taskPath}`); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await column().waitFor(); await page.waitForTimeout(300);
    assert.equal(await columnWidth(), dragged, "the task page comes back at the dragged width");
    await context.close();
  }

  // 1b4. With the 284px 工作 rail, the evaluation page's header keeps one line for its question at 1440 (right column open) and 1280, with
  // 回读当前记录 in the header (it once sat beside the question and, with the right column open, squeezed it to two lines: 140px). It sits on
  // the way back's row, so the question has the whole width and the header is 108px at 1280 where it was 90 before the wider rail: the 18px
  // are the drawn 38px header button over the 20px link. Kept so (checked in A2-1): beside the question, or floated so the question runs round
  // it, the button takes the question's width and 1440 with the column open folds it to two lines again; a smaller button is not the drawn one.
  // A long question wraps inside the header, and the reading order is the way back, the button, the question.
  {
    const spaces = await import(pathToFileURL(`${frontend}/fixture/spaces.mjs`).href) as Record<string, any>;
    for (const width of [1440, 1280]) {
      const { page, context } = await open(width, 900, `${root}/evaluations/${spaces.evaluations.id}`);
      const header = page.locator("[data-evaluation-header]").filter({ visible: true }).first();
      await header.locator("h1").waitFor();
      const look = await header.evaluate((element: Element) => {
        const h1 = element.querySelector("h1")!, button = [...element.querySelectorAll("button")].find(item => item.textContent?.includes("回读当前记录"))!;
        return { header: Math.round(element.getBoundingClientRect().height), title: Math.round(h1.getBoundingClientRect().height), lineHeight: parseFloat(getComputedStyle(h1).lineHeight), button: !!button };
      });
      assert.ok(look.button, `${width}: 回读当前记录 is in the header`);
      assert.ok(look.title <= look.lineHeight + 1, `${width}: the question is one line (${look.title}px for a ${look.lineHeight}px line)`);
      assert.ok(look.header <= 110, `${width}: the header stays about 108px (${look.header})`);
      assert.deepEqual(await header.evaluate((element: Element) => [...element.querySelectorAll("a, button, h1")].map(item => item.tagName)), ["A", "BUTTON", "H1"], `${width}: the way back, the button, the question`);
      // A long question (60 characters) wraps inside the header: no line of it reaches under the button, and nothing runs out of the header.
      const long = await header.evaluate((element: Element) => {
        const h1 = element.querySelector("h1")!, button = [...element.querySelectorAll("button")].find(item => item.textContent?.includes("回读当前记录"))!.getBoundingClientRect();
        h1.textContent = "加入固定知识页后，右栏核对是否一次通过，以及在开着右栏的中等宽度下标题能不能完整显示而不被按钮挡住或折坏？";
        const range = document.createRange(); range.selectNodeContents(h1);
        const lines = [...range.getClientRects()];
        return { overlaps: lines.filter(line => line.right > button.left + 0.5 && line.bottom > button.top + 0.5 && line.top < button.bottom - 0.5).length,
          lines: new Set(lines.map(line => Math.round(line.top))).size, overflows: h1.scrollWidth > h1.clientWidth + 1 || element.scrollWidth > element.clientWidth + 1 };
      });
      assert.equal(long.overlaps, 0, `${width}: no line of a long question reaches under the button`);
      assert.ok(long.lines >= 2 && !long.overflows, `${width}: a long question wraps inside the header (${long.lines} lines)`);
      await context.close();
    }
  }

  // 1c. Shared parts on the pages that use them (found when package 1 was accepted).
  {
    const common = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
    const work = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href) as Record<string, any>;
    const taskPath = `${root}/tasks/${work.tasks.t1.id}`;
    // A tab strip is as wide as its tabs and scrolls sideways when they do not fit: at 390 no tab's words run out of its box, and no two tabs overlap.
    const phone = await open(390, 844, taskPath);
    // The tabs sit behind the task page's last line (the canvas drawing of 任务).
    await phone.page.locator("[data-task-more] > summary").click();
    const tabs = phone.page.getByRole("tablist", { name: "任务详情" });
    await tabs.getByRole("tab").first().waitFor();
    const strip = await tabs.evaluate((list: Element) => {
      const items = [...list.querySelectorAll("[role=tab]")] as HTMLElement[];
      const boxes = items.map(item => item.getBoundingClientRect());
      return { overflowing: items.filter(item => item.scrollWidth > item.clientWidth + 1).map(item => item.textContent),
        overlapping: boxes.slice(1).filter((box, index) => box.left < boxes[index]!.right - 0.5).length, scrolls: list.scrollWidth > list.clientWidth, width: list.getBoundingClientRect().width,
        bar: getComputedStyle(list).scrollbarWidth, height: Math.round(list.getBoundingClientRect().height) };
    });
    assert.deepEqual(strip.overflowing, [], "390: no tab's words overflow its box");
    assert.equal(strip.overlapping, 0, "390: no two tabs overlap");
    assert.ok(strip.width <= 390, "the strip stays inside the screen and scrolls instead");
    assert.equal(strip.bar, "none", "its scroll bar takes no room where bars are classic (a mouse on macOS, Windows)");
    assert.equal(strip.height, 40, "so the strip is 40px tall, as when everything fits");
    await phone.context.close();
    const wideTask = await open(1440, 900, taskPath);
    await wideTask.page.locator("[data-task-more] > summary").click();
    const wideStrip = wideTask.page.getByRole("tablist", { name: "任务详情" });
    await wideStrip.getByRole("tab").first().waitFor();
    const fits = await wideStrip.evaluate((list: Element) => { const tabs = [...list.querySelectorAll("[role=tab]")] as HTMLElement[]; const inner = tabs.reduce((sum, tab) => sum + tab.getBoundingClientRect().width, 0) + (tabs.length - 1) * 4 + 8; return Math.abs(list.getBoundingClientRect().width - inner) <= 2; });
    assert.ok(fits, "1440: the strip is as wide as its tabs, not stretched over the page");
    await wideTask.context.close();
    // On a touch screen every icon button's drawn square is its own: no point of it reaches a neighbour (an invisible 44px extension once did).
    const agentPath = `${root}/sessions?session=${encodeURIComponent(common.agentKey("dev"))}`;
    for (const [width, height, mobile] of [[1440, 900, true], [390, 844, true]] as const) for (const path of [`${root}/overview`, `${root}/team`, agentPath, taskPath]) {
      const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", hasTouch: true, isMobile: mobile });
      const page = await context.newPage();
      await page.goto(`${fixture.base}${path}`);
      await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
      await page.locator("main").waitFor({ timeout: 30000 }); await page.waitForTimeout(1200);
      assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, `${width}: the page sees a touch screen`);
      // Page source text: the test loader would wrap the inner functions in a helper the page does not have.
      const stolen = await page.evaluate(String.raw`(() => {
        const out = [];
        for (const button of document.querySelectorAll("button[aria-label]")) {
          const box = button.getBoundingClientRect();
          if (box.width < 28 || box.width > 44 || Math.abs(box.width - box.height) > 1) continue;
          const control = (x, y) => document.elementFromPoint(x, y)?.closest("button, a, input, select, textarea, [role=tab], [tabindex]");
          const own = (x, y) => control(x, y) === button;
          // Another control taking a tap meant for this button is the fault; a quiet element laid over its edge (a label) is not a control.
          const taken = (x, y) => { const other = control(x, y); return !!other && other !== button; };
          const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
          if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight || !own(cx, cy)) continue;
          // The centre and the middle of each edge, 1.5px inside: inside any rounded shape, and where a neighbour's reach would land first.
          const points = [[cx, cy], [box.left + 1.5, cy], [box.right - 1.5, cy], [cx, box.top + 1.5], [cx, box.bottom - 1.5]];
          for (const [x, y] of points) {
            if (taken(x, y)) { const hit = document.elementFromPoint(x, y); out.push(button.getAttribute("aria-label") + " at " + Math.round(x - box.left) + "," + Math.round(y - box.top) + " → " + (hit?.closest("button, a")?.getAttribute("aria-label") ?? hit?.textContent?.slice(0, 12))); break; }
          }
        }
        return out;
      })()`) as string[];
      assert.deepEqual(stolen, [], `${width} ${path}: no other control takes a tap on an icon button's drawn square`);
      await context.close();
    }
  }

  // 线上版本 for a build from another year: the menu writes its day with the zone and is not cut; the hint has the whole line with 构建, the year and the minute.
  {
    const { page, context, errors } = await open(1440, 900, `${root}/team`, { runtime: "ok", builtAt: "2025-12-31T15:50:00.000Z" });
    await page.getByRole("button", { name: "设置与账号" }).click();
    const line = page.getByRole("menu").locator("[data-menu-version-line]");
    await line.locator("[data-menu-version-built]").waitFor();
    await page.waitForTimeout(400);
    assert.equal(await line.locator("[data-menu-version-built]").innerText(), "2025-12-31 UTC+8", "another year's build: its day and zone, no clock");
    assert.equal(await line.evaluate((element: Element) => element.scrollWidth <= element.clientWidth), true, "and the line is not cut");
    assert.equal(await line.getAttribute("title"), "00000000 · 构建 2025-12-31 23:50 UTC+8", "the hint is the whole line: 构建, the year and the minute (whole even where a line is cut)");
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 2. The settings menu: 300px, the head, a coloured tile on every entry, the trailing readings, and 外观 as one segmented control.
  {
    const { page, context, errors } = await open(1440, 900, `${root}/team`, { runtime: "ok" });
    await page.getByRole("button", { name: "设置与账号" }).click();
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitem", { name: /^项目设置/ }).waitFor();
    await page.waitForTimeout(400); // the menu grows in (zoom-in); measure it once it stands still
    assert.equal(await menu.evaluate((element: Element) => Math.round(element.getBoundingClientRect().width)), 300, "the menu is 300px wide");
    const frame = await menu.evaluate((element: Element) => { const s = getComputedStyle(element); return { radius: s.borderTopLeftRadius, shadow: s.boxShadow }; });
    assert.equal(frame.radius, "16px", "16px corners as drawn (audit 五-3)");
    assert.match(frame.shadow, /0px 0px 0px 1px/, "a 1px line around it");
    assert.match(frame.shadow, /0px 1px 0px 0px inset/, "the faint top light");
    const head = menu.locator("[data-menu-head]");
    const me = head.locator("[data-avatar=person]");
    assert.equal(await me.evaluate((element: Element) => element.getBoundingClientRect().width), 36, "the head has a 36px avatar");
    assert.equal(await me.innerText(), "你", "the reader is 你, as drawn, whatever the account is called");
    assert.equal(await head.locator("[data-menu-role]").innerText(), "项目管理，工作台改版", "the head's second line: role with the project");
    assert.deepEqual(await head.locator("[data-menu-role]").evaluate((element: Element) => { const s = getComputedStyle(element); return [s.fontSize, s.color]; }), ["12px", await tokenColor(page, "--text-muted")], "in 12px muted grey");
    assert.equal(await head.locator("[data-menu-permissions]").innerText(), "可写：任务、文档、Session、项目管理", "the full permissions are said to a screen reader");
    assert.equal(await head.locator("[data-menu-permissions]").evaluate((element: Element) => element.getBoundingClientRect().width <= 1), true, "and not drawn: the head is two lines (audit 五-1)");
    assert.equal(await head.getAttribute("title"), "可写：任务、文档、Session、项目管理", "and are the head's hint");
    // 线上版本 is one line (audit 五-5), in the reader's time with the zone written out, as 项目设置 writes it.
    const version = menu.locator("[data-menu-version]");
    await version.getByText(/构建/).waitFor();
    assert.equal(await version.evaluate((element: Element) => Math.round(element.getBoundingClientRect().height)), 44, "the version row is one 44px line");
    const versionLine = version.locator("[data-menu-version-line]");
    assert.equal(await versionLine.textContent(), "00000000 · 构建 11-09 11:00 UTC+8", "the build day and time in the reader's time (Asia/Shanghai here) with its zone, this year's without the year");
    assert.equal(await versionLine.locator("[data-menu-version-built]").innerText(), "11-09 11:00 UTC+8", "the zone is on screen: a phone has no hover");
    assert.ok(await versionLine.locator(".sr-only").evaluate((element: Element) => element.getBoundingClientRect().width <= 1), "构建 is said, not drawn, so the line fits the row");
    assert.equal(await versionLine.evaluate((element: Element) => element.scrollWidth <= element.clientWidth), true, "and is not cut");
    assert.equal(await versionLine.getAttribute("title"), "00000000 · 构建 11-09 11:00 UTC+8", "the whole line is the hint");
    const tiles = await menu.getByRole("menuitem").evaluateAll((items: Element[]) => items.map(item => {
      const tile = item.querySelector("[data-tone]");
      return `${(item.querySelector("[data-menu-label]") ?? item).textContent?.trim()}:${tile?.getAttribute("data-tone")}:${tile?.querySelector("svg")?.getAttribute("data-icon")}:${tile ? Math.round(tile.getBoundingClientRect().width) : 0}`;
    }));
    assert.deepEqual(tiles, ["项目设置:blue:sliders:28", "运行与接入:teal:plug:28", "微信连接:green:chats:28", "线上版本:amber:tag:28", "切换项目:idle:swap:28", "退出:rose:sign-out:28"], "every entry has its coloured tile");
    const heights = await menu.getByRole("menuitem").evaluateAll((items: Element[]) => items.map(item => Math.round(item.getBoundingClientRect().height)));
    assert.ok(heights.every((height: number) => height >= 44), `rows are about 44px (${heights.join(", ")})`);
    assert.match(await menu.getByRole("menuitem", { name: /^项目设置/ }).innerText(), /含仓库规范/);
    await menu.locator("[data-runtime-reading=ok]").waitFor();
    assert.match(await menu.locator("[data-runtime-reading]").innerText(), /运行正常/, "the runtime's state is read when the menu opens");
    const group = menu.getByRole("group", { name: "外观" });
    assert.deepEqual(await group.getByRole("menuitemradio").evaluateAll((items: Element[]) => items.map(item => `${item.textContent}:${item.getAttribute("aria-checked")}`)),
      ["跟随系统:false", "浅色:false", "深色:true"], "外观 is one group of three radio choices, 深色 chosen");
    const sameRow = await group.getByRole("menuitemradio").evaluateAll((items: Element[]) => new Set(items.map(item => Math.round(item.getBoundingClientRect().top))).size);
    assert.equal(sameRow, 1, "the three parts sit in one row");
    // By keyboard: from the last entry, up past 切换项目 to 浅色, Enter chooses it.
    const trail: string[] = [];
    for (const key of ["End", "ArrowUp", "ArrowUp", "ArrowUp"]) { await page.keyboard.press(key); await page.waitForTimeout(50); trail.push(await page.evaluate(() => document.activeElement?.textContent ?? "")); }
    assert.deepEqual(trail, ["退出", "切换项目", "深色", "浅色"], "the arrow keys move through the segments as through the other entries");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.documentElement.dataset.theme !== "dark");
    assert.equal(await page.evaluate(() => localStorage.getItem("evoloop.theme")), "light", "Enter on 浅色 switches the theme and keeps it");
    await page.getByRole("button", { name: "设置与账号" }).click();
    assert.equal(await page.getByRole("menuitemradio", { name: "浅色" }).getAttribute("aria-checked"), "true");
    // The entry of the page the reader is on stays marked.
    await page.getByRole("menuitem", { name: /^运行与接入/ }).click();
    await page.getByRole("heading", { name: "运行与接入", exact: true }).waitFor({ state: "attached" });
    await page.getByRole("button", { name: "设置与账号" }).click();
    assert.equal(await page.getByRole("menu").locator("[aria-current=page] [data-menu-label]").innerText(), "运行与接入");
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 3. The runtime reading's other states: not connected, a failed read, a read still under way, and a service that answers but holds a
  //    notice or faults (reachable is not healthy); never 运行正常 by default.
  for (const [runtime, state, words] of [["down", "down", /未接通/], ["failed", "failed", /状态读取失败/], ["slow", "reading", /正在读取/],
    ["notice", "notice", /已接通，有提示/], ["faults", "faults", /1 条故障/]] as const) {
    const { page, context } = await open(1440, 900, `${root}/team`, { runtime });
    await page.getByRole("button", { name: "设置与账号" }).click();
    const reading = page.getByRole("menu").locator(`[data-runtime-reading=${state}]`);
    await reading.waitFor({ timeout: 10000 });
    assert.match(await reading.innerText(), words, `${runtime}: the reading says so`);
    assert.doesNotMatch(await reading.innerText(), /运行正常/);
    await context.close();
  }

  // 4. The phone: the selected tab is the short glowing blue bar and bright heavier words, not a block; 我的 is the person line icon.
  {
    const { page, context, errors } = await open(390, 844, root);
    const tabs = page.locator("[data-shell=tabs]");
    const current = tabs.locator("a[aria-current=page]");
    const look = await current.evaluate((element: Element) => {
      const style = getComputedStyle(element), bar = getComputedStyle(element, "::before");
      return { bg: style.backgroundColor, weight: style.fontWeight, color: style.color, bar: { width: bar.width, height: bar.height, bg: bar.backgroundColor, shadow: bar.boxShadow, top: bar.top } };
    });
    assert.equal(look.bg, "rgba(0, 0, 0, 0)", "the selected tab has no block behind it");
    assert.equal(look.weight, "600");
    assert.equal(look.color, await tokenColor(page, "--text"));
    assert.deepEqual({ width: look.bar.width, height: look.bar.height, top: look.bar.top }, { width: "28px", height: "3px", top: "0px" }, "a 28×3 bar at the top");
    assert.equal(look.bar.bg, await tokenColor(page, "--running"), "the bar is the running blue");
    assert.match(look.bar.shadow, /10px/, "and it glows");
    assert.equal(await tabs.getByRole("button", { name: "我的：账号与设置" }).locator("[data-icon=person]").count(), 1, "我的 is the person line icon");
    // The top bar names the page once (on 今天 with its date and weekday, as MobileE); the project's name lives in the drawer.
    const bar = page.locator("[data-shell=mobile-header]");
    assert.match((await bar.innerText()).trim().replace(/\s+/g, " "), /^今天 \d\d\.\d\d 周[一二三四五六日]$/, "the top bar says 今天, the date and the weekday, once");
    assert.deepEqual(errors, []);
    await context.close();
  }
});
