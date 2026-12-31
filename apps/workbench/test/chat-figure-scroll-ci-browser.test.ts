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
const dayBefore = new Date(Date.now() - 2 * 86_400_000).toISOString();
/** What comes before the first page: more of its round, a round before it, or one of an earlier day. */
type Part = "same" | "round" | "day";
const earlierThan = (part: Part) => lines(60, 6).map(entry => part === "same" ? entry : { ...entry, turnId: "turn-0", ...(part === "day" ? { occurredAt: dayBefore, observedAt: dayBefore } : {}) });
const turn = (id: string, at: string) => ({ id, state: "completed", startedAt: at, completedAt: at, origin: null });
/** A look at a picture, in the round of the words around it: looks next to each other are drawn as one row, named after the first. */
const looked = (name: string) => ({ id: name, kind: "notice", label: "Image view", body: "", state: "completed", turnId: "turn-1", nativeItemId: name, nativeKind: "imageView",
  author: { kind: "native", id: null, label: "原生" }, origin: null, occurredAt: stamp, observedAt: stamp, freshness: "persisted", truncated: false }) as never;
/** A Leader's notice with nothing after it: three or more in a row are drawn as one group, named after the first. */
const notice = (n: number) => ({ id: `message:g${n}`, kind: "message", role: "input", phase: "unknown", body: `Session 队伍轮到任务「任务 ${n}」（${n}），请先做执行确认`, clientId: `g${n}`,
  state: "completed", turnId: `turn-g${n}`, nativeItemId: null, nativeKind: null, author: { kind: "actor", id: "leader-1", label: "leader-1" },
  origin: { kind: "message", id: `g${n}`, taskId: null, taskRevisionId: null, initiatingActorId: "leader-1" }, occurredAt: stamp, observedAt: stamp, freshness: "persisted", truncated: false }) as never;
/** `end`: the figure a little above the latest words. `top`: at the start of what was read, with an earlier part to read. */
const scenes = {
  end: { entries: [...lines(1, 24), figure, timelineTool("t1", "Command", "npm run test:unit", "completed", { exitCode: 0 }), timelineTool("t2", "Command", "npm run build", "completed", { exitCode: 0 }), ...lines(25, 2)], nextCursor: null as string | null },
  top: { entries: [said(100), figure, ...lines(101, 24)], nextCursor: "older" as string | null },
  /** What was read starts with a look at a picture, and the earlier part ends with one. */
  pictures: { entries: [looked("v2"), said(100), figure, ...lines(101, 24)], nextCursor: "older" as string | null },
  /** The same of a group that opens: the earlier part ends with more of it. */
  notices: { entries: [...[6, 7, 8, 9, 10].map(notice), said(100), figure, ...lines(101, 24)], nextCursor: "older" as string | null },
};

test("a scroll that starts on a page it drew is the reader's scroll", { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench" }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  let scene: keyof typeof scenes = "end", older = 0, part: Part = "same", held: Promise<void> | null = null, broken = false;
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
        if (earlier) { older++; await held; }
        if (earlier && broken) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ message: "读不到" })); return; }
        value = timelinePage(`owned:${sessionId}`, { title: "前端实现", entries: earlier ? [...earlierThan(part), ...(scene === "pictures" ? [looked("v1")] : []), ...(scene === "notices" ? [1, 2, 3].map(notice) : [])] : scenes[scene].entries, nextCursor: earlier ? null : scenes[scene].nextCursor,
          turns: [...(part === "same" ? [] : [turn("turn-0", part === "day" ? dayBefore : stamp)]), turn("turn-1", stamp)] });
      }
      else if (url.pathname.endsWith("/timeline/updates") && broken) { status = 500; value = { message: "读不到" }; }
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

  const open = async (which: keyof typeof scenes, viewport: { width: number; height: number }, touch = false, seen?: string) => {
    scene = which; older = 0;
    const context = await browser.newContext({ viewport, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    // What this browser kept as the last thing seen here. The figure's own frame has no storage to write to.
    if (seen) await context.addInitScript(([key, value]: string[]) => { try { localStorage.setItem(key!, value!); } catch { /* a sandboxed frame */ } }, [`evoloop.seen.v1:entry:reader:${projectId}:owned:${sessionId}`, seen]);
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
    // Once the earlier part is requested, further scrolling can move the figure out of view.
    for (let n = 0; n < 8 && older === 0; n++) await at.wheel(-70, 1);
    for (let tries = 0; older === 0 && tries < 40; tries++) await at.page.waitForTimeout(100);
    assert.equal(older, 1);
    await at.context.close();
  });

  // What is on screen stays what it was when the earlier part comes in. A figure drawn anew goes white, loads again and forgets what was pressed in it, and what
  // the reader is looking at stays where it is. The line of what was seen can come with that part, over a row that was already there.
  for (const [name, before, seen] of [["of the same round", "same"], ["of the round before", "round"], ["of the day before", "day"], ["with what was last seen in it", "same", "r65"]] as const) {
    await t.test(`an earlier part ${name} leaves what was on screen as it was`, async () => {
      let give!: () => void;
      part = before; held = new Promise(done => { give = done; });
      const at = await open("top", { width: 1440, height: 900 }, false, seen);
      const inside = at.page.frameLocator(`[data-page-card='${pageId}'] iframe`);
      // Sent to the button itself: a press by the pointer may miss while the list is still finding its opening place.
      await inside.getByRole("button", { name: "点我" }).dispatchEvent("click");
      await inside.getByRole("button", { name: "点过了" }).waitFor();
      const log = at.page.getByRole("log"), first = at.page.locator("[data-workspace-entry=r100]");
      const kept = { figure: (await at.frame.elementHandle())!, row: (await first.elementHandle())! };
      // Reading back to the top asks for the earlier part, held until the place of what is on screen has been noted. The reader arrives at the top in one move,
      // so the place the page keeps and the one noted here are the same (the wheel itself is what the test above drives).
      await log.evaluate((node: Element) => { node.scrollTop = 260; });
      await at.page.waitForTimeout(400);
      assert.equal(older, 0);
      await log.evaluate((node: Element) => { node.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -1 })); node.scrollTop = 0; });
      for (let tries = 0; older === 0 && tries < 40; tries++) await at.page.waitForTimeout(100);
      assert.equal(older, 1);
      const place = () => first.evaluate((row: Element) => Math.round(row.getBoundingClientRect().top - row.closest("[role=log]")!.getBoundingClientRect().top));
      const was = await place();
      assert.equal(await at.page.locator("[data-seen-line]").count(), 0);
      give();
      await at.page.locator("[data-workspace-entry=r60]").waitFor({ state: "attached" });
      if (seen) await at.page.locator("[data-seen-line]").waitFor();
      await at.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      for (const [what, node] of Object.entries(kept)) assert.equal(await node.evaluate((element: Element) => element.isConnected), true, `the ${what} is the one that was there`);
      assert.equal(await inside.getByRole("button", { name: "点过了" }).count(), 1);
      assert.ok(Math.abs(await place() - was) <= 2, `it stays where it was: ${was} -> ${await place()}`);
      assert.deepEqual(at.errors, []);
      held = null; part = "same";
      await at.context.close();
    });
  }

  /** The read of the earlier part, started by arriving at the top and held until it is given. */
  const reading = async (which: "top" | "pictures" | "notices", before: Part, fails = false) => {
    let give!: () => void;
    part = before; broken = fails;
    held = new Promise(done => { give = done; });
    const at = await open(which, { width: 1440, height: 900 });
    const log = at.page.getByRole("log");
    // A move of the list by the reader's own hand.
    const to = (top: number) => log.evaluate((node: Element, where: number) => { node.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -1 })); node.scrollTop = where; }, top);
    // A service that cannot be reached: the line saying so is up before the read, and nothing changes size when the read fails.
    if (fails) await at.page.getByRole("button", { name: "现在重试" }).waitFor();
    if (which === "notices") {
      await at.page.getByText("统筹的 5 条协调消息").dispatchEvent("click");
      await at.page.locator("[data-coordination-line]").nth(4).waitFor();
    }
    await log.evaluate((node: Element) => { node.scrollTop = 260; });
    await at.page.waitForTimeout(400);
    await to(0);
    for (let tries = 0; older === 0 && tries < 40; tries++) await at.page.waitForTimeout(100);
    assert.equal(older, 1);
    // Where on the screen, which is where the eye is: a line that appears above the list moves the list down, and the words are to stay.
    const place = (entry: string) => at.page.locator(`[data-workspace-entry=${entry}]`).evaluate((row: Element) => Math.round(row.getBoundingClientRect().top));
    const settled = () => at.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const end = async () => { assert.deepEqual(at.errors, []); held = null; broken = false; part = "same"; await at.context.close(); };
    return { ...at, give, to, place, settled, end };
  };

  for (const fails of [false, true]) {
    await t.test(`an earlier part that ${fails ? "fails to come" : "comes"} after the reader has scrolled on leaves them where they are`, async () => {
      const at = await reading("top", "round", fails);
      await at.to(700);
      await at.page.waitForTimeout(500);
      const was = await at.place("r108");
      at.give();
      if (fails) await at.page.locator("[role=log] > button:enabled").waitFor();
      else await at.page.locator("[data-workspace-entry=r60]").waitFor({ state: "attached" });
      await at.settled();
      assert.ok(Math.abs(await at.place("r108") - was) <= 2, `it stays where it was: ${was} -> ${await at.place("r108")}`);
      await at.end();
    });
  }

  await t.test("an earlier part that joins the row at the top of what was read leaves the words under it where they are", async () => {
    const at = await reading("pictures", "same");
    const was = await at.place("r100");
    at.give();
    await at.page.locator("[data-workspace-entry=r60]").waitFor({ state: "attached" });
    await at.settled();
    assert.equal(await at.page.locator("[data-image-views]").count(), 1, "the two looks are one row now");
    assert.ok(Math.abs(await at.place("r100") - was) <= 2, `it stays where it was: ${was} -> ${await at.place("r100")}`);
    await at.end();
  });

  await t.test("and where the row at the top was an opened group, drawn anew without its lines: the words under it stay", async () => {
    const at = await reading("notices", "round");
    const was = await at.place("r100");
    at.give();
    await at.page.locator("[data-workspace-entry=r60]").waitFor({ state: "attached" });
    await at.settled();
    await at.page.getByText("统筹的 8 条协调消息").waitFor();
    assert.ok(Math.abs(await at.place("r100") - was) <= 2, `it stays where it was: ${was} -> ${await at.place("r100")}`);
    await at.end();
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
