// The desktop client's Task page, clicked in a real browser. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, sessionKey, taskId, at, read, words, turn, chatOf, type Scene, stood, open, pages, push, request, toToday, now, pass } from "./desktop-pages-harness";
import { taskKit, waitingMap } from "./desktop-task-kit";

/** A heading's size and weight. */
const look = (found: any) => found.evaluate((element: Element) => { const { fontSize, fontWeight } = getComputedStyle(element); return `${fontSize} ${fontWeight}`; });

/** A button that is not to be pressed stays where it is, dimmed, and says why to who rests on it. */
const dimmed = (scope: any, name: string, why: string) => scope.getByRole("button", { name, exact: true })
  .and(scope.locator(`[aria-disabled="true"][aria-description="${why}"]`)).waitFor({ timeout: 5_000 });

test("the Task page: what is asked is answered there, and words half typed stay", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const map = waitingMap();
  const detail = (more: Record<string, unknown> = {}) => ({
    task: { id: taskId, title: "把导出改对", state: "todo", owner: uuid(100), content: "## 出了什么事\n导出对不上", currentRevisionId: "rev", version: 1 },
    revision: { id: "rev", content: "## 出了什么事\n导出对不上", acceptance: "1. 甲", createdAt: at(1), basisSetId: null }, basis: null,
    proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] },
    deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
    completion: { boundary: "used", met: false, handedOver: null, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } }, ...more,
  });
  const scene = (task: unknown, more: Partial<Scene> = {}): Scene => ({ chat: chatOf([words("q", "看一下")], [turn()]), ...more, resources: {
    "resource:goalMap": read(map), [`resource:task:${taskId}`]: read(task), [`resource:taskAssignment:${taskId}`]: read({ assignment: { state: "assigned", target: { kind: "owned", sessionId } } }),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] },
      { id: "m2", name: "统筹", roleId: uuid(101), chat: { sessionKey: "owned:lead" }, sessionId: uuid(201), state: "idle", sessionIds: [uuid(201)] }] }),
  } });
  const toTask = async (page: any) => {
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
    const list = page.getByRole("button", { name: "列表", exact: true });
    await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
    if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
    const row = page.locator("main li button").filter({ hasText: "把导出改对" }).first();
    await row.waitFor({ timeout: 5_000 });
    // By the keyboard: a list that has just come up takes no press of the pointer for a moment, and this is only the way there.
    await row.press("Enter");
    await page.getByRole("region", { name: "说明和验收" }).or(page.getByRole("region", { name: "真用下来" })).first().waitFor({ timeout: 5_000 })
      ;
    await stood(page);
  };

  await t.test("work is not set going on a reading that is not the latest, nor with no connection", async t => {
    const { page } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" });
    await start.waitFor({ timeout: 5_000 });
    const none = { items: [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] };
    // Read again for a moment: nothing turns grey, and a press is held for what the reading says.
    await push(page, "resource:decisions", { ...read(none), freshness: "checking" });
    await stood(page);
    assert.equal(await start.isDisabled(), false);
    await start.click();
    await main.getByRole("status", { name: "正在核对最新的" }).waitFor({ timeout: 5_000 });
    for (const freshness of ["failed", "saved"]) {
      await push(page, "resource:decisions", { ...read(none), freshness });
      await dimmed(main, "让统筹开工", "没读到最新的，先不能开工");
    }
    await push(page, "resource:decisions", read(none));
    await start.waitFor({ timeout: 5_000 });
    await push(page, "link", { state: "offline" });
    await dimmed(main, "让统筹开工", "现在离线，接上以后才能开工");
  });

  await t.test("turned down after the page was left and come back to: the words are in the box again, and why", async t => {
    const used = detail({ task: { ...detail().task, state: "in_progress" }, deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), actorId: uuid(100), technicalEvidence: "跑过了" }],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page, sent } = await open(t, dist, scene(used));
    await toTask(page);
    const bad = page.getByRole("button", { name: "不好用" }), box = page.getByRole("textbox", { name: "哪里不对" });
    await bad.click();
    await box.fill("第三列还是英文");
    await page.evaluate("window.slow = true");
    await stood(page);
    await page.getByRole("button", { name: "让它接着改" }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    assert.deepEqual((await sent("command.run")).map(input => [input.command.result, input.command.seen]), [["bad", "第三列还是英文"]]);
    await toToday(page);
    await toTask(page);
    await page.evaluate(() => (window as any).answerCommand({ status: "rejected", operationId: crypto.randomUUID(), error: { code: "VERSION_CONFLICT", message: "版本变了" }, currentVersion: null }));
    await page.locator("main form [role=alert]").waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "第三列还是英文");
    assert.equal(await bad.getAttribute("aria-pressed"), "true");
  });

  await t.test("a question is not answered from a reading that could not be had again", async t => {
    const asked = { ...request(["按下单时间", "按退款时间"]), title: "时间按哪个算", detail: "时间按哪个算", taskId };
    const reading = { items: [asked], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] };
    const { page, sent } = await open(t, dist, scene(detail(), { decisions: [asked] }));
    await toTask(page);
    const card = page.locator("main").getByRole("region", { name: "需要你选择" }), option = card.getByRole("button", { name: /按下单时间/ });
    await option.waitFor({ timeout: 5_000 });
    await push(page, "resource:decisions", { ...read(reading), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
    await card.getByText("没读到最新的，先不能回答").waitFor({ timeout: 5_000 });
    assert.equal(await option.isDisabled(), true);
    await card.focus();
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    assert.equal((await sent("command.run")).length, 0);
    await push(page, "resource:decisions", read(reading));
    await stood(page);
    await option.click();
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "command.run").length === 1, undefined, { timeout: 5_000 });
  });

  await t.test("handed in and nothing to try, that side does not stand empty: what was written is there", async t => {
    const accepted = detail({ task: { ...detail().task, state: "done", currentRevisionId: "rev2" }, revision: { ...detail().revision, id: "rev2" },
      closures: [{ id: uuid(800), deliveryId: uuid(302), actorId: "owner", createdAt: at(6), acceptanceEvidence: "看到了" }],
      deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), actorId: "owner", technicalEvidence: "跑过了" }],
      observations: [{ id: uuid(600), deliveryId: uuid(302), observer: "owner", observerKind: "human", actorId: "owner", result: "used", reason: "三处都对得上", evidence: "逐处看的", createdAt: at(5) }],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: "someone", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page } = await open(t, dist, scene(accepted));
    await toTask(page);
    const yours = page.locator("main").getByRole("region", { name: "说明和验收" }).getByRole("region", { name: "你交过的" });
    await yours.getByText("三处都对得上").waitFor({ timeout: 5_000 });
    await yours.getByText("通过", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("a question about the Task stands on its page once, and work is not set going before it is answered", async t => {
    const asked = { ...request(["按下单时间", "按退款时间"]), title: "时间按哪个算", detail: "时间按哪个算", taskId };
    const { page, sent } = await open(t, dist, scene(detail(), { decisions: [asked] }));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" });
    await dimmed(main, "让统筹开工", "先答上面问你的，再开工");
    await main.getByRole("tab", { name: "对话" }).click();
    await main.getByRole("textbox", { name: "给开发甲发消息" }).waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("region", { name: "需要你选择" }).count(), 1, "not a second card in the chat");
    await main.getByRole("tab", { name: "开工前" }).click();
    await stood(page);
    await main.getByRole("button", { name: /按下单时间/ }).click();
    await start.waitFor({ timeout: 5_000 });
    await main.getByRole("status").filter({ hasText: "按下单时间" }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("command.run")).map(input => input.command.answer), ["按下单时间"]);
  });

  await t.test("what was seen, half typed, is there after leaving; what was typed of an earlier delivery is told", async t => {
    const used = detail({ task: { ...detail().task, state: "in_progress" }, deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), actorId: uuid(100), technicalEvidence: "跑过了" }],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page, sent } = await open(t, dist, scene(used, { drafts: { [`words:${taskId}:${uuid(301)}:use`]: "上一版第三列不对" } }));
    await toTask(page);
    const told = page.getByRole("alert").filter({ hasText: "交付换过了" });
    await told.filter({ hasText: "上一版第三列不对" }).waitFor({ timeout: 5_000 });
    const box = page.getByRole("textbox", { name: "用的时候看到了什么" });
    assert.equal(await box.inputValue(), "");
    await box.fill("这一版第三列还是英");
    await toToday(page);
    await toTask(page);
    assert.equal(await box.inputValue(), "这一版第三列还是英");
    await told.getByRole("button", { name: "知道了" }).click();
    await told.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual((await sent("command.run")), [], "nothing is sent by typing or leaving");
  });
});

test("the Task page: what was handed in opens, the times are the ones that happened, and Esc goes back", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const map = waitingMap(), documentId = uuid(701), title = "把导出改对，" + "并且每一笔都要和银行到账对得上，".repeat(8) + "差一分钱也要说清";
  const detail = (more: Record<string, unknown> = {}, delivery: Record<string, unknown> = {}) => ({
    task: { id: taskId, title, state: "in_progress", owner: uuid(100), content: "## 出了什么事\n导出对不上", currentRevisionId: "rev", version: 3 },
    revision: { id: "rev", content: "## 出了什么事\n导出对不上", acceptance: "1. 甲", createdAt: at(9), basisSetId: null }, basis: null,
    proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] },
    deliveries: [{ id: "d1", projectId: uuid(1), taskId, taskRevisionId: "rev", actorId: "owner", createdAt: at(6), technicalResult: "passed", technicalEvidence: "自己跑过一遍",
      artifactRef: `document:${documentId}@${uuid(702)}`, artifactRevision: uuid(702), ...delivery }],
    observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
    completion: { boundary: "used", met: false, handedOver: null, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } }, ...more,
  });
  const wording = (id: string, state: string, minute: number) => ({ revision: { id, state, createdAt: at(minute), actorId: "owner", reason: "照着改" }, basis: null });
  const scene = (task: unknown): Scene => ({ clock: at(30), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": read(map), [`resource:task:${taskId}`]: read(task), [`resource:taskAssignment:${taskId}`]: read({ assignment: null }),
    "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, identityKind: "human" }),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] },
      { id: "m2", name: "统筹", roleId: uuid(101), chat: { sessionKey: "owned:lead" }, sessionId: uuid(201), state: "idle", sessionIds: [uuid(201)] }] }),
    [`resource:taskRevisions:${taskId}`]: read([wording("r0", "todo", 1), wording("r1", "in_progress", 2), wording("rev", "in_progress", 9)]),
    [`resource:document:${documentId}`]: read({ document: { id: documentId, title: "盘点说明" } }),
  } });
  const toTask = async (page: any) => {
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
    const list = page.getByRole("button", { name: "列表", exact: true });
    await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
    if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
    const row = page.locator("main li button").filter({ hasText: "把导出改对" }).first();
    await row.waitFor({ timeout: 5_000 });
    // By the keyboard: a list that has just come up takes no press of the pointer for a moment, and this is only the way there.
    await row.press("Enter");
    await page.locator("main header h1").waitFor({ timeout: 5_000 });
    await stood(page);
  };

  await t.test("a picture in the Document handed in is that revision's own attachment, and one it does not have is said to be missing", async t => {
    const two = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,2,0,0,0,1,8,2,0,0,0,123,64,232,221,0,0,0,11,73,68,65,84,120,156,99,104,0,3,0,10,135,3,1,196,198,31,102,0,0,0,0,73,69,78,68,174,66,96,130];
    const handed = { words: "看这张\n\n![改后](shot.png)\n\n![另一张](gone.png)", pictures: [{ path: "shot.png", bytes: two }] };
    const { page, sent } = await open(t, dist, { ...scene(detail()), handed });
    await toTask(page);
    const main = page.locator("main");
    await main.getByRole("tab", { name: "交来的" }).click();
    const article = main.getByRole("article", { name: "盘点说明" });
    await article.getByRole("img", { name: "改后" }).waitFor({ timeout: 5_000 });
    assert.equal(await article.getByRole("img", { name: "改后" }).evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth)), 2);
    await article.getByText("附件里没有这张图").waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("document.pictures")).map(input => [input.documentId, input.revisionId]), [[documentId, uuid(702)]]);
  });

  await t.test("what was handed in says how its pull request stands and what it is called", async t => {
    const address = "https://code.example/a/b/pull/12";
    const snapshot = { number: 12, title: "按钮跟着屏幕宽度走", url: address, state: "merged", headBranch: "fix", baseBranch: "main", headSha: "a".repeat(40), commitCount: 1, checks: [] };
    const scened = scene(detail({}, { artifactRef: address, artifactRevision: "a".repeat(40) }));
    const { page } = await open(t, dist, { ...scened, resources: { ...scened.resources,
      [`resource:taskPullRequests:${taskId}`]: read({ items: [{ number: 12, snapshot, fetchedAt: at(9), stale: false, error: null }] }) } });
    await toTask(page);
    const main = page.locator("main");
    await main.getByRole("tab", { name: "交来的" }).click();
    const card = main.getByRole("tabpanel", { name: "交来的" });
    await card.getByText("按钮跟着屏幕宽度走", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await card.getByText("已合并", { exact: true }).count(), 1);
    if (process.env.EVOLOOP_TASK_SHOTS) await page.screenshot({ path: `${process.env.EVOLOOP_TASK_SHOTS}/task-pull-request.png` });
    // The client itself could not ask again: what it still holds says nothing of what may have changed since.
    const held = (state: string) => ({ ...read({ items: [{ number: 12, snapshot: { ...snapshot, state }, fetchedAt: at(9), stale: false, error: null }] }),
      freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
    await push(page, `resource:taskPullRequests:${taskId}`, held("open"));
    await card.getByText("已合并", { exact: true }).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await card.getByText("开着", { exact: true }).count(), 0);
    assert.equal(await card.getByText("按钮跟着屏幕宽度走", { exact: true }).count(), 1);
    await push(page, `resource:taskPullRequests:${taskId}`, held("merged"));
    await card.getByText("已合并", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("a linked pull request that the delivery does not name is not shown as what was handed in", async t => {
    const linked = "https://code.example/a/b/pull/12", named = "https://code.example/a/b/pull/7";
    const pulls = { [`resource:taskPullRequests:${taskId}`]: read({ items: [{ number: 12, snapshot: { number: 12, url: linked } }] }) };
    for (const [delivery, handed] of [[{}, null], [{ artifactRef: named, artifactRevision: "a".repeat(40) }, named]] as const) {
      const scened = scene(detail({}, delivery));
      const { page } = await open(t, dist, { ...scened, resources: { ...scened.resources, ...pulls } });
      await toTask(page);
      const main = page.locator("main"), head = main.locator("header");
      await main.getByRole("tab", { name: "交来的" }).click();
      const theirs = main.getByRole("region", { name: "这件任务关联的 PR" });
      if (handed) {
        await main.getByRole("button", { name: "打开 PR 7", exact: true }).first().waitFor({ timeout: 5_000 });
        assert.equal(await theirs.count(), 0);
        assert.equal(await head.getByRole("button", { name: /打开 PR/ }).innerText(), "打开 PR 7");
      } else {
        await theirs.getByRole("button", { name: "打开 PR 12" }).waitFor({ timeout: 5_000 });
        assert.equal(await head.getByRole("button", { name: /打开 PR/ }).count(), 0);
        assert.equal(await main.getByRole("button", { name: /打开 PR/ }).count(), 1);
      }
    }
  });

  await t.test("the pull request opened is the one at the address the delivery wrote, not the same number here", async t => {
    const theirs = "https://code.example/c/d/pull/12", scened = scene(detail({}, { artifactRef: theirs, artifactRevision: "a".repeat(40) }));
    const { page, sent } = await open(t, dist, { ...scened, resources: { ...scened.resources,
      [`resource:taskPullRequests:${taskId}`]: read({ items: [{ number: 12, snapshot: { number: 12, url: "https://code.example/a/b/pull/12" } }] }) } });
    await toTask(page);
    await page.locator("main header").getByRole("button", { name: "打开 PR 12" }).click();
    assert.deepEqual((await sent("external.open")).map(input => input.url), [theirs]);
  });

  await t.test("the change records say they were not read only when the reading is over and brought nothing", async t => {
    // Until the wordings are read, the records tell the current one by its own author.
    const task = detail(), scened = scene({ ...task, revision: { ...task.revision, actorId: "owner", reason: "照着改" } });
    const history = `resource:taskRevisions:${taskId}`, unread = { data: null, readAt: null, error: null };
    const { page } = await open(t, dist, { ...scened, resources: { ...scened.resources, [history]: { ...unread, freshness: "checking" } } });
    await toTask(page);
    const main = page.locator("main"), said = main.getByRole("status").filter({ hasText: "记录不全" });
    await main.getByRole("tab", { name: "记录" }).click();
    await main.getByRole("list", { name: "记录" }).waitFor({ timeout: 5_000 });
    assert.equal(await said.count(), 0);
    await push(page, history, { ...unread, freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
    await said.waitFor({ timeout: 5_000 });
    await push(page, history, read([]));
    await said.waitFor({ state: "detached", timeout: 5_000 });
    // Who it was handed to and taken from is read apart: not read, or not read to the end, is said just so.
    for (const name of ["taskHandoffs", "taskAssignmentHistory"]) {
      await push(page, `resource:${name}:${taskId}`, { ...unread, freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
      await said.waitFor({ timeout: 5_000 });
      await push(page, `resource:${name}:${taskId}`, read({ items: [], nextCursor: null }));
      await said.waitFor({ state: "detached", timeout: 5_000 });
      await push(page, `resource:${name}:${taskId}`, read({ items: [], nextCursor: 5 }));
      await said.waitFor({ timeout: 5_000 });
      await push(page, `resource:${name}:${taskId}`, read({ items: [], nextCursor: null }));
      await said.waitFor({ state: "detached", timeout: 5_000 });
    }
  });

  await t.test("the Document handed in is read on the right; a long title unfolds; Esc goes to the box first, then back", async t => {
    const { page, sent } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main"), head = main.locator("header h1 button");
    assert.equal(await head.getAttribute("aria-expanded"), "false");
    const low = (await head.boundingBox())!.height;
    await head.click();
    assert.ok((await head.boundingBox())!.height > low, "all of the title, on more than one line");
    assert.match(await main.getByRole("list", { name: "走到哪一步" }).innerText(), /写清[\s\S]*16:02/, "when work first got under way, not when it was last reworded");

    await main.getByRole("tab", { name: "交来的" }).click();
    await main.getByRole("article", { name: "盘点说明" }).getByText("这是交来的那一版。").waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("document.words")).map(input => [input.documentId, input.revisionId]), [[documentId, uuid(702)]]);
    await main.getByRole("tab", { name: "记录" }).click();
    assert.match(await main.getByRole("list", { name: "记录" }).innerText(), /开工[\s\S]*写下任务/);

    await stood(page);
    await main.getByRole("button", { name: "不对" }).click();
    const wrong = main.getByRole("textbox", { name: "第 1 处哪里不对" });
    await wrong.waitFor({ timeout: 5_000 });
    // Words half typed stay, and their place with them: Esc only leaves the box.
    await wrong.fill("打了一半");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    assert.equal(await wrong.count(), 1, "the words and their place are still there");
    assert.deepEqual([await wrong.inputValue(), await wrong.evaluate((input: Element) => input === document.activeElement)], ["打了一半", false]);
    assert.equal(await main.locator("header h1").count(), 1, "the first Esc is the box's");
    // Emptied, Esc takes the place back with it.
    await wrong.fill("");
    await page.keyboard.press("Escape");
    await wrong.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await main.locator("header h1").count(), 1, "the first Esc is the box's");
    await page.keyboard.press("Escape");
    await main.locator("li button").filter({ hasText: "把导出改对" }).first().waitFor({ timeout: 5_000 });
  });

  await t.test("a pull request opens outside by the address the hand-over wrote", async t => {
    const address = "https://example.com/acme/shop/pull/42";
    const { page, sent } = await open(t, dist, scene(detail({}, { artifactRef: address, artifactRevision: "0".repeat(40) })));
    await toTask(page);
    await page.locator("main").getByRole("tab", { name: "交来的" }).click();
    await page.locator("main [role=tabpanel]").getByRole("button", { name: "打开 PR 42" }).click();
    assert.deepEqual((await sent("external.open")).map(input => input.url), [address]);
  });

  await t.test("real use: what did not serve is asked for and never recorded as what served; what served is recorded as pressed", async t => {
    const done = detail({ task: { id: taskId, title, state: "in_progress", owner: uuid(100), content: "做好了", currentRevisionId: "rev", version: 4 },
      deliveries: [{ id: "d1", projectId: uuid(1), taskId, taskRevisionId: "rev", actorId: uuid(100), createdAt: at(6), technicalResult: "passed", technicalEvidence: "跑过了", artifactRef: "repo:docs/export.md", artifactRevision: "1" }],
      completion: { boundary: "used", met: false, handedOver: { deliveryId: "d1", handedOverAt: at(7) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page, sent } = await open(t, dist, scene(done));
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("textbox", { name: "哪里不对" }), bad = main.getByRole("button", { name: "不好用" }),
      good = main.getByRole("button", { name: "好用", exact: true }), go = main.getByRole("button", { name: "让它接着改" });
    await bad.click();
    assert.equal(await box.evaluate((element: HTMLElement) => element === element.ownerDocument.activeElement), true);
    await stood(page);
    await go.click();
    await main.getByPlaceholder("写一句哪里不对，再按").waitFor({ timeout: 5_000 });
    assert.equal(await box.getAttribute("aria-invalid"), "true");
    await box.fill("第三列还是英文");
    assert.equal(await box.getAttribute("aria-invalid"), "false");
    // With words in the box a second press does not take it back: 好用 would then record them as what served.
    await stood(page);
    await bad.click();
    assert.equal(await bad.getAttribute("aria-pressed"), "true");
    // Left and come back to, it is still a complaint, and 好用 does not take it for what was seen.
    await toToday(page);
    await toTask(page);
    assert.equal(await box.inputValue(), "第三列还是英文");
    assert.equal(await bad.getAttribute("aria-pressed"), "true");
    await stood(page);
    await good.click();
    await main.getByText("框里写的是哪里不对，清掉再按“好用”").waitFor({ timeout: 5_000 });
    assert.equal((await sent("command.run")).length, 0);
    // Taken back and pressed with nothing written, it is recorded as pressed.
    await box.fill("");
    await stood(page);
    await bad.click();
    assert.equal(await bad.getAttribute("aria-pressed"), "false");
    await stood(page);
    await good.click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    const [command] = (await sent("command.run")).map(input => input.command);
    assert.deepEqual([command.result, command.seen], ["good", "没写字，按了‘好用’"]);
  });

  await t.test("a verdict the service never got keeps every mark and word of it", async t => {
    const { page } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main"), back = main.getByRole("button", { name: "退回，让它改" });
    await page.evaluate("window.lost = true");
    await main.getByRole("button", { name: "不对", exact: true }).click();
    await main.getByRole("textbox", { name: "第 1 处哪里不对" }).fill("少了一笔");
    await main.getByRole("button", { name: "这处不对" }).click();
    await stood(page);
    await back.click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'operation.look')");
    // Something else on its way makes the page look over what it keeps, ahead of the box's own next look.
    await page.evaluate("window.standing = { state: 'unknown' }");
    await push(page, "operations", [{ operationId: "other", type: "chat.send", createdAt: at(8), state: "sending", error: null }]);
    await main.getByRole("alert").filter({ hasText: "没送到，再点一次" }).waitFor({ timeout: 8_000 });
    await main.getByText("少了一笔").first().waitFor({ timeout: 2_000 });
    await back.waitFor({ timeout: 2_000 });
    assert.equal(await page.getByText(/没有交上去/).count(), 0);
  });

  await t.test("after the hand-in the page says which it was: sent back, or passed", async t => {
    for (const [press, said] of [["不对", "退回了"], ["看到了", "通过了"]] as const) {
      const { page, sent } = await open(t, dist, scene(detail()));
      await toTask(page);
      const main = page.locator("main");
      await main.getByRole("button", { name: press, exact: true }).click();
      if (press === "不对") {
        await main.getByRole("textbox", { name: "第 1 处哪里不对" }).fill("少了一笔");
        await main.getByRole("button", { name: "这处不对" }).click();
      }
      await stood(page);
      await main.getByRole("button", { name: press === "不对" ? "退回，让它改" : "看完了，没问题" }).click();
      await main.getByRole("status").filter({ hasText: said }).first().waitFor({ timeout: 5_000 });
      if (press === "不对") {
        await main.getByRole("button", { name: "铺满" }).click();
        await page.getByRole("region", { name: "铺开" }).waitFor({ timeout: 5_000 });
        // Spread, the steps say it, once the Task is read again.
        await push(page, `resource:task:${taskId}`, read(detail({ observations: [{ id: uuid(501), deliveryId: detail().deliveries![0]!.id, observer: "owner", result: "notUsed", reason: "少了一笔", createdAt: at(6), actorId: "owner", observerKind: "human" }] })));
        const of = waitingMap();
        await push(page, "resource:goalMap", read({ ...of, tasks: [{ ...of.tasks[0]!, place: "rework", forYou: false }] }));
        await page.getByRole("region", { name: "铺开" }).getByText(/返工/).first().waitFor({ timeout: 5_000 });
        await page.keyboard.press("Escape");
      }
      assert.equal((await sent("command.run")).length, 1);
      assert.equal(await main.getByText("好了", { exact: true }).count(), 0);
    }
  });

  await t.test("started somewhere else while the page is held: no button to start it stays", async t => {
    const waiting = { task: { id: taskId, title, state: "todo", owner: uuid(100), content: "做什么", currentRevisionId: "rev", version: 1 }, deliveries: [] };
    const { page } = await open(t, dist, scene(detail(waiting)));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" });
    await start.waitFor({ timeout: 5_000 });
    await start.hover();
    await push(page, `resource:task:${taskId}`, read(detail({ ...waiting, task: { ...waiting.task, state: "in_progress", version: 2 } })));
    await start.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await start.count(), 0);
  });
});

test("the way to a Task's page by the pointer: a press as the list comes up goes nowhere, one a moment later opens it", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { detail, scene } = taskKit();
  const { page } = await open(t, dist, scene(detail(), { clock: now() }));
  // The page's clock stands still from before the list is there, so that no time passes for it but what the test gives.
  await page.clock.pauseAt(Date.now() + 1_000);
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  const list = page.getByRole("button", { name: "列表", exact: true });
  await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
  if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
  const row = page.locator("main li button").filter({ hasText: "把导出改对" }).first();
  const there = page.getByRole("region", { name: "说明和验收" });
  await row.waitFor({ timeout: 5_000 });
  await row.click();
  await pass(page, 100);
  assert.equal(await there.count(), 0);
  assert.equal(await row.count(), 1);
  await pass(page, 500);
  await row.click();
  await there.waitFor({ timeout: 5_000 });
});

test("the Task page: a press held over a reading is done only if nothing it goes by has changed, as it was at the press", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { detail, delivery, resource, scene, toTask, commands } = taskKit();
  const under = (more: Record<string, unknown> = {}) => detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery], ...more });
  const saw = (id: number, observer: string, result: string, more: Record<string, unknown> = {}) => ({ id: uuid(id), deliveryId: delivery.id, observer, result, reason: "看过了", createdAt: at(id - 496), actorId: observer, observerKind: "human", ...more });
  // Accepted and handed over: how it serves is asked of the person.
  const accepted = under({ observations: [saw(501, "owner", "used")], completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(5) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
  const handoff = { projectId: uuid(1), taskId, taskRevisionId: "rev", version: 3, teamVersion: 1, recipientActorId: "owner", assignedBy: uuid(101), actorId: "owner", at: at(3), note: "接手了", state: "accepted" };
  const record = { id: uuid(700), deliveryId: delivery.id, actorId: uuid(101), result: "bad", seen: "第三列还是英文", where: "对账", usedAt: at(6), createdAt: at(6), revision: { actorId: uuid(101) } };

  /** Pressed while the Task is read again. */
  const overAReading = async (page: any, before: unknown, press: () => Promise<void>) => {
    await push(page, resource, { ...read(before), freshness: "checking" });
    await stood(page);
    await press();
    await page.locator("main").getByRole("status", { name: "正在核对最新的" }).waitFor({ timeout: 5_000 });
  };
  /** Nothing went, whatever is said of it: looked at first, so that a press that went anyway is what fails. */
  const notSent = async (page: any, sent: (name: string) => Promise<any[]>) => {
    await page.waitForTimeout(500);
    assert.deepEqual((await commands(sent)).map((command: any) => command.type), []);
  };
  const use = async (more: { clock?: string } = {}) => {
    const opened = await open(t, dist, scene(accepted, more));
    await toTask(opened.page);
    const main = opened.page.locator("main"), box = main.getByRole("textbox", { name: "用的时候看到了什么" }), good = main.getByRole("button", { name: "好用", exact: true });
    await box.fill("对得上");
    await stood(opened.page);
    return { ...opened, main, box, good };
  };

  const was = accepted as { task: Record<string, unknown>; completion: { liveUse: Record<string, unknown> } };
  for (const [name, meanwhile, said] of [
    ["somebody recorded how it served", { completion: { ...was.completion, liveUse: { ...was.completion.liveUse, records: [record] } } }, "刚有人记了用得怎样"],
    ["another verdict of the person's own was recorded elsewhere", { observations: [saw(501, "owner", "used"), saw(502, "owner", "used")] }, "这份交付刚有人交过验收或意见"],
    ["the hand-off moved on", { personalHandoff: { ...handoff, recipientActorId: uuid(100), state: "released", version: 4 } }, "交接变了"],
    ["the Task moved on a version", { task: { ...was.task, version: 9 } }, "任务刚有改动"],
  ] as const) await t.test(`not sent: ${name}`, async () => {
    const { page, sent, main, box, good } = await use();
    await overAReading(page, accepted, () => good.click());
    await push(page, resource, read({ ...(accepted as object), ...meanwhile }));
    await notSent(page, sent);
    await main.getByText(`没发：${said}`).waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "对得上");
  });

  await t.test("not sent: the Task was closed, and its box goes with it; the words are told", async () => {
    const { page, sent, main, box, good } = await use();
    await overAReading(page, accepted, () => good.click());
    await push(page, resource, read({ ...(accepted as object), task: { ...was.task, state: "done", currentRevisionId: "rev2" }, revision: { ...detail().revision, id: "rev2" },
      closures: [{ id: uuid(800), deliveryId: delivery.id, actorId: "owner", createdAt: at(8), acceptanceEvidence: "看到了" }] }));
    await page.getByRole("alert").filter({ hasText: "任务已经关了" }).filter({ hasText: "对得上" }).waitFor({ timeout: 5_000 });
    await notSent(page, sent);
    assert.equal(await box.count(), 0);
    assert.equal(await main.getByRole("button", { name: "好用", exact: true }).count(), 0);
  });

  await t.test("not sent: another delivery came while a result was about to be handed in", async () => {
    const mine = detail({ personalHandoff: handoff });
    const { page, sent } = await open(t, dist, scene(mine));
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("textbox", { name: "结果" });
    await box.fill("打过了，说好周三");
    await stood(page);
    await overAReading(page, mine, () => main.getByRole("button", { name: "交结果" }).click());
    await push(page, resource, read(detail({ personalHandoff: handoff, deliveries: [delivery] })));
    await notSent(page, sent);
    await main.getByText("没发：换了新的交付").waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "打过了，说好周三");
  });

  for (const [name, result] of [["accepted it", "used"], ["sent it back", "failed"]] as const) await t.test(`not sent: somebody else ${name} while the person's check was about to go`, async () => {
    const review = under();
    const { page, sent } = await open(t, dist, scene(review));
    await toTask(page);
    const main = page.locator("main");
    await main.getByRole("button", { name: "看到了" }).click();
    await stood(page);
    await overAReading(page, review, () => main.getByRole("button", { name: "看完了，没问题" }).click());
    await push(page, resource, read(under({ observations: [saw(503, uuid(101), result)] })));
    await notSent(page, sent);
    await main.getByText("没发：这份交付刚有人交过验收或意见").waitFor({ timeout: 5_000 });
  });

  await t.test("what goes is what was there at the press: the box is locked meanwhile", async () => {
    const { page, sent, box, good } = await use();
    await overAReading(page, accepted, () => good.click());
    assert.equal(await box.isEditable(), false);
    assert.equal(await good.isDisabled(), true);
    await push(page, resource, read(accepted));
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "command.run"), undefined, { timeout: 5_000 });
    assert.deepEqual((await commands(sent)).map((command: any) => command.seen), ["对得上"]);
  });

  await t.test("nothing read back in five seconds: not sent, and said", async () => {
    const { page, sent, main, box, good } = await use({ clock: now() });
    await overAReading(page, accepted, () => good.click());
    await pass(page, 5_000);
    await main.getByText("没发出去，再点一次").waitFor({ timeout: 5_000 });
    assert.equal(await box.isEditable(), true);
    await push(page, resource, read(accepted));
    await stood(page);
    assert.equal((await commands(sent)).length, 0);
    assert.equal(await box.inputValue(), "对得上");
  });

  await t.test("left before it was read back: not sent, and the words are kept", async () => {
    const { page, sent, box, good } = await use();
    await overAReading(page, accepted, () => good.click());
    await toToday(page);
    await push(page, resource, read(accepted));
    await toTask(page);
    assert.equal(await box.inputValue(), "对得上");
    assert.equal((await commands(sent)).length, 0);
  });

  await t.test("an answer that does not send it back is not written as failed", async () => {
    const { page } = await open(t, dist, scene(under({ observations: [saw(504, "owner", "notUsed", { reviewVerdict: "owner", reason: "这一条要使用者定" })],
      proposal: { consumer: uuid(101), acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] } })));
    await toTask(page);
    const main = page.locator("main");
    await main.getByText("等使用者定").waitFor({ timeout: 5_000 });
    assert.equal(await main.getByText("没通过").count(), 0);
  });

  await t.test("taken records are read a few Tasks at a time, the rest in turn", async () => {
    const drafts = Object.fromEntries(Array.from({ length: 7 }, (_, n) => [`task-done:${uuid(360 + n)}:${delivery.id}:use`, JSON.stringify({ operationId: uuid(800 + n), said: ["对得上"] })]));
    const { page } = await open(t, dist, scene(detail(), { drafts }));
    const asked = (): Promise<string[]> => page.evaluate(() => [...new Set((window as any).subscribed.filter((key: string) => /^resource:task:.*0036\d$/.test(key)))]);
    await page.waitForFunction(() => (window as any).subscribed.some((key: string) => /^resource:task:.*0036\d$/.test(key)), undefined, { timeout: 5_000 });
    await page.waitForTimeout(500);
    const first = await asked();
    assert.equal(first.length, 4);
    await push(page, first[0]!, { data: null, readAt: null, freshness: "failed", error: { code: "NOT_FOUND", message: "Task was not found" } });
    await page.waitForFunction(() => new Set((window as any).subscribed.filter((key: string) => /^resource:task:.*0036\d$/.test(key))).size === 5, undefined, { timeout: 5_000 });
  });
});

test("the Task page: what only the person can do is said there, only on what is latest, and is not done twice", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { detail, delivery, resource, assignment, scene, toTask, commands, kept } = taskKit();

  // As the service answers: every step of a hand-off writes its own words over the note, and only the history keeps what was handed over.
  const handoff = { projectId: uuid(1), taskId, taskRevisionId: "rev", version: 2, teamVersion: 1, recipientActorId: "owner", assignedBy: uuid(101), actorId: uuid(101), at: at(2), note: "给老客打电话，记下怎么说的", state: "assigned" };
  const step = (state: string, version: number, note: string) => ({ ...handoff, state, version, note, actorId: "owner", at: at(version) });
  const history = `resource:taskHandoffs:${taskId}`;

  await t.test("a Task handed to me says what to take over before and after it is taken; work is not set going meanwhile", async t => {
    const { page, sent } = await open(t, dist, scene(detail({ personalHandoff: handoff })));
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("region", { name: "等你接手" });
    await box.getByRole("heading", { name: "统筹交给你接手" }).waitFor({ timeout: 5_000 });
    await box.getByText("给老客打电话，记下怎么说的").waitFor();
    assert.equal(await main.getByRole("button", { name: "让统筹开工" }).count(), 0);
    await main.getByRole("status").filter({ hasText: /^等你接手$/ }).waitFor();
    // A reason typed and then thought better of is not the result.
    await stood(page);
    await box.getByRole("button", { name: "接不了" }).click();
    await box.getByRole("textbox", { name: "为什么接不了" }).fill("这两天不在");
    await stood(page);
    await box.getByRole("button", { name: "不退了" }).click();
    await stood(page);
    await box.getByRole("button", { name: "接过来" }).click();
    await main.getByRole("status", { name: "已经记下，还在读回。" }).waitFor({ timeout: 5_000 });
    const [first, ...others] = await commands(sent);
    assert.deepEqual([first.type, first.action, first.expectedVersion, others.length], ["task.handoff.respond", "accept", 2, 0]);
    await toToday(page);
    await toTask(page);
    await main.getByRole("status", { name: "已经记下，还在读回。" }).waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("button", { name: "接过来" }).isDisabled(), true);
    const accepted = step("accepted", 3, "接手了");
    await push(page, history, read({ items: [accepted, handoff], nextCursor: null }));
    await push(page, resource, read(detail({ personalHandoff: accepted })));
    const taken = main.getByRole("region", { name: "你接手的" });
    await taken.getByRole("heading", { name: "你接手了，做完在这里交结果" }).waitFor({ timeout: 5_000 });
    await taken.getByText("给老客打电话，记下怎么说的").waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("status", { name: "已经记下，还在读回。" }).count(), 0);
    assert.equal(await taken.getByRole("textbox", { name: "结果" }).inputValue(), "");
    assert.deepEqual(Object.keys(await kept(sent)).filter(key => key.startsWith("words:")), [], "nothing is left to be told as unsent");
    await main.getByRole("status").filter({ hasText: /^你接手了$/ }).waitFor();
    // Where the step that handed it over cannot be had, the Task's own words stand there.
    await push(page, history, { data: null, readAt: null, freshness: "failed", error: { code: "HTTP_404", message: "没有" } });
    await taken.getByText("导出对不上").waitFor({ timeout: 5_000 });
  });

  await t.test("a result that did not get through goes back into its box; handed in, the page says whose turn it is", async t => {
    const accepted = step("accepted", 3, "接手了");
    const given = scene(detail({ personalHandoff: accepted }));
    given.resources![history] = read({ items: [accepted, handoff], nextCursor: null });
    const { page } = await open(t, dist, given);
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("textbox", { name: "结果" });
    await box.fill("打过了，三位都记下了");
    await page.evaluate(() => { (window as any).refuse = { code: "VERSION_CONFLICT", message: "版本变了" }; });
    await stood(page);
    await main.getByRole("button", { name: "交结果" }).click();
    await main.getByRole("region", { name: "你接手的" }).getByRole("alert").waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "打过了，三位都记下了");
    const submitted = step("submitted", 4, "打过了，三位都记下了");
    await push(page, history, read({ items: [submitted, accepted, handoff], nextCursor: null }));
    await push(page, resource, read(detail({ personalHandoff: submitted })));
    await main.getByText("给老客打电话，记下怎么说的").waitFor({ timeout: 5_000 });
    await main.getByRole("region", { name: "交接" }).getByRole("status").filter({ hasText: "结果交上去了" }).waitFor({ timeout: 5_000 });
    await main.locator("[role=status]").filter({ hasText: /^结果交上去了，等.+核对$/ }).nth(1).waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("status").filter({ hasText: /^等你接手$/ }).count(), 0);
  });

  await t.test("what was taken of a Task nobody opens again is let go when that delivery is gone, the Task closed or not there", async t => {
    const other = uuid(350), key = (task: string, of: string, what: string) => `task-done:${task}:${of}:${what}`;
    const record = JSON.stringify({ operationId: uuid(501), said: ["说过的话", "[]", "[]"] });
    const delivery = { id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), taskId };
    const current = key(taskId, uuid(302), "opinion"), older = key(taskId, uuid(301), "opinion"), started = key(taskId, "rev", "say:start"), served = key(taskId, uuid(302), "use"), lost = key(other, uuid(303), "opinion");
    const { page } = await open(t, dist, { ...scene(detail({ deliveries: [delivery] })), drafts: { [current]: record, [older]: record, [started]: record, [served]: record, [lost]: record } });
    const left = () => page.evaluate(async () => (await (window as any).evoloop.request("draft.under", { prefix: "task-done:" })).value.drafts.map((item: any) => item.key).sort());
    const until = async (expected: string[]) => {
      await page.waitForFunction(async count => (await (window as any).evoloop.request("draft.under", { prefix: "task-done:" })).value.drafts.length === count, expected.length, { timeout: 5_000 });
      assert.deepEqual(await left(), [...expected].sort());
    };
    // Of an earlier delivery: gone. The rest still wait to be read back.
    await until([current, started, served, lost]);
    await push(page, `resource:task:${other}`, { data: null, readAt: null, freshness: "failed", error: { code: "NOT_FOUND", message: "Task was not found" } });
    await until([current, started, served]);
    // Closed: nothing will offer any of them again. Closing words the Task anew, so what was taken of its delivery goes with the rest.
    await push(page, resource, read(detail({ deliveries: [delivery], task: { ...detail().task, state: "done", currentRevisionId: "rev2" }, revision: { ...detail().revision, id: "rev2" },
      closures: [{ id: uuid(800), deliveryId: delivery.id, actorId: "owner", createdAt: at(8), acceptanceEvidence: "看到了" }] })));
    await until([]);
  });

  await t.test("turned back to whoever gave it, a Task is not set going; let go, it can be again", async t => {
    const returned = step("returned", 3, "这两天不在");
    const { page } = await open(t, dist, scene(detail({ personalHandoff: returned })));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" });
    await main.getByText("已经退回给统筹，等统筹处理").waitFor({ timeout: 5_000 });
    assert.equal(await start.count(), 0);
    assert.equal(await main.getByText("可以开工了").count(), 0);
    await push(page, resource, read(detail({ personalHandoff: step("released", 4, "先放着") })));
    await start.waitFor({ timeout: 5_000 });
  });

  await t.test("a history read before this hand-off does not give what an earlier one asked for", async t => {
    const earlier = [step("accepted", 3, "接手了"), handoff], now = step("accepted", 6, "接手了");
    const given = scene(detail({ personalHandoff: now }));
    given.resources![history] = { ...read({ items: earlier, nextCursor: null }), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } };
    const { page } = await open(t, dist, given);
    await toTask(page);
    const box = page.locator("main").getByRole("region", { name: "你接手的" });
    await box.getByText("导出对不上").waitFor({ timeout: 5_000 });
    assert.equal(await box.getByText("给老客打电话，记下怎么说的").count(), 0);
    await push(page, history, read({ items: [now, step("assigned", 5, "原判据 1：甲\n退回原因：少两位"), ...earlier], nextCursor: null }));
    await box.getByText("退回原因：少两位").waitFor({ timeout: 5_000 });
  });

  await t.test("nothing is set going or handed in on a Task that could not be read again", async t => {
    const { page, sent } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" }), held = main.getByRole("status", { name: "正在核对最新的" });
    await start.waitFor({ timeout: 5_000 });
    for (const key of [resource, assignment]) {
      const before = key === resource ? detail() : { assignment: null };
      // Read again for a moment: nothing turns grey, and a press is held.
      await push(page, key, { ...read(before), freshness: "checking" });
      await stood(page);
      assert.equal(await start.isDisabled(), false);
      await start.click();
      await held.waitFor({ timeout: 5_000 });
      await push(page, key, { ...read(before), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
      await dimmed(main, "让统筹开工", "没读到最新的任务，先不能开工");
      // What was held is said to have gone nowhere.
      await main.getByText("没发出去", { exact: true }).waitFor({ timeout: 5_000 });
      await push(page, key, read(before));
      await start.waitFor({ timeout: 5_000 });
    }
    // Held, and read back changed: what was pressed on is not what is there now.
    await push(page, resource, { ...read(detail()), freshness: "checking" });
    await stood(page);
    await start.click();
    await push(page, resource, read(detail({ task: { ...(detail() as any).task, version: 9 } })));
    await main.getByText("没发：任务刚有改动").waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    // Held, and read back as it was: sent, once.
    await push(page, resource, read(detail()));
    await push(page, resource, { ...read(detail()), freshness: "checking" });
    await stood(page);
    await start.click();
    await held.waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    await push(page, resource, read(detail()));
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "chat.send").length === 1, undefined, { timeout: 5_000 });
    const review = detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery] });
    await push(page, resource, read(review));
    await main.getByRole("button", { name: "看现在的" }).or(main.getByRole("button", { name: "看到了" })).first().waitFor({ timeout: 5_000 });
    if (await main.getByRole("button", { name: "看现在的" }).count()) await main.getByRole("button", { name: "看现在的" }).click();
    await stood(page);
    await main.getByRole("button", { name: "看到了" }).click();
    const hand = main.getByRole("button", { name: "看完了，没问题" });
    await hand.waitFor({ timeout: 5_000 });
    await push(page, resource, { ...read(review), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
    await dimmed(main, "看完了，没问题", "没读到最新的任务，先不能交");
  });

  await t.test("a verdict the service took and the Task does not show yet stays taken, after leaving and after opening again", async t => {
    const review = detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery] });
    const { page, sent } = await open(t, dist, scene(review));
    await toTask(page);
    const main = page.locator("main"), taken = main.getByRole("status", { name: "已经记下，还在读回。" });
    await main.getByRole("button", { name: "看到了" }).click();
    await stood(page);
    await main.getByRole("button", { name: "看完了，没问题" }).click();
    await taken.waitFor({ timeout: 5_000 });
    await toToday(page);
    await toTask(page);
    await taken.waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("button", { name: "看完了，没问题" }).count(), 0);
    assert.equal(await main.getByRole("button", { name: /重看/ }).count(), 0);
    assert.equal((await commands(sent)).length, 1);
    // Opened again, with what this computer had written down.
    const again = await open(t, dist, scene(review, { drafts: await kept(sent) }));
    await toTask(again.page);
    await again.page.locator("main").getByRole("status", { name: "已经记下，还在读回。" }).waitFor({ timeout: 5_000 });
    assert.equal(await again.page.locator("main").getByRole("button", { name: "看到了" }).count(), 0);
    await push(again.page, resource, read({ ...review, observations: [{ id: uuid(500), deliveryId: delivery.id, observer: "owner", result: "used", reason: "1 处都看到了", evidence: "在客户端任务页逐处看的", createdAt: at(8), actorId: "owner", observerKind: "human",
      conditionReview: { results: [{ number: 1, result: "passed" }] } }] }));
    await again.page.locator("main").getByRole("status", { name: "已经记下，还在读回。" }).waitFor({ state: "detached", timeout: 5_000 });
    // Read back: the record of it goes.
    await again.page.waitForFunction(() => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key.startsWith("task-done:") && input.text === ""), undefined, { timeout: 5_000 });
  });

  await t.test("what was accepted says it is to be closed: closed here with the right to, else said where", async t => {
    const accepted = detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery],
      observations: [{ id: uuid(502), deliveryId: delivery.id, observer: "owner", result: "used", reason: "1 处都看到了", createdAt: at(4), actorId: "owner", observerKind: "human" }],
      proposal: { consumer: "owner", acceptanceMode: "human_required", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] }, completion: undefined });
    const { page, sent } = await open(t, dist, scene(accepted));
    await toTask(page);
    const box = page.locator("main").getByRole("region", { name: "等你收尾" });
    await box.getByRole("button", { name: "关掉这件任务" }).click();
    await box.getByRole("status", { name: "已经记下，还在读回。" }).waitFor({ timeout: 5_000 });
    const [close, ...others] = await commands(sent);
    assert.deepEqual([close.type, close.deliveryId, close.expectedVersion, close.acceptanceResult, close.acceptanceEvidence, others.length], ["task.close", delivery.id, 4, "met", "1 处都看到了", 0]);
    const without = scene(accepted);
    without.resources!["resource:me"] = read({ mayRelease: false, mayMessage: true, mayAccept: true, mayClose: false, identityKind: "human" });
    const other = await open(t, dist, without);
    await toTask(other.page);
    await other.page.locator("main").getByText("请项目所有者在网页工作台关").waitFor({ timeout: 5_000 });
    assert.equal(await other.page.locator("main").getByRole("button", { name: "关掉这件任务" }).count(), 0);
  });

  await t.test("words that may or may not have gone are not marked as not sent", async t => {
    const { page } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main");
    await page.evaluate(() => { (window as any).standing = { state: "unknown" }; });
    await main.getByRole("button", { name: "让统筹开工" }).click();
    const said = main.getByRole("alert").filter({ hasText: "发出去没有不清楚" });
    await said.waitFor({ timeout: 8_000 });
    assert.equal(await said.locator("svg.text-text-secondary").count(), 1, "the grey triangle, not the cross");
    assert.equal(await said.locator("svg.text-destructive").count(), 0);
  });

  await t.test("setting work going that was not confirmed can be sent again as the same operation, and stays said after opening again", async t => {
    const { page, sent } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main");
    await page.evaluate(() => { (window as any).standing = { state: "pending", unconfirmed: true, again: true }; });
    await main.getByRole("button", { name: "让统筹开工" }).click();
    const again = main.getByRole("button", { name: "再发一次" });
    await again.waitFor({ timeout: 8_000 });
    await stood(page);
    await again.click();
    const [first] = await sent("chat.send"), [retried] = await sent("chat.retry");
    assert.equal(retried.operationId, first.operationId);
    assert.equal((await sent("chat.send")).length, 1);
    await page.evaluate(() => { (window as any).standing = { state: "applied" }; });
    await main.getByText("跟统筹说了").waitFor({ timeout: 8_000 });
    // Nobody may have acted on it: said once more, as a new operation.
    await stood(page);
    await main.getByRole("button", { name: "再说一次" }).click();
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "chat.send").length === 2, undefined, { timeout: 5_000 });
    const [before, after] = await sent("chat.send");
    assert.notEqual(after.operationId, before.operationId);
    await main.getByText("跟统筹说了").waitFor({ timeout: 8_000 });
    const reopened = await open(t, dist, scene(detail(), { drafts: await kept(sent) }));
    await toTask(reopened.page);
    await reopened.page.locator("main").getByText("跟统筹说了").waitFor({ timeout: 5_000 });
    assert.equal(await reopened.page.locator("main").getByRole("button", { name: "让统筹开工" }).count(), 0);
  });

  await t.test("how it went in use, taken and not read back, is not asked for again", async t => {
    const used = detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery],
      observations: [{ id: uuid(501), deliveryId: delivery.id, observer: "owner", result: "used", reason: "看到了", createdAt: at(4), actorId: "owner", observerKind: "human" }],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(5) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page, sent } = await open(t, dist, scene(used));
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("textbox", { name: "用的时候看到了什么" });
    await box.fill("对得上");
    await stood(page);
    await main.getByRole("button", { name: "好用", exact: true }).click();
    await main.getByRole("status", { name: "已经记下，还在读回。" }).waitFor({ timeout: 5_000 });
    await toToday(page);
    await toTask(page);
    await main.getByRole("status", { name: "已经记下，还在读回。" }).waitFor({ timeout: 5_000 });
    assert.equal(await box.count(), 0);
    assert.equal((await commands(sent)).length, 1);
  });
});

test("the Task page: what the person pressed there changes it without a word, what somebody else did is offered", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, delivery, resource, scene, toTask } = taskKit();
  const map = (place: string, forYou: boolean, more: Record<string, unknown> = {}) => { const of = waitingMap(); return read({ ...of, tasks: [{ ...of.tasks[0]!, place, forYou, ...more }] }); };
  const state = { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 };
  const plan = { by: "owner", dueAt: at(50), where: "下一次对账" }, handed = { handedOverAt: at(5) };
  const toUse = (records: unknown[] = [], handedOver: unknown = handed) => ({ boundary: "used", met: false, handedOver, liveUse: { plan, records } });
  const saw = (result: string, observer = "owner", more: Record<string, unknown> = {}) => ({ id: uuid(observer === "owner" ? 501 : 502), deliveryId: delivery.id, observer, result, reason: "看到了", evidence: "看到了",
    createdAt: at(6), actorId: observer, observerKind: "human", ...more });
  const noNotice = async (page: any) => assert.equal(await page.getByRole("button", { name: "看现在的" }).count(), 0);
  const gone = (page: any, name: string) => page.getByRole("region", { name }).waitFor({ state: "detached", timeout: 5_000 });
  /** On the acceptance, everything seen and handed in; the pointer is still where it pressed. */
  const accept = async (page: any) => {
    await page.getByRole("button", { name: "看到了", exact: true }).click();
    await stood(page);
    await page.getByRole("button", { name: "看完了，没问题" }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
  };
  const review = detail({ task: state, deliveries: [delivery], completion: toUse([], null) });

  await t.test("accepted here: the page goes on with each step that follows, and then offers what somebody else did", async t => {
    const { page } = await open(t, dist, scene(review));
    await toTask(page);
    await accept(page);
    // The service has the acceptance first, and registers the hand-over a moment later.
    await push(page, resource, read(detail({ task: state, deliveries: [delivery], observations: [saw("used")], completion: toUse([], null) })));
    await gone(page, "请你看");
    await noNotice(page);
    await page.getByRole("region", { name: "说明和验收" }).hover();
    await push(page, resource, read(detail({ task: state, deliveries: [delivery], observations: [saw("used")], completion: toUse() })));
    await push(page, "resource:goalMap", map("handed_over", true));
    await page.getByRole("region", { name: "真用下来" }).waitFor({ timeout: 5_000 });
    await noNotice(page);
    // Somebody else finds it did not serve: that is offered, and what is being read stays.
    await page.getByRole("region", { name: "真用下来" }).hover();
    await push(page, resource, read(detail({ task: state, deliveries: [delivery], observations: [saw("used"), saw("failed", "someone", { createdAt: at(9) })], completion: toUse() })));
    await push(page, "resource:goalMap", map("rework", false));
    await page.getByRole("button", { name: "看现在的" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("region", { name: "真用下来" }).count(), 1);
  });

  await t.test("sent back here: straight to the work being done again", async t => {
    const { page } = await open(t, dist, scene(review));
    await toTask(page);
    await page.getByRole("button", { name: "不对", exact: true }).click();
    await page.getByRole("textbox", { name: "第 1 处哪里不对" }).fill("少了一笔");
    await page.getByRole("button", { name: "这处不对" }).click();
    await stood(page);
    await page.getByRole("button", { name: "退回，让它改" }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    await push(page, resource, read(detail({ task: state, deliveries: [delivery], observations: [saw("failed")], completion: toUse([], null) })));
    await push(page, "resource:goalMap", map("rework", false));
    await gone(page, "请你看");
    await noNotice(page);
  });

  await t.test("did not serve, said here: straight to the work being done again", async t => {
    const used = detail({ task: state, deliveries: [delivery], observations: [saw("used")], completion: toUse() });
    const without = scene(used);
    without.resources!["resource:goalMap"] = map("handed_over", true);
    const { page } = await open(t, dist, without);
    await toTask(page);
    await page.getByRole("button", { name: "不好用" }).click();
    await page.getByRole("textbox", { name: "哪里不对" }).fill("第三列还是英文");
    await stood(page);
    await page.getByRole("button", { name: "让它接着改" }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    await push(page, resource, read(detail({ task: state, deliveries: [delivery], observations: [saw("used")],
      completion: toUse([{ id: uuid(700), deliveryId: delivery.id, result: "bad", seen: "第三列还是英文", where: "下一次对账", actorId: "owner", createdAt: at(7), usedAt: at(7) }]) })));
    await push(page, "resource:goalMap", map("rework", false));
    await gone(page, "真用下来");
    await noNotice(page);
  });

  await t.test("closed here: the page is at done, with no word of it having moved on", async t => {
    const accepted = detail({ task: state, deliveries: [delivery], observations: [saw("used")], completion: undefined,
      proposal: { consumer: "owner", acceptanceMode: "human_required", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] } });
    const { page } = await open(t, dist, scene(accepted));
    await toTask(page);
    const box = page.getByRole("region", { name: "等你收尾" });
    await stood(page);
    // From reading what was written straight to the button: the page still holds what is under the hand for a moment.
    await page.getByRole("region", { name: "说明和验收" }).hover();
    await box.getByRole("button", { name: "关掉这件任务" }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    await push(page, resource, read({ ...accepted, task: { ...state, state: "done", currentRevisionId: "rev2", version: 5 }, revision: { ...accepted.revision, id: "rev2", actorId: "owner", createdAt: at(8) },
      closures: [{ id: uuid(800), deliveryId: delivery.id, actorId: "owner", createdAt: at(8), acceptanceEvidence: "看到了" }] }));
    await push(page, "resource:goalMap", map("handed_over", false, { closed: true }));
    await box.waitFor({ state: "detached", timeout: 5_000 });
    await noNotice(page);
  });

  const turnDown = (page: any) => page.evaluate(() => { (window as any).refuse = { code: "VERSION_CONFLICT", message: "版本变了" }; });

  await t.test("pressed while somebody else's change was on offer, and turned down: what was read stays, and why is said", async t => {
    const { page } = await open(t, dist, scene(review));
    await toTask(page);
    await page.getByRole("button", { name: "看到了", exact: true }).click();
    await stood(page);
    await push(page, resource, read(detail({ task: state, deliveries: [delivery], observations: [saw("failed", "someone")], completion: toUse([], null) })));
    await page.getByRole("button", { name: "看现在的" }).waitFor({ timeout: 5_000 });
    await turnDown(page);
    await page.getByRole("button", { name: "看完了，没问题" }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    await page.getByRole("region", { name: "请你看" }).getByText("版本变了").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "看现在的" }).count(), 1);
  });

  await t.test("turned down here: what changes after that is offered again", async t => {
    const { page } = await open(t, dist, scene(review));
    await toTask(page);
    await turnDown(page);
    await accept(page);
    await page.getByRole("region", { name: "请你看" }).getByText("版本变了").waitFor({ timeout: 5_000 });
    await page.getByRole("region", { name: "请你看" }).hover();
    await push(page, "resource:goalMap", map("rework", false));
    await page.getByRole("button", { name: "看现在的" }).waitFor({ timeout: 5_000 });
  });

  const redelivered = (by = uuid(100)) => read(detail({ task: state, completion: toUse([], null),
    deliveries: [delivery, { ...delivery, id: uuid(303), createdAt: at(9), actorId: by, artifactRevision: "2" }] }));
  const replaced = (page: any) => page.getByRole("status").filter({ hasText: "换成新一版了" });
  const voided = (page: any) => page.getByRole("status").filter({ hasText: "要看的换了，点的没交" });

  await t.test("delivered again while it is being looked at, nothing pressed: offered, and not a thing after leaving and coming back", async t => {
    const { page } = await open(t, dist, scene(review));
    await toTask(page);
    assert.equal(await replaced(page).count(), 0);
    await push(page, resource, redelivered());
    await page.getByRole("button", { name: "看现在的" }).waitFor({ timeout: 5_000 });
    assert.equal(await replaced(page).count(), 0);
    await toToday(page);
    await toTask(page);
    await noNotice(page);
    assert.equal(await replaced(page).count(), 0);
  });

  await t.test("delivered again with one press not handed in: once asked for, that the presses are void is what is said", async t => {
    const { page } = await open(t, dist, scene(review));
    await toTask(page);
    await page.getByRole("button", { name: "看到了", exact: true }).click();
    await stood(page);
    await push(page, resource, redelivered());
    await page.getByRole("button", { name: "看现在的" }).click();
    await voided(page).waitFor({ timeout: 5_000 });
    assert.equal(await replaced(page).count(), 0);
  });

  await t.test("sent back here and delivered again: said that it is a new one", async t => {
    const { page } = await open(t, dist, scene(review));
    await toTask(page);
    await page.getByRole("button", { name: "不对", exact: true }).click();
    await page.getByRole("textbox", { name: "第 1 处哪里不对" }).fill("少了一笔");
    await page.getByRole("button", { name: "这处不对" }).click();
    await stood(page);
    await page.getByRole("button", { name: "退回，让它改" }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    const back = [saw("failed")];
    await push(page, resource, read(detail({ task: state, deliveries: [delivery], observations: back, completion: toUse([], null) })));
    await gone(page, "请你看");
    // The work is being done again: a hand left on the page would still hold the step, as it does wherever nothing waits for the person.
    await page.mouse.move(2, 2);
    await page.waitForTimeout(2_600);
    await push(page, resource, read(detail({ task: state, deliveries: [delivery, { ...delivery, id: uuid(303), createdAt: at(9) }], observations: back, completion: toUse([], null) })));
    await replaced(page).waitFor({ timeout: 5_000 });
    await noNotice(page);
  });

  await t.test("what the person delivered themselves is no news to them", async t => {
    const { page } = await open(t, dist, scene(review));
    await toTask(page);
    await push(page, resource, redelivered("owner"));
    await page.getByRole("button", { name: "看到了", exact: true }).waitFor({ timeout: 5_000 });
    await stood(page);
    assert.equal(await replaced(page).count(), 0);
  });

  const used = (n: number, result: string, seen: string, hour: number, of = delivery.id) => ({ id: uuid(n), deliveryId: of, result, seen, where: "下一次对账", actorId: "owner", createdAt: at(hour), usedAt: at(hour) });
  const bad = used(700, "bad", "第三列还是英文", 7), again = { ...delivery, id: uuid(303), createdAt: at(8) };
  /** The work being done again, as it is after 让它接着改. */
  const rework = (deliveries: unknown[], records: unknown[]) => {
    const made = scene(detail({ task: state, revision: { ...detail().revision, actorId: "owner", reason: "照着改" }, deliveries, completion: toUse(records, null) }));
    made.resources!["resource:goalMap"] = map("rework", false);
    return made;
  };
  const card = (page: any, region: string) => page.getByRole("region", { name: region }).getByRole("group", { name: "不好用" });
  const records = async (page: any) => {
    await page.getByRole("tab", { name: "记录" }).click();
    const list = page.getByRole("list", { name: "记录" });
    await list.getByRole("listitem").first().waitFor({ timeout: 5_000 });
    return list.getByRole("group");
  };

  await t.test("said not to serve: the words stay on top of what the Task is, and are among the records", async t => {
    const { page } = await open(t, dist, rework([delivery], [bad]));
    await toTask(page);
    const shown = card(page, "说明和验收");
    await shown.getByText("第三列还是英文", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await shown.getByText("上一版的").count(), 0);
    const listed = await records(page);
    assert.deepEqual(await listed.evaluateAll((all: Element[]) => all.map(item => item.getAttribute("aria-label"))), ["不好用"]);
  });

  await t.test("delivered again since: still there, and said to be of the one before", async t => {
    const made = scene(detail({ task: state, deliveries: [delivery, again], completion: toUse([bad], null) }));
    const { page } = await open(t, dist, made);
    await toTask(page);
    // It is up for acceptance: what the Task is stands beside that, with the card on top.
    await page.getByRole("region", { name: "请你看" }).waitFor({ timeout: 5_000 });
    assert.equal(await look(page.getByRole("region", { name: "请你看" }).getByRole("heading").first()), "16px 600");
    const shown = page.getByRole("tabpanel", { name: "说明" }).getByRole("group", { name: "不好用" });
    await shown.getByText("第三列还是英文", { exact: true }).waitFor({ timeout: 5_000 });
    await shown.getByText("上一版的", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("said to serve since: the card goes, and both are among the records, the later one first", async t => {
    const { page } = await open(t, dist, rework([delivery, again], [bad, used(701, "good", "对得上了", 9, again.id)]));
    await toTask(page);
    assert.equal(await card(page, "说明和验收").count(), 0);
    const listed = await records(page);
    assert.deepEqual(await listed.evaluateAll((all: Element[]) => all.map(item => item.getAttribute("aria-label"))), ["好用", "不好用"]);
  });

  await t.test("said to serve: one line over what the Task is; the cards, the hand-in's own words and 好了 are gone, and the right half is not empty", async t => {
    const made = scene(detail({ task: state, revision: { ...detail().revision, actorId: "owner", reason: "照着改" }, deliveries: [delivery, again],
      // Tried one day and said another: what the line tells is when it was said.
      observations: [saw("used", "owner", { deliveryId: again.id })], completion: toUse([bad, { ...used(701, "good", "对得上了", 9, again.id), usedAt: "2025-03-05T04:00:00.000Z" }]) }));
    made.resources!["resource:goalMap"] = map("used", false);
    const { page } = await open(t, dist, made);
    await toTask(page);
    const left = page.getByRole("region", { name: "说明和验收" });
    await left.getByRole("status").filter({ hasText: "说好用" }).waitFor({ timeout: 5_000 });
    assert.doesNotMatch(await left.getByRole("status").filter({ hasText: "说好用" }).innerText(), /3\/5/);
    // The line takes no height of its own: the two rows of tabs stand level.
    // Both in one look: the page rises a few pixels as it comes in, and two looks can find it in two places.
    const [leftTop, rightTop] = await page.evaluate(() => [document.querySelector('section[aria-label="说明和验收"] [role="tablist"]')!,
      [...document.querySelectorAll('[role="tab"]')].find(tab => tab.textContent === "记录")!].map(row => row.getBoundingClientRect().y));
    assert.equal(leftTop, rightTop);
    assert.equal(await left.getByRole("group").filter({ hasText: "用" }).count(), 0);
    assert.equal(await left.getByRole("region", { name: "你交过的" }).count(), 0);
    assert.equal(await page.getByText("好了", { exact: true }).count(), 0);
    await page.getByRole("tab", { name: "交来的", selected: true }).waitFor({ timeout: 5_000 });
    const listed = await records(page);
    assert.deepEqual(await listed.evaluateAll((all: Element[]) => all.map(item => item.getAttribute("aria-label"))), ["好用", "不好用"]);
  });

  await t.test("pressed 好用 here: once read back the page goes to the one line", async t => {
    const waiting = detail({ task: state, deliveries: [delivery], completion: toUse([]) });
    const made = scene(waiting);
    made.resources!["resource:goalMap"] = map("waiting_you", true);
    const { page, sent } = await open(t, dist, made);
    await toTask(page);
    await page.getByRole("tab", { name: "说明" }).click();
    await stood(page);
    await page.locator("main").getByRole("button", { name: "好用", exact: true }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    assert.equal((await sent("command.run")).length, 1);
    await push(page, resource, read({ ...(waiting as object), completion: toUse([used(702, "good", "对得上了", 9)]) }));
    await page.getByRole("region", { name: "说明和验收" }).getByRole("status").filter({ hasText: "说好用" }).waitFor({ timeout: 5_000 });
    await page.getByRole("tab", { name: "交来的", selected: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("waiting to be used again: what did not serve before is said to be of the one before", async t => {
    const made = scene(detail({ task: state, deliveries: [delivery, again], completion: toUse([bad]) }));
    made.resources!["resource:goalMap"] = map("waiting_you", true);
    const { page } = await open(t, dist, made);
    await toTask(page);
    const shown = card(page, "真用下来");
    await shown.getByText("第三列还是英文", { exact: true }).waitFor({ timeout: 5_000 });
    await shown.getByText("上一版的", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("what the service wrote of a wording is said in Chinese, with no identifier", async t => {
    const id = "0b7e6c1a-1111-4222-8333-944444444444";
    const reasons: Array<[string, string, string?]> = [["Initial task", "todo"], ["Runtime dispatch reserved", "in_progress"], [`Managed dispatch ${id}`, "in_progress"],
      [`schedule ${id} at ${at(4)}`, "in_progress", `schedule:${uuid(100)}`], [`Task timing series ${id} at ${at(5)}`, "in_progress"],
      ["Task content updated for future occurrences", "in_progress"], [`Session line: started after the Session's execution confirmation (entry ${id})`, "in_progress"],
      [`division-transfer:${id}`, "in_progress"], ["External reference accept: 换成新的接口文档", "in_progress"], ["照着人写的理由改", "in_progress"],
      ["Scheduled Task cancelled when taken out of the line: 这一件不做了", "cancelled"]];
    const made = rework([delivery], []);
    made.resources![`resource:taskRevisions:${taskId}`] = read(reasons.map(([reason, stateOf, actorId], index) => ({ basis: null,
      revision: { ...detail().revision, id: `r${index}`, state: stateOf, reason, actorId: actorId ?? "owner", createdAt: at(index + 1) } })));
    const { page } = await open(t, dist, made);
    await toTask(page);
    await records(page);
    const list = page.getByRole("list", { name: "记录" });
    for (const told of ["写下任务", "派出去做一轮", "自动派出去做", "按日程生成的", "按每天重复生成的", "以后各次也照这样改", "开工", "换了负责的职责", "换成新的接口文档", "照着人写的理由改", "取消了", "这一件不做了"])
      await list.getByText(told, { exact: true }).waitFor({ timeout: 5_000 });
    assert.doesNotMatch(await list.innerText(), /Initial|dispatch|schedule|series|occurrences|Session|division|External|0b7e6c1a|00000000-/i);
  });

  await t.test("nothing recorded of its use: no card anywhere", async t => {
    const { page } = await open(t, dist, rework([delivery], []));
    await toTask(page);
    assert.equal(await card(page, "说明和验收").count(), 0);
    assert.equal(await (await records(page)).count(), 0);
  });
});

test("the Task page: what was tried stands beside each condition", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, delivery, scene, toTask } = taskKit();
  const conditions = ["重放一遍", "只回第 1 条", "连发 3 条"];
  const acceptance = `由没参与改的人来试。\n\n${conditions.map((text, index) => `${index + 1}. ${text}`).join("\n")}\n\n只跑新版不算过。`;
  const revision = { id: "rev", content: "## 出了什么事\n导出对不上", acceptance, createdAt: at(1), basisSetId: null, actorId: "owner", reason: "写下任务" };
  const state = { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 };
  const proposal = { consumer: "tester", acceptanceMode: "independent_agent", completionBoundary: "delivered" };
  const second = { ...delivery, id: uuid(303), createdAt: at(5) }, third = { ...delivery, id: uuid(304), createdAt: at(7) };
  type One = "passed" | "failed" | "notChecked" | { result: "passed" | "failed" | "notChecked"; seen?: string; reason?: string; condition?: string };
  const tried = (n: number, of: string, hour: number, result: string, results: One[]) => ({ id: uuid(n), deliveryId: of, observer: "tester", observerKind: "agent", actorId: "tester",
    result, reason: "看过了", evidence: "看过了", createdAt: at(hour), conditionReview: { taskRevisionId: "rev", results: results.map((one, index) => {
      const said = typeof one === "string" ? { result: one } : one;
      return { number: index + 1, condition: conditions[index], ...said.result === "failed" ? { reason: "不是这样" } : {}, ...said };
    }) } });
  const task = (more: Record<string, unknown>) => detail({ task: state, revision, proposal, completion: undefined, ...more });
  const thrice = [tried(601, delivery.id, 4, "failed", ["passed", "failed", "passed"]), tried(602, second.id, 6, "failed", ["passed", "failed", "passed"]),
    tried(603, third.id, 8, "notUsed", ["passed", { result: "passed", seen: "第 3 次才对" }, { result: "notChecked", seen: "还没换上" }])];
  /** As the map has it: with another, so that the page is what the Task is, with its tabs. */
  const waiting = (made: unknown, place = "waiting_other", more: Record<string, unknown> = {}) => {
    const of = waitingMap(), made_ = scene(made);
    made_.resources!["resource:goalMap"] = read({ ...of, tasks: [{ ...of.tasks[0]!, place, forYou: false, ...more }] });
    return made_;
  };
  const tab = (page: any, name: string) => page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name, exact: true });
  const table = async (page: any) => {
    await page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name: /^验收/ }).click();
    const found = page.getByRole("region", { name: "说明和验收" }).getByRole("table", { name: "验收" });
    await found.waitFor({ timeout: 5_000 });
    return found;
  };
  const marks = (found: any) => found.getByRole("row").evaluateAll((rows: Element[]) => rows.slice(1).map(row =>
    [...row.querySelectorAll('[role="cell"][data-mark]')].map(cell => cell.getAttribute("data-mark"))));

  await t.test("delivered three times: a column for each, the count of this one, and what was seen with who saw it", async t => {
    const { page } = await open(t, dist, waiting(task({ deliveries: [delivery, second, third], observations: thrice })));
    await toTask(page);
    await tab(page, "验收 2/3").waitFor({ timeout: 5_000 });
    const found = await table(page);
    assert.deepEqual(await found.getByRole("columnheader").allInnerTexts(), ["要做到", "第 1 次", "第 2 次", "第 3 次"]);
    assert.deepEqual(await marks(found), [["passed", "passed", "passed"], ["failed", "failed", "passed"], ["passed", "passed", "unseen"]]);
    await found.getByText("第 3 次才对", { exact: false }).waitFor({ timeout: 5_000 });
    await found.getByText("还没换上", { exact: false }).waitFor({ timeout: 5_000 });
    // What could not be looked at was not seen: it is not headed as though it had been.
    assert.deepEqual(await found.getByRole("row").evaluateAll((rows: Element[]) => rows.slice(1).map(row => row.querySelector('[role="cell"].col-span-full span')?.textContent ?? null)), [null, "实际看到", "没看成"]);
    // Not a word of what stands around the conditions is lost.
    const region = page.getByRole("region", { name: "说明和验收" });
    await region.getByText("由没参与改的人来试。").waitFor({ timeout: 5_000 });
    await region.getByText("只跑新版不算过。").waitFor({ timeout: 5_000 });
  });

  await t.test("narrow, the latest column only", async t => {
    const { page } = await open(t, dist, waiting(task({ deliveries: [delivery, second, third], observations: thrice })));
    await page.setViewportSize({ width: 1000, height: 800 });
    await toTask(page);
    const found = await table(page);
    await found.getByRole("columnheader", { name: "第 3 次" }).waitFor({ timeout: 5_000 });
    assert.equal(await found.getByRole("columnheader", { name: "第 1 次" }).isVisible(), false);
  });

  await t.test("delivered again and not tried: none passed, the last column all not tried", async t => {
    const fourth = { ...delivery, id: uuid(305), createdAt: at(9) };
    const { page } = await open(t, dist, waiting(task({ deliveries: [delivery, second, third, fourth], observations: thrice }), "waiting_other"));
    await toTask(page);
    await tab(page, "验收 0/3").waitFor({ timeout: 5_000 });
    const found = await table(page);
    assert.deepEqual((await marks(found)).map((row: string[]) => row.at(-1)), ["untried", "untried", "untried"]);
  });

  await t.test("the one column of this delivery is 结果; sent back, the tab says so", async t => {
    const { page } = await open(t, dist, waiting(task({ deliveries: [delivery], observations: [thrice[0]] }), "rework"));
    await toTask(page);
    await tab(page, "验收 退回了").waitFor({ timeout: 5_000 });
    const found = await table(page);
    assert.deepEqual(await found.getByRole("columnheader").allInnerTexts(), ["要做到", "结果"]);
  });

  await t.test("accepted: said as passed; closed: what was handed in is still there", async t => {
    const passed = { ...tried(604, delivery.id, 4, "used", ["passed", "passed", "passed"]) };
    const closed = task({ task: { ...state, state: "done", currentRevisionId: "rev2" }, revision: { ...revision, id: "rev2" }, deliveries: [delivery], observations: [passed],
      closures: [{ id: uuid(800), deliveryId: delivery.id, actorId: "owner", createdAt: at(8), acceptanceEvidence: "看到了" }] });
    const { page } = await open(t, dist, waiting(closed, "handed_over", { closed: true }));
    await toTask(page);
    await tab(page, "验收 过了").waitFor({ timeout: 5_000 });
    await page.getByRole("tab", { name: "交来的" }).click();
    await page.getByText("docs/export.md", { exact: false }).waitFor({ timeout: 5_000 });
  });

  await t.test("reopened and not delivered again: none passed now, what was tried stays", async t => {
    const again = task({ task: { ...state, currentRevisionId: "rev2" }, revision: { ...revision, id: "rev2" }, deliveries: [delivery],
      observations: [tried(605, delivery.id, 4, "used", ["passed", "passed", "passed"])] });
    const { page } = await open(t, dist, waiting(again));
    await toTask(page);
    await tab(page, "验收 0/3").waitFor({ timeout: 5_000 });
    assert.deepEqual(await (await table(page)).getByRole("columnheader").allInnerTexts(), ["要做到", "第 1 次"]);
  });

  await t.test("the check failed and nobody answered: it is not said as sent back, and the steps say what it is", async t => {
    const { page } = await open(t, dist, waiting(task({ deliveries: [{ ...delivery, technicalResult: "failed" }] }), "doing", { again: "check" }));
    await toTask(page);
    await tab(page, "验收 0/3").waitFor({ timeout: 5_000 });
    await page.getByText("检查没过，等重交").first().waitFor({ timeout: 5_000 }); assert.equal(await page.getByText("返工").count(), 0);
  });

  await t.test("written as entries: both sides, and what does not count said once", async t => {
    const items = [{ how: "重放一遍", expect: "新版接住" }, { how: "连发 3 条", expect: "只叫一次" }];
    const whole = items.map(item => `怎么试：${item.how}；应该看到：${item.expect}`);
    // As the service writes the entries into the acceptance.
    // A Task repeated daily under the late-start rule has that rule written after it all.
    const text = `${whole.map((words, index) => `${index + 1}. ${words}`).join("\n")}\n\n什么不算过：只跑新版\n（迟启规则：晚开工要说一声）`;
    const made = task({ revision: { ...revision, acceptance: text }, proposal: { ...proposal, acceptanceItems: items, notPass: "只跑新版" }, deliveries: [delivery],
      observations: [tried(606, delivery.id, 4, "failed", [{ result: "passed", condition: whole[0] }, { result: "failed", condition: whole[1] }])] });
    const { page } = await open(t, dist, waiting(made, "rework"));
    await toTask(page);
    const found = await table(page);
    assert.deepEqual(await found.getByRole("columnheader").allInnerTexts(), ["怎么试", "应该看到", "结果"]);
    assert.deepEqual(await marks(found), [["passed"], ["failed"]]);
    const region = page.getByRole("region", { name: "说明和验收" });
    await region.getByText("这些不算过").waitFor({ timeout: 5_000 });
    assert.equal(await region.getByText("只跑新版").count(), 1);
    await region.getByText("迟启规则：晚开工要说一声", { exact: false }).waitFor({ timeout: 5_000 });
  });

  await t.test("a Task that asks for an opinion is not ticked", async t => {
    const { page } = await open(t, dist, waiting(task({ proposal: { ...proposal, acceptancePurpose: "opinion" }, deliveries: [delivery], observations: [thrice[0]] })));
    await toTask(page);
    await tab(page, "验收 3").waitFor({ timeout: 5_000 });
    await page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name: "验收 3" }).click();
    await page.getByText("由没参与改的人来试。").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("table", { name: "验收" }).count(), 0);
  });

  await t.test("the head writes the goal's first line only", async t => {
    const made = waiting(task({ proposal: { ...proposal, stageId: "s1" }, deliveries: [delivery] }));
    made.resources!["resource:goals"] = read({ items: [{ id: "g1", outcome: "# 客户少等\n后面是很长的一段说明，不该出现在页头。" }], nextCursor: null });
    made.resources!["resource:stages"] = read([{ id: "s1", goalId: "g1" }]);
    const { page } = await open(t, dist, made);
    await toTask(page);
    await page.getByText("客户少等", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("不该出现在页头", { exact: false }).count(), 0);
  });
});

test("the Task page: while it waits for the person, what they read changes only by their own press or when they ask", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, delivery, resource, scene, toTask, commands } = taskKit();
  const long = Array.from({ length: 60 }, (_, n) => `第 ${n + 1} 段说明。`).join("\n\n");
  const state = { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: long, currentRevisionId: "rev", version: 4 };
  const revision = { id: "rev", content: long, acceptance: "1. 甲", createdAt: at(1), basisSetId: null, actorId: uuid(101), reason: "写下" };
  const completion = (handedOver: unknown = null) => ({ boundary: "used", met: false, handedOver, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } });
  const made = (more: Record<string, unknown> = {}) => detail({ task: state, revision, deliveries: [delivery], completion: completion(), ...more });
  const again = { ...delivery, id: uuid(303), createdAt: at(9), artifactRef: "repo:docs/export-again.md", artifactRevision: "2" };
  const saw = (result: string, observer: string, hour: number, of = delivery.id) => ({ id: uuid(500 + hour), deliveryId: of, observer, result, reason: `${observer} 看过`,
    evidence: `${observer} 看过`, createdAt: at(hour), actorId: observer, observerKind: "human" });
  const redelivered = (more: Record<string, unknown> = {}) => read(made({ deliveries: [delivery, again], ...more }));
  const anew = (page: any) => page.getByRole("button", { name: "看现在的" });
  const head = (page: any, words: string) => page.getByRole("status").filter({ hasText: words });
  /** What the head says of what is there now, beside the button. */
  const offered = (page: any, words: string) => head(page, words).filter({ has: anew(page) });
  const right = (page: any) => page.getByRole("tabpanel", { name: "说明" });
  const hand = (page: any) => page.getByRole("button", { name: "看完了，没问题" });
  /** The name of what was handed in, on the right side; the tab is put back. */
  const handedName = async (page: any) => {
    await page.getByRole("tab", { name: "交来的" }).click();
    const panel = page.getByRole("tabpanel", { name: "交来的" });
    await panel.getByText(/repo:docs\//).first().waitFor({ timeout: 5_000 });
    const name = (await panel.getByText(/repo:docs\//).first().innerText()).trim();
    await page.getByRole("tab", { name: "说明" }).click();
    return name;
  };
  const down = async (page: any) => {
    await right(page).evaluate((panel: HTMLElement) => { panel.scrollTop = 200; });
    assert.equal(await right(page).evaluate((panel: HTMLElement) => panel.scrollTop), 200);
  };
  const scrolled = (page: any) => right(page).evaluate((panel: HTMLElement) => panel.scrollTop);
  const see = async (page: any) => {
    await page.getByRole("button", { name: "看到了", exact: true }).click();
    await stood(page);
  };

  await t.test("delivered again while being looked at: nothing swaps until asked, and nothing can be handed in of the old one", async t => {
    const { page, sent } = await open(t, dist, scene(made()));
    await toTask(page);
    await see(page);
    await down(page);
    await push(page, resource, redelivered());
    await anew(page).waitFor({ timeout: 5_000 });
    await offered(page, "又交了一版").waitFor({ timeout: 5_000 });
    assert.equal(await scrolled(page), 200, "what is being read does not move");
    assert.equal(await page.getByRole("button", { name: "重看第 1 处" }).count(), 1, "what was marked stays");
    assert.equal(await hand(page).isDisabled(), true);
    assert.equal(await page.getByRole("region", { name: "请你看" }).getByText("又交了一版").count(), 0, "said once, at the head");
    assert.equal(await handedName(page), "repo:docs/export.md");
    await page.getByRole("button", { name: "铺满" }).click();
    const whole = page.getByRole("region", { name: "铺开" });
    await whole.waitFor({ timeout: 5_000 });
    assert.equal(await whole.getByText("repo:docs/export.md").count(), 1, "spread shows the same");
    assert.equal(await whole.getByText("repo:docs/export-again.md").count(), 0);
    assert.equal(await anew(page).count(), 1, "and it is offered there too");
    await page.getByRole("button", { name: "回两栏" }).click();
    await down(page);
    await anew(page).click();
    await anew(page).waitFor({ state: "detached", timeout: 5_000 });
    await head(page, "要看的换了，点的没交").waitFor({ timeout: 5_000 });
    assert.equal(await head(page, "换成新一版了").count(), 0);
    assert.equal(await scrolled(page), 0, "read from the top");
    assert.equal(await handedName(page), "repo:docs/export-again.md");
    assert.equal((await commands(sent)).length, 0);
    // Handed in of the new one: what was void is over. A panel that has just come up takes no press for a moment.
    await stood(page);
    await see(page);
    await hand(page).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    await head(page, "要看的换了，点的没交").waitFor({ state: "detached", timeout: 5_000 });
    assert.equal((await commands(sent))[0]!.deliveryId, again.id);
  });

  await t.test("the pointer gone from the page for long: still held", async t => {
    const { page } = await open(t, dist, scene(made()));
    await toTask(page);
    await page.getByRole("region", { name: "请你看" }).hover();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(5_000);
    await push(page, resource, redelivered());
    await anew(page).waitFor({ timeout: 5_000 });
    assert.equal(await handedName(page), "repo:docs/export.md");
  });

  await t.test("sent back by somebody else first, then delivered again: the button stays, the body stays old, and the press goes to the latest", async t => {
    const { page } = await open(t, dist, scene(made()));
    await toTask(page);
    await page.mouse.move(2, 2);
    const sentBack = [saw("failed", "someone", 5)];
    await push(page, resource, read(made({ observations: sentBack })));
    await offered(page, "这件任务往下走了").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("region", { name: "请你看" }).count(), 1);
    await push(page, resource, redelivered({ observations: sentBack }));
    await offered(page, "又交了一版").waitFor({ timeout: 5_000 });
    assert.equal(await handedName(page), "repo:docs/export.md");
    await anew(page).click();
    await anew(page).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await handedName(page), "repo:docs/export-again.md");
  });

  await t.test("pressed here while a later step is on offer, and taken: the page goes on at once", async t => {
    const { page } = await open(t, dist, scene(made()));
    await toTask(page);
    await see(page);
    const sentBack = [saw("failed", "someone", 5)];
    await push(page, resource, read(made({ observations: sentBack })));
    await anew(page).waitFor({ timeout: 5_000 });
    await hand(page).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'command.run')");
    await push(page, resource, read(made({ observations: [...sentBack, saw("used", "owner", 6)] })));
    await page.getByRole("region", { name: "请你看" }).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await anew(page).count(), 0);
  });

  await t.test("only what others saw of this delivery changes: shown as it comes, with nothing offered", async t => {
    const { page } = await open(t, dist, scene(made()));
    await toTask(page);
    await push(page, resource, read(made({ observations: [saw("used", "someone", 5)] })));
    await page.getByText("someone 看过").first().waitFor({ timeout: 5_000 });
    assert.equal(await anew(page).count(), 0);
  });

  await t.test("the Task rewritten by somebody else: said so, and nothing can be handed in of what it was", async t => {
    const { page } = await open(t, dist, scene(made()));
    await toTask(page);
    await see(page);
    await push(page, resource, read(made({ task: { ...state, currentRevisionId: "rev2", version: 5, content: "改过的话。" },
      revision: { ...revision, id: "rev2", content: "改过的话。", createdAt: at(8) } })));
    await offered(page, "任务改过了").waitFor({ timeout: 5_000 });
    assert.equal(await hand(page).isDisabled(), true);
    assert.equal(await page.getByRole("region", { name: "请你看" }).getByText("任务改过了").count(), 0, "said once, at the head");
    assert.equal(await page.getByText("改过的话。").count(), 0);
    await anew(page).click();
    await page.getByText("改过的话。").first().waitFor({ timeout: 5_000 });
  });

  await t.test("what was read before the service was asked is not held: the latest takes its place", async t => {
    const first = scene(made());
    first.resources![resource] = { ...read(made()), freshness: "saved" };
    const { page } = await open(t, dist, first);
    await toTask(page);
    await push(page, resource, redelivered());
    await page.getByRole("tab", { name: "交来的" }).click();
    await page.getByRole("tabpanel", { name: "交来的" }).getByText("repo:docs/export-again.md").first().waitFor({ timeout: 5_000 });
    assert.equal(await anew(page).count(), 0);
  });

  await t.test("delivered again while it is waiting to be used: held the same, and nothing is recorded of the old one", async t => {
    const toUse = made({ observations: [saw("used", "owner", 4)], completion: completion({ handedOverAt: at(5) }) });
    const { page } = await open(t, dist, scene(toUse));
    await toTask(page);
    await page.getByRole("region", { name: "真用下来" }).waitFor({ timeout: 5_000 });
    await push(page, resource, redelivered({ observations: [saw("used", "owner", 4)] }));
    await offered(page, "又交了一版").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "好用", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("region", { name: "真用下来" }).getByText("又交了一版").count(), 0, "said once, at the head");
    await anew(page).click();
    await page.getByRole("region", { name: "请你看" }).waitFor({ timeout: 5_000 });
  });

  await t.test("asked for an opinion: what is half written stays and can be written on, and is told when the new one is asked for", async t => {
    const content = "## 请你给意见\n\n决定：导出按钮放哪\n\n问题：放右上角还是左边？\n";
    const asking = (more: Record<string, unknown> = {}) => made({ task: { ...state, content }, revision: { ...revision, content },
      proposal: { consumer: "owner", acceptanceMode: "human_required", acceptancePurpose: "opinion", completionBoundary: "delivered" }, ...more });
    const { page } = await open(t, dist, scene(asking()));
    await toTask(page);
    const box = page.getByRole("textbox", { name: "你的意见" });
    await box.fill("放右上角");
    await stood(page);
    await push(page, resource, read(asking({ deliveries: [delivery, again] })));
    await offered(page, "又交了一版").waitFor({ timeout: 5_000 });
    await box.fill("放右上角，别挡住表头");
    assert.equal(await page.getByRole("button", { name: "发给它" }).isDisabled(), true);
    await anew(page).click();
    await page.getByRole("alert").filter({ hasText: "放右上角，别挡住表头" }).waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "");
  });

  await t.test("tried only after something has happened: the one being looked at stays as ready as it was, whichever reading comes first", async t => {
    const work = (deliveryId: string, readiness: string) => read({ acceptanceConvention: { acceptancePrecondition: "release", readiness }, delivery: { deliveryId } });
    const proposal = { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptancePrecondition: "release", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] };
    const first = scene(made({ proposal }));
    first.resources![`resource:taskWork:${taskId}`] = work(delivery.id, "ready");
    const { page } = await open(t, dist, first);
    await toTask(page);
    await see(page);
    // What is ready is read of the newest delivery, and may be read before the delivery itself is.
    await push(page, `resource:taskWork:${taskId}`, work(again.id, "waiting_precondition"));
    await stood(page);
    assert.equal(await hand(page).isDisabled(), false);
    await push(page, resource, redelivered({ proposal }));
    await offered(page, "又交了一版").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("heading", { name: /^请你看/ }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "重看第 1 处" }).count(), 1);
    await anew(page).click();
    await page.getByRole("heading", { name: /^等.+后看/ }).waitFor({ timeout: 5_000 });
  });

  await t.test("opened on a saved reading with the pointer on the page: the latest takes its place, step and all", async t => {
    const first = scene(made());
    first.resources![resource] = { ...read(made()), freshness: "saved" };
    const { page } = await open(t, dist, first);
    await toTask(page);
    await page.getByRole("region", { name: "请你看" }).hover();
    await push(page, resource, read(made({ observations: [saw("failed", "someone", 5)] })));
    await page.getByRole("region", { name: "请你看" }).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await anew(page).count(), 0);
  });

  await t.test("sent out again, or cancelled, while being looked at: not said to be rewritten", async t => {
    const { page } = await open(t, dist, scene(made()));
    await toTask(page);
    await see(page);
    // A new revision with not a word changed, as sending a round of rework out writes one.
    const anewly = (id: string, more: Record<string, unknown> = {}) => read(made({ task: { ...state, currentRevisionId: id, version: 5, ...more },
      revision: { ...revision, id, createdAt: at(8), reason: "派出去返工" } }));
    await push(page, resource, anewly("rev2"));
    await offered(page, "这件任务往下走了").waitFor({ timeout: 5_000 });
    assert.equal(await hand(page).isDisabled(), true);
    assert.equal(await page.getByRole("region", { name: "请你看" }).getByText("这件任务往下走了").count(), 0, "said once, at the head");
    assert.equal(await page.getByText("任务改过了", { exact: false }).count(), 0);
    await push(page, resource, anewly("rev3", { state: "cancelled" }));
    await offered(page, "任务取消了").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("region", { name: "请你看" }).getByText("任务取消了").count(), 0, "said once, at the head");
  });

  await t.test("the pull request that only the newer delivery names does not turn up under the one being looked at", async t => {
    const url = "https://github.com/example/demo/pull/9";
    const { page } = await open(t, dist, scene(made()));
    await toTask(page);
    await page.getByRole("tab", { name: "交来的" }).click();
    await push(page, resource, read(made({ deliveries: [delivery, { ...again, artifactRef: url }] })));
    await push(page, `resource:taskPullRequests:${taskId}`, read({ items: [{ number: 9, snapshot: { number: 9, url, title: "改列名", state: "open" } }] }));
    await offered(page, "又交了一版").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("region", { name: "这件任务关联的 PR" }).count(), 0);
  });

  await t.test("the goal map cannot be read: what was read of the Task is held all the same", async t => {
    const first = scene(made());
    first.resources!["resource:goalMap"] = { ...read(waitingMap()), freshness: "failed", error: { code: "HTTP_500", message: "读不到" } };
    const { page } = await open(t, dist, first);
    await toTask(page);
    await push(page, resource, redelivered());
    await anew(page).waitFor({ timeout: 5_000 });
  });

  await t.test("delivered while the work was being done, and the goal map not read back yet: nothing is held on a half-read Task", async t => {
    const sentBack = [saw("failed", "someone", 5)], of = waitingMap();
    const { page } = await open(t, dist, scene(made({ observations: sentBack })));
    await toTask(page);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(2_600);
    // The Task is read first: by the facts alone it is up for a look. The map, read next, says the work is still going on.
    await push(page, "resource:goalMap", { ...read(of), freshness: "checking" });
    await push(page, resource, redelivered({ observations: sentBack }));
    await page.getByRole("region", { name: "请你看" }).waitFor({ timeout: 5_000 });
    await push(page, "resource:goalMap", read({ ...of, tasks: [{ ...of.tasks[0]!, place: "doing", forYou: false }] }));
    await page.getByRole("region", { name: "请你看" }).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await anew(page).count(), 0);
  });

  await t.test("asked for, it is read from the top: spread over the window, and in a narrow one", async t => {
    const { page } = await open(t, dist, scene(made()));
    await toTask(page);
    const down = async (of: any) => {
      assert.ok(await of.evaluate((element: HTMLElement) => { element.scrollTop = 200; return element.scrollTop; }) > 0);
      await page.waitForTimeout(100);
    };
    const top = (of: any) => of.evaluate((element: HTMLElement) => element.scrollTop);
    await page.getByRole("button", { name: "铺满" }).click();
    const words = page.getByRole("region", { name: "铺开" }).locator(":scope > div").first();
    await words.waitFor({ timeout: 5_000 });
    await down(words);
    await push(page, resource, redelivered());
    await anew(page).click();
    await anew(page).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await top(words), 0);
    await page.getByRole("button", { name: "回两栏" }).click();
    await page.setViewportSize({ width: 820, height: 600 });
    // Narrow, the two columns are one above the other and read as one.
    const columns = page.getByRole("region", { name: "请你看" }).locator("..");
    await down(columns);
    await push(page, resource, read(made({ deliveries: [delivery, again, { ...again, id: uuid(304), createdAt: at(10) }] })));
    await anew(page).click();
    await anew(page).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await top(columns), 0);
  });
});

test("the Task page spread over the window", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, delivery, scene, toTask } = taskKit();
  const lead = "导出对不上，对账的人要自己删。";
  const revision = { id: "rev", content: `${lead}\n\n## 出了什么事\n订单只能整年导出。`, acceptance: "1. 重放一遍", createdAt: at(1), basisSetId: null, actorId: uuid(101), reason: "Initial task" };
  const state = { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 };
  const proposal = { consumer: uuid(999), acceptanceMode: "independent_agent", completionBoundary: "delivered" };
  const made = (more: Record<string, unknown> = {}) => detail({ task: state, revision, proposal, completion: undefined, deliveries: [delivery], ...more });
  /** Where the map has it, and what it is read with. */
  const spread = (task: unknown, place: Record<string, unknown>, more: Record<string, unknown> = {}) => {
    const of = waitingMap(), made_ = scene(task, more);
    made_.resources!["resource:goalMap"] = read({ ...of, tasks: [{ ...of.tasks[0]!, forYou: false, ...place }] });
    made_.resources![`resource:taskRevisions:${taskId}`] = read([{ revision, basis: null }]);
    return made_;
  };
  const waiting = { place: "waiting_other", waitingOn: "独立体验" };
  /** With a seat that has it, so that there is a conversation to go to. */
  const seated = (made_: Scene) => { made_.resources![`resource:taskAssignment:${taskId}`] = read({ assignment: { state: "assigned", target: { kind: "owned", sessionId } } }); return made_; };
  const whole = (page: any) => page.getByRole("region", { name: "铺开" });
  const beside = (page: any, name: string) => page.getByRole("complementary", { name: "这件任务" }).getByRole("region", { name, exact: true });
  const two = (page: any) => page.getByRole("region", { name: "说明和验收" });
  const open_ = async (page: any) => { await two(page).getByRole("button", { name: "铺满" }).click(); await whole(page).waitFor({ timeout: 5_000 }); };

  await t.test("title, where it stands, the words and the table; beside them only what there is", async t => {
    const { page } = await open(t, dist, spread(made(), waiting));
    await toTask(page);
    // The headings of one level look alike, those written in the words among them: 16 in two columns, 20 spread.
    assert.equal(await look(two(page).getByRole("heading", { name: "出了什么事" })), "16px 600");
    await open_(page);
    await whole(page).getByRole("heading", { name: "把导出改对", level: 2 }).waitFor({ timeout: 5_000 });
    for (const name of ["出了什么事", "怎样算完成"]) assert.equal(await look(whole(page).getByRole("heading", { name })), "20px 600", name);
    await whole(page).getByText("等别人", { exact: true }).waitFor({ timeout: 5_000 });
    await whole(page).getByRole("table", { name: "验收" }).or(whole(page).getByText("重放一遍")).first().waitFor({ timeout: 5_000 });
    const size = (words: string) => whole(page).getByText(words).evaluate((element: Element) => parseFloat(getComputedStyle(element).fontSize));
    assert.ok(await size(lead) > await size("订单只能整年导出。"));
    await beside(page, "走到哪").getByText("写清").waitFor({ timeout: 5_000 });
    await beside(page, "轮到谁").getByText("独立体验").waitFor({ timeout: 5_000 });
    // Who tries it is an identifier nobody here answers to: that row is not written.
    assert.equal((await beside(page, "谁").innerText()).replace(/\s+/g, " ").trim(), "谁 登记 统筹 做 开发甲");
    await beside(page, "成果").getByRole("button", { name: /docs\/export\.md/ }).waitFor({ timeout: 5_000 });
    assert.equal(await two(page).count(), 0);
  });

  await t.test("waiting to be tried, it names whom 协作 names, though the map has the lead there from a note of theirs", async t => {
    const tester = uuid(104), its = uuid(204);
    const work = (consumer: string) => read({ kind: "task", taskId, title: state.title, currentRevisionId: "rev", taskState: "in_progress", owner: uuid(100), phase: "awaiting_acceptance",
      responsible: { kind: "consumer", id: consumer, label: "" }, assignment: { state: "accepted", targetKind: "owned", targetId: sessionId, recipientActorId: null },
      delivery: { deliveryId: delivery.id, taskRevisionId: "rev", technicalResult: "passed", consumer, observationResult: null, observationActorId: null }, dependencies: [], pendingImpactCount: 0,
      queueHold: null, latestRun: null, sentBack: false, timing: { current: { stage: "awaiting_acceptance", startedAt: at(3), endedAt: null, source: null, waitingFor: { kind: "consumer", id: consumer }, elapsedMs: null }, rounds: [] } });
    const scene_ = spread(made({ proposal: { ...proposal, consumer: tester } }), { place: "waiting_other", waitingOn: "统筹" });
    const seat = (id: string, name: string, roleId: string, session: string) => ({ id, name, roleId, chat: { sessionKey: `owned:${session}` }, sessionId: session, state: "idle", sessionIds: [session] });
    scene_.resources!["resource:team"] = read({ members: [seat("m1", "开发甲", uuid(100), sessionId), seat("m2", "统筹", uuid(101), uuid(201)), seat("m3", "验收甲", tester, its)] });
    scene_.resources![`resource:taskWork:${taskId}`] = work(tester);
    const { page } = await open(t, dist, scene_);
    await toTask(page); await open_(page);
    await beside(page, "走到哪").getByText("等验收甲").waitFor({ timeout: 5_000 });
    await beside(page, "轮到谁").getByText("验收甲").waitFor({ timeout: 5_000 });
    // Asked of who made it, it is for nobody.
    await push(page, `resource:taskWork:${taskId}`, work(uuid(100)));
    await beside(page, "走到哪").getByText("还没人试").waitFor({ timeout: 5_000 });
    assert.equal(await beside(page, "轮到谁").count(), 0);
  });

  await t.test("passed this time with nothing said: what failed the time before is not set under its row", async t => {
    const again = { ...delivery, id: uuid(402), createdAt: at(5) };
    const tried = (of: string, minute: number, result: "passed" | "failed", more: Record<string, string> = {}) => ({ id: uuid(500 + minute), deliveryId: of, observer: "owner", actorId: "owner",
      observerKind: "human", result: result === "passed" ? "used" : "notUsed", createdAt: at(minute), conditionReview: { results: [{ number: 1, condition: "重放一遍", result, ...more }] } });
    const { page } = await open(t, dist, spread(made({ deliveries: [delivery, again], observations: [tried(delivery.id, 4, "failed", { reason: "横屏时按钮被盖住了" }), tried(again.id, 6, "passed")] }), waiting));
    await toTask(page);
    await open_(page);
    const table = whole(page).getByRole("table", { name: "验收" });
    await table.getByRole("img", { name: "过", exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await table.getByText("横屏时按钮被盖住了").count(), 0);
    // Its own mark still says it.
    await table.getByRole("button", { name: /没过，看原因/ }).click();
    await table.getByText("横屏时按钮被盖住了").waitFor({ timeout: 5_000 });
  });

  await t.test("Esc goes back to the two columns first, then leaves", async t => {
    const { page } = await open(t, dist, spread(made(), waiting));
    await toTask(page);
    await open_(page);
    await page.keyboard.press("Escape");
    await two(page).waitFor({ timeout: 5_000 });
    assert.equal(await whole(page).count(), 0);
    await page.keyboard.press("Escape");
    await two(page).waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("聊这件 and 全部记录 and what was handed in go back to the two columns at that side", async t => {
    const { page } = await open(t, dist, seated(spread(made(), waiting)));
    await toTask(page);
    for (const [press, side] of [[() => page.getByRole("button", { name: "聊这件" }), "对话"], [() => beside(page, "更多").getByRole("button", { name: "全部记录" }), "记录"],
      [() => beside(page, "成果").getByRole("button", { name: /docs\/export\.md/ }), "交来的"]] as const) {
      await open_(page);
      await press().click();
      await page.getByRole("tab", { name: side, selected: true }).waitFor({ timeout: 5_000 });
      await two(page).waitFor({ timeout: 5_000 });
    }
  });

  await t.test("half done on the two columns is all there after spreading and coming back", async t => {
    const review = detail({ task: state, revision, completion: undefined, deliveries: [delivery], proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "delivered" } });
    const { page } = await open(t, dist, spread(review, { place: "waiting_you", forYou: true }));
    await toTask(page);
    const asked = page.getByRole("region", { name: "请你看" });
    await asked.getByRole("button", { name: "不对" }).click();
    await asked.getByRole("textbox", { name: "第 1 处哪里不对" }).fill("第三列还是英");
    await page.getByRole("button", { name: "铺满" }).click();
    await whole(page).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("textbox", { name: "第 1 处哪里不对" }).count(), 0);
    await beside(page, "轮到谁").getByRole("button", { name: /你.*验收/ }).click();
    assert.equal(await asked.getByRole("textbox", { name: "第 1 处哪里不对" }).inputValue(), "第三列还是英");
  });

  await t.test("a change while it is spread is followed, and nothing is offered", async t => {
    const { page } = await open(t, dist, spread(made(), waiting));
    await toTask(page);
    // The pointer is left among the two columns, so that they stand still for what is under it.
    await two(page).hover();
    await open_(page);
    await push(page, `resource:task:${taskId}`, read(made({ task: { ...state, state: "cancelled", version: 5 }, revision: { ...revision, content: "改过的话。" } })));
    await whole(page).getByText("改过的话。").waitFor({ timeout: 5_000 });
    await page.getByText("已经取消", { exact: true }).waitFor({ timeout: 1_000 });
    assert.equal(await page.getByText("这件任务往下走了").count(), 0);
  });

  await t.test("the chat read higher up is where it was after spreading and coming back", async t => {
    const many = Array.from({ length: 60 }, (_, n) => words(`w${n}`, `第 ${n} 句`));
    const scene_ = seated(spread(made(), waiting));
    scene_.chat = chatOf(many, [turn()]);
    const { page } = await open(t, dist, scene_);
    await toTask(page);
    await page.getByRole("tab", { name: "对话" }).click();
    const list = page.getByRole("region", { name: "对话" }), top = () => list.evaluate((element: HTMLElement) => element.scrollTop);
    await page.getByText("第 59 句").waitFor({ timeout: 5_000 });
    await list.hover();
    await page.mouse.wheel(0, -900);
    await page.getByRole("button", { name: "回到最新" }).waitFor({ timeout: 5_000 });
    const before = await top();
    await page.getByRole("button", { name: "铺满" }).click();
    await whole(page).waitFor({ timeout: 5_000 });
    // Something arrives, and the list is drawn again while it is out of sight.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([...many, words("late", "又来一句")], [turn()])) });
    await page.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))");
    await page.keyboard.press("Escape");
    await list.waitFor({ timeout: 5_000 });
    await stood(page);
    assert.ok(Math.abs(await top() - before) < 4, `${await top()} was ${before}`);
    await page.getByRole("button", { name: /回到最新|新的 \d+ 条/ }).first().waitFor({ timeout: 1_000 });
  });

  await t.test("an option picked on a question in the chat is still picked after spreading and coming back", async t => {
    const pick = (label: string) => ({ label, description: "" });
    const question = { id: uuid(820), sessionId, version: 1, turnId: "t1", itemId: null, isBlocking: true, state: "pending", source: null, canReply: true, reason: null, response: null, createdAt: at(1), updatedAt: at(1),
      questions: [{ id: "where", header: "", question: "导出放在哪", isOther: true, options: [pick("桌面"), pick("下载")] }, { id: "as", header: "", question: "用什么格式", isOther: true, options: [pick("表格"), pick("文字")] }] };
    const scene_ = seated(spread(made(), waiting));
    scene_.chat = chatOf([words("q", "看一下")], [turn({ state: "running", completedAt: null })], { session: "working" });
    scene_.resources!["resource:decisions"] = read({ items: [], observedAt: at(59), sessionQuestions: [question], recentlyAnswered: [], recentlyExpired: [] });
    scene_.resources![`resource:inputs:${sessionId}`] = read([question]);
    const { page, sent } = await open(t, dist, scene_);
    await toTask(page);
    await page.getByRole("tab", { name: "对话" }).click();
    const option = page.getByRole("group", { name: "导出放在哪" }).getByRole("button", { name: /下载/ });
    await option.click();
    await page.getByRole("button", { name: "铺满" }).click();
    await whole(page).waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await option.waitFor({ timeout: 5_000 });
    assert.equal(await option.getAttribute("aria-pressed"), "true");
    assert.equal((await sent("command.run")).length, 0);
    // A resident agent asks for many things in the one conversation: its question is not said to be this Task's.
    await page.getByRole("button", { name: "铺满" }).click();
    await beside(page, "轮到谁").waitFor({ timeout: 5_000 });
    assert.equal(await beside(page, "轮到谁").getByText(/回答问题/).count(), 0);
  });

  await t.test("a state is said only of the pull request the hand-in names, and the linked ones are listed where it names none", async t => {
    const linked = (number: number, url: string, state: string) => ({ number, snapshot: { number, url, state, title: "改导出", checks: [] }, fetchedAt: at(5), stale: false, error: null });
    const pulls = (items: unknown[]) => read({ projectId: uuid(1), items, note: null });
    const elsewhere = spread(made({ deliveries: [{ ...delivery, artifactRef: "https://github.com/other/thing/pull/12" }] }), waiting);
    elsewhere.resources![`resource:taskPullRequests:${taskId}`] = pulls([linked(12, "https://github.com/this/repo/pull/12", "merged")]);
    const first = await open(t, dist, elsewhere);
    await toTask(first.page);
    await open_(first.page);
    await beside(first.page, "成果").getByText("PR 12", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await beside(first.page, "成果").getByText("已合并").count(), 0);
    await beside(first.page, "成果").getByRole("button", { name: /PR 12/ }).click();
    assert.deepEqual((await first.sent("external.open")).map(input => input.url), ["https://github.com/other/thing/pull/12"]);

    const file = spread(made(), waiting);
    file.resources![`resource:taskPullRequests:${taskId}`] = pulls([linked(7, "https://github.com/this/repo/pull/7", "open")]);
    const second = await open(t, dist, file);
    await toTask(second.page);
    await open_(second.page);
    await beside(second.page, "成果").getByRole("button", { name: /docs\/export\.md/ }).waitFor({ timeout: 5_000 });
    await beside(second.page, "成果").getByRole("button", { name: /PR 7.*开着/ }).waitFor({ timeout: 5_000 });

    // With something behind the number it is still the other repository's; and an earlier hand-in's of another is not listed for this one.
    const behind = spread(made({ deliveries: [{ ...delivery, artifactRef: "https://github.com/other/thing/pull/12/checks" }] }), waiting);
    behind.resources![`resource:taskPullRequests:${taskId}`] = pulls([linked(12, "https://github.com/this/repo/pull/12", "merged")]);
    const third = await open(t, dist, behind);
    await toTask(third.page);
    await open_(third.page);
    await beside(third.page, "成果").getByRole("button", { name: /PR 12/ }).click();
    assert.equal(await beside(third.page, "成果").getByText("已合并").count(), 0);
    assert.deepEqual((await third.sent("external.open")).map(input => input.url), ["https://github.com/other/thing/pull/12"]);

    const earlier = spread(made({ deliveries: [{ ...delivery, id: uuid(309), createdAt: at(2), artifactRef: "https://github.com/other/thing/pull/12" }, delivery] }), waiting);
    earlier.resources![`resource:taskPullRequests:${taskId}`] = pulls([linked(12, "https://github.com/this/repo/pull/12", "merged")]);
    const fourth = await open(t, dist, earlier);
    await toTask(fourth.page);
    await open_(fourth.page);
    await beside(fourth.page, "成果").getByRole("button", { name: /docs\/export\.md/ }).waitFor({ timeout: 5_000 });
    assert.equal(await beside(fourth.page, "成果").getByText(/PR 12/).count(), 0);
  });

  await t.test("no identifier is written beside it", async t => {
    const knowledge = `#/p/${uuid(1)}/knowledge?knowledgeId=${uuid(5)}`;
    const { page } = await open(t, dist, spread(made({ deliveries: [{ ...delivery, artifactRef: knowledge }] }), waiting));
    await toTask(page);
    await open_(page);
    await beside(page, "成果").getByRole("button", { name: /交来的东西/ }).waitFor({ timeout: 5_000 });
    const column = page.getByRole("complementary", { name: "这件任务" });
    assert.doesNotMatch(await column.innerText(), /[0-9a-f]{8}-/);
  });

  await t.test("narrow: the column goes under the words, and the bar stays at the head", async t => {
    const { page } = await open(t, dist, spread(made(), waiting));
    await page.setViewportSize({ width: 1000, height: 800 });
    await toTask(page);
    await open_(page);
    await page.getByRole("list", { name: "走到哪一步" }).first().waitFor({ timeout: 5_000 });
    const words = (await whole(page).getByRole("heading", { name: "把导出改对" }).boundingBox())!;
    const column = (await page.getByRole("complementary", { name: "这件任务" }).boundingBox())!;
    assert.ok(column.y > words.y && column.x <= words.x + 1);
  });
});

test("the Task page: what a walk through it asked for", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, delivery, scene, toTask } = taskKit();
  const conditions = ["重放一遍", "只回第 1 条"];
  const wording = (id: string, list: string[]) => ({ id, content: "## 出了什么事\n导出对不上", acceptance: list.map((text, index) => `${index + 1}. ${text}`).join("\n"), createdAt: at(1), basisSetId: null, actorId: "owner", reason: "写下任务" });
  const state = { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 };
  const proposal = { consumer: "tester", acceptanceMode: "independent_agent", completionBoundary: "delivered" };
  const handIn = (n: number, hour: number, more: Record<string, unknown> = {}) => ({ ...delivery, id: uuid(310 + n), createdAt: at(hour), ...more });
  /** A record of one delivery, condition by condition: a pass, or what was wrong. */
  const tried = (n: number, of: string, hour: number, list: string[], said: Array<[string, string?]>) => ({ id: uuid(610 + n), deliveryId: of, observer: "tester", observerKind: "agent", actorId: "tester",
    result: "notUsed", reason: "看过了", evidence: "看过了", createdAt: at(hour), conditionReview: { taskRevisionId: "rev", results: said.map(([result, seen], index) =>
      ({ number: index + 1, condition: list[index], result, ...seen ? { seen } : {}, ...result === "failed" ? { reason: seen ?? "不对" } : {} })) } });
  const task = (more: Record<string, unknown>) => detail({ task: state, revision: wording("rev", conditions), proposal, completion: undefined, ...more });
  const waiting = (made: unknown, place: Record<string, unknown> = {}) => {
    const of = waitingMap(), made_ = scene(made);
    made_.resources!["resource:goalMap"] = read({ ...of, tasks: [{ ...of.tasks[0]!, place: "waiting_other", waitingOn: "独立体验", forYou: false, ...place }] });
    return made_;
  };
  const left = (page: any) => page.getByRole("region", { name: "说明和验收" });
  const table = async (page: any) => {
    await left(page).getByRole("tab", { name: /^验收/ }).click();
    const found = left(page).getByRole("table", { name: "验收" });
    await found.waitFor({ timeout: 5_000 });
    return found;
  };
  const row = (found: any, number: number) => found.getByRole("row").nth(number);
  /** Deliveries in order, each with a record that says what was wrong with the first condition, the last one passing it. */
  const rounds = (count: number) => {
    const deliveries = Array.from({ length: count }, (_, n) => handIn(n, 3 + n * 2));
    return { deliveries, observations: deliveries.map((each, n) => tried(n, each.id, 4 + n * 2, conditions,
      [[n === count - 1 ? "passed" : "failed", `第 ${n + 1} 回看到的`], ["passed"]])) };
  };

  await t.test("a mark pressed says what was seen that time, and pressed again the latest; a new hand-in does not move it", async t => {
    const made = task(rounds(3));
    const { page } = await open(t, dist, waiting(made));
    await toTask(page);
    const found = await table(page), first = row(found, 1);
    await first.getByText("第 3 回看到的").waitFor({ timeout: 5_000 });
    const second = first.getByRole("button", { name: "第 2 次，没过，看原因" });
    await second.click();
    await first.getByText("第 2 次 · tester：第 2 回看到的").waitFor({ timeout: 2_000 });
    assert.equal(await second.getAttribute("aria-pressed"), "true");
    await second.click();
    await first.getByText("第 3 回看到的").waitFor({ timeout: 2_000 });
    // Nothing was written of the second condition: nothing there to press.
    assert.equal(await row(found, 2).getByRole("button").count(), 0);
    await second.click();
    // Narrow, one column is kept, and beside it the one being read: it is seen there and can be pressed again.
    await page.setViewportSize({ width: 1000, height: 800 });
    await first.getByText("第 2 次 · tester：第 2 回看到的").waitFor({ timeout: 2_000 });
    await second.click();
    await first.getByText("第 3 回看到的").waitFor({ timeout: 2_000 });
    assert.equal(await second.isVisible(), false);
    await page.setViewportSize({ width: 1280, height: 800 });
    await second.click();
    await first.getByText("第 2 次 · tester：第 2 回看到的").waitFor({ timeout: 2_000 });
    await push(page, `resource:task:${taskId}`, read(task(rounds(4))));
    await left(page).getByRole("tab", { name: /^验收/ }).click();
    await found.getByRole("columnheader", { name: "第 4 次" }).waitFor({ timeout: 5_000 });
    await row(found, 1).getByText("第 2 次 · tester：第 2 回看到的").waitFor({ timeout: 5_000 });
  });

  await t.test("the one being read is not put out of the table by what is handed in after it, until another is pressed", async t => {
    const { page } = await open(t, dist, waiting(task(rounds(3))));
    await toTask(page);
    const found = await table(page), first = row(found, 1), oldest = first.getByRole("button", { name: "第 1 次，没过，看原因" });
    await oldest.click();
    await push(page, `resource:task:${taskId}`, read(task(rounds(4))));
    await left(page).getByRole("tab", { name: /^验收/ }).click();
    await found.getByRole("columnheader", { name: "第 4 次" }).waitFor({ timeout: 5_000 });
    await first.getByText("第 1 次 · tester：第 1 回看到的").waitFor({ timeout: 2_000 });
    assert.equal(await oldest.getAttribute("aria-pressed"), "true");
    assert.equal(await found.getByRole("button", { name: /前面还有/ }).count(), 0);
    await page.setViewportSize({ width: 1000, height: 800 });
    await first.getByText("第 1 次 · tester：第 1 回看到的").waitFor({ timeout: 2_000 });
    assert.ok(await oldest.isVisible());
    await page.setViewportSize({ width: 1280, height: 800 });
    // Another pressed: the old one is put away as usual.
    await first.getByRole("button", { name: "第 3 次，没过，看原因" }).click();
    await found.getByRole("columnheader", { name: "第 1 次" }).waitFor({ state: "detached", timeout: 2_000 });
    await found.getByRole("button", { name: "前面还有 1 次" }).waitFor({ timeout: 2_000 });
  });

  await t.test("only the last three are kept, and the ones before are in the records", async t => {
    const { page } = await open(t, dist, waiting(task(rounds(4))));
    await toTask(page);
    const found = await table(page);
    await found.getByRole("button", { name: "前面还有 1 次" }).click();
    await page.getByRole("tab", { name: "记录", selected: true }).waitFor({ timeout: 5_000 });
    // Spread over the window it goes back to the records too.
    await page.getByRole("button", { name: "铺满" }).click();
    await page.getByRole("region", { name: "铺开" }).getByRole("button", { name: "前面还有 1 次" }).click();
    await page.getByRole("tab", { name: "记录", selected: true }).waitFor({ timeout: 5_000 });

    const three = await open(t, dist, waiting(task(rounds(3))));
    await toTask(three.page);
    assert.equal(await (await table(three.page)).getByRole("button", { name: /前面还有/ }).count(), 0);
  });

  await t.test("in a narrow window the records asked for are brought into view", async t => {
    // Long enough that the records below are out of the window.
    const many = Array.from({ length: 12 }, (_, n) => `第 ${n + 1} 样`), four = rounds(4).deliveries;
    const { page } = await open(t, dist, waiting(task({ revision: wording("rev", many), deliveries: four,
      observations: four.map((each, n) => tried(n, each.id, 4 + n * 2, many, many.map(() => ["passed", "看到了"]))) })));
    await toTask(page);
    await page.setViewportSize({ width: 1000, height: 420 });
    const found = await table(page);
    await found.getByRole("button", { name: "前面还有 3 次" }).click();
    await page.waitForFunction("(() => { const tab = [...document.querySelectorAll('[role=tab]')].find(one => one.textContent.startsWith('记录')); const at = tab.getBoundingClientRect(); return tab.getAttribute('aria-selected') === 'true' && at.top >= 0 && at.bottom <= innerHeight; })()", undefined, { timeout: 5_000 });
  });

  await t.test("a condition written anew says so until the next hand-in is there to be tried", async t => {
    const before = ["旧的一条", "只回第 1 条"], after = ["换过的一条", "只回第 1 条"];
    const old = handIn(0, 3), seen = [tried(0, old.id, 4, before, [["failed", "不对"], ["passed"]])];
    const written = { task: { ...state, currentRevisionId: "rev2" }, revision: wording("rev2", after) };
    const { page } = await open(t, dist, waiting(task({ ...written, deliveries: [old], observations: seen })));
    await toTask(page);
    const found = await table(page);
    await row(found, 1).getByText("新改的").waitFor({ timeout: 5_000 });
    assert.equal(await row(found, 2).getByText("新改的").count(), 0);
    await push(page, `resource:task:${taskId}`, read(task({ ...written, deliveries: [old, handIn(1, 7, { taskRevisionId: "rev2" })], observations: seen })));
    await row(found, 1).getByRole("img", { name: "还没试" }).waitFor({ timeout: 5_000 });
    assert.equal(await found.getByText("新改的").count(), 0);
  });

  await t.test("with nobody named to try it work can still be set going, and the lead is asked to name one first", async t => {
    const todo = { task: { ...state, state: "todo" }, deliveries: [] };
    const { page, sent } = await open(t, dist, scene(detail({ ...todo, revision: wording("rev", conditions), proposal: { completionBoundary: "delivered", acceptanceMode: "independent_agent" } })));
    await toTask(page);
    const main = page.locator("main");
    await main.getByText("还没定谁来试", { exact: true }).waitFor({ timeout: 5_000 });
    // The service says it has the words: only then are they said.
    await page.evaluate(() => { (window as any).standing = { state: "applied" }; });
    await main.getByRole("button", { name: "让统筹开工" }).click();
    await page.waitForFunction("window.sent.some(item => item[0] === 'chat.send')");
    assert.equal((await sent("chat.send"))[0].content, "任务“把导出改对”写清楚了，还没定谁来试。请先定一个没参与做的人来试，写进任务，再安排开工。");
    await main.getByText("跟统筹说了").waitFor({ timeout: 8_000 });
    const named = (id: string, list: string[]) => read(detail({ ...todo, task: { ...todo.task, currentRevisionId: id }, revision: wording(id, list),
      proposal: { consumer: "tester", completionBoundary: "delivered", acceptanceMode: "independent_agent" } }));
    await push(page, `resource:task:${taskId}`, named("rev-named", conditions));
    await main.getByText("tester来试").waitFor({ timeout: 5_000 });
    await main.getByText("跟统筹说了").waitFor();
    assert.equal(await main.getByRole("button", { name: "让统筹开工" }).count(), 0);
    assert.equal((await sent("chat.send")).length, 1);
    // Other words are another thing to start: the button is there for them.
    await push(page, `resource:task:${taskId}`, named("rev-other", ["换过的一条"]));
    await main.getByRole("button", { name: "让统筹开工" }).waitFor({ timeout: 8_000 });

    const neither = await open(t, dist, scene(detail({ task: { ...todo.task, owner: null }, deliveries: [], proposal: { completionBoundary: "delivered" } })));
    await toTask(neither.page);
    await neither.page.locator("main").getByText("还没定谁做").waitFor({ timeout: 5_000 });
    await neither.page.locator("main").getByText("还没定谁来试").waitFor({ timeout: 5_000 });

    // What is not written still holds it.
    const unwritten = await open(t, dist, scene(detail({ ...todo, revision: { ...wording("rev", []), acceptance: "" }, proposal: { completionBoundary: "delivered" } })));
    await toTask(unwritten.page);
    await unwritten.page.locator("main").getByText(/样，补齐才能开工/).waitFor({ timeout: 5_000 });
    assert.equal(await unwritten.page.locator("main").getByRole("button", { name: "让统筹开工" }).count(), 0);
  });

  await t.test("a Task put under a goal after it was written says the goal at its head", async t => {
    const made = waiting(task({ deliveries: [delivery] }), { goalId: "g1" });
    made.resources!["resource:goals"] = read({ items: [{ id: "g1", outcome: "订单页让对账的人一次办完" }], nextCursor: null });
    const { page } = await open(t, dist, made);
    await toTask(page);
    await page.locator("header").getByText("订单页让对账的人一次办完").waitFor({ timeout: 5_000 });
  });
});

test("the Task page's pull request: a merge tells no event, so it is asked again while looked at; one that was not read is said to be unread", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, delivery, scene, toTask } = taskKit();
  const address = "https://code.example/a/b/pull/12", reading = `resource:taskPullRequests:${taskId}`;
  const snapshot = { number: 12, title: "改导出", url: address, state: "open", headBranch: "fix", baseBranch: "main", headSha: "a".repeat(40), commitCount: 1, checks: [] };
  const item = (more: object) => read({ items: [{ number: 12, snapshot, fetchedAt: at(9), stale: false, error: null, ...more }] });
  const made = scene(detail({ task: { ...detail().task, state: "in_progress" }, deliveries: [{ ...delivery, artifactRef: address, artifactRevision: "a".repeat(40) }] }));
  // Read at 8:59 by the page's clock, which stands later than that.
  const { page } = await open(t, dist, { ...made, clock: at(70), resources: { ...made.resources, [reading]: item({}) } });
  await toTask(page);
  await page.waitForFunction(() => (window as any).sent.some(([name, input]: [string, any]) => name === "resource.refresh" && input.ref.name === "taskPullRequests"), undefined, { timeout: 8_000 });
  const main = page.locator("main");
  await main.getByRole("tab", { name: "交来的" }).click();
  const card = main.getByRole("tabpanel", { name: "交来的" });
  await card.getByText("开着", { exact: true }).waitFor({ timeout: 5_000 });
  // The service did not get to read it.
  await push(page, reading, item({ snapshot: null, stale: true, error: "读取 PR #12 失败" }));
  await card.getByText("没读到", { exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await card.getByText("开着", { exact: true }).count(), 0);
  // Nothing of it was had at all.
  await push(page, reading, item({ snapshot: { ...snapshot, state: "merged" } }));
  await card.getByText("已合并", { exact: true }).waitFor({ timeout: 5_000 });
  await push(page, reading, { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } });
  await card.getByText("没读到", { exact: true }).waitFor({ timeout: 5_000 });
});

test("the Task page's 记录 says who it was given to, who took it back and that it was put back to be done later, in 协作's words", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, scene, toTask } = taskKit();
  const wording = (id: string, state: string, minute: number) => ({ revision: { id, state, createdAt: at(minute), actorId: uuid(101), reason: "" }, basis: null });
  const given = { projectId: uuid(1), taskId, taskRevisionId: "rev", version: 1, teamVersion: 1, recipientActorId: uuid(100), assignedBy: uuid(101), actorId: uuid(101), at: at(2), note: "", state: "assigned" };
  const made = scene(detail());
  made.resources![`resource:taskHandoffs:${taskId}`] = read({ items: [given, { ...given, version: 2, at: at(4), state: "released" }] });
  made.resources![`resource:taskRevisions:${taskId}`] = read([wording("r0", "todo", 1), wording("r1", "in_progress", 3), wording("rev", "todo", 5)]);
  const { page } = await open(t, dist, made);
  await toTask(page);
  await page.getByRole("tab", { name: "记录" }).click();
  const list = page.getByRole("list", { name: "记录" });
  await list.getByText("收回了").waitFor({ timeout: 5_000 });
  const lines = (await list.getByRole("listitem").allInnerTexts()).map(line => line.replace(/\s+/g, " "));
  assert.match(lines.join("\n"), /统筹 退回待办.*\n统筹 收回了.*\n.*开工.*\n统筹 交给开发甲/s);
  assert.doesNotMatch(lines.join("\n"), /改了任务/);
});

test("the Task page's 记录 says all a Session was given and lost, names no one where seats share an identity, and writes a hand-in by hand once", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { detail, delivery, scene, toTask } = taskKit();
  const handed = { ...delivery, technicalEvidence: "照样张跑过了" };
  const version = (n: number, state: string, minute: number, reason: string) => ({ projectId: uuid(1), taskId, taskRevisionId: "rev", version: n, target: { kind: "owned", sessionId }, recipientActorId: uuid(100),
    state, ack: null, actorId: uuid(101), reason, updatedAt: at(minute) });
  const step = (n: number, state: string, minute: number, more: Record<string, unknown> = {}) => ({ projectId: uuid(1), taskId, taskRevisionId: "rev", version: n, teamVersion: 1, recipientActorId: uuid(100),
    assignedBy: uuid(101), actorId: uuid(101), at: at(minute), note: "", state, ...more });
  const task = detail({ deliveries: [handed], closures: [{ id: uuid(303), createdAt: at(12), actorId: uuid(101), reason: "做完了", acceptanceEvidence: "" }] }), made = scene({ ...task, revision: { ...task.revision, actorId: uuid(101), reason: "" } });
  const seat =(id: string, name: string, role: string, session: string) => ({ id, name, roleId: role, chat: { sessionKey: `owned:${id}` }, sessionId: session, state: "idle", sessionIds: [session] });
  made.resources!["resource:team"] = read({ members: [seat("m1", "开发甲", uuid(100), sessionId), seat("m3", "开发乙", uuid(100), uuid(202)), seat("m2", "统筹", uuid(101), uuid(201))] });
  made.resources![`resource:taskAssignmentHistory:${taskId}`] = read({ items: [version(4, "released", 7, "先做别的"), version(3, "assigned", 5, "Session line: assigned on the started revision (entry e1)"),
    version(2, "accepted", 4, "接了"), version(1, "assigned", 3, "派给它")], nextCursor: null });
  made.resources![`resource:taskHandoffs:${taskId}`] = read({ items: [step(6, "released", 12, { note: "做完了" }), step(5, "assigned", 10, { note: "再理一下" }), step(4, "reviewed", 9, { deliveryId: handed.id, note: "看过，可以" }),
    step(3, "submitted", 8, { note: "照样张跑过了" }), step(2, "accepted", 2, { note: "接手了" })], nextCursor: null });
  const { page } = await open(t, dist, made);
  await toTask(page);
  await page.getByRole("tab", { name: "记录" }).click();
  const list = page.getByRole("list", { name: "记录" });
  await list.getByText("收回了").waitFor({ timeout: 5_000 });
  const lines = (await list.getByRole("listitem").allInnerTexts()).map(line => line.replace(/\s+/g, " ")).join("\n");
  assert.match(lines, /统筹 核对过了.*看过，可以/);
  assert.match(lines, /别人 交回来了.*照样张跑过了/);
  assert.match(lines, /统筹 交给别人.*再理一下/);
  assert.match(lines, /统筹 办完了.*做完了/);
  assert.equal(lines.match(/收回了/g)!.length, 1, "closing lets go of the hand-off by itself");
  assert.doesNotMatch(lines, /接手了/, "what a button writes by itself is not said");
  assert.match(lines, /统筹 收回了.*先做别的/);
  assert.match(lines, /开发甲 接了/);
  assert.match(lines, /统筹 交给开发甲/);
  assert.doesNotMatch(lines, /交付了|开工了/);
});
