// Measure the real drawer over the built app and use Tab to reach its last control.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const screenshotDir = process.env.EVOLOOP_SHELL_SCREENSHOT_DIR;
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");

test("the mobile drawer fits short content and tabs above the fade on long content", {
  skip: !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(join(fixtureDir, "server.mjs")).href);
  const { projectId, token, NOW } = await import(pathToFileURL(join(fixtureDir, "common.mjs")).href);
  const { tasks } = await import(pathToFileURL(join(fixtureDir, "work.mjs")).href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  t.after(() => browser.close());

  // The drawer is the whole sidebar: its entries fit a phone on a page with no list of its own (项目设置); 团队 (its people by duty, five
  // here) fits too; a task (the task list) is longer than the screen and scrolls.
  for (const [width, height, route] of [[390, 844, "settings"], [375, 740, "settings"], [390, 844, "team"], [390, 844, `tasks/${tasks.t1.id}`]] as const) {
    const short = route === "settings" || route === "team";
    const sample = `${width}×${height} ${route}`;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: "dark", reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date(NOW));
      await page.goto(`${fixture.base}/p/${projectId}/${route}`);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      await page.getByRole("button", { name: "打开项目导航" }).click();
      const drawer = page.getByRole("dialog", { name: "项目导航" });
      const loaded = route === "team" ? drawer.locator("[data-team-rail-person]").nth(4) : short ? drawer.locator("[data-account-row]") : drawer.locator("[data-task-rail] [data-task-id]").first();
      await loaded.waitFor({ timeout: 30000 });
      await page.evaluate(() => document.fonts.ready);

      const measure = () => drawer.evaluate((element: HTMLElement) => {
        const frame = element.getBoundingClientRect();
        const account = element.querySelector("[data-account-row]")!.getBoundingClientRect();
        const button = element.querySelector("[data-account-row] button")!.getBoundingClientRect();
        const fade = element.querySelector("[data-drawer-fade]")!;
        const band = fade.getBoundingClientRect();
        return {
          client: element.clientHeight, content: element.scrollHeight, scroll: element.scrollTop,
          accountTop: account.top, accountBottom: account.bottom, buttonBottom: button.bottom,
          drawerTop: frame.top, drawerBottom: frame.bottom, fadeTop: band.top, fadeBottom: band.bottom,
          gradient: getComputedStyle(fade).backgroundImage,
        };
      });
      const initial = await measure();
      assert.equal(initial.client, height, sample);
      assert.equal(initial.scroll, 0, `${sample}: starts at the top`);
      assert.equal(Math.round(initial.fadeBottom - initial.fadeTop), 24, sample);
      assert.match(initial.gradient, /^linear-gradient\(to top/, sample);
      if (short) {
        assert.equal(initial.content, initial.client, `${sample}: short contents fit the drawer`);
        assert.ok(initial.accountTop >= initial.drawerTop && initial.accountBottom <= initial.fadeTop, `${sample}: the full account row starts visible`);
      } else {
        assert.ok(initial.content > initial.client && initial.accountBottom > initial.drawerBottom, `${sample}: this sample scrolls`);
        assert.equal(Math.round(initial.fadeBottom), Math.round(initial.drawerBottom), `${sample}: the fade stays at the viewport edge`);
      }

      const account = drawer.getByRole("button", { name: "设置与账号" });
      const focused = () => account.evaluate((element: Element) => element === document.activeElement && element.matches(":focus-visible"));
      for (let tab = 0; tab < 80 && !await focused(); tab++) await page.keyboard.press("Tab");
      assert.ok(await focused(), `${sample}: Tab reaches the account button`);
      const current = await measure();
      assert.ok(current.accountTop >= current.drawerTop && current.accountBottom <= current.fadeTop + 0.5 &&
        current.buttonBottom <= current.fadeTop + 0.5, `${sample}: the account row and focused button are above the fade`);
      assert.ok(Math.abs(current.content - current.client - current.scroll) <= 1, `${sample}: Tab reaches the end`);
      if (screenshotDir) await page.screenshot({ animations: "disabled", path: join(screenshotDir, `${width}-${height}-${route}.png`) });
      await page.keyboard.press("Enter");
      await page.getByRole("menu").waitFor({ timeout: 10000 });
    } finally {
      await context.close();
    }
  }
});
