// Built-app regression for the finish of the team space and the agent page against the drawings (tools/design-canvas TeamE and AgentE,
// docs/frontend/pages/team.md and sessions.md). The agent page: the header's small line is the layer alone (the status sentence is the chip's
// hint), the conversation is one column at most 720px wide from the left with 18px between entries, a reply's and a message's quiet line shows on
// hover, the round in progress says what it said and then shows its activity card open, a step's duration shows on hover, the composer is a
// 1px line-strong card whose hint lines take no room until it is used, and the right column's first row ends with 收起右栏. 统筹安排: the
// business table's columns are the drawing's, a row's expand button shows on hover, 今天的用量's limit links to 项目用量, and 重新读取 turns
// until every read it asked for is back. 分工讨论 offers 准备讨论 once, in its header; a question's 其他 text box has the composer's edge.
// Over the screenshot fixture (FIXTURE_ACTIVE_ROUND adds a round in progress) at 1440 × 900 unless a subtest says otherwise.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
// Playwright is not a dependency (it is loaded from the module path above), so its pages and locators go untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browserless = any;

test("智能体页与统筹安排按画稿收尾：页头、对话列、悬停的小字、进行中的一轮、输入框、右栏顶行、业务层表格、用量上限、重新读取", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  Object.assign(process.env, { FIXTURE_ACTIVE_ROUND: "1" });
  t.after(() => { delete process.env.FIXTURE_ACTIVE_ROUND; });
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { NOW, projectId, token, agentKey, actorId, roles } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href) as Record<string, Browserless>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const open = async (path: string, width = 1440, height = 900, touch = false, setup?: (page: Browserless) => Promise<void>) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await setup?.(page);
    await page.goto(`${fixture.base}${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    return { page, context, errors };
  };
  const opacity = (locator: Browserless) => locator.evaluate((el: HTMLElement) => Number(getComputedStyle(el).opacity));
  const finishTransitions = (locator: Browserless) => locator.evaluateAll(async (elements: HTMLElement[]) => {
    await Promise.all(elements.flatMap(el => el.getAnimations()).map(animation => animation.finished));
  });

  await t.test("the agent page", async () => {
    const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    t.after(() => context.close());
    const timeline = page.getByRole("log", { name: "消息与工具时间线" });
    await timeline.locator('[data-workspace-entry="answer-active"]').waitFor();
    await timeline.locator('[data-workspace-entry="tool-change"]').waitFor();

    // Header: 16px above and below, 32px at the sides; the small line is the layer alone; the status sentence is the chip's hint and is read with it.
    const header = page.locator(".session-detail-header");
    const pad = await header.evaluate((el: HTMLElement) => { const s = getComputedStyle(el); return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].join(" "); });
    assert.equal(pad, "16px 32px 16px 32px", "the header band's padding is the drawing's");
    assert.equal((await header.locator("h1 + p").innerText()).trim(), "业务层的智能体", "the small line under the name says the layer and nothing else");
    const status = header.locator("[data-header-status]");
    const sentence = (await status.locator(".session-status-badge").textContent())!.trim();
    assert.ok(sentence.length > 0);
    assert.equal(await status.getAttribute("title"), sentence, "the status sentence is the chip's hover hint");
    assert.equal(await status.locator(".session-status-badge").evaluate((el: HTMLElement) => el.getBoundingClientRect().width <= 1), true, "and read, not shown, beside it");

    // The conversation: one column at most 720px wide from its left edge, 18px between entries.
    const column = await timeline.evaluate((el: HTMLElement) => {
      const box = el.getBoundingClientRect();
      const entries = [...el.querySelectorAll<HTMLElement>("[data-workspace-entry]")].map(entry => entry.getBoundingClientRect()).filter(rect => rect.width > 0);
      return { gap: getComputedStyle(el).rowGap, left: Math.min(...entries.map(rect => rect.left)) - box.left, right: Math.max(...entries.map(rect => rect.right)) - box.left, width: box.width };
    });
    assert.equal(column.gap, "18px");
    assert.ok(column.left <= 1 && column.right <= 721, `the entries stand in the first 720px of the column, from its left (${JSON.stringify(column)})`);
    // The right column is the drawing's 340; after the 248px sidebar and the page's 32px the conversation starts at 280 and is 720 wide.
    assert.equal(Math.round((await page.locator("aside[aria-label=右栏]").boundingBox())?.width ?? 0), 340, "the agent page's right column is 340 wide");
    const span = await timeline.evaluate((el: HTMLElement) => { const boxes = [...el.querySelectorAll<HTMLElement>("[data-workspace-entry]")].map(entry => entry.getBoundingClientRect()).filter(rect => rect.width > 0);
      return [Math.round(Math.min(...boxes.map(rect => rect.left))), Math.round(Math.max(...boxes.map(rect => rect.right)))]; });
    assert.deepEqual(span, [280, 1000], "the conversation spans 280–1000");

    // A reply's quiet line (who, when, 查看来源) takes no room and shows on hover.
    const reply = timeline.locator('[data-workspace-entry="answer-active"]');
    const replyLine = reply.locator("[data-reply-footer=quiet]");
    assert.equal(await replyLine.evaluate((el: HTMLElement) => getComputedStyle(el).position), "absolute", "the line is laid over the gap, so the rhythm stays");
    assert.equal(await opacity(replyLine), 0, "at rest it is not shown");
    await reply.hover();
    await finishTransitions(replyLine);
    assert.equal(await opacity(replyLine), 1, "hovering the reply shows it");
    // Shown, it lies in the 18px gap and ends above the next entry: it never takes a press meant for what follows.
    const clear = (line: Browserless) => line.evaluate((el: HTMLElement) => { const entry = el.closest("[data-workspace-entry]")!;
      let next = entry.nextElementSibling; while (next && next.getBoundingClientRect().height === 0) next = next.nextElementSibling;
      return next ? Math.round(next.getBoundingClientRect().top - el.getBoundingClientRect().bottom) : null; });
    const replyClear = await clear(replyLine);
    assert.ok(replyClear !== null && replyClear >= 1, `the reply's line ends above the next entry (${replyClear}px)`);
    // The person's message is the drawing's bubble: 16px text, 12px above and below and 14px at the sides, the corner under it cut; its line shows on hover.
    const message = timeline.locator('[data-workspace-entry="message:m3"]');
    const bubble = message.locator("[data-bubble-footer]").locator("xpath=preceding-sibling::div[1]");
    const look = await bubble.evaluate((el: HTMLElement) => { const s = getComputedStyle(el); return { size: s.fontSize, pad: `${s.paddingTop} ${s.paddingRight}`, cut: s.borderBottomRightRadius, round: s.borderTopLeftRadius }; });
    assert.deepEqual(look, { size: "16px", pad: "12px 14px", cut: "3px", round: "16px" });
    assert.equal(await bubble.locator("xpath=..").evaluate((el: HTMLElement) => getComputedStyle(el).maxWidth), "80%", "at most 80% of the column, as the drawing's");
    const messageLine = message.locator("[data-bubble-footer=quiet]");
    await page.mouse.move(5, 5);
    await finishTransitions(messageLine);
    assert.equal(await opacity(messageLine), 0);
    await message.locator("[data-bubble-footer]").locator("xpath=preceding-sibling::div[1]").hover();
    await finishTransitions(messageLine);
    assert.equal(await opacity(messageLine), 1);
    const messageClear = await clear(messageLine);
    assert.ok(messageClear !== null && messageClear >= 1, `the message's line ends above the next entry (${messageClear}px)`);

    // The round in progress, as the drawing: what it said first, then its activity card, open, with every step in the record's order.
    const order = await timeline.evaluate((el: HTMLElement) => {
      const said = el.querySelector('[data-workspace-entry="answer-active"]'), card = el.querySelector('[data-workspace-entry="tool-read-1"]')?.closest(".workspace-tools");
      return said && card ? !!(said.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
    });
    assert.equal(order, true, "the reply so far stands above the round's card");
    const card = timeline.locator(".workspace-tools").filter({ has: page.locator('[data-workspace-entry="tool-read-1"]') });
    assert.equal(await card.locator(".workspace-tools-toggle").getAttribute("aria-expanded"), "true");
    assert.deepEqual(await card.locator("li.workspace-tool").evaluateAll((items: HTMLElement[]) => items.map(item => item.dataset.workspaceEntry)), ["tool-read-1", "tool-read-2", "tool-change"]);
    // A step's duration and 详情 show on hover; the state mark stays.
    const step = card.locator('li.workspace-tool[data-workspace-entry="tool-read-1"]');
    const quiet = step.locator("[data-step-meta=quiet], [data-step-action=quiet]");
    assert.ok(await quiet.count() >= 1, "the step has a quiet part");
    await page.mouse.move(5, 5);
    await finishTransitions(quiet);
    assert.deepEqual(await quiet.evaluateAll((items: HTMLElement[]) => items.map(item => Number(getComputedStyle(item).opacity))), Array(await quiet.count()).fill(0));
    await step.hover();
    await finishTransitions(quiet);
    assert.deepEqual(await quiet.evaluateAll((items: HTMLElement[]) => items.map(item => Number(getComputedStyle(item).opacity))), Array(await quiet.count()).fill(1));
    assert.equal(await step.locator("[data-step-state]").evaluate((el: HTMLElement) => Number(getComputedStyle(el).opacity)), 1);

    // The composer card: a 1px line in the line-strong colour (not the text colour) and 16px corners; its hint lines take no room until it is used.
    const host = page.locator(".session-composer-host");
    const box = host.getByRole("combobox", { name: "消息" });
    const cardBox = host.locator("[data-composer-tools]").locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
    const border = await cardBox.evaluate((el: HTMLElement) => { const probe = document.createElement("span"); probe.style.color = "var(--border-strong)"; document.body.append(probe);
      const want = getComputedStyle(probe).color; probe.remove(); const s = getComputedStyle(el); return { width: s.borderTopWidth, colour: s.borderTopColor, want, text: s.color, radius: s.borderTopLeftRadius }; });
    assert.equal(border.width, "1px"); assert.equal(border.colour, border.want, "the line is the line-strong token"); assert.notEqual(border.colour, border.text, "not the text colour");
    assert.equal(border.radius, "16px");
    assert.ok(((await host.boundingBox())?.width ?? 0) <= 720.5, "the composer is at most 720px wide");
    // The running fixture offers both choices. The destination stays above the box and the key hints take no room.
    const note = host.locator("[data-destination]"), hints = host.locator("[data-composer-hints]");
    const ways = host.getByRole("group", { name: "发送方式" });
    await ways.getByRole("button", { name: "插入当前这一轮", exact: true }).waitFor();
    assert.equal(await ways.getByRole("button", { name: "排到这一轮之后", exact: true }).isVisible(), true);
    assert.match(await note.innerText(), /默认排在这一轮之后，不打断它/, "where the message goes is shown without focus");
    assert.ok(((await note.boundingBox())?.height ?? 0) > 10);
    assert.equal((await note.innerText()).match(/排在这一轮之后/g)?.length, 1, "the default is stated once in the destination");
    assert.equal(await host.locator("[data-composer-meta]").getByText(/排在这一轮之后/).count(), 0);
    assert.match(await hints.innerText(), /模型[\s\S]*Enter 排到这一轮之后 · ⌘\/Ctrl\+Enter 插入当前这一轮/);
    assert.equal(await hints.evaluate((el: HTMLElement) => getComputedStyle(el).position), "absolute", "the hints take no room");
    assert.equal(await opacity(hints), 0);
    const sendAt = await host.locator("[data-composer-tools] button").last().boundingBox();
    await box.focus();
    await finishTransitions(hints);
    assert.equal(await opacity(hints), 1, "the hints show while the composer holds the focus");
    assert.deepEqual(await host.locator("[data-composer-tools] button").last().boundingBox(), sendAt, "showing them moves no button under a click");
    const link = host.getByRole("button", { name: "关联当前任务" });
    assert.equal(Math.round((await link.boundingBox())?.width ?? 0), 36, "关联当前任务 is the drawing's 36px button");

    // The right column's first row: the switch, 重新读取 and 收起右栏, which closes the column (会话详情 in the header opens it again).
    const panel = page.locator(".session-panel").filter({ visible: true }).first();
    const close = panel.getByRole("button", { name: "收起右栏" });
    const [closeBox, tabsBox] = [await close.boundingBox(), await panel.getByRole("tablist", { name: "动态与资料库" }).boundingBox()];
    assert.ok(closeBox && tabsBox && Math.abs((closeBox.y + closeBox.height / 2) - (tabsBox.y + tabsBox.height / 2)) < 4 && closeBox.x > tabsBox.x + tabsBox.width, "收起右栏 ends the switch's row");
    await close.click();
    await page.locator(".session-panel").filter({ visible: true }).waitFor({ state: "detached" }).catch(() => undefined);
    assert.equal(await page.locator(".session-panel").filter({ visible: true }).count(), 0, "the column is closed");
    assert.equal(await header.getByRole("button", { name: "会话详情" }).getAttribute("aria-expanded"), "false");
    assert.deepEqual(errors, []);
  });

  await t.test("at 1280 with the right column open, the header keeps its chips on the name's row and no status sentence to cut", async () => {
    const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`, 1280, 800);
    t.after(() => context.close());
    const header = page.locator(".session-detail-header");
    await header.locator("[data-header-status]").waitFor();
    if (await header.getByRole("button", { name: "会话详情" }).getAttribute("aria-expanded") !== "true") await header.getByRole("button", { name: "会话详情" }).click();
    await page.locator(".session-panel").filter({ visible: true }).first().waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0, "at 1280 the column stands beside the page, not over it");
    const [name, chip, task] = [await header.locator("h1").boundingBox(), await header.locator("[data-header-status]").boundingBox(), await header.locator("[data-header-status] + a").boundingBox()];
    const middle = (box: { y: number; height: number } | null) => box ? box.y + box.height / 2 : NaN;
    assert.ok(Math.abs(middle(chip) - middle(name)) < 14 && Math.abs(middle(task) - middle(name)) < 14, `the state and the task chips are on the name's row (${JSON.stringify({ name, chip, task })})`);
    assert.equal(await header.locator("h1 + p").evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth), true, "the small line is whole");
    assert.deepEqual(errors, []);
  });

  await t.test("a card the reader had open does not fold when the next round starts", async () => {
    const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    t.after(() => context.close());
    const timeline = page.getByRole("log", { name: "消息与工具时间线" });
    await timeline.locator('[data-workspace-entry="tool-change"]').waitFor();
    const cardOf = (entry: string) => timeline.locator(".workspace-tools").filter({ has: page.locator(`[data-workspace-entry="${entry}"]`) }).locator(".workspace-tools-toggle");
    assert.equal(await cardOf("tool-3").getAttribute("aria-expanded"), "true", "the newest finished round is open");
    // A folded card lists no steps, so the oldest round is the first group.
    const oldest = timeline.locator(".workspace-tools").first().locator(".workspace-tools-toggle");
    assert.equal(await oldest.getAttribute("aria-expanded"), "false", "an older one is folded");
    // The round in progress ends and the next one starts, as the live read says it.
    const stamp = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
    await page.route(/\/timeline\/updates/, (route: Browserless) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      cursor: "4", resetRequired: false, freshness: "live", limitations: [], activeTurnId: "turn-6",
      turns: [{ id: "turn-5", state: "completed", startedAt: stamp(6), completedAt: stamp(1), origin: null }, { id: "turn-6", state: "running", startedAt: stamp(0.5), completedAt: null, origin: null }],
      entries: [{ id: "tool-next", kind: "tool", name: "Read file", summary: "Read file docs/frontend/pages/sessions.md", state: "running", turnId: "turn-6", nativeItemId: "tool-next",
        nativeKind: null, author: { kind: "native", id: null, label: "原生工具" }, origin: null, occurredAt: stamp(0.4), observedAt: stamp(0.4), freshness: "live", truncated: false,
        durationMs: null, exitCode: null, detailAvailable: false, detailReason: null }] }) }));
    await timeline.locator('[data-workspace-entry="tool-next"]').waitFor();
    assert.equal(await cardOf("tool-next").getAttribute("aria-expanded"), "true", "the new round's card is open");
    assert.equal(await cardOf("tool-change").getAttribute("aria-expanded"), "true", "the round that just ended is open");
    assert.equal(await cardOf("tool-3").getAttribute("aria-expanded"), "true", "the card the reader had open stays open: what they read does not jump");
    assert.equal(await oldest.getAttribute("aria-expanded"), "false", "a card first seen folded stays folded");
    assert.deepEqual(errors, []);
  });

  await t.test("when the next round starts while the reader is up in the conversation, the line they read stays put, without the browser's own scroll anchoring (#561)", async () => {
    const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`, 1440, 640);
    t.after(() => context.close());
    const timeline = page.getByRole("log", { name: "消息与工具时间线" });
    await timeline.locator('[data-workspace-entry="tool-change"]').waitFor();
    await page.waitForTimeout(600);   // the landing on the last reply has settled
    const card = timeline.locator(".workspace-tools").filter({ has: page.locator('[data-workspace-entry="tool-3"]') });
    assert.equal(await card.locator(".workspace-tools-toggle").getAttribute("aria-expanded"), "true");
    // Safari keeps no place by itself (no scroll anchoring): with Chrome's turned off, only the page can keep it. The reader scrolls up until the open
    // card of the round before ends just above the view, and reads what follows it.
    // The fixture's conversation is short, so room is added at its end for the reader to be up in it (nothing above the line read changes).
    await timeline.evaluate(async (el: HTMLElement) => {
      el.style.overflowAnchor = "none";
      el.style.paddingBottom = `${el.clientHeight}px`;
      // Let the resize observer process the changed padding before simulating the reader's scroll.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await timeline.evaluate((el: HTMLElement) => {
      const tools = el.querySelector('[data-workspace-entry="tool-3"]')!.closest(".workspace-tools")!;
      el.scrollTop += tools.getBoundingClientRect().bottom - el.getBoundingClientRect().top + 10;
    });
    await page.getByRole("button", { name: "回到最新内容", exact: true }).waitFor();
    const before = await timeline.evaluate((el: HTMLElement) => {
      const viewport = el.getBoundingClientRect();
      const entry = [...el.querySelectorAll<HTMLElement>("[data-workspace-entry]")].find(item => {
        const rect = item.getBoundingClientRect();
        return rect.top >= viewport.top && rect.bottom <= viewport.bottom && rect.height > 0;
      });
      return entry ? { id: entry.dataset.workspaceEntry!, top: entry.getBoundingClientRect().top - viewport.top,
        below: el.scrollHeight - el.scrollTop - el.clientHeight } : null;
    });
    assert.ok(before, "the viewport contains a conversation entry before the next round starts");
    assert.ok(before.below >= 90, `the reader is up in the conversation, not following its end (${before.below}px below)`);
    const at = () => timeline.evaluate((el: HTMLElement, id: string) => el.querySelector<HTMLElement>(`[data-workspace-entry="${id}"]`)!.getBoundingClientRect().top - el.getBoundingClientRect().top, before.id);
    // The round in progress ends and the next one starts, as the live read says it (the same answer as the test above).
    const stamp = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
    await page.route(/\/timeline\/updates/, (route: Browserless) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      cursor: "4", resetRequired: false, freshness: "live", limitations: [], activeTurnId: "turn-6",
      turns: [{ id: "turn-5", state: "completed", startedAt: stamp(6), completedAt: stamp(1), origin: null }, { id: "turn-6", state: "running", startedAt: stamp(0.5), completedAt: null, origin: null }],
      entries: [{ id: "tool-next", kind: "tool", name: "Read file", summary: "Read file docs/frontend/pages/sessions.md", state: "running", turnId: "turn-6", nativeItemId: "tool-next",
        nativeKind: null, author: { kind: "native", id: null, label: "原生工具" }, origin: null, occurredAt: stamp(0.4), observedAt: stamp(0.4), freshness: "live", truncated: false,
        durationMs: null, exitCode: null, detailAvailable: false, detailReason: null }] }) }));
    await timeline.locator('[data-workspace-entry="tool-next"]').waitFor({ state: "attached" });
    await page.waitForTimeout(600);
    const after = await at();
    assert.ok(Math.abs(after - before.top) <= 1, `what the reader is on stays where it was (${before.top} → ${after})`);
    assert.equal(await card.locator(".workspace-tools-toggle").getAttribute("aria-expanded"), "true", "the card above did not fold by itself");
    assert.deepEqual(errors, []);
  });

  // What shows on hover on a desktop is there all the time on a touch screen (no hover to bring it), taking its place; and a keyboard that reaches it
  // brings it up. The parts: a message's and a reply's quiet line, a step's duration and 详情, a business row's expand button.
  const quietParts = (page: Browserless) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(
    "[data-bubble-footer=quiet], [data-reply-footer=quiet], [data-step-meta=quiet], [data-step-action=quiet], [data-agent-detail-toggle]")]
    .map(el => { const part = el.matches("[data-agent-detail-toggle]") ? el.parentElement! : el;
      return { part: part.dataset.bubbleFooter !== undefined ? "message" : part.dataset.replyFooter !== undefined ? "reply" : part.dataset.stepMeta !== undefined ? "duration" : part.dataset.stepAction !== undefined ? "detail" : "expand",
        opacity: Number(getComputedStyle(part).opacity), position: getComputedStyle(part).position }; }));

  await t.test("on a touch screen the quiet parts are always shown and take their place", async () => {
    for (const path of [`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`, `/p/${projectId}/arrangement`]) {
      const { page, context, errors } = await open(path, 1180, 820, true);
      assert.deepEqual(await page.evaluate(() => [matchMedia("(pointer: coarse)").matches, matchMedia("(hover: hover)").matches]), [true, false], "the page sees a touch screen without hover");
      if (path.includes("sessions")) await page.locator('[data-workspace-entry="tool-change"]').waitFor(); else await page.locator("[data-agent-detail-toggle]").first().waitFor();
      await page.waitForTimeout(260);
      const parts = await quietParts(page);
      const kinds = path.includes("sessions") ? ["message", "reply", "duration", "detail"] : ["expand"];
      for (const kind of kinds) assert.ok(parts.some((part: { part: string }) => part.part === kind), `${kind} is on the page`);
      const hidden = parts.filter((part: { opacity: number; position: string; part: string }) => part.opacity !== 1 || (part.part === "message" || part.part === "reply") && part.position === "absolute");
      assert.deepEqual(hidden, [], `nothing waits for a hover that cannot come (${path.split("/").at(-1)})`);
      assert.deepEqual(errors, []);
      await context.close();
    }
  });

  await t.test("on a phone the column is a sheet with its own close button, and the page's 收起右栏 stays out of it", async () => {
    const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`, 390, 844);
    t.after(() => context.close());
    await page.locator(".session-detail-header").getByRole("button", { name: "会话详情" }).click();
    const sheet = page.locator(".session-panel").filter({ visible: true }).first();
    await sheet.getByRole("tab", { name: "动态" }).waitFor();
    assert.equal(await sheet.getByRole("button", { name: "收起右栏" }).filter({ visible: true }).count(), 0, "one way to close: the sheet's own");
    assert.deepEqual(errors, []);
  });

  await t.test("a text action in the line under an entry (消息详情, 查看来源) or on a step (详情) takes a press at least 24px high that stops short of the next entry", async () => {
    // The second pass forces a font with no CJK glyphs, as CI's machines have none: the characters fall back to another font and the line gets wider
    // (on CI the first pass is already that case; a machine without this font falls back to its default).
    for (const [width, height, touch, font] of [[1440, 900, false, null], [1440, 900, false, "Apple Color Emoji"], [390, 844, true, null]] as const) {
      const label = `${width}${font ? ` in ${font}` : ""}`;
      const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`, width, height, touch);
      const timeline = page.getByRole("log", { name: "消息与工具时间线" });
      await timeline.locator('[data-workspace-entry="message:m3"]').waitFor();
      if (font) { await page.addStyleTag({ content: `*, *::before, *::after { font-family: "${font}" !important; }` }); await page.waitForTimeout(300); }
      // Down the middle of each action, every half pixel: where a press lands on the action, and how far that reach ends above the next entry.
      // A faded line lets the pointer through (F-16): each action is focused first, which brings its line up, as hovering its entry does.
      const reach = await timeline.evaluate((el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("[data-reply-footer] :is(button, a), [data-bubble-footer] :is(button, a), [data-step-action] :is(button, a)")].map(action => {
        action.scrollIntoView({ block: "center" }); action.focus({ preventScroll: true });
        const box = action.getBoundingClientRect(), x = box.left + box.width / 2;
        let top = Infinity, bottom = -Infinity;
        for (let y = box.top - 20; y <= box.bottom + 20; y += 0.5) { const hit = document.elementFromPoint(x, y); if (hit && (hit === action || action.contains(hit))) { top = Math.min(top, y); bottom = Math.max(bottom, y); } }
        const entry = action.closest("[data-workspace-entry]")!, own = entry.getBoundingClientRect();
        let next = entry.nextElementSibling; while (next && next.getBoundingClientRect().height === 0) next = next.nextElementSibling;
        return { name: action.textContent!.trim(), step: !!action.closest("[data-step-action]"), high: bottom - top + 0.5,
          clear: next ? next.getBoundingClientRect().top - bottom : null, inside: top >= own.top && bottom < own.bottom };
      }));
      const lines = reach.filter((item: Browserless) => !item.step), steps = reach.filter((item: Browserless) => item.step);
      assert.ok(lines.some((item: Browserless) => item.name === "消息详情") && lines.some((item: Browserless) => item.name === "查看来源") && steps.length > 0,
        `${label}: 消息详情, 查看来源 and a step's 详情 are measured (${JSON.stringify(reach)})`);
      for (const item of reach) assert.ok(item.high >= 24, `${label}: ${item.name} takes a press ${item.high}px high`);
      for (const item of lines) assert.ok(item.clear === null || item.clear >= 0.5, `${label}: ${item.name}'s press area ends above the next entry (${item.clear}px)`);
      for (const item of steps) assert.ok(item.inside, `${label}: a step's 详情 takes presses only inside its own row`);
      // Laid over the gap (with hover), the line stays one row: no action folds onto a second row below it, whatever the font makes its width.
      if (!touch) assert.deepEqual(await timeline.evaluate((el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("[data-bubble-footer=quiet] :is(button, a), [data-reply-footer=quiet] :is(button, a)")]
        .filter(action => { const line = action.closest("[data-bubble-footer], [data-reply-footer]")!.getBoundingClientRect(), box = action.getBoundingClientRect();
          return box.top < line.top - 1 || box.bottom > line.bottom + 1; }).map(action => action.textContent!.trim())), [], `${label}: every action stays on the line's one row`);
      await context.close();
      assert.deepEqual(errors, []);
    }
  });

  await t.test("how many ordinary replies the grant has used, and when the execution state was read, are small lines under 详情与来源: a phone reaches them through 会话详情, an unread count is not 0, and a failed reread says it is the earlier one", async () => {
    const path = `/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`;
    for (const [width, height, touch] of [[1440, 900, false], [390, 844, true]] as const) {
      const label = `${width}`;
      const { page, context, errors } = await open(path, width, height, touch);
      let failing = false, budget: unknown = null;
      // The agent's snapshot is read again every 2 seconds. The fixture gives no count of ordinary replies; from the moment the test says so, the
      // service gives one; later, every reread fails.
      await page.route((url: URL) => url.pathname.endsWith(`/session-work/${encodeURIComponent(agentKey("dev"))}`), async (route: Browserless) => {
        if (failing) await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "UNAVAILABLE", message: "服务暂不可用" } }) });
        else if (budget) {
          const response = await route.fetch(), json = await response.json();
          json.session.capabilities.ordinaryExecution.messageBudget = budget;
          await route.fulfill({ response, json });
        } else await route.continue();
      });
      await page.locator("[data-workspace-entry]").first().waitFor();
      const composer = page.locator(".session-composer-host");
      assert.doesNotMatch(await composer.innerText(), /读于/, `${label}: the composer does not carry it`);
      // A tap on 会话详情 on a phone opens the sheet with 详情与来源 open; on a wide screen the section is at the foot of the column.
      if (touch) await page.locator(".session-detail-header").getByRole("button", { name: "会话详情" }).tap();
      else await page.locator(".session-panel").filter({ visible: true }).first().locator("summary", { hasText: "详情与来源" }).click();
      const line = page.locator("[data-execution-read]").filter({ visible: true });
      await line.waitFor();
      assert.match(await line.innerText(), /^执行状态读于 \S.*\d$/, `${label}: the line says when, and nothing more while the read is current`);
      assert.equal(await line.evaluate((el: HTMLElement) => getComputedStyle(el).fontSize), "12px", `${label}: in small type`);
      assert.ok(((await line.boundingBox())?.height ?? 0) > 8, `${label}: shown`);
      const count = page.locator("[data-message-budget]").filter({ visible: true });
      assert.equal(await count.innerText(), "普通回复的已用次数没有读到：服务这次没有给出这项授权的累计次数，不按 0 计。", `${label}: no count given: said in words, not 0`);
      assert.equal(await count.evaluate((el: HTMLElement) => getComputedStyle(el).fontSize), "12px", `${label}: in small type`);
      budget = { used: 3, limit: 20, remaining: 17 };
      await page.waitForFunction(() => [...document.querySelectorAll("[data-message-budget]")].some(el => /已用 3 \/ 20 次/.test(el.textContent ?? "")), undefined, { timeout: 10_000 });
      assert.equal(await count.innerText(), "普通回复已用 3 / 20 次 · 剩余 17 次。账户额度与此累计次数分开。", `${label}: the count as the service gives it`);
      failing = true;
      await page.waitForFunction(() => /上次读回，当前待核对/.test(document.querySelector("[data-execution-read]")?.textContent ?? ""), undefined, { timeout: 10_000 });
      assert.match(await line.innerText(), /^执行状态读于 \S.*\d · 上次读回，当前待核对$/, `${label}: after a failed reread it says it is the earlier read, as 统筹安排 does`);
      assert.match(await count.innerText(), /^普通回复已用 3 \/ 20 次/, `${label}: the count kept from the last read stays, above that line`);
      await context.close();
      assert.deepEqual(errors, []);
    }
  });

  await t.test("every duty is listed (inventory B30): an agent holding two duties lists the materials of each, in the order it holds them", async () => {
    // The fixture's 前端实现 also holds 文档整理 while this flag is on (scripts/frontend/fixture/agents.mjs, extraDuties).
    process.env.FIXTURE_TWO_DUTIES = "1";
    try {
      const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
      const panel = page.locator(".session-panel").filter({ visible: true }).first();
      const materials = panel.locator("section[aria-label=它能用的资料]");
      await materials.scrollIntoViewIfNeeded();
      const duties = materials.locator("[data-duty-materials]");
      await duties.nth(1).waitFor();
      // Each duty asks the runtime for its own skills once the block is in view; wait until both have answered.
      await page.waitForFunction(() => { const items = [...document.querySelectorAll("[data-duty-materials]")];
        return items.length === 2 && items.every(item => item.querySelector("[data-material=skill]") || item.querySelector("[data-materials-failed]")); });
      assert.deepEqual(await duties.evaluateAll((items: HTMLElement[]) => items.map(item => item.dataset.dutyMaterials)), [roles.dev.id, roles.docs.id], "both duties, in the order held");
      assert.deepEqual(await materials.locator("[data-material=duty] a").evaluateAll((links: HTMLAnchorElement[]) => links.map(link => link.textContent!.trim())),
        ["职责说明 · 功能开发", "职责说明 · 文档整理"], "each with its own 职责说明");
      for (const nth of [0, 1]) {
        const duty = duties.nth(nth);
        assert.equal(await duty.locator("[data-materials-failed]").count(), 0);
        assert.deepEqual(await duty.locator("[data-material=skill]").evaluateAll((items: HTMLElement[]) => items.map(item => item.innerText.replace(/\s+/g, " ").trim())),
          ["evoloop-workflow 业务技能", "frontend-design 项目技能"], `duty ${nth + 1} lists the skills its runtime loads`);
      }
      await context.close();
      assert.deepEqual(errors, []);
    } finally { delete process.env.FIXTURE_TWO_DUTIES; }
  });

  await t.test("a keyboard that reaches a quiet part brings it up", async () => {
    const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    t.after(() => context.close());
    const timeline = page.getByRole("log", { name: "消息与工具时间线" });
    await timeline.locator('[data-workspace-entry="tool-change"]').waitFor();
    await page.mouse.move(5, 5);
    const shown = (locator: Browserless) => locator.evaluate((el: HTMLElement) => Number(getComputedStyle(el).opacity));
    // A person's message: Tab into and out of the actual details button, with the pointer away.
    const messageFooter = '[data-workspace-entry="message:m3"] [data-bubble-footer=quiet]';
    const messageLine = timeline.locator(messageFooter);
    const details = messageLine.getByRole("button", { name: "消息详情", exact: true });
    const focused = () => details.evaluate((el: HTMLElement) => el === document.activeElement);
    const waitForFooterOpacity = async (selector: string, expected: 0 | 1, label: string) => {
      try {
        await page.waitForFunction(({ selector, expected }: { selector: string; expected: number }) => {
          const line = document.querySelector(selector);
          return line && Number(getComputedStyle(line).opacity) === expected;
        }, { selector, expected }, { timeout: 5000 });
      } catch (cause) {
        const observed = await page.evaluate((selector: string) => {
          const line = document.querySelector(selector);
          return line ? `opacity=${getComputedStyle(line).opacity}, focus=${document.activeElement?.textContent?.trim().slice(0, 40)}` : "footer missing";
        }, selector);
        throw new Error(`${label}: expected footer opacity ${expected} within 5000ms; ${observed}`, { cause });
      }
    };
    await details.waitFor({ state: "attached" });
    assert.equal(await shown(messageLine), 0, "message:m3 starts with its footer hidden");
    assert.equal(await focused(), false);
    for (let tab = 0; tab < 50 && !await focused(); tab++) await page.keyboard.press("Tab");
    assert.ok(await focused(), "Tab must reach 消息详情 on message:m3");
    await waitForFooterOpacity(messageFooter, 1, "message:m3 消息详情");
    assert.ok(await focused(), "消息详情 still holds focus when its footer is fully visible");
    assert.equal(await messageLine.evaluate((el: HTMLElement) => el.closest("[data-workspace-entry]")!.matches(":hover")), false, "keyboard focus alone reveals the footer");
    await page.keyboard.press("Tab");
    assert.equal(await messageLine.evaluate((el: HTMLElement) => el.contains(document.activeElement)), false, "Tab leaves the message footer");
    await waitForFooterOpacity(messageFooter, 0, "message:m3 消息详情");
    // A reply: 查看来源 in its quiet line.
    const replyFooter = '[data-workspace-entry="answer-2"] [data-reply-footer=quiet]';
    const replyLine = timeline.locator(replyFooter);
    assert.equal(await shown(replyLine), 0);
    await replyLine.getByRole("button", { name: "查看来源", exact: true }).focus();
    await waitForFooterOpacity(replyFooter, 1, "answer-2 查看来源");
    // A step: its 详情 and its duration.
    const step = timeline.locator('li.workspace-tool[data-workspace-entry="tool-read-1"]');
    const detail = step.locator("[data-step-action=quiet]"), duration = step.locator("[data-step-meta=quiet]");
    assert.equal(await shown(detail), 0);
    await detail.getByRole("button").first().focus();
    await finishTransitions(step.locator("[data-step-action=quiet], [data-step-meta=quiet]"));
    assert.equal(await shown(detail), 1, "focus on 详情 shows it");
    if (await duration.count()) assert.equal(await shown(duration), 1, "and the step's duration with it");
    assert.deepEqual(errors, []);
    // 统筹安排: reaching a business row's name brings up its expand button, and the button itself can be reached.
    await page.goto(`${fixture.base}/p/${projectId}/arrangement`);
    if (await page.getByLabel("访问令牌").count()) { await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click(); }
    const row = page.locator("[data-agent-row]").filter({ has: page.getByRole("link", { name: "前端实现", exact: true }) });
    const wrap = row.locator("[data-agent-detail-toggle]").locator("xpath=..");
    await row.getByRole("link", { name: "前端实现", exact: true }).waitFor();
    await page.mouse.move(5, 5);
    await finishTransitions(wrap);
    assert.equal(await shown(wrap), 0);
    await row.getByRole("link", { name: "前端实现", exact: true }).focus();
    await finishTransitions(wrap);
    assert.equal(await shown(wrap), 1, "focus on the row's name shows its expand button");
    await page.keyboard.press("Tab");
    await finishTransitions(wrap);
    assert.equal(await shown(wrap), 1, "and it stays up while the keyboard moves along the row");
  });

  // What the composer says will happen to a message, row by row of the table in docs/frontend/pages/sessions.md (发消息前的说明): the service's
  // ordinary-execution state is answered here by intercepting the agent's snapshot; nothing on the composer promises processing.
  await t.test("the composer's lines follow the table in sessions.md, and none promises more than the service says", async subtest => {
    const grant = "配置准入已核对；执行前仍需核对原生完整执行配置、Task 答复顺序与持久占用。保存消息不保证回复。";
    const idle: Array<[string, { state: string; reason: string } | null, string]> = [
      ["执行前待核验", { state: "unverified", reason: grant }, `它现在空闲。这条消息保存为待处理消息。${grant}`],
      ["普通自动回复未启用", { state: "disabled", reason: "普通自动回复未启用；保存后当前不会启动此会话。" }, "它现在空闲。这条消息保存为待处理消息，不会自动处理。普通自动回复未启用；保存后当前不会启动此会话。"],
      ["受限", { state: "blocked", reason: "当前发送人与接收会话没有完整的精确授权。" }, "它现在空闲。这条消息保存为待处理消息，现在不能预期自动处理。当前发送人与接收会话没有完整的精确授权。"],
      ["旧服务没给状态", null, "它现在空闲。这条消息保存为待处理消息，不能预期回复。服务没有给出普通回复的执行状态。"],
    ];
    for (const [name, execution, above] of [...idle, ["运行时能直接开始一轮", { state: "unverified", reason: grant }, "它现在空闲：这条消息会马上开始新的一轮。"]] as typeof idle) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
      await context.clock.setFixedTime(NOW);
      const page = await context.newPage();
      // Whether Enter starts a turn at once is the runtime's own answer, read after the page: answered here so the line settles on one row.
      const starts = name === "运行时能直接开始一轮";
      let capabilityReads = 0;
      await page.route(/\/direct-input-capability$/, (route: Browserless) => { capabilityReads++; return route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify(starts ? { available: true, mode: "start", expectedTurnId: null, reasonCode: "READY_TO_START", observedAt: new Date(NOW).toISOString() }
          : { available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_GRANT_MISSING", observedAt: new Date(NOW).toISOString() }) }); });
      await page.route(/\/session-work\/owned%3A[^/?]+(\?.*)?$/, async (route: Browserless) => {
        const response = await route.fetch(); const body = await response.json();
        if (body?.session?.capabilities) {
          if (execution) body.session.capabilities.ordinaryExecution = { ...execution, reasonCode: "TEST", observedAt: new Date(NOW).toISOString() };
          else delete body.session.capabilities.ordinaryExecution;
        }
        await route.fulfill({ response, json: body });
      });
      // With auto-reply off, one message of the reader's is already waiting: the queue's note says what happens to it, from the same place.
      const off = name === "普通自动回复未启用";
      if (off) await page.route(/\/session-work\/owned%3A[^/?]+\/timeline(\?.*)?$/, async (route: Browserless) => {
        const response = await route.fetch(); const body = await response.json();
        const at = new Date(NOW - 60_000).toISOString();
        body.entries = [...(body.entries ?? []), { id: "message:queued-1", kind: "message", role: "input", phase: "unknown", body: "这一条在排队", clientId: "queued-1",
          state: "pending", turnId: null, nativeItemId: null, nativeKind: null, author: { kind: "actor", id: actorId, label: actorId },
          origin: { kind: "message", id: "queued-1", taskId: null, taskRevisionId: null, initiatingActorId: actorId }, occurredAt: at, observedAt: at,
          freshness: "persisted", truncated: false }];
        await route.fulfill({ response, json: body });
      });
      await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("docs"))}`);
      await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
      const host = page.locator(".session-composer-host");
      await page.waitForFunction(() => true); for (let i = 0; i < 100 && !capabilityReads; i++) await page.waitForTimeout(50);
      await host.locator("[data-destination]").getByText(above, { exact: true }).waitFor();
      assert.equal(await host.locator("[data-composer-meta]").count(), 0, `${name}: nothing under the box while idle`);
      assert.doesNotMatch(await host.innerText(), /按顺序处理|会回复|并回复/, `${name}: no line promises processing`);
      assert.ok(((await host.locator("[data-destination]").innerText()).match(/不保证回复/g)?.length ?? 0) <= 1, `${name}: said once`);
      if (off) await page.getByRole("region", { name: "排队消息" }).getByText("普通自动回复未启用，不会自动处理").waitFor();
      assert.equal(await host.locator("[data-composer-hints]").getByText(starts ? "Enter 立即开始一轮 · ⌘/Ctrl+Enter 保存为排队消息" : "Enter 保存", { exact: true }).count(), 1,
        `${name}: the hint names the keys only`);
      await context.close();
    }
    // Exercise the queue-only row with an explicit refusal and no bound live turn to stop from here.
    delete process.env.FIXTURE_ACTIVE_ROUND;
    subtest.after(() => { process.env.FIXTURE_ACTIVE_ROUND = "1"; });
    const path = `/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`;
    const { page, context, errors } = await open(path, 1440, 900, false, async page => {
      await page.route(/\/direct-input-capability$/, (route: Browserless) => route.fulfill({ json: {
        available: false, mode: null, expectedTurnId: null, reasonCode: "NATIVE_STEER_UNAVAILABLE", observedAt: new Date(NOW).toISOString(),
      } }));
    });
    subtest.after(() => context.close());
    const host = page.locator(".session-composer-host");
    await host.locator("[data-composer-meta]").getByText("这一轮的实时状态未读回，暂不能从这里停止", { exact: true }).waitFor();
    await host.getByText("不能插入当前这一轮：当前运行时不支持插入正在进行的一轮", { exact: true }).waitFor();
    assert.equal(await host.locator("[data-composer-meta]").evaluate((el: HTMLElement) => getComputedStyle(el).position !== "absolute" && Number(getComputedStyle(el).opacity) === 1), true, "always shown, in place");
    // The fixture's reason is the service's own sentence, which already says 保存消息不保证回复: ours is not repeated.
    assert.match(await host.locator("[data-destination]").innerText(), /^它正在(工作|做任务「[^」]+」)。这条消息只能排在这一轮之后。配置准入已核对.*保存消息不保证回复。$/);
    // 详情与来源 → 原聊天入口 says what the entry is, and nothing about what happens to a message (that is the composer's line alone).
    const column = page.locator(".session-panel").filter({ visible: true }).first();
    await column.locator(".session-information > summary").click();
    assert.equal((await column.locator("[data-original-entry]").innerText()).trim(), "项目受管：这里打开它原来的对话线程。");
    assert.doesNotMatch(await column.innerText(), /按顺序|真实处理/, "the right column makes no promise either");
    assert.doesNotMatch(await host.innerText(), /按顺序处理|会回复|并回复/, "no line promises processing while it works either");
    assert.deepEqual(errors, []);
    process.env.FIXTURE_ACTIVE_ROUND = "1";
  });

  await t.test("分工讨论 has one 准备讨论, the page header's; the inner rail (wide, or the phone's drawer) does not repeat it, and a phone reaches it", async () => {
    // Visible links and buttons whose text is 准备讨论; `rail` when one sits in the inner rail (`[data-shell=object-list]`, the wide rail or the drawer).
    const prepare = (page: Browserless) => page.evaluate(() => [...document.querySelectorAll("a, button")].filter(el => {
      const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && (el.textContent ?? "").replace(/\s+/g, "") === "准备讨论";
    }).map(el => ({ rail: !!el.closest("[data-shell=object-list]") }))) as Promise<{ rail: boolean }[]>;
    for (const [width, height, touch] of [[1440, 900, false], [1024, 768, false], [390, 844, true]] as const) {
      const { page, context, errors } = await open(`/p/${projectId}/discussions`, width, height, touch);
      await page.getByRole("heading", { name: "验收排队偏长，谁来分担界面验收？" }).waitFor();
      if (width >= 1100) await page.locator("[data-shell=object-list]").getByText(/^讨论 · \d/).waitFor();
      assert.deepEqual(await prepare(page), [{ rail: false }], `${width}: one 准备讨论, in the page`);
      // Reached where it is: inside the screen, at least 24px high, nothing (the phone's tab bar, a drawer) over its middle; pressing it opens the form.
      const action = page.getByRole("link", { name: "准备讨论" });
      const reach = await action.evaluate((el: HTMLElement) => { const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }; });
      assert.ok(reach.left >= 0 && reach.right <= width && reach.top >= 0 && reach.bottom <= height, `${width}: on the first screen (${JSON.stringify(reach)})`);
      assert.ok(reach.height >= 24 && reach.hit, `${width}: at least 24px high and not covered (${JSON.stringify(reach)})`);
      await action.click();
      await page.getByRole("heading", { name: "准备讨论", exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("new"), "1", `${width}: it opens the form`);
      assert.deepEqual(await prepare(page), [], `${width}: while the form is open nothing offers it again`);
      assert.deepEqual(errors, []);
      await context.close();
      if (width >= 1100) continue;
      // Below 1100 the rail is opened on demand (展开项目导航 at 1024, the phone's 打开项目导航 drawer): it lists the discussions, not a second 准备讨论.
      const narrow = await open(`/p/${projectId}/discussions`, width, height, touch);
      await narrow.page.getByRole("heading", { name: "验收排队偏长，谁来分担界面验收？" }).waitFor();
      await narrow.page.getByRole("button", { name: /^(打开|展开)项目导航$/ }).click();
      await narrow.page.locator("[data-shell=object-list]").getByText(/^讨论 · \d/).waitFor();
      assert.deepEqual((await prepare(narrow.page)).filter(found => found.rail), [], `${width}: the rail, once opened, has no 准备讨论`);
      assert.deepEqual(narrow.errors, []);
      await narrow.context.close();
    }
  });

  await t.test("the text box under a question's 其他 has the composer's edge: 1px in the line-strong colour, in both themes", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    t.after(() => context.close());
    const page = await context.newPage();
    await page.goto(`${fixture.base}/ui`);
    await page.getByRole("heading", { name: "按钮与输入" }).waitFor();
    const card = page.locator("section").filter({ has: page.getByText("子智能体的内容默认怎样显示？", { exact: true }) }).last();
    await card.getByRole("radio", { name: "其他" }).click();
    const other = card.getByRole("textbox", { name: "其他回答" });
    const composerCard = page.locator("[data-composer-tools]").first().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
    for (const theme of ["深色", "浅色"]) {
      await page.getByRole("tab", { name: theme }).click();
      await page.waitForTimeout(200);   // the colours change with the theme's tokens
      const edge = (locator: Browserless) => locator.evaluate((el: HTMLElement) => { const s = getComputedStyle(el); return { width: s.borderTopWidth, style: s.borderTopStyle, colour: s.borderTopColor }; });
      const want = await composerCard.evaluate((el: HTMLElement) => { const probe = document.createElement("span"); probe.style.color = "var(--border-strong)"; el.append(probe);
        const colour = getComputedStyle(probe).color; probe.remove(); return colour; });
      const [box, composer] = [await edge(other), await edge(composerCard)];
      assert.deepEqual(box, { width: "1px", style: "solid", colour: want }, `${theme}: a 1px line-strong edge`);
      assert.deepEqual(box, composer, `${theme}: the same edge as the composer`);
    }
  });

  await t.test("the team directory's search and 复盘's search are drawn as a field: a 1px line-strong edge, 10px corners, 36px tall, one box (the input inside draws none), one ring on focus; in both themes", async () => {
    // The box is the hand-drawn label round a bare input; `colour` is whether its edge is the --border-strong token as this theme resolves it.
    const field = (input: Browserless) => input.evaluate((el: HTMLInputElement) => {
      const box = el.closest("label") as HTMLElement; const probe = document.createElement("span"); probe.style.color = "var(--border-strong)"; box.append(probe);
      const want = getComputedStyle(probe).color; probe.remove(); const s = getComputedStyle(box); const inner = getComputedStyle(el);
      return { width: s.borderWidth, style: s.borderStyle, colour: s.borderColor === want, radius: s.borderRadius, height: box.getBoundingClientRect().height,
        inner: { border: inner.borderWidth, background: inner.backgroundColor } };
    });
    // Focused, one ring (inventory F-25): a 2px outline in the focus blue laid over the 1px line, inside the box, and no band of the panel colour within it.
    const ringed = (input: Browserless) => input.evaluate((el: HTMLInputElement) => {
      const box = el.closest("label") as HTMLElement; const probe = document.createElement("span"); probe.style.color = "var(--accent)"; box.append(probe);
      const blue = getComputedStyle(probe).color; probe.remove(); const s = getComputedStyle(box);
      return { outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineOffset}`, blue: s.outlineColor === blue, shadow: s.boxShadow };
    });
    const oneRing = { outline: "solid 2px -2px", blue: true, shadow: "none" };
    const want = { width: "1px", style: "solid", colour: true, radius: "10px", height: 36, inner: { border: "0px", background: "rgba(0, 0, 0, 0)" } };
    for (const theme of ["dark", "light"]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
      await context.addInitScript((chosen: string) => { try { localStorage.setItem("evoloop.theme", chosen); } catch { /* no storage on this page */ } }, theme);
      await context.clock.setFixedTime(NOW);
      const page = await context.newPage();
      const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
      await page.goto(`${fixture.base}/p/${projectId}/arrangement`);
      await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
      assert.equal(await page.evaluate(() => document.documentElement.style.colorScheme), theme);
      await page.locator(".session-navigation").getByRole("button", { name: "搜索智能体" }).click();
      const directory = page.getByRole("textbox", { name: "搜索智能体名称或职责" });
      assert.deepEqual(await field(directory), want, `${theme}: the directory's search`);
      await directory.focus(); assert.deepEqual(await ringed(directory), oneRing, `${theme}: the directory's search shows focus as one ring`);
      await page.goto(`${fixture.base}/p/${projectId}/reviews`);
      const reviews = page.getByRole("textbox", { name: "搜索复盘文档" });
      const signIn = page.getByLabel("访问令牌");
      await signIn.or(reviews).first().waitFor();
      if (await signIn.isVisible()) { await signIn.fill(token); await page.getByRole("button", { name: "进入", exact: true }).click(); }
      await reviews.waitFor();
      assert.deepEqual(await field(reviews), want, `${theme}: 复盘's search`);
      await reviews.focus(); assert.deepEqual(await ringed(reviews), oneRing, `${theme}: 复盘's search shows focus as one ring`);
      assert.deepEqual(errors, []);
      await context.close();
    }
  });

  await t.test("the directory says 没有匹配 only to a search: with none, an empty group says there is none yet (inventory F-24)", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    // A project with no current agent (the pause bar's own test serves one): the directory without a search comes back empty.
    await page.route((url: URL) => url.pathname.endsWith("/session-work"), async (route: Browserless) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("search")) return route.continue();
      const response = await route.fetch(); const json = await response.json();
      if (url.searchParams.get("membership") === "current") { json.items = []; json.totals = { ...json.totals, current: 0 }; }
      await route.fulfill({ response, json });
    });
    await page.goto(`${fixture.base}/p/${projectId}/arrangement`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    const directory = page.locator(".session-navigation");
    await directory.getByText("还没有当前的智能体，可以用“+”连接或建立一个。", { exact: true }).waitFor();
    assert.doesNotMatch(await directory.innerText(), /没有匹配/, "no search, no 没有匹配");
    // A search that finds nothing is answered as one.
    await directory.getByRole("button", { name: "搜索智能体" }).click();
    await directory.getByRole("textbox", { name: "搜索智能体名称或职责" }).fill("没有这个名字");
    await directory.getByText("没有匹配的当前智能体。", { exact: true }).waitFor();
    assert.doesNotMatch(await directory.innerText(), /还没有当前的智能体/, "a search that finds nothing is not an empty project");
    assert.deepEqual(errors, []);
    await context.close();
  });

  await t.test("a quiet line takes no pointer while faded: a pointer resting in the gap under an entry leaves it faded; hovering the entry brings it up, and moving down onto it keeps it (inventory F-16)", async () => {
    const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    const timeline = page.getByRole("log", { name: "消息与工具时间线" });
    await timeline.locator('[data-workspace-entry="message:m3"]').waitFor();
    for (const kind of ["[data-bubble-footer=quiet]", "[data-reply-footer=quiet]"]) {
      const line = timeline.locator(kind).first();
      const action = line.locator("button, a").last();
      await line.scrollIntoViewIfNeeded();
      await page.mouse.move(2, 2);
      await finishTransitions(line);
      const target = (await action.boundingBox())!;
      const at = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
      // Straight into the gap, onto where the line's action sits, from outside the entry.
      await page.mouse.move(at.x, at.y);
      await finishTransitions(line);
      assert.equal(await opacity(line), 0, `${kind}: a pointer resting in the gap leaves the line faded`);
      assert.equal(await page.evaluate(({ x, y }: { x: number; y: number }) => !!document.elementFromPoint(x, y)?.closest("[data-bubble-footer], [data-reply-footer]"), at), false,
        `${kind}: the faded line lets the pointer through`);
      // The entry hovered (its own box, just above the line), then down onto the action: up, and kept up, and the press lands on it.
      const group = line.locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' group/bubble ') or contains(concat(' ', normalize-space(@class), ' '), ' group/entry ')][1]");
      const own = (await group.boundingBox())!;
      await page.mouse.move(Math.min(Math.max(at.x, own.x + 4), own.x + own.width - 4), own.y + own.height - 4);
      await finishTransitions(line);
      assert.equal(await opacity(line), 1, `${kind}: hovering the entry brings it up`);
      await page.mouse.move(at.x, at.y, { steps: 6 });
      await finishTransitions(line);
      assert.equal(await opacity(line), 1, `${kind}: moving down onto it keeps it up`);
      assert.equal(await action.evaluate((el: HTMLElement, p: { x: number; y: number }) => el.contains(document.elementFromPoint(p.x, p.y)), at), true, `${kind}: the press lands on its action`);
    }
    assert.deepEqual(errors, []);
    await context.close();
  });

  await t.test("fixture composer shows running, idle and external choices at 1440 and 390", async () => {
    const { scenes } = await import(pathToFileURL(`${fixtureDir}/../pages.mjs`).href);
    const { rowAgentId } = await import(pathToFileURL(`${fixtureDir}/agents.mjs`).href);
    const replying = `owned:${rowAgentId(2)}`;
    process.env.FIXTURE_ROWS = "1";
    try {
      for (const width of [1440, 390]) {
        const height = width === 1440 ? 900 : 844;
        for (const [key, destination] of [
          [agentKey("dev"), /默认排在这一轮之后/],
          [replying, /默认排在这一轮之后/],
          [agentKey("docs"), /它现在空闲/],
          [`owned:${rowAgentId(3)}`, /它现在空闲/],
          [`owned:${rowAgentId(6)}`, /这是外部智能体.*需要人工转交/],
        ] as const) {
          const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(key)}`, width, height, width === 390);
          try {
            const host = page.locator(".session-composer-host");
            const running = key === agentKey("dev") || key === replying;
            if (running) {
              if (key === agentKey("dev")) {
                const scene = scenes.find((entry: { name: string }) => entry.name === "agent");
                page.setDefaultTimeout(12000);
                await scene.ready(page);
              }
              const ways = host.getByRole("group", { name: "发送方式" });
              await ways.waitFor({ timeout: 12000 });
              assert.equal(await ways.getByRole("button", { name: "排到这一轮之后", exact: true }).isVisible(), true);
              assert.equal(await ways.getByRole("button", { name: "插入当前这一轮", exact: true }).isVisible(), true);
            } else {
              await host.getByRole("button", { name: "发送", exact: true }).waitFor({ timeout: 12000 });
              assert.equal(await host.getByRole("group", { name: "发送方式" }).count(), 0);
              assert.equal(await host.locator("[data-composer-meta]").count(), 0, "no insertion or stop explanation");
            }
            assert.match(await host.locator("[data-destination]").innerText(), destination);
            assert.equal(await host.getByText("正在核对能否插入当前这一轮").count(), 0);
            const card = host.locator("[data-composer-tools]").locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
            const shape = await card.evaluate((el: HTMLElement) => {
              const css = getComputedStyle(el);
              return { width: el.getBoundingClientRect().width, border: css.borderTopWidth, radius: css.borderTopLeftRadius };
            });
            assert.ok(shape.width > 0 && shape.width <= Math.min(720.5, width), `${width}: the card fits`);
            if (width === 390 && running) {
              const input = await host.getByRole("combobox", { name: "消息" }).boundingBox();
              const actions = await host.getByRole("group", { name: "发送方式" }).boundingBox();
              assert.ok(input && actions && input.width >= shape.width - 32 && actions.y >= input.y + input.height,
                "phone: both named actions sit below the full-width input");
            }
            assert.deepEqual([shape.border, shape.radius], ["1px", "16px"]);
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
        }
      }
    } finally { delete process.env.FIXTURE_ROWS; }
  });

  await t.test("a running turn shows its refusal in Chinese and makes the original wording available (inventory F-17)", async () => {
    const refusal = { available: false, mode: null, expectedTurnId: null, observedAt: new Date(NOW).toISOString() };
    const original = "Session direct input grant is missing for this sender.";
    for (const [capability, said, detail, width] of [
      [{ ...refusal, reasonCode: "NATIVE_STEER_UNAVAILABLE" }, "不能插入当前这一轮：当前运行时不支持插入正在进行的一轮", null, 1440],
      [{ ...refusal, reasonCode: "DIRECT_GRANT_MISSING", detail: original }, "不能插入当前这一轮：这个智能体没有即时输入的授权", original, 1440],
      [{ ...refusal, reasonCode: "DIRECT_GRANT_MISSING", detail: original }, "不能插入当前这一轮：这个智能体没有即时输入的授权", original, 390],
      [{ ...refusal, detail: original }, "不能插入当前这一轮：" + original, null, 390],
    ] as const) {
      const touch = width === 390;
      const context = await browser.newContext({ viewport: { width, height: touch ? 844 : 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai", ...(touch ? { hasTouch: true, isMobile: true } : {}) });
      try {
        await context.clock.setFixedTime(NOW);
        const page = await context.newPage();
        const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
        await page.route(/\/direct-input-capability$/, (route: Browserless) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(capability) }));
        await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
        await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
        const host = page.locator(".session-composer-host");
        const line = host.locator("[data-composer-meta]").getByText(said, { exact: true });
        await line.waitFor();
        const label = `${width} ${"reasonCode" in capability ? capability.reasonCode : "detail only"}`;
        assert.equal(await page.evaluate(() => !!document.activeElement?.closest(".session-composer-host")), false, `${label}: nothing in the composer has the focus`);
        assert.equal(await line.evaluate((el: HTMLElement) => { const meta = el.closest("[data-composer-meta]") as HTMLElement; const css = getComputedStyle(meta);
          return css.position !== "absolute" && Number(css.opacity) === 1 && css.visibility !== "hidden" && el.getBoundingClientRect().height > 8; }), true, `${label}: always shown, in place`);
        assert.equal(await line.getAttribute("title"), detail, `${label}: hover carries the exact service wording when available`);
        const described = await host.getByRole("combobox", { name: "消息" }).evaluate((el: HTMLElement) =>
          el.ariaDescribedByElements?.map(description => description.textContent) ?? []);
        assert.deepEqual(described, detail ? [detail] : [], `${label}: screen readers get the same wording as a description of the input`);
        assert.match(await host.locator("[data-destination]").innerText(), /这条消息只能排在这一轮之后/, `${label}: the line above still says what happens to the message`);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  });

  await t.test("an external agent's execution state has its read time under 详情与来源 too, and no count of replies (inventory F-19)", async () => {
    // FIXTURE_ROWS adds an external agent (状态未读者); its snapshot is given an external agent's capabilities as the service sends them
    // (apps/coordinator/src/session-messages/execution-capability.ts: manual handoff).
    Object.assign(process.env, { FIXTURE_ROWS: "1" });
    try {
      const { rowAgentId } = await import(pathToFileURL(`${fixtureDir}/agents.mjs`).href) as Record<string, Browserless>;
      const key = `owned:${rowAgentId(6)}`;
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
      await context.clock.setFixedTime(NOW);
      const page = await context.newPage();
      const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
      await page.route((url: URL) => url.pathname.endsWith(`/session-work/${encodeURIComponent(key)}`), async (route: Browserless) => {
        const response = await route.fetch(); const json = await response.json();
        json.session.capabilities = { ...json.session.capabilities, send: { available: true, reason: null, mode: "manual-handoff" },
          ordinaryExecution: { state: "manual", reasonCode: "MANUAL_HANDOFF", reason: "外部会话需要由宿主手工转交消息。", observedAt: new Date(NOW - 60_000).toISOString() } };
        await route.fulfill({ response, json });
      });
      await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(key)}`);
      await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
      await page.locator(".session-composer-host [data-destination]").getByText(/外部智能体/).waitFor();
      await page.locator(".session-panel").filter({ visible: true }).first().locator("summary", { hasText: "详情与来源" }).click();
      const line = page.locator("[data-execution-read]").filter({ visible: true });
      await line.waitFor();
      assert.match(await line.innerText(), /^执行状态读于 \S.*\d$/, "the read time, as for a managed agent");
      assert.equal(await page.locator("[data-message-budget]").count(), 0, "no count of ordinary replies: an external agent replies to nothing on its own");
      assert.deepEqual(errors, []);
      await context.close();
    } finally { delete process.env.FIXTURE_ROWS; }
  });

  await t.test("opening an agent's page shows the last entry whole; scrolled up to the start, the first one is whole too, below the header (inventory F-26)", async () => {
    const { page, context, errors } = await open(`/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    const log = page.getByRole("log", { name: "消息与工具时间线" });
    await log.locator('[data-workspace-entry="message:m3"]').waitFor(); await page.waitForTimeout(800);
    // How an entry sits in the log's own box, and whether what is at its top and bottom edge is the entry itself (nothing, the header included, over it).
    const placed = (which: "first" | "last") => log.evaluate((el: HTMLElement, end: string) => {
      const box = el.getBoundingClientRect(); const entries = [...el.querySelectorAll<HTMLElement>("[data-workspace-entry]")].filter(entry => entry.getBoundingClientRect().height > 0);
      const entry = end === "first" ? entries[0]! : entries.at(-1)!; const r = entry.getBoundingClientRect(); const x = r.left + Math.min(24, r.width / 2);
      return { id: entry.dataset.workspaceEntry, above: Math.round(r.top - box.top), below: Math.round(box.bottom - r.bottom),
        top: entry.contains(document.elementFromPoint(x, r.top + 1)), bottom: entry.contains(document.elementFromPoint(x, r.bottom - 1)), scrollTop: el.scrollTop };
    }, which);
    // Opening lands on the last reply from its beginning (landOnLastReply); here it and what follows it fit, so the last entry is whole as well.
    const reply = await log.locator("[data-last-reply]").evaluate((el: HTMLElement) => { const box = el.closest("[role=log]")!.getBoundingClientRect(), r = el.getBoundingClientRect();
      return { above: Math.round(r.top - box.top), top: el.contains(document.elementFromPoint(r.left + 24, r.top + 1)) }; });
    assert.ok(reply.above >= 0 && reply.top, `on opening, the last reply's beginning is in view and uncovered (${JSON.stringify(reply)})`);
    const last = await placed("last");
    assert.ok(last.below >= 0 && last.bottom, `on opening, the last entry is whole and uncovered (${JSON.stringify(last)})`);
    const box = (await log.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 12 && (await log.evaluate((el: HTMLElement) => el.scrollTop)) > 0; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(120); }
    await page.waitForTimeout(300);
    const first = await placed("first");
    assert.equal(first.scrollTop, 0, "scrolled up to the start");
    assert.ok(first.above >= 0 && first.top, `at the start, the first entry is whole, below the header (${JSON.stringify(first)})`);
    assert.deepEqual(errors, []);
    await context.close();
  });

  await t.test("统筹安排", async () => {
    let held = null as (() => void) | null, holding = false;
    const { page, context, errors } = await open(`/p/${projectId}/arrangement`);
    t.after(() => context.close());
    // Once 重新读取 is pressed, the usage read waits until the test lets it go: the button has to keep turning for it.
    await page.route(/\/usage\?from=/, async (route: Browserless) => {
      if (holding) { holding = false; await new Promise<void>(go => { held = go; }); }
      await route.continue();
    });
    const main = page.locator(".arrangement-page");
    const rows = main.locator("[data-agent-row]");
    await rows.first().waitFor();
    await main.locator("[data-team-card=usage] [data-usage-figure]").waitFor();
    // Each card and row says its state once, in its state chip: the avatar's dot is drawn and not read a second time (no “空闲 统筹 空闲”).
    const avatars = main.locator("[data-system-slot=held] [data-avatar=agent], [data-agent-row] [data-avatar=agent]");
    assert.ok(await avatars.count() >= 2);
    assert.deepEqual(await avatars.evaluateAll((items: HTMLElement[]) => items.filter(item => !item.closest("[aria-hidden=true]")).map(item => item.dataset.glyph)), [],
      "no avatar beside a state chip is read");

    // The shared frame pieces as the drawing draws them: a 300px right column, the cards' 14px corners, the 12px track with its 9px chosen segment,
    // the 26px figure of today's use and the 18px dates of the milestones.
    assert.equal(Math.round((await page.locator("aside[aria-label=右栏]").boundingBox())?.width ?? 0), 300, "统筹安排's right column is 300 wide");
    assert.deepEqual(await main.locator("[data-team-card]").evaluateAll((cards: HTMLElement[]) => cards.map(card => getComputedStyle(card).borderTopLeftRadius)), ["14px", "14px"]);
    const track = page.getByRole("tablist", { name: "统筹安排的视图" });
    assert.equal(await track.evaluate((el: HTMLElement) => getComputedStyle(el).borderTopLeftRadius), "12px");
    assert.equal(await track.getByRole("tab", { selected: true }).evaluate((el: HTMLElement) => `${getComputedStyle(el).borderTopLeftRadius} ${getComputedStyle(el).fontWeight} ${Math.round(el.getBoundingClientRect().width)}`), "9px 600 84");
    assert.equal(await main.locator("[data-usage-figure]").evaluate((el: HTMLElement) => getComputedStyle(el).fontSize), "26px");
    assert.deepEqual(await page.locator("[data-near-milestone] a > span:first-child").evaluateAll((dates: HTMLElement[]) => [...new Set(dates.map(date => getComputedStyle(date).fontSize))]), ["18px"]);

    // The business table's columns are the drawing's: 196, the rest, 150, 80 and 84.
    const head = main.locator("[data-business-head]");
    const widths = await head.locator(":scope > span").evaluateAll((cells: HTMLElement[]) => cells.map(cell => Math.round(cell.getBoundingClientRect().width)));
    assert.equal(widths.length, 5);
    assert.deepEqual([widths[0], widths[2], widths[3], widths[4]], [196, 150, 80, 84], `the fixed columns (${widths})`);
    assert.ok(widths[1]! > 100, "正在做 takes the rest");
    // The drawing's sizes that ride on text-figure (15px): the numbers in the table and the system cards' names.
    assert.deepEqual(await main.locator("[data-usage-cell] > span[aria-hidden=true]").evaluateAll((cells: HTMLElement[]) => [...new Set(cells.map(cell => getComputedStyle(cell).fontSize))]), ["15px"]);
    assert.deepEqual(await main.locator("[data-system-slot] .font-semibold").evaluateAll((names: HTMLElement[]) => [...new Set(names.map(name => getComputedStyle(name).fontSize))]), ["15px"]);
    // A row's expand button shows while the row is hovered or holds the focus; an open row keeps it.
    const row = rows.filter({ has: page.getByRole("link", { name: "前端实现", exact: true }) });
    const toggle = row.locator("[data-agent-detail-toggle]");
    const wrap = toggle.locator("xpath=..");
    await page.mouse.move(5, 5);
    await finishTransitions(wrap);
    assert.equal(await opacity(wrap), 0, "at rest the expand button is not shown");
    await row.hover();
    await finishTransitions(wrap);
    assert.equal(await opacity(wrap), 1, "hovering the row shows it");
    // Shown, it is the button a press at any edge reaches: it stays clear of the page's edge, where the right column's resize handle lies.
    assert.equal(await toggle.evaluate((el: HTMLElement) => { const box = el.getBoundingClientRect(), cy = box.top + box.height / 2;
      return [[box.left + 1.5, cy], [box.right - 1.5, cy], [box.left + box.width / 2, box.top + 1.5], [box.left + box.width / 2, box.bottom - 1.5]]
        .every(([x, y]) => { const hit = document.elementFromPoint(x!, y!); return !!hit && (hit === el || el.contains(hit)); }); }), true, "the expand button is whole under a press");
    await toggle.click();
    await row.locator("[data-work-detail]").waitFor();
    await page.mouse.move(5, 5);
    await finishTransitions(wrap);
    assert.equal(await opacity(wrap), 1, "an open row keeps it");
    await toggle.click();

    // The risks in the right column are one line each, and the evidence hidden past a cut line does not widen the page.
    const risks = page.locator("[data-risk]");
    assert.ok(await risks.count() > 0);
    assert.ok((await risks.evaluateAll((items: HTMLElement[]) => items.map(item => item.getBoundingClientRect().height))).every((h: number) => h <= 46), "every risk is one line");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, "no sideways scroll");

    // 今天的用量: the limit beside the heading is the way to 项目用量 (近 7 天和每日上限).
    const limit = main.locator("[data-team-card=usage] [data-usage-limit-link]");
    assert.match(await limit.innerText(), /上限/);
    assert.equal(new URL(await limit.getAttribute("href"), fixture.base).hash, "#project-usage");
    assert.equal(await main.locator("[data-team-card=usage]").getByText("近 7 天和每日上限", { exact: true }).count(), 0, "no separate line for it");

    // 重新读取 turns until every read it asked for is back, the usage included.
    const reread = page.getByRole("button", { name: "重新读取" }).first();
    holding = true;
    await reread.click();
    await page.waitForFunction(() => document.querySelector("[data-rereading]") !== null);
    await page.waitForTimeout(800);
    assert.ok(held, "the usage is read again");
    assert.notEqual(await reread.getAttribute("data-rereading"), null, "still turning while the usage is out");
    held!();
    await page.waitForFunction(() => document.querySelector("[data-rereading]") === null);
    assert.deepEqual(errors, []);
  });
});
