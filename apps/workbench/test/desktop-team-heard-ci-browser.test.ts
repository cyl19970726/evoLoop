// 团队 · 协作 · 谁收到什么 (canvas board 83) looked at in a real browser: how much was said by whom today, how far up it went, and the latest of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, read, chatOf, open, pages, push } from "./desktop-pages-harness";
import { at, itsTalk } from "./desktop-team-day";

const levels = (page: any) => page.getByRole("region", { name: "今天的消息停在哪一层" }), recent = (page: any) => page.getByRole("region", { name: "最近的" });
const lines = (page: any) => levels(page).getByRole("row").evaluateAll((all: Element[]) => all.map(row => [...row.querySelectorAll("th, td")].map(one => (one as HTMLElement).innerText.trim()).join("|")));
const said = (page: any) => recent(page).getByRole("listitem").evaluateAll((all: Element[]) => all.map(one => {
  // Without the letter that stands for a face, which is not read out.
  const hidden = [...one.querySelectorAll<HTMLElement>("[aria-hidden=true]")]; for (const each of hidden) each.hidden = true; const words = (one as HTMLElement).innerText.replace(/\s+/g, " ").trim(); for (const each of hidden) each.hidden = false; return words;
}));
const toHeard = async (page: any) => {
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click();
  await page.getByRole("button", { name: "协作", exact: true }).click();
  await page.getByRole("navigation", { name: "看协作的什么" }).getByRole("button", { name: "谁收到什么" }).click();
};
const failed = { data: null, readAt: null, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } }, waiting = { data: null, readAt: null, freshness: "checking", error: null };

test("the desktop pages: who of the team was told what", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), now = at("14:42");

  await t.test("a line for each squad: what stayed in it, went to another, to the lead, to the person; and the latest, with its words", async t => {
    const scene = itsTalk(), decisions = scene.resources["resource:decisions"] as { data: { items: object[] } };
    const withCode = { ...decisions, data: { ...decisions.data, items: decisions.data.items.map(item => ({ ...item, title: "`退款`几天到账" })) } };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, "resource:decisions": withCode } }); await page.setViewportSize({ width: 1440, height: 900 });
    await toHeard(page); await levels(page).waitFor({ timeout: 5_000 });
    assert.deepEqual(await lines(page), ["|组里自己说的|发给组外的|报给统筹的|到你的", "接待组|31|0|12|1", "开发组|18|1|4|1", "复盘||0|2|0", "没算进来的|2 条，发的或收的不在团队里"], "what the lead says goes down, and what the service sends by itself nobody said");
    assert.deepEqual(await said(page), ["14:12 A 群助手 统筹 客人要便宜 15%，价目表没有这一档", "13:50 B 群助手 你 退款几天到账 在今天等你", "13:40 B 群助手 A 群助手 客人要便宜一点，价目表里没有这一档", "13:30 统筹 开发甲 先清旧的测试库，再接着做",
      "13:22 独立体验 开发甲 付完款找不到订单在哪，键盘弹出来的时候按钮被挡住了，往下滚也滚不到，要先收起键盘才看得见", "12:50 开发甲 统筹 测试库起不来，磁盘满了", "12:10 开发甲 你 导出要不要带备注 你答过了", "09:21 A 群助手 B 群助手 早上说的一句"]);
    assert.equal(await recent(page).getByText("退款几天到账", { exact: true }).getAttribute("title"), "退款几天到账");
    const wide = (row: number, cell: number) => levels(page).getByRole("row").nth(row).locator("td").nth(cell).locator("[aria-hidden=true]").evaluate((one: Element) => one.getBoundingClientRect().width);
    assert.ok(Math.abs(await wide(2, 0) / await wide(1, 0) - 18 / 31) < 0.03, "a bar is as long as its number, against the others of its colour");
    assert.ok(await wide(2, 1) < await wide(1, 0) / 10, "the one that went to another squad does not look like the 31 beside it"); assert.ok(await wide(1, 3) < 20);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    for (const width of [1000, 700]) { await page.setViewportSize({ width, height: 800 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); for (const part of [levels(page), recent(page)]) assert.equal(await part.evaluate((one: Element) => one.scrollWidth > one.clientWidth + 1), false, `${width}`); }
    const you = await levels(page).getByRole("columnheader", { name: "到你的" }).boundingBox(); assert.ok(you.x + you.width <= 700, "what came to the person is in sight in a narrow window too");
  });

  await t.test("a name opens that agent beside it; what waits for the person leads to 今天, and the page is still there when one comes back", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsTalk() }); await toHeard(page);
    const name = recent(page).getByRole("button", { name: "独立体验" }); await name.click();
    const beside = page.getByRole("complementary").getByRole("heading", { name: "独立体验" }); await beside.waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape"); await beside.waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await name.evaluate((one: Element) => one === document.activeElement), true);
    await page.getByRole("navigation", { name: "看协作的什么" }).getByRole("button", { name: "卡在哪" }).click(); await levels(page).waitFor({ state: "detached", timeout: 3_000 });
    await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "成员" }).click(); await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "协作" }).click();
    await page.getByRole("button", { name: "谁收到什么" }).click(); await recent(page).getByRole("button", { name: "在今天等你" }).click(); await page.getByRole("heading", { name: "退款几天到账" }).or(page.getByText("退款几天到账")).first().waitFor({ timeout: 5_000 });
    assert.equal(await levels(page).count(), 0);
  });

  await t.test("three who sign alike, all of one squad: every number is as if each signed for itself, and the latest says one of that squad, whom nobody can open", async t => {
    const scene = itsTalk(), day = scene.resources["resource:teamDay"] as { data: { said: Array<{ from: string }> } }, file = scene.resources["resource:teamFile"] as { data: { members: Array<{ actorId: string }>; squads: Array<{ name: string; title: string }> } }, three = ["as-2", "as-3", "as-4"], alike = (id: string) => three.includes(id) ? "as-group" : id;
    const filed = (title: string, inside = three) => ({ ...file, data: { ...file.data, members: file.data.members.map(one => ({ ...one, actorId: alike(one.actorId) })), squads: file.data.squads.map(one => one.name !== "reception" ? one : { ...one, title, lead: null, up: null, members: ["A 群助手", "B 群助手", "C 群助手"].slice(0, inside.length) }) } });
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, "resource:teamFile": filed("接待组"), "resource:teamDay": { ...day, data: { ...day.data, said: day.data.said.map(one => ({ ...one, from: alike(one.from) })) } } } }); await page.setViewportSize({ width: 1440, height: 900 });
    await toHeard(page); await levels(page).waitFor({ timeout: 5_000 });
    assert.deepEqual(await lines(page), ["|组里自己说的|发给组外的|报给统筹的|到你的", "接待组|31|0|12|1", "开发组|18|1|4|1", "复盘||0|2|0", "没算进来的|2 条，发的或收的不在团队里"]);
    assert.deepEqual((await said(page)).filter(one => one.includes("里的一个")), ["14:12 接待组里的一个 统筹 客人要便宜 15%，价目表没有这一档", "13:40 接待组里的一个 A 群助手 客人要便宜一点，价目表里没有这一档", "09:21 接待组里的一个 B 群助手 早上说的一句"]); assert.ok((await said(page))[1]!.startsWith("13:50 B 群助手 你"), "the Session that asked tells which of them it was");
    const first = recent(page).getByRole("listitem").first(), named = first.getByText("接待组里的一个"); assert.equal(await first.getByRole("button", { name: "接待组里的一个" }).count(), 0); assert.equal(await named.evaluate((one: Element) => one.getClientRects().length === 1 && (one as HTMLElement).offsetHeight < 24), true, "on one line");
    // A squad of a long name: all of it is there, in a narrow window too.
    await push(page, "resource:teamFile", filed("接待和售后和退款组")); const long = first.getByText("接待和售后和退款组里的一个"); await long.waitFor({ timeout: 3_000 });
    for (const width of [1440, 1000, 700]) { await page.setViewportSize({ width, height: 900 }); assert.equal(await long.evaluate((one: Element) => one.scrollWidth <= one.clientWidth + 1 && getComputedStyle(one).textOverflow !== "ellipsis"), true, `${width}`); assert.equal(await recent(page).evaluate((one: Element) => one.scrollWidth > one.clientWidth + 1), false, `${width}`); }
    // 组织 counts them the same way.
    await push(page, "resource:teamFile", filed("接待组")); await page.setViewportSize({ width: 1440, height: 900 }); await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "成员" }).click(); await page.getByRole("navigation", { name: "看成员的什么" }).getByRole("button", { name: "组织" }).click();
    await page.getByRole("region", { name: "接待组" }).getByText("今天报统筹 12 条").waitFor({ timeout: 5_000 });
    // One of the three is in no squad: whose words they were is not told, and that is said.
    await push(page, "resource:teamFile", filed("接待组", three.slice(0, 2))); await page.getByRole("region", { name: "接待组" }).getByText("今天报统筹").waitFor({ state: "detached", timeout: 3_000 });
    await page.getByRole("navigation", { name: "看哪一面" }).getByRole("button", { name: "协作" }).click(); await levels(page).waitFor({ timeout: 5_000 }); assert.equal((await lines(page)).at(-1), "没算进来的|2 条，发的或收的不在团队里；43 条，几个人共用一个身份，分不出是谁"); assert.equal(await page.getByText("里的一个").count(), 0);
  });

  await t.test("with no squads written, a line for each that said something", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...itsTalk({ squads: false }) }); await toHeard(page); await levels(page).waitFor({ timeout: 5_000 });
    assert.deepEqual(await lines(page), ["|跟别人说的|报给统筹的|到你的", "复盘|0|2|0", "A 群助手|22|12|0", "B 群助手|1|0|1", "C 群助手|8|0|0", "开发甲|17|4|1", "开发乙|1|0|0", "独立体验|1|0|0", "没算进来的|2 条，发的或收的不在团队里"]);
  });

  await t.test("no team file: that is why nobody can be told, and all there is to say; they are not said to be of no team. With the file it is counted, and one that was not read is not taken for none", async t => {
    const scene = itsTalk(), file = scene.resources["resource:teamFile"], none = (page: any) => page.getByText("这个项目还没有队伍文件，认不出话是谁说的。装了就能看。", { exact: true });
    // Questions came in as well, and by their Sessions some could be told of: a table of them alone would say that nobody told the lead anything.
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, "resource:teamFile": read({ sender: null, members: [], squads: [], lines: null, leadersHear: null }) } });
    await toHeard(page); await none(page).waitFor({ timeout: 5_000 }); assert.equal(await levels(page).count() + await recent(page).count() + await page.getByText("不在团队里").count() + await page.getByText(/\d 条/).count() + await page.getByText("还没有谁").count(), 0);
    await push(page, "resource:teamFile", file); await levels(page).waitFor({ timeout: 3_000 }); assert.equal(await none(page).count(), 0);
    await push(page, "resource:teamFile", failed); await page.getByText("没读到", { exact: true }).waitFor({ timeout: 3_000 }); assert.equal(await none(page).count(), 0);
  });

  await t.test("a file, and all of today from identities it does not name: how many and why, and not that nobody said anything", async t => {
    const scene = itsTalk({ squads: false }), day = scene.resources["resource:teamDay"] as { data: { said: object[] } }, strangers = day.data.said.slice(0, 3).map(one => ({ ...one, from: "as-nobody-here" }));
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, decisions: [], resources: { ...scene.resources, "resource:teamDay": { ...day, data: { ...day.data, said: strangers } }, "resource:decisions": read({ observedAt: at("14:41"), items: [], recentlyAnswered: [], recentlyExpired: [] }) } });
    await toHeard(page); await page.getByText("今天没算进来的：3 条，发的或收的不在团队里", { exact: true }).waitFor({ timeout: 5_000 }); assert.equal(await levels(page).count() + await recent(page).count() + await page.getByText("还没有谁").count() + await page.getByText("队伍文件").count(), 0);
  });

  await t.test("what was not read is said to be so, and is no zero", async t => {
    const scene = itsTalk(), day = scene.resources["resource:teamDay"] as { data: { said: Array<{ id: string }> } }, words = (n: number) => `resource:messageWords:${day.data.said.at(n)!.id}`;
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, resources: { ...scene.resources, [words(-1)]: waiting, [words(-2)]: failed } }); await toHeard(page); await levels(page).waitFor({ timeout: 5_000 });
    assert.deepEqual((await said(page)).slice(0, 3), ["14:12 A 群助手 统筹 正在读", "13:50 B 群助手 你 退款几天到账 在今天等你", "13:40 B 群助手 A 群助手 说了什么没读到"]);
    await push(page, "resource:decisions", failed); await page.getByText("到你的有哪些没读到").waitFor({ timeout: 3_000 });
    assert.equal((await lines(page))[0], "|组里自己说的|发给组外的|报给统筹的");
    await push(page, "resource:teamDay", { ...day, data: { ...day.data, whole: false } }); await page.getByRole("status", { name: "今天的还没读全" }).waitFor({ timeout: 3_000 });
    // From before the messages were kept: it is being read again, and nothing is said of it until then.
    const { said: _, ...old } = day.data; await push(page, "resource:teamDay", { ...day, data: old }); await levels(page).waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await page.getByText("还没有谁").count(), 0);
    await push(page, "resource:teamDay", day); await levels(page).waitFor({ timeout: 3_000 });
    await push(page, "resource:teamFile", failed); await page.getByText("没读到", { exact: true }).waitFor({ timeout: 3_000 }); assert.equal(await levels(page).count(), 0, "with nobody known by what they sign with, every number would be wrong");
    // What the other is made of is another thing: from one that was not read one can still go there, and back.
    await page.getByRole("navigation", { name: "看协作的什么" }).getByRole("button", { name: "卡在哪" }).click(); await page.getByRole("button", { name: "卡在哪" }).and(page.locator("[aria-current=page]")).waitFor({ timeout: 3_000 });
    await page.getByRole("navigation", { name: "看协作的什么" }).getByRole("button", { name: "谁收到什么" }).click(); await page.getByText("没读到", { exact: true }).waitFor({ timeout: 3_000 });
  });

  await t.test("only the lead spoke: no table of nobody, and what it said is among the latest; what went straight in has its words in the chat it went to", async t => {
    const scene = itsTalk({ squads: false }), day = scene.resources["resource:teamDay"] as { data: { said: Array<{ id: string; from: string }> } }, lead = day.data.said.filter(one => one.from === "as-0"), only = lead.map((one, n) => n === lead.length - 1 ? { ...one, inserted: true } : one);
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, decisions: [], resources: { ...scene.resources, "resource:teamDay": { ...day, data: { ...day.data, said: only } }, "resource:decisions": failed } }); await toHeard(page); await recent(page).waitFor({ timeout: 5_000 });
    assert.equal(await levels(page).count() + await page.getByText("没算进来").count() + await page.getByText("还没有谁").count(), 0); await page.getByText("到你的有哪些没读到").waitFor({ timeout: 3_000 });
    assert.deepEqual((await said(page)).slice(0, 2), ["13:30 统筹 开发甲 插进它正在做的，原话在对话里", "09:04 统筹 A 群助手 早上说的一句"]);
    await recent(page).getByRole("button", { name: "插进它正在做的，原话在对话里" }).click(); await page.getByRole("heading", { name: "开发甲", level: 1 }).waitFor({ timeout: 5_000 });
  });

  await t.test("the day turned while it stood open: today's is asked for, and yesterday's is not shown for it", async t => {
    const scene = itsTalk(), day = scene.resources["resource:teamDay"] as { data: object }, { page, sent } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene }); await toHeard(page); await levels(page).waitFor({ timeout: 5_000 });
    const asked = async () => (await sent("resource.refresh")).filter((one: { ref: { name: string } }) => one.ref.name === "teamDay").length, before = await asked();
    await push(page, "resource:teamDay", { ...day, data: { ...day.data, day: "2025-12-31" } }); await page.getByText("正在读", { exact: true }).waitFor({ timeout: 3_000 }); assert.equal(await levels(page).count(), 0); assert.ok(await asked() > before, "nobody else asks for it: nothing need have happened since midnight");
    await push(page, "resource:teamDay", day); await levels(page).waitFor({ timeout: 3_000 });
  });

  await t.test("nothing said yet: that, and no empty table; not while the day is not read to its end", async t => {
    const scene = itsTalk(), day = scene.resources["resource:teamDay"] as { data: object }, none = { ...day, data: { ...day.data, said: [] } }, resources = { ...scene.resources, "resource:teamDay": none, "resource:decisions": read({ observedAt: at("14:41"), items: [], recentlyAnswered: [], recentlyExpired: [] }) };
    const { page } = await open(t, dist, { chat: chatOf([], []), clock: now, ...scene, decisions: [], resources }); await toHeard(page);
    await page.getByText("今天还没有谁跟谁说过话。").waitFor({ timeout: 5_000 }); assert.equal(await levels(page).count() + await recent(page).count(), 0);
    await push(page, "resource:teamDay", { ...none, data: { ...none.data, whole: false } }); await page.getByText("今天还没有谁").waitFor({ state: "detached", timeout: 3_000 });
  });
});
