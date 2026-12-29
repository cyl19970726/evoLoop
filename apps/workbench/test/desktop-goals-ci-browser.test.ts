/** 目标与任务, 走到哪 (canvas board 9): each goal on a line of its stations, the number it is watched by, and what can be done from there. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, read, words, turn, chatOf, sessionId, stood, open, pages } from "./desktop-pages-harness";

const chat = () => chatOf([words("q", "看一下")], [turn()]);
const lead = { id: "m0", name: "统筹", roleId: uuid(101), chat: { sessionKey: `owned:${uuid(201)}` }, sessionId: uuid(201), sessionIds: [uuid(201)], state: "idle", lead: true };
const maker = { id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey: `owned:${sessionId}` }, sessionId, sessionIds: [sessionId], state: "idle" };

const goalA = uuid(6001), goalB = uuid(6002), goalC = uuid(6003);
const longName = "客人自己查得到订单：做到哪一步、还要多久、缺了什么、换成了什么、在哪里取、超时了找谁";
const reading = (n: number, value: number, readOn: string, source = "按当天小票数的") => ({ id: `r${n}`, measureId: "m", value, readOn, source, by: "统筹" });
const measure = (more: object = {}) => ({ id: "m", what: "每天走完的订单", unit: "单", target: 10, better: "higher", dueOn: "2026-12-10", setBy: "统筹", setAt: "2026-12-01T00:00:00Z",
  // The first was read before what is wanted was changed: the line does not break there.
  readings: [{ ...reading(1, 1, "2026-12-08"), measureId: "earlier" }, reading(2, 2, "2026-12-13"), reading(3, 3, "2026-12-18", "https://example.invalid/count")], more: true, unreadDays: 5, ...more });
const statusLabels: Record<string, string> = { achieved: "达成", partially_achieved: "部分达成", overdue_awaiting_review: "已到期待回看", in_progress: "进行中" };
const station = (goalId: string, n: number, name: string, status: string, dueOn: string, more: object = {}) =>
  ({ id: uuid(7000 + Number(goalId.slice(-1)) * 10 + n), goalId, name, dueOn, status, statusLabel: statusLabels[status], current: false, reviewForYou: false, ...more });
const stations = [
  station(goalA, 1, "菜单搬到网上", "achieved", "2026-12-03"), station(goalA, 2, "价格和库存对得上", "achieved", "2026-12-04"),
  station(goalA, 3, "后厨不问就知道做什么", "overdue_awaiting_review", "2026-12-10", { current: true, reviewForYou: true }),
  station(goalA, 4, "第一批订单走完", "partially_achieved", "2026-12-12"), station(goalA, 5, "试营业有结论", "in_progress", "2027-01-05"),
  station(goalB, 1, "客人问得到人", "achieved", "2026-12-20"), station(goalB, 2, "客人看得懂回复", "in_progress", "2027-01-20", { current: true }), station(goalB, 3, "客人不用问第二遍", "in_progress", "2027-01-25"),
];
const goals = (measures: boolean) => [
  { id: goalA, outcome: "网上点单每天都走得通", measure: measures ? measure() : null },
  { id: goalB, outcome: longName, measure: null },
  { id: goalC, outcome: "对账一笔不差", measure: measures ? measure({ id: "m2", what: "对账差错", unit: "笔", target: 2, better: "lower", dueOn: null, readings: [reading(4, 1, "2026-12-22")], more: false, unreadDays: null }) : null },
];
const goalMap = (more: object = {}) => read({ asOf: "2026-12-23T04:00:00Z", today: "2026-12-23", timeZone: "Asia/Shanghai", measures: true, goals: goals(true), stages: stations, tasks: [], truncated: false, ...more });
const scene = (map: unknown, more: object = {}) => ({
  "resource:team": read({ members: [maker, lead] }),
  "resource:goalMap": map,
  // What each station is to show: its own check, or else the first line of what is to be delivered.
  "resource:milestones": read({ stages: [{ id: stations[0]!.id, checkMethod: "跑满一天没出错" }, { id: stations[1]!.id, checkMethod: null }] }),
  "resource:stages": read([{ id: stations[1]!.id, deliverable: "菜单和收银一致\n别的几行" }]),
  ...more,
});

const toRoad = async (page: any) => {
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  const views = page.getByRole("group", { name: "看法" });
  await views.getByRole("button", { name: "走到哪" }).click();
  await stood(page);
  return views;
};
/** For half a second after the drawing came or was moved, a press on it is not taken: it was aimed at what stood there before. */
const settled = async (page: any) => { await stood(page); await page.waitForTimeout(600); };
const flat = async (locator: any): Promise<string> => (await locator.innerText()).replace(/\s+/g, " ");

test("走到哪: every goal on its line, with what it is watched by; a station opens that goal there", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { page, sent } = await open(t, dist, { chat: chat(), resources: scene(goalMap()) });
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  // The first time it is the canvas, as before.
  const views = page.getByRole("group", { name: "看法" });
  assert.equal(await views.getByRole("button", { name: "画布" }).getAttribute("aria-pressed"), "true");
  // The canvas's own cards of a goal say the number too.
  await page.getByRole("button", { name: "看这个目标：网上点单每天都走得通" }).getByText("现在 3 单，要到 10 单").waitFor({ timeout: 5_000 });
  await page.getByRole("button", { name: `看这个目标：${longName}` }).getByText("还没定看哪个数").waitFor({ timeout: 3_000 });
  assert.equal(await page.getByText("还没数").count(), 0);
  await views.getByRole("button", { name: "走到哪" }).click(); await stood(page);

  const card = page.getByRole("region", { name: "网上点单每天都走得通", exact: true });
  const said = await flat(card);
  for (const words of ["要到：每天走完的订单 10 单，12 月 10 日前", "现在：3 单", "5 天没读了", "12 月 18 日读的", "https://example.invalid/count", "走完 2 站，还有 3 站；过期 13 天"]) assert.ok(said.includes(words), `${words} in: ${said}`);
  assert.equal(await card.getByRole("img", { name: /读到过 3 次/ }).count(), 1);
  const second = page.getByRole("region", { name: longName, exact: true });
  assert.match(await flat(second), /要到：还没定看哪个数.*3 站，走完 1 站/);
  assert.equal(await second.getByRole("button", { name: "写得不对" }).count(), 0);
  // At its end: not a road any more, and listed below.
  assert.equal(await page.getByRole("region", { name: "对账一笔不差", exact: true }).count(), 0);
  await page.getByRole("region", { name: "走到终点的目标" }).getByRole("button", { name: "对账一笔不差" }).waitFor({ timeout: 3_000 });

  const first = page.getByRole("button", { name: /^菜单搬到网上，/ });
  assert.match(await flat(first), /达成 菜单搬到网上 要看到：跑满一天没出错 12-03/);
  assert.match(await flat(page.getByRole("button", { name: /^价格和库存对得上，/ })), /要看到：菜单和收银一致 /);
  assert.match(await flat(page.getByRole("button", { name: /^后厨不问就知道做什么，/ })), /统筹在数/);
  assert.equal(await page.getByText("等你回看").count(), 0);
  // The head counts the stations; pressing one lights those, and the rest steps back.
  const counted = page.getByRole("button", { name: /^统筹在数/ });
  assert.match(await flat(counted), /统筹在数 ?1/);
  assert.match(await flat(page.getByRole("button", { name: /^达成/ })), /达成 ?3/);
  await counted.click();
  await page.waitForFunction(() => [...document.querySelectorAll(".goal-card")].some(item => getComputedStyle(item).opacity === "0.3"), undefined, { timeout: 3_000 });
  assert.equal(await page.locator(".goal-card[data-on]").count(), 1);
  await counted.click();

  // Every station is reached with the keyboard.
  await first.focus(); await page.keyboard.press("Tab");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("价格和库存对得上，"), undefined, { timeout: 3_000 });

  // The numbers, newest first.
  await settled(page);
  await card.getByRole("button", { name: "看这些数" }).click();
  const numbers = page.getByRole("region", { name: "读到的数：网上点单每天都走得通" });
  assert.match(await flat(numbers), /12 月 18 日 3 单 .*12 月 13 日 2 单 .*12 月 8 日 1 单 .*更早的没列/);
  await numbers.getByRole("button", { name: "https://example.invalid/count" }).click();
  assert.deepEqual((await sent("external.open")).at(-1), { url: "https://example.invalid/count" });
  await page.keyboard.press("Escape"); await numbers.waitFor({ state: "detached", timeout: 3_000 });

  // Something written is wrong: it goes to 统筹 with which goal and what stands written now. Nothing is sent by itself.
  await settled(page);
  await card.getByRole("button", { name: "写得不对" }).click();
  const panel = page.getByRole("region", { name: "跟统筹说这个目标" });
  assert.match(await flat(panel), /要到：每天走完的订单 10 单/);
  assert.equal((await sent("chat.send")).length, 0);
  await panel.getByRole("textbox", { name: "哪里不对" }).fill("目标是每天 5 单"); await panel.getByRole("button", { name: "发送" }).click();
  await panel.getByText(/正在发：|放进跟统筹的对话里了/).first().waitFor({ timeout: 5_000 });
  const { target, content } = (await sent("chat.send")).at(-1);
  assert.deepEqual(target, { sessionKey: lead.chat.sessionKey });
  assert.equal(content, `【指着·目标】网上点单每天都走得通\n位置：目标 ${goalA}\n> 要到：每天走完的订单 10 单，12 月 10 日前\n> 现在：3 单，12 月 18 日读的，https://example.invalid/count\n【指着的到此】\n目标是每天 5 单`);
  // Esc in what is being written is not the card's; closing gives the keyboard back to what opened it.
  await panel.getByRole("textbox", { name: "哪里不对" }).focus(); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  assert.equal(await panel.count(), 1);
  await panel.getByRole("button", { name: "关闭" }).click();
  await page.waitForFunction(() => document.activeElement?.textContent === "写得不对", undefined, { timeout: 3_000 });

  // A station, by keyboard: the goal, on the canvas, at that station, and the keyboard there with it.
  await page.getByRole("button", { name: /^第一批订单走完，/ }).focus(); await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
  assert.equal(await views.getByRole("button", { name: "画布" }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "目标：网上点单每天都走得通" }).waitFor({ timeout: 3_000 });
  await page.locator("section[aria-label='试营业有结论'] [data-at]").waitFor({ timeout: 3_000 });
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-at"), undefined, { timeout: 3_000 });
  // The same station has the same saying there.
  assert.match(await flat(page.locator("section[aria-label='后厨不问就知道做什么']")), /统筹在数/);
  assert.equal(await page.getByText("等你回看").count(), 0);

  // Left and come back to, it is still at that station.
  await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  await page.locator("section[aria-label='试营业有结论'] [data-at]").waitFor({ timeout: 3_000 });

  // Come back to later, it is where one looked last.
  await views.getByRole("button", { name: "走到哪" }).click();
  await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  assert.equal(await views.getByRole("button", { name: "走到哪" }).getAttribute("aria-pressed"), "true");

  // At 1024 the head, with its states and the search box open, still stands on one line.
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.getByRole("button", { name: "搜索任务" }).click();
  const heads = await page.locator("header button, header input").evaluateAll((list: Element[]) => list.map(item => ({ name: item.getAttribute("aria-label") ?? (item as HTMLElement).innerText, left: item.getBoundingClientRect().left, right: item.getBoundingClientRect().right })));
  heads.sort((a: any, b: any) => a.left - b.left);
  for (const [n, box] of heads.entries()) assert.ok(box.right <= 1024 && (!n || box.left >= heads[n - 1].right - 1), JSON.stringify(heads));
  await page.getByRole("button", { name: "不找了" }).click();

  // A narrow window: the goal's card stands first and is all in sight.
  await page.setViewportSize({ width: 900, height: 700 }); await stood(page); await page.waitForTimeout(600);
  const canvas = await page.getByRole("application").boundingBox(), box = await card.boundingBox();
  assert.ok(box.x >= canvas.x - 1 && box.x + box.width <= canvas.x + canvas.width + 1, JSON.stringify([canvas, box]));
});

test("走到哪 with a service from before the number: the two lines are not there, and nothing says none is decided", { skip, timeout: 60_000 }, async t => {
  const dist = await pages();
  const { measures: _, ...old } = goalMap({ goals: goals(false) }).data as Record<string, unknown>;
  const { page } = await open(t, dist, { chat: chat(), resources: scene(read(old)) });
  await toRoad(page);
  const card = page.getByRole("region", { name: "网上点单每天都走得通", exact: true });
  await card.getByText("5 站，走完 2 站").waitFor({ timeout: 5_000 });
  await settled(page);
  for (const words of ["要到", "现在：", "还没定", "还没数", "写得不对", "看这些数"]) assert.equal(await page.getByText(words).count(), 0, words);
  await card.getByRole("button", { name: "看这 5 站" }).click();
  await page.getByRole("button", { name: "目标：网上点单每天都走得通" }).waitFor({ timeout: 3_000 });
  assert.equal(await page.getByText("还没定看哪个数").count(), 0);
});

test("走到哪 before there is a goal: one is asked for from 统筹, and its answer is where one is taken", { skip, timeout: 60_000 }, async t => {
  const dist = await pages();
  const { page, sent } = await open(t, dist, { chat: chat(), resources: scene(goalMap({ goals: [], stages: [] })) });
  await toRoad(page);
  await page.getByText("还没有目标").waitFor({ timeout: 5_000 });
  await page.getByText("跟统筹说你想要什么结果").waitFor({ timeout: 3_000 });
  assert.equal(await page.getByRole("button", { name: /^(达成|部分达成|统筹在数|全部)/ }).count(), 0);
  const box = page.getByRole("textbox", { name: "想要什么结果" });
  await box.fill("客人问一句，10 分钟内有人回");
  await page.evaluate(() => { (window as any).standing = { state: "applied" }; });
  await box.press("Enter");
  await page.getByRole("heading", { name: "统筹", level: 1 }).waitFor({ timeout: 8_000 });
  const { target, content } = (await sent("chat.send")).at(-1);
  assert.deepEqual([target, content], [{ sessionKey: lead.chat.sessionKey }, "客人问一句，10 分钟内有人回"]);
});

test("画布 in the smallest window: all three columns are in sight", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { page } = await open(t, dist, { chat: chat(), resources: scene(goalMap()) });
  for (const width of [760, 800]) {
    await page.setViewportSize({ width, height: 640 });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
    await stood(page); await page.waitForTimeout(600);
    const canvas = (await page.getByRole("application").boundingBox())!;
    const columns = [page.getByRole("button", { name: "看这个目标：网上点单每天都走得通" }), page.getByText("停在哪", { exact: true })];
    for (const column of columns) {
      const box = (await column.boundingBox())!;
      assert.ok(box.x >= canvas.x - 1 && box.x + box.width <= canvas.x + canvas.width + 1, `${width}: ${JSON.stringify([canvas, box])}`);
    }
    for (const card of await page.getByRole("application").getByRole("region").filter({ has: page.getByRole("heading") }).all()) {
      const box = (await card.boundingBox())!;
      assert.ok(box.x + box.width <= canvas.x + canvas.width + 1, `${width}: a card of 停在哪 is cut ${JSON.stringify([canvas, box])}`);
    }
  }
});
