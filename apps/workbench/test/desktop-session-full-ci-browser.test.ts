// The desktop client's sessions of one's own when no more may be open, clicked in a real browser: the ones that can be ended, listed where that
// is said, and what was to be sent going once one has let go of its place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, read, open, pages, push } from "./desktop-pages-harness";
import { chat, options, session, enter, offered } from "./desktop-session-fixtures";

const said = "最多同时开 5 个，先结束或者留着一个。";
const clean = { changes: { files: 0, added: 0, removed: 0 }, unpushed: 0, checks: null, services: [], terminals: [], tree: "abc",
  unbranched: 0, unsent: [], ignored: { names: [], more: 0, partial: [] }, unread: [] };
const changed = { ...clean, changes: { files: 3, added: 24, removed: 9 } };
const old = session(1, "放了很久的", { lastAt: "2025-12-01T02:00:00Z" });
const dirty = session(2, "改到一半的", { lastAt: "2025-12-10T02:00:00Z", changes: { files: 3, added: 24, removed: 9 } });
const busy = session(3, "正在干活的", { lastAt: "2025-12-20T02:00:00Z", activity: "working" });
const coming = session(4, "还在建的", { lastAt: "2025-12-30T02:00:00Z", state: "preparing" });
const aside = session(5, "先放下的", { state: "kept" });
const gone = session(6, "结束了的", { state: "ended" });
const listed = [coming, busy, dirty, old, aside, gone];
const resources = { "resource:ownOptions": offered([{ id: "r", name: "示例仓库", defaultBranch: "main" }]), "resource:ownSessions": read(listed) };
/** The list again, with one of them as it now is. */
const now = (id: string, more: Record<string, unknown>) => read(listed.map(item => item.id === id ? { ...item, ...more } : item));

/**
 * The service's side: no more may be made or taken up while `window.full`; what stands in each session is `window.stands` of its ID, else
 * nothing; ending one answers with it in `window.left` state, "ending" unless said.
 */
const service = (page: any, stands: Record<string, unknown> = {}) => page.evaluate(([nothing, standing, made, sessions, words]: any) => {
  const app = window as any, bridge = app.evoloop, request = bridge.request;
  app.full = true; app.stands = standing;
  const refused = { ok: false, error: { code: "TOO_MANY_SESSIONS", message: words } };
  bridge.request = async (name: string, input: any) => {
    const reply = await request(name, input);
    if (name === "own.create") return app.full ? refused : { ok: true, value: { ...made, id: input.create.id } };
    if (name === "own.resume") return app.full ? refused : { ok: true, value: { ...sessions.find((item: any) => item.id === input.id), state: "open" } };
    // Held until the test lets it through, where it says so.
    if (name === "own.ending") return app.slow ? new Promise(done => { app.looked = () => done({ ok: true, value: app.stands[input.id] ?? nothing }); }) : { ok: true, value: app.stands[input.id] ?? nothing };
    if (name !== "own.end") return reply;
    if (app.silent) return { ok: false, error: { code: "UNREACHABLE", message: "连不上服务。" } };
    if (app.moved) return { ok: false, error: { code: "CHANGES_MOVED", message: "停下前它又改了东西。" } };
    const one = sessions.find((item: any) => item.id === input.id);
    return { ok: true, value: { ...one, state: input.end.how === "keep" ? "kept" : "ending", version: input.end.expectedVersion + 1 } };
  };
}, [clean, stands, session(20, "金额换行了", { state: "preparing", firstMessage: { messageId: uuid(2), text: "金额换行了，修一下" } }), listed, said]);

const free = (page: any) => page.evaluate(() => { (window as any).full = false; });

test("the desktop pages: no more sessions may be open", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  /** On the new page, the words sent and refused. */
  const refused = async (stands: Record<string, unknown> = {}) => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources });
    await service(page, stands);
    await page.keyboard.press("Meta+n");
    const box = page.getByRole("textbox", { name: "第一句话" });
    await box.fill("金额换行了，修一下");
    await box.press("Enter");
    const full = page.getByRole("region", { name: "开满了" });
    await full.waitFor({ timeout: 5_000 });
    const end = (title: string) => full.getByRole("button", { name: `结束：${title}` });
    return { page, sent, box, full, end };
  };

  await t.test("the ones that hold a place are listed, longest untouched first; one press ends one that loses nothing, and the words go once it is over", async tt => {
    const { page, sent, box, full, end } = await refused();
    assert.equal(await full.getByRole("alert").innerText(), said);
    assert.deepEqual((await full.getByRole("listitem").allInnerTexts()).map((item: string) => item.split("\n")[0]), ["放了很久的", "改到一半的", "正在干活的", "还在建的"]);
    assert.deepEqual([await end("放了很久的").isDisabled(), await end("还在建的").isDisabled()], [false, true]);
    await end("放了很久的").click();
    await full.getByRole("listitem").filter({ hasText: "放了很久的" }).filter({ hasText: "正在结束" }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("own.end")).map((asked: any) => [asked.id, asked.end.how, asked.end.expectedTree, asked.end.expectedVersion]), [[old.id, "plain", "abc", 1]]);
    assert.equal(await page.getByRole("dialog").count(), 0);
    // Not over yet: the place is still taken, and nothing is sent.
    assert.equal((await sent("own.create")).length, 1);
    assert.equal(await box.inputValue(), "金额换行了，修一下");
    await free(page);
    await push(page, "resource:ownSessions", now(old.id, { state: "ended", version: 3 }));
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    const [first, second, ...more] = await sent("own.create");
    assert.deepEqual([second.create, more.length], [first.create, 0], "the same request again, once");
  });

  await t.test("where the service says how many may be open, only that is said, the buddy says to end one, and no lines taken away are written as none", async t => {
    const offers = resources["resource:ownOptions"] as any;
    const added = session(7, "只加了字的", { changes: { files: 1, added: 21, removed: 0 } });
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": { ...offers, data: { ...offers.data, maxOpen: 5 } }, "resource:ownSessions": read([added]) } });
    await service(page);
    await page.keyboard.press("Meta+n");
    const box = page.getByRole("textbox", { name: "第一句话" });
    await box.fill("金额换行了，修一下");
    await box.press("Enter");
    const full = page.getByRole("region", { name: "开满了" });
    await full.waitFor({ timeout: 5_000 });
    assert.equal(await full.getByRole("alert").innerText(), "最多同时开 5 个。");
    await page.getByRole("status").filter({ hasText: "开满了，先结束一个" }).waitFor({ timeout: 3_000 });
    const item = (await full.getByRole("listitem").allInnerTexts())[0]!;
    assert.match(item, /\+21/);
    assert.doesNotMatch(item, /−0/);
  });

  await t.test("one that would lose something is asked about, and nothing is sent by the press", async () => {
    const { page, sent, box, end } = await refused({ [dirty.id]: changed });
    await end("改到一半的").click();
    const dialog = page.getByRole("dialog", { name: "结束前，这些改动怎么办" });
    await dialog.getByRole("button", { name: /提交并创建 PR/ }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.end")).length, 0);
    // Shut without a choice: it is as it was.
    await dialog.getByRole("button", { name: "关闭" }).click();
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual([await box.inputValue(), (await sent("own.create")).length], ["金额换行了，修一下", 1]);
    // Put aside from the box, its place is free at once.
    await end("改到一半的").click();
    await free(page);
    await dialog.getByRole("button", { name: /先留着，下次接着改/ }).click();
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("own.end")).map((asked: any) => asked.end.how), ["keep"]);
  });

  await t.test("what is not a change of files is not lost by one press either", async () => {
    const helped = await refused();
    await push(helped.page, "resource:ownSessions", now(old.id, { helpersAtWork: true }));
    await helped.end("放了很久的").click();
    await helped.page.getByRole("dialog").waitFor({ timeout: 5_000 });
    assert.equal((await helped.sent("own.end")).length, 0, "a helper of its at work");
    await helped.page.close();
    for (const [what, stands] of Object.entries({
      "没推的提交": { ...clean, unpushed: 1 }, "不在分支上的提交": { ...clean, unbranched: 1 }, "排着的话": { ...clean, unsent: [{ messageId: uuid(5), text: "再看一下" }] },
      "忽略的文件": { ...clean, ignored: { names: [".env"], more: 0, partial: [] } }, "开着的终端": { ...clean, terminals: [{ id: "t", title: "终端" }] },
      "开着的开发服务": { ...clean, services: [{ pid: 1, name: "vite", port: 5173 }] }, "没读到开发服务": { ...clean, unread: ["services"] }, "没读到终端": { ...clean, unread: ["terminals"] },
      "没读到改动": { ...clean, changes: null }, "没读到忽略的文件": { ...clean, ignored: undefined }
    })) {
      const { page, sent, end } = await refused({ [old.id]: stands });
      await end("放了很久的").click();
      await page.getByRole("dialog").waitFor({ timeout: 5_000 });
      assert.equal((await sent("own.end")).length, 0, what);
      await page.close();
    }
    const { page, sent, end } = await refused();
    await end("正在干活的").click();
    await page.getByRole("dialog").waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.end")).length, 0, "one at work");
  });

  await t.test("one that set to work while what stands was read is asked about, and what moved by the time of ending is said", async () => {
    const { page, sent, full, end } = await refused();
    await page.evaluate(() => { (window as any).slow = true; });
    await end("放了很久的").click();
    await page.waitForFunction(() => !!(window as any).looked);
    await push(page, "resource:ownSessions", now(old.id, { activity: "working" }));
    await page.evaluate(() => { (window as any).slow = false; (window as any).looked(); });
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    assert.equal((await sent("own.end")).length, 0);
    await push(page, "resource:ownSessions", read(listed));
    await page.evaluate(() => { (window as any).moved = true; });
    await end("放了很久的").click();
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await full.getByRole("alert").filter({ hasText: "停下前它又改了东西。" }).waitFor({ timeout: 5_000 });
  });

  await t.test("an ending that got no answer is waited for all the same", async () => {
    const { page, sent, full, end } = await refused();
    await page.evaluate(() => { (window as any).silent = true; });
    await end("放了很久的").click();
    await full.getByRole("alert").filter({ hasText: "没收到回话" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.create")).length, 1);
    await free(page);
    await push(page, "resource:ownSessions", now(old.id, { state: "ended", version: 3 }));
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.create")).length, 2);
  });

  await t.test("refused once more after one has gone, the next one to go sends again", async () => {
    const { page, sent, full, end } = await refused();
    await end("放了很久的").click();
    await full.getByText("正在结束").waitFor({ timeout: 5_000 });
    await end("改到一半的").click();
    await full.getByText("正在结束").nth(1).waitFor({ timeout: 5_000 });
    // Still no place when the first is over: somebody else took it.
    await push(page, "resource:ownSessions", now(old.id, { state: "ended", version: 3 }));
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "own.create").length === 2, undefined, { timeout: 5_000 });
    await free(page);
    await push(page, "resource:ownSessions", read(listed.map(item => item.id === old.id || item.id === dirty.id ? { ...item, state: "ended", version: 3 } : item)));
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.create")).length, 3);
  });

  await t.test("words changed since are not sent by themselves; one that was not ended says why", async () => {
    const { page, sent, box, full, end } = await refused();
    await end("放了很久的").click();
    await full.getByText("正在结束").waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", now(old.id, { problem: "工作目录删不掉。", version: 3 }));
    await full.getByRole("alert").filter({ hasText: "工作目录删不掉。" }).waitFor({ timeout: 5_000 });
    await end("放了很久的").click();
    await full.getByText("正在结束").waitFor({ timeout: 5_000 });
    await box.fill("金额换行了，先别修");
    await free(page);
    await push(page, "resource:ownSessions", now(old.id, { state: "ended", version: 5 }));
    await full.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual([await box.inputValue(), (await sent("own.create")).length], ["金额换行了，先别修", 1]);
  });

  await t.test("taking up one put aside says the same, with the same list", async () => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { ...resources, "resource:ownOptions": options(true) } });
    await service(page);
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /先留着 1 个/ }).click();
    await enter(page, "先放下的");
    await page.getByRole("button", { name: "接着做" }).click();
    const full = page.getByRole("region", { name: "开满了" });
    await full.waitFor({ timeout: 5_000 });
    await full.getByRole("button", { name: "结束：放了很久的" }).click();
    await full.getByText("正在结束").waitFor({ timeout: 5_000 });
    assert.equal((await sent("own.resume")).length, 1);
    await free(page);
    await push(page, "resource:ownSessions", now(old.id, { state: "ended", version: 3 }));
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "own.resume").length === 2, undefined, { timeout: 5_000 });
    await full.waitFor({ state: "detached", timeout: 5_000 });
  });
});
