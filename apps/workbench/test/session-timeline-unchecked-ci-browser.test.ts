// Built-app regression for a saved one-to-one message before and after checking its native Item, and for sources that do not match.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { timelinePage, timelineStamp } from "./session-timeline-fixtures";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "94000001-0000-4000-8000-000000000001";
const sessionId = "94000002-0000-4000-8000-000000000002";
const roleId = "94000003-0000-4000-8000-000000000003";
const sessionKey = `owned:${sessionId}`;
const stamp = timelineStamp;
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "未开放" };
const resources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));
const role = { id: roleId, title: "模拟用户", state: "active", roleClass: "business", templateKey: null, responsibility: "模拟用户职责" };
const agent = { key: sessionKey, target: { kind: "owned", sessionId }, aliases: [], title: "模拟用户 · Codex 1", profile: null, identity: null, kind: "owned", roles: [role], membership: "current",
  membershipReason: "fixture", runtimeState: "ready", busy: false, currentTask: null, latestBusinessRun: null, lastProgressAt: stamp,
  capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "owned-conversation" }, open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
    ordinaryExecution: { state: "unverified", reasonCode: "fixture", reason: "执行前仍须核验。", observedAt: stamp } },
  source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata };
const entryBase = { turnId: "turn-16", nativeItemId: "input-16", nativeKind: "userMessage", occurredAt: stamp, observedAt: stamp, freshness: "persisted", truncated: false, state: "completed" };
const checked = { ...entryBase, id: "message:94000004-0000-4000-8000-000000000004", kind: "message", role: "input",
  phase: "unknown", body: "【验收样本】第 16 条", clientId: null, author: { kind: "actor", id: "acceptance-sender", label: "acceptance-sender" },
  origin: { kind: "message", id: "94000004-0000-4000-8000-000000000004", taskId: null, taskRevisionId: null, initiatingActorId: "acceptance-sender" } };
const unchecked = { ...checked, inputBinding: "unchecked" };
const unresolved = (n: number, label: string, body: string) => ({ ...entryBase, id: "native:thread:turn-" + n + ":input-" + n,
  turnId: "turn-" + n, nativeItemId: "input-" + n, kind: "notice", author: { kind: "native", id: null, label: "原生输入" }, origin: null,
  label, body });
const multiple = unresolved(17, "原生输入对应多个业务来源", "同一原生轮次对应多条业务记录，无法核实这条输入的发送者。");
const conflict = unresolved(18, "标识冲突的原生输入", "原生输入的标识互相冲突，无法核实发送者。");
const savedOnly = (turnId: string, id: string) => ({ ...checked, id: "message:" + id, turnId, nativeItemId: null, nativeKind: null,
  origin: { ...checked.origin, id }, body: "单独保存的正文 " + id });

test("the conversation shows the saved sender and body with a check marker only when the records agree", {
  skip: !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  assert.ok(modulePath, "the built-app browser test needs Playwright");
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const itemReads: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const root = `/api/projects/${projectId}`;
    const json = (value: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/session") return json({ principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} });
      if (url.pathname === root + "/members") return json({ projectId, status: "available", source: "local_identities",
        identityFile: "unchanged", items: [{ actorId: "acceptance-sender", identityKind: "agent", displayName: "样本发送者" }] });
      if (url.pathname === root) return json({ id: projectId, title: "核对测试项目", createdAt: stamp });
      if (url.pathname === `${root}/sessions/${sessionId}/direct-input-capability`) return json({ available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_DISABLED", observedAt: stamp });
      if (url.pathname === `${root}/session-work`) return json({ items: [agent], nextCursor: null, observationCursor: "1", metadata,
        totals: { current: 1, historical: 0, unclassified: 0 }, attention: { unansweredQuestions: 0, pendingMessages: 0, pendingAcceptance: null, unclassifiedSessions: 0 } });
      if (url.pathname === `${root}/session-work/${encodeURIComponent(sessionKey)}`) return json({ session: agent, observationCursor: "1", currentWork: null,
        assignments: [], roleTasks: [], queue: [], results: [], questions: [], activity: [], resources, metadata });
      if (url.pathname === `${root}/session-work/${encodeURIComponent(sessionKey)}/timeline/items/input-16`) { itemReads.push(url.search); return json(checked); }
      if (url.pathname === `${root}/session-work/${encodeURIComponent(sessionKey)}/timeline`) return json(timelinePage(sessionKey, {
        title: agent.title, entries: [unchecked, multiple, conflict] as never,
        pending: [savedOnly("turn-17", "saved-a"), savedOnly("turn-17", "saved-b"), savedOnly("turn-18", "saved-c")] as never,
      }));
      if (url.pathname.endsWith("/timeline/updates")) return json({ cursor: "1", resetRequired: false, entries: [], turns: [], freshness: "live", limitations: [], activeTurnId: null });
      if (url.pathname.endsWith("/recovery")) return json({ message: "无恢复记录" }, 404);
      if (url.pathname === `${root}/runtime`) return json({ available: true, error: null, allowedCwds: [], grants: [] });
      return json({ items: [], nextCursor: null, metadata });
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
  const shots = process.env.EVOLOOP_TIMELINE_VERIFICATION_SCREENSHOTS;
  for (const width of [1440, 390]) {
    itemReads.length = 0;
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    try {
      await page.goto(`${base}/p/${projectId}/sessions?session=${encodeURIComponent(sessionKey)}`);
      await page.getByLabel("访问令牌").fill("fixture-token");
      await page.getByRole("button", { name: "进入", exact: true }).click();
      const timeline = page.locator(".unified-session-timeline");
      const input = timeline.locator('[data-workspace-entry="' + unchecked.id + '"]');
      const marker = input.locator("[data-input-binding-check]");
      await input.getByText(checked.body, { exact: true }).waitFor();
      assert.equal(await marker.getByText("原生对应待核对", { exact: true }).count(), 1);
      assert.equal(await input.getByText(checked.body, { exact: true }).isVisible(), true);
      assert.equal(await input.getByText("样本发送者", { exact: true }).isVisible(), true);
      assert.equal(await input.getByText(/这条输入的来源还在核对/).count(), 0);

      for (const notice of [multiple, conflict]) {
        const entry = timeline.locator('[data-workspace-entry="' + notice.id + '"]');
        await entry.getByText(notice.body, { exact: true }).waitFor();
        assert.equal(await timeline.locator('[data-round-source][data-turn-id="' + notice.turnId + '"]').count(), 0);
        assert.equal(await entry.getByText(/acceptance-sender|样本发送者|单独保存的正文/).count(), 0);
        if (shots) await entry.screenshot({ path: join(shots, notice.turnId + "-" + width + ".png") });
      }
      if (shots) await input.screenshot({ path: join(shots, "unchecked-" + width + ".png") });
      assert.deepEqual(itemReads, [], "nothing was read on demand until asked");
      await input.getByRole("button", { name: "查看来源" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText(checked.body, { exact: true }).waitFor();
      await marker.waitFor({ state: "detached" });
      assert.equal(await input.getByText(checked.body, { exact: true }).isVisible(), true);
      assert.equal(itemReads.length, 1, "opening the source checked that one Item");
      assert.match(itemReads[0]!, /turnId=turn-16/);
    } finally { await page.close(); }
  }
});
