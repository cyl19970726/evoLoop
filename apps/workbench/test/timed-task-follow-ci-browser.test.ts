// Built-app regression that runs in CI (the `browser` job in .github/workflows/app.yml): 例行健康 above 定时任务 can still be
// loading when a timed Task link lands there; it growing taller afterwards must not leave the landed-on row behind
// (task 9e45cd20's D3) — but a reader who has already moved the page themselves keeps their own position, since the
// fix watches scroll position, not the input device, and has no fixed time limit. 1440x900, not a shorter viewport:
// at 1440x600 Chrome's own scroll anchoring already keeps the row in place once it has scrolled once, so a test at
// that height passes even with the whole fix removed (acceptance review of PR #567, second pass). Needs the built
// workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH (or the older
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

test("日程：landing on a timed Task keeps it in view while 例行健康 above is still loading, but not once the reader has taken the page back",
  { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { projectId, token, actorId } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const { timedFocus, timedTasks } = await import(pathToFileURL(`${fixtureDir}/spaces.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());

  await t.test("restores the saved schedules position after a partial layout shifts upward", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const saved = 12000;
      await page.addInitScript(({ key, saved }) => {
        sessionStorage.setItem(key, String(saved));
        document.addEventListener("DOMContentLoaded", () => {
          // Give the first render some scroll range, but less than the saved position.
          document.body.style.minHeight = "1800px";
          addEventListener("scroll", () => {
            if (document.body.dataset.partialRestore || scrollY < 400 || scrollY >= saved) return;
            // Model another chunk arriving and the viewport moving up during layout.
            document.body.style.minHeight = `${saved + innerHeight + 200}px`;
            window.scrollBy(0, -12);
            document.body.dataset.partialRestore = String(scrollY);
          });
        });
      }, { key: `evoloop:scroll:${actorId}:${projectId}:schedules::::`, saved });
      await page.goto(`${fixture.base}/p/${projectId}/schedules`);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      await page.waitForFunction(() => document.body.dataset.partialRestore !== undefined, null, { timeout: 5000 });
      await page.waitForFunction(target => Math.abs(scrollY - target) <= 2, saved, { timeout: 5000 });
    } finally {
      await page.close();
    }
  });

  const open = async (height = 900) => {
    const page = await browser.newPage({ viewport: { width: 1440, height } }); t.after(() => page.close());
    // Chrome's own scroll anchoring would otherwise adjust scrollY on its own as content loads above the viewport,
    // confounding the assertions below either way (making a kept position look moved, or a moved one look kept).
    await page.addInitScript(() => { document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style"); style.textContent = "html, body { overflow-anchor: none; }"; document.head.append(style);
    }); });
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
    // A short viewport (not 900): before 例行健康 has even loaded, the page must already be taller than this so
    // scrolling away is a real move, not a no-op at a position it was already at (which `scrollTo(0, 0)` can be —
    // CI's own font metrics render a few px shorter than this machine's, acceptance review of PR #567, third pass).
    const { page, row, release } = await open(400);
    // The initial reveal() may itself have left scrollY > 0 (centring the row): > 0 alone does not prove this move
    // did anything, only that it differs from wherever the reader already was (acceptance review, fourth pass).
    const before = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    const scrolledTo = await page.evaluate(() => window.scrollY);
    assert.notEqual(scrolledTo, before, "the page actually had room to scroll, so this move really happened");
    release();
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.scrollY), scrolledTo, "keeps the reader's own position");
    assert.equal(await inView(row), false, "and is not pulled back into view for them");
    await page.close();
  });

  // A reader who has not scrolled at all, but opens a fold above the focused row (例行健康's own 已停止 group) once
  // reading has settled, still counts as taking the page back: that click's own resize must not recentre them either.
  await t.test("and not once the reader has opened a fold above it, even without scrolling", async () => {
    const { page, row, release } = await open();
    release();
    await page.waitForTimeout(600);
    assert.equal(await inView(row), true, "sanity: still centred once the health table has settled");
    const fold = page.locator("[data-stopped-fold] summary").first();
    await fold.waitFor();
    const before = await page.evaluate(() => document.scrollingElement!.scrollTop);
    await fold.click();
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => document.scrollingElement!.scrollTop);
    assert.equal(after, before, "opening the fold does not scroll the reader back to the focused row");
    await page.close();
  });

  // The guard's own effect used to depend on `items.length` directly: 加载更多定时任务 (more rows below the focused
  // one, nothing to do with 例行健康 above it) changed that number too, tearing the effect down and standing it back
  // up — `overridden` reset to false, so the fresh ResizeObserver's first `reveal()` pulled the reader back to the
  // focused row the moment the list's own height changed. Depending on whether the focus item is present instead
  // (unchanged by more rows loading once it already is) fixed it; this is that fix's own regression test — the
  // fixture could not reproduce the race before, since the real service answers 定时任务 in one page.
  await t.test("and not once more timed Tasks have loaded in below it, growing the list's own length", async () => {
    const all = timedTasks();
    const focusItem = all[1], rest = [all[0], all[2]];
    // A short viewport, as the second sub-test above uses: with only the one page (one row) loaded, the page must
    // already be taller than this so scrolling away is a real move, not a no-op at a position it was already at.
    const page = await browser.newPage({ viewport: { width: 1440, height: 300 } }); t.after(() => page.close());
    await page.addInitScript(() => { document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style"); style.textContent = "html, body { overflow-anchor: none; }"; document.head.append(style);
    }); });
    await page.route(/\/task-timings(\?|$)/, route => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      route.fulfill({ json: cursor ? { items: rest, nextCursor: null } : { items: [focusItem], nextCursor: "more" } });
    });
    await page.goto(`${fixture.base}/#/p/${projectId}/schedules?timing=${timedFocus}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    const row = page.locator(`#timing-${timedFocus}`);
    await row.waitFor();
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    const scrolledTo = await page.evaluate(() => window.scrollY);
    assert.notEqual(scrolledTo, before, "the reader actually moved the page");
    await page.getByRole("button", { name: "加载更多定时任务" }).click();
    await page.locator(`#timing-${rest[0].rootTaskId}`).waitFor();
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.scrollY), scrolledTo, "items.length growing (more rows loaded) does not reset the guard and pull the reader back");
    await page.close();
  });
});
