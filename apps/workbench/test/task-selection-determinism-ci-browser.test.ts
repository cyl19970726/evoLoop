// Built-app regression that runs in CI (the `browser` job in .github/workflows/app.yml): which task ends up selected
// for 任务's right column on a fresh load must not depend on which read (the open-task index vs the paged task list)
// happens to land first — that race is what made the docs screenshot `tasks-1024` non-deterministic (task 9e45cd20's
// D3; the right column showed one of two different tasks depending on timing). Repeats the same fresh load several
// times and requires the selected task to be the same one every time. Needs the built workbench and
// EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH (or the older
// EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE) points at a browser Playwright did not download itself. CI sets the module,
// so a missing module there is a failure, not a skip (EVOLOOP_BROWSER_TEST_REQUIRED=1).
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
// The race only shows up under real contention between the reads (one page's loads racing another's, not a fixed
// delay on either read): a lone page, even CPU-throttled 20x, stayed deterministic in trials; several fresh loads
// fired at once reproduced both outcomes within a few waves against the pre-fix code.
const waveSize = 8;
const waves = 3;

test("任务's right column selects the same task on repeated fresh loads, at the width the drawer opens from", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const { scenes } = await import(pathToFileURL(`${frontend}/pages.mjs`).href);
  const scene = scenes.find((candidate: { name: string }) => candidate.name === "tasks");
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());

  const selectedOnce = async (path: string) => {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const page = await context.newPage(); t.after(() => context.close());
    await page.goto(`${fixture.base}${path}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await scene.ready(page);
    await page.getByRole("button", { name: "展开右栏", exact: true }).filter({ visible: true }).first().click();
    const panel = page.getByRole("dialog", { name: "右栏" });
    await panel.waitFor();
    const facts = panel.locator("[data-task-facts]").first();
    await facts.waitFor();
    const taskId = await facts.getAttribute("data-task-facts");
    await context.close();
    return taskId;
  };

  const picks: (string | null)[] = [];
  for (let wave = 0; wave < waves; wave++) picks.push(...await Promise.all(Array.from({ length: waveSize }, () => selectedOnce(scene.path))));
  assert.ok(picks.every(Boolean), `every run selected a task: ${JSON.stringify(picks)}`);
  assert.ok(picks.every(id => id === picks[0]), `the same task is selected every time, not whichever read landed first: ${JSON.stringify(picks)}`);

  // The same race in 全部 (`?state=all`): the fallback there used to wait only on the paged list's own read
  // (`list.loading`), not the open-work index `mine` draws from regardless of filter — so which task "my current
  // work" resolved to, versus just the first page's first row, still depended on which of the two reads landed
  // first, even though 全部's own rows come from the paged list alone.
  const allPicks: (string | null)[] = [];
  for (let wave = 0; wave < waves; wave++) allPicks.push(...await Promise.all(Array.from({ length: waveSize }, () => selectedOnce(`${scene.path}?state=all`))));
  assert.ok(allPicks.every(Boolean), `every 全部 run selected a task: ${JSON.stringify(allPicks)}`);
  assert.ok(allPicks.every(id => id === allPicks[0]), `全部 selects the same task every time too, not whichever read landed first: ${JSON.stringify(allPicks)}`);
});
