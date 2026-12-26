// CI browser test: 团队 when its Task read is missing, failed, or kept from before (it replaces the 统筹安排 one, inventory B15). With no Tasks read
// nothing is counted as 出了状况, no one is said to hold nothing, and the duty rows say the Tasks were not read. Once the Tasks are back the
// unheld Tasks appear; who holds nothing, and how many hold something, are said only once the queues are read too. A reread that fails after an answer keeps the earlier Tasks and says they are from the last read, not that they are missing.
// Serves the built workbench with the arrangement fixture (arrangement-fixture.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectId, serve } from "./arrangement-fixture.ts";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("团队 does not conclude from a Task read that is missing, failed, or kept from before", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { base, fail } = await serve(t, { tasks: true, queues: true });
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto(`${base}/p/${projectId}/team`);
  await page.getByLabel("访问令牌").fill("fixture-token");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("heading", { name: "团队", exact: true }).waitFor();
  const team = page.locator("[data-team-page]");
  const person = (name: string) => team.locator(`[data-team-person="${name}"]`);
  const reread = team.locator("header").getByRole("button", { name: "重新读取" });

  // No Tasks: nothing counted, nobody said to hold nothing.
  await team.getByText("任务这次没有读到", { exact: true }).waitFor({ timeout: 30000 });
  await person("文档整理").waitFor();
  const text = await team.innerText();
  assert.doesNotMatch(text, /手上没有任务。|没有停住的、闲了一天多的|手上有活/, "no conclusion from Tasks that were not read");
  assert.match(await person("文档整理").innerText(), /任务没读到/);
  assert.match(await team.locator("[data-team-duty]").first().innerText(), /任务没读到/);
  assert.match(await team.locator('[data-team-tile]').filter({ hasText: "出了状况" }).innerText(), /—[\s\S]*任务还没读到/);
  assert.equal(await team.locator("[data-team-unheld]").count(), 0, "no 还没人接 list from nothing");

  // Tasks back: counts, holdings and the unheld Tasks appear.
  fail.tasks = false;
  await reread.click();
  await person("前端实现").getByText("新版任务页").waitFor({ timeout: 30000 });
  // The queues are still not read: who has nothing cannot be said, so nobody is said to hold nothing and no number is written.
  await person("文档整理").getByText("排队的任务没读到，说不准手上有什么。").waitFor({ timeout: 30000 });
  assert.doesNotMatch(await team.innerText(), /手上没有任务。|手上有活/, "no conclusion from lines that were not read");
  assert.match(await team.locator("[data-team-duty]").first().innerText(), /任务没读全/);

  // The queues back too: the numbers and the empty hands are said.
  fail.queues = false;
  await reread.click();
  await person("文档整理").getByText("手上没有任务。").waitFor({ timeout: 30000 });
  assert.match(await team.locator("[data-team-sentence]").innerText(), /个手上有活/);
  assert.match(await team.locator("[data-team-flag]").filter({ hasText: "没人接" }).innerText(), /没人接/, "the Tasks nobody holds come up");
  assert.equal(await team.getByText("任务这次没有读到", { exact: true }).count(), 0);

  // A reread that fails keeps the earlier Tasks and says so, without calling them missing.
  fail.tasks = true;
  await reread.click();
  await team.locator("[data-team-tasks-kept]").waitFor({ timeout: 30000 });
  assert.equal(await team.getByText("任务这次没有读到", { exact: true }).count(), 0, "a kept answer is not described as missing");
  assert.ok(await person("前端实现").getByText("新版任务页").isVisible(), "the earlier Tasks stay");
  assert.deepEqual(errors, []);
});
