// The side of the desktop client says which of one's own sessions has replied since it was looked at (canvas board 124), in a real browser.
// See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, at, read, open, pages, push, toToday } from "./desktop-pages-harness";
import { chat, options, session, enter } from "./desktop-session-fixtures";

const first = session(5, "核对口径", { repliedAt: at(1) }), other = session(8, "整理花名册", { repliedAt: at(1) });
const listed = (...items: unknown[]) => ({ "resource:ownOptions": options(true), "resource:ownSessions": read(items) });
/** The chat's last answer was all there at 08:02. */
const given = (items: unknown[], places?: Record<string, string>) => ({ chat: chat(), clock: "2026-01-01T09:00:00Z", resources: listed(...items), ...places ? { places } : {} });
const replied = (item: Record<string, unknown>, when: string) => ({ ...item, repliedAt: when, version: 2 });

const row = (page: any, name: RegExp) => page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name });
const lit = (page: any, title: string) => row(page, new RegExp(`${title} 回完了`));
/** What this computer was last asked to keep of the side. */
const kept = (page: any, title: string, when: string) => page.waitForFunction(([id, time]: [string, string]) => {
  const last = (window as any).sent.filter((item: any) => item[0] === "place.write" && item[1].page === "side").at(-1);
  return !!last && JSON.parse(last[1].text).seen?.[id] === time;
}, [title === "整理花名册" ? other.id : first.id, when], { timeout: 5_000 });
const next = (page: any, items: unknown[]) => push(page, "resource:ownSessions", read(items));
/** What the main process says of the window: put away, or behind another. */
const mark = (page: any, name: "data-away" | "data-behind", on: boolean) => page.evaluate(([attribute, value]: [string, boolean]) => { document.documentElement.toggleAttribute(attribute, value); }, [name, on]);
const moments = (seconds: number) => new Date(Date.parse(at(2)) + seconds * 1_000).toISOString();

test("the desktop pages: a session that has replied since it was looked at says so", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("what had replied when counting began is seen; a later reply stands out until the session is opened", async t => {
    const { page } = await open(t, dist, given([first, other]));
    await kept(page, "整理花名册", at(1));
    await row(page, /整理花名册 昨天/).waitFor({ timeout: 5_000 });
    assert.equal(await row(page, /回完了/).count(), 0);
    await next(page, [first, replied(other, at(10))]);
    await lit(page, "整理花名册").waitFor({ timeout: 5_000 });
    assert.match(await lit(page, "整理花名册").getByText("整理花名册").getAttribute("class"), /text-foreground/);
    assert.equal(await row(page, /回完了/).count(), 1);
    await enter(page, "整理花名册");
    await lit(page, "整理花名册").waitFor({ state: "detached", timeout: 5_000 });
    await row(page, /整理花名册 昨天/).waitFor({ timeout: 5_000 });
    await kept(page, "整理花名册", at(10));
  });

  await t.test("in front of it a reply is seen as it comes; with the window away or behind another it is not until it comes back", async t => {
    const { page } = await open(t, dist, given([first, other]));
    await kept(page, "整理花名册", at(1));
    await enter(page, "整理花名册");
    await next(page, [first, replied(other, at(20))]);
    await kept(page, "整理花名册", at(20));
    assert.equal(await row(page, /回完了/).count(), 0);
    for (const [name, when] of [["data-away", at(30)], ["data-behind", at(35)]] as const) {
      await mark(page, name, true);
      await next(page, [first, replied(other, when)]);
      await lit(page, "整理花名册").waitFor({ timeout: 5_000 });
      await mark(page, name, false);
      await lit(page, "整理花名册").waitFor({ state: "detached", timeout: 5_000 });
      await kept(page, "整理花名册", when);
    }
    // The preview beside the chat has the keyboard: the page has not, and the window is still in front.
    await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new FocusEvent("blur")); });
    await next(page, [first, replied(other, at(40))]);
    await kept(page, "整理花名册", at(40));
    assert.equal(await row(page, /回完了/).count(), 0);
  });

  await t.test("narrowed with another tab up, a reply is not seen until 对话 is turned to", async t => {
    const { page } = await open(t, dist, given([first, other]));
    await page.setViewportSize({ width: 760, height: 640 });
    await kept(page, "整理花名册", at(1));
    await enter(page, "整理花名册");
    await kept(page, "整理花名册", `~${at(2)}`);
    await page.getByRole("tab", { name: /改动/ }).click();
    await next(page, [first, replied(other, at(20))]);
    await lit(page, "整理花名册").waitFor({ timeout: 5_000 });
    // Seen is written after the screen is drawn: it is still lit a moment later.
    await page.waitForTimeout(300);
    assert.equal(await lit(page, "整理花名册").count(), 1);
    await page.getByRole("tab", { name: /对话/ }).click();
    await lit(page, "整理花名册").waitFor({ state: "detached", timeout: 5_000 });
    await kept(page, "整理花名册", at(20));
  });

  await t.test("narrowed, one left with its right side filling the page is not seen on coming into it", async t => {
    const { page } = await open(t, dist, given([first, other], { session: JSON.stringify({ open: true, wide: true, tab: "changes", pointed: null }) }));
    await page.setViewportSize({ width: 760, height: 640 });
    await kept(page, "整理花名册", at(1));
    await next(page, [first, replied(other, at(20))]);
    await lit(page, "整理花名册").waitFor({ timeout: 5_000 });
    await enter(page, "整理花名册");
    await page.getByRole("tab", { name: /改动/, selected: true }).waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.equal(await lit(page, "整理花名册").count(), 1);
    await page.getByRole("tab", { name: /对话/ }).click();
    await lit(page, "整理花名册").waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("a reply written down a moment after its words were seen is not new, and the next one is, however soon", async t => {
    const { page } = await open(t, dist, given([first, other]));
    await kept(page, "整理花名册", at(1));
    // Its words were all there at 08:02, and the reply to them is not on record yet.
    await enter(page, "整理花名册");
    await kept(page, "整理花名册", `~${at(2)}`);
    await toToday(page);
    await next(page, [first, replied(other, moments(2))]);
    await kept(page, "整理花名册", moments(2));
    assert.equal(await lit(page, "整理花名册").count(), 0);
    // Eight seconds after those words: another reply.
    await next(page, [first, replied(other, moments(8))]);
    await lit(page, "整理花名册").waitFor({ timeout: 5_000 });
  });

  await t.test("what this computer kept stands when it is opened again, and what a session is doing or asking is said first", async t => {
    const working = session(9, "还在跑的", { activity: "working", repliedAt: at(50) }), asking = session(10, "问着的", { waitingYou: true, repliedAt: at(50) });
    const used = session(11, "用过的", { repliedAt: at(50), work: { step: "used" } }), put = session(12, "放下的", { state: "kept", repliedAt: at(50) });
    const { page } = await open(t, dist, given([replied(other, at(40)), first, working, asking, used, put],
      { side: JSON.stringify({ keptOpen: true, seen: { [other.id]: at(1), [first.id]: at(1) } }) }));
    await lit(page, "整理花名册").waitFor({ timeout: 5_000 });
    await lit(page, "用过的").waitFor({ timeout: 5_000 });
    await row(page, /还在跑的 运行中/).waitFor({ timeout: 5_000 });
    await row(page, /问着的 等你/).waitFor({ timeout: 5_000 });
    await row(page, /放下的 昨天/).waitFor({ timeout: 5_000 });
    assert.equal(await row(page, /回完了/).count(), 2);
    assert.equal(await row(page, /核对口径 昨天/).count(), 1);
  });

  await t.test("nothing is counted from an old copy of the list, or before the service says when anything replied", async t => {
    const before = [session(5, "核对口径"), session(8, "整理花名册")];
    const { page, sent } = await open(t, dist, { chat: chat(), clock: "2026-01-01T09:00:00Z", resources: { "resource:ownOptions": options(true), "resource:ownSessions": read(before) } });
    await row(page, /核对口径 昨天/).waitFor({ timeout: 5_000 });
    await push(page, "resource:ownSessions", { ...read([first, other]), freshness: "saved" });
    await push(page, "resource:ownSessions", { ...read([replied(first, at(5)), other]), freshness: "saved" });
    await page.waitForFunction(() => document.body.innerText.includes("核对口径"));
    assert.equal((await sent("place.write")).filter(item => item.page === "side").length, 0);
    assert.equal(await row(page, /回完了/).count(), 0);
    await next(page, [replied(first, at(6)), other]);
    await kept(page, "核对口径", at(6));
    assert.equal(await row(page, /回完了/).count(), 0);
  });
});
