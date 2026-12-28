// The desktop client's sessions of one's own, clicked in a real browser: the entries the service's answer brings, and the way in and back. See
// desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ownSessionPullRequestText } from "@evoloop/contracts/own-sessions";
import { modulePath, skip, uuid, sessionId, at, read, words, turn, step, chatOf, open, pages, push, stood, failedChat, stopped, request, decided, toToday, pass, gate } from "./desktop-pages-harness";
import { rowsAt } from "./helpers/text-rows";
import { itsPlans, plan } from "./desktop-team-plans";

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

  await t.test("what was taken back is said at the foot of the conversation, until it is put back", async t => {
    const taken = (files: number | null) => ({ range: "uncommitted", base: null, branch: "fix/x", files: [], truncated: false, asOf: at(2), tree: "tree-2", unavailable: null,
      undo: { available: false, reason: files === null ? "这一轮没有改文件" : "这一轮已经撤销了。", restore: files === null ? null : { undoId: uuid(900), at: at(2), files } } });
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": sessions }, sceneReads: { changes: taken(2) } });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /核对口径/ }).click();
    const foot = page.locator("form").getByRole("status").filter({ hasText: "已撤销 2 个文件" });
    await foot.waitFor({ timeout: 5_000 });
    // Put back, by whichever way: the service says the changes moved, and the line goes.
    await page.evaluate((next: unknown) => { (window as any).sceneReads.changes = next; }, taken(null));
    await push(page, "scene", { what: ["changes"] });
    await foot.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("it is said as well over one put aside, and a reading of it that fails is asked again", async t => {
    const taken = { range: "uncommitted", base: null, branch: "fix/x", files: [], truncated: false, asOf: at(2), tree: "tree-2", unavailable: null,
      undo: { available: false, reason: "这一轮已经撤销了。", restore: { undoId: uuid(900), at: at(2), files: 3 } } };
    const { page } = await open(t, dist, { chat: chat(), clock: at(10), resources: { "resource:ownOptions": options(true), "resource:ownSessions": sessions }, sceneReads: { changes: taken } });
    await page.evaluate(() => { (window as any).fails = { "scene.read": { code: "UNREACHABLE", message: "没读到。" } }; });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /核对口径/ }).click();
    const line = page.getByRole("status").filter({ hasText: "已撤销 3 个文件" });
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "scene.read"), undefined, { timeout: 5_000 });
    await page.evaluate(() => { (window as any).fails = null; });
    await page.clock.runFor(11_000);
    await line.first().waitFor({ timeout: 5_000 });
    // Put aside: there is no box, and the conversation still ends on what was taken back.
    await push(page, "resource:ownSessions", { ...sessions, data: (sessions.data as any[]).map(item => item.title === "核对口径" ? { ...item, state: "kept", version: 2 } : item) });
    await page.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 5_000 });
    await page.getByRole("status").filter({ hasText: "先留着" }).locator("..").getByRole("status").filter({ hasText: "已撤销 3 个文件" }).waitFor({ timeout: 5_000 });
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

  const own = { "resource:ownOptions": options(true), "resource:ownSessions": sessions };
  const enter = async (page: any, title: string) => {
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: new RegExp(title) }).click();
    await page.getByRole("heading", { name: title }).waitFor({ timeout: 5_000 });
  };
  /** What was written down on this machine about each session, said when it is asked for. */
  const remembered = (page: any, kept: unknown) => page.evaluate((text: string) => {
    const bridge = (window as any).evoloop, request = bridge.request;
    bridge.request = async (name: string, input: unknown) => { const reply = await request(name, input); return name === "place.read" ? { ok: true, value: { text } } : reply; };
  }, JSON.stringify(kept));
  const pointed = { kind: "file", label: "LoginPage.tsx，第 18–20 行", where: ["src/LoginPage.tsx", "第 18–20 行"], quote: "setError('登录失败')" };
  const block = "【指着·文件】LoginPage.tsx，第 18–20 行\n位置：src/LoginPage.tsx\n位置：第 18–20 行\n> setError('登录失败')\n【指着的到此】\n";

  await t.test("the conversation is on the left, said to from its box, and the right half is left as it was", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", `${block}写清原因`)], [turn()]), resources: own });
    await remembered(page, { open: false, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const box = page.getByRole("textbox", { name: "给它发消息" });
    assert.equal(await box.getAttribute("placeholder"), "继续说");
    await page.getByText("示例模型", { exact: true }).waitFor({ timeout: 5_000 });
    // What was pointed at is a small card above the words, not the lines it is written in.
    const card = page.locator("details").filter({ hasText: "LoginPage.tsx，第 18–20 行" });
    assert.equal(await page.getByText("【指着").count(), 0);
    await card.locator("summary").click();
    await card.getByText("src/LoginPage.tsx").waitFor({ timeout: 5_000 });
    // Closed last time: closed now, and opening it is written down.
    assert.equal(await page.getByRole("region", { name: "现场" }).count(), 0);
    await page.getByRole("button", { name: "打开右边" }).click();
    await page.getByRole("region", { name: "现场" }).waitFor({ timeout: 5_000 });
    const written = (await sent("place.write")).at(-1);
    assert.deepEqual([written.page, written.id, JSON.parse(written.text).open], ["session", uuid(605), true]);
    await box.fill("再看一眼");
    await box.press("Enter");
    assert.deepEqual((await sent("chat.send")).map(said => [said.target, said.content]), [[{ seatId: uuid(705) }, "再看一眼"]]);
  });

  await t.test("the files tab keeps 提交并创建 PR once it was pressed, though nothing is left to commit and nothing is yet said of it", async t => {
    const work = session(5, "核对口径", { changes: { files: 3, added: 24, removed: 9 } });
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { ...own, "resource:ownSessions": read([work]) } });
    await remembered(page, { open: true, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const panel = page.getByRole("region", { name: "现场" }), button = panel.getByRole("button", { name: "提交并创建 PR" });
    await button.waitFor({ timeout: 5_000 });
    await stood(page);
    await button.click();
    await panel.getByRole("button", { name: "已经让它去做" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.pullRequest")).length, 1);
    await push(page, "resource:ownSessions", read([{ ...work, changes: { files: 0, added: 0, removed: 0 }, version: 2 }]));
    await pass(page, 31_000);
    await button.waitFor({ timeout: 5_000 });
  });

  await t.test("a pull request that was not made is asked for again from the line at the top, and the changes tab says the same", async t => {
    const failed = session(5, "核对口径", { changes: { files: 3, added: 24, removed: 9 }, problem: "没建成 PR：推送被拒绝。" });
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { ...own, "resource:ownSessions": read([failed]) } });
    await remembered(page, { open: true, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const panel = page.getByRole("region", { name: "现场" }), line = page.getByRole("status").filter({ hasText: "推送被拒绝" }).locator("..");
    await panel.getByRole("button", { name: "再试" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "去结束" }).count(), 0, "nothing was being ended");
    await stood(page);
    await line.getByRole("button", { name: "再试" }).click();
    await line.getByRole("button", { name: "已经让它去做" }).waitFor({ timeout: 5_000 });
    await panel.getByRole("button", { name: "已经让它去做" }).waitFor({ timeout: 5_000 });
    assert.ok(await line.getByRole("button", { name: "已经让它去做" }).isDisabled());
    assert.deepEqual((await sent("own.pullRequest")).map((asked: any) => asked.id), [uuid(605)]);
    assert.equal(await page.getByRole("dialog").count(), 0);
    // Not made again, as the Session stands now: it can be asked once more.
    await push(page, "resource:ownSessions", read([{ ...failed, problem: "没建成 PR：又被拒绝了。", version: 2 }]));
    await page.getByRole("status").filter({ hasText: "又被拒绝了" }).locator("..").getByRole("button", { name: "再试" }).waitFor({ timeout: 5_000 });
  });

  await t.test("a pull request that is there and was not brought up to date is tried again the same way", async t => {
    const failed = session(5, "核对口径", { pullRequest: { number: 7, url: "https://github.com/example/app/pull/7", state: "open" }, problem: "PR 没更新成：推送没成功，GitHub 上还是旧的一版。" });
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { ...own, "resource:ownSessions": read([failed]) } });
    await remembered(page, { open: false, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const line = page.getByRole("status").filter({ hasText: "PR 没更新成" }).locator("..");
    await line.getByRole("button", { name: "再试" }).click();
    await line.getByRole("button", { name: "已经让它去做" }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("own.pullRequest")).map((asked: any) => asked.id), [uuid(605)]);
    assert.equal(await page.getByRole("dialog").count(), 0, "nothing is being ended");
    // Pushed, and the pull request not found: tried again too, and not the button that ends the Session.
    for (const [index, problem] of ["推上去了，但 PR 可能已经关了或者合了。", "推上去了，但查不到 PR，服务那台电脑没登录 GitHub，或者现在连不上。"].entries()) {
      await push(page, "resource:ownSessions", read([{ ...failed, problem, version: 2 + index }]));
      await page.getByRole("status").filter({ hasText: problem }).locator("..").getByRole("button", { name: "再试" }).waitFor({ timeout: 5_000 });
      assert.equal(await page.getByRole("button", { name: "去结束" }).count(), 0, problem);
    }
    // Another trouble is looked at again, as before.
    await push(page, "resource:ownSessions", read([{ ...failed, problem: "结束前工作目录又变了。", version: 4 }]));
    await page.getByRole("status").filter({ hasText: "又变了" }).locator("..").getByRole("button", { name: "去结束" }).waitFor({ timeout: 5_000 });
  });

  await t.test("where the Session is not open, a pull request that was not made is only said", async t => {
    const failed = session(5, "核对口径", { problem: "没建成 PR：推送被拒绝。" });
    const { page } = await open(t, dist, { chat: chat(), resources: { ...own, "resource:ownSessions": read([failed]) } });
    await remembered(page, { open: false, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const again = page.getByRole("button", { name: /再试|去结束/ });
    await again.waitFor({ timeout: 5_000 });
    for (const state of ["kept", "ending", "ended"]) {
      await push(page, "resource:ownSessions", read([{ ...failed, state }]));
      await again.waitFor({ state: "detached", timeout: 5_000 });
      await page.getByRole("status").filter({ hasText: "推送被拒绝" }).waitFor({ timeout: 5_000 });
      await push(page, "resource:ownSessions", read([failed]));
      await again.waitFor({ timeout: 5_000 });
    }
  });

  await t.test("one that only talks has no changes to open: the files of a step are only names", async t => {
    const edit = { ...step(1), name: "Edit", summary: "Changed", preview: "改了一个文件", detailAvailable: false, changeTotals: { files: 1, added: 1, removed: 0 }, files: [{ path: "notes.md", kind: "add", added: 1, removed: 0 }] };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "记一下"), edit], [turn()]), resources: { ...own, "resource:ownSessions": read([session(5, "核对口径", { mode: "talk", branch: null })]) } });
    await enter(page, "核对口径");
    await page.getByRole("button", { name: /改了 1 个文件/ }).click();
    await page.getByRole("button", { name: /改了一个文件/ }).click();
    await page.getByText("notes.md", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("listitem").getByRole("button").filter({ hasText: "notes.md" }).count(), 0);
  });

  await t.test("a place pointed at is shown above the box and goes with the next words", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: own });
    await remembered(page, { open: true, wide: false, tab: "files", pointed });
    await enter(page, "核对口径");
    const chip = page.getByRole("group", { name: "带着选中的一处" });
    await chip.filter({ hasText: pointed.label }).waitFor({ timeout: 5_000 });
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await box.fill("写清原因");
    await box.press("Enter");
    await chip.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map(said => said.content), [`${block}写清原因`]);
    assert.equal(JSON.parse((await sent("place.write")).at(-1).text).pointed, null);
  });

  await t.test("a session held by a stop is let go from its page, only where that would do something", async t => {
    const held = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: own });
    await enter(held.page, "核对口径");
    await held.page.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 5_000 });
    await stood(held.page);
    await held.page.getByRole("button", { name: "接着做", exact: true }).click();
    await held.page.waitForFunction(() => (window as any).sent.some(([name, input]: [string, any]) => name === "command.run" && JSON.stringify(input).includes("runtime.session.recovery.resume")), undefined, { timeout: 5_000 });
    const stuck = await open(t, dist, { chat: failedChat(), recovery: stopped(false), resources: own });
    await enter(stuck.page, "核对口径");
    await stuck.page.getByRole("region", { name: "这一轮停了" }).getByRole("heading", { name: "连不上模型" }).waitFor({ timeout: 5_000 });
    assert.equal(await stuck.page.getByRole("button", { name: "接着做", exact: true }).count(), 0);
  });

  await t.test("one still being made, or never made, says so and has no box", async t => {
    const first = read([session(3, "还在建的", { state: "preparing", firstMessage: { messageId: uuid(900), text: "把登录页的提示改清楚" } }), session(4, "没建成的", { state: "failed", problem: "工作区没能建出来" })]);
    const { page } = await open(t, dist, { chat: chat(), resources: { ...own, "resource:ownSessions": first } });
    await enter(page, "还在建的");
    await page.getByText("把登录页的提示改清楚").waitFor({ timeout: 5_000 });
    await page.getByRole("status").filter({ hasText: "正在准备" }).last().waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("textbox").count(), 0);
    await enter(page, "没建成的");
    await page.getByText("没建成：工作区没能建出来").waitFor({ timeout: 5_000 });
  });

  await t.test("what it asks stands on today, and leads to its page", async t => {
    const asked = { ...request(["放左边", "放右边"]), sessionId: uuid(805) };
    const { page } = await open(t, dist, { chat: chat(), resources: { ...own, "resource:decisions": decided([asked]) } });
    await toToday(page);
    await page.getByRole("button", { name: "去聊天" }).click();
    await page.getByRole("heading", { name: "核对口径" }).waitFor({ timeout: 5_000 });
    await page.getByText("搜索框放哪里").first().waitFor({ timeout: 5_000 });
  });

  // What is read on the right has to be inside the window, however narrow that is.
  const notes = "docs/notes.md", stepLine = "第一步：先停掉定时任务，再换版本。";
  const noted = { changes: { range: "uncommitted", base: "main", branch: "fix/x", files: [{ path: notes, change: "update", added: 1, removed: 0, patch: "@@ -0,0 +1,1 @@\n+x\n", patchTruncated: false }],
    truncated: false, asOf: at(2), tree: "t", unavailable: null, undo: { available: false, reason: "" } },
    tree: { items: [{ name: "docs", kind: "directory", change: null }], truncated: false }, file: { kind: "text", path: notes, byteSize: 90, text: `# 装法说明\n\n${stepLine}\n`, truncated: false } };
  const reading = async (t: any, width: number) => {
    const { page } = await open(t, dist, { chat: chat(), resources: own, sceneReads: noted });
    await enter(page, "核对口径");
    await page.setViewportSize({ width, height: 700 });
    const side = page.getByRole("region", { name: "现场" });
    await side.getByRole("tab", { name: "文件" }).click();
    const body = side.getByRole("region", { name: notes });
    await body.getByText(stepLine).waitFor({ timeout: 5_000 });
    await stood(page);
    return { page, side, body, list: side.getByRole("navigation", { name: "文件" }), back: side.getByRole("button", { name: "目录" }) };
  };
  const inside = async (what: any, width: number, said: string) => {
    const box = (await what.boundingBox())!;
    assert.ok(box.x >= 0 && box.x + box.width <= width, `${said}: from ${box.x} to ${box.x + box.width} in a window ${width} wide`);
  };

  const shot = async (page: any, name: string) => { if (process.env.EVOLOOP_SCENE_SHOTS) await page.screenshot({ path: `${process.env.EVOLOOP_SCENE_SHOTS}/${name}.png` }); };

  await t.test("a narrow window shows the list of files or the file, and the file is inside the window", async t => {
    // The right side has less than the list and 360 for the file at 760, 900 and 1000, and both at 1440.
    for (const [width, narrow] of [[760, true], [900, true], [1000, true], [1440, false]] as const) {
      const { page, body, list, back } = await reading(t, width);
      await inside(body.getByText(stepLine), width, `at ${width} the words`);
      assert.ok((await body.boundingBox())!.width >= 150, `at ${width} the file has no room`);
      for (const button of await body.getByRole("button").all()) await inside(button, width, `at ${width} a button of the file`);
      assert.equal(await list.isVisible(), !narrow, `at ${width} the list`);
      assert.equal(await back.isVisible(), narrow, `at ${width} the way back to the list`);
      if (width === 760) await shot(page, "narrow-760-file");
      // The box to say something of a line: all of it, with its two buttons.
      await body.getByRole("button", { name: "源码", exact: true }).click();
      await body.locator("[data-gutter]").first().click();
      const say = body.getByRole("group", { name: "对选中的说一句" });
      await say.waitFor({ timeout: 3_000 });
      await stood(page);
      for (const part of [say, say.getByRole("button", { name: "发送" }), say.getByRole("button", { name: "取消" })])
        await inside(part, width, `at ${width} the box to say something`);
      if (width === 760) await shot(page, "narrow-760-say");
      await say.getByRole("button", { name: "取消" }).click();
      await body.getByRole("button", { name: "排好版", exact: true }).click();
      if (!narrow) continue;
      await back.click();
      await list.waitFor({ timeout: 5_000 });
      if (width === 760) await shot(page, "narrow-760-list");
      await inside(list, width, `at ${width} the list`);
      assert.equal(await body.isVisible(), false, `at ${width} both at once`);
      await list.getByRole("button", { name: /改过的/ }).click();
      await list.getByRole("treeitem", { name: /notes\.md/ }).click();
      await body.getByText(stepLine).waitFor({ timeout: 5_000 });
      assert.equal(await list.isVisible(), false);
    }
  });

  await t.test("放大 widens the right side in a narrow window too: the conversation makes way for it", async t => {
    const { page, side, body, list, back } = await reading(t, 760);
    const box = page.getByRole("textbox", { name: "给它发消息" }), before = (await side.boundingBox())!.width;
    await side.getByRole("button", { name: "放大右半边" }).click();
    await box.waitFor({ state: "hidden", timeout: 5_000 });
    assert.ok((await side.boundingBox())!.width >= before + 300, "no wider than it was");
    await inside(side, 760, "the right side");
    await inside(body.getByText(stepLine), 760, "the words");
    await shot(page, "narrow-760-widened");
    // Wider still, there is room for both beside each other.
    await page.setViewportSize({ width: 900, height: 700 });
    await list.waitFor({ timeout: 5_000 });
    assert.equal(await body.isVisible(), true);
    assert.equal(await back.isVisible(), false);
    await side.getByRole("button", { name: "缩回右半边" }).click();
    await box.waitFor({ timeout: 5_000 });
  });

  // The box of a session of one's own while it works: 核对口径 is run by Claude Code, whose model the recovery reading gives. The readings are of
  // the Session the conversation reaches.
  const working = chatOf([words("q", "看一下")], [turn()], { session: "working" });
  const boxed = (can: boolean | null) => ({ ...own, [`resource:interjectable:${sessionId}`]: read({ can }), [`resource:recovery:${sessionId}`]: read({ gate: null, hold: null, profile: { model: "m", effort: "high" } }) });
  const ways = (page: any) => page.getByRole("radiogroup", { name: "怎么发" });
  const way = (page: any, name: string) => ways(page).getByRole("radio", { name, exact: true });
  const kept = async (sent: (name: string) => Promise<any[]>) => (await sent("place.write")).filter(item => item.page === "composer").map(item => item.text);

  await t.test("answered by another company for now: the box says whom where the model stands, and the model again once its own answers", async t => {
    const planned = (state: "spent" | "in_use", lastAnswerAt: string) => read(itsPlans([plan("claude", [], null, { state, lastAnswerAt })],
      { answeredBy: [{ sessionId, wanted: "claude", by: "kimi", model: "k", at: at(10) }] }));
    const { page } = await open(t, dist, { chat: working, clock: at(59), resources: { ...boxed(true), "resource:subscriptions": planned("spent", at(5)) } });
    const who = page.getByRole("group", { name: "谁在答" }), said = async () => (await who.innerText()).replace(/\s+/g, " ").trim();
    // The page of one of the team has the same box.
    await who.getByText("临时用 Kimi").waitFor({ timeout: 5_000 });
    await enter(page, "核对口径");
    const model = who.getByText("临时用 Kimi");
    await model.waitFor({ timeout: 5_000 });
    assert.equal(await said(), "Claude Code 临时用 Kimi 高");
    assert.equal(await model.getAttribute("title"), "原来用 示例模型");
    // It has quota again, and has answered since.
    await push(page, "resource:subscriptions", planned("in_use", at(20)));
    await who.getByText("示例模型").waitFor({ timeout: 5_000 });
    assert.equal(await said(), "Claude Code 示例模型 高");
  });

  // Changing who answers, in a session of one's own (canvas board 103, "干到一半换"): from the next Turn on, and only on the service's word.
  const changeable = (more: Record<string, unknown> = {}) => session(5, "核对口径", { effort: null, next: null, ...more });
  const offers = (models: unknown[]) => read({ allowed: true, reason: null, repositories: [], terminal: false, models });
  const both = offers([
    { model: "m", name: "示例模型", runtime: "claude", default: true, efforts: ["low", "medium", "high"], defaultEffort: "medium" },
    { model: "s", name: "小模型", runtime: "claude", default: false, efforts: ["low", "medium"], defaultEffort: "low" },
    { model: "n", name: "另一家的", runtime: "codex", default: false, efforts: ["low"], defaultEffort: "low" }]);
  const holding = (one: unknown, models: unknown = both) => ({ "resource:ownOptions": models, "resource:ownSessions": read([one]),
    [`resource:recovery:${sessionId}`]: read({ gate: null, hold: null, profile: { model: "m", effort: null } }) });
  /** The service's side: what was asked is kept, and answered with `window.answer` (nothing said back until it is set). */
  const switching = (page: any) => page.evaluate(() => {
    const bridge = (window as any).evoloop, request = bridge.request;
    bridge.request = async (name: string, input: any) => {
      const reply = await request(name, input);
      if (name !== "own.model") return reply;
      // No named function in here: the compiler wraps one in a helper of its own, which the page does not have.
      return new Promise(resolve => { const timer = setInterval(() => { if (!(window as any).answer) return; clearInterval(timer); resolve((window as any).answer); }, 20); });
    };
  });
  const answerWith = (page: any, answer: unknown) => page.evaluate((value: unknown) => { (window as any).answer = value; }, answer);
  const whoSays = async (page: any) => (await page.getByRole("group", { name: "谁在答" }).innerText()).replace(/\s+/g, " ").trim();
  const opener = (page: any) => page.getByRole("group", { name: "谁在答" }).getByRole("button");
  const parts = (page: any, role: "menuitem" | "menuitemradio") => page.getByRole(role).evaluateAll((items: HTMLElement[]) =>
    items.map(item => `${item.innerText.trim()}${item.getAttribute("aria-checked") === "true" || item.querySelector('[aria-label="已选"]') ? "*" : ""}`));

  await t.test("in one's own session who answers can be changed, and says the new one only once the service has answered", async t => {
    const one = changeable();
    const { page, sent } = await open(t, dist, { chat: chat(), resources: holding(one) });
    await switching(page);
    await enter(page, "核对口径");
    await opener(page).waitFor({ timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 示例模型 中");
    await opener(page).click();
    // Those of the Session's own company, and the steps of the one in use.
    assert.deepEqual(await parts(page, "menuitem"), ["示例模型*", "小模型"]);
    assert.deepEqual(await parts(page, "menuitemradio"), ["低", "中*", "高"]);
    await page.getByRole("menuitem", { name: "小模型" }).click();
    await page.getByRole("menu").waitFor({ state: "detached", timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "own.model"), undefined, { timeout: 5_000 });
    const asked = (await sent("own.model"))[0];
    assert.deepEqual({ ...asked, spaceId: 0, operationId: 0 }, { spaceId: 0, operationId: 0, id: (one as any).id, expectedVersion: 1, model: "s", effort: null });
    // Not yet answered: the box says what it said.
    assert.equal(await whoSays(page), "Claude Code 示例模型 中");
    const next = { ...one as object, version: 2, next: { model: { model: "s", name: "小模型", runtime: "claude" }, effort: null } };
    await answerWith(page, { ok: true, value: { session: next, effortInstead: null } });
    await page.getByText("下一轮起").waitFor({ timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 小模型 低 下一轮起");
    await opener(page).click();
    assert.deepEqual(await parts(page, "menuitem"), ["示例模型", "小模型*"]);
    assert.deepEqual(await parts(page, "menuitemradio"), ["低*", "中"]);
    await page.keyboard.press("Escape");
    // The next Turn has begun: the service says it answers now, and no more.
    await push(page, "resource:ownSessions", read([{ ...one as object, version: 3, model: { model: "s", name: "小模型", runtime: "claude" } }]));
    await page.getByText("下一轮起").waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 小模型 低");
  });

  await t.test("who can be pressed keeps inside the box however narrow it is, and clear of the send button", async t => {
    const next = { model: { model: "s", name: "小模型", runtime: "claude" }, effort: null };
    for (const activity of ["idle", "working"]) {
      const { page } = await open(t, dist, { chat: chat(), resources: holding(changeable({ activity, next })) });
      await enter(page, "核对口径");
      await opener(page).waitFor({ timeout: 5_000 });
      const form = page.locator("form").filter({ has: page.getByRole("textbox", { name: "给它发消息" }) });
      for (const wanted of [700, 476, 400, 320, 285, 250]) {
        await form.evaluate((element: HTMLElement, to: number) => { element.style.width = `${to}px`; element.style.flex = "none"; }, wanted);
        assert.ok(await form.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), `${activity} at ${wanted} something is wider than the box`);
        const spilled = await opener(page).evaluate((button: HTMLElement) => {
          const edge = button.getBoundingClientRect();
          return [...button.querySelectorAll<HTMLElement>(":scope > *")].filter(part => { const at = part.getBoundingClientRect(); return !at.width || at.left < edge.left - 0.5 || at.right > edge.right + 0.5 || at.bottom > edge.bottom + 0.5; }).map(part => part.textContent);
        });
        assert.deepEqual(spilled, [], `${activity} at ${wanted} out of what is pressed`);
        const inner = (await form.locator('[class~="@container"]').boundingBox())!, who = (await opener(page).boundingBox())!, send = (await page.getByRole("button", { name: "发送" }).boundingBox())!;
        assert.ok(who.x >= inner.x && who.x + who.width <= inner.x + inner.width, `${activity} at ${wanted} it is out of the box`);
        assert.ok(who.x + who.width <= send.x + 0.5 || who.y + who.height <= send.y + 0.5, `${activity} at ${wanted} it lies over the send button`);
        // With room it is one line.
        if (wanted >= 700) assert.equal(who.height, 30, `${activity} at ${wanted} folded`);
      }
    }
  });

  await t.test("a step picked goes with the model in use; a change the service did not make is said in its words and nothing else moves", async t => {
    const one = changeable({ effort: "high" });
    const { page, sent } = await open(t, dist, { chat: chat(), resources: holding(one) });
    await switching(page);
    await enter(page, "核对口径");
    await opener(page).waitFor({ timeout: 5_000 });
    await answerWith(page, { ok: false, error: { code: "OWN_SESSION_FIRST_TURN", message: "第一轮做完才能换。" } });
    await opener(page).click();
    await page.getByRole("menuitemradio", { name: "低", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "第一轮做完才能换。" }).waitFor({ timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 示例模型 高");
    const asked = (await sent("own.model"))[0];
    assert.deepEqual([asked.model, asked.effort], ["m", "low"]);
    // Picking what is already so asks for nothing.
    await opener(page).click();
    await page.getByRole("menuitem", { name: "示例模型" }).click();
    await page.getByRole("menu").waitFor({ state: "detached", timeout: 5_000 });
    await stood(page);
    assert.equal((await sent("own.model")).length, 1);
    // A model that does not take the step wanted: the service says which it uses instead.
    await answerWith(page, { ok: true, value: { session: { ...one as object, version: 2, next: { model: { model: "s", name: "小模型", runtime: "claude" }, effort: "low" } },
      effortInstead: { asked: "high", used: "low" } } });
    await opener(page).click();
    await page.getByRole("menuitem", { name: "小模型" }).click();
    await page.getByRole("status").filter({ hasText: "小模型没有“高”这一档，用“低”" }).waitFor({ timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 小模型 低 下一轮起");
  });

  await t.test("why it was not changed stays while nothing of who answers has changed, whatever else moved the session", async t => {
    const one = changeable(), moved = (version: number) => read([{ ...one as object, version, pullRequest: { number: 3, url: "https://example.invalid/pr/3", state: "open" } }]);
    const { page } = await open(t, dist, { chat: chat(), resources: holding(one) });
    await switching(page);
    await enter(page, "核对口径");
    await opener(page).waitFor({ timeout: 5_000 });
    await opener(page).click();
    await page.getByRole("menuitem", { name: "小模型" }).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "own.model"), undefined, { timeout: 5_000 });
    // The session moved for another reason before the refusal got here, and again after.
    await push(page, "resource:ownSessions", moved(2));
    await answerWith(page, { ok: false, error: { code: "VERSION_CONFLICT", message: "这个会话刚刚变过，再看一眼。" } });
    const why = page.getByRole("alert").filter({ hasText: "这个会话刚刚变过，再看一眼。" });
    await why.waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", moved(3));
    await stood(page);
    assert.equal(await why.count(), 1);
    assert.equal(await whoSays(page), "Claude Code 示例模型 中");
    // Changed after all, by whoever: it is no longer true.
    await push(page, "resource:ownSessions", read([{ ...one as object, version: 4, next: { model: { model: "s", name: "小模型", runtime: "claude" }, effort: null } }]));
    await why.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("what waits for the next Turn is said even where there is nothing left to pick", async t => {
    const lone = offers([{ model: "m", name: "示例模型", runtime: "claude", default: true }]);
    const one = changeable({ effort: "low", next: { model: { model: "m", name: "示例模型", runtime: "claude" }, effort: "high" } });
    const { page } = await open(t, dist, { chat: chat(), resources: holding(one, lone) });
    await enter(page, "核对口径");
    await page.getByText("下一轮起").waitFor({ timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 示例模型 高 下一轮起");
    assert.equal(await opener(page).count(), 0);
  });

  await t.test("while another company stands in, a change that waits is still named", async t => {
    const planned = read(itsPlans([plan("claude", [], null, { state: "spent", lastAnswerAt: at(5) })], { answeredBy: [{ sessionId, wanted: "claude", by: "kimi", model: "k", at: at(10) }] }));
    const one = changeable({ next: { model: { model: "s", name: "小模型", runtime: "claude" }, effort: null } });
    const { page } = await open(t, dist, { chat: chat(), clock: at(59), resources: { ...holding(one), "resource:subscriptions": planned } });
    await enter(page, "核对口径");
    await page.getByText("下一轮起").waitFor({ timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 小模型 低 下一轮起");
  });

  await t.test("a change that did not come about is said as the service says it", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: holding(changeable({ modelProblem: "没换成，还在用 示例模型。" })) });
    await enter(page, "核对口径");
    await page.getByRole("alert").filter({ hasText: "没换成，还在用 示例模型。" }).waitFor({ timeout: 5_000 });
  });

  await t.test("where there is nothing to change to, or the service cannot change, who answers is only said", async t => {
    const plain = offers([{ model: "m", name: "示例模型", runtime: "claude", default: true }, { model: "n", name: "另一家的", runtime: "codex", default: false }]);
    for (const [one, models] of [[session(5, "核对口径"), both], [changeable(), plain]] as const) {
      const { page } = await open(t, dist, { chat: chat(), resources: holding(one, models) });
      await enter(page, "核对口径");
      await page.getByRole("main").getByText("示例模型", { exact: true }).first().waitFor({ timeout: 5_000 });
      await stood(page);
      assert.equal(await opener(page).count(), 0);
    }
    // Put aside while it is looked at: there is no box at all.
    const { page } = await open(t, dist, { chat: chat(), resources: holding(changeable()) });
    await enter(page, "核对口径");
    await opener(page).waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", read([changeable({ state: "kept", version: 2 })]));
    await page.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await opener(page).count(), 0);
  });

  await t.test("the box says who answers; while it works both ways are out, Enter takes the lit one and ⌘Enter the other", async t => {
    const { page, sent } = await open(t, dist, { chat: working, resources: boxed(true) });
    await enter(page, "核对口径");
    const who = page.getByRole("group", { name: "谁在答" });
    assert.equal((await who.innerText()).replace(/\s+/g, " ").trim(), "Claude Code 示例模型 高");
    // Said, not to be pressed.
    assert.equal(await who.getByRole("button").count(), 0);
    await way(page, "插进这一轮").and(page.getByRole("radio", { checked: true })).waitFor({ timeout: 5_000 });
    assert.equal(await way(page, "这轮完了再说").isChecked(), false);
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await box.fill("顺便看看登出");
    await box.press("Enter");
    await box.fill("再看看登录");
    await box.press("Meta+Enter");
    assert.deepEqual((await sent("chat.send")).map(item => item.whenBusy), ["interject", "queue"]);
    // Sent the other way once: the lit one is as it was, and nothing was written down.
    assert.equal(await way(page, "插进这一轮").isChecked(), true);
    assert.deepEqual(await kept(sent), []);

    await way(page, "这轮完了再说").click();
    assert.equal(await way(page, "这轮完了再说").isChecked(), true);
    assert.deepEqual(await kept(sent), ["queue"]);
    await box.fill("完了再跑一遍");
    await box.press("Enter");
    await box.fill("现在就停一下");
    await box.press("Meta+Enter");
    assert.deepEqual((await sent("chat.send")).map(item => item.whenBusy), ["interject", "queue", "queue", "interject"]);
    // Away and back, and on the other kind of page: the same one is lit.
    await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
    await page.getByRole("textbox", { name: "给开发甲发消息" }).waitFor({ timeout: 5_000 });
    await enter(page, "核对口径");
    assert.equal(await way(page, "这轮完了再说").isChecked(), true);
  });

  await t.test("what was chosen last is what is lit when the app comes up again", async t => {
    const { page, sent } = await open(t, dist, { chat: working, resources: boxed(true), places: { composer: "queue" } });
    await enter(page, "核对口径");
    await way(page, "这轮完了再说").and(page.getByRole("radio", { checked: true })).waitFor({ timeout: 5_000 });
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await box.fill("顺便看看登出");
    await box.press("Enter");
    assert.deepEqual((await sent("chat.send")).map(item => item.whenBusy), ["queue"]);
  });

  await t.test("where words cannot go in, or that is not known yet, there is one way and no other to press", async t => {
    for (const can of [false, null, undefined]) {
      const resources = boxed(true) as Record<string, unknown>;
      if (can === undefined) delete resources[`resource:interjectable:${sessionId}`];
      else resources[`resource:interjectable:${sessionId}`] = read({ can });
      const { page, sent } = await open(t, dist, { chat: working, resources });
      await enter(page, "核对口径");
      await way(page, "这轮完了再说").waitFor({ timeout: 5_000 });
      assert.equal(await ways(page).getByRole("radio").count(), 1);
      const box = page.getByRole("textbox", { name: "给它发消息" });
      await box.fill("顺便看看登出");
      await box.press("Enter");
      await box.fill("再看看登录");
      await box.press("Meta+Enter");
      assert.deepEqual((await sent("chat.send")).map(item => item.whenBusy), ["queue", "queue"]);
      assert.deepEqual(await kept(sent), []);
    }
  });

  await t.test("down to a chat 320 wide the two ways stay beside the send button and nothing leaves the box", async t => {
    const { page } = await open(t, dist, { chat: working, resources: boxed(true) });
    await enter(page, "核对口径");
    await way(page, "插进这一轮").waitFor({ timeout: 5_000 });
    const form = page.locator("form").filter({ has: page.getByRole("textbox", { name: "给它发消息" }) });
    const width = () => form.evaluate((element: HTMLElement) => Math.round(element.getBoundingClientRect().width));
    // 470 is the narrowest with room for the names; 476 is the box 420 wide that an open right side leaves at 1440.
    for (const wanted of [1192, 600, 476, 470, 400, 360, 320]) {
      // The box is what gets narrow (the chat beside an open right side), whatever the window is.
      await form.evaluate((element: HTMLElement, to: number) => { element.style.width = `${to}px`; element.style.flex = "none"; }, wanted);
      assert.equal(await width(), wanted);
      assert.ok(await form.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), `at ${wanted} something is wider than the box`);
      assert.equal(await ways(page).getByRole("radio").count(), 2);
      const outer = (await form.boundingBox())!, send = (await page.getByRole("button", { name: "发送" }).boundingBox())!, pair = (await ways(page).boundingBox())!;
      assert.ok(Math.abs(send.y + send.height / 2 - (pair.y + pair.height / 2)) < 4, `at ${wanted} the send button left the line of the two ways`);
      const inner = (await form.locator('[class~="@container"]').boundingBox())!;
      assert.ok(send.x + send.width <= inner.x + inner.width && pair.x >= inner.x, `at ${wanted} a button is out of the box`);
      assert.equal(await page.getByRole("button", { name: "停下" }).count(), 1);
      const halt = (await page.getByRole("button", { name: "停下" }).boundingBox())!;
      assert.ok(Math.abs(send.y + send.height / 2 - (halt.y + halt.height / 2)) < 4, `at ${wanted} stop and send are not on one line`);
      for (const [name, short, key] of [["插进这一轮", "插进去", "⏎"], ["这轮完了再说", "排着", "⌘⏎"]] as const) {
        const radio = way(page, name);
        // With room, the whole name and its key; without, a word of its own and nothing else. Pointed at, both are said either way.
        assert.equal((await radio.innerText()).replace(/\s+/g, ""), wanted >= 470 ? `${name}${key}` : short, `at ${wanted}`);
        assert.equal(await radio.locator("svg").isVisible(), wanted >= 470, `at ${wanted} the sign of ${name}`);
        assert.equal(await radio.getAttribute("title"), `${name} ${key}`);
        assert.equal((await radio.boundingBox())!.height, 28, `at ${wanted} ${name} folded`);
      }
      const who = page.getByRole("group", { name: "谁在答" });
      assert.match((await who.textContent())!, /Claude Code示例模型高/, `at ${wanted} one of the three is gone`);
      for (const part of await who.locator(":scope > *").all()) assert.ok((await part.boundingBox())!.width > 0, `at ${wanted} one of the three is not shown`);
    }
  });

  await t.test("in the windows it was tried in, beside an open right side, each way is a word one can read", async t => {
    for (const [window, height, enlarged] of [[1440, 900, true], [900, 700, false], [760, 480, false]] as const) {
      const { page } = await open(t, dist, { chat: working, resources: boxed(true) });
      await enter(page, "核对口径");
      // The right side of a session of one's own is open until it is closed.
      await page.getByRole("region", { name: "现场" }).waitFor({ timeout: 5_000 });
      if (enlarged) await page.getByRole("button", { name: "放大右半边" }).click();
      await page.setViewportSize({ width: window, height });
      await way(page, "插进这一轮").waitFor({ timeout: 5_000 });
      await stood(page);
      const form = page.locator("form").filter({ has: page.getByRole("textbox", { name: "给它发消息" }) });
      assert.ok(await form.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), `at ${window} something is wider than the box`);
      for (const [name, short] of [["插进这一轮", "插进去"], ["这轮完了再说", "排着"]] as const) assert.equal((await way(page, name).innerText()).trim(), short, `at ${window}`);
      const send = (await page.getByRole("button", { name: "发送" }).boundingBox())!, halt = (await page.getByRole("button", { name: "停下" }).boundingBox())!;
      assert.ok(Math.abs(send.y + send.height / 2 - (halt.y + halt.height / 2)) < 4, `at ${window} stop and send are not on one line`);
      assert.ok(send.x >= 0 && send.x + send.width <= window, `at ${window} send is out of the window`);
    }
  });

  // Under a stop, what is said of a command it had running is the service's word: that it runs, or that it could not tell. Nothing is made of the rest.
  await t.test("a command of a stopped Turn is said to run only where the service says so, and to maybe run only where it could not tell", async t => {
    const cut = { ...step(1), nativeKind: "commandExecution", preview: "npm test", state: "interrupted", exitCode: null };
    // A step that had ended when the Turn was stopped is not what still runs: its name is not given to it.
    const done = { ...step(1), nativeKind: "commandExecution", preview: "git status", state: "completed", exitCode: 0 };
    const changes = (reason: string) => ({ range: "turn", base: null, branch: null, files: [], truncated: false, asOf: at(3), tree: null, unavailable: null, undo: { available: false, reason, restore: null } });
    const runs = "它开的命令还在跑：node（进程 123）。停掉以后才能撤销或恢复。";
    for (const [last, reason, said] of [
      [cut, runs, "npm test 还在跑"],
      [cut, "没看清它开的命令停没停，先不给撤销，过一会儿再看", "npm test 可能还在跑"],
      [cut, "这一轮没有改文件", null],
      [cut, "只有自己开的会话能撤销", null],
      [done, runs, "它开的命令还在跑"],
    ] as const) {
      const { page } = await open(t, dist, { chat: chatOf([words("q", "跑一下"), last], [turn({ state: "interrupted" })]), resources: own, sceneReads: { "changes:turn": changes(reason) } });
      await enter(page, "核对口径");
      await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.range === "turn"), undefined, { timeout: 5_000 });
      await stood(page);
      if (said) await page.getByRole("status").filter({ hasText: said }).waitFor({ timeout: 5_000 });
      else assert.equal(await page.getByText(/还在跑/).count(), 0, reason);
      assert.equal(await page.getByText("git status 还在跑").count(), 0, reason);
    }
  });

  // Their own stop: it is said on one card, with one button.
  const waiting = (n: number) => ({ operationId: uuid(800 + n), messageId: uuid(820 + n), content: `排着的第 ${n} 句`, state: "waiting", queued: true, createdAt: at(3) });
  const ended = (more: Record<string, unknown> = {}) => chatOf([words("q", "看一下")], [turn({ state: "interrupted" })], more);
  const held = read({ gate: { ...gate("blocked"), causeState: "interrupted" }, hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: true }, onWords: true });
  /** How many places on the page tell the reader to say something or to carry on. */
  const times = async (page: any) => ((await page.locator("body").innerText()).match(/说一句|接着做/g) ?? []).length;
  const card = (page: any) => page.getByRole("region", { name: "这一轮停了" });
  const goOn = (page: any) => page.getByRole("button", { name: "接着做", exact: true });
  /** The card of their own stop as it stands: its title and its one button, no mark turning, and nothing said a second time above the box. */
  const asItStands = async (page: any, when: string) => {
    assert.equal(await card(page).getByRole("heading", { name: "停下了" }).count(), 1, when);
    assert.equal(await card(page).getByRole("button", { name: "接着做", exact: true }).count(), 1, when);
    assert.equal(await goOn(page).count(), 1, when);
    assert.equal(await page.getByRole("img", { name: "正在读" }).count(), 0, when);
    assert.equal(await page.locator("form").getByText("停住了").count(), 0, when);
    assert.equal(await times(page), 1, when);
  };
  /** The Turn was stopped from this computer, which is remembered before any reading says why the Session is held. */
  const byMe = { [`stopped:${sessionId}`]: "t1" };

  await t.test("after their own stop one card has the one button, and it stays as it is while why it is held is read", async t => {
    const { page } = await open(t, dist, { chat: ended(), drafts: byMe, resources: own });
    await enter(page, "核对口径");
    await goOn(page).waitFor({ timeout: 5_000 });
    await asItStands(page, "before anything holds");

    // The stop is heard of before why the Session is held is read: nothing moves until it is.
    await push(page, "chat", { kind: "snapshot", snapshot: read(ended({ session: "blocked", outgoing: [waiting(1), waiting(2), waiting(3)] })) });
    await page.getByText("排着的第 3 句").waitFor({ timeout: 5_000 });
    await asItStands(page, "held, and why not read yet");
    await push(page, `resource:recovery:${sessionId}`, held);
    await page.waitForTimeout(200);
    await asItStands(page, "why is read");
    // No line says that what waits goes first: the button does, when pointed at.
    assert.equal(await goOn(page).getAttribute("title"), "先送排着的 3 句，再说“接着刚才停下的地方做完。”");
  });

  await t.test("on a page with no box the card goes on having it", async t => {
    const { page } = await open(t, dist, { chat: ended({ session: "blocked" }), resources: { ...own, [`resource:recovery:${sessionId}`]: held } });
    await enter(page, "核对口径");
    await goOn(page).waitFor({ timeout: 5_000 });
    // No longer allowed to speak: the box goes.
    await push(page, "resource:me", read({ mayRelease: true, mayMessage: false }));
    await page.getByRole("textbox", { name: "给它发消息" }).waitFor({ state: "detached", timeout: 5_000 });
    await asItStands(page, "without the box");
  });

  await t.test("the first words stay until the conversation shows them, and it never asks for first words", async t => {
    const begun = [session(5, "核对口径", { firstMessage: { messageId: uuid(900), text: "把登录页的提示改清楚" } })];
    const { page } = await open(t, dist, { chat: chatOf([], []), resources: { ...own, "resource:ownSessions": read(begun) } });
    await enter(page, "核对口径");
    await page.getByText("把登录页的提示改清楚").waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", read([session(5, "核对口径")]));
    await page.waitForTimeout(200);
    assert.equal(await page.getByText("把登录页的提示改清楚").count(), 1);
    assert.equal(await page.getByText("说第一句话").count(), 0);
  });

  await t.test("words taken back that point elsewhere do not put away the place already on the box", async t => {
    const other = "【指着·终端】检查的输出，3 行\n【指着的到此】\n再跑一遍";
    const refused = { operationId: uuid(910), messageId: uuid(911), content: other, createdAt: at(3), state: "refused", error: { code: "SESSION_BUSY", message: "busy" } };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()], { outgoing: [refused] }), resources: own });
    await remembered(page, { open: true, wide: false, tab: "files", pointed });
    await page.evaluate((text: string) => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => { const reply = await request(name, input); return name === "chat.edit" ? { ok: true, value: { text } } : reply; };
    }, other);
    await enter(page, "核对口径");
    const chip = page.getByRole("group", { name: "带着选中的一处" });
    await chip.filter({ hasText: pointed.label }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "改一改" }).click();
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await page.waitForFunction((wanted: string) => document.querySelector<HTMLTextAreaElement>("[data-composer]")?.value === wanted, other, { timeout: 5_000 });
    assert.equal(await chip.filter({ hasText: pointed.label }).count(), 1);
    // Put away, the one in the words takes its place.
    await chip.getByRole("button", { name: "移除" }).click();
    await chip.filter({ hasText: "检查的输出，3 行" }).waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "再跑一遍");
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

  const offered = (repositories: unknown[]) => read({ allowed: true, reason: null, repositories, terminal: false,
    models: [{ model: "m", name: "示例模型", runtime: "claude", default: true }, { model: "n", name: "另一个模型", runtime: "codex", default: false }] });
  const starting = { "resource:ownOptions": offered([{ id: "r", name: "示例仓库", defaultBranch: "main" }]), "resource:ownSessions": sessions };
  /** The service's side of making one: `window.lost` while no answer comes back. */
  const making = (page: any) => page.evaluate((made: unknown) => {
    const bridge = (window as any).evoloop, request = bridge.request;
    bridge.request = async (name: string, input: any) => {
      const reply = await request(name, input);
      if (name === "own.branches") return { ok: true, value: [{ name: "fix/a", lastAt: "2025-12-31T02:00:00Z", checkedOutAt: null }, { name: "fix/b", lastAt: "2025-12-30T02:00:00Z", checkedOutAt: "/elsewhere" }] };
      if (name !== "own.create") return reply;
      return (window as any).lost ? { ok: false, error: { code: "UNREACHABLE", message: "连不上服务。" } } : { ok: true, value: { ...made as object, id: input.create.id } };
    };
  }, session(20, "金额换行了", { state: "preparing", firstMessage: { messageId: uuid(2), text: "金额换行了，修一下" } }));

  await t.test("a new one is made with what was chosen, and its page is gone into", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: starting });
    await making(page);
    await page.keyboard.press("Meta+n");
    const rows = page.getByRole("region", { name: "接着做" }).getByRole("button");
    await rows.first().waitFor({ timeout: 5_000 });
    // The ones put aside are picked up here; the ones ended are not offered.
    assert.deepEqual((await rows.allInnerTexts()).map((item: string) => item.split("\n")[0]), ["导出退款记录", "登录页修一下", "还在建的", "没建成的", "核对口径", "先放下的"]);
    const box = page.getByRole("textbox", { name: "第一句话" }), send = page.getByRole("button", { name: "发送" });
    assert.ok(await send.isDisabled());
    await box.fill("金额换行了，修一下");
    await page.getByRole("button", { name: "怎么开：另开一份代码改" }).click();
    await page.getByRole("menuitem", { name: /接着已有的分支改/ }).click();
    assert.equal(await page.getByRole("menuitem", { name: /fix\/b/ }).getAttribute("aria-disabled"), "true");
    await page.getByRole("textbox", { name: "找分支" }).pressSequentially("fix");
    await page.getByRole("menuitem", { name: /fix\/a/ }).click();
    assert.equal((await sent("own.branches")).at(-1).q, "fix");
    // What is picked is who does the work: the models stand under their engine, and the box says whose the chosen one is.
    const model = page.getByRole("button", { name: "模型：示例模型" });
    // How hard it thinks is said here too, though nothing can be picked: a new session begins with it never set.
    assert.match(await model.innerText(), /Claude Code\s*示例模型\s*默认/);
    await model.click();
    assert.deepEqual(await page.getByRole("group").evaluateAll((groups: HTMLElement[]) => groups.map(group => group.innerText.replace(/\s+/g, " ").trim()).filter(text => text.startsWith("Codex") || text.startsWith("Claude"))),
      ["Codex 另一个模型", "Claude Code 示例模型"]);
    await page.getByRole("menuitem", { name: "另一个模型" }).click();
    assert.match(await page.getByRole("button", { name: "模型：另一个模型" }).innerText(), /Codex\s*另一个模型\s*默认/);
    await box.press("Enter");
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    await page.getByText("金额换行了，修一下").waitFor({ timeout: 5_000 });
    const { create } = (await sent("own.create"))[0];
    assert.deepEqual({ ...create, operationId: 0, id: 0, messageId: 0 }, { operationId: 0, id: 0, messageId: 0, text: "金额换行了，修一下", mode: "branch_existing", repositoryId: "r", branch: "fix/a", model: "n" });
    assert.deepEqual((await sent("draft.write")).at(-1).text, "");
    // What was chosen stays for the next one, the branch apart.
    await page.keyboard.press("Meta+n");
    await page.getByRole("button", { name: "模型：另一个模型" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "怎么开：选一条分支" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("textbox", { name: "第一句话" }).inputValue(), "");
  });

  await t.test("how hard to think is picked under the models where the service lists the steps, is remembered, and goes with the request", async t => {
    const stepped = read({ ...offered([{ id: "r", name: "示例仓库", defaultBranch: "main" }]).data, models: [
      { model: "m", name: "示例模型", runtime: "claude", default: true, efforts: ["low", "medium", "high"], defaultEffort: "medium" },
      { model: "n", name: "另一个模型", runtime: "codex", default: false, efforts: ["low", "medium"], defaultEffort: "low" }] });
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { ...starting, "resource:ownOptions": stepped } });
    await making(page);
    await page.keyboard.press("Meta+n");
    const trigger = page.getByRole("button", { name: /^模型：/ }), says = async () => (await trigger.innerText()).replace(/\s+/g, " ").trim();
    const steps = () => page.getByRole("menuitemradio").evaluateAll((parts: HTMLElement[]) => parts.map(part => `${part.innerText.trim()}${part.getAttribute("aria-checked") === "true" ? "*" : ""}`));
    const pick = async (role: "menuitem" | "menuitemradio", name: string) => { await trigger.click(); await page.getByRole(role, { name, exact: true }).click(); await page.getByRole("menu").waitFor({ state: "detached", timeout: 5_000 }); };
    await page.getByRole("textbox", { name: "第一句话" }).fill("金额换行了，修一下");
    // Nothing picked yet: the model's own step is the one lit, and said.
    assert.match(await says(), /示例模型 中$/);
    await trigger.click();
    await page.getByText("想多深").waitFor({ timeout: 5_000 });
    assert.deepEqual(await steps(), ["低", "中*", "高"]);
    await page.getByRole("menuitemradio", { name: "高", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "第一句话", undefined, { timeout: 5_000 });
    assert.match(await says(), /示例模型 高$/);
    // A model that does not take the step goes back to its own; the pick is still there for one that does.
    await pick("menuitem", "另一个模型");
    assert.match(await says(), /另一个模型 低$/);
    await trigger.click();
    assert.deepEqual(await steps(), ["低*", "中"]);
    await page.keyboard.press("Escape");
    await pick("menuitem", "示例模型");
    assert.match(await says(), /示例模型 高$/);
    await page.getByRole("textbox", { name: "第一句话" }).press("Enter");
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    const { create } = (await sent("own.create"))[0];
    assert.deepEqual([create.model, create.effort], ["m", "high"]);
    await page.keyboard.press("Meta+n");
    await trigger.waitFor({ timeout: 5_000 });
    assert.match(await says(), /示例模型 高$/);
    // In a small window the others give way before the name of the model is gone.
    await page.setViewportSize({ width: 760, height: 560 });
    const name = trigger.getByText("示例模型", { exact: true });
    assert.ok((await name.boundingBox())!.width >= 30, "the name of the model is squeezed out");
    assert.ok(await page.locator("form").evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), "something is wider than the box");
  });

  await t.test("a service that lists no steps gets none drawn and none sent", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: starting });
    await making(page);
    await page.keyboard.press("Meta+n");
    await page.getByRole("textbox", { name: "第一句话" }).fill("金额换行了，修一下");
    await page.getByRole("button", { name: "模型：示例模型" }).click();
    await page.getByRole("menuitem", { name: "另一个模型" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("想多深").count(), 0);
    assert.equal(await page.getByRole("menuitemradio").count(), 0);
    await page.keyboard.press("Escape");
    await page.getByRole("textbox", { name: "第一句话" }).press("Enter");
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    assert.equal("effort" in (await sent("own.create"))[0].create, false);
  });

  await t.test("a model chosen in its menu, then Enter at once: the words go", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: starting });
    await making(page);
    await page.keyboard.press("Meta+n");
    await page.getByRole("textbox", { name: "第一句话" }).fill("金额换行了，修一下");
    await page.getByRole("button", { name: "模型：示例模型" }).click();
    await page.getByRole("menuitem", { name: "另一个模型" }).click();
    // The menu hands the focus on a moment after it has shut. The box itself is not touched.
    await page.waitForFunction(() => document.activeElement !== document.body);
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.create"))[0].create.model, "n");
  });

  await t.test("whatever is chosen in its menus the writing goes on where it was; a menu shut with nothing chosen gives the focus back to its button", async t => {
    const { page } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: starting });
    await making(page);
    await page.keyboard.press("Meta+n");
    const box = page.getByRole("textbox", { name: "第一句话" });
    await box.fill("金额换行了，修一下");
    for (const key of ["Home", "ArrowRight", "ArrowRight"]) await box.press(key);
    /** What has the focus once the menu is gone and has handed it on, and where the cursor is in it. */
    const at = async () => {
      await page.waitForFunction(() => !document.querySelector("[role=menu]") && document.activeElement !== document.body, undefined, { timeout: 5_000 });
      return page.evaluate(() => [document.activeElement!.getAttribute("aria-label"), (document.activeElement as HTMLTextAreaElement).selectionStart ?? null]);
    };
    const menu = (name: RegExp) => page.getByRole("button", { name }), item = (name: string | RegExp) => page.getByRole("menuitem", { name });
    // By the pointer.
    await menu(/^仓库：/).click(); await item("示例仓库").click();
    assert.deepEqual(await at(), ["第一句话", 2]);
    await menu(/^怎么开：/).click(); await item("只看代码，不改").click();
    assert.deepEqual(await at(), ["第一句话", 2]);
    // By the keys.
    await menu(/^怎么开：/).press("Enter"); await item(/接着已有的分支改/).press("Enter"); await item(/fix\/a/).press("Enter");
    assert.deepEqual(await at(), ["第一句话", 2]);
    await menu(/^模型：/).press("Enter"); await item("另一个模型").press("Enter");
    assert.deepEqual(await at(), ["第一句话", 2]);
    // Shut with nothing chosen.
    for (const name of [/^仓库：/, /^怎么开：/, /^模型：/]) {
      await menu(name).click();
      await page.getByRole("menu").waitFor({ timeout: 5_000 });
      await page.keyboard.press("Escape");
      assert.match((await at())[0] as string, name);
    }
  });

  await t.test("with no answer the words stay, and sent again they go under the same numbers", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: starting });
    await making(page);
    await page.keyboard.press("Meta+n");
    const box = page.getByRole("textbox", { name: "第一句话" });
    await page.getByRole("button", { name: "模型：示例模型" }).waitFor({ timeout: 5_000 });
    await box.fill("金额换行了，修一下");
    await page.evaluate(() => { (window as any).lost = true; });
    await box.press("Enter");
    await page.getByRole("alert").filter({ hasText: "不会建出两个" }).waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "金额换行了，修一下");
    // Written down before it left, so a restart sends the same.
    const order = await page.evaluate(() => (window as any).sent.map((item: any) => item[0]).filter((name: string) => name === "place.write" || name === "own.create"));
    assert.deepEqual(order.slice(-2), ["place.write", "own.create"]);
    await page.evaluate(() => { (window as any).lost = false; });
    await box.press("Enter");
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    const [first, second] = await sent("own.create");
    assert.deepEqual(second, first);
  });

  await t.test("changed after no answer, the one before is asked about first: made, it is gone into; not made, this goes under new numbers", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: starting });
    await making(page);
    await page.evaluate((found: unknown) => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: any) => {
        const reply = await request(name, input);
        if (name !== "own.find") return reply;
        return (window as any).before === "made" ? { ok: true, value: { ...found as object, id: input.id } } : (window as any).before === "unknown" ? { ok: false, error: { code: "UNREACHABLE", message: "连不上服务。" } } : { ok: true, value: null };
      };
    }, session(21, "上一个", { state: "preparing" }));
    await page.keyboard.press("Meta+n");
    const box = page.getByRole("textbox", { name: "第一句话" });
    await page.getByRole("button", { name: "模型：示例模型" }).waitFor({ timeout: 5_000 });
    await box.fill("甲");
    await page.evaluate(() => { (window as any).lost = true; (window as any).before = "unknown"; });
    await box.press("Enter");
    await page.getByRole("alert").filter({ hasText: "不会建出两个" }).waitFor({ timeout: 5_000 });
    // The same words ask about nothing; changed ones are not sent while it cannot be known.
    await box.fill("甲乙");
    await box.press("Enter");
    await page.getByRole("alert").filter({ hasText: "没发出去" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.create")).length, 1);
    await page.evaluate(() => { (window as any).before = "none"; });
    await box.press("Enter");
    await page.getByRole("alert").filter({ hasText: "不会建出两个" }).waitFor({ timeout: 5_000 });
    const [first, second] = await sent("own.create");
    assert.notEqual(second.create.id, first.create.id);
    assert.equal((await sent("own.find")).at(-1).id, first.create.id);
    await box.fill("甲乙丙");
    await page.evaluate(() => { (window as any).before = "made"; });
    await box.press("Enter");
    await page.getByRole("heading", { name: "上一个" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.create")).length, 2);
  });

  await t.test("changed words after the first had made it after all: it is gone into, the new words wait in its box", async t => {
    const sentBefore = { ids: { operationId: uuid(3), id: uuid(601), messageId: uuid(4) }, body: { text: "甲", mode: "branch_new", repositoryId: "r", model: "m" } };
    const { page, sent } = await open(t, dist, { chat: chat(), resources: starting, drafts: { "new-session": "甲乙" } });
    await making(page);
    await remembered(page, { mode: "branch_new", repositoryId: "r", branch: null, model: "m", sent: sentBefore });
    await page.evaluate((found: unknown) => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => { const reply = await request(name, input); return name === "own.find" ? { ok: true, value: found } : reply; };
    }, session(1, "导出退款记录"));
    await page.keyboard.press("Meta+n");
    await page.getByRole("button", { name: "模型：示例模型" }).waitFor({ timeout: 5_000 });
    await page.getByRole("textbox", { name: "第一句话" }).press("Enter");
    await page.getByRole("heading", { name: "导出退款记录" }).waitFor({ timeout: 5_000 });
    // The words stand in the box below: nothing more is said of them.
    await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some(box => box.value === "甲乙"), undefined, { timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "知道了" }).count(), 0);
    assert.equal((await sent("own.create")).length, 0);
    const written = (await sent("draft.write")).map((item: any) => [item.key, item.text]);
    assert.deepEqual(written.slice(-2), [[`chat:seat:${uuid(701)}`, "甲乙"], ["new-session", ""]]);
  });

  await t.test("a request that cannot be written down here is not sent", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: starting });
    await making(page);
    await page.evaluate(() => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => { const reply = await request(name, input); return name === "place.write" ? { ok: false, error: { code: "NOT_KEPT", message: "没能记在这台电脑上。" } } : reply; };
    });
    await page.keyboard.press("Meta+n");
    const box = page.getByRole("textbox", { name: "第一句话" });
    await page.getByRole("button", { name: "模型：示例模型" }).waitFor({ timeout: 5_000 });
    await box.fill("甲");
    await box.press("Enter");
    await page.getByRole("alert").filter({ hasText: "没发出去" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.create")).length, 0);
    assert.equal(await box.inputValue(), "甲");
  });

  await t.test("branches that were not read can be read again, and the arrow goes from the box into the list", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: starting });
    await making(page);
    await page.evaluate(() => {
      const bridge = (window as any).evoloop, request = bridge.request;
      let asked = 0;
      bridge.request = async (name: string, input: unknown) => { const reply = await request(name, input); return name === "own.branches" && !asked++ ? { ok: false, error: { code: "UNREACHABLE", message: "连不上服务。" } } : reply; };
    });
    await page.keyboard.press("Meta+n");
    await page.getByRole("button", { name: "怎么开：另开一份代码改" }).click();
    await page.getByRole("menuitem", { name: /接着已有的分支改/ }).click();
    await page.getByRole("menuitem", { name: "重读" }).click();
    await page.getByRole("menuitem", { name: /fix\/a/ }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.branches")).length, 2);
    await page.getByRole("textbox", { name: "找分支" }).focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "怎么开：接着 fix/a 改" }).waitFor({ timeout: 5_000 });
  });

  await t.test("one that is in the list after all, though no answer came, is not sent again after a restart", async t => {
    const sentBefore = { ids: { operationId: uuid(3), id: uuid(601), messageId: uuid(4) }, body: { text: "金额换行了，修一下", mode: "talk", model: "m" } };
    const { page } = await open(t, dist, { chat: chat(), resources: starting, drafts: { "new-session": "金额换行了，修一下" } });
    await remembered(page, { mode: "talk", repositoryId: null, branch: null, model: "m", sent: sentBefore });
    await page.keyboard.press("Meta+n");
    await page.getByRole("button", { name: "模型：示例模型" }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (document.querySelector("textarea[aria-label=第一句话]") as HTMLTextAreaElement).value === "", undefined, { timeout: 5_000 });
  });

  await t.test("with none of one's own yet, 团队 stands apart from the heading above it", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": offered([]), "resource:ownSessions": read([]) } });
    const mine = page.getByRole("heading", { name: "我的会话" }), team = page.getByRole("heading", { name: "团队" });
    await team.waitFor({ timeout: 5_000 });
    const [above, below] = [(await mine.locator("..").boundingBox())!, (await team.boundingBox())!];
    assert.ok(below.y - (above.y + above.height) >= 8, `${below.y - (above.y + above.height)} between them`);
  });

  await t.test("with no repository there is only talking", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": offered([]), "resource:ownSessions": read([]) } });
    await page.keyboard.press("Meta+n");
    await page.getByRole("textbox", { name: "第一句话" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: /^仓库/ }).count(), 0);
    assert.equal(await page.getByRole("region", { name: "接着做" }).count(), 0);
  });

  await t.test("one that was never made is tried again; one put aside or over has no box and says what can be done", async t => {
    const all = read([session(4, "没建成的", { state: "failed", problem: "准备命令没跑过。" }), session(6, "先放下的", { state: "kept" }), session(7, "结束了的", { state: "ended" })]);
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": all } });
    await enter(page, "没建成的");
    await page.getByRole("alert").filter({ hasText: "没建成：准备命令没跑过。" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "再试" }).click();
    await page.getByRole("button", { name: "再试" }).click();
    const [first, second] = await sent("own.retry");
    assert.equal(first.id, uuid(604));
    assert.deepEqual(second, first, "pressed again with nothing changed, it is the same request");
    // The ones put aside are reached from the page of a new one.
    await page.keyboard.press("Meta+n");
    await page.getByRole("region", { name: "接着做" }).getByRole("button", { name: /先放下的/ }).click();
    await page.getByRole("button", { name: "接着做", exact: true }).click();
    assert.equal((await sent("own.resume"))[0].id, uuid(606));
    assert.equal(await page.getByRole("textbox", { name: "给它发消息" }).count(), 0);
    await push(page, "resource:ownSessions", { ...all, data: [session(6, "先放下的", { version: 2 }), session(7, "结束了的", { state: "ended" })] });
    await page.getByRole("textbox", { name: "给它发消息" }).waitFor({ timeout: 5_000 });
  });

  /** The service's side of ending: what stands, and `window.moved` when the files changed since that was read. */
  const ends = (page: any, stands: unknown) => page.evaluate((given: unknown) => {
    const bridge = (window as any).evoloop, request = bridge.request;
    bridge.request = async (name: string, input: unknown) => {
      const reply = await request(name, input);
      if (name === "own.ending") return { ok: true, value: given };
      if (name !== "own.end") return reply;
      return (window as any).moved ? { ok: false, error: { code: "CHANGES_MOVED", message: "改动在你看的时候又变了，再看一眼。" } } : { ok: true, value: {} };
    };
  }, stands);
  const standing = { changes: { files: 3, added: 24, removed: 9 }, unpushed: 0, checks: { command: "npm test", passed: true, staleSinceChange: false },
    services: [{ pid: 1, name: "vite", port: 5173 }], terminals: [{ id: "t", title: "终端" }], tree: "abc",
    unbranched: 0, unsent: [], ignored: { names: [], more: 0, partial: [] }, unread: [] };

  await t.test("ending shows what stands, and each way is sent for what was shown; throwing changes away asks again", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: own });
    await ends(page, standing);
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog", { name: "结束前，这些改动怎么办" });
    await dialog.getByRole("list", { name: "还在的" }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await dialog.getByRole("listitem").allInnerTexts()).map((item: string) => item.replace(/\s+/g, " ").trim()),
      ["3 个文件，还没提交 +24 −9", "检查 通过", "开发服务 结束后停掉", "终端 1 结束、先留着都会关掉"]);
    assert.equal(await dialog.getByRole("button", { name: "结束会话" }).count(), 0, "with changes there is no plain ending");
    await dialog.getByRole("button", { name: /丢掉这些改动/ }).click();
    const sure = page.getByRole("alertdialog", { name: "丢掉 3 个文件的改动？" });
    await sure.getByRole("button", { name: "取消" }).click();
    assert.equal((await sent("own.end")).length, 0);
    await page.evaluate(() => { (window as any).moved = true; });
    await dialog.getByRole("button", { name: /提交并创建 PR/ }).click();
    await dialog.getByRole("alert").filter({ hasText: "又变了" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.ending")).length, 2, "read when opened, and again after it had moved");
    await page.evaluate(() => { (window as any).moved = false; });
    await dialog.getByRole("button", { name: /丢掉这些改动/ }).click();
    await sure.getByRole("button", { name: "丢掉并结束" }).click();
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
    const asked = (await sent("own.end")).map(({ id, end }: any) => ({ id, ...end, operationId: typeof end.operationId }));
    assert.deepEqual(asked, ["pull_request", "discard"].map(how => ({ id: uuid(605), operationId: "string", expectedVersion: 1, expectedTree: "abc", how })));
  });

  await t.test("the box stays until ending it is answered, says so on what was pressed, and then says what was not done", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径", { activity: "working" })]) } });
    await ends(page, standing);
    await page.evaluate(() => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => {
        const reply = await request(name, input);
        if (name !== "own.end") return reply;
        await new Promise<void>(answer => { (window as any).answer = answer; });
        return { ok: false, error: { code: "STILL_RUNNING", message: "它还没停下来，什么都没办。" } };
      };
    });
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog", { name: "结束前，这些改动怎么办" });
    for (const [way, how] of [["打断并丢掉这些改动", "discard"], ["打断，先留着", "keep"]] as const) {
      await dialog.getByRole("button", { name: new RegExp(way) }).click();
      if (how === "discard") await page.getByRole("alertdialog").getByRole("button", { name: "打断并丢掉" }).click();
      await dialog.getByRole("button", { name: `${way} 正在停它` }).waitFor({ timeout: 5_000 });
      assert.equal(await dialog.getByRole("button", { name: /正在停它/ }).count(), 1, "only the one that was pressed");
      await page.waitForFunction(() => !!(window as any).answer);
      await page.keyboard.press("Escape");
      await dialog.getByRole("button", { name: "关闭" }).click();
      assert.equal(await dialog.count(), 1);
      await page.evaluate(() => { (window as any).answer(); (window as any).answer = null; });
      await dialog.getByRole("alert").filter({ hasText: "什么都没办" }).waitFor({ timeout: 5_000 });
      assert.equal(await dialog.getByRole("button", { name: /正在停它/ }).count(), 0);
      assert.equal((await sent("own.end")).at(-1).end.how, how);
    }
    // Without a Turn there is nothing to be stopped. It is put aside before its terminals are closed and the answer comes.
    const now = (more: object) => push(page, "resource:ownSessions", read([session(5, "核对口径", more)]));
    await now({ version: 2 });
    await dialog.getByRole("button", { name: /先留着，下次接着改/ }).click();
    await dialog.getByRole("button", { name: "先留着，下次接着改 正在办" }).waitFor({ timeout: 5_000 });
    assert.ok(await dialog.getByRole("button", { name: /丢掉这些改动/ }).isDisabled());
    await now({ version: 3, state: "kept" });
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("while it is read something turns; no answer to what was pressed is a warning, not a cross", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]) } });
    await ends(page, standing);
    await page.evaluate(() => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => {
        const reply = await request(name, input);
        if (name === "own.ending") await new Promise<void>(answer => { (window as any).answer = answer; });
        return name === "own.end" || name === "own.pullRequest" ? { ok: false, error: { code: "UNREACHABLE", message: "连不上服务。" } } : reply;
      };
    });
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("status", { name: "正在看还有什么没处理" }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => !!(window as any).answer);
    await page.evaluate(() => (window as any).answer());
    await dialog.getByRole("button", { name: /提交并创建 PR/ }).click();
    const warned = async (where: any, words: string) => {
      const said = where.getByRole("alert").filter({ hasText: words });
      await said.waitFor({ timeout: 5_000 });
      assert.deepEqual([await said.locator("svg.lucide-x").count(), await said.locator('svg[class*="triangle"]').count()], [0, 1]);
    };
    await warned(dialog, "没收到回话");
    await dialog.getByRole("button", { name: "关闭" }).click();
    // The same from the right side's own button, by way of the reads and writes the application gives it.
    const open_ = page.getByRole("button", { name: "打开右边" });
    if (await open_.count()) await open_.click();
    await page.getByRole("tab", { name: "PR" }).click();
    const tab = page.getByRole("region", { name: "PR" });
    await tab.getByRole("button", { name: "提交并创建 PR" }).click();
    await warned(tab, "连不上服务。");
  });

  await t.test("where what stands cannot be read, it is read again when asked, or put aside without", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]) } });
    await ends(page, standing);
    await page.evaluate(() => {
      const bridge = (window as any).evoloop, request = bridge.request;
      (window as any).slow = true;
      bridge.request = async (name: string, input: unknown) => {
        const reply = await request(name, input);
        return name === "own.ending" && (window as any).slow ? { ok: false, error: { code: "UNREACHABLE", message: "服务没有回话。" } } : reply;
      };
    });
    await enter(page, "核对口径");
    const box = page.getByRole("dialog"), again = box.getByRole("button", { name: "重读" });
    await page.getByRole("button", { name: "结束会话" }).click();
    await box.getByRole("alert").filter({ hasText: "服务没有回话。" }).waitFor({ timeout: 5_000 });
    assert.equal(await box.getByRole("button", { name: /结束会话|丢掉|PR/ }).count(), 0, "nothing is taken away unseen");
    await page.evaluate(() => { (window as any).slow = false; });
    await again.click();
    await box.getByRole("list", { name: "还在的" }).waitFor({ timeout: 5_000 });
    assert.equal(await box.getByRole("alert").count(), 0);
    // Something moved, and it could not be read again: both are said, for what is listed is from before.
    await page.evaluate(() => { (window as any).slow = true; (window as any).moved = true; });
    await box.getByRole("button", { name: /提交并创建 PR/ }).click();
    const both = box.getByRole("alert").filter({ hasText: "又变了" }).filter({ hasText: "服务没有回话。" });
    await both.waitFor({ timeout: 5_000 });
    await page.evaluate(() => { (window as any).slow = false; (window as any).moved = false; });
    await again.click();
    await both.waitFor({ state: "detached", timeout: 5_000 });
    // The version it was read at is an old one by now, and it cannot be read again: putting it aside asks for the one it has.
    await page.evaluate(() => { (window as any).slow = true; });
    await push(page, "resource:ownSessions", read([session(5, "核对口径", { version: 2 })]));
    await again.waitFor({ timeout: 5_000 });
    await box.getByRole("button", { name: /先留着，下次接着改/ }).click();
    await box.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual((await sent("own.end")).slice(1).map((asked: any) => [asked.end.how, asked.end.expectedVersion]), [["keep", 2]]);
    await page.getByRole("button", { name: "结束会话" }).click();
    await again.waitFor({ timeout: 5_000 });
    await box.getByRole("button", { name: "先留着，下次接着改 开着的终端会关掉" }).click();
    await box.waitFor({ state: "detached", timeout: 5_000 });
    const { operationId, ...end } = (await sent("own.end")).at(-1).end;
    assert.deepEqual([typeof operationId, end], ["string", { expectedVersion: 2, expectedTree: null, how: "keep" }]);
  });

  await t.test("what else goes with it is said, and ending without a pull request takes back the words that were shown", async t => {
    const stands = { changes: { files: 0, added: 0, removed: 0 }, unpushed: 2, unbranched: 2, checks: null, services: [], terminals: [], tree: "abc",
      unsent: [{ messageId: uuid(11), text: "再跑一遍" }, { messageId: uuid(12), text: "顺便看看日志" }], ignored: { names: [".env", "dist/"], partial: ["node_modules/"], more: 3 },
      repositories: ["tools/inner"], moreRepositories: 2, submoduleCommits: ["vendor/lib"], unread: ["checks"] };
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "只看的", { mode: "look", branch: null, problem: "看完以后又有改动，没有结束。" })]) } });
    await ends(page, stands);
    await enter(page, "只看的");
    await page.getByRole("status").filter({ hasText: "没有结束" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "去结束" }).click();
    const dialog = page.getByRole("dialog", { name: "结束这个会话" });
    await dialog.getByRole("list", { name: "还在的" }).waitFor({ timeout: 5_000 });
    assert.equal(await dialog.getByText("看完以后又有改动，没有结束。").count(), 0, "said twice");
    const shown = (await dialog.getByRole("list", { name: "还在的" }).innerText()).replace(/\s+/g, " ");
    for (const words of ["2 个提交不在任何分支上", "还排着 2 句话没发出去", "检查 没读到", "里面另有的仓库，删之前整个存一份，留 7 天 tools/inner 另有 2 个", "子模块里没推的提交，删之前存一份，留 7 天 vendor/lib",
      "结束会删掉，不留底 .env dist/ node_modules/ 里面还有别的 另有 3 个"]) assert.ok(shown.includes(words), `${words} in ${shown}`);
    assert.ok(!shown.includes("还没推"), "with no branch there is nothing to push");
    await dialog.getByRole("button", { name: "结束会话" }).click();
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual((await sent("own.end"))[0].end.dropUnsent, [uuid(11), uuid(12)]);
  });

  await t.test("what was not read is said so; a failed check has no tick; working and offline are on the buttons", async t => {
    const stands = { changes: { files: 1, added: 1, removed: 0 }, unpushed: 0, unbranched: 0, unsent: [], ignored: { names: [], more: 0, partial: ["build/"] },
      checks: { command: "npm test", passed: false, staleSinceChange: false }, services: [], terminals: [], unread: ["services", "terminals"], tree: "abc" };
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径", { activity: "working" })]) } });
    await ends(page, stands);
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog", { name: "结束前，这些改动怎么办" }), list = dialog.getByRole("list", { name: "还在的" });
    await list.waitFor({ timeout: 5_000 });
    const shown = (await list.innerText()).replace(/\s+/g, " ");
    for (const words of ["检查 没过", "开发服务 没读到", "终端 没读到", "build/ 里面还有别的"]) assert.ok(shown.includes(words), `${words} in ${shown}`);
    // The whole sentence is on the line itself, for the keyboard and the screen reader.
    const part = list.getByRole("list", { name: "会删掉的文件" }).getByRole("listitem").filter({ hasText: "build/" });
    await part.focus();
    await page.getByRole("tooltip").filter({ hasText: "没一一列出" }).waitFor({ timeout: 5_000 });
    assert.equal(await part.getAttribute("aria-description"), "build/ 这个目录里还有别的改动，没一一列出");
    assert.equal(await list.getByRole("listitem").filter({ hasText: "检查" }).locator("svg.lucide-check").count(), 0);
    for (const name of [/打断，提交并创建 PR fix\/x/, /打断，先留着/, /打断并丢掉这些改动/]) await dialog.getByRole("button", { name }).waitFor({ timeout: 5_000 });
    assert.equal(await dialog.getByText("它正在干活").count(), 0, "a sentence beside the buttons");
    await push(page, "link", { state: "offline", since: at(0), heardAt: at(0), error: { code: "UNREACHABLE", message: "连不上服务。" } });
    const commit = dialog.getByRole("button", { name: /提交并创建 PR/ });
    await dialog.locator('button[aria-disabled="true"]').filter({ hasText: "提交并创建 PR" }).waitFor({ timeout: 5_000 });
    assert.equal(await dialog.getByText("结束不了").count(), 0, "written out");
    // Grey, the keyboard still reaches it and reads why; pressing sends nothing.
    await commit.focus();
    await page.getByRole("tooltip").filter({ hasText: "现在连不上服务，结束不了。" }).waitFor({ timeout: 5_000 });
    assert.equal(await commit.getAttribute("aria-description"), "现在连不上服务，结束不了。");
    await page.keyboard.press("Enter");
    assert.equal((await sent("own.end")).length, 0);
    // A service that says nothing of a thing has not said there is none.
    await push(page, "link", { state: "online", since: at(0) });
    await dialog.getByRole("button", { name: "关闭" }).click();
    await ends(page, { changes: { files: 0, added: 0, removed: 0 }, unpushed: 0, checks: null, services: [], terminals: [], tree: "abc" });
    await page.getByRole("button", { name: "结束会话" }).click();
    const old = page.getByRole("dialog", { name: "结束这个会话" }).getByRole("list", { name: "还在的" });
    await old.waitFor({ timeout: 5_000 });
    assert.deepEqual((await old.getByRole("listitem").allInnerTexts()).map((item: string) => item.replace(/\s+/g, " ").trim()),
      ["不在任何分支上的提交 没读到", "排着没发出去的话 没读到", "会删掉的忽略文件 没读到"]);
  });

  await t.test("让它开起来 says its one sentence to the session, and takes nothing else with it", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]) },
      sceneReads: { processes: { commands: [], services: [], unavailable: null, asOf: at(0), check: null } } });
    await enter(page, "核对口径");
    const open_ = page.getByRole("button", { name: "打开右边" });
    if (await open_.count()) await open_.click();
    await page.getByRole("tab", { name: "预览" }).click();
    await page.getByRole("button", { name: "让它开起来" }).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "chat.send"), undefined, { timeout: 5_000 });
    const [said] = await sent("chat.send");
    assert.deepEqual([said.target, said.content, said.whenBusy, !!said.fromBox], [{ seatId: uuid(705) }, "把能在预览里看的服务开起来，开好告诉我地址。", "queue", false]);
  });

  await t.test("with nothing left it is simply ended, or put aside", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: own });
    await ends(page, { changes: { files: 0, added: 0, removed: 0 }, unpushed: 0, checks: null, services: [], terminals: [], tree: "abc", unbranched: 0, unsent: [], ignored: { names: [], more: 0, partial: [] }, unread: [] });
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog", { name: "结束这个会话" });
    await dialog.getByRole("button", { name: /先留着/ }).waitFor({ timeout: 5_000 });
    assert.equal(await dialog.getByRole("button", { name: /PR|丢掉/ }).count(), 0);
    await dialog.getByRole("button", { name: "结束会话" }).click();
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal((await sent("own.end"))[0].end.how, "plain");
  });

  const openPr = (state: string) => ({ number: 12, url: "https://example.com/pull/12", state });

  await t.test("the way that commits says it brings the pull request up to date only while that one is open", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]) } });
    await ends(page, standing);
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog", { name: "结束前，这些改动怎么办" });
    await dialog.getByRole("button", { name: /提交并创建 PR/ }).waitFor({ timeout: 5_000 });
    for (const [index, [state, words]] of ([["open", "提交并更新 PR"], ["closed", "提交并创建 PR"], ["merged", "提交并创建 PR"]] as const).entries()) {
      await push(page, "resource:ownSessions", read([session(5, "核对口径", { pullRequest: openPr(state), version: 2 + index })]));
      await dialog.getByRole("button", { name: new RegExp(words) }).waitFor({ timeout: 5_000 });
      assert.equal(await dialog.getByRole("button", { name: /提交并/ }).count(), 1, state);
    }
  });

  await t.test("a commit made to end it that did not get through is gone on with from the box, not by itself", async t => {
    const stuck = (version: number) => read([session(5, "核对口径", { pullRequest: openPr("open"), problem: "PR 没更新成：GitHub 上还是旧的一版。", version })]);
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径", { pullRequest: openPr("open") })]) } });
    await ends(page, standing);
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog", { name: "结束前，这些改动怎么办" });
    await dialog.getByRole("button", { name: /提交并更新 PR/ }).click();
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
    await push(page, "resource:ownSessions", stuck(2));
    const line = page.getByRole("status").filter({ hasText: "没更新成" }).locator("..");
    await line.getByRole("button", { name: "接着结束" }).click();
    await dialog.getByRole("list", { name: "还在的" }).waitFor({ timeout: 5_000 });
    assert.deepEqual([(await sent("own.pullRequest")).length, (await sent("own.end")).length], [0, 1], "the box is opened; nothing is said to it, and it is not ended");
    // Another way that the service turns down changes nothing of why the commit was made.
    await page.evaluate(() => { (window as any).moved = true; });
    await dialog.getByRole("button", { name: /丢掉这些改动/ }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "丢掉并结束" }).click();
    await dialog.getByRole("alert").filter({ hasText: "又变了" }).waitFor({ timeout: 5_000 });
    await dialog.getByRole("button", { name: "关闭" }).click();
    await line.getByRole("button", { name: "接着结束" }).waitFor({ timeout: 5_000 });
    assert.equal(await line.getByRole("button", { name: "再试" }).count(), 0);
    await page.evaluate(() => { (window as any).moved = false; });
    // With everything committed and pushed, going on is simply ending it.
    await ends(page, { ...standing, changes: { files: 0, added: 0, removed: 0 }, unpushed: 0, services: [], terminals: [] });
    await line.getByRole("button", { name: "接着结束" }).click();
    const done = page.getByRole("dialog", { name: "结束这个会话" });
    await done.getByRole("button", { name: "结束会话" }).waitFor({ timeout: 5_000 });
    assert.equal(await done.getByRole("button", { name: /提交并/ }).count(), 0);
    await done.getByRole("button", { name: "关闭" }).click();
    // The window remembers it only while it lives: opened again, the line is as it always was.
    await page.reload();
    await page.getByRole("navigation", { name: "我的会话" }).waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", stuck(3));
    await enter(page, "核对口径");
    await line.getByRole("button", { name: "再试" }).waitFor({ timeout: 5_000 });
  });

  await t.test("a commit to end that was turned down is not remembered, and asking again from the files is not to end", async t => {
    const stuck = (version: number) => read([session(5, "核对口径", { problem: "推上去了，但 PR 可能已经关了或者合了。", version })]);
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": stuck(1) } });
    await ends(page, standing);
    await remembered(page, { open: true, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const line = page.getByRole("status").filter({ hasText: "可能已经关了" }).locator("..");
    await page.evaluate(() => { (window as any).moved = true; });
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog", { name: "结束前，这些改动怎么办" });
    await dialog.getByRole("button", { name: /提交并创建 PR/ }).click();
    await dialog.getByRole("alert").filter({ hasText: "又变了" }).waitFor({ timeout: 5_000 });
    await dialog.getByRole("button", { name: "关闭" }).click();
    await line.getByRole("button", { name: "再试" }).waitFor({ timeout: 5_000 });
    // Taken on this time, so the line goes on to ending; then asked from the line of work itself, which is not to end it.
    await page.evaluate(() => { (window as any).moved = false; });
    await page.getByRole("button", { name: "结束会话" }).click();
    await dialog.getByRole("button", { name: /提交并创建 PR/ }).click();
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
    await push(page, "resource:ownSessions", stuck(2));
    await line.getByRole("button", { name: "接着结束" }).waitFor({ timeout: 5_000 });
    const panel = page.getByRole("region", { name: "现场" });
    await panel.getByRole("button", { name: "再试" }).click();
    assert.equal((await sent("own.pullRequest")).length, 1);
    await push(page, "resource:ownSessions", stuck(3));
    await line.getByRole("button", { name: "再试" }).waitFor({ timeout: 5_000 });
    assert.equal(await line.getByRole("button", { name: "接着结束" }).count(), 0);
  });

  /** What the service writes in yellow beside a Session. */
  const said = ["推上去了，但查不到 PR，服务那台电脑没登录 GitHub，或者现在连不上。", "推上去了，但 PR 可能已经关了或者合了。", "推上去了，但后来又改了 1 个文件，还没推。",
    "推上去了，但后来又有新的提交，还没推。", "PR 没更新成：推送没成功，GitHub 上有本地没有的改动。再试一次，它会先合进来。", "PR 没更新成：推送没成功，GitHub 上还是旧的一版。",
    "PR 没更新成：GitHub 上还是旧的一版，后来又改了 1 个文件。", "没建成 PR：推送没成功，GitHub 上还是旧的一版。"];
  const stuck = (problem: string, version: number) => read([session(5, "核对口径", { problem, version })]);

  await t.test("none of its yellow lines folds with only a word or two on its last row", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": stuck(said[0]!, 1) } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await remembered(page, { open: true, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    for (const [index, problem] of said.entries()) {
      await push(page, "resource:ownSessions", stuck(problem, 1 + index));
      const line = page.getByRole("status").filter({ hasText: problem });
      await line.waitFor({ timeout: 5_000 });
      // Folded on purpose, in a box one letter narrower than the sentence is long.
      const { rows } = (await rowsAt(line, [1 - 1 / problem.length]))[0]!;
      assert.equal(rows.join(""), problem);
      // Folded the plain way, the last row holds one character and its full stop.
      assert.ok(rows.length === 2 && rows[1]!.length > 2, `${problem} ${rows.join("｜")}`);
      assert.equal(await line.evaluate((element: Element) => getComputedStyle(element).textWrapStyle), "pretty");
    }
  });

  await t.test("none of its yellow lines is broken between two characters of Chinese, and none runs out of its box", async t => {
    const long = "没建成 PR：写不进 apps/desktop/src/renderer/pages/session/ANameWithNoPlaceToBreakItAnywhereAtAllForTheLineToHold.tsx。";
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": stuck(said[0]!, 1) } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await remembered(page, { open: true, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    for (const [index, problem] of [...said, long].entries()) {
      await push(page, "resource:ownSessions", stuck(problem, 1 + index));
      const line = page.getByRole("status").filter({ hasText: problem });
      await line.waitFor({ timeout: 5_000 });
      // Sixteen boxes, from just wide enough for its longest stretch of Chinese to a little narrower than the whole.
      const found = await rowsAt(line, { from: "piece", to: 0.95, steps: 16 });
      const broken = found.flatMap(({ share, rows }) => rows.slice(1).flatMap((row, n) =>
        /\p{Script=Han}{2}/u.test(rows[n]!.slice(-1) + row[0]) ? [`${share.toFixed(2)}: ${rows[n]!.slice(-3)}｜${row.slice(0, 3)}`] : []));
      assert.deepEqual([broken, found.filter(each => each.out).map(each => each.share)], [[], []], problem);
    }
  });

  await t.test("one that only looks says so at its head and opens on the code, not on an empty list of changes", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "只看的", { mode: "look", branch: null })]) },
      sceneReads: { tree: { items: [{ name: "说明.md", kind: "file", change: null }], truncated: false } } });
    await enter(page, "只看的");
    await page.getByText("只读代码").waitFor({ timeout: 5_000 });
    await page.getByRole("tab", { name: "文件", selected: true }).waitFor({ timeout: 5_000 });
    await page.getByRole("treeitem", { name: /说明\.md/ }).waitFor({ timeout: 5_000 });
  });

  await t.test("an address of this machine pressed in its chat is shown on its right", async t => {
    const said = { ...words("a", "开着：http://localhost:3000/"), role: "assistant" };
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "开服务"), said], [turn()]),
      resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]), preview: { port: null, path: "/", title: "", state: "ready", message: null, external: null } } });
    await enter(page, "核对口径");
    await page.getByRole("link", { name: "http://localhost:3000/" }).click();
    await page.getByRole("tab", { name: "预览", selected: true }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go" && item[1].port === 3000), undefined, { timeout: 5_000 });
    assert.deepEqual(await sent("external.open"), []);
  });

  await t.test("its preview is opened once more when the service of the page it is on was stopped and started again, and left alone otherwise", async t => {
    /** What listens, by port: each process, and how many seconds ago it started. */
    const running = (...listening: Array<[port: number, pid: number, ago: number]>) => ({ commands: [], unavailable: null, check: null, asOf: new Date().toISOString(),
      services: listening.map(([port, pid, ago]) => ({ pid, name: "node", port, since: new Date(Date.now() - ago * 1000).toISOString(), by: "session" })) });
    /** The page on `port`, loaded `ago` seconds ago. */
    const shown = (port: number, ago: number, state = "ready") => ({ port, path: "/", title: "", state, message: null, external: null, loadedAt: Date.now() - ago * 1000 });
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "开服务")], [turn()]), sceneReads: { processes: running([3000, 101, 600]) },
      resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]), preview: shown(3000, 60) } });
    await enter(page, "核对口径");
    await page.getByRole("tab", { name: "预览" }).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.show" && item[1].port === 3000), undefined, { timeout: 5_000 });
    const reads = () => page.evaluate(() => (window as any).sent.filter((item: any) => item[0] === "scene.read" && item[1].read.name === "processes").length);
    /** The service says what runs has changed, and the page reads it again. */
    const now = async (processes: unknown) => {
      const before = await reads();
      await page.evaluate((value: unknown) => { (window as any).sceneReads.processes = value; }, processes);
      await push(page, "scene", { what: ["processes"] });
      await page.waitForFunction((count: number) => (window as any).sent.filter((item: any) => item[0] === "scene.read" && item[1].read.name === "processes").length > count, before, { timeout: 5_000 });
      await stood(page);
    };
    const opened = async () => (await sent("preview.reload")).length;
    const openedAgain = (times: number) => page.waitForFunction((count: number) => (window as any).sent.filter((item: any) => item[0] === "preview.reload").length === count, times, { timeout: 5_000 });
    // Read again with the same process, with one more beside it, and with nothing listening: the page was never cut off.
    await now(running([3000, 101, 600]));
    await now(running([3000, 101, 600], [3000, 102, 5]));
    await now(running());
    assert.equal(await opened(), 0);
    // Another process on the same port, started since the page was loaded.
    await now(running([3000, 203, 5]));
    await openedAgain(1);
    // Loaded again, by this or by hand or by the page itself: the list that comes late says nothing new.
    await push(page, "preview", shown(3000, 0, "loading"));
    await push(page, "preview", shown(3000, 0));
    await now(running([3000, 304, 30]));
    assert.equal(await opened(), 1);
    // The page has moved itself to another port: that one's service is what counts, not the one picked.
    await push(page, "preview", shown(5173, 60));
    await now(running([3000, 405, 5], [5173, 900, 600]));
    assert.equal(await opened(), 1);
    await now(running([3000, 405, 600], [5173, 901, 5]));
    await openedAgain(2);
    // Restarted while the reader is on another tab: the page kept for it is the old one's, and is opened once more on coming back.
    await push(page, "preview", shown(3000, 60));
    await page.getByRole("tab", { name: "文件" }).click();
    await page.evaluate((value: unknown) => { (window as any).sceneReads.processes = value; }, running([3000, 506, 5]));
    await page.getByRole("tab", { name: "预览" }).click();
    await openedAgain(3);
  });

  await t.test("what the button said in its earlier words is still one line", async t => {
    const before = "请把这个工作目录里的改动提交，推送到远端的同名分支，并为这条分支开一个 PR（已经有开着的就更新它）。做完把 PR 链接发给我。";
    const { page } = await open(t, dist, { chat: chatOf([words("q", before)], [turn()]), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]) } });
    await enter(page, "核对口径");
    await page.getByText("你让它开 PR").waitFor({ timeout: 5_000 });
  });

  await t.test("what the button said for the person is one line that says so; the words are there for whoever opens it", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", ownSessionPullRequestText)], [turn()]), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]) } });
    await enter(page, "核对口径");
    const line = page.getByText("你让它开 PR");
    await line.waitFor({ timeout: 5_000 });
    const full = page.getByText(/请把这个工作目录里的改动提交/);
    assert.equal(await full.isVisible(), false);
    assert.equal(await page.getByText("只读代码").count(), 0);
    await stood(page);
    await line.click();
    await full.waitFor({ timeout: 5_000 });
  });
});
