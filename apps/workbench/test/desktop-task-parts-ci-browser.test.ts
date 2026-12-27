// A hand-in of several pieces on the desktop client's Task page, clicked in a real browser. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, taskId, at, read, open, pages, stood, type Scene } from "./desktop-pages-harness";
import { taskKit } from "./desktop-task-kit";

const pull = "https://github.com/example/shop/pull/12", trial = "http://example.test/trial";
const doc = (n: number) => ({ artifactRef: `document:${uuid(700 + n)}@${uuid(800 + n)}`, artifactRevision: uuid(800 + n), contentHash: "a".repeat(64) });
const parts = [{ kind: "prototype", name: "导出页画稿", ...doc(1) }, { kind: "document", name: "装法说明", ...doc(2) },
  { kind: "link", name: "试用页", artifactRef: trial, artifactRevision: "2026-12-26" }];
const wanted = [{ kind: "pull_request", name: "PR" }, { kind: "prototype", name: "导出页画稿" }, { kind: "document", name: "装法说明" }, { kind: "link", name: "试用页" }];
const long = Array.from({ length: 60 }, (_, n) => `第 ${n + 1} 段：按月份重新跑一遍，对一下条数。`).join("\n\n");
const listed = [/^PR\s*#12 订单按月导出/, /^画稿\s*导出页画稿/, /^文档\s*装法说明/, /^链接\s*试用页/];

test("the Task page: a hand-in of several pieces lists each of them", { skip, timeout: 150_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const kit = taskKit();
  const delivery = { ...kit.delivery, artifactRef: pull, artifactRevision: "c".repeat(40), parts };
  const proposal = { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }], parts: wanted };
  // As real data has it: the records say who wrote each wording, and why.
  const revision = { ...kit.detail().revision, actorId: "owner", reason: "照着改" };
  const detail = (more: Record<string, unknown> = {}) => kit.detail({ proposal, revision, deliveries: [delivery], ...more });
  const scene = (task: unknown, handed: Scene["handed"] = { words: "第一步：先停掉定时任务。", pictures: [] }): Scene => {
    const made = kit.scene(task, { handed });
    Object.assign(made.resources!, {
      [`resource:taskPullRequests:${taskId}`]: read({ items: [{ number: 12, snapshot: { number: 12, url: pull, title: "订单按月导出", state: "open" } }] }),
      [`resource:document:${uuid(701)}`]: read({ document: { id: uuid(701), title: "导出页三种状态" } }),
      [`resource:document:${uuid(702)}`]: read({ document: { id: uuid(702), title: "装法说明" } }),
    });
    return made;
  };
  const rows = async (region: any, count = 4) => {
    const list = region.getByRole("region", { name: `这次交了 ${count} 样` });
    await list.getByRole("button", { name: listed[0] }).waitFor({ timeout: 5_000 });
    assert.equal(await list.getByRole("heading").evaluate((element: Element) => getComputedStyle(element).fontSize), "16px");
    for (const name of listed) assert.equal(await list.getByRole("button", { name }).count(), 1, String(name));
    return list;
  };

  await t.test("请你看: the rows, outside for a pull request and a link, 交来的 for what is read, and the list stays", async t => {
    const { page, sent } = await open(t, dist, scene(detail()));
    await kit.toTask(page);
    const left = page.getByRole("region", { name: "请你看" }), list = await rows(left);
    await stood(page);
    await list.getByRole("button", { name: listed[0]! }).click();
    assert.deepEqual((await sent("external.open")).map(input => input.url), [pull]);
    await list.getByRole("button", { name: listed[3]! }).click();
    await list.getByRole("alert").filter({ hasText: "打不开" }).waitFor({ timeout: 5_000 });
    const copy = list.getByRole("button", { name: "复制地址" });
    assert.equal(await copy.count(), 1);
    await page.evaluate(() => { const set = DataTransfer.prototype.setData; DataTransfer.prototype.setData = function (type: string, value: string) { (window as any).copied = value; set.call(this, type, value); }; });
    await copy.click();
    await list.getByRole("button", { name: "已复制" }).waitFor({ timeout: 3_000 });
    assert.equal(await page.evaluate(() => (window as any).copied), trial);

    await list.getByRole("button", { name: listed[2]! }).click();
    const main = page.locator("main");
    assert.equal(await main.getByRole("tab", { name: "交来的" }).getAttribute("aria-selected"), "true");
    const piece = main.getByRole("region", { name: "文档「装法说明」" });
    await piece.waitFor({ timeout: 5_000 });
    assert.equal(await piece.evaluate((element: HTMLElement) => element === element.ownerDocument.activeElement), true, "the focus goes to it");
    assert.equal(await list.getByRole("button").count() >= 4, true, "the list on the left stays");
    // Each under its own name; a Document's title that is the name is not said again, one that differs is not said at all.
    for (const name of ["#12 订单按月导出", "画稿「导出页画稿」", "链接「试用页」"]) assert.equal(await main.getByRole("region", { name }).count(), 1, name);
    const request = main.getByRole("region", { name: "#12 订单按月导出" });
    assert.equal(await request.getByText("开着", { exact: true }).count(), 1, "how it stands, among several as alone");
    assert.equal(await request.getByText("订单按月导出").count(), 1, "its title once");
    await piece.getByRole("article").getByText("第一步：先停掉定时任务。").waitFor({ timeout: 5_000 });
    assert.equal(await piece.getByRole("heading").count(), 1);
    assert.equal(await main.getByText("导出页三种状态").count(), 0);
    assert.equal(await main.getByRole("region", { name: "链接「试用页」" }).getByText("版本 2026-12-26").count(), 1);
    await main.getByRole("tab", { name: "记录" }).click();
    await rows(left);
  });

  await t.test("the piece asked for is brought to the top and stays there while what is above comes in", async t => {
    const { page } = await open(t, dist, scene(detail(), { words: long, pictures: [] }));
    await kit.toTask(page);
    const list = await rows(page.getByRole("region", { name: "请你看" }));
    await stood(page);
    await list.getByRole("button", { name: listed[2]! }).click();
    const main = page.locator("main"), piece = main.getByRole("region", { name: "文档「装法说明」" });
    await piece.getByRole("article").waitFor({ timeout: 5_000 });
    await main.getByRole("region", { name: "画稿「导出页画稿」" }).getByRole("article").waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    const top = (await piece.boundingBox())!.y, panel = (await main.getByRole("tabpanel", { name: "交来的" }).boundingBox())!.y;
    assert.ok(Math.abs(top - panel) < 40, `${top} is not at the top ${panel}`);
    // Coming back by the tab moves nothing to it again.
    await main.getByRole("tab", { name: "记录" }).click();
    await main.getByRole("tab", { name: "交来的" }).click();
    assert.equal(await piece.evaluate((element: HTMLElement) => element === element.ownerDocument.activeElement), false);
  });

  await t.test("a drawing of web format among several is looked at here, under its own name", async t => {
    const { page } = await open(t, dist, scene(detail(), { words: "第一步：先停掉定时任务。", pictures: [], html: [uuid(701)] }));
    await kit.toTask(page);
    const list = await rows(page.getByRole("region", { name: "请你看" }));
    await stood(page);
    await list.getByRole("button", { name: listed[1]! }).click();
    const panel = page.locator("main").getByRole("tabpanel", { name: "交来的" });
    await panel.getByRole("region", { name: "画稿画面" }).waitFor({ timeout: 5_000 });
    await panel.getByText("画稿「导出页画稿」").waitFor({ timeout: 5_000 });
    assert.equal(await panel.getByText(/网页工作台/).count(), 0);
  });

  await t.test("asked only for an opinion, the same list", async t => {
    const content = "## 请你给意见\n\n决定：导出按钮放哪\n\n问题：放右上角还是左边？\n";
    const asked = detail({ task: { ...kit.detail().task, content }, revision: { ...revision, content },
      proposal: { ...proposal, acceptancePurpose: "opinion", completionBoundary: "delivered" } });
    const { page } = await open(t, dist, scene(asked));
    await kit.toTask(page);
    const left = page.getByRole("region", { name: "请你看" });
    await left.getByRole("heading", { name: "请你给意见" }).waitFor({ timeout: 5_000 });
    await rows(left);
  });

  await t.test("真用下来: the same list above 好用 and 不好用", async t => {
    const done = detail({ task: { ...kit.detail().task, state: "in_progress" },
      completion: { boundary: "used", met: false, handedOver: { deliveryId: delivery.id, handedOverAt: at(7) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page } = await open(t, dist, scene(done));
    await kit.toTask(page);
    const left = page.getByRole("region", { name: "真用下来" }), list = await rows(left);
    const good = left.getByRole("button", { name: "好用", exact: true });
    assert.ok((await list.boundingBox())!.y < (await good.boundingBox())!.y, "above the buttons");
  });

  await t.test("spread over the window: 成果 is the pieces, and one read here goes back to it", async t => {
    const { page, sent } = await open(t, dist, scene(detail()));
    await kit.toTask(page);
    await stood(page);
    await page.locator("main").getByRole("button", { name: "铺满" }).first().click();
    // Spread, how it stands is between its kind and its name.
    const made = page.getByRole("region", { name: "成果 4 样" }), pullRow = made.getByRole("button", { name: /^PR\s*开着\s*#12 订单按月导出/ });
    await pullRow.waitFor({ timeout: 5_000 });
    await stood(page);
    await pullRow.click();
    assert.deepEqual((await sent("external.open")).map(input => input.url), [pull]);
    await made.getByRole("button", { name: listed[2]! }).click();
    const piece = page.getByRole("region", { name: "文档「装法说明」" });
    await piece.waitFor({ timeout: 5_000 });
    assert.equal(await piece.evaluate((element: HTMLElement) => element === element.ownerDocument.activeElement), true);
  });

  await t.test("a hand-in of one thing is as it was in all three places", async t => {
    const { parts: _parts, ...one } = delivery;
    const { page } = await open(t, dist, scene(detail({ deliveries: [one], proposal: { ...proposal, parts: undefined } })));
    await kit.toTask(page);
    const main = page.locator("main");
    await page.getByRole("region", { name: "请你看" }).getByRole("button", { name: "看到了" }).waitFor({ timeout: 5_000 });
    assert.equal(await main.getByText(/这次交了/).count(), 0);
    await main.getByRole("tab", { name: "交来的" }).click();
    await main.getByRole("button", { name: "打开 PR 12" }).first().waitFor({ timeout: 5_000 });
    assert.equal(await main.getByText(/这次交了/).count(), 0);
    await stood(page);
    await main.getByRole("button", { name: "铺满" }).first().click();
    await page.getByRole("region", { name: "成果", exact: true }).getByRole("button", { name: /PR 12/ }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("region", { name: /成果 \d/ }).count(), 0);
  });
});
