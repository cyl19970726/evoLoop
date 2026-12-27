// Built-app regression that runs in CI (the `browser` job in .github/workflows/app.yml): B21's second half — the
// count beside 任务 in the shell and the task list's own footer read the open-work index under one query key
// (taskIndexRead.ts), so raising the list's own read limit with 继续读取 must raise the shell's count too, not leave
// it stuck at the first read's number. Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
// EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH (or the older EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE) points at a browser
// Playwright did not download itself. CI sets the module, so a missing module there is a failure, not a skip
// (EVOLOOP_BROWSER_TEST_REQUIRED=1).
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

test("继续读取 on the task list's open-work index raises the count beside 任务 too, not just the list's own footer", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { id, projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { projection } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));

  // More open tasks than one read's limit (500, taskIndexRead.ts's `indexItemLimit`), so the first read is truncated
  // and 继续读取 has something real to read; fewer than twice that, so the second read finishes (全部列出) and gives a
  // clean end state to assert on. 50 a page, as the real service paginates this index.
  const total = 520, pageSize = 50;
  const items = Array.from({ length: total }, (_, n) =>
    projection({ id: id(90000 + n), n, title: `合成未完成任务 ${n}`, kind: "implementation", state: "in_progress", phase: "ready", owner: "dev" }));
  await page.route(new RegExp(`/api/projects/${projectId}/work-management/index\\?view=tasks`), route => {
    const cursor = Number(new URL(route.request().url()).searchParams.get("cursor") ?? "0");
    const page_ = items.slice(cursor * pageSize, (cursor + 1) * pageSize);
    const nextCursor = (cursor + 1) * pageSize < total ? String(cursor + 1) : null;
    route.fulfill({ json: { items: page_, nextCursor, total, counts: {}, changeSequence: 1, observedAt: new Date().toISOString(), partial: false } });
  });
  // The table reads each visible row's own timing; none of these 520 synthetic ids are in the fixture's small
  // dataset, so without this every one of them would 404 against the real server instead of resolving at once.
  await page.route(new RegExp(`/api/projects/${projectId}/tasks/[^/]+/timing`), route => route.fulfill({ status: 404, json: { message: "not in fixture" } }));

  await page.goto(`${fixture.base}/p/${projectId}/work`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  // The rail and the table share the one `list`, so the footer (ListFooter, shared by both) shows twice at this width.
  const shellCount = page.locator('[data-section-count="work"]');
  const footer = page.locator('[data-list-footer="partial"]').first();
  await footer.waitFor();
  assert.match(await footer.innerText(), /已读 500 项，未读全/, "the first read stops at the limit, more left unread");
  assert.equal(await shellCount.innerText(), "500+", "the shell's own count, from the same first read");

  await footer.getByRole("button", { name: "继续读取" }).click();
  // Read whole, the list's footer goes away and the heading's count says them all.
  await page.locator("[data-open-count]").getByText("没关的 520 项", { exact: true }).waitFor();
  assert.equal(await page.locator('[data-list-footer="partial"]').count(), 0);
  // The shell's own subscription to the same query key can lag the list's own render by a tick; `.waitFor()` on a
  // text filter missed this update in practice (the element never re-triggered Playwright's own wait), so this polls
  // the live text directly instead.
  let shown = await shellCount.innerText();
  for (let i = 0; i < 20 && shown !== "520"; i++) { await page.waitForTimeout(250); shown = await shellCount.innerText(); }
  assert.equal(shown, "520", "继续读取 raised the list's own limit; the shell's count (one query key, taskIndexRead.ts) must follow it, not stay on the first read's 500+");

  assert.deepEqual(errors, []);
});
// trial
