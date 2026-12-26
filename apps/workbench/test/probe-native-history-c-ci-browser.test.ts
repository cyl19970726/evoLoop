// Temporary probe, never merged: the first opening of 运行环境与诊断 on a phone, many times over (from the test of the native question card): bound to its Session and one exact operation, a real click and arrow keys on its choices, and what is still unanswered.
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

test("probe c: the first opening of the records row on a phone, CPU rate 8", {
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
  const watch = () => {
    const log: unknown[][] = (window as unknown as { __log: unknown[][] }).__log = [];
    const at = () => Math.round(performance.now());
    const name = (node: unknown) => {
      const element = node as Element | null, control = element?.closest?.("button,[role=menuitem]");
      return control ? (control.textContent ?? "").slice(0, 8) : `<${element?.tagName?.toLowerCase()} ${element?.closest?.("section[aria-label]")?.getAttribute("aria-label") ?? ""}>`;
    };
    for (const type of ["mousedown", "mouseup", "click"])
      document.addEventListener(type, event => log.push([at(), type, name(event.target), Math.round((event as MouseEvent).clientY)]), true);
    new MutationObserver(list => {
      for (const change of list) {
        const element = change.target as Element, text = (element.textContent ?? "").slice(0, 8);
        if (/记录|运行环境/.test(text)) log.push([at(), "expanded", text, element.getAttribute("aria-expanded")]);
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["aria-expanded"] });
    let last = "";
    const frame = () => {
      const button = [...document.querySelectorAll("button")].filter(node => node.textContent?.includes("记录、来源")).at(-1);
      if (button) {
        const card = document.querySelector(".session-usable-materials")?.getBoundingClientRect(), body = document.querySelector("[data-panel-body]");
        // button top, materials card top and height, the column's scroll, the column's top (the drawer sliding in)
        const now = [Math.round(button.getBoundingClientRect().top), card ? Math.round(card.top) : -1, card ? Math.round(card.height) : -1,
          body ? Math.round(body.scrollTop) : -1, body ? Math.round(body.getBoundingClientRect().top) : -1];
        if (now.join() !== last) { last = now.join(); log.push([at(), "at", now.join(" ")]); }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  const rounds = 100, lanes = 2, rate = 8;
  let next = 0;
  const count: Record<string, number> = { ok: 0 };
  const notes: string[] = [];
  const once = async (round: number) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 840 } });
    let stage = "load", outcome = "ok", detail = "";
    try {
      await context.addInitScript(watch);
      const page = await context.newPage();
      if (rate > 1) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
      try {
        await page.goto(`${base}/p/${projectId}/runtime?session=${encodeURIComponent(sessionKey)}`);
        await page.getByLabel("访问令牌").fill("fixture-token");
        await page.getByRole("button", { name: "进入", exact: true }).click();
        await page.getByRole("heading", { name: "原生提问测试会话" }).waitFor();
        await page.locator(".native-session-panel > .native-question-card").getByText("请选择处理方式").waitFor();
        stage = "menu";
        await page.locator("[data-agent-menu]").click(); await page.getByRole("menuitem", { name: "运行环境与诊断" }).click();
        const records = page.getByRole("button", { name: "记录、来源与原始标识" }).last();
        await records.waitFor();
        stage = "press";
        if (await records.getAttribute("aria-expanded") !== "true") await records.click({ timeout: 8000 });
        stage = "history";
        await page.locator(".native-question-history").waitFor({ timeout: 8000 });
      } catch (error) {
        outcome = stage; detail = String((error as Error).message).split("\n").filter(line => /intercepts|performing|Timeout/.test(line)).join(" ").replace(/class="[^"]*"/g, "").slice(0, 200);
        const log = await page.evaluate(() => (window as unknown as { __log: unknown[][] }).__log).catch(() => []);
        const open = await page.getByRole("button", { name: "记录、来源与原始标识" }).last().getAttribute("aria-expanded", { timeout: 1000 }).catch(() => "gone");
        if (notes.filter(note => note.startsWith(outcome)).length < 4) notes.push(`${outcome} round=${round} open=${open} ${detail} ${JSON.stringify(log.slice(-45))}`.slice(0, 2400));
      }
    } finally { count[outcome] = (count[outcome] ?? 0) + 1; await context.close(); }
  };
  await Promise.all(Array.from({ length: lanes }, async () => { while (next < rounds) await once(next++); }));
  // Always red, so that the repeat run prints this.
  assert.fail([`PROBE rate=${rate} rounds=${rounds} ${JSON.stringify(count)}`, ...notes.slice(0, 12)].join("\n"));
});
