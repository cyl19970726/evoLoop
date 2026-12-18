// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// The send states the service now names (canvas ChatSend / ChatError): a send refused with SESSION_NOT_READY is a red bubble that says why in words,
// queued messages held by a blocked agent get a notice that says what happens to them, an outside agent whose link ended says it cannot receive,
// and a message said into a running round reads 已回复 or 做完了，没有回话 once that round is over.
// EVOLOOP_AGENT_SCREENSHOT_DIR saves a screenshot per state and width.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { timelineAssistant, timelineMessage, timelinePage } from "./session-timeline-fixtures";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_AGENT_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "97000001-0000-4000-8000-000000000001";
const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sessionId = id(2), linkId = id(3);
const stamp = new Date(Date.now() - 64_000).toISOString();
// When the owned agent last moved; the test moves it on while the reader is on another agent's page.
let progressAt = stamp;
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "未开放" };
const resources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));
const owned = (blocked: boolean) => ({ key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, aliases: [], title: "前端实现", profile: null, identity: null, kind: "owned",
  roles: [{ id: id(21), title: "前端实现", state: "active", roleClass: "business", templateKey: null, responsibility: "前端实现职责" }],
  membership: "current", membershipReason: "fixture", runtimeState: "ready", busy: false, currentTask: null, latestBusinessRun: null, lastProgressAt: progressAt,
  capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "owned-conversation" }, open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
    ordinaryExecution: blocked ? { state: "blocked", reasonCode: "SESSION_NEEDS_WAKE", reason: "此会话需要先唤醒。", observedAt: stamp } : { state: "unverified", reasonCode: "fixture", reason: "执行前仍须核验。", observedAt: stamp } },
  source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata });
const external = { key: `external:${linkId}`, target: { kind: "external", linkId }, aliases: [], title: "外部审稿", profile: null, identity: null, kind: "external",
  roles: [], membership: "current", membershipReason: "fixture", runtimeState: null, busy: false, currentTask: null, latestBusinessRun: null, lastProgressAt: stamp,
  capabilities: { observe: { available: true, reason: null }, send: { available: false, reason: "接入已断开。", reasonCode: "LINK_ENDED", mode: "external-relay" }, open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
    ordinaryExecution: null },
  source: { kind: "external-link", id: linkId, revision: null, evidence: "project-record", href: "" }, metadata };
const turn = (n: number, origin: string) => ({ id: `turn-${n}`, state: "completed", startedAt: stamp, completedAt: stamp, origin: { kind: "message", id: origin, taskId: null, taskRevisionId: null, initiatingActorId: "reader" } });
const fact = (messageId: string, content: string, state: string) => ({ projectId, id: messageId, operationId: messageId, target: { kind: "owned", sessionId }, senderActorId: "reader", senderClass: "user",
  content, context: null, replyToMessageId: null, state, version: 1, blockedReason: null, readReceipt: stamp, createdAt: stamp, updatedAt: stamp });

test("send states in words: refused while not ready, a held queue, an ended link, what an interjection got, and news in the sidebar", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  let blocked = false, extra = false, padded = false, paged = 0, listReads = 0, snapReads = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      let value: unknown = { items: [], nextCursor: null, metadata }, status = 200;
      const body = async () => { let text = ""; for await (const chunk of req) text += String(chunk); return JSON.parse(text) as Record<string, unknown>; };
      const ext = url.pathname.includes("external");
      if (url.pathname === "/api/session") value = { principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "发送测试项目", createdAt: stamp };
      else if (url.pathname === "/api/commands" && req.method === "POST") {
        const command = await body();
        // The service's own sentence for a session that is not ready; the page must say it in its words.
        value = { status: "rejected", operationId: command.operationId, code: "SESSION_NOT_READY", message: "此会话正在启动，暂不能接收消息。" };
      } else if (url.pathname.includes("/operations/")) { status = 404; value = { message: "Not found" }; }
      else if (url.pathname.endsWith("/direct-input-capability")) value = { available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_STEER_DISABLED", observedAt: stamp };
      else if (url.pathname === `${root}/session-work` && ++listReads) value = { items: [owned(blocked), external], nextCursor: null, observationCursor: "1", metadata,
        totals: { current: 2, historical: 0, unclassified: 0 }, attention: { unansweredQuestions: 0, pendingMessages: 0, pendingAcceptance: null, unclassifiedSessions: 0 } };
      else if (/\/session-work\/[^/]+$/.test(url.pathname) && ++snapReads) value = { session: ext ? external : owned(blocked), observationCursor: "1", currentWork: null, assignments: [], roleTasks: [], queue: [], results: [], questions: [], activity: [], resources, metadata };
      // Paged: the first read has `paged` older pages behind it, eight messages each (old-<page>-<n>), each page earlier than the one before.
      else if (paged && !ext && /\/session-work\/[^/]+\/timeline$/.test(url.pathname) && url.searchParams.get("cursor")?.startsWith("older-")) {
        const back = Number(url.searchParams.get("cursor")!.slice("older-".length));
        value = timelinePage(`owned:${sessionId}`, { title: "前端实现", nextCursor: back < paged ? `older-${back + 1}` : null,
          entries: Array.from({ length: 8 }, (_, n) => timelineMessage(`old-${back}-${n}`, `往前第 ${back} 页的第 ${n + 1} 条：${"之前的讨论。".repeat(6)}`,
            { turnId: `turn-old-${back}`, occurredAt: new Date(Date.parse("2026-11-01T12:00:00.000Z") - back * 3_600_000 + n * 60_000).toISOString() })) });
      }
      else if (/\/session-work\/[^/]+\/timeline$/.test(url.pathname)) value = ext
        ? timelinePage(`external:${linkId}`, { title: "外部审稿", entries: [timelineMessage("x1", "这一版的说明请看一遍。", { occurredAt: stamp })] })
        : timelinePage(`owned:${sessionId}`, { title: "前端实现", nextCursor: paged ? "older-1" : null,
          entries: [
            // Padded: an earlier round long enough that the conversation scrolls at 1440 too.
            ...(padded ? Array.from({ length: 6 }, (_, index) => timelineMessage(`p${index}`, `更早的第 ${index + 1} 段：${"先把对话页的布局和数据对一遍，再看两种宽度。".repeat(3)}`, { turnId: "turn-0" })) : []),
            // Round 1: a message said into it, answered after it.
            timelineMessage("m1", "把对话页的空态也改了。", { turnId: "turn-1" }),
            timelineMessage("m2", "顺便看一下 390 宽。", { turnId: "turn-1", outcome: "interjected" } as never),
            timelineAssistant("r1", "两处都改了，390 宽也看过。", { turnId: "turn-1", author: { kind: "session", id: sessionId, label: "前端实现" } }),
            // Round 2: a message said into it after its last answer; the round ended without answering it.
            timelineMessage("m3", "跑一遍单元测试。", { turnId: "turn-2" }),
            timelineAssistant("r3", "单元测试全过。", { turnId: "turn-2", author: { kind: "session", id: sessionId, label: "前端实现" } }),
            timelineMessage("m4", "再跑一下浏览器测试。", { turnId: "turn-2", outcome: "interjected" } as never),
            // What came after the reader's last visit.
            ...(extra ? [timelineAssistant("r5", "浏览器测试也跑完了，171 项全过。", { turnId: "turn-2", author: { kind: "session", id: sessionId, label: "前端实现" } }),
              timelineAssistant("r6", "截图放在 PR 正文里了。", { turnId: "turn-2", author: { kind: "session", id: sessionId, label: "前端实现" } }),
              // Ten more, so the new part is longer than the view: the line and the end are not on screen together.
              ...Array.from({ length: 10 }, (_, index) => timelineAssistant(`r${7 + index}`, `第 ${index + 1} 项检查：通过。这一段写得长一点，好让一条消息占两三行：看过的文件、跑过的命令和结果都列在这里，宽窄两种屏幕都看过。`, { turnId: "turn-2", author: { kind: "session", id: sessionId, label: "前端实现" } }))] : []),
          ],
          pending: blocked ? [timelineMessage("q1", "等你醒了看一下首页。", { state: "pending", occurredAt: stamp })] : [],
          turns: [turn(1, "m1"), turn(2, "m3")] });
      else if (/\/session-work\/[^/]+\/messages$/.test(url.pathname)) value = { items: ext ? [] : [fact("m1", "把对话页的空态也改了。", "replied"), fact("m2", "顺便看一下 390 宽。", "replied"),
        fact("m3", "跑一遍单元测试。", "replied"), fact("m4", "再跑一下浏览器测试。", "replied")], nextCursor: null, metadata };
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

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    blocked = false;
    const context = await browser.newContext({ viewport });
    // The page's own clipboard writes are recorded (CI's Chrome may refuse to read the clipboard back).
    await context.addInitScript("Object.defineProperty(navigator, \"clipboard\", { configurable: true, value: { writeText: text => { window.__copied = text; return Promise.resolve(); } } });");
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    // Where an entry sits against the part of the conversation you can see (below the list's 32px top fade, above the window's bottom).
    const place = (entry: string) => page.locator(`[data-workspace-entry='${entry}']`).evaluate(node => {
      const box = node.getBoundingClientRect(), frame = node.closest(".session-conversation-scroll")!.getBoundingClientRect();
      return { top: Math.round(box.top), bottom: Math.round(box.bottom), seenTop: Math.round(Math.max(frame.top, 0) + 32), seenBottom: Math.round(Math.min(frame.bottom, window.innerHeight)) };
    });
    const inSight = async (entry: string) => { const at = await place(entry); return at.top >= at.seenTop - 2 && at.bottom <= at.seenBottom + 2; };
    const open = async (key: string, heading: string) => {
      await page.goto(`${base}/p/${projectId}/sessions?${new URLSearchParams({ session: key })}`);
      if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) {
        await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
      }
      await page.getByRole("heading", { name: heading }).waitFor();
      if (viewport.width < 760) { const talk = page.getByRole("tab", { name: "对话" }); if (await talk.isVisible().catch(() => false)) await talk.click(); }
    };
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `send-${name}-${viewport.width}.png`) }); };

    // 1. What a message said into a running round got, once the round is over.
    await open(`owned:${sessionId}`, "前端实现");
    await page.getByText("顺便看一下 390 宽。").waitFor();
    const log = page.getByRole("log");
    await page.waitForFunction(() => /做完了，没有回话/.test(document.querySelector("[role=log]")?.textContent ?? ""));
    const logText = await log.innerText();
    assert.match(logText, /已回复/, "the interjection that was answered says 已回复");
    assert.match(logText, /做完了，没有回话/, "the one the round never answered says so");
    await page.getByText("再跑一下浏览器测试。").scrollIntoViewIfNeeded();
    await shot("interjected");

    // 复制链接 on a message: the address opens this agent on that message and marks it for a moment.
    {
      const mine = page.locator("[data-workspace-entry='message:m2']");
      await mine.getByText("顺便看一下 390 宽。").hover();
      await mine.locator("[data-copy-link]").click();
      await mine.getByText("链接已复制").waitFor();
      const link = await page.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? "");
      const address = new URL(link);
      assert.equal(address.searchParams.get("session"), `owned:${sessionId}`);
      assert.equal(address.searchParams.get("at"), "message:m2");
      await page.goto(link);
      if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) {
        await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
      }
      if (viewport.width < 760) { const talk = page.getByRole("tab", { name: "对话" }); if (await talk.isVisible().catch(() => false)) await talk.click(); }
      await page.locator("[data-workspace-entry='message:m2'][data-jumped-to]").waitFor();
      // The move is smooth (default motion) and ends within 1.2s; then it must be in sight.
      await page.waitForTimeout(1400);
      assert.ok(await inSight("message:m2"), `${viewport.width}: the linked message is in sight: ${JSON.stringify(await place("message:m2"))}`);
      await shot("copied-link-opened");
    }

    // 2. A send refused because it is not ready: a red bubble in words, never the code or the service's sentence.
    const box = page.getByRole("combobox", { name: "消息" });
    await box.fill("发版前再看一眼");
    await box.press("Enter");
    const failed = page.locator("[data-local-send=failed]");
    await failed.waitFor();
    assert.match(await failed.innerText(), /没发出去：它正在启动，好了再发/);
    assert.ok(!/SESSION_NOT_READY|此会话/.test(await failed.innerText()), "neither the code nor the service's sentence is shown");
    await shot("refused-not-ready");

    // 3. The agent cannot take its queue: the notice says what happens to the messages that wait.
    blocked = true;
    await open(`owned:${sessionId}`, "前端实现");
    const notice = page.getByText(/排着的消息都存着，它被叫醒后按顺序处理/);
    await notice.waitFor();
    await notice.scrollIntoViewIfNeeded();
    await shot("queue-blocked");

    // 4. An outside agent whose link ended: the mark by the box says it cannot receive.
    await open(`external:${linkId}`, "外部审稿");
    const mark = page.locator("[data-reach-state]");
    await mark.waitFor();
    assert.equal((await mark.innerText()).trim(), "接入已断开，收不到");
    await shot("link-ended");

    // 5. 不在这一页也知道: the agent moved on while the reader was elsewhere; its sidebar row says 有新的 until its page is opened.
    if (viewport.width >= 760) {
      const row = page.locator(`a[href*="${encodeURIComponent(`owned:${sessionId}`)}"]`).first();
      await row.waitFor();
      assert.equal(await row.locator("[data-nav-news]").count(), 0, "nothing new yet");
      // It finishes while you watch; its page reads it, you leave before the sidebar's list catches up: that is not news.
      await open(`owned:${sessionId}`, "前端实现");
      const before = listReads;
      progressAt = new Date(Date.now() - 1000).toISOString();
      // The page's own reading (every 2s) has it; the sidebar's list (every 10s) does not yet.
      await page.waitForTimeout(2500);
      assert.equal(listReads, before, "the list has not been read again yet");
      await page.locator(`a[href*="${encodeURIComponent(`external:${linkId}`)}"]`).first().click();
      await page.getByRole("heading", { name: "外部审稿" }).waitFor();
      // The sidebar reads its list again (as it does on coming back to the tab): now it has the new time.
      await page.waitForTimeout(300);
      const reads = listReads;
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      for (let tries = 0; listReads === reads && tries < 100; tries++) await page.waitForTimeout(50);
      assert.ok(listReads > reads, "the list was read again");
      await page.waitForTimeout(300);
      assert.equal(await row.locator("[data-nav-news]").count(), 0, "seen on its page before leaving: not new after the list refreshes");
      // It moves on while you are elsewhere: the row says 有新的 once the list has it.
      progressAt = new Date().toISOString();
      await row.locator("[data-nav-news]").waitFor({ timeout: 15000 });
      assert.match(await row.innerText(), /有新的/);
      await shot("sidebar-news");
      await row.click();
      await page.getByRole("heading", { name: "前端实现" }).waitFor();
      await row.locator("[data-nav-news]").waitFor({ state: "detached" });
      progressAt = stamp;
    }

    // 6. 你上次看到这里: what came after the last visit is under a line, the page opens on it, and 回到最新内容 counts what is below.
    blocked = false; extra = false;
    await open(`owned:${sessionId}`, "前端实现");
    await page.getByText("再跑一下浏览器测试。").waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[data-seen-line]").count(), 0, "no line on a visit with nothing new");
    // In the page: away through the sidebar and back the same way (the usual way, no reload). Left at the end, with 12 new since: the line
    // wins over going back to the end, it is in sight, and what was seen is not moved on.
    {
      padded = true;
      await open(`owned:${sessionId}`, "前端实现");
      await page.getByText("更早的第 1 段").waitFor();
      const go = async (key: string, heading: string) => {
        if (viewport.width < 760) await page.getByRole("button", { name: "打开项目导航" }).click();
        await page.locator(`a[href*="${encodeURIComponent(key)}"]`).first().click();
        await page.getByRole("heading", { name: heading }).waitFor();
        if (viewport.width < 760) { const talk = page.getByRole("tab", { name: "对话" }); if (await talk.isVisible().catch(() => false)) await talk.click(); }
      };
      const seenKey = `evoloop.seen.v1:entry:reader:${projectId}:owned:${sessionId}`;
      // Read down to the very end first, as one does before switching away.
      await page.locator(".session-conversation-scroll").hover();
      await page.mouse.wheel(0, 20_000);
      await page.waitForTimeout(400);
      assert.equal(await page.locator(".session-conversation-scroll").evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 4), true, "left at the end");
      const seenBefore = await page.evaluate(key => localStorage.getItem(key), seenKey);
      extra = true;
      await go(`external:${linkId}`, "外部审稿");
      await go(`owned:${sessionId}`, "前端实现");
      const back = page.locator("[data-seen-line]");
      await back.waitFor();
      await page.waitForTimeout(600);
      assert.match(await back.innerText(), /之后有 12 条/);
      const at = await back.evaluate(node => { const box = node.getBoundingClientRect(), frame = node.closest(".session-conversation-scroll")!.getBoundingClientRect(); return { top: Math.round(box.top), bottom: Math.round(box.bottom), seenTop: Math.round(Math.max(frame.top, 0)), seenBottom: Math.round(Math.min(frame.bottom, window.innerHeight)) }; });
      assert.ok(at.top >= at.seenTop && at.bottom <= at.seenBottom, `${viewport.width}: back through the sidebar, the line is in sight: ${JSON.stringify(at)}`);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), seenKey), seenBefore, "coming back does not count the new ones as seen");
      await shot("seen-line-sidebar-back");
      // Back to how the step below starts: seen up to before the 12 again, on the other agent's page.
      extra = false; padded = false;
      await page.evaluate(([key, value]) => { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); }, [seenKey, seenBefore] as const);
    }
    extra = true;
    await open(`external:${linkId}`, "外部审稿");
    await open(`owned:${sessionId}`, "前端实现");
    const line = page.locator("[data-seen-line]");
    await line.waitFor();
    assert.match(await line.innerText(), /你上次看到这里 · 之后有 12 条/);
    const inView = await line.evaluate(node => { const box = node.getBoundingClientRect(); const frame = node.closest(".session-conversation-scroll")!.getBoundingClientRect(); return box.top >= frame.top && box.bottom <= frame.bottom; });
    assert.ok(inView, "the page opens on the line");
    assert.match(await page.locator("[data-unseen]").innerText(), /\d+ 条新的/, "回到最新内容 counts what is below the view");
    await page.waitForTimeout(250);
    await shot("seen-line");
    // Leaving without reading down keeps the line: what came is still unread.
    await open(`external:${linkId}`, "外部审稿");
    await open(`owned:${sessionId}`, "前端实现");
    await line.waitFor();
    assert.match(await line.innerText(), /之后有 12 条/, "not read down, still new");
    await shot("seen-line-again");
    // Reading down to the end moves 看到哪里 on: the next visit has no line.
    await page.getByRole("button", { name: /回到最新内容/ }).click();
    await page.getByRole("button", { name: /回到最新内容/ }).waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    await open(`external:${linkId}`, "外部审稿");
    await open(`owned:${sessionId}`, "前端实现");
    await page.getByText("第 10 项检查：通过。").waitFor();
    await page.waitForTimeout(300);
    assert.equal(await line.count(), 0, "read to the end, nothing new");
    extra = false;

    // 7. A link to a message older than what is loaded: the page reads back to it and brings it into sight (default motion); further back
    // than five pages it says so and 加载更早的，继续找 goes on; one that is nowhere says so.
    {
      paged = 4;
      const at = (entry: string) => `${base}/p/${projectId}/sessions?${new URLSearchParams({ session: `owned:${sessionId}`, at: entry })}`;
      const login = async () => {
        if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) { await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click(); }
        if (viewport.width < 760) { const talk = page.getByRole("tab", { name: "对话" }); if (await talk.isVisible().catch(() => false)) await talk.click(); }
      };
      const settled = async (entry: string, what: string) => {
        await page.locator(`[data-workspace-entry='${entry}'][data-jumped-to]`).waitFor();
        await page.waitForTimeout(1400);
        assert.ok(await inSight(entry), `${viewport.width}: ${what}: ${JSON.stringify(await place(entry))}`);
      };
      await page.goto(at("message:old-4-3")); await login();
      await settled("message:old-4-3", "four pages back, the linked message is in sight");
      assert.equal(await page.locator("[data-link-search]").count(), 0, "found: nothing to say");
      await shot("link-4-pages-back");
      paged = 11;
      await page.goto(at("message:old-11-2")); await login();
      // Five pages a round, so 继续找 is offered at least once; reading near the top can bring a page sooner, so press it while it is offered.
      const further = page.locator("[data-link-search=missing] [data-link-seek]");
      const found = page.locator("[data-workspace-entry='message:old-11-2'][data-jumped-to]");
      let presses = 0;
      for (; presses < 3; presses++) {
        await further.or(found).first().waitFor();
        if (await found.count()) break;
        await further.click();
      }
      assert.ok(presses >= 1, "eleven pages back is beyond the first five: 继续找 was offered");
      await settled("message:old-11-2", `eleven pages back, after 继续找 ${presses} time(s), the linked message is in sight`);
      await shot("link-11-pages-back");
      paged = 4;
      await page.goto(at("message:gone")); await login();
      const note = page.locator("[data-link-search=missing]");
      await note.waitFor();
      assert.match(await note.innerText(), /链接里的那条消息不在这段对话里/);
      await page.waitForTimeout(300);
      await shot("link-missing");
      paged = 0;
    }

    assert.deepEqual(errors, []);
    await context.close();
  }
});
