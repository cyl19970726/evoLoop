// A session of one's own whose Turn is over while a helper it opened still works, in a real browser: it is not said to be done, and can be stopped.
// See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, at, gate, read, words, turn, chatOf, open, pages, push, pass, stood, toToday } from "./desktop-pages-harness";
import { enter, options, session } from "./desktop-session-fixtures";

const title = "整理花名册", other = session(5, "核对口径");
const mine = (more: Record<string, unknown> = {}) => session(8, title, { repliedAt: at(2), ...more }) as any;
const helped = (more: Record<string, unknown> = {}) => mine({ helpersAtWork: true, ...more });
const lists = (...all: unknown[]) => read([other, ...all]);
const answer = { ...words("a", "分给两个帮手了"), role: "assistant", occurredAt: at(2) };
const over = () => chatOf([words("q", "分给帮手做"), answer], [turn()]);
/** The conversation knows that its Turn is done a moment before the list is read again, which says that the Session is idle. */
const justOver = () => chatOf([words("q", "分给帮手做"), answer], [turn()], { session: "working" });
const busy = () => chatOf([words("q", "分给帮手做")], [turn({ state: "running", completedAt: null })], { session: "working" });
/** The person stopped it. */
const halted = read({ gate: { ...gate("blocked"), causeState: "interrupted", failureCategory: null, updatedAt: at(3) }, hold: null, onWords: true, halted: true });
const given = (item: any, chat: unknown, more: Record<string, unknown> = {}, recovery: unknown = read({ gate: null, hold: null, halted: false })) => ({ chat, clock: "2026-01-01T09:00:00Z", ...more,
  resources: { "resource:ownOptions": options(true), "resource:ownSessions": lists(item), [`resource:recovery:${item.sessionId}`]: recovery } });
/** From here the page's timers move only when `pass` moves them: three seconds stay three seconds on a slow machine. */
const holdClock = (page: any) => page.clock.pauseAt(new Date("2026-01-01T09:05:00Z"));
const says = (page: any, chat: unknown) => push(page, "chat", { kind: "snapshot", snapshot: read(chat) });
const asks = (page: any, name: string, count = 1) => page.waitForFunction(([wanted, n]: [string, number]) => (window as any).sent.filter((item: any) => item[0] === wanted).length >= n, [name, count], { timeout: 5_000 });
const row = (page: any, name: RegExp) => page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name });
const line = (page: any) => page.locator("[data-doing]");
const shot = async (page: any, name: string) => { if (process.env.EVOLOOP_SCENE_SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.EVOLOOP_SCENE_SHOTS}/${name}.png` }); } };

test("the desktop pages: its helpers are still at work after its Turn", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("the side says it works, the foot of the chat that its helpers do; it is stopped from the box, and done is said after them", async t => {
    const { page, sent } = await open(t, dist, given(helped(), over()));
    await row(page, /整理花名册 在做/).waitFor({ timeout: 5_000 });
    assert.equal(await row(page, /回完了/).count(), 0);
    await enter(page, title);
    await line(page).filter({ hasText: "帮手还在干" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.locator(".buddy").count(), 1);
    assert.equal(await page.getByText("做完了").count(), 0);
    const form = page.locator("form"), stop = form.getByRole("button", { name: "停下", exact: true });
    await stop.waitFor({ timeout: 5_000 });
    // Words begin its next Turn at once: there is no running one to go into, and so nothing to choose.
    await form.getByRole("textbox").fill("顺便把标题也改了");
    assert.equal(await form.getByText(/插进|排着|这轮完了/).count(), 0);
    await shot(page, "helpers-at-work");
    await form.getByRole("textbox").press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send"))[0].whenBusy, "interject");
    await holdClock(page);
    await stop.click();
    await form.getByRole("button", { name: "正在停" }).waitFor({ timeout: 5_000 });
    const [asked] = await sent("own.stopHelpers");
    assert.equal(asked.id, mine().id);
    assert.equal((await sent("turn.stop")).length, 0, "no Turn is looked for");
    // One that takes its time: that is said, and it can be pressed again.
    await pass(page, 3_100);
    await page.locator("[data-dock]").getByText("帮手还没停下来", { exact: true }).waitFor({ timeout: 5_000 });
    await stop.click();
    assert.equal((await sent("own.stopHelpers")).length, 2);
    await push(page, "resource:ownSessions", lists(mine()));
    await line(page).filter({ hasText: "做完了" }).waitFor({ timeout: 5_000 });
    assert.equal(await form.getByRole("button", { name: /停下|正在停/ }).count(), 0);
    await row(page, /整理花名册 昨天/).waitFor({ timeout: 5_000 });
  });

  await t.test("why they could not be stopped is said on the strip; a Turn that begins has a 停下 of its own", async t => {
    const { page, sent } = await open(t, dist, given(helped(), over()));
    await page.evaluate(() => { (window as any).fails = { "own.stopHelpers": { code: "FORBIDDEN", message: "你不能停它。" } }; });
    await enter(page, title);
    const form = page.locator("form"), stop = form.getByRole("button", { name: "停下", exact: true });
    await stop.click();
    const strip = page.locator("[data-dock]");
    await strip.getByRole("alert").filter({ hasText: "你不能停它。" }).waitFor({ timeout: 5_000 });
    await says(page, busy());
    await line(page).filter({ hasText: "正在想" }).waitFor({ timeout: 5_000 });
    assert.equal(await strip.getByRole("alert").count(), 0);
    await stop.click();
    await form.getByRole("button", { name: "正在停" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("turn.stop")).length, 1);
  });

  await t.test("its Turn done before its helpers are: at no moment is it said to be done, and a press in between is one on them", async t => {
    const { page, sent } = await open(t, dist, given(helped({ activity: "working" }), busy()));
    await enter(page, title);
    await line(page).filter({ hasText: "正在想" }).waitFor({ timeout: 5_000 });
    await holdClock(page);
    // Everything the line at the foot ever says from here on.
    await page.evaluate(() => {
      const said = (window as any).said = new Set<string>();
      new MutationObserver(() => { for (const each of document.querySelectorAll("[data-doing]")) said.add((each as HTMLElement).innerText.replace(/\s+/g, " ")); })
        .observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    });
    const form = page.locator("form"), said = (): Promise<string> => page.evaluate(() => [...(window as any).said].join("|"));
    await says(page, justOver());
    await line(page).filter({ hasText: "帮手还在干" }).waitFor({ timeout: 5_000 });
    await form.getByRole("button", { name: "停下", exact: true }).click();
    const halting = form.getByRole("button", { name: "正在停" });
    await halting.waitFor({ timeout: 5_000 });
    // A red-edged square, not a block of red (canvas board 105).
    await page.waitForFunction(() => { const button = document.querySelector("button[aria-label=正在停]"); if (!button) return false; const s = getComputedStyle(button); return s.backgroundColor === "rgba(0, 0, 0, 0)" && s.borderTopColor === s.color; }, undefined, { timeout: 3_000 });
    // Said once, over the box (board 145): in the box it would push the buttons onto a second line.
    await line(page).filter({ hasText: "正在停" }).waitFor({ timeout: 5_000 });
    assert.equal(await form.getByText("正在停", { exact: true }).count(), 0);
    await push(page, "resource:ownSessions", lists(helped()));
    await says(page, over());
    await row(page, /整理花名册 在做/).waitFor({ timeout: 5_000 });
    assert.equal(await form.getByRole("button", { name: "正在停" }).count(), 1);
    assert.equal((await sent("own.stopHelpers")).length, 1);
    assert.equal((await sent("turn.stop")).length, 0, "that Turn is over");
    assert.match(await said(), /帮手还在干/);
    assert.doesNotMatch(await said(), /做完了/);
    await push(page, "resource:ownSessions", lists(mine()));
    await line(page).filter({ hasText: "做完了" }).waitFor({ timeout: 5_000 });
    assert.equal(await form.getByRole("button", { name: /停下|正在停/ }).count(), 0);
  });

  await t.test("a press that finds its Turn just over goes on to its helpers, and says nothing of the Turn", async t => {
    for (const found of ["ended", "nothing"]) {
      const { page, sent } = await open(t, dist, given(helped({ activity: "working" }), busy()));
      await page.evaluate((how: string) => {
        if (how === "ended") (window as any).fails = { "turn.stop": { code: "TURN_ENDED", message: "那一轮已经结束了。" } }; else (window as any).stopped = { turnId: null };
      }, found);
      await enter(page, title);
      await line(page).filter({ hasText: "正在想" }).waitFor({ timeout: 5_000 });
      await holdClock(page);
      const form = page.locator("form");
      await form.getByRole("button", { name: "停下", exact: true }).click();
      await asks(page, "own.stopHelpers");
      await says(page, over());
      await push(page, "resource:ownSessions", lists(helped()));
      await line(page).filter({ hasText: "正在停" }).waitFor({ timeout: 5_000 });
      assert.equal(await form.getByRole("button", { name: "正在停" }).count(), 1, found);
      assert.equal(await page.locator("[data-dock]").getByRole("alert").count(), 0, found);
      assert.deepEqual([(await sent("turn.stop")).length, (await sent("own.stopHelpers")).length], [1, 1], found);
      await push(page, "resource:ownSessions", lists(mine()));
      await line(page).filter({ hasText: "做完了" }).waitFor({ timeout: 5_000 });
      assert.equal(await form.getByRole("button", { name: /停下|正在停/ }).count(), 0, found);
    }
  });

  await t.test("a press that finds its Turn just over reaches its helpers also where the list does not say yet that there are any", async t => {
    const { page, sent } = await open(t, dist, given(mine({ activity: "working" }), busy()));
    await page.evaluate(() => { (window as any).fails = { "turn.stop": { code: "TURN_ENDED", message: "那一轮已经结束了。" } }; });
    await enter(page, title);
    await line(page).filter({ hasText: "正在想" }).waitFor({ timeout: 5_000 });
    await page.locator("form").getByRole("button", { name: "停下", exact: true }).click();
    await asks(page, "own.stopHelpers");
    assert.deepEqual([(await sent("turn.stop")).length, (await sent("own.stopHelpers")).map(({ id }) => id)], [1, [mine().id]]);
  });

  await t.test("its Turn stopped, it goes on being stopped until its helpers are", async t => {
    const working = helped({ activity: "working" }), { page, sent } = await open(t, dist, given(working, busy()));
    await enter(page, title);
    await line(page).filter({ hasText: "正在想" }).waitFor({ timeout: 5_000 });
    await holdClock(page);
    const form = page.locator("form");
    await form.getByRole("button", { name: "停下", exact: true }).click();
    await form.getByRole("button", { name: "正在停" }).waitFor({ timeout: 5_000 });
    // The conversation hears of the end first; that the Session stands comes with the list, a moment later.
    const cut = (session: string) => chatOf([words("q", "分给帮手做")], [turn({ state: "interrupted", failure: { category: "interrupted", summary: "stopped", message: null } })], { session });
    await says(page, cut("working"));
    assert.equal(await form.getByRole("button", { name: "正在停" }).count(), 1);
    await push(page, "resource:ownSessions", lists(helped({ activity: "blocked" })));
    await push(page, `resource:recovery:${working.sessionId}`, halted);
    await says(page, cut("blocked"));
    await page.getByRole("region", { name: "这一轮停了" }).waitFor({ timeout: 5_000 });
    await row(page, /整理花名册 在做/).waitFor({ timeout: 5_000 });
    assert.equal(await form.getByRole("button", { name: "正在停" }).count(), 1);
    assert.equal(await page.locator(".buddy").count(), 1, "one 环环, on the card");
    // The card does not say by itself that helpers are still being stopped, and the box does not either.
    await page.getByRole("region", { name: "这一轮停了" }).getByText("正在停", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.stopHelpers")).length, 0, "stopping the Turn stops them too");
    await push(page, "resource:ownSessions", lists(mine({ activity: "blocked" })));
    await form.getByRole("button", { name: "正在停" }).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await form.getByRole("button", { name: "停下", exact: true }).count(), 0, "nothing is left to stop");
  });

  await t.test("on the card of a stopped Turn, helpers that do not stop in three seconds are said so, and can be stopped again", async t => {
    const working = helped({ activity: "working" }), { page } = await open(t, dist, given(working, busy()));
    await enter(page, title);
    await line(page).filter({ hasText: "正在想" }).waitFor({ timeout: 5_000 });
    await holdClock(page);
    const form = page.locator("form"), card = page.getByRole("region", { name: "这一轮停了" });
    await form.getByRole("button", { name: "停下", exact: true }).click();
    await push(page, "resource:ownSessions", lists(helped({ activity: "blocked" })));
    await push(page, `resource:recovery:${working.sessionId}`, halted);
    await says(page, chatOf([words("q", "分给帮手做")], [turn({ state: "interrupted", failure: { category: "interrupted", summary: "stopped", message: null } })], { session: "blocked" }));
    await card.getByText("正在停", { exact: true }).waitFor({ timeout: 5_000 });
    await pass(page, 3_000);
    await card.getByText("帮手还没停下来", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await card.getByText("正在停", { exact: true }).count(), 0);
    await form.getByRole("button", { name: "停下", exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("not looked at: 在做 while they work, 回完了 once they are done", async t => {
    const seen = JSON.stringify({ keptOpen: false, seen: { [mine().id]: at(1), [other.id]: at(1) } });
    const { page } = await open(t, dist, given(helped(), over(), { places: { side: seen } }));
    await row(page, /整理花名册 在做/).waitFor({ timeout: 5_000 });
    assert.equal(await row(page, /回完了/).count(), 0);
    await push(page, "resource:ownSessions", lists(mine()));
    await row(page, /整理花名册 回完了/).waitFor({ timeout: 5_000 });
  });

  await t.test("today lists it with what is being done, as the side words it", async t => {
    const { page } = await open(t, dist, given(helped(), over()));
    await toToday(page);
    const doing = page.getByRole("region", { name: "正在做" });
    await doing.getByText(title).waitFor({ timeout: 5_000 });
    assert.match((await doing.innerText()).replace(/\s+/g, " "), /整理花名册 你的会话 · 在做/);
    await push(page, "resource:ownSessions", lists(mine()));
    await doing.getByText(title).waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("today says that they stopped it once its helpers have stopped too", async t => {
    const { page } = await open(t, dist, given(helped({ activity: "blocked" }), over(), {}, halted));
    await toToday(page);
    const doing = page.getByRole("region", { name: "正在做" }), text = async () => (await doing.innerText()).replace(/\s+/g, " ");
    await doing.getByText(title).waitFor({ timeout: 5_000 });
    assert.match(await text(), /整理花名册 你的会话 · 在做/);
    await push(page, "resource:ownSessions", lists(mine({ activity: "blocked" })));
    await doing.getByText(/你让它停下了/).waitFor({ timeout: 5_000 });
    assert.doesNotMatch(await text(), /(?<!正)在做/);
  });

  await t.test("what it changed is not taken back while they write; asked for before, it opens once they are done", async t => {
    const changes = (undo: unknown): any => ({ range: "uncommitted", base: null, branch: "fix/x", files: [{ path: "roster.md", change: "update", added: 1, removed: 1, patch: "@@ -1 +1 @@\n-a\n+b\n", patchTruncated: false }], truncated: false, asOf: at(2), tree: "tree-1", unavailable: null, undo });
    const wished = async () => {
      const opened = await open(t, dist, given(helped(), over(), { sceneReads: { changes: changes({ available: false, reason: "它开的帮手还在干" }) } })), { page } = opened;
      await enter(page, title);
      // Dimmed, with its reason; it still takes a press, which the test's own click would wait for in vain.
      await page.getByRole("button", { name: "撤销本轮" }).click({ force: true });
      await page.getByRole("status").filter({ hasText: "它开的帮手还在干" }).waitFor({ timeout: 5_000 });
      return { ...opened, box: page.getByRole("group", { name: "撤销本轮前" }) };
    };
    const offers = (page: any) => page.evaluate((next: unknown) => { (window as any).sceneReads.changes = next; }, changes({ available: true, turnId: "t1", files: 1, paths: ["roster.md"], kept: [] }));
    const { page, sent, box } = await wished();
    assert.equal(await box.count(), 0);
    await shot(page, "helpers-no-undo");
    const reads = async () => (await sent("scene.read")).filter(item => item.read.name === "changes").length, before = await reads();
    // The directory is not looked at over and over meanwhile: the list says when they are done.
    await holdClock(page);
    await pass(page, 25_000);
    assert.equal(await reads(), before);
    // They are done, but the service has not settled yet: it is asked once more a little later.
    await push(page, "resource:ownSessions", lists(mine()));
    await page.waitForFunction((n: number) => (window as any).sent.filter((item: any) => item[0] === "scene.read" && item[1].read.name === "changes").length > n, before, { timeout: 5_000 });
    assert.equal(await box.count(), 0);
    await offers(page);
    await pass(page, 1_600);
    await box.getByText("roster.md").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("它开的帮手还在干").count(), 0);
    assert.equal((await sent("scene.undo")).length, 0, "only the press in the box takes anything back");

    // Settled by the time the list says so: it opens at once, with no time gone by.
    const settled = await wished();
    await holdClock(settled.page);
    await offers(settled.page);
    await push(settled.page, "resource:ownSessions", lists(mine()));
    await settled.box.getByText("roster.md").waitFor({ timeout: 5_000 });
  });

  await t.test("what was taken back is put back only once they are done", async t => {
    const taken = { range: "uncommitted", base: null, branch: "fix/x", files: [], truncated: false, asOf: at(2), tree: "tree-2", unavailable: null,
      undo: { available: false, reason: "这一轮已经撤销了。", restore: { undoId: uuid(900), at: at(2), files: 2 } } };
    const { page } = await open(t, dist, given(helped(), over(), { sceneReads: { changes: taken } }));
    await enter(page, title);
    await page.getByRole("button", { name: "撤销本轮" }).waitFor({ timeout: 5_000 });
    const back = page.getByRole("button", { name: "恢复", exact: true }), foot = page.locator("[data-dock]").getByRole("status").filter({ hasText: "已撤销 2 个文件" });
    assert.deepEqual([await back.count(), await foot.count()], [0, 0]);
    await push(page, "resource:ownSessions", lists(mine()));
    await back.first().waitFor({ timeout: 5_000 });
    await foot.waitFor({ timeout: 5_000 });
  });
});

test("the desktop pages: the strip says how many helpers there are and how far they are, and lists them", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const first = { id: "h1", asked: "数一遍文件", state: "working", startedAt: at(1), endedAt: null }, second = { id: "h2", asked: "核对一遍数字", state: "done", startedAt: at(1), endedAt: at(3) };
  const counted = { ...first, state: "done", endedAt: at(3) };
  const served = (more: Record<string, unknown> = {}) => ({ ...words("s", "你开的帮手都停下来了", "t2"), turnId: null, state: "pending", said: "helpers_done", occurredAt: at(3), author: { kind: "system", id: "service", label: "服务" }, ...more });
  const then = (entries: unknown[], turns: unknown[], more: Record<string, unknown> = {}) => chatOf([words("q", "分给帮手做"), answer, ...entries], turns, more);
  /** The clock stands a few seconds after the last of them ended. */
  const scene = (item: any, chat: unknown) => ({ ...given(item, chat), clock: at(3).replace(":00.000Z", ":02.000Z") });
  const strip = (page: any) => page.locator("[data-dock]"), has = (page: any, words: string) => strip(page).getByText(words, { exact: true }).waitFor({ timeout: 5_000 });
  const its = (page: any) => page.getByRole("list", { name: "帮手" }).getByRole("listitem");

  await t.test("stopped with a list of steps and helpers at work: the strip still says it is stopping", async t => {
    const listed = { id: "plan:t1", turnId: "t1", nativeItemId: null, nativeKind: "turnPlanUpdated", kind: "plan", label: "Plan", body: "1. [completed] 数文件\n2. [in_progress] 核对数字", state: "running", occurredAt: at(1), observedAt: at(1), origin: null, truncated: false };
    const working = helped({ activity: "working", helpers: [first, second] });
    const { page } = await open(t, dist, scene(working, chatOf([words("q", "分给帮手做"), listed], [turn({ state: "running", completedAt: null })], { session: "working" })));
    await enter(page, title);
    await has(page, "2 个帮手，交了 1 个");
    await page.locator("form").getByRole("button", { name: "停下", exact: true }).click();
    // The title, over the count of the helpers: the box says nothing of it, and a step's words would leave it no line.
    await has(page, "正在停");
    await has(page, "2 个帮手，交了 1 个");
  });

  await t.test("at work, over, going on with what they answered, and done", async t => {
    const { page } = await open(t, dist, scene(helped({ helpers: [first, second] }), over()));
    await enter(page, title);
    await has(page, "等 2 个帮手");
    await has(page, "交了 1 个");
    await strip(page).getByRole("button", { name: "展开帮手" }).click();
    assert.deepEqual((await its(page).allInnerTexts()).map(text => text.split("\n").slice(0, 2)), [["数一遍文件", "在干"], ["核对一遍数字", "交了"]]);
    assert.match(await its(page).nth(1).innerText(), /2 分钟/);
    // With no list of steps the row goes on saying what is waited for.
    await has(page, "等 2 个帮手");
    await shot(page, "helpers-listed");

    // All over: not said to be done for the moment before it goes on.
    await push(page, "resource:ownSessions", lists(mine({ helpers: [counted, second] })));
    await has(page, "帮手都交了，在接着做");
    assert.equal(await page.getByText("做完了").count(), 0);
    // The service's words are on their way: a line of its own, not anybody's bubble, and nothing to take back.
    await says(page, then([served()], [turn()]));
    await page.getByRole("region", { name: "对话" }).getByText("帮手都停下来了", { exact: true }).waitFor({ timeout: 5_000 });
    await has(page, "帮手都交了，在接着做");
    assert.equal(await page.getByText("你开的帮手都停下来了").count(), 0);
    assert.equal(await page.getByRole("button", { name: "撤回" }).count(), 0);
    // It is at it: the service lists them no more, and their lines are kept until that is over.
    await push(page, "resource:ownSessions", lists(mine({ activity: "working", helpers: undefined })));
    const went = served({ turnId: "t2", state: "completed" });
    await says(page, then([went], [turn(), turn({ id: "t2", state: "running", startedAt: at(3), completedAt: null })], { session: "working" }));
    // Its seconds stand after it.
    await strip(page).getByRole("status").filter({ hasText: "正在想" }).waitFor({ timeout: 5_000 });
    assert.equal(await its(page).count(), 2);
    await says(page, then([went, { ...words("a2", "两个都看了。", "t2"), role: "assistant", occurredAt: at(3) }], [turn(), turn({ id: "t2", startedAt: at(3), completedAt: at(3) })], { session: "idle" }));
    await push(page, "resource:ownSessions", lists(mine({ helpers: undefined })));
    await has(page, "做完了");
    assert.equal(await page.getByRole("list", { name: "帮手" }).count(), 0);
  });

  await t.test("after as often as it goes on by itself, it waits, and a button says go on", async t => {
    const five = [1, 2, 3, 4, 5].map(n => served({ id: `s${n}`, turnId: "t1", state: "completed", occurredAt: at(1) }));
    const { page, sent } = await open(t, dist, scene(mine({ helpers: [counted, second] }), then(five, [turn()])));
    await enter(page, title);
    await has(page, "帮手都交了，等你说一句");
    await shot(page, "helpers-yours");
    await strip(page).getByRole("button", { name: "接着做", exact: true }).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send"))[0].content, "接着刚才停下的地方做完。");
  });

  await t.test("one not last seen over is not said at work once it is listed no longer, and not every one of them is said to have handed in", async t => {
    const failed = { ...second, state: "failed", problem: "没跑起来" };
    const { page } = await open(t, dist, scene(helped({ helpers: [first, failed] }), over()));
    await enter(page, title);
    await strip(page).getByRole("button", { name: "展开帮手" }).click();
    await has(page, "在干");
    // It goes on before the list that says all are over was read.
    await push(page, "resource:ownSessions", lists(mine({ activity: "working", helpers: undefined })));
    await says(page, then([served({ turnId: "t2", state: "completed" })], [turn(), turn({ id: "t2", state: "running", startedAt: at(3), completedAt: null })], { session: "working" }));
    await has(page, "结束了");
    assert.equal(await page.getByText("在干").count(), 0);
  });

  await t.test("words something holds back: it is not said to be going on, and why is", async t => {
    const { page } = await open(t, dist, scene(mine({ helpers: [counted, { ...second, state: "failed", problem: "没跑起来" }] }), over()));
    await enter(page, title);
    await has(page, "帮手都停下来了，在接着做");
    await says(page, then([served({ blockedCode: "RUNTIME_NOT_READY" })], [turn()]));
    await page.getByRole("region", { name: "对话" }).getByText("帮手都停下来了，还没接着做：对方的运行环境还没准备好", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("在接着做", { exact: false }).count(), 0);
  });

  await t.test("one that was stopped: nobody is said to go on", async t => {
    const { page } = await open(t, dist, scene(mine({ helpers: [{ ...counted, state: "stopped" }, second] }), over()));
    await enter(page, title);
    await has(page, "做完了");
    assert.equal(await page.getByText("帮手都交了").count(), 0);
  });
});
