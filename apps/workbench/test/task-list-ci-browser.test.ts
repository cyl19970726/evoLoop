// Built-app regression for the task list (docs/frontend/pages/tasks.md): on a task's page the inner rail's rows (a glyph, the title, one chip and
// the duty's name), its scope switch and 里程碑 filter; on `/work` the list itself with no rail list, the milestone chips that write and clear
// `?milestone=`, the bar and legend adding up to the rows, the search and 更多筛选 written into the address, and the count beside 任务.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const repo = resolve(import.meta.dirname, "../../..");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("the task list: rail rows on a task page, scope switch, milestone filter, the count beside 任务, and the milestone chips and counts on /work", { skip }, async t => {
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
      // A request still in flight when the page closes has its response disposed; that is not a failure of the page.
      try {
        const response = await route.fetch(); const value = setup.work!(await response.json(), cursor);
        if (value === null) await route.fulfill({ status: 409, json: { code: "UNREADABLE", message: "读不到" } }); else await route.fulfill({ response, json: value });
      } catch (error) { if (!page.isClosed() && !/disposed|has been closed/.test(String(error))) throw error; }
    });
    await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("main li[data-task-row]").first().waitFor({ timeout: 15000 });
    return page;
  };
  /** A task's own page, opened from the list's first row: the rail lists the tasks there. */
  const openRail = async (path: string, width: number, setup: Setup = {}) => {
    const page = await open(path, width, setup);
    await page.locator("main li[data-task-row] a[data-row-title]").first().click();
    await page.waitForFunction(() => location.pathname.includes("/tasks/"));
    await page.locator("[data-task-rail] li[data-task-id]").first().waitFor({ timeout: 15000 });
    return page;
  };
  const listRows = (page: Awaited<ReturnType<typeof open>>) => page.locator("main li[data-task-row]");
  const rail = "[data-task-rail]";
  const rows = (page: Awaited<ReturnType<typeof open>>) => page.locator(`${rail} li[data-task-id]`);
  const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
  const reader = (value: Json) => ({ ...value, items: value.items.map((item: Json) => item.phase === "awaiting_acceptance"
    ? { ...item, responsible: { kind: "user", id: actorId, label: "你" } } : item.stageOwnership?.state === "none" && /巡检/.test(item.title) ? { ...item, stageOwnership: { state: "unassigned", reason: null } } : item) });

  // 1. The rows: a glyph named by the state, the title, then one chip (or words) and the duty's name.
  {
    const page = await openRail("work", 1440, { work: reader });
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
    const page = await openRail("work", 1440, { work: mine });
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

  // 3. On /work: no list in the rail; the milestone chips write and clear `?milestone=`, every row names its milestone, and the bar's legend adds up to
  //    the rows. The rest of the filters are folded into 更多筛选 and written into the address too.
  {
    const page = await open("work", 1440);
    assert.equal(await page.locator("[data-task-rail]").count(), 0, "the rail does not list the tasks a second time on /work");
    assert.equal(await page.locator("aside[aria-label=右栏]").count(), 0, "no preview column on /work");
    const legendSum = async () => (await page.locator("[data-overview-group]").evaluateAll(nodes => nodes.map(node => Number((node.textContent ?? "").match(/(\d+)\s*$/)?.[1]))))
      .reduce((all, value) => all + value, 0);
    const all = await listRows(page).count();
    assert.equal(await legendSum(), all, "the legend adds up to the open tasks listed");
    assert.match(tidy(await page.locator("[data-open-count]").innerText()), new RegExp(`没关的 ${all} 项`));
    const chips = page.locator("[data-milestone-chip]");
    await page.locator('[data-milestone-chip]:not([data-milestone-chip=all]):not([data-milestone-chip=none])').first().waitFor();
    assert.equal(await chips.first().getAttribute("data-milestone-chip"), "all");
    assert.equal(await chips.first().getAttribute("aria-current"), "true");
    const stage = page.locator('[data-milestone-chip]:not([data-milestone-chip=all]):not([data-milestone-chip=none])').first();
    const id = (await stage.getAttribute("data-milestone-chip"))!;
    const said = Number((await stage.innerText()).match(/(\d+)\s*$/)?.[1]);
    await stage.click();
    await page.waitForFunction(value => new URLSearchParams(location.search).get("milestone") === value, id);
    assert.equal(await stage.getAttribute("aria-current"), "true");
    const inMilestone = await listRows(page).count();
    assert.ok(inMilestone > 0 && inMilestone < all);
    assert.equal(inMilestone, said, "the chip's number is the rows it lists");
    assert.equal(await page.locator("main li[data-task-row] [data-task-milestone=stage]").count(), inMilestone, "every row names its milestone");
    assert.equal(await legendSum(), inMilestone, "the legend counts the listed rows");
    await page.goBack();
    await page.waitForFunction(() => !location.search.includes("milestone="));
    assert.equal(await listRows(page).count(), all, "Back returns to the whole list");
    await page.locator("[data-milestone-chip=none]").click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get("milestone") === "none");
    assert.ok(await page.locator("main li[data-task-row] [data-task-milestone=outside]").count() >= 1, "a task outside every milestone says so");
    await page.locator("[data-milestone-chip=all]").click();
    await page.waitForFunction(() => !location.search.includes("milestone="));
    // 更多筛选 is folded by default; a state chosen there is written into the address, and the closed list has its own way back.
    assert.equal(await page.getByRole("combobox", { name: "任务状态筛选" }).isVisible(), false, "folded until asked for");
    await page.locator("[data-more-filters] summary").click();
    await page.getByRole("combobox", { name: "任务状态筛选" }).selectOption("done");
    await page.waitForFunction(() => location.search.includes("state=done"));
    await page.getByRole("link", { name: "回到没关的任务" }).click();
    await page.waitForFunction(() => !location.search.includes("state="));
    // The search writes `q=`.
    await page.getByRole("searchbox", { name: "搜索任务" }).fill("右栏");
    await page.waitForFunction(() => location.search.includes("q="));
    await page.getByRole("searchbox", { name: "搜索任务" }).fill("");
    await page.waitForFunction(() => !location.search.includes("q="));
    // The closed line at the end opens the closed tasks.
    await page.getByRole("link", { name: "看已关闭的任务" }).click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get("state") === "closed");
    await page.context().close();
  }

  // 3a. Opened from an address that already carries words and a sort, the list shows both (更多筛选 open, not folded over a filter that is on),
  //     without taking the focus; a task opened from it carries them into the rail, whose controls stay under the reader's hands.
  {
    const page = await open(`work?sort=priority&q=${encodeURIComponent("右栏")}`, 1440);
    assert.equal(await page.getByRole("searchbox", { name: "搜索任务" }).inputValue(), "右栏");
    assert.equal(await page.getByRole("combobox", { name: "任务排序" }).inputValue(), "priority");
    assert.equal(await page.getByRole("combobox", { name: "任务排序" }).isVisible(), true, "a sort that is on is never folded away");
    assert.equal(await page.getByRole("searchbox", { name: "搜索任务" }).evaluate(node => node === document.activeElement), false);
    await listRows(page).first().locator("a[data-row-title]").click();
    await page.waitForFunction(() => location.pathname.includes("/tasks/") && location.search.includes("q=") && location.search.includes("sort=priority"));
    const rail = page.locator("[data-task-rail]");
    const search = rail.getByRole("searchbox", { name: "搜索任务" });
    const sort = rail.getByRole("combobox", { name: "任务排序" });
    await search.waitFor();
    assert.equal(await search.inputValue(), "右栏");
    assert.equal(await sort.inputValue(), "priority");
    await search.fill("");
    await page.waitForFunction(() => !location.search.includes("q="));
    assert.equal(await search.count(), 1, "emptied by hand, the field stays");
    await sort.selectOption("default");
    await page.waitForFunction(() => !location.search.includes("sort="));
    assert.equal(await sort.count(), 1, "put back to the default, the selects stay");
    await rail.getByRole("button", { name: "筛选与排序", exact: true }).click();
    await sort.waitFor({ state: "detached" });
    await page.context().close();
  }

  // 3b. On a task's own page the rail keeps its 里程碑 control, carried from the list's chip.
  {
    const page = await open("work", 1440);
    await page.locator("[data-milestone-chip=none]").click();
    await page.waitForFunction(() => location.search.includes("milestone=none"));
    await listRows(page).first().locator("a[data-row-title]").click();
    await page.waitForFunction(() => location.pathname.includes("/tasks/") && location.search.includes("milestone=none"));
    await page.getByRole("combobox", { name: "里程碑筛选" }).waitFor();
    assert.equal(await page.getByRole("combobox", { name: "里程碑筛选" }).inputValue(), "none");
    // The rail's state filter: another state turns the milestone control off, and folding the filters clears it.
    await page.getByRole("button", { name: "筛选与排序", exact: true }).click();
    await page.getByRole("combobox", { name: "任务状态筛选" }).selectOption("done");
    await page.waitForFunction(() => location.search.includes("state=done"));
    assert.equal(await page.getByRole("combobox", { name: "里程碑筛选" }).isDisabled(), true);
    await page.getByRole("button", { name: "清除筛选与排序并收起" }).click();
    await page.waitForFunction(() => !location.search.includes("state="));
    // The 列表 link above the task goes back to the list, the task's row marked.
    await page.getByRole("navigation", { name: "任务视图" }).getByRole("link", { name: "列表" }).click();
    await page.waitForFunction(() => location.pathname.endsWith("/work"));
    await page.locator("main li[data-task-row][data-selected]").waitFor();
    await page.context().close();
  }

  // 4. When the open work was not read to its end, the list says how much it read.
  {
    const partial = (value: Json, cursor: string | null) => cursor ? null : { ...value, nextCursor: "more" };
    const page = await open("work", 1440, { work: partial });
    await page.locator("main [data-list-footer=partial]").waitFor();
    assert.match(await page.locator("main [data-list-footer=partial]").innerText(), /未读全/);
    await page.context().close();
  }

  // 5. The count beside 任务: the number of open tasks, N+ while the list is not read to its end, nothing while it is not read.
  {
    const page = await open("work", 1440);
    const count = page.locator("[data-section-count=work]");
    await count.waitFor();
    const listed = await listRows(page).count();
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

  // 6. A phone: the list's rows stack with no sideways scroll; the drawer has the sections, not a second list.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${fx.base}/p/${projectId}/work`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("main li[data-task-row]").first().waitFor();
    await page.locator("[data-milestone-chip=all]").waitFor();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, "no sideways scroll");
    await page.getByRole("button", { name: "打开项目导航" }).click();
    assert.ok(await page.locator("[data-section-count=work]").count() >= 1);
    assert.equal(await page.locator("[data-task-rail]").count(), 0);
    await context.close();
  }
  assert.deepEqual(errors, []);
});
