import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { Goal, Stage } from "@evoloop/contracts";
import type { StageProjectionStage } from "@evoloop/contracts/stage-projection";
import type { Page } from "playwright-core";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
const shots = process.env.EVOLOOP_CURRENT_GOAL_SCREENSHOT_DIR;
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const workbenchDist = process.env.EVOLOOP_CURRENT_GOAL_BASELINE_DIST ?? resolve(import.meta.dirname, "../dist");
const stamp = "2026-12-14T13:00:00.000Z";
const id = (n: number) => `a3415000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const old = id(1);
const current = id(2);
const oldTitle = "原来的试点目标";
const currentTitle = "让使用者每天看工作台就能答出六个问题";
const currentNames = ["主干改动发布到实例", "今天页答出三个问题", "目标页答出走到哪", "团队页答出谁卡住", "使用者连续两天答出六题"];

test("今天 and the Journey default show the same current goal and open the right goal and milestones", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { projectId, token, actorId } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const { stageProjection } = await import(pathToFileURL(`${fixtureDir}/work.mjs`).href);
  const fixture = await startFixtureServer(workbenchDist);
  t.after(() => fixture.close());
  const chromiumPath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  if (shots) await mkdir(shots, { recursive: true });
  const route = `**/api/projects/${projectId}`;
  const overview = `${fixture.base}/p/${projectId}/overview`;
  const goal = (goalId: string, title: string, deadline: string): Goal => ({
    projectId, id: goalId, outcome: `到 ${deadline}，${title}。`, constraints: "留存原件", consumer: "使用者",
    authority: "试点范围", scope: "工作台", owner: actorId, actorId, version: 1, createdAt: stamp,
  });
  const oldGoal = goal(old, oldTitle, "2026-12-10");
  const currentGoal = goal(current, currentTitle, "2026-12-17");
  const milestone = (n: number, goalId: string, shortName: string, status: StageProjectionStage["status"]): StageProjectionStage => {
    const closed = status === "achieved" || status === "overdue_awaiting_review";
    const total = status === "accepted_no_tasks" ? 0 : 1;
    return { id: id(n), goalId, shortName, dueOn: goalId === old ? "2026-12-10" : "2026-12-16", checkMethod: null, ladderKeys: [],
      state: status === "achieved" ? "reviewed" : "active",
      status, statusLabel: status === "accepted_no_tasks" ? "已接受还没有任务" : "推进中", latestReview: null,
      tasks: { total, closed: closed ? total : 0, inProgress: closed ? 0 : total, blocked: 0, notStarted: 0 }, inMainTable: status !== "achieved" };
  };
  const oldRows = Array.from({ length: 7 }, (_, i) => milestone(10+i, old, `原目标里程碑 ${i+1}`, i < 4 ? "overdue_awaiting_review" : "achieved"));
  const newRows = [
    milestone(20, current, currentNames[0]!, "overdue_awaiting_review"),
    milestone(21, current, currentNames[1]!, "in_progress"),
    milestone(22, current, currentNames[2]!, "overdue_awaiting_review"),
    milestone(23, current, currentNames[3]!, "in_progress"),
    milestone(24, current, currentNames[4]!, "accepted_no_tasks"),
  ];
  const stages = (rows: StageProjectionStage[]): Stage[] => rows.map(item => ({
    projectId, id: item.id, goalId: item.goalId!, version: 1, deliverable: item.shortName!, learningQuestion: "能否读回本轮结果？",
    state: item.state, actorId, createdAt: stamp,
  }));
  const open = async (width: number, goals: Goal[], rows: StageProjectionStage[], currentStageId: string | null, first = overview) => {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, timezoneId: "Asia/Shanghai", locale: "zh-CN", reducedMotion: "reduce" });
    await context.clock.setFixedTime(new Date(stamp));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route(`${route}/goals?*`, async r => {
      const second = new URL(r.request().url()).searchParams.get("cursor") === "next";
      await r.fulfill({ json: { items: second ? goals.slice(1) : goals.slice(0,1), nextCursor: !second && goals.length > 1 ? "next" : null } });
    });
    await page.route(`${route}/stages`, r => r.fulfill({ json: stages(rows) }));
    await page.route(`${route}/stages/milestones*`, r => r.fulfill({ json: { ...stageProjection(), today: "2026-12-14", asOf: stamp, stages: rows, currentStageId } }));
    await page.goto(first);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    return { page, context, errors };
  };
  const showToday = async (page: Page) => {
    await page.getByRole("link",{name:"回到今天",exact:true}).click();
    await page.locator("[data-today-block=summary]").waitFor();
  };
  const assertGoal = async (page: Page, goalId: string, title: string) => {
    const detail = page.locator(`[data-goal="${goalId}"]`);
    await detail.getByRole("heading", { name: title, exact: true }).waitFor();
    return detail;
  };
  const openJourneyDefault = (page: Page) => page.getByRole('navigation', { name: '今天的其他入口' })
    .getByRole('link', { name: '目标与里程碑', exact: true }).click();

  for (const width of [1440,390]) await t.test(`${width}px includes five current milestones and links to their real owners`, async () => {
    // The service can still point to the old goal's awaiting-review milestone.
    const { page, context, errors } = await open(width, [oldGoal,currentGoal], [...oldRows,...newRows], oldRows[0]!.id);
    try {
      const summary = page.locator("[data-today-block=summary]");
      // Wait for the finished sentence: the due date can show while the milestones are still being read (正在核对里程碑).
      await summary.filter({ hasText: /里程碑等你回看/ }).waitFor({ timeout: 12000 });
      assert.match(await summary.innerText(), /还有 3 天.*还差 2 个里程碑等你回看、3 个没做完/);
      assert.doesNotMatch(await summary.innerText(), /2026-12-10/);
      const tile = page.locator("[data-today-figure=milestones]");
      assert.match(await tile.innerText(), /2026-12-17 到期（还有 3 天）/);
      assert.match(await tile.innerText(), /5 个里程碑.*2 等你回看.*3 没做完/);
      const taskBlocks = await page.locator("[data-today-report] > [data-today-block]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-today-block")));
      assert.deepEqual(taskBlocks, ["summary","figures","decisions","advance","last-day","milestones"]);
      const list = page.locator("[data-today-block=milestones]");
      assert.deepEqual(await list.locator("[data-daily-milestone]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-daily-milestone"))), newRows.map(row => row.id));
      const history = list.locator("[data-daily-other-milestones]");
      assert.equal(await history.count(),1);
      assert.match(await history.innerText(), /更早的目标.*原来的试点目标.*4 个等你回看/);
      if (shots) {
        await page.screenshot({ path: `${shots}/today-top-${width}.png` });
        await list.screenshot({ path: `${shots}/milestones-${width}.png` });
        await history.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${shots}/earlier-goal-${width}.png` });
      }
      await openJourneyDefault(page);
      const destination = await assertGoal(page,current,currentTitle);
      assert.match(await destination.innerText(), /12-17 到期，还有 3 天/);
      assert.match(await destination.getByRole("heading",{name:/你的 2 个回看结论/}).innerText(), /2 个回看结论/);
      assert.match(await destination.getByRole("heading",{name:/3 个里程碑没做完/}).innerText(), /3 个里程碑没做完/);
      if (shots) await page.screenshot({ path: `${shots}/journey-${width}.png` });
      await showToday(page);
      await tile.click();
      assert.equal(new URL(page.url()).searchParams.get("goal"),current);
      await assertGoal(page,current,currentTitle);
      for (const [index, row] of newRows.entries()) {
        await showToday(page);
        await list.getByRole("link",{name:currentNames[index],exact:true}).click();
        assert.equal(new URL(page.url()).searchParams.get("stage"),row.id);
        await assertGoal(page,current,currentTitle);
        await page.locator(`[data-stage-detail="${row.id}"]`).waitFor();
      }
      await showToday(page);
      await history.click();
      assert.equal(new URL(page.url()).searchParams.get("goal"),old);
      await assertGoal(page,old,oldTitle);
      assert.deepEqual(errors,[]);
    } finally { await context.close(); }
  });

  for(const sample of [
    { name:"expired goals use the goal page's fallback", goals:[oldGoal,goal(current,currentTitle,"2026-12-13")], rows:[...oldRows,...newRows], active:newRows[1]!.id, goalId:current, title:currentTitle, deadline:/2026-12-13 到期（已过 1 天）/ },
    { name:"one goal without milestones stays identifiable", goals:[oldGoal], rows:[], active:null, goalId:old, title:oldTitle, deadline:/2026-12-10 到期（已过 4 天）/ },
    { name:"a current goal without milestones takes precedence over an active milestone of an expired goal", goals:[oldGoal,currentGoal], rows:[{ ...milestone(30, old, "旧目标仍在做", "in_progress"), dueOn: "2026-12-16" }], active:id(30), goalId:current, title:currentTitle, deadline:/2026-12-17 到期（还有 3 天）/ },
  ]) await t.test(sample.name, async () => {
    const { page,context,errors } = await open(390,sample.goals,sample.rows,sample.active);
    try {
      const tile = page.locator("[data-today-figure=milestones]");
      await tile.filter({ hasText: /到期/ }).waitFor({ timeout: 12000 });
      const text = await tile.innerText();
      assert.ok(text.includes(sample.title), text);
      assert.match(text,sample.deadline);
      if (!sample.rows.some(row => row.goalId === sample.goalId)) {
        assert.match(await tile.innerText(),/当前目标还没有里程碑/);
        assert.equal(await page.locator("[data-daily-milestone]").count(),0);
      }
      await openJourneyDefault(page);
      await assertGoal(page,sample.goalId,sample.title);
      assert.deepEqual(errors,[]);
    } finally { await context.close(); }
  });
});
