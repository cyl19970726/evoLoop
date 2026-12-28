// What could not be looked at once it was out is said the same on 今天 and on the Task's page. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptanceConditions } from "@evoloop/contracts";
import { renderAcceptance } from "@evoloop/core/live-use";
import { modulePath, skip, uuid, taskId, sessionId, sessionKey, at, read, words, turn, chatOf, stood, open, pages, push, toToday } from "./desktop-pages-harness";
import { waitingMap } from "./desktop-task-kit";

const tester = uuid(101), resource = `resource:task:${taskId}`;
const items = [{ how: "在苹果手机上打开结算页", expect: "金额不换行" }], acceptance = renderAcceptance(items, undefined), line = acceptanceConditions(acceptance)[0]!;
const delivery = { id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(1), artifactRef: "repo:a.md", artifactRevision: "1", projectId: uuid(1), actorId: uuid(100) };
/** What was written of the one condition at this minute. */
const looked = (minute: number, observer: string, result: "passed" | "notChecked", seen: string) => ({ id: uuid(700 + minute), taskId, deliveryId: uuid(302), observer, actorId: observer,
  observerKind: "agent", result: "used", reason: "看过了", evidence: "看过了", createdAt: at(minute), conditionReview: { taskRevisionId: "rev", results: [{ number: 1, condition: line, result, seen }] } });
/** Handed over at minute 4. */
const detail = (observations: unknown[], more: Record<string, unknown> = {}) => ({
  task: { id: taskId, title: "结算页金额换行", state: "in_progress", owner: uuid(100), content: "金额换行了", currentRevisionId: "rev", version: 3 },
  revision: { id: "rev", content: "金额换行了", acceptance, createdAt: at(1), basisSetId: null, actorId: uuid(100), reason: "写下任务" }, basis: null,
  proposal: { consumer: tester, acceptanceMode: "independent_agent", completionBoundary: "used", acceptanceItems: items },
  deliveries: [delivery], observations, closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null,
  completion: { boundary: "used", met: true, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: tester, dueAt: at(50), where: "正式站" }, records: [] } }, ...more,
});
const member = (id: string, name: string, roleId: string, session: string, key: string) => ({ id, name, roleId, chat: { sessionKey: key }, sessionId: session, state: "idle", sessionIds: [session] });
const team = read({ members: [member("m1", "开发甲", uuid(100), sessionId, sessionKey), member("m2", "开发乙", tester, uuid(201), "owned:tester")] });

test("today and the Task's page say one thing of what could not be looked at once out, and both turn green when somebody has", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), why = "苹果手机上没看成，手边没有";
  const used = { id: uuid(900), taskId, deliveryId: uuid(302), actorId: tester, usedAt: at(7), where: "正式站", seen: "安卓上对", result: "good", createdAt: at(7) };
  const made = (observations: unknown[]) => read(detail(observations, { completion: { boundary: "used", met: true, handedOver: { handedOverAt: at(4) },
    liveUse: { plan: { by: tester, dueAt: at(50), where: "正式站" }, records: [used] } } }));
  const before = [looked(2, tester, "passed", "看到了"), looked(6, tester, "notChecked", why)];
  const goals = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: [{ id: taskId, title: "结算页金额换行", goalId: null,
    stageId: null, place: "used", since: at(7), waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null }] });
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: { "resource:goalMap": goals, [resource]: made(before), "resource:team": team } });

  await toToday(page);
  const shipped = page.getByRole("region", { name: "今天上线的" });
  await shipped.getByText(`没看成：${why}`, { exact: true }).waitFor({ timeout: 5_000 });
  await shipped.getByRole("img", { name: "有一条没看成" }).waitFor({ timeout: 5_000 });

  await shipped.getByRole("button").first().click();
  const left = page.getByRole("region", { name: "说明和验收" });
  const tab = left.getByRole("tab", { name: "验收 1 条没看成", exact: true });
  await tab.click();
  const table = left.getByRole("table", { name: "验收" }), row = table.getByRole("row").nth(1);
  await table.waitFor({ timeout: 5_000 });
  assert.equal(await row.locator('[role="cell"][data-mark]').getAttribute("data-mark"), "unseen");
  await row.getByRole("img", { name: "没看成" }).waitFor({ timeout: 5_000 });
  const under = () => row.locator('[role="cell"].col-span-full').allInnerTexts().then((all: string[]) => all.map(text => text.replace(/\s+/g, " ").trim()));
  assert.deepEqual(await under(), [`没看成 开发乙：${why}`, "上线前看到 开发乙：看到了"]);
  // The tab is in yellow as the line is; what no longer stands is in the grey of a column's head, not in green.
  const colour = (found: any): Promise<string> => found.evaluate((element: Element) => getComputedStyle(element).color);
  const yellow = await colour(row.getByText("没看成", { exact: true }));
  await tab.getByText("验收 1 条没看成", { exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await tab.locator("span[aria-hidden='true']").evaluate((element: Element) => getComputedStyle(element).backgroundColor), yellow, "a yellow dot, the words in the page's own colour");
  const grey = await colour(table.getByRole("columnheader").first());
  assert.equal(await colour(row.getByText("上线前看到", { exact: true })), grey);
  assert.notEqual(grey, yellow);
  await stood(page);
  await page.getByRole("tab", { name: "记录", exact: true }).click();
  const records = page.getByRole("list", { name: "记录" });
  await records.getByText("试过，有 1 条没看成", { exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await records.getByText("试过，通过", { exact: true }).count(), 1, "the one before the handover, which looked at everything");

  // What had not passed before it went out is not said to have been seen.
  await push(page, resource, made([looked(2, tester, "failed", "金额换行了"), looked(6, tester, "notChecked", why)]));
  await row.getByText("上线前没过", { exact: true }).waitFor({ timeout: 5_000 });
  assert.deepEqual(await under(), [`没看成 开发乙：${why}`, "上线前没过 开发乙：金额换行了"]);

  // Somebody has looked: both turn green.
  await push(page, resource, made([...before, looked(8, tester, "passed", "手机上看过了")]));
  await left.getByRole("tab", { name: "验收 过了", exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await row.locator('[role="cell"][data-mark]').getAttribute("data-mark"), "passed");
  assert.deepEqual(await under(), ["实际看到 开发乙：手机上看过了"]);
  await toToday(page);
  await shipped.getByRole("img", { name: "用过了" }).waitFor({ timeout: 5_000 });
  await shipped.getByText("安卓上对", { exact: true }).waitFor({ timeout: 5_000 });
});

test("not looked at before it went out and said nothing of since: yellow on 今天 though said to serve, and the tab does not read 过了", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), why = "要合了才看得到";
  const used = { id: uuid(900), taskId, deliveryId: uuid(302), actorId: tester, usedAt: at(7), where: "正式站", seen: "安卓上对", result: "good", createdAt: at(7) };
  const goals = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: [{ id: taskId, title: "结算页金额换行", goalId: null,
    stageId: null, place: "used", since: at(7), waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null }] });
  const made = read(detail([looked(2, tester, "notChecked", why)], { completion: { boundary: "used", met: true, handedOver: { handedOverAt: at(4) },
    liveUse: { plan: { by: tester, dueAt: at(50), where: "正式站" }, records: [used] } } }));
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: { "resource:goalMap": goals, [resource]: made, "resource:team": team } });
  await toToday(page);
  const shipped = page.getByRole("region", { name: "今天上线的" });
  await shipped.getByRole("img", { name: "有一条没看成" }).waitFor({ timeout: 5_000 });
  await shipped.getByText(`没看成：${why}`, { exact: true }).waitFor({ timeout: 5_000 });
  await shipped.getByRole("button").first().click();
  const left = page.getByRole("region", { name: "说明和验收" });
  await left.getByRole("tab", { name: "验收 1 条没看成", exact: true }).click();
  const row = left.getByRole("table", { name: "验收" }).getByRole("row").nth(1);
  await row.waitFor({ timeout: 5_000 });
  assert.deepEqual((await row.locator('[role="cell"].col-span-full').allInnerTexts()).map((text: string) => text.replace(/\s+/g, " ").trim()), [`没看成 开发乙：${why}`]);
});

test("the Task's page: what waits to be closed says what nobody could look at, and with no words of why makes none up", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const wordless = { ...looked(6, "owner", "notChecked", "x"), observerKind: "human", conditionReview: { taskRevisionId: "rev", results: [{ number: 1, condition: line, result: "notChecked" }] } };
  const waiting = read(detail([wordless], { proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: items } }));
  const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": read(waitingMap()), [resource]: waiting, "resource:team": team,
    "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, mayClose: true, identityKind: "human" }) } });
  await toToday(page);
  await page.getByRole("region", { name: "等你" }).getByText("结算页金额换行", { exact: true }).or(page.getByRole("region", { name: "等你" }).getByText("把导出改对", { exact: true })).first().click();
  const box = page.getByRole("region", { name: "等你收尾" });
  await box.getByRole("heading", { name: "1 条没看成，等你收尾" }).waitFor({ timeout: 5_000 });
  await box.getByRole("button", { name: "关掉这件任务" }).waitFor({ timeout: 5_000 });
  const left = page.getByRole("region", { name: "说明和验收" });
  await left.getByRole("tab", { name: "验收 1 条没看成", exact: true }).click();
  const row = left.getByRole("table", { name: "验收" }).getByRole("row").nth(1);
  await row.waitFor({ timeout: 5_000 });
  assert.equal((await row.locator('[role="cell"].col-span-full').innerText()).replace(/\s+/g, " ").trim(), "没看成 你");
  assert.equal(await row.getByRole("button").count(), 0, "there is no reason to press for");
});

test("the Task's page: the box that closes and the tab say one thing of what stands against it: a condition that did not pass, real use that did not serve", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), proposal = { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: items };
  const passed = looked(2, "owner", "passed", "看到了");
  // Passed as a whole, and one of its conditions did not.
  const failed = { ...looked(6, tester, "passed", "x"), conditionReview: { taskRevisionId: "rev", results: [{ number: 1, condition: line, result: "failed", reason: "金额换行了", seen: "金额换行了" }] } };
  const use = (minute: number, result: "good" | "bad") => ({ id: uuid(900 + minute), taskId, deliveryId: uuid(302), actorId: tester, usedAt: at(minute), where: "正式站", seen: "用了一次", result, createdAt: at(minute) });
  const made = (observations: unknown[], records: unknown[] = [], more: Record<string, unknown> = {}) => read(detail(observations, { proposal,
    completion: { boundary: "used", met: true, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: tester, dueAt: at(50), where: "正式站" }, records } }, ...more }));
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": read(waitingMap()), [resource]: made([passed, failed]), "resource:team": team,
    "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, mayClose: true, identityKind: "human" }) } });
  await toToday(page);
  await page.getByRole("region", { name: "等你" }).getByText("结算页金额换行", { exact: true }).or(page.getByRole("region", { name: "等你" }).getByText("把导出改对", { exact: true })).first().click();
  const box = page.getByRole("region", { name: "等你收尾" });
  const heading = (name: string) => box.getByRole("heading", { name, exact: true }).waitFor({ timeout: 5_000 });
  const tab = async (name: string) => {
    const found = page.getByRole("tab", { name, exact: true });
    await found.waitFor({ timeout: 5_000 });
    return found;
  };
  await heading("验收 1 条没过，等你收尾");
  await tab("验收 1 条没过");

  // Real use did not serve, as the service reads it then: no longer handed over. The goal map still has it waiting.
  const bad = use(7, "bad"), sent = { completion: { boundary: "used", met: false, handedOver: null, liveUse: { plan: { by: tester, dueAt: at(50), where: "正式站" }, records: [bad] } } };
  await push(page, resource, made([passed], [bad], sent));
  await heading("用了不对，等你收尾");

  // Opened once the map has it being done again: the tab says why it is back.
  const map = waitingMap(), placed = (place: string) => read({ ...map, tasks: [{ ...map.tasks[0]!, place, forYou: false }] });
  const again = await open(t, dist, { clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": placed("rework"), [resource]: made([passed], [bad], sent), "resource:team": team,
    // In 正在做 with nobody here to go to, the row opens the Task itself.
    "resource:openWork": read({ tasks: [{ id: taskId, title: "结算页金额换行", owner: uuid(999), state: "in_progress" }], more: false }),
    "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, mayClose: true, identityKind: "human" }) } });
  await toToday(again.page);
  await again.page.getByRole("region", { name: "正在做" }).getByText("结算页金额换行", { exact: true }).click();
  const back = again.page.getByRole("tab", { name: "验收 用了不对", exact: true });
  await back.waitFor({ timeout: 5_000 });
  assert.equal(await back.locator(".bg-destructive").count(), 1);

  // Handed in anew: what was said of using the one before is not said of this one.
  await push(again.page, resource, made([passed], [bad], { ...sent, deliveries: [delivery, { ...delivery, id: uuid(303), createdAt: at(12) }] }));
  await push(again.page, "resource:goalMap", placed("doing"));
  await again.page.getByRole("tab", { name: "验收 0/1", exact: true }).waitFor({ timeout: 5_000 });
});

test("one that could not be looked at comes just as the person presses 关掉: nothing is sent, and the box says so", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const made = (observations: unknown[]) => read(detail(observations, { proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: items } }));
  // Their own word that it passed is what leaves closing to them.
  const passed = looked(2, "owner", "passed", "看到了");
  const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": read(waitingMap()), [resource]: made([passed]), "resource:team": team, [`resource:taskAssignment:${taskId}`]: read({ assignment: null }),
    "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, mayClose: true, identityKind: "human" }) } });
  await toToday(page);
  await page.getByRole("region", { name: "等你" }).getByText("结算页金额换行", { exact: true }).or(page.getByRole("region", { name: "等你" }).getByText("把导出改对", { exact: true })).first().click();
  const box = page.getByRole("region", { name: "等你收尾" });
  await box.getByRole("heading", { name: "验收过了，等你收尾" }).waitFor({ timeout: 5_000 });
  await stood(page);
  // Pressed while the Task is read again; what comes back holds one more record.
  await push(page, resource, { ...made([passed]), freshness: "checking" });
  await stood(page);
  await box.getByRole("button", { name: "关掉这件任务" }).click();
  await box.getByRole("status", { name: "正在核对最新的" }).waitFor({ timeout: 5_000 });
  await push(page, resource, made([passed, looked(6, tester, "notChecked", "手边没有苹果手机")]));
  await box.getByText("没发：这份交付刚有人交过验收或意见").waitFor({ timeout: 5_000 });
  assert.deepEqual(await sent("command.run"), []);
  await box.getByRole("heading", { name: "1 条没看成，等你收尾" }).waitFor({ timeout: 5_000 });
  await page.getByRole("tab", { name: "验收 1 条没看成", exact: true }).waitFor({ timeout: 5_000 });
});
