// 团队 · 协作 (canvas board 55) looked at in a real browser: where the work stands, and what was handed on and waits. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, read, chatOf, open, pages, push } from "./desktop-pages-harness";
import { at, itsWork, work } from "./desktop-team-day";

const words = async (of: any) => ((await of.innerText()) as string).replace(/\s+/g, " ").trim();
const ink = (of: any) => of.evaluate((element: Element) => getComputedStyle(element).color);
const token = (page: any, name: string) => page.evaluate((name: string) => { const probe = document.createElement("i"); probe.style.color = `var(${name})`; document.body.append(probe); const seen = getComputedStyle(probe).color; probe.remove(); return seen; }, name);
const steps = (page: any) => page.getByRole("region", { name: "活停在哪一步" });
const list = (page: any, name: string) => page.getByRole("region", { name, exact: true });
const lines = (page: any, name: string) => list(page, name).getByRole("listitem");
const toWork = async (page: any) => {
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click();
  await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "协作" }).click(); await steps(page).waitFor({ timeout: 5_000 });
};
/** Of the lines of a list, the names of their Tasks. */
const titles = (page: any, name: string) => lines(page, name).evaluateAll((all: Element[]) => all.map(one => one.querySelector("[title]")!.getAttribute("title")));

test("the desktop pages: how the team hands its work on", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), now = at("14:42");

  await t.test("the five steps with how many stand at each, and what waits too long before what is in time", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsWork() });
    await toWork(page); await lines(page, "等太久了").first().waitFor({ timeout: 5_000 });
    assert.equal(await words(steps(page)), "今天进来 15 件 写清 2 件 最久 6 分钟，1 件还没派人 做 4 件 最久 2 小时 6 分 试 2 件 最久 2 小时 48 分 上线 1 件 最久 22 分钟 真用过 1 件 今天，还有 1 件等人用 退回 1 件");
    const danger = await token(page, "--danger"), count = (name: string) => steps(page).getByRole("button", { name: new RegExp(`^${name}`) }).locator("b").last();
    assert.deepEqual([await ink(count("试")), await ink(count("做")) === danger], [danger, false], "only the one most held up is red");
    // The longest first; who stands still among them from when it stopped; what waits for the person, theirs.
    assert.deepEqual(await titles(page, "等太久了"), ["团队交接报错修复", "导出改版", "退款几天到账，怎么答"]);
    assert.deepEqual(await titles(page, "正常等着"), ["登录页移动端修复", "订单页加备注", "导出文件名乱码", "设置页加搜索", "要不要补发服务费单"], "what nobody was asked for, and what is to be used another day, are only counted");
    const [late, still, yours] = [lines(page, "等太久了").nth(0), lines(page, "等太久了").nth(1), lines(page, "等太久了").nth(2)];
    assert.match(await words(late), /团队交接报错修复.*开 开发甲.*独 独立体验.*试 等它试.*2 小时 48 分.*叫过一次，试完登录页就接$/);
    assert.match(await words(still), /导出改版.*开 开发乙.*做 停住了.*2 小时 6 分.*看它怎么处理$/);
    assert.match(await words(yours), /退款几天到账，怎么答.*B 群助手.*你 你.*做 等你定.*52 分钟.*在“今天”等你$/);
    assert.deepEqual([await ink(late.getByText("2 小时 48 分")), await ink(yours.getByText("52 分钟"))], [danger, await token(page, "--warning")]);
    assert.match(await words(lines(page, "正常等着").nth(0)), /正在试.*45 分钟/, "taken up: it only says how long");
    assert.match(await words(lines(page, "正常等着").nth(2)), /独 独立体验.*开 开发甲.*退回重改.*12 分钟/);
    assert.match(await words(lines(page, "正常等着").nth(1)), /独 独立体验.*统 统筹.*试过了，等关掉/);
    await yours.getByRole("button", { name: "在“今天”等你" }).click(); await page.getByRole("heading", { name: "今天", level: 1 }).waitFor({ timeout: 5_000 });
    await toWork(page); await still.getByRole("button", { name: "看它怎么处理" }).click(); await page.getByRole("heading", { name: "统筹", level: 1 }).waitFor({ timeout: 5_000 });
    await toWork(page); await late.click({ position: { x: 700, y: 20 } });
    assert.ok((await page.evaluate(() => (window as any).subscribed as string[])).includes(`resource:task:${uuid(410)}`), "anywhere on a line opens its Task");
  });

  await t.test("a step pressed: only what stands there, and back", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsWork() });
    await toWork(page);
    const press = (name: string) => steps(page).getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await press("试"); await list(page, "停在“试”的").waitFor({ timeout: 5_000 });
    assert.deepEqual(await titles(page, "停在“试”的"), ["团队交接报错修复", "登录页移动端修复"]); assert.equal(await list(page, "等太久了").count(), 0);
    await press("写清"); await list(page, "停在“写清”的").waitFor({ timeout: 5_000 });
    assert.deepEqual(await titles(page, "停在“写清”的"), ["要不要补发服务费单", "以后再说的想法"]); assert.match(await words(lines(page, "停在“写清”的").nth(1)), /还没派人/);
    await press("真用过"); await list(page, "交了，等人用的").waitFor({ timeout: 5_000 }); assert.match(await words(lines(page, "交了，等人用的").first()), /发货单换格式.*小林.*真用过 还没到说好的那天$/, "and no time it has waited");
    await page.getByRole("button", { name: "看全部 8 件" }).click(); await list(page, "正常等着").waitFor({ timeout: 5_000 });
    await press("上线"); await press("上线"); await list(page, "等太久了").waitFor({ timeout: 5_000 });
    // The one who was opened is still there on the other side.
    await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "成员" }).click(); await page.getByRole("region", { name: "谁在做什么" }).waitFor({ timeout: 5_000 });
  });

  await t.test("who took it up is not read: nothing is said to wait too long till it is, and that it could not be read is said", async t => {
    const day = itsWork(), map = day.resources["resource:goalMap"], unread = (freshness: string) => ({ data: null, readAt: null, freshness, error: freshness === "failed" ? { code: "UNREACHABLE", message: "连不上" } : null });
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:goalMap": unread("checking") } });
    await toWork(page); await page.getByRole("status", { name: "还在读谁接了" }).waitFor({ timeout: 5_000 });
    assert.equal(await list(page, "等太久了").count(), 0); assert.match(await words(steps(page)), /真用过 没读到/);
    assert.notEqual(await ink(steps(page).getByRole("button", { name: /^试/ }).locator("b").last()), await token(page, "--danger"));
    await push(page, "resource:goalMap", unread("failed")); await list(page, "等太久了").getByRole("status").getByText("没读全", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await lines(page, "等太久了").count(), 2, "what waits for the person is not known to be theirs either");
    await push(page, "resource:goalMap", map); await page.getByText("没读全", { exact: true }).waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("not read again since: what was used today is not said to be none, and no wait grows past what is known", async t => {
    const day = itsWork(), old = { freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day });
    await toWork(page); await lines(page, "等太久了").first().waitFor({ timeout: 5_000 });
    await push(page, "resource:goalMap", { ...day.resources["resource:goalMap"] as object, readAt: at("1:00"), ...old }); await steps(page).getByText("没读到").waitFor({ timeout: 5_000 });
    // Ten minutes of waiting when it was read: whether somebody took it up in the hours after is not known.
    const wait = work(410, "团队交接报错修复", "试", "try", "9:50", { by: uuid(107), from: uuid(205) });
    await push(page, "resource:openWork", { ...read({ tasks: [wait], more: false }), readAt: at("10:00"), ...old }); await lines(page, "正常等着").getByText("10 分钟").waitFor({ timeout: 5_000 });
    assert.equal(await list(page, "等太久了").getByText("团队交接报错修复").count(), 0);
  });

  await t.test("two seats of one role: a Task that names the role is said to be neither's; one whose Turn goes on has it", async t => {
    const day = itsWork(), team = day.resources["resource:team"] as { data: { members: Array<{ id: string; roleId: string }> } };
    team.data.members.find(each => each.id === uuid(106))!.roleId = uuid(105);
    const tasks = [work(410, "团队交接报错修复", "试", "try", "11:54", { by: uuid(105), from: uuid(207) }), work(407, "设置页加搜索", "做", "again", "12:00", { by: uuid(205), from: uuid(107), back: true })];
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": { ...read({ tasks, more: false }), readAt: at("14:41") } } });
    await toWork(page); const late = lines(page, "等太久了").filter({ hasText: "团队交接报错修复" }); await late.waitFor({ timeout: 5_000 });
    assert.match(await words(late), /独立体验.*没认出是谁.*等对方试/); assert.equal(await late.getByText("开发甲").count(), 0);
    // The map was read before the Turn began; the Turn is among those of the day.
    assert.match(await words(lines(page, "正常等着").filter({ hasText: "设置页加搜索" })), /退回重改.*2 小时 42 分$/);
  });

  await t.test("nothing waits too long and nothing came back: no red, no line back, no empty list", async t => {
    const day = itsWork(), going = [work(407, "设置页加搜索", "做", "work", "9:30", { by: uuid(205) })];
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, [`resource:recovery:${uuid(206)}`]: read({ gate: { phase: "open" }, hold: null }), "resource:openWork": { ...read({ tasks: going, more: false }), readAt: at("14:41") } } });
    await toWork(page); await list(page, "正常等着").waitFor({ timeout: 5_000 });
    assert.equal(await words(steps(page)), "今天进来 15 件 写清 0 件 做 1 件 最久 5 小时 12 分 试 0 件 上线 0 件 真用过 1 件 今天");
    assert.equal(await list(page, "等太久了").count(), 0); assert.equal(await steps(page).getByRole("button").count(), 1, "where nothing stands there is nothing to press");
  });

  await t.test("more than are read, and a long list: at least so many, and the rest on a press", async t => {
    const day = itsWork(), many = Array.from({ length: 60 }, (_, n) => work(1000 + n, `第 ${n} 件活`, "试", "try", "10:00", { by: uuid(107), from: uuid(205) }));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": read({ tasks: many, more: true }),
      ...Object.fromEntries(many.map(task => [`resource:taskFollowUp:${task.id}`, read({ followUp: null })])) } });
    await toWork(page); await steps(page).getByText("至少 60 件").waitFor({ timeout: 5_000 });
    assert.equal(await lines(page, "等太久了").count(), 20); await page.getByRole("button", { name: "看全部 61 件" }).click(); assert.equal(await lines(page, "等太久了").count(), 61, "with the one that stands still at a Task that is not among them");
    assert.equal(await lines(page, "等太久了").getByText("没读", { exact: true }).count(), 40, "what was written of the rest is not read, which is not that nothing was");
  });

  for (const width of [900, 1100, 1440]) await t.test(`in a window of ${width} nothing runs over, and each line says who, what, where and how long`, async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsWork() });
    await page.setViewportSize({ width, height: 800 }); await toWork(page); await lines(page, "等太久了").first().waitFor({ timeout: 5_000 });
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("html, .overflow-y-auto, section > div")].filter(one => one.scrollWidth > one.clientWidth + 1).map(one => one.className)), []);
    for (const said of ["开发甲", "独立体验", "团队交接报错修复", "等它试", "2 小时 48 分"])
      assert.equal(await lines(page, "等太久了").first().getByText(said, { exact: true }).evaluate((of: Element) => of.clientWidth > 0 && of.scrollWidth <= of.clientWidth + 1 || getComputedStyle(of).display === "inline"), true, said);
    // No step's words are cut, and none reaches into its neighbour.
    assert.deepEqual(await steps(page).evaluate((of: Element) => [...of.querySelectorAll("button, button span, button b")].filter(one => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== "inline").map(one => one.textContent)), []);
  });
});
