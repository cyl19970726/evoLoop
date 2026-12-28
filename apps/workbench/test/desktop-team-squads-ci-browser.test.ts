// 团队 · 成员 · 组织 (canvas board 42) looked at in a real browser: who belongs together, how much each squad is at, and what goes on between them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, read, uuid, chatOf, open, pages, push } from "./desktop-pages-harness";
import { at, itsSquads } from "./desktop-team-day";

const squad = (page: any, name: string) => page.getByRole("region", { name, exact: true });
/** What is read in it, without the letter that stands for a face. */
const words = (of: any) => of.evaluate((one: HTMLElement) => {
  const hidden = [...one.querySelectorAll<HTMLElement>("[aria-hidden=true]:not(svg)")]; for (const each of hidden) each.hidden = true; const said = one.innerText.replace(/\s+/g, " ").trim(); for (const each of hidden) each.hidden = false; return said;
});
const toSquads = async (page: any) => {
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click();
  await page.getByRole("navigation", { name: "看成员的什么" }).getByRole("button", { name: "组织" }).click();
};
const mates = (page: any, name: string) => squad(page, name).locator("button:not([data-squad])").evaluateAll((all: Element[]) => all.map(one => one.getAttribute("aria-label")));
/** Laid out anew after the window changed, which takes a frame or more: nothing runs over once that holds for ten in a row. */
const runsOver = (page: any): Promise<boolean> => page.evaluate(async () => {
  for (let calm = 0, until = performance.now() + 3_000; performance.now() < until;) {
    await new Promise(requestAnimationFrame); if (document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll("section")].some(one => one.scrollWidth > one.clientWidth + 1)) calm = 0; else if (++calm === 10) return false;
  }
  return true;
});
const failed = { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } };

test("the desktop pages: who belongs together", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), now = at("14:42");

  await t.test("each squad with who leads it, how much it is at, who stands still and what it told the lead; what was said between two of them", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsSquads() }); await page.setViewportSize({ width: 1440, height: 900 });
    await toSquads(page); await squad(page, "卡在两个组中间").waitFor({ timeout: 5_000 });
    assert.match(await words(squad(page, "统筹")), /^统筹 复盘 等你 \d+ 件$/);
    assert.equal(await words(squad(page, "接待组")), "接待组 今天报统筹 12 条 A 群助手 组长 A 群助手在忙，1 件在手上，B 群助手在等你");
    assert.equal(await words(squad(page, "开发组")), "开发组 今天报统筹 4 条 开发甲 组长 1 件在办，1 件等着接，开发乙停住了：连不上模型");
    assert.equal(await words(squad(page, "体验组")), "体验组 独立体验 统筹直接管 1 件在办，1 件等着接 接待组 3 条", "to one that does not stand beside it, in its own words");
    assert.deepEqual(await mates(page, "接待组"), ["A 群助手，运行中", "B 群助手，在等你", "C 群助手，空闲"]); assert.deepEqual(await mates(page, "开发组"), ["开发甲，运行中", "开发乙，停住了：连不上模型"]);
    assert.deepEqual(await page.locator("p:has(> span > .sr-only)").evaluateAll((all: HTMLElement[]) => all.map(one => one.textContent)), ["接待组发给开发组 6 条", "开发组发给接待组 1 条", "体验组发给开发组 1 条"]);
    assert.equal(await words(squad(page, "卡在两个组中间")), "1 件卡在两个组中间 开发组交的，体验组 2 小时 48 分没接：团队交接报错修复 看这一件");
    await page.getByText("今天说的话里没算进来的：2 条，发的或收的不在团队里").waitFor({ timeout: 1_000 }); assert.equal(await runsOver(page), false);
    for (const width of [1000, 700]) { await page.setViewportSize({ width, height: 860 }); assert.equal(await runsOver(page), false); assert.match(await words(squad(page, "开发组")), /开发乙停住了：连不上模型/); assert.equal(await squad(page, "卡在两个组中间").evaluate((one: Element) => one.scrollHeight <= one.clientHeight + 1), true, `at ${width} all of it is inside its frame`); }
    // One under the other, what each said to the others stands in its own.
    assert.match(await words(squad(page, "接待组")), /开发组 6 条$/);
    // At work and waiting for the person at once: said of it once.
    const team = itsSquads().resources["resource:team"] as { data: { members: Array<{ name: string; state: string }> } };
    await push(page, "resource:team", { ...team, data: { ...team.data, members: team.data.members.map(one => one.name === "B 群助手" ? { ...one, state: "working" } : one) } });
    await squad(page, "接待组").getByRole("button", { name: "B 群助手，在等你" }).waitFor({ timeout: 3_000 }); await page.waitForTimeout(200); assert.match(await words(squad(page, "接待组")), /A 群助手在忙，1 件在手上，B 群助手在等你 开发组/);
  });

  await t.test("a face opens that agent beside it and shut again the keyboard is back there; the one that lies between two squads leads to it on 协作", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsSquads() }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquads(page);
    const box = page.getByRole("textbox", { name: "想怎么分组、谁报给谁" }); await box.waitFor({ timeout: 5_000 });
    const face = squad(page, "开发组").getByRole("button", { name: /^开发乙/ }); await face.click();
    const beside = page.getByRole("complementary").getByRole("heading", { name: "开发乙" }); await beside.waitFor({ timeout: 5_000 }); assert.equal(await box.count(), 0, "one box to the lead, not two");
    await page.keyboard.press("Escape"); await beside.waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await face.evaluate((one: Element) => one === document.activeElement), true);
    await squad(page, "卡在两个组中间").getByRole("button", { name: "看这一件" }).click(); await page.getByRole("region", { name: "团队交接报错修复这件活", exact: true }).waitFor({ timeout: 5_000 });
    await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "成员" }).click(); await squad(page, "接待组").waitFor({ timeout: 5_000 });
  });

  await t.test("what is told is what 协作 and the sidebar tell: of one whose Session was another before, what is with them and not being done, and who may be stuck", async t => {
    const day = itsSquads(), list = day.resources["resource:openWork"] as { data: { tasks: Array<{ id: string; at: object }> } }, team = day.resources["resource:team"] as { data: { members: Array<{ name: string }> } };
    const tasks = (more: Record<string, object>) => ({ ...list, data: { ...list.data, tasks: list.data.tasks.flatMap(one => !(one.id in more) ? [one] : Object.keys(more[one.id]!).length ? [{ ...one, at: { ...one.at, ...more[one.id] } }] : []) } });
    const with_ = (more: Record<string, object>) => ({ ...team, data: { ...team.data, members: team.data.members.map(one => ({ ...one, ...more[one.name] })) } });
    // Given to the Session 独立体验 had in the morning.
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:openWork": tasks({ [uuid(410)]: { by: uuid(290) } }) } }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquads(page);
    await squad(page, "卡在两个组中间").waitFor({ timeout: 5_000 }); assert.match(await words(squad(page, "体验组")), /1 件在办，1 件等着接/);
    // Taken up, and not handed on yet; and one that stands in the line of a Session at rest.
    await push(page, "resource:team", with_({ 独立体验: { state: "idle" }, "A 群助手": { troubles: [{ kind: "compacting_in_circles", since: at("14:00"), times: 6, percent: 91, words: "在原地打转" }] } }));
    await push(page, "resource:openWork", tasks({ [uuid(410)]: { step: "做", waits: "turn" }, [uuid(403)]: {}, [uuid(411)]: { waits: "hand", since: at("13:00") } }));
    await squad(page, "卡在两个组中间").waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await words(squad(page, "体验组")), "体验组 独立体验 统筹直接管 1 件在手上 接待组 3 条");
    assert.equal(await words(squad(page, "开发组")), "开发组 今天报统筹 4 条 开发甲 组长 1 件在办，另有 1 件在手上，开发乙停住了：连不上模型"); assert.equal(await words(squad(page, "接待组")), "接待组 今天报统筹 12 条 A 群助手 组长 1 件在手上，A 群助手可能卡住，B 群助手在等你");
    // It waits for another Task: whose turn it is there is nobody's, and it is with them all the same.
    await push(page, "resource:openWork", tasks({ [uuid(410)]: { step: "做", waits: "task", by: null, from: uuid(205), has: uuid(207), task: { id: uuid(407), title: "设置页加搜索", over: null } }, [uuid(403)]: {}, [uuid(411)]: {} })); await squad(page, "开发组").getByText("在手上").waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await words(squad(page, "体验组")), "体验组 独立体验 统筹直接管 1 件在手上 接待组 3 条");
    // Two of them stand still: said together where the same thing stopped them, and each with its own where it is not, or is not known.
    const halt = day.resources[`resource:recovery:${uuid(206)}`] as { data: { gate: object } }, both = (failureCategory: string) => push(page, `resource:recovery:${uuid(205)}`, { ...halt, data: { ...halt.data, causeTaskId: uuid(407), gate: { ...halt.data.gate, causeId: uuid(601), failureCategory } } });
    await push(page, "resource:team", with_({ 开发甲: { state: "blocked" } })); await squad(page, "开发组").getByText("开发甲停住了", { exact: true }).waitFor({ timeout: 3_000 });
    await both("connection_lost"); await squad(page, "开发组").getByText("开发甲、开发乙停住了：连不上模型", { exact: true }).waitFor({ timeout: 3_000 });
    await both("native_failure"); await squad(page, "开发组").getByText("开发乙停住了：连不上模型", { exact: true }).waitFor({ timeout: 3_000 }); assert.match(await words(squad(page, "开发组")), /开发甲停住了：[^，]+，开发乙停住了：连不上模型/);
    // One that asked the person and stands still is said to stand still, as in the list of 今天.
    await push(page, "resource:team", with_({ "B 群助手": { state: "blocked" } })); await squad(page, "接待组").getByText("B 群助手停住了", { exact: true }).waitFor({ timeout: 3_000 }); assert.equal((await mates(page, "接待组"))[1], "B 群助手，停住了"); assert.equal(await squad(page, "接待组").getByText("在等你").count(), 0);
    // The list was not read to its end: nobody is said to have nothing.
    await push(page, "resource:openWork", { ...list, data: { tasks: [], more: true } }); await squad(page, "体验组").getByText("在手上").waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await page.getByText("空着").count(), 0);
  });

  await t.test("no squads written: that, with everybody, and the box to say how", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsSquads([]) }); await toSquads(page); await squad(page, "还没分组").waitFor({ timeout: 5_000 });
    assert.equal(await words(squad(page, "还没分组")), "还没分组 复盘 A 群助手 B 群助手 C 群助手 开发甲 开发乙 独立体验 开发乙停住了：连不上模型，B 群助手在等你");
    await page.getByRole("textbox", { name: "想怎么分组、谁报给谁" }).waitFor({ timeout: 3_000 }); assert.equal(await page.getByText("没算进来").count(), 0);
  });

  await t.test("no team file is said to be that, and not that they are in no squad yet; with everybody all the same", async t => {
    const scene = itsSquads([]), file = scene.resources["resource:teamFile"], { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, "resource:teamFile": read({ sender: null, members: [], squads: [], lines: null, leadersHear: null }) } }); await toSquads(page); await squad(page, "还没有队伍文件").waitFor({ timeout: 5_000 });
    assert.equal(await words(squad(page, "还没有队伍文件")), "还没有队伍文件 看不出谁跟谁一组，装了就能看。 复盘 A 群助手 B 群助手 C 群助手 开发甲 开发乙 独立体验 开发乙停住了：连不上模型，B 群助手在等你"); assert.equal(await page.getByText("还没分组").count(), 0);
    await push(page, "resource:teamFile", file); await squad(page, "还没分组").waitFor({ timeout: 3_000 }); assert.equal(await page.getByText("队伍文件").count(), 0);
    await push(page, "resource:teamFile", failed); await page.getByText("没读到", { exact: true }).waitFor({ timeout: 3_000 }); assert.equal(await page.getByText("队伍文件").count(), 0);
  });

  await t.test("what was not read is said to be so: no numbers of a part of the day, and not that there are no squads", async t => {
    const day = itsSquads(), said = day.resources["resource:teamDay"] as { data: object }, { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquads(page);
    await squad(page, "接待组").getByText("12 条").waitFor({ timeout: 5_000 });
    await push(page, "resource:teamDay", { ...said, data: { ...said.data, whole: false } }); await page.getByRole("status", { name: "今天的还没读全" }).waitFor({ timeout: 3_000 }); assert.equal(await page.getByText(/\d 条/).count(), 0);
    await push(page, "resource:teamDay", failed); await page.getByText("今天谁跟谁说过话没读到").waitFor({ timeout: 3_000 });
    await push(page, "resource:openWork", failed); await page.getByText("哪个组手上有几件没读全").waitFor({ timeout: 3_000 });
    assert.equal(await words(squad(page, "开发组")), "开发组 开发甲 组长 开发乙停住了：连不上模型", "how much they are at is not guessed"); assert.equal(await page.getByText("空着").count() + await squad(page, "卡在两个组中间").count(), 0);
    await push(page, "resource:teamFile", failed); await page.getByText("没读到", { exact: true }).waitFor({ timeout: 3_000 }); assert.equal(await page.getByText("还没分组").count(), 0);
    await page.getByRole("navigation", { name: "看成员的什么" }).getByRole("button", { name: "今天" }).click(); await page.getByRole("region", { name: "谁在做什么" }).waitFor({ timeout: 3_000 });
  });

  await t.test("five of them stand in two rows; one written down who is not in the list is named, and nobody is said to be at nothing who is at something", async t => {
    const one = (name: string, lead: string | null, ...members: string[]) => ({ name, title: name, lead, members });
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsSquads([one("甲", "A 群助手", "B 群助手"), one("乙", null, "C 群助手"), one("丙", "开发甲", "开发乙"), one("丁", null, "独立体验"), one("戊", "没开的", "复盘")]) }); await page.setViewportSize({ width: 1440, height: 900 }); await toSquads(page);
    // At one moment, for the page still comes into place.
    await squad(page, "戊").waitFor({ timeout: 5_000 }); const [a, , c, d, e] = await page.evaluate((names: string[]) => names.map(name => Math.round(document.querySelector(`section[aria-label="${name}"]`)!.getBoundingClientRect().top)), ["甲", "乙", "丙", "丁", "戊"]);
    assert.equal(a, c); assert.equal(d, e); assert.ok(d > a);
    assert.equal(await words(squad(page, "戊")), "戊 今天报统筹 2 条 没开的 组长 空着"); assert.equal(await words(squad(page, "统筹")).then((all: string) => all.startsWith("统筹 等你")), true); assert.equal(await runsOver(page), false);
  });
});
