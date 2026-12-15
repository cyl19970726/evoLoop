// The Task's own page after the design drawing (docs/frontend/pages/tasks.md 中间、右栏; tools/design-canvas WorkE): chips and the title, the step bar
// 承接 → 进行 → 交付 → 验收 placed from the real phase, 完成条件 as a checklist without made-up ticks, 关闭后下一步 from the prerequisite records, the
// progress timeline ending in the step in progress, and the right column's 承接, 里程碑 and 关联文档 cards; and what each says when its answer is not read.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE (EVOLOOP_BROWSER_TEST_REQUIRED=1 in CI). Fixture only (fixture/work.mjs), with a
// few answers rewritten in the browser for the unread and due-date cases.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("the task page draws its head, step bar, checklist, timeline and right column from what it read, and says what it did not read", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks, nowTasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  const page = await context.newPage(); const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const open = async (task: { id: string; title: string }) => {
    await page.goto(`${fixture.base}/p/${projectId}/tasks/${task.id}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: task.title }).waitFor();
    // Everything below the pictures sits behind the page's last line (the canvas drawing of 任务); the diagnostics inside it are folded again.
    await page.locator("[data-task-more] > summary").click();
    await page.locator("[data-task-diagnostics] > summary").click();
    return page.locator(`[data-task-page="${task.id}"]`);
  };
  const side = (taskId: string) => page.getByRole("complementary", { name: "右栏" }).locator(`[data-task-facts="${taskId}"]`);

  // (a) awaiting acceptance: the head, the bar on 验收, three unticked conditions and the timeline ending in the step in progress
  let main = await open(tasks.t1);
  const chips = main.locator("[data-task-chips]");
  // The chip says the task's own state until the work arrangement is read, then its phase: wait for the phase before reading the head.
  await chips.locator('[data-task-chip="state"]').filter({ hasText: "待验收" }).waitFor();
  assert.equal(await chips.locator('[data-task-chip="state"]').innerText(), "待验收");
  await chips.locator('[data-task-chip="milestone"]').filter({ hasText: "首个可用版本" }).waitFor();
  await chips.locator('[data-task-chip="duty"]').waitFor();
  assert.match((await chips.locator('[data-task-chip="milestone"]').innerText()).replace(/\s+/g, " "), /首个可用版本，12-02/, "the milestone by its short name, comma then its due date in numerals (design drawing WorkE)");
  // 承接 → 验收 under the title: the agent that holds the task (avatar, name, a link into its conversation) and who accepts it; an empty side says so.
  const handoff = main.locator("[data-task-handoff]");
  const holderSide = handoff.locator('a[data-handoff-side="holder"]');
  await holderSide.getByText("前端实现").waitFor();
  assert.match(await holderSide.getAttribute("href") ?? "", /\/sessions\?session=/);
  assert.equal(await holderSide.locator("[data-avatar=agent][data-tone]").count(), 1, "the holder is drawn as an agent, in its duty's colour");
  assert.equal(await handoff.locator('[data-icon="arrow-right"]').evaluate((arrow: Element) => arrow.getBoundingClientRect().width), 20, "a 20px arrow between the two sides");
  assert.match((await handoff.locator('[data-handoff-side="acceptor"]').innerText()).replace(/\s+/g, " "), /^验收 /);
  const steps = main.locator("[data-task-steps]");
  await page.waitForFunction(() => document.querySelector("[data-task-steps]")?.getAttribute("data-task-steps") === "3");
  assert.equal(await steps.getByRole("list").getAttribute("aria-label"), "进度：验收，第 4 步，共 4 步");
  assert.deepEqual(await steps.locator("li").evaluateAll(items => items.map(item => item.getAttribute("data-state"))), ["done", "done", "done", "current"]);
  assert.match(await steps.innerText(), /第 1 份/);
  // 怎样算做成: the conditions numbered one per line, the last verdict as a sentence above them, and no 过了 / 没过 that no record says.
  const conditions = main.locator("[data-task-acceptance]");
  assert.equal(await conditions.locator("[data-condition-count]").getAttribute("data-condition-count"), "3");
  assert.equal(await conditions.locator("[data-condition-count] > [data-condition-number]").count(), 3);
  assert.match(await conditions.locator("[data-condition-summary]").innerText(), /^3 条 · /);
  assert.equal(await conditions.locator("input[type=checkbox], [aria-checked]").count(), 0, "no condition is ticked: no record says which one is met");
  assert.doesNotMatch(await conditions.innerText(), /过了|没过/, "no per-condition result is made up");
  assert.match(await conditions.locator("[data-condition-verdict]").innerText(), /第 1 次交付在等验收/);
  assert.doesNotMatch(await conditions.innerText(), /\d+ \/ \d+/, "no made-up met / total count");
  // 现在卡在谁手里, the breadcrumb and 谁交给谁 above it
  assert.match(await main.locator("[data-task-trail]").innerText(), /目标：[\s\S]*里程碑：首个可用版本 · 12-02[\s\S]*本任务/);
  await main.locator('[data-task-brief="open"] [data-task-responsibility]').waitFor();
  assert.deepEqual(await main.locator("[data-relay-step]").evaluateAll(items => items.map(item => item.getAttribute("data-relay-mark"))), ["done", "done", "done", "now", "todo"]);
  assert.match(await main.locator('[data-relay-mark="now"] [data-relay-mark-text]').innerText(), /^现在在这/);
  const timeline = main.locator("[data-task-timeline]");
  await timeline.locator('[data-progress-event="revision"]').first().waitFor();
  const events = await timeline.locator("ol > li").evaluateAll(items => items.map(item => ({ text: item.textContent ?? "", current: item.getAttribute("aria-current") })));
  assert.match(events[0]!.text, /新建了任务/);
  assert.ok(events.some(item => /交付了第 1 份成果/.test(item.text)));
  assert.deepEqual(events.at(-1), { text: events.at(-1)!.text, current: "step" });
  assert.match(events.at(-1)!.text, /等待验收[\s\S]*等指定验收者/);
  // the right column: who holds it (avatar, name, state chip), the milestone card, related documents as rows with tiles
  const facts = side(tasks.t1.id);
  const holder = facts.getByRole("region", { name: "谁在做" });
  await holder.locator("[data-task-agent] [data-who-status]").waitFor();
  assert.match(await holder.innerText(), /前端实现/);
  assert.equal(await holder.locator("[data-avatar=agent]").evaluate((avatar: HTMLElement) => avatar.getBoundingClientRect().width), 36, "36px on the right column, as drawn");
  assert.equal(await holder.locator("[data-avatar=agent] [data-presence]").count(), 0, "no state dot: the sentence under the name says the state");
  const milestone = facts.locator("[data-task-milestone]");
  // The fixture's milestone has a due date (12-02): the card names it and draws the track; the dated cases with exact days are (c) and (c2) below.
  await milestone.getByText(/定下$/).waitFor(); // the day it was set comes from the stage records, read after the task's own facts
  assert.match(await milestone.innerText(), /首个可用版本[\s\S]*定下[\s\S]*12-02/, "the name alone, then the due date under the track (design drawing WorkE)");
  assert.equal(await milestone.locator('[data-figure="meter"]').getAttribute("class").then(value => /border-dashed/.test(value ?? "")), false, "a due date and a start: a real track");
  const documents = facts.getByRole("region", { name: "文档", exact: true });
  assert.ok(await documents.locator(".tone-tile").count() >= 3, "each related document has its tile");

  // 任务表格中档收起"创建时间"列后 (COLUMN_FLOOR/MEDIUM_HEADERS, TaskTable.tsx) that date is only explicit here, in
  // 历史's own 修订时间线 section (TaskHistoryTab.tsx) — the first revision (version 1, rows sorted ascending) is
  // when the task was created, now said in words next to the section's own count, not left for a reader to infer
  // from "第 1 版" alone.
  await main.getByRole("tab", { name: /^历史/ }).click();
  await main.getByRole("heading", { name: "修订时间线" }).waitFor();
  assert.match(await main.locator("h2", { hasText: "修订时间线" }).locator("xpath=following-sibling::span[1]").innerText(), /^\d+ 个修订 · 创建于 /);

  // (b) another phase: 返工 is back on 进行
  main = await open(nowTasks.a);
  await page.waitForFunction(() => document.querySelector("[data-task-steps]")?.getAttribute("data-task-steps") === "1");
  assert.equal(await main.locator("[data-task-steps]").getByRole("list").getAttribute("aria-label"), "进度：进行，第 2 步，共 4 步");
  // and a closed task is past all four
  main = await open(nowTasks.g);
  await page.waitForFunction(() => document.querySelector("[data-task-steps]")?.getAttribute("data-task-steps") === "4");
  assert.equal(await main.locator('[data-progress-event="now"]').count(), 0, "a closed task has no step in progress");

  // (c) a due date read: the milestone's track runs from the day it was set to it, with the days left beside
  const due = new Date(Date.now() + 9 * 86_400_000);
  const dueOn = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
  const withDue = async (route: import("playwright-core").Route) => {
    const response = await route.fetch(); const value = await response.json();
    await route.fulfill({ response, json: value.stage ? { ...value, stage: { ...value.stage, dueOn } } : value });
  };
  await page.route(`**/work-management/tasks/${tasks.t1.id}`, withDue);
  main = await open(tasks.t1);
  await side(tasks.t1.id).locator("[data-milestone-days='9']").waitFor();
  await side(tasks.t1.id).locator("[data-task-milestone]").getByText(/定下$/).waitFor();
  assert.match(await side(tasks.t1.id).locator("[data-task-milestone]").innerText(), new RegExp(`定下[\\s\\S]*还有 9 天[\\s\\S]*${dueOn.slice(5)}`));
  assert.match(await side(tasks.t1.id).locator('[data-task-milestone] [data-figure="meter"]').getAttribute("aria-label") ?? "", /定下到 .+ 到期.*还有 9 天/);
  await page.unroute(`**/work-management/tasks/${tasks.t1.id}`, withDue);
  // (c2) no due date registered: said in words, with a dashed track and not an empty bar
  const withoutDue = async (route: import("playwright-core").Route) => {
    const response = await route.fetch(); const value = await response.json();
    await route.fulfill({ response, json: value.stage ? { ...value, stage: { ...value.stage, dueOn: null } } : value });
  };
  await page.route(`**/work-management/tasks/${tasks.t1.id}`, withoutDue);
  main = await open(tasks.t1);
  await side(tasks.t1.id).locator("[data-milestone-days='none']").waitFor();
  assert.match(await side(tasks.t1.id).locator("[data-task-milestone]").innerText(), /首个可用版本[\s\S]*没有登记到期日/);
  assert.equal(await side(tasks.t1.id).locator('[data-task-milestone] [data-figure="meter"]').getAttribute("class").then(value => /border-dashed/.test(value ?? "")), true, "no due date: a dashed track, not an empty bar");
  await page.unroute(`**/work-management/tasks/${tasks.t1.id}`, withoutDue);
  // t1 has no open task waiting on it and the list is read whole: no 关闭后下一步 at all
  assert.equal(await main.locator("[data-task-after]").count(), 0);
  // The rail's own 未关闭 index backs this reading, so a reread it fails (keeping its earlier, complete answer cached)
  // must stop the section from vanishing as if nothing-waits were freshly confirmed: it says the answer is stale instead (B25).
  // 404 (not 500): a 5xx is retried a couple of times by this app's own query client (shared/query.ts), which would mask
  // a single failed attempt by quietly succeeding on retry.
  await page.route(`**/work-management/index*`, route => route.fulfill({ status: 404, json: { message: "fixture failure" } }), { times: 1 });
  await page.getByRole("button", { name: "重新读取列表" }).click();
  await main.locator('[data-task-after="partial"]').waitFor();
  assert.match(await main.locator("[data-task-after]").innerText(), /已读到的未完成任务里没有在等它的[\s\S]*最近一次重新读取失败，这是上次读回的，当前待核对/);
  await page.unroute(`**/work-management/index*`);
  // t4 lists t2 as its prerequisite: t2's page names it, without making up an order
  main = await open(tasks.t2);
  const after = main.locator("[data-task-after]");
  await after.locator(`[data-dependent="${tasks.t4.id}"]`).waitFor();
  assert.match(await after.innerText(), /关闭后下一步[\s\S]*日程提醒接入[\s\S]*受阻/);
  assert.doesNotMatch(await after.innerText(), /第 \d+ 步/, "no order is made up");

  // (d) the current work arrangement and the revisions are not read: nothing is placed or drawn as empty, the page says so
  const fail = (route: import("playwright-core").Route) => route.fulfill({ status: 500, json: { error: "fixture failure" } });
  await page.route(`**/work-management/tasks/${nowTasks.b.id}`, fail);
  await page.route(`**/tasks/${nowTasks.b.id}/revisions`, fail);
  main = await open(nowTasks.b);
  await main.locator("[data-task-steps-caption]").getByText("进度未读到：当前工作安排暂不可读取。").waitFor();
  assert.equal(await main.locator("[data-task-steps]").getAttribute("data-task-steps"), "unread");
  assert.equal(await main.locator("[data-task-steps]").getByRole("list").getAttribute("aria-label"), "进度：没有读到，共 4 步");
  assert.equal(await main.locator('[data-task-steps] li[data-state="done"], [data-task-steps] li[data-state="current"]').count(), 0);
  await main.locator("[data-progress-unread]").getByText(/没有读到修订历史/).waitFor();
  assert.match(await main.locator('[data-progress-now="unread"]').innerText(), /现在走到哪一步没有读到/);
  assert.match(await side(nowTasks.b.id).locator("[data-task-milestone]").innerText(), /里程碑没有读到/);
  await page.unroute(`**/work-management/tasks/${nowTasks.b.id}`, fail); await page.unroute(`**/tasks/${nowTasks.b.id}/revisions`, fail);

  // the other layers stay one tab away
  for (const name of ["依据与影响", "交付与使用", "运行与关联", "历史", "任务操作"]) assert.equal(await main.getByRole("tab", { name: new RegExp(`^${name}`) }).count(), 1);

  // (e) the task record itself comes back short the fields the page reads with no guard (`task.version`,
  // `currentRevisionId`, `revision`): said as 没读到 (task 9e45cd20's D3), not thrown where the page first reads one of them.
  const malformed = (route: import("playwright-core").Route) => route.fulfill({ status: 200, json: { task: { id: tasks.t3.id } } });
  await page.route(`**/api/projects/${projectId}/tasks/${tasks.t3.id}`, malformed);
  await page.goto(`${fixture.base}/p/${projectId}/tasks/${tasks.t3.id}`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("alert").getByText("任务读取失败").waitFor();
  assert.match(await page.getByRole("alert").innerText(), /任务记录没读到/);
  await page.unroute(`**/api/projects/${projectId}/tasks/${tasks.t3.id}`, malformed);

  // (f) 关联文档's own per-document read (TaskFacts.tsx's DocumentFacts) comes back 200 but is not the document
  // asked for: said as 没读到 (same reasoning as (e)), not left on "正在读取…" forever — there was nothing here to
  // catch that shape before (task-completion-boundary-browser.test.ts's own fixture hit this the same way).
  const { docs } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const malformedDocument = (route: import("playwright-core").Route) => route.fulfill({ status: 200, json: { items: [], nextCursor: null } });
  await page.route(`**/api/projects/${projectId}/documents/${docs.taskBody.id}`, malformedDocument);
  main = await open(tasks.t1);
  const contentRow = side(tasks.t1.id).locator('[data-document-relation="content"]');
  // The task's own text is named by what it is, so the row stays 任务正文 whether or not its title is read, never 正在读取 forever.
  await contentRow.getByText("任务正文").waitFor();
  await page.waitForTimeout(300);
  assert.doesNotMatch(await contentRow.innerText(), /正在读取/);
  await page.unroute(`**/api/projects/${projectId}/documents/${docs.taskBody.id}`, malformedDocument);

  assert.deepEqual(errors, []);
});

test("the head, the checklist and the right column fit 390 without sideways scrolling", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", reducedMotion: "reduce" })).newPage();
  await page.goto(`${fixture.base}/p/${projectId}/tasks/${tasks.t1.id}`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: tasks.t1.title }).waitFor();
  await page.locator('[data-relay-mark="now"]').waitFor();
  // 谁交给谁 keeps its five cards their width and scrolls inside its own strip; the page itself does not scroll sideways.
  assert.equal(await page.locator("[data-task-relay] ol").evaluate(node => node.parentElement!.scrollWidth > node.parentElement!.clientWidth), true, "the relay strip scrolls on its own at 390");
  await page.locator("[data-task-more] > summary").click();
  await page.locator("[data-task-timeline] ol > li").first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, "no sideways scroll at 390");
  await page.getByRole("button", { name: "任务信息" }).click();
  await page.getByRole("dialog").locator("[data-task-milestone]").waitFor();
  assert.equal(await page.getByRole("dialog").evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, "the right column fits the sheet");
});

test("the reading column follows the Task and keeps both pictures on its pinned revision", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const doc = "38000000-0000-4000-9000-000000000101", rev = "38000000-0000-4000-9000-000000000102";
  const asset = { mediaType: "image/png", size: 68, base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII=" };
  const assets = ["current", "target"].map(side => ({ ...asset, path: side + "/view.png" }));
  const revision = { projectId, documentId: doc, id: rev, format: "html", entrypoint: "index.html", assetsManifest: assets };
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route(`**/api/projects/${projectId}/tasks/${tasks.t1.id}`, async route => {
      const response = await route.fetch(), detail = await response.json();
      detail.revision.visualEvidence = { affectsInterface: true, documents: [{ documentId: doc, revisionId: rev }] };
      await route.fulfill({ response, json: detail });
    });
    await page.route(`**/documents/${doc}/revisions/${rev}`, route => route.fulfill({ json: revision }));
    await page.route(`**/documents/${doc}/revisions/${rev}/original`, route => route.fulfill({ json: { status: "available", revision, assets, body: "<p>对照</p>" } }));
    await page.goto(`${fixture.base}/p/${projectId}/tasks/${tasks.t1.id}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    const intro = page.locator("[data-task-intro]");
    const visuals = page.locator("[data-task-visuals]");
    await visuals.getByRole("img", { name: "目标图" }).waitFor();
    assert.deepEqual(await intro.getByRole("heading", { level: 2 }).allTextContents(), ["为什么做", "怎么来的", "怎样算做成"]);
    // The canvas order: breadcrumb and title, 现在卡在谁手里, 谁交给谁, the three rows, 现在和目标, then the one closing line.
    const order = await page.evaluate(() => ["[data-task-trail]", "[data-task-brief]", "[data-task-relay]", "[data-task-intro]", "[data-task-visuals]", "[data-task-more]"]
      .map(selector => document.querySelector(selector)!.getBoundingClientRect().top));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>("[data-task-visuals] img")).filter(img => img.complete && img.naturalWidth > 0).length === 2);
    assert.deepEqual(await visuals.locator("[data-visual-side]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-visual-side"))), ["current", "target"]);
    assert.deepEqual(await visuals.locator("img").evaluateAll(nodes => nodes.map(node => (node as HTMLImageElement).naturalWidth)), [1, 1]);
    // Two big cards of one height, side by side on a wide screen.
    const frames = await visuals.locator("[data-visual-frame]").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(box => ({ top: box.top, height: box.height })));
    assert.equal(frames[0]!.height, 220); assert.equal(frames[1]!.height, 220);
    if (width === 1440) assert.equal(frames[0]!.top, frames[1]!.top, "side by side at 1440");
    assert.doesNotMatch(await intro.innerText(), /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i);
    assert.equal(await page.locator("[data-task-body]").isVisible(), false, "the full text waits behind the page's last line");
    await page.locator("[data-task-more] > summary").click();
    assert.ok(await page.locator("[data-task-body]").isVisible());
    assert.ok(await intro.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page.close();
  }
});

test("awaiting delivery stays with the executor and condition notes agree with prose and mixed lists", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const task = tasks.t6;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const sentences = ["说明现状。", "提出建议。", "注明回看时间。"];
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    // Legacy prose and prose followed by a list are both one condition.
    const acceptance = width === 1440 ? sentences.join("") : "先核对固定报告。\n\n" + sentences.map(line => "- " + line).join("\n");
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route(`**/work-management/tasks/${task.id}`, async route => {
      const response = await route.fetch(), work = await response.json();
      assert.equal(work.phase, "awaiting_delivery");
      assert.equal(work.delivery, null);
      await route.fulfill({ response, json: { ...work, latestRun: { runId: "38000000-0000-4000-9000-000000000103", state: "completed" } } });
    });
    await page.route(`**/api/projects/${projectId}/tasks/${task.id}`, async route => {
      const response = await route.fetch(), detail = await response.json();
      detail.task.acceptance = detail.revision.acceptance = acceptance;
      detail.proposal = { ...detail.proposal, completionBoundary: "delivered" };
      await route.fulfill({ response, json: detail });
    });
    await page.goto(`${fixture.base}/p/${projectId}/tasks/${task.id}`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    const intro = page.locator("[data-task-intro]");
    const current = page.getByRole("list", { name: "任务接力" }).locator('[aria-current="step"]');
    await current.waitFor();
    const conditions = intro.locator("[data-task-acceptance]");
    assert.deepEqual({
      current: await current.getAttribute("data-relay-step"),
      washed: await current.evaluate(node => node.classList.contains("tone-wash")),
      what: await current.innerText(),
      items: await conditions.locator("[data-condition-count] > [data-condition-number]").count(),
      count: await conditions.locator("[data-condition-count]").count(),
      verdict: await conditions.locator("[data-condition-verdict]").innerText(),
      boundary: await conditions.locator("[data-condition-boundary]").count(),
    }, {
      current: "执行", washed: true, what: (await current.innerText()), items: 1,
      count: 1, verdict: "还没有交付，也还没有验收。", boundary: 0,
    }, `first open at ${width}px`);
    assert.match(await current.innerText(), /现在在这[\s\S]*交出成果/);
    await page.close();
  }
});

test("the task page keeps unchanged condition results after closure and folds only changed results", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { tasks, nowTasks, projection, taskDetail, docs } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const report = `/p/${projectId}/documents/${docs.report.id}?revision=${docs.report.rev}`;
  const results = [
    { number: 1, condition: "打开工作台。", result: "passed" },
    { number: 2, condition: "核对任务列表。", result: "passed" },
    { number: 3, condition: "读完交付物。", result: "failed", reason: `交付正文无法读回。详见[固定报告](http://127.0.0.1:4318${report})。` },
    { number: 4, condition: "核对手机布局。", result: "notChecked" },
  ];
  for (const width of [1440, 390]) {
    for (const view of ["current", "closed", "changed", "legacy", "long", "mixed", "whole"] as const) {
      const closed = view === "closed" || view === "long" || view === "mixed" || view === "whole";
      const task = closed ? tasks.t7 : tasks.t1;
      const long = { number: 1, condition: "阅读固定报告并逐项核对。".repeat(50), result: "passed" };
      const recorded = view === "long" ? [long] : view === "mixed"
        ? results.map(item => ({ ...item, result: item.number === 4 ? "notChecked" : "passed", reason: undefined }))
        : results;
      const currentRevision = "13000000-0000-4000-8000-000000000002";
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
      await page.route(`**/api/projects/${projectId}/tasks/${task.id}`, async route => {
        const response = await route.fetch(), detail = await response.json();
        const numbered = recorded.map(item => `${item.number}. ${item.condition}`).join("\n");
        const current = view === "mixed" || view === "whole" ? numbered + "\n\n原图另附。" : numbered;
        const reviewedRevision = detail.revision.id;
        detail.task.acceptance = detail.revision.acceptance = view === "changed" ? current.replace("读完交付物", "核对新版交付物") : current;
        if (closed || view === "changed") {
          detail.task.currentRevisionId = detail.revision.id = currentRevision;
          detail.task.version = ++detail.revision.version;
        }
        if (closed) {
          detail.task.state = detail.revision.state = "done";
          detail.deliveries = taskDetail(nowTasks.g).deliveries.map((delivery: { id: string }) => ({ ...delivery, taskId: task.id }));
        }
        const delivery = detail.deliveries.at(-1);
        detail.observations = [{ projectId, id: "13000000-0000-4000-8000-000000000001", taskId: task.id,
          deliveryId: delivery.id, observer: "reviewer", observerKind: "agent", result: closed ? "used" : "failed", reason: closed ? "可关闭" : "整体未通过",
          evidence: "尝试读交付物。", actorId: "reviewer", createdAt: delivery.createdAt,
          ...(view !== "legacy" ? { conditionReview: {
            taskRevisionId: reviewedRevision,
            ...(view === "mixed" ? { format: "perCondition" } : {}),
            results: view === "whole" ? [{ number: 1, condition: current, result: "notChecked" }] : recorded,
          } } : {}) }];
        await route.fulfill({ response, json: detail });
      });
      if (closed || view === "changed") {
        const work = projection(task);
        await page.route(`**/work-management/tasks/${task.id}`, route => route.fulfill({ json: {
          ...work, version: work.version + 1, currentRevisionId: currentRevision, ...(view === "changed" ? { phase: "ready", delivery: null } : {}),
        } }));
      }
      await page.goto(`${fixture.base}/p/${projectId}/work`);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      if (closed) await page.getByRole("link", { name: "看已关闭的任务" }).click();
      await page.locator(`main [data-task-row="${task.id}"] a[data-row-title]`).click();
      await page.waitForURL(url => url.pathname.endsWith(`/tasks/${task.id}`));
      const intro = page.locator("[data-task-acceptance]");
      const current = intro.locator(":scope > [data-condition-count] > [data-condition-number]");
      const history = intro.locator("[data-condition-history]");
      await current.nth(recorded.length - 1).waitFor();
      if (view === "closed" || view === "long" || view === "changed") {
        const status = current.locator(":scope > div > div > p");
        assert.equal(await status.count(), view === "changed" ? 3 : recorded.length);
        const position = await status.evaluateAll(labels => labels.map(label => {
          const { left, right, top, bottom } = label.getBoundingClientRect();
          const visible = top >= 0 && bottom <= innerHeight && label.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
          let scrolled = false;
          for (let parent = label.parentElement; parent; parent = parent.parentElement) scrolled ||= parent.scrollTop !== 0;
          return { top, visible, scrolled };
        }));
        assert.ok(position.every(row => row.visible && !row.scrolled), `first open at ${width}px (${view}): ${JSON.stringify(position)}`);
      }
      const marks = await current.evaluateAll(rows => rows.map(row => row.getAttribute("data-condition-result")));
      if (view === "changed") {
        await current.getByText("核对新版交付物。", { exact: true }).waitFor();
        assert.deepEqual(marks, ["passed", "passed", null, "notChecked"]);
        assert.equal(await history.getAttribute("open"), null);
        await history.getByText("按上一版核的", { exact: true }).click();
        const old = history.locator("[data-condition-result]");
        assert.equal(await old.count(), 1);
        assert.equal(await old.getAttribute("value"), "3");
        assert.match(await old.innerText(), /读完交付物。[\s\S]*没过[\s\S]*交付正文无法读回/);
        const link = old.getByRole("link", { name: "固定报告" });
        assert.equal(await link.getAttribute("href"), report);
        const initialDocument = await page.evaluate(() => performance.timeOrigin);
        await link.click();
        await page.waitForURL(fixture.base + report);
        assert.equal(await page.evaluate(() => performance.timeOrigin), initialDocument);
      } else {
        assert.equal(await history.count(), 0);
        if (view === "mixed" || view === "whole") {
          assert.equal(await current.count(), 4);
          assert.equal(await current.getByText("原图另附。", { exact: true }).count(), 0);
          await intro.getByText("原图另附。", { exact: true }).waitFor();
          const verdict = await intro.locator('[data-condition-verdict="used"]').innerText();
          assert.match(verdict, /上次验收通过/);
          if (view === "mixed") {
            assert.match(verdict, /4 条里 3 条过了，1 条没核/);
            assert.deepEqual(marks, ["passed", "passed", "passed", "notChecked"]);
          } else {
            await intro.getByText("这一次验收是按整段记的，没有逐条结果", { exact: true }).waitFor();
            assert.doesNotMatch(await intro.innerText(), /还没核/);
            assert.deepEqual(marks, [null, null, null, null]);
          }
        } else if (view === "legacy") {
          await intro.getByText("这次验收没有逐条记录", { exact: true }).waitFor();
          assert.deepEqual(marks, [null, null, null, null]);
        } else {
          if (closed) await page.locator('[data-task-brief="closed"]').waitFor();
          assert.deepEqual(marks, recorded.map(item => item.result));
          if (view !== "long") {
            const failed = current.nth(2);
            assert.match(await failed.innerText(), /交付正文无法读回/);
            assert.equal(await failed.getByRole("link", { name: "固定报告" }).getAttribute("href"), report);
          }
        }
      }
      await page.close();
    }
  }
});

test("from Today the task side names the worker, the recorded reason and the current delivery", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { actorId, id, projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { assignmentOf, docs, nowTasks, projection, taskDetail, workIndex } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const api = `**/api/projects/${projectId}`;
  const samples = [
    { key: "rework", task: nowTasks.a, reason: "other-task", words: /另一项任务/ },
    { key: "acceptance", task: nowTasks.b, reason: "handed-over", words: /这一轮已经交付，在等.+验收。/ },
    { key: "unassigned", task: nowTasks.d, reason: "nobody", words: /还没派人/ },
    { key: "running", task: nowTasks.e, reason: "moving", words: /^正在做。$/ },
    { key: "todo-confirm", task: { ...nowTasks.c, title: "待办：当前版已派", state: "todo", phase: "awaiting_assignment",
      agent: "docs", owner: "docs", ack: "assigned", delivery: false, obs: null }, reason: "not-acknowledged", words: /等它确认接手/ },
    { key: "confirm", task: { ...nowTasks.f, state: "in_progress", phase: "awaiting_assignment", ack: "assigned" }, reason: "not-acknowledged", words: /等它确认接手/ },
  ];
  const reportRevision = docs.report.rev;
  const visualRevision = docs.rule.oldRev;
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    page.setDefaultTimeout(7500);
    await page.route(`${api}/tasks?limit=*`, route => route.fulfill({ json: {
      items: samples.map(({ task }) => taskDetail(task).task), nextCursor: null,
    } }));
    await page.route(`${api}/work-management/index?view=tasks&*`, route => {
      const items = samples.map(({ task }) => projection(task));
      return route.fulfill({ json: { ...workIndex(false), items, total: items.length } });
    });
    for (const { key, task } of samples) {
      const item = projection(task);
      const detail = taskDetail(task);
      let assignment = assignmentOf(task);
      if (key === "todo-confirm") assignment = { ...assignment, recipientActorId: actorId };
      if (key === "rework") {
        detail.deliveries[0].taskRevisionId = id(999);
        detail.observations[0].evidence = `报告文档 ${docs.report.id}@${reportRevision}`;
        detail.revision.visualEvidence = { affectsInterface: true, documents: [{ documentId: docs.rule.id, revisionId: visualRevision }] };
        await page.route(`${api}/documents/${docs.report.id}`, async route => {
          const response = await route.fetch();
          const document = await response.json();
          document.document.currentRevisionId = id(998);
          await route.fulfill({ response, json: document });
        });
      }
      let history = assignment ? [assignment] : [];
      if (key === "running") {
        const entry = id(990);
        const at = "2026-12-11T00:01:09.446Z";
        const run = item.latestRun;
        const requested = { ...assignment, version: 1, state: "assigned", ack: null, taskRevisionId: id(991),
          reason: `Session line: execution confirmation requested (entry ${entry})`, updatedAt: "2026-12-11T00:00:17.360Z" };
        const confirmed = { ...requested, version: 2, state: "accepted", ack: { ...assignment.ack, at }, updatedAt: at, reason: "本人确认" };
        const started = { ...requested, version: 3, taskRevisionId: id(992), updatedAt: "2026-12-11T00:01:31.440Z",
          reason: `Session line: assigned on the started revision (entry ${entry})` };
        assignment = { ...started, version: 4, taskRevisionId: detail.revision.id, updatedAt: "2026-12-11T00:01:31.453Z",
          reason: "Runtime dispatch reserved with unchanged Task input" };
        history = [assignment, started, confirmed, requested];
        const runRecord = {
          id: run.runId, projectId, taskId: task.id, taskRevisionId: detail.revision.id, sessionId: assignment.target.sessionId, state: "running",
          version: 2, nativeTurnId: id(993), createdAt: assignment.updatedAt, updatedAt: "2026-12-11T00:01:33.945Z",
        };
        await page.route(`${api}/runtime/runs?taskId=${task.id}`, route => route.fulfill({ json: [runRecord] }));
        await page.route(`${api}/runtime/runs/${run.runId}`, route => route.fulfill({ json: runRecord }));
        await page.route(`${api}/runtime/runs/${run.runId}/events`, route => route.fulfill({json:[{
          projectId, runId: run.runId, sessionId: assignment.target.sessionId, nativeTurnId: id(993), kind: "run.bound",
          createdAt: "2026-12-11T00:01:33.945Z",
        }]}));
        item.assignment.state = "assigned";
      }
      await page.route(`${api}/tasks/${task.id}`, route => route.fulfill({ json: detail }));
      await page.route(`${api}/work-management/tasks/${task.id}`, route => route.fulfill({ json: item }));
      await page.route(`${api}/tasks/${task.id}/assignment`, route => route.fulfill({ json: assignment }));
      await page.route(`${api}/tasks/${task.id}/assignment/history?*`, route => route.fulfill({ json: { items: history, nextCursor: null } }));
    }
    for (const { key, task, reason, words } of samples) {
      await page.goto(`${fixture.base}/p/${projectId}/overview`);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      await page.locator(`[data-daily-task="${task.id}"]`).getByRole("link", { name: task.title, exact: true }).click().catch(async error => {
        throw new Error(`${key}, ${width}px at ${page.url()}: ${await page.locator("[data-daily-task]").allInnerTexts()}`, { cause: error });
      });
      await page.getByRole("heading", { level: 1, name: task.title, exact: true }).waitFor();
      if (width === 390) await page.getByRole("button", { name: "任务信息", exact: true }).click();
      const facts = page.locator(`[data-task-facts="${task.id}"]:visible`);
      const who = facts.locator(`[data-task-agent][data-who-reason="${reason}"]`);
      await who.locator("[data-who-status]").waitFor({ timeout: 7500 }).catch(async error => {
        throw new Error(`${key}, ${width}px: ${await facts.locator("[data-task-agent]").innerText()}`, { cause: error });
      });
      assert.equal(await who.locator("p").count(), 2, `${key}, ${width}px`);
      assert.ok(await who.locator("[data-who-name]").innerText());
      assert.match(await who.locator("[data-who-status]").innerText(), words);
      const visible = await page.locator("body").innerText();
      assert.doesNotMatch(visible, /里程碑只是标签|系统尚未单独标记它们|当前修订尚无交付|历史交付不沿用|逐条是否满足没有记录|当前修订 · 点开看历史|主正文|规范/);
      if (key === "running") assert.doesNotMatch(visible, /还没确认接手|等它确认接手/);
      const history = facts.getByRole("button", { name: "历次修改", exact: true });
      assert.equal(await history.getAttribute("aria-expanded"), "false");
      if (key === "acceptance") {
        assert.match(await facts.locator("[data-delivery-current]").innerText(), /已交付（第二次.*等验收/);
        assert.equal(await facts.locator("[data-delivery-earlier]").innerText(), "之前交过一次，验收通过。");
      }
      if (key === "rework") {
        assert.equal(await facts.locator("[data-delivery-current]").innerText(), "这一轮返工还没有交付。");
        assert.equal(await facts.locator("[data-delivery-earlier]").innerText(), "之前交过一次，验收没通过。");
        assert.match(await who.getByRole("link", { name: "进入对话" }).getAttribute("href") ?? "", /\/sessions\?session=/);
        await who.getByRole("button", { name: "换人做" }).click();
        await who.getByRole("button", { name: "取消", exact: true }).click();
        await history.click();
        await facts.getByRole("link", { name: "历史修订与决定" }).waitFor();
        await history.click();
        for (const [label, entry] of [["当前图和目标图", docs.rule], ["第一次验收报告：没通过", docs.report]] as const) {
          const revision = entry === docs.rule ? visualRevision : reportRevision;
          await facts.getByRole("button", { name: new RegExp(label) }).click();
          const open = page.getByRole("link", { name: "在中间打开" });
          await open.waitFor();
          assert.equal(await open.getAttribute("href"), `/p/${projectId}/documents/${entry.id}?revision=${revision}`);
          await page.getByRole("tab", { name: "信息", exact: true }).click();
        }
        await facts.getByRole("link", { name: "看每一次交付和验收" }).click();
        await page.waitForURL(url => url.searchParams.get("tab") === "delivery");
      }
      if (key === "running") {
        await who.getByRole("link", { name: "接手记录", exact: true }).click();
        await page.waitForURL(url => url.searchParams.get("section") === "assignment-record");
        const record = page.locator("[data-task-assignment-record]");
        await record.getByText("正在做", { exact: true }).waitFor();
        await record.getByText("开始运行", { exact: true }).waitFor();
        assert.match(await record.innerText(), /12-11 08:01[\s\S]*本人确认/);
        assert.doesNotMatch(await record.innerText(), /待确认|Runtime dispatch|队伍事件/);
        assert.equal(await page.locator("[data-task-more]").evaluate(node => node.open), false);
        assert.equal(await record.locator("[data-assignment-diagnostics]").evaluate(node => node.open), false);
        await page.waitForFunction(() => {
          const record = document.querySelector("[data-task-assignment-record]");
          const heading = record?.querySelector("summary")?.getBoundingClientRect();
          return heading && heading.top >= 0 && heading.bottom <= innerHeight && document.activeElement === record && !document.querySelector('[role="dialog"][aria-modal="true"]');
        }).catch(async error => {
          const landing = await record.evaluate(node => ({
            top: node.getBoundingClientRect().top,
            viewport: innerHeight,
            focused: document.activeElement === node,
            drawer: !!document.querySelector('[role="dialog"][aria-modal="true"]'),
          }));
          throw new Error(`${width}px record landing: ${JSON.stringify(landing)}`, { cause: error });
        });
        if (width === 390) {
          const recordAddress = page.url();
          await page.getByRole("button", { name: "任务信息", exact: true }).click();
          await who.getByRole("link", { name: "接手记录", exact: true }).click();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          await page.waitForFunction(() => document.activeElement?.hasAttribute("data-task-assignment-record"));
          assert.equal(page.url(), recordAddress);
          assert.equal(await record.evaluate(node => node.open), true);
        }
      }

      if (key === "confirm" || key === "todo-confirm") {
        await who.getByRole("link", { name: "确认接手", exact: true }).click();
        await page.waitForURL(url => url.searchParams.get("tab") === "runtime");
        if (width === 390 && await page.getByRole("dialog").isVisible()) await page.keyboard.press("Escape");
        const record = page.locator("[data-assignment]");
        await record.getByText("已分派，待确认接手", { exact: true }).waitFor();
        if (key === "todo-confirm") {
          await record.getByText("本人确认接手", { exact: true }).click();
          await record.getByLabel("实际接手的证据").waitFor();
          await page.locator("[data-task-assignment-record] summary").first().click();
          const reader = page.locator("[data-task-assignment-record]");
          await reader.getByRole("link", { name: "确认接手", exact: true }).waitFor();
          assert.match(await reader.locator("[data-assignment-now]").innerText(), /等它确认接手/);
        } else {
          await record.getByText("记录负责人观察到接手", { exact: true }).waitFor();
        }
      }
    }
    await page.close();
  }
});

test("the stopped task keeps its acceptance, states the closure decision and opens only its own decision request", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { id, projectId, token } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { assignmentOf, nowTasks, projection, taskDetail, workIndex } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const api = `**/api/projects/${projectId}`;
  const hello = "2026-12-07T20:08:00.488Z";
  const bound = "2026-12-07T20:08:07.897Z";
  const stopped = "2026-12-07T20:28:20.661Z";
  const rework = nowTasks.a;
  const passing = nowTasks.c;
  const closed = nowTasks.g;
  const taskRevisionId = projection(rework).currentRevisionId;
  const proposal = { completionBoundary: "merged" };
  const completion = { boundary: "merged", met: true, pullRequest: 622, reason: "合并已确认" };
  const original = assignmentOf(rework);
  const entry = id(991);
  const requested = { ...original, version: 5, state: "assigned", ack: null, taskRevisionId: id(992),
    reason: `Session line: execution confirmation requested (entry ${entry})` };
  const confirmed = { ...requested, version: 6, state: "accepted", ack: { ...original.ack, at: hello }, updatedAt: hello, reason: "本人确认" };
  const started = { ...requested, version: 7, taskRevisionId: id(993), updatedAt: "2026-12-07T20:08:05.652Z",
    reason: `Session line: assigned on the started revision (entry ${entry})` };
  const assigned = { ...started, version: 8, taskRevisionId, updatedAt: "2026-12-07T20:08:05.702Z",
    reason: "Runtime dispatch reserved with unchanged Task input" };
  const earlier = { ...requested, version: 3, taskRevisionId: id(989), reason: "重新派出", updatedAt: "2026-12-07T20:04:13.000Z" };
  const released = { ...earlier, version: 4, state: "released", reason: "Returned by the Session: 已说明缘由", updatedAt: "2026-12-07T20:04:58.000Z" };
  const first = { ...earlier, version: 1, reason: "最初派出", updatedAt: "2026-12-07T18:52:01.000Z" };
  const firstAcceptedAt = "2026-12-07T18:52:43.000Z";
  const firstAccepted = { ...first, version: 2, state: "accepted", ack: { ...original.ack, at: firstAcceptedAt }, updatedAt: firstAcceptedAt };
  const item = projection(rework);
  const runId = item.latestRun.runId;
  const events = [
    { kind: "run.bound", createdAt: bound, detail: "bound" },
    { kind: "run.status", createdAt: stopped, detail: "failed; completedAtUtc=2026-12-07T20:27:24.000Z" },
  ].map((event, index) => ({ ...event, projectId, runId, id: id(995 + index), sessionId: original.target.sessionId, nativeTurnId: id(997) }));
  const runRecord = { id: runId, projectId, taskId: rework.id, taskRevisionId, sessionId: original.target.sessionId,
    state: "failed", failureCategory: "quota_exhausted", version: 3, nativeTurnId: id(997), createdAt: assigned.updatedAt, updatedAt: stopped };
  const firstRun = { ...runRecord, id: id(988), taskRevisionId: id(987), nativeTurnId: id(986),
    state: "completed", failureCategory: null, createdAt: "2026-12-07T18:52:49.000Z", updatedAt: "2026-12-07T19:09:39.000Z" };
  const firstEvents = [
    { ...events[0], runId: firstRun.id, nativeTurnId: firstRun.nativeTurnId, createdAt: "2026-12-07T18:52:51.000Z" },
    { ...events[1], runId: firstRun.id, nativeTurnId: firstRun.nativeTurnId, createdAt: firstRun.updatedAt, detail: "completed" },
  ];
  const request = { kind: "decision_request", id: id(998), title: "怎样收尾？", detail: "本轮对照图已经封存。", proposedBy: "leader",
    at: bound, taskId: rework.id, options: [], version: 1, readerBrief: { question: "怎样收尾？", facts: ["本轮对照图已经封存。"] } };
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, timezoneId: "Asia/Shanghai" });
    await page.clock.setFixedTime(new Date("2026-12-10T16:00:00Z"));
    page.setDefaultTimeout(10000);
    let answered = false;
    await page.route(`${api}/tasks?limit=*`, route => route.fulfill({ json: {
      items: [rework, passing, closed].map(task => taskDetail(task).task), nextCursor: null,
    } }));
    await page.route(`${api}/work-management/index?view=tasks&*`, route => {
      const items = [rework, passing, closed].map(task => projection(task));
      return route.fulfill({ json: { ...workIndex(), items, total: items.length } });
    });
    await page.route(`${api}/decisions-for-me`, route => route.fulfill({ json: {
      observedAt: bound, items: [{ ...request, id: id(999), taskId: passing.id, title: "另一项任务的请求" }, ...(answered ? [] : [request])],
    } }));
    await page.route("**/api/commands", async route => {
      const command = route.request().postDataJSON();
      assert.equal(command.type, "decision.request.answer");
      assert.equal(command.requestId, request.id);
      answered = true;
      await route.fulfill({ json: { status: "applied", operationId: command.operationId, entityId: request.id, version: 2 } });
    });
    await page.route(`${api}/runtime/runs/${runId}`, route => route.fulfill({ json: runRecord }));
    await page.route(`${api}/runtime/runs?taskId=${rework.id}`, route => route.fulfill({ json: [firstRun, runRecord] }));
    await page.route(`${api}/runtime/runs/${firstRun.id}/events`, route => width === 390
      ? route.fulfill({ status: 503, json: { message: "运行事件暂时读不到" } })
      : route.fulfill({ json: firstEvents }));
    await page.route(`${api}/runtime/runs/${runId}/events`, route => route.fulfill({ json: events }));
    await page.route(`${api}/tasks/${rework.id}/assignment`, route => route.fulfill({ json: assigned }));
    await page.route(`${api}/tasks/${rework.id}/assignment/history?*`, route => route.fulfill({ json: {
      items: [assigned, started, confirmed, requested, released, earlier, firstAccepted, first], nextCursor: null,
    } }));
    await page.route(`${api}/work-management/tasks/${rework.id}`, route => route.fulfill({ json: {
      ...item, assignment: { ...item.assignment, state: "assigned", taskRevisionId }, delivery: null, latestRun: { runId, state: "failed" },
    } }));
    for (const task of [rework, passing, closed]) {
      const detail = taskDetail(task);
      if (task === rework) detail.deliveries[0].taskRevisionId = requested.taskRevisionId;
      await page.route(`${api}/tasks/${task.id}`, route => route.fulfill({ json: { ...detail, completion, proposal } }));
    }
    const login = async () => {
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
    };
    const open = async (task: { id: string; title: string }) => {
      await page.goto(`${fixture.base}/p/${projectId}/work`);
      await login();
      await page.locator(`main [data-task-row="${task.id}"] a[data-row-title]`).click();
      await page.getByRole("heading", { level: 1, name: task.title, exact: true }).waitFor();
    };
    await open(rework);
    const brief = page.locator('[data-task-still="stopped"]');
    await brief.waitFor();
    const signal = await brief.innerText();
    assert.match(signal, /12-08 04:08 接手并开了工，之后没有交付。已停 .+，现在没在运行。/);
    const conditions = page.locator("[data-task-acceptance]");
    assert.match(await conditions.innerText(), /上次验收没通过[\s\S]*等返工后重新交付/);
    assert.doesNotMatch(await conditions.innerText(), /可以关闭/);
    if (width === 390) await page.getByRole("button", { name: "任务信息", exact: true }).click();
    const facts = page.locator(`[data-task-facts="${rework.id}"]:visible`);
    const sidebar = facts.locator('[data-task-agent][data-who-reason="stopped"]');
    await sidebar.locator("[data-who-status]").waitFor();
    assert.equal(await sidebar.locator("[data-who-status]").innerText(), signal.replace(/^它现在没在动/u, "没在动"));
    assert.doesNotMatch(await page.locator("body").innerText(), /等它确认接手|还没确认接手/);
    assert.equal(await sidebar.getByRole("link", { name: "确认接手", exact: true }).count(), 0);
    await sidebar.getByRole("link", { name: "接手记录", exact: true }).waitFor();
    assert.equal(await sidebar.locator("[data-task-decision]").count(), 1);
    const go = sidebar.getByRole("link", { name: "去决定", exact: true });
    const anchor = (await go.getAttribute("href"))!.split("#")[1];
    await go.click();
    const target = page.locator(`[id="${anchor}"]`);
    await target.getByText(request.title, { exact: true }).waitFor();
    await target.getByRole("textbox", { name: "你的决定", exact: true }).fill("照这轮结果收尾。");
    await target.getByRole("button", { name: "加一句话", exact: true }).click();
    await target.getByLabel("理由（选填）").fill("原图已封存。");
    await target.getByRole("button", { name: "答复", exact: true }).click();
    // 5 seconds to undo before it is told (对话与确认), then one line.
    await target.getByText("已答复：照这轮结果收尾。").waitFor({ timeout: 15000 });
    assert.equal(answered, true);
    await open(rework);
    if (width === 390) await page.getByRole("button", { name: "任务信息", exact: true }).click();
    await sidebar.locator("[data-who-status]").waitFor();
    assert.equal(await sidebar.locator("[data-task-decision]").count(), 0);
    await sidebar.getByRole("link", { name: "接手记录", exact: true }).click();
    await page.waitForURL(url => url.searchParams.get("section") === "assignment-record");
    const reader = page.locator("[data-task-assignment-record]");
    await reader.getByText("12-08 04:28 停下。模型服务的额度或余额用完了。", { exact: true }).waitFor();
    assert.match(await reader.innerText(), /一共 3 次[\s\S]*本人确认/);
    assert.match(await reader.innerText(), /下一步由.+返工并重新交付/);
    assert.doesNotMatch(await reader.innerText(), /下一步由职责 · /);
    assert.doesNotMatch(await reader.innerText(), /待确认|Runtime dispatch|task_timing|对账|队伍事件|使用失败/);
    assert.equal(await reader.locator("[data-assignment-round]:visible").count(), 1);
    const oldEventRead = page.waitForResponse(response => response.url().endsWith(`/runtime/runs/${firstRun.id}/events`));
    await reader.getByText("更早的 2 次分派", { exact: true }).click();
    assert.equal((await oldEventRead).status(), width === 390 ? 503 : 200);
    const older = reader.locator("[data-assignment-earlier] [data-assignment-round]");
    assert.equal(await older.count(), 2);
    assert.doesNotMatch(await older.first().innerText(), /开工/);
    if (width === 390) {
      await older.last().getByText("开工记录暂时没读到", { exact: true }).waitFor();
      assert.doesNotMatch(await older.last().innerText(), /没有开工记录/);
    } else await older.last().getByText("12-08 03:09", { exact: true }).waitFor();
    const diagnostics = reader.locator("[data-assignment-diagnostics]");
    assert.equal(await diagnostics.evaluate(node => node.open), false);
    await diagnostics.locator("summary").click();
    assert.match(await diagnostics.innerText(), /已为本轮安排运行，任务内容和执行者没有变[\s\S]*Runtime dispatch reserved/);
    assert.equal(await page.locator("[data-task-more]").evaluate(node => node.open), false);


    await open(passing);
    await conditions.getByText("PR #622 已合并进主干，可以关闭。", { exact: true }).waitFor();
    await page.goto(`${fixture.base}/p/${projectId}/tasks/${closed.id}`);
    await login();
    await conditions.waitFor();
    assert.doesNotMatch(await conditions.innerText(), /可以关闭/);
    await page.close();
  }
});
