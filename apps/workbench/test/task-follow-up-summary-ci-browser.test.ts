// Built workbench, synthetic fixture only. The project reader has no write or management permissions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { TaskAttentionFollowUp } from "@evoloop/contracts";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const skip = !required && !modulePath && "Build the workbench and set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;

test("a reader can see and open the current Task's follow-up, never a cached neighbour or superseded arrangement", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fixture = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
  const { startFixtureServer } = await import(pathToFileURL(fixture + "/server.mjs").href);
  const { actorId, projectId, token } = await import(pathToFileURL(fixture + "/common.mjs").href);
  const { tasks, taskRevisions, revisionIdOf, attentionItems } = await import(pathToFileURL(fixture + "/work.mjs").href);
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fx.close());
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  const { t2, t3, t7 } = tasks;
  const url = fx.base + "/p/" + projectId;
  const check = "2026-11-10T05:45:00.000Z";
  const summary = "[data-task-follow-up-summary]";
  const action = (id: string) => (id === t2.id ? "已复查选中项" : "已复核排版") + " / " + "W".repeat(260) + " · 原文末尾";
  const errors: string[] = [];
  let commands = 0;
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/session", route => route.fulfill({ json: {
      principal: { actorId: "li-observer", identityKind: "human", permissions: [], decisions: false, projectIds: [projectId] }, capabilities: {},
    } }));
    await page.route("**/api/commands", route => { commands++; return route.abort(); });
    let mode: "current" | "failed" | "old" | "empty" = "current";
    await page.route("**/api/projects/" + projectId + "/tasks/*/attention", route => {
      if (mode === "failed") return route.fulfill({ status: 403, json: { code: "FORBIDDEN", message: "跟进读取被拒绝" } });
      const task = [t2, t3, t7].find(item => item.id === new URL(route.request().url()).pathname.split("/").at(-2));
      if (!task) return route.continue();
      const followUp: TaskAttentionFollowUp | null = mode === "empty" ? null : {
        taskId: task.id, taskRevisionId: mode === "old" ? taskRevisions(task)[0].revision.id : revisionIdOf(task),
        version: 1, decision: "waiting", actionTaken: action(task.id), waitingOn: { kind: "leader", id: null },
        evidenceRef: "artifact:full-reference", nextCheckAt: check, actorId, reason: "核实后复查",
        updatedAt: "2026-11-10T03:00:00.000Z", releaseHandoff: null, publication: null,
      };
      return route.fulfill({ json: { followUp, followUpHistory: followUp ? [followUp] : [],
        items: task === t3 ? attentionItems() : [], itemsNextCursor: null } });
    });
    async function open(path: string) {
      await page.goto(url + path);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
    }
    const taskPage = (id: string) => page.locator('[data-task-page="' + id + '"]');
    await open("/work");
    await page.locator('main [data-task-row="' + t2.id + '"] a[data-row-title]').click();
    const first = taskPage(t2.id);
    await first.locator(summary).getByText(/已复查选中项/).waitFor();
    assert.equal(await first.locator("[data-task-attention-hint]").count(), 0, "a follow-up need not have an open attention item");
    if (width === 1440) {
      // The previous Task stays mounted. A document-wide id lookup would open that hidden Task instead.
      await page.locator('[data-task-rail]:visible [data-task-id="' + t3.id + '"] a').click();
      await taskPage(t3.id).locator("[data-task-attention-hint]").getByText("1 项要跟进").waitFor();
      assert.equal(await first.isVisible(), false);
      assert.equal(await first.locator("#task-attention").count(), 1);
    }
    const current = width === 1440 ? t3 : t2;
    const detail = taskPage(current.id);
    const header = detail.locator(summary);
    const source = detail.locator("#task-attention");
    const target = source.locator("#task-follow-up");
    await header.waitFor();
    assert.ok(await header.evaluate(el => {
      const task = el.closest("[data-task-page]")!;
      const brief = task.querySelector("[data-task-brief]")!, relay = task.querySelector("[data-task-relay]")!;
      return !!(brief.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !!(el.compareDocumentPosition(relay) & Node.DOCUMENT_POSITION_FOLLOWING) && !el.closest("details");
    }), "the summary sits with the current responsibility, before the relay and outside both folds");
    assert.match(await header.innerText(), /等待方\s*统筹/);
    assert.match(await header.innerText(), /下次复查/);
    assert.equal(await header.locator("time").getAttribute("datetime"), check);
    assert.match(await header.locator("time").innerText(), /13:45/);
    const preview = await header.locator("[data-follow-up-action]").innerText();
    assert.match(preview, width === 1440 ? /已复核排版/ : /已复查选中项/);
    assert.doesNotMatch(preview, /原文末尾/);
    assert.equal(await detail.locator("[data-task-more][open], [data-task-diagnostics][open]").count(), 0);
    assert.equal(await target.isVisible(), false);
    assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
    await header.getByRole("link", { name: "查看跟进安排" }).click();
    await target.waitFor();
    await page.waitForFunction(id => {
      const target = document.querySelector('[data-task-page="' + id + '"] #task-follow-up');
      const box = target?.getBoundingClientRect();
      return box && box.top >= -1 && box.top < innerHeight;
    }, current.id);
    assert.equal(await detail.locator("[data-task-more][open] [data-task-diagnostics][open]").count(), 1);
    assert.ok(await target.evaluate(el => document.activeElement === el), "focus follows the reader into the active Task");
    assert.ok((await source.innerText()).includes(action(current.id)), "the original action remains available in full");
    assert.equal(await source.getByText("填写跟进安排").count(), 0);
    if (width === 1440) assert.equal(await first.locator("[data-task-diagnostics][open]").count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    // Reread the same query from the original section. A failed read must stop presenting the last answer as current.
    // A failed read adds its own retry action. Keep using the control beside the section heading.
    const reread = source.locator(":scope > div").filter({ has: page.getByRole("heading", { name: "当前关注", exact: true }) })
      .getByRole("button", { name: "重新读取", exact: true });
    mode = "failed";
    await reread.click();
    await detail.locator("[data-task-follow-up-error]").waitFor();
    assert.equal(await header.count(), 0);
    mode = "old";
    await reread.click();
    await source.getByText(/已有的跟进属于任务的旧修订/).waitFor();
    assert.equal(await header.count(), 0);
    assert.equal(await detail.locator("[data-task-follow-up-error]").count(), 0);
    mode = "empty";
    await reread.click();
    await source.getByText("还没有跟进安排。").waitFor();
    assert.equal(await header.count(), 0);
    mode = "current";
    await reread.click();
    await header.waitFor();

    if (width === 1440) {
      for (const [task, suffix] of [[t2, "?revision=" + taskRevisions(t2)[0].revision.id], [t7, ""]] as const) {
        await open("/tasks/" + task.id + suffix);
        const pageForTask = taskPage(task.id);
        if (suffix) await pageForTask.getByText("正在查看固定历史修订").waitFor();
        // Wait for the original read to settle, so an absent header cannot pass before data arrives.
        await pageForTask.locator("#task-attention").getByText(/原文末尾/).waitFor({ state: "attached" });
        assert.equal(await pageForTask.locator(summary).count(), 0);
      }
    }
    await page.close();
  }
  assert.equal(commands, 0);
  assert.deepEqual(errors, []);
});
