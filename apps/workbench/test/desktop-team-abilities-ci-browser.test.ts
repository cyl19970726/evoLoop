// 团队 · 能力 (canvas board 64) looked at in a real browser: who can do what, what is needed and not there, and what could not be read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, read, chatOf, open, pages, push } from "./desktop-pages-harness";
import { at, itsAbilities } from "./desktop-team-day";

const table = (page: any) => page.getByRole("region", { name: "谁会什么" });
const row = (page: any, name: string) => table(page).getByRole("row", { name, exact: true });
const said = (page: any, name: string) => row(page, name).locator("td [role=img]").evaluateAll((all: Element[]) => all.map(one => one.getAttribute("aria-label")));
const toAbilities = async (page: any) => {
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click();
  await page.getByRole("navigation", { name: "看成员的什么" }).getByRole("button", { name: "能力" }).click();
};
const failed = { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } }, waiting = { data: null, readAt: null, freshness: "checking", error: null };

test("the desktop pages: who of the team can do what", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), now = at("14:42");

  await t.test("what each was seen to do, what it has that nobody tried, and in red what it needs and has not", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsAbilities() }); await page.setViewportSize({ width: 1440, height: 900 });
    await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    assert.deepEqual(await page.getByRole("navigation", { name: "看成员的什么" }).getByRole("button").evaluateAll((all: Element[]) => all.map(one => `${one.textContent}${one.getAttribute("aria-current") ?? ""}`)), ["今天", "组织", "能力page"]);
    assert.deepEqual(await table(page).getByRole("columnheader").allInnerTexts(), ["通用", "业务", "读写代码", "跑命令", "看图", "打开页面", "当场提问", "evoloop-workflow", "shop-lookup", "seat-browser", "shop-refund", "干活缺什么"]);
    assert.deepEqual(await said(page, "开发甲"), ["试过，会：12-24 试的", "试过，会：12-24 试的", "试过，会：12-24 试的", "要用，没有：12-24 试的，没有配浏览器", "没说要不要用", "还没试", "没说要不要用", "没说要不要用", "没说要不要用"]);
    assert.equal(await table(page).locator("td [role=img]").evaluateAll((all: Element[]) => all.every(one => one.getAttribute("title") === one.getAttribute("aria-label"))), true, "every mark says what it is under the pointer, the dot too");
    // Nobody said it is needed of this one: it is told, and not in red. What it needs and was never tried at is not said to be missing.
    assert.equal((await said(page, "复盘"))[2], "试过，不会：12-24 试的，没有配浏览器"); assert.equal((await said(page, "C 群助手"))[4], "还没试");
    const lacks = (name: string) => row(page, name).getByRole("cell").last().innerText();
    assert.deepEqual(await Promise.all(["开发甲", "开发乙", "C 群助手", "独立体验", "统筹", "B 群助手"].map(lacks)), ["打开页面", "打开页面", "shop-refund", "不缺", "", ""], "nothing is said of one that does not say what it needs");
    assert.deepEqual(await table(page).getByRole("row").last().getByRole("cell").allInnerTexts(), ["2", "4", "7", "1", "1", "", "", "", "", ""], "a skill nobody tries is not counted");
    assert.deepEqual(await page.getByRole("list", { name: "记号" }).getByRole("listitem").allInnerTexts(), ["试过，会", "还没试", "试过，不会", "要用，没有", "没说要不要用"]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await table(page).evaluate((one: Element) => one.scrollWidth > one.clientWidth), false, "nine columns fit beside the sidebar");
    const more = () => table(page).evaluate((one: Element) => getComputedStyle(one.querySelector("tr[aria-label=开发甲] > td:last-child")!, "::before").content !== "none"); assert.equal(await more(), false);
    // In less room the columns go under what each lacks: that is what one came for, and it stays in sight as the names do. An edge says that there are more of them.
    await page.setViewportSize({ width: 1100, height: 800 });
    const inSight = () => table(page).evaluate((one: Element) => { const box = one.getBoundingClientRect(), last = one.querySelector("tr[aria-label=开发甲] > td:last-child")!.getBoundingClientRect(); return one.scrollWidth > one.clientWidth && last.right <= box.right + 1 && last.left > box.left + 200; });
    assert.equal(await inSight(), true); await table(page).evaluate((one: Element) => { one.scrollLeft = 120; }); assert.equal(await inSight(), true); assert.equal(await more(), true);
    await table(page).evaluate((one: Element) => { one.scrollLeft = one.scrollWidth; }); await page.waitForFunction(() => getComputedStyle(document.querySelector("section[aria-label=谁会什么] tr[aria-label=开发甲] > td:last-child")!, "::before").content === "none", undefined, { timeout: 3_000 });
    // In the smallest window as well, with room left for two of the columns; and at each side it can be seen that there are more, and gone to.
    await page.emulateMedia({ reducedMotion: "reduce" }); await page.setViewportSize({ width: 760, height: 800 }); await table(page).evaluate((one: Element) => { one.scrollLeft = 0; });
    const between = () => table(page).evaluate((one: Element) => { const line = one.querySelector("tr[aria-label=开发甲]")!, box = one.getBoundingClientRect(), last = line.lastElementChild!.getBoundingClientRect(); return [one.scrollWidth > one.clientWidth && Math.abs(last.right - box.right) < 2, last.left - line.firstElementChild!.getBoundingClientRect().right >= 170]; });
    const right = table(page).getByRole("button", { name: "右边还有" }), left = table(page).getByRole("button", { name: "左边还有" }), at = () => table(page).evaluate((one: Element) => one.scrollLeft);
    // The buttons are drawn anew after the table has moved: till they go by where it is, there is nothing to count.
    const settled = () => page.waitForFunction(() => { const box = document.querySelector("section[aria-label=谁会什么]")!; return !!box.querySelector("[aria-label=左边还有]") === box.scrollLeft > 1 && !!box.querySelector("[aria-label=右边还有]") === box.scrollLeft + box.clientWidth < box.scrollWidth - 1; }, undefined, { timeout: 3_000 });
    await settled();
    assert.deepEqual(await between(), [true, true]); assert.deepEqual([await right.count(), await left.count()], [1, 0]);
    // What goes on with a press lies over none of the words beside it.
    const clear = () => table(page).evaluate((one: Element) => { const words = [...one.querySelectorAll("th[scope=colgroup] > span, th[scope=col] > button")].map(word => word.getBoundingClientRect()); return [...one.querySelectorAll("[aria-label=左边还有], [aria-label=右边还有]")].map(button => button.getBoundingClientRect()).every(at => words.every(word => word.right <= at.left || word.left >= at.right || word.bottom <= at.top || word.top >= at.bottom)); });
    assert.equal(await clear(), true, "at the beginning");
    // What one lacks is named whole there: a line ends between two names, not in the middle of one.
    // Of the words alone: the box around them begins higher than they do, by as much as the font leaves. And as wide as they are drawn: a machine
    // without a font that has them draws them narrower, and then they would fit into anything.
    const linesOf = (who: string) => row(page, who).getByRole("cell").last().evaluate((one: HTMLElement) => {
      const words = document.createTreeWalker(one, NodeFilter.SHOW_TEXT).nextNode()!, range = document.createRange(); range.setStart(words, 0); range.setEnd(words, 4);
      const wide = [...range.getClientRects()].reduce((sum, rect) => sum + rect.width, 0); one.style.letterSpacing = `${parseFloat(getComputedStyle(one).fontSize) - wide / 4}px`;
      const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size; one.style.letterSpacing = ""; return [range.toString(), lines];
    });
    assert.deepEqual([await linesOf("开发甲"), await linesOf("开发乙")], [["打开页面", 1], ["打开页面", 1]]);
    await right.click(); await left.waitFor({ timeout: 3_000 }); await settled(); assert.deepEqual(await between(), [true, true]); assert.ok(await at() > 0); assert.equal(await clear(), true, "on the way");
    for (let n = 0; n < 8 && await right.count(); n++) { const from = await at(); await right.click(); await page.waitForFunction((was: number) => document.querySelector("section[aria-label=谁会什么]")!.scrollLeft > was, from, { timeout: 3_000 }); await settled(); }
    assert.deepEqual([await right.count(), await left.count()], [0, 1], "at the end there is nothing more to that side");
    // The words of a mark are there without the pointer, and what a skill is for on its name, in one sentence; one that does not say it in Chinese is only named.
    const about = (name: string) => table(page).getByRole("columnheader", { name }).getAttribute("title");
    assert.deepEqual([await about("shop-lookup"), await about("evoloop-workflow")], ["给一个单号，说出这一单现在的状态", "evoloop-workflow"]);
  });

  await t.test("a name opens that agent beside the table, and it is still 能力 when one comes back", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsAbilities() });
    await toAbilities(page);
    const name = row(page, "开发甲").getByRole("button", { name: /开发甲/ });
    await name.click();
    const beside = page.getByRole("complementary").getByRole("heading", { name: "开发甲" }); await beside.waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape"); await beside.waitFor({ state: "detached", timeout: 3_000 });
    assert.equal(await name.evaluate((one: Element) => one === document.activeElement), true);
    await page.getByRole("button", { name: "协作", exact: true }).click(); await page.getByRole("button", { name: "成员", exact: true }).click();
    await table(page).waitFor({ timeout: 3_000 });
    await page.getByRole("navigation", { name: "看成员的什么" }).getByRole("button", { name: "今天" }).click();
    await page.getByRole("region", { name: "谁在做什么" }).waitFor({ timeout: 3_000 });
  });

  await t.test("what was not read is said to be so, in its own line; a service without the trials has none that were missed", async t => {
    const scene = itsAbilities(), trials = (n: number) => `resource:roleTrials:${uuid(100 + n)}`, skills = "resource:roleSkills";
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, [trials(5)]: failed } });
    await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    assert.match(await row(page, "开发甲").innerText(), /没读到/); assert.equal((await said(page, "开发甲")).length, 4, "its skills are still told");
    assert.equal(await table(page).getByText("几个人真会").count(), 0, "one of them is not known: the number would be too small");
    const gone = { ...failed, error: { code: "CAPABILITY_UNAVAILABLE", message: "没有启用" } };
    for (let n = 0; n < 8; n++) await push(page, trials(n), gone);
    await table(page).getByText("没读到").first().waitFor({ state: "detached", timeout: 3_000 });
    await push(page, skills, failed); await page.getByText("谁带着哪些 Skill 没读到").waitFor({ timeout: 3_000 });
    assert.equal(await table(page).getByRole("columnheader", { name: "业务" }).count(), 0);
    await push(page, skills, gone); await page.getByText("谁带着哪些 Skill 没读到").waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("what was read before and not again is said to be from then, once; one that has just come is still being read", async t => {
    const scene = itsAbilities(), trials = (n: number) => `resource:roleTrials:${uuid(100 + n)}`, late = (key: string, time: string) => ({ ...scene.resources[key] as object, readAt: at(time), freshness: "failed", error: failed.error });
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene });
    await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    const from = page.getByRole("status").filter({ hasText: "截至" });
    assert.equal(await from.count(), 0);
    for (const [key, time] of [["resource:team", "13:05"], [trials(5), "12:20"], [trials(6), "11:40"]] as const) await push(page, key, late(key, time));
    await from.filter({ hasText: "11:40" }).waitFor({ timeout: 3_000 }); assert.equal(await from.filter({ visible: true }).count(), 1, "the one from longest ago"); assert.equal((await said(page, "开发甲"))[0], "试过，会：12-24 试的", "what was read stays");
    const { members } = (scene.resources["resource:team"] as { data: { members: Array<Record<string, unknown>> } }).data;
    await push(page, "resource:team", read({ members: [...members, { ...members[4], id: uuid(150), roleId: uuid(150), name: "新来的" }] }));
    await row(page, "新来的").getByText("正在读").waitFor({ timeout: 3_000 }); assert.equal(await row(page, "新来的").getByText("没读到").count(), 0);
  });

  await t.test("one reading that takes long does not hold back the others: its line says that it is being read", async t => {
    const scene = itsAbilities(), slow = `resource:roleTrials:${uuid(106)}`;
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, [slow]: waiting } });
    await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    await row(page, "开发乙").getByText("正在读").waitFor({ timeout: 3_000 }); assert.equal((await said(page, "开发甲"))[0], "试过，会：12-24 试的");
    assert.equal(await table(page).getByText("没读到").count(), 0); assert.equal(await table(page).getByText("几个人真会").count(), 0, "not all of them are known yet");
    await table(page).getByRole("button", { name: "看图", exact: true }).click(); const who = page.getByRole("region", { name: "谁会", exact: true });
    await who.getByRole("button", { name: "开发乙" }).getByText("正在读").waitFor({ timeout: 3_000 }); assert.equal(await who.getByText("没读到").count(), 0, "the same of the one ability");
    await page.getByRole("region", { name: "看图这项能力" }).getByRole("button", { name: "能力", exact: true }).click();
    await push(page, slow, scene.resources[slow]); await table(page).getByText("几个人真会").waitFor({ timeout: 3_000 });
  });

  await t.test("nor do the settings and the skills: what was tried is there, and of the rest it is said that it is being read", async t => {
    const scene = itsAbilities(), settings = "resource:roleSettings", skills = "resource:roleSkills";
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, [settings]: waiting, [skills]: waiting } });
    await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    assert.equal((await said(page, "开发甲"))[3], "试过，不会：12-24 试的，没有配浏览器", "whether it needs it is not known yet");
    assert.equal((await said(page, "开发甲"))[4], "要不要用，正在读"); await page.getByText("谁要用什么，正在读").waitFor(); await page.getByText("谁带着哪些 Skill，正在读").waitFor(); assert.equal(await page.getByText("没读到").count(), 0);
    await push(page, settings, scene.resources[settings]); await push(page, skills, scene.resources[skills]);
    await page.getByText("正在读").first().waitFor({ state: "detached", timeout: 3_000 }); assert.match((await said(page, "开发甲"))[3]!, /^要用，没有/);
  });

  await t.test("what the service holds no longer is to be tried again, not red; where it cannot say, it is told as what happened then", async t => {
    const scene = itsAbilities(), standing = `resource:roleStanding:${uuid(105)}`, held = (scene.resources[standing] as { data: object }).data, lacks = () => row(page, "开发甲").getByRole("cell").last().innerText();
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, [standing]: waiting } });
    await toAbilities(page); await row(page, "开发甲").getByText("正在读").waitFor({ timeout: 5_000 });
    await push(page, standing, read(held)); await row(page, "开发甲").getByText("打开页面").waitFor({ timeout: 3_000 });
    await push(page, standing, read({ ...held, lacks: [] })); await row(page, "开发甲").getByText("打开页面").waitFor({ state: "detached", timeout: 3_000 });
    assert.equal((await said(page, "开发甲"))[3], "还没试：12-24 试过，不会，现在不算数了"); assert.equal(await lacks(), "");
    // The one opened beside it says the same.
    await row(page, "开发甲").getByRole("button", { name: /开发甲/ }).click(); await page.getByRole("region", { name: "会什么" }).getByText("12-24 试过，不会，现在不算数了").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("region", { name: "会什么" }).getByText("要用，没有").count(), 0); await page.keyboard.press("Escape");
    await push(page, standing, failed); await row(page, "开发甲").getByRole("img", { name: "试过，不会：12-24 试的，没有配浏览器" }).waitFor({ timeout: 3_000 }); assert.equal(await lacks(), "");
    // Opened, it is told in the same words.
    await push(page, standing, read({ ...held, lacks: [] })); await table(page).getByRole("button", { name: "打开页面", exact: true }).click();
    const line = page.getByRole("region", { name: "谁会", exact: true }).getByRole("button", { name: /开发甲/ }); await line.getByText("12-24 试过，不会，现在不算数了").waitFor({ timeout: 3_000 });
    assert.match(await line.innerText(), /还没试$/); assert.equal(await line.getByText("试的").count(), 0);
  });

  await t.test("needed and never tried by anybody: no number under it, and nothing red", async t => {
    const scene = itsAbilities(), empty = Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`resource:roleTrials:${uuid(100 + n)}`, read({ items: [] })]));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, ...empty, "resource:roleSkills": read({ commit: null, items: [] }) } });
    await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    assert.deepEqual(await table(page).getByRole("columnheader").allInnerTexts(), ["通用", "读写代码", "跑命令", "看图", "打开页面", "当场提问"], "only what somebody has to be able to do");
    assert.deepEqual([...new Set(await said(page, "开发甲"))], ["还没试", "没说要不要用"]); assert.deepEqual(await page.getByRole("list", { name: "记号" }).getByRole("listitem").allInnerTexts(), ["还没试", "没说要不要用"]); assert.equal(await table(page).getByText("几个人真会").count(), 0);
  });

  await t.test("more columns than there is room for: the table is moved sideways, the names stay, and the page does not", async t => {
    const scene = itsAbilities(), many = Array.from({ length: 12 }, (_, n) => ({ name: `a-longer-skill-name-${n}`, description: null }));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, "resource:roleSkills": read({ commit: null, items: [{ roleId: uuid(100), skills: many, missing: [] }] }) } });
    await page.setViewportSize({ width: 1000, height: 700 });
    await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    const left = () => row(page, "统筹").getByRole("rowheader").evaluate((one: Element) => one.getBoundingClientRect().left), before = await left();
    await table(page).evaluate((one: Element) => { one.scrollLeft = 400; });
    assert.ok(await table(page).evaluate((one: Element) => one.scrollLeft) > 300); assert.ok(Math.abs(await left() - before) < 1.5);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  });

  await t.test("one of them has a long name: it is cut in its column, which grows no wider, and may be read whole", async t => {
    const scene = itsAbilities(), team = scene.resources["resource:team"] as { data: { members: Array<{ id: string; name: string }> } }, long = "看着店里每一笔退款从申请到到账的那一位长名字同事";
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, "resource:team": { ...team, data: { ...team.data, members: team.data.members.map((member, n) => n === 2 ? { ...member, name: long } : member) } } } });
    const wide = () => row(page, long).getByRole("rowheader").evaluate((one: Element) => Math.round(one.getBoundingClientRect().width));
    await page.setViewportSize({ width: 1440, height: 900 }); await toAbilities(page); await table(page).waitFor({ timeout: 5_000 }); assert.equal(await wide(), 200);
    assert.equal(await row(page, long).getByTitle(long, { exact: true }).evaluate((one: Element) => one.scrollWidth > one.clientWidth), true);
    await page.setViewportSize({ width: 760, height: 800 }); await page.waitForFunction(() => document.querySelector("tbody th")!.getBoundingClientRect().width < 141, null, { timeout: 3_000 }); assert.equal(await wide(), 140);
  });

  await t.test("what one lacks has a long name: there is room for the columns yet; with nobody lacking anything the edge fades all the way down", async t => {
    const scene = itsAbilities(), long = `a_name_without_one_place_to_end_a_line_in_${"x".repeat(22)}`, many = Array.from({ length: 9 }, (_, n) => ({ name: `skill-${n}`, description: null }));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, "resource:roleSkills": read({ commit: null, items: [{ roleId: uuid(105), skills: many, missing: [long] }] }) } });
    await page.setViewportSize({ width: 760, height: 800 }); await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    assert.ok(await row(page, "开发甲").evaluate((line: Element) => line.lastElementChild!.getBoundingClientRect().left - line.firstElementChild!.getBoundingClientRect().right) >= 170);
    assert.equal(await row(page, "开发甲").getByRole("cell").last().evaluate((one: Element) => one.scrollWidth <= one.clientWidth), true);
    for (let n = 0; n < 8; n++) await push(page, `resource:roleTrials:${uuid(100 + n)}`, read({ items: [] }));
    await push(page, "resource:roleSettings", read({ items: [] })); await push(page, "resource:roleSkills", read({ commit: null, items: [{ roleId: uuid(105), skills: many, missing: [] }] }));
    await table(page).getByRole("columnheader", { name: "干活缺什么" }).waitFor({ state: "detached", timeout: 3_000 }); await table(page).getByRole("button", { name: "右边还有" }).waitFor({ timeout: 3_000 });
    assert.equal(await table(page).locator("tr").evaluateAll((lines: Element[]) => lines.every(line => getComputedStyle(line.lastElementChild!, "::before").content !== "none")), true);
  });

  await t.test("one of those that are tried is opened: how it is tried, who can and who cannot and why, and a box that goes to the lead", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsAbilities() });
    await toAbilities(page); await table(page).getByRole("button", { name: "打开页面", exact: true }).click();
    const one = page.getByRole("region", { name: "打开页面这项能力" }); await one.waitFor({ timeout: 5_000 }); assert.equal(await table(page).count(), 0);
    assert.deepEqual(await one.getByRole("region", { name: "怎么试" }).getByRole("listitem").allInnerTexts(), ["给它一个网址，口令要页面打开以后才出来", "它用浏览器打开", "真打开过，口令又对，才算会"]);
    const who = one.getByRole("region", { name: "谁会" });
    assert.equal(await who.getByRole("heading").innerText().then((text: string) => text.replace(/\s+/g, " ")), "谁会 1 个会；2 个要用，没有");
    assert.deepEqual((await who.getByRole("listitem").allInnerTexts()).map((text: string) => text.split("\n").filter(Boolean).slice(1).join("｜")), ["独立体验｜12-24 试的｜会", "开发甲｜没有配浏览器｜12-24 试的｜要用，没有", "开发乙｜没有配浏览器｜12-24 试的｜要用，没有"]);
    await page.evaluate(() => { (window as any).standing = { state: "applied" }; });
    await page.getByRole("textbox", { name: "打开页面要怎么改" }).fill("给开发甲也配上"); await page.keyboard.press("Enter");
    await page.getByText("放进跟统筹的对话里了").waitFor({ timeout: 6_000 });
    assert.deepEqual((await sent("chat.send")).map((input: { content: string }) => input.content), ["关于“打开页面这项能力”：给开发甲也配上"]);
    // Somebody in it opens beside it, and stays when one goes back to the table.
    await who.getByRole("button", { name: /开发甲/ }).click(); await page.getByRole("complementary").getByRole("heading", { name: "开发甲" }).waitFor({ timeout: 3_000 });
    await page.keyboard.press("Escape"); await page.getByRole("complementary").getByRole("heading", { name: "开发甲" }).waitFor({ state: "detached", timeout: 3_000 });
    await one.getByRole("button", { name: "能力", exact: true }).click(); await table(page).waitFor({ timeout: 3_000 });
    assert.equal(await table(page).getByRole("button", { name: "打开页面", exact: true }).evaluate((button: Element) => button === document.activeElement), true);
  });

  await t.test("with somebody not read, how many can is not told as if that were all; nor as sure as the table is not", async t => {
    const scene = itsAbilities(), trials = `resource:roleTrials:${uuid(100)}`;
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, [trials]: { data: null, readAt: null, freshness: "checking", error: null } } });
    await toAbilities(page); await table(page).getByRole("button", { name: "看图", exact: true }).click();
    const who = page.getByRole("region", { name: "谁会", exact: true }), heading = () => who.getByRole("heading").innerText().then((text: string) => text.replace(/\s+/g, " "));
    await who.waitFor({ timeout: 5_000 }); assert.equal(await heading(), "谁会 6 个会；1 个试过，不会；1 个正在读");
    await push(page, trials, { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } }); await who.getByRole("listitem").getByText("没读到").waitFor({ timeout: 3_000 });
    assert.equal(await heading(), "谁会 6 个会；1 个试过，不会；1 个没读到");
  });

  await t.test("in a narrow window somebody takes its place: shut again, the keyboard is at their line; and back in the table at the column, in sight", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsAbilities() }); await page.setViewportSize({ width: 900, height: 760 });
    await toAbilities(page); const columns = table(page).locator("[data-ability]"), last = await columns.last().innerText();
    await columns.last().click(); const one = page.getByRole("region", { name: `${last}这项能力` }), back = one.getByRole("button", { name: "能力", exact: true });
    await one.waitFor({ timeout: 5_000 }); assert.equal(await back.evaluate((button: Element) => button === document.activeElement), true, "it begins at the way back");
    const line = one.getByRole("listitem").getByRole("button").last(), name = await line.getAttribute("data-opens"); await line.click(); await one.waitFor({ state: "detached", timeout: 3_000 });
    await page.keyboard.press("Escape"); await one.waitFor({ timeout: 3_000 }); assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.opens), name);
    await back.click(); await table(page).waitFor({ timeout: 3_000 }); assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).innerText), last);
    // Not under what stays in sight at the left of the table, nor past its end.
    const seen = await columns.last().evaluate((button: Element) => { const at = button.getBoundingClientRect(), box = button.closest("section")!.getBoundingClientRect(); return at.left >= box.left + 200 && at.right <= box.right + 1; }); assert.equal(seen, true);
  });

  await t.test("a skill is opened: what it is for, the whole of it when asked for, and who has it, of whom nobody is said to be able to", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsAbilities() });
    await toAbilities(page); await table(page).getByRole("button", { name: "shop-refund", exact: true }).click();
    const one = page.getByRole("region", { name: "shop-refund这项能力" }), how = one.getByRole("region", { name: "怎么做" }); await how.waitFor({ timeout: 5_000 });
    assert.match(await how.innerText(), /登记一笔退款/); assert.deepEqual(await sent("skill.words"), [], "not read before it is asked for");
    await page.evaluate(() => { (window as any).fails = { "skill.words": { code: "FIXED_SOURCE_UNAVAILABLE", message: "x" } }; });
    await how.getByRole("button", { name: "看全文" }).click(); await how.getByText("全文没读到").waitFor({ timeout: 3_000 });
    await page.evaluate(() => { (window as any).fails = {}; });
    await how.getByRole("button", { name: "再读一次" }).click(); await how.getByText("先查有没有同一单，再登记。").waitFor({ timeout: 3_000 });
    const { spaceId: _, ...asked } = (await sent("skill.words")).at(-1); assert.deepEqual(asked, { roleId: uuid(103), name: "shop-refund", commit: "a".repeat(40), hash: "b".repeat(64) });
    await how.getByRole("button", { name: "收起" }).click(); assert.equal(await how.getByText("先查有没有同一单").count(), 0);
    assert.deepEqual((await one.getByRole("region", { name: "谁带着" }).getByRole("listitem").allInnerTexts()).map((text: string) => text.split("\n").filter(Boolean).slice(1).join("｜")), ["C 群助手｜找不到它的文件｜要用，没有", "B 群助手｜还没试"]);
    assert.match(await one.getByRole("region", { name: "找不到它的文件" }).innerText(), /C 群助手配了这个 Skill，可它读得到的地方没有这份文件。/, "whose it is, though somebody else has it");
  });

  await t.test("a dot says which of three it is: not to be used, not known to be there, or not spoken of; so does the skill opened, and one opened beside the table", async t => {
    const scene = itsAbilities(), key = "resource:roleSkills", { data } = scene.resources[key] as { data: { items: object[] } }, says: Record<number, object[]> = { 5: [{ name: "shop-lookup", source: null, state: "off" }, { name: "pdf", source: null, state: "unsure" }], 6: [{ name: "pdf", source: "builtin", state: "off" }, { name: "xlsx", source: null, state: "off" }, { name: "shop-lookup", source: "personal", state: "off" }], 3: [{ name: "shop-lookup", source: "evoloop", state: "there" }] };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, [key]: read({ ...data, items: data.items.map((item, n) => ({ ...item, mentioned: says[n] ?? [] })) }) } }); await page.setViewportSize({ width: 1440, height: 900 });
    await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    assert.deepEqual((await table(page).getByRole("columnheader").allInnerTexts()).slice(7), ["evoloop-workflow", "shop-lookup", "seat-browser", "shop-refund", "pdf", "干活缺什么"], "nobody was given xlsx");
    const skills = async (name: string) => (await said(page, name)).slice(5), legend = page.getByRole("list", { name: "记号" }).getByRole("listitem").last();
    assert.deepEqual(await skills("开发甲"), ["还没试", "写明不用", "没说要不要用", "没说要不要用", "说不准有没有"]); assert.deepEqual(await skills("开发乙"), ["还没试", "没说要不要用", "没说要不要用", "没说要不要用", "写明不用"], "nor to use shop-lookup from a place where nobody has it from");
    assert.equal(await legend.innerText(), "没说要不要用；说不准有没有；写明不用");
    // Beside it, what was given to it; not what it is to do without.
    await row(page, "开发甲").getByRole("button", { name: /开发甲/ }).click(); const beside = page.getByRole("region", { name: "会什么", exact: true }); await beside.getByText("pdf").waitFor({ timeout: 5_000 });
    assert.match(await beside.getByRole("listitem").filter({ hasText: "pdf" }).innerText(), /说不准有没有$/); assert.equal(await beside.getByText("shop-lookup").count(), 0); await page.keyboard.press("Escape");
    await table(page).getByRole("button", { name: "pdf", exact: true }).click(); const who = page.getByRole("region", { name: "谁带着", exact: true }); await who.waitFor({ timeout: 3_000 });
    assert.equal((await who.getByRole("heading").innerText()).replace(/\s+/g, " "), "谁带着 1 个说不准有没有；1 个写明不用");
    assert.deepEqual((await who.getByRole("listitem").allInnerTexts()).map((text: string) => text.split("\n").filter(Boolean).slice(1).join("｜")), ["开发甲｜说不准有没有", "开发乙｜写明不用"]);
    const tall = await who.getByRole("listitem").getByText(/说不准有没有|写明不用/).evaluateAll((all: Element[]) => all.map(one => { const range = document.createRange(); range.selectNodeContents(one.firstChild!); return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size; })); assert.deepEqual(tall, [1, 1], "in one line");
    // Whether it needs what is tried could not be read, and of the skills it is known: the dot is both.
    await page.getByRole("button", { name: "能力", exact: true }).first().click(); await push(page, "resource:roleSettings", failed); await page.getByText("谁要用什么没读到").waitFor({ timeout: 3_000 });
    assert.equal(await legend.innerText(), "要不要用没读到；没说要不要用；说不准有没有；写明不用");
    // An older service tells none of them apart.
    await push(page, key, read(data)); await table(page).getByRole("button", { name: "pdf", exact: true }).waitFor({ state: "detached", timeout: 3_000 }); assert.deepEqual(await skills("开发甲"), ["还没试", "没说要不要用", "没说要不要用", "没说要不要用"]);
  });

  await t.test("a skill that is not there: who is to use it, that its file is not to be found, and whom to tell; not what it would be for", async t => {
    const scene = itsAbilities(), skills = scene.resources["resource:roleSkills"] as { data: { items: Array<{ skills: Array<{ name: string }>; missing: string[] }> } }, gone = { ...skills, data: { ...skills.data, items: skills.data.items.map((item, n) => ({ ...item, skills: item.skills.filter(({ name }) => name !== "shop-refund"), missing: n === 4 || n === 6 ? ["shop-refund"] : [] })) } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, "resource:roleSkills": gone } });
    await toAbilities(page); await table(page).getByRole("button", { name: "shop-refund", exact: true }).click();
    const one = page.getByRole("region", { name: "shop-refund这项能力" }), why = one.getByRole("region", { name: "找不到它的文件" }); await why.waitFor({ timeout: 5_000 });
    assert.deepEqual((await why.getByRole("paragraph").allInnerTexts()), ["C 群助手、开发乙配了这个 Skill，可它们读得到的地方没有这份文件。", "要补上，在下面的框里跟统筹说。"]); await page.getByRole("textbox", { name: "shop-refund要怎么改" }).waitFor({ timeout: 1_000 });
    assert.equal(await one.getByRole("region", { name: "怎么做" }).count(), 0); assert.equal(await one.getByText("登记一笔退款").count(), 0);
    // With nobody to write to there is no box either, and it is not said that there is.
    await push(page, "resource:me", read({ mayRelease: true, mayMessage: false, actorId: "me" })); await why.getByText("跟统筹说").waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("one opened beside the table: as many, by the same names and in the same words as in its line, what is not there too", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsAbilities() }); await page.setViewportSize({ width: 1440, height: 900 }); await toAbilities(page);
    const names = (await table(page).getByRole("columnheader").allInnerTexts()).filter((name: string) => !["通用", "业务", "干活缺什么"].includes(name)), beside = page.getByRole("region", { name: "会什么", exact: true });
    for (const who of ["C 群助手", "开发乙", "复盘"]) {
      const cells = (await said(page, who)).map((words: string, n: number) => ({ name: names[n]!, word: words.split("：")[0]! })).filter(({ word }: { word: string }) => !word.startsWith("没说")), lacks = await row(page, who).getByRole("cell").last().innerText();
      await row(page, who).getByRole("button", { name: new RegExp(who) }).click(); await page.getByRole("complementary").getByRole("heading", { name: who }).waitFor({ timeout: 5_000 }); await beside.waitFor({ timeout: 3_000 });
      const lines = (await beside.getByRole("listitem").allInnerTexts()).map((text: string) => text.split("\n").map(part => part.trim()).filter(Boolean)), has = lines.map((parts: string[]) => ({ name: parts[0]!, word: parts.at(-1)!.replace(/^12-24 /, "") }));
      const sorted = (all: Array<{ name: string }>) => [...all].sort((a, b) => a.name.localeCompare(b.name)); assert.deepEqual(sorted(has), sorted(cells), who);
      if (lacks) assert.deepEqual(has.filter(({ word }: { word: string }) => word === "要用，没有").map(({ name }: { name: string }) => name), lacks.split("、"));
      await page.keyboard.press("Escape"); await beside.waitFor({ state: "detached", timeout: 3_000 });
    }
  });

  await t.test("what could not be read is asked for again and again: meanwhile what was read stays beside the table as in it, and so does what was not", async t => {
    const scene = itsAbilities(), standing = `resource:roleStanding:${uuid(106)}`, trials = `resource:roleTrials:${uuid(106)}`, skills = "resource:roleSkills";
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, [standing]: failed } }), beside = page.getByRole("region", { name: "会什么", exact: true });
    await page.setViewportSize({ width: 1440, height: 900 }); await toAbilities(page); await row(page, "开发乙").getByRole("button", { name: /开发乙/ }).click(); await beside.getByText("读写代码").waitFor({ timeout: 5_000 });
    const drawn = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(null))))), both = async () => [await beside.innerText(), await said(page, "开发乙")], before = await both();
    await push(page, standing, waiting); await drawn(); assert.deepEqual(await both(), before, "what the service holds");
    await push(page, skills, failed); await beside.getByText("带着哪些 Skill 没读到").waitFor({ timeout: 3_000 }); await push(page, skills, waiting); await drawn();
    assert.equal(await beside.getByText("带着哪些 Skill 没读到").count(), 1); assert.equal(await page.getByText("谁带着哪些 Skill 没读到").count(), 1); assert.equal(await page.getByText("正在读").count(), 0);
  });

  await t.test("opened while what could not be read is asked for again: what the table knows is said beside it at once, and nothing is waited for", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsAbilities() }), beside = page.getByRole("region", { name: "会什么", exact: true }), keys = ["resource:roleSkills", "resource:roleSettings", `resource:roleTrials:${uuid(106)}`];
    await page.setViewportSize({ width: 1440, height: 900 }); await toAbilities(page); await table(page).waitFor({ timeout: 5_000 });
    for (const key of keys) await push(page, key, failed); await row(page, "开发乙").getByText("没读到").first().waitFor({ timeout: 3_000 }); for (const key of keys) await push(page, key, waiting);
    await row(page, "开发乙").getByRole("button", { name: /开发乙/ }).click(); await beside.waitFor({ timeout: 3_000 });
    assert.deepEqual(await beside.getByRole("status").allInnerTexts(), ["试过什么没读到", "带着哪些 Skill 没读到", "要用什么没读到"]);
    // Only what the service holds of it now: what it was tried at is told all the same.
    const scene = itsAbilities(), standing = `resource:roleStanding:${uuid(106)}`; await page.keyboard.press("Escape"); await beside.waitFor({ state: "detached", timeout: 3_000 });
    for (const key of keys) await push(page, key, scene.resources[key]); await push(page, standing, failed); await row(page, "开发乙").getByRole("img", { name: /^试过，不会/ }).waitFor({ timeout: 3_000 }); await push(page, standing, waiting);
    await row(page, "开发乙").getByRole("button", { name: /开发乙/ }).click(); await beside.getByText("打开页面").waitFor({ timeout: 3_000 }); assert.equal(await beside.getByRole("status").count(), 0);
  });

  await t.test("nothing of one is read yet, and it takes long: that is said beside the table too", async t => {
    const scene = itsAbilities(), slow = Object.fromEntries([`resource:roleTrials:${uuid(106)}`, "resource:roleSettings", "resource:roleSkills"].map(key => [key, waiting]));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, ...slow } }); await page.setViewportSize({ width: 1440, height: 900 }); await toAbilities(page);
    await row(page, "开发乙").getByRole("button", { name: /开发乙/ }).click(); await page.getByRole("region", { name: "会什么", exact: true }).getByText("还有的正在读").waitFor({ timeout: 4_000 });
  });

  await t.test("nobody tried and no skill given: that, and no empty table", async t => {
    const scene = itsAbilities(), empty = Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`resource:roleTrials:${uuid(100 + n)}`, read({ items: [] })]));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, ...empty, "resource:roleSkills": read({ commit: null, items: [] }), "resource:roleSettings": read({ items: [] }) } });
    await toAbilities(page);
    await page.getByText("还没有一个人试过，也没有给谁配 Skill。").waitFor({ timeout: 5_000 });
    assert.equal(await table(page).count(), 0); assert.equal(await page.getByRole("list", { name: "记号" }).getByRole("listitem").count(), 0);
    // A service from before it could be asked of the skills has not said that there are none.
    await push(page, "resource:roleSkills", { ...failed, error: { code: "HTTP_404", message: "没有" } });
    await page.getByText("还没有一个人试过。", { exact: true }).waitFor({ timeout: 3_000 }); assert.equal(await page.getByText("Skill").count(), 0);
  });
});
