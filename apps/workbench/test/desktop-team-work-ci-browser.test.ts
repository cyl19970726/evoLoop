// 团队 · 协作 (canvas board 55) looked at in a real browser: where the work stands, and what was handed on and waits. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, read, chatOf, open, pages, push } from "./desktop-pages-harness";
import { at, itsTask, itsWork, turnOf, work } from "./desktop-team-day";

const words = async (of: any) => ((await of.innerText()) as string).replace(/\s+/g, " ").trim();
const ink = (of: any) => of.evaluate((element: Element) => getComputedStyle(element).color);
const token = (page: any, name: string) => page.evaluate((name: string) => { const probe = document.createElement("i"); probe.style.color = `var(${name})`; document.body.append(probe); const seen = getComputedStyle(probe).color; probe.remove(); return seen; }, name);
const steps = (page: any) => page.getByRole("region", { name: "活停在哪一步" });
const list = (page: any, name: string) => page.getByRole("region", { name, exact: true });
const lines = (page: any, name: string) => list(page, name).getByRole("listitem");
const column = (page: any, title: string) => page.getByRole("region", { name: `${title}这件活`, exact: true });
/** Of a part of the column, what each of its lines says. A mark beside one has no words. */
const said = (page: any, title: string, part: string) => column(page, title).getByRole("region", { name: part, exact: true }).getByRole("listitem").evaluateAll((all: HTMLElement[]) => all.map(one => [...one.children].map(each => ((each as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ")));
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
    // Wide enough for the bars, which a list of less than a thousand has no room for.
    await page.setViewportSize({ width: 1440, height: 800 });
    await toWork(page); await lines(page, "耽搁了").first().waitFor({ timeout: 5_000 });
    assert.equal(await words(steps(page)), "今天进来 15 件 写清 2 件 最久 6 分钟，1 件还没派人 做 4 件 最久 2 小时 6 分 试 2 件 最久 2 小时 48 分 上线 1 件 最久 22 分钟 真用过 1 件 今天，还有 1 件等人用 退回 1 件");
    const danger = await token(page, "--danger"), count = (name: string) => steps(page).getByRole("button", { name: new RegExp(`^${name}`) }).locator("b").last();
    assert.deepEqual([await ink(count("试")), await ink(count("做")) === danger], [danger, false], "only the one most held up is red");
    // The longest first; who stands still among them from when it stopped; what waits for the person, theirs.
    assert.deepEqual(await titles(page, "耽搁了"), ["团队交接报错修复", "退款几天到账，怎么答"]);
    assert.deepEqual(await titles(page, "没耽搁"), ["导出改版", "登录页移动端修复", "订单页加备注", "导出文件名乱码", "设置页加搜索", "要不要补发服务费单", "以后再说的想法"], "what nobody was asked for comes last; what is to be used another day is only counted");
    // As many Tasks as the first four steps come to.
    assert.deepEqual([await words(list(page, "耽搁了").locator("h2 + span")), await words(list(page, "没耽搁").locator("h2 + span"))], ["2 件", "7 件"]);
    const [late, still, yours] = [lines(page, "耽搁了").nth(0), lines(page, "没耽搁").nth(0), lines(page, "耽搁了").nth(1)];
    assert.match(await words(late), /团队交接报错修复.*开 开发甲.*独 独立体验.*试 等独立体验试.*2 小时 48 分.*叫过一次，试完登录页就接$/);
    assert.match(await words(still), /导出改版.*开 开发乙.*做 停住了：连不上模型 2 小时 6 分 统筹 15:00 再看$/);
    assert.match(await words(lines(page, "没耽搁").nth(6)), /以后再说的想法 统 统筹 写清 还没派人/);
    assert.match(await words(yours), /退款几天到账，怎么答.*B 群助手.*你 你.*做 等你定.*52 分钟.*在“今天”等你$/);
    assert.deepEqual([await ink(late.getByText("2 小时 48 分")), await ink(yours.getByText("52 分钟"))], [danger, await token(page, "--warning")]);
    // How long, as a bar: full at three hours, red from the half hour on.
    const bars = await late.locator("span.bg-border > span").evaluateAll((all: Element[]) => all.map(each => { const { left, width } = each.getBoundingClientRect(), of = each.parentElement!.getBoundingClientRect(); return [Math.round((left - of.left) / of.width * 100), Math.round(width / of.width * 100), Math.round(of.width)]; }));
    assert.deepEqual(bars, [[0, 17, 180], [17, 77, 180]]);
    // One that nobody handed on names who is at it, where the others name who had it.
    const first = (line: any) => line.locator("span.truncate, b").first().evaluate((element: Element) => Math.round(element.getBoundingClientRect().left));
    assert.equal(await first(still.getByText("开发乙", { exact: true }).locator("..")), await first(late.getByText("开发甲", { exact: true }).locator("..")));
    assert.match(await words(lines(page, "没耽搁").nth(1)), /正在试.*45 分钟/, "taken up: it only says how long");
    assert.match(await words(lines(page, "没耽搁").nth(3)), /独 独立体验.*开 开发甲.*返工.*12 分钟/);
    assert.match(await words(lines(page, "没耽搁").nth(2)), /独 独立体验.*统 统筹.*试过了，等关掉/);
    await yours.getByRole("button", { name: "在“今天”等你" }).click(); await page.getByRole("heading", { name: "今天", level: 1 }).waitFor({ timeout: 5_000 });
    // Its time is over and nothing newer was written: it waits too long after all, and says so. With no time written there is the way to the lead, who was told of it; where they were not, what was written, or that it is not read.
    const follow = (nextCheckAt: string | null) => push(page, `resource:taskFollowUp:${uuid(408)}`, read({ followUp: { actionTaken: "已让它先看布局那条测试。", nextCheckAt, publication: null, actorId: "as-0", updatedAt: at("12:41") } })), stopped = lines(page, "耽搁了").filter({ hasText: "导出改版" });
    await toWork(page); await follow(at("14:00")); await stopped.getByText("说好 14:00 再看，还没有新的").waitFor({ timeout: 5_000 }); assert.deepEqual(await titles(page, "耽搁了"), ["团队交接报错修复", "导出改版", "退款几天到账，怎么答"]);
    await follow(null); await stopped.getByRole("button", { name: "看它怎么处理" }).click(); await page.getByRole("heading", { name: "统筹", level: 1 }).waitFor({ timeout: 5_000 });
    await toWork(page); await push(page, `resource:taskTold:${uuid(408)}`, read({ told: [] })); await stopped.getByText("已让它先看布局那条测试", { exact: true }).waitFor({ timeout: 5_000 }); assert.equal(await stopped.getByRole("button", { name: "看它怎么处理" }).count(), 0);
    await push(page, `resource:taskFollowUp:${uuid(408)}`, { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } }); await stopped.getByText("没读", { exact: true }).waitFor({ timeout: 5_000 });
    // Anywhere on a line opens it: the bar too, which lies on top of it.
    await toWork(page); await late.waitFor({ timeout: 5_000 });
    const bar = (await late.locator("span.bg-border").boundingBox())!; await page.mouse.click(bar.x + bar.width * 0.7, bar.y + bar.height / 2);
    await column(page, "团队交接报错修复").waitFor({ timeout: 5_000 });
  });

  await t.test("成员 says how much of it is held up and how much is not, by the counts the two lists have, and leads there; what was not read is not said to be nothing", async t => {
    const day = itsWork(), failed = { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day });
    await page.getByRole("button", { name: /^团队/ }).first().click();
    const waits = page.getByRole("button", { name: /看协作/ }); await waits.waitFor({ timeout: 5_000 });
    assert.equal(await words(waits), "耽搁了 2 件 没耽搁 7 件 看协作");
    const dot = () => waits.locator("span[aria-hidden]").first().evaluate((element: Element) => getComputedStyle(element).backgroundColor), danger = await token(page, "--danger"); assert.equal(await dot(), danger);
    // The narrowest the window gets: each of the two stays in one piece, and nothing runs out at the side.
    const before = page.viewportSize(); await page.setViewportSize({ width: 760, height: 800 });
    assert.equal(await waits.evaluate((element: Element) => element.scrollWidth <= element.clientWidth && [...element.querySelectorAll("b")].every(each => each.parentElement!.getClientRects().length === 1)), true); await page.setViewportSize(before);
    await push(page, "resource:goalMap", failed); await waits.getByText("没读全", { exact: true }).waitFor({ timeout: 5_000 }); await push(page, "resource:openWork", { ...day.resources["resource:openWork"] as object, data: { ...(day.resources["resource:openWork"] as any).data, more: true } });
    // What waits for the person is not known to be theirs, nor for whom else it is: it stands in the other one, so neither is "at least", and nothing is red.
    await page.getByRole("button", { name: /^耽搁了 1 件\s*没耽搁 8 件\s*没读全/ }).waitFor({ timeout: 5_000 }); assert.notEqual(await dot(), danger);
    // Nothing is left open and nobody stands still, as far as was read.
    await push(page, `resource:recovery:${uuid(206)}`, read({ gate: { phase: "open" }, hold: null })); await push(page, "resource:openWork", { ...day.resources["resource:openWork"] as object, data: { tasks: [], more: false } }); await page.getByRole("button", { name: /^有没有耽搁没读全/ }).waitFor({ timeout: 5_000 }); assert.equal(await waits.getByText("没读全", { exact: true }).count(), 0);
    await push(page, `resource:recovery:${uuid(206)}`, day.resources[`resource:recovery:${uuid(206)}`]);
    await push(page, "resource:goalMap", day.resources["resource:goalMap"]); await push(page, "resource:openWork", failed); await page.getByRole("button", { name: /有没有耽搁没读到/ }).waitFor({ timeout: 5_000 });
    await push(page, "resource:openWork", day.resources["resource:openWork"]); await waits.click(); await lines(page, "耽搁了").first().waitFor({ timeout: 5_000 }); assert.equal(await lines(page, "耽搁了").count(), 2);
    // Not all of the list came: 协作 says "at least" where 成员 does.
    const heads = async () => [await words(list(page, "耽搁了").locator("h2 + span")), await words(list(page, "没耽搁").locator("h2 + span"))];
    assert.deepEqual(await heads(), ["2 件", "7 件"]);
    await push(page, "resource:openWork", { ...day.resources["resource:openWork"] as object, data: { ...(day.resources["resource:openWork"] as any).data, more: true } });
    await list(page, "耽搁了").getByText("至少 2 件", { exact: true }).waitFor({ timeout: 5_000 }); assert.deepEqual(await heads(), ["至少 2 件", "至少 7 件"]);
  });

  await t.test("a step pressed: only what stands there, and back", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsWork() });
    await toWork(page);
    const press = (name: string) => steps(page).getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await press("试"); await list(page, "停在“试”的").waitFor({ timeout: 5_000 });
    assert.deepEqual(await titles(page, "停在“试”的"), ["团队交接报错修复", "登录页移动端修复"]); assert.equal(await list(page, "耽搁了").count(), 0);
    await press("写清"); await list(page, "停在“写清”的").waitFor({ timeout: 5_000 });
    assert.deepEqual(await titles(page, "停在“写清”的"), ["要不要补发服务费单", "以后再说的想法"]); assert.match(await words(lines(page, "停在“写清”的").nth(1)), /还没派人/);
    await press("真用过"); await list(page, "交了，等人用的").waitFor({ timeout: 5_000 }); assert.match(await words(lines(page, "交了，等人用的").first()), /发货单换格式.*小林.*真用过 还没到说好的那天$/, "and no time it has waited");
    await page.getByRole("button", { name: "看全部 9 件" }).click(); await list(page, "没耽搁").waitFor({ timeout: 5_000 });
    await press("上线"); await press("上线"); await list(page, "耽搁了").waitFor({ timeout: 5_000 });
    // The one who was opened is still there on the other side.
    await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "成员" }).click(); await page.getByRole("region", { name: "谁在做什么" }).waitFor({ timeout: 5_000 });
  });

  await t.test("who took it up is not read: nothing is said to wait too long till it is, and that it could not be read is said", async t => {
    const day = itsWork(), map = day.resources["resource:goalMap"], unread = (freshness: string) => ({ data: null, readAt: null, freshness, error: freshness === "failed" ? { code: "UNREACHABLE", message: "连不上" } : null });
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:goalMap": unread("checking") } });
    await toWork(page); await page.getByRole("status", { name: "还在读谁接了" }).waitFor({ timeout: 5_000 });
    assert.equal(await list(page, "耽搁了").count(), 0); assert.match(await words(steps(page)), /真用过 没读到/);
    assert.notEqual(await ink(steps(page).getByRole("button", { name: /^试/ }).locator("b").last()), await token(page, "--danger"));
    await push(page, "resource:goalMap", unread("failed")); await list(page, "耽搁了").getByRole("status").getByText("没读全", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await lines(page, "耽搁了").count(), 1, "what waits for the person is not known to be theirs either");
    await push(page, "resource:goalMap", map); await page.getByText("没读全", { exact: true }).first().waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("the list itself comes last: what was written of the work in it is waited for all the same, and nothing is put in one list to be taken to the other", async t => {
    const day = itsWork(), going = { data: null, readAt: null, freshness: "checking", error: null }, tried = `resource:taskFollowUp:${uuid(410)}`;
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": going, [tried]: going } });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click(); await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "协作" }).click(); await page.waitForTimeout(300);
    await push(page, "resource:openWork", day.resources["resource:openWork"]); await page.getByRole("status", { name: "还在读谁接了" }).waitFor({ timeout: 5_000 });
    assert.equal(await list(page, "耽搁了").count(), 0); await push(page, tried, day.resources[tried]); await page.getByRole("status", { name: "还在读谁接了" }).waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual(await titles(page, "耽搁了"), ["团队交接报错修复", "退款几天到账，怎么答"]);
  });

  await t.test("one asked to try it who cannot: who made it is not said to try their own", async t => {
    const day = itsWork(), map = day.resources["resource:goalMap"] as { data: { tasks: object[] } }, one = { ...map.data.tasks.at(-1), id: uuid(410), title: "团队交接报错修复", place: "waiting_other", waitingOn: "开发甲" };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:goalMap": { ...map, data: { ...map.data, tasks: [one] } },
      "resource:openWork": { ...read({ tasks: [work(410, "团队交接报错修复", "试", "try", "11:54", { by: "owner", from: uuid(205) })], more: false }), readAt: at("14:41") } } });
    await toWork(page); const line = lines(page, "耽搁了").filter({ hasText: "团队交接报错修复" }); await line.waitFor({ timeout: 5_000 });
    assert.match(await words(line), /开发甲.*还没人试/); assert.doesNotMatch(await words(line), /等开发甲试/);
    // Whoever else it is that cannot; but where the map has somebody who did not make it, that is whom it waits for.
    const asks = async (by: string, waitingOn: string) => { await push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: [{ ...one, waitingOn }] } }); await push(page, "resource:openWork", { ...read({ tasks: [work(410, "团队交接报错修复", "试", "try", "11:54", { by, from: uuid(205) })], more: false }), readAt: at("14:41") }); };
    await asks("owner", "小林"); await line.getByText("等小林试").waitFor({ timeout: 5_000 }); await asks("person-else", "开发甲"); await line.getByText("还没人试").waitFor({ timeout: 5_000 });
  });

  await t.test("not read again since: what was used today is not said to be none, and no wait grows past what is known", async t => {
    const day = itsWork(), old = { freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day });
    await toWork(page); await lines(page, "耽搁了").first().waitFor({ timeout: 5_000 });
    await push(page, "resource:goalMap", { ...day.resources["resource:goalMap"] as object, readAt: at("1:00"), ...old }); await steps(page).getByText("没读到").waitFor({ timeout: 5_000 });
    // Ten minutes of waiting when it was read: whether somebody took it up in the hours after is not known.
    const wait = work(410, "团队交接报错修复", "试", "try", "9:50", { by: uuid(107), from: uuid(205) });
    await push(page, "resource:openWork", { ...read({ tasks: [wait], more: false }), readAt: at("10:00"), ...old }); await lines(page, "没耽搁").getByText("10 分钟").waitFor({ timeout: 5_000 });
    assert.equal(await list(page, "耽搁了").getByText("团队交接报错修复").count(), 0);
  });

  await t.test("two seats of one role: a Task that names the role is said to be neither's; one whose Turn goes on has it", async t => {
    const day = itsWork(), team = day.resources["resource:team"] as { data: { members: Array<{ id: string; roleId: string }> } };
    team.data.members.find(each => each.id === uuid(106))!.roleId = uuid(105);
    const tasks = [work(410, "团队交接报错修复", "试", "try", "11:54", { by: uuid(105), from: uuid(207) }), work(407, "设置页加搜索", "做", "again", "12:00", { by: uuid(205), from: uuid(107), back: true })];
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": { ...read({ tasks, more: false }), readAt: at("14:41") } } });
    await toWork(page); const late = lines(page, "耽搁了").filter({ hasText: "团队交接报错修复" }); await late.waitFor({ timeout: 5_000 });
    assert.match(await words(late), /独立体验.*没认出是谁.*等对方试/); assert.equal(await late.getByText("开发甲").count(), 0);
    // The map was read before the Turn began; the Turn is among those of the day.
    assert.match(await words(lines(page, "没耽搁").filter({ hasText: "设置页加搜索" })), /返工.*2 小时 42 分$/);
  });

  await t.test("what a Session of the person's own left to the lead stands at 做, waits for the lead, and says so once", async t => {
    const day = itsWork(), left = (n: number, title: string, since: string, why: string) => work(n, title, "做", "lead", since, { by: "leader", why });
    // By their name, whatever that is.
    (day.resources["resource:team"] as { data: { members: Array<{ name: string; lead?: boolean }> } }).data.members.find(each => each.lead)!.name = "小周";
    const note = (actionTaken: string, when: string, reason = "服务照 PR 登记的任务，服务记的。", nextCheckAt: string | null = at("14:00", 1)) => read({ followUp: { actionTaken, reason, nextCheckAt, publication: null, actorId: "as-0", updatedAt: at(when) } });
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, [`resource:recovery:${uuid(206)}`]: read({ gate: { phase: "open" }, hold: null }),
      "resource:openWork": { ...read({ tasks: [left(407, "设置页加搜索", "13:00", "merged"), left(411, "导出文件名乱码", "14:30", "stuck"), left(416, "对账单加合计", "12:41", "merged")], more: false }), readAt: at("14:41") },
      [`resource:taskFollowUp:${uuid(407)}`]: note("PR 已经合了，任务还没交付好，等组长收。", "13:00"), [`resource:taskFollowUp:${uuid(411)}`]: note("会话接着做不下去，原因由服务发给组长，等组长定。", "14:30"),
      [`resource:taskFollowUp:${uuid(416)}`]: note("我来收，先看一眼。", "13:10", "记一笔", null) } });
    await page.setViewportSize({ width: 1440, height: 800 }); await toWork(page); await lines(page, "耽搁了").first().waitFor({ timeout: 5_000 });
    assert.match(await words(steps(page)), /写清 0 件 做 3 件 最久 2 小时 1 分 试 0 件/); assert.equal(await page.getByText("还没派人").count(), 0);
    // What the lead wrote of it since is theirs, and is said after it.
    assert.match(await words(lines(page, "耽搁了").nth(0)), /^对账单加合计 小 小周 做 PR 已经合了，等小周收 2 小时 1 分 我来收，先看一眼$/);
    assert.match(await words(lines(page, "耽搁了").nth(1)), /^设置页加搜索 小 小周 做 PR 已经合了，等小周收 1 小时 42 分$/);
    assert.match(await words(lines(page, "没耽搁")), /^导出文件名乱码 小 小周 做 会话做不下去，等小周定 12 分钟$/);
    // All of it is there to be read, on two lines where one is too short, and nothing of it only under the pointer.
    for (const width of [1440, 1000, 760]) {
      await page.setViewportSize({ width, height: 800 });
      const cut = await page.locator("main li span[title]").evaluateAll((all: Element[]) => all.filter(one => /^PR|^会话/.test(one.getAttribute("title")!)).map(one => [one.scrollWidth - one.clientWidth, one.scrollHeight - one.clientHeight]));
      assert.deepEqual(cut, [[0, 0], [0, 0], [0, 0]], `${width} wide`);
    }
  });

  await t.test("what was sent back is to be made again, whether who has it goes on or stands still: that they do is said beside their name", async t => {
    const day = itsWork(), map = day.resources["resource:goalMap"] as any, recovery = day.resources[`resource:recovery:${uuid(206)}`] as any, sent = (more: object) => work(411, "导出文件名乱码", "做", "again", "14:30", { by: uuid(206), from: uuid(107), back: true, ...more });
    const board = (more: object = {}) => ({ ...read({ tasks: [sent(more)], more: false }), readAt: at("14:41") }), stands = (more: object) => read({ ...recovery.data, causeTaskId: uuid(411), ...more }), whole = itsTask().resources[`resource:task:${uuid(410)}`] as any;
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": board(), [`resource:recovery:${uuid(206)}`]: stands({ gate: { phase: "open" }, hold: null }),
      [`resource:task:${uuid(411)}`]: read({ ...whole.data, task: { ...whole.data.task, id: uuid(411), title: "导出文件名乱码" }, deliveries: [] }) } });
    await page.setViewportSize({ width: 1440, height: 800 }); await toWork(page); const line = page.getByRole("main").getByRole("listitem").filter({ hasText: "导出文件名乱码" });
    await line.waitFor({ timeout: 5_000 }); assert.match(await words(line), /独 独立体验 开 开发乙 做 返工 12 分钟/);
    const again = line.getByText("返工", { exact: true }), red = await token(page, "--danger"); assert.equal(await ink(again), red);
    await push(page, "resource:openWork", board({ waits: "work" })); await page.waitForTimeout(100); assert.match(await words(line), /返工 12 分钟/, "at it again"); assert.equal(await ink(again), await token(page, "--running"));
    // Opened, it says so at the top, in the colour of what goes on; and red and since when with nobody at it. Given out again and not taken yet, it is so still.
    await line.getByRole("button", { name: "导出文件名乱码" }).click(); const top = column(page, "导出文件名乱码").locator("header"); await top.getByText("返工 12 分钟", { exact: true }).waitFor({ timeout: 5_000 }); assert.equal(await ink(top.getByText("返工 12 分钟", { exact: true })), await token(page, "--running"));
    for (const waits of ["take", "turn", "hand", "assign"]) { await push(page, "resource:openWork", board({ waits })); await top.getByText("返工，等了 12 分钟", { exact: true }).waitFor({ timeout: 3_000 }); assert.match(await words(line), /返工 12 分钟/, waits); assert.deepEqual([await ink(again), await ink(top.getByText("返工，等了 12 分钟", { exact: true }))], [red, red]); }
    await push(page, "resource:openWork", board({ waits: "work" })); await page.keyboard.press("Escape"); await top.waitFor({ state: "detached", timeout: 3_000 });
    // The longest there is to say of it still fits beside the name.
    await push(page, `resource:recovery:${uuid(206)}`, stands({ gate: { ...recovery.data.gate, failureCategory: "context_window_exceeded" } })); const why = line.getByText("停住了：对话太长，超过了模型的上限"); await why.waitFor({ timeout: 5_000 });
    assert.match(await words(line), /^导出文件名乱码 开 开发乙 停住了：对话太长，超过了模型的上限 做 返工 2 小时 6 分/); assert.deepEqual([await ink(why), await ink(again)], [red, red]);
    // Asked of the person besides, it is for them alone: theirs in its words, its colour and its way, whatever the lead was told of it. Answered, it is to be made again.
    const asked = (more: object) => push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: [...map.data.tasks, { ...map.data.tasks[0], id: uuid(411), title: "导出文件名乱码", ...more }] } }), way = line.getByRole("button", { name: "在“今天”等你" }), yellow = await token(page, "--warning");
    await push(page, `resource:taskTold:${uuid(411)}`, read({ told: [{ sessionId: uuid(200), at: at("12:36") }] })); await line.getByRole("button", { name: "看它怎么处理" }).waitFor({ timeout: 5_000 });
    await asked({ place: "waiting_you", since: at("14:00"), forYou: true }); await way.waitFor({ timeout: 5_000 });
    assert.match(await words(line), /^导出文件名乱码 开 开发乙 停住了：对话太长，超过了模型的上限 做 等你定 42 分钟 在“今天”等你$/, "since they were asked, not since it stopped"); assert.deepEqual([await ink(why), await ink(way), await ink(line.getByText("42 分钟"))], [red, yellow, yellow]); assert.deepEqual(await titles(page, "耽搁了"), ["导出文件名乱码"]);
    const bar = line.locator("span.bg-border > span"); assert.deepEqual([await bar.count(), await bar.last().evaluate((one: Element) => getComputedStyle(one).backgroundColor)], [2, yellow], "from the half hour on, as with the rest of theirs");
    // Asked less than half an hour ago, it is in time, however long it stands still; and not told when they were asked, no time is written.
    await asked({ place: "waiting_you", since: at("14:27"), forYou: true }); await line.getByText("15 分钟", { exact: true }).waitFor({ timeout: 5_000 }); assert.deepEqual(await titles(page, "没耽搁"), ["导出文件名乱码"]);
    await asked({ place: "waiting_you", since: null, forYou: true }); await line.getByText("15 分钟", { exact: true }).waitFor({ state: "detached", timeout: 5_000 }); assert.match(await words(line), /做 等你定 在“今天”等你$/);
    // Making it again broke off, and to the map it is to be made again: that they were asked, and when, the card alone tells.
    const cards = (...items: object[]) => push(page, "resource:decisions", read({ items, observedAt: at("14:41"), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] })), card = (n: number, clock: string) => ({ kind: "decision_request", id: uuid(n), title: "乱码要不要一起改", detail: "", proposedBy: "开发乙", at: at(clock), taskId: uuid(411), options: ["改", "不改"], version: 1, sessionId: uuid(206) });
    await asked({ place: "rework", since: at("12:36") }); await again.waitFor({ timeout: 5_000 }); await cards(card(701, "14:20"), card(702, "13:42")); await way.waitFor({ timeout: 5_000 });
    assert.match(await words(line), /做 等你定 1 小时 在“今天”等你$/); assert.deepEqual(await titles(page, "耽搁了"), ["导出文件名乱码"]);
    await cards(); await again.waitFor({ timeout: 5_000 }); await asked({ place: "waiting_you", since: at("14:00"), forYou: true }); await line.getByText("42 分钟").waitFor({ timeout: 5_000 });
    await line.getByRole("button", { name: "导出文件名乱码" }).click(); const mine = column(page, "导出文件名乱码"); await mine.getByRole("button", { name: "在“今天”等你" }).waitFor({ timeout: 5_000 });
    const steps_ = await said(page, "导出文件名乱码", "走到哪一步"); assert.match(steps_.at(-2)!, /停住了：对话太长/); assert.equal(steps_.at(-1), "现在 在“今天”等你");
    await page.keyboard.press("Escape"); await mine.waitFor({ state: "detached", timeout: 3_000 }); await asked({ place: "rework" }); await again.waitFor({ timeout: 5_000 }); assert.equal(await way.count(), 0);
    for (const width of [1440, 1000, 760]) { await page.setViewportSize({ width, height: 800 }); assert.deepEqual(await why.evaluate((one: Element) => [one.scrollWidth - one.clientWidth, document.documentElement.scrollWidth - innerWidth]), [0, 0], `${width} wide`); }
    await page.setViewportSize({ width: 1440, height: 800 }); await line.getByRole("button", { name: "导出文件名乱码" }).click(); await column(page, "导出文件名乱码").getByText("返工", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("nothing waits too long and nothing came back: no red, no line back, no empty list", async t => {
    const day = itsWork(), going = [work(407, "设置页加搜索", "做", "work", "9:30", { by: uuid(205) })];
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, [`resource:recovery:${uuid(206)}`]: read({ gate: { phase: "open" }, hold: null }), "resource:openWork": { ...read({ tasks: going, more: false }), readAt: at("14:41") } } });
    await toWork(page); await list(page, "没耽搁").waitFor({ timeout: 5_000 });
    assert.equal(await words(steps(page)), "今天进来 15 件 写清 0 件 做 1 件 最久 5 小时 12 分 试 0 件 上线 0 件 真用过 1 件 今天");
    assert.equal(await list(page, "耽搁了").count(), 0); assert.equal(await steps(page).getByRole("button").count(), 1, "where nothing stands there is nothing to press");
  });

  await t.test("more than are read, and a long list: at least so many, and the rest on a press", async t => {
    const day = itsWork(), many = Array.from({ length: 60 }, (_, n) => work(1000 + n, `第 ${n} 件活`, "试", "try", "10:00", { by: uuid(107), from: uuid(205) }));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": read({ tasks: many, more: true }),
      ...Object.fromEntries(many.map(task => [`resource:taskFollowUp:${task.id}`, read({ followUp: null })])) } });
    await toWork(page); await steps(page).getByText("至少 60 件").waitFor({ timeout: 5_000 });
    assert.equal(await lines(page, "耽搁了").count(), 20); await page.getByRole("button", { name: "看读到的 60 件" }).click(); assert.equal(await lines(page, "耽搁了").count(), 61, "with the one that stands still at a Task that is not among them");
    assert.equal(await lines(page, "耽搁了").getByText("没读", { exact: true }).count(), 41, "what was written of the rest is not read, which is not that nothing was: it is asked for twenty, the one that stands still among them");
    // Where one of them takes the place of the list, the way back is to its line, however far down that is.
    await page.setViewportSize({ width: 900, height: 700 }); await list(page, "耽搁了").getByRole("button", { name: "第 45 件活", exact: true }).click(); await column(page, "第 45 件活").waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape"); await list(page, "耽搁了").waitFor({ timeout: 5_000 }); assert.equal(await lines(page, "耽搁了").count(), 61);
    assert.deepEqual(await page.evaluate(() => { const at = document.activeElement!, { top, bottom } = at.getBoundingClientRect(); return [at.textContent, top >= 0 && bottom <= innerHeight]; }), ["第 45 件活", true]);
  });

  for (const width of [900, 1100, 1440]) await t.test(`in a window of ${width} nothing runs over, and each line says who, what, where and how long`, async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsWork() });
    await page.setViewportSize({ width, height: 800 }); await toWork(page); await lines(page, "耽搁了").first().waitFor({ timeout: 5_000 });
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("html, .overflow-y-auto, section > div")].filter(one => one.scrollWidth > one.clientWidth + 1).map(one => one.className)), []);
    for (const said of ["开发甲", "独立体验", "团队交接报错修复", "等独立体验试", "2 小时 48 分"])
      assert.equal(await lines(page, "耽搁了").first().getByText(said, { exact: true }).evaluate((of: Element) => of.clientWidth > 0 && of.scrollWidth <= of.clientWidth + 1 || getComputedStyle(of).display === "inline"), true, said);
    // No step's words are cut, and none reaches into its neighbour.
    assert.deepEqual(await steps(page).evaluate((of: Element) => [...of.querySelectorAll("button, button span, button b")].filter(one => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== "inline").map(one => one.textContent)), []);
  });

  await t.test("one of them opened: how it came to lie there, what was said and handed over with it, and the way to it and back", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsTask() }), title = "团队交接报错修复", one = column(page, title);
    await page.setViewportSize({ width: 1440, height: 900 }); await toWork(page); await list(page, "耽搁了").getByRole("button", { name: title }).click(); await one.waitFor({ timeout: 5_000 });
    assert.match(await words(one), /^团队交接报错修复 看这件活 开 开发甲 独 独立体验 等了 2 小时 48 分/); assert.equal(await ink(one.getByText("等了 2 小时 48 分")), await token(page, "--danger"));
    await one.getByRole("region", { name: "交了什么" }).getByText("PR 的检查还在跑").waitFor({ timeout: 5_000 });
    assert.deepEqual(await said(page, title, "走到哪一步"), ["11:54 开发甲交了", "12:30 独立体验在忙“导出”，到 13:15", "13:20 统筹：叫过一次，试完登录页就接", "13:57 独立体验正在忙“登录页移动端修复”"]);
    assert.deepEqual(await said(page, title, "交了什么"), ["PR #12 修交接报错 开着", "交以前自己检查过，通过", "PR 的检查还在跑"]);
    // Four lines of what was said, and the rest on a press; its marks are not written out.
    const spoken = one.getByRole("region", { name: "他们说了什么" }), high = () => spoken.evaluate((of: Element) => of.clientHeight), folded = await high();
    assert.match(await words(spoken), /^他们说了什么 开 开发甲 11:54 交接报错修好了。/); assert.equal((await spoken.innerText()).includes("`"), false);
    await spoken.getByRole("button", { name: "看全部" }).click(); assert.ok(await high() > folded + 20); await spoken.getByRole("button", { name: "收起" }).click(); assert.equal(await high(), folded);
    await one.getByRole("button", { name: /^PR/ }).click(); assert.deepEqual((await sent("external.open")).map((input: { url: string }) => input.url), ["https://github.com/acme/shop/pull/12"]);
    // To the Task and back: it is still open. Shut with Escape, the keyboard is back on its line.
    await one.getByRole("button", { name: "看这件活" }).click(); await page.getByRole("button", { name: "回到团队" }).click(); await one.waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape"); await one.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await page.evaluate(() => document.activeElement!.textContent), title);
    assert.equal(await list(page, "耽搁了").getByRole("button", { name: title }).getAttribute("aria-expanded"), "false");
  });

  await t.test("who handed it over and who tried it is told by what they sign with; by one that several sign with, or that is all there is of a name, nobody is", async t => {
    const day = itsTask(), title = "团队交接报错修复", key = `resource:task:${uuid(410)}`, whole = day.resources[key] as { data: { deliveries: object[] } }, file = day.resources["resource:teamFile"] as { data: { members: object[] } };
    const list_ = day.resources["resource:openWork"] as { data: { tasks: Array<{ id: string; at: object }> } }, asks = (n: number) => ({ ...list_, data: { ...list_.data, tasks: list_.data.tasks.map(one => one.id === uuid(n) ? { ...one, at: { ...one.at, by: "as-7" } } : one) } });
    const tried = { id: "o1", deliveryId: "d1", observer: "as-7", actorId: "as-7", observerKind: "agent", result: "used", reason: "", evidence: "换了三次，都没有红字。", createdAt: at("14:00"), conditionReview: null };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": asks(410), [key]: { ...whole, data: { ...whole.data, observations: [tried], deliveries: whole.data.deliveries.map(one => ({ ...one, submittedByActorId: "as-5" })) } } } });
    await page.setViewportSize({ width: 1440, height: 900 }); await toWork(page); await list(page, "耽搁了").getByRole("button", { name: title }).click(); await column(page, title).getByText("PR 的检查还在跑").waitFor({ timeout: 5_000 });
    const signed = async () => (await said(page, title, "走到哪一步")).filter(line => /交了|试过/.test(line)); assert.deepEqual(await signed(), ["11:54 开发甲交了", "14:00 独立体验试过，通过"]);
    // It is that one of the team, and not only somebody of that name: what they are at is told too.
    assert.ok((await said(page, title, "走到哪一步")).includes("13:57 独立体验正在忙“登录页移动端修复”"));
    await push(page, "resource:teamFile", { ...file, data: { ...file.data, members: file.data.members.map((one, n) => n === 1 ? { ...one, actorId: "as-5" } : n === 2 ? { ...one, actorId: "as-7" } : one) } });
    await column(page, title).getByText("有人交了").waitFor({ timeout: 3_000 }); assert.deepEqual(await signed(), ["11:54 有人交了", "14:00 有人试过，通过"]);
    // The goal map had no name for who is to try it, and gives what they sign with.
    const map = day.resources["resource:goalMap"] as { data: { tasks: Array<{ id: string }> } }; await push(page, "resource:openWork", asks(403));
    await push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: map.data.tasks.map(one => one.id === uuid(403) ? { ...one, waitingOn: "as-7" } : one) } }); await page.waitForTimeout(200);
    assert.equal((await page.getByRole("main").innerText()).includes("as-7"), false);
    // That another of the team speaks of it is no trying: whose it is to try is known by what they sign with, though the map has no name for them.
    const turns = day.resources["resource:teamDay"] as { data: { turns: Array<{ id: string; taskId: string | null }> } }, login = page.getByRole("main").getByRole("listitem").filter({ has: page.locator("[data-opens]"), hasText: "登录页移动端修复" });
    await push(page, "resource:teamFile", file); await login.getByText("正在试").waitFor({ timeout: 5_000 });
    await push(page, "resource:teamDay", { ...turns, data: { ...turns.data, turns: turns.data.turns.map(one => one.id === "g2" ? { ...one, taskId: uuid(406) } : one.id === "e3" ? { ...one, taskId: uuid(403) } : one) } });
    await login.getByText("正在试").waitFor({ state: "detached", timeout: 5_000 }); assert.match(await words(login), /等独立体验试/);
    // Not known who is to try it, any but who made it may be the one; and who made it is told by what they sign with too.
    const unknown = (from: string) => push(page, "resource:openWork", { ...list_, data: { ...list_.data, tasks: list_.data.tasks.map(one => one.id === uuid(403) ? { ...one, at: { ...one.at, by: "agent-tester", from } } : one) } });
    await unknown(uuid(200)); await login.getByText("正在试").waitFor({ timeout: 5_000 }); await unknown("as-5"); await login.getByText("正在试").waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("what is said about it goes to the lead, with which it is", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsTask() }), title = "团队交接报错修复", one = column(page, title);
    await toWork(page); await list(page, "耽搁了").getByRole("button", { name: title }).click();
    await page.evaluate(() => { (window as any).standing = { state: "applied" }; });
    const say = one.getByRole("textbox", { name: `关于${title}要怎么办` }); await say.fill("先试这件"); await say.press("Enter");
    await one.getByText("放进跟统筹的对话里了").waitFor({ timeout: 6_000 }); assert.equal(await say.inputValue(), "");
    const [input] = await sent("chat.send"); assert.deepEqual([input.content, input.target], [`关于“${title}”：先试这件`, { sessionKey: `owned:${uuid(200)}` }]);
    // What is typed about one is not there with another.
    await say.fill("还有"); await list(page, "没耽搁").getByRole("button", { name: "导出改版" }).click(); assert.equal(await column(page, "导出改版").getByRole("textbox").inputValue(), "");
    await list(page, "耽搁了").getByRole("button", { name: title }).click(); assert.equal(await say.inputValue(), "还有");
  });

  await t.test("what stands still says why and since when, as the first page does, and can be set going there; what waits for the person leads to 今天", async t => {
    const day = itsTask(), task = (n: number, title: string) => { const whole = day.resources[`resource:task:${uuid(410)}`] as { data: { task: object } }; return read({ ...whole.data, task: { ...whole.data.task, id: uuid(n), title }, deliveries: [] }); };
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, [`resource:task:${uuid(408)}`]: task(408, "导出改版"), [`resource:task:${uuid(405)}`]: task(405, "退款几天到账，怎么答") } });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click(); const first = page.getByRole("list", { name: "停住的" }).getByRole("listitem").first().locator("p"); await first.getByText("已让它先看布局那条测试").waitFor({ timeout: 5_000 }); const sentence = await words(first);
    await toWork(page); await list(page, "没耽搁").getByRole("button", { name: "导出改版" }).click(); const going = column(page, "导出改版").getByRole("button", { name: "接着做" }); await going.waitFor({ timeout: 5_000 });
    assert.ok((await said(page, "导出改版", "走到哪一步")).at(-1)!.startsWith(`12:36 ${sentence} 点了以后`)); await going.click(); await page.waitForFunction(() => (window as any).sent.some((each: any) => each[0] === "command.run")); assert.deepEqual((await sent("command.run")).map((input: any) => [input.command.type, input.command.sessionId, input.command.expectedCauseId]), [["runtime.session.recovery.resume", uuid(206), uuid(600)]]);
    // Where a press would do nothing there is none, nor a word of one: only what it waits for.
    const recovery = day.resources[`resource:recovery:${uuid(206)}`] as any; await push(page, `resource:recovery:${uuid(206)}`, { ...recovery, data: { ...recovery.data, gate: { ...recovery.data.gate, causeId: uuid(601) }, hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了：上一轮结果不明，要先核对。", canRelease: false } } });
    await column(page, "导出改版").getByText("上一轮结果不明，要先核对。").waitFor({ timeout: 5_000 }); assert.equal(await going.count(), 0); assert.equal((await words(column(page, "导出改版"))).includes("要你点"), false);
    assert.match(await words(column(page, "导出改版")), /停了 2 小时 6 分/);
    for (const part of ["他们说了什么", "交了什么"]) assert.equal(await column(page, "导出改版").getByRole("region", { name: part }).count(), 0, "nothing was handed over");
    // More than a sentence was written of it: all of that among what they said, by who signed it.
    const wrote = (clock: string) => push(page, `resource:taskFollowUp:${uuid(408)}`, read({ followUp: { actionTaken: "先看日志。再重跑布局那条测试；还不行就换人做。", nextCheckAt: null, publication: null, actorId: "as-0", updatedAt: at(clock) } }));
    const talk = column(page, "导出改版").getByRole("region", { name: "他们说了什么" }), all = async () => (await said(page, "导出改版", "他们说了什么")).map(one => one.replace(/\s+/g, " ")), its = "先看日志。再重跑布局那条测试；还不行就换人做。";
    await wrote("12:41"); await talk.waitFor({ timeout: 5_000 }); assert.deepEqual(await all(), [`统 统筹 12:41 ${its}`]);
    // Written before it stopped, it is of something else.
    await wrote("12:30"); await talk.waitFor({ state: "detached", timeout: 5_000 }); await wrote("12:41"); await talk.waitFor({ timeout: 5_000 });
    // That the work was given to somebody under what the lead signs with says nothing of who wrote; and given out again since, the words still stand.
    const { assignment } = (day.resources[`resource:taskAssignment:${uuid(410)}`] as { data: { assignment: { target: object; ack: object } } }).data;
    await push(page, `resource:taskAssignment:${uuid(408)}`, read({ assignment: { ...assignment, taskId: uuid(408), target: { ...assignment.target, sessionId: uuid(206) }, recipientActorId: "as-0", ack: { ...assignment.ack, at: at("12:50") } } }));
    await column(page, "导出改版").getByText("开发乙接了").waitFor({ timeout: 5_000 }); assert.deepEqual(await all(), [`统 统筹 12:41 ${its}`]);
    // Two sign alike: whose words they are is not told, whatever name the goal map has for one that signs so.
    const file = day.resources["resource:teamFile"] as { data: { members: object[] } }, map = day.resources["resource:goalMap"] as { data: { tasks: object[] } };
    await push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: map.data.tasks.map((one, n) => n ? one : { ...one, checkedBy: { id: "as-0", name: "开发甲" } }) } });
    await push(page, "resource:teamFile", { ...file, data: { ...file.data, members: file.data.members.map((one, n) => n === 5 ? { ...one, actorId: "as-0" } : one) } });
    await talk.getByText("统筹", { exact: true }).waitFor({ state: "detached", timeout: 5_000 }); assert.deepEqual(await all(), [`没认出是谁 12:41 ${its}`]); await push(page, "resource:teamFile", file);
    await list(page, "耽搁了").getByRole("button", { name: "退款几天到账，怎么答" }).click(); await column(page, "退款几天到账，怎么答").getByText("接了").waitFor({ timeout: 5_000 });
    assert.deepEqual(await said(page, "退款几天到账，怎么答", "走到哪一步"), ["12:50 B 群助手接了", "12:54 B 群助手在做这件，到 13:49", "现在 在“今天”等你"], "it is asked of the person, who has not got the work");
    await column(page, "退款几天到账，怎么答").getByRole("button", { name: "在“今天”等你" }).click(); await page.getByRole("heading", { name: "今天", level: 1 }).waitFor({ timeout: 5_000 });
  });

  await t.test("what could not be read is said to be missing, not left out", async t => {
    const day = itsTask(), title = "团队交接报错修复", one = `resource:task:${uuid(410)}`, unread = { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, [one]: unread, [`resource:taskPullRequests:${uuid(410)}`]: unread, [`resource:taskFollowUp:${uuid(410)}`]: unread } });
    await toWork(page); await list(page, "耽搁了").getByRole("button", { name: title }).click(); await column(page, title).getByText("没读到", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await column(page, title).getByRole("region", { name: "走到哪一步" }).count(), 0);
    await push(page, one, day.resources[one]); await column(page, title).getByText("没读全", { exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await said(page, title, "交了什么")).slice(1), ["交以前自己检查过，通过", "PR 的检查没读到"]);
    // What was read before and could not be had again is not said as though it stood so now.
    const pulls = `resource:taskPullRequests:${uuid(410)}`, held = day.resources[pulls] as object;
    await push(page, pulls, { ...held, freshness: "failed", error: unread.error });
    await column(page, title).getByRole("region", { name: "交了什么" }).getByText("没读到", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await column(page, title).getByRole("region", { name: "交了什么" }).getByText("开着", { exact: true }).count(), 0);
    await push(page, pulls, held);
    // Not heard of again since, whether they are still at the other one is not known.
    assert.equal((await said(page, title, "走到哪一步")).at(-1), "13:57 独立体验正在忙“登录页移动端修复”");
    await push(page, "resource:teamDay", { ...day.resources["resource:teamDay"] as object, freshness: "failed", error: unread.error }); await column(page, title).getByText("独立体验在忙“登录页移动端修复”").waitFor({ timeout: 5_000 });
  });

  await t.test("handed over by a Session of the person's own: it is theirs, and which one is told on it", async t => {
    const day = itsWork(), title = "登录页修一下", mine = { projectId: uuid(1), id: uuid(601), seatId: uuid(701), sessionId: uuid(801), sessionKey: `owned:${uuid(801)}`, title: "改三个文件", mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x",
      model: { model: "m", name: "示例模型", runtime: "claude" }, state: "ended", problem: null, firstMessage: null, activity: "idle", waitingYou: false, changes: null, pullRequest: null, createdAt: at("9:00"), lastAt: at("11:00"), version: 1 };
    const open_ = { ...read({ tasks: [work(410, title, "试", "try", "11:54", { by: uuid(107), from: uuid(801) }), work(411, "首页改版", "做", "work", "14:30", { by: uuid(801) })], more: false }), readAt: at("14:41") }, allowed = (allowed: boolean) => read({ allowed, reason: null, repositories: [], models: [], terminal: false });
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": open_, "resource:ownOptions": allowed(true), "resource:ownSessions": read([mine]) } });
    await page.setViewportSize({ width: 1440, height: 900 }); await toWork(page); const line = lines(page, "耽搁了").filter({ hasText: title }); await line.waitFor({ timeout: 5_000 });
    assert.match(await words(line), /你的会话.*独立体验.*等独立体验试/); assert.equal(await line.getByText("你的会话", { exact: true }).getAttribute("title"), "改三个文件");
    assert.match(await words(lines(page, "没耽搁").filter({ hasText: "首页改版" })), /你的会话.*正在做/);
    await line.getByRole("button", { name: title }).click(); await column(page, title).getByText("你的会话", { exact: true }).waitFor({ timeout: 5_000 });
    // Not among them, nobody knows whose it is.
    await push(page, "resource:ownSessions", read([])); await line.getByText("没认出是谁", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("who was asked to try it is named as on the page of the Task, also under the role of another; whose Task it is stands in for nobody", async t => {
    const day = itsWork(), title = "登录页修一下", map = day.resources["resource:goalMap"] as { data: { tasks: object[] } }, file = day.resources["resource:teamFile"] as { data: { members: object[] } };
    // Written down in the team under the role of the lead, with a Session that has no line in the list.
    const members = [...file.data.members, { name: "check-a", roleId: uuid(100), sessionId: uuid(299), actorId: "走查" }];
    const asked = async (at_: object, waitingOn: string | null, place: object = {}) => { await push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: [{ ...map.data.tasks.at(-1), id: uuid(410), title, place: "waiting_other", waitingOn, owner: uuid(100), ...place }] } });
      await push(page, "resource:openWork", { ...read({ tasks: [work(410, title, "试", "try", "11:54", { from: uuid(205), ...at_ })], more: false }), readAt: at("14:41") }); };
    // The lead has a seat; without one it is not told whose the Session is that it is talked to in.
    const team = day.resources["resource:team"] as { data: { members: Array<{ id: string; sessionIds: string[] }> } }, seated = (...more: string[]) => ({ ...team, data: { ...team.data, members: team.data.members.map(one => one.id === uuid(100) ? { ...one, chat: { seatId: uuid(700) }, sessionIds: [...one.sessionIds, ...more] } : one) } });
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:team": seated(), "resource:teamFile": { ...file, data: { ...file.data, members } } } });
    await toWork(page); const line = lines(page, "耽搁了").filter({ hasText: title });
    await asked({ by: "走查" }, "走查"); await line.getByText("等走查试").waitFor({ timeout: 5_000 }); assert.doesNotMatch(await words(line), /统筹|check-a/);
    // Taken up under that role, their Session is among those of the lead in the list: what is done in it is not the lead's.
    await push(page, "resource:team", seated(uuid(299)));
    for (const by of ["走查", uuid(299)]) { await asked({ by }, "走查"); await page.waitForTimeout(200); await line.getByText("等走查试").waitFor({ timeout: 5_000 }); assert.doesNotMatch(await words(line), /统筹/); }
    // They are at it by the Turns of the day: the try, and then what came back to them, which nobody has left lying.
    const turns = day.resources["resource:teamDay"] as { data: { turns: object[] } }, fine = lines(page, "没耽搁").filter({ hasText: title });
    await push(page, "resource:teamDay", { ...turns, data: { ...turns.data, turns: [...turns.data.turns, turnOf("s", uuid(299), "14:00", null, 410, title)] } }); await fine.getByText("正在试").waitFor({ timeout: 5_000 }); assert.match(await words(fine), /走查/);
    await asked({ step: "做", waits: "again", back: true, by: uuid(299), from: uuid(207) }, null, { place: "doing", working: true });
    const again = fine.getByText("返工", { exact: true }); await again.waitFor({ timeout: 5_000 }); assert.notEqual(await ink(again), await token(page, "--danger")); assert.equal(await line.count(), 0);
    await push(page, "resource:teamDay", turns);
    // It cannot be tried by them yet, and the map names the lead, whose Task it is.
    await asked({ by: "agent-试用", misnamed: true }, "统筹"); await line.getByText("等试用试").waitFor({ timeout: 5_000 }); assert.doesNotMatch(await words(line), /统筹/);
    await asked({ by: null }, "统筹"); await line.getByText("还没人试").waitFor({ timeout: 5_000 }); assert.doesNotMatch(await words(line), /统筹/);
  });

  await t.test("who has it stands still at another Task: that is said in red, with neither why nor a way to the lead, and it counts as before", async t => {
    const day = itsWork(), list_ = day.resources["resource:openWork"] as { data: { tasks: Array<{ id: string; at: object }> } }, given = { ...list_, data: { ...list_.data, tasks: list_.data.tasks.map(one => one.id === uuid(411) ? { ...one, at: { ...one.at, by: uuid(206) } } : one) } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day }), title = "导出文件名乱码", line = page.getByRole("main").getByRole("listitem").filter({ has: page.locator("[data-opens]"), hasText: title });
    await page.setViewportSize({ width: 1440, height: 900 }); await toWork(page); await line.getByText("返工", { exact: true }).waitFor({ timeout: 5_000 }); const counts = await words(steps(page));
    await push(page, "resource:openWork", given); const says = line.getByText("停住了", { exact: true }); await says.waitFor({ timeout: 5_000 }); const danger = await token(page, "--danger");
    assert.equal(await ink(says), danger); assert.match(await words(line), /独立体验.*开发乙/); assert.doesNotMatch(await words(line), /连不上模型|返工|看它怎么处理/); assert.equal(await words(steps(page)), counts);
    // Where it stopped, why is said as it was.
    const there = lines(page, "没耽搁").filter({ hasText: "导出改版" }); assert.match(await words(there), /停住了：连不上模型/); assert.equal(await ink(there.getByText("停住了：连不上模型")), danger);
    await line.getByRole("button", { name: title }).click(); assert.match(await words(column(page, title)), new RegExp(`^${title} 看这件活 独 独立体验 开 开发乙 停住了`)); assert.equal(await ink(column(page, title).getByText("停住了", { exact: true })), danger);
    // Asked of the person since, it is theirs.
    const map = day.resources["resource:goalMap"] as { data: { tasks: object[] } }; await push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: [...map.data.tasks, { ...map.data.tasks.at(-1), id: uuid(411), title, place: "waiting_you", forYou: true, waitingOn: null, since: at("14:35") }] } });
    await line.getByText("等你定", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("who works under the role of the lead stands still, and the lead has no seat: what the lead has is not said to stand still", async t => {
    const day = itsWork(), list_ = day.resources["resource:openWork"] as { data: { tasks: Array<{ id: string; at: object }> } }, team = day.resources["resource:team"] as { data: { members: Array<{ id: string }> } }, file = day.resources["resource:teamFile"] as { data: { members: Array<{ roleId: string }> } }, title = "导出文件名乱码";
    const has = (sessionId: string) => ({ ...list_, data: { ...list_.data, tasks: list_.data.tasks.map(one => one.id === uuid(411) ? { ...one, at: { ...one.at, by: sessionId } } : one) } });
    // Theirs did something last, so it is the one the lead is talked to in.
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": has(uuid(200)), [`resource:recovery:${uuid(299)}`]: day.resources[`resource:recovery:${uuid(206)}`],
      "resource:team": { ...team, data: { ...team.data, members: team.data.members.map(one => one.id === uuid(100) ? { ...one, state: "blocked", sessionId: uuid(299), sessionIds: [uuid(299), uuid(200)] } : one) } },
      "resource:teamFile": { ...file, data: { ...file.data, members: [...file.data.members.map(one => one.roleId === uuid(100) ? { ...one, primary: true } : one), { name: "check-a", roleId: uuid(100), sessionId: uuid(299), actorId: "走查" }] } } } });
    await toWork(page); const line = page.getByRole("main").getByRole("listitem").filter({ has: page.locator("[data-opens]"), hasText: title });
    await line.getByText("返工", { exact: true }).waitFor({ timeout: 5_000 }); assert.match(await words(line), /统筹/); assert.doesNotMatch(await words(line), /停住了/);
    // It is said of whoever does stand still.
    await push(page, "resource:openWork", has(uuid(206))); await line.getByText("停住了", { exact: true }).waitFor({ timeout: 5_000 });
  });

  for (const width of [900, 1200, 1440]) await t.test(`one opened in a window of ${width}: beside the list or in its place, and nothing runs over`, async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsTask() }), title = "团队交接报错修复";
    await page.setViewportSize({ width, height: 860 }); await toWork(page); await list(page, "耽搁了").getByRole("button", { name: title }).click(); await column(page, title).getByText("PR 的检查还在跑").waitFor({ timeout: 5_000 });
    assert.equal(await steps(page).count(), width < 1200 ? 0 : 1);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("html, .overflow-y-auto, section, aside")].filter(one => one.scrollWidth > one.clientWidth + 1).map(one => one.className)), []);
    await column(page, title).getByRole("button", { name: "关上" }).click(); await list(page, "耽搁了").waitFor({ timeout: 5_000 });
    assert.equal(await page.evaluate(() => document.activeElement!.textContent), title);
  });
});
