// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// The Leader's page while it works: one send key and a 排队 / 插话 switch (对话与确认; it replaced b411de20's two buttons), each way followed by its own result line
// (已插入, 已排队, and 没有插入，已转排队 with the reason when the Turn changed); idle it has one 发送; another agent's
// page keeps the keys. EVOLOOP_AGENT_SCREENSHOT_DIR saves a screenshot per width.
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
const projectId = "96000001-0000-4000-8000-000000000001";
const id = (n: number) => `96000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const leaderId = id(2), workerId = id(3), runningMessageId = id(7), processingId = id(8);
const stamp = new Date(Date.now() - 64_000).toISOString();
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "未开放" };
const resources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));
const role = (n: number, title: string, templateKey: string | null) => ({ id: id(n), title, state: "active", roleClass: templateKey === "lead" ? "system" : "business", templateKey, responsibility: `${title}职责` });
function agent(sessionId: string, title: string, roles: ReturnType<typeof role>[], busy: boolean) {
  return { key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, aliases: [], title, profile: null, identity: null, kind: "owned", roles,
    membership: "current", membershipReason: "fixture", runtimeState: "ready", busy, currentTask: null, latestBusinessRun: null, lastProgressAt: stamp,
    capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "owned-conversation" },
      open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
      ordinaryExecution: { state: "unverified", reasonCode: "fixture", reason: "执行前仍须核验。", observedAt: stamp } },
    source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata };
}

test("the Leader's page offers 排队发送 and 插入当前这一轮 while it works, tells each result, and keeps one 发送 when idle", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const commands: Array<Record<string, unknown>> = [];
  const directInputs = new Map<string, Record<string, unknown>>();
  let capability: "steer" | "start" | "none" = "steer", running = true, changed = false;
  const requests: Array<Record<string, unknown>> = [];
  const currentWork = { id: id(30), revisionId: id(31), title: "核对任务", state: "in_progress", owner: "worker", relation: "accepted",
    source: { kind: "task", id: id(30), revision: null, evidence: "project-record", href: "" } };
  let busyOnce = false;
  let dispatching = false;
  const taskContext = () => ({ taskId: currentWork.id, taskRevisionId: currentWork.revisionId });
  const leader = agent(leaderId, "统筹", [role(20, "统筹", "lead")], true);
  const worker = agent(workerId, "前端实现", [role(21, "前端实现", null)], true);
  const directory = [leader, worker];
  const runningTurn = { id: "turn-2", state: "running", startedAt: stamp, completedAt: null,
    origin: { kind: "message", id: runningMessageId, taskId: null, taskRevisionId: null, initiatingActorId: "reader" } };
  const entries = [
    timelineMessage("first", "请安排今天的任务。", { turnId: "turn-1" }),
    timelineAssistant("reply-1", "好的，我先读调度板。", { turnId: "turn-1", author: { kind: "session", id: leaderId, label: "统筹" } }),
    timelineMessage(runningMessageId, "现在重排队列。", { turnId: "turn-2", state: "running" }),
    timelineTool("tool-3", "Command", "Command", "running", { turnId: "turn-2", freshness: "live" }),
  ];
  const receipt = (input: Record<string, unknown>, sessionId: string) => changed
    ? { projectId, sessionId, inputId: input.inputId, operationId: input.operationId, actorId: "reader", mode: "steer", source: { kind: "message", id: input.inputId, processingId: null },
      expectedTurnId: input.expectedTurnId, actualTurnId: null, nativeItemId: null, state: "rejected",
      reason: "TURN_CHANGED: the Turn changed before the input was added; saved as a queued ordinary message", queuedMessageId: input.inputId, version: 1, createdAt: stamp, updatedAt: stamp }
    : { projectId, sessionId, inputId: input.inputId, operationId: input.operationId, actorId: "reader", mode: input.expectedTurnId ? "steer" : "start",
      source: { kind: "message", id: runningMessageId, processingId }, expectedTurnId: input.expectedTurnId, actualTurnId: "turn-2", nativeItemId: "n", state: "accepted",
      reason: null, version: 2, createdAt: stamp, updatedAt: stamp };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      let value: unknown = { items: [], nextCursor: null, metadata }, status = 200;
      const body = async () => { let text = ""; for await (const chunk of req) text += String(chunk); return JSON.parse(text) as Record<string, unknown>; };
      const sessionOf = (path: string) => path.includes(leaderId) ? leaderId : workerId;
      if (url.pathname === "/api/session") value = { principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "发送方式测试项目", createdAt: stamp };
      else if (url.pathname === "/api/commands" && req.method === "POST") {
        const command = await body(); commands.push(command);
        value = { status: "applied", operationId: command.operationId, entityId: String(command.messageId ?? "x"), version: 1 };
      } else if (url.pathname.endsWith("/direct-input-capability")) {
        const selected = url.searchParams.get("taskId") === currentWork.id && url.searchParams.get("taskRevisionId") === currentWork.revisionId;
        value = !selected ? { available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_GRANT_MISSING", observedAt: stamp }
          : dispatching ? { available: false, mode: null, expectedTurnId: null, reasonCode: "SESSION_BUSY", observedAt: stamp }
          : capability === "steer"
        ? { available: true, mode: "steer", expectedTurnId: "turn-2", reasonCode: "READY_TO_STEER", observedAt: stamp }
        : capability === "start" ? { available: true, mode: "start", expectedTurnId: null, reasonCode: "READY_TO_START", observedAt: stamp }
          : { available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_STEER_DISABLED", observedAt: stamp };
      } else if (url.pathname.endsWith("/direct-inputs") && req.method === "POST") {
        const input = await body(); requests.push(input);
        if (busyOnce) { busyOnce = false; status = 409; value = { code: "SESSION_INPUT_BUSY", message: "busy" }; }
        else {
          const made = receipt(input, sessionOf(url.pathname)); directInputs.set(String(input.inputId), made); value = made; dispatching = false;
        }
      } else if (/\/direct-inputs\/[^/]+$/.test(url.pathname)) {
        const found = directInputs.get(url.pathname.split("/").at(-1)!);
        if (!found) { status = 404; value = { message: "Not found" }; } else value = found;
      } else if (url.pathname === `${root}/session-work`) value = { items: directory, nextCursor: null, observationCursor: "1", metadata,
        totals: { current: directory.length, historical: 0, unclassified: 0 }, attention: { unansweredQuestions: 0, pendingMessages: 0, pendingAcceptance: null, unclassifiedSessions: 0 } };
      else if (/\/session-work\/[^/]+$/.test(url.pathname)) { const self = url.pathname.includes(leaderId) ? leader : worker;
        value = { session: { ...self, busy: running, capabilities: { ...self.capabilities,
          send: { ...self.capabilities.send, available: running || dispatching } } }, observationCursor: "1", currentWork, assignments: [], roleTasks: [], queue: [], results: [], questions: [], activity: [], resources, metadata }; }
      else if (/\/session-work\/[^/]+\/timeline$/.test(url.pathname)) value = timelinePage(decodeURIComponent(url.pathname.split("/").at(-2)!), { title: "统筹", entries, pending: [],
        turns: [], liveTurns: running ? [runningTurn] : [], activeTurnId: running ? "turn-2" : null });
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
  const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH
    ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) }); t.after(() => browser.close());

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    capability = "steer"; running = true; changed = false; commands.length = 0; directInputs.clear();
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const open = async (sessionId: string, title: string) => {
      await page.goto(`${base}/p/${projectId}/sessions?${new URLSearchParams({ session: `owned:${sessionId}` })}`);
      if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) {
        await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
      }
      await page.getByRole("heading", { name: title }).waitFor();
    };
    await open(leaderId, "统筹");
    const box = page.getByRole("combobox", { name: "消息" });
    await box.waitFor();
    const way = page.getByRole("radiogroup", { name: "发送方式" });
    const sendKey = page.locator("[data-send-primary]").filter({ visible: true }).first();
    // Working, insert open: the switch with 排队 chosen, and one send key.
    await way.getByRole("radio", { name: "插话" }).waitFor();
    assert.equal(await way.getByRole("radio", { name: "排队" }).getAttribute("aria-checked"), "true");
    assert.equal(await way.getByRole("radio").count(), 2);
    assert.equal(await sendKey.getAttribute("aria-label"), "发送（排队）");
    const sizes = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, width: innerWidth,
      group: document.querySelector<HTMLElement>("[aria-label='发送方式']")!.getBoundingClientRect().right }));
    assert.ok(sizes.scrollWidth <= sizes.width && sizes.group <= sizes.width, `${viewport.width}: the switch and the send key fit ${JSON.stringify(sizes)}`);
    if (shots) await page.screenshot({ path: join(shots, `leader-two-buttons-${viewport.width}.png`) });
    // 插入当前这一轮: goes to the running Turn, and says 已插入.
    await box.fill("补充：先看 PR 346");
    await way.getByRole("radio", { name: "插话" }).click();
    assert.equal(await sendKey.getAttribute("aria-label"), "发送（插话）");
    await sendKey.click();
    await page.locator("[data-sent-result=inserted]").waitFor();   // while its turn runs the one receipt says 处理中; idle it says 已插入
    assert.equal(directInputs.size, 1);
    const inserted = [...directInputs.values()][0]!;
    assert.deepEqual(requests.at(-1)?.context, taskContext());
    assert.equal(inserted.expectedTurnId, "turn-2"); assert.equal(inserted.state, "accepted");
    assert.equal(await box.inputValue(), "", "an inserted message clears the draft");
    if (shots) await page.screenshot({ path: join(shots, `leader-inserted-${viewport.width}.png`) });
    // 排队: an ordinary message, and says 已排队.
    await box.fill("这一轮之后再看文档");
    await way.getByRole("radio", { name: "排队" }).click();
    await sendKey.click();
    await page.locator("[data-sent-result=queued]").getByText("已送达").waitFor();   // the bubble says 已送达 · 排在这一轮之后
    const posts = commands.filter(command => command.type === "session.message.post");
    assert.equal(posts.length, 1); assert.equal(posts[0]!.content, "这一轮之后再看文档");
    assert.equal(directInputs.size, 1, "queueing sends no direct input");
    // The Turn changed under the insert: no insert, one queued message, the reason, and the draft is gone.
    changed = true;
    await box.fill("刚好换了一轮");
    await way.getByRole("radio", { name: "插话" }).click();
    await sendKey.click();
    const converted = page.locator("[data-sent-result=converted]");
    await converted.getByText("没有插进这一轮，已转成排队").waitFor();
    assert.deepEqual(requests.at(-1)?.context, taskContext());
    assert.match(await converted.innerText(), /那一轮已经换了/);
    assert.equal(await box.inputValue(), "", "the saved text is not left in the box to be sent twice");
    assert.equal(commands.filter(command => command.type === "session.message.post").length, 1, "the page sent no second copy; the service saved the one queued message");
    if (shots) await page.screenshot({ path: join(shots, `leader-converted-${viewport.width}.png`) });
    // Idle: one 发送, no pair.
    changed = false; running = false; capability = "start";
    await open(leaderId, "统筹");
    await page.getByRole("button", { name: "发送", exact: true }).waitFor();
    assert.equal(await page.locator("[data-send-way]").count(), 0, "idle: no insert/queue pair");
    const send = page.getByRole("button", { name: "发送", exact: true });
    const attach = page.getByRole("button", { name: "关联当前任务", exact: true });
    const capabilityRead = (revision: string | null) => page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith("/direct-input-capability") && url.searchParams.get("taskRevisionId") === revision &&
        url.searchParams.get("taskId") === (revision ? currentWork.id : null);
    });
    await page.locator(".session-composer-host[data-enter=start]").waitFor();
    await box.fill("核对原输入依据");
    busyOnce = true;
    await send.click();
    await page.locator("[data-local-send=failed]").waitFor();   // a busy answer: a red bubble with 重发 (the original input id is kept)
    const original = requests.at(-1)!;
    assert.deepEqual(original.context, taskContext());
    await open(leaderId, "统筹");
    await page.locator(".session-composer-host[data-enter=start]").waitFor();
    // The words not sent yet are kept on this device (the draft), but never in sessionStorage where the input hook keeps its ids.
    assert.equal(await box.inputValue(), "核对原输入依据", "the unsent words come back after a reload");
    assert.ok(!await page.evaluate(() => JSON.stringify(sessionStorage).includes("核对原输入依据")));
    await box.fill("核对原输入依据");
    await Promise.all([capabilityRead(null), attach.click()]);
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("[aria-label=消息]")?.disabled === true);
    await Promise.all([capabilityRead(currentWork.revisionId), attach.click()]);
    await send.click();
    await page.locator("[data-sent-result=started]").waitFor();
    assert.deepEqual(requests.at(-1), original, "the same draft recovers its busy operation across reload");

    // The same selection stays checked while the session snapshot advances its revision *before* the retry.
    running = viewport.width === 390;
    capability = running ? "steer" : "start";
    await open(leaderId, "统筹");
    if (running) await way.getByRole("radio", { name: "插话" }).click();
    const firstSend = running ? page.getByRole("button", { name: "发送（插话）", exact: true }) : send;
    if (!running) await page.locator(".session-composer-host[data-enter=start]").waitFor();
    for (const advance of [false, true]) {
      const text = advance ? "忙碌期间自动换版" : "忙碌期间没有换版";
      await box.fill(text);
      busyOnce = true;
      await firstSend.click();
      await page.locator("[data-local-send=failed]").waitFor();   // a busy answer: a red bubble with 重发 (the original input id is kept)
      const attempt = requests.at(-1)!;
      assert.deepEqual(attempt.context, taskContext());
      assert.equal(attempt.expectedTurnId, running ? "turn-2" : null);
      const postsBeforeRetry = commands.filter(command => command.type === "session.message.post").length;
      if (advance) {
        dispatching = true;
        currentWork.revisionId = id(viewport.width);
        await capabilityRead(currentWork.revisionId);
      }
      await page.locator("[data-local-send=failed]").getByRole("button", { name: running ? "仍然插话重发" : "重发", exact: true }).click();
      await page.locator(running ? "[data-sent-result=inserted]" : "[data-sent-result=started]").last().waitFor();
      assert.deepEqual(requests.at(-1), attempt);
      assert.equal(commands.filter(command => command.type === "session.message.post").length, postsBeforeRetry);
    }
    if (!running) await page.locator(".session-composer-host[data-enter=start]").waitFor();
    await box.fill("办结后的新草稿");
    const sentBefore = await page.locator("[data-local-send]").count();
    await firstSend.click();
    await page.waitForFunction(count => document.querySelectorAll("[data-local-send]").length > count, sentBefore);
    await page.locator(running ? "[data-sent-result=inserted]" : "[data-sent-result=started]").last().waitFor();
    assert.deepEqual(requests.at(-1)?.context, taskContext());
    assert.notEqual(requests.at(-1)?.operationId, requests.at(-2)?.operationId);
    // Another agent's page works the same way: the default is to queue behind the turn, inserting is the switch's second way.
    running = true; capability = "steer";
    await open(workerId, "前端实现");
    await page.getByRole("combobox", { name: "消息" }).fill("补一句");
    await way.getByRole("radio", { name: "插话" }).waitFor();
    assert.equal(await way.getByRole("radio").count(), 2, "every agent's page has the same two ways");
    assert.equal(await sendKey.getAttribute("aria-label"), "发送（排队）", "the send key (Enter) is the safe default");
    assert.deepEqual(errors, [], `${viewport.width}: no page errors`);
    await context.close();
  }
});
