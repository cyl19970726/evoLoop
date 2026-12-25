// What comes before and after a Task, beside it when spread over the window; what is gone to from there, and whose a question is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, taskId, at, read, type Scene, open, pages, push } from "./desktop-pages-harness";
import { taskKit, waitingMap } from "./desktop-task-kit";

test("the Task page spread over the window: what comes before and after", { skip, timeout: 120_000 }, async t => {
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

  const asks = (id: string, in_: string, of: string | null | undefined) => ({ id, sessionId: in_, ...of === undefined ? {} : { taskId: of }, title: "会话在等你回答", detail: "导出放在哪", proposedBy: uuid(101), at: at(1),
    version: 1, turnId: "t1", itemId: null, isBlocking: true, state: "pending", source: null, canReply: true, reason: null, response: null, createdAt: at(1), updatedAt: at(1),
    questions: [{ id: "where", header: "", question: "导出放在哪", isOther: true, options: [{ label: "桌面", description: "" }] }] });
  const forMe = (...questions: unknown[]) => read({ items: [], observedAt: at(59), sessionQuestions: questions, recentlyAnswered: [], recentlyExpired: [] });
  const answer = (page: any) => beside(page, "轮到谁").getByRole("button", { name: /你.*回答问题/ });

  await t.test("a question from a Turn this Task's Run started is mine to answer, and pressing goes to it", async t => {
    const own = uuid(830), question = asks(uuid(821), own, taskId), scene_ = spread(made(), waiting);
    scene_.resources![`resource:taskAssignment:${taskId}`] = read({ assignment: { state: "assigned", target: { kind: "owned", sessionId: own } } });
    scene_.resources!["resource:decisions"] = forMe(question);
    scene_.resources![`resource:inputs:${own}`] = read([question]);
    const { page } = await open(t, dist, scene_);
    await toTask(page);
    // Though the map has the Task waiting for another.
    await page.getByRole("tab", { name: "记录" }).click();
    await page.getByRole("button", { name: "铺满" }).click();
    await whole(page).waitFor({ timeout: 5_000 });
    await answer(page).click();
    await page.getByRole("tab", { name: "对话", selected: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("a question is this Task's only where it says so: not another Task's in the same conversation, not one a message started", async t => {
    // A resident agent's conversation, which holds this Task and others. The last is from a service before this one.
    const others = [asks(uuid(822), sessionId, uuid(398)), asks(uuid(823), sessionId, null), asks(uuid(824), sessionId, undefined)];
    const scene_ = seated(spread(made(), waiting));
    scene_.resources!["resource:decisions"] = forMe(...others);
    const { page } = await open(t, dist, scene_);
    await toTask(page);
    await page.getByRole("button", { name: "铺满" }).click();
    await beside(page, "轮到谁").waitFor({ timeout: 5_000 });
    assert.equal(await beside(page, "轮到谁").getByText(/回答问题/).count(), 0);
    // One of this Task's Run in the same conversation is said, whoever holds the conversation.
    await push(page, "resource:decisions", forMe(...others, asks(uuid(825), sessionId, taskId)));
    await answer(page).waitFor({ timeout: 5_000 });
  });

  const before = uuid(360), after = uuid(370), doing = uuid(361);
  /** The map with Tasks before and after this one: two it waits for and one not read, `count` that wait for it. */
  const around = (of_: ReturnType<typeof waitingMap>, count: number) => {
    const here = { ...of_.tasks[0]!, forYou: false, ...waiting, dependsOn: [before, doing, uuid(399)] };
    const other = (id: string, title: string, place: string, dependsOn: string[] = []) => ({ ...of_.tasks[0]!, forYou: false, id, title, place, dependsOn });
    return { ...of_, tasks: [here, other(before, "门铃第 2 版", "used"), other(doing, "问清口径", "doing"),
      ...Array.from({ length: count }, (_, n) => other(n ? uuid(370 + n) : after, `后面第 ${n + 1} 件`, "not_started", [taskId]))] };
  };
  const linked = (count: number, more: Record<string, unknown> = {}, task: unknown = made()) => {
    const made_ = spread(task, waiting, more.scene as Record<string, unknown>);
    made_.resources!["resource:goalMap"] = read({ ...around(waitingMap(), count), ...more.map as Record<string, unknown> });
    return made_;
  };

  await t.test("what comes before and after: side by side, each with where it stands, five of each and then the rest", async t => {
    const { page } = await open(t, dist, linked(7));
    await toTask(page);
    await open_(page);
    const part = beside(page, "前后任务");
    await part.getByRole("button", { name: /门铃第 2 版/ }).waitFor({ timeout: 5_000 });
    const said = (await part.innerText()).replace(/\s+/g, " ");
    assert.match(said, /门铃第 2 版 真用过 问清口径 在做 1 件没读到 把导出改对 等别人 后面第 1 件 没开始 .*后面第 5 件 没开始 还有 2 件$/);
    // This one is where the reader is: nothing to press.
    assert.equal(await part.getByRole("button", { name: /把导出改对/ }).count(), 0);
    await part.getByRole("button", { name: "还有 2 件" }).click();
    await part.getByRole("button", { name: /后面第 7 件/ }).waitFor({ timeout: 2_000 });
    assert.doesNotMatch(await part.innerText(), /可能还有/);
    await push(page, "resource:goalMap", read({ ...around(waitingMap(), 1), truncated: true }));
    await part.getByText("可能还有没读到的").waitFor({ timeout: 5_000 });
  });

  await t.test("gone to from the spread page the next one is spread too, and back again the reader is where they were", async t => {
    const long = { ...revision, content: `${lead}\n\n${Array.from({ length: 60 }, (_, n) => `第 ${n + 1} 段，订单导出的事。`).join("\n\n")}` };
    const next = detail({ task: { ...state, id: after, title: "后面第 1 件" }, revision, proposal, completion: undefined, deliveries: [] });
    const made_ = linked(1, {}, made({ revision: long }));
    made_.resources![`resource:task:${after}`] = read(next);
    const { page } = await open(t, dist, made_);
    await toTask(page);
    await open_(page);
    const words = whole(page).locator("> div").first();
    await words.evaluate((element: HTMLElement) => { element.scrollTop = 420; });
    await page.waitForTimeout(100);
    await beside(page, "前后任务").getByRole("button", { name: /后面第 1 件/ }).click();
    await whole(page).getByRole("heading", { name: "后面第 1 件" }).waitFor({ timeout: 5_000 });
    assert.equal(await whole(page).locator("> div").first().evaluate((element: HTMLElement) => element.scrollTop), 0);
    await page.getByRole("button", { name: "回到上一个任务" }).click();
    await whole(page).getByRole("heading", { name: "把导出改对" }).waitFor({ timeout: 5_000 });
    assert.equal(await whole(page).locator("> div").first().evaluate((element: HTMLElement) => element.scrollTop), 420);
    // Esc goes back to the two columns first.
    await page.keyboard.press("Escape");
    await two(page).waitFor({ timeout: 5_000 });
  });

  await t.test("a map from before what happened to this Task says nothing of where it stands; one that cannot be read again says as of when", async t => {
    const { page } = await open(t, dist, linked(1, { map: { asOf: at(2) } }));
    await toTask(page);
    await open_(page);
    const part = beside(page, "前后任务");
    await part.getByRole("button", { name: /门铃第 2 版/ }).waitFor({ timeout: 5_000 });
    assert.match((await part.innerText()).replace(/\s+/g, " "), /1 件没读到 把导出改对 后面第 1 件 没开始$/);
    assert.equal(await part.getByRole("status").count(), 0);
    await push(page, "resource:goalMap", { ...read(around(waitingMap(), 1)), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
    await part.getByRole("status").filter({ hasText: "内容截至" }).waitFor({ timeout: 5_000 });
    assert.match((await part.innerText()).replace(/\s+/g, " "), /把导出改对 等别人/);
  });

  await t.test("back to a Task whose pictures come late, the reader is where they were", async t => {
    const png = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,2,0,0,0,1,8,2,0,0,0,123,64,232,221,0,0,0,11,73,68,65,84,120,156,99,104,0,3,0,10,135,3,1,196,198,31,102,0,0,0,0,73,69,78,68,174,66,96,130];
    const acceptance = Array.from({ length: 40 }, (_, n) => `${n + 1}. 第 ${n + 1} 条`).join("\n");
    const pictured = { ...revision, acceptance, visualEvidence: { documents: [{ documentId: uuid(701), revisionId: uuid(702) }] } };
    const next = detail({ task: { ...state, id: after, title: "后面第 1 件" }, revision, proposal, completion: undefined, deliveries: [] });
    const made_ = linked(1, {}, made({ revision: pictured }));
    made_.resources![`resource:task:${after}`] = read(next);
    made_.taskPictures = [{ path: "current/now.png", bytes: png }];
    const { page } = await open(t, dist, made_);
    await toTask(page);
    await open_(page);
    const words = whole(page).locator("> div").first(), top = () => words.evaluate((element: HTMLElement) => element.scrollTop);
    const picture = whole(page).getByRole("region", { name: "现在和目标" });
    await picture.waitFor({ timeout: 5_000 });
    await words.evaluate((element: HTMLElement) => { element.scrollTop = 520; });
    await page.waitForTimeout(100);
    assert.equal(await top(), 520);
    for (const _ of [1, 2]) {
      await beside(page, "前后任务").getByRole("button", { name: /后面第 1 件/ }).click();
      await whole(page).getByRole("heading", { name: "后面第 1 件" }).waitFor({ timeout: 5_000 });
      await page.getByRole("button", { name: "回到上一个任务" }).click();
      await picture.waitFor({ timeout: 5_000 });
      await page.waitForTimeout(200);
      assert.equal(await top(), 520);
    }
    // Once the reader moves, the page does not pull them back.
    await words.hover();
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(300);
    assert.ok(await top() < 400, String(await top()));
  });

  await t.test("nothing on either side, or a service that does not say: no part", async t => {
    const { page } = await open(t, dist, spread(made(), waiting));
    await toTask(page);
    await open_(page);
    await beside(page, "轮到谁").waitFor({ timeout: 5_000 });
    assert.equal(await beside(page, "前后任务").count(), 0);
    await push(page, "resource:goalMap", read({ ...waitingMap(), tasks: [{ ...waitingMap().tasks[0]!, forYou: false, ...waiting, dependsOn: [] }] }));
    await page.waitForTimeout(300);
    assert.equal(await beside(page, "前后任务").count(), 0);
  });
});
