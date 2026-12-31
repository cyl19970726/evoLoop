/* The strip on the box (board 144): the step under way and a square a step, unfolding upward, and the one line a list leaves among the words. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, at, read, step, words, turn, chatOf, open, pages, push } from "./desktop-pages-harness";
import { enter, options, session } from "./desktop-session-fixtures";

const listed = (states: string[], more: Record<string, unknown> = {}, names = ["看现在的样子", "改结算页", "补测试并跑通"]) => ({ id: "plan:t1", turnId: "t1", nativeItemId: null, nativeKind: "turnPlanUpdated", kind: "plan", label: "Plan",
  body: states.map((state, n) => `${n + 1}. [${state}] ${names[n] ?? `第 ${n + 1} 步`}`).join("\n"), state: "running", occurredAt: null, observedAt: at(1), origin: null, truncated: false, ...more });
const running = { ...step(1), state: "running", durationMs: null, exitCode: null, preview: "npm test", occurredAt: null };
const asked = words("q", "改结算页");
const busy = (...entries: unknown[]) => chatOf([asked, ...entries], [turn({ state: "running", completedAt: null })], { session: "working" });
const done = (...entries: unknown[]) => chatOf([asked, ...entries], [turn()]);
/** A question the Turn stands still for. */
const question = { id: uuid(821), sessionId, taskId: null, title: "会话在等你回答", detail: "搜索框放哪里", proposedBy: uuid(101), at: at(1), version: 1, turnId: "t1", itemId: null, isBlocking: true, state: "pending", source: null,
  canReply: true, reason: null, response: null, createdAt: at(1), updatedAt: at(1), questions: [{ id: "where", header: "", question: "把搜索框放进 `docs/` 吗？", isOther: true, options: [{ label: "放进 `docs/` (Recommended)", description: "修改 `index.md`，保留 `README.md`。" }] }] };
const decisions = { items: [], observedAt: at(59), recentlyAnswered: [], recentlyExpired: [], sessionQuestions: [question] };
const asking = read(decisions);
const says = (chat: unknown) => ({ kind: "snapshot", snapshot: read(chat) });

test("the desktop pages: what it listed to do stands on the box", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const parts = (page: any) => {
    const strip = page.locator("[data-dock]"), talk = page.getByRole("region", { name: "对话" });
    return { strip, talk, status: strip.getByRole("status"), squares: async () => { await page.waitForFunction(() => document.getAnimations().every(item => !(item instanceof CSSTransition) || item.playState === "finished"));
        return strip.locator("[data-step]").evaluateAll((all: Element[]) => all.map(each => getComputedStyle(each).backgroundColor)); },
      row: async () => (await strip.locator("[data-doing]").boundingBox())!.height, list: strip.getByRole("list", { name: "计划的步子" }) };
  };
  const colour = (page: any, name: string) => page.evaluate((variable: string) => { const probe = document.body.appendChild(document.createElement("i")); probe.style.color = `var(${variable})`; const is = getComputedStyle(probe).color; probe.remove(); return is; }, name);

  await t.test("the step under way over what its hands are at; pressed, the steps unfold with how long each took; done, all green until more is said", async t => {
    const { page } = await open(t, dist, { chat: busy() });
    const { strip, talk, status, squares, row, list } = parts(page);
    await status.filter({ hasText: "正在想" }).waitFor({ timeout: 5_000 });
    assert.equal(await strip.locator("[data-step]").count(), 0, "nothing is listed: no squares, and none are made up");
    assert.equal(await strip.getByRole("button").count(), 0);
    assert.equal(await row(), 56);
    await push(page, "chat", says(busy(listed(["inProgress", "pending", "pending"]), running)));
    // The step is named at once; what its hands are at holds for a second before the next is said.
    await status.filter({ hasText: "正在运行 npm test" }).waitFor({ timeout: 3_000 });
    assert.equal((await status.innerText()).replace(/\s+/g, " "), "看现在的样子 正在运行 npm test");
    assert.equal(await row(), 56);
    assert.deepEqual(await squares(), [await colour(page, "--running"), "rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);
    // Among the words it is one line, and the list is not drawn there a second time.
    const line = talk.getByRole("button", { name: "列了计划，3 步" });
    await line.waitFor();
    assert.equal(await talk.getByRole("listitem").count(), 0);
    await push(page, "chat", says(busy(listed(["completed", "inProgress", "pending"], { observedAt: at(3) }), running)));
    // What its hands are at holds for a second before the next is said.
    await status.filter({ hasText: "正在运行 npm test" }).waitFor({ timeout: 3_000 });
    assert.equal(await list.count(), 0);
    await strip.getByRole("button", { name: "展开计划" }).click();
    const items = list.getByRole("listitem");
    assert.deepEqual((await items.allInnerTexts()).map((words: string) => words.replace(/\s+/g, "")), ["完成：看现在的样子2分钟", "进行中：改结算页" + (await items.nth(1).locator("span").last().innerText()).replace(/\s+/g, ""), "未开始：补测试并跑通"]);
    assert.equal((await status.innerText()).replace(/\s+/g, " "), "正在运行 npm test", "the step is in the list, so the row says what is being done alone");
    assert.equal(await row(), 56);
    assert.ok((await list.boundingBox())!.y < (await strip.locator("[data-doing]").boundingBox())!.y, "they unfold upward");
    await strip.getByRole("button", { name: "收起计划" }).click();
    assert.equal(await list.count(), 0);
    // The line among the words unfolds them on the box too.
    await line.click();
    await list.waitFor();
    await strip.getByRole("button", { name: "收起计划" }).click();
    await push(page, "chat", says(done(listed(["completed", "completed", "completed"], { observedAt: at(4), state: "completed" }))));
    await status.filter({ hasText: "3 步都做完了" }).waitFor({ timeout: 3_000 });
    const green = await colour(page, "--role-green");
    assert.deepEqual(await squares(), [green, green, green]);
    // Something more is said: the next Turn has listed nothing, and the finished list goes.
    await push(page, "chat", says(chatOf([asked, listed(["completed", "completed", "completed"]), { ...words("q2", "再看看", "t2"), occurredAt: at(6) }],
      [turn(), turn({ id: "t2", state: "running", startedAt: at(6), completedAt: null })], { session: "working" })));
    await status.filter({ hasText: "正在想" }).waitFor({ timeout: 3_000 });
    assert.equal(await strip.locator("[data-step]").count(), 0);
  });

  await t.test("asked: the step's square is yellow and the question is under it", async t => {
    const { page, sent } = await open(t, dist, { chat: busy(listed(["completed", "inProgress", "pending"])) });
    const { status, squares } = parts(page);
    await status.filter({ hasText: "改结算页" }).waitFor({ timeout: 5_000 });
    await push(page, "resource:decisions", asking);
    await status.filter({ hasText: "等你答" }).waitFor({ timeout: 3_000 });
    assert.equal((await status.innerText()).replace(/\s+/g, " "), "改结算页 等你答：把搜索框放进 docs/ 吗？");
    assert.equal(await status.locator("code").count(), 0);
    await page.locator("main header").getByRole("status").filter({ hasText: "等你定“把搜索框放进 docs/ 吗？”" }).waitFor({ timeout: 3_000 });
    const card = page.getByRole("region", { name: "需要你选择" });
    const group = card.getByRole("group", { name: "把搜索框放进 docs/ 吗？", exact: true });
    const option = group.getByRole("button", { name: "放进 docs/ 修改 index.md，保留 README.md。 建议", exact: true });
    assert.deepEqual(await card.getByRole("heading", { name: "把搜索框放进 docs/ 吗？", exact: true }).locator("code").allTextContents(), ["docs/"]);
    assert.deepEqual(await option.locator("code").allTextContents(), ["docs/", "index.md", "README.md"]);
    await card.getByRole("textbox", { name: "把搜索框放进 docs/ 吗？：自己写回答", exact: true }).waitFor();
    const yellow = await colour(page, "--warning");
    assert.equal((await squares())[1], yellow);
    assert.equal(await status.locator("span").nth(1).evaluate((element: Element) => getComputedStyle(element).color), yellow);
    // The row goes to the question (board 145); the steps still unfold at their squares.
    const { strip, list } = parts(page);
    assert.equal(await strip.getByRole("button", { name: "看它问的那道题" }).getAttribute("title"), "改结算页\n等你答：把搜索框放进 docs/ 吗？");
    await strip.getByRole("button", { name: "看它问的那道题" }).click({ position: { x: 100, y: 20 } });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "需要你选择");
    assert.equal(await list.count(), 0);
    await strip.getByRole("button", { name: "展开计划" }).click();
    await list.waitFor();
    assert.equal(await status.innerText(), "等你答：把搜索框放进 docs/ 吗？");
    // Words being written: 环环 leans to look at the box, and sits up two seconds after the last of them.
    const buddy = strip.locator("[data-buddy]"), looking = () => buddy.getAttribute("data-looking");
    assert.equal(await looking(), null);
    await page.getByRole("textbox", { name: "给开发甲发消息" }).fill("放页头");
    assert.equal(await looking(), "");
    await page.waitForFunction(() => !document.querySelector("[data-buddy][data-looking]"), undefined, { timeout: 5_000 });
    await option.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 3_000 });
    const [reply] = await sent("command.run");
    assert.equal(reply.command.type, "session.input.reply");
    assert.deepEqual(reply.command.answers, { where: ["放进 `docs/` (Recommended)"] });
    await push(page, "resource:decisions", read({ ...decisions, sessionQuestions: [] }));
    await card.waitFor({ state: "detached", timeout: 3_000 });
    const { talk } = parts(page);
    const answer = talk.getByText("放进 docs/", { exact: true });
    await answer.waitFor({ timeout: 3_000 });
    assert.deepEqual(await talk.locator("code").allTextContents(), ["docs/", "docs/"]);
    assert.doesNotMatch(await talk.innerText(), /`/);
    await push(page, `resource:inputs:${sessionId}`, read([{ ...question, state: "answered",
      response: { savedAt: at(2), answers: { where: ["用 `README.md`"] } } }]));
    await talk.getByText("用 README.md", { exact: true }).waitFor({ timeout: 3_000 });
    assert.deepEqual(await talk.locator("code").allTextContents(), ["docs/", "README.md"]);
  });

  await t.test("many steps are counted in figures; unfolded they take half of the conversation at most and scroll", async t => {
    const states = [...Array(5).fill("completed"), "inProgress", ...Array(12).fill("pending")];
    const { page } = await open(t, dist, { chat: busy(listed(states)) });
    await page.setViewportSize({ width: 1100, height: 640 });
    const { strip, talk, list, status } = parts(page);
    await status.filter({ hasText: "第 6 步" }).waitFor({ timeout: 5_000 });
    await strip.getByText("6 / 18", { exact: true }).waitFor();
    assert.equal(await strip.locator("[data-step]").count(), 0);
    await strip.getByRole("button", { name: "展开计划" }).click();
    await list.waitFor();
    await page.waitForFunction(() => document.getAnimations().every(item => !(item instanceof CSSTransition) || item.playState === "finished"));
    const [whole, mine] = [await page.locator("[data-dock]").evaluate((dock: Element) => dock.parentElement!.clientHeight), (await strip.boundingBox())!.height];
    assert.ok(mine <= whole / 2 + 1, `${mine} of ${whole}`);
    assert.ok(await list.evaluate((element: Element) => element.scrollHeight > element.clientHeight), "the rest is scrolled to");
    const box = page.getByRole("textbox", { name: "给开发甲发消息" });
    // A small window and a long draft: the list gives way, and the box and its button stay on the page.
    await page.setViewportSize({ width: 800, height: 480 });
    await box.fill(Array(8).fill("一行").join("\n"));
    const send = page.getByRole("button", { name: "发送" });
    await page.waitForFunction(() => document.getAnimations().every(item => !(item instanceof CSSTransition) || item.playState === "finished"));
    const bottom = (await send.boundingBox())!;
    assert.ok(bottom.y + bottom.height <= 480, `the button under the box ends at ${bottom.y + bottom.height}`);
    assert.ok((await strip.locator("[data-doing]").boundingBox())!.y + 56 <= (await box.boundingBox())!.y, "the row stays above the box");
    const [left, taken] = [(await talk.boundingBox())!.height, (await strip.boundingBox())!.height];
    assert.ok(left >= taken - 1, `the conversation keeps its half: ${left} beside ${taken}`);
  });

  await t.test("its Turn is over and helpers go on: no step is under way", async t => {
    const mine = session(8, "整理花名册", { repliedAt: at(2), helpersAtWork: true }) as any;
    const { page } = await open(t, dist, { chat: done(listed(["completed", "inProgress", "pending"])), clock: "2026-01-01T09:00:00Z",
      resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([mine]), [`resource:recovery:${mine.sessionId}`]: read({ gate: null, hold: null, halted: false }) } });
    await enter(page, "整理花名册");
    const { strip, status, squares, list } = parts(page);
    await status.filter({ hasText: "帮手还在干" }).waitFor({ timeout: 5_000 });
    assert.equal((await status.innerText()).trim(), "帮手还在干");
    assert.deepEqual((await squares()).slice(1), ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);
    await strip.getByRole("button", { name: "展开计划" }).click();
    assert.match(await list.getByRole("listitem").nth(1).innerText(), /没做完/);
  });

  await t.test("an older list unfolds where it stands", async t => {
    const second = [{ ...words("q2", "再改一处", "t2"), occurredAt: at(6) }, { ...listed(["inProgress"], {}, ["改页脚"]), id: "plan:t2", turnId: "t2" }];
    const { page } = await open(t, dist, { chat: chatOf([asked, listed(["completed", "completed", "completed"], { state: "completed" }), ...second],
      [turn(), turn({ id: "t2", state: "running", startedAt: at(6), completedAt: null })], { session: "working" }) });
    const { talk, list, strip } = parts(page);
    const older = talk.getByRole("button", { name: "列了计划，3 步" });
    await older.click();
    assert.equal(await talk.getByRole("listitem").count(), 3);
    assert.equal(await list.count(), 0);
    await talk.getByRole("button", { name: "列了计划，1 步" }).click();
    await list.waitFor();
    assert.equal(await strip.locator("[data-step]").count(), 1);
  });
});
