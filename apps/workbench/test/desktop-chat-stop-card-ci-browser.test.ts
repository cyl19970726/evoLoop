// Where a stop is said on the desktop client, and its one button: on the card while the card's head can be seen, in the box when it cannot.
// See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, sessionKey, at, read, step, words, turn, chatOf, stood, open, pages, gate, stopped, failedChat, push, pass, toToday } from "./desktop-pages-harness";

const goOn = "接着刚才停下的地方做完。";
const recoveryKey = `resource:recovery:${sessionId}`;
const held = (hold: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: true, ...hold }, ...more });
/** Enough said before the stop for the card at the end to be scrolled out of sight. */
const longChat = () => {
  const stoppedOne = failedChat(), [segment] = stoppedOne.segments;
  const before = Array.from({ length: 40 }, (_, n) => words(`w${n}`, `第 ${n} 句话在这里`, "t0"));
  return { ...stoppedOne, segments: [{ ...segment!, entries: [...before, ...segment!.entries], turns: [turn({ id: "t0" }), ...segment!.turns] }] };
};
const card = (page: any) => page.getByRole("region", { name: "这一轮停了" });
const form = (page: any) => page.locator("form");
const goButtons = (page: any) => page.getByRole("button", { name: "接着做", exact: true });
/** Where the one button is, once nothing is on its way. */
const where = async (page: any) => ({ all: await goButtons(page).count(), card: await card(page).getByRole("button", { name: "接着做", exact: true }).count(), box: await form(page).getByRole("button", { name: "接着做", exact: true }).count() });
const inBox = (page: any) => form(page).getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 3_000 });
const inCard = (page: any) => card(page).getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 3_000 });
const wheel = async (page: any, by: number) => {
  const box = (await page.getByRole("region", { name: "对话" }).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, by);
};

test("the desktop pages: the one button of a stop", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("on the card while its head is in sight, in the box when it is not, never both; nothing is written above the box", async t => {
    const { page, sent } = await open(t, dist, { chat: longChat(), recovery: stopped(true) });
    await card(page).getByRole("heading", { name: "连不上模型" }).waitFor({ timeout: 5_000 });
    await page.locator("main header").getByRole("button", { name: "停住了：连不上模型" }).waitFor({ timeout: 5_000 });
    await inCard(page);
    assert.deepEqual(await where(page), { all: 1, card: 1, box: 0 });
    assert.equal(await form(page).getByText(/停住|停下了|先排着/).count(), 0, "nothing about the stop by the box");
    // Far enough that the card's head has left, and then so far that the list no longer draws the card at all.
    for (const by of [-500, -4_000]) {
      await wheel(page, by);
      await inBox(page);
      assert.deepEqual(await where(page), { all: 1, card: 0, box: 1 }, `scrolled ${by}`);
    }
    await page.getByRole("button", { name: "回到最新" }).click();
    await inCard(page);
    assert.deepEqual(await where(page), { all: 1, card: 1, box: 0 });
    // From the box it does what it does on the card: releases, then says go on.
    await wheel(page, -4_000);
    await inBox(page);
    await stood(page);
    await form(page).getByRole("button", { name: "接着做", exact: true }).click();
    await page.waitForFunction(() => (window as any).sent.some(([name, value]: [string, any]) => name === "command.run" && value.command.type === "runtime.session.recovery.resume"), undefined, { timeout: 5_000 });
    assert.equal((await sent("command.run")).length, 1);
  });

  await t.test("a press that does not go through says why where the button is: above the box", async t => {
    const { page } = await open(t, dist, { chat: longChat(), recovery: stopped(true) });
    await inCard(page);
    await wheel(page, -4_000);
    await inBox(page);
    await page.evaluate("window.refuse = { code: 'OFFLINE', message: '现在连不上服务，没有发送。' }");
    await stood(page);
    await form(page).getByRole("button", { name: "接着做", exact: true }).click();
    await form(page).getByRole("alert").filter({ hasText: "没能让它接着做：现在连不上服务，没有发送。" }).waitFor({ timeout: 5_000 });
  });

  // Both buttons of a stopped Turn's card say something for the person, and neither is kept by a machine that cannot reach the service.
  for (const [name, scene, content] of [
    ["接着做", { chat: chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "interrupted" })], { session: "blocked" }), recovery: { gate: gate("blocked"), hold: null, onWords: true } }, goOn],
    ["换一种办法", { chat: failedChat(), recovery: { gate: gate("open"), hold: null } }, "换一种办法做，先用一句话说打算怎么做。"],
  ] as const) await t.test(`${name} with the service out of reach: the press says the words did not go, and can be made again`, async t => {
    const { page, sent } = await open(t, dist, scene);
    const button = card(page).getByRole("button", { name, exact: true });
    const lost = card(page).getByRole("alert").filter({ hasText: "连不上服务，没发出去。" });
    const off = () => button.evaluate((element: Element) => element.getAttribute("aria-disabled") === "true" || (element as HTMLButtonElement).disabled);
    const said = async () => (await sent("chat.send")).map(one => one.content);
    await button.waitFor({ timeout: 5_000 });
    await push(page, "link", { state: "offline", since: at(1), heardAt: at(1) });
    await page.evaluate("window.fails = { 'chat.send': { code: 'OFFLINE', message: '现在连不上服务，没有发送，草稿还在。' } }");
    await stood(page);
    await button.click();
    await lost.waitFor({ timeout: 5_000 });
    assert.equal(await off(), false, "can be pressed again");
    assert.equal(await form(page).getByRole("alert").count(), 0, "said where the button is, once");
    // Reached again: the sentence goes by itself. Pressed twice before the answer comes, the words are said once.
    await page.evaluate("window.fails = null; window.hold = true");
    await push(page, "link", { state: "online", chat: true });
    await lost.waitFor({ state: "detached", timeout: 3_000 });
    // The card is shorter without the sentence, and takes no press for a moment after that.
    await stood(page);
    await button.click();
    await page.waitForFunction(() => (window as any).sent.filter(([name]: [string]) => name === "chat.send").length === 2, undefined, { timeout: 3_000 });
    assert.equal(await off(), true, "dim while the answer is on its way");
    await stood(page);
    await button.click({ force: true });
    await page.evaluate("window.answer({})");
    await stood(page);
    assert.deepEqual(await said(), [content, content]);
    assert.equal(await off(), true, "kept: not to be said again");
  });

  await t.test("another reason a press does not go through is the service's own sentence", async t => {
    const chat = chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "interrupted" })], { session: "blocked" });
    const { page } = await open(t, dist, { chat, recovery: { gate: gate("blocked"), hold: null, onWords: true } });
    await inCard(page);
    await page.evaluate("window.fails = { 'chat.send': { code: 'INVALID_REQUEST', message: '这里不能发消息。' } }");
    await stood(page);
    await card(page).getByRole("button", { name: "接着做", exact: true }).click();
    await card(page).getByRole("alert").filter({ hasText: "这里不能发消息。" }).waitFor({ timeout: 5_000 });
  });

  await t.test("somebody else asked for the stop: the card says it was stopped; where nobody did, that it broke off", async t => {
    for (const [halted, title] of [[true, "这一轮被停掉了"], [false, "这一轮没做完就中断了"]] as const) {
      const chat = chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "interrupted" })], { session: "blocked" });
      const { page } = await open(t, dist, { chat, recovery: { gate: { ...gate("blocked"), causeState: "interrupted", failureCategory: null }, halted, causeTaskId: null, hold: null } });
      await card(page).getByRole("heading", { name: title }).waitFor({ timeout: 5_000 });
    }
  });

  const theirs = { role: "assistant", author: { kind: "session", id: "s", label: "开发甲" } };
  const edit = (n: number, paths: string[], more: Record<string, unknown> = {}) => ({ ...step(n), nativeKind: "fileChange", name: "File change", preview: `${paths.length} 个文件`, exitCode: null, files: paths.map(path => ({ path, kind: "update", added: 3, removed: 1 })), changeTotals: { files: paths.length, added: 6, removed: 2 }, ...more });
  const missed = { ...step(1), nativeKind: "commandExecution", preview: "cat notes/plan.md", state: "failed", exitCode: 1 };
  const plan = (...steps: string[]) => ({ ...step(9), id: "plan:t1", nativeItemId: null, nativeKind: "turnPlanUpdated", kind: "plan", label: "Plan", body: steps.map((each, index) => `${index + 1}. ${each}`).join("\n"), state: "running" });
  const lines = (page: any) => card(page).getByRole("list", { name: "做到哪了" }).getByRole("listitem").evaluateAll((items: Element[]) => items.map(item => [item.querySelector("[role=img]")!.getAttribute("aria-label"), ...[...item.querySelectorAll("p")].map(line => line.textContent)]));
  const shot = async (page: any, name: string) => { if (process.env.EVOLOOP_STOP_SHOTS) { await stood(page); await page.screenshot({ path: `${process.env.EVOLOOP_STOP_SHOTS}/${name}.png` }); } };

  await t.test("one's own stop: what it had listed, ticked as far as it got; where it stopped; the files it changed; no command; and the button says go on", async t => {
    const listing = plan("[completed] 纸面排成 A4 横版", "[inProgress] 加打印按钮", "[pending] 核对打印出来的样子");
    const entries = [words("q", "订单页加一个打印版，A4 横着放"), { ...listing, body: `先只改样式，不动数据\n${listing.body}` }, { ...words("a", "先把纸面排成 A4 横版，再加打印按钮。"), ...theirs }, missed, edit(2, ["shop/print.css"]), edit(3, ["shop/pages/orders.html"], { state: "unknown" })];
    const { page, sent } = await open(t, dist, { chat: chatOf(entries, [turn({ state: "interrupted", diffSummary: { filesChanged: 2, added: 6, removed: 2, truncated: false } })], { session: "blocked" }), recovery: { gate: gate("blocked"), hold: null, onWords: true } });
    await card(page).getByRole("heading", { name: "你让它停下了", exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await lines(page), [["做完了", "纸面排成 A4 横版"], ["停在这里", "加打印按钮", "停在改 orders.html，可能只改了一半"], ["还没做", "核对打印出来的样子"]]);
    assert.equal(await card(page).getByText(/cat notes|shop\/|先把纸面/).count(), 0, "no command, no path, and not again what stands above");
    const conversation = page.getByRole("region", { name: "对话" }), listed = conversation.getByRole("region", { name: "计划" });
    assert.equal(await listed.getByRole("listitem").count(), 0, "its list is on the card only");
    assert.equal((await listed.innerText()).replace(/\s+/g, " ").trim(), "计划 先只改样式，不动数据", "what it wrote beside its steps stays where it was");
    // In the folded line only the count of what did not come off is of another colour than the words.
    const folded = page.getByRole("button", { name: /1 步没成/ });
    assert.deepEqual(await folded.locator("span").evaluateAll((spans: Element[]) => [...new Set(spans.map(span => getComputedStyle(span).color))]).then((colors: string[]) => colors.length), 2);
    await card(page).getByRole("button", { name: "换一种办法", exact: true }).waitFor({ timeout: 3_000 });
    await shot(page, "own-stop");
    await card(page).getByRole("button", { name: "改了 2 个文件" }).click();
    await page.getByRole("tab", { name: /改动/ }).and(page.locator("[aria-selected=true]")).waitFor({ timeout: 3_000 });
    await inCard(page);
    await stood(page);
    await card(page).getByRole("button", { name: "接着做", exact: true }).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map(said => said.content), [goOn]);
    assert.equal((await sent("command.run")).length, 0, "nothing is released");
    // It goes on: that card is history, one line, and the list stands in the conversation again, as a line that unfolds.
    const next = [{ ...words("q2", goOn, "t2"), occurredAt: at(6) }, { ...step(8, "t2"), state: "running", exitCode: null, occurredAt: at(7) }];
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([...entries, ...next], [turn({ state: "interrupted" }), turn({ id: "t2", state: "running", startedAt: at(6), completedAt: null })], { session: "working" })) });
    await listed.getByRole("button", { name: "列了计划，3 步" }).click();
    await listed.getByRole("listitem").first().waitFor({ timeout: 3_000 });
    assert.equal((await card(page).innerText()).trim(), "这一轮没做完就中断了");
  });

  await t.test("one's own stop with nothing listed: the last it said and where it stopped, and nothing made up of what is left", async t => {
    const chat = chatOf([words("q", "贺卡上的字太浅了，换深一点"), { ...words("a", "看过了。\n\n颜色换成**深绿**了，正在看印出来清不清楚。"), ...theirs }, edit(2, ["shop/card.css"]), { ...step(3), nativeKind: "commandExecution", preview: "node print.mjs", state: "failed", exitCode: -1 }], [turn({ state: "interrupted" })], { session: "blocked" });
    const { page } = await open(t, dist, { chat, recovery: { gate: gate("blocked"), hold: null, onWords: true } });
    await card(page).getByRole("heading", { name: "你让它停下了", exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await lines(page), [["停在这里", "颜色换成深绿了，正在看印出来清不清楚。", "停在跑一条命令，没跑完"]]);
    assert.equal(await page.getByText(/没成/).count(), 0, "the command it was stopped at did not fail");
    await card(page).getByRole("button", { name: "改了 1 个文件" }).waitFor({ timeout: 3_000 });
    await shot(page, "own-stop-no-list");
  });

  const totals = () => chatOf([words("q", "把上个月的订单按花种算个总数"), plan("[completed] 读上个月的订单", "[inProgress] 按花种归类", "[pending] 算总数", "[pending] 跟账本对一遍"), { ...words("a", "订单读完了，正在按花种归类。"), ...theirs }, missed, edit(2, ["report/total-by-flower.csv"], { state: "unknown" })],
    [turn({ state: "failed", failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });
  await t.test("the connection broke: why, how far it had got, and the model's own words for whoever asks", async t => {
    const { page } = await open(t, dist, { chat: totals(), recovery: stopped(true) });
    await card(page).getByRole("heading", { name: "连不上模型", exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await lines(page)).map(line => line[0]), ["做完了", "停在这里", "还没做", "还没做"]);
    for (const name of ["接着做", "换一种办法", "改了 1 个文件"]) await card(page).getByRole("button", { name, exact: true }).waitFor({ timeout: 3_000 });
    await shot(page, "broke-off");
    const more = card(page).getByRole("button", { name: "看详情" });
    assert.equal(await card(page).getByText("stream disconnected").count(), 0);
    await stood(page); await more.click(); await card(page).getByText("stream disconnected").waitFor({ timeout: 3_000 });
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    // The card has just grown: it takes no press until it has stood still for a moment (settle.ts).
    await stood(page); await more.click(); await card(page).getByText("stream disconnected").waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("done another way where it takes a release: that comes first, and then only what this button says; refused, nothing is said", async t => {
    const { page, sent } = await open(t, dist, { chat: totals(), recovery: stopped(true) });
    const other = card(page).getByRole("button", { name: "换一种办法", exact: true }), on = card(page).getByRole("button", { name: "接着做", exact: true });
    const said = async () => (await sent("chat.send")).map(one => one.content), turns = (button: any) => button.locator("svg").count();
    await other.waitFor({ timeout: 5_000 }); await stood(page);
    await page.evaluate("window.refuse = { code: 'SESSION_BUSY', message: 'busy' }"); await other.click();
    await card(page).getByRole("alert").filter({ hasText: "还有没结束的运行，现在放不了。" }).waitFor({ timeout: 3_000 });
    assert.deepEqual(await said(), []);
    await page.evaluate("window.refuse = null; window.slow = true"); await stood(page); await other.click();
    await page.waitForFunction(() => (window as any).sent.filter(([name]: [string]) => name === "command.run").length === 2, undefined, { timeout: 3_000 });
    assert.deepEqual([await on.getAttribute("aria-disabled"), await other.getAttribute("aria-disabled")], ["true", "true"]);
    assert.deepEqual([await turns(on), await turns(other)], [0, 1], "the mark turns on the one that was pressed");
    assert.deepEqual(await said(), [], "not before it is let go");
    await page.evaluate(`window.answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() })`);
    await card(page).getByText("可以接着做了，正在按顺序送出。").waitFor({ timeout: 3_000 }); await page.waitForTimeout(300);
    assert.deepEqual(await said(), ["换一种办法做，先用一句话说打算怎么做。"]);
  });

  await t.test("out of quota: what to do, and no button; once there is quota again the button is there, as the card said", async t => {
    const { page } = await open(t, dist, { chat: totals(), recovery: held({ code: "PROVIDER_HELD", canRelease: false, pausedFor: "quota" }) });
    await card(page).getByRole("heading", { name: "额度用完了", exact: true }).waitFor({ timeout: 5_000 });
    await card(page).getByText("充值，或者等额度恢复。恢复了，这里会出现“接着做”", { exact: true }).waitFor({ timeout: 3_000 });
    for (const name of ["接着做", "换一种办法"]) assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0, name);
    assert.equal((await lines(page)).length, 4);
    await shot(page, "no-quota");
    // Who may not set it going is not promised a button.
    await push(page, "resource:me", read({ mayRelease: false, mayMessage: true }));
    await card(page).getByText("充值，或者等额度恢复", { exact: true }).waitFor({ timeout: 3_000 });
    await push(page, "resource:me", read({ mayRelease: true, mayMessage: true }));
    await push(page, recoveryKey, read(held({})));
    await inCard(page);
    await card(page).getByRole("button", { name: "换一种办法", exact: true }).waitFor({ timeout: 3_000 });
    assert.equal(await card(page).getByText(/等额度恢复/).count(), 0);
  });

  await t.test("on its way back it is not said to have stopped anywhere: its list stays where it was in the conversation", async t => {
    const { page } = await open(t, dist, { chat: totals(), recovery: held({ canRelease: false, recovers: true }) });
    await card(page).getByRole("heading", { name: "正在接上" }).waitFor({ timeout: 5_000 });
    assert.equal(await card(page).getByRole("list").count(), 0);
    await page.getByRole("region", { name: "对话" }).getByRole("region", { name: "计划" }).waitFor({ timeout: 3_000 });
  });

  await t.test("an old service: the button stands there, takes no press, and says why to the keyboard too", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: held({ canRelease: null }) });
    await inCard(page);
    const button = card(page).getByRole("button", { name: "接着做", exact: true });
    assert.equal(await button.getAttribute("aria-disabled"), "true");
    assert.equal(await button.evaluate((element: Element) => document.getElementById(element.getAttribute("aria-describedby")!)!.textContent), "服务版本旧，要先升级");
    assert.equal(await card(page).getByRole("button", { name: "换一种办法" }).count(), 0, "nor is another way offered");
    await button.focus();
    assert.equal(await button.evaluate((element: Element) => element === document.activeElement), true, "the keyboard reaches it");
    await page.keyboard.press("Enter");
    await stood(page);
    assert.equal((await sent("command.run")).length, 0);
  });

  await t.test("what comes back by itself says only that it is on its way; without the service's mark, the service's sentence", async t => {
    const sentence = "模型服务一时没有容量，会话暂停着，会自动恢复。";
    const { page } = await open(t, dist, { chat: failedChat(), recovery: held({ reason: sentence, canRelease: false }) });
    await card(page).getByText("模型服务一时没有容量，它暂停着，会自动恢复。").waitFor({ timeout: 5_000 });
    assert.equal(await goButtons(page).count(), 0);
    await push(page, recoveryKey, read(held({ reason: sentence, canRelease: false, recovers: true })));
    await card(page).getByRole("heading", { name: "正在接上" }).waitFor({ timeout: 5_000 });
    assert.equal(await goButtons(page).count(), 0);
    assert.equal(await page.getByText(/停住|停下了/).count(), 0, "it is not said to have stopped, on the card or at the head");
  });

  await t.test("beside its name the sidebar says what the head says: on its way, and no red dot", async t => {
    const team = read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] }] });
    const { page } = await open(t, dist, { chat: failedChat(), recovery: held({ canRelease: false, recovers: true }), resources: { "resource:team": team } });
    const row = page.getByRole("button", { name: /^开发甲\s*正在接上$/ });
    await row.waitFor({ timeout: 5_000 });
    assert.doesNotMatch(await row.locator("span[aria-hidden='true']").first().getAttribute("class") ?? "", /destructive/);
  });

  await t.test("why it stands not read yet: only the mark that turns, and after ten seconds why it stopped", async t => {
    const { page } = await open(t, dist, { chat: failedChat(), recovery: { gate: gate("blocked"), hold: null, unread: true }, clock: "2026-01-01T09:00:00Z" });
    await card(page).getByRole("img", { name: "正在读" }).waitFor({ timeout: 5_000 });
    assert.equal(await card(page).getByRole("heading").innerText(), "");
    await pass(page, 10_000);
    await card(page).getByRole("heading", { name: "连不上模型" }).waitFor({ timeout: 3_000 });
    assert.equal(await goButtons(page).count(), 0);
  });

  await t.test("while it works the head says what it is doing; on its way is said only when it is not working", async t => {
    const running = chatOf([words("q", "把导出跑过"), { ...step(1), state: "running", exitCode: null, durationMs: null }], [turn({ state: "running", completedAt: null })], { session: "working" });
    const { page } = await open(t, dist, { chat: running, recovery: { gate: gate("message_pending"), hold: null }, clock: at(3) });
    const head = page.locator("main header");
    await head.getByRole("button", { name: /step 1，已 3 分钟/ }).waitFor({ timeout: 5_000 });
    assert.equal(await head.getByText("正在接上").count(), 0);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "interrupted" })], { session: "blocked" })) });
    await head.getByRole("button", { name: "正在接上" }).waitFor({ timeout: 5_000 });
  });

  await t.test("held with no stopped Turn: a card of its own, above the words that wait, with the button when something can be pressed", async t => {
    const waiting = { ...words("message:m1", "再看一下日志"), state: "pending", turnId: null, occurredAt: at(5), blockedCode: "SESSION_BLOCKED", blockedReason: "x" };
    const chat = chatOf([words("q", "把导出跑过"), { ...words("a", "导出跑过了。"), role: "assistant", author: { kind: "session", id: "s", label: "开发甲" } }, waiting], [turn()], { session: "blocked" });
    const { page } = await open(t, dist, { chat, recovery: { gate: gate("blocked"), hold: null, unread: true } });
    const stopCard = page.getByRole("region", { name: "停住了" });
    // Not read yet: the mark that turns, and no card drawn round nothing.
    await page.getByRole("img", { name: "正在读" }).waitFor({ timeout: 5_000 });
    assert.equal(await stopCard.count(), 0);
    await push(page, recoveryKey, read(held({ code: "PROVIDER_HELD", canRelease: false, pausedFor: "quota" })));
    await stopCard.getByRole("heading", { name: "额度用完" }).waitFor({ timeout: 5_000 });
    assert.equal(await goButtons(page).count(), 0);
    await push(page, recoveryKey, read(held({})));
    await stopCard.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await goButtons(page).count(), 1);
    assert.ok((await stopCard.boundingBox())!.y < (await page.getByText("再看一下日志").boundingBox())!.y, "what waits stands under the card");
  });

  await t.test("words the model has no room for: one card under them says which try it was and when the next is, with nothing to press; after the last one, how many there were, and the button", async t => {
    const origin = { kind: "message", id: "m1", operationId: uuid(71), label: null, taskId: null, taskRevisionId: null }, failure = { category: "rate_limited", summary: "x", message: "429 too many requests" };
    // Each try is a Turn, and brings the words again.
    const said = (n: number, more: object) => ({ ...words("message:m1", "把导出跑过", `t${n}`), nativeItemId: `q${n}`, occurredAt: at(n * 5), origin, ...more });
    const tries = (count: number, more: object, session = "idle") => chatOf(Array.from({ length: count }, (_, n) => said(n + 1, more)),
      Array.from({ length: count }, (_, n) => turn({ id: `t${n + 1}`, state: "failed", failure, origin, startedAt: at(n * 5 + 5), completedAt: at(n * 5 + 6) })), { session });
    const waits = { state: "pending", blockedCode: "RATE_LIMITED", blockedReason: "RATE_LIMITED: 模型服务暂时没有容量（第 2 次，最多再试 12 次），5 分钟后自动重发，不用处理。", retryAt: new Date(Date.parse(at(20)) + 20_000).toISOString() };
    const { page } = await open(t, dist, { chat: tries(2, waits), clock: at(17) });
    await card(page).getByRole("heading", { name: "被模型服务限流了", exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await card(page).count(), 1, "one card for all the tries");
    await card(page).getByText("第 2 次没成，16:20 再试", { exact: true }).waitFor({ timeout: 3_000 });
    const mine = page.getByText("把导出跑过", { exact: true }), back = page.getByRole("button", { name: "撤回", exact: true });
    assert.equal(await mine.count(), 1);
    assert.ok((await mine.boundingBox())!.y < (await card(page).boundingBox())!.y, "the card stands under the words");
    assert.equal(await page.getByText(/没有容量|自动重发/).count(), 0, "not said a second time on the line of the words");
    for (const name of ["接着做", "换一种办法"]) assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0, name);
    await shot(page, "limited");
    await page.setViewportSize({ width: 420, height: 700 });
    const line = await back.evaluate((element: Element) => { const range = document.createRange(); range.selectNodeContents(element); return range.getClientRects().length; });
    assert.equal(line, 1, "撤回 stands on one line");
    await page.setViewportSize({ width: 1280, height: 800 });
    // That time has passed, and nothing is heard of it yet: when is not said any more. Not on the minute, when the page is drawn again all the same.
    await pass(page, 3 * 60_000 + 1_000);
    await card(page).getByText("第 2 次没成，16:20 再试", { exact: true }).waitFor({ timeout: 3_000 });
    await pass(page, 20_000);
    await card(page).getByText("第 2 次没成", { exact: true }).waitFor({ timeout: 3_000 });
    // They wait for the service now, and go by themselves all the same: said on their line, and nothing to press.
    await push(page, "chat", { kind: "snapshot", snapshot: read(tries(2, { state: "pending", blockedCode: "DRAINING", blockedReason: "DRAINING: 服务正在收尾，稍后送到。" })) });
    await page.getByText(/正在收尾/).first().waitFor({ state: "attached", timeout: 3_000 });
    assert.equal(await card(page).getByText("第 2 次没成", { exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "接着做", exact: true }).count(), 0);
    await push(page, "chat", { kind: "snapshot", snapshot: read(tries(13, { state: "failed", failureReason: "rate_limited: 没有容量" }, "blocked")) });
    await push(page, recoveryKey, read({ ...held({}), gate: { ...gate("blocked"), failureCategory: "rate_limited" } }));
    await inCard(page);
    assert.equal(await card(page).count(), 1);
    await card(page).getByText("试了 13 次都没成", { exact: true }).waitFor({ timeout: 3_000 });
    await shot(page, "limited-out");
  });

  await t.test("in a narrow window the button stands on the line of the send button", async t => {
    const { page } = await open(t, dist, { chat: longChat(), recovery: stopped(true) });
    await inCard(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await wheel(page, -4_000);
    await inBox(page);
    const go = (await form(page).getByRole("button", { name: "接着做", exact: true }).boundingBox())!, send = (await page.getByRole("button", { name: "发送" }).boundingBox())!;
    assert.equal(Math.round(go.y), Math.round(send.y));
    assert.equal(Math.round(go.height), Math.round(send.height));
  });

  const byWords = "先排着，你再说一句就送", byGoOn = "先排着，等它接着做了才送", soon = "停好就送";
  /** One in the record and one the seat still keeps, both said while the Turn ran, and what was said later. */
  const queue = (more: Record<string, unknown>, by: Record<string, unknown> = {}, ...later: unknown[]) => chatOf([words("q", "把导出跑过"), step(1),
    { ...words(`message:${uuid(70)}`, "顺便看下日志"), state: "pending", turnId: null, occurredAt: at(1), blockedCode: more.session === "working" ? "SESSION_BUSY" : "RECOVERY_BLOCKED", blockedReason: "会话停住了。" }],
    [turn(more.session === "working" ? { state: "running", completedAt: null, ...by } : { state: "interrupted", ...by })], { ...more, outgoing: [kept(71, 1), ...later] });
  const kept = (n: number, minute: number) => ({ operationId: uuid(n), messageId: uuid(n), content: `排着的 ${n}`, createdAt: at(minute), state: "waiting", held: true, error: { code: "RECOVERY_BLOCKED", message: "会话停住了。" } });
  const ownStop = { gate: { ...gate("blocked"), causeKind: "message", failureCategory: null, blockedSince: at(2) }, hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: true }, halted: true, causeTaskId: null, onWords: true };
  const runStop = { ...ownStop, gate: { ...ownStop.gate, causeKind: "run", causeState: "interrupted" }, causeTaskId: uuid(81), onWords: undefined };
  /** What the lines of the words that wait say, from the top. */
  const waits = (page: any) => page.getByRole("status").filter({ hasText: /先排着|停好就送|排第/ }).evaluateAll((lines: Element[]) => lines.map(line => /先排着，[^，]+送|停好就送|排第 \d+/.exec(line.textContent!)?.[0]));
  const says = async (page: any, wanted: string[], when: string) => { await page.waitForTimeout(250); assert.deepEqual(await waits(page), wanted, when); };

  await t.test("stopped before this window was opened: what waits says that one more word sends it, and can be taken back; once that word is said it stands in line", async t => {
    const { page } = await open(t, dist, { chat: queue({ session: "blocked" }), recovery: ownStop }), now = (...later: unknown[]) => push(page, "chat", { kind: "snapshot", snapshot: read(queue({ session: "blocked" }, {}, ...later)) });
    await page.getByText(byWords, { exact: true }).first().waitFor({ timeout: 5_000 });
    await says(page, [byWords, byWords], "both");
    assert.equal(await page.getByRole("button", { name: "撤回" }).count(), 2);
    await shot(page, "own-stop-queue");
    // One that cannot go for a reason of its own says that one: it does not go with the others.
    await now({ ...kept(73, 2), error: { code: "MEDIA_NOT_STORED", message: "这句话带的「图.png」已经不在了，没有送出。" } });
    await page.getByText("排第 3：这句话带的「图.png」已经不在了，没有送出。", { exact: true }).waitFor({ timeout: 3_000 });
    await says(page, [byWords, byWords, "排第 3"], "the others go on saying it");
    // Where nothing can be said, the button is what is left.
    await push(page, "resource:me", read({ mayRelease: true, mayMessage: false }));
    await page.getByText(byGoOn, { exact: true }).first().waitFor({ timeout: 3_000 });
    await push(page, "resource:me", read({ mayRelease: true, mayMessage: true }));
    // Said after the service was last asked: that may have let it go on. Asked again it still waits for words: that was a notice of theirs, which counts for nothing.
    await now(kept(72, 60));
    await says(page, ["排第 1", "排第 2", "排第 3"], "it was said");
    await push(page, recoveryKey, { ...read(ownStop), readAt: at(61) });
    await says(page, [byWords, byWords, byWords], "and did not let it go on");
    // It goes on, and what the service said of the stop is a moment behind.
    await push(page, "chat", { kind: "snapshot", snapshot: read(queue({ session: "working" })) });
    await says(page, ["排第 1", "排第 2"], "at work again");
  });

  await t.test("stopped from here: the line does not turn back into a place while the stop is read, whether or not something was said meanwhile", async t => {
    for (const [line, ...later] of [[byWords], [soon, kept(72, 3)]] as const) {
      const { page } = await open(t, dist, { chat: queue({ session: "working" }) }), all = later.length ? [line, line, line] : [line, line];
      await page.getByRole("button", { name: "停下", exact: true }).click();
      await page.getByText(byWords, { exact: true }).first().waitFor({ timeout: 3_000 });
      if (later.length) await push(page, "chat", { kind: "snapshot", snapshot: read(queue({ session: "working" }, {}, ...later)) });
      await says(page, all, "stopping");
      await push(page, "chat", { kind: "snapshot", snapshot: read(queue({ session: "idle" }, {}, ...later)) });
      await says(page, all, "its Turn is over");
      await push(page, "chat", { kind: "snapshot", snapshot: read(queue({ session: "blocked" }, {}, ...later)) });
      await says(page, all, "held, and why not read yet");
      // What was said while it was stopping has let it go on by the time that is read.
      await push(page, recoveryKey, read(later.length ? { ...ownStop, gate: { ...ownStop.gate, phase: "message_pending" }, onWords: undefined } : ownStop));
      await says(page, later.length ? ["排第 1", "排第 2", "排第 3"] : all, "why is read");
    }
  });

  await t.test("a Task's run that was stopped: what waits goes once it goes on, not before; one that broke off by itself says why it waits", async t => {
    const origin = { kind: "run", id: uuid(80), taskId: uuid(81) }, chat = queue({ session: "blocked" }, { origin }, kept(72, 3));
    const { page } = await open(t, dist, { chat, recovery: runStop });
    await page.getByText(byGoOn, { exact: true }).first().waitFor({ timeout: 5_000 });
    await says(page, [byGoOn, byGoOn, byGoOn], "also under what was said since");
    await shot(page, "run-stop-queue");
    // One in the record with a reason of its own says that one too.
    const gone = structuredClone(chat); Object.assign(gone.segments[0]!.entries.at(-1)!, { blockedCode: "MEDIA_NOT_STORED", blockedReason: "MEDIA_NOT_STORED: 这句话带的「图.png」已经不在了，没有送出。" });
    await push(page, "chat", { kind: "snapshot", snapshot: read(gone) });
    await page.getByText("排第 1：这句话带的「图.png」已经不在了，没有送出。", { exact: true }).waitFor({ timeout: 3_000 });
    await says(page, ["排第 1", byGoOn, byGoOn], "the others go on saying it");
    // Nor is it said where somebody else stopped a Turn that words began.
    for (const more of [{ halted: false }, { gate: { ...runStop.gate, causeKind: "message" } }]) {
      const other = await open(t, dist, { chat, recovery: { ...runStop, ...more } });
      await other.page.getByText(/排第 1/).waitFor({ timeout: 5_000 });
      assert.equal(await other.page.getByText(/先排着/).count(), 0, JSON.stringify(more));
    }
  });

  await t.test("queued words say where they stand on the line, and why when pointed at", async t => {
    const waiting = { ...words("message:m1", "再看一下日志"), state: "pending", turnId: null, blockedCode: "SESSION_BUSY", blockedReason: "x" };
    const chat = chatOf([words("q", "把导出跑过"), step(1), waiting], [turn({ state: "running", completedAt: null })], { session: "working" });
    const { page } = await open(t, dist, { chat });
    const line = page.getByRole("status").filter({ hasText: "排第 1" });
    await line.waitFor({ timeout: 5_000 });
    assert.equal(await line.getByTitle("对方正忙").count(), 1);
    assert.equal(await line.getByText("对方正忙").evaluate((element: Element) => element.getBoundingClientRect().width <= 1), true, "not written on the line");
  });
});

test("the desktop pages: the head says since when the service has been gone", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), clock: "2026-01-01T09:00:00Z" });
  await inCard(page);
  await push(page, "link", { state: "offline", since: "2026-01-01T09:00:00Z", heardAt: at(58) });
  assert.equal(await page.locator("main header").getByText(/^离线/).count(), 0, "a break of a moment is not told");
  await pass(page, 10_500);
  await page.locator("main header").getByRole("status").filter({ hasText: "离线 16:58" }).waitFor({ timeout: 3_000 });
  assert.equal(await page.getByRole("status").filter({ hasText: "离线 16:58" }).count(), 1, "not said a second time at the bottom left");
  const retry = page.locator("main header").getByRole("button", { name: "再试" });
  assert.equal(await retry.evaluate((element: Element) => getComputedStyle(element).opacity), "0");
  // The page was opened with the mouse, so focus put there by a script is not the keyboard's: it is walked to, from the status before it.
  await page.locator("main header").getByRole("button", { name: "离线 16:58" }).focus();
  await page.keyboard.press("Tab");
  assert.equal(await retry.evaluate((element: Element) => element === document.activeElement), true);
  await page.waitForFunction(() => getComputedStyle(document.activeElement!).opacity === "1", undefined, { timeout: 3_000 });
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "link.retry"), undefined, { timeout: 3_000 });
  assert.equal((await sent("link.retry")).length, 1);
  // Away from the agent's page the line stands where it did.
  await toToday(page);
  await page.getByRole("status").filter({ hasText: "离线 16:58" }).waitFor({ timeout: 3_000 });
});
