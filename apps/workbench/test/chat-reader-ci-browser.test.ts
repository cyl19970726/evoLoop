// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// The reading column beside the conversation (agent-chat canvas row 6, ChatReader / ReaderStates): a document a reply links to is a card that opens it
// beside the conversation; the info rail and (below 1600) the left sidebar fold while it reads; the line between them is dragged, moved by the keyboard
// and snaps at either end; 对话 / 并排 / 阅读 say the same; selected words go above the composer with 引用着问它; a reply's page and a step's whole
// output open as tabs; 它给过你的东西 lists what it gave; below 1100 the column covers the conversation and 对话 brings it back.
// EVOLOOP_AGENT_SCREENSHOT_DIR saves a screenshot per state and width.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { timelineAssistant, timelineMessage, timelinePage, timelineTool } from "./session-timeline-fixtures";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_AGENT_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "98000001-0000-4000-8000-000000000001";
const id = (n: number) => `98000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sessionId = id(2);
const documentId = id(40);
const revisionId = id(41);
const stamp = new Date(Date.now() - 64_000).toISOString();
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "未开放" };
const resources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));
const agent = { key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, aliases: [], title: "群助手 · Chell", profile: null, identity: null, kind: "owned",
  roles: [{ id: id(21), title: "群助手", state: "active", roleClass: "business", templateKey: null, responsibility: "守着 Chell 群" }],
  membership: "current", membershipReason: "fixture", runtimeState: "ready", busy: false, currentTask: null, latestBusinessRun: null, lastProgressAt: stamp,
  capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "owned-conversation" }, open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
    ordinaryExecution: { state: "unverified", reasonCode: "fixture", reason: "执行前仍须核验。", observedAt: stamp } },
  source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata };

const rules = ["# Chell 群下单规则", "", "群助手给 Chell 群下单时照这份办。上次改动：把一次的上限从 3 单提到 5 单。", "", "## 什么时候可以直接准备", "",
  "- 对象是群里已登记过的账号；新账号先问。", "- 一次不超过 5 单，总额不超过 1,000。", "", "## 价目", "", "| 套餐 | 价 | 周期 |", "|---|---|---|", "| 基础 | 150 | 30 天 |", "| 标准 | 200 | 30 天 |", "",
  "## 撤单和退款", "", "提交后 10 分钟内可以撤；超过 10 分钟要走退款，退款要你点头。", ""].join("\n");
const revision = { projectId, documentId, id: revisionId, body: rules, format: "markdown", mediaType: "text/markdown", originalName: "rules.md", payloadRef: null, entrypoint: null,
  assetsManifest: [], contentHash: "x", author: "群助手 · Chell", createdAt: stamp, previousRevisionId: null, reason: "", revisionNumber: 3 };
const documentDetail = { document: { id: documentId, projectId, title: "Chell 群下单规则", kind: "process", status: "active", version: 3, currentRevisionId: revisionId, adoptedRevisionId: null,
  createdAt: stamp, updatedAt: stamp }, current: revision, adopted: null };
const page = "<title>12-15 对账页</title><h1>550</h1><p>今日下单 3 单，都对上了。<a href=\"https://example.com/\">明细</a></p>";
const reply = `规则在这份文档里：[Chell 群下单规则](/p/${projectId}/documents/${documentId})。今天的对账页也一起给你：\n\n\`\`\`html\n${page}\n\`\`\`\n\n撤单那条在第三节，选中要改的那句，点“引用着问它”。`;
const longOutput = Array.from({ length: 60 }, (_, index) => `ok ${index + 1} - case ${index + 1}`).join("\n");
const turn = "turn-1";
const entries: WorkspaceEntry[] = [
  timelineMessage("m1", "下单规则现在是怎么写的？我想改一下撤单那条。", { turnId: turn, occurredAt: stamp }),
  timelineTool("run-1", "Command", "npm run test:unit", "completed", { turnId: turn, preview: "npm run test:unit", durationMs: 4000, exitCode: 0, occurredAt: stamp } as never),
  timelineAssistant("reply-1", reply, { turnId: turn, occurredAt: stamp }),
];

test("reader: cards open beside the conversation, both rails fold, the line drags and snaps, quotes reach the composer, narrow windows cover", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      let value: unknown = { items: [], nextCursor: null, metadata }, status = 200;
      const item = /\/timeline\/items\/([^/]+)$/.exec(url.pathname)?.[1];
      if (url.pathname === "/api/session") value = { principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "阅读测试项目", createdAt: stamp };
      else if (url.pathname === `${root}/documents/${documentId}`) value = documentDetail;
      else if (item === "run-1") value = { ...entries[1], detail: { input: "npm run test:unit", output: longOutput, error: null, resources: [] } };
      else if (url.pathname.endsWith("/direct-input-capability")) value = { available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_STEER_DISABLED", observedAt: stamp };
      else if (url.pathname === `${root}/session-work`) value = { items: [agent], nextCursor: null, observationCursor: "1", metadata,
        totals: { current: 1, historical: 0, unclassified: 0 }, attention: { unansweredQuestions: 0, pendingMessages: 0, pendingAcceptance: null, unclassifiedSessions: 0 } };
      else if (/\/session-work\/[^/]+$/.test(url.pathname)) value = { session: agent, observationCursor: "1", currentWork: null, assignments: [], roleTasks: [], queue: [], results: [], questions: [], activity: [],
        resources: { ...resources }, metadata };
      else if (/\/session-work\/[^/]+\/timeline$/.test(url.pathname)) value = timelinePage(`owned:${sessionId}`, { title: "群助手 · Chell", entries,
        turns: [{ id: turn, state: "completed", startedAt: stamp, completedAt: stamp, origin: { kind: "message", id: "m1", taskId: null, taskRevisionId: null, initiatingActorId: "reader" } } as never],
        liveTurns: [], activeTurnId: null });
      else if (url.pathname.endsWith("/timeline/updates")) value = { cursor: "1", resetRequired: false, entries: [], turns: [], freshness: "live", limitations: [], activeTurnId: null };
      else if (url.pathname.endsWith("/recovery")) { status = 404; value = { message: "无恢复记录" }; }
      else if (url.pathname === `${root}/runtime/runs` || url.pathname === `${root}/runtime/sessions` || url.pathname === `${root}/resident-queues`) value = [];
      else if (url.pathname === `${root}/runtime`) value = { available: true, error: null, allowedCwds: [], grants: [] };
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
    }
    try {
      const file = /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname;
      const content = await readFile(join(dist, file));
      res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" });
      res.end(content);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) });
  t.after(() => browser.close());

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1100, height: 800 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${base}/p/${projectId}/sessions?${new URLSearchParams({ session: `owned:${sessionId}` })}`);
    if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) {
      await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
    }
    await page.getByRole("heading", { name: "群助手 · Chell" }).waitFor();
    if (viewport.width < 760) await page.getByRole("tab", { name: "对话" }).click();
    const shot = async (name: string) => { if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: join(shots, `reader-${name}-${viewport.width}.png`) }); } };
    const width = (selector: string) => page.locator(selector).first().evaluate((el: HTMLElement) => Math.round(el.getBoundingClientRect().width));
    // In the same place for 300 ms and 10 frames: longer than the page waits before it scrolls by itself. Found again on every frame, as it can be drawn anew.
    const stayedPut = (selector: string) => page.waitForFunction((selector: string) => {
      const kept = window as unknown as { put?: { selector: string; top: number; since: number; frames: number } | undefined };
      const top = document.querySelector(selector)?.getBoundingClientRect().top;
      if (top === undefined) { kept.put = undefined; return false; }
      if (kept.put?.selector !== selector || kept.put.top !== top) kept.put = { selector, top, since: performance.now(), frames: 0 };
      if (++kept.put.frames <= 10 || performance.now() - kept.put.since <= 300) return false;
      kept.put = undefined;
      return true;
    }, selector, { timeout: 10000 });

    // 1. Closed: the conversation as it was; the reply's document is a card that says 在旁边打开, its page says 在旁边打开 instead of 放大.
    const card = page.locator(`[data-given-card='${documentId}']`);
    await card.waitFor();
    await card.getByText("实例里的文档 · 第 3 版", { exact: true }).waitFor({ timeout: 10000 });
    assert.match(await card.innerText(), /Chell 群下单规则[\s\S]*实例里的文档 · 第 3 版[\s\S]*在旁边打开/);
    assert.equal(await page.locator("[data-reader-column]").count(), 0, "nothing opens by itself");
    await page.locator("[data-html-page] [data-page-open]").waitFor();   // the reply's page is a card where a reply has one
    assert.equal(await page.locator("[data-html-page] iframe").count(), 0, "the reply's page is shown only in the reading column");
    // The page's card and the document's card carry their icon on the same rounded block, tinted with the icon's colour as drawn,
    // so it stays seen on the hovered card's grey.
    const block = (card: string) => page.evaluate((card: string) => {
      const style = getComputedStyle(document.querySelector(card)!.querySelector("span")!);
      return `${style.backgroundColor} ${style.borderTopLeftRadius} ${style.width}`;
    }, card);
    assert.equal(await block("[data-html-page] button"), await block("[data-given-card]"), "the same icon block on both cards");
    await page.locator("[data-html-page] button").hover();
    await page.waitForTimeout(300);
    const hovered = await page.evaluate(() => { const card = document.querySelector("[data-html-page] button")!; return [getComputedStyle(card).backgroundColor, getComputedStyle(card.querySelector("span")!).backgroundColor]; });
    assert.notEqual(hovered[0], hovered[1], `the icon block stands apart from the hovered card (${hovered.join(" / ")})`);
    await page.mouse.move(1, 1);
    await page.waitForTimeout(300);
    await shot("closed");

    // 2. The card opens the document beside the conversation and says it is open there.
    await card.click();
    const column = page.locator("[data-reader-column]");
    await column.waitFor();
    await page.locator("[data-reader-document] .markdown-body").waitFor();
    assert.match(await page.locator("[data-reader-document]").innerText(), /撤单和退款/);
    assert.match(await page.locator("[data-reader-subhead]").first().innerText(), /实例里的文档[\s\S]*第 3 版/);
    assert.equal(await page.locator("[role=tab][data-reader-tab='document']").getAttribute("aria-selected"), "true");
    assert.match(await card.innerText(), /在右边开着/);
    if (viewport.width >= 1100) {
      await page.waitForTimeout(400);   // the column widens over 220ms
      // The info rail folds to its strip and, below 1600, the left sidebar to its icons.
      assert.equal(await page.locator("aside[aria-label='右栏']").count(), 0, "the info rail is folded");
      assert.ok(await page.locator("[data-reader-strip]").isVisible(), "its strip stays");
      assert.equal(await page.locator("[data-shell='frame']").getAttribute("data-rail"), "hidden", "the sidebar folds while reading below 1600");
      assert.ok(await width("[data-reader-chat]") >= 420, "the conversation keeps 420");
      assert.ok(await width("[data-reader-column]") >= 360, "the column keeps 360");
      assert.equal(await page.locator("[data-reader-way='split']").getAttribute("aria-checked"), "true");
    } else {
      // Below 1100 the column covers the conversation, with 对话 to go back.
      const box = await column.boundingBox();
      assert.ok(box && box.width >= viewport.width - 80, "the column covers the conversation");
      assert.ok(await page.locator("[data-reader-back]").isVisible());
    }
    // A table is drawn as the chat drawings draw it: the text's full width in one rounded frame, a smaller and quieter head row,
    // lines across between rows and none between columns.
    const table = await page.evaluate(() => {
      const table = document.querySelector<HTMLElement>("[data-reader-document] table")!;
      const article = table.closest<HTMLElement>(".markdown-body")!;
      const [th, td] = [table.querySelector("th")!, table.querySelector("tbody td")!].map(cell => getComputedStyle(cell));
      return { width: table.getBoundingClientRect().width, text: article.getBoundingClientRect().width, radius: parseFloat(getComputedStyle(table).borderTopLeftRadius),
        head: parseFloat(th!.fontSize), cell: parseFloat(td!.fontSize), headColour: th!.color, cellColour: td!.color,
        sides: [th!.borderLeftWidth, th!.borderRightWidth, td!.borderLeftWidth, td!.borderRightWidth], across: td!.borderTopWidth };
    });
    assert.ok(Math.abs(table.width - table.text) <= 1, `the table takes the text's width (${table.width} of ${table.text})`);
    assert.ok(table.radius >= 8, `the frame is rounded (${table.radius}px)`);
    assert.ok(table.head < table.cell && table.headColour !== table.cellColour, `the head row is smaller and quieter (${table.head}px ${table.headColour} / ${table.cell}px ${table.cellColour})`);
    assert.deepEqual(table.sides, ["0px", "0px", "0px", "0px"], "no line between columns");
    assert.equal(table.across, "1px", "a line across between rows");
    await shot("document");

    // 3. Selected words bring 引用着问它, which puts them above the composer.
    await page.evaluate(() => {
      const paragraph = [...document.querySelectorAll("[data-reader-document] p")].find(p => p.textContent?.includes("提交后"))!;
      const range = document.createRange(); range.selectNodeContents(paragraph);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    });
    const bar = page.locator("[data-reader-selection]");
    await bar.waitFor();
    await shot("selection");
    // From the keyboard: Tab goes to the bar (drawn away from the words), and the words stay selected.
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest("[data-reader-selection]")), true, "Tab goes to the bar");
    assert.equal(await bar.count(), 1, "the bar stays while it has the focus");
    assert.match(await page.evaluate(() => window.getSelection()?.toString() ?? ""), /提交后/);
    await bar.getByRole("button", { name: "引用着问它" }).click();
    const quote = page.locator("[data-composer-quote]");
    await quote.waitFor();
    assert.match(await quote.innerText(), /引用自 Chell 群下单规则 · 撤单和退款[\s\S]*提交后 10 分钟内可以撤/);
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => `${document.activeElement?.tagName}`), "TEXTAREA", await page.evaluate(() => `the box takes the caret: ${document.activeElement?.outerHTML.slice(0, 200)}`));
    // The quoted words stay marked in the text until the quote is sent or taken off (where the column stays beside the conversation).
    const marked = () => page.evaluate(() => { const mark = CSS.highlights.get("reader-quote"); return mark ? [...mark].map(range => range.toString()).join("") : ""; });
    if (viewport.width >= 1100) assert.match(await marked(), /提交后 10 分钟内可以撤/, `the quoted words stay marked at ${viewport.width}`);
    await shot("quote");
    if (viewport.width < 1100) {
      // The quote took the reader back to the conversation; the column is closed but its tab is kept.
      assert.equal(await column.count(), 0);
      await page.getByRole("button", { name: "去掉引用" }).click();
      assert.equal(await quote.count(), 0);
      assert.equal(await marked(), "", "taking the quote off takes the mark off");
      await card.click();
      await column.waitFor();
      await page.locator("[data-reader-back]").click();
      assert.equal(await column.count(), 0, "对话 brings the conversation back");
      assert.deepEqual(errors, []);
      await context.close();
      continue;
    }
    await page.getByRole("button", { name: "去掉引用" }).click();
    assert.equal(await marked(), "", "taking the quote off takes the mark off");

    // 4. The reply's page opens as a second tab, shown as the page; 源码 shows its lines.
    // Scrolling the conversation folds the 现在 card, which moves the reply: let it settle before pressing.
    await page.locator("[data-html-page] [data-page-open]").scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await page.locator("[data-html-page] [data-page-open]").click();
    await page.locator("[data-reader-page]").waitFor();
    assert.equal(await page.locator("[role=tab][data-reader-tab]").count(), 2);
    assert.equal(await page.locator("[data-reader-page]").getAttribute("sandbox"), "allow-popups allow-popups-to-escape-sandbox", "no scripts, no forms; links open outside");
    assert.ok(await page.locator("[data-html-page] [data-page-showing]").isVisible(), "the reply's page says it is open on the right");
    await shot("page");
    await page.locator("[data-reader-view='source']").click();
    assert.ok(await page.locator("[data-numbered]").isVisible());
    await page.locator("[data-reader-view='page']").click();

    // 5. The line: the keyboard moves it 16px; dragged past the column's narrowest it snaps closed; 并排 brings it back at the kept width.
    const line = page.getByRole("separator", { name: "对话和阅读的分隔线" });
    // The separator reports the target width before the CSS width transition finishes.
    const waitForSettledWidth = () => page.waitForFunction(() => {
      const reader = document.querySelector<HTMLElement>("[data-reader-column]");
      const separator = document.querySelector("[data-reader-line]");
      return reader && separator
        && Math.round(reader.getBoundingClientRect().width) === Number(separator.getAttribute("aria-valuenow"))
        && !reader.getAnimations().some(animation => animation instanceof CSSTransition
          && animation.transitionProperty === "width" && animation.playState !== "finished");
    }, undefined, { timeout: 10000 });
    await line.focus();
    await waitForSettledWidth();
    const before = await width("[data-reader-column]");
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(350);
    await waitForSettledWidth();
    assert.equal(await width("[data-reader-column]"), before + 16, "← widens the column by 16");
    const lineBox = (await line.boundingBox())!;
    await page.mouse.move(lineBox.x + 4, lineBox.y + lineBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(lineBox.x - 40, lineBox.y + lineBox.height / 2, { steps: 4 });
    assert.match(await page.locator("[data-reader-line-size]").innerText(), /对话 \d+ · 阅读 \d+/);
    await shot("drag");
    await page.mouse.move(viewport.width - 120, lineBox.y + lineBox.height / 2, { steps: 6 });
    assert.match(await page.locator("[data-reader-line-size]").innerText(), /只看对话/);
    await page.mouse.up();
    await page.waitForTimeout(350);
    assert.equal(await column.count(), 0, "dragged past the end, it is the conversation alone");
    assert.equal(await page.locator("[data-shell='frame']").getAttribute("data-rail"), "shown", "the sidebar comes back");
    assert.ok(await page.locator("aside[aria-label='右栏']").isVisible(), "the info rail comes back");
    await page.locator("[data-reader-way='split']").click();
    await column.waitFor();
    await page.waitForTimeout(350);
    assert.equal(await page.locator("[role=tab][data-reader-tab]").count(), 2, "its tabs are kept");

    // 6. 阅读 gives the whole row to the column; Esc returns to 并排.
    await page.locator("[data-reader-way='read']").click();
    await page.waitForTimeout(350);
    assert.ok(await page.locator("[data-reader-talk]").isVisible(), "对它说… stays at the foot");
    assert.ok(await width("[data-reader-column]") > viewport.width - 400);
    await shot("read");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(350);
    assert.equal(await page.locator("[data-reader-way='split']").getAttribute("aria-checked"), "true", "Esc goes back to 并排");

    // 7. The rail's strip floats the rail out over the column; Esc puts it away.
    await page.locator("[data-rail-mark='hands']").click();
    const floating = page.locator("[data-panel-floating]");
    await floating.waitFor();
    await shot("rail");
    await page.keyboard.press("Escape");
    await floating.waitFor({ state: "detached" });

    // 8. A step's whole output opens as a tab with every line numbered.
    // The list scrolls by itself 220 ms after it opens, and again as the detail arrives and grows. A press that begins on a button and ends after such
    // a scroll lands on nothing, and Playwright checks only where it began: the last two clicks wait for their target to have stayed put.
    await page.getByText("展开步骤").first().click();
    await page.getByText("收起步骤").first().waitFor();
    await stayedPut("[data-workspace-entry='run-1'] [role=button]");
    await page.locator("[data-workspace-entry='run-1'] [role=button]").first().click();
    await stayedPut("[data-detail-reader]");
    await page.locator("[data-detail-reader]").click();
    await page.locator("[data-reader-tab='output'][aria-selected=true]").waitFor();
    assert.match(await page.locator("[data-reader-subhead]").first().innerText(), /60 行/);
    await shot("output");

    // 9. With every tab closed the column lists what it gave, newest first.
    for (let left = 3; left > 0; left--) await page.locator("[role=tab][data-reader-tab]").first().locator("xpath=..").getByRole("button", { name: /^关闭 / }).click();
    const given = page.locator("[data-reader-given]");
    await given.waitFor();
    assert.ok(await given.locator("[data-given]").count() >= 2, "the document and the page are listed");
    await shot("given");
    await page.locator("[data-reader-close]").click();
    assert.equal(await column.count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }
});
