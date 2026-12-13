// Built workbench, synthetic fixtures only. The first reader has no write or management permissions.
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
  const { tasks, taskDetail, taskRevisions, revisionIdOf, attentionItems } = await import(pathToFileURL(fixture + "/work.mjs").href);
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fx.close());
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  const { t2, t3, t7 } = tasks;
  const url = fx.base + "/p/" + projectId;
  const updated = "2026-11-10T03:00:00.000Z";
  const check = "2026-11-10T05:45:00.000Z";
  const summary = "[data-task-follow-up-summary]";
  const action = (id: string) => "已做例行检查。\n" + (id === t2.id ? "已复查选中项" : "已复核排版") +
    "。还剩两处间距需要调整。 " + "W".repeat(260) + " · 原文末尾";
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
    let mode: "current" | "failed" | "old" | "invalid" | "empty" = "current";
    await page.route("**/api/projects/" + projectId + "/tasks/*/attention", route => {
      if (mode === "failed") return route.fulfill({ status: 403, json: { code: "FORBIDDEN", message: "跟进读取被拒绝" } });
      const task = [t2, t3, t7].find(item => item.id === new URL(route.request().url()).pathname.split("/").at(-2));
      if (!task) return route.continue();
      const followUp: TaskAttentionFollowUp | null = mode === "empty" ? null : {
        taskId: task.id, taskRevisionId: mode === "old" ? taskRevisions(task)[0].revision.id : revisionIdOf(task),
        version: 2, decision: "waiting", actionTaken: action(task.id), waitingOn: { kind: "leader", id: null },
        evidenceRef: "artifact:full-reference", nextCheckAt: check, actorId, reason: "核实后复查",
        updatedAt: mode === "invalid" ? "not-a-time" : updated, releaseHandoff: null, publication: null,
      };
      return route.fulfill({ json: { followUp, followUpHistory: followUp ? [followUp, {
        ...followUp, version: 1, updatedAt: "2026-11-10T01:00:00.000Z", actionTaken: "仍有六处间距待调整。",
      }] : [],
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
    const next = header.locator("span").filter({ hasText: "下次复查" }).locator("time");
    assert.equal(await next.getAttribute("datetime"), check);
    assert.match(await next.innerText(), /13:45/);
    const latest = header.locator("[data-follow-up-action]");
    assert.equal(await latest.locator("time").getAttribute("datetime"), updated);
    const preview = await latest.innerText();
    assert.match(preview, /最新跟进.*11:00/);
    assert.match(preview, width === 1440 ? /已复核排版/ : /已复查选中项/);
    assert.match(preview, /还剩两处间距需要调整。.*…$/);
    assert.doesNotMatch(preview, /六处间距|原文末尾/);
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
    assert.ok((await target.textContent()).includes(action(current.id)), "the original action remains available in full");
    assert.equal(await target.locator("time[datetime='" + updated + "']").count(), 1);
    const bodyTime = detail.locator("[data-task-body-revision] time");
    assert.equal(await bodyTime.getAttribute("datetime"), taskDetail(current).revision.createdAt,
      "the Task revision and the follow-up keep their own times");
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
    assert.equal(await detail.locator("[data-task-body-revision]").count(), 0);
    mode = "old";
    await reread.click();
    await source.getByText(/已有的跟进属于任务的旧修订/).waitFor();
    assert.equal(await header.count(), 0);
    assert.equal(await detail.locator("[data-task-follow-up-error]").count(), 0);
    mode = "invalid";
    await reread.click();
    await detail.locator("[data-task-follow-up-error]").waitFor();
    assert.equal(await header.count(), 0, "an invalid recorded time must not be replaced with the appointment time");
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

test("window focus and quick Task returns reread just that follow-up and keep unsaved input", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fixture = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
  const { startFixtureServer } = await import(pathToFileURL(fixture + "/server.mjs").href);
  const { actorId, projectId, token } = await import(pathToFileURL(fixture + "/common.mjs").href);
  const { tasks: { t2, t3 }, revisionIdOf, attentionItems } = await import(pathToFileURL(fixture + "/work.mjs").href);
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fx.close());
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  // Query's ten-second cache never expires here. The Task revision does not change either.
  await page.clock.setFixedTime(new Date("2026-11-10T04:00:00.000Z"));
  const reads: string[] = [];
  let version = 1, commands = 0;
  let mode: "ok" | "split" | "forbidden" | "missing" = "ok";
  const updated = (v: number) => new Date(Date.UTC(2026, 10, 10, 3, v)).toISOString();
  const slow = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>();
  await page.route("**/api/commands", route => { commands++; return route.abort(); });
  await page.route("**/api/projects/" + projectId + "/tasks/*/attention", async route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2);
    const task = id === t2.id ? t2 : t3;
    assert.equal(id, task.id);
    assert.equal(route.request().method(), "GET");
    reads.push(id);
    if (task === t2 && (mode === "forbidden" || mode === "missing")) {
      return route.fulfill({ status: mode === "forbidden" ? 403 : 404, json: { message: "不可读取" } });
    }
    const v = task === t2 ? version : 1;
    const followUp: TaskAttentionFollowUp = {
      taskId: task.id, taskRevisionId: revisionIdOf(task), version: v, decision: "waiting",
      actionTaken: task === t2 ? "复核进度 " + v : "相邻任务", waitingOn: { kind: "leader", id: null },
      evidenceRef: null, nextCheckAt: null, actorId, reason: "记录进度", updatedAt: updated(v),
      releaseHandoff: null, publication: null,
    };
    const latest = mode === "split" ? { ...followUp, version: v + 1, updatedAt: updated(v + 1) } : followUp;
    if (v === 4) await slow.promise;
    try {
      await route.fulfill({ json: { followUp, followUpHistory: [latest], items: [], itemsNextCursor: v >= 5 ? "first" : null } });
    } finally {
      if (v === 4) finished.resolve();
    }
  });
  const latePage = Promise.withResolvers<void>(), pageDone = Promise.withResolvers<void>();
  await page.route("**/task-attention/items?taskId=**", async route => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (version === 6) return route.fulfill({ status: 403, json: { message: "不可读取" } });
    const item = { ...attentionItems()[0], taskId: t2.id, taskRevisionId: revisionIdOf(t2), id: "extra-" + cursor };
    if (cursor === "last") await latePage.promise;
    try {
      await route.fulfill({ json: { items: [item], nextCursor: cursor === "first" ? "last" : null } });
    } finally {
      if (cursor === "last") pageDone.resolve();
    }
  });
  const root = (task: typeof t2) => page.locator('[data-task-page="' + task.id + '"]');
  const choose = (task: typeof t2) => page.locator('[data-task-rail]:visible [data-task-id="' + task.id + '"] a').click();
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const summary = root(t2).locator("[data-task-follow-up-summary]");
  const see = async (v: number) => {
    await summary.getByText(new RegExp("复核进度 " + v)).waitFor();
    assert.equal(await summary.locator("[data-follow-up-action] time").getAttribute("datetime"), updated(v));
  };
  await page.goto(fx.base + "/p/" + projectId + "/tasks/" + t2.id);
  await page.getByLabel("访问令牌").fill(token);
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await see(1);
  await summary.getByRole("link", { name: "查看跟进安排" }).click();
  const source = root(t2).locator("#task-attention");
  await source.getByText("填写跟进安排").click();
  const draft = source.getByLabel("已做什么", { exact: true });
  await draft.fill("还在编辑");
  version = 2;
  await focus();
  await see(2);
  assert.equal(await draft.inputValue(), "还在编辑");
  assert.deepEqual(reads, [t2.id, t2.id]);
  await choose(t3);
  await root(t3).locator("[data-task-follow-up-summary]").getByText("相邻任务").waitFor();
  version = 3;
  await choose(t2);
  await see(3);
  assert.deepEqual(reads, [t2.id, t2.id, t3.id, t2.id]);
  assert.equal(await draft.inputValue(), "还在编辑");

  version = 4;
  const pending = page.waitForRequest("**/tasks/" + t2.id + "/attention");
  await focus();
  await pending;
  version = 5;
  await focus();
  await see(5);
  slow.resolve();
  await finished.promise;
  await see(5);
  assert.deepEqual(reads.slice(4), [t2.id, t2.id], "the cached neighbour made no focus request");
  mode = "split";
  await focus();
  await root(t2).locator("[data-task-follow-up-error]").waitFor();
  assert.equal(await summary.count(), 0);
  assert.equal(await source.getByRole("button", { name: "保存跟进安排" }).isDisabled(), true);
  mode = "ok";
  await focus();
  await see(5);
  assert.equal(await draft.inputValue(), "还在编辑");
  // One page is visible and a second is still on the wire when the first-page access is revoked.
  const more = source.getByRole("button", { name: "读取更多关注项" });
  const denied = root(t2).locator("[data-task-follow-up-error]").getByText(/无权/);
  const assertHidden = async () => {
    assert.equal(await summary.count(), 0);
    assert.equal(await source.locator("#task-follow-up, [data-attention-item], form").count(), 0);
    assert.equal(await more.count(), 0);
  };
  await more.click();
  await source.locator('[data-attention-item="extra-first"]').waitFor();
  const loadingPage = page.waitForRequest("**/task-attention/items?**cursor=last");
  await more.click();
  await loadingPage;
  mode = "forbidden";
  await focus();
  await denied.waitFor();
  await assertHidden();
  mode = "missing";
  await source.getByRole("button", { name: "重新读取", exact: true }).click();
  await root(t2).locator("[data-task-follow-up-error]").getByText(/暂时读不到/).waitFor();
  await assertHidden();
  await choose(t3);
  await root(t3).locator("[data-task-follow-up-summary]").getByText("相邻任务").waitFor();
  const failedReturn = page.waitForResponse(response => response.url().endsWith("/" + t2.id + "/attention") && response.status() === 404);
  await choose(t2);
  await failedReturn;
  await root(t2).locator("[data-task-follow-up-error]").waitFor();
  await assertHidden();
  mode = "ok";
  version = 6;
  await focus();
  await see(6);
  latePage.resolve();
  await pageDone.promise;
  await more.waitFor();
  assert.equal(await source.locator("[data-attention-item]").count(), 0, "old pages cannot rejoin a new authorized read");
  await more.click();
  await denied.waitFor();
  await assertHidden();
  assert.equal(commands, 0);
});
