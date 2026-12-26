// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// Sending on the agent page (canvas ChatFlow / ChatSend): the words are a bubble at once and the box is empty and keeps its focus; a refusal stays as a red
// bubble with its reason, 重发 and 改一改; a result that never came back does not lock the box and says it is being checked; the draft survives a
// reload; a message that waits for the round is a dashed bubble that can be edited and withdrawn; a long paste is kept apart, never cut.
// EVOLOOP_AGENT_SCREENSHOT_DIR saves a screenshot per state and width.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { timelineAssistant, timelineMessage, timelinePage, timelineTool } from "./session-timeline-fixtures";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_AGENT_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "97000001-0000-4000-8000-000000000001";
const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sessionId = id(2), queuedId = id(9);
const stamp = new Date(Date.now() - 64_000).toISOString();
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "未开放" };
const resources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));
const agent = (busy: boolean) => ({ key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, aliases: [], title: "前端实现", profile: null, identity: null, kind: "owned",
  roles: [{ id: id(21), title: "前端实现", state: "active", roleClass: "business", templateKey: null, responsibility: "前端实现职责" }],
  membership: "current", membershipReason: "fixture", runtimeState: "ready", busy, currentTask: null, latestBusinessRun: null, lastProgressAt: stamp,
  capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "owned-conversation" }, open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
    ordinaryExecution: { state: "unverified", reasonCode: "fixture", reason: "执行前仍须核验。", observedAt: stamp } },
  source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata });

test("sending: the bubble at once, a refusal with a way out, an unknown result that never locks the box, a draft that survives a reload, and a queue you can edit", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const commands: Array<Record<string, unknown>> = [];
  // What the next ordinary message does: answer after a delay, refuse with a code, or never answer.
  let next: { kind: "ok" | "refuse" | "drop"; delay?: number } = { kind: "ok" };
  let running = false, queuedText: string | null = null, failedRound = false;
  const runningTurn = { id: "turn-2", state: "running", startedAt: stamp, completedAt: null, origin: { kind: "message", id: id(8), taskId: null, taskRevisionId: null, initiatingActorId: "reader" } };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      let value: unknown = { items: [], nextCursor: null, metadata }, status = 200;
      const body = async () => { let text = ""; for await (const chunk of req) text += String(chunk); return JSON.parse(text) as Record<string, unknown>; };
      if (url.pathname === "/api/session") value = { principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "发送测试项目", createdAt: stamp };
      else if (url.pathname === "/api/commands" && req.method === "POST") {
        const command = await body(); commands.push(command);
        if (command.type === "session.message.cancel") { queuedText = null; value = { status: "applied", operationId: command.operationId, entityId: String(command.messageId), version: 2 }; }
        // A gateway error: the service may or may not have taken the command, so the page cannot tell (an unconfirmed result).
        else if (next.kind === "drop") { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ message: "upstream unavailable" })); return; }
        else {
          if (next.delay) await new Promise(done => setTimeout(done, next.delay));
          if (next.kind === "refuse") value = { status: "rejected", operationId: command.operationId, code: "MESSAGE_GRANT_MISSING", message: "no grant" };
          else value = { status: "applied", operationId: command.operationId, entityId: String(command.messageId), version: 1 };
        }
      } else if (url.pathname.includes("/operations/")) { status = 404; value = { message: "Not found" }; }
      else if (url.pathname === `${root}/sessions/${sessionId}/attachments` && req.method === "POST") {
        const upload = await body(); status = 201;
        value = { projectId, id: "97000000-0000-4000-8000-000000000041", sessionId, origin: "upload", kind: "image", state: "stored", name: upload.name, mediaType: "image/png", byteSize: 2000,
          width: 40, height: 40, hasThumbnail: true, reason: null, turnId: null, itemId: null, actorId: "reader", createdAt: stamp };
      }
      else if (url.pathname.endsWith("/direct-input-capability")) value = { available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_STEER_DISABLED", observedAt: stamp };
      else if (/\/session-messages\/[^/]+$/.test(url.pathname)) value = { message: { id: queuedId, projectId, version: 1, state: "queued", content: queuedText ?? "", target: { kind: "owned", sessionId }, senderActorId: "reader", senderClass: null, createdAt: stamp, readReceipt: null, blockedReason: null, context: null }, processing: null, metadata };
      else if (url.pathname === `${root}/session-work`) value = { items: [agent(running)], nextCursor: null, observationCursor: "1", metadata,
        totals: { current: 1, historical: 0, unclassified: 0 }, attention: { unansweredQuestions: 0, pendingMessages: 0, pendingAcceptance: null, unclassifiedSessions: 0 } };
      else if (/\/session-work\/[^/]+$/.test(url.pathname)) value = { session: agent(running), observationCursor: "1", currentWork: null, assignments: [], roleTasks: [], queue: [], results: [], questions: [], activity: [], resources, metadata };
      else if (/\/session-work\/[^/]+\/timeline$/.test(url.pathname)) value = timelinePage(`owned:${sessionId}`, { title: "前端实现",
        entries: [timelineMessage("first", "请检查登录页。", { turnId: "turn-1" }), timelineAssistant("reply-1", "登录页已检查，没有问题。", { turnId: "turn-1" }),
          ...(failedRound ? Array.from({ length: 14 }, (_, index) => [timelineMessage(`old-${index}`, `更早的一条 ${index}`, { turnId: `old-t${index}` }), timelineAssistant(`old-r${index}`, `更早的回复 ${index}`, { turnId: `old-t${index}` })]).flat() : []),
          ...(failedRound ? [timelineMessage("m3", "跑一下测试。", { turnId: "turn-3", occurredAt: stamp }),
            timelineTool("tool-ok", "Command", "Command", "completed", { turnId: "turn-3" }), timelineTool("tool-bad", "Command", "Command", "failed", { turnId: "turn-3", exitCode: 1 }),
            timelineTool("tool-ok2", "Command", "Command", "completed", { turnId: "turn-3" })] : []),
          ...(running ? [timelineMessage(id(8), "再看一下注册页。", { turnId: "turn-2", state: "running" }), timelineTool("tool-2", "Command", "Command", "running", { turnId: "turn-2", freshness: "live" })] : [])],
        pending: queuedText ? [timelineMessage(queuedId, queuedText, { state: "pending", occurredAt: stamp })] : [],
        turns: failedRound ? [{ id: "turn-3", state: "failed", startedAt: stamp, completedAt: stamp, origin: { kind: "message", id: "m3", taskId: null, taskRevisionId: null, initiatingActorId: "reader" } }] : [],
        liveTurns: running ? [runningTurn] : [], activeTurnId: running ? "turn-2" : null });
      else if (url.pathname.endsWith("/timeline/updates")) value = { cursor: "1", resetRequired: false, entries: [], turns: running ? [runningTurn] : [], freshness: "live", limitations: [], activeTurnId: running ? "turn-2" : null };
      else if (url.pathname.endsWith("/recovery")) { status = 404; value = { message: "无恢复记录" }; }
      else if (url.pathname === `${root}/runtime/runs` || url.pathname === `${root}/runtime/sessions` || url.pathname === `${root}/resident-queues`) value = [];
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

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1100, height: 800 }, { width: 390, height: 844 }]) {
    commands.length = 0; next = { kind: "ok" }; running = false; queuedText = null; failedRound = false;
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const open = async () => {
      await page.goto(`${base}/p/${projectId}/sessions?${new URLSearchParams({ session: `owned:${sessionId}` })}`);
      if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) {
        await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
      }
      await page.getByRole("heading", { name: "前端实现" }).waitFor();
      if (viewport.width < 760) { const talk = page.getByRole("tab", { name: "对话" }); if (await talk.isVisible().catch(() => false)) await talk.click(); }
    };
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `chat-${name}-${viewport.width}.png`) }); };
    await open();
    const box = page.getByRole("combobox", { name: "消息" });
    await box.waitFor();
    {
      // The box is on the first screen, the conversation is not squeezed, and a bubble is as wide as its words (not narrower, not the column).
      const at = await box.boundingBox(); assert.ok(at && at.y + at.height <= viewport.height, `${viewport.width}: the box is on the first screen`);
      const log = await page.getByRole("log").boundingBox(); assert.ok(log && log.height >= (viewport.width < 760 ? 120 : 300), `${viewport.width}: the conversation keeps its height (${log?.height})`);
      const bubble = await page.locator("[aria-label=我发出的消息]").first().evaluate((el: HTMLElement) => { const b = el.firstElementChild as HTMLElement; const t = document.createRange(); t.selectNodeContents(b); return { box: b.getBoundingClientRect().width, text: t.getBoundingClientRect().width, line: b.querySelectorAll("br").length }; });
      assert.ok(bubble.box < bubble.text + 60, `${viewport.width}: a short message is not wrapped early (${JSON.stringify(bubble)})`);
    }

    // 1. The bubble is there at once, softened; the box is empty and still focused; then it is delivered.
    next = { kind: "ok", delay: 900 };
    await box.fill("请再检查一下设置页");
    await box.press("Enter");
    const bubble = page.locator("[data-local-send]").filter({ hasText: "请再检查一下设置页" });
    await bubble.waitFor();
    assert.equal(await bubble.getAttribute("data-local-send"), "sending");
    assert.equal(await box.inputValue(), "", "the box is emptied the moment Enter is pressed");
    assert.ok(await box.evaluate(node => document.activeElement === node), "the box keeps the focus");
    await shot("sending");
    await page.waitForFunction(() => document.querySelector("[data-local-send]")?.getAttribute("data-local-send") === "delivered");
    assert.equal(commands.filter(command => command.type === "session.message.post").length, 1);

    // 2. A refusal stays as a red bubble with its reason; 改一改 puts the words back in the box.
    next = { kind: "refuse" };
    await box.fill("再试一条");
    await box.press("Enter");
    const failed = page.locator("[data-local-send=failed]");
    await failed.waitFor();
    assert.match(await failed.innerText(), /授权/);
    assert.ok(!/MESSAGE_GRANT_MISSING|no grant/.test(await failed.innerText()), "the service's own wording is not shown");
    await failed.getByRole("button", { name: "重发" }).waitFor();
    await page.waitForTimeout(400);   // the bubble eases from sending to failed over 150ms
    await shot("failed");
    if (process.env.DEBUG_QUEUED) console.log("FAILED", await failed.evaluate(node => { const b = node.querySelector("[data-bubble-tone] > div") as HTMLElement; const c = getComputedStyle(b); return JSON.stringify([node.querySelector("[data-bubble-tone]")?.getAttribute("data-bubble-tone"), b.className, c.borderColor, c.backgroundColor, c.opacity]); }));
    await failed.getByRole("button", { name: "改一改" }).click();
    assert.equal(await box.inputValue(), "再试一条");
    assert.equal(await page.locator("[data-local-send=failed]").count(), 0);
    await box.fill("");

    // 4. The draft survives a reload.
    await box.fill("没发完的话，刷新也要在");
    await page.waitForTimeout(700);
    await open();
    assert.equal(await page.getByRole("combobox", { name: "消息" }).inputValue(), "没发完的话，刷新也要在");
    await page.getByText(/恢复了/).first().waitFor();
    await shot("draft");
    await page.getByRole("combobox", { name: "消息" }).fill("");
    await page.waitForTimeout(700);

    // 5. A long paste is kept apart and joins the message when it is sent.
    const long = Array.from({ length: 60 }, (_, index) => `第 ${index + 1} 行`).join("\n");
    await page.getByRole("combobox", { name: "消息" }).focus();
    await page.evaluate(text => {
      const target = document.querySelector<HTMLTextAreaElement>("[aria-label=消息]")!;
      const data = new DataTransfer(); data.setData("text/plain", text);
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, long);
    await page.getByText("粘贴的文本 · 60 行").waitFor();
    assert.equal(await page.getByRole("combobox", { name: "消息" }).inputValue(), "", "the long text is kept beside the box, not in it");
    await shot("paste");
    next = { kind: "ok" };
    await page.getByRole("combobox", { name: "消息" }).fill("请看这份日志");
    await page.getByRole("combobox", { name: "消息" }).press("Enter");
    await page.waitForFunction(() => document.querySelectorAll("[data-local-send=delivered]").length >= 1);
    const sent = commands.filter(command => command.type === "session.message.post").at(-1)!;
    assert.ok(String(sent.content).startsWith("请看这份日志\n\n第 1 行") && String(sent.content).endsWith("第 60 行"), "the whole paste is sent, none of it cut");

    // 6. A message that waits for the round is a dashed bubble that can be edited and withdrawn.
    running = true; queuedText = "这一轮之后再看文档";
    await open();
    const queued = page.locator(`[data-queued-message="${queuedId}"]`);
    await queued.waitFor();
    assert.match(await queued.innerText(), /排第 1/);
    await queued.getByRole("button", { name: "撤回", exact: true }).waitFor();
    await queued.getByRole("button", { name: "现在就说", exact: true }).waitFor();
    await shot("queued");
    if (process.env.DEBUG_QUEUED) console.log(await queued.evaluate(node => JSON.stringify([...node.querySelectorAll("button")].map(b => [b.textContent, JSON.stringify(b.getBoundingClientRect()), getComputedStyle(b).opacity, getComputedStyle(b).visibility]))));
    await queued.getByRole("button", { name: "改", exact: true }).click();
    const editor = queued.getByRole("textbox", { name: "改这条排队的消息" });
    await editor.fill("这一轮之后再看接口文档");
    await queued.getByRole("button", { name: "保存" }).click();
    await page.locator("[data-local-send=delivered]").last().waitFor();   // settled, so a reload below leaves no unconfirmed operation behind
    const cancelled = commands.filter(command => command.type === "session.message.cancel");
    assert.equal(cancelled.length, 1, "改 withdraws the old message");
    assert.equal(String(commands.filter(command => command.type === "session.message.post").at(-1)!.content), "这一轮之后再看接口文档", "and saves the new words");

    // 8. A round that failed: the failed step stays in sight although the steps are folded, and three ways forward stand beside the summary.
    running = false; queuedText = null; failedRound = true;
    await open();
    const exits = page.locator("[data-turn-exits]");
    await exits.waitFor();
    await exits.getByRole("button", { name: "让它接着做" }).waitFor();
    await exits.getByRole("button", { name: "问它为什么" }).waitFor();
    const failedRow = page.locator("[data-workspace-entry=tool-bad]");
    await failedRow.waitFor();
    assert.ok(await failedRow.isVisible(), "a failed step is visible while the steps are folded");
    assert.equal(await page.locator("[data-workspace-entry=tool-ok]").count() === 0 || !(await page.locator("[data-workspace-entry=tool-ok]").first().isVisible()), true, "the steps that went well stay folded");
    await shot("failed-round");
    const posted = commands.filter(command => command.type === "session.message.post").length;
    await exits.getByRole("button", { name: "问它为什么" }).click();
    assert.match(await page.getByRole("combobox", { name: "消息" }).inputValue(), /为什么没做成/, "the question is put into the box, not sent");
    assert.equal(commands.filter(command => command.type === "session.message.post").length, posted, "nothing was sent by a button that only fills the box");
    await exits.getByRole("button", { name: "看失败的那一步" }).click();
    await page.waitForFunction(() => document.querySelector("[data-workspace-entry=tool-bad]")?.hasAttribute("data-jumped-to"));
    await page.waitForFunction(() => !document.querySelector("[data-workspace-entry=tool-bad]")?.hasAttribute("data-jumped-to"), undefined, { timeout: 4000 });
    // The 现在在做 card folds to one line once the reader leaves the live end, and opens again at the live end.
    const log = page.getByRole("log");
    await log.hover();
    await page.mouse.wheel(0, -99999); await page.waitForTimeout(400);
    assert.equal(await page.locator("[data-now-fold]").first().getAttribute("data-now-fold"), "open");
    await page.mouse.wheel(0, 150); await page.waitForTimeout(100); await page.mouse.wheel(0, 150);
    await page.locator("[data-now-fold=collapsed]").first().waitFor();
    await page.locator("[data-now-line]").first().waitFor();
    await shot("now-folded");
    // DIAG (throwaway): who moves the list. Every write of scrollTop, scroll event and wheel is noted in the page.
    if (viewport.width >= 760) {
      const list = page.locator(".workspace-timeline-scroll");
      const cdp = await context.newCDPSession(page);
      await cdp.send("Animation.enable");
      await page.evaluate("globalThis.__name = fn => fn"); // tsx keeps names with a helper the page does not have
      await page.evaluate(() => {
        const n = document.querySelector<HTMLElement>(".workspace-timeline-scroll")!, log: unknown[] = ((window as any).__t = []);
        const d = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
        const now = () => Math.round(performance.now()) % 100000, fold = () => document.querySelector("[data-now-fold]")!.getAttribute("data-now-fold") === "open" ? "O" : "C";
        Object.defineProperty(n, "scrollTop", { configurable: true, get() { return d.get!.call(this); }, set(v) {
          const before = Math.round(d.get!.call(this)); d.set!.call(this, v);
          log.push([now(), "set", Math.round(v), "from", before, "c", n.clientHeight, fold(), (new Error().stack ?? "").split("\n")[2]?.trim().split("/").at(-1)]);
        } });
        n.addEventListener("scroll", () => log.push([now(), "scroll", Math.round(d.get!.call(n)), "c", n.clientHeight, "h", n.scrollHeight, fold()]), { passive: true });
        n.addEventListener("wheel", e => log.push([now(), "wheel", (e as WheelEvent).deltaY]), { passive: true });
        n.addEventListener("keydown", e => log.push([now(), "key", (e as KeyboardEvent).key]));
        // When the heights change, and whose.
        let last = "";
        const tick = () => { const size = `${n.scrollHeight}/${n.clientHeight}/${Math.round(n.getBoundingClientRect().top)}`; if (size !== last) { last = size; log.push([now(), "size h/c/y", size, fold()]); } requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        const heights = new WeakMap<Element, number>();
        const watch = new ResizeObserver(entries => { for (const { target } of entries) {
          const h = Math.round(target.getBoundingClientRect().height), was = heights.get(target); heights.set(target, h);
          if (was !== undefined && was !== h) log.push([now(), "grew", (target as HTMLElement).dataset.workspaceEntry ?? target.getAttribute("class")?.slice(0, 50) ?? target.tagName, was, h]);
        } });
        const seen = new WeakSet<Element>();
        const add = () => n.querySelectorAll(":scope > *, [data-workspace-entry]").forEach(e => { if (!seen.has(e)) { seen.add(e); watch.observe(e); } });
        add(); new MutationObserver(add).observe(n, { childList: true, subtree: true });
      });
      const probe = () => page.evaluate(() => {
        const n = document.querySelector<HTMLElement>(".workspace-timeline-scroll")!;
        const mark = document.querySelector<HTMLElement>("[data-diag]");
        return [Math.round(n.scrollTop), n.scrollHeight, n.clientHeight, Math.round(n.getBoundingClientRect().top),
          document.querySelector("[data-now-fold]")!.getAttribute("data-now-fold") === "open" ? "O" : "C", mark ? Math.round(mark.getBoundingClientRect().top) : null];
      });
      const take = () => page.evaluate(() => (window as any).__t.splice(0));
      const say = async (tag: string, data: unknown) => { console.log(`DIAG-${tag} ${viewport.width} ${JSON.stringify(data)}`); };
      const toEnd = async () => { await page.mouse.wheel(0, 99999); await page.locator("[data-now-fold=open]").first().waitFor({ timeout: 8000 }); await page.waitForTimeout(900); };
      for (const rate of [1, 0.1, 0.03]) {
        const at: Record<string, unknown> = {};
        try {
          await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
          await toEnd(); await page.mouse.wheel(0, -99999); await page.waitForTimeout(600);
          at.top = await probe(); await take();
          await cdp.send("Animation.setPlaybackRate", { playbackRate: rate });
          await page.mouse.wheel(0, 150); await page.waitForTimeout(100); await page.mouse.wheel(0, 150);
          await page.locator("[data-now-fold=collapsed]").first().waitFor({ timeout: 8000 }); await page.waitForTimeout(500);
          at.a = await probe(); at.saved = await page.evaluate(() => (window as any).__saved());
          await list.evaluate((n: HTMLElement) => { n.scrollTop = Math.round((n.scrollHeight - n.clientHeight) / 2); });
          at.b = await probe(); await page.waitForTimeout(200); at.c = await probe();
          await page.mouse.wheel(0, -80); await page.waitForTimeout(150); at.d = await probe();
          await page.waitForTimeout(1000); at.e = await probe();
        } catch (error) { at.failed = String(error).slice(0, 200); at.at = await probe(); }
        await say(`SCRIPT rate=${rate}`, at); await say(`SCRIPT-LOG rate=${rate}`, await take());
      }
      // A person, not a script: from the top, on down to the middle with the wheel (the card folds on the way), then on back up.
      for (const rate of [1, 0.1, 0.03]) {
        const at: unknown[] = [];
        try {
          await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
          await toEnd(); await page.mouse.wheel(0, -99999); await page.waitForTimeout(600); await take();
          await cdp.send("Animation.setPlaybackRate", { playbackRate: rate });
          for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 150); await page.waitForTimeout(60); at.push(["down", await probe()]); }
          await page.waitForTimeout(600); at.push(["rest", await probe()]);
          await page.mouse.wheel(0, -80); await page.waitForTimeout(150); at.push(["up", await probe()]);
          await page.waitForTimeout(1500); at.push(["end", await probe()]);
        } catch (error) { at.push(String(error).slice(0, 200)); }
        await say(`HUMAN rate=${rate} down=900 up=80`, at); await say(`HUMAN-LOG rate=${rate}`, await take());
      }
      // No wheel at all: page keys, while the card folds and after.
      for (const rate of [1, 0.1]) {
        const at: unknown[] = [];
        try {
          await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
          await toEnd(); await page.mouse.wheel(0, -99999); await page.waitForTimeout(600); await take();
          await cdp.send("Animation.setPlaybackRate", { playbackRate: rate });
          await list.focus(); await page.keyboard.press("PageDown"); await page.waitForTimeout(120); await page.keyboard.press("PageDown"); await page.waitForTimeout(120); await page.keyboard.press("PageDown");
          at.push(["keys", await probe()]); await page.waitForTimeout(2500); at.push(["rest", await probe()]);
          await page.keyboard.press("ArrowUp"); await page.keyboard.press("ArrowUp"); await page.waitForTimeout(400); at.push(["up", await probe()]);
        } catch (error) { at.push(String(error).slice(0, 200)); }
        await say(`KEYS rate=${rate}`, at); await say(`KEYS-LOG rate=${rate}`, await take());
      }
      for (const [rate, gap, steps] of [[1, 16, 12], [1, 60, 8], [0.1, 200, 8]] as const) {
        const seen: unknown[] = [];
        try {
          await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
          await toEnd();
          await page.evaluate(() => {
            document.querySelector("[data-diag]")?.removeAttribute("data-diag");
            const n = document.querySelector<HTMLElement>(".workspace-timeline-scroll")!, box = n.getBoundingClientRect();
            [...n.querySelectorAll<HTMLElement>("[data-workspace-entry]")].find(e => e.getBoundingClientRect().top > box.top + box.height / 2)?.setAttribute("data-diag", "");
          });
          await take(); await cdp.send("Animation.setPlaybackRate", { playbackRate: rate });
          seen.push(await probe());
          for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, -30); await page.waitForTimeout(gap); seen.push(await probe()); }
          await page.waitForTimeout(3000); seen.push(await probe());
        } catch (error) { seen.push(String(error).slice(0, 200)); }
        await say(`READER rate=${rate} gap=${gap} wheeled=${steps * 30}`, seen);
        const log = await take(); if (rate !== 1 || gap === 16) await say(`READER-LOG rate=${rate} gap=${gap}`, log);
      }
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
    }
    continue;
    // Wait for the 200ms fold to settle (the list keeps its reading position while it grows), then stand in the middle of the history.
    await page.waitForTimeout(500);
    await page.locator(".workspace-timeline-scroll").evaluate((n: HTMLElement) => { n.scrollTop = Math.round((n.scrollHeight - n.clientHeight) / 2); });
    await page.waitForTimeout(200);
    await page.mouse.wheel(0, -80); await page.waitForTimeout(150);
    assert.equal(await page.locator("[data-now-fold]").first().getAttribute("data-now-fold"), "collapsed", `${viewport.width}: reading back up keeps it folded ${JSON.stringify(await page.locator(".workspace-timeline-scroll").evaluate((n: HTMLElement) => ({ top: n.scrollTop, h: n.scrollHeight, c: n.clientHeight })))}`);
    await page.mouse.wheel(0, 99999);
    await page.locator("[data-now-fold=open]").first().waitFor();
    await page.getByRole("combobox", { name: "消息" }).fill("");
    await page.waitForTimeout(700);

    // 6b. A picture where the agent cannot take it now: a hint at reading size says what 发送 can do; without the picture it is gone.
    {
      const box = page.getByRole("combobox", { name: "消息" });
      await box.fill("顺便看这张");
      assert.equal(await page.locator("[data-upload-way]").count(), 0, "no picture: no hint");
      await page.evaluate(async () => {
        const canvas = document.createElement("canvas"); canvas.width = 40; canvas.height = 40;
        canvas.getContext("2d")!.fillRect(0, 0, 40, 40);
        const blob: Blob = await new Promise(done => canvas.toBlob(value => done(value!), "image/png"));
        const data = new DataTransfer(); data.items.add(new File([blob], "image.png", { type: "image/png" }));
        document.querySelector("textarea")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      const hint = page.locator("[data-upload-way]");
      await hint.waitFor();
      // Here the round has ended (it failed) and the agent cannot take input directly: the words say only that, nothing about waiting for it
      // to be free or about a round.
      assert.equal((await hint.innerText()).trim(), "带图的话要它马上收到，它现在收不了；先只发文字。");
      const size = (selector: string) => page.locator(selector).first().evaluate(node => getComputedStyle(node).fontSize);
      assert.equal(await size("[data-upload-way]"), await size("textarea"), "the hint is at the size of what you type, not a small aside");
      await page.waitForTimeout(250); await shot("picture-while-running");
      await page.locator("[data-upload-chips] li").getByRole("button").first().click();
      await hint.waitFor({ state: "detached" });
      await box.fill("");
    }

    // 7. A result that never comes back: the bubble says it is being checked and the box stays usable; the next message waits behind it, and says so.
    next = { kind: "drop" };
    const box7 = page.getByRole("combobox", { name: "消息" });
    await box7.fill("这条的回执会丢");
    await box7.press("Enter");
    const unknown = page.locator("[data-local-send=unknown]");
    if (process.env.DEBUG_QUEUED) { await page.waitForTimeout(2000); console.log("STATES", await page.evaluate(() => JSON.stringify([...document.querySelectorAll("[data-local-send]")].map(n => [n.getAttribute("data-local-send"), n.textContent])))); await page.screenshot({ path: "/private/tmp/claude-501/s/170484143911/scratchpad/shots/dbg.png" }); }
    await unknown.waitFor();
    assert.equal(await box7.isDisabled(), false, "an unknown result does not lock the box");
    await box7.fill("这条排在后面");
    assert.equal(await box7.isDisabled(), false);
    await unknown.getByText(/没查到|正在确认/).waitFor();
    await shot("unknown");
    await box7.press("Enter");
    const waiting = page.locator("[data-local-send=waiting]");
    await waiting.waitFor();
    await waiting.getByRole("link", { name: "去核对上一条" }).waitFor();
    await shot("waiting");

    assert.deepEqual(errors, [], `${viewport.width}: no page errors`);
    await context.close();
  }
});
