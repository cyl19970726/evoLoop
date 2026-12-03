// Built-app regression for 今天 (docs/frontend/pages/overview.md, step 5 of the implementation order): the day, 今日简报, 等你处理的 (the complete list, whose
// count is its rows and the number on 今天), 卡住的任务, 结果是否有效, the one organisation line and the goal line. Needs the built workbench and
// EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; the fixture service is answered over for the reads behind the list so each kind has a known number of rows,
// and for the briefs so "today" is the day the test runs.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const shots = process.env.EVOLOOP_OVERVIEW_SCREENSHOT_DIR; // keeps the screenshots and the readings of the first screen
const repo = resolve(import.meta.dirname, "../../..");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("今天: the brief, the complete list with its count, the lower blocks and the old addresses", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { projectId, token } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/common.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/server.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist")); t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];
  const api = `**/api/projects/${projectId}`;
  const day = 86_400_000, now = Date.now();
  const at = (days: number) => new Date(now - days * day).toISOString();
  const stuckId = "70000204-0000-4000-8000-000000000204", youngId = "70000203-0000-4000-8000-000000000203";
  const decisions = [
    { kind: "decision_request", id: "d0000001-0000-4000-8000-000000000001", title: "是否采用新的验收约定", detail: "需要你选", proposedBy: "leader", at: at(2), taskId: "70000202-0000-4000-8000-000000000202", options: ["采用", "不采用"], version: 1 },
    { kind: "role_proposal", id: "d0000002-0000-4000-8000-000000000002", title: "新增文档职责", detail: "提案", proposedBy: "leader", at: at(1), roleId: "d0000003-0000-4000-8000-000000000003", version: 1 },
  ];
  const mine = { items: [{ projectId, relayId: "a0000001-0000-4000-8000-000000000001", taskId: "70000206-0000-4000-8000-000000000206", taskRevisionId: "70000301-0000-4000-8000-000000000301", deliveryId: "70000501-0000-4000-8000-000000000501",
    stage: "candidate", scopeKey: "k", scopeDescription: "候选验收范围", entrypoint: null, publicationRef: null, version: 1, createdAt: at(1), readAt: null, observationId: null }] };
  const holds = { observedAtUtc: at(0), items: [{ projectId, id: "b0000001-0000-4000-8000-000000000001", provider: "claude", state: "held", category: "quota_exhausted", causeSessionId: null, causeMessageId: null,
    reason: "额度", version: 1, openedAt: at(1), releasedAt: null, releasedBy: null, releaseReason: null, releaseSummary: null,
    impact: [{ sessionId: "c0000001-0000-4000-8000-000000000001", gatePhase: null, blockedByQuotaFailure: true, queuedMessages: 1 }], queuedMessages: 1 }] };
  // Four tasks with a recorded use; the newest feedback is on the oldest revision (revisionDays) so a sort by the record's time would drop it.
  const feedback = [
    { taskId: "70000206-0000-4000-8000-000000000206", deliveryId: "70000a06-0000-4000-8000-000000000a06", result: "used", kind: "human", observer: "zhang", days: 0.1, revisionDays: 20 },
    { taskId: "70000202-0000-4000-8000-000000000202", deliveryId: "70000a02-0000-4000-8000-000000000a02", result: "failed", kind: "agent", observer: "acceptance-agent", days: 0.5, revisionDays: 8 },
    { taskId: "70000203-0000-4000-8000-000000000203", deliveryId: "70000a03-0000-4000-8000-000000000a03", result: "notUsed", kind: "agent", observer: "user-sim", days: 1, revisionDays: 4 },
    { taskId: "70000201-0000-4000-8000-000000000201", deliveryId: "70000a01-0000-4000-8000-000000000a01", result: "used", kind: "human", observer: "li", days: 2, revisionDays: 0 },
  ];
  // Briefs: one of the day the test runs (the browser and this process share the machine's time zone), and two earlier ones.
  const dayKey = (days: number) => { const d = new Date(now - days * day); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const brief = (n: number, days: number, body: string) => ({ doc: { projectId, id: `e000000${n}-0000-4000-8000-00000000000${n}`, title: `每日简报 ${dayKey(days)}`, kind: "brief", status: "draft", version: 1,
    currentRevisionId: `e100000${n}-0000-4000-8000-00000000000${n}`, adoptedRevisionId: null, primaryTaskId: null, createdAt: at(days), updatedAt: at(days), origin: null }, body });
  const briefs = [
    brief(1, 0, ["# 今日", "", "## 一、只有你能做的事", "- **给模型服务续费。** 已停两天。", "- 要不要顺延试用", "- 第三件", "", "## 二、昨天：交付与决定", "- 两项任务通过验收", "", "## 三、队伍与用量", "- 排着 3 个待办", "", "## 四、里程碑", "- 还有 9 天"].join("\n")),
    brief(2, 3, "# 三天前\n\n## 一、只有你能做的事\n- 三天前的事"), brief(3, 5, "# 五天前\n\n只有一段话。"),
  ];
  type BriefMode = "today" | "old" | "none" | "fail";
  const open = async (width: number, height: number, mode: "full" | "empty" | "failing" | "allfail" | "multi" | "outcomes" = "full", colorScheme: "light" | "dark" = "light", briefMode: BriefMode = "today", path = "overview") => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", colorScheme });
    await context.addInitScript(() => { try { localStorage.setItem("evoloop.theme", "system"); } catch { /* no storage on this page */ } });   // The app defaults to 深色 (DEC-058); this test picks the theme through colorScheme, so it asks for 跟随系统.
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    await page.route(`${api}/decisions-for-me`, route => mode === "failing" || mode === "allfail" ? route.fulfill({ status: 500, json: { code: "X", message: "boom" } }) : route.fulfill({ json: { items: mode === "full" || mode === "multi" ? decisions : [], observedAt: at(0) } }));
    const loaded = mode === "full" || mode === "multi";
    const failAll = (route: Json) => route.fulfill({ status: 500, json: { code: "X", message: "boom" } });
    await page.route(`${api}/acceptance-relay/mine`, route => mode === "allfail" ? failAll(route) : route.fulfill({ json: loaded ? mine : { items: [] } }));
    await page.route(`${api}/runtime/provider-holds`, route => mode === "allfail" ? failAll(route)
      : route.fulfill({ json: mode === "multi" ? { ...holds, items: [{ ...holds.items[0], impact: [...holds.items[0].impact, { ...holds.items[0].impact[0], sessionId: "c0000002-0000-4000-8000-000000000002" }] }] } : mode === "full" ? holds : { items: [], observedAtUtc: at(0) } }));
    await page.route(`${api}/impacts`, route => mode === "allfail" ? failAll(route) : route.fulfill({ json: [] }));
    await page.route(`${api}/runtime/usage*`, route => route.fulfill({ status: 404, json: { code: "USAGE_UNAVAILABLE", message: "Usage accounting is unavailable" } }));
    await page.route(`${api}/work-management/index*`, async route => {
      const response = await route.fetch(); const value = await response.json();
      const items = value.items.map((item: Json) => {
        if (item.taskId === stuckId) return { ...item, latestProgress: { ...item.latestProgress, changedAt: at(mode === "empty" ? 0 : 4) }, dates: { ...item.dates, businessChangedAt: at(mode === "empty" ? 0 : 4) } };
        if (item.taskId === youngId) return { ...item, latestProgress: { ...item.latestProgress, changedAt: at(mode === "empty" ? 0 : 1) }, dates: { ...item.dates, businessChangedAt: at(mode === "empty" ? 0 : 1) } };
        // The first task's delivery declares the signed-in person as consumer; a copy makes a second one.
        return item.delivery && loaded ? { ...item, delivery: { ...item.delivery, consumer: "zhang-reviewer" } } : item;
      });
      if (mode === "outcomes") for (const item of items) {
        const known = feedback.find(entry => entry.taskId === item.taskId);
        if (!known) continue;
        item.delivery = { deliveryId: known.deliveryId, taskRevisionId: item.currentRevisionId, technicalResult: "passed", consumer: null, useRequired: false, observationResult: known.result, observationActorId: known.observer, observationKind: known.kind };
        item.timing = { ...item.timing, rounds: [{ number: 1, startedAt: at(9), endedAt: null, elapsedMs: null, intervals: [
          { stage: "awaiting_acceptance", startedAt: at(known.days + 1), endedAt: at(known.days), source: { kind: "observation", id: `o-${known.deliveryId}-0` }, waitingFor: { kind: "consumer", id: null } },
          { stage: "awaiting_acceptance", startedAt: at(known.days), endedAt: null, source: { kind: "observation", id: `o-${known.deliveryId}` }, waitingFor: { kind: "consumer", id: null } }] }] };
        // The record's own time says the opposite of the feedback time: the oldest feedback sits on the newest revision.
        item.dates = { ...item.dates, businessChangedAt: at(known.revisionDays) };
      }
      const copy = mode === "empty" || mode === "outcomes" ? null : items.find((item: Json) => item.delivery);
      if (copy) items.push({ ...copy, taskId: "70000299-0000-4000-8000-000000000299", title: "第二项要亲自用的交付", delivery: { ...copy.delivery, deliveryId: "70000599-0000-4000-8000-000000000599", useRequired: false } });
      await route.fulfill({ response, json: { ...value, items } });
    });
    if (mode === "outcomes") {
      await page.route(`${api}/orchestration/work-status*`, route => route.fulfill({ json: { items: feedback.map(known => ({ taskId: known.taskId, cognition: false, dispatchId: null, dispatchState: null, outcome: null, runId: null, runState: null,
        unsettledRunState: null, loopState: null, goalOutcome: null, stageDeliverable: null, sourceKind: null, sourceTaskId: null, sourceTaskTitle: null, decisionKind: null, decisionReason: null,
        useRequired: false, deliveryId: known.deliveryId, technicalResult: "passed", observationResult: known.result, observerKind: known.kind, hasClosure: false, readyForAcceptance: false })) } }));
      await page.route(`${api}/tasks/*`, async route => {
        const known = feedback.find(entry => route.request().url().endsWith(`/tasks/${entry.taskId}`));
        if (!known) return route.fallback();
        const response = await route.fetch(); const detail = await response.json();
        await route.fulfill({ response, json: { ...detail, deliveries: [{ ...(detail.deliveries?.[0] ?? {}), id: known.deliveryId, taskId: known.taskId, projectId }],
          observations: [{ id: `o-${known.deliveryId}`, deliveryId: known.deliveryId, result: known.result, observerKind: known.kind, observer: known.observer, createdAt: at(known.days) }] } });
      });
    }
    const listed = briefMode === "today" ? briefs : briefMode === "old" ? briefs.slice(1) : [];
    await page.route(`${api}/documents?*`, route => {
      if (new URL(route.request().url()).searchParams.get("kind") !== "brief") return route.fallback();
      return briefMode === "fail" ? route.fulfill({ status: 500, json: { code: "X", message: "boom" } }) : route.fulfill({ json: { items: listed.map(item => item.doc), nextCursor: null } });
    });
    await page.route(`${api}/documents/e00000*`, route => {
      const known = briefs.find(item => route.request().url().endsWith(`/documents/${item.doc.id}`));
      if (!known) return route.fallback();
      return route.fulfill({ json: { document: known.doc, adopted: null, current: { projectId, documentId: known.doc.id, id: known.doc.currentRevisionId, body: known.body, format: "markdown", mediaType: "text/markdown",
        originalName: "brief.md", payloadRef: null, entrypoint: null, assetsManifest: [], contentHash: "a".repeat(64), author: "leader", createdAt: known.doc.updatedAt, previousRevisionId: null, reason: "每日简报", revisionNumber: 1 } } });
    });
    // The agent the hold stops, as the directory names it (the row draws its avatar and name).
    await page.route(/\/session-work\/owned%3Ac0000001-0000-4000-8000-000000000001$/, route => { const cap = { supported: true, reason: null };
      return route.fulfill({ json: { session: { key: "owned:c0000001-0000-4000-8000-000000000001", title: "功能开发", target: { kind: "owned", sessionId: "c0000001-0000-4000-8000-000000000001" }, profile: { displayName: "功能开发" },
        kind: "owned", roles: [], aliases: [], membership: "current", membershipReason: "fixture", runtimeState: "ready", busy: false, currentTask: null, latestBusinessRun: null, lastProgressAt: null, identity: null,
        capabilities: { observe: cap, send: { ...cap, mode: "owned-conversation" }, open: { ...cap, ref: null }, interrupt: cap, close: cap }, source: {}, metadata: { limitations: [] } }, metadata: { limitations: [] } } }); });
    await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("[data-overview-stages] [data-milestone-row], [data-overview-stages] [data-no-stages]").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    return page;
  };

  const kinds = (page: Json) => page.locator("[data-today-block=waiting] [data-waiting-row]").evaluateAll((rows: Element[]) => rows.map(row => row.getAttribute("data-waiting-row")));
  const readings: unknown[] = []; const orders: string[][] = [];
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const page = await open(width, height);
    const waiting = page.locator("[data-today-block=waiting]");
    await page.locator("[data-brief-outline] [data-brief-row]").first().waitFor({ timeout: 15000 });
    await waiting.locator("[data-waiting-row=delivery]").first().waitFor({ state: "attached", timeout: 15000 });
    // The first screen with this sample (a brief of four sections, six things waiting): the brief whole, the title of 等你处理的 and its first row, against
    // the lower edge (the phone's 64px tab bar covers the bottom of 390x844).
    const edge = height - (width >= 1000 ? 0 : 64);
    const read = await page.evaluate(`(() => { const b = s => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().bottom) : null; };
      return { brief: b("[data-today-block=brief]"), waitingTitle: b("[data-today-block=waiting] h2"), firstRow: b("[data-today-block=waiting] [data-waiting-row] > div"), waiting: b("[data-today-block=waiting]") }; })()`) as Record<string, number>;
    readings.push({ view: `${width}x${height}`, edge, ...read });
    assert.ok(read.brief! <= edge && read.waitingTitle! <= edge && read.firstRow! <= edge, `今日简报 whole, the title of 等你处理的 and its first row are on the first screen at ${width}x${height} ${JSON.stringify(read)}`);
    if (shots) await page.screenshot({ path: `${shots}/today-first-${width}-light.png` });
    // The day: 今天, the date in numerals, the weekday.
    assert.equal(await page.locator("main h1").filter({ hasText: /^今天$/ }).count(), 1, "the page is 今天");
    assert.equal(await page.locator("[data-today-date]").getAttribute("data-today-date"), dayKey(0));
    assert.equal(await page.locator("[data-today-date]").innerText(), `${dayKey(0).slice(5, 7)}.${dayKey(0).slice(8)}`);
    // 今日简报: the brief of today, three of its four sections, each with its first point and how many points it has; the rest is said, the full text one click away.
    const briefBlock = page.locator("[data-today-block=brief]");
    const briefRows = briefBlock.locator("[data-brief-row]");
    assert.equal(await briefRows.count(), 3);
    assert.match(await briefRows.nth(0).innerText(), /一、只有你能做的事[\s\S]*给模型服务续费。 已停两天。[\s\S]*3 条/, "the heading, its first point without Markdown marks, and its count");
    assert.match(await briefRows.nth(1).innerText(), /二、昨天：交付与决定[\s\S]*1 条/);
    assert.match(await briefBlock.innerText(), /还有 1 节，在全文里/);
    assert.equal(await briefBlock.locator("[data-brief-full]").getAttribute("href"), `/p/${projectId}/overview?brief=${briefs[0]!.doc.id}`);
    assert.equal(await page.locator("[data-overview-latest-brief]").count(), 0, "no 每日简报 link in the header any more: the brief is on the page");
    // 等你处理的: 1 运行问题 + 2 待决定 + 1 待验收 + 2 交付 = 6 rows, in that order; the number beside the title and the number on 今天 are the rows.
    assert.deepEqual(await kinds(page), ["runtime", "decision", "decision", "acceptance", "delivery", "delivery"]);
    assert.equal(await waiting.locator("[data-waiting-count]").getAttribute("data-waiting-count"), "6");
    assert.equal(await waiting.locator("[data-waiting-count]").innerText(), "6");
    assert.equal(await waiting.getAttribute("data-waiting-settled"), "true");
    const spaceLink = page.locator(width < 760 ? "[data-shell=tabs]" : "[data-shell=rail]").locator("a:has([data-space-icon=today])");
    assert.match(await spaceLink.innerText(), /^今天\s*6\s*，6 件等你处理$/, "今天 carries the same number");
    assert.match(await waiting.innerText(), /完整清单只在这里/);
    const row = (index: number) => waiting.locator("[data-waiting-row]").nth(index);
    // The title of the first row is the heavier one; the others are regular.
    assert.deepEqual(await waiting.locator("[data-waiting-title]").evaluateAll(nodes => nodes.map(node => Number(getComputedStyle(node).fontWeight) >= 600)), [true, false, false, false, false, false]);
    if (width < 760) {
      // A phone: three short rows (tile, title, kind), then 还有 N 件 which opens the rest in place; no arrow, time or long description in the row.
      assert.equal(await waiting.locator("[data-waiting-row]:visible").count(), 3);
      assert.equal(await waiting.locator("[data-waiting-more-phone]").innerText(), "还有 3 件");
      assert.equal(await waiting.locator("[data-waiting-more]:visible").count(), 0, "the wide list's own button is not on a phone");
      assert.equal((await row(0).locator("[data-waiting-caption]").innerText()).trim(), "只有你能办的运行问题", "the line under the title is the kind alone");
      assert.equal(await row(0).locator("[data-waiting-meta]:visible, [data-waiting-go]:visible").count(), 0, "who and when, and the arrow, are not in the row");
      await waiting.locator("[data-waiting-more-phone]").click();
      assert.equal(await waiting.locator("[data-waiting-row]:visible").count(), 6);
      assert.equal(await waiting.locator("[data-waiting-more-phone]").innerText(), "收起");
      // What the row left out is in its 详情.
      await row(3).locator("[data-waiting-detail-toggle]").click();
      assert.match(await row(3).locator("[data-waiting-phone-extra]").innerText(), /安排于/);
      assert.match(await row(3).locator("[data-waiting-note]").innerText(), /候选验收 · 候选验收范围/);
      await row(3).locator("[data-waiting-detail-toggle]").click();
    } else {
      // Wide: who sits at the right end. A row that names an agent shows its avatar and name; a row with only a time shows the clock and the short time.
      await row(0).locator("[data-waiting-meta] [data-waiting-who=agent]").waitFor({ timeout: 15000 });
      assert.equal(await row(0).locator("[data-waiting-meta] [data-waiting-who=agent]").innerText(), "功能开发");
      assert.equal(await row(0).locator("[data-waiting-meta] [data-avatar=agent]").count(), 1, "the agent's avatar");
      assert.equal(await row(0).locator("[data-waiting-meta] [data-avatar=agent]").evaluate((avatar: HTMLElement) => avatar.getBoundingClientRect().width), 18, "18px at the row's end, as drawn");
      assert.equal(await row(3).locator("[data-waiting-meta] [data-avatar=agent]").count(), 0, "an acceptance names nobody: no avatar");
      assert.equal(await row(3).locator("[data-waiting-meta] svg").count(), 1, "the clock");
      assert.match(await row(3).locator("[data-waiting-meta]").innerText(), /^安排于 (今天|昨天|\d\d-\d\d) \d\d:\d\d$/);
      // The arrow appears on hover and on keyboard focus only.
      const go = row(0).locator("[data-waiting-go]");
      await page.mouse.move(0, 0); await page.waitForTimeout(300);
      assert.equal(await go.evaluate(node => getComputedStyle(node).opacity), "0");
      await row(0).locator("[data-waiting-link]").hover();
      await page.waitForTimeout(300);
      assert.equal(await go.evaluate(node => getComputedStyle(node).opacity), "1");
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      assert.equal(await go.evaluate(node => getComputedStyle(node).opacity), "0");
      await row(0).locator("[data-waiting-link]").focus();
      await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
      await page.waitForTimeout(300);
      assert.equal(await go.evaluate(node => getComputedStyle(node).opacity), "1", "keyboard focus shows it");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    }
    // A hold that stops one agent opens that agent; what it costs is told under the row.
    assert.match(await row(0).innerText(), /Claude 额度用完[\s\S]*只有你能办的运行问题/);
    assert.match(await row(0).locator("[data-waiting-link]").getAttribute("href") ?? "", /\/sessions\?session=owned%3Ac0000001/, "it opens the stopped agent");
    assert.equal(await row(0).getAttribute("id"), "waiting-runtime", "the first row of a kind carries the kind's anchor");
    assert.match(await row(0).locator("[data-hold-facts]").innerText(), /1 个智能体受影响/);
    // The row's end is the agent, so since when it has been held is said under the row: the one place a reader can see it.
    assert.match(await row(0).locator("[data-hold-since]").innerText(), /^自 /);
    // A request with a task opens the task and leads back to 今天; its answer form is under the row.
    // The line under the title is the kind alone (the drawing); what is asked is the first line of 详情, which a request to confirm has open.
    assert.equal((await row(1).locator("[data-waiting-caption]").innerText()).trim(), "待我决定");
    assert.match(await row(1).locator("[data-waiting-note]").innerText(), /^请你确认$/);
    assert.match(await row(1).locator("[data-waiting-link]").getAttribute("href") ?? "", new RegExp(`/tasks/70000202-0000-4000-8000-000000000202\\?.*return=%2Fp%2F${projectId}%2Foverview`), "a decision opens its own task and leads back here");
    await row(1).locator("[data-decision-answer]").getByText("你的决定").first().waitFor({ timeout: 15000 });
    // A proposal opens its place; its detail is folded until asked for.
    assert.match(await row(2).locator("[data-waiting-link]").getAttribute("href") ?? "", /\/roles\?role=d0000003/);
    assert.equal(await row(2).locator("[data-waiting-detail]").count(), 0, "a row's detail starts folded");
    const toggle = row(2).locator("[data-waiting-detail-toggle]");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.match(await toggle.getAttribute("aria-label") ?? "", /^展开详情：新增文档职责$/);
    await toggle.click();
    assert.match(await row(2).locator("[data-waiting-detail]").innerText(), /提案[\s\S]*来源与完整标识/);
    assert.equal(new URL(page.url()).pathname, `/p/${projectId}/overview`, "the detail button is not the row's link");
    assert.equal((await row(3).locator("[data-waiting-caption]").innerText()).trim(), "待我验收");
    if (width >= 760) { await row(3).locator("[data-waiting-detail-toggle]").click(); assert.match(await row(3).locator("[data-waiting-note]").innerText(), /^候选验收 · 候选验收范围$/); }
    assert.match(await row(3).locator("[data-waiting-link]").getAttribute("href") ?? "", /\/tasks\/70000206[^?]*\?tab=delivery/);
    assert.equal((await row(4).locator("[data-waiting-caption]").innerText()).trim(), "等我使用的交付");
    await row(4).locator("[data-waiting-detail-toggle]").click();
    assert.match(await row(4).locator("[data-waiting-note]").innerText(), /^(必须使用才能关闭|只是声明的使用者) · 尚未记录使用$/);
    assert.match(await row(4).locator("[data-waiting-link]").getAttribute("href") ?? "", /\/tasks\/[^?]+\?tab=delivery/, "a delivery opens the task's 交付与使用");
    assert.equal(await waiting.locator("[data-waiting-folded]").innerText(), "这些类别当前没有事项：依据变化、用量与上下文告警、结果未知的操作。");
    // No two kinds on the page share an icon tile's colour and shape by accident: every row has a tile.
    assert.equal(await waiting.locator("[data-waiting-row] [data-tone]").first().count(), 1);
    // 卡住的任务: the task stalled for four days, in its own block, not in the count; the one stalled for a day is not listed.
    const stalled = page.locator("[data-today-block=stalled]");
    assert.match(await stalled.locator("h2").innerText(), /^卡住的任务 · 1$/);
    assert.match(await stalled.innerText(), /不计入上面的数[\s\S]*卡了 4 天/);
    assert.match(await stalled.locator("[data-stalled-row] a").getAttribute("href") ?? "", /\/tasks\/70000204-0000-4000-8000-000000000204$/);
    assert.doesNotMatch(await page.locator("main").innerText(), /卡了 1 天/, "a task stalled for under three days is not a row");
    assert.match(await page.locator("[data-overview-block=outcome]").innerText(), /最近没有使用反馈。亲自用过一项交付后，结论会出现在这里。/);
    // The counts of the one line are the index's own, the longest wait is the stalled task's; opening shows the 调度动态.
    const line = page.locator("[data-overview-block=organisation]");
    assert.match(await line.locator("summary").innerText(), /^组织自己在处理：运行中 1 · 待返工 1 · 待验收 1 · 受阻 1（最久 4 天）$/);
    assert.equal(await line.evaluate(node => (node as HTMLDetailsElement).open), false);
    // Any spot of the line that is not a count opens and closes it (the counts are links, and on a phone the line wraps so its middle may be one):
    // the chevron, and the words before the counts. The chevron is 44px to tap, and its reach stops short of the first count.
    const isOpen = () => line.evaluate(node => (node as HTMLDetailsElement).open);
    const chevron = line.locator("[data-organisation-toggle]");
    const reach = await chevron.evaluate(node => { const after = getComputedStyle(node, "::after"); return [parseFloat(after.width), parseFloat(after.height)]; });
    assert.deepEqual(reach, [44, 44], "the chevron is 44px to tap");
    await line.evaluate(node => node.scrollIntoView({ block: "center" }));   // measured on the screen: elementFromPoint sees only what is in view
    const firstCount = await line.locator("[data-organisation-phase]").first().boundingBox();
    const toggleBox = await chevron.boundingBox();
    assert.ok(toggleBox && firstCount && toggleBox.x + toggleBox.width + 8 <= firstCount.x, "the chevron's reach ends before the first count");
    assert.equal(await line.evaluate((node, at) => { const hit = document.elementFromPoint(at.x, at.y); return !!hit?.closest("[data-organisation-phase]"); },
      { x: firstCount!.x + 2, y: firstCount!.y + firstCount!.height / 2 }), true, "the first count is not under the chevron's reach");
    await chevron.click();
    assert.equal(await isOpen(), true, "the chevron opens the line");
    await line.getByRole("region", { name: "调度动态" }).waitFor();
    await chevron.click();
    assert.equal(await isOpen(), false, "and closes it");
    await line.locator("[data-organisation-label]").click({ position: { x: 4, y: 4 } });
    assert.equal(await isOpen(), true, "the words of the line open it too");
    await line.getByRole("region", { name: "调度动态" }).waitFor();
    assert.equal(new URL(page.url()).pathname, `/p/${projectId}/overview`, "and do not leave the page");
    // The goal is the top line of the 里程碑 table (step 4) and opens to its full text. 线上版本 left the page for the settings menu (step 5).
    assert.equal(await page.locator("[data-overview-goal]").count(), 0, "no separate goal card");
    assert.match(await page.locator("[data-overview-stages] [data-milestone-goal] > summary").innerText(), /^目标：/);
    await page.locator("[data-milestone-goal] > summary").click();
    assert.match(await page.locator("[data-milestone-goal-text]").innerText(), /谁会使用/);
    assert.equal(await page.locator("[data-overview-version]").count(), 0);
    assert.doesNotMatch(await page.locator("main").innerText(), /线上版本/, "the version line is not on 今天");
    // The right column is closed by default at every width.
    assert.equal(await page.getByRole("complementary", { name: "右栏" }).count() === 0 || !(await page.getByRole("complementary", { name: "右栏" }).isVisible()), true, "the information column starts closed");
    assert.equal(await page.locator("[data-overview-latest-review]").count(), 1);
    // The blocks in their document order, which is the order on the screen (no rule reorders them); the phone drawing puts 结果是否有效 after the table.
    const order = await page.evaluate(`[...document.querySelectorAll("[data-today-block], [data-overview-stages], [data-overview-block=organisation]")].map(node => node.getAttribute("data-today-block") ?? (node.hasAttribute("data-overview-stages") ? "stages" : "organisation"))`) as string[];
    orders.push(order);
    assert.deepEqual(order, width < 760 ? ["brief", "waiting", "stalled", "stages", "outcome", "organisation"] : ["brief", "waiting", "stalled", "outcome", "stages", "organisation"]);
    await page.context().close();
  }
  assert.deepEqual(orders[0]!.filter(block => block !== "outcome"), orders[1]!.filter(block => block !== "outcome"), "the same order at 1440 and 390 but for 结果是否有效");

  if (shots) {
    const dark = await open(1440, 900, "full", "dark");
    await dark.locator("[data-brief-outline] [data-brief-row]").first().waitFor(); await dark.screenshot({ path: `${shots}/today-first-1440-dark.png` });
    const darkPhone = await open(390, 844, "full", "dark");
    await darkPhone.locator("[data-brief-outline] [data-brief-row]").first().waitFor(); await darkPhone.screenshot({ path: `${shots}/today-first-390-dark.png` });
    await dark.context().close(); await darkPhone.context().close();
    const { writeFile } = await import("node:fs/promises"); await writeFile(`${shots}/today-first-readings.json`, JSON.stringify(readings, null, 1));
  }

  // Nothing waits: the list says so once, the count is 0, and no block of stalled tasks is drawn.
  const calm = await open(1440, 900, "empty");
  const calmList = calm.locator("[data-today-block=waiting]");
  await calmList.locator("[data-waiting-empty]").waitFor({ timeout: 15000 });
  assert.match(await calmList.locator("[data-waiting-empty]").innerText(), /现在没有等你处理的事。/);
  assert.equal(await calmList.locator("[data-waiting-count]").innerText(), "0");
  assert.equal(await calmList.locator("[data-waiting-row]").count(), 0);
  assert.equal(await calm.locator("[data-today-block=stalled]").count(), 0);
  assert.match(await calm.locator("[data-overview-block=outcome]").innerText(), /最近没有使用反馈。/);
  assert.ok(await calm.locator("[data-overview-stages] [data-milestone-row]").count() > 0, "the 里程碑 table is on the page");
  await calm.context().close();

  // 重新读取 rereads the list and the brief, not only the page's own two reads: a request that arrived after the page was read, and a brief written
  // since, are there after one click, and 今天 carries the new number.
  const later = await open(1440, 900, "empty", "light", "old");
  await later.locator("[data-today-block=waiting] [data-waiting-empty]").waitFor({ timeout: 15000 });
  await later.locator("[data-brief-none]").waitFor({ timeout: 15000 });
  await later.unroute(`${api}/decisions-for-me`); await later.unroute(`${api}/documents?*`);
  await later.route(`${api}/decisions-for-me`, route => route.fulfill({ json: { items: [decisions[1]], observedAt: at(0) } }));
  await later.route(`${api}/documents?*`, route => new URL(route.request().url()).searchParams.get("kind") === "brief" ? route.fulfill({ json: { items: briefs.map(item => item.doc), nextCursor: null } }) : route.fallback());
  await later.locator("[data-today-reread]").click();
  await later.locator("[data-today-block=waiting] [data-waiting-row=decision]").waitFor({ timeout: 15000 });
  assert.equal(await later.locator("[data-today-block=waiting] [data-waiting-count]").innerText(), "1");
  await later.locator("[data-shell=rail] a:has([data-space-icon=today])").getByText("1 件等你处理").waitFor({ timeout: 15000 });
  await later.locator("[data-brief-outline] [data-brief-row]").first().waitFor({ timeout: 15000 });
  // A time at the end of a row is a short figure, with the full time behind it.
  const when = later.locator("[data-today-block=waiting] [data-waiting-row=decision] time").first();
  assert.match(await when.innerText(), /^(今天|昨天|\d\d-\d\d) \d\d:\d\d$/);
  assert.ok((await when.getAttribute("title") ?? "").length > 8, "the full time is the title");
  // The list says where open to-do Tasks are, which are not part of it.
  assert.match(await later.locator("[data-waiting-todo]").getAttribute("href") ?? "", /\/work\?state=todo$/);
  await later.context().close();

  // A read that fails never says "nothing": the failing kind is named, the count is a floor, and the list can be read again.
  const failing = await open(1440, 900, "failing");
  const failingList = failing.locator("[data-today-block=waiting]");
  await failingList.locator("[data-waiting-failed]").waitFor({ timeout: 20000 }); // the read is tried again before it counts as failed
  assert.match(await failingList.locator("[data-waiting-failed]").innerText(), /有 1 类没读到（待我决定）：读取失败不代表没有事/);
  assert.equal(await failingList.getAttribute("data-waiting-settled"), "false");
  assert.equal(await failingList.locator("[data-waiting-count]").getAttribute("data-waiting-count"), "", "no number is claimed as the whole");
  assert.match(await failingList.locator("[data-waiting-count]").innerText(), /^(至少 \d+|待核对)$/);
  assert.equal(await failingList.locator("[data-waiting-empty]").count(), 0);
  await failingList.getByRole("button", { name: "重试" }).waitFor();
  assert.match(await failing.locator("[data-shell=rail] a:has([data-space-icon=today])").innerText(), /等你处理的数目待核对/, "今天 does not show a number either");
  await failing.context().close();

  // The whole column cannot be read: the list says which kinds, offers a retry, and never says "nothing".
  const broken = await open(1440, 900, "allfail");
  const brokenList = broken.locator("[data-today-block=waiting]");
  // Each read is tried again before it counts as failed, and the four do not give up in the same instant (the hold is also read by the bar above every
  // page, earlier than the list's own reads): the sentence is read once it names all four, not when the first of them has failed.
  await brokenList.locator("[data-waiting-failed]").filter({ hasText: "有 4 类没读到" }).waitFor({ timeout: 25000 });
  assert.match(await brokenList.locator("[data-waiting-failed]").innerText(), /有 4 类没读到（只有你能办的运行问题、待我决定、待我验收、依据变化）/);
  assert.equal(await brokenList.locator("[data-waiting-empty]").count(), 0);
  assert.equal(await brokenList.locator("[data-waiting-count]").innerText(), "待核对");
  await broken.context().close();

  // One hold that stops several agents has no single object: its row is not a link, it lists the agents, and the bar above every page leads to it.
  const multi = await open(1440, 900, "multi");
  const holdRow = multi.locator("[data-today-block=waiting] [data-waiting-row=runtime]").first();
  await holdRow.waitFor({ timeout: 15000 });
  assert.match(await holdRow.locator("[data-waiting-title]").innerText(), /^模型服务 Claude 额度用完，.*2 个智能体停着：需要你充值或重新授权$/);
  assert.equal((await multi.locator("[data-provider-hold-line] [role=status], [data-provider-hold-line] [role=alert]").first().innerText()).trim(), (await holdRow.locator("[data-waiting-title]").innerText()).trim(), "the row and the bar above every page say the same sentence");
  assert.equal(await holdRow.locator("[data-waiting-link]").count(), 0, "several agents: no single place to open");
  assert.equal(await holdRow.locator("[data-hold-agents] a").count(), 2, "the affected agents are listed, each a link");
  const barLink = multi.locator("[data-provider-hold-link]");
  assert.equal(await barLink.getAttribute("href"), `/p/${projectId}/overview#waiting-runtime`, "several agents: the runtime problems on 今天, not the agent directory");
  await multi.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await barLink.evaluate((node: HTMLElement) => node.click());
  await multi.waitForFunction(() => location.hash === "#waiting-runtime" && (document.getElementById("waiting-runtime")?.getBoundingClientRect().top ?? 9999) < innerHeight);
  await multi.context().close();

  // The old 待我处理 address opens the list on 今天; one that named a category opens that kind.
  for (const [from, hash] of [["inbox", "#waiting"], ["inbox#inbox-runtime", "#waiting-runtime"]] as const) {
    const old = await open(1440, 900, "full", "light", "today", from);
    await old.locator("[data-today-block=waiting] [data-waiting-row]").first().waitFor({ timeout: 15000 });
    const url = new URL(old.url());
    assert.deepEqual([url.pathname, url.hash], [`/p/${projectId}/overview`, hash], `/${from}`);
    assert.doesNotMatch(await old.locator("main").innerText(), /找不到这个页面/);
    await old.context().close();
  }

  // The three most recently registered feedbacks, one of each result with its own mark, by the feedback's own time (the newest is on the oldest revision; the fourth is dropped).
  const results = await open(1440, 900, "outcomes");
  const outcome = results.locator("[data-overview-block=outcome]");
  await outcome.locator("li").first().waitFor({ timeout: 15000 });
  const lines = await outcome.locator("li").allInnerTexts();
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /真人 zhang 已使用/); assert.match(lines[1]!, /智能体 acceptance-agent 使用失败/); assert.match(lines[2]!, /智能体 user-sim 未使用/);
  assert.deepEqual(await outcome.locator("li").evaluateAll((rows: Element[]) => rows.map(row => row.getAttribute("data-outcome-row"))), ["used", "failed", "notUsed"]);
  assert.deepEqual(await outcome.locator("li [data-tone]").evaluateAll((tiles: Element[]) => tiles.map(tile => tile.getAttribute("data-tone"))), ["green", "blocked", "idle"], "each result has its own mark");
  assert.ok(!(await outcome.innerText()).includes("真人 li"), "the oldest feedback is not shown");
  assert.match(await outcome.locator("li a").first().getAttribute("href") ?? "", /\/tasks\/70000206[^?]*\?tab=delivery/);
  await results.context().close();

  // No brief today: said so, with the latest one and how long ago; an older brief is never shown as today's. Reading it happens in the center of 今天.
  const stale = await open(1440, 900, "empty", "light", "old");
  const none = stale.locator("[data-today-block=brief] [data-brief-none]");
  await none.waitFor({ timeout: 15000 });
  assert.match(await none.innerText(), new RegExp(`今天（${dayKey(0).slice(5)}）还没有简报。\\s*最近一份是 ${dayKey(3).slice(5)} 的，3 天前。`));
  assert.equal(await stale.locator("[data-brief-outline]").count(), 0);
  const rail = stale.getByRole("navigation", { name: "今天与简报" });
  assert.equal(await rail.locator("[data-rail-brief]").count(), 2, "the rail lists the earlier briefs by day");
  assert.equal(await rail.getByRole("link", { name: /^今天/ }).getAttribute("aria-current"), "page");
  await none.locator("[data-brief-latest]").click();
  const reader = stale.locator("[data-brief-reader]");
  await reader.getByText("三天前的事").waitFor({ timeout: 15000 });
  assert.equal(new URL(stale.url()).search, `?brief=${briefs[1]!.doc.id}`);
  assert.match(await reader.locator("h1").innerText(), new RegExp(`^每日简报 ${dayKey(3)}$`));
  assert.equal(await rail.locator(`[data-rail-brief="${briefs[1]!.doc.id}"] a`).getAttribute("aria-current"), "page", "the rail marks the brief being read");
  assert.equal(await rail.getByRole("link", { name: /^今天/ }).getAttribute("aria-current"), null);
  assert.equal(await reader.locator("[data-brief-older]").getAttribute("href"), `/p/${projectId}/overview?brief=${briefs[2]!.doc.id}`);
  assert.equal(await stale.locator(".project-overview").isVisible(), false, "the page behind the brief is not shown with it");
  await reader.getByRole("link", { name: "回到今天" }).click();
  await none.waitFor();
  assert.equal(new URL(stale.url()).search, "");
  // Scroll 今天 down as a reader would. Right after coming back to the page it may still be putting itself where it was (a frame or two), which would undo
  // a scroll made in that instant; so the scroll is made again until it holds.
  const scrollDown = (page: Json) => page.waitForFunction(() => { if (scrollY <= 200) window.scrollTo(0, 420); return scrollY > 200; }, undefined, { polling: 100, timeout: 15000 });
  // Coming back from a brief, 今天 is where the reader left it; the brief itself opens at its top.
  await scrollDown(stale);
  const left = await stale.evaluate(() => Math.round(scrollY)); // as far as this page scrolls, 420 at most
  await rail.locator(`[data-rail-brief="${briefs[2]!.doc.id}"] a`).click();
  await reader.getByText("只有一段话。").waitFor({ timeout: 15000 });
  await stale.waitForFunction(() => scrollY < 5);
  await rail.getByRole("link", { name: /^今天/ }).click();
  await none.waitFor();
  await stale.waitForFunction(at => Math.abs(scrollY - at) < 8, left, { timeout: 5000 });
  // A brief left for another space is not a brief being read: coming back to 今天 does not scroll to the place remembered for the reader's return from it.
  await scrollDown(stale);
  await rail.locator(`[data-rail-brief="${briefs[2]!.doc.id}"] a`).click();
  await reader.getByText("只有一段话。").waitFor({ timeout: 15000 });
  // The shell also puts the page back where it was, so what shows is only the calls to scrollTo: none may aim at the place kept for a return from a brief.
  await stale.evaluate(() => { const calls: number[] = []; (window as Json).__scrolls = calls; const real = window.scrollTo.bind(window); window.scrollTo = ((...args: Json[]) => { calls.push(Number(typeof args[0] === "object" ? args[0]?.top : args[1])); return real(...args as [Json]); }) as typeof window.scrollTo; });
  const spaces = stale.locator("[data-shell=rail] a:has([data-space-icon])");
  await spaces.nth(1).click();
  await stale.getByRole("heading", { name: "任务", exact: true, level: 1 }).waitFor({ state: "attached" });
  // The space link would bring back the brief that was open; an address of 今天 itself (as a link inside the app gives) shows the page.
  await stale.evaluate(path => { history.pushState({}, "", path); window.dispatchEvent(new PopStateEvent("popstate")); }, `/p/${projectId}/overview`);
  await none.waitFor();
  await stale.waitForTimeout(600); // the restore, were it still made, comes within a frame or two
  assert.deepEqual((await stale.evaluate(() => (window as Json).__scrolls as number[])).filter(top => top > 100), [], "back from another space: 今天 is not scrolled to the place of an earlier return");
  await stale.context().close();

  // The list of briefs cannot be read: said as unread with a retry, never as "no brief". A project with none says that.
  const unread = await open(1440, 900, "empty", "light", "fail");
  await unread.locator("[data-today-block=brief]").getByText(/简报这次没有读到/).waitFor({ timeout: 20000 });
  assert.doesNotMatch(await unread.locator("[data-today-block=brief]").innerText(), /还没有简报/);
  await unread.locator("[data-today-block=brief]").getByRole("button", { name: "重试" }).waitFor();
  await unread.context().close();
  const blank = await open(1440, 900, "empty", "light", "none");
  await blank.locator("[data-brief-none]").waitFor({ timeout: 15000 });
  assert.match(await blank.locator("[data-brief-none]").innerText(), /还没有简报。\s*这个项目还没有简报。/);
  assert.equal(await blank.locator("[data-brief-latest]").count(), 0);
  await blank.context().close();

  // Under 340px 组织自己在处理's line wraps (it is long and CJK has no word spaces to keep a break away from), and
  // used to split "受阻" from its own "1" across two lines — OverviewTop.tsx's OrganisationLine now keeps a
  // phase's word and its number together (whitespace-nowrap), the same way tail's "（最久 N 天）" already did.
  {
    const narrowest = await open(335, 844);
    const blocked = narrowest.locator('[data-organisation-phase="blocked"]');
    const running = narrowest.locator('[data-organisation-phase="running"]');
    await blocked.waitFor();
    assert.equal((await blocked.innerText()).replace(/\s+/g, " "), "受阻 1");
    // A wrapped "受阻 / 1" is two lines tall; compare against 运行中 1, short enough it never wraps, as the single-line reference.
    const blockedHeight = (await blocked.boundingBox())!.height, runningHeight = (await running.boundingBox())!.height;
    assert.ok(blockedHeight <= runningHeight + 1, `受阻 1 stays on one line at 335px (${blockedHeight}px vs 运行中 1's ${runningHeight}px)`);
    await narrowest.context().close();
  }

  assert.deepEqual(errors, []);
});
