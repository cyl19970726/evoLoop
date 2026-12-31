// 团队 (canvas board 84) looked at in a real browser: who was at what today, what each is at now, and who stands still. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, sessionKey, read, chatOf, open, pages, push } from "./desktop-pages-harness";
import { aDay, at, member, turnOf } from "./desktop-team-day";

const row = (page: any, name: string) => page.getByRole("region", { name: "谁在做什么" }).getByRole("listitem", { name, exact: true });
const bars = (page: any, name: string) => row(page, name).locator("[aria-label*=' 到 ']");
const toTeam = async (page: any) => { await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click(); await page.getByRole("heading", { name: "团队", level: 1 }).waitFor({ timeout: 5_000 }); };
const box = (of: any) => of.evaluate((element: Element) => { const { left, right, top, bottom, width } = element.getBoundingClientRect(); return { left, right, top, bottom, width }; });
const colour = (of: any) => of.evaluate((element: Element) => getComputedStyle(element).backgroundColor);
const ink = (of: any) => of.evaluate((element: Element) => getComputedStyle(element).color);
const token = (page: any, name: string) => page.evaluate((name: string) => { const probe = document.createElement("i"); probe.style.backgroundColor = `var(${name})`; document.body.append(probe); const seen = getComputedStyle(probe).backgroundColor; probe.remove(); return seen; }, name);

test("the desktop pages: what the team did today", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), now = at("14:42");

  await t.test("twenty agents and hundreds of Turns: each in its own line, in the order of the sidebar, under the hours they were at it", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...aDay() });
    await toTeam(page);
    const names = await page.getByRole("navigation", { name: "团队" }).getByRole("button").evaluateAll((all: HTMLElement[]) => all.map(one => one.querySelector(".truncate")!.textContent));
    assert.equal(names.length, 20);
    assert.deepEqual(await page.getByRole("region", { name: "谁在做什么" }).getByRole("listitem").evaluateAll((all: Element[]) => all.map(one => one.getAttribute("aria-label"))), names);
    const track = await box(row(page, "开发甲").locator("div").first()), done = bars(page, "开发甲").first();
    assert.equal(await done.getAttribute("aria-label"), "成员计数修复，09:24 到 11:49");
    // From 9:00, the hour in which the first began, to now.
    const minute = track.width / (5 * 60 + 42), seen = await box(done);
    assert.ok(Math.abs(seen.left - track.left - 24 * minute) < 1.5 && Math.abs(seen.width - 145 * minute) < 1.5, JSON.stringify({ track, seen }));
    assert.equal((await done.innerText()).trim(), "成员计数修复");
    for (const [name, look] of [["开发甲", "--idle"], ["B 群助手", "--idle"]] as const) assert.equal(await colour(bars(page, name).first()), await token(page, look));
    assert.equal(await colour(bars(page, "开发甲").last()), await token(page, "--running"));
    assert.match(await row(page, "开发甲").innerText(), /ChatGPT[\s\S]*设置页加搜索\s*3$/);
    assert.match(await row(page, "A 群助手").innerText(), /Kimi[\s\S]*在回一句话/);
    assert.match(await row(page, "复盘").innerText(), /DeepSeek\s*空闲$/, "nothing done today: no bar, no number");
    assert.equal(await bars(page, "复盘").count(), 0);
    // A bar of a second is there; none reaches past now.
    for (const one of await bars(page, "C 群助手").all()) { const { width, right } = await box(one); assert.ok(width >= 3 && right <= track.right + 0.5); }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    // Only the sides that are made: who is in it, and how the work is handed on.
    assert.deepEqual(await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button").evaluateAll((all: Element[]) => all.map(one => `${one.textContent}${one.getAttribute("aria-current") ?? ""}`)), ["成员page", "协作"]);
    await done.click();
    assert.ok((await page.evaluate(() => (window as any).subscribed as string[])).includes(`resource:task:${uuid(401)}`), "a bar opens its Task");
    assert.equal((await sent("resource.refresh")).filter(item => item.ref.name === "teamDay").length, 0, "the day is not read over and over");
  });

  await t.test("one stands still: said first, since when and why, and the way to who deals with it", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...aDay() });
    await toTeam(page);
    const said = page.getByRole("list", { name: "停住的" }).getByRole("listitem");
    await said.waitFor({ timeout: 5_000 });
    assert.match((await said.innerText()).replace(/\s+/g, " "), /^开发乙停住了：连不上模型，2 小时了。统筹：已让它先看布局那条测试，15:00 再看。 看它怎么处理$/, "what stopped it, and no word of a button that is not here");
    // Written before it stopped, it is about something else: only what happened is said.
    await push(page, `resource:taskFollowUp:${uuid(408)}`, read({ followUp: { actionTaken: "先别管。", nextCheckAt: null, publication: null, actorId: "as-0", updatedAt: at("12:30") } }));
    await said.getByText("统筹：").waitFor({ state: "detached", timeout: 3_000 });
    assert.match((await said.innerText()).replace(/\s+/g, " "), /^开发乙停住了：连不上模型，2 小时了。 看它怎么处理$/);
    // The lead was told of it: that is what the way to them shows. Told nothing, or only of something before it, they have nothing of it there.
    const told = (...all: object[]) => push(page, `resource:taskTold:${uuid(408)}`, read({ told: all })), way = said.getByRole("button", { name: "看它怎么处理" });
    await told({ sessionId: uuid(200), at: at("11:00") }, { sessionId: uuid(205), at: at("12:36") }); await way.waitFor({ state: "detached", timeout: 3_000 });
    await push(page, `resource:taskFollowUp:${uuid(408)}`, read({ followUp: { actionTaken: "先看日志。", nextCheckAt: null, publication: null, actorId: "as-0", updatedAt: at("12:40") } }));
    // Of what they wrote on the Task the first sentence is told here, and nothing in their chat: that alone is no way to there.
    await said.getByText("统筹：先看日志。").waitFor({ timeout: 3_000 }); assert.equal(await way.count(), 0);
    // Two sign alike: whose words they are cannot be told, so nobody is named.
    const file = aDay().resources["resource:teamFile"] as { data: { members: object[] } }, sign = (...as: string[]) => push(page, "resource:teamFile", { ...file, data: { ...file.data, members: file.data.members.map((one, n) => as[n] ? { ...one, actorId: as[n] } : one) } });
    await sign("as-0", "as-0"); await said.getByText("统筹：").waitFor({ state: "detached", timeout: 3_000 }); assert.match(await said.innerText(), /。先看日志。\s*$/); await sign(); await said.getByText("统筹：先看日志。").waitFor({ timeout: 3_000 });
    // The file that says who signs so is not read: an identity as it stands is no name.
    await push(page, "resource:teamFile", { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } }); await said.getByText("统筹：").waitFor({ state: "detached", timeout: 3_000 }); assert.match(await said.innerText(), /。先看日志。\s*$/);
    // The one here signs as the lead does: what they wrote themselves is theirs.
    await sign("owner"); await push(page, `resource:taskFollowUp:${uuid(408)}`, read({ followUp: { actionTaken: "我先看看。", nextCheckAt: null, publication: null, actorId: "owner", updatedAt: at("12:40") } })); await said.getByText("你：我先看看。").waitFor({ timeout: 3_000 }); await sign();
    await push(page, `resource:taskFollowUp:${uuid(408)}`, read({ followUp: null })); await told({ sessionId: uuid(200), at: at("12:36") }); await way.waitFor({ timeout: 3_000 });
    // Not known who sees to it, because the Task it stopped in, or what was written on it, is not read: that is not nobody. In no Task, there is nothing to read.
    const stopped = aDay().resources[`resource:recovery:${uuid(206)}`] as any, inTask = (causeTaskId?: string | null) => push(page, `resource:recovery:${uuid(206)}`, { ...stopped, data: { ...stopped.data, causeTaskId } });
    await inTask(undefined); await said.getByText("谁在管还没读到。").waitFor({ timeout: 3_000 });
    await inTask(null); await said.getByText("谁在管还没读到。").waitFor({ state: "detached", timeout: 3_000 });
    await inTask(uuid(499)); await said.getByText("谁在管还没读到。").waitFor({ timeout: 3_000 });
    await inTask(uuid(408)); await said.getByText("谁在管还没读到。").waitFor({ state: "detached", timeout: 3_000 });
    // Only a copy from before it stopped is here, and it could not be read now: whoever took it up since is not in it. While it is read once more nothing changes.
    const before = { data: { followUp: null }, readAt: at("12:00"), error: { code: "UNREACHABLE", message: "连不上" } }, follow = (more: object) => push(page, `resource:taskFollowUp:${uuid(408)}`, { ...before, ...more });
    await follow({ freshness: "failed" }); await said.getByText("谁在管还没读到。").waitFor({ timeout: 3_000 });
    await follow({ freshness: "checking", error: null }); await page.waitForTimeout(100); assert.equal(await said.getByText("谁在管还没读到。").count(), 1);
    // An old copy that has what was written since it stopped is still what is known; whether there is something newer than that is not.
    const since = { followUp: { actionTaken: "已让它先看布局那条测试。", nextCheckAt: at("14:00"), publication: null, actorId: "as-0", updatedAt: at("12:41") } };
    await follow({ data: since, freshness: "failed" }); await said.getByText("统筹：已让它先看布局那条测试，说好 14:00 再看。").waitFor({ timeout: 3_000 });
    await follow({ data: since, freshness: "current", error: null }); await said.getByText("说好 14:00 再看，还没有新的。").waitFor({ timeout: 3_000 });
    await follow({ freshness: "current", error: null }); await said.getByText("统筹：").waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await said.getByText("谁在管还没读到。").count(), 0);
    await follow({ freshness: "checking", error: null }); await page.waitForTimeout(100); assert.equal(await said.getByText("谁在管还没读到。").count(), 0);
    assert.ok((await box(said)).bottom < (await box(page.getByRole("region", { name: "谁在做什么" }))).top);
    const still = bars(page, "开发乙").last();
    assert.equal((await still.innerText()).trim(), "停住 2 小时"); assert.equal(await colour(still), await token(page, "--danger"));
    // The same reason as in the line above the list.
    assert.match(await row(page, "开发乙").innerText(), /停住了：连不上模型(\s|$)/);
    assert.equal(await page.getByRole("main").getByRole("button", { name: /接着做|放行/ }).count(), 0, "nothing is decided here");
    // Since last night: the line above and the bar say the same, though the bar can only begin with the day.
    const recovery = aDay().resources[`resource:recovery:${uuid(206)}`] as any;
    await push(page, `resource:recovery:${uuid(206)}`, { ...recovery, data: { ...recovery.data, gate: { ...recovery.data.gate, blockedSince: at("22:42", 0) } } });
    await said.getByText("，16 小时了。").waitFor({ timeout: 3_000 });
    assert.equal((await still.innerText()).trim(), "停住 16 小时"); assert.equal(await still.getAttribute("aria-label"), "停住 16 小时，12月31日 22:42 到 现在");
    // Stopped by somebody, as 今天 says it; the line above and the one of the agent alike.
    const gate = (more: object, causeTaskId: string | null = uuid(408), halted?: true) => push(page, `resource:recovery:${uuid(206)}`, { ...recovery, data: { ...recovery.data, causeTaskId, halted, gate: { ...recovery.data.gate, failureCategory: null, ...more } } });
    await gate({ causeState: "failed" }, uuid(408), true); await said.getByText("停住了：这一轮被停掉了").waitFor({ timeout: 3_000 }); assert.match(await row(page, "开发乙").innerText(), /停住了：这一轮被停掉了(\s|$)/);
    await said.getByRole("button").click(); await page.getByRole("heading", { name: "统筹", level: 1 }).waitFor({ timeout: 5_000 }); await toTeam(page);
    // A Turn whose engine went is written down as interrupted as well, and nobody stopped it.
    await gate({ causeState: "interrupted" }); await said.getByText("停住了：这一轮被停掉了").waitFor({ state: "detached", timeout: 3_000 }); assert.match(await row(page, "开发乙").innerText(), /停住了(\s|$)/); assert.equal(await page.getByText("被停掉了").count(), 0);
    // Just now, it is not "了"; and with nothing that says what stopped it, only that it stands. In no Task: nobody was told of one.
    await gate({ blockedSince: now }, null);
    await said.getByText("，不到 1 分钟。").waitFor({ timeout: 3_000 }); assert.equal((await said.innerText()).replace(/\s+/g, " "), "开发乙停住了，不到 1 分钟。"); assert.match(await row(page, "开发乙").innerText(), /停住了(\s|$)/);
  });

  await t.test("one waits for the person: since it asked, and what", async t => {
    const day = aDay();
    const decisions = day.decisions.map(item => ({ ...item as object, title: "`退款`几天到账" }));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...day, decisions });
    await toTeam(page);
    const waits = bars(page, "B 群助手").last();
    await waits.waitFor({ timeout: 5_000 });
    assert.equal(await waits.getAttribute("aria-label"), "等你，13:50 到 现在"); assert.equal(await colour(waits), await token(page, "--warning"));
    assert.match(await row(page, "B 群助手").innerText(), /等你定：退款几天到账/);
    assert.equal(await row(page, "B 群助手").getByRole("button", { name: "等你定：退款几天到账" }).getAttribute("title"), "等你定：退款几天到账");
    // The decision, and the stop that the person can end: as many as beside 今天, and it is on 今天 that they are seen to.
    assert.match(await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).innerText(), /2$/);
    await page.getByRole("button", { name: "2 件在今天等你" }).click();
    await page.getByRole("heading", { name: "今天", level: 1 }).waitFor({ timeout: 5_000 });
  });

  await t.test("a Session changed for another, and work from before midnight, are in the line they belong to", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...aDay({ night: true }) });
    await toTeam(page);
    assert.equal(await bars(page, "独立体验").first().getAttribute("aria-label"), "导出，12:30 到 13:15");
    assert.equal(await bars(page, "内容 1").first().getAttribute("aria-label"), "跨零点的活，00:00 到 现在");
    assert.equal(await page.getByText("没人认得的活").count(), 0);
  });

  await t.test("read to the half only: said, and what is not known to go on is not drawn up to now", async t => {
    const scene = aDay(), day = scene.resources["resource:teamDay"] as ReturnType<typeof read> & { data: any };
    const half = { ...day, data: { ...day.data, whole: false, turns: [turnOf("h", member("开发甲", 5).sessionId!, "9:24", null, 401, "成员计数修复", "10:30"), turnOf("s", member("A 群助手", 2).sessionId!, "10:01", null)] } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, resources: { ...scene.resources, "resource:teamDay": half } });
    await toTeam(page);
    const goesOn = page.getByRole("status", { name: "今天的还没读全" });
    await goesOn.waitFor({ timeout: 5_000 }); assert.deepEqual([await goesOn.innerText(), await goesOn.getAttribute("title")], ["", "今天的还没读全"], "a sign, and words when it is pointed at");
    assert.equal(await bars(page, "开发甲").getAttribute("title"), "成员计数修复，09:24 到 10:30");
    const track = await box(row(page, "开发甲").locator("div").first());
    assert.ok((await box(bars(page, "开发甲"))).right < track.left + track.width * 0.4);
    // The end of a word that is not read yet is not where the last of a Task was told; what they are at now is not known either; who stands still is.
    assert.equal(await bars(page, "A 群助手").getAttribute("title"), "回一句话，10:01 到 10:01");
    assert.match(await row(page, "开发甲").innerText(), /在做\s*1$/);
    assert.equal(await bars(page, "开发乙").last().getAttribute("aria-label"), "停住 2 小时，12:36 到 现在");
    // The rest came: the same page goes on.
    await push(page, "resource:teamDay", day);
    await goesOn.waitFor({ state: "detached", timeout: 3_000 });
    // Not read at all: the lines stay, and it is said that the day is missing.
    await push(page, "resource:teamDay", { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } });
    await page.getByText("今天各段没读到").waitFor({ timeout: 3_000 }); assert.equal(await ink(page.getByText("今天各段没读到")), await token(page, "--text-secondary"));
    assert.equal(await page.getByRole("region", { name: "谁在做什么" }).getByRole("listitem").count(), 20);
    // Tried again: still not here. Then it is.
    await push(page, "resource:teamDay", { data: null, readAt: null, freshness: "checking", error: null });
    await page.waitForTimeout(100);
    assert.equal(await page.getByText("今天各段没读到").count(), 1);
    await push(page, "resource:teamDay", day);
    await page.getByText("今天各段没读到").waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("the day of yesterday, or of another zone, is not today's: it is said that today's is being read, and it is asked for", async t => {
    const scene = aDay(), day = scene.resources["resource:teamDay"] as any, asked = (names: string[], all: any[]) => names.map(name => all.filter(item => item.ref.name === name).length > 0);
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, resources: { ...scene.resources, "resource:teamDay": { ...day, freshness: "checking", data: { ...day.data, day: "2025-12-31" } } } });
    await toTeam(page);
    await page.getByText("正在读今天各段").waitFor({ timeout: 5_000 });
    assert.equal(await bars(page, "开发甲").count(), 0);
    assert.deepEqual(asked(["teamDay", "zone"], await sent("resource.refresh")), [true, false]);
    await push(page, "resource:teamDay", { ...day, data: { ...day.data, zone: "America/Los_Angeles" } });
    await page.waitForTimeout(200);
    assert.equal(await page.getByText("正在读今天各段").count(), 1);
    assert.deepEqual(asked(["teamDay", "zone"], await sent("resource.refresh")), [true, true]);
    await push(page, "resource:teamDay", day);
    await page.getByText("正在读今天各段").waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("without a connection nothing is said to be going on", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...aDay() });
    await toTeam(page);
    await push(page, "link", { state: "offline", since: at("14:40"), heardAt: at("14:40"), error: { code: "UNREACHABLE", message: "连不上" } });
    await page.waitForFunction(() => document.querySelector("section[aria-label=谁在做什么] li[aria-label=开发甲]")!.textContent!.includes("离线"), undefined, { timeout: 3_000 });
    assert.equal(await colour(bars(page, "开发甲").last()), await token(page, "--idle"));
    // Words to the lead wait in their box; the head of the page has said why already.
    await row(page, "开发甲").getByRole("button", { name: /开发甲/ }).click();
    const one = page.getByRole("region", { name: "开发甲这个人" }), say = one.getByRole("textbox", { name: "想让开发甲改什么" });
    await say.fill("交之前自己跑一遍"); assert.equal(await one.getByRole("button", { name: "发送" }).isDisabled(), true); await say.press("Enter"); await page.waitForTimeout(100);
    assert.deepEqual([await say.inputValue(), await one.getByRole("alert").count(), (await sent("chat.send")).length], ["交之前自己跑一遍", 0, 0]);
  });

  await t.test("in a window of 900 all four columns are there, and no name is written where it does not fit", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...aDay() });
    await page.setViewportSize({ width: 900, height: 800 });
    await toTeam(page);
    assert.equal(await page.evaluate(() => { const list = document.querySelector("section[aria-label=谁在做什么]")!; return list.scrollWidth > list.clientWidth || document.documentElement.scrollWidth > innerWidth; }), false);
    const hours = await page.locator("section[aria-label=谁在做什么] .tabular-nums").filter({ hasText: /^\d\d:\d\d$/ }).evaluateAll((all: Element[]) => all.map(one => { const { left, right } = one.getBoundingClientRect(); return [left, right]; }));
    assert.ok(hours.length > 1 && hours.every(([left], index) => !index || left! > hours[index - 1]![1]!), JSON.stringify(hours));
    // A name in a bar shows four letters at least, else none.
    const cut = await page.locator("section[aria-label=谁在做什么] li [aria-label*=' 到 '] > span").evaluateAll((all: HTMLElement[]) => all.map(one => [one.textContent, one.clientWidth, one.scrollWidth]));
    assert.ok(cut.every(([text, shown, whole]: [string, number, number]) => whole <= shown || shown >= 14 + 12 * Math.min(4, text.length)), JSON.stringify(cut));
  });

  await t.test("what it all runs on: how much disk is left and when a backup was last good, red when that is not enough", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...aDay() }), gib = 1024 ** 3;
    await toTeam(page);
    const part = page.getByRole("region", { name: "靠什么在跑" }), card = (n: number) => part.getByRole("listitem").nth(n), text = async (n: number) => (await card(n).innerText()).replace(/\s+/g, " ").trim();
    const edge = (n: number) => card(n).evaluate((element: Element) => getComputedStyle(element).borderTopColor), line = (n: number) => ink(card(n).locator("b")), tell = (disk: object | null, backup: object | null, more: object = {}) => push(page, "resource:health", { ...read({ disk, backup }), readAt: now, ...more });
    await part.waitFor({ timeout: 5_000 });
    assert.ok((await box(part)).top > (await box(page.getByRole("region", { name: "谁在做什么" }))).bottom, "at the end");
    assert.deepEqual([await text(0), await text(1)], ["磁盘还剩 9.9 GB 低于 10 GB", "备份好了 今天 05:30"]);
    assert.deepEqual([await line(0), await line(1)], [await token(page, "--danger"), await token(page, "--text")]);
    // What is wrong is said in red, with no ring of colour round it.
    assert.deepEqual([await edge(0), await edge(1)], [await token(page, "--border-strong"), await token(page, "--border-strong")]);
    // Enough of it, and a backup of the night before yesterday.
    await tell({ freeBytes: 47.2 * gib, minimumBytes: 10 * gib }, { state: "ok", lastGoodAt: at("5:30", -1) });
    await part.getByText("磁盘还剩 47 GB").waitFor({ timeout: 3_000 });
    assert.deepEqual([await text(0), await text(1)], ["磁盘还剩 47 GB", "2 天没有好的备份了 12月30日 05:30"]);
    assert.deepEqual([await line(0), await line(1)], [await token(page, "--text"), await token(page, "--danger")]);
    // What is not known is never said to be good, nor bad.
    for (const [state, words, red] of [["never", "还没有一次好的备份", true], ["none", "备份情况还没接进来", false], ["unknown", "备份好没好读不出来", false]] as const) {
      await tell({ freeBytes: null, minimumBytes: null }, { state, lastGoodAt: null }); await part.getByText(words).waitFor({ timeout: 3_000 });
      assert.equal(await line(1) === await token(page, "--danger"), red, words); assert.equal(await text(0), "磁盘还剩多少读不出来"); assert.equal(await line(0), await token(page, "--text"));
      if (state === "unknown") for (const n of [0, 1]) assert.deepEqual([await ink(card(n).locator("b")), await ink(card(n).locator("svg"))], [await token(page, "--text"), await token(page, "--text-secondary")], "what is not read is nothing for the person to do: no colour");
    }
    // Not read again: the last that was read, and since when it says nothing new.
    await tell({ freeBytes: 47 * gib, minimumBytes: 10 * gib }, { state: "ok", lastGoodAt: at("5:30") }, { freshness: "failed", readAt: at("13:10"), error: { code: "UNREACHABLE", message: "连不上" } });
    await part.getByText("截至 13:10").waitFor({ timeout: 3_000 });
    // Read last night, when the backup of that morning was the newest there could be: that none was made since is not known.
    await tell({ freeBytes: 47 * gib, minimumBytes: 10 * gib }, { state: "ok", lastGoodAt: at("5:30", 0) }, { freshness: "saved", readAt: at("20:00", 0) });
    await part.getByText("截至 12月31日 20:00").waitFor({ timeout: 3_000 });
    assert.equal(await text(1), "备份好了 12月31日 05:30"); assert.equal(await line(1), await token(page, "--text"));
    // It was missing already when that was read, a day and more: how long it is missing by now is not known.
    await tell({ freeBytes: 47 * gib, minimumBytes: 10 * gib }, { state: "ok", lastGoodAt: at("5:30", -2) }, { freshness: "saved", readAt: at("11:30", -1) });
    await part.getByText("1 天没有好的备份了").waitFor({ timeout: 3_000 }); assert.equal(await line(1), await token(page, "--danger"));
    // A service from before it said so: nothing is drawn, and what cannot be read is said.
    await tell(null, { state: "ok", lastGoodAt: at("5:30") }); await part.getByText("磁盘").waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await part.getByRole("listitem").count(), 1);
    await tell(null, null); await part.waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "resource:health", { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } });
    await part.getByText("磁盘和备份没读到").waitFor({ timeout: 3_000 }); assert.equal(await ink(part.getByText("磁盘和备份没读到")), await token(page, "--text-secondary"));
    await tell({ freeBytes: 9 * gib, minimumBytes: 10 * gib }, { state: "ok", lastGoodAt: at("5:30", -20) });
    await part.getByText("21 天没有好的备份了").waitFor({ timeout: 3_000 });
    for (const width of [760, 800, 900, 960, 1100]) {
      await page.setViewportSize({ width, height: 700 });
      assert.deepEqual(await part.locator("b").evaluateAll((all: Element[]) => all.map(one => one.scrollWidth <= one.clientWidth)), [true, true], `all of it can be read in a window of ${width}`);
    }
  });

  await t.test("a name opens that one beside the list: what it is there for, what it was seen to do, what it was at today", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...aDay() });
    await toTeam(page);
    const name = row(page, "开发甲").getByRole("button", { name: /开发甲/ }), one = page.getByRole("region", { name: "开发甲这个人" }), part = (what: string) => one.getByRole("region", { name: what }), lines = async (of: any) => (await of.getByRole("listitem").allInnerTexts()).map((text: string) => text.replace(/\s+/g, " ").trim());
    await name.click(); await one.waitFor({ timeout: 5_000 });
    assert.equal(await name.getAttribute("aria-expanded"), "true");
    const list = page.getByRole("region", { name: "谁在做什么" });
    assert.ok((await box(one)).left >= (await box(list)).right, "beside the list, not over it");
    assert.match((await one.locator("header").innerText()).replace(/\s+/g, " "), /开发甲 ChatGPT，入队 9 天 跟它聊/);
    assert.match(await part("管什么").innerText(), /自己跑过再交。[\s\S]*不碰生产数据。/);
    // Tried with another engine, or not to be tried just then: neither is among what it can do.
    assert.deepEqual(await lines(part("会什么")), ["读写代码 12-23 试过，会", "跑命令 昨天试过，会", "打开页面 职责没有配浏览器 昨天试过，不会"]);
    // As many as in its line; the last it was at is first.
    const work = page.getByRole("region", { name: "开发甲今天的活" });
    assert.match(await work.getByRole("heading").innerText(), /3 件$/);
    assert.deepEqual(await lines(work), ["设置页加搜索 在做", "登录页修复 等独立体验 2 小时", "成员计数修复 真用过"]);
    assert.equal(await page.getByRole("region", { name: "靠什么在跑" }).count(), 0);
    // What should be changed about it is told to the one who gives out the work, with whom it is about.
    const say = one.getByRole("textbox", { name: "想让开发甲改什么" });
    assert.equal(await one.getByRole("button", { name: "发送" }).isDisabled(), true);
    await say.fill("交之前自己跑一遍"); await one.getByText("发给统筹").waitFor({ timeout: 3_000 });
    // Refused: the words stay, and it is said why.
    await page.evaluate(() => { (window as any).fails = { "chat.send": { code: "FORBIDDEN", message: "没有发话的权限。" } }; });
    await say.press("Enter"); await one.getByRole("alert").getByText("没有发话的权限。").waitFor({ timeout: 3_000 });
    assert.equal(await ink(one.getByRole("alert")), await token(page, "--text"));
    assert.equal(await say.inputValue(), "交之前自己跑一遍");
    await page.evaluate(() => { (window as any).fails = null; });
    // Written down here is not yet with the service: it is said to be on its way, also when the page was left meanwhile, and not to be said twice.
    const nowhere = async () => assert.equal(await page.getByText("放进跟统筹的对话里了").count(), 0);
    await say.press("Enter"); await one.getByText("正在发：").waitFor({ timeout: 3_000 }); await nowhere();
    await one.getByRole("button", { name: "关上" }).click(); await name.click(); await one.getByText("交之前自己跑一遍").waitFor({ timeout: 3_000 }); await nowhere();
    await say.fill("再说一句"); assert.equal(await one.getByRole("button", { name: "发送" }).isDisabled(), true); await say.press("Enter");
    // The service turned it down: the words are back, before what was written meanwhile, and it does not stay in that chat as well.
    await page.evaluate(() => { (window as any).standing = { state: "refused", error: { code: "SESSION_CLOSED", message: "closed" } }; });
    await one.getByRole("alert").getByText("没发出去：它的对话已经关闭，不能再收消息。").waitFor({ timeout: 6_000 }); await nowhere();
    assert.equal(await say.inputValue(), "交之前自己跑一遍\n再说一句"); assert.equal((await sent("operation.dismiss")).length, 1);
    // Sent, and the service cannot be asked whether it has it: only in that chat can it be said again or changed, so the way there is beside it.
    await page.evaluate(() => { (window as any).standing = { state: "pending", unconfirmed: true }; });
    await say.fill("交之前自己跑一遍"); await say.press("Enter"); await one.getByText("还没确认收到：").waitFor({ timeout: 6_000 }); await nowhere();
    await one.getByRole("button", { name: "去看" }).click(); await page.getByRole("heading", { name: "统筹", level: 1 }).waitFor({ timeout: 5_000 });
    await page.evaluate(() => { (window as any).standing = { state: "applied" }; });
    await toTeam(page); if (!await one.count()) await name.click();
    await one.getByText("放进跟统筹的对话里了").waitFor({ timeout: 6_000 });
    await page.evaluate(() => { (window as any).standing = { state: "applied" }; });
    const before = (await sent("chat.send")).length; await say.fill("交之前自己跑一遍"); await say.press("Enter"); await one.getByText("放进跟统筹的对话里了").waitFor({ timeout: 6_000 });
    assert.equal(await say.inputValue(), ""); assert.equal(await one.getByRole("alert").count(), 0); assert.equal((await sent("chat.send")).length, before + 1);
    assert.equal(await ink(one.getByText("放进跟统筹的对话里了")), await token(page, "--text"));
    const { target, content, whenBusy } = (await sent("chat.send")).at(-1);
    assert.deepEqual([target, content, whenBusy], [{ sessionKey: `owned:${uuid(200)}` }, "关于“开发甲”：交之前自己跑一遍", "interject"]);
    // Another name: that one instead, and nothing of the first is carried over. The keyboard closes it and is back at the name.
    const other = row(page, "复盘").getByRole("button", { name: /复盘/ });
    await other.click(); await page.getByRole("region", { name: "复盘这个人" }).waitFor({ timeout: 3_000 });
    assert.equal(await one.count(), 0); assert.equal(await page.getByText("放进跟统筹的对话里了").count(), 0); assert.equal(await page.getByRole("region", { name: "复盘今天的活" }).count(), 0, "it was at nothing: nothing is drawn");
    await page.getByRole("button", { name: "关上" }).focus(); await page.keyboard.press("Escape");
    await page.getByRole("region", { name: "复盘这个人" }).waitFor({ state: "detached", timeout: 3_000 });
    assert.equal(await other.evaluate((element: Element) => element === document.activeElement), true);
    await page.getByRole("region", { name: "靠什么在跑" }).waitFor({ timeout: 3_000 });
    // From a Task one comes back to the one that was open; its chat is a press away.
    await name.click(); await work.getByRole("button", { name: /登录页修复/ }).click();
    await page.getByRole("button", { name: "回到团队" }).click(); await one.waitFor({ timeout: 5_000 });
    await one.getByRole("button", { name: "跟它聊" }).click();
    await page.getByRole("heading", { name: "开发甲", level: 1 }).waitFor({ timeout: 5_000 });
  });

  await t.test("the last seven days of one: really used and handed over apart, with its Session of before; who looked last; nothing where the service does not say whose it was", async t => {
    const scene = aDay(), id = uuid(107), team = (scene.resources["resource:team"] as any).data, map = scene.resources["resource:goalMap"] as any;
    team.members = team.members.map((each: any) => each.id === id ? { ...each, roleId: uuid(307) } : each);
    const seat = read({ detail: { seat: { createdAt: at("9:00", -20), current: { seq: 2, startedAt: at("13:20") } }, segments: [{ seq: 2, sessionKey: `owned:${uuid(207)}`, from: at("13:20"), to: null }, { seq: 1, sessionKey: `owned:${uuid(290)}`, from: at("9:00", -20), to: at("13:20") }], olderSeq: null }, held: [], unconfirmed: [] });
    const one = (n: number, place: string, since: string, more: object = {}) => ({ ...map.data.tasks[0], id: uuid(n), title: `活 ${n}`, place, since, workSessionId: uuid(290), checkedBy: null, ...more });
    const tasks = [one(451, "used", at("10:00", -5)), one(452, "used", at("11:00", -5)), one(453, "handed_over", at("12:00", -5)), one(454, "used", at("9:30"), { workSessionId: uuid(207), checkedBy: { id: "person", name: "负责人", at: at("9:20") } }), one(455, "used", at("10:00", -6)),
      one(456, "rework", at("10:00", -9), { checkedBy: { id: uuid(101), name: "复盘", at: at("9:40") } }), one(457, "used", at("10:00"), { workSessionId: uuid(205) }), one(458, "doing", at("9:40"), { again: "broke" })];
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, decisions: scene.decisions, resources: { ...scene.resources, [`resource:seat:${id}`]: seat, "resource:goalMap": { ...map, data: { ...map.data, tasks } } } });
    await toTeam(page); await row(page, "独立体验").getByRole("button", { name: /独立体验/ }).click();
    const who = page.getByRole("region", { name: "独立体验这个人" }), week = page.getByRole("region", { name: "这周" });
    await week.waitFor({ timeout: 5_000 });
    assert.match((await week.innerText()).replace(/\s+/g, " "), /^这周真用过 3 件 交了 1 件，1 件在返工 真用过 交了 3 五 六 日 一 二 三 1 四$/, "a Run that broke off was sent back by nobody");
    assert.deepEqual(await week.getByRole("listitem").evaluateAll((all: Element[]) => all.map(each => each.getAttribute("aria-label"))), ["五 2 1", "六 0 0", "日 0 0", "一 0 0", "二 0 0", "三 0 0", "四 1 0"].map(text => { const [name, used, handed] = text.split(" "); return `周${name}，真用过 ${used} 件，交了 ${handed} 件`; }));
    // As high as there are many, and what was only handed over is not full green.
    const bars = await week.getByRole("listitem").evaluateAll((all: Element[]) => all.map(each => [...each.querySelectorAll("[aria-hidden] > span")].map(bar => [bar.className, bar.getBoundingClientRect().height])));
    assert.deepEqual(bars.map((day: unknown[]) => day.length), [2, 0, 0, 0, 0, 0, 1]);
    assert.deepEqual([bars[0]![0]![0], bars[0]![1]![1] / bars[6]![0]![1]], ["goal-stripes", 2]);
    assert.match((await who.getByText("最近谁验它").locator("..").innerText()).replace(/\s+/g, " "), /复盘$/);
    // The person looked last: that is 你. One without a name is not written by a number.
    const looked = (by: object) => push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: [one(451, "used", at("10:00"), { checkedBy: by })] } });
    await push(page, "resource:me", read({ mayRelease: true, mayMessage: true, actorId: "person", identityKind: "human" }));
    await looked({ id: "person", name: "负责人", at: at("9:20") }); await who.getByText("你", { exact: true }).waitFor({ timeout: 3_000 });
    await looked({ id: "agent-7", name: null, at: at("9:20") }); await who.getByText("最近谁验它").waitFor({ state: "detached", timeout: 3_000 });
    // Not read again: how old it is stands beside each of what is drawn from it.
    await push(page, "resource:goalMap", { ...map, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" }, data: { ...map.data, tasks } });
    await week.getByText(/^截至/).waitFor({ timeout: 3_000 }); assert.equal(await who.getByText(/^截至/).count(), 1); assert.equal(await page.getByRole("region", { name: "独立体验今天的活" }).getByText(/^截至/).count(), 1);
    // The seat's Sessions are older still: then that is how old it is.
    await push(page, `resource:seat:${id}`, { ...seat, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" }, readAt: at("9:01") });
    await week.getByText(/^截至 0?9:01/).waitFor({ timeout: 3_000 }); await push(page, `resource:seat:${id}`, seat);
    // Its seat had more Sessions than were read: fewer than there were are not said to be all.
    await push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks } }); await push(page, `resource:seat:${id}`, read({ ...(seat as any).data, detail: { ...(seat as any).data.detail, olderSeq: 1 } }));
    await week.waitFor({ state: "detached", timeout: 3_000 }); await push(page, `resource:seat:${id}`, seat); await week.waitFor({ timeout: 3_000 });
    // From a service that does not say whose work a Task is: not that it did nothing.
    await push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: tasks.map(({ workSessionId: _, checkedBy: __, ...rest }: any) => rest) } });
    await week.waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "resource:goalMap", { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } });
    await week.getByText("没读到").waitFor({ timeout: 3_000 });
  });

  await t.test("one agent in a window of 900 takes the place of the list; what was not read is not said to be nothing", async t => {
    const scene = aDay(), failed = { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } }, gone = { ...failed, error: { code: "HTTP_404", message: "" } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, resources: { ...scene.resources, [`resource:role:${uuid(105)}`]: failed, [`resource:roleTrials:${uuid(105)}`]: failed }, decisions: scene.decisions });
    await page.setViewportSize({ width: 900, height: 800 }); await toTeam(page);
    await row(page, "开发甲").getByRole("button", { name: /开发甲/ }).click();
    const one = page.getByRole("region", { name: "开发甲这个人" }), can = one.getByRole("region", { name: "会什么" });
    await one.waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("region", { name: "谁在做什么" }).count(), 0);
    assert.deepEqual([await one.getByRole("region", { name: "管什么" }).getByText("没读到").count(), await can.getByText("没读到").count()], [1, 1]);
    // A service that has no trials to tell of is not one that failed.
    await push(page, `resource:roleTrials:${uuid(105)}`, gone); await can.waitFor({ state: "detached", timeout: 3_000 });
    assert.equal(await one.getByRole("region", { name: "开发甲今天的活" }).getByRole("listitem").count(), 3);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll("section")].some(each => each.scrollWidth > each.clientWidth + 1)), false);
    // The list is gone from under the press: the keyboard is in what came instead, and goes back when that is closed.
    assert.equal(await one.getByRole("button", { name: "关上" }).evaluate((element: Element) => element === document.activeElement), true);
    await one.getByRole("button", { name: "关上" }).click();
    await row(page, "开发甲").waitFor({ timeout: 3_000 });
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.opens), uuid(105));
    // Who stands still is said on its own page too.
    await row(page, "开发乙").getByRole("button", { name: /开发乙/ }).click();
    await page.getByRole("region", { name: "开发乙这个人" }).getByRole("list", { name: "停住的" }).getByText("开发乙停住了：连不上模型").waitFor({ timeout: 3_000 });
    // Of the Task it stands still in, too: nobody sent that one back.
    assert.match(await page.getByRole("region", { name: "开发乙今天的活" }).innerText(), /导出改版\s+停住了：连不上模型/);
    // Once it goes on: 返工 is what somebody sent back.
    const map = scene.resources["resource:goalMap"] as any, stands = (more: object) => push(page, "resource:goalMap", { ...map, data: { ...map.data, tasks: [...map.data.tasks, { ...map.data.tasks[0], id: uuid(408), title: "导出改版", ...more }] } });
    await push(page, `resource:recovery:${uuid(206)}`, read({ gate: { phase: "open" }, hold: null })); await stands({ place: "doing", again: "broke" });
    const redo = page.getByRole("region", { name: "开发乙今天的活" }); await redo.getByText("没做成，等重做").waitFor({ timeout: 3_000 }); await stands({ place: "rework" }); await redo.getByText("返工", { exact: true }).waitFor({ timeout: 3_000 });
    // Wide again: both are there.
    await page.setViewportSize({ width: 1440, height: 900 }); await page.getByRole("region", { name: "谁在做什么" }).waitFor({ timeout: 3_000 });
    assert.equal(await page.getByRole("region", { name: "开发乙这个人" }).count(), 1);
  });

  await t.test("words said from one's page before the app was closed: there when the service has them; told, not sent again, when nobody can say", async t => {
    const scene = aDay(), sentAs = (n: number, how: string) => [`about-sent:${uuid(n)}`, JSON.stringify({ operationId: uuid(700 + n), said: [`说给 ${n} 的`, how] })] as const;
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, drafts: Object.fromEntries([sentAs(105, "handed"), sentAs(106, "going")]),
      standings: { [uuid(805)]: { state: "applied" }, [uuid(806)]: { state: "applied" } } });
    await toTeam(page); await row(page, "开发甲").getByRole("button", { name: /开发甲/ }).click();
    await page.getByRole("region", { name: "开发甲这个人" }).getByText("放进跟统筹的对话里了").waitFor({ timeout: 5_000 });
    // The client never answered that it had these: that nothing is left of them does not say that they got there.
    await row(page, "开发乙").getByRole("button", { name: /开发乙/ }).click();
    const one = page.getByRole("region", { name: "开发乙这个人" });
    await page.getByText(/跟统筹说的一句话，不知道发出去没有/).first().waitFor({ timeout: 5_000 }); assert.equal(await one.getByText("放进跟统筹的对话里了").count(), 0);
    assert.equal(await one.getByRole("textbox", { name: "想让开发乙改什么" }).inputValue(), ""); assert.equal((await sent("chat.send")).length, 0);
  });

  await t.test("nobody has read anything yet: the page says so instead of an empty list", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, resources: { "resource:team": read({ members: [{ ...member("开发甲", 1), sessionId, chat: { sessionKey } }] }), "resource:teamDay": { data: null, readAt: null, freshness: "checking", error: null }, "resource:health": { data: null, readAt: null, freshness: "checking", error: null } } });
    await toTeam(page);
    assert.equal(await row(page, "开发甲").count(), 1); assert.equal(await page.getByText("磁盘和备份没读到").count(), 0, "it is still being read");
    assert.equal(await page.getByText("正在读今天各段").count(), 1);
    assert.equal(await page.getByRole("list", { name: "停住的" }).count(), 0);
  });
});
