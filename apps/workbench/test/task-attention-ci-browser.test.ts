// Built-app regression for what the canvas rewrite of the task list and the task page must keep (docs/frontend/pages/tasks.md):
// a row says how many things its Task has to follow up ("N 项要跟进"), the link lands on the task page with both folds around 当前关注 open, and the
// follow-up, publication and resolve forms there still write; the task page says the same under its amber block. Also: a list of another state is
// one group named by that state, `?phase=` still narrows the list and can be cleared from 更多筛选, the chosen milestone is said to a screen reader,
// the sideways-scrolling relay and milestone path take the keyboard focus, and `?stage=` brings the chosen milestone into view.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const repo = resolve(import.meta.dirname, "../../..");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("the list marks what each task has to follow up, the link opens both folds on the task page, and the follow-up forms there write", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { projectId, token, actorId } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/common.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/server.mjs")).href);
  const work = await import(pathToFileURL(resolve(repo, "scripts/frontend/fixture/work.mjs")).href);
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const fx = await startFixtureServer(resolve(import.meta.dirname, "../dist")); t.after(() => fx.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const api = `**/api/projects/${projectId}`;
  const task = work.tasks.t2, revision: string = work.revisionIdOf(task);
  const stamp = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const itemId = "71000001-0000-4000-8000-000000000001";

  // The service's attention state for t2: one open item on the current revision, no follow-up yet. The routes below answer from it and apply the
  // three writes the forms send, so a reread after a write shows what was written.
  let state: { open: boolean; version: number; followUp: Json | null; history: Json[] };
  const reset = () => { state = { open: true, version: 1, followUp: null, history: [] }; };
  reset();
  const item = () => ({ id: itemId, taskId: task.id, taskRevisionId: revision, stageId: null, phase: "running", signal: "stage_overdue",
    waitingOn: { kind: "session", id: null }, reason: "stage overdue", state: state.open ? "open" : "resolved", severity: "watch", version: state.version,
    firstDetectedAt: stamp, lastDetectedAt: stamp, sourceObservedAt: stamp, evidence: { elapsedMs: 3 * 3_600_000 }, noticeId: null,
    resolvedAt: state.open ? null : stamp, resolutionReason: null });
  const commands: Json[] = [];
  const errors: string[] = [];

  const open = async (path: string, width: number, height = 900, index?: (value: Json) => Json) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    if (index) await page.route(`${api}/work-management/index*`, async route => {
      // A request still in flight when the page closes has its response disposed; that is not a failure of the page.
      try { const response = await route.fetch(); await route.fulfill({ response, json: index(await response.json()) }); }
      catch (error) { if (!page.isClosed() && !/disposed|has been closed/.test(String(error))) throw error; }
    });
    await page.route(`${api}/task-attention/items*`, route => route.fulfill({ json: { items: state.open ? [item()] : [], nextCursor: null } }));
    await page.route(`${api}/tasks/${task.id}/attention`, route => route.fulfill({ json: {
      followUp: state.followUp, followUpHistory: [...state.history].reverse(), items: state.open ? [item()] : [], itemsNextCursor: null } }));
    await page.route("**/api/commands", async route => {
      const command = JSON.parse(route.request().postData() ?? "{}"); commands.push(command);
      if (command.type === "task.attention.followUp.set") {
        state.followUp = { taskId: task.id, taskRevisionId: revision, version: (state.followUp?.version ?? 0) + 1, waitingOn: command.waitingOn, decision: command.decision,
          actionTaken: command.actionTaken, evidenceRef: command.evidenceRef, nextCheckAt: command.nextCheckAt, releaseHandoff: command.releaseHandoff,
          publication: state.followUp?.publication ?? null, actorId, reason: command.reason, updatedAt: new Date().toISOString() };
        state.history.push({ ...state.followUp });
      } else if (command.type === "task.attention.publication.record") {
        state.followUp = { ...state.followUp, version: state.followUp.version + 1, publication: { publishedAt: command.publishedAt, publicationRef: command.publicationRef } };
        state.history.push({ ...state.followUp });
      } else if (command.type === "task.attention.resolve") { state.open = false; state.version += 1; }
      else return route.fulfill({ status: 409, json: { code: "REJECTED", message: "夹具只接受跟进相关的写入" } });
      await route.fulfill({ json: { operationId: command.operationId, status: "applied", entityId: command.taskId ?? command.itemId, version: state.followUp?.version ?? state.version } });
    });
    await page.goto(`${fx.base}/p/${projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    return page;
  };
  const inView = (page: Json, selector: string) => page.locator(selector).evaluate((node: Element) => {
    const box = node.getBoundingClientRect(); return box.top >= -1 && box.top < innerHeight;
  });

  // 1. On /work at 1280: only t2's row carries the link, under its responsibility sentence.
  {
    const page = await open("work", 1280);
    const row = page.locator(`main li[data-task-row="${task.id}"]`);
    const link = row.getByRole("link", { name: "1 项要跟进", exact: true });
    await link.waitFor({ timeout: 15000 });
    assert.equal(await page.locator("main [data-row-attention]").count(), 1, "only the task with an open item is marked");
    assert.equal(await link.evaluate(node => !!node.closest("[data-current-line]")), true, "the link sits under the responsibility sentence");
    assert.match((await link.getAttribute("href"))!, /[?&]section=attention$/);
    await link.click();
    await page.waitForFunction(() => location.pathname.includes("/tasks/") && location.search.includes("section=attention"));
    const attention = page.locator("#task-attention");
    await attention.getByText("填写跟进安排").waitFor({ timeout: 15000 });
    assert.equal(await page.locator("details[data-task-more]").evaluate(node => (node as HTMLDetailsElement).open), true, "the outer fold is open");
    assert.equal(await page.locator("details[data-task-diagnostics]").evaluate(node => (node as HTMLDetailsElement).open), true, "排查信息 is open too");
    await page.waitForFunction(() => { const box = document.getElementById("task-attention")!.getBoundingClientRect(); return box.top >= -1 && box.top < innerHeight; });
    // The task page says it under the amber block too.
    const hint = page.locator("[data-task-attention-hint]");
    assert.match((await hint.innerText()).replace(/\s+/g, " "), /1 项要跟进 阶段逾期/);
    assert.equal(await hint.evaluate(node => node.previousElementSibling?.getAttribute("data-task-brief")), "open", "right under 现在卡在谁手里");

    // The follow-up with a hand-off for publication.
    await attention.getByText("填写跟进安排").click();
    await attention.getByLabel("已做什么").fill("核对固定产物与发布责任");
    await attention.getByLabel("跟进理由").fill("当前修订已具备交接条件");
    await attention.getByLabel("登记具备发布条件，交给维护者").check();
    await attention.getByLabel("维护者或接收方").fill("发布维护者");
    await attention.getByLabel("待发布的固定产物引用").fill("artifact:fixed-42");
    await attention.getByLabel("交接说明").fill("核对固定产物后发布");
    await attention.getByLabel("具备发布条件的时间").fill("2026-10-25T01:00");
    await attention.getByRole("button", { name: "保存跟进安排" }).click();
    await attention.getByText(/具备发布条件，等待维护者/).waitFor();
    // The publication.
    await attention.getByText("登记实际发布").click();
    await attention.getByLabel("实际发布时间").fill("2026-10-25T02:00");
    await attention.getByLabel("发布证据引用").fill("release:fixed-43");
    await attention.getByLabel("记录理由").fill("维护者已发布固定版本");
    await attention.getByRole("button", { name: "记录已发布" }).click();
    await attention.getByText(/已发布且有固定证据/).waitFor();
    // Resolving the item.
    await attention.getByText("解决这一项").click();
    await attention.getByLabel("解决依据").fill("发布证据已核对");
    await attention.getByRole("button", { name: "记录已解决" }).click();
    await attention.getByText("已读范围内没有待处理的关注项").waitFor();
    await hint.waitFor({ state: "detached" });
    assert.deepEqual(commands.map(command => command.type), ["task.attention.followUp.set", "task.attention.publication.record", "task.attention.resolve"]);
    assert.equal(commands[0].releaseHandoff?.artifactRef, "artifact:fixed-42");
    assert.equal(commands[2].itemId, itemId);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways page scroll at 1280");
    await page.context().close();
  }

  // 2. At 390, a task page opened without the link: the hint opens both folds and scrolls there, and the follow-up still writes.
  reset(); commands.length = 0;
  {
    const page = await open(`tasks/${task.id}`, 390, 844);
    const hint = page.locator("[data-task-attention-hint] a");
    await hint.waitFor({ timeout: 15000 });
    assert.equal(await page.locator("details[data-task-more]").evaluate(node => (node as HTMLDetailsElement).open), false, "folded until asked for");
    await hint.click();
    await page.waitForFunction(() => (document.querySelector("details[data-task-diagnostics]") as HTMLDetailsElement | null)?.open === true);
    assert.equal(await page.locator("details[data-task-more]").evaluate(node => (node as HTMLDetailsElement).open), true);
    await page.waitForFunction(() => { const box = document.getElementById("task-attention")!.getBoundingClientRect(); return box.top >= -1 && box.top < innerHeight; });
    const attention = page.locator("#task-attention");
    await attention.getByText("填写跟进安排").click();
    await attention.getByLabel("已做什么").fill("窄屏核对当前修订");
    await attention.getByLabel("跟进理由").fill("安排下一检查点");
    await attention.getByLabel("下一检查时间").fill("2026-10-26T09:30");
    await attention.getByRole("button", { name: "保存跟进安排" }).click();
    await attention.getByText(/下一检查点 2026/).waitFor();
    assert.deepEqual(commands.map(command => command.type), ["task.attention.followUp.set"]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways page scroll at 390");
    // 谁交给谁 scrolls sideways at this width; its scrolling box takes the focus, and the arrow keys move it.
    const relay = page.locator("[data-relay-scroll]");
    assert.equal(await relay.getAttribute("tabindex"), "0");
    assert.ok(await relay.evaluate(node => node.scrollWidth > node.clientWidth), "the relay is wider than the screen at 390");
    // Reached by the keyboard (focus-visible follows the last kind of input): from the box before it, Tab lands on it.
    await relay.focus(); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
    assert.equal(await relay.evaluate(node => node === document.activeElement), true);
    assert.notEqual(await relay.evaluate(node => getComputedStyle(node).boxShadow), "none", "the focus is visible");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector("[data-relay-scroll]")!.scrollLeft > 0);
    await page.context().close();
  }

  // 3. A list of another state is one group named by it; a closed row has no waiting bar. `?phase=` still narrows the open list and is cleared from
  //    更多筛选. A chosen milestone is said once to a screen reader. 更多筛选 says 项目负责人, not Leader.
  {
    const page = await open("work?state=closed", 1280);
    const heading = page.locator("main [data-task-group] h2").first();
    await heading.waitFor({ timeout: 15000 });
    // Until the work statuses are read the rows sit under 来源与状态待核对 for a moment; the group is named once they are (seen on CI in #633).
    await page.waitForFunction(() => /^已关闭 · \d+$/.test((document.querySelector<HTMLElement>("main [data-task-group] h2")?.innerText ?? "").trim()), null, { timeout: 15000 });
    assert.equal(await page.locator("main [data-task-group]").count(), 1);
    assert.match((await heading.innerText()).trim(), /^已关闭 · \d+$/);
    assert.equal(await page.locator("main [data-task-group] [data-figure=meter]").count(), 0, "a closed row has no waiting bar");
    await page.context().close();
  }
  {
    const page = await open("work?phase=running", 1280);
    await page.locator("main li[data-task-row]").first().waitFor({ timeout: 15000 });
    const phase = page.locator("[data-phase-filter]");
    assert.equal(await phase.isVisible(), true, "更多筛选 is open and names the phase");
    assert.match(await phase.innerText(), /只看.+的任务/);
    const narrowed = await page.locator("main li[data-task-row]").count();
    await phase.getByRole("button", { name: "看全部" }).click();
    await page.waitForFunction(() => !location.search.includes("phase="));
    await page.waitForFunction(count => document.querySelectorAll("main li[data-task-row]").length > count, narrowed);
    const status = page.locator("[data-milestone-filter]");
    assert.equal(await status.getAttribute("role"), "status");
    assert.equal((await status.innerText()).trim(), "");
    await page.locator(`[data-milestone-chip="${work.stages.s1.id}"]`).click();
    await page.waitForFunction(() => document.querySelector("[data-milestone-filter]")?.textContent?.includes("只列里程碑"));
    assert.match(await status.textContent() ?? "", /只列里程碑“首个可用版本”名下的未关闭任务/);
    assert.equal(await status.evaluate(node => node.getBoundingClientRect().width <= 1), true, "said, not shown");
    await page.context().close();
  }
  {
    const page = await open("work?phase=review_acknowledged", 1280);
    await page.locator("[data-phase-filter]").waitFor({ timeout: 15000 });
    assert.match(await page.locator("[data-phase-filter]").innerText(), /只看项目负责人核对过的任务/);
    await page.context().close();
  }

  // 3a. More open tasks than the list reads registration facts for: the list says so instead of leaving the rest "来源未读回" unexplained.
  {
    const many = (value: Json) => {
      const open = value.items.filter((item: Json) => item.taskState !== "done" && item.taskState !== "cancelled");
      const extra = Array.from({ length: 90 - open.length }, (_, n) => {
        const taskId = `72${String(n).padStart(6, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
        return { ...open[0], taskId, currentRevisionId: taskId, title: `批量任务 ${n + 1}`, actionKey: `task:${taskId}:extra` };
      });
      return { ...value, items: [...value.items, ...extra], total: value.items.length + extra.length };
    };
    const page = await open("work", 1280, 900, many);
    const note = page.locator("[data-fact-limit]");
    await note.waitFor({ timeout: 15000 });
    assert.match(await note.innerText(), /只读了前 80 项（没关的共 90 项）/);
    await page.context().close();
  }

  // 4. 目标与里程碑 `?stage=`: the chosen milestone is brought into view, and the milestone path's scrolling box takes the focus.
  {
    const page = await open(`journey?stage=${work.stages.s4.id}`, 390, 640);
    const card = `[data-stage-detail="${work.stages.s4.id}"]`;
    await page.locator(card).waitFor({ timeout: 15000 });
    // The reads above the card still grow the page after it is drawn; the card stays in view through them.
    await page.waitForTimeout(1500);
    assert.equal(await inView(page, card), true, "the chosen milestone is in view");
    assert.ok(await page.evaluate(() => scrollY) > 0, "the page scrolled to it");
    const path = page.locator("[data-figure-scroll]").first();
    assert.equal(await path.getAttribute("tabindex"), "0");
    assert.equal(await path.locator("[data-figure=waypoints][role=img]").count(), 1, "the image is inside the scrolling box, not the box itself");
    assert.equal(await page.locator("[data-figure=waypoints][tabindex]").count(), 0, "the image itself is not a focus stop");
    if (await path.evaluate(node => node.scrollWidth > node.clientWidth)) {
      await path.focus(); await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => document.querySelector("[data-figure-scroll]")!.scrollLeft > 0);
    }
    await page.context().close();
  }
  assert.deepEqual(errors, []);
});
