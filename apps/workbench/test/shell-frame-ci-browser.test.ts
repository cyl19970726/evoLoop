// Built-app regression for the shared frame as the direction-E drawings draw it (TodayE / TeamE / SettingsE / MobileE, docs/frontend/layout.md):
// the selected space is the inverted tile with its hanging count badge, the work panel is a sheet laid 8px below the rails with an 18px
// top-left corner and top lines, the inner rail's selected row is the card ground with a strong inner outline, the settings menu has its
// coloured tiles, its head, the segmented 外观 (keyboard included) and a real reading of the runtime in each of its states, and the phone's
// tab bar marks its space with the short glowing bar. Over the screenshot fixture, in both palettes where colour is checked.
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

test("the shared frame follows the drawings: inverted space tile, panel sheet, outlined rail row, settings menu, phone tab bar", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const root = `/p/${projectId}`;
  const open = async (width: number, height: number, path: string, options: { theme?: "light" | "dark"; runtime?: "ok" | "notice" | "faults" | "down" | "failed" | "slow"; builtAt?: string } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    if (options.theme) await context.addInitScript((value: string) => { try { localStorage.setItem("evoloop.theme", value); } catch { /* default */ } }, options.theme);
    const page = await context.newPage();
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

  // 1. Wide, both palettes: the selected space, its badge, the panel sheet, the rail's selected row, the switcher and the account row.
  for (const theme of ["dark", "light"] as const) {
    const { page, context, errors } = await open(1440, 900, `${root}/arrangement`, { theme });
    const label = `1440 ${theme}`;
    const rail = page.locator("[data-shell=rail]");
    const selected = rail.locator("a[aria-current=page]");
    const tile = await selected.evaluate((element: Element) => { const style = getComputedStyle(element); return { bg: style.backgroundColor, color: style.color, weight: style.fontWeight, height: element.getBoundingClientRect().height }; });
    assert.equal(tile.bg, await tokenColor(page, "--ink"), `${label}: the selected space is a solid tile in the ink colour`);
    assert.equal(tile.color, await tokenColor(page, "--on-ink"), `${label}: its words and icon are the shell colour`);
    assert.equal(tile.height, 56, `${label}: the tile is 56px tall as drawn`);
    const other = rail.locator("a[data-rail-space]:not([aria-current])").first();
    assert.equal(await other.evaluate((element: Element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)", `${label}: the other spaces have no ground`);
    assert.equal(await rail.locator("[data-space-icon=work] g[fill-opacity]").count(), 1, `${label}: the space icons carry their faint fill`);
    const badge = await rail.locator("a[data-rail-space]").first().locator("[data-count-variant=badge]").evaluate((element: Element) => {
      const box = element.getBoundingClientRect(), tileBox = element.closest("a")!.getBoundingClientRect(), style = getComputedStyle(element);
      return { height: box.height, shadow: style.boxShadow, family: style.fontFamily, right: box.right - tileBox.right, top: box.top - tileBox.top };
    });
    assert.equal(badge.height, 19, `${label}: the badge is 19px`);
    assert.match(badge.shadow, /0px 0px 0px 2px/, `${label}: the badge is ringed in the shell colour (${badge.shadow})`);
    assert.match(badge.family, /Barlow Semi Condensed/, `${label}: the badge's number is in the narrow numerals`);
    assert.ok(badge.right >= 0 && badge.top <= 0.5, `${label}: the badge hangs at the tile's top-right corner (right ${badge.right}, top ${badge.top})`);

    const main = page.locator("#workspace-main");
    const sheet = await main.evaluate((element: Element) => { const style = getComputedStyle(element); return { radius: style.borderTopLeftRadius, top: style.borderTopWidth, left: style.borderLeftWidth, overflow: style.overflow, y: element.getBoundingClientRect().top }; });
    assert.deepEqual({ radius: sheet.radius, top: sheet.top, left: sheet.left, y: sheet.y }, { radius: "18px", top: "1px", left: "1px", y: 8 }, `${label}: the centre is a sheet 8px below the rails, with its top and left line and an 18px corner`);
    assert.equal(sheet.overflow, "clip", `${label}: the corner clips without making the centre a scroll container`);
    const column = page.getByRole("complementary", { name: "右栏" });
    assert.equal(await column.evaluate((element: Element) => getComputedStyle(element).borderTopWidth), "1px", `${label}: the right column has its top line`);
    assert.equal(await column.locator("[data-panel-head=quiet]").count(), 1, `${label}: with only its own facts the column's head is the quiet row`);
    assert.equal(await column.getByRole("tab").count(), 0, `${label}: no tab pill for 信息 alone`);
    // The window still scrolls the centre.
    await page.evaluate(() => window.scrollTo(0, 400)); await page.waitForTimeout(100);
    assert.ok(await page.evaluate(() => window.scrollY) > 0, `${label}: the window scrolls the centre`);
    assert.equal(await column.evaluate((element: Element) => Math.round(element.getBoundingClientRect().top)), 8, `${label}: the right column stays in place while the centre scrolls`);
    await page.evaluate(() => window.scrollTo(0, 0));

    const row = page.locator("aside[aria-label=项目导航] a[aria-current=page]").first();
    const outline = await row.evaluate((element: Element) => { const style = getComputedStyle(element); return { bg: style.backgroundColor, shadow: style.boxShadow, weight: style.fontWeight }; });
    assert.equal(outline.bg, await tokenColor(page, "--surface-raised"), `${label}: the inner rail's selected row is the card ground`);
    assert.match(outline.shadow, /0px 0px 0px 1px inset$/, `${label}: with a 1px inner outline (${outline.shadow})`);
    assert.ok(outline.shadow.startsWith(await tokenColor(page, "--border-strong")), `${label}: the outline is the strong line`);
    assert.equal(outline.weight, "600");

    // A segmented track (统筹安排's 安排 / 动态): white on white in the light palette, so there it carries the 1px control line; the dark one has none.
    const track = await page.locator("[data-chosen]").first().evaluate((element: Element) => getComputedStyle(element.parentElement!).boxShadow);
    if (theme === "light") assert.ok(track.includes(`${await tokenColor(page, "--border-strong")} 0px 0px 0px 1px inset`), `${label}: the track has its line (${track})`);
    else assert.ok(track === "none" || track.split(/,(?![^(]*\))/).every(part => part.trim().startsWith("rgba(0, 0, 0, 0)")), `${label}: the dark track has no line, as drawn (${track})`);
    // The state dots on the rail's avatars are their own colours: in the light palette a darker step, never the avatar's own colour.
    const dots = await rail.page().locator("aside[aria-label=项目导航] [data-mark=dot]").evaluateAll((marks: Element[]) => marks.map(mark => ({
      state: mark.getAttribute("data-presence")!, dot: getComputedStyle(mark).backgroundColor, avatar: getComputedStyle(mark.parentElement!).backgroundColor })));
    assert.ok(dots.length >= 3, `${label}: the directory shows its agents' dots`);
    for (const { state, dot, avatar } of dots) {
      assert.equal(dot, await tokenColor(page, `--presence-${state}`), `${label}: a ${state} dot is the ${state} dot colour`);
      if (theme === "light") assert.notEqual(dot, avatar, `${label}: a ${state} dot is not its avatar's colour`);
    }

    const mark = page.locator("[data-project-mark]");
    const markBox = await mark.evaluate((element: Element) => ({ width: element.getBoundingClientRect().width, radius: getComputedStyle(element).borderTopLeftRadius, tone: element.getAttribute("data-tone") }));
    assert.deepEqual(markBox, { width: 32, radius: "10px", tone: "blue" }, `${label}: the project's mark is a 32px rounded square in the blue tone`);
    const account = page.locator("[data-account-row]");
    assert.equal(await account.locator("[data-account-role]").innerText(), "项目管理", `${label}: one short line under the name`);
    assert.match(await account.getAttribute("title"), /可写：任务、文档、Session、项目管理/, `${label}: the full permissions stay in the row's title`);
    assert.equal(await account.getByRole("button", { name: "设置与账号" }).locator("[data-icon=sliders]").count(), 1, `${label}: the settings button is the sliders icon`);
    // The reader is 你 on the text colour (the drawing's 34px avatar), the logo is the drawing's loop at 34px, the inner rail's icons are 20px.
    const reader = account.locator("[data-avatar=person]");
    assert.deepEqual(await reader.evaluate((element: Element) => ({ text: element.textContent, width: element.getBoundingClientRect().width })), { text: "你", width: 34 }, `${label}: the reader's avatar`);
    assert.equal(await reader.evaluate((element: Element) => getComputedStyle(element).backgroundColor), await tokenColor(page, "--ink"), `${label}: on the text colour`);
    assert.equal(await rail.locator("a[aria-label='evoLoop 项目列表'] svg").evaluate((element: Element) => `${element.getBoundingClientRect().width}:${element.getAttribute("viewBox")}`), "34:0 0 36 36", `${label}: the logo`);
    const sectionIcons = await page.locator("aside[aria-label=项目导航] [data-section-icon]").evaluateAll((icons: Element[]) => icons.map(icon => icon.getBoundingClientRect().width));
    assert.ok(sectionIcons.length > 0 && sectionIcons.every(size => size === 20), `${label}: the inner rail's icons are 20px (${sectionIcons})`);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 1b. The frame's measures against the drawings (audit 〇-1, 〇-2, 〇-5, 〇-7, 〇-9, 〇-11; 六-1, 六-6), as the audit's probe reads them.
  {
    const box = (locator: any) => locator.evaluate((element: Element) => { const r = element.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; });
    const team = await open(1440, 900, `${root}/arrangement`);
    const spaces = team.page.locator("[data-shell=rail] a[data-rail-space]");
    assert.deepEqual(await spaces.evaluateAll((links: Element[]) => links.map(link => Math.round(link.getBoundingClientRect().y))), [70, 132, 194], "the spaces at 70, 132 and 194 (TeamE)");
    assert.equal(await spaces.first().evaluate((element: Element) => getComputedStyle(element).fontSize), "11px", "their names are 11px");
    assert.deepEqual(await box(team.page.locator("[data-project-switch]")), [76, 16, 244, 60], "the switcher at 76,16, 244 × 60");
    assert.match(await team.page.locator("[data-project-switch]").evaluate((element: Element) => getComputedStyle(element).boxShadow), /rgba\(255, 255, 255, 0.04\) 0px 1px 0px 0px inset$/, "with the 4% top light");
    assert.equal(await team.page.locator("aside[aria-label=项目导航] [data-jump-button]").count(), 0, "no 跳到 box in 团队's rail (audit 〇-1)");
    assert.deepEqual(await box(team.page.locator("aside[aria-label=项目导航] a[aria-current=page]").first()), [76, 84, 244, 38], "统筹安排's row right under the switcher, 38px tall (TeamE: y 84)");
    const column = team.page.getByRole("complementary", { name: "右栏" });
    const [columnX, , columnWidth] = await box(column);
    assert.deepEqual(await box(column.getByRole("button", { name: "收起右栏" })), [columnX + columnWidth - 16 - 36, 23, 36, 36], "its collapse button is 36px, 14px down and 16px in from the edge");
    assert.equal(await column.locator("[data-panel-body]").evaluate((element: Element) => getComputedStyle(element).paddingTop), "12px", "under the 信息 head the facts start 12px down");
    await team.context.close();
    // A page that heads the column with its own row (an agent's 动态 / 资料库) starts it 14px down, where the head row would be (AgentE: y 23).
    const agentPage = await open(1440, 900, `${root}/sessions?session=${encodeURIComponent((await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href)).agentKey("dev"))}`);
    const agentColumn = agentPage.page.getByRole("complementary", { name: "右栏" });
    await agentColumn.locator("[data-panel-body]").waitFor();
    assert.equal(await agentColumn.locator("[data-panel-head]").count(), 0, "the agent's page heads the column itself");
    assert.equal(await agentColumn.locator("[data-panel-body]").evaluate((element: Element) => getComputedStyle(element).paddingTop), "14px", "its own top row starts 14px down");
    await agentPage.context.close();
    // A page declares its column's drawn width (ContextPanelContent defaultWidth); the component samples declare 300.
    const samples = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
    await samples.goto(`${fixture.base}/ui`);
    const sampleColumn = samples.getByRole("complementary", { name: "右栏" });
    await sampleColumn.locator("[data-panel-sample]").waitFor();
    assert.equal(await sampleColumn.evaluate((element: Element) => Math.round(element.getBoundingClientRect().width)), 300, "the declared default width is used");
    await samples.context().close();
    const today = await open(1440, 900, `${root}/overview`);
    assert.deepEqual(await box(today.page.locator("[data-jump-button]")), [76, 84, 244, 38], "跳到 under the switcher in 今天's rail (TodayE)");
    assert.equal(await today.page.locator("[data-jump-button] kbd").evaluate((element: Element) => Math.round(element.getBoundingClientRect().height)), 23, "the shortcut's frame is 23px tall (TodayE)");
    const card = today.page.locator("[data-team-now]");
    // The shell places 团队现在 across the rail (audit 〇-9); the card's own corners and title belong to TeamNowCard (package 3).
    const look = await card.evaluate((element: Element) => { const r = element.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; });
    assert.deepEqual(look, { x: 76, w: 244 }, "团队现在 spans the rail as drawn (TodayE: x 76, width 244)");
    // The list above 团队现在, as read: where its rows end and where the card begins, whether it is cut by the rail, its fade and end room.
    const railList = (page: any) => page.locator("[data-rail-list]").evaluate((element: Element) => {
      const r = element.getBoundingClientRect(), style = getComputedStyle(element), card = document.querySelector("[data-team-now]")!.getBoundingClientRect();
      const rows = [...element.querySelectorAll("a, button")].map(row => row.getBoundingClientRect()).filter(row => row.height > 0);
      return { bottom: r.bottom, cardTop: card.top, overflows: element.scrollHeight > element.clientHeight, mask: style.maskImage || style.webkitMaskImage, padding: style.paddingBottom,
        lastRow: Math.max(...rows.map(row => row.bottom)), visibleRows: rows.filter(row => row.top < r.bottom).length };
    });
    const fits = await railList(today.page);
    assert.ok(!fits.overflows && fits.lastRow <= fits.bottom - 24, `今天: the briefs fit and end above the fade, which shows nothing (last row ${fits.lastRow}, list ends ${fits.bottom})`);
    await today.context.close();
    // 目标与里程碑 adds the goal tree, longer than the rail: its rows fade out over the last 24px instead of being cut flush against the card,
    // the card stays 8px (the rail's gap) and more below the list, and scrolled to its end the last row is clear of the fade.
    const journey = await open(1440, 900, `${root}/journey`);
    await journey.page.getByRole("heading", { name: "目标与里程碑" }).waitFor();
    const cut = await railList(journey.page);
    assert.ok(cut.overflows, "目标与里程碑: the list is longer than the rail");
    assert.match(cut.mask, /^linear-gradient\(rgb\(0, 0, 0\) calc\(100% - 24px\), rgba\(0, 0, 0, 0\)\)$/, `the list's last 24px fade out (${cut.mask})`);
    assert.equal(cut.padding, "24px", "with room as tall as the fade at its end");
    assert.ok(cut.cardTop - cut.bottom >= 8, `团队现在 begins at least the rail's 8px below the list (${cut.cardTop - cut.bottom})`);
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
    assert.equal(await header.locator("[data-mobile-today]").count(), 0, "elsewhere the top bar says the page's name");
    await phone.context.close();
  }

  // 1b2. The inner rail is 284px in 工作 (WorkE) and 264px in 今天 and 团队 (TodayE, TeamE); collapsed and as a drawer it is unaffected.
  {
    const width = async (page: any) => page.locator("aside[aria-label=项目导航]").first().evaluate((element: Element) => Math.round(element.getBoundingClientRect().width));
    const { page, context } = await open(1440, 900, `${root}/overview`);
    const rail = page.locator("[data-shell=rail]");
    assert.equal(await width(page), 264, "今天: 264");
    await rail.getByRole("link", { name: /^工作/ }).click(); await page.waitForURL(/\/work/);
    await page.getByRole("navigation", { name: "工作分区" }).waitFor();
    assert.equal(await width(page), 284, "工作: 284");
    // The count at the end of 任务 is the drawing's `.end`: 14px at 500 in the narrow numerals (audit 四-14).
    const count = page.locator("[data-section-count=work]");
    await count.waitFor();
    assert.deepEqual(await count.evaluate((element: Element) => { const s = getComputedStyle(element); return [s.fontSize, s.fontWeight, s.fontFamily.split(",")[0]!.replace(/"/g, "")]; }),
      ["14px", "500", "Barlow Semi Condensed"], "任务's count: 14px, 500, narrow numerals");
    assert.equal(await page.locator("#workspace-main").evaluate((element: Element) => Math.round(element.getBoundingClientRect().x)), 68 + 284, "the panel starts after the wider rail");
    assert.deepEqual(await page.locator("[data-project-switch]").evaluate((element: Element) => { const r = element.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.width)]; }), [76, 264], "the switcher fills the wider rail");
    await rail.getByRole("link", { name: /^团队/ }).click(); await page.waitForURL(/\/arrangement/);
    await page.getByRole("navigation", { name: "团队分区" }).waitFor();
    assert.equal(await width(page), 264, "团队: 264");
    await rail.getByRole("button", { name: "收起项目导航" }).click();
    assert.equal(await page.locator("[data-shell=frame]").getAttribute("data-rail"), "hidden");
    assert.equal(await page.locator("#workspace-main").evaluate((element: Element) => Math.round(element.getBoundingClientRect().x)), 68, "collapsed, no rail width is kept");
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
      const tall = await open(390, 600, `${root}/journey`);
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

  // 1b3. A dragged width belongs to its page: dragging 统筹安排's column does not move an agent page's, and 统筹安排 keeps what was dragged.
  {
    const common = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
    const agentPath = `${root}/sessions?session=${encodeURIComponent(common.agentKey("dev"))}`;
    const { page, context } = await open(1440, 900, agentPath);
    const column = () => page.getByRole("complementary", { name: "右栏" });
    const columnWidth = () => column().evaluate((element: Element) => Math.round(element.getBoundingClientRect().width));
    await column().waitFor();
    const agentDefault = await columnWidth();
    assert.equal(agentDefault, 340, "an agent's page declares 340 (AgentE)");
    await page.getByRole("navigation", { name: "团队分区" }).getByRole("link", { name: "统筹安排", exact: true }).click();
    await page.waitForURL(/\/arrangement$/); await page.getByRole("heading", { name: "统筹安排", exact: true }).waitFor(); await column().waitFor();
    const before = await columnWidth();
    assert.equal(before, 300, "统筹安排 declares 300 (TeamE)");
    const handle = await page.getByRole("separator", { name: "调整右栏宽度" }).boundingBox();
    await page.mouse.move(handle.x + 4, handle.y + 200); await page.mouse.down();
    await page.mouse.move(handle.x - 76, handle.y + 200, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(200);
    const dragged = await columnWidth();
    assert.ok(dragged >= before + 70, `the drag widened 统筹安排's column (${before} → ${dragged})`);
    await page.goto(`${fixture.base}${agentPath}`); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await column().waitFor(); await page.waitForTimeout(300);
    assert.equal(await columnWidth(), agentDefault, "the agent's page keeps its own width");
    await page.getByRole("navigation", { name: "团队分区" }).getByRole("link", { name: "统筹安排", exact: true }).click();
    await page.waitForURL(/\/arrangement$/); await column().waitFor(); await page.waitForTimeout(300);
    assert.equal(await columnWidth(), dragged, "统筹安排 comes back at the dragged width");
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
    for (const [width, height, mobile] of [[1440, 900, true], [390, 844, true]] as const) for (const path of [`${root}/overview`, `${root}/arrangement`, agentPath, taskPath]) {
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
    const { page, context, errors } = await open(1440, 900, `${root}/arrangement`, { runtime: "ok", builtAt: "2025-12-31T15:50:00.000Z" });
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
    const { page, context, errors } = await open(1440, 900, `${root}/arrangement`, { runtime: "ok" });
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
    assert.deepEqual(tiles, ["项目设置:blue:sliders:28", "运行与接入:teal:plug:28", "微信连接:green:chats:28", "协作回执:violet:receipt:28", "线上版本:amber:tag:28", "切换项目:idle:swap:28", "退出:rose:sign-out:28"], "every entry has its coloured tile");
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
    const { page, context } = await open(1440, 900, `${root}/arrangement`, { runtime });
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
