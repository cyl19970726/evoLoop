// Built-app regression for the task list of step 7 (docs/frontend/core-layout-design.md): the rail's rows (a glyph, the title, one chip and the duty's name),
// the scope switch, the 里程碑 filter that writes and clears `?milestone=`, the count beside 任务, the milestone label on /work, the table header's counts
// following the filter, and the filter line said once. Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const repo = resolve(import.meta.dirname, "../../..");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("the task list: rail rows, scope switch, milestone filter, the count beside 任务, and the milestone label and counts on /work", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { projectId, token, actorId } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/common.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/server.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist")); t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];
  const api = `**/api/projects/${projectId}`;
  type Setup = { work?: (value: Json, cursor: string | null) => Json | null };
  const open = async (path: string, width: number, setup: Setup = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Tashkent" });
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    if (setup.work) await page.route(`${api}/work-management/index*`, async route => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      const response = await route.fetch(); const value = setup.work!(await response.json(), cursor);
      if (value === null) await route.fulfill({ status: 409, json: { code: "UNREADABLE", message: "读不到" } }); else await route.fulfill({ response, json: value });
    });
    await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("[data-task-rail] li[data-task-id]").first().waitFor({ timeout: 15000 });
    return page;
  };
  const rail = "[data-task-rail]";
  const rows = (page: Awaited<ReturnType<typeof open>>) => page.locator(`${rail} li[data-task-id]`);
  const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
  // The filter's milestone options come from a read of their own, later than the first row: wait for one before reading or choosing them.
  const milestoneSelect = async (page: Awaited<ReturnType<typeof open>>) => {
    const select = page.getByRole("combobox", { name: "里程碑筛选" });
    await select.locator('option:not([value=""]):not([value="none"])').first().waitFor({ state: "attached", timeout: 15000 });
    return select;
  };
  const reader = (value: Json) => ({ ...value, items: value.items.map((item: Json) => item.phase === "awaiting_acceptance"
    ? { ...item, responsible: { kind: "user", id: actorId, label: "你" } } : item.stageOwnership?.state === "none" && /巡检/.test(item.title) ? { ...item, stageOwnership: { state: "unassigned", reason: null } } : item) });

  // 1. The rows: a glyph named by the state, the title, then one chip (or words) and the duty's name.
  {
    const page = await open("work", 1440, { work: reader });
    // Duties are their own read (useDuties), separate from the task list itself: wait for one row to carry a name
    // before reading them all, or an early snapshot can catch every row still duty-less (a flaky :75, not a real one).
    await rows(page).locator("[data-row-duty]").first().waitFor({ timeout: 10000 });
    const all = await rows(page).evaluateAll(nodes => nodes.map(node => ({ id: node.getAttribute("data-task-id"), text: (node.textContent ?? "").replace(/\s+/g, " ").trim(),
      attention: node.querySelector("[data-row-chip=attention]")?.textContent?.trim() ?? null, due: node.querySelector("[data-row-chip=due]")?.textContent?.trim() ?? null,
      dueTitle: node.querySelector("[data-row-chip=due]")?.getAttribute("title") ?? null, outside: node.querySelector("[data-row-outside]")?.textContent?.trim() ?? null,
      duty: node.querySelector("[data-row-duty]")?.textContent?.trim() ?? null, glyph: node.querySelector("svg[role=img]")?.getAttribute("aria-label") ?? null })));
    assert.ok(all.length >= 7, "the open tasks are listed");
    const waiting = all.filter(row => row.attention);
    assert.equal(waiting.length, 1, "exactly the task that waits for the reader carries a state chip");
    assert.equal(waiting[0]!.attention, "等你验收");
    assert.equal(waiting[0]!.due, null, "the state chip takes the place of the date, never both");
    const dated = all.filter(row => row.due);
    assert.ok(dated.length >= 3, "tasks of a milestone with a due date show it");
    for (const row of dated) { assert.match(row.due!, /^\d{2}-\d{2}$/); assert.match(row.dueTitle!, /到期日 \d{4}-\d{2}-\d{2}$/); }
    const outside = all.filter(row => row.outside);
    assert.ok(outside.length >= 1);
    for (const row of outside) assert.match(row.outside!, /^(例行，)?不属于里程碑$/);
    assert.ok(outside.some(row => row.outside === "例行，不属于里程碑"), "a schedule's task says 例行");
    // The task whose ownership is not recorded says nothing it does not know: no chip, no words about a milestone.
    const unknown = all.filter(row => !row.attention && !row.due && !row.outside);
    assert.ok(unknown.length >= 1, "a task with no ownership record says nothing about a milestone");
    for (const row of unknown) assert.doesNotMatch(row.text, /里程碑|\d{2}-\d{2}/);
    assert.ok(all.every(row => row.glyph), "every row has a glyph named by its state");
    assert.ok(all.some(row => row.duty), "the duty's name is on the row");
    // The selected row is marked as before: aria-current on its link.
    assert.equal(await page.locator(`${rail} li[data-task-id] a[aria-current=page]`).count(), 1);
    // The whole row stays one link whose name still holds the title and the state.
    assert.match(tidy(await rows(page).first().getByRole("link").innerText()), /\S/);
    await page.context().close();
  }

  // 2. The range switch: a segmented control for 未关闭/全部 and their address (design drawing WorkE); 我的承接 moved
  //    into 筛选与排序, a toggle rather than a third scope. Its count beside the name is not only shown once chosen
  //    (a regression from the always-visible count the original rail had): one task is given to this actor so the
  //    count is there to check.
  {
    const mine = (value: Json) => ({ ...value, items: value.items.map((item: Json, index: number) => index === 0
      ? { ...item, assignment: { state: "accepted", targetKind: "owned", targetId: "fixture-session", recipientActorId: actorId } } : item) });
    const page = await open("work", 1440, { work: mine });
    const group = page.getByRole("group", { name: "任务范围" });
    const buttons = group.getByRole("button");
    assert.deepEqual(await buttons.evaluateAll(nodes => nodes.map(node => (node.textContent ?? "").trim())), ["未关闭", "全部"]);
    assert.equal(await group.evaluate(node => getComputedStyle(node).display), "grid", "the two states share one track");
    assert.equal(await buttons.nth(0).getAttribute("aria-pressed"), "true");
    await buttons.nth(1).click();
    await page.waitForFunction(() => location.search.includes("state=all"));
    assert.equal(await buttons.nth(1).getAttribute("aria-pressed"), "true");
    await buttons.nth(0).click();
    await page.waitForFunction(() => !location.search.includes("state="));
    await page.getByRole("button", { name: "筛选与排序", exact: true }).click();
    const mineButton = page.getByRole("button", { name: /我的承接/ });
    await mineButton.waitFor();
    assert.equal(await mineButton.getAttribute("aria-pressed"), "false");
    assert.match(await mineButton.innerText(), /我的承接\s*1/, "the count shows before 我的承接 is even chosen");
    await mineButton.click();
    await page.waitForFunction(() => location.search.includes("scope=mine"));
    assert.equal(await mineButton.getAttribute("aria-pressed"), "true");
    assert.match(await mineButton.innerText(), /我的承接\s*1/, "and stays once chosen");
    await mineButton.click();
    await page.waitForFunction(() => !location.search.includes("scope="));
    await page.context().close();
  }

  // 3. The 里程碑 filter writes and clears `?milestone=`; the table says it once, labels each task, and its header counts follow it.
  {
    const page = await open("work", 1440);
    const select = await milestoneSelect(page);
    const options = await select.locator("option").evaluateAll(nodes => nodes.map(node => ({ value: (node as HTMLOptionElement).value, text: node.textContent ?? "" })));
    assert.equal(options[0]!.value, ""); assert.equal(options.at(-1)!.value, "none"); assert.equal(options.at(-1)!.text, "不属于里程碑");
    const stages = options.filter(option => option.value && option.value !== "none");
    assert.ok(stages.length >= 1); for (const option of stages) assert.match(option.text, / · (\d{2}-\d{2}|未定)$/);
    const all = await rows(page).count();
    await select.selectOption(stages[0]!.value);
    await page.waitForFunction(id => new URLSearchParams(location.search).get("milestone") === id, stages[0]!.value);
    await page.locator("[data-milestone-filter]").first().waitFor();
    // The filter line is said once on this page (one status for a screen reader), and the rail only has the control.
    assert.equal(await page.locator("[data-milestone-filter]").count(), 1);
    assert.equal(await page.locator(`${rail} [role=status][data-milestone-filter]`).count(), 0);
    assert.equal(await page.locator("[role=status][data-milestone-filter]").count(), 1);
    const inMilestone = await rows(page).count();
    assert.ok(inMilestone > 0 && inMilestone < all);
    // Every row of the table names its milestone, and the header counts are this milestone's: they add up to the rows.
    assert.equal(await page.locator("main tr[data-task-row] [data-task-milestone=stage]").count(), inMilestone);
    const sum = async () => (await page.locator("main [data-phase]").evaluateAll(nodes => nodes.map(node => Number((node.textContent ?? "").match(/(\d+)\s*$/)?.[1])))).reduce((a, b) => a + b, 0);
    assert.equal(await sum(), inMilestone, "the header counts are the filtered table's");
    assert.equal(await page.locator("main [data-count-scope]").count(), 0, "nothing to excuse when the counts are the table's");
    // The control shows the choice; clearing it writes the plain address back.
    assert.equal(await select.inputValue(), stages[0]!.value);
    await select.selectOption("");
    await page.waitForFunction(() => !location.search.includes("milestone="));
    assert.equal(await rows(page).count(), all);
    await select.selectOption("none");
    await page.waitForFunction(() => new URLSearchParams(location.search).get("milestone") === "none");
    await page.locator("[data-milestone-filter]").first().waitFor();
    assert.match(await page.locator("[data-milestone-filter]").first().innerText(), /不属于里程碑/);
    assert.ok(await page.locator("main tr[data-task-row] [data-task-milestone=outside]").count() >= 1, "a task outside every milestone says so in the table");
    assert.equal(await sum(), await rows(page).count());
    // The line's own button still clears it, and the control follows the address.
    await page.locator("[data-milestone-filter]").first().getByRole("button", { name: "看全部任务" }).click();
    await page.waitForFunction(() => !location.search.includes("milestone="));
    assert.equal(await select.inputValue(), "");
    // Another state is not narrowed by a milestone: the control is off and says so.
    // The state, kind and sort selects and the search field open from the tools row: the list starts close under the sections, as drawn.
    assert.equal(await page.getByRole("combobox", { name: "任务状态筛选" }).count(), 0, "folded until asked for");
    assert.equal(await page.getByRole("searchbox", { name: "搜索任务" }).count(), 0);
    await page.getByRole("button", { name: "筛选与排序", exact: true }).click();
    await page.getByRole("combobox", { name: "任务状态筛选" }).selectOption("done");
    await page.waitForFunction(() => location.search.includes("state=done"));
    assert.equal(await select.isDisabled(), true);
    // A filter that is on cannot be folded away unseen: the button now says it clears, and it does.
    await page.getByRole("button", { name: "清除筛选与排序并收起" }).click();
    await page.waitForFunction(() => !location.search.includes("state="));
    await page.getByRole("combobox", { name: "任务状态筛选" }).waitFor({ state: "detached" });
    assert.equal(await select.isDisabled(), false);
    // The same for the search: words in it keep it open, closing clears them.
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.getByRole("searchbox", { name: "搜索任务" }).fill("右栏");
    await page.waitForFunction(() => location.search.includes("q="));
    await page.getByRole("button", { name: "清除搜索并收起" }).click();
    await page.waitForFunction(() => !location.search.includes("q="));
    await page.getByRole("searchbox", { name: "搜索任务" }).waitFor({ state: "detached" });
    assert.equal(await select.inputValue(), "");
    await page.context().close();
  }

  // 3a. Opened from an address that already carries words and a sort, both controls are open without taking the focus, and they stay under the
  //     reader's hands when emptied or put back to the default: only the button folds them.
  {
    const page = await open(`work?sort=priority&q=${encodeURIComponent("右栏")}`, 1440);
    const search = page.getByRole("searchbox", { name: "搜索任务" });
    const sort = page.getByRole("combobox", { name: "任务排序" });
    assert.equal(await search.inputValue(), "右栏");
    assert.equal(await sort.inputValue(), "priority");
    assert.equal(await search.evaluate(node => node === document.activeElement), false, "a page that loads with words does not take the focus");
    await search.fill("");
    await page.waitForFunction(() => !location.search.includes("q="));
    assert.equal(await search.count(), 1, "emptied by hand, the field stays");
    assert.equal(await search.evaluate(node => node === document.activeElement), true, "and keeps the focus");
    await sort.selectOption("default");
    await page.waitForFunction(() => !location.search.includes("sort="));
    assert.equal(await sort.count(), 1, "put back to the default, the selects stay");
    await page.getByRole("button", { name: "筛选与排序", exact: true }).click();
    await sort.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await search.waitFor({ state: "detached" });
    await page.context().close();
  }

  // 3b. On a task's own page the rail keeps the control (and has no filter line of its own).
  {
    const page = await open("work", 1440);
    await page.getByRole("combobox", { name: "里程碑筛选" }).selectOption("none");
    await page.waitForFunction(() => location.search.includes("milestone=none"));
    await rows(page).first().getByRole("link").click();
    await page.waitForFunction(() => location.pathname.includes("/tasks/") && location.search.includes("milestone=none"));
    await page.getByRole("combobox", { name: "里程碑筛选" }).waitFor();
    assert.equal(await page.getByRole("combobox", { name: "里程碑筛选" }).inputValue(), "none");
    assert.equal(await page.locator("[data-milestone-filter]:visible").count(), 0);
    await page.context().close();
  }

  // 4. The header counts of the table, when the open work was not read to its end: they stay the project's and say they are not the table's.
  {
    const partial = (value: Json, cursor: string | null) => cursor ? null : { ...value, nextCursor: "more" };
    const page = await open("work", 1440, { work: partial });
    const select = await milestoneSelect(page);
    const id = (await select.locator("option").evaluateAll(nodes => nodes.map(node => (node as HTMLOptionElement).value))).find(value => value && value !== "none")!;
    await select.selectOption(id);
    await page.locator("main [data-count-scope=milestone]").waitFor();
    assert.match(await page.locator("main [data-count-scope=milestone]").innerText(), /不是下面这张表的计数/);
    await page.context().close();
  }

  // 5. The count beside 任务: the number of open tasks, N+ while the list is not read to its end, nothing while it is not read.
  {
    const page = await open("work", 1440);
    const count = page.locator("[data-section-count=work]");
    await count.waitFor();
    const listed = await rows(page).count();
    assert.equal(tidy(await count.locator("[aria-hidden=true]").innerText()), String(listed), "the count is the list's own number of open tasks");
    assert.match(await count.getAttribute("title") ?? "", /项未完成的任务/);
    await page.context().close();
    const cut = await open("work", 1440, { work: (value, cursor) => cursor ? null : { ...value, nextCursor: "more" } });
    const text = cut.locator("[data-section-count=work] [aria-hidden=true]");
    await text.waitFor();
    assert.match(await text.innerText(), /^\d+\+$/);
    assert.match(await cut.locator("[data-section-count=work]").getAttribute("title") ?? "", /没有读全/);
    await cut.context().close();
  }
  {
    // Not read at all: the entry carries no number (never a 0). The list itself says it could not read.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    await page.route(`${api}/work-management/index*`, route => route.fulfill({ status: 409, json: { code: "UNREADABLE", message: "读不到" } }));
    await page.goto(`${fx.base}/p/${projectId}/work`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("link", { name: /^任务/ }).first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(1500);
    assert.equal(await page.locator("[data-section-count]").count(), 0);
    await context.close();
  }

  // 6. A phone: the rail is the drawer; the rows and the control are the same ones.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${fx.base}/p/${projectId}/work`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("button", { name: "打开项目导航" }).click();
    await page.locator("[data-task-rail] li[data-task-id]").first().waitFor();
    await page.getByRole("combobox", { name: "里程碑筛选" }).waitFor();
    assert.ok(await page.locator("[data-section-count=work]").count() >= 1);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, "no sideways scroll");
    await context.close();
  }
  assert.deepEqual(errors, []);
});
