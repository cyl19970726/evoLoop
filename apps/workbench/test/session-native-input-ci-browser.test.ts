// Built-app regression for the native question card (CI runs it): bound to its Session and one exact operation, a real click and arrow keys on its choices, and what is still unanswered.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { timelineAssistant, timelineMessage, timelinePage } from "./session-timeline-fixtures";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "93000001-0000-4000-8000-000000000001";
const sessionId = "93000002-0000-4000-8000-000000000002";
const sessionKey = `owned:${sessionId}`;
const requestId = "93000003-0000-4000-8000-000000000003";
const stamp = "2026-10-27T00:00:00.000Z";
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "fixture unavailable" };
const resources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));

test("native question stays bound to its Session and one exact operation, then distinguishes saved from resolved", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  let state: "pending" | "response_saved" | "resolved" = "pending";
  let outcome: "pending" | "submitted" = "pending";
  let version = 1;
  let wrongSession = false;
  let failSnapshot = false;
  let unknownPost = false;
  let postCount = 0;
  // The notice at the top of every page (等你处理的数目暂时无法判断) comes when this read fails. It takes height from the page, so it comes when the
  // test says, not seconds after loading: each page's read is held until then (holdImpacts before the page opens, failImpacts for the notice).
  let failImpacts!: () => void, impactsHeld!: Promise<void>;
  const holdImpacts = () => { impactsHeld = new Promise<void>(resolve => { failImpacts = resolve; }); };
  holdImpacts();
  const commandIds: string[] = [];
  let command: Record<string, unknown> | null = null;
  const nativeInput = () => ({ id: requestId, sessionId: wrongSession ? "other-session" : sessionId, version,
    turnId: "turn-1", itemId: "item-1", questions: [{ id: "choice", header: "方式", question: "请选择处理方式",
      isOther: true, options: [{ label: "采用当前布局", description: "按已确认布局继续" }, { label: "重新设计", description: "先调整预览" }] },
      { id: "scope", header: "范围", question: "这次改到哪里", isOther: false, options: [{ label: "只改对话页", description: "" }, { label: "连今天页一起", description: "" }] }],
    isBlocking: true, state, source: { kind: "run", runId: "93000004-0000-4000-8000-000000000004",
      operationId: "93000005-0000-4000-8000-000000000005", actorId: "operator",
      taskId: "93000006-0000-4000-8000-000000000006", taskRevisionId: "93000007-0000-4000-8000-000000000007" },
    canReply: state === "pending", reason: state === "resolved" ? "native_resolved" : null,
    response: state === "pending" ? null : { operationId: String(command?.operationId), actorId: "operator",
      answers: { choice: ["采用当前布局"] }, savedAt: stamp, attemptedAt: null,
      submittedAt: outcome === "submitted" ? stamp : null, outcome },
    createdAt: stamp, updatedAt: stamp });
  const unsupportedInput = () => ({ ...nativeInput(), id: "93000008-0000-4000-8000-000000000008",
    turnId: null, itemId: null, questions: [], isBlocking: false, state: "unavailable", source: null,
    canReply: false, reason: "unsupported", response: null });
  const snapshot = () => ({ session: { key: sessionKey, target: { kind: "owned", sessionId }, aliases: [], title: "原生提问测试会话",
    profile: null, kind: "owned", roles: [], membership: "current", membershipReason: "fixture", runtimeState: "busy", busy: true,
    currentTask: null, latestBusinessRun: null, lastProgressAt: null,
    capabilities: { observe: unavailable, send: { ...unavailable, mode: "unavailable" },
      open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable },
    source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata },
    observationCursor: "0", currentWork: null, assignments: [], roleTasks: [], queue: [], results: [], questions: [], activity: [],
    resources, metadata, nativeInputRequests: [nativeInput(), unsupportedInput()] });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/__fixture/set") {
      const next = url.searchParams.get("state");
      if (next === "pending" || next === "response_saved" || next === "resolved") state = next;
      if (url.searchParams.get("outcome") === "submitted") outcome = "submitted";
      wrongSession = url.searchParams.has("wrongSession"); failSnapshot = url.searchParams.has("failSnapshot");
      unknownPost = url.searchParams.has("unknownPost");
      res.end("ok"); return;
    }
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      let value: unknown = { items: [], nextCursor: null, metadata }, status = 200;
      if (url.pathname === "/api/session") value = { principal: { actorId: "operator", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === `${root}/impacts`) { await impactsHeld; status = 503; value = { message: "暂时不可读取" }; }
      else if (url.pathname === root) value = { id: projectId, title: "测试项目", createdAt: stamp };
      else if (url.pathname === "/api/commands" && req.method === "POST") {
        postCount++;
        let body = ""; for await (const chunk of req) body += chunk;
        command = JSON.parse(body) as Record<string, unknown>;
        commandIds.push(String(command.operationId));
        if (unknownPost) { req.socket.destroy(); return; }
        if (command.type === "session.input.reply" && command.inputRequestId === requestId && command.expectedVersion === version) {
          state = "response_saved"; version++;
          value = { status: "applied", operationId: command.operationId, entityId: requestId, version };
        } else { status = 409; value = { message: "错误的原生请求身份" }; }
      } else if (url.pathname === `${root}/session-work/${encodeURIComponent(sessionKey)}`) {
        if (failSnapshot) { status = 503; value = { message: "暂时不可读取" }; }
        else value = snapshot();
      } else if (url.pathname === `${root}/session-work/${encodeURIComponent(sessionKey)}/timeline`)
        // A long conversation, as the owner has: the question card sits at its end, below a column that scrolls.
        value = timelinePage(sessionKey, { title: "原生提问测试会话", entries: Array.from({ length: 24 }, (_, index) => index % 2
          ? timelineAssistant(`r${index}`, `第 ${index} 段回复：改好了，截图放在 PR 里。`, { turnId: `turn-${index}` })
          : timelineMessage(`m${index}`, `第 ${index} 段：再看一下对话页。`, { turnId: `turn-${index + 1}` })) });
      else if (url.pathname.endsWith("/timeline/updates")) value = { cursor: "0", resetRequired: false, entries: [], turns: [], freshness: "live", limitations: [] };
      else if (url.pathname.endsWith("/recovery")) { status = 404; value = { message: "无恢复记录" }; }
      else if (url.pathname.endsWith("/messages")) value = { items: [], nextCursor: null, metadata };
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
    }
    try {
      const file = /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname;
      const body = await readFile(join(dist, file));
      res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" }); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH
    ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 840 } });
  await page.goto(`${base}/p/${projectId}/runtime?session=${encodeURIComponent(sessionKey)}`);
  await page.getByLabel("访问令牌").fill("fixture-token");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("heading", { name: "原生提问测试会话" }).waitFor();
  const question = page.locator(".native-session-panel > .native-question-card");
  // 重新读取 sits in the agent's ⋯ menu; finished questions sit in the right column's details (a drawer on a phone).
  const reread = async () => { await page.locator("[data-agent-menu]").click(); await page.getByRole("menuitem", { name: /^重新读取/ }).click(); };
  const openDetails = async () => {
    await page.locator("[data-agent-menu]").click(); await page.getByRole("menuitem", { name: "运行环境与诊断" }).click();
    const records = page.getByRole("button", { name: "记录、来源与原始标识" }).last();
    await records.waitFor();
    if (await records.getAttribute("aria-expanded") !== "true") await records.click();
  };
  await question.getByText("请选择处理方式").waitFor();
  // DIAG (throwaway): open the details on a fresh page again and again, on a slowed machine, and say what happened when the history never comes.
  await page.addInitScript(() => {
    const log: string[] = ((window as any).__diag = []);
    const note = (s: string) => log.push(`${Math.round(performance.now())} ${s}`);
    const seen = new Set<Element>();
    const records = () => [...document.querySelectorAll("button")].filter(b => b.textContent?.includes("记录、来源与原始标识"));
    new MutationObserver(() => {
      const now = records();
      for (const b of now) if (!seen.has(b)) {
        seen.add(b); note(`records added #${now.indexOf(b)}/${now.length} ${b.getAttribute("aria-expanded")} float=${!!b.closest("[data-panel-floating],[role=dialog]")}`);
        new MutationObserver(() => note(`expanded=${b.getAttribute("aria-expanded")}`)).observe(b, { attributes: true, attributeFilter: ["aria-expanded"] });
      }
      for (const b of seen) if (!b.isConnected) { note("records removed"); seen.delete(b); }
    }).observe(document, { childList: true, subtree: true });
    for (const type of ["pointerdown", "click"]) document.addEventListener(type, e => {
      const t = e.target as Element;
      note(`${type} ${(t.closest("button,[role=menuitem]")?.textContent ?? t.tagName).slice(0, 24)} @${Math.round((e as MouseEvent).clientX)},${Math.round((e as MouseEvent).clientY)}`);
    }, true);
  });
  const cdp = await page.context().newCDPSession(page);
  const again = async () => {
    await page.reload();
    const token = page.getByLabel("访问令牌"), asked = question.getByText("请选择处理方式");
    await token.or(asked).first().waitFor();
    if (await token.isVisible()) { await token.fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click(); }
    await asked.waitFor();
  };
  for (const rate of [1, 4, 8]) {
    let failed = 0;
    for (let i = 0; i < 10; i++) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await again();
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await openDetails();
      const ok = await page.locator(".native-question-history").waitFor({ timeout: 6000 }).then(() => true, () => false);
      if (!ok && failed++ < 3) console.log(`DIAG-NATIVE fail rate=${rate} i=${i} ${JSON.stringify(await page.evaluate(() => ({ log: (window as any).__diag,
        buttons: [...document.querySelectorAll("button")].filter(b => b.textContent?.includes("记录、来源与原始标识")).map(b => ({ expanded: b.getAttribute("aria-expanded"), y: Math.round(b.getBoundingClientRect().y) })),
        history: document.querySelectorAll(".native-question-history").length })))}`);
      if (ok && i === 0) console.log(`DIAG-NATIVE ok rate=${rate} ${JSON.stringify(await page.evaluate(() => (window as any).__diag))}`);
    }
    console.log(`DIAG-NATIVE rate=${rate} failed=${failed}/10`);
  }
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await again();
  await openDetails();
  await page.locator(".native-question-history").waitFor();
  assert.equal(await page.locator(".native-question-history").count(), 1,
    "an unsupported zero-question record remains visible without hiding the replyable question");
  await page.keyboard.press("Escape");
  await question.getByText("请选择处理方式").waitFor();
  // A real click on a choice keeps the conversation in place: the column does not scroll away (it once went blank, the box with it).
  // The choice is brought into sight first: Playwright's own click scrolls the page to reach what it cannot see, which is not the reader.
  const where = (view: typeof page) => view.evaluate(() => {
    const box = [...document.querySelectorAll("[role=combobox]")].find(node => node.getAttribute("aria-label") === "消息")!.getBoundingClientRect();
    const column = document.querySelector(".session-conversation")!.getBoundingClientRect(), frame = document.querySelector(".session-workspace")!.getBoundingClientRect();
    return { box: [Math.round(box.top), Math.round(box.bottom)], column: Math.round(column.top), frame: [Math.round(frame.top), Math.round(frame.bottom)] };
  });
  const boxInSight = (at: Awaited<ReturnType<typeof where>>, why: string) =>
    assert.ok(at.box[0]! >= at.frame[0]! && at.box[1]! <= at.frame[1]!, `${why}: the whole box is in sight: ${JSON.stringify(at)}`);
  const settle = (view: typeof page) => view.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // Nothing in the page has moved or changed size for ten looks in a row, 20ms apart (folding, a late part, a notice).
  const still = (view: typeof page) => view.evaluate(() => new Promise<void>(resolve => {
    let last = "", same = 0;
    const timer = setInterval(() => {
      const now = [".session-workspace", ".session-conversation-scroll", ".session-composer-host", ".native-question-card", "[data-now-fold]"].map(name => {
        const node = document.querySelector(name), box = node?.getBoundingClientRect();
        return box ? [box.top, box.bottom, node!.scrollTop, node!.scrollHeight].join() : "";
      }).join("|");
      same = now === last ? same + 1 : 0; last = now;
      if (same >= 10) { clearInterval(timer); resolve(); }
    }, 20);
  }));
  const steady = async (view: typeof page, why: string, act: () => Promise<void>) => {
    const before = await where(view);
    boxInSight(before, `before ${why}`);
    await act();
    await settle(view);
    assert.deepEqual(await where(view), before, `${why}: the conversation and the box stay where they are`);
  };
  const press = async (view: typeof page, label: string) => {
    const choice = view.locator(".native-session-panel [data-question='choice'] label", { hasText: label });
    await choice.evaluate(node => { const list = node.closest(".session-conversation-scroll")!, box = node.getBoundingClientRect(), frame = list.getBoundingClientRect(); list.scrollTop += (box.top + box.bottom - frame.top - frame.bottom) / 2; });
    await still(view);
    // In sight and at rest, so this click scrolls nothing; it still checks that the choice is what gets the press.
    await steady(view, `a press on ${label}`, async () => {
      await choice.click();
      await view.locator(`[data-question='choice'] [role=radio][aria-checked=true][value='${label}']`).waitFor({ state: "attached" });
    });
  };
  // A notice comes at the top of the page and takes height from it: the page shows the whole box again.
  const notice = async (view: typeof page) => {
    failImpacts();
    await view.getByText("等你处理的数目暂时无法判断").waitFor();
    await view.waitForFunction(() => document.querySelector(".session-composer-host")!.getBoundingClientRect().bottom <= document.querySelector(".session-workspace")!.getBoundingClientRect().bottom + 1);
    await still(view);
  };
  const nameInList = (view: typeof page) => view.locator("[data-question='choice'] legend").evaluate(node => Math.round(node.getBoundingClientRect().top - node.closest(".session-conversation-scroll")!.getBoundingClientRect().top));
  // Where a question's name sits against the part of the conversation you can see (below the cards on top and the list's fade).
  const nameAt = (name: string) => page.locator(`[data-question='${name}'] legend`).evaluate(node => {
    const box = node.getBoundingClientRect(), list = node.closest(".session-conversation-scroll")!.getBoundingClientRect();
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), seenTop: Math.round(Math.max(list.top, 0) + 24), seenBottom: Math.round(Math.min(list.bottom, window.innerHeight)) };
  });
  const nameInSight = async (name: string, why: string) => { const at = await nameAt(name); assert.ok(at.top >= at.seenTop && at.bottom <= at.seenBottom, `${why}: ${JSON.stringify(at)}`); };
  assert.match(await question.locator("[data-questions-open]").innerText(), /还差 方式、范围/);
  // Nothing answered, 确认回答 pressed: the first question's name comes into sight (default motion; the move must not be cut short).
  await question.getByRole("button", { name: "确认回答" }).click();
  await question.locator("[data-question='choice'] [data-question-open]").waitFor();
  await page.waitForTimeout(1400);
  await nameInSight("choice", "nothing answered: the first question's name is in sight");
  if (process.env.EVOLOOP_AGENT_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.EVOLOOP_AGENT_SCREENSHOT_DIR, "question-none-answered-390.png") });
  assert.equal(postCount, 0, "nothing is sent while a question is open");
  // When a notice comes, the question stays where the reader was taken.
  // The list never moves under a hand: not within 1.5s of a press, nor with the pointer resting on a choice. The pointer leaves and that time passes
  // first, so what keeps the question in place is the reading place and not the hold.
  await page.mouse.move(1, 1);
  const leftAt = await page.evaluate(() => performance.now());
  await page.waitForFunction(at => performance.now() - at > 1500, leftAt);
  await notice(page);
  await nameInSight("choice", "after a notice at the top: the question the reader was taken to is still in sight");
  if (process.env.EVOLOOP_AGENT_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.EVOLOOP_AGENT_SCREENSHOT_DIR, "question-after-notice-390.png") });
  // Reading with the last message still showing above the question, the window gets taller: the page scrolls back by itself and
  // the conversation grows. What is being read keeps its place in the conversation; the page's own scroll is not made up for inside the list.
  const pageAt = () => page.evaluate(() => ({ page: document.querySelector(".session-workspace")!.scrollTop, list: document.querySelector(".session-conversation-scroll")!.clientHeight }));
  await question.evaluate(node => { const list = node.closest(".session-conversation-scroll")!; list.scrollTop += node.getBoundingClientRect().top - list.getBoundingClientRect().top - 50; });
  await settle(page);
  const readAt = await nameInList(page), low = await pageAt();
  await page.setViewportSize({ width: 390, height: 1250 });
  await page.waitForFunction(was => document.querySelector(".session-workspace")!.scrollTop < was.page && document.querySelector(".session-conversation-scroll")!.clientHeight > was.list, low);
  await settle(page);
  assert.ok(Math.abs(await nameInList(page) - readAt) <= 2, `a taller window: the question keeps its place in the conversation: ${readAt} → ${await nameInList(page)}`);
  await page.setViewportSize({ width: 390, height: 840 });
  await page.waitForFunction(was => document.querySelector(".session-conversation-scroll")!.clientHeight === was && document.querySelector(".session-composer-host")!.getBoundingClientRect().bottom <= document.querySelector(".session-workspace")!.getBoundingClientRect().bottom + 1, low.list);
  await settle(page);
  await press(page, "重新设计");
  if (process.env.EVOLOOP_AGENT_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.EVOLOOP_AGENT_SCREENSHOT_DIR, "question-clicked-390.png") });
  // In a choice group the arrow keys move and choose, as native radios do.
  await steady(page, "an arrow key", async () => {
    await page.keyboard.press("ArrowUp");
    await question.locator("[data-question='choice'] [role=radio][aria-checked=true][value='采用当前布局']").waitFor({ state: "attached" });
  });
  assert.equal(await page.locator("body").evaluate(element => element.scrollWidth <= window.innerWidth), true, "mobile workspace has no horizontal overflow");
  // The form says which questions are still open; pressing 确认回答 early marks them and sends nothing.
  assert.match(await question.locator("[data-questions-open]").innerText(), /^还差 范围$/);
  await question.getByRole("button", { name: "确认回答" }).click();
  await question.locator("[data-question='scope'] [data-question-open]").waitFor();
  await page.waitForTimeout(1400);
  await nameInSight("scope", "the first open question's name is in the part of the conversation you can see");
  assert.equal(await question.locator("[data-question='choice'] [data-question-open]").count(), 0, "an answered question is not marked");
  assert.equal(await question.locator("[data-question='scope']").getAttribute("aria-invalid"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.closest("[data-question]")?.getAttribute("data-question")), "scope", "focus goes to the first open question");
  assert.equal(postCount, 0, "nothing is sent while a question is open");
  if (process.env.EVOLOOP_AGENT_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.EVOLOOP_AGENT_SCREENSHOT_DIR, "question-open-390.png") });
  await question.getByText("只改对话页").click();
  await question.locator("[data-question-open]").waitFor({ state: "detached" });
  await question.getByRole("button", { name: "确认回答" }).click();
  await question.getByText("答复已保存").waitFor();
  assert.equal(postCount, 1, "one operation submits the exact native answer");
  assert.deepEqual((command?.answers as Record<string, string[]>), { choice: ["采用当前布局"], scope: ["只改对话页"] });
  assert.equal(command?.inputRequestId, requestId);
  assert.equal(command?.expectedVersion, 1);
  assert.equal(await question.getByRole("button", { name: "确认回答" }).count(), 0, "saved reply cannot be sent again");

  await fetch(`${base}/__fixture/set?state=response_saved&outcome=submitted`);
  await reread();
  await question.getByText("已发送，待结果").waitFor();

  await fetch(`${base}/__fixture/set?state=resolved`);
  await reread();
  await question.waitFor({ state: "detached" });
  await openDetails();   // one switch for the right column: press it only when closed
  await page.getByText("已结束的原生提问").waitFor();
  assert.equal(await question.count(), 0, "closed question leaves the active area");
  await page.keyboard.press("Escape"); // close the right drawer

  await fetch(`${base}/__fixture/set?state=pending&wrongSession=1`);
  await reread();
  await page.getByText("原生提问身份或状态无法核实").waitFor();
  assert.equal(await page.getByRole("button", { name: "确认回答" }).count(), 0, "foreign Session input cannot be answered");

  await fetch(`${base}/__fixture/set?state=pending&failSnapshot=1`);
  await reread();
  await page.locator(".native-session-panel .native-panel-warning").filter({ hasText: "暂时不可读取" }).first().waitFor();
  assert.equal(await page.getByRole("button", { name: "确认回答" }).count(), 0, "failed reread cannot enable answer");
  assert.equal(postCount, 1);

  await fetch(`${base}/__fixture/set?state=pending&unknownPost=1`);
  await reread();
  await question.getByText("请选择处理方式").waitFor();
  await question.getByText("采用当前布局").click();
  await question.getByText("只改对话页").click();
  await question.getByRole("button", { name: "确认回答" }).click();
  await question.getByText("连接中断或超时", { exact: false }).waitFor();
  assert.equal(await question.getByRole("button", { name: "确认回答" }).isDisabled(), true,
    "unknown result leaves the original operation for recovery and blocks resubmission");
  // Chrome may retry a POST when the socket closes before headers; every transport attempt must keep one operation ID.
  assert.equal(new Set(commandIds).size, 2, "unknown transport outcome never creates a new operation ID");

  // At 1440 too, a real click on a choice leaves the conversation where it is (the review saw the column scrolled by 1411 there).
  await fetch(`${base}/__fixture/set?state=pending`);
  holdImpacts();
  const wide = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await wide.goto(`${base}/p/${projectId}/runtime?session=${encodeURIComponent(sessionKey)}`);
  await wide.getByLabel("访问令牌").fill("fixture-token");
  await wide.getByRole("button", { name: "进入", exact: true }).click();
  const wideQuestion = wide.locator(".native-session-panel > .native-question-card");
  await wideQuestion.getByText("请选择处理方式").waitFor();
  await wide.waitForFunction(() => document.querySelector(".session-conversation-scroll")!.scrollTop > 0);
  await press(wide, "重新设计");
  // The notice at 1440: the page moves down, and what is being read keeps its place in the conversation.
  const wideAt = await nameInList(wide);
  await notice(wide);
  boxInSight(await where(wide), "a notice at 1440");
  assert.ok(Math.abs(await nameInList(wide) - wideAt) <= 2, `a notice at 1440: the question keeps its place in the conversation: ${wideAt} → ${await nameInList(wide)}`);
  await press(wide, "采用当前布局");
  if (process.env.EVOLOOP_AGENT_SCREENSHOT_DIR) await wide.screenshot({ path: join(process.env.EVOLOOP_AGENT_SCREENSHOT_DIR, "question-clicked-1440.png") });
  await wide.close();

  // On a phone, reading up folds the 现在 card, and what is being read stays where it is. The page has scrolled to show the box and scrolls back by itself
  // as the card folds. In a low window (667, 760, 800) it stays scrolled, and the list, at its least height, moves up without changing size; the last
  // window is made tall enough that the page is scrolled by about 70px, less than what folds away, so it runs out and the list grows.
  for (const height of [667, 760, 800, "70px"] as const) {
    holdImpacts();
    const phone = await browser.newPage({ viewport: { width: 390, height: height === "70px" ? 840 : height } });
    await phone.goto(`${base}/p/${projectId}/runtime?session=${encodeURIComponent(sessionKey)}`);
    await phone.getByLabel("访问令牌").fill("fixture-token");
    await phone.getByRole("button", { name: "进入", exact: true }).click();
    await phone.locator(".native-session-panel > .native-question-card").waitFor();
    await phone.waitForFunction(() => document.querySelector(".session-conversation-scroll")!.scrollTop > 0 && document.querySelector(".session-workspace")!.scrollTop > 0);
    await still(phone);
    if (height === "70px") {
      // Fonts differ between machines, so the window's height is found, not fixed: each extra pixel takes one off the page's own scroll.
      const scrolled = () => phone.evaluate(() => Math.round(document.querySelector(".session-workspace")!.scrollTop));
      for (let tries = 0; tries < 5 && Math.abs(await scrolled() - 70) > 3; tries++) {
        await phone.setViewportSize({ width: 390, height: phone.viewportSize()!.height + await scrolled() - 70 });
        await still(phone);
      }
      assert.ok(Math.abs(await scrolled() - 70) <= 3, `the page has scrolled by about 70px to show the box: ${await scrolled()}`);
    }
    const reading = () => phone.locator("[data-workspace-entry='message:m22']").evaluate(node => {
      const list = node.closest(".session-conversation-scroll")!, frame = list.getBoundingClientRect();
      return { top: Math.round(node.getBoundingClientRect().top), list: [Math.round(frame.top), Math.round(frame.bottom)] as const, page: Math.round(document.querySelector(".session-workspace")!.scrollTop) };
    });
    const atRest = await reading(), wheel = 150;
    await phone.mouse.move(195, (atRest.list[0] + atRest.list[1]) / 2);
    await phone.mouse.wheel(0, -wheel);
    await phone.locator("[data-now-fold=collapsed]").waitFor();
    await still(phone);
    const folded = await reading(), drift = folded.top - (atRest.top + wheel), seen = `${height}: ${JSON.stringify({ atRest, folded })}`;
    if (height === "70px") assert.equal(folded.page, 0, `the page scrolled back by itself as the card folded: ${seen}`);
    if (height === 667) assert.ok(folded.page > 0 && folded.page < atRest.page, `the page scrolled back and is still scrolled: ${seen}`);
    assert.ok(Math.abs(drift) <= 4, `folding the 现在 card moves what is being read by at most 4px: ${drift} at ${seen}`);
    assert.ok(folded.top >= folded.list[0] && folded.top < folded.list[1], `what is being read is still in sight at ${seen}`);
    await phone.close();
  }
});
