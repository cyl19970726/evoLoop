// The desktop client's Today and goals pages, clicked in a real browser: a press chooses only what was aimed at, and says which. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { acceptanceConditions } from "@evoloop/contracts";
import { renderAcceptance } from "@evoloop/core/live-use";
import { modulePath, skip, uuid, sessionId, sessionKey, taskId, at, read, step, words, turn, chatOf, stood, open, pages, gate, stopped, failedChat, push, decided, request, toToday, now, pass, inHand, openWork } from "./desktop-pages-harness";
import { longerThan, rowsAt } from "./helpers/text-rows";

/** A project of `count` Tasks for 目标与任务: six goals with five stages each, every place in the shares of a project a few weeks old. */
function projectOf(count: number) {
  const now = Date.parse(at(0)), shares: Array<[string, number]> = [["used", 38], ["handed_over", 24], ["waiting_you", 6], ["waiting_other", 9], ["rework", 4], ["doing", 7], ["not_started", 8], ["cancelled", 4]];
  const places = shares.flatMap(([place, share]) => Array.from({ length: share }, () => place));
  const goals = Array.from({ length: 6 }, (_, n) => ({ id: uuid(6000 + n), outcome: `第 ${n + 1} 个目标：来的人自己就能办完`, measure: null }));
  const stages = Array.from({ length: 30 }, (_, n) => ({ id: uuid(7000 + n), goalId: goals[n % 6]!.id, name: `第 ${n + 1} 个阶段`, dueOn: new Date(now + (n - 9) * 86_400_000).toISOString().slice(0, 10),
    // The first stage of every goal is past its day, and this person looks back on it.
    ...n < 6 ? { status: "overdue_awaiting_review", statusLabel: "到期待回看" } : { status: "in_progress", statusLabel: "进行中" }, current: n < 6, reviewForYou: n < 6 }));
  const tasks = Array.from({ length: count }, (_, n) => {
    // 37 and 100 have no common divisor: every hundred Tasks hold each place exactly as often as its share says.
    const place = places[n * 37 % 100]!, stage = n % 23 === 7 ? null : stages[n * 7 % 30]!;
    return { id: uuid(100_000 + n), title: `第 ${n + 1} 件要办的事`, goalId: stage?.goalId ?? null, stageId: stage?.id ?? null, place, since: new Date(now - (n * 53 % 300 + 1) * 3_600_000).toISOString(),
      waitingOn: place === "waiting_other" ? "开发甲" : null, waitingTaskId: null, owner: null, forYou: place === "waiting_you", closed: place === "used", useDueAt: null, sessionId: null, pullRequest: null };
  });
  return { asOf: at(0), today: at(0).slice(0, 10), timeZone: "UTC", goals, stages, tasks, truncated: false };
}

/** 目标与任务 with a project of real size, in a window of this size. */
async function onGoals(t: TestContext, dist: string, width: number, height: number) {
  const opening = await open(t, dist, { chat: chatOf([], []), resources: { "resource:goalMap": read(projectOf(600)) } }), { page } = opening;
  await page.setViewportSize({ width, height });
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  await page.getByText("停在哪", { exact: true }).waitFor({ timeout: 5_000 });
  return opening;
}

const zoomOf = async (page: any) => Number(/(\d+)%/.exec(await page.getByRole("toolbar", { name: "缩放" }).innerText())![1]);

test("today: question code spans survive the small row, the card and both receipts", { skip, timeout: 30_000 }, async t => {
  assert.ok(modulePath);
  const dist = await pages();
  const title = "要改 `docs/` 吗？", detail = "先看 `README.md`。字面量 \\`保留\\`，标记 **照写**。", answer = "改 `index.md`";
  const asked = { ...request([answer, "暂缓"]), id: uuid(403), title, detail, at: at(5) };
  const others = [request(["要", "不要"]), { ...request(["要", "不要"]), id: uuid(402), at: at(4) }];
  const { page, sent } = await open(t, dist, { clock: now(), chat: chatOf([], []), decisions: [...others, asked] });
  await toToday(page);
  const small = page.getByRole("list", { name: "还在等的" }).getByRole("button", { name: /要改 docs\/ 吗？/ });
  await small.waitFor({ timeout: 3_000 });
  assert.deepEqual(await small.locator("code").allTextContents(), ["docs/"]);
  await small.press("Enter");
  const card = page.getByRole("region", { name: "需要你选择" }).filter({ has: page.getByRole("heading", { name: "要改 docs/ 吗？", exact: true }) });
  const option = card.getByRole("button", { name: "改 index.md", exact: true });
  await option.waitFor({ timeout: 3_000 });
  assert.deepEqual(await card.locator("code").allTextContents(), ["docs/", "README.md", "index.md"]);
  assert.match(await card.innerText(), /字面量 `保留`，标记 \*\*照写\*\*。/);
  await option.press("Enter");
  const kept = page.getByRole("region", { name: "等你" }).getByRole("status").filter({ hasText: "要改 docs/ 吗？：改 index.md" });
  await kept.waitFor({ timeout: 3_000 });
  assert.deepEqual(await kept.locator("code").allTextContents(), ["docs/", "index.md"]);
  assert.equal((await sent("command.run"))[0].command.answer, answer);
  await push(page, "resource:decisions", decided(others));
  await page.getByRole("heading", { name: "今天", exact: true }).click();
  await page.mouse.move(5, 5);
  const done = page.getByRole("region", { name: "今天定过的" }).getByRole("listitem").filter({ hasText: "要改 docs/ 吗？" });
  await done.waitFor({ timeout: 5_000 });
  assert.deepEqual(await done.locator("code").allTextContents(), ["docs/", "index.md"]);
  assert.doesNotMatch(await done.innerText(), /`/);

  await push(page, "resource:decisions", decided([{ kind: "task_question", id: uuid(404), title: "确认 `config.ts`", detail: "看 `src/`。",
    proposedBy: uuid(101), at: at(6), taskId, discussionId: uuid(405), eventId: uuid(406) }]));
  const elsewhere = page.getByRole("region", { name: "确认 config.ts", exact: true });
  await elsewhere.waitFor({ timeout: 3_000 });
  assert.deepEqual(await elsewhere.locator("code").allTextContents(), ["config.ts", "src/"]);
});

const focused = (page: any): Promise<{ tag: string; words: string; task: boolean; canvas: boolean }> => page.evaluate(() => {
  const on = document.activeElement as HTMLElement;
  return { tag: on.tagName, words: on.innerText ?? "", task: !!on.dataset.task, canvas: !!on.closest(".goal-canvas") };
});

/** The zoom comes to stand: it gets there with a short way. */
const zoomed = async (page: any, fits: (percent: number) => boolean, what: string) => {
  let percent = 0;
  for (const until = Date.now() + 3_000; Date.now() < until; await page.waitForTimeout(50)) if (fits(percent = await zoomOf(page))) return percent;
  assert.fail(`${what}: ${percent}%`);
};

test("a press on the desktop pages chooses only what was aimed at", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  // By where the pointer is, as a hand does it: a press by element would follow the element wherever it went.
  const spot = async (locator: any) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2] as const; };
  const asks = (n: number) => ({ ...request(["要", "不要"]), id: uuid(400 + n), title: `第 ${n} 件要定的事`, detail: `第 ${n} 件要定的事` });

  await t.test("today: a second press meant for the card that was answered chooses nothing, and its line stays while the pointer is there", async t => {
    const { page, sent } = await open(t, dist, { clock: now(), chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asks(1), asks(2), asks(3)] });
    await toToday(page);
    const first = page.getByRole("region", { name: "需要你选择" }).filter({ hasText: "第 1 件" });
    await first.waitFor();
    await stood(page);
    const [x, y] = await spot(first.getByRole("button", { name: "要" }).first());
    await page.mouse.click(x, y);
    await push(page, "resource:decisions", decided([asks(2), asks(3)]));
    await page.waitForTimeout(200);
    await page.mouse.click(x, y);
    await page.waitForTimeout(300);
    assert.equal((await sent("command.run")).length, 1);
    const line = page.locator("[data-kept]").filter({ hasText: "第 1 件要定的事：要" });
    await pass(page, 2_300);
    assert.equal(await line.count(), 1, "the pointer is still on it");
    await page.mouse.move(5, 5);
    await line.waitFor({ state: "detached", timeout: 3_000 });
    await page.getByRole("region", { name: "今天定过的" }).getByText("第 1 件要定的事").waitFor({ timeout: 1_000 });
  });

  await t.test("today: a second press on 接着做 does not set another agent going", async t => {
    const other = uuid(201), member = (id: string, name: string, session: string, state: string) =>
      ({ id, name, roleId: uuid(100), chat: { sessionKey }, sessionId: session, state, sessionIds: [session] });
    const team = (first: string) => read({ members: [member("m1", "开发甲", sessionId, first), member("m2", "开发乙", other, "blocked")] });
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { "resource:team": team("blocked"),
      [`resource:recovery:${other}`]: read(stopped(true)), "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) } });
    await toToday(page);
    const card = page.getByRole("region", { name: "开发甲停住了" });
    await page.getByRole("region", { name: "开发乙停住了" }).waitFor();
    // Stopped looks one way everywhere: a red dot, and no yellow triangle.
    assert.equal(await card.locator("svg.lucide-triangle-alert").count(), 0);
    assert.equal(await card.getByRole("heading").locator("span[aria-hidden='true']").evaluate((dot: Element) => getComputedStyle(dot).backgroundColor),
      await page.evaluate(() => { const probe = document.createElement("i"); probe.style.backgroundColor = "var(--danger)"; document.body.append(probe); const seen = getComputedStyle(probe).backgroundColor; probe.remove(); return seen; }));
    await card.getByRole("button", { name: "接着做", exact: true }).waitFor();
    await page.waitForTimeout(700);
    const [x, y] = await spot(card.getByRole("button", { name: "接着做", exact: true }));
    await page.mouse.click(x, y);
    await push(page, "resource:team", team("idle"));
    await page.waitForTimeout(200);
    await page.mouse.click(x, y);
    await page.waitForTimeout(400);
    assert.deepEqual((await sent("command.run")).map(item => item.command.sessionId), [sessionId]);
    const line = page.locator("[data-kept]").filter({ hasText: "开发甲接着做了" });
    await line.waitFor({ timeout: 1_000 });
    await page.mouse.move(5, 5);
    await line.waitFor({ state: "detached", timeout: 4_000 });
    await page.getByRole("region", { name: "今天定过的" }).getByRole("listitem").filter({ hasText: "开发甲" }).filter({ hasText: "接着做了" }).waitFor({ timeout: 1_000 });
  });

  await t.test("today: a card that was just moved down by another takes no press for a moment", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), decisions: [asks(1)], resources: {
      "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) } });
    await toToday(page);
    const yes = page.getByRole("region", { name: "需要你选择" }).getByRole("button", { name: "要" }).first();
    await yes.waitFor();
    await page.waitForTimeout(700);
    const before = await spot(yes);
    await push(page, "resource:team", read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] }] }));
    await page.getByRole("region", { name: "开发甲停住了" }).waitFor();
    const [x, y] = await spot(yes);
    assert.ok(y > before[1] + 40, "it was moved down");
    await page.mouse.click(x, y);
    await page.waitForTimeout(300);
    assert.equal((await sent("command.run")).length, 0);
    await stood(page);
    await page.mouse.click(...(await spot(yes)));
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 2_000 });
  });

  await t.test("a number in a card only marks a choice: Enter takes it, and more typing takes the number into the box", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), box = page.getByRole("textbox", { name: "给开发甲发消息" }), second = card.getByRole("button", { name: /页头右侧/ });
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.waitForTimeout(200);
    assert.equal(await second.getAttribute("aria-pressed"), "true");
    assert.equal((await sent("command.run")).length, 0, "not before Enter");
    // Latin keys, as they arrive with the focus on a card: no input method composes there.
    await page.keyboard.type("ge");
    assert.equal(await box.inputValue(), "2ge");
    assert.equal(await second.getAttribute("aria-pressed"), "false");
    await box.fill("");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("1");
    await page.keyboard.press("2");
    await page.keyboard.press("Space");
    assert.equal(await box.inputValue(), "12 ");
    await box.fill("");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("7");
    assert.equal(await box.inputValue(), "7", "no such choice: it is words");
    await box.fill("");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("1");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    assert.equal((await sent("command.run")).length, 0, "taken back");
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 3_000 });
    assert.equal((await sent("command.run"))[0].command.answer, "页头右侧");
    assert.equal((await sent("chat.send")).length, 0);
  });

  // The card is pressed and no answer comes back; what it asked about then leaves the list.
  const pressedUnanswered = async (t: TestContext, mode: "lost" | "slow") => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    await toToday(page);
    await page.evaluate(`window.${mode} = true`);
    await page.getByRole("button", { name: /页面顶部/ }).click();
    return page;
  };
  const said = (answer: string) => ({ ...decided([]), data: { ...decided([]).data, recentlyAnswered: [{ id: uuid(400), title: "搜索框放哪里", answer, at: new Date().toISOString(), state: "answered", sessionId }] } });
  const text = (page: any) => page.locator("main").innerText();

  await t.test("today: an answer nobody confirmed is not said to be what was chosen", async t => {
    // Somebody else answered the other way first.
    const page = await pressedUnanswered(t, "lost");
    await push(page, "resource:decisions", said("页头右侧"));
    await page.locator("[data-kept]").filter({ hasText: "已经定了：页头右侧" }).waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await text(page), /定了：页面顶部|搜索框放哪里：页面顶部/);
    await page.mouse.move(5, 5);
    await page.locator("[data-kept]").waitFor({ state: "detached", timeout: 4_000 });
    const after = page.getByRole("region", { name: "今天定过的" });
    await after.getByText("页头右侧").waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await text(page), /页面顶部/);
    // Withdrawn, or run out: nothing says what was chosen, so nothing is said to have been.
    const gone = await pressedUnanswered(t, "lost");
    await push(gone, "resource:decisions", decided([]));
    await gone.locator("[data-kept]").filter({ hasText: "已经不在了" }).waitFor({ timeout: 3_000 });
    await gone.mouse.move(5, 5);
    await gone.locator("[data-kept]").waitFor({ state: "detached", timeout: 4_000 });
    assert.doesNotMatch(await text(gone), /定了|页面顶部/);
  });

  await t.test("today: the list can hear of an answer before the press does, and the press still has its line", async t => {
    const page = await pressedUnanswered(t, "slow");
    await push(page, "resource:decisions", said("页面顶部"));
    await page.locator("[data-kept]").filter({ hasText: "已经定了：页面顶部" }).waitFor({ timeout: 3_000 });
    await page.evaluate(`window.answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() })`);
    await page.locator("[data-kept]").filter({ hasText: /^搜索框放哪里：页面顶部$/ }).waitFor({ timeout: 3_000 });
  });

  await t.test("today: a release nobody confirmed says went on only when it is read to be so", async t => {
    const name = "开发甲 `值班`", member = { id: "m1", name, roleId: uuid(100), chat: { sessionKey }, sessionId, sessionIds: [sessionId] };
    for (const [members, line] of [
      [[], "已经不在了"],
      [[{ ...member, state: "working" }], `${name}接着做了`],
    ] as const) {
      const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), clock: now(), resources: { "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
        "resource:team": read({ members: [{ ...member, name: "开发甲", state: "blocked" }] }) } });
      await toToday(page);
      await push(page, "resource:team", read({ members: [{ ...member, state: "blocked" }] }));
      const release = page.getByRole("region", { name: `${name}停住了` }).getByRole("button", { name: "接着做", exact: true });
      await release.waitFor();
      await stood(page);
      await page.evaluate("window.lost = true");
      await release.click();
      await push(page, "resource:team", read({ members }));
      await page.locator("[data-kept]").filter({ hasText: line }).waitFor({ timeout: 3_000 });
      if (line === "已经不在了") assert.doesNotMatch(await text(page), /接着做了/);
      else {
        await page.getByRole("heading", { name: "今天", exact: true }).click();
        await page.mouse.move(5, 5);
        const receipt = page.getByRole("region", { name: "今天定过的" }).getByRole("listitem").filter({ hasText: name });
        await receipt.waitFor({ timeout: 5_000 });
        assert.equal(await receipt.locator("code").count(), 0);
      }
    }
  });

  await t.test("a card that takes no press yet looks it", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    await push(page, "resource:decisions", decided([request(["页面顶部", "页头右侧"])]));
    const option = page.getByRole("button", { name: /页面顶部/ });
    await option.waitFor();
    const faded = () => option.evaluate((element: Element) => Number(getComputedStyle(element).opacity));
    assert.ok(await faded() < 0.8, "faded while it takes nothing");
    await stood(page);
    await page.waitForTimeout(250);
    assert.equal(await faded(), 1);
  });

  await t.test("a press on a button in the chat is not reading it: Enter still sends", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下"), step(1)], [turn()]) });
    const box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await box.fill("打好的一句");
    await page.getByRole("button", { name: /跑了/ }).click();
    await page.waitForTimeout(100);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 2_000 });
    assert.equal((await sent("chat.send")).length, 1);
  });

  await t.test("after a number, a button reached by Tab still takes Space, and the number goes nowhere", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 2_000 });
    assert.equal((await sent("command.run"))[0].command.answer, "页面顶部");
    assert.equal(await page.getByRole("textbox", { name: "给开发甲发消息" }).inputValue(), "");
  });

  await t.test("offline, a number and Enter send nothing and show nothing as chosen", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" });
    await push(page, "link", { state: "offline", chat: false });
    await card.getByText("离线，接上以后才能选").waitFor();
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await card.getByText("离线，还没送出").waitFor({ timeout: 2_000 });
    assert.equal(await card.locator('[aria-pressed="true"]').count(), 0);
    assert.equal((await sent("command.run")).length, 0);
    await push(page, "link", { state: "online", chat: true });
    await card.getByText("离线，还没送出").waitFor({ state: "detached", timeout: 2_000 });
    assert.equal(await card.locator('[aria-pressed="true"]').count(), 0);
  });

  // By real coordinates: what the hand aims at is what it gets, for as long as it stays among the cards.
  const quiet = { "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) };
  const asked = (page: any, n: number) => page.getByRole("region", { name: "需要你选择" }).filter({ hasText: `第 ${n} 件` });
  const yesOf = (page: any, n: number) => asked(page, n).getByRole("button", { name: "要" }).first();
  const answeredIds = async (sent: (name: string) => Promise<any[]>) => (await sent("command.run")).map(item => item.command.requestId);
  const three = async (t: TestContext, width: number) => {
    const found = await open(t, dist, { clock: now(), chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asks(1), asks(2), asks(3)], resources: quiet });
    await found.page.setViewportSize({ width, height: 800 });
    await toToday(found.page);
    await asked(found.page, 2).waitFor();
    await stood(found.page);
    return found;
  };

  await t.test("today: with no link a question has waited what it had when the service was last heard from", async t => {
    const { page } = await three(t, 1280);
    const waited = () => asked(page, 1).getByText(/^等了/).innerText();
    const heard = await page.evaluate(() => new Date().toISOString()), before = await waited();
    await push(page, "link", { state: "offline", since: heard, heardAt: heard, error: { code: "UNREACHABLE", message: "连不上服务。" } });
    await page.clock.fastForward(96 * 3_600_000);
    await page.waitForTimeout(200);
    assert.equal(await waited(), before);
  });

  await t.test("today: with a link, a reading of the open work that could not be taken again does not cut a question's wait short", async t => {
    const { page } = await three(t, 1280);
    const waited = () => asked(page, 1).getByText(/^等了/).innerText();
    await page.clock.fastForward(3 * 3_600_000);
    await page.waitForTimeout(200);
    const before = await waited();
    assert.doesNotMatch(before, /不到/);
    await push(page, "resource:openWork", { data: { tasks: [], more: false }, readAt: at(-10_000), freshness: "failed", error: { code: "INTERNAL", message: "读不到。" } });
    await page.waitForTimeout(200);
    assert.equal(await waited(), before);
  });

  for (const [name, width] of [["side by side", 1280], ["in one column", 900]] as const) {
    await t.test(`today, ${name}: the first answered, a wait, then over to the second: the second is what is answered`, async t => {
      const { page, sent } = await three(t, width);
      const second = await spot(yesOf(page, 2));
      await page.mouse.click(...await spot(yesOf(page, 1)));
      await push(page, "resource:decisions", decided([asks(2), asks(3)]));
      await pass(page, 3_000);
      await page.mouse.move(...second, { steps: 8 });
      await page.waitForTimeout(700);
      await page.mouse.click(...second);
      await page.waitForTimeout(300);
      assert.deepEqual(await answeredIds(sent), [uuid(401), uuid(402)]);
    });
  }

  await t.test("today: a stop that arrives while the person is among the cards comes last, and moves none of them", async t => {
    const member = (state: string) => read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state, sessionIds: [sessionId] }] });
    const { page, sent } = await open(t, dist, { clock: now(), chat: failedChat(), recovery: stopped(true), decisions: [asks(1), asks(2), asks(3)], resources: { ...quiet, "resource:team": member("idle") } });
    await toToday(page);
    await asked(page, 1).waitFor();
    await stood(page);
    const first = await spot(yesOf(page, 1));
    await page.mouse.move(...first);
    await push(page, "resource:team", member("blocked"));
    const release = page.getByRole("region", { name: "开发甲停住了" });
    await release.waitFor();
    await pass(page, 1_200);
    assert.ok((await release.boundingBox())!.y > (await asked(page, 2).boundingBox())!.y, "the new card is below what was there");
    await page.mouse.click(...first);
    await page.waitForTimeout(300);
    assert.deepEqual(await answeredIds(sent), [uuid(401)]);
  });

  await t.test("today: of three stopped agents, the one aimed at is the one set going", async t => {
    const ids = [sessionId, uuid(201), uuid(202)], names = ["开发甲", "开发乙", "开发丙"];
    const team = (idle: number) => read({ members: ids.map((id, index) => ({ id: `m${index}`, name: names[index], roleId: uuid(100), chat: { sessionKey }, sessionId: id, state: index < idle ? "idle" : "blocked", sessionIds: [id] })) });
    const { page, sent } = await open(t, dist, { clock: now(), chat: failedChat(), recovery: stopped(true), resources: { ...quiet, "resource:team": team(0),
      ...Object.fromEntries(ids.slice(1).map(id => [`resource:recovery:${id}`, read(stopped(true))])) } });
    await toToday(page);
    const release = (name: string) => page.getByRole("region", { name: `${name}停住了` }).getByRole("button", { name: "接着做", exact: true });
    await release("开发丙").waitFor();
    await page.waitForTimeout(700);
    const second = await spot(release("开发乙"));
    await page.mouse.click(...await spot(release("开发甲")));
    await push(page, "resource:team", team(1));
    await pass(page, 3_000);
    await page.mouse.move(...second, { steps: 8 });
    await page.waitForTimeout(700);
    await page.mouse.click(...second);
    await page.waitForTimeout(300);
    assert.deepEqual((await sent("command.run")).map(item => item.command.sessionId), ids.slice(0, 2));
  });

  await t.test("today: with the large places done, the rest come up on a press; after the person has left, the lines go to 今天定过的, once each", async t => {
    const { page, sent } = await three(t, 1280);
    const places = [await spot(yesOf(page, 1)), await spot(yesOf(page, 2))] as const;
    await page.mouse.click(...places[0]);
    await push(page, "resource:decisions", decided([asks(2), asks(3)]));
    await page.mouse.click(...places[1]);
    await push(page, "resource:decisions", decided([asks(3)]));
    const more = page.getByRole("button", { name: "看下面 1 件" });
    await more.waitFor({ timeout: 2_000 });
    const [x, y] = await spot(more);
    for (const place of places) assert.ok(Math.hypot(x - place[0], y - place[1]) > 40, "not where an option was");
    await pass(page, 2_500);
    assert.equal(await page.locator("[data-kept]").count(), 2, "nothing is taken away while the person is there");
    assert.equal(await asked(page, 3).count(), 0);
    await more.click();
    await asked(page, 3).waitFor({ timeout: 1_000 });
    await page.mouse.click(...await spot(yesOf(page, 3)));
    assert.equal((await sent("command.run")).length, 2, "a card just brought up takes no press");
    await stood(page);
    await page.mouse.click(...await spot(yesOf(page, 3)));
    await push(page, "resource:decisions", decided([]));
    await page.locator("[data-kept]").waitFor({ timeout: 1_000 });
    await page.mouse.move(5, 5);
    await pass(page, 1_000);
    assert.equal(await page.locator("[data-kept]").count(), 1, "gone for less than two seconds");
    await page.locator("[data-kept]").waitFor({ state: "detached", timeout: 3_000 });
    const said = page.getByRole("region", { name: "今天定过的" });
    await said.waitFor({ timeout: 1_000 });
    for (const n of [1, 2, 3]) assert.equal(await page.getByText(`第 ${n} 件要定的事`).count(), 1);
  });

  await t.test("today: a card held at its height still shows what is said in it, and moves no other", async t => {
    const { page } = await three(t, 900);
    await page.evaluate("window.refuse = { code: 'SOMETHING_NEW', message: 'nope' }");
    const below = (await asked(page, 2).boundingBox())!.y;
    await page.mouse.click(...await spot(yesOf(page, 1)));
    const said = asked(page, 1).getByRole("alert").filter({ hasText: "服务没有收" });
    await said.waitFor({ timeout: 3_000 });
    const [line, place] = [(await said.boundingBox())!, (await asked(page, 1).locator("..").boundingBox())!];
    assert.ok(line.y >= place.y && line.y + line.height <= place.y + place.height + 1, "in view, inside the room the card had");
    assert.ok(Math.abs((await asked(page, 2).boundingBox())!.y - below) < 1);
  });

  await t.test("who may not send to it gets no box, and is told whom to ask", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    await push(page, "resource:me", read({ mayRelease: false, mayMessage: false }));
    await page.getByText("你没有给它发话的权限。要发话，找项目管理员开。").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByRole("textbox").count(), 0);
  });
});

test("what a press on the desktop pages leaves behind says which thing, and loses none", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  // By where the pointer is, as a hand does it: a press by element would follow the element wherever it went.
  const spot = async (locator: any) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2] as const; };
  const asks = (n: number) => ({ ...request(["要", "不要"]), id: uuid(400 + n), title: `第 ${n} 件要定的事`, detail: `第 ${n} 件要定的事` });

  const quiet = { "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) };
  const asked = (page: any, n: number) => page.getByRole("region", { name: "需要你选择" }).filter({ hasText: `第 ${n} 件` });
  const yesOf = (page: any, n: number) => asked(page, n).getByRole("button", { name: "要" }).first();
  const answeredIds = async (sent: (name: string) => Promise<any[]>) => (await sent("command.run")).map(item => item.command.requestId);
  const three = async (t: TestContext, width: number) => {
    const found = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asks(1), asks(2), asks(3)], resources: quiet });
    await found.page.setViewportSize({ width, height: 800 });
    await toToday(found.page);
    await asked(found.page, 2).waitFor();
    await stood(found.page);
    return found;
  };

  const team = (state: string) => read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state, sessionIds: [sessionId] }] });
  const waitingOn = (page: any) => page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 2_000 });

  await t.test("today: two lines side by side each say which thing they were", async t => {
    const { page } = await three(t, 1280);
    const places = [await spot(yesOf(page, 1)), await spot(yesOf(page, 2))] as const;
    await page.mouse.click(...places[0]);
    await push(page, "resource:decisions", decided([asks(2), asks(3)]));
    await page.mouse.click(...places[1]);
    await push(page, "resource:decisions", decided([asks(3)]));
    for (const n of [1, 2]) await page.locator("[data-kept]").filter({ hasText: `第 ${n} 件要定的事：要` }).waitFor({ timeout: 1_000 });
  });

  await t.test("today: an agent not heard of for a moment, then stopped as before, keeps its card", async t => {
    const { page } = await open(t, dist, { clock: now(), chat: failedChat(), recovery: stopped(true), resources: { ...quiet, "resource:team": team("blocked") } });
    await toToday(page);
    const release = page.getByRole("region", { name: "开发甲停住了" }).getByRole("button", { name: "接着做", exact: true });
    await release.waitFor();
    await stood(page);
    await page.evaluate("window.lost = true");
    await page.mouse.click(...await spot(release));
    await waitingOn(page);
    await push(page, "resource:team", team("unknown"));
    const line = page.locator("[data-kept]").filter({ hasText: "开发甲：已经不在了" });
    await line.waitFor({ timeout: 1_000 });
    assert.equal(await line.locator("svg.lucide-check").count(), 0, "nothing says it was done");
    await push(page, "resource:team", team("blocked"));
    await release.waitFor({ timeout: 1_000 });
    await page.mouse.move(5, 5);
    await pass(page, 4_500);
    assert.equal(await release.count(), 1);
    assert.equal(await page.locator("[data-kept]").count(), 0);
  });

  await t.test("today: options that move inside a card that does not take no press for a moment", async t => {
    const long = (n: number, lines: number) => ({ ...asks(n), detail: Array.from({ length: lines }, (_, at) => `第 ${at + 1} 行`).join("\n") });
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [long(1, 1), long(2, 7)], resources: quiet });
    await toToday(page);
    await asked(page, 2).waitFor();
    await stood(page);
    const before = [await asked(page, 1).boundingBox(), await yesOf(page, 1).boundingBox()];
    await page.mouse.move(before[1]!.x + 5, before[1]!.y + 5);
    await push(page, "resource:decisions", decided([long(1, 3), long(2, 7)]));
    await asked(page, 1).getByText("第 3 行").waitFor({ timeout: 1_000 });
    const after = [await asked(page, 1).boundingBox(), await yesOf(page, 1).boundingBox()];
    assert.ok(Math.abs(after[0]!.height - before[0]!.height) < 1 && Math.abs(after[0]!.y - before[0]!.y) < 1, "the card stayed where it was");
    assert.ok(after[1]!.y - before[1]!.y > 30, "its options did not");
    await page.mouse.click(...await spot(yesOf(page, 1)));
    await page.waitForTimeout(200);
    assert.equal((await sent("command.run")).length, 0);
    await stood(page);
    await page.mouse.click(...await spot(yesOf(page, 1)));
    await waitingOn(page);
  });

  await t.test("today: a card nobody has confirmed, put into the row and brought back, is still being checked", async t => {
    const { page, sent } = await three(t, 1280);
    await push(page, "operations", [{ operationId: "lost-1", type: "decision.request.answer", state: "unconfirmed", createdAt: at(3), error: null }]);
    await page.evaluate("window.lost = true");
    await page.mouse.click(...await spot(yesOf(page, 1)));
    await asked(page, 1).getByText("还没确认收到，正在核对。").waitFor({ timeout: 2_000 });
    const chip = (n: number) => page.getByRole("list", { name: "还在等的" }).getByRole("button", { name: new RegExp(`第 ${n} 件`) });
    await chip(3).click();
    await chip(1).waitFor({ timeout: 1_000 });
    await page.waitForTimeout(600);
    await chip(1).click();
    await asked(page, 1).getByText("还没确认收到，正在核对。").waitFor({ timeout: 1_000 });
    assert.equal(await yesOf(page, 1).isDisabled(), true);
    assert.equal((await sent("command.run")).length, 1);
  });

  await t.test("today: the small cards are one width and fill their row, as far from the large ones as those are from each other", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asks(1), asks(2), asks(3), asks(4)], resources: quiet });
    await page.setViewportSize({ width: 1440, height: 800 });
    await toToday(page);
    const chips = page.getByRole("list", { name: "还在等的" }).getByRole("listitem");
    await chips.nth(1).waitFor({ timeout: 5_000 });
    const [left, right] = [(await asked(page, 1).locator("..").boundingBox())!, (await asked(page, 2).locator("..").boundingBox())!];
    const [first, second] = [(await chips.nth(0).boundingBox())!, (await chips.nth(1).boundingBox())!];
    const near = (a: number, b: number) => Math.abs(a - b) < 1;
    assert.ok(near(first.width, second.width), `one width: ${first.width} and ${second.width}`);
    assert.ok(near(first.x, left.x) && near(second.x + second.width, right.x + right.width), "both edges are straight");
    const between = right.x - (left.x + left.width);
    assert.ok(near(second.x - (first.x + first.width), between) && near(first.y - (left.y + left.height), between), "one gap, across and down");
  });

  await t.test("today: a stop still being read holds its place, and its button stays in view", async t => {
    const unread = { kind: "snapshot", snapshot: { data: null, readAt: null, freshness: "checking", error: null } };
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), decisions: [asks(1)], resources: { ...quiet, chat: unread, "resource:team": team("blocked") } });
    await toToday(page);
    const card = page.getByRole("region", { name: "开发甲停住了" }), release = card.getByRole("button", { name: "接着做", exact: true });
    await release.waitFor();
    await stood(page);
    await page.mouse.move(...await spot(yesOf(page, 1)));
    const below = (await asked(page, 1).boundingBox())!.y;
    const half = chatOf([words("q", "把导出跑过"), { ...step(1), state: "interrupted", exitCode: null, durationMs: null }], [turn({ state: "failed", failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });
    await push(page, "chat", { kind: "snapshot", snapshot: read(half) });
    await card.getByText("上一步可能已经做了一半。").waitFor({ timeout: 1_000 });
    await page.waitForTimeout(100);
    assert.ok(Math.abs((await asked(page, 1).boundingBox())!.y - below) < 1, "nothing under it moved");
    const [button, place] = [(await release.boundingBox())!, (await card.locator("..").boundingBox())!];
    assert.ok(button.y >= place.y && button.y + button.height <= place.y + place.height + 1, "the button is inside the room the card had");
  });

  const chips = (page: any) => page.getByRole("list", { name: "还在等的" }).getByRole("button");
  const focused = (page: any) => page.evaluate(() => { const at = document.activeElement!; return `${at.getAttribute("aria-label") ?? at.tagName} ${(at as HTMLElement).innerText ?? ""}`; });

  await t.test("today: four Tasks whose day of real use has come are still told apart by name", async t => {
    const titles = ["结算页右上角的订单金额靠右对齐", "按钮按下去以后没有任何反应要补上", "导出按钮旁边的那句说明改短一些", "地址栏太长换行以后盖住了下面的字"];
    const mine = titles.map((title, n) => ({ id: uuid(500 + n), title, goalId: null, stageId: null, place: "handed_over", since: at(0), waitingOn: null, waitingTaskId: null, owner: null,
      forYou: true, closed: false, useDueAt: at(1), sessionId: null, pullRequest: null }));
    const details = Object.fromEntries(mine.map(task => [`resource:task:${task.id}`, read({ task: { id: task.id, title: task.title, state: "in_progress", owner: "worker" }, revision: { id: "r", createdAt: at(0) },
      proposal: { consumer: "owner" }, deliveries: [], observations: [], closures: [],
      completion: { boundary: "used", handedOver: { handedOverAt: at(0) }, liveUse: { plan: { by: "owner", dueAt: at(1), where: "结算页右上角的订单金额那一栏" }, records: [] } } })]));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: at(8), resources: { ...quiet, ...details,
      "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], tasks: mine, truncated: false }) } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await toToday(page);
    const row = page.getByRole("list", { name: "还在等的" });
    await row.getByText("去用一次").nth(3).waitFor({ timeout: 5_000 });
    for (const width of [1440, 760]) {
      await page.setViewportSize({ width, height: 900 });
      await stood(page);
      for (const title of titles) {
        const name = (await row.getByText(title, { exact: true }).boundingBox())!;
        assert.ok(name.width >= 100, `${width}: the name has ${Math.round(name.width)}px`);
      }
    }
  });

  await t.test("today: the keyboard goes with the card it brought up", async t => {
    const { page } = await three(t, 1280);
    await chips(page).first().focus();
    await page.keyboard.press("Enter");
    await asked(page, 3).waitFor({ timeout: 1_000 });
    await page.waitForTimeout(100);
    assert.match(await focused(page), /^需要你选择 [^]*第 3 件/);
    // And by 看下面.
    for (const n of [3, 2]) { await asked(page, n).locator("button[aria-pressed]").first().focus(); await page.keyboard.press("Enter"); await push(page, "resource:decisions", decided(n === 3 ? [asks(1), asks(2)] : [asks(1)])); }
    const more = page.getByRole("button", { name: /看下面/ });
    await more.waitFor({ timeout: 2_000 });
    await more.focus();
    await page.keyboard.press("Enter");
    await asked(page, 1).waitFor({ timeout: 1_000 });
    await page.waitForTimeout(100);
    assert.match(await focused(page), /^需要你选择 [^]*第 1 件/);
  });

  await t.test("today: a second press on a small one does not put the first back", async t => {
    const { page } = await three(t, 1280);
    const [x, y] = await spot(chips(page).first());
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
    assert.equal(await asked(page, 3).count(), 1);
    await stood(page);
    await page.mouse.click(x, y);
    await asked(page, 3).waitFor({ state: "detached", timeout: 1_000 });
  });

  await t.test("today: released, then stopped again: one line for the first, the new card, and two done today", async t => {
    const again = { gate: { ...gate("blocked"), causeId: uuid(10), version: 5 }, hold: stopped(true).hold };
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { ...quiet, "resource:team": team("blocked") } });
    await toToday(page);
    const release = page.getByRole("region", { name: "开发甲停住了" }).getByRole("button", { name: "接着做", exact: true });
    await release.waitFor();
    await stood(page);
    await page.mouse.click(...await spot(release));
    await page.locator("[data-kept]").filter({ hasText: "开发甲接着做了" }).waitFor({ timeout: 1_000 });
    await push(page, "resource:team", team("idle"));
    await page.waitForTimeout(300);
    // Stopped again: what was read of the first stop is still here until the new reason arrives.
    await push(page, "resource:team", team("blocked"));
    await page.waitForTimeout(300);
    await push(page, `resource:recovery:${sessionId}`, read(again));
    await release.waitFor({ timeout: 2_000 });
    await stood(page);
    assert.equal(await page.locator("[data-kept]").count(), 1);
    await page.mouse.click(...await spot(release));
    await push(page, "resource:team", team("idle"));
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[data-kept]").count(), 2);
    await page.mouse.move(5, 5);
    const said = page.getByRole("region", { name: "今天定过的" });
    await said.waitFor({ timeout: 5_000 });
    await page.locator("[data-kept]").first().waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await said.getByRole("listitem").count(), 2);
  });

  await t.test("today: stopped again with what was read of the stop before still here: one card, no line for what was never pressed", async t => {
    const again = { gate: { ...gate("blocked"), causeId: uuid(10), version: 5 }, hold: stopped(true).hold };
    for (const lost of [false, true]) {
      const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { ...quiet, "resource:team": team("blocked") } });
      await toToday(page);
      const release = page.getByRole("region", { name: "开发甲停住了" }).getByRole("button", { name: "接着做", exact: true });
      const kept = page.locator("[data-kept]");
      await release.waitFor();
      await stood(page);
      if (lost) await page.evaluate("window.lost = true");
      else {
        await page.mouse.click(...await spot(release));
        await kept.first().waitFor({ timeout: 1_000 });
        await push(page, "resource:team", team("idle"));
        await page.mouse.move(5, 5);
        await kept.first().waitFor({ state: "detached", timeout: 5_000 });
        await push(page, "resource:team", team("blocked"));
        // What shows is the stop before, from what was last read of it.
        const old = page.getByRole("region", { name: "开发甲停住了" });
        await old.waitFor({ timeout: 2_000 });
        await page.mouse.move(...await spot(old));
      }
      if (lost) { await page.mouse.click(...await spot(release)); await page.waitForTimeout(300); }
      await page.waitForTimeout(300);
      await push(page, `resource:recovery:${sessionId}`, read(again));
      await page.waitForTimeout(400);
      assert.equal(await kept.count(), 0);
      assert.equal(await release.count(), 1);
    }
  });

  await t.test("today: what cannot be chosen while it is checked looks it, and the card keeps its bottom", async t => {
    const { page } = await three(t, 1280);
    await push(page, "operations", [{ operationId: "lost-1", type: "decision.request.answer", state: "unconfirmed", createdAt: at(3), error: null }]);
    await page.evaluate("window.lost = true");
    const height = (await asked(page, 1).boundingBox())!.height;
    await page.mouse.click(...await spot(yesOf(page, 1)));
    await asked(page, 1).getByText("还没确认收到，正在核对。").waitFor({ timeout: 2_000 });
    await stood(page);
    const other = asked(page, 1).getByRole("button", { name: "不要" });
    assert.ok(await other.evaluate((element: Element) => Number(getComputedStyle(element).opacity)) < 0.8);
    // Nothing is added to its height, so nothing of it is cut off.
    assert.ok(Math.abs((await asked(page, 1).boundingBox())!.height - height) < 1);
    const [talk, place] = [(await asked(page, 1).getByRole("button", { name: "去聊天" }).boundingBox())!, (await asked(page, 1).locator("..").boundingBox())!];
    assert.ok(talk.y + talk.height <= place.y + place.height);
    // The service goes while it is being checked: two lines are said, in the same room.
    await push(page, "link", { state: "offline" });
    await asked(page, 1).getByText("离线，接上以后才能选").waitFor({ timeout: 2_000 });
    assert.ok(Math.abs((await asked(page, 1).boundingBox())!.height - height) < 1);
    await push(page, "link", { state: "online", chat: true });
    await asked(page, 2).getByRole("button", { name: "都不合适，跟它说一句" }).click();
    await asked(page, 2).getByRole("textbox").fill("先等等");
    const [whole, inside] = [(await asked(page, 2).boundingBox())!, (await asked(page, 2).locator("..").boundingBox())!];
    assert.ok(whole.y + whole.height <= inside.y + inside.height + 1, "the box it opens takes the room of the line it replaces");
  });

  await t.test("who may not send or release: no first word is asked for, and who can set it going is named", async t => {
    const none = read({ mayRelease: false, mayMessage: false });
    const held = read({ gate: gate("blocked"), hold: null }), free = read({ gate: null, hold: null }), recovery = `resource:recovery:${sessionId}`;
    const { page } = await open(t, dist, { chat: chatOf([], []), resources: { ...quiet, "resource:team": team("blocked") } });
    await page.getByText("跟开发甲说第一句话").waitFor({ timeout: 2_000 });
    // Held with nothing said yet: the card of the stop stands where the first words are asked for.
    await push(page, recovery, held);
    await page.getByRole("region", { name: "停住了" }).waitFor({ timeout: 2_000 });
    assert.equal(await page.getByText("跟开发甲说第一句话").count(), 0);
    await push(page, recovery, free);
    await page.getByText("跟开发甲说第一句话").waitFor({ timeout: 2_000 });
    await push(page, "resource:me", none);
    await page.getByText("跟开发甲说第一句话").waitFor({ state: "detached", timeout: 2_000 });
    await push(page, recovery, held);
    await toToday(page);
    await push(page, "resource:me", none);
    await page.getByRole("list", { name: "停住的" }).getByText("要统筹来点“接着做”。").waitFor({ timeout: 2_000 });
  });
});

test("the goals page: what there is more of, and a narrow window", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("还有 N 件 lists the whole place, as many as the card said, and the keyboard goes along", async t => {
    const { page } = await onGoals(t, dist, 1440, 900);
    const card = page.locator("section", { has: page.getByRole("button", { name: "在列表里看全部等别人" }) }).last();
    const count = Number(/(\d+) 件$/.exec((await card.getAttribute("aria-label"))!)![1]);
    const listed = await card.getByRole("button").count() - 1, more = Number(/(\d+)/.exec(await page.getByRole("button", { name: "在列表里看全部等别人" }).innerText())![1]);
    assert.equal(listed + more, count);
    await page.getByRole("button", { name: "在列表里看全部等别人" }).press("Enter");
    const list = page.getByRole("region", { name: "等别人" });
    await list.waitFor({ timeout: 3_000 });
    assert.equal(await list.getByRole("listitem").count(), count);
    assert.equal(await page.getByRole("main").getByRole("heading", { level: 2 }).count(), 1);
    assert.equal((await focused(page)).words, "看全部任务");

    // The search box keeps the keyboard when what is found runs out and comes back.
    await page.getByRole("main").getByRole("button", { name: "搜索任务", exact: true }).click();
    await page.keyboard.type("没有这种事");
    await page.getByText("没有这样的任务").waitFor({ timeout: 3_000 });
    assert.equal((await focused(page)).tag, "INPUT");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "看全部任务" }).press("Enter");
    await page.getByRole("region", { name: "在做" }).waitFor({ timeout: 3_000 });
    assert.equal((await focused(page)).task, true);
  });

  await t.test("its head is as high as every page's", async t => {
    const { page } = await onGoals(t, dist, 1440, 900);
    assert.equal(Math.round((await page.getByRole("main").locator("header").boundingBox())!.height), 48);
  });

  await t.test("at the narrowest window nothing in the head lies over the way to the list", async t => {
    const { page } = await onGoals(t, dist, 760, 600);
    const boxes = async () => Promise.all([page.getByRole("group", { name: "看法" }), page.getByRole("button", { name: /^卡住的/ }), page.getByRole("button", { name: /^只看没落地的/ })].map(async item => (await item.boundingBox())!));
    const [views, ...others] = await boxes();
    for (const box of others) assert.ok(box.x >= views.x + views.width || box.y >= views.y + views.height || box.x + box.width <= views.x || box.y + box.height <= views.y, JSON.stringify({ views, box }));
    for (const box of [views, ...others]) assert.ok(box.x >= 0 && box.x + box.width <= 760, JSON.stringify(box));
    await page.getByRole("button", { name: "列表", exact: true }).click({ timeout: 2_000 });
  });

  await t.test("a goal's squares are one stop for Tab, and the keyboard comes back from a goal and from a Task", async t => {
    const { page } = await onGoals(t, dist, 1440, 900);
    await stood(page);
    const goal = page.locator("section", { has: page.getByRole("button", { name: /^看这个目标：/ }) }).first(), squares = goal.locator(".goal-square");
    const count = await squares.count();
    assert.ok(count > 2, `${count}`);
    assert.equal(await goal.locator('.goal-square[tabindex="0"]').count(), 1);
    const at = () => squares.evaluateAll((list: Element[]) => list.indexOf(document.activeElement!));
    await goal.getByRole("button", { name: /^看这个目标：/ }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await at(), 0);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    assert.equal(await at(), 2);
    await page.keyboard.press("End");
    assert.equal(await at(), count - 1);
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    // Out of this goal in one press, and back onto the one last on.
    await page.keyboard.press("Tab");
    assert.equal(await at(), -1);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await at(), 1);

    // Into the goal and out again: on the goal.
    const name = goal.getByRole("button", { name: /^看这个目标：/ }), label = await name.getAttribute("aria-label");
    await name.press("Enter");
    await page.getByText("停在哪", { exact: true }).waitFor({ state: "detached", timeout: 3_000 });
    await page.keyboard.press("Escape");
    await page.getByText("停在哪", { exact: true }).waitFor({ timeout: 3_000 });
    await page.waitForFunction((words: string) => document.activeElement?.getAttribute("aria-label") === words, label, { timeout: 3_000 });

    // To a Task's page and back: on the button that opened it; from the list, on its row.
    await squares.first().press("Enter");
    const open = page.getByRole("button", { name: "打开任务" });
    await open.press("Enter");
    await open.waitFor({ state: "detached", timeout: 3_000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.hasAttribute("data-open"), undefined, { timeout: 3_000 });
    await page.getByRole("button", { name: "列表", exact: true }).press("Enter");
    const row = page.getByRole("main").locator("button[data-task]").nth(2), id = await row.getAttribute("data-task");
    await row.press("Enter");
    await row.waitFor({ state: "detached", timeout: 3_000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction((task: string) => document.activeElement?.getAttribute("data-task") === task, id, { timeout: 3_000 });

    // Gone by the time of coming back: nothing is waited for, and it does not take the keyboard when it is listed again.
    const all = projectOf(600);
    await row.press("Enter");
    await row.waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "resource:goalMap", read({ ...all, tasks: all.tasks.filter(task => task.id !== id) }));
    await page.keyboard.press("Escape");
    await page.getByRole("region", { name: "在做" }).waitFor({ timeout: 3_000 });
    const back = page.locator(`main button[data-task="${id}"]`);
    assert.equal(await back.count(), 0);
    await push(page, "resource:goalMap", read(all));
    await back.waitFor({ timeout: 3_000 });
    assert.equal((await focused(page)).tag, "BODY");
  });

  await t.test("in a narrow window the whole stays readable, 卡住的 opens from the head, and 看全图 follows the window", async t => {
    for (const width of [1024, 1108, 1248, 1280, 1440]) {
      const { page } = await onGoals(t, dist, width, 700);
      await zoomed(page, percent => percent >= 80, `the whole at ${width}`);
      // Where the Tasks stand is all there, not behind the list or past the edge.
      const beside = page.getByRole("complementary", { name: "卡住的" }), edge = await beside.count() ? (await beside.boundingBox())!.x : width;
      const place = (await page.getByRole("region", { name: /^等别人 / }).boundingBox())!;
      assert.ok(place.x + place.width <= edge, `at ${width}: ${JSON.stringify({ place, edge })}`);
    }
    const { page } = await onGoals(t, dist, 1024, 700);
    const stuck = page.getByRole("button", { name: /^卡住的/ }), list = page.getByRole("complementary", { name: "卡住的" });
    assert.equal(await list.count(), 0);
    await stuck.click();
    await list.waitFor({ timeout: 3_000 });
    await stood(page);

    // What is lit is in the window, beside the list.
    await list.getByRole("button", { name: /件等你(?!去)/ }).click();
    await zoomed(page, percent => percent < 80, "all of it, for what is lit");
    await page.waitForTimeout(400);
    const edge = (await list.boundingBox())!.x, lit = await page.locator(".goal-square[data-on]").all();
    assert.ok(lit.length > 0);
    for (const item of lit) { const box = (await item.boundingBox())!; assert.ok(box.x + box.width <= edge && box.y + box.height <= 700, JSON.stringify(box)); }

    // By keyboard to the goal a review is of: the keyboard is on the drawing it leads to.
    await list.getByRole("button", { name: /统筹在数/ }).first().press("Enter");
    await page.getByRole("button", { name: /^目标：/ }).waitFor({ timeout: 3_000 });
    assert.equal((await focused(page)).canvas, true);
    await page.keyboard.press("Escape");

    await stuck.click();
    await list.waitFor({ state: "detached", timeout: 3_000 });
    const toWhole = page.getByRole("toolbar", { name: "缩放" }).getByRole("button", { name: /看全图/ });
    await toWhole.click();
    const small = await zoomed(page, percent => percent < 80, "看全图 is all of it");

    // Into one goal and back: the whole is as at first again, not still all of it.
    await page.getByRole("button", { name: /^看这个目标：/ }).first().press("Enter");
    await page.getByText("停在哪", { exact: true }).waitFor({ state: "detached", timeout: 3_000 });
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await zoomed(page, percent => percent >= 80, "back from a goal");
    await toWhole.click();
    await zoomed(page, percent => percent < 80, "asked for again");

    // Moved by hand since it was asked for: that place is the one to come back to.
    await page.getByRole("toolbar", { name: "缩放" }).getByRole("button", { name: "放大" }).click();
    await page.waitForTimeout(600);
    const mine = await zoomOf(page);
    assert.ok(mine < 80, `${mine}`);
    await page.getByRole("button", { name: /^看这个目标：/ }).first().press("Enter");
    await page.getByText("停在哪", { exact: true }).waitFor({ state: "detached", timeout: 3_000 });
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await zoomed(page, percent => percent === mine, "back where the reader had put it");
    await toWhole.click();
    await zoomed(page, percent => percent < mine, "asked for once more");
    await page.setViewportSize({ width: 1600, height: 900 });
    await zoomed(page, percent => percent > small, "a wider window shows all of it larger");
  });

  await t.test("scrolled down and then made wider, the goals' names are not cut off at the left", async t => {
    const { page } = await onGoals(t, dist, 1200, 700);
    await stood(page);
    const canvas = page.getByRole("application"), goal = page.getByRole("button", { name: /^看这个目标：/ }).first();
    await canvas.hover({ position: { x: 300, y: 300 } });
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(400);
    await page.setViewportSize({ width: 1280, height: 700 });
    await page.getByRole("complementary", { name: "卡住的" }).waitFor({ timeout: 3_000 });
    await page.waitForTimeout(400);
    assert.ok((await goal.boundingBox())!.x >= (await canvas.boundingBox())!.x, JSON.stringify([await goal.boundingBox(), await canvas.boundingBox()]));
  });

  await t.test("in the narrowest window the head keeps everything apart with the search box open", async t => {
    const { page } = await onGoals(t, dist, 1024, 700);
    await page.getByRole("button", { name: "搜索任务" }).click();
    await page.getByRole("textbox", { name: "搜索任务" }).waitFor({ timeout: 3_000 });
    const boxes = await page.locator("header button, header input").evaluateAll((list: Element[]) => list.map(item => ({ name: item.getAttribute("aria-label") ?? (item as HTMLElement).innerText, left: item.getBoundingClientRect().left, right: item.getBoundingClientRect().right })));
    boxes.sort((a: any, b: any) => a.left - b.left);
    for (const [n, box] of boxes.entries()) assert.ok(box.right <= 1024 && (!n || box.left >= boxes[n - 1].right - 1), JSON.stringify(boxes));
    await page.getByRole("button", { name: "列表", exact: true }).click({ timeout: 2_000 });
    await page.getByRole("region", { name: "在做" }).waitFor({ timeout: 3_000 });
  });
});

/** 开发甲 under way on three Tasks: one waits for the person, one is handed over and theirs to use now, one is being done. */
function underWay() {
  const tasks = ["把导出改对", "订单金额靠右对齐", "按钮按下去有反应"].map((title, n) => ({ id: uuid(500 + n), title, owner: uuid(100), state: "in_progress" }));
  const mapped = (n: number, place: string, forYou: boolean) => ({ id: tasks[n]!.id, title: tasks[n]!.title, goalId: null, stageId: null, place, since: at(n), waitingOn: null, waitingTaskId: null,
    owner: uuid(100), forYou, closed: false, useDueAt: null, sessionId: null, pullRequest: null });
  const map = (places: Array<[string, boolean]>) => read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: places.map(([place, forYou], n) => mapped(n, place, forYou)) });
  const resources = { "resource:openWork": openWork(tasks), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "working", sessionIds: [sessionId] }] }),
    "resource:goalMap": map([["waiting_you", true], ["handed_over", true], ["doing", false]]) };
  return { tasks, map, resources };
}

test("today: what waits for the person is listed once, under 等你, and is not counted as being done", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { tasks, resources } = underWay();
  const { page } = await open(t, dist, { chat: chatOf([], []), resources });
  await toToday(page);
  const waiting = page.getByRole("region", { name: "等你" }), doing = page.getByRole("region", { name: "正在做" });
  for (const title of [tasks[0]!.title, tasks[1]!.title]) await waiting.getByText(title, { exact: true }).waitFor({ timeout: 5_000 });
  await doing.getByText(tasks[2]!.title).waitFor({ timeout: 5_000 });
  // Neither of the two that wait, and no row of its own for the agent they are with: it has its Task here already.
  assert.equal(await doing.getByRole("listitem").count(), 1);
  assert.match(await doing.getByRole("heading").innerText(), /正在做\s*1 件/);
  // An agent at work on no Task is not listed here: the side says it is at work. The heading keeps its number.
  const team = resources["resource:team"] as any;
  const extra = { id: "m2", name: "整理", roleId: uuid(101), chat: { sessionKey: `owned:${uuid(202)}` }, sessionId: uuid(202), state: "working", sessionIds: [uuid(202)] };
  const idle = await open(t, dist, { chat: chatOf([], []), resources: { ...resources, "resource:team": { ...team, data: { ...team.data, members: [...team.data.members, extra] } } } });
  await toToday(idle.page);
  const more = idle.page.getByRole("region", { name: "正在做" });
  await more.getByText(tasks[2]!.title).waitFor({ timeout: 5_000 });
  await idle.page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /整理/ }).waitFor({ timeout: 5_000 });
  assert.equal(await more.getByText("整理", { exact: true }).count(), 0);
  assert.equal(await more.getByRole("listitem").count(), 1);
  assert.match(await more.getByRole("heading").innerText(), /正在做\s*1 件/);
  // The goal map not read: nothing is known to wait, and all of them stand here as before.
  const unread = await open(t, dist, { chat: chatOf([], []), resources: { ...resources, "resource:goalMap": { data: null, readAt: null, freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } } } });
  await toToday(unread.page);
  const all = unread.page.getByRole("region", { name: "正在做" });
  await all.getByText(tasks[0]!.title).waitFor({ timeout: 5_000 });
  assert.equal(await all.getByRole("listitem").count(), 3);
  // Not read is not known: how many somebody is on cannot be told, so no number is given. A service that has no goal map counts them all.
  assert.doesNotMatch(await all.getByRole("heading").innerText(), /件/);
  const none = await open(t, dist, { chat: chatOf([], []), resources: { ...resources, "resource:goalMap": { data: null, readAt: null, freshness: "failed", error: { code: "NOT_FOUND", message: "没有" } } } });
  await toToday(none.page);
  const every = none.page.getByRole("region", { name: "正在做" });
  await every.getByText(tasks[0]!.title).waitFor({ timeout: 5_000 });
  assert.match(await every.getByRole("heading").innerText(), /正在做\s*3 件/);
  // Read but not whole, or from before: no number either.
  const map = resources["resource:goalMap"] as any;
  for (const partly of [{ ...map, data: { ...map.data, truncated: true } }, { ...map, freshness: "saved" }]) {
    const part = await open(t, dist, { chat: chatOf([], []), resources: { ...resources, "resource:goalMap": partly } });
    await toToday(part.page);
    const still = part.page.getByRole("region", { name: "正在做" });
    await still.getByText(tasks[2]!.title).waitFor({ timeout: 5_000 });
    assert.doesNotMatch(await still.getByRole("heading").innerText(), /件/);
  }
  // A decision taken off by this computer's clock and not yet confirmed: 等你 lists no Task, so none may leave the piles below it.
  const unsure = await open(t, dist, { chat: chatOf([], []), resources: { ...resources, "resource:decisions": { ...decided([]), data: { ...decided([]).data, unconfirmed: true } } } });
  await toToday(unsure.page);
  const listed = unsure.page.getByRole("region", { name: "正在做" });
  await listed.getByText(tasks[2]!.title).waitFor({ timeout: 5_000 });
  assert.equal(await unsure.page.getByRole("region", { name: "等你" }).getByText(tasks[0]!.title, { exact: true }).count(), 0);
  assert.equal(await unsure.page.getByRole("main").locator("[data-doing]").count(), 3);
});

test("today: the Tasks stand in the piles 目标与任务 has them in, 在做 is the number of that pile, and an agent on none has no line", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), dev = uuid(100), its = uuid(203), halted = uuid(103);
  const given = [["在做的那件", "doing", dev], ["返工的那件", "doing", dev], ["退回了还没人接的那件", "rework", dev], ["等别人的那件", "waiting_other", dev], ["停住的那件", "doing", halted], ["早就用上没关的那件", "used", dev], ["退回过又等别人的那件", "waiting_other", dev]]
    .map(([title, place, owner], n) => ({ id: uuid(600 + n), title: title!, place: place!, owner: owner! }));
  const seat = (id: string, name: string, roleId: string, state: string, session: string) => ({ id, name, roleId, chat: { sessionKey: `owned:${session}` }, sessionId: session, state, sessionIds: [session] });
  const goal = { id: uuid(6000), outcome: "## 订单页让对账的人一次办完\n\n做到一半也能接着做", measure: null };
  const { page } = await open(t, dist, { chat: chatOf([], []), resources: {
    "resource:openWork": read({ tasks: given.map(({ id, title, owner }) => ({ id, title, owner, state: "in_progress", at: inHand(owner) })), more: false }),
    "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:goals": read({ items: [goal], nextCursor: null }),
    "resource:team": read({ members: [seat("m1", "开发甲", dev, "working", sessionId), seat("m2", "整理", uuid(101), "working", uuid(202)), seat("m3", "独立体验", halted, "blocked", its)] }),
    [`resource:recovery:${its}`]: read(stopped(false)),
    "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
      tasks: given.map(({ id, title, place, owner }, n) => ({ id, title, goalId: null, stageId: null, place, since: "2025-12-30T02:00:00.000Z", waitingOn: null, waitingTaskId: null, owner, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null, ...title.startsWith("退回") || title.startsWith("返工") ? { back: true } : {} })) }),
  } });
  await toToday(page);
  const doing = page.getByRole("region", { name: "正在做" });
  await doing.getByText("停住的那件").waitFor({ timeout: 5_000 });
  await page.getByText("1 个停住了").waitFor({ timeout: 5_000 });
  // Each in the pile the goal map has it in. Three are in 在做, the stopped one with them, as on 目标与任务: the heading and the top say so.
  assert.match(await doing.getByRole("heading").innerText(), /正在做\s*3 件/);
  assert.match(await page.getByText("1 个停住了").locator("..").innerText(), /在做\s*3\b/);
  const lines = async (name: string, titles: readonly string[]) => {
    const region = page.getByRole("region", { name });
    for (const words of titles) assert.equal(await region.getByRole("listitem").getByText(words, { exact: true }).count(), 1, words);
    assert.equal(await region.getByRole("listitem").count(), titles.length, name);
  };
  await lines("正在做", ["在做的那件", "返工的那件", "停住的那件"]);
  await lines("返工", ["退回了还没人接的那件"]);
  await lines("等别人", ["等别人的那件", "退回过又等别人的那件"]);
  // The goal map does not say whether anybody is at them: none is taken to be left alone.
  assert.equal(await page.getByRole("region", { name: "放着没动" }).count(), 0);
  // At work on no Task: the side says so, and the list does not.
  assert.equal(await doing.getByText("整理", { exact: true }).count(), 0);
  // In use already: it is not being done, so it does not stand here.
  assert.equal(await doing.getByText("早就用上没关的那件").count(), 0);
  // A goal is written without the marks its heading was typed with.
  assert.equal(await page.getByRole("region", { name: "目标" }).getByRole("listitem").innerText(), "订单页让对账的人一次办完");
});

const dayOfTurns = (turns: unknown[]) => read({ day: "2026-01-01", zone: "Asia/Shanghai", turns, said: [], owners: {}, after: { task: null, message: null }, whole: true });
const nothingWritten = (tasks: ReadonlyArray<{ id: string }>) => Object.fromEntries(tasks.map(task => [`resource:taskFollowUp:${task.id}`, read({ followUp: null })]));

test("today: what nobody has been at for three days is one folded line; a line opens its Task and a name the one who goes by it", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), dev = uuid(100), tester = uuid(101), ago = (days: number) => new Date(Date.parse(at(0)) - days * 86_400_000).toISOString();
  const rows: Array<[string, string, string, object, object]> = [
    ["生日卡片能写字", "doing", ago(0), { working: true }, {}],
    ["首页换成冬天的花", "waiting_other", ago(1), { working: false, waitingOn: "独立体验" }, { step: "试", waits: "try" }],
    ["订单导出成表格", "waiting_other", ago(13), { working: false, waitingOn: "独立体验" }, { step: "试", waits: "try" }],
    ["退款要写原因", "rework", ago(5), { working: false, waitingOn: "开发甲" }, { waits: "again", back: true }],
    ["配送时间按区选", "doing", ago(6), { working: false, again: "nobody", waitingOn: "统筹" }, { step: "写清", waits: "assign" }],
    ["还有人在做的老任务", "doing", ago(9), { working: true }, {}],
  ];
  const tasks = rows.map(([title], n) => ({ id: uuid(700 + n), title, owner: dev, state: "in_progress" }));
  const seat = (id: string, name: string, roleId: string, session: string) => ({ id, name, roleId, chat: { sessionKey: `owned:${session}` }, sessionId: session, state: "idle", sessionIds: [session] });
  const written = (n: number) => read({ task: { ...tasks[n]!, content: "", currentRevisionId: "rev", version: 1 }, revision: { id: "rev", actorId: "owner", reason: "写下任务", content: "", acceptance: "", createdAt: at(0), basisSetId: null },
    basis: null, proposal: null, deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null });
  const { page } = await open(t, dist, { chat: chatOf([], []), clock: at(20), resources: {
    [`resource:task:${tasks[1]!.id}`]: written(1), [`resource:task:${tasks[2]!.id}`]: written(2),
    "resource:teamDay": dayOfTurns([]), ...nothingWritten(tasks),
    "resource:openWork": read({ more: false, tasks: rows.map(([, , since, , where], n) => ({ ...tasks[n]!, at: inHand(dev, { since, ...where }) })) }),
    "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:team": read({ members: [seat("m1", "开发甲", dev, sessionId), seat("m2", "独立体验", tester, uuid(202))] }),
    "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
      tasks: rows.map(([title, place, since, more], n) => ({ id: tasks[n]!.id, title, goalId: null, stageId: null, place, since, waitingOn: null, waitingTaskId: null, owner: dev, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null, ...more })) }),
  } });
  await toToday(page);
  const region = (name: string) => page.getByRole("region", { name }), rest = region("放着没动"), fold = rest.getByRole("button", { name: /放着没动/ });
  await fold.waitFor({ timeout: 5_000 });
  assert.match(await fold.innerText(), /放着没动\s*3 件，最久 13 天/);
  // Folded: its lines are not there until it is pressed.
  assert.equal(await rest.getByRole("listitem").count(), 0);
  assert.equal(await region("正在做").getByRole("listitem").count(), 2);
  assert.match(await region("等别人").getByRole("listitem").innerText(), /首页换成冬天的花\s*等独立体验试[\s\S]*1 天/);
  await fold.click();
  const lines = await rest.getByRole("listitem").allInnerTexts();
  assert.deepEqual(lines.map(line => line.replace(/\s+/g, " ").trim()), ["订单导出成表格 等独立体验试 13 天", "配送时间按区选 等统筹派人 6 天", "退款要写原因 等开发甲重做 5 天"]);
  // A name opens who goes by it, the rest of the line the Task.
  await rest.getByRole("button", { name: "独立体验", exact: true }).click();
  await page.locator("main header h1", { hasText: "独立体验" }).waitFor({ timeout: 5_000 });
  await toToday(page);
  const line = region("等别人").getByRole("listitem");
  const box = (await line.boundingBox())!;
  await page.mouse.click(box.x + box.width - 30, box.y + box.height / 2);
  await page.locator("main header h1", { hasText: "首页换成冬天的花" }).waitFor({ timeout: 5_000 });
  await toToday(page);
  // Come back to from a Task opened out of the folded pile, the pile is open again.
  await fold.click();
  await rest.getByRole("button", { name: "订单导出成表格" }).click();
  await page.locator("main header h1", { hasText: "订单导出成表格" }).waitFor({ timeout: 5_000 });
  await toToday(page);
  await rest.getByRole("listitem").first().waitFor({ timeout: 5_000 });
  // The same piles with the same numbers on 目标与任务.
  assert.match(await region("正在做").getByRole("heading").innerText(), /2 件/);
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  for (const name of ["放着没动 3 件", "在做 2 件", "等别人 1 件", "返工 0 件"]) await page.getByRole("region", { name, exact: true }).waitFor({ timeout: 5_000 });
  assert.match(await page.getByRole("region", { name: "放着没动 3 件" }).innerText(), /最久 13 天[\s\S]*订单导出成表格/);

  // With no link what was read stands on both pages: no wait grows by this computer's clock, and nothing more comes to be left alone.
  await push(page, "link", { state: "offline", chat: false });
  await page.clock.fastForward(96 * 3_600_000);
  await page.waitForTimeout(200);
  for (const name of ["放着没动 3 件", "在做 2 件", "等别人 1 件"]) assert.equal(await page.getByRole("region", { name, exact: true }).count(), 1, name);
  assert.match(await page.getByRole("region", { name: "放着没动 3 件" }).innerText(), /最久 13 天/);
  await toToday(page);
  assert.match(await fold.innerText(), /放着没动\s*3 件，最久 13 天/);
  if (await fold.getAttribute("aria-expanded") !== "true") await fold.click();
  assert.match((await rest.getByRole("listitem").first().innerText()).replace(/\s+/g, " "), /订单导出成表格 .*13 天/);
  assert.match(await region("等别人").getByRole("listitem").innerText(), /首页换成冬天的花\s*等独立体验试[\s\S]*1 天/);

  // Linked for three more days with nothing read again, the waits have grown; when the link goes they stay as they then were.
  await push(page, "link", { state: "online", chat: false });
  await page.clock.fastForward(72 * 3_600_000);
  // The record of the day is read again when the day turns; without it the page does not say that nobody is at anything.
  const day = await page.evaluate(() => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }));
  await push(page, "resource:teamDay", read({ day, zone: "Asia/Shanghai", turns: [], said: [], owners: {}, after: { task: null, message: null }, whole: true }));
  await page.waitForTimeout(200);
  const grown = await fold.innerText();
  assert.doesNotMatch(grown, /最久 13 天/);
  const heard = await page.evaluate(() => new Date().toISOString());
  await push(page, "link", { state: "offline", since: heard, heardAt: heard, error: { code: "UNREACHABLE", message: "连不上服务。" } });
  await page.clock.fastForward(96 * 3_600_000);
  await page.waitForTimeout(200);
  assert.equal(await fold.innerText(), grown);
});

test("today: what somebody is at, or a card asks the person about, is not left alone; what stands under a pile's name is what 目标与任务 has there", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), dev = uuid(100), tester = uuid(101), trying = uuid(202), ago = (days: number) => new Date(Date.parse(at(0)) - days * 86_400_000).toISOString();
  const rows: Array<[string, string, string, object, object, string]> = [
    ["订单导出成表格", "waiting_other", ago(13), { waitingOn: "独立体验" }, { step: "试", waits: "try", by: tester, from: dev }, "in_progress"],
    ["花束图片能放大", "waiting_other", ago(8), { waitingOn: "独立体验" }, { step: "试", waits: "try", by: tester, from: dev }, "in_progress"],
    ["退款要写原因", "rework", ago(5), {}, { waits: "again", back: true }, "in_progress"],
    // Nobody has begun it: it waits for the first one, and 目标与任务 counts it with those that wait.
    ["会员卡到期提醒", "waiting_other", ago(1), { waitingOn: "订单导出成表格", waitingTaskId: uuid(700) }, { step: "写清", waits: "task", task: { id: uuid(700), title: "订单导出成表格", over: null } }, "blocked"],
    ["旧版下单页下线", "handed_over", ago(4), {}, { step: "真用过", waits: "use" }, "in_progress"],
  ];
  const tasks = rows.map(([title, , , , , state], n) => ({ id: uuid(700 + n), title, owner: dev, state }));
  const seat = (id: string, name: string, roleId: string, session: string, state: string) => ({ id, name, roleId, chat: { sessionKey: `owned:${session}` }, sessionId: session, state, sessionIds: [session] });
  const listOf = (more: boolean) => read({ more, tasks: rows.map(([, , since, , where], n) => ({ ...tasks[n]!, at: inHand(dev, { since, ...where }) })) });
  const { page } = await open(t, dist, { chat: chatOf([], []), clock: at(20), resources: { ...nothingWritten(tasks),
    "resource:openWork": listOf(false), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:team": read({ members: [seat("m1", "开发甲", dev, sessionId, "idle"), seat("m2", "独立体验", tester, trying, "working")] }),
    "resource:teamDay": dayOfTurns([{ id: "turn-1", sessionId: trying, from: at(10), to: null, last: at(15), taskId: tasks[0]!.id, title: tasks[0]!.title }]),
    "resource:decisions": decided([{ ...request(["照现在的做", "先放着"]), title: "原因写几个字", detail: "原因写几个字", taskId: tasks[2]!.id }]),
    "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
      tasks: rows.map(([title, place, since, more], n) => ({ id: tasks[n]!.id, title, goalId: null, stageId: null, place, since, waitingOn: null, waitingTaskId: null, owner: dev, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null, working: false, ...more })) }),
  } });
  await toToday(page);
  const region = (name: string) => page.getByRole("region", { name, exact: true }), fold = region("放着没动").getByRole("button");
  await fold.waitFor({ timeout: 5_000 });
  assert.match(await fold.innerText(), /放着没动\s*1 件，最久 8 天/);
  const titlesUnder = async (name: string) => (await region(name).locator("[data-doing]").allInnerTexts()).sort();
  assert.deepEqual(await titlesUnder("等别人"), ["会员卡到期提醒", "订单导出成表格"].sort());
  assert.deepEqual(await titlesUnder("返工"), ["退款要写原因"]);
  // 目标与任务 counts under this name those closed with no use of them too, so 今天 gives no number with it.
  assert.doesNotMatch(await region("交了，还没真用").getByRole("heading").innerText(), /件/);
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  for (const name of ["放着没动 1 件", "等别人 2 件", "返工 1 件"]) await page.getByRole("region", { name, exact: true }).waitFor({ timeout: 5_000 });
  // Not all of the open work was read: no number of what is left alone is a total.
  await push(page, "resource:openWork", listOf(true));
  await toToday(page);
  await page.waitForFunction(() => document.querySelector('section[aria-label="放着没动"] button')?.textContent?.trim() === "放着没动", undefined, { timeout: 5_000 });
  // The day's Turns could not be read again: one may have begun since, and nothing is called left alone.
  await push(page, "resource:openWork", listOf(false));
  await push(page, "resource:teamDay", { ...dayOfTurns([]), freshness: "failed", error: { code: "SERVICE_UNAVAILABLE", message: "读不到" } });
  await page.waitForFunction(() => !document.querySelector('section[aria-label="放着没动"]'), undefined, { timeout: 5_000 });
});

test("today: back from a Task that no longer waits, its row says so in grey and is not in the number", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { tasks, map, resources } = underWay();
  const { page } = await open(t, dist, { chat: chatOf([], []), resources });
  await toToday(page);
  const waiting = page.getByRole("region", { name: "等你" }), name = (title: string) => waiting.getByText(title, { exact: true });
  await name(tasks[0]!.title).waitFor({ timeout: 5_000 });
  await stood(page);
  await name(tasks[0]!.title).click();
  // What was done on its page: it is somebody else's turn now.
  await push(page, "resource:goalMap", map([["doing", false], ["handed_over", true], ["doing", false]]));
  await toToday(page);
  await waiting.getByText("在做").waitFor({ timeout: 3_000 });
  assert.match(await waiting.getByRole("heading").innerText(), /等你\s*1 件/);
  const colour = (title: string): Promise<string> => name(title).evaluate((element: Element) => getComputedStyle(element).color);
  assert.notEqual(await colour(tasks[0]!.title), await colour(tasks[1]!.title));
  assert.equal(await name(tasks[0]!.title).evaluate((element: Element) => getComputedStyle(element).textDecorationLine), "none", "struck through is for cancelled");
});

test("today: what went live today stands in one list, and is ticked only where it was used and nothing is left unlooked at", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const used = uuid(311), closedUsed = uuid(312), closedOnly = uuid(313), before = uuid(314), doing = uuid(315), half = uuid(316), bad = uuid(317), tester = uuid(101), oldClosed = uuid(318), unread = uuid(319);
  const titles = { [used]: "登录页移动端修复", [closedUsed]: "商家导出退款记录", [closedOnly]: "订单搜索支持手机号", [before]: "昨天就用上的那件", [doing]: "设置页加搜索", [half]: "结算页金额换行", [bad]: "刚说了不好用的那件",
    [oldClosed]: "昨天用过今天才关的那件", [unread]: "记录还没读到的那件" };
  // One condition, written as an item: laid out by the service's own hand, and the record keeps the whole line read back out of it.
  const items = [{ how: "打开", expect: "打得开" }], acceptance = renderAcceptance(items, undefined), line = acceptanceConditions(acceptance)[0]!;
  const mapped = (id: string, place: string, since: string, closed = false) => ({ id, title: titles[id], goalId: null, stageId: null, place, since, waitingOn: null, waitingTaskId: null,
    owner: uuid(100), forYou: false, closed, useDueAt: null, sessionId: null, pullRequest: null });
  const map = (tasks: unknown[]) => read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], tasks, truncated: false });
  const work = (id: string, state = "in_progress", owner = uuid(100)) => ({ id, title: titles[id], state, owner, updatedAt: at(1), createdAt: at(1) });
  /** Handed over at minute 4; `looks`: what was written of its one condition, and when. */
  const detail = (id: string, minute: number, seen: string, looks: Array<[number, string, string]> = [], result = "good", usedAt = at(minute)) => read({
    task: { id, title: titles[id], state: "in_progress", owner: uuid(100), content: "", currentRevisionId: "rev", version: 3 },
    revision: { id: "rev", content: "", acceptance, createdAt: at(1), basisSetId: null }, basis: null, proposal: { consumer: tester, completionBoundary: "used", acceptanceItems: items },
    deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), actorId: uuid(100) }],
    observations: looks.map(([when, outcome, words]) => ({ id: uuid(700 + when), taskId: id, deliveryId: uuid(302), observer: tester, actorId: tester, result: "used", reason: "看过了", evidence: "看过了", createdAt: at(when),
      conditionReview: { results: [{ number: 1, condition: line, result: outcome, seen: words }] } })),
    closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null,
    completion: { boundary: "used", met: true, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: tester, dueAt: at(50), where: "正式站" },
      records: [{ id: uuid(900), taskId: id, deliveryId: uuid(302), actorId: tester, usedAt, where: "正式站", seen, result, createdAt: usedAt }] } } });
  const tasks = [mapped(used, "used", at(10)), mapped(closedUsed, "used", at(5), true), mapped(closedOnly, "handed_over", at(6), true), mapped(half, "used", at(9)), mapped(bad, "used", at(8)),
    mapped(before, "used", "2025-12-30T02:00:00Z"), mapped(doing, "doing", at(7)), mapped(oldClosed, "used", "2025-12-31T02:00:00Z", true), mapped(unread, "used", at(12))];
  const member = (id: string, name: string, roleId: string, session: string, state: string) => ({ id, name, roleId, chat: { sessionKey: `owned:${session}` }, sessionId: session, state, sessionIds: [session] });
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    // 开发乙 is at something, and its one Task is among what went live: it holds none that is listed, and only the side says it is at work.
    "resource:team": read({ members: [member("m1", "开发甲", uuid(100), sessionId, "idle"), member("m2", "开发乙", uuid(102), uuid(202), "working")] }),
    "resource:goalMap": map(tasks), "resource:openWork": openWork([work(used, "in_progress", uuid(102)), work(before), work(doing), work(bad)]),
    "resource:closings": read({ day: "2026-01-01", tasks: [work(closedUsed, "done"), work(closedOnly, "done"), work(oldClosed, "done")], more: false }),
    [`resource:task:${oldClosed}`]: detail(oldClosed, 0, "昨天就对过了", [], "good", "2025-12-31T02:20:00.000Z"),
    // Unlooked at before it was out and by nobody since: the dot all the same, whatever was said of its use.
    [`resource:task:${used}`]: detail(used, 40, "手机上键盘弹出来，按钮停在键盘上面", [[2, "notChecked", "要合了才看得到"]]),
    // Unlooked at once out, and seen later.
    [`resource:task:${closedUsed}`]: detail(closedUsed, 20, "导出 1,200 行，表格打得开", [[12, "notChecked", "手边没有电脑"], [13, "passed", "打开了"]]),
    [`resource:task:${half}`]: detail(half, 30, "安卓上对", [[14, "notChecked", "苹果手机上没看成，手边没有"]]),
    [`resource:task:${bad}`]: detail(bad, 25, "金额换行了", [], "bad"),
  } });
  await toToday(page);
  const shipped = page.getByRole("region", { name: "今天上线的" }), rows = shipped.getByRole("listitem");
  await shipped.getByText("苹果手机上没看成，手边没有").waitFor({ timeout: 5_000 });
  await shipped.getByText("没看成：要合了才看得到").waitFor({ timeout: 5_000 });
  await shipped.getByText("导出 1,200 行，表格打得开").waitFor({ timeout: 5_000 });
  // The used ones by since when, then what was only closed. Yesterday's is not of today; what was said not to serve is not here.
  assert.deepEqual((await rows.allInnerTexts()).map(text => Object.values(titles).find(title => text.includes(title))), ["昨天用过今天才关的那件", "商家导出退款记录", "结算页金额换行", "登录页移动端修复", "记录还没读到的那件", "订单搜索支持手机号"]);
  assert.deepEqual(await Promise.all([0, 1, 2, 3, 4, 5].map(n => rows.nth(n).getByRole("img").getAttribute("aria-label"))), ["用过了", "用过了", "有一条没看成", "有一条没看成", "还没读到", "没有真用记录"]);
  // A time alone is of today.
  assert.match(await rows.nth(0).innerText(), /昨天$/);
  assert.match(await rows.nth(1).innerText(), /16:20/);
  assert.doesNotMatch(await rows.nth(2).innerText(), /安卓上对/);
  assert.match(await shipped.locator("h2").innerText(), /6 件/);
  // As the board has it: what went live stands above what is being done.
  assert.deepEqual(await page.getByRole("main").getByRole("region").evaluateAll((all: Element[]) => all.map(each => each.getAttribute("aria-label")).filter(name => name === "正在做" || name === "今天上线的")), ["今天上线的", "正在做"]);
  const busy = page.getByRole("region", { name: "正在做" });
  await busy.getByText(titles[doing]!).waitFor();
  assert.equal(await busy.getByText(titles[used]!).count(), 0);
  assert.equal(await busy.getByText(titles[bad]!).count(), 1);
  await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发乙/ }).waitFor({ timeout: 5_000 });
  assert.equal(await busy.getByText("开发乙", { exact: true }).count(), 0);
  // What is used and still open is read off the goal map: cut short or not read again, no number is given and it is said.
  await push(page, "resource:goalMap", read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], tasks, truncated: true }));
  await shipped.getByText("还有更多").waitFor({ timeout: 5_000 });
  assert.doesNotMatch(await shipped.locator("h2").innerText(), /件/);
  await push(page, "resource:goalMap", { ...map(tasks), freshness: "failed", error: { code: "INTERNAL", message: "读不到。" } });
  await shipped.getByText("没读到最新的").waitFor({ timeout: 5_000 });
  assert.doesNotMatch(await shipped.locator("h2").innerText(), /件/);
  // Not read at all, nothing is said of one closed today: not that it was never used.
  await push(page, "resource:goalMap", { data: null, readAt: null, freshness: "failed", error: { code: "INTERNAL", message: "读不到。" } });
  await shipped.getByText("没读到", { exact: true }).waitFor({ timeout: 5_000 });
  assert.deepEqual(await shipped.getByRole("listitem").getByRole("img").evaluateAll((all: Element[]) => all.map(each => each.getAttribute("aria-label"))), ["还没读到", "还没读到", "还没读到"]);
});

test("today: a row of what went live opens its Task and is come back to; names and what was seen are whole; the three rings differ in shape", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), longName = "结算页在苹果手机上把金额和币种分成两行显示要保持在一行里", longSeen = "苹果手机上金额和币种在同一行，切到英文再看一遍也在同一行，安卓手机上没有变";
  const ids = Array.from({ length: 30 }, (_, n) => uuid(400 + n)), closedOnly = uuid(440), never = uuid(441);
  const title = (id: string) => id === ids[1] ? longName : id === closedOnly ? "帮助页改错别字" : id === never ? "记录还没读到的那件" : `第 ${ids.indexOf(id) + 1} 件`;
  const mapped = (id: string, place: string, minute: number, closed = false) => ({ id, title: title(id), goalId: null, stageId: null, place, since: at(minute), waitingOn: null, waitingTaskId: null,
    owner: uuid(100), forYou: false, closed, useDueAt: null, sessionId: null, pullRequest: null });
  const work = (id: string) => ({ id, title: title(id), state: "done", owner: uuid(100), updatedAt: at(1), createdAt: at(1) });
  const detail = (id: string, seen: string) => read({ task: { id, title: title(id), state: "in_progress", owner: uuid(100), content: "", currentRevisionId: "rev", version: 3 },
    revision: { id: "rev", actorId: "owner", reason: "写下任务", content: "", acceptance: "打开，打得开", createdAt: at(1), basisSetId: null }, basis: null, proposal: null, deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
    personalHandoff: null, completion: { boundary: "used", met: true, handedOver: { actorId: uuid(100), handedOverAt: at(4) }, liveUse: { plan: null, records: [{ id: uuid(900), taskId: id, deliveryId: uuid(302), actorId: uuid(101), usedAt: at(20), where: "正式站", seen, result: "good", createdAt: at(20) }] } } });
  const map = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
    tasks: [...ids.map((id, n) => mapped(id, "used", n)), mapped(closedOnly, "handed_over", 31, true), mapped(never, "used", 40)] });
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": map, "resource:openWork": read({ tasks: [], more: false }),
    "resource:closings": read({ day: "2026-01-01", tasks: [work(closedOnly)], more: false }),
    ...Object.fromEntries(ids.map((id, n) => [`resource:task:${id}`, detail(id, n === 1 ? longSeen : "打得开")])),
  } });
  await page.setViewportSize({ width: 1440, height: 620 });
  await toToday(page);
  const shipped = page.getByRole("region", { name: "今天上线的" }), row = (id: string) => shipped.locator(`[data-shipped="${id}"]`);
  await shipped.getByText(longSeen).waitFor({ timeout: 5_000 });

  // Every name is given what the longest needs, up to half; all start at one edge, and so does what was seen.
  const laid = (id: string) => row(id).evaluate((element: Element) => {
    const [, name, seen] = [...element.children] as HTMLElement[];
    const box = element.closest("ul")!.getBoundingClientRect(), a = name!.getBoundingClientRect(), b = seen!.getBoundingClientRect();
    // No function is named in here: the bundler's helper for names is not in the page.
    const [nameLines, seenLines] = [name!, seen!].map(part => Math.round(part.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(part).lineHeight)));
    return { list: box.width, name: { x: a.x, width: a.width, bottom: a.bottom, lines: nameLines!, cut: name!.scrollHeight > name!.clientHeight + 1 || name!.scrollWidth > name!.clientWidth + 1 },
      seen: { x: b.x, top: b.y, lines: seenLines!, cut: seen!.scrollHeight > seen!.clientHeight + 1 } };
  });
  const wide = await laid(ids[1]!), short = await laid(ids[0]!);
  assert.equal(wide.name.cut, false, "the long name is whole");
  assert.equal(wide.seen.cut, false);
  assert.ok(wide.name.width <= wide.list / 2 + 1, `no more than half: ${wide.name.width} of ${wide.list}`);
  assert.ok(wide.name.width > 300, `the name has what it needs, not a fixed column: ${wide.name.width}`);
  assert.equal(short.name.x, wide.name.x); assert.equal(short.seen.x, wide.seen.x);
  // At the narrowest window: whole still, in two lines at most, and where two columns do not fit, the name stands over what was seen.
  await page.setViewportSize({ width: 760, height: 620 });
  await stood(page);
  const narrow = await laid(ids[1]!);
  assert.equal(narrow.name.cut, false, "the long name is whole in the narrowest window");
  assert.ok(narrow.name.lines <= 2 && narrow.seen.lines <= 2);
  assert.ok(wide.seen.x > wide.name.x, "side by side where there is room");
  assert.ok(narrow.list < 900 && narrow.seen.top >= narrow.name.bottom - 1, `stacked in the narrowest window: ${narrow.list}`);
  await page.setViewportSize({ width: 1440, height: 620 });

  // Three rings that can be told apart without their colour.
  const ring = (name: string) => shipped.getByRole("img", { name }).first().evaluate((element: Element) => { const style = getComputedStyle(element); return { border: style.borderTopWidth, edge: style.borderTopColor, inside: element.childElementCount }; });
  // The one whose record never comes is the last of the used ones: behind 还有.
  await shipped.getByRole("button", { name: /还有 \d+ 件/ }).click();
  // The rows brought in are read now; measured before they are, one is still changing its ring.
  await shipped.getByText("打得开", { exact: true }).nth(ids.length - 2).waitFor({ timeout: 5_000 });
  const used = await ring("用过了"), none = await ring("没有真用记录"), unread = await ring("还没读到");
  // A ring with a tick in it, an empty ring, and no ring at all.
  assert.deepEqual([used.border !== "0px", used.inside], [true, 1]);
  assert.deepEqual([none.border !== "0px", none.inside], [true, 0]);
  assert.notEqual(none.edge, used.edge, "closed with no record of use is not green");
  assert.deepEqual([unread.border, unread.inside], ["0px", 1]);

  // A press opens the Task; coming back, the list is as far open, the page as far down, and the row in sight.
  const seenRow = () => row(closedOnly).evaluate((element: Element) => { const box = element.getBoundingClientRect(); return box.top >= -1 && box.bottom <= innerHeight + 1; });
  await row(closedOnly).click();
  await shipped.waitFor({ state: "detached" });
  await toToday(page);
  await row(closedOnly).waitFor({ timeout: 5_000 });
  await stood(page);
  assert.ok(await seenRow(), "the row that was pressed is in sight again");
  // The keyboard goes there too, and comes back to the same row.
  await row(ids[28]!).focus();
  await page.keyboard.press("Enter");
  await shipped.waitFor({ state: "detached" });
  await toToday(page);
  await row(ids[28]!).waitFor({ timeout: 5_000 });
  await stood(page);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-shipped")), ids[28]);
  assert.ok(await row(ids[28]!).evaluate((element: Element) => { const box = element.getBoundingClientRect(); return box.top >= -1 && box.bottom <= innerHeight + 1; }));
});

test("today: a row of what went live is come back to with the goal map never read and after it slid behind 还有, and nothing is moved under a person's hand", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), ids = Array.from({ length: 30 }, (_, n) => uuid(500 + n));
  const work = (id: string) => ({ id, title: `第 ${ids.indexOf(id) + 1} 件`, state: "done", owner: uuid(100), updatedAt: at(1), createdAt: at(1) });
  const closings = (list: string[]) => read({ day: "2026-01-01", tasks: list.map(work), more: false });
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": { data: null, readAt: null, freshness: "failed", error: { code: "INTERNAL", message: "读不到。" } },
    "resource:openWork": read({ tasks: [], more: false }), "resource:closings": closings(ids.slice(0, 29)),
  } });
  await page.setViewportSize({ width: 1440, height: 620 });
  await toToday(page);
  const shipped = page.getByRole("region", { name: "今天上线的" }), row = (id: string) => shipped.locator(`[data-shipped="${id}"]`);
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-shipped") ?? null);
  // The last one shown, by the keyboard.
  await row(ids[23]!).focus();
  await page.keyboard.press("Enter");
  await shipped.waitFor({ state: "detached" });
  // Meanwhile one more stands before it: it is behind 还有 now.
  await push(page, "resource:closings", closings([ids[29]!, ...ids.slice(0, 29)]));
  await toToday(page);
  await row(ids[23]!).waitFor({ timeout: 5_000 });
  await stood(page);
  assert.equal(await focused(), ids[23]);
  assert.ok(await row(ids[23]!).evaluate((element: Element) => { const box = element.getBoundingClientRect(); return box.top >= -1 && box.bottom <= innerHeight + 1; }));
  // Come back while the list is still on its way, and do something: when it arrives, nothing jumps.
  await page.keyboard.press("Enter");
  await shipped.waitFor({ state: "detached" });
  await push(page, "resource:closings", { data: null, readAt: null, freshness: "checking", error: null });
  await toToday(page);
  await page.keyboard.press("Shift");
  await push(page, "resource:closings", closings(ids));
  await row(ids[23]!).waitFor({ timeout: 5_000 });
  await stood(page);
  assert.equal(await focused(), null);
  assert.equal(await shipped.evaluate((element: Element) => element.closest(".overflow-y-auto")!.scrollTop), 0);
});

test("today: in a list narrowed by the goals beside it the name stands over what was seen, and a long reason is whole", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), tester = uuid(101), owner = uuid(100);
  const items = [{ how: "打开", expect: "打得开" }, { how: "导出", expect: "导得出" }, { how: "搜索", expect: "搜得到" }], acceptance = renderAcceptance(items, undefined), lines = acceptanceConditions(acceptance);
  // A reason of 46 characters, and the longest words ever put before one.
  const names: Record<string, string> = { [uuid(411)]: "商家导出的退款记录里加上订单号、手机号后四位和退款原因三列，", [uuid(412)]: "结算页金额换行" };
  const reason = "苹果手机上没看成：手边没有苹果手机，只在电脑的模拟窗口里看过，字号调大以后会不会换行还不知道";
  assert.equal(reason.length, 46);
  const detail = (id: string, unchecked?: string) => read({
    task: { id, title: names[id], state: "in_progress", owner, content: "", currentRevisionId: "rev", version: 3 },
    revision: { id: "rev", content: "", acceptance, createdAt: at(1), basisSetId: null }, basis: null, proposal: { consumer: tester, completionBoundary: "used", acceptanceItems: items },
    deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), actorId: owner }],
    observations: unchecked ? [{ id: uuid(700), taskId: id, deliveryId: uuid(302), observer: tester, actorId: tester, result: "used", reason: "看过了", evidence: "看过了", createdAt: at(9),
      conditionReview: { results: lines.map((condition, n) => ({ number: n + 1, condition, result: n ? "notChecked" : "passed", seen: n === 2 ? unchecked : "看过了" })) } }] : [],
    closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null,
    completion: { boundary: "used", met: true, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: tester, dueAt: at(50), where: "正式站" },
      records: [{ id: uuid(900), taskId: id, deliveryId: uuid(302), actorId: tester, usedAt: at(10), where: "正式站", seen: "安卓上一行放得下", result: "good", createdAt: at(10) }] } } });
  const goalMap = () => read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
      tasks: Object.keys(names).map(id => ({ id, title: names[id], goalId: null, stageId: null, place: "used", since: at(10), waitingOn: null, waitingTaskId: null,
        owner, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null })) });
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": goalMap(),
    "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:goals": read({ items: [{ id: "g1", outcome: "订单页让对账的人一次办完" }], nextCursor: null }),
    "resource:stages": read([{ id: "s1", goalId: "g1", state: "active", deliverable: "导出和搜索能直接给财务用" }]),
    [`resource:task:${uuid(411)}`]: detail(uuid(411)), [`resource:task:${uuid(412)}`]: detail(uuid(412), reason),
  } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await toToday(page);
  const shipped = page.getByRole("region", { name: "今天上线的" });
  await shipped.getByText(`2 条没看成。第 3 条：${reason}`, { exact: true }).waitFor({ timeout: 5_000 });
  await page.getByRole("region", { name: "目标" }).waitFor({ timeout: 5_000 });
  const laid = async () => {
    await stood(page);
    return shipped.evaluate((element: Element, ids: string[]) => {
      const [long, short] = ids.map(id => [...element.querySelector(`[data-shipped="${id}"]`)!.children] as HTMLElement[]);
      const name = long![1]!.getBoundingClientRect(), own = short![1]!.getBoundingClientRect(), said = short![2]!;
      return { list: element.querySelector("ul")!.getBoundingClientRect().width, inside: element.querySelector("ul")!.clientWidth, name: name.width, beside: said.getBoundingClientRect().top < own.bottom - 1,
        cut: said.scrollHeight > said.clientHeight + 1, lines: Math.round(said.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(said).lineHeight)) };
    }, Object.keys(names));
  };
  // A name long enough to take its whole half wherever the two stand side by side: half of the widest list there is.
  names[uuid(411)] = await longerThan(shipped.locator(`[data-shipped="${uuid(411)}"] > span`).nth(1), 1136 / 2, names[uuid(411)]!);
  await push(page, "resource:goalMap", goalMap());
  await shipped.getByText(names[uuid(411)]!, { exact: true }).waitFor({ timeout: 5_000 });
  const narrowed = await laid();
  assert.ok(Math.abs(narrowed.list - 742) <= 2, `with the goals beside it: ${narrowed.list}`);
  assert.deepEqual([narrowed.beside, narrowed.cut], [false, false], "stacked, and the long reason is whole");
  // With nothing beside it, the two stand side by side.
  await push(page, "resource:goals", read({ items: [], nextCursor: null }));
  await page.getByRole("region", { name: "目标" }).waitFor({ state: "detached", timeout: 5_000 });
  const full = await laid();
  assert.ok(Math.abs(full.list - 1136) <= 2, `with nothing beside it: ${full.list}`);
  assert.deepEqual([full.beside, full.cut], [true, false]);
  // From 1060 inside the frame they are side by side, and there, beside a name that takes its whole half, the reason is still whole in two lines.
  for (const [list, beside] of [[1060, true], [1059, false]] as const) {
    await page.setViewportSize({ width: 1440 - (full.inside - list), height: 900 });
    const at = await laid();
    assert.deepEqual([at.inside, at.beside, at.cut], [list, beside, false], JSON.stringify(at));
    assert.ok(at.lines <= 2, `${at.lines}`);
    if (beside) assert.ok(Math.abs(at.name - list / 2) <= 6, `the long name takes its half: ${at.name} of ${list}`);
  }
});

test("today: at the narrowest window a name just over one row is not left with one word on its second", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), title = "商家后台导出退款记录时把门店名称和经办人一起带上";
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([], []), resources: { "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
    tasks: [{ id: uuid(311), title, goalId: null, stageId: null, place: "used", since: at(10), waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null }] }) } });
  await page.setViewportSize({ width: 760, height: 720 });
  await toToday(page);
  const name = page.getByRole("region", { name: "今天上线的" }).getByText(title, { exact: true });
  await name.waitFor({ timeout: 5_000 });
  // Folded on purpose, in a box one letter narrower than the name is long.
  const [folded] = await rowsAt(name, [1 - 1 / title.length]);
  const rows = folded!.rows.map(row => row.length);
  // Folded the plain way, the last character is left alone there.
  assert.ok(rows.length === 2 && rows[1]! > 1, `two rows, the second more than one character: ${rows}`);
});

test("today: one only closed has the dot too once its record is read and is never ticked by it; the row says which condition, and how many", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), tester = uuid(101), [late, bad, two, one] = [uuid(331), uuid(332), uuid(333), uuid(334)];
  const titles: Record<string, string> = { [late]: "关了的那件", [bad]: "关了而不好用的那件", [two]: "两条没看成的那件", [one]: "一条没写原因的那件" };
  const both = renderAcceptance([{ how: "打开", expect: "打得开" }, { how: "导出", expect: "对得上" }], undefined), single = renderAcceptance([{ how: "打开", expect: "打得开" }], undefined);
  /** Handed over at minute 4; `said`: of each condition in order, how it went and in what words, written at minute 2. */
  const detail = (id: string, acceptance: string, said: Array<[string, string?]>, use?: { result: string; seen: string }) => read({
    task: { id, title: titles[id], state: "done", owner: uuid(100), content: "", currentRevisionId: "rev", version: 3 },
    revision: { id: "rev", content: "", acceptance, createdAt: at(1), basisSetId: null }, basis: null, proposal: { consumer: tester, completionBoundary: "used" },
    deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(1), actorId: uuid(100) }],
    observations: [{ id: uuid(702), taskId: id, deliveryId: uuid(302), observer: tester, actorId: tester, result: "used", reason: "看过了", evidence: "看过了", createdAt: at(2),
      conditionReview: { results: said.map(([result, words], index) => ({ number: index + 1, condition: acceptanceConditions(acceptance)[index], result, ...words ? { seen: words } : {} })) } }],
    closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null,
    completion: { boundary: "used", met: true, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: tester, dueAt: at(50), where: "正式站" },
      records: use ? [{ id: uuid(900), taskId: id, deliveryId: uuid(302), actorId: tester, usedAt: at(9), where: "正式站", ...use, createdAt: at(9) }] : [] } } });
  const mapped = (id: string, place: string, closed: boolean) => ({ id, title: titles[id], goalId: null, stageId: null, place, since: at(9), waitingOn: null, waitingTaskId: null,
    owner: uuid(100), forYou: false, closed, useDueAt: null, sessionId: null, pullRequest: null });
  const work = (id: string) => ({ id, title: titles[id], state: "done", owner: uuid(100), updatedAt: at(1), createdAt: at(1) });
  const { page } = await open(t, dist, { clock: at(59), chat: chatOf([], []), resources: {
    "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
      tasks: [mapped(two, "used", false), mapped(one, "used", false), mapped(late, "handed_over", true), mapped(bad, "handed_over", true)] }),
    "resource:closings": read({ day: "2026-01-01", tasks: [work(late), work(bad)], more: false }),
    [`resource:task:${two}`]: detail(two, both, [["notChecked", "手机上没开过"], ["notChecked", "手边没有电脑"]], { result: "good", seen: "用着行" }),
    [`resource:task:${one}`]: detail(one, single, [["notChecked"]], { result: "good", seen: "也行" }),
    [`resource:task:${bad}`]: detail(bad, single, [["passed", "看到了"]], { result: "bad", seen: "金额换行了" }),
  } });
  await toToday(page);
  const shipped = page.getByRole("region", { name: "今天上线的" }), row = (title: string) => shipped.getByRole("listitem").filter({ hasText: title });
  const mark = (title: string) => row(title).getByRole("img").getAttribute("aria-label");
  await row(titles[two]!).getByText("2 条没看成。第 2 条：手边没有电脑", { exact: true }).waitFor({ timeout: 5_000 });
  await row(titles[one]!).getByText("没看成", { exact: true }).waitFor({ timeout: 5_000 });
  // Not read yet, the ring is empty and grey, which is true of it.
  assert.equal(await mark(titles[late]!), "没有真用记录");
  await push(page, `resource:task:${late}`, detail(late, both, [["passed", "看到了"], ["notChecked", "要合了才看得到"]]));
  await row(titles[late]!).getByText("第 2 条没看成：要合了才看得到", { exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await mark(titles[late]!), "有一条没看成");
  assert.equal(await mark(titles[two]!), "有几条没看成");
  // Said not to serve, it is no tick for having a record.
  await stood(page);
  assert.equal(await mark(titles[bad]!), "没有真用记录");
  assert.doesNotMatch(await row(titles[bad]!).innerText(), /金额换行了/);
});

test("today: that whoever made it stands still is not said of a Task that is out of their hands", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  // What the map calls 等别人, and whether it is in somebody else's hands. 「开发」 is the maker's role, 「开发甲」 the maker.
  const cases: Array<{ title: string; waitingOn: string; more?: object; handed?: true; said: RegExp; why: string }> = [
    { title: "把导出改对", waitingOn: "开发乙", handed: true, said: /等开发乙试/, why: "handed in, for another to try" },
    { title: "订单金额靠右对齐", waitingOn: "开发", handed: true, said: /开发甲 · 停住了/, why: "handed in, then its basis changed: the maker looks it over" },
    { title: "按钮按下去有反应", waitingOn: "开发甲", said: /开发甲 · 停住了/, why: "the maker was asked" },
    { title: "对账单加合计", waitingOn: "导出带上备注", more: { waitingTaskId: uuid(599) }, said: /等“导出带上备注”/, why: "another Task is waited for" },
    { title: "列表能按时间排", waitingOn: "值守", handed: true, said: /等值守上线/, why: "tried, and waiting to be brought out: whoever tried it does not have it" },
  ];
  // As the list has each: the first waits to be tried by another, the last for another Task; the other two are with the maker.
  const atWhom = [inHand(uuid(101), { step: "试", waits: "try" }), inHand(uuid(100), { waits: "held" }), inHand(uuid(100)), inHand(null, { waits: "task", task: { id: uuid(599), title: null, over: null } }),
    inHand(uuid(105), { step: "上线", waits: "release", from: uuid(106) })];
  const tasks = cases.map((one, n) => ({ id: uuid(500 + n), title: one.title, owner: uuid(100), state: "in_progress", at: atWhom[n]! }));
  const goalMap = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: cases.map((one, n) => ({ id: tasks[n]!.id, title: one.title, goalId: null,
    stageId: null, place: "waiting_other", since: at(n), waitingOn: one.waitingOn, waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null, ...one.more })) });
  const details = Object.fromEntries(cases.map((one, n) => [`resource:task:${tasks[n]!.id}`, read({ task: { id: tasks[n]!.id, title: one.title, state: "in_progress", owner: uuid(100), content: "", currentRevisionId: "rev", version: 3 },
    revision: { id: "rev", actorId: "owner", reason: "写下任务", content: "", acceptance: "打开，打得开", createdAt: at(1), basisSetId: null }, basis: null, proposal: { consumer: uuid(101) },
    deliveries: one.handed ? [{ id: uuid(600 + n), taskRevisionId: "rev", technicalResult: "passed", technicalEvidence: "", createdAt: at(3), artifactRef: "repo:a.md", artifactRevision: "1", projectId: uuid(1), actorId: uuid(100) }] : [],
    observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null })]));
  const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { ...details, "resource:goalMap": goalMap, "resource:openWork": openWork(tasks),
    [`resource:role:${uuid(100)}`]: read({ id: uuid(100), proposal: { title: "开发" } }),
    "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }), "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] },
      { id: "m2", name: "验收甲", roleId: uuid(106), chat: { sessionKey: "owned:tried" }, sessionId: uuid(206), state: "idle", sessionIds: [uuid(206)] }] }) } });
  await toToday(page);
  await page.getByRole("region", { name: "开发甲停住了" }).waitFor({ timeout: 5_000 });
  const doing = page.getByRole("main").locator("ul:has([data-doing])");
  await doing.getByText("等开发乙试").waitFor({ timeout: 5_000 });
  const rows = (await doing.getByRole("listitem").allInnerTexts()).map(text => text.replace(/\s+/g, " "));
  for (const one of cases) assert.match(rows.find(text => text.startsWith(one.title))!, one.said, one.why);
});

test("today: 停住了 is said of what stands with somebody, whoever's Task it is, and of one seat's work alone", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), dev = uuid(100), tidy = uuid(101), other = uuid(202);
  // 开发 has two seats, of which 开发甲 stands still. The first Task is in their hands, the second in the other's, the third is 整理's and was given to 开发甲.
  const given = [["把导出改对", dev, sessionId], ["订单金额靠右对齐", dev, other], ["对账单加合计", tidy, sessionId], ["按钮按下去有反应", dev, dev]] as const;
  const tasks = given.map(([title, owner, by], n) => ({ id: uuid(500 + n), title, owner, state: "in_progress", at: inHand(by) }));
  const goalMap = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: tasks.map((task, n) => ({ id: task.id, title: task.title, goalId: null,
    stageId: null, place: "doing", since: at(n), waitingOn: null, waitingTaskId: null, owner: task.owner, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null })) });
  const seat = (id: string, name: string, roleId: string, state: string, session: string) => ({ id, name, roleId, chat: { sessionKey: `owned:${session}` }, sessionId: session, state, sessionIds: [session] });
  const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(false), resources: { "resource:goalMap": goalMap, "resource:openWork": openWork(tasks),
    "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:team": read({ members: [seat("m1", "开发甲", dev, "blocked", sessionId), seat("m2", "开发乙", dev, "working", other), seat("m3", "整理", tidy, "idle", uuid(203))] }) } });
  await toToday(page);
  await page.getByText("1 个停住了").waitFor({ timeout: 5_000 });
  const doing = page.getByRole("main");
  const rowOf = async (title: string) => (await doing.getByRole("listitem").filter({ hasText: title }).innerText()).replace(/\s+/g, " ");
  await doing.getByRole("listitem").filter({ hasText: given[2][0] }).getByText("停住了").waitFor({ timeout: 5_000 });
  // Who is named beside it is who stands still, not whose Task it is.
  for (const title of [given[0][0], given[2][0]]) assert.match(await rowOf(title), /开发甲 · 停住了/, title);
  for (const title of [given[1][0], given[3][0]]) assert.doesNotMatch(await rowOf(title), /停住了/, title);
  // 在做 is the number of that pile, those that stand stopped among them, as on 目标与任务.
  assert.match(await page.getByText("1 个停住了").locator("..").innerText(), /在做\s*4\b/);
});

test("today: what a Session of one's own does, while its role stands still, is said to be with that Session", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), dev = uuid(100), mine = uuid(801);
  // 开发甲 stands still at something else. The first was given to a Session of one's own; the other two were taken by one without being given: at work, and nobody given them, the last one sent back and being made again.
  const tasks = [{ title: "对账单加合计", at: inHand(mine) }, { title: "订单导出改对", at: inHand("leader", { step: "写清", waits: "assign", begun: true, unheld: true }) },
    { title: "退回以后在改", at: inHand(dev, { waits: "again", back: true, unheld: true }) }]
    .map((each, n) => ({ id: uuid(500 + n), owner: dev, state: "in_progress", ...each }));
  const goalMap = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: tasks.map((task, n) => ({ id: task.id, title: task.title, goalId: null,
    stageId: null, place: n === 2 ? "rework" : "doing", working: true, since: at(n), waitingOn: n === 2 ? "开发甲" : null, waitingTaskId: null, owner: task.owner, forYou: false, closed: false, useDueAt: null, sessionId: n ? null : mine, pullRequest: null })) });
  const scene = (allowed: boolean) => ({ clock: at(20), chat: failedChat(), recovery: stopped(false), resources: { "resource:goalMap": goalMap, "resource:openWork": openWork(tasks),
    "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:teamDay": { ...read({ day: "2026-01-01", zone: "Asia/Shanghai", turns: [], said: [], owners: {}, after: { task: null, message: null }, whole: true }), readAt: at(20) },
    "resource:ownOptions": read({ allowed, reason: allowed ? null : "只有项目所有者能开。", repositories: [], models: [], terminal: false }),
    "resource:ownSessions": read([{ projectId: uuid(1), id: uuid(601), seatId: uuid(701), sessionId: mine, sessionKey: `owned:${mine}`, title: "核对口径", mode: "branch_new", repository: { id: "r", name: "示例仓库" },
      branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null, firstMessage: null, activity: "working", waitingYou: false, changes: null, pullRequest: null,
      createdAt: at(0), lastAt: at(1), version: 1 }]),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: dev, chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] }] }) } });
  const { page } = await open(t, dist, scene(true));
  await toToday(page);
  await page.getByText("1 个停住了").waitFor({ timeout: 5_000 });
  const doing = page.getByRole("main").locator("ul:has([data-doing])");
  const rowOf = async (title: string) => (await doing.getByRole("listitem").filter({ hasText: title }).innerText()).replace(/\s+/g, " ");
  await doing.getByRole("listitem").filter({ hasText: tasks[0]!.title }).getByText("你的会话").waitFor({ timeout: 5_000 });
  for (const [n, task] of tasks.entries()) {
    assert.match(await rowOf(task.title), n === 2 ? /你的会话 · 返工/ : /你的会话 · 在做/, task.title);
    assert.doesNotMatch(await rowOf(task.title), /开发甲/, task.title);
  }
  // 协作 names the same ones, and takes nobody for whose it is by the name the goal map has.
  const lineOf = async (on: any, title: string) => {
    await on.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click();
    await on.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "协作" }).click();
    const line = on.getByRole("region", { name: "没耽搁", exact: true }).getByRole("listitem").filter({ hasText: title });
    await line.waitFor({ timeout: 5_000 });
    return (await line.innerText()).replace(/\s+/g, " ");
  };
  for (const task of tasks.slice(1)) {
    const line = await lineOf(page, task.title);
    assert.match(line, /你的会话/, task.title);
    assert.doesNotMatch(line, /开发甲|停住了/, task.title);
  }

  // Somebody else in the project has no Sessions of their own: it is not theirs, and not with the one who stands either.
  const other = await open(t, dist, scene(false));
  await toToday(other.page);
  await other.page.getByText("1 个停住了").waitFor({ timeout: 5_000 });
  for (const task of tasks.slice(1)) {
    const row = other.page.getByRole("main").locator("ul:has([data-doing]) > li").filter({ hasText: task.title });
    await row.getByText(/在做|返工/).waitFor({ timeout: 5_000 });
    assert.doesNotMatch(await row.innerText(), /你的会话|开发甲|停住了/, task.title);
  }
  for (const task of tasks.slice(1)) assert.doesNotMatch(await lineOf(other.page, task.title), /你的会话|开发甲|停住了/, task.title);
});

test("today: that who does it stands still is said before 返工, always with a red dot, and a row nobody does opens its Task", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const titles = ["把导出改对", "订单金额靠右对齐", "对账单加合计"];
  // 0 was sent back, 1 broke off where 开发甲 stands still, 2 waits for somebody and is nobody's here.
  const tasks = titles.map((title, n) => ({ id: uuid(500 + n), title, owner: uuid(n === 2 ? 101 : 100), state: "in_progress",
    at: [inHand(uuid(100), { back: true }), inHand(uuid(100), { waits: "again" }), inHand(null, { waits: "assign" })][n]! }));
  const goalMap = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: [
    { place: "rework" }, { place: "doing", again: "broke" }, { place: "waiting_other" },
  ].map((each, n) => ({ id: tasks[n]!.id, title: titles[n], goalId: null, stageId: null, since: at(n), waitingOn: null, waitingTaskId: null, owner: tasks[n]!.owner, forYou: false, closed: false,
    useDueAt: null, sessionId: null, pullRequest: null, ...each })) });
  const details = Object.fromEntries(tasks.map(task => [`resource:task:${task.id}`, read({ task: { ...task, content: "", currentRevisionId: "rev", version: 3 },
    revision: { id: "rev", actorId: "owner", reason: "写下任务", content: "", acceptance: "打开，打得开", createdAt: at(1), basisSetId: null }, basis: null, proposal: null, deliveries: [], observations: [],
    closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null })]));
  const { page } = await open(t, dist, { chat: failedChat(), recovery: { ...stopped(true), causeTaskId: tasks[1]!.id }, resources: { ...details, "resource:goalMap": goalMap,
    "resource:openWork": openWork(tasks), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] }] }) } });
  await toToday(page);
  await page.getByRole("region", { name: "开发甲停住了" }).waitFor({ timeout: 5_000 });
  const doing = page.getByRole("main").locator("ul:has([data-doing])");
  const rowOf = (title: string) => doing.getByRole("listitem").filter({ hasText: title });
  await rowOf(titles[1]!).getByText("停住了").waitFor({ timeout: 5_000 });
  for (const title of titles.slice(0, 2)) {
    assert.match((await rowOf(title).innerText()).replace(/\s+/g, " "), /开发甲 · 停住了/, title);
    assert.match((await rowOf(title).locator("span.rounded-full").first().getAttribute("class"))!, /bg-destructive/, `${title}: red`);
  }
  const nobody = rowOf(titles[2]!).getByRole("button");
  assert.equal(await nobody.isEnabled(), true, "a row nobody does is not dead");
  await nobody.click();
  await page.locator("main header h1", { hasText: titles[2]! }).waitFor({ timeout: 5_000 });
});

test("today: one that has a card under 等你 says 等你 in 正在做, in yellow, and is not counted, unless whoever has it stands stopped", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), dev = uuid(100), halted = uuid(103), its = uuid(203);
  const made = (owners: string[], more: Record<string, unknown> = {}) => {
    const tasks = ["发货单地址换行", "结算页金额靠右"].slice(0, owners.length).map((title, n) => ({ id: uuid(600 + n), title, owner: owners[n]!, state: "in_progress", at: inHand(owners[n]!) }));
    const goalMap = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: tasks.map((task, n) => ({ id: task.id, title: task.title, goalId: null,
      stageId: null, place: "doing", since: at(n), waitingOn: null, waitingTaskId: null, owner: task.owner, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null, back: true, ...more })) });
    const details = Object.fromEntries(tasks.map(task => [`resource:task:${task.id}`, read({ task: { ...task, content: "", currentRevisionId: "rev", version: 3 },
      revision: { id: "rev", actorId: "owner", reason: "写下任务", content: "", acceptance: "打开，打得开", createdAt: at(1), basisSetId: null }, basis: null, proposal: null, deliveries: [], observations: [],
      closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null })]));
    const seat = (id: string, name: string, roleId: string, state: string, session: string) => ({ id, name, roleId, chat: { sessionKey: `owned:${session}` }, sessionId: session, state, sessionIds: [session] });
    // A question is asked about the first of them only.
    const ask = { ...request(["照现在的做", "先放着"]), title: "地址太长时换行还是缩小？", detail: "地址太长时换行还是缩小？", taskId: tasks[0]!.id };
    return { tasks, chat: chatOf([], []), resources: { ...details, "resource:goalMap": goalMap, "resource:decisions": decided([ask]), "resource:openWork": openWork(tasks),
      "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
      "resource:team": read({ members: [seat("m1", "开发甲", dev, "working", sessionId), seat("m3", "开发乙", halted, "blocked", its)] }), [`resource:recovery:${its}`]: read(stopped(false)) } };
  };
  const rowOf = (page: any, title: string) => page.getByRole("region", { name: "正在做" }).getByRole("listitem").filter({ hasText: title });
  const said = async (page: any, title: string) => [(await rowOf(page, title).innerText()).replace(/\s+/g, " "), await rowOf(page, title).locator("span.rounded-full").first().getAttribute("class")] as [string, string];
  const two = made([dev, dev]), { page } = await open(t, dist, two);
  await toToday(page);
  await rowOf(page, "结算页金额靠右").getByText("返工").waitFor({ timeout: 5_000 });
  await rowOf(page, "发货单地址换行").getByText("开发甲").waitFor({ timeout: 5_000 });
  const [asked, dot] = await said(page, "发货单地址换行");
  assert.match(asked, /开发甲 · 等你/);
  assert.match(dot, /bg-warning/);
  // The step under way takes the colour of the row's dot, and the card that asks is ringed in it.
  assert.equal(await rowOf(page, "发货单地址换行").getByRole("img").locator(".bg-warning").count(), 1);
  assert.equal(await page.getByRole("region", { name: "等你" }).locator(".border-warning").count(), 1);
  assert.match((await said(page, "结算页金额靠右"))[0], /开发甲 · 返工/);
  // Only one of the two lines is being worked on: the heading over both has no number.
  const heading = page.getByRole("region", { name: "正在做" }).getByRole("heading");
  assert.doesNotMatch(await heading.innerText(), /件/);
  // The card gone, the row says where the Task is again.
  await push(page, "resource:decisions", decided([]));
  await rowOf(page, "发货单地址换行").getByText("返工").waitFor({ timeout: 5_000 });
  await page.waitForFunction(() => /2 件/.test(document.querySelector('section[aria-label="正在做"] h2')!.textContent!), undefined, { timeout: 5_000 });

  const halt = await open(t, dist, made([halted]));
  await toToday(halt.page);
  await rowOf(halt.page, "发货单地址换行").getByText("停住了").waitFor({ timeout: 5_000 });
  const [still, red] = await said(halt.page, "发货单地址换行");
  assert.match(still, /开发乙 · 停住了/);
  assert.doesNotMatch(still, /等你/);
  assert.match(red, /bg-destructive/);
  assert.equal(await rowOf(halt.page, "发货单地址换行").getByRole("img").locator(".bg-destructive").count(), 1);
  // So too where it is the goal map that says somebody stands stopped in it.
  const held = await open(t, dist, made([dev], { stopped: "停住了" }));
  await toToday(held.page);
  await rowOf(held.page, "发货单地址换行").getByText("开发甲").waitFor({ timeout: 5_000 });
  await held.page.getByRole("region", { name: "等你" }).getByText("地址太长时换行还是缩小？").first().waitFor({ timeout: 5_000 });
  assert.doesNotMatch((await said(held.page, "发货单地址换行"))[0], /等你/);
});

test("today: back from a Task opened in its pile, its row is in sight, the list opened where it has gone behind 还有", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  // Nine Tasks nobody here does, the first of which comes in only later.
  const tasks = Array.from({ length: 9 }, (_, n) => ({ id: uuid(600 + n), title: `第 ${n} 件活`, owner: uuid(101), state: "in_progress" }));
  const work = (listed: typeof tasks) => openWork(listed), last = uuid(608);
  const goalMap = read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: tasks.map((task, n) => ({ id: task.id, title: task.title, goalId: null, stageId: null, since: at(n),
    place: "waiting_other", waitingOn: null, waitingTaskId: null, owner: task.owner, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null })) });
  const detail = read({ task: { ...tasks[8]!, content: "", currentRevisionId: "rev", version: 3 }, revision: { id: "rev", actorId: "owner", reason: "写下任务", content: "", acceptance: "打开，打得开", createdAt: at(1), basisSetId: null },
    basis: null, proposal: null, deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null });
  const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), resources: { "resource:goalMap": goalMap, "resource:openWork": work(tasks.slice(1)), [`resource:task:${last}`]: detail,
    "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }), "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] }] }) } });
  await toToday(page);
  const row = page.getByRole("region", { name: "等别人" }).locator(`[data-doing="${last}"]`);
  await row.focus();
  await page.keyboard.press("Enter");
  await page.locator("main header h1", { hasText: "第 8 件活" }).waitFor({ timeout: 5_000 });
  // One more has come in above it meanwhile: it is the ninth now.
  await push(page, "resource:openWork", work(tasks));
  await toToday(page);
  await row.waitFor({ timeout: 5_000 });
  await page.waitForFunction((id: string) => document.activeElement?.getAttribute("data-doing") === id, last, { timeout: 5_000 });
});

test("today: while the system keychain keeps the client waiting, that is what is said, and there is nothing to try again", { skip, timeout: 60_000 }, async t => {
  const dist = await pages();
  const unread = { data: null, readAt: null, freshness: "checking", error: null };
  const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), resources: { "resource:decisions": unread } });
  await toToday(page);
  const says = page.getByRole("main").getByText("在等系统的钥匙串。弹出了框，点“始终允许”"), corner = page.getByText("等钥匙串", { exact: true }), again = page.getByRole("button", { name: "再试" });
  await push(page, "link", { state: "connecting" });
  await page.waitForTimeout(150);
  assert.equal(await says.count(), 0, "making contact is not waiting for the keychain");
  await push(page, "link", { state: "connecting", keychain: true });
  await says.waitFor({ timeout: 3_000 });
  await corner.waitFor({ timeout: 3_000 });
  assert.equal(await again.count(), 0);
  // What it showed before stands, with the sentence under it.
  await push(page, "resource:decisions", read({ items: [], observedAt: at(1), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] }));
  await says.waitFor({ timeout: 3_000 });
  await push(page, "link", { state: "stopped", error: { code: "KEYCHAIN_UNAVAILABLE", message: "系统钥匙串没有允许读取登录信息。" } });
  await says.waitFor({ state: "detached", timeout: 3_000 });
  await page.getByText("系统钥匙串没有允许读取登录信息。").waitFor({ timeout: 3_000 });
  assert.equal(await corner.count(), 0);
  assert.equal(await again.count(), 1);
});

test("today: a Session of one's own that is at work is listed under 正在做, and counted apart from the Tasks", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), { tasks, resources } = underWay();
  const own = (n: number, title: string, more: Record<string, unknown> = {}) => ({ projectId: uuid(1), id: uuid(600 + n), seatId: uuid(700 + n), sessionId: uuid(800 + n), sessionKey: `owned:${uuid(800 + n)}`,
    title, mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null, firstMessage: null,
    activity: "working", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: at(1), version: 1, ...more });
  const allowed = read({ allowed: true, reason: null, repositories: [], models: [], terminal: false });
  const sessions = (...more: unknown[]) => ({ "resource:ownOptions": allowed, "resource:ownSessions": read([own(1, "值日表改两处"), own(2, "停着的", { activity: "idle" }),
    own(3, "先放下的", { state: "kept" }), ...more]) });
  const map = (resources["resource:goalMap"] as any).data;
  const quiet = { "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:goalMap": read({ ...map, tasks: [] }) };
  // One Task under way and nothing waiting.
  const one = { ...quiet, "resource:openWork": openWork([tasks[2]!]), "resource:goalMap": read({ ...map, tasks: [map.tasks[2]] }), "resource:team": resources["resource:team"] };
  const numbers = async (page: any) => (await page.getByRole("status").filter({ hasText: "没有等你的事" }).innerText()).replace(/\s+/g, " ");
  const rows = async (region: any) => (await region.getByRole("listitem").allInnerTexts()).map((text: string) => text.replace(/\s+/g, " ").trim());
  const running = (page: any) => page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /在做/ }).count();
  const see = async (given: Record<string, unknown>) => { const { page } = await open(t, dist, { clock: at(20), chat: chatOf([], []), resources: given }); await toToday(page); return page; };

  // Only Sessions at work: nothing says that nothing is being done.
  const only = await see({ ...quiet, ...sessions() });
  const doing = only.getByRole("region", { name: "正在做" });
  await doing.getByText("值日表改两处").waitFor({ timeout: 5_000 });
  assert.deepEqual(await rows(doing), ["值日表改两处 你的会话 · 在做 19 分钟"]);
  assert.match(await doing.getByRole("heading").innerText(), /正在做\s*1 个会话/);
  assert.match(await numbers(only), /会话在做\s*1/);
  assert.doesNotMatch(await numbers(only), /(?<!会话)在做/);
  await doing.getByRole("button", { name: /值日表改两处/ }).click();
  await only.getByRole("heading", { name: "值日表改两处" }).waitFor({ timeout: 5_000 });

  // One the person stopped is listed too, and waits for nobody; one that broke off is not said here.
  const held = (n: number, hold: unknown, onWords = false) => ({ [`resource:recovery:${uuid(800 + n)}`]: read({ gate: gate("blocked"), hold, onWords }) });
  const mine = { ...held(5, null, true), ...held(6, { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: true }) };
  const halted = await see({ ...quiet, ...sessions(own(5, "导出对账", { activity: "blocked" }), own(6, "批量改名", { activity: "blocked" })), ...mine });
  const under = halted.getByRole("region", { name: "正在做" });
  await under.getByText("你让它停下了").waitFor({ timeout: 5_000 });
  assert.deepEqual(await rows(under), ["值日表改两处 你的会话 · 在做 19 分钟", "导出对账 你的会话 · 你让它停下了 19 分钟"]);
  assert.match(await numbers(halted), /没有等你的事.*会话在做\s*1/);
  // The heading counts what is being done, not what rests.
  assert.match(await under.getByRole("heading").innerText(), /正在做\s*1 个会话/);
  await under.getByRole("button", { name: /导出对账/ }).click();
  await halted.getByRole("heading", { name: "导出对账" }).waitFor({ timeout: 5_000 });
  // With nothing else at work it is still said that nothing is being done.
  const alone = await see({ ...quiet, "resource:ownOptions": allowed, "resource:ownSessions": read([own(5, "导出对账", { activity: "blocked" })]), ...mine });
  await alone.getByRole("region", { name: "正在做" }).getByText("你让它停下了").waitFor({ timeout: 5_000 });
  assert.doesNotMatch(await alone.getByRole("region", { name: "正在做" }).getByRole("heading").innerText(), /个会话/);
  assert.match(await numbers(alone), /在做\s*0/);

  // Beside a Task: each counted as what it is. The number of Sessions is that of the ones the side says are at work; one whose Task is listed
  // already is not listed twice, and one that waits for an answer is not at work.
  const both = await see({ ...one, ...sessions(own(4, "这件任务的会话", { work: { taskId: tasks[2]!.id, step: "fixing", failures: 0, why: null, since: null, mergedAt: null, size: null } }),
    own(5, "等回话的", { waitingYou: true })) });
  const beside = both.getByRole("region", { name: "正在做" });
  await beside.getByText("值日表改两处").waitFor({ timeout: 5_000 });
  assert.equal(await running(both), 2);
  assert.match(await numbers(both), /在做\s*1\s*会话在做\s*2/);
  assert.match(await beside.getByRole("heading").innerText(), /正在做\s*1 件任务，1 个会话/);
  // The Sessions come after the Tasks.
  const listed = await rows(beside);
  assert.deepEqual([listed.length, listed[1]], [2, "值日表改两处 你的会话 · 在做 19 分钟"]);

  // Somebody of the team at work on no Task is not listed: the heading writes both numbers all the same.
  const extra = { id: "m2", name: "整理", roleId: uuid(101), chat: { sessionKey: `owned:${uuid(202)}` }, sessionId: uuid(202), state: "working", sessionIds: [uuid(202)] };
  const crowd = await see({ ...one, ...sessions(), "resource:team": read({ members: [...(resources["resource:team"] as any).data.members, extra] }) });
  const all = crowd.getByRole("region", { name: "正在做" });
  await all.getByText("值日表改两处").waitFor({ timeout: 5_000 });
  await crowd.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /整理/ }).waitFor({ timeout: 5_000 });
  assert.equal(await all.getByText("整理", { exact: true }).count(), 0);
  assert.equal(await all.getByRole("listitem").count(), 2);
  assert.match(await all.getByRole("heading").innerText(), /正在做\s*1 件任务，1 个会话/);

  // The list of Sessions not read: how many run is not known, and nothing is said of it, nor that nothing is being done.
  const unread = await see({ ...quiet, "resource:ownOptions": allowed, "resource:ownSessions": { data: null, readAt: null, freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } } });
  await unread.getByRole("status").filter({ hasText: "没有等你的事" }).waitFor({ timeout: 5_000 });
  assert.doesNotMatch(await numbers(unread), /在做|会话在做/);
  await unread.getByRole("region", { name: "正在做" }).getByText("会话没读到").waitFor({ timeout: 5_000 });

  // Whether this identity has Sessions not read either: the same, and nothing is said of nothing being done.
  const unknown = await see({ ...quiet });
  await unknown.getByRole("status").filter({ hasText: "没有等你的事" }).waitFor({ timeout: 5_000 });
  assert.doesNotMatch(await numbers(unknown), /在做|会话在做/);

  // The only one at work goes in circles: it is not one of those the side writes 在做, and still 0 is not said to be done.
  const circles = await see({ ...quiet, "resource:ownOptions": allowed, "resource:ownSessions": read([own(1, "值日表改两处", { troubles: [{ kind: "compacting_in_circles", since: at(1), times: 6, percent: 91, words: "在原地打转。" }] })]) });
  await circles.getByRole("region", { name: "正在做" }).getByText(/可能卡住/).waitFor({ timeout: 5_000 });
  assert.doesNotMatch(await numbers(circles), /在做|会话在做/);

  // A list from before says that it is.
  const before = await see({ ...quiet, "resource:ownOptions": allowed, "resource:ownSessions": { ...read([own(1, "值日表改两处")]), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } } });
  await before.getByRole("region", { name: "正在做" }).getByText("会话没读到最新的").waitFor({ timeout: 5_000 });
});
