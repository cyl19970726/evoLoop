// Built workbench, normal navigation, and the five sections of the daily report.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright-core";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const shots = process.env.EVOLOOP_TODAY_REPORT_SCREENSHOT_DIR;
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

test("daily report shows current decisions, milestones and real waiting parties at both widths", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const { projectId, token, actorId, agents, roles } = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const { opinionTask, projection, stageProjection, taskDetail, workIndex } = await import(pathToFileURL(`${fixtureDir}/work.mjs`).href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());

  const routeBase = `**/api/projects/${projectId}`;
  const key = (n: number) => `8f000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const into = (n: number, title: string) => ({ stageId: key(n), shortName: title, deliverable: title, dueOn: null });
  const active = into(1, "检查新版日报");
  const review = into(2, "完成首批核对");
  const idle = into(3, "登记后续范围");
  const achieved = into(4, "首次交付");
  const needsReview = into(10, "负责人每日评估");
  const noReviewer = into(11, "新模型评估");
  const reviewMethod = "谁查：需求会话核对证据。本次回看由需求会话发起。项目负责人收到证据后判断是否达标。样本：每日评估文档。";
  const reviewDeclarations = ["需求会话负责发起本次回看。", "需求会话是本次回看的发起人。", "本次回看由 release-ready 小组发起。"];
  const reviewExamples = reviewDeclarations.map(sentence => reviewMethod.replace("本次回看由需求会话发起。", sentence));
  const historicalMethod = "上次回看，需求会话核对了每日评估样本。\n本次回看的安排尚未登记。";

  const dated = "2026-12-10";
  const now = new Date("2026-12-06T11:00:00+08:00");
  const later = "2026-12-07T11:00:00+08:00";
  const digest = "每天能看懂下一责任";
  const original = projection(opinionTask);
  const candidate = { ...original, stage: active, reader: { kind: "opinion", consumer: actorId }, responsible: { kind: "user", id: actorId, label: "使用者" } };
  const next = { ...original, stage: active, taskId: key(5), delivery: null, title: "分工组按约回看", phase: "running",
    responsible: { kind: "session", id: agents.dev.sessionId, label: "功能开发" } };
  const clone = (n: number, fields: Json) => {
    const taskId = key(n), currentRevisionId = key(n + 1);
    return { ...candidate, taskId, currentRevisionId, delivery: { ...candidate.delivery, taskRevisionId: currentRevisionId }, ...fields };
  };
  const taskWait = clone(6, { title: "建议已落实，等分工回看 stage_overdue", stage: review,
    reader: { kind: "followed", nextTask: { id: next.taskId, title: next.title, state: "open" }, nextCheckAt: later } });
  const timeWait = clone(7, { title: "阶段数字到时复核", stage: active });
  const closed = clone(8, { title: "Leader 每日排程对账", stage: achieved, taskState: "done", timing: undefined, dates: { completedAt: now.toISOString() } });
  const returnedAt = "2026-12-06T03:00:00Z";
  const returnedId = key(80);
  const returnedInterval = { stage: "rework", startedAt: returnedAt, source: { kind: "observation", id: returnedId }, waitingFor: { kind: "role", id: null } };
  const returned = clone(31, { title: "#699 发布后核验：长时间卡住告警、解除与去重", phase: "rework", reader: null, responsible: { kind: "consumer", id: "dev-impl" },
    timing: { current: returnedInterval, rounds: [{ intervals: [returnedInterval] }], createdAt: "2026-12-06T00:00:00Z" } });
  const scheduled = clone(34, { title: "每天核对发布", taskState: "todo", phase: "ready", delivery: null, reader: null });
  const role = { kind: "role", id: roles.dev.id, label: roles.dev.title };
  const parked = clone(37, { title: "等候分派达两天", taskState: "todo", phase: "unassigned", delivery: null, reader: null, responsible: role,
    timing: { ...candidate.timing, current: { ...candidate.timing.current, stage: "unassigned", startedAt: "2026-12-04T03:00:00Z",
      waitingFor: role, elapsedMs: 172_800_000 }, rounds: [] } });
  const queued = clone(41, { title: "排入功能开发的任务", taskState: "todo", phase: "unassigned", delivery: null, reader: null,
    assignment: null, latestRun: null, sessionLine: { sessionId: agents.dev.sessionId, state: "queued" },
    timing: { ...candidate.timing, current: { ...candidate.timing.current, stage: "unassigned", elapsedMs: 600_000,
      startedAt: "2026-12-06T02:50:00Z", waitingFor: { kind: "leader", id: null } }, rounds: [] } });
  const toAccept = clone(43, { title: "核对本轮交付", responsible: { kind: "consumer", id: "dev-check" }, reader: null });
  const toClose = clone(45, { title: "验收通过等关闭", phase: "awaiting_close", reader: null, responsible: { kind: "leader", id: null },
    timing: { ...candidate.timing, current: { ...candidate.timing.current, startedAt: "2026-12-05T03:00:00Z", elapsedMs: 86_400_000 },
      latestEffectiveProgress: null, rounds: [] }, dates: { ...candidate.dates, createdAt: "2026-12-05T03:00:00Z" } });
  const unrecorded = clone(47, { title: "没有登记接手方", phase: "unassigned", taskState: "todo", delivery: null, reader: null,
    responsible: { kind: "unknown", id: null }, assignment: null });
  const assigned = clone(49, { title: "已分派等本人接手", phase: "awaiting_assignment", taskState: "todo", delivery: null, reader: null,
    responsible: { kind: "session", id: agents.dev.sessionId },
    assignment: { state: "assigned", targetKind: "owned", targetId: agents.dev.sessionId, taskRevisionId: key(50) },
    timing: { ...queued.timing, current: { ...queued.timing.current, stage: "awaiting_ack", waitingFor: { kind: "session", id: agents.dev.sessionId } } } });
  const older = clone(53, { title: "改过了，等安排这一版", phase: "unassigned", taskState: "todo", delivery: null, reader: null,
    responsible: role, assignment: { ...assigned.assignment, taskRevisionId: key(150) },
    dates: { ...candidate.dates, businessChangedAt: "2026-12-06T02:40:00Z" },
    timing: { ...parked.timing, current: { ...parked.timing.current, startedAt: "2026-12-06T02:40:00Z", elapsedMs: 20 * 60_000 } } });
  const running = clone(55, { title: "已接手正在核对", phase: "running", delivery: null, reader: null,
    responsible: assigned.responsible, assignment: { ...assigned.assignment, state: "accepted", taskRevisionId: key(56) },
    latestRun: { runId: key(151), state: "running" },
    timing: { ...assigned.timing, current: { ...assigned.timing.current, stage: "running", elapsedMs: 2 * 60_000 } } });
  const toRelease = clone(51, { title: "验收通过等发布", phase: "awaiting_release", reader: null,
    responsible: { kind: "publisher", id: "requirements" } });
  const responsibilityCases = [
    { item: older, action: "这一版还没派，等功能开发重新安排", group: "reassignment", screenshot: "older" },
    { item: assigned, action: "前端实现确认接手", group: "assignment", screenshot: "assigned" },
    { item: running, action: "前端实现完成本次工作", group: "running", screenshot: "running" },
    { item: parked, action: "还没人接，等功能开发安排人接手" },
    { item: queued, action: "已排队，等前端实现按顺序接手" },
    { item: toAccept, action: "等功能开发 · 验收验收本次成果" },
    { item: toClose, action: "等统筹关闭任务" },
    { item: unrecorded, action: "下一责任未登记" },
  ];
  const published = clone(39, { title: "每日复盘：让 User 实际用一遍当天的成果", taskState: "done", dates: { completedAt: "2026-12-04T03:00:00Z" },
    timing: { publication: { at: returnedAt, source: "explicit" }, rounds: [] } });
  const completedWork = [
    clone(12, { title: "早班评估", stage: needsReview, taskState: "done" }),
    clone(13, { title: "晚班评估", stage: needsReview, taskState: "done" }),
    clone(14, { title: "汇编模型资料", stage: noReviewer, taskState: "done" }),
  ];
  const errors: string[] = [];
  const request = {
    kind: "decision_request", id: key(16), taskId: closed.taskId, title: "旧技术标题 HTTP 409",
    detail: `完整请求：HTTP 409 的具体证据和需要确认的选项。

[里程碑](/p/${projectId}/journey?stage=${active.stageId}) · [文档第 2 版](/p/${projectId}/documents/${key(73)}?revision=${key(74)}) · [PR #42](https://github.com/example/sample/pull/42)`,
    options: ["继续核对", "本轮结束"],
    proposedBy: "leader", at: now.toISOString(), version: 2,
    readerBrief: { question: "是否再核对一次发布准备？", facts: ["准备工作已经完成。", "本轮仍可安排一次复核。", "建议：继续核对。"] },
  };
  const legacyRequest = { ...request, id: key(17), taskId: null, detail: "没有关联任务的完整原请求。", readerBrief: null };

  const freeRequest = { ...legacyRequest, id: key(18), options: [], readerBrief: { question: "下一次检查什么？", facts: [] } };
  let allowDecisionReread = true;
  const requestCommands: Array<{ requestId: string; answer: string; reason: string; expectedVersion: number }> = [];
  const open = async (width: number, height: number, mode: "decision" | "requests" | "calm" | "failure", first = "overview", reviewCheckMethod = reviewMethod, comparisonMethod: string | null = historicalMethod) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
    await context.clock.setFixedTime(now);
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.route(`${routeBase}/stages/milestones*`, async route => {
      const value = stageProjection();
      const base = value.stages[0];
      const stage = (row: typeof active, counts: { total: number; closed: number }, status = "in_progress", checkMethod: string | null = null) => ({
        ...base, id: row.stageId, shortName: row.shortName, state: status === "achieved" ? "reviewed" : "active", status,
        tasks: { inProgress: counts.total - counts.closed, blocked: 0, notStarted: 0, ...counts }, goalId: key(9), checkMethod,
      });
      await route.fulfill({ json: { ...value, today: now.toISOString().slice(0, 10), stages: [stage(active, { total: 3, closed: 0 }), stage(review, { total: 1, closed: 0 }, "overdue_awaiting_review", reviewMethod),
        stage(idle, { total: 0, closed: 0 }), stage(achieved, { total: 1, closed: 1 }, "achieved", reviewMethod),
        stage(needsReview, { total: 2, closed: 2 }, "overdue_awaiting_review", reviewCheckMethod),
        stage(noReviewer, { total: 1, closed: 1 }, "overdue_awaiting_review", comparisonMethod)], currentStageId: active.stageId } });
    });
    await page.route(`${routeBase}/goals*`, route => route.fulfill({ json: {
      items: [{ id: key(9), projectId, outcome: `到 ${dated}，${digest}。旧附注。` }], nextCursor: null,
    } }));
    const openRequests = new Map([request, legacyRequest, freeRequest].map(item => [item.id, item]));
    await page.route(`${routeBase}/decisions-for-me`, route => route.fulfill(mode === "failure" || mode === "requests" && !allowDecisionReread ? { status: 503, json: {} } : { json: {
      items: mode === "requests" ? [...openRequests.values()] : [], observedAt: now.toISOString(),
    } }));
    if (mode === "requests") await page.route("**/api/commands", route => {
      const command = route.request().postDataJSON();
      const item = openRequests.get(command.requestId);
      assert.equal(command.type, "decision.request.answer");
      assert.ok(item);
      assert.ok(!item.options.length || item.options.includes(command.answer));
      requestCommands.push(command);
      if (item.id === legacyRequest.id && item.version === legacyRequest.version) {
        openRequests.set(item.id, { ...item, version: item.version + 1 });
        allowDecisionReread = false;
        return route.fulfill({ status: 409, json: { code: "VERSION_CONFLICT", message: "The request changed" } });
      }
      assert.equal(command.expectedVersion, item.version);
      openRequests.delete(item.id);
      return route.fulfill({ json: { status: "applied", operationId: command.operationId, entityId: item.id, version: item.version + 1 } });
    });
    const all = [...(mode === "decision" ? [candidate, returned, scheduled, published, toRelease, ...responsibilityCases.map(({ item }) => item)] : []),
      next, taskWait, timeWait, closed, ...completedWork];
    const openTasks = all.filter(item => item.taskState === "todo" || item.taskState === "in_progress");
    await page.route(`${routeBase}/work-management/index?view=tasks&*`, route => {
      const items = new URL(route.request().url()).searchParams.get("includeClosed") === "true" ? all : openTasks;
      return route.fulfill({ json: { ...workIndex(), items, partial: false, total: items.length, nextCursor: null } });
    });
    await page.route(`${routeBase}/tasks?limit=*`, route => route.fulfill({ json: {
      items: all.map(item => ({ ...taskDetail(opinionTask).task, id: item.taskId, title: item.title, version: item.version,
        currentRevisionId: item.currentRevisionId, state: item.taskState })), nextCursor: null,
    } }));
    await page.route(`${routeBase}/tasks/*/origin`, route => route.fulfill({ json: null }));
    await page.route(`${routeBase}/tasks/*/timing`, route => route.fulfill({ json: null }));
    await page.route(`${routeBase}/tasks/*/attention`, route => route.fulfill({ json: { followUp: null } }));
    for (const { item } of responsibilityCases) {
      await page.route(`${routeBase}/work-management/tasks/${item.taskId}`, route => route.fulfill({ json: item }));
      if (item === older || item === assigned || item === running) {
        const assignment = { ...item.assignment, projectId, taskId: item.taskId, version: 1,
          target: { kind: "owned", sessionId: agents.dev.sessionId }, actorId: "leader", reason: "派给实现会话", updatedAt: "2026-12-04T03:00:00Z" };
        await page.route(`${routeBase}/tasks/${item.taskId}/assignment`, route => route.fulfill({ json: assignment }));
        await page.route(`${routeBase}/tasks/${item.taskId}/assignment/history?*`, route => route.fulfill({ json: { items: [assignment], nextCursor: null } }));
      }
    }
    await page.route(`${routeBase}/tasks/${scheduled.taskId}/origin`, route => route.fulfill({ json: {
      scheduleId: key(81), scheduleName: "每日发布日程", plannedAtUtc: "2026-12-06T11:00:00+08:00",
    } }));
    await page.route(`${routeBase}/tasks/*`, route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      if (id === opinionTask.id) return route.fulfill({ json: taskDetail(opinionTask) });
      const item = [returned, next, scheduled, toRelease, ...responsibilityCases.map(testCase => testCase.item)].find(task => task.taskId === id);
      if (!item) return route.fallback();
      const base = taskDetail(opinionTask);
      if (responsibilityCases.some(testCase => testCase.item === item)) return route.fulfill({ json: { ...base,
        task: { ...base.task, id, title: item.title, state: item.taskState, version: item.version, currentRevisionId: item.currentRevisionId },
        revision: { ...base.revision, taskId: id, id: item.currentRevisionId, content: "核对汇总。", title: item.title },
        proposal: null, deliveries: [], observations: [],
      } });
      return route.fulfill({ json: { ...base, task: { ...base.task, id, version: item.version, currentRevisionId: item.currentRevisionId },
        proposal: { evidence: item === toRelease
          ? "运营值守的现场核对及使用者原话，Leader 原消息 8f000000-0000-4000-8000-000000000078。第二句不显示。"
          : item === returned ? "流程检查发现 PR merge 不进去。第二句不显示。"
          : item === next ? "Codex 会话 000000ac 第 34792 行的说法。第二句不显示。"
          : "由需求会话在本周回看后登记。第二句不显示。" },
        observations: item === returned ? [{ id: returnedId, result: "failed", reason: "原报告缺少实测计数。" }] : [],
      } });
    });
    // Who registered each Task: a session. Until this is read the source is 来源未读回, never a guess.
    await page.route(`${routeBase}/tasks/*/revisions`, route => {
      const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
      return route.fulfill({ json: [{ revision: { ...taskDetail(opinionTask).revision, taskId, version: 1, actorId: "verify-agent" }, basis: null }] });
    });
    await page.route(`${routeBase}/tasks/${timeWait.taskId}/attention`, route => route.fulfill({ json: {
      followUp: { decision: "waiting", taskId: timeWait.taskId, taskRevisionId: timeWait.currentRevisionId, nextCheckAt: later, waitingOn: { kind: "time", id: null } },
    } }));
    await page.goto(`${fixture.base}/p/${projectId}/${first}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    if (first !== "overview") {
      await page.locator("[data-page-key]:not([hidden])").first().waitFor({ timeout: 15000 });
      await page.locator("[data-shell=sidebar] a[data-entry=overview]").click();
    }
    return page as Page;
  };

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const page = await open(width, height, "decision");
    const report = page.locator("[data-today-report]");
    await report.getByText("你希望哪一项改为专人负责，为什么？").waitFor();
    const decision = report.locator("[data-daily-decision]");
    assert.equal(await decision.count(), 1);
    assert.match(await decision.innerText(), /流程改进由现有开发负责/);
    assert.match(await decision.getByRole("link", { name: "打开任务" }).getAttribute("href") ?? "", new RegExp(`/tasks/${opinionTask.id}$`));
    assert.deepEqual(await report.locator(":scope > [data-today-block]").evaluateAll(blocks => blocks.map(block => block.getAttribute("data-today-block"))),
      ["summary", "figures", "decisions", "advance", "last-day", "milestones"]);
    const figures = report.locator("[data-today-block=figures]");
    assert.equal(await figures.locator("[data-today-figure]").count(), 4);
    assert.match(await figures.locator("[data-today-figure=decisions]").innerText(), /要你决定\s*4\s*件/);
    assert.match(await figures.locator("[data-today-figure=milestones]").innerText(), /个里程碑：\d+ 已达成 · \d+ 等你回看 · \d+ 在做/);
    assert.ok(await report.locator("[data-daily-group] [data-daily-task]").count() > 0, "today's tasks are grouped by whose hands they are in");
    assert.equal(await report.locator("[data-today-block=milestones] [data-daily-progress]").count(), await report.locator("[data-daily-milestone]").count());
    const summary = report.locator("[data-today-block=summary]");
    await report.getByText(/今天要推进 13 项任务/).waitFor();
    assert.match(await summary.innerText(), /今天有 4 件事要你决定，今天要推进 13 项任务，目标 2026-12-10 到期（还有 4 天），还差 3 个里程碑等你回看、2 个在做/);
    if (shots) await page.screenshot({ path: `${shots}/today-${width}-first.png` });
    // 待你回看: the three milestones waiting for the look-back are their own group in 要你决定, each opening the look-back.
    const reviewRows = report.locator("[data-today-reviews] [data-today-review]");
    assert.equal(await reviewRows.count(), 3);
    assert.equal(await report.locator(`[data-today-review="${needsReview.stageId}"]`).getByRole("link", { name: /记录.*回看/ }).getAttribute("href"),
      `/p/${projectId}/journey?stage=${needsReview.stageId}&action=review`);
    assert.match(await report.locator(`[data-today-review="${needsReview.stageId}"]`).innerText(), /算达成了吗？/);
    const reviewCard = report.locator(`[data-daily-milestone="${needsReview.stageId}"]`);
    // The goal page's words for the same milestone (stages' journeyMilestones): 等你回看.
    assert.match(await reviewCard.innerText(), /等你回看/);
    assert.match(await reviewCard.locator("[data-daily-gap]").innerText(), /任务都做完了，等回看结论，等需求会话发起/);
    assert.doesNotMatch(await reviewCard.innerText(), /谁查：|项目负责人收到证据|样本：/);
    assert.equal(await reviewCard.getByRole("link").getAttribute("href"), `/p/${projectId}/journey?stage=${needsReview.stageId}`);
    const unknownCard = report.locator(`[data-daily-milestone="${noReviewer.stageId}"]`);
    assert.match(await unknownCard.innerText(), /任务都做完了，等回看结论/);
    const waitingCard = report.locator(`[data-daily-milestone="${review.stageId}"]`);
    assert.match(await waitingCard.locator("[data-daily-gap]").innerText(), /等分工组按约回看/);
    assert.match(await report.locator(`[data-daily-milestone="${idle.stageId}"]`).innerText(), /在做/, "in progress, as the goal page says, though nobody has taken its Tasks yet");
    assert.match(await report.locator(`[data-daily-milestone="${achieved.stageId}"]`).innerText(), /已达成/);
    const advance = report.locator("[data-today-block=advance]");
    assert.equal(await advance.locator(`[data-daily-task="${taskWait.taskId}"], [data-daily-task="${timeWait.taskId}"]`).count(), 0);
    const awaitingAck = advance.locator("[data-daily-group=assignment]");
    assert.match(await awaitingAck.getByRole("heading").innerText(), /派了，等接手/);
    const assignmentLink = awaitingAck.getByRole("link", { name: assigned.title, exact: true });
    assert.equal(await assignmentLink.getAttribute("href"), `/p/${projectId}/tasks/${assigned.taskId}`);
    const closing = advance.locator("[data-daily-group=closing]");
    assert.match(await closing.getByRole("heading").innerText(), /验收过了，等发布或关闭/);
    for (const item of [toClose, toRelease]) {
      assert.equal(await closing.getByRole("link", { name: item.title, exact: true }).getAttribute("href"), `/p/${projectId}/tasks/${item.taskId}`);
    }
    const returnedRow = advance.locator(`[data-daily-task="${returned.taskId}"]`);
    const returnedTitle = "发布后核验：长时间卡住告警、解除与去重";
    assert.equal(await returnedRow.getByRole("link", { name: returnedTitle, exact: true }).getAttribute("href"), `/p/${projectId}/tasks/${returned.taskId}`);
    const returnedSource = returnedRow.locator("[data-daily-origin]");
    await returnedSource.locator("[data-origin-kind=session]").waitFor();
    assert.match(await returnedSource.innerText(), /流程检查发现合并请求无法合入。/);
    assert.doesNotMatch(await returnedSource.innerText(), /第二句不显示/);
    assert.match(await advance.locator(`[data-daily-task="${next.taskId}"] [data-daily-origin]`).innerText(), /会话记录的说法。/);
    const releaseSource = closing.locator(`[data-daily-task="${toRelease.taskId}"] [data-daily-origin]`);
    await releaseSource.locator("[data-origin-kind=session]").waitFor();
    const sourceText = await releaseSource.innerText();
    assert.match(sourceText, /运营值守的现场核对及使用者原话，统筹原消息。/);
    assert.doesNotMatch(sourceText, /Leader|8f000000|第二句不显示/);
    assert.match(await returnedRow.innerText(), /重新交付[\s\S]*原报告缺少实测计数/);
    const scheduledSource = advance.locator(`[data-daily-task="${scheduled.taskId}"] [data-daily-origin]`);
    assert.match(await scheduledSource.innerText(), /每日发布日程/);
    assert.doesNotMatch(await scheduledSource.innerText(), /本周回看后登记/);
    assert.match(await advance.locator(`[data-daily-task="${parked.taskId}"] [data-daily-origin]`).innerText(), /登记时没有写来源/);
    for (const { item, action, group, screenshot } of responsibilityCases) {
      const row = advance.locator(`[data-daily-task="${item.taskId}"]`);
      const todaySentence = row.locator("[data-task-responsibility]");
      await todaySentence.filter({ hasText: action }).waitFor();
      if (group) assert.equal(await row.locator("xpath=ancestor::*[@data-daily-group]").getAttribute("data-daily-group"), group);
      if (item === older) {
        const wording = (await todaySentence.textContent())!;
        assert.match(wording, /已等 20\s*分钟/);
        assert.doesNotMatch(wording, /确认接手|前端实现/);
      }
      const actual = await todaySentence.textContent();
      if (shots) {
        await todaySentence.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${shots}/today-responsibility-${screenshot ?? item.taskId.slice(-2)}-${width}.png` });
      }
      await row.getByRole("link", { name: item.title, exact: true }).click();
      await page.waitForURL(url => url.pathname.endsWith("/tasks/" + item.taskId));
      const detailSentence = page.locator("[data-task-brief] [data-task-responsibility]:visible");
      await detailSentence.filter({ hasText: action }).waitFor();
      const detail = await detailSentence.textContent();
      assert.equal(detail, actual, `${width}px ${item.title} (${item.phase})`);
      if (item === older) {
        const arranging = page.locator('[data-relay-step="安排"]');
        await arranging.getByText("功能开发", { exact: true }).waitFor();
        assert.match(await arranging.innerText(), /现在在这/);
        if (width === 1440) await page.locator("[data-who-name]:visible").filter({ hasText: /上一版派给前端实现/ }).waitFor();
      }
      if (shots) {
        t.diagnostic(JSON.stringify({ width, at: now.toISOString(), id: item.taskId, title: item.title, phase: item.phase, today: actual, detail }));
        await page.screenshot({ path: `${shots}/task-responsibility-${screenshot ?? item.taskId.slice(-2)}-${width}.png` });
      }
      await page.goBack();
    }
    const deferred = report.locator("[data-today-later]");
    assert.equal(await deferred.evaluate(node => (node as HTMLDetailsElement).open), false);
    await deferred.locator("summary").press("Enter");
    assert.match(await deferred.locator(`[data-daily-later="${taskWait.taskId}"]`).innerText(), /已交付，等 分工组按约回看/);
    assert.match(await deferred.locator(`[data-daily-later="${timeWait.taskId}"]`).innerText(), /已交付，已约定处理时间/);
    await deferred.locator("summary").press("Enter");
    const last = report.locator("[data-today-block=last-day]");
    assert.equal(await last.locator("[data-history]").count(), 4);
    const completions = last.locator("[data-history=completed]");
    assert.match(await completions.locator("dt").innerText(), /任务完成/);
    assert.doesNotMatch(await completions.locator("dt").innerText(), /上线/);
    for (const [item, title, label, at] of [
      [closed, "统筹每日排程对账", "已关闭", closed.dates.completedAt],
      [published, "每日复盘：让独立体验实际用一遍当天的成果", "已上线", returnedAt],
    ] as const) {
      const link = page.getByRole("link", { name: title, exact: true });
      const historyRow = completions.getByRole("listitem").filter({ has: link });
      assert.equal(await historyRow.getByRole("link").getAttribute("href"), `/p/${projectId}/tasks/${item.taskId}`);
      assert.equal(await historyRow.locator("time").getAttribute("datetime"), at);
      assert.equal(await historyRow.getByText(label, { exact: true }).count(), 1);
      assert.equal(await historyRow.getByText(label === "已上线" ? "已关闭" : "已上线", { exact: true }).count(), 0);
    }
    assert.match(await last.locator("[data-history=returned]").innerText(), /1 次[\s\S]*：原报告缺少实测计数/);
    assert.equal(await last.locator("[data-history=returned]").getByRole("link", { name: returnedTitle, exact: true }).getAttribute("href"),
      `/p/${projectId}/tasks/${returned.taskId}?tab=delivery&observation=${returnedId}`);
    assert.match(await last.locator("[data-history=stalled]").innerText(), /等候分派达两天[\s\S]*功能开发安排人接手/);
    assert.match(await last.locator("[data-history=proposed]").innerText(), /新登记/);
    assert.match(await last.locator("[data-proposed-count]").innerText(), /新登记 \d+ 项任务：.*(?:你提的|定时到点|会话发现) \d+ 项/);
    assert.equal(await last.locator("[data-proposed-list]").getAttribute("open"), null);
    assert.equal(await advance.locator(`[data-daily-task="${returned.taskId}"] [data-origin-kind=returned]`).count(), 1);
    assert.equal(await advance.locator(`[data-daily-task="${scheduled.taskId}"] [data-origin-kind=schedule]`).count(), 1);
    assert.doesNotMatch(await report.innerText(), /stage_overdue|overdue_awaiting_review|[0-9a-f]{8}-[0-9a-f]{4}-|结果是否有效|检查方法|gpt-|dev-impl|dev-check|requirements|到时再看|后续负责|轮到 未登记/);
    assert.equal(await report.locator("textarea, form").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    assert.ok((await decision.boundingBox())!.y < height - 64, "the decision starts on the first screen");
    assert.ok((await report.getByRole("heading", { name: /今天要推进的任务/ }).boundingBox())!.y < height - 64);
    if (shots) {
      await returnedRow.screenshot({ path: `${shots}/today-reader-title-and-source-${width}.png` });
      await advance.locator(`[data-daily-task="${next.taskId}"]`).screenshot({ path: `${shots}/today-reader-record-${width}.png` });
      await completions.screenshot({ path: `${shots}/today-reader-events-${width}.png` });
      await releaseSource.screenshot({ path: `${shots}/today-source-${width}.png` });
      await page.screenshot({ path: `${shots}/today-${width}-full.png`, fullPage: true });
      await awaitingAck.evaluate(node => node.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: `${shots}/today-assignment-${width}.png` });
      await closing.evaluate(node => node.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: `${shots}/today-close-or-release-${width}.png` });
    }
    const listed = await advance.locator("[data-daily-task], [data-daily-later]").evaluateAll(rows =>
      rows.map(row => row.getAttribute("data-daily-task") ?? row.getAttribute("data-daily-later")).sort());
    const deferredCount = await deferred.locator("[data-daily-later]").count();
    assert.equal(new Set(listed).size, listed.length, "today lists each open Task once");
    for (const instant of ["2026-12-06T23:59:00+08:00", "2026-12-07T00:01:00+08:00"]) {
      await page.clock.setFixedTime(new Date(instant));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await last.locator("[data-history=completed]").getByRole("link", { name: "统筹每日排程对账", exact: true }).waitFor();
      assert.equal(await last.locator("[data-history=returned]").getByRole("link", { name: returnedTitle, exact: true }).count(), 1);
    }
    await page.clock.setFixedTime(now);
    await page.goto(`${fixture.base}/p/${projectId}/work`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    const list = page.locator("[data-task-list]");
    await list.getByText(`没关的 ${listed.length} 项`, { exact: true }).waitFor();
    await list.locator(`[data-task-group=other] [data-task-row="${toClose.taskId}"]`).waitFor();
    const listLater = list.locator("[data-task-group=later]");
    await listLater.locator(`[data-task-row="${timeWait.taskId}"]`).waitFor();
    assert.equal(await listLater.locator("[data-task-row]").count(), deferredCount);
    assert.equal(await list.locator(`[data-task-group=assignment] [data-task-row="${assigned.taskId}"]`).count(), 1);
    assert.deepEqual(await list.locator("[data-task-row]").evaluateAll(rows => rows.map(row => row.getAttribute("data-task-row")).sort()), listed);
    if (shots) await page.screenshot({ path: `${shots}/tasks-open-${width}.png`, fullPage: true });
    await page.context().close();

    const requestsPage = await open(width, height, "requests");
    const requestsReport = requestsPage.locator("[data-today-report]");
    requestCommands.length = 0;
    await requestsReport.getByText(/今天有 6 件事要你决定/).waitFor();
    const brief = requestsReport.locator(`[data-daily-decision="${request.id}"]`);
    // The card as it stands (对话与确认, TodayStates): who asks, the question, the facts and the options, nothing to open first.
    await brief.getByRole("heading", { name: request.readerBrief.question }).waitFor();
    assert.doesNotMatch(await brief.innerText(), /HTTP 409/);
    assert.match(await brief.innerText(), /准备工作已经完成。[\s\S]*本轮仍可安排一次复核。/);
    assert.ok((await brief.boundingBox())!.y < height - 64);
    await brief.getByText("看完整说明").click();
    await brief.getByText(/完整请求：HTTP 409/).waitFor();
    // Who asked, in the reader's name for the duty (shared/readerNames.ts, DEC-068): the stored 项目负责人 reads 统筹.
    await brief.getByText(/统筹于.*提出/).waitFor();
    for (const [label, target] of [
      ["里程碑", `/p/${projectId}/journey?stage=${active.stageId}`],
      ["文档第 2 版", `/p/${projectId}/documents/${key(73)}?revision=${key(74)}`],
      ["关联任务", `/p/${projectId}/tasks/${closed.taskId}`],
      ["PR #42", "https://github.com/example/sample/pull/42"],
    ] as const) assert.equal(await brief.locator("[data-decision-evidence]").getByRole("link", { name: label, exact: true }).getAttribute("href"), target);
    assert.equal(await brief.getByRole("combobox").count(), 0);
    // The suggested option is the main button; at 390 it is a 48px full-width row.
    const advised = brief.getByRole("button", { name: "继续核对", exact: true });
    assert.equal(await advised.getAttribute("data-variant") ?? await advised.evaluate((el: HTMLElement) => el.className.includes("bg-warning") ? "primary" : "other"), "primary");
    if (width === 390) {
      const [box, card] = [await advised.boundingBox(), await brief.boundingBox()];
      assert.ok(box && card && box.height >= 47.5 && box.width >= card.width - 40, `390: the advised option is a full-width 48px row ${JSON.stringify(box)}`);
    }
    assert.equal(await requestsPage.evaluate(() => document.documentElement.scrollWidth), width);
    // A click opens 5 seconds to undo, and nothing is sent until they pass.
    await advised.click();
    await brief.locator("[data-decision-undo]").getByText("你答了：继续核对").waitFor();
    await brief.getByRole("button", { name: "撤销" }).click();
    await advised.waitFor();
    assert.equal(requestCommands.length, 0, "undone inside the window: nothing was sent");
    await advised.click();
    await brief.getByText("已答复：继续核对").waitFor({ timeout: 15000 });
    await requestsReport.getByText(/今天有 5 件事要你决定/).waitFor();
    assert.deepEqual(requestCommands.map(({ answer, reason }) => [answer, reason]), [["继续核对", "未填写理由"]], "a blank reason still sends");

    const missing = requestsReport.locator(`[data-daily-decision="${legacyRequest.id}"]`);
    assert.equal(await missing.getByRole("heading").textContent(), "决定问题待发起人补充");
    assert.equal(await missing.locator("[data-decision-option].bg-warning").count(), 0, "no advice, no main option");
    await missing.getByRole("button", { name: "加一句话" }).click();
    await missing.getByLabel("理由（选填）").fill("本轮先收尾");
    const choice = missing.getByRole("button", { name: "本轮结束", exact: true });
    await choice.click();
    // The first answer meets a newer version: the request is read again (the read fails here first), and the reason is kept.
    const reread = missing.getByRole("button", { name: "重试读取请求" });
    await reread.waitFor({ timeout: 15000 });
    assert.equal(await missing.getByLabel("理由（选填）").inputValue(), "本轮先收尾");
    allowDecisionReread = true;
    await reread.click();
    await missing.getByRole("button", { name: "查看新版并继续答复" }).click();
    await choice.click();
    await missing.getByText("已答复：本轮结束").waitFor({ timeout: 15000 });
    assert.deepEqual(requestCommands.slice(1).map(({ answer, reason, expectedVersion }) => [answer, reason, expectedVersion]), [
      ["本轮结束", "本轮先收尾", 2], ["本轮结束", "本轮先收尾", 3],
    ]);
    const free = requestsReport.locator(`[data-daily-decision="${freeRequest.id}"]`);
    await free.getByRole("textbox", { name: "你的决定" }).fill("先查覆盖率");
    await free.getByRole("button", { name: "答复", exact: true }).click();
    await free.getByText("已答复：先查覆盖率").waitFor({ timeout: 15000 });
    // Every request answered: the three milestones waiting for the look-back are what is left to decide.
    await requestsReport.getByText(/今天有 3 件事要你决定/).waitFor();
    assert.deepEqual(await requestsReport.locator("[data-daily-decision]").evaluateAll(rows => rows.map(row => row.getAttribute("data-daily-decision"))),
      [request.id, legacyRequest.id, freeRequest.id]);
    await requestsPage.context().close();

    for (const [index, method] of reviewExamples.entries()) {
      const equivalent = await open(width, height, "calm", "overview", method, null);
      const equivalentCard = equivalent.locator(`[data-daily-milestone="${needsReview.stageId}"]`);
      const missingCard = equivalent.locator(`[data-daily-milestone="${noReviewer.stageId}"]`);
      await equivalent.locator("[data-today-reviews] [data-today-review]").nth(2).waitFor();
      assert.match(await equivalent.locator(`[data-today-review="${needsReview.stageId}"]`).innerText(), index < 2 ? /说好由需求会话先发起回看/ : /由release-ready 小组先发起回看/);
      const next = equivalentCard.locator("[data-daily-review-next]");
      assert.equal(await next.innerText(), index < 2 ? "，等需求会话发起" : "，等release-ready 小组发起");
      assert.match(await missingCard.innerText(), /等你回看[\s\S]*任务都做完了，等回看结论/);
      assert.equal(await equivalent.locator("[data-daily-review-notes]").count(), 0);
      assert.equal(await equivalent.locator("[data-daily-decision]").count(), 0);
      if (shots) await equivalent.screenshot({ path: `${shots}/review-${index}-${width}-first.png` });
      await equivalentCard.getByRole("link", { name: needsReview.shortName }).click();
      // 目标与里程碑 opens that milestone as its card; the check method's whole text is in it (its first line shown, the rest one click away).
      const source = equivalent.locator(`[data-stage-detail="${needsReview.stageId}"] [data-check-method]`);
      await source.waitFor();
      assert.ok((await source.textContent() ?? "").includes(method), "the whole check method is in the opened card");
      assert.equal(new URL(equivalent.url()).searchParams.get("stage"), needsReview.stageId);
      if (shots) await equivalent.screenshot({ path: `${shots}/review-${index}-${width}-source.png` });
      await equivalent.context().close();
    }
  }

  const calm = await open(1440, 900, "calm", "documents");
  await calm.locator("[data-today-reviews] [data-today-review]").nth(2).waitFor();
  const seen: string[] = [];
  calm.on("request", request => seen.push(request.url()));
  const work = calm.waitForResponse(response => response.url().includes("includeClosed=true"));
  const decisions = calm.waitForResponse(response => response.url().endsWith("/decisions-for-me"));
  await calm.getByRole("button", { name: "重新读取" }).click();
  await Promise.all([work, decisions]);
  await calm.locator("[data-today-reread]:enabled").waitFor();
  assert.ok(!seen.some(url => url.includes("work-management/index?view=documents") ||
    (url.includes("/documents?") && !new URL(url).searchParams.get("kind"))), "refresh leaves the previously visited document list idle");
  await calm.context().close();

  const failed = await open(390, 844, "failure");
  const decisionsBlock = failed.locator("[data-today-block=decisions]");
  // The decision requests did not read; the milestones did, so 待你回看 stays and the rest is said to be unchecked.
  await decisionsBlock.getByText("除了待你回看，其他要你决定的事暂未核对完整。").waitFor();
  assert.equal(await decisionsBlock.locator("[data-today-review]").count(), 3);
  assert.equal(await decisionsBlock.getByText("今天没有要你决定的事。").count(), 0);
  await failed.context().close();
  assert.deepEqual(errors, []);
});
