// Built-app regression for DocumentIndex.tsx: its address-sync effect schedules `navigate(listPath + "?q=...")`
// searchRestMs after state.query changes, so typing rests before it becomes one history entry rather than one per
// letter. That timeout's callback used to fire unconditionally, never checking whether the reader had since left
// the list (this component stays mounted behind an open document) — clicking a search result inside that window
// lost the navigation: the delayed `navigate` ran after the click and silently carried the reader back to the
// list. Simply dropping the sync once the reader has left (an earlier round of this fix) traded one defect for
// another: the list's own history entry, and the sessionStorage-backed "way back" a document opened from here
// reads (shared/ui/shared.tsx's documentReturnHref, app/App.tsx's own onNavigate bookkeeping), never pick up the
// still-pending words either — Back, or the document's own "返回文档列表", land on the list exactly as it was
// before the search, search box included empty. `onBeforeNavigate` (shared/navigation.ts) now lets DocumentIndex
// fold the pending address into the list's own entry — a loud replace, not a quiet one, since only a navigation
// the global bookkeeping can see keeps that bookkeeping correct — the moment the reader leaves for anywhere else,
// before the document page's own push. Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
// EVOLOOP_BROWSER_TEST_REQUIRED=1 in CI.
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
  // The search typed before clicking through is not just left un-bounced-back-to — it is still the list's own, so
  // returning (its own backlink, reading the same sessionStorage-backed way back Back itself restores) finds the
  // same filtered list, not the bare one from before the search.
  await page.locator(".document-reading-backlinks").getByRole("link", { name: /^返回文档列表/ }).click();
  await page.getByRole("searchbox", { name: "搜索文档" }).waitFor();
  assert.match(await page.evaluate(() => location.search), /q=/, "the list's own address carries the search, not the bare one from before it");
  assert.equal(await page.getByRole("searchbox", { name: "搜索文档" }).inputValue(), docs.map.title);
  assert.deepEqual(errors, []);
});
