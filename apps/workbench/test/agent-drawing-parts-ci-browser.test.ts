// Built-app regression (CI: build the workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE): the parts of the agent page the
// drawing gives their own form (the owner-approved agent page drawing of 2026-12-15, docs/frontend/pages/sessions.md). Every round's steps
// fold to one line (做了 N 步, a strip of marks, 展开步骤); a click opens the activity card in place (a kind icon, the verb, the path in
// monospace, a grey check or the turning arc). The composer is a card with 发给… above the box and 关联当前任务 in its tool row (no attach or
// image button: files cannot be sent), and while a round runs one send key is at the right end with the 排队 / 插话 switch before it.
// The header is one band with the chip on the name's row, and the right column starts with 手上的活. 它能用的资料 sits under 运行环境与诊断:
// the duty with its version and what the duty's runtime loads, asked of the runtime only once the block is opened and in view; an unread
// runtime is said in words.
// Everything is the screenshot fixture (scripts/frontend/fixture/) at its fixed clock; the runtime view and a running round are routed here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const shots = process.env.EVOLOOP_AGENT_DRAWING_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
// Playwright is not a dependency (it is loaded from the module path above), so its pages and locators go untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browserless = any;

test("the agent page draws the activity card, the composer card, one header band, the column's first row and 它能用的资料", { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench" }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { NOW, projectId, token, agentKey, roles } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const stamp = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  const tool = (id: string, name: string, summary: string, state: string, freshness: string, nativeKind: string) => ({ id, kind: "tool", name, summary, state, turnId: "turn-3",
    nativeItemId: id, nativeKind, author: { kind: "native", id: null, label: "原生工具" }, origin: null, occurredAt: stamp(4), observedAt: stamp(1), freshness, truncated: false,
    durationMs: state === "completed" ? 1200 : null, exitCode: null, detailAvailable: false, detailReason: null });
  // A third round still running: a file read (done) and a file change (running now), after the fixture's two finished rounds.
  const running = (page: Browserless) => page.route(/\/session-work\/[^/]+\/timeline(\?|$)/, async (route: Browserless) => {
    const response = await route.fetch();
    const body = await response.json();
    body.capabilities.originalToolDetail = true;
    body.entries.push(tool("tool-r1", "Read file", "Read file docs/frontend/core-layout-design.md", "completed", "persisted", "commandExecution"),
      tool("tool-r2", "File change", "Changed apps/workbench/src/app/shell/spaces.ts", "running", "live", "fileChange"));
    body.turns = [...body.turns, { id: "turn-3", state: "running", startedAt: stamp(5), completedAt: null, origin: null }];
    await route.fulfill({ response, json: body });
  });
  const skills = { projectId, roleId: roles.dev.id, binding: null, history: [], provider: "codex", providerSource: "default", availableProviders: ["codex"], providerAvailable: true,
    selection: { add: [], remove: [] }, selectionSource: "default", workDirectory: null, missing: [], skillsReportedBy: "codex.list", notes: [], observedAtUtc: stamp(0),
    skills: [{ name: "evoloop-workflow", source: "evoloop", selected: true, reason: "business", description: "业务流程", location: null, contentHash: null, delivery: "role_context" },
      { name: "frontend-design", source: "project", selected: true, reason: "switch", description: null, location: null, contentHash: null, delivery: "native" },
      { name: "not-loaded", source: "personal", selected: false, reason: "switch_off", description: null, location: null, contentHash: null, delivery: "none" }],
    plugins: [], mcpServers: [] };

  // The reads that fill the cards above 它能用的资料 (上下文与用量 and the runtime facts under it), held back for the slow case: while they are on the way
  // the block stands in view at 1440 × 900, and they push it below the fold when they come back.
  const above = /\/runtime\/(?:usage|sessions\/[^/]+\/recovery)(\?|$)/;
  async function open(width: number, height: number, runtime: "ok" | "failed", slowMs = 0) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    const runtimeReads: string[] = [];
    await page.route(/\/roles\/[^/]+\/runtime(\?|$)/, (route: Browserless) => { runtimeReads.push(route.request().url());
      return runtime === "ok" ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(skills) })
        : route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "RUNTIME_UNAVAILABLE", message: "runtime is not reachable" }) }); });
    const held: Promise<void>[] = [];
    if (slowMs) await page.route(above, (route: Browserless) => { const done = new Promise<void>(resolve => setTimeout(resolve, slowMs)).then(() => route.continue());
      held.push(done); return done; });
    await running(page);
    await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("dev"))}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("heading", { level: 1 }).filter({ visible: true }).first().waitFor();
    return { page, errors, context, runtimeReads, held };
  }

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const { page, errors, context, runtimeReads } = await open(width, height, "ok");
    const timeline = page.getByRole("log", { name: "消息与工具时间线" });
    await timeline.locator('[data-steps-of~="tool-r2"]').waitFor();
    // Every round's steps are folded to their one line (owner decision 3); the line counts them and offers to open them.
    const groups = timeline.locator(".workspace-tools");
    assert.equal(await groups.count(), 3);
    const toggles = await groups.locator(".workspace-tools-toggle").evaluateAll((items: Element[]) => items.map(item => item.getAttribute("aria-expanded")));
    assert.deepEqual(toggles, ["false", "false", "false"], `${width}: every round's steps start folded`);
    assert.equal(await groups.nth(0).locator("[data-activity-card]").count(), 0, "a folded round shows no card");
    assert.match(await groups.nth(2).locator("[data-steps-line]").innerText(), /正在做第 2 步[\s\S]*展开步骤/, "the round in progress says which step it is on");
    await groups.nth(2).locator(".workspace-tools-toggle").click();
    const card = groups.nth(2).locator("[data-activity-card]");
    await card.locator("li.workspace-tool").first().waitFor();
    const rows = await card.locator(":scope > li.workspace-tool").evaluateAll((items: HTMLElement[]) => items.map(item => ({
      entry: item.dataset.workspaceEntry, kind: item.querySelector("[data-step-kind] svg")?.getAttribute("data-icon"),
      text: item.innerText.replace(/\s+/g, " ").trim(), target: item.querySelector<HTMLElement>("[data-step-target]")?.innerText ?? null,
      mono: item.querySelector("[data-step-target]") ? getComputedStyle(item.querySelector("[data-step-target]")!).fontFamily : null,
      state: item.querySelector("[data-step-state]")?.getAttribute("data-step-state"), mark: item.querySelector("[data-step-state] svg")?.getAttribute("data-icon"),
      spins: item.querySelector("[data-step-state] svg")?.getAttribute("class")?.includes("step-spin") ?? false })));
    assert.deepEqual(rows.map(row => [row.entry, row.kind, row.target, row.state, row.mark]), [
      ["tool-r1", "file", "docs/frontend/core-layout-design.md", "completed", "check"],
      ["tool-r2", "pencil", "apps/workbench/src/app/shell/spaces.ts", "running", "progress"],
    ], `${width}: one row per step, in the order the record gives, with its kind, its path and its state mark`);
    assert.match(rows[0]!.text, /^已完成：\s*读取 docs\//, "spoken state, then the verb and the path"); assert.match(rows[1]!.text, /^进行中：\s*修改 apps\//);
    assert.match(rows[0]!.mono ?? "", /mono|Menlo|Consolas/i, "the path is in the monospace face");
    assert.equal(rows[1]!.spins, true, "the step running now has the turning arc");
    assert.equal(rows[0]!.spins, false);
    // The older round opens to the same card, and a step's detail is still reachable from its row.
    await groups.nth(0).locator(".workspace-tools-toggle").click();
    await groups.nth(0).locator("[data-activity-card] li.workspace-tool").first().waitFor();
    assert.equal(await groups.nth(0).locator("[data-activity-card] li.workspace-tool").count(), 2);
    await groups.nth(0).locator("[data-activity-card] li.workspace-tool [role=button]").first().click();   // the row itself opens it (a narrow command row has no 详情 link)
    await groups.nth(0).locator(".workspace-tool-inline").waitFor();
    // A reply is its avatar and its text: no name line above it; the time is under it.
    const reply = timeline.locator('[data-workspace-entry="answer-2"]');
    assert.equal(await reply.locator("header").count(), 0, "no line with name and time above the reply");
    await reply.locator("[data-reply-meta] time").waitFor();

    // The composer card: 发给… above the box, 关联当前任务 on the left, and the running turn’s two send choices at the right end.
    const composer = page.locator(".session-composer-host");
    assert.equal((await composer.locator("[data-composer-heading]").innerText()).trim(), "发给前端实现");
    const box = composer.getByRole("combobox", { name: "消息" });
    // Two lines high where the window has the height; a short window (390 × 844 here) keeps one line for the conversation's sake.
    const boxHeight = (await box.boundingBox())?.height ?? 0;
    assert.ok(height >= 860 ? boxHeight >= 48 : boxHeight >= 30, `${width}: the box is ${height >= 860 ? "two lines" : "one line"} high (${boxHeight}px)`);
    const tools = composer.locator("[data-composer-tools]");
    // On a short window (844 high) the tool moves up beside the label; the hidden copy is out of the accessibility tree.
    const link = composer.getByRole("button", { name: "关联当前任务" });
    assert.equal(await link.count(), 1);
    assert.equal(await link.getAttribute("aria-pressed"), "true", "the current Task is linked by default, as the chip says");
    assert.equal(await composer.getByRole("button", { name: /文件|图片/ }).count(), 1, "one paperclip: images and files go with the message (segment 4)");
    // One send key at the right end, the 排队 / 插话 switch before it (对话与确认, ChatAsk; replaces b411de20's two buttons).
    const ways = composer.getByRole("radiogroup", { name: "发送方式" });
    const send = composer.getByRole("button", { name: "发送（排队）", exact: true });
    const insert = ways.getByRole("radio", { name: "插话" });
    assert.equal(await ways.getByRole("radio", { name: "排队" }).getAttribute("aria-checked"), "true", `${width}: 排队 is the default`);
    const [linkBox, sendBox, waysBox] = await Promise.all([link.boundingBox(), send.boundingBox(), ways.boundingBox()]);
    assert.ok(sendBox && waysBox && waysBox.x < sendBox.x, `${width}: the switch comes before the send key`);
    assert.ok(linkBox && waysBox && (linkBox.x < waysBox.x || linkBox.y < waysBox.y), `${width}: 关联当前任务 comes before the send choices`);
    assert.equal(await insert.count(), 1);
    await link.click();
    assert.equal(await link.getAttribute("aria-pressed"), "false");
    assert.equal(await composer.getByText(/^关联任务 · /).count(), 0, "unlinking takes the chip away");
    await link.click();
    await composer.getByText(/^关联任务 · 任务列表与筛选/).waitFor();

    // The header is one band: its line spans the centre column, and the chips sit on the name's row at wide widths.
    const header = page.locator(".session-detail-header");
    const column = await page.locator(".session-workspace").boundingBox();
    const band = await header.boundingBox();
    assert.ok(band && column && band.x <= column.x + 1 && band.x + band.width >= column.x + column.width - 1, `${width}: the header's line runs the whole column (${JSON.stringify({ band, column })})`);
    const name = await header.getByRole("heading", { level: 1 }).boundingBox();
    assert.ok(name && name.width >= 60, `${width}: the name keeps its room (${name?.width})`);
    if (width === 1440) {
      const chip = await header.locator("[data-header-status]").boundingBox();
      assert.ok(chip && name && Math.abs((chip.y + chip.height / 2) - (name.y + name.height / 2)) < 14, "the state chip is on the name's row");
    }

    if (width >= 1100) {
      // The right column starts with 手上的活 (the drawing's four cards, then one line of 运行环境与诊断).
      const panel = page.locator(".session-panel").filter({ visible: true }).first();
      const hands = panel.locator("section[aria-label=手上的活]");
      await hands.waitFor();
      const aside = await page.locator("aside[aria-label=右栏]").boundingBox();
      const handsBox = await hands.boundingBox();
      assert.ok(aside && handsBox && handsBox.y - aside.y < 80, `手上的活 is the column's first card (${handsBox && aside ? handsBox.y - aside.y : "?"}px from its top)`);
      for (const name of ["最近做完", "花了多少", "你能对它做什么"]) await panel.locator(`section[aria-label=${name}]`).waitFor();
      // 它能用的资料 is folded under 运行环境与诊断: the runtime is not asked until the reader opens it and it is in view.
      await page.waitForTimeout(400);
      assert.equal(runtimeReads.length, 0, "the runtime is not asked while 运行环境与诊断 is folded");
      await panel.locator("[data-agent-diagnostics]").getByRole("button", { name: /运行环境与诊断/ }).first().click();
      const materials = panel.locator("section[aria-label=它能用的资料]");
      await materials.scrollIntoViewIfNeeded();
      await materials.locator("[data-material=skill]").first().waitFor();
      const duty = materials.locator("[data-material=duty]");
      assert.match(await duty.innerText(), /职责说明 · 功能开发\s*第 3 版/);
      const href = new URL(await duty.getByRole("link").getAttribute("href"), fixture.base);
      assert.equal(href.pathname, `/p/${projectId}/roles`); assert.equal(href.searchParams.get("role"), roles.dev.id);
      assert.deepEqual(await materials.locator("[data-material=skill]").evaluateAll((items: HTMLElement[]) => items.map(item => item.innerText.replace(/\s+/g, " ").trim())),
        ["evoloop-workflow 业务技能", "frontend-design 项目技能"], "the skills the runtime loads, each with a tile; one not loaded is not listed");
      // 最近读过的文件: only what this conversation's steps say they read (the running round reads one file), with where that comes from.
      const read = materials.locator("[data-material=read-file]");
      assert.deepEqual(await read.evaluateAll((items: HTMLElement[]) => items.map(item => item.innerText.replace(/\s+/g, " ").trim())), ["core-layout-design.md 这段对话里"]);
      assert.equal(await read.locator("[title]").first().getAttribute("title"), "docs/frontend/core-layout-design.md", "the full path is the hint");
      assert.equal(await materials.locator("[data-material] .tone-tile").count(), 4, "every row has its icon tile");
      assert.equal(runtimeReads.length, 1, "seeing it asks the runtime once");
      if (shots) await page.screenshot({ path: `${shots}/library-${width}.png` });
    }
    else assert.equal(runtimeReads.length, 0, `${width}: the runtime is not asked while the right column is closed`);
    if (shots) await page.screenshot({ path: `${shots}/page-${width}.png` });
    assert.deepEqual(errors, []);
    await context.close();
  }

  // While the cards above are still being read, an opened 运行环境与诊断 does not ask the runtime yet; once they are back and the block is in view, it asks once.
  {
    const { page, errors, context, runtimeReads, held } = await open(1440, 900, "ok", 3000);
    const panel = page.locator(".session-panel").filter({ visible: true }).first();
    await panel.locator("[data-agent-diagnostics]").getByRole("button", { name: /运行环境与诊断/ }).first().click();
    const live = panel.locator("section[aria-label=它能用的资料]");
    await live.waitFor();
    assert.ok(held.length > 0, "the reads above are held back");
    await page.waitForTimeout(1500);
    assert.equal(runtimeReads.length, 0, "not asked while the reads above are on the way");
    await Promise.all(held);
    await live.scrollIntoViewIfNeeded();
    await live.locator("[data-material=skill]").first().waitFor();
    assert.equal(runtimeReads.length, 1, "seeing it asks the runtime once");
    assert.deepEqual(errors, []);
    await context.close();
  }

  // An unread runtime is said in words; the duty row still stands.
  {
    const { page, errors, context } = await open(1440, 900, "failed");
    const panel = page.locator(".session-panel").filter({ visible: true }).first();
    await panel.locator("[data-agent-diagnostics]").getByRole("button", { name: /运行环境与诊断/ }).first().click();
    const materials = panel.locator("section[aria-label=它能用的资料]");
    await materials.scrollIntoViewIfNeeded();
    await materials.getByRole("alert").filter({ hasText: /^技能没有读到/ }).waitFor();
    assert.equal(await materials.locator("[data-material=skill]").count(), 0, "no made-up skill rows");
    await materials.locator("[data-material=duty]").waitFor();
    assert.deepEqual(errors, []);
    await context.close();
  }
});
