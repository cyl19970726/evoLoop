// Compare the rendered marks to the design tokens in the built workbench, using the regular demo fixture.
import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const screenshotDir = process.env.EVOLOOP_TASK_STAGE_SCREENSHOT_DIR;

const idle = "--idle";
const closedChip = "color-mix(in srgb, var(--role-ink) 82%, var(--tone-lean))";
const phases = [
  ["unknown", "结果未知", idle],
  ["rework", "待返工", "--danger"],
  ["blocked", "受阻", "--danger"],
  ["awaiting_acceptance", "待验收", "--role-teal"],
  ["awaiting_close", "等关闭", idle],
  ["awaiting_release", "等发布", idle],
  ["awaiting_prerequisite", "等前置", idle],
  ["awaiting_delivery", "待交付", idle],
  ["awaiting_assignment", "待接手", idle],
  ["ready", "可开始", idle],
  ["running", "运行中", "--running"],
  ["unassigned", "未分派", idle],
  ["closed", "已完成", "--done", "done"],
  ["cancelled", "已取消", "--text-muted", "cancelled"],
] as const;

test("task rail, header, facts and table use the phase colours of 统筹安排", {
  skip: !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { projectId, token, id, NOW } = await import(pathToFileURL(join(fixtureDir, "common.mjs")).href);
  const { projection, taskDetail, taskRecord, workIndex } = await import(pathToFileURL(join(fixtureDir, "work.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(join(fixtureDir, "server.mjs")).href);
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  t.after(() => browser.close());

  const samples = phases.map(([phase, label, colour, state], i) => {
    const task = { id: id(240 + i), n: 40 + i, phase, title: `阶段样本 ${label}`, owner: "dev",
      kind: "implementation", state: state ?? "in_progress" };
    const item = { ...projection(task), timing: null };
    return { task, item, label, colour };
  });
  const byId = new Map(samples.map(sample => [sample.task.id, sample]));
  const root = `${fx.base}/p/${projectId}`;
  const api = `/api/projects/${projectId}`;

  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: "dark" });
    await page.clock.setFixedTime(new Date(NOW));
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.route(url => url.pathname.startsWith(`${api}/tasks`) || url.pathname.startsWith(`${api}/work-management/`), async route => {
      const url = new URL(route.request().url());
      const path = url.pathname.slice(api.length);
      const [, , taskId, subresource] = path.split("/");
      const sample = byId.get(path.split("/").at(-1));
      if (path === "/tasks") {
        await route.fulfill({ json: { items: samples.map(({ task }) => taskRecord(task)), nextCursor: null } });
      } else if (path === "/work-management/index" && url.searchParams.get("view") !== "documents") {
        const includeClosed = url.searchParams.get("includeClosed") === "true";
        const items = samples.map(({ item }) => item).filter(item => includeClosed || item.taskState === "in_progress");
        const counts = Object.fromEntries(items.map(item => [item.phase, 1]));
        await route.fulfill({ json: { ...workIndex(), items, total: items.length, counts } });
      } else if (sample && path === `/tasks/${sample.task.id}`) {
        await route.fulfill({ json: taskDetail(sample.task) });
      } else if (path.startsWith("/tasks/") && byId.has(taskId) && ["assignment", "origin", "timing"].includes(subresource)) {
        await route.fulfill({ json: null });
      } else if (sample && path === `/work-management/tasks/${sample.task.id}`) {
        await route.fulfill({ json: sample.item });
      } else {
        await route.continue();
      }
    });

    const open = async (path: string) => {
      await page.goto(`${root}/${path}`);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
    };
    await open("work?state=all");
    const table = page.locator("main tr[data-task-row]");
    await table.first().waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    const values = await page.evaluate((names: string[]) => {
      const probe = document.createElement("span");
      document.body.append(probe);
      const values = Object.fromEntries(names.map(name => {
        probe.style.color = name.startsWith("--") ? `var(${name})` : name;
        return [name, getComputedStyle(probe).color];
      }));
      probe.remove();
      return values;
    }, [closedChip, ...new Set(samples.map(({ colour }) => colour))]);

    const snapshot = async (name: string, focus?: ReturnType<typeof page.locator>) => {
      if (!screenshotDir) return;
      await focus?.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshotDir, `${width}-${name}.png`), animations: "disabled" });
    };
    const mark = "svg, :scope > span[aria-hidden=true]";
    const assertColour = async (locator: ReturnType<typeof page.locator>, colour: string, description: string) => {
      await locator.waitFor({ state: "visible", timeout: 15000 });
      assert.equal(await locator.evaluate((element: Element) => getComputedStyle(element).color), values[colour], `${width} ${description}`);
    };
    const assertTable = async (view: string) => {
      for (const { task, label, colour } of samples) {
        const tag = page.locator(`main tr[data-task-row="${task.id}"] [data-task-phase]`);
        assert.equal(await tag.innerText(), label, `${view}: ${task.phase}`);
        await assertColour(tag.locator(mark), colour, `${view}: ${task.phase}`);
        if (task.state === "in_progress") {
          await assertColour(page.locator(`main [data-phase="${task.phase}"] [data-tone]`).locator(mark), colour, `阶段计数: ${task.phase}`);
        }
      }
    };
    if (width === 390) await page.locator("main [data-task-table=stacked]").waitFor({ timeout: 15000 });
    await assertTable(width === 390 ? "紧凑列表" : "表格");
    if (width === 390) {
      await page.getByRole("navigation", { name: "任务视图" }).getByRole("link", { name: "表格", exact: true }).click();
      await page.locator("main [data-task-table=wide]").waitFor({ timeout: 15000 });
      await assertTable("表格");
    }
    await snapshot("table");

    if (width === 390) await page.getByRole("button", { name: "打开项目导航" }).click();
    for (const { task, label, colour } of samples) {
      const glyph = page.locator(`[data-task-rail] li[data-task-id="${task.id}"] [data-row-glyph] svg`);
      await assertColour(glyph, colour, `左栏图形: ${task.phase}`);
      assert.equal(await glyph.getAttribute("aria-label"), label);
      if (task.phase === "awaiting_acceptance") await snapshot("rail", glyph);
    }
    if (width === 390) await page.getByRole("button", { name: "关闭导航" }).click();

    const navigate = (url: string) => page.evaluate((path: string) => {
      history.pushState(null, "", path);
      dispatchEvent(new PopStateEvent("popstate"));
    }, url);
    for (const { task, label, colour } of samples) {
      await navigate(`${root}/tasks/${task.id}`);
      const facts = page.locator(`[data-task-page="${task.id}"] [data-task-diagnostics] [data-task-phase]`);
      const header = page.locator(`[data-task-page="${task.id}"] [data-task-chip="state"]`);
      const phaseLabel = task.phase === "closed" ? "已关闭" : label;
      // The state chip and the phase sit in 排查信息, behind the page's last line (the canvas drawing of 任务).
      await page.locator(`[data-task-page="${task.id}"] [data-task-more] > summary`).click();
      const diagnostics = page.locator(`[data-task-page="${task.id}"] [data-task-diagnostics] > summary`);
      await diagnostics.click();
      await header.getByText(label, { exact: true }).waitFor({ timeout: 15000 });
      await assertColour(header.locator("svg"), task.phase === "closed" ? closedChip : colour, `详情: ${task.phase}`);
      if (task.phase === "awaiting_acceptance") await snapshot("detail", header);
      await facts.getByText(phaseLabel, { exact: true }).waitFor({ timeout: 15000 });
      await assertColour(facts.locator(mark), colour, `排查信息: ${task.phase}`);
      if (task.phase === "awaiting_acceptance") await snapshot("facts", facts);
      await diagnostics.click();
      await facts.waitFor({ state: "hidden" });
    }

    // Start a fresh document for the regular arrangement fixture after removing the synthetic task responses.
    await page.unrouteAll({ behavior: "wait" });
    await open("arrangement");
    const delivery = page.locator("[data-agent-doing]").filter({ hasText: "验收新版外壳" });
    const markInArrangement = delivery.getByRole("img");
    await assertColour(markInArrangement, idle, "统筹安排 待交付");
    assert.equal(await markInArrangement.getAttribute("aria-label"), "待交付", `${width} 统筹安排阶段名称`);
    await snapshot("arrangement", delivery);
    assert.deepEqual(errors, []);
    await page.context().close();
  }
});
