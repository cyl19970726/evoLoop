import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const shots = process.env.EVOLOOP_LEADER_SEAT_SCREENSHOTS;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("统筹's seat and 团队 tell absence from an incomplete and a failed directory read", { skip }, async t => {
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
      ["vacant", "还没有智能体", "统筹职责已建立，可以连接或建立智能体", "text-muted-foreground"],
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
        // 团队 first: a held read concludes nothing, a failed one says so, and only a complete read says 统筹 has nobody.
        await page.goto(`${root}/team`);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
        const team = page.locator("[data-team-page]");
        const leaderDuty = team.locator('[data-team-duty="统筹"]');
        if (scene === "partial") {
          await team.getByText("正在读取团队").first().waitFor();
          assert.equal(await leaderDuty.count(), 0, "a held first read cannot establish a vacancy");
          initial.resolve();
          await team.locator("[data-team-person]").first().waitFor({ timeout: 9000 });
        }
        if (scene === "failed") {
          await team.getByText("智能体名单这次没有读到").waitFor({ timeout: 9000 });
          assert.equal(await team.getByText("还没有人").count(), 0, "a failed read is not an empty team");
        }
        if (scene === "vacant") await leaderDuty.getByText(/还没有人/).first().waitFor({ timeout: 9000 });
        if (shots) await page.screenshot({ path: join(shots, `team-leader-${scene}-${width}.png`) });

        // The agent directory (an agent page's rail) keeps the seat with the same three answers.
        await page.goto(`${root}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
        if (await page.getByLabel("访问令牌").count()) { await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click(); }
        if (width === 390) await page.getByRole("button", { name: "打开项目导航" }).click();
        else if (await page.locator("[data-shell=frame]").getAttribute("data-rail") !== "shown")
          await page.getByRole("button", { name: "展开项目导航" }).click();
        const nav = page.locator(width === 390 ? ".mobile-navigation .session-navigation" : 'aside[aria-label="项目导航"] .session-navigation');
        const seat = nav.locator('[data-system-seat="统筹"]');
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
    // Diagnostics (with 它能用的资料) are one folded line, opened from the ··· menu (owner-approved drawing of 2026-12-15).
    await page.locator("[data-agent-menu]").filter({ visible: true }).first().click();
    await page.getByRole("menuitem", { name: /运行环境与诊断/ }).click();
    const materials = page.locator("[data-agent-diagnostics]").filter({ visible: true }).first().getByRole("region", { name: "它能用的资料" });
    await materials.getByRole("link", { name: "职责说明 · 文档整理", exact: true }).waitFor({ timeout: 9000 });
    assert.deepEqual((await materials.locator("[data-material=duty] a").allTextContents()).map((link: string) => link.trim()),
      ["职责说明 · 功能开发", "职责说明 · 文档整理"]);
  } finally {
    await page.close();
  }
});
