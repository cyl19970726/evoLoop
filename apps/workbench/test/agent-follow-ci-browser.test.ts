// Built-app regression for the agent page's conversation not moving under the reader (CI 2026-12-16: hover and click tests on main missed their
// target because the list moved between pointing and pressing). A reader who has stopped short of the end is not pulled down to it when the
// live conversation refreshes; and a press on something inside the conversation is not taken for scrolling, so a scroll arriving during the
// press does not fold the 现在 card and move the press's target away before the release. But a pointer resting still on the conversation's text
// (not on something pressable, not just moved) does not hold it: a reader at the end still follows the live round to the newest.
// Over the screenshot fixture (FIXTURE_ACTIVE_ROUND adds a round in progress, refreshed while the page is open) at 1440 × 900.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browserless = any;

test("the agent page's conversation stays where the reader left it: no pull to the end short of it, no fold in the middle of a press, the end still followed under a resting pointer", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  Object.assign(process.env, { FIXTURE_ACTIVE_ROUND: "1" });
  t.after(() => { delete process.env.FIXTURE_ACTIVE_ROUND; });
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { NOW, projectId, token, agentKey } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href) as Record<string, Browserless>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    const list = page.locator(".workspace-timeline-scroll");
    await page.locator('[data-workspace-entry="answer-active"]').waitFor();
    await page.waitForTimeout(600);   // landed on the last reply
    return { page, context, errors, list };
  };
  const left = (list: Browserless) => list.evaluate((el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight);

  await t.test("stopped 50px short of the end, the list is not pulled to it while the live round refreshes", async () => {
    const { page, context, errors, list } = await open();
    t.after(() => context.close());
    await page.mouse.move(5, 5);   // the pointer is not over the conversation
    await list.evaluate((el: HTMLElement) => { el.scrollTop = el.scrollHeight - el.clientHeight - 50; });
    await page.waitForTimeout(200);
    const before = await list.evaluate((el: HTMLElement) => el.scrollTop);
    // The fixture's live round is read again every couple of seconds; each read redraws the conversation.
    await page.waitForTimeout(4000);
    assert.equal(await list.evaluate((el: HTMLElement) => el.scrollTop), before, "the list stays where the reader stopped");
    assert.ok(await left(list) >= 49, "still short of the end");
    assert.deepEqual(errors, []);
  });

  await t.test("a press on a button inside the conversation is not scrolling: a scroll during it leaves the 现在 card open", async () => {
    const { page, context, errors, list } = await open();
    t.after(() => context.close());
    const fold = page.locator("[data-now-fold]");
    assert.equal(await fold.getAttribute("data-now-fold"), "open");
    const button = list.locator(".workspace-tools-toggle").filter({ visible: true }).last();
    await button.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const box = await button.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // Something else scrolls the list while the button is held (the page making room, a tool), well past the 40px that folds the card for a reader.
    const moved = await list.evaluate((el: HTMLElement) => { const by = Math.min(120, el.scrollTop - 20); el.scrollTop -= by; return by; });
    assert.ok(moved >= 60, `the list could be scrolled by ${moved}px without reaching its top (where the card always opens)`);
    await page.waitForTimeout(400);
    assert.equal(await fold.getAttribute("data-now-fold"), "open", "the press did not turn that scroll into the reader's");
    await page.mouse.up();
    assert.deepEqual(errors, []);
  });

  await t.test("a pointer resting still on the conversation's text does not hold it: at the end, the list follows the live round to the newest", async () => {
    const { page, context, errors, list } = await open();
    t.after(() => context.close());
    await list.evaluate((el: HTMLElement) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(300);
    assert.ok(await left(list) < 4, "the reader is at the end");
    // A paragraph of the conversation in sight, under the pointer and inside nothing pressable.
    const spot = await list.evaluate((el: HTMLElement) => {
      const view = el.getBoundingClientRect();
      for (const p of Array.from(el.querySelectorAll("p")).reverse()) {
        const r = p.getBoundingClientRect();
        if (r.width < 40 || r.top < view.top + 8 || r.bottom > view.bottom - 8) continue;
        const x = r.left + Math.min(40, r.width / 2), y = r.top + r.height / 2;
        const under = document.elementFromPoint(x, y);
        if (under && p.contains(under) && !under.closest("button, a[href], summary, label, [role=button], [role=tab], [data-activity-card], .workspace-tool-inline")) return { x, y };
      }
      return null;
    });
    assert.ok(spot, "a paragraph of the conversation is in sight");
    await page.mouse.move(spot.x, spot.y);
    await page.waitForTimeout(1300);   // still for more than a second
    // More of the round arrives below the end (as a tool's output would); the next redraw (the running round's clock redraws the conversation every
    // second, the live round is read again every couple of seconds) takes the list to it. That can come at any moment after, even before a second
    // read from here, so how far the end went is measured in the same step that adds the content, before the page can draw again.
    const added = await list.evaluate((el: HTMLElement) => {
      const more = document.createElement("div"); more.style.height = "300px"; more.style.flex = "none"; more.dataset.followTestMore = ""; el.append(more);
      return el.scrollHeight - el.scrollTop - el.clientHeight;
    });
    assert.ok(added >= 290, `the new content put the end out of sight (left ${added}px)`);
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLElement>(".workspace-timeline-scroll");
      return !!el && el.scrollHeight - el.scrollTop - el.clientHeight < 4;
    }, undefined, { timeout: 5000 }).catch(() => undefined);
    assert.equal(await list.locator("[data-follow-test-more]").count(), 1, "the new content is still in the list");
    assert.ok(await left(list) < 4, `the list followed to the newest (left ${await left(list)}px)`);
    assert.deepEqual(errors, []);
  });
});
