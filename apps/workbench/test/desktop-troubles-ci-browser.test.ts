// The desktop client's pages when the engine works wrongly in a Session, looked at in a real browser: what is said, where, and what can be done
// about it. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, sessionKey, at, read, step, words, turn, chatOf, open, pages, push, pass } from "./desktop-pages-harness";

const circles = { kind: "compacting_in_circles", since: at(1), times: 6, percent: 91, words: "在原地打转：记忆压缩了 6 次，每次压完还占 91%，读几样就又满了。" };
const unknown = { kind: "model_unknown", since: at(1), model: "example-model", words: "引擎认不出现在用的型号，按默认设置在跑，可能变慢或出错。" };
const team = (troubles?: unknown[], state = "working") => read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state, sessionIds: [sessionId], ...troubles ? { troubles } : {} }] });
const running = (n = 1) => chatOf([words("q", "登录页在手机上按钮超出屏幕了，修一下。", `t${n}`), step(1, `t${n}`)], [turn({ id: `t${n}`, state: "running", completedAt: null })], { session: "working" });
const rested = () => chatOf([words("q", "登录页在手机上按钮超出屏幕了，修一下。"), step(1)], [turn()]);
const row = (page: any) => page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ });
const line = (page: any, trouble: { words: string }) => page.getByRole("main").getByText(trouble.words, { exact: true });
const amber = (page: any, of: any) => of.evaluate((element: Element) => getComputedStyle(element).color === getComputedStyle(document.querySelector(".text-warning")!).color);

test("the desktop pages: an agent that goes in circles says so at its head and in the side", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("why it may be stuck, how full its memory is, and one stop with two buttons", async t => {
    const { page, sent } = await open(t, dist, { chat: running(), resources: { "resource:team": team([circles]) }, clock: at(5) });
    await line(page, circles).waitFor({ timeout: 5_000 });
    assert.equal((await row(page).innerText()).replace(/\s+/g, " ").trim(), "开发甲 可能卡住");
    assert.equal(await amber(page, row(page).getByText("可能卡住")), true);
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

  await t.test("where nobody here may stop it, it is said and no button is there", async t => {
    const { page } = await open(t, dist, { chat: running(), recovery: { gate: null, hold: null, mayInterrupt: false }, resources: { "resource:team": team([circles]) } });
    await line(page, circles).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "停下", exact: true }).count(), 0);
  });

  await t.test("a model the engine does not know is one line at the head, and nothing else is different", async t => {
    const { page } = await open(t, dist, { chat: running(), resources: { "resource:team": team([unknown]) } });
    await line(page, unknown).waitFor({ timeout: 5_000 });
    assert.equal((await row(page).innerText()).replace(/\s+/g, " ").trim(), "开发甲 运行中");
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
    assert.equal((await row(page).innerText()).replace(/\s+/g, " ").trim(), "开发甲 运行中");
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
