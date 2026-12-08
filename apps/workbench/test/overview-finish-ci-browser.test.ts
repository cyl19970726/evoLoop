// Built-app regression for three finishing touches of 今天 (Task cfa6c763, reworked in step 5; docs/frontend/pages/overview.md): which brief is today's, the
// figures of 组织自己在处理 as links to the task list narrowed to a phase, and one sentence — one count — for a provider hold in its row of 等你处理的 and in the
// bar above every page. Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; the fixture service answers the rest.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const shots = process.env.EVOLOOP_OVERVIEW_FINISH_SCREENSHOT_DIR;
const repo = resolve(import.meta.dirname, "../../..");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("今天 finish: which brief is today's, the fold of the organisation line, one hold sentence", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { projectId, token, agents } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/common.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/server.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist")); t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];
  const api = `**/api/projects/${projectId}`;
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const doc = (n: number, title: string, updatedDaysAgo: number, kind = "brief") => ({ projectId, id: `e000000${n}-0000-4000-8000-00000000000${n}`, title, kind, status: "published", version: 1,
    currentRevisionId: `e100000${n}-0000-4000-8000-00000000000${n}`, adoptedRevisionId: null, updatedAt: at(updatedDaysAgo), createdAt: at(30) });
  const holdFor = (sessionIds: string[]) => ({ observedAtUtc: at(0), items: [{ projectId, id: "b0000001-0000-4000-8000-000000000001", provider: "codex", state: "held", category: "quota_exhausted", causeSessionId: null,
    causeMessageId: null, reason: "额度", version: 1, openedAt: at(1), releasedAt: null, releasedBy: null, releaseReason: null, releaseSummary: null,
    impact: sessionIds.map(sessionId => ({ sessionId, gatePhase: null, blockedByQuotaFailure: true, queuedMessages: 0 })), queuedMessages: 0 }] });
  const open = async (width: number, height: number, options: { briefs?: Json[]; holds?: Json; path?: string; scheme?: "light" | "dark" } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", colorScheme: options.scheme ?? "light" });
    await context.addInitScript(() => { try { localStorage.setItem("evoloop.theme", "system"); } catch { /* no storage on this page */ } });   // The app defaults to 深色 (DEC-058); this test picks the theme through colorScheme, so it asks for 跟随系统.
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    if (options.briefs) await page.route(`${api}/documents?*`, async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("kind") !== "brief") return route.fallback();
      return route.fulfill({ json: { items: options.briefs, nextCursor: null } });
    });
    if (options.holds) await page.route(`${api}/runtime/provider-holds`, route => route.fulfill({ json: options.holds }));
    await page.goto(`${fx.base}/p/${projectId}${options.path ?? "/overview"}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("#workspace-main").waitFor({ timeout: 15000 });
    return { page, context };
  };

  // ---- 今日简报: today's brief is the one whose title carries today's date, whatever order the list comes in and whenever a revision was made ----
  const dayKey = (days: number) => { const d = new Date(Date.now() - days * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const briefs = [doc(1, `每日简报 ${dayKey(2)}`, 0), doc(2, `每日简报 ${dayKey(0)}`, 3), doc(3, `每日简报（${dayKey(1)}）`, 1)];
  const first = await open(1440, 900, { briefs });
  await first.page.locator("[data-overview-latest-review]").waitFor({ timeout: 15000 });
  const link = first.page.getByRole("link", { name: "打开今天的存档简报" });
  await link.waitFor({ timeout: 15000 });
  assert.equal(await link.getAttribute("href"), `/p/${projectId}/overview?brief=${briefs[1]!.id}`, "today's brief by the date in its title, although its revision is the oldest");
  assert.equal(await first.page.locator("[data-overview-latest-brief]").count(), 0, "the header's 每日简报 link is gone: the brief is on the page");
  assert.ok(await first.page.locator("[data-overview-latest-review]").isVisible(), "最新复盘 stays");
  const rail = first.page.getByRole("navigation", { name: "往日日报" });
  assert.deepEqual(await rail.locator("[data-rail-brief] a").evaluateAll((links: Element[]) => links.map(item => item.getAttribute("href")?.split("brief=")[1])), [briefs[2]!.id, briefs[0]!.id], "the rail lists the earlier briefs by their day, newest first");
  const yesterday = await rail.locator("[data-rail-brief] a").first().innerText();
  // A row is its day as a list writes it (12-07 周一), then the title without the date it repeats.
  assert.match(yesterday.replace(/\s+/g, " "), new RegExp(`^${dayKey(1).slice(5)} 周[一二三四五六日] 每日简报$`));
  assert.doesNotMatch(yesterday, /（）/);
  await first.context.close();
  // An older brief given a new revision today does not become today's brief: today has none, and the latest is the newest day before today.
  const second = await open(1440, 900, { briefs: [briefs[0], briefs[2]] });
  await second.page.locator("[data-rail-brief] a").first().waitFor();
  assert.equal(await second.page.getByRole("link", { name: "打开今天的存档简报" }).count(), 0);
  assert.equal(await second.page.locator("[data-rail-brief] a").first().getAttribute("href"), `/p/${projectId}/overview?brief=${briefs[2]!.id}`);
  await second.context.close();

  const empty = await open(1440, 900, { briefs: [] });
  await empty.page.locator("[data-overview-latest-review]").waitFor({ timeout: 15000 });
  assert.equal(await empty.page.locator("[data-today-rail]").count(), 0, "with no earlier report 往日日报 takes no room in the sidebar");
  assert.equal(await empty.page.locator("[data-overview-latest-review]").count(), 1);
  await empty.context.close();

  const fold = await open(1440, 900, { briefs });
  const foldLine = fold.page.locator("[data-overview-block=organisation]");
  await fold.page.waitForFunction(() => /运行中 \d/.test(document.querySelector("[data-overview-block=organisation] summary")?.textContent ?? ""), null, { timeout: 15000 });
  await foldLine.locator("[data-organisation-toggle]").click(); // the chevron, through its 44px reach
  await foldLine.getByRole("region", { name: "调度动态" }).waitFor();
  assert.equal(new URL(fold.page.url()).pathname, `/p/${projectId}/overview`, "opening the fold does not leave the overview");
  await fold.context.close();

  // ---- one hold, one sentence, one count: four agents stopped ----
  const four = ["lead", "dev", "verify", "design"].map(name => agents[name].sessionId as string);
  const sentenceOf = async (page: Json, selector: string) => (await page.locator(selector).first().innerText()).replace(/\s+/g, " ").trim();
  const many = await open(1440, 900, { briefs, holds: holdFor(four), path: "/overview#waiting" });
  const row = "[data-today-block=waiting] [data-waiting-row=runtime]";
  await many.page.locator(row).first().waitFor({ timeout: 15000 });
  await many.page.waitForFunction(selector => !/，\s*4 个智能体停着/.test(document.querySelector(selector)?.textContent ?? "x"), `${row} [data-waiting-title]`, { timeout: 15000 }).catch(() => undefined);
  const onToday = await sentenceOf(many.page, `${row} [data-waiting-title]`);
  const inBar = await sentenceOf(many.page, "[data-provider-hold-line] [role=status]");
  assert.match(onToday, /4 个智能体停着/, `今天 row: ${onToday}`);
  assert.equal(inBar, onToday, "the bar and the row of 等你处理的 say the same sentence");
  // Several agents: the row is not a link; the four agents are listed under it, and the bar's 去处理 leads to this row.
  assert.equal(await many.page.locator(`${row} [data-waiting-link]`).count(), 0);
  assert.equal(await many.page.locator(`${row} [data-hold-agents] a`).count(), 4, "the rows under the hold are the agents the sentence counts");
  assert.equal(await many.page.locator("[data-provider-hold-link]").getAttribute("href"), `/p/${projectId}/overview#waiting-runtime`);
  if (shots) await many.page.screenshot({ path: `${shots}/today-hold-four-1440-light.png` });
  await many.context.close();
  // One affected agent: the sentence says its name, in both places alike, and the row opens that agent.
  const lone = await open(1440, 900, { briefs, holds: holdFor([agents.lead.sessionId]), path: "/overview#waiting" });
  await lone.page.locator(row).first().waitFor({ timeout: 15000 });
  await lone.page.waitForFunction(selector => !/，\s*1 个智能体停着/.test(document.querySelector(selector)?.textContent ?? "x"), `${row} [data-waiting-title]`, { timeout: 15000 }).catch(() => undefined);
  const loneToday = await sentenceOf(lone.page, `${row} [data-waiting-title]`);
  const loneBar = await sentenceOf(lone.page, "[data-provider-hold-line] [role=status]");
  assert.doesNotMatch(loneToday, /等 \d+ 个/, loneToday);
  assert.ok(!/1 个智能体停着/.test(loneToday), `a single agent is named: ${loneToday}`);
  assert.equal(loneBar, loneToday, "one agent: the same sentence in the bar and in the row");
  assert.match(await lone.page.locator(`${row} [data-waiting-link]`).getAttribute("href") ?? "", new RegExp(`/sessions\\?session=owned%3A${agents.lead.sessionId}`));
  await lone.context.close();

  // ---- screenshots and no horizontal overflow, both widths, both schemes ----
  for (const [width, height] of [[1440, 900], [390, 844]] as const) for (const scheme of ["light", "dark"] as const) {
    const view = await open(width, height, { briefs, holds: holdFor(four), scheme });
    await view.page.getByRole("link", { name: "打开今天的存档简报" }).waitFor({ timeout: 15000 });
    await view.page.waitForFunction(() => /运行中 \d/.test(document.querySelector("[data-overview-block=organisation] summary")?.textContent ?? ""), null, { timeout: 15000 });
    await view.page.waitForTimeout(600);
    const overflow = await view.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `${width}px ${scheme}: horizontal overflow ${overflow}`);
    assert.equal(await view.page.getByRole("button", { name: "重新读取" }).count(), 1, "the icon-only 重新读取 keeps its name");
    if (shots) await view.page.screenshot({ path: `${shots}/today-${width}-${scheme}.png` });
    await view.context.close();
  }
  assert.deepEqual(errors, []);
});
