// The list of changed files beside the diff, and the rows of one's own sessions in the side (canvas board 144), in a real browser.
// See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, at, read, words, step, turn, chatOf, open, pages, push } from "./desktop-pages-harness";
import { options, session, enter } from "./desktop-session-fixtures";

const added = (lines: number) => `@@ -0,0 +1,${lines} @@\n${Array.from({ length: lines }, (_, n) => `+line ${n + 1}`).join("\n")}`;
const file = (path: string, lines = 30) => ({ path, change: "modified", added: lines, removed: 0, patch: added(lines), patchTruncated: false });
const changed = (files: unknown[]) => ({ range: "branch", base: "main", branch: "fix/x", asOf: at(30), tree: "t", truncated: false, unavailable: null, undo: { available: false, reason: "不能撤", restore: null }, files });
const long = (path: string) => ({ ...file(path), patch: added(29) + `\n+${"很长的一行".repeat(80)}` });
const five = [long("src/own/service.ts"), file("src/own/room.ts"), file("test/room/service.ts"), file("web/NewPage.tsx"), file("web/near.ts", 3), file("web/last.ts", 3)];
const chat = () => chatOf([words("q", "看一下")], [turn()]);
const own = session(5, "核对口径", { changes: { files: 6, added: 126, removed: 0 } });
const scene = (files: unknown[]) => ({ chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read([own]) },
  sceneReads: { "changes:branch": changed(files), "changes:uncommitted": { ...changed(files), range: "uncommitted" } } });

async function changes(page: any) {
  await enter(page, "核对口径");
  await page.getByRole("tab", { name: /改动/ }).click();
  const part = page.getByRole("region", { name: "改动", exact: true });
  await part.getByRole("region", { name: "改了哪些行" }).waitFor({ timeout: 5_000 });
  return part;
}
/** The file whose head is at the top of the diff. */
const top = (part: any) => part.getByRole("region", { name: "改了哪些行" }).evaluate((list: Element) => {
  const edge = list.getBoundingClientRect().top;
  return [...list.querySelectorAll("button[aria-expanded]")].find(head => Math.abs(head.getBoundingClientRect().top - edge) < 2)?.querySelector("[title]")?.getAttribute("title") ?? null;
});
async function until(page: any, what: () => Promise<unknown>, want: unknown) {
  for (let tries = 0; tries < 50 && await what() !== want; tries += 1) await page.waitForTimeout(100);
  assert.equal(await what(), want);
}

/** `count` sessions; the `asks`th waits for the person. */
const many = (count: number, asks: number) => Array.from({ length: count }, (_, n) => session(20 + n, `第 ${n + 1} 个会话`, n + 1 === asks ? { waitingYou: true } : {}));
const side = (items: unknown[]) => ({ chat: chat(), resources: { "resource:ownOptions": options(true), "resource:ownSessions": read(items) } });

test("the desktop pages: the files of 改动 and the rows of one's own sessions", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("in a narrow right half the files are in a button; the one picked comes to the top", async t => {
    const { page } = await open(t, dist, scene(five));
    const part = await changes(page);
    assert.equal(await part.getByRole("navigation", { name: "改了哪些文件" }).count(), 0);
    await part.getByRole("button", { name: "6 个文件" }).click();
    const items = page.getByRole("menuitem");
    await items.first().waitFor({ timeout: 5_000 });
    // By name only; the two of one name with the folder over each.
    assert.deepEqual((await items.allInnerTexts()).map((text: string) => text.split("\n")[0]!.trim()), ["own/service.ts", "room.ts", "room/service.ts", "NewPage.tsx", "near.ts", "last.ts"]);
    await items.filter({ hasText: "NewPage.tsx" }).click();
    await until(page, () => top(part), "web/NewPage.tsx");
    assert.equal(await page.getByRole("menuitem").count(), 0);
  });

  await t.test("beside a wide diff the list stands, lights what was picked, and goes along with the person's own scrolling", async t => {
    const { page } = await open(t, dist, scene(five));
    await page.setViewportSize({ width: 2200, height: 800 });
    const part = await changes(page), list = part.getByRole("navigation", { name: "改了哪些文件" });
    await list.waitFor({ timeout: 5_000 });
    assert.equal(await part.getByRole("button", { name: "6 个文件" }).count(), 0);
    assert.equal((await list.boundingBox())!.width, 248);
    // A long line makes the diff scroll sideways; each file's head still ends where the sight does, its count with it.
    const diff = part.getByRole("region", { name: "改了哪些行" });
    assert.equal(await diff.evaluate((list: HTMLElement) => list.scrollWidth > list.clientWidth), true);
    // Only the heads near the screen are drawn.
    assert.deepEqual(await diff.evaluate((list: HTMLElement) => [...new Set([...list.querySelectorAll("button[aria-expanded]")].map(head => Math.round(head.getBoundingClientRect().width) - list.clientWidth))]), [0]);
    const lit = async () => list.locator("[aria-current=true]").getAttribute("title");
    assert.equal(await lit(), "src/own/service.ts");
    await list.getByRole("button", { name: /NewPage\.tsx/ }).click();
    await until(page, () => top(part), "web/NewPage.tsx");
    await until(page, lit, "web/NewPage.tsx");
    // One that is too short to come to the top stays lit all the same, also after a press in the diff that moves nothing.
    await list.getByRole("button", { name: /near\.ts/ }).click();
    await page.waitForTimeout(500);
    assert.equal(await lit(), "web/near.ts");
    await part.getByRole("region", { name: "改了哪些行" }).getByText("line 3", { exact: true }).last().click();
    await page.waitForTimeout(100);
    assert.equal(await lit(), "web/near.ts");
    await part.getByRole("region", { name: "改了哪些行" }).hover();
    // Scrolled by hand: from the top to the very end each file has its turn.
    await page.mouse.wheel(0, -100_000);
    await until(page, lit, "src/own/service.ts");
    await page.mouse.wheel(0, 100_000);
    await until(page, lit, "web/last.ts");
    await page.mouse.wheel(0, -100_000);
    await until(page, lit, "src/own/service.ts");
    await page.mouse.wheel(0, 40 + 30 * 24 + 10);
    await until(page, lit, "src/own/room.ts");
    // Another span begins at its top: the file picked in the last one is not gone to again.
    await list.getByRole("button", { name: /NewPage\.tsx/ }).click();
    await until(page, () => top(part), "web/NewPage.tsx");
    await part.getByRole("region", { name: "改了哪些行" }).hover();
    await page.mouse.wheel(0, -100_000);
    await until(page, lit, "src/own/service.ts");
    const span = part.getByRole("button", { name: /^看哪些改动/ });
    const other = (await span.getAttribute("aria-label"))!.endsWith("这条分支的") ? "还没提交的" : "这条分支的";
    await span.click();
    await page.getByRole("menuitem", { name: other }).click();
    await part.getByRole("button", { name: `看哪些改动：${other}` }).waitFor({ timeout: 5_000 });
    await part.getByRole("region", { name: "改了哪些行" }).waitFor({ timeout: 5_000 });
    await page.waitForTimeout(500);
    assert.equal(await top(part), "src/own/service.ts");
  });

  await t.test("come to from a name in the chat, the file asked for is the lit one, though it cannot come to the top", async t => {
    const edit = { ...step(1), name: "Edit", summary: "Changed", preview: "改了一个文件", detailAvailable: false, changeTotals: { files: 1, added: 3, removed: 0 }, files: [{ path: "web/near.ts", kind: "update", added: 3, removed: 0 }] };
    const answer = { ...words("b", "改好了 `web/near.ts`。"), role: "assistant", phase: "final" };
    const { page } = await open(t, dist, { ...scene(five), chat: chatOf([words("q", "改一下"), edit, answer], [turn()]) });
    await page.setViewportSize({ width: 2200, height: 800 });
    await enter(page, "核对口径");
    await page.getByRole("button", { name: "web/near.ts", exact: true }).click();
    const list = page.getByRole("navigation", { name: "改了哪些文件" });
    await list.waitFor({ timeout: 5_000 });
    await page.waitForTimeout(500);
    assert.equal(await list.locator("[aria-current=true]").getAttribute("title"), "web/near.ts");
  });

  await t.test("with one file there is no list and no button", async t => {
    const { page } = await open(t, dist, scene([five[0]]));
    await page.setViewportSize({ width: 2200, height: 800 });
    const part = await changes(page);
    assert.equal(await part.getByRole("navigation", { name: "改了哪些文件" }).count(), 0);
    assert.equal(await part.getByRole("button", { name: /个文件/ }).count(), 0);
  });

  await t.test("sessions that do not fit are behind one row, whole rows only; the one that waits is never there", async t => {
    const { page } = await open(t, dist, side(many(30, 30)));
    const rows = page.getByRole("navigation", { name: "我的会话" }), more = rows.getByRole("button", { name: /^还有 \d+ 个$/ });
    await more.waitFor({ timeout: 5_000 });
    await rows.getByRole("button", { name: /第 30 个会话 等你/ }).waitFor({ timeout: 5_000 });
    await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).waitFor({ timeout: 5_000 });
    const hidden = async () => Number((await more.innerText()).match(/\d+/)![0]);
    // Both are read at one moment: the room is measured again while the page settles.
    await until(page, () => rows.evaluate((list: Element) => [...list.querySelectorAll("button")].reduce((sum, row) => sum + (/^还有 (\d+) 个$/.test(row.textContent!) ? Number(row.textContent!.match(/\d+/)![0]) : 1), 0)), 30);
    const behind = await hidden();
    // Nothing is cut and nothing is to be scrolled to.
    assert.equal(await rows.evaluate((list: HTMLElement) => list.scrollHeight <= list.clientHeight), true);
    // A taller window has room for more.
    await page.setViewportSize({ width: 1280, height: 1000 });
    await until(page, async () => await hidden() < behind, true);
    await more.click();
    assert.equal(await rows.getByRole("button", { name: /个会话/ }).count(), 30);
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    // Opening one of those keeps it where it is: the same row, not another drawn in its stead, so the keyboard is not thrown off it.
    const names = () => rows.getByRole("button").allInnerTexts();
    const before = await names(), far = rows.getByRole("button", { name: /第 25 个会话/ });
    await far.evaluate((row: any) => { row.same = true; });
    await far.press("Enter");
    await page.getByRole("heading", { name: "第 25 个会话" }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await names(), before);
    assert.equal(await far.evaluate((row: any) => row.same), true);
    // Put back, the one that is open is not among those behind.
    await more.click();
    await far.waitFor({ timeout: 5_000 });
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    await more.click();
    // With few of them all are there and nothing says otherwise.
    await push(page, "resource:ownSessions", read(many(3, 0)));
    await more.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await rows.getByRole("button", { name: /个会话/ }).count(), 3);
  });

  await t.test("names that begin alike lose what they share, and say all of it on the way over", async t => {
    const { page } = await open(t, dist, side([session(1, "在 demo/ 里做一个只有一页的番茄钟网页", { firstWords: "在 demo/ 里做一个只有一页的番茄钟网页\n要能暂停" }), session(2, "在 demo/ 里做一个只有一页的购物清单"), session(3, "核对口径"),
      session(4, "结算页按钮", { firstWords: "把结算页的按钮换个颜色" })]));
    const rows = page.getByRole("navigation", { name: "我的会话" });
    const tomato = rows.getByRole("button", { name: /番茄钟网页/ });
    await tomato.waitFor({ timeout: 5_000 });
    assert.equal(await tomato.getByText("…番茄钟网页", { exact: true }).count(), 1);
    assert.equal(await tomato.getAttribute("title"), "在 demo/ 里做一个只有一页的番茄钟网页\n要能暂停");
    // Named since: the name, and what was said first under it.
    assert.equal(await rows.getByRole("button", { name: /结算页按钮/ }).getAttribute("title"), "结算页按钮\n把结算页的按钮换个颜色");
    assert.equal(await rows.getByText("核对口径", { exact: true }).count(), 1);
  });
});
