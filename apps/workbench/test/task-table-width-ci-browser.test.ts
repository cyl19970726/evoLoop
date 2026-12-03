// Built-app regression for the task table (TaskTable.tsx): the six-column table used to force a 960px minimum
// width, so whenever the available width fell under that (the facts panel open, or the viewport itself narrower)
// the table scrolled sideways inside its own region with no visible hint that it could — the last column's text
// looked clipped mid-character instead. Dropping that minimum outright (an earlier round of this fix) traded one
// defect for another: at the narrowest width the six columns had, percentages alone squeezed 工作类型 to ~30px and
// wrapped its header into two or three lines, and 创建时间/最近进展 overflowed onto the next column, overlapping
// text (accept-579.md's own measurement: 1100 wide, facts panel open, the table's own region only 387px). The
// table now reads its own measured width (not the viewport's — the facts panel open eats differently into
// different pages) and picks one of three tiers: wide (all six columns), medium (创建时间 drops — it's on the task
// page itself too), narrow (the same one-column compact list a phone gets). Every width below asserts the table
// needs no scroll of its own, no cell's content overflows past its own box, no column is narrower than the floor
// this file also checks TaskTable.tsx gives it, and row height stays sane. Needs the built workbench and
// EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_REQUIRED=1 in CI.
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

// The floor this file holds TaskTable.tsx to for each column that can stay in a table tier (narrow/stacked has none).
const MIN_WIDTH: Record<string, number> = { "工作类型": 72, "当前进展": 100, "承接者": 100, "创建时间": 88, "最近进展": 100 };
const MAX_ROW_HEIGHT = 170; // accept-579.md's broken case was 198–218px; every clean case measured 105–160px.
// accept-579.md's re-measurement: dumping every extra pixel into 任务 held every other column on its own floor and
// grew 1440-with-facts-closed from ~106px to 124–125px; row height there specifically must come back down.
const MAX_ROW_HEIGHT_1440_CLOSED = 110;

test("the task table never overflows a column into its neighbour, never drops under its own column floor, and never needs its own scroll — at every width the facts panel can leave it, open or closed", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${fixture.base}/p/${projectId}/work`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  const table = page.locator("[data-task-table]");
  await table.locator("thead th, tbody").first().waitFor();

  /** Drives the facts panel to exactly the state asked for, the way a reader would (展开右栏/收起右栏), not by
   * guessing whatever the viewport change left it at. */
  async function setFacts(open: boolean) {
    for (let i = 0; i < 3; i++) {
      if (open && await page.getByRole("button", { name: "展开右栏" }).count()) { await page.getByRole("button", { name: "展开右栏" }).first().click(); await page.waitForTimeout(200); }
      else if (!open && await page.getByRole("button", { name: "收起右栏" }).count()) { await page.getByRole("button", { name: "收起右栏" }).first().click(); await page.waitForTimeout(200); }
      else break;
    }
    if (open) { await page.getByRole("button", { name: tasks.t1.title, exact: true }).first().click().catch(() => undefined); await page.waitForTimeout(200); }
  }

  async function measure(label: string) {
    await page.waitForTimeout(150); // rails/panel return through React state after the media query or click settles
    const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(pageOverflow <= 1, `${label}: the page itself never scrolls sideways (${pageOverflow}px)`);
    const mode = await table.getAttribute("data-task-table");
    const fits = await table.evaluate(el => el.scrollWidth <= el.clientWidth);
    assert.equal(fits, true, `${label}: the table needs no scroll of its own`);
    if (mode === "stacked") {
      const rowHeights = await table.locator("tbody tr[data-task-row]").evaluateAll(trs => trs.map(tr => tr.getBoundingClientRect().height));
      assert.ok(rowHeights.length > 0, `${label}: the compact list has rows`);
      return { label, mode, headers: [] as string[] };
    }
    const headers = await table.locator("thead th").allInnerTexts();
    const widths = await table.locator("thead th").evaluateAll(ths => ths.map(th => th.getBoundingClientRect().width));
    const headerLines = await table.locator("thead th").evaluateAll(ths => ths.map(th => {
      const range = document.createRange(); range.selectNodeContents(th);
      return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size;
    }));
    for (const [index, header] of headers.entries()) {
      const min = MIN_WIDTH[header];
      if (min) assert.ok(widths[index]! >= min - 1, `${label}: ${header} is ${widths[index]!.toFixed(1)}px, under its ${min}px floor`);
      assert.equal(headerLines[index], 1, `${label}: ${header}'s own header wraps to ${headerLines[index]} lines instead of staying on one`);
    }
    const overflowing = await table.locator("tbody td").evaluateAll(tds => tds.filter(td => td.scrollWidth > td.clientWidth + 1).map(td => td.textContent?.slice(0, 40)));
    assert.deepEqual(overflowing, [], `${label}: no cell's content overflows into the next column`);
    // 最近进展's own text is one of a dozen short fixed phrases (progressKindLabel); wrapped at the wrong width it
    // used to leave just its last character alone on a second line. text-wrap:balance (TaskTable.tsx) fixes it,
    // checked here by literally counting how many characters share the last line's own top position.
    const orphans = await table.locator('[data-progress-cell] > span:first-child').evaluateAll(spans => spans.map(span => {
      const text = span.textContent ?? ""; const node = span.firstChild; if (!node || text.length < 2) return 0;
      const tops: number[] = [];
      for (let i = 0; i < text.length; i++) {
        const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 1);
        tops.push(Math.round(r.getClientRects()[0]?.top ?? -1));
      }
      if (tops[0] === tops[tops.length - 1]) return 0; // one line: nothing wrapped, so no orphan to check
      const lastTop = tops[tops.length - 1];
      let count = 0; for (let i = tops.length - 1; i >= 0 && tops[i] === lastTop; i--) count++;
      return count;
    }));
    for (const [index, count] of orphans.entries()) assert.ok(count !== 1, `${label}: 最近进展 row ${index} wraps to a single orphan character on its last line`);
    const rowHeights = await table.locator("tbody tr[data-task-row]").evaluateAll(trs => trs.map(tr => tr.getBoundingClientRect().height));
    const rowCap = label === "1440, facts closed" ? MAX_ROW_HEIGHT_1440_CLOSED : MAX_ROW_HEIGHT;
    for (const height of rowHeights) assert.ok(height <= rowCap, `${label}: a row is ${height.toFixed(1)}px, over the ${rowCap}px cap`);
    return { label, mode, headers };
  }

  const wideHeaders = ["任务", "工作类型", "当前进展", "承接者", "创建时间", "最近进展"];
  const mediumHeaders = ["任务", "工作类型", "当前进展", "承接者", "最近进展"];

  await setFacts(false);
  assert.deepEqual((await measure("1440, facts closed")).headers, wideHeaders);
  await setFacts(true);
  assert.deepEqual((await measure("1440, facts open")).headers, wideHeaders, "1440 with facts open still leaves the table ~720px (accept-579.md), comfortably inside the wide tier");

  await page.setViewportSize({ width: 1280, height: 900 });
  await setFacts(true);
  assert.deepEqual((await measure("1280, facts open")).headers, mediumHeaders);

  await page.setViewportSize({ width: 1100, height: 900 });
  await setFacts(true);
  assert.equal((await measure("1100, facts open")).mode, "stacked", "1100 with facts open is accept-579.md's own worst case (387px) — only the compact list reads cleanly there");
  await setFacts(false);
  assert.deepEqual((await measure("1100, facts closed")).headers, wideHeaders, "1100 with facts closed is ~640px (accept-579.md), already comfortably inside the wide tier");

  await page.setViewportSize({ width: 1024, height: 900 });
  await page.waitForTimeout(150);
  assert.deepEqual((await measure("1024")).headers, wideHeaders, "1024 never has an inline facts panel (it opens as a drawer), so the table keeps all six columns");

  // 列设置's own added columns do not move the tier itself (checking one must not force medium or wide into
  // narrow mid-interaction, hiding 列设置 under the reader's own click — accept-579.md read this straight from
  // the code, not measured) — but they can still outgrow the tier's own floors. The table then overflows its own
  // region, every column still at or above its floor, with a visible hint standing in for the missing scrollbar
  // a reader might not notice (the same pattern 过程文档's own table uses).
  await page.setViewportSize({ width: 1280, height: 900 });
  await setFacts(true);
  await page.locator("summary", { hasText: "列设置" }).click();
  await page.getByRole("checkbox", { name: "负责职责" }).check();
  await page.waitForTimeout(250);
  const widenedMode = await table.getAttribute("data-task-table");
  assert.equal(widenedMode, "medium", "adding one 列设置 column at the same container must not force a narrower tier");
  const hint = page.getByText("这张表比这时的宽度宽，左右滑动可以看到全部列。");
  assert.equal(await hint.isVisible(), true, "the hint says what the missing scrollbar cannot");
  const widenedPageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(widenedPageOverflow <= 1, `the overflow stays inside the table's own region, not the page (${widenedPageOverflow}px)`);
  const widenedScroll = await table.evaluate(el => [el.scrollWidth, el.clientWidth]);
  assert.ok(widenedScroll[0]! > widenedScroll[1]!, "the table itself does need a slide now");
  const widenedWidths = await table.locator("thead th").evaluateAll(ths => ths.map(th => Math.round(th.getBoundingClientRect().width)));
  const widenedHeaders = await table.locator("thead th").allInnerTexts();
  assert.deepEqual(widenedHeaders, [...mediumHeaders, "负责职责"]);
  for (const [index, header] of widenedHeaders.entries()) {
    const min = MIN_WIDTH[header] ?? 104; // 负责职责 shares the optional columns' own 104px floor
    assert.ok(widenedWidths[index]! >= min, `${header} is ${widenedWidths[index]}px, under its ${min}px floor even while overflowing`);
  }
  await page.getByRole("checkbox", { name: "负责职责" }).uncheck();
  await page.waitForTimeout(250);
  assert.equal(await hint.isVisible().catch(() => false), false, "the hint goes once the extra column does");

  // 任务视图's own 列表/表格 choice only exists on a phone (<760px). Choosing 表格 there is the reader's own word,
  // not the container's: even at 390px — nowhere near the six columns' own floors — it must get all six, each at
  // its floor, with the same overflow-and-slide-hint 列设置's own extra columns can already reach, not silently
  // back to the compact list (accept-579.md's follow-up; moved here from shell-browser.test.ts so CI runs it).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const views = page.getByRole("main").getByRole("navigation", { name: "任务视图" });
  assert.equal(await table.getAttribute("data-task-table"), "stacked", "a phone defaults to the compact list");
  await views.getByRole("link", { name: "表格" }).click();
  await table.waitFor();
  assert.equal(await table.getAttribute("data-task-table"), "wide", "表格 chosen on a phone still gets all six columns");
  assert.deepEqual(await table.getByRole("columnheader").allInnerTexts(), wideHeaders);
  const phoneHint = page.getByText("这张表比这时的宽度宽，左右滑动可以看到全部列。");
  await phoneHint.waitFor();
  assert.ok(await table.evaluate(el => el.scrollWidth > el.clientWidth), "the table needs its own slide at 390px");
  const phonePageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(phonePageOverflow <= 1, `the overflow stays inside the table's own region, not the page (${phonePageOverflow}px)`);
  await table.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  const lastPhoneColumn = table.getByRole("columnheader", { name: "最近进展" });
  assert.ok(await lastPhoneColumn.evaluate((el, box) => { const r = el.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; },
    await table.evaluate(el => el.getBoundingClientRect())), "the last column is reachable by sliding the table, not cut off");
  await views.getByRole("link", { name: "列表" }).click();
  assert.equal(await table.getAttribute("data-task-table"), "stacked");
  assert.equal(await phoneHint.isVisible().catch(() => false), false, "the hint goes with the table");

  assert.deepEqual(errors, []);
});
