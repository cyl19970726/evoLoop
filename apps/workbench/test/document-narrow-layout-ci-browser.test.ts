// Built-app regression for the documents list below 760px (DocumentIndex.tsx, DocumentTable.tsx,
// documentNarrowLayout.ts): a phone used to get the same six-column table as desktop, needing a sideways slide for
// every row just to pick one — the one thing a phone screen needs is picking a document, the same problem 任务表格
// already solved with its own 列表/表格 choice. A phone now defaults to a one-column compact list (title, kind,
// 版本 status, 最近变化 — what accept-a2-4.md calls "读的人最需要的"); 表格 is the reader's own choice, kept across a
// reload in this tab (sessionStorage, not a list condition). At 760px and above the table stays the only view, no
// switch shown. Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_REQUIRED=1 in CI.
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

test("documents: a phone defaults to the compact list, 表格 is the reader's own choice and it is kept across a reload", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { docs } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  const login = async page => { await page.goto(`${fixture.base}/p/${projectId}/documents`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click(); await page.getByRole("button", { name: "按时间查看" }).click(); };
  let page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await login(page);

  // Default: the compact list, one column, no scroll of its own, the four facts named above (not 用途与关联任务).
  const compact = page.getByRole("region", { name: "过程文档紧凑列表：每行是标题、类型、版本与最近变化" });
  const row = compact.locator(`[data-document-row]`, { hasText: docs.map.title });
  await row.waitFor();
  assert.equal(await page.getByRole("region", { name: "过程文档表格，可横向查看" }).count(), 0, "the full table is not also on screen");
  assert.equal(await compact.evaluate(el => el.scrollWidth <= el.clientWidth), true, "the compact list needs no scroll of its own");
  const text = await row.innerText();
  assert.match(text, /规范/); assert.match(text, /已发布/); assert.match(text, /最近变化/);
  assert.doesNotMatch(text, /用途与关联任务|项任务引用/, "the compact list drops 用途与关联任务, not squeezed into one column");
  const switcher = page.getByRole("tablist", { name: "文档视图" });
  assert.equal(await switcher.getByRole("tab", { name: "列表" }).getAttribute("aria-selected"), "true");

  // 表格: the reader's own choice, and then it is exactly the sideways-scrolling table document-table-hint-ci-browser.test.ts covers.
  await switcher.getByRole("tab", { name: "表格" }).click();
  const table = page.getByRole("region", { name: "过程文档表格，可横向查看" });
  await table.locator("tbody tr").first().waitFor();
  assert.equal(await compact.count(), 0, "the compact list is gone once 表格 is chosen");
  assert.equal(await switcher.getByRole("tab", { name: "表格" }).getAttribute("aria-selected"), "true");

  // Kept across a reload, same tab.
  await page.reload();
  await login(page);
  await page.getByRole("region", { name: "过程文档表格，可横向查看" }).locator("tbody tr").first().waitFor();
  assert.equal(await page.getByRole("region", { name: "过程文档紧凑列表：每行是标题、类型、版本与最近变化" }).count(), 0, "表格 is still chosen after reload");
  await page.close();

  // A fresh tab (new sessionStorage) goes back to the default — the choice is kept for this tab, not globally.
  page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await login(page);
  await page.getByRole("region", { name: "过程文档紧凑列表：每行是标题、类型、版本与最近变化" }).locator(`[data-document-row]`, { hasText: docs.map.title }).waitFor();
  await page.close();

  // At 760 and above the table is the only view; no 列表/表格 choice to make.
  const wide = await (await browser.newContext({ viewport: { width: 760, height: 900 }, locale: "zh-CN" })).newPage();
  page.on("pageerror", error => errors.push(error.message));
  await login(wide);
  await wide.getByRole("region", { name: "过程文档表格，可横向查看" }).locator("tbody tr").first().waitFor();
  assert.equal(await wide.getByRole("tablist", { name: "文档视图" }).count(), 0, "no 列表/表格 choice at 760px — the table is the only view");
  await wide.close();

  assert.deepEqual(errors, []);
});
