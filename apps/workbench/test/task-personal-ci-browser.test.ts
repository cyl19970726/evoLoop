import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
const skip = !required && !modulePath && "Build the workbench and set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";

test("a personal handoff follows its recipient from the list to the task and back to the dispatcher", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
  const { startFixtureServer } = await import(pathToFileURL(fixtureDir + "/server.mjs").href);
  const { actorId, projectId, token } = await import(pathToFileURL(fixtureDir + "/common.mjs").href);
  const { personalTask, projection, taskDetail } = await import(pathToFileURL(fixtureDir + "/work.mjs").href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  const base = "**/api/projects/" + projectId;
  const url = fixture.base + "/p/" + projectId;
  const id = personalTask.id;
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, locale: "zh-CN" });
    page.setDefaultTimeout(7000);
    const detail = taskDetail(personalTask);
    const item = projection(personalTask);
    let partial = false;
    await page.route(base + "/tasks?limit=50", async route => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, items: [detail.task, ...body.items] } });
    });
    await page.route(base + "/work-management/index?view=tasks&*", async route => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, partial, total: body.total + 1, items: [item, ...body.items] } });
    });
    await page.route(base + "/tasks/" + id, route => route.fulfill({ json: detail }));
    await page.route(base + "/work-management/tasks/" + id, route => route.fulfill({ json: item }));
    await page.route("**/api/commands", route => {
      const c = route.request().postDataJSON();
      return route.fulfill({ json: { status: "rejected", operationId: c.operationId, code: "FIXTURE_READ_ONLY", message: "只读演练" } });
    });
    async function open(path: string) {
      await page.goto(url + path);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
    }
    await open("/work");
    const row = page.locator('[data-task-row="' + id + '"]');
    await row.locator("[data-task-responsibility]").getByText(/^等我提交证据/).waitFor();
    assert.doesNotMatch(await row.innerText(), /还没人/);
    await row.locator("a[data-row-title]").click();
    const brief = page.locator("[data-task-brief]");
    const card = page.getByRole("region", { name: "个人交接" });
    await brief.getByText(/^等我提交证据/).waitFor();
    assert.equal(await page.locator("[data-task-relay]").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    async function respond(action: string, version: number) {
      await card.getByRole("textbox").fill("核对过测试路径");
      const [req] = await Promise.all([page.waitForRequest("**/api/commands"), card.getByRole("button", { name: /提交回应|退回旧版交接/ }).click()]);
      const c = req.postDataJSON();
      assert.deepEqual([c.type, c.taskId, c.expectedVersion, c.action, c.evidence],
        ["task.handoff.respond", id, version, action, "核对过测试路径"]);
      await card.getByText(/只读演练/).first().waitFor();
    }
    await respond("submit", 2);
    const change = (state: string, version: number, extra = {}) => {
      detail.personalHandoff = { ...detail.personalHandoff, state, version, ...extra };
      item.personalHandoff = { ...detail.personalHandoff };
    };
    change("assigned", 3);
    item.phase = "awaiting_assignment";
    await open("/tasks/" + id);
    await brief.getByText(/^等我确认接手/).waitFor();
    const facts = page.locator('[aria-label="状态与下一步"]').first();
    await facts.getByText("等待指定成员接手", { exact: false }).first().waitFor({ state: "attached" });
    assert.doesNotMatch(await facts.textContent() ?? "", /等承接的智能体确认接手/);
    await respond("accept", 3);
    change("assigned", 4, { taskRevisionId: "superseded" });
    item.phase = "blocked";
    await open("/tasks/" + id);
    await brief.getByText(/任务已改版/).waitFor();
    assert.equal(await card.getByRole("radio").count(), 0);
    await respond("return", 4);
    change("submitted", 5, { taskRevisionId: detail.task.currentRevisionId, recipientActorId: "chen-pm", assignedBy: actorId });
    item.personalHandoff.reviewBy = actorId;
    item.phase = "unassigned";
    await open("/work");
    const list = page.locator("[data-task-list]");
    const review = list.getByRole("button", { name: /待我核对\s*1/ });
    await review.click();
    await page.waitForFunction(() => location.search.includes("scope=review"));
    assert.equal(await review.getAttribute("aria-pressed"), "true");
    await list.getByRole("heading", { name: /等我核对提交的证据/ }).waitFor();
    assert.equal(await list.locator("[data-task-row]").count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await row.locator("a[data-row-title]").click();
    await brief.getByText(/^等我核对提交的证据/).waitFor();
    assert.match(page.url(), /[?&]scope=review/);
    await facts.getByText("待派单人核对").first().waitFor({ state: "attached" });
    assert.doesNotMatch(await facts.textContent() ?? "", /未分派|待分派/);
    await card.getByText("查看提交的证据").click();
    assert.equal(await card.getByRole("textbox").count(), 0);
    assert.doesNotMatch(await brief.innerText(), /验收通过|还没人/);
    await page.getByRole("navigation", { name: "任务视图" }).getByRole("link", { name: "任务列表" }).click();
    await row.waitFor();
    assert.equal(await review.getAttribute("aria-pressed"), "true");
    assert.equal(await list.locator("[data-task-row]").count(), 1);
    await review.click();
    await page.waitForFunction(() => !location.search.includes("scope="));
    assert.ok(await list.locator("[data-task-row]").count() > 1);

    // Unread rows are not a zero. A subsequent complete read can clear the pending review.
    delete item.personalHandoff.reviewBy;
    partial = true;
    await open("/work?scope=review");
    await list.getByRole("button", { name: /待我核对\s*待查/ }).waitFor();
    await list.getByText(/个人交回信息尚未读全/).waitFor();
    assert.equal(await list.getByText("没有匹配项").count(), 0);
    partial = false;
    await list.getByRole("button", { name: "重新读取交接" }).click();
    await list.getByRole("button", { name: /待我核对\s*0/ }).waitFor();
    await list.getByText("没有匹配项").waitFor();
    await page.close();
  }
});
