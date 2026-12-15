import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
const relayShots = process.env.EVOLOOP_RELAY_SCREENSHOT_DIR;
const skip = !required && !modulePath && "Build the app and set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");

test("the task header offers its fixed question before opening the form for the named human on either width", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(frontend + "/fixture/server.mjs").href);
  const { actorId, projectId, token } = await import(pathToFileURL(frontend + "/fixture/common.mjs").href);
  const { docs, formalAcceptanceTask, opinionTask, projection, taskDetail, tasks } = await import(pathToFileURL(frontend + "/fixture/work.mjs").href);
  const fixture = await startFixtureServer(dist);
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  const path = fixture.base + "/p/" + projectId + "/tasks/" + opinionTask.id;
  const answer = taskDetail(opinionTask);
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width: width!, height: height! }, locale: "zh-CN" });
    let commands = 0;
    await page.route("**/api/commands", route => { commands++; return route.abort(); });
    async function open(address: string) {
      await page.goto(address);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
    }
    const base = "**/api/projects/" + projectId;
    const index = base + "/work-management/index?view=tasks&*";
    const list = base + "/tasks?limit=50";
    await page.route(list, async route => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, items: [answer.task, ...body.items] } });
    });
    await page.route(index, async route => {
      const response = await route.fetch();
      const body = await response.json();
      const item = { ...projection(opinionTask), reader: { kind: "opinion", consumer: actorId } };
      await route.fulfill({ response, json: { ...body, total: body.total + 1, items: [item, ...body.items] } });
    });
    await open(fixture.base + "/p/" + projectId + "/work");
    const listRow = page.locator(`[data-task-row="${opinionTask.id}"]`);
    // The list row says it in the task page's own sentence (TaskCurrentResponsibility).
    await listRow.locator("[data-task-responsibility]").getByText(/^等我给意见，/).waitFor();
    const section = page.getByRole("region", { name: "这次要你决定什么" });
    const field = section.getByRole("textbox", { name: "给意见" });
    const submit = section.getByRole("button", { name: "提交意见" });
    const openOpinion = section.getByRole("button", { name: "给意见", exact: true });
    const responsibilityPath = "/api/projects/" + projectId + "/work-management/tasks/" + opinionTask.id;
    const releaseResponsibility = Promise.withResolvers<void>();
    await page.route("**" + responsibilityPath, async route => {
      await releaseResponsibility.promise;
      await route.continue();
    });
    try {
      await Promise.all([
        page.waitForRequest(request => new URL(request.url()).pathname === responsibilityPath),
        listRow.locator("a[data-row-title]").click(),
      ]);
      await page.unroute(index);
      await page.unroute(list);
      await section.getByRole("status").getByText("正在核对谁负责下一步…", { exact: true }).waitFor();
      await openOpinion.waitFor();
      assert.equal(await openOpinion.isDisabled(), true, `${width}px: opinion is disabled while responsibility is loading`);
      await openOpinion.press("Enter");
      assert.equal(await field.count(), 0, `${width}px: Enter during the read does not open the editor`);
      assert.equal(commands, 0);
    } finally {
      releaseResponsibility.resolve();
    }
    const enabledOpinion = openOpinion.and(page.locator("button:enabled"));
    await enabledOpinion.waitFor();
    await page.unroute("**" + responsibilityPath);
    assert.equal(await field.count(), 0);
    await enabledOpinion.press("Enter");
    await field.waitFor();
    await field.and(page.locator(":focus")).waitFor();
    assert.match(await section.innerText(), /你希望哪一项改为专人负责，为什么？/);
    const artifact = section.getByRole("link", { name: "打开这次的固定成果" });
    assert.equal(new URL(await artifact.getAttribute("href") ?? "", page.url()).searchParams.get("revision"), docs.report.rev);
    const location = await section.evaluate(el => {
      const h1 = el.closest("[data-task-page]")?.querySelector("h1");
      const tabs = el.closest("[data-task-page]")?.querySelector('[aria-label="任务详情"]');
      return !!h1 && !!tabs && !!(h1.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !!(el.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        document.documentElement.scrollWidth <= document.documentElement.clientWidth;
    });
    assert.ok(location);
    await field.fill("   ");
    await submit.click();
    await section.getByText("请填写给意见。", { exact: true }).waitFor();
    assert.equal(commands, 0);
    await page.locator("[data-task-more] > summary").click();
    await page.getByRole("tab", { name: "任务操作" }).click();
    await field.waitFor();
    assert.equal(await page.getByText("记录本次交付的使用观察", { exact: true }).count(), 0);

    const observationId = "70001050-0000-4000-8000-000000001050";
    await page.route("**/api/projects/" + projectId + "/tasks/" + opinionTask.id, route => route.fulfill({ json: {
      ...answer, observations: [{ projectId, taskId: opinionTask.id, id: observationId, deliveryId: answer.deliveries[0].id,
        observer: actorId, actorId, observerKind: "human", result: "used", evidence: "采纳与实施另行决定。",
        reason: "读后给意见", createdAt: answer.deliveries[0].createdAt }],
    } }));
    await open(path);
    await section.getByRole("heading", { name: "已收到你的意见", exact: true }).waitFor();
    assert.equal(await openOpinion.count(), 0);
    assert.equal(await field.count(), 0);
    await section.getByRole("link", { name: /查看本人意见记录/ }).click();
    const observation = page.locator('[data-observation="' + observationId + '"][aria-current="true"]');
    await observation.waitFor();
    assert.match(await observation.innerText(), /采纳与实施另行决定/);
    await page.waitForFunction(id => {
      const bounds = document.querySelector('[data-observation="' + id + '"]')?.getBoundingClientRect();
      return !!bounds && bounds.top >= 0 && bounds.top < innerHeight / 2 + 60;
    }, observationId);
    await page.unroute("**/api/projects/" + projectId + "/tasks/" + opinionTask.id);

    const nextTask = tasks.t2.id;
    let followUpRevision = answer.revision.id;
    const laterRevision = "70001050-0000-4000-8000-000000001051";
    await page.route("**/api/projects/" + projectId + "/tasks/" + opinionTask.id + "/attention", route => route.fulfill({ json: {
      followUp: { taskId: opinionTask.id, taskRevisionId: followUpRevision, version: 2, decision: "acted",
        waitingOn: { kind: "task", id: nextTask }, evidenceRef: "task:" + nextTask + "@" + laterRevision,
        actionTaken: "使用者已在需求对话同意，正在落实。此处仅为示例。", reason: "保留本人使用合同。",
        actorId: "fixture-leader", updatedAt: answer.deliveries[0].createdAt, publication: null, releaseHandoff: null, nextCheckAt: null },
      followUpHistory: [], items: [], itemsNextCursor: null,
    } }));
    await open(path);
    const now = page.locator('[data-task-now="followed"]');
    await now.getByText(/使用者已在需求对话同意，正在落实/).waitFor();
    assert.equal(await field.count(), 0);
    assert.equal(await now.getByText("最新验收：还没有验收结论").count(), 0);
    assert.equal(new URL(await now.getByRole("link", { name: "核对固定跟进依据" }).getAttribute("href") ?? "", page.url()).searchParams.get("revision"), laterRevision);
    assert.ok((await page.locator("[data-task-responsible]").getByRole("link", { name: "打开后续任务" }).getAttribute("href"))?.endsWith(nextTask));
    const detailSentence = await page.locator("[data-task-brief] [data-task-responsibility]").textContent();
    await page.route(index, async route => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, total: body.total + 1, items: [projection(opinionTask), ...body.items] } });
    });
    await open(fixture.base + "/p/" + projectId + "/work");
    const listSentence = listRow.locator("[data-task-responsibility]");
    await listSentence.getByRole("link", { name: "打开后续任务" }).waitFor();
    assert.equal(await listSentence.textContent(), detailSentence);
    await page.unroute(index);
    followUpRevision = laterRevision;
    await open(path);
    await openOpinion.waitFor();
    assert.equal(await now.getByText(/使用者已在需求对话同意/).count(), 0);
    await page.unroute("**/api/projects/" + projectId + "/tasks/" + opinionTask.id + "/attention");

    // If the work projection omits reader, a denied follow-up cannot prove the named human is next.
    const denied = page.locator("[data-task-follow-up-error]").getByText(/无权/);
    const attentionRoute = base + "/tasks/" + opinionTask.id + "/attention";
    await page.route(attentionRoute, route => route.fulfill({ status: 403, json: { message: "不可读取" } }));
    await open(path);
    await denied.waitFor();
    assert.equal(await openOpinion.isDisabled(), true);
    await openOpinion.press("Enter");
    assert.equal(await field.count(), 0);
    const incomplete = base + "/tasks/" + opinionTask.id;
    await page.route(incomplete, route => route.fulfill({ json: {
      ...answer, task: { ...answer.task, content: "尚无问题" }, revision: { ...answer.revision, content: "尚无问题" },
    } }));
    await open(path);
    await denied.waitFor();
    assert.equal(await section.count(), 0, "no unsupported request to supply a missing question");
    await page.unroute(incomplete);
    await page.unroute(attentionRoute);

    for (const content of [
      "## 请你给意见\n\n决定：暂时沿用目前安排。\n\n## 技术检查\n\n证据里的问句不能成任务问题？",
      "## 请你给意见\n\n## 材料\n\n证据里的问句不能成任务问题？",
    ]) {
      const taskRoute = "**/api/projects/" + projectId + "/tasks/" + opinionTask.id;
      await page.route(taskRoute, route => route.fulfill({ json: {
        ...answer, task: { ...answer.task, content }, revision: { ...answer.revision, content },
      } }));
      await open(path);
      await section.getByText("还没有写清要你回答的问题，等待负责人补充", { exact: true }).waitFor();
      await section.getByText(/补问题 · 功能开发/).waitFor();
      assert.equal(await openOpinion.count(), 0);
      assert.equal(await field.count(), 0);
      assert.equal(await submit.count(), 0);
      assert.doesNotMatch(await section.innerText(), /证据里的问句/);
      await page.locator("[data-task-more] > summary").click();
      await page.getByRole("tab", { name: "任务操作" }).click();
      assert.equal(await page.getByText("记录本次交付的使用观察", { exact: true }).count(), 0);
      await page.unroute(taskRoute);
    }

    const terminal = "**/api/projects/" + projectId + "/work-management/tasks/" + opinionTask.id;
    await page.route(terminal, route => route.fulfill({ json: {
      ...projection(opinionTask),
      reader: { kind: "followed", summary: "分工安排已落实。", nextCheckAt: answer.deliveries[0].createdAt,
        nextTask: { id: nextTask, title: "复核分工效果", owner: answer.task.owner, state: "cancelled" },
        evidence: { taskId: tasks.t1.id, revisionId: laterRevision } },
      responsible: { kind: "role", id: answer.task.owner, label: "负责职责" },
    } }));
    await open(path);
    await page.locator('[data-task-now="followed"]').getByText(/回看取消，负责方待跟进.*功能开发/).waitFor();
    assert.equal(await openOpinion.count(), 0);
    assert.equal(await page.locator("[data-progress-event=now]").count(), 0);
    if (width === 1440) await page.locator("[data-task-more] > summary").click();
    if (width === 1440) await page.locator("[data-task-diagnostics] > summary").click();
    if (width === 1440) await page.locator('[data-task-diagnostics] [aria-label="状态与下一步"]').filter({ hasText: "回看取消，负责方待跟进" }).waitFor();
    await page.unroute(terminal);

    const acceptanceRoute = base + "/tasks/" + formalAcceptanceTask.id + "/attention";
    const acceptanceLeader = base + "/work-management/tasks/" + formalAcceptanceTask.id;
    await page.route(acceptanceRoute, route => route.fulfill({ status: 403, json: { message: "不可读取" } }));
    await page.route(acceptanceLeader, route => route.fulfill({ json: { ...projection(formalAcceptanceTask), reader: undefined } }));
    await open(fixture.base + "/p/" + projectId + "/tasks/" + formalAcceptanceTask.id);
    await denied.waitFor();
    await page.locator("[data-task-more] > summary").click();
    await page.getByRole("tab", { name: "任务操作" }).click();
    await page.getByText("记录本次交付的使用观察", { exact: true }).click();
    const recordUse = page.getByRole("button", { name: "记录使用观察", exact: true });
    assert.equal(await recordUse.isDisabled(), true);
    await page.unroute(acceptanceLeader);

    // The current projection explicitly names this reader. It does not depend on the legacy fallback.
    await open(fixture.base + "/p/" + projectId + "/tasks/" + formalAcceptanceTask.id);
    await page.getByRole("heading", { name: "轮到你验收" }).waitFor();
    assert.equal(await section.count(), 0);
    await page.getByRole("link", { name: "阅读固定成果与验收安排" }).click();
    await page.getByRole("tab", { name: "交付与使用", selected: true }).waitFor();
    await page.getByRole("link", { name: "登记交付或使用观察" }).click();
    await page.getByText("记录本次交付的使用观察", { exact: true }).click();
    await page.getByRole("textbox", { name: "核对经过与结果", exact: true }).waitFor();
    await denied.waitFor();
    assert.equal(await recordUse.isEnabled(), true);
    await page.unroute(acceptanceRoute);

    await open(path + "?revision=" + answer.revision.id);
    await section.getByText("这里是当前任务的问题。要给意见，请先返回当前任务。").waitFor();
    assert.equal(await field.count(), 0);

    await page.route("**/api/session", async route => {
      const response = await route.fetch();
      const session = await response.json();
      await route.fulfill({ response, json: { ...session, principal: { ...session.principal, projectPermissions: { [projectId]: ["document"] } } } });
    });
    const relayMine = base + "/acceptance-relay/mine";
    let relayReads = 0;
    await page.route(relayMine, route => { relayReads++; return route.continue(); });
    await open(fixture.base + "/p/" + projectId + "/overview#waiting");
    const waiting = page.locator('[data-today-block="waiting"][data-waiting-settled="true"]');
    await waiting.waitFor();
    assert.equal(await waiting.getByRole("link", { name: answer.task.title, exact: true }).count(), 0);
    assert.equal(relayReads, 0, "the shell count uses the same project grant as the page");
    await page.unroute(relayMine);
    await page.route(list, async route => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, items: [answer.task, ...body.items] } });
    });
    await page.route(index, async route => {
      const response = await route.fetch();
      const body = await response.json();
      const item = { ...projection(opinionTask), reader: { kind: "opinion", consumer: actorId } };
      await route.fulfill({ response, json: { ...body, total: body.total + 1, items: [item, ...body.items] } });
    });
    await open(fixture.base + "/p/" + projectId + "/work");
    await listRow.getByText("当前账号只有查看权限", { exact: true }).waitFor();
    assert.equal(await listRow.getByText("轮到你给意见", { exact: true }).count(), 0);
    await listRow.locator("a[data-row-title]").click();
    await section.getByText("当前账号只有查看权限。", { exact: true }).waitFor();
    assert.equal(await openOpinion.count(), 0);
    assert.equal(await field.count(), 0);
    await page.unroute("**/api/session");
    await page.unroute(index);
    await page.unroute(list);

    for (const principal of [{ actorId: "fixture-other-human", identityKind: "human" }, { actorId, identityKind: "agent" }]) {
      await page.route("**/api/session", async route => {
        const response = await route.fetch();
        const session = await response.json();
        await route.fulfill({ response, json: { ...session, principal: { ...session.principal, ...principal } } });
      });
      await open(path);
      await section.getByText("等 " + actorId + " 给意见。").waitFor();
      assert.equal(await openOpinion.count(), 0);
      assert.equal(await field.count(), 0);
      await page.unroute("**/api/session");
    }
    await open(fixture.base + "/p/" + projectId + "/tasks/" + tasks.t1.id);
    await page.getByRole("heading", { level: 1, name: tasks.t1.title }).waitFor();
    assert.equal(await section.count(), 0);
    assert.equal(commands, 0, `${width}px: the keyboard and read-only checks must not submit commands`);
    await page.close();
  }
});

test("a human relay recipient without task write can record read in both widths", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(frontend + "/fixture/server.mjs").href);
  const { actorId, projectId, token } = await import(pathToFileURL(frontend + "/fixture/common.mjs").href);
  const { formalAcceptanceTask, taskDetail } = await import(pathToFileURL(frontend + "/fixture/work.mjs").href);
  const fixture = await startFixtureServer(dist);
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  const detail = taskDetail(formalAcceptanceTask);
  const taskId = detail.task.id, deliveryId = detail.deliveries[0].id;
  const relayId = "e1ed9424-33ee-46b3-bfd1-ab5ca6680df2", observationId = "82c686c5-8f5f-4308-aa89-571aa907d227";
  const createdAt = detail.deliveries[0].createdAt;
  const observation = { id: observationId, projectId, taskId, deliveryId, createdAt, observer: actorId, actorId,
    observerKind: "human", result: "used", reason: "核对汇总", evidence: "已核对固定报告的两个数和合计。" };
  const base = "**/api/projects/" + projectId + "/tasks/" + taskId;

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const page = await browser.newPage({ viewport: { width, height }, locale: "zh-CN" });
    let mayLink = false, reads = 0, links = 0;
    let item = { projectId, relayId, taskId, taskRevisionId: detail.revision.id, deliveryId, createdAt,
      stage: "candidate", state: "pending", mode: "human", version: 1, recipientActorId: actorId,
      scopeKey: "read-fixed-report", scopeDescription: "使用固定汇总报告", humanReadAt: null as string | null,
      observationId: null as string | null, observationResult: null as string | null };
    await page.route("**/api/session", async route => {
      const response = await route.fetch();
      const session = await response.json();
      await route.fulfill({ response, json: { ...session, principal: { ...session.principal,
        projectPermissions: { [projectId]: [mayLink ? "task" : "document"] } } } });
    });
    await page.route(base, route => route.fulfill({ json: { ...detail, observations: [observation] } }));
    await page.route(base + "/acceptance-relay", route => route.fulfill({ json: { items: [item], canLinkObservation: mayLink } }));
    await page.route(base + "/acceptance-relay/" + relayId + "/read", route => {
      const payload = route.request().postDataJSON();
      assert.equal(payload.expectedVersion, 1);
      reads += 1;
      item = { ...item, humanReadAt: createdAt, version: 2 };
      return route.fulfill({ json: { status: "recorded", operationId: payload.operationId, items: [item] } });
    });
    await page.route(base + "/acceptance-relay/" + relayId + "/observation", route => {
      const payload = route.request().postDataJSON();
      assert.ok(mayLink);
      assert.equal(payload.expectedVersion, 2);
      assert.equal(payload.observationId, observationId);
      links += 1;
      item = { ...item, observationId, observationResult: "used", version: 3 };
      return route.fulfill({ json: { status: "recorded", operationId: payload.operationId, items: [item] } });
    });
    const open = async () => {
      await page.goto(fixture.base + "/p/" + projectId + "/tasks/" + taskId + "?tab=delivery");
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
    };
    await open();
    const relay = page.getByRole("list", { name: "验收接力" });
    const read = relay.getByRole("button", { name: "确认已读验收安排" });
    await read.press("Enter");
    const readOnly = relay.getByText("已确认阅读。关联使用观察需要任务写权限。");
    await readOnly.waitFor();
    const link = relay.getByRole("button", { name: "关联本次使用观察" });
    assert.equal(await link.count(), 0);
    assert.equal(reads, 1);
    assert.equal(links, 0);
    if (relayShots) {
      await readOnly.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${relayShots}/read-only-${width}.png` });
    }

    mayLink = true;
    await open();
    await link.press("Enter");
    await relay.getByText(/使用已使用/).waitFor();
    assert.equal(await link.count(), 0);
    assert.equal(reads, 1);
    assert.equal(links, 1);
    if (relayShots) {
      await relay.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${relayShots}/linked-${width}.png` });
    }
    await page.close();
  }
});

// A late responsibility read must not move a link out from under a pressed pointer.
// Keep the ordinary list, keyboard, and single-click paths above as separate checks.
for (const [width, height, returning] of [[1440, 900, false], [390, 844, false], [390, 844, true]] as const) {
  test(`an opinion record stays under a pressed pointer while responsibility arrives at ${width}px${returning ? " after returning" : ""}`, { skip }, async t => {
    assert.ok(modulePath);
    const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
    const { startFixtureServer } = await import(pathToFileURL(frontend + "/fixture/server.mjs").href);
    const { actorId, projectId, token } = await import(pathToFileURL(frontend + "/fixture/common.mjs").href);
    const { opinionTask, taskDetail } = await import(pathToFileURL(frontend + "/fixture/work.mjs").href);
    const fixture = await startFixtureServer(dist);
    t.after(() => fixture.close());
    const browser = await chromium.launch({ headless: true, executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height }, locale: "zh-CN" });
    const answer = taskDetail(opinionTask);
    const observationId = "70001050-0000-4000-8000-000000001050";
    const api = "**/api/projects/" + projectId;
    await page.route(api + "/tasks/" + opinionTask.id, route => route.fulfill({ json: {
      ...answer, observations: [{ projectId, taskId: opinionTask.id, id: observationId, deliveryId: answer.deliveries[0].id,
        observer: actorId, actorId, observerKind: "human", result: "used", evidence: "采纳与实施另行决定。",
        reason: "读后给意见", createdAt: answer.deliveries[0].createdAt }],
    } }));
    const path = fixture.base + "/p/" + projectId + "/tasks/" + opinionTask.id;
    if (returning) {
      // Save a real reading position below the fold. After navigation the fold is closed again.
      await page.goto(path);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      await page.locator("[data-task-brief] [data-task-responsibility]").waitFor();
      await page.locator("[data-task-more] > summary").click();
      await page.evaluate(() => new Promise<void>(resolve => {
        window.addEventListener("scroll", () => resolve(), { once: true });
        window.scrollTo(0, document.documentElement.scrollHeight);
      }));
    }
    const release = Promise.withResolvers<void>();
    const responsibility = api + "/work-management/tasks/" + opinionTask.id;
    await page.route(responsibility, async route => {
      await release.promise;
      await route.continue();
    });
    const link = page.getByRole("link", { name: /查看本人意见记录/ });
    const pending = page.locator("[data-task-page]").getByRole("status").filter({ hasText: "正在核对本任务当前的进展与具体责任" });
    try {
      await page.goto(path);
      await page.getByLabel("访问令牌").fill(token);
      await Promise.all([
        page.waitForRequest(responsibility),
        page.getByRole("button", { name: "进入", exact: true }).click(),
      ]);
      await link.waitFor();
      await pending.waitFor();
      if (returning) {
        await page.waitForFunction(() => scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 1);
        await link.scrollIntoViewIfNeeded();
      } else await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      if (width === 390 && !returning) {
        // The link is above the viewport on a phone. The reader scrolls it into view, to the middle of the screen: not to the very top
        // of the page, where no browser keeps content in place (scroll anchoring stops at 0; with Linux's fonts the page is 619px long).
        await page.mouse.move(width / 2, height / 2);
        const back = await page.evaluate(() => { const rect = document.querySelector("[data-task-opinion] a[href*=observation]")!.getBoundingClientRect(); return Math.round(rect.top + rect.height / 2 - innerHeight / 2); });
        await page.mouse.wheel(0, back);
        await page.waitForFunction(() => {
          const link = document.querySelector("[data-task-opinion] a[href*=observation]");
          const rect = link?.getBoundingClientRect();
          return rect && rect.top >= 0 && rect.bottom <= innerHeight;
        });
      }
      const box = await link.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= height);
      if (width === 390 && !returning) assert.ok(await page.evaluate(() => scrollY > 0), "the reader is not at the very top of the page");
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const hit = () => link.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), point);
      await page.mouse.move(point.x, point.y);
      assert.equal(await hit(), true, "the initial press lands on the record link");
      const geometry = () => page.evaluate(() => { const b = document.querySelector("[data-task-brief]")!.getBoundingClientRect(); const l = document.querySelector("[data-task-opinion] a[href*=observation]")!.getBoundingClientRect();
        return { scrollY, max: document.documentElement.scrollHeight - innerHeight, briefH: Math.round(b.height), briefTop: Math.round(b.top), linkTop: Math.round(l.top), linkH: Math.round(l.height), font: getComputedStyle(document.body).fontFamily.slice(0, 40) }; });
      const before = await geometry();
      await page.mouse.down();
      release.resolve();
      await pending.waitFor({ state: "hidden" });
      await page.locator("[data-task-brief] [data-task-responsibility]").waitFor();
      const onLink = await hit();
      const after = await geometry();
      await page.mouse.up();
      assert.equal(onLink, true, `the same release position still lands on the record link (point ${JSON.stringify(point)} before ${JSON.stringify(before)} after ${JSON.stringify(after)})`);
      const current = page.locator('[data-observation="' + observationId + '"][aria-current="true"]');
      await current.waitFor();
      assert.equal(new URL(page.url()).searchParams.get("observation"), observationId);
      assert.match(await current.innerText(), /采纳与实施另行决定/);
      await page.waitForFunction(id => {
        const rect = document.querySelector('[data-observation="' + id + '"]')?.getBoundingClientRect();
        return !!rect && rect.top >= 0 && rect.top < innerHeight / 2 + 60;
      }, observationId);
    } finally {
      release.resolve();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}
