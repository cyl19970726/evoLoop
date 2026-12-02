// CI browser test (inventory B15): 统筹安排 when its reads are missing, failed, or kept from before. Neither Tasks nor queues read: no count of
// conflicts, nobody listed as free, an unread row is 任务未读取 and the directory's current work stands in with its source. Tasks back, queues still
// failing: conflicts judged, free capacity still not. A Task reread that fails after an answer: the earlier Tasks stay, labelled 上次读回，当前待核对.
// Moved from arrangement-browser.test.ts (local-only) so CI runs it; it serves the built workbench with its own fixture (arrangement-fixture.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectId, serve } from "./arrangement-fixture.ts";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

async function openBoard(t: { after: (fn: () => unknown) => void }, base: string) {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${base}/p/${projectId}/arrangement`);
  await page.getByLabel("访问令牌").fill("fixture-token");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("heading", { name: "统筹安排" }).waitFor();
  const board = page.getByRole("list", { name: "各智能体的安排" });
  await board.getByRole("link", { name: "前端实现" }).waitFor();
  return { page, board };
}

test("统筹安排 does not conclude from reads that are missing, failed, or kept from before",
  { skip }, async t => {
    assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
    const { base, fail } = await serve(t, { tasks: true, queues: true });
    const { page, board } = await openBoard(t, base);
    const risks = page.getByRole("region", { name: "冲突与风险" });
    const idle = page.getByRole("region", { name: "空闲与过载" });
    const tester = board.locator(":scope > li").filter({ hasText: "测试验收" });
    const reread = page.locator(".arrangement-page > header").getByRole("button", { name: "重新读取" });

    // Neither Tasks nor queues can be read.
    await page.getByText("任务暂不可读取", { exact: true }).waitFor();
    await page.getByText("队列暂不可读取", { exact: true }).waitFor();
    assert.equal((await risks.locator("h2").innerText()).trim(), "冲突与风险", "no count of conflicts from Tasks that were not read");
    assert.match(await risks.innerText(), /任务暂不可读取，无法判断冲突/);
    assert.doesNotMatch(await risks.innerText(), /没有看出冲突/);
    assert.match(await idle.innerText(), /过载无法判断[\s\S]*无法判断谁手上没有任务/);
    assert.equal(await idle.locator("[data-free-list]").count(), 0, "nobody is listed as holding nothing because its work could not be read");
    assert.doesNotMatch(await idle.innerText(), /文档整理/);
    assert.equal((await page.locator("[data-risk-count]").innerText()).replace(/\s+/g, " ").trim(), "冲突与风险 待核对", "no count of conflicts from Tasks that were not read");
    assert.equal(await page.getByRole("region", { name: /没有承接者的任务/ }).count(), 0, "no list of unassigned Tasks from nothing");
    assert.match(await board.locator(":scope > li").filter({ hasText: "文档整理" }).locator("[data-agent-doing]").innerText(), /任务未读取/, "an unread row does not say 没有在做的任务");
    await tester.getByRole("button", { name: "展开测试验收的安排" }).click();
    assert.match(await tester.getByRole("group", { name: "已分派" }).innerText(),
      /回归用例[\s\S]*智能体目录记录：已接手 · 阶段未读取/, "the directory's current work stands in, with its source");
    assert.doesNotMatch(await tester.getByRole("group", { name: "正在做" }).innerText(), /回归用例/);
    assert.match(await tester.getByRole("group", { name: "排队" }).innerText(), /队列未读取/);
    assert.doesNotMatch(await page.locator(".arrangement-page").innerText(), /智能体回报/);

    // Tasks come back, queues still fail: conflicts can be judged, free capacity still cannot.
    fail.tasks = false;
    await reread.click();
    const unassigned = page.getByRole("region", { name: /没有承接者的任务/ });
    await unassigned.waitFor();
    await risks.locator("li").first().waitFor();
    // While the queues are reread they are 正在读取; once the retries fail they are 暂不可读取. Neither is free.
    assert.match(await idle.innerText(), /正在读取队列，暂不能判断谁手上没有任务|队列暂不可读取，无法确认谁手上没有任务/);
    await idle.getByText("队列暂不可读取，无法确认谁手上没有任务。").waitFor();
    assert.doesNotMatch(await idle.innerText(), /文档整理/);
    assert.match((await unassigned.locator("h2").innerText()).replace(/\s+/g, " "), /没有承接者的任务 ?2/);
    assert.match(await unassigned.innerText(), /队列还没读到/);
    assert.doesNotMatch(await tester.innerText(), /智能体目录记录/, "with Tasks read, the directory's current work is not used");

    // Queues come back, then a Task reread fails: the previous Tasks stay, labelled, with no contradicting notice.
    fail.queues = false;
    await reread.click();
    await idle.locator("[data-free-list]").getByText("没有任务", { exact: true }).waitFor();
    fail.tasks = true;
    await reread.click();
    await page.getByText("任务重新读取失败 · 上次读回，当前待核对").waitFor();
    const pageText = await page.locator(".arrangement-page").innerText();
    assert.doesNotMatch(pageText, /任务暂不可读取|任务未读取|智能体目录记录/, "a kept answer is not described as missing");
    assert.match(await unassigned.innerText(), /任务上次读于/);
    assert.match(await page.locator(".arrangement-panel").innerText(), /上次读回，当前待核对/);
    assert.match(await risks.innerText(), /前端实现 同时有 2 项进行中的任务/);
  });
