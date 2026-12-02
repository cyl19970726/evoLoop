// Built-app regression that runs in CI (the `browser` job in .github/workflows/app.yml): several of 任务's own
// draft-conformance fixes that had no guard before (task 9e45cd20's D3's acceptance review demonstrated this by
// reverting each change in a copy and finding test:browser still all-green). Needs the built workbench and
// EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH (or the older
// EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE) points at a browser Playwright did not download itself. CI sets the module,
// so a missing module there is a failure, not a skip (EVOLOOP_BROWSER_TEST_REQUIRED=1).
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

test("the task rail: an unselected row's title is the secondary colour, and 例行 only replaces a generic icon, never a specific one", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  // t8 ("整理旧文档") is a daily-schedule task (noStage) already generic (可开始，the circle); force its phase to
  // running for one more case, same task, same 例行 marking, but a state with its own shape (task 9e45cd20's D3).
  await page.route(new RegExp(`/api/projects/${projectId}/work-management/index`), async route => {
    const response = await route.fetch(); const value = await response.json();
    await route.fulfill({ response, json: { ...value, items: value.items.map((item: { taskId: string; phase: string }) =>
      item.taskId === tasks.t8.id ? { ...item, phase: "running" } : item) } });
  });
  await page.goto(`${fixture.base}/p/${projectId}/work`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  const rail = page.locator("[data-task-rail]");
  await rail.locator("li[data-task-id]").first().waitFor();

  // Row size and padding (design drawing WorkE's `.task`): icon/title padding 9/10, icon top-aligned with the
  // title's own first line (not the field default's py-2 px-3, items-center: 8/12, icon centred on the whole row).
  // Height follows the drawing's own two rows (66 with a chip in the second line, 58 with only plain text there —
  // not a uniform 62), so the gap to the next row's top varies with the row's own height.
  const railBoxes = await rail.locator("li[data-task-id]").evaluateAll(lis => lis.map(li => {
    const node = li.querySelector("a, button, div")!;
    const r = node.getBoundingClientRect(); const s = getComputedStyle(node);
    const title = li.querySelector("[data-row-title]")!.getBoundingClientRect();
    const icon = li.querySelector("[data-row-glyph]")!.getBoundingClientRect();
    return { top: r.top, height: Math.round(r.height), paddingTop: s.paddingTop, paddingLeft: s.paddingLeft,
      hasChip: !!li.querySelector("[data-row-chip]"), titleTop: Math.round(title.top), iconTop: Math.round(icon.top) };
  }));
  assert.ok(railBoxes.length >= 2, "more than one rail row to measure the gap between");
  assert.ok(railBoxes.some(box => box.hasChip) && railBoxes.some(box => !box.hasChip), "both kinds of row (with and without a chip in the second line) are on screen to compare");
  for (const box of railBoxes) {
    assert.equal(box.height, box.hasChip ? 66 : 58, `a rail row ${box.hasChip ? "with" : "without"} a chip is ${box.hasChip ? 66 : 58}px (the drawing's own number), not the field default's uniform 62`);
    assert.deepEqual([box.paddingTop, box.paddingLeft], ["9px", "10px"], "9/10 padding, not the field default's 8/12");
    assert.equal(box.iconTop, box.titleTop, "the icon is top-aligned with the title's own first line, not centred on the whole row");
  }
  for (let i = 1; i < railBoxes.length; i++) assert.equal(Math.round(railBoxes[i]!.top - railBoxes[i - 1]!.top), railBoxes[i - 1]!.height + 2, "row to row: the previous row's own height plus the rail's 2px gap");

  // A row not currently open keeps the secondary colour (TX2), full colour only for the one open (design drawing WorkE).
  const unselectedTitle = rail.locator(`li[data-task-id]:not(:has(a[aria-current=page])) [data-row-title]`).first();
  await unselectedTitle.waitFor();
  assert.equal(await unselectedTitle.evaluate(node => getComputedStyle(node).color), "rgb(181, 188, 200)", "an unselected row's title is text-text-secondary");

  // Running (a state with its own shape) must keep that shape, not the generic 例行 cycle (task 9e45cd20's D3);
  // 例行 is not lost either way — it still shows in the row's second line.
  const routineRow = rail.locator(`li[data-task-id="${tasks.t8.id}"] [data-row-glyph]`);
  await routineRow.waitFor();
  assert.notEqual(await routineRow.getAttribute("data-row-glyph"), "cycle", "a running routine task keeps its own shape, not the generic 例行 cycle");
  assert.equal(await routineRow.getAttribute("title"), "运行中", "and its label is the plain state, not padded with 例行");
  await rail.locator(`li[data-task-id="${tasks.t8.id}"] [data-row-outside]`).filter({ hasText: "例行" }).waitFor();
  await page.unroute(new RegExp(`/api/projects/${projectId}/work-management/index`));

  // awaiting_assignment (待接手) draws its icon as a circle too (a phaseGlyph override, not the generic idle tone) —
  // the rule must tell this apart from 待办/可开始 by the status itself, not by the shape its icon happens to share.
  const page3 = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
  await page3.route(new RegExp(`/api/projects/${projectId}/work-management/index`), async route => {
    const response = await route.fetch(); const value = await response.json();
    await route.fulfill({ response, json: { ...value, items: value.items.map((item: { taskId: string; phase: string }) =>
      item.taskId === tasks.t8.id ? { ...item, phase: "awaiting_assignment" } : item) } });
  });
  await page3.goto(`${fixture.base}/p/${projectId}/work`);
  await page3.getByLabel("访问令牌").fill(token); await page3.getByRole("button", { name: "进入", exact: true }).click();
  const rail3 = page3.locator("[data-task-rail]");
  const awaitingRow = rail3.locator(`li[data-task-id="${tasks.t8.id}"] [data-row-glyph]`);
  await awaitingRow.waitFor();
  assert.notEqual(await awaitingRow.getAttribute("data-row-glyph"), "cycle", "待接手 keeps its own shape too, not the generic 例行 cycle");
  assert.equal(await awaitingRow.getAttribute("title"), "待接手", "and its label is the plain state, not padded with 例行");
  await page3.context().close();

  // Unpatched: the same task, back to its real phase (可开始，the generic circle) — now 例行 does take over the icon.
  const page2 = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
  await page2.goto(`${fixture.base}/p/${projectId}/work`);
  await page2.getByLabel("访问令牌").fill(token); await page2.getByRole("button", { name: "进入", exact: true }).click();
  const rail2 = page2.locator("[data-task-rail]");
  const genericRow = rail2.locator(`li[data-task-id="${tasks.t8.id}"] [data-row-glyph]`);
  await genericRow.waitFor();
  assert.equal(await genericRow.getAttribute("data-row-glyph"), "cycle");
  assert.equal(await genericRow.getAttribute("title"), "例行，可开始");
  await page2.context().close();
  assert.deepEqual(errors, []);
});

test("the task page: 完成条件/正文/进展与讨论 are 15px/600, the current revision stays collapsed until opened, a stale related document warns in the row itself, and the page's own padding is 26/40/40", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${fixture.base}/p/${projectId}/tasks/${tasks.t1.id}`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: tasks.t1.title }).waitFor();
  const main = page.locator(`[data-task-page="${tasks.t1.id}"]`);

  // Section headers: the drawing's 15px/600 (text-figure), not the page title's 20px (task 9e45cd20's D3).
  for (const name of ["完成条件", "正文", "进展与讨论"]) {
    const heading = main.getByRole("heading", { level: 2, name });
    await heading.waitFor();
    assert.deepEqual(await heading.evaluate(node => { const s = getComputedStyle(node); return [s.fontSize, s.fontWeight]; }), ["15px", "600"], `${name}: 15px/600`);
  }

  // VersionFacts (当前版本, 固定依据, 历史修订与决定…) is in the right column, not the centre.
  const facts = page.getByRole("complementary", { name: "右栏" }).locator(`[data-task-facts="${tasks.t1.id}"]`);

  // The current revision stays one collapsed line until opened (the card it used to be is what opens now).
  const versionTrigger = facts.getByRole("button", { name: "当前修订，点开看历史" });
  await versionTrigger.waitFor();
  assert.equal(await versionTrigger.getAttribute("data-state"), "closed", "collapsed by default");
  assert.equal(await facts.getByText("历史修订与决定").count(), 0, "its content is not shown until opened");
  await versionTrigger.click();
  await facts.getByText("历史修订与决定").waitFor();
  assert.equal(await versionTrigger.getAttribute("data-state"), "open");

  // 关联文档: a document whose task-fixed revision has since moved on warns in the row itself (text + icon, not only
  // the hover title, so it is also part of the row's own accessible name), not merely the row's tooltip.
  const documents = facts.getByRole("region", { name: "关联文档" });
  const ruleRow = documents.locator("li").filter({ hasText: "对账规则" });
  await ruleRow.waitFor();
  assert.match(await ruleRow.innerText(), /有新版/, "visible in the row, not only its hover title");
  assert.equal(await ruleRow.locator(".text-warning").count() > 0, true, "drawn as a warning");

  // 关联文档's rows (one flat list in the drawing, 44px each, 2px apart — `role="group"` only tells a screen reader
  // which kind a row is, it is not a second visual gap stacked on top of the one between rows).
  const docRows = documents.locator("ul > li");
  const boxes = await docRows.evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { top: r.top, height: r.height }; }));
  assert.ok(boxes.length >= 2, "t1 has more than one related document to measure the gap between");
  for (const box of boxes) assert.equal(box.height, 44, "a row is the drawing's 44px, not the field default's 48px");
  for (let i = 1; i < boxes.length; i++) assert.equal(boxes[i]!.top - boxes[i - 1]!.top, 46, "46px row to row, same whether or not the two rows are the same kind");

  // The page's own content column: 26px top, 40px either side and at the bottom (design drawing WorkE), no mx-auto centring.
  assert.deepEqual(await main.evaluate(node => { const s = getComputedStyle(node); return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft]; }),
    ["26px", "40px", "40px", "40px"]);
  assert.deepEqual(errors, []);
});
