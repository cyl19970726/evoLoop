// What a person can do to the conversation itself on the desktop client: stay on a sentence, mark words in it, ask about them, copy them; the line
// where a day turns, and the figure beside a command that runs long. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionKey, at, read, step, words, turn, chatOf, open, pages, push, pass } from "./desktop-pages-harness";

const answer = (id: string, body: string, minute = 1, more: Record<string, unknown> = {}) =>
  ({ ...words(id, body), role: "assistant", occurredAt: at(minute), author: { kind: "session", id: "s", label: "开发甲" }, ...more });
const clock = "2026-01-01T09:00:00Z";
const bar = (page: any) => page.getByRole("group", { name: "这句话" });
const marked = (page: any) => page.getByRole("group", { name: "选中的字" });
const chip = (page: any) => page.getByRole("group", { name: "带着选中的一处" });
const box = (page: any) => page.getByRole("textbox", { name: "给开发甲发消息" });
/** The row of the conversation these words are in. */
const sentence = (page: any, text: string) => page.locator("[data-said]").filter({ hasText: text });
/** From here the page's timers move only when `pass` moves them: CI runs a new test many at once, and half a second has to stay half a second. */
const holdClock = (page: any) => page.clock.pauseAt(new Date("2026-01-01T09:05:00Z"));
/** Waits for what is still sliding or fading into place; what goes on for ever (the mark of what runs) is not waited for. */
const arrived = (page: any) => page.evaluate(() => Promise.all(document.getAnimations().filter(one => one.effect!.getComputedTiming().endTime !== Infinity).map(one => one.finished.catch(() => undefined))));
/**
 * Waits for the bar, and for it to have risen into place (it comes up over 150ms of real time, whatever the page's clock does). Pointed at while it still
 * rises, Playwright finds it "not stable" and tries again after scrolling it into view its own way, and a scroll is what takes the bar away.
 */
const up = async (page: any) => { await bar(page).waitFor({ timeout: 3_000 }); await arrived(page); };
/** Rests the pointer on them until the bar is there: the page's clock is taken past the wait, not slept through. */
const rest = async (page: any, text: string) => { await sentence(page, text).hover(); await pass(page, 500); await up(page); };
/** Waits until the conversation has stopped moving. */
async function still(page: any) {
  const list = page.getByRole("region", { name: "对话" });
  for (let last = "", same = 0, tries = 0; same < 3; tries += 1) {
    assert.ok(tries < 100, "the conversation keeps moving");
    const now = await list.evaluate((element: Element) => `${element.scrollTop} ${element.scrollHeight}`);
    same = now === last ? same + 1 : 0; last = now;
    await page.waitForTimeout(100);
  }
}
/** The fonts in, nothing sliding or scrolling: a list that still settles takes the bar away, as any scroll does. */
const settled = async (page: any) => { await page.evaluate(() => document.fonts.ready); await arrived(page); await still(page); };
/** Drags from the start of `from` to the end of `to`, as a person marks words. */
/** `down`: what happens once the pointer is down, before it moves. */
async function mark(page: any, from: string, to: string = from, down?: () => Promise<unknown>) {
  const spot = (needle: string, end: boolean) => page.evaluate(([text, last]: [string, boolean]) => {
    const walker = document.createTreeWalker(document.querySelector('[aria-label="对话"]')!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent!.indexOf(text);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, last ? start + text.length - 1 : start); range.setEnd(node, last ? start + text.length : start + 1);
      const rect = range.getBoundingClientRect();
      return { x: last ? rect.right - 1 : rect.left + 1, y: rect.top + rect.height / 2 };
    }
    throw new Error(`no words: ${text}`);
  }, [needle, end]);
  const a = await spot(from, false), b = await spot(to, true);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await down?.(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
}
/** What the page itself put on the clipboard at each copy: the two readings it filled into the copy's event. */
const watchCopies = (page: any) => page.evaluate(() => {
  const seen: Array<Record<string, string>> = [];
  (window as any).copies = seen;
  const set = DataTransfer.prototype.setData;
  DataTransfer.prototype.setData = function (type: string, value: string) { if (!seen.length || type in seen.at(-1)!) seen.push({}); seen.at(-1)![type] = value; set.call(this, type, value); };
});
const copies = (page: any): Promise<Array<Record<string, string>>> => page.evaluate(() => (window as any).copies);

const conversation = () => chatOf([words("q", "登录页太高了"), answer("a", "## 原因\n\n登录页的容器高度用了 **100vh**。\n\n- 手机上有地址栏\n- 按钮被挤出屏幕\n\n```ts\nconst height = \"100vh\";\n```"),
  words("q2", "改一下"), answer("b", "改好了，换成了 100dvh。", 3)], [turn()]);

test("the desktop pages: a sentence gets 问这句 and 复制 when stayed on, and only then", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("nothing until the pointer has rested, gone with it, and nothing while the list scrolls", async t => {
    const { page } = await open(t, dist, { clock, chat: chatOf(Array.from({ length: 60 }, (_, n) => words(`w${n}`, `第 ${n} 句`)), [turn()]) });
    await settled(page);
    await holdClock(page);
    await sentence(page, "第 58 句").hover();
    await pass(page, 300);
    assert.equal(await bar(page).count(), 0, "not at once");
    await pass(page, 200);
    await up(page);
    assert.deepEqual(await bar(page).getByRole("button").allInnerTexts(), ["问这句", "复制"]);
    assert.equal(await bar(page).locator("time").innerText(), "16:00");
    // To the bar without a break, and away from both.
    await bar(page).getByRole("button", { name: "复制" }).hover();
    await pass(page, 600);
    assert.equal(await bar(page).count(), 1);
    await page.mouse.move(5, 5);
    await bar(page).waitFor({ state: "detached", timeout: 3_000 });
    // A scroll takes it away, and one under way keeps it from coming.
    await rest(page, "第 57 句");
    await page.mouse.wheel(0, -200);
    await bar(page).waitFor({ state: "detached", timeout: 3_000 });
    for (let n = 0; n < 6; n += 1) {
      const from = await page.getByRole("region", { name: "对话" }).evaluate((element: Element) => element.scrollTop);
      await page.mouse.wheel(0, -40);
      await page.waitForFunction((was: number) => document.querySelector('[aria-label="对话"]')!.scrollTop !== was, from);
      await pass(page, 120);
      assert.equal(await bar(page).count(), 0, "none while it scrolls");
    }
  });

  await t.test("it takes no room: no row moves or grows, and it never lies over the first line of what it is for", async t => {
    const { page } = await open(t, dist, { clock, chat: conversation() });
    const tops = () => page.evaluate(() => [...document.querySelectorAll("[data-row]")].map(row => { const rect = row.getBoundingClientRect(); return [rect.top, rect.height]; }));
    await settled(page);
    const before = await tops();
    await rest(page, "改好了");
    assert.deepEqual(await tops(), before);
    // A bar rises the last 4px into place as it appears: measured where it rests.
    await arrived(page);
    // The lines of words that the bar lies on: of its own sentence only those under the first, of the others none.
    const covered = (on: any, text: string) => on.evaluate((own: string) => {
      const at = document.querySelector("[data-bar]")!.getBoundingClientRect(), found: string[] = [];
      for (const element of document.querySelectorAll("[data-said]")) {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), range = document.createRange();
        let first = true;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent!.trim() || node.parentElement!.closest("[data-bar]")) continue;
          range.selectNodeContents(node);
          for (const line of range.getClientRects()) {
            const lies = line.bottom > at.top + 0.5 && line.top < at.bottom - 0.5 && line.right > at.left && line.left < at.right;
            if (lies && (first || !element.textContent!.includes(own))) found.push(node.textContent!);
            first = false;
          }
        }
      }
      return found;
    }, text);
    assert.deepEqual(await covered(page, "改好了"), [], "in the gap above it");
    await page.mouse.move(5, 5);
    await bar(page).waitFor({ state: "detached", timeout: 3_000 });
    await rest(page, "登录页太高了");
    await arrived(page);
    assert.deepEqual(await covered(page, "登录页太高了"), [], "the one at the very top");
    // Two answers in a row, the first reaching the far side: the smallest gap there is.
    const two = await open(t, dist, { clock, chat: chatOf([words("q", "说说看"), answer("c", "这一段写得很长。".repeat(40)), answer("d", "接着说。")], [turn()]) });
    await settled(two.page);
    await rest(two.page, "接着说");
    await arrived(two.page);
    assert.deepEqual(await covered(two.page, "接着说"), [], "between one answer and the next");
  });

  await t.test("a block of code is copied by its own button, the same way, and says so when the system does not take it", async t => {
    const { page } = await open(t, dist, { clock, chat: conversation() });
    await watchCopies(page);
    const button = page.locator("figure button");
    await button.click();
    assert.deepEqual(await copies(page), [{ "text/plain": 'const height = "100vh";' }]);
    assert.equal(await button.innerText(), "已复制");
    await page.evaluate(() => { document.execCommand = () => false; });
    await button.click();
    assert.equal(await button.innerText(), "没复制成");
    assert.equal(await button.locator("svg.lucide-x").count(), 1, "a cross, not the mark of a copy");
  });

  await t.test("marked words keep their bar while the conversation moves: new words come in, it is scrolled away and back", async t => {
    const lines = (count: number) => Array.from({ length: count }, (_, n) => words(`w${n}`, `第 ${n} 句话在这里`));
    /** From the bar down to the first marked line, and where that line is. */
    const where = (on: any) => on.evaluate(() => {
      const line = getSelection()!.getRangeAt(0).getBoundingClientRect(), at = document.querySelector("[data-picked]")?.getBoundingClientRect();
      return { gap: at ? Math.round(line.top - at.bottom) : null, top: Math.round(line.top) };
    });
    const arrive = (on: any) => push(on, "chat", { kind: "patches", patches: [1, 2, 3].map(n => ({ op: "entry", sessionKey, entry: answer(`n${n}`, `新来的第 ${n} 段。`), before: null })) });
    const followed = (on: any, from: number) => on.waitForFunction((was: number) => {
      const line = getSelection()!.getRangeAt(0).getBoundingClientRect(), at = document.querySelector("[data-picked]")?.getBoundingClientRect();
      return !!at && line.top < was && Math.round(line.top - at.bottom) === 6;
    }, from, { timeout: 3_000 });
    // A long one, which scrolls to stay at its end; a short one, whose words move up with nothing scrolling.
    for (const count of [30, 2]) {
      const { page } = await open(t, dist, { clock, chat: chatOf(lines(count), [turn()]) });
      await settled(page);
      await mark(page, `第 ${count - 2} 句话`);
      await marked(page).waitFor({ timeout: 3_000 });
      await arrived(page);
      const before = await where(page);
      assert.equal(before.gap, 6);
      await arrive(page);
      await page.getByText("新来的第 3 段。").waitFor({ timeout: 3_000 });
      await followed(page, before.top);
      if (count === 2) continue;
      // Out of sight, and not so far that the list stops drawing the row, which would take the marking with it.
      await page.mouse.wheel(0, -400);
      await marked(page).waitFor({ state: "detached", timeout: 3_000 });
      assert.equal(await page.evaluate(() => window.getSelection()!.toString()), "第 28 句话", "still marked");
      await page.mouse.wheel(0, 400);
      await marked(page).waitFor({ timeout: 3_000 });
      await still(page);
      await arrived(page);
      assert.equal((await where(page)).gap, 6);
      await page.evaluate(() => window.getSelection()!.removeAllRanges());
      await marked(page).waitFor({ state: "detached", timeout: 3_000 });
    }
  });

  await t.test("the keyboard reaches it: a stop on the sentence, the bar at once, Esc takes it away", async t => {
    const { page } = await open(t, dist, { clock, chat: conversation() });
    // No timer runs: what comes, comes without one.
    await holdClock(page);
    await page.getByRole("region", { name: "对话" }).focus();
    await page.keyboard.press("Tab");
    await bar(page).waitFor({ timeout: 3_000 });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement!.textContent), "问这句");
    await page.keyboard.press("Escape");
    await bar(page).waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("问这句 puts the sentence above the box; asked again, the new one takes its place and the words stay; sent, it goes with them", async t => {
    const { page, sent } = await open(t, dist, { clock, chat: conversation() });
    await rest(page, "改好了");
    await bar(page).getByRole("button", { name: "问这句" }).click();
    await chip(page).getByText("开发甲：改好了，换成了 100dvh。").waitFor({ timeout: 3_000 });
    assert.equal(await box(page).evaluate((element: Element) => element === document.activeElement), true);
    await box(page).fill("高度再看一下");
    await rest(page, "按钮被挤出屏幕");
    await bar(page).getByRole("button", { name: "问这句" }).click();
    await chip(page).getByText("开发甲：原因").waitFor({ timeout: 3_000 });
    assert.equal(await chip(page).count(), 1);
    assert.equal(await box(page).inputValue(), "高度再看一下");
    await box(page).press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    const [message] = await sent("chat.send");
    assert.match(message.content, /^【指着·对话】开发甲：原因\n位置：16:01\n> 原因\n> \n> 登录页的容器高度用了 100vh。\n> \n> • 手机上有地址栏\n> • 按钮被挤出屏幕\n> \n> const height = "100vh";\n【指着的到此】\n高度再看一下$/);
    assert.equal(await chip(page).count(), 0);
    // Said, the sentence carries the card over itself.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("q9", message.content)], [turn()])) });
    await page.getByRole("main").getByText("开发甲：原因", { exact: true }).waitFor({ timeout: 3_000 });
    await page.getByRole("main").getByText("高度再看一下").waitFor();
  });

  await t.test("a Task's page chat has no right half, and keeps what is pointed at itself", async t => {
    const { page, sent } = await open(t, dist, { clock, chat: conversation(), resources: {
      "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId: null, state: "idle", sessionIds: [] }] }),
    } });
    await rest(page, "改好了");
    await bar(page).getByRole("button", { name: "问这句" }).click();
    await chip(page).waitFor({ timeout: 3_000 });
    await box(page).fill("这个呢");
    await box(page).press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.match((await sent("chat.send"))[0].content, /^【指着·对话】开发甲：改好了[\s\S]*这个呢$/);
  });

  await t.test("复制 puts formatted and clean words on the clipboard; the person's own words plain only, and it says so for a moment", async t => {
    const { page } = await open(t, dist, { clock, chat: conversation() });
    await watchCopies(page);
    await settled(page);
    await holdClock(page);
    await rest(page, "按钮被挤出屏幕");
    await bar(page).getByRole("button", { name: "复制" }).click();
    await bar(page).getByRole("button", { name: "复制好了" }).waitFor({ timeout: 3_000 });
    const [drawn] = await copies(page);
    assert.equal(drawn!["text/html"], "<h2>原因</h2><p>登录页的容器高度用了 <strong>100vh</strong>。</p><ul><li>手机上有地址栏</li><li>按钮被挤出屏幕</li></ul><pre><code>const height = \"100vh\";</code></pre>");
    assert.equal(drawn!["text/plain"], "原因\n\n登录页的容器高度用了 100vh。\n\n• 手机上有地址栏\n• 按钮被挤出屏幕\n\nconst height = \"100vh\";");
    await pass(page, 1_500);
    await bar(page).getByRole("button", { name: "复制", exact: true }).waitFor({ timeout: 3_000 });
    await page.mouse.move(5, 5);
    await bar(page).waitFor({ state: "detached", timeout: 3_000 });
    await rest(page, "改一下");
    await bar(page).getByRole("button", { name: "复制" }).click();
    assert.deepEqual((await copies(page)).at(-1), { "text/plain": "改一下" });
  });

  await t.test("words marked in one sentence carry only themselves; across two, only 复制; and the other bar stays away", async t => {
    const { page, sent } = await open(t, dist, { clock, chat: conversation() });
    await watchCopies(page);
    await mark(page, "高度用了", "100vh");
    await marked(page).waitFor({ timeout: 3_000 });
    assert.deepEqual(await marked(page).getByRole("button").allInnerTexts(), ["问这句", "复制"]);
    await page.waitForTimeout(700);
    assert.equal(await bar(page).count(), 0, "no other bar while words are marked");
    await marked(page).getByRole("button", { name: "复制" }).click();
    assert.equal((await copies(page)).at(-1)!["text/plain"], "高度用了 100vh");
    assert.equal(await page.evaluate(() => window.getSelection()!.toString()), "高度用了 100vh", "still marked");
    await marked(page).getByRole("button", { name: "问这句" }).click();
    await chip(page).getByText("开发甲：高度用了 100vh").waitFor({ timeout: 3_000 });
    assert.equal(await marked(page).count(), 0);
    await box(page).fill("为什么");
    await box(page).press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send"))[0].content, "【指着·对话】开发甲：高度用了 100vh\n位置：16:01\n> 高度用了 100vh\n【指着的到此】\n为什么");
    await mark(page, "手机上", "换成了");
    await marked(page).waitFor({ timeout: 3_000 });
    assert.deepEqual(await marked(page).getByRole("button").allInnerTexts(), ["复制"]);
    // A press on what is blank takes it away.
    const list = (await page.getByRole("region", { name: "对话" }).boundingBox())!;
    await page.mouse.click(list.x + 4, list.y + 4);
    await marked(page).waitFor({ state: "detached", timeout: 3_000 });
    // And the words are let go: a drag that began on words still marked would not mark anew.
    assert.equal(await page.evaluate(() => window.getSelection()!.toString()), "");
    await mark(page, "手机上", "手机上");
    await marked(page).waitFor({ timeout: 3_000 });
    // A letter with a key of its own: the driver types Chinese without any key, which a person's input method does not.
    await page.keyboard.press("a");
    await marked(page).waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("the box does not take the focus back in the middle of the next marking", async t => {
    const { page } = await open(t, dist, { clock, chat: conversation() });
    await settled(page);
    await holdClock(page);
    // A press on the blank of the chat: the box takes the focus back a moment later, here once the page's clock is moved.
    const list = (await page.getByRole("region", { name: "对话" }).boundingBox())!;
    await page.mouse.click(list.x + 4, list.y + 4);
    // That moment comes late, after the pointer is down again and before it has moved: nothing is marked yet.
    await mark(page, "手机上", "手机上", () => pass(page, 10));
    await pass(page, 10);
    await marked(page).waitFor({ timeout: 3_000 });
    assert.equal(await page.evaluate(() => window.getSelection()!.toString()), "手机上");
  });
});

test("the desktop pages: the line where a day turns, and how long a command has run", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  // The project is in Shanghai: 16:00 UTC is its midnight.
  const day = (date: number, hour: number) => new Date(Date.UTC(2025, 11, date, hour)).toISOString();
  const said = (id: string, body: string, when: string) => ({ ...words(id, body), occurredAt: when });
  const separators = (page: any) => page.getByRole("region", { name: "对话" }).getByRole("separator").allTextContents();

  await t.test("today, yesterday and a date, one line each; reading older ones in does not move what is on screen", async t => {
    const newer = [...Array.from({ length: 12 }, (_, n) => said(`y${n}`, `昨天第 ${n} 句`, day(31, 4))), ...Array.from({ length: 12 }, (_, n) => said(`t${n}`, `今天第 ${n} 句`, day(31, 20)))];
    const { page } = await open(t, dist, { clock: day(31, 23), chat: chatOf(newer, [turn()], { older: "more" }) });
    await page.getByText("今天第 11 句").waitFor();
    assert.deepEqual(await separators(page), ["今天"]);
    const list = page.getByRole("region", { name: "对话" });
    await list.hover();
    await page.mouse.wheel(0, -3000);
    await still(page);
    const where = () => page.getByText("昨天第 5 句", { exact: true }).boundingBox().then((rect: any) => rect.y);
    const before = await where(), tall = await list.evaluate((element: Element) => element.scrollHeight);
    await push(page, "chat", { kind: "patches", patches: [{ op: "older", sessionKey, entries: [said("o", "更早的一句", day(27, 4))] }, { op: "view", set: { older: "end" } }] });
    await page.waitForFunction((was: number) => document.querySelector('[aria-label="对话"]')!.scrollHeight > was, tall);
    await still(page);
    // To the pixel: where the list stands is kept in whole device pixels, rows are not.
    assert.ok(Math.abs(await where() - before) < 1, `moved from ${before} to ${await where()}`);
    await page.mouse.wheel(0, -5000);
    await page.getByText("更早的一句").waitFor();
    assert.deepEqual(await separators(page), ["12月27日周六", "昨天", "今天"]);
  });

  await t.test("a running command counts up, and 环环 goes on working as before after a minute; one with no start time says no time", async t => {
    const running = (more: Record<string, unknown>) => ({ ...step(1), state: "running", durationMs: null, exitCode: null, preview: "npm run watch", ...more });
    const chat = (entry: unknown) => chatOf([words("q", "起一下"), entry], [turn({ state: "running", completedAt: null })], { session: "working" });
    // The command began at 08:01. The page is opened before that and then taken to thirteen seconds after it, and held there.
    const { page } = await open(t, dist, { clock: "2026-01-01T07:55:00Z", chat: chat(running({ occurredAt: at(1) })) });
    await page.clock.pauseAt(new Date("2026-01-01T08:01:13Z"));
    const figure = page.getByRole("main").locator("span.tabular-nums");
    await figure.filter({ hasText: /^，1[23] 秒$/ }).waitFor({ timeout: 3_000 });
    // What the conversation tells a reader of screens (the page's head has its own word of it, by the minute).
    const told = page.locator("[data-dock]").getByRole("status");
    // The time stands after the words, drawn and not told.
    const heard = await told.filter({ hasText: "npm run watch" }).evaluate((node: Element) => { const copy = node.cloneNode(true) as Element; for (const drawn of copy.querySelectorAll("[aria-hidden=true]")) drawn.remove(); return copy.textContent!; });
    assert.equal(/秒/.test(heard), false, "not told over and over to a reader of screens");
    await pass(page, 3_000);
    await figure.filter({ hasText: /^，1[56] 秒$/ }).waitFor({ timeout: 3_000 });
    const colour = (of: any) => of.evaluate((element: Element) => getComputedStyle(element).color);
    const drawn = page.locator("[data-dock] .buddy"), calm = [await drawn.getAttribute("data-mood"), await colour(figure)];
    assert.equal(calm[0], "work");
    await pass(page, 90_000);
    await figure.filter({ hasText: /^，1 分 4\d 秒$/ }).waitFor({ timeout: 3_000 });
    // Yellow is for what waits for a person, and nothing here does.
    assert.deepEqual([await drawn.getAttribute("data-mood"), await colour(figure)], calm);
    // Offline it is not said to be running at all.
    await push(page, "link", { state: "offline", chat: false });
    await figure.waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "link", { state: "online", chat: true });
    // Opened, the step shows it too.
    await page.getByRole("button", { name: /跑了 1 条命令/ }).click();
    await figure.filter({ hasText: /分/ }).first().waitFor({ timeout: 3_000 });
    // No start time: the line says it runs and no more.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(running({ occurredAt: null }))) });
    await page.getByRole("button", { name: /跑了 1 条命令/ }).click();
    await told.filter({ hasText: "正在运行" }).waitFor({ timeout: 3_000 });
    assert.equal(await figure.count(), 0);
  });
});
