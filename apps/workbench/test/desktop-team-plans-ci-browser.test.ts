// 靠什么在跑, at the end of 团队 (canvas board 84): how much of each plan was used today, by whom the most, and who answers now. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, read, chatOf, open, pages, push, toToday } from "./desktop-pages-harness";
import { aDay, at } from "./desktop-team-day";
import { itsPlans, plan } from "./desktop-team-plans";

const toTeam = async (page: any) => { await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "团队" }).click(); await page.getByRole("heading", { name: "团队", level: 1 }).waitFor({ timeout: 5_000 }); };
const box = (of: any) => of.evaluate((element: Element) => { const { left, right, top, bottom, width } = element.getBoundingClientRect(); return { left, right, top, bottom, width }; });
const token = (page: any, name: string) => page.evaluate((name: string) => { const probe = document.createElement("i"); probe.style.backgroundColor = `var(${name})`; document.body.append(probe); const seen = getComputedStyle(probe).backgroundColor; probe.remove(); return seen; }, name);
const said = async (of: any) => (await of.innerText()).replace(/\s+/g, " ").trim();
const failed = (data: unknown, readAt: string | null) => ({ data, readAt, freshness: "failed", error: { code: "UNREACHABLE", message: "连不上" } });

test("the desktop pages: the plans the team runs on", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), now = at("14:42"), scene = (plans: unknown, more: object = {}) => { const day = aDay(); return { chat: chatOf([], []), clock: now, ...day, resources: { ...day.resources, "resource:subscriptions": { ...read(plans), readAt: at("14:41") }, ...more } }; };
  const part = (page: any) => page.getByRole("region", { name: "靠什么在跑" }), rows = (page: any) => part(page).getByRole("list", { name: "几家用了多少" }), row = (page: any, name: string) => rows(page).getByRole("listitem", { name, exact: true });
  const put = (page: any, plans: unknown) => push(page, "resource:subscriptions", { ...read(plans), readAt: at("14:41") });

  await t.test("a line for each, above the disk and the backup: its bar by the one used the most, a piece for each of the two who used it the most", async t => {
    const { page } = await open(t, dist, scene(itsPlans())); await toTeam(page); await rows(page).waitFor({ timeout: 5_000 });
    assert.deepEqual((await rows(page).getByRole("listitem").allInnerTexts()).map((text: string) => text.replace(/\s+/g, " ").trim()),
      ["ChatGPT 640 万 Token 开发甲、开发乙 用得多 在用", "Claude 210 万 Token 统筹、独立体验 用得多 在用", "Kimi 380 万 Token A 群助手、B 群助手 用得多 在用", "DeepSeek 90 万 Token 复盘 用得多 没额度，18:00 恢复"]);
    assert.match(await said(part(page)), /^靠什么在跑 今天 ChatGPT/);
    assert.ok((await box(rows(page))).bottom <= (await box(part(page).getByText("磁盘还剩"))).top);
    const pieces = (name: string) => row(page, name).locator("[aria-hidden] > span").evaluateAll((all: Element[]) => { const whole = all[0]!.parentElement!.getBoundingClientRect().width; return all.map(one => [Math.round(one.getBoundingClientRect().width / whole * 640), getComputedStyle(one).backgroundColor, getComputedStyle(one).opacity]); });
    const idle = await token(page, "--idle"), faces = await page.getByRole("region", { name: "谁在做什么" }).getByRole("listitem").evaluateAll((all: Element[]) => Object.fromEntries(all.map(one => [one.getAttribute("aria-label"), getComputedStyle(one.querySelector("[aria-hidden]")!).color])));
    // Names have no colour of their own: every face is the same, and the two pieces are told apart by two greys, whoever they are.
    const grey = await token(page, "--text-secondary"), muted = await token(page, "--text-muted");
    assert.deepEqual([...new Set(Object.values(faces))], [grey]);
    const two = async (name: string, a: number, b: number, rest: number) => assert.deepEqual(await pieces(name), [[a, grey, "1"], [b, muted, "1"], [rest, idle, "1"]], name);
    await two("ChatGPT", 360, 190, 90); await two("Claude", 120, 70, 20); await two("Kimi", 190, 130, 60);
    assert.deepEqual(await row(page, "ChatGPT").locator("[title*=别处]").evaluateAll((all: Element[]) => all.map(one => one.getAttribute("title"))), ["别处用掉的 90 万"]);
    await put(page, itsPlans([plan("claude", [[0, 120], [5, 70]], 20)])); await row(page, "Claude").getByText("统筹、开发甲").waitFor({ timeout: 3_000 });
    await two("Claude", 120, 70, 20);
    assert.equal(await row(page, "Kimi").locator("[title*=别处]").count(), 0, "all of it is the team's");
  });

  await t.test("how each stands: green while it answers, red when it does not, blue when another one does, grey when nobody asked", async t => {
    const kimi = (since: string | null, overADay = false) => ({ by: "kimi", since, overADay });
    const { page } = await open(t, dist, scene(itsPlans())); await toTeam(page); await rows(page).waitFor({ timeout: 5_000 });
    const stands = async (name: string) => { const last = row(page, name).locator("> span").last(), { ink, dot } = await last.evaluate((element: Element) => ({ ink: getComputedStyle(element).color, dot: getComputedStyle(element.firstElementChild!).backgroundColor })); return [await said(last), dot, ink, await last.getAttribute("title")]; };
    const [text, grey, red, green, blue, idle] = [await token(page, "--text"), await token(page, "--text-secondary"), await token(page, "--danger"), await token(page, "--role-green"), await token(page, "--running"), await token(page, "--idle")];
    assert.deepEqual(await stands("ChatGPT"), ["在用", green, text, null]); assert.deepEqual(await stands("DeepSeek"), ["没额度，18:00 恢复", red, red, null]);
    await put(page, itsPlans([plan("codex", [], 0, { state: "quiet" }), plan("claude", [[0, 120]], 20, { state: "spent", instead: kimi(at("9:00")), resumesAt: at("18:00") }), plan("deepseek", [], 0, { state: "no_answer" })]));
    await row(page, "ChatGPT").getByText("今天没用过").waitFor({ timeout: 3_000 });
    assert.deepEqual([await stands("ChatGPT"), await said(row(page, "ChatGPT")), await row(page, "ChatGPT").locator("[aria-hidden] > span").count()], [["今天没用过", idle, grey, null], "ChatGPT 今天没用过", 0], "nothing is not written as a number");
    assert.deepEqual(await stands("Claude"), ["没额度，Kimi 在替它答", red, red, "从 09:00 起，18:00 恢复"]); assert.deepEqual(await stands("DeepSeek"), ["没答成", red, red, null]);
    await put(page, itsPlans([plan("claude", [[0, 120]], 20, { state: "others_answer", instead: kimi(null, true) }), plan("deepseek", [[1, 75]], 15, { state: "spent" })]));
    await row(page, "Claude").getByText("Kimi 在替它答").waitFor({ timeout: 3_000 });
    assert.deepEqual([await stands("Claude"), await stands("DeepSeek")], [["Kimi 在替它答", blue, text, "一天以上"], ["没额度了", red, red, null]]);
  });

  await t.test("counted by two days: what goes by the other one is a line of its own; a book that begins within the day says from when", async t => {
    const { page } = await open(t, dist, scene(itsPlans([], { from: at("9:00"), apart: { day: "2026-01-01", timeZone: "UTC", providers: [{ id: "claude", name: "Claude", inputTokens: 800_000, outputTokens: 0 }] } }))); await toTeam(page); await rows(page).waitFor({ timeout: 5_000 });
    assert.equal(await said(row(page, "Claude（自己登录的）")), "Claude（自己登录的） 80 万 Token 从 08:00 算起"); assert.match(await said(row(page, "Claude")), /^Claude 210 万 Token/);
    assert.equal(await rows(page).getByRole("listitem").count(), 5); assert.match(await said(part(page)), /^靠什么在跑 09:00 起 ChatGPT/);
  });

  await t.test("a project without a zone: the service counts by the day of UTC and the page goes by the computer's clock; it is drawn, and says from when", async t => {
    const { page, sent } = await open(t, dist, { ...scene(itsPlans([], { timeZone: "UTC", answeredBy: [{ sessionId: uuid(205), wanted: "codex", by: "kimi", model: "m", at: at("14:30") }] }), { "resource:zone": read({ timeZone: null }) }), timezoneId: "Asia/Shanghai" });
    await toTeam(page); await rows(page).waitFor({ timeout: 5_000 }); assert.match(await said(part(page)), /^靠什么在跑 08:00 起 ChatGPT 640 万 Token/);
    await page.getByRole("region", { name: "谁在做什么" }).getByText("临时用 Kimi").waitFor({ timeout: 3_000 }); assert.equal((await sent("resource.refresh")).filter((item: any) => item.ref.name === "subscriptions").length, 1, "asked for on opening, and not again for a day that has not turned");
  });

  await t.test("each time the page is opened it is asked for again, though it was read before", async t => {
    const { page, sent } = await open(t, dist, scene(itsPlans())), asked = async () => (await sent("resource.refresh")).filter((item: any) => item.ref.name === "subscriptions").length;
    assert.equal(await asked(), 0);
    await toTeam(page); await rows(page).waitFor({ timeout: 5_000 }); assert.equal(await asked(), 1);
    await toToday(page); await rows(page).waitFor({ state: "detached", timeout: 3_000 }); await toTeam(page); await rows(page).waitFor({ timeout: 3_000 }); assert.equal(await asked(), 2);
  });

  await t.test("where nobody says, nothing is drawn of it and the disk and the backup are as before; what could not be read is said", async t => {
    const none = itsPlans([], { book: "none", providers: [] }), { page, sent } = await open(t, dist, scene(none)); await toTeam(page); await part(page).getByText("磁盘还剩").waitFor({ timeout: 5_000 });
    const lost = part(page).getByText("几家用了多少没读到");
    assert.equal(await rows(page).count() + await lost.count(), 0); assert.match(await said(part(page)), /^靠什么在跑 磁盘还剩/);
    await put(page, itsPlans([], { book: "unreadable", providers: [] })); await lost.waitFor({ timeout: 3_000 }); assert.equal(await part(page).getByRole("listitem").count(), 2);
    // Read before, and not now: what was read stands, and says when that was. Nothing is there to stand: that is said.
    await push(page, "resource:subscriptions", failed(itsPlans(), at("13:10"))); await rows(page).waitFor({ timeout: 3_000 }); await part(page).getByText("截至 13:10").waitFor({ timeout: 3_000 }); assert.equal(await lost.count(), 0);
    await push(page, "resource:subscriptions", failed(null, null)); await lost.waitFor({ timeout: 3_000 }); assert.equal(await rows(page).count(), 0);
    // Neither of the two: both are said, each by itself.
    await push(page, "resource:health", failed(null, null)); await part(page).getByText("磁盘和备份没读到").waitFor({ timeout: 3_000 }); assert.equal(await lost.count(), 1);
    // Only the plans are known.
    await push(page, "resource:health", read({ disk: null, backup: null })); await put(page, itsPlans()); await rows(page).waitFor({ timeout: 3_000 }); assert.equal(await part(page).getByRole("listitem").count(), 4);
    // Of the day before: none of it is today's, and it is asked for again.
    const asked = async () => (await sent("resource.refresh")).filter((item: any) => item.ref.name === "subscriptions").length, before = await asked();
    await put(page, itsPlans([], { day: "2025-12-31" })); await rows(page).waitFor({ state: "detached", timeout: 3_000 }); assert.equal(await part(page).count(), 0); assert.equal(await asked(), before + 1);
    await push(page, "resource:subscriptions", failed(itsPlans([], { day: "2025-12-31" }), at("20:00", 0))); await lost.waitFor({ timeout: 3_000 });
    // Nor is who answered somebody then.
    const under = page.getByRole("region", { name: "谁在做什么" }).getByText("临时用 Kimi"), answeredBy = [{ sessionId: uuid(205), wanted: "codex", by: "kimi", model: "m", at: at("14:30") }];
    await put(page, itsPlans([], { answeredBy })); await under.waitFor({ timeout: 3_000 }); await push(page, "resource:subscriptions", failed(itsPlans([], { day: "2025-12-31", answeredBy }), at("20:00", 0))); await under.waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("under the name of one that is answered by another than it asks: which one that is for now, also where it is opened", async t => {
    const answeredBy = [[5, "codex", "kimi"], [0, "claude", "claude"], [7, null, "kimi"]].map(([n, wanted, by]) => ({ sessionId: uuid(200 + (n as number)), wanted: wanted as string | null, by: by as string, model: "m", at: at("14:30") }));
    const { page } = await open(t, dist, scene(itsPlans([], { answeredBy }))), list = page.getByRole("region", { name: "谁在做什么" }), under = async (name: string) => (await said(list.getByRole("listitem", { name, exact: true }).getByRole("button", { name: new RegExp(name) }).first())).replace(/^. /, "");
    await toTeam(page); await rows(page).waitFor({ timeout: 5_000 });
    assert.deepEqual([await under("开发甲"), await under("统筹"), await under("独立体验"), await under("开发乙")], ["开发甲 临时用 Kimi", "统筹 Claude", "独立体验 Claude", "开发乙 ChatGPT"]);
    await list.getByRole("listitem", { name: "开发甲", exact: true }).getByRole("button", { name: /开发甲/ }).first().click();
    assert.match(await said(page.getByRole("region", { name: "开发甲这个人" }).locator("header")), /开发甲 临时用 Kimi，入队 9 天/);
    // The one it asks answers again, and has since: in both places it is that one.
    await put(page, itsPlans([plan("codex", [[5, 360], [6, 190]], 90, { lastAnswerAt: at("14:40") })], { answeredBy })); await page.getByText("临时用 Kimi").first().waitFor({ state: "detached", timeout: 3_000 });
    assert.deepEqual([await under("开发甲"), await page.getByText("临时用").count()], ["开发甲 ChatGPT", 0]); assert.match(await said(page.getByRole("region", { name: "开发甲这个人" }).locator("header")), /开发甲 ChatGPT，入队 9 天/);
  });

  await t.test("in a narrow window how much, and how it stands, is read to its end; long names give way", async t => {
    const plans = itsPlans([plan("claude", [[0, 120], [7, 70]], 20, { state: "spent", instead: { by: "deepseek", since: at("9:00"), overADay: false } }), plan("deepseek", [[1, 75]], 15, { state: "spent", resumesAt: at("9:00", 2) })], { apart: { day: "2026-01-01", timeZone: "UTC", providers: [{ id: "deepseek", name: "DeepSeek", inputTokens: 12_345_678, outputTokens: 0 }] } });
    const { page } = await open(t, dist, scene(plans)); await toTeam(page); await rows(page).waitFor({ timeout: 5_000 });
    for (const width of [1440, 1100, 900, 760]) {
      await page.setViewportSize({ width, height: 800 });
      const card = await box(rows(page)), cells = await rows(page).getByRole("listitem").evaluateAll((all: Element[]) => all.map(line => [...line.children].filter(one => one.getClientRects().length && (one.textContent || one.children.length)).map(one => { const { left, right } = one.getBoundingClientRect(); return { left, right, cut: one.scrollWidth > one.clientWidth + 1, who: one.textContent!.endsWith("用得多") }; })));
      for (const line of cells) for (const [n, { left, right, cut, who }] of line.entries()) { assert.ok(left >= card.left && right <= card.right && (!n || left >= line[n - 1]!.right), `${width}: ${JSON.stringify(line)}`); assert.ok(who || !cut, `${width}: ${JSON.stringify(line)}`); }
      const bar = await box(row(page, "ChatGPT").locator("[aria-hidden]").first()); assert.ok(bar.width >= 40, `${width}: the bar is ${bar.width}`);
      const names = row(page, "ChatGPT").locator(".truncate"); assert.deepEqual([await names.isVisible(), await row(page, "ChatGPT").getByText("用得多").isVisible()], [width >= 900, width >= 900], `${width}: where hardly a letter of them would be seen they are left out`);
      if (width >= 1100) assert.equal(await names.evaluate((one: Element) => one.scrollWidth <= one.clientWidth), true, `${width}: two short names are read`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    // On an ordinary day there is room for them in a narrow one as well.
    await page.setViewportSize({ width: 900, height: 800 }); await put(page, itsPlans()); await row(page, "Claude").getByText("在用").waitFor({ timeout: 3_000 });
    assert.equal(await row(page, "ChatGPT").locator(".truncate").evaluate((one: Element) => one.scrollWidth <= one.clientWidth), true);
    assert.equal(new Set(await rows(page).getByRole("listitem").evaluateAll((all: Element[]) => all.map(one => one.getBoundingClientRect().height))).size, 1, "each in one line");
  });
});
