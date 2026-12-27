// Built-app regression: the ··· menu of an agent's page below 1100. The page scrolls as one there, and scrolls by itself to keep the composer in
// view while what stands above it is still being read. The menu hangs from the header and holds the scrolling: a page that moved under an open menu
// took it off the screen, with no way to scroll back (CI run 52069864010).
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

const viewport = { width: 390, height: 840 };

/** An agent's page on a phone's width, drawn except for one read: until where its Task stands is in, the 现在在做 card says so in a line; then it
 *  draws the steps and pushes what is under it, the composer too, down. `answer` lets that read go and waits until the page has taken it in. */
async function openWaiting(t: TestContext, size = viewport) {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId, agentKey } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: size, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
  page.setDefaultTimeout(15_000);
  const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
  let letGo!: () => void;
  const held = new Promise<void>(done => { letGo = done; }), read = /\/work-management\/tasks\/[^/?]+(\?|$)/;
  await page.route(read, async (route: any) => { await held; await route.fallback(); });

  await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("verify"))}`);
  await page.getByLabel("访问令牌").fill(token);
  const reading = page.locator("[data-now-card]").filter({ visible: true }).first().getByText("正在读任务走到哪一步…");
  // The card says that it is reading a moment before it asks.
  await Promise.all([page.waitForRequest(read), reading.waitFor(), page.getByRole("button", { name: "进入", exact: true }).click()]);
  // The box has read that its words can go into this Turn: with that nothing on the page is still being read but what is held back.
  await page.locator(".session-composer-host[data-other=steer]").waitFor();
  // Below 1100 the page has measured itself: it gave the conversation its height, and moved to the composer.
  const measured = () => page.waitForFunction(() => !!document.querySelector<HTMLElement>("[data-talk-panel]")?.style.height);
  if (size.width < 1100) await measured();

  const painted = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const place = async () => {
    const scrolled: number = await page.locator(".agent-page").evaluate((node: Element) => node.scrollTop);
    const talk = await page.locator("[data-talk-panel]").boundingBox(), composer = await page.locator(".session-composer-host").boundingBox();
    return { scrolled, above: Math.round(talk.y + scrolled), composerEnd: composer.y + composer.height };
  };
  const answer = async () => {
    await painted();
    const before = await place();
    letGo();
    await reading.waitFor({ state: "detached" });
    await painted();
    const after = await place();
    assert.ok(after.above > before.above, `what stands above the conversation grew: ${before.above} then ${after.above}`);
    return { before, after };
  };
  const item = page.getByRole("menuitem", { name: /运行环境与诊断/ });
  /** On the screen, and it opens what it says. */
  const works = async () => {
    const box = await item.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= viewport.height, `运行环境与诊断 is on the screen: it stands at ${box.y}`);
    await item.click();
    await page.locator("[data-agent-diagnostics]").filter({ visible: true }).first().waitFor();
    assert.deepEqual(errors, []);
  };
  return { page, errors, answer, measured, item, works, dots: page.locator("[data-agent-menu]").filter({ visible: true }).first() };
}

for (const how of ["a press", "the keyboard"] as const)
  test(`the ··· menu opened by ${how} stays on the screen when what stands above the composer grows`, { skip }, async t => {
    const { answer, dots, item, works } = await openWaiting(t);
    if (how === "a press") await dots.click(); else await dots.press("Enter");
    await item.waitFor();
    const { before, after } = await answer();
    assert.equal(after.scrolled, before.scrolled, "the page stays where it is under an open menu");
    await works();
  });

test("the ··· menu open while the window is made narrower than 1100 stays on the screen", { skip }, async t => {
  const { page, measured, answer, dots, item, works } = await openWaiting(t, { width: 1280, height: 840 });
  await dots.click();
  await item.waitFor();
  await page.setViewportSize(viewport);
  await measured();
  const { before, after } = await answer();
  assert.deepEqual([before.scrolled, after.scrolled], [0, 0], "the page stays where it is under an open menu");
  await works();
});

test("with no menu open, the page still moves to keep the whole composer in view when what stands above it grows", { skip }, async t => {
  const { errors, answer } = await openWaiting(t);
  const { before, after } = await answer();
  assert.ok(after.scrolled > before.scrolled, `the page moved on: ${before.scrolled} then ${after.scrolled}`);
  assert.ok(after.composerEnd <= viewport.height + 1, `the composer ends at ${after.composerEnd}`);
  assert.deepEqual(errors, []);
});

test("once the ··· menu is closed again, the page moves to keep the composer in view as before", { skip }, async t => {
  const { page, errors, answer, dots, item } = await openWaiting(t);
  await dots.click();
  await item.waitFor();
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "detached" });
  const { before, after } = await answer();
  assert.ok(after.scrolled > before.scrolled, `the page moved on: ${before.scrolled} then ${after.scrolled}`);
  assert.ok(after.composerEnd <= viewport.height + 1, `the composer ends at ${after.composerEnd}`);
  assert.deepEqual(errors, []);
});

/** The agent's page reached from another page of the app, so that Back has somewhere in the app to go: visited pages stay mounted, hidden. */
async function arriveFromDocuments(t: TestContext) {
  const opened = await openWaiting(t, { width: 1280, height: 840 });
  const { page } = opened;
  const { projectId } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const agent = new URL(page.url()).pathname + new URL(page.url()).search;
  const follow = (to: string) => page.evaluate((address: string) => { const link = document.createElement("a"); link.href = address; document.body.append(link); link.click(); link.remove(); }, to);
  const shown = (section: string) => page.locator(`[data-page-key^="${section}:"]:not([hidden])`).waitFor();
  await follow(`/p/${projectId}/documents`); await shown("documents");
  await follow(agent); await shown("sessions");
  /** Back to the page before: nothing of the agent's page is left over it, and that page can be used. */
  const back = async (left: any) => {
    await page.goBack(); await shown("documents");
    await left.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).pointerEvents), "auto", "the page gone back to takes presses");
  };
  return { ...opened, back, shown, follow, agent, documents: `/p/${projectId}/documents` };
}

test("the ··· menu does not stay over the page gone back to", { skip }, async t => {
  const { page, errors, dots, item, back, shown } = await arriveFromDocuments(t);
  await dots.click();
  await item.waitFor();
  await back(page.getByRole("menu"));
  await page.goForward(); await shown("sessions");
  assert.equal(await page.getByRole("menu").count(), 0, "it is not open again on return");
  await dots.click(); await item.waitFor();
  assert.deepEqual(errors, []);
});

test("the dialog opened from ··· does not stay over the page gone back to", { skip }, async t => {
  const { page, errors, dots, back, shown } = await arriveFromDocuments(t);
  await dots.click();
  await page.getByRole("menuitem", { name: /关闭这个智能体|归档与归类/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await back(dialog);
  await page.goForward(); await shown("sessions");
  assert.equal(await page.getByRole("dialog").count(), 0, "it is not open again on return");
  assert.deepEqual(errors, []);
});
