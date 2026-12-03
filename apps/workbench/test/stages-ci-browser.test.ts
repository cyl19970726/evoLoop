// Built-app regression for the milestone views (needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_STAGES_SCREENSHOT_DIR keeps the shots).
// 今天 (step 4 of docs/frontend/core-layout-design.md): one 里程碑 table with the goal as its top line, a time axis, one row per milestone (date, name, days
// left, open Tasks as a bar and a number), 没人在推 on a row with no open Task, the count opening the Task list filtered to it, the reviewed ones folded,
// and nothing else about milestones on the page (no inner-rail list, no goal card with a stage picker, no ladder row). 目标与里程碑 keeps the full table,
// the in-place detail kept in `?stage=` (怎样算到了 and the ladder levels it fills), the unassigned area and the whole ladder.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const shots = process.env.EVOLOOP_STAGES_SCREENSHOT_DIR;
const repo = resolve(import.meta.dirname, "../../..");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
type Page = import("playwright-core").Page;
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("milestones: the overview table and the 目标与里程碑 detail", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { projectId, token } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/common.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/server.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist")); t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];
  const api = `**/api/projects/${projectId}`;
  type Setup = { projection?: (value: Json) => Json; ladder?: "absent" | "error"; permissions?: string[]; work?: (value: Json) => Json; commands?: Json[]; timeZone?: string[] };
  const ladderRead = new WeakMap<Page, Promise<unknown>>();
  const open = async (path: string, width: number, height: number, setup: Setup = {}, colorScheme: "light" | "dark" = "light"): Promise<Page> => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, locale: "zh-CN", timezoneId: "Asia/Tashkent" });
    await context.addInitScript(() => { try { localStorage.setItem("evoloop.theme", "system"); } catch { /* no storage on this page */ } });   // The app defaults to 深色 (DEC-058); this test picks the theme through colorScheme, so it asks for 跟随系统.
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    await page.route(`${api}/stages/milestones*`, async route => {
      setup.timeZone?.push(new URL(route.request().url()).searchParams.get("timeZone") ?? "");
      const response = await route.fetch(); const value = await response.json();
      await route.fulfill({ response, json: setup.projection ? setup.projection(value) : value });
    });
    if (setup.ladder === "absent") await page.route(`${api}/ladder`, route => route.fulfill({ json: { available: false, source: null, levels: [] } }));
    if (setup.ladder === "error") await page.route(`${api}/ladder`, route => route.fulfill({ status: 409, json: { code: "LADDER_UNREADABLE", message: "路线图读不到" } }));
    if (setup.work) await page.route(`${api}/work-management/index*`, async route => {
      const response = await route.fetch(); await route.fulfill({ response, json: setup.work!(await response.json()) });
    });
    if (setup.permissions) await page.route("**/api/session", async route => {
      const response = await route.fetch(); const value = await response.json();
      await route.fulfill({ response, json: { ...value, principal: { ...value.principal, permissions: setup.permissions } } });
    });
    if (setup.commands) await page.route("**/api/commands", async route => {
      const command = JSON.parse(route.request().postData() ?? "{}"); setup.commands!.push(command);
      await route.fulfill({ json: { status: "applied", operationId: command.operationId, entityId: command.taskId } });
    });
    ladderRead.set(page, page.waitForResponse(response => response.url().includes("/ladder"), { timeout: 20000 }).catch(() => null)); // the ladder has its own read; wait for it before asserting on it
    await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    return page;
  };
  const board = "[data-overview-stages]";
  const overview = async (width: number, height: number, setup: Setup = {}, scheme: "light" | "dark" = "light") => {
    const page = await open("overview", width, height, setup, scheme); await page.locator(`${board} [data-milestone-row], ${board} [data-no-stages]`).first().waitFor({ timeout: 15000 });
    // The blocks above the table (今日简报, 等你处理的) have their own reads: positions are measured, and rows clicked, once they have settled.
    await page.locator("[data-brief-outline] [data-brief-row], [data-brief-none]").first().waitFor({ timeout: 15000 });
    await page.waitForFunction(() => !/正在读取/.test(document.querySelector("[data-today-block=waiting]")?.textContent ?? "正在读取"), null, { timeout: 15000 });
    await page.waitForTimeout(300); return page;
  };
  const journey = async (query: string, width: number, height: number, setup: Setup = {}, scheme: "light" | "dark" = "light") => {
    const page = await open(`journey${query}`, width, height, setup, scheme); await page.locator("[data-stages] [data-stage-row]").first().waitFor({ timeout: 15000 }); await ladderRead.get(page); await page.waitForTimeout(150); return page;
  };
  const clean = async (page: Page) => { await page.context().close(); };
  const overflow = (page: Page) => page.evaluate(`({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    past: [...document.querySelectorAll("main *")].filter(e => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 0.5).length })`) as Promise<{ over: number; past: number }>;
  const readings: unknown[] = [];

  // Five milestones due 12-02, 12-07, 12-09, 12-14, 12-16 (today 11-28 in Asia/Tashkent); only the one the service names is current; two have open Tasks.
  const names = ["组织连续 7 天不用你催", "分工按负载收紧", "新版任务与文档页可真实使用", "第二个项目接入试用", "对外说明可交付"];
  const checks = ["组织里连续 7 天，没有人需要催着才推进工作；负责人逐日在工作台上能看到每项任务的下一责任。由验收者写结论。", "两个以上职责在同一周内按负载重新分配任务，没有职责被连续三天空等；记录分配理由和结果。", "使用者自己沿三条路径用一遍工作台：打开总览、处理待办、交付一项任务；任何一条卡住就算没到。", "接入第二个项目并跑通第一个任务，从登记到验收全程用工作台完成，不靠手工补记录。", "对外说明初稿经使用者通读，能回答三个常见问题，且没有一处需要口头补充。"];
  const ids = [1, 2, 3, 4, 5].map(n => `7a00000${n}-0000-4000-8000-00000000000${n}`);
  const five = (value: Json) => {
    const base = value.stages.find((stage: Json) => stage.inMainTable);
    const make = (n: number, due: string, tasks: Json, extra: Json = {}) => ({ ...base, id: ids[n - 1], shortName: names[n - 1], dueOn: due, checkMethod: checks[n - 1], status: "accepted_no_tasks", statusLabel: "已接受还没有任务", latestReview: null, tasks, state: "active", inMainTable: true, ...extra });
    const zero = { inProgress: 0, blocked: 0, notStarted: 0, closed: 0, total: 0 };
    const stages = [make(1, "2026-12-02", { inProgress: 2, blocked: 1, notStarted: 0, closed: 0, total: 3 }, { status: "in_progress", statusLabel: "进行中" }), make(2, "2026-12-07", zero), make(3, "2026-12-09", { inProgress: 0, blocked: 0, notStarted: 2, closed: 0, total: 2 }), make(4, "2026-12-14", zero), make(5, "2026-12-16", zero)];
    return { ...value, today: "2026-11-28", timeZone: "Asia/Tashkent", stages, currentStageId: stages[0]!.id, currentNote: null, tasksNoStage: { unowned: 2, declared: 13 } };
  };

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const zones: string[] = [];
    const page = await overview(width, height, { projection: five, timeZone: zones });
    const rows = page.locator(`${board} [data-milestone-row]`);
    assert.equal(await rows.count(), 5, "one row per milestone, none dropped");
    const framed = await page.locator(board).evaluate(node => getComputedStyle(node).borderTopWidth !== "0px");
    if (width < 760) {
      // A phone: no card frame, three rows, then 还有 2 个 which opens the rest in place.
      assert.equal(framed, false, "no card frame on a phone");
      assert.equal(await page.locator(`${board} [data-milestone-row]:visible`).count(), 3);
      assert.equal(await page.locator("[data-milestone-more-phone]").innerText(), "还有 2 个");
      await page.locator("[data-milestone-more-phone]").click();
      assert.equal(await page.locator(`${board} [data-milestone-row]:visible`).count(), 5);
    } else {
      assert.equal(framed, true, "the card frame is kept on a wide screen");
      assert.equal(await page.locator("[data-milestone-more-phone]:visible").count(), 0);
    }
    // The 当前 tag is inverted (the text colour as its ground); the current row's date is white on a wide screen and blue on the phone.
    const tag = await page.locator(`${board} [data-current-mark]`).evaluate(node => { const s = getComputedStyle(node), text = getComputedStyle(document.body); return { ground: s.backgroundColor, text: s.color, body: text.color }; });
    assert.equal(tag.ground, tag.body, "the tag's ground is the text colour");
    const dateColor = await page.locator(`${board} [data-current='true'] [title]`).first().evaluate(node => getComputedStyle(node).color);
    assert.equal(dateColor === tag.body, width >= 760, `the current date is ${width >= 760 ? "white" : "blue"} at ${width}`);
    assert.equal(await page.locator(`${board} [data-current='true']`).count(), 1, "exactly one current row");
    assert.equal(await page.locator(`${board} [data-current='true']`).getAttribute("data-milestone-row"), ids[0]);
    assert.ok(zones.length > 0 && zones.every(zone => zone === "Asia/Tashkent"), "the browser time zone is sent");
    const text = await page.locator(board).innerText();
    for (const part of ["里程碑", "目标：", "12-02", "12-07", "12-09", "12-14", "12-16", "当前", "还有 4 天", "3 项", "2 项", "没人在推"]) assert.ok(text.includes(part), part);
    // On the phone a row nobody works towards says 没人在推 where the days left would be (the phone drawing); the wide table has both.
    if (width >= 1000) assert.ok(text.includes("还有 18 天"), "还有 18 天");
    assert.doesNotMatch(text, /阶段/, "the table says 里程碑, never 阶段");
    // Rows with no open Task keep their row and say 没人在推; the count is the open Tasks (in progress, blocked, not started), never a share of anything.
    assert.deepEqual(await page.locator(`${board} [data-nobody]`).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-milestone-row"))), [ids[1], ids[3], ids[4]]);
    assert.deepEqual(await rows.locator("[data-milestone-count]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-milestone-count"))), ["3", "0", "2", "0", "0"]);
    // The time axis: one figure for the width, its name saying every date, which is current and which nobody works towards.
    const axis = page.locator(`${board} [data-milestone-axis] [data-figure=time-axis]:visible`);
    assert.equal(await axis.count(), 1);
    const axisName = await axis.getAttribute("aria-label");
    assert.match(axisName ?? "", /今天 11-28；5 个里程碑分别在 12-02（当前）、12-07、12-09、12-14、12-16 到期/);
    assert.match(axisName ?? "", /12-07 没人在推/);
    assert.equal(await axis.locator("[data-flagged]").count(), 3, "three dates nobody works towards are flagged");
    const flaggedDots = await axis.locator("[data-flagged] > span:last-child").evaluateAll(dots => dots.map(dot => parseFloat(getComputedStyle(dot).borderTopLeftRadius)));
    assert.ok(flaggedDots.length === 3 && flaggedDots.every(radius => radius > 100), `they are hollow circles like every other date, in amber (${flaggedDots})`);
    // Tasks outside every milestone: one link to the filtered list, and the unrecorded ones to where they are filed.
    assert.match(await page.locator("[data-outside-link]").innerText(), /^15 项任务不属于里程碑$/);
    assert.equal(await page.locator("[data-outside-link]").getAttribute("href"), `/p/${projectId}/work?milestone=none`);
    assert.equal(await page.locator("[data-unowned] a").getAttribute("href"), `/p/${projectId}/journey#unassigned`);
    // Nothing else about milestones on the page: no inner-rail list, no goal card with a stage picker, no ladder row.
    for (const selector of ['nav[aria-label="正在推进的阶段"]', "[data-rail-stage]", "[data-overview-goal]", "[data-stage-picker]", "[data-ladder]", "[data-ladder-error]"]) assert.equal(await page.locator(selector).count(), 0, selector);
    assert.doesNotMatch(await page.locator("main").innerText(), /验证阶梯|正在推进的阶段|目标与阶段/);
    if (width < 500) for (const index of [0, 1, 2, 3, 4]) { const box = await rows.nth(index).boundingBox(); assert.ok(box && box.height > 0 && box.x + box.width <= width + 0.5, `row ${index} is drawn inside the width`); }
    const flow = await overflow(page); assert.equal(flow.over <= 0, true, `no horizontal overflow at ${width}`); assert.equal(flow.past, 0);
    // The order of 今天 (docs/frontend/pages/overview.md): 今日简报, 等你处理的, 结果是否有效, the 里程碑 table, the organisation line; the phone drawing puts
    // 结果是否有效 after the table. What must fit
    // on the first screen is the brief and the start of the list (overview-first-screen-ci-browser.test.ts measures it with a brief and six rows).
    const edge = height - (width >= 1000 ? 0 : 64);
    const read = await page.evaluate(`(() => { const top = s => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().top) : null; }; const bottom = s => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().bottom) : null; };
      return { order: (innerWidth < 760 ? ["[data-today-block=brief]", "[data-today-block=waiting]", "[data-overview-stages]", "[data-overview-block=outcome]", "[data-overview-block=organisation]"]
        : ["[data-today-block=brief]", "[data-today-block=waiting]", "[data-overview-block=outcome]", "[data-overview-stages]", "[data-overview-block=organisation]"]).map(top),
        briefBottom: bottom("[data-today-block=brief]"), waitingTitleBottom: bottom("[data-today-block=waiting] h2") }; })()`) as
      { order: (number | null)[]; briefBottom: number; waitingTitleBottom: number };
    readings.push({ view: `overview ${width}x${height}, five milestones`, scrollOver: flow.over, edge, ...read });
    assert.ok(read.order.every((value, index) => value !== null && (index === 0 || value > read.order[index - 1]!)), `the blocks follow one order at ${width}: ${JSON.stringify(read.order)}`);
    assert.ok(read.briefBottom <= edge, `今日简报 is whole on the first screen at ${width}x${height} (bottom ${read.briefBottom}, edge ${edge})`);
    assert.ok(read.waitingTitleBottom <= edge, `the title of 等你处理的 is on the first screen at ${width}x${height} (bottom ${read.waitingTitleBottom}, edge ${edge})`);
    assert.equal(await page.locator("[data-overview-version]").count(), 0, "线上版本 is in the settings menu, not on 今天 (step 5)");
    for (const [selector, open] of [["[data-overview-block=organisation]", false], ["[data-milestone-goal]", false]] as const) assert.equal(await page.locator(selector).evaluate(node => (node as HTMLDetailsElement).open), open, `${selector} starts folded`);
    // The goal opens to its full text in place.
    await page.locator("[data-milestone-goal] > summary").click();
    assert.match(await page.locator("[data-milestone-goal-text]").innerText(), /谁会使用/);
    if (shots) await page.screenshot({ path: `${shots}/overview-${width}-light.png` });
    // A click anywhere on a row but its count opens that milestone's detail, opened in place and in the address.
    // Centred first: 今天 is longer than one screen now, and a row left at the lower edge would sit under the phone's tab bar.
    await rows.nth(2).evaluate(node => node.scrollIntoView({ block: "center" }));
    const box = (await rows.nth(2).boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
    await page.locator("[data-stages] [data-stage-row]").first().waitFor();
    assert.match(page.url(), new RegExp(`journey\\?stage=${ids[2]}$`));
    await page.getByRole("region", { name: new RegExp(`${names[2]}的任务与回看`) }).waitFor();
    await clean(page);
  }

  // A due date in another year than today's keeps its own year (milestonePresentation.ts's date.text, the same
  // year-only-when-not-this-one's rule as settings/versionPresentation.ts's localMinute) — and the date column
  // grows to fit it (MilestoneBoard.tsx's grid), so "2027-12-02" (measured ~96px at text-heading) does not run
  // into the 当前 tag or the name next to it the way a fixed 52px/62px floor did.
  {
    const nextYear = (value: Json) => {
      const v = five(value);
      return { ...v, stages: v.stages.map((stage: Json) => ({ ...stage, dueOn: stage.dueOn.replace(/^\d{4}/, String(Number(stage.dueOn.slice(0, 4)) + 1)) })) };
    };
    for (const [width, height] of [[1440, 900], [1100, 900], [390, 844]] as const) {
      const page = await overview(width, height, { projection: nextYear });
      const rows = page.locator(`${board} [data-milestone-row]`);
      const count = width < 760 ? 3 : 5; // a phone shows 3 before 还有 N 个, same as the main loop above
      assert.equal(await page.locator(`${board} [data-milestone-row]:visible`).count(), count);
      for (const row of await page.locator(`${board} [data-milestone-row]:visible`).all()) {
        const dateSpan = row.locator("span[title]").first();
        assert.match(await dateSpan.innerText(), /^20\d{2}-\d{2}-\d{2}$/, `${width}: the date keeps its year`);
        // white-space:nowrap text can render past its own element's box without changing that box's own
        // getBoundingClientRect (the grid track, not the overflowed text) — a Range measures the glyphs themselves.
        const dateTextRight = await dateSpan.evaluate(el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().right; });
        const nameBox = (await row.locator("[data-milestone-link]").boundingBox())!;
        assert.ok(dateTextRight <= nameBox.x + 0.5, `${width}: the year-inclusive date (rendered right edge ${dateTextRight.toFixed(1)}) does not run into the name (left edge ${nameBox.x.toFixed(1)})`);
      }
      const page_overflow = await overflow(page);
      assert.equal(page_overflow.over, 0, `${width}: no sideways scroll from the wider date column`);
      await clean(page);
    }
  }

  // The count opens the Task list filtered to that milestone: the rows listed are the number clicked (the fixture's own projection and work index).
  {
    const page = await overview(1440, 900);
    const count = page.locator(`${board} [data-current='true'] a[data-milestone-count]`);
    const number = Number(await count.getAttribute("data-milestone-count"));
    assert.ok(number > 0);
    await count.click();
    await page.locator("[data-milestone-filter]").first().waitFor();
    assert.match(page.url(), /\/work\?milestone=[0-9a-f-]+/);
    assert.match(await page.locator("[data-milestone-filter]").first().innerText(), /里程碑：首个可用版本/);
    await page.locator("[data-task-rail] li[data-task-id]").first().waitFor();
    assert.equal(await page.locator("[data-task-rail] li[data-task-id]").count(), number, "the list has as many rows as the count said");
    // 看全部任务 clears only the milestone.
    await page.locator("[data-milestone-filter]").first().getByRole("button", { name: "看全部任务" }).click();
    await page.waitForFunction(() => !location.search.includes("milestone="));
    assert.ok(await page.locator("[data-task-rail] li[data-task-id]").count() > number);
    // The Tasks outside every milestone: the same count as the link on 今天.
    await page.goBack(); await page.goBack();
    await page.locator("[data-outside-link]").waitFor();
    const outside = Number((await page.locator("[data-outside-link]").innerText()).match(/^(\d+)/)![1]);
    await page.locator("[data-outside-link]").click();
    await page.locator("[data-milestone-filter]").first().waitFor();
    await page.locator("[data-task-rail] li[data-task-id]").first().waitFor();
    assert.equal(await page.locator("[data-task-rail] li[data-task-id]").count(), outside);
    assert.match(await page.locator("[data-milestone-filter]").first().innerText(), /不属于里程碑/);
    await clean(page);
  }

  // Dark: the wide table marks the current row with its tag, not the name's weight (the drawing TodayE: every name 15px regular); the phone's
  // rows, which have no tag, make the current name the heavier one (today-drawing-ci-browser.test.ts checks both).
  const dark = await overview(1440, 900, { projection: five }, "dark");
  if (shots) await dark.screenshot({ path: `${shots}/overview-1440-dark.png` });
  const weight = (selector: string) => dark.locator(selector).first().evaluate(node => getComputedStyle(node).fontWeight);
  assert.equal(await weight(`${board} [data-current='true'] [data-milestone-link]`), "400");
  assert.equal(await weight(`${board} [data-milestone-row]:not([data-current]) [data-milestone-link]`), "400");
  await clean(dark);

  // The guard: the service names another one → that one is current, never two; none named → none drawn current.
  const two = await overview(1440, 900, { projection: value => { const v = five(value); return { ...v, currentStageId: v.stages[2].id }; } });
  assert.equal(await two.locator(`${board} [data-current='true']`).count(), 1);
  assert.equal(await two.locator(`${board} [data-current='true']`).getAttribute("data-milestone-row"), ids[2]);
  await clean(two);
  const nobody = await overview(1440, 900, { projection: value => ({ ...five(value), currentStageId: null }) });
  assert.equal(await nobody.locator(`${board} [data-current='true']`).count(), 0, "no current milestone named, none is drawn as current");
  await clean(nobody);

  // Missing data: no milestones at all; one with nothing registered; one past its date.
  const empty = await overview(1440, 900, { projection: value => ({ ...value, stages: [], currentStageId: null, tasksNoStage: { unowned: 0, declared: 0 } }) });
  assert.match(await empty.locator(board).innerText(), /这个项目还没有里程碑/);
  assert.equal(await empty.locator(`${board} [data-figure=time-axis]`).count(), 0, "no axis drawn for nothing");
  await clean(empty);
  const sparse = await overview(1440, 900, { projection: value => { const v = five(value); v.stages[0] = { ...v.stages[0], shortName: null, dueOn: null, checkMethod: null, latestReview: null, status: "review_missing", statusLabel: "暂无回看" }; return v; } });
  const sparseText = await sparse.locator(board).innerText();
  for (const word of ["未定", "没有到期日"]) assert.ok(sparseText.includes(word), word);
  assert.ok(!/达成/.test(sparseText), "a milestone without a review never shows an 达成 word");
  assert.match(await sparse.locator(`${board} [data-figure=time-axis]:visible`).getAttribute("aria-label") ?? "", /另有 1 个没有到期日/);
  await clean(sparse);
  const late = await overview(1440, 900, { projection: value => { const v = five(value); v.stages[1] = { ...v.stages[1], tasks: { inProgress: 1, blocked: 0, notStarted: 0, closed: 0, total: 1 }, status: "overdue_awaiting_review", statusLabel: "已到期待回看" }; return { ...v, today: "2026-12-08", timeZone: "Asia/Tashkent" }; } });
  assert.match(await late.locator("[data-overdue-note]").innerText(), /按 Asia\/Tashkent 的 2026-12-08 算/);
  assert.match(await late.locator(`${board} [data-milestone-row="${ids[1]}"]`).innerText(), /过了 1 天/);
  await clean(late);

  // The goals cannot be read on the first open: the goal line says so, never "none registered", and no goal is guessed.
  {
    const page = await open("overview", 1440, 900);
    await page.route(`${api}/goals*`, route => route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message: "目标暂不可读" } }));
    await page.reload(); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator(`${board} [data-milestone-goal] > summary`).filter({ hasText: "没有读到" }).waitFor({ timeout: 20000 });
    const summary = await page.locator(`${board} [data-milestone-goal] > summary`).innerText();
    assert.match(summary, /目标这次没有读到/);
    assert.doesNotMatch(await page.locator(board).innerText(), /还没有登记/);
    await clean(page);
  }
  // Read in part (the second page fails) with no current milestone: the one goal read is not taken as the project's only goal, and the
  // goal's text says the list covers only what was read.
  {
    const page = await open("overview", 1440, 900, { projection: value => ({ ...value, currentStageId: null }) });
    await page.route(`${api}/goals*`, async route => {
      if (new URL(route.request().url()).searchParams.get("cursor")) return route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message: "第二页读不到" } });
      const response = await route.fetch(); const value = await response.json();
      await route.fulfill({ response, json: { ...value, items: value.items.slice(0, 1), nextCursor: "second-page" } });
    });
    await page.reload(); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    const summary = page.locator(`${board} [data-milestone-goal] > summary`);
    await summary.filter({ hasText: "只读到" }).waitFor({ timeout: 20000 });
    assert.match(await summary.innerText(), /目标：只读到 1 个，没有读全/);
    await summary.click();
    assert.match(await page.locator("[data-goals-partial]").innerText(), /只覆盖已读的部分/);
    await clean(page);
  }

  // Reviewed milestones fold under the table; the fold opens in place.
  const folding = await overview(1440, 900, { projection: value => { const v = five(value); v.stages.push({ ...v.stages[4], id: "7a000009-0000-4000-8000-000000000009", shortName: "旧的里程碑", state: "reviewed", status: "achieved", statusLabel: "达成", inMainTable: false, tasks: { inProgress: 0, blocked: 0, notStarted: 0, closed: 4, total: 4 } }); return v; } });
  const toggle = folding.locator("[data-folded-toggle]");
  assert.match(await toggle.innerText(), /已回看的 1 个/);
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await folding.locator("[data-folded-stages]").count(), 0);
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.match(await folding.locator("[data-folded-stages]").innerText(), /旧的里程碑[\s\S]*达成[\s\S]*已关闭 4 项/);
  await clean(folding);

  // 目标与里程碑: the same milestones in full, the detail in place kept in the address, 怎样算到了 and the ladder levels it fills.
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const page = await journey("", width, height, { projection: five });
    assert.equal(await page.locator("[data-stages] [data-stage-row]").count(), 5);
    const first = page.locator("[data-stages] [data-stage-row]").first();
    // The page keeps its table: 怎样算到了 in full, the column header at 1440, the table on the first screen.
    const clamped = await first.evaluate(node => [...node.querySelectorAll("*")].some(e => /line-clamp/.test(e.className?.toString?.() ?? "")));
    assert.equal(clamped, false, "怎样算到了 is not truncated on this page");
    assert.match(await first.innerText(), new RegExp(checks[0]!.slice(0, 20)));
    if (width >= 1000) assert.equal(await page.locator("[data-stages] [data-stage-table] > [aria-hidden]").evaluate(node => getComputedStyle(node).display), "grid", "the table has its column header at 1440");
    const top = await first.evaluate(node => Math.round(node.getBoundingClientRect().top));
    assert.ok(top < height, `the table starts on the first screen at ${width}x${height} (top ${top})`);
    const everything = await page.locator("main, [aria-label='目标与里程碑的信息']").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).innerText).join("\n"));
    assert.doesNotMatch(everything, /推进中|已回看(?!的)/, "the old lifecycle words are not on the page");
    assert.match(everything, /未归属里程碑的任务[\s\S]*未关闭、未归属[\s\S]*明确不属于里程碑/);
    assert.doesNotMatch(everything, /阶段(?!计数)/, "里程碑, never 阶段, for the project's milestones");
    await first.locator("button").click();
    assert.match(page.url(), new RegExp(`\\?stage=${ids[0]}$`));
    const region = page.getByRole("region", { name: /任务与回看/ });
    await region.waitFor();
    const regionText = await region.innerText();
    for (const part of ["任务", "最新回看", "怎样算到了", checks[0]!, "验证阶梯", "M1 可用工作台"]) assert.ok(regionText.includes(part), part);
    // The milestones here are made up, so no Task of the work index belongs to them: the detail says the read was partial rather than "none".
    assert.ok(await region.locator("a[href*='/tasks/']").count() > 0 || /还没有任务|没有读全/.test(regionText), "tasks link to the task page, or the detail says why none is listed");
    assert.equal(await first.locator("button").getAttribute("aria-expanded"), "true");
    const flow = await overflow(page); assert.equal(flow.over <= 0, true); assert.equal(flow.past, 0);
    readings.push({ view: `journey open ${width}x${height}`, scrollOver: flow.over, firstRowTop: top });
    if (shots) await page.screenshot({ path: `${shots}/journey-open-${width}-light.png` });
    await page.reload(); await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click(); // the token lives in page memory
    await page.locator("[data-stages] [data-stage-row]").first().waitFor();
    assert.equal(await page.locator("[data-stages] [data-stage-row] button").first().getAttribute("aria-expanded"), "true", "a reload lands on the same open row");
    // The page takes no place in the navigation and highlights 今天, from whose table it is opened.
    if (width >= 1000) {
      const navigation = page.getByRole("complementary", { name: "项目导航" });
      assert.equal(await navigation.getByRole("link", { name: /目标与/ }).count(), 0, "no navigation entry of its own");
      assert.match(await navigation.locator("a[aria-current=page]").first().innerText(), /^今天/);
    }
    await clean(page);
  }
  // With the fixture's own milestones, an opened row lists its Tasks, each a link to the task page.
  {
    const page = await journey("", 1440, 900);
    const current = page.locator("[data-stages] [data-stage-row][data-current='true']");
    await current.locator("button").click();
    const region = page.getByRole("region", { name: /任务与回看/ }); await region.waitFor();
    const links = region.locator("a[href*='/tasks/']");
    assert.ok(await links.count() > 0, "the opened milestone lists its Tasks");
    assert.match(await links.first().getAttribute("href") ?? "", new RegExp(`^/p/${projectId}/tasks/[0-9a-f-]+$`));
    await clean(page);
  }
  // The whole ladder stays on 目标与里程碑: present, absent (nothing drawn) and unreadable (阶梯读不到).
  const present = await journey("", 1440, 900);
  assert.equal(await present.locator("[data-ladder]").count(), 1);
  assert.match(await present.locator('[data-ladder-level="M0.5"]').innerText(), /未登记/, "a level with no status is marked 未登记");
  await clean(present);
  const absent = await journey("", 1440, 900, { ladder: "absent" });
  assert.equal(await absent.locator("[data-ladder], [data-ladder-error]").count(), 0, "no ladder element when the service says it is not available");
  await clean(absent);
  const noLadder = await journey("", 1440, 900, { ladder: "error" });
  assert.equal(await noLadder.locator("[data-ladder-error]").innerText(), "阶梯读不到");
  await clean(noLadder);
  // The reviewed ones sit in the folded 已回看的里程碑.
  const folded = await journey("", 1440, 900);
  assert.equal(await folded.locator("[data-folded-stages]").count(), 1);
  assert.equal(await folded.locator("[data-folded-stages]").evaluate(node => (node as HTMLDetailsElement).open), false);
  await clean(folded);

  // Unassigned: one select per row; choosing files the Task with task.stage.set, and the row and the count go once the reread shows it owned.
  const commands: Json[] = []; let filed: string | null = null;
  const withUnassigned = (value: Json) => ({ ...value, items: value.items.filter((item: Json) => item.taskId !== filed) });
  const filing = await journey("#unassigned", 1440, 900, { commands, work: withUnassigned, projection: value => { const v = five(value); return filed ? { ...v, tasksNoStage: { ...v.tasksNoStage, unowned: Math.max(0, v.tasksNoStage.unowned - 1) } } : v; } });
  await filing.locator("#unassigned summary").waitFor();
  await filing.locator("[data-unowned-task]").first().waitFor({ timeout: 10000 });
  const before = await filing.locator("[data-unowned-task]").count();
  assert.ok(before > 0, "the fixture has an open Task with no milestone");
  {
    const row = filing.locator("[data-unowned-task]").first();
    filed = await row.getAttribute("data-unowned-task");
    await row.locator("select").selectOption({ index: 1 });
    await filing.locator(`[data-unowned-task="${filed}"]`).waitFor({ state: "detached", timeout: 8000 });
    assert.equal(commands.length, 1);
    assert.equal(commands[0].type, "task.stage.set"); assert.equal(commands[0].taskId, filed); assert.ok(commands[0].stageId); assert.ok(commands[0].reason);
    assert.equal(await filing.locator("[data-unowned-task]").count(), before - 1);
  }
  await clean(filing);
  // No task-write permission: the select is there but disabled, with the reason beside it, and nothing is sent.
  const denied = await journey("#unassigned", 1440, 900, { permissions: [], commands });
  const deniedRow = denied.locator("[data-unowned-task]").first();
  await deniedRow.waitFor({ timeout: 10000 });
  assert.equal(await deniedRow.locator("select").isDisabled(), true);
  assert.match(await deniedRow.innerText(), /没有任务写权限/);
  await clean(denied);

  if (shots) { const { writeFile } = await import("node:fs/promises"); await writeFile(`${shots}/stages-readings.json`, JSON.stringify(readings, null, 1)); }
  assert.deepEqual(errors, []);
});
