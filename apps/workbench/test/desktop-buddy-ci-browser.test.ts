// 环环 on the desktop client, in a real browser: the one thing that moves on a conversation's page, and what it says. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, at, read, step, words, turn, chatOf, open, pages, push, gate, stopped, failedChat, request, decided, now } from "./desktop-pages-harness";

const answer = (body: string, state = "completed") => ({ ...words("a", body), role: "assistant", state, occurredAt: at(2), author: { kind: "session", id: "s", label: "开发甲" } });
const command = { ...step(1), preview: "npm test", state: "running", exitCode: null, durationMs: null };
const asked = words("q", "把登录页的提示改清楚");
const busy = (...entries: unknown[]) => chatOf([asked, ...entries], [turn({ state: "running", completedAt: null })], { session: "working" });
const done = (more: Record<string, unknown> = {}) => chatOf([asked, step(1), answer("改好了，测试都过。")], [turn()], { session: "idle", ...more });
const says = (chat: unknown) => ({ kind: "snapshot", snapshot: read(chat) });
/** A question a Turn asked and stands still for. */
const question = { id: uuid(821), sessionId, taskId: null, title: "会话在等你回答", detail: "提示放哪一行", proposedBy: uuid(101), at: at(1), version: 1, turnId: "t1", itemId: null, isBlocking: true, state: "pending", source: null,
  canReply: true, reason: null, response: null, createdAt: at(1), updatedAt: at(1), questions: [{ id: "where", header: "", question: "提示放哪一行", isOther: true, options: [{ label: "输入框下面", description: "" }] }] };
const asking = (...sessionQuestions: unknown[]) => read({ items: [], observedAt: at(59), recentlyAnswered: [], recentlyExpired: [], sessionQuestions });
/** What is moving on the page now: the names of the movements that have not come to their end. */
const moves = (page: any): Promise<string[]> => page.evaluate(() => [...new Set(document.getAnimations().filter(item => item.playState === "running" && item.effect?.getComputedTiming().iterations !== 1)
  .map(item => (item as CSSAnimation).animationName))].sort());

test("the desktop pages: 环环 is one, and says how the agent is", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), shots = process.env.EVOLOOP_BUDDY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const talkOf = (page: any) => page.getByRole("region", { name: "对话" });
  const is = async (page: any, mood: string, shot = mood) => {
    await page.locator(`.buddy[data-mood=${mood}]`).waitFor({ timeout: 3_000 });
    assert.equal(await page.locator(".buddy").count(), 1, `${mood}: one, and no other`);
    if (!shots) return;
    // The page and the card have come into view: what is left moving goes on for good, or is 环环.
    await page.waitForFunction(() => document.getAnimations().every(item => item.effect?.getComputedTiming().iterations === Infinity || String((item as CSSAnimation).animationName).startsWith("buddy-")), undefined, { timeout: 3_000 });
    await page.screenshot({ path: `${shots}/${shot}.png` });
  };

  await t.test("think, work, asked, work, done: one line of one height, and nothing else on the page moves", async t => {
    const { page } = await open(t, dist, { chat: busy() });
    const talk = talkOf(page), line = page.locator("[data-doing]");
    const place = async () => { const at = (await line.boundingBox())!; return [at.x, at.height]; };
    await is(page, "think");
    const first = await place();
    assert.deepEqual(await moves(page), ["buddy-dot", "buddy-look"]);
    await line.evaluate((element: any) => { element.kept = true; });
    await push(page, "chat", says(busy(command)));
    await is(page, "work");
    assert.deepEqual(await moves(page), ["buddy-bob", "buddy-dash", "buddy-leg-left", "buddy-leg-right"], "neither the dot of the step nor that of the head");
    await talk.getByRole("button", { name: /跑了 1 条命令/ }).click();
    assert.deepEqual(await moves(page), ["buddy-bob", "buddy-dash", "buddy-leg-left", "buddy-leg-right"], "nor the dot of the opened step");
    await talk.getByRole("button", { name: /跑了 1 条命令/ }).click();
    await push(page, "chat", says(busy(step(1), answer("改", "running"))));
    await is(page, "think", "write");
    assert.deepEqual(await moves(page), ["agent-pulse", "buddy-dot", "buddy-look"], "but for the mark where it is writing");
    assert.equal(await line.evaluate((element: any) => element.kept), true);
    await push(page, "chat", says(done()));
    await is(page, "rest");
    assert.equal(await line.evaluate((element: any) => element.kept), true, "the same line from the first word to the rest after the last");
    await line.getByText("做完了", { exact: true }).waitFor({ timeout: 3_000 });
    assert.deepEqual(await place(), first);
    assert.deepEqual(await moves(page), ["buddy-breathe", "buddy-doze"]);
    // Ten seconds, and it is still.
    await page.waitForFunction(() => !document.getAnimations().some(item => item.playState === "running"), undefined, { timeout: 12_000 });
    // Words of the person's own send it away until something is being done about them.
    await push(page, "chat", says(done({ outgoing: [{ operationId: uuid(901), messageId: uuid(902), content: "再改一句", state: "waiting", queued: true, error: null, createdAt: at(5) }] })));
    await talk.locator(".buddy").waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "chat", says(busy(command)));
    await is(page, "work", "again");
  });

  await t.test("nothing it draws past its edge is cut off", async t => {
    const { page } = await open(t, dist, { chat: busy(command), clock: at(3) });
    await is(page, "work", "work-edge");
    const cut = await page.locator(".buddy").evaluate((svg: Element) => {
      const own = svg.getBoundingClientRect(), found: string[] = getComputedStyle(svg).overflow === "visible" ? [] : ["itself"];
      // Six of its units to the left and twelve to the right are drawn on.
      const reach = { left: own.left - 6, right: own.right + 6 };
      for (let box = svg.parentElement; box; box = box.parentElement) {
        const style = getComputedStyle(box), edge = box.getBoundingClientRect();
        if (style.overflowX !== "visible" && (edge.left > reach.left || edge.right < reach.right)) found.push(box.className);
      }
      return found;
    });
    assert.deepEqual(cut, []);
  });

  await t.test("a question a Turn stands still for, and one that waits after it, hold up the hand under the card", async t => {
    const { page } = await open(t, dist, { chat: busy(command) });
    await page.locator(".buddy").waitFor();
    await push(page, "resource:decisions", asking(question));
    await is(page, "wait");
    const line = page.locator("[data-doing=waiting]");
    assert.equal(await line.innerText(), "等你定\n等你答：提示放哪一行");
    const card = talkOf(page).getByText("提示放哪一行").last();
    assert.ok((await line.boundingBox())!.y > (await card.boundingBox())!.y, "at the very bottom");
    assert.deepEqual(await moves(page), ["buddy-blink", "buddy-wave"]);
    await push(page, "resource:decisions", asking());
    await is(page, "work", "answered");
    // It has ended its Turn and waits for a decision.
    await push(page, "resource:decisions", decided([request(["放上面", "放下面"])]));
    await is(page, "work", "asks-and-works");
    await push(page, "chat", says(done()));
    await is(page, "wait", "wait-idle");
  });

  await t.test("it asks in the Turn that set a stopped Session going again, whose gate is not open yet: the hand is up all the same", async t => {
    for (const phase of ["message_pending", "reworking"]) {
      const { page } = await open(t, dist, { chat: busy(command), recovery: { gate: gate(phase), hold: null } });
      await page.locator(".buddy").waitFor();
      await push(page, "resource:decisions", asking(question));
      await is(page, "wait", `wait-${phase}`);
      await page.locator("[data-doing]").getByText("等你定", { exact: true }).waitFor({ timeout: 3_000 });
    }
  });

  await t.test("done, and then held or on its way back: not said to be done as well", async t => {
    const { page } = await open(t, dist, { chat: done() }), recovery = `resource:recovery:${sessionId}`;
    await is(page, "rest", "rest-before");
    await push(page, recovery, read(stopped(true)));
    await is(page, "stop", "held");
    assert.equal(await page.locator("[data-doing]").getByText("做完了", { exact: true }).count(), 0);
    // Coming back by itself: the strip stands and says so, not that it is done, nor that it is the person's turn.
    await push(page, recovery, read({ gate: gate("retrying"), hold: null }));
    await page.locator("[data-doing]").getByText("正在接上", { exact: true }).waitFor({ timeout: 3_000 });
    await is(page, "think", "back-by-itself");
    assert.equal(await page.locator("[data-doing]").getByText("做完了", { exact: true }).count(), 0);
    await push(page, recovery, read({ gate: null, hold: null }));
    await is(page, "rest", "rest-after");
  });

  await t.test("a Turn that said nothing got done after one that stopped: the stop stands, and it is not said to be done under it", async t => {
    const tidied = { ...step(2), id: "tidied", nativeItemId: "tidied", turnId: "t2", kind: "notice", label: "Context compacted", body: "", nativeKind: "contextCompaction", state: "unknown", occurredAt: at(6) };
    const before = (failedChat() as any).segments[0];
    const { page } = await open(t, dist, { chat: chatOf([...before.entries, tidied], [...before.turns, turn({ id: "t2", startedAt: at(5), completedAt: at(6) })], { session: "idle" }) });
    await is(page, "stop", "stop-then-tidied");
    assert.equal(await page.locator("[data-doing]").getByText("做完了", { exact: true }).count(), 0);
  });

  await t.test("what waits for the person is only known from before: not said to be done until the service has said that nothing does", async t => {
    const before = { ...asking(), freshness: "checking" };
    const { page } = await open(t, dist, { chat: done(), resources: { "resource:decisions": before } });
    await talkOf(page).getByText("改好了，测试都过。").waitFor({ timeout: 5_000 });
    await page.locator("[data-doing]").getByText("等你开口", { exact: true }).waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("做完了", { exact: true }).count(), 0);
    await push(page, "resource:decisions", asking());
    await is(page, "rest", "rest-known");
  });

  await t.test("a stop is on its card, and not said a second time: a failure stands there with a red dot, one's own stop rests; an older one keeps its dot", async t => {
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await is(page, "stop");
    const talk = talkOf(page);
    assert.equal(await page.locator("[data-doing]").count(), 0);
    assert.equal(await page.getByRole("region", { name: "这一轮停了" }).locator(".buddy").count(), 1);
    assert.deepEqual(await moves(page), []);
    // The dot in its corner, against the colour the page has for it.
    assert.equal(await page.locator(".buddy circle").evaluate((dot: Element) => {
      const probe = document.body.appendChild(document.createElement("i")); probe.style.color = "var(--danger)";
      const wanted = getComputedStyle(probe).color; probe.remove();
      return getComputedStyle(dot).fill === wanted;
    }), true, "a failure is red");
    const mine = await open(t, dist, { chat: chatOf([asked, step(1)], [turn({ state: "interrupted" })], { session: "blocked" }), recovery: { gate: gate("blocked"), hold: null, onWords: true } });
    await mine.page.getByRole("heading", { name: "你让它停下了" }).waitFor({ timeout: 5_000 });
    await is(mine.page, "rest", "stop-own");
    assert.equal(await mine.page.locator("[data-doing]").count(), 0);
    assert.deepEqual(await moves(mine.page), [], "stopped long before anybody looked");
    await push(mine.page, "chat", says(chatOf([asked, step(1)], [turn({ id: "t1", state: "running", completedAt: null })], { session: "working" })));
    await mine.page.locator("[data-doing]").waitFor({ timeout: 3_000 });
    await push(mine.page, "chat", says(chatOf([asked, step(1)], [turn({ state: "interrupted", completedAt: now() })], { session: "blocked" })));
    await is(mine.page, "rest", "stop-own-now");
    assert.deepEqual(await moves(mine.page), ["buddy-breathe", "buddy-doze"], "seen to stop: it settles down");
    // Work goes on after it: that card is history.
    const next = [{ ...words("q2", "接着改", "t2"), occurredAt: at(6) }, { ...command, id: "s9", nativeItemId: "n9", turnId: "t2", occurredAt: at(7) }];
    await push(page, "chat", says(chatOf([...(failedChat() as any).segments[0].entries, ...next], [...(failedChat() as any).segments[0].turns, turn({ id: "t2", state: "running", startedAt: at(6), completedAt: null })], { session: "working" })));
    await is(page, "work", "after-stop");
    assert.equal(await page.locator("[data-dock]").getByRole("region", { name: "这一轮停了" }).count(), 0);
    assert.equal(await talk.getByRole("region", { name: "这一轮停了" }).locator(".buddy").count(), 0);
  });

  await t.test("done long before: found at rest. No connection: it rests and says so", async t => {
    const { page } = await open(t, dist, { chat: done() });
    await is(page, "rest", "rest-found");
    assert.deepEqual(await moves(page), []);
    const gone = page.locator("[data-doing]").getByText("连不上服务", { exact: true });
    await push(page, "link", { state: "offline", since: at(1) });
    await gone.waitFor({ timeout: 3_000 });
    await is(page, "rest", "offline");
    await push(page, "link", { state: "online", chat: true });
    await push(page, "chat", says(busy(command)));
    await is(page, "work", "back");
    await push(page, "link", { state: "offline", since: at(1) });
    await gone.waitFor({ timeout: 3_000 });
    await is(page, "rest", "offline-busy");
  });

  await t.test("less motion asked for: the same drawings and words, and no movement. The window away: it holds still", async t => {
    const { page } = await open(t, dist, { chat: busy() });
    await is(page, "think", "away");
    // Of what goes on for good: the page coming into view is a change with an end, which nothing holds.
    const state = () => page.evaluate(() => [...new Set(document.getAnimations().filter(item => "animationName" in item).map(item => item.playState))]);
    await page.evaluate(() => document.documentElement.setAttribute("data-away", ""));
    assert.deepEqual(await state(), ["paused"]);
    await page.evaluate(() => document.documentElement.removeAttribute("data-away"));
    assert.deepEqual(await state(), ["running"]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const [chat, mood, said] of [[busy(), "think", "正在想"], [busy(command), "work", "正在运行"], [done(), "rest", "做完了"]] as const) {
      await push(page, "chat", says(chat));
      await is(page, mood, `still-${mood}`);
      await page.locator("[data-doing]").getByText(said).waitFor({ timeout: 3_000 });
      assert.deepEqual(await moves(page), [], mood);
    }
  });

  await t.test("a reader of screens is told the words and neither the drawing nor the seconds", async t => {
    const { page } = await open(t, dist, { chat: busy(command) });
    await is(page, "work", "told");
    assert.equal(await page.locator(".buddy").getAttribute("aria-hidden"), "true");
    assert.equal(await page.locator("[data-doing]").getByRole("status").evaluate((node: any) => { const told = node.cloneNode(true); for (const drawn of told.querySelectorAll("[aria-hidden=true]")) drawn.remove(); return told.textContent; }), "正在运行 npm test");
  });
});
