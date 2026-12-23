// Built-app regression for the document list (docs/frontend/pages/documents.md): newest change first, the type filter (简报,
// 复盘, 交付报告, …) and the title search are the server's, and type, status and search live in the address (refresh, back,
// a shared link). The fixture service answers the way the real one does (scripts/frontend/fixture/work.mjs documentList).
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const shots = process.env.EVOLOOP_DOCUMENTS_SCREENSHOT_DIR;
const repo = resolve(import.meta.dirname, "../../..");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("document list: order, server filters, search and the address", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { projectId, token } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/common.mjs")).href);
  const { docs, revisionRecord } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/work.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/server.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist")); t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const errors: string[] = [];
  const open = async (width: number, height: number, path = "documents", colorScheme: "light" | "dark" = "light") => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", colorScheme });
    await context.addInitScript(() => { try { localStorage.setItem("evoloop.theme", "system"); } catch { /* no storage on this page */ } });   // The app defaults to 深色 (DEC-058); this test picks the theme through colorScheme, so it asks for 跟随系统.
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    const requests: string[] = [];
    page.on("request", request => { const url = new URL(request.url()); if (url.pathname.endsWith(`/projects/${projectId}/documents`)) requests.push(url.search); });
    await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    if (path === "documents") await page.getByRole("button", { name: "按时间查看" }).click();
    await page.locator("table tbody tr").first().waitFor({ timeout: 15000 });
    return { page, requests };
  };
  // The login lives in memory: a fresh page load (refresh, a pasted address) asks for the token again.
  const load = async (page: Awaited<ReturnType<typeof open>>["page"], path: string | null) => {
    if (path === null) await page.reload(); else await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  };
  const titles = (page: Awaited<ReturnType<typeof open>>["page"]) => page.locator("table tbody tr td:first-child a").allInnerTexts();
  const search = (page: Awaited<ReturnType<typeof open>>["page"]) => page.locator('[aria-label="搜索文档"]:visible').first();
  const kind = (page: Awaited<ReturnType<typeof open>>["page"]) => page.locator('[aria-label="文档类型筛选"]:visible').first();
  const query = (page: Awaited<ReturnType<typeof open>>["page"]) => new URL(page.url()).search;
  // Another type or search is another list: the page shows 正在读取文档 until the server answers, never the last list's rows. When the
  // answer looks like what was there before (the same one row), only the answer itself says the new list is on screen: wait for the
  // request that carries every condition, then for the table to stop being busy, then read it.
  const answered = async (page: Awaited<ReturnType<typeof open>>["page"], conditions: string[], change: () => Promise<unknown>) => {
    const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith(`/projects/${projectId}/documents`)
      && conditions.every(condition => new URL(r.url()).search.includes(condition)));
    await change();
    await response;
    await page.locator('section[aria-label="过程文档"][aria-busy="false"]').waitFor();
  };

  const { page, requests } = await open(1440, 900);
  // Newest change first: the fixture's documents are one hour apart in list order; every row carries its time.
  const all = await titles(page);
  assert.equal(all[0], "本轮需求总图");
  assert.ok(all.length >= 8, `all documents: ${all.join("|")}`);
  assert.equal(await page.locator("table tbody tr td:last-child").filter({ hasText: "待核对" }).count(), 0, "every row has its time");
  assert.equal(requests[0], "?limit=50&status=active", "the default list asks for the 未归档 documents, newest first, nothing else");
  assert.deepEqual(await kind(page).locator("option").allInnerTexts(), ["全部类型", "简报", "复盘", "交付报告", "任务正文", "规范", "讨论", "问题", "其他报告"]);

  // 简报: a type of its own; the server filters and the address says so.
  await kind(page).selectOption("brief");
  await page.waitForFunction(() => document.querySelectorAll("table tbody tr").length === 3);
  assert.deepEqual((await titles(page)).sort(), ["每日简报 2026-11-07", "每日简报 2026-11-09", "每日简报 2026-11-10"]);
  assert.equal(query(page), "?view=time&kind=brief");
  assert.ok(requests.some(request => request.includes("kind=brief")), "the type reached the server");
  // 交付报告 is a relation (a Delivery names the document); 其他报告 is a report that is not one: the two never overlap.
  await kind(page).selectOption("delivery_report");
  await page.waitForFunction(() => document.querySelectorAll("table tbody tr").length === 2);
  const delivered = await titles(page);
  assert.deepEqual([...delivered].sort(), ["试用反馈汇总", "首轮试用报告"].sort());
  await kind(page).selectOption("other_report");
  await page.getByLabel("过程文档").getByText("没有符合条件的文档").waitFor();
  assert.equal(query(page), "?view=time&kind=other_report");

  // Search: sent to the server (it covers every document), joins the type as an intersection, and is written to the address.
  await kind(page).selectOption("all");
  await search(page).fill("对账");
  await page.waitForFunction(() => document.querySelectorAll("table tbody tr").length === 1);
  assert.deepEqual(await titles(page), ["对账规则"]);
  await page.waitForFunction(() => location.search === "?view=time&q=%E5%AF%B9%E8%B4%A6");
  assert.ok(requests.some(request => request.includes("search=%E5%AF%B9%E8%B4%A6")), "the search reached the server");
  assert.equal(requests.filter(request => request.includes("search=")).length, 1, "typing is sent once it rests, not per letter");
  await answered(page, ["kind=spec", "search=%E5%AF%B9%E8%B4%A6"], () => kind(page).selectOption("spec"));
  assert.ok(query(page).startsWith("?view=time&kind=spec&q="), query(page));
  assert.deepEqual(await titles(page), ["对账规则"], "type and search together: the intersection");
  await kind(page).selectOption("brief");
  await page.getByLabel("过程文档").getByText("没有符合条件的文档").waitFor();

  // Back undoes one step at a time; a refresh keeps the conditions.
  await page.goBack();
  await page.waitForFunction(() => location.search === "?view=time&kind=spec&q=%E5%AF%B9%E8%B4%A6");
  assert.equal(await kind(page).inputValue(), "spec");
  await page.goBack();
  await page.waitForFunction(() => location.search === "?view=time&q=%E5%AF%B9%E8%B4%A6");
  assert.equal(await search(page).inputValue(), "对账");
  assert.equal(await kind(page).inputValue(), "all");
  await page.goBack();
  // 按时间查看 is part of the address: back to no condition keeps the time view, 按任务查看 takes it out of the address and back puts it
  // in again, and a pasted address with `view=time` opens the table.
  await page.waitForFunction(() => location.search === "?view=time");
  assert.equal(await search(page).inputValue(), "");
  await page.getByRole("button", { name: "按任务查看" }).click();
  await page.waitForFunction(() => location.search === "");
  await page.getByRole("button", { name: "按时间查看" }).waitFor();
  await page.goBack();
  await page.waitForFunction(() => location.search === "?view=time");
  await page.getByRole("button", { name: "按任务查看" }).waitFor();
  await load(page, "documents?view=time");
  await page.getByRole("button", { name: "按任务查看" }).waitFor();
  await page.locator("table tbody tr").first().waitFor();
  await load(page, "documents?kind=other_report");
  await page.getByLabel("过程文档").getByText("没有符合条件的文档").waitFor();
  await load(page, null);
  await page.getByLabel("过程文档").getByText("没有符合条件的文档").waitFor();
  assert.equal(await kind(page).inputValue(), "other_report");
  await load(page, `documents?kind=brief&status=all&q=${encodeURIComponent("简报")}`);
  await page.waitForFunction(() => document.querySelectorAll("table tbody tr").length === 3);
  assert.equal(await kind(page).inputValue(), "brief");
  assert.equal(await search(page).inputValue(), "简报");
  assert.equal(await page.locator('[aria-label="文档状态筛选"]:visible').first().inputValue(), "all");
  await page.context().close();

  // The old address of the organisation review still works; 390 wide and both colour schemes have no sideways overflow.
  const legacy = await open(1440, 900, "documents?kind=organization_review");
  assert.deepEqual(await titles(legacy.page), ["十一月第一周组织复盘", "每日复盘", "Leader 编制评估（接入后）"]);
  await legacy.page.context().close();
  for (const [width, height] of [[1440, 900], [390, 844]] as const) for (const scheme of ["light", "dark"] as const) {
    const view = await open(width, height, "documents", scheme);
    const overflow = await view.page.evaluate("document.documentElement.scrollWidth - window.innerWidth");
    assert.ok((overflow as number) <= 0, `no sideways overflow at ${width} ${scheme}: ${overflow}`);
    if (shots) await view.page.screenshot({ path: `${shots}/documents-${width}-${scheme}.png` });
    await view.page.context().close();
  }
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const reader = await browser.newPage({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
    await reader.goto(`${fx.base}/p/${projectId}/documents`);
    await reader.getByLabel("访问令牌").fill(token);
    await reader.getByRole("button", { name: "进入", exact: true }).click();
    const daily = reader.getByRole("region", { name: "每天读的" });
    await daily.getByText("两项任务已完成。团队今天开始验收。", { exact: true }).waitFor();
    await daily.getByText("今天有三项任务待接手。先复核新版任务页。", { exact: true }).waitFor();
    const review = daily.locator('[data-daily-card="每日复盘"]');
    const plan = daily.getByRole("article", { name: docs.dailyPlan.title, exact: true });
    const planDraft = revisionRecord(docs.dailyPlan), publishedPlan = revisionRecord(docs.dailyPlan, docs.dailyPlan.oldRev);
    const currentReview = revisionRecord(docs.dailyReview);
    await plan.getByText("这一版是草稿，还没发布", { exact: true }).waitFor();
    await plan.getByText(/正式发布的是/).waitFor();
    assert.deepEqual(await plan.locator("time").evaluateAll(times => times.map(time => time.dateTime)),
      [planDraft.createdAt, publishedPlan.createdAt]);
    assert.equal(await review.locator("time").getAttribute("datetime"), currentReview.createdAt);
    await review.getByText("草稿，这份文档还没发布过", { exact: true }).waitFor();
    if (shots) await reader.screenshot({ path: `${shots}/daily-drafts-${width}.png` });

    const checkPublication = async (doc: typeof docs.dailyPlan | typeof docs.dailyReview, published: boolean) => {
      const current = revisionRecord(doc);
      const reading = reader.locator("[data-document-reading]:visible");
      const state = published ? "已发布" : "未发布";
      const stamp = (iso: string) => reader.evaluate(at => new Date(at).toLocaleString("zh-CN"), iso);
      await reader.getByRole("heading", { name: doc.title, level: 1, exact: true }).waitFor();
      assert.equal(await reading.locator("strong").textContent(), `当前版 · ${state}`);
      assert.equal(await reading.locator("time").getAttribute("datetime"), current.createdAt);
      assert.equal(await reading.locator("[data-tone]").count(), 0, "no document lifecycle badge next to the revision");
      const older = published ? null : publishedPlan;
      const edition = older ? `第 ${older.revisionNumber} 版 · ${await stamp(older.createdAt)}` : null;
      if (edition) {
        const link = reading.getByRole("link", { name: `最近发布版 · ${edition}`, exact: true });
        assert.equal(await link.getAttribute("href"), `/p/${projectId}/documents/${doc.id}?revision=${older!.id}`);
      }
      if (shots) await reader.screenshot({ path: `${shots}/reader-${state}-${width}.png` });
      const panel = reader.getByRole("region", { name: "文档版本、来源与关联" });
      if (!await panel.isVisible()) await reader.getByRole("button", { name: "版本与来源" }).filter({ visible: true }).first().click();
      await panel.getByText(`当前版 · ${state}`, { exact: false }).first().waitFor();
      assert.match(await panel.innerText(), new RegExp(`当前版\\s+${state}`));
      if (edition) assert.ok((await panel.innerText()).includes(edition), "the right panel gives the same edition number and date");
      if (width === 390) {
        if (shots) await reader.screenshot({ path: `${shots}/right-${state}-${width}.png`, animations: "disabled" });
        await reader.getByRole("button", { name: "关闭右栏" }).click();
        await reader.getByRole("button", { name: "打开项目导航" }).click();
      }
      const row = reader.locator(`[data-shell=object-list] [data-document-id="${doc.id}"]:visible`);
      await row.waitFor();
      await row.getByText(doc.title, { exact: true }).waitFor();
      assert.equal(await row.locator("time").getAttribute("datetime"), current.createdAt);
      assert.match(await row.innerText(), new RegExp(`复盘 · ${state}`));
      if (edition) assert.ok((await row.innerText()).includes(`最近发布版 · ${edition}`));
      if (width === 390) {
        if (shots) await reader.screenshot({ path: `${shots}/left-${state}-${width}.png`, animations: "disabled" });
        await reader.getByRole("button", { name: "关闭导航" }).click();
      }
    };
    const follow = async (label: string, action: string, revision: string, standing: string, excerpt: string, check?: () => Promise<void>) => {
      await daily.getByRole("article", { name: label, exact: true }).getByRole("link", { name: action, exact: true }).click();
      await reader.waitForURL(url => url.searchParams.get("revision") === revision);
      await reader.locator("header strong:visible").filter({ hasText: standing }).first().waitFor();
      await reader.getByRole("region", { name: "文档完整正文" }).getByText(excerpt, { exact: false }).first().waitFor();
      await check?.();
      await reader.goBack();
      await daily.waitFor();
    };
    await follow(docs.dailyReview.title, "读这一版草稿", currentReview.id, "当前版 · 未发布", "两项任务已完成");
    await follow(docs.dailyPlan.title, "读这一版草稿", planDraft.id, "当前版 · 未发布", "今天有三项任务待接手", () => checkPublication(docs.dailyPlan, false));
    await follow(docs.dailyPlan.title, "读已发布的那一版", publishedPlan.id, "已发布版 · 较早版本", "上次排程安排了两项验收");

    // A fresh load after this synthetic review is published exercises the third state against the same detail service.
    docs.dailyReview.status = "published";
    try {
      await load(reader, "documents");
      await review.getByText("这一版已发布", { exact: true }).waitFor();
      await review.getByText("两项任务已完成。团队今天开始验收。", { exact: true }).waitFor();
      assert.equal(await review.locator("time").getAttribute("datetime"), currentReview.createdAt);
      if (shots) await reader.screenshot({ path: `${shots}/daily-published-${width}.png` });
      await follow(docs.dailyReview.title, "读全文", currentReview.id, "当前版 · 已发布", "两项任务已完成", () => checkPublication(docs.dailyReview, true));
    } finally {
      docs.dailyReview.status = "draft";
    }
    const groups = reader.getByRole("region", { name: "按任务看" });
    // A Task under a folded milestone shows once that milestone is opened; its row then opens into the card of its documents.
    const folded = groups.locator('ul[aria-label="其余里程碑"] button[aria-expanded="false"]');
    while (await folded.count()) await folded.first().click();
    await groups.locator("li[data-document-task]").filter({ hasText: "右栏信息核对" }).getByRole("button").click();
    const report = groups.getByRole("link", { name: "首轮试用报告" });
    assert.match(await report.getAttribute("href"), /[?]revision=/);
    assert.match(await report.locator("..").innerText(), /验收报告/);
    const loose = reader.getByRole("region", { name: "不属于任何任务的" });
    assert.equal(await loose.getByText("首轮试用报告").count(), 0);
    assert.match(await loose.innerText(), /\d{2}:\d{2}/, "each loose document says when it was written");
    assert.doesNotMatch(await reader.locator("main").innerText(), /固定原件|当前与发布版一致|还没有任务引用/);
    assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await reader.close();
  }
  assert.deepEqual(errors, []);
});
