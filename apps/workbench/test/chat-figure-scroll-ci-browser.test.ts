// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// A scroll that starts on a published page's frame: the frame takes the wheel and the touch, so the conversation must be told it was the reader.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { pageHeaders, withTheme } from "@evoloop/contracts/published-pages";
import { timelineAssistant, timelinePage, timelineTool } from "./session-timeline-fixtures";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "97100000-0000-4000-8000-000000000001";
const id = (n: number) => `97100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sessionId = id(2), pageId = id(60);
const stamp = new Date(Date.now() - 64_000).toISOString();
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "未开放" };
const agent = { key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, aliases: [], title: "前端实现", profile: null, identity: null, kind: "owned",
  roles: [{ id: id(21), title: "前端实现", state: "active", roleClass: "business", templateKey: null, responsibility: "前端实现职责" }],
  membership: "current", membershipReason: "fixture", runtimeState: "ready", busy: false, currentTask: null, latestBusinessRun: null, lastProgressAt: stamp,
  capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "owned-conversation" }, open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
    ordinaryExecution: { state: "available", reasonCode: "fixture", reason: "可以处理。", observedAt: stamp } },
  source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata };

const figureHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;font:14px sans-serif">
<button onclick="this.textContent='点过了'" style="margin:12px;height:32px">点我</button><div style="margin:0 12px;height:120px;background:#246;color:#fff">95 单</div></body></html>`;
const figure = { id: "fig", kind: "notice", label: "Page", body: "本周下单量", state: "completed", turnId: "turn-1", nativeItemId: "fig", nativeKind: "page",
  author: { kind: "session", id: sessionId, label: "前端实现" }, origin: null, occurredAt: stamp, observedAt: stamp, freshness: "persisted", truncated: false,
  page: { id: pageId, title: "本周下单量", height: 220, createdAt: stamp, state: "available", expiresAt: null } } as never;
const said = (n: number) => timelineAssistant(`r${n}`, `第 ${n} 段：对过一遍了，这里再说几句，让这一段有两三行那么高，好让整个对话能上下滚。`, { turnId: "turn-1", author: { kind: "session", id: sessionId, label: "前端实现" } });
const lines = (from: number, count: number) => Array.from({ length: count }, (_, n) => said(from + n));
/** `end`: the figure a little above the latest words. `top`: at the start of what was read, with an earlier part to read. */
const scenes = {
  end: { entries: [...lines(1, 24), figure, timelineTool("t1", "Command", "npm run test:unit", "completed", { exitCode: 0 }), timelineTool("t2", "Command", "npm run build", "completed", { exitCode: 0 }), ...lines(25, 2)], nextCursor: null as string | null },
  top: { entries: [said(100), figure, ...lines(101, 24)], nextCursor: "older" as string | null },
};

test("a scroll that starts on a page it drew is the reader's scroll", { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench" }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  let scene: keyof typeof scenes = "end", older = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === "/pagehost/figure.html") { res.writeHead(200, pageHeaders("*")); res.end(withTheme(figureHtml)); return; }
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`, sroot = `${root}/sessions/${sessionId}`;
      let value: unknown = { items: [], nextCursor: null, metadata }, status = 200;
      if (url.pathname === "/api/session") value = { principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "开发测试项目", createdAt: stamp };
      else if (url.pathname === `${sroot}/pages/${pageId}/link`) value = { pageId, path: "/p/x", url: `http://${req.headers.host}/pagehost/figure.html`, expiresAt: new Date(Date.now() + 900_000).toISOString() };
      else if (url.pathname === `${root}/session-work`) value = { items: [agent], nextCursor: null, observationCursor: "1", metadata,
        totals: { current: 1, historical: 0, unclassified: 0 }, attention: { unansweredQuestions: 0, pendingMessages: 0, pendingAcceptance: null, unclassifiedSessions: 0 } };
      else if (/\/session-work\/[^/]+$/.test(url.pathname)) value = { session: agent, children: [], metadata };
      else if (/\/session-work\/[^/]+\/timeline$/.test(url.pathname)) {
        const earlier = url.searchParams.has("cursor") || url.searchParams.has("messagesCursor");
        if (earlier) older++;
        value = timelinePage(`owned:${sessionId}`, { title: "前端实现", entries: earlier ? lines(60, 6) : scenes[scene].entries, nextCursor: earlier ? null : scenes[scene].nextCursor,
          turns: [{ id: "turn-1", state: "completed", startedAt: stamp, completedAt: stamp, origin: null }] });
      }
      else if (url.pathname.endsWith("/timeline/updates")) value = { cursor: "1", resetRequired: false, entries: [], turns: [], freshness: "live", limitations: [], activeTurnId: null };
      else if (url.pathname.endsWith("/recovery")) { status = 404; value = { message: "无恢复记录" }; }
      else if (url.pathname === `${root}/runtime/runs` || url.pathname === `${root}/runtime/sessions` || url.pathname === `${root}/resident-queues` || url.pathname === `${root}/impacts`) value = [];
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

  const open = async (which: keyof typeof scenes, viewport: { width: number; height: number }, touch = false) => {
    scene = which; older = 0;
    const context = await browser.newContext({ viewport, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`${base}/p/${projectId}/sessions?${new URLSearchParams({ session: `owned:${sessionId}` })}`);
    if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) { await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click(); }
    await page.getByRole("heading", { name: "前端实现" }).waitFor();
    if (viewport.width < 760) { const talk = page.getByRole("tab", { name: "对话" }); if (await talk.isVisible().catch(() => false)) await talk.click(); }
    const frame = page.locator(`[data-page-card='${pageId}'] iframe[data-page-frame]`);
    await page.frameLocator(`[data-page-card='${pageId}'] iframe`).getByText("95 单").waitFor();
    // Where the reader starts: the figure in the middle of what is on screen. Put there by the page, so it counts as nobody's scroll.
    const bring = () => frame.evaluate((element: Element) => element.scrollIntoView({ block: "center" }));
    const heard = () => frame.evaluate((element: Element) => { const counted = element as Element & { heard?: number }; if (counted.heard === undefined) { counted.heard = 0; element.addEventListener("wheel", () => { counted.heard!++; }); } return counted.heard; });
    // The middle of what can be seen of the figure, which the pointer is then really on: the figure moves as the list is read.
    const onFigure = async () => {
      const at = await frame.evaluate((element: Element) => {
        const box = element.getBoundingClientRect(), list = element.closest("[role=log]")?.getBoundingClientRect();
        const x = box.x + box.width / 2, y = (Math.max(box.top, list?.top ?? 0, 0) + Math.min(box.bottom, list?.bottom ?? innerHeight, innerHeight)) / 2;
        return { x, y, on: document.elementFromPoint(x, y) === element };
      });
      assert.ok(at.on, `the pointer is not on the figure at ${Math.round(at.x)}, ${Math.round(at.y)}`);
      return at;
    };
    // Aimed again before every notch: a pointer left where it was is soon over the words, which were heard anyway.
    const wheel = async (by: number, times = 4) => {
      for (let n = 0; n < times; n++) { const at = await onFigure(); await page.mouse.move(at.x, at.y); await page.mouse.wheel(0, by); await page.waitForTimeout(120); }
    };
    return { context, page, frame, errors, bring, heard, wheel, onFigure };
  };
  const folded = (page: import("node:events").EventEmitter & { locator(selector: string): { waitFor(options: object): Promise<void> } }) =>
    page.locator("[data-phone-tiles-fold=folded]").waitFor({ state: "attached", timeout: 3000 });

  await t.test("a finger dragged from the figure reads back, and the tiles fold", async () => {
    const at = await open("end", { width: 390, height: 844 }, true);
    await at.bring(); await at.page.waitForTimeout(300);
    assert.equal(await at.page.locator("[data-phone-tiles-fold=folded]").count(), 0);
    const cdp = await at.context.newCDPSession(at.page);
    for (let n = 0; n < 2; n++) {
      const { x, y } = await at.onFigure();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 8; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + step * 25 }] }); await at.page.waitForTimeout(40); }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await at.page.waitForTimeout(300);
    }
    await folded(at.page as never);
    assert.deepEqual(at.errors, []);
    await at.context.close();
  });

  await t.test("a wheel over the figure reads back too", async () => {
    const at = await open("end", { width: 390, height: 844 });
    await at.bring(); await at.page.waitForTimeout(300);
    await at.wheel(-60);
    await folded(at.page as never);
    await at.context.close();
  });

  await t.test("reading back over the figure to the top reads the earlier part by itself", async () => {
    const at = await open("top", { width: 1440, height: 900 });
    await at.page.getByRole("log").evaluate((log: Element) => { log.scrollTop = 260; });
    await at.page.waitForTimeout(400);
    assert.equal(older, 0, "nothing is read because the page itself moved");
    await at.wheel(-70, 8);
    for (let tries = 0; older === 0 && tries < 40; tries++) await at.page.waitForTimeout(100);
    assert.equal(older, 1);
    await at.context.close();
  });

  await t.test("a step just opened lets go of the list when the reader scrolls from the figure", async () => {
    const at = await open("end", { width: 1440, height: 900 });
    await at.page.locator("[data-steps-line]").first().click();
    await at.page.getByRole("button", { name: /查看工具详情/ }).first().click();
    const log = at.page.getByRole("log");
    await at.page.waitForFunction(() => !!document.querySelector("[data-revealing]"));
    // The opened step was brought into sight; the figure is put back in the middle by the page, which ends nothing.
    await at.bring(); await at.page.waitForTimeout(300);
    assert.notEqual(await log.getAttribute("data-revealing"), null);
    await at.wheel(-60, 2);
    await at.page.waitForTimeout(200);
    assert.equal(await log.getAttribute("data-revealing"), null);
    await at.context.close();
  });

  await t.test("only the figure's own frame is listened to, and its button still works", async () => {
    const at = await open("end", { width: 1440, height: 900 });
    await at.bring(); assert.equal(await at.heard(), 0);
    // The same words from the page itself, and from another sandboxed frame.
    await at.page.evaluate(async () => {
      window.postMessage({ type: "evoloop-scrolling" }, "*");
      const other = document.createElement("iframe"); other.sandbox.add("allow-scripts");
      other.srcdoc = "<script>parent.postMessage({type:'evoloop-scrolling'},'*')</script>";
      document.body.append(other);
      await new Promise(done => setTimeout(done, 400));
      other.remove();
    });
    assert.equal(await at.heard(), 0);
    await at.bring(); await at.wheel(-40, 1);
    await at.page.waitForTimeout(200);
    assert.ok(await at.heard() >= 1, "its own frame is heard");
    const inside = at.page.frameLocator(`[data-page-card='${pageId}'] iframe`);
    await at.bring(); await inside.getByRole("button", { name: "点我" }).click();
    await inside.getByRole("button", { name: "点过了" }).waitFor();
    assert.deepEqual(at.errors, []);
    await at.context.close();
  });
});
