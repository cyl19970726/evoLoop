// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The browser to drive: the same variable as every other browser test (none downloads a browser).
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "31000001-0000-4000-8000-000000000001";
const roleId = "31000002-0000-4000-8000-000000000002";
const taskId = "31000003-0000-4000-8000-000000000003";
const ordinaryTaskId = "31000005-0000-4000-8000-000000000005";
const sessionTaskId = "31000006-0000-4000-8000-000000000006";
const sessionId = "31000007-0000-4000-8000-000000000007";
const ownedSessionKey = `owned:${sessionId}`;
const stamp = "2026-10-29T03:30:00.000Z";
const rawCognitionTitle = "Cognition: business result event 25deb2bf-f765-4258-b836-41b2d8502539";
const task = {
  projectId, id: taskId, version: 3, currentRevisionId: "31000004-0000-4000-8000-000000000004",
  title: rawCognitionTitle, content: "正文", contentDocumentId: taskId, contentRevisionId: taskId,
  kind: "research", acceptance: "确认", owner: roleId, state: "in_progress", createdAt: stamp,
};
const ordinaryTask = {
  projectId, id: ordinaryTaskId, version: 1, currentRevisionId: ordinaryTaskId,
  title: "普通首批任务", content: "正文", contentDocumentId: ordinaryTaskId, contentRevisionId: ordinaryTaskId,
  kind: "implementation", acceptance: "确认", owner: roleId, state: "todo", createdAt: stamp,
};

test("reconciliation overview hides empty review counts and maps cognition history to readable Chinese labels",
  { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE" }, async t => {
    const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
    const workStatusCalls: string[][] = [], sessionSnapshotCalls: string[] = [];
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/__fixture/work-status-calls") {
        res.end(JSON.stringify(workStatusCalls)); return;
      }
      if (url.pathname === "/__fixture/session-snapshot-calls") {
        res.end(JSON.stringify(sessionSnapshotCalls)); return;
      }
      if (url.pathname.startsWith("/api/")) {
        const root = `/api/projects/${projectId}`;
        let value: unknown = { items: [], nextCursor: null };
        if (url.pathname === "/api/session") value = {
          principal: { actorId: "reader", projectIds: [projectId], permissions: [] }, capabilities: {},
        };
        else if (url.pathname === root) value = { id: projectId, title: "现场回归项目", createdAt: stamp };
        else if (url.pathname === `${root}/tasks`) value = { items: [ordinaryTask], nextCursor: null };
        else if (url.pathname === `${root}/impacts`) value = [];
        else if (url.pathname === `${root}/orchestration/work-status`) {
          const requested = url.searchParams.get("taskIds")!.split(",");
          workStatusCalls.push(requested);
          const empty = { dispatchId: null, dispatchState: null, outcome: null, runId: null, runState: null,
            unsettledRunState: null, loopState: null, goalOutcome: null, stageDeliverable: null,
            sourceKind: null, sourceTaskId: null, sourceTaskTitle: null, decisionKind: null, decisionReason: null,
            useRequired: null, deliveryId: null, technicalResult: null, observationResult: null,
            observerKind: null, hasClosure: false, readyForAcceptance: false };
          value = { items: requested.map(id => id === taskId ? {
            taskId, cognition: true, dispatchId: "dispatch", dispatchState: "accepted", outcome: "delivered",
            runId: "run", runState: "completed", unsettledRunState: null, loopState: "active",
            goalOutcome: "完成真实闭环验收", stageDeliverable: null, sourceKind: "worker.outcome",
            sourceTaskId: null, sourceTaskTitle: rawCognitionTitle, decisionKind: null, decisionReason: null,
            useRequired: true, deliveryId: null, technicalResult: null, observationResult: null,
            observerKind: null, hasClosure: false, readyForAcceptance: false,
          } : { ...empty, taskId: id, cognition: false }) };
        }
        else if (url.pathname === `${root}/work-management/index`) value = {
          items: [{
            kind: "task", taskId, version: 3, currentRevisionId: task.currentRevisionId,
            workChangeSequence: 9, title: rawCognitionTitle, taskKind: "research", taskState: "in_progress",
            phase: "awaiting_delivery",
            nextAction: "核对 Run 终态与本人提交；缺交付时保留缺口，不猜结果",
            responsible: { kind: "role", id: roleId, label: "Role cognition" },
            assignment: null, latestRun: null, delivery: null, pendingImpactCount: 0, queueHold: null,
            goal: null, stage: null, plan: null, dependencies: [], dependencyVersion: 0, review: null,
            dates: { createdAt: stamp, businessChangedAt: stamp, startedAt: stamp,
              completedAt: null, observedAt: stamp },
            actionKey: `task:${taskId}:v3:awaiting_delivery:9`,
          }, {
            kind: "task", taskId: sessionTaskId, version: 2, currentRevisionId: sessionTaskId,
            workChangeSequence: 10, title: "核对产品文档交接", taskKind: "implementation",
            taskState: "in_progress", phase: "running", nextAction: "等待当前 Run 的真实终态",
            responsible: { kind: "session", id: sessionId, label: `受管 Session ${sessionId}` },
            assignment: { state: "accepted", targetKind: "owned", targetId: sessionId,
              recipientActorId: "product-docs-owner" },
            latestRun: { runId: "31000008-0000-4000-8000-000000000008", state: "running" },
            delivery: null, pendingImpactCount: 0, queueHold: null, goal: null, stage: null, plan: null,
            dependencies: [], dependencyVersion: 0, review: null,
            dates: { createdAt: stamp, businessChangedAt: stamp, startedAt: stamp,
              completedAt: null, observedAt: stamp },
            actionKey: `task:${sessionTaskId}:v2:running:10`,
          }],
          nextCursor: null, total: 2, counts: { awaiting_delivery: 1, running: 1, review_deferred: 0 },
          changeSequence: 9, observedAt: stamp, partial: false,
        };
        else if (url.pathname === `${root}/acceptance-relay/overview`) value = {
          work: null, observedAt: stamp, capacity: [{
            sessionId, roleId, sessionActorId: "product-docs-owner", cwd: "/tmp/evoloop",
            state: "ready", nativeThreadId: "thread-1", tenure: "temporary", isLeader: false,
            activeRuns: 0, pendingMessages: 0, queueEntries: 0, openAssignments: 0, openAcceptance: 0,
            persistedWorkIdle: true, missingCapabilities: [], readyForAcceptance: true,
          }, {
            sessionId: "31000009-0000-4000-8000-000000000009", roleId, sessionActorId: "qa-two",
            cwd: "/tmp/evoloop", state: "ready", nativeThreadId: "thread-2", tenure: "temporary",
            isLeader: false, activeRuns: 0, pendingMessages: 0, queueEntries: 0, openAssignments: 0,
            openAcceptance: 1, persistedWorkIdle: false, missingCapabilities: ["MESSAGE_GRANT_MISSING"],
            readyForAcceptance: false,
          }],
        };
        else if (url.pathname === `${root}/acceptance-relay/mine`) value = { items: [{
          projectId, relayId: "31000010-0000-4000-8000-000000000010", taskId,
          taskRevisionId: task.currentRevisionId, deliveryId: "31000011-0000-4000-8000-000000000011",
          stage: "candidate", scopeKey: "human-use", scopeDescription: "使用当前固定交付",
          entrypoint: null, publicationRef: null, version: 1, createdAt: stamp,
          readAt: null, observationId: null,
        }] };
        else if (url.pathname === `${root}/roles/${roleId}`) value = {
          projectId, id: roleId, proposal: { title: "cognition" },
        };
        else if (decodeURIComponent(url.pathname) === `${root}/session-work/${ownedSessionKey}`) {
          sessionSnapshotCalls.push(ownedSessionKey);
          value = { session: { key: ownedSessionKey, title: "Role cognition fallback",
            target: { kind: "owned", sessionId }, profile: { displayName: "产品文档" } } };
        }
        res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
      }
      try {
        const path = /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname;
        const body = await readFile(join(dist, path));
        res.writeHead(200, { "content-type":
          ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" } as Record<string, string>)[extname(path)] ??
          "application/octet-stream" });
        res.end(body);
      } catch { res.writeHead(404); res.end(); }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => { if (message.type() === "error") pageErrors.push(message.text()); });
    await page.goto(`${base}/p/${projectId}/work`);
    await page.getByLabel("访问令牌").fill("fixture-token");
    await page.getByRole("button", { name: "进入", exact: true }).click();
    // 对账摘要: phase counts above the table; empty review counts stay hidden.
    const counts = page.getByRole("main").locator('[aria-label="对账阶段计数"]');
    await counts.getByText("待交付 · 1").waitFor({ timeout: 8000 }).catch(async () => assert.fail(`counts missing: ${(await page.getByRole("main").innerText()).slice(0, 900)} errors=${pageErrors.join(" | ")}`));
    await counts.getByText("运行中 · 1").waitFor();
    assert.doesNotMatch(await counts.innerText(), /Leader 已暂缓|^\s*0\s*$/m);
    await page.getByRole("button", { name: /查看全项目的 Leader 对账/ }).click();
    const overview = page.locator("[data-leader-overview]");
    await overview.getByText("业务结果反馈 · 完成真实闭环验收").waitFor();
    await overview.getByText("历史判断记录 · 原任务责任见原任务").waitFor();
    await overview.getByText("智能体 · 产品文档").waitFor();
    const agentLink = overview.getByRole("link", { name: "打开智能体" });
    await agentLink.waitFor();
    // 排班 starts folded into one line saying the team as it is; opened, the capacity block is unchanged.
    assert.equal(await page.getByRole("heading", { name: "哪些阶段可以并行，谁还能接工作" }).count(), 0);
    await page.getByRole("button", { name: "团队现在：2 个智能体，1 个在跑；谁还能接工作" }).click();
    await page.getByRole("heading", { name: "哪些阶段可以并行，谁还能接工作" }).waitFor();
    await page.getByText("2 个智能体 · 1 个可接新验收 · 1 个已登记工作已清 · 1 个有能力缺项").waitFor();
    // The gap in words (capabilityGapText); the code itself is kept under 缺项原文.
    await page.getByText("缺：没有给验收者发消息的授权").waitFor();
    assert.equal(await page.getByText("MESSAGE_GRANT_MISSING", { exact: true }).count(), 1, "the code stays readable under 缺项原文");
    if (process.env.EVOLOOP_ACCEPTANCE_CAPACITY_SCREENSHOT)
      await page.screenshot({ path: process.env.EVOLOOP_ACCEPTANCE_CAPACITY_SCREENSHOT, fullPage: false });
    const text = await overview.innerText();
    assert.doesNotMatch(text, /Cognition:|Role cognition|25deb2bf|Role cognition fallback|Session|Leader/);
    assert.match(text, /待交付/);
    // The agent stays reachable by its exact key even though raw IDs are not printed.
    assert.equal((await agentLink.getAttribute("href"))?.split("&return=")[0], `/p/${projectId}/sessions?session=${encodeURIComponent(ownedSessionKey)}`);
    await page.waitForFunction(async () =>
      (await (await fetch("/__fixture/work-status-calls")).json() as string[][]).some(ids => ids.includes(
        "31000006-0000-4000-8000-000000000006")));
    const statusCalls = await (await fetch(`${base}/__fixture/work-status-calls`)).json() as string[][];
    assert.equal(statusCalls.some(ids => ids.includes(taskId)), true,
      "the cognition Leader row is absent from the ordinary Task first page and must be read separately");
    assert.equal((await (await fetch(`${base}/__fixture/session-snapshot-calls`)).json() as string[])
      .includes(ownedSessionKey), true);
    if (process.env.EVOLOOP_LEADER_OVERVIEW_SCREENSHOT)
      await page.screenshot({ path: process.env.EVOLOOP_LEADER_OVERVIEW_SCREENSHOT, fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await overview.evaluate(element => element.scrollWidth <= element.clientWidth), true);
    if (process.env.EVOLOOP_LEADER_OVERVIEW_MOBILE_SCREENSHOT)
      await page.screenshot({ path: process.env.EVOLOOP_LEADER_OVERVIEW_MOBILE_SCREENSHOT, fullPage: false });
    // The old inbox page is gone: its address opens 今天, whose acceptance row (待我验收, 候选验收 · scope, 安排于) overview-first-screen-ci-browser
    // checks, and three-spaces-ci-browser checks that the old addresses still open.
  });
