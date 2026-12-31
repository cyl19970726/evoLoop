// The desktop client's sessions of one's own, clicked in a real browser: ending them, what they say at the end of a turn, and after. The other half
// of desktop-session-ci-browser.test.ts, in a file of its own because the two together ran past what one file is given.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ownSessionPullRequestText } from "@evoloop/contracts/own-sessions";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push, stood, stopped, request } from "./desktop-pages-harness";
import { rowsAt } from "./helpers/text-rows";
import { chat, options, session, own, enter, remembered, offered, starting, making } from "./desktop-session-fixtures";

test("the desktop pages: sessions of one's own, ending them and after", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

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

  await t.test("只聊 is for the time it is picked: with a repository every new one starts with code", async t => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: starting });
    await making(page);
    // What was kept from before says 只聊: the repository and the model are taken from it, that is not.
    await remembered(page, { mode: "talk", repositoryId: "r", branch: null, model: "n" });
    await page.keyboard.press("Meta+n");
    const how = () => page.getByRole("button", { name: /^怎么开：/ }).getAttribute("aria-label");
    await page.getByRole("button", { name: "模型：另一个模型" }).waitFor({ timeout: 5_000 });
    assert.equal(await how(), "怎么开：另开一份代码改");
    await page.getByRole("button", { name: /^怎么开：/ }).click();
    await page.getByRole("menuitem", { name: "只看代码，不改" }).click();
    await page.getByRole("button", { name: /^怎么开：/ }).click();
    await page.getByRole("menuitem", { name: "只聊，不带代码" }).click();
    assert.equal(await how(), "怎么开：只聊，不带代码");
    const box = page.getByRole("textbox", { name: "第一句话" });
    await box.fill("厨房报价怎么比");
    await box.press("Enter");
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    const [created] = await sent("own.create");
    assert.deepEqual([created.create.mode, created.create.repositoryId], ["talk", undefined]);
    await page.keyboard.press("Meta+n");
    await page.getByRole("button", { name: /^怎么开：/ }).waitFor({ timeout: 5_000 });
    // The way with code picked before it is what the next one starts with.
    await page.waitForTimeout(300);
    assert.equal(await how(), "怎么开：只看代码，不改");
  });

  await t.test("a 只聊 that was sent and not answered is still 只聊 on coming back: sent again it is the same one", async t => {
    const sentBefore = { ids: { operationId: uuid(3), id: uuid(690), messageId: uuid(4) }, body: { text: "甲", mode: "talk", model: "m" } };
    const { page, sent } = await open(t, dist, { chat: chat(), resources: starting, drafts: { "new-session": "甲" } });
    await making(page);
    await remembered(page, { repositoryId: "r", model: "m", sent: sentBefore });
    await page.keyboard.press("Meta+n");
    await page.getByRole("button", { name: "怎么开：只聊，不带代码" }).waitFor({ timeout: 5_000 });
    await page.getByRole("textbox", { name: "第一句话" }).press("Enter");
    await page.getByRole("heading", { name: "金额换行了" }).waitFor({ timeout: 5_000 });
    const [again] = await sent("own.create");
    assert.deepEqual([again.create.id, again.create.mode], [uuid(690), "talk"]);
  });

  await t.test("after a 只聊 that got no answer, what is picked since stands, and other words start with code", async t => {
    const sentBefore = { ids: { operationId: uuid(3), id: uuid(690), messageId: uuid(4) }, body: { text: "甲", mode: "talk", model: "m" } };
    const come = async (words: string) => {
      const opened = await open(t, dist, { chat: chat(), resources: starting, drafts: { "new-session": words } });
      await making(opened.page);
      await remembered(opened.page, { repositoryId: "r", model: "m", sent: sentBefore });
      await opened.page.keyboard.press("Meta+n");
      await opened.page.getByRole("button", { name: "模型：示例模型" }).waitFor({ timeout: 5_000 });
      return opened.page;
    };
    const how = (page: any) => page.getByRole("button", { name: /^怎么开：/ }).getAttribute("aria-label");
    const other = await come("改一下金额");
    await other.waitForTimeout(300);
    assert.equal(await how(other), "怎么开：另开一份代码改");
    const page = await come("甲");
    await page.getByRole("button", { name: "怎么开：只聊，不带代码" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: /^怎么开：/ }).click();
    await page.getByRole("menuitem", { name: /另开一份代码改/ }).click();
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    await page.getByRole("textbox", { name: "第一句话" }).waitFor({ state: "detached", timeout: 5_000 });
    await page.keyboard.press("Meta+n");
    await page.getByRole("button", { name: "模型：示例模型" }).waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.equal(await how(page), "怎么开：另开一份代码改");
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
    await page.getByRole("menuitem", { name: "重试" }).click();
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

  await t.test("ended while a helper it opened still works, the buttons say that this is broken off", async t => {
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径", { helpersAtWork: true })]) } });
    await ends(page, standing);
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).click();
    const dialog = page.getByRole("dialog", { name: "结束前，这些改动怎么办" });
    for (const name of [/^打断，先留着/, /^打断并丢掉这些改动/]) await dialog.getByRole("button", { name }).waitFor({ timeout: 5_000 });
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

  await t.test("its pull request is said at the top; merged with nothing beside it, the checks are not; what can be made again is one line that opens", async t => {
    const merged = { pullRequest: { number: 7, url: "https://example.test/pull/7", state: "merged" } };
    const built = Array.from({ length: 14 }, (_, n) => `packages/p${n}/dist/`);
    const stands = { ...standing, changes: { files: 0, added: 0, removed: 0 }, checks: { command: "npm test", passed: false, staleSinceChange: false }, services: [], terminals: [],
      ignored: { names: [".env", ".local/shot.png", ...built], partial: [], more: 0 } };
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径", merged)]) } });
    await ends(page, stands);
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "结束会话" }).first().click();
    const dialog = page.getByRole("dialog"), list = dialog.getByRole("list", { name: "还在的" });
    await list.waitFor({ timeout: 5_000 });
    const rows = async () => (await list.innerText()).replace(/\s+/g, " ").trim();
    assert.equal(await rows(), "PR #7 合了 结束会删掉，不留底 .env .local/shot.png 编译和安装出来的 14 项，一般能重新生成");
    const fold = dialog.getByRole("button", { name: /编译和安装出来的 14 项/ });
    assert.equal(await dialog.getByText("packages/p13/dist/").count(), 0);
    await fold.click();
    await dialog.getByText("packages/p13/dist/").waitFor();
    assert.equal(await fold.getAttribute("aria-expanded"), "true");
    await dialog.getByRole("button", { name: "关闭" }).click();
    // Only what can be made again: one line, as high as the others.
    await ends(page, { ...stands, ignored: { names: built, partial: [], more: 0 } });
    await page.getByRole("button", { name: "结束会话" }).first().click();
    await list.waitFor({ timeout: 5_000 });
    assert.equal(await rows(), "PR #7 合了 编译和安装出来的 14 项会删掉，一般能重新生成");
    assert.deepEqual((await list.getByRole("listitem").evaluateAll((items: Element[]) => items.map(item => Math.round(item.getBoundingClientRect().height)))), [48, 49]);
    await dialog.getByRole("button", { name: "关闭" }).click();
    // What was not listed is not counted as made again, so the two are not one line.
    const none = { names: [], partial: [], more: 0 };
    const shows = async (given: unknown, expected: string) => {
      await ends(page, given);
      await page.getByRole("button", { name: "结束会话" }).first().click();
      await list.waitFor({ timeout: 5_000 });
      assert.equal(await rows(), expected);
      await dialog.getByRole("button", { name: "关闭" }).click();
    };
    await shows({ ...stands, ignored: { names: built, partial: [], more: 3 } }, "PR #7 合了 结束会删掉，不留底 另有 3 个没列出来 编译和安装出来的 14 项，一般能重新生成");
    // Merged with something left, or not known to be without: the checks stay.
    await shows({ ...stands, changes: { files: 2, added: 1, removed: 1 }, ignored: none }, "PR #7 合了 2 个文件，还没提交 +1 −1 检查 没过");
    await shows({ ...stands, unpushed: 1, ignored: none }, "PR #7 合了 1 个提交还没推 分支留着 检查 没过");
    await shows({ ...stands, changes: null, ignored: none }, "PR #7 合了 没提交的改动 没读到 检查 没过");
    // Not merged: said so, and the checks stay.
    for (const [version, state, said] of [[2, "closed", "关了，没合"], [3, "open", "还没合"]] as const) {
      await push(page, "resource:ownSessions", read([session(5, "核对口径", { pullRequest: { ...merged.pullRequest, state }, version })]));
      await shows({ ...stands, ignored: none }, `PR #7 ${said} 检查 没过`);
    }
  });

  await t.test("its pull request merged, the PR tab has the button the head of the page has, and it opens the same box", async t => {
    const merged = { pullRequest: { number: 7, url: "https://example.test/pull/7", state: "merged" } };
    const { page } = await open(t, dist, { chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径", merged)]) } });
    await ends(page, standing);
    await enter(page, "核对口径");
    const open_ = page.getByRole("button", { name: "打开右边" });
    if (await open_.count()) await open_.click();
    await page.getByRole("tab", { name: "PR" }).click();
    const tab = page.getByRole("region", { name: "PR" }), end = tab.getByRole("button", { name: "结束会话" });
    await end.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 5_000 });
    await dialog.getByRole("button", { name: "关闭" }).click();
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
    // Over, there is nothing left to end.
    await push(page, "resource:ownSessions", read([session(5, "核对口径", { ...merged, state: "ended", version: 2 })]));
    await end.waitFor({ state: "detached", timeout: 5_000 });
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
    const box = page.getByRole("dialog"), again = box.getByRole("button", { name: "重试" });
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
      "结束会删掉，不留底 .env 另有 3 个没列出来 编译和安装出来的 2 项，一般能重新生成"]) assert.ok(shown.includes(words), `${words} in ${shown}`);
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
    await panel.getByRole("button", { name: "再开一次 PR" }).click();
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
