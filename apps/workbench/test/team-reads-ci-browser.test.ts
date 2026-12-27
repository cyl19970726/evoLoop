// CI browser test: 团队 when its Task read is missing, failed, or kept from before (it replaces the 统筹安排 one, inventory B15). With no Tasks read
// nothing is counted as 出了状况, no one is said to hold nothing, and the duty rows say the Tasks were not read. Once the Tasks are back the
// unheld Tasks appear; who holds nothing, and how many hold something, are said only once the queues are read too. A reread that fails after an answer keeps the earlier Tasks and says they are from the last read, not that they are missing.
// Serves the built workbench with the arrangement fixture (arrangement-fixture.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectId, serve, tasks } from "./arrangement-fixture.ts";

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
  // Nor is it said that nobody takes a task no one is assigned to: it may be waiting in a line.
  await team.locator("[data-team-queues-unread]").waitFor({ timeout: 30000 });
  assert.equal(await team.locator('[data-team-flag="none"]').count(), 0);
  assert.match(await team.locator("[data-team-tile]").filter({ hasText: "出了状况" }).innerText(), /—[\s\S]*排队情况没读到/, "no 0 while it is not known who is taken");
  assert.equal(await team.getByText("任务这次没有读到", { exact: true }).count(), 0);

  // The queues back too: the numbers and the empty hands are said.
  fail.queues = false;
  await reread.click();
  await person("文档整理").getByText("手上没有任务。").waitFor({ timeout: 30000 });
  assert.match(await team.locator("[data-team-sentence]").innerText(), /个手上有活/);

  // A reread that fails keeps the earlier Tasks and says so, without calling them missing.
  fail.tasks = true;
  await reread.click();
  await team.locator("[data-team-tasks-kept]").waitFor({ timeout: 30000 });
  assert.equal(await team.getByText("任务这次没有读到", { exact: true }).count(), 0, "a kept answer is not described as missing");
  assert.ok(await person("前端实现").getByText("新版任务页").isVisible(), "the earlier Tasks stay");
  assert.deepEqual(errors, []);
});

test("团队 calls no task 没人接 while the queues are not read, and splits them once they are", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  // Two tasks of one duty with no one assigned: 整理旧文档 waits in another agent's line (the fixture's queue holds it); 验收新版外壳 was sent back
  // two days ago and is in no line. While the queues are not read the page cannot tell them apart.
  Object.assign(tasks.find(task => task.title === "整理旧文档")!, { owner: "文档整理-role" });
  Object.assign(tasks.find(task => task.title === "验收新版外壳")!,
    { owner: "文档整理-role", phase: "rework", timing: { current: { elapsedMs: 2 * 86_400_000 } } });
  const { base, fail } = await serve(t, { tasks: false, queues: true });
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto(`${base}/p/${projectId}/team`);
  await page.getByLabel("访问令牌").fill("fixture-token");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  const team = page.locator("[data-team-page]");
  const unheld = team.locator("[data-team-unheld]");

  // The sentence comes only after the queue read has failed for good.
  await team.locator("[data-team-queues-unread]").waitFor({ timeout: 30000 });
  await unheld.getByText("整理旧文档").waitFor({ timeout: 30000 });
  assert.match(await unheld.innerText(), /排队没读到/);
  await unheld.getByText("验收新版外壳").waitFor();
  assert.doesNotMatch(await team.innerText(), /没人接|指定人|没有出状况的/);
  // The tile counts the return it can tell, and says the queues are missing from that count.
  assert.match(await team.locator("[data-team-tile]").filter({ hasText: "出了状况" }).innerText(), /1[\s\S]*被打回[\s\S]*排队情况没读到/);

  // The queues back, read again from that sentence: the one in a line leaves the list, the other is now said to have nobody.
  fail.queues = false;
  await team.locator("[data-team-queues-unread]").getByRole("button", { name: "重读" }).click();
  await team.locator('[data-team-flag="none"]').waitFor({ timeout: 30000 });
  await unheld.getByText("整理旧文档").waitFor({ state: "detached", timeout: 30000 });
  assert.match(await unheld.innerText(), /还没人接[\s\S]*验收新版外壳[\s\S]*等统筹指定人/);
  assert.equal(await team.locator("[data-team-queues-unread]").count(), 0);
  assert.deepEqual(errors, []);
});
