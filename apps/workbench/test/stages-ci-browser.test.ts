// The daily report's milestone links and the full 目标与里程碑 view.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const shots = process.env.EVOLOOP_STAGES_SCREENSHOT_DIR;
const repo = resolve(import.meta.dirname, "../../..");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
type Page = import("playwright-core").Page;
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("milestones: the overview table and the 目标与里程碑 detail", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { projectId, token } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/common.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/server.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist")); t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];
  const api = `**/api/projects/${projectId}`;
  type Setup = { projection?: (value: Json) => Json; goalOutcome?: string; permissions?: string[]; work?: (value: Json) => Json; commands?: Json[]; timeZone?: string[] };
  const open = async (path: string, width: number, height: number, setup: Setup = {}, colorScheme: "light" | "dark" = "light"): Promise<Page> => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, locale: "zh-CN", timezoneId: "Asia/Tashkent" });
    await context.addInitScript(() => { try { localStorage.setItem("evoloop.theme", "system"); } catch { /* no storage on this page */ } });   // The app defaults to 深色 (DEC-058); this test picks the theme through colorScheme, so it asks for 跟随系统.
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    await page.route(`${api}/stages/milestones*`, async route => {
      setup.timeZone?.push(new URL(route.request().url()).searchParams.get("timeZone") ?? "");
      const response = await route.fetch(); const value = await response.json();
      await route.fulfill({ response, json: setup.projection ? setup.projection(value) : value });
    });
    if (setup.goalOutcome) await page.route(`${api}/goals?*`, async route => {
      const response = await route.fetch(); const value = await response.json();
      await route.fulfill({ response, json: { ...value, items: value.items.map((goal: Json) => ({ ...goal, outcome: setup.goalOutcome })) } });
    });
    if (setup.work) await page.route(`${api}/work-management/index*`, async route => {
      const response = await route.fetch(); await route.fulfill({ response, json: setup.work!(await response.json()) });
    });
    if (setup.permissions) await page.route("**/api/session", async route => {
      const response = await route.fetch(); const value = await response.json();
      await route.fulfill({ response, json: { ...value, principal: { ...value.principal, permissions: setup.permissions } } });
    });
    if (setup.commands) await page.route("**/api/commands", async route => {
      const command = JSON.parse(route.request().postData() ?? "{}"); setup.commands!.push(command);
      await route.fulfill({ json: { status: "applied", operationId: command.operationId, entityId: command.taskId } });
    });
    await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    return page;
  };
  const journey = async (query: string, width: number, height: number, setup: Setup = {}, scheme: "light" | "dark" = "light") => {
    const page = await open(`journey${query}`, width, height, setup, scheme); await page.locator("[data-stages] [data-stage-row]").first().waitFor({ timeout: 15000 }); return page;
  };
  const clean = async (page: Page) => { await page.context().close(); };
  const overflow = (page: Page) => page.evaluate(`({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    past: [...document.querySelectorAll("main *")].filter(e => e.offsetParent && !e.closest("[data-figure=waypoints]") && e.getBoundingClientRect().right > innerWidth + 0.5).length })`) as Promise<{ over: number; past: number }>;
  // The milestone path scrolls sideways inside its own box on a narrow screen (Waypoints), so its nodes past the edge are not the page overflowing.
  const readings: unknown[] = [];

  // Five milestones due 12-02, 12-07, 12-09, 12-14, 12-16 (today 11-28 in Asia/Tashkent); only the one the service names is current; two have open Tasks.
  const names = ["组织连续 7 天不用你催", "分工按负载收紧", "新版任务与文档页可真实使用", "第二个项目接入试用", "对外说明可交付"];
  const checks = ["组织里连续 7 天，没有人需要催着才推进工作；负责人逐日在工作台上能看到每项任务的下一责任。由验收者写结论。", "两个以上职责在同一周内按负载重新分配任务，没有职责被连续三天空等；记录分配理由和结果。", "使用者自己沿三条路径用一遍工作台：打开总览、处理待办、交付一项任务；任何一条卡住就算没到。", "接入第二个项目并跑通第一个任务，从登记到验收全程用工作台完成，不靠手工补记录。", "对外说明初稿经使用者通读，能回答三个常见问题，且没有一处需要口头补充。"];
  const ids = [1, 2, 3, 4, 5].map(n => `7a00000${n}-0000-4000-8000-00000000000${n}`);
  const five = (value: Json) => {
    const base = value.stages.find((stage: Json) => stage.inMainTable);
    const make = (n: number, due: string, tasks: Json, extra: Json = {}) => ({ ...base, id: ids[n - 1], shortName: names[n - 1], dueOn: due, checkMethod: checks[n - 1], status: "accepted_no_tasks", statusLabel: "已接受还没有任务", latestReview: null, tasks, state: "active", inMainTable: true, ...extra });
    const zero = { inProgress: 0, blocked: 0, notStarted: 0, closed: 0, total: 0 };
    const stages = [make(1, "2026-12-02", { inProgress: 2, blocked: 1, notStarted: 0, closed: 0, total: 3 }, { status: "in_progress", statusLabel: "进行中" }), make(2, "2026-12-07", zero), make(3, "2026-12-09", { inProgress: 0, blocked: 0, notStarted: 2, closed: 0, total: 2 }), make(4, "2026-12-14", zero), make(5, "2026-12-16", zero)];
    return { ...value, today: "2026-11-28", timeZone: "Asia/Tashkent", stages, currentStageId: stages[0]!.id, currentNote: null, tasksNoStage: { unowned: 2, declared: 13 } };
  };

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const zones: string[] = [];
    const page = await open("overview", width, height, { projection: five, timeZone: zones });
    const rows = page.locator("[data-daily-milestone]");
    await rows.first().waitFor({ timeout: 15000 });
    assert.deepEqual(await rows.locator("h3").allTextContents(), names);
    assert.match(await rows.nth(1).innerText(), /已接受还没有任务/, "the goal page's word for a milestone with no Tasks");
    assert.ok(zones.length > 0 && zones.every(zone => zone === "Asia/Tashkent"));
    await rows.first().getByRole("link", { name: names[0] }).click();
    await page.locator(`[data-stage-detail="${ids[0]}"]`).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("stage"), ids[0]);
    await clean(page);
  }

  const listed = (value: Json) => {
    const projected = five(value);
    const [waiting, unstarted, working, complete, achieved] = projected.stages;
    return { ...projected, currentStageId: waiting.id, stages: [
      { ...waiting, dueOn: "2026-11-24", status: "overdue_awaiting_review", statusLabel: "已到期待回看" },
      unstarted,
      { ...working, status: "in_progress", statusLabel: "进行中" },
      { ...complete, status: "in_progress", tasks: { ...complete.tasks, closed: 2, total: 2 } },
      { ...achieved, state: "reviewed", status: "achieved", statusLabel: "达成", inMainTable: false },
    ] };
  };
  // The page as the canvas draws it: the goal card (path, counts, what is missing), the chosen milestone open, the others in one panel.
  const goalOutcome = "到 2026-12-10，让试用团队用上 Codex 0.170.0：先验证使用，再登记结果。";
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const page = await journey("", width, height, { projection: listed, goalOutcome });
    const goal = page.locator("[data-goal]");
    await goal.getByRole("heading", { name: "让试用团队用上 Codex 0.170.0", exact: true }).waitFor();
    assert.match(await goal.innerText(), /12-10 到期，还有 12 天/);
    assert.deepEqual(await goal.locator("[data-goal-progress] p span").allTextContents(), ["1 个达成", "2 个等你回看", "1 个在做", "1 个其他状态"]);
    // The path: one node per milestone by due date, filled where every Task is closed.
    const path = goal.locator("[data-figure=waypoints]");
    assert.equal(await path.locator("[data-point]").count(), 5);
    assert.match(await path.getAttribute("aria-label") ?? "", /^5 个里程碑按到期日排开，1 个已达成、2 个等你回看、1 个在做、1 个其他状态；实心表示名下任务全部关闭：/);
    assert.equal(await path.locator("[data-point][data-filled]").count(), 1, "only the milestone whose Tasks are all closed");
    assert.equal(await goal.locator("[data-goal-gap]").count(), 4);
    assert.match(await goal.locator("[data-goal-gaps=review]").innerText(), /还差：你的 2 个回看结论/);
    assert.match(await goal.locator("[data-goal-gaps=working]").innerText(), /2 项任务未关闭（2 项未开始）/);
    assert.equal(await goal.locator("[data-goal-outcome]").isVisible(), false);
    const fullGoal = goal.getByText("展开目标全文", { exact: true });
    await fullGoal.press("Enter");
    assert.equal(await goal.locator("[data-goal-outcome]").innerText(), goalOutcome);
    await fullGoal.press("Enter");
    const rows = page.locator("[data-stage-row]");
    // The chosen one (with no stage in the address: in work first) is the open card, then the rest in the table's order.
    assert.deepEqual(await rows.evaluateAll(items => items.map(item => item.getAttribute("data-stage-row"))), [ids[2], ids[0], ids[3], ids[1], ids[4]]);
    assert.equal(await page.locator("[data-stage-detail]").getAttribute("data-stage-detail"), ids[2]);
    const overdue = rows.nth(1);
    assert.match(await overdue.locator("[data-stage-status]").innerText(), /等你回看/);
    assert.match(await overdue.locator("[data-stage-gap]").innerText(), /过期 4 天；/);
    assert.match(await overdue.locator("[data-stage-task-count]").innerText(), /0\/3/);
    assert.equal(await page.locator("[data-current-mark]").count(), 0, "the overdue current id is kept off the table");
    assert.match(await rows.nth(2).locator("[data-stage-gap]").innerText(), /任务都做完了，等回看结论/);
    assert.match(await rows.nth(3).locator("[data-stage-gap]").innerText(), /还差什么没有登记/);
    const top = await rows.first().evaluate(node => Math.round(node.getBoundingClientRect().top));
    if (width >= 1000) assert.ok(top < height, `the open milestone starts on the first screen at ${width}x${height} (top ${top})`);
    const everything = await page.locator("main").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).innerText).join("\n"));
    assert.doesNotMatch(everything, /Asia\/Tashkent|验证阶梯/);
    // Tasks outside every milestone are counted under the milestone table; the page has no right column to repeat them in.
    assert.match(everything, /未归属的 \d+ 项未关闭任务[\s\S]*明确不属于里程碑 \d+ 项/);
    await overdue.getByRole("link", { name: names[0] }).click();
    const card = page.locator(`[data-stage-detail="${ids[0]}"]`);
    await card.waitFor();
    assert.equal(new URL(page.url()).searchParams.get("stage"), ids[0]);
    assert.match(await card.locator("[data-check-method] p").first().innerText(), /^算做成：组织里连续 7 天/);
    assert.equal(await card.locator("[data-check-method-full]").textContent(), checks[0]);
    const cardText = await card.innerText();
    assert.ok(await card.locator("a[href*='/tasks/']").count() > 0 || /还没有所属任务|没有所属任务|不能断定/.test(cardText), "tasks link or the card says why none is listed");
    const flow = await overflow(page); assert.equal(flow.over <= 0, true); assert.equal(flow.past, 0);
    readings.push({ view: `journey open ${width}x${height}`, scrollOver: flow.over, firstRowTop: top });
    if (shots) await page.screenshot({ path: `${shots}/journey-open-${width}-light.png` });
    await page.reload(); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await card.waitFor();
    if (width >= 1000) {
      const navigation = page.getByRole("complementary", { name: "项目导航" });
      assert.deepEqual(await navigation.locator("a[data-entry][aria-current=page]").evaluateAll((links: Element[]) => links.map(link => link.getAttribute("data-entry"))), ["journey"], "目标与里程碑 is its own entry in the sidebar, and the marked one");
    }
    await clean(page);
  }
  // With the fixture's own milestones, the opened one lists its open Tasks, each with a tag, a link to the task page and whose hands it is in.
  {
    const page = await journey("", 1440, 900);
    const row = page.locator("[data-stage-row]").filter({ hasText: "首个可用版本" }).first();
    if (!(await row.getAttribute("data-stage-detail"))) await row.getByRole("link").first().click();
    const card = page.locator("[data-stage-detail]").filter({ hasText: "首个可用版本" }); await card.waitFor();
    const links = card.locator("[data-stage-task] a[href*='/tasks/']");
    await links.first().waitFor();
    assert.match(await links.first().getAttribute("href") ?? "", new RegExp(`^/p/${projectId}/tasks/[0-9a-f-]+$`));
    assert.ok(await card.locator("[data-stage-task] [data-stage-task-tag]").count() > 0);
    assert.ok(await card.locator("[data-task-responsibility]").count() > 0);
    await clean(page);
  }
  // Unassigned: one select per row; choosing files the Task with task.stage.set, and the row and the count go once the reread shows it owned.
  const commands: Json[] = []; let filed: string | null = null;
  const withUnassigned = (value: Json) => ({ ...value, items: value.items.filter((item: Json) => item.taskId !== filed) });
  const filing = await journey("#unassigned", 1440, 900, { commands, work: withUnassigned, projection: value => { const v = five(value); return filed ? { ...v, tasksNoStage: { ...v.tasksNoStage, unowned: Math.max(0, v.tasksNoStage.unowned - 1) } } : v; } });
  await filing.locator("#unassigned summary").waitFor();
  await filing.locator("[data-unowned-task]").first().waitFor({ timeout: 10000 });
  const before = await filing.locator("[data-unowned-task]").count();
  assert.ok(before > 0, "the fixture has an open Task with no milestone");
  {
    const row = filing.locator("[data-unowned-task]").first();
    filed = await row.getAttribute("data-unowned-task");
    await row.locator("select").selectOption({ index: 1 });
    await filing.locator(`[data-unowned-task="${filed}"]`).waitFor({ state: "detached", timeout: 8000 });
    assert.equal(commands.length, 1);
    assert.equal(commands[0].type, "task.stage.set"); assert.equal(commands[0].taskId, filed); assert.ok(commands[0].stageId); assert.ok(commands[0].reason);
    assert.equal(await filing.locator("[data-unowned-task]").count(), before - 1);
  }
  await clean(filing);
  // No task-write permission: the select is there but disabled, with the reason beside it, and nothing is sent.
  const denied = await journey("#unassigned", 1440, 900, { permissions: [], commands });
  const deniedRow = denied.locator("[data-unowned-task]").first();
  await deniedRow.waitFor({ timeout: 10000 });
  assert.equal(await deniedRow.locator("select").isDisabled(), true);
  assert.match(await deniedRow.innerText(), /没有任务写权限/);
  await clean(denied);

  if (shots) { const { writeFile } = await import("node:fs/promises"); await writeFile(`${shots}/stages-readings.json`, JSON.stringify(readings, null, 1)); }
  assert.deepEqual(errors, []);
});
