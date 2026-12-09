import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("task prose opens written links in the signed-in page and keeps fixed revisions", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token, id } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { nowTasks, docs } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist);
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const project = `/p/${projectId}`;
  const target = `${project}/tasks/${nowTasks.d.id}`;
  const report = `${project}/documents/${docs.report.id}?revision=${docs.report.rev}`;
  const missing = `${project}/tasks/${id(986)}`;
  const markdown = (name: string, path: string) => `[${name}](http://127.0.0.1:4318${path})`;
  for (const key of ["a", "g"]) {
    await page.route(`**/api/projects/${projectId}/tasks/${nowTasks[key].id}`, async route => {
      const response = await route.fetch();
      const value = await response.json();
      value.task.content = `为什么做：参见${markdown("原任务", target)}、${markdown("阶段报告", report)}和${markdown("旧任务", missing)}。编号 ${id(777)}。另见[外部说明](https://example.test/guide)。`;
      value.proposal = { ...value.proposal, evidence: `依据${markdown("来源文档", report)}。第二句话。` };
      value.task.acceptance = `1. 对照${markdown("条件文档", report)}。\n2. 确认结果。`;
      if (key === "a") {
        value.observations[0].result = "notUsed";
        value.observations[0].reason = `打回原因：详见${markdown("审阅记录", report)}。下一句。`;
      } else value.closures = [{ actorId: "leader", createdAt: value.revision.createdAt,
        deliveryId: null, reason: `已对照${markdown("关闭依据", report)}。` }];
      await route.fulfill({ response, json: value });
    });
  }
  const open = async (key: string) => {
    await page.goto(`${fixture.base}${project}/tasks/${nowTasks[key].id}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("[data-task-why] a").first().waitFor();
  };
  await open("a");
  const why = page.locator("[data-task-why]:visible");
  assert.deepEqual(await why.getByRole("link").allTextContents(), ["原任务", "阶段报告", "旧任务", "外部说明"]);
  assert.equal(await why.getByRole("link", { name: "外部说明" }).getAttribute("href"), "https://example.test/guide");
  assert.doesNotMatch(await why.innerText(), /\[|https?:|[a-f\d]{8}-[a-f\d]{4}-/i);
  const initialDocument = await page.evaluate(() => performance.timeOrigin);
  for (const [selector, name] of [
    ["[data-task-origin]", "来源文档"], ["[data-condition-number]", "条件文档"],
    ["[data-task-last-step]", "审阅记录"], ["[data-condition-verdict]", "审阅记录"],
  ] as const) {
    const link = page.locator(selector + ":visible").getByRole("link", { name });
    assert.equal(await link.getAttribute("href"), report);
    await link.click();
    await page.waitForURL(fixture.base + report);
    assert.equal(await page.evaluate(() => performance.timeOrigin), initialDocument);
    await page.goBack();
  }
  for (const [label, path] of [["原任务", target], ["阶段报告", report], ["旧任务", missing]]) {
    await why.getByRole("link", { name: label }).click();
    await page.waitForURL(fixture.base + path);
    if (path === target) await page.getByRole("heading", { name: nowTasks.d.title, exact: true }).waitFor();
    if (path === missing) await page.getByText("任务读取失败", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => performance.timeOrigin), initialDocument);
    assert.equal(await page.getByLabel("访问令牌").count(), 0);
    await page.goBack();
  }
  await page.route(`**/documents/${docs.report.id}/revisions/${docs.report.rev}`, route =>
    route.fulfill({ status: 403, json: { code: "FORBIDDEN", message: "forbidden" } }));
  await why.getByRole("link", { name: "阶段报告" }).click();
  // A fresh document query may reuse the earlier successful read; open another browser document to exercise denial.
  await page.reload();
  await page.getByLabel("访问令牌").fill(token);
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByText(/当前身份无权读取该文档/).waitFor();
  await open("g");
  const closure = page.locator("[data-task-closure]").getByRole("link", { name: "关闭依据" });
  const closedDocument = await page.evaluate(() => performance.timeOrigin);
  await closure.click();
  await page.waitForURL(fixture.base + report);
  assert.equal(await page.evaluate(() => performance.timeOrigin), closedDocument);
});
