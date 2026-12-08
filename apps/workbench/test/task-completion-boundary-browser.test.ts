// Opt-in built-app regression. All IDs and API responses below are synthetic fixture data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "97000001-0000-4000-8000-000000000001";
const taskId = "97000002-0000-4000-8000-000000000002";
const revisionId = "97000003-0000-4000-8000-000000000003";
const developerRoleId = "97000004-0000-4000-8000-000000000004";
const developerSessionId = "97000005-0000-4000-8000-000000000005";
const qaSessionId = "97000006-0000-4000-8000-000000000006";
const stamp = "2026-11-05T00:00:00.000Z";
const title = "合成夹具 · 核对验收责任";
const nextAction = "由 QA 核对当前交付并记录验收结论";
const task = { projectId, id: taskId, version: 2, currentRevisionId: revisionId,
  title, content: "合成夹具正文", contentDocumentId: taskId, contentRevisionId: revisionId,
  kind: "implementation", acceptance: "QA 核对交付", owner: developerRoleId,
  state: "in_progress", createdAt: stamp };
const timing = { createdAt: stamp, publication: { at: stamp, source: "task" },
  current: { stage: "awaiting_acceptance", startedAt: stamp, endedAt: null, elapsedMs: null,
    source: null, waitingFor: { kind: "consumer", id: qaSessionId } },
  rounds: [], latestEffectiveProgress: null, executionActivity: null, observedAt: stamp };
const projection = { kind: "task", taskId, version: 2, currentRevisionId: revisionId,
  workChangeSequence: 7, title, taskKind: "implementation", taskState: "in_progress",
  phase: "awaiting_acceptance", nextAction,
  responsible: { kind: "session", id: qaSessionId, label: "QA Session · 当前验收负责人" },
  // This accepted assignment is retained as history; it is not the current QA responsibility.
  assignment: { state: "accepted", targetKind: "owned", targetId: developerSessionId,
    recipientActorId: "developer" },
  latestRun: null, delivery: null, pendingImpactCount: 0, queueHold: null,
  goal: null, stage: null, plan: null, dependencies: [], dependencyVersion: 0, review: null,
  dates: { createdAt: stamp, businessChangedAt: stamp, startedAt: stamp,
    completedAt: null, observedAt: stamp }, timing,
  actionKey: `task:${taskId}:v2:awaiting_acceptance:7` };

// Task b5993311: the Task page reads back the completion boundary and whether it is met now (the repository's fact, not the closer's).
const completionState = { met: false as boolean | null };
const completionNow = () => ({ boundary: "merged", met: completionState.met, pullRequest: 12, head: "a".repeat(40), fact: null,
  reason: completionState.met === true ? "边界是 merged：PR #12 已合并进主干（头提交已在主干上）" : completionState.met === false ? "边界是 merged：PR #12 还没有合并进主干（头提交不在主干上）" : "边界是 merged：PR #12 的合并状态读不到，不能判断（仓库里没有头提交）" });

test("ordinary Task row, right-column facts and the full task use current QA responsibility", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      // Fixture is read-only. A browser mutation cannot reach any production service.
      if (req.method !== "GET") { res.writeHead(405); res.end(); return; }
      const root = `/api/projects/${projectId}`;
      let value: unknown = { items: [], nextCursor: null };
      if (url.pathname === "/api/session") value = {
        principal: { actorId: "reader", projectIds: [projectId], permissions: [] }, capabilities: {},
      };
      else if (url.pathname === root) value = { id: projectId, title: "合成夹具项目", createdAt: stamp };
      else if (url.pathname === `${root}/tasks`) value = { items: [task], nextCursor: null };
      else if (url.pathname === `${root}/tasks/${taskId}`) value = {
        task, revision: { ...task, id: revisionId, taskId, actorId: "fixture", reason: "synthetic", createdAt: stamp },
        basis: null, links: [], impacts: [], decisions: [], judgements: [],
        proposal: { projectId, taskId, taskRevisionId: revisionId, stageId: null, consumer: "qa", useRequired: true, acceptanceMode: "independent_agent", completionBoundary: "merged", evidence: "", stopCondition: "", createdAt: stamp },
        completion: completionNow(),
        deliveries: [], observations: [], closures: [],
      };
      else if (url.pathname === `${root}/tasks/${taskId}/attention`) value = {
        followUp: null, followUpHistory: [], items: [], itemsNextCursor: null,
      };
      else if (url.pathname === `${root}/references/tasks/${taskId}`) value = [];
      else if (url.pathname === `${root}/impacts`) value = [];
      else if (url.pathname === `${root}/orchestration/work-status`) value = {
        items: [{ taskId, cognition: false, hasClosure: false, readyForAcceptance: false }],
      };
      else if (url.pathname === `${root}/work-management/index`) value = {
        items: [projection], nextCursor: null, total: 1, counts: { awaiting_acceptance: 1 },
        changeSequence: 7, observedAt: stamp, partial: false,
      };
      else if (url.pathname === `${root}/work-management/tasks/${taskId}`) value = projection;
      else if (url.pathname === `${root}/roles/${developerRoleId}`) value = {
        projectId, id: developerRoleId, proposal: { title: "功能开发职责" },
      };
      else if (decodeURIComponent(url.pathname) === `${root}/session-work/owned:${qaSessionId}/profile`) value = {
        projectId, target: { kind: "owned", sessionId: qaSessionId }, version: 1, displayName: "当前验收负责人", purpose: null,
        membership: "current", tenure: "resident", actorId: "lead", reason: "fixture", updatedAt: stamp,
      };
      else if (decodeURIComponent(url.pathname) === `${root}/session-work/owned:${developerSessionId}/profile`) value = {
        projectId, target: { kind: "owned", sessionId: developerSessionId }, version: 1, displayName: "功能开发", purpose: null,
        membership: "current", tenure: "resident", actorId: "lead", reason: "fixture", updatedAt: stamp,
      };
      else if (decodeURIComponent(url.pathname) === `${root}/session-work/owned:${qaSessionId}`) value = {
        session: { key: `owned:${qaSessionId}`, title: "QA 会话", target: { kind: "owned", sessionId: qaSessionId },
          profile: { displayName: "当前验收负责人" } },
      };
      else if (decodeURIComponent(url.pathname) === `${root}/session-work/owned:${developerSessionId}`) value = {
        session: { key: `owned:${developerSessionId}`, title: "开发 Session",
          target: { kind: "owned", sessionId: developerSessionId },
          profile: { displayName: "功能开发" } },
      };
      // Not bound to a concrete agent in this fixture — null, not the generic {items:[]} default, so the right
      // column reads it as settled ("尚未绑定具体的智能体") instead of being stuck on "正在核对承接的智能体…" forever.
      else if (url.pathname === `${root}/tasks/${taskId}/assignment`) value = null;
      // 关联文档's 主正文 row reads this (task.contentDocumentId === taskId); same reasoning — a real document,
      // not the generic default, so the row settles on a title instead of staying on "正在读取文档名称…".
      else if (url.pathname === `${root}/documents/${taskId}`) value = {
        document: { projectId, id: taskId, title, version: 1, currentRevisionId: revisionId, adoptedRevisionId: null, kind: null, status: "published" },
        current: { projectId, documentId: taskId, id: revisionId, body: "合成夹具正文", format: "markdown", mediaType: "text/markdown",
          originalName: title, payloadRef: null, entrypoint: null, assetsManifest: [], contentHash: "fixture", author: "fixture",
          createdAt: stamp, previousRevisionId: null, reason: "synthetic" },
        adopted: null,
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value)); return;
    }
    const file = join(dist, /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname);
    if (!file.startsWith(`${dist}/`)) { res.writeHead(404); res.end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript",
        ".css": "text/css" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // Software raster, one thread, no LCD/subpixel text AA: otherwise two runs' screenshots differ byte for byte
  // (GPU/partial raster and subpixel glyph positioning round differently from run to run).
  const rasterFlags = ["--disable-gpu", "--disable-gpu-rasterization", "--disable-partial-raster", "--disable-skia-runtime-opts",
    "--disable-lcd-text", "--disable-font-subpixel-positioning", "--force-color-profile=srgb", "--disable-threaded-animation",
    "--disable-threaded-scrolling", "--disable-checker-imaging", "--run-all-compositor-stages-before-draw", "--num-raster-threads=1"];
  const browser = await chromium.launch({ headless: true, args: rasterFlags,
    ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH
      ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  // Fixed, so a relative-time read elsewhere in the shell does not drift between two runs' screenshots.
  await page.clock.setFixedTime(stamp);
  // No transitions, animations or blinking caret: otherwise the frame caught at screenshot time is a coin flip.
  await page.addInitScript(style => {
    document.addEventListener("DOMContentLoaded", () => { const el = document.createElement("style"); el.textContent = style; document.head.append(el); });
  }, "*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important;scroll-behavior:auto!important}");
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  // The task page's own reads (修订与分派记录, 承接的智能体, each 关联文档 row) are independent of the completion-boundary
  // one this test waits on above; a screenshot taken right after that alone can still catch them mid-"正在读取…".
  // Only on-screen text counts: an inactive tab's own unrelated reads (依据与影响 etc.) can sit unread forever
  // without showing in this screenshot, and must not block it.
  const settled = (page: Awaited<ReturnType<typeof browser.newPage>>) => page.waitForFunction(() => ![...document.querySelectorAll("*")].some(el => {
    if (el.children.length !== 0 || !/正在读取|正在核对/.test(el.textContent || "")) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }));
  await page.goto(`${base}/p/${projectId}/work`);
  await page.getByLabel("访问令牌").fill("fixture-token");
  await page.getByRole("button", { name: "进入", exact: true }).click();

  // Table view (center): the row's 谁在做 is the concrete assignment; 现在卡在谁手里 is the task page's own sentence; its next action is the current projection's.
  const row = page.locator('main tbody[data-group="business"]').getByRole("row").filter({ hasText: title });
  await row.getByRole("button", { name: title }).waitFor();
  await row.getByText("待验收", { exact: true }).waitFor();
  await row.locator("[data-owner-cell]").getByText("功能开发").waitFor();
  assert.doesNotMatch(await row.locator("[data-owner-cell]").innerText(), /已接受|回执/);
  assert.match(await row.locator("[data-task-responsibility]").innerText(), /验收/);
  const columns = page.locator('main summary[aria-label="列设置"]');
  await columns.click();
  await page.getByLabel("下一动作", { exact: true }).check();
  // The next step is the workbench's own words for the phase, never the server's text for agents.
  assert.match(await row.locator("[data-next-cell]").innerText(), /等验收者核对交付与实际使用/);
  assert.doesNotMatch(await row.locator("[data-next-cell]").innerText(), new RegExp(nextAction));
  await columns.click();

  // Selecting the row shows its facts in the right column, which names the current QA responsibility.
  await row.getByRole("button", { name: title }).click();
  const panel = page.getByRole("complementary", { name: "右栏" });
  const facts = panel.locator(`[data-task-facts="${taskId}"]`);
  const next = facts.locator('[aria-label="状态与下一步"]');
  await next.getByText("智能体 · 当前验收负责人").waitFor();
  assert.match(await next.innerText(), /待验收[\s\S]*等验收者核对交付与实际使用[\s\S]*智能体 · 当前验收负责人/);
  assert.doesNotMatch(await next.innerText(), new RegExp(`${nextAction}|${qaSessionId}|QA Session`));
  assert.doesNotMatch(await next.innerText(), /功能开发|开发 Session/);
  const mainBox = await page.getByRole("main").boundingBox();
  const panelBox = await panel.boundingBox();
  assert.ok(mainBox && panelBox && panelBox.x >= mainBox.x + mainBox.width - 1, "the facts are to the right of the table");
  assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [1440, 900]);

  // The full task: open it, unfold 当前工作与安排 and read the 完成边界 line (1440x900), then the same after the PR is merged and when it cannot be read.
  await facts.getByRole("link", { name: "打开任务" }).click();
  await page.getByRole("heading", { level: 1, name: title }).waitFor();
  await page.locator("[data-task-diagnostics] > summary").click();
  const fold = page.locator(`[data-task-page="${taskId}"] details#task-timing`);
  await fold.locator(":scope > summary").click();
  const boundary = fold.locator("[data-completion-boundary]");
  await boundary.waitFor();
  assert.equal(await boundary.getAttribute("data-completion-boundary"), "merged");
  assert.equal(await boundary.getAttribute("data-completion-met"), "false");
  assert.match(await boundary.locator("xpath=..").innerText(), /未满足：PR #12 还没有合并进主干[\s\S]*关闭者自报“已合并”无效/);
  if (process.env.EVOLOOP_COMPLETION_SCREENSHOT_DIR) { await fold.scrollIntoViewIfNeeded(); await settled(page); await page.screenshot({ path: `${process.env.EVOLOOP_COMPLETION_SCREENSHOT_DIR}/task-completion-unmet-1440.png` }); }
  completionState.met = true;
  await page.reload(); await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: title }).waitFor();
  await page.locator("[data-task-diagnostics] > summary").click();
  await page.locator(`[data-task-page="${taskId}"] details#task-timing > summary`).click();
  const met = page.locator(`[data-task-page="${taskId}"] [data-completion-boundary]`);
  await met.waitFor();
  assert.equal(await met.getAttribute("data-completion-met"), "true");
  assert.match(await met.locator("xpath=..").innerText(), /已满足：PR #12 已合并进主干[\s\S]*仓库读到的事实/);
  if (process.env.EVOLOOP_COMPLETION_SCREENSHOT_DIR) { await met.scrollIntoViewIfNeeded(); await settled(page); await page.screenshot({ path: `${process.env.EVOLOOP_COMPLETION_SCREENSHOT_DIR}/task-completion-met-1440.png` }); }
  completionState.met = null;
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});
