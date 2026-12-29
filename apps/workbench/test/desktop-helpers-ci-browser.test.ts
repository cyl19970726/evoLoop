// A session of one's own whose Turn is over while a helper it opened still works, in a real browser: it is not said to be done, and can be stopped.
// See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, at, gate, read, words, turn, chatOf, open, pages, push, pass, stood, toToday } from "./desktop-pages-harness";
import { enter, options, session } from "./desktop-session-fixtures";

const title = "整理花名册", other = session(5, "核对口径");
const mine = (more: Record<string, unknown> = {}) => session(8, title, { repliedAt: at(2), ...more }) as any;
const helped = (more: Record<string, unknown> = {}) => mine({ helpersAtWork: true, ...more });
const lists = (...all: unknown[]) => read([other, ...all]);
const answer = { ...words("a", "分给两个帮手了"), role: "assistant", occurredAt: at(2) };
const over = () => chatOf([words("q", "分给帮手做"), answer], [turn()]);
const busy = () => chatOf([words("q", "分给帮手做")], [turn({ state: "running", completedAt: null })], { session: "working" });
const given = (item: any, chat: unknown, more: Record<string, unknown> = {}) => ({ chat, clock: "2026-01-01T09:00:00Z", ...more,
  resources: { "resource:ownOptions": options(true), "resource:ownSessions": lists(item), [`resource:recovery:${item.sessionId}`]: read({ gate: null, hold: null, halted: false }) } });
const row = (page: any, name: RegExp) => page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name });
const line = (page: any) => page.locator("[data-doing]");
const shot = async (page: any, name: string) => { if (process.env.EVOLOOP_SCENE_SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.EVOLOOP_SCENE_SHOTS}/${name}.png` }); } };

test("the desktop pages: its helpers are still at work after its Turn", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("the side says it works, the foot of the chat that its helpers do; it is stopped from the box, and done is said after them", async t => {
    const { page, sent } = await open(t, dist, given(helped(), over()));
    await row(page, /整理花名册 运行中/).waitFor({ timeout: 5_000 });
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
    await stop.click();
    await form.getByRole("button", { name: "正在停" }).waitFor({ timeout: 5_000 });
    const [asked] = await sent("own.stopHelpers");
    assert.equal(asked.id, mine().id);
    assert.equal((await sent("turn.stop")).length, 0, "no Turn is looked for");
    // One that takes its time: that is said, and it can be pressed again.
    await pass(page, 3_100);
    await form.getByText("还没停下来").waitFor({ timeout: 5_000 });
    await stop.click();
    assert.equal((await sent("own.stopHelpers")).length, 2);
    await push(page, "resource:ownSessions", lists(mine()));
    await line(page).filter({ hasText: "做完了" }).waitFor({ timeout: 5_000 });
    assert.equal(await form.getByRole("button", { name: /停下|正在停/ }).count(), 0);
    await row(page, /整理花名册 昨天/).waitFor({ timeout: 5_000 });
  });

  await t.test("why they could not be stopped is said by the box; a Turn that begins has a 停下 of its own", async t => {
    const { page, sent } = await open(t, dist, given(helped(), over()));
    await page.evaluate(() => { (window as any).fails = { "own.stopHelpers": { code: "FORBIDDEN", message: "你不能停它。" } }; });
    await enter(page, title);
    const form = page.locator("form"), stop = form.getByRole("button", { name: "停下", exact: true });
    await stop.click();
    await form.getByRole("alert").filter({ hasText: "你不能停它。" }).waitFor({ timeout: 5_000 });
    await push(page, "chat", { kind: "snapshot", snapshot: read(busy()) });
    await line(page).filter({ hasText: "正在处理" }).waitFor({ timeout: 5_000 });
    assert.equal(await form.getByRole("alert").count(), 0);
    await stop.click();
    await form.getByRole("button", { name: "正在停" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("turn.stop")).length, 1);
  });

  await t.test("its Turn ends before its helpers do: at no moment is it said to be done; stopped, it goes on being stopped until they are", async t => {
    const working = helped({ activity: "working" }), { page, sent } = await open(t, dist, given(working, busy()));
    await enter(page, title);
    await line(page).filter({ hasText: "正在处理" }).waitFor({ timeout: 5_000 });
    // Everything the line and the side ever say from here on.
    await page.evaluate(() => {
      const said = (window as any).said = new Set<string>();
      setInterval(() => { for (const each of document.querySelectorAll("[data-doing], nav[aria-label='我的会话']")) said.add((each as HTMLElement).innerText.replace(/\s+/g, " ")); }, 10);
    });
    const form = page.locator("form");
    await form.getByRole("button", { name: "停下", exact: true }).click();
    await form.getByRole("button", { name: "正在停" }).waitFor({ timeout: 5_000 });
    // The conversation hears of the end first, the list a moment later.
    const halted = chatOf([words("q", "分给帮手做")], [turn({ state: "interrupted", failure: { category: "interrupted", summary: "stopped", message: null } })], { session: "blocked" });
    const recovery = read({ gate: { ...gate("blocked"), causeState: "interrupted", failureCategory: null, updatedAt: at(3) }, hold: null, onWords: true, halted: true });
    await push(page, `resource:recovery:${working.sessionId}`, recovery);
    await push(page, "chat", { kind: "snapshot", snapshot: read(halted) });
    await page.getByRole("region", { name: "这一轮停了" }).waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", lists(helped({ activity: "blocked" })));
    // Read by the side only from now on, and the stand-in gives a new reader what the page was opened with.
    await push(page, `resource:recovery:${working.sessionId}`, recovery);
    await row(page, /整理花名册 运行中/).waitFor({ timeout: 5_000 });
    assert.equal(await form.getByRole("button", { name: "正在停" }).count(), 1);
    assert.equal(await page.locator(".buddy").count(), 1, "one 环环, on the card");
    assert.equal((await sent("own.stopHelpers")).length, 0, "stopping the Turn stops them too");
    await push(page, "resource:ownSessions", lists(mine({ activity: "blocked" })));
    await form.getByRole("button", { name: "正在停" }).waitFor({ state: "detached", timeout: 5_000 });
    const said = await page.evaluate(() => [...(window as any).said].join("|"));
    assert.doesNotMatch(said, /做完了|回完了/);
  });

  await t.test("not looked at: 运行中 while they work, 回完了 once they are done", async t => {
    const seen = JSON.stringify({ keptOpen: false, seen: { [mine().id]: at(1), [other.id]: at(1) } });
    const { page } = await open(t, dist, given(helped(), over(), { places: { side: seen } }));
    await row(page, /整理花名册 运行中/).waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", lists(mine()));
    await row(page, /整理花名册 回完了/).waitFor({ timeout: 5_000 });
  });

  await t.test("today lists it with what is being done, as the side words it", async t => {
    const { page } = await open(t, dist, given(helped(), over()));
    await toToday(page);
    const doing = page.getByRole("region", { name: "正在做" });
    await doing.getByText(title).waitFor({ timeout: 5_000 });
    assert.match((await doing.innerText()).replace(/\s+/g, " "), /整理花名册 你的会话 · 运行中/);
    await push(page, "resource:ownSessions", lists(mine()));
    await doing.getByText(title).waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("what it changed is not taken back while they write; asked for before, it opens once they are done", async t => {
    const changes = (undo: unknown) => ({ range: "uncommitted", base: null, branch: "fix/x", files: [{ path: "roster.md", change: "update", added: 1, removed: 1, patch: "@@ -1 +1 @@\n-a\n+b\n", patchTruncated: false }], truncated: false, asOf: at(2), tree: "tree-1", unavailable: null, undo });
    const { page, sent } = await open(t, dist, given(helped(), over(), { sceneReads: { changes: changes({ available: false, reason: "它开的帮手还在干" }) } }));
    await enter(page, title);
    const box = page.getByRole("group", { name: "撤销本轮前" });
    await page.getByRole("button", { name: "撤销本轮" }).click();
    await page.getByRole("status").filter({ hasText: "它开的帮手还在干" }).waitFor({ timeout: 5_000 });
    assert.equal(await box.count(), 0);
    await shot(page, "helpers-no-undo");
    const reads = async () => (await sent("scene.read")).filter(item => item.read.name === "changes").length, before = await reads();
    // The directory is not looked at over and over meanwhile: the list says when they are done.
    await pass(page, 25_000);
    assert.equal(await reads(), before);
    await page.evaluate((next: unknown) => { (window as any).sceneReads.changes = next; }, changes({ available: true, turnId: "t1", files: 1, paths: ["roster.md"], kept: [] }));
    await push(page, "resource:ownSessions", lists(mine()));
    await box.getByText("roster.md").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("它开的帮手还在干").count(), 0);
    assert.equal((await sent("scene.undo")).length, 0, "only the press in the box takes anything back");
  });
});
