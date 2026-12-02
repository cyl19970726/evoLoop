// Built-app regression for 依据与影响's 主正文 row (taskDocuments.ts, TaskBasisTab.tsx/BasisList): the task's own
// content document used to be left out of `taskDocumentIds()`'s read set, so nothing ever populated its entry in
// the shared `reads` map and the row was stuck on "正在读取文档名称…" forever, even though the underlying read
// would have succeeded. `taskDocumentIds()` now includes it, read the same once-per-project way as the fixed
// basis and linked documents. Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
// EVOLOOP_BROWSER_TEST_REQUIRED=1 in CI.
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

test("依据与影响's 主正文 row reads the task's own content document once and shows its name, never stuck on 正在读取", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks, docs } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());

  // The successful case: the row reads the content document's current title and standing, not "正在读取…".
  {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
    const requests: string[] = [];
    page.on("request", request => { const url = request.url(); if (url.includes(`/documents/${docs.taskBody.id}`) && !url.includes("/revisions/")) requests.push(url); });
    await page.goto(`${fixture.base}/p/${projectId}/tasks/${tasks.t1.id}?tab=basis`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    const row = page.locator(`[data-basis-document="${docs.taskBody.id}"]`);
    await row.getByText(docs.taskBody.title, { exact: false }).waitFor();
    assert.doesNotMatch(await row.innerText(), /正在读取文档名称/, "主正文's own document resolves, not stuck loading");
    assert.equal(requests.length, 1, `the content document's own state is read exactly once, not duplicated (saw ${requests.length})`);
    await page.close();
  }

  // The failed case: a 500 on that one document shows "文档名称暂不可读" and a judge-worthy reason, not a blank
  // or permanently-loading row; the read is still attempted exactly once (no silent retry loop).
  {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
    const requests: string[] = [];
    page.on("request", request => { const url = request.url(); if (url.includes(`/documents/${docs.taskBody.id}`) && !url.includes("/revisions/")) requests.push(url); });
    await page.route(new RegExp(`/documents/${docs.taskBody.id}(\\?|$)`), route => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "x" } }) }));
    await page.goto(`${fixture.base}/p/${projectId}/tasks/${tasks.t1.id}?tab=basis`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    const row = page.locator(`[data-basis-document="${docs.taskBody.id}"]`);
    await row.getByText("文档名称暂不可读").waitFor();
    assert.match(await row.innerText(), /无法判断/, "the standing says it cannot be judged, not silently blank");
    assert.doesNotMatch(await row.innerText(), /正在读取文档名称/, "the failed read does not look like it is still loading");
    assert.equal(requests.length, 1, `a failed read is not silently retried in a loop (saw ${requests.length})`);
    await page.close();
  }
});
