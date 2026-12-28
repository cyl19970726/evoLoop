// 团队 · 成员 · 组织 · 一个组 (canvas board 57) looked at in a real browser: who may write to whom, whom its things go to, and how far up today's messages went.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, chatOf, open, pages, push } from "./desktop-pages-harness";
import { at, itsSquads } from "./desktop-team-day";

const region = (page: any, name: string) => page.getByRole("region", { name, exact: true });
const words = (of: any) => of.evaluate((one: HTMLElement) => {
  const hidden = [...one.querySelectorAll<HTMLElement>("[aria-hidden=true]:not(svg)")]; for (const each of hidden) each.hidden = true; const said = one.innerText.replace(/\s+/g, " ").trim(); for (const each of hidden) each.hidden = false; return said;
});
const each = async (of: any) => { const all: string[] = []; for (const one of await of.all()) all.push(await words(one)); return all; };
const toSquad = async (page: any, name: string) => {
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click(); await page.getByRole("navigation", { name: "看成员的什么" }).getByRole("button", { name: "组织" }).click();
  await page.getByRole("button", { name, exact: true }).click(); await page.getByRole("heading", { name, level: 1 }).waitFor({ timeout: 5_000 });
};
/** Whether it still runs over once it has settled: ten frames on end without, or not within three seconds. */
const runsOver = (page: any) => page.evaluate(async () => {
  for (let calm = 0, until = performance.now() + 3_000; performance.now() < until;) {
    await new Promise(requestAnimationFrame); if (document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll("section, li")].some(one => one.scrollWidth > one.clientWidth + 1)) calm = 0; else if (++calm === 10) return false;
  }
  return true;
});
const failed = { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } };
const four = [{ name: "dev", title: "开发组", lead: "开发甲", members: ["开发乙", "独立体验", "C 群助手"] }, { name: "reception", title: "接待组", lead: "A 群助手", members: ["B 群助手"] }], none = [{ name: "dev", title: "开发组", lead: null, members: ["开发甲", "开发乙"] }];

test("the desktop pages: one squad", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), now = at("14:42");

  await t.test("with a leader: who may write to whom, whom its things go to first, what stayed in it today, and what its leader decides; and back to them all", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsSquads(four, [{ from: ["as-me"], to: "开发甲", steer: false, start: false }, { from: ["A 群助手"], to: "开发乙", steer: false, start: false }]) }); await page.setViewportSize({ width: 1440, height: 1000 }); await toSquad(page, "开发组");
    assert.deepEqual(await each(region(page, "谁能找谁").getByRole("listitem")), ["开发甲 组长，运行中", "开发乙 停住了：连不上模型", "独立体验 运行中", "C 群助手 空闲", "统筹 跟全组，随时", "A 群助手 接待组组长，跟开发甲，随时；能写给开发乙，随时"]);
    assert.match(await region(page, "谁能找谁").locator("p").textContent(), /^开发甲跟开发乙、独立体验、C 群助手随时能互相说；开发乙、独立体验、C 群助手在同一件任务里能互相说$/);
    assert.deepEqual(await each(region(page, "什么事，到谁那里").getByRole("row")), ["什么事 组长 统筹 你", "派活、交活 马上 4 小时没管", "卡住了 马上 1 小时没管", "又没过，换做法 马上 4 小时没管", "组里定不了的 马上 马上", "真用过了 马上", "组长修不了的：排队停了、会话起不来、没人能试 马上", "新开销、付款代码 新页面 退不回去的 新的组和岗位 第一次对外发 改规矩、放宽检查 马上 马上"]);
    assert.deepEqual(await each(region(page, "今天的消息停在哪").getByRole("listitem")), ["组里 18 条", "组外 12 条", "到统筹 4 条", "到你 1 条"]);
    assert.deepEqual(await region(page, "组长自己能定").getByRole("listitem").evaluateAll((all: Element[]) => all.map(one => `${one.querySelector("svg")!.getAttribute("aria-label")} ${one.textContent}`)), ["能 派给谁、换谁做、先做哪件", "能 退回重做", "能 试过的，关掉", "不能 加人、花钱、放宽检查"]);
    // Sent back it is one thing, given to somebody else another: a leader may have only one of the two.
    const filed = itsSquads(four).resources["resource:teamFile"] as { data: { squads: object[] } }, decides = (...rights: string[]) => push(page, "resource:teamFile", { ...filed, data: { ...filed.data, squads: filed.data.squads.map((one, n) => n ? one : { ...one, decides: rights }) } });
    const may = () => region(page, "组长自己能定").getByRole("img", { name: "能", exact: true }).locator("..").allTextContents(); await decides("rework"); await page.waitForTimeout(100); assert.deepEqual(await may(), ["退回重做"]); await decides("assign"); await page.waitForTimeout(100); assert.deepEqual(await may(), ["派给谁、换谁做、先做哪件"]);
    for (const width of [1440, 1100, 900, 700]) { await page.setViewportSize({ width, height: 1000 }); assert.equal(await runsOver(page), false, `nothing runs over at ${width}`); }
    // With no room for lines it is there in words, all of them; what of today is in no count is said here too.
    assert.deepEqual(await region(page, "谁能找谁").locator("li span[title]").evaluateAll((all: Element[]) => all.filter(one => /随时|任务里/.test(one.getAttribute("title")!)).map(one => one.scrollWidth - one.clientWidth)), [0, 0]);
    assert.match(await words(region(page, "谁能找谁")), /在同一件任务里能互相说/); await page.getByText(/^今天说的话里没算进来的：/).waitFor({ timeout: 1_000 });
    await page.getByRole("navigation", { name: "在哪" }).getByRole("button", { name: "组织" }).click(); await region(page, "接待组").waitFor({ timeout: 3_000 }); assert.equal(await page.evaluate(() => document.activeElement?.textContent), "开发组", "the keyboard is at its name");
  });

  await t.test("somebody of it opened beside it, and shut again; the box says what is to change in this one", async t => {
    const { page, asked } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsSquads(four) }) as any; await page.setViewportSize({ width: 1440, height: 900 }); await toSquad(page, "开发组");
    const box = page.getByRole("textbox", { name: "想让开发组怎么改" }); await box.waitFor({ timeout: 3_000 }); assert.equal(typeof asked === "undefined" || !!asked, true);
    await region(page, "谁能找谁").getByRole("button", { name: /^独立体验/ }).click(); const beside = page.getByRole("complementary").getByRole("heading", { name: "独立体验" }); await beside.waitFor({ timeout: 5_000 }); assert.equal(await runsOver(page), false);
    await page.keyboard.press("Escape"); await beside.waitFor({ state: "detached", timeout: 3_000 }); await page.getByRole("heading", { name: "开发组", level: 1 }).waitFor({ timeout: 1_000 });
  });

  await t.test("what came to the person and is in no count is said to be so: asked by one of two that sign alike and are of two squads; one's own Session is none of it. Of one squad, it is that squad's", async t => {
    const day = itsSquads(four), file = day.resources["resource:teamFile"] as { data: { members: Array<{ name: string }> } }, asks = day.resources["resource:decisions"] as { data: { items: object[] } };
    const alike = (other: string) => ({ ...file, data: { ...file.data, members: file.data.members.map(one => one.name === other ? { ...one, actorId: "as-6" } : one) } }), own = "00000000-0000-4000-8000-000000000990";
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:teamFile": alike("B 群助手"), "resource:ownOptions": { ...file, data: { allowed: true, reason: null, repositories: [], models: [], terminal: false } }, "resource:ownSessions": { ...file, data: [{ projectId: own, id: own, seatId: own, sessionId: own, sessionKey: `owned:${own}`, title: "看一眼账", mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null, firstMessage: null, activity: "idle", waitingYou: false, changes: null, pullRequest: null, createdAt: at("9:00"), lastAt: at("9:00"), version: 1 }] } } }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquad(page, "开发组");
    const out = page.getByText(/^今天说的话里没算进来的：/), counts = async () => { const said: string = await out.innerText(); return [/(\d+) 条，发的或收的/, /(\d+) 条，几个人共用/].map(one => Number(one.exec(said)?.[1] ?? 0)); }; await out.waitFor({ timeout: 3_000 }); const [outside, shared] = await counts();
    const question = { kind: "task_question", id: "00000000-0000-4000-8000-000000000991", title: "字段叫什么", proposedBy: "as-6", at: at("14:00"), taskId: "00000000-0000-4000-8000-000000000992" }, mine = { kind: "session_question", id: "00000000-0000-4000-8000-000000000993", title: "用哪个库", proposedBy: "as-service", sessionId: own, questions: [{}], at: at("14:01") };
    await push(page, "resource:decisions", { ...asks, data: { ...asks.data, items: [...asks.data.items, question], sessionQuestions: [mine] } }); await out.filter({ hasText: `${shared! + 1} 条，几个人共用` }).waitFor({ timeout: 3_000 }); assert.deepEqual(await counts(), [outside, shared! + 1]);
    const theirs = region(page, "今天的消息停在哪").getByRole("listitem"); assert.equal((await each(theirs)).at(-1), "到你 1 条");
    await push(page, "resource:teamFile", alike("独立体验")); await theirs.filter({ hasText: /到你\s*2 条/ }).waitFor({ timeout: 3_000 }); assert.equal(await page.getByText("几个人共用一个身份").count(), 0);
  });

  await t.test("while notices do not travel in packets its leader hears of nothing: that is said, and no table of what does not happen", async t => {
    const day = itsSquads(four), file = day.resources["resource:teamFile"] as { data: object }, { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquad(page, "开发组");
    const rules = region(page, "什么事，到谁那里"); await rules.getByRole("table").waitFor({ timeout: 3_000 });
    for (const [leadersHear, said] of [[false, "通知包没开，组长收不到：什么事都还是先到统筹"], [null, "什么事先到谁那里没读到"]] as const) { await push(page, "resource:teamFile", { ...file, data: { ...file.data, leadersHear } }); await rules.getByText(said, { exact: true }).waitFor({ timeout: 3_000 }); assert.equal(await rules.getByRole("table").count(), 0); }
    await region(page, "组长自己能定").waitFor({ timeout: 1_000 });
  });

  await t.test("without a leader: no rules of whom things go to, for there are none; who is in it, and what is written of who may write to whom", async t => {
    const day = itsSquads(none), { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquad(page, "开发组");
    assert.deepEqual(await each(region(page, "谁能找谁").getByRole("listitem")), ["开发甲 运行中", "开发乙 停住了：连不上模型", "统筹 跟全组，随时"]); for (const name of ["什么事，到谁那里", "组长自己能定"]) assert.equal(await region(page, name).count(), 0);
    const map = region(page, "谁能找谁"), filed = (within: "task" | "project") => itsSquads(none, [{ between: ["开发甲", "开发乙", "统筹"], within }]).resources["resource:teamFile"] as { data: object }, three = ["开发甲 运行中", "开发乙 停住了：连不上模型", "统筹 跟全组，随时"];
    await push(page, "resource:teamFile", filed("task")); await map.getByText("开发甲、开发乙在同一件任务里能互相说").waitFor({ timeout: 3_000 }); assert.deepEqual(await each(map.getByRole("listitem")), three); for (const said of ["同一件任务里", "统筹直接管"]) await map.getByText(said, { exact: true }).waitFor({ timeout: 1_000 });
    await push(page, "resource:teamFile", filed("project")); await map.getByText("开发甲、开发乙随时能互相说").waitFor({ timeout: 3_000 }); assert.deepEqual(await each(map.getByRole("listitem")), three); assert.equal(await map.getByText("同一件任务里", { exact: true }).count(), 0);
    // Nothing written of who may write to whom: who is in it, and no word of that.
    const all = filed("task"); await push(page, "resource:teamFile", { ...all, data: { ...all.data, lines: null } }); await region(page, "谁在里面").waitFor({ timeout: 3_000 }); assert.deepEqual(await each(region(page, "谁在里面").getByRole("listitem")), ["开发甲 运行中", "开发乙 停住了：连不上模型", "统筹直接管"]); assert.equal(await map.count(), 0);
  });

  await t.test("what was not read is said to be so, and one that was written out of the file is not kept", async t => {
    const day = itsSquads(four), said = day.resources["resource:teamDay"] as { data: object }, { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquad(page, "开发组");
    await region(page, "今天的消息停在哪").waitFor({ timeout: 3_000 }); await push(page, "resource:decisions", failed); await page.getByText("到你的有哪些没读到").waitFor({ timeout: 3_000 }); assert.equal(await region(page, "今天的消息停在哪").getByText("到你").count(), 0);
    await push(page, "resource:teamDay", { ...said, data: { ...said.data, whole: false } }); await region(page, "今天的消息停在哪").waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "resource:teamDay", failed); await page.getByText("今天谁跟谁说过话没读到").waitFor({ timeout: 3_000 });
    await push(page, "resource:teamFile", itsSquads(none.map(one => ({ ...one, name: "other", title: "另一组" }))).resources["resource:teamFile"]); await region(page, "另一组").waitFor({ timeout: 3_000 }); assert.equal(await page.getByRole("heading", { level: 1, name: "开发组" }).count(), 0);
  });
});
