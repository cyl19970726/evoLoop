// Built-app regression for the documents list (DocumentTable.tsx): its table has a 720px minimum width, so below
// that a reader has to slide it sideways to see 版本/最近变化 — but the hint saying so used to key off the
// viewport's own width (`max-[720px]:block`), not the table's region, which can be narrower than 720px well before
// the viewport is (the left rail, at 1100 and 760, leaves the region 681px and 625px respectively — both already
// clipping the last column — with no hint on screen). A `@container` query now ties the hint to the region's own
// width instead, so it shows exactly when the region cannot fit the table, never when it can. Needs the built
// workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_REQUIRED=1 in CI.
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

test("the documents table's sideways-scroll hint shows exactly when its own region cannot fit the table, at 1440, 1100, 760 and 390 (表格 chosen there) — not by the viewport's own width", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];

  for (const width of [1440, 1100, 760, 390]) {
    const page = await (await browser.newContext({ viewport: { width, height: 900 }, locale: "zh-CN" })).newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${fixture.base}/p/${projectId}/documents`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("button", { name: "按时间查看" }).click();
    // Below 760 the table itself is now a reader's own choice (documentNarrowLayout.ts), not the default — ask for it,
    // same as a narrow reader choosing 表格 over the compact list this test is not about.
    if (width < 760) await page.getByRole("tablist", { name: "文档视图" }).getByRole("tab", { name: "表格" }).click();
    const region = page.getByRole("region", { name: "过程文档表格，可横向查看" });
    await region.locator("tbody tr").first().waitFor();
    const { clientWidth, scrollWidth } = await region.evaluate(el => ({ clientWidth: el.clientWidth, scrollWidth: el.scrollWidth }));
    const needsScroll = scrollWidth > clientWidth;
    const hint = page.getByText("左右滑动可以看到版本与最近变化两列");
    const hintVisible = await hint.isVisible().catch(() => false);
    assert.equal(hintVisible, needsScroll,
      `${width} (region ${clientWidth}px, table ${scrollWidth}px): the hint shows iff the region cannot fit the table on its own`);
    await page.close();
  }
  assert.deepEqual(errors, []);
});
