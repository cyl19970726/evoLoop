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
const runsOver = (page: any) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll("section, li")].some(one => one.scrollWidth > one.clientWidth + 1));
const failed = { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } };
const four = [{ name: "dev", title: "开发组", lead: "开发甲", members: ["开发乙", "独立体验", "C 群助手"] }, { name: "reception", title: "接待组", lead: "A 群助手", members: ["B 群助手"] }], none = [{ name: "dev", title: "开发组", lead: null, members: ["开发甲", "开发乙"] }];

test("the desktop pages: one squad", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), now = at("14:42");

  await t.test("with a leader: who may write to whom, whom its things go to first, what stayed in it today, and what its leader decides; and back to them all", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsSquads(four, [{ from: ["as-me"], to: "开发甲", steer: false, start: false }, { from: ["as-2"], to: "开发乙", steer: false, start: false }]) }); await page.setViewportSize({ width: 1440, height: 1000 }); await toSquad(page, "开发组");
    assert.deepEqual(await each(region(page, "谁能找谁").getByRole("listitem")), ["开发甲 组长，运行中", "开发乙 停住了", "独立体验 运行中", "C 群助手 空闲", "你 能写给开发甲，随时", "统筹 跟开发甲，随时", "A 群助手 接待组组长，跟开发甲，随时；能写给开发乙，随时"]);
    assert.match(await region(page, "谁能找谁").locator("p").textContent(), /开发甲、开发乙随时能互相说；.*开发乙、独立体验、C 群助手在同一件任务里能互相说/);
    assert.deepEqual(await each(region(page, "什么事，到谁那里").getByRole("row")), ["什么事 组长 统筹 你", "派活、交活 马上 4 小时没管", "卡住了 马上 1 小时没管", "又没过，换做法 马上 4 小时没管", "组里定不了的 马上 马上", "真用过了 马上", "组长修不了的：排队停了、会话起不来、没人能试 马上", "新开销、付款代码 新页面 退不回去的 新的组和岗位 第一次对外发 改规矩、放宽检查 马上 马上"]);
    assert.deepEqual(await each(region(page, "今天的消息停在哪").getByRole("listitem")), ["组里 18 条", "别的组 12 条", "到统筹 4 条", "到你 1 条"]);
    assert.deepEqual(await region(page, "组长自己能定").getByRole("listitem").evaluateAll((all: Element[]) => all.map(one => `${one.querySelector("svg")!.getAttribute("aria-label")} ${one.textContent}`)), ["能 派给谁、先做哪件", "能 退回重做，换个人做", "能 试过的，关掉", "不能 加人、花钱、放宽检查"]);
    for (const width of [1440, 1100, 900, 700]) { await page.setViewportSize({ width, height: 1000 }); await page.waitForTimeout(100); assert.equal(await runsOver(page), false, `nothing runs over at ${width}`); }
    // With no room for lines it is there in words.
    assert.match(await words(region(page, "谁能找谁")), /在同一件任务里能互相说/);
    await page.getByRole("navigation", { name: "在哪" }).getByRole("button", { name: "组织" }).click(); await region(page, "接待组").waitFor({ timeout: 3_000 }); assert.equal(await page.evaluate(() => document.activeElement?.textContent), "开发组", "the keyboard is at its name");
  });

  await t.test("somebody of it opened beside it, and shut again; the box says what is to change in this one", async t => {
    const { page, asked } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsSquads(four) }) as any; await page.setViewportSize({ width: 1440, height: 900 }); await toSquad(page, "开发组");
    const box = page.getByRole("textbox", { name: "想让开发组怎么改" }); await box.waitFor({ timeout: 3_000 }); assert.equal(typeof asked === "undefined" || !!asked, true);
    await region(page, "谁能找谁").getByRole("button", { name: /^独立体验/ }).click(); const beside = page.getByRole("complementary").getByRole("heading", { name: "独立体验" }); await beside.waitFor({ timeout: 5_000 }); assert.equal(await runsOver(page), false);
    await page.keyboard.press("Escape"); await beside.waitFor({ state: "detached", timeout: 3_000 }); await page.getByRole("heading", { name: "开发组", level: 1 }).waitFor({ timeout: 1_000 });
  });

  await t.test("without a leader: no rules of whom things go to, for there are none; who is in it, and what is written of who may write to whom", async t => {
    const day = itsSquads(none), { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquad(page, "开发组");
    assert.deepEqual(await each(region(page, "谁在里面").getByRole("listitem")), ["开发甲 运行中", "开发乙 停住了", "统筹直接管"]); for (const name of ["什么事，到谁那里", "组长自己能定", "谁能找谁"]) assert.equal(await region(page, name).count(), 0);
    await push(page, "resource:teamFile", itsSquads(none, [{ between: ["开发甲", "开发乙", "统筹"], within: "task" }]).resources["resource:teamFile"]);
    await region(page, "谁能找谁").waitFor({ timeout: 3_000 }); assert.deepEqual(await each(region(page, "谁能找谁").getByRole("listitem")), ["开发甲 运行中", "开发乙 停住了", "统筹 跟全组，同一件任务里"]); await region(page, "谁能找谁").getByText("同一件任务里", { exact: true }).waitFor({ timeout: 1_000 }); await region(page, "谁能找谁").getByText("统筹直接管", { exact: true }).waitFor({ timeout: 1_000 });
    // Nobody outside, and no leader: equals side by side, and what is written of them in words.
    await push(page, "resource:teamFile", itsSquads(none, [{ between: ["开发甲", "开发乙"], within: "project" }]).resources["resource:teamFile"]); await region(page, "谁能找谁").getByText("开发甲、开发乙随时能互相说").waitFor({ timeout: 3_000 }); assert.deepEqual(await each(region(page, "谁能找谁").getByRole("listitem")), ["开发甲 运行中", "开发乙 停住了"]);
  });

  await t.test("what was not read is said to be so, and one that was written out of the file is not kept", async t => {
    const day = itsSquads(four), said = day.resources["resource:teamDay"] as { data: object }, { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquad(page, "开发组");
    await region(page, "今天的消息停在哪").waitFor({ timeout: 3_000 }); await push(page, "resource:decisions", failed); await page.getByText("到你的有哪些没读到").waitFor({ timeout: 3_000 }); assert.equal(await region(page, "今天的消息停在哪").getByText("到你").count(), 0);
    await push(page, "resource:teamDay", { ...said, data: { ...said.data, whole: false } }); await region(page, "今天的消息停在哪").waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "resource:teamDay", failed); await page.getByText("今天谁跟谁说过话没读到").waitFor({ timeout: 3_000 });
    await push(page, "resource:teamFile", itsSquads(none.map(one => ({ ...one, name: "other", title: "另一组" }))).resources["resource:teamFile"]); await region(page, "另一组").waitFor({ timeout: 3_000 }); assert.equal(await page.getByRole("heading", { level: 1, name: "开发组" }).count(), 0);
  });
});
