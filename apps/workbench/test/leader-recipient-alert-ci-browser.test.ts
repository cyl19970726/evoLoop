import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Build the workbench and set its browser test module";
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");

test("today and team show both full same-prefix Leader IDs and remove the notice on recovery", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(fixtureDir + "/server.mjs").href);
  const { projectId, token } = await import(pathToFileURL(fixtureDir + "/common.mjs").href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath:
    process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const sessionIds = ["a0000000-0000-4000-8000-000000000001", "a0000000-0000-4000-8000-000000000006"];
  for (const name of ["overview", "team"]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let active = true;
    await page.clock.install();
    await page.route("**/runtime/leader-recipient-alert", route => route.fulfill({json: {
      alert: active ? { since: new Date().toISOString(), sessionIds } : null,
    }}));
    await page.goto(fixture.base + "/p/" + projectId + "/" + name);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", {name:"进入",exact:true}).click();
    const notice = page.getByText("结果通知停发", {exact:true});
    await notice.waitFor();
    for (const id of sessionIds) await page.getByText(id, {exact:true}).waitFor();
    active = false;
    await page.clock.fastForward(10_001);
    await notice.waitFor({state:"hidden"});
    await page.close();
  }
});
