// The desktop client's pages when the engine works wrongly in a Session, looked at in a real browser: what is said, where, and what can be done
// about it. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, sessionKey, at, read, step, words, turn, chatOf, open, pages, push, pass, toToday, openWork } from "./desktop-pages-harness";

const circles = { kind: "compacting_in_circles", since: at(1), times: 6, percent: 91, words: "在原地打转：记忆压缩了 6 次，每次压完还占 91%，读几样就又满了。" };
const unknown = { kind: "model_unknown", since: at(1), model: "example-model", words: "引擎认不出现在用的型号，按默认设置在跑，可能变慢或出错。" };
const team = (troubles?: unknown[], state = "working") => read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state, sessionIds: [sessionId], ...troubles ? { troubles } : {} }] });
const running = (n = 1) => chatOf([words("q", "登录页在手机上按钮超出屏幕了，修一下。", `t${n}`), step(1, `t${n}`)], [turn({ id: `t${n}`, state: "running", completedAt: null })], { session: "working" });
const rested = () => chatOf([words("q", "登录页在手机上按钮超出屏幕了，修一下。"), step(1)], [turn()]);
const row = (page: any) => page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ });
const line = (page: any, trouble: { words: string }) => page.getByRole("main").getByText(trouble.words, { exact: true });
/** Grey, not the yellow of what waits for the person. */
const grey = (of: any) => of.evaluate((element: Element) => {
  const probe = document.body.appendChild(document.createElement("i"));
  probe.style.color = "var(--text-secondary)";
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return getComputedStyle(element).color === colour;
});

test("the desktop pages: an agent that goes in circles says so at its head and in the side", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("why it may be stuck, how full its memory is, and one stop with two buttons", async t => {
    const { page, sent } = await open(t, dist, { chat: running(), resources: { "resource:team": team([circles]) }, clock: at(5) });
    await line(page, circles).waitFor({ timeout: 5_000 });
    assert.equal((await row(page).innerText()).replace(/\s+/g, " ").trim(), "开发甲 可能卡住");
    assert.equal(await grey(row(page).getByText("可能卡住")), true);
    assert.equal(await page.getByRole("main").getByRole("button", { name: "可能卡住" }).count(), 1, "in the head instead of what it is reading");
    assert.equal(await page.getByRole("meter", { name: "记忆占了 91%" }).getAttribute("aria-valuenow"), "91");
    const stop = page.getByRole("button", { name: "停下", exact: true });
    assert.equal(await stop.count(), 2);
    await stop.first().click();
    assert.equal(await page.getByRole("button", { name: "正在停" }).count(), 2, "both say that it is stopping");
    assert.equal(await page.getByRole("button", { name: "正在停" }).first().isDisabled(), true);
    assert.deepEqual((await sent("turn.stop")).map(said => said.sessionId), [sessionId]);
    await pass(page, 3_100);
    assert.equal(await stop.count(), 2, "it can be pressed again");
    // The Turn is over: the conversation knows before the list of the team is read again.
    await push(page, "chat", { kind: "snapshot", snapshot: read(rested()) });
    await line(page, circles).waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("nothing was found to stop: that is said, and it is not taken for stopped", async t => {
    const { page, sent } = await open(t, dist, { chat: running(), resources: { "resource:team": team([circles]) }, clock: at(5) });
    await line(page, circles).waitFor({ timeout: 5_000 });
    await page.evaluate(() => { (window as any).stopped = { turnId: null }; });
    await page.getByRole("button", { name: "停下", exact: true }).first().click();
    await page.getByRole("main").getByText("没找到可以停的这一轮。").first().waitFor({ timeout: 2_000 });
    assert.deepEqual((await sent("draft.write")).filter(item => /stopped/.test(item.key) && item.text), [], "it is not kept as stopped by the person");
  });

  await t.test("where nobody here may stop it, it is said and no button is there", async t => {
    const { page } = await open(t, dist, { chat: running(), recovery: { gate: null, hold: null, mayInterrupt: false }, resources: { "resource:team": team([circles]) } });
    await line(page, circles).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "停下", exact: true }).count(), 0);
  });

  await t.test("with the conversation not read, why is said and no button that would do nothing", async t => {
    const { page, sent } = await open(t, dist, { chat: running(), resources: { "resource:team": team([circles]) } });
    await line(page, circles).waitFor({ timeout: 5_000 });
    await push(page, "chat", { kind: "snapshot", snapshot: { data: null, readAt: null, freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } } });
    await page.getByRole("button", { name: "停下", exact: true }).first().waitFor({ state: "detached", timeout: 3_000 });
    assert.equal(await line(page, circles).count(), 1);
    assert.equal((await sent("turn.stop")).length, 0);
  });

  await t.test("a model the engine does not know is one line at the head, and nothing else is different", async t => {
    const { page } = await open(t, dist, { chat: running(), resources: { "resource:team": team([unknown]) } });
    await line(page, unknown).waitFor({ timeout: 5_000 });
    assert.equal((await row(page).innerText()).replace(/\s+/g, " ").trim(), "开发甲 在做");
    assert.equal(await page.getByText("可能卡住").count(), 0);
    assert.equal(await page.getByRole("button", { name: "停下", exact: true }).count(), 1, "only the one of the box");
    assert.equal(await page.getByRole("meter").count(), 0);
  });

  await t.test("both at once are both said, going in circles first; one that goes takes its line with it", async t => {
    const { page } = await open(t, dist, { chat: running(), resources: { "resource:team": team([circles, unknown]) } });
    await line(page, unknown).waitFor({ timeout: 5_000 });
    const top = async (trouble: { words: string }) => (await line(page, trouble).boundingBox()).y;
    assert.ok(await top(circles) < await top(unknown));
    await push(page, "resource:team", team([unknown]));
    await line(page, circles).waitFor({ state: "detached", timeout: 3_000 });
    assert.equal(await line(page, unknown).count(), 1);
    // From an older service, and once all is well: as it always looked.
    await push(page, "resource:team", team());
    await line(page, unknown).waitFor({ state: "detached", timeout: 3_000 });
    assert.equal((await row(page).innerText()).replace(/\s+/g, " ").trim(), "开发甲 在做");
  });

  await t.test("with no connection nothing is said to be wrong with what it does", async t => {
    const { page } = await open(t, dist, { chat: running(), resources: { "resource:team": team([circles, unknown]) } });
    await line(page, circles).waitFor({ timeout: 5_000 });
    await push(page, "link", { state: "offline", since: at(0), heardAt: at(0), error: { code: "UNREACHABLE", message: "连不上服务。" } });
    await line(page, circles).waitFor({ state: "detached", timeout: 3_000 });
    assert.equal(await line(page, unknown).count(), 0);
    assert.equal((await row(page).innerText()).replace(/\s+/g, " ").trim(), "开发甲 离线");
  });

  await t.test("in a narrow column the line folds, and nothing of it is cut off", async t => {
    const { page } = await open(t, dist, { chat: running(), resources: { "resource:team": team([circles]), "resource:ownOptions": read({ allowed: false, reason: null, repositories: [], models: [], terminal: false }) } });
    await line(page, circles).waitFor({ timeout: 5_000 });
    await page.setViewportSize({ width: 620, height: 800 });
    const cut = await page.getByRole("meter").evaluate((meter: Element) => {
      const band = meter.closest("div.flex-wrap")!, edge = band.getBoundingClientRect();
      return [...band.querySelectorAll("p,button,[role=meter]")].filter(item => { const at = item.getBoundingClientRect(); return at.right > edge.right + 0.5 || at.left < edge.left - 0.5 || at.width < 20; }).length;
    });
    assert.equal(cut, 0);
  });
});

test("the desktop pages: a session of one's own that goes in circles", { skip, timeout: 120_000 }, async t => {
  const dist = await pages();
  const own = (troubles: unknown[]) => read([{ projectId: uuid(1), id: uuid(601), seatId: uuid(701), sessionId, sessionKey, title: "登录页修一下", mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x",
    model: { model: "m", name: "示例模型", runtime: "codex" }, state: "open", problem: null, firstMessage: null, activity: "working", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: at(0), version: 1, troubles }]);
  const { page } = await open(t, dist, { chat: running(), clock: at(5), resources: { "resource:team": team(), "resource:ownOptions": read({ allowed: true, reason: null, repositories: [], models: [], terminal: false }), "resource:ownSessions": own([circles, unknown]) } });
  const mine = page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下/ });
  assert.equal((await mine.innerText()).replace(/\s+/g, " ").trim(), "登录页修一下 可能卡住");
  await mine.click();
  await page.getByRole("heading", { name: "登录页修一下" }).waitFor({ timeout: 5_000 });
  await line(page, circles).waitFor({ timeout: 5_000 });
  assert.equal(await line(page, unknown).count(), 1);
  assert.equal(await page.getByRole("button", { name: "停下", exact: true }).count(), 2);
});

/** 开发甲 on two Tasks, one of them waiting for somebody else; 开发乙 on none; 独立体验 stopped, and nobody here can set it going. */
function today() {
  const other = (n: number, name: string, state: string, more = {}) => ({ id: `m${n}`, name, roleId: uuid(99 + n), chat: { sessionKey: `owned:${uuid(200 + n)}` }, sessionId: uuid(200 + n), state, sessionIds: [uuid(200 + n)], ...more });
  const titles = ["登录页移动端修复", "导出改对"], places = ["doing", "waiting_other"], ids = titles.map((_, n) => uuid(500 + n));
  const detail = (n: number) => read({ task: { id: ids[n], title: titles[n], state: "in_progress", owner: uuid(100), content: "", currentRevisionId: "rev", version: 3 }, revision: { id: "rev", content: "", acceptance: "", createdAt: at(1), basisSetId: null },
    basis: null, proposal: { consumer: uuid(101), completionBoundary: "handed_over" }, deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [], personalHandoff: null, completion: null });
  const members = (troubles?: unknown[], second = {}) => read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "working", sessionIds: [sessionId], ...troubles ? { troubles } : {} }, other(2, "开发乙", "working", second)] });
  const withStopped = (list: { data: { members: unknown[] } }) => read({ members: [...list.data.members, other(3, "独立体验", "blocked")] });
  const resources = { "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }), "resource:openWork": openWork(ids.map((id, n) => ({ id, title: titles[n], state: "in_progress", owner: uuid(100), updatedAt: at(1), createdAt: at(1) }))),
    "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: ids.map((id, n) => ({ id, title: titles[n], goalId: null, stageId: null, place: places[n], since: at(2), waitingOn: n ? "独立体验" : null,
      waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null })) }),
    ...Object.fromEntries(ids.map((id, n) => [`resource:task:${id}`, detail(n)])),
    [`resource:recovery:${uuid(203)}`]: read({ gate: { phase: "blocked", causeId: uuid(9), causeState: "failed", version: 3, resumeMessageId: null, failureCategory: "quota" }, hold: { code: "RUNTIME_RATE_LIMITED", reason: "模型额度用完了，它停着，要先等额度恢复。", canRelease: false } }) };
  return { titles, members, withStopped, resources };
}

test("the desktop pages: today says who goes in circles with those that stand, and stops it from there", { skip, timeout: 120_000 }, async t => {
  const dist = await pages(), { titles, members, withStopped, resources } = today(), flat = async (of: any) => (await of.innerText()).replace(/\s+/g, " ").trim();

  await t.test("above who stands, with how full its memory is, to be looked at and stopped; and its Task says so", async t => {
    const { page, sent } = await open(t, dist, { chat: running(), clock: at(5), resources: { ...resources, "resource:team": withStopped(members([circles, unknown])) } });
    await toToday(page);
    const rows = page.getByRole("list", { name: "停住的" }).getByRole("listitem");
    await rows.nth(1).waitFor({ timeout: 5_000 });
    assert.equal(await flat(rows.nth(0)), `开发甲 ${circles.words} 记忆 去看 停下这一轮`);
    assert.match(await flat(rows.nth(1)), /^独立体验 /);
    assert.equal(await rows.nth(0).getByRole("meter", { name: "记忆占了 91%" }).count(), 1);
    assert.equal(await page.getByText(unknown.words).count(), 0, "a model that is not known stops nothing");
    const doing = (title: string) => page.getByRole("region", { name: "正在做" }).getByRole("listitem").filter({ hasText: title });
    await doing(titles[0]!).getByText("开发甲 · 可能卡住").waitFor({ timeout: 5_000 });
    assert.equal(await grey(doing(titles[0]!).getByText("开发甲 · 可能卡住")), true);
    assert.equal(await doing(titles[1]!).getByText("可能卡住").count(), 0, "what waits for somebody else is not stuck on it");
    assert.equal(await page.getByText("没有等你的事").count(), 0);
    await page.getByText("1 个停住了，1 个可能卡住").waitFor({ timeout: 5_000 });
    const stop = rows.nth(0).getByRole("button", { name: "停下这一轮" });
    await stop.click();
    assert.equal(await rows.nth(0).getByRole("button", { name: "正在停" }).isDisabled(), true);
    assert.deepEqual((await sent("turn.stop")).map(({ spaceId: _, ...said }) => said), [{ sessionId, current: { since: circles.since } }], "whatever it has been at since then, and nothing that comes after");
    await pass(page, 3_100);
    await rows.nth(0).getByText("还没停下来").waitFor({ timeout: 2_000 });
    await stop.waitFor({ timeout: 2_000 });
    // Its Turn is over: nothing is left to say of it.
    await push(page, "resource:team", withStopped(members()));
    await rows.filter({ hasText: "开发甲" }).waitFor({ state: "detached", timeout: 3_000 });
    await page.getByText("1 个停住了", { exact: true }).waitFor({ timeout: 2_000 });
  });

  await t.test("a Task's run has no Turn to name: it is stopped all the same, and only what was at nothing is said to be so", async t => {
    const { page } = await open(t, dist, { chat: running(), clock: at(5), resources: { ...resources, "resource:team": members([circles]) } });
    await toToday(page);
    const row = page.getByRole("list", { name: "停住的" }).getByRole("listitem"), none = row.getByText("没找到可以停的这一轮。");
    await page.evaluate((runId: string) => { (window as any).stopped = { turnId: null, runId }; }, uuid(803));
    await row.getByRole("button", { name: "停下这一轮" }).click();
    await row.getByRole("button", { name: "正在停" }).waitFor({ timeout: 2_000 });
    await page.waitForTimeout(150);
    assert.equal(await none.count(), 0);
    await pass(page, 3_100);
    await page.evaluate(() => { (window as any).stopped = { turnId: null }; });
    await row.getByRole("button", { name: "停下这一轮" }).click();
    await none.waitFor({ timeout: 2_000 });
  });

  await t.test("one whose Turn asked the person something waits for them: it stands under 等你 alone", async t => {
    const question = { id: uuid(420), title: "要不要连设置页一起改？", detail: "", proposedBy: "开发甲", at: at(3), sessionId, turnId: "t1", version: 1, taskId: null,
      questions: [{ id: "q", header: "范围", question: "要不要连设置页一起改？", options: [{ label: "要", description: "" }, { label: "不要", description: "" }], isOther: false }] };
    const decisions = (sessionQuestions: unknown[]) => read({ items: [], observedAt: at(59), sessionQuestions, recentlyAnswered: [], recentlyExpired: [] });
    // With a Task in hand, whose row stands under 正在做, and with none, where it has no row there.
    for (const work of [resources["resource:openWork"], read({ more: false, tasks: [] })]) {
      const inHand = work === resources["resource:openWork"];
      const { page } = await open(t, dist, { chat: running(), clock: at(5), resources: { ...resources, "resource:openWork": work, "resource:team": members([circles]), "resource:decisions": decisions([question]) } });
      await toToday(page);
      await page.getByRole("region", { name: "等你" }).getByText("要不要连设置页一起改？").waitFor({ timeout: 5_000 });
      const row = page.getByRole("region", { name: "正在做" }).getByRole("listitem").filter({ hasText: "开发甲" }).first(), stuck = page.getByRole("main").getByText("可能卡住");
      if (inHand) await row.waitFor({ timeout: 5_000 });
      assert.equal(await page.getByRole("list", { name: "停住的" }).count(), 0);
      assert.equal(await stuck.count(), 0, "said of it a second time");
      // Heard as it is seen: in the side it works, and waits for you.
      const side = page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ });
      assert.equal(await side.textContent(), "开发甲在做，等你");
      // Answered, and it goes on in circles: it is back where it was.
      await push(page, "resource:decisions", decisions([]));
      await page.getByRole("list", { name: "停住的" }).getByText(circles.words).waitFor({ timeout: 3_000 });
      if (inHand) await row.getByText("可能卡住").waitFor({ timeout: 3_000 });
      else assert.equal(await page.getByRole("region", { name: "正在做" }).count(), 0);
    }
  });

  await t.test("alone it is no all clear either; an agent on no Task is said among those that stand; one press leads to it", async t => {
    const { page } = await open(t, dist, { chat: running(), clock: at(5), resources: { ...resources, "resource:team": members(undefined, { troubles: [circles] }) } });
    await toToday(page);
    await page.getByText("1 个可能卡住", { exact: true }).waitFor({ timeout: 5_000 });
    await page.getByRole("list", { name: "停住的" }).getByText("开发乙").first().waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("region", { name: "正在做" }).getByRole("listitem").filter({ hasText: "开发乙" }).count(), 0);
    await page.getByRole("list", { name: "停住的" }).getByRole("button", { name: "去看" }).click();
    await page.getByRole("heading", { name: "开发乙" }).waitFor({ timeout: 5_000 });
  });

  await t.test("where nobody here may stop it there is no such button, and with no connection no such row", async t => {
    const { page } = await open(t, dist, { chat: running(), recovery: { gate: null, hold: null, mayInterrupt: false }, resources: { ...resources, "resource:team": members([circles]) } });
    await toToday(page);
    const row = page.getByRole("list", { name: "停住的" }).getByRole("listitem");
    await row.getByRole("button", { name: "去看" }).waitFor({ timeout: 5_000 });
    assert.equal(await row.getByRole("button", { name: "停下这一轮" }).count(), 0);
    await push(page, "link", { state: "offline", since: at(0), heardAt: at(0), error: { code: "UNREACHABLE", message: "连不上服务。" } });
    await row.waitFor({ state: "detached", timeout: 3_000 });
    assert.equal(await page.getByText("可能卡住").count(), 0);
  });

  await t.test("in a narrow window the row folds, and nothing of it is cut off", async t => {
    const { page } = await open(t, dist, { chat: running(), resources: { ...resources, "resource:team": members([circles]) } });
    await toToday(page);
    await page.setViewportSize({ width: 620, height: 800 });
    const row = page.getByRole("list", { name: "停住的" }).getByRole("listitem");
    await row.waitFor({ timeout: 5_000 });
    assert.equal(await row.evaluate((item: Element) => { const edge = item.getBoundingClientRect(); return [...item.querySelectorAll("p,button,[role=meter]")].filter(part => { const at = part.getBoundingClientRect(); return at.right > edge.right + 0.5 || at.width < 20; }).length; }), 0);
  });
});

test("the desktop pages: an agent the service tries again says 正在接上, and when only on the way over it", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const waiting = read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId], retryAt: at(20) }] });
  const { page } = await open(t, dist, { chat: rested(), resources: { "resource:team": waiting }, clock: at(5) });
  const head = page.getByRole("main").getByRole("button", { name: "正在接上" });
  await head.waitFor({ timeout: 5_000 });
  assert.equal((await row(page).innerText()).replace(/\s+/g, " ").trim(), "开发甲 正在接上");
  assert.deepEqual([await head.getAttribute("title"), await row(page).getAttribute("title")], ["16:20 再试", "16:20 再试"]);
  assert.equal(await page.getByRole("main").getByText(/再试/).count(), 0, "not written where it is not pointed at");
  // The time comes and nothing is heard: it is not said any more.
  await pass(page, 16 * 60_000);
  await page.getByTitle("16:20 再试").first().waitFor({ state: "detached", timeout: 3_000 });
  assert.equal(await page.getByTitle("16:20 再试").count(), 0);
  assert.equal(await head.count(), 1);
});
