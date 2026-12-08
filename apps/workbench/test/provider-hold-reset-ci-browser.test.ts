import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Build the workbench and set its browser test module";
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");

test("today and a task name this hold's reset in the reader's zone, including after the deadline", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(fixtureDir + "/server.mjs").href);
  const { projectId, token, id } = await import(pathToFileURL(fixtureDir + "/common.mjs").href);
  const { tasks } = await import(pathToFileURL(fixtureDir + "/work.mjs").href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath:
    process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const path of ["overview", "tasks/" + tasks.t1.id]) {
      const page = await browser.newPage({ viewport: { width, height }, timezoneId: width === 1440 ? "Asia/Shanghai" : "America/Los_Angeles" });
      const now = "2026-12-08T09:59:30Z";
      await page.clock.install({ time: new Date(now) });
      let quotaResetAt: string | null = "2026-12-08T10:00:00Z";
      await page.route("**/runtime/provider-holds", route => route.fulfill({ json: { observedAtUtc: now, items: [{
        projectId, id: id(990), provider: "codex", state: "held", category: "quota_exhausted", quotaResetAt,
        openedAt: now, version: 1, causeSessionId: null, causeMessageId: null, reason: "额度用完", impact: [], queuedMessages: 0,
        releasedAt: null, releasedBy: null, releaseReason: null, releaseSummary: null,
      }] } }));
      const openPage = async () => {
        await page.goto(fixture.base + "/p/" + projectId + "/" + path);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
        if (path.startsWith("tasks/")) await page.getByRole("heading", { name: tasks.t1.title, exact: true }).first().waitFor();
      };
      const bar = page.locator("[data-provider-hold-line]");
      await openPage();
      const clock = width === 1440 ? "18:00" : "02:00";
      const expected = `预计 ${clock} 左右恢复（模型服务给的时间，只到分钟）`;
      await bar.getByText(expected, { exact: false }).waitFor();
      const shots = process.env.EVOLOOP_HOLD_SCREENSHOT_DIR;
      if (shots) await page.screenshot({ path: shots + "/quota-reset-" + path.split("/")[0] + "-" + width + ".png" });
      await page.clock.pauseAt(new Date("2026-12-08T10:00:00Z"));
      await page.clock.fastForward(599_000);
      assert.ok((await bar.innerText()).includes(expected));
      await page.clock.fastForward(2_000);
      await bar.getByText(`已过预计时间 ${clock}，还没恢复`, { exact: false }).waitFor();
      if (shots) await page.screenshot({ path: shots + "/overdue-" + path.split("/")[0] + "-" + width + ".png" });
      await page.clock.resume();
      quotaResetAt = null;
      await openPage();
      await bar.getByText(/模型服务没有给出恢复时间，要账号所有者去看额度/).waitFor();
      assert.ok(!(await bar.innerText()).includes(clock));
      if (shots) await page.screenshot({ path: shots + "/unknown-" + path.split("/")[0] + "-" + width + ".png" });
      await page.close();
    }
  }
});
