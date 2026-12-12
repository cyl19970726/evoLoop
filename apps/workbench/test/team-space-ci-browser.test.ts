// Built-app regression for the team space (step 6 of docs/frontend/core-layout-design.md, design drawings TeamE and TodayE): 统筹安排 shows 现在的状态 and
// 今天的用量 as two cards, the system layer as three fixed positions and the business layer as one row per agent; its right column lists the conflicts with
// an icon per kind and the milestones ahead; the inner rail gives every section its icon, says how many trials wait for a review beside 职责 and lists the
// two layers with the empty seats; 分工讨论 is a view of 复盘; 今天's rail ends with 团队现在. Over the screenshot fixture at 1440×900 and 390×844.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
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
// The fixture's clock: its dates (a trial review two days behind, milestones on 12-02 and 12-07) are written against it.
const fixedNow = Date.parse("2026-11-10T03:00:00.000Z");

test("团队: 统筹安排 in cards, layers and rows; the rail's icons, hint and seats; 分工讨论 inside 复盘; 团队现在 on 今天", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId, agentKey, roles } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const root = `/p/${projectId}`;
  const open = async (width: number, height: number, path: string) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(fixedNow));
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`${fixture.base}${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("main").waitFor({ timeout: 30000 });
    return { page, context, errors };
  };
  const here = (page: any) => { const url = new URL(page.url()); return url.pathname + url.search; };
  const rail = async (page: any, width: number) => {
    if (width < 760 && !await page.getByRole("dialog").count()) { await page.getByRole("button", { name: "打开项目导航" }).click(); await page.waitForTimeout(300); }
    return page.locator(width < 760 ? ".mobile-navigation" : "aside[aria-label=项目导航]");
  };
  const closeDrawer = async (page: any, width: number) => { if (width < 760 && await page.getByRole("dialog").count()) { await page.keyboard.press("Escape"); await page.waitForTimeout(300); } };

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const { page, context, errors } = await open(width, height, `${root}/arrangement`);
    await page.getByRole("heading", { name: "统筹安排", exact: true }).waitFor({ state: "attached" });
    const main = page.locator(".arrangement-page");
    const rows = main.locator("[data-agent-row]");
    await rows.first().waitFor();

    // 1. 现在的状态: the three states as one bar with its numbers; 今天的用量: the figure, the share of the limit, one stretch per agent that used something.
    const state = main.locator("[data-team-card=state]");
    assert.match((await state.innerText()).replace(/\s+/g, " "), /2 运行中 1 等你 2 空闲/, `${width}: the state card counts agents by the one judged state`);
    assert.match(await state.locator("[data-figure=stacked-bar] [role=img]").getAttribute("aria-label") ?? "", /5 个智能体的状态/, `${width}: the bar is named for a screen reader`);
    const usage = main.locator("[data-team-card=usage]");
    await usage.locator("[data-usage-figure]").waitFor();
    assert.equal(await usage.locator("[data-usage-figure]").innerText(), "52");
    assert.match((await usage.innerText()).replace(/\s+/g, " "), /上限 150 万[\s\S]*万 token 输入，用了 35%/);
    assert.match(await main.locator("p", { hasText: "条待处理消息" }).innerText(), /项目里：\d+ 条待处理消息 · \d+ 个待答问题 · \d+ 项待验收/, `${width}: the directory's project-wide counts stay visible`);

    // 2. 系统层: Leader's position is held; 复盘 and 需求 are drawn as empty seats with what is true of them, never as agents.
    const system = main.locator("[data-team-layer=system]");
    assert.deepEqual(await system.locator("[data-system-slot]").evaluateAll((slots: Element[]) => slots.map(slot => slot.getAttribute("data-system-slot"))), ["held", "empty", "empty"]);
    const [leader, review, requirement] = await system.locator("[data-system-slot]").evaluateAll((slots: HTMLElement[]) => slots.map(slot => slot.innerText.replace(/\s+/g, " ")));
    assert.match(leader!, /统筹[\s\S]*空闲/);
    // 与 Leader 对话 is the drawing's place for it: a named icon button on the card's title row, beside the expand button, not a row of its own.
    const held = system.locator("[data-system-slot=held]");
    const chat = held.locator("[data-leader-chat]");
    assert.equal((await chat.innerText()).trim(), "", `${width}: 与 Leader 对话 is an icon`);
    assert.equal(await chat.getAttribute("aria-label"), "与 Leader 对话");
    const [chatBox, nameBox] = [await chat.boundingBox(), await held.getByRole("link", { name: /^统筹/ }).first().boundingBox()];
    assert.ok(chatBox && nameBox && Math.abs((chatBox.y + chatBox.height / 2) - (nameBox.y + nameBox.height / 2)) < 8, `${width}: it sits on the title row (${JSON.stringify({ chatBox, nameBox })})`);
    assert.match(review!, /复盘 未配置[\s\S]*智能体目录里没有做复盘的智能体/);
    assert.doesNotMatch(review!, /按日产出/, `${width}: the empty seat says what was read (no such agent in the directory), not who writes the brief`);
    assert.match(requirement!, /需求 在工作台外[\s\S]*在工作台外的对话里进行/);
    assert.equal(await system.getByRole("link", { name: "与 Leader 对话" }).getAttribute("href"),
      `${root}/sessions?${new URLSearchParams({ session: agentKey("lead"), return: `${root}/arrangement`, actor: "zhang-reviewer" })}`, `${width}: the agent page offers 返回统筹安排`);

    // 3. 业务层: one row per agent, the busiest first; the trial and the state as chips; a row opens to everything the agent holds.
    assert.deepEqual(await rows.evaluateAll((items: Element[]) => items.map(item => item.querySelector("a")?.textContent)), ["前端实现", "验收", "文档整理", "设计走查"]);
    const rowOf = (name: string) => rows.filter({ has: page.getByRole("link", { name, exact: true }) });
    assert.equal(await rowOf("验收").locator("[data-trial]:visible").getAttribute("data-trial"), "due", `${width}: a trial past its review date is 待回看`);
    assert.equal(await rowOf("验收").locator("[data-trial]:visible").innerText(), "待回看");
    assert.equal(await rowOf("设计走查").locator("[data-trial]:visible").innerText(), "试行中");
    assert.equal(await rowOf("设计走查").locator("[data-agent-state]:visible").innerText(), "等你", `${width}: an agent that asked the reader a question is 等你, not 空闲`);
    assert.match(await rowOf("设计走查").locator("[data-agent-doing]").innerText(), /在等你回一个问题/);
    assert.equal(await rowOf("前端实现").locator("[data-agent-state]:visible").innerText(), "运行中");
    assert.match((await rowOf("前端实现").locator("[data-agent-doing]").innerText()).replace(/\s+/g, " "), /任务列表与筛选 另有 3 项/);
    assert.match(await rowOf("前端实现").locator("[data-usage-cell]").getAttribute("title") ?? "", /今天用了 182,400 个令牌（输入）/);
    assert.equal(await rowOf("设计走查").locator("[data-usage-cell]").getAttribute("title"), "今天没有用量记录", `${width}: no ledger row today is no record, not 0`);
    assert.equal(await rowOf("设计走查").locator("[data-figure=meter] > *").count(), 0, `${width}: and its bar is drawn empty`);
    assert.equal(await rowOf("设计走查").locator("[data-agent-detail-toggle]").count(), 0, `${width}: an agent that holds nothing has nothing to open`);
    const toggle = rowOf("前端实现").locator("[data-agent-detail-toggle]");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await toggle.click();
    const detail = rowOf("前端实现").locator("[data-work-detail]");
    await detail.waitFor();
    assert.match(await detail.getByRole("group", { name: "正在做" }).innerText(), /任务列表与筛选/);
    assert.match(await detail.getByRole("group", { name: "已分派" }).innerText(), /右栏信息核对[\s\S]*待验收[\s\S]*智能体返回入口/);
    // Resident queue positions are zero-based. The claimed task at position 0 still precedes this held task at position 1.
    assert.match(await detail.getByRole("group", { name: "排队" }).innerText(), /日程提醒接入[\s\S]*第 2 位 · 暂停中/);
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    // 全部展开 opens every agent that holds something at once (what the old board showed without a click), and folds them again.
    const expandAll = main.locator("[data-expand-all]");
    await toggle.click();
    await detail.waitFor({ state: "detached" });
    assert.equal((await expandAll.innerText()).trim(), "全部展开");
    await expandAll.click();
    await main.locator("[data-agent-row] [data-work-detail]").first().waitFor();
    assert.equal(await main.locator("[data-agent-row] [data-work-detail]").count(), await main.locator("[data-agent-detail-toggle]").count(), `${width}: every row that holds something is open`);
    assert.ok(await main.locator("[data-agent-row] [data-work-detail]").count() >= 3);
    assert.equal((await expandAll.innerText()).trim(), "全部收起");
    await expandAll.click();
    await main.locator("[data-agent-row] [data-work-detail]").first().waitFor({ state: "detached" });
    assert.equal(await main.locator("[data-agent-row] [data-work-detail]").count(), 0);
    await toggle.click();
    await detail.waitFor();
    await page.getByRole("region", { name: /没有承接者的任务/ }).waitFor();
    // Read before the rail's drawer opens on a phone: it hides the page from role queries.
    const toneIn = (scope: any) => scope.locator("[data-avatar=agent][data-tone]").first().getAttribute("data-tone");
    const rowTone = await toneIn(rowOf("前端实现"));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `${width}: the page does not scroll sideways (${overflow}px)`);

    // 4. The right column (a drawer below 1100px): each risk with the icon of its kind, the milestones ahead with their dates. The header's button says
    // how many there are and opens the column, so a narrow screen has a sign of them in the page itself.
    const riskButton = main.locator("[data-risk-count]");
    assert.equal(await riskButton.isVisible(), width < 1100, `${width}: the button stands in for the right column only where that is a drawer`);
    if (width < 1100) {
      assert.equal((await riskButton.innerText()).replace(/\s+/g, " ").trim(), "冲突与风险 5");
      await riskButton.click();
    }
    const risks = page.getByRole("region", { name: "冲突与风险" });
    await risks.waitFor();
    assert.deepEqual(await risks.locator("[data-risk]").evaluateAll((items: Element[]) => items.map(item => item.getAttribute("data-risk"))),
      ["review-due", "milestone-idle", "waiting", "overdue", "dependency"], `${width}: what waits for a review, what nobody pushes and who waits come before the task risks`);
    assert.match(await risks.innerText(), /1 项职责的试行待回看[\s\S]*「分工按负载收紧」没有任务[\s\S]*设计走查在等你/);
    assert.equal(await risks.locator("[data-risk] [data-icon]").count(), 5, `${width}: every row has its icon`);
    const near = page.getByRole("region", { name: "快到期的里程碑" });
    const milestones = await near.locator("[data-near-milestone]").evaluateAll((items: HTMLElement[]) => items.map(item => item.innerText.replace(/\s+/g, " ")));
    assert.equal(milestones.length, 2);
    assert.match(milestones[0]!, /^12-02 首个可用版本 \d+ 天$/, `${width}: the nearest date first, in numerals, with the days left`);
    assert.match(milestones[1]!, /^12-07 分工按负载收紧 \d+ 天$/);
    // 空闲 means the same on the card and here (agents by state); who holds no work is said apart, in its own words.
    const idleBox = page.getByRole("region", { name: "空闲与过载" });
    assert.equal(await idleBox.locator("[data-idle-line]").innerText(), "2 个空闲，没有过载的。", `${width}: the same 2 as the 现在的状态 card`);
    const free = await idleBox.locator("[data-free-list] li").evaluateAll((items: HTMLElement[]) => items.map(item => item.innerText.replace(/\s+/g, " ")));
    assert.equal(free.length, 1);
    assert.match(free[0]!, /设计走查 没有任务，在等你$/, `${width}: who holds no work, with what is true of it`);
    assert.doesNotMatch(await idleBox.locator("[data-free-list]").innerText(), /空闲/, `${width}: an agent that waits for the reader is not called 空闲 anywhere`);
    if (width < 1100) { await page.getByRole("button", { name: "关闭右栏" }).click(); await page.waitForTimeout(300); }
    else {
      // Folded by the reader, the column is out of sight on a wide screen too: the header's button takes its place there, and opens it again.
      await page.getByRole("button", { name: "收起右栏" }).click();
      await riskButton.waitFor();
      assert.equal((await riskButton.innerText()).replace(/\s+/g, " ").trim(), "冲突与风险 5", `${width}: the count stays on the page while the column is folded`);
      await riskButton.click();
      await page.getByRole("region", { name: "冲突与风险" }).waitFor();
      assert.equal(await riskButton.isVisible(), false, `${width}: and steps aside once the column is back`);
    }

    // 5. The inner rail: each section with its icon, 职责 with the trials that wait for a review, the two layers, the empty seats and who waits.
    const navigation = await rail(page, width);
    const sections = navigation.getByRole("navigation", { name: "团队分区" });
    assert.deepEqual(await sections.locator("[data-section-icon]").evaluateAll((icons: Element[]) => icons.map(icon => `${icon.getAttribute("data-section-icon")}:${icon.getAttribute("data-icon")}`)),
      ["arrangement:grid", "roles:id-card", "reviews:history"]);
    assert.equal(await sections.locator("[data-section-hint=roles] [aria-hidden]").innerText(), "1 个待回看");
    assert.equal(await sections.locator("[data-section-hint]").count(), 1, `${width}: only 职责 carries a hint`);
    const directory = navigation.locator(".session-navigation");
    assert.deepEqual(await directory.locator("[data-nav-layer]").evaluateAll((groups: Element[]) => groups.map(group => group.getAttribute("data-nav-layer"))), ["system", "business"]);
    assert.deepEqual(await directory.locator("[data-nav-layer] [data-nav-caption]").evaluateAll((labels: HTMLElement[]) => labels.map(label => `${label.innerText}|${label.title}`)), ["系统层|1 个", "业务层|4 个"], `${width}: a layer's caption is its name; the count is its title`);
    // The directory starts right under the sections: search and 连接或建立 are two 24px icon buttons at the right end of the first layer's caption row
    // (the drawing has no row for them), and the field opens under the caption when asked for. There is no 个等你处理 filter.
    const tools = directory.locator("[data-nav-layer=system] [data-directory-tools]");
    assert.deepEqual(await tools.getByRole("button").evaluateAll((buttons: HTMLElement[]) => buttons.map(button => `${button.getAttribute("aria-label")}:${Math.round(button.getBoundingClientRect().width)}`)),
      ["搜索智能体:24", "连接或建立智能体:24"], `${width}: two small icon buttons`);
    const [toolsBox, captionBox] = [await tools.boundingBox(), await directory.locator("[data-nav-layer=system] [data-nav-caption]").boundingBox()];
    assert.ok(toolsBox && captionBox && toolsBox.x > captionBox.x + 40 && Math.abs((toolsBox.y + toolsBox.height) - (captionBox.y + captionBox.height)) < 8, `${width}: on the caption's row, at its right end`);
    assert.equal(await directory.locator(".session-nav-waiting").count(), 0);
    // Each button is drawn whole inside the caption row and nothing lies over it: just inside each of its four edges (its corners are rounded, so not
    // there) the button itself is what a press reaches.
    const uncovered = () => directory.locator("[data-directory-tools]").getByRole("button").evaluateAll((buttons: HTMLElement[]) => buttons.map(button => {
      const box = button.getBoundingClientRect(), row = button.closest("[data-directory-tools]")!.parentElement!.getBoundingClientRect();
      const midX = box.left + box.width / 2, midY = box.top + box.height / 2;
      const corners = [[midX, box.top + 1], [midX, box.bottom - 1], [box.left + 1, midY], [box.right - 1, midY]];
      const reached = corners.every(([x, y]) => { const hit = document.elementFromPoint(x!, y!); return !!hit && (hit === button || button.contains(hit)); });
      return `${button.getAttribute("aria-label")}:${box.top >= row.top - 0.5 && box.bottom <= row.bottom + 0.5 ? "inside" : "outside"}:${reached ? "reached" : "covered"}`;
    }));
    assert.deepEqual(await uncovered(), ["搜索智能体:inside:reached", "连接或建立智能体:inside:reached"], `${width}: the caption's buttons are whole and uncovered`);
    assert.equal(await directory.getByRole("textbox", { name: "搜索智能体名称或职责" }).count(), 0);
    await directory.getByRole("button", { name: "搜索智能体" }).click();
    await directory.getByRole("textbox", { name: "搜索智能体名称或职责" }).fill("验收");
    assert.deepEqual(await uncovered(), ["收起搜索:inside:reached", "连接或建立智能体:inside:reached"], `${width}: the open search field does not cover them either (they follow the first group shown)`);
    // The search waits a moment after typing, then reads: the other rows go once the answer is in.
    await directory.locator("a.session-nav-item").filter({ hasText: "前端实现" }).waitFor({ state: "detached" });
    await directory.locator("a.session-nav-item").filter({ hasText: "验收" }).waitFor();
    assert.deepEqual(await directory.locator("a.session-nav-item .session-nav-name").allInnerTexts(), ["验收"], `${width}: the search filters the directory`);
    // Closing the search with words still in it clears them: no filter stays on that the reader cannot see.
    await directory.getByRole("button", { name: "收起搜索" }).click();
    await directory.getByRole("textbox", { name: "搜索智能体名称或职责" }).waitFor({ state: "detached" });
    await directory.locator("[data-system-seat]").first().waitFor();
    await directory.locator("a.session-nav-item").filter({ hasText: "前端实现" }).waitFor();
    assert.deepEqual(await directory.locator("[data-system-seat]").evaluateAll((seats: HTMLElement[]) => seats.map(seat => seat.innerText.replace(/\s+/g, " "))), ["复盘 未配置", "需求 在工作台外"]);
    assert.equal(await directory.locator("[data-system-seat] a").count(), 0, `${width}: an empty seat is not a link`);
    assert.equal(await directory.locator("[data-nav-layer=system] [data-avatar=agent][data-shape=square]").count(), 1, `${width}: the system layer's agent sits on a square`);
    assert.equal(await directory.locator("[data-nav-layer=business] [data-avatar=agent][data-shape=circle]").count(), 4, `${width}: the business layer's on circles`);
    // As the canvas draws them: Leader is the flag on a square; the empty seats are dashed circles with their own figures; a business agent stands on
    // its duty's colour itself, with the figure its duty names.
    assert.equal(await directory.locator("[data-nav-layer=system] [data-avatar=agent]").first().getAttribute("data-glyph"), "leader");
    assert.deepEqual(await directory.locator("[data-system-seat] [data-avatar=seat]").evaluateAll((seats: HTMLElement[]) => seats.map(seat => { const s = getComputedStyle(seat);
      const width = seat.getBoundingClientRect().width;
      return `${seat.getAttribute("data-glyph")}:${seat.querySelector("svg")?.getAttribute("data-icon")}:${s.borderTopStyle}:${parseFloat(s.borderTopLeftRadius) >= width / 2 ? "round" : s.borderTopLeftRadius}:${width}`; })),
      ["replay:replay:dashed:round:28", "message:message:dashed:round:28"], `${width}: 复盘 and 需求 are dashed circles`);
    const grounds = await directory.locator("[data-nav-layer=business] [data-avatar=agent]").evaluateAll((avatars: HTMLElement[]) => avatars.map(avatar => {
      const probe = document.createElement("span"); probe.style.backgroundColor = `var(--role-${avatar.getAttribute("data-tone")})`; document.body.append(probe);
      const duty = getComputedStyle(probe).backgroundColor; probe.remove();
      return { tone: avatar.getAttribute("data-tone"), glyph: avatar.getAttribute("data-glyph"), figure: avatar.querySelector("svg")?.getAttribute("data-icon"), ground: getComputedStyle(avatar).backgroundColor, duty, size: avatar.getBoundingClientRect().width };
    }));
    for (const avatar of grounds) {
      assert.ok(avatar.tone, `${width}: a business agent has its duty's colour`);
      assert.equal(avatar.ground, avatar.duty, `${width}: the ${avatar.tone} avatar's ground is --role-${avatar.tone} itself`);
      assert.equal(avatar.figure, avatar.glyph, `${width}: the figure is the one the duty names`);
      assert.equal(avatar.size, 28, `${width}: 28px in the rail, as drawn`);
    }
    assert.ok(grounds.some(avatar => avatar.glyph !== "person"), `${width}: the fixture's duties name their kinds of work (${grounds.map(avatar => avatar.glyph)})`);
    assert.deepEqual(await directory.locator("a.session-nav-item:has([data-nav-waiting])").evaluateAll((items: Element[]) => items.map(item => item.querySelector(".session-nav-name")?.textContent)), ["设计走查"]);
    // The same agent has the same colour in the rail and in the table.
    assert.ok(rowTone, `${width}: the table's avatar takes its duty's colour`);
    assert.equal(await toneIn(directory.locator("a.session-nav-item", { hasText: "前端实现" })), rowTone, `${width}: one colour per duty`);
    assert.equal(await toneIn(directory.locator("a.session-nav-item", { hasText: "统筹" })), "ink", `${width}: Leader stands on ink`);

    // 6. 分工讨论 is a view of 复盘: its own address, no entry of its own, 复盘 stays marked.
    await sections.getByRole("link", { name: "复盘", exact: true }).click();
    await page.getByRole("heading", { name: "组织复盘", exact: true }).waitFor({ state: "attached" });
    await closeDrawer(page, width);
    const views = page.getByRole("navigation", { name: "复盘的视图" }).locator(":visible").first();
    await views.waitFor();
    await page.getByRole("navigation", { name: "复盘的视图" }).getByRole("link", { name: "分工讨论" }).click();
    await page.getByRole("heading", { name: "分工讨论", exact: true, level: 1 }).waitFor({ state: "attached" });
    assert.equal(here(page), `${root}/discussions`);
    const marked = async () => (await rail(page, width)).getByRole("navigation", { name: "团队分区" }).locator("> ul > li > a[aria-current=page]").evaluateAll((links: HTMLElement[]) => links.map(link => link.querySelector("span")?.textContent));
    assert.deepEqual(await marked(), ["复盘"], `${width}: 分工讨论 marks 复盘`);
    assert.equal(await (await rail(page, width)).getByRole("navigation", { name: "团队分区" }).locator("> ul > li > a", { hasText: "分工讨论" }).count(), 0, `${width}: and has no entry of its own`);
    await closeDrawer(page, width);

    assert.deepEqual(errors, [], `${width}: no page error`);
    await context.close();
  }

  // 8. 职责: each duty in its colour with where its trial stands; a trial past its review date is drawn as a span with the overdue part striped.
  {
    const { page, context, errors } = await open(1440, 900, `${root}/roles?role=${roles.verify.id}`);
    await page.getByRole("heading", { name: "独立验收", exact: true, level: 1 }).waitFor({ state: "attached" });
    const directory = page.getByRole("navigation", { name: "职责目录" });
    assert.deepEqual(await directory.locator("a:has([data-role-trial])").evaluateAll((rows: HTMLElement[]) => rows.map(row => `${row.querySelector("span.truncate")?.textContent}:${row.querySelector("[data-role-trial]")?.getAttribute("data-role-trial")}`)),
      ["功能开发:active", "独立验收:due", "体验设计:trial", "统筹:active", "文档整理:other"]);
    assert.equal(await directory.locator("[data-role-trial=due]").innerText(), "待回看");
    assert.equal(await directory.locator("[data-role-trial=due]").getAttribute("data-tone"), "overdue", "待回看 is striped, so it does not rest on colour");
    const panel = page.getByRole("complementary", { name: "右栏" });
    const bar = panel.locator("[data-trial-bar]");
    assert.equal(await bar.getAttribute("data-trial-bar"), "due");
    assert.match(await bar.locator("[role=img]").getAttribute("aria-label") ?? "", /^试行从 10-25 开始，回看日 11-08，已过 2 天/);
    assert.equal(await bar.locator("[data-tone=overdue]").count(), 1, "the part past the review date is its own striped stretch");
    assert.match(await panel.locator("[data-role-overdue]").innerText(), /回看日已过 2 天，还没有回看记录/);
    // A duty that is not on trial has no bar: nothing is drawn for dates it does not have.
    await directory.getByRole("link", { name: /功能开发/ }).click();
    await page.getByRole("heading", { name: "功能开发", exact: true, level: 1 }).waitFor({ state: "attached" });
    assert.equal(await panel.locator("[data-trial-bar]").count(), 0);
    assert.equal(await panel.locator("[data-role-overdue]").count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 7. 今天's rail ends with 团队现在: who runs, who waits for the reader, and the way to 统筹安排.
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const { page, context, errors } = await open(width, height, `${root}/overview`);
    await page.getByRole("heading", { name: "今天", exact: true }).waitFor({ state: "attached" });
    const card = (await rail(page, width)).locator("[data-team-now]");
    await card.getByText("在等你回一个问题").waitFor();
    assert.match((await card.innerText()).replace(/\s+/g, " "), /团队现在 2 个在运行[\s\S]*设计走查在等你回一个问题。/);
    assert.equal(await card.locator("[data-avatar=agent]").count(), 5, `${width}: every agent of the directory, Leader first`);
    assert.equal(await card.locator("[data-avatar=agent]").first().getAttribute("data-shape"), "square");
    await card.click();
    await page.getByRole("heading", { name: "统筹安排", exact: true }).waitFor({ state: "attached" });
    assert.equal(here(page), `${root}/arrangement`);
    assert.deepEqual(errors, [], `${width}: no page error`);
    await context.close();
  }
});
