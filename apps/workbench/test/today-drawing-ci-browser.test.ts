// Built-app regression (CI: build the workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE): 今天 measured against the design canvas "方向 E"
// (TodayE at 1440, MobileE at 390; docs/frontend/pages/overview.md). The values asserted here are the drawing's: the page's margins and its 920px
// column at the left, the title line with only the day and 重新读取, the brief rows' size, the rows of 等你处理的 (15px titles over the kind alone, 详情
// only on hover or focus on a wide screen), the 里程碑 table (13px goal line without icons, the inverted 当前 tag, 15px names, 16px counts) and, on the
// phone, a card without a title line, the table's goal and outside link after its rows, and 结果是否有效 after the table. What the drawing does not have
// is kept under what it draws: 最新复盘 and the reading time at the foot of the page, the to-do link under the list, the unregistered Tasks under the rows.
// Everything is the screenshot fixture (scripts/frontend/fixture/) at its fixed clock, in the default dark theme.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
// Playwright is not a dependency (it is loaded from the module path above), so its pages and locators go untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browserless = any;

test("今天 follows the drawing at 1440 and 390, and keeps what the drawing has not under what it draws", { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench" }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { NOW, projectId, token, agents } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());

  async function open(width: number, height: number, first = "overview", touch = false, prepare?: (page: Browserless) => Promise<void>) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce", hasTouch: touch });
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await prepare?.(page);
    await page.goto(`${fixture.base}/p/${projectId}/${first}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    // 今天's 调度动态 (folded in 组织自己在处理) reads /work-board when the page opens; a caller that counts its reads waits for this first one.
    let boardRead: Promise<unknown> = Promise.resolve();
    if (first !== "overview") {
      // A page visited first stays behind 今天 (pages are kept, not unmounted); 今天 is then opened from the outer rail.
      await page.locator("[data-page-key]:not([hidden])").first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(1500);
      boardRead = page.waitForResponse((response: Browserless) => /\/work-board(\?|$)/.test(response.url()), { timeout: 20000 });
      await page.locator("[data-shell=rail] a:has([data-space-icon=today])").click();
    }
    await page.locator("[data-brief-outline] [data-brief-row]").first().waitFor({ timeout: 15000 });
    await page.locator("[data-overview-stages] [data-milestone-row]").first().waitFor({ timeout: 15000 });
    await page.locator("[data-today-block=waiting][data-waiting-settled=true]").waitFor({ timeout: 15000 });
    await page.mouse.move(0, 0); await page.waitForTimeout(300);
    return { page, errors, close: () => context.close(), boardRead };
  }
  const style = (locator: Browserless, ...names: string[]) => locator.evaluate((node: Element, keys: string[]) => {
    const s = getComputedStyle(node); const box = node.getBoundingClientRect();
    return { ...Object.fromEntries(keys.map(key => [key, s.getPropertyValue(key)])), x: box.x, y: box.y, width: box.width, height: box.height, bottom: box.bottom };
  }, names);
  const order = (page: Browserless) => page.evaluate(`[...document.querySelectorAll("[data-today-block], [data-overview-stages]")].map(node => node.getAttribute("data-today-block") ?? "stages")`) as Promise<string[]>;

  // ---- 1440: TodayE ----
  {
    const { page, errors, close } = await open(1440, 1360);
    const content = await style(page.locator(".project-overview"));
    const main = await style(page.locator("main").first());
    const column = await style(page.locator("[data-today-block=brief]"));
    assert.equal(Math.round(column.x - main.x), 1 + 44, "44px from the work panel's left line, as drawn, and not centred");
    assert.equal(Math.round(column.x - content.x), 44);
    assert.ok(Math.abs(content.width - (920 + 88)) <= 1, `the column is at most 920px wide (${content.width - 88})`);
    // The title line: 今天, the date, the weekday in 13px, and 重新读取 as the drawing's .btn (38px, 600). Nothing else.
    const header = page.locator(".project-overview > header");
    assert.equal((await style(header.locator(":scope > div > span").last(), "font-size")) ["font-size"], "13px");
    // 重新读取 is the shared button at its default size, which is the drawing's page-head button (.btn): 38px, 14px type in 600, 14px to the sides.
    const reread = await style(page.locator("[data-today-reread]"), "font-weight", "font-size", "box-shadow", "padding-left");
    assert.deepEqual([reread.height, reread["font-size"], reread["font-weight"], reread["padding-left"]], [38, "14px", "600", "14px"]);
    assert.match(reread["box-shadow"], /inset/, "the button's top light (the drawing's .btn)");
    // Cards: the brief and the milestone card keep 16px corners and take the top light; 当前工作 (not drawn) is a card as the other pages draw theirs.
    for (const [selector, radius] of [["[data-brief-outline]", "16px"], ["[data-overview-stages]", "16px"], [".overview-current-work", "14px"]] as const) {
      const card = await style(page.locator(selector).first(), "border-top-left-radius", "box-shadow");
      assert.equal(card["border-top-left-radius"], radius, selector);
      assert.match(card["box-shadow"], /inset/, `${selector} has the top light`);
    }
    // The inner rail of 今天: the group title as the drawing's .cap (10px above and at the sides), the rows 10px in from their sides.
    const rail = page.locator("[data-today-rail]");
    assert.equal((await style(rail.locator("p").first(), "padding"))["padding"], "10px 10px 2px");
    assert.equal((await style(rail.locator("a").first(), "padding-left"))["padding-left"], "10px");
    assert.equal((await style(rail.locator("a").first())).height, 38);
    // ... and 8px apart, the title included (TodayE: the title at 130, the rows at 169, 215, 261).
    const railTops = await rail.locator("a").evaluateAll((links: Element[]) => links.map(link => Math.round(link.getBoundingClientRect().top)));
    const titleTop = (await style(rail.locator("p").first())).y;
    assert.equal(railTops[0]! - Math.round(titleTop), 31 + 8, "8px under the 31px title");
    for (let index = 1; index < railTops.length; index++) assert.equal(railTops[index]! - railTops[index - 1]!, 38 + 8, "rows 8px apart");
    assert.equal(await header.locator("[data-overview-latest-review]").count(), 0, "最新复盘 is not on the title line");
    assert.doesNotMatch(await header.innerText(), /观察于/);
    // ... it is at the foot of the page with when the page was read; the phone's own 重新读取 there is hidden.
    const footer = page.locator("[data-today-footer]");
    assert.match(await footer.innerText(), /观察于[\s\S]*最新复盘/);
    assert.equal(await footer.locator("[data-today-reread-phone]").isVisible(), false);
    // 今日简报: the title line has 读全文 (13px) and no 写于, which is the link's title. Each row is one line of reading, 16px regular, 60px high.
    const brief = page.locator("[data-today-block=brief]");
    assert.equal((await style(brief.locator("[data-brief-full]"), "font-size"))["font-size"], "13px");
    assert.match(await brief.locator("[data-brief-full]").getAttribute("title") ?? "", /^写于 /);
    assert.doesNotMatch(await brief.innerText(), /写于/);
    for (const row of await brief.locator("[data-brief-row]").all()) {
      const box = await style(row); const text = await style(row.locator("[data-brief-text]"), "font-size", "font-weight");
      assert.ok(box.height >= 60 && box.height < 72, `a brief row is 60px high (${box.height})`);
      assert.deepEqual([text["font-size"], text["font-weight"]], ["16px", "400"]);
    }
    // 等你处理的: the count 15px; each row 56px or more, its title 15px over the kind alone; who or when 12px at the end; 详情 shows on hover only.
    const waiting = page.locator("[data-today-block=waiting]");
    assert.equal((await style(waiting.locator("[data-waiting-count]"), "font-size"))["font-size"], "15px");
    const first = waiting.locator("[data-waiting-row]").first();
    assert.equal((await style(first.locator("[data-waiting-title]"), "font-size"))["font-size"], "15px");
    assert.equal((await first.locator("[data-waiting-caption]").innerText()).trim(), "依据变化", "the line under the title is the kind alone; what is asked is in 详情");
    const rowBox = await style(first.locator(":scope > div"), "border-top-left-radius");
    assert.ok(rowBox.height >= 56);
    assert.equal(rowBox["border-top-left-radius"], "12px", "the row's hover ground has the drawing's 12px corners");
    assert.equal((await style(first.locator("[data-tone]").first(), "border-top-left-radius"))["border-top-left-radius"], "11px", "a 36px tile has 11px corners");
    assert.equal((await style(first.locator("[data-waiting-meta] time"), "font-size"))["font-size"], "12px");
    const toggle = first.locator("[data-waiting-detail-toggle]");
    assert.equal((await style(toggle, "opacity")).opacity, "0", "详情 is not shown at rest");
    // Keyboard: Tab from the row's link reaches 详情, which shows while it has the focus.
    await first.locator("[data-waiting-link]").focus();
    await page.keyboard.press("Tab"); await page.waitForTimeout(250);
    assert.equal(await toggle.evaluate((node: Element) => node === document.activeElement && node.matches(":focus-visible")), true, "Tab reaches 详情");
    assert.equal((await style(toggle, "opacity")).opacity, "1", "keyboard focus shows 详情");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); await page.waitForTimeout(250);
    assert.equal((await style(toggle, "opacity")).opacity, "0");
    await first.locator("[data-waiting-link]").hover(); await page.waitForTimeout(250);
    assert.equal((await style(toggle, "opacity")).opacity, "1", "hovering the row shows 详情");
    await toggle.click();
    assert.match(await first.locator("[data-waiting-note]").innerText(), /依据有新版/, "the sentence of what is asked opens with 详情");
    await page.mouse.move(0, 0); await page.waitForTimeout(250);
    assert.equal((await style(toggle, "opacity")).opacity, "1", "an open 详情 keeps its button");
    // The to-do link sits under the list, not on its title line.
    assert.ok((await style(waiting.locator("[data-waiting-todo]"))).y > (await style(waiting.locator("[data-waiting-list]"))).bottom);
    assert.match(await waiting.locator("[data-waiting-todo-line]").innerText(), /待办任务另在任务表格的待办里/);
    // 里程碑: the card's 18px top, the goal line 13px without an icon, 15 项任务不属于里程碑 13px; rows as the drawing's .ms-row.
    const board = page.locator("[data-overview-stages]");
    assert.equal((await style(board, "padding-top"))["padding-top"], "18px");
    const goal = board.locator("[data-milestone-goal] > summary");
    assert.equal((await style(goal, "font-size"))["font-size"], "13px");
    assert.equal(await goal.locator("svg").count(), 0, "no icon before or after the goal");
    assert.equal((await style(board.locator("[data-outside-link]"), "font-size"))["font-size"], "13px");
    const current = board.locator("[data-current=true]");
    const tag = await style(current.locator("[data-current-mark]"), "border-top-left-radius", "font-size", "font-weight", "background-color", "color");
    assert.deepEqual([tag["border-top-left-radius"], tag["font-size"], tag["font-weight"]], ["6px", "12px", "600"]);
    const name = await style(current.locator("[data-milestone-link]"), "font-size", "font-weight");
    assert.deepEqual([name["font-size"], name["font-weight"]], ["15px", "400"], "the current name is not heavier on a wide screen");
    const date = await style(current.locator("span[title]").first());
    assert.ok(Math.abs(date.width - 62) <= 1, `the date column is 62px (${date.width})`);
    assert.equal((await style(current.locator(":scope > div"), "border-top-left-radius"))["border-top-left-radius"], "12px");
    const count = await style(current.locator("[data-milestone-count]"), "font-size", "font-weight");
    assert.deepEqual([count["font-size"], count["font-weight"]], ["16px", "500"]);
    const body = await page.evaluate(() => getComputedStyle(document.body).color);
    assert.equal((await style(board.locator("[data-nobody] [data-milestone-count]").first(), "color")).color, body, "0 项 of the row nobody works towards is the text colour on a wide screen");
    const rowsBox = await style(board.locator("ul[aria-label=里程碑]"));
    const rowsBottom = rowsBox.bottom;
    assert.ok((await style(board.locator("[data-unowned]"))).y >= rowsBottom, "the unregistered Tasks are said under the rows");
    const axisBottom = (await style(board.locator("[data-milestone-axis] [data-figure=time-axis]").filter({ visible: true }).first())).bottom;
    assert.ok(Math.abs(rowsBox.y - axisBottom - 3) <= 1, `the rows start 3px under the axis, as drawn (${rowsBox.y - axisBottom})`);
    const fold = await style(board.locator("[data-folded-toggle]"), "font-weight", "font-size");
    assert.deepEqual([fold["font-weight"], fold["font-size"]], ["400", "13px"]);
    assert.equal((await style(board.locator("[data-folded-toggle] svg"))).width, 16);
    assert.equal(await board.locator("[data-nobody]").first().getByText("没人在推").filter({ visible: true }).count(), 1, "没人在推 is said once at 1440 (the chip)");
    assert.deepEqual(await order(page), ["brief", "waiting", "outcome", "stages"]);
    // A brief read in the center starts at the same left edge as 今天.
    const briefLeft = (await style(page.locator("[data-today-block=brief]"))).x;
    await page.locator("[data-today-block=brief] [data-brief-full]").click();
    await page.locator("[data-brief-reader] h1").waitFor({ timeout: 15000 });
    assert.equal(Math.round((await style(page.locator("[data-brief-reader] h1"))).x), Math.round(briefLeft), "the brief and 今天 share their left edge");
    assert.deepEqual(errors, []);
    await close();
  }

  // ---- narrow cards on a wide screen (1280 with the right column open, 800): the rows keep the tag and the icon, and each name keeps room ----
  // (840: the card is just wide enough for the bar, which is where the name's own minimum has to hold the bar back; 1280 with the column open and 800:
  // the bar is not drawn; 1100 with the column open: the narrowest, the days under the name.)
  for (const [width, panel] of [[1280, true], [800, false], [840, false], [1100, true]] as const) {
    const { page, errors, close } = await open(width, 900);
    if (panel) {
      await page.getByRole("button", { name: "展开右栏" }).click();
      await page.getByRole("complementary", { name: "右栏" }).waitFor();
      await page.waitForTimeout(300);
    }
    const board = page.locator("[data-overview-stages]");
    const current = board.locator("[data-current=true]");
    assert.equal(await current.locator("[data-current-mark]").isVisible(), true, `the 当前 tag stays at ${width} however narrow the card`);
    assert.equal(await current.locator("[role=img]").first().isVisible(), true, "and so does the status icon");
    assert.equal((await style(current.locator("[data-milestone-count]"), "font-size"))["font-size"], "16px");
    // Every name of the table (none skipped for being drawn 0 wide) is whole, or has at least six characters' room (90px at 15px), and says itself
    // whole on hover.
    const links = await board.locator("ul[aria-label=里程碑] [data-milestone-link]").all();
    assert.ok(links.length >= 3);
    for (const link of links) {
      const room = await link.evaluate((node: HTMLElement) => ({ width: node.getBoundingClientRect().width, whole: node.scrollWidth <= node.clientWidth + 1, text: node.textContent, title: node.title }));
      assert.ok(room.width > 0 && (room.whole || room.width >= 90), `the name ${room.text} has room at ${width} (${Math.round(room.width)}px)`);
      assert.equal(room.title, room.text, "the whole name is its title");
    }
    assert.equal(await current.locator("[data-milestone-link]").evaluate((node: HTMLElement) => node.scrollWidth <= node.clientWidth + 1), true, `the six characters of the current name are whole at ${width}`);
    // 没人在推 is said at every width: the chip beside the bar where the bar is drawn, else the amber line under the name and an amber count.
    const nobody = board.locator("[data-nobody]").first();
    assert.equal(await nobody.getByText("没人在推").filter({ visible: true }).count(), 1, `没人在推 is said once at ${width}: the chip or the line under the name, never both`);
    const chip = await nobody.locator("[data-nobody-chip]").isVisible();
    const body = await page.evaluate(() => getComputedStyle(document.body).color);
    const countColor = (await style(nobody.locator("[data-milestone-count]"), "color")).color;
    assert.equal(countColor === body, chip, `at ${width} the count is ${chip ? "the text colour beside the chip" : "amber without the chip"}`);
    assert.deepEqual(errors, []);
    await close();
  }

  // ---- a touch screen at 1024: 详情 always shows ----
  {
    const { page, errors, close } = await open(1024, 900, "overview", true);
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "the context is a touch screen");
    const toggles = page.locator("[data-today-block=waiting] [data-waiting-detail-toggle]");
    assert.ok(await toggles.count() > 0);
    assert.deepEqual([...new Set(await toggles.evaluateAll((nodes: Element[]) => nodes.map(node => getComputedStyle(node).opacity)))], ["1"], "详情 shows without hover on a touch screen");
    assert.deepEqual(errors, []);
    await close();
  }

  // ---- 重新读取 rereads what 今天 shows, not the pages kept behind it ----
  {
    // The 调度动态 is answered here with a board and one event whose title is the version of the answer: the click must bring the second one onto the
    // page (the fixture's own board does not pass the page's shape check, and a read that keeps retrying would take the click into its next attempt).
    let boardVersion = "第一版";
    // The runtime holds (they poll every 30 s on their own) answer none at first and one after the page is open: the click must bring it onto the list.
    let held = false;
    const hold = { projectId, id: "b0000001-0000-4000-8000-000000000001", provider: "claude", state: "held", category: "quota_exhausted", causeSessionId: null, causeMessageId: null,
      reason: "额度", version: 1, openedAt: new Date(NOW - 3_600_000).toISOString(), releasedAt: null, releasedBy: null, releaseReason: null, releaseSummary: null,
      impact: [{ sessionId: agents.dev.sessionId, gatePhase: null, blockedByQuotaFailure: true, queuedMessages: 1 }], queuedMessages: 1 };
    const { page, errors, close, boardRead } = await open(1440, 900, "documents", false, async (target: Browserless) => {
      await target.route(/\/runtime\/provider-holds(\?|$)/, (route: Browserless) => route.fulfill({ json: { observedAtUtc: new Date(NOW).toISOString(), items: held ? [hold] : [] } }));
      await target.route(/\/work-board(\?|$)/, (route: Browserless) => route.fulfill({ json: { sessions: [], readyNotQueued: [], awaitingLeader: [], eventSeq: 1, graph: { counts: {} } } }));
      await target.route(/\/work-board\/events/, (route: Browserless) => route.fulfill({ json: { items: [{ seq: 1, kind: "fixture_event", at: "2026-11-10T02:00:00.000Z",
        subject: { title: `调度事件${boardVersion}` } }], cursor: 1, head: 1 } }));
    });
    await boardRead;   // the page's own first read of the 调度动态, before the requests are counted
    const glance = page.locator("[data-overview-block=organisation]").getByRole("region", { name: "调度动态", includeHidden: true });
    await page.waitForFunction(() => /调度事件第一版/.test(document.querySelector("[data-overview-block=organisation]")?.textContent ?? ""), null, { timeout: 15000 });
    boardVersion = "第二版";
    assert.equal(await page.locator("[data-today-block=waiting] [data-waiting-row=runtime]").count(), 0, "no hold before the click");
    held = true;
    await page.waitForTimeout(500);
    const seen: string[] = [];
    page.on("request", (request: Browserless) => seen.push(request.url()));
    const reread = page.waitForResponse((response: Browserless) => response.url().includes("/documents?") && response.url().includes("kind=brief"), { timeout: 15000 });
    await page.locator("[data-today-reread]").click();
    await reread;
    await page.waitForTimeout(1500);
    assert.ok(seen.some(url => url.includes("/documents?") && url.includes("kind=brief")), "the briefs are read again");
    assert.ok(seen.some(url => /work-management\/index\?view=tasks.*includeClosed=true/.test(url)), "the page's own reads run again");
    assert.equal(seen.filter(url => /\/work-board(\?|$)/.test(url)).length >= 1, true, "the 调度动态 folded in 组织自己在处理 is read again by the click (its own poll is every 30 s)");
    await page.waitForFunction(() => /调度事件第二版/.test(document.querySelector("[data-overview-block=organisation]")?.textContent ?? ""), null, { timeout: 10000 })
      .catch(async () => assert.fail(`the 调度动态 shows what the reread brought: ${await glance.textContent()}`));
    await page.locator("[data-today-block=waiting] [data-waiting-row=runtime]").waitFor({ timeout: 8000 })
      .catch(() => assert.fail("the runtime holds are read again by the click: the new hold is on the list (their own poll is every 30 s)"));
    const documentList = seen.filter(url => url.includes("work-management/index?view=documents") || (/\/documents\?/.test(url) && !new URL(url).searchParams.get("kind")));
    assert.deepEqual(documentList, [], "the document list kept behind 今天 is not read again");
    assert.deepEqual(errors, []);
    await close();
  }

  // ---- 390: MobileE ----
  {
    const { page, errors, close } = await open(390, 844);
    assert.equal(Math.round((await style(page.locator(".project-overview"))).x), 0);
    assert.equal(Math.round((await style(page.locator("[data-today-block=brief]"))).x), 16, "16px to the sides");
    // The top bar carries the day: the page's own title line is for a screen reader only, and 重新读取 is at the foot of the page.
    assert.ok((await style(page.locator(".project-overview > header"))).width <= 1);
    assert.equal(await page.locator("[data-today-reread]").isVisible(), false);
    assert.equal(await page.locator("[data-today-footer] [data-today-reread-phone]").isVisible(), true);
    assert.equal((await style(page.locator("[data-today-reread-phone]"))).height, 38, "the shared default size, as tall as the page's other buttons");
    assert.equal(await page.locator("[data-today-footer] [data-overview-latest-review]").isVisible(), true);
    // The brief card has no title line; its rows are 15px and 64px high; 读全文 is the card's last line.
    const brief = page.locator("[data-today-block=brief]");
    assert.ok((await style(brief.locator("h2"))).width <= 1, "the title is for a screen reader");
    assert.equal(await brief.locator("[data-brief-full]").isVisible(), false);
    assert.equal(await brief.locator("[data-brief-outline] [data-brief-full-phone]").isVisible(), true);
    for (const row of await brief.locator("[data-brief-row]").all()) {
      assert.ok((await style(row)).height >= 64);
      assert.equal((await style(row.locator("[data-brief-text]"), "font-size"))["font-size"], "15px");
    }
    // 等你处理的: the title 14px, then the rows; 详情 always shows on a phone; 完整清单只在这里 moves under the list.
    const waiting = page.locator("[data-today-block=waiting]");
    assert.equal((await style(waiting.locator("h2"), "font-size"))["font-size"], "14px");
    assert.equal((await style(waiting.locator("[data-waiting-detail-toggle]").first(), "opacity")).opacity, "1");
    assert.match(await waiting.locator("[data-waiting-todo-line]").innerText(), /^完整清单只在这里。/);
    // 详情 on a phone: who or when, and the whole title only where the row cut it.
    const phoneRow = waiting.locator("[data-waiting-row]").first();
    await phoneRow.locator("[data-waiting-detail-toggle]").click();
    const titleCut = await phoneRow.locator("[data-waiting-title]").evaluate((node: Element) => node.scrollWidth > node.clientWidth + 1);
    assert.equal(await phoneRow.locator("[data-waiting-whole-title]").count(), titleCut ? 1 : 0, "the title is said again only when it was cut");
    // ... and that is measured again when the width changes while 详情 is open (a phone turned on its side, or back).
    const usageRow = waiting.locator("[data-waiting-row=usage]").first();
    await usageRow.locator("[data-waiting-detail-toggle]").click();
    const cutNow = () => usageRow.locator("[data-waiting-title]").evaluate((node: Element) => node.scrollWidth > node.clientWidth + 1);
    assert.deepEqual([await cutNow(), await usageRow.locator("[data-waiting-whole-title]").count()], [false, 0], "at 390 the title fits and is not said again");
    await page.setViewportSize({ width: 260, height: 844 }); await page.waitForTimeout(300);
    assert.deepEqual([await cutNow(), await usageRow.locator("[data-waiting-whole-title]").count()], [true, 1], "narrower, the title is cut and 详情 says it whole");
    await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300);
    assert.equal(await usageRow.locator("[data-waiting-whole-title]").count(), 0, "wider again, it is not repeated");
    // 里程碑: only the title above the axis; rows as the drawing's .ms (no tag, no status icon, 当前 leads the line under the name, the count 15px);
    // the goal and the Tasks outside every milestone come after the rows.
    const board = page.locator("[data-overview-stages]");
    assert.equal((await style(board.locator("h2"), "font-size"))["font-size"], "14px");
    const current = board.locator("[data-current=true]");
    assert.equal(await current.locator("[data-current-mark]").isVisible(), false);
    assert.match(await current.innerText(), /当前，还有 \d+ 天/);
    assert.equal((await style(current.locator("[data-milestone-link]"), "font-weight"))["font-weight"], "600", "the current name is the heavier one on the phone");
    // Rows as MobileE's .ms: 48px (49 with the line between), set to the column's edges like the rows of 等你处理的.
    for (const row of await board.locator("[data-milestone-row]").filter({ visible: true }).all()) {
      const box = await style(row);
      assert.deepEqual([Math.round(box.x), Math.round(box.width)], [16, 358], "a row and its line stay inside the 16px margins");
      assert.equal(Math.round((await style(row.locator(":scope > div"))).height), 48);
    }
    const phoneDate = await style(current.locator("span[title]").first(), "font-size");
    assert.deepEqual([phoneDate["font-size"], Math.round(phoneDate.width)], ["18px", 46], "the phone's date: 18px in a 46px column");
    const count = await style(current.locator("[data-milestone-count]"), "font-size", "font-weight");
    assert.deepEqual([count["font-size"], count["font-weight"]], ["15px", "400"]);
    const body = await page.evaluate(() => getComputedStyle(document.body).color);
    assert.notEqual((await style(board.locator("[data-nobody] [data-milestone-count]").first(), "color")).color, body, "0 项 of the row nobody works towards is amber on the phone");
    assert.equal(await board.locator("[data-nobody]").first().getByText("没人在推").filter({ visible: true }).count(), 1, "没人在推 is said once on the phone");
    const rowsBottom = (await style(board.locator("ul[aria-label=里程碑]"))).bottom;
    assert.ok((await style(board.locator("[data-milestone-goal]"))).y >= rowsBottom, "the goal line comes after the rows");
    assert.ok((await style(board.locator("[data-outside-link]"))).y >= rowsBottom);
    // 结果是否有效 comes after the table, in the document as on the screen.
    assert.deepEqual(await order(page), ["brief", "waiting", "stages", "outcome"]);
    assert.deepEqual(errors, []);
    await close();
  }
});
