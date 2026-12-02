// Built-app regression for the task table (TaskTable.tsx): the six-column table used to force a 960px minimum
// width, so whenever the available width fell under that (the facts panel open at 1440, or the viewport itself
// narrower) the table scrolled sideways inside its own region with no visible hint that it could — the last
// column's text looked clipped mid-glyph instead. The table has no hard minimum any more; its columns are
// percentage-based and the cell text wraps, so it fits without its own scroll at every width the six-column view
// can appear at (it only turns into the one-column phone list below 760px). Needs the built workbench and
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

test("the task table fits beside the facts panel at 1440, and beside the rails at 1280 and 1100, without its own horizontal scroll", { skip }, async t => {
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
  await table.locator("thead th").first().waitFor();
  const fits = () => table.evaluate(el => el.scrollWidth <= el.clientWidth);
  const headerText = () => table.locator("thead th").allInnerTexts();

  // 1440, facts panel open beside the table (the common case the truncation was seen in).
  await page.getByRole("button", { name: tasks.t1.title, exact: true }).first().click();
  await page.getByRole("complementary", { name: "右栏" }).locator(`[data-task-facts="${tasks.t1.id}"]`).waitFor();
  assert.equal(await fits(), true, "1440 with the facts panel open: the table needs no scroll of its own");
  assert.deepEqual(await headerText(), ["任务", "工作类型", "当前进展", "承接者", "创建时间", "最近进展"], "every header reads in full, not cut off mid-character");

  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150); // the rails/panel return through React state after the media query changes
    assert.equal(await fits(), true, `${width}: the table needs no scroll of its own`);
    assert.deepEqual(await headerText(), ["任务", "工作类型", "当前进展", "承接者", "创建时间", "最近进展"], `${width}: every header reads in full`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `${width}: the page itself never scrolls sideways (overflow ${overflow}px)`);
  }
  assert.deepEqual(errors, []);
});
