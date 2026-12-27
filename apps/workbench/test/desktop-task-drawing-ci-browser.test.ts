// A drawing handed in as a web-format Document, looked at on the desktop client's Task page (canvas board 94). The view itself is the main process's
// (apps/desktop/test/webdoc.test.ts); here the page says where it stands, when it is away, and what is said instead of it. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { modulePath, skip, uuid, taskId, read, open, pages, stood, type Scene } from "./desktop-pages-harness";
import { taskKit } from "./desktop-task-kit";

const doc = (n: number) => ({ artifactRef: `document:${uuid(700 + n)}@${uuid(800 + n)}`, artifactRevision: uuid(800 + n), contentHash: "a".repeat(64) });
const ready = { state: "ready", message: null, offline: false, missing: [] as string[] };

test("the Task page: a drawing handed in is looked at here", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const kit = taskKit();
  const drawn = { ...kit.delivery, ...doc(1) };
  // As real data has it: the records say who wrote each wording, and why.
  const revision = { ...kit.detail().revision, actorId: "owner", reason: "照着改" };
  const detail = (more: Record<string, unknown> = {}) => kit.detail({ revision, deliveries: [drawn], ...more });
  const scene = (task: unknown): Scene => {
    const made = kit.scene(task, { handed: { words: "第一步：先停掉定时任务。", pictures: [], html: [uuid(701)] } });
    Object.assign(made.resources!, { [`resource:document:${uuid(701)}`]: read({ document: { id: uuid(701), title: "设置页" } }) });
    return made;
  };

  const onIt = async (task: unknown = detail()) => {
    const { page, sent } = await open(t, dist, scene(task));
    await kit.toTask(page);
    const main = page.locator("main");
    await main.getByRole("tab", { name: "交来的" }).click();
    const panel = main.getByRole("tabpanel", { name: "交来的" }), frame = panel.getByRole("region", { name: "画稿画面" });
    await frame.waitFor({ timeout: 5_000 });
    const count = (name: string) => sent(name).then(list => list.length);
    /** The count once no more of `name` is being asked: a frame that arrives asks more than once. */
    const settled = async (name: string) => {
      for (let was = await count(name); ;) {
        await page.waitForTimeout(250);
        const is = await count(name);
        if (is === was) return is;
        was = is;
      }
    };
    /** Waits until more of `name` has been asked than `before`, and gives the latest. */
    const asked = async (name: string, before = 0) => {
      await page.waitForFunction(([wanted, more]: [string, number]) => (window as any).sent.filter((item: any) => item[0] === wanted).length > more, [name, before], { timeout: 5_000 });
      return (await sent(name)).at(-1);
    };
    const push = (key: string, message: unknown) => page.evaluate(([to, what]: [string, unknown]) => (window as any).push(to, what), [key, message]);
    return { page, sent, main, panel, frame, count, settled, asked, push };
  };
  const stands = async (frame: any, rect: { x: number; y: number; width: number; height: number }) => {
    const box = (await frame.boundingBox())!;
    for (const side of ["x", "y", "width", "height"] as const) assert.ok(Math.abs(box[side] - rect[side]) <= 1, `${side}: ${rect[side]} asked for, the frame is at ${box[side]}`);
  };

  await t.test("its name and when it was handed in; the view is asked for where the frame stands; bigger and smaller", async t => {
    const { panel, frame, count, settled, asked } = await onIt();
    await panel.getByText("画稿「设置页」").waitFor({ timeout: 5_000 });
    await panel.getByText(/ 交的$/).waitFor({ timeout: 5_000 });
    const first = await asked("webdoc.show");
    assert.deepEqual([first.documentId, first.revisionId, first.zoom], [uuid(701), uuid(801), 1]);
    await stands(frame, first.rect);
    assert.equal(await panel.getByText(/网页工作台/).count(), 0);
    let before = await settled("webdoc.show");
    await panel.getByRole("button", { name: "放大" }).click();
    assert.equal((await asked("webdoc.show", before)).zoom, 1.1);
    await panel.getByText("110%").waitFor({ timeout: 5_000 });
    before = await settled("webdoc.show");
    await panel.getByRole("button", { name: "缩小" }).click();
    await panel.getByRole("button", { name: "缩小" }).click();
    await panel.getByText("90%").waitFor({ timeout: 5_000 });
    assert.equal((await asked("webdoc.show", before + 1)).zoom, 0.9);
  });

  await t.test("what it asked for and did not get is counted, pictures apart from the rest", async t => {
    const { panel, push, asked } = await onIt();
    await asked("webdoc.show");
    const picture = (path: string) => ({ path, picture: true }), file = (path: string) => ({ path, picture: false });
    await push("webdoc", { ...ready, missing: [picture("shots/a.png")] });
    await panel.getByText("缺 1 张图", { exact: true }).waitFor({ timeout: 5_000 });
    // By what was wanted there, not by the ending of its name: a stylesheet from a font service has none.
    await push("webdoc", { ...ready, missing: [file("https://fonts.example/css2?family=Inter")] });
    await panel.getByText("缺 1 个文件", { exact: true }).waitFor({ timeout: 5_000 });
    await push("webdoc", { ...ready, missing: [picture("shots/a.png"), picture("shots/two"), file("look.css")] });
    await panel.getByText("缺 2 张图、1 个文件", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("cut off: said in the frame's place with the view away, and read again once the service is back", async t => {
    const { panel, push, count, asked } = await onIt();
    await asked("webdoc.show");
    await push("link", { state: "offline", chat: false });
    const hidden = await count("webdoc.hide");
    await push("webdoc", { state: "failed", message: "现在连不上服务。", offline: true, missing: [] });
    await panel.getByRole("status").filter({ hasText: /^离线$/ }).waitFor({ timeout: 5_000 });
    await asked("webdoc.hide", hidden);
    assert.equal(await panel.getByRole("button", { name: "放大" }).count(), 0);
    assert.equal(await count("webdoc.retry"), 0);
    await push("link", { state: "online", chat: true });
    assert.equal((await asked("webdoc.retry")).documentId, uuid(701));
  });

  await t.test("any other failure says why and can be tried again", async t => {
    const { panel, push, count, asked } = await onIt();
    await asked("webdoc.show");
    const hidden = await count("webdoc.hide");
    await push("webdoc", { state: "failed", message: "这份文档的原件读不到。", offline: false, missing: [] });
    await panel.getByText("这份文档的原件读不到。").waitFor({ timeout: 5_000 });
    await asked("webdoc.hide", hidden);
    await panel.getByRole("button", { name: "重读" }).click();
    await asked("webdoc.retry");
    const shown = await count("webdoc.show");
    await push("webdoc", { state: "loading", message: null, offline: false, missing: [] });
    await asked("webdoc.show", shown);
  });

  await t.test("away with the tab, with the Task spread over the window, and under a dialog; back after each", async t => {
    const { page, main, count, settled, asked, push } = await onIt();
    await asked("webdoc.show");
    await push("webdoc", ready);

    let hidden = await count("webdoc.hide"), shown = await count("webdoc.show");
    await main.getByRole("tab", { name: "记录" }).click();
    await asked("webdoc.hide", hidden);
    await main.getByRole("tab", { name: "交来的" }).click();
    await asked("webdoc.show", shown);

    hidden = await count("webdoc.hide"); shown = await settled("webdoc.show");
    await main.getByRole("button", { name: "铺满" }).click();
    await asked("webdoc.hide", hidden);
    assert.equal(await count("webdoc.show"), shown, "nothing is asked for where nothing stands");
    await page.keyboard.press("Escape");
    await asked("webdoc.show", shown);

    await stood(page);
    hidden = await count("webdoc.hide"); shown = await settled("webdoc.show");
    await page.evaluate(() => { const box = document.createElement("div"); box.setAttribute("role", "dialog"); box.id = "over"; document.body.append(box); });
    await asked("webdoc.still");
    await asked("webdoc.hide", hidden);
    await page.evaluate(() => document.getElementById("over")!.remove());
    await asked("webdoc.show", shown);
  });

  await t.test("in a narrow window the view is given no more of the frame than is on screen", async t => {
    const { page, settled, asked } = await onIt();
    await asked("webdoc.show");
    const before = await settled("webdoc.show");
    await page.setViewportSize({ width: 800, height: 600 });
    await page.getByRole("region", { name: "画稿画面" }).scrollIntoViewIfNeeded();
    const rect = (await asked("webdoc.show", before)).rect;
    assert.ok(rect.y >= 0 && rect.y + rect.height <= 601 && rect.x >= 0 && rect.x + rect.width <= 801, JSON.stringify(rect));
  });

  await t.test("in a narrow window what grows above takes the view down with it", async t => {
    const { page, settled, asked } = await onIt();
    await asked("webdoc.show");
    await page.setViewportSize({ width: 800, height: 900 });
    const before = await settled("webdoc.show"), first = (await asked("webdoc.show")).rect;
    await page.getByRole("region", { name: "请你看" }).evaluate((section: HTMLElement) => { const box = document.createElement("div"); box.style.height = "60px"; box.style.flex = "none"; section.append(box); });
    const then = (await asked("webdoc.show", before)).rect;
    assert.ok(Math.abs(then.y - first.y - 60) <= 1, `from ${first.y} to ${then.y}`);
  });

  await t.test("read once, it is still looked at after the tab with the service gone", async t => {
    const { page, main, count, asked, push } = await onIt();
    await asked("webdoc.show");
    await push("webdoc", ready);
    await push("link", { state: "offline", chat: false });
    await page.evaluate(() => { (window as any).fails = { "document.words": { code: "OFFLINE", message: "现在连不上服务，这份文档没有存在这台电脑上。" } }; });
    await main.getByRole("tab", { name: "记录" }).click();
    const shown = await count("webdoc.show");
    await main.getByRole("tab", { name: "交来的" }).click();
    await main.getByRole("region", { name: "画稿画面" }).waitFor({ timeout: 5_000 });
    await asked("webdoc.show", shown);
    assert.equal(await main.getByText(/没有存在这台电脑上/).count(), 0);
  });

  await t.test("one just put up that still says cut off is read again at once, and only once", async t => {
    const { page, count, asked, push } = await onIt();
    await asked("webdoc.show");
    const cut = { state: "failed", message: "现在连不上服务。", offline: true, missing: [] };
    await push("webdoc", cut);
    await asked("webdoc.retry");
    await push("webdoc", { ...cut, state: "loading", offline: false, message: null });
    await push("webdoc", cut);
    await page.waitForTimeout(500);
    assert.equal(await count("webdoc.retry"), 1);
  });

  await t.test("words that cannot be had while the service is there say why and can be tried again", async t => {
    const { page } = await open(t, dist, scene(detail()));
    await kit.toTask(page);
    await page.evaluate(() => { (window as any).fails = { "document.words": { code: "FORBIDDEN", message: "你没有看这份文档的权限。" } }; });
    const main = page.locator("main");
    await main.getByRole("tab", { name: "交来的" }).click();
    // Why it was not read is on the words, for who rests on them.
    await main.getByTitle("你没有看这份文档的权限。").filter({ hasText: "没读到" }).waitFor({ timeout: 5_000 });
    await page.evaluate(() => { (window as any).fails = null; });
    await main.getByRole("button", { name: "重读" }).click();
    await main.getByRole("region", { name: "画稿画面" }).waitFor({ timeout: 5_000 });
  });

  await t.test("with little height the side scrolls to what is under the drawing", async t => {
    const { page, panel } = await onIt(detail({ deliveries: [{ ...drawn, technicalEvidence: "画好了，请看。" }] }));
    await page.setViewportSize({ width: 1440, height: 420 });
    const said = panel.getByText("交的人说"), header = panel.getByText("画稿「设置页」");
    // As big as the headings beside it.
    assert.equal(await said.evaluate((element: Element) => getComputedStyle(element).fontSize), "16px");
    // Drawn at its new height first: until then the browser has nothing there to scroll, and the turn of the wheel is lost.
    await page.screenshot();
    await header.hover();
    await page.mouse.wheel(0, 600);
    // As soon as it is there; if it does not come, what is below tells where the two are.
    await page.waitForFunction(([words, side]: Element[]) => words!.getBoundingClientRect().bottom <= side!.getBoundingClientRect().bottom + 1,
      [await said.elementHandle(), await panel.elementHandle()], { timeout: 3_000 }).catch(() => undefined);
    const box = (await said.boundingBox())!, room = (await panel.boundingBox())!;
    assert.ok(box.y >= room.y && box.y + box.height <= room.y + room.height + 1, `${JSON.stringify(box)} in ${JSON.stringify(room)}`);
  });

  await t.test("stacked in a narrow window, pressing the drawing's row brings it up", async t => {
    const parts = [{ kind: "document", name: "装法说明", ...doc(2) }, { kind: "prototype", name: "导出页画稿", ...doc(1) }];
    const several = { ...kit.delivery, artifactRef: "https://github.com/example/shop/pull/12", artifactRevision: "c".repeat(40), parts };
    const { page, main, panel, frame } = await onIt(detail({ deliveries: [several] }));
    await page.setViewportSize({ width: 760, height: 600 });
    await stood(page);
    const columns = main.locator(".task-read").first();
    await columns.evaluate((element: Element) => { element.scrollTop = 0; });
    await page.getByRole("region", { name: "请你看" }).getByRole("region", { name: "这次交了 3 样" }).getByRole("button", { name: /^画稿/ }).click();
    await page.waitForTimeout(300);
    const name = (await panel.getByText("画稿「导出页画稿」").boundingBox())!, view = (await frame.boundingBox())!, room = (await columns.boundingBox())!;
    const left = await columns.evaluate((element: Element) => element.scrollHeight - element.clientHeight - element.scrollTop);
    assert.ok(name.y >= room.y - 1 && (name.y - room.y <= 60 || left <= 1), `its name is ${Math.round(name.y - room.y)} below the top, with ${left} still to scroll`);
    assert.ok(Math.min(view.y + view.height, room.y + room.height) - view.y >= 200, "and it can be looked at");
  });

  // A packed canvas (apps/canvas, its wall): pictures that shrink to the column. A browser's zoom leaves the page 1/z of the width and draws it
  // z times as large: the same is made here with the window's width.
  await t.test("zoomed in, a wall of boards that shrink to their column grows with it, and is read to its right edge", async t => {
    const { page } = await onIt();
    const bare = await page.context().newPage();
    const picture = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="700"><rect width="1100" height="700"/></svg>');
    const wall = `<!doctype html><meta charset="utf-8"><style>body{margin:0 auto;padding:32px 24px;max-width:1280px}img{display:block;max-width:100%;height:auto}</style><h1>画布</h1><img width="1100" src="data:image/svg+xml,${picture}">`;
    // The main process gives the view this rule (main/webdoc-source.ts); read from the source, as one workspace does not import another's.
    const rule = /export const zoomStyle = [^`]*`([^`]*)`/.exec(await readFile(new URL("../../desktop/src/main/webdoc-source.ts", import.meta.url), "utf8"))?.[1];
    assert.ok(rule, "the rule is where the view takes it from");
    const onScreen = async (zoom: number) => {
      await bare.setViewportSize({ width: Math.round(600 / zoom), height: 400 });
      await bare.setContent(wall);
      if (zoom > 1) await bare.addStyleTag({ content: rule.replaceAll("${zoom}", String(zoom)) });
      return (await bare.locator("img").boundingBox())!.width * zoom;
    };
    const full = await onScreen(1);
    for (const zoom of [1.25, 2]) {
      const shown = await onScreen(zoom);
      assert.ok(Math.abs(shown - full * zoom) <= 1.5, `at ${zoom} the picture is ${Math.round(shown)} wide, and ${Math.round(full)} at 100%`);
      await bare.evaluate(() => scrollTo(100_000, 0));
      const box = (await bare.locator("img").boundingBox())!;
      assert.ok(box.x + box.width <= bare.viewportSize()!.width + 1, `at ${zoom} its right edge is reached by scrolling sideways`);
    }
    assert.ok(Math.abs(await onScreen(1) - full) <= 1, "and back at 100% it is as before");
    assert.ok(await bare.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, "with nothing to scroll sideways");
  });

  await t.test("a pull request the head cannot offer is under the drawing", async t => {
    const { panel } = await onIt(detail({ completion: { boundary: "delivered", met: false, pullRequest: 12 } }));
    await panel.getByText(/PR 12/).waitFor({ timeout: 5_000 });
  });

  await t.test("one piece of several: it is what 交来的 shows, the others are a press away", async t => {
    const pull = "https://github.com/example/shop/pull/12";
    const parts = [{ kind: "document", name: "装法说明", ...doc(2) }, { kind: "prototype", name: "导出页画稿", ...doc(1) }];
    const several = { ...kit.delivery, artifactRef: pull, artifactRevision: "c".repeat(40), parts };
    const { page, main, panel, count, asked } = await onIt(detail({ deliveries: [several] }));
    await panel.getByText("画稿「导出页画稿」").waitFor({ timeout: 5_000 });
    assert.equal((await asked("webdoc.show")).documentId, uuid(701));
    const list = page.getByRole("region", { name: "请你看" }).getByRole("region", { name: "这次交了 3 样" });
    await stood(page);
    let hidden = await count("webdoc.hide");
    await list.getByRole("button", { name: /^文档/ }).click();
    await main.getByRole("region", { name: "文档「装法说明」" }).getByRole("article").getByText("第一步：先停掉定时任务。").waitFor({ timeout: 5_000 });
    await asked("webdoc.hide", hidden);
    const shown = await count("webdoc.show");
    await main.getByRole("region", { name: "画稿「导出页画稿」" }).getByRole("button", { name: "看画稿" }).click();
    await asked("webdoc.show", shown);
  });

  await t.test("where no list stands beside it, the other pieces are under the drawing", async t => {
    const parts = [{ kind: "link", name: "试用页", artifactRef: "https://example.test/trial", artifactRevision: "2026-12-26" }];
    const several = { ...drawn, parts };
    // Somebody else is to accept it: this person's page keeps 说明和验收 on the left.
    const proposal = { ...kit.detail().proposal, consumer: uuid(100) };
    const { panel } = await onIt(detail({ proposal, deliveries: [several] }));
    await panel.getByRole("region", { name: "这次交了 2 样" }).getByRole("button", { name: /^链接/ }).waitFor({ timeout: 5_000 });
  });
});
