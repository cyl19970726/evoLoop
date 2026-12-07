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
  type Setup = { projection?: (value: Json) => Json; ladder?: "absent" | "error"; permissions?: string[]; work?: (value: Json) => Json; commands?: Json[]; timeZone?: string[] };
  const ladderRead = new WeakMap<Page, Promise<unknown>>();
  const open = async (path: string, width: number, height: number, setup: Setup = {}, colorScheme: "light" | "dark" = "light"): Promise<Page> => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, locale: "zh-CN", timezoneId: "Asia/Tashkent" });
    await context.addInitScript(() => { try { localStorage.setItem("evoloop.theme", "system"); } catch { /* no storage on this page */ } });   // The app defaults to 深色 (DEC-058); this test picks the theme through colorScheme, so it asks for 跟随系统.
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    await page.route(`${api}/stages/milestones*`, async route => {
      setup.timeZone?.push(new URL(route.request().url()).searchParams.get("timeZone") ?? "");
      const response = await route.fetch(); const value = await response.json();
      await route.fulfill({ response, json: setup.projection ? setup.projection(value) : value });
    });
    if (setup.ladder === "absent") await page.route(`${api}/ladder`, route => route.fulfill({ json: { available: false, source: null, levels: [] } }));
    if (setup.ladder === "error") await page.route(`${api}/ladder`, route => route.fulfill({ status: 409, json: { code: "LADDER_UNREADABLE", message: "路线图读不到" } }));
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
    ladderRead.set(page, page.waitForResponse(response => response.url().includes("/ladder"), { timeout: 20000 }).catch(() => null)); // the ladder has its own read; wait for it before asserting on it
    await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    return page;
  };
  const journey = async (query: string, width: number, height: number, setup: Setup = {}, scheme: "light" | "dark" = "light") => {
    const page = await open(`journey${query}`, width, height, setup, scheme); await page.locator("[data-stages] [data-stage-row]").first().waitFor({ timeout: 15000 }); await ladderRead.get(page); await page.waitForTimeout(150); return page;
  };
  const clean = async (page: Page) => { await page.context().close(); };
  const overflow = (page: Page) => page.evaluate(`({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    past: [...document.querySelectorAll("main *")].filter(e => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 0.5).length })`) as Promise<{ over: number; past: number }>;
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
    assert.match(await rows.nth(1).innerText(), /没人接/);
    assert.ok(zones.length > 0 && zones.every(zone => zone === "Asia/Tashkent"));
    await rows.first().getByRole("link", { name: names[0] }).click();
    await page.getByRole("region", { name: /任务与回看/ }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("stage"), ids[0]);
    await clean(page);
  }

  // 目标与里程碑: the same milestones in full, the detail in place kept in the address, 怎样算到了 and the ladder levels it fills.
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const page = await journey("", width, height, { projection: five });
    assert.equal(await page.locator("[data-stages] [data-stage-row]").count(), 5);
    const first = page.locator("[data-stages] [data-stage-row]").first();
    // The page keeps its table: 怎样算到了 in full, the column header at 1440, the table on the first screen.
    const clamped = await first.evaluate(node => [...node.querySelectorAll("*")].some(e => /line-clamp/.test(e.className?.toString?.() ?? "")));
    assert.equal(clamped, false, "怎样算到了 is not truncated on this page");
    assert.match(await first.innerText(), new RegExp(checks[0]!.slice(0, 20)));
    if (width >= 1000) assert.equal(await page.locator("[data-stages] [data-stage-table] > [aria-hidden]").evaluate(node => getComputedStyle(node).display), "grid", "the table has its column header at 1440");
    const top = await first.evaluate(node => Math.round(node.getBoundingClientRect().top));
    assert.ok(top < height, `the table starts on the first screen at ${width}x${height} (top ${top})`);
    const everything = await page.locator("main, [aria-label='目标与里程碑的信息']").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).innerText).join("\n"));
    assert.doesNotMatch(everything, /推进中|已回看(?!的)/, "the old lifecycle words are not on the page");
    assert.match(everything, /未归属里程碑的任务[\s\S]*未关闭、未归属[\s\S]*明确不属于里程碑/);
    assert.doesNotMatch(everything, /阶段(?!计数)/, "里程碑, never 阶段, for the project's milestones");
    await first.locator("button").click();
    assert.match(page.url(), new RegExp(`\\?stage=${ids[0]}$`));
    const region = page.getByRole("region", { name: /任务与回看/ });
    await region.waitFor();
    const regionText = await region.innerText();
    for (const part of ["任务", "最新回看", "怎样算到了", checks[0]!, "验证阶梯", "M1 可用工作台"]) assert.ok(regionText.includes(part), part);
    // The milestones here are made up, so no Task of the work index belongs to them: the detail says the read was partial rather than "none".
    assert.ok(await region.locator("a[href*='/tasks/']").count() > 0 || /还没有任务|没有读全/.test(regionText), "tasks link to the task page, or the detail says why none is listed");
    assert.equal(await first.locator("button").getAttribute("aria-expanded"), "true");
    const flow = await overflow(page); assert.equal(flow.over <= 0, true); assert.equal(flow.past, 0);
    readings.push({ view: `journey open ${width}x${height}`, scrollOver: flow.over, firstRowTop: top });
    if (shots) await page.screenshot({ path: `${shots}/journey-open-${width}-light.png` });
    await page.reload(); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click(); // the token lives in page memory
    await page.locator("[data-stages] [data-stage-row]").first().waitFor();
    assert.equal(await page.locator("[data-stages] [data-stage-row] button").first().getAttribute("aria-expanded"), "true", "a reload lands on the same open row");
    // The page takes no place in the navigation and highlights 今天, from whose table it is opened.
    if (width >= 1000) {
      const navigation = page.getByRole("complementary", { name: "项目导航" });
      assert.equal(await navigation.getByRole("link", { name: /目标与/ }).count(), 0, "no navigation entry of its own");
      assert.match(await navigation.locator("a[aria-current=page]").first().innerText(), /今天的工作日报/);
    }
    await clean(page);
  }
  // With the fixture's own milestones, an opened row lists its Tasks, each a link to the task page.
  {
    const page = await journey("", 1440, 900);
    const current = page.locator("[data-stages] [data-stage-row][data-current='true']");
    await current.locator("button").click();
    const region = page.getByRole("region", { name: /任务与回看/ }); await region.waitFor();
    const links = region.locator("a[href*='/tasks/']");
    assert.ok(await links.count() > 0, "the opened milestone lists its Tasks");
    assert.match(await links.first().getAttribute("href") ?? "", new RegExp(`^/p/${projectId}/tasks/[0-9a-f-]+$`));
    await clean(page);
  }
  // The whole ladder stays on 目标与里程碑: present, absent (nothing drawn) and unreadable (阶梯读不到).
  const present = await journey("", 1440, 900);
  assert.equal(await present.locator("[data-ladder]").count(), 1);
  assert.match(await present.locator('[data-ladder-level="M0.5"]').innerText(), /未登记/, "a level with no status is marked 未登记");
  await clean(present);
  const absent = await journey("", 1440, 900, { ladder: "absent" });
  assert.equal(await absent.locator("[data-ladder], [data-ladder-error]").count(), 0, "no ladder element when the service says it is not available");
  await clean(absent);
  const noLadder = await journey("", 1440, 900, { ladder: "error" });
  assert.equal(await noLadder.locator("[data-ladder-error]").innerText(), "阶梯读不到");
  await clean(noLadder);
  // The reviewed ones sit in the folded 已回看的里程碑.
  const folded = await journey("", 1440, 900);
  assert.equal(await folded.locator("[data-folded-stages]").count(), 1);
  assert.equal(await folded.locator("[data-folded-stages]").evaluate(node => (node as HTMLDetailsElement).open), false);
  await clean(folded);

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
