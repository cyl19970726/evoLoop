import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const screenshots = process.env.EVOLOOP_JOURNEY_GOAL_SCREENSHOTS;
const repo = resolve(import.meta.dirname, "../../..");

test("the Journey goal, rail and table share one milestone scope and status at desktop and mobile widths", {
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

  const current = { ...goalRecord("g1"), outcome: "到 2026-12-17，让读者看清当天目标。" };
  const older = { ...goalRecord("g2"), outcome: "到 2026-12-10，完成第一轮试用。" };
  const empty = { ...goalRecord("g2"), id: "bad10000-0000-4000-8000-000000000001", outcome: "到 2026-12-31，准备下一轮试用。" };
  const projection = stageProjection();
  const names = ["主干改动发布到实例", "核对模型适用范围", "回看职责试行", "验证运行配置", "发布页面改动",
    "完成首批任务", "通过工作台读懂项目", "写出编制回看", "核对旧版调度", "记录旧版结论", "核对旧版样式", "旧版试行收尾"];
  const workingTasks = { inProgress: 1, blocked: 0, notStarted: 0, closed: 0, total: 1 };
  const closedTasks = { ...workingTasks, inProgress: 0, closed: 1 };
  const stages = names.map((name, index) => ({
    ...projection.stages[0],
    id: `bad000${index.toString(16).padStart(2, "0")}-0000-4000-8000-000000000001`,
    goalId: index < 5 ? current.id : older.id,
    deliverable: name,
    shortName: name,
    dueOn: index < 5 ? "2026-12-17" : "2026-12-10",
    status: index < 5 ? "in_progress" : index < 9 ? "overdue_awaiting_review" : "achieved",
    statusLabel: index < 5 ? "进行中" : index < 9 ? "已到期待回看" : "达成",
    state: index < 9 ? "active" : "reviewed",
    tasks: index > 0 && index < 5 ? workingTasks : closedTasks,
  }));
  const review = stages[0]!;
  const journey = `/p/${projectId}/journey`;

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await t.test(`${width} CSS px`, async () => {
      const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
      try {
        const page = await context.newPage();
        const api = `**/api/projects/${projectId}`;
        await page.route(`${api}/goals?*`, route => route.fulfill({ json: { items: [current, older, empty], nextCursor: null } }));
        await page.route(`${api}/stages`, route => route.fulfill({ json: stages }));
        await page.route(`${api}/stages/milestones*`, route => route.fulfill({
          json: { ...projection, today: "2026-12-14", stages, currentStageId: null, tasksNoStage: { unowned: 0, declared: 1 } },
        }));
        const login = async () => {
          await page.getByLabel("访问令牌").fill(token);
          await page.getByRole("button", { name: "进入", exact: true }).click();
        };
        await page.goto(`${fixture.base}${journey}?goal=${current.id}`);
        await login();
        const hero = page.locator("[data-journey] [data-goal]");
        const list = page.locator("[data-journey] [data-stages]");
        const rows = list.locator("[data-stage-row]");
        const totals = list.locator("#journey-milestones");
        const rail = page.locator(width === 390 ? ".mobile-navigation" : 'aside[aria-label="项目导航"]').getByRole("navigation", { name: "目标与里程碑", exact: true });
        const openRail = async () => {
          if (width === 390) await page.getByRole("button", { name: "打开项目导航" }).click();
        };
        const railGoal = (id: string) => rail.locator(`a[href="${journey}?goal=${id}"]`);
        const railStage = (id: string) => rail.locator(`a[href="${journey}?stage=${id}"]`);
        const verify = async (id: string) => {
          const expected = stages.filter(stage => stage.goalId === id).map(stage => stage.id).sort();
          const count = expected.length;
          await hero.and(page.locator(`[data-goal="${id}"]`)).waitFor();
          await totals.getByText(`· ${count}`, { exact: true }).waitFor();
          assert.deepEqual((await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-stage-row")))).sort(), expected);
          assert.match(await totals.innerText(), new RegExp(`里程碑\\s*·\\s*${count}$`));
          assert.equal(await hero.locator("[data-point]").count(), count);
          assert.equal(await list.getByText("这个目标还没有里程碑", { exact: true }).count(), count ? 0 : 1);
          assert.equal(await list.locator("[data-declared]").innerText(), "明确不属于里程碑 1 项");
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.equal(over, 0, "the page must not overflow horizontally");
        };
        const verifyRail = async (id: string, selectedStage?: string) => {
          const expected = stages.filter(stage => stage.goalId === id).map(stage => stage.id).sort();
          await railGoal(id).waitFor();
          assert.match(await railGoal(id).innerText(), new RegExp(`目标 · ${expected.length} 个里程碑`));
          if (!selectedStage) assert.equal(await railGoal(id).getAttribute("aria-current"), "page");
          else assert.equal(await railStage(selectedStage).getAttribute("aria-current"), "page");
          for (const choice of [current, older, empty]) await railGoal(choice.id).waitFor();
          const links = rail.locator('a[href*="?stage="]');
          assert.deepEqual((await links.evaluateAll(nodes => nodes.map(node => new URL((node as HTMLAnchorElement).href).searchParams.get("stage")))).sort(),
            expected, "the visible rail must contain only the selected goal's milestone IDs");
          for (const stageId of expected) {
            const fromTable = await rows.and(page.locator(`[data-stage-row="${stageId}"]`)).locator("[data-stage-status]").innerText();
            await railStage(stageId).getByText(fromTable, { exact: true }).waitFor({ timeout: 3000 });
          }
        };
        const capture = async (label: string) => {
          if (!screenshots) return;
          await page.evaluate(async () => {
            await document.fonts.ready;
            await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          });
          await page.screenshot({ path: join(screenshots, `goal-${label}-${width}.png`), animations: "disabled" });
        };

        await rows.first().waitFor();
        await verify(current.id);
        const pathPoint = hero.locator("[data-point]").filter({ hasText: review.shortName });
        assert.match(await pathPoint.innerText(), /等你回看/);
        assert.equal(await rows.and(page.locator(`[data-stage-row="${review.id}"]`)).locator("[data-stage-status]").innerText(), "等你回看");
        await capture("current");
        await openRail();
        await capture("current-rail");
        await verifyRail(current.id);
        await railGoal(older.id).click();
        await verify(older.id);
        await capture("older");
        await openRail();
        await capture("older-rail");
        await verifyRail(older.id);
        await railGoal(current.id).click();
        await verify(current.id);
        await openRail();
        await verifyRail(current.id);
        await railStage(review.id).click();
        await page.waitForURL(`**/journey?stage=${review.id}`);
        await page.reload();
        await login();
        await verify(current.id);
        await list.locator(`[data-stage-detail="${review.id}"]`).waitFor();
        await openRail();
        await verifyRail(current.id, review.id);
        await railGoal(empty.id).click();
        await verify(empty.id);
        await hero.getByText("这个目标还没有登记里程碑。", { exact: true }).waitFor();
        const other = page.locator(`[data-other-goal="${older.id}"]`);
        assert.match(await other.innerText(), /7 个里程碑/);
        await capture("empty");
        await openRail();
        await capture("empty-rail");
        await verifyRail(empty.id);
        await railGoal(older.id).click();
        await verify(older.id);
      } finally {
        await context.close();
      }
    });
  }
});
