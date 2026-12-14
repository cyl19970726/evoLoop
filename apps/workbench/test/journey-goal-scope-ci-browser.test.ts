import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const screenshots = process.env.EVOLOOP_JOURNEY_GOAL_SCREENSHOTS;
const repo = resolve(import.meta.dirname, "../../..");

test("the Journey list follows the selected goal in both directions at desktop and mobile widths", {
  skip: !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required");
  const { projectId, token } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/common.mjs")).href);
  const { goalRecord, stageProjection } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/work.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/server.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  t.after(() => browser.close());

  const empty = { ...goalRecord("g1"), outcome: "到 2026-12-17，让读者看清当天目标。" };
  const populated = { ...goalRecord("g2"), outcome: "到 2026-12-10，完成第一轮试用。" };
  const projection = stageProjection();
  const names = ["完成首批任务", "核对模型适用范围", "回看职责试行", "通过工作台读懂项目", "验证运行配置", "发布页面改动", "写出编制回看"];
  const stages = names.map((name, index) => ({
    ...projection.stages[0],
    id: `bad0000${index}-0000-4000-8000-000000000001`,
    goalId: populated.id,
    deliverable: name,
    shortName: name,
    dueOn: "2026-12-10",
    status: index < 4 ? "overdue_awaiting_review" : "achieved",
    statusLabel: index < 4 ? "已到期待回看" : "达成",
    state: index < 4 ? "active" : "reviewed",
    tasks: { inProgress: 0, blocked: 0, notStarted: 0, closed: 0, total: 0 },
  }));
  const journey = `/p/${projectId}/journey`;

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await t.test(`${width} CSS px`, async () => {
      const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
      try {
        const page = await context.newPage();
        const api = `**/api/projects/${projectId}`;
        await page.route(`${api}/goals?*`, route => route.fulfill({ json: { items: [empty, populated], nextCursor: null } }));
        await page.route(`${api}/stages`, route => route.fulfill({ json: stages }));
        await page.route(`${api}/stages/milestones*`, route => route.fulfill({
          json: { ...projection, today: "2026-12-14", stages, currentStageId: null, tasksNoStage: { unowned: 0, declared: 1 } },
        }));
        await page.goto(`${fixture.base}${journey}?goal=${populated.id}`);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
        const hero = page.locator("[data-journey] [data-goal]");
        const list = page.locator("[data-journey] [data-stages]");
        const rows = list.locator("[data-stage-row]");
        const totals = list.locator("#journey-milestones");
        const rail = page.locator(width === 390 ? ".mobile-navigation" : 'aside[aria-label="项目导航"]').getByRole("navigation", { name: "目标与里程碑", exact: true });
        const openRail = async () => {
          if (width === 390) await page.getByRole("button", { name: "打开项目导航" }).click();
        };
        const railGoal = (id: string) => rail.locator(`a[href="${journey}?goal=${id}"]`);
        const verify = async (id: string, count: number) => {
          await hero.and(page.locator(`[data-goal="${id}"]`)).waitFor();
          assert.equal(await rows.count(), count);
          assert.match(await totals.innerText(), new RegExp(`里程碑\\s*·\\s*${count}$`));
          assert.equal(await list.getByText("这个目标还没有里程碑", { exact: true }).count(), count ? 0 : 1);
          assert.equal(await list.locator("[data-declared]").innerText(), "明确不属于里程碑 1 项");
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.equal(over, 0, "the page must not overflow horizontally");
        };
        const capture = async (label: string) => {
          if (!screenshots) return;
          // Keep the test at its normal viewport. Extend only the capture height to fit all seven rows.
          const captureHeight = label === "populated" ? (width === 390 ? 2060 : 1240) : height;
          await page.setViewportSize({ width, height: captureHeight });
          await page.evaluate(async () => {
            await document.fonts.ready;
            await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          });
          await page.screenshot({ path: join(screenshots, `goal-${label}-${width}.png`), animations: "disabled" });
          await page.setViewportSize({ width, height });
        };

        await rows.first().waitFor();
        await verify(populated.id, 7);
        assert.deepEqual(await rows.locator("h3, a").filter({ hasText: new RegExp(names.join("|")) }).allTextContents(), names);
        await capture("populated");

        await openRail();
        assert.match(await railGoal(populated.id).innerText(), /目标 · 7 个里程碑/);
        assert.match(await railGoal(empty.id).innerText(), /目标 · 0 个里程碑/);
        await railGoal(empty.id).click();
        await verify(empty.id, 0);
        await hero.getByText("这个目标还没有登记里程碑。", { exact: true }).waitFor();
        const other = page.locator(`[data-other-goal="${populated.id}"]`);
        assert.match(await other.innerText(), /7 个里程碑/);
        await capture("empty");

        await other.getByRole("link", { name: "看这个目标" }).click();
        await verify(populated.id, 7);
        await openRail();
        await railGoal(empty.id).click();
        await verify(empty.id, 0);
      } finally {
        await context.close();
      }
    });
  }
});
