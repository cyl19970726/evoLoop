// The desktop client's two lines that are dragged, in a real browser (canvas board 136): the one right of the column at the left, and the one
// between a session's conversation and its right side.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, read, open, pages } from "./desktop-pages-harness";
import { chat, options, session, enter } from "./desktop-session-fixtures";

const resources = { "resource:ownOptions": options(true), "resource:ownSessions": read([session(5, "核对口径")]) };

test("the desktop pages: two lines are dragged", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  const at = async (width: number, places?: Record<string, string>) => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources, ...places ? { places } : {} });
    await enter(page, "核对口径");
    await page.setViewportSize({ width, height: 800 });
    const side = page.getByRole("separator", { name: "拖左边栏的宽窄" }), middle = page.getByRole("separator", { name: "拖对话和右边的宽窄" });
    /** How wide the column at the left, the conversation and the right side are. */
    const widths = (): Promise<number[]> => page.evaluate(`(() => {
      const wide = element => element ? Math.round(element.getBoundingClientRect().width) : 0;
      const column = document.querySelector("main textarea").closest("form").closest("main > div > div");
      return [wide(document.querySelector("aside[aria-label=项目导航]")), wide(column), wide(document.querySelector("main")) - wide(column)];
    })()`);
    /** Takes hold of a line and moves it `by`; with `during`, looks before it is let go. */
    const drag = async (line: any, by: number, during?: () => Promise<void>) => {
      const box = await line.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + by, y, { steps: 4 });
      await during?.();
      await page.mouse.up();
    };
    const written = async () => (await sent("place.write")).filter((item: any) => item.page === "widths").map((item: any) => JSON.parse(item.text));
    return { page, side, middle, widths, drag, written };
  };

  await t.test("both are dragged within their least and most, say the numbers meanwhile, and a double-click puts them back", async () => {
    const { page, side, middle, widths, drag, written } = await at(1440);
    const [usual, talk, work] = (await widths()) as [number, number, number];
    assert.equal(usual, 248);
    assert.equal(talk, Math.round((1440 - 248) * 0.4));
    await drag(side, -500);
    assert.equal((await widths())[0], 200);
    await drag(side, 500, async () => assert.equal(await side.innerText(), "左边栏 360"));
    assert.equal((await widths())[0], 360);
    await side.dblclick();
    assert.equal((await widths())[0], 248);

    await drag(middle, -900, async () => assert.equal(await middle.innerText(), `对话 320　右边 ${1440 - 248 - 320}`));
    assert.deepEqual((await widths()).slice(1, 3), [320, 1440 - 248 - 320]);
    await drag(middle, 2000);
    assert.deepEqual((await widths()).slice(1, 3), [1440 - 248 - 320, 320]);
    assert.equal(await middle.innerText(), "");
    await middle.dblclick();
    assert.deepEqual((await widths()).slice(1, 3), [talk, work]);
    assert.deepEqual((await written()).at(-1), { side: null, chat: null });
    // By the keys, sixteen at a time.
    await middle.focus(); await middle.press("ArrowRight");
    assert.equal((await widths())[1], talk + 16);
    assert.deepEqual((await written()).at(-1), { side: null, chat: talk + 16 });
    // The numbers go by themselves a moment after the last key, with the line still in hand.
    await middle.getByRole("status").waitFor({ state: "detached", timeout: 3_000 });
    // Pressed and not moved, nothing is written.
    const before = (await written()).length;
    await drag(side, 0);
    assert.equal((await written()).length, before);
    await page.close();
  });

  await t.test("left as they were on coming back, and a window that narrows keeps both sides at 320 or makes them one row of tabs", async () => {
    const { page, side, middle, widths, drag, written } = await at(1440, { widths: JSON.stringify({ side: 360, chat: 700 }) });
    await page.waitForFunction(() => document.querySelector("aside[aria-label=项目导航]")!.getBoundingClientRect().width === 360, undefined, { timeout: 5_000 });
    assert.equal((await widths())[1], 700);
    await page.setViewportSize({ width: 900, height: 800 });
    await page.waitForFunction(() => document.querySelector("aside[aria-label=项目导航]")!.getBoundingClientRect().width < 360, undefined, { timeout: 5_000 });
    const [column, talk, work] = await widths();
    assert.deepEqual([column, talk, work], [260, 320, 320]);
    // The most the column at the left takes is what leaves the two their 320. Pushed further, and by the keys, nothing moves and nothing is written.
    await drag(side, 400);
    await side.focus(); await side.press("ArrowRight");
    assert.equal((await widths())[0], 260);
    assert.deepEqual(await written(), []);
    // Narrower still, the column gives way as far as usual and no further, and then the two are one row of tabs.
    await page.setViewportSize({ width: 870, height: 800 });
    await page.getByRole("tab", { name: "对话", selected: true }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => document.querySelector("aside[aria-label=项目导航]")!.getBoundingClientRect().width === 248, undefined, { timeout: 5_000 });
    assert.equal(await middle.count(), 0);
    // What was left comes back with the room.
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.waitForFunction(() => document.querySelector("aside[aria-label=项目导航]")!.getBoundingClientRect().width === 360, undefined, { timeout: 5_000 });
    await page.setViewportSize({ width: 760, height: 800 });
    await page.getByRole("tab", { name: "对话", selected: true }).waitFor({ timeout: 5_000 });
    assert.equal(await middle.count(), 0);
    await page.close();
  });

  await t.test("an agent's page with its right side open is dragged the same, and the two pages keep one width", async () => {
    const { page, middle, widths, drag } = await at(1440);
    const [, talk] = (await widths()) as [number, number, number];
    await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
    await page.getByRole("button", { name: "打开右边" }).click();
    await middle.waitFor({ timeout: 5_000 });
    await drag(middle, 100);
    assert.equal((await widths())[1], talk + 100);
    await enter(page, "核对口径");
    await middle.waitFor({ timeout: 5_000 });
    assert.equal((await widths())[1], talk + 100);
    await page.close();
  });

  await t.test("one line dragged while what was written cannot be read does not lose what the other was left at", async () => {
    const { page, middle, drag, written } = await at(1440);
    await page.addInitScript(`(() => {
      const bridge = window.evoloop, request = bridge.request;
      bridge.request = (name, input) => name === "place.read" && input.page === "widths" ? Promise.resolve({ ok: false, code: "X", message: "x" }) : request(name, input);
    })()`);
    await page.reload();
    await enter(page, "核对口径");
    await drag(middle, 50);
    assert.deepEqual(await written(), []);
    await page.close();
  });

  await t.test("a right side that fills the page or is put away has no line", async () => {
    const { page, middle, widths } = await at(1440);
    await page.getByRole("button", { name: "放大右半边" }).click();
    await middle.waitFor({ state: "detached", timeout: 5_000 });
    await page.getByRole("button", { name: "缩回右半边" }).click();
    await middle.waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "收起右半边" }).click();
    await middle.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal((await widths())[1], 1440 - 248);
    await page.close();
  });
});

test("the desktop pages: the box while it works", { skip, timeout: 60_000 }, async t => {
  const dist = await pages();
  const busy = { ...chat(), session: "working" };
  const { page } = await open(t, dist, { chat: busy, resources: { ...resources, "resource:ownSessions": read([session(5, "核对口径", { activity: "working" })]) } });
  await enter(page, "核对口径");
  const form = page.locator("form"), stop = form.getByRole("button", { name: "停下", exact: true }), ways = page.getByRole("radiogroup", { name: "怎么发" });
  await stop.waitFor({ timeout: 5_000 });
  assert.equal(await ways.count(), 0, "nothing written, nothing to choose");
  const box = page.getByRole("textbox", { name: /发消息/ });
  await box.fill("再看一下");
  await ways.waitFor({ timeout: 5_000 });
  await box.fill("   ");
  await ways.waitFor({ state: "detached", timeout: 5_000 });
  // Red only while it is pressed.
  const colour = () => stop.evaluate((element: Element) => getComputedStyle(element).backgroundColor);
  const red = await page.evaluate(() => { const probe = document.body.appendChild(document.createElement("div")); probe.className = "bg-destructive"; const colour = getComputedStyle(probe).backgroundColor; probe.remove(); return colour; });
  assert.notEqual(await colour(), red);
  await stop.hover(); await page.mouse.down();
  await page.waitForTimeout(250);
  assert.equal(await colour(), red);
  await page.mouse.move(1, 1); await page.mouse.up();
});
