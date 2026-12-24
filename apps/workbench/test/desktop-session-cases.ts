// The desktop client's sessions of one's own, clicked in a real browser: the entries the service's answer brings, and the way in and back. See
// desktop-pages-harness.ts.
// Run as part of desktop-chat-ci-browser.test.ts, which imports it: the desktop client keeps one long file to each group of CI.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push } from "./desktop-pages-harness";

const chat = () => chatOf([words("q", "看一下")], [turn()]);
const options = (allowed: boolean) => read({ allowed, reason: allowed ? null : "只有项目所有者能开。", repositories: [], models: [], terminal: false });
const session = (n: number, title: string, more: Record<string, unknown> = {}) => ({ projectId: uuid(1), id: uuid(600 + n), seatId: uuid(700 + n), sessionId: uuid(800 + n), sessionKey: `owned:${uuid(800 + n)}`,
  title, mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null,
  firstMessage: null, activity: "idle", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: "2025-12-31T02:00:00Z", version: 1, ...more });
const sessions = read([session(1, "导出退款记录", { waitingYou: true }), session(2, "登录页修一下", { activity: "working" }), session(3, "还在建的", { state: "preparing" }),
  session(4, "没建成的", { state: "failed" }), session(5, "核对口径"), session(6, "先放下的", { state: "kept" }), session(7, "结束了的", { state: "ended" })]);

test("the desktop pages: sessions of one's own", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("where the service does not have them, or not for this identity, there is no entry at all", async t => {
    for (const resources of [{}, { "resource:ownOptions": options(false) }, { "resource:ownOptions": { data: null, readAt: null, freshness: "failed", error: { code: "HTTP_404", message: "这个服务还没有这个功能。" } } }]) {
      const { page } = await open(t, dist, { chat: chat(), resources });
      await page.keyboard.press("Meta+n");
      assert.equal(await page.getByRole("button", { name: /新会话|开一个会话/ }).count(), 0);
      assert.equal(await page.getByText("我的会话").count(), 0);
      assert.equal(await page.getByRole("heading", { name: "新会话" }).count(), 0);
      assert.ok(!(await page.evaluate(() => (window as any).subscribed)).includes("resource:ownSessions"), "their list is not read where there are none");
    }
  });

  await t.test("a new one and each that is going are gone into from the side and left again", async t => {
    const { page } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { "resource:ownOptions": options(true), "resource:ownSessions": sessions } });
    const mine = page.getByRole("navigation", { name: "我的会话" });
    assert.deepEqual(await mine.getByRole("button").allInnerTexts().then((list: string[]) => list.map(item => item.replace(/\s+/g, " ").trim())),
      ["导出退款记录 等你", "登录页修一下 运行中", "还在建的 正在准备", "没建成的 没建成", "核对口径 昨天"]);
    await page.getByRole("button", { name: /^新会话/ }).click();
    await page.getByRole("heading", { name: "新会话" }).waitFor({ timeout: 5_000 });
    await mine.getByRole("button", { name: /登录页修一下/ }).click();
    await page.getByRole("heading", { name: "登录页修一下" }).waitFor({ timeout: 5_000 });
    assert.equal(await mine.getByRole("button", { name: /登录页修一下/ }).getAttribute("aria-current"), "page");
    await page.getByRole("region", { name: "现场" }).waitFor({ state: "attached", timeout: 5_000 });
    // From one to another, back still goes to where the first was opened from.
    await mine.getByRole("button", { name: /核对口径/ }).click();
    await page.getByRole("button", { name: "回到新会话" }).click();
    await page.getByRole("heading", { name: "新会话" }).waitFor({ timeout: 5_000 });
    await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
    await page.getByRole("textbox", { name: "给开发甲发消息" }).waitFor({ timeout: 5_000 });
    await page.keyboard.press("Meta+n");
    await page.getByRole("heading", { name: "新会话" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "开一个会话" }).click();
  });

  await t.test("with no connection, what was allowed is still there to be read", async t => {
    const { page } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { "resource:ownOptions": { ...options(true), freshness: "saved" }, "resource:ownSessions": { ...sessions, freshness: "saved" } } });
    await push(page, "link", { state: "offline", since: at(0), heardAt: at(0), error: { code: "UNREACHABLE", message: "连不上服务。" } });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下 离线/ }).click();
    await page.getByRole("heading", { name: "登录页修一下" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: /^新会话/ }).count(), 1);
  });

  await t.test("when they are taken away, the pages of them go too", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": sessions } });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /核对口径/ }).click();
    await page.getByRole("heading", { name: "核对口径" }).waitFor({ timeout: 5_000 });
    await push(page, "resource:ownOptions", options(false));
    await page.getByText("我的会话").waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await page.getByRole("heading", { name: "核对口径" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: /新会话/ }).count(), 0);
  });
});
