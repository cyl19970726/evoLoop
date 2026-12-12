// Built-app regression for the right column across the 1100px line (docs/frontend/layout.md 右栏): the kept "open" is the side-by-side
// column's; below 1100px the column is a drawer that opens only when asked and is never restored on its own. So a window narrowed from a
// wide one with the column open shows the page, not a drawer over it; and a drawer opened at 1024, then widened past 1100 and narrowed
// again, does not come back by itself either. (The 1024 screenshots that show the drawer open are taken with it opened on purpose,
// scripts/frontend/pages.mjs `drawer: true`.) Over the screenshot fixture.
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

test("narrowing the window below 1100 never opens the right column's drawer by itself", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const { tasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
  const page = await context.newPage();
  const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  // A task page gives the right column its content (今天, 目标与里程碑 and 团队 give it none, so the frame draws no column there).
  await page.goto(`${fixture.base}/p/${projectId}/tasks/${tasks.t1.id}`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("complementary", { name: "右栏" }).waitFor({ timeout: 30000 });
  const drawer = page.getByRole("dialog", { name: "右栏" });
  const column = page.getByRole("complementary", { name: "右栏" });
  const resize = async (width: number) => { await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(500); };

  // The column starts open here; the reader closes and opens it once, so the "open" that is kept is the reader's own.
  await column.waitFor();
  await page.getByRole("button", { name: "收起右栏", exact: true }).click();
  await page.getByRole("button", { name: "展开右栏", exact: true }).click();
  await column.waitFor();
  assert.equal(await drawer.count(), 0, "1440: the right column is a column, not a drawer");
  assert.match(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("evoloop:panel-v2:")).map(([, value]) => value).join()), /"open":true/,
    "1440: the open column is kept");
  await resize(1024);
  assert.equal(await drawer.count(), 0, "1440 with the column open, narrowed to 1024: no drawer over the page");
  assert.equal(await page.getByRole("button", { name: "展开右栏", exact: true }).filter({ visible: true }).count(), 1, "1024: 展开右栏 is there to open it");

  await page.getByRole("button", { name: "展开右栏", exact: true }).filter({ visible: true }).first().click();
  await drawer.waitFor();
  await resize(1440);
  assert.equal(await drawer.count(), 0, "widened past 1100: the drawer gives way to the column");
  assert.equal(await column.count(), 1, "1440: the column is back");
  await resize(1024);
  assert.equal(await drawer.count(), 0, "narrowed again: the drawer opened earlier does not come back by itself");
  assert.deepEqual(errors, []);
  await context.close();
});
