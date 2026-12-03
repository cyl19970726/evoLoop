import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const shots = process.env.EVOLOOP_LEADER_SEAT_SCREENSHOTS;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("the Leader seat distinguishes absence from an incomplete and a failed directory read", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(join(fixtureDir, "server.mjs")).href);
  const { projectId, token, agentKey } = await import(pathToFileURL(join(fixtureDir, "common.mjs")).href);
  const fixture = await startFixtureServer(dist);
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH });
  t.after(() => browser.close());
  t.after(() => { delete process.env.FIXTURE_LEADER_DIRECTORY; delete process.env.FIXTURE_TWO_DUTIES; });
  const root = `${fixture.base}/p/${projectId}`;

  for (const width of [1440, 390]) {
    for (const [scene, label, note, tone] of [
      ["vacant", "还没有智能体", "Leader 职责已建立，可以连接或建立智能体", "text-muted-foreground"],
      ["partial", "待核对", "智能体目录没有读全，暂不能判断", "text-muted-foreground"],
      ["failed", "读取失败", "智能体目录暂不可读取", "text-destructive"],
    ] as const) {
      process.env.FIXTURE_LEADER_DIRECTORY = scene;
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, locale: "zh-CN" });
      const initial = Promise.withResolvers<void>();
      try {
        if (scene === "partial") await page.route(/\/session-work\?/, async route => {
          await initial.promise;
          await route.continue();
        });
        await page.goto(`${root}/arrangement`);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
        const main = page.locator(".arrangement-page");
        const card = main.locator("[data-team-layer=system] [data-system-slot=empty]").filter({ has: page.getByText("Leader", { exact: true }) });
        if (scene === "partial") {
          await main.locator('[role="status"][aria-busy="true"]').getByText("正在读取智能体与任务", { exact: true }).waitFor();
          assert.equal(await card.count(), 0, "a held first read cannot establish a vacancy");
          initial.resolve();
        }
        await card.getByText(label, { exact: true }).waitFor({ timeout: 9000 });
        assert.ok((await card.getByText(note, { exact: true }).getAttribute("class"))?.split(" ").includes(tone), `${width}: ${scene} note tone`);
        if (scene === "failed") assert.equal(await main.getByRole("alert").getByText("智能体目录暂不可读取", { exact: true }).count(), 1);
        if (shots) await card.screenshot({ path: join(shots, `leader-card-${scene}-${width}.png`) });

        if (width === 390) await page.getByRole("button", { name: "打开项目导航" }).click();
        else if (await page.locator("[data-shell=frame]").getAttribute("data-rail") !== "shown")
          await page.getByRole("button", { name: "展开项目导航" }).click();
        const nav = page.locator(width === 390 ? ".mobile-navigation .session-navigation" : 'aside[aria-label="项目导航"] .session-navigation');
        const seat = nav.locator('[data-system-seat="Leader"]');
        await seat.getByText(label, { exact: true }).waitFor({ timeout: 9000 });
        assert.ok((await seat.getByText(label, { exact: true }).getAttribute("class"))?.split(" ").includes(tone), `${width}: ${scene} seat tone`);
        if (shots) await seat.screenshot({ path: join(shots, `leader-directory-${scene}-${width}.png`) });

        if (scene === "vacant") {
          const waiting = nav.locator(".session-nav-item").filter({ has: page.getByText("设计走查", { exact: true }) });
          await waiting.locator("[data-nav-waiting]").waitFor();
          const cdp = await page.context().newCDPSession(page);
          try {
            const { nodes } = await cdp.send("Accessibility.getFullAXTree");
            const links = nodes.filter(node => !node.ignored && node.role?.value === "link"
              && node.name?.value.replace(/\s/g, "") === "设计走查，等你处理");
            assert.equal(links.length, 1, `${width}: the accessible link name says its name and state once`);
            assert.equal(links[0]!.description?.value ?? "", "", `${width}: the link description does not repeat its name and state`);
          } finally {
            await cdp.detach();
          }
          if (width === 390) await page.keyboard.press("Escape");
          process.env.FIXTURE_LEADER_DIRECTORY = "failed";
          await main.locator(":scope > header").getByRole("button", { name: "重新读取", exact: true }).click();
          await main.getByText("智能体目录重新读取失败 · 上次读回，当前待核对", { exact: true }).waitFor({ timeout: 9000 });
          await card.getByText("待核对", { exact: true }).waitFor();
          assert.equal(await card.getByText("上次读回，当前待核对", { exact: true }).isVisible(), true);
          assert.equal(await main.getByRole("link", { name: "前端实现", exact: true }).first().isVisible(), true, "last read agents stay visible");
        }
      } finally {
        initial.resolve();
        await page.close();
      }
    }
  }

  delete process.env.FIXTURE_LEADER_DIRECTORY;
  process.env.FIXTURE_TWO_DUTIES = "1";
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  try {
    await page.goto(`${root}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("button", { name: "会话详情", exact: true }).click();
    const materials = page.locator(".session-panel").filter({ visible: true }).getByRole("region", { name: "它能用的资料" });
    await materials.getByRole("link", { name: "职责说明 · 文档整理", exact: true }).waitFor({ timeout: 9000 });
    assert.deepEqual((await materials.locator("[data-material=duty] a").allTextContents()).map((link: string) => link.trim()),
      ["职责说明 · 功能开发", "职责说明 · 文档整理"]);
  } finally {
    await page.close();
  }
});
