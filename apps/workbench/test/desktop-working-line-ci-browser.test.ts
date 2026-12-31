// The one line at the bottom of a conversation of the desktop client while it is busy, in a real browser. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push } from "./desktop-pages-harness";

const tool = (id: string, preview: string, more: Record<string, unknown> = {}) => ({ id, turnId: "t1", nativeItemId: id, kind: "tool", nativeKind: "commandExecution", name: "Command",
  summary: "Command", preview, state: "running", exitCode: null, durationMs: null, detailAvailable: false, occurredAt: at(1), origin: null, ...more });
const done = { state: "completed", exitCode: 0, durationMs: 1000 };
const thought = (id: string, more: Record<string, unknown> = {}) => ({ id, turnId: "t1", nativeItemId: id, kind: "reasoning", readable: false, body: "", source: "none", unavailableReason: "x",
  truncated: false, state: "running", occurredAt: at(1), origin: null, ...more });
const answer = (body: string, state: string) => ({ ...words("a", body), role: "assistant", state, occurredAt: at(2), author: { kind: "session", id: "s", label: "开发甲" } });
const asked = words("q", "跑一下测试");
const busy = (...entries: unknown[]) => chatOf([asked, ...entries], [turn({ state: "running", completedAt: null })], { session: "working" });

test("the desktop pages: busy, one line at the bottom keeps saying so", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("a thought nobody may read, a command, an answer, a change: always one line, and it is never made again", async t => {
    const { page } = await open(t, dist, { chat: busy(thought("r1")) });
    const talk = page.getByRole("region", { name: "对话" }), strip = page.locator("[data-dock]"), dot = strip.locator(".buddy"), line = strip.getByRole("status");
    const says = async (pattern: RegExp) => {
      await line.filter({ hasText: pattern }).waitFor({ timeout: 3_000 });
      assert.equal(await dot.count(), 1, `${pattern}: one line that moves`);
    };
    await says(/正在想/);
    await dot.evaluate((element: any) => { element.kept = true; });
    const next = async (pattern: RegExp, chat: unknown) => {
      await push(page, "chat", { kind: "snapshot", snapshot: read(chat) });
      await says(pattern);
      assert.equal(await dot.evaluate((element: any) => element.kept), true, `${pattern}: the same one, so nothing jumps`);
    };
    await next(/正在运行\s*npm test/, busy(thought("r1", { state: "completed" }), tool("c", "npm test")));
    // A thought that begins while the command runs does not hide it.
    await next(/正在运行\s*npm test/, busy(tool("c", "npm test"), thought("r2")));
    await next(/正在回答/, busy(tool("c", "npm test", done), answer("测试过了", "running")));
    // The words it thinks in are not written on the strip (board 145).
    await next(/正在想/, busy(tool("c", "npm test", done), thought("r3", { readable: true, body: "先看日志" })));
    assert.equal(await strip.getByText("先看日志").count(), 0);
    await next(/正在改\s*cat\.css/, busy(tool("p", "apply_patch <<'EOF' *** Begin Patch *** Update File: web/cat.css @@ -a +b *** End Patch EOF")));
    // The fold above it says the same kind of thing, and draws no line of its own.
    await talk.getByRole("button", { name: /改了 1 个文件/ }).waitFor({ timeout: 3_000 });
    await next(/正在想/, busy(tool("c", "npm test", done)));
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([asked, tool("c", "npm test", done), answer("好了", "completed")], [turn()])) });
    await says(/做完了/);
    assert.equal(await dot.evaluate((element: any) => element.kept), true);
  });

  await t.test("with no connection: nothing is said to be going on", async t => {
    const { page } = await open(t, dist, { chat: busy(tool("c", "npm test")) });
    const dot = page.locator("[data-dock] .buddy");
    await dot.waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "offline", since: at(1) });
    await page.locator("[data-dock]").getByText("连不上服务", { exact: true }).waitFor({ timeout: 3_000 });
    assert.equal(await page.locator("[data-dock]").getByText(/正在/).count(), 0);
    assert.equal(await dot.getAttribute("data-mood"), "rest");
  });

  await t.test("one of one's own still being made has the same line", async t => {
    const made = { projectId: uuid(1), id: uuid(601), seatId: uuid(701), sessionId: uuid(801), sessionKey: `owned:${uuid(801)}`, title: "还在建的", mode: "branch_new",
      repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "preparing", problem: null,
      firstMessage: { messageId: uuid(900), text: "把登录页的提示改清楚" }, activity: "idle", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: at(0), version: 1 };
    const { page } = await open(t, dist, { chat: chatOf([asked], [turn()]), resources: {
      "resource:ownOptions": read({ allowed: true, reason: null, repositories: [], models: [], terminal: false }), "resource:ownSessions": read([made]) } });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /还在建的/ }).click();
    const line = page.locator("[data-doing]").filter({ hasText: "正在准备" });
    await line.waitFor({ timeout: 5_000 });
    assert.equal(await line.locator(".buddy").count(), 1);
  });
});
