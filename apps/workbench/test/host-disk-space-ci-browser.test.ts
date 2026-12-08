import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const screenshots = process.env.EVOLOOP_DISK_SCREENSHOT_DIR;
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("signed-in project members see free space and where to clean in the quota notice area", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const fixture = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
  const { projectId, token, agents } = await import(pathToFileURL(join(fixture, "common.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(join(fixture, "server.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  t.after(() => browser.close());

  const api = `**/api/projects/${projectId}/runtime`;
  const stamp = new Date().toISOString();
  const holdId = "84000001-0000-4000-8000-000000000009";
  const hold = { observedAtUtc: stamp, items: [{ projectId, id: holdId, provider: "codex", state: "held", category: "quota_exhausted",
    causeSessionId: null, causeMessageId: null, reason: "额度", version: 1, openedAt: stamp, releasedAt: null, releasedBy: null, releaseReason: null,
    releaseSummary: null, impact: [{ sessionId: agents.lead.sessionId, gatePhase: "blocked", blockedByQuotaFailure: true, queuedMessages: 0 }], queuedMessages: 0 }] };
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const minimumBytes = 5 * 1024 ** 3;
    let diskSpace: { availableBytes: number | null; minimumBytes: number } | Record<string, never> = { availableBytes: 256 * 1024 ** 2, minimumBytes };
    const page = await browser.newPage({ viewport: { width, height }, locale: "zh-CN" });
    try {
      await page.clock.install();
      await page.route(`${api}/provider-holds`, route => route.fulfill({ json: hold }));
      await page.route(`${api}/disk-space`, route => {
        assert.equal(route.request().headers().authorization, `Bearer ${token}`);
        return route.fulfill({ json: diskSpace });
      });

      await page.goto(`${fx.base}/p/${projectId}/overview`);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      const warning = page.getByRole("alert").filter({ hasText: "磁盘空间不足" });
      await warning.waitFor({ timeout: 10_000 });
      assert.match(await warning.innerText(), /剩余 0\.25 GiB.*已合并的干净工作树.*过期发布目录/);
      const box = (await warning.boundingBox())!;
      assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height, "the warning fits the first screen");
      await page.locator("[data-provider-hold-bar]").waitFor({ timeout: 10_000 });
      assert.equal(await warning.evaluate(node =>
        node.closest("main") === document.querySelector("[data-provider-hold-bar]")?.closest("main")), true);
      await page.locator("[data-today-block=advance]").waitFor({ timeout: 10_000 });
      if (screenshots) await page.screenshot({ path: join(screenshots, `disk-warning-${width}.png`) });
      t.diagnostic(`${width}×${height}: ${await warning.innerText()}`);

      diskSpace = { availableBytes: 8 * 1024 ** 3, minimumBytes };
      await page.clock.fastForward(31_000);
      await warning.waitFor({ state: "hidden", timeout: 10_000 });
      assert.equal(await page.locator("[data-provider-hold-bar]").isVisible(), true, "normal disk space leaves only the quota notice");

      diskSpace = {};
      const malformedRead = page.waitForResponse(response => response.url().endsWith("/runtime/disk-space") && response.ok(), { timeout: 10_000 });
      await page.clock.fastForward(31_000);
      await (await malformedRead).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await warning.count(), 0, "an incomplete response must not show a disk warning");
    } finally { await page.close(); }
  }
});
