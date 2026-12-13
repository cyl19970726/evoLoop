import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const fixtures = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");

test("the phone navigation returns focus to content on selection and to its trigger on dismissal", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE",
}, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(resolve(fixtures, "server.mjs")).href);
  const { projectId, token, NOW } = await import(pathToFileURL(resolve(fixtures, "common.mjs")).href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto(`${fixture.base}/p/${projectId}/overview`);
  await page.getByLabel("访问令牌").fill(token);
  await page.getByRole("button", { name: "进入", exact: true }).click();
  const observeMenuClose = async () => page.evaluate(`(() => {
    if (window.__menuFocusObserver) document.removeEventListener("focusin", window.__menuFocusObserver, true);
    document.documentElement.dataset.menuTriggerRestore = "no";
    window.__menuFocusObserver = function(event) {
      if (event.target === document.querySelector('button[aria-label="打开项目导航"]'))
        document.documentElement.dataset.menuTriggerRestore = "yes";
    };
    document.addEventListener("focusin", window.__menuFocusObserver, true);
  })()`);
  await page.getByLabel("打开项目导航", {exact:true}).click();
  await observeMenuClose();
  // From 今天's drawer to another page (its 团队现在 card opens 统筹安排): a cold route, then the drawer closes and focus goes to the content.
  await page.getByRole("dialog").getByRole("link", {name:/^团队现在/}).press("Enter");
  await page.waitForURL(/\/arrangement$/);
  await page.locator("#workspace-main").getByRole("heading", {name:"统筹安排"}).first().waitFor();
  await page.getByRole("dialog").waitFor({state:"hidden"});
  await page.locator("#workspace-main:focus").waitFor();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await page.evaluate(() => document.documentElement.dataset.menuTriggerRestore), "no");
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest("#workspace-main")), true,
    "after the cold route and close lifecycle, next Tab starts in content");
  await page.getByLabel("打开项目导航", {exact:true}).click();
  await observeMenuClose();
  // The page the reader is on, chosen again from the drawer (统筹安排 in 团队's list): no route change, focus still goes to the content.
  const currentPage = page.getByRole("dialog").getByRole("link", {name:"统筹安排",exact:true});
  assert.equal(await currentPage.getAttribute("aria-current"), "page");
  await currentPage.press("Enter");
  await page.getByRole("dialog").waitFor({state:"hidden"});
  await page.locator("#workspace-main:focus").waitFor();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await page.evaluate(() => document.documentElement.dataset.menuTriggerRestore), "no");
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest("#workspace-main")), true,
    "selecting the current page still hands off focus without a route-key change");
  await page.getByLabel("打开项目导航", {exact:true}).click();
  await page.getByRole("button", {name:"关闭导航",exact:true}).click();
  await page.locator('button[aria-label="打开项目导航"]:focus').waitFor();
  assert.deepEqual(errors, []);
});
