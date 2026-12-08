// Built-app regression for DocumentIndex.tsx: its address-sync effect schedules `navigate(listPath + "?q=...")`
// searchRestMs after state.query changes, so typing rests before it becomes one history entry rather than one per
// letter. That timeout's callback used to fire unconditionally, never checking whether the reader had since left
// the list (this component stays mounted behind an open document) — clicking a search result inside that window
// lost the navigation: the delayed `navigate` ran after the click and silently carried the reader back to the
// list. Two further rounds of this fix each traded one defect for another:
// - Simply dropping the sync once the reader has left left the list's own history entry, and the
//   sessionStorage-backed "way back" a document opened from here reads (shared/ui/shared.tsx's documentReturnHref,
//   app/App.tsx's own onNavigate bookkeeping), without the still-pending words — Back, or the document's own
//   返回文档列表, landed on the list exactly as it was before the search, search box included empty.
// - Folding the pending address in with `navigate(address, {replace:true})` fixed the document's own backlink
//   (which reads the router's in-memory position) but not Back or a space switched away and back to (which read
//   the browser's own history): a replace immediately followed by the push this is reacting to, in the same
//   microtask, collapses into one real pushState — @tanstack/history's own throttling (createBrowserHistory) — so
//   the browser's own history entry never actually changes, only the router's in-memory one does.
// `replaceAddressNow` (shared/navigation.ts) calls the browser's own history.replaceState directly, bypassing
// that batching, so the real entry is corrected before the push that follows it. Needs the built workbench and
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

test("opening a document right after searching for it stays on the document and keeps the search as the list's own history entry, however the reader leaves it", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { docs } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];

  /** Fresh page on the documents list, filtered down to one search result the row's own name waits for. */
  async function openFilteredList() {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${fixture.base}/p/${projectId}/documents`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("button", { name: "按时间查看" }).click();
    const row = page.getByRole("table").getByRole("link", { name: docs.map.title, exact: true });
    await row.waitFor();
    const unfilteredRows = await page.getByRole("table").locator("tbody tr").count();
    // Fill, then click with no wait at all — a fast reader's own pace, well inside the debounce window the
    // address sync is scheduled on.
    await page.getByRole("searchbox", { name: "搜索文档" }).fill(docs.map.title);
    await row.click();
    await page.getByRole("heading", { name: docs.map.title, level: 1 }).waitFor();
    // Outlast the debounce window on the document page itself: the delayed sync, if it still ran, would carry
    // the reader back to the list right about now.
    await page.waitForTimeout(500);
    assert.match(await page.evaluate(() => location.pathname), new RegExp(`/documents/${docs.map.id}$`),
      `still on the document, not bounced back to the list: ${page.url()}`);
    return { page, unfilteredRows };
  }

  /** The list this lands on still carries the search: filtered rows, the address, the search box. */
  async function assertListIsFiltered(page: Awaited<ReturnType<typeof openFilteredList>>["page"], unfilteredRows: number, label: string) {
    await page.getByRole("searchbox", { name: "搜索文档" }).waitFor();
    assert.match(await page.evaluate(() => location.search), /q=/, `${label}: the list's own address carries the search, not the bare one from before it`);
    assert.equal(await page.getByRole("searchbox", { name: "搜索文档" }).inputValue(), docs.map.title, `${label}: the search box still shows what was typed`);
    const rows = await page.getByRole("table").locator("tbody tr").count();
    assert.ok(rows < unfilteredRows, `${label}: the list is still filtered (${rows} rows, unfiltered was ${unfilteredRows})`);
  }

  // (a) The document's own 返回文档列表 — reads the router's in-memory position.
  {
    const { page, unfilteredRows } = await openFilteredList();
    await page.locator(".document-reading-backlinks").getByRole("link", { name: /^返回文档列表/ }).click();
    await assertListIsFiltered(page, unfilteredRows, "返回文档列表");
    await page.close();
  }

  // (b) The browser's own Back — reads the real browser history, not the router's in-memory position.
  {
    const { page, unfilteredRows } = await openFilteredList();
    await page.goBack();
    await assertListIsFiltered(page, unfilteredRows, "浏览器后退");
    await page.close();
  }

  // (c) Leaving for an unrelated space with no wait either, then back to 工作 (which reopens wherever that space
  // was left) — a second, independent navigation away before anything settles, not just the one the reader
  // clicked through on.
  {
    const { page, unfilteredRows } = await openFilteredList();
    // The sidebar's 文档 entry leads back to the list as the reader left it (each list entry keeps its own last address).
    const side = page.locator("[data-shell=sidebar]");
    await side.getByRole("link", { name: /^今天/ }).click();
    await page.getByRole("heading", { level: 1, name: "今天" }).waitFor();
    await side.getByRole("link", { name: "文档", exact: true }).click();
    await assertListIsFiltered(page, unfilteredRows, "切到今天再点文档");
    await page.close();
  }

  assert.deepEqual(errors, []);
});
