// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// 统筹安排: the two layers (the Leader's position, one row per business agent that opens to everything it holds), the right column's
// conflicts, links into Tasks and agents, and the narrow layout. Reads that are missing, failed, or kept from before are arrangement-reads-ci-browser (CI).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { agents, id, inDays, internalWords, projectId, serve, stamp, tasks } from "./arrangement-fixture.ts";

// The browser to drive: the same variable as every other browser test (none downloads a browser).
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_ARRANGEMENT_SCREENSHOT_DIR;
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

test("统筹安排 shows who works on what, the unassigned Tasks and the proven conflicts",
  { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE" }, async t => {
    const { base } = await serve(t);
    const { page, board } = await openBoard(t, base);
    await page.getByRole("region", { name: /没有承接者的任务/ }).waitFor();
    const rows = board.locator(":scope > li");
    assert.deepEqual(await rows.evaluateAll(items => items.map(item => item.querySelector("a")?.textContent)), ["前端实现", "后端实现", "测试验收", "文档整理"],
      "the business layer, busiest first, free agents last; the Leader has its own position above");
    const rowOf = (name: string) => rows.filter({ has: page.getByRole("link", { name, exact: true }) });
    const open = async (name: string) => { await rowOf(name).getByRole("button", { name: `展开${name}的安排` }).click(); await rowOf(name).locator("[data-work-detail]").waitFor(); };
    const frontend = rowOf("前端实现");
    assert.match((await frontend.locator("[data-agent-doing]").innerText()).replace(/\s+/g, " "), /新版任务页 同时做 2 项 · 另有 1 项/, "one line: the first task in progress, and how many more");
    await open("前端实现");
    assert.match(await frontend.getByRole("group", { name: "正在做" }).innerText(), /新版任务页[\s\S]*P1[\s\S]*新版文档页/);
    const tester = rowOf("测试验收");
    assert.match((await tester.locator("[data-agent-doing]").innerText()).replace(/\s+/g, " "), /回归用例 另有 1 项/);
    assert.equal(await tester.locator("[data-agent-doing] svg").first().getAttribute("aria-label"), "待验收",
      "a Task waiting for acceptance is not shown as in progress, whatever the directory's current work says");
    await open("测试验收");
    assert.match(await tester.getByRole("group", { name: "排队" }).innerText(), /整理旧文档[\s\S]*第 1 位 · 暂停中/, "queued work shows under its agent");
    assert.match(await tester.getByRole("group", { name: "已分派" }).innerText(), /回归用例[\s\S]*待验收/);
    assert.doesNotMatch(await tester.getByRole("group", { name: "正在做" }).innerText(), /回归用例/);
    const writer = rowOf("文档整理");
    assert.match(await writer.locator("[data-agent-doing]").innerText(), /没有在做的任务/);
    assert.equal(await writer.locator("[data-agent-detail-toggle]").count(), 0, "entries of a queue not yet adopted are not queued work: the agent holds nothing");
    assert.doesNotMatch(await writer.innerText(), /新版文档页/);
    const unassigned = page.getByRole("region", { name: /没有承接者的任务/ });
    const unassignedText = await unassigned.innerText();
    assert.match(unassignedText, /验收新版外壳[\s\S]*等验收者核对交付与实际使用/);
    assert.doesNotMatch(unassignedText, /整理旧文档|等 Leader 指定承接的智能体/, "the held queue entry already has a place");
    assert.doesNotMatch(unassignedText, internalWords, "the server's next action for agents is not shown to people");
    assert.doesNotMatch(await page.locator(".arrangement-page").innerText(), internalWords);
    assert.doesNotMatch(await page.locator(".arrangement-page").innerText(), /智能体回报/);
    assert.match(await page.locator(".arrangement-page p", { hasText: "条待处理消息" }).innerText(),
      /项目里：3 条待处理消息 · 1 个待答问题 · 2 项待验收/, "the directory's project-wide counts stay visible");
    // The system layer: the Leader's position with the way into its conversation, and the two empty seats.
    const system = page.locator("[data-team-layer=system]");
    assert.deepEqual(await system.locator("[data-system-slot]").evaluateAll(slots => slots.map(slot => slot.getAttribute("data-system-slot"))), ["held", "empty", "empty"]);
    await page.getByRole("link", { name: "与 Leader 对话" }).waitFor();
    assert.equal(await page.getByRole("link", { name: "与 Leader 对话" }).getAttribute("href"),
      `/p/${projectId}/sessions?${new URLSearchParams({ session: `owned:${id(1)}`, return: `/p/${projectId}/arrangement`, actor: "reader" })}`,
      "the agent page offers 返回统筹安排");
    await page.getByText("系统还没有标出哪份文档是当前的编排总览").waitFor();

    const risks = page.getByRole("region", { name: "冲突与风险" });
    await risks.waitFor();
    // One line each, as the drawing writes them: the evidence behind a risk is the row's hover hint and the end of its link's name.
    const said = await risks.locator("li[data-risk]").evaluateAll((items: HTMLElement[]) => items.map(item => {
      const link = item.querySelector("a")!, detail = link.querySelector<HTMLElement>("[data-risk-detail]");
      const title = [...link.childNodes].filter(node => node !== detail).map(node => node.textContent).join("");
      return { title, detail: detail?.textContent?.replace(/^，/, "") ?? null, hint: item.getAttribute("title"), height: Math.round(item.getBoundingClientRect().height),
        cut: getComputedStyle(link).whiteSpace === "nowrap" };
    }));
    for (const row of said) {
      assert.equal(row.hint, row.detail ? `${row.title}：${row.detail}` : row.title, `the hint is the sentence and its evidence (${row.title})`);
      assert.ok(row.height <= 46 && row.cut, `one line (${row.title}: ${row.height}px)`);
    }
    assert.ok(said.some(row => row.detail), "the evidence is still there, one step away");
    assert.deepEqual(said.map(row => row.title), [
      "前端实现 同时有 2 项进行中的任务",
      "「事件流接口」已开始，但依赖还没通过验收",
      "「验收新版外壳」待验收，但下一责任未登记",
      "「整理旧文档」已过截止时间",
    ]);
    assert.equal(await risks.locator("li [data-icon]").count(), 4, "every risk has the icon of its kind");
    assert.doesNotMatch(await risks.innerText(), internalWords);
    const idle = page.getByRole("region", { name: "空闲与过载" });
    assert.match(await idle.innerText(), /个空闲，1 个过载。[\s\S]*前端实现[\s\S]*同时做 2 项[\s\S]*手上没有任务的[\s\S]*文档整理[\s\S]*没有任务/);
    assert.doesNotMatch(await idle.locator("[data-free-list]").innerText(), /统筹/, "the Leader is not counted as free capacity");
    // 空闲 is the same number on the card and in the right column: agents by their state.
    const idleCount = /(\d+) 个空闲/.exec(await idle.locator("[data-idle-line]").innerText())![1];
    assert.match((await page.locator("[data-team-card=state]").innerText()).replace(/\s+/g, " "), new RegExp(`${idleCount} 空闲`));
    assert.match(await page.getByRole("region", { name: "截止临近" }).innerText(), /新版任务页/);
    assert.equal(await page.locator("[data-shell=frame] a[aria-current=page]", { hasText: "统筹安排" }).count(), 1,
      "the inner rail marks 统筹安排 as the current item");
    if (shots) await page.screenshot({ path: `${shots}/arrangement-1440.png` });

    // A Task link opens the Task; back returns to the board.
    await board.getByRole("link", { name: "事件流接口" }).click();
    await page.waitForURL(new RegExp(`/p/${projectId}/tasks`));
    await page.goBack();
    await page.getByRole("heading", { name: "统筹安排" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "统筹安排" }).isVisible(), true);

    await page.setViewportSize({ width: 1024, height: 800 });
    await page.getByRole("region", { name: "冲突与风险" }).waitFor({ state: "hidden" });
    if (shots) await page.screenshot({ path: `${shots}/arrangement-1024.png` });
    await page.getByRole("button", { name: "展开右栏" }).click();
    await page.getByRole("region", { name: "冲突与风险" }).waitFor({ state: "visible" });
    if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/arrangement-1024-panel.png` }); }
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 390, height: 844 });
    const main = page.locator(".arrangement-page");
    assert.equal(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, "no horizontal overflow at 390px");
    const narrowFirst = await rows.first().innerText();
    assert.match(narrowFirst, /前端实现[\s\S]*运行中[\s\S]*新版任务页/, "a narrow row keeps who, the state and what it does");
    assert.match(await rows.last().innerText(), /没有在做的任务/);
    if (shots) await page.screenshot({ path: `${shots}/arrangement-390.png`, fullPage: true });
  });
