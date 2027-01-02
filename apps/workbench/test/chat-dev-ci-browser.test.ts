// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// Developing by talking (agent-chat canvas row 4: ChatDev, ChatImages, ChatFigure): under the reply that ends a round, the card of what the round
// changed (files with their lines; a few lines picked become a quote above the box), the pull request it names with its checks (a failed one
// opens on its log), the images it looked at as thumbnails that open in the reading column, the page it published in a frame of its own, and a
// picture pasted into the box that goes up with its progress and is sent with the message as an attachment.
// EVOLOOP_AGENT_SCREENSHOT_DIR saves a screenshot per state and width.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { withTheme } from "@evoloop/contracts/published-pages";
import { timelineAssistant, timelineMessage, timelinePage, timelineTool } from "./session-timeline-fixtures";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_AGENT_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "97000001-0000-4000-8000-000000000001";
const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sessionId = id(2);
const stamp = new Date(Date.now() - 64_000).toISOString();
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "未开放" };
const resources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));
const agent = { key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, aliases: [], title: "前端实现", profile: null, identity: null, kind: "owned",
  roles: [{ id: id(21), title: "前端实现", state: "active", roleClass: "business", templateKey: null, responsibility: "前端实现职责" }],
  membership: "current", membershipReason: "fixture", runtimeState: "ready", busy: false, currentTask: null, latestBusinessRun: null, lastProgressAt: stamp,
  capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "owned-conversation" }, open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
    ordinaryExecution: { state: "available", reasonCode: "fixture", reason: "可以处理。", observedAt: stamp } },
  source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata };

// Three screenshots it took (390 / 768 / 1440 wide) and one it could not keep.
const shotSvg = (width: number, tone: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${Math.round(width * 0.62)}" viewBox="0 0 ${width} ${Math.round(width * 0.62)}">
<rect width="100%" height="100%" fill="#14171d"/><rect x="${width * 0.06}" y="20" width="${width * 0.5}" height="14" rx="4" fill="#3a4150"/><rect x="${width * 0.06}" y="46" width="${width * 0.7}" height="10" rx="4" fill="#2a303b"/>
<rect x="${width * 0.06}" y="${width * 0.62 - 70}" width="${width * 0.88}" height="40" rx="8" fill="none" stroke="${tone}" stroke-width="3"/></svg>`;
const media = [
  { mediaId: id(31), kind: "image", state: "stored", name: "390 宽.png", width: 390, height: 242, byteSize: 41_000, reason: null },
  { mediaId: id(32), kind: "image", state: "stored", name: "768 宽.png", width: 768, height: 476, byteSize: 88_000, reason: null },
  { mediaId: id(33), kind: "image", state: "stored", name: "1440 宽.png", width: 1440, height: 893, byteSize: 172_000, reason: null },
  { mediaId: id(34), kind: "image", state: "skipped", name: "旧截图.png", width: null, height: null, byteSize: null, reason: "原文件已经不在了，没有保存" },
];
const svgOf: Record<string, string> = { [id(31)]: shotSvg(390, "#f5b544"), [id(32)]: shotSvg(768, "#4f8cff"), [id(33)]: shotSvg(1440, "#34c38f") };
const patch = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -208,6 +208,7 @@ export function Composer() {\n   const sheet = usePinnedRequest(session);\n   return (\n-    <div className="flex gap-2">\n+    <div className="flex min-w-0 gap-2">\n+      <Field className="min-w-[12rem] flex-1" />\n       <SendButton disabled={!text} />\n     </div>\n   );\n`;
const diff = { available: true, diff: { projectId, sessionId, turnId: "turn-2", filesChanged: 3, added: 128, removed: 31, truncated: false, complete: true, source: "codex-turn-diff", updatedAt: stamp,
  files: [
    { path: "apps/workbench/src/features/sessions/SessionComposer.tsx", change: "update", added: 41, removed: 12, patch: patch("apps/workbench/src/features/sessions/SessionComposer.tsx"), patchTruncated: false },
    { path: "packages/ui/src/components/composer.tsx", change: "update", added: 63, removed: 19, patch: patch("packages/ui/src/components/composer.tsx"), patchTruncated: false },
    { path: "apps/workbench/test/session-composer.test.ts", change: "add", added: 24, removed: 0, patch: null, patchTruncated: true },
  ] } };
const pull = (pending: boolean) => ({ number: 742, fetchedAt: stamp, stale: false, error: null, snapshot: { number: 742, title: "对话页输入框留出最小宽度", url: "https://example.invalid/pull/742", state: "open",
  headBranch: "fix/composer-min-width", baseBranch: "main", headSha: "abc1234", commitCount: 2, checks: [
    { name: "typecheck", status: "success", detailsUrl: null }, { name: "unit", status: "success", detailsUrl: null }, { name: "docs", status: "success", detailsUrl: null },
    pending ? { name: "browser", status: "pending", detailsUrl: null } : { name: "browser", status: "failure", detailsUrl: null, logTail: ["✖ the composer keeps 12rem at 768 (2.1 s)", "  AssertionError: 180 >= 192", "ℹ fail 1"] },
    { name: "bundle", status: "pending", detailsUrl: null }] } });

test("developing by talking: the round's changes, its pull request, the images it saw, the page it drew, and a pasted picture sent along", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const uploads: Array<Record<string, unknown>> = [];
  const inputs: Array<Record<string, unknown>> = [];
  // The checks end when the test says so: the card reads again by itself every 15 s, and a slow machine takes longer than that to come to it.
  let checksEnded = false, brokenReads = 0;
  let starting = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/pagehost/figure.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      // As the service serves one, so that a scroll that starts on it is heard.
      res.end(withTheme(`<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px sans-serif;background:#16181d;color:#eceef2"><div style="padding:16px"><b style="font-size:22px">95 单</b><div style="display:flex;gap:10px;align-items:flex-end;height:150px;margin-top:12px">${[60, 50, 70, 120, 90, 40, 30].map(h => `<span style="width:28px;height:${h}px;background:#34c3a0;border-radius:3px"></span>`).join("")}</div></div></body>`));
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      const sroot = `${root}/sessions/${sessionId}`;
      let value: unknown = { items: [], nextCursor: null, metadata }, status = 200;
      const body = async () => { let text = ""; for await (const chunk of req) text += String(chunk); return JSON.parse(text) as Record<string, unknown>; };
      if (url.pathname === "/api/session") value = { principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "开发测试项目", createdAt: stamp };
      else if (url.pathname.startsWith(`${sroot}/media/`)) {
        const mediaId = url.pathname.split("/").at(-1)!;
        res.writeHead(200, { "content-type": "image/svg+xml" }); res.end(svgOf[mediaId] ?? shotSvg(400, "#888")); return;
      } else if (url.pathname === `${sroot}/attachments` && req.method === "POST") {
        const upload = await body(); uploads.push(upload);
        await new Promise(done => setTimeout(done, 600));
        // The second picture is refused, with a long reason that has to be read in full.
        if (uploads.length === 2) { res.writeHead(422, { "content-type": "application/json" }); res.end(JSON.stringify({ message: "这张图的格式这台机器读不了：只收 PNG、JPEG、WebP 和 GIF，换一种格式再加一次。" })); return; }
        status = 201; value = { projectId, id: id(40 + uploads.length), sessionId, origin: "upload", kind: "image", state: "stored", name: upload.name, mediaType: "image/png", byteSize: 2000,
          width: 40, height: 40, hasThumbnail: true, reason: null, turnId: null, itemId: null, actorId: "reader", createdAt: stamp };
      } else if (url.pathname === `${sroot}/direct-input-capability`) value = { available: true, mode: "start", expectedTurnId: null, reasonCode: "OK", observedAt: stamp };
      else if (url.pathname === `${sroot}/direct-inputs` && req.method === "POST") {
        const command = await body(); inputs.push(command);
        value = { projectId, sessionId, inputId: command.inputId, operationId: command.operationId, actorId: "reader", mode: "start", source: { kind: "message", id: id(50), processingId: null },
          expectedTurnId: null, actualTurnId: "turn-3", nativeItemId: "n-1", state: "accepted", reason: null, version: 1, createdAt: stamp, updatedAt: stamp };
      } else if (url.pathname === `${sroot}/turns/turn-2/diff`) value = diff;
      else if (url.pathname === `${root}/pull-requests/742`) value = pull(!checksEnded);
      else if (url.pathname === `${root}/pull-requests/741`) { brokenReads++; status = 502; value = { message: "代码托管没响应" }; }
      else if (url.pathname.startsWith(`${root}/pull-requests/`)) { status = 404; value = { message: "没有这条交付" }; }
      else if (url.pathname === `${sroot}/pages/${id(60)}/link` && req.method === "POST") value = { pageId: id(60), path: "/p/x", url: `http://${req.headers.host}/pagehost/figure.html`, expiresAt: new Date(Date.now() + 900_000).toISOString() };
      else if (url.pathname.includes("/operations/")) { status = 404; value = { message: "Not found" }; }
      else if (url.pathname === `${root}/session-work`) value = { items: [agent], nextCursor: null, observationCursor: "1", metadata,
        totals: { current: 1, historical: 0, unclassified: 0 }, attention: { unansweredQuestions: 0, pendingMessages: 0, pendingAcceptance: null, unclassifiedSessions: 0 } };
      else if (/\/session-work\/[^/]+$/.test(url.pathname)) value = { session: starting ? { ...agent, runtimeState: "creating",
        capabilities: { ...agent.capabilities, ordinaryExecution: { state: "blocked", reasonCode: "SESSION_STARTING", reason: "此会话正在启动，就绪后即可发消息。", observedAt: stamp } } } : agent, observationCursor: "1", currentWork: null, assignments: [], roleTasks: [], queue: [], results: [], questions: [], activity: [], resources, metadata };
      else if (/\/session-work\/[^/]+\/timeline$/.test(url.pathname)) value = timelinePage(`owned:${sessionId}`, { title: "前端实现", partial: true,
        entries: [
          timelineMessage("m1", "对话页在窄屏下输入框被挤出去了，看这张。", { turnId: "turn-1", occurredAt: stamp, observedAt: stamp }),
          timelineAssistant("r1", "看到了，我先截三个宽度对一下；上次的 #741 也一起对。", { turnId: "turn-1", occurredAt: stamp, observedAt: stamp, author: { kind: "session", id: sessionId, label: "前端实现" } }),
          { id: "views", kind: "notice", label: "Image view", body: "", state: "completed", turnId: "turn-1", nativeItemId: "views", nativeKind: "imageView",
            author: { kind: "native", id: null, label: "原生" }, origin: null, occurredAt: stamp, observedAt: stamp, freshness: "persisted", truncated: false, media } as never,
          timelineMessage("m2", "768 宽那张右栏还是挤，把输入框的最小宽度也固定下来。", { turnId: "turn-2", occurredAt: stamp, observedAt: stamp }),
          timelineTool("t1", "Command", "npm run test:unit", "completed", { turnId: "turn-2", exitCode: 0, durationMs: 48_000, occurredAt: stamp, observedAt: stamp }),
          { id: "fig", kind: "notice", label: "Page", body: "本周各群下单量", state: "completed", turnId: "turn-2", nativeItemId: "fig", nativeKind: "page",
            author: { kind: "session", id: sessionId, label: "前端实现" }, origin: null, occurredAt: stamp, observedAt: stamp, freshness: "persisted", truncated: false,
            page: { id: id(60), title: "本周各群下单量", height: 220, createdAt: stamp, state: "available", expiresAt: null } } as never,
          timelineAssistant("r2", "**改好了，已经开了拉取请求 #742。** 输入框现在最窄 12 个字宽，发送键不会再被挤出去。", { turnId: "turn-2", occurredAt: stamp, observedAt: stamp, author: { kind: "session", id: sessionId, label: "前端实现" } }),
        ],
        turns: [
          { id: "turn-1", state: "completed", startedAt: stamp, completedAt: stamp, origin: { kind: "message", id: "m1", taskId: null, taskRevisionId: null, initiatingActorId: "reader" } },
          { id: "turn-2", state: "completed", startedAt: stamp, completedAt: stamp, origin: { kind: "message", id: "m2", taskId: null, taskRevisionId: null, initiatingActorId: "reader" },
            diffSummary: { filesChanged: 3, added: 128, removed: 31, truncated: false } },
        ] as never });
      else if (url.pathname.endsWith("/timeline/updates")) value = { cursor: "1", resetRequired: false, entries: [], turns: [], freshness: "live", limitations: [], activeTurnId: null };
      else if (url.pathname.endsWith("/recovery")) { status = 404; value = { message: "无恢复记录" }; }
      else if (url.pathname === `${root}/runtime/runs` || url.pathname === `${root}/runtime/sessions` || url.pathname === `${root}/resident-queues`) value = [];
      else if (url.pathname === `${root}/impacts`) value = [];
      else if (url.pathname === `${root}/runtime`) value = { available: true, error: null, allowedCwds: [], grants: [] };
      else if (url.pathname.startsWith(`${root}/work-management/tasks/`)) { status = 404; value = { message: "未登记" }; }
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

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    uploads.length = 0; inputs.length = 0; checksEnded = false;
    const context = await browser.newContext({ viewport });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    // The pull request reads this page makes, for the message if opening a failed check's log fails (see step 2).
    const prTraffic: Array<{ at: number; line: string }> = [];
    page.on("request", request => { if (request.url().includes("/pull-requests/")) prTraffic.push({ at: Date.now(), line: `sent ${new URL(request.url()).pathname}` }); });
    page.on("response", response => { if (response.url().includes("/pull-requests/")) prTraffic.push({ at: Date.now(), line: `${response.status()} ${new URL(response.url()).pathname}` }); });
    page.on("requestfailed", request => { if (request.url().includes("/pull-requests/")) prTraffic.push({ at: Date.now(), line: `failed ${new URL(request.url()).pathname} ${request.failure()?.errorText ?? ""}` }); });
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `dev-${name}-${viewport.width}.png`) }); };
    await page.goto(`${base}/p/${projectId}/sessions?${new URLSearchParams({ session: `owned:${sessionId}` })}`);
    if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) {
      await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
    }
    await page.getByRole("heading", { name: "前端实现" }).waitFor();
    if (viewport.width < 760) { const talk = page.getByRole("tab", { name: "对话" }); if (await talk.isVisible().catch(() => false)) await talk.click(); }

    // 0. What this read could not reach is said at the top of the conversation, above the earliest entry (item 13), not above the box.
    const limits = page.locator(".workspace-reading-limits");
    await limits.waitFor();
    const order = await page.evaluate(() => {
      const limitsAt = document.querySelector(".workspace-reading-limits")!.getBoundingClientRect().top;
      const firstAt = document.querySelector("[data-workspace-entry]")!.getBoundingClientRect().top;
      return limitsAt < firstAt;
    });
    assert.ok(order, "the reading limits sit above the first entry");
    assert.ok(await limits.evaluate(el => !!el.closest("[role=log]")), "inside the conversation, so it scrolls with it");

    // 1. The round's changes: the head line from the timeline, the files once read, the first one open with its lines.
    const card = page.locator("[data-turn-changes=turn-2]");
    await card.scrollIntoViewIfNeeded();
    await card.getByText("这一轮改了 3 个文件").waitFor();
    await card.locator("[data-turn-file]").first().waitFor();
    assert.equal(await card.locator("[data-turn-file]").count(), 3);
    await card.locator("[data-diff-line=add]").first().waitFor();
    assert.equal(await card.locator("[data-turn-file]").first().getByRole("button").first().getAttribute("aria-expanded"), "true", "the first file is open from the start");
    assert.match(await card.locator("[data-turn-file]").nth(2).innerText(), /\+24/);
    await shot("changes");

    // Two lines picked (a press, then a shift-press) bring 就这几行说一句; it puts them above the box as a quote.
    if (viewport.width >= 760) {
      const numbers = card.locator("[data-diff-number]");
      await numbers.nth(3).click();
      await numbers.nth(4).click({ modifiers: ["Shift"] });
      await card.locator("[data-diff-pick]").getByText(/选中了第 210–211 行/).waitFor();
      await shot("pick");
      await card.locator("[data-diff-say]").click();
      const quote = page.locator("[data-composer-quote]");
      await quote.waitFor();
      assert.match(await quote.innerText(), /SessionComposer\.tsx 第 210–211 行/);
      await quote.getByRole("button", { name: "去掉引用" }).click();
      // 看全部差异 opens the round's changes in the reading column.
      await card.locator("[data-turn-diff-all]").click();
      await page.locator("[data-reader-diff-file]").first().waitFor();
      assert.equal(await page.locator("[data-reader-diff-file]").count(), 2, "the files with a diff are in the column");
      await page.locator("[data-reader-close]").click();
    }

    // Words selected in what it said (not only in the reading column) bring 引用着问它 / 复制; the quote says who said it.
    {
      await page.evaluate(() => {
        const said = [...document.querySelectorAll("[data-workspace-entry] .markdown-body")].find(node => /最窄 12 个字宽/.test(node.textContent ?? ""))!;
        said.scrollIntoView({ block: "center" });
        const walker = document.createTreeWalker(said, NodeFilter.SHOW_TEXT);
        let text: Node | null = walker.nextNode();
        while (text && !/最窄 12 个字宽/.test(text.textContent ?? "")) text = walker.nextNode();
        const at = text!.textContent!.indexOf("最窄 12 个字宽");
        const range = document.createRange(); range.setStart(text!, at); range.setEnd(text!, at + "最窄 12 个字宽".length);
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      });
      const bar = page.locator("[data-reader-selection]");
      await bar.waitFor();
      await page.waitForTimeout(250);
      await shot("quote-in-chat");
      await bar.getByRole("button", { name: "引用着问它" }).click();
      const quote = page.locator("[data-composer-quote]");
      await quote.waitFor();
      // Who said it and the short time only: not the full moment kept for screen readers.
      assert.match(await quote.locator("span.truncate").innerText(), /^引用自 前端实现 · (\d{2}-\d{2} )?\d{1,2}:\d{2}$/);
      assert.match(await quote.innerText(), /最窄 12 个字宽/);
      // The conversation keeps its own mark on the quoted words (the reading column's bar has another, so closing that column leaves this one).
      assert.equal(await page.evaluate(() => { const mark = CSS.highlights.get("said-quote"); return mark ? [...mark].map(range => range.toString()).join("") : ""; }), "最窄 12 个字宽");
      assert.equal(await page.evaluate(() => CSS.highlights.has("reader-quote")), false);
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "消息" || document.activeElement?.tagName === "TEXTAREA", null, { timeout: 2000 });
      await page.waitForTimeout(250);
      await shot("quote-in-box");
      // What goes out carries the same short source line.
      const before = inputs.length;
      await page.keyboard.type("这个宽度够吗");
      await page.keyboard.press("Enter");
      await quote.waitFor({ state: "detached" });
      for (let tries = 0; inputs.length === before && tries < 40; tries++) await page.waitForTimeout(50);
      assert.match(String(inputs.at(-1)!.content), /^> 引用自 前端实现 · (\d{2}-\d{2} )?\d{1,2}:\d{2}\n> 最窄 12 个字宽\n\n这个宽度够吗$/);
      inputs.length = before;
      // A line of your own is 我说的, with no 发出 before its time. Once the send has settled (until then the page follows the end).
      await page.waitForFunction(() => document.querySelector("[data-local-send]")?.getAttribute("data-local-send") === "delivered");
      await page.waitForTimeout(300);
      await page.evaluate(() => {
        const said = [...document.querySelectorAll("[data-workspace-entry] [data-said]")].find(node => /右栏还是挤/.test(node.textContent ?? ""))!;
        said.scrollIntoView({ block: "center" });
        const walker = document.createTreeWalker(said, NodeFilter.SHOW_TEXT);
        let text: Node | null = walker.nextNode();
        while (text && !/右栏还是挤/.test(text.textContent ?? "")) text = walker.nextNode();
        const at = text!.textContent!.indexOf("右栏还是挤");
        const range = document.createRange(); range.setStart(text!, at); range.setEnd(text!, at + "右栏还是挤".length);
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      });
      await bar.waitFor();
      await bar.getByRole("button", { name: "引用着问它" }).click();
      await quote.waitFor();
      assert.match(await quote.locator("span.truncate").innerText(), /^引用自 我说的 · (\d{2}-\d{2} )?\d{1,2}:\d{2}$/);
      await page.waitForTimeout(250);
      await shot("quote-mine");
      await quote.getByRole("button", { name: "去掉引用" }).click();
      await quote.waitFor({ state: "detached" });
      // Selecting a button's words (not what was said) brings no bar.
      await page.evaluate(() => {
        const control = document.querySelector("[data-pr-card] button")!;
        const range = document.createRange(); range.selectNodeContents(control);
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      });
      await page.waitForTimeout(100);
      assert.equal(await bar.count(), 0, "no bar on the controls around what was said");
      await page.evaluate(() => window.getSelection()!.removeAllRanges());
    }

    // 2. The pull request it names: checks as dots, the verdict, and they update by themselves; a failed check opens on its log's tail.
    const pr = page.locator("[data-pr-card='742']");
    await pr.scrollIntoViewIfNeeded();
    await pr.getByText("#742 对话页输入框留出最小宽度").waitFor();
    assert.match(await pr.locator("[data-pr-verdict]").innerText(), /检查 3 \/ 5 · browser 等 2 项在跑/);
    await shot("pr");
    // At 390 the checks go to a second line: the title keeps a whole line of its own (review #763 item 6).
    const title = pr.getByText("#742 对话页输入框留出最小宽度");
    const titleBox = await title.boundingBox(), cardBox = await pr.boundingBox();
    assert.ok(titleBox && cardBox && titleBox.width > cardBox.width * 0.6, `the title has room: ${titleBox?.width} of ${cardBox?.width}`);
    // A pull request that could not be read says so and offers to read it again (ChatError).
    const broken = page.locator("[data-pr-error='741']");
    await broken.getByText(/拉取请求 #741 读不到/).waitFor();
    const before = brokenReads;
    await broken.getByRole("button", { name: "重试" }).click();
    for (let tries = 0; tries < 60 && brokenReads <= before; tries++) await page.waitForTimeout(50);
    await broken.getByRole("button", { name: "重试" }).waitFor();
    assert.ok(brokenReads > before, "重试 reads it again");
    await pr.getByRole("button", { name: /#742/ }).click();
    checksEnded = true;
    await pr.getByRole("button", { name: "现在读一次" }).click();
    await page.waitForFunction(() => /1 项没过/.test(document.querySelector("[data-pr-verdict]")?.textContent ?? ""));
    // This step failed once in CI (#763, the log never showed; a rerun passed) and the cause is not known. Each stage is waited for on its own
    // and a failure reports the card and the pull request reads around the click, so a repeat shows whether the check did not open, opened
    // without its log, or was redrawn by a read that came back.
    const clickedAt = Date.now();
    await pr.locator("[data-pr-check=failure]").click();
    const explain = async (what: string) => {
      const card = await pr.evaluate(node => node.outerHTML).catch(cause => `(card not readable: ${String(cause)})`);
      const reads = prTraffic.slice(-12).map(entry => `  ${entry.at - clickedAt} ms  ${entry.line}`).join("\n");
      return `${viewport.width}: ${what}\npull request reads, ms from the click:\n${reads}\ncard at the time:\n${card}`;
    };
    try { await pr.locator("[data-pr-check=failure][aria-expanded=true]").waitFor(); }
    catch (cause) { throw new Error(await explain("the failed check did not open after the click"), { cause }); }
    try { await pr.locator("[data-pr-log]").getByText("AssertionError: 180 >= 192").waitFor(); }
    catch (cause) { throw new Error(await explain("the failed check opened but its log did not show"), { cause }); }
    await shot("pr-failed");

    // 3. The images it looked at: three thumbnails and the one it could not keep, with why; a press opens it in the column, ←/→ move.
    const thumbs = page.locator("[data-image-views] [data-media-thumb]");
    await thumbs.first().scrollIntoViewIfNeeded();
    assert.equal(await thumbs.count(), 3);
    await page.locator("[data-media-skipped]").getByText("原文件已经不在了").waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll("[data-image-views] [data-media-thumb] img")].every(img => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0));
    await shot("images");
    await thumbs.nth(1).click();
    await page.locator("[data-image-original]").waitFor();
    assert.equal(await page.locator("[data-image-name]").innerText(), "768 宽.png");
    // ←/→ work straight after the thumbnail was pressed, with nothing else clicked first (review #763 item 1).
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector("[data-image-name]")?.textContent === "1440 宽.png");
    await page.waitForTimeout(450); await shot("image-reader");
    if (viewport.width >= 760) await page.locator("[data-reader-close]").click(); else await page.locator("[data-reader-back]").click();

    // 4. The page it published: in a frame of its own, at its own height (at most 560).
    const figure = page.locator(`[data-page-card='${id(60)}']`);
    await figure.scrollIntoViewIfNeeded();
    const frame = figure.locator("iframe[data-page-frame]");
    await frame.waitFor();
    assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
    await page.frameLocator(`[data-page-card='${id(60)}'] iframe`).getByText("95 单").waitFor();
    await shot("figure");

    // 4b. 你能对它做什么: a row that can be done now is a way in (item 10). 写一句 puts the caret in the box; 关闭… opens the confirmation.
    if (viewport.width >= 760) {
      const card = page.locator("[data-actions-card]");
      await card.scrollIntoViewIfNeeded();
      await card.locator("[data-action-row=send]").click();
      await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
      assert.ok(!/在右上角/.test(await card.innerText()), "no pointer to the menu: the row is the way in");
      await shot("actions");
      await card.locator("[data-action-row=close]").click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
    } else {
      // On a phone, reading down the conversation folds the two tiles with the 现在 card (item 1), and the conversation gets their room.
      const log = page.getByRole("log");
      // The page scrolls as one on a phone: what counts is how much of the conversation is on the screen.
      const seen = () => log.evaluate((el: HTMLElement) => { const box = el.getBoundingClientRect(); return Math.min(box.bottom, innerHeight) - Math.max(box.top, 0); });
      const before = await seen();
      await log.hover();
      await page.mouse.wheel(0, -400); await page.waitForTimeout(200);
      await page.mouse.wheel(0, 200); await page.waitForTimeout(500);
      await page.locator("[data-phone-tiles-fold=folded]").waitFor({ state: "attached" });
      const after = await seen();
      assert.ok(after > before + 20, `more of the conversation is on the screen when the tiles fold (${Math.round(before)} → ${Math.round(after)})`);
      assert.ok(await page.locator("[data-phone-tiles-fold]").evaluate(el => el.getBoundingClientRect().height <= 12), "the tiles take no room once folded");
      await shot("phone-folded");
    }

    // 5. A picture pasted into the box: a chip at once with its progress, then ready; sent, it goes as an attachment of a direct input.
    const box = page.getByRole("combobox", { name: "消息" });
    await box.focus();
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas"); canvas.width = 40; canvas.height = 40;
      const draw = canvas.getContext("2d")!; draw.fillStyle = "#4f8cff"; draw.fillRect(0, 0, 40, 40);
      const blob: Blob = await new Promise(done => canvas.toBlob(value => done(value!), "image/png"));
      const data = new DataTransfer(); data.items.add(new File([blob], "image.png", { type: "image/png" }));
      document.querySelector("textarea")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const chip = page.locator("[data-upload-chips] li").first();
    await chip.waitFor();
    assert.match(await chip.innerText(), /截图 .*\.png/);
    await page.locator("[data-upload=uploading]").waitFor();
    await page.waitForTimeout(250); await shot("uploading");
    await page.locator("[data-upload=ready]").waitFor();
    assert.equal(await page.locator("[data-upload-way]").count(), 0, "idle and able to take pictures: 发送 sends them, nothing to explain");
    await box.fill("这是现在的样子");
    await box.press("Enter");
    await page.locator("[data-send-uploads] img").waitFor();
    await page.waitForFunction(() => document.querySelector("[data-local-send]")?.getAttribute("data-local-send") === "delivered");
    assert.equal(uploads.length, 1);
    assert.equal(inputs.length, 1);
    assert.deepEqual(inputs[0]!.attachmentIds, [id(41)], "the picture goes with the message");
    assert.equal(await page.locator("[data-upload-chips]").count(), 0, "the chips go once the message took them");
    await shot("sent-picture");

    // 6. A picture the server refuses: the chip says why, in full, at reading size; 重传 and 去掉 stay.
    await box.focus();
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas"); canvas.width = 40; canvas.height = 40;
      canvas.getContext("2d")!.fillRect(0, 0, 40, 40);
      const blob: Blob = await new Promise(done => canvas.toBlob(value => done(value!), "image/png"));
      const data = new DataTransfer(); data.items.add(new File([blob], "image.png", { type: "image/png" }));
      document.querySelector("textarea")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const failed = page.locator("[data-upload=failed]");
    await failed.waitFor();
    const reason = failed.getByRole("alert");
    assert.match(await reason.innerText(), /换一种格式再加一次。$/, "the whole reason is there");
    assert.ok(await reason.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && Number.parseFloat(getComputedStyle(node).fontSize) >= 13), "not cut off, not caption size");
    await failed.getByRole("button", { name: /^重传/ }).waitFor();
    {
      // The chips sit inside the box (ChatImages); the whole box, its send key included, stays on screen above anything fixed below it.
      await page.waitForTimeout(400);
      const geometry = await page.evaluate(() => {
        const box = document.querySelector("[data-composer-inside]")!.parentElement!.getBoundingClientRect();
        const below = [...document.querySelectorAll("nav, footer, [role=tablist]")].map(node => node.getBoundingClientRect()).filter(rect => rect.top >= box.top && rect.height > 0);
        return { bottom: box.bottom, limit: Math.min(innerHeight, ...below.map(rect => rect.top)) };
      });
      assert.ok(geometry.bottom <= geometry.limit, `the box ends above what is below it: ${JSON.stringify(geometry)}`);
      assert.ok(await failed.evaluate(node => !!node.closest("[data-composer-inside]")), "the chips are inside the box");
    }
    await shot("upload-failed");
    await failed.getByRole("button", { name: /^去掉/ }).click();
    await failed.waitFor({ state: "detached" });

    // 7. While it is starting, the mark by the box says so in words (not the service's sentence), and what happens to a message.
    if (viewport.width >= 760) {
      starting = true;
      await page.reload();
      if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) {
        await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
      }
      const mark = page.locator("[data-reach-state]");
      await mark.waitFor();
      assert.equal((await mark.innerText()).trim(), "它在启动 · 好了就处理");
      assert.ok(!/此会话/.test(await page.locator("main").innerText()), "the service's sentence is not on the page");
      await shot("starting");
      starting = false;
    }

    assert.deepEqual(errors, []);
    await context.close();
  }
});
