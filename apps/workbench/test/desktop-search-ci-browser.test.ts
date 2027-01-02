import assert from "node:assert/strict";
import { test } from "node:test";
import { at, modulePath, open, pages, push, read, skip, taskId, uuid } from "./desktop-pages-harness";
import { options, session } from "./desktop-session-fixtures";
import { taskKit } from "./desktop-task-kit";
import { at as teamTime, itsSquads, itsWork } from "./desktop-team-day";

const kit = taskKit(), docId = uuid(520), revisionId = uuid(521);
const doc = { id: docId, title: "检查记录", status: "published", updatedAt: "2025-12-26T04:00:00Z" } as const;
const task = kit.detail();
const live = session(1, "检查退款记录", { waitingYou: true });
const ended = session(2, "写这周的周报", { firstWords: "每周五把这周的检查结果写成一段话", state: "ended" });
const kept = session(3, "先留着的检查", { state: "kept" });
const rowTitles = (dialog: any): Promise<string[]> => dialog.locator('[role="option"] > div > span:first-child').allInnerTexts();
const showSearch = async (page: any) => {
  await page.getByRole("button", { name: "搜索项目" }).click();
  const dialog = page.getByRole("dialog", { name: "搜索项目" });
  await dialog.waitFor({ timeout: 3_000 });
  return { dialog, box: dialog.getByRole("combobox") };
};
const toWork = async (page: any) => {
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click();
  await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "协作" }).click();
};
const answerWith = (page: any, matches: unknown[], counts: { task: number | null; document: number | null }, possiblyCapped?: Array<"task" | "document">) =>
  page.evaluate((result: unknown) => { (window as any).searchAnswer = (_query: string, done: (result: unknown) => void) => done(result); }, { matches, counts, possiblyCapped });
const titleHit = (n: number, title: string, state = "in_progress") => ({ kind: "task", id: uuid(n), title, state, closedAt: null });

test("desktop project search", { skip, timeout: 90_000 }, async t => {
  assert.ok(modulePath);
  const dist = await pages();
  await t.test("opens at 120 by 640, searches the first utterance, and keeps the keyboard selection when service titles arrive", async t => {
    const scene = kit.scene(task);
    const { page, sent } = await open(t, dist, {
      ...scene, searchCache: { recent: [], documents: [], tasks: [] }, clock: "2026-01-01T12:00:00Z",
      resources: { ...scene.resources, "resource:ownOptions": options(true), "resource:ownSessions": read([live, ended, kept]),
        [`resource:document:${docId}`]: read({ document: doc, current: { id: revisionId, format: "markdown", body: "只在正文里", author: "owner", createdAt: at(0) }, adopted: null }),
        "resource:docShelf": read({ tabs: { daily: [], spec: [], review: [], report: [], talk: [], manual: [], other: [] }, more: [] }) },
    });
    await page.evaluate(() => {
      (window as any).waitingSearches = {};
      (window as any).searchAnswer = (query: string, done: unknown) => { (window as any).waitingSearches[query] = done; };
    });
    const button = page.getByRole("button", { name: "搜索项目" }), dialog = page.getByRole("dialog", { name: "搜索项目" });
    const box = dialog.getByRole("combobox"), picked = dialog.locator('[aria-selected="true"]');
    await button.click();
    await dialog.getByRole("listbox", { name: "最近看过的" }).waitFor({ timeout: 3_000 });
    const frame = await dialog.locator(":scope > div").boundingBox();
    assert.deepEqual([frame.x, frame.y, frame.width], [320, 120, 640]);
    assert.ok(await box.evaluate((element: Element) => document.activeElement === element));

    await box.fill("旧字");
    await page.waitForFunction(() => !!(window as any).waitingSearches["旧字"]);
    await box.fill("检查");
    await dialog.getByText("每周五把这周的检查结果写成一段话", { exact: true }).waitFor({ timeout: 3_000 });
    assert.deepEqual(await rowTitles(dialog), [live.title, kept.title, ended.title]);
    assert.ok(await dialog.getByText("等你", { exact: true }).evaluate((element: Element) => element.classList.contains("text-warning")));
    await box.press("ArrowDown");
    await box.press("ArrowDown");
    const selected = await picked.boundingBox();
    await page.waitForFunction(() => !!(window as any).waitingSearches["检查"]);
    const documentHit = { kind: "document", id: docId, title: doc.title, published: true };
    const taskHit = { kind: "task", id: taskId, title: "检查交付", state: "in_progress" };
    await page.evaluate(({ task, doc }) => {
      (window as any).waitingSearches["旧字"]({ matches: [{ ...doc, title: "旧字" }], counts: { task: 0, document: 1 } });
      (window as any).waitingSearches["检查"]({ matches: [task, doc], counts: { task: 1, document: 1 } });
    }, { task: taskHit, doc: documentHit });
    await dialog.getByText(doc.title, { exact: true }).waitFor({ timeout: 3_000 });
    assert.deepEqual(await rowTitles(dialog), [live.title, kept.title, ended.title, taskHit.title, doc.title]);
    assert.match(await picked.innerText(), /写这周的周报/);
    assert.equal((await picked.boundingBox()).y, selected.y);
    assert.equal(await picked.locator("strong").textContent(), "检查");
    await box.press("Enter");
    await page.getByRole("heading", { name: ended.title }).waitFor({ timeout: 3_000 });
    assert.equal((await sent("search.visit")).at(-1).target.id, ended.id);
    await page.keyboard.press("Meta+k");
    await dialog.getByRole("listbox", { name: "最近看过的" }).waitFor();
    assert.equal((await rowTitles(dialog))[0], ended.title);

    // A service result opens the same reader as the document list does.
    await box.fill("检查");
    await page.waitForFunction(() => (window as any).sent.filter(([name, input]: any) => name === "search.titles" && input.query === "检查").length === 2);
    await page.evaluate(match => (window as any).waitingSearches["检查"]({ matches: [match], counts: { task: 0, document: 1 } }), documentHit);
    await dialog.getByRole("option", { name: /检查记录/ }).click();
    await page.getByRole("heading", { name: doc.title, level: 1 }).waitFor({ timeout: 3_000 });
    await button.click();
    await box.fill("导出");
    await dialog.getByRole("option", { name: /把导出改对/ }).click();
    await page.getByRole("heading", { name: task.task.title, level: 1 }).waitFor({ timeout: 3_000 });
  });

  await t.test("shows eight rows at a time, restores focus, searches offline, and fills a draft without sending", async t => {
    const many = Array.from({ length: 10 }, (_, index) => session(10 + index, `第 ${index + 1} 个检查`));
    const { page, sent } = await open(t, dist, {
      ...kit.scene(task), drafts: { "new-session": "原有草稿" }, searchCache: { recent: [], tasks: [], documents: [doc] },
      resources: { ...kit.scene(task).resources, "resource:ownOptions": options(true), "resource:ownSessions": read(many) },
    });
    await push(page, "link", { state: "offline" });
    const button = page.getByRole("button", { name: "搜索项目" }), dialog = page.getByRole("dialog", { name: "搜索项目" });
    await button.focus();
    await page.keyboard.press("Meta+k");
    const box = dialog.getByRole("combobox");
    await box.fill("检查");
    const list = dialog.getByRole("listbox"), scroll = list.locator("..");
    assert.deepEqual(await scroll.evaluate((element: HTMLElement) => [element.clientHeight, element.scrollHeight]), [284, 428]);
    for (let n = 0; n < 10; n++) await box.press("ArrowDown");
    assert.equal(await scroll.evaluate((element: HTMLElement) => element.scrollTop), 144);
    assert.match(await list.locator('[aria-selected="true"]').innerText(), /检查记录/);
    await box.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索项目", undefined, { timeout: 3_000 });
    await button.click();
    await dialog.waitFor();
    await page.mouse.click(5, 500);
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索项目", undefined, { timeout: 3_000 });
    await button.click();
    await box.fill("发票抬头");
    await dialog.getByRole("status").getByText("会话和团队里没找到，任务和文档没读到", { exact: true }).waitFor({ timeout: 2_000 });
    await dialog.getByRole("button", { name: "填进新会话" }).click();
    const draft = page.getByRole("textbox", { name: "第一句话" });
    await draft.waitFor();
    await page.waitForFunction(() => (document.activeElement as HTMLTextAreaElement)?.value === "原有草稿\n发票抬头");
    assert.deepEqual(await sent("search.titles"), []);
    assert.deepEqual(await sent("own.create"), []);
  });

  await t.test("a member or group leads to the team page for that result", async t => {
    const { page } = await open(t, dist, { ...kit.scene(task), ...itsSquads() });
    const button = page.getByRole("button", { name: "搜索项目" }), dialog = page.getByRole("dialog", { name: "搜索项目" });
    await button.click();
    await dialog.getByRole("combobox").fill("开发组");
    await dialog.getByRole("option", { name: /开发组/ }).click();
    await page.getByRole("heading", { name: "开发组", level: 1 }).waitFor({ timeout: 3_000 });
    await button.click();
    await dialog.getByRole("combobox").fill("开发乙");
    await dialog.getByRole("option", { name: /开发乙/ }).click();
    await page.getByRole("heading", { name: "开发乙", level: 1 }).waitFor({ timeout: 3_000 });
  });

  await t.test("the shortcut closes a dropdown before the search takes the first click", async t => {
    const { page } = await open(t, dist, kit.scene(task));
    const project = page.getByRole("button", { name: "示例项目" });
    await project.click();
    const menu = page.getByRole("menu");
    await menu.waitFor({ timeout: 2_000 });
    await page.keyboard.press("Meta+k");
    const dialog = page.getByRole("dialog", { name: "搜索项目" });
    await dialog.getByRole("button", { name: "关闭搜索" }).click({ timeout: 2_000 });
    assert.equal(await menu.count(), 0);
    await dialog.waitFor({ state: "detached", timeout: 2_000 });
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "示例项目", undefined, { timeout: 2_000 });
  });

  await t.test("dismissing a search opened from a preview restores that preview, while opening a result does not", async t => {
    const { page, sent } = await open(t, dist, kit.scene(task));
    const dialog = page.getByRole("dialog", { name: "搜索项目" }), box = dialog.getByRole("combobox");
    await page.evaluate(() => {
      (window as any).menuSearch(7);
      (window as any).menuSearch();
    });
    await dialog.waitFor({ timeout: 2_000 });
    await box.press("Escape");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "search.restore"), undefined, { timeout: 2_000 });
    assert.deepEqual(await sent("search.restore"), [{ focus: 7 }]);

    await page.evaluate(() => (window as any).menuSearch(8));
    await box.fill("导出");
    await dialog.getByRole("option", { name: /把导出改对/ }).waitFor({ timeout: 2_000 });
    await box.press("Enter");
    await page.getByRole("heading", { name: task.task.title, level: 1 }).waitFor({ timeout: 3_000 });
    assert.deepEqual(await sent("search.restore"), [{ focus: 7 }]);
  });

  await t.test("offline search includes tasks still visible in team work", async t => {
    const { page, sent } = await open(t, dist, { chat: kit.scene(task).chat, clock: teamTime("14:42"), ...itsWork() });
    await toWork(page);
    const title = "团队交接报错修复", row = page.getByRole("region", { name: "耽搁了", exact: true }).getByText(title, { exact: true });
    await row.waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "offline", since: teamTime("14:42") });
    await row.waitFor({ timeout: 3_000 });
    const { dialog, box } = await showSearch(page);
    await box.fill(title);
    await dialog.getByRole("option", { name: new RegExp(title) }).waitFor({ timeout: 2_000 });
    assert.deepEqual(await sent("search.titles"), []);
  });

  const copies = { detail: "交接流程详细说明", work: "团队交接报错修复", map: "交接流程验收记录" };
  for (const { name, detailAt, mapAt, pick, side, place, closed } of [
    { name: "newer task details", detailAt: "14:42", mapAt: "14:40", pick: "detail", side: "没开始", place: "waiting_you", closed: false },
    { name: "newer team work", detailAt: "14:39", mapAt: "14:40", pick: "work", side: "在做", place: "handed_over", closed: true },
    { name: "newer goal map", detailAt: "14:40", mapAt: "14:42", pick: "map", side: "已关闭", place: "handed_over", closed: true },
    { name: "the more specific status on a tie", detailAt: "14:41", mapAt: "14:41", pick: "map", side: "等你", place: "waiting_you", closed: false },
  ] as const) {
    await t.test(`offline search uses the whole task from ${name}`, async t => {
      const work = itsWork(), id = uuid(410);
      const map = work.resources["resource:goalMap"] as { data: { tasks: Array<{ id: string }> } };
      const { page, sent } = await open(t, dist, { chat: kit.scene(task).chat, clock: teamTime("14:42"), ...work,
        searchCache: { recent: [], tasks: [{ id, title: copies.detail, state: "todo", readAt: teamTime(detailAt) }], documents: [] },
        resources: { ...work.resources, "resource:goalMap": { ...map, readAt: teamTime(mapAt), data: { ...map.data,
          tasks: [...map.data.tasks.filter(task => task.id !== id), { id, title: copies.map, place, closed }] } } } });
      await push(page, "link", { state: "offline" });
      const { dialog, box } = await showSearch(page);
      await box.fill(copies[pick]);
      await dialog.getByRole("option", { name: new RegExp(`${copies[pick]}.*${side}`) }).waitFor({ timeout: 2_000 });
      for (const title of Object.values(copies).filter(title => title !== copies[pick])) {
        await box.fill(title);
        await dialog.getByRole("status").getByText("会话和团队里没找到，任务和文档没读到", { exact: true }).waitFor({ timeout: 2_000 });
        assert.equal(await dialog.getByRole("option").count(), 0);
      }
      assert.deepEqual(await sent("search.titles"), []);
    });
  }

  await t.test("bad goal-map task titles cannot hide cached titles or break a search", async t => {
    const scene = kit.scene(task), badTitles = [null, "", "  "];
    const saved = badTitles.map((_, index) => ({ id: uuid(930 + index), title: `核对运费账单 ${index + 1}`, state: "done" as const, readAt: at(0) }));
    const valid = { id: uuid(933), title: "核对运费账单的新任务", place: "doing" };
    const { page } = await open(t, dist, { ...scene, searchCache: { recent: [], tasks: saved, documents: [] },
      resources: { ...scene.resources, "resource:goalMap": read({ goals: [], stages: [], tasks: [
        ...saved.map(({ id }, index) => ({ id, title: badTitles[index], place: "doing" })), valid,
      ] }) } });
    await push(page, "link", { state: "offline" });
    const { dialog, box } = await showSearch(page);
    await box.fill("核对运费账单");
    const found = dialog.getByRole("option");
    await found.filter({ hasText: valid.title }).waitFor({ timeout: 2_000 });
    const shown: string[] = await found.allTextContents();
    await box.fill("null");
    await dialog.getByRole("status").getByText("会话和团队里没找到，任务和文档没读到", { exact: true }).waitFor({ timeout: 2_000 });
    for (const { title } of saved) assert.ok(shown.some(row => row.includes(title) && row.includes("已关闭")), title);
  });

  await t.test("the last line counts only undisplayed server matches and looks like an ordinary row", async t => {
    const hits = Array.from({ length: 10 }, (_, index) => titleHit(740 + index, `对账任务 ${index + 1}`));
    const { page } = await open(t, dist, { ...kit.scene(task), searchCache: { recent: [], documents: [],
      tasks: [{ id: hits[0]!.id, title: hits[0]!.title, state: "in_progress", readAt: at(0) }, { id: uuid(750), title: "对账任务 本机另有一件", state: "todo", readAt: at(0) }] } });
    await answerWith(page, hits, { task: 14, document: 0 });
    const { dialog, box } = await showSearch(page);
    await box.fill("对账");
    const rows = dialog.getByRole("option");
    await rows.last().filter({ hasText: "对账任务 10" }).waitFor({ timeout: 3_000 });
    const more = dialog.getByText("还有 4 条，多写几个字", { exact: true });
    await more.waitFor({ timeout: 2_000 });
    const ink = (element: HTMLElement) => { const { fontSize, fontWeight, color } = getComputedStyle(element); return { fontSize, fontWeight, color }; };
    assert.deepEqual(await more.evaluate(ink), await rows.last().evaluate(ink));
    assert.equal(await more.locator("svg").count(), 0);
    const textLeft = (element: HTMLElement) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().left;
    };
    assert.equal(await more.evaluate(textLeft), await rows.last().locator("span[title]").evaluate(textLeft));
    assert.equal(await rows.count(), 11);
    for (let n = 0; n < 12; n++) await box.press("ArrowDown");
    assert.match(await dialog.locator('[aria-selected="true"]').innerText(), /对账任务 10/);
    assert.ok(await more.evaluate((element: HTMLElement) => element.getBoundingClientRect().bottom <= element.parentElement!.getBoundingClientRect().bottom));
    await more.click();
    assert.ok(await dialog.isVisible());
    assert.ok(await box.evaluate((element: Element) => document.activeElement === element));
    assert.match(await dialog.locator('[aria-selected="true"]').innerText(), /对账任务 10/);
  });

  await t.test("a capped list with an unknown count uses a plain hint, and a complete list has no hint", async t => {
    const hits = Array.from({ length: 10 }, (_, index) => titleHit(770 + index, `补录任务 ${index + 1}`));
    const { page } = await open(t, dist, kit.scene(task));
    await answerWith(page, hits, { task: null, document: 0 });
    const { dialog, box } = await showSearch(page);
    await box.fill("补录");
    await dialog.getByText("还有，多写几个字", { exact: true }).waitFor({ timeout: 2_000 });
    await answerWith(page, [titleHit(780, "复核完成")], { task: 1, document: 0 });
    await box.fill("复核");
    await dialog.getByRole("option", { name: /复核完成/ }).waitFor({ timeout: 2_000 });
    assert.equal(await dialog.getByText(/多写几个字/).count(), 0);
    await answerWith(page, [], { task: 2, document: 0 });
    await box.fill("冷门任务");
    await dialog.getByText("还有 2 条，多写几个字", { exact: true }).waitFor({ timeout: 2_000 });
    await box.press("Enter");
    assert.ok(await dialog.isVisible());
  });

  await t.test("an old local title does not use up an unseen server hit", async t => {
    const hits = Array.from({ length: 10 }, (_, index) => titleHit(880 + index, `改款任务 ${index + 1}`));
    const { page } = await open(t, dist, { ...kit.scene(task), searchCache: { recent: [], documents: [],
      tasks: [{ id: uuid(895), title: "改款任务的旧缓存标题", state: "todo", readAt: at(0) }] } });
    await answerWith(page, hits, { task: 11, document: 0 });
    const { dialog, box } = await showSearch(page);
    await box.fill("改款");
    await dialog.getByRole("option", { name: /改款任务 10/ }).waitFor({ timeout: 3_000 });
    await dialog.getByText("还有 1 条，多写几个字", { exact: true }).waitFor({ timeout: 2_000 });
  });

  await t.test("a full reply keeps its hint even when a record and the total are missing", async t => {
    // The main process has dropped one bad hit from a full page before it hands the reply to the window.
    const hits = Array.from({ length: 9 }, (_, index) => titleHit(900 + index, `补单任务 ${index + 1}`));
    const { page } = await open(t, dist, kit.scene(task));
    await answerWith(page, hits, { task: null, document: null }, ["task"]);
    const { dialog, box } = await showSearch(page);
    await box.fill("补单");
    await dialog.getByText("还有，多写几个字", { exact: true }).waitFor({ timeout: 2_000 });
    assert.equal(await dialog.getByRole("option").count(), 9);
  });

  await t.test("a failed, malformed or offline title read says what was searched and still offers a draft", async t => {
    const scene = kit.scene(task);
    const { page } = await open(t, dist, { ...scene, resources: { ...scene.resources, "resource:ownOptions": options(true) } });
    await page.evaluate(() => { (window as any).fails = { "search.titles": { code: "UNREACHABLE", message: "服务没答" } }; });
    const { dialog, box } = await showSearch(page);
    await box.fill("导出");
    await dialog.getByRole("option", { name: /导出/ }).waitFor({ timeout: 3_000 });
    const status = dialog.getByRole("status");
    const unread = "任务和文档没读到", empty = `会话和团队里没找到，${unread}`;
    await status.getByText(unread, { exact: true }).waitFor({ timeout: 2_000 });
    assert.equal(await status.evaluate((el: HTMLElement) => getComputedStyle(el).fontSize), "14px");
    await page.evaluate(() => {
      (window as any).fails = {};
      (window as any).searchAnswer = (_query: string, done: (value: unknown) => void) => { (window as any).malformedSent = true; done(null); };
    });
    await box.fill("发票");
    await page.waitForFunction(() => (window as any).malformedSent, undefined, { timeout: 2_000 });
    await status.getByText(empty, { exact: true }).waitFor({ timeout: 2_000 });
    await dialog.getByRole("button", { name: "填进新会话" }).waitFor({ timeout: 2_000 });
    await push(page, "link", { state: "offline" });
    await box.fill("导出");
    await dialog.getByRole("option", { name: /导出/ }).waitFor({ timeout: 3_000 });
    await status.getByText(unread, { exact: true }).waitFor({ timeout: 2_000 });
    await box.fill("发票");
    await status.getByText(empty, { exact: true }).waitFor({ timeout: 2_000 });
  });

  await t.test("editing the query and reconnecting retry title search and clear the notice on success", async t => {
    const { page, sent } = await open(t, dist, kit.scene(task));
    await page.evaluate(() => { (window as any).fails = { "search.titles": { code: "UNREACHABLE", message: "服务没答" } }; });
    const { dialog, box } = await showSearch(page);
    await box.fill("导出");
    const notice = dialog.getByText("任务和文档没读到", { exact: true });
    await notice.waitFor({ timeout: 2_000 });
    await page.evaluate(() => { (window as any).fails = {}; });
    await answerWith(page, [titleHit(763, "导出清单")], { task: 1, document: 0 });
    await box.fill("导出清单");
    await dialog.getByRole("option", { name: /导出清单/ }).waitFor({ timeout: 2_000 });
    assert.equal(await notice.count(), 0);

    await push(page, "link", { state: "offline" });
    await box.fill("导出");
    await notice.waitFor({ timeout: 2_000 });
    await page.evaluate(() => {
      (window as any).searchAnswer = (_query: string, done: unknown) => { (window as any).replySearch = done; };
    });
    await push(page, "link", { state: "online", chat: true });
    await page.waitForFunction(() => !!(window as any).replySearch);
    assert.ok(await notice.isVisible());
    await page.evaluate(() => (window as any).replySearch({ matches: [], counts: { task: 0, document: 0 } }));
    await notice.waitFor({ state: "detached", timeout: 2_000 });
    assert.deepEqual((await sent("search.titles")).map((input: { query: string }) => input.query), ["导出", "导出清单", "导出"]);
  });

  await t.test("a newer task title and state replace the cached ones in the selected row", async t => {
    const old = { id: uuid(760), title: "退款旧标题", state: "done", readAt: at(0) } as const;
    const { page } = await open(t, dist, { ...kit.scene(task), searchCache: { recent: [], documents: [], tasks: [old] } });
    await page.evaluate(() => {
      (window as any).searchAnswer = (_query: string, done: unknown) => { (window as any).replySearch = done; };
    });
    const { dialog, box } = await showSearch(page);
    await box.fill("退款");
    const picked = dialog.locator('[aria-selected="true"]');
    await picked.getByText("已关闭", { exact: true }).waitFor({ timeout: 3_000 });
    const before = await picked.getAttribute("id"), y = (await picked.boundingBox()).y;
    await page.waitForFunction(() => !!(window as any).replySearch);
    await page.evaluate(match => (window as any).replySearch({ matches: [match], counts: { task: 1, document: 0 } }), titleHit(760, "退款新标题"));
    await picked.getByText("在做", { exact: true }).waitFor({ timeout: 2_000 });
    assert.deepEqual(await rowTitles(dialog), ["退款新标题"]);
    assert.equal(await picked.getAttribute("id"), before);
    assert.equal((await picked.boundingBox()).y, y);
  });

  await t.test("opening a task in team work puts it in the next search's recent list", async t => {
    const { page } = await open(t, dist, { chat: kit.scene(task).chat, clock: teamTime("14:42"), ...itsWork() });
    await toWork(page);
    const title = "登录页移动端修复";
    await page.getByRole("region", { name: "没耽搁", exact: true }).getByText(title, { exact: true }).click({ timeout: 3_000 });
    await page.getByRole("region", { name: `${title}这件活`, exact: true }).waitFor({ timeout: 3_000 });
    const { dialog } = await showSearch(page);
    await dialog.getByRole("listbox", { name: "最近看过的" }).getByRole("option", { name: new RegExp(title) }).waitFor({ timeout: 2_000 });
    assert.equal((await rowTitles(dialog))[0], title);
  });

  await t.test("a server-only document leaves its status blank, and a cached archived document shows its status", async t => {
    const archived = { ...doc, id: uuid(761), title: "归档检查记录", status: "archived" } as const;
    const seen = { ...archived, id: uuid(762), title: "已经看过的检查记录" };
    const { page } = await open(t, dist, { ...kit.scene(task), searchCache: { recent: [], documents: [seen], tasks: [] } });
    await answerWith(page, [archived, seen].map(({ id, title }) => ({ kind: "document", id, title, documentKind: "report", published: true })), { task: 0, document: 2 });
    const { dialog, box } = await showSearch(page);
    await box.fill("检查记录");
    const rows = dialog.getByRole("option");
    const remote = rows.filter({ hasText: archived.title });
    await remote.waitFor({ timeout: 3_000 });
    assert.match(await remote.innerText(), /^归档检查记录\s+文档$/);
    assert.match(await rows.filter({ hasText: seen.title }).innerText(), /已归档/);
  });

  await t.test("the highlighted match at the end of a long title fits in the visible row", async t => {
    const title = "很长的会话标题".repeat(12) + "报销单";
    const shortTail = `${title}已核对`;
    const scene = kit.scene(task);
    const { page } = await open(t, dist, { ...scene, resources: { ...scene.resources,
      "resource:ownOptions": options(true), "resource:ownSessions": read([session(81, title), session(86, shortTail)]) } });
    await page.setViewportSize({ width: 592, height: 650 });
    const { dialog, box } = await showSearch(page);
    await box.fill("报销单");
    const full = dialog.locator(`span[title="${title}"]`), match = full.locator("strong");
    await match.waitFor({ timeout: 3_000 });
    assert.ok(await match.evaluate((node: HTMLElement) => node.getBoundingClientRect().right <= node.parentElement!.getBoundingClientRect().right));
    const frame = await full.boundingBox(), hit = await match.boundingBox();
    assert.ok(frame.x + frame.width - hit.x - hit.width < 16, "earlier text fills the line up to the match");
    assert.match(await full.innerText(), /^…[\s\S]*报销单$/);
    assert.equal(await full.getAttribute("title"), title);
    const nearEnd = dialog.locator(`span[title="${shortTail}"] > span:last-child`);
    const spare = await nearEnd.evaluate((el: HTMLElement) => {
      const tail = document.createRange();
      tail.selectNode(el.lastChild!);
      return el.getBoundingClientRect().right - tail.getBoundingClientRect().right;
    });
    assert.ok(spare >= 0 && spare < 16, "a short ending remains visible and the earlier words still fill the line");
  });

  await t.test("a long match fits even when the preceding text would push it out", async t => {
    const query = "这是报销单标题末尾需要完整显示的二十八个汉字组成的测试词组".slice(0, 28);
    const title = "月底归档的旧凭证和待跟进的记录".repeat(5) + query;
    const scene = kit.scene(task);
    const { page } = await open(t, dist, { ...scene, resources: { ...scene.resources,
      "resource:ownOptions": options(true), "resource:ownSessions": read([session(82, title)]) } });
    await page.setViewportSize({ width: 760, height: 650 });
    const { dialog, box } = await showSearch(page);
    await box.fill(query);
    const line = dialog.locator("span[title]").filter({ hasText: query }), match = line.locator("strong:visible");
    await match.waitFor({ timeout: 3_000 });
    const frame = await line.boundingBox(), ink = await match.boundingBox();
    assert.ok(ink.width < frame.width, "the match would fit by itself");
    assert.ok(ink.x >= frame.x && ink.x + ink.width <= frame.x + frame.width, "the whole match is visible");
  });

  await t.test("a title that fits stays whole, and an overflowing title shows the words after a middle match", async t => {
    const start = "财务组月底对账阶段已经核对的全部凭证与待补手续的";
    const fits = start + "报销单", long = fits + "后续流转记录".repeat(10);
    const scene = kit.scene(task);
    const { page } = await open(t, dist, { ...scene, resources: { ...scene.resources,
      "resource:ownOptions": options(true), "resource:ownSessions": read([session(83, fits), session(84, long)]) } });
    const { dialog, box } = await showSearch(page);
    await box.fill("报销单");
    const shortLine = dialog.locator(`span[title="${fits}"]`), longLine = dialog.locator(`span[title="${long}"]`);
    await shortLine.waitFor({ timeout: 3_000 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    assert.equal(await shortLine.innerText(), fits);
    const longFrame = await longLine.boundingBox(), middle = await longLine.locator("strong").boundingBox();
    assert.ok(middle.x > longFrame.x && middle.x - longFrame.x < 66, "a little text before the match");
    assert.ok(longFrame.x + longFrame.width - middle.x - middle.width > 150, "room for words after the match");
    const narrowWidth = await shortLine.evaluate((line: HTMLElement) => {
      const range = document.createRange();
      range.selectNodeContents(line.lastElementChild!);
      const panel = line.closest("dialog")!.firstElementChild!;
      const outsideTitle = panel.getBoundingClientRect().width - line.getBoundingClientRect().width;
      // Keep the 16 px gutters and take 24 px out of what this font actually needs.
      return Math.floor(outsideTitle + range.getBoundingClientRect().width + 32 - 24);
    });
    await page.setViewportSize({ width: narrowWidth, height: 650 });
    await page.waitForFunction(title => document.querySelector<HTMLElement>(`dialog span[title="${title}"]`)?.innerText.startsWith("…"), fits, { timeout: 3_000 });
    const match = shortLine.locator("strong:visible");
    assert.ok((await match.boundingBox()).x + (await match.boundingBox()).width <= (await shortLine.boundingBox()).x + (await shortLine.boundingBox()).width);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction(title => document.querySelector<HTMLElement>(`dialog span[title="${title}"]`)?.innerText === title, fits);
  });

  await t.test("the first utterance keeps its beginning when it fits and reveals the match after a resize", async t => {
    const firstWords = "第三季度采购订单已经检查完的发票金额凭证和所有待寄清单都在这里的报销单";
    const scene = kit.scene(task);
    const { page } = await open(t, dist, { ...scene, resources: { ...scene.resources,
      "resource:ownOptions": options(true), "resource:ownSessions": read([session(85, "核对旧账", { firstWords })]) } });
    const { dialog, box } = await showSearch(page);
    await box.fill("报销单");
    const line = dialog.locator(`span[title="${firstWords}"]`);
    await line.waitFor({ timeout: 3_000 });
    assert.equal((await line.innerText()).trim(), firstWords);
    await page.setViewportSize({ width: 460, height: 650 });
    await page.waitForFunction(text => document.querySelector<HTMLElement>(`dialog span[title="${text}"]`)?.innerText.trim().startsWith("…"), firstWords);
    const frame = await line.boundingBox(), match = await line.locator("strong:visible").boundingBox();
    assert.ok(match.x >= frame.x && match.x + match.width <= frame.x + frame.width);
    assert.ok(frame.x + frame.width - match.x - match.width < 16, "the first utterance also fills the line");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction(text => document.querySelector<HTMLElement>(`dialog span[title="${text}"]`)?.innerText.trim() === text, firstWords);
  });
});
