// Built-app regression that runs in CI (the `browser` job in .github/workflows/app.yml): 例行健康 above 定时任务 can still be
// loading when a timed Task link lands there; it growing taller afterwards must not leave the landed-on row behind
// (task 9e45cd20's D3) — but a reader who has already moved the page themselves keeps their own position, since the
// fix watches scroll position, not the input device, and has no fixed time limit. Needs the built workbench and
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
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("日程：landing on a timed Task keeps it in view while 例行健康 above is still loading, but not once the reader has scrolled away",
  { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const { timedFocus } = await import(pathToFileURL(`${fixtureDir}/spaces.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());

  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 600 } }); t.after(() => page.close());
    let release!: () => void; const gate = new Promise<void>(done => { release = done; });
    await page.route(/\/routine-health(\?|$)/, async route => { await gate; await route.continue(); });
    await page.goto(`${fixture.base}/#/p/${projectId}/schedules?timing=${timedFocus}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    const row = page.locator(`#timing-${timedFocus}`);
    await row.waitFor();
    await page.waitForTimeout(300); // let the initial scrollIntoView settle before 例行健康 is released
    return { page, row, release };
  };
  const inView = (row: { evaluate: (fn: (el: Element) => boolean) => Promise<boolean> }) =>
    row.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });

  await t.test("stays in view once the health table above finishes loading", async () => {
    const { page, row, release } = await open();
    release();
    await page.waitForTimeout(600);
    assert.equal(await inView(row), true);
    await page.close();
  });

  await t.test("but not once the reader has already scrolled away themselves", async () => {
    const { page, row, release } = await open();
    await page.evaluate(() => window.scrollTo(0, 0));
    release();
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.scrollY), 0, "keeps the reader's own position");
    assert.equal(await inView(row), false, "and is not pulled back into view for them");
    await page.close();
  });
});
