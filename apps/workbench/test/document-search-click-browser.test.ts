// Built-app regression for DocumentIndex.tsx: its address-sync effect schedules `navigate(listPath + "?q=...")`
// searchRestMs after state.query changes, so typing rests before it becomes one history entry rather than one per
// letter. That timeout's callback used to fire unconditionally, never checking whether the reader had since left
// the list (this component stays mounted behind an open document) — clicking a search result inside that window
// lost the navigation: the delayed `navigate` ran after the click and silently carried the reader back to the
// list. The callback now checks the current path first, so a sync this late is simply dropped once the reader has
// moved on. Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_REQUIRED=1
// in CI.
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

test("opening a document right after searching for it stays on the document, not bounced back to the list by the search's own delayed address sync", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { docs } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${fixture.base}/p/${projectId}/documents`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  const row = page.getByRole("table").getByRole("link", { name: docs.map.title, exact: true });
  await row.waitFor();
  // Fill, then click with no wait at all — a fast reader's own pace, well inside the debounce window the address
  // sync is scheduled on.
  await page.getByRole("searchbox", { name: "搜索文档" }).fill(docs.map.title);
  await row.click();
  await page.getByRole("heading", { name: docs.map.title, level: 1 }).waitFor();
  // Outlast the debounce window on the document page itself: the delayed sync, if it still ran, would carry the
  // reader back to the list right about now.
  await page.waitForTimeout(500);
  assert.match(await page.evaluate(() => location.pathname), new RegExp(`/documents/${docs.map.id}$`),
    `still on the document, not bounced back to the list: ${page.url()}`);
  await page.getByRole("heading", { name: docs.map.title, level: 1 }).waitFor();
  assert.deepEqual(errors, []);
});
