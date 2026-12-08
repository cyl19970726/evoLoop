import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Build the workbench and supply Playwright";

test("project member names refresh on today, task and team pages", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fixtureFiles = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
  const { startFixtureServer } = await import(pathToFileURL(fixtureFiles + "/server.mjs").href);
  const { projectId, token, actorId } = await import(pathToFileURL(fixtureFiles + "/common.mjs").href);
  const { tasks } = await import(pathToFileURL(fixtureFiles + "/work.mjs").href);
  const { members } = await import(pathToFileURL(fixtureFiles + "/configuration.mjs").href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    let displayName: string | null = null;
    await page.route("**/members", route => {
      const view = members();
      Object.assign(view.items.find(member => member.actorId === actorId), { displayName, roleTitle: "项目审阅" });
      return route.fulfill({ json: view });
    });
    for (const path of ["overview", "tasks/" + tasks.t1.id, "arrangement"]) {
      for (displayName of [null, "春晓"]) {
        await page.goto(fixture.base + "/p/" + projectId + "/" + path);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
        await page.locator("main h1").first().waitFor({ state: "attached" });
        assert.ok(!(await page.locator("body").innerText()).includes(actorId), path + " leaked the sign-in identifier");
        if (width === 390) await page.getByRole("button", { name: "我的：账号与设置" }).click();
        const name = page.locator(width === 390 ? "[data-menu-head]" : "[data-account-row]");
        await name.getByText(displayName ?? "项目审阅（未登记名字）", { exact: true }).waitFor();
        const shots = process.env.EVOLOOP_MEMBER_SCREENSHOT_DIR;
        if (shots && path === "overview" && !displayName) await page.screenshot({ path: shots + "/member-" + width + ".png" });
      }
    }
    await page.close();
  }
});
