// A personal reply can still have phase=unassigned. Only reviewBy makes it the dispatcher's next step.
// A later dispatch may already be in a Session line before the assignment exists.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { id, inDays, projectId, serve, stamp, tasks } from "./arrangement-fixture.ts";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;

test("统筹安排 keeps personal replies, new Session lines and genuinely unassigned work distinct on the board and under 截止临近",
  { skip }, async t => {
    assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required in browser CI");
    const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
    const { base } = await serve(t);
    const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    t.after(() => browser.close());
    const errors: string[] = [];
    const open = (n: number, title: string) => ({
      ...tasks[5]!, taskId: id(n), currentRevisionId: id(n + 100), actionKey: "task:" + n, title,
      taskState: "todo", assignment: null, phase: "unassigned", nextAction: "",
      plan: { plannedStartAt: null, dueAt: inDays(1), priority: 2 },
    });
    const reply = (n: number, title: string, state: "submitted" | "returned") => ({
      ...open(n, title), responsible: { kind: "user", id: "reader", label: "派单人" },
      personalHandoff: { state, version: state === "submitted" ? 3 : 2, recipientActorId: "fixture-member", taskRevisionId: id(n + 100), reviewBy: "reader" },
    });
    const submitted = reply(201, "核查完成记录", "submitted");
    const returned = reply(202, "缺少申请附件", "returned");
    const next = { ...open(203, "复查附件"), sessionLine: { sessionId: id(5), state: "queued" },
      personalHandoff: { state: "returned", version: 2, recipientActorId: "fixture-member", taskRevisionId: id(303) } };
    const stale = { ...open(204, "修订检查范围"), version: 2, phase: "blocked",
      personalHandoff: { state: "accepted", version: 2, recipientActorId: "fixture-member", taskRevisionId: id(404) } };
    const nobody = open(205, "新增待安排事项");
    const items = [...tasks, submitted, returned, next, stale, nobody];
    const wrongAdvice = /未分派|待分派|等 Leader 指定|没有承接者|fixture-member/;
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      const page = await browser.newPage({ viewport: { width, height } });
      page.on("pageerror", (error: Error) => errors.push(error.message));
      await page.route((url: URL) => url.origin === base && url.pathname === `/api/projects/${projectId}/work-management/index`
        && url.searchParams.get("view") === "tasks", (route: import("playwright-core").Route) =>
        route.fulfill({ json: { items, total: items.length, nextCursor: null, counts: {}, changeSequence: 1, observedAt: stamp, partial: false } }));
      await page.goto(`${base}/p/${projectId}/arrangement`);
      await page.getByLabel("访问令牌").fill("fixture-token");
      await page.getByRole("button", { name: "进入", exact: true }).click();
      const main = page.locator(".arrangement-page");
      const personal = main.getByRole("region", { name: /个人交接/ });
      const unassigned = main.getByRole("region", { name: /没有承接者的任务/ });
      const row = (section: import("playwright-core").Locator, title: string) =>
        section.getByRole("listitem").filter({ has: page.getByRole("link", { name: title, exact: true }) });
      const verifyReplies = async (section: import("playwright-core").Locator) => {
        for (const [item, outcome] of [[submitted, /提交/], [returned, /退回/]] as const) {
          const line = row(section, item.title);
          await line.waitFor();
          const text = await line.innerText();
          assert.match(text, outcome);
          assert.match(text, /核对/);
          assert.match(text, /你/);
          assert.doesNotMatch(text, wrongAdvice);
          assert.ok((await line.getByRole("link").getAttribute("href"))?.includes(item.taskId));
        }
      };
      await verifyReplies(personal);
      assert.match(await row(personal, stale.title).innerText(), /退回|撤销/);
      assert.equal(await row(personal, next.title).count(), 0, "redispatch supersedes a historical reply");
      assert.match(await row(unassigned, nobody.title).innerText(), /未分派|等 Leader 指定/);
      for (const item of [submitted, returned, stale, next]) assert.equal(await row(unassigned, item.title).count(), 0);
      const directory = main.getByRole("list", { name: "各智能体的安排" });
      const writer = directory.locator(":scope > li").filter({ has: page.getByRole("link", { name: "文档整理", exact: true }) });
      await writer.locator("[data-agent-detail-toggle]").click();
      const queued = writer.getByRole("group", { name: "排队" });
      await row(queued, next.title).waitFor();
      assert.doesNotMatch(await queued.innerText(), wrongAdvice);
      assert.equal(await main.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1), true, `board overflow at ${width}px`);

      // The drawer hides the centre from role queries at phone width. Check the centre first.
      if (width < 1100) await main.locator("[data-risk-count]").click();
      const near = page.getByRole("region", { name: "截止临近" });
      await verifyReplies(near);
      const queuedAgain = await row(near, next.title).innerText();
      assert.match(queuedAgain, /排队|队伍|接手/);
      assert.doesNotMatch(queuedAgain, /核对退回|待派单人|未分派|等 Leader 指定/);
      const risks = page.getByRole("region", { name: "冲突与风险" });
      assert.equal(await risks.locator("[data-risk]", { hasText: stale.title }).count(), 1);
      for (const item of [submitted, returned, next]) assert.equal(await risks.locator("[data-risk]", { hasText: item.title }).count(), 0);
      await page.close();
    }
    assert.deepEqual(errors, []);
  });
