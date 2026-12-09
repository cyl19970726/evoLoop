// Task 0b60a377: under the task title one "现在" line and one relation bar (里程碑 · 来源 · 承接 · 交付 · 依据); the completion conditions are Markdown.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE (EVOLOOP_BROWSER_TEST_REQUIRED=1 in CI). Fixture only: the seven samples of fixture/work.mjs `nowTasks`.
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

test("the now line and the relation bar say the same five things on every sample, and link to where they are", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token, agents } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { nowTasks, stages, docs } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  const page = await context.newPage(); const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const report = `/p/${projectId}/documents/${docs.report.id}?revision=${docs.report.rev}`;
  await page.route(`**/api/projects/${projectId}/tasks/${nowTasks.a.id}`, async route => {
    const response = await route.fetch();
    const value = await response.json();
    value.observations[0].reason = "打回原因：没做对\n选中行的字重没有达到约定。";
    value.observations[0].evidence = "核对记录 " + report;
    await route.fulfill({ response, json: value });
  });
  await page.route(`**/api/projects/${projectId}/members`, async route => {
    const response = await route.fetch();
    const value = await response.json();
    value.items.push({ ...value.items[0], actorId: "acceptance-claude-agent", displayName: "复验成员", displayBinding: { kind: "session", id: agents.verify.sessionId } });
    await route.fulfill({ response, json: value });
  });
  const open = async (key: string) => {
    const task = nowTasks[key];
    await page.goto(`${fixture.base}/p/${projectId}/tasks/${task.id}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: task.title }).waitFor();
    const bar = page.locator("[data-task-relations]");
    const brief = page.locator("[data-task-brief]");
    await brief.waitFor();
    assert.equal(await page.locator("[data-task-diagnostics]").getAttribute("open"), null);
    if (key === "a") {
      await brief.getByText(/重新交付，已等 2\s天/).waitFor();
      // While it is reworked, 上一步 is the acceptance that sent it back: who, when, why, and its report.
      assert.match(await brief.innerText(), /上一步：[^\n]*验收没通过。原因：/);
      assert.match(await brief.innerText(), /选中行的字重没有达到约定/);
      assert.equal(await brief.getByRole("link", { name: "看验收报告" }).getAttribute("href"), report);
      const verifier = page.locator('[data-relay-step="验收"]');
      await verifier.getByText("复验成员", { exact: true }).waitFor();
      assert.doesNotMatch(await verifier.innerText(), /acceptance-claude-agent|项目成员|指定验收者/);
    }
    if (key === "d") await brief.getByText(/还没人接，等.*安排人接手，已等 20\s*分钟/).waitFor();
    if (key === "e") await page.locator("[data-task-intro]").getByRole("link", {name: "每日验收巡检"}).waitFor();
    if (key === "f") await page.locator("[data-task-intro]").getByRole("link", {name: "系列的上一份"}).waitFor();
    await page.locator("[data-task-more] > summary").click();
    await page.locator("[data-task-diagnostics] > summary").click();
    await bar.waitFor();
    // the assignment and the schedule origin are separate reads: wait until neither says it is still reading
    await page.waitForFunction(() => !/读取名称…/.test(document.querySelector("[data-task-relations]")?.textContent ?? ""));
    await page.waitForTimeout(300);
    const text = (name: string) => bar.locator(`[data-relation="${name}"]`).innerText();
    return { task, bar, text, now: page.locator("[data-task-now]"), header: page.locator("[data-task-header]") };
  };
  const order = async (bar: import("@playwright/test").Locator) =>
    assert.deepEqual(await bar.locator("[data-relation]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-relation"))), ["stage", "source", "agent", "delivery", "basis"]);

  // (a) rework, an agent for two days, the last acceptance failed
  let s = await open("a");
  await order(s.bar);
  assert.match(await s.now.innerText(), /^现在：[^\n]*返工[^\n]*等智能体[^\n]*已 2\s天[^\n]*最新验收：使用失败\s·\s[^\n]+\s·\s/);
  assert.match(await s.text("delivery"), /^交付 第 1 份交付 · .+ · 使用失败$/);
  assert.match(await s.text("basis"), /^依据 固定依据 2 份$/);
  assert.match(await s.text("source"), /^来源 未登记$/);
  await s.bar.locator('[data-relation="stage"] a').click();
  await page.waitForURL(/\/journey\?stage=/);
  assert.match(page.url(), new RegExp(`stage=${stages.s1.id}`));

  // (b) awaiting acceptance by the declared consumer, three hours
  s = await open("b");
  // The first delivery was used; the second is the one waiting, so the line must not show the first one's 已使用.
  assert.match(await s.now.innerText(), /^现在：[^\n]*等待验收[^\n]*等指定验收者[^\n]*已 3\s小时[^\n]*最新验收：还没有验收结论/);
  assert.doesNotMatch(await s.now.innerText(), /已使用/);
  assert.match(await s.text("delivery"), /第 2 份交付 · .+ · 待验收/);

  // (c) used, waiting for the close; the completion conditions are Markdown and nothing in them runs
  s = await open("c");
  assert.match(await s.now.innerText(), /等Leader[\s\S]*最新验收：已使用/);
  const acceptance = page.locator("[data-task-acceptance]");
  assert.equal(await acceptance.locator("ol > li").count(), 3);
  assert.match(await acceptance.locator("strong").innerText(), /^右栏$/);
  assert.match(await acceptance.locator("code").innerText(), /^data-task-facts$/);
  assert.equal(await acceptance.locator('a[href="https://example.test/design"]').count(), 1);
  assert.equal(await acceptance.locator("script").count(), 0);
  assert.match(await acceptance.innerText(), /<script>window\.__ran = true<\/script>/);
  assert.equal(await page.evaluate(() => (window as unknown as { __ran?: boolean }).__ran), undefined);
  await s.now.locator("a").click();
  await page.getByRole("tab", { name: /^交付与使用/, selected: true }).waitFor();

  // (d) nothing registered: the five items are still there, and say so
  s = await open("d");
  await order(s.bar);
  assert.deepEqual(await Promise.all(["stage", "source", "agent", "delivery", "basis"].map(s.text)), ["里程碑 未归属", "来源 未登记", "承接 未登记", "交付 还没有交付", "依据 未登记"]);
  assert.match(await s.now.innerText(), /等Leader[\s\S]*最新验收：还没有验收结论/);

  // (e) made by a schedule: opened by its own address, the source links back to that schedule
  s = await open("e");
  assert.match(await s.text("source"), /^来源 日程 每日验收巡检$/);
  assert.equal(await s.bar.locator('[data-relation="agent"] a').count(), 1);
  assert.match(await s.text("stage"), /^里程碑 不属于里程碑（/);
  assert.doesNotMatch(await s.text("stage"), /不属于里程碑（不属于/);
  await s.bar.locator('[data-relation="source"] a').click();
  await page.waitForURL(/\/schedules\?schedule=/);

  // (f) a daily-repeat series member: the source is the series' previous task
  s = await open("f");
  assert.equal(await s.text("stage"), "里程碑 不属于里程碑（日程例行）", "a reason that already says 不属于阶段 (the service's word) is shown once, in the interface's word");
  // A reason a person wrote is never rewritten, even when it starts with the old word: only the service's own sentence is.
  {
    const written = "不属于阶段一的收尾，单独排";
    const rewrite = async (route: import("playwright-core").Route) => {
      const response = await route.fetch(); const value = await response.json();
      const set = (item: { taskId: string; stageOwnership?: unknown }) => item.taskId === nowTasks.f.id ? { ...item, stageOwnership: { state: "none", reason: written } } : item;
      await route.fulfill({ response, json: Array.isArray(value.items) ? { ...value, items: value.items.map(set) } : set(value) });
    };
    await page.route(`**/work-management/tasks/${nowTasks.f.id}`, rewrite);
    await page.route("**/work-management/index*", rewrite);
    s = await open("f");
    assert.equal(await s.text("stage"), `里程碑 ${written}`, "a person's reason that starts with 不属于阶段 is shown as written");
    await page.unroute(`**/work-management/tasks/${nowTasks.f.id}`, rewrite); await page.unroute("**/work-management/index*", rewrite);
  }
  assert.equal(await s.text("source"), "来源 系列的上一份");
  assert.equal(await s.bar.locator('[data-relation="source"] a').getAttribute("href"), `/p/${projectId}/tasks/${nowTasks.a.id}`);

  // (g) closed: no "现在"
  s = await open("g");
  assert.match(await s.now.innerText(), /^已关闭 · /);
  assert.doesNotMatch(await s.header.innerText(), /现在：/);
  await order(s.bar);
  assert.equal(await page.getByText("现在：").count(), 0, "no second 现在 in the tabs");

  assert.deepEqual(errors, []);
});

test("the now line stays within two lines at 1440 and the bar wraps without sideways scrolling at 390", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { projectId, token, agents } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href);
  const { nowTasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", reducedMotion: "reduce" });
    const page = await context.newPage();
    // The line is already registered while the formal assignment and its timing still say unassigned.
    await page.route(`**/work-management/tasks/${nowTasks.d.id}`, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), sessionLine: { sessionId: agents.dev.sessionId, state: "queued", position: 2 } } });
    });
    for (const key of ["a", "b", "c", "d"]) {
      await page.goto(`${fixture.base}/p/${projectId}/tasks/${nowTasks[key].id}`);
      await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: nowTasks[key].title }).waitFor();
      if (key === "d") {
        const brief = page.locator("[data-task-brief]");
        await brief.getByText(/定时到点，排在前端实现队伍第 2 位，已等 20\s*分钟/).waitFor();
        assert.doesNotMatch(await brief.innerText(), /安排人接手|还没人接/);
      }
      // The first screen at 1440 (the canvas drawing of 任务): the breadcrumb, 现在卡在谁手里, 谁交给谁 and the start of the three rows.
      for (const block of [page.locator("[data-task-trail]"), page.locator("[data-task-brief]"), page.locator("[data-task-relay]"),
        page.locator("[data-task-intro]").getByRole("heading", { name: "为什么做", exact: true })]) {
        await block.waitFor();
        const box = await block.boundingBox();
        if (width === 1440) assert.ok(box && box.y >= 0 && box.y + box.height <= height, await block.innerText());
      }
      await page.locator("[data-task-more] > summary").click();
      await page.locator("[data-task-diagnostics] > summary").click();
      await page.locator("[data-task-relations]").waitFor();
      await page.waitForFunction(() => !/读取名称…/.test(document.querySelector("[data-task-relations]")?.textContent ?? ""));
      const now = page.locator("[data-task-now]");
      const lines = await now.evaluate(node => {
        const style = getComputedStyle(node); return Math.round(node.getBoundingClientRect().height / parseFloat(style.lineHeight));
      });
      if (width === 1440) {
        assert.ok(lines <= 2, `${key}: 现在 is ${lines} lines at ${width}`);
        // `text-balance` keeps a wrapped 现在 line from leaving one short word stranded on its own second line
        // (task 9e45cd20's D3: the rail moving to 284px narrowed the column enough to make this show up).
        if (lines === 2) {
          const widths = await now.evaluate(node => {
            const range = document.createRange(); range.selectNodeContents(node);
            const tops = [...new Set([...range.getClientRects()].map(r => Math.round(r.top)))].sort((a, b) => a - b);
            return tops.map(top => { const onLine = [...range.getClientRects()].filter(r => Math.round(r.top) === top);
              return Math.max(...onLine.map(r => r.right)) - Math.min(...onLine.map(r => r.left)); });
          });
          assert.ok(widths[1]! >= widths[0]! * 0.4, `${key}: the second line (${widths[1]}px) is not a short orphan next to the first (${widths[0]}px)`);
          // `word-break: keep-all` keeps the wrap from landing inside a 、·-joined clause (e.g. splitting 等验收者
          // off from 核对交付与实际使用): whichever character starts the second line must follow actual whitespace
          // in the source text, never a run of Chinese characters the browser cut in two.
          const wraps = await now.evaluate(node => {
            const text = node.textContent ?? ""; const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            let offset = 0; const marks: Array<{ index: number; top: number }> = [];
            for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
              const content = textNode.textContent ?? "";
              for (let i = 0; i < content.length; i++) {
                const range = document.createRange(); range.setStart(textNode, i); range.setEnd(textNode, i + 1);
                marks.push({ index: offset + i, top: Math.round(range.getBoundingClientRect().top) });
              }
              offset += content.length;
            }
            const breaks: number[] = [];
            for (let i = 1; i < marks.length; i++) if (marks[i]!.top !== marks[i - 1]!.top) breaks.push(marks[i]!.index);
            return { text, breaks };
          });
          // A wrap's own trailing space is collapsed (zero width) and different fonts report its per-character rect
          // on either side of the break inconsistently — so check both sides, and only call it a real mid-clause
          // split when NEITHER side is whitespace or punctuation (acceptance review of PR #567, third pass).
          const boundary = /[\s，。；、！？：·]/;
          for (const index of wraps.breaks) assert.ok(boundary.test(wraps.text[index - 1] ?? "") || boundary.test(wraps.text[index] ?? ""),
            `${key}: line break lands mid-clause, not after whitespace or punctuation on either side (near "${wraps.text.slice(Math.max(0, index - 6), index + 6)}")`);
        }
      } else {
        // 390 wide can wrap to three lines; a non-breaking space before every `·` (sep, TaskNow.tsx) keeps one from
        // ever starting a line on its own, and one inside a duration (timingDuration) keeps a number with its unit.
        const starts = await now.evaluate(node => {
          const text = node.textContent ?? ""; const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let offset = 0; const marks: Array<{ index: number; top: number }> = [];
          for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
            const content = textNode.textContent ?? "";
            for (let i = 0; i < content.length; i++) {
              const range = document.createRange(); range.setStart(textNode, i); range.setEnd(textNode, i + 1);
              marks.push({ index: offset + i, top: Math.round(range.getBoundingClientRect().top) });
            }
            offset += content.length;
          }
          const lineStarts = [marks[0]!.index];
          for (let i = 1; i < marks.length; i++) if (marks[i]!.top !== marks[i - 1]!.top) lineStarts.push(marks[i]!.index);
          return { text, lineStarts };
        });
        for (const index of starts.lineStarts.slice(1)) {
          assert.notEqual(starts.text[index], "·", `${key}: no line starts with a stranded “·” (near "${starts.text.slice(index, index + 12)}")`);
          assert.ok(!/^\d+$/.test(starts.text.slice(Math.max(0, index - 3), index)) || !/^[一-龥]/.test(starts.text[index] ?? ""),
            `${key}: a number does not wrap away from its own unit (near "${starts.text.slice(Math.max(0, index - 6), index + 6)}")`);
        }
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `${key}: no sideways scroll at ${width}`);
      const bar = await page.locator("[data-task-relations]").boundingBox();
      assert.ok(bar && bar.x + bar.width <= width, `${key}: the bar fits ${width}`);
    }
    await context.close();
  }
});
