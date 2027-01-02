// The desktop client's sessions of one's own, clicked in a real browser: the entries the service's answer brings, and the way in and back. See
// desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ownSessionReviewFixLead } from "@evoloop/contracts/own-session-review";
import { modulePath, skip, uuid, sessionId, at, read, words, turn, step, chatOf, open, pages, push, stood, failedChat, stopped, request, decided, toToday, pass, gate } from "./desktop-pages-harness";
import { itsPlans, plan } from "./desktop-team-plans";
import { chat, options, session, sessions, own, enter, remembered, offered, starting, making } from "./desktop-session-fixtures";

const pointed = { kind: "file", label: "LoginPage.tsx，第 18–20 行", where: ["src/LoginPage.tsx", "第 18–20 行"], quote: "setError('登录失败')" };
const shot = async (page: any, name: string) => { if (process.env.EVOLOOP_SCENE_SHOTS) await page.screenshot({ path: `${process.env.EVOLOOP_SCENE_SHOTS}/${name}.png` }); };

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
    const foot = page.locator("[data-dock]").getByRole("status").filter({ hasText: "已撤销 2 个文件" });
    await foot.waitFor({ timeout: 5_000 });
    // Put back, by whichever way: the service says the changes moved, and the line goes.
    await page.evaluate((next: unknown) => { (window as any).sceneReads.changes = next; }, taken(null));
    await push(page, "scene", { what: ["changes"] });
    await foot.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("a service that lists the undos has each said where it happened, and it stays there while the talk goes on", async t => {
    const undo = (n: number, minute: number, files: number, back: number | null) => ({ undoId: uuid(900 + n), turnId: "t1", at: at(minute), files, restored: back === null ? null : { at: at(minute), files: back } });
    const talk = chatOf([words("q", "改一下"), { ...words("again", "再改一处", "t2"), occurredAt: at(10) }], [turn(), turn({ id: "t2", startedAt: at(10), completedAt: at(12) })]);
    const listed = { range: "uncommitted", base: null, branch: "fix/x", files: [], truncated: false, asOf: at(12), tree: "tree-2", unavailable: null,
      undo: { available: false, reason: "这一轮已经撤销了。", restore: { undoId: uuid(902), at: at(4), files: 3 } }, undos: [undo(1, 3, 2, null), undo(2, 4, 3, 2), undo(3, 14, 1, 1), undo(4, 16, 4, 0)] };
    const { page } = await open(t, dist, { chat: talk, clock: at(20), resources: { "resource:ownOptions": options(true), "resource:ownSessions": sessions }, sceneReads: { changes: listed } });
    await enter(page, "核对口径");
    await page.getByText("已撤销 1 个文件").waitFor({ timeout: 5_000 });
    const said = (await page.locator('[aria-label="对话"]').innerText()).replace(/\s+/g, " ");
    const places = ["改一下", "已撤销 2 个文件", "已撤销 3 个文件 后来恢复了 2 个", "再改一处", "已撤销 1 个文件 后来恢复了", "已撤销 4 个文件 恢复过，没放回来"].map(words => said.indexOf(words));
    assert.ok(places.every(place => place >= 0), said);
    assert.deepEqual([...places].sort((a, b) => a - b), places, said);
    // Nothing is said a second time at the foot.
    assert.equal(await page.locator("[data-dock]").getByText("已撤销").count(), 0);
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
      ["导出退款记录 等你", "登录页修一下 在做", "还在建的 正在准备", "没建成的 没建成", "核对口径 昨天", "先留着 1 个"]);
    await page.getByRole("button", { name: /^新会话/ }).click();
    await page.getByRole("heading", { name: "新会话" }).waitFor({ timeout: 5_000 });
    await mine.getByRole("button", { name: /登录页修一下/ }).click();
    await page.getByRole("heading", { name: "登录页修一下" }).waitFor({ timeout: 5_000 });
    assert.equal(await mine.getByRole("button", { name: /登录页修一下/ }).getAttribute("aria-current"), "page");
    await page.getByRole("region", { name: "现场" }).waitFor({ state: "attached", timeout: 5_000 });
    // From one to another, back still goes to where the first was opened from.
    await mine.getByRole("button", { name: /核对口径/ }).click();
    // The way back is the arrow alone; the title has the rest of the head (canvas board 141).
    const back = page.getByRole("button", { name: "回到新会话" });
    assert.equal((await back.innerText()).trim(), "");
    assert.equal(await back.evaluate((button: Element) => button.parentElement!.textContent!.includes("/")), false);
    await back.click();
    await page.getByRole("heading", { name: "新会话" }).waitFor({ timeout: 5_000 });
    await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
    await page.getByRole("textbox", { name: "给开发甲发消息" }).waitFor({ timeout: 5_000 });
    await page.keyboard.press("Meta+n");
    await page.getByRole("heading", { name: "新会话" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "开一个会话" }).click();
  });

  await t.test("one the person stopped is grey wherever it is listed, and red is for one that broke", async t => {
    const mine = session(1, "自己停的", { activity: "blocked" }), broke = session(2, "出错停的", { activity: "blocked" });
    const { page } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([mine, broke]),
      [`resource:recovery:${mine.sessionId}`]: read({ gate: { ...gate("blocked"), causeState: "interrupted" }, hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: true }, onWords: true }),
      [`resource:recovery:${broke.sessionId}`]: read(stopped(true)) } });
    await page.getByRole("button", { name: /^新会话/ }).click();
    for (const list of [page.getByRole("region", { name: "接着做" }), page.getByRole("navigation", { name: "我的会话" })]) {
      const dot = (name: RegExp) => list.getByRole("button", { name }).locator("span[aria-hidden]").first().getAttribute("class");
      await list.getByRole("button", { name: /自己停的/ }).waitFor({ timeout: 5_000 });
      assert.match(await dot(/自己停的/), /bg-idle/);
      assert.match(await dot(/出错停的/), /bg-destructive/);
    }
  });

  await t.test("rows of one name say after it who each is, and keep that whole where the name has no room", async t => {
    const name = "登录页改一遍，顺便把找回密码那几步也理清楚", codexModel = { model: "n", name: "另一家的", runtime: "codex" };
    const claude = session(1, name), codex = session(2, name, { model: codexModel }), alone = session(5, "核对口径");
    const aside = session(6, name, { state: "kept", model: { model: "s", name: "小模型", runtime: "claude" } });
    const { page } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([claude, codex, alone, aside]) } });
    const mine = page.getByRole("navigation", { name: "我的会话" });
    const rows = () => mine.getByRole("button").allInnerTexts().then((list: string[]) => list.map(item => item.replace(/\s+/g, " ").trim()));
    await mine.getByRole("button", { name: /核对口径/ }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await rows(), [`${name} · Claude Code 昨天`, `${name} · Codex 昨天`, "核对口径 昨天", "先留着 1 个"]);
    const who = mine.getByText("· Claude Code"), row = (await mine.getByRole("button").first().boundingBox())!, part = (await who.boundingBox())!;
    assert.ok(await who.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), "who it is, is cut");
    assert.ok(part.x + part.width <= row.x + row.width, "who it is, is out of the row");
    assert.ok(await mine.getByText(name, { exact: true }).first().evaluate((element: HTMLElement) => element.scrollWidth > element.clientWidth), "the name did not give way");
    // Only rows that are there count: the one put aside, once shown, is one of them.
    await mine.getByRole("button", { name: /先留着/ }).click();
    await mine.getByText("· 小模型").waitFor({ timeout: 5_000 });
    assert.deepEqual(await rows(), [`${name} · 示例模型 昨天`, `${name} · Codex 昨天`, "核对口径 昨天", "先留着 1 个", `${name} · 小模型 昨天`]);
    // Renamed, they are not of one name any more.
    await push(page, "resource:ownSessions", read([claude, { ...codex, title: "登录页 另一版", version: 2 }, alone]));
    await mine.getByRole("button", { name: /登录页 另一版/ }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await rows(), [`${name} 昨天`, "登录页 另一版 昨天", "核对口径 昨天"]);
  });

  // Where those put aside are found (canvas board 127).
  await t.test("those put aside are one line under the rest, shut until pressed, and stay as left", async t => {
    const one = session(5, "核对口径"), aside = session(6, "先放下的", { state: "kept" });
    const given = (places?: Record<string, string>) => ({ chat: chat(), clock: "2026-01-01T09:00:00Z", ...(places ? { places } : {}),
      resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([one, aside]) } });
    const mineIn = (page: any) => {
      const mine = page.getByRole("navigation", { name: "我的会话" });
      return { row: (name: RegExp) => mine.getByRole("button", { name }), says: (name: RegExp) => mine.getByRole("button", { name }).waitFor({ timeout: 5_000 }) };
    };
    const { page } = await open(t, dist, given());
    const { row, says } = mineIn(page);
    await says(/先留着 1 个/);
    assert.equal(await row(/先留着 1 个/).getAttribute("aria-expanded"), "false");
    assert.equal(await row(/先放下的/).count(), 0);
    await row(/先留着 1 个/).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "place.write" && item[1].page === "side" && item[1].text === '{"keptOpen":true}'), undefined, { timeout: 5_000 });
    await row(/先放下的 昨天/).click();
    await page.getByRole("button", { name: "接着做", exact: true }).waitFor({ timeout: 5_000 });
    // Gone on with, it stands with the rest, and the line goes with the last of them.
    await push(page, "resource:ownSessions", read([one, { ...aside, state: "open", version: 2 }]));
    await row(/先留着/).waitFor({ state: "detached", timeout: 5_000 });
    await says(/先放下的 昨天/);

    const shown = await open(t, dist, given({ side: JSON.stringify({ keptOpen: true }) }));
    await mineIn(shown.page).says(/先放下的 昨天/);
  });

  await t.test("with no connection, what was allowed is still there to be read", async t => {
    const { page } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { "resource:ownOptions": { ...options(true), freshness: "saved" }, "resource:ownSessions": { ...sessions, freshness: "saved" } } });
    await push(page, "link", { state: "offline", since: at(0), heardAt: at(0), error: { code: "UNREACHABLE", message: "连不上服务。" } });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /登录页修一下 离线/ }).click();
    await page.getByRole("heading", { name: "登录页修一下" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: /^新会话/ }).count(), 1);
  });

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

  await t.test("another AI looked: a line where it happened, the strip says it is theirs to answer, and both lead to the changes", async t => {
    const review = { id: uuid(910), state: "done", by: { model: "k", name: "Kimi" }, startedAt: at(2), endedAt: at(3), found: 3, open: 3, changedSince: 0 };
    const work = session(5, "核对口径", { changes: { files: 3, added: 24, removed: 9 }, review });
    const back = words("f", `${ownSessionReviewFixLead}\n1. 断网时会说成过了\n2. 一样没过，连累别的`);
    const { page } = await open(t, dist, { chat: chatOf([words("q", "核对一下"), back], [turn()]), resources: { ...own, "resource:ownSessions": read([work]) } });
    await remembered(page, { open: false, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const strip = page.locator("[data-doing]"), line = page.getByRole("button", { name: /Kimi 审完，挑出 3 处/ });
    await line.waitFor({ timeout: 5_000 });
    assert.equal(await strip.getAttribute("data-doing"), "waiting");
    assert.match(await strip.innerText(), /Kimi 挑出 3 处毛病[\s\S]*等你看：都让它改，还是一处一处来/);
    // What the service wrote to have them changed is not shown as words somebody typed.
    await page.getByText("你让它改 2 处").waitFor({ timeout: 5_000 });
    await shot(page, "146-对话页");
    await strip.getByRole("button", { name: "看改动" }).click();
    await page.getByRole("region", { name: "现场" }).getByRole("tab", { name: /改动/, selected: true }).waitFor({ timeout: 5_000 });
    // Answered or changed since, the strip has nothing of it; the line of what happened stays.
    await push(page, "resource:ownSessions", read([{ ...work, review: { ...review, open: 0 }, version: 2 }]));
    await strip.getByText("做完了").waitFor({ timeout: 5_000 });
    assert.equal(await line.count(), 1);
    // The next one is under way: said on the strip, and the line before it is not lost.
    await push(page, "resource:ownSessions", read([{ ...work, review: { ...review, id: uuid(911), state: "looking", startedAt: at(4), endedAt: null, round: 2 }, version: 3 }]));
    await strip.getByText("Kimi 在审").waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", read([{ ...work, review: { ...review, id: uuid(911), startedAt: at(4), endedAt: at(6), found: 0, open: 0, round: 2 }, version: 4 }]));
    await page.getByRole("button", { name: /Kimi 又审一遍，没挑出毛病/ }).waitFor({ timeout: 5_000 });
    assert.equal(await line.count(), 1);
  });

  await t.test("the time of a review goes on with the window behind another, and stands still with it hidden", async t => {
    const review = { id: uuid(912), state: "looking", by: { model: "k", name: "Kimi" }, startedAt: new Date(Date.now() - 12_000).toISOString(), endedAt: null, found: 0, open: 0, changedSince: 0 };
    const work = session(5, "核对口径", { changes: { files: 3, added: 24, removed: 9 }, review });
    const { page } = await open(t, dist, { chat: chat(), resources: { ...own, "resource:ownSessions": read([work]) } });
    await enter(page, "核对口径");
    const line = page.locator("[data-doing]").getByRole("status");
    // The words and the time are two pieces of one line: read together as they are written, not as they are laid out.
    const said = async () => /在审，(\d+) 秒/.exec((await line.textContent())!)![1]!;
    const goesOn = async () => { const was = await said(); await page.waitForFunction(old => !document.querySelector("[data-doing] [role=status]")!.textContent!.includes(`，${old} 秒`), was, { timeout: 5_000 }); };
    const mark = (name: string, on: boolean) => page.evaluate(([attribute, value]: [string, boolean]) => { document.documentElement.toggleAttribute(attribute, value); }, [name, on]);
    await line.filter({ hasText: /在审，\d+ 秒/ }).waitFor({ timeout: 5_000 });
    await mark("data-behind", true);
    await goesOn();
    await mark("data-away", true);
    const still = await said();
    await page.waitForTimeout(2_200);
    assert.equal(await said(), still);
    await mark("data-away", false);
    await goesOn();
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
    await panel.getByRole("button", { name: "正在开 PR" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.pullRequest")).length, 1);
    await push(page, "resource:ownSessions", read([{ ...work, changes: { files: 0, added: 0, removed: 0 }, version: 2 }]));
    await pass(page, 31_000);
    await button.waitFor({ timeout: 5_000 });
  });

  await t.test("the line of the check is whole beside the ways of the same row, and says nothing where none is kept", async t => {
    const file = { path: "src/a.ts", change: "update", added: 1, removed: 0, patch: "@@ -1 +1,2 @@\n a\n+b\n", patchTruncated: false };
    const changes = { range: "uncommitted", base: "main", branch: "fix/x", files: [file], truncated: false, asOf: at(2), tree: "tree-1", unavailable: null, undo: { available: true, turnId: "t1", files: 1, kept: [] } };
    const work = session(5, "核对口径", { changes: { files: 1, added: 1, removed: 0 } });
    const command = "node --import tsx --test --test-name-pattern='the manual can be read without the source checkout' apps/coordinator/test/task-methods.test.ts";
    const seen = async (check: unknown) => {
      const { page } = await open(t, dist, { chat: chat(), resources: { ...own, "resource:ownSessions": read([work]) },
        sceneReads: { changes, processes: { commands: [], services: [], unavailable: null, asOf: at(2), check } } });
      await remembered(page, { open: true, wide: false, tab: "changes", pointed: null });
      await enter(page, "核对口径");
      const panel = page.getByRole("region", { name: "现场" });
      await panel.getByRole("button", { name: "撤销本轮" }).waitFor({ timeout: 5_000 });
      await panel.getByRole("button", { name: "提交并创建 PR" }).waitFor({ timeout: 5_000 });
      return { page, panel };
    };
    const { page, panel } = await seen({ command, passed: false, staleSinceChange: false });
    // Narrowed, the conversation is up: the changes are a tab of the one row.
    await page.setViewportSize({ width: 760, height: 800 });
    await page.getByRole("tab", { name: "对话", selected: true }).waitFor({ timeout: 5_000 });
    await page.getByRole("tab", { name: /^改动/ }).click();
    const line = panel.getByRole("button", { name: "检查没过", exact: true });
    await line.waitFor({ timeout: 5_000 });
    const [region, words_] = [await panel.boundingBox(), await line.boundingBox()];
    assert.ok(words_!.x >= region!.x && words_!.x + words_!.width <= region!.x + region!.width && words_!.height < 40, "on one line, inside");
    // Nothing of it is cut short: squeezed, the words would be hidden inside a box of their own.
    assert.equal(await line.evaluate((element: HTMLElement) => [element, ...element.querySelectorAll<HTMLElement>("*")].every(node => node.scrollWidth <= node.clientWidth || node.clientWidth === 0)), true);
    // And beside the conversation at the narrowest there are two sides.
    await page.setViewportSize({ width: 980, height: 800 });
    await page.getByRole("button", { name: "收起右半边" }).waitFor({ timeout: 5_000 });
    await stood(page);
    const [half, there] = [await panel.boundingBox(), await line.boundingBox()];
    assert.ok(there!.x >= half!.x && there!.x + there!.width <= half!.x + half!.width && there!.height < 40, "on one line, inside, at 980");
    const none = await seen(null);
    await stood(none.page);
    assert.equal(await none.panel.getByText(/检查|过没过/).count(), 0);
  });

  await t.test("a pull request that was not made is asked for again from the line at the top, and the changes tab says the same", async t => {
    const failed = session(5, "核对口径", { changes: { files: 3, added: 24, removed: 9 }, problem: "没建成 PR：推送被拒绝。" });
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { ...own, "resource:ownSessions": read([failed]) } });
    await remembered(page, { open: true, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const panel = page.getByRole("region", { name: "现场" }), line = page.getByRole("status").filter({ hasText: "推送被拒绝" }).locator("..");
    await panel.getByRole("button", { name: "再开一次 PR" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "去结束" }).count(), 0, "nothing was being ended");
    await stood(page);
    await line.getByRole("button", { name: "再试" }).click();
    await line.getByRole("button", { name: "已经让它去做" }).waitFor({ timeout: 5_000 });
    await panel.getByRole("button", { name: "正在开 PR" }).waitFor({ timeout: 5_000 });
    assert.ok(await line.getByRole("button", { name: "已经让它去做" }).isDisabled());
    assert.deepEqual((await sent("own.pullRequest")).map((asked: any) => asked.id), [uuid(605)]);
    assert.equal(await page.getByRole("dialog").count(), 0);
    // Not made again, as the Session stands now: it can be asked once more.
    await push(page, "resource:ownSessions", read([{ ...failed, problem: "没建成 PR：又被拒绝了。", version: 2 }]));
    await page.getByRole("status").filter({ hasText: "又被拒绝了" }).locator("..").getByRole("button", { name: "再试" }).waitFor({ timeout: 5_000 });
  });

  await t.test("where the service can tell it is not there, the strip says so and the foot of 改动 why, and no red line stands at the top", async t => {
    const told = { what: "open", known: true, reason: "not_logged_in", says: "会话里没登录 GitHub。" };
    const failed = session(5, "核对口径", { changes: { files: 3, added: 24, removed: 9 }, problem: "没建成 PR：会话里没登录 GitHub。", pullRequestFailed: told });
    const { page } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { ...own, "resource:ownSessions": read([failed]) } });
    await remembered(page, { open: true, wide: false, tab: "changes", pointed: null });
    await enter(page, "核对口径");
    const strip = page.locator("[data-dock]"), panel = page.getByRole("region", { name: "现场" });
    await strip.getByText("没开成 PR", { exact: true }).waitFor({ timeout: 5_000 });
    await panel.getByRole("button", { name: "再开一次 PR" }).waitFor({ timeout: 5_000 });
    // Once, at the foot.
    assert.equal(await page.getByText("会话里没登录 GitHub").count(), 1);
    // With the right side on another tab, the strip leads there.
    await panel.getByRole("tab", { name: "终端" }).click();
    await strip.getByRole("button", { name: "看原因" }).click();
    await panel.getByRole("button", { name: "再开一次 PR" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: /^(再试|去结束)$/ }).count(), 0);
    // A list ticked off to the end does not say over it that all is done.
    const done = turn({ state: "completed" }), ticked = { ...step(1), id: "native:t:plan", nativeItemId: "plan", kind: "plan", body: "1. [completed] 提交\n2. [completed] 开 PR", state: "completed", turnId: done.id };
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("q", "开个 PR"), ticked], [done])) });
    await strip.getByText("没开成 PR", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await strip.getByText("步都做完了").count(), 0);
    await push(page, "resource:ownSessions", read([{ ...failed, problem: "还不知道 PR 建没建，GitHub 没回话。", pullRequestFailed: { ...told, known: false, reason: "offline" }, version: 2 }]));
    await strip.getByText("还不知道 PR 开成没有", { exact: true }).waitFor({ timeout: 5_000 });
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

  await t.test("one still being made has its box, where words wait; one never made says so and has none", async t => {
    const first = read([session(3, "还在建的", { state: "preparing", firstMessage: { messageId: uuid(900), text: "把登录页的提示改清楚" } }), session(4, "没建成的", { state: "failed", problem: "工作区没能建出来" })]);
    const { page } = await open(t, dist, { chat: chat(), resources: { ...own, "resource:ownSessions": first } });
    await enter(page, "还在建的");
    await page.getByText("把登录页的提示改清楚").waitFor({ timeout: 5_000 });
    await page.getByRole("status").filter({ hasText: "正在准备" }).last().waitFor({ timeout: 5_000 });
    // Words can be written, and are not sent until it is made.
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await box.fill("顺便看看登出");
    assert.equal(await page.getByRole("button", { name: "发送" }).isDisabled(), true);
    await box.press("Enter");
    assert.equal(await box.inputValue(), "顺便看看登出");
    await enter(page, "没建成的");
    await page.getByText("没建成：工作区没能建出来").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("textbox").count(), 0);
  });

  await t.test("the first words leave room for preparation and retry", async t => {
    const long = Array.from({ length: 50 }, (_, i) => `第 ${i + 1} 行：核对登录页。`).join("\n");
    const short = "把登录页的提示改清楚";
    const still = session(3, "还在建的", { state: "preparing", firstMessage: { messageId: uuid(900), text: long } });
    const failed = session(4, "没建成的", { state: "failed", problem: "工作区没能建出来", firstMessage: { messageId: uuid(901), text: long } });
    const brief = session(5, "短的第一句话", { state: "preparing", firstMessage: { messageId: uuid(902), text: short } });
    const bottom = (box: { y: number; height: number }) => box.y + box.height;
    for (const [width, height] of [[1440, 900], [760, 800]]) {
      await t.test(`${width}×${height}`, async t => {
        const { page, sent } = await open(t, dist, { chat: chat(), resources: { ...own, "resource:ownSessions": read([still, failed, brief]) } });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.setViewportSize({ width, height });
        const preparing = page.locator("[data-doing]").getByRole("status").filter({ hasText: /^正在准备$/ });

        await t.test("short words sit at the same height", async () => {
          await enter(page, brief.title);
          const bubble = (await page.getByText(short, { exact: true }).boundingBox())!;
          const strip = (await page.locator("[data-dock]").boundingBox())!;
          // The bubble's 10 and the column's 12 pixels of bottom padding above the strip.
          assert.equal(strip.y - bottom(bubble), 22);
        });

        await t.test("preparation stays at the foot and both views show the end of the words", async t => {
          await enter(page, still.title);
          const line = (await preparing.boundingBox())!;
          assert.ok(line.y >= 0 && bottom(line) <= height, `preparation ends at ${bottom(line)} of ${height}`);
          const bubble = page.getByText(long, { exact: true }), box = page.getByRole("textbox", { name: "给它发消息" });
          const before = (await bubble.boundingBox())!;
          assert.ok(before.y < 0 && bottom(before) <= line.y, "the message ends above the preparation line");

          const stood = [(await box.boundingBox())!, (await page.locator("[data-dock]").boundingBox())!];
          // What is written while it is being made stays in the box, which keeps the cursor.
          // No file is taken yet: there is nothing to send it up to.
          assert.equal(await page.getByRole("button", { name: "带图或文件" }).count(), 0);
          await box.fill("先写着");
          await box.press("ArrowLeft");
          const held = await box.elementHandle();
          await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("first", long)], [turn({ state: "running", completedAt: null })], { session: "working" })) });
          await push(page, "resource:ownSessions", read([{ ...still, state: "open", activity: "working", firstMessage: null, version: 2 }, failed, brief]));
          const conversation = page.getByRole("region", { name: "对话" });
          const after = (await conversation.getByText(long, { exact: true }).boundingBox())!;
          const frame = (await conversation.boundingBox())!;
          assert.ok(after.y < frame.y && bottom(after) <= bottom(frame), "the conversation also shows the end of the message");
          t.diagnostic(`bubble's bottom-right corner moves ${Math.round(after.x + after.width - before.x - before.width)}px right and ${Math.round(bottom(before) - bottom(after))}px up when chat opens`);
          // The box and the strip have not moved, and typing goes on where it was.
          const now = [(await page.getByRole("textbox", { name: "给它发消息" }).boundingBox())!, (await page.locator("[data-dock]").boundingBox())!];
          assert.ok(Math.abs(now[0]!.x - stood[0]!.x) < 1 && Math.abs(now[0]!.width - stood[0]!.width) < 1 && Math.abs(bottom(now[0]!) - bottom(stood[0]!)) < 1, JSON.stringify([stood, now]));
          assert.ok(Math.abs(now[1]!.x - stood[1]!.x) < 1 && Math.abs(now[1]!.width - stood[1]!.width) < 1);
          // It is the same box, not one like it: a word being chosen in the input method is not broken off, and the cursor stays where it was.
          assert.ok(await held!.evaluate((element: any) => element === element.ownerDocument.activeElement));
          await page.keyboard.type("，再补一句");
          assert.equal(await page.getByRole("textbox", { name: "给它发消息" }).inputValue(), "先写，再补一句着");
        });

        await t.test("failure and its retry stay in reach", async () => {
          await enter(page, failed.title);
          const retry = page.getByRole("button", { name: "再试", exact: true });
          const alert = page.getByRole("alert").filter({ hasText: "没建成：工作区没能建出来" });
          for (const control of [retry, alert]) {
            const box = (await control.boundingBox())!;
            assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && bottom(box) <= height, `failure controls end at ${bottom(box)} of ${height}`);
          }
          await retry.click();
          assert.deepEqual((await sent("own.retry")).map(input => input.id), [failed.id]);
        });
      });
    }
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
    if (width < 888) await page.getByRole("tab", { name: "对话", selected: true }).waitFor({ timeout: 5_000 });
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


  await t.test("a narrow window shows the list of files or the file, and the file is inside the window", async t => {
    // The right side has less than the list and 360 for the file at 760, 900 and 1000, and both at 1440. At 880 the two sides are one row of tabs, so
    // it has all but the column at the left, which holds both.
    for (const [width, narrow] of [[760, true], [880, false], [900, true], [1000, true], [1440, false]] as const) {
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

  await t.test("放大 widens the right side where there is just room for two sides; narrowed under that it stays up, without the button", async t => {
    const { page, side, body, list, back } = await reading(t, 1000);
    const box = page.getByRole("textbox", { name: "给它发消息" }), before = (await side.boundingBox())!.width;
    await side.getByRole("button", { name: "放大右半边" }).click();
    await box.waitFor({ state: "hidden", timeout: 5_000 });
    assert.ok((await side.boundingBox())!.width >= before + 300, "no wider than it was");
    await inside(side, 1000, "the right side");
    await inside(body.getByText(stepLine), 1000, "the words");
    await list.waitFor({ timeout: 5_000 });
    assert.equal(await back.isVisible(), false);
    await shot(page, "narrow-1000-widened");
    // One row of tabs: what filled the page is what stays up, the box under it, and there is nothing to widen or put away.
    await page.setViewportSize({ width: 880, height: 700 });
    await box.waitFor({ timeout: 5_000 });
    await body.getByText(stepLine).waitFor({ timeout: 5_000 });
    assert.equal(await side.getByRole("button", { name: /放大右半边|缩回右半边|收起右半边/ }).count(), 0);
    // Widened again it is as it was left, and can be put back.
    await page.setViewportSize({ width: 1000, height: 700 });
    await side.getByRole("button", { name: "缩回右半边" }).click();
    await box.waitFor({ timeout: 5_000 });
  });

});

// In two, each with its own limit: in one they took most of it, and a file a pull request changes is run several at once, where one did not finish.
test("the desktop pages: sessions of one's own, the box and a new one", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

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

  const goingOn = "带着要点新开一个";
  await t.test("in one's own session who answers can be changed, and says the new one only once the service has answered", async t => {
    const one = changeable();
    const { page, sent } = await open(t, dist, { chat: chat(), resources: holding(one) });
    await switching(page);
    await enter(page, "核对口径");
    await opener(page).waitFor({ timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 示例模型 中");
    await opener(page).click();
    // Those of the Session's own company, and the steps of the one in use.
    assert.deepEqual(await parts(page, "menuitem"), ["示例模型*", "小模型", goingOn]);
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
    assert.deepEqual(await parts(page, "menuitem"), ["示例模型", "小模型*", goingOn]);
    assert.deepEqual(await parts(page, "menuitemradio"), ["低*", "中"]);
    await page.keyboard.press("Escape");
    // The next Turn has begun: the service says it answers now, and no more.
    await push(page, "resource:ownSessions", read([{ ...one as object, version: 3, model: { model: "s", name: "小模型", runtime: "claude" } }]));
    await page.getByText("下一轮起").waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await whoSays(page), "Claude Code 小模型 低");
  });

  await t.test("out of quota: a model of another account is named first where there is one; once the session was let go it can go on", async t => {
    const model = (model: string, name: string) => ({ model, name, runtime: "claude" }), one = model("one/a", "示例模型"), other = model("two/b", "小模型");
    const asked = (more: Record<string, unknown> = {}) => read([changeable({ sessionId, sessionKey: `owned:${sessionId}`, model: one, activity: "blocked", ...more })]);
    const spent = (session: string) => chatOf([words("q", "看一下")], [turn({ state: "failed", failure: { category: "quota_exhausted", summary: "spent", message: null } })], { session });
    const recovery = (gated: Record<string, unknown>, hold: unknown) => read({ gate: { ...gate("blocked"), failureCategory: "quota_exhausted", updatedAt: at(2), ...gated }, hold, causeTaskId: null, halted: false, profile: { model: "one/a", effort: null } });
    const heldBy = { code: "PROVIDER_HELD", reason: "模型额度用完了。", canRelease: false, pausedFor: "quota" };
    const { page, sent } = await open(t, dist, { chat: spent("blocked"), resources: { "resource:ownOptions": offers([one, other]), "resource:ownSessions": asked(),
      "resource:me": read({ mayRelease: true, mayMessage: true }), [`resource:recovery:${sessionId}`]: recovery({}, heldBy), [`resource:startable:${sessionId}`]: read({ can: false }) } });
    await enter(page, "核对口径");
    const card = page.getByRole("region", { name: "这一轮停了" }), go = card.getByRole("button", { name: "接着做", exact: true });
    await card.getByText("换成“小模型”就能接着做，或等额度恢复。恢复了，这里会出现“接着做”", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await go.count(), 0);
    await stood(page); await shot(page, "no-quota-other-model");
    // Only models of the same account: they have none either.
    await push(page, "resource:ownOptions", offers([one, model("one/c", "同一家账号的")]));
    await card.getByText("充值，或者等额度恢复。恢复了，这里会出现“接着做”", { exact: true }).waitFor({ timeout: 5_000 });
    // Changed to one whose account is spent as well: it is held as before, and is not sent back to the first.
    await push(page, "resource:ownOptions", offers([one, other]));
    await push(page, "resource:ownSessions", asked({ version: 2, next: { model: other, effort: null } }));
    await card.getByText("充值，或者等额度恢复。恢复了，这里会出现“接着做”", { exact: true }).waitFor({ timeout: 5_000 });
    // Let go, and another Session has spent the account since: it says what would help, and nothing to press.
    await push(page, `resource:recovery:${sessionId}`, recovery({ phase: "open", version: 4, updatedAt: at(3) }, null));
    await push(page, "chat", { kind: "snapshot", snapshot: read(spent("idle")) });
    await card.getByText(/再发也会停在这里/).waitFor({ timeout: 5_000 });
    assert.equal(await go.count(), 0);
    // Words would begin a Turn: what is on the card is no longer that saying more would stop again.
    await push(page, "resource:ownSessions", asked({ version: 2, activity: "idle", next: { model: other, effort: null } }));
    await push(page, `resource:startable:${sessionId}`, read({ can: true }));
    await card.getByText("可以接着做了。", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await card.getByText(/再发也会停|充值|换成/).count(), 0);
    await stood(page); await shot(page, "no-quota-changed");
    await go.click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map((item: any) => item.content), ["接着刚才停下的地方做完。"]);
  });

  // Another company is a new Session that goes on from this one (canvas board 103).
  const replied = () => chatOf([words("q", "把导出改对"), { ...words("a", "改好了两处"), role: "assistant" }], [turn()]);
  /** The service's side of making it: `window.refusal` in the place of the new one while it is set. */
  const carrying = (page: any) => page.evaluate((made: unknown) => {
    const bridge = (window as any).evoloop, request = bridge.request;
    bridge.request = async (name: string, input: any) => {
      const reply = await request(name, input);
      // `window.there`: the one asked for before turns out to have been made, standing so.
      if (name === "own.find" && (window as any).there) return { ok: true, value: { ...made as object, id: input.id, state: (window as any).there } };
      if (name !== "own.create") return reply;
      return (window as any).refusal ?? { ok: true, value: { ...made as object, id: input.create.id } };
    };
  }, session(9, "接着核对口径", { model: { model: "n", name: "另一家的", runtime: "codex" }, effort: null, next: null }));
  const carryOn = async (page: any) => { await opener(page).click(); await page.getByRole("menuitem", { name: goingOn }).click(); };
  const goneOn = (page: any) => page.getByRole("heading", { name: "接着核对口径" }).waitFor({ timeout: 5_000 });

  await t.test("another company takes a new Session that goes on from this one: one press, into it, with the points and what was not sent", async t => {
    const one = changeable() as any;
    const { page, sent } = await open(t, dist, { chat: replied(), resources: holding(one) });
    await carrying(page);
    await enter(page, "核对口径");
    await page.getByRole("textbox", { name: "给它发消息" }).fill("这句还没发");
    await opener(page).click();
    await page.getByRole("menu").getByText("换到 Codex 要新开一个会话").waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await carryOn(page);
    await goneOn(page);
    const [{ create }] = await sent("own.create");
    assert.deepEqual({ ...create, operationId: 0, id: 0, messageId: 0 }, { operationId: 0, id: 0, messageId: 0, mode: "branch_new", repositoryId: "r", model: "n", continues: one.id,
      text: "接着“核对口径”这个会话做。\n\n我在那边说的第一句：\n把导出改对\n\n那边最后一次回话：\n改好了两处\n\n代码从那边现在的样子起，没提交的也在。\n\n先看明白，说一下你打算怎么接着做，我说了再动手。" });
    await page.waitForFunction(() => (document.querySelector("textarea[data-composer]") as HTMLTextAreaElement | null)?.value === "这句还没发", undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
  });

  await t.test("where it cannot be opened the reason is written there and nothing is lost; every press after asks for the same one", async t => {
    const { page, sent } = await open(t, dist, { chat: replied(), resources: holding(changeable()) });
    await carrying(page);
    await enter(page, "核对口径");
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await box.fill("这句还没发");
    const stays = async (code: string, message: string, written: string) => {
      await page.evaluate((error: unknown) => { (window as any).refusal = { ok: false, error }; }, { code, message });
      await carryOn(page);
      await page.getByRole("alert").filter({ hasText: written }).waitFor({ timeout: 5_000 });
      assert.equal(await page.getByRole("heading", { name: "核对口径" }).count(), 1);
      assert.equal(await box.inputValue(), "这句还没发");
    };
    await stays("OWN_SESSION_CONTINUED_BUSY", "它正跑着一轮。等它这一轮完，或者先停下。", "它正跑着一轮。等它这一轮完，或者先停下。");
    await stays("UNREACHABLE", "连不上服务。", "没收到回话。再按一次，不会建出两个。");
    // The link is down by then: nothing is sent, and the numbers stay all the same.
    await stays("OFFLINE", "现在连不上服务，没有做。", "现在连不上服务，没有做。");
    await page.evaluate(() => { (window as any).refusal = null; });
    await carryOn(page);
    await goneOn(page);
    const asked = (await sent("own.create")).map((item: any) => item.create);
    assert.equal(asked.length, 4);
    for (const key of ["operationId", "id", "messageId"]) assert.equal(new Set(asked.map((create: any) => create[key])).size, 1, key);
  });

  await t.test("one that was made after all is gone into and not made again; one already over is left, and another asked for", async t => {
    for (const [there, creates] of [["open", 1], ["ended", 2]] as const) {
      const { page, sent } = await open(t, dist, { chat: replied(), resources: holding(changeable()) });
      await carrying(page);
      await enter(page, "核对口径");
      await page.getByRole("textbox", { name: "给它发消息" }).fill("这句还没发");
      await page.evaluate(() => { (window as any).refusal = { ok: false, error: { code: "UNREACHABLE", message: "连不上服务。" } }; });
      await carryOn(page);
      await page.getByRole("alert").filter({ hasText: "没收到回话" }).waitFor({ timeout: 5_000 });
      await page.evaluate((state: string) => { (window as any).refusal = null; (window as any).there = state; }, there);
      await carryOn(page);
      await goneOn(page);
      const asked = (await sent("own.create")).map((item: any) => item.create);
      assert.equal(asked.length, creates, there);
      if (creates === 2) assert.notEqual(asked[0].id, asked[1].id);
      await page.waitForFunction(() => (document.querySelector("textarea[data-composer]") as HTMLTextAreaElement | null)?.value === "这句还没发", undefined, { timeout: 5_000 });
    }
  });

  await t.test("a press the version before did not get an answer to is asked about first, and not made again", async t => {
    const one = changeable() as any, left = { operationId: uuid(901), id: uuid(902), messageId: uuid(903) };
    const { page, sent } = await open(t, dist, { chat: replied(), resources: holding(one), drafts: { [`carried:${one.id}`]: JSON.stringify(left) } });
    await carrying(page);
    await page.evaluate(() => { (window as any).there = "open"; });
    await enter(page, "核对口径");
    await carryOn(page);
    await goneOn(page);
    assert.equal((await sent("own.create")).length, 0);
    assert.equal((await sent("own.find")).at(-1).id, left.id);
  });

  await t.test("pressed again from where it came, the one carried over is opened and none is made; once it is over another is", async t => {
    const { page, sent } = await open(t, dist, { chat: replied(), resources: holding(changeable()) });
    await carrying(page);
    const again = async () => {
      await enter(page, "核对口径");
      await page.getByRole("heading", { name: "接着核对口径" }).waitFor({ state: "detached", timeout: 5_000 });
      await carryOn(page);
      await goneOn(page);
    };
    const stands = (state: string) => page.evaluate((to: string) => { (window as any).there = to; }, state);
    const creates = async () => (await sent("own.create")).map((item: any) => item.create);
    await enter(page, "核对口径");
    await carryOn(page);
    await goneOn(page);
    // Being made, open, put aside, or on its way to an end it has not come to: that is the one.
    for (const there of ["preparing", "open", "kept", "ending"]) {
      await stands(there);
      await again();
      assert.equal((await creates()).length, 1, there);
    }
    assert.equal((await sent("own.find")).at(-1).id, (await creates())[0].id);
    // Over, or never built after it was gone into: another is asked for, under numbers of its own.
    for (const [n, there] of [[2, "ended"], [3, "failed"]] as const) {
      await stands(there);
      await again();
      assert.equal((await creates()).length, n, there);
    }
    assert.equal(new Set((await creates()).map((create: any) => create.id)).size, 3);
  });

  await t.test("no new one is offered without another company's model or without code; one the engine cannot change over to is offered one", async t => {
    const oneCompany = offers([{ model: "m", name: "示例模型", runtime: "claude", default: true, efforts: ["low", "medium"], defaultEffort: "medium" },
      { model: "s", name: "小模型", runtime: "claude", default: false, efforts: ["low"], defaultEffort: "low" }]);
    for (const [one, models] of [[changeable(), oneCompany], [changeable({ repository: null, mode: "talk", branch: null }), both]] as const) {
      const { page } = await open(t, dist, { chat: chat(), resources: holding(one, models) });
      await enter(page, "核对口径");
      await opener(page).click();
      assert.deepEqual(await parts(page, "menuitem"), ["示例模型*", "小模型"]);
    }
    const why = "没换成：引擎要先让旧型号整理前面的话，旧型号没额度了";
    const stuck = changeable({ modelProblem: why, modelRefused: { model: { model: "s", name: "小模型", runtime: "claude" }, effort: "low", code: "OWN_SESSION_OLD_MODEL_SPENT" } }) as any;
    const { page, sent } = await open(t, dist, { chat: chat(), resources: holding(stuck, oneCompany) });
    await carrying(page);
    await enter(page, "核对口径");
    await page.getByText(why).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: goingOn }).click();
    await goneOn(page);
    const [{ create }] = await sent("own.create");
    assert.deepEqual([create.model, create.effort, create.continues], ["s", "low", stuck.id]);
  });

  await t.test("who answers keeps inside the box however narrow it is, and lies over none of its buttons", async t => {
    const next = { model: { model: "s", name: "小模型", runtime: "claude" }, effort: null };
    const busy = chatOf([words("q", "看一下")], [turn()], { session: "working" });
    // Nothing else to pick and a change that waits: it is said, and there is nothing to press.
    const nothingElse = offers([{ model: "s", name: "小模型", runtime: "claude", default: true, efforts: ["low"], defaultEffort: "low" }]);
    for (const [said, activity, models] of [["idle", "idle", both], ["at work", "working", both], ["only said", "idle", nothingElse], ["only said, at work", "working", nothingElse]] as const) {
      const { page } = await open(t, dist, { chat: activity === "working" ? busy : chat(), resources: { ...holding(changeable({ activity, next }), models), [`resource:interjectable:${sessionId}`]: read({ can: true }) } });
      await enter(page, "核对口径");
      await page.getByText("下一轮起").waitFor({ timeout: 5_000 });
      if (activity === "working") await page.getByRole("button", { name: "停下" }).waitFor({ timeout: 5_000 });
      const form = page.locator("form").filter({ has: page.getByRole("textbox", { name: "给它发消息" }) });
      for (const wanted of [900, 700, 560, 476, 400, 320, 285, 250]) {
        await form.evaluate((element: HTMLElement, to: number) => { element.style.width = `${to}px`; element.style.flex = "none"; }, wanted);
        assert.ok(await form.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), `${said} at ${wanted} something is wider than the box`);
        const wrong = await form.evaluate((element: HTMLElement) => {
          const group = element.querySelector('[role="group"][aria-label="谁在答"]')!, box = element.querySelector('[class~="@container"]')!.getBoundingClientRect();
          const others = [...element.querySelectorAll<HTMLElement>("button")].filter(other => !group.contains(other));
          return [...group.querySelectorAll<HTMLElement>(":scope > *, :scope > button > *")].flatMap(part => {
            const at = part.getBoundingClientRect(), holder = part.parentElement!.getBoundingClientRect();
            const out = !at.width || at.left < box.left - 0.5 || at.right > box.right + 0.5 || at.left < holder.left - 0.5 || at.right > holder.right + 0.5 ? [`${part.textContent} out`] : [];
            return out.concat(others.filter(other => { const by = other.getBoundingClientRect(); return at.left < by.right - 0.5 && by.left < at.right - 0.5 && at.top < by.bottom - 0.5 && by.top < at.bottom - 0.5; })
              .map(other => `${part.textContent} over ${other.getAttribute("aria-label") ?? other.textContent}`));
          });
        });
        assert.deepEqual(wrong, [], `${said} at ${wanted}`);
        // With room, what is pressed is one line.
        if (wanted >= 900 && models === both) assert.equal(Math.round((await opener(page).boundingBox())!.height), 32, `${said} at ${wanted} folded`);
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
    const plain = offers([{ model: "m", name: "示例模型", runtime: "claude", default: true }]);
    // Another company takes a new Session, and that takes code to go on with.
    const talking = changeable({ repository: null, mode: "talk", branch: null });
    const two = offers([{ model: "m", name: "示例模型", runtime: "claude", default: true }, { model: "n", name: "另一家的", runtime: "codex", default: false }]);
    for (const [one, models] of [[session(5, "核对口径"), both], [changeable(), plain], [talking, two]] as const) {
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

  await t.test("the box says who answers; while it works and something is typed both ways are out, Enter takes the lit one and ⌘Enter the other", async t => {
    const { page, sent } = await open(t, dist, { chat: working, resources: boxed(true) });
    await enter(page, "核对口径");
    const who = page.getByRole("group", { name: "谁在答" });
    assert.equal((await who.innerText()).replace(/\s+/g, " ").trim(), "Claude Code 示例模型 高");
    // Said, not to be pressed.
    assert.equal(await who.getByRole("button").count(), 0);
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await box.fill("顺便看看登出");
    await way(page, "插进这一轮").and(page.getByRole("radio", { checked: true })).waitFor({ timeout: 5_000 });
    assert.equal(await way(page, "这轮完了再说").isChecked(), false);
    await box.press("Enter");
    await box.fill("再看看登录");
    await box.press("Meta+Enter");
    assert.deepEqual((await sent("chat.send")).map(item => item.whenBusy), ["interject", "queue"]);
    // Sent the other way once: the lit one is as it was, and nothing was written down.
    await box.fill("完了再跑一遍");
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
    await box.fill("接着说");
    assert.equal(await way(page, "这轮完了再说").isChecked(), true);
  });

  await t.test("what was chosen last is what is lit when the app comes up again", async t => {
    const { page, sent } = await open(t, dist, { chat: working, resources: boxed(true), places: { composer: "queue" } });
    await enter(page, "核对口径");
    const box = page.getByRole("textbox", { name: "给它发消息" });
    await box.fill("顺便看看登出");
    await way(page, "这轮完了再说").and(page.getByRole("radio", { checked: true })).waitFor({ timeout: 5_000 });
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
      const box = page.getByRole("textbox", { name: "给它发消息" });
      await box.fill("顺便看看登出");
      await way(page, "这轮完了再说").waitFor({ timeout: 5_000 });
      assert.equal(await ways(page).getByRole("radio").count(), 1);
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
    await page.getByRole("textbox", { name: "给它发消息" }).fill("看看");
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
      // Nothing goes to a line of its own (board 145): the box would grow as the first word is written.
      const clip = (await page.getByRole("button", { name: "带图或文件" }).boundingBox())!;
      assert.ok(Math.abs(send.y + send.height / 2 - (clip.y + clip.height / 2)) < 4, `at ${wanted} the clip left the line of send`);
      for (const [name, short, key] of [["插进这一轮", "插进去", "⏎"], ["这轮完了再说", "排着", "⌘⏎"]] as const) {
        const radio = way(page, name);
        // With room, the whole name and its key; without, a word of its own and nothing else. Pointed at, both are said either way.
        assert.equal((await radio.innerText()).replace(/\s+/g, ""), wanted >= 470 ? `${name}${key}` : short, `at ${wanted}`);
        assert.equal(await radio.locator("svg").isVisible(), wanted >= 470, `at ${wanted} the sign of ${name}`);
        assert.equal(await radio.getAttribute("title"), `${name} ${key}`);
        assert.equal((await radio.boundingBox())!.height, 32, `at ${wanted} ${name} folded`);
      }
      // While there is a choice of how to send, it stands where who answers does.
      assert.equal(await page.getByRole("group", { name: "谁在答" }).count(), 0);
    }
  });

  await t.test("in the windows it was tried in, each way is a word one can read: a short one where the right side squeezes the box", async t => {
    for (const [window, height, enlarged, squeezed] of [[1440, 900, true, true], [1000, 700, false, true], [760, 480, false, false]] as const) {
      const { page } = await open(t, dist, { chat: working, resources: boxed(true) });
      await enter(page, "核对口径");
      // The right side of a session of one's own is open until it is closed.
      await page.getByRole("region", { name: "现场" }).waitFor({ timeout: 5_000 });
      if (enlarged) await page.getByRole("button", { name: "放大右半边" }).click();
      await page.setViewportSize({ width: window, height });
      // Under 888 the page draws itself again as one row of tabs: the words are read once it has.
      if (window < 888) await page.getByRole("tab", { name: "对话", selected: true }).waitFor({ timeout: 5_000 });
      await page.getByRole("textbox", { name: "给它发消息" }).fill("看看");
      await way(page, "插进这一轮").waitFor({ timeout: 5_000 });
      await stood(page);
      const form = page.locator("form").filter({ has: page.getByRole("textbox", { name: "给它发消息" }) });
      assert.ok(await form.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth), `at ${window} something is wider than the box`);
      for (const [name, short] of [["插进这一轮", "插进去"], ["这轮完了再说", "排着"]] as const)
        assert.equal((await way(page, name).innerText()).trim().split("\n")[0], squeezed ? short : name, `at ${window}`);
      const send = (await page.getByRole("button", { name: "发送" }).boundingBox())!, halt = (await page.getByRole("button", { name: "停下" }).boundingBox())!;
      assert.ok(Math.abs(send.y + send.height / 2 - (halt.y + halt.height / 2)) < 4, `at ${window} stop and send are not on one line`);
      assert.ok(send.x >= 0 && send.x + send.width <= window, `at ${window} send is out of the window`);
    }
  });

  // Under a stop, what is said of a command it had running is the service's word: that it runs, or that it could not tell. Nothing is made of the rest.
  await t.test("a command of a stopped Turn is said to run only where the service says so, and to maybe run only where it could not tell", async t => {
    const cut = { ...step(1), nativeKind: "commandExecution", preview: "npm test", state: "interrupted", exitCode: null };
    // A step that had ended when the Turn was stopped is not what may still run.
    const done = { ...step(1), nativeKind: "commandExecution", preview: "git status", state: "completed", exitCode: 0 };
    const changes = (reason: string) => ({ range: "turn", base: null, branch: null, files: [], truncated: false, asOf: at(3), tree: null, unavailable: null, undo: { available: false, reason, restore: null } });
    const runs = "它开的命令还在跑：node（进程 123）。停掉以后才能撤销或恢复。";
    for (const [last, reason, said] of [
      [cut, runs, "它开的命令还在跑"],
      [cut, "没看清它开的命令停没停，先不给撤销，过一会儿再看", "它开的命令可能还在跑"],
      [cut, "这一轮没有改文件", null],
      [cut, "只有自己开的会话能撤销", null],
      [done, runs, "它开的命令还在跑"],
      [done, "没看清它开的命令停没停，先不给撤销，过一会儿再看", null],
    ] as const) {
      const { page } = await open(t, dist, { chat: chatOf([words("q", "跑一下"), last], [turn({ state: "interrupted" })]), resources: own, sceneReads: { "changes:turn": changes(reason) } });
      await enter(page, "核对口径");
      await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.range === "turn"), undefined, { timeout: 5_000 });
      await stood(page);
      if (said) await page.getByRole("status").filter({ hasText: said }).waitFor({ timeout: 5_000 });
      else assert.equal(await page.getByText(/还在跑/).count(), 0, reason);
      assert.equal(await page.getByRole("status").filter({ hasText: /npm test|git status|全部测试/ }).count(), 0, "which command still runs is not said");
      // Where it stopped, the command is told by what it does.
      await page.getByRole("region", { name: "这一轮停了" }).getByText(last === cut ? "停在跑全部测试，没跑完" : "停在跑完 git status 以后", { exact: true }).waitFor({ timeout: 3_000 });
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


  await t.test("in a small window a row under 接着做 keeps its name, the branch gives way first, and nothing stands out of the frame", async t => {
    const name = "把退款记录按天导出成表格", long = "fix/export-the-refund-records-day-by-day";
    // The third has no repository: its column of the branch stays, so that what comes after it is where it is in the others.
    const all = read([session(1, name, { branch: long, waitingYou: true, changes: { files: 12, added: 340, removed: 25 } }), session(2, name, { branch: long, activity: "working" }),
      session(3, "聊聊", { mode: "talk", repository: null, branch: null })]);
    const { page } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { ...starting, "resource:ownSessions": all } });
    await page.keyboard.press("Meta+n");
    const list = page.getByRole("region", { name: "接着做" }), rows = list.getByRole("button");
    await rows.first().waitFor({ timeout: 5_000 });
    for (const width of [760, 800, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      await page.waitForTimeout(200);
      const frame = (await list.boundingBox())!, columns = new Set<string>();
      for (const row of await rows.all()) {
        // The dot, the name, the branch, what changed, where it stands.
        const [, title, branch, changed, state] = await Promise.all((await row.locator(":scope > span").all()).map(async one => (await one.boundingBox())!));
        columns.add([branch!.x, changed!.x, state!.x].join());
        assert.ok(title!.width >= 90, `at ${width} the name has ${title!.width}`);
        assert.ok(state!.x + state!.width <= frame.x + frame.width, `at ${width} what stands at the right is out of the frame`);
        assert.ok(width < 1280 || branch!.width >= 199, `at ${width} the branch has ${branch!.width} of its column though there is room`);
      }
      assert.equal(columns.size, 1, `at ${width} the columns of the rows do not line up`);
    }
  });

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

  await t.test("levels not read yet are asked for on coming here and three times more, and no more once they are there", async t => {
    const unread = offers([{ model: "m", name: "示例模型", runtime: "claude", default: true }]);
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: holding(changeable(), unread) });
    const asked = async () => (await sent("resource.refresh")).filter(item => item.ref.name === "ownOptions").length;
    const askedTimes = (times: number) => page.waitForFunction((wanted: number) =>
      (window as any).sent.filter((item: any) => item[0] === "resource.refresh" && item[1].ref.name === "ownOptions").length === wanted, times, { timeout: 5_000 });
    await enter(page, "核对口径");
    await askedTimes(1);
    for (const times of [2, 3, 4]) { await page.clock.runFor(5_000); await askedTimes(times); }
    await page.clock.runFor(30_000);
    assert.equal(await asked(), 4);
    // Come here again, and they are read this time: the step can be picked, and nothing more is asked.
    await toToday(page);
    await enter(page, "核对口径");
    await askedTimes(5);
    await push(page, "resource:ownOptions", both);
    await opener(page).waitFor({ timeout: 5_000 });
    await page.clock.runFor(30_000);
    assert.equal(await asked(), 5);
    // The new session page asks as well, for the model it has in hand. Left the session first: it would ask at once itself.
    await toToday(page);
    await push(page, "resource:ownOptions", unread);
    await page.keyboard.press("Meta+n");
    await page.getByRole("heading", { name: "新会话" }).waitFor({ timeout: 5_000 });
    // 环环 stands on the box before anything is said (board 145).
    await page.locator("[data-dock]").getByText("等你开口", { exact: true }).waitFor({ timeout: 5_000 });
    await askedTimes(6);
    await push(page, "resource:ownOptions", both);
    await page.getByRole("button", { name: /^模型：/ }).click();
    await page.getByText("想多深").waitFor({ timeout: 5_000 });
    await page.clock.runFor(30_000);
    assert.equal(await asked(), 6);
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
    // The chosen step is grey, not blue: colour is for state (canvas board 103).
    assert.equal(await page.getByRole("menuitemradio", { name: "中", exact: true }).evaluate((part: Element) => getComputedStyle(part).backgroundColor), "rgb(54, 57, 64)");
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
  });

  await t.test("in a small window the buttons of a new session keep clear of each other, and the model keeps its name", async t => {
    const stepped = read({ ...offered([{ id: "r", name: "示例仓库", defaultBranch: "main" }]).data, models: [
      { model: "m", name: "示例模型", runtime: "claude", default: true, efforts: ["low", "medium", "high"], defaultEffort: "high" }] });
    const long = "fix/the-line-under-the-changes-says-whether-the-check-passed";
    const { page } = await open(t, dist, { chat: chat(), resources: { ...starting, "resource:ownOptions": stepped } });
    await page.evaluate((branch: string) => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => { const reply = await request(name, input); return name === "own.branches" ? { ok: true, value: [{ name: branch, lastAt: "2025-12-31T02:00:00Z", checkedOutAt: null }] } : reply; };
    }, long);
    await page.keyboard.press("Meta+n");
    const model = page.getByRole("button", { name: /^模型：/ }), how = page.getByRole("button", { name: /^怎么开：/ }), send = page.getByRole("button", { name: "发送" });
    const repository = page.getByRole("button", { name: /^仓库：/ });
    const clear = async (said: string) => {
      for (const width of [760, 800, 920]) {
        await page.setViewportSize({ width, height: 560 });
        const spilled = await model.evaluate((button: HTMLElement) => {
          const edge = button.getBoundingClientRect();
          return [...button.querySelectorAll<HTMLElement>(":scope > *")].filter(part => { const at = part.getBoundingClientRect(); return at.left < edge.left - 0.5 || at.right > edge.right + 0.5; }).map(part => part.textContent);
        });
        assert.deepEqual(spilled, [], `${said} at ${width} out of the button of the model`);
        const [left, before, own, after] = [(await repository.boundingBox())!, (await how.boundingBox())!, (await model.boundingBox())!, (await send.boundingBox())!];
        const stuck = await repository.evaluate((button: HTMLElement) => {
          const edge = button.getBoundingClientRect();
          // Cut by the box that holds it, which hides what spills, counts as out: its own rectangle stays inside the button.
          return [...button.querySelectorAll<SVGElement>("svg")].filter(part => { const at = part.getBoundingClientRect(), held = part.closest(".overflow-hidden")?.getBoundingClientRect() ?? edge; return at.left < Math.max(edge.left, held.left) - 0.5 || at.right > Math.min(edge.right, held.right) + 0.5; }).length;
        });
        assert.equal(stuck, 0, `${said} at ${width} out of the button of the repository`);
        assert.ok(left.x + left.width <= before.x + 0.5, `${said} at ${width} the repository lies over 怎么开`);
        const card = (await page.getByRole("textbox", { name: "第一句话" }).locator("..").boundingBox())!;
        assert.ok(after.x + after.width <= card.x + card.width - 8, `${said} at ${width} 发送 is pushed out of the box`);
        assert.ok(before.x + before.width <= own.x + 0.5 && own.x + own.width <= after.x + 0.5, `${said} at ${width} the buttons lie over one another`);
        assert.ok(await model.getByText("示例模型", { exact: true }).evaluate((part: HTMLElement) => part.scrollWidth <= part.clientWidth), `${said} at ${width} the name of the model is cut`);
      }
    };
    await model.waitFor({ timeout: 5_000 });
    await clear("a new branch");
    await how.click();
    await page.getByRole("menuitem", { name: /接着已有的分支改/ }).press("Enter");
    await page.getByRole("menuitem", { name: /fix\/the-line/ }).press("Enter");
    await page.getByRole("button", { name: `怎么开：接着 ${long} 改` }).waitFor({ timeout: 5_000 });
    await clear("a long branch");
  });

  await t.test("with a long model and a long repository in a small window, the repository gives way to its icon and 怎么开 keeps a width to be read", async t => {
    const name = "the-shop-front-and-everything-behind-the-counter", wordy = "名字特别长的示例型号 Max 长上下文预览版";
    const stepped = read({ ...offered([{ id: "r", name, defaultBranch: "main" }]).data, models: [
      { model: "m", name: wordy, runtime: "claude", default: true, efforts: ["low", "medium", "high"], defaultEffort: "high" }] });
    const { page } = await open(t, dist, { chat: chat(), resources: { ...starting, "resource:ownOptions": stepped } });
    await page.keyboard.press("Meta+n");
    const repository = page.getByRole("button", { name: `仓库：${name}` }), how = page.getByRole("button", { name: /^怎么开：/ });
    const model = page.getByRole("button", { name: /^模型：/ }), send = page.getByRole("button", { name: "发送" });
    await model.waitFor({ timeout: 5_000 });
    for (const width of [760, 800]) {
      await page.setViewportSize({ width, height: 560 });
      const [first, second, third, last] = [(await repository.boundingBox())!, (await how.boundingBox())!, (await model.boundingBox())!, (await send.boundingBox())!];
      assert.ok(second.width >= 90, `at ${width} 怎么开 is ${second.width} wide`);
      assert.ok(first.width <= 48, `at ${width} the repository is ${first.width} wide`);
      assert.ok(first.x + first.width <= second.x + 0.5 && second.x + second.width <= third.x + 0.5 && third.x + third.width <= last.x + 0.5, `at ${width} the buttons lie over one another`);
      assert.ok((await model.getByText(wordy, { exact: true }).boundingBox())!.width >= 30, `at ${width} the name of the model is squeezed out`);
      const card = (await page.getByRole("textbox", { name: "第一句话" }).locator("..").boundingBox())!;
      assert.ok(last.x + last.width <= card.x + card.width - 8, `at ${width} 发送 is pushed out of the box`);
      const spilled = await model.evaluate((button: HTMLElement) => {
        const edge = button.getBoundingClientRect();
        return [...button.querySelectorAll<HTMLElement>(":scope > *")].filter(part => { const at = part.getBoundingClientRect(); return at.left < edge.left - 0.5 || at.right > edge.right + 0.5; }).map(part => part.textContent);
      });
      assert.deepEqual(spilled, [], `at ${width} out of the button of the model`);
      assert.ok(await model.getByText("Claude Code", { exact: true }).evaluate((mark: HTMLElement) => mark.scrollHeight <= mark.clientHeight), `at ${width} the company's name is broken in two`);
    }
    // Where there is room the repository says its name again.
    await page.setViewportSize({ width: 1280, height: 640 });
    assert.ok((await repository.boundingBox())!.width > 100);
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
    // The menu hands the focus back to its button a moment after it has shut: Enter pressed before that lands on the button and opens it again.
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("模型："));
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
});
