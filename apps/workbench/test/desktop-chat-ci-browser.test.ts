// The desktop client's chat and question cards, clicked in a real browser: a stopped agent, words sent, what could not be read. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { modulePath, skip, uuid, sessionId, sessionKey, taskId, at, read, step, words, turn, chatOf, type Scene, stood, open, pages, gate, stopped, failedChat, push, decided, request, toToday, now, pass, openWork } from "./desktop-pages-harness";

// Today with one stopped agent, and a Task under way that is its.
const stoppedDay = (recovery: unknown, tasks = [{ id: taskId, title: "把导出改对", owner: uuid(100), state: "in_progress" }]) => ({
  chat: failedChat(), recovery, resources: {
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] }] }),
    "resource:openWork": openWork(tasks),
    "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
  }, clock: "2026-01-01T09:00:00Z" });

/** Yellow is for the sign before the words: the words of the line and the dashed frame above them are not. */
const yellowSignOnly = (page: any, line: string, said: string) => page.waitForFunction(([line, said]: string[]) => {
  const status = [...document.querySelectorAll("[role=status]")].find(item => item.textContent?.includes(line!));
  const frame = [...document.querySelectorAll("div")].find(item => item.textContent === said && getComputedStyle(item).borderTopStyle === "dashed");
  if (!status?.querySelector("svg") || !frame) return false;
  const probe = document.body.appendChild(document.createElement("i"));
  const [grey, rule] = ["--text-secondary", "--border-strong"].map(token => { probe.style.color = `var(${token})`; return getComputedStyle(probe).color; });
  probe.remove();
  return getComputedStyle(status.querySelector("svg")!).color === grey && getComputedStyle(status.querySelector("span")!).color === grey && getComputedStyle(frame).borderTopColor === rule;
}, [line, said], { timeout: 3_000 });

test("the desktop pages: a stopped agent is released, and go on is said once", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();


  await t.test("no release is offered without the service's word that it would do something", async t => {
    for (const recovery of [stopped(false), { gate: gate("blocked"), hold: null }]) {
      const { page } = await open(t, dist, { chat: failedChat(), recovery });
      const card = page.getByRole("region", { name: "这一轮停了" });
      await card.getByRole("heading", { name: "连不上模型" }).waitFor({ timeout: 5_000 });
      // The service says 会话; this page does not.
      if (recovery.hold) await card.getByText("它停住了。").waitFor({ timeout: 5_000 });
      assert.equal(await page.getByRole("button", { name: "接着做", exact: true }).count(), 0);
    }
  });

  await t.test("a row that cannot be read is said beside what is wrong with the disk, until the person says they know", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    const app = { spaces: [{ id: "a".repeat(32), origin: "http://127.0.0.1", projectId: uuid(1), projectTitle: "示例项目", actorId: "owner" }], currentId: "a".repeat(32), waiting: {}, notice: null };
    await push(page, "app", { ...app, storage: { code: "STORAGE_FULL", message: "磁盘满了。" }, unreadable: { code: "STORAGE_UNREAD", message: "有一条读不出来。" } });
    await page.getByRole("alert").filter({ hasText: "磁盘满了。" }).waitFor({ timeout: 5_000 });
    await page.getByRole("alert").filter({ hasText: "有一条读不出来。" }).getByRole("button", { name: "知道了" }).click();
    assert.equal((await sent("storage.acknowledge")).length, 1);
    await push(page, "app", { ...app, storage: null });
    await page.getByText("有一条读不出来。").waitFor({ state: "detached", timeout: 5_000 });
    // Not written yet: it stands there with nothing to wave it away.
    await push(page, "app", { ...app, storage: null, unreadable: { code: "STORAGE_UNWRITTEN", message: "一条没能写回。" } });
    await page.getByRole("alert").filter({ hasText: "一条没能写回。" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "知道了" }).count(), 0);
  });

  await t.test("what was left before its answer is cleared once it is known to have gone through, and only then", async t => {
    const gone = `task-out:${taskId}:${uuid(301)}:opinion`, still = `task-out:${taskId}:${uuid(302)}:opinion`;
    const done = `task-done:${taskId}:${uuid(301)}:opinion`;
    const kept = (operationId: string) => JSON.stringify({ operationId, said: ["要第二版"] });
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]),
      drafts: { [gone]: kept(uuid(501)), [still]: kept(uuid(502)) }, standings: { [uuid(501)]: { state: "applied" } } });
    await page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key === key && input.text === ""), gone, { timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.deepEqual([...new Set((await sent("operation.look")).map(asked => asked.operationId))].sort(), [uuid(501), uuid(502)]);
    // The one that went through is remembered as taken, until a reading has it; of the other nothing is written.
    const written = async () => (await sent("draft.write")).filter(item => item.key.startsWith("task-")).map(item => [item.key, item.text]);
    assert.deepEqual(await written(), [[done, kept(uuid(501))], [gone, ""]]);
    // No page is on this Task: it is read here all the same, and the record goes once the reading has what was said.
    const resource = `resource:task:${taskId}`;
    await page.waitForFunction((key: string) => (window as any).subscribed.includes(key), resource, { timeout: 5_000 });
    await push(page, resource, read({ task: { id: taskId, state: "in_progress" }, revision: { id: "rev" },
      observations: [{ id: uuid(700), deliveryId: uuid(301), observer: "owner" }] }));
    await page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key === key && input.text === ""), done, { timeout: 5_000 });
  });

  await t.test("a release nobody confirmed still says go on, once the stop is seen to be gone", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await page.getByRole("button", { name: "接着做", exact: true }).click();
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    await page.evaluate((snapshot: unknown) => (window as any).push("resource:recovery:00000000-0000-4000-8000-000000000200", snapshot), read({ gate: gate("open"), hold: null }));
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["接着刚才停下的地方做完。"]);
  });

  const recoveryKey = `resource:recovery:${sessionId}`;
  const release = async (page: any) => { await page.getByRole("button", { name: "接着做", exact: true }).waitFor(); await stood(page); await page.getByRole("button", { name: "接着做", exact: true }).click(); };

  await t.test("a second press that goes through after an unanswered one says go on once", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    // Still being asked about: the sentence stays, and the card does not change its height under the press.
    await push(page, "operations", [{ operationId: "lost-1", type: "runtime.session.recovery.resume", createdAt: at(1), state: "unconfirmed", error: null }]);
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await page.evaluate("window.lost = false");
    await release(page);
    await page.getByText("可以接着做了").waitFor({ timeout: 5_000 });
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.waitForTimeout(500);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["接着刚才停下的地方做完。"]);
  });

  await t.test("a release whose answer comes after the stop is gone says go on right then, once", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.slow = true");
    await release(page);
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    // With the stop gone the buttons of the failed Turn's card only say something: they can be pressed again.
    await page.getByRole("button", { name: "换一种办法", disabled: false }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0, "not before the release has been answered");
    await page.evaluate(`window.answerCommand({ status: "unconfirmed", operationId: "lost-1" })`);
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 2_000 });
    await push(page, recoveryKey, { ...read({ gate: gate("open"), hold: null }), readAt: at(58) });
    await page.waitForTimeout(300);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["接着刚才停下的地方做完。"]);
  });

  await t.test("saying go on by the card while a release is still unanswered is not said again", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.slow = true");
    await release(page);
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.getByRole("button", { name: "换一种办法", disabled: false }).waitFor({ timeout: 5_000 });
    await release(page);
    await page.evaluate(`window.answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() })`);
    await page.waitForTimeout(500);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["接着刚才停下的地方做完。"]);
  });

  await t.test("a release the service never heard of: checking is no longer said, and a later release by somebody else says nothing", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await push(page, "operations", [{ operationId: "lost-1", type: "runtime.session.recovery.resume", createdAt: at(1), state: "unconfirmed", error: null }]);
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await push(page, "operations", []);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ state: "detached", timeout: 5_000 });
    // The reading it asks for a moment later is the one that counts.
    const before = (await sent("resource.refresh")).length;
    await page.waitForFunction((n: number) => (window as any).sent.filter(([name]: [string]) => name === "resource.refresh").length > n, before, { timeout: 8_000 });
    await push(page, recoveryKey, { ...read(stopped(true)), readAt: at(58) });
    await push(page, recoveryKey, { ...read({ gate: gate("open"), hold: null }), readAt: at(57) });
    await page.waitForTimeout(500);
    assert.equal((await sent("chat.send")).length, 0);
  });

  await t.test("a release later found to be refused says why and says nothing to the agent", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await push(page, "operations", [{ operationId: "lost-1", type: "runtime.session.recovery.resume", createdAt: at(1), state: "unconfirmed", error: null }]);
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await push(page, "operations", [{ operationId: "lost-1", type: "runtime.session.recovery.resume", createdAt: at(1), state: "refused", error: { code: "SESSION_BUSY", message: "busy" } }]);
    await page.getByText("还有没结束的运行，现在放不了。").first().waitFor({ timeout: 5_000 });
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.waitForTimeout(500);
    assert.equal((await sent("chat.send")).length, 0);
  });

  await t.test("a release not sent for want of a connection stops saying so once it is back", async t => {
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await push(page, "link", { state: "offline" });
    await page.evaluate("window.refuse = { code: 'OFFLINE', message: '现在连不上服务，没有发送。' }");
    await release(page);
    await page.getByText("没能让它接着做：现在连不上服务，没有发送。").first().waitFor({ timeout: 5_000 });
    await push(page, "link", { state: "online", chat: true });
    await page.getByText("没能让它接着做：现在连不上服务，没有发送。").first().waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("once go on was said for the person, the card says released and offers no second go", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.getByText("可以接着做了").waitFor({ timeout: 3_000 });
    for (const name of ["接着做", "换一种办法"]) assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0, name);
    assert.equal((await sent("chat.send")).length, 1);
  });

  await t.test("doing it another way while a release is unanswered takes the place of go on", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.slow = true");
    await release(page);
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.getByRole("button", { name: "换一种办法", disabled: false }).waitFor({ timeout: 5_000 }); await stood(page);
    await page.getByRole("button", { name: "换一种办法" }).click();
    await page.evaluate(`window.answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() })`);
    await page.waitForTimeout(500);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["换一种办法做，先用一句话说打算怎么做。"]);
  });

  await t.test("another way pressed after a go on that nobody confirmed: what was pressed last is said, once", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    // Still being asked about: the sentence stays, and the card does not change its height under the press.
    await push(page, "operations", [{ operationId: "lost-1", type: "runtime.session.recovery.resume", createdAt: at(1), state: "unconfirmed", error: null }]);
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await stood(page); await page.getByRole("button", { name: "换一种办法" }).click();
    await page.waitForFunction(() => (window as any).sent.filter(([name]: [string]) => name === "command.run").length === 2, undefined, { timeout: 3_000 });
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.getByText("可以接着做了").waitFor({ timeout: 3_000 }); await page.waitForTimeout(300);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["换一种办法做，先用一句话说打算怎么做。"]);
  });

  await t.test("ten minutes after the press nothing is said for the person any more: it is left to them", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), clock: "2026-01-01T09:00:00Z" });
    await page.evaluate("window.lost = true");
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await page.clock.fastForward("11:00");
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 5_000 });
    await page.clock.fastForward("00:05");
    assert.equal((await sent("chat.send")).length, 0);
  });

  await t.test("releasing a stopped Session releases that stop, then says go on; what is half written stays", async t => {
    const failure = { category: "connection_lost", summary: "lost", message: "stream disconnected" };
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "failed", failure })], { session: "blocked" }),
      recovery: stopped(true) });
    const box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await box.fill("打了一半的话");
    await page.getByRole("button", { name: "接着做", exact: true }).click();
    await page.getByText("可以接着做了").waitFor();
    const [command] = await sent("command.run"), [said] = await sent("chat.send");
    assert.deepEqual([command.command.type, command.command.expectedVersion, command.command.expectedCauseId], ["runtime.session.recovery.resume", 3, uuid(9)]);
    assert.equal(said.content, "接着刚才停下的地方做完。");
    assert.notEqual(said.fromBox, true);
    assert.equal(await box.inputValue(), "打了一半的话");
  });
});

test("the desktop pages: question cards, words sent, and today's stopped agents", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("what is typed on an agent's page without a click goes into the box, all of it, and chooses nothing", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下"), step(1)], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const box = page.getByRole("textbox", { name: "给开发甲发消息" }), here = () => box.evaluate((element: Element) => element === document.activeElement);
    await page.getByRole("region", { name: "需要你选择" }).waitFor();
    assert.equal(await here(), true, "the box has the focus from the start");
    await page.keyboard.type("2点前给我");
    assert.equal(await box.inputValue(), "2点前给我");
    // A press on what takes no typing gives the focus back, so an input method is composing there when the first key comes.
    for (const at of [page.getByText("看一下"), page.getByRole("button", { name: /跑了/ }), page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ })]) {
      await at.click();
      await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA", undefined, { timeout: 2_000 });
    }
    // And a key that still arrives elsewhere is not lost.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.type("3好");
    assert.equal(await box.inputValue(), "2点前给我3好");
    assert.equal((await sent("command.run")).length, 0);
    await page.getByText("看一下").dblclick();
    await page.waitForTimeout(100);
    assert.notEqual(await page.evaluate(() => window.getSelection()!.toString()), "", "what is selected to be copied stays selected");
  });

  await t.test("a number key chooses only while a question's card has the focus, on its agent's page and on today's", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.waitFor();
    await page.keyboard.press("1");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("2");
    assert.equal((await sent("command.run")).length, 0, "outside the card a number does nothing");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 3_000 });
    assert.equal((await sent("command.run"))[0].command.answer, "页头右侧");
  });

  await t.test("a request with options takes a press or a number in its card, and nothing typed into a box", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await card.waitFor();
    assert.equal(await card.getByRole("textbox").count(), 0, "no answer of one's own where the service takes only the options");
    await box.focus();
    await page.keyboard.press("1");
    await box.fill("");
    await page.keyboard.press("2");
    assert.equal((await sent("command.run")).length, 0, "a number typed into the box chooses nothing");

    await card.getByRole("button", { name: "都不合适，跟它说一句" }).click();
    await card.getByRole("textbox").fill("放到侧栏里");
    await page.keyboard.press("1");
    await page.evaluate("window.hold = true");
    await stood(page);
    await card.getByRole("button", { name: "发给它" }).click();
    await card.getByText("正在发").waitFor();
    assert.equal(await card.getByText("说给它了").count(), 0, "not said before the service has answered");
    await page.evaluate(() => { const window_ = window as any; window_.standing = { state: "refused", error: { code: "SESSION_CLOSED", message: "这个会话已经关了" } }; window_.answer({}); });
    await card.getByText("没发出去：它的对话已经关闭，不能再收消息。").waitFor();
    assert.equal(await card.getByRole("textbox").inputValue(), "放到侧栏里1", "the words are still there");
    await stood(page);
    await card.getByRole("button", { name: "发给它" }).click();
    await page.evaluate(() => { const window_ = window as any; window_.standing = { state: "applied" }; window_.answer({}); });
    await card.getByText("说给它了").waitFor();
    const [said] = await sent("chat.send");
    assert.deepEqual([said.target, said.content, typeof said.operationId], [{ sessionKey }, "关于“搜索框放哪里”：放到侧栏里1", "string"]);
    assert.equal((await sent("command.run")).length, 0, "the request stays open");

    await card.getByText("搜索框放哪里").click();
    await card.evaluate((element: HTMLElement) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "2", isComposing: true, bubbles: true })));
    assert.equal((await sent("command.run")).length, 0, "a word being chosen is not a number key");
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"));
    const [command] = await sent("command.run");
    assert.deepEqual([command.command.type, command.command.answer], ["decision.request.answer", "页头右侧"]);
  });

  await t.test("an answer nobody can confirm does not leave the card stuck once the question of it is settled", async t => {
    const { page, sent } = await open(t, dist, { clock: now(), chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), first = card.getByRole("button", { name: /页面顶部/ });
    await page.evaluate("window.lost = true");
    await first.click();
    await card.getByText("还没确认收到，正在核对。").waitFor();
    await page.evaluate(() => (window as any).push("operations", [{ operationId: "lost-1", type: "decision.request.answer", createdAt: "", state: "unconfirmed" }]));
    assert.equal(await first.isDisabled(), true, "still being asked about");
    await page.evaluate(() => (window as any).push("operations", []));
    // Not at once: the card that goes away by itself is given its time.
    await pass(page, 3000);
    assert.equal(await first.isDisabled(), true);
    await card.getByText("还没确认收到，可以再选一次。").waitFor({ timeout: 6_000 });
    assert.equal(await first.isDisabled(), false);
    await page.evaluate("window.lost = false");
    await first.click();
    assert.equal((await sent("command.run")).length, 2);
  });

  await t.test("pressed in the conversation, the card folds at once into one line, and opens again if nothing was taken", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["放进 `docs/`", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), first = card.getByRole("button", { name: /放进/ });
    await card.waitFor();
    await page.evaluate("window.slow = true");
    await first.click();
    await card.getByRole("status").filter({ hasText: "正在送出" }).filter({ hasText: "放进 docs/" }).waitFor({ timeout: 3_000 });
    // Said as code is said everywhere, not with its marks.
    assert.equal(await card.getByText("`").count(), 0);
    assert.equal(await card.getByRole("button").count(), 0);
    await page.waitForFunction(() => document.querySelector('[aria-label="需要你选择"]')!.getBoundingClientRect().height < 48, undefined, { timeout: 3_000 });
    await page.evaluate(() => (window as any).answerCommand({ status: "rejected", operationId: crypto.randomUUID(), error: { code: "VERSION_CONFLICT", message: "decision request changed" }, currentVersion: null }));
    await first.waitFor({ timeout: 3_000 });
  });

  await t.test("what the service wrote at a button is one line, opening to what it lists and all of it", async t => {
    const asked = ["这个 PR 有检查没过，请你去修：", ...Array.from({ length: 7 }, (_, n) => `${n + 1}. unit-shard (${n + 1})（没过）`), "", "下面是日志里的字。", "> error: a line of the log", "",
      "推上去以后检查会自己再跑（第 2 遍，最多三遍）。"].join("\n");
    // Not pressed for: the service went round by itself, and announces the last look.
    const again = "另一个 AI 审了这次的改动，下面这几处请你改：\n1. `a.ts:1` 漏了空的情况（它试过：传空的会崩）\n\n改完停下就行，会自动再审一遍（第 3 遍，最多三遍）。";
    const { page } = await open(t, dist, { chat: chatOf([words("q", asked), words("r", again)], [turn()]) });
    const line = page.locator("summary").filter({ hasText: "你让它修 7 项检查" });
    await line.waitFor({ timeout: 5_000 });
    await page.locator("summary").filter({ hasText: "第 2 遍，让它改 1 处" }).waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("a line of the log").isVisible(), false);
    await line.click();
    await page.getByText("a line of the log").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByRole("listitem").filter({ hasText: "unit-shard" }).count(), 7);
    await line.click();
    assert.equal(await page.getByText("a line of the log").isVisible(), false);
    // It is nobody's sentence, to be asked about.
    await line.hover();
    await page.waitForTimeout(600);
    assert.equal(await page.getByRole("button", { name: "问这句" }).count(), 0);
    // Still waiting at the seat, it is the same one line, with why it waits and its 撤回.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([], [], { outgoing: [{ operationId: uuid(960), messageId: uuid(960), content: asked, createdAt: at(30), state: "waiting", held: true,
      error: { code: "SEAT_HELD", message: "会话停住了" } }] })) });
    await page.getByRole("button", { name: "撤回" }).waitFor({ timeout: 5_000 });
    assert.equal(await line.count(), 1);
    assert.equal(await page.getByText("a line of the log").isVisible(), false);
  });

  await t.test("an answer later found to be refused opens the card again and says why, once", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), first = card.getByRole("button", { name: /页面顶部/ });
    await page.evaluate("window.lost = true");
    await first.click();
    await card.getByText("还没确认收到，正在核对。").waitFor();
    await push(page, "operations", [{ operationId: "lost-1", type: "decision.request.answer", createdAt: at(1), state: "refused", error: { code: "VERSION_CONFLICT", message: "decision request changed" } }]);
    await card.getByText("情况刚变了，看一眼再试").waitFor({ timeout: 3_000 });
    assert.equal(await first.isDisabled(), false);
    assert.deepEqual((await sent("operation.dismiss")).map(item => item.operationId), ["lost-1"]);
  });

  await t.test("an operation found refused later is said below the page in Chinese, not in the service's English", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    await push(page, "operations", [{ operationId: "x", type: "session.message.cancel", createdAt: at(1), state: "refused", error: { code: "VERSION_CONFLICT", message: "session message changed" } }]);
    const line = page.getByRole("alert").filter({ hasText: "撤回消息没有成功" });
    await line.waitFor({ timeout: 5_000 });
    assert.match(await line.innerText(), /没有成功：情况刚变了，看一眼再试/);
    assert.doesNotMatch(await line.innerText(), /session message changed/);
  });

  await t.test("today: a stopped agent the person can set going waits for them, at the top, and in the sidebar's number", async t => {
    const { page, sent } = await open(t, dist, stoppedDay(stopped(true)));
    await toToday(page);
    const waiting = page.getByRole("region", { name: "等你" }), card = waiting.getByRole("region", { name: "开发甲停住了" });
    await card.waitFor({ timeout: 3_000 });
    await card.getByRole("heading", { name: "开发甲 停住了：连不上模型" }).waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("没有等你的事").count(), 0);
    assert.match(await page.getByRole("navigation", { name: "入口" }).innerText(), /今天\s*1/);
    // The name opens its chat.
    await card.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 3_000 });
    await stood(page);
    await card.getByRole("button", { name: "开发甲" }).click();
    await page.getByRole("textbox", { name: "给开发甲发消息" }).waitFor({ timeout: 3_000 });
    await toToday(page);
    await card.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 3_000 });
    await stood(page);
    await card.getByRole("button", { name: "接着做", exact: true }).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 3_000 });
    assert.equal((await sent("command.run"))[0].command.type, "runtime.session.recovery.resume");
    assert.equal((await sent("chat.send"))[0].content, "接着刚才停下的地方做完。");
  });

  await t.test("today: a stop nobody here can end, or whose reason is not read, draws no tick and says how many are stopped", async t => {
    // A record that names no kind of failure, and a chat whose last turn says nothing of why.
    const untold = { ...gate("blocked"), failureCategory: null };
    const silent = chatOf([words("q", "看一下")], [turn()], { session: "blocked" });
    for (const [recovery, said, chat] of [
      [{ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "模型服务一时没有容量，会话暂停着，会自动恢复。", canRelease: false } }, "模型服务一时没有容量，它暂停着，会自动恢复。"],
      [{ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了，要放行。", canRelease: null } }, "服务版本旧，这里没法接着做，请先升级服务"],
      // What can be done is not read; the record still names what stopped it.
      [{ gate: gate("blocked"), hold: null, unread: true }, "连不上模型"],
      // The record names nothing, the chat does: the same words as at the head of the chat. Where neither does, the reason is not read.
      [{ gate: untold, hold: null, unread: true }, "连不上模型"],
      [{ gate: untold, hold: null, unread: true }, "没读到原因", silent],
    ] as const) {
      const { page } = await open(t, dist, { ...stoppedDay(recovery), ...chat && { chat } });
      await toToday(page);
      await page.getByText("1 个停住了").waitFor({ timeout: 3_000 });
      // Stopped is red on the bar at the top too, not the yellow of what may be going in circles.
      assert.equal(await page.getByRole("status").filter({ hasText: "1 个停住了" }).locator("span[aria-hidden]").first().evaluate((element: Element) => getComputedStyle(element).color),
        await page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--danger)"; document.body.append(probe); const seen = getComputedStyle(probe).color; probe.remove(); return seen; }));
      await page.getByText(said).waitFor({ timeout: 3_000 });
      assert.equal(await page.getByText("没有等你的事").count(), 0);
      assert.equal(await page.getByRole("button", { name: "接着做", exact: true }).count(), 0);
      assert.doesNotMatch(await page.getByRole("navigation", { name: "入口" }).innerText(), /[0-9]/);
    }
  });

  await t.test("today: 在做 is the number of that pile, one that stands stopped among them, as on 目标与任务", async t => {
    const other = { id: uuid(301), title: "补一条验收", owner: uuid(101), state: "in_progress" };
    const { page } = await open(t, dist, stoppedDay({ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: false } },
      [{ id: taskId, title: "把导出改对", owner: uuid(100), state: "in_progress" }, other]));
    await toToday(page);
    const doing = page.getByRole("region", { name: "正在做" });
    await doing.getByText("把导出改对").waitFor({ timeout: 3_000 });
    assert.match(await doing.getByRole("listitem").filter({ hasText: "把导出改对" }).innerText(), /开发甲 · 停住了/);
    assert.match(await doing.getByRole("heading").innerText(), /正在做\s*2 件/);
    assert.match(await page.getByText("1 个停住了").locator("..").innerText(), /在做\s*2/);
  });

  // Theirs to go on with and they stand still: that comes before 返工, which the Task's own page and 目标与任务 go on saying.
  await t.test("today: one that was sent back reads 停住了 once who does it has stopped", async t => {
    const day = stoppedDay({ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: false } });
    const map = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: [{ id: taskId, title: "把导出改对", goalId: null,
      stageId: null, place: "rework", since: at(7), waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null }] });
    const { page } = await open(t, dist, { ...day, resources: { ...day.resources, "resource:goalMap": map } });
    await toToday(page);
    const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "把导出改对" });
    await row.getByText("停住了").waitFor({ timeout: 3_000 });
    assert.match(await row.innerText(), /开发甲 · 停住了/);
    assert.doesNotMatch(await row.innerText(), /返工/);
    // And they are listed as stopped.
    await page.getByText("1 个停住了").waitFor({ timeout: 3_000 });
  });

  await t.test("today and 目标与任务: one that was sent back reads 返工 while it is made again too, though the map has it under way", async t => {
    const map = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: [{ id: taskId, title: "把导出改对", goalId: null,
      stageId: null, place: "doing", working: true, since: at(7), waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null }] });
    // Its row in the list of open work says it was sent back and not handed over again.
    const row = { id: taskId, title: "把导出改对", owner: uuid(100), state: "in_progress", at: { step: "做", waits: "work", since: at(7), by: sessionId, from: null, back: true } };
    const day = stoppedDay({ gate: gate("open"), hold: null }, [row]);
    // 正在做 says where it stands once the Task itself has been read.
    const detail = read({ task: { id: taskId, title: "把导出改对", owner: uuid(100), state: "in_progress" }, revision: { id: "r1", acceptance: "", createdAt: at(1) }, proposal: null,
      deliveries: [], observations: [], closures: [], personalHandoff: null });
    const { page } = await open(t, dist, { ...day, chat: chatOf([], []), resources: { ...day.resources, "resource:goalMap": map, [`resource:task:${taskId}`]: detail,
      "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "working", sessionIds: [sessionId] }] }) } });
    await toToday(page);
    const doing = page.getByRole("region", { name: "正在做" }).getByRole("listitem").filter({ hasText: "把导出改对" });
    await doing.getByText("返工").waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await doing.innerText(), /在做/);
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
    const list = page.getByRole("button", { name: "列表", exact: true });
    await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
    if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
    await page.locator("main li button").filter({ hasText: "把导出改对" }).first().getByText("返工").waitFor({ timeout: 3_000 });
  });

  await t.test("today: a map read before what was handed over again does not call the Task 返工", async t => {
    const day = stoppedDay({ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: false } });
    const map = read({ asOf: at(10), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: [{ id: taskId, title: "把导出改对", goalId: null,
      stageId: null, place: "rework", since: at(7), waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null }] });
    // Handed over again after the map was read.
    const detail = read({ task: { id: taskId, title: "把导出改对", owner: uuid(100), state: "in_progress" }, revision: { id: "r1", acceptance: "", createdAt: at(1) }, proposal: null,
      deliveries: [{ id: uuid(700), createdAt: at(30), summary: "改好了", technicalResult: "passed" }], observations: [], closures: [], personalHandoff: null });
    const { page } = await open(t, dist, { ...day, resources: { ...day.resources, "resource:goalMap": map, [`resource:task:${taskId}`]: detail } });
    await toToday(page);
    const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "把导出改对" });
    await row.getByText("停住了").waitFor({ timeout: 3_000 });
    await page.waitForFunction((key: string) => (window as any).subscribed.includes(key), `resource:task:${taskId}`, { timeout: 3_000 });
    await page.waitForTimeout(200);
    assert.doesNotMatch(await row.innerText(), /返工/);
  });

  await t.test("what a release takes up again is what the stopped Turn began with, not the last thing put into it", async t => {
    const chat = chatOf([words("q", "把导出跑过"), step(1), words("q2", "顺便看下日志"), step(2)],
      [turn({ state: "failed", failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });
    const { page } = await open(t, dist, { chat, recovery: stopped(true) });
    // Said once, when the one button is pointed at; the card says only why it stopped.
    await page.getByTitle("点了以后让它接着做「把导出跑过」。").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByRole("button", { name: "接着做", exact: true }).count(), 1);
    assert.doesNotMatch(await page.getByRole("region", { name: "这一轮停了" }).innerText(), /点了以后/);
  });

  await t.test("what stopped was a Task's run: the Task is what is taken up again, by its name once that is read", async t => {
    const origin = { kind: "run", id: uuid(90), taskId: uuid(300), taskRevisionId: null, initiatingActorId: "owner" };
    const chat = chatOf([{ ...words("q", "项目派发任务"), origin }, step(1)], [turn({ state: "failed", origin, failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });
    const { page } = await open(t, dist, { chat, recovery: stopped(true) });
    const button = page.getByRole("button", { name: "接着做", exact: true });
    await button.and(page.getByTitle("点了以后让它接着做刚才停下的那件。")).waitFor({ timeout: 3_000 });
    await push(page, `resource:task:${uuid(300)}`, read({ task: { id: uuid(300), title: "登录页移动端修复" } }));
    await button.and(page.getByTitle("点了以后让它接着做「登录页移动端修复」。")).waitFor({ timeout: 3_000 });
  });

  await t.test("what stopped was at a Task by the service's own note: only the Task's name is said, not the note with its number", async t => {
    const note = `任务「订单导出加备注列」（${uuid(300)}）派给你了，派的人：owner。`, origin = { kind: "message", id: uuid(91), taskId: uuid(300), taskRevisionId: null, initiatingActorId: "owner" };
    const chat = chatOf([{ ...words("q", note), origin }, step(1)], [turn({ state: "failed", failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });
    const { page } = await open(t, dist, { ...stoppedDay({ ...stopped(true), causeTaskId: uuid(300) }), chat });
    const button = page.getByRole("button", { name: "接着做", exact: true });
    await button.and(page.getByTitle("点了以后让它接着做刚才停下的那件。")).waitFor({ timeout: 3_000 });
    await push(page, `resource:task:${uuid(300)}`, read({ task: { id: uuid(300), title: "订单导出加备注列：按门店分开导出时也带上", owner: uuid(100), state: "in_progress" },
      revision: { id: "r1", acceptance: "", createdAt: at(1) }, proposal: null, deliveries: [], observations: [], closures: [], personalHandoff: null }));
    // Whole: a name is not cut where the note was.
    await button.and(page.getByTitle("点了以后让它接着做「订单导出加备注列：按门店分开导出时也带上」。")).waitFor({ timeout: 3_000 });
    await toToday(page);
    await page.getByRole("region", { name: "等你" }).getByText("点了以后让它接着做「订单导出加备注列：按门店分开导出时也带上」。", { exact: true }).waitFor({ timeout: 3_000 });
  });

  await t.test("a step that did not come off is said in the folded line in the colour of the words beside it: the Turn went on and was done", async t => {
    const looked = { ...step(1), preview: "cat notes/plan.md", state: "failed", exitCode: 1 };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "把导出跑过"), looked, step(2)], [turn()]) });
    const folded = page.getByRole("button", { name: /1 步没成/ });
    await folded.waitFor({ timeout: 5_000 });
    const [quiet, ...colors] = await folded.locator("span").evaluateAll((spans: Element[]) => {
      const probe = document.body.appendChild(document.createElement("i")); probe.style.color = "var(--text-muted)";
      const wanted = getComputedStyle(probe).color; probe.remove();
      return [wanted, ...spans.map(span => getComputedStyle(span).color)];
    });
    assert.deepEqual(colors, [quiet, quiet]);
    if (process.env.EVOLOOP_WORDS_SHOTS) { await stood(page); await page.screenshot({ path: `${process.env.EVOLOOP_WORDS_SHOTS}/steps.png` }); }
  });

  await t.test("words withdrawn while the agent is stopped leave a line, as they do while it is busy", async t => {
    const messageId = uuid(70);
    const held = chatOf([words("q", "看一下")], [turn()], { outgoing: [{ operationId: messageId, messageId, content: "停住后要撤回的", createdAt: at(30), state: "waiting", held: true, error: { code: "SEAT_HELD", message: "会话停住了，要放行。" } }] });
    const { page, sent } = await open(t, dist, { chat: held, resources: {
      "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { seatId: uuid(5) }, sessionId, state: "idle", sessionIds: [sessionId] }] }) } });
    // Nothing on this page sets it going, so none is asked for.
    await page.getByText("排第 1：它停着").waitFor({ timeout: 3_000 });
    await page.getByRole("button", { name: "撤回" }).click();
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("q", "看一下")], [turn()])) });
    await page.getByText("已撤回").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("停住后要撤回的").count(), 1);
    assert.equal((await sent("chat.withdraw")).length, 1);
  });

  await t.test("answered first somewhere else: the slower side says so, and what was chosen there", async t => {
    for (const where of ["agent", "today"]) {
      const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
      if (where === "today") await toToday(page);
      await page.evaluate("window.refuse = { code: 'VERSION_CONFLICT', message: 'decision request changed' }");
      await page.getByRole("button", { name: /页头右侧/ }).click();
      await page.getByText("情况刚变了，看一眼再试").waitFor({ timeout: 3_000 });
      await push(page, "resource:decisions", read({ items: [], observedAt: at(59), sessionQuestions: [], recentlyExpired: [],
        recentlyAnswered: [{ id: uuid(400), title: "搜索框放哪里", answer: "页面顶部", at: new Date().toISOString(), state: "answered", sessionId }] }));
      await page.getByText("已经定了：页面顶部").waitFor({ timeout: 3_000 });
      assert.equal(await page.getByText("已经定了").count(), 1);
    }
  });

  await t.test("today: the first reading of what waits failed: what was not read is said, not the service's words", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), resources: { "resource:decisions": { data: null, readAt: null, freshness: "failed", error: { code: "INTERNAL", message: "Internal Server Error" } } } });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    await page.getByText("没读到现在有没有等你的事").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("Internal Server Error").count(), 0);
  });

  await t.test("a service that does not say whether it can be released: the button takes no press and says to upgrade it", async t => {
    const { page } = await open(t, dist, { chat: failedChat(), recovery: { gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了，要放行。", canRelease: null } } });
    const card = page.getByRole("region", { name: "这一轮停了" });
    const button = card.getByRole("button", { name: "接着做", exact: true });
    await button.waitFor({ timeout: 3_000 });
    assert.equal(await button.getAttribute("aria-disabled"), "true");
    assert.equal(await button.getAttribute("title"), "服务版本旧，要先升级");
    assert.doesNotMatch(await page.locator("body").innerText(), /要你点|放行|会话/);
  });

  await t.test("the connection is back and the conversation not read again yet: what went on before the break is not said to go on, nor offered to be stopped", async t => {
    const running = chatOf([words("q", "看一下"), { ...step(1), state: "running", durationMs: null }], [turn({ state: "running", completedAt: null })], { session: "working" });
    const { page } = await open(t, dist, { chat: running });
    const stop = page.getByRole("button", { name: "停下", exact: true });
    await stop.waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "offline", since: at(1), heardAt: at(1), error: { code: "UNREACHABLE", message: "连不上服务。" } });
    await stop.waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "chat", { kind: "snapshot", snapshot: { ...read(running), freshness: "checking" } });
    await push(page, "link", { state: "online", chat: true });
    await page.waitForTimeout(150);
    assert.equal(await stop.count(), 0);
    assert.doesNotMatch(await page.getByRole("main").innerText(), /正在运行|在做/);
    // Read again, and it is still at it.
    await push(page, "chat", { kind: "snapshot", snapshot: read(running) });
    await stop.waitFor({ timeout: 3_000 });
  });

  await t.test("turned back for want of a connection: said until there is one, and nothing goes by itself; turned back for another reason: it stays", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    const box = page.getByRole("textbox", { name: "给开发甲发消息" }), cut = "现在连不上服务，没有发送，草稿还在。", other = "这个会话现在接不了。";
    const refused = (error: object) => page.evaluate((why: object) => { (window as any).fails = { "chat.send": why }; }, error);
    // Making contact, the keychain perhaps: the box takes words as ever.
    await push(page, "link", { state: "connecting", keychain: true });
    await refused({ code: "OFFLINE", message: cut });
    await box.fill("接上以后我自己发");
    await box.press("Enter");
    await page.getByText(cut).waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "online", chat: true });
    await page.getByText(cut).waitFor({ state: "detached", timeout: 3_000 });
    assert.equal(await box.inputValue(), "接上以后我自己发");
    assert.equal((await sent("chat.send")).length, 1, "not sent for them");
    await push(page, "link", { state: "connecting" });
    await refused({ code: "SESSION_BUSY", message: other });
    await box.press("Enter");
    await page.getByText(other).waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "online", chat: true });
    await page.waitForTimeout(150);
    assert.equal(await page.getByText(other).count(), 1);
  });

  await t.test("offline, nothing is said to be going on, and Enter says why nothing was sent", async t => {
    const running = chatOf([words("q", "看一下"), { ...step(1), state: "running", durationMs: null }], [turn({ state: "running", completedAt: null })], { session: "working" });
    const { page, sent } = await open(t, dist, { chat: running });
    await page.locator("main header").getByRole("button", { name: /正在运行/ }).waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "offline", since: at(1) });
    await page.locator("main header").getByRole("button", { name: "离线" }).waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await page.getByRole("main").innerText(), /正在|在做/);
    const box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await box.fill("接上再说");
    await box.press("Enter");
    await page.getByText("离线，这句还没发，留在框里。接上以后再按回车。").waitFor({ timeout: 3_000 });
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await box.inputValue(), "接上再说");
    await push(page, "link", { state: "online", chat: true });
    await page.getByText("离线，这句还没发").waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("words just sent are not said to be queued, and stand above the steps of the Turn they begin", async t => {
    const messageId = uuid(71), going = { operationId: messageId, messageId, content: "看一下导出", createdAt: at(30), state: "waiting", error: null };
    const before = [words("q", "看一下"), step(1)];
    const { page } = await open(t, dist, { clock: now(), chat: chatOf(before, [turn()]) });
    await page.getByText("看一下", { exact: true }).waitFor();
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf(before, [turn()], { outgoing: [going] })) });
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([...before, { ...step(2, "t2"), state: "running", durationMs: null }],
      [turn(), turn({ id: "t2", state: "running", startedAt: at(31), completedAt: null })], { outgoing: [going], session: "working" })) });
    // While the Turn runs nothing says whose it is; its origin is read with the record.
    const fold = page.getByRole("region", { name: "对话" }).getByRole("button", { name: /跑了 1 条命令/ });
    await fold.nth(1).waitFor({ timeout: 3_000 });
    const top = async (text: string) => (await page.getByRole("main").getByText(text, { exact: true }).last().boundingBox())!.y;
    assert.ok(await top("看一下导出") < (await fold.nth(1).boundingBox())!.y, "above the Turn it began, where the record will have it");
    // The Turn is under way: nothing is said of these words any more, however long it takes.
    await pass(page, 2_500);
    // What is read: the box holds a short name of the queueing way that shows only where it is narrow.
    assert.equal(await page.getByText(/排第|排着/).locator("visible=true").count(), 0);
    assert.equal(await page.getByRole("button", { name: "撤回" }).count(), 0);
    // The service says why it waits: now it is queued.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf(before, [turn()], { outgoing: [{ ...going, queued: true, error: { code: "SESSION_BUSY", message: "x" } }] })) });
    await page.getByText("排第 1：对方正忙").waitFor({ timeout: 3_000 });
    await yellowSignOnly(page, "排第 1", going.content);
    await page.getByRole("button", { name: "撤回" }).waitFor({ timeout: 3_000 });
  });

  await t.test("the words just sent come up out of the box once, and where less motion is asked for they are just there", async t => {
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
      await page.emulateMedia({ reducedMotion });
      // Every start of the motion, however short.
      await page.evaluate(() => { (window as any).rose = 0; document.addEventListener("animationstart", event => { if (event.animationName === "composer-rise") (window as any).rose += 1; }, true); });
      const box = page.getByRole("textbox", { name: "给开发甲发消息" });
      await box.fill("顺便看看登出");
      await box.press("Enter");
      const [{ operationId }] = await sent("chat.send");
      const here = chatOf([words("q", "看一下")], [turn()], { outgoing: [{ operationId, messageId: uuid(88), content: "顺便看看登出", createdAt: at(30), state: "waiting", error: null }] });
      await push(page, "chat", { kind: "snapshot", snapshot: read(here) });
      await page.getByRole("main").getByText("顺便看看登出").waitFor({ timeout: 3_000 });
      // Over, and nothing that cuts the bubble off is left behind.
      await page.waitForFunction(() => !document.querySelector(".rise-clip, .rise-up"), undefined, { timeout: 3_000 });
      assert.equal(await page.evaluate(() => (window as any).rose), 1, `${reducedMotion}: drawn rising once`);
      // Read again, it stays where it is.
      await push(page, "chat", { kind: "snapshot", snapshot: read(here) });
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => (window as any).rose), 1);
    }
  });

  await t.test("the record taking the place of the words on their way while they still rise takes the motion up", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    // Slowed, so the record surely arrives half way; the time stands still, so the box's own account of it does not run out under it.
    const animations = await page.context().newCDPSession(page);
    await animations.send("Animation.enable");
    await animations.send("Animation.setPlaybackRate", { playbackRate: 0.05 });
    await page.clock.setFixedTime(new Date(at(30)));
    await page.evaluate(() => { (window as any).rose = 0; document.addEventListener("animationstart", event => { if (event.animationName === "composer-rise") (window as any).rose += 1; }, true); });
    const box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await box.fill("顺便看看登出");
    await box.press("Enter");
    const [{ operationId }] = await sent("chat.send");
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("q", "看一下")], [turn()], { outgoing: [{ operationId, messageId: uuid(88), content: "顺便看看登出", createdAt: at(30), state: "waiting", error: null }] })) });
    await page.waitForFunction(() => (window as any).rose === 1, undefined, { timeout: 3_000 });
    const recorded = chatOf([words("q", "看一下"), { ...words(`message:${uuid(88)}`, "顺便看看登出"), occurredAt: at(30) }], [turn()]);
    await push(page, "chat", { kind: "snapshot", snapshot: read(recorded) });
    await page.waitForFunction(() => (window as any).rose === 2, undefined, { timeout: 3_000 });
    await page.waitForFunction(() => !document.querySelector(".rise-clip, .rise-up"), undefined, { timeout: 10_000 });
  });

  await t.test("a withdrawal turned away at the door says what the service said, not that it may have been read", async t => {
    const messageId = uuid(73), queued = { operationId: messageId, messageId, content: "排着要撤的", createdAt: at(30), state: "waiting", queued: true, error: { code: "SESSION_BUSY", message: "x" } };
    const { page } = await open(t, dist, { clock: now(), chat: chatOf([words("q", "看一下")], [turn()], { outgoing: [queued] }) });
    const press = async (error: { code: string; message: string }) => {
      await page.evaluate((value: unknown) => { (window as any).refuse = value; }, error);
      await page.getByRole("button", { name: "撤回" }).click();
    };
    await press({ code: "UNAVAILABLE", message: "服务现在只能看，不能写。" });
    await page.getByRole("alert").filter({ hasText: "服务现在只能看，不能写。" }).waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("可能已经读到了", { exact: false }).count(), 0);
    await press({ code: "MESSAGE_NOT_PENDING", message: "x" });
    await page.getByRole("alert").filter({ hasText: "没撤回成，它可能已经读到了。" }).waitFor({ timeout: 3_000 });
  });

  await t.test("a saved message is queued only when it is known to wait", async t => {
    const saved = { ...words("message:" + uuid(72), "等这一轮"), state: "pending", turnId: null, occurredAt: at(5) };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下"), saved], [turn()]) });
    await page.getByText("正在发").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText(/排第|排着/).count(), 0);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("q", "看一下"), step(1), saved], [turn({ state: "running", completedAt: null })], { session: "working" })) });
    await page.getByText("排第 1").waitFor({ timeout: 3_000 });
    await page.getByRole("button", { name: "撤回" }).waitFor({ timeout: 3_000 });
    await yellowSignOnly(page, "排第 1", "等这一轮");
  });

  await t.test("the team that could not be read is said as that, not in the service's words", async t => {
    const { page } = await open(t, dist, {});
    await push(page, "resource:team", { data: null, readAt: null, freshness: "failed", error: { code: "INTERNAL", message: "写操作请保留原操作 ID 并查询记录。" } });
    await page.getByRole("complementary", { name: "项目导航" }).getByText("团队没读到").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("操作 ID").count(), 0);
  });
});

test("the desktop pages: keys in the chat, what could not be read, and what stays on 今天", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("after a press on the chat, the keys that scroll do, and only typing goes to the box", async t => {
    const many = Array.from({ length: 40 }, (_, n) => words(`w${n}`, `第 ${n} 句`));
    const { page } = await open(t, dist, { chat: chatOf(many, [turn()]) });
    const list = page.getByRole("region", { name: "对话" }), box = page.getByRole("textbox", { name: "给开发甲发消息" });
    const top = () => list.evaluate((element: HTMLElement) => element.scrollTop);
    await page.getByText("第 39 句").waitFor();
    for (const key of ["PageUp", "ArrowUp", "Shift+Space"]) {
      const body = await list.boundingBox();
      await page.mouse.click(body!.x + 8, body!.y + body!.height / 2);
      // The scroll of the key before is over: a reading taken in the middle of it says nothing.
      await page.waitForTimeout(400);
      const before = await top();
      await page.keyboard.press(key);
      await page.waitForTimeout(150);
      assert.ok(await top() < before, `${key} scrolls up`);
    }
    const before = await top();
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    assert.ok(await top() > before, "Space scrolls down");
    assert.equal(await box.inputValue(), "");
    await page.keyboard.type("ni hao");
    assert.equal(await box.inputValue(), "ni hao", "typing goes to the box, spaces and all");
    // And there the keys are the box's again.
    const held = await top();
    await page.keyboard.press("Space");
    assert.equal(await box.inputValue(), "ni hao ");
    assert.equal(await top(), held);
  });

  await t.test("what waits behind a stop nobody here can end asks for no button there is not", async t => {
    const saved = { ...words("message:" + uuid(76), "排着的话"), state: "pending", turnId: null, occurredAt: at(5), blockedCode: "SESSION_BLOCKED", blockedReason: "会话停住了，要放行。" };
    const going = { operationId: uuid(77), messageId: uuid(77), content: "又一句", createdAt: at(30), state: "waiting", error: { code: "SESSION_BLOCKED", message: "会话停住了，要放行。" }, queued: true };
    const chat = { ...failedChat(), outgoing: [going] };
    chat.segments[0]!.entries.push(saved);
    const { page } = await open(t, dist, { chat, recovery: { gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了，要放行。", canRelease: null } } });
    // The one the record has was said first; the one on its way stands behind it.
    await page.getByText("排第 2：它停着").waitFor({ timeout: 3_000 });
    await page.getByText("排第 1：它停着").waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await page.getByRole("main").innerText(), /要你点/);
  });

  await t.test("the open project's row in the menu gives the number beside 今天, another project's the one counted for it", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const here = "a".repeat(32), there = "b".repeat(32), space = (id: string, projectTitle: string) => ({ id, origin: "http://127.0.0.1", projectId: uuid(1), projectTitle, actorId: "owner" });
    await push(page, "app", { spaces: [space(here, "示例项目"), space(there, "另一个项目")], currentId: here, waiting: { [here]: 9, [there]: 4 }, notice: null, storage: null });
    assert.match(await page.getByRole("navigation", { name: "入口" }).innerText(), /今天\s*1/);
    await page.getByRole("button", { name: "示例项目" }).click();
    await page.getByRole("menuitem", { name: /示例项目.*1 件等你/ }).waitFor({ timeout: 3_000 });
    await page.getByRole("menuitem", { name: /另一个项目.*4 件等你/ }).waitFor({ timeout: 3_000 });
  });

  await t.test("with what waits not read, the sidebar gives no number for it; offline the head says so and the chat adds nothing", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])], clock: "2026-01-01T09:00:00Z" });
    const entries = page.getByRole("navigation", { name: "入口" });
    assert.match(await entries.innerText(), /今天\s*1/);
    await push(page, "resource:decisions", { ...decided([]), freshness: "failed" });
    await page.getByText("没读到它有没有在问你").waitFor({ timeout: 3_000 });
    await push(page, "resource:decisions", { ...decided([request(["页面顶部", "页头右侧"])]), freshness: "failed" });
    assert.doesNotMatch(await entries.innerText(), /[0-9]/);
    await push(page, "link", { state: "offline", chat: false, since: "2026-01-01T09:00:00Z", heardAt: at(58) });
    await page.getByText("没读到它有没有在问你").waitFor({ state: "detached", timeout: 3_000 });
    await pass(page, 10_500);
    await page.locator("main header").getByRole("status").filter({ hasText: "离线" }).waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText(/看不到它有没有新的事|有没有在问你/).count(), 0);
  });

  await t.test("today: more than three answered today are folded, and do not push the work down", async t => {
    // One time for all: they are listed newest first, and a millisecond between two of them would change which three are shown.
    const when = new Date().toISOString(), said = Array.from({ length: 5 }, (_, n) => ({ id: uuid(600 + n), title: `定过的第 ${n + 1} 件`, answer: "要", at: when, state: "answered", sessionId }));
    const { page } = await open(t, dist, { chat: chatOf([], []), resources: { "resource:decisions": read({ items: [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: said, recentlyExpired: [] }) } });
    await toToday(page);
    const block = page.getByRole("region", { name: "今天定过的" });
    await block.getByText("定过的第 3 件").waitFor({ timeout: 3_000 });
    assert.equal(await block.getByRole("listitem").count(), 3);
    assert.match(await block.getByRole("heading").innerText(), /5 件/);
    await block.getByRole("button", { name: "还有 2 件" }).click();
    assert.equal(await block.getByRole("listitem").count(), 5);
  });

  await t.test("a picture is called what its author wrote, never its file name", async t => {
    const picture = (name: string, n: number) => ({ mediaId: uuid(80 + n), kind: "image", state: "stored", name, width: 100, height: 200, byteSize: 10, reason: null });
    const said = { ...words("a", "各一张：\n\n![修改前](before.png) ![](shot-2.png)"), role: "assistant", author: { kind: "agent", id: "a", label: "开发甲" }, media: [picture("before.png", 1), picture("shot-2.png", 2)] };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "发图"), said], [turn()]) });
    const main = page.getByRole("main");
    await main.getByRole("figure").first().waitFor({ timeout: 3_000 });
    assert.deepEqual(await main.getByRole("figure").allInnerTexts().then(all => all.map(text => /修改前/.test(text))), [true, false]);
    assert.doesNotMatch(await main.innerHTML(), /\.png/);
  });

  await t.test("signing out says whom unsent words are to, and which project goes with it", async t => {
    const { page, sent } = await open(t, dist, {});
    await page.evaluate(`window.signOut = { signedOut: false, unsent: 1, unreadable: false, with: ["开发甲"], others: ["另一个项目"] }`);
    await page.getByRole("button", { name: /项目所有者|owner/ }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await page.getByText("跟开发甲说的话没发出去，或不知道发到没有，一共 1 段。退出后都会删掉。「另一个项目」用的是同一个登录，也会一起退出。").waitFor({ timeout: 3_000 });
    await page.getByRole("button", { name: "取消" }).click();
    assert.equal((await sent("account.logout")).length, 1);
  });

  await t.test("today: the rest of a long list opens where it is, and only what comes into view is read", async t => {
    const tasks = Array.from({ length: 300 }, (_, n) => ({ id: uuid(1000 + n), title: `事项 ${n + 1}`, state: "in_progress", owner: uuid(100), updatedAt: at(1), createdAt: at(1) }));
    const finished = Array.from({ length: 30 }, (_, n) => ({ ...tasks[n]!, id: uuid(2000 + n), title: `办完 ${n + 1}`, state: "done" }));
    const day = await (async () => { const { page } = await open(t, dist, {}); return page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date())); })();
    const { page } = await open(t, dist, { resources: { "resource:openWork": openWork(tasks), "resource:closings": read({ day, tasks: finished, more: false }) } });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    const doing = page.getByRole("region", { name: "正在做" }), done = page.getByRole("region", { name: "今天上线的" });
    await doing.getByRole("button", { name: "还有 292 件" }).click();
    await doing.getByText("事项 300", { exact: true }).waitFor({ timeout: 3_000 });
    const asked = () => page.evaluate(() => new Set((window as any).subscribed.filter((key: string) => key.startsWith("resource:task:"))).size);
    assert.ok(await asked() < 100, `read ${await asked()} of 330`);
    await doing.getByText("事项 300", { exact: true }).scrollIntoViewIfNeeded();
    await page.waitForFunction((key: string) => (window as any).subscribed.includes(key), `resource:task:${uuid(1299)}`, { timeout: 3_000 });
    await done.getByRole("button", { name: "还有 6 件" }).click();
    await done.getByText("办完 30", { exact: true }).waitFor({ timeout: 3_000 });
    await doing.getByRole("button", { name: "收起" }).click();
    assert.equal(await doing.getByRole("listitem").count(), 8);
  });

  await t.test("today: many Tasks answering one message after another, as after a restart, stay within React's limits", async t => {
    const task = (n: number, state: string) => ({ id: uuid(3000 + n), title: `重读 ${n + 1}`, state, owner: uuid(100), updatedAt: at(1), createdAt: at(1) });
    const doing = Array.from({ length: 8 }, (_, n) => task(n, "in_progress")), finished = Array.from({ length: 24 }, (_, n) => task(8 + n, "done"));
    const day = await (async () => { const { page } = await open(t, dist, {}); return page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date())); })();
    const { page } = await open(t, dist, { resources: { "resource:openWork": openWork(doing), "resource:closings": read({ day, tasks: finished, more: false }) } });
    await toToday(page);
    // Those being done are read, and the done ones shown: whether something of one could not be looked at is only in its own record.
    await page.waitForFunction(() => new Set((window as any).subscribed.filter((key: string) => key.startsWith("resource:task:"))).size === 32, undefined, { timeout: 3_000 });
    const messages = Array.from({ length: 4 }, () => ["checking", "current"]).flat().flatMap(freshness => [...doing, ...finished].map(item => [`resource:task:${item.id}`,
      { data: { task: item, revision: { id: "r1", acceptance: "" }, proposal: null, deliveries: [], observations: [], closures: [], personalHandoff: null }, readAt: at(1), freshness, error: null }]));
    // Each in its own turn of the page, with the drawing between them and nothing else: as messages queued from the main process are.
    await page.evaluate(async (queued: Array<[string, unknown]>) => {
      for (const [key, message] of queued) { (window as any).push(key, message); await new Promise<void>(resolve => queueMicrotask(resolve)); }
    }, messages);
    await page.getByRole("region", { name: "今天上线的" }).getByText("重读 9", { exact: true }).waitFor({ timeout: 3_000 });
  });

  await t.test("words just sent stay at the end when the new Turn is something else's, or began before them", async t => {
    const messageId = uuid(73), going = { operationId: messageId, messageId, content: "看一下导出", createdAt: at(30), state: "waiting", error: null };
    const before = [words("q", "看一下"), step(1)];
    for (const other of [{ startedAt: at(31), origin: { kind: "run", id: uuid(90), taskId: null, taskRevisionId: null, initiatingActorId: null } }, { startedAt: at(20), origin: null }]) {
      const { page } = await open(t, dist, { chat: chatOf(before, [turn()]) });
      await page.getByText("看一下", { exact: true }).waitFor();
      await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf(before, [turn()], { outgoing: [going] })) });
      await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([...before, { ...step(2, "t2"), state: "running", durationMs: null }],
        [turn(), turn({ id: "t2", state: "running", completedAt: null, ...other })], { outgoing: [going], session: "working" })) });
      const top = async (text: string) => (await page.getByRole("main").getByText(text, { exact: true }).last().boundingBox())!.y;
      const fold = page.getByRole("region", { name: "对话" }).getByRole("button", { name: /跑了 1 条命令/ });
      await fold.nth(1).waitFor({ timeout: 3_000 });
      assert.ok(await top("看一下导出") > (await fold.nth(1).boundingBox())!.y, JSON.stringify(other));
    }
  });

  await t.test("words that wait with no reason said can be taken back after a moment", async t => {
    const messageId = uuid(74), going = { operationId: messageId, messageId, content: "等一下再看", createdAt: at(30), state: "waiting", error: null };
    const saved = { ...words("message:" + uuid(75), "记录里的那句"), state: "pending", turnId: null, occurredAt: at(5) };
    for (const chat of [chatOf([words("q", "看一下")], [turn()], { outgoing: [going] }), chatOf([words("q", "看一下"), saved], [turn()])]) {
      const { page } = await open(t, dist, { chat });
      await page.getByText("正在发").waitFor({ timeout: 3_000 });
      assert.equal(await page.getByRole("button", { name: "撤回" }).count(), 0);
      await page.getByRole("button", { name: "撤回" }).waitFor({ timeout: 4_000 });
      assert.equal(await page.getByText("正在发").count(), 0);
      await page.getByText("排第 1").waitFor({ timeout: 1_000 });
    }
  });

  await t.test("today and the chat: a reading from before the stop does not say it is over", async t => {
    const old = { gate: gate("open"), hold: null };
    for (const freshness of ["checking", "failed", "saved"]) {
      const recovery = { data: old, readAt: at(1), freshness, error: null };
      const day = stoppedDay(null);
      const { page } = await open(t, dist, { ...day, resources: { ...day.resources, [`resource:recovery:${sessionId}`]: recovery } });
      // In its chat: it is stopped, and nothing is offered on an old reading.
      await page.getByRole("region", { name: "这一轮停了" }).getByRole("img", { name: "正在读" }).waitFor({ timeout: 3_000 });
      assert.equal(await page.getByRole("button", { name: "接着做", exact: true }).count(), 0);
      await toToday(page);
      await page.getByText("1 个停住了").waitFor({ timeout: 3_000 });
      // What holds it is not read now; why its last turn broke off is in the chat.
      await page.getByText("连不上模型", { exact: true }).waitFor({ timeout: 3_000 });
      assert.equal(await page.getByText("没有等你的事").count(), 0);
      assert.match(await page.getByRole("region", { name: "正在做" }).getByRole("listitem").filter({ hasText: "把导出改对" }).innerText(), /开发甲 · 停住了/);
      // Read now, and nothing holds it any more.
      await push(page, `resource:recovery:${sessionId}`, read(old));
      await page.getByText("1 个停住了").waitFor({ state: "detached", timeout: 3_000 });
    }
  });

  await t.test("offline, no state word says an agent is running", async t => {
    const member = { id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "working", sessionIds: [sessionId] };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), resources: { "resource:team": read({ members: [member] }),
      "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) } });
    const team = page.getByRole("navigation", { name: "团队" });
    await team.getByText("在做").waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "offline", since: at(1) });
    await team.getByText("离线").waitFor({ timeout: 3_000 });
    assert.equal(await team.getByText("在做").count(), 0);
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    await page.getByRole("heading", { name: "今天" }).waitFor({ timeout: 3_000 });
    await stood(page);
    assert.doesNotMatch(await page.locator("#root").innerText(), /在做/);
  });

  await t.test("an answer the system filled in is not told as somebody's choice", async t => {
    const question = { id: uuid(500), sessionId, version: 1, turnId: "t1", itemId: null, questions: [{ id: "where", header: "", question: "搜索框放哪里", isOther: false, options: [{ label: "页面顶部", description: "" }, { label: "页头右侧", description: "" }] }],
      isBlocking: true, state: "pending", source: null, canReply: true, reason: null, response: null, createdAt: at(1), updatedAt: at(1) };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn({ state: "running", completedAt: null })], { session: "working" }),
      resources: { "resource:decisions": read({ items: [], observedAt: at(59), sessionQuestions: [question], recentlyAnswered: [], recentlyExpired: [] }), [`resource:inputs:${sessionId}`]: read([question]) } });
    await page.evaluate("window.refuse = { code: 'VERSION_CONFLICT', message: 'changed' }");
    await page.getByRole("button", { name: /页头右侧/ }).click();
    await page.getByText("情况刚变了，看一眼再试").waitFor({ timeout: 3_000 });
    await push(page, `resource:inputs:${sessionId}`, read([{ ...question, state: "answered", response: { operationId: uuid(501), actorId: "system", by: "answer_timeout", savedAt: new Date().toISOString(), answers: { where: ["页面顶部"] } } }]));
    await page.waitForTimeout(500);
    assert.equal(await page.getByText("已经定了").count(), 0);
  });

  await t.test("today: what could not be read is said, and no number is given for it", async t => {
    const failed = { data: null, readAt: null, freshness: "failed", error: { code: "FORBIDDEN", message: "不能读。" } };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]),
      resources: { "resource:openWork": failed, "resource:closings": failed, "resource:goals": failed } });
    await page.getByRole("button", { name: "今天" }).click();
    await page.getByText("没有等你的事").waitFor();
    for (const name of ["正在做", "今天上线的", "目标"]) await page.getByRole("region", { name }).getByText("没读到").waitFor({ timeout: 5_000 });
    const counted = await page.locator("dl").innerText();
    assert.equal(counted.includes("在做") || counted.includes("今天上线"), false, counted);
  });

  await t.test("today: an old copy is never taken for \"nothing waits\"", async t => {
    const none = { items: [], observedAt: at(59), sessionQuestions: [], recentlyExpired: [] };
    const failed = { data: none, readAt: at(1), freshness: "failed", error: { code: "INTERNAL", message: "读不到。" } };
    const task = { id: taskId, title: "导出对账单", state: "in_progress", owner: uuid(100), updatedAt: at(1), createdAt: at(1) };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]),
      resources: { "resource:decisions": failed, "resource:openWork": { ...failed, data: { tasks: [], more: false } }, "resource:closings": { ...failed, data: { day: "2026-01-01", tasks: [task], more: false } } },
      clock: "2026-01-01T15:58:00Z" });
    await page.getByRole("status").filter({ hasText: "没读到它有没有在问你" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "今天" }).click();
    await page.getByText("没读到现在有没有等你的事").waitFor({ timeout: 5_000 });
    // Being tried again says nothing new.
    await push(page, "resource:decisions", { ...failed, freshness: "checking", error: null });
    await page.waitForTimeout(200);
    assert.equal(await page.getByText("没有等你的事", { exact: true }).count(), 0);
    for (const name of ["正在做", "今天上线的"]) await page.getByRole("region", { name }).getByText("没读到最新的").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("还有更多").count(), 0);

    // Read at last, by a service that does not say what was answered: the check, and no number it does not have.
    await push(page, "resource:decisions", read(none));
    await page.getByText("没有等你的事", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal((await page.locator("dl").innerText()).includes("今天定过"), false);

    // The day turns without a connection: the block of what got done stays and says it was not read.
    await push(page, "link", { state: "offline" });
    await push(page, "resource:closings", { data: { day: "2026-01-01", tasks: [task], more: false }, readAt: at(1), freshness: "saved", error: null });
    await page.clock.fastForward("03:00");
    await page.getByRole("region", { name: "今天上线的" }).getByText("没读到", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("what was answered on the Today page stays there for that day only", async t => {
    // A minute before midnight in the project's zone.
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])], clock: "2026-01-01T15:59:00Z" });
    await page.getByRole("button", { name: "今天" }).click();
    await stood(page);
    await page.getByRole("button", { name: /页面顶部/ }).click();
    await page.evaluate((snapshot: unknown) => (window as any).push("resource:decisions", snapshot), read({ items: [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] }));
    await page.mouse.move(5, 5);
    const line = page.getByRole("region", { name: "今天定过的" }).getByRole("listitem").filter({ hasText: "搜索框放哪里" });
    await line.waitFor();
    await page.clock.fastForward("02:00");
    await line.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("a refused answer is said in Chinese and the number keys still choose", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.waitFor();
    await page.evaluate("window.refuse = { code: 'VERSION_CONFLICT', message: 'decision request changed' }");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    await card.getByText("情况刚变了，看一眼再试").waitFor({ timeout: 5_000 });
    await page.evaluate("window.refuse = { code: 'SOMETHING_NEW', message: 'nope' }");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await card.getByText("服务没有收").waitFor({ timeout: 5_000 });
    assert.equal((await sent("command.run")).length, 2);
  });

  await t.test("names rather than identity codes, a list that starts where it says, and a link that cannot open says so", async t => {
    const worker = "worker-00000000-0000-4000-8000-000000000999";
    const told = { ...words("w", "接着做"), author: { kind: "actor", id: worker, label: worker } };
    const answer = { id: "a", turnId: "t1", nativeItemId: "a", kind: "message", role: "assistant", phase: "final_answer", state: "completed", body: "3. 第三步\n4. 第四步\n\n[旧地址](http://example.com/x)", occurredAt: at(1), origin: null, clientId: null, author: { kind: "session", id: sessionId, label: "开发甲" }, freshness: "persisted", truncated: false };
    // Busy, so the choice between cutting in and waiting is offered.
    const chat = chatOf([told, answer], [turn()], { session: "working" });
    chat.segments[0] = { ...chat.segments[0]!, handover: { at: at(0), by: worker, reason: "换班" } as never };
    const { page } = await open(t, dist, { chat, resources: { [`resource:interjectable:${sessionId}`]: read({ can: true }) } });
    await page.getByRole("region", { name: "一个智能体 发来" }).waitFor({ timeout: 5_000 });
    await page.getByRole("separator").getByText("一个智能体：换班").waitFor({ timeout: 5_000 });
    assert.equal((await page.locator("body").innerText()).includes("worker-"), false);
    assert.equal(await page.locator("ol").getAttribute("start"), "3");
    await page.getByRole("link", { name: "旧地址" }).click();
    await page.getByRole("alert").filter({ hasText: "打不开" }).waitFor({ timeout: 5_000 });
    // Asked how only once something is typed: the choice stands where who answers does, and the box keeps its height (board 145).
    const box = page.locator("form"), answers = box.getByRole("group", { name: "谁在答" }), height = async () => (await box.boundingBox())!.height;
    // Nobody to name on this one: its place is there all the same.
    await answers.waitFor({ state: "attached", timeout: 5_000 });
    const before = await height();
    await page.getByRole("textbox", { name: /发消息/ }).fill("先等一下");
    const ways = page.getByRole("radiogroup", { name: "怎么发" });
    await ways.getByRole("radio", { name: "插进这一轮", exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await answers.count(), 0);
    assert.equal(await height(), before);
    assert.equal(await ways.getByRole("radio", { name: "这轮完了再说", exact: true }).isChecked(), false);
  });

  await t.test("a request without options is answered in words", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request([])] });
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.getByRole("textbox").fill("先放顶部");
    await card.getByRole("button", { name: "回答" }).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"));
    assert.equal((await sent("command.run"))[0].command.answer, "先放顶部");
  });

  await t.test("reading further up goes on although the same card stays on top", async t => {
    const origin = { kind: "message", id: "m", taskId, taskRevisionId: "rev" }, steps = (from: number) => Array.from({ length: 40 }, (_, n) => step(from + n));
    const { page, sent } = await open(t, dist, { chat: chatOf(steps(200), [turn({ origin })], { older: "more" }) });
    const asked = (times: number) => page.waitForFunction((count: number) => (window as any).sent.filter(([name]: [string]) => name === "chat.older").length >= count, times, { timeout: 5_000 });
    await asked(1);
    for (const from of [160, 120]) {
      await page.evaluate((patch: unknown) => (window as any).push("chat", patch), { kind: "patches", patches: [{ op: "view", set: { older: "loading" } }] });
      await page.getByText("正在读更早的").waitFor();
      await page.evaluate((patch: unknown) => (window as any).push("chat", patch), { kind: "patches", patches: [{ op: "older", sessionKey, entries: steps(from) }, { op: "view", set: { older: "more" } }] });
      await asked(from === 160 ? 2 : 3);
    }
    // The next stretch comes without the page ever having been told it was being read.
    await page.evaluate((patch: unknown) => (window as any).push("chat", patch), { kind: "patches", patches: [{ op: "older", sessionKey, entries: steps(80) }] });
    await asked(4);
    assert.equal((await sent("chat.older")).length, 4, "once for each time there is more");
    // Up there, the main process is told to keep all of it; back at the end, that it may let go again.
  });

  await t.test("away from the end, the main process is told to keep all of the chat; back at it, not", async t => {
    const { page } = await open(t, dist, { chat: chatOf(Array.from({ length: 60 }, (_, n) => words(`w${n}`, `第 ${n} 句`)), [turn()]) });
    const told = (away: boolean) => page.waitForFunction((wanted: boolean) => (window as any).sent.filter(([name]: [string]) => name === "chat.away").at(-1)?.[1].away === wanted, away, { timeout: 5_000 });
    await told(false);
    await page.getByRole("region", { name: "对话" }).hover();
    await page.mouse.wheel(0, -2000);
    await told(true);
    await page.getByRole("button", { name: "回到最新" }).waitFor({ timeout: 5_000 });
    // What comes while one is up there is counted, and does not pull the page down.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf(Array.from({ length: 62 }, (_, n) => words(`w${n}`, `第 ${n} 句`)), [turn()])) });
    await page.getByRole("button", { name: "新的 2 条" }).click();
    await told(false);
  });
});

test("words sent from a question card are said once, and what is said of them is true after leaving and after a restart", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const asked = request(["页面顶部", "页头右侧"]), operationId = uuid(801), text = "把 `README.md` 放到侧栏里";
  const scene = (more: Partial<Scene> = {}): Scene => ({ chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asked], ...more });
  const left = (mark: "going" | "handed", standing: Record<string, unknown>): Scene => scene({ drafts: { [`ask-say:${asked.id}`]: JSON.stringify({ operationId, said: [text, mark] }) }, standings: { [operationId]: standing } });

  await t.test("left while it is on the way: the box is empty, there is nothing to press again, on 今天 too", async t => {
    const { page, sent } = await open(t, dist, scene());
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.waitFor();
    await stood(page);
    await card.getByRole("button", { name: "都不合适，跟它说一句" }).click();
    await card.getByRole("textbox").fill(text);
    await page.evaluate("window.hold = true");
    await card.getByRole("button", { name: "发给它" }).click();
    const sending = card.getByRole("status").filter({ hasText: "正在发：" });
    await sending.waitFor();
    assert.deepEqual(await sending.locator("code").allTextContents(), ["README.md"]);
    await toToday(page);
    await sending.waitFor();
    assert.deepEqual(await sending.locator("code").allTextContents(), ["README.md"]);
    assert.equal(await card.getByRole("button", { name: "发给它" }).count(), 0);
    assert.equal(await card.getByRole("textbox").count(), 0);
    assert.deepEqual((await sent("chat.send")).map(message => message.content), [`关于“${asked.title}”：${text}`]);
  });

  await t.test("opened again after a restart: still on the way, got there, turned down, or not known", async t => {
    for (const [mark, standing, then] of [
      ["handed", { state: "pending" }, async (page: any) => { await page.getByText("正在发：").waitFor({ timeout: 5_000 }); }],
      ["handed", { state: "applied" }, async (page: any) => { await page.getByText("说给它了").waitFor({ timeout: 5_000 }); }],
      ["handed", { state: "refused", error: { code: "SESSION_CLOSED", message: "closed" } }, async (page: any) => {
        await page.getByText("没发出去：它的对话已经关闭，不能再收消息。").waitFor({ timeout: 5_000 });
        assert.equal(await page.getByRole("region", { name: "需要你选择" }).getByRole("textbox").inputValue(), text);
      }],
      ["going", { state: "applied" }, async (page: any) => { await page.getByRole("alert").filter({ hasText: "不知道发出去没有" }).filter({ hasText: text }).waitFor({ timeout: 5_000 }); }],
    ] as const) {
      const { page, sent } = await open(t, dist, left(mark, standing));
      await then(page);
      assert.deepEqual(await sent("chat.send"), [], "nothing is said a second time");
    }
  });

  await t.test("half typed to a question nothing asks any more: told with the words, and not left to be counted as unsent", async t => {
    const gone = `ask:${uuid(802)}:p1`;
    const { page, sent } = await open(t, dist, scene({ drafts: { [gone]: "用第二种" } }));
    await page.getByRole("alert").filter({ hasText: "现在不问了" }).filter({ hasText: "用第二种" }).waitFor({ timeout: 5_000 });
    await page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key === key && input.text === ""), gone, { timeout: 5_000 });
    assert.deepEqual((await sent("draft.write")).filter(written => written.key === `ask:${asked.id}:p1`), []);
  });

  await t.test("sent and not confirmed is not said to be still being sent", async t => {
    for (const [standing, line] of [[{ state: "pending" }, "正在发："], [{ state: "pending", unconfirmed: true }, "还没确认它收到："]] as const) {
      const { page } = await open(t, dist, left("handed", standing));
      const status = page.getByRole("region", { name: "需要你选择" }).getByRole("status").filter({ hasText: line });
      await status.waitFor({ timeout: 5_000 });
      assert.deepEqual(await status.locator("code").allTextContents(), ["README.md"]);
      assert.equal(await status.textContent(), `${line}把 README.md 放到侧栏里`);
    }
  });

  await t.test("taken back from the chat: the card lets it go, and never says it got there", async t => {
    const going = { operationId, messageId: uuid(803), content: `关于“搜索框放哪里”：${text}`, createdAt: at(30), state: "unconfirmed", error: { code: "DELIVERY_UNCONFIRMED", message: "这句登记了，没确认它收到。" } };
    const { page, sent } = await open(t, dist, { clock: now(), ...left("handed", undefined as never), standings: {}, chat: chatOf([words("q", "看一下")], [turn()], { outgoing: [going] }) });
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.getByText("正在发：").waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "改一改" }).click();
    await card.getByRole("button", { name: "都不合适，跟它说一句" }).waitFor({ timeout: 5_000 });
    // Nothing of it is left here, which the client answers as got there: nobody asks any more.
    await page.evaluate("window.standing = { state: 'applied' }");
    await pass(page, 3500);
    assert.equal(await page.getByText("说给它了").count(), 0);
    assert.ok((await sent("draft.write")).some(written => written.key === `ask-say:${asked.id}` && written.text === ""));
  });

  const turnQuestion = { id: uuid(820), sessionId, version: 1, turnId: "t1", itemId: null, questions: [{ id: "where", header: "", question: "导出放在哪", isOther: true, options: null }],
    isBlocking: true, state: "pending", source: null, canReply: true, reason: null, response: null, createdAt: at(1), updatedAt: at(1) };
  const turnKey = `ask:${turnQuestion.id}:where`;

  await t.test("an answer in one's own words is written down with its operation, and let go once it is taken", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn({ state: "running", completedAt: null })], { session: "working" }),
      resources: { "resource:decisions": read({ items: [], observedAt: at(59), sessionQuestions: [turnQuestion], recentlyAnswered: [], recentlyExpired: [] }), [`resource:inputs:${sessionId}`]: read([turnQuestion]) } });
    const box = page.getByRole("textbox", { name: "导出放在哪：自己写回答" });
    await box.fill("放在右上角");
    await page.evaluate("window.slow = true");
    await box.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 5_000 });
    const record = () => sent("draft.write").then(written => written.filter(item => item.key.startsWith(`ask-sent:${turnQuestion.id}:`)).map(item => item.text));
    const [kept] = await record(), [{ command }] = await sent("command.run");
    assert.deepEqual(JSON.parse(kept!), { operationId: command.operationId, said: [turnKey, "放在右上角"] });
    await page.evaluate(() => (window as any).answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() }));
    await page.waitForTimeout(300);
    assert.equal((await record()).at(-1), "");
  });

  await t.test("a question of a Turn that is gone: what got there is not told as words that never left", async t => {
    const drafts = { [turnKey]: "放在右上角", [`ask-sent:${turnQuestion.id}`]: JSON.stringify({ operationId, said: [turnKey, "放在右上角"] }) };
    for (const [standing, told, cleared] of [["applied", false, true], ["pending", false, false], ["unknown", true, true]] as const) {
      const { page, sent } = await open(t, dist, { clock: now(), chat: chatOf([], []), drafts, standings: { [operationId]: { state: standing } } });
      await pass(page, 1200);
      assert.equal(await page.getByRole("alert").filter({ hasText: "现在不问了" }).count(), told ? 1 : 0, standing);
      assert.equal((await sent("draft.write")).some(written => written.key === turnKey && written.text === ""), cleared, standing);
    }
  });

  await t.test("answered again before the first was confirmed: both are kept, and whichever got there is not told as never sent", async t => {
    const second = uuid(804), record = (id: string, words: string) => [`ask-sent:${turnQuestion.id}:${id}`, JSON.stringify({ operationId: id, said: [turnKey, words] })];
    const drafts = Object.fromEntries([[turnKey, "放在左下角"], record(operationId, "放在右上角"), record(second, "放在左下角")]);
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), drafts, standings: { [operationId]: { state: "applied" }, [second]: { state: "unknown" } } });
    // The words in the box are the second ones, which the service never heard of: they are told, as they are.
    await page.getByRole("alert").filter({ hasText: "现在不问了" }).filter({ hasText: "放在左下角" }).waitFor({ timeout: 5_000 });
    const got = await open(t, dist, { chat: chatOf([], []), drafts: { ...drafts, [turnKey]: "放在右上角" }, standings: { [operationId]: { state: "applied" }, [second]: { state: "unknown" } } });
    await got.page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key === key && input.text === ""), turnKey, { timeout: 5_000 });
    assert.equal(await got.page.getByRole("alert").filter({ hasText: "现在不问了" }).count(), 0);
  });
});

test("the desktop pages: a team agent at work is stopped by who may decide, and nobody else is offered it", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const working = () => chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "running", completedAt: null })], { session: "working" });

  await t.test("one press asks for the stop and takes no second one", async t => {
    const { page, sent } = await open(t, dist, { chat: working() });
    const box = page.locator("form").filter({ has: page.getByRole("textbox") }), tall = async () => (await box.boundingBox())!.height, before = await tall();
    await page.getByRole("button", { name: "停下", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "正在停" }).isDisabled(), true);
    // The strip says so at once, and no more that it is at its work. The box does not say it too, and keeps its height.
    await page.locator("[data-dock]").getByText("正在停", { exact: true }).waitFor({ timeout: 3_000 });
    assert.equal(await box.getByText("正在停", { exact: true }).count(), 0);
    assert.equal(await tall(), before);
    // It was asked for: it rests, and nothing is said to be wrong with a red dot.
    await page.locator("[data-dock] .buddy[data-mood=rest]").waitFor({ timeout: 3_000 });
    assert.deepEqual((await sent("turn.stop")).map(said => said.sessionId), [sessionId]);
  });

  await t.test("while it is on its way the conversation does not say ahead of it that it has stopped", async t => {
    const { page } = await open(t, dist, { chat: working() });
    await page.getByRole("button", { name: "停下", exact: true }).click();
    await page.locator("[data-dock]").getByText("正在停", { exact: true }).waitFor({ timeout: 3_000 });
    // The Turn and what holds the Session are heard of first; that the Session stands, a moment later.
    const cut = (session: string) => ({ kind: "snapshot", snapshot: read(chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "interrupted" })], { session })) });
    await push(page, `resource:recovery:${sessionId}`, read({ gate: gate("blocked"), hold: null, onWords: true }));
    await push(page, "chat", cut("working"));
    await page.waitForTimeout(300);
    assert.equal(await page.getByText("你让它停下了").count(), 0);
    await push(page, "chat", cut("blocked"));
    await page.getByText("你让它停下了").first().waitFor({ timeout: 3_000 });
  });

  await t.test("after an answer the thought is timed from it, not from before the wait", async t => {
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    const thought = { id: "r1", turnId: "t1", nativeItemId: "r1", kind: "reasoning", readable: false, body: "", state: "running", occurredAt: ago(90), origin: null };
    const answered = { id: uuid(820), sessionId, version: 2, turnId: "t1", itemId: null, questions: [{ id: "where", header: "", question: "导出放在哪", isOther: true, options: null }],
      isBlocking: true, state: "answered", source: null, canReply: false, reason: null, response: { savedAt: ago(2), answers: { where: ["页面顶部"] } }, createdAt: at(1), updatedAt: at(1) };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下"), thought], [turn({ state: "running", completedAt: null })], { session: "working" }),
      resources: { [`resource:inputs:${sessionId}`]: read([answered]) } });
    await page.locator("[data-dock]").getByText(/^，[2-9] 秒$/).waitFor({ timeout: 4_000 });
  });

  await t.test("a stop that did not go through is said so, and the strip no longer says it is stopping", async t => {
    const { page } = await open(t, dist, { chat: working() });
    await page.evaluate(() => { (window as any).fails = { "turn.stop": { code: "UNREACHABLE", message: "没连上服务。" } }; });
    await page.getByRole("button", { name: "停下", exact: true }).click();
    const dock = page.locator("[data-dock]");
    await dock.getByText("没连上服务。").waitFor({ timeout: 8_000 });
    assert.equal(await dock.getByText("正在停", { exact: true }).count(), 0);
  });

  await t.test("while it is stopping: words queued before wait for another, and once one more is said all of them say they go when it has stopped", async t => {
    const waiting = (n: number, content: string) => ({ operationId: uuid(n), messageId: uuid(n), content, createdAt: at(30), state: "waiting", held: true, error: { code: "SESSION_BUSY", message: "对方正在忙，已经排队，忙完就读。" } });
    // One is in the record and one still kept by the seat.
    const chat = (...outgoing: unknown[]) => chatOf([words("q", "把导出跑过"), step(1), { ...words(`message:${uuid(70)}`, "顺便看下日志"), state: "pending", turnId: null, occurredAt: at(20), blockedCode: "SESSION_BUSY", blockedReason: "x" }],
      [turn({ state: "running", completedAt: null })], { session: "working", outgoing });
    const { page } = await open(t, dist, { chat: chat(waiting(71, "改成这样")) }), before = page.getByText("先排着，你再说一句就送", { exact: true }), goes = page.getByText("停好就送", { exact: true });
    await page.getByRole("status").filter({ hasText: "排第 2" }).waitFor({ timeout: 5_000 });
    assert.equal(await before.count() + await goes.count(), 0);
    await page.getByRole("button", { name: "停下", exact: true }).click();
    await before.first().waitFor({ timeout: 3_000 });
    assert.deepEqual([await before.count(), await goes.count()], [2, 0]);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(waiting(71, "改成这样"), waiting(72, "先别动数据"))) });
    await goes.first().waitFor({ timeout: 3_000 });
    assert.deepEqual([await before.count(), await goes.count()], [0, 3], "those before it go first");
  });

  await t.test("where it is a Task's run that is being stopped no words let it go on, also where that it is one is read after the press", async t => {
    const chat = (origin: object | null) => chatOf([step(1), { ...words(`message:${uuid(70)}`, "顺便看下日志"), state: "pending", turnId: null, occurredAt: at(20), blockedCode: "SESSION_BUSY", blockedReason: "x" }], [turn({ state: "running", completedAt: null, origin })], { session: "working" });
    const { page } = await open(t, dist, { chat: chat(null) });
    await page.getByRole("button", { name: "停下", exact: true }).click(); await page.getByText("先排着，你再说一句就送", { exact: true }).waitFor({ timeout: 3_000 });
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat({ kind: "run", id: uuid(80), taskId: uuid(81) })) });
    await page.getByText("先排着，等它接着做了才送", { exact: true }).waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("你再说一句就送").count(), 0);
  });

  await t.test("without the right to decide on the Session there is no button", async t => {
    const { page } = await open(t, dist, { chat: working(), resources: { "resource:me": read({ mayRelease: false, mayMessage: true }) } });
    await page.getByRole("button", { name: "发送" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "停下", exact: true }).count(), 0);
  });

  await t.test("nor for who may decide but has no grant to run this Session, as the service says", async t => {
    const { page } = await open(t, dist, { chat: working(), recovery: { gate: null, hold: null, mayInterrupt: false } });
    await page.getByRole("button", { name: "发送" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "停下", exact: true }).count(), 0);
  });

  await t.test("a stopped agent's page has one button to set it going, not two", async t => {
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "接着做", exact: true }).count(), 1);
  });
});

test("an agent's page opens its right half: what it changed and what it serves", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const member = (n: number, name: string, session: string | null) => ({ id: uuid(10 + n), name, roleId: uuid(100), chat: { seatId: uuid(10 + n) }, sessionId: session, state: session ? "idle" : null, sessionIds: session ? [session] : [] });
  const patch = "@@ -1,2 +1,2 @@\n const b = 1;\n-const shown = amount;\n+const shown = format(amount);\n";
  const resources = {
    "resource:team": read({ members: [member(1, "开发甲", sessionId), member(2, "开发乙", uuid(201)), member(3, "还没有会话", null)] }),
    preview: { port: null, path: "/", title: "", state: "ready", message: null, external: null },
  };
  const sceneReads = {
    changes: { range: "uncommitted", base: "main", branch: "work/money", files: [{ path: "src/money.js", change: "update", added: 1, removed: 1, patch, patchTruncated: false }],
      truncated: false, asOf: at(2), tree: "tree-1", unavailable: null, undo: { available: true, turnId: "t1", files: 1, kept: [] } },
    processes: { commands: [], services: [{ pid: 1, name: "开发服务", port: 5173, since: at(1), by: "session" }], unavailable: null, asOf: at(2), check: null },
  };
  const said = { ...words("a", "开发服务开着：http://127.0.0.1:5173/pay，另一个在 http://localhost:7000"), role: "assistant", author: { kind: "agent", id: "a", label: "开发甲" } };
  const opened = () => open(t, dist, { chat: chatOf([words("q", "改一下金额的显示"), said], [turn()]), resources, sceneReads });
  const noRepository = { ...sceneReads.changes, base: null, branch: null, files: [], tree: null, unavailable: "这个会话的工作目录不是一个 Git 工作树，看不了改动" };
  const side = (page: any) => page.getByRole("region", { name: "现场" });
  const changed = (page: any) => page.locator('[data-group="src/money.js"]', { hasText: "const shown = format(amount);" });
  const to = (page: any, name: string) => page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: new RegExp(name) }).click();

  await t.test("the line of the check says it in few words, and shows what was run when pressed", async t => {
    const command = "node --import tsx --test --test-name-pattern='the manual can be read without the source checkout' apps/coordinator/test/task-methods.test.ts";
    const cases = [[{ passed: true, staleSinceChange: false }, "检查通过"], [{ passed: false, staleSinceChange: false }, "检查没过"],
      [{ passed: null, staleSinceChange: false }, "看不出过没过"], [{ passed: true, staleSinceChange: true }, "改过以后还没重跑检查"]] as const;
    for (const [check, said] of cases) {
      const { page } = await open(t, dist, { chat: chatOf([words("q", "改一下")], [turn()]), resources, sceneReads: { ...sceneReads,
        processes: { ...sceneReads.processes, check: check && { command, ...check } } } });
      await page.getByRole("button", { name: "打开右边" }).click();
      await side(page).getByText(said, { exact: true }).waitFor({ timeout: 5_000 });
      // Nothing of the command until it is asked for.
      assert.equal(await side(page).getByText(command).count(), 0, said);
      const line = side(page).getByRole("button", { name: said, exact: true });
      assert.equal(await line.count(), 1, said);
      // Narrowed, the conversation is up: the changes are a tab of the one row.
      await page.setViewportSize({ width: 760, height: 800 });
      await page.getByRole("tab", { name: "对话", selected: true }).waitFor({ timeout: 5_000 });
      await page.getByRole("tab", { name: /^改动/ }).click();
      await line.waitFor({ timeout: 5_000 });
      const [region, words_] = [await side(page).boundingBox(), await line.boundingBox()];
      assert.ok(words_!.x >= region!.x && words_!.x + words_!.width <= region!.x + region!.width, `${said} whole`);
      // And beside the conversation at the narrowest there are two sides.
      await page.setViewportSize({ width: 980, height: 800 });
      await page.getByRole("button", { name: "收起右半边" }).waitFor({ timeout: 5_000 });
      await stood(page);
      const [half, there] = [await side(page).boundingBox(), await line.boundingBox()];
      assert.ok(there!.x >= half!.x && there!.x + there!.width <= half!.x + half!.width, `${said} whole at 980`);
      await line.click();
      await side(page).getByText(command, { exact: true }).waitFor({ timeout: 5_000 });
      await line.click();
      await side(page).getByText(command, { exact: true }).waitFor({ state: "detached", timeout: 5_000 });
    }
    // On the page of one of the team no check is kept at all: that none was run is not known, and not said.
    const { page } = await opened();
    await page.getByRole("button", { name: "打开右边" }).click();
    await changed(page).waitFor({ timeout: 5_000 });
    await stood(page);
    assert.equal(await side(page).getByText(/检查|过没过/).count(), 0);
  });

  await t.test("closed to begin with; opened it has the preview, the changes and the files, and nothing that writes", async t => {
    const { page, sent } = await opened();
    assert.equal(await side(page).count(), 0);
    await page.getByRole("button", { name: "打开右边" }).click();
    await side(page).getByRole("tab", { name: /改动\s*1/, selected: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await side(page).getByRole("tab").allInnerTexts()).map(name => name.replace(/\s*\d+$/, "").trim()), ["预览", "改动", "文件"]);
    await changed(page).waitFor({ timeout: 5_000 });
    assert.equal(await side(page).getByRole("button", { name: /撤销本轮|提交并创建 PR|终端/ }).count(), 0);
    const kept = (await sent("place.write")).at(-1)!;
    assert.deepEqual([kept.page, kept.id], ["agent", uuid(11)]);
  });

  await t.test("a full path inside the agent's working directory opens the file; outside paths are plain text", async t => {
    const root = "/work/lead", path = "docs/我能帮你做什么.md", content = "统筹工作区里的说明正文";
    const reply = { ...said, body: `写好了。在统筹工作区打开 [${path}](${root}/${path})。另有 [外部说明](${root}-other/${path}) 和 [上级文件](${root}/../outside.md)。` };
    const { page, sent } = await open(t, dist, { chat: chatOf([reply], [turn()]), resources, sceneReads: {
      changes: noRepository, tree: { items: [], truncated: false, root }, file: { kind: "text", path, byteSize: 60, text: content, truncated: false },
    } });
    const file = page.getByRole("button", { name: path, exact: true });
    await file.waitFor({ timeout: 5_000 });
    assert.equal(await side(page).count(), 0, "reading a link does not open the right half");
    for (const name of ["外部说明", "上级文件"]) {
      assert.equal(await page.getByText(name, { exact: true }).isVisible(), true);
      assert.equal(await page.getByRole("button", { name, exact: true }).count() + await page.getByRole("link", { name, exact: true }).count(), 0);
    }
    await file.click();
    await side(page).getByRole("tab", { name: "文件", selected: true }).waitFor({ timeout: 5_000 });
    await side(page).getByText(content, { exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("scene.read")).filter(item => item.read.name === "file").map(item => [item.sessionId, item.read.path]), [[sessionId, path]]);
  });

  await t.test("a directory without Git starts on files and remembers a different tab when reopened", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([said], [turn()]), resources, sceneReads: { changes: noRepository } });
    const opener = page.getByRole("button", { name: "打开右边" });
    await opener.click();
    await side(page).getByRole("tab", { name: "文件", selected: true }).waitFor({ timeout: 5_000 });
    assert.equal(JSON.parse((await sent("place.write")).at(-1)!.text).tab, null, "the default is not a choice");
    await side(page).getByRole("tab", { name: "改动", exact: true }).click();
    await side(page).getByText(noRepository.unavailable, { exact: true }).waitFor({ timeout: 5_000 });
    await side(page).getByRole("button", { name: "收起右半边" }).click();
    await opener.click();
    await side(page).getByRole("tab", { name: "改动", selected: true }).waitFor({ timeout: 5_000 });
    assert.equal(JSON.parse((await sent("place.write")).at(-1)!.text).tab, "changes");
  });

  await t.test("full file links share one directory read, including on returning to the conversation", async t => {
    const root = "/work/lead";
    const reply = { ...said, body: `写好了。[说明](${root}/说明.md) 和 [清单](${root}/清单.md)。` };
    const { page, sent } = await open(t, dist, { chat: chatOf([reply], [turn()]), resources, sceneReads: { tree: { items: [], truncated: false, root } } });
    const links = () => Promise.all(["说明", "清单"].map(name => page.getByRole("button", { name, exact: true }).waitFor({ timeout: 5_000 })));
    const reads = async () => (await sent("scene.read")).filter(item => item.read.name === "tree").map(item => [item.sessionId, item.read.path]);
    await links();
    assert.deepEqual(await reads(), [[sessionId, ""]]);
    await push(page, "scene", { what: ["files"] });
    assert.deepEqual(await reads(), [[sessionId, ""]], "a file change does not reread the directory for links");
    await toToday(page);
    await to(page, "开发甲");
    await links();
    assert.deepEqual(await reads(), [[sessionId, ""]], "reopening the chat uses the cached directory");
  });

  await t.test("a saved tab wins on the first opening of a directory without Git", async t => {
    const { page } = await open(t, dist, { chat: chatOf([said], [turn()]), resources, sceneReads: { changes: noRepository },
      places: { agent: JSON.stringify({ open: false, tab: "preview" }) } });
    await page.getByRole("button", { name: "打开右边" }).click();
    await side(page).getByRole("tab", { name: "预览", selected: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("a line picked and said about goes into the agent's chat, with where it is", async t => {
    const { page, sent } = await opened();
    await page.getByRole("button", { name: "打开右边" }).click();
    await changed(page).locator("[data-gutter]").click({ timeout: 5_000 });
    const box = side(page).getByRole("textbox", { name: "对选中的说一句" });
    await box.fill("这里为什么改");
    await box.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "chat.send"), undefined, { timeout: 5_000 });
    const [message] = (await sent("chat.send")).slice(-1);
    assert.deepEqual(message.target, { seatId: uuid(11) });
    assert.match(message.content, /src\/money\.js[\s\S]*这里为什么改/);
  });

  await t.test("what was picked goes with the words of whichever box can be seen: the one by the pick, or the chat's", async t => {
    const { page, sent } = await opened();
    await page.getByRole("button", { name: "打开右边" }).click();
    const small = side(page).getByRole("textbox", { name: "对选中的说一句" }), chat = page.getByRole("textbox", { name: "给开发甲发消息" });
    const chip = page.getByRole("group", { name: "带着选中的一处" });
    const pick = () => changed(page).locator("[data-gutter]").click({ timeout: 5_000 });
    const said = async () => (await sent("chat.send")).at(-1)!.content as string;
    const sends = async (words: string) => {
      const before = (await sent("chat.send")).length;
      await chat.fill(words);
      await chat.press("Enter");
      await page.waitForFunction((count: number) => (window as any).sent.filter((item: any) => item[0] === "chat.send").length > count, before, { timeout: 5_000 });
      return said();
    };

    // Picked: the small box alone, and what the chat's box says goes without it.
    await pick();
    await small.waitFor({ timeout: 5_000 });
    assert.equal(await chip.count(), 0);
    assert.equal(await sends("另一件事"), "另一件事");
    assert.equal(await small.count(), 1);

    // Words in the small box: a press into the chat's box leaves them, and takes nothing.
    await small.fill("先别发");
    await chat.click();
    assert.equal(await chip.count(), 0);
    assert.equal(await sends("还是另一件"), "还是另一件");
    assert.equal(await small.inputValue(), "先别发");

    // Nothing in it: the press into the chat's box puts it away, and what was picked goes from there.
    await small.fill("");
    await chat.click();
    await small.waitFor({ state: "detached", timeout: 5_000 });
    await chip.waitFor({ timeout: 5_000 });
    assert.match(await sends("这里为什么改"), /^【指着·改动】[\s\S]*src\/money\.js[\s\S]*这里为什么改$/);
    await chip.waitFor({ state: "detached", timeout: 5_000 });

    // No small box on the page: on another tab, and with the right half closed, the chat's box carries it.
    await pick();
    await small.waitFor({ timeout: 5_000 });
    await side(page).getByRole("tab", { name: "文件" }).click();
    await chip.waitFor({ timeout: 5_000 });
    await side(page).getByRole("tab", { name: /改动/ }).click();
    await pick();
    await chip.waitFor({ state: "detached", timeout: 5_000 });
    await side(page).getByRole("button", { name: "收起右半边" }).click();
    await chip.waitFor({ timeout: 5_000 });
    assert.match(await sends("收起以后"), /src\/money\.js[\s\S]*收起以后$/);
  });

  await t.test("a changed file's name in the chat opens the changes at that file", async t => {
    const file = (path: string, lines: number) => ({ path, change: "update", added: lines, removed: 0, patch: `@@ -0,0 +1,${lines} @@\n${Array.from({ length: lines }, (_, n) => `+${path} line ${n}\n`).join("")}`, patchTruncated: false });
    const span = (range: string, files: unknown[]) => ({ ...sceneReads.changes, range, files });
    const touched = (path: string | null) => ({ path, kind: "update", added: 1, removed: 0 });
    const edit = { ...step(1), name: "Edit", summary: "Changed", preview: "改了几个文件", detailAvailable: false, changeTotals: { files: 6, added: 6, removed: 0 },
      files: ["src/money.js", "src/a/index.js", "src/b/index.js", "docs/old.md", "src/gone.js", null].map(touched) };
    const answer = { ...said, id: "b", nativeItemId: "b", body: "改好了 `money.js:12` 和 `src/money.js`，见[说明](docs/old.md)。`index.js` 有两个，`nothing.js` 没动，`gone.js` 又改回去了。" };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "改一下"), edit, answer], [turn()]), resources, sceneReads: { ...sceneReads,
      "changes:uncommitted": span("uncommitted", [file("big.txt", 60), file("src/money.js", 40), file("src/a/index.js", 60)]),
      "changes:branch": span("branch", [file("big.txt", 60), file("docs/old.md", 60)]) } });
    const named = (name: string) => page.getByRole("button", { name, exact: true });
    await named("src/money.js").waitFor({ timeout: 5_000 });
    for (const name of ["index.js", "nothing.js"]) assert.equal(await named(name).count(), 0, name);

    const list = side(page).getByRole("region", { name: "改了哪些行" });
    const head = (path: string) => side(page).locator("button[aria-expanded]").filter({ has: page.getByTitle(path, { exact: true }) });
    const atTop = async (path: string) => {
      await page.waitForFunction((wanted: string) => {
        const region = document.querySelector('[aria-label="改了哪些行"]'), header = [...document.querySelectorAll('[aria-label="现场"] button[aria-expanded]')].find(item => item.querySelector("[title]")?.getAttribute("title") === wanted);
        return !!region && !!header && Math.abs(header.getBoundingClientRect().top - region.getBoundingClientRect().top) < 2;
      }, path, { timeout: 5_000 });
    };
    const scrollAway = () => list.evaluate((element: Element) => { element.scrollTop = 0; });

    await named("money.js:12").click();
    await side(page).getByRole("tab", { name: /改动/, selected: true }).waitFor({ timeout: 5_000 });
    await atTop("src/money.js");
    await scrollAway();
    await named("money.js:12").click();
    await atTop("src/money.js");
    // Folded, it is opened.
    await head("src/money.js").click();
    assert.equal(await head("src/money.js").getAttribute("aria-expanded"), "false");
    await scrollAway();
    await named("src/money.js").press("Enter");
    await atTop("src/money.js");
    assert.equal(await head("src/money.js").getAttribute("aria-expanded"), "true");

    // Only in the branch: that span is turned to.
    await named("说明").click();
    await side(page).getByRole("button", { name: "看哪些改动：这条分支的" }).waitFor({ timeout: 5_000 });
    await atTop("docs/old.md");

    // In neither: it is said, and nothing else is gone to.
    await named("gone.js").click();
    await side(page).getByRole("status").filter({ hasText: "现在的改动里没有 gone.js" }).waitFor({ timeout: 5_000 });

    // The lines of a step: each file of it; one outside the project only opens the changes.
    await side(page).getByRole("button", { name: "收起右半边" }).click();
    await page.getByRole("button", { name: /改了 6 个文件/ }).click();
    await page.getByRole("button", { name: /改了几个文件/ }).click();
    const row = page.getByRole("listitem").getByRole("button", { name: /src\/a\/index\.js/ });
    await row.click();
    await atTop("src/a/index.js");
    await side(page).getByRole("button", { name: "收起右半边" }).click();
    await page.getByRole("button", { name: /项目外的文件/ }).click();
    await side(page).getByRole("tab", { name: /改动/, selected: true }).waitFor({ timeout: 5_000 });
    assert.equal(await side(page).getByText("现在的改动里没有").count(), 0);

    // Where there is no right half, a name is only a name.
    await to(page, "还没有会话");
    await page.getByText("改好了").waitFor({ timeout: 5_000 });
    assert.equal(await named("src/money.js").count(), 0);
    assert.equal(await named("money.js:12").count(), 0);
  });

  await t.test("a name that can be pressed looks it; a step of one file opens the changes from the name and unfolds from anywhere else", async t => {
    const edit = { ...step(1), name: "Edit", summary: "Changed", preview: "1 个文件 · money.js", detailAvailable: false, changeTotals: { files: 1, added: 1, removed: 0 },
      files: [{ path: "src/money.js", kind: "update", added: 1, removed: 0 }] };
    const answer = { ...said, id: "b", nativeItemId: "b", body: "改好了 `src/money.js`，`nothing.js` 没动。" };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "改一下"), edit, answer], [turn()]), resources, sceneReads });
    const main = page.locator("main"), inAnswer = main.getByRole("button", { name: "src/money.js", exact: true });
    await inAnswer.waitFor({ timeout: 5_000 });
    // Underlined, and not in blue: the name that opens nothing is not.
    const underlined = (name: string) => main.locator("code").filter({ hasText: name }).evaluate((element: Element) => {
      for (let at: Element | null = element; at && at.tagName !== "MAIN"; at = at.parentElement) if (getComputedStyle(at).textDecorationLine.includes("underline")) return true;
      return false;
    });
    assert.deepEqual([await underlined("src/money.js"), await underlined("nothing.js")], [true, false]);
    assert.equal(await inAnswer.locator("svg").count(), 1);

    await page.getByRole("button", { name: /改了 1 个文件/ }).click();
    const row = main.getByRole("button", { name: "完成：改 1 个文件" }), name = main.getByRole("button", { name: "money.js", exact: true });
    await name.click();
    await side(page).getByRole("tab", { name: /改动/, selected: true }).waitFor({ timeout: 5_000 });
    assert.equal(await row.getAttribute("aria-expanded"), "false");
    await side(page).getByRole("button", { name: "收起右半边" }).click();
    await row.click();
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    await main.getByRole("listitem").getByRole("button", { name: /src\/money\.js/ }).waitFor({ timeout: 5_000 });
    assert.equal(await side(page).count(), 0);
  });

  await t.test("a command that patched a file before it went on is told by its own line, with the file beside it; a patch that did not go in is said", async t => {
    const line = (n: number, preview: string, more: object) => ({ ...step(n), nativeKind: "commandExecution", name: "Command", summary: "Command", preview, state: "completed", exitCode: 0, detailAvailable: true, ...more });
    const mixed = line(1, "lsof -ti :8080", { files: [{ path: "src/money.js", kind: "update", added: 2, removed: 1 }], changeTotals: { files: 1, added: 2, removed: 1 } }), lost = line(2, "npm test", { patch: "failed" });
    const { page } = await open(t, dist, { chat: chatOf([words("q", "改一下"), mixed, lost, { ...said, id: "b", nativeItemId: "b", body: "好了" }], [turn()]), resources, sceneReads });
    const main = page.locator("main");
    await main.getByRole("button", { name: /跑了 2 条命令，改了 1 个文件/ }).click();
    const first = main.getByRole("button", { name: /lsof -ti :8080/ }), second = main.getByRole("button", { name: /npm test/ });
    await first.waitFor({ timeout: 5_000 });
    assert.match((await first.textContent())!, /完成：运行lsof -ti :8080改了 1 个文件\+2 −1/);
    assert.match((await second.textContent())!, /完成：运行npm test补丁没打上/);
    assert.equal(await main.getByRole("button", { name: "money.js", exact: true }).count(), 0);
  });

  await t.test("another agent and back: the right half is as it was left, and each has its own", async t => {
    const { page } = await opened();
    await page.getByRole("button", { name: "打开右边" }).click();
    await side(page).getByRole("tab", { name: "文件" }).click();
    await to(page, "开发乙");
    await page.getByRole("button", { name: "打开右边" }).waitFor({ timeout: 5_000 });
    assert.equal(await side(page).count(), 0);
    await to(page, "开发甲");
    await side(page).getByRole("tab", { name: "文件", selected: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("an address of this machine pressed in the chat is shown in the preview, not handed to the browser", async t => {
    const { page, sent } = await opened();
    await page.getByRole("link", { name: "http://127.0.0.1:5173/pay" }).click();
    await side(page).getByRole("tab", { name: "预览", selected: true }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go"), undefined, { timeout: 5_000 });
    const [went] = (await sent("preview.go")).slice(-1);
    assert.deepEqual([went.sessionId, went.port, went.path], [sessionId, 5173, "/pay"]);
    // One that is in no list of the services is asked for all the same: the service says whether it may be seen.
    await page.getByRole("link", { name: "http://localhost:7000" }).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.show" && item[1].port === 7000), undefined, { timeout: 5_000 });
    assert.deepEqual(await sent("external.open"), []);
  });

  await t.test("what drops from the head lies over the page: the preview is put out of its way first, and comes back", async t => {
    const { page, sent } = await opened();
    await page.getByRole("button", { name: "打开右边" }).click();
    await side(page).getByRole("tab", { name: "预览" }).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.show"), undefined, { timeout: 5_000 });
    const shown = (await sent("preview.show")).length;
    await page.locator('main header button[aria-haspopup="true"]').click();
    await page.getByRole("region", { name: "进度" }).waitFor({ timeout: 5_000 });
    assert.ok((await sent("preview.hide")).length, "the preview still lies over the list");
    await page.keyboard.press("Escape");
    await page.waitForFunction((before: number) => (window as any).sent.filter((item: any) => item[0] === "preview.show").length > before, shown, { timeout: 5_000 });
  });

  await t.test("where there is no right half, the address is answered as before", async t => {
    const { page, sent } = await opened();
    await to(page, "还没有会话");
    await page.getByRole("link", { name: "http://127.0.0.1:5173/pay" }).click();
    await page.getByRole("alert").filter({ hasText: "打不开：只打开 https 链接" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "打开右边" }).count(), 0);
    assert.deepEqual(await sent("preview.go"), []);
  });
});

/** A white PNG with a dark band, made here. */
function png(width: number, height: number): number[] {
  const rows = Buffer.alloc((width * 3 + 1) * height, 235);
  for (let y = 0; y < height; y += 1) { rows[y * (width * 3 + 1)] = 0; if (y > height / 2 && y < height / 2 + height / 8) rows.fill(30, y * (width * 3 + 1) + 1, (y + 1) * (width * 3 + 1)); }
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE(crc32(body)); return Buffer.concat([head, body, tail]); };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return [...Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))])];
}

test("the desktop chat: a picture it sent opens large, to be zoomed, gone through, copied and kept; a press beside it closes", { skip, timeout: 60_000 }, async t => {
  const dist = await pages();
  const picture = (name: string, n: number, width: number, height: number) => ({ mediaId: uuid(80 + n), kind: "image", state: "stored", name, width, height, byteSize: 2048, reason: null });
  const said = { ...words("a", "两张：\n\n![窄屏](login-390.png) ![宽屏](login-1280.png)"), role: "assistant", author: { kind: "agent", id: "a", label: "开发甲" },
    media: [picture("login-390.png", 1, 390, 1600), picture("login-1280.png", 2, 1280, 720)] };
  const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "发图"), said], [turn()]), media: { [uuid(81)]: png(390, 1600), [uuid(82)]: png(1280, 720) } });
  const main = page.getByRole("main"), thumb = main.getByRole("button", { name: "放大 窄屏" });
  await thumb.click();
  const over = page.getByRole("dialog", { name: "窄屏" });
  await over.locator("[data-picture-stage] img").waitFor({ timeout: 5_000 });
  await over.getByText("390 × 1600").waitFor();
  await over.getByText("2 KB").waitFor();
  assert.doesNotMatch(await over.innerText(), /\.png/, "called what the author wrote, not by its file name");
  const percent = async () => Number.parseInt(await over.getByLabel("现在的大小").innerText(), 10);
  const fit = await percent();
  assert.ok(fit < 100);
  await over.getByRole("button", { name: "放大" }).click();
  assert.ok(await percent() > fit);
  // Dragged off the picture and let go on the dark beside it: not a press that closes. Nor is one begun on the line of tools.
  const image = await over.locator("[data-picture-stage] img").boundingBox(), stage = await over.locator("[data-picture-stage]").boundingBox();
  await page.mouse.move(image!.x + image!.width / 2, Math.max(image!.y, stage!.y) + 40); await page.mouse.down();
  await page.mouse.move(30, 400, { steps: 8 }); await page.mouse.up();
  const named = await over.getByText("390 × 1600").boundingBox();
  await page.mouse.move(named!.x + 2, named!.y + named!.height / 2); await page.mouse.down();
  await page.mouse.move(30, 400, { steps: 4 }); await page.mouse.up();
  assert.equal(await over.count(), 1);
  // Tab goes round inside; the arrows go through the pictures; each opens fitted.
  for (let n = 0; n < 12; n += 1) { await page.keyboard.press("Tab"); assert.ok(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"))); }
  await page.keyboard.press("ArrowRight");
  const next = page.getByRole("dialog", { name: "宽屏" });
  await next.getByText("1280 × 720").waitFor();
  await next.getByText("2 / 2").waitFor();
  await next.locator("[data-picture-stage] img").waitFor();
  await next.getByRole("button", { name: "复制" }).click();
  await next.getByRole("status").filter({ hasText: "已复制" }).waitFor();
  const [copied] = await sent("picture.copy");
  assert.ok(Object.keys(copied.png).length > 100);
  await next.getByRole("button", { name: "存一份" }).click();
  await next.getByText("存到下载了").waitFor();
  const [kept] = await sent("picture.save");
  assert.deepEqual([kept.name, Object.keys(kept.bytes).length], ["login-1280.png", png(1280, 720).length]);
  await next.getByRole("button", { name: "在访达里看" }).click();
  assert.equal((await sent("picture.reveal")).length, 1);
  await page.keyboard.press("ArrowLeft");
  await over.waitFor();
  // Esc closes and focus goes back to the picture it was opened from.
  await page.keyboard.press("Escape");
  await over.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "放大 窄屏");
  // The box takes the focus back a moment after a press. Where Esc gets in first, as on a busy machine, the picture keeps it.
  await thumb.click();
  await over.locator("[data-picture-stage] img").waitFor();
  assert.equal(await over.getByRole("button", { name: "放大" }).evaluate(async (button: HTMLElement) => {
    button.focus();
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await new Promise(done => setTimeout(done));
    return document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName;
  }), "放大 窄屏");
  // A press beside the picture closes too.
  await thumb.click();
  await over.locator("[data-picture-stage] img").waitFor();
  await page.mouse.click(30, 400);
  await over.waitFor({ state: "detached" });
});
